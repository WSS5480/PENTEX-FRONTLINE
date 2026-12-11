'use strict';
// SMS via Twilio REST (no SDK). In DEMO mode messages go to the sms_outbox table only
// (visible on the Dev Outbox page) and are never sent.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

async function twilioSend(to, body) {
  const { accountSid, authToken, from, messagingServiceSid } = config.twilio;
  const params = new URLSearchParams({ To: to, Body: body });
  if (messagingServiceSid) params.set('MessagingServiceSid', messagingServiceSid);
  else params.set('From', from);
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`twilio ${r.status}: ${data.message || 'error'}`);
  return data.sid;
}

/**
 * Send one SMS.
 * opts.transactional = true for login codes (sent even if the user has not consented to
 * program texts; still blocked by carrier-level STOP).
 */
async function sendSms({ userId = null, to, body, transactional = false, logBody = null }) {
  if (!to) return { status: 'skipped', reason: 'no_phone' };
  if (!transactional && userId) {
    const u = await db.one('SELECT sms_opt_out, consent_sms, active FROM users WHERE id=$1', [userId]);
    if (!u || !u.active || u.sms_opt_out || !u.consent_sms) {
      return { status: 'skipped', reason: 'no_consent' };
    }
  }
  body = String(body).slice(0, 640);
  // What we keep in the outbox. Login codes pass a redacted logBody so codes never sit in the database.
  const stored = String(logBody ?? body).slice(0, 640);
  if (config.demo) {
    await db.query('INSERT INTO sms_outbox(user_id,to_phone,body,status) VALUES($1,$2,$3,$4)', [userId, to, stored, 'demo']);
    return { status: 'demo' };
  }
  if (!config.twilioConfigured) {
    // Texting not set up yet (no Twilio, no DEMO_MODE): nothing is sent.
    await db.query('INSERT INTO sms_outbox(user_id,to_phone,body,status,error) VALUES($1,$2,$3,$4,$5)', [userId, to, stored, 'skipped', 'texting not set up']);
    return { status: 'skipped', reason: 'not_configured' };
  }
  let sid = null;
  try {
    sid = await twilioSend(to, body);
  } catch (e) {
    await db.query('INSERT INTO sms_outbox(user_id,to_phone,body,status,error) VALUES($1,$2,$3,$4,$5)', [userId, to, stored, 'failed', e.message.slice(0, 500)]);
    console.error('[sms] send failed', e.message);
    return { status: 'failed', error: e.message };
  }
  // Twilio accepted it: it's sent, even if logging it fails (a 'failed' here would make a retry text the person twice).
  await db.query('INSERT INTO sms_outbox(user_id,to_phone,body,status,provider_id) VALUES($1,$2,$3,$4,$5)', [userId, to, stored, 'sent', sid])
    .catch((e) => console.error('[sms] sent but not logged', e.message));
  return { status: 'sent', sid };
}

/**
 * Twilio request signature: base64(HMAC-SHA1(authToken, url + sorted(key+value)...)).
 * https://www.twilio.com/docs/usage/webhooks/webhooks-security
 */
function twilioSignature(authToken, url, params) {
  const data = Object.keys(params).sort().reduce((s, k) => s + k + params[k], url);
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}

function validTwilioSignature(authToken, url, params, header) {
  if (!header) return false;
  const expected = twilioSignature(authToken, url, params);
  const a = Buffer.from(expected); const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { sendSms, twilioSignature, validTwilioSignature };
