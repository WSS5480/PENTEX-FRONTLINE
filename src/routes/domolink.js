'use strict';
const crypto = require('crypto');
// sms_fallback_min from Domo: minutes to wait after a push before texting people who haven't opened it (0 = text right away, null = Frontline setting).
function fallbackParam(v) { if (v === undefined || v === null || v === '') return null; const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(1440, n)) : null; }
// /api/domo/* — called by Pentex Huddle in Domo. See src/domolink.js for auth.
const db = require('../db');
const org = require('../org');
const media = require('../media');
const clean = require('../clean');
const delivery = require('../delivery');
const roster = require('../roster');
const link = require('../domolink');
const { HttpError } = require('../http');
const { normalizePhone } = require('../util');
const { weekStart } = require('../time');
const strings = require('../i18n').en;

// A Domo sync may only set store-level roles. Exec/admin are granted inside Frontline (Admin > People), never from Domo.
const SYNC_ROLES = ['staff', 'manager', 'rm'];
const ROLE_MAP = { 'store staff': 'staff', 'store manager': 'manager', 'regional manager': 'rm', 'district manager': 'rm' };
const syncRole = (v) => { const k = String(v || '').trim().toLowerCase(); const r = ROLE_MAP[k] || roster.normRole(k); return SYNC_ROLES.includes(r) ? r : null; };
const AUD_ROLE = { 'store staff': 'staff', 'store manager': 'manager', 'regional manager': 'rm', executive: 'exec', staff: 'staff', manager: 'manager', rm: 'rm', exec: 'exec' };
const UPLOADS_PER_DAY = 40;
const POST_TYPES = Object.keys(strings.post_type);
const VIDEO_KINDS = { 'monday video': 'monday', 'skill tip': 'thursday', 'playbook clip': 'clip', 'training clip': 'clip', monday: 'monday', thursday: 'thursday', clip: 'clip' };

async function audit(who, action, detail) {
  await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES(NULL,$1,$2)', ['domo:' + action, `${who.name} <${who.sub}>: ${String(detail).slice(0, 500)}`]);
}

/** Huddle audience → Frontline audience. {all} | {regions:[names]} | {stores:[numbers]} + optional roles. */
async function mapAudience(a = {}) {
  const out = { all: !!a.all, groups: [], roles: [], stores: [], regions: [], users: [] };
  for (const name of a.regions || []) { const r = await db.one('SELECT id FROM regions WHERE name=$1', [String(name)]); if (r) out.regions.push(r.id); }
  for (const n of a.stores || []) { const s = await db.one('SELECT id FROM stores WHERE number=$1', [Number(n)]); if (s) out.stores.push(s.id); }
  for (const ph of a.phones || []) { const u = await db.one('SELECT id FROM users WHERE phone=$1 AND active', [normalizePhone(ph)]); if (u) out.users.push(u.id); }
  for (const x of a.ext_ids || []) { const u = await db.one('SELECT id FROM users WHERE ext_id=$1 AND active', [String(x)]); if (u) out.users.push(u.id); }
  out.roles = (a.roles || []).map((r) => AUD_ROLE[String(r).toLowerCase()]).filter(Boolean);
  if (!out.all && !out.regions.length && !out.stores.length && !out.users.length && !out.roles.length) throw new HttpError(400, 'empty_audience');
  return out;
}

module.exports = (r) => {
  /**
   * Confirmed text-alert sign-ups from the public /join page (phone proven by a texted code), for Huddle's Team tab.
   * ?since=ISO (by confirmed time) · newest 500. Returns the consent wording shown, so Domo keeps proof with the person.
   */
  r.get('/api/domo/optins', async (ctx) => {
    link.verify(ctx.req);
    const since = ctx.query.get('since');
    const d = since && !Number.isNaN(Date.parse(since)) ? new Date(since) : new Date(Date.now() - 90 * 86400000);
    const rows = await db.many(`SELECT id, name, phone, store, role, ref, consent_text, confirmed_at, created_at FROM sms_signups
      WHERE status='confirmed' AND confirmed_at > $1 ORDER BY confirmed_at DESC LIMIT 500`, [d]);
    return { optins: rows.map((x) => ({ id: x.id, name: x.name, phone: x.phone, store: x.store, role: x.role, ref: x.ref, consent_text: x.consent_text,
      confirmed_at: x.confirmed_at, signed_up_at: x.created_at })) };
  }, { auth: false, csrf: false });

  // Who am I talking to? Lets Huddle show "connected".
  r.get('/api/domo/ping', async (ctx) => {
    const who = link.verify(ctx.req);
    const n = await db.one('SELECT count(*)::int AS people, count(*) FILTER (WHERE consent_sms AND NOT sms_opt_out AND active)::int AS textable FROM users');
    return { ok: true, as: who.name, ...n };
  }, { auth: false, csrf: false });

  /**
   * People from Huddle's Team tab / Domo roster. Upsert by ext_id, then phone.
   * body: {people:[{ext_id,name,phone,role,title,store,store_name,region,opt_in,opt_in_date,active,booking_link}]}
   * Never clears a STOP (sms_opt_out) — the employee's own STOP wins over a paper form.
   */
  r.post('/api/domo/people', async (ctx) => {
    const who = link.verify(ctx.req);
    const b = await ctx.body();
    const list = Array.isArray(b.people) ? b.people : [];
    if (list.length > 2000) throw new HttpError(400, 'too_many');
    const out = { created: 0, updated: 0, skipped: 0, errors: [], opted_out: [] };
    for (const p of list) {
      const name = String(p.name || '').trim().slice(0, 120);
      const phone = normalizePhone(p.phone);
      const extId = p.ext_id ? String(p.ext_id).slice(0, 80) : null;
      if (!name || !phone) { out.skipped++; continue; }
      const consent = p.opt_in === true ? true : p.opt_in === false ? false : null;
      const optDate = /^\d{4}-\d{2}-\d{2}/.test(String(p.opt_in_date || '')) ? String(p.opt_in_date).slice(0, 10) : '';
      if (consent && !optDate) { out.errors.push({ ext_id: extId, error: 'opt-in date required' }); continue; }
      const byExt = extId ? await db.one('SELECT id, region_id, role, ext_id, sms_opt_out FROM users WHERE ext_id=$1', [extId]) : null;
      const byPhone = await db.one('SELECT id, region_id, role, ext_id, sms_opt_out FROM users WHERE phone=$1', [phone]);
      // The phone only identifies the same person when it isn't already tied to a different Domo id.
      // Dec 23 2026 (Caylee #593's sign-up landed on her old #588 staff record): replaces_ext_id moves a person's phone to their
      // right Domo record — only when the phone's current owner is exactly that old record.
      const moving = !byExt && byPhone && p.replaces_ext_id && byPhone.ext_id === String(p.replaces_ext_id);
      if (!moving && !byExt && byPhone && byPhone.ext_id && byPhone.ext_id !== extId) { out.errors.push({ ext_id: extId, error: 'phone belongs to another employee' }); continue; }
      if (byExt && byPhone && byPhone.id !== byExt.id) { out.errors.push({ ext_id: extId, error: 'phone belongs to another employee' }); continue; }
      const existing = byExt || byPhone;
      // Leaders managed in Frontline (exec/admin) are never changed by a Domo sync.
      if (existing && (existing.role === 'admin' || existing.role === 'exec')) { out.skipped++; continue; }
      const role = syncRole(p.role) || (existing ? existing.role : 'staff');
      const regionId = p.region ? await roster.ensureRegion(p.region) : null;
      let storeId = null;
      if (p.store) storeId = await roster.ensureStore(p.store, { name: p.store_name || '', state: p.state || '', regionId });
      if ((role === 'staff' || role === 'manager') && !storeId) { out.errors.push({ ext_id: extId, error: 'store required' }); continue; }
      const consentText = consent ? `Written opt-in form signed ${optDate}; entered in Pentex Huddle (Domo) by ${who.name}` : null;
      try {
        let id;
        if (existing) {
          await db.query(
            `UPDATE users SET name=$2, phone=$3, role=$4, store_id=$5, region_id=COALESCE($6, region_id),
               active=$7, title=COALESCE($8,title), ext_id=COALESCE($9, ext_id),
               consent_sms=COALESCE($10, consent_sms),
               consent_at=CASE WHEN $10 IS TRUE AND consent_at IS NULL THEN now() ELSE consent_at END,
               consent_text=CASE WHEN $10 IS TRUE AND (consent_text IS NULL OR consent_sms IS NOT TRUE) THEN $11 ELSE consent_text END,
               booking_link=COALESCE(NULLIF($12,''), booking_link)
             WHERE id=$1`,
            [existing.id, name, phone, role, storeId, regionId, p.active !== false, p.title || null, extId, consent, consentText, p.booking_link || '']);
          id = existing.id; out.updated++;
          if (existing.sms_opt_out) out.opted_out.push({ ext_id: extId });
        } else {
          const u = await db.one(
            `INSERT INTO users(name,phone,role,store_id,region_id,active,title,ext_id,consent_sms,consent_at,consent_text,booking_link)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9 IS TRUE THEN now() END,$10,NULLIF($11,'')) RETURNING id`,
            [name, phone, role, storeId, regionId, p.active !== false, p.title || null, extId, consent, consentText, p.booking_link || '']);
          id = u.id; out.created++;
        }
        await roster.applyLeadership(id, existing ? existing.region_id : null);
      } catch (e) {
        if (e.code === '23505') { out.errors.push({ ext_id: extId, error: 'phone belongs to another employee' }); continue; }
        throw e;
      }
    }
    await org.syncGroups();
    await audit(who, 'people', `${out.created} new, ${out.updated} updated, ${out.skipped} skipped`);
    return out;
  }, { auth: false, csrf: false });

  /** Raw video upload (body = the file). Returns {media_id}. */
  /**
   * Watch links. Huddle registers what a link shows (idempotent on ref), then signs one link per person itself
   * (Code Engine, same key) and texts it from Domo. body: {ref, kind:'video'|'message', title, body, media_id?, must_read?}
   */
  r.post('/api/domo/items', async (ctx) => {
    const who = link.verify(ctx.req);
    const b = await ctx.body();
    const ref = String(b.ref || '').slice(0, 120);
    if (!ref) throw new HttpError(400, 'ref_required');
    const kind = b.kind === 'video' ? 'video' : 'message';
    let mediaId = null;
    if (kind === 'video') {
      const m = await db.one(`SELECT id FROM media WHERE id=$1 AND kind='video'`, [Number(b.media_id) || 0]);
      if (!m) throw new HttpError(400, 'bad_media'); mediaId = m.id;
    }
    const title = String(b.title || '').trim().slice(0, 200); const body = String(b.body || '').trim().slice(0, 5000);
    if (!title && !body && !mediaId) throw new HttpError(400, 'empty');
    const row = await db.one(`INSERT INTO watch_items(ref, kind, title, body, media_id, must_read, tip_request) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (ref) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body, must_read=EXCLUDED.must_read, tip_request=EXCLUDED.tip_request,
        media_id=COALESCE(EXCLUDED.media_id, watch_items.media_id) RETURNING id`, [ref, kind, title, body, mediaId, !!b.must_read, !!b.tip_request]);
    await audit(who, 'item', ref);
    return { id: row.id };
  }, { auth: false, csrf: false });

  /**
   * Claim people for an item before texting them. Each person is claimed once per item (a 'failed' send may be
   * re-claimed, up to 3 tries), so retries and two senders at once never double-text. Returns a short link code per
   * newly claimed person. body: {item_id, days?, people:[{p, n}]}
   */
  r.post('/api/domo/claim', async (ctx) => {
    link.verify(ctx.req);
    const b = await ctx.body();
    const itemId = Number(b.item_id) || 0;
    if (!(await db.one('SELECT id FROM watch_items WHERE id=$1', [itemId]))) throw new HttpError(400, 'bad_item');
    const days = Math.max(1, Math.min(45, Number(b.days) || 30));
    const people = (Array.isArray(b.people) ? b.people : []).slice(0, 500);
    const claimed = [];
    for (const x of people) {
      const person = String(x.p || '').slice(0, 80); if (!person) continue;
      const code = crypto.randomBytes(8).toString('base64').replace(/[^A-Za-z0-9]/g, '').padEnd(10, 'x').slice(0, 10);
      const row = await db.one(
        `INSERT INTO watch_links(code, item_id, person, name, expires_at) VALUES($1,$2,$3,$4, now() + make_interval(days => $5))
         ON CONFLICT (item_id, person) DO UPDATE SET status='claimed', tries=watch_links.tries+1, updated_at=now()
           WHERE watch_links.status='failed' AND watch_links.tries < 3
         RETURNING code`, [code, itemId, person, String(x.n || '').slice(0, 30), days]);
      if (row) claimed.push({ p: person, code: row.code });
    }
    return { claimed };
  }, { auth: false, csrf: false });

  /** Record what Twilio said for each claimed person. body: {item_id, results:[{p, status}]} */
  r.post('/api/domo/sent', async (ctx) => {
    link.verify(ctx.req);
    const b = await ctx.body(); const itemId = Number(b.item_id) || 0;
    const ok = ['sent', 'stopped', 'failed', 'bad_number'];
    let n = 0;
    for (const x of (Array.isArray(b.results) ? b.results : []).slice(0, 500)) {
      if (!ok.includes(x.status)) continue;
      const r2 = await db.query(`UPDATE watch_links SET status=$3, updated_at=now() WHERE item_id=$1 AND person=$2 AND status IN ('claimed','failed')`, [itemId, String(x.p || ''), x.status]);
      n += r2.rowCount || 0;
    }
    return { updated: n };
  }, { auth: false, csrf: false });

  /** Send status for an item: counts, people still 'claimed' (a send that stopped part-way), STOP list. */
  r.get('/api/domo/item-status', async (ctx) => {
    link.verify(ctx.req);
    const ref = String(ctx.query.get('ref') || '');
    const it = await db.one('SELECT id FROM watch_items WHERE ref=$1', [ref]);
    if (!it) return { found: false };
    const rows = await db.many(`SELECT status, count(*)::int AS n FROM watch_links WHERE item_id=$1 GROUP BY status`, [it.id]);
    const stuck = await db.many(`SELECT person FROM watch_links WHERE item_id=$1 AND status='claimed' AND updated_at < now() - interval '10 minutes'`, [it.id]);
    return { found: true, id: it.id, counts: Object.fromEntries(rows.map((r) => [r.status, r.n])), stuck: stuck.map((r) => r.person) };
  }, { auth: false });

  /** What people did with their links since a time: opened, seconds watched, completed, acknowledged. No phone numbers. */
  /* Weekly goals (Dec 21 2026): what each person entered on their Monday huddle link. ?week=YYYY-MM-DD (the Monday). */
  r.get('/api/domo/goals', async (ctx) => {
    link.verify(ctx.req);
    const week = String(ctx.query.get('week') || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new HttpError(400, 'bad_week');
    const rows = await db.many('SELECT person, name, goals, results, results_at, created_at, updated_at FROM store_goals WHERE week=$1 ORDER BY updated_at', [week]);
    return { week, goals: rows };
  }, { auth: false, csrf: false });

  r.get('/api/domo/watch-events', async (ctx) => {
    link.verify(ctx.req);
    const since = ctx.query.get('since'); const d = since ? new Date(since) : new Date(0);
    const rows = await db.many(`SELECT i.ref, e.person, e.opened_at, e.seconds, e.duration, e.completed, e.acked_at, e.updated_at
      FROM watch_events e JOIN watch_items i ON i.id=e.item_id WHERE e.updated_at > $1 ORDER BY e.updated_at DESC LIMIT 5000`, [isNaN(d) ? new Date(0) : d]);
    return { events: rows, now: new Date().toISOString() };
  }, { auth: false });

  /** Playback links (7 days) for videos uploaded from Huddle, so Domo users can play them: body {ids:[media id]} → {urls:{id:url}} */
  r.post('/api/domo/media-urls', async (ctx) => {
    link.verify(ctx.req);
    const { ids } = await ctx.body();
    const want = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
    const rows = want.length ? await db.many(`SELECT id FROM media WHERE id = ANY($1::int[])`, [want]) : [];
    const base = (require('../config').publicUrl || '').replace(/\/+$/, '');
    return { urls: Object.fromEntries(rows.map((m) => [m.id, base + link.mediaUrl(m.id)])) };
  }, { auth: false, csrf: false });

  /** Thursday tip videos store managers filmed from their text link. ?since=<id> → {tips:[…]} oldest first, with 7-day playback links. */
  r.get('/api/domo/tips', async (ctx) => {
    link.verify(ctx.req);
    const since = Math.max(0, Number(ctx.query.get('since')) || 0);
    const rows = await db.many(`SELECT t.id, t.person, t.name, t.media_id, t.title, t.note, t.created_at, w.ref, m.size, m.mime
      FROM tip_submissions t JOIN watch_items w ON w.id=t.item_id JOIN media m ON m.id=t.media_id WHERE t.id > $1 ORDER BY t.id LIMIT 200`, [since]);
    const base = (require('../config').publicUrl || '').replace(/\/+$/, '');
    return { tips: rows.map((r) => ({ ...r, url: base + link.mediaUrl(r.media_id) })) };
  }, { auth: false, csrf: false });

  /** Videographer cleanup (Dec 27 2026): cut dead air and um/uh, bleep swearing → a new video; the original stays. */
  r.post('/api/domo/media/:id/clean', async (ctx) => {
    const who = link.verify(ctx.req);
    const b = await ctx.body().catch(() => ({}));
    const m = await db.one(`SELECT id FROM media WHERE id=$1 AND kind='video'`, [Number(ctx.params.id) || 0]);
    if (!m) throw new HttpError(404, 'not_found');
    if (!clean.canRun()) throw new HttpError(503, 'clean_needs_memory');
    const busy = await db.one(`SELECT count(*)::int AS n FROM clean_jobs WHERE status IN ('queued','working')`);
    if (busy.n >= 5) throw new HttpError(429, 'too_many');
    const opts = { silence: b.silence !== false, fillers: b.fillers !== false, bleep: b.bleep !== false };
    const job = await clean.enqueue(m.id, opts, who.name);
    await audit(who, 'clean', `media ${m.id} job ${job.id}`);
    return { job: job.id, status: job.status };
  }, { auth: false, csrf: false });
  r.post('/api/domo/clean/:job/use', async (ctx) => {
    const who = link.verify(ctx.req); const b = await ctx.body().catch(() => ({}));
    const r2 = await clean.useVersion(Number(ctx.params.job) || 0, b.version === 'original' ? 'original' : 'cleaned');
    if (!r2) throw new HttpError(404, 'not_found');
    await audit(who, 'clean-use', `job ${ctx.params.job} ${b.version}`);
    return r2;
  }, { auth: false, csrf: false });
  r.get('/api/domo/clean/:job', async (ctx) => {
    link.verify(ctx.req);
    const j = await db.one(`SELECT id, media_id, status, out_media_id, result, error, created_at, started_at, finished_at,
      (SELECT count(*)::int FROM clean_jobs q WHERE q.status='queued' AND q.id < c.id) AS ahead FROM clean_jobs c WHERE id=$1`, [Number(ctx.params.job) || 0]);
    if (!j) throw new HttpError(404, 'not_found');
    return j;
  }, { auth: false, csrf: false });

  /** Re-save an already uploaded video so it starts playing at once (index first, streams copied). */
  r.post('/api/domo/media/:id/faststart', async (ctx) => {
    const who = link.verify(ctx.req);
    const m = await db.one(`SELECT id, path FROM media WHERE id=$1 AND kind='video'`, [Number(ctx.params.id) || 0]);
    if (!m) throw new HttpError(404, 'not_found');
    const fx = await media.faststart(m.path);
    if (fx.changed) { await db.query(`UPDATE media SET size=$1, mime='video/mp4' WHERE id=$2`, [fx.size, m.id]); await audit(who, 'faststart', `media ${m.id}`); }
    return { id: m.id, changed: fx.changed, size: fx.size || null };
  }, { auth: false, csrf: false });

  /**
   * Hold, release or re-target a scheduled post that came from Domo (Dec 20 2026: the test rollout must go only to the group Steve picked).
   * body: { hold?:true } → back to draft, nothing sends; { audience?:{...} } → new recipients (resolved at send time); { release?:true } → scheduled again.
   */
  r.post('/api/domo/posts/:id/target', async (ctx) => {
    const who = link.verify(ctx.req);
    const b = await ctx.body();
    const id = Number(ctx.params.id) || 0;
    const p = await db.one(`SELECT id, status, source FROM posts WHERE id=$1`, [id]);
    if (!p || p.source !== 'domo') throw new HttpError(404, 'not_found');
    if (!['scheduled', 'draft'].includes(p.status)) throw new HttpError(409, 'not_scheduled');
    if (b.audience) { const a = await mapAudience(b.audience); await db.query(`UPDATE posts SET audience=$1 WHERE id=$2`, [JSON.stringify(a), id]); }
    if (b.hold) await db.query(`UPDATE posts SET status='draft' WHERE id=$1`, [id]);
    else if (b.release) await db.query(`UPDATE posts SET status='scheduled' WHERE id=$1`, [id]);
    const now = await db.one(`SELECT id, status, send_at, audience FROM posts WHERE id=$1`, [id]);
    await audit(who, 'target', `post ${id} ${b.hold ? 'hold' : b.release ? 'release' : ''} ${b.audience ? 'audience' : ''}`.trim());
    const aud = typeof now.audience === 'string' ? JSON.parse(now.audience) : now.audience;
    return { id, status: now.status, send_at: now.send_at, recipients: aud.all ? 'all' : (aud.users || []).length + (aud.stores || []).length + (aud.regions || []).length + (aud.roles || []).length };
  }, { auth: false, csrf: false });

  /** Every active store from Huddle, so the /join store list is complete even before anyone at a store signs up (Dec 20 2026: #87 missing). */
  r.post('/api/domo/stores', async (ctx) => {
    const who = link.verify(ctx.req);
    const b = await ctx.body();
    let n = 0; const keep = [];
    for (const x of (Array.isArray(b.stores) ? b.stores : []).slice(0, 500)) {
      const regionId = x.region ? await roster.ensureRegion(String(x.region)) : null;
      const id = await roster.ensureStore(x.number, { name: String(x.name || '').trim(), state: String(x.state || ''), regionId });
      if (id) { n++; keep.push(id); }
    }
    // Dec 23 2026 (Steve: #105, #398, #1057 are closed): complete=true means this is Huddle's whole open-store list, so any store
    // not on it is closed and comes off the /join list. Guarded so a short or failed list can't close the company.
    let closed = 0;
    if (b.complete === true && keep.length >= 20) {
      const r = await db.many('UPDATE stores SET active=false WHERE active AND NOT (id = ANY($1::int[])) RETURNING number', [keep]);
      closed = r.length;
    }
    await audit(who, 'stores', `${n} stores${closed ? `, ${closed} closed` : ''}`);
    return { stores: n, closed };
  }, { auth: false, csrf: false });

  r.post('/api/domo/upload', async (ctx) => {
    const who = link.verify(ctx.req);
    const n = await db.one(`SELECT count(*)::int AS n FROM audit_log WHERE action='domo:upload' AND created_at > now() - interval '1 day'`);
    if (n.n >= UPLOADS_PER_DAY) throw new HttpError(429, 'too_many');
    const m = await media.saveUpload(ctx.req, null, 'video');
    await audit(who, 'upload', `${m.filename} ${m.size} bytes`);
    return { media_id: m.id, size: m.size };
  }, { auth: false, csrf: false });

  /**
   * Publish from Huddle. Idempotent on ext_ref.
   * body: {ext_ref, video?:{media_id,title,kind,week}, post:{type,title,body,audience,must_read,deliver_sms,sms_text,send_at}}
   * Tom already approved in Domo, so this goes straight to 'scheduled' (sent now, or at send_at).
   */
  r.post('/api/domo/publish', async (ctx) => {
    const who = link.verify(ctx.req);
    const b = await ctx.body();
    const extRef = String(b.ext_ref || '').slice(0, 120);
    if (!extRef) throw new HttpError(400, 'ext_ref_required');
    const prior = await db.one('SELECT id, status, video_id FROM posts WHERE ext_ref=$1', [extRef]);
    if (prior) return { id: prior.id, status: prior.status, video_id: prior.video_id, duplicate: true };
    const p = b.post || {};
    const audience = await mapAudience(p.audience || { all: true });
    const v = b.video || null;
    let m = null;
    if (v) { m = await db.one(`SELECT * FROM media WHERE id=$1 AND kind='video'`, [Number(v.media_id) || 0]); if (!m) throw new HttpError(400, 'bad_media'); }
    const type = POST_TYPES.includes(p.type) ? p.type : (v ? 'monday_video' : 'announcement');
    const title = String(p.title || (v && v.title) || '').trim().slice(0, 200);
    const body = String(p.body || '').trim().slice(0, 5000);
    if (!title && !body && !v) throw new HttpError(400, 'empty_post');
    const sendAt = p.send_at ? new Date(p.send_at) : null;
    if (sendAt && isNaN(sendAt)) throw new HttpError(400, 'bad_send_at');
    const duration = m ? ((await media.probeDuration(m)) || (Number(v.duration) || null)) : null;
    const author = (await db.one(`SELECT id FROM users WHERE active AND role='exec' AND is_approver ORDER BY id LIMIT 1`)) || {};
    let row; let videoId = null;
    try {
      ({ row, videoId } = await db.tx(async (t) => {
        let vid = null;
        if (v) {
          const kind = VIDEO_KINDS[String(v.kind || '').toLowerCase()] || 'other';
          const week = /^\d{4}-\d{2}-\d{2}$/.test(v.week || '') ? weekStart(new Date(v.week + 'T12:00:00-06:00')) : weekStart();
          vid = (await t.one(`INSERT INTO videos(title,kind,week,media_id,duration_sec,ext_ref) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
            [String(v.title || 'Video').slice(0, 200), kind, week, m.id, duration, extRef])).id;
        }
        const r2 = await t.one(
          `INSERT INTO posts(type,title,body,video_id,author_id,audience,must_read,private,deliver_push,deliver_sms,sms_text,status,send_at,source,ext_ref,sms_fallback_min)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,'scheduled',$11,'domo',$12,$13) RETURNING id`,
          [type, title, body, vid, author.id || null, JSON.stringify(audience), !!p.must_read, !!p.private, !!p.deliver_sms,
            p.sms_text ? String(p.sms_text).slice(0, 300) : null, sendAt, extRef, fallbackParam(p.sms_fallback_min)]);
        return { row: r2, videoId: vid };
      }));
    } catch (e) {
      if (e.code === '23505') { const d = await db.one('SELECT id, status, video_id FROM posts WHERE ext_ref=$1', [extRef]); if (d) return { id: d.id, status: d.status, video_id: d.video_id, duplicate: true }; }
      throw e;
    }
    await audit(who, 'publish', `${extRef} post ${row.id}`);
    if (!sendAt || sendAt <= new Date()) return { id: row.id, video_id: videoId, status: 'sent', ...(await delivery.deliverPost(row.id)) };
    return { id: row.id, video_id: videoId, status: 'scheduled', send_at: sendAt };
  }, { auth: false, csrf: false });

  /** Tracking back to Domo: video views + huddle plays + post reads since a time. */
  /* Tuesday calls by desktop link (Dec 21 2026): Huddle opens a room with its offer, polls for the store manager's answer
     and transcript lines, and ends it. See src/calls.js. */
  const calls = require('../calls');
  r.post('/api/domo/calls', async (ctx) => {
    const who = link.verify(ctx.req); const b = await ctx.body();
    const out = calls.create(b, who.name);
    await audit(who, 'call_link', `store ${b.store || ''} -> ${b.to_name || ''}`);
    return out;
  }, { auth: false, csrf: false });
  r.get('/api/domo/calls/:id', async (ctx) => { link.verify(ctx.req); return calls.state(ctx.params.id); }, { auth: false, csrf: false });
  r.post('/api/domo/calls/:id/end', async (ctx) => { link.verify(ctx.req); return calls.end(ctx.params.id); }, { auth: false, csrf: false });
  r.get('/api/domo/tracking', async (ctx) => {
    link.verify(ctx.req);
    const since = ctx.query.get('since') ? new Date(ctx.query.get('since')) : new Date(Date.now() - 60 * 864e5);
    if (isNaN(since)) throw new HttpError(400, 'bad_since');
    const views = await db.many(
      `SELECT v.ext_ref AS video_ref, v.title, u.ext_id, u.name, u.role, s.number AS store, vv.pct, vv.opened_at, vv.completed_at
         FROM video_views vv JOIN videos v ON v.id=vv.video_id JOIN users u ON u.id=vv.user_id LEFT JOIN stores s ON s.id=u.store_id
        WHERE vv.updated_at >= $1 ORDER BY vv.updated_at`, [since]);
    const huddles = await db.many(
      `SELECT v.ext_ref AS video_ref, s.number AS store, h.played_at, mu.name AS marked_by
         FROM huddle_plays h JOIN videos v ON v.id=h.video_id JOIN stores s ON s.id=h.store_id LEFT JOIN users mu ON mu.id=h.marked_by
        WHERE h.played_at >= $1`, [since]);
    const reads = await db.many(
      `SELECT p.ext_ref AS post_ref, u.ext_id, u.name, s.number AS store, pr.via, pr.delivered_at, pr.read_at
         FROM post_recipients pr JOIN posts p ON p.id=pr.post_id JOIN users u ON u.id=pr.user_id LEFT JOIN stores s ON s.id=u.store_id
        WHERE p.ext_ref IS NOT NULL AND NOT p.private AND pr.delivered_at >= $1`, [since]);
    const optedOut = await db.many(`SELECT ext_id FROM users WHERE sms_opt_out AND ext_id IS NOT NULL`);
    return { views, huddles, reads, opted_out: optedOut };
  }, { auth: false, csrf: false });
};
