'use strict';
// Web Push with VAPID. Real keys come from env; if missing (demo), keys are generated once,
// stored in settings so they survive restarts, and logged.
const webpush = require('web-push');
const config = require('./config');
const db = require('./db');

let ready = false;
let publicKey = '';

async function initPush() {
  let pub = config.vapid.publicKey; let priv = config.vapid.privateKey;
  if (!pub || !priv) {
    pub = await db.getSetting('vapid_public_key');
    priv = await db.getSetting('vapid_private_key');
    if (!pub || !priv) {
      const keys = webpush.generateVAPIDKeys();
      pub = keys.publicKey; priv = keys.privateKey;
      await db.setSetting('vapid_public_key', pub);
      await db.setSetting('vapid_private_key', priv);
      console.log('[push] Generated VAPID keys (set these in Render env for production):');
      console.log('[push] VAPID_PUBLIC_KEY=' + pub);
      console.log('[push] VAPID_PRIVATE_KEY=' + priv);
    } else {
      console.log('[push] Using VAPID keys stored in settings (set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY in env for production).');
    }
  }
  webpush.setVapidDetails(config.vapid.subject, pub, priv);
  publicKey = pub; ready = true;
}

function getPublicKey() { return publicKey; }

async function hasPush(userId) {
  const r = await db.one('SELECT 1 FROM push_subs WHERE user_id=$1 LIMIT 1', [userId]);
  return !!r;
}

/** payload: {title, body, url, tag}. Returns number of subscriptions reached. */
async function sendPush(userId, payload) {
  if (!ready) return 0;
  const subs = await db.many('SELECT id, endpoint, p256dh, auth FROM push_subs WHERE user_id=$1', [userId]);
  let ok = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 60 * 60 * 24 });
      ok++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        await db.query('DELETE FROM push_subs WHERE id=$1', [s.id]);
      } else {
        console.error('[push] failed', e.statusCode || '', e.message);
      }
    }
  }));
  return ok;
}

module.exports = { initPush, getPublicKey, sendPush, hasPush };
