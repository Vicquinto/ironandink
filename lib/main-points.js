'use strict';

// Main points: a short list at the top of a member's own open study (the Library
// reader; public/js/main-points.js). Written by one AI call the first time the
// panel is opened, checked here, then saved, so later openings make no call.
//
// Store: data/main_points.json, one record per study:
//   { userId, studyId, points: [{ text, ref, section, sectionTitle, part }], createdAt }
//     ref          a Bible reference the study itself gives, or null; never verse text
//     section      the study's section number (routes/teacher.js parseLessonSections,
//                  the numbering the page uses too), or null
//     part         1 the view being examined, 2 the biblical answer; Opposing Views
//                  only, else null
// The study is never changed.
//
// Who may use it is decided in ONE place: mayUse() in routes/main-points.js.

const fs   = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { aiRequest, ours, typed, withoutVerseText } = require('./ai-text');
const { createJsonStore } = require('./jsonStore');
const { resolve, chapterVerses } = require('./asv');
const { extractRefs, normalizePassage, displayPassage } = require('./study-map');
const { parseReply } = require('./section-recap');
const { textOf } = require('./study-complete');
const { isReadingLevel } = require('./reading-level');
const { logEvent } = require('./usageLog');

const STUDIES_PATH = path.join(__dirname, '../data/studies.json');
const store = createJsonStore(path.join(__dirname, '../data/main_points.json'), 'Main points', {
  valid: d => Array.isArray(d) && d.every(r => r && typeof r === 'object' && Array.isArray(r.points)),
});

const POINTS_MIN = 5, POINTS_MAX = 7;
const SHORT_STUDY_WORDS = 1500;   // under this, fewer than POINTS_MIN is fine
const POINT_WORDS = 60;           // the instructions ask for under 45
const QUOTE_WORDS = 6;            // a quotation this long is refused
const VERSE_RUN   = 8;            // so is a run of a cited verse's own words this long
const MAX_CALLS   = 2;            // per click: the first try and one automatic retry
const MAX_TOKENS  = 16000;        // thinking counts toward it; far above these answers

// ── The study ────────────────────────────────────────────────────────────────
// Throws when studies.json is there but can't be read.
function ownStudy(userId, studyId) {
  if (!fs.existsSync(STUDIES_PATH)) return null;
  const list = JSON.parse(fs.readFileSync(STUDIES_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(list)) throw new Error('studies.json is not a list');
  return list.find(s => s && s.id === studyId && s.userId === userId) || null;
}

const words = s => String(s).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);

// { sections: [{ n, title, part }], opposing, min }
function outline(study) {
  const { parseLessonSections, partOf } = require('../routes/teacher');   // here: it loads other routes
  const opposing = study.studyType === 'opposing';
  const sections = parseLessonSections(study.content).map(s => ({ n: s.n, title: s.title, part: opposing ? partOf(study, s.n) : null }));
  const short = String(study.content || '').split(/\s+/).filter(Boolean).length < SHORT_STUDY_WORDS;
  return { sections, opposing, min: short ? (opposing ? 2 : 1) : POINTS_MIN };
}

// ── The request ──────────────────────────────────────────────────────────────
function systemPrompt(study, prompts) {
  const levels = prompts.MAIN_POINTS_LEVEL;
  const studyLevel = study.studyLevel === 'children' ? 'foundations' : study.studyLevel;
  const parts = [prompts.IRON_INK_CORE_PROMPT, prompts.IRON_INK_MAIN_POINTS_PROMPT];
  if (study.studyType === 'opposing') parts.push(prompts.MAIN_POINTS_OPPOSING);
  if (Object.prototype.hasOwnProperty.call(levels.study, String(studyLevel))) parts.push(levels.study[studyLevel]);
  if (isReadingLevel(study.readingLevel)) parts.push(levels.reading[study.readingLevel]);
  return parts.join('\n\n');
}

function userMessage(study, o) {
  const sections = o.sections.length
    ? o.sections.map(s => s.n + '. ' + s.title + (s.part ? ' [Part ' + s.part + ']' : '')).join('\n')
    : '(none: use null for every section)';
  const count = o.min === POINTS_MIN
    ? 'Write ' + POINTS_MIN + ' to ' + POINTS_MAX + ' points.'
    : 'This study is very short. Write only as many points as it really has, from ' + o.min + ' up to ' + POINTS_MAX + '.';
  // Its verse quotations go as {{verse:…}} markers, with no verse text.
  const text = withoutVerseText(String(study.content)).replace(/<\s*\/?\s*study_text\s*>/gi, '');
  return 'STUDY TITLE: ' + typed(study.topic || '') + '\n\nSECTIONS:\n' + sections + '\n\nHOW MANY: ' + count +
    '\n\n<study_text>\n' + text + '\n</study_text>\n\n' +
    'Write the main points of the study above, as the instructions say. Return only the JSON.';
}

// ── The checks ───────────────────────────────────────────────────────────────
const refKey = r => [r.book, r.chapter, r.vs || '', r.ve && r.ve > r.vs ? r.ve : ''].join('|');
const plainRef = s => String(s).replace(/[‒–—―]/g, '-').replace(/\s*([:-])\s*/g, '$1').replace(/\s+/g, ' ').trim();

// Answers whether the study itself gives a reference: exactly it, not part of it.
function refFinder(content) {
  const given = new Set(extractRefs(content).map(refKey));
  const plain = plainRef(content);
  return ref => {
    const r = plainRef(ref);
    if (!/\d/.test(r) || !normalizePassage(r)) return false;
    const got = extractRefs(r);
    if (got.length === 1 && !/^\D*\d+-\d+$/.test(r) && given.has(refKey(got[0]))) return true;
    const esc = r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?<![A-Za-z0-9])(?<!\\d )' + esc + '(?![\\d:-])').test(plain);
  };
}

// The words of every verse the study cites, NASB and ASV, and of every quotation
// set apart in it (which also covers a verse the NASB cache no longer holds).
function citedVerses(content) {
  const out = [];
  const seen = new Set();
  extractRefs(content).forEach(r => {
    if (!r.vs || seen.has(refKey(r))) return;
    seen.add(refKey(r));
    const ref = r.book + ' ' + r.chapter + ':' + r.vs + (r.ve ? '-' + r.ve : '');
    const add = text => { if (text) out.push({ ref, text: ' ' + words(text).join(' ') + ' ' }); };
    const held = resolve(ref);
    if (held) add(held.text);
    add(asvText(r));
  });
  for (const q of String(content).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, '').match(/^>.+$/gm) || []) out.push({ ref: 'a quotation in the study', text: ' ' + words(q).join(' ') + ' ' });
  return out;
}
function asvText(r) {
  const list = chapterVerses(r.book, r.chapter) || [];
  return list.filter(v => v.verse >= r.vs && v.verse <= (r.ve || r.vs)).map(v => v.text).join(' ');
}

// The model's points → { points }, or { fail, sample } when they can't be trusted.
// A reference the study doesn't give, or a section it doesn't have, is left out;
// anything else wrong refuses the whole answer.
function checkPoints(raw, study, o) {
  o = o || outline(study);
  if (!Array.isArray(raw)) return { fail: 'no points list' };
  if (raw.length < o.min || raw.length > POINTS_MAX) return { fail: 'wrong number of points (' + raw.length + ')' };
  const inStudy = refFinder(study.content);
  const verses  = citedVerses(study.content);
  const points  = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object' || typeof p.text !== 'string') return { fail: 'a point has no text', sample: JSON.stringify(p) };
    // A bracketed reference the study doesn't give is taken out of the words too.
    let text = p.text.replace(/\s+/g, ' ').trim().replace(/\*+/g, '')
      .replace(/ ?\(([^()]*)\)/g, (all, inner) => extractRefs(inner).some(r => !inStudy(refText(r))) ? '' : all).trim();
    if (!text) return { fail: 'empty point', sample: p.text };
    const n = text.split(' ').length;
    if (n > POINT_WORDS) return { fail: 'a point is too long (' + n + ' words)', sample: text };
    if (/[{}<>[\]]|https?:/i.test(text)) return { fail: 'stray marks in a point', sample: text };
    if (!/[.!?]["”’')]*$/.test(text)) return { fail: 'a point stops before its sentence ends', sample: text };
    if (extractRefs(text).some(r => !inStudy(refText(r)))) return { fail: 'a point names a reference the study does not give', sample: text };
    for (const q of text.match(/“[^”]*”|"[^"]*"/g) || []) {
      const w = words(q);
      if (w.length >= QUOTE_WORDS) return { fail: 'a quotation of ' + w.length + ' words', sample: text };
      if (w.length >= 4 && verses.some(v => v.text.includes(' ' + w.join(' ') + ' '))) return { fail: 'words of a verse are quoted', sample: text };
    }
    const w = words(text);
    for (let i = 0; i + VERSE_RUN <= w.length; i++) {
      const run = ' ' + w.slice(i, i + VERSE_RUN).join(' ') + ' ';
      const v = verses.find(x => x.text.includes(run));
      if (v) return { fail: 'a point uses the words of ' + v.ref, sample: text };
    }

    const sec = Number.isInteger(p.section) ? o.sections.find(s => s.n === p.section) || null : null;
    let part = null;
    if (o.opposing) {
      const said = p.part === 1 || p.part === 2 ? p.part : null;
      part = (sec && sec.part) || said;
      if (!part) return { fail: 'a point does not say which part it belongs to', sample: text };
      if (said && said !== part) return { fail: 'a point gives Part ' + said + ' but its section is in Part ' + part, sample: text };
    }
    const ref = typeof p.ref === 'string' && inStudy(p.ref) ? displayPassage(normalizePassage(p.ref)) : null;
    points.push({ text, ref, section: sec ? sec.n : null, sectionTitle: sec ? sec.title : null, part });
  }
  if (o.opposing) {
    if (!points.some(p => p.part === 2)) return { fail: 'the biblical answer (Part 2) is missing' };
    if (!points.some(p => p.part === 1)) return { fail: 'the view being examined (Part 1) is missing' };
  }
  // The order of the study. A point with no section stays after the one before it.
  let last = 0;
  const keyed = points.map((p, i) => { if (p.section) last = p.section; return { p, i, part: p.part || 0, at: p.section || last }; });
  keyed.sort((a, b) => (a.part - b.part) || (a.at - b.at) || (a.i - b.i));
  return { points: keyed.map(k => k.p) };
}
function refText(r) { return r.book + ' ' + r.chapter + (r.vs ? ':' + r.vs + (r.ve && r.ve > r.vs ? '-' + r.ve : '') : ''); }

// ── Writing ──────────────────────────────────────────────────────────────────
// One at a time per study: a second click, tab or reload joins the one running.
const running = new Map();
const keyOf = (userId, studyId) => userId + '|' + studyId;

function saved(userId, studyId) {
  return store.read().find(r => r.userId === userId && r.studyId === studyId) || null;
}

// job: { prompts, userId, fullName, studyId, again, was }
//   again  write new ones even though some are saved ("Write again")
//   was    createdAt of the points that page is showing: if another tab has
//          already replaced them, those are given and no call is made
// Resolves with { record } or { reason: 'missing'|'failed' }; never rejects.
function getOrWrite(job) {
  const key = keyOf(job.userId, job.studyId);
  if (running.has(key)) return running.get(key);
  // Up to the first AI call this runs without a pause, so nothing gets in between.
  const p = run(job).catch(err => {
    console.error('[Main points]', err.status || '', err.message);
    return { reason: 'failed' };
  });
  running.set(key, p);
  p.then(() => { if (running.get(key) === p) running.delete(key); });
  return p;
}

async function run(job) {
  const study = ownStudy(job.userId, job.studyId);
  if (!study) return { reason: 'missing' };
  const rec = saved(job.userId, job.studyId);   // a damaged file stops here, before any call
  if (rec && !(job.again && job.was === rec.createdAt)) return { record: rec };
  if (!String(study.content || '').trim()) return { reason: 'failed' };

  const points = await write(study, job);
  if (!points) return { reason: 'failed' };

  const record = { userId: job.userId, studyId: job.studyId, points, createdAt: new Date().toISOString() };
  // The study (or its member) may have been deleted while this was being written.
  return store.update(list => {
    if (!ownStudy(job.userId, job.studyId)) return { reason: 'missing' };
    const i = list.findIndex(r => r.userId === job.userId && r.studyId === job.studyId);
    if (i === -1) list.push(record); else list[i] = record;
    return { changed: true, record };
  }).then(r => (r.record ? { record } : { reason: 'missing' }));
}

const worthRetrying = status => !status || status === 408 || status === 409 || status === 429 || status >= 500;

async function write(study, job) {
  const o = outline(study);
  const system  = systemPrompt(study, job.prompts);
  const content = userMessage(study, o);
  const client  = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 3 * 60 * 1000 });
  let lastFail = null;
  for (let call = 1; call <= MAX_CALLS; call++) {
    const log = result => logEvent(job.userId, job.fullName, 'main_points', { studyId: study.id, topic: study.topic, result });
    const request = {
      model:         'claude-opus-5-5',
      max_tokens:    MAX_TOKENS,
      output_config: { effort: 'medium' },
      system:        ours(system),
      messages:      [{ role: 'user', content }].concat(lastFail ? [{ role: 'user', content:
        'Your previous answer was not accepted: ' + lastFail + '. Write the points again, following all the rules.' }] : []),
    };
    let message;
    try {
      message = await client.messages.create(aiRequest(request));
    } catch (err) {
      console.error('[Main points] API error — status:', err.status, '| message:', err.message);
      log('error');
      if (!worthRetrying(err.status)) return null;
      continue;
    }
    const u = message.usage || {};
    console.log(`[Main points] usage — input:${u.input_tokens} output:${u.output_tokens} stop:${message.stop_reason}`);
    if (message.stop_reason === 'refusal') { log('refused'); return null; }
    // Only a finished answer is ever read: one that stopped at a limit is not.
    let checked;
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence') checked = { fail: 'it was cut off before it was finished' };
    else {
      let parsed = null;
      try { parsed = parseReply(textOf(message)); } catch { checked = { fail: 'it was not valid JSON' }; }
      if (!checked) checked = checkPoints(parsed && parsed.points, study, o);
    }
    log(checked.points ? 'written' : 'not accepted');
    if (checked.points) return checked.points;
    lastFail = checked.fail;
    console.warn('[Main points] failed check (call ' + call + '): ' + checked.fail + (checked.sample ? ' | ' + JSON.stringify(String(checked.sample).slice(0, 300)) : ''));
  }
  return null;
}

// What the page is given. A section is offered only while the study still has it.
function forPage(record, study) {
  const { sections } = outline(study);
  return {
    createdAt: record.createdAt,
    points: record.points.map(p => {
      const there = sections.some(s => s.n === p.section && s.title === p.sectionTitle);
      return { text: p.text, ref: p.ref || null, part: p.part || null, section: there ? p.section : null, sectionTitle: there ? p.sectionTitle : null };
    }),
  };
}

// The study was deleted. Points still being written are not saved after it (run()
// asks for the study again first), so nothing here has to wait for them.
function deleteMainPoints(userId, studyId) {
  return store.update(list => {
    const before = list.length;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].userId === userId && list[i].studyId === studyId) list.splice(i, 1);
    return { changed: list.length !== before };
  });
}

module.exports = { getOrWrite, forPage, ownStudy, deleteMainPoints, checkPoints, outline, systemPrompt, userMessage };
