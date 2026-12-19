const express = require('express');
const { escapeHtml, inlineJson } = require('../lib/html');
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { requireAuth, renderLayout, getIsAdmin } = require('./layout');
const { getVersePool } = require('./dashboard'); // reuse the Verse-of-the-Day pool for the patience loading screen
const { injectWithAttribution, NASB_ATTRIBUTION } = require('../lib/asv');
const { logEvent } = require('../lib/usageLog');
const { getEntitlements, recordStudy } = require('../lib/entitlements');
const { aiLimiter } = require('../middleware/rateLimit');
const STORY_GROUPS = require('../data/childrens-stories');
const { OFFERED_TYPES, STUDY_LEVELS, DEFAULT_STUDY_TYPE, findType, offeredTypeKey, DEFAULT_WAIT_NOTE } = require('../lib/study-types');
const { tagStudy, rememberGeneratedMap } = require('../lib/study-map');
const { ideaOptions } = require('./study-ideas');
const { normalizeReadingChoice, resolveReadingLevel } = require('../lib/reading-level');
const { STUDY_MAX_TOKENS, generateCompleteStudy, IncompleteStudyError } = require('../lib/study-complete');

const router = express.Router();

// Whole-file read/modify/write over data/users.json — same idiom as the other
// route files (settings.js, rooms.js). Used only by the billing meter below; the
// rest of this file continues to rely on the session snapshot. Entitlement checks
// deliberately read the FRESH record here, never req.session.user.
const USERS_PATH = path.join(__dirname, '../data/users.json');
function readUsers() { return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8')); }
function writeUsers(u) { fs.writeFileSync(USERS_PATH, JSON.stringify(u, null, 2)); }

const STUDY_LENGTH_CONFIG = {
  Short:    { wordCount: 800,  maxTokens: 1600 },
  Standard: { wordCount: 1500, maxTokens: 2800 },
  Deep:     { wordCount: 3000, maxTokens: 5000 },
};

const STUDY_LEVEL_INSTRUCTIONS = {
  foundations: "WRITING REGISTER: FOUNDATIONAL. Write for a reader who is new to this topic, in patient, accessible prose that explains its reasoning step by step rather than assuming familiarity with how these arguments typically run. TERMINOLOGY: assume very little theological vocabulary — nearly every specialized term (theological, confessional, or original-language) must be carried in plain language the first time it appears, per the Core Governing Principle; err strongly toward carrying a term rather than assuming it. DEPTH OF ENTRY: teach at the introductory stratum — this is the intro course, not the graduate seminar taught slowly. Assume NO prior theological training. Establish the core, settled doctrine itself: what it is and why it matters. Do NOT open advanced intramural debates, contested edge cases, lapsarian-type controversies, or scholarly nuances that assume a foundation the reader does not yet have — those belong at the Standard and Advanced levels. This is NOT about producing less content or a narrower study: the study is still complete, whole, and satisfying; it simply enters the material at the foundational stratum. RESOLVE WHAT YOU RAISE: whatever hard questions the study does raise must still be fully resolved in-line and never left dangling, per the Core Governing Principle — but at this level, do not RAISE the advanced debates in the first place.",
  journeyman:  "WRITING REGISTER: STANDARD. Write in normal prose for a capable adult reader with some working theological vocabulary and familiarity with how Reformed argumentation typically proceeds. TERMINOLOGY: do NOT assume fluency with confessional or historical-theological shorthand — terms such as 'confessionally Reformed,' 'the affections,' 'federal headship,' 'covenant of grace,' 'common grace,' and similar specialized or confessional language must still be carried plainly the first time they appear, per the Core Governing Principle; these are specialized, not basic. You may move briskly past genuinely common terms, but when in doubt, carry it. DEPTH OF ENTRY: teach at the intermediate stratum. Assume the foundational doctrine is already in place, and build its main contours and most important nuances on top of it: introduce the significant distinctions and debates that matter for a real understanding of the subject — but do not go exhaustively into every scholarly controversy or fine edge case (those belong at the Advanced level). The study remains complete and whole; it simply enters above the introductory stratum. RESOLVE WHAT YOU RAISE: every hard question and objection the study raises must be resolved in-line, never deferred to the reader, per the Core Governing Principle.",
  scholar:     "WRITING REGISTER: ADVANCED. Write in sophisticated prose for a reader comfortable with theological vocabulary, confessional language, and the typical shape of Reformed exegetical and doctrinal argument; you need not pause for common terms. TERMINOLOGY: assume comfort with standard theological, confessional, and exegetical vocabulary, but still carry genuinely rare, technical, or contested terms the first time they appear, per the Core Governing Principle — fluency is not omniscience. DEPTH OF ENTRY: teach at the advanced stratum — the graduate seminar. Assume the foundation and the main contours are already known, and go to the full depth of the subject: the intramural debates, the historical development, the contested edges, and the hard nuances. RESOLVE WHAT YOU RAISE: every hard question and objection the study raises must be resolved in-line, never deferred to the reader, per the Core Governing Principle.",
  // Children's is a STORY MODE, not a writing register. This entry exists only so the
  // resolve gate below accepts studyLevel='children'; the actual system prompt is built
  // in the special-case branch (CORE + children story prompt) and this register text is
  // NOT appended for children. See the systemPrompt assembly below.
  children:    "WRITING REGISTER: CHILDREN'S STORY. Write for a young child (roughly ages 4 to 10) as a warm, gentle storyteller — but the full story-mode instructions govern this level and are supplied separately.",
};

function getStudyLevelInstruction(settings) {
  const level = (settings && settings.studyLevel) || 'journeyman';
  return STUDY_LEVEL_INSTRUCTIONS[level] || STUDY_LEVEL_INSTRUCTIONS.journeyman;
}

const CATEGORIES = [
  {
    name: 'The Doctrines of Grace',
    topics: [
      'Total Depravity',
      'Unconditional Election',
      'Definite Atonement (Limited Atonement)',
      'Irresistible Grace',
      'Perseverance of the Saints',
    ],
  },
  {
    name: 'Soteriology',
    topics: [
      'Justification by Faith Alone',
      'Sanctification',
      'Regeneration',
      'Adoption',
      'The Ordo Salutis',
      'Union with Christ',
      'Glorification',
    ],
  },
  {
    name: 'Christology',
    topics: [
      'The Hypostatic Union',
      'The Atonement',
      'The Resurrection',
      'The Offices of Christ (Prophet, Priest, King)',
      'The Virgin Birth',
    ],
  },
  {
    name: 'The Attributes of God',
    topics: [
      'The Sovereignty of God',
      'The Holiness of God',
      'The Justice of God',
      'The Love of God',
      'The Omniscience of God',
      'The Immutability of God',
    ],
  },
  {
    name: 'Covenant Theology',
    topics: [
      'The Covenant of Works',
      'The Covenant of Grace',
      'The Covenant of Redemption',
      'Law and Gospel',
      'Dispensationalism',
      'The Abrahamic, Davidic and New Covenants',
    ],
  },
  {
    name: 'Ecclesiology',
    topics: [
      'The Nature of the Church',
      'The Marks of a True Church',
      'Baptism',
      'The Lord\'s Supper',
      'Church Discipline',
    ],
  },
  {
    name: 'Eschatology',
    topics: [
      'The Return of Christ',
      'The Resurrection of the Dead',
      'Final Judgment',
      'Heaven and Hell',
    ],
  },
  {
    name: 'The Christian Life',
    topics: [
      'Prayer',
      'Scripture and the Means of Grace',
      'Repentance and Faith',
      'Spiritual Warfare',
      'Suffering and Providence',
    ],
  },
];

function buildTopicBrowser() {
  return CATEGORIES.map((cat, i) => `
    <div class="topic-category" id="cat-${i}">
      <button class="topic-cat-header" data-idx="${i}">
        <span class="topic-cat-name">${cat.name}</span>
        <span class="topic-cat-chevron">&#9660;</span>
      </button>
      <div class="topic-cat-body">
        ${cat.topics.map(t => `
          <button class="topic-item" data-topic="${t.replace(/"/g, '&quot;')}">${t}</button>
        `).join('')}
      </div>
    </div>`).join('');
}

// Type cards and level options come from the shared list (lib/study-types.js),
// so the picker, Suggest a study type and the Study Planner never drift apart.
// Only OFFERED types get a card; retired ones (Open) are never offered anew.
function buildTypePicker() {
  return OFFERED_TYPES.map(t => {
    const active = t.key === DEFAULT_STUDY_TYPE;
    return `
      <button class="study-type-option${active ? ' study-type-option--active' : ''}" data-type="${escapeHtml(t.key)}"${t.noStoryMode ? ' data-no-story="true"' : ''}${t.waitNote ? ' data-wait-note="' + escapeHtml(t.waitNote) + '"' : ''}${t.hint ? ' data-hint="' + escapeHtml(t.hint) + '"' : ''} role="radio" aria-checked="${active}">
        <span class="study-type-name">${escapeHtml(t.label)}</span>
        <span class="study-type-sub">${escapeHtml(t.desc)}</span>
      </button>`;
  }).join('');
}

function buildLevelOptions() {
  return STUDY_LEVELS.map(l =>
    `<option value="${escapeHtml(l.key)}">${escapeHtml(l.label)}</option>`
  ).join('\n          ');
}

// Children's story shelf — twin of buildTopicBrowser() using the SAME accordion
// markup (.topic-category / .topic-cat-header / .topic-cat-body) so it reuses the
// existing CSS and the existing .topic-cat-header accordion click handler. The
// leaf buttons carry a DISTINCT class (.story-item) so they get the Children's
// fill+focus handler, not the adult .topic-item handler. Groups render collapsed.
function buildStoryBrowser() {
  return STORY_GROUPS.map((grp, i) => `
    <div class="topic-category" id="story-cat-${i}">
      <button class="topic-cat-header" data-idx="story-${i}">
        <span class="topic-cat-name">${grp.name}</span>
        <span class="topic-cat-chevron">&#9660;</span>
      </button>
      <div class="topic-cat-body">
        ${grp.stories.map(s => `
          <button class="story-item" data-topic="${s.replace(/"/g, '&quot;')}">${s}</button>
        `).join('')}
      </div>
    </div>`).join('');
}

// ─── GET /study ──────────────────────────────────────────────────────────────
router.get('/study', requireAuth, (req, res) => {
  const content = `
    <div class="page-header">
      <h2 class="page-title">Study</h2>
      <p class="page-subtitle">Select a curated topic or enter your own to generate a study.</p>
    </div>

    <div class="study-plan-bar">
      <!-- Outlined secondary action: Generate Study stays the one filled primary.
           The nib glyph is an HTML entity like the sidebar icons; &#xFE0E; keeps
           it a text glyph rather than an emoji on phones. -->
      <!-- Each tool is a group: its button with its own caption beneath it. -->
      <div class="plan-bar-group">
        <button type="button" id="planStudyBtn" class="btn-warm plan-study-btn" aria-controls="planPanel" aria-expanded="false" aria-describedby="planStudyHint"><span class="plan-study-icon" aria-hidden="true">&#10002;&#xFE0E;</span>Plan a Study</button>
        <span class="plan-study-hint" id="planStudyHint">Not sure what to study? Talk it through first.</span>
      </div>
      <div class="plan-bar-group">
        <button type="button" id="ideasToggleBtn" class="btn-warm ideas-toggle-btn" aria-controls="ideasPanel" aria-expanded="false" aria-describedby="ideasHint"><span class="plan-study-icon" aria-hidden="true">&#9733;&#xFE0E;</span>Study Ideas</button>
        <span class="plan-study-hint" id="ideasHint">Save an idea to come back to later.</span>
      </div>
    </div>

    <!-- Study Ideas: the member's private list of studies to do later
         (public/js/study-ideas.js; routes/study-ideas.js). Collapsible; the
         open/closed state is remembered in this browser. -->
    <section class="ideas-panel" id="ideasPanel" aria-label="Study Ideas" hidden>
      <div class="ideas-panel-head">
        <span class="ideas-panel-title">Study Ideas</span>
        <span class="ideas-panel-sub">Studies you&#8217;d like to do later. Only you can see these.</span>
        <button type="button" class="plan-close-btn" id="ideasCloseBtn" title="Close Study Ideas" aria-label="Close Study Ideas">&#215;</button>
      </div>
      <form class="ideas-form" id="ideasForm" autocomplete="off" novalidate>
        <div class="ideas-form-row">
          <input type="text" id="ideaTitleInput" class="form-input ideas-title-input" maxlength="200"
                 placeholder="An idea for a study&#8230; (e.g. Abraham&#8217;s faith in Genesis 22)" aria-label="Idea title" required>
        </div>
        <textarea id="ideaNotesInput" class="form-input ideas-notes-input" rows="2" maxlength="1000"
                  placeholder="Notes (optional) &#8212; what prompted it, what you want to find out&#8230;" aria-label="Notes"></textarea>
        <div class="ideas-form-row ideas-form-opts">
          <label class="ideas-opt"><span class="ideas-opt-label">Type</span>
            <select id="ideaTypeSelect" class="study-level-select" aria-label="Study type (optional)"></select></label>
          <label class="ideas-opt" id="ideaLevelField"><span class="ideas-opt-label">Level</span>
            <select id="ideaLevelSelect" class="study-level-select" aria-label="Study level (optional)"></select></label>
          <span class="ideas-form-btns">
            <button type="submit" class="btn-primary ideas-save-btn" id="ideaSaveBtn">Add idea</button>
            <button type="button" class="btn-warm" id="ideaCancelEditBtn" hidden>Cancel</button>
          </span>
        </div>
        <p class="ideas-form-error" id="ideasFormError" role="alert" hidden></p>
      </form>
      <div class="ideas-status" id="ideasStatus" aria-live="polite" hidden></div>
      <ul class="ideas-list" id="ideasList"></ul>
    </section>

    <!-- The study creator, with the Study Planner beside it (side by side on wide
         screens, stacked below on narrow — see .study-creator-row in styles.css).
         The planner pane stays hidden until "Plan a Study" opens it. -->
    <div class="study-creator-row" id="studyCreatorRow">
    <div class="study-creator" id="studyCreator">
    <div class="study-type-picker" id="studyTypePicker" role="radiogroup" aria-label="Study type">
      ${buildTypePicker()}
    </div>

    <div class="study-search-bar">
      <input type="text" id="topicInput" class="form-input study-topic-input"
             placeholder="Study any topic..." autocomplete="off">
      <!-- Study level (how much the reader already knows) and reading level (how
           the study is worded; lib/reading-level.js), side by side. study.js hides
           the study level for Explore, the reading level for Children's, and the
           "Match my study level" option for Explore. -->
      <div class="study-level-group" id="studyLevelGroup">
      <div class="study-level-field" id="studyLevelField">
        <label class="form-label" for="studyLevelSelect">Study Level</label>
        <select id="studyLevelSelect" class="study-level-select" aria-describedby="studyLevelCaption">
          ${buildLevelOptions()}
        </select>
        <span class="study-level-caption" id="studyLevelCaption">How much you already know</span>
      </div>
      <div class="study-level-field" id="readingLevelField">
        <label class="form-label" for="readingLevelSelect">Reading Level</label>
        <select id="readingLevelSelect" class="study-level-select" aria-describedby="readingLevelCaption">
          <option value="match">Match my study level</option>
          <option value="middle">Middle school</option>
          <option value="high">High school</option>
          <option value="college">College</option>
        </select>
        <span class="study-level-caption" id="readingLevelCaption">How the study is worded</span>
      </div>
      </div>
      <button id="generateBtn" class="btn-primary">Generate Study</button>
      <button id="appointedStudyBtn" class="btn-warm">Appointed Study</button>
      <button id="suggestTypeBtn" class="btn-warm" disabled>Suggest a study type</button>
    </div>
    <!-- The selected type's hint line (lib/study-types.js hint; the card's
         data-hint), filled by study.js with textContent. Hidden for types without one. -->
    <p class="study-type-hint" id="studyTypeHint" hidden></p>
    </div>

    <section class="plan-panel" id="planPanel" aria-label="Plan a Study" hidden>
      <div class="conversation-header">
        <span class="conversation-header-title">Plan a Study</span>
        <span class="plan-header-tools">
          <!-- Display-only zoom for the conversation — the Tutor/Teacher page's
               pattern, own localStorage key; see PFONT_* in study-planner.js. -->
          <span class="conversation-zoom" role="group" aria-label="Conversation text size">
            <button type="button" class="guide-font-btn guide-font-btn-sm" id="planFontDec" title="Smaller text" aria-label="Smaller text">A&#8722;</button>
            <button type="button" class="guide-font-btn guide-font-btn-md" id="planFontReset" title="Reset text size" aria-label="Reset text size">A</button>
            <button type="button" class="guide-font-btn guide-font-btn-lg" id="planFontInc" title="Larger text" aria-label="Larger text">A+</button>
          </span>
          <button type="button" class="btn-end-session" id="planFreshBtn">Start fresh</button>
          <button type="button" class="plan-close-btn" id="planCloseBtn" title="Close the planner (your conversation is kept)" aria-label="Close the planner">&#215;</button>
        </span>
      </div>

      <div id="planMessages" class="chat-messages plan-messages" aria-live="polite"></div>

      <div id="planBuilds" class="plan-builds" style="display:none;"></div>

      <div class="chat-input-area plan-input-area">
        <textarea id="planInput" class="chat-textarea" rows="2"
                  placeholder="What would you like to study?&#8230;" maxlength="4000"></textarea>
        <div class="chat-input-actions">
          <button type="button" class="btn-primary" id="planSendBtn">Send</button>
          <button type="button" class="btn-stop" id="planStopBtn" style="display:none;">Stop</button>
          <button type="button" class="btn-warm plan-build-btn" id="planBuildBtn" disabled title="Fill in the study creator from this conversation">Build this study</button>
        </div>
      </div>
    </section>
    </div>

    <div id="childrensStoryPicker" class="topic-browser" style="display:none;">
      <p class="topic-browser-label">Browse Bible stories &#8212; tap a group, then tap a story:</p>
      ${buildStoryBrowser()}
    </div>

    <div class="study-length-picker" id="studyLengthPicker" aria-label="Study length" style="display:none;">
      <button class="study-length-btn study-length-btn--active" data-length="Short">Short</button>
      <button class="study-length-btn" data-length="Standard">Standard</button>
      <button class="study-length-btn" data-length="Deep">Deep</button>
    </div>

    <div id="studyLoading" class="study-loading" style="display:none;">
      <p class="loading-text">Preparing your study on <strong id="loadingTopicName"></strong>&#8230;</p>
      <!-- The wait line: DEFAULT_WAIT_NOTE, or the selected type's own waitNote
           (lib/study-types.js), swapped in by study.js when a study starts. -->
      <p class="study-patience-msg" id="studyPatienceMsg" data-default="${escapeHtml(DEFAULT_WAIT_NOTE)}">${escapeHtml(DEFAULT_WAIT_NOTE)}</p>
      <div class="study-verse-rotator" id="studyVerseRotator">
        <blockquote class="study-verse-text" id="studyVerseText"></blockquote>
        <cite class="study-verse-ref" id="studyVerseRef"></cite>
        <div class="study-verse-copyright" id="studyVerseCopyright"></div>
      </div>
      <button id="stopGenerationBtn" class="btn-stop">Stop Generation</button>
    </div>

    <div id="guideArea" style="display:none;">
      <div class="guide-header-bar">
        <h3 class="guide-display-title" id="guideTitle"></h3>
        <span class="guide-translation-badge" id="guideBadge"></span>
        <span class="guide-type-badge-slot" id="guideTypeBadge"></span>
        <span class="guide-reading-level-slot" id="guideReadingLevel"></span>
      </div>
      <div class="guide-font-toolbar">
        <button class="guide-font-btn guide-font-btn-sm" id="fontDecBtn">A&#8722;</button>
        <button class="guide-font-btn guide-font-btn-md" id="fontResetBtn">A</button>
        <button class="guide-font-btn guide-font-btn-lg" id="fontIncBtn">A+</button>
      </div>
      <div class="guide-body" id="guideBody"></div>
      <div class="guide-actions">
        <button class="btn-primary" id="saveLibraryBtn">Save to Library</button>
        <button class="btn-warm" id="dismissGuideBtn">Dismiss</button>
      </div>
    </div>

    <div id="savePanel" class="save-panel" style="display:none;">
      <h4 class="save-panel-title">Save to Library</h4>
      <div class="form-group">
        <label class="form-label">Topic Name</label>
        <input type="text" class="form-input" id="saveTopicInput">
      </div>
      <div class="form-group">
        <label class="form-label">Tags <span class="form-hint">(comma-separated)</span></label>
        <input type="text" class="form-input" id="saveTagsInput"
               placeholder="e.g. soteriology, election, TULIP">
      </div>
      <div class="form-group">
        <label class="form-label">Rating</label>
        <div class="star-rating" id="starRating">
          <span class="star" data-val="1">&#9733;</span>
          <span class="star" data-val="2">&#9733;</span>
          <span class="star" data-val="3">&#9733;</span>
          <span class="star" data-val="4">&#9733;</span>
          <span class="star" data-val="5">&#9733;</span>
        </div>
      </div>
      <div class="form-group">
        <label class="share-toggle-row">
          <input type="checkbox" id="saveShareInput">
          <span class="share-toggle-label">Share to Community</span>
        </label>
        <p class="share-toggle-note">Publishes this study to the Community Studies feed under your name. You can un-share it later from your Library.</p>
      </div>
      <div class="save-panel-btns">
        <button class="btn-primary" id="confirmSaveBtn">Save</button>
        <button class="btn-warm" id="cancelSaveBtn">Cancel</button>
      </div>
    </div>

    <div id="topicBrowser" class="topic-browser">
      <p class="topic-browser-label">Or choose from the curated list:</p>
      ${buildTopicBrowser()}
    </div>`;

  const isAdmin = getIsAdmin(req);
  res.send(renderLayout({
    req,
    activeSection: 'study',
    title: 'Study',
    content,
    scripts: `<script src="/js/study-badges.js?v=6"></script><script src="/js/render-markdown.js?v=2"></script><script src="/js/enhance-further-studies.js?v=2"></script><script src="/js/read-aloud.js?v=1"></script><script src="/js/study-listen.js?v=3"></script><script src="/js/study-bookmark.js?v=2"></script><script src="/js/opposing-views.js?v=3"></script><script src="/js/teacher-entry.js?v=11"></script><script src="/js/study.js?v=38"></script><script src="/js/study-planner.js?v=6"></script><script src="/js/study-ideas.js?v=3"></script><script src="/js/geo-map.js?v=3"></script><script src="/js/orig-words.js?v=2"></script><script src="/js/library.js?v=93"></script>
<script>
window.IS_ADMIN        = ${isAdmin};
window.USER_STUDY_LEVEL = ${inlineJson((req.session.user && req.session.user.settings && req.session.user.settings.studyLevel) || 'journeyman')};
window.USER_READING_LEVEL = ${inlineJson(normalizeReadingChoice(req.session.user && req.session.user.settings && req.session.user.settings.readingLevel))};
window.STUDY_VERSES    = ${inlineJson(getVersePool())};
window.NASB_ATTRIBUTION = ${inlineJson(NASB_ATTRIBUTION)};
window.PLANNER_BOOT    = ${inlineJson({ userKey: req.session.userId })};
window.STUDY_IDEAS_BOOT = ${inlineJson(ideaOptions())};
</script>
<script>
(function() {
  var APPOINTED_TOPICS = [
    // Theology Proper
    "The Existence of God",
    "The Trinity: One God in Three Persons",
    "The Aseity of God",
    "The Immutability of God",
    "The Omniscience of God",
    "The Omnipotence of God",
    "The Omnipresence of God",
    "The Holiness of God",
    "The Justice of God",
    "The Wrath of God",
    "The Love of God",
    "The Sovereignty of God",
    "Divine Simplicity",
    "Divine Eternity and Timelessness",
    "The Eternal Generation of the Son",
    "The Procession of the Holy Spirit",
    "The Filioque Controversy",
    "Trinitarian Relations and Perichoresis",
    // Christology
    "The Hypostatic Union",
    "The Communicatio Idiomatum",
    "The Humiliation and Exaltation of Christ",
    "The Threefold Office of Christ: Prophet, Priest, and King",
    "The Virgin Birth",
    "The Impeccability of Christ",
    "The Resurrection of Christ",
    "The Ascension and Session of Christ",
    "The Active and Passive Obedience of Christ",
    "Penal Substitutionary Atonement",
    // Pneumatology
    "The Personality of the Holy Spirit",
    "The Deity of the Holy Spirit",
    "The Work of the Holy Spirit in Regeneration",
    "The Sealing of the Holy Spirit",
    "Cessationism and the Gifts of the Spirit",
    // Anthropology
    "The Image of God (Imago Dei)",
    "The Fall and Original Sin",
    "Total Depravity",
    "The Bondage of the Will",
    "Original Sin and Imputation",
    // Soteriology
    "Unconditional Election",
    "Definite Atonement",
    "Irresistible Grace",
    "Perseverance of the Saints",
    "The Ordo Salutis",
    "Effectual Calling",
    "Regeneration",
    "Saving Faith",
    "Repentance",
    "Justification by Faith Alone",
    "The Imputation of Christ's Righteousness",
    "Adoption into the Family of God",
    "Sanctification",
    "Union with Christ",
    "Glorification",
    "Assurance of Salvation",
    // Covenant Theology
    "The Covenant of Works",
    "The Covenant of Grace",
    "The Covenant of Redemption (Pactum Salutis)",
    "Law and Gospel",
    "The New Covenant",
    "Israel and the Church in Covenant Theology",
    "Infant Baptism and Covenant Theology",
    "Dispensationalism and the Distinction Between Israel and the Church",
    "Believer's Baptism by Immersion",
    // Ecclesiology
    "The Invisible and Visible Church",
    "The Marks of a True Church",
    "Church Discipline",
    "The Keys of the Kingdom",
    "Baptism: Mode and Meaning",
    "The Lord's Supper: Reformed Doctrine",
    "Presbyterian Church Government",
    "Elder Leadership in the Local Church",
    "The Regulative Principle of Worship",
    "Preaching as a Means of Grace",
    // Eschatology
    "Amillennialism",
    "Postmillennialism",
    "Premillennialism",
    "The Pre-Tribulation Rapture",
    "The Return of Christ",
    "The General Resurrection",
    "The Final Judgment",
    "Heaven and the Beatific Vision",
    "Hell and Eternal Punishment",
    "The New Creation",
    // Bibliology
    "The Inspiration of Scripture",
    "The Inerrancy of Scripture",
    "The Sufficiency of Scripture",
    "Sola Scriptura",
    "The Canon of Scripture",
    "The Perspicuity of Scripture",
    "Grammatical-Historical Hermeneutics",
    "Scripture Interprets Scripture",
    // Biblical Theology
    "The Kingdom of God in Biblical Theology",
    "Typology in the Old Testament",
    "The Messianic Psalms",
    "Prophecy and Fulfillment in the Old Testament",
    "The Servant Songs of Isaiah",
    // Books of the Bible
    "The Book of Job: Suffering and Sovereignty",
    "The Psalms: Theology and Worship",
    "Proverbs and the Fear of the LORD",
    "Isaiah and the Suffering Servant",
    "Jeremiah and the New Covenant",
    "Daniel: Prophecy and the Sovereignty of God",
    "Romans: The Gospel of Justification",
    "Galatians: Freedom from the Law",
    "Ephesians: Election and the Church",
    "Hebrews: Christ as High Priest",
    "James: Faith and Works",
    "Revelation: The Victory of the Lamb",
    "The Gospel of John: The Incarnate Word",
    "The Gospel of Matthew: The Kingdom of Heaven",
    "Romans 8 and the Assurance of the Elect",
    "Romans 9 to 11 and Divine Sovereignty",
    "Ephesians 1 and the Blessings of Election",
    "The Beatitudes: Matthew 5",
    "The Lord's Prayer: Theology and Practice",
    "Psalm 119 and the Love of God's Law",
    "The High Priestly Prayer of John 17",
    "The New Covenant in Hebrews",
    // Church History
    "The Council of Nicaea and the Nicene Creed",
    "Augustine of Hippo: Grace and Predestination",
    "The Pelagian Controversy",
    "Anselm and the Satisfaction Theory of Atonement",
    "The Medieval Church and Scholasticism",
    // The Reformation
    "Martin Luther and Justification by Faith",
    "The Five Solas of the Reformation",
    "John Calvin and the Institutes of the Christian Religion",
    "Calvin on the Knowledge of God",
    "Calvin on Predestination",
    "Calvin on the Lord's Supper",
    "Ulrich Zwingli and the Swiss Reformation",
    "The Heidelberg Catechism",
    "The Belgic Confession",
    "The Canons of Dort",
    "The Synod of Dort and Arminianism",
    "The Westminster Confession of Faith",
    "The Westminster Shorter Catechism",
    "The Westminster Larger Catechism",
    "Theodore Beza and Reformed Scholasticism",
    "Sola Fide: The Article on Which the Church Stands or Falls",
    "Solus Christus: Christ Alone",
    "Soli Deo Gloria: For the Glory of God Alone",
    // Puritan Theology
    "John Owen: The Death of Death in the Death of Christ",
    "John Owen: Communion with God",
    "John Owen: The Holy Spirit",
    "John Owen: Mortification of Sin",
    "Thomas Goodwin on Union with Christ",
    "Richard Sibbes and the Bruised Reed",
    "John Bunyan: Grace Abounding to the Chief of Sinners",
    "Thomas Watson: A Body of Divinity",
    "William Perkins and Covenant Theology",
    "The Puritans on Prayer",
    "The Puritan Doctrine of Sanctification",
    "The Puritan Conscience and Assurance",
    // Jonathan Edwards
    "Jonathan Edwards: Religious Affections",
    "Jonathan Edwards: Freedom of the Will",
    "Jonathan Edwards: Original Sin",
    "Jonathan Edwards: The End for Which God Created the World",
    "The Great Awakening and Reformed Revival",
    "Edwards on Heaven and the Beauty of God",
    // Charles Spurgeon
    "Spurgeon on the Doctrines of Grace",
    "Spurgeon on Justification",
    "Spurgeon on Prayer",
    "Spurgeon: Calvinism and Evangelism",
    "Spurgeon on the Atonement",
    // B.B. Warfield
    "B.B. Warfield on Biblical Inerrancy",
    "B.B. Warfield on the Person of Christ",
    "B.B. Warfield on Perfectionism",
    "Warfield and the Princeton Theology",
    // J. Gresham Machen
    "Machen: Christianity and Liberalism",
    "Machen on the Virgin Birth",
    "Machen and the Founding of Westminster Seminary",
    "The Modernist-Fundamentalist Controversy",
    // Other Key Figures
    "Abraham Kuyper and Common Grace",
    "Herman Bavinck on the Doctrine of God",
    "Herman Bavinck on Holy Scripture",
    "Francis Turretin and Reformed Orthodoxy",
    "John Murray: Redemption Accomplished and Applied",
    "Louis Berkhof: Systematic Theology",
    "Geerhardus Vos: Biblical Theology",
    "R.C. Sproul on the Holiness of God",
    "The Marrow Controversy",
    // Key Doctrines
    "The Sabbath and the Lord's Day",
    "Common Grace",
    "Natural Law and General Revelation",
    "The Two Kingdoms Doctrine",
    "Christian Vocation and the Glory of God",
    "The Third Use of the Law",
    "The Mortification of Sin",
    "The Fear of the LORD",
    "The Doctrine of Providence",
    "Miracles and the Cessation of Gifts",
    "The Regulative Principle of Worship",
    "The Problem of Evil in Reformed Thought",
    "Spiritual Warfare and the Christian Life",
    "Suffering and Providence",
    "The Means of Grace",
    // Polemics and Comparative Theology
    "Calvinism vs. Arminianism",
    "Justification: Trent vs. the Reformation",
    "The Federal Vision Controversy",
    "New Perspective on Paul: A Reformed Critique",
    "Open Theism: A Reformed Response",
    "Word-Faith Theology: A Reformed Critique",
    "Antinomianism and the Third Use of the Law",
    "Theistic Evolution and Reformed Anthropology",
    "The Doxology of Romans 11:36: From Him, Through Him, To Him",
  ];

  var btn = document.getElementById('appointedStudyBtn');
  if (!btn) return;

  btn.addEventListener('click', function() {
    var topic = APPOINTED_TOPICS[Math.floor(Math.random() * APPOINTED_TOPICS.length)];
    var input = document.getElementById('topicInput');
    if (input) {
      input.value = topic;
      input.focus();
    }
  });
})();
</script>`,
  }));
});

// Detect an Anthropic platform content-filter block (HTTP 400). Robust against
// slight rephrasings of the English message: matches either a broadened,
// case-insensitive text signal OR the typed SDK error (BadRequestError /
// invalid_request_error). NOT a local blocklist — this only classifies errors
// the API itself returned.
function isContentFilterError(err) {
  if (!err || err.status !== 400) return false;

  // Text signal — checked across the SDK message and the structured body,
  // lowercased and broadened so a reworded message still matches.
  const text = [
    err.message,
    err.error && err.error.error && err.error.error.message,
    err.error && err.error.message,
  ].filter(Boolean).join(' ').toLowerCase();
  const messageMatch =
    text.includes('content filtering policy') ||  // original exact phrase
    text.includes('content filter') ||
    text.includes('blocked by content');

  // Typed signal — a content-filter block surfaces as a 400 BadRequestError /
  // invalid_request_error. Less fragile than the text match if Anthropic
  // rephrases the message.
  const typedMatch =
    (typeof Anthropic.BadRequestError === 'function' && err instanceof Anthropic.BadRequestError) ||
    (err.error && err.error.error && err.error.error.type === 'invalid_request_error') ||
    (err.error && err.error.type === 'invalid_request_error') ||
    err.type === 'invalid_request_error';

  return messageMatch || typedMatch;
}

// ─── POST /api/study/generate ────────────────────────────────────────────────
// What a member sees when a study can't be finished (still cut off after the
// continuations, or the AI service failed partway). Never any partial text.
const STUDY_UNFINISHED_MESSAGE = "We couldn't finish this study. Please try again.";
router.post('/api/study/generate', requireAuth, async (req, res) => {
  const { topic, studyLevel, studyType, length, readingLevel: readingChoiceIn } = req.body;
  if (!topic || !topic.trim()) {
    return res.status(400).json({ success: false, error: 'Topic is required.' });
  }

  const userSettings  = req.session.user && req.session.user.settings;
  // All study Scripture is verified text inserted by the server via {{verse:...}}
  // markers (NASB 1995 primary from the local cache, ASV as a silent per-verse
  // fallback) — the model never writes verse text. New studies carry the NASB 1995
  // label; a rare fully-ASV-fallback study still shows this label, but its per-verse
  // block citations read (ASV) where the fallback actually occurred.
  const translation   = 'NASB 1995';
  // Length tier system suspended — tiers kept in STUDY_LENGTH_CONFIG but bypassed for now
  const studyLength   = STUDY_LENGTH_CONFIG[length] ? length : 'Short';

  const {
    IRON_INK_CORE_PROMPT,
    IRON_INK_STUDY_PROMPT,
    IRON_INK_EXPLORE_PROMPT,
    IRON_INK_HISTORICAL_PROMPT,
    IRON_INK_SCRIPTURE_PROMPT,
    IRON_INK_OPEN_PROMPT,
    IRON_INK_PEOPLE_PROMPT,
    IRON_INK_PATHWAY_PROMPT,
    IRON_INK_BOOK_PROMPT,
    IRON_INK_OPPOSING_PROMPT,
    IRON_INK_OPPOSING_DEPTH,
    IRON_INK_READING_LEVEL,
    children: IRON_INK_CHILDREN_STORY_PROMPT,
  } = req.app.locals.prompts;

  // Study-type → prompt map. Doctrinal is the default (unchanged legacy behavior).
  const STUDY_TYPE_PROMPTS = {
    doctrinal:  IRON_INK_STUDY_PROMPT,
    explore:    IRON_INK_EXPLORE_PROMPT,
    historical: IRON_INK_HISTORICAL_PROMPT,
    scripture:  IRON_INK_SCRIPTURE_PROMPT,
    open:       IRON_INK_OPEN_PROMPT,
    people:     IRON_INK_PEOPLE_PROMPT,
    pathway:    IRON_INK_PATHWAY_PROMPT,
    book:       IRON_INK_BOOK_PROMPT,
    opposing:   IRON_INK_OPPOSING_PROMPT,
  };
  // A retired type (Open) asked for anew — an old Study Idea, a branch from an
  // Open study, a stale page — is generated as Doctrinal (offeredTypeKey), with
  // no error. Its prompt entry above stays, but nothing new reaches it.
  const offeredKey        = offeredTypeKey(studyType);
  const resolvedStudyType = (offeredKey && STUDY_TYPE_PROMPTS[offeredKey]) ? offeredKey : 'doctrinal';
  const studyPrompt       = STUDY_TYPE_PROMPTS[resolvedStudyType];

  let resolvedStudyLevel = (studyLevel && STUDY_LEVEL_INSTRUCTIONS[studyLevel])
    ? studyLevel
    : ((userSettings && userSettings.studyLevel) || 'journeyman');
  // A type marked noStoryMode (Opposing Views) never becomes a children's story:
  // Children's is coerced to Apprentice, whether it was sent or came from the
  // member's default setting. The page disables the option too; this is the
  // server-side guarantee.
  const typeDef = findType(resolvedStudyType);
  if (resolvedStudyLevel === 'children' && typeDef && typeDef.noStoryMode) resolvedStudyLevel = 'foundations';
  const studyLevelInstruction = STUDY_LEVEL_INSTRUCTIONS[resolvedStudyLevel] || STUDY_LEVEL_INSTRUCTIONS.journeyman;

  // Children's is a STORY MODE, not a writing register. When selected it OVERRIDES the
  // study type entirely: the system prompt is CORE + the children story prompt alone —
  // the chosen type prompt and the level register are both dropped, so a Children's
  // study is always a narrative regardless of which type card was selected. Modeled on
  // the explore special-case below.
  //
  // Depth rule (non-children): the writing register (studyLevel) applies to every type
  // EXCEPT explore (doctrinal, historical, scripture, and open all get the level prefix).
  // Explore has no depth dial by design, so it alone gets no level-register prefix —
  // its system prompt is CORE + the Explore prompt alone.
  let systemPrompt;
  if (resolvedStudyLevel === 'children') {
    systemPrompt = IRON_INK_CORE_PROMPT + '\n\n' + IRON_INK_CHILDREN_STORY_PROMPT;
  } else if (resolvedStudyType === 'explore') {
    systemPrompt = IRON_INK_CORE_PROMPT + '\n\n' + studyPrompt;
  } else {
    systemPrompt = studyLevelInstruction + '\n\n' + IRON_INK_CORE_PROMPT + '\n\n' + studyPrompt;
  }
  // Opposing Views only: its scope and length by depth, last so it is the final
  // word on how much to cover (the shared level text sets only the register).
  if (resolvedStudyType === 'opposing' && IRON_INK_OPPOSING_DEPTH) {
    const depthBlock = IRON_INK_OPPOSING_DEPTH[resolvedStudyLevel] || IRON_INK_OPPOSING_DEPTH.journeyman;
    systemPrompt += '\n\n' + depthBlock;
  }
  // Reading level (how the study is worded), LAST of all, every type except a
  // Children's story. The member's choice comes with the request; a page that
  // sends none (an old cached page) falls back to their saved choice. Anything
  // missing or unknown is "match", which follows the resolved study level
  // (Explore + match = high). lib/reading-level.js.
  const readingChoice = normalizeReadingChoice(readingChoiceIn !== undefined
    ? readingChoiceIn
    : (userSettings && userSettings.readingLevel));
  const resolvedReadingLevel = resolveReadingLevel({ choice: readingChoice, studyLevel: resolvedStudyLevel, studyType: resolvedStudyType });
  if (resolvedReadingLevel && IRON_INK_READING_LEVEL && IRON_INK_READING_LEVEL[resolvedReadingLevel]) {
    systemPrompt += '\n\n' + IRON_INK_READING_LEVEL[resolvedReadingLevel];
  }

  // ── Free-tier meter (dark unless BILLING_ENABLED=true) ──────────────────────
  // Read the FRESH member record (never the stale session snapshot) and block an
  // over-limit free member BEFORE any token spend. When billing is off,
  // getEntitlements returns tier 'unlimited' and this never fires.
  const freshUser = readUsers().find(u => u.id === req.session.userId);
  const ent = getEntitlements(freshUser);
  if (ent.billingEnabled && ent.tier === 'free' && ent.studiesRemaining <= 0) {
    return res.status(402).json({
      success: false,
      error: 'free_limit_reached',
      message: `You've used all ${ent.studyLimit} of your free studies this month.`,
      studyLimit: ent.studyLimit,
      upgradeUrl: '/pricing',
    });
  }

  const reqStart = Date.now();
  console.log(`[study-gen] START topic="${topic.trim()}" type="${resolvedStudyType}" level="${resolvedStudyLevel}" reading="${resolvedReadingLevel || 'none'}" time=${new Date().toISOString()}`);

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const scriptureReminder = 'Remember: do not write any Bible verse text yourself. Quote Scripture only by emitting {{verse:Book Chapter:Verse}} markers; the system inserts the verified verse text.';
  // Opposing Views gets its own framing: Part 1 is the view in its defenders'
  // terms (or the objection at its strongest), so "a Reformed study guide on
  // this topic" would be the wrong ask.
  const userMessage = resolvedStudyType === 'opposing'
    ? `The member has named a view they disagree with, or an objection or hard question raised against the faith, and wants an Opposing Views study of it: ${topic.trim()}\n\n${scriptureReminder}`
    : `Generate a Reformed theological study guide on the following topic from a biblical and confessional perspective: ${topic.trim()}\n\n${scriptureReminder}`;
  // One ceiling for every study — all types, all levels, Explore, Opposing
  // Views and Children's stories: STUDY_MAX_TOKENS (lib/study-complete.js).
  // Thinking counts toward it. Length is set by the prompts, not by this; it
  // is a backstop, and a study that still reaches it is continued, never
  // delivered cut off (generateCompleteStudy).
  const maxTokens = STUDY_MAX_TOKENS;

  // The content filter blocks the specific generated OUTPUT, which differs on
  // every call — so a fresh regeneration usually passes. Retry up to 3 times
  // total on a content-filter block before giving up.
  const MAX_ATTEMPTS = 3;

  // A study can take many minutes (a long study plus up to two continuations).
  // So nothing between here and the member — the browser (Firefox gives up
  // after 300s with no response), nginx's proxy_read_timeout, any other proxy —
  // gives up on a silent connection, the response starts now and a space is
  // sent every 15s until the JSON is ready. Leading whitespace is valid JSON,
  // so res.json() in the browser reads it as before. The status is therefore
  // 200 from here on: a failure is { success: false, error } in the body, which
  // is what the client checks. (Every check that needs another status — topic,
  // free-study limit — has already answered above.) Nothing is written but
  // spaces until the study is finished: never any partial text.
  res.status(200);
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.set('X-Accel-Buffering', 'no'); // nginx: pass the spaces through, don't buffer
  res.flushHeaders();
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(' '); }, 15000);
  res.on('close', () => clearInterval(heartbeat));
  const sendJson = (body) => {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end(JSON.stringify(body));
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const attemptStart = Date.now();
    try {
      console.log(`[study-gen] Calling Anthropic API — attempt ${attempt} time=${new Date().toISOString()}`);
      // Streamed for every study type: the SDK refuses a non-streaming create()
      // whose max_tokens could run past 10 minutes, and throws before sending
      // anything. finalMessage() resolves to the same Message a create() returns.
      // generateCompleteStudy makes the call, and if it stops at max_tokens,
      // continues it (up to MAX_CONTINUATIONS) and joins the parts, or starts
      // over once if no study text was written. It returns only a finished
      // study; otherwise it throws and the member gets an error, no text.
      let lastStream = null;
      const done = await generateCompleteStudy({
        userMessage,
        call: (messages) => {
          lastStream = client.messages.stream({
            model:         'claude-opus-5-5',
            max_tokens:    maxTokens,
            output_config: { effort: 'medium' },
            system:        systemPrompt,
            messages,
          });
          return lastStream.finalMessage();
        },
        // On Opus 5.5 a safety-classifier decline arrives as HTTP 200 with
        // stop_reason 'refusal' rather than a 400. Route it through the same
        // content-filter retry path below (a fresh, whole generation).
        onRefusal: (message) => {
          const refusal = new Error('refusal: ' + ((message.stop_details && message.stop_details.category) || 'uncategorized'));
          refusal.isRefusal = true;
          // A streamed Message carries no _request_id; the stream holds it.
          refusal.request_id = (lastStream && lastStream.request_id) || message._request_id;
          return refusal;
        },
        // Reached the ceiling: it will be continued (or restarted). No topic
        // and no member data here: type, levels and token counts only.
        onLimit: ({ continuations, restarts, outputTokens }) => {
          console.warn(`[study-gen] WARNING: study reached max_tokens — type="${resolvedStudyType}" level="${resolvedStudyLevel}" reading="${resolvedReadingLevel || 'none'}" output_tokens=${outputTokens} max_tokens=${maxTokens} continuations_so_far=${continuations} restarts_so_far=${restarts}`);
        },
      });
      console.log(`[study-gen] API call ${attempt} finished in ${Date.now() - attemptStart}ms — success`);
      if (done.continuations || done.restarts) {
        console.warn(`[study-gen] study finished after continuations=${done.continuations} restarts=${done.restarts} — type="${resolvedStudyType}" level="${resolvedStudyLevel}" reading="${resolvedReadingLevel || 'none'}" output_tokens=${done.outputTokens.join('+')}`);
      }
      // The whole joined study. Scripture is injected only now, after joining.
      const studyText = done.text;

      // Replace every {{verse:...}} marker with real, verified verse text — NASB
      // 1995 from the local cache, ASV as a silent per-verse fallback. The model
      // never writes Scripture; all verse text is inserted here. Unresolvable
      // markers collapse to the plain reference — never model-generated verse
      // text. The Lockman notice is appended when NASB text was injected.
      // Multi-verse quotations carry each verse's number (lib/asv.js).
      const content = injectWithAttribution(studyText, undefined, { verseNumbers: true });

      // Study Map tags (theology areas, subject, passages) — one quick Haiku call
      // with a hard timeout; on any failure it falls back to tags worked out from
      // the study itself, so generation never fails on tagging. The tags wait in
      // the member's session until the study is saved (routes/library.js).
      try {
        const studyMap = await tagStudy({ topic: topic.trim(), content, timeoutMs: 8000 });
        // Generation takes minutes; reload the session first so writing the tags
        // can't put back a stale copy over changes made meanwhile (e.g. Settings).
        await new Promise(resolve => req.session.reload(err => {
          if (!err) rememberGeneratedMap(req.session, content, studyMap);
          resolve();
        }));
      } catch (tagErr) {
        console.error('[study-gen] study map tagging failed:', tagErr.message);
      }
      console.log(`[study-gen] DONE total time=${Date.now() - reqStart}ms`);
      const su = req.session.user || {};
      logEvent(su.id || req.session.userId, su.fullName, 'study_generated', { topic: topic.trim(), studyType: resolvedStudyType });

      // ── Meter increment (dark unless BILLING_ENABLED=true) ──────────────────
      // Count this successful generation ONLY when the member is actually being
      // metered (billing on + free tier). Fresh read -> mutate one field -> write,
      // so no other field is clobbered. Comp/paid/flag-off members are never
      // metered, so this is a no-op for them. Report remaining back to the client.
      let studiesRemaining;
      try {
        const usersNow = readUsers();
        const idx = usersNow.findIndex(u => u.id === req.session.userId);
        if (idx !== -1) {
          const entNow = getEntitlements(usersNow[idx]);
          if (entNow.billingEnabled && entNow.tier === 'free') {
            recordStudy(usersNow[idx]);
            writeUsers(usersNow);
            studiesRemaining = getEntitlements(usersNow[idx]).studiesRemaining;
          }
        }
      } catch (meterErr) {
        // Metering must never break a successful generation — log and move on.
        console.error('[study-gen] meter increment failed:', meterErr.message);
      }

      return sendJson({ success: true, content, topic: topic.trim(), translation, studyLength, studyLevel: resolvedStudyLevel, studyType: resolvedStudyType, ...(resolvedReadingLevel ? { readingLevel: resolvedReadingLevel } : {}), ...(studiesRemaining !== undefined ? { studiesRemaining } : {}) });
    } catch (err) {
      if (err.isRefusal || isContentFilterError(err)) {
        console.log(`[study-gen] API call ${attempt} finished in ${Date.now() - attemptStart}ms — filtered`);
        const requestId = err.request_id || err.requestID ||
          (err.headers && (err.headers['request-id'] || err.headers['x-request-id'])) || 'unknown';
        console.log(`Study generation — content-filter block on attempt ${attempt}/${MAX_ATTEMPTS} (request_id: ${requestId})`);

        if (attempt < MAX_ATTEMPTS) {
          console.log(`[study-gen] Content filter triggered retry ${attempt}/${MAX_ATTEMPTS}`);
          console.log(`Study generation — retrying with a fresh generation (attempt ${attempt + 1}/${MAX_ATTEMPTS})`);
          continue; // fresh API call; the output differs, so a retry has a good chance of passing
        }

        // All attempts were blocked by the content filter — give up with an honest message.
        console.log('Study generation — all attempts blocked by content filter; returning friendly message.');
        console.log(`[study-gen] DONE total time=${Date.now() - reqStart}ms`);
        return sendJson({
          success: false,
          error: "We couldn't generate a study on this topic right now. This occasionally happens with weighty subjects. Please try again, or try rephrasing the topic slightly.",
        });
      }

      // Still unfinished after the continuations (or no text after a restart):
      // never deliver a partial study. Error only, no text; nothing is saved
      // (the client saves only a success) and nothing is metered (the meter
      // counts only after success, above).
      if (err instanceof IncompleteStudyError) {
        const i = err.info || {};
        console.warn(`[study-gen] INCOMPLETE — not delivered: reason="${err.reason}" type="${resolvedStudyType}" level="${resolvedStudyLevel}" reading="${resolvedReadingLevel || 'none'}" continuations=${i.continuations} restarts=${i.restarts} output_tokens=${(i.outputTokens || []).join('+')}`);
        console.log(`[study-gen] DONE total time=${Date.now() - reqStart}ms`);
        return sendJson({ success: false, error: STUDY_UNFINISHED_MESSAGE });
      }

      // Any other error (the AI service failed, possibly partway through a
      // study or a continuation): no retry, no text — the same message.
      console.log(`[study-gen] API call ${attempt} finished in ${Date.now() - attemptStart}ms — failure`);
      // One line with the real SDK error, so it is never hidden behind the
      // member's generic message.
      console.error(`[study-gen] FAILED type="${resolvedStudyType}" level="${resolvedStudyLevel}" topic="${topic.trim()}" status=${err && err.status !== undefined ? err.status : 'none'} message=${err && err.message}`);
      console.error('Study generation error — status:', err.status);
      console.error('Study generation error — message:', err.message);
      console.error('Study generation error — full:', err);
      console.log(`[study-gen] DONE total time=${Date.now() - reqStart}ms`);
      return sendJson({ success: false, error: STUDY_UNFINISHED_MESSAGE });
    }
  }
});

// ─── POST /api/study/suggest-type ────────────────────────────────────────────
// Recommends which of the study types (lib/study-types.js) best fits a topic. Advisory only —
// the client highlights the suggestion in the picker, and whatever the member has
// selected at Generate is what gets used.
//
// Classification is on the shape of the SUBJECT, never the reader: no study level
// or depth is inferred here.

// The keys the picker uses, with the exact card descriptions members read —
// the same shared list GET /study renders the cards from (lib/study-types.js),
// so the model always classifies against what the member actually sees.
// OFFERED types only: a retired type (Open) is never suggested.
const SUGGEST_TYPE_OPTIONS = OFFERED_TYPES;
// What an unclear topic or an unusable reply falls back to, now that Open is
// retired: Pathway lets the subject set its own shape, as Open did.
const SUGGEST_FALLBACK = 'pathway';

const SUGGEST_VALID_KEYS = SUGGEST_TYPE_OPTIONS.map(o => o.key);

// Strip ``` fences before parsing. Asking for bare JSON usually gets bare JSON,
// but a fenced reply is the common failure and is cheap to recover from.
function parseSuggestion(raw) {
  let text = String(raw || '').trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

router.post('/api/study/suggest-type', requireAuth, aiLimiter, async (req, res) => {
  const { topic } = req.body;
  if (!topic || !String(topic).trim()) {
    return res.status(400).json({ success: false, error: 'Enter a topic first.' });
  }

  const cleanTopic = String(topic).trim().slice(0, 300);

  // Note the label/key split: `people` is shown to members as "Subject". The model
  // is told to return the KEY, and the key is validated below — otherwise a
  // sensible-looking "subject" would silently fall back to Pathway.
  const typeList = SUGGEST_TYPE_OPTIONS
    .map(o => `- ${o.key} (shown as "${o.label}"): ${o.desc}`)
    .join('\n');

  const systemPrompt =
    'You help a Reformed Bible study platform choose which study type best fits a topic.\n\n' +
    'The ' + SUGGEST_TYPE_OPTIONS.length + ' study types are:\n' + typeList + '\n\n' +
    'Choose the ONE type that best fits the shape of the subject itself — what kind of thing ' +
    'it is and how it is best studied. Do not consider the reader\'s experience level, and do ' +
    'not comment on difficulty or depth.\n\n' +
    'A person, place, or thing from church history (for example John Calvin, ' +
    'Augustine, or the Heidelberg Catechism) is people. An event, period, movement, ' +
    'council, or synod from church history (for example the Reformation or the Synod ' +
    'of Dort) is historical. What a historical figure taught on one doctrine (for ' +
    'example Calvin on predestination) is doctrinal. A view the member wants to ' +
    'answer (for example Arminianism or Roman Catholic teaching) is opposing, and so is an ' +
    'objection or hard question raised against the faith (for example the problem of evil, ' +
    'Bible contradictions, or what happens to those who never heard the gospel).\n\n' +
    'If the topic does not clearly fit a more specific type, answer "' + SUGGEST_FALLBACK + '" — that is a legitimate ' +
    'answer, not a failure, and Pathway lets the subject set the shape of the study.\n\n' +
    'Respond with JSON only, in exactly this form:\n' +
    '{"type": "<key>", "reason": "<one short sentence>"}\n\n' +
    'Use one of these exact keys: ' + SUGGEST_VALID_KEYS.join(', ') + '. ' +
    'The reason must be one short sentence explaining the fit, addressed to the member. ' +
    'No preamble, no explanation outside the JSON, no markdown code fences.';

  const userMessage = `Topic: ${cleanTopic}`;

  try {
    const client  = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const message = await client.messages.create({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 200,
      system:     systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
    });

    // Read text blocks only rather than content[0] — harmless on Haiku (no
    // thinking requested), and an empty reply parses to null and degrades to
    // Pathway below.
    const parsed = parseSuggestion(message.content.filter(b => b.type === 'text').map(b => b.text).join(''));

    // Any unusable answer degrades to Pathway rather than failing the request —
    // Pathway lets the subject set its own shape, so it is a safe default.
    if (!parsed) {
      return res.json({
        success: true,
        type:    SUGGEST_FALLBACK,
        reason:  'No single type stood out for this topic — Pathway follows the subject wherever it leads.',
      });
    }

    const type = SUGGEST_VALID_KEYS.includes(parsed.type)
      ? parsed.type
      : SUGGEST_FALLBACK;

    let reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
    if (!reason) reason = 'Suggested based on the shape of this topic.';
    reason = reason.slice(0, 240);

    return res.json({ success: true, type, reason });

  } catch (err) {
    console.error('[study/suggest-type]', err.message);
    return res.status(500).json({ success: false, error: 'Could not suggest a type. Please try again.' });
  }
});

module.exports = router;
