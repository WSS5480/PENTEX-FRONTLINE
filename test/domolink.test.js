'use strict';
process.env.DOMO_LINK_KEY = 'domo-link-test-key';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const link = require('../src/domolink');

let fx; let base;
const tok = (extra = {}) => link.sign({ sub: 'tom@buddyrents.com', name: 'Tom', scope: 'huddle', exp: Date.now() + 600000, ...extra });
const ORIGIN = 'https://abc123.domoapps.prod5.domo.com';
const call = async (method, path, body, token = tok(), headers = {}) => {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(base + path, { method, headers: { Origin: ORIGIN, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? (raw ? body : JSON.stringify(body)) : undefined });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data, headers: r.headers };
};
const fakeMp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(2000, 7)]);

before(async () => { ({ fx } = await h.start()); base = h.getBase(); });
after(h.stop);

test('rejects missing, forged and expired tokens', async () => {
  assert.equal((await call('GET', '/api/domo/ping', null, '')).status, 401);
  assert.equal((await call('GET', '/api/domo/ping', null, link.sign({ exp: Date.now() + 60000 }, 'wrong-key'))).status, 401);
  assert.equal((await call('GET', '/api/domo/ping', null, tok({ exp: Date.now() - 1 }))).status, 401);
  const ok = await call('GET', '/api/domo/ping');
  assert.equal(ok.status, 200); assert.equal(ok.data.as, 'Tom');
});

test('CORS: Domo app origins allowed, others not', async () => {
  const pre = await fetch(base + '/api/domo/publish', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
  const bad = await fetch(base + '/api/domo/publish', { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com' } });
  assert.equal(bad.status, 403);
});

test('people sync: upsert by ext_id, paper opt-in sets consent, STOP is never cleared', async () => {
  const r = await call('POST', '/api/domo/people', { people: [
    { ext_id: 'ee:9001', name: 'Ana Ruiz', phone: '(956) 555-0101', role: 'Store Staff', title: 'Account Manager', store: 1, region: 'North', opt_in: true, opt_in_date: '2026-12-10' },
    { ext_id: 'ee:9002', name: 'No Phone', phone: '', role: 'Store Staff', store: 1 },
  ] });
  assert.equal(r.status, 200); assert.equal(r.data.created, 1); assert.equal(r.data.skipped, 1);
  let u = await h.db.one('SELECT * FROM users WHERE ext_id=$1', ['ee:9001']);
  assert.equal(u.consent_sms, true); assert.match(u.consent_text, /signed 2026-12-10.*Tom/);
  // phone change keeps the same person
  await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:9001', name: 'Ana Ruiz', phone: '9565550199', role: 'Store Staff', store: 1, opt_in: true }] });
  const n = await h.db.one(`SELECT count(*)::int AS n FROM users WHERE name='Ana Ruiz'`);
  assert.equal(n.n, 1);
  // employee texted STOP: a later sync must not re-enable texting
  await h.db.query('UPDATE users SET sms_opt_out=true WHERE ext_id=$1', ['ee:9001']);
  const again = await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:9001', name: 'Ana Ruiz', phone: '9565550199', role: 'Store Staff', store: 1, opt_in: true }] });
  assert.equal(again.data.opted_out.length, 1);
  u = await h.db.one('SELECT sms_opt_out FROM users WHERE ext_id=$1', ['ee:9001']);
  assert.equal(u.sms_opt_out, true);
  // admin role is never downgraded by a sync
  await call('POST', '/api/domo/people', { people: [{ name: 'Steve Admin', phone: fx.users.admin.phone, role: 'Store Staff', store: 1 }] });
  assert.equal((await h.db.one('SELECT role FROM users WHERE id=$1', [fx.users.admin.id])).role, 'admin');
});

test('upload + publish a Monday video to everyone, idempotent on ext_ref, tracking comes back', async () => {
  const up = await call('POST', '/api/domo/upload', fakeMp4, tok(), { 'Content-Type': 'video/mp4', 'X-Filename': 'monday.mp4' });
  assert.equal(up.status, 200);
  const pub = { ext_ref: 'huddle:vid1', video: { media_id: up.data.media_id, title: 'Week of Dec 14', kind: 'Monday Video', week: '2026-12-14' },
    post: { type: 'monday_video', title: 'Week of Dec 14', body: 'Watch before the huddle', audience: { all: true }, must_read: true, deliver_sms: true } };
  const r1 = await call('POST', '/api/domo/publish', pub);
  assert.equal(r1.status, 200); assert.equal(r1.data.status, 'sent'); assert.ok(r1.data.recipients > 5);
  const r2 = await call('POST', '/api/domo/publish', pub);
  assert.equal(r2.data.duplicate, true); assert.equal(r2.data.id, r1.data.id);
  const staff = await h.login(fx.users.staff1);
  const feed = await staff.get('/api/feed');
  assert.ok(feed.data.posts.some((p) => p.id === r1.data.id));
  await staff.post(`/api/videos/${r1.data.video_id}/progress`, { position: 100, duration: 100, seconds: 100 });
  const t = await call('GET', '/api/domo/tracking');
  assert.equal(t.status, 200);
  assert.ok(t.data.reads.some((x) => x.post_ref === 'huddle:vid1'));
});

test('publish to a region by name and a store by number; bad audience rejected', async () => {
  const r = await call('POST', '/api/domo/publish', { ext_ref: 'huddle:msg-south', post: { type: 'announcement', title: 'South only', audience: { regions: ['South'] } } });
  assert.equal(r.status, 200);
  const ids = (await h.db.many('SELECT user_id FROM post_recipients WHERE post_id=$1', [r.data.id])).map((x) => x.user_id);
  assert.ok(ids.includes(fx.users.staff4.id)); assert.ok(!ids.includes(fx.users.staff1.id));
  const s = await call('POST', '/api/domo/publish', { ext_ref: 'huddle:msg-s2', post: { title: 'Store 2', audience: { stores: [2] } } });
  const sIds = (await h.db.many('SELECT user_id FROM post_recipients WHERE post_id=$1', [s.data.id])).map((x) => x.user_id);
  assert.ok(sIds.includes(fx.users.staff2.id)); assert.ok(!sIds.includes(fx.users.staff3.id));
  const bad = await call('POST', '/api/domo/publish', { ext_ref: 'huddle:none', post: { title: 'x', audience: { regions: ['Nowhere'] } } });
  assert.equal(bad.status, 400);
});
