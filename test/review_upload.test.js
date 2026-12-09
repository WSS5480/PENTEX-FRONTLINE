'use strict';
// Independent review: uploads stream to disk, aborted uploads leave nothing behind.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const h = require('./helpers');

let fx;
before(async () => { ({ fx } = await h.start()); });
after(h.stop);

const leftovers = () => fs.readdirSync(process.env.MEDIA_DIR).filter((f) => f.startsWith('.up-'));
const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42')]);

function rawUpload(cookie, { declared, chunks, chunkSize, abortAfter }) {
  const u = new URL(h.getBase());
  return new Promise((resolve) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path: '/api/media?kind=video', method: 'POST',
      headers: { Cookie: cookie, Origin: h.getBase(), 'Content-Type': 'video/mp4', 'Content-Length': declared } }, (res) => {
      let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', () => resolve({ status: 0 }));
    const filler = Buffer.alloc(chunkSize, 7);
    let i = 0;
    const pump = () => {
      while (i < chunks) {
        if (abortAfter && i === abortAfter) { setTimeout(() => { req.destroy(); resolve({ status: 0 }); }, 100); return; }
        const ok = req.write(i === 0 ? Buffer.concat([MP4_HEAD, filler.subarray(MP4_HEAD.length)]) : filler);
        i++;
        if (!ok) { req.once('drain', pump); return; }
      }
      req.end();
    };
    pump();
  });
}

test('a phone dropping mid-upload leaves no partial file and the server keeps running', async () => {
  const rm = await h.login(fx.users.rmA);
  const before = leftovers().length;
  await rawUpload(rm.cookie, { declared: 50 * 1024 * 1024, chunks: 40, chunkSize: 64 * 1024, abortAfter: 20 });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(leftovers().length, before);
  assert.equal((await rm.get('/api/me')).status, 200);
});

test('a 150 MB video streams to disk without buffering it in memory', async () => {
  const rm = await h.login(fx.users.rmA);
  global.gc && global.gc();
  const rss0 = process.memoryUsage().rss;
  let peak = rss0;
  const t = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  const size = 150 * 1024 * 1024; const chunk = 256 * 1024;
  const r = await rawUpload(rm.cookie, { declared: size, chunks: size / chunk, chunkSize: chunk });
  clearInterval(t);
  assert.equal(r.status, 200, r.body);
  const m = JSON.parse(r.body).media;
  assert.equal(Number(m.size), size);
  const row = await h.db.one('SELECT path FROM media WHERE id=$1', [m.id]);
  assert.equal(fs.statSync(path.join(process.env.MEDIA_DIR, row.path)).size, size);
  assert.ok(peak - rss0 < 80 * 1024 * 1024, `memory grew ${Math.round((peak - rss0) / 1e6)} MB`);
  fs.unlinkSync(path.join(process.env.MEDIA_DIR, row.path));
});

test('stale partial uploads are cleaned at boot', async () => {
  const p = path.join(process.env.MEDIA_DIR, '.up-stale-test');
  fs.writeFileSync(p, 'x');
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(p, old, old);
  await require('../src/server').init();
  assert.equal(fs.existsSync(p), false);
});
