/** Turns the records of converted files into what the studio reads: one list, waveform blocks, instruments, and the source record. */
import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeLoop, checkTempo, familyOf, groupFiles, groupName, hitCategory, idOf, isHeld, micRank, nameFromFile, padFor, uniqueNames } from './names.mjs';
import { checkNotes } from './pitch.mjs';
import { RECIPE } from './audio.mjs';

const BLOCK = 100;
const LIMIT_FILES = 20_000;
const text = (dir, name, data) => {
  const s = JSON.stringify(data);
  if (s.length > 24e6) throw new Error(`${name} is too large to publish`);
  writeFileSync(join(dir, name), s);
};
const level = (peak) => Math.round(Math.min(8, 0.4 / Math.max(peak, 0.01)) * 1000) / 1000;

/** `records`: { id, lib, path, file, note, heard, peak, ... }. Returns counts; writes everything into `out`. */
export function build({ libraries, records, held, blocked, audio, out }) {
  rmSync(out, { recursive: true, force: true });
  for (const d of ['a', 'p', 'i']) mkdirSync(join(out, d), { recursive: true });
  const gone = new Set(blocked);
  const live = records.filter((r) => !gone.has(r.id) && !gone.has(`${r.lib}/*`));
  const packs = new Map();
  const sounds = [];
  const instruments = [];
  const problems = held.filter((h) => !gone.has(h.id));
  const pack = (id, p) => (packs.has(id) || packs.set(id, { id, ...p }), id);

  for (const lib of libraries) {
    const mine = live.filter((r) => r.lib === lib.id);
    if (lib.kind === 'loops') {
      for (const r of mine) {
        const d = describeLoop(r.meta);
        const t = checkTempo(r.seconds, r.meta.annotations?.bpm);
        sounds.push({ r, id: r.id, name: d.name, pack: pack(`${lib.id}-${idOf(d.style)}`, { name: `Community: ${d.style}`, genre: d.style, about: lib.about, bpm: 0 }), category: d.category, tags: d.tags, ...t, key: d.key, loop: 1 });
      }
      continue;
    }
    const by = new Map(mine.map((r) => [r.path, r]));
    const { instruments: groups, hits } = groupFiles([...by.keys()]);
    const strongest = (files) => Math.max(...files.map((f) => f.strength ?? 0));
    for (const g of groups) {
      // The small noises of keys coming up are kept with the others, but nobody wants to play them as an instrument.
      if (/\brel(eases?)?\b/i.test(`${g.folder} ${g.style}`.replace(/[/_]/g, ' '))) continue;
      const files = g.files.map((f) => ({ ...f, note: f.note, r: by.get(f.path), heard: by.get(f.path).heard ?? null }));
      const { shift, agree } = checkNotes(files);
      const name = lib.labels?.[g.folder] ?? groupName(g.folder, g.style, g.mic);
      if (!agree) {
        problems.push({ id: `${lib.id}/${idOf(g.key)}`, reason: 'the notes in the file names do not match what is heard', name, files: files.length });
        continue;
      }
      const strengths = [...new Set(files.map((f) => f.strength ?? 0))].sort((a, b) => a - b);
      const layers = strengths.map((s) => {
        const notes = new Map();
        for (const f of files.filter((x) => (x.strength ?? 0) === s).sort((a, b) => a.repeat - b.repeat)) {
          const pitch = f.note + shift;
          const cents = f.heard === null ? 0 : Math.round((f.heard - pitch) * 100);
          if (!notes.has(pitch)) notes.set(pitch, [pitch, Math.abs(cents) < 60 ? cents : 0, f.r.file, f.r.peak]);
        }
        const list = [...notes.values()].sort((a, b) => a[0] - b[0]);
        const mid = list.map((n) => n[3]).sort((a, b) => a - b)[list.length >> 1];
        return { level: level(mid), notes: list.map((n) => n.slice(0, 3)) };
      }).filter((l) => l.notes.length >= 4 || strengths.length === 1);
      if (!layers.length) continue;
      const lows = layers.at(-1).notes.map((n) => n[0]);
      const middle = lows[lows.length >> 1];
      instruments.push({ id: `${lib.id}/${idOf(`${g.folder.split('/').slice(-2).join(' ')} ${g.style} ${g.mic ?? ''}`)}`, name, category: lib.family ?? familyOf(g.folder), description: `${lib.name}, ${files.length} recordings`, octave: Math.max(-2, Math.min(2, Math.round((middle - 60) / 12))), held: isHeld(`${g.folder} ${g.style}`) ? 1 : 0, drum: 0, data: { layers } });
    }
    // Kits: one per microphone.
    const kits = new Map();
    for (const h of hits) {
      const loudest = strongest(h.files);
      const best = h.files.filter((f) => (f.strength ?? 0) === loudest).sort((a, b) => a.repeat - b.repeat)[0];
      const r = by.get(best.path);
      // Some file names are codes, so the library says what its folders hold.
      const label = lib.labels?.[h.folder] ?? (lib.nameFromFile ? nameFromFile(h.style) : null);
      const what = `${h.folder} ${lib.labels ? label : h.style}`.replaceAll('/', ' ');
      if (lib.kit) {
        const mic = h.folder.split('/')[1];
        const pads = padFor(h.style.replaceAll('_', ' '));
        if (pads.length) {
          const kit = kits.get(mic) ?? new Map();
          kits.set(mic, kit);
          for (const p of pads) if (!kit.has(p)) kit.set(p, [p, p === 47 ? -300 : 0, r.file, r.peak]);
        }
      }
      sounds.push({ r, id: r.id, name: label || groupName(h.folder, h.style, h.mic), pack: pack(lib.id, { name: lib.name, genre: lib.genre, about: lib.about, bpm: 0 }), category: hitCategory(what), tags: [...new Set(what.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3))].slice(0, 6), bpm: null, bars: null, key: null, loop: 0, rank: micRank(h.mic) });
    }
    const set = Object.entries(lib.pads ?? {}).flatMap(([pad, path]) => (by.has(path) ? [[Number(pad), 0, by.get(path).file, by.get(path).peak]] : []));
    if (set.length >= 5) {
      const top = Math.max(...set.map((n) => n[3]));
      instruments.push({ id: `${lib.id}/kit`, name: lib.kitName, category: 'Drums', description: lib.name, octave: 0, held: 0, drum: 1, data: { layers: [{ level: Math.min(4, 0.6 / top), notes: set.map((n) => n.slice(0, 3)) }] } });
    }
    for (const [mic, kit] of kits) {
      const list = [...kit.values()].sort((a, b) => a[0] - b[0]);
      if (list.length < 5) continue;
      const top = Math.max(...list.map((n) => n[3]));
      instruments.push({ id: `${lib.id}/kit-${idOf(mic)}`, name: groupName(`Samples/${mic}/Recorded kit`, '', null), category: 'Drums', description: `${lib.name}: a real kit, one microphone position`, octave: 0, held: 0, drum: 1, data: { layers: [{ level: Math.min(4, 0.6 / top), notes: list.map((n) => n.slice(0, 3)) }] } });
    }
  }
  uniqueNames(sounds);
  uniqueNames(instruments);
  const ids = new Set();
  for (const i of instruments) {
    for (let n = 2, was = i.id; ids.has(i.id); n++) i.id = `${was}-${n}`;
    ids.add(i.id);
  }

  // Everything that was converted is published, also repeats and extra strengths, so nothing has to be fetched twice.
  const files = new Set(live.map((r) => r.file));
  for (const f of files) if (!existsSync(join(audio, f))) throw new Error(`${f} is missing`);
  for (const f of files) {
    try {
      linkSync(join(audio, f), join(out, 'a', f));
    } catch {
      copyFileSync(join(audio, f), join(out, 'a', f));
    }
  }
  const FIELDS = ['id', 'name', 'pack', 'category', 'tags', 'bpm', 'bars', 'key', 'loop', 'seconds', 'frames', 'channels', 'file'];
  const packIds = [...packs.keys()];
  const rows = sounds.map((s) => [s.id, s.name, packIds.indexOf(s.pack), s.category, s.tags, s.bpm, s.bars, s.key ? [s.key.tonic, s.key.scale] : null, s.loop, s.r.seconds, s.r.frames, s.r.channels, s.r.file]);
  for (let b = 0; b * BLOCK < sounds.length; b++) text(out, `p/${b}.json`, sounds.slice(b * BLOCK, (b + 1) * BLOCK).map((s) => s.r.peaks));
  for (const i of instruments) {
    i.file = `${idOf(i.id)}.json`;
    text(join(out, 'i'), i.file, i.data);
  }
  text(out, 'library.json', { version: 1, recordings: live.length, block: BLOCK, fields: FIELDS, packs: [...packs.values()], sounds: rows, instruments: instruments.map(({ data, ...i }) => (void data, i)) });
  for (const lib of libraries)
    text(out, `sources-${lib.id}.json`, live.filter((r) => r.lib === lib.id).map((r) => ({ id: r.id, library: lib.name, version: lib.commit ?? lib.doi, path: r.path, author: r.meta?.username ?? lib.author, page: r.page, licence: 'CC0-1.0', original: r.original, file: r.file, sha256: r.sha256, name: r.meta?.name, tags: r.meta?.tags, recipe: RECIPE })));
  text(out, 'held.json', problems);
  writeFileSync(join(out, '_headers'), "/*\n  Access-Control-Allow-Origin: *\n  X-Content-Type-Options: nosniff\n  Cache-Control: no-cache\n  Content-Security-Policy: default-src 'none'\n/a/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n");
  const total = files.size + Math.ceil(sounds.length / BLOCK) + instruments.length + libraries.length + 3;
  if (total > LIMIT_FILES) throw new Error(`${total} files: more than Cloudflare's free ${LIMIT_FILES}.`);
  return { recordings: live.length, files: total, rows: rows.length, loops: sounds.filter((s) => s.loop).length, instruments: instruments.length, held: problems.length, bytes: live.reduce((n, r) => n + r.bytes, 0) };
}
