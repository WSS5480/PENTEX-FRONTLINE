'use strict';
// Deployed without Twilio and without DEMO_MODE=1: login codes are refused ("Texting not set up yet"),
// except ADMIN_PHONE, whose code goes to the server log only. Nothing is ever shown on screen.
process.env.DEMO_MODE = '0';
process.env.ADMIN_PHONE = '(555) 000-9999'; // bootstrapped as admin 'Steve' on boot
delete process.env.TWILIO_AUTH_TOKEN;
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

function captureLog(fn) {
  const lines = []; const orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  return fn().finally(() => { console.log = orig; }).then((r) => ({ r, lines }));
}

test('config: not demo, texting not ready, no demo users', async () => {
  const r = await h.client().get('/api/config');
  assert.equal(r.data.demo, false);
  assert.equal(r.data.smsReady, false);
  assert.equal(r.data.demoUsers, undefined);
  const hz = await h.client().get('/healthz');
  assert.equal(hz.data.demo, false);
});

test('roster phone gets "Texting not set up yet" and never a code', async () => {
  const r = await h.client().post('/api/auth/request', { phone: fx.users.staff1.phone }, { 'X-Forwarded-For': '2.2.2.1' });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'sms_not_configured');
  assert.equal(r.data.demoCode, undefined);
  assert.ok(!JSON.stringify(r.data).match(/\d{6}/), 'no code anywhere in the response');
  const row = await h.db.one('SELECT count(*) AS n FROM login_codes WHERE phone=$1', [fx.users.staff1.phone]);
  assert.equal(row.n, 0, 'no usable code was created');
  const i18n = require('../src/i18n').en.ui.errors;
  assert.equal(i18n.sms_not_configured, 'Texting not set up yet');
});

test('the fixture admin (not ADMIN_PHONE) is refused too', async () => {
  const r = await h.client().post('/api/auth/request', { phone: fx.users.admin.phone }, { 'X-Forwarded-For': '2.2.2.4' });
  assert.equal(r.status, 503);
});

test('unknown phone gets the same answer (no roster enumeration)', async () => {
  const r = await h.client().post('/api/auth/request', { phone: '+15559990000' }, { 'X-Forwarded-For': '2.2.2.2' });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'sms_not_configured');
});

test('ADMIN_PHONE gets a code in the server log only, and it works', async () => {
  const c = h.client();
  const { r, lines } = await captureLog(() => c.post('/api/auth/request', { phone: '5550009999' }, { 'X-Forwarded-For': '2.2.2.3' }));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data), ['sent']);
  const line = lines.find((l) => /ADMIN_PHONE login code/.test(l));
  assert.ok(line, 'code printed to the log');
  const code = /code (\d{6})/.exec(line)[1];
  const out = await h.db.one(`SELECT count(*) AS n FROM sms_outbox WHERE body LIKE '%' || $1 || '%'`, [code]);
  assert.equal(out.n, 0, 'code not stored in the outbox');
  const v = await c.post('/api/auth/verify', { phone: '+15550009999', code });
  assert.equal(v.status, 200);
  const me = await c.get('/api/me');
  assert.equal(me.data.user.role, 'admin');
});

test('demo one-click login is off', async () => {
  const r = await h.client().post('/api/auth/demo', { user_id: fx.users.admin.id });
  assert.equal(r.status, 404);
});

test('Twilio webhook is refused without TWILIO_AUTH_TOKEN (no forged START/STOP)', async () => {
  await h.db.query('UPDATE users SET consent_sms=false, sms_opt_out=true WHERE id=$1', [fx.users.staff2.id]);
  const r = await fetch(h.getBase() + '/api/twilio/inbound', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: fx.users.staff2.phone, Body: 'START' }),
  });
  assert.equal(r.status, 403);
  const u = await h.db.one('SELECT consent_sms, sms_opt_out FROM users WHERE id=$1', [fx.users.staff2.id]);
  assert.equal(u.consent_sms, false); assert.equal(u.sms_opt_out, true);
});

test('posts still deliver in-app; texts are skipped, not attempted', async () => {
  const s = await require('../src/auth').createSession(fx.users.tom.id);
  const tom = h.client(`pf_sid=${s.cookieValue}`);
  const p = await tom.post('/api/posts', { title: 'Hello', body: 'x', audience: { stores: [fx.stores[0].id] }, deliver_sms: true });
  assert.equal(p.status, 200);
  const rows = await h.db.many('SELECT status FROM sms_outbox WHERE body LIKE $1', ['%Hello%']);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((x) => x.status === 'skipped'));
});

test('ADMIN_CODE_IN_LOG only ever logs the ADMIN_PHONE code, never another employee\'s', async () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'auth.js'), 'utf8');
  const i = src.indexOf("ADMIN_CODE_IN_LOG === '1'");
  assert.ok(i > 0);
  assert.match(src.slice(i - 40, i), /isAdminPhone &&/);
});
