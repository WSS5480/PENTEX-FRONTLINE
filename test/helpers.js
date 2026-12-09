'use strict';
// Test harness: fresh schema in TEST_DATABASE_URL, server on a random port, small fixture org.
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5433/frontline_test';
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-test-media-'));
process.env.EXPORT_KEY = process.env.EXPORT_KEY || 'export-test-key';
process.env.API_KEY = process.env.API_KEY || 'api-test-key';
process.env.DEMO_MODE = process.env.DEMO_MODE ?? '1'; // tests run in DEMO mode unless a test file sets it first
delete process.env.TWILIO_ACCOUNT_SID; delete process.env.TWILIO_FROM_NUMBER; delete process.env.TWILIO_MESSAGING_SERVICE_SID;

const db = require('../src/db');
const server = require('../src/server');
const { weekStart, addDays } = require('../src/time');

let srv = null;
let base = '';

async function resetDb() {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
}

/**
 * Fixture org:
 *  R1 "North" (RM: Rita, rmA) stores 1,2,3 ; R2 "South" (RM: Sam, rmB) store 4.
 *  tiers this week: s1 top10, s2 bottom10 (past_due), s3 middle, s4 most_improved.
 */
async function fixture() {
  const r1 = await db.one(`INSERT INTO regions(name) VALUES('North') RETURNING id`);
  const r2 = await db.one(`INSERT INTO regions(name) VALUES('South') RETURNING id`);
  const st = [];
  for (const [num, name, reg] of [[1, 'Alpha', r1.id], [2, 'Bravo', r1.id], [3, 'Charlie', r1.id], [4, 'Delta', r2.id]]) {
    st.push(await db.one(`INSERT INTO stores(number,name,state,region_id) VALUES($1,$2,'TX',$3) RETURNING *`, [num, name, reg]));
  }
  const u = {};
  const add = async (key, name, phone, role, extra = {}) => {
    u[key] = await db.one(
      `INSERT INTO users(name,phone,role,store_id,region_id,is_approver,consent_at,consent_sms) VALUES($1,$2,$3,$4,$5,$6,now(),true) RETURNING *`,
      [name, phone, role, extra.store || null, extra.region || null, !!extra.approver]);
  };
  await add('admin', 'Steve Admin', '+15550000001', 'admin');
  await add('tom', 'Tom Boss', '+15550000002', 'exec', { approver: true });
  await add('patrick', 'Patrick Exec', '+15550000003', 'exec');
  await add('rmA', 'Rita North', '+15550000004', 'rm', { region: r1.id });
  await add('rmB', 'Sam South', '+15550000005', 'rm', { region: r2.id });
  await db.query('UPDATE regions SET rm_user_id=$1 WHERE id=$2', [u.rmA.id, r1.id]);
  await db.query('UPDATE regions SET rm_user_id=$1 WHERE id=$2', [u.rmB.id, r2.id]);
  for (let i = 0; i < 4; i++) {
    await add(`mgr${i + 1}`, `Manager ${i + 1}`, `+1555000010${i}`, 'manager', { store: st[i].id });
    await db.query('UPDATE stores SET manager_user_id=$1 WHERE id=$2', [u[`mgr${i + 1}`].id, st[i].id]);
    await add(`staff${i + 1}`, `Staff ${i + 1}`, `+1555000020${i}`, 'staff', { store: st[i].id });
  }
  const wk = weekStart();
  const tiers = [['top10', 1, null, 0, 4.0], ['bottom10', 4, 'past_due', 20, 9.5], ['middle', 3, null, 7, 7.2], ['most_improved', 2, null, 3, 5.0]];
  for (let i = 0; i < 4; i++) {
    const [tier, rank, red, gap, pd] = tiers[i];
    await db.query(`INSERT INTO tiers(week,store_id,tier,red_metric,red_value,gap,pastdue_pct,streak,rank) VALUES($1,$2,$3,$4,$5,$6,$7,1,$8)`,
      [wk, st[i].id, tier, red, red ? pd : null, gap, pd, rank]);
  }
  await require('../src/org').syncGroups();
  return { stores: st, users: u, regions: [r1, r2], week: wk, prevWeek: addDays(wk, -7) };
}

async function start() {
  await resetDb();
  srv = await server.start({ port: 0, runScheduler: false });
  base = `http://127.0.0.1:${srv.port}`;
  const fx = await fixture();
  return { base, fx };
}

async function stop() {
  require('../src/approvals').cancel();
  if (srv) await srv.stop();
  await new Promise((r) => setTimeout(r, 50));
  await db.close();
}

/** Minimal client: keeps the session cookie, sends Origin for CSRF. */
function client(cookie = '') {
  const c = {
    cookie,
    async req(method, p, body, headers = {}) {
      const h = { Origin: base, ...headers };
      if (c.cookie) h.Cookie = c.cookie;
      let payload;
      if (body !== undefined && !(body instanceof Buffer) && typeof body !== 'string') { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; } else payload = body;
      const r = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
      const set = r.headers.get('set-cookie');
      if (set) c.cookie = set.split(';')[0];
      const ct = r.headers.get('content-type') || '';
      const data = ct.includes('json') ? await r.json() : await r.text();
      return { status: r.status, data, headers: r.headers };
    },
    get: (p, h) => c.req('GET', p, undefined, h),
    post: (p, b, h) => c.req('POST', p, b ?? {}, h),
    put: (p, b) => c.req('PUT', p, b ?? {}),
    del: (p) => c.req('DELETE', p),
  };
  return c;
}

/** Sign in via the real phone + code flow (DEMO mode returns the code). */
async function login(user, ip) {
  const c = client();
  const headers = ip ? { 'X-Forwarded-For': ip } : { 'X-Forwarded-For': '10.0.' + Math.floor(Math.random() * 250) + '.' + Math.floor(Math.random() * 250) };
  const r = await c.post('/api/auth/request', { phone: user.phone }, headers);
  if (r.status !== 200) throw new Error('code request failed ' + r.status + ' ' + JSON.stringify(r.data));
  const v = await c.post('/api/auth/verify', { phone: user.phone, code: r.data.demoCode }, headers);
  if (v.status !== 200) throw new Error('verify failed ' + v.status);
  return c;
}

module.exports = { start, stop, client, login, db, getBase: () => base };
