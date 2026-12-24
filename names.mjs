/** What a recording is, read from its file name, folder and tags. Pure functions, no files or network. */

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** "F#4" -> 66. Middle C is C4. */
export function noteNumber(text) {
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(text);
  return m ? NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12 : null;
}
const DYNAMICS = { ppp: 5, pp: 15, p: 30, mp: 45, mf: 60, f: 80, ff: 95, fff: 110, soft: 25, quiet: 25, low: 30, med: 55, medium: 55, hard: 90, loud: 90 };
const MICS = /^(main|sum|mid|close|far|near|room|oh|overhead|outrigger|stereo|kickmic|snaremic|vintage)$/i;
/** The microphone used when an instrument has several. */
const BEST_MIC = ['main', 'sum', 'mid', 'stereo', 'close', 'near', 'oh', 'overhead', 'room', 'far'];
export const micRank = (mic) => (mic ? (BEST_MIC.indexOf(mic) + 1 || 99) : 0);

/** Splits one file name into note, strength, repeat, microphone and what is left. */
export function readName(path) {
  const parts = path.split('/');
  const base = parts.pop().replace(/\.(wav|flac|aiff?)$/i, '');
  const out = { folder: parts.join('/'), note: null, strength: null, repeat: 1, mic: null, rest: [] };
  // This piano numbers its keys; its own chart says 000 is note 21 and each step is two notes.
  const chart = /^Player_dyn(\d)_rr(\d)_(\d{3})$/.exec(base);
  if (chart) return { ...out, strength: Number(chart[1]), repeat: Number(chart[2]), note: 21 + 2 * Number(chart[3]) };
  // "a2_mf_rr1": this guitar writes its notes in small letters. Only this exact shape, so "f2" elsewhere stays "forte, take 2".
  const small = /^([a-g])([#b]?\d)_(pp|p|mp|mf|f|ff)_rr(\d)$/.exec(base);
  if (small) return { ...out, note: noteNumber(small[1].toUpperCase() + small[2]), strength: DYNAMICS[small[3]], repeat: Number(small[4]) };
  let text = base;
  // "_50_100_": the range of playing strength this file is for.
  text = text.replace(/_(\d{1,3})_(\d{1,3})(?=_)/, (all, a, b) => {
    if (Number(b) <= Number(a) || Number(b) > 127) return all;
    out.strength = Number(b);
    return '';
  });
  for (const t of text.split(/[_ ]+|(?<=\w)-(?=[A-Za-z])/).filter(Boolean)) {
    const low = t.toLowerCase();
    let m;
    if (out.note === null && noteNumber(t) !== null) out.note = noteNumber(t);
    else if ((m = /^(?:v|vl|vel)(\d+)$/.exec(low))) out.strength = Number(m[1]);
    else if ((m = /^(ppp|pp|p|mp|mf|f|ff|fff|soft|quiet|loud|low|med|medium|hard)(\d*)$/.exec(low))) {
      out.strength = DYNAMICS[m[1]];
      if (m[2]) out.repeat = Number(m[2]);
    } else if ((m = /^(?:rr|r|var|take)?(\d{1,2})$/.exec(low))) out.repeat = Number(m[1]);
    else if (/^k\d+$/.test(low)) continue; // key number, said again by the note
    else if (MICS.test(low)) out.mic = low;
    else out.rest.push(t);
  }
  return out;
}

/** Groups files that are the same thing at another note, strength or repeat. */
export function groupFiles(paths) {
  const groups = new Map();
  for (const path of paths) {
    const n = readName(path);
    const key = [n.folder, n.rest.join(' ').toLowerCase(), n.mic ?? ''].join('|');
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, folder: n.folder, style: n.rest.join(' '), mic: n.mic, files: [] }));
    g.files.push({ path, ...n });
  }
  const instruments = [];
  const hits = [];
  for (const g of groups.values()) {
    const notes = new Set(g.files.map((f) => f.note).filter((n) => n !== null));
    if (notes.size >= 4) instruments.push({ ...g, files: g.files.filter((f) => f.note !== null) });
    // Too few notes to play a tune on: each note is a hit of its own.
    const loose = notes.size >= 4 ? g.files.filter((f) => f.note === null) : g.files;
    const by = new Map();
    for (const f of loose) by.set(f.note, [...(by.get(f.note) ?? []), f]);
    for (const [note, files] of by) hits.push({ ...g, key: `${g.key}|${note ?? ''}`, note, files });
  }
  return { instruments, hits };
}

// ---- drum kits ----

/** piece and articulation -> pad. First match wins; a pad takes the first group that fits it. */
const PADS = [
  [36, /\bkick\b(?!.*snoff)/], [38, /\bsnare\b.*\b(center|hit|on)\b/], [37, /\bsnare\b.*\b(sidestick|xstick|cross|rim)/], [42, /\bhh\b.*\b(closed|tight)\b/],
  [46, /\bhh\b.*\bopen\b/], [44, /\bhh\b.*\b(pedal|foot|chick|splash)/], [45, /\bltom\b.*\b(center|open|hit)/], [47, /\b(mtom|htom)\b.*\b(center|open|hit)/], [50, /\bhtom\b.*\b(center|open|hit)/],
  [49, /\bcrash\b/], [51, /\b(flat)?ride\b.*\bride\b/],
];
export function padFor(words) {
  return PADS.filter(([, re]) => re.test(words.toLowerCase())).map(([p]) => p);
}

// ---- words people see ----

const RUDE = /porn|fuck|shit|sex|nigg|bitch|cunt|dick|cock|pussy|whore|slut|rape|nazi|filth|\bass\b|damn|tits|orgasm/i;
const ARTISTS = /skrillex|deadmau5|daft.?punk|avicii|tiesto|rusko|drake|kanye|eminem|metallica|nirvana|beatles|michael.?jackson|aphex|prodigy|burial|flume|diplo|benga|excision|datsik/i;
/** Text that hints the uploader may not own everything in the sound. */
const NOT_THEIRS = /\b(sampled from|samples? (of|from)|taken from|remix(ed)?|bootleg|mash-?up|cover of|copyright(ed)?|ripped|from the (song|movie|film|game|show)|you-?tube|movie|film|tv.?show|soundtrack|vinyl rip|amen|funky drummer|apache break|think break|impeach|when the levee)\b/i;
export const holdReason = (m) => {
  const hit = NOT_THEIRS.exec([m.name, ...(m.tags ?? []), m.description ?? ''].join(' '));
  return hit ? `text says "${hit[0]}"` : null;
};
const KINDS = [
  ['vocals', /\b(vocals?|voices?|vox|singing|acapella|choir|chant|rap)\b/], ['drums', /\b(drums?|drum-?loops?|beats?|break-?beats?|breaks?|kick|snare|hi-?hats?|drumkit)\b/],
  ['percussion', /\b(percussion|percs?|percussion-loop|shakers?|congas?|bongos?|djembe|tambourine|cowbell|tabla)\b/], ['bass', /\b(bass|bassline|sub|wobble|wub|reese|808|303|acid)\b/],
  ['pads', /\b(pads?|ambient|drone|atmosphere|strings|texture)\b/], ['chords', /\b(chords?|piano|rhodes|organ|guitar|keys|stabs?)\b/],
  ['melody', /\b(melody|melodic|lead|arp|arpeggio|synth|synthesizer|flute|pluck|riff|music)\b/],
];
const STYLES = [
  ['Afro', /afro|highlife|amapiano/], ['Trap', /\btrap\b/], ['Lo-fi', /lo-?fi|chillhop/], ['Hip-hop', /hip-?hop|boom.?bap|\brap\b/], ['Drum and bass', /drum-?(n|and|&)-?bass|\bdnb\b|jungle/],
  ['Dubstep', /dub-?step|\bwub\b|wobble/], ['Techno', /techno|industrial/], ['Trance', /trance|\brave\b/], ['House', /house/], ['Breakbeat', /break-?beat|\bbreaks?\b/], ['Ambient', /ambient|drone|atmosphere/],
  ['Funk and jazz', /funk|jazz|soul|disco|blues/], ['Rock', /rock|metal|punk/], ['Reggae and dub', /reggae|\bdub\b/], ['World', /latin|samba|tabla|djembe|african|arab|india/], ['Electronic', /electro|synth|dance|glitch|chiptune|8-?bit/],
];
const first = (table, text, other) => table.find(([, re]) => re.test(text))?.[0] ?? other;
const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function keyFrom(text) {
  const m = /(?:^|[^A-Za-z])([A-Ga-g])[ _-]?(#|b|sharp|flat)?[ _-]?(min|minor|maj|major)(?![a-z])/i.exec(text);
  if (!m || (!/[A-G]/.test(m[1]) && !/minor|major/i.test(m[3]))) return null;
  const tonic = (NOTE[m[1].toUpperCase()] + (/#|sharp/i.test(m[2] ?? '') ? 1 : m[2] ? -1 : 0) + 12) % 12;
  return { tonic, scale: /^min/i.test(m[3]) ? 'minor' : 'major' };
}

/** Name, category, style and tags of a loop, from what its uploader wrote. */
export function describeLoop(m) {
  const tags = [...new Set((m.tags ?? []).map((t) => t.toLowerCase().replaceAll('_', '-')))];
  const text = [m.name, ...tags].join(' ').toLowerCase().replaceAll('_', ' ');
  const style = first(STYLES, text, 'Other styles');
  // The name says best what it is; tags often list everything the song has.
  const own = m.name.toLowerCase().replace(/[_\d.-]+/g, ' ');
  const category = first(KINDS, own, null) ?? first(KINDS, text, 'other');
  let name = m.name.replace(/\.(wav|aiff?|flac|ogg|mp3)$/gi, '').replace(/[_]+|(?<=\w)-(?=\w)/g, ' ')
    .replace(/\d{2,3} ?(\.\d+)? ?bpms?|\bbpm ?\d{2,3}\b/gi, ' ').replace(/\bloops?\b(?=.*\w)/gi, '').replace(/[^\p{L}\p{N}#&'+ ().-]/gu, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.-]+|[\s.-]+$/g, '');
  if (RUDE.test(name) || ARTISTS.test(name) || !/\p{L}{3}/u.test(name)) name = `${style === 'Other styles' ? title(category === 'other' ? 'loop' : category) : style} loop ${m.id}`;
  const shown = tags.filter((t) => t.length > 2 && t.length < 24 && /[a-z]/.test(t) && !/^(loops?|sound|sample|bpm|\d+-?bpm|music|rythm)$/.test(t) && !RUDE.test(t) && !ARTISTS.test(t)).slice(0, 8);
  return { name: title(name).slice(0, 60).trim(), category, style, tags: shown, key: keyFrom(m.name) ?? keyFrom(tags.join(' ')) };
}

/**
 * The stated tempo is a claim. It is kept only when the length is a whole number of beats at that tempo,
 * because the studio stretches loops by it.
 */
export function checkTempo(seconds, bpm) {
  if (!(bpm >= 40 && bpm <= 250)) return { bpm: null, bars: null };
  const beats = (seconds * bpm) / 60;
  const whole = Math.round(beats);
  if (whole < 2 || Math.abs(beats - whole) > 0.03) return { bpm: null, bars: null };
  return { bpm, bars: whole % 4 ? null : whole / 4 };
}

const FAMILIES = [
  ['Keys', /piano|organ|harpsichord|clavichord|keys|tx81z|electrophone/], ['Woodwinds', /flute|oboe|clarinet|bassoon|sax|recorder|ocarina|harmonica|whistle|piccolo|melodica/],
  ['Mallets', /marimba|vibraphone|xylophone|glock|tubular|bells?|chimes|kalimba|balafon|mallet|idiophone|crotale/], ['Strings & brass', /violin|viola|cello|contrabass|strings|trumpet|trombone|horn|tuba|brass|psaltery|bowed/],
  ['Plucks & guitar', /harp|guitar|strum|zither|tranh|ukulele|banjo|mandolin|lyre|pluck|chordophone/], ['Woodwinds', /aerophone/],
];
export const familyOf = (text) => first(FAMILIES, text.toLowerCase(), 'Mallets');
/** Bowed and blown notes go on for as long as the key is held; short ways of playing them do not. */
export const isHeld = (text) => /sus|arco|vib|long|organ|legato|normal/i.test(text) && /string|violin|viola|cello|contrabass|brass|wind|aerophone|organ|bow/i.test(text) && !/pizz|stac|spic|vibraphone|release|\brel\b|fall/i.test(text);
const HIT_KINDS = [['kicks', /kick|bass ?drum|bdrum/], ['snares', /snare/], ['claps', /clap/], ['hats', /hi-?hat|\bhh\b|cymb|crash|ride/], ['percs', /./]];
export const hitCategory = (text) => first(HIT_KINDS, text.toLowerCase(), 'percs');
/** Ways of playing, in plain words. Recordists' own codes are left out of names. */
const WORDS = [
  [/pizz/, 'plucked'], [/spic/, 'bouncing bow'], [/stac/, 'short'], [/trem/, 'trembling'], [/sforz|marc|accent/, 'accented'], [/exp ?vib|vib(rato)?\b(?<!non-?vibrato)(?<!nv)/, 'vibrato'], [/non-?vib|no ?vib|\bnv\b|nosus/, 'plain'],
  [/\bsus|long|sustain/, 'long'], [/\brel(ease|eases)?\b/, 'key release'], [/harmon/, 'soft mute'], [/straight/, 'straight mute'], [/\bmut(e|ed)\b/, 'muted'], [/\bfall/, 'falling'], [/gliss/, 'slide'], [/buzz/, 'buzz'],
  [/roll/, 'roll'], [/cresc/, 'swell'], [/scrape/, 'scrape'], [/rub/, 'rub'], [/shake/, 'shake'], [/bell\b/, 'bell'], [/bow/, 'bowed'], [/pluck/, 'plucked'], [/finger/, 'finger'],
  [/hard/, 'hard'], [/medium|\bmed\b/, 'medium'], [/soft/, 'soft'], [/quiet/, 'quiet'], [/loud/, 'loud'], [/slow/, 'slow'], [/fast/, 'fast'], [/short/, 'short'], [/\blow(er)?\b/, 'low'], [/\bhigh(er)?\b/, 'high'], [/pedal/, 'pedal'], [/legacy/, 'older'], [/gated/, 'gated'],
  [/center|normal/, ''], [/edge|offcenter/, 'edge'], [/rim ?shot/, 'rim shot'], [/x-?stick|cross ?stick|side ?stick/, 'cross stick'], [/flam/, 'flam'], [/half ?open/, 'half open'], [/half|34/, 'half open'], [/\bopen\b/, 'open'], [/closed|close\b/, 'closed'], [/splash/, 'splash'], [/sizzle/, 'sizzle'], [/snoff|snareoff/, 'snare off'],
];
/** For libraries whose file names are words: "bellycenter_l" reads "Bellycenter left". */
// The cajon's codes, read against its maker's description: five places to hit, two side hits, two with the snare off.
export const nameFromFile = (style) => title(style.replace(/\bsl([1-5])\b/i, 'hit $1').replace(/\bsl([67])\b/i, (m, n) => `side hit ${n - 5}`).replace(/\bsr([12])\b/i, 'snare off $1').replace(/\b(vl|rr)\d+\b|\bdyn\b/gi, ' ').replace(/\bl(?=\d?\b)/i, 'left ').replace(/\br(?=\d?\b)/i, 'right ').replace(/\s+/g, ' ').trim());
const PIECES = { hh: 'Hi-hat', ltom: 'Low tom', htom: 'High tom', flatride: 'Flat ride', snareoff: 'Snare', bongoh: 'High bongo', bongol: 'Low bongo' };
const MIC_WORDS = { oh: 'above', overhead: 'above', room: 'room', far: 'far', near: 'near', close: 'close', kickmic: 'kick', snaremic: 'snare', outrigger: 'side' };
/** The instrument is the first folder that is not a shelf label; the way of playing comes from the rest. */
export function groupName(folder, style, mic) {
  const dirs = folder.split('/').filter((d) => !/^(samples|.*phones|zithers|vsco 1 percussion|strings|brass|woodwinds|percussion|keys|drums|var(metal|wood|ious)|miscellania raw|misc \d|other|perc|kickmic|snaremic|lofi|mid|oh|room|close)$/i.test(d));
  const clean = (t) => t.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  const base = PIECES[dirs[0]] ?? clean(dirs[0] ?? style.replace(/\d+/g, ' ')).replace(/^(Old|MO|SH|KS)(?=[A-Z])/, '').replace(/ (Nr)?\s?\d+$|, Unk$| Legacy$/g, '');
  const text = ` ${[...dirs.slice(1), clean(style), folder.includes('snareoff') ? 'snareoff' : ''].join(' ').toLowerCase()} `;
  const how = [...new Set(WORDS.filter(([re]) => re.test(text)).map(([, w]) => w))].filter((w) => w && !base.toLowerCase().includes(w)).slice(0, 3);
  const where = /^Samples\/(\w+)/.exec(folder)?.[1];
  const m = MIC_WORDS[mic] ?? MIC_WORDS[where] ?? (where === 'lofi' ? 'lo-fi' : null);
  return title([base.replace(/\s+/g, ' ').trim(), how.join(' ')].filter(Boolean).join(', ') + (m ? ` (${m} mic)` : '')).slice(0, 80);
}
/** Two different things never share a name. */
export function uniqueNames(list) {
  const seen = new Map();
  for (const x of list) {
    const n = (seen.get(x.name) ?? 0) + 1;
    seen.set(x.name, n);
    if (n > 1) x.name = `${x.name} ${n}`;
  }
  return list;
}
export const idOf = (text) => text.toLowerCase().replaceAll('#', 's').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
