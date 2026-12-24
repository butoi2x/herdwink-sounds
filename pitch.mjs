import { PitchDetector } from 'pitchy';
import { RATE } from './audio.mjs';

/** The note really heard, as a fractional note number, or null when it is not clear. */
export function heardNote(x) {
  const SIZE = 8192;
  const n = x.length / 2;
  if (n < SIZE + 2400) return null;
  const d = PitchDetector.forFloat32Array(SIZE);
  const found = [];
  for (let k = 0; k < 7; k++) {
    const at = Math.floor(2400 + ((Math.min(n, RATE * 2) - SIZE - 2400) * k) / 7);
    if (at < 0 || at + SIZE > n) continue;
    const mono = Float32Array.from({ length: SIZE }, (_, i) => x[2 * (at + i)] + x[2 * (at + i) + 1]);
    const [hz, clarity] = d.findPitch(mono, RATE);
    if (clarity > 0.92 && hz > 25 && hz < 5000) found.push(69 + 12 * Math.log2(hz / 440));
  }
  if (found.length < 3) return null;
  found.sort((a, b) => a - b);
  const mid = found[found.length >> 1];
  return found.filter((v) => Math.abs(v - mid) < 0.3).length >= found.length * 0.6 ? mid : null;
}
/**
 * Compares the notes in the file names with what is heard. Some libraries count octaves differently, so a shared
 * octave shift is applied. `agree` is false when the names cannot be trusted.
 */
export function checkNotes(files) {
  const off = files.filter((f) => f.heard !== null).map((f) => f.heard - f.note);
  if (off.length < 3) return { shift: 0, agree: true, checked: off.length };
  const votes = new Map();
  for (const o of off) votes.set(Math.round(o / 12) * 12, (votes.get(Math.round(o / 12) * 12) ?? 0) + (Math.abs(o - Math.round(o / 12) * 12) < 0.8 ? 1 : 0));
  const [shift, n] = [...votes].sort((a, b) => b[1] - a[1])[0];
  // Bells and bars ring at many pitches, so detection may miss; half must still agree.
  return { shift: n >= off.length / 2 ? shift : 0, agree: n >= off.length / 2, checked: off.length };
}
