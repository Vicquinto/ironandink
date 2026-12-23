'use strict';

// ─── Start here — five finished studies every member can read ────────────────
// The account in charge (Admin > Start here) tags five of its own Library
// studies "start-here", assigns each to one of the five DOCTRINES, and
// publishes. Publishing stores a separate copy; members read only that copy.
//
// Store: data/start_here.json
//   { ownerId,       // the account in charge (a user id, never an email or name)
//     assignments,   // { [studyId]: doctrine key }
//     published }    // null, or { publishedAt, studies: [{ key, content } × 5] }
// Written through the safe store (lib/jsonStore.js). A missing file is "nothing
// set up yet"; a damaged one is never overwritten and shows as a problem in Admin.
//
// Bible text: a saved study holds its verse text already inserted. The published
// copy must not (no NASB text may be kept past 30 days, lib/nasb.js), so
// analyzeStudy() turns every inserted quotation back into its {{verse:...}}
// marker, and refill() inserts today's text from the local cache (NASB, else the
// ASV) each time a study is opened. No network call and no AI call is made here.

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { createJsonStore, StoreUnreadableError } = require('./jsonStore');
const { resolve, parseReference, resolveBook, chapterVerses, injectSegments, injectWithAttribution,
  MARKER_RE, SUPERSCRIPT_RUN_RE, NASB_ATTRIBUTION } = require('./asv');
const { studyWordCount } = require('../public/js/study-badges');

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
function validStore(d) {
  if (!isObject(d)) return false;
  if (d.ownerId !== null && !(typeof d.ownerId === 'string' && d.ownerId)) return false;
  if (!isObject(d.assignments) || !Object.values(d.assignments).every(isDoctrine)) return false;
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
      pieces.push({ ref, block: true });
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
      pieces.push({ ref, block: false });
      pos = from + ref.length;
      INLINE_RE.lastIndex = pos;
    }
    text(line.slice(pos));
  });
  return pieces;
}

// Verse text still standing in the study's own words, outside every quotation.
function findLeftovers(pieces, problems) {
  const own = pieces.filter(p => p.text !== undefined).map(p => p.text);
  const chapters = new Map();
  const addChapter = (book, chapter) => { if (book) chapters.set(book + '|' + chapter, { book, chapter }); };
  pieces.forEach(p => { const r = p.ref && parseReference(p.ref); if (r) addChapter(r.book, r.chapter); });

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
    for (const m of t.matchAll(/((?:[1-3]\s+)?[A-Z][A-Za-z]+(?: of [A-Z][a-z]+)?)\.?\s+(\d{1,3})\b/g)) {
      addChapter(resolveBook(m[1]), m[2]);
    }
  });

  // Runs of NASB words from any chapter the study names.
  const ownWords = own.map(wordsOf);
  const runs = new Set();
  ownWords.forEach(w => { for (let i = 0; i + RUN_WORDS <= w.length; i++) runs.add(w.slice(i, i + RUN_WORDS).join(' ')); });
  const joined = ownWords.map(w => ' ' + w.join(' ') + ' ');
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
      if (w.length >= 5 && w.length < RUN_WORDS && joined.some(j => j.includes(' ' + w.join(' ') + ' '))) found.add(ref);
    });
    for (let i = 0; i + RUN_WORDS <= all.length; i++) {
      if (runs.has(all.slice(i, i + RUN_WORDS).map(x => x.word).join(' '))) found.add(all[i].ref);
    }
    found.forEach(ref => problems.push({ ref, start: startOf(nasbText(ref)),
      reason: 'Words of this NASB verse stand in the study’s own text, outside a quotation.' }));
  });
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

// → { ok, template, quotations, problems: [{ ref, start, reason }] }.
// template is null unless everything converted with certainty.
function analyzeStudy(content) {
  const problems = [];
  const original = String(content || '');
  if (!original.trim()) problems.push({ ref: '', start: '', reason: 'The study has no text.' });
  // The site's own credit line at the end goes; it comes back when NASB text is refilled.
  const body = original.replace(NOTICE_END_RE, '');
  for (const m of body.matchAll(MARKER_RE)) {
    problems.push({ ref: m[1], start: m[0], reason: 'The original holds a marker that was never filled in.' });
  }
  const pieces   = splitStudy(body, problems);
  const template = pieces.map(p => p.text !== undefined ? p.text : '{{verse:' + p.ref + '}}').join('');
  findLeftovers(pieces, problems);
  if (!problems.length) compareRefilled(template, pieces, problems);
  return {
    ok: !problems.length,
    template: problems.length ? null : template,
    quotations: pieces.filter(p => p.ref).length,
    problems,
  };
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

const hasTag = s => Array.isArray(s.tags) && s.tags.some(t => String(t).trim().toLowerCase() === TAG);
function taggedStudies(userId) {
  return readArray(STUDIES_PATH, 'Saved studies')
    .filter(s => s && s.id && s.userId === userId && hasTag(s))
    .sort((a, b) => (Date.parse(b.savedAt) || 0) - (Date.parse(a.savedAt) || 0));
}
function accountOf(userId) {
  const u = readArray(USERS_PATH, 'Accounts').find(x => x && x.id === userId);
  return u ? { name: u.fullName || 'Unnamed account', email: u.email || '' } : { name: 'An account that no longer exists', email: '' };
}

// Changes whenever a tagged study, its tag or its doctrine changes. The page
// sends back the one it was drawn from, so Publish never acts on a stale view.
function revisionOf(data, studies) {
  const rows = studies.map(s => [s.id, s.topic || '', s.savedAt || '', String(s.content || ''), data.assignments[s.id] || ''])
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
const checkAll = studies => new Map(studies.map(s => [s.id, analyzeStudy(s.content)]));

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
  const checks  = checkAll(studies);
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
        check: { ok: c.ok, quotations: c.quotations, problems: c.problems },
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
  const check = analyzeStudy(study.content);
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
  });
}
function release(userId) {
  return change(data => { requireOwner(data, userId); data.ownerId = null; data.assignments = {}; });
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
function publish(userId, revision) {
  return change(data => {
    requireOwner(data, userId);
    const studies = taggedStudies(userId);
    if (typeof revision !== 'string' || revision !== revisionOf(data, studies)) {
      throw new Refused(409, 'A study, tag or doctrine changed since this page loaded. Nothing was published. Check the list below, then publish again.');
    }
    const checks  = checkAll(studies);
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
  adminState, preview, claim, release, assign, publish, takeDown,
};
