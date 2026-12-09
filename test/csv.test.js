'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { parseCsv, csvObjects, toCsv, normalizePhone } = require('../src/util');
const tiers = require('../src/tiers');
const { weekStart } = require('../src/time');

let fx; let admin;
before(async () => { ({ fx } = await h.start()); admin = await h.login(fx.users.admin); });
after(h.stop);

test('CSV parser handles quotes, escaped quotes, CRLF, BOM and blank lines', () => {
  const rows = parseCsv('﻿a,b,c\r\n"x, y","he said ""hi""",3\r\n\r\n"multi\nline",,z\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['x, y', 'he said "hi"', '3'], ['multi\nline', '', 'z']]);
  const objs = csvObjects('Store Number,Gap To Top 10\n101,4\n');
  assert.equal(objs[0].store_number, '101'); assert.equal(objs[0].gap_to_top_10, '4');
});

test('CSV export escapes quotes and guards against formula injection', () => {
  const out = toCsv(['a', 'b'], [{ a: '=SUM(1)', b: 'x,"y"' }]);
  assert.equal(out, 'a,b\n\'=SUM(1),"x,""y"""\n');
});

test('phone normalization', () => {
  assert.equal(normalizePhone('(210) 555-0101'), '+12105550101');
  assert.equal(normalizePhone('1-210-555-0101'), '+12105550101');
  assert.equal(normalizePhone('+44 20 7946 0958'), '+442079460958');
  assert.equal(normalizePhone('555-0101'), null);
});

test('roster CSV import: creates regions/stores/people, reports bad rows, sets managers and RMs', async () => {
  const csv = [
    'name,phone,store,role,region,store_name,state,sms_opt_in',
    'Maria Garcia,(210) 555-0101,701,staff,Hill Country,Boerne,TX,yes',
    'Jose Lopez,210-555-0102,701,Store Manager,Hill Country,,,yes',
    'Rhonda RM,210-555-0103,,Regional Manager,Hill Country,,,',
    'No Phone,,701,staff,Hill Country,,,',
    'Bad Store,210-555-0104,abc,staff,Hill Country,,,',
    ',210-555-0105,701,staff,,,,',
    'No Store Staff,210-555-0106,,staff,,,,',
  ].join('\n');
  const r = await admin.post('/api/admin/roster/import', csv, { 'Content-Type': 'text/csv' });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, 3);
  assert.equal(r.data.errors.length, 4);
  assert.deepEqual(r.data.errors.map((e) => e.line), [5, 6, 7, 8]);
  const store = await h.db.one('SELECT s.*, r.name AS region, r.rm_user_id FROM stores s JOIN regions r ON r.id=s.region_id WHERE number=701');
  assert.equal(store.name, 'Boerne'); assert.equal(store.state, 'TX'); assert.equal(store.region, 'Hill Country');
  const jose = await h.db.one(`SELECT * FROM users WHERE phone='+12105550102'`);
  assert.equal(jose.role, 'manager'); assert.equal(store.manager_user_id, jose.id); assert.equal(jose.consent_sms, true);
  const rhonda = await h.db.one(`SELECT * FROM users WHERE phone='+12105550103'`);
  assert.equal(store.rm_user_id, rhonda.id);
  // auto groups + group chat exist and include the new people
  assert.ok(await h.db.one(`SELECT 1 FROM groups WHERE key=$1`, ['store:' + store.id]));
  const chat = await h.db.one(`SELECT id FROM chats WHERE group_key=$1`, ['store:' + store.id]);
  const members = await h.db.many('SELECT user_id FROM chat_members WHERE chat_id=$1', [chat.id]);
  assert.equal(members.length, 2);
  // re-import updates, doesn't duplicate
  const again = await admin.post('/api/admin/roster/import', 'name,phone,store,role\nMaria G. Garcia,2105550101,701,staff\n', { 'Content-Type': 'text/csv' });
  assert.equal(again.data.created, 0); assert.equal(again.data.updated, 1);
  assert.equal((await h.db.one(`SELECT name FROM users WHERE phone='+12105550101'`)).name, 'Maria G. Garcia');
});

test('roster import is admin-only', async () => {
  const rm = await h.login(fx.users.rmA);
  assert.equal((await rm.post('/api/admin/roster/import', 'name,phone\n', { 'Content-Type': 'text/csv' })).status, 403);
});

test('tier CSV import: aliases, week normalized to Monday, errors reported', async () => {
  const csv = [
    'Store,Week,Tier,Focus Metric,Red Metric,Red Value,Gap to Top 10,15 Day Past Due %,Weeks at Target,Rank',
    '1,2026-11-05,Top 10,New Agreements,,,0,4.1%,3,1',
    '2,11/05/2026,Bottom 10,New Agreements,Past Due,9.9,22,9.9,0,60',
    '999,2026-11-05,middle,,,,5,5,1,30',
    '3,2026-11-05,awesome,,,,5,5,1,30',
  ].join('\n');
  const r = await admin.post('/api/admin/tiers/import', csv, { 'Content-Type': 'text/csv' });
  assert.equal(r.status, 200);
  assert.equal(r.data.imported, 2);
  assert.equal(r.data.errors.length, 2);
  assert.deepEqual(r.data.weeks, ['2026-11-02']);
  const row = await h.db.one(`SELECT * FROM tiers WHERE week='2026-11-02' AND store_id=$1`, [fx.stores[1].id]);
  assert.equal(row.tier, 'bottom10'); assert.equal(row.red_metric, 'past_due'); assert.equal(row.gap, 22); assert.equal(row.pastdue_pct, 9.9);
  const top = await h.db.one(`SELECT * FROM tiers WHERE week='2026-11-02' AND store_id=$1`, [fx.stores[0].id]);
  assert.equal(top.pastdue_pct, 4.1); assert.equal(top.streak, 3);
});

test('tier import without a week column uses the current week; re-import updates', async () => {
  const out = await tiers.importTierCsv('store,tier,gap\n3,middle,6\n');
  assert.deepEqual(out.weeks, [weekStart()]);
  assert.equal((await h.db.one('SELECT gap FROM tiers WHERE week=$1 AND store_id=$2', [weekStart(), fx.stores[2].id])).gap, 6);
});

test('tier URL import only accepts https', async () => {
  const r = await admin.post('/api/admin/tiers/url', { url: 'http://example.com/x.csv' });
  assert.equal(r.status, 400);
});

test('text links fall back to RENDER_EXTERNAL_URL when PUBLIC_URL is not set', () => {
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['-e', "console.log(require('./src/config').publicUrl)"], {
    cwd: require('path').join(__dirname, '..'), env: { ...process.env, PUBLIC_URL: '', RENDER_EXTERNAL_URL: 'https://pentex-frontline.onrender.com/' },
  }).toString().trim();
  assert.equal(out, 'https://pentex-frontline.onrender.com');
});
