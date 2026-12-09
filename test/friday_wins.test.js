'use strict';
// Decision 2026-12-09: Friday Wins drafts at noon for Tom's approval and keeps the plan's 3 PM send time.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const scheduler = require('../src/scheduler');
const { weekStart, chicagoToUtc, addDays } = require('../src/time');

before(async () => { await h.start(); });
after(h.stop);

test('Friday Wins drafts at noon Chicago with a 3 PM send time, then waits for approval', async () => {
  await h.db.query('DELETE FROM job_runs');
  await h.db.query(`DELETE FROM posts WHERE automation_key='friday_wins'`);
  const fri = addDays(weekStart(), 4);
  const early = await scheduler.tick(chicagoToUtc(fri, 11, 30));
  assert.ok(!early.friday_wins || !early.friday_wins.ran, 'must not run before noon');
  await scheduler.tick(chicagoToUtc(fri, 12, 1));
  const p = await h.db.one(`SELECT status, send_at FROM posts WHERE automation_key='friday_wins' ORDER BY id DESC LIMIT 1`);
  assert.equal(p.status, 'pending_approval');
  assert.equal(new Date(p.send_at).getTime(), chicagoToUtc(fri, 15, 0).getTime());
});
