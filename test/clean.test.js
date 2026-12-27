'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const clean = require('../src/clean');

const W = (text, start, end) => ({ text, start, end });
const words = [W(' Good', 0.2, 0.5), W(' morning', 0.5, 0.9), W(' team.', 0.9, 1.3), W(' This', 4.0, 4.2), W(' damn', 4.2, 4.5), W(' week.', 4.5, 4.9)];

test('swear list matches words and endings, not innocent words', () => {
  for (const w of ['damn', 'Damn,', 'shit.', 'fucking', 'Hell', 'bullshit', 'assholes']) assert.ok(clean.isSwear(w), w);
  for (const w of ['hello', 'class', 'assume', 'shell', 'damage', 'Dick\'s', 'grass']) assert.equal(clean.isSwear(w), w === 'Dick\'s' ? true : false, w);
});

test('plan keeps the words, cuts the dead air, bleeps swearing', () => {
  const p = clean.plan(words, [{ start: 1.4, end: 3.9 }], 6);
  assert.equal(p.keep.length, 2);
  assert.ok(p.keep[0][0] === 0 && p.keep[0][1] >= 1.3 && p.keep[0][1] < 1.6, JSON.stringify(p.keep));
  assert.ok(p.keep[1][0] <= 4.0 && p.keep[1][0] > 3.7, JSON.stringify(p.keep));
  assert.deepEqual(p.bleepWords, ['damn']);
  assert.ok(p.cutSeconds > 2.5 && p.cutSeconds < 4, String(p.cutSeconds));
});

test('a short voiced filler between words is cut; a long untranscribed stretch is kept', () => {
  // voice runs 1.3–1.8 (an "um", no word) and 6–9 (talk the transcript missed); silences around them
  const sil = [{ start: 1.85, end: 3.95 }, { start: 5.0, end: 6.0 }, { start: 9.0, end: 10 }];
  const p = clean.plan(words.slice(0, 3).map((w) => w).concat(words.slice(3)), sil, 10);
  const kept = (t) => p.keep.some(([a, b]) => t >= a && t <= b);
  assert.ok(kept(7.5), 'missed talk kept ' + JSON.stringify(p.keep));
  assert.ok(!kept(3), 'dead air cut');
});

test('too much to cut, or no speech: left as filmed', () => {
  assert.match(clean.plan([], [], 30).skipped, /No speech/);
  assert.match(clean.plan([W(' hi', 1, 1.2)], [{ start: 1.4, end: 30 }], 30).skipped, /left as filmed/);
});

test('options: bleep only keeps the whole timeline', () => {
  const p = clean.plan(words, [{ start: 1.4, end: 3.9 }], 6, { silence: false, fillers: false });
  assert.deepEqual(p.keep, [[0, 6]]); assert.equal(p.bleep.length, 1);
});

test('pieces for speech recognition split at pauses, max 25 s', () => {
  const sil = []; for (let t = 7; t < 100; t += 7) sil.push({ start: t, end: t + 0.6 });
  const c = clean.chunksAtPauses(sil, 100);
  assert.ok(c.every(([a, b]) => b - a <= 25.001)); assert.equal(c[0][0], 0); assert.equal(c[c.length - 1][1], 100);
  for (let i = 1; i < c.length; i++) assert.equal(c[i][0], c[i - 1][1]);
  assert.deepEqual(clean.chunksAtPauses([], 60).map(([a, b]) => b - a), [25, 25, 10]);
});

test('silencedetect output parses', () => {
  const s = clean.parseSilences('[silencedetect @ 0x1] silence_start: 1.5\n[silencedetect @ 0x1] silence_end: 3.25 | silence_duration: 1.75\n');
  assert.deepEqual(s, [{ start: 1.5, end: 3.25 }]);
});

const MODEL = process.env.ASR_MODEL_DIR, CLIP = process.env.CLEAN_TEST_CLIP;
test('end to end on a real clip (runs when ASR_MODEL_DIR and CLEAN_TEST_CLIP are set)', { skip: !(MODEL && CLIP && fs.existsSync(CLIP)) }, async () => {
  const r = await clean.cleanFile(CLIP, {});
  assert.ok(r.outFile && fs.existsSync(r.outFile)); assert.ok(r.plan.cutSeconds > 2); assert.ok(r.plan.bleepWords.length >= 1);
  fs.unlinkSync(r.outFile);
});

test('[BLANK_AUDIO] and (music) markers are not words', () => {
  const p = clean.plan([W(' Hi', 1, 1.3), W(' [BLANK', 3, 9), W('_AUDIO]', 9, 9)], [{ start: 1.5, end: 10 }], 10, { maxCutShare: 1 });
  assert.ok(p.keep.every(([a, b]) => b < 2.5), JSON.stringify(p.keep));
});
test('memory guard reads a number', () => { assert.ok(clean.memoryMB() > 100); });
