'use strict';
// Thursday tip videos (Steve, Dec 18 2026: "add a link on the text to film the vid and run through the videographer and send to Tom for approval").
// A tip-request text links to /w/<code>; that page shows "Film your Thursday tip" → /t/<code>: a phone videographer
// (teleprompter prompts for the 3 parts of a tip, 60–90 s timer, review, retake) that uploads here. Huddle pulls the
// submissions (/api/domo/tips) into Tom's approval queue. The link itself is the pass, same as the watch page.
const db = require('./db');
const media = require('./media');
const watch = require('./watch');
const { HttpError, send } = require('./http');

const PER_PERSON = 5;          // uploads per person per request
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const HEAD = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };

async function load(tok) {
  const p = await watch.resolve(tok);
  const item = await db.one('SELECT id, title, body, tip_request FROM watch_items WHERE id=$1', [p.i]);
  if (!item || !item.tip_request) throw new HttpError(404, 'link_not_found');
  return { p, item };
}

function page(inner) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex">
<title>Film your tip · Buddy's Huddle</title><style>
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f3f5f9;color:#14213d}
header{background:#0f2142;color:#fff;padding:12px 16px;display:flex;align-items:center;gap:10px;font-weight:700}header i{width:28px;height:28px;border-radius:8px;background:#f2b21c;display:inline-block}
main{max-width:560px;margin:0 auto;padding:12px}.card{background:#fff;border-radius:14px;padding:14px;box-shadow:0 2px 10px rgba(0,0,0,.06);margin-bottom:12px}
h1{font-size:20px;margin:2px 0 8px}.muted{color:#5b6475;font-size:13px}.stage{position:relative;background:#000;border-radius:12px;overflow:hidden;aspect-ratio:9/16;max-height:62vh;margin:0 auto}
.stage video{width:100%;height:100%;object-fit:cover;display:block}.prompt{position:absolute;left:0;right:0;top:0;padding:14px 14px 30px;background:linear-gradient(rgba(0,0,0,.8) 65%,transparent);color:#fff;font-size:18px;line-height:1.35}
.prompt b{color:#f2b21c;display:block;font-size:13px;letter-spacing:.5px;text-transform:uppercase}.timer{position:absolute;bottom:10px;left:10px;z-index:2;background:rgba(0,0,0,.6);color:#fff;border-radius:20px;padding:4px 10px;font-weight:700}
.timer.rec{background:#c62828}button,.btn{font-size:17px;font-weight:700;padding:13px 16px;border-radius:10px;border:0;background:#f2b21c;color:#0f2142;width:100%;margin-top:10px;display:block;text-align:center;cursor:pointer}
.btn2{background:#e8ecf3}.row{display:flex;gap:8px}.row>*{flex:1}input,textarea{width:100%;font:inherit;padding:10px;border:1px solid #d3d8e2;border-radius:10px;margin-top:4px}
label{font-weight:600;font-size:14px;display:block;margin-top:10px}ol{padding-left:20px;margin:6px 0}.bar{height:8px;background:#e8ecf3;border-radius:6px;overflow:hidden;margin-top:10px}.bar i{display:block;height:100%;width:0;background:#127a4a}
.ok{color:#127a4a;font-weight:700}.err{color:#c62828;font-weight:600}[hidden]{display:none!important}</style></head>
<body><header><i></i>Buddy's Huddle</header><main>${inner}</main></body></html>`;
}

async function renderPage(res, tok) {
  let p, item;
  try { ({ p, item } = await load(tok)); }
  catch (e) { return send(res, e.status === 410 ? 410 : 404, page(`<div class="card"><h1>${e.status === 410 ? 'This link has expired.' : 'This link is not valid.'}</h1></div>`), HEAD); }
  const done = await db.one('SELECT count(*)::int AS n FROM tip_submissions WHERE item_id=$1 AND person=$2', [item.id, p.p]);
  return send(res, 200, page(`
  <div class="card"><div class="muted">Hi ${esc(p.n || 'there')} 👋</div><h1>Film your Thursday tip</h1>
    <div class="muted">60–90 seconds, phone held up and down (vertical). Three parts — they scroll on screen while you film:</div>
    <ol><li><b>The problem</b> — what goes wrong in stores</li><li><b>What we do</b> — the steps that work at your store</li><li><b>The result</b> — what changed (a number if you have one)</li></ol>
    ${done.n ? `<div class="ok">✓ You've sent ${done.n} take${done.n > 1 ? 's' : ''} for this request. You can send a better one.</div>` : ''}</div>
  <div class="card" id="cam">
    <div class="stage"><video id="live" playsinline muted autoplay></video><video id="play" playsinline controls hidden></video>
      <div class="timer" id="timer">0:00</div><div class="prompt" id="prompt" hidden></div></div>
    <div id="camMsg" class="muted" style="margin-top:8px"></div>
    <button id="start">Turn on camera</button>
    <button id="rec" hidden>● Start recording</button>
    <div class="row"><button id="next" class="btn2" hidden>Next part ›</button><button id="stop" hidden>■ Stop</button></div>
    <div class="row"><button id="retake" class="btn2" hidden>↺ Retake</button><button id="use" hidden>Use this take ›</button></div>
    <label class="btn btn2" style="margin-top:10px">📱 Or use your phone's camera app<input id="file" type="file" accept="video/*" capture="user" hidden></label>
  </div>
  <div class="card" id="send" hidden>
    <h1>Send it to Tom</h1>
    <label>Title of your tip<input id="title" maxlength="80" placeholder="e.g. How we clear the 15+ list by Saturday"></label>
    <label>Anything Tom should know? (optional)<textarea id="note" rows="2" maxlength="300"></textarea></label>
    <button id="upload">Send to Tom for approval</button><div class="bar" hidden id="bar"><i id="barI"></i></div>
    <div id="sendMsg" style="margin-top:8px"></div>
  </div>
  <div class="muted">Nothing is shared until Tom approves it. This link is just for you.</div>
  <script src="/t.js" data-t="${esc(tok)}" data-left="${Math.max(0, PER_PERSON - done.n)}"></script>`), HEAD);
}

module.exports = (r) => {
  r.post('/api/w/:token/tip', async (ctx) => {
    const { p, item } = await load(ctx.params.token);
    const n = await db.one('SELECT count(*)::int AS n FROM tip_submissions WHERE item_id=$1 AND person=$2', [item.id, p.p]);
    if (n.n >= PER_PERSON) throw new HttpError(429, 'too_many');
    const m = await media.saveUpload(ctx.req, null, 'video');
    const dec = (h) => { try { return decodeURIComponent(String(ctx.req.headers[h] || '')); } catch { return ''; } };
    const title = dec('x-tip-title').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    const note = dec('x-tip-note').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 300);
    const row = await db.one(`INSERT INTO tip_submissions(item_id, person, name, media_id, title, note) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [item.id, p.p, String(p.n || '').slice(0, 60), m.id, title, note]);
    // Dec 27 2026: phone tip videos go through the videographer cleanup (dead air, um/uh, bleep) before Tom sees them
    require('./clean').enqueue(m.id, { silence: true, fillers: true, bleep: true }, 'tip ' + row.id).catch((e) => console.error('[tip cleanup]', e.message));
    return { ok: true, id: row.id };
  }, { auth: false, csrf: false });
};
module.exports.renderPage = renderPage;
