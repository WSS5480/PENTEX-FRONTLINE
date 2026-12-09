'use strict';
// The communication-plan automations. Each one: toggle, mode (auto | approval), editable templates.
const db = require('./db');
const config = require('./config');
const delivery = require('./delivery');
const reports = require('./reports');
const tiers = require('./tiers');
const strings = require('./i18n').en;
const { merge, firstName } = require('./util');
const { weekStart, addDays, chicagoParts, chicagoToUtc } = require('./time');
const chicagoTime = (now, h, m) => chicagoToUtc(chicagoParts(now || new Date()).date, h, m);

const AUTO_KEYS = Object.keys(strings.auto);
// Defaults: Friday Wins and personal notes need Tom's approval; personal notes are forced.
const DEFAULT_MODE = { friday_wins: 'approval', personal_notes: 'approval' };
const FORCED_APPROVAL = new Set(['personal_notes']);
const NO_SMS_DEFAULT = new Set(['view_rate_report', 'call_list', 'week3_escalation', 'tier_import']);

async function ensureDefaults() {
  for (const key of AUTO_KEYS) {
    const d = strings.auto[key];
    await db.query(
      `INSERT INTO automations(key, enabled, mode, title_template, template, sms_template, deliver_sms)
       VALUES($1,true,$2,$3,$4,$5,$6) ON CONFLICT (key) DO NOTHING`,
      [key, DEFAULT_MODE[key] || 'auto', d.title, d.body, d.sms, !NO_SMS_DEFAULT.has(key)]);
  }
}

async function get(key) { return db.one('SELECT * FROM automations WHERE key=$1', [key]); }

async function approverIds() {
  const rows = await db.many(`SELECT id FROM users WHERE active AND role='exec' AND is_approver ORDER BY id`);
  if (rows.length) return rows.map((r) => r.id);
  return (await db.many(`SELECT id FROM users WHERE active AND role='admin' ORDER BY id LIMIT 1`)).map((r) => r.id);
}

/** Optional pilot: when set, automations only reach stores in this region (plan Phase 5). */
async function pilotRegionId() {
  const v = await db.getSetting('pilot_region_id', '');
  return v ? Number(v) : null;
}
function inPilot(pilot, row) { return !pilot || Number(row.region_id) === pilot; }

/**
 * Create one automation message. Merges every var except {first_name} (merged per recipient at delivery).
 * mode auto -> delivered now; approval -> lands in Tom's approval queue.
 */
async function makePost(auto, { type, audience, vars, private: priv = false, authorId = null, mustRead = false, linkPath = '', sendAt = null }) {
  const v = { ...vars, first_name: '{first_name}' };
  const needsApproval = auto.mode === 'approval' || FORCED_APPROVAL.has(auto.key);
  const post = await db.one(
    `INSERT INTO posts(type,title,body,audience,private,must_read,deliver_push,deliver_sms,sms_text,status,send_at,source,automation_key,author_id,link_url)
     VALUES($1,$2,$3,$4,$5,$6,true,$7,$8,$9,COALESCE($13::timestamptz, now()),'automation',$10,$11,$12) RETURNING id`,
    [type, merge(auto.title_template, v), merge(auto.template, v), JSON.stringify(audience), priv, mustRead,
      auto.deliver_sms, auto.sms_template ? merge(auto.sms_template, v) : null,
      needsApproval ? 'pending_approval' : 'scheduled', auto.key, authorId, linkPath ? delivery.appUrl(linkPath) : null, sendAt]);
  if (needsApproval) { require('./approvals').notifyApproversSoon(); return { id: post.id, draft: true }; }
  // A future send time is picked up by the scheduled-post sender; otherwise deliver now.
  if (sendAt && new Date(sendAt) > new Date()) return { id: post.id, draft: false, scheduled: true };
  await delivery.deliverPost(post.id);
  return { id: post.id, draft: false };
}

function storeName(r) { return `Store ${r.number} - ${r.store_name}`; }
function metricLabel(m) { return strings.metric[m] || (m ? String(m).replace(/_/g, ' ') : 'your focus metric'); }

async function storeContext(storeId) {
  return db.one(
    // Private alerts only ever go to an ACTIVE user who still holds the role (defense in depth against
    // stale pointers: a demoted manager or moved RM must not get bottom-10 alerts).
    `SELECT s.id, s.number, s.name AS store_name, s.region_id, m.id AS manager_user_id,
            m.name AS manager_name, rm.id AS rm_user_id, rm.name AS rm_name, rm.booking_link AS rm_booking
       FROM stores s LEFT JOIN users m ON m.id=s.manager_user_id AND m.active AND m.role='manager' AND m.store_id=s.id
       LEFT JOIN regions r ON r.id=s.region_id LEFT JOIN users rm ON rm.id=r.rm_user_id AND rm.active AND rm.role='rm'
      WHERE s.id=$1`, [storeId]);
}

async function playbookLinks(metric) {
  const pb = metric ? await db.one('SELECT id, clip_video_id FROM playbooks WHERE metric=$1', [metric]) : null;
  const playbook_link = delivery.appUrl(pb ? `/playbook/${metric}` : '/playbooks');
  const clip_link = pb && pb.clip_video_id ? delivery.appUrl(`/video/${pb.clip_video_id}`) : playbook_link;
  return { playbook_link, clip_link };
}

/** Tier week to use. strict: must be exactly the current week (Monday alerts). */
async function tierWeek(now, strict) {
  const wk = weekStart(now);
  const has = await db.one('SELECT 1 FROM tiers WHERE week=$1 LIMIT 1', [wk]);
  if (has) return wk;
  if (strict) return null;
  const r = await db.one('SELECT max(week) AS w FROM tiers WHERE week <= $1', [wk]);
  return r && r.w ? r.w : null;
}

const NO_DATA = { skipped: 'no_tier_data' };

// ---------------- jobs ----------------

async function runBottom10Alert(now) {
  const auto = await get('bottom10_alert'); if (!auto.enabled) return { skipped: 'disabled' };
  const wk = await tierWeek(now, true); if (!wk) return NO_DATA;
  const pilot = await pilotRegionId();
  const rows = (await tiers.weekRows(wk)).filter((r) => r.tier === 'bottom10' && inPilot(pilot, r));
  let n = 0;
  for (const r of rows) {
    const c = await storeContext(r.store_id);
    const users = [c.manager_user_id, c.rm_user_id].filter(Boolean);
    if (!users.length) continue;
    const links = await playbookLinks(r.red_metric);
    await makePost(auto, {
      type: 'note_to_manager', private: true, mustRead: true, audience: { users },
      vars: { store: storeName(r), red_metric: metricLabel(r.red_metric), ...links, booking_link: c.rm_booking || '(ask your RM for a time)', gap: r.gap ?? '', pastdue_pct: r.pastdue_pct ?? '', streak: r.streak ?? 0 },
      linkPath: `/playbook/${r.red_metric || ''}`,
    });
    n++;
  }
  return { stores: n };
}

function improved(cur, prev) {
  if (!cur) return false;
  if (cur.tier !== 'bottom10') return true;
  if (cur.red_value != null && prev && prev.red_value != null) {
    const metric = prev.red_metric || cur.red_metric;
    return tiers.LOWER_IS_BETTER.has(metric) ? cur.red_value < prev.red_value : cur.red_value > prev.red_value;
  }
  if (cur.rank != null && prev && prev.rank != null) return cur.rank < prev.rank;
  return false;
}

async function runDay7Recheck(now) {
  const good = await get('day7_progress'); const visit = await get('day7_visit');
  if (!good.enabled && !visit.enabled) return { skipped: 'disabled' };
  const wk = await tierWeek(now, true); if (!wk) return NO_DATA;
  const prevWk = addDays(wk, -7);
  const pilot = await pilotRegionId();
  const prev = (await tiers.weekRows(prevWk)).filter((r) => r.tier === 'bottom10' && inPilot(pilot, r));
  const cur = new Map((await tiers.weekRows(wk)).map((r) => [r.store_id, r]));
  const tom = (await approverIds())[0] || null;
  let progress = 0; let visits = 0;
  for (const p of prev) {
    const c = await storeContext(p.store_id);
    const vars = { store: storeName(p), red_metric: metricLabel(p.red_metric) };
    if (improved(cur.get(p.store_id), p)) {
      if (!good.enabled || !c.manager_user_id) continue;
      await makePost(good, { type: 'note_to_manager', private: true, authorId: tom, audience: { users: [c.manager_user_id] }, vars });
      progress++;
    } else {
      if (!visit.enabled || !c.rm_user_id) continue;
      await makePost(visit, { type: 'note_to_manager', private: true, audience: { users: [c.rm_user_id] }, vars });
      visits++;
    }
  }
  return { progress, visits };
}

async function runWeek3Escalation(now) {
  const auto = await get('week3_escalation'); if (!auto.enabled) return { skipped: 'disabled' };
  const wk = await tierWeek(now, true); if (!wk) return NO_DATA;
  const w1 = addDays(wk, -7); const w2 = addDays(wk, -14);
  const pilot = await pilotRegionId();
  const rows = await db.many(
    `SELECT a.store_id, a.red_metric, a.red_value AS v0, a.rank AS r0, c.red_value AS v2, c.rank AS r2, c.red_metric AS m2,
            s.number, s.name AS store_name, s.region_id, s.turnaround_since
       FROM tiers a JOIN tiers b ON b.store_id=a.store_id AND b.week=$2 AND b.tier='bottom10'
       JOIN tiers c ON c.store_id=a.store_id AND c.week=$3 AND c.tier='bottom10'
       JOIN stores s ON s.id=a.store_id
      WHERE a.week=$1 AND a.tier='bottom10'`, [wk, w1, w2]);
  const toms = await approverIds();
  let n = 0;
  for (const r of rows.filter((x) => inPilot(pilot, x))) {
    const better = improved({ tier: 'bottom10', red_value: r.v0, rank: r.r0, red_metric: r.red_metric }, { red_value: r.v2, rank: r.r2, red_metric: r.m2 });
    if (better) continue;
    // Already escalated into a 90-day plan that is still running: don't re-alert every week.
    if (r.turnaround_since && r.turnaround_since > addDays(wk, -90)) continue;
    const c = await storeContext(r.store_id);
    await db.query('UPDATE stores SET turnaround_since=$2 WHERE id=$1', [r.store_id, wk]);
    if (!toms.length) continue;
    await makePost(auto, {
      type: 'note_to_manager', private: true, audience: { users: toms },
      vars: { store: storeName(r), red_metric: metricLabel(r.red_metric), manager_name: c.manager_name || 'the store manager' },
    });
    n++;
  }
  return { escalated: n };
}

async function topStoreName(wk) {
  const r = await db.one(`SELECT s.number, s.name FROM tiers t JOIN stores s ON s.id=t.store_id WHERE t.week=$1 AND t.tier='top10' ORDER BY t.rank NULLS LAST LIMIT 1`, [wk]);
  return r ? `Store ${r.number} (${r.name})` : strings.default_tip_store;
}

async function runMiddleNudge(now) {
  const auto = await get('middle_nudge'); if (!auto.enabled) return { skipped: 'disabled' };
  const wk = await tierWeek(now, false); if (!wk) return NO_DATA;
  const pilot = await pilotRegionId();
  const top = await topStoreName(wk);
  const rows = (await tiers.weekRows(wk)).filter((r) => r.tier === 'middle' && r.gap != null && inPilot(pilot, r));
  for (const r of rows) {
    await makePost(auto, { type: 'wednesday_pulse', audience: { stores: [r.store_id] }, vars: { store: storeName(r), gap: r.gap, top_store: top, link: delivery.appUrl('/leaderboard') } });
  }
  return { stores: rows.length };
}

async function runMidweekPulse(now) {
  const auto = await get('midweek_pulse');
  const out = {};
  const wk = await tierWeek(now, false); if (!wk) return NO_DATA;
  const pilot = await pilotRegionId();
  const rows = (await tiers.weekRows(wk)).filter((r) => inPilot(pilot, r));
  if (auto.enabled) {
    const lb = rows.filter((r) => r.tier === 'top10').map((r) => `#${r.rank ?? '-'} Store ${r.number}`).join(', ') || '-';
    for (const r of rows) {
      const over = r.pastdue_pct != null && r.pastdue_pct > config.pastDueTarget;
      await makePost(auto, {
        type: 'wednesday_pulse', audience: { stores: [r.store_id] },
        vars: { store: storeName(r), pastdue_pct: r.pastdue_pct ?? '-', target: config.pastDueTarget, streak: r.streak ?? 0, leaderboard: lb, status: over ? 'Over target - work it down before Saturday.' : 'On target - keep the streak alive!', link: delivery.appUrl('/store') },
      });
    }
    out.pulse = rows.length;
  }
  // Thursday call list -> each RM (private).
  const cl = await get('call_list');
  if (cl.enabled) {
    const list = (await reports.callList(wk, addDays(wk, -7), null)).filter((r) => inPilot(pilot, r));
    const byRegion = new Map();
    for (const r of list) { if (!byRegion.has(r.region_id)) byRegion.set(r.region_id, []); byRegion.get(r.region_id).push(r); }
    let n = 0;
    for (const [regionId, stores] of byRegion) {
      const rg = await db.one(`SELECT r.rm_user_id FROM regions r JOIN users u ON u.id=r.rm_user_id AND u.active AND u.role='rm' WHERE r.id=$1`, [regionId]);
      if (!rg || !rg.rm_user_id) continue;
      await makePost(cl, {
        type: 'note_to_manager', private: true, audience: { users: [rg.rm_user_id] }, linkPath: '/rm',
        vars: { target: config.pastDueTarget, stores: stores.map((s) => `Store ${s.number} ${s.store_name}: ${s.this_week}% (last wk ${s.last_week}%)`).join('\n') },
      });
      n++;
    }
    out.call_lists = n;
  }
  return out;
}

async function runFridayWins(now) {
  const auto = await get('friday_wins'); if (!auto.enabled) return { skipped: 'disabled' };
  const wk = await tierWeek(now, false); if (!wk) return NO_DATA;
  const rows = await tiers.weekRows(wk);
  const pilot = await pilotRegionId();
  const fmt = (arr) => arr.map((r) => `Store ${r.number} ${r.store_name}`).join(', ') || '-';
  const tom = (await approverIds())[0] || null;
  await makePost(auto, {
    type: 'friday_wins', authorId: tom, audience: pilot ? { regions: [pilot] } : { all: true }, linkPath: '/leaderboard',
    // Drafted at noon so Tom can approve before the plan's 3 PM send; approval keeps this send time.
    sendAt: chicagoTime(now, 15, 0),
    vars: { top10: fmt(rows.filter((r) => r.tier === 'top10')), most_improved: fmt(rows.filter((r) => r.tier === 'most_improved')), link: delivery.appUrl('/leaderboard') },
  });
  return { posts: 1 };
}

async function runSaturdayRally() {
  const auto = await get('saturday_rally'); if (!auto.enabled) return { skipped: 'disabled' };
  const pilot = await pilotRegionId();
  const tom = (await approverIds())[0] || null;
  await makePost(auto, { type: 'saturday_rally', authorId: tom, audience: pilot ? { regions: [pilot], roles: ['staff', 'manager'] } : { roles: ['staff', 'manager'] }, vars: {} });
  return { posts: 1 };
}

async function runPersonalNotes(now) {
  const auto = await get('personal_notes'); if (!auto.enabled) return { skipped: 'disabled' };
  const wk = await tierWeek(now, true); if (!wk) return NO_DATA;
  const pilot = await pilotRegionId();
  const tom = (await approverIds())[0] || null;
  const rows = (await tiers.weekRows(wk)).filter((r) => (r.tier === 'top10' || r.tier === 'most_improved') && inPilot(pilot, r));
  let n = 0;
  for (const r of rows) {
    const c = await storeContext(r.store_id);
    if (!c.manager_user_id) continue;
    // Pre-merge first_name: one note per manager, Tom sees the real name when approving.
    const fn = firstName(c.manager_name);
    const a = { ...auto, title_template: auto.title_template.replace(/\{first_name\}/g, fn), template: auto.template.replace(/\{first_name\}/g, fn), sms_template: auto.sms_template.replace(/\{first_name\}/g, fn) };
    await makePost(a, {
      type: 'note_to_manager', private: true, authorId: tom, audience: { users: [c.manager_user_id] },
      vars: { store: storeName(r), tier_label: strings.tier[r.tier].toLowerCase(), rank: r.rank ?? '-', gap: r.gap ?? '', streak: r.streak ?? 0, pastdue_pct: r.pastdue_pct ?? '' }, // {link} = this post (merged at delivery)
    });
    n++;
  }
  return { drafts: n };
}

async function runViewRateReport(now) {
  const auto = await get('view_rate_report'); if (!auto.enabled) return { skipped: 'disabled' };
  const video = await reports.currentMondayVideo(weekStart(now));
  if (!video) return { skipped: 'no_video' };
  const toms = await approverIds();
  const rms = await db.many(`SELECT DISTINCT r.rm_user_id AS id FROM regions r JOIN users u ON u.id=r.rm_user_id AND u.active AND u.role='rm' WHERE r.rm_user_id IS NOT NULL`);
  const send = async (userIds, scope) => {
    const stats = await reports.videoStoreStats(video.id, scope);
    const t = reports.totals(stats);
    const lowest = [...stats].sort((a, b) => a.rate - b.rate).slice(0, 5).map((s) => `Store ${s.number} ${s.rate}%`).join(', ') || '-';
    await makePost(auto, {
      type: 'announcement', private: true, audience: { users: userIds }, linkPath: `/reports/views/${video.id}`,
      vars: { video_title: video.title, rate: t.rate, completed: t.completed, people: t.people, huddles: t.huddles, stores: t.stores, lowest, link: delivery.appUrl(`/reports/views/${video.id}`) },
    });
  };
  if (toms.length) await send(toms, null);
  for (const rm of rms) {
    const regions = await db.many('SELECT id FROM regions WHERE rm_user_id=$1', [rm.id]);
    const stores = await db.many('SELECT id FROM stores WHERE region_id = ANY($1::int[]) AND active', [regions.map((r) => r.id)]);
    await send([rm.id], stores.map((s) => s.id));
  }
  return { reports: (toms.length ? 1 : 0) + rms.length };
}

// Plan: Domo writes the tier file Monday ~6 AM; the import job starts 5:30. Until THIS week's rows are in,
// keep retrying (claim released), at most every TIER_RETRY_MS, so the Monday automations fire once it lands.
const TIER_RETRY_MS = 10 * 60 * 1000;
let lastTierAttempt = 0;
async function runTierImport(now = new Date()) {
  const auto = await get('tier_import'); if (!auto.enabled) return { skipped: 'disabled' };
  const wk = weekStart(now);
  if (await db.one('SELECT 1 FROM tiers WHERE week=$1 LIMIT 1', [wk])) return { already_have_week: wk };
  const url = await db.getSetting('tier_csv_url', '');
  const domoOn = config.domo.tierDatasetId && require('./domo').configured();
  if (!domoOn && !url) return { skipped: 'no_source' };
  const t = now.getTime();
  if (lastTierAttempt && t - lastTierAttempt < TIER_RETRY_MS && t >= lastTierAttempt) return { skipped: 'no_tier_data', waiting: true };
  lastTierAttempt = t;
  let out;
  try { out = domoOn ? await tiers.importFromDomo() : await tiers.importFromUrl(url); } catch (e) {
    console.error('[tier_import] failed, will retry:', e.message);
    return { skipped: 'no_tier_data', error: e.message };
  }
  if (!(await db.one('SELECT 1 FROM tiers WHERE week=$1 LIMIT 1', [wk]))) return { skipped: 'no_tier_data', imported: out.imported, weeks: out.weeks };
  return out;
}
function resetTierRetry() { lastTierAttempt = 0; }

module.exports = {
  AUTO_KEYS, ensureDefaults, get, makePost, approverIds, improved,
  runBottom10Alert, runDay7Recheck, runWeek3Escalation, runMiddleNudge, runMidweekPulse,
  runFridayWins, runSaturdayRally, runPersonalNotes, runViewRateReport, runTierImport, resetTierRetry,
};
