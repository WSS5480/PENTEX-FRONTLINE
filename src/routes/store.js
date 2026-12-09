'use strict';
const db = require('../db');
const perm = require('../perm');
const tiers = require('../tiers');
const reports = require('../reports');
const { HttpError, intParam, dateParam } = require('../http');
const { weekStart, addDays } = require('../time');

/** Strip what this viewer may not see from a tier row (bottom-10 privacy, enforced here). */
async function privateTierView(user, row) {
  if (!row) return null;
  const seeAll = await perm.canSeeBottom10For(user, row.store_id);
  const out = {
    week: row.week, store_id: row.store_id, tier: row.tier, rank: row.rank, gap: row.gap,
    pastdue_pct: row.pastdue_pct, streak: row.streak, focus_metric: row.focus_metric,
    red_metric: row.red_metric, red_value: row.red_value,
  };
  if (!seeAll) {
    // Hide tier + rank for BOTH middle and bottom-10 stores. Hiding them only for bottom 10 made
    // "no tier, no rank" itself the tell. Viewers without bottom-10 rights only ever see the public
    // tiers (top 10, most improved).
    if (row.tier === 'bottom10' || row.tier === 'middle') { out.tier = null; out.rank = null; }
    delete out.red_metric; delete out.red_value;
  }
  return out;
}

async function currentTierWeek() {
  const wk = weekStart();
  const r = await db.one('SELECT max(week) AS w FROM tiers WHERE week <= $1', [wk]);
  return r && r.w ? r.w : await tiers.latestWeek();
}

module.exports = (r) => {
  r.get('/api/weeks', async () => {
    const rows = await db.many('SELECT DISTINCT week FROM tiers ORDER BY week DESC LIMIT 26');
    return { weeks: rows.map((x) => x.week), current: weekStart() };
  });

  r.get('/api/stores/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    if (!(await perm.canSeeStore(ctx.user, id))) throw new HttpError(403, 'forbidden');
    const store = await db.one(
      `SELECT s.id, s.number, s.name, s.state, s.region_id, s.turnaround_since, r.name AS region,
              m.id AS manager_id, m.name AS manager_name, rm.id AS rm_id, rm.name AS rm_name, rm.booking_link AS rm_booking
         FROM stores s LEFT JOIN regions r ON r.id=s.region_id LEFT JOIN users m ON m.id=s.manager_user_id
         LEFT JOIN users rm ON rm.id=r.rm_user_id WHERE s.id=$1`, [id]);
    if (!store) throw new HttpError(404, 'not_found');
    const seeB10 = await perm.canSeeBottom10For(ctx.user, id);
    if (!seeB10) delete store.turnaround_since;
    const week = await currentTierWeek();
    const tierRow = week ? await db.one('SELECT * FROM tiers WHERE week=$1 AND store_id=$2', [week, id]) : null;
    const history = await db.many('SELECT * FROM tiers WHERE store_id=$1 ORDER BY week DESC LIMIT 8', [id]);
    const out = { store, week, tier: await privateTierView(ctx.user, tierRow), history: [] };
    for (const h of history) out.history.push(await privateTierView(ctx.user, h));
    const video = await reports.currentMondayVideo(weekStart());
    if (video) {
      const [st] = await reports.videoStoreStats(video.id, [id]);
      out.video = { id: video.id, title: video.title, week: video.week, huddle_played_at: st ? st.huddle_played_at : null };
      if (perm.RANK[ctx.user.role] >= perm.RANK.manager && st) Object.assign(out.video, { people: st.people, opened: st.opened, completed: st.completed, rate: st.rate });
    }
    if (perm.RANK[ctx.user.role] >= perm.RANK.manager) {
      const wk = weekStart();
      out.commitment = await db.one(
        `SELECT c.body, c.created_at, u.name FROM commitments c JOIN users u ON u.id=c.user_id WHERE c.store_id=$1 AND c.week=$2 ORDER BY c.id DESC LIMIT 1`, [id, wk]);
    }
    if (['rm', 'exec', 'admin'].includes(ctx.user.role)) {
      out.rm_notes = await db.many(
        `SELECT n.id, n.week, n.body, n.updated_at, u.name AS author FROM rm_notes n LEFT JOIN users u ON u.id=n.author_id
          WHERE n.store_id=$1 ORDER BY n.week DESC, n.id DESC LIMIT 12`, [id]);
    }
    return out;
  });

  // Public leaderboard: top 10 + most improved + the viewer's own store. Never bottom 10.
  r.get('/api/leaderboard', async (ctx) => {
    const week = await currentTierWeek();
    if (!week) return { week: null, top10: [], most_improved: [], mine: null };
    const lb = await tiers.publicLeaderboard(week);
    let mine = null;
    if (ctx.user.store_id) {
      const row = await db.one('SELECT * FROM tiers WHERE week=$1 AND store_id=$2', [week, ctx.user.store_id]);
      mine = await privateTierView(ctx.user, row);
      const s = await db.one('SELECT number, name FROM stores WHERE id=$1', [ctx.user.store_id]);
      if (mine && s) Object.assign(mine, { number: s.number, name: s.name });
    }
    return { week, ...lb, mine };
  });

  // Full tier list (incl. bottom 10) — RM (own region) / exec / admin only.
  r.get('/api/tiers', async (ctx) => {
    perm.need(ctx.user, 'rm', 'exec', 'admin');
    const week = dateParam(ctx.query.get('week')) || (await currentTierWeek());
    if (!week) return { week: null, rows: [] };
    const scope = await perm.scopeStoreIds(ctx.user);
    const rows = (await tiers.weekRows(week)).filter((x) => scope === null || scope.includes(x.store_id));
    return { week, rows };
  });

  // ---------- Manager weekly commitment ----------
  r.get('/api/commitments/mine', async (ctx) => {
    perm.need(ctx.user, 'manager');
    const c = await db.one('SELECT body, created_at, updated_at, week FROM commitments WHERE user_id=$1 AND week=$2', [ctx.user.id, weekStart()]);
    return { week: weekStart(), commitment: c };
  });

  r.post('/api/commitments', async (ctx) => {
    perm.need(ctx.user, 'manager');
    const body = String((await ctx.body()).body || '').trim().slice(0, 500);
    if (body.length < 3) throw new HttpError(400, 'commitment_required');
    const c = await db.one(
      `INSERT INTO commitments(user_id,store_id,week,body) VALUES($1,$2,$3,$4)
       ON CONFLICT (user_id,week) DO UPDATE SET body=EXCLUDED.body, updated_at=now() RETURNING body, week, created_at`,
      [ctx.user.id, ctx.user.store_id, weekStart(), body]);
    return { commitment: c };
  });

  r.get('/api/commitments', async (ctx) => {
    perm.need(ctx.user, 'rm', 'exec', 'admin');
    const week = dateParam(ctx.query.get('week')) || weekStart();
    const rows = await reports.commitmentStats(week, await perm.scopeStoreIds(ctx.user));
    return { week, rows, replied: rows.filter((x) => x.body).length, total: rows.length };
  });

  // ---------- Playbooks ----------
  r.get('/api/playbooks', async () => ({
    playbooks: await db.many(`SELECT p.id, p.metric, p.title, p.clip_video_id, p.updated_at, v.title AS clip_title FROM playbooks p LEFT JOIN videos v ON v.id=p.clip_video_id ORDER BY p.metric`),
  }));
  r.get('/api/playbooks/:metric', async (ctx) => {
    const p = await db.one(`SELECT p.*, v.title AS clip_title, v.media_id AS clip_media_id FROM playbooks p LEFT JOIN videos v ON v.id=p.clip_video_id WHERE p.metric=$1`, [ctx.params.metric]);
    if (!p) throw new HttpError(404, 'not_found');
    return { playbook: p };
  });
  r.put('/api/playbooks/:metric', async (ctx) => {
    perm.need(ctx.user, 'admin', 'exec', 'rm');
    const metric = String(ctx.params.metric).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
    if (!metric) throw new HttpError(400, 'bad_metric');
    const b = await ctx.body();
    const title = String(b.title || '').trim().slice(0, 200);
    if (!title) throw new HttpError(400, 'title_required');
    const clip = b.clip_video_id ? Number(b.clip_video_id) : null;
    if (clip && !(await db.one('SELECT 1 FROM videos WHERE id=$1', [clip]))) throw new HttpError(400, 'bad_video');
    const p = await db.one(
      `INSERT INTO playbooks(metric,title,body,clip_video_id) VALUES($1,$2,$3,$4)
       ON CONFLICT (metric) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body, clip_video_id=EXCLUDED.clip_video_id, updated_at=now() RETURNING *`,
      [metric, title, String(b.body || '').slice(0, 20000), clip]);
    return { playbook: p };
  });

  // ---------- RM tools ----------
  r.get('/api/rm/stores', async (ctx) => {
    perm.need(ctx.user, 'rm', 'exec', 'admin');
    const scope = await perm.scopeStoreIds(ctx.user);
    const week = await currentTierWeek();
    const wk = weekStart();
    const regionFilter = ctx.query.get('region_id') ? Number(ctx.query.get('region_id')) : null;
    const rows = await db.many(
      `SELECT s.id, s.number, s.name, s.state, s.region_id, r.name AS region, m.name AS manager_name, s.turnaround_since,
              t.tier, t.rank, t.gap, t.pastdue_pct, t.streak, t.red_metric,
              (SELECT body FROM rm_notes n WHERE n.store_id=s.id AND n.week=$2 AND n.author_id=$4) AS my_note,
              (SELECT body FROM commitments c WHERE c.store_id=s.id AND c.week=$2 ORDER BY c.id DESC LIMIT 1) AS commitment
         FROM stores s LEFT JOIN regions r ON r.id=s.region_id LEFT JOIN users m ON m.id=s.manager_user_id
         LEFT JOIN tiers t ON t.store_id=s.id AND t.week=$1
        WHERE s.active AND ($3::int[] IS NULL OR s.id = ANY($3::int[])) AND ($5::int IS NULL OR s.region_id=$5)
        ORDER BY (t.tier='bottom10') DESC, t.rank NULLS LAST, s.number`, [week, wk, scope, ctx.user.id, regionFilter]);
    return { week, note_week: wk, stores: rows };
  });

  r.post('/api/rm/notes', async (ctx) => {
    perm.need(ctx.user, 'rm', 'exec', 'admin');
    const b = await ctx.body();
    const storeId = intParam(b.store_id, 'store');
    if (!(await perm.canSeeStore(ctx.user, storeId))) throw new HttpError(403, 'forbidden');
    const body = String(b.body || '').trim().slice(0, 600);
    const week = weekStart();
    if (!body) { await db.query('DELETE FROM rm_notes WHERE store_id=$1 AND week=$2 AND author_id=$3', [storeId, week, ctx.user.id]); return { ok: true, deleted: true }; }
    const n = await db.one(
      `INSERT INTO rm_notes(store_id,week,author_id,body) VALUES($1,$2,$3,$4)
       ON CONFLICT (store_id,week,author_id) DO UPDATE SET body=EXCLUDED.body, updated_at=now() RETURNING *`, [storeId, week, ctx.user.id, body]);
    return { note: n };
  });

  r.get('/api/rm/call-list', async (ctx) => {
    perm.need(ctx.user, 'rm', 'exec', 'admin');
    const week = await currentTierWeek();
    if (!week) return { week: null, stores: [] };
    return { week, stores: await reports.callList(week, addDays(week, -7), await perm.scopeStoreIds(ctx.user)) };
  });
};

module.exports.privateTierView = privateTierView;
