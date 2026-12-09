'use strict';
// Weekly tier file: import (CSV text / CSV URL / Domo dataset) and lookups.
const db = require('./db');
const domo = require('./domo');
const { csvObjects, pick } = require('./util');
const { weekStart } = require('./time');

const TIER_ALIASES = {
  top10: 'top10', top_10: 'top10', top: 'top10',
  most_improved: 'most_improved', mostimproved: 'most_improved', improved: 'most_improved',
  middle: 'middle', mid: 'middle',
  bottom10: 'bottom10', bottom_10: 'bottom10', bottom: 'bottom10',
};
const METRIC_ALIASES = {
  past_due: 'past_due', pastdue: 'past_due', past_due_pct: 'past_due', '15_day_past_due': 'past_due',
  charge_offs: 'charge_offs', chargeoffs: 'charge_offs', charge_off: 'charge_offs',
  new_agreements: 'new_agreements', agreements: 'new_agreements', net_agreements: 'new_agreements',
  idle_inventory: 'idle_inventory', idle: 'idle_inventory',
};
const norm = (v) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const normTier = (v) => TIER_ALIASES[norm(v)] || null;
const normMetric = (v) => (v ? METRIC_ALIASES[norm(v)] || norm(v) : null);
/** For these metrics a lower value is better. */
const LOWER_IS_BETTER = new Set(['past_due', 'charge_offs', 'idle_inventory']);

function num(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[%,$\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}
function parseWeek(v, fallback) {
  const s = String(v || '').trim();
  if (!s) return fallback;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return weekStart(new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00-06:00`));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? '20' + m[3] : m[3];
    return weekStart(new Date(`${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}T12:00:00-06:00`));
  }
  return null;
}

/**
 * Import tier rows from CSV text. Returns {imported, errors:[{line, error}], weeks:[...]}.
 * Rows for unknown stores are reported, not silently dropped.
 */
async function importTierCsv(text, source = 'csv') {
  const rows = csvObjects(text);
  const stores = await db.many('SELECT id, number FROM stores');
  const byNumber = new Map(stores.map((s) => [String(s.number), s.id]));
  const defaultWeek = weekStart();
  const errors = []; const weeks = new Set(); let imported = 0;
  for (const r of rows) {
    const storeNum = String(num(pick(r, ['store', 'store_number', 'store_no', 'store_num', 'store_id'])) ?? '');
    const storeId = byNumber.get(storeNum);
    if (!storeId) { errors.push({ line: r._line, error: `unknown store "${pick(r, ['store', 'store_number'])}"` }); continue; }
    const tier = normTier(pick(r, ['tier', 'group', 'tier_group']));
    if (!tier) { errors.push({ line: r._line, error: `bad tier "${pick(r, ['tier'])}"` }); continue; }
    const week = parseWeek(pick(r, ['week', 'week_start', 'week_of', 'date']), defaultWeek);
    if (!week) { errors.push({ line: r._line, error: `bad week "${pick(r, ['week'])}"` }); continue; }
    await db.query(
      `INSERT INTO tiers(week,store_id,tier,focus_metric,red_metric,red_value,gap,pastdue_pct,streak,rank,source,imported_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
       ON CONFLICT (week,store_id) DO UPDATE SET tier=EXCLUDED.tier, focus_metric=EXCLUDED.focus_metric,
         red_metric=EXCLUDED.red_metric, red_value=EXCLUDED.red_value, gap=EXCLUDED.gap, pastdue_pct=EXCLUDED.pastdue_pct,
         streak=EXCLUDED.streak, rank=EXCLUDED.rank, source=EXCLUDED.source, imported_at=now()`,
      [week, storeId, tier,
        normMetric(pick(r, ['focus_metric', 'focus'])),
        normMetric(pick(r, ['red_metric', 'red'])),
        num(pick(r, ['red_value', 'red_metric_value'])),
        num(pick(r, ['gap', 'gap_to_top_10', 'gap_to_top10', 'agreements_gap'])),
        num(pick(r, ['pastdue_pct', 'past_due_15', '15_day_past_due', '15_day_past_due_pct', 'past_due_15_pct', 'past_due_pct'])),
        num(pick(r, ['streak', 'weeks_at_target', 'weeks_at_target_streak'])),
        num(pick(r, ['rank'])),
        source]);
    imported++; weeks.add(week);
  }
  return { imported, errors, weeks: [...weeks] };
}

async function importFromUrl(url) {
  if (!/^https:\/\//i.test(url)) throw new Error('CSV URL must start with https://');
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`fetch failed: ${r.status}`);
  const text = await r.text();
  if (text.length > 5 * 1024 * 1024) throw new Error('file too large');
  return importTierCsv(text, 'url');
}

async function importFromDomo() {
  const text = await domo.datasetCsv(require('./config').domo.tierDatasetId);
  return importTierCsv(text, 'domo');
}

async function latestWeek() {
  const r = await db.one('SELECT max(week) AS w FROM tiers');
  return r && r.w ? r.w : null;
}

/** Tier rows for a week joined to store info. */
async function weekRows(week) {
  return db.many(
    `SELECT t.*, s.number, s.name AS store_name, s.state, s.region_id, s.manager_user_id
       FROM tiers t JOIN stores s ON s.id=t.store_id WHERE t.week=$1 AND s.active
      ORDER BY t.rank NULLS LAST, s.number`, [week]);
}

/**
 * Public leaderboard: top 10 + most improved + (optionally) the viewer's own store.
 * Bottom-10 stores are NEVER included unless it is the viewer's own store AND the viewer
 * may see it (caller passes ownStoreRow already filtered by perm.canSeeBottom10For).
 */
async function publicLeaderboard(week) {
  const rows = await weekRows(week);
  return {
    top10: rows.filter((r) => r.tier === 'top10').map(publicRow),
    most_improved: rows.filter((r) => r.tier === 'most_improved').map(publicRow),
  };
}
function publicRow(r) {
  return { store_id: r.store_id, number: r.number, name: r.store_name, state: r.state, rank: r.tier === 'top10' ? r.rank : null, tier: r.tier };
}

module.exports = { importTierCsv, importFromUrl, importFromDomo, latestWeek, weekRows, publicLeaderboard, normTier, normMetric, LOWER_IS_BETTER, num };
