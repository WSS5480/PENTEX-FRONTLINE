'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const auto = require('../src/automations');

let fx; let s;
before(async () => {
  ({ fx } = await h.start());
  s = {};
  for (const k of ['admin', 'tom', 'patrick', 'rmA', 'rmB', 'mgr1', 'mgr2', 'staff1', 'staff2', 'staff4']) s[k] = await h.login(fx.users[k]);
});
after(h.stop);

test('staff are blocked from admin, leader and approval routes', async () => {
  for (const p of ['/api/admin/users', '/api/admin/automations', '/api/dashboard', '/api/approvals', '/api/tiers', '/api/reports/bottom10', '/api/reports/sms', '/api/rm/stores', '/api/rm/call-list', '/api/commitments', '/api/stories', '/api/admin/outbox']) {
    const r = await s.staff1.get(p);
    assert.equal(r.status, 403, `${p} should be 403 for staff (got ${r.status})`);
  }
  assert.equal((await s.staff1.post('/api/posts', { title: 'x', audience: { all: true } })).status, 403);
  assert.equal((await s.staff1.post('/api/admin/roster/import', 'name,phone\n', { 'Content-Type': 'text/csv' })).status, 403);
});

test('managers and RMs cannot use admin routes; execs cannot approve unless approver', async () => {
  assert.equal((await s.mgr1.get('/api/admin/users')).status, 403);
  assert.equal((await s.rmA.get('/api/admin/users')).status, 403);
  assert.equal((await s.rmA.get('/api/approvals')).status, 403);
  assert.equal((await s.patrick.get('/api/approvals')).status, 403);
  assert.equal((await s.tom.get('/api/approvals')).status, 200);
  assert.equal((await s.admin.get('/api/approvals')).status, 200);
});

test('public leaderboard never contains bottom-10 stores', async () => {
  for (const who of ['staff1', 'staff2', 'mgr1', 'rmA', 'tom']) {
    const r = await s[who].get('/api/leaderboard');
    assert.equal(r.status, 200);
    const all = [...r.data.top10, ...r.data.most_improved];
    assert.ok(all.every((x) => x.tier !== 'bottom10'), `${who}: no bottom10 in public lists`);
    assert.ok(!all.some((x) => x.number === 2), `${who}: store 2 (bottom 10) not listed`);
    assert.ok(!JSON.stringify(r.data).includes('bottom10') || who === 'mgr2', 'no bottom10 label leaks');
  }
});

test('staff of a bottom-10 store do not see the bottom-10 label, rank or red metric', async () => {
  const lb = await s.staff2.get('/api/leaderboard');
  assert.equal(lb.data.mine.tier, null);
  assert.equal(lb.data.mine.rank, null);
  assert.equal(lb.data.mine.red_metric, undefined);
  const st = await s.staff2.get(`/api/stores/${fx.stores[1].id}`);
  assert.equal(st.status, 200);
  assert.equal(st.data.tier.tier, null);
  assert.equal(st.data.tier.red_metric, undefined);
  assert.ok(st.data.history.every((x) => x.tier !== 'bottom10'));
  assert.ok(!JSON.stringify(st.data).includes('bottom10'));
});

test('the bottom-10 store manager sees their own tier privately', async () => {
  const st = await s.mgr2.get(`/api/stores/${fx.stores[1].id}`);
  assert.equal(st.data.tier.tier, 'bottom10');
  assert.equal(st.data.tier.red_metric, 'past_due');
});

test('stores are only visible inside your scope', async () => {
  assert.equal((await s.staff1.get(`/api/stores/${fx.stores[1].id}`)).status, 403);
  assert.equal((await s.mgr1.get(`/api/stores/${fx.stores[1].id}`)).status, 403);
  assert.equal((await s.rmA.get(`/api/stores/${fx.stores[3].id}`)).status, 403, 'RM North cannot open South store');
  assert.equal((await s.rmB.get(`/api/stores/${fx.stores[3].id}`)).status, 200);
  assert.equal((await s.tom.get(`/api/stores/${fx.stores[3].id}`)).status, 200);
});

test('RM tier list and bottom-10 report are limited to their region', async () => {
  const a = await s.rmA.get('/api/tiers');
  assert.deepEqual(a.data.rows.map((x) => x.number).sort(), [1, 2, 3]);
  const b = await s.rmB.get('/api/reports/bottom10');
  assert.equal(b.data.stores.length, 0, 'South has no bottom-10 store');
  const a10 = await s.rmA.get('/api/reports/bottom10');
  assert.deepEqual(a10.data.stores.map((x) => x.number), [2]);
});

test('bottom-10 alerts are private: only the manager + their RM receive them', async () => {
  await auto.runBottom10Alert(new Date());
  const post = await h.db.one(`SELECT id FROM posts WHERE automation_key='bottom10_alert' ORDER BY id DESC LIMIT 1`);
  assert.ok(post);
  const rec = (await h.db.many('SELECT user_id FROM post_recipients WHERE post_id=$1', [post.id])).map((x) => x.user_id).sort();
  assert.deepEqual(rec, [fx.users.rmA.id, fx.users.mgr2.id].sort());
  // staff of that store: not in feed, cannot open, cannot see receipts
  const feed = await s.staff2.get('/api/feed');
  assert.ok(!feed.data.posts.some((p) => p.id === post.id));
  assert.equal((await s.staff2.get(`/api/posts/${post.id}`)).status, 404);
  assert.equal((await s.staff2.get(`/api/posts/${post.id}/receipts`)).status, 403);
  // other region's RM can't open it either
  assert.equal((await s.rmB.get(`/api/posts/${post.id}`)).status, 404);
  assert.equal((await s.rmB.get(`/api/posts/${post.id}/receipts`)).status, 403);
  // the manager sees it
  const mf = await s.mgr2.get('/api/feed');
  assert.ok(mf.data.posts.some((p) => p.id === post.id));
  assert.match(mf.data.posts.find((p) => p.id === post.id).body, /^Manager,/, 'first name merged per recipient');
});

test('managers can only post to their own store', async () => {
  const bad = await s.mgr1.post('/api/posts', { title: 'Hi', body: 'x', audience: { stores: [fx.stores[1].id] } });
  assert.equal(bad.status, 403);
  const all = await s.mgr1.post('/api/posts', { title: 'Hi', body: 'x', audience: { all: true } });
  assert.equal(all.status, 403);
  const ok = await s.mgr1.post('/api/posts', { title: 'Team meeting', body: 'x', audience: { groups: [`store:${fx.stores[0].id}`] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, 'sent');
  const f = await s.staff1.get('/api/feed');
  assert.ok(f.data.posts.some((p) => p.id === ok.data.id));
  const f2 = await s.staff2.get('/api/feed');
  assert.ok(!f2.data.posts.some((p) => p.id === ok.data.id));
});

test('RMs can post to their region but not another', async () => {
  assert.equal((await s.rmA.post('/api/posts', { title: 'x', audience: { regions: [fx.regions[1].id] } })).status, 403);
  assert.equal((await s.rmA.post('/api/posts', { title: 'x', audience: { regions: [fx.regions[0].id] } })).status, 200);
});

test('staff cannot upload video; commitments are manager-only', async () => {
  const r = await s.staff1.post('/api/media?kind=video', Buffer.from('xx'), { 'Content-Type': 'video/mp4' });
  assert.equal(r.status, 403);
  assert.equal((await s.staff1.post('/api/commitments', { body: 'x y z' })).status, 403);
});

test('Domo export needs EXPORT_KEY and never includes private posts', async () => {
  const base = h.getBase();
  assert.equal((await fetch(base + '/api/export/views.csv')).status, 401);
  assert.equal((await fetch(base + '/api/export/views.csv?key=wrong')).status, 401);
  const r = await fetch(base + '/api/export/reads.csv?key=export-test-key');
  assert.equal(r.status, 200);
  const csv = await r.text();
  assert.match(csv.split('\n')[0], /^post_id,post_type/);
  assert.ok(!/Focus this week/.test(csv), 'private bottom-10 alerts are not exported');
  for (const n of ['views', 'commitments', 'huddles']) assert.equal((await fetch(`${base}/api/export/${n}.csv?key=export-test-key`)).status, 200);
});

test('admin chat audit is read-only', async () => {
  const chat = await h.db.one(`SELECT id FROM chats WHERE group_key=$1`, [`store:${fx.stores[0].id}`]);
  assert.equal((await s.admin.get(`/api/chats/${chat.id}/messages`)).status, 200);
  assert.equal((await s.admin.post(`/api/chats/${chat.id}/messages`, { body: 'hi' })).status, 403);
  assert.equal((await s.staff2.get(`/api/chats/${chat.id}/messages`)).status, 404, 'non-member staff cannot read');
  const a = await h.db.one(`SELECT count(*) AS n FROM audit_log WHERE action='chat_audit_read'`);
  assert.ok(a.n >= 1);
});

test('user content is stored raw and the API returns JSON (escaping happens at render)', async () => {
  const chat = await h.db.one(`SELECT id FROM chats WHERE group_key=$1`, [`store:${fx.stores[0].id}`]);
  const r = await s.staff1.post(`/api/chats/${chat.id}/messages`, { body: '<img src=x onerror=alert(1)>' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const page = await fetch(h.getBase() + '/');
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
});
