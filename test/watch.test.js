'use strict';
process.env.DOMO_LINK_KEY = 'domo-link-test-key';
// Watch links: Domo sends the texts; each person's link opens /w/<token> with no login.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const link = require('../src/domolink');
const watch = require('../src/watch');

let base;
const tok = () => link.sign({ sub: 'tom@buddyrents.com', name: 'Tom', scope: 'huddle', exp: Date.now() + 600000 });
const ORIGIN = 'https://abc123.domoapps.prod5.domo.com';
const domo = async (method, path, body, raw) => {
  const r = await fetch(base + path, { method, headers: { Origin: ORIGIN, Authorization: 'Bearer ' + tok(), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) }, body: body ? (raw ? body : JSON.stringify(body)) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const fakeMp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(4000, 7)]);
const wl = (item, person = 'ee:101', days = 30) => watch.sign({ i: item, p: person, n: 'Maria', exp: Date.now() + days * 864e5 });
const sameOrigin = (path, body) => fetch(base + path, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

before(async () => { await h.start(); base = h.getBase(); });
after(h.stop);

test('Domo registers a message and a video (idempotent on ref); needs the Huddle token', async () => {
  const noTok = await fetch(base + '/api/domo/items', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{"ref":"x","title":"y"}' });
  assert.equal(noTok.status, 401);
  const a = await domo('POST', '/api/domo/items', { ref: 'huddle:msg:1', kind: 'message', title: 'Inventory count Friday', body: 'Be ready by 9.', must_read: true });
  const b = await domo('POST', '/api/domo/items', { ref: 'huddle:msg:1', kind: 'message', title: 'Inventory count Friday', body: 'Be ready by 9am.', must_read: true });
  assert.equal(a.status, 200); assert.equal(a.data.id, b.data.id);
  const up = await domo('POST', '/api/domo/upload', fakeMp4, true); assert.equal(up.status, 200);
  const v = await domo('POST', '/api/domo/items', { ref: 'huddle:video:9', kind: 'video', title: 'Finish strong', media_id: up.data.media_id });
  assert.equal(v.status, 200);
  assert.equal((await domo('POST', '/api/domo/items', { ref: 'huddle:video:10', kind: 'video', title: 'x', media_id: 999999 })).status, 400);
});

test('the link page shows the message to its person, and only with a good link', async () => {
  const id = (await domo('POST', '/api/domo/items', { ref: 'huddle:msg:2', kind: 'message', title: 'Hello <team>', body: 'Body text' })).data.id;
  const r = await fetch(base + '/w/' + wl(id));
  const html = await r.text();
  assert.equal(r.status, 200); assert.match(html, /Hello &lt;team&gt;/); assert.match(html, /Hi Maria/);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(base + '/w/' + wl(id).slice(0, -3) + 'abc')).status, 404, 'tampered');
  assert.equal((await fetch(base + '/w/' + watch.sign({ i: id, p: 'ee:1', exp: Date.now() - 1000 }))).status, 410, 'expired');
  assert.equal((await fetch(base + '/w/' + watch.sign({ i: id, p: 'ee:1', exp: Date.now() + 400 * 864e5 }))).status, 404, 'too long');
  const huddleTok = tok();   // a Huddle API token must not open a watch page
  assert.equal((await fetch(base + '/w/' + huddleTok)).status, 404);
});

test('a watch link cannot be used as a Huddle API token', async () => {
  const r = await fetch(base + '/api/domo/ping', { headers: { Authorization: 'Bearer ' + wl(1) } });
  assert.equal(r.status, 401);
});

test('progress, completion and must-read acknowledgement come back to Domo', async () => {
  const id = (await domo('POST', '/api/domo/items', { ref: 'huddle:msg:3', kind: 'message', title: 'Must read', must_read: true })).data.id;
  const t = wl(id, 'ee:202');
  await fetch(base + '/w/' + t);
  assert.equal((await sameOrigin(`/api/w/${t}/ack`)).status, 200);
  const up = await domo('POST', '/api/domo/upload', fakeMp4, true);
  const vid = (await domo('POST', '/api/domo/items', { ref: 'huddle:video:11', kind: 'video', title: 'V', media_id: up.data.media_id })).data.id;
  const tv = wl(vid, 'ee:202');
  await sameOrigin(`/api/w/${tv}/progress`, { seconds: 50, duration: 100 });
  await sameOrigin(`/api/w/${tv}/progress`, { seconds: 20, duration: 100 });   // never goes backwards
  await sameOrigin(`/api/w/${tv}/progress`, { seconds: 95, duration: 100 });
  const vr = await fetch(base + `/api/w/${tv}/video`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(vr.status, 206);
  const ev = await domo('GET', '/api/domo/watch-events?since=2000-01-01T00:00:00Z');
  const m = ev.data.events.find((e) => e.ref === 'huddle:msg:3' && e.person === 'ee:202');
  const v = ev.data.events.find((e) => e.ref === 'huddle:video:11' && e.person === 'ee:202');
  assert.ok(m.acked_at); assert.equal(v.seconds, 95); assert.equal(v.completed, true);
  assert.ok(!JSON.stringify(ev.data).match(/\+1\d{10}/), 'no phone numbers');
  assert.equal((await sameOrigin(`/api/w/${wl(id).slice(0, -2)}xx/ack`)).status, 404);
});

test('claim: each person once per item (no double texts), failed sends retry up to 3 tries, short links work', async () => {
  const id = (await domo('POST', '/api/domo/items', { ref: 'huddle:msg:claim', kind: 'message', title: 'Claim test', body: 'Hi' })).data.id;
  const ppl = [{ p: 'ee:1', n: 'Ana' }, { p: 'ee:2', n: 'Bo' }];
  const a = await domo('POST', '/api/domo/claim', { item_id: id, people: ppl });
  const b = await domo('POST', '/api/domo/claim', { item_id: id, people: ppl });   // a second sender at the same time
  assert.equal(a.data.claimed.length, 2); assert.equal(b.data.claimed.length, 0, 'nobody claimed twice');
  const code = a.data.claimed.find((c) => c.p === 'ee:1').code;
  assert.match(code, /^[A-Za-z0-9]{10}$/);
  const page = await fetch(base + '/w/' + code); const html = await page.text();
  assert.equal(page.status, 200); assert.match(html, /Hi Ana/);
  assert.equal((await fetch(base + '/w/AAAAAAAAAA')).status, 404);
  assert.equal((await fetch(base + '/w/%E0%A4%A')).status, 404, 'malformed link is a 404, not a crash');
  await domo('POST', '/api/domo/sent', { item_id: id, results: [{ p: 'ee:1', status: 'sent' }, { p: 'ee:2', status: 'failed' }] });
  const c = await domo('POST', '/api/domo/claim', { item_id: id, people: ppl });
  assert.deepEqual(c.data.claimed.map((x) => x.p), ['ee:2'], 'only the failed one is retried');
  await domo('POST', '/api/domo/sent', { item_id: id, results: [{ p: 'ee:2', status: 'failed' }] });
  assert.equal((await domo('POST', '/api/domo/claim', { item_id: id, people: ppl })).data.claimed.length, 1, 'third try');
  await domo('POST', '/api/domo/sent', { item_id: id, results: [{ p: 'ee:2', status: 'failed' }] });
  assert.equal((await domo('POST', '/api/domo/claim', { item_id: id, people: ppl })).data.claimed.length, 0, 'gives up after 3');
  const st = await domo('GET', '/api/domo/item-status?ref=huddle:msg:claim');
  assert.equal(st.data.counts.sent, 1); assert.equal(st.data.counts.failed, 1);
});

test('opening the page alone (link preview) is not counted; the page script reports the open', async () => {
  const id = (await domo('POST', '/api/domo/items', { ref: 'huddle:msg:preview', kind: 'message', title: 'Preview test' })).data.id;
  const code = (await domo('POST', '/api/domo/claim', { item_id: id, people: [{ p: 'ee:9', n: 'Cy' }] })).data.claimed[0].code;
  await fetch(base + '/w/' + code);
  let ev = await domo('GET', '/api/domo/watch-events?since=2000-01-01T00:00:00Z');
  assert.ok(!ev.data.events.some((e) => e.ref === 'huddle:msg:preview'), 'a bare GET is not an open');
  await sameOrigin(`/api/w/${code}/open`);
  ev = await domo('GET', '/api/domo/watch-events?since=2000-01-01T00:00:00Z');
  assert.ok(ev.data.events.some((e) => e.ref === 'huddle:msg:preview' && e.person === 'ee:9'));
});

test('Monday huddle links carry the weekly goals form; goals save per person per Monday and Domo reads them', async () => {
  const m = await domo('POST', '/api/domo/items', { ref: 'huddle:monday-text:2026-12-28', kind: 'message', title: 'Monday huddle', body: 'Results…' });
  const other = await domo('POST', '/api/domo/items', { ref: 'huddle:msg:goals-none', kind: 'message', title: 'Inventory', body: 'x' });
  const page = await (await fetch(base + '/w/' + wl(m.data.id, 'sm:87'))).text();
  assert.match(page, /This week's goals/); assert.match(page, /11 AM today/);
  assert.doesNotMatch(await (await fetch(base + '/w/' + wl(other.data.id, 'sm:87'))).text(), /This week's goals/);
  assert.equal((await sameOrigin('/api/w/' + wl(other.data.id, 'sm:87') + '/goals', { goals: [{ text: 'x' }] })).status, 400, 'not a Monday link');
  assert.equal((await sameOrigin('/api/w/' + wl(m.data.id, 'sm:87') + '/goals', { goals: [{ text: '   ' }] })).status, 400, 'empty');
  const s = await sameOrigin('/api/w/' + wl(m.data.id, 'sm:87') + '/goals', { goals: [{ text: '25 deliveries' }, { text: 'Get 15+ under 8%' }, ''] });
  assert.equal(s.status, 200); assert.equal((await s.json()).week, '2026-12-28');
  await sameOrigin('/api/w/' + wl(m.data.id, 'sm:87') + '/goals', { goals: [{ text: '30 deliveries' }] });   // update, not a second row
  const again = await (await fetch(base + '/w/' + wl(m.data.id, 'sm:87'))).text();
  assert.match(again, /value="30 deliveries"/); assert.match(again, /Update goals/);
  const g = await domo('GET', '/api/domo/goals?week=2026-12-28');
  assert.equal(g.status, 200); assert.equal(g.data.goals.length, 1);
  assert.equal(g.data.goals[0].person, 'sm:87'); assert.deepEqual(g.data.goals[0].goals, [{ text: '30 deliveries' }]);
  assert.equal((await fetch(base + '/api/domo/goals?week=2026-12-28')).status, 401, 'Domo token needed');
  assert.equal((await domo('GET', '/api/domo/goals?week=nope')).status, 400);
});

test('next Monday shows last week\'s goals to mark Hit / Partly / Missed; results save on last week\'s row', async () => {
  const m1 = await domo('POST', '/api/domo/items', { ref: 'huddle:monday:2027-01-04', kind: 'message', title: 'Monday huddle', body: 'x' });
  const m2 = await domo('POST', '/api/domo/items', { ref: 'huddle:monday-text:2027-01-11', kind: 'message', title: 'Monday huddle', body: 'y' });
  await sameOrigin('/api/w/' + wl(m1.data.id, 'sm:95') + '/goals', { goals: [{ text: '20 deliveries' }, { text: 'Clear 10 past dues' }] });
  const page = await (await fetch(base + '/w/' + wl(m2.data.id, 'sm:95'))).text();
  assert.match(page, /Last week's goals/); assert.match(page, /20 deliveries/); assert.match(page, /Partly/);
  const s = await sameOrigin('/api/w/' + wl(m2.data.id, 'sm:95') + '/goals', { goals: [{ text: '25 deliveries' }], results: [{ status: 'hit' }, { status: 'missed' }] });
  assert.equal(s.status, 200);
  const g = await domo('GET', '/api/domo/goals?week=2027-01-04');
  assert.deepEqual(g.data.goals[0].results, [{ status: 'hit' }, { status: 'missed' }]);
});
