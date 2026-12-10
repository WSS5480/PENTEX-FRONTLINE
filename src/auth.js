'use strict';
// Phone + 6-digit text code login, signed httpOnly session cookie, rate limits.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const { HttpError, parseCookies } = require('./http');
const { randomId, hmac, safeEqual, sha256, normalizePhone } = require('./util');
const sms = require('./sms');
const strings = require('./i18n').en;

const COOKIE = 'pf_sid';
let secret = '';

async function initSecret() {
  if (config.sessionSecret) { secret = config.sessionSecret; return; }
  let s = await db.getSetting('session_secret');
  if (!s) { s = randomId(48); await db.setSetting('session_secret', s); }
  secret = s;
  console.log('[auth] SESSION_SECRET not set; using a generated secret stored in the database.');
}
function getSecret() { return secret; }

const LIMITS = {
  perPhonePer10Min: 3,
  perPhonePerHour: 6,
  perIpPerHour: 30,
  maxAttempts: 5,
  // Wrong codes per phone per 24 h, across all codes. Without this, 6 codes/hr x 5 tries = 720 guesses a day
  // per phone (and the per-IP limit can be dodged with a forged X-Forwarded-For). Admin unlocks by saving the user.
  maxFailuresPerDay: 10,
};

async function failuresToday(phone) {
  const r = await db.one(`SELECT COALESCE(sum(attempts),0) AS n FROM login_codes WHERE phone=$1 AND created_at > now() - interval '24 hours'`, [phone]);
  return Number(r.n);
}

function codeHash(phone, code) { return sha256(`${secret}|${phone}|${code}`); }

/**
 * Request a login code. Returns {sent:true, demoCode?}.
 * Unknown phones get the same response as known ones in production (no roster enumeration).
 */
async function requestCode(rawPhone, ip) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new HttpError(400, 'bad_phone');

  const lim = await db.one(
    `SELECT
       (SELECT count(*) FROM login_codes WHERE phone=$1 AND created_at > now() - interval '10 minutes') AS p10,
       (SELECT count(*) FROM login_codes WHERE phone=$1 AND created_at > now() - interval '1 hour') AS p60,
       (SELECT count(*) FROM login_codes WHERE ip=$2 AND created_at > now() - interval '1 hour') AS i60`,
    [phone, ip]
  );
  if (lim.p10 >= LIMITS.perPhonePer10Min || lim.p60 >= LIMITS.perPhonePerHour || lim.i60 >= LIMITS.perIpPerHour) {
    throw new HttpError(429, 'rate_limited');
  }
  if ((await failuresToday(phone)) >= LIMITS.maxFailuresPerDay) throw new HttpError(429, 'too_many_failures');

  const user = await db.one('SELECT id, active FROM users WHERE phone=$1', [phone]);
  // Texting not set up (no Twilio, no DEMO_MODE=1): never put a code on screen. Only ADMIN_PHONE can
  // get a code, and it goes to the server log (Render > Logs) so Steve can bootstrap the app.
  const isAdminPhone = !!config.adminPhone && normalizePhone(config.adminPhone) === phone;
  if (!config.smsReady && !(isAdminPhone && user && user.active)) {
    throw new HttpError(503, 'sms_not_configured');
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  // Always record the attempt (counts toward rate limits, even for unknown phones).
  await db.query(
    'INSERT INTO login_codes(phone, code_hash, ip, expires_at) VALUES($1,$2,$3, now() + ($4 || \' milliseconds\')::interval)',
    [phone, user && user.active ? codeHash(phone, code) : 'none', ip, String(config.codeTtlMs)]
  );
  if (!user || !user.active) {
    if (config.demo) throw new HttpError(404, 'not_on_roster');
    return { sent: true };
  }
  if (!config.smsReady) {
    console.log(`[auth] Texting not set up: ADMIN_PHONE login code ${code} (expires in ${Math.round(config.codeTtlMs / 60000)} min)`);
    return { sent: true };
  }
  // While the A2P campaign is in carrier review, texts can be dropped. ADMIN_CODE_IN_LOG=1 also writes the
  // ADMIN_PHONE code to the server log (Render > Logs, visible only to the Render account owner). Admin only.
  if (isAdminPhone && process.env.ADMIN_CODE_IN_LOG === '1') {
    console.log(`[auth] ADMIN_CODE_IN_LOG: ADMIN_PHONE login code ${code} (expires in ${Math.round(config.codeTtlMs / 60000)} min)`);
  }
  const body = strings.sms_login_code.replace('{code}', code);
  await sms.sendSms({ userId: user.id, to: phone, body, transactional: true, logBody: strings.sms_login_code.replace('{code}', '******') });
  return config.demo ? { sent: true, demoCode: code } : { sent: true };
}

async function verifyCode(rawPhone, code, userAgent) {
  const phone = normalizePhone(rawPhone);
  code = String(code || '').replace(/\D/g, '');
  if (!phone || code.length !== 6) throw new HttpError(400, 'bad_code');
  const row = await db.one(
    `SELECT id, code_hash, attempts FROM login_codes
      WHERE phone=$1 AND used_at IS NULL AND expires_at > now()
      ORDER BY id DESC LIMIT 1`, [phone]);
  if (!row || row.code_hash === 'none') throw new HttpError(400, 'bad_code');
  if ((await failuresToday(phone)) >= LIMITS.maxFailuresPerDay) throw new HttpError(429, 'too_many_failures');
  if (row.attempts >= LIMITS.maxAttempts) throw new HttpError(429, 'too_many_attempts');
  if (!safeEqual(row.code_hash, codeHash(phone, code))) {
    await db.query('UPDATE login_codes SET attempts = attempts + 1 WHERE id=$1', [row.id]);
    throw new HttpError(400, 'bad_code');
  }
  await db.query('UPDATE login_codes SET used_at=now() WHERE id=$1', [row.id]);
  const user = await db.one('SELECT id FROM users WHERE phone=$1 AND active', [phone]);
  if (!user) throw new HttpError(400, 'bad_code');
  await db.query('UPDATE users SET last_login_at=now() WHERE id=$1', [user.id]);
  return createSession(user.id, userAgent);
}

async function createSession(userId, userAgent = '') {
  const sid = randomId(32);
  await db.query(
    `INSERT INTO sessions(id, user_id, expires_at, user_agent) VALUES($1,$2, now() + ($3 || ' days')::interval, $4)`,
    [sid, userId, String(config.sessionDays), String(userAgent || '').slice(0, 300)]
  );
  return { sid, cookieValue: `${sid}.${hmac(secret, sid)}` };
}

function sessionCookie(value, req, maxAgeSec) {
  const secure = isHttps(req) ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}
function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || /^https:/.test(config.publicUrl) || !!req.socket.encrypted;
}

function readSid(req) {
  const raw = parseCookies(req.headers.cookie)[COOKIE];
  if (!raw) return null;
  const i = raw.lastIndexOf('.');
  if (i < 0) return null;
  const sid = raw.slice(0, i); const sig = raw.slice(i + 1);
  return safeEqual(sig, hmac(secret, sid)) ? sid : null;
}

async function loadUser(req) {
  const sid = readSid(req);
  if (!sid) return null;
  const u = await db.one(
    `SELECT u.id, u.name, u.phone, u.role, u.store_id, u.region_id, u.is_approver, u.sms_opt_out,
            u.consent_at, u.consent_sms, u.consent_push, u.booking_link, u.lang, s.id AS session_id
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id=$1 AND s.expires_at > now() AND u.active`, [sid]);
  return u;
}

async function destroySession(req) {
  const sid = readSid(req);
  if (sid) await db.query('DELETE FROM sessions WHERE id=$1', [sid]);
}

module.exports = { initSecret, getSecret, requestCode, verifyCode, createSession, sessionCookie, loadUser, destroySession, LIMITS, COOKIE };
