/** Checks and converts one recording with ffmpeg. */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RATE = 48000;
/** Raise when conversion changes, so old results are made again. */
export const RECIPE = 1;
const MAX_FILE = 25 * 1024 * 1024;

function ffmpeg(args, input) {
  return new Promise((ok, no) => {
    // "file:" and the protocol list keep a strange file from making ffmpeg open anything else.
    const p = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', ...args]);
    const out = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 120_000);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-400)));
    p.stdin.on('error', () => {});
    p.on('error', no).on('close', (c) => (clearTimeout(timer), c ? no(new Error(err.trim() || 'could not be read')) : ok(Buffer.concat(out))));
    p.stdin.end(input);
  });
}
/** Two channels of floats at 48 kHz. */
export async function decode(file) {
  const raw = await ffmpeg(['-i', `file:${file}`, '-map', '0:a:0', '-t', '600', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-c:a', 'pcm_f32le', 'pipe:1']);
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~7)));
}
export function measure(x) {
  let peak = 0;
  let side = 0;
  for (let i = 0; i < x.length; i += 2) {
    const a = Math.abs(x[i]);
    const b = Math.abs(x[i + 1]);
    if (!(a < 1e3 && b < 1e3)) return { peak: NaN, mono: false };
    peak = Math.max(peak, a, b);
    side = Math.max(side, Math.abs(x[i] - x[i + 1]));
  }
  return { peak, mono: side < peak * 0.002 };
}
export function peaks(x, bins = 60) {
  const n = x.length / 2;
  const out = Array.from({ length: bins }, () => 0);
  for (let i = 0; i < n; i++) {
    const b = Math.min(bins - 1, Math.floor((i * bins) / n));
    out[b] = Math.max(out[b], Math.abs(x[2 * i]), Math.abs(x[2 * i + 1]));
  }
  const top = Math.max(1e-9, ...out);
  return out.map((v) => Math.round((v / top) * 99));
}
/** From the first clear sound to where it has died away, at most `seconds`, with a short fade at a cut. */
function trim(x, peak, seconds) {
  const quiet = peak * 0.004;
  let a = 0;
  while (a < x.length && Math.abs(x[a]) < peak * 0.02) a++;
  let b = x.length;
  while (b > a && Math.abs(x[b - 1]) < quiet) b--;
  a = Math.max(0, (a >> 1) - 144);
  b = Math.min(x.length / 2, (b >> 1) + 480, a + seconds * RATE);
  const out = x.slice(a * 2, b * 2);
  const fade = Math.min(out.length >> 1, b < x.length / 2 ? 2400 : 240);
  for (let i = 0; i < fade; i++) for (const c of [0, 1]) out[out.length - 2 * (i + 1) + c] *= i / fade;
  return out;
}
/**
 * One original -> one file named after its own fingerprint in `dir`.
 * `loop`: lossless, never trimmed, and the finished file is opened again to prove it has the same length.
 */
export async function convert(file, dir, { loop, seconds = 8 }) {
  let x = await decode(file);
  if (x.length < 2 * 240) throw new Error('is empty');
  if (x.length >= 2 * RATE * 599) throw new Error('is longer than ten minutes');
  let m = measure(x);
  if (!(m.peak > 0.0005)) throw new Error(Number.isNaN(m.peak) ? 'has broken audio' : 'is silent');
  if (!loop) x = trim(x, m.peak, seconds);
  let gain = 1;
  // Loops and hits come from hundreds of people: bring the very quiet ones up and stop clipping. Notes keep their level.
  if (loop && (m.peak > 0.97 || m.peak < 0.35)) gain = 0.89 / m.peak;
  if (!loop && m.peak > 0.97) gain = 0.97 / m.peak;
  if (gain !== 1) x = x.map((v) => v * gain);
  const channels = m.mono ? 1 : 2;
  const input = ['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0', '-ac', String(channels), '-map_metadata', '-1', '-bitexact'];
  const data = await ffmpeg([...input, ...(loop ? ['-c:a', 'flac', '-sample_fmt', 's16', '-compression_level', '8', '-f', 'flac'] : ['-c:a', 'libmp3lame', '-q:a', '4', '-f', 'mp3']), 'pipe:1'], Buffer.from(x.buffer, x.byteOffset, x.byteLength));
  if (data.length > MAX_FILE) throw new Error('is too large even after compression');
  const sha = createHash('sha256').update(data).digest('hex');
  const name = `${sha.slice(0, 24)}.${loop ? 'flac' : 'mp3'}`;
  mkdirSync(dir, { recursive: true });
  const to = join(dir, name);
  if (!existsSync(to)) {
    writeFileSync(`${to}.part`, data);
    renameSync(`${to}.part`, to);
  }
  const frames = x.length / 2;
  if (loop && (await decode(to)).length / 2 !== frames) throw new Error('changed length while being compressed');
  return { file: name, sha256: sha, bytes: data.length, frames, seconds: Math.round((frames / RATE) * 1000) / 1000, channels, peak: Math.round(m.peak * gain * 1000) / 1000, peaks: peaks(x), pcm: x };
}
export const fileSha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
