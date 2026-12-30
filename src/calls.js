'use strict';
// Monday calls (Tuesday until Dec 30 2026) by desktop link (Steve, Dec 21 2026): "i would not want this to work on their cell phones. they would get the
// text alert, passcode. telling them to go to their desktop and click the link in their email to join the call."
//
// The district manager starts the call inside Pentex Huddle (Domo). Huddle creates a room here (POST /api/domo/calls) with its
// WebRTC offer; the store manager gets the link by email (store desktop) and the 4-digit passcode by text. /c/<id> is a
// desktop-only page: phones and tablets are told to use the store computer. The passcode unlocks the offer; the page posts its
// answer and its side of the live transcript; Huddle polls for both. Peer-to-peer media; nothing is recorded here (the DM's side
// records and files the call in Huddle). Rooms live in memory only and expire.
const crypto = require('crypto');
const { readJson, send, json, HttpError } = require('./http');
const { escHtml } = require('./util');

const WAIT_MS = 30 * 60000;          // the store manager has 30 minutes to get to the desktop and join
const MAX_MS = 3 * 3600000;          // a room never lives longer than 3 hours
const MAX_TRIES = 5;                 // wrong passcodes before the room locks
const rooms = new Map();

const now = () => Date.now();
const hash = (id, code) => crypto.createHash('sha256').update(id + ':' + String(code || '').trim()).digest('hex');
const eq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
function sweep() { const t = now(); for (const [id, r] of rooms) if (t - r.created > MAX_MS || (r.status === 'waiting' && t - r.created > WAIT_MS) || (r.status === 'ended' && t - r.endedAt > 600000)) rooms.delete(id); }
function live(id) { sweep(); const r = rooms.get(String(id || '')); if (!r) throw new HttpError(404, 'not_found'); return r; }
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const MOBILE = /iphone|ipad|ipod|android|mobile|silk|kindle|blackberry|opera mini|iemobile/i;

/* ---------- Huddle side (signed Domo token; routes in routes/domolink.js) ---------- */
function create(b = {}, by = '') {
  const code = String(b.code || '');
  if (!/^\d{4}$/.test(code)) throw new HttpError(400, 'bad_code');
  if (!b.offer || String(b.offer).length > 20000) throw new HttpError(400, 'bad_offer');
  sweep(); if (rooms.size > 200) throw new HttpError(429, 'too_many_calls');
  const id = crypto.randomBytes(12).toString('base64url');
  const ice = Array.isArray(b.ice) ? b.ice.slice(0, 6) : [];
  rooms.set(id, { id, codeHash: hash(id, code), tries: 0, token: crypto.randomBytes(18).toString('base64url'),
    store: clip(b.store, 12), storeName: clip(b.store_name, 80), from: clip(b.from || by, 80), toName: clip(b.to_name, 80),
    video: b.video !== false, offer: String(b.offer), ice, answer: null, answeredBy: '', lines: [], status: 'waiting', created: now(), endedAt: 0 });
  return { id, path: '/c/' + id, expires_in_min: WAIT_MS / 60000 };
}
function state(id) { const r = live(id); return { status: r.status, answer: r.answer, answered_by: r.answeredBy, lines: r.lines, waiting_min: Math.round((now() - r.created) / 60000) }; }
function end(id) { const r = rooms.get(String(id || '')); if (r && r.status !== 'ended') { r.status = 'ended'; r.endedAt = now(); r.offer = ''; } return { ok: true }; }

/* ---------- store manager side (public, desktop only) ---------- */
const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escHtml(title)}</title><link rel="stylesheet" href="/styles.css"></head>
<body class="legal" style="background:#0b1628;color:#fff;margin:0"><main id="app" style="max-width:none;margin:0;padding:0">${body}</main></body></html>`;
const card = (inner) => `<div style="max-width:520px;margin:60px auto;background:#13233d;border-radius:16px;padding:28px;font:500 17px system-ui;line-height:1.45">${inner}</div>`;

function renderPage(req, res, id, headers) {
  const html = (status, body) => send(res, status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers,
    'Permissions-Policy': 'geolocation=(), microphone=(self), camera=(self)' });
  if (MOBILE.test(String(req.headers['user-agent'] || ''))) {
    return html(200, shell("Buddy's Monday call", card(`<h1 style="margin-top:0">🖥️ Join on the store computer</h1>
      <p>This call only works on the store's desktop computer, not on a phone or tablet.</p>
      <p>Go to the store desktop, open the email <b>"Monday call with your district manager"</b> and click the link there. Then type the 4-digit passcode from your text.</p>`)));
  }
  sweep(); const r = rooms.get(String(id || ''));
  if (!r || r.status === 'ended') return html(404, shell("Buddy's Monday call", card(`<h1 style="margin-top:0">This call has ended</h1><p>Ask your district manager to call again — you'll get a new email and passcode.</p>`)));
  return html(200, shell("Buddy's Monday call", `<div id="cj" data-id="${escHtml(r.id)}" data-from="${escHtml(r.from)}" data-store="${escHtml(r.storeName || (r.store ? '#' + r.store : ''))}"></div><script src="/c.js"></script>`));
}

async function api(req, res, id, action) {
  const r = live(id);
  const b = req.method === 'POST' ? await readJson(req, 64 * 1024) : {};
  if (MOBILE.test(String(req.headers['user-agent'] || ''))) throw new HttpError(403, 'desktop_only');
  if (action === 'join') {
    if (r.status === 'ended') throw new HttpError(410, 'ended');
    if (r.tries >= MAX_TRIES) throw new HttpError(423, 'locked');
    if (!eq(hash(r.id, b.code), r.codeHash)) { r.tries++; throw new HttpError(403, r.tries >= MAX_TRIES ? 'locked' : 'wrong_code'); }
    if (r.status === 'live') throw new HttpError(409, 'already_joined');
    return json(res, 200, { token: r.token, offer: r.offer, video: r.video, ice: r.ice, from: r.from, store: r.storeName || r.store, to_name: r.toName });
  }
  if (!eq(String(b.token || req.headers['x-call-token'] || ''), r.token)) throw new HttpError(403, 'bad_token');
  if (action === 'answer') {
    if (r.status !== 'waiting') throw new HttpError(409, 'not_waiting');
    if (!b.sdp || String(b.sdp).length > 20000) throw new HttpError(400, 'bad_answer');
    r.answer = String(b.sdp); r.answeredBy = clip(b.name, 80) || r.toName; r.status = 'live'; return json(res, 200, { ok: true });
  }
  if (action === 'lines') { if (Array.isArray(b.lines)) r.lines = b.lines.slice(-400).map((l) => ({ t: Number(l.t) || now(), name: clip(l.name || r.answeredBy || r.toName, 80), text: clip(l.text, 600) })); return json(res, 200, { ok: true, status: r.status }); }
  if (action === 'state') return json(res, 200, { status: r.status });
  if (action === 'end') { end(r.id); return json(res, 200, { ok: true }); }
  throw new HttpError(404, 'not_found');
}

/** /c/<id> page and /api/call/<id>/<action> — called from server.js before the router. */
async function handle(req, res, url, headers) {
  const p = url.pathname;
  if (p.startsWith('/c/')) { if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed'); return renderPage(req, res, decodeURIComponent(p.slice(3)), headers); }
  const m = /^\/api\/call\/([A-Za-z0-9_-]{8,40})\/(join|answer|lines|state|end)$/.exec(p);
  if (!m) throw new HttpError(404, 'not_found');
  if (req.method !== 'POST' && !(req.method === 'GET' && m[2] === 'state')) throw new HttpError(405, 'method_not_allowed');
  const origin = req.headers.origin, host = req.headers.host;
  if (origin && host && new URL(origin).host !== host) throw new HttpError(403, 'bad_origin');
  return api(req, res, m[1], m[2]);
}

module.exports = { create, state, end, handle, _rooms: rooms, MOBILE };
