'use strict';
// Reporting queries. Every function takes a store scope: null = all stores, or an array of store ids.
const db = require('./db');
const config = require('./config');

const scopeSql = (col, idx) => `($${idx}::int[] IS NULL OR ${col} = ANY($${idx}::int[]))`;

async function currentMondayVideo(week = null) {
  if (week) {
    const v = await db.one(`SELECT * FROM videos WHERE kind='monday' AND week=$1 ORDER BY id DESC LIMIT 1`, [week]);
    if (v) return v;
  }
  return db.one(`SELECT * FROM videos WHERE kind='monday' ORDER BY week DESC, id DESC LIMIT 1`);
}

/** Per-store view stats for one video. People = active staff + managers of the store. */
async function videoStoreStats(videoId, scope) {
  const rows = await db.many(
    `SELECT s.id AS store_id, s.number, s.name, s.state, s.region_id, r.name AS region,
            count(u.id) AS people,
            count(vv.user_id) AS opened,
            count(vv.completed_at) AS completed,
            hp.played_at AS huddle_played_at
       FROM stores s
       LEFT JOIN regions r ON r.id=s.region_id
       LEFT JOIN users u ON u.store_id=s.id AND u.active AND u.role IN ('staff','manager')
       LEFT JOIN video_views vv ON vv.user_id=u.id AND vv.video_id=$1
       LEFT JOIN huddle_plays hp ON hp.store_id=s.id AND hp.video_id=$1
      WHERE s.active AND ${scopeSql('s.id', 2)}
      GROUP BY s.id, r.name, hp.played_at
      ORDER BY s.number`, [videoId, scope]);
  rows.forEach((x) => { x.rate = x.people ? Math.round((100 * x.completed) / x.people) : 0; });
  return rows;
}

function rollupByRegion(storeRows) {
  const m = new Map();
  for (const s of storeRows) {
    const k = s.region_id || 0;
    if (!m.has(k)) m.set(k, { region_id: s.region_id, region: s.region || '(no region)', stores: 0, people: 0, opened: 0, completed: 0, huddles: 0 });
    const g = m.get(k);
    g.stores++; g.people += s.people; g.opened += s.opened; g.completed += s.completed; if (s.huddle_played_at) g.huddles++;
  }
  return [...m.values()].map((g) => ({ ...g, rate: g.people ? Math.round((100 * g.completed) / g.people) : 0 }))
    .sort((a, b) => a.region.localeCompare(b.region));
}

async function videoPeople(videoId, storeId) {
  return db.many(
    `SELECT u.id, u.name, u.role, vv.opened_at, COALESCE(vv.pct,0) AS pct, COALESCE(vv.seconds_watched,0) AS seconds_watched, vv.completed_at
       FROM users u LEFT JOIN video_views vv ON vv.user_id=u.id AND vv.video_id=$1
      WHERE u.store_id=$2 AND u.active AND u.role IN ('staff','manager')
      ORDER BY (vv.completed_at IS NULL), u.role DESC, u.name`, [videoId, storeId]);
}

function totals(storeRows) {
  const t = storeRows.reduce((a, s) => ({ people: a.people + s.people, opened: a.opened + s.opened, completed: a.completed + s.completed, huddles: a.huddles + (s.huddle_played_at ? 1 : 0) }), { people: 0, opened: 0, completed: 0, huddles: 0 });
  t.stores = storeRows.length;
  t.rate = t.people ? Math.round((100 * t.completed) / t.people) : 0;
  t.huddle_pct = t.stores ? Math.round((100 * t.huddles) / t.stores) : 0;
  return t;
}

/** Must-read posts sent since `sinceDate` with read counts limited to recipients in scope. */
async function mustReadStats(sinceDate, scope) {
  const rows = await db.many(
    `SELECT p.id, p.title, p.type, p.sent_at,
            count(pr.user_id) AS recipients, count(pr.read_at) AS reads
       FROM posts p
       JOIN post_recipients pr ON pr.post_id=p.id
       JOIN users u ON u.id=pr.user_id
      WHERE p.must_read AND p.status='sent' AND p.sent_at >= $1::date
        AND (${scopeSql('u.store_id', 2)})
      GROUP BY p.id ORDER BY p.sent_at DESC`, [sinceDate, scope]);
  rows.forEach((r) => { r.rate = r.recipients ? Math.round((100 * r.reads) / r.recipients) : 0; });
  return rows;
}

/** Read receipts for one post grouped by store (scope-limited). */
async function postReadsByStore(postId, scope) {
  const rows = await db.many(
    `SELECT s.id AS store_id, s.number, s.name, count(pr.user_id) AS recipients, count(pr.read_at) AS reads
       FROM post_recipients pr JOIN users u ON u.id=pr.user_id LEFT JOIN stores s ON s.id=u.store_id
      WHERE pr.post_id=$1 AND ${scopeSql('u.store_id', 2)}
      GROUP BY s.id ORDER BY (count(pr.user_id)-count(pr.read_at)) DESC, s.number NULLS LAST`, [postId, scope]);
  rows.forEach((r) => { r.rate = r.recipients ? Math.round((100 * r.reads) / r.recipients) : 0; r.unread = r.recipients - r.reads; });
  return rows;
}

async function postReaders(postId, storeId) {
  return db.many(
    `SELECT u.id, u.name, u.role, pr.read_at, pr.via FROM post_recipients pr JOIN users u ON u.id=pr.user_id
      WHERE pr.post_id=$1 AND (($2::int IS NULL AND u.store_id IS NULL) OR u.store_id=$2)
      ORDER BY (pr.read_at IS NOT NULL), u.name`, [postId, storeId]);
}

async function commitmentStats(week, scope) {
  return db.many(
    `SELECT u.id AS user_id, u.name, s.id AS store_id, s.number, s.name AS store_name, s.region_id,
            c.body, c.created_at
       FROM users u JOIN stores s ON s.id=u.store_id
       LEFT JOIN commitments c ON c.user_id=u.id AND c.week=$1
      WHERE u.active AND u.role='manager' AND ${scopeSql('s.id', 2)}
      ORDER BY (c.id IS NOT NULL), s.number`, [week, scope]);
}

async function smsStats(scope) {
  return db.many(
    `SELECT u.id, u.name, u.role, s.number, s.name AS store_name, u.consent_sms, u.sms_opt_out, u.consent_at,
            EXISTS(SELECT 1 FROM push_subs ps WHERE ps.user_id=u.id) AS has_push
       FROM users u LEFT JOIN stores s ON s.id=u.store_id
      WHERE u.active AND (${scopeSql('u.store_id', 1)} OR ($1::int[] IS NULL))
      ORDER BY (u.consent_sms IS TRUE AND NOT u.sms_opt_out), s.number NULLS LAST, u.name`, [scope]);
}

/** Bottom-10 rows for a week, scope-limited. PRIVATE: callers must be manager(own)/rm/exec/admin. */
async function bottom10(week, scope) {
  return db.many(
    `SELECT t.*, s.number, s.name AS store_name, s.state, s.turnaround_since, r.name AS region,
            m.name AS manager_name
       FROM tiers t JOIN stores s ON s.id=t.store_id LEFT JOIN regions r ON r.id=s.region_id
       LEFT JOIN users m ON m.id=s.manager_user_id
      WHERE t.week=$1 AND t.tier='bottom10' AND ${scopeSql('s.id', 2)}
      ORDER BY t.rank DESC NULLS LAST, s.number`, [week, scope]);
}

/** Stores over target 15+ day past due this week AND last week. */
async function callList(week, prevWeek, scope) {
  return db.many(
    `SELECT s.id AS store_id, s.number, s.name AS store_name, s.region_id, r.name AS region,
            a.pastdue_pct AS this_week, b.pastdue_pct AS last_week, m.name AS manager_name, m.phone AS manager_phone
       FROM tiers a JOIN tiers b ON b.store_id=a.store_id AND b.week=$2
       JOIN stores s ON s.id=a.store_id LEFT JOIN regions r ON r.id=s.region_id
       LEFT JOIN users m ON m.id=s.manager_user_id
      WHERE a.week=$1 AND a.pastdue_pct > $4 AND b.pastdue_pct > $4 AND s.active AND ${scopeSql('s.id', 3)}
      ORDER BY a.pastdue_pct DESC`, [week, prevWeek, scope, config.pastDueTarget]);
}

module.exports = { currentMondayVideo, videoStoreStats, rollupByRegion, videoPeople, totals, mustReadStats, postReadsByStore, postReaders, commitmentStats, smsStats, bottom10, callList };
