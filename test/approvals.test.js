'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const auto = require('../src/automations');

let fx; let tom; let patrick; let staff1; let mgr1;
before(async () => {
  ({ fx } = await h.start());
  tom = await h.login(fx.users.tom); patrick = await h.login(fx.users.patrick);
  staff1 = await h.login(fx.users.staff1); mgr1 = await h.login(fx.users.mgr1);
});
after(h.stop);

test('Friday Wins defaults to needs-approval: nothing is delivered until Tom approves', async () => {
  await auto.runFridayWins(new Date());
  const p = await h.db.one(`SELECT id, status FROM posts WHERE automation_key='friday_wins'`);
  assert.equal(p.status, 'pending_approval');
  assert.equal((await h.db.one('SELECT count(*) AS n FROM post_recipients WHERE post_id=$1', [p.id])).n, 0);
  const smsBefore = (await h.db.one('SELECT count(*) AS n FROM sms_outbox')).n;
  assert.ok(!(await staff1.get('/api/feed')).data.posts.some((x) => x.id === p.id));
  assert.equal((await staff1.get(`/api/posts/${p.id}`)).status, 404);

  const q = await tom.get('/api/approvals');
  const item = q.data.posts.find((x) => x.id === p.id);
  assert.ok(item); assert.ok(item.recipients > 10);

  const ok = await tom.post(`/api/approvals/${p.id}/approve`, { body: 'Edited by Tom: great week everyone!' });
  assert.equal(ok.status, 200);
  // Friday Wins keeps its 3 PM send time (decision 2026-12-10); when approved before 3 PM it goes out at 3 PM.
  const sendAt = (await h.db.one('SELECT send_at FROM posts WHERE id=$1', [p.id])).send_at;
  await require('../src/delivery').sendDuePosts(new Date(new Date(sendAt).getTime() + 60000));
  const after = await h.db.one('SELECT status, body, approved_by FROM posts WHERE id=$1', [p.id]);
  assert.equal(after.status, 'sent'); assert.equal(after.body, 'Edited by Tom: great week everyone!'); assert.equal(after.approved_by, fx.users.tom.id);
  assert.ok((await staff1.get('/api/feed')).data.posts.some((x) => x.id === p.id));
  const smsAfter = (await h.db.one('SELECT count(*) AS n FROM sms_outbox')).n;
  assert.ok(smsAfter > smsBefore, 'texts go out only after approval (demo outbox)');
});

test('only approvers can approve or reject', async () => {
  await auto.runFridayWins(new Date());
  const p = await h.db.one(`SELECT id FROM posts WHERE automation_key='friday_wins' AND status='pending_approval'`);
  assert.equal((await patrick.post(`/api/approvals/${p.id}/approve`, {})).status, 403);
  assert.equal((await mgr1.post(`/api/approvals/${p.id}/approve`, {})).status, 403);
  const rj = await tom.post(`/api/approvals/${p.id}/reject`, { reason: 'Not this week' });
  assert.equal(rj.status, 200);
  const row = await h.db.one('SELECT status, rejected_reason FROM posts WHERE id=$1', [p.id]);
  assert.equal(row.status, 'rejected'); assert.equal(row.rejected_reason, 'Not this week');
  assert.equal((await h.db.one('SELECT count(*) AS n FROM post_recipients WHERE post_id=$1', [p.id])).n, 0);
  assert.equal((await tom.post(`/api/approvals/${p.id}/approve`, {})).status, 404, 'rejected cannot be approved');
});

test('approve with a later send time schedules instead of sending', async () => {
  await auto.runFridayWins(new Date());
  const p = await h.db.one(`SELECT id FROM posts WHERE automation_key='friday_wins' AND status='pending_approval'`);
  const later = new Date(Date.now() + 3600e3).toISOString();
  const r = await tom.post(`/api/approvals/${p.id}/approve`, { send_at: later });
  assert.equal(r.data.scheduled, true);
  assert.equal((await h.db.one('SELECT status FROM posts WHERE id=$1', [p.id])).status, 'scheduled');
});

test('any automation switched to "needs approval" goes to the queue', async () => {
  await h.db.query(`UPDATE automations SET mode='approval' WHERE key='bottom10_alert'`);
  await auto.runBottom10Alert(new Date());
  const p = await h.db.one(`SELECT status FROM posts WHERE automation_key='bottom10_alert'`);
  assert.equal(p.status, 'pending_approval');
});

test('personal notes are always drafts, one per top-10 / most-improved manager, with names merged', async () => {
  await h.db.query(`UPDATE automations SET mode='auto' WHERE key='personal_notes'`);
  await auto.runPersonalNotes(new Date());
  const rows = await h.db.many(`SELECT status, body, sms_text FROM posts WHERE automation_key='personal_notes'`);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === 'pending_approval'));
  assert.ok(rows.some((r) => /^Manager, Store 1 - Alpha/.test(r.body)));
  assert.ok(rows.every((r) => !r.sms_text.includes('{first_name}')));
});

test('drafts API: bearer API_KEY required; drafts land in the queue', async () => {
  const base = h.getBase();
  const noKey = await fetch(base + '/api/drafts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x' }) });
  assert.equal(noKey.status, 401);
  const bad = await fetch(base + '/api/drafts', { method: 'POST', headers: { Authorization: 'Bearer nope', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(bad.status, 401);
  const r = await fetch(base + '/api/drafts', {
    method: 'POST', headers: { Authorization: 'Bearer api-test-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ drafts: [{ title: 'A note from Tom', body: 'Great job this week', to_store_number: 1 }, { title: 'Hi', body: 'x', to_phone: fx.users.mgr3.phone }] }),
  });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.ids.length, 2);
  const rows = await h.db.many('SELECT status, source, audience FROM posts WHERE id = ANY($1::int[])', [data.ids]);
  assert.ok(rows.every((x) => x.status === 'pending_approval' && x.source === 'api'));
  assert.deepEqual(rows.find((x) => x.audience.users.includes(fx.users.mgr1.id)).audience.users, [fx.users.mgr1.id]);
  const unknown = await fetch(base + '/api/drafts', { method: 'POST', headers: { Authorization: 'Bearer api-test-key', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x', to_store_number: 999 }) });
  assert.equal(unknown.status, 400);
});

test('manual posts can be sent to the queue and cancelled by the author', async () => {
  const r = await patrick.post('/api/posts', { title: 'Q1 kickoff', body: 'x', audience: { all: true }, needs_approval: true });
  assert.equal(r.data.status, 'pending_approval');
  assert.equal((await mgr1.del(`/api/posts/${r.data.id}`)).status, 403);
  assert.equal((await patrick.del(`/api/posts/${r.data.id}`)).status, 200);
});
