'use strict';
// Twilio inbound webhook with signature validation (TWILIO_AUTH_TOKEN set), STOP/START/HELP,
// and a check that every UI string key used in public/js exists in the i18n object.
process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';
process.env.PUBLIC_URL = 'https://frontline.example.com';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers');
const { twilioSignature } = require('../src/sms');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

async function inbound(params, sign = true) {
  const url = 'https://frontline.example.com/api/twilio/inbound';
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (sign) headers['X-Twilio-Signature'] = twilioSignature('test-auth-token', url, params);
  const r = await fetch(h.getBase() + '/api/twilio/inbound', { method: 'POST', headers, body: new URLSearchParams(params) });
  return { status: r.status, text: await r.text() };
}

test('unsigned or wrongly signed webhooks are rejected', async () => {
  assert.equal((await inbound({ From: fx.users.staff1.phone, Body: 'STOP' }, false)).status, 403);
  const r = await fetch(h.getBase() + '/api/twilio/inbound', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': 'bogus' }, body: 'From=%2B15550000200&Body=STOP' });
  assert.equal(r.status, 403);
  assert.equal((await h.db.one('SELECT sms_opt_out FROM users WHERE id=$1', [fx.users.staff1.id])).sms_opt_out, false);
});

test('STOP opts out, START opts back in, HELP replies', async () => {
  const stop = await inbound({ From: fx.users.staff1.phone, Body: ' stop ', MessageSid: 'SM1' });
  assert.equal(stop.status, 200);
  assert.match(stop.text, /<Response>/);
  assert.equal((await h.db.one('SELECT sms_opt_out FROM users WHERE id=$1', [fx.users.staff1.id])).sms_opt_out, true);
  // opted-out users are skipped for program texts
  const sms = require('../src/sms');
  const r = await sms.sendSms({ userId: fx.users.staff1.id, to: fx.users.staff1.phone, body: 'x' });
  assert.equal(r.status, 'skipped');
  const start = await inbound({ From: fx.users.staff1.phone, Body: 'START' });
  assert.match(start.text, /resubscribed/);
  assert.equal((await h.db.one('SELECT sms_opt_out FROM users WHERE id=$1', [fx.users.staff1.id])).sms_opt_out, false);
  const help = await inbound({ From: '+15551112222', Body: 'HELP' });
  assert.match(help.text, /Reply STOP/);
});

test('every t() key used by the front end exists in src/i18n.js', () => {
  const { en } = require('../src/i18n');
  const look = (k) => k.split('.').reduce((o, x) => (o && o[x] !== undefined ? o[x] : undefined), en.ui) ?? k.split('.').reduce((o, x) => (o && o[x] !== undefined ? o[x] : undefined), en);
  const dir = path.join(__dirname, '..', 'public', 'js');
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
  walk(dir);
  const missing = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\('([a-z0-9_.]+)'[,)]/g)) if (look(m[1]) === undefined && m[1] !== 'a.b' && m[1] !== 'key') missing.push(`${path.basename(f)}: ${m[1]}`);
  }
  // dynamic keys built from known lists
  const dyn = [...['feed', 'videos', 'chat', 'store', 'more', 'dashboard', 'approvals', 'rm'].map((k) => 'tab.' + k),
    ...Object.keys(en.post_type).length ? [] : [],
    ...['draft', 'pending_approval', 'scheduled', 'sending', 'sent', 'rejected'].map((k) => 'status.' + k),
    ...['admin', 'exec_tom', 'exec', 'rm', 'manager_b10', 'manager', 'staff'].map((k) => 'login.demo_role.' + k),
    ...['unsupported', 'denied', 'on', 'off'].map((k) => 'push.state.' + k),
    ...['automation', 'manual', 'api'].map((k) => 'appr.source.' + k),
    ...['direct', 'group'].map((k) => 'chat.kind_' + k),
    ...['sent', 'scheduled', 'pending_approval'].map((k) => 'compose.done_' + k),
    ...['all', 'unread', 'must_read'].map((k) => 'feed.filter_' + k),
    ...['new', 'used', 'all'].map((k) => 'stories.f_' + k),
    ...['mode', 'public_url', 'twilio', 'vapid', 'session', 'api_key', 'export_key', 'domo', 'domo_roster', 'domo_tiers', 'media'].map((k) => 'set.' + k),
    ...['view_rate', 'huddle', 'must_read', 'commitments', 'bottom10', 'sms_optin'].map((k) => 'dash.' + k),
    ...['staff', 'manager', 'rm', 'exec', 'admin'].map((k) => 'role.' + k)];
  for (const k of dyn) if (look(k) === undefined) missing.push('dynamic: ' + k);
  // every server error code has a friendly message
  const codes = new Set();
  const srcDir = path.join(__dirname, '..', 'src');
  const walk2 = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk2(path.join(d, e.name)) : codes.add(fs.readFileSync(path.join(d, e.name), 'utf8'))));
  walk2(srcDir);
  for (const src of codes) for (const m of src.matchAll(/HttpError\(\d+, '([a-z_]+)'/g)) if (!en.ui.errors[m[1]]) missing.push('error: ' + m[1]);
  assert.deepEqual([...new Set(missing)], []);
});
