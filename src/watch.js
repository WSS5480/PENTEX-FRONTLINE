'use strict';
// Watch links: the small public page every text links to. No login — the link itself is the pass.
// Token = base64url(JSON {k:'w', i:itemId, p:personId, n:firstName, exp:ms}) + '.' + HMAC(key', part1)
// where key' = HMAC(DOMO_LINK_KEY, 'watch-link-v1'), so a watch link can never be used as a Huddle API token (and vice versa).
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const media = require('./media');
const { HttpError, send } = require('./http');

const MAX_DAYS = 45;
const wkey = () => crypto.createHmac('sha256', config.domoLinkKey).update('watch-link-v1').digest();
const mac = (b) => crypto.createHmac('sha256', wkey()).update(b).digest('base64url');
function safeEqual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); }

function sign(p) { const b = Buffer.from(JSON.stringify({ k: 'w', ...p })).toString('base64url'); return `${b}.${mac(b)}`; }
function verify(tok) {
  if (!config.domoLinkKey) throw new HttpError(503, 'not_configured');
  const [b, s] = String(tok || '').split('.');
  if (!b || !s || !safeEqual(s, mac(b))) throw new HttpError(404, 'link_not_found');
  let p; try { p = JSON.parse(Buffer.from(b, 'base64url').toString('utf8')); } catch { throw new HttpError(404, 'link_not_found'); }
  if (p.k !== 'w' || !Number.isInteger(p.i) || !p.p || typeof p.p !== 'string' || p.p.length > 80) throw new HttpError(404, 'link_not_found');
  if (!Number.isFinite(p.exp) || p.exp < Date.now()) throw new HttpError(410, 'link_expired');
  if (p.exp > Date.now() + MAX_DAYS * 864e5 + 6e4) throw new HttpError(404, 'link_not_found');
  return p;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const HEAD = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };

function page(title, inner) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Buddy's Huddle</title><style>
body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f3f5f9;color:#14213d}
header{background:#0f2142;color:#fff;padding:14px 18px;display:flex;align-items:center;gap:10px;font-weight:700}
header i{width:30px;height:30px;border-radius:8px;background:#f2b21c;display:inline-block}
main{max-width:720px;margin:0 auto;padding:16px}.card{background:#fff;border-radius:14px;padding:16px;box-shadow:0 2px 10px rgba(0,0,0,.06)}
h1{font-size:22px;margin:4px 0 10px}video{width:100%;border-radius:10px;background:#000;max-height:70vh}.body{white-space:pre-wrap;line-height:1.5;font-size:16px}
button{font-size:17px;font-weight:700;padding:12px 18px;border-radius:10px;border:0;background:#f2b21c;color:#0f2142;width:100%;margin-top:14px}
.ok{color:#127a4a;font-weight:700;margin-top:12px}.muted{color:#5b6475;font-size:13px;margin-top:14px}</style></head>
<body><header><i></i>Buddy's Huddle</header><main>${inner}</main></body></html>`;
}

/** A link is a short code (/w/AbC123xyz0) or, for older links, a signed token. Returns {i, p, n}. */
async function resolve(tok) {
  const t = String(tok || '');
  if (/^[A-Za-z0-9]{10}$/.test(t)) {
    const l = await db.one('SELECT item_id, person, name, expires_at FROM watch_links WHERE code=$1', [t]);
    if (!l) throw new HttpError(404, 'link_not_found');
    if (new Date(l.expires_at) < new Date()) throw new HttpError(410, 'link_expired');
    return { i: l.item_id, p: l.person, n: l.name };
  }
  return verify(t);
}

/** Monday huddle links (huddle:monday:<date>, huddle:monday-text:<date>, test variants) carry the week's goals form. */
const goalsWeek = (ref) => { const m = /^huddle:monday(?:-text|-test)?:(\d{4}-\d{2}-\d{2})/.exec(String(ref || '')); return m ? m[1] : null; };
const GOALS_MAX = 5, GOAL_LEN = 300;
const prevMonday = (w) => { const d = new Date(w + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); };
const RESULT = [['hit', '✅ Hit'], ['partial', '🟡 Partly'], ['missed', '❌ Missed']];
function lastWeekHTML(prev) {
  if (!prev || !(prev.goals || []).length) return '';
  const r = prev.results || [];
  return `<div style="margin:6px 0 14px;padding:10px;border-radius:10px;background:#f6f8fc"><b>Last week's goals — how did you do?</b>
    ${prev.goals.map((g, i) => `<div style="margin-top:8px"><div>${i + 1}. ${esc(g.text)}</div><div class="res" data-i="${i}" style="display:flex;gap:6px;margin-top:4px">${RESULT.map(([k, l]) => `<label style="flex:1;text-align:center;padding:8px 4px;border:1px solid #cfd6e3;border-radius:8px;font-size:14px;background:${(r[i] || {}).status === k ? '#fff4d6' : '#fff'}"><input type="radio" name="res${i}" value="${k}" ${(r[i] || {}).status === k ? 'checked' : ''} style="display:none">${l}</label>`).join('')}</div></div>`).join('')}</div>`;
}
function goalsForm(tok, week, saved, prev) {
  const g = (saved && saved.goals) || [];
  const rows = [0, 1, 2].map(i => `<input class="goal" maxlength="${GOAL_LEN}" placeholder="Goal ${i + 1}${i === 0 ? ' — e.g. 25 deliveries this week' : i === 1 ? ' — e.g. get 15+ past due under 8%' : ''}" value="${esc((g[i] || {}).text || '')}" style="width:100%;box-sizing:border-box;font-size:16px;padding:11px;border:1px solid #cfd6e3;border-radius:10px;margin-top:8px">`).join('');
  return `<div class="card" style="margin-top:14px" id="goals" data-week="${esc(week)}"><h1 style="font-size:19px">🎯 Weekly goals</h1>
    ${lastWeekHTML(prev)}<b>This week's goals</b>
    <div class="muted" style="margin-top:2px">After the huddle, write your store's goals for the week. Due by <b>11 AM today</b> — your RM, Tom and Steve see them.</div>
    ${rows}<button id="goalsave">${g.length ? 'Update goals' : 'Save goals'}</button>
    <div id="goalok" class="ok" ${saved ? '' : 'hidden'}>✓ ${saved ? 'Saved ' + esc(new Date(saved.updated_at).toLocaleString('en-US', { weekday:'short', hour:'numeric', minute:'2-digit', timeZone:'America/Chicago' })) + ' CT' : 'Saved'}</div></div>`;
}
async function renderPage(res, tok) {
  let p, item;
  try { p = await resolve(tok); item = await db.one('SELECT * FROM watch_items WHERE id=$1', [p.i]); if (!item) throw new HttpError(404, 'link_not_found'); }
  catch (e) {
    const msg = e.status === 410 ? 'This link has expired. Ask your manager for the latest video.' : 'This link is not valid.';
    return send(res, e.status === 410 ? 410 : 404, page('Link', `<div class="card"><h1>${msg}</h1></div>`), HEAD);
  }
  const ev = await db.one('SELECT acked_at FROM watch_events WHERE item_id=$1 AND person=$2', [item.id, p.p]);
  const week = goalsWeek(item.ref); const saved = week ? await db.one('SELECT goals, updated_at FROM store_goals WHERE week=$1 AND person=$2', [week, p.p]) : null;
  const prev = week ? await db.one('SELECT goals, results FROM store_goals WHERE week=$1 AND person=$2', [prevMonday(week), p.p]) : null;
  const hi = p.n ? `<div class="muted" style="margin:0 0 6px">Hi ${esc(p.n)} 👋</div>` : '';
  const video = item.kind === 'video' && item.media_id ? `<video id="v" controls playsinline preload="metadata" src="/api/w/${esc(tok)}/video"></video>` : '';
  const ack = item.must_read ? (ev && ev.acked_at ? `<div class="ok">✓ You confirmed you read this.</div>` : `<button id="ack">I read this ✓</button><div id="ackok" class="ok" hidden>✓ Thanks — Tom will see you read it.</div>`) : '';
  return send(res, 200, page(item.title || 'Huddle', `<div class="card">${hi}<h1>${esc(item.title)}</h1>${video}${item.body ? `<div class="body" style="margin-top:12px">${esc(item.body)}</div>` : ''}${ack}
${item.tip_request ? `<a href="/t/${esc(tok)}" style="display:block;text-align:center;text-decoration:none;font-size:17px;font-weight:700;padding:12px 18px;border-radius:10px;background:#f2b21c;color:#0f2142;margin-top:14px">🎬 Film your Thursday tip</a>` : ''}
    <div class="muted">This link is just for you. Reply STOP to the text to stop getting texts.</div></div>${week ? goalsForm(tok, week, saved, prev) : ''}<script src="/w.js" data-t="${esc(tok)}"></script>`), HEAD);
}

module.exports = (r) => {
  r.get('/api/w/:token/video', async (ctx) => {
    const p = await resolve(ctx.params.token);
    const item = await db.one(`SELECT w.media_id FROM watch_items w WHERE w.id=$1 AND w.kind='video'`, [p.i]);
    const m = item && item.media_id ? await db.one(`SELECT * FROM media WHERE id=$1 AND kind='video'`, [item.media_id]) : null;
    if (!m) throw new HttpError(404, 'not_found');
    await media.serve(ctx.req, ctx.res, m);
  }, { auth: false });

  r.post('/api/w/:token/progress', async (ctx) => {
    const p = await resolve(ctx.params.token); const b = await ctx.body();
    const dur = Math.max(0, Math.min(36000, Math.round(Number(b.duration) || 0)));
    const sec = Math.max(0, Math.min(dur || 36000, Math.round(Number(b.seconds) || 0)));
    await db.query(`INSERT INTO watch_events(item_id, person, seconds, duration, completed) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT (item_id, person) DO UPDATE SET seconds=GREATEST(watch_events.seconds, EXCLUDED.seconds), duration=GREATEST(watch_events.duration, EXCLUDED.duration),
        completed = watch_events.completed OR EXCLUDED.completed, updated_at=now()`, [p.i, p.p, sec, dur, dur > 0 && sec >= dur * 0.9]);
    return { ok: true };
  }, { auth: false });

  // The page reports the open from the browser, so phone link previews and carrier scanners don't count as "opened".
  r.post('/api/w/:token/open', async (ctx) => {
    const p = await resolve(ctx.params.token);
    await db.query(`INSERT INTO watch_events(item_id, person) VALUES($1,$2) ON CONFLICT (item_id, person) DO UPDATE SET updated_at=now()`, [p.i, p.p]);
    return { ok: true };
  }, { auth: false });

  r.post('/api/w/:token/goals', async (ctx) => {
    const p = await resolve(ctx.params.token); const b = await ctx.body();
    const item = await db.one('SELECT id, ref FROM watch_items WHERE id=$1', [p.i]); const week = item && goalsWeek(item.ref);
    if (!week) throw new HttpError(400, 'no_goals_here');
    const goals = (Array.isArray(b.goals) ? b.goals : []).map(g => String((g && g.text) != null ? g.text : g || '').replace(/\s+/g, ' ').trim().slice(0, GOAL_LEN)).filter(Boolean).slice(0, GOALS_MAX).map(text => ({ text }));
    if (!goals.length) throw new HttpError(400, 'goals_required');
    if (Array.isArray(b.results)) {   // last week's goals: hit / partial / missed
      const prev = await db.one('SELECT goals FROM store_goals WHERE week=$1 AND person=$2', [prevMonday(week), p.p]);
      if (prev) { const res = (prev.goals || []).map((g, i) => ({ status: ['hit', 'partial', 'missed'].includes((b.results[i] || {}).status) ? b.results[i].status : null }));
        await db.query('UPDATE store_goals SET results=$3, results_at=now() WHERE week=$1 AND person=$2', [prevMonday(week), p.p, JSON.stringify(res)]); }
    }
    const row = await db.one(`INSERT INTO store_goals(week, person, name, goals, item_id) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT (week, person) DO UPDATE SET goals=EXCLUDED.goals, name=EXCLUDED.name, item_id=EXCLUDED.item_id, updated_at=now() RETURNING updated_at`,
      [week, p.p, String(p.n || '').slice(0, 80), JSON.stringify(goals), item.id]);
    return { ok: true, week, saved_at: row.updated_at };
  }, { auth: false });

  r.post('/api/w/:token/ack', async (ctx) => {
    const p = await resolve(ctx.params.token);
    await db.query(`INSERT INTO watch_events(item_id, person, acked_at) VALUES($1,$2,now())
      ON CONFLICT (item_id, person) DO UPDATE SET acked_at=COALESCE(watch_events.acked_at, now()), updated_at=now()`, [p.i, p.p]);
    return { ok: true };
  }, { auth: false });
};
module.exports.sign = sign;
module.exports.verify = verify;
module.exports.renderPage = renderPage;
module.exports.resolve = resolve;
module.exports.goalsWeek = goalsWeek;
