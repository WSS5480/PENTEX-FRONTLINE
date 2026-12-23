'use strict';
process.env.DOMO_LINK_KEY = process.env.DOMO_LINK_KEY || 'domo-link-test-key';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const db = require('../src/db');
const link = require('../src/domolink');
const { sha256 } = require('../src/util');

let base;
const tok = () => link.sign({ sub: 'tom@buddyrents.com', name: 'Tom', scope: 'huddle', exp: Date.now() + 600000 });
const post = (form, origin) => fetch(base + '/join', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(origin ? { Origin: origin } : {}) }, body: new URLSearchParams(form) });
before(async () => { await h.start(); base = h.getBase(); });
after(h.stop);

test('/join form renders with stores and consent wording', async () => {
  const r = await fetch(base + '/join?s=2');
  assert.equal(r.status, 200); const t = await r.text();
  assert.match(t, /Text me a code/); assert.match(t, /name="store"[^>]*value="#?2[ "]/); assert.match(t, /STOP to opt out/);
});

test('sign-up needs consent, a valid phone and a name', async () => {
  assert.equal((await post({ step: 'send', name: 'Ana Ruiz', phone: '5125550100' })).status, 400);
  assert.equal((await post({ step: 'send', name: 'Ana Ruiz', phone: '12', consent: '1' })).status, 400);
  assert.equal((await post({ step: 'send', name: '', phone: '5125550100', consent: '1' })).status, 400);
  assert.equal((await post({ step: 'send', name: 'Ana', phone: '5125550100', consent: '1' }, 'https://evil.example')).status, 403);
});

test('code confirms the sign-up; Domo reads it; wrong code and Domo without a token are refused', async () => {
  const r = await post({ step: 'send', name: 'Ana Ruiz', phone: '(512) 555-0101', store: '2', role: 'Store Manager', consent: '1' });
  assert.equal(r.status, 200); const t = await r.text(); assert.match(t, /ending in 0101/);
  const row = await db.one(`SELECT * FROM sms_signups WHERE phone='+15125550101' ORDER BY id DESC LIMIT 1`);
  assert.equal(row.status, 'pending');
  const out = await db.one(`SELECT body FROM sms_outbox WHERE to_phone='+15125550101' ORDER BY id DESC LIMIT 1`).catch(() => null);
  if (out) assert.doesNotMatch(out.body, /\d{4}\./);                       // the code is never stored in the outbox
  await db.query('UPDATE sms_signups SET code_hash=$1 WHERE id=$2', [sha256(row.id + ':1234'), row.id]);
  assert.equal((await post({ step: 'confirm', id: row.id, t: row.token, code: '9999' })).status, 400);
  assert.equal((await post({ step: 'confirm', id: row.id, t: 'bad', code: '1234' })).status, 400);
  const ok = await post({ step: 'confirm', id: row.id, t: row.token, code: '1234' });
  assert.equal(ok.status, 200); assert.match(await ok.text(), /signed up/);
  assert.equal((await fetch(base + '/api/domo/optins')).status, 401);
  const api = await fetch(base + '/api/domo/optins', { headers: { Authorization: 'Bearer ' + tok() } });
  assert.equal(api.status, 200); const j = await api.json();
  const me = j.optins.find((x) => x.phone === '+15125550101');
  assert.ok(me); assert.equal(me.name, 'Ana Ruiz'); assert.equal(me.store, 2); assert.equal(me.role, 'Store Manager'); assert.match(me.consent_text, /not a condition of employment/);
});

test('too many tries locks the code', async () => {
  await post({ step: 'send', name: 'Bo Lee', phone: '5125550102', store: '2', consent: '1' });
  const row = await db.one(`SELECT * FROM sms_signups WHERE phone='+15125550102' ORDER BY id DESC LIMIT 1`);
  await db.query('UPDATE sms_signups SET code_hash=$1 WHERE id=$2', [sha256(row.id + ':1234'), row.id]);
  for (let i = 0; i < 5; i++) await post({ step: 'confirm', id: row.id, t: row.token, code: '0000' });
  assert.equal((await post({ step: 'confirm', id: row.id, t: row.token, code: '1234' })).status, 400);
});

test('store people must pick a store; regional managers and executives may leave it blank', async () => {
  const r1 = await post({ step: 'send', name: 'No Store', phone: '5125550199', role: 'Store Manager', consent: '1' });
  assert.equal(r1.status, 400); assert.match(await r1.text(), /pick your store/i);
  const r2 = await post({ step: 'send', name: 'Rita Region', phone: '5125550198', role: 'Regional Manager', consent: '1' });
  assert.notEqual(r2.status, 400);
});
