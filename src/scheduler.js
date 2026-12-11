'use strict';
// In-process scheduler: one tick per minute, America/Chicago. Each job runs at most once per
// scheduled day: a row in job_runs (job_key, period_key) is claimed with INSERT ... ON CONFLICT
// DO NOTHING, so restarts and duplicate ticks never double-send.
const db = require('./db');
const auto = require('./automations');
const delivery = require('./delivery');
const { chicagoParts } = require('./time');

// dow: 0=Sun..6=Sat. keys = automation rows that control the job (any enabled -> job runs).
const JOBS = [
  { job: 'tier_import', keys: ['tier_import'], dow: 1, hour: 5, minute: 30, run: auto.runTierImport },
  { job: 'personal_notes', keys: ['personal_notes'], dow: 1, hour: 6, minute: 0, run: auto.runPersonalNotes },
  { job: 'bottom10_alert', keys: ['bottom10_alert'], dow: 1, hour: 8, minute: 0, run: auto.runBottom10Alert },
  { job: 'day7_recheck', keys: ['day7_progress', 'day7_visit'], dow: 1, hour: 8, minute: 15, run: auto.runDay7Recheck },
  { job: 'week3_escalation', keys: ['week3_escalation'], dow: 1, hour: 8, minute: 30, run: auto.runWeek3Escalation },
  { job: 'middle_nudge', keys: ['middle_nudge'], dow: 3, hour: 12, minute: 0, run: auto.runMiddleNudge },
  { job: 'midweek_pulse', keys: ['midweek_pulse', 'call_list'], dow: 3, hour: 12, minute: 0, run: auto.runMidweekPulse },
  { job: 'view_rate_report', keys: ['view_rate_report'], dow: 5, hour: 9, minute: 0, run: auto.runViewRateReport },
  { job: 'friday_wins', keys: ['friday_wins'], dow: 5, hour: 12, minute: 0, run: auto.runFridayWins },
  { job: 'saturday_rally', keys: ['saturday_rally'], dow: 6, hour: 9, minute: 30, run: auto.runSaturdayRally },
];

/** Claim (job, period). Returns true if this caller owns the run. */
async function claim(job, period) {
  const r = await db.one(
    `INSERT INTO job_runs(job_key, period_key) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING job_key`, [job, period]);
  return !!r;
}

async function runJob(def, period, now) {
  if (!(await claim(def.job, period))) return { already: true };
  try {
    const result = await def.run(now);
    // No tier data yet: release the claim so later ticks today retry once the file lands.
    if (result && result.skipped === 'no_tier_data') {
      await db.query('DELETE FROM job_runs WHERE job_key=$1 AND period_key=$2', [def.job, period]);
      return { retry: true, result };
    }
    await db.query(`UPDATE job_runs SET status='done', finished_at=now(), detail=$3 WHERE job_key=$1 AND period_key=$2`, [def.job, period, JSON.stringify(result || {})]);
    return { ran: true, result };
  } catch (e) {
    console.error(`[scheduler] ${def.job} failed:`, e);
    await db.query(`UPDATE job_runs SET status='error', finished_at=now(), detail=$3 WHERE job_key=$1 AND period_key=$2`, [def.job, period, String(e.message).slice(0, 500)]);
    return { error: e.message };
  }
}

/** One tick. `now` injectable for tests. Runs every job due today (local) and not yet run. */
async function tick(now = new Date()) {
  const p = chicagoParts(now);
  const mins = p.hour * 60 + p.minute;
  const out = {};
  for (const def of JOBS) {
    if (def.dow !== p.dow || mins < def.hour * 60 + def.minute) continue;
    out[def.job] = await runJob(def, p.date, now);
  }
  try { out.scheduled_posts = await delivery.sendDuePosts(now); } catch (e) { console.error('[scheduler] posts failed:', e.message); out.scheduled_posts = { error: e.message }; }
  try { out.push_first_texts = await delivery.sendDueTexts(now); } catch (e) { console.error('[scheduler] push-first texts failed:', e.message); out.push_first_texts = { error: e.message }; }
  return out;
}

/**
 * Admin "Run now". Uses the SAME period key as the scheduler (today's Chicago date), so a manual run and
 * the scheduled run never both send on the same day. force=true re-runs even if it already ran today.
 */
async function runNow(jobName, { force = false, now = new Date() } = {}) {
  const def = JOBS.find((j) => j.job === jobName);
  if (!def) throw new Error('unknown job');
  const period = chicagoParts(now).date;
  if (force) await db.query('DELETE FROM job_runs WHERE job_key=$1 AND period_key=$2', [def.job, period]);
  return runJob(def, period, now);
}

let timer = null;
let running = false;
function start() {
  const loop = async () => {
    if (running) return;
    running = true;
    try { await tick(new Date()); } catch (e) { console.error('[scheduler] tick error', e); } finally { running = false; }
  };
  setTimeout(loop, 5000);
  timer = setInterval(loop, 60 * 1000);
  timer.unref && timer.unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { JOBS, tick, runNow, start, stop, claim };
