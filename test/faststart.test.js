'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-'));
process.env.MEDIA_DIR = dir;
const media = require('../src/media');
const bin = (() => { try { return require('ffmpeg-static'); } catch { return 'ffmpeg'; } })();

function make(name, flags) {
  const out = path.join(dir, name);
  execFileSync(bin, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', ...flags, out]);
  return name;
}

test('fragmented MP4 (Safari recording) is rewritten to play at once', async () => {
  const n = make('frag.mp4', ['-movflags', 'frag_keyframe+empty_moov']);
  assert.strictEqual(await media.needsFaststart(path.join(dir, n)), true);
  const r = await media.faststart(n);
  assert.strictEqual(r.changed, true);
  assert.strictEqual(await media.needsFaststart(path.join(dir, n)), false);
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(dir, n)]).toString());
  assert.ok(dur > 2.5 && dur < 3.5, 'duration kept: ' + dur);
});

test('index-at-end MP4 is fixed; already good MP4 is left alone', async () => {
  const end = make('end.mp4', []);
  // plain ffmpeg output puts moov at the end
  assert.strictEqual(await media.needsFaststart(path.join(dir, end)), true);
  assert.strictEqual((await media.faststart(end)).changed, true);
  const good = make('good.mp4', ['-movflags', '+faststart']);
  const before = fs.statSync(path.join(dir, good)).mtimeMs;
  assert.strictEqual((await media.faststart(good)).changed, false);
  assert.strictEqual(fs.statSync(path.join(dir, good)).mtimeMs, before);
});

test('a broken file is kept as it was', async () => {
  fs.writeFileSync(path.join(dir, 'bad.mp4'), Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('ftypisom'), Buffer.alloc(4), Buffer.from([0, 0, 0, 16]), Buffer.from('mdat'), Buffer.alloc(8)]));
  const r = await media.faststart('bad.mp4');
  assert.strictEqual(r.changed, false);
  assert.ok(fs.existsSync(path.join(dir, 'bad.mp4')));
});
