'use strict';
process.env.DOMO_LINK_KEY = process.env.DOMO_LINK_KEY || 'domo-link-test-key';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const link = require('../src/domolink');

let base;
const tok = () => link.sign({ sub: 'tom@buddyrents.com', name: 'Tom', scope: 'huddle', exp: Date.now() + 600000 });
const api = (path, body, method = 'POST') => fetch(base + path, { method, headers: { Authorization: 'Bearer ' + tok(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2048, 7)]);
const upload = (code, title, buf = WEBM) => fetch(`${base}/api/w/${code}/tip`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Tip-Title': encodeURIComponent(title) }, body: buf });
let tipCode, plainCode;

before(async () => {
  await h.start(); base = h.getBase();
  const it = await (await api('/api/domo/items', { ref: 'huddle:tipreq:test', kind: 'message', title: 'Film a Thursday tip', body: 'Top 10 — show the others how', tip_request: true })).json();
  const plain = await (await api('/api/domo/items', { ref: 'huddle:msg:plain', kind: 'message', title: 'Hello', body: 'No tip here' })).json();
  tipCode = (await (await api('/api/domo/claim', { item_id: it.id, people: [{ p: 'sm:403', n: 'Ana' }] })).json()).claimed[0].code;
  plainCode = (await (await api('/api/domo/claim', { item_id: plain.id, people: [{ p: 'sm:403', n: 'Ana' }] })).json()).claimed[0].code;
});
after(h.stop);

test('tip-request link shows the Film button; a plain message does not', async () => {
  const w = await (await fetch(base + '/w/' + tipCode)).text(); assert.match(w, /Film your Thursday tip/); assert.match(w, new RegExp('/t/' + tipCode));
  const p = await (await fetch(base + '/w/' + plainCode)).text(); assert.doesNotMatch(p, /Film your Thursday tip/);
});

test('videographer page opens only for a tip request, and allows camera + mic', async () => {
  const r = await fetch(base + '/t/' + tipCode); assert.equal(r.status, 200);
  assert.match(r.headers.get('permissions-policy'), /microphone=\(self\)/); assert.match(await r.text(), /Hi Ana/);
  assert.equal((await fetch(base + '/t/' + plainCode)).status, 404);
  assert.equal((await fetch(base + '/t/nope123456')).status, 404);
});

test('upload a take → Huddle lists it with a playback link; wrong type and other items refused', async () => {
  const r = await upload(tipCode, 'How we clear the 15+ list'); assert.equal(r.status, 200);
  assert.equal((await upload(tipCode, 'x', Buffer.alloc(2048, 1))).status, 415);
  assert.equal((await upload(plainCode, 'x')).status, 404);
  const list = await (await api('/api/domo/tips?since=0', null, 'GET')).json();
  assert.equal(list.tips.length, 1); const t = list.tips[0];
  assert.equal(t.person, 'sm:403'); assert.equal(t.name, 'Ana'); assert.equal(t.title, 'How we clear the 15+ list'); assert.equal(t.ref, 'huddle:tipreq:test');
  assert.match(t.url, /\/m\/\d+\?e=/);
  assert.equal((await (await api('/api/domo/tips?since=' + t.id, null, 'GET')).json()).tips.length, 0);
  assert.equal((await fetch(base + '/api/domo/tips')).status, 401);
});

test('at most 5 takes per person per request', async () => {
  for (let i = 0; i < 4; i++) assert.equal((await upload(tipCode, 'take ' + i)).status, 200);
  assert.equal((await upload(tipCode, 'one too many')).status, 429);
});
