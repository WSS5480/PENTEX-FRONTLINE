'use strict';
process.env.DOMO_LINK_KEY = process.env.DOMO_LINK_KEY || 'domo-link-test-key';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const link = require('../src/domolink');

let base;
const tok = () => link.sign({ sub: 'dm@buddyrents.com', name: 'Gabriel Soto', scope: 'huddle', exp: Date.now() + 600000 });
const DESK = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const domo = (path, body, method) => fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + tok(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const pub = (path, body, ua = DESK, method = 'POST') => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'User-Agent': ua }, body: body ? JSON.stringify(body) : undefined });
before(async () => { await h.start(); base = h.getBase(); });
after(h.stop);

test('Domo needs its signed token to open a call room', async () => {
  const r = await fetch(base + '/api/domo/calls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '1234', offer: '{}' }) });
  assert.ok(r.status === 401 || r.status === 403);
});

test('desktop join: passcode unlocks the offer, answer and lines reach Huddle, end closes it', async () => {
  const c = await (await domo('/api/domo/calls', { store: '87', store_name: '#87 HARLINGEN1', to_name: 'Frank Zamarron', code: '4821', video: true, offer: '{"type":"offer","sdp":"x"}' })).json();
  assert.match(c.path, /^\/c\/[A-Za-z0-9_-]+$/); const id = c.id;
  const page = await fetch(base + c.path, { headers: { 'User-Agent': DESK } }); assert.equal(page.status, 200);
  const t = await page.text(); assert.match(t, /\/c\.js/); assert.doesNotMatch(t, /4821/); assert.doesNotMatch(t, /offer/);
  assert.match(page.headers.get('permissions-policy'), /camera=\(self\)/); assert.match(page.headers.get('permissions-policy'), /microphone=\(self\)/);
  assert.equal((await pub(`/api/call/${id}/join`, { code: '0000' })).status, 403);
  const j = await (await pub(`/api/call/${id}/join`, { code: '4821' })).json();
  assert.equal(j.offer, '{"type":"offer","sdp":"x"}'); assert.equal(j.from, 'Gabriel Soto'); assert.ok(j.token);
  assert.equal((await pub(`/api/call/${id}/answer`, { token: 'nope', sdp: '{}' })).status, 403);
  assert.equal((await pub(`/api/call/${id}/answer`, { token: j.token, sdp: '{"type":"answer"}', name: 'Frank' })).status, 200);
  assert.equal((await pub(`/api/call/${id}/join`, { code: '4821' })).status, 409);       // a second computer can't take it over
  await pub(`/api/call/${id}/lines`, { token: j.token, lines: [{ t: 1, name: 'Frank', text: 'We will clear 20 accounts by Friday' }] });
  const s = await (await domo('/api/domo/calls/' + id)).json();
  assert.equal(s.status, 'live'); assert.equal(s.answer, '{"type":"answer"}'); assert.equal(s.answered_by, 'Frank'); assert.equal(s.lines[0].text, 'We will clear 20 accounts by Friday');
  await domo(`/api/domo/calls/${id}/end`, {});
  assert.equal((await (await pub(`/api/call/${id}/state`, null, DESK, 'GET')).status), 403);   // no token
  const st = await (await fetch(base + `/api/call/${id}/state`, { headers: { 'X-Call-Token': j.token, 'User-Agent': DESK } })).json();
  assert.equal(st.status, 'ended');
  const gone = await fetch(base + c.path, { headers: { 'User-Agent': DESK } }); assert.equal(gone.status, 404);
});

test('phones are turned away: page tells them to use the store computer and the API refuses', async () => {
  const c = await (await domo('/api/domo/calls', { store: '87', to_name: 'Frank', code: '1111', offer: '{}' })).json();
  const page = await fetch(base + c.path, { headers: { 'User-Agent': PHONE } });
  assert.equal(page.status, 200); assert.match(await page.text(), /store computer/);
  assert.equal((await pub(`/api/call/${c.id}/join`, { code: '1111' }, PHONE)).status, 403);
});

test('five wrong passcodes lock the room', async () => {
  const c = await (await domo('/api/domo/calls', { store: '87', to_name: 'Frank', code: '2222', offer: '{}' })).json();
  for (let i = 0; i < 5; i++) await pub(`/api/call/${c.id}/join`, { code: '9999' });
  const r = await pub(`/api/call/${c.id}/join`, { code: '2222' }); assert.equal(r.status, 423);
});
