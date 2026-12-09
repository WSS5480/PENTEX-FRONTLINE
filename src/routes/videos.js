'use strict';
const db = require('../db');
const perm = require('../perm');
const media = require('../media');
const delivery = require('../delivery');
const approvals = require('../approvals');
const { HttpError, intParam } = require('../http');
const { weekStart } = require('../time');
const strings = require('../i18n').en;

const KINDS = ['monday', 'thursday', 'clip', 'other'];

/** Media access: leaders all; videos all signed-in users; images where the user can see the post/chat/story. */
async function canSeeMedia(user, m) {
  if (perm.isLeader(user) || m.uploaded_by === user.id) return true;
  if (m.kind === 'video') return !!(await db.one('SELECT 1 FROM videos WHERE media_id=$1', [m.id]));
  const hit = await db.one(
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM posts p JOIN post_recipients pr ON pr.post_id=p.id WHERE p.image_media_id=$1 AND pr.user_id=$2)
        OR EXISTS (SELECT 1 FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id WHERE m.image_media_id=$1 AND cm.user_id=$2)
        OR EXISTS (SELECT 1 FROM posts p WHERE p.image_media_id=$1 AND p.author_id=$2)`, [m.id, user.id]);
  return !!hit;
}

module.exports = (r) => {
  // Upload: raw body, ?kind=image|video. Images: anyone signed in (chat/stories). Video: RM/exec/admin.
  r.post('/api/media', async (ctx) => {
    const kind = ctx.query.get('kind') === 'video' ? 'video' : 'image';
    if (kind === 'video') perm.need(ctx.user, 'rm', 'exec', 'admin');
    const m = await media.saveUpload(ctx.req, ctx.user, kind);
    return { media: m };
  });

  r.get('/media/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const m = await db.one('SELECT * FROM media WHERE id=$1', [id]);
    if (!m || !(await canSeeMedia(ctx.user, m))) throw new HttpError(404, 'not_found');
    await media.serve(ctx.req, ctx.res, m);
  });

  // Archive by week, with my progress.
  r.get('/api/videos', async (ctx) => {
    const rows = await db.many(
      `SELECT v.id, v.title, v.kind, v.week, v.duration_sec, v.media_id, v.created_at,
              vv.pct, vv.completed_at, vv.opened_at,
              hp.played_at AS huddle_played_at
         FROM videos v LEFT JOIN video_views vv ON vv.video_id=v.id AND vv.user_id=$1
         LEFT JOIN huddle_plays hp ON hp.video_id=v.id AND hp.store_id=$2
        ORDER BY v.week DESC, v.id DESC LIMIT 200`, [ctx.user.id, ctx.user.store_id || 0]);
    return { videos: rows };
  });

  r.get('/api/videos/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const v = await db.one(
      `SELECT v.*, vv.pct, vv.completed_at, vv.max_position, vv.seconds_watched, hp.played_at AS huddle_played_at, hp.marked_by
         FROM videos v LEFT JOIN video_views vv ON vv.video_id=v.id AND vv.user_id=$2
         LEFT JOIN huddle_plays hp ON hp.video_id=v.id AND hp.store_id=$3 WHERE v.id=$1`, [id, ctx.user.id, ctx.user.store_id || 0]);
    if (!v) throw new HttpError(404, 'not_found');
    return { video: v, can_mark_huddle: ctx.user.role === 'manager' && v.kind === 'monday' };
  });

  r.post('/api/videos', async (ctx) => {
    perm.need(ctx.user, 'rm', 'exec', 'admin');
    const b = await ctx.body();
    const kind = KINDS.includes(b.kind) ? b.kind : 'monday';
    if (ctx.user.role === 'rm' && kind === 'monday') throw new HttpError(403, 'forbidden');
    const title = String(b.title || '').trim().slice(0, 200);
    if (!title) throw new HttpError(400, 'title_required');
    const m = await db.one(`SELECT * FROM media WHERE id=$1 AND kind='video' AND ($2 OR uploaded_by=$3)`, [Number(b.media_id) || 0, perm.isLeader(ctx.user), ctx.user.id]);
    if (!m) throw new HttpError(400, 'bad_media');
    const week = /^\d{4}-\d{2}-\d{2}$/.test(b.week || '') ? weekStart(new Date(b.week + 'T12:00:00-06:00')) : weekStart();
    const duration = (await media.probeDuration(m)) || null;
    const v = await db.one(`INSERT INTO videos(title,kind,week,media_id,duration_sec,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [title, kind, week, m.id, duration, ctx.user.id]);
    // Optional: publish as a feed post (Monday Video / Thursday Tip) to all company.
    let post = null;
    if (b.publish) {
      const type = kind === 'thursday' ? 'thursday_tip' : kind === 'monday' ? 'monday_video' : 'announcement';
      const sendAt = b.send_at ? new Date(b.send_at) : null;
      if (sendAt && isNaN(sendAt)) throw new HttpError(400, 'bad_send_at');
      const needsApproval = !!b.needs_approval;
      post = await db.one(
        `INSERT INTO posts(type,title,body,video_id,author_id,audience,must_read,deliver_push,deliver_sms,status,send_at,source)
         VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,'manual') RETURNING id, status`,
        [type, title, String(b.body || '').slice(0, 2000), v.id, ctx.user.id, JSON.stringify({ all: true }), b.must_read !== false,
          !!b.deliver_sms, needsApproval ? 'pending_approval' : 'scheduled', sendAt]);
      if (needsApproval) approvals.notifyApproversSoon();
      else if (!sendAt || sendAt <= new Date()) await delivery.deliverPost(post.id);
    }
    return { video: v, post };
  });

  r.put('/api/videos/:id', async (ctx) => {
    perm.need(ctx.user, 'exec', 'admin');
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    const v = await db.one(`UPDATE videos SET title=COALESCE($2,title), kind=COALESCE($3,kind) WHERE id=$1 RETURNING *`,
      [id, b.title ? String(b.title).slice(0, 200) : null, KINDS.includes(b.kind) ? b.kind : null]);
    if (!v) throw new HttpError(404, 'not_found');
    return { video: v };
  });

  r.post('/api/videos/:id/open', async (ctx) => {
    const id = intParam(ctx.params.id);
    if (!(await db.one('SELECT 1 FROM videos WHERE id=$1', [id]))) throw new HttpError(404, 'not_found');
    await db.query('INSERT INTO video_views(video_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, ctx.user.id]);
    return { ok: true };
  });

  /**
   * Progress beacon (~every 10s while playing, and on pause/end/leave).
   * {position, duration, delta}: delta = seconds actually played since last beacon (capped at 30).
   * pct = furthest position / duration. completed when pct >= 90.
   */
  r.post('/api/videos/:id/progress', async (ctx) => {
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    const v = await db.one('SELECT id, duration_sec FROM videos WHERE id=$1', [id]);
    if (!v) throw new HttpError(404, 'not_found');
    let duration = Number(v.duration_sec) || 0;
    const clientDur = Number(b.duration);
    if (!duration && Number.isFinite(clientDur) && clientDur > 0 && clientDur < 6 * 3600) {
      duration = clientDur;
      await db.query('UPDATE videos SET duration_sec=$2 WHERE id=$1 AND duration_sec IS NULL', [id, duration]);
    }
    const pos = Math.max(0, Math.min(Number(b.position) || 0, duration || Number(b.position) || 0));
    const delta = Math.max(0, Math.min(Number(b.delta) || 0, 30));
    const pct = duration ? Math.min(100, Math.round((pos / duration) * 1000) / 10) : 0;
    const row = await db.one(
      `INSERT INTO video_views(video_id,user_id,seconds_watched,max_position,pct,completed_at,updated_at)
       VALUES($1,$2,$3::numeric,$4::numeric,$5::numeric, CASE WHEN $5::numeric >= 90 THEN now() END, now())
       ON CONFLICT (video_id,user_id) DO UPDATE SET
         seconds_watched = video_views.seconds_watched + $3::numeric,
         max_position = GREATEST(video_views.max_position, $4::numeric),
         pct = GREATEST(video_views.pct, $5::numeric),
         completed_at = COALESCE(video_views.completed_at, CASE WHEN GREATEST(video_views.pct, $5::numeric) >= 90 THEN now() END),
         updated_at = now()
       RETURNING pct, completed_at, seconds_watched`, [id, ctx.user.id, delta, pos, pct]);
    return { pct: row.pct, completed: !!row.completed_at, seconds_watched: row.seconds_watched };
  });

  // Manager "Played in huddle" (store-level). RMs may confirm for a store in their region.
  r.post('/api/videos/:id/huddle', async (ctx) => {
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    let storeId;
    if (ctx.user.role === 'manager') storeId = ctx.user.store_id;
    else if (['rm', 'exec', 'admin'].includes(ctx.user.role)) {
      storeId = intParam(b.store_id, 'store');
      if (!(await perm.canSeeStore(ctx.user, storeId))) throw new HttpError(403, 'forbidden');
    } else throw new HttpError(403, 'forbidden');
    if (!storeId) throw new HttpError(400, 'no_store');
    const v = await db.one(`SELECT id FROM videos WHERE id=$1`, [id]);
    if (!v) throw new HttpError(404, 'not_found');
    if (b.played === false) {
      await db.query('DELETE FROM huddle_plays WHERE video_id=$1 AND store_id=$2', [id, storeId]);
      return { played: false };
    }
    const row = await db.one(
      `INSERT INTO huddle_plays(video_id,store_id,marked_by) VALUES($1,$2,$3)
       ON CONFLICT (video_id,store_id) DO UPDATE SET played_at=huddle_plays.played_at RETURNING played_at`, [id, storeId, ctx.user.id]);
    return { played: true, played_at: row.played_at };
  });
};

module.exports.canSeeMedia = canSeeMedia;
module.exports.KIND_LABELS = strings.video_kind;
