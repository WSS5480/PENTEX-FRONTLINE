'use strict';
const config = require('../config');
const db = require('../db');
const org = require('../org');
const perm = require('../perm');
const delivery = require('../delivery');
const reports = require('../reports');
const approvals = require('../approvals');
const { HttpError, intParam } = require('../http');
const { firstName, merge, safeEqual, normalizePhone } = require('../util');
const strings = require('../i18n').en;

const TYPES = Object.keys(strings.post_type);

function personalize(p, user) {
  const vars = { first_name: firstName(user.name) };
  return { ...p, title: merge(p.title, vars), body: merge(p.body, vars) };
}

const POST_COLS = `p.id, p.type, p.title, p.body, p.link_url, p.image_media_id, p.video_id, p.must_read, p.private,
  p.status, p.send_at, p.sent_at, p.created_at, p.source, p.automation_key, p.deliver_push, p.deliver_sms, p.sms_text, p.audience,
  a.name AS author_name, v.title AS video_title, v.kind AS video_kind`;

/** May this user open this post? recipients, author, exec/admin; approvers for pending. */
async function canView(user, post) {
  if (perm.isLeader(user)) return true;
  if (post.author_id === user.id) return true;
  const r = await db.one('SELECT 1 FROM post_recipients WHERE post_id=$1 AND user_id=$2', [post.id, user.id]);
  return !!r;
}

/** Validate audience scope for non-leaders. Managers: own store only. RMs: their region(s). */
async function checkAudienceScope(user, audience) {
  const { userIds, storeIds } = await org.audienceStoreIds(audience);
  if (!userIds.length) throw new HttpError(400, 'empty_audience');
  if (perm.isLeader(user)) return userIds;
  const scope = await perm.scopeStoreIds(user);
  if (audience.all || (audience.groups || []).some((g) => g === 'all' || g === 'managers')) throw new HttpError(403, 'audience_out_of_scope');
  if (storeIds.some((s) => !scope.includes(s))) throw new HttpError(403, 'audience_out_of_scope');
  const noStore = await db.one('SELECT count(*) AS n FROM users WHERE id = ANY($1::int[]) AND store_id IS NULL AND id <> $2', [userIds, user.id]);
  if (user.role === 'manager' && noStore.n > 0) throw new HttpError(403, 'audience_out_of_scope');
  return userIds;
}

function cleanAudience(a = {}) {
  const ints = (x) => (Array.isArray(x) ? x.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
  return {
    all: !!a.all,
    groups: Array.isArray(a.groups) ? a.groups.map(String).filter((g) => /^(all|managers|region:\d+|store:\d+)$/.test(g)) : [],
    roles: Array.isArray(a.roles) ? a.roles.filter((r) => perm.ROLES.includes(r)) : [],
    stores: ints(a.stores), regions: ints(a.regions), users: ints(a.users),
  };
}

function cleanLink(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (!/^https?:\/\/\S+$/i.test(s)) throw new HttpError(400, 'bad_link');
  return s.slice(0, 1000);
}

module.exports = (r) => {
  r.get('/api/feed', async (ctx) => {
    const before = Math.max(0, Math.trunc(Number(ctx.query.get('before')) || 0));
    const filter = ctx.query.get('filter') || '';
    const rows = await db.many(
      `SELECT ${POST_COLS}, pr.read_at
         FROM post_recipients pr JOIN posts p ON p.id=pr.post_id
         LEFT JOIN users a ON a.id=p.author_id LEFT JOIN videos v ON v.id=p.video_id
        WHERE pr.user_id=$1 AND p.status='sent' AND ($2 = 0 OR p.id < $2)
          AND ($3 = '' OR ($3='must_read' AND p.must_read AND pr.read_at IS NULL) OR ($3='unread' AND pr.read_at IS NULL))
        ORDER BY p.sent_at DESC, p.id DESC LIMIT 30`, [ctx.user.id, before, filter]);
    return { posts: rows.map((p) => { const x = personalize(p, ctx.user); delete x.audience; delete x.sms_text; return x; }) };
  });

  r.get('/api/posts/sent', async (ctx) => {
    perm.atLeast(ctx.user, 'manager');
    const leader = perm.isLeader(ctx.user);
    const rows = await db.many(
      `SELECT ${POST_COLS},
              (SELECT count(*) FROM post_recipients x WHERE x.post_id=p.id) AS recipients,
              (SELECT count(read_at) FROM post_recipients x WHERE x.post_id=p.id) AS reads
         FROM posts p LEFT JOIN users a ON a.id=p.author_id LEFT JOIN videos v ON v.id=p.video_id
        WHERE ($1 OR p.author_id=$2) AND p.status <> 'draft'
        ORDER BY COALESCE(p.sent_at, p.send_at, p.created_at) DESC LIMIT 60`, [leader, ctx.user.id]);
    return { posts: rows };
  });

  r.get('/api/posts/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const p = await db.one(
      `SELECT ${POST_COLS}, p.author_id, pr.read_at FROM posts p LEFT JOIN users a ON a.id=p.author_id
         LEFT JOIN videos v ON v.id=p.video_id LEFT JOIN post_recipients pr ON pr.post_id=p.id AND pr.user_id=$2
        WHERE p.id=$1`, [id, ctx.user.id]);
    if (!p || !(await canView(ctx.user, p))) throw new HttpError(404, 'not_found');
    const out = personalize(p, ctx.user);
    out.can_see_receipts = perm.isLeader(ctx.user) || p.author_id === ctx.user.id || (ctx.user.role === 'rm' && !p.private);
    if (!out.can_see_receipts) { delete out.audience; delete out.sms_text; }
    return { post: out };
  });

  r.post('/api/posts/:id/read', async (ctx) => {
    const id = intParam(ctx.params.id);
    await db.query('UPDATE post_recipients SET read_at=now() WHERE post_id=$1 AND user_id=$2 AND read_at IS NULL', [id, ctx.user.id]);
    return { ok: true };
  });

  // Read receipts by store (drill down to people). Scope-limited for RMs.
  r.get('/api/posts/:id/receipts', async (ctx) => {
    const id = intParam(ctx.params.id);
    const p = await db.one('SELECT id, author_id, private, title, type, must_read FROM posts WHERE id=$1', [id]);
    if (!p) throw new HttpError(404, 'not_found');
    const ok = perm.isLeader(ctx.user) || p.author_id === ctx.user.id || (ctx.user.role === 'rm' && !p.private);
    if (!ok) throw new HttpError(403, 'forbidden');
    const scope = p.author_id === ctx.user.id ? null : await perm.scopeStoreIds(ctx.user);
    const stores = await reports.postReadsByStore(id, scope);
    return { post: p, stores };
  });

  r.get('/api/posts/:id/receipts/:storeId', async (ctx) => {
    const id = intParam(ctx.params.id);
    const storeId = ctx.params.storeId === '0' ? null : intParam(ctx.params.storeId, 'store');
    const p = await db.one('SELECT id, author_id, private FROM posts WHERE id=$1', [id]);
    if (!p) throw new HttpError(404, 'not_found');
    const ok = perm.isLeader(ctx.user) || p.author_id === ctx.user.id || (ctx.user.role === 'rm' && !p.private);
    if (!ok) throw new HttpError(403, 'forbidden');
    if (storeId && p.author_id !== ctx.user.id && !(await perm.canSeeStore(ctx.user, storeId))) throw new HttpError(403, 'forbidden');
    if (!storeId && !perm.isLeader(ctx.user) && p.author_id !== ctx.user.id) throw new HttpError(403, 'forbidden');
    return { people: await reports.postReaders(id, storeId) };
  });

  // Audience preview (count) for the composer.
  r.post('/api/posts/preview', async (ctx) => {
    perm.atLeast(ctx.user, 'manager');
    const a = cleanAudience((await ctx.body()).audience);
    const ids = await checkAudienceScope(ctx.user, a);
    return { recipients: ids.length };
  });

  r.post('/api/posts', async (ctx) => {
    perm.atLeast(ctx.user, 'manager');
    const b = await ctx.body();
    const type = TYPES.includes(b.type) ? b.type : 'announcement';
    const title = String(b.title || '').trim().slice(0, 200);
    const body = String(b.body || '').trim().slice(0, 5000);
    if (!title && !body) throw new HttpError(400, 'empty_post');
    const audience = cleanAudience(b.audience);
    await checkAudienceScope(ctx.user, audience);
    const sendAt = b.send_at ? new Date(b.send_at) : null;
    if (sendAt && isNaN(sendAt)) throw new HttpError(400, 'bad_send_at');
    const imageId = b.image_media_id ? Number(b.image_media_id) : null;
    const videoId = b.video_id ? Number(b.video_id) : null;
    // Only your own upload (leaders can already see every file). Stops attaching someone else's chat photo
    // to a post you author just to read it.
    if (imageId && !(await db.one(`SELECT 1 FROM media WHERE id=$1 AND kind='image' AND ($2 OR uploaded_by=$3)`, [imageId, perm.isLeader(ctx.user), ctx.user.id]))) throw new HttpError(400, 'bad_image');
    if (videoId && !(await db.one('SELECT 1 FROM videos WHERE id=$1', [videoId]))) throw new HttpError(400, 'bad_video');
    const needsApproval = !!b.needs_approval;
    const status = needsApproval ? 'pending_approval' : 'scheduled';
    const p = await db.one(
      `INSERT INTO posts(type,title,body,link_url,image_media_id,video_id,author_id,audience,must_read,deliver_push,deliver_sms,sms_text,status,send_at,source)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'manual') RETURNING id`,
      [type, title, body, cleanLink(b.link_url), imageId, videoId, ctx.user.id, JSON.stringify(audience), !!b.must_read,
        b.deliver_push !== false, !!b.deliver_sms, b.sms_text ? String(b.sms_text).slice(0, 300) : null, status, sendAt]);
    if (needsApproval) { approvals.notifyApproversSoon(); return { id: p.id, status }; }
    if (!sendAt || sendAt <= new Date()) {
      const res = await delivery.deliverPost(p.id);
      return { id: p.id, status: 'sent', ...res };
    }
    return { id: p.id, status: 'scheduled' };
  });

  // Cancel a scheduled or pending post (author or admin).
  r.del('/api/posts/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const p = await db.one('SELECT id, author_id, status FROM posts WHERE id=$1', [id]);
    if (!p) throw new HttpError(404, 'not_found');
    if (!(ctx.user.role === 'admin' || p.author_id === ctx.user.id)) throw new HttpError(403, 'forbidden');
    if (!['scheduled', 'pending_approval', 'draft'].includes(p.status)) throw new HttpError(409, 'already_sent');
    await db.query('DELETE FROM posts WHERE id=$1', [id]);
    return { ok: true };
  });

  // ---------- Approval queue (Tom) ----------
  r.get('/api/approvals', async (ctx) => {
    if (!perm.isApprover(ctx.user)) throw new HttpError(403, 'forbidden');
    const rows = await db.many(
      `SELECT ${POST_COLS}, p.author_id FROM posts p LEFT JOIN users a ON a.id=p.author_id LEFT JOIN videos v ON v.id=p.video_id
        WHERE p.status='pending_approval' ORDER BY p.created_at, p.id`);
    for (const p of rows) {
      const ids = await org.resolveAudience(p.audience);
      p.recipients = ids.length;
      const names = ids.length ? await db.many('SELECT name FROM users WHERE id = ANY($1::int[]) ORDER BY name LIMIT 4', [ids]) : [];
      p.recipient_names = names.map((n) => n.name);
    }
    return { posts: rows };
  });

  r.post('/api/approvals/:id/approve', async (ctx) => {
    if (!perm.isApprover(ctx.user)) throw new HttpError(403, 'forbidden');
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    const p = await db.one(`SELECT * FROM posts WHERE id=$1 AND status='pending_approval'`, [id]);
    if (!p) throw new HttpError(404, 'not_found');
    const sendAt = b.send_at ? new Date(b.send_at) : null;
    if (sendAt && isNaN(sendAt)) throw new HttpError(400, 'bad_send_at');
    await db.query(
      `UPDATE posts SET title=COALESCE($2,title), body=COALESCE($3,body), sms_text=COALESCE($4,sms_text),
         status='scheduled', send_at=COALESCE($5, send_at), approved_by=$6, approved_at=now() WHERE id=$1`,
      [id, b.title != null ? String(b.title).slice(0, 200) : null, b.body != null ? String(b.body).slice(0, 5000) : null,
        b.sms_text != null ? String(b.sms_text).slice(0, 300) : null, sendAt, ctx.user.id]);
    await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES($1,$2,$3)', [ctx.user.id, 'approve', String(id)]);
    // No new time from Tom = keep the author's send time (if any).
    const when = sendAt || (p.send_at ? new Date(p.send_at) : null);
    if (!when || when <= new Date()) return { ok: true, ...(await delivery.deliverPost(id)) };
    return { ok: true, scheduled: true };
  });

  r.post('/api/approvals/:id/reject', async (ctx) => {
    if (!perm.isApprover(ctx.user)) throw new HttpError(403, 'forbidden');
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    const p = await db.one(`UPDATE posts SET status='rejected', rejected_reason=$2, approved_by=$3, approved_at=now() WHERE id=$1 AND status='pending_approval' RETURNING id`,
      [id, String(b.reason || '').slice(0, 500), ctx.user.id]);
    if (!p) throw new HttpError(404, 'not_found');
    await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES($1,$2,$3)', [ctx.user.id, 'reject', String(id)]);
    return { ok: true };
  });

  // ---------- Drafts API (bearer API_KEY) for the Claude scheduled task ----------
  r.post('/api/drafts', async (ctx) => {
    const hdr = String(ctx.req.headers.authorization || '');
    const token = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
    if (!config.apiKey || !token || !safeEqual(token, config.apiKey)) throw new HttpError(401, 'bad_api_key');
    const b = await ctx.body();
    const list = Array.isArray(b.drafts) ? b.drafts : [b];
    if (list.length > 200) throw new HttpError(400, 'too_many');
    const ids = [];
    for (const d of list) {
      let audience = cleanAudience(d.audience);
      if (d.to_phone) {
        const u = await db.one('SELECT id FROM users WHERE phone=$1 AND active', [normalizePhone(d.to_phone)]);
        if (!u) throw new HttpError(400, 'unknown_phone');
        audience = { ...audience, users: [...audience.users, u.id] };
      }
      if (d.to_store_number) {
        const s = await db.one('SELECT id, manager_user_id FROM stores WHERE number=$1', [Number(d.to_store_number)]);
        if (!s) throw new HttpError(400, 'unknown_store');
        if (d.to_manager !== false && s.manager_user_id) audience = { ...audience, users: [...audience.users, s.manager_user_id] };
        else audience = { ...audience, stores: [...audience.stores, s.id] };
      }
      if (!(await org.resolveAudience(audience)).length) throw new HttpError(400, 'empty_audience');
      const author = (await db.one(`SELECT id FROM users WHERE active AND role='exec' AND is_approver ORDER BY id LIMIT 1`)) || {};
      const p = await db.one(
        `INSERT INTO posts(type,title,body,audience,private,must_read,deliver_push,deliver_sms,sms_text,status,source,author_id)
         VALUES($1,$2,$3,$4,$5,$6,true,$7,$8,'pending_approval','api',$9) RETURNING id`,
        [TYPES.includes(d.type) ? d.type : 'note_to_manager', String(d.title || '').slice(0, 200), String(d.body || '').slice(0, 5000),
          JSON.stringify(audience), d.private !== false, !!d.must_read, d.deliver_sms !== false, d.sms_text ? String(d.sms_text).slice(0, 300) : null, author.id || null]);
      ids.push(p.id);
    }
    approvals.notifyApproversSoon();
    return { ok: true, ids };
  }, { auth: false, csrf: false });
};
