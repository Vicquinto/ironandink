// ─── Bible Dictionary — Scripture page → Dictionary tab ─────────────────────
// Easton's Bible Dictionary (M.G. Easton, 1897, public domain), the same data
// the Define lookup uses (data/eastons.json via lib/eastons.js), browsable and
// searchable:
//
//   GET  /scripture/dictionary          search + A–Z
//   GET  /scripture/dictionary/:slug    one entry, server-rendered (shareable)
//   GET  /api/dictionary/index          [[slug, headword], …] for the search box
//   POST /api/dictionary/verse          one reference → verified verse text
//   (When Easton's has no entry, the search page offers "Ask Iron & Ink":
//    POST /api/dictionary/fallback in routes/dictionary.js, capped per day.)
//
// Easton's text is shown as published. Its Scripture references are links that
// open verified verse text on tap (NASB 1995 from the local cache, the chapter
// fetched first if it isn't cached; ASV when NASB is unavailable) — never text
// written by AI. "(See MOSES.)" targets keep Easton's capitals and link to the
// entry when they name exactly one headword. A place gets a map only where
// Define shows one (lib/geo.js mapForHeadword; its rules are unchanged here).
//
// Also exports scriptureTabs(active): the "Scripture | Dictionary" tab bar,
// shared with routes/scripture.js.

const express = require('express');
const crypto  = require('crypto');
const { requireAuth, renderLayout } = require('./layout');
const { escapeHtml, inlineJson } = require('../lib/html');
const eastons = require('../lib/eastons');
const geo     = require('../lib/geo');
const nasb    = require('../lib/nasb');
const { resolve, parseReference, NASB_ATTRIBUTION } = require('../lib/asv');

// The places gazetteer for entry maps. routes/dictionary.js loads it too; init()
// runs once however many callers ask.
geo.init();

const router = express.Router();

const ASV_NOTICE = 'American Standard Version (1901, public domain)';

// Cache-busting version of the headword list: changes only when the data does.
let _indexVersion = null;
function indexVersion() {
  if (!_indexVersion) {
    _indexVersion = crypto.createHash('sha1')
      .update(JSON.stringify(eastons.headwordList())).digest('hex').slice(0, 10);
  }
  return _indexVersion;
}

// The tab bar under the Scripture page header. Its own class names: library.js
// takes over every .lib-tab on any page it loads on.
function scriptureTabs(active) {
  const tab = (id, href, label) =>
    `<a class="scripture-tab${active === id ? ' active' : ''}" id="${id === 'dictionary' ? 'scriptureDictTab' : 'scriptureBibleTab'}" href="${href}"${active === id ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<nav class="scripture-tabs" aria-label="Scripture">${tab('scripture', '/scripture', 'Scripture')}${tab('dictionary', '/scripture/dictionary', 'Dictionary')}</nav>`;
}

const NOTE_1897 =
  'From <em>Easton&rsquo;s Bible Dictionary</em> by M. G. Easton (1897), public domain. ' +
  'Easton&rsquo;s teaching is sound, but it was written in 1897: some of its archaeology, dates and ' +
  'place identifications have since been revised. Scripture is shown in the NASB 1995.';

// One entry's senses as HTML. Every piece of Easton's text is escaped; links
// carry only a slug or a canonical reference the server produced.
function entryHtml(entry) {
  const senses = eastons.parseEntry(entry);
  const many = senses.length > 1;
  return senses.map((pieces, i) => {
    const inner = pieces.map(p => {
      if (p.t === 'ref') {
        return `<a href="#" class="dict-ref" role="button" data-ref="${escapeHtml(p.ref)}" title="Show ${escapeHtml(p.ref)}">${escapeHtml(p.v)}</a>`;
      }
      if (p.t === 'see') {
        return `<a class="dict-see" href="/scripture/dictionary/${encodeURIComponent(p.slug)}">${escapeHtml(p.v)}</a>`;
      }
      return escapeHtml(p.v);
    }).join('');
    return `<p class="dict-sense">${many ? `<span class="dict-sense-num">${i + 1}.</span> ` : ''}${inner}</p>`;
  }).join('\n');
}

function renderPage(req, res, { entry, missSlug }) {
  let main;
  if (entry) {
    const map = geo.mapForHeadword(entry.word, entry.senses);
    main = `
        <div class="dict-entry" id="dictEntry" data-slug="${escapeHtml(entry.slug)}">
          <a class="dict-back" id="dictBack" href="/scripture/dictionary">&#8592; Search the dictionary</a>
          <div class="scripture-card dict-entry-card">
            <h3 class="scripture-heading dict-entry-title" id="dictEntryTitle">${escapeHtml(entry.word)}</h3>
            <div class="guide-font-toolbar">
              <button class="guide-font-btn guide-font-btn-sm" id="dictFontDec" type="button" aria-label="Smaller text">A&#8722;</button>
              <button class="guide-font-btn guide-font-btn-md" id="dictFontReset" type="button" aria-label="Default text size">A</button>
              <button class="guide-font-btn guide-font-btn-lg" id="dictFontInc" type="button" aria-label="Larger text">A+</button>
            </div>
            <div class="dict-map" id="dictMap"></div>
            <div class="dict-entry-body" id="dictEntryBody">
${entryHtml(entry)}
            </div>
            <p class="dict-entry-foot">${NOTE_1897} <a href="/copyright">Copyright &amp; Credits</a></p>
          </div>
        </div>
        <script>window.DICT_ENTRY_MAP = ${inlineJson(map || null)};</script>`;
  } else {
    main = `
        <div class="dict-search-view" id="dictSearchView">
          <label class="dict-search-label" for="dictSearchInput">Search Easton&rsquo;s &mdash; any word or name</label>
          <input type="search" class="dict-search-input" id="dictSearchInput" autocomplete="off" spellcheck="false"
                 placeholder="e.g. Bethel, John the Baptist, atonement" maxlength="80"
                 value="${missSlug ? escapeHtml(String(missSlug).replace(/-/g, ' ')) : ''}"
                 aria-controls="dictList" aria-describedby="dictNote">
          <nav class="dict-letters" id="dictLetters" aria-label="Browse A to Z"></nav>
          <div class="dict-status" id="dictStatus" role="status" aria-live="polite"></div>
          <ul class="dict-list" id="dictList" role="listbox" aria-label="Dictionary entries"></ul>
          <div class="dict-miss" id="dictMiss" hidden></div>
          <p class="dict-note" id="dictNote">${NOTE_1897}</p>
        </div>`;
  }

  const content = `
    <div class="scripture-page-layout dict-page">
      <div class="scripture-main-col">
        <div class="page-header">
          <h2 class="page-title">Scripture</h2>
          <p class="page-subtitle">Easton&rsquo;s Bible Dictionary (1897)</p>
        </div>
        ${scriptureTabs('dictionary')}
${main}
      </div>
    </div>`;

  if (missSlug) res.status(404);
  res.send(renderLayout({
    req,
    activeSection: 'scripture',
    title:         entry ? entry.word + ' — Dictionary' : 'Dictionary',
    content,
    // The Scripture tour belongs to the Bible reader; the Dictionary page has none.
    scripts: `<script>window.__currentPage = 'dictionary'; window.DICT_BOOT = ${inlineJson({ indexVersion: indexVersion(), miss: !!missSlug })};</script>` +
      `<script src="/js/study-badges.js?v=8"></script><script src="/js/render-markdown.js?v=2"></script><script src="/js/enhance-further-studies.js?v=2"></script><script src="/js/geo-map.js?v=3"></script><script src="/js/orig-words.js?v=2"></script><script src="/js/library.js?v=96"></script><script src="/js/bible-dictionary.js?v=2"></script>`,
  }));
}

// ─── Pages ───────────────────────────────────────────────────────────────────
router.get('/scripture/dictionary', requireAuth, (req, res) => {
  renderPage(req, res, {});
});

router.get('/scripture/dictionary/:slug', requireAuth, (req, res) => {
  const slug  = String(req.params.slug || '').toLowerCase().slice(0, 120);
  const entry = eastons.bySlug(slug);
  if (entry) return renderPage(req, res, { entry });
  // Unknown slug: the search page with its words filled in and the no-match
  // message, not an error page.
  return renderPage(req, res, { missSlug: slug.replace(/[^a-z0-9-]/g, '') });
});

// ─── APIs ────────────────────────────────────────────────────────────────────
router.get('/api/dictionary/index', requireAuth, (req, res) => {
  // The URL carries ?v=<indexVersion>, so the browser may keep this a day.
  res.set('Cache-Control', 'private, max-age=86400');
  res.json({ version: indexVersion(), words: eastons.headwordList() });
});

// One reference → verified verse text. Fetches the NASB chapter first when it
// isn't cached (as the Bible reader does), so a reference shows NASB rather
// than ASV whenever API.Bible is reachable.
router.post('/api/dictionary/verse', requireAuth, async (req, res) => {
  const raw = String((req.body && req.body.ref) || '').trim().slice(0, 40);
  const p = parseReference(raw);
  if (!p) return res.json({ success: false, error: 'That reference could not be read.' });
  try {
    await nasb.ensureChapter(p.book, p.chapter);
  } catch (err) {
    // Network trouble: fall through to whatever resolves locally (ASV at worst).
    console.error('[bible-dictionary] NASB fetch:', err.message);
  }
  const ref = p.book + ' ' + p.chapter + ':' + p.verseStart + (p.verseEnd > p.verseStart ? '-' + p.verseEnd : '');
  const r = resolve(ref);
  if (!r) return res.json({ success: false, error: 'That verse could not be found.' });
  return res.json({
    success: true,
    ref,
    text:   r.text,
    source: r.source,
    notice: r.source === 'NASB 1995' ? NASB_ATTRIBUTION : ASV_NOTICE,
  });
});

module.exports = router;
module.exports.scriptureTabs = scriptureTabs;
