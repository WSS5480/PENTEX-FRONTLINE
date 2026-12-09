'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const scheduler = require('../src/scheduler');
const { weekStart, chicagoToUtc, addDays } = require('../src/time');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

const monday = () => weekStart();
const at = (dayOffset, hh, mm) => chicagoToUtc(addDays(monday(), dayOffset), hh, mm);
const count = async (sql, p = []) => (await h.db.one(sql, p)).n;

test('time helpers: chicagoToUtc round-trips and weekStart is a Monday', () => {
  const d = at(0, 8, 0);
  const s = d.toLocaleString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', weekday: 'short', hour12: false });
  assert.match(s, /Mon.*08:00/);
  assert.equal(new Date(monday() + 'T12:00:00Z').getUTCDay(), 1);
});

test('jobs do not run before their time', async () => {
  const out = await scheduler.tick(at(0, 7, 59));
  assert.equal(out.bottom10_alert, undefined);
  assert.equal(await count(`SELECT count(*) AS n FROM job_runs WHERE job_key='bottom10_alert'`), 0);
});

test('a job runs once per day even when ticked repeatedly (idempotent via job_runs)', async () => {
  const t1 = await scheduler.tick(at(0, 8, 5));
  assert.equal(t1.bottom10_alert.ran, true);
  const posts1 = await count(`SELECT count(*) AS n FROM posts WHERE automation_key='bottom10_alert'`);
  assert.equal(posts1, 1);
  const t2 = await scheduler.tick(at(0, 8, 6));
  assert.equal(t2.bottom10_alert.already, true);
  await scheduler.tick(at(0, 13, 0));
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='bottom10_alert'`), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM job_runs WHERE job_key='bottom10_alert'`), 1);
});

test('concurrent ticks (e.g. two instances) claim a job only once', async () => {
  const results = await Promise.all([scheduler.tick(at(2, 12, 1)), scheduler.tick(at(2, 12, 1)), scheduler.tick(at(2, 12, 2))]);
  const ran = results.filter((r) => r.middle_nudge && r.middle_nudge.ran).length;
  assert.equal(ran, 1);
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='middle_nudge'`), 1, 'one middle store -> one nudge');
});

test('a disabled automation does not send', async () => {
  await h.db.query(`UPDATE automations SET enabled=false WHERE key='saturday_rally'`);
  const r = await scheduler.tick(at(5, 9, 31));
  assert.equal(r.saturday_rally.result.skipped, 'disabled');
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='saturday_rally'`), 0);
});

test('no tier data yet: the claim is released so a later tick retries', async () => {
  await h.db.query('DELETE FROM job_runs');
  await h.db.query(`UPDATE tiers SET week=$1 WHERE week=$2`, [addDays(monday(), -7), monday()]);
  const r = await scheduler.tick(at(0, 8, 10));
  assert.equal(r.bottom10_alert.retry, true);
  assert.equal(await count(`SELECT count(*) AS n FROM job_runs WHERE job_key='bottom10_alert'`), 0);
  await h.db.query(`UPDATE tiers SET week=$1 WHERE week=$2`, [monday(), addDays(monday(), -7)]);
  const r2 = await scheduler.tick(at(0, 8, 11));
  assert.equal(r2.bottom10_alert.ran, true);
});

test('Run now is idempotent; force re-runs', async () => {
  const a = await scheduler.runNow('friday_wins', { now: at(4, 16, 0) });
  assert.equal(a.ran, true);
  const b = await scheduler.runNow('friday_wins', { now: at(4, 16, 0) });
  assert.equal(b.already, true);
  const c = await scheduler.runNow('friday_wins', { force: true, now: at(4, 16, 0) });
  assert.equal(c.ran, true);
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='friday_wins'`), 2);
});

test('scheduled posts go out on the tick after their send time, once', async () => {
  const p = await h.db.one(`INSERT INTO posts(type,title,body,audience,status,send_at) VALUES('announcement','Later','x','{"all":true}','scheduled',$1) RETURNING id`, [at(1, 10, 0)]);
  await scheduler.tick(at(1, 9, 59));
  assert.equal((await h.db.one('SELECT status FROM posts WHERE id=$1', [p.id])).status, 'scheduled');
  await scheduler.tick(at(1, 10, 0));
  assert.equal((await h.db.one('SELECT status FROM posts WHERE id=$1', [p.id])).status, 'sent');
  const n1 = await count('SELECT count(*) AS n FROM post_recipients WHERE post_id=$1', [p.id]);
  await scheduler.tick(at(1, 10, 1));
  assert.equal(await count('SELECT count(*) AS n FROM post_recipients WHERE post_id=$1', [p.id]), n1);
  assert.ok(n1 > 10);
});

test('midweek pulse goes to every store and builds the RM Thursday call list', async () => {
  // Store 3 (middle) over 6% this week (7.2) -> put it over last week too.
  await h.db.query(`INSERT INTO tiers(week,store_id,tier,pastdue_pct,rank) VALUES($1,$2,'middle',8.1,3)`, [addDays(monday(), -7), fx.stores[2].id]);
  await h.db.query(`DELETE FROM posts WHERE automation_key IN ('midweek_pulse','call_list')`);
  await scheduler.runNow('midweek_pulse', { now: at(2, 12, 0) });
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='midweek_pulse'`), 4);
  const cl = await h.db.one(`SELECT p.body FROM posts p JOIN post_recipients pr ON pr.post_id=p.id WHERE p.automation_key='call_list' AND pr.user_id=$1`, [fx.users.rmA.id]);
  assert.match(cl.body, /Store 3 Charlie/);
  assert.equal(await count(`SELECT count(*) AS n FROM posts p JOIN post_recipients pr ON pr.post_id=p.id WHERE p.automation_key='call_list' AND pr.user_id=$1`, [fx.users.rmB.id]), 0);
});

test('day-7 recheck: improved -> nice progress to manager; not improved -> RM visit', async () => {
  // last week store 2 was bottom10 with past_due 12 -> this week 9.5 = improved
  await h.db.query(`INSERT INTO tiers(week,store_id,tier,red_metric,red_value,pastdue_pct,rank) VALUES($1,$2,'bottom10','past_due',12,12,4)
                    ON CONFLICT (week,store_id) DO UPDATE SET tier='bottom10', red_metric='past_due', red_value=12`, [addDays(monday(), -7), fx.stores[1].id]);
  await scheduler.runNow('day7_recheck', { now: at(0, 8, 20) });
  const p = await h.db.one(`SELECT p.title FROM posts p JOIN post_recipients pr ON pr.post_id=p.id WHERE p.automation_key='day7_progress' AND pr.user_id=$1`, [fx.users.mgr2.id]);
  assert.match(p.title, /Nice progress/);
  // make it worse -> visit
  await h.db.query(`UPDATE tiers SET red_value=15 WHERE week=$1 AND store_id=$2`, [monday(), fx.stores[1].id]);
  await scheduler.runNow('day7_recheck', { force: true, now: at(0, 8, 20) });
  const v = await h.db.one(`SELECT p.title FROM posts p JOIN post_recipients pr ON pr.post_id=p.id WHERE p.automation_key='day7_visit' AND pr.user_id=$1`, [fx.users.rmA.id]);
  assert.match(v.title, /Visit needed/);
});

test('week-3 escalation alerts Tom and flags the 90-day plan once', async () => {
  for (const w of [-7, -14]) {
    await h.db.query(`INSERT INTO tiers(week,store_id,tier,red_metric,red_value,rank) VALUES($1,$2,'bottom10','past_due',9,4)
                      ON CONFLICT (week,store_id) DO UPDATE SET tier='bottom10', red_metric='past_due', red_value=9`, [addDays(monday(), w), fx.stores[1].id]);
  }
  await h.db.query(`UPDATE tiers SET red_value=15 WHERE week=$1 AND store_id=$2`, [monday(), fx.stores[1].id]);
  await scheduler.runNow('week3_escalation', { now: at(0, 8, 40) });
  const p = await h.db.one(`SELECT p.title FROM posts p JOIN post_recipients pr ON pr.post_id=p.id WHERE p.automation_key='week3_escalation' AND pr.user_id=$1`, [fx.users.tom.id]);
  assert.match(p.title, /Call needed/);
  assert.ok((await h.db.one('SELECT turnaround_since FROM stores WHERE id=$1', [fx.stores[1].id])).turnaround_since);
  await scheduler.runNow('week3_escalation', { force: true, now: at(0, 8, 40) });
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='week3_escalation'`), 1, 'no repeat while the plan runs');
});

test('pilot region limits automations to that region', async () => {
  await h.db.query(`INSERT INTO settings(key,value) VALUES('pilot_region_id',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [String(fx.regions[1].id)]);
  await h.db.query(`DELETE FROM posts WHERE automation_key='midweek_pulse'`);
  await scheduler.runNow('midweek_pulse', { force: true, now: at(2, 12, 0) });
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='midweek_pulse'`), 1, 'only store 4 (South)');
  await h.db.query(`DELETE FROM settings WHERE key='pilot_region_id'`);
});
