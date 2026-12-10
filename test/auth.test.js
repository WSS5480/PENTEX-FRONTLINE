'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

test('unknown phone is rejected in demo mode', async () => {
  const r = await h.client().post('/api/auth/request', { phone: '+15559999999' }, { 'X-Forwarded-For': '1.1.1.1' });
  assert.equal(r.status, 404);
  assert.equal(r.data.error, 'not_on_roster');
});

test('bad phone format is rejected', async () => {
  const r = await h.client().post('/api/auth/request', { phone: '123' }, { 'X-Forwarded-For': '1.1.1.2' });
  assert.equal(r.status, 400);
});

test('phone + code login sets an httpOnly SameSite=Lax cookie and /api/me works', async () => {
  const c = h.client();
  const r = await c.post('/api/auth/request', { phone: '(555) 000-0200' }, { 'X-Forwarded-For': '1.1.1.3' });
  assert.equal(r.status, 200);
  assert.match(r.data.demoCode, /^\d{6}$/);
  const v = await c.post('/api/auth/verify', { phone: '5550000200', code: r.data.demoCode });
  assert.equal(v.status, 200);
  const sc = v.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/);
  const me = await c.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.name, 'Staff 1');
  assert.ok(me.data.user.phone.includes('•') && me.data.user.phone !== '+15550000200', 'phone is masked');
});

test('codes are stored hashed, not in plain text', async () => {
  const c = h.client();
  const r = await c.post('/api/auth/request', { phone: fx.users.staff2.phone }, { 'X-Forwarded-For': '1.1.1.4' });
  const row = await h.db.one('SELECT code_hash FROM login_codes WHERE phone=$1 ORDER BY id DESC LIMIT 1', [fx.users.staff2.phone]);
  assert.notEqual(row.code_hash, r.data.demoCode);
  assert.equal(row.code_hash.length, 64);
});

test('wrong code fails; 5 wrong attempts lock the code', async () => {
  const c = h.client();
  const r = await c.post('/api/auth/request', { phone: fx.users.staff3.phone }, { 'X-Forwarded-For': '1.1.1.5' });
  const wrong = r.data.demoCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    const v = await c.post('/api/auth/verify', { phone: fx.users.staff3.phone, code: wrong });
    assert.equal(v.status, 400);
  }
  const v = await c.post('/api/auth/verify', { phone: fx.users.staff3.phone, code: r.data.demoCode });
  assert.equal(v.status, 429);
});

test('codes expire after 10 minutes', async () => {
  const c = h.client();
  const r = await c.post('/api/auth/request', { phone: fx.users.staff4.phone }, { 'X-Forwarded-For': '1.1.1.6' });
  const row = await h.db.one('SELECT expires_at, created_at FROM login_codes WHERE phone=$1 ORDER BY id DESC LIMIT 1', [fx.users.staff4.phone]);
  const ttl = new Date(row.expires_at) - new Date(row.created_at);
  assert.ok(ttl > 9.9 * 60000 && ttl <= 10.1 * 60000, 'ttl is 10 minutes');
  await h.db.query(`UPDATE login_codes SET expires_at = now() - interval '1 second' WHERE phone=$1`, [fx.users.staff4.phone]);
  const v = await c.post('/api/auth/verify', { phone: fx.users.staff4.phone, code: r.data.demoCode });
  assert.equal(v.status, 400);
});

test('code requests are rate-limited per phone', async () => {
  const c = h.client();
  const phone = fx.users.mgr4.phone;
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await c.post('/api/auth/request', { phone }, { 'X-Forwarded-For': `2.2.2.${i}` })).status);
  assert.deepEqual(codes, [200, 200, 200]);
  const r = await c.post('/api/auth/request', { phone }, { 'X-Forwarded-For': '2.2.2.9' });
  assert.equal(r.status, 429);
});

test('code requests are rate-limited per IP', async () => {
  const c = h.client();
  let last;
  for (let i = 0; i < 31; i++) last = await c.post('/api/auth/request', { phone: `+1555123${String(i).padStart(4, '0')}` }, { 'X-Forwarded-For': '9.9.9.9' });
  assert.equal(last.status, 429);
});

test('CSRF: state-changing requests need a same-origin Origin header', async () => {
  const c = await h.login(fx.users.mgr1);
  const base = h.getBase();
  const noOrigin = await fetch(base + '/api/commitments', { method: 'POST', headers: { Cookie: c.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'test' }) });
  assert.equal(noOrigin.status, 403);
  const evil = await fetch(base + '/api/commitments', { method: 'POST', headers: { Cookie: c.cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'test' }) });
  assert.equal(evil.status, 403);
  const ok = await c.post('/api/commitments', { body: 'Call every past due by noon' });
  assert.equal(ok.status, 200);
});

test('tampered session cookie is rejected; logout ends the session', async () => {
  const c = await h.login(fx.users.mgr2);
  const bad = h.client(c.cookie.slice(0, -2) + 'xx');
  assert.equal((await bad.get('/api/me')).status, 401);
  assert.equal((await c.get('/api/me')).status, 200);
  const saved = c.cookie;
  await c.post('/api/auth/logout');
  assert.equal((await h.client(saved).get('/api/me')).status, 401);
});

test('demo shortcut login only works on a demo-seeded database', async () => {
  const r = await h.client().post('/api/auth/demo', { user_id: fx.users.admin.id });
  assert.equal(r.status, 404);
});

test('deactivated users cannot sign in', async () => {
  await h.db.query('UPDATE users SET active=false WHERE id=$1', [fx.users.patrick.id]);
  const r = await h.client().post('/api/auth/request', { phone: fx.users.patrick.phone }, { 'X-Forwarded-For': '3.3.3.3' });
  assert.equal(r.status, 404);
  await h.db.query('UPDATE users SET active=true WHERE id=$1', [fx.users.patrick.id]);
});

test('public SMS terms and privacy pages need no login', async () => {
  for (const p of ['/sms-terms', '/terms', '/privacy', '/sms-optin', '/sms-optin-form.png']) {
    const r = await fetch(h.getBase() + p);
    assert.equal(r.status, 200);
    if (p.endsWith('.png')) { assert.equal(r.headers.get('content-type'), 'image/png'); continue; }
    const t = await r.text();
    assert.match(t, /Pentex Frontline/);
  }
  // Twilio A2P checklist wording
  const tc = await (await fetch(h.getBase() + '/terms')).text();
  assert.match(tc, /<h1>Terms &amp; Conditions<\/h1>/); assert.match(tc, /<h2>SMS Terms<\/h2>/); assert.match(tc, /Message and data rates may apply/); assert.match(tc, /Pentex, LLC/);
  const pp = await (await fetch(h.getBase() + '/privacy')).text();
  assert.match(pp, /<h1>Privacy Policy<\/h1>/); assert.match(pp, /We do not sell or share your SMS opt-in data or personal information with third parties for marketing purposes/); assert.match(pp, /Pentex, LLC/);
  const terms = await (await fetch(h.getBase() + '/sms-terms')).text();
  assert.match(terms, /Reply STOP/); assert.match(terms, /Message and data rates may apply/); assert.match(terms, /\/privacy/);
  const priv = await (await fetch(h.getBase() + '/privacy')).text();
  assert.match(priv, /not sold or shared with third parties or affiliates for marketing/);
  // Public sign-up flow page for carrier review: unchecked box, same disclosure as the app, links to terms + privacy.
  const optin = await (await fetch(h.getBase() + '/sms-optin')).text();
  assert.match(optin, /not a condition of employment/);
  assert.match(optin, /type="checkbox" disabled\s+style/); // shown unchecked
  assert.doesNotMatch(optin, /<input[^>]*\schecked/);
  assert.match(optin, /\/terms/); assert.match(optin, /\/privacy/);
  const consent = require('../src/i18n').en.consent_default;
  assert.doesNotMatch(consent, /DRAFT/);
  assert.ok(consent.startsWith('I agree to receive work text messages from Pentex Frontline'));
});

test('login codes are never stored in the SMS outbox (even in DEMO mode)', async () => {
  const c = h.client();
  const r = await c.post('/api/auth/request', { phone: fx.users.staff4.phone }, { 'X-Forwarded-For': '1.1.9.1' });
  assert.equal(r.status, 200);
  const row = await h.db.one('SELECT body FROM sms_outbox WHERE to_phone=$1 ORDER BY id DESC LIMIT 1', [fx.users.staff4.phone]);
  assert.ok(row, 'outbox row written');
  assert.ok(!row.body.includes(r.data.demoCode), 'code redacted');
  assert.match(row.body, /\*{6}/);
});

test('wrong codes are capped per phone per day across codes; admin save unlocks', async () => {
  const u = fx.users.mgr4;
  let ipn = 0;
  const fresh = async () => {
    await h.db.query(`UPDATE login_codes SET created_at = created_at - interval '2 hours' WHERE phone=$1`, [u.phone]); // dodge the per-hour request limit, keep inside 24 h
    return h.client().post('/api/auth/request', { phone: u.phone }, { 'X-Forwarded-For': '9.9.9.' + (++ipn) });
  };
  const c = h.client();
  for (let round = 0; round < 2; round++) {
    assert.equal((await fresh()).status, 200);
    for (let i = 0; i < 5; i++) await c.post('/api/auth/verify', { phone: u.phone, code: '000000' });
  }
  const r = await fresh();
  assert.equal(r.status, 429);
  assert.equal(r.data.error, 'too_many_failures');
  const admin = await h.login(fx.users.admin);
  const s = await admin.put(`/api/admin/users/${u.id}`, { name: u.name, phone: u.phone, role: 'manager', store_id: fx.stores[3].id });
  assert.equal(s.status, 200);
  const again = await h.client().post('/api/auth/request', { phone: u.phone }, { 'X-Forwarded-For': '9.9.8.1' });
  assert.equal(again.status, 200);
});
