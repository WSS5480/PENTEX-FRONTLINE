'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const db = require('./db');
const auth = require('./auth');
const push = require('./push');
const org = require('./org');
const automations = require('./automations');
const scheduler = require('./scheduler');
const realtime = require('./realtime');
const { Router, HttpError, json, send, readJson, clientIp } = require('./http');
const { normalizePhone } = require('./util');
const i18n = require('./i18n');
const legal = require('./legal');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(self)',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function buildRouter() {
  const router = new Router();
  require('./routes/auth')(router);
  require('./routes/feed')(router);
  require('./routes/videos')(router);
  require('./routes/chat')(router);
  require('./routes/stories')(router);
  require('./routes/store')(router);
  require('./routes/reports')(router);
  require('./routes/admin')(router);
  require('./routes/misc')(router);
  require('./routes/domolink')(router);
  require('./watch')(router);
  require('./tips')(router);
  return router;
}

/** CSRF: state-changing cookie-authenticated requests must come from our own origin. */
function sameOrigin(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const src = req.headers.origin || req.headers.referer;
  if (!src || !host) return false;
  try {
    const u = new URL(src);
    if (u.host === host) return true;
    if (config.publicUrl && u.origin === new URL(config.publicUrl).origin) return true;
  } catch {}
  return false;
}

let i18nJs = null;
function serveI18n(res) {
  if (!i18nJs) i18nJs = 'window.I18N=' + JSON.stringify(i18n) + ';';
  send(res, 200, i18nJs, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return false;
  let stat;
  try { stat = await fs.promises.stat(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const ext = path.extname(file);
  const headers = {
    'Content-Type': STATIC_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || rel === '/sw.js' ? 'no-cache' : 'public, max-age=300',
    ...SECURITY_HEADERS,
  };
  if (rel === '/sw.js') headers['Service-Worker-Allowed'] = '/';
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

function createHandler(router) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;
    try {
      if (pathname === '/healthz') return json(res, 200, { ok: true, demo: config.demo });
      if (pathname === '/i18n.js') return serveI18n(res);
      if (pathname === '/sms-terms' || pathname === '/terms' || pathname === '/privacy' || pathname === '/sms-optin') {
        const html = pathname === '/privacy' ? await legal.privacy() : pathname === '/sms-optin' ? await legal.smsOptin() : await legal.smsTerms();
        return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...SECURITY_HEADERS });
      }
      if (pathname === '/join') return await require('./join').handle(req, res, url, SECURITY_HEADERS);
      if (pathname.startsWith('/c/') || pathname.startsWith('/api/call/')) return await require('./calls').handle(req, res, url, SECURITY_HEADERS);   // Tuesday calls, desktop link
      if (pathname.startsWith('/m/') && (req.method === 'GET' || req.method === 'HEAD')) {   // signed video playback for Pentex Huddle (Domo)
        const id = Number(pathname.slice(3)); const dl = require('./domolink');
        if (!Number.isInteger(id) || !dl.mediaOk(id, url.searchParams.get('e'), url.searchParams.get('k'))) throw new HttpError(404, 'not_found');
        const m = await require('./db').one('SELECT * FROM media WHERE id=$1', [id]); if (!m) throw new HttpError(404, 'not_found');
        res.setHeader('Access-Control-Allow-Origin', '*');   // the signed link is the permission; lets Huddle's editor draw Library videos into a combined video
        return await require('./media').serve(req, res, m);
      }
      if (pathname.startsWith('/t/') && (req.method === 'GET' || req.method === 'HEAD')) { let t = ''; try { t = decodeURIComponent(pathname.slice(3)); } catch { t = ''; } return require('./tips').renderPage(res, t); }
      if (pathname.startsWith('/w/') && (req.method === 'GET' || req.method === 'HEAD')) { let t = ''; try { t = decodeURIComponent(pathname.slice(3)); } catch { t = ''; } return require('./watch').renderPage(res, t); }
      if (pathname.startsWith('/api/domo/')) {
        // Pentex Huddle runs inside Domo (a *.domoapps.* origin) and calls these with a signed bearer token.
        const cors = require('./domolink').corsHeaders(req.headers.origin);
        for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
        if (req.method === 'OPTIONS') { res.writeHead(cors['Access-Control-Allow-Origin'] ? 204 : 403); return res.end(); }
      }
      if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
        const m = router.match(req.method, pathname);
        if (!m) throw new HttpError(404, 'not_found');
        if (m.methodMismatch) throw new HttpError(405, 'method_not_allowed');
        const opts = m.route.opts;
        const user = await auth.loadUser(req);
        if (opts.auth !== false && !user) throw new HttpError(401, 'login_required');
        if (opts.roles && (!user || !opts.roles.includes(user.role))) throw new HttpError(403, 'forbidden');
        if (!['GET', 'HEAD'].includes(req.method) && opts.csrf !== false && !sameOrigin(req)) throw new HttpError(403, 'bad_origin');
        let bodyCache;
        const ctx = {
          req, res, user, params: m.params, query: url.searchParams, ip: clientIp(req),
          body: async () => (bodyCache !== undefined ? bodyCache : (bodyCache = await readJson(req))),
        };
        const out = await m.route.handler(ctx);
        if (out !== undefined && !res.headersSent) json(res, 200, out, SECURITY_HEADERS);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed');
      if (await serveStatic(req, res, pathname)) return;
      // SPA fallback
      await serveStatic(req, res, '/index.html');
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { error: e.message, ...(e.extra || {}) }, SECURITY_HEADERS);
      // Postgres "bad input" class (22xxx: not a number/date, out of range) = the client sent junk, not a server bug.
      if (e && typeof e.code === 'string' && e.code.startsWith('22')) return json(res, 400, { error: 'bad_request' }, SECURITY_HEADERS);
      console.error('[http] error', req.method, pathname, e);
      return json(res, 500, { error: 'server_error' }, SECURITY_HEADERS);
    }
  };
}

/** Boot: schema, secrets, defaults, admin bootstrap, groups. */
async function init() {
  await db.migrate();
  await auth.initSecret();
  await push.initPush();
  await automations.ensureDefaults();
  const storedConsent = await db.getSetting('consent_text');
  if (!storedConsent || storedConsent === i18n.en.consent_default_v1) await db.setSetting('consent_text', i18n.en.consent_default);
  if (config.adminPhone) {
    const phone = normalizePhone(config.adminPhone);
    if (phone) {
      await db.query(
        `INSERT INTO users(name, phone, role, is_approver) VALUES('Steve', $1, 'admin', false)
         ON CONFLICT (phone) DO UPDATE SET role='admin', active=true`, [phone]);
    }
  }
  await org.syncGroups();
  // A crash mid-delivery leaves a post in 'sending'. Put it back in the queue; post_recipients makes
  // re-delivery skip everyone who already got it.
  const stuck = await db.query(`UPDATE posts SET status='scheduled' WHERE status='sending'`);
  if (stuck.rowCount) console.warn(`[boot] re-queued ${stuck.rowCount} post(s) left in 'sending' by a restart`);
  await require('./media').cleanTemp().catch((e) => console.error('[boot] temp cleanup failed', e.message));
  await require('./clean').resume().catch((e) => console.error('[boot] cleanup queue', e.message));
}

async function start({ port = config.port, runScheduler = true } = {}) {
  await init();
  const router = buildRouter();
  const server = http.createServer(createHandler(router));
  server.keepAliveTimeout = 65000;
  await new Promise((r) => server.listen(port, r));
  if (runScheduler) scheduler.start();
  console.log(`Pentex Frontline listening on :${server.address().port}${config.demo ? ' (DEMO mode: DEMO_MODE=1, SMS go to the Dev Outbox)' : ''}`);
  if (!config.smsReady) console.warn('[boot] Texting not set up (TWILIO_* missing, DEMO_MODE not 1): login codes are refused; only ADMIN_PHONE gets a code, printed here in the log.');
  if (config.twilioConfigured && process.env.DEMO_MODE === '1') console.warn('[boot] DEMO_MODE=1 ignored because Twilio is configured.');
  const stop = async () => {
    scheduler.stop(); realtime.closeAll();
    const closed = new Promise((r) => server.close(r));
    if (server.closeAllConnections) server.closeAllConnections();
    await closed;
  };
  return { server, stop, port: server.address().port };
}

if (require.main === module) {
  // Log, don't die, on a stray rejected promise (e.g. a push send nobody awaited): one bad send must not
  // take every store offline mid-Monday.
  process.on('unhandledRejection', (e) => console.error('[process] unhandled rejection', e));
  start().catch((e) => { console.error(e); process.exit(1); });
  const shutdown = () => { console.log('shutting down'); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { start, init, createHandler, buildRouter };
