'use strict';

// ─── Start here — five finished studies every member can read ────────────────
// The account in charge (Admin > Start here) tags five of its own Library
// studies "start-here", assigns each to one of the five DOCTRINES, and
// publishes. Publishing stores a separate copy; members read only that copy.
//
// Store: data/start_here.json
//   { ownerId,       // the account in charge (a user id, never an email or name)
//     assignments,   // { [studyId]: doctrine key }
//     published,     // null, or { publishedAt, studies: [{ key, content } × 5] }
//     rewordings }   // optional: { [studyId]: [{ studyHash, start, end, original, text }] }
// Written through the safe store (lib/jsonStore.js). A missing file is "nothing
// set up yet"; a damaged one is never overwritten and shows as a problem in Admin.
//
// Bible text: a saved study holds its verse text already inserted. The published
// copy must not (no NASB text may be kept past 30 days, lib/nasb.js), so
// analyzeStudy() turns every inserted quotation back into its {{verse:...}}
// marker, and refill() inserts today's text from the local cache (NASB, else the
// ASV) each time a study is opened. No network call and no AI call is made here.
//
// Rewordings: where a study's own sentence repeats NASB words outside a quotation,
// the account in charge can word that sentence differently for the members' copy.
// The saved study never changes. A rewording belongs to one exact study text (its
// hash) and one place in it; `original` is a hash too, so no verse words are stored.
//
// Kept studies: the tagged studies of the account in charge. Admin > Start here is
// their home, so the Library leaves them out of its lists and nobody can delete one
// (routes/library.js). Never stored: always worked out from the tag and `ownerId`.

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { createJsonStore, StoreUnreadableError } = require('./jsonStore');
const { resolve, parseReference, resolveBook, chapterVerses, injectSegments, injectWithAttribution,
  MARKER_RE, SUPERSCRIPT_RUN_RE, NASB_ATTRIBUTION } = require('./asv');
const { studyWordCount } = require('../public/js/study-badges');
const { isAdminRecord } = require('../routes/layout');

const STORE_PATH   = path.join(__dirname, '../data/start_here.json');
const STUDIES_PATH = path.join(__dirname, '../data/studies.json');
const USERS_PATH   = path.join(__dirname, '../data/users.json');
const TAG          = 'start-here';

// In the order members see them.
const DOCTRINES = [
  { key: 'total-depravity',            label: 'Total Depravity' },
  { key: 'unconditional-election',     label: 'Unconditional Election' },
  { key: 'definite-atonement',         label: 'Definite Atonement (Limited Atonement)' },
  { key: 'irresistible-grace',         label: 'Irresistible Grace' },
  { key: 'perseverance-of-the-saints', label: 'Perseverance of the Saints' },
];
const isDoctrine    = key => DOCTRINES.some(d => d.key === key);
const doctrineLabel = key => (DOCTRINES.find(d => d.key === key) || {}).label || '';

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
function validRewordings(list) {
  return Array.isArray(list) && list.every(r => isObject(r) && typeof r.studyHash === 'string' && typeof r.original === 'string' &&
    Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.start < r.end && typeof r.text === 'string' && !!r.text);
}
function validStore(d) {
  if (!isObject(d)) return false;
  if (d.ownerId !== null && !(typeof d.ownerId === 'string' && d.ownerId)) return false;
  if (!isObject(d.assignments) || !Object.values(d.assignments).every(isDoctrine)) return false;
  if (d.rewordings !== undefined && !(isObject(d.rewordings) && Object.values(d.rewordings).every(validRewordings))) return false;
  if (d.published === null) return true;
  const list = isObject(d.published) && d.published.studies;
  return Array.isArray(list) && list.length === DOCTRINES.length &&
    DOCTRINES.every(x => list.some(s => isObject(s) && s.key === x.key && typeof s.content === 'string' && s.content));
}
const store = createJsonStore(STORE_PATH, 'Start here', {
  empty: () => ({ ownerId: null, assignments: {}, published: null }),
  valid: validStore,
});

// ── Turning inserted quotations back into markers ────────────────────────────
// lib/asv.js inserts a verse in one of two forms:
//   block   > “TEXT” — REF (NASB 1995|ASV)      at the start of a line
//   inline  *“TEXT”* — REF                      anywhere else
// A quotation is converted only when its words are exactly the words now held for
// that reference, in the NASB or the ASV (letters and digits compared; verse
// numbers, spacing and punctuation aside). Anything else is a problem, never a guess.
const REF_SRC   = '(?:(?:1st|2nd|3rd|[1-3])\\s*)?[A-Za-z][A-Za-z.]*(?: [A-Za-z][A-Za-z.]*){0,3}\\s+\\d+(?:\\s*:\\s*\\d+)?(?:\\s*[-‒–—―]\\s*\\d+)?';
const REF_AT    = new RegExp('^' + REF_SRC);
const BLOCK_RE  = /^([ \t]*)> “(.*?)” — ([^()]+?) \((NASB 1995|ASV)\)/;
const INLINE_RE = /\*“([^*]+?)”\* — /g;
// A closing quotation mark, a dash and a Bible reference, in neither form above.
const LEFTOVER_RE = new RegExp('”\\*{0,2}\\s*[—–]\\s*(' + REF_SRC + ')', 'g');
const NOTICE_END_RE = new RegExp('\\s*\\*' + NASB_ATTRIBUTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\*\\s*$');

const RUN_WORDS = 10;   // this many NASB words in a row outside a quotation = quoted text

function wordsOf(text) {
  return String(text).replace(SUPERSCRIPT_RUN_RE, ' ').toLowerCase().replace(/['’‘]/g, '').match(/[a-z0-9]+/g) || [];
}
const letters = text => wordsOf(text).join('');
function startOf(text) {
  const w = String(text).replace(SUPERSCRIPT_RUN_RE, '').trim().split(/\s+/);
  return w.slice(0, 10).join(' ') + (w.length > 10 ? '…' : '');
}

function nasbText(ref) {
  const r = resolve(ref);
  return r && r.source === 'NASB 1995' ? r.text : null;
}
function asvText(ref) {
  const p = parseReference(ref);
  const chapter = p && chapterVerses(p.book, p.chapter);
  if (!chapter) return null;
  const out = chapter.filter(v => v.verse >= p.verseStart && v.verse <= p.verseEnd);
  return out.length === p.verseEnd - p.verseStart + 1 ? out.map(v => v.text).join(' ') : null;
}

// null when the quotation is certainly this reference's text, else the reason.
// label: the translation printed after a block quotation; null for an inline one.
function whyNotCertain(quote, ref, label) {
  const p = parseReference(ref);
  if (!p) return 'The reference could not be read.';
  const nasb = nasbText(ref), asv = asvText(ref), q = letters(quote);
  if (q && label !== 'ASV' && nasb && letters(nasb) === q) return null;
  if (q && label !== 'NASB 1995' && asv && letters(asv) === q) return null;
  if (!nasb && label !== 'ASV') {
    return 'The NASB text of ' + p.book + ' ' + p.chapter + ' is not held right now, so the quotation cannot be checked. ' +
      'Open that chapter on the Scripture page, then come back and check again.';
  }
  return 'Its words are not exactly the Bible text held for this reference.';
}

// The reference that starts `rest`. A range is tried first, then its first verse
// alone ("John 6:37" when the study's own text goes on "-40").
function referenceAt(rest) {
  const m = rest.match(REF_AT);
  if (!m) return [];
  const full = m[0], single = full.replace(/\s*[-‒–—―]\s*\d+$/, '');
  return (single === full ? [full] : [full, single]).filter(r => parseReference(r));
}

// The study as ordered pieces: { text } as written, or { ref, block } a quotation.
function splitStudy(content, problems) {
  const pieces = [];
  const text = t => {
    if (!t) return;
    const last = pieces[pieces.length - 1];
    if (last && last.text !== undefined) last.text += t; else pieces.push({ text: t });
  };
  content.split('\n').forEach((line, i) => {
    if (i) text('\n');
    let pos = 0;
    const b = line.match(BLOCK_RE);
    if (b) {
      const ref = b[3].trim(), why = whyNotCertain(b[2], ref, b[4]);
      if (why) problems.push({ ref, start: startOf(b[2]), reason: why });
      text(b[1]);
      pieces.push({ ref, block: true, raw: b[0].slice(b[1].length) });
      pos = b[0].length;
    }
    INLINE_RE.lastIndex = pos;
    let m;
    while ((m = INLINE_RE.exec(line))) {
      const from = m.index + m[0].length;
      const refs = referenceAt(line.slice(from));
      if (!refs.length) continue;               // not a Bible quotation (a creed, an author)
      const reasons = refs.map(r => whyNotCertain(m[1], r, null));
      const ok  = reasons.indexOf(null);
      const ref = refs[ok === -1 ? 0 : ok];
      if (ok === -1) problems.push({ ref, start: startOf(m[1]), reason: reasons[0] });
      text(line.slice(pos, m.index));
      pos = from + ref.length;
      pieces.push({ ref, block: false, raw: line.slice(m.index, pos) });
      INLINE_RE.lastIndex = pos;
    }
    text(line.slice(pos));
  });
  return pieces;
}

// Verse text still standing in the study's own words, outside every quotation.
// also: more pieces whose chapters are checked (the study before rewording, so a
// rewording cannot escape the check by dropping the reference).
// → the places where NASB words stand: [{ start, end, ref }], offsets in the text.
function findLeftovers(pieces, problems, also) {
  const own = pieces.filter(p => p.text !== undefined).map(p => p.text);
  const chapters = new Map();
  const addChapter = (book, chapter) => { if (book) chapters.set(book + '|' + chapter, { book, chapter }); };
  pieces.concat(also).forEach(p => { const r = p.ref && parseReference(p.ref); if (r) addChapter(r.book, r.chapter); });

  own.forEach(t => {
    for (const m of t.matchAll(LEFTOVER_RE)) {
      if (!parseReference(m[1]) && !parseReference(m[1].replace(/\s*[-‒–—―]\s*\d+$/, ''))) continue;
      const open = t.lastIndexOf('“', m.index);
      problems.push({ ref: m[1], start: startOf(t.slice(open === -1 ? Math.max(0, m.index - 60) : open + 1, m.index)),
        reason: 'It is not laid out the way the site inserts a verse.' });
    }
    const label = t.search(/\(NASB(?: 1995)?\)|Lockman|New American Standard Bible®/i);
    if (label !== -1) {
      problems.push({ ref: '', start: startOf(t.slice(Math.max(0, label - 60), label + 20)),
        reason: 'An NASB label or credit line stands here without a quotation that could be read.' });
    }
  });
  pieces.concat(also).forEach(p => {
    for (const m of (p.text || '').matchAll(/((?:[1-3]\s+)?[A-Z][A-Za-z]+(?: of [A-Z][a-z]+)?)\.?\s+(\d{1,3})\b/g)) {
      addChapter(resolveBook(m[1]), m[2]);
    }
  });

  // Runs of NASB words from any chapter the study names.
  const ownWords = own.map(wordsOf);
  const runs = new Set();
  ownWords.forEach(w => { for (let i = 0; i + RUN_WORDS <= w.length; i++) runs.add(w.slice(i, i + RUN_WORDS).join(' ')); });
  const joined = ownWords.map(w => ' ' + w.join(' ') + ' ');
  const placed = placedWords(pieces);
  const hits = [];
  const place = (words, ref) => placed.forEach(p => {
    for (let i = 0; i + words.length <= p.length; i++) {
      if (words.every((w, k) => p[i + k].word === w)) hits.push({ start: p[i].start, end: p[i + words.length - 1].end, ref });
    }
  });
  chapters.forEach(({ book, chapter }) => {
    const numbers = (chapterVerses(book, chapter) || []).map(v => v.verse);
    const all = [];
    const found = new Set();
    numbers.forEach(n => {
      const ref = book + ' ' + chapter + ':' + n, t = nasbText(ref);
      if (!t) return;
      const w = wordsOf(t);
      w.forEach(word => all.push({ word, ref, t }));
      // A short verse quoted whole.
      if (w.length >= 5 && w.length < RUN_WORDS && joined.some(j => j.includes(' ' + w.join(' ') + ' '))) { found.add(ref); place(w, ref); }
    });
    for (let i = 0; i + RUN_WORDS <= all.length; i++) {
      const run = all.slice(i, i + RUN_WORDS).map(x => x.word);
      if (runs.has(run.join(' '))) { found.add(all[i].ref); place(run, all[i].ref); }
    }
    // Always stopped, even where the exact place could not be worked out.
    found.forEach(ref => { if (!hits.some(h => h.ref === ref)) problems.push({ ref, start: startOf(nasbText(ref)), reason: VERSE_WORDS }); });
  });
  return hits;
}

const VERSE_WORDS = 'Words of this NASB verse stand in the study’s own text, outside a quotation.';

// Every word of the study's own text with its place, one list per text piece.
function placedWords(pieces) {
  let at = 0;
  return pieces.map(p => {
    const from = at;
    at += (p.text !== undefined ? p.text : p.raw).length;
    if (p.text === undefined) return [];
    const words = [...p.text.matchAll(/[a-z0-9]+(?:['’‘]+[a-z0-9]+)*/gi)].map(m => (
      { word: m[0].toLowerCase().replace(/['’‘]/g, ''), start: from + m.index, end: from + m.index + m[0].length }));
    // Placed only when these are the very words the check compared.
    return words.map(w => w.word).join(' ') === wordsOf(p.text).join(' ') ? words : [];
  });
}

// ── The passage to reword ────────────────────────────────────────────────────
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const BLOCK_START_RE = /^[ \t]*(?:(?:[-*+]|\d+[.)]|#{1,6}|>)[ \t]+)+/;

function balanced(t) {
  const n = ch => t.split(ch).length - 1;
  return n('*') % 2 === 0 && n('“') === n('”') && n('(') === n(')') && n('[') === n(']');
}

// The sentence of `masked` (the study with its quotations blanked out) holding
// [start, end). Where the sentence cannot be told apart with certainty (an
// abbreviation, a run across two sentences, unmatched quotation marks), the
// whole paragraph.
function sentenceAround(masked, start, end) {
  const lineStart = masked.lastIndexOf('\n', start - 1) + 1;
  const stop = masked.indexOf('\n', end);
  const line = masked.slice(lineStart, stop === -1 ? masked.length : stop);
  const lead = (line.match(BLOCK_START_RE) || [''])[0].length;
  const paragraph = { start: Math.min(lineStart + lead, start), end: lineStart + line.trimEnd().length, whole: 'paragraph' };
  if (masked.slice(start, end).includes('\n')) return paragraph;
  let from = paragraph.start, to = paragraph.end, sure = true, fromSure = true;
  for (const m of line.matchAll(/[.!?…]+[”’"'*)\]]*\s+/g)) {
    const endAt = lineStart + m.index + m[0].trimEnd().length, nextAt = lineStart + m.index + m[0].length;
    if (nextAt <= paragraph.start) continue;
    const word = (line.slice(0, m.index).match(/[A-Za-z]+$/) || [''])[0];
    const certain = m[0][0] !== '…' && !/^\.{2}/.test(m[0]) &&
      /^[“‘"'(*[]*[A-Z]/.test(masked.slice(nextAt)) &&
      (/^[!?]/.test(m[0]) || /[)\]”’*\d]$/.test(line.slice(0, m.index)) || (/[a-z]{2,}$/.test(word) && !resolveBook(word) && !ABBREVIATIONS.test(word)));
    if (nextAt <= start) { from = nextAt; fromSure = certain; }
    else if (endAt >= end) { to = endAt; if (!certain) sure = false; break; }
    else return paragraph;
  }
  return sure && fromSure && balanced(masked.slice(from, to)) ? { start: from, end: to, whole: 'sentence' } : paragraph;
}
const ABBREVIATIONS = /^(?:mr|mrs|ms|dr|st|rev|prof|sr|jr|vs|cf|viz|etc|al|ch|chap|vol|no|pp|vv|ver|sec|art|lit|ed|trans|approx|ca)$/i;

// The part of that sentence the box may change: the study's own words around
// [start, end), never a quotation or the punctuation that joins one.
function ownWordsAround(pieces, sentence, start) {
  let at = 0;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i], next = at + (p.text !== undefined ? p.text : p.raw).length;
    if (p.text !== undefined && start >= at && start < next) {
      let from = Math.max(sentence.start, at), to = Math.min(sentence.end, next);
      const t = p.text.slice(from - at, to - at);
      from += t.match(from === at && i > 0 ? /^[\s.,;:!?)\]”*—–-]*/ : /^\s*/)[0].length;
      to   -= t.match(to === next && i < pieces.length - 1 ? /[\s(\[“*—–:,;-]*$/ : /\s*$/)[0].length;
      return { start: from, end: to };
    }
    at = next;
  }
  return null;
}

// Refill the marker copy and compare it with the original: every piece of the
// study's own text must be identical, and every quotation in the same form.
function compareRefilled(template, pieces, problems) {
  const got = [];
  injectSegments(template, true, { verseNumbers: true }).forEach(s => {
    const last = got[got.length - 1];
    if (s.verse) got.push({ ref: s.ref, block: s.out.startsWith('> '), filled: s.source !== null });
    else if (last && last.text !== undefined) last.text += s.out;
    else got.push({ text: s.out });
  });
  const differs = where => problems.push({ ref: '', start: startOf(where),
    reason: 'The refilled study does not match the original here.' });
  for (let i = 0; i < Math.max(got.length, pieces.length); i++) {
    const a = pieces[i], b = got[i];
    const before = pieces.slice(0, i).reverse().find(p => p.text !== undefined && p.text.trim());
    const near = (a && a.text) || (before && before.text.trim().slice(-80)) || (a && a.ref) || '(the end of the study)';
    if (!a || !b) return differs(near);
    if (a.text !== undefined ? a.text !== b.text : (a.ref !== b.ref || a.block !== b.block || !b.filled)) return differs(near);
  }
}

// The original pieces with each rewording put in its exact place, and nothing else.
function applyRewordings(pieces, rewordings) {
  let at = 0;
  return pieces.map(p => {
    const from = at;
    at += (p.text !== undefined ? p.text : p.raw).length;
    if (p.text === undefined) return p;
    let t = p.text;
    rewordings.filter(r => r.start >= from && r.end <= at).sort((a, b) => b.start - a.start)
      .forEach(r => { t = t.slice(0, r.start - from) + r.text + t.slice(r.end - from); });
    return { text: t };
  });
}
const rewordingId = r => r.studyHash.slice(0, 16) + '-' + r.start + '-' + r.end;

// saved: the rewordings stored for this study (none for a plain check).
// → { ok, template, quotations, problems: [{ ref, start, reason, passage?, rewording? }], rewordings }.
//   problem.passage    a place that can be reworded: { id, whole, context, text, maxLength, hasQuotation }
//   problem.rewording  the id of the saved rewording the problem stands in
//   rewordings         [{ id, context, reworded, text, stale }] for the Admin tab
// template is null unless everything converted with certainty.
function analyzeStudy(content, saved) {
  const problems = [];
  const original = String(content || '');
  if (!original.trim()) problems.push({ ref: '', start: '', reason: 'The study has no text.' });
  // The site's own credit line at the end goes; it comes back when NASB text is refilled.
  const body = original.replace(NOTICE_END_RE, '');
  for (const m of body.matchAll(MARKER_RE)) {
    problems.push({ ref: m[1], start: m[0], reason: 'The original holds a marker that was never filled in.' });
  }
  const before = splitStudy(body, []);
  const masked = before.map(p => p.text !== undefined ? p.text : 'x'.repeat(p.raw.length)).join('');
  const hash   = sha(original);

  // A rewording counts only for this exact study text, at its one exact place.
  const inOnePiece = r => {
    const own = ownWordsAround(before, { start: r.start, end: r.end }, r.start);
    return !!own && own.start === r.start && own.end === r.end;
  };
  const used = [], stale = [];
  (saved || []).forEach(r => {
    const fits = r.studyHash === hash && r.end <= body.length && sha(body.slice(r.start, r.end)) === r.original &&
      inOnePiece(r) && !used.some(u => overlaps(u, r));
    (fits ? used : stale).push(r);
  });
  used.sort((a, b) => a.start - b.start);
  stale.forEach(r => problems.push({ ref: '', start: startOf(r.text), rewording: rewordingId(r),
    reason: 'The study changed after this wording was saved, so the wording is not used. Please write it again, or undo it.' }));

  const wanted  = applyRewordings(before, used);
  const members = wanted.map(p => p.text !== undefined ? p.text : p.raw).join('');
  const pieces  = splitStudy(members, problems);
  if (pieces.length !== wanted.length || pieces.some((p, i) => p.text !== wanted[i].text || p.ref !== wanted[i].ref || p.block !== wanted[i].block)) {
    problems.push({ ref: '', start: '', reason: 'A new wording changes how a Bible quotation beside it is read.' });
  }
  const template = pieces.map(p => p.text !== undefined ? p.text : '{{verse:' + p.ref + '}}').join('');

  // NASB words standing in the text: in a new wording, or in a passage of the original.
  const flagged = [];
  findLeftovers(pieces, problems, before).forEach(h => {
    let shift = 0, inside = null;
    used.forEach(r => {
      const place = { start: r.start + shift, end: r.start + shift + r.text.length };
      if (overlaps(h, place)) inside = r;
      else if (place.end <= h.start) shift += r.text.length - (r.end - r.start);
    });
    let sentence = null, own = null;
    if (!inside) {
      sentence = sentenceAround(masked, h.start - shift, h.end - shift);
      own = ownWordsAround(before, sentence, h.start - shift);
      inside = used.find(r => overlaps(r, own));
    }
    if (inside) flagged.push({ start: inside.start, end: inside.end, refs: [h.ref], rewording: rewordingId(inside) });
    else flagged.push({ start: own.start, end: own.end, refs: [h.ref], sentence });
  });
  const places = [];
  flagged.sort((a, b) => a.start - b.start || b.end - a.end).forEach(f => {
    const last = places[places.length - 1];
    if (!last || !overlaps(last, f)) { places.push(f); return; }
    if (f.end > last.end || (f.sentence && f.sentence.whole === 'paragraph')) last.sentence = f.sentence;
    last.end = Math.max(last.end, f.end);
    f.refs.forEach(r => { if (!last.refs.includes(r)) last.refs.push(r); });
  });
  const context = (s, list) => applyRewordings([{ text: body.slice(s.start, s.end) }],
    list.filter(r => r.start >= s.start && r.end <= s.end).map(r => ({ start: r.start - s.start, end: r.end - s.start, text: r.text })))[0].text;
  places.forEach(f => {
    const text = body.slice(f.start, f.end), ref = f.refs.join(', ');
    if (f.rewording) {
      problems.push({ ref, start: startOf(used.find(r => rewordingId(r) === f.rewording).text), rewording: f.rewording,
        reason: 'Words of this NASB verse still stand in or beside the new wording. Undo it and word the passage again.' });
      return;
    }
    problems.push({ ref, start: startOf(text), reason: VERSE_WORDS, passage: {
      id: rewordingId({ studyHash: hash, start: f.start, end: f.end }),
      whole: f.sentence.whole, context: body.slice(f.sentence.start, f.sentence.end), text,
      maxLength: Math.max(1000, text.length * 2),
      hasQuotation: before.some(p => p.raw) && masked.slice(f.sentence.start, f.sentence.end) !== body.slice(f.sentence.start, f.sentence.end),
    } });
  });

  if (!problems.length) compareRefilled(template, wanted, problems);
  return {
    ok: !problems.length,
    template: problems.length ? null : template,
    quotations: pieces.filter(p => p.ref).length,
    problems,
    rewordings: used.map(r => {
      const s = sentenceAround(masked, r.start, r.end);
      return { id: rewordingId(r), context: body.slice(s.start, s.end), reworded: context(s, used), text: r.text, stale: false };
    }).concat(stale.map(r => ({ id: rewordingId(r), context: '', reworded: r.text, text: r.text, stale: true }))),
  };
}

// The new wording as plain text: no HTML, no verse marker, and no more markup
// (asterisks, headings, lists) than the text it replaces.
function plainWording(value, passage) {
  const was = passage.text;
  let t = typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : '';
  t = t.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF]/g, '');
  t = (was.includes('\n') ? t.replace(/[^\S\n]+/g, ' ') : t.replace(/\s+/g, ' ')).trim();
  if (!wordsOf(t).length) throw new Refused(400, 'Please write the new wording first. It cannot be empty.');
  if (t.length > passage.maxLength) throw new Refused(400, 'That wording is too long. The limit here is ' + passage.maxLength.toLocaleString('en-US') + ' characters.');
  if (/[<{}]/.test(t) || /&[#\w]+;/.test(t)) throw new Refused(400, 'Please use plain words only, without HTML or verse markers (no <, { or }).');
  const count = (s, re) => (s.match(re) || []).length;
  const stars = count(t, /\*/g);
  if (stars > count(was, /\*/g) || (stars - count(was, /\*/g)) % 2 || count(t, />/g) > count(was, />/g) ||
      count(t, SUPERSCRIPT_RUN_RE) > count(was, SUPERSCRIPT_RUN_RE) ||
      count(t, /^\s*(?:#|---|[-*+]\s|\d+[.)]\s)/gm) > count(was, /^\s*(?:#|---|[-*+]\s|\d+[.)]\s)/gm)) {
    throw new Refused(400, 'Please use plain words only, without new formatting marks such as *, # or >. Existing pairs of * can stay or go together.');
  }
  return t;
}

// Today's verified text for a marker copy: NASB from the local cache, else the
// ASV, with the same labels, verse numbers and credit line as any study.
function refill(template) {
  return injectWithAttribution(template, undefined, { verseNumbers: true });
}

// ── Members ──────────────────────────────────────────────────────────────────
// Throws StoreUnreadableError if the file is damaged.
function publishedStudies() {
  const p = store.read().published;
  if (!p) return null;
  return DOCTRINES.map(d => ({ key: d.key, label: d.label, content: refill(p.studies.find(s => s.key === d.key).content) }));
}
function publishedStudy(key) {
  const p = store.read().published;
  const s = p && isDoctrine(key) && p.studies.find(x => x.key === key);
  return s ? { key, label: doctrineLabel(key), content: refill(s.content) } : null;
}
function isPublished() { return !!store.read().published; }

// ── The account in charge ────────────────────────────────────────────────────
class Refused extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra || {}; }
}

// Unlike the page reads elsewhere, a file that can't be read is an error here,
// never "no studies".
function readArray(p, label) {
  let v;
  try { v = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); }
  catch (err) { if (err.code === 'ENOENT') return []; v = null; }
  if (!Array.isArray(v)) throw new Refused(500, label + ' could not be read right now. Nothing was changed.');
  return v;
}

const isTag  = t => String(t).trim().toLowerCase() === TAG;
const hasTag = s => Array.isArray(s.tags) && s.tags.some(isTag);
function taggedStudies(userId) {
  return readArray(STUDIES_PATH, 'Saved studies')
    .filter(s => s && s.id && s.userId === userId && hasTag(s))
    .sort((a, b) => (Date.parse(b.savedAt) || 0) - (Date.parse(a.savedAt) || 0));
}
function accountOf(userId) {
  const u = readArray(USERS_PATH, 'Accounts').find(x => x && x.id === userId);
  return u ? { name: u.fullName || 'Unnamed account', email: u.email || '' } : { name: 'An account that no longer exists', email: '' };
}

// ── Kept studies ─────────────────────────────────────────────────────────────
// For the Library: null, or { keptIds } for the account in charge. Null leaves every
// study in the Library, so it is the answer whenever the Admin tab could not show
// them: the store is damaged, or the account in charge is no longer an admin.
function libraryView(userId, studies) {
  try {
    if (!userId || store.read().ownerId !== userId) return null;
    if (!isAdminRecord(readArray(USERS_PATH, 'Accounts').find(u => u && u.id === userId))) return null;
  } catch { return null; }
  return { keptIds: studies.filter(s => s && s.id && s.userId === userId && hasTag(s)).map(s => s.id) };
}

// null when this study may be deleted, else the refusal. If the store can't be read,
// a tagged study might be a kept one, so it is not deleted.
function deleteRefusal(study) {
  if (!hasTag(study)) return null;
  let ownerId;
  try { ownerId = store.read().ownerId; }
  catch { return new Refused(500, 'This study could not be checked against Start here right now, so it was not deleted. Nothing was changed.'); }
  return ownerId && study.userId === ownerId
    ? new Refused(409, 'This study is kept in Start here. Return it to your Library before deleting it.') : null;
}

// Takes off the start-here tag and brings the study out of the archive; nothing else
// in it changes. One synchronous step, like every other write to studies.json.
function returnToLibrary(userId, studyId) {
  requireOwner(store.read(), userId);
  const all   = readArray(STUDIES_PATH, 'Saved studies');
  const study = all.find(s => s && s.id && s.id === studyId && s.userId === userId && hasTag(s));
  if (!study) throw new Refused(404, 'That study is not tagged ' + TAG + ' in this account.');
  study.tags = study.tags.filter(t => !isTag(t));
  if (study.archived === true || study.archivedAt) { study.archived = false; study.archivedAt = null; }
  const tmp = `${STUDIES_PATH}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, STUDIES_PATH);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
}

// Changes whenever a tagged study, its tag, its doctrine or a rewording changes. The page
// sends back the one it was drawn from, so Publish never acts on a stale view.
function revisionOf(data, studies) {
  const rows = studies.map(s => [s.id, s.topic || '', s.savedAt || '', String(s.content || ''), data.assignments[s.id] || '', rewordingsOf(data, s.id)])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return crypto.createHash('sha256').update(JSON.stringify([data.ownerId, rows])).digest('hex');
}

// Everything standing between these studies and Publish, in plain words.
function whatIsMissing(data, studies, checks) {
  const out = [];
  if (studies.length !== DOCTRINES.length) {
    out.push((studies.length === 1 ? '1 study is' : studies.length + ' studies are') + ' tagged ' + TAG + '. Exactly five are needed.');
  }
  DOCTRINES.forEach(d => {
    const n = studies.filter(s => data.assignments[s.id] === d.key).length;
    if (!n) out.push(d.label + ' has no study.');
    else if (n > 1) out.push(d.label + ' has ' + (n === 2 ? 'two' : n) + ' studies. It needs exactly one.');
  });
  studies.forEach(s => {
    if (!data.assignments[s.id]) out.push('“' + s.topic + '” has no doctrine chosen.');
    checks.get(s.id).problems.forEach(p => out.push('“' + s.topic + '”' + (p.ref ? ', ' + p.ref : '') + ': ' + p.reason +
      (p.start ? ' It starts: “' + p.start + '”' : '')));
  });
  return out;
}
const checkAll = (data, studies) => new Map(studies.map(s => [s.id, analyzeStudy(s.content, rewordingsOf(data, s.id))]));

// A file written before rewordings existed has none.
const rewordingsOf = (data, studyId) => (data.rewordings && data.rewordings[studyId]) || [];

function requireOwner(data, userId) {
  if (!data.ownerId) throw new Refused(409, 'No account is set for Start here yet.');
  if (data.ownerId !== userId) throw new Refused(403, 'Start here is managed by another account.');
}

// What the Admin tab shows. Another admin learns only which account is in charge.
function adminState(userId) {
  const data = store.read();
  if (!data.ownerId) {
    return { mode: 'unset', account: Object.assign(accountOf(userId), { tagged: taggedStudies(userId).length }) };
  }
  if (data.ownerId !== userId) return { mode: 'other', inCharge: accountOf(data.ownerId) };
  const studies = taggedStudies(userId);
  const checks  = checkAll(data, studies);
  const missing = whatIsMissing(data, studies, checks);
  return {
    mode: 'owner',
    account: accountOf(userId),
    doctrines: DOCTRINES,
    studies: studies.map(s => {
      const c = checks.get(s.id);
      return {
        id: s.id, title: s.topic || 'Untitled study', savedAt: s.savedAt || s.createdAt || null,
        words: studyWordCount(s.content), doctrine: data.assignments[s.id] || '',
        check: { ok: c.ok, quotations: c.quotations, problems: c.problems, rewordings: c.rewordings },
      };
    }),
    missing, canPublish: !missing.length,
    revision: revisionOf(data, studies),
    publishedAt: data.published ? data.published.publishedAt || null : null,
    isPublished: !!data.published,
  };
}

// One tagged study exactly as members would see it, from its converted copy.
function preview(userId, studyId) {
  const data = store.read();
  requireOwner(data, userId);
  const study = taggedStudies(userId).find(s => s.id === studyId);
  if (!study) throw new Refused(404, 'That study is not tagged ' + TAG + ' in this account.');
  const check = analyzeStudy(study.content, rewordingsOf(data, study.id));
  if (!check.ok) throw new Refused(409, 'This study’s Bible quotations do not all convert cleanly, so it cannot be shown as members would see it. See Admin > Start here for what to fix.');
  return { label: doctrineLabel(data.assignments[study.id]) || 'No doctrine chosen yet', content: refill(check.template) };
}

// Changes: each runs as one step in the store's queue, and a refusal writes nothing.
function change(fn) {
  return store.update(data => { fn(data); return { changed: true }; });
}
function claim(userId) {
  return change(data => {
    if (data.ownerId) throw new Refused(data.ownerId === userId ? 409 : 403, 'An account is already in charge of Start here.');
    if (!taggedStudies(userId).length) throw new Refused(400, 'This account has no studies tagged ' + TAG + '.');
    data.ownerId = userId;
    data.assignments = {};
    delete data.rewordings;
  });
}
function release(userId) {
  return change(data => { requireOwner(data, userId); data.ownerId = null; data.assignments = {}; delete data.rewordings; });
}
function assign(userId, studyId, doctrine) {
  return change(data => {
    requireOwner(data, userId);
    if (doctrine !== '' && !isDoctrine(doctrine)) throw new Refused(400, 'Choose one of the five doctrines.');
    const study = taggedStudies(userId).find(s => s.id === studyId);
    if (!study) throw new Refused(404, 'That study is not tagged ' + TAG + ' in this account.');
    if (doctrine) data.assignments[study.id] = doctrine; else delete data.assignments[study.id];
  });
}
// passageId names the exact study text and place it was read from, so a study
// that changed since the page loaded has no such passage any more.
function reword(userId, studyId, passageId, text) {
  return change(data => {
    requireOwner(data, userId);
    const study = taggedStudies(userId).find(s => s.id === studyId);
    if (!study) throw new Refused(404, 'That study is not tagged ' + TAG + ' in this account.');
    const saved   = rewordingsOf(data, study.id);
    const now     = analyzeStudy(study.content, saved);
    const flagged = now.problems.find(p => p.passage && p.passage.id === passageId);
    if (!flagged) throw new Refused(409, 'The study or this passage changed since this page loaded. Nothing was saved. Press “Check again” and word it again.');
    const wording = plainWording(text, flagged.passage);
    const [start, end] = passageId.split('-').slice(1).map(Number);
    const added = { studyHash: sha(study.content), start, end, original: sha(flagged.passage.text), text: wording };
    // The same words saved before the study changed: this wording takes its place.
    const old  = saved.find(r => r.original === added.original && r.studyHash !== added.studyHash);
    const next = saved.filter(r => r !== old).concat(added);
    const after = analyzeStudy(study.content, next);
    const still = after.problems.find(p => p.rewording === rewordingId(added));
    if (still) throw new Refused(400, 'Not saved. Words of ' + still.ref + ' in the NASB still stand in this wording. Please change it further.');
    const known = new Set(now.problems.map(p => p.ref + '|' + p.start + '|' + p.reason));
    const fresh = after.problems.find(p => !known.has(p.ref + '|' + p.start + '|' + p.reason));
    if (fresh) throw new Refused(400, 'Not saved. ' + (fresh.ref ? fresh.ref + ': ' : '') + fresh.reason);
    data.rewordings = Object.assign({}, data.rewordings, { [study.id]: next });
  });
}
function undoRewording(userId, studyId, id) {
  return change(data => {
    requireOwner(data, userId);
    const study = taggedStudies(userId).find(s => s.id === studyId);
    if (!study) throw new Refused(404, 'That study is not tagged ' + TAG + ' in this account.');
    const saved = rewordingsOf(data, study.id);
    const next  = saved.filter(r => rewordingId(r) !== id);
    if (next.length === saved.length) throw new Refused(409, 'That wording is not saved any more.');
    data.rewordings[study.id] = next;
    if (!next.length) delete data.rewordings[study.id];
  });
}
function publish(userId, revision) {
  return change(data => {
    requireOwner(data, userId);
    const studies = taggedStudies(userId);
    if (typeof revision !== 'string' || revision !== revisionOf(data, studies)) {
      throw new Refused(409, 'A study, tag or doctrine changed since this page loaded. Nothing was published. Check the list below, then publish again.');
    }
    const checks  = checkAll(data, studies);
    const missing = whatIsMissing(data, studies, checks);
    if (missing.length) throw new Refused(400, 'Nothing was published.', { missing });
    data.published = {
      publishedAt: new Date().toISOString(),
      studies: DOCTRINES.map(d => ({ key: d.key, content: checks.get(studies.find(s => data.assignments[s.id] === d.key).id).template })),
    };
  });
}
function takeDown(userId) {
  return change(data => {
    requireOwner(data, userId);
    if (!data.published) throw new Refused(409, 'Nothing is published right now.');
    data.published = null;
  });
}

module.exports = {
  DOCTRINES, TAG, Refused, StoreUnreadableError,
  analyzeStudy, refill,
  isPublished, publishedStudies, publishedStudy,
  libraryView, deleteRefusal, returnToLibrary,
  adminState, preview, claim, release, assign, reword, undoRewording, publish, takeDown,
};
