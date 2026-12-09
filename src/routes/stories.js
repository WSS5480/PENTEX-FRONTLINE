'use strict';
const db = require('../db');
const perm = require('../perm');
const delivery = require('../delivery');
const { HttpError, intParam } = require('../http');
const strings = require('../i18n').en;

const CATS = ['customer', 'team', 'own', 'quote'];

module.exports = (r) => {
  r.post('/api/stories', async (ctx) => {
    perm.need(ctx.user, 'manager', 'rm', 'exec', 'admin');
    const b = await ctx.body();
    const category = CATS.includes(b.category) ? b.category : null;
    const body = String(b.body || '').trim().slice(0, 4000);
    if (!category) throw new HttpError(400, 'bad_category');
    if (body.length < 5) throw new HttpError(400, 'story_too_short');
    const img = b.image_media_id ? Number(b.image_media_id) : null;
    if (img && !(await db.one(`SELECT 1 FROM media WHERE id=$1 AND kind='image' AND uploaded_by=$2`, [img, ctx.user.id]))) throw new HttpError(400, 'bad_image');
    const s = await db.one(`INSERT INTO stories(submitted_by,store_id,category,body,image_media_id) VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [ctx.user.id, ctx.user.store_id, category, body, img]);
    return { id: s.id };
  });

  // Tom's list (exec/admin see all; managers/RMs see their own submissions).
  r.get('/api/stories', async (ctx) => {
    perm.need(ctx.user, 'manager', 'rm', 'exec', 'admin');
    const all = perm.isLeader(ctx.user);
    const status = ctx.query.get('status') || 'all';
    const rows = await db.many(
      `SELECT st.id, st.category, st.body, st.image_media_id, st.created_at, st.used_at, st.submitted_by,
              u.name AS submitted_by_name, u.role AS submitted_by_role, s.number AS store_number, s.name AS store_name, ub.name AS used_by_name
         FROM stories st LEFT JOIN users u ON u.id=st.submitted_by LEFT JOIN stores s ON s.id=st.store_id
         LEFT JOIN users ub ON ub.id=st.used_by
        WHERE ($1 OR st.submitted_by=$2)
          AND ($3='all' OR ($3='new' AND st.used_at IS NULL) OR ($3='used' AND st.used_at IS NOT NULL))
        ORDER BY (st.used_at IS NOT NULL), st.created_at DESC LIMIT 200`, [all, ctx.user.id, status]);
    return { stories: rows };
  });

  // Mark "used on camera" -> credit notification to the submitter.
  r.post('/api/stories/:id/used', async (ctx) => {
    perm.need(ctx.user, 'exec', 'admin');
    const id = intParam(ctx.params.id);
    const s = await db.one(`UPDATE stories SET used_at=now(), used_by=$2 WHERE id=$1 AND used_at IS NULL RETURNING submitted_by, category`, [id, ctx.user.id]);
    if (!s) throw new HttpError(409, 'already_used_or_missing');
    if (s.submitted_by) {
      await delivery.notify(s.submitted_by, strings.notif_story_used,
        strings.notif_story_used_body.replace('{category}', (strings.story_cat[s.category] || '').toLowerCase()), '/#/stories');
    }
    return { ok: true };
  });
};
