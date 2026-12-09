'use strict';
// Independent review: scheduler fidelity (manual vs scheduled runs, tier file arriving late, restarts, DST).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const scheduler = require('../src/scheduler');
const automations = require('../src/automations');
const tiers = require('../src/tiers');
const { weekStart, chicagoToUtc, chicagoParts, addDays } = require('../src/time');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

const monday = () => weekStart();
const at = (dayOffset, hh, mm) => chicagoToUtc(addDays(monday(), dayOffset), hh, mm);
const count = async (sql, p = []) => (await h.db.one(sql, p)).n;

test('Run now before the scheduled time does not let the scheduled run send again the same day', async () => {
  const a = await scheduler.runNow('bottom10_alert', { now: at(0, 7, 0) });
  assert.equal(a.ran, true);
  const t = await scheduler.tick(at(0, 8, 5));
  assert.equal(t.bottom10_alert.already, true);
  assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='bottom10_alert'`), 1);
  // and a second Run now (not forced) after the scheduled time is also a no-op
  const b = await scheduler.runNow('bottom10_alert', { now: at(0, 9, 0) });
  assert.equal(b.already, true);
});

test('tier file that lands after 5:30 is picked up: import retries (throttled) until this week is in', async () => {
  await h.db.query('DELETE FROM job_runs');
  await h.db.query(`DELETE FROM posts WHERE automation_key IS NOT NULL`);
  await h.db.query(`UPDATE tiers SET week=$1 WHERE week=$2`, [addDays(monday(), -7), monday()]);
  await h.db.setSetting('tier_csv_url', 'https://example.invalid/tiers.csv');
  automations.resetTierRetry();
  const orig = tiers.importFromUrl;
  let calls = 0; let ready = false;
  tiers.importFromUrl = async () => {
    calls++;
    if (!ready) return { imported: 4, errors: [], weeks: [addDays(monday(), -7)] }; // still last week's file
    await h.db.query(`INSERT INTO tiers(week,store_id,tier,red_metric,red_value,gap,pastdue_pct,streak,rank)
      SELECT $1, store_id, tier, red_metric, red_value, gap, pastdue_pct, streak, rank FROM tiers WHERE week=$2`, [monday(), addDays(monday(), -7)]);
    return { imported: 4, errors: [], weeks: [monday()] };
  };
  try {
    const r1 = await scheduler.tick(at(0, 5, 31));
    assert.equal(r1.tier_import.retry, true);
    const r2 = await scheduler.tick(at(0, 5, 35));
    assert.equal(r2.tier_import.retry, true);
    assert.equal(calls, 1, 'throttled: no refetch within 10 minutes');
    ready = true;
    const r3 = await scheduler.tick(at(0, 6, 2));
    assert.equal(r3.tier_import.ran, true);
    assert.equal(calls, 2);
    assert.equal(r3.personal_notes.ran, true, 'personal notes run in the same tick once the file is in');
    const r4 = await scheduler.tick(at(0, 8, 1));
    assert.equal(r4.bottom10_alert.ran, true);
    assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE automation_key='bottom10_alert'`), 1);
  } finally {
    tiers.importFromUrl = orig;
    await h.db.setSetting('tier_csv_url', '');
    await h.db.query('DELETE FROM tiers WHERE week=$1', [addDays(monday(), -7)]);
  }
});

test('a post left in "sending" by a crash is re-queued on boot and delivered once', async () => {
  const p = await h.db.one(`INSERT INTO posts(type,title,body,audience,status) VALUES('announcement','Crash','x',$1,'sending') RETURNING id`,
    [JSON.stringify({ stores: [fx.stores[0].id] })]);
  await h.db.query('INSERT INTO post_recipients(post_id,user_id) VALUES($1,$2)', [p.id, fx.users.staff1.id]);
  await require('../src/server').init();
  assert.equal((await h.db.one('SELECT status FROM posts WHERE id=$1', [p.id])).status, 'scheduled');
  await scheduler.tick(at(1, 10, 0));
  assert.equal((await h.db.one('SELECT status FROM posts WHERE id=$1', [p.id])).status, 'sent');
  assert.equal(await count('SELECT count(*) AS n FROM post_recipients WHERE post_id=$1 AND user_id=$2', [p.id, fx.users.staff1.id]), 1);
});

test('DST: Monday 8:00 Chicago is 13:00Z in summer and 14:00Z in winter', () => {
  const summer = chicagoToUtc('2027-03-15', 8, 0); // first Monday after spring-forward (Mar 14 2027)
  const winter = chicagoToUtc('2026-11-02', 8, 0); // first Monday after fall-back (Nov 1 2026)
  assert.equal(summer.toISOString(), '2027-03-15T13:00:00.000Z');
  assert.equal(winter.toISOString(), '2026-11-02T14:00:00.000Z');
  for (const d of [summer, winter]) {
    const p = chicagoParts(d);
    assert.equal(p.dow, 1); assert.equal(p.hour, 8); assert.equal(p.minute, 0);
  }
  // Saturday 9:30 rally across the spring-forward weekend
  assert.equal(chicagoToUtc('2027-03-13', 9, 30).toISOString(), '2027-03-13T15:30:00.000Z');
  assert.equal(chicagoToUtc('2027-03-20', 9, 30).toISOString(), '2027-03-20T14:30:00.000Z');
});
