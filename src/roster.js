'use strict';
// Roster: CSV import of people, Domo store/district mapping pull, manual edits.
const db = require('./db');
const org = require('./org');
const domo = require('./domo');
const config = require('./config');
const { csvObjects, pick, normalizePhone } = require('./util');

const ROLE_ALIASES = {
  staff: 'staff', employee: 'staff', associate: 'staff', sales: 'staff', driver: 'staff',
  manager: 'manager', store_manager: 'manager', sm: 'manager',
  rm: 'rm', regional_manager: 'rm', regional: 'rm', district_manager: 'rm', dm: 'rm',
  exec: 'exec', executive: 'exec', admin: 'admin',
};
const normRole = (v) => ROLE_ALIASES[String(v || '').trim().toLowerCase().replace(/[^a-z]+/g, '_')] || null;
const yes = (v) => /^(y|yes|true|1|x)$/i.test(String(v || '').trim());

async function ensureRegion(name) {
  name = String(name || '').trim();
  if (!name) return null;
  const r = await db.one(`INSERT INTO regions(name) VALUES($1) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [name]);
  return r.id;
}
async function ensureStore(number, { name, state, regionId } = {}) {
  const n = Number(String(number).replace(/\D/g, ''));
  if (!Number.isInteger(n) || n <= 0) return null;
  const r = await db.one(
    `INSERT INTO stores(number,name,state,region_id) VALUES($1,$2,$3,$4)
     ON CONFLICT (number) DO UPDATE SET
       name = CASE WHEN $5 THEN EXCLUDED.name ELSE stores.name END,
       state = CASE WHEN $6 THEN EXCLUDED.state ELSE stores.state END,
       region_id = COALESCE(EXCLUDED.region_id, stores.region_id),
       active = true
     RETURNING id`,
    [n, name || `Store ${n}`, (state || '').toUpperCase().slice(0, 2), regionId || null, !!name, !!state]);
  return r.id;
}

/**
 * Keep stores.manager_user_id / regions.rm_user_id in step with a user's role, store, region and active flag.
 * Private bottom-10 alerts, call lists and RM visits are addressed through these pointers, so a stale one
 * (manager demoted to staff, moved store, RM moved region, deactivated) would leak private alerts.
 * prevRegionId = the user's region before this change (RMs can cover several regions via Admin > Stores;
 * only the region they moved away from is released).
 */
async function applyLeadership(userId, prevRegionId = null) {
  const u = await db.one('SELECT id, role, store_id, region_id, active FROM users WHERE id=$1', [userId]);
  if (!u) return;
  const isMgr = u.active && u.role === 'manager' && u.store_id;
  await db.query('UPDATE stores SET manager_user_id=NULL WHERE manager_user_id=$1 AND ($2::int IS NULL OR id<>$2)', [u.id, isMgr ? u.store_id : null]);
  if (isMgr) await db.query('UPDATE stores SET manager_user_id=$1 WHERE id=$2', [u.id, u.store_id]);
  const isRm = u.active && u.role === 'rm';
  if (!isRm) await db.query('UPDATE regions SET rm_user_id=NULL WHERE rm_user_id=$1', [u.id]);
  else {
    if (prevRegionId && Number(prevRegionId) !== Number(u.region_id)) await db.query('UPDATE regions SET rm_user_id=NULL WHERE id=$1 AND rm_user_id=$2', [prevRegionId, u.id]);
    if (u.region_id) await db.query('UPDATE regions SET rm_user_id=$1 WHERE id=$2', [u.id, u.region_id]);
  }
}

/**
 * CSV columns: name, phone, store, role, region (+ optional store_name, state, sms_opt_in, booking_link, approver).
 * Upserts by phone. Returns {created, updated, errors:[{line,error}]}.
 */
async function importRosterCsv(text) {
  const rows = csvObjects(text);
  const out = { created: 0, updated: 0, errors: [] };
  if (!rows.length) { out.errors.push({ line: 1, error: 'empty file' }); return out; }
  for (const r of rows) {
    const name = pick(r, ['name', 'full_name', 'employee', 'employee_name']);
    const phone = normalizePhone(pick(r, ['phone', 'mobile', 'cell', 'phone_number', 'mobile_number']));
    const role = normRole(pick(r, ['role', 'position', 'title'])) || 'staff';
    if (!name) { out.errors.push({ line: r._line, error: 'missing name' }); continue; }
    if (!phone) { out.errors.push({ line: r._line, error: `bad phone "${pick(r, ['phone', 'mobile'])}"` }); continue; }
    const regionId = await ensureRegion(pick(r, ['region', 'district', 'region_name']));
    const storeRaw = pick(r, ['store', 'store_number', 'store_no', 'store_num']);
    let storeId = null;
    if (storeRaw) {
      storeId = await ensureStore(storeRaw, { name: pick(r, ['store_name']), state: pick(r, ['state']), regionId });
      if (!storeId) { out.errors.push({ line: r._line, error: `bad store "${storeRaw}"` }); continue; }
    }
    if ((role === 'staff' || role === 'manager') && !storeId) { out.errors.push({ line: r._line, error: 'store required for staff/manager' }); continue; }
    const smsOptIn = pick(r, ['sms_opt_in', 'sms_consent', 'text_opt_in', 'opt_in']);
    const consentSms = smsOptIn === '' ? null : yes(smsOptIn);
    const existing = await db.one('SELECT id, region_id FROM users WHERE phone=$1', [phone]);
    let userId;
    if (existing) {
      await db.query(
        `UPDATE users SET name=$2, role=$3, store_id=$4, region_id=COALESCE($5, region_id), active=true,
           consent_sms = COALESCE($6, consent_sms),
           consent_text = CASE WHEN $6 IS TRUE AND consent_text IS NULL THEN 'Written opt-in collected by RM (roster import)' ELSE consent_text END,
           booking_link = COALESCE(NULLIF($7,''), booking_link)
         WHERE id=$1`,
        [existing.id, name, role, storeId, regionId, consentSms, pick(r, ['booking_link'])]);
      userId = existing.id; out.updated++;
    } else {
      const u = await db.one(
        `INSERT INTO users(name,phone,role,store_id,region_id,consent_sms,consent_text,booking_link,is_approver)
         VALUES($1,$2,$3,$4,$5,$6,$7,NULLIF($8,''),$9) RETURNING id`,
        [name, phone, role, storeId, regionId, consentSms,
          consentSms ? 'Written opt-in collected by RM (roster import)' : null,
          pick(r, ['booking_link']), yes(pick(r, ['approver']))]);
      userId = u.id; out.created++;
    }
    await applyLeadership(userId, existing ? existing.region_id : null);
  }
  await org.syncGroups();
  return out;
}

/**
 * Domo "District to Store Mapping Vs 3": upserts stores + regions (districts).
 * Header names are matched loosely (store/store number, store name, state, district/region).
 */
async function importStoreMappingCsv(text) {
  const rows = csvObjects(text);
  const out = { stores: 0, errors: [] };
  for (const r of rows) {
    const num = pick(r, ['store', 'store_number', 'store_no', 'store_num', 'store_id', 'location_number']);
    if (!num) { out.errors.push({ line: r._line, error: 'missing store number' }); continue; }
    const regionId = await ensureRegion(pick(r, ['region', 'district', 'district_name', 'region_name']));
    const id = await ensureStore(num, { name: pick(r, ['store_name', 'location', 'location_name', 'city']), state: pick(r, ['state', 'st']), regionId });
    if (id) out.stores++; else out.errors.push({ line: r._line, error: `bad store "${num}"` });
  }
  await org.syncGroups();
  return out;
}

async function pullFromDomo() {
  const text = await domo.datasetCsv(config.domo.rosterDatasetId);
  return importStoreMappingCsv(text);
}

module.exports = { importRosterCsv, importStoreMappingCsv, pullFromDomo, ensureRegion, ensureStore, normRole, applyLeadership };
