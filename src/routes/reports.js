'use strict';
const config = require('../config');
const db = require('../db');
const perm = require('../perm');
const reports = require('../reports');
const { HttpError, intParam, send } = require('../http');
const { weekStart, addDays } = require('../time');
const { safeEqual, toCsv } = require('../util');

async function tierWeek() {
  const r = await db.one('SELECT max(week) AS w FROM tiers WHERE week <= $1', [weekStart()]);
  return r && r.w ? r.w : null;
}

async function videoFor(ctx) {
  const id = ctx.params.videoId ? intParam(ctx.params.videoId) : null;
  const v = id ? await db.one('SELECT * FROM videos WHERE id=$1', [id]) : await reports.currentMondayVideo(weekStart());
  if (id && !v) throw new HttpError(404, 'not_found');
  return v;
}

module.exports = (r) => {
  const LEAD = { roles: ['rm', 'exec', 'admin'] };

  // Dashboard tiles. Each tile has a drill-down route in the UI.
  r.get('/api/dashboard', async (ctx) => {
    const scope = await perm.scopeStoreIds(ctx.user);
    const wk = weekStart();
    const video = await reports.currentMondayVideo(wk);
    const tiles = {};
    if (video) {
      const t = reports.totals(await reports.videoStoreStats(video.id, scope));
      tiles.view_rate = { value: t.rate, detail: `${t.completed} / ${t.people}`, video_id: video.id, video_title: video.title };
      tiles.huddle = { value: t.huddle_pct, detail: `${t.huddles} / ${t.stores}`, video_id: video.id };
    } else {
      tiles.view_rate = { value: null, detail: '' };
      tiles.huddle = { value: null, detail: '' };
    }
    const mr = await reports.mustReadStats(addDays(wk, -0), scope);
    const rec = mr.reduce((a, x) => a + x.recipients, 0); const rd = mr.reduce((a, x) => a + x.reads, 0);
    tiles.must_read = { value: rec ? Math.round((100 * rd) / rec) : null, detail: `${rd} / ${rec}`, posts: mr.length };
    const cm = await reports.commitmentStats(wk, scope);
    const replied = cm.filter((x) => x.body).length;
    tiles.commitments = { value: cm.length ? Math.round((100 * replied) / cm.length) : null, detail: `${replied} / ${cm.length}` };
    const tw = await tierWeek();
    tiles.bottom10 = { value: tw ? (await reports.bottom10(tw, scope)).length : null, detail: tw ? `week of ${tw}` : '', week: tw };
    const sms = await reports.smsStats(scope);
    const opted = sms.filter((x) => x.consent_sms && !x.sms_opt_out).length;
    tiles.sms_optin = { value: sms.length ? Math.round((100 * opted) / sms.length) : null, detail: `${opted} / ${sms.length}` };
    const pending = perm.isApprover(ctx.user) ? (await db.one(`SELECT count(*) AS n FROM posts WHERE status='pending_approval'`)).n : null;
    return { week: wk, tiles, pending_approvals: pending };
  }, LEAD);

  // View rate: by region + by store (scoped). Drill to people per store.
  r.get('/api/reports/views', async (ctx) => {
    const v = await videoFor(ctx);
    if (!v) return { video: null, regions: [], stores: [], totals: null };
    const stores = await reports.videoStoreStats(v.id, await perm.scopeStoreIds(ctx.user));
    return { video: v, regions: reports.rollupByRegion(stores), stores, totals: reports.totals(stores) };
  }, LEAD);
  r.get('/api/reports/views/:videoId', async (ctx) => {
    const v = await videoFor(ctx);
    const stores = await reports.videoStoreStats(v.id, await perm.scopeStoreIds(ctx.user));
    return { video: v, regions: reports.rollupByRegion(stores), stores, totals: reports.totals(stores) };
  }, LEAD);
  // Managers can see their own store's people; RM/exec/admin any store in scope.
  r.get('/api/reports/views/:videoId/store/:storeId', async (ctx) => {
    perm.atLeast(ctx.user, 'manager');
    const v = await videoFor(ctx);
    const storeId = intParam(ctx.params.storeId, 'store');
    if (!(await perm.canSeeStore(ctx.user, storeId))) throw new HttpError(403, 'forbidden');
    const store = await db.one('SELECT id, number, name FROM stores WHERE id=$1', [storeId]);
    const hp = await db.one('SELECT played_at FROM huddle_plays WHERE video_id=$1 AND store_id=$2', [v.id, storeId]);
    return { video: v, store, huddle_played_at: hp ? hp.played_at : null, people: await reports.videoPeople(v.id, storeId) };
  });

  r.get('/api/reports/must-read', async (ctx) => {
    const since = ctx.query.get('since') && /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.get('since')) ? ctx.query.get('since') : addDays(weekStart(), -21);
    return { since, posts: await reports.mustReadStats(since, await perm.scopeStoreIds(ctx.user)) };
  }, LEAD);

  r.get('/api/reports/bottom10', async (ctx) => {
    const week = ctx.query.get('week') || (await tierWeek());
    if (!week) return { week: null, stores: [] };
    return { week, stores: await reports.bottom10(week, await perm.scopeStoreIds(ctx.user)) };
  }, LEAD);

  r.get('/api/reports/sms', async (ctx) => {
    const rows = await reports.smsStats(await perm.scopeStoreIds(ctx.user));
    const byStore = new Map();
    for (const x of rows) {
      const k = x.number || 0;
      if (!byStore.has(k)) byStore.set(k, { number: x.number, store_name: x.store_name || 'Leadership / no store', people: 0, opted_in: 0, opted_out: 0, push: 0 });
      const g = byStore.get(k);
      g.people++; if (x.consent_sms && !x.sms_opt_out) g.opted_in++; if (x.sms_opt_out) g.opted_out++; if (x.has_push) g.push++;
    }
    const storeNum = ctx.query.get('store');
    const people = storeNum !== null ? rows.filter((x) => String(x.number || 0) === storeNum).map((x) => ({ id: x.id, name: x.name, role: x.role, consent_sms: x.consent_sms, sms_opt_out: x.sms_opt_out, consent_at: x.consent_at, has_push: x.has_push })) : null;
    return { stores: [...byStore.values()].sort((a, b) => (a.opted_in / a.people) - (b.opted_in / b.people)), people };
  }, LEAD);

  // ---------- Data out to Domo: /api/export/{views|reads|commitments|huddles}.csv?key=EXPORT_KEY ----------
  r.get('/api/export/:name', async (ctx) => {
    const key = ctx.query.get('key') || '';
    if (!config.exportKey || !key || !safeEqual(key, config.exportKey)) throw new HttpError(401, 'bad_export_key');
    const name = String(ctx.params.name).replace(/\.csv$/, '');
    let cols; let rows;
    if (name === 'views') {
      cols = ['video_id', 'video_title', 'video_kind', 'week', 'user_id', 'user_name', 'role', 'store_number', 'region', 'opened_at', 'seconds_watched', 'pct', 'completed', 'completed_at'];
      rows = await db.many(
        `SELECT v.id AS video_id, v.title AS video_title, v.kind AS video_kind, v.week, u.id AS user_id, u.name AS user_name, u.role,
                s.number AS store_number, r.name AS region, vv.opened_at, vv.seconds_watched, vv.pct, (vv.completed_at IS NOT NULL) AS completed, vv.completed_at
           FROM video_views vv JOIN videos v ON v.id=vv.video_id JOIN users u ON u.id=vv.user_id
           LEFT JOIN stores s ON s.id=u.store_id LEFT JOIN regions r ON r.id=s.region_id ORDER BY v.week DESC, s.number, u.name`);
    } else if (name === 'reads') {
      cols = ['post_id', 'post_type', 'post_title', 'must_read', 'sent_at', 'user_id', 'user_name', 'role', 'store_number', 'region', 'via', 'read_at'];
      rows = await db.many(
        `SELECT p.id AS post_id, p.type AS post_type, p.title AS post_title, p.must_read, p.sent_at, u.id AS user_id, u.name AS user_name, u.role,
                s.number AS store_number, r.name AS region, pr.via, pr.read_at
           FROM post_recipients pr JOIN posts p ON p.id=pr.post_id JOIN users u ON u.id=pr.user_id
           LEFT JOIN stores s ON s.id=u.store_id LEFT JOIN regions r ON r.id=s.region_id
          WHERE NOT p.private ORDER BY p.sent_at DESC, s.number`);
    } else if (name === 'commitments') {
      cols = ['week', 'store_number', 'store_name', 'region', 'manager', 'commitment', 'created_at'];
      rows = await db.many(
        `SELECT c.week, s.number AS store_number, s.name AS store_name, r.name AS region, u.name AS manager, c.body AS commitment, c.created_at
           FROM commitments c JOIN users u ON u.id=c.user_id LEFT JOIN stores s ON s.id=c.store_id LEFT JOIN regions r ON r.id=s.region_id
          ORDER BY c.week DESC, s.number`);
    } else if (name === 'huddles') {
      cols = ['video_id', 'video_title', 'week', 'store_number', 'store_name', 'region', 'played_at', 'marked_by'];
      rows = await db.many(
        `SELECT v.id AS video_id, v.title AS video_title, v.week, s.number AS store_number, s.name AS store_name, r.name AS region, hp.played_at, u.name AS marked_by
           FROM huddle_plays hp JOIN videos v ON v.id=hp.video_id JOIN stores s ON s.id=hp.store_id
           LEFT JOIN regions r ON r.id=s.region_id LEFT JOIN users u ON u.id=hp.marked_by ORDER BY v.week DESC, s.number`);
    } else throw new HttpError(404, 'not_found');
    send(ctx.res, 200, toCsv(cols, rows), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `inline; filename="${name}.csv"`, 'Cache-Control': 'no-store' });
  }, { auth: false });
};
