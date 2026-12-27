// Speech recognition in its own process (see clean.js): Whisper base.en with word timestamps, run on the CPU.
// The model (~80 MB) downloads once from Hugging Face into MODELS_DIR (on Render, the media disk), or is read from
// ASR_MODEL_DIR with no download (tests / offline).
import fs from 'fs';
import path from 'path';

const MODEL = process.env.ASR_MODEL || 'onnx-community/whisper-base.en_timestamped';
try {
  const { pipeline, env } = await import('@huggingface/transformers');
  if (process.env.ASR_MODEL_DIR) { env.localModelPath = process.env.ASR_MODEL_DIR; env.allowRemoteModels = false; }
  else env.cacheDir = process.env.MODELS_DIR || (process.env.RENDER ? '/var/data/models' : path.join(process.cwd(), 'models'));
  // lean ONNX settings: ~590 MB peak instead of ~1 GB for base.en (measured Dec 27 2026), a little slower
  const asr = await pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8', session_options: { enableCpuMemArena: false, enableMemPattern: false, intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential' } });
  const buf = fs.readFileSync(process.argv[2]);
  const audio = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
  const pieces = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : [[0, audio.length / 16000]];
  const words = [];
  for (const [a, b] of pieces) {
    const part = audio.subarray(Math.floor(a * 16000), Math.min(audio.length, Math.ceil(b * 16000)));
    if (part.length < 1600) continue;
    const r = await asr(part, { return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5 });
    for (const c of r.chunks || []) {
      const s = c.timestamp[0], e = c.timestamp[1] == null ? s + 0.3 : c.timestamp[1];
      if (s == null) continue;
      words.push({ text: c.text, start: a + s, end: a + Math.min(e, (part.length / 16000)) });
    }
  }
  process.send({ words, text: words.map((w) => w.text).join('') });
} catch (e) {
  process.send({ error: String(e && e.message || e).slice(0, 400) });
}
setTimeout(() => process.exit(0), 50);
