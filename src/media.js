'use strict';
// Uploads (raw body, type sniffed from magic bytes, size-limited) and Range-capable streaming.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./config');
const db = require('./db');
const { HttpError } = require('./http');
const { randomId } = require('./util');

/** ffmpeg binary: the bundled ffmpeg-static if installed, else one on PATH. */
function ffmpegBin() { try { return require('ffmpeg-static') || 'ffmpeg'; } catch { return 'ffmpeg'; } }

/** Top-level MP4 boxes in the first bytes and the tail, to tell if a file plays before it fully downloads. */
async function needsFaststart(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const size = (await fh.stat()).size; let pos = 0; const seen = [];
    const b = Buffer.alloc(8);
    while (pos + 8 <= size && seen.length < 64) {
      await fh.read(b, 0, 8, pos);
      let len = b.readUInt32BE(0); const type = b.toString('latin1', 4, 8);
      if (len === 1) { const b2 = Buffer.alloc(8); await fh.read(b2, 0, 8, pos + 8); len = Number(b2.readBigUInt64BE(0)); }
      else if (len === 0) len = size - pos;
      if (len < 8) break;
      seen.push(type);
      if (type === 'moof') return true;                    // fragmented (Safari / MediaRecorder): no length up front
      if (type === 'mdat' && !seen.includes('moov')) return true; // index at the end: must download all first
      pos += len;
      if (type === 'moov') {                                 // index first: fine unless fragments follow it
        if (pos + 8 > size) return false;
        await fh.read(b, 0, 8, pos);
        return b.toString('latin1', 4, 8) === 'moof';
      }
    }
    return false;
  } finally { await fh.close(); }
}

/**
 * Rewrite an MP4/MOV in place as a plain MP4 with its index first (+faststart), copying the streams
 * (no re-encode, same quality, a few seconds). Browsers then start playing at once instead of reading
 * the whole file. Any failure keeps the original. Returns {changed, size}.
 */
async function faststart(name) {
  const file = path.join(config.mediaDir, path.basename(name));
  try { if (!(await needsFaststart(file))) return { changed: false }; } catch { return { changed: false }; }
  const tmp = path.join(config.mediaDir, `.up-${randomId(12)}.mp4`);
  const ok = await new Promise((resolve) => {
    execFile(ffmpegBin(), ['-v', 'error', '-y', '-i', file, '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', tmp],
      { timeout: 10 * 60 * 1000 }, (err) => resolve(!err));
  });
  try {
    if (!ok || !(await needsFaststart(tmp).then((n) => !n))) throw new Error('remux failed');
    const size = (await fs.promises.stat(tmp)).size;
    if (size < 1024) throw new Error('remux empty');
    await fs.promises.rename(tmp, file);
    return { changed: true, size };
  } catch { await fs.promises.unlink(tmp).catch(() => {}); return { changed: false }; }
}

function ensureDir() { fs.mkdirSync(config.mediaDir, { recursive: true }); }

/** Boot: delete partial uploads (.up-*) older than an hour, left by a crash or restart mid-upload. */
async function cleanTemp(maxAgeMs = 3600 * 1000) {
  ensureDir();
  let n = 0;
  for (const f of await fs.promises.readdir(config.mediaDir)) {
    if (!f.startsWith('.up-') && !f.startsWith('.cl-')) continue;
    const p = path.join(config.mediaDir, f);
    try { if (Date.now() - (await fs.promises.stat(p)).mtimeMs > maxAgeMs) { await fs.promises.unlink(p); n++; } } catch {}
  }
  return n;
}

function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: 'image/png', ext: 'png' };
  if (buf.slice(0, 4).toString('latin1') === 'GIF8') return { kind: 'image', mime: 'image/gif', ext: 'gif' };
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  if (buf.slice(4, 8).toString('latin1') === 'ftyp') {
    const brand = buf.slice(8, 12).toString('latin1');
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return { kind: 'image', mime: 'image/heic', ext: 'heic' };
    if (brand === 'qt  ') return { kind: 'video', mime: 'video/quicktime', ext: 'mov' };
    return { kind: 'video', mime: 'video/mp4', ext: 'mp4' };
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return { kind: 'video', mime: 'video/webm', ext: 'webm' };
  return null;
}

/**
 * Stream request body to disk. `want` = 'image' | 'video' | 'any'.
 * Rejects wrong type (415) or too large (413). Returns media row.
 */
async function saveUpload(req, user, want = 'any') {
  ensureDir();
  const declared = Number(req.headers['content-length'] || 0);
  const limit = want === 'image' ? config.maxImageBytes : config.maxVideoBytes;
  if (declared && declared > limit) throw new HttpError(413, 'too_large');
  const tmp = path.join(config.mediaDir, `.up-${randomId(12)}`);
  const out = fs.createWriteStream(tmp);
  const cleanup = () => fs.promises.unlink(tmp).catch(() => {});
  let size = 0; let head = Buffer.alloc(0); let aborted = null;
  try {
    // Streamed to disk chunk by chunk with backpressure: memory stays flat for a 600 MB video.
    await new Promise((resolve, reject) => {
      req.on('data', (c) => {
        if (aborted) return;
        size += c.length;
        if (head.length < 16) head = Buffer.concat([head, c.slice(0, 16)]);
        if (size > limit) { aborted = new HttpError(413, 'too_large'); out.destroy(); resolve(); return; }
        if (!out.write(c)) { req.pause(); out.once('drain', () => req.resume()); }
      });
      req.on('end', () => { if (!aborted) out.end(resolve); });
      req.on('error', reject);
      req.on('close', () => { if (!req.complete && !aborted) reject(new HttpError(400, 'upload_aborted')); });
      out.on('error', reject);
    });
  } catch (e) {
    // Phone lost signal mid-upload (or disk error): never leave a partial file on the disk.
    out.destroy();
    await cleanup();
    throw e instanceof HttpError ? e : new HttpError(400, 'upload_aborted');
  }
  if (aborted) { await cleanup(); throw aborted; }
  if (!size) { await cleanup(); throw new HttpError(400, 'empty_file'); }
  const t = sniff(head);
  if (!t || (want !== 'any' && t.kind !== want)) { await cleanup(); throw new HttpError(415, 'unsupported_type'); }
  if (t.kind === 'image' && size > config.maxImageBytes) { await cleanup(); throw new HttpError(413, 'too_large'); }
  const name = `${Date.now()}-${randomId(9)}.${t.ext}`;
  const final = path.join(config.mediaDir, name);
  await fs.promises.rename(tmp, final);
  let mime = t.mime;
  if (t.kind === 'video' && t.mime !== 'video/webm') {
    const fx = await faststart(name);
    if (fx.changed) { size = fx.size; mime = 'video/mp4'; }
  }
  const original = String(req.headers['x-filename'] || name).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  return db.one(
    `INSERT INTO media(kind,filename,mime,size,path,uploaded_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id, kind, mime, size, filename`,
    [t.kind, original, mime, size, name, user ? user.id : null]);
}

/** Register an existing file (seed script). */
async function registerFile(filePath, kind, mime, userId) {
  ensureDir();
  const ext = path.extname(filePath) || (kind === 'video' ? '.mp4' : '.png');
  const name = `${Date.now()}-${randomId(9)}${ext}`;
  await fs.promises.copyFile(filePath, path.join(config.mediaDir, name));
  const size = (await fs.promises.stat(filePath)).size;
  return db.one(`INSERT INTO media(kind,filename,mime,size,path,uploaded_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [kind, path.basename(filePath), mime, size, name, userId || null]);
}

function probeDuration(media) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(config.mediaDir, media.path)], { timeout: 15000 }, (err, stdout) => {
      if (err) return resolve(null);
      const n = Number(String(stdout).trim());
      resolve(Number.isFinite(n) && n > 0 ? n : null);
    });
  });
}

/** Stream a media file with HTTP Range support (206 partial content). */
async function serve(req, res, media) {
  const file = path.join(config.mediaDir, path.basename(media.path));
  let stat;
  try { stat = await fs.promises.stat(file); } catch { throw new HttpError(404, 'not_found'); }
  const total = stat.size;
  const headers = {
    'Content-Type': media.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'inline',
  };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start; let end;
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') { start = Math.max(0, total - Number(m[2])); end = total - 1; } // suffix range
      else { start = Number(m[1]); end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1); }
    }
    if (start === undefined || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': total });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

module.exports = { faststart, needsFaststart, saveUpload, registerFile, probeDuration, serve, sniff, ensureDir, cleanTemp };
