/**
 * node run.mjs [--limit 10] [--only vcsl,vsco] [--work work] [--libraries libraries.json]
 * One library at a time: list, fetch, check, convert, delete the originals. Then builds `out/`.
 * Finished files are remembered in work/records, so a run that was cut short carries on where it stopped.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { convert, fileSha, RECIPE } from './audio.mjs';
import { build } from './build.mjs';
import { get, githubFetch, githubList, httpRange, saveTo, zipList, zipRead } from './fetch.mjs';
import { groupFiles, holdReason, idOf, isHeld, readName } from './names.mjs';
import { heardNote } from './pitch.mjs';

const { values: opt } = parseArgs({ options: { limit: { type: 'string' }, only: { type: 'string' }, work: { type: 'string', default: 'work' }, out: { type: 'string', default: 'out' }, libraries: { type: 'string' }, blocked: { type: 'string' } } });
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const config = json(opt.libraries ?? here('libraries.json'));
const blocked = json(opt.blocked ?? here('blocked.json'));
const work = resolve(opt.work);
const limit = opt.limit ? Number(opt.limit) : Infinity;
mkdirSync(join(work, 'records'), { recursive: true });
const audio = join(work, 'a');

/** Runs `job` over `list`, a few at a time. */
async function each(list, job, width = Math.min(4, availableParallelism())) {
  const queue = [...list];
  await Promise.all(Array.from({ length: width }, async () => {
    while (queue.length) await job(queue.shift());
  }));
}
/** A trial takes whole instruments, so there is something to play. */
function sample(files, lib) {
  if (files.length <= limit) return files;
  if (lib.kind === 'loops') return files.slice(0, limit);
  const { instruments, hits } = groupFiles(files.map((f) => f.path));
  const want = new Set([...instruments.toSorted((a, b) => a.files.length - b.files.length), ...hits].flatMap((g) => g.files.map((f) => f.path)).slice(0, limit));
  return files.filter((f) => want.has(f.path));
}

const all = [];
const held = [];
const chosen = (lib) => !opt.only || opt.only.split(',').includes(lib.id);
for (const lib of config) {
  const log = join(work, 'records', `${lib.id}.jsonl`);
  const seen = new Map();
  if (existsSync(log)) for (const line of readFileSync(log, 'utf8').split('\n')) {
    try {
      const r = JSON.parse(line);
      if (r.recipe === RECIPE && (r.failed || existsSync(join(audio, r.file)))) seen.set(r.path, r);
      if (r.retry) seen.delete(r.path);
    } catch { /* a line cut off by a stop */ }
  }
  // Publishing replaces the whole site, so libraries that are not in this run keep what they have.
  if (!chosen(lib)) {
    all.push(...[...seen.values()].filter((r) => !r.failed));
    continue;
  }
  const raw = join(work, 'raw', lib.id);
  rmSync(raw, { recursive: true, force: true });
  const note = (r) => {
    seen.set(r.path, r);
    appendFileSync(log, `${JSON.stringify(r)}\n`);
  };
  const failed = (f, reason, retry) => note({ id: f.id, lib: lib.id, path: f.path, failed: reason, retry, recipe: RECIPE });
  const one = async (f, local) => {
    try {
      const loop = lib.kind === 'loops';
      const { pcm, ...made } = await convert(local, audio, { loop, seconds: loop ? undefined : isHeld(f.path) ? 6 : 8 });
      const n = readName(f.path);
      const heard = loop ? null : heardNote(pcm);
      note({ id: f.id, lib: lib.id, path: f.path, page: f.page, original: fileSha(local), meta: f.meta, heard, recipe: RECIPE, ...made, ...(n.note === null ? {} : { note: n.note }) });
    } catch (e) {
      failed(f, String(e.message ?? e).split('\n')[0].replaceAll(work, '').slice(0, 200));
    }
    rmSync(local, { force: true });
  };

  let files;
  if (lib.repo) {
    files = sample((lib.list ? json(resolve(lib.list)) : await githubList(lib)), lib).map((f) => ({ ...f, id: `${lib.id}/${idOf(f.path.replace(/\.\w+$/, ''))}`, page: `https://github.com/${lib.repo}/blob/${lib.commit}/${f.path.split('/').map(encodeURIComponent).join('/')}` }));
    const todo = files.filter((f) => !seen.has(f.path));
    console.log(`${lib.id}: ${files.length} recordings, ${todo.length} to do`);
    if (todo.length) {
      const { good, bad } = await githubFetch(lib, todo, raw);
      for (const b of bad) failed(todo.find((f) => f.path === b.path), b.reason, true);
      let n = 0;
      await each(good, async (f) => {
        await one(f, f.local);
        if (++n % 250 === 0) console.log(`  ${n} of ${good.length}`);
      });
    }
  } else {
    const size = Number((await get(lib.url, { Range: 'bytes=0-0' })).headers.get('content-range')?.split('/')[1]);
    if (size !== lib.bytes) throw new Error(`${lib.id}: the file is not the one this job was written for`);
    const read = httpRange(lib.url, lib.pause);
    const zip = await zipList(read, size);
    let meta;
    await zipRead(read, size, zip.filter((z) => /(^|\/)metadata\.json$/.test(z.path) && !z.path.includes('__MACOSX')).slice(0, 1), (_, data) => (meta = data && JSON.parse(data.toString('utf8'))));
    if (!meta) throw new Error(`${lib.id}: its list could not be read`);
    const wavs = new Map(zip.filter((z) => /\.(wav|aiff?|flac)$/i.test(z.path) && !z.path.includes('__MACOSX')).map((z) => [/(?:^|\/)(\d+)[_.][^/]*$/.exec(z.path)?.[1], z]));
    files = [];
    for (const [id, m] of Object.entries(meta)) {
      if (!/publicdomain\/zero/.test(m.license) || !wavs.has(id)) continue;
      const why = holdReason(m);
      if (why && !(lib.approved ?? []).map(String).includes(id)) held.push({ id: `${lib.id}/${id}`, name: m.name, reason: why, page: `https://freesound.org/s/${id}/` });
      else files.push({ ...wavs.get(id), id: `${lib.id}/${id}`, meta: { id, name: m.name, tags: m.tags, username: m.username, annotations: m.annotations }, page: `https://freesound.org/s/${id}/` });
    }
    files = sample(files, lib);
    const todo = files.filter((f) => !seen.has(f.path));
    console.log(`${lib.id}: ${files.length} recordings, ${todo.length} to do, ${held.length} held back`);
    let n = 0;
    let waiting = [];
    const flush = async () => {
      await each(waiting, ([f, local]) => one(f, local));
      n += waiting.length;
      waiting = [];
    };
    await zipRead(read, size, todo, async (f, data) => {
      if (!data) return failed(f, 'arrived damaged', true);
      waiting.push([f, await saveTo(raw, `${f.id.split('/')[1]}.wav`, data)]);
      if (waiting.length >= 24) {
        await flush();
        if (n % 240 === 0) console.log(`  ${n} of ${todo.length}`);
      }
    });
    await flush();
  }
  rmSync(raw, { recursive: true, force: true });
  // Everything finished so far is published, also when this run was only a trial.
  const out = new Set(held.map((h) => h.id));
  for (const r of seen.values()) {
    if (r.failed) held.push({ id: r.id, name: r.path.split('/').pop(), reason: r.failed });
    else if (!out.has(r.id)) all.push(r);
  }
}
const report = build({ libraries: config.filter((l) => all.some((r) => r.lib === l.id)), records: all, held, blocked, audio, out: resolve(opt.out) });
console.log(JSON.stringify(report, null, 1));
writeFileSync(join(work, 'report.json'), JSON.stringify(report));
const expected = all.length + held.length;
if (!all.length || held.filter((h) => /damaged|missing/.test(h.reason)).length > expected * 0.02) throw new Error('Too many files did not arrive whole. Nothing should be published.');
