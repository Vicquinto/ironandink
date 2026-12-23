'use strict';

// ─── The one way text reaches the AI ─────────────────────────────────────────
// No NASB text may be sent to the AI. Every request is built with aiRequest():
//
//   client.messages.create(aiRequest({ model, max_tokens, system, messages }))
//
// It returns a copy of the request in which each NASB quotation is its
// {{verse:Reference}} marker with the ASV wording beside it, and NASB words inside
// an ordinary sentence are their reference, e.g. [Romans 8:28]. What is stored and
// what the member sees never change. scripts/check-ai-text.js fails if a request
// is built any other way.
//
// Everything in a request is prepared unless a caller says otherwise, by wrapping
// part of the text (the wrapping is taken off again here):
//   ours(text)            the site's own prompts: sent exactly as written
//   typed(text)           words a member typed: sent exactly as typed
//   reply(text)           an earlier AI reply: references only, no ASV wording
//   draft(text)           text the AI may hand back (Writing): references in place,
//                         and the ASV in a list after it, so it is not copied along
//   passage(text, about)  what the member highlighted (see preparePassage)
// An assistant message is always treated as reply().
//
// If preparing fails, aiRequest throws and nothing is sent. The error never holds
// any of the text. No network call is made here.

const crypto = require('crypto');
const nasb = require('./nasb');
const { parseReference, resolveBook, chapterVerses, resolve, BOOKS, MARKER_RE, SUPERSCRIPT_RUN_RE } = require('./asv');

const RUN_WORDS   = 10;   // this many NASB words in a row = quoted text (as in lib/start-here.js)
const SHORT_WORDS = 5;    // a whole verse, or a quotation, shorter than this is not looked for

// For the system prompt of every feature that reads study or Scripture text.
const READER_RULE =
  'BIBLE TEXT IN WHAT YOU ARE GIVEN: The reader is seeing the NASB 1995. You are not given its words. ' +
  'Where a verse is quoted for the reader, you see {{verse:Reference}} instead, and beside it (or in a list at the end) ' +
  'the ASV wording in square brackets, which the reader does not see. A reference alone in square brackets, such as [Romans 8:28], stands where a ' +
  'sentence uses words of that verse; read it as part of the sentence. The ASV is given only for reference: ' +
  'do not quote it, do not build a point on its wording, and never copy its brackets or the list into your answer. ' +
  'Refer to God as "the LORD", not "Jehovah", unless the reader asks about that name. ' +
  'To show a verse, write only its {{verse:Book Chapter:Verse}} marker, and the site fills in the text the reader sees. ' +
  'A quotation labeled (ASV) is one the reader does see in the ASV. Never mention these arrangements to the reader.';

const UNMATCHED_MESSAGE = "We couldn't match that passage to a verse. Please highlight a shorter part of it, or type the reference with your question.";

// ── Words and places ─────────────────────────────────────────────────────────
// Case, spacing, punctuation and verse numbers aside, as lib/start-here.js compares.
function wordsAt(text) {
  const plain = String(text).replace(SUPERSCRIPT_RUN_RE, m => ' '.repeat(m.length));
  return [...plain.matchAll(/[a-z0-9]+(?:['’‘]+[a-z0-9]+)*/gi)].map(m => ({
    word: m[0].toLowerCase().replace(/['’‘]/g, ''), start: m.index, end: m.index + m[0].length }));
}
const letters = text => wordsAt(text).map(w => w.word).join('');

// Every word the ASV and the held NASB use, as numbers.
const vocab = new Map();
const idOf = w => { let i = vocab.get(w); if (!i) { i = vocab.size + 1; vocab.set(w, i); } return i; };
function loadVocab() {
  if (vocab.size) return;
  BOOKS.forEach(book => {
    for (let n = 1, list; (list = chapterVerses(book, n)); n++) list.forEach(v => wordsAt(v.text).forEach(w => idOf(w.word)));
  });
}

// Small capitals once came through split ("L ord"). Read as one word when only
// the joined form is a word.
function joinSplit(list) {
  loadVocab();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i], b = list[i + 1];
    if (b && /^[a-z]$/.test(a.word) && !vocab.has(b.word) && vocab.has(a.word + b.word)) {
      out.push({ ...a, word: a.word + b.word, end: b.end });
      i++;
    } else out.push(a);
  }
  return out;
}
const wordsOf = text => joinSplit(wordsAt(text)).map(w => w.word);

// The NASB chapters held now, as word numbers. A refreshed chapter is a new object
// in the store, so it is read again; an expired one is never used.
const chapters = new Map();
let heldNow = null;   // the list, kept while one request is prepared
function heldChapters() {
  if (heldNow) return heldNow;
  const list = [], seen = new Set();
  nasb.cachedChapters().forEach(({ book, chapter }) => {
    const map = nasb.lookupChapterMap(book, chapter);
    if (!map) return;
    const key = book + '|' + chapter;
    seen.add(key);
    let c = chapters.get(key);
    if (!c || c.map !== map) {
      const ids = [], verse = [];
      Object.keys(map).map(Number).filter(Number.isFinite).sort((a, b) => a - b).forEach(n => {
        const r = resolve(book + ' ' + chapter + ':' + n);
        if (r && r.source === 'NASB 1995') wordsOf(r.text).forEach(w => { ids.push(idOf(w)); verse.push(n); });
      });
      c = { key, book, chapter: String(chapter), map, ids, verse };
      chapters.set(key, c);
      eachRun(ids, noteRun);
    }
    list.push(c);
  });
  chapters.forEach((_, key) => { if (!seen.has(key)) chapters.delete(key); });
  return list;
}

// Every RUN_WORDS words in a row become one number. `seenRuns` remembers (as bits,
// never the words) which numbers the held chapters have had, so text with no NASB
// words in it is passed without reading the whole Bible. A bit too many only means
// a closer look; one is never missing.
const P = 1000003;
let P9 = 1;
for (let i = 1; i < RUN_WORDS; i++) P9 = Math.imul(P9, P);
function eachRun(v, visit) {
  let h = 0;
  for (let j = 0; j < v.length; j++) {
    if (j >= RUN_WORDS) h = (h - Math.imul(v[j - RUN_WORDS], P9)) | 0;
    h = (Math.imul(h, P) + v[j]) | 0;
    if (j >= RUN_WORDS - 1) visit(h, j - RUN_WORDS + 1);
  }
}
const seenRuns = new Uint32Array(1 << 22);
const bitsOf = h => [h >>> 5, Math.imul(h, 0x9E3779B1) >>> 5, Math.imul(h ^ (h >>> 15), 0x85EBCA6B) >>> 5];
function noteRun(h) { bitsOf(h).forEach(b => { seenRuns[b >>> 5] |= 1 << (b & 31); }); }
const maybeHeld = h => bitsOf(h).every(b => seenRuns[b >>> 5] & (1 << (b & 31)));

const refString = (book, chapter, from, to) => book + ' ' + chapter + ':' + from + (to > from ? '-' + to : '');

function versesOf(ref, source) {
  const p = typeof ref === 'string' ? parseReference(ref) : ref;
  if (!p || p.verseEnd - p.verseStart > 200) return null;
  if (source === 'NASB') {
    const r = resolve(refString(p.book, p.chapter, p.verseStart, p.verseEnd));
    return r && r.source === 'NASB 1995' ? r.verses : null;
  }
  const list = (chapterVerses(p.book, p.chapter) || []).filter(v => v.verse >= p.verseStart && v.verse <= p.verseEnd);
  return list.length ? list.map(v => ({ n: v.verse, text: v.text })) : null;
}
const plainOf = verses => verses.map(v => v.text).join(' ');
const SUPER = '⁰¹²³⁴⁵⁶⁷⁸⁹';
function asvWording(ref) {
  const v = versesOf(ref, 'ASV');
  if (!v) return null;
  return v.length === 1 ? v[0].text : v.map(x => String(x.n).replace(/\d/g, d => SUPER[+d]) + x.text).join(' ');
}

// The ASV's "Jehovah" stands where the NASB has "LORD" (or "GOD").
const sameName = words => words.map(w => (w === 'jehovah' ? 'lord' : w));

// Pairs of places where two word lists agree, in order (longest common subsequence).
function align(a, b) {
  if (a.length * b.length > 4e6) return [];
  const w = b.length + 1, t = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
  }
  return pairs;
}
function findIn(part, whole) {
  if (!part.length) return -1;
  for (let i = 0; i + part.length <= whole.length; i++) if (part.every((x, k) => whole[i + k] === x)) return i;
  return -1;
}

// ── Quotations with a reference ──────────────────────────────────────────────
const REF_SRC = '(?:(?:1st|2nd|3rd|[1-3])\\s*)?[A-Za-z][A-Za-z.]*(?: [A-Za-z][A-Za-z.]*){0,3}\\s+\\d+(?:\\s*:\\s*\\d+)?(?:\\s*[-‒–—―]\\s*\\d+)?';
const REF_AT  = new RegExp('^' + REF_SRC);
// A closing quotation mark, then a dash or an opening bracket, where a reference may follow.
const CLOSE_RE = /[”"][’']?([*_]{0,3})[.,;]?\s*(?:([—–―]|--?)\s*|([([])\s*(?:see |cf\.? )?)(?=[A-Za-z1-3])/g;
const LABEL_RE = /^(?:\s*,?\s*[([]?\s*)(NASB(?:\s*(?:1995|95))?|New American Standard(?: Bible)?®?(?:,? 1995)?|ASV|KJV|NKJV|ESV|NIV|NLT|LSB|CSB|HCSB|RSV|NRSV|NET|YLT|WEB)\b\s*[)\]]?/;
// The credit line, wherever it stands, with or without its asterisks.
const NOTICE_RE = /\n*[ \t]*\*?New American Standard Bible®?, Copyright © 1995[^\n]*?lockman\.org\.?\*?/gi;

function referencesAt(rest) {
  const m = rest.match(REF_AT);
  if (!m) return [];
  const full = m[0], single = full.replace(/\s*[-‒–—―]\s*\d+$/, '');
  return (single === full ? [full] : [full, single]).filter(r => parseReference(r));
}

// → [{ start, end, ref, keep? | other? | shape }], in order. Only shape 'replace'
// must go; keep is exactly the ASV; other carries another translation's label.
function quotationsIn(text) {
  const out = [];
  let floor = 0;
  CLOSE_RE.lastIndex = 0;
  let m;
  while ((m = CLOSE_RE.exec(text))) {
    const close = m.index, after = CLOSE_RE.lastIndex;
    const refs = referencesAt(text.slice(after, after + 80));
    if (!refs.length) { CLOSE_RE.lastIndex = close + 1; continue; }

    const para = Math.max(floor, text.lastIndexOf('\n\n', close) + 1);
    const opens = [];
    for (let i = para; i < close; i++) if (text[i] === '“' || text[i] === '"') opens.push(i);
    if (!opens.length) opens.push(para);   // a highlight that began inside the quotation
    const bare = i => (text[i] === '“' || text[i] === '"') ? i + 1 : i;

    // The words exactly as held for one of the references.
    let best = null, exact = null;
    for (const ref of refs) {
      const n = versesOf(ref, 'NASB'), a = versesOf(ref, 'ASV');
      const nasbLetters = n && letters(plainOf(n)), asvLetters = a && letters(plainOf(a));
      for (const open of opens) {
        const q = letters(text.slice(bare(open), close));
        if (q && q === nasbLetters) exact = { open, ref, nasb: true };
        else if (q && q === asvLetters) exact = { open, ref, nasb: false };
        if (exact) break;
      }
      if (exact) break;
    }
    if (!exact) {
      // Otherwise the opening mark that takes in most of the verse and least else,
      // judged by the ASV when the NASB chapter is not held.
      const ref = refs.find(r => versesOf(r, 'ASV') || versesOf(r, 'NASB')) || refs[0];
      const like = ['NASB', 'ASV'].map(s => versesOf(ref, s)).filter(Boolean).map(v => sameName(wordsOf(plainOf(v))));
      // The site's own layouts show where a quotation starts: *“ for one in a
      // sentence, the start of the line for a labeled one.
      const lineStart = i => /(?:^|\n)[ \t]*(?:>[ \t]*)?[*_]*$/.test(text.slice(Math.max(0, i - 12), i));
      const sure = m[1] === '*' ? opens.filter(i => text[i - 1] === '*')
        : LABEL_RE.test(text.slice(after + ref.length, after + ref.length + 60)) ? opens.filter(lineStart) : [];
      const found = (sure.length ? sure.slice(-1) : opens.slice(-12)).map(open => {
        const words = sameName(wordsOf(text.slice(bare(open), close)));
        const same = Math.max(0, ...like.map(v => align(words, v).length));
        const part = like.some(v => findIn(words, v) !== -1);
        const score = 2 * same - words.length;
        return { open, ref, score, same, words: words.length, part };
      });
      best = found.reduce((x, y) => (y.score > x.score ? y : x));
      // Speech inside the verse has its own mark: a mark just before it, still
      // open, is where the quotation starts.
      best = found.find(x => x.open < best.open && x.score >= best.score - 5 && text[x.open] === '“' &&
        !/[”\n]/.test(text.slice(x.open, best.open))) || best;
    }
    const hit = exact || best;
    const stars = m[1] || '';
    let start = hit.open;
    while (stars && /[*_]/.test(text[start - 1] || '') && hit.open - start < stars.length) start--;
    let end = after + hit.ref.length;
    const labelled = text.slice(end, end + 60).match(LABEL_RE);
    const label = labelled ? labelled[1].replace(/\s+/g, ' ') : '';
    const nasbLabel = /^N(?:ASB|ew American)/.test(label);
    const inBrackets = !!m[3];
    const siteShape = !inBrackets && ((/^\*$/.test(stars) && text[hit.open - 1] === '*') || (!!label && /(?:^|\n)[ \t]*(?:>[ \t]*)?$/.test(text.slice(0, hit.open))));
    const item = { start, end, ref: hit.ref.replace(/\s+/g, ' ').trim() };

    if (exact && !exact.nasb && !nasbLabel) item.keep = true;
    else if (label && !nasbLabel && label !== 'ASV' && !(exact && exact.nasb)) item.other = true;
    else if (exact || nasbLabel || siteShape ||
      (hit.words >= SHORT_WORDS && (hit.part || hit.same >= 0.4 * hit.words) && (!inBrackets || hit.part || hit.words >= RUN_WORDS))) item.replace = true;
    if (!item.keep && !item.other && !item.replace) { CLOSE_RE.lastIndex = close + 1; continue; }

    // The label goes with the quotation. A bracketed reference keeps its brackets.
    if (!item.other && inBrackets) {
      item.end = close + m[0].replace(/\s*[([][^([]*$/, '').length;
      const rest = text.slice(item.end).match(/^\s*[([][^)\]\n]{0,60}[)\]]/);
      if (rest) item.end += rest[0].length;
    } else if (labelled) {
      item.end = end + (/[([]/.test(labelled[0]) || nasbLabel ? labelled[0].length : 0);
    }
    out.push(item);
    floor = CLOSE_RE.lastIndex = Math.max(item.end, close + 1);
  }
  return out;
}

// ── NASB words standing in ordinary sentences ────────────────────────────────
// `blocked` spans (quotations already dealt with) are skipped. Runs of RUN_WORDS
// are looked for in every chapter held; a short verse quoted whole, in the
// chapters the text names. → [{ start, end, ref }]
function namedChapters(text) {
  const named = new Set();
  for (const m of text.matchAll(/((?:[1-3]\s+)?[A-Z][A-Za-z]+(?: of [A-Z][a-z]+)?)\.?\s+(\d{1,3})\b/g)) {
    const book = resolveBook(m[1]);
    if (book) named.add(book + '|' + m[2]);
  }
  return named;
}

function runsIn(text, blocked, named) {
  const held = heldChapters();
  if (!held.length) return [];
  let at = 0;
  const tokens = [];   // null where a blocked span breaks the text
  joinSplit(wordsAt(text)).forEach(w => {
    while (at < blocked.length && blocked[at].end <= w.start) { at++; tokens.push(null); }
    if (at < blocked.length && w.end > blocked[at].start) return;
    tokens.push({ ...w, id: vocab.get(w.word) || 0 });
  });
  const ids = tokens.map(t => (t ? t.id : 0));

  const wanted = new Map();
  eachRun(ids, (h, i) => {
    if (!maybeHeld(h)) return;
    for (let k = 0; k < RUN_WORDS; k++) if (!ids[i + k]) return;
    const l = wanted.get(h);
    if (l) l.push(i); else wanted.set(h, [i]);
  });
  const matches = [];
  held.forEach(c => {
    const known = named.has(c.key), v = c.ids, open = new Map();
    if (wanted.size) {
      eachRun(v, (h, from) => {
        const l = wanted.get(h);
        if (l) l.forEach(i => {
          for (let k = 0; k < RUN_WORDS; k++) if (ids[i + k] !== v[from + k]) return;
          const run = open.get(from - i);
          if (run && run.to === i + RUN_WORDS - 2) run.to++;
          else { const r = { from: i, to: i + RUN_WORDS - 1, c, shift: from - i, known }; open.set(from - i, r); matches.push(r); }
        });
      });
    }
    if (!known) return;
    for (let a = 0; a < v.length;) {
      let b = a;
      while (b < v.length && c.verse[b] === c.verse[a]) b++;
      if (b - a >= SHORT_WORDS && b - a < RUN_WORDS) {
        for (let i = 0; i + (b - a) <= ids.length; i++) {
          let k = 0;
          while (k < b - a && ids[i + k] === v[a + k]) k++;
          if (k === b - a) matches.push({ from: i, to: i + k - 1, c, shift: a - i, known });
        }
      }
      a = b;
    }
  });

  // Longest first, a chapter the text names before one it does not; what a longer
  // match already covers is not named twice.
  const taken = new Uint8Array(ids.length), out = [];
  matches.sort((x, y) => (y.to - y.from) - (x.to - x.from) || y.known - x.known).forEach(r => {
    for (let i = r.from; i <= r.to;) {
      if (taken[i]) { i++; continue; }
      let e = i;
      while (e < r.to && !taken[e + 1]) e++;
      for (let k = i; k <= e; k++) taken[k] = 1;
      out.push({ start: tokens[i].start, end: tokens[e].end,
        ref: refString(r.c.book, r.c.chapter, r.c.verse[i + r.shift], r.c.verse[e + r.shift]) });
      i = e + 1;
    }
  });
  return out.sort((a, b) => a.start - b.start);
}

// ── Preparing one text ───────────────────────────────────────────────────────
// mode: 'asv'   the marker, with the ASV wording beside it
//       'refs'  the marker alone (earlier AI replies)
//       'list'  the marker alone, its reference added to `list`
// runsToo: also give the ASV for words found in a sentence (a highlighted passage).
function prepare(text, mode, list, runsToo) {
  const body = String(text).replace(NOTICE_RE, '');
  if (!/[a-z]/i.test(body)) return body;
  const quotes = quotationsIn(body);
  const edits = [];
  const asvNote = ref => {
    if (mode === 'refs') return '';
    if (mode === 'list') { if (list && !list.includes(ref)) list.push(ref); return ''; }
    const t = asvWording(ref);
    return t ? ' [ASV, for reference only: “' + t + '”]' : '';
  };
  const marker = q => '{{verse:' + q.ref + '}}' + asvNote(q.ref);
  // Markers already in the text are left alone.
  const markers = [...body.matchAll(MARKER_RE)].map(m => ({ start: m.index, end: m.index + m[0].length }));
  const fixed = quotes.filter(q => q.replace || q.keep);
  fixed.forEach(q => { if (q.replace || mode === 'refs') edits.push({ start: q.start, end: q.end, text: marker(q) }); });
  const blocked = fixed.concat(markers).sort((a, b) => a.start - b.start);

  const others = quotes.filter(q => q.other), whole = new Set();
  runsIn(body, blocked, namedChapters(body)).forEach(r => {
    const q = others.find(o => r.start < o.end && o.start < r.end);
    if (q) { if (!whole.has(q)) { whole.add(q); edits.push({ start: q.start, end: q.end, text: marker(q) }); } return; }
    let start = r.start;
    while (start > 0 && SUPER.includes(body[start - 1])) start--;   // the verse number in front
    if (mode === 'list') asvNote(r.ref);
    edits.push({ start, end: r.end, text: runsToo ? '{{verse:' + r.ref + '}}' + asvNote(r.ref) : '[' + r.ref + ']' });
  });

  let out = '', pos = 0;
  edits.sort((a, b) => a.start - b.start).forEach(e => {
    if (e.start < pos) { pos = Math.max(pos, e.end); return; }
    out += body.slice(pos, e.start) + e.text;
    pos = e.end;
  });
  return out + body.slice(pos);
}

// ── A highlighted passage ────────────────────────────────────────────────────
// about: { ref: { book, chapter, verseStart, verseEnd } or null, scripture: true on
// the Scripture page }, as the page reported them; both are checked here. One word
// goes as it is. Words that are also the ASV's go with their reference; other words
// of a verse go as the ASV's wording of the same place.
function preparePassage(text, about) {
  const sel = String(text).trim();
  if (sel.split(/\s+/).length < 2) return sel;
  const words = wordsOf(sel);
  const r = about && about.ref;
  const p = r && parseReference(refString(String(r.book), String(r.chapter), Number(r.verseStart), Number(r.verseEnd)));
  const asv = p && versesOf(p, 'ASV');
  if (p) {
    const ref = refString(p.book, p.chapter, p.verseStart, p.verseEnd);
    const held = versesOf(p, 'NASB');
    const nWords = held && wordsOf(plainOf(held)), aText = asv && plainOf(asv), aAt = asv && wordsAt(aText);
    const aWords = aAt && aAt.map(w => w.word);
    const note = asv ? ' [ASV, for reference only: “' + asvWording(ref) + '”]' : '';
    const inNasb = nWords ? findIn(words, nWords) : -1;
    if (aWords && findIn(words, aWords) !== -1) {
      return words.length === aWords.length ? '{{verse:' + ref + '}}' + note : '“' + sel + '”, words in {{verse:' + ref + '}}' + note;
    }
    const pairs = aWords ? align(words, aWords) : [];
    if (inNasb !== -1 || (about.scripture && !quotationsIn(sel).length) || (!nWords && pairs.length >= 0.5 * words.length)) {
      if (inNasb !== -1 ? words.length >= 0.9 * nWords.length : (!aWords || pairs.length >= 0.6 * aWords.length)) return '{{verse:' + ref + '}}' + note;
      // The ASV words between the nearest places, before and after, where the two agree.
      let from = null, to = null;
      if (inNasb !== -1 && aWords) {
        const all = align(nWords, aWords);
        const before = all.filter(x => x[0] < inNasb).pop(), after = all.find(x => x[0] >= inNasb + words.length);
        from = before ? before[1] + 1 : 0;
        to   = after ? after[1] - 1 : aWords.length - 1;
      } else if (pairs.length) { from = pairs[0][1]; to = pairs[pairs.length - 1][1]; }
      return (from !== null && to >= from ? 'the words the ASV puts as “' + aText.slice(aAt[from].start, aAt[to].end) + '” in ' : 'part of ') + '{{verse:' + ref + '}}' + note;
    }
  }
  const out = prepare(sel, 'asv', null, true);
  if (out === sel && about && about.scripture && words.length >= SHORT_WORDS && !quotationsIn(sel).length) {
    const err = new Error('a highlighted Scripture passage could not be matched to a verse');
    err.memberMessage = UNMATCHED_MESSAGE;
    throw err;
  }
  return out;
}

// ── Marking parts of a request ───────────────────────────────────────────────
// The mark holds a value made when the server starts, so no stored or typed text
// can carry one.
const KEY = crypto.randomBytes(9).toString('hex');
const OPEN = '\uE000' + KEY + ':', MID = '\uE001', CLOSE = '\uE002' + KEY;
const MARKED_RE = new RegExp(OPEN + '([a-z]+)(\\{.*?\\})?' + MID + '([\\s\\S]*?)' + CLOSE, 'g');
const unmark = t => String(t).replace(MARKED_RE, '$3');
const wrap = (kind, text, data) => OPEN + kind + (data ? JSON.stringify(data) : '') + MID + unmark(text) + CLOSE;

const ours  = text => wrap('ours', text);
const typed = text => wrap('ours', text);
const reply = text => wrap('reply', text);
const draft = text => wrap('draft', text);
const passage = (text, about) => {
  const r = about && about.ref && typeof about.ref === 'object' ? about.ref : null;
  const num = v => parseInt(v, 10) || 0;
  return wrap('passage', text, {
    ref: r ? { book: String(r.book).replace(/[^A-Za-z0-9 ]/g, '').slice(0, 40), chapter: num(r.chapter), verseStart: num(r.verseStart), verseEnd: num(r.verseEnd) || num(r.verseStart) } : null,
    scripture: !!(about && about.scripture),
  });
};

// A conversation sent back by the page: what the member typed goes as typed, and
// what the page itself put in front of the first question (the highlighted passage,
// or today's devotional) is prepared. about: as passage() takes it, plus
// `selection`, the highlighted text, when the page sent it.
const PASSAGE_TURN = /^(I am reading a study on "[\s\S]*?" and have selected this passage:\n\n")([\s\S]*)("\n\n)([\s\S]*)$/;
const DEVOTIONAL_TURN = /^(Today's devotional reading:\n\n)([\s\S]*)(\n\nMy question: )([\s\S]*)$/;
function conversation(messages, about) {
  return (Array.isArray(messages) ? messages : []).map(m => {
    if (!m || m.role !== 'user' || typeof m.content !== 'string') return m;
    let t = m.content.match(PASSAGE_TURN);
    if (t) {
      const sel = about && about.selection, rest = t[2] + t[3] + t[4];
      if (typeof sel === 'string' && sel && rest.startsWith(sel + '"\n\n')) { t[2] = sel; t[4] = rest.slice(sel.length + 3); }
      return { ...m, content: t[1] + passage(t[2], about) + t[3] + typed(t[4]) };
    }
    t = m.content.match(DEVOTIONAL_TURN);
    if (t) return { ...m, content: t[1] + t[2] + t[3] + typed(t[4]) };
    return { ...m, content: typed(m.content) };
  });
}

// ── The request ──────────────────────────────────────────────────────────────
function prepareMarked(text, plainMode) {
  const list = [];
  let out = '', pos = 0;
  const plain = t => { if (t) out += prepare(t, plainMode); };
  const s = String(text);
  for (const m of s.matchAll(MARKED_RE)) {
    plain(s.slice(pos, m.index));
    pos = m.index + m[0].length;
    if (m[1] === 'ours') out += m[3];
    else if (m[1] === 'reply') out += prepare(m[3], 'refs');
    else if (m[1] === 'draft') out += prepare(m[3], 'list', list);
    else if (m[1] === 'passage') out += preparePassage(m[3], JSON.parse(m[2]));
    else throw new Error('unknown kind of text');
  }
  plain(s.slice(pos));
  if (list.length) {
    out += '\n\n[The verses marked in the text above, in the ASV, for reference only. This list is not part of the text:\n' +
      list.map(ref => { const t = asvWording(ref); return ref + (t ? ': “' + t + '”' : ''); }).join('\n') + ']';
  }
  return out;
}

function blocks(value, mode) {
  if (typeof value === 'string') return prepareMarked(value, mode);
  if (!Array.isArray(value)) return value;
  return value.map(b => (typeof b === 'string' ? prepareMarked(b, mode) : b && typeof b.text === 'string' ? { ...b, text: prepareMarked(b.text, mode) } : b));
}

function aiRequest(params) {
  try {
    heldNow = heldChapters();
    const out = { ...params };
    if (params.system !== undefined) out.system = blocks(params.system, 'asv');
    out.messages = params.messages.map(m => ({ ...m, content: blocks(m.content, m.role === 'assistant' ? 'refs' : 'asv') }));
    return out;
  } catch (cause) {
    if (cause && cause.memberMessage) throw cause;
    // Where it failed, and nothing of what it was working on.
    const at = (String(cause && cause.stack).match(/[\w-]+\.js:\d+/) || ['?'])[0];
    throw new Error('the text for the AI could not be prepared, so nothing was sent (' + ((cause && cause.name) || 'error') + ' at ' + at + ')');
  } finally {
    heldNow = null;
  }
}

// For the Study Map's excerpt, which leaves verse text out: references only.
const withoutVerseText = text => prepare(text, 'refs');

module.exports = { aiRequest, conversation, ours, typed, reply, draft, passage, withoutVerseText, READER_RULE, UNMATCHED_MESSAGE };
