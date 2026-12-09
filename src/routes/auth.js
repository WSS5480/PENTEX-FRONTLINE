'use strict';
const config = require('../config');
const db = require('../db');
const auth = require('../auth');
const push = require('../push');
const { HttpError } = require('../http');
const { maskPhone } = require('../util');

function publicUser(u) {
  return {
    id: u.id, name: u.name, role: u.role, store_id: u.store_id, region_id: u.region_id,
    is_approver: !!u.is_approver || u.role === 'admin', phone: maskPhone(u.phone),
    consent_at: u.consent_at, consent_sms: u.consent_sms, consent_push: u.consent_push, sms_opt_out: u.sms_opt_out,
    booking_link: u.booking_link, lang: u.lang,
  };
}

module.exports = (r) => {
  // Public boot config for the SPA.
  r.get('/api/config', async (ctx) => {
    const out = { demo: config.demo, smsReady: config.smsReady, vapidPublicKey: push.getPublicKey(), pastDueTarget: config.pastDueTarget };
    if (config.demo && (await db.getSetting('demo_seeded')) === 'true') {
      out.demoUsers = await db.many(
        `SELECT DISTINCT ON (label) * FROM (
           SELECT u.id, u.name, u.role, s.number AS store_number,
             CASE WHEN u.role='admin' THEN 'admin'
                  WHEN u.role='exec' AND u.is_approver THEN 'exec_tom'
                  WHEN u.role='exec' THEN 'exec'
                  WHEN u.role='rm' THEN 'rm'
                  WHEN u.role='manager' AND t.tier='bottom10' THEN 'manager_b10'
                  WHEN u.role='manager' THEN 'manager'
                  ELSE 'staff' END AS label
           FROM users u LEFT JOIN stores s ON s.id=u.store_id
           LEFT JOIN tiers t ON t.store_id=s.id AND t.week=(SELECT max(week) FROM tiers)
           WHERE u.active ORDER BY u.id) x
         ORDER BY label, id`);
    }
    return out;
  }, { auth: false });

  r.post('/api/auth/request', async (ctx) => {
    const { phone } = await ctx.body();
    return auth.requestCode(phone, ctx.ip);
  }, { auth: false });

  r.post('/api/auth/verify', async (ctx) => {
    const { phone, code } = await ctx.body();
    const s = await auth.verifyCode(phone, code, ctx.req.headers['user-agent']);
    ctx.res.setHeader('Set-Cookie', auth.sessionCookie(s.cookieValue, ctx.req, config.sessionDays * 86400));
    return { ok: true };
  }, { auth: false });

  // DEMO only, and only on a database loaded by `npm run seed:demo`.
  r.post('/api/auth/demo', async (ctx) => {
    if (!config.demo || (await db.getSetting('demo_seeded')) !== 'true') throw new HttpError(404, 'not_found');
    const { user_id } = await ctx.body();
    const u = await db.one('SELECT id FROM users WHERE id=$1 AND active', [Number(user_id)]);
    if (!u) throw new HttpError(404, 'not_found');
    const s = await auth.createSession(u.id, ctx.req.headers['user-agent']);
    ctx.res.setHeader('Set-Cookie', auth.sessionCookie(s.cookieValue, ctx.req, config.sessionDays * 86400));
    return { ok: true };
  }, { auth: false });

  r.post('/api/auth/logout', async (ctx) => {
    await auth.destroySession(ctx.req);
    ctx.res.setHeader('Set-Cookie', auth.sessionCookie('', ctx.req, 0));
    return { ok: true };
  }, { auth: false });

  r.get('/api/me', async (ctx) => {
    const u = ctx.user;
    const store = u.store_id ? await db.one('SELECT id, number, name, state, region_id FROM stores WHERE id=$1', [u.store_id]) : null;
    const region = u.region_id || (store && store.region_id)
      ? await db.one('SELECT r.id, r.name, rm.name AS rm_name, rm.booking_link AS rm_booking FROM regions r LEFT JOIN users rm ON rm.id=r.rm_user_id WHERE r.id=$1', [u.region_id || store.region_id]) : null;
    const consentText = await db.getSetting('consent_text', '');
    return { user: publicUser(u), store, region, consentText, demo: config.demo };
  });

  // First-login consent: stores wording, timestamp and IP.
  r.post('/api/me/consent', async (ctx) => {
    const b = await ctx.body();
    const text = await db.getSetting('consent_text', '');
    await db.query(
      `UPDATE users SET consent_at=now(), consent_ip=$2, consent_text=$3, consent_sms=$4, consent_push=$5,
         sms_opt_out = CASE WHEN $4 THEN false ELSE sms_opt_out END WHERE id=$1`,
      [ctx.user.id, ctx.ip, text, !!b.sms, !!b.push]);
    await db.query('INSERT INTO audit_log(user_id, action, detail) VALUES($1,$2,$3)', [ctx.user.id, 'consent', JSON.stringify({ sms: !!b.sms, push: !!b.push, ip: ctx.ip })]);
    return { ok: true };
  });

  r.put('/api/me', async (ctx) => {
    const b = await ctx.body();
    if (b.booking_link !== undefined) {
      if (!['rm', 'exec', 'admin'].includes(ctx.user.role)) throw new HttpError(403, 'forbidden');
      const link = String(b.booking_link || '').trim();
      if (link && !/^https:\/\/\S+$/i.test(link)) throw new HttpError(400, 'bad_link');
      await db.query('UPDATE users SET booking_link=$2 WHERE id=$1', [ctx.user.id, link || null]);
    }
    if (b.sms !== undefined) {
      await db.query('UPDATE users SET consent_sms=$2, sms_opt_out=$3 WHERE id=$1', [ctx.user.id, !!b.sms, !b.sms]);
    }
    return { ok: true };
  });
};

module.exports.publicUser = publicUser;
