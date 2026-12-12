// ─── Easton's Bible Dictionary (M.G. Easton, 1897, public domain) ─────────────
// Primary source for the Define lookup. The text is public-domain Easton's; only
// the machine-readable packaging is third-party (see data provenance below), so —
// unlike a licensed translation such as the NASB — it carries no licensing
// constraint and is safe on every path (it never involves an AI call).
//
// Data shape (data/eastons.json): a lowercased headword key → { word, senses },
// where `word` preserves the original headword capitalization (proper nouns) and
// `senses` is an array of one or more definition paragraphs. Built deterministically
// from the line-delimited public-domain source (garydavenport73/eastons-bible-
// dictionary-json, itself derived from JWBickel/BibleDictionaries) — [N] footnote
// markers stripped, whitespace normalized, senses preserved verbatim otherwise.
// ~3,961 headwords.

const fs   = require('fs');
const path = require('path');

const EASTONS_PATH = path.join(__dirname, '../data/eastons.json');

let _eastons = null;
function getEastons() {
  if (!_eastons) _eastons = JSON.parse(fs.readFileSync(EASTONS_PATH, 'utf8'));
  return _eastons;
}

// Lowercase, collapse internal whitespace, trim. Matches the key form used when
// data/eastons.json was built, so a lookup key lines up with a stored key.
function normalize(word) {
  return String(word).toLowerCase().replace(/\s+/g, ' ').trim();
}

// Resolve a word/phrase to its Easton's entry, or null. Case-insensitive. Tries an
// exact headword match first, then light plural normalization (strip a trailing
// "es" or "s") so a plural/demonym has a chance of reaching its base headword when
// that headword exists. Never guesses beyond that — a miss returns null cleanly so
// the caller can fall through to the general dictionary.
//
// Returns { word, senses, matched }: `word` is the canonical headword (original
// capitalization), `senses` the definition paragraphs, `matched` one of
// 'exact' | 'plural' (useful for showing provenance when the headword differs).
function lookup(word) {
  if (word == null) return null;
  const q = normalize(word);
  if (!q) return null;

  const data = getEastons();

  if (data[q]) {
    return { word: data[q].word, senses: data[q].senses, matched: 'exact' };
  }

  // Light plural stripping: "es" first (e.g. "-es"), then a bare trailing "s".
  const candidates = [];
  if (/es$/.test(q)) candidates.push(q.slice(0, -2));
  if (/s$/.test(q))  candidates.push(q.slice(0, -1));
  for (const c of candidates) {
    if (c && data[c]) {
      return { word: data[c].word, senses: data[c].senses, matched: 'plural' };
    }
  }

  return null;
}

// Render an entry's senses to readable markdown for the Define panel. A lone sense
// is returned as-is; multiple senses are numbered so distinct meanings stay
// distinct. Scripture references are already inline in the source text and pass
// through untouched.
function toMarkdown(entry) {
  if (!entry || !Array.isArray(entry.senses) || !entry.senses.length) return '';
  if (entry.senses.length === 1) return entry.senses[0];
  return entry.senses.map((s, i) => '**' + (i + 1) + '.** ' + s).join('\n\n');
}

// ─── The Bible Dictionary (Scripture page → Dictionary tab) ─────────────────
// Everything below serves routes/bible-dictionary.js. lookup() and toMarkdown()
// above are the Define path and are unchanged by it.

// Fold a headword or a search for comparison: lowercase, accents removed,
// apostrophes dropped ("Abraham's" = "Abrahams"), every other run of
// non-letters/digits one space ("Abel-meholah" = "abel meholah",
// "Atonement, Day of" = "atonement day of"). public/js/bible-dictionary.js
// folds searches with the same rules — keep the two in step.
function fold(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Headword list and slug table, built once on first use. Slug = the folded key
// with spaces as hyphens ("john-the-baptist", "atonement-day-of"). Keys are
// walked in sorted order, so a collision is settled the same way every time:
// the later key gets "-2" ("hail" → hail, "hail!" → hail-2).
let _index = null;
function getIndex() {
  if (_index) return _index;
  const data  = getEastons();
  const list  = [];
  const bySlug = new Map();
  const byFold = new Map();   // folded headword → [key, ...] (cross-references)
  Object.keys(data).sort().forEach(key => {
    const f = fold(key);
    let slug = f.replace(/ /g, '-') || 'entry';
    if (bySlug.has(slug)) {
      let n = 2;
      while (bySlug.has(slug + '-' + n)) n++;
      slug = slug + '-' + n;
    }
    const word = data[key].word || key;
    const letter = (fold(word)[0] || '').toUpperCase();
    const item = { slug, key, word, letter };
    bySlug.set(slug, item);
    list.push(item);
    if (!byFold.has(f)) byFold.set(f, []);
    byFold.get(f).push(key);
  });
  list.sort((a, b) => fold(a.word).localeCompare(fold(b.word)) || a.slug.localeCompare(b.slug));
  const slugByKey = new Map(list.map(it => [it.key, it.slug]));
  _index = { list, bySlug, byFold, slugByKey };
  return _index;
}

// [[slug, headword], ...] in A–Z order — what the browser searches.
function headwordList() {
  return getIndex().list.map(it => [it.slug, it.word]);
}

function bySlug(slug) {
  const it = getIndex().bySlug.get(String(slug || '').toLowerCase());
  if (!it) return null;
  const e = getEastons()[it.key];
  return { slug: it.slug, word: e.word || it.word, senses: e.senses || [] };
}

// A "See X" target → the slug of exactly one headword, or null. Same folding as
// search, then the Define plural rule. Two headwords folding alike ("hail",
// "hail!") count as ambiguous and stay unlinked.
function slugForTarget(name) {
  const idx = getIndex();
  const f = fold(name);
  if (!f) return null;
  const tries = [f];
  if (/es$/.test(f)) tries.push(f.slice(0, -2));
  if (/s$/.test(f))  tries.push(f.slice(0, -1));
  for (const t of tries) {
    const keys = idx.byFold.get(t);
    if (keys && keys.length === 1) return idx.slugByKey.get(keys[0]);
    if (keys && keys.length > 1) return null;
  }
  return null;
}

// ── Scripture references inside an entry ────────────────────────────────────
// Easton's writes references as plain text in its own abbreviations:
// "(Gen. 28:19)", "(1 Chr. 24:10)", a list "(Mark 14:36; Rom. 8:15)", verse
// lists "(1 Kings 15:1, 7, 8)", and book-less continuations "(13:4)",
// "(2:1, 4; 7:7)" that take the book named before them. Rules, all
// conservative — anything unsure stays plain text:
//   • a book is read with lib/asv's resolveBook (Easton's abbreviations included)
//     plus the few extra forms below; a capitalised word before a chapter:verse
//     that is NOT a book ("Ant. 18:5", Josephus) is left plain and ends the carry;
//   • a book-less "13:4" takes the last book only within the same sentence of
//     the same paragraph;
//   • ", 4" right after a reference is another verse of the same chapter;
//   • every reference must resolve to real verse text (NASB cache or ASV), or it
//     stays plain. Chapter-only references ("Gen. 20") stay plain.
const EXTRA_BOOKS = { eccles: 'Ecclesiastes', mat: 'Matthew' };
let _asv = null;
function asvLib() { return _asv || (_asv = require('./asv')); }

function bookFor(raw) {
  const a = asvLib();
  const b = a.resolveBook(raw);
  if (b) return b;
  const k = String(raw).toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  return EXTRA_BOOKS[k] || null;
}

const REF_RE = /(?:((?:[123]\s?)?[A-Z][a-z]+\.?(?: of [A-Z][a-z]+\.?)?)\s?)?(\d{1,3}):\s?(\d{1,3})(?:\s?[-–]\s?(\d{1,3}))?(?![\d:])/g;
const MORE_VERSES_RE = /^,\s?(\d{1,3})(?:\s?[-–]\s?(\d{1,3}))?(?![\d:])/;
const SENTENCE_END_RE = /[.!?]["”’)\]]*\s+["“(\[]?[A-Z]/;

function refString(book, ch, vs, ve) {
  return book + ' ' + ch + ':' + vs + (ve && ve > vs ? '-' + ve : '');
}
function verifiedRef(book, ch, vs, ve) {
  if (ve && ve < vs) return null;
  const r = refString(book, ch, vs, ve);
  return asvLib().resolve(r) ? r : null;
}

function findRefs(text) {
  const spans = [];
  let book = null, chapter = null, lastEnd = 0;
  REF_RE.lastIndex = 0;
  let m;
  while ((m = REF_RE.exec(text)) !== null) {
    const start = m.index;
    const before = text.slice(lastEnd, start);
    if (SENTENCE_END_RE.test(before)) { book = null; chapter = null; }
    const prevCh = start > 0 ? text[start - 1] : '';
    let end = REF_RE.lastIndex;
    lastEnd = end;
    if (m[1]) {
      const b = bookFor(m[1]);
      if (!b) { book = null; chapter = null; continue; }
      book = b;
    } else {
      if (/[\d.:]/.test(prevCh) || !book) continue;
    }
    chapter = parseInt(m[2], 10);
    const vs = parseInt(m[3], 10);
    const ve = m[4] ? parseInt(m[4], 10) : null;
    const ref = verifiedRef(book, chapter, vs, ve);
    // The text of the link: for a full reference, from the book on; for a
    // continuation, the numbers only.
    if (ref) spans.push({ start, end, kind: 'ref', ref });
    // ", 4" / ", 27-30" right after: more verses of the same chapter.
    let mm;
    while ((mm = MORE_VERSES_RE.exec(text.slice(end))) !== null) {
      const numStart = end + mm[0].indexOf(mm[1]);
      const numEnd   = end + mm[0].length;
      const r2 = verifiedRef(book, chapter, parseInt(mm[1], 10), mm[2] ? parseInt(mm[2], 10) : null);
      if (r2) spans.push({ start: numStart, end: numEnd, kind: 'ref', ref: r2 });
      end = numEnd;
    }
    REF_RE.lastIndex = end;
    lastEnd = end;
  }
  return spans;
}

// ── "(See MOSES.)" cross-references ─────────────────────────────────────────
// Targets are printed in capitals. Shown as published (capitals kept); a target
// that names exactly one headword becomes a link. "ATONEMENT, DAY OF" is tried
// whole first, then split at ";", " and ", and commas.
const CAPS_WORD = "[A-Z][A-Z'’-]+";
const CAPS_NAME = CAPS_WORD + '(?:\\s+' + CAPS_WORD + ')*';
const SEE_RE = new RegExp('\\b[Ss]ee(?:\\s+also)?\\s+(' + CAPS_NAME + '(?:\\s*(?:,|;|\\band\\b)\\s*' + CAPS_NAME + ')*)', 'g');

function seeSpans(text) {
  const spans = [];
  SEE_RE.lastIndex = 0;
  let m;
  while ((m = SEE_RE.exec(text)) !== null) {
    const run = m[1];
    const runStart = m.index + m[0].length - run.length;
    const whole = slugForTarget(run);
    if (whole) { spans.push({ start: runStart, end: runStart + run.length, kind: 'see', slug: whole }); continue; }
    // Split into parts, keeping their positions.
    const partRe = new RegExp(CAPS_NAME, 'g');
    const groups = [];
    run.split(/(\s*;\s*|\s+and\s+)/).reduce((pos, piece, i) => {
      if (i % 2 === 0 && piece) groups.push({ text: piece, at: pos });
      return pos + piece.length;
    }, 0);
    groups.forEach(g => {
      const gs = slugForTarget(g.text);
      if (gs) { spans.push({ start: runStart + g.at, end: runStart + g.at + g.text.length, kind: 'see', slug: gs }); return; }
      partRe.lastIndex = 0;
      let p;
      while ((p = partRe.exec(g.text)) !== null) {
        const s = slugForTarget(p[0]);
        if (s) spans.push({ start: runStart + g.at + p.index, end: runStart + g.at + p.index + p[0].length, kind: 'see', slug: s });
      }
    });
  }
  return spans;
}

// One sense → [{ t: 'text', v }, { t: 'ref', v, ref }, { t: 'see', v, slug }].
// The pieces' v values join back to the sense exactly as published.
function parseSense(text) {
  const s = String(text || '');
  const spans = seeSpans(s).concat(findRefs(s)).sort((a, b) => a.start - b.start);
  const out = [];
  let pos = 0;
  spans.forEach(sp => {
    if (sp.start < pos) return;            // overlap: first one wins
    if (sp.start > pos) out.push({ t: 'text', v: s.slice(pos, sp.start) });
    const v = s.slice(sp.start, sp.end);
    out.push(sp.kind === 'ref' ? { t: 'ref', v, ref: sp.ref } : { t: 'see', v, slug: sp.slug });
    pos = sp.end;
  });
  if (pos < s.length) out.push({ t: 'text', v: s.slice(pos) });
  return out;
}

function parseEntry(entry) {
  return (entry && Array.isArray(entry.senses) ? entry.senses : []).map(parseSense);
}

module.exports = { lookup, toMarkdown, fold, headwordList, bySlug, slugForTarget, parseEntry };
