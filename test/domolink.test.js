'use strict';
process.env.DOMO_LINK_KEY = 'domo-link-test-key';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const link = require('../src/domolink');

let fx; let base;
const tok = (extra = {}) => link.sign({ sub: 'tom@buddyrents.com', name: 'Tom', scope: 'huddle', exp: Date.now() + 600000, ...extra });
const opt = { opt_in: true, opt_in_date: '2026-12-10' };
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
  await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:9001', name: 'Ana Ruiz', phone: '9565550199', role: 'Store Staff', store: 1, opt_in: true, opt_in_date: '2026-12-10' }] });
  const n = await h.db.one(`SELECT count(*)::int AS n FROM users WHERE name='Ana Ruiz'`);
  assert.equal(n.n, 1);
  // employee texted STOP: a later sync must not re-enable texting
  await h.db.query('UPDATE users SET sms_opt_out=true WHERE ext_id=$1', ['ee:9001']);
  const again = await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:9001', name: 'Ana Ruiz', phone: '9565550199', role: 'Store Staff', store: 1, opt_in: true, opt_in_date: '2026-12-10' }] });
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

test('review fixes: token scope and lifetime, origin', async () => {
  assert.equal((await call('GET', '/api/domo/ping', null, tok({ exp: Date.now() + 3600000 }))).status, 401);
  assert.equal((await call('GET', '/api/domo/ping', null, tok({ scope: 'other' }))).status, 403);
  const evil = await fetch(base + '/api/domo/ping', { method: 'OPTIONS', headers: { Origin: 'https://x.domoapps.evil.com' } });
  assert.equal(evil.status, 403);
});

test('review fixes: a shared phone never merges two employees', async () => {
  await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:A', name: 'Person A', phone: '9565550301', role: 'Store Staff', store: 2 }] });
  const r = await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:B', name: 'Person B', phone: '9565550301', role: 'Store Staff', store: 2 }] });
  assert.equal(r.data.errors.length, 1);
  const a = await h.db.one('SELECT name, ext_id FROM users WHERE ext_id=$1', ['ee:A']);
  assert.equal(a.name, 'Person A');
});

test('review fixes: sync never creates, demotes or deactivates execs/admins', async () => {
  await call('POST', '/api/domo/people', { people: [{ name: 'Mallory', phone: '9565550399', role: 'admin' }, { name: 'Mal Exec', phone: '9565550398', role: 'Executive', store: 1 }] });
  const mal = await h.db.one('SELECT role FROM users WHERE phone=$1', ['+19565550399']);
  assert.ok(!mal || mal.role !== 'admin');
  const me = await h.db.one('SELECT role FROM users WHERE phone=$1', ['+19565550398']);
  assert.ok(!me || me.role !== 'exec');
  await call('POST', '/api/domo/people', { people: [{ name: 'Tom Boss', phone: fx.users.tom.phone, role: 'Executive Director', store: 1 }, { name: 'Steve Admin', phone: fx.users.admin.phone, active: false, role: 'Store Staff', store: 1 }] });
  const tom = await h.db.one('SELECT role FROM users WHERE id=$1', [fx.users.tom.id]);
  const adm = await h.db.one('SELECT role, active FROM users WHERE id=$1', [fx.users.admin.id]);
  assert.equal(tom.role, 'exec'); assert.equal(adm.role, 'admin'); assert.equal(adm.active, true);
  // RM labelled "District Manager" keeps rm
  await call('POST', '/api/domo/people', { people: [{ name: 'Rita North', phone: fx.users.rmA.phone, role: 'District Manager', region: 'North' }] });
  assert.equal((await h.db.one('SELECT role FROM users WHERE id=$1', [fx.users.rmA.id])).role, 'rm');
});

test('review fixes: paper opt-in needs a date and never overwrites existing consent wording', async () => {
  const noDate = await call('POST', '/api/domo/people', { people: [{ ext_id: 'ee:C', name: 'No Date', phone: '9565550302', role: 'Store Staff', store: 2, opt_in: true }] });
  assert.equal(noDate.data.errors[0].error, 'opt-in date required');
  await h.db.query(`UPDATE users SET consent_text='In-app consent v2' WHERE id=$1`, [fx.users.staff2.id]);
  await call('POST', '/api/domo/people', { people: [{ name: 'Staff 2', phone: fx.users.staff2.phone, role: 'Store Staff', store: 2, ...opt }] });
  assert.equal((await h.db.one('SELECT consent_text FROM users WHERE id=$1', [fx.users.staff2.id])).consent_text, 'In-app consent v2');
});

test('review fixes: tracking leaves out private posts and phone numbers', async () => {
  const r = await call('POST', '/api/domo/publish', { ext_ref: 'huddle:priv', post: { title: 'Private note', private: true, audience: { stores: [1] } } });
  assert.equal(r.status, 200);
  const t = await call('GET', '/api/domo/tracking');
  assert.ok(!t.data.reads.some((x) => x.post_ref === 'huddle:priv'));
  assert.ok(!JSON.stringify(t.data).includes('+1555'));
});

test('review fixes: a rejected publish leaves no stray video', async () => {
  const up = await call('POST', '/api/domo/upload', fakeMp4, tok(), { 'Content-Type': 'video/mp4' });
  const before = (await h.db.one('SELECT count(*)::int AS n FROM videos')).n;
  const r = await call('POST', '/api/domo/publish', { ext_ref: 'huddle:bad', video: { media_id: up.data.media_id, title: 'X' }, post: { title: 'X', send_at: 'not-a-date' } });
  assert.equal(r.status, 400);
  assert.equal((await h.db.one('SELECT count(*)::int AS n FROM videos')).n, before);
});

test('media-urls gives a signed playback link that serves the video with ranges; bad or expired links 404', async () => {
  const up = await fetch(base + '/api/domo/upload', { method: 'POST', headers: { Origin: ORIGIN, Authorization: 'Bearer ' + tok(), 'Content-Type': 'video/mp4', 'X-Filename': 'tom.mp4' }, body: fakeMp4 });
  assert.equal(up.status, 200); const { media_id } = await up.json();
  assert.equal((await call('POST', '/api/domo/media-urls', { ids: [media_id] }, '')).status, 401);
  const r = await call('POST', '/api/domo/media-urls', { ids: [media_id, 999999] });
  assert.equal(r.status, 200); const u = r.data.urls[media_id]; assert.ok(u); assert.equal(r.data.urls[999999], undefined);
  const path = u.replace(/^https?:\/\/[^/]+/, '');
  const ok = await fetch(base + path, { headers: { Range: 'bytes=0-9' } }); assert.equal(ok.headers.get('access-control-allow-origin'), '*');
  assert.equal(ok.status, 206); assert.equal((await ok.arrayBuffer()).byteLength, 10);
  assert.equal((await fetch(base + path.replace(/k=[^&]+/, 'k=bad'))).status, 404);
  const e = Date.now() - 1000; assert.equal((await fetch(base + `/m/${media_id}?e=${e}&k=${require('../src/util').hmac(process.env.DOMO_LINK_KEY, `m:${media_id}:${e}`)}`)).status, 404);
});

test('scheduled post can be held, re-targeted and released', async () => {
  const later = new Date(Date.now() + 3600e3).toISOString();
  const r = await call('POST', '/api/domo/publish', { ext_ref: 'huddle:later1', post: { type: 'announcement', title: 'Later', audience: { all: true }, send_at: later } });
  assert.equal(r.status, 200); assert.equal(r.data.status, 'scheduled');
  const h1 = await call('POST', `/api/domo/posts/${r.data.id}/target`, { hold: true });
  assert.equal(h1.status, 200, JSON.stringify(h1.data)); assert.equal(h1.data.status, 'draft');
  const h2 = await call('POST', `/api/domo/posts/${r.data.id}/target`, { audience: { regions: ['South'] }, release: true });
  assert.equal(h2.status, 200, JSON.stringify(h2.data)); assert.equal(h2.data.status, 'scheduled');
  const p = await h.db.one('SELECT audience FROM posts WHERE id=$1', [r.data.id]);
  assert.equal(p.audience.all, false); assert.equal(p.audience.regions.length, 1);
});

test('store list from Huddle fills the /join store picker', async () => {
  const r = await call('POST', '/api/domo/stores', { stores: [{ number: 87, name: 'HARLINGEN1', state: 'TX', region: 'South Texas (9206)' }] });
  assert.equal(r.status, 200); assert.equal(r.data.stores, 1);
  const page = await (await fetch(base + '/join')).text();
  assert.match(page, /HARLINGEN1/);
});

test('complete store list from Huddle takes closed stores off /join', async () => {
  const open = Array.from({ length: 22 }, (_, i) => ({ number: 7000 + i, name: 'OPEN' + i, state: 'TX', region: 'South Texas (9206)' }));
  await call('POST', '/api/domo/stores', { stores: [...open, { number: 7999, name: 'SHUTTING', state: 'TX' }] });
  let page = await (await fetch(base + '/join')).text();
  assert.match(page, /SHUTTING/);
  const short = await call('POST', '/api/domo/stores', { stores: open.slice(0, 5), complete: true });
  assert.equal(short.data.closed, 0, 'a short list never closes stores');
  const r = await call('POST', '/api/domo/stores', { stores: open, complete: true });
  assert.equal(r.status, 200); assert.ok(r.data.closed >= 1);
  page = await (await fetch(base + '/join')).text();
  assert.doesNotMatch(page, /SHUTTING/); assert.match(page, /OPEN21/);
});

test('/join store field accepts a typed number or city', async () => {
  await call('POST', '/api/domo/stores', { stores: [{ number: 359, name: 'AUBURN', state: 'WA', region: 'Washington / Arizona (9130)' }] });
  const page = await (await fetch(base + '/join')).text();
  assert.match(page, /<datalist id="storelist">[\s\S]*#359 AUBURN/);
  for (const v of ['#359 AUBURN', '359', 'auburn']) {
    const body = new URLSearchParams({ step: 'send', name: 'Test Person', phone: '5125550' + String(100 + ['#359 AUBURN', '359', 'auburn'].indexOf(v)), store: v, role: 'Store Manager', consent: '1' });
    const r = await fetch(base + '/join', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const row = await h.db.one('SELECT store FROM sms_signups WHERE phone LIKE $1 ORDER BY id DESC LIMIT 1', ['%' + body.get('phone')]);
    assert.ok(row, `sign-up saved for ${v} (status ${r.status})`); assert.equal(Number(row.store), 359, v);
  }
  const bad = await fetch(base + '/join', { method: 'POST', body: new URLSearchParams({ step: 'send', name: 'X Y', phone: '5125550999', store: '99999', role: 'Store Manager', consent: '1' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(bad.status, 400);
});

test('replaces_ext_id moves a phone from an old Domo record to the right one, and only then', async () => {
  await call('POST', '/api/domo/stores', { stores: [{ number: 588, name: 'SAN MARCOS' }, { number: 593, name: 'RIVERSIDE' }] });
  const base1 = { name: 'Caylee Test', phone: '5125557119', opt_in: true, opt_in_date: '2026-12-18', active: true };
  await call('POST', '/api/domo/people', { people: [{ ...base1, ext_id: 'ee:T1', role: 'Store Staff', store: '588' }] });
  const no = await call('POST', '/api/domo/people', { people: [{ ...base1, ext_id: 'sm:T593', role: 'Store Manager', store: '593' }] });
  assert.equal(no.data.errors[0].error, 'phone belongs to another employee');
  const wrong = await call('POST', '/api/domo/people', { people: [{ ...base1, ext_id: 'sm:T593', role: 'Store Manager', store: '593', replaces_ext_id: 'ee:OTHER' }] });
  assert.equal(wrong.data.errors.length, 1);
  const ok = await call('POST', '/api/domo/people', { people: [{ ...base1, ext_id: 'sm:T593', role: 'Store Manager', store: '593', replaces_ext_id: 'ee:T1' }] });
  assert.equal(ok.data.errors.length, 0, JSON.stringify(ok.data)); assert.equal(ok.data.updated, 1);
  const u = await h.db.one(`SELECT u.ext_id, u.role, s.number FROM users u JOIN stores s ON s.id=u.store_id WHERE u.phone LIKE '%5125557119'`);
  assert.equal(u.ext_id, 'sm:T593'); assert.equal(u.role, 'manager'); assert.equal(u.number, 593);
});
