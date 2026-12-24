/** Publishing replaces the whole site. Refuses when the new library is clearly smaller than the one online. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function guard({ site, replace, now }) {
  if (replace) return 'Replacing whatever is online, as asked.';
  if (!site) throw new Error('Set the variable SITE_URL to the address of the sounds site, or tick "replace" for the very first time.');
  const res = await fetch(`${site.replace(/\/$/, '')}/library.json`, { cache: 'no-store' });
  if (res.status === 404) return 'Nothing is online yet.';
  if (!res.ok) throw new Error(`The site online could not be read (${res.status}). Nothing was published.`);
  const old = (await res.json()).recordings;
  if (!(now >= old * 0.95)) throw new Error(`Online: ${old} recordings. This run has ${now}. Nothing was published. Tick "replace" only if that is what you want.`);
  return `Online: ${old} recordings, new: ${now}.`;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(await guard({ site: process.env.SITE_URL, replace: process.env.REPLACE === 'true', now: JSON.parse(readFileSync('out/library.json', 'utf8')).recordings }));
