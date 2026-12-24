/** Gets the originals: whole fixed versions from GitHub, single files out of a remote zip. Every file is checked. */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { crc32, inflateRawSync } from 'node:zlib';

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** A few patient tries; a clear "no" (404) is final. */
export async function get(url, headers = {}) {
  for (let n = 0; ; n++) {
    const res = await fetch(url, { headers: { 'User-Agent': 'sound-library-builder/1', ...headers } }).catch((e) => ({ ok: false, status: 0, statusText: String(e) }));
    if (res.ok) return res;
    if (n === 4 || (res.status >= 400 && res.status < 500 && res.status !== 429)) throw new Error(`${url}: ${res.status} ${res.statusText}`);
    await wait(2000 * 2 ** n);
  }
}
/** Names come from other people; nothing may land outside `root`. */
export function inside(root, path) {
  const to = resolve(root, path);
  if (!to.startsWith(resolve(root) + sep)) throw new Error(`Unsafe path: ${path}`);
  return to;
}

// ---- GitHub ----

export async function githubList(lib) {
  const tree = await (await get(`${lib.api ?? 'https://api.github.com'}/repos/${lib.repo}/git/trees/${lib.commit}?recursive=1`)).json();
  if (tree.truncated) throw new Error(`${lib.id}: the file list is not complete`);
  return tree.tree.filter((t) => t.type === 'blob' && /\.(wav|flac|aiff?)$/i.test(t.path) && t.path.startsWith(lib.root ?? '') && !(lib.skip && new RegExp(lib.skip).test(t.path))).map((t) => ({ path: t.path, bytes: t.size, sha: t.sha }));
}
async function gitSha(file) {
  const h = createHash('sha1').update(`blob ${statSync(file).size}\0`);
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
/** Downloads the files into `dir`. Many: one archive. A few (the trial): one by one. Gives the ones that arrived whole. */
export async function githubFetch(lib, files, dir) {
  mkdirSync(dir, { recursive: true });
  if (files.length > (lib.oneByOne ?? 60)) {
    const tar = spawn('tar', ['-xz', '--strip-components=1', '-C', dir], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((ok, no) => tar.on('error', no).on('close', (c) => (c ? no(new Error(`tar: ${c}`)) : ok())));
    const res = await get(`${lib.archive ?? 'https://codeload.github.com'}/${lib.repo}/tar.gz/${lib.commit}`);
    // tar may be done before the padding at the end has arrived. Its own exit code counts, and every file is checked below.
    const sent = pipeline(Readable.fromWeb(res.body), tar.stdin).catch((e) => {
      if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e;
    });
    await Promise.all([sent, done]);
  } else for (const f of files) {
    const to = inside(dir, f.path);
    mkdirSync(dirname(to), { recursive: true });
    const url = `${lib.raw ?? 'https://raw.githubusercontent.com'}/${lib.repo}/${lib.commit}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
    await pipeline(Readable.fromWeb((await get(url)).body), createWriteStream(to));
  }
  const good = [];
  const bad = [];
  for (const f of files) {
    const local = inside(dir, f.path);
    if (existsSync(local) && (await gitSha(local)) === f.sha) good.push({ ...f, local });
    else bad.push({ path: f.path, reason: 'arrived damaged or missing' });
  }
  return { good, bad };
}

// ---- one file at a time out of a remote zip ----

/** `pause`: seconds between requests that the site asks for in its robots.txt. A refusal (403) ends the run; it is never worked around. */
export function httpRange(url, pause = 0) {
  let next = 0;
  return async (from, to) => {
    await wait(Math.max(0, next - Date.now()));
    next = Date.now() + pause * 1000;
    const res = await get(url, { Range: `bytes=${from}-${to - 1}` });
    if (res.status !== 206) throw new Error('This server does not give parts of a file.');
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length !== to - from) throw new Error('A part arrived incomplete.');
    return data;
  };
}
const big = (b, at) => Number(b.readBigUInt64LE(at));
/** The table of contents of a zip, also for zips over 4 GB. `read(from, to)` gives bytes. */
export async function zipList(read, size) {
  const tail = await read(Math.max(0, size - 66_000), size);
  const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('This is not a zip file.');
  let count = tail.readUInt16LE(end + 10);
  let length = tail.readUInt32LE(end + 12);
  let start = tail.readUInt32LE(end + 16);
  const loc = end - 20;
  if (loc >= 0 && tail.readUInt32LE(loc) === 0x07064b50) {
    const at = big(tail, loc + 8);
    const e = await read(at, at + 56);
    if (e.readUInt32LE(0) !== 0x06064b50) throw new Error('The table of contents is damaged.');
    [count, length, start] = [big(e, 32), big(e, 40), big(e, 48)];
  }
  const dir = await read(start, start + length);
  const out = [];
  for (let p = 0; p + 46 <= dir.length && out.length < count;) {
    if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error('The table of contents is damaged.');
    const [n, x, c] = [dir.readUInt16LE(p + 28), dir.readUInt16LE(p + 30), dir.readUInt16LE(p + 32)];
    const f = { path: dir.toString('utf8', p + 46, p + 46 + n), method: dir.readUInt16LE(p + 10), crc: dir.readUInt32LE(p + 16), packed: dir.readUInt32LE(p + 20), bytes: dir.readUInt32LE(p + 24), offset: dir.readUInt32LE(p + 42) };
    for (let q = p + 46 + n; q + 4 <= p + 46 + n + x; q += 4 + dir.readUInt16LE(q + 2)) {
      if (dir.readUInt16LE(q) !== 1) continue;
      let at = q + 4;
      for (const k of ['bytes', 'packed', 'offset']) if (f[k] === 0xffffffff) [f[k], at] = [big(dir, at), at + 8];
    }
    out.push(f);
    p += 46 + n + x + c;
  }
  if (out.length !== count) throw new Error('The table of contents is incomplete.');
  return out;
}
/** Reads the wanted files in large pieces instead of thousands of small requests. `each(file, data)`, data is null when damaged. */
export async function zipRead(read, size, files, each, piece = 256e6, gap = 16e6) {
  const HEAD = 30 + 2 * 1024; // the name and extra block in front of the data are small
  const todo = [...files].sort((a, b) => a.offset - b.offset);
  while (todo.length) {
    const run = [todo.shift()];
    const from = run[0].offset;
    let to = from + HEAD + run[0].packed;
    while (todo.length && todo[0].offset - to < gap && todo[0].offset + HEAD + todo[0].packed - from <= piece) {
      const f = todo.shift();
      run.push(f);
      to = f.offset + HEAD + f.packed;
    }
    const data = await read(from, Math.min(size, to));
    for (const f of run) {
      let out = null;
      try {
        const at = f.offset - from;
        if (data.readUInt32LE(at) === 0x04034b50) {
          const body = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
          const packed = data.subarray(body, body + f.packed);
          const plain = f.method === 0 ? packed : f.method === 8 ? inflateRawSync(packed, { maxOutputLength: f.bytes + 1 }) : null;
          if (plain && plain.length === f.bytes && crc32(plain) === f.crc) out = plain;
        }
      } catch {
        out = null;
      }
      await each(f, out);
    }
  }
}
export async function saveTo(dir, name, data) {
  const to = inside(dir, name);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, data);
  return to;
}
