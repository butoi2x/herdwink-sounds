# Herdwink sound job

Builds the big sound library on GitHub's computers and publishes it as a site of its own. Plan and reasons: `SOUNDS-PLAN.md` in the studio project.
**So far it has only run on made-up files.** It has not fetched any real recording.

This folder is meant to be its own public GitHub project. Put nothing private in it.

## Set up (the owner, once)

1. Make a public GitHub project with the contents of this folder.
2. **Settings > Environments**: make `sounds`, and add yourself as required reviewer.
3. In that environment add two secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Use a second free Cloudflare account just for
   sounds if you can: the key may be able to overwrite every site in its account. Let it expire soon.
4. **Actions > Build the sound library > Run workflow** with `limit` 10 and `only` `vsco`. Then the same with `only` `fsl`, on its own, because
   Zenodo may refuse. Check the results, then run again with `publish` and `replace` on (the very first time only).
5. Save the address it prints as the variable `SITE_URL` in the same environment, and build the studio with it:
   `SOUND_LIBRARY_URL=https://... npm run build`.
6. For everything: type `all` in `limit` (leaving it empty gives the trial's 10).

**Publishing replaces the whole site.** The job refuses when the new library is smaller than the one online, unless you tick `replace`.

## Take a sound down

Add its id (from `sources-*.json`) to `blocked.json`, or `"fsl/*"` for a whole library, and run with `limit` `all` and `publish`.
GitHub deletes finished work that was not used for 7 days, so this can mean building everything again (hours). To hide a sound the same day, use
the studio's own list first: `src/instruments/blockedSounds.json`, then build and publish the studio.

## Listen to what was held back

`held.json` in the result lists every sound left out and why. To let a loop in, add its number to `approved` in `libraries.json`.

## Files

`names.mjs` what a file is · `fetch.mjs` download and check · `audio.mjs` convert · `pitch.mjs` check notes · `build.mjs` lists for the studio · `run.mjs` all of it.
Tests are in the studio project: `tests/unit/soundJob.test.ts`, `tests/e2e/bigLibrary.spec.ts`.
