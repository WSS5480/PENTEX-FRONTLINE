'use strict';
// Domo link: Pentex Huddle (a pro-code app in Domo) is where Tom creates, approves and sends.
// Frontline is the delivery engine (texts, push, feed, video playback) and reports tracking back.
// Auth = short-lived token minted by the Domo Code Engine package "Pentex Frontline Link", which holds DOMO_LINK_KEY:
//   token = base64url(JSON {sub, name, scope:'huddle', exp}) + "." + base64url(HMAC-SHA256(DOMO_LINK_KEY, thatBase64))
//   exp is epoch MILLISECONDS and must be within 15 minutes of now.
const config = require('./config');
const { hmac, safeEqual } = require('./util');
const { HttpError } = require('./http');

// Pentex Huddle runs at https://<id>.domoapps.<cluster>.domo.com; the Domo web app itself is *.domo.com.
const ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)+(domoapps\.[a-z0-9-]+\.domo\.com|domo\.com)$/i;
const MAX_TTL_MS = 15 * 60 * 1000;   // tokens are minted for 10 minutes; anything longer is refused

function corsHeaders(origin) {
  if (!origin || !ORIGIN_RE.test(origin)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin, Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Filename',
    'Access-Control-Max-Age': '600',
  };
}

function sign(payload, key = config.domoLinkKey) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${b}.${hmac(key, b)}`;
}

/** Verify the bearer token; returns {sub, name, scope}. Throws 401. */
function verify(req) {
  if (!config.domoLinkKey) throw new HttpError(503, 'domo_link_not_configured');
  const hdr = String(req.headers.authorization || '');
  const tok = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
  const [b, sig] = tok.split('.');
  if (!b || !sig || !safeEqual(sig, hmac(config.domoLinkKey, b))) throw new HttpError(401, 'bad_domo_token');
  let p; try { p = JSON.parse(Buffer.from(b, 'base64url').toString('utf8')); } catch { throw new HttpError(401, 'bad_domo_token'); }
  const exp = Number(p.exp);
  if (!exp || Date.now() > exp) throw new HttpError(401, 'domo_token_expired');
  if (exp - Date.now() > MAX_TTL_MS) throw new HttpError(401, 'bad_domo_token');
  if (p.scope !== 'huddle') throw new HttpError(403, 'bad_domo_scope');
  return { sub: String(p.sub || ''), name: String(p.name || 'Domo user').slice(0, 80), scope: String(p.scope || '') };
}

/** Long-lived playback links for videos Huddle stored on Frontline: /m/<media id>?e=<exp ms>&k=<hmac>. 7 days. */
const MEDIA_TTL_MS = 7 * 86400000;
function mediaUrl(id, now = Date.now()) { const e = now + MEDIA_TTL_MS; return `/m/${id}?e=${e}&k=${hmac(config.domoLinkKey, `m:${id}:${e}`)}`; }
function mediaOk(id, e, k) { if (!config.domoLinkKey || !k) return false; const exp = Number(e); if (!exp || Date.now() > exp || exp - Date.now() > MEDIA_TTL_MS + 60000) return false; return safeEqual(String(k), hmac(config.domoLinkKey, `m:${id}:${exp}`)); }

module.exports = { corsHeaders, sign, verify, ORIGIN_RE, mediaUrl, mediaOk };
