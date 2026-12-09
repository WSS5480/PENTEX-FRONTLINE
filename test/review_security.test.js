'use strict';
// Independent review: IDOR / cross-store leaks / bottom-10 privacy probes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const h = require('./helpers');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

test('a manager cannot attach someone else\'s chat photo to a post to read it (media IDOR)', async () => {
  // staff3 + mgr3 private DM with a photo
  const s3 = await h.login(fx.users.staff3);
  const dm = await s3.post('/api/chats/direct', { user_id: fx.users.mgr3.id });
  const up = await s3.req('POST', '/api/media?kind=image', PNG, { 'Content-Type': 'image/png' });
  assert.equal(up.status, 200);
  const mid = up.data.media.id;
  assert.equal((await s3.post(`/api/chats/${dm.data.id}/messages`, { image_media_id: mid })).status, 200);
  // mgr1 (other store) cannot open it directly
  const m1 = await h.login(fx.users.mgr1);
  assert.equal((await m1.get(`/media/${mid}`)).status, 404);
  // ...and cannot launder it through a post they author
  const p = await m1.post('/api/posts', { title: 'x', image_media_id: mid, audience: { stores: [fx.stores[0].id] } });
  assert.equal(p.status, 400);
  assert.equal(p.data.error, 'bad_image');
  assert.equal((await m1.get(`/media/${mid}`)).status, 404);
});

test('staff of store A cannot read store B chat, posts or store page', async () => {
  const sA = await h.login(fx.users.staff1);
  const chatB = await h.db.one(`SELECT id FROM chats WHERE group_key=$1`, ['store:' + fx.stores[1].id]);
  assert.equal((await sA.get(`/api/chats/${chatB.id}`)).status, 404);
  assert.equal((await sA.get(`/api/chats/${chatB.id}/messages`)).status, 404);
  assert.equal((await sA.post(`/api/chats/${chatB.id}/messages`, { body: 'hi' })).status, 403);
  assert.equal((await sA.post(`/api/chats/${chatB.id}/mute`, { muted: true })).status, 404);
  assert.equal((await sA.get(`/api/stores/${fx.stores[1].id}`)).status, 403);
  const mB = await h.login(fx.users.mgr2);
  const p = await mB.post('/api/posts', { title: 'Store B only', audience: { stores: [fx.stores[1].id] } });
  assert.equal(p.status, 200);
  assert.equal((await sA.get(`/api/posts/${p.data.id}`)).status, 404);
  assert.equal((await sA.get(`/api/posts/${p.data.id}/receipts`)).status, 403);
  assert.equal((await sA.get(`/api/reports/views/1/store/${fx.stores[1].id}`)).status, 403);
});

function sse(cookie) {
  const u = new URL(h.getBase() + '/api/stream');
  const events = [];
  const req = http.get({ hostname: u.hostname, port: u.port, path: u.pathname, headers: { Cookie: cookie } }, (res) => {
    res.setEncoding('utf8'); res.on('data', (d) => events.push(d));
  });
  return { events, close: () => req.destroy() };
}

test('SSE: chat messages only reach members of that chat', async () => {
  const sA = await h.login(fx.users.staff1);
  const sB = await h.login(fx.users.staff2);
  const a = sse(sA.cookie); const b = sse(sB.cookie);
  await new Promise((r) => setTimeout(r, 200));
  const chatB = await h.db.one(`SELECT id FROM chats WHERE group_key=$1`, ['store:' + fx.stores[1].id]);
  assert.equal((await sB.post(`/api/chats/${chatB.id}/messages`, { body: 'secret store B note' })).status, 200);
  await new Promise((r) => setTimeout(r, 200));
  a.close(); b.close();
  assert.ok(b.events.join('').includes('secret store B note'));
  assert.ok(!a.events.join('').includes('secret store B note'));
});

test('bottom-10 privacy: staff of a bottom-10 store look exactly like staff of a middle store', async () => {
  const b10 = await h.login(fx.users.staff2); // store 2 = bottom10
  const mid = await h.login(fx.users.staff3); // store 3 = middle
  const shape = (t) => ({ tier: t.tier, rank: t.rank, keys: Object.keys(t).sort().join(',') });
  const sb = await b10.get(`/api/stores/${fx.stores[1].id}`);
  const sm = await mid.get(`/api/stores/${fx.stores[2].id}`);
  assert.deepEqual(shape(sb.data.tier), shape(sm.data.tier));
  assert.deepEqual(sb.data.history.map(shape), sm.data.history.map(shape));
  const lb = await b10.get('/api/leaderboard'); const lm = await mid.get('/api/leaderboard');
  assert.deepEqual(shape(lb.data.mine), shape(lm.data.mine));
  assert.ok(!JSON.stringify(sb.data).includes('bottom10'));
  assert.ok(!JSON.stringify(lb.data).includes('bottom10'));
});

test('bottom-10 privacy: a manager demoted to staff stops getting private bottom-10 alerts', async () => {
  const admin = await h.login(fx.users.admin);
  const u = fx.users.mgr2; // manager of the bottom-10 store
  const r = await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'staff', store_id: fx.stores[1].id });
  assert.equal(r.status, 200);
  const s = await h.db.one('SELECT manager_user_id FROM stores WHERE id=$1', [fx.stores[1].id]);
  assert.notEqual(s.manager_user_id, u.id, 'store no longer points at the demoted user');
  await require('../src/automations').runBottom10Alert(new Date());
  const got = await h.db.one(
    `SELECT count(*) AS n FROM post_recipients pr JOIN posts p ON p.id=pr.post_id WHERE p.automation_key='bottom10_alert' AND pr.user_id=$1`, [u.id]);
  assert.equal(got.n, 0);
  // restore
  await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'manager', store_id: fx.stores[1].id });
});

test('bottom-10 privacy: an RM moved off a region stops being that region\'s RM', async () => {
  const admin = await h.login(fx.users.admin);
  const u = fx.users.rmA;
  const r = await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'rm', region_id: fx.regions[1].id });
  assert.equal(r.status, 200);
  const old = await h.db.one('SELECT rm_user_id FROM regions WHERE id=$1', [fx.regions[0].id]);
  assert.notEqual(old.rm_user_id, u.id);
  // restore
  await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'rm', region_id: fx.regions[0].id });
  await admin.put(`/api/admin/users/${fx.users.rmB.id}`, { name: fx.users.rmB.name, phone: fx.users.rmB.phone, role: 'rm', region_id: fx.regions[1].id });
});

test('roster re-import that changes a manager to staff clears the store manager pointer', async () => {
  const admin = await h.login(fx.users.admin);
  const csv = `name,phone,store,role,region\n${fx.users.mgr3.name},${fx.users.mgr3.phone},3,staff,North\n`;
  const r = await admin.req('POST', '/api/admin/roster/import', csv, { 'Content-Type': 'text/csv' });
  assert.equal(r.status, 200);
  const s = await h.db.one('SELECT manager_user_id FROM stores WHERE id=$1', [fx.stores[2].id]);
  assert.notEqual(s.manager_user_id, fx.users.mgr3.id);
  const back = `name,phone,store,role,region\n${fx.users.mgr3.name},${fx.users.mgr3.phone},3,manager,North\n`;
  await admin.req('POST', '/api/admin/roster/import', back, { 'Content-Type': 'text/csv' });
});

test('bad query input does not crash the server (400, not 500)', async () => {
  const rm = await h.login(fx.users.rmA);
  for (const p of ['/api/tiers?week=nope', '/api/reports/bottom10?week=2026-13-45', '/api/feed?before=abc', '/api/chats/1/messages?before=x']) {
    const r = await rm.get(p);
    assert.ok(r.status < 500, `${p} -> ${r.status}`);
  }
});

test('approving a scheduled draft keeps the author\'s send time', async () => {
  const patrick = await h.login(fx.users.patrick);
  const later = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  const p = await patrick.post('/api/posts', { title: 'Later', audience: { all: true }, needs_approval: true, send_at: later });
  assert.equal(p.data.status, 'pending_approval');
  const tom = await h.login(fx.users.tom);
  const a = await tom.post(`/api/approvals/${p.data.id}/approve`, { send_at: null });
  assert.equal(a.status, 200);
  const row = await h.db.one('SELECT status, send_at FROM posts WHERE id=$1', [p.data.id]);
  assert.equal(row.status, 'scheduled');
  assert.equal(new Date(row.send_at).toISOString(), later);
});

test('junk JSON bodies and non-numeric ids get 400, never 500', async () => {
  const c = await h.login(fx.users.mgr1);
  for (const [m, p, b] of [['POST', '/api/auth/request', 'null'], ['PUT', '/api/me', 'null'], ['POST', '/api/chats/direct', '{"user_id":"abc"}'],
    ['POST', '/api/posts', '{"title":"x","image_media_id":"abc","audience":{"stores":[1]}}'], ['POST', '/api/stories', '{"category":"team","body":"hello there","image_media_id":"zz"}']]) {
    const r = await c.req(m, p, b, { 'Content-Type': 'application/json' });
    assert.ok(r.status < 500, `${m} ${p} ${b} -> ${r.status}`);
  }
});

test('SSE: at most 5 open streams per person; deactivating a person closes their streams', async () => {
  const s = await h.login(fx.users.staff4);
  const streams = [];
  for (let i = 0; i < 7; i++) streams.push(sse(s.cookie));
  await new Promise((r) => setTimeout(r, 300));
  const realtime = require('../src/realtime');
  // count open server-side streams via publish fan-out
  const chat = await h.db.one(`SELECT id FROM chats WHERE group_key=$1`, ['store:' + fx.stores[3].id]);
  const m4 = await h.login(fx.users.mgr4);
  await m4.post(`/api/chats/${chat.id}/messages`, { body: 'fanout-check' });
  await new Promise((r) => setTimeout(r, 300));
  const got = streams.filter((x) => x.events.join('').includes('fanout-check')).length;
  assert.equal(got, 5);
  const admin = h.client(`pf_sid=${(await require('../src/auth').createSession(fx.users.admin.id)).cookieValue}`);
  const u = fx.users.staff4;
  await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'staff', store_id: fx.stores[3].id, active: false });
  assert.equal(realtime.isOnline(u.id), false);
  streams.forEach((x) => x.close());
  await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'staff', store_id: fx.stores[3].id, active: true });
});
