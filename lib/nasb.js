// ─── New American Standard Bible 1995 (NASB, licensed — Lockman Foundation) ───
// The platform's PRIMARY displayed Scripture text. Like ASV, real verse text is
// served from a LOCAL store and inserted by the server AFTER generation — the AI
// model NEVER writes Scripture (see SCRIPTURE_RULE in lib/asv.js). NASB is a
// licensed text, so it is NOT committed to git: it lives in a local, on-demand
// cache (data/nasb-cache.json) populated from API.Bible and refreshed on a TTL.
//
// This module is the NASB source. It exposes:
//   • synchronous, cache-only reads (getVerse / lookupChapterMap) for the hot
//     injection path in lib/asv.js — a miss returns null and the caller silently
//     falls back to ASV. This path NEVER performs a network call.
//   • asynchronous fetch/refresh helpers (fetchChapter / ensureChapter /
//     refreshStale) used out-of-band by the Scripture reader route, the daily
//     refresh (lib/nasb-refresh.js), and the manual warm script. Only these
//     touch the network.
//
// Cache shape (data/nasb-cache.json):
//   {
//     "meta":   { "bibleId": "...", "fetchedAt": { "John|3": "2026-08-12T..." },
//                 "parser": { "John|3": 2 } },
//     "verses": { "John": { "3": { "16": "For God so loved..." } } }
//   }
// The `verses` tree mirrors data/asv.json exactly (canonical Book → chapter →
// verse), so lib/asv.js reuses its parse/lookup machinery verbatim. fetchedAt is
// timestamped PER CHAPTER (the unit we fetch and expire), keyed "Book|chapter".
// `parser` records which version of parseChapterContent produced each chapter.
// A chapter from an older version stays in use, and the nightly refresh (only)
// re-fetches it, so a parsing fix reaches the cached text gradually: never on a
// page view, a deploy or a restart.

const fs   = require('fs');
const path = require('path');

// NASB_CACHE_PATH lets tests point at a scratch file; production uses data/.
const CACHE_PATH = process.env.NASB_CACHE_PATH || path.join(__dirname, '../data/nasb-cache.json');

// NASB 1995 on API.Bible. The Bible id is public (it identifies the translation,
// not a credential); the API key is read from the environment and never hardcoded.
const NASB_BIBLE_ID = process.env.API_BIBLE_ID || 'b8ee27bcd1cae43a-01';
const API_BASE      = (process.env.API_BIBLE_BASE || 'https://rest.api.bible').replace(/\/+$/, '');

// Per-chapter freshness. API.Bible / Lockman permit locally caching fetched text
// for up to 30 days, and our rule is that no cached chapter is ever older than
// that. The daily refresh (lib/nasb-refresh.js) re-fetches every chapter older
// than 25 days, leaving five daily retries before the ceiling. A chapter that
// still reaches 30 days (every retry failed) is EXPIRED: reads ignore it (the
// verse falls back to ASV, as for an uncached chapter) and the daily run
// removes it from the cache file.
const DAY_MS             = 24 * 60 * 60 * 1000;
const REFRESH_AFTER_DAYS = 25;
const MAX_AGE_MS         = REFRESH_AFTER_DAYS * DAY_MS;
const MAX_CACHE_DAYS     = 30;
const EXPIRE_MS          = MAX_CACHE_DAYS * DAY_MS;

// Bump when parseChapterContent changes the text it produces.
//   1 — (unrecorded) joined every text fragment with a space: split words in
//       small caps ("B ehold", "L ord") and spaced punctuation after them.
//   2 — space only at paragraph/line boundaries; inline runs joined as-is.
//   3 — Old Testament: the divine name keeps its capitals ("the LORD",
//       "Lord GOD"), which the small-caps label marks; New Testament unchanged.
const PARSER_VERSION = 3;

// Canonical book names, in canonical order, EXACTLY as they key data/asv.json and
// data/nasb-cache.json — paired with their USFM ids (what API.Bible addresses
// books by). chapterId sent to API.Bible is `${USFM}.${chapter}` (e.g. JHN.3).
const BOOKS = [
  ['Genesis', 'GEN'], ['Exodus', 'EXO'], ['Leviticus', 'LEV'], ['Numbers', 'NUM'],
  ['Deuteronomy', 'DEU'], ['Joshua', 'JOS'], ['Judges', 'JDG'], ['Ruth', 'RUT'],
  ['1 Samuel', '1SA'], ['2 Samuel', '2SA'], ['1 Kings', '1KI'], ['2 Kings', '2KI'],
  ['1 Chronicles', '1CH'], ['2 Chronicles', '2CH'], ['Ezra', 'EZR'], ['Nehemiah', 'NEH'],
  ['Esther', 'EST'], ['Job', 'JOB'], ['Psalms', 'PSA'], ['Proverbs', 'PRO'],
  ['Ecclesiastes', 'ECC'], ['Song of Solomon', 'SNG'], ['Isaiah', 'ISA'], ['Jeremiah', 'JER'],
  ['Lamentations', 'LAM'], ['Ezekiel', 'EZK'], ['Daniel', 'DAN'], ['Hosea', 'HOS'],
  ['Joel', 'JOL'], ['Amos', 'AMO'], ['Obadiah', 'OBA'], ['Jonah', 'JON'], ['Micah', 'MIC'],
  ['Nahum', 'NAM'], ['Habakkuk', 'HAB'], ['Zephaniah', 'ZEP'], ['Haggai', 'HAG'],
  ['Zechariah', 'ZEC'], ['Malachi', 'MAL'], ['Matthew', 'MAT'], ['Mark', 'MRK'],
  ['Luke', 'LUK'], ['John', 'JHN'], ['Acts', 'ACT'], ['Romans', 'ROM'],
  ['1 Corinthians', '1CO'], ['2 Corinthians', '2CO'], ['Galatians', 'GAL'],
  ['Ephesians', 'EPH'], ['Philippians', 'PHP'], ['Colossians', 'COL'],
  ['1 Thessalonians', '1TH'], ['2 Thessalonians', '2TH'], ['1 Timothy', '1TI'],
  ['2 Timothy', '2TI'], ['Titus', 'TIT'], ['Philemon', 'PHM'], ['Hebrews', 'HEB'],
  ['James', 'JAS'], ['1 Peter', '1PE'], ['2 Peter', '2PE'], ['1 John', '1JN'],
  ['2 John', '2JN'], ['3 John', '3JN'], ['Jude', 'JUD'], ['Revelation', 'REV'],
];
const NAME_TO_USFM = {};
BOOKS.forEach(([name, usfm]) => { NAME_TO_USFM[name] = usfm; });
const OLD_TESTAMENT = new Set(BOOKS.slice(0, 39).map(([name]) => name));   // Genesis to Malachi

// ─── Cache load / save ───────────────────────────────────────────────────────
// Lazy, memoized (mirrors getAsv in lib/asv.js). A missing/corrupt file yields an
// empty cache so the platform runs verse-less on NASB and silently uses ASV until
// the cache is warmed — it never throws on the read path.
let _cache = null;
function getCache() {
  if (_cache) return _cache;
  try {
    const raw = fs.readFileSync(CACHE_PATH, 'utf8');
    const parsed = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
    _cache = normalizeCache(parsed);
  } catch {
    _cache = normalizeCache(null);
  }
  return _cache;
}

// Re-read the file (e.g. after `npm run warm-nasb` ran in another process), so
// a refresh run starts from what is on disk rather than an older memory copy.
function reloadCache() {
  _cache = null;
  return getCache();
}

function normalizeCache(obj) {
  const c = obj && typeof obj === 'object' ? obj : {};
  if (!c.meta || typeof c.meta !== 'object') c.meta = {};
  if (!c.meta.bibleId) c.meta.bibleId = NASB_BIBLE_ID;
  if (!c.meta.fetchedAt || typeof c.meta.fetchedAt !== 'object') c.meta.fetchedAt = {};
  if (!c.meta.parser || typeof c.meta.parser !== 'object') c.meta.parser = {};
  if (!c.verses || typeof c.verses !== 'object') c.verses = {};
  return c;
}

// Atomic write: serialize to a temp file, then rename over the target. A rename is
// atomic on the same filesystem, so a reader never sees a half-written cache and a
// crash mid-write leaves the previous good file intact.
function saveCache() {
  if (!_cache) return;
  const tmp = CACHE_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(_cache));
  fs.renameSync(tmp, CACHE_PATH);
}

// ─── Synchronous cache reads (hot injection path — never hits the network) ────
// An expired chapter (30+ days since it was fetched) is never served.
function lookupChapterMap(book, chapter) {
  const c = getCache();
  const b = c.verses[book];
  const chap = b && b[String(chapter)];
  if (!chap || typeof chap !== 'object') return null;
  return isChapterExpired(book, chapter) ? null : chap;
}

// Text of a single verse from cache, or null. lib/asv.js decodes entities and
// joins ranges; this returns the raw stored string for one verse.
function getVerse(book, chapter, verse) {
  const chap = lookupChapterMap(book, chapter);
  if (!chap) return null;
  const t = chap[String(verse)];
  return (t == null) ? null : String(t);
}

function chapterKey(book, chapter) { return book + '|' + String(chapter); }

function fetchedAtMs(book, chapter) {
  const c = getCache();
  const ts = c.meta.fetchedAt[chapterKey(book, chapter)];
  const ms = ts ? Date.parse(ts) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

// A chapter is "present" if it has any cached verses; "fresh" if it was fetched
// within the TTL. Injection ignores freshness; only refreshers use isChapterStale.
function hasChapter(book, chapter) {
  const chap = lookupChapterMap(book, chapter);
  return !!chap && Object.keys(chap).length > 0;
}
function chapterAgeMs(book, chapter) {
  return Date.now() - fetchedAtMs(book, chapter);
}
function isChapterExpired(book, chapter) {
  return chapterAgeMs(book, chapter) >= EXPIRE_MS;
}
// Too old by date (25+ days).
function isChapterAged(book, chapter) {
  return chapterAgeMs(book, chapter) > MAX_AGE_MS;
}
// Made by an older parser. Its text is still good to show.
function isChapterOutdated(book, chapter) {
  return (getCache().meta.parser[chapterKey(book, chapter)] || 1) < PARSER_VERSION;
}
function isChapterStale(book, chapter) {
  return isChapterOutdated(book, chapter) || isChapterAged(book, chapter);
}

// ─── API.Bible fetch (async, out-of-band only) ────────────────────────────────
// Parse API.Bible `content-type=json` structured content into a { verseNum: text }
// map. The JSON tree is an array of block nodes; a `verse` tag is a milestone
// marker carrying attrs.number, and the verse's text lives in the sibling text
// nodes that follow it (possibly across paragraphs, for poetry) until the next
// verse marker. We walk depth-first, keeping the "current verse" cursor, and
// append every text node to it. The verse marker's own items (the printed number)
// are skipped. Notes/titles are excluded by request params, so no note text leaks
// into a verse.
//
// Word boundaries: a block (a paragraph or poetic line — `para`, and any other
// container that isn't an inline tag) is a boundary, so a space goes in where one
// starts and ends;
// without it poetic lines run together ("transgressions,He"). Inline `char` runs
// (small caps, italics, words of Jesus) and `ref`s are NOT boundaries: the API
// splits mid-word there ("B" + small-caps "ehold" = "Behold"), and the text nodes
// already carry their own spaces.
const INLINE_TAGS = new Set(['char', 'ref']);

// The divine name (Old Testament only). The NASB prints LORD (or GOD, in "Lord
// GOD") in small capitals where the Hebrew is Yahweh, and plain "Lord" where it is
// Adonai. API.Bible sends the small capitals as a capital and a lowercase piece
// labelled "sc": "L" + sc "ord", "G" + sc "od". Such a piece is written in plain
// capitals. A "Lord" or "God" with no sc label is never touched. The New Testament
// uses the same label for its Old Testament quotations, so it is left alone.
//
// `before`: the verse's text up to the piece. Returns the text to store, and
// `other`: true when the piece holds words no rule covers (left as they are).
function smallCaps(before, piece, ref) {
  const lead = before.match(/[A-Za-z]*$/)[0];   // the start of the word the piece finishes
  // "I AM WHO I AM"
  if (ref === 'Exodus 3:14') {
    const words = (lead + piece).toLowerCase().match(/[a-z]+/g) || [];
    if (words.length && words.every(w => w === 'i' || w === 'am' || w === 'who')) {
      return { text: piece.toUpperCase(), other: false };
    }
  }
  const m = (lead === 'L' && piece.match(/^(ord)(?![A-Za-z])([\s\S]*)$/)) ||
            (lead === 'G' && piece.match(/^(od)(?![A-Za-z])([\s\S]*)$/));
  if (!m) return { text: piece, other: /[A-Za-z]/.test(piece) };
  const rest = m[2].replace(/^['’]s(?![A-Za-z])/i, '');   // "LORD's"
  return { text: m[1].toUpperCase() + m[2], other: /[A-Za-z]/.test(rest) };
}

// opts.book, opts.chapter: which chapter this is. Without a book (or for a New
// Testament one) small capitals come out as plain words, as sent.
// opts.onOther({ ref, text }): called for each Old Testament sc piece no rule covers.
function parseChapterContent(content, opts) {
  const o = opts || {};
  const oldTestament = OLD_TESTAMENT.has(o.book);
  const verses = {};
  let current = null;

  function boundary() {
    if (current) verses[current].push(' ');
  }

  function walk(node, sc) {
    if (Array.isArray(node)) { node.forEach(n => walk(n, sc)); return; }
    if (!node || typeof node !== 'object') return;

    if (node.name === 'verse' && node.attrs && node.attrs.number != null) {
      // A verse marker may denote a range ("1-2"); key by the first number so the
      // range's text lands under a real verse slot rather than a compound key.
      current = String(node.attrs.number).split(/[^0-9]/)[0];
      if (current && !verses[current]) verses[current] = [];
      return; // skip the marker's own child (the printed verse number)
    }
    if (node.type === 'text' && typeof node.text === 'string') {
      if (!current) return;
      let text = node.text;
      if (sc) {
        const ref = o.book + ' ' + o.chapter + ':' + current;
        const r = smallCaps(verses[current].join(''), text, ref);
        if (r.other && typeof o.onOther === 'function') o.onOther({ ref, text });
        text = r.text;
      }
      verses[current].push(text);
      return;
    }
    if (node.items) {
      const isBlock = !INLINE_TAGS.has(node.name);
      if (isBlock) boundary();
      walk(node.items, sc || (oldTestament && node.name === 'char' && !!node.attrs && node.attrs.style === 'sc'));
      if (isBlock) boundary();
    }
  }

  walk(content, false);

  const out = {};
  for (const [num, parts] of Object.entries(verses)) {
    const text = parts.join('').replace(/\s+/g, ' ').trim();
    if (text) out[num] = text;
  }
  return out;
}

// Fetch ONE chapter from API.Bible, store it in the cache, and return its
// { verseNum: text } map. Returns null on any failure (no key, network error,
// non-200, empty parse) so callers can fall back to ASV. Never throws.
// opts.onError(reason, kind), if given, receives the failure reason instead of the
// console (the daily refresh puts all failures on its one log line). kind:
//   'refused' the service said no (monthly limit, too many requests, bad key)
//   'service' it could not be reached or answered with an error, or the copy could
//             not be saved
//   'chapter' only this chapter's answer was unusable
async function fetchChapter(bookName, chapterNum, opts) {
  const report = (opts && typeof opts.onError === 'function') ? opts.onError : (msg => console.error(msg));
  const usfm = NAME_TO_USFM[bookName];
  const apiKey = process.env.API_BIBLE_KEY;
  if (!usfm || !apiKey) return null;

  const chapterId = usfm + '.' + String(chapterNum);
  const url = API_BASE + '/v1/bibles/' + NASB_BIBLE_ID + '/chapters/' + chapterId + '?' +
    new URLSearchParams({
      'content-type':           'json',
      'include-notes':          'false',
      'include-titles':         'false',
      'include-chapter-numbers':'false',
      'include-verse-numbers':  'true',
      'include-verse-spans':    'false',
    });

  try {
    const res = await fetch(url, { headers: { 'api-key': apiKey } });
    if (!res.ok) {
      report('[nasb] fetch ' + chapterId + ' HTTP ' + res.status, [401, 402, 403, 429].includes(res.status) ? 'refused' : 'service');
      return null;
    }
    const json = await res.json();
    const content = json && json.data && json.data.content;
    if (!content) { report('[nasb] fetch ' + chapterId + ' no content', 'chapter'); return null; }

    const others = [];
    const map = parseChapterContent(content, { book: bookName, chapter: chapterNum, onOther: x => others.push(x) });
    if (!map || Object.keys(map).length === 0) { report('[nasb] fetch ' + chapterId + ' no verses parsed', 'chapter'); return null; }

    const c = getCache();
    const key = chapterKey(bookName, chapterNum);
    const book = c.verses[bookName] || {};
    const old = book[String(chapterNum)];
    // A refresh never swaps a good copy for a clearly short one (a partial or
    // broken response): the old copy stays and the chapter is retried later.
    const oldCount = old && typeof old === 'object' ? Object.keys(old).length : 0;
    if (oldCount && Object.keys(map).length < Math.ceil(oldCount * 0.9)) {
      report('[nasb] fetch ' + chapterId + ' returned ' + Object.keys(map).length + ' verses, cached copy has ' + oldCount + ' — kept the cached copy', 'chapter');
      return null;
    }
    const prev = { had: Object.prototype.hasOwnProperty.call(c.verses, bookName), old,
      at: c.meta.fetchedAt[key], parser: c.meta.parser[key] };
    c.verses[bookName] = book;
    book[String(chapterNum)] = map;
    c.meta.fetchedAt[key] = new Date(Date.now()).toISOString();
    c.meta.parser[key] = PARSER_VERSION;
    try {
      saveCache();
    } catch (err) {
      // Not safely saved: put the old copy back in memory too (the file on
      // disk was never touched — saveCache renames only a complete temp file).
      if (prev.old === undefined) delete book[String(chapterNum)]; else book[String(chapterNum)] = prev.old;
      if (!prev.had && !Object.keys(book).length) delete c.verses[bookName];
      if (prev.at === undefined) delete c.meta.fetchedAt[key]; else c.meta.fetchedAt[key] = prev.at;
      if (prev.parser === undefined) delete c.meta.parser[key]; else c.meta.parser[key] = prev.parser;
      report('[nasb] save ' + chapterId + ' failed, kept the cached copy: ' + (err && err.message ? err.message : err), 'service');
      return null;
    }
    // Small capitals in the Old Testament that no rule covers: one line a chapter,
    // with the labelled pieces only, never the verse.
    if (others.length) {
      console.log('[nasb-sc] ' + others.map(x => x.ref + ' ' + JSON.stringify(x.text.slice(0, 60))).join(' | '));
    }
    return map;
  } catch (err) {
    report('[nasb] fetch ' + chapterId + ' error: ' + (err && err.message ? err.message : err), 'service');
    return null;
  }
}

// Reader helper: return a chapter's verse map plus its source, fetching lazily on
// a cache miss or when too old by date. A chapter that is only from an older parser
// is served as it is (the nightly refresh gets to it), so a parser change never
// makes page views fetch. Falls back to null on failure so the reader can
// serve ASV. `source` is 'NASB 1995' when the map came from NASB, else null.
async function ensureChapter(bookName, chapterNum) {
  if (hasChapter(bookName, chapterNum) && !isChapterAged(bookName, chapterNum)) {
    return { map: lookupChapterMap(bookName, chapterNum), source: 'NASB 1995' };
  }
  const map = await fetchChapter(bookName, chapterNum);
  if (map) return { map, source: 'NASB 1995' };
  // Fetch failed: serve any stale cached copy rather than nothing; else give up.
  if (hasChapter(bookName, chapterNum)) {
    return { map: lookupChapterMap(bookName, chapterNum), source: 'NASB 1995' };
  }
  return { map: null, source: null };
}

// Every cached chapter with its age, oldest first (expired ones included).
function cachedChapters() {
  const c = getCache();
  const out = [];
  for (const book of Object.keys(c.verses)) {
    for (const chapter of Object.keys(c.verses[book] || {})) {
      const chap = c.verses[book][chapter];
      if (chap && typeof chap === 'object' && Object.keys(chap).length) {
        out.push({ book, chapter, ageMs: chapterAgeMs(book, chapter) });
      }
    }
  }
  return out.sort((a, b) => b.ageMs - a.ageMs);
}

// Remove every expired chapter (30+ days) from the cache file. Returns the
// removed chapters. If the save fails, nothing is lost: reads already ignore
// expired chapters, and the next run tries again.
function purgeExpired() {
  const c = getCache();
  const gone = cachedChapters().filter(x => x.ageMs >= EXPIRE_MS);
  if (!gone.length) return [];
  for (const { book, chapter } of gone) {
    delete c.verses[book][chapter];
    if (!Object.keys(c.verses[book]).length) delete c.verses[book];
    delete c.meta.fetchedAt[chapterKey(book, chapter)];
    delete c.meta.parser[chapterKey(book, chapter)];
  }
  try { saveCache(); } catch (err) {
    console.error('[nasb] could not save after removing expired chapters:', err && err.message ? err.message : err);
  }
  return gone;
}

// Refresh helper: re-fetch every CACHED chapter that is older than 25 days and,
// unless opts.outdated is false, every one from an older parser; oldest first, one
// at a time with a pause between calls. Does NOT cold-fill uncached chapters (that
// is the warm script's job). A failed chapter keeps its cached copy and is simply
// still stale for the next run. Returns counts; never throws.
//
// It stops early, leaving the rest for the next run, when the service keeps
// refusing (the monthly limit is reached, or the key is bad) or can't be reached.
// Several in a row, not one: a single odd chapter must not hold up all the others.
const STOP_AFTER_REFUSED = 3;
const STOP_AFTER_FAILED  = 10;
async function refreshStale(opts) {
  const withOutdated = !(opts && opts.outdated === false);
  const delayMs = (opts && opts.delayMs != null) ? opts.delayMs : 300;
  const fetchOne = (opts && opts.fetchChapter) || fetchChapter;
  const all = cachedChapters();
  const stale = all.filter(x => isChapterAged(x.book, x.chapter) || (withOutdated && isChapterOutdated(x.book, x.chapter)));
  let refreshed = 0, failed = 0;
  const failedList = [];
  let refusedRow = 0, failedRow = 0, stopped = '';
  for (let i = 0; i < stale.length; i++) {
    const { book, chapter } = stale[i];
    let map = null, reason = '', kind = 'service';
    const onError = (msg, k) => { if (k) kind = k; reason = String(msg).replace(/^\[nasb\] (fetch|save) [0-9A-Z]+\.\d+ /, ''); };
    try { map = await fetchOne(book, Number(chapter), { onError }); } catch (err) { map = null; reason = err && err.message ? err.message : String(err); }
    if (map) refreshed++; else { failed++; failedList.push(book + ' ' + chapter + (reason ? ' (' + reason + ')' : '')); }
    refusedRow = !map && kind === 'refused' ? refusedRow + 1 : 0;
    failedRow  = !map && kind !== 'chapter' ? failedRow + 1 : 0;
    if (refusedRow >= STOP_AFTER_REFUSED || failedRow >= STOP_AFTER_FAILED) {
      stopped = refusedRow >= STOP_AFTER_REFUSED ? 'API.Bible refused ' + refusedRow + ' in a row (' + reason + ')' : failedRow + ' failures in a row (' + reason + ')';
      break;
    }
    if (delayMs && i < stale.length - 1) await new Promise(r => setTimeout(r, delayMs));
  }
  const outdatedLeft = cachedChapters().filter(x => isChapterOutdated(x.book, x.chapter)).length;
  return { checked: all.length, stale: stale.length, refreshed, failed, failedList, stopped, outdatedLeft };
}

module.exports = {
  // sync reads (injection)
  getVerse, lookupChapterMap, hasChapter, isChapterStale, isChapterOutdated, isChapterExpired,
  // async fetch/refresh (out-of-band)
  fetchChapter, ensureChapter, refreshStale,
  // daily refresh support (lib/nasb-refresh.js)
  reloadCache, cachedChapters, purgeExpired, CACHE_PATH,
  // metadata / helpers
  BOOKS, NAME_TO_USFM, NASB_BIBLE_ID, REFRESH_AFTER_DAYS, MAX_CACHE_DAYS,
  parseChapterContent, // exported for the warm script / tests
};
