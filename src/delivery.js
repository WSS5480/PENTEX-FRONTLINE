'use strict';
// Sending posts: materialize recipients, then push and/or SMS (SMS fallback for anyone without push).
const config = require('./config');
const db = require('./db');
const org = require('./org');
const push = require('./push');
const sms = require('./sms');
const realtime = require('./realtime');
const { firstName, merge } = require('./util');
const { chicagoParts, chicagoToUtc, addDays } = require('./time');
const strings = require('./i18n').en;

function appUrl(hashPath = '') {
  const base = config.publicUrl || `http://localhost:${config.port}`;
  return hashPath ? `${base}/#${hashPath}` : base;
}

/**
 * Deliver a post now. Idempotent: claims the post by moving it to 'sending' first;
 * a post already sent/sending is skipped.
 */
async function deliverPost(postId) {
  const claimed = await db.one(
    `UPDATE posts SET status='sending' WHERE id=$1 AND status IN ('scheduled','draft') RETURNING *`, [postId]);
  if (!claimed) return { skipped: true };
  const post = claimed;
  try {
    const userIds = await org.resolveAudience(post.audience || {});
    const users = userIds.length
      ? await db.many('SELECT id, name, phone FROM users WHERE id = ANY($1::int[]) AND active', [userIds]) : [];
    const link = appUrl(`/post/${post.id}`);
    // Push first, text second: when a post goes out by push AND text, people whose push got through are texted
    // only if they haven't opened it after this many minutes. 0 = old behaviour (push and text together).
    const fallbackMin = await fallbackMinutes(post);
    let pushed = 0; let texted = 0; let textLater = 0;
    for (const u of users) {
      const ins = await db.one(
        `INSERT INTO post_recipients(post_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING user_id`, [post.id, u.id]);
      if (!ins) continue; // already delivered to this person
      const vars = { first_name: firstName(u.name) };
      const title = merge(post.title || strings.post_type[post.type] || '', vars);
      let via = 'app';
      let gotPush = false;
      if (post.deliver_push) {
        gotPush = (await push.sendPush(u.id, { title, body: merge(post.body, vars).slice(0, 180), url: `/#/post/${post.id}`, tag: 'post-' + post.id })) > 0;
        if (gotPush) { via = 'push'; pushed++; }
      }
      if (post.deliver_sms && gotPush && fallbackMin > 0) {
        await db.query(`UPDATE post_recipients SET sms_due_at=$3 WHERE post_id=$1 AND user_id=$2`, [post.id, u.id, textDueAt(new Date(), fallbackMin)]);
        textLater++;
      } else if (post.deliver_sms || (post.deliver_push && !gotPush)) {
        const r = await textOne(post, u, title, link);
        if (r.status === 'sent' || r.status === 'demo') {
          via = via === 'push' ? 'push+sms' : 'sms'; texted++;
          await db.query('UPDATE post_recipients SET sms_sent_at=now() WHERE post_id=$1 AND user_id=$2', [post.id, u.id]);
        }
      }
      if (via !== 'app') await db.query('UPDATE post_recipients SET via=$3 WHERE post_id=$1 AND user_id=$2', [post.id, u.id, via]);
    }
    await db.query(`UPDATE posts SET status='sent', sent_at=now() WHERE id=$1`, [post.id]);
    realtime.publish(users.map((u) => u.id), 'badge', { feed: true });
    return { recipients: users.length, pushed, texted, text_later: textLater, fallback_min: fallbackMin };
  } catch (e) {
    await db.query(`UPDATE posts SET status='scheduled' WHERE id=$1 AND status='sending'`, [post.id]);
    throw e;
  }
}

function textOne(post, u, title, link) {
  const vars = { first_name: firstName(u.name) };
  const text = post.sms_text ? merge(post.sms_text, { ...vars, link }) : merge(strings.sms_post, { title, link });
  return sms.sendSms({ userId: u.id, to: u.phone, body: text.includes(link) ? text : `${text} ${link}` });
}

const clampMin = (v) => Math.max(0, Math.min(1440, Math.round(v)));
/** Minutes to wait after a push before texting. Domo posts default to 60; everything else (admin composer,
 *  automations, video posts) keeps the old push-and-text-together behaviour unless the setting says otherwise. */
async function fallbackMinutes(post) {
  if (post.sms_fallback_min != null && Number.isFinite(Number(post.sms_fallback_min))) return clampMin(Number(post.sms_fallback_min));
  const raw = String(await db.getSetting('sms_fallback_min', '') ?? '').trim();
  if (raw !== '' && Number.isFinite(Number(raw))) return clampMin(Number(raw));
  return post.source === 'domo' ? 60 : 0;
}

/** Quiet hours: a delayed text never goes out 9pm–8am Chicago; it waits for 8am. */
const QUIET_START = 21; const QUIET_END = 8;
function textDueAt(from, minutes) {
  const due = new Date(from.getTime() + minutes * 60000);
  const p = chicagoParts(due);
  if (p.hour >= QUIET_START) return chicagoToUtc(addDays(p.date, 1), QUIET_END, 0);
  if (p.hour < QUIET_END) return chicagoToUtc(p.date, QUIET_END, 0);
  return due;
}

/**
 * Text everyone whose push-first wait is over and who still hasn't opened the post (or started its video).
 * Each person is claimed before sending, so a text never goes twice.
 */
async function sendDueTexts(now = new Date()) {
  const due = await db.many(
    `SELECT pr.post_id, pr.user_id FROM post_recipients pr JOIN posts p ON p.id=pr.post_id
      WHERE pr.sms_due_at IS NOT NULL AND pr.sms_due_at <= $1 AND pr.sms_sent_at IS NULL AND p.status='sent'
      ORDER BY pr.sms_due_at LIMIT 500`, [now]);
  let texted = 0; let skipped = 0; let retry = 0; let failed = 0;
  const done = (d) => db.query('UPDATE post_recipients SET sms_due_at=NULL WHERE post_id=$1 AND user_id=$2', [d.post_id, d.user_id]);
  for (const d of due) {
    try {
      // Claim first (one UPDATE), so two ticks/instances can never text the same person twice.
      const c = await db.one(
        `UPDATE post_recipients pr SET sms_sent_at=now(), sms_tries=sms_tries+1
          WHERE post_id=$1 AND user_id=$2 AND sms_sent_at IS NULL
          RETURNING read_at, sms_tries, (SELECT video_id FROM posts WHERE id=$1) AS video_id`, [d.post_id, d.user_id]);
      if (!c) continue;
      // "Opened" = opened the post (must-read posts count once acknowledged) or started its video.
      const opened = c.read_at || (c.video_id && await db.one('SELECT 1 AS x FROM video_views WHERE video_id=$1 AND user_id=$2', [c.video_id, d.user_id]));
      if (opened) { await db.query('UPDATE post_recipients SET sms_due_at=NULL, sms_sent_at=NULL WHERE post_id=$1 AND user_id=$2', [d.post_id, d.user_id]); skipped++; continue; }
      const post = await db.one('SELECT * FROM posts WHERE id=$1', [d.post_id]);
      const u = await db.one('SELECT id, name, phone FROM users WHERE id=$1 AND active', [d.user_id]);
      if (!post || !u) { await done(d); skipped++; continue; }
      const title = merge(post.title || strings.post_type[post.type] || '', { first_name: firstName(u.name) });
      const r = await textOne(post, u, title, appUrl(`/post/${post.id}`));
      if (r.status === 'sent' || r.status === 'demo') {
        texted++;   // sent: never release the claim after this point, even if the bookkeeping below fails
        await db.query(`UPDATE post_recipients SET via='push+sms', sms_due_at=NULL WHERE post_id=$1 AND user_id=$2`, [d.post_id, d.user_id]).catch(() => {});
      } else if (r.status === 'failed' && c.sms_tries < 3) {
        // Twilio error: release the claim and try again in 10 minutes (up to 3 tries in all).
        retry++; await db.query('UPDATE post_recipients SET sms_sent_at=NULL, sms_due_at=$3 WHERE post_id=$1 AND user_id=$2', [d.post_id, d.user_id, textDueAt(new Date(), 10)]);
      } else { await done(d); failed++; }   // no consent / STOP / no phone / gave up: never retried
    } catch (e) {
      console.error('[push-first] text failed', d.post_id, d.user_id, e.message);
      await db.query('UPDATE post_recipients SET sms_sent_at=NULL, sms_due_at=$3 WHERE post_id=$1 AND user_id=$2 AND sms_tries < 3', [d.post_id, d.user_id, textDueAt(new Date(), 10)]).catch(() => {});
    }
  }
  return { texted, skipped, retry, failed };
}

/** Send every scheduled post whose time has come. */
async function sendDuePosts(now = new Date()) {
  const due = await db.many(`SELECT id FROM posts WHERE status='scheduled' AND (send_at IS NULL OR send_at <= $1) ORDER BY id`, [now]);
  let n = 0;
  for (const p of due) {
    // One bad post must not hold up the others (or the delayed texts that run after this).
    try { const r = await deliverPost(p.id); if (!r.skipped) n++; } catch (e) { console.error('[delivery] post', p.id, 'failed:', e.message); }
  }
  return n;
}

/** In-app notification + push (no SMS). */
async function notify(userId, title, body = '', url = '') {
  await db.query('INSERT INTO notifications(user_id,title,body,url) VALUES($1,$2,$3,$4)', [userId, title, body, url || null]);
  realtime.publish([userId], 'badge', { notifications: true });
  await push.sendPush(userId, { title, body, url: url || '/#/notifications', tag: 'notif' }).catch(() => 0);
}

module.exports = { deliverPost, sendDuePosts, sendDueTexts, notify, appUrl, textDueAt };
