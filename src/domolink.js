'use strict';
// Domo link: Pentex Huddle (a pro-code app in Domo) is where Tom creates, approves and sends.
// Frontline is the delivery engine (texts, push, feed, video playback) and reports tracking back.
// Auth = short-lived token minted by the Domo Code Engine package "Pentex Frontline Link", which holds DOMO_LINK_KEY:
//   token = base64url(JSON {sub, name, scope, exp}) + "." + HMAC-SHA256(DOMO_LINK_KEY, thatBase64)
const config = require('./config');
const { hmac, safeEqual } = require('./util');
const { HttpError } = require('./http');

const ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)+(domoapps\.[a-z0-9.-]+|domo\.com)$/i;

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
  if (!p.exp || Date.now() > Number(p.exp)) throw new HttpError(401, 'domo_token_expired');
  return { sub: String(p.sub || ''), name: String(p.name || 'Domo user').slice(0, 80), scope: String(p.scope || '') };
}

module.exports = { corsHeaders, sign, verify, ORIGIN_RE };
