const express   = require('express');
const https     = require('https');
const fs        = require('fs');
const path      = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { aiRequest, ours, typed, passage, READER_RULE } = require('../lib/ai-text');
const { requireAuth } = require('./layout');
const { aiLimiter }   = require('../middleware/rateLimit');
const { createJsonStore } = require('../lib/jsonStore');
const { injectWithAttribution, SCRIPTURE_RULE } = require('../lib/asv');
const eastons = require('../lib/eastons');
const geo     = require('../lib/geo');
const { mapFor } = require('../lib/geo-regions');
const { memberReadingLevel, sessionSettings } = require('../lib/member-levels');
const { generateCompleteStudy, IncompleteStudyError, ANSWER_CONTINUE_INSTRUCTION } = require('../lib/study-complete');
const { startKeepAlive } = require('../lib/keep-alive');

// AI definitions (Define, the Bible Dictionary's "Ask Iron & Ink", Writing's
// word tooltip): a ceiling far above a 2–3 sentence answer; one that still
// reaches it is continued, never shown cut off.
const DEFINE_MAX_TOKENS = 1000;
const ANSWER_UNFINISHED_MESSAGE = "We couldn't finish this answer. Please try again.";

// Ancient-places gazetteer for the tooltip maps — loaded once at startup (a
// missing geo/ folder logs one warning and the maps simply never appear).
geo.init();

const router = express.Router();

// ─── Load Webster's dictionary asynchronously (does not block server startup) ──
const DICT_PATH    = path.join(__dirname, '../data/dictionary.json');
const websterIndex = {};
let   dictReady    = false;

fs.promises.readFile(DICT_PATH, 'utf8')
  .then(raw => {
    const entries = JSON.parse(raw);
    for (const entry of entries) {
      if (!entry.word || !entry.definitions || !entry.definitions[0]) continue;
      const key = entry.word.toLowerCase();
      if (!websterIndex[key]) websterIndex[key] = entry.definitions[0];
    }
    dictReady = true;
    console.log(`[Dict] Webster's loaded: ${Object.keys(websterIndex).length} entries`);
  })
  .catch(err => console.error('[Dict] Failed to load Webster\'s dictionary:', err.message));

// ─── Helpers ──────────────────────────────────────────────────────────────────
function isMultiWord(term) {
  return term.trim().split(/\s+/).filter(Boolean).length > 1;
}

function fetchDictionaryApi(word) {
  return new Promise(function (resolve, reject) {
    const url = 'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word);
    https.get(url, function (res) {
      let body = '';
      res.on('data', function (chunk) { body += chunk; });
      res.on('end', function () {
        if (res.statusCode !== 200) {
          return reject(new Error('Dictionary API status ' + res.statusCode));
        }
        try {
          const data = JSON.parse(body);
          if (!Array.isArray(data) || !data[0]) return reject(new Error('No entry found'));
          const meanings = data[0].meanings;
          if (!meanings || !meanings[0] || !meanings[0].definitions || !meanings[0].definitions[0]) {
            return reject(new Error('No definition found'));
          }
          resolve(meanings[0].definitions[0].definition);
        } catch (e) {
          reject(e);
        }
      });
      res.on('error', reject);
    }).on('error', reject);
  });
}

const PROMPT_THEOLOGICAL =
  "You are a friendly Bible study helper. Explain this theological term in plain English first — " +
  "what it means in simple words. Then one sentence on why it matters in Reformed theology. " +
  "Maximum 2-3 sentences. Avoid jargon where possible.\n\n" + SCRIPTURE_RULE + "\n\n" + geo.GEO_RULE;

const PROMPT_COMMON =
  "Define this single English word in one plain sentence. Just the basic meaning. " +
  "No theology. No philosophy. No examples. One sentence only.\n\n" + SCRIPTURE_RULE + "\n\n" + geo.GEO_RULE;

// about: null for a term the member typed; else what they highlighted, for passage()
// in lib/ai-text.js.
async function fetchAnthropicDefinition(term, system, about) {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  // Continued (up to two times) and joined if it reaches the ceiling; throws
  // IncompleteStudyError if it can't finish (lib/study-complete.js).
  const done = await generateCompleteStudy({
    userMessage: 'Define: ' + (about ? passage(term, about) : typed(term)),
    continueInstruction: ANSWER_CONTINUE_INSTRUCTION,
    call: (messages) => client.messages.create(aiRequest({
      model:      'claude-sonnet-4-6',
      max_tokens: DEFINE_MAX_TOKENS,
      system: ours(system),
      messages,
    })),
    // No member data and no term in the log.
    onLimit: ({ continuations, restarts, outputTokens }) => {
      console.warn(`[Dict] definition reached max_tokens — output_tokens=${outputTokens} max_tokens=${DEFINE_MAX_TOKENS} continuations_so_far=${continuations} restarts_so_far=${restarts}`);
    },
  });
  if (done.continuations || done.restarts) {
    console.warn(`[Dict] definition finished after continuations=${done.continuations} restarts=${done.restarts}`);
  }
  // Only now, after joining (every text block of every part): resolve
  // {{place:...}} / {{road:...}} markers against the gazetteer first (plain
  // names in the text, a map payload alongside), then insert verified verse
  // text (NASB primary, ASV fallback) for any {{verse:...}} marker, with the
  // Lockman notice when NASB text appears.
  const { text, map, marked } = geo.processGeoMarkers(done.text.trim());
  return { definition: injectWithAttribution(text), map, marked };
}

// The signed-in member's reading-level block for an AI definition — from their
// Settings, never from the page.
function readingBlockFor(req) {
  const panels = req.app.locals.prompts.PANEL_READING_LEVEL;
  return panels[memberReadingLevel(sessionSettings(req))];
}

// An Easton's entry's map: its one pin or road, or its land shaded.
function eastonsMap(req, hit, ref) {
  return mapFor(req, geo.mapForHeadword(hit.word, hit.senses), { words: hit.word, ref });
}

// ─── POST /api/dictionary/define ─────────────────────────────────────────────
router.post('/api/dictionary/define', requireAuth, async (req, res) => {
  const { term, ref, scripture } = req.body;
  if (!term || !term.trim()) {
    return res.status(400).json({ error: 'Term is required.' });
  }

  const cleanTerm = term.trim();
  const key       = cleanTerm.toLowerCase();

  // 1. Easton's Bible Dictionary (offline, PRIMARY). Public-domain text, so it is
  //    safe on every path including the offline-only Scripture reader — it never
  //    involves an AI call. Handles single words and exact multi-word headwords
  //    (e.g. "Holy Ghost", "familiar spirit"). A miss returns null and we fall
  //    through to the general dictionary below.
  const eastonsHit = eastons.lookup(cleanTerm);
  if (eastonsHit) {
    // Show provenance; note the headword when plural-normalization redirected us
    // to a different base word (e.g. "Angels" → "Angel") so the reader knows.
    let sourceLabel = "Easton's Bible Dictionary";
    if (eastonsHit.word && eastonsHit.word.toLowerCase() !== key) {
      sourceLabel += ` (s.v. ${eastonsHit.word})`;
    }
    const out = {
      term:       cleanTerm,
      definition: eastons.toMarkdown(eastonsHit),
      source:     'eastons',
      sourceLabel,
    };
    // A headword that is a known road, or a single known place the entry's
    // first sense describes as a place, gets a one-pin map (lib/geo.js
    // mapForHeadword). Still no AI call on this path.
    const map = eastonsMap(req, eastonsHit, ref);
    if (map) out.map = map;
    return res.json(out);
  }

  // Past Easton's an AI definition may be needed, which can take a while with
  // a continuation: keep the connection alive (lib/keep-alive.js).
  const keepAlive = startKeepAlive(res);
  keepAlive.send(await defineBeyondEastons(cleanTerm, {
    req,
    readingBlock: readingBlockFor(req),
    about: req.body.typed === true ? null : { ref, scripture: scripture === true },
  }));
});

// ─── After Easton's: the rest of the Define chain ─────────────────────────────
// Shared by Define (above, uncapped) and the Bible Dictionary's "Ask Iron & Ink"
// button (below, capped). Multi-word phrase → AI (Reformed context). Single
// word → Webster's local index → free Dictionary API → AI (plain English).
// Labels are the ones Define has always shown.
//
// opts.req: the request, for the map (lib/geo-regions.js).
// opts.beforeAI: optional async () => boolean, asked just before the AI is
// called; false stops there and the result is { limited: true }. Webster's and
// Dictionary API answers never reach it, so they cost nothing against a cap.
// opts.onAIFailed: optional async () => void, called when the AI was asked but
// gave no definition (so a capped lookup can be given back).
// opts.about: what the member highlighted (its verses, if the page knows them), or
// null for a term they typed.
// opts.readingBlock: the member's reading-level text (PANEL_READING_LEVEL in
// server.js, chosen by readingBlockFor), appended LAST to the multi-word
// (theological) prompt. The single-word prompt is unchanged.
async function defineBeyondEastons(cleanTerm, opts) {
  const key      = cleanTerm.toLowerCase();
  const beforeAI = opts && opts.beforeAI;

  async function viaAI(system, source, sourceLabel) {
    if (beforeAI && !(await beforeAI())) return { limited: true };
    try {
      const about = opts.about;
      const ai = await fetchAnthropicDefinition(cleanTerm, system, about);
      // The map says so when the term is a place it doesn't show.
      const map = mapFor(opts.req, ai.map, { words: cleanTerm, ref: about && about.ref, marked: ai.marked });
      const definition = ai.definition;
      const out = { term: cleanTerm, definition, source, sourceLabel };
      if (map) out.map = map;
      return out;
    } catch (err) {
      if (opts && opts.onAIFailed) {
        try { await opts.onAIFailed(); } catch (e) { console.error('[Dict] could not give back the lookup:', e.message); }
      }
      if (err instanceof IncompleteStudyError) {
        const i = err.info || {};
        console.warn(`[Dict] INCOMPLETE — not delivered: reason="${err.reason}" continuations=${i.continuations} restarts=${i.restarts} output_tokens=${(i.outputTokens || []).join('+')}`);
        return { error: ANSWER_UNFINISHED_MESSAGE };
      }
      if (err.memberMessage) {
        console.warn('[Dict] not sent: ' + err.message);
        return { error: err.memberMessage };
      }
      console.error('[Dict] Anthropic error:', err.message);
      return { error: 'Definition unavailable. Try again.' };
    }
  }

  if (isMultiWord(cleanTerm)) {
    const block = opts && opts.readingBlock;
    const prompt = PROMPT_THEOLOGICAL + '\n\n' + READER_RULE;
    return viaAI(block ? prompt + '\n\n' + block : prompt, 'theological', 'Iron & Ink (AI, Reformed context)');
  }

  // Webster's local index first (falls through if still loading)
  if (dictReady && websterIndex[key]) {
    return { term: cleanTerm, definition: websterIndex[key], source: 'dictionary', sourceLabel: "Webster's Dictionary" };
  }

  // Not in Webster's → free Dictionary API, then the AI
  try {
    const definition = await fetchDictionaryApi(cleanTerm);
    return { term: cleanTerm, definition, source: 'dictionary', sourceLabel: 'Dictionary' };
  } catch {
    return viaAI(PROMPT_COMMON, 'dictionary', 'Iron & Ink (AI)');
  }
}

// ─── POST /api/dictionary/fallback ───────────────────────────────────────────
// The Bible Dictionary's "Ask Iron & Ink for a definition" button, offered when
// Easton's has no entry. Sent only when the member presses it. Same chain and
// labels as Define, with aiLimiter and a daily cap of DICT_AI_DAILY_MAX lookups
// that reach the AI (America/Denver days); Define in the highlight panel is not
// capped. One record per member: { userId, day, count }.
const DICT_AI_DAILY_MAX = 25;
const aiUsageStore = createJsonStore(path.join(__dirname, '../data/dictionary_ai_usage.json'), 'Dictionary AI usage');

function todayDenver() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' }); }

// Takes one of today's AI lookups, or says there are none left.
async function takeAiLookup(userId) {
  const r = await aiUsageStore.update(list => {
    const day = todayDenver();
    let rec = list.find(x => x && x.userId === userId);
    if (!rec) { rec = { userId, day, count: 0 }; list.push(rec); }
    if (rec.day !== day) { rec.day = day; rec.count = 0; }
    if (rec.count >= DICT_AI_DAILY_MAX) return { changed: false, ok: false };
    rec.count++;
    return { changed: true, ok: true };
  });
  return !!(r && r.ok);
}

// Gives back a lookup taken by takeAiLookup when the AI then gave no
// definition: a failed lookup does not count toward the day's cap.
async function giveBackAiLookup(userId) {
  await aiUsageStore.update(list => {
    const rec = list.find(x => x && x.userId === userId);
    if (!rec || rec.day !== todayDenver() || !(rec.count > 0)) return { changed: false };
    rec.count--;
    return { changed: true };
  });
}

router.post('/api/dictionary/fallback', requireAuth, aiLimiter, async (req, res) => {
  const term = String((req.body && req.body.term) || '').replace(/\s+/g, ' ').trim();
  if (!term) return res.status(400).json({ error: 'Term is required.' });
  if (term.length > 80) return res.status(400).json({ error: 'That is too long to look up.' });

  // Easton's first, in case the search box missed a headword Define finds.
  const hit = eastons.lookup(term);
  if (hit) {
    const out = { term, definition: eastons.toMarkdown(hit), source: 'eastons', sourceLabel: "Easton's Bible Dictionary" };
    const map = eastonsMap(req, hit);
    if (map) out.map = map;
    return res.json(out);
  }

  // An AI definition can take a while with a continuation: keep the
  // connection alive (lib/keep-alive.js). Every answer below is JSON in the body.
  const keepAlive = startKeepAlive(res);
  try {
    const out = await defineBeyondEastons(term, {
      req,
      beforeAI:     () => takeAiLookup(req.session.userId),
      onAIFailed:   () => giveBackAiLookup(req.session.userId),
      readingBlock: readingBlockFor(req),
    });
    if (out.limited) {
      return keepAlive.send({ limited: true, message: "You've used today's " + DICT_AI_DAILY_MAX + " extra lookups. Easton's entries are always available." });
    }
    return keepAlive.send(out);
  } catch (err) {
    // The usage store could not be read (fail closed): no AI call is made.
    console.error('[Dict] fallback:', err.message);
    return keepAlive.send({ error: 'Definition unavailable. Try again.' });
  }
});

module.exports = router;
