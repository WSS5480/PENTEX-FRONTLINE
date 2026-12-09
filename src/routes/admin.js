'use strict';
const config = require('../config');
const db = require('../db');
const org = require('../org');
const roster = require('../roster');
const tiers = require('../tiers');
const scheduler = require('../scheduler');
const domo = require('../domo');
const { HttpError, intParam, readBody } = require('../http');
const { normalizePhone } = require('../util');
const strings = require('../i18n').en;

const ADMIN = { roles: ['admin'] };

async function csvBody(ctx) {
  const buf = await readBody(ctx.req, 5 * 1024 * 1024);
  const ct = String(ctx.req.headers['content-type'] || '');
  if (ct.includes('application/json')) {
    try { return String(JSON.parse(buf.toString('utf8')).csv || ''); } catch { throw new HttpError(400, 'bad_json'); }
  }
  return buf.toString('utf8');
}

async function audit(user, action, detail) {
  await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES($1,$2,$3)', [user.id, action, typeof detail === 'string' ? detail : JSON.stringify(detail)]);
}

module.exports = (r) => {
  // ---------- People ----------
  r.get('/api/admin/users', async (ctx) => {
    const q = String(ctx.query.get('q') || '').trim().slice(0, 60);
    const role = ctx.query.get('role') || '';
    const store = ctx.query.get('store') || '';
    const rows = await db.many(
      `SELECT u.id, u.name, u.phone, u.role, u.active, u.is_approver, u.store_id, u.region_id, u.sms_opt_out, u.consent_sms, u.consent_at, u.last_login_at, u.booking_link,
              s.number AS store_number, s.name AS store_name, r.name AS region
         FROM users u LEFT JOIN stores s ON s.id=u.store_id LEFT JOIN regions r ON r.id=COALESCE(u.region_id, s.region_id)
        WHERE ($1='' OR u.name ILIKE '%'||$1||'%' OR u.phone LIKE '%'||$1||'%' OR s.number::text=$1)
          AND ($2='' OR u.role=$2) AND ($3='' OR s.number::text=$3)
        ORDER BY u.active DESC, s.number NULLS FIRST, u.role DESC, u.name LIMIT 500`, [q, role, store]);
    return { users: rows };
  }, ADMIN);

  r.get('/api/admin/users/:id', async (ctx) => {
    const u = await db.one(`SELECT id, name, phone, role, active, is_approver, store_id, region_id, sms_opt_out, consent_sms, consent_at, last_login_at, booking_link FROM users WHERE id=$1`, [intParam(ctx.params.id)]);
    if (!u) throw new HttpError(404, 'not_found');
    return { user: u };
  }, ADMIN);

  async function saveUser(ctx, id) {
    const b = await ctx.body();
    const name = String(b.name || '').trim().slice(0, 120);
    const phone = normalizePhone(b.phone);
    const role = ['staff', 'manager', 'rm', 'exec', 'admin'].includes(b.role) ? b.role : null;
    if (!name || !phone || !role) throw new HttpError(400, 'name_phone_role_required');
    const storeId = b.store_id ? Number(b.store_id) : null;
    const regionId = b.region_id ? Number(b.region_id) : null;
    if ((role === 'staff' || role === 'manager') && !storeId) throw new HttpError(400, 'store_required');
    const booking = String(b.booking_link || '').trim();
    if (booking && !/^https:\/\/\S+$/i.test(booking)) throw new HttpError(400, 'bad_link');
    const prev = id ? await db.one('SELECT region_id FROM users WHERE id=$1', [id]) : null;
    try {
      let u;
      if (id) {
        u = await db.one(
          `UPDATE users SET name=$2, phone=$3, role=$4, store_id=$5, region_id=$6, is_approver=$7, active=$8, booking_link=NULLIF($9,'') WHERE id=$1 RETURNING id`,
          [id, name, phone, role, storeId, regionId, !!b.is_approver, b.active !== false, booking]);
        if (!u) throw new HttpError(404, 'not_found');
        if (b.active === false) { await db.query('DELETE FROM sessions WHERE user_id=$1', [id]); require('../realtime').disconnect(id); }
        // Saving a person unlocks their sign-in (clears wrong-code lockout).
        await db.query('DELETE FROM login_codes WHERE phone=$1', [phone]);
      } else {
        u = await db.one(
          `INSERT INTO users(name,phone,role,store_id,region_id,is_approver,booking_link,consent_sms,consent_text) VALUES($1,$2,$3,$4,$5,$6,NULLIF($7,''),$8,$9) RETURNING id`,
          [name, phone, role, storeId, regionId, !!b.is_approver, booking, b.sms_opt_in ? true : null, b.sms_opt_in ? 'Written opt-in collected (admin entry)' : null]);
      }
      await roster.applyLeadership(u.id, prev ? prev.region_id : null);
      await audit(ctx.user, id ? 'user_update' : 'user_create', { id: u.id });
      await org.syncGroupChats();
      return { id: u.id };
    } catch (e) {
      if (e.code === '23505') throw new HttpError(409, 'phone_in_use');
      throw e;
    }
  }
  r.post('/api/admin/users', (ctx) => saveUser(ctx, null), ADMIN);
  r.put('/api/admin/users/:id', (ctx) => saveUser(ctx, intParam(ctx.params.id)), ADMIN);

  r.post('/api/admin/roster/import', async (ctx) => {
    const out = await roster.importRosterCsv(await csvBody(ctx));
    await audit(ctx.user, 'roster_import', { created: out.created, updated: out.updated, errors: out.errors.length });
    return out;
  }, ADMIN);
  r.post('/api/admin/roster/domo', async (ctx) => {
    if (!domo.configured() || !config.domo.rosterDatasetId) throw new HttpError(400, 'domo_not_configured');
    const out = await roster.pullFromDomo();
    await audit(ctx.user, 'roster_domo', { stores: out.stores });
    return out;
  }, ADMIN);

  // ---------- Stores + regions ----------
  r.get('/api/admin/stores', async () => ({
    stores: await db.many(
      `SELECT s.id, s.number, s.name, s.state, s.active, s.region_id, r.name AS region, s.manager_user_id, m.name AS manager_name,
              (SELECT count(*) FROM users u WHERE u.store_id=s.id AND u.active) AS people
         FROM stores s LEFT JOIN regions r ON r.id=s.region_id LEFT JOIN users m ON m.id=s.manager_user_id ORDER BY s.number`),
    regions: await db.many(`SELECT r.id, r.name, r.rm_user_id, u.name AS rm_name, (SELECT count(*) FROM stores s WHERE s.region_id=r.id AND s.active) AS stores FROM regions r LEFT JOIN users u ON u.id=r.rm_user_id ORDER BY r.name`),
  }), { roles: ['admin', 'exec', 'rm'] });

  r.post('/api/admin/stores', async (ctx) => {
    const b = await ctx.body();
    const id = await roster.ensureStore(b.number, { name: String(b.name || '').trim(), state: String(b.state || ''), regionId: b.region_id ? Number(b.region_id) : null });
    if (!id) throw new HttpError(400, 'bad_store_number');
    await org.syncGroups();
    return { id };
  }, ADMIN);

  r.put('/api/admin/stores/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    const s = await db.one(
      `UPDATE stores SET name=COALESCE(NULLIF($2,''),name), state=COALESCE(NULLIF($3,''),state), region_id=$4, active=$5 WHERE id=$1 RETURNING id`,
      [id, String(b.name || '').trim(), String(b.state || '').toUpperCase().slice(0, 2), b.region_id ? Number(b.region_id) : null, b.active !== false]);
    if (!s) throw new HttpError(404, 'not_found');
    await org.syncGroups();
    return { ok: true };
  }, ADMIN);

  // A region's RM must be an active user with the RM role (private bottom-10 alerts go to this person).
  async function checkRm(id) {
    if (!id) return null;
    const u = await db.one(`SELECT id FROM users WHERE id=$1 AND active AND role='rm'`, [Number(id)]);
    if (!u) throw new HttpError(400, 'bad_rm');
    return u.id;
  }
  r.post('/api/admin/regions', async (ctx) => {
    const b = await ctx.body();
    await checkRm(b.rm_user_id);
    const id = await roster.ensureRegion(b.name);
    if (!id) throw new HttpError(400, 'name_required');
    if (b.rm_user_id) await db.query('UPDATE regions SET rm_user_id=$2 WHERE id=$1', [id, Number(b.rm_user_id)]);
    await org.syncGroups();
    return { id };
  }, ADMIN);
  r.put('/api/admin/regions/:id', async (ctx) => {
    const id = intParam(ctx.params.id);
    const b = await ctx.body();
    const rmId = await checkRm(b.rm_user_id);
    await db.query('UPDATE regions SET name=COALESCE(NULLIF($2,\'\'),name), rm_user_id=$3 WHERE id=$1', [id, String(b.name || '').trim(), rmId]);
    await org.syncGroups();
    return { ok: true };
  }, ADMIN);

  r.get('/api/groups', async () => ({ groups: await db.many('SELECT key, name, kind, store_id, region_id FROM groups ORDER BY kind, name') }), { roles: ['manager', 'rm', 'exec', 'admin'] });

  // ---------- Tiers ----------
  r.post('/api/admin/tiers/import', async (ctx) => {
    const out = await tiers.importTierCsv(await csvBody(ctx), 'csv');
    await audit(ctx.user, 'tiers_import', { imported: out.imported, weeks: out.weeks });
    return out;
  }, ADMIN);
  r.post('/api/admin/tiers/url', async (ctx) => {
    const b = await ctx.body();
    const url = String(b.url || '').trim();
    if (b.save) await db.setSetting('tier_csv_url', url);
    if (!url) return { saved: true };
    try { return await tiers.importFromUrl(url); } catch (e) { throw new HttpError(400, 'import_failed', { detail: e.message }); }
  }, ADMIN);
  r.post('/api/admin/tiers/domo', async () => {
    if (!domo.configured() || !config.domo.tierDatasetId) throw new HttpError(400, 'domo_not_configured');
    try { return await tiers.importFromDomo(); } catch (e) { throw new HttpError(400, 'import_failed', { detail: e.message }); }
  }, ADMIN);

  // ---------- Automations ----------
  r.get('/api/admin/automations', async () => {
    const rows = await db.many('SELECT * FROM automations ORDER BY key');
    const runs = await db.many('SELECT * FROM job_runs ORDER BY started_at DESC LIMIT 40');
    const meta = Object.fromEntries(Object.entries(strings.auto).map(([k, v]) => [k, { name: v.name, when: v.when, desc: v.desc }]));
    const order = Object.keys(strings.auto);
    rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    return {
      automations: rows.map((a) => ({ ...a, ...meta[a.key], job: (scheduler.JOBS.find((j) => j.keys.includes(a.key)) || {}).job })),
      runs, merge_fields: ['first_name', 'store', 'red_metric', 'gap', 'pastdue_pct', 'streak', 'playbook_link', 'clip_link', 'booking_link', 'link'],
      pilot_region_id: await db.getSetting('pilot_region_id', ''),
    };
  }, ADMIN);
  r.put('/api/admin/automations/:key', async (ctx) => {
    const b = await ctx.body();
    const a = await db.one(
      `UPDATE automations SET enabled=COALESCE($2,enabled), mode=COALESCE($3,mode), title_template=COALESCE($4,title_template),
         template=COALESCE($5,template), sms_template=COALESCE($6,sms_template), deliver_sms=COALESCE($7,deliver_sms), updated_by=$8, updated_at=now()
       WHERE key=$1 RETURNING *`,
      [ctx.params.key, typeof b.enabled === 'boolean' ? b.enabled : null, ['auto', 'approval'].includes(b.mode) ? b.mode : null,
        b.title_template != null ? String(b.title_template).slice(0, 200) : null, b.template != null ? String(b.template).slice(0, 5000) : null,
        b.sms_template != null ? String(b.sms_template).slice(0, 320) : null, typeof b.deliver_sms === 'boolean' ? b.deliver_sms : null, ctx.user.id]);
    if (!a) throw new HttpError(404, 'not_found');
    await audit(ctx.user, 'automation_update', { key: a.key });
    return { automation: a };
  }, ADMIN);
  r.post('/api/admin/automations/:key/reset', async (ctx) => {
    const d = strings.auto[ctx.params.key];
    if (!d) throw new HttpError(404, 'not_found');
    await db.query('UPDATE automations SET title_template=$2, template=$3, sms_template=$4, updated_at=now() WHERE key=$1', [ctx.params.key, d.title, d.body, d.sms]);
    return { ok: true };
  }, ADMIN);
  r.post('/api/admin/jobs/:job/run', async (ctx) => {
    const b = await ctx.body();
    try {
      const out = await scheduler.runNow(ctx.params.job, { force: !!b.force });
      await audit(ctx.user, 'job_run', { job: ctx.params.job, force: !!b.force });
      return out;
    } catch (e) { if (e.message === 'unknown job') throw new HttpError(404, 'not_found'); throw e; }
  }, ADMIN);

  // ---------- Settings ----------
  r.get('/api/admin/settings', async () => ({
    consent_text: await db.getSetting('consent_text', ''),
    tier_csv_url: await db.getSetting('tier_csv_url', ''),
    pilot_region_id: await db.getSetting('pilot_region_id', ''),
    legal_contact: await db.getSetting('legal_contact', ''),
    status: {
      demo: config.demo, public_url: config.publicUrl || '(not set)', twilio: config.twilioConfigured, sms_ready: config.smsReady, domo: domo.configured(),
      domo_roster: !!config.domo.rosterDatasetId, domo_tiers: !!config.domo.tierDatasetId,
      vapid_env: !!(config.vapid.publicKey && config.vapid.privateKey), api_key: !!config.apiKey, export_key: !!config.exportKey,
      session_secret_env: !!config.sessionSecret, media_dir: config.mediaDir,
    },
  }), ADMIN);
  r.put('/api/admin/settings', async (ctx) => {
    const b = await ctx.body();
    if (b.consent_text != null) {
      const t = String(b.consent_text).trim();
      if (t.length < 20) throw new HttpError(400, 'consent_too_short');
      await db.setSetting('consent_text', t.slice(0, 4000));
    }
    if (b.tier_csv_url != null) {
      const u = String(b.tier_csv_url).trim();
      if (u && !/^https:\/\//i.test(u)) throw new HttpError(400, 'bad_link');
      await db.setSetting('tier_csv_url', u);
    }
    if (b.legal_contact != null) await db.setSetting('legal_contact', String(b.legal_contact).trim().slice(0, 1000));
    if (b.pilot_region_id != null) await db.setSetting('pilot_region_id', b.pilot_region_id ? String(Number(b.pilot_region_id)) : '');
    await audit(ctx.user, 'settings_update', Object.keys(b));
    return { ok: true };
  }, ADMIN);

  // ---------- Dev outbox + audit ----------
  r.get('/api/admin/outbox', async () => ({
    demo: config.demo,
    messages: await db.many(`SELECT o.id, o.to_phone, o.body, o.status, o.error, o.created_at, u.name FROM sms_outbox o LEFT JOIN users u ON u.id=o.user_id ORDER BY o.id DESC LIMIT 200`),
  }), ADMIN);
  r.get('/api/admin/audit', async () => ({
    entries: await db.many(`SELECT a.id, a.action, a.detail, a.created_at, u.name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200`),
  }), ADMIN);
};
