'use strict';
const config = require('../config');
const db = require('../db');
const perm = require('../perm');
const push = require('../push');
const realtime = require('../realtime');
const sms = require('../sms');
const { HttpError, readForm, send } = require('../http');
const { normalizePhone, escHtml } = require('../util');
const strings = require('../i18n').en;

const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'];
const START_WORDS = ['START', 'YES', 'UNSTOP', 'OPTIN'];
const HELP_WORDS = ['HELP', 'INFO'];

function twiml(message) {
  const body = message ? `<Response><Message>${escHtml(message)}</Message></Response>` : '<Response></Response>';
  return `<?xml version="1.0" encoding="UTF-8"?>${body}`;
}

module.exports = (r) => {
  // ---------- Push ----------
  r.get('/api/push/key', async () => ({ key: push.getPublicKey() }));
  r.post('/api/push/subscribe', async (ctx) => {
    const b = await ctx.body();
    const s = b.subscription || b;
    if (!s || !s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) throw new HttpError(400, 'bad_subscription');
    await db.query(
      `INSERT INTO push_subs(user_id,endpoint,p256dh,auth) VALUES($1,$2,$3,$4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth`,
      [ctx.user.id, String(s.endpoint).slice(0, 1000), String(s.keys.p256dh).slice(0, 200), String(s.keys.auth).slice(0, 100)]);
    await db.query('UPDATE users SET consent_push=true WHERE id=$1', [ctx.user.id]);
    return { ok: true };
  });
  r.post('/api/push/unsubscribe', async (ctx) => {
    const b = await ctx.body();
    await db.query('DELETE FROM push_subs WHERE user_id=$1 AND ($2::text IS NULL OR endpoint=$2)', [ctx.user.id, b.endpoint || null]);
    return { ok: true };
  });
  r.post('/api/push/test', async (ctx) => {
    const n = await push.sendPush(ctx.user.id, { title: 'Pentex Frontline', body: 'Notifications are working.', url: '/#/', tag: 'test' });
    return { delivered: n };
  });

  // ---------- Live updates (SSE) ----------
  r.get('/api/stream', async (ctx) => {
    realtime.subscribe(ctx.user.id, ctx.req, ctx.res);
    return undefined;
  });

  // ---------- Badges + notifications ----------
  r.get('/api/badges', async (ctx) => {
    const u = ctx.user;
    const row = await db.one(
      `SELECT
         (SELECT count(*) FROM post_recipients pr JOIN posts p ON p.id=pr.post_id WHERE pr.user_id=$1 AND pr.read_at IS NULL AND p.status='sent') AS feed,
         (SELECT count(*) FROM post_recipients pr JOIN posts p ON p.id=pr.post_id WHERE pr.user_id=$1 AND pr.read_at IS NULL AND p.must_read AND p.status='sent') AS must_read,
         (SELECT count(*) FROM chat_members cm JOIN messages m ON m.chat_id=cm.chat_id AND m.id > cm.last_read_id AND m.user_id IS DISTINCT FROM $1 WHERE cm.user_id=$1) AS chat,
         (SELECT count(*) FROM notifications WHERE user_id=$1 AND read_at IS NULL) AS notifications`, [u.id]);
    row.approvals = perm.isApprover(u) ? (await db.one(`SELECT count(*) AS n FROM posts WHERE status='pending_approval'`)).n : 0;
    return row;
  });
  r.get('/api/notifications', async (ctx) => ({
    notifications: await db.many('SELECT id, title, body, url, read_at, created_at FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 50', [ctx.user.id]),
  }));
  r.post('/api/notifications/read', async (ctx) => {
    await db.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [ctx.user.id]);
    return { ok: true };
  });

  // ---------- Twilio inbound SMS: STOP / START / HELP ----------
  r.post('/api/twilio/inbound', async (ctx) => {
    const params = await readForm(ctx.req);
    // No Twilio auth token = we cannot verify the sender. Outside DEMO mode refuse, so nobody can
    // forge STOP/START for an employee's number.
    if (!config.twilio.authToken && !config.demo) throw new HttpError(403, 'bad_signature');
    if (config.twilio.authToken) {
      const base = config.publicUrl || `https://${ctx.req.headers['x-forwarded-host'] || ctx.req.headers.host}`;
      const url = base + ctx.req.url;
      if (!sms.validTwilioSignature(config.twilio.authToken, url, params, ctx.req.headers['x-twilio-signature'])) {
        throw new HttpError(403, 'bad_signature');
      }
    }
    const from = normalizePhone(params.From);
    const word = String(params.Body || '').trim().toUpperCase().split(/\s+/)[0] || '';
    let reply = '';
    if (from) {
      const u = await db.one('SELECT id FROM users WHERE phone=$1', [from]);
      if (STOP_WORDS.includes(word)) {
        if (u) await db.query('UPDATE users SET sms_opt_out=true WHERE id=$1', [u.id]);
        reply = ''; // Twilio Advanced Opt-Out sends the carrier STOP reply itself.
      } else if (START_WORDS.includes(word)) {
        if (u) await db.query('UPDATE users SET sms_opt_out=false, consent_sms=true WHERE id=$1', [u.id]);
        reply = strings.sms_start;
      } else if (HELP_WORDS.includes(word)) {
        reply = strings.sms_help;
      }
      if (u && (STOP_WORDS.includes(word) || START_WORDS.includes(word))) {
        await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES($1,$2,$3)', [u.id, 'sms_' + (STOP_WORDS.includes(word) ? 'stop' : 'start'), word]);
      }
    }
    send(ctx.res, 200, twiml(reply), { 'Content-Type': 'text/xml; charset=utf-8' });
  }, { auth: false, csrf: false });
};
