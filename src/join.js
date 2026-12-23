'use strict';
// Public text-alert sign-up: /join (no login). Name, mobile, store, role + consent → 4-digit code texted to the phone →
// enter the code → confirmed. Confirmed sign-ups are read by Pentex Huddle (Domo) from GET /api/domo/optins and saved
// on the person in its Team tab (phone, opt-in date, "signed up by text link"). A sign-up also turns texts on for an
// existing Frontline user with that phone; it never clears a STOP (the carrier keeps blocking until they text START).
const crypto = require('crypto');
const db = require('./db');
const sms = require('./sms');
const { readForm, send, HttpError } = require('./http');
const { normalizePhone, escHtml, sha256, randomId } = require('./util');
const J = require('./i18n').en.join;

const ROLES = ['Store Manager', 'Regional Manager', 'Store staff', 'Executive'];
const CODE_TTL_MS = 15 * 60000;
const MAX_ATTEMPTS = 5;
const hits = new Map();                                   // ip → [timestamps] (sign-ups per IP per hour)
function limited(ip, max = 8) { const now = Date.now(); const a = (hits.get(ip) || []).filter((t) => now - t < 3600000); a.push(now); hits.set(ip, a); if (hits.size > 5000) hits.clear(); return a.length > max; }

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title><link rel="stylesheet" href="/styles.css"></head>
<body class="legal"><main class="legal-page join">${body}
<p class="muted small"><a href="/sms-terms">${escHtml(J.terms)}</a> · <a href="/privacy">${escHtml(J.privacy)}</a></p></main></body></html>`;
}
const field = (label, html) => `<p><label><b>${escHtml(label)}</b><br>${html}</label></p>`;
const inp = 'style="width:100%;max-width:420px;padding:10px;font-size:17px;border:1px solid #bbb;border-radius:8px"';

async function storeFrom(v) {
  const t = String(v || '').trim(); if (!t) return null;
  const m = t.match(/^#?\s*(\d{1,6})\b/);
  if (m) { const r = await db.one('SELECT number FROM stores WHERE number=$1 AND active', [Number(m[1])]); return r ? r.number : null; }
  const rows = await db.many('SELECT number FROM stores WHERE active AND lower(name)=lower($1)', [t.replace(/\s+/g, ' ')]);
  return rows.length === 1 ? rows[0].number : null;
}
async function formPage(q = {}, err = '') {
  const stores = await db.many('SELECT number, name FROM stores WHERE active ORDER BY number').catch(() => []);
  const s = String(q.s || q.store || '');
  return page(J.title, `<h1>${escHtml(J.title)}</h1><p>${escHtml(J.intro)}</p>
${err ? `<p style="color:#b42318;font-weight:700">${escHtml(err)}</p>` : ''}
<form method="post" action="/join" autocomplete="on">
<input type="hidden" name="step" value="send"><input type="hidden" name="ref" value="${escHtml(String(q.r || q.ref || '').slice(0, 60))}">
${field(J.name, `<input name="name" required maxlength="80" autocomplete="name" value="${escHtml(q.name || '')}" ${inp}>`)}
${field(J.phone, `<input name="phone" required type="tel" inputmode="tel" autocomplete="tel" placeholder="(555) 555-5555" value="${escHtml(q.phone || '')}" ${inp}>`)}
${field(J.store, `<input name="store" list="storelist" maxlength="40" autocomplete="off" placeholder="${escHtml(J.store_type)}" value="${escHtml(s ? (stores.find((x) => String(x.number) === s) ? `#${s} ${stores.find((x) => String(x.number) === s).name}` : s) : '')}" ${inp}>
<datalist id="storelist">${stores.map((x) => `<option value="#${x.number} ${escHtml(x.name || '')}">`).join('')}</datalist>`)}
${field(J.role, `<select name="role" ${inp}>${ROLES.map((r) => `<option ${String(q.role || 'Store staff') === r ? 'selected' : ''}>${r}</option>`).join('')}</select>`)}
<p><label style="display:flex;gap:10px;align-items:flex-start;max-width:560px"><input type="checkbox" name="consent" value="1" required style="width:22px;height:22px;margin-top:2px"> <span>${escHtml(J.consent)}</span></label></p>
<p><button type="submit" style="padding:12px 22px;font-size:17px;font-weight:700;border:0;border-radius:10px;background:#0f2340;color:#fff">${escHtml(J.send_code)}</button></p>
</form>`);
}
function codePage(row, err = '') {
  return page(J.title, `<h1>${escHtml(J.code_title)}</h1><p>${escHtml(J.code_intro.replace('{last4}', row.phone.slice(-4)))}</p>
${err ? `<p style="color:#b42318;font-weight:700">${escHtml(err)}</p>` : ''}
<form method="post" action="/join"><input type="hidden" name="step" value="confirm"><input type="hidden" name="id" value="${row.id}"><input type="hidden" name="t" value="${escHtml(row.token)}">
${field(J.code, `<input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="4" pattern="[0-9]{4}" style="width:140px;padding:10px;font-size:26px;letter-spacing:6px;text-align:center;border:1px solid #bbb;border-radius:8px">`)}
<p><button type="submit" style="padding:12px 22px;font-size:17px;font-weight:700;border:0;border-radius:10px;background:#0f2340;color:#fff">${escHtml(J.confirm)}</button></p></form>
<p class="small"><a href="/join">${escHtml(J.start_over)}</a></p>`);
}

async function handle(req, res, url, headers) {
  const html = (status, body) => send(res, status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  if (req.method === 'GET' || req.method === 'HEAD') return html(200, await formPage(Object.fromEntries(url.searchParams)));
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const origin = req.headers.origin; const host = req.headers.host;
  if (origin && host && new URL(origin).host !== host) throw new HttpError(403, 'bad_origin');
  const f = await readForm(req, 16 * 1024);
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

  if (f.step === 'confirm') {
    const row = await db.one('SELECT * FROM sms_signups WHERE id=$1', [Number(f.id) || 0]);
    if (!row || !f.t || row.token.length !== String(f.t).length || !crypto.timingSafeEqual(Buffer.from(row.token), Buffer.from(String(f.t)))) return html(400, await formPage({}, J.err_expired));
    if (row.status === 'confirmed') return html(200, page(J.title, `<h1>${escHtml(J.done_title)}</h1><p>${escHtml(J.done)}</p>`));
    if (row.status !== 'pending' || new Date(row.expires_at) < new Date() || row.attempts >= MAX_ATTEMPTS) return html(400, await formPage({ name:row.name, phone:row.phone.slice(-10), s:row.store || '', role:row.role }, J.err_expired));
    if (sha256(String(row.id) + ':' + String(f.code || '').trim()) !== row.code_hash) {
      await db.query('UPDATE sms_signups SET attempts=attempts+1 WHERE id=$1', [row.id]);
      return html(400, codePage(row, J.err_code));
    }
    await db.query(`UPDATE sms_signups SET status='confirmed', confirmed_at=now() WHERE id=$1`, [row.id]);
    await db.query(`UPDATE sms_signups SET status='expired' WHERE phone=$1 AND status='pending' AND id<>$2`, [row.phone, row.id]);
    await db.query('UPDATE users SET consent_sms=true, consent_at=COALESCE(consent_at, now()) WHERE phone=$1', [row.phone]);
    await sms.sendSms({ to: row.phone, body: J.welcome_sms, transactional: true });
    return html(200, page(J.title, `<h1>${escHtml(J.done_title)}</h1><p>${escHtml(J.done)}</p>`));
  }

  // step 1: details + consent → text a code
  const name = String(f.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const phone = normalizePhone(f.phone);
  const back = { name, phone: f.phone, s: f.store, role: f.role, r: f.ref };
  if (name.length < 2) return html(400, await formPage(back, J.err_name));
  if (!phone || !/^\+1\d{10}$/.test(phone)) return html(400, await formPage(back, J.err_phone));
  if (f.consent !== '1') return html(400, await formPage(back, J.err_consent));
  if (limited(ip)) return html(429, await formPage(back, J.err_busy));
  const recent = await db.one(`SELECT count(*)::int AS n FROM sms_signups WHERE phone=$1 AND created_at > now() - interval '1 hour'`, [phone]);
  if (recent.n >= 3) return html(429, await formPage(back, J.err_busy));
  // Dec 23 2026 (#359 couldn't find itself in the long picker on a phone): stores type the number or city; "#359 AUBURN", "359" or "auburn" all work.
  const store = await storeFrom(f.store);
  const role = ROLES.includes(f.role) ? f.role : 'Store staff';
  // Dec 18 2026: 22 sign-ups came in with no store and couldn't be matched to the store roster. Store people must pick one.
  if (!store && role !== 'Regional Manager' && role !== 'Executive') return html(400, await formPage(back, J.err_store));
  const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  const row = await db.one(`INSERT INTO sms_signups(name, phone, store, role, ref, consent_text, ip, user_agent, token, code_hash, expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'x', now() + ($10 || ' milliseconds')::interval) RETURNING *`,
    [name, phone, store, role, String(f.ref || '').slice(0, 60), J.consent, ip.slice(0, 60), String(req.headers['user-agent'] || '').slice(0, 200), randomId(18), String(CODE_TTL_MS)]);
  row.code_hash = sha256(String(row.id) + ':' + code);
  await db.query('UPDATE sms_signups SET code_hash=$1 WHERE id=$2', [row.code_hash, row.id]);
  await sms.sendSms({ to: phone, body: J.code_sms.replace('{code}', code), transactional: true, logBody: J.code_sms.replace('{code}', '****') });
  return html(200, codePage(row));
}

module.exports = { handle };
