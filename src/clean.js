'use strict';
// Video cleanup ("the videographer", Steve Dec 27 2026: "Run video through the videographer to ensure the spaces, the uhs, and
// profanity bleeped"). Whisper (word timestamps) finds the spoken words; ffmpeg silencedetect finds dead air. We keep only the
// stretches where words are spoken (with a little padding), so dead air, "um/uh" (Whisper leaves fillers out of its words) and
// false starts are cut; listed swear words are replaced by a 1 kHz bleep. The original is never touched: the result is a new
// media row. If the plan would cut too much (bad transcript, music, no speech) nothing is changed.
const fs = require('fs');
const path = require('path');
const { execFile, fork } = require('child_process');
const config = require('./config');
const db = require('./db');
const { randomId } = require('./util');

function ffmpegBin() { try { return require('ffmpeg-static') || 'ffmpeg'; } catch { return 'ffmpeg'; } }
const run = (args, opts = {}) => new Promise((resolve, reject) => {
  execFile(ffmpegBin(), args, { maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60 * 1000, ...opts }, (err, stdout, stderr) => err ? reject(Object.assign(err, { stderr: String(stderr || '').slice(-2000) })) : resolve({ stdout, stderr: String(stderr || '') }));
});

// Swear words that get bleeped (whole words, any case; endings like -ing/-ed/-er/-s included).
const SWEARS = ['fuck', 'motherfuck', 'shit', 'bullshit', 'bitch', 'asshole', 'ass', 'damn', 'goddamn', 'dammit', 'goddammit', 'hell', 'crap', 'bastard', 'dick', 'piss', 'pissed', 'cunt', 'prick', 'douche', 'jackass', 'dumbass', 'whore', 'slut'];
const SWEAR_RE = new RegExp(`^(${SWEARS.join('|')})(ing|in|ed|er|ers|s|es|y)?$`, 'i');
const isSwear = (w) => SWEAR_RE.test(String(w || '').toLowerCase().replace(/[^a-z]/g, ''));

const DEFAULTS = { maxFiller: 1.0, snapEnd: 0.7, snapStart: 0.12, pad: 0.12, lead: 0.1, maxPause: 0.55, keepPause: 0.18, joinGap: 0.3, maxCutShare: 0.6 };

/**
 * Pure planner. words: [{text,start,end}] seconds; silences: [{start,end}]; duration: seconds.
 * Returns {keep:[[a,b]], bleep:[[a,b]], bleepWords, cutSeconds, outSeconds, skipped?}.
 */
function plan(words, silences, duration, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const want = { silence: opts.silence !== false, fillers: opts.fillers !== false, bleep: opts.bleep !== false };
  const ws = (words || []).filter((w) => isFinite(w.start) && isFinite(w.end) && w.end > w.start && /[a-z0-9]/i.test(w.text || '') && !/[\[\]()_]/.test(w.text || ''));   // [BLANK_AUDIO], (music) are not words
  const bleep = want.bleep ? ws.filter((w) => isSwear(w.text)).map((w) => [Math.max(0, w.start - 0.03), Math.min(duration, w.end + 0.03)]) : [];
  const bleepWords = want.bleep ? ws.filter((w) => isSwear(w.text)).map((w) => String(w.text).trim()) : [];
  const nothing = (reason) => ({ keep: [[0, duration]], bleep, bleepWords, cutSeconds: 0, outSeconds: duration, skipped: reason });
  if (!want.silence && !want.fillers) return nothing('');
  if (!ws.length) return nothing('No speech found');
  // 1) speech: each word plus padding (fillers off → keep everything between the first and last word, silences only)
  let spans = want.fillers ? ws.map((w) => [Math.max(0, w.start - o.pad), Math.min(duration, w.end + o.pad)])
    : [[Math.max(0, ws[0].start - o.lead - o.pad), Math.min(duration, ws[ws.length - 1].end + o.pad)]];
  // Whisper's word ends run early (and starts a bit late): snap each edge to where the audio actually goes quiet.
  const sil = (silences || []).slice().sort((x, y) => x.start - y.start);
  spans = spans.map(([a, b]) => {
    const after = sil.find((s) => s.start >= b - 0.05 && s.start <= b + o.snapEnd);
    const before = sil.filter((s) => s.end <= a + 0.05 && s.end >= a - o.snapStart).pop();
    return [before ? Math.min(a, Math.max(0, before.end - 0.04)) : a, after ? Math.max(b, Math.min(duration, after.start + 0.06)) : Math.min(duration, b + 0.1)];
  });
  spans = merge(spans, o.joinGap);
  // 2) word timestamps can stretch across a pause: take long silences back out (leave a short natural pause each side)
  if (want.silence) {
    for (const s of silences || []) {
      if (s.end - s.start < o.maxPause) continue;
      const a = s.start + o.keepPause / 2, b = s.end - o.keepPause / 2;
      if (b > a) spans = subtract(spans, a, b);
    }
  } else {
    // fillers only: put the silences back so pauses stay as filmed (only voiced stretches without words are cut)
    const gaps = []; for (let i = 1; i < spans.length; i++) gaps.push([spans[i - 1][1], spans[i][0]]);
    for (const [a, b] of gaps) for (const s of silences || []) { const x = Math.max(a, s.start), y = Math.min(b, s.end); if (y - x > 0.05) spans.push([x, y]); }
    spans = merge(spans, 0.01);
  }
  // 3) never cut a long stretch of voice the transcript didn't catch (missed words, not a filler): fillers are short
  if (want.fillers) {
    const voiced = []; let t = 0;
    for (const s of sil) { if (s.start > t) voiced.push([t, s.start]); t = Math.max(t, s.end); }
    if (duration > t) voiced.push([t, duration]);
    for (const [va, vb] of voiced) {
      let x = va;
      for (const [a, b] of spans.filter(([a, b]) => b > va && a < vb).sort((p, q) => p[0] - q[0])) {
        if (a - x > o.maxFiller) spans.push([x, a]);
        x = Math.max(x, b);
      }
      if (vb - x > o.maxFiller) spans.push([x, vb]);
    }
    spans = merge(spans, 0.01);
  }
  spans = spans.filter(([a, b]) => b - a >= 0.08);
  if (!spans.length) return nothing('No speech found');
  if (spans[0][0] > 0 && spans[0][0] < o.lead) spans[0][0] = 0;
  const outSeconds = spans.reduce((t, [a, b]) => t + (b - a), 0);
  const cutSeconds = duration - outSeconds;
  if (cutSeconds / duration > o.maxCutShare) return nothing(`Would cut ${Math.round(100 * cutSeconds / duration)}% — left as filmed`);
  return { keep: spans.map(([a, b]) => [round(a), round(b)]), bleep: bleep.map(([a, b]) => [round(a), round(b)]), bleepWords, cutSeconds: round(cutSeconds), outSeconds: round(outSeconds) };
}
const round = (x) => Math.round(x * 1000) / 1000;
function merge(spans, gap) {
  const s = spans.slice().sort((a, b) => a[0] - b[0]); const out = [];
  for (const [a, b] of s) { const l = out[out.length - 1]; if (l && a - l[1] <= gap) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
}
function subtract(spans, a, b) {
  const out = [];
  for (const [x, y] of spans) { if (y <= a || x >= b) { out.push([x, y]); continue; } if (x < a) out.push([x, a]); if (y > b) out.push([b, y]); }
  return out;
}

function parseSilences(stderr) {
  const out = []; let start = null;
  for (const line of stderr.split('\n')) {
    const a = line.match(/silence_start: (-?[\d.]+)/); if (a) start = Math.max(0, Number(a[1]));
    const b = line.match(/silence_end: ([\d.]+)/); if (b && start != null) { out.push({ start, end: Number(b[1]) }); start = null; }
  }
  return out;
}
async function probe(file) {
  const { stderr } = await run(['-hide_banner', '-i', file], {}).catch((e) => ({ stderr: e.stderr || '' }));
  const d = stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const v = stderr.match(/Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})/);
  return { duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0, hasVideo: !!v, w: v ? Number(v[1]) : 0, h: v ? Number(v[2]) : 0, hasAudio: /Audio:/.test(stderr) };
}

/** Transcribe in a separate process so the model's memory never touches the web server. */
function transcribe(f32Path, chunksPath) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, 'asr-worker.mjs'), [f32Path, chunksPath], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: ['--max-old-space-size=300'] });
    let err = ''; child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), 40 * 60 * 1000);
    child.on('message', (m) => { if (m && m.words) resolve(m); else if (m && m.error) reject(new Error(m.error)); });
    child.on('exit', (code) => { clearTimeout(timer); if (code) reject(new Error('speech recognition stopped (' + code + ') ' + err.slice(-300))); });
  });
}

/** Build the cleaned file from the plan: select kept stretches, bleep swear words. */
async function render(input, output, p, info) {
  const between = (list) => list.map(([a, b]) => `between(t,${a},${b})`).join('+');
  const keepExpr = between(p.keep);
  const parts = []; const maps = [];
  if (info.hasVideo) {
    const scale = info.h > 1080 ? ',scale=-2:1080' : '';
    parts.push(`[0:v]select='${keepExpr}',setpts=N/FRAME_RATE/TB${scale},format=yuv420p[v]`); maps.push('-map', '[v]');
  }
  if (info.hasAudio) {
    if (p.bleep.length) {
      const be = between(p.bleep);
      parts.push(`[0:a]aresample=48000,volume=enable='${be}':volume=0[am]`);
      parts.push(`sine=f=1000:r=48000:d=${Math.ceil(info.duration + 1)},volume=0.22,volume=enable='not(${be})':volume=0[tone]`);
      parts.push(`[am][tone]amix=inputs=2:duration=first:normalize=0[ab]`);
      parts.push(`[ab]aselect='${keepExpr}',asetpts=N/SR/TB[a]`);
    } else parts.push(`[0:a]aresample=48000,aselect='${keepExpr}',asetpts=N/SR/TB[a]`);
    maps.push('-map', '[a]');
  }
  const script = output + '.filter';
  await fs.promises.writeFile(script, parts.join(';\n'));
  try {
    await run(['-v', 'error', '-y', '-i', input, '-filter_complex_script', script, ...maps,
      '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2', '-x264-params', 'rc-lookahead=10', '-crf', '22', '-r', '30', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output]);
  } finally { await fs.promises.unlink(script).catch(() => {}); }
}

/** Clean one video file. Returns {plan, words, silences, info, outFile|null}. */
async function cleanFile(input, opts = {}, deps = {}) {
  const info = await probe(input);
  if (!info.duration || !info.hasAudio) return { info, plan: { skipped: info.hasAudio ? 'Could not read the video' : 'No sound in the video', keep: [], bleep: [], bleepWords: [] }, outFile: null };
  const tmp = path.join(config.mediaDir, `.cl-${randomId(10)}`);
  try {
    await run(['-v', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', tmp + '.f32']);
    const sil = await run(['-hide_banner', '-nostats', '-i', input, '-vn', '-af', 'silencedetect=noise=-34dB:d=0.4', '-f', 'null', '-']);
    const silences = parseSilences(sil.stderr);
    await fs.promises.writeFile(tmp + '.json', JSON.stringify(chunksAtPauses(silences, info.duration)));
    const { words } = await (deps.transcribe || transcribe)(tmp + '.f32', tmp + '.json');
    const p = plan(words, silences, info.duration, opts);
    if (p.skipped || (!p.cutSeconds && !p.bleep.length)) return { info, plan: p, words, silences, outFile: null };
    const out = tmp + '.mp4';
    await render(input, out, p, info);
    return { info, plan: p, words, silences, outFile: out };
  } finally { await fs.promises.unlink(tmp + '.f32').catch(() => {}); await fs.promises.unlink(tmp + '.json').catch(() => {}); }
}

/** Pieces of at most `max` seconds, split in the middle of pauses, so each piece is transcribed whole (Whisper's own
 *  30-second chunking dropped most words on a 4-minute test). Long talk with no pause is split hard. */
function chunksAtPauses(silences, duration, max = 25) {
  const cuts = (silences || []).filter((s) => s.end - s.start >= 0.25).map((s) => (s.start + s.end) / 2).filter((c) => c > 0 && c < duration);
  const out = []; let a = 0;
  while (duration - a > max) {
    const options = cuts.filter((c) => c > a + 5 && c <= a + max);
    const b = options.length ? options[options.length - 1] : a + max;
    out.push([round(a), round(b)]); a = b;
  }
  out.push([round(a), round(duration)]);
  return out;
}

/* Memory the server may use (container limit). Whisper + the video re-encode need ~600 MB on top of the web app, so cleanup
   only runs on a server with at least MIN_MB (Render "Standard", 2 GB). On the 512 MB starter plan it crashed the server. */
const MIN_MB = Number(process.env.CLEAN_MIN_MEMORY_MB || 1500);
function memoryMB() {
  for (const f of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try { const v = fs.readFileSync(f, 'utf8').trim(); if (/^\d+$/.test(v) && Number(v) < 1e15) return Math.round(Number(v) / 1048576); } catch {}
  }
  return Math.round(require('os').totalmem() / 1048576);
}
const canRun = () => memoryMB() >= MIN_MB;

/* ---------- jobs (one at a time; the box is small) ---------- */
let busy = false;
async function enqueue(mediaId, opts, who) {
  const row = await db.one(`INSERT INTO clean_jobs(media_id, opts, requested_by) VALUES($1,$2,$3) RETURNING id, status`, [mediaId, JSON.stringify(opts || {}), String(who || '').slice(0, 80)]);
  setImmediate(pump);
  return row;
}
async function pump() {
  if (busy || !canRun()) return; busy = true;
  try {
    for (;;) {
      const job = await db.one(`UPDATE clean_jobs SET status='working', started_at=now() WHERE id=(SELECT id FROM clean_jobs WHERE status='queued' ORDER BY id LIMIT 1) RETURNING *`);
      if (!job) break;
      try {
        const m = await db.one(`SELECT id, path, filename, uploaded_by FROM media WHERE id=$1 AND kind='video'`, [job.media_id]);
        if (!m) throw new Error('video not found');
        const r = await cleanFile(path.join(config.mediaDir, path.basename(m.path)), job.opts || {});
        let outId = null;
        if (r.outFile) {
          const name = `${Date.now()}-${randomId(8)}.mp4`;
          await fs.promises.rename(r.outFile, path.join(config.mediaDir, name));
          const size = (await fs.promises.stat(path.join(config.mediaDir, name))).size;
          const nm = String(m.filename || 'video').replace(/\.[a-z0-9]+$/i, '') + ' (cleaned).mp4';
          outId = (await db.one(`INSERT INTO media(kind,filename,mime,size,path,uploaded_by) VALUES('video',$1,'video/mp4',$2,$3,$4) RETURNING id`, [nm, size, name, m.uploaded_by])).id;
        }
        const result = { before: round(r.info.duration), after: r.plan.outSeconds != null && r.outFile ? r.plan.outSeconds : round(r.info.duration),
          cut: r.outFile ? r.plan.cutSeconds : 0, cuts: Math.max(0, (r.plan.keep || []).length - 1), bleeped: r.plan.bleepWords || [], skipped: r.plan.skipped || (!r.outFile ? 'Nothing to clean' : ''),
          transcript: (r.words || []).map((w) => w.text).join('').trim().slice(0, 20000) };
        await db.query(`UPDATE clean_jobs SET status='done', out_media_id=$2, result=$3, finished_at=now() WHERE id=$1`, [job.id, outId, JSON.stringify(result)]);
        // A video already published from this file plays the cleaned one from now on (switch back: useVersion).
        if (outId) { await db.query(`UPDATE videos SET media_id=$2 WHERE media_id=$1`, [job.media_id, outId]);
          await db.query(`UPDATE tip_submissions SET media_id=$2 WHERE media_id=$1`, [job.media_id, outId]); }
      } catch (e) {
        await db.query(`UPDATE clean_jobs SET status='failed', error=$2, finished_at=now() WHERE id=$1`, [job.id, String(e.message || e).slice(0, 500)]);
      }
    }
  } finally { busy = false; }
}
/** Boot: jobs cut off by a restart go back in the queue. */
// A job that was running when the server restarted is NOT retried: if it ran the box out of memory, retrying restarts the server
// again and again (seen Dec 27 2026 on the 512 MB starter plan).
async function resume() { await db.query(`UPDATE clean_jobs SET status='failed', error='Stopped by a server restart (not enough memory on the video server)', finished_at=now() WHERE status='working'`).catch(() => {}); setImmediate(pump); }

/** Point published videos at the original or the cleaned file of a finished job. */
async function useVersion(jobId, which) {
  const j = await db.one(`SELECT media_id, out_media_id FROM clean_jobs WHERE id=$1 AND status='done'`, [jobId]);
  if (!j || !j.out_media_id) return null;
  const [from, to] = which === 'original' ? [j.out_media_id, j.media_id] : [j.media_id, j.out_media_id];
  const r = await db.query(`UPDATE videos SET media_id=$2 WHERE media_id=$1`, [from, to]);
  return { media_id: to, videos: r.rowCount };
}
module.exports = { memoryMB, canRun, MIN_MB, useVersion, plan, isSwear, parseSilences, chunksAtPauses, cleanFile, enqueue, pump, resume, SWEARS };
