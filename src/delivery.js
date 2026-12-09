'use strict';
// Sending posts: materialize recipients, then push and/or SMS (SMS fallback for anyone without push).
const config = require('./config');
const db = require('./db');
const org = require('./org');
const push = require('./push');
const sms = require('./sms');
const realtime = require('./realtime');
const { firstName, merge } = require('./util');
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
    let pushed = 0; let texted = 0;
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
      if (post.deliver_sms || (post.deliver_push && !gotPush)) {
        const text = post.sms_text
          ? merge(post.sms_text, { ...vars, link })
          : merge(strings.sms_post, { title, link });
        const r = await sms.sendSms({ userId: u.id, to: u.phone, body: text.includes(link) ? text : `${text} ${link}` });
        if (r.status === 'sent' || r.status === 'demo') { via = via === 'push' ? 'push+sms' : 'sms'; texted++; }
      }
      if (via !== 'app') await db.query('UPDATE post_recipients SET via=$3 WHERE post_id=$1 AND user_id=$2', [post.id, u.id, via]);
    }
    await db.query(`UPDATE posts SET status='sent', sent_at=now() WHERE id=$1`, [post.id]);
    realtime.publish(users.map((u) => u.id), 'badge', { feed: true });
    return { recipients: users.length, pushed, texted };
  } catch (e) {
    await db.query(`UPDATE posts SET status='scheduled' WHERE id=$1 AND status='sending'`, [post.id]);
    throw e;
  }
}

/** Send every scheduled post whose time has come. */
async function sendDuePosts(now = new Date()) {
  const due = await db.many(`SELECT id FROM posts WHERE status='scheduled' AND (send_at IS NULL OR send_at <= $1) ORDER BY id`, [now]);
  let n = 0;
  for (const p of due) { const r = await deliverPost(p.id); if (!r.skipped) n++; }
  return n;
}

/** In-app notification + push (no SMS). */
async function notify(userId, title, body = '', url = '') {
  await db.query('INSERT INTO notifications(user_id,title,body,url) VALUES($1,$2,$3,$4)', [userId, title, body, url || null]);
  realtime.publish([userId], 'badge', { notifications: true });
  await push.sendPush(userId, { title, body, url: url || '/#/notifications', tag: 'notif' }).catch(() => 0);
}

module.exports = { deliverPost, sendDuePosts, notify, appUrl };
