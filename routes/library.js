const express   = require('express');
const fs        = require('fs');
const path      = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const { aiRequest, conversation, ours, typed, passage, READER_RULE } = require('../lib/ai-text');
const rateLimit = require('express-rate-limit');
const { randomUUID } = require('crypto');
const { requireAuth, renderLayout } = require('./layout');
const notepadRoutes = require('./notepad');
const { deleteBookmarksForStudy } = require('./study-bookmarks');
const { deleteMarksForStudy } = require('./study-marks');
const { mayUseLinkedStudies } = require('./linked-studies');
const linkedStudies = require('../lib/linked-studies');
const { sessionsStore, keptStore, deleteKeptLessons, deleteSessions } = require('../lib/teacher-store');
const { notesStore, deleteStudyNotes } = require('../lib/study-notes');
const { sharesStore, deleteSharesForStudy, privateCopyText, privateCopyWithText } = require('../lib/study-shares');
const { waitForAll } = require('../lib/section-recap');
const { injectWithAttribution, resolve, NASB_ATTRIBUTION } = require('../lib/asv');
const { takeGeneratedMap, deriveMap } = require('../lib/study-map');
const geo = require('../lib/geo');
const { mapFor } = require('../lib/geo-regions');
const original = require('../lib/original');
const { TYPE_KEYS } = require('../lib/study-types');
const startHere = require('../lib/start-here');
const { isReadingLevel } = require('../lib/reading-level');
const { memberStudyLevel, memberReadingLevel, sessionSettings } = require('../lib/member-levels');
const { generateCompleteStudy, IncompleteStudyError, ANSWER_CONTINUE_INSTRUCTION } = require('../lib/study-complete');
const { startKeepAlive } = require('../lib/keep-alive');

// Highlight-panel answers (Ask, Explore, follow-ups, Ctrl+Alt+T, Explain this
// word). The ceiling sits far above these short answers (thinking counts toward
// it) and stays under the SDK's limit for an unstreamed request; an answer that
// still reaches it is continued, never shown cut off.
const PANEL_ANSWER_MAX_TOKENS = 16000;
const ANSWER_UNFINISHED_MESSAGE = "We couldn't finish this answer. Please try again.";

const router      = express.Router();
const STUDIES_PATH = path.join(__dirname, '../data/studies.json');

function readStudies() {
  try {
    if (!fs.existsSync(STUDIES_PATH)) return [];
    return JSON.parse(fs.readFileSync(STUDIES_PATH, 'utf8'));
  } catch { return []; }
}

// Atomic write: a temp file (pid in the name — pm2 reload overlaps two
// processes for a moment), then rename it over the store, so a crash mid-write
// leaves the previous file intact rather than a truncated one.
function writeStudies(data) {
  const tmp = `${STUDIES_PATH}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, STUDIES_PATH);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
}

// Archive is a light write; this sits under the global /api/ limiter as a
// second, tighter guard (the bulk route can carry up to ARCHIVE_BULK_MAX ids).
const archiveLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      30,
  message:  { success: false, error: 'Too many requests. Please wait a moment and try again.' },
  standardHeaders: true,
  legacyHeaders:   false,
});
const ARCHIVE_BULK_MAX = 200;

// { kept: true } when this study now lives in Admin > Start here, else nothing.
function keptFlag(study) {
  const view = startHere.libraryView(study.userId, [study]);
  return view && view.keptIds.length ? { kept: true } : {};
}

// ─── GET /library ─────────────────────────────────────────────────────────────
router.get('/library', requireAuth, (req, res) => {
  const content = `
    <div class="page-header">
      <h2 class="page-title">Library</h2>
      <p class="page-subtitle">Your saved studies and dialogue sessions.</p>
    </div>

    <div class="lib-tabs">
      <button class="lib-tab active" data-tab="studies">Studies</button>
      <button class="lib-tab" data-tab="dialogues">Dialogues</button>
      <button class="lib-tab" data-tab="notes">Notes</button>
      <button class="lib-tab" data-tab="shared" id="libSharedTab" hidden>Shared with me</button>
    </div>

    <div id="tab-studies" class="lib-tab-content">
      <div class="library-filter-bar">
        <input type="text" id="filterTag" class="form-input library-filter-input"
               placeholder="Filter by tag&#8230;">
        <select id="filterRating" class="form-select library-filter-select">
          <option value="">All ratings</option>
          <option value="5">&#9733;&#9733;&#9733;&#9733;&#9733; &nbsp;5 stars</option>
          <option value="4">&#9733;&#9733;&#9733;&#9733; &nbsp;4+ stars</option>
          <option value="3">&#9733;&#9733;&#9733; &nbsp;3+ stars</option>
          <option value="1">Any rated</option>
        </select>
        <select id="filterStatus" class="form-select library-filter-select" aria-label="Show studies">
          <option value="">Main Library</option>
          <option value="studying">Not completed</option>
          <option value="completed">Completed</option>
          <option value="archived">Archived</option>
          <option value="in-progress">Unfinished lessons</option>
        </select>
        <button type="button" id="libSelectBtn" class="lib-select-btn" aria-pressed="false">Select</button>
        <span id="libStudyCount" class="library-study-count" aria-live="polite"></span>
      </div>
      <div id="libSelectBar" class="lib-select-bar" role="toolbar" aria-label="Selected studies" hidden>
        <button type="button" id="libSelectAction" class="lib-select-action" disabled>Archive selected</button>
        <button type="button" id="libSelectAll" class="lib-select-link">Select all</button>
        <button type="button" id="libSelectCancel" class="lib-select-link">Cancel</button>
      </div>
      <p id="libStartHereNote" class="start-here-line" hidden>Your Start here studies are kept in Admin &gt; Start here.</p>
      <div id="studyCardsGrid" class="study-cards-grid">
        <p class="library-loading-msg">Loading&#8230;</p>
      </div>
      <button type="button" id="libArchivedHint" class="lib-archived-hint" hidden></button>

      <div id="libGuideArea" style="display:none;">
        <div class="guide-header-bar">
          <h3 class="guide-display-title" id="libGuideTitle"></h3>
          <span class="guide-translation-badge" id="libGuideBadge"></span>
          <span class="guide-type-badge-slot" id="libGuideTypeBadge"></span>
          <span class="guide-reading-level-slot" id="libGuideReadingLevel"></span>
          <span class="guide-length-slot" id="libGuideLength"></span>
        </div>
        <div id="libArchivedNote" class="lib-archived-note" hidden>
          <span class="lib-archived-label">Archived</span>
          <button type="button" id="libUnarchiveBtn" class="lib-archived-unarchive">Unarchive</button>
        </div>
        <div id="libSharedBy" class="lib-shared-by" hidden></div>
        ${mayUseLinkedStudies(req) ? '<div id="libLinkedLine" class="lib-linked-line" hidden></div>\n        ' : ''}<div id="libLineageCrumb" class="lib-lineage-crumb" style="display:none;"></div>
        <div class="guide-font-toolbar">
          <button class="guide-font-btn guide-font-btn-sm" id="libFontDecBtn">A&#8722;</button>
          <button class="guide-font-btn guide-font-btn-md" id="libFontResetBtn">A</button>
          <button class="guide-font-btn guide-font-btn-lg" id="libFontIncBtn">A+</button>
          <a class="guide-print-btn sn-toolbar-link" id="libNotesLink" href="/library" hidden>Study Notes</a>
          <button type="button" class="guide-print-btn sn-toolbar-link" id="libShareBtn" hidden>Share with a member</button>
          <button class="guide-print-btn" id="libPrintBtn" title="Print or save as PDF">&#9113; Print / Download</button>
          <span class="private-copy-note" id="libPrivateNote" hidden></span>
        </div>
        <div class="guide-body" id="libGuideBody"></div>
        <div id="libBranchesList" class="lib-branches-list" style="display:none;"></div>
        <div id="libTreeLaunch" class="lib-tree-launch" style="display:none;">
          <button type="button" class="lib-view-tree-btn" id="libViewTreeBtn">&#127795; View full tree</button>
        </div>
        <div class="guide-actions">
          <button class="btn-warm" id="libBackBtn">Back to Library</button>
        </div>
      </div>
    </div>

    <div id="tab-dialogues" class="lib-tab-content" style="display:none;">
      <div id="dialogueCardsGrid" class="study-cards-grid">
        <p class="library-loading-msg">Loading&#8230;</p>
      </div>
    </div>

    <div id="tab-notes" class="lib-tab-content" style="display:none;">
      <div id="notesAllGrid">
        <p class="library-loading-msg">Loading&#8230;</p>
      </div>
    </div>

    <div id="tab-shared" class="lib-tab-content" style="display:none;">
      <p class="shared-intro">Studies and Study Notes other members have shared with you. They are read only.</p>
      <div id="sharedWithMeList">
        <p class="library-loading-msg">Loading&#8230;</p>
      </div>
    </div>

    <div id="guideModal" class="guide-modal" style="display:none;" role="dialog" aria-modal="true">
      <div class="guide-modal-inner">
        <div class="guide-modal-header">
          <div>
            <h3 class="guide-modal-title" id="modalTitle"></h3>
            <span class="guide-translation-badge" id="modalBadge"></span>
          </div>
          <button class="modal-close-btn" id="closeModal" title="Close">&#10005;</button>
        </div>
        <div class="guide-font-toolbar" id="modalFontToolbar">
          <button class="guide-font-btn guide-font-btn-sm" id="modalFontDec">A&#8722;</button>
          <button class="guide-font-btn guide-font-btn-md" id="modalFontReset">A</button>
          <button class="guide-font-btn guide-font-btn-lg" id="modalFontInc">A+</button>
          <button class="guide-print-btn" id="modalPrint" title="Print or save as PDF">&#9113; Print / Download</button>
        </div>
        <div class="guide-modal-body" id="modalBody"></div>
      </div>
    </div>

    <div id="treeModal" class="guide-modal" style="display:none;" role="dialog" aria-modal="true" aria-label="Study tree">
      <div class="guide-modal-inner tree-modal-inner">
        <div class="guide-modal-header">
          <div>
            <h3 class="guide-modal-title" id="treeModalTitle">&#127795; Study Tree</h3>
            <span class="tree-modal-sub" id="treeModalSub"></span>
          </div>
          <button class="modal-close-btn" id="closeTreeModal" title="Close">&#10005;</button>
        </div>
        <div class="tree-modal-body" id="treeModalBody"></div>
      </div>
    </div>`;

  res.send(renderLayout({
    req,
    activeSection: 'library',
    tour: 'library',
    title: 'Library',
    content,
    scripts: '<script src="/js/study-badges.js?v=9"></script><script src="/js/render-markdown.js?v=2"></script><script src="/js/enhance-further-studies.js?v=2"></script><script src="/js/read-aloud.js?v=2"></script><script src="/js/study-listen.js?v=3"></script><script src="/js/study-bookmark.js?v=2"></script><script src="/js/opposing-views.js?v=3"></script><script src="/js/teacher-entry.js?v=12"></script><script src="/js/geo-map.js?v=7"></script><script src="/js/orig-words.js?v=2"></script><script src="/js/study-marks.js?v=3"></script><script src="/js/library.js?v=112"></script><script src="/js/study-share.js?v=6"></script><script src="/js/shared-copy.js?v=1"></script><script src="/js/shared-with-me.js?v=4"></script>',
  }));
});

// ─── GET /api/library ─────────────────────────────────────────────────────────
// Every study of the member's own. The account in charge of Start here also gets
// startHere.keptIds: the ones the Library's lists leave out (they still open here).
router.get('/api/library', requireAuth, (req, res) => {
  const studies = readStudies().filter(s => s.userId === req.session.userId);
  studies.sort((a, b) => new Date(b.savedAt) - new Date(a.savedAt));
  const view = startHere.libraryView(req.session.userId, studies);
  res.json({ success: true, studies, ...(view ? { startHere: view } : {}) });
});

// Linked Studies, for a study just saved. The study is already saved, so a failure
// here only says so. From the body:
//   generatedTopic — the subject it was generated from, whatever it is saved as. A
//                    title of one of the member's plans joins that plan's group. A
//                    branch (Further Studies) is not from a plan.
//   groupName      — sent only when the member changed the form's group field
// again: the study had been saved before (a note, a retry). It stays in its group
// unless the member chose another.
// Answers { linkedTo } when linked, { linkFailed } when it could not be, else {}.
async function linkSavedStudy(req, study, again) {
  const { generatedTopic, groupName } = req.body;
  const userId = req.session.userId;
  const title  = typeof generatedTopic === 'string' && !study.parentId ? generatedTopic : null;
  const chosen = typeof groupName === 'string';
  const failed = chosen ? (linkedStudies.cleanName(groupName) ? 'planned' : again ? 'unlink' : null) : title ? 'unknown' : null;
  try {
    if (!chosen && again) {
      const g = linkedStudies.groupsFor(userId, linkedStudies.ownStudyIds(userId)).find(x => x.studyIds.includes(study.id));
      if (g) return { linkedTo: g.name };
    }
    if (!chosen && !title) return {};
    let r;
    if (!chosen) r = await linkedStudies.joinPlan(userId, study.id, title);
    else if (linkedStudies.cleanName(groupName).length > linkedStudies.NAME_MAX) throw new Error('group name too long');
    else if (again) r = await linkedStudies.setLink(userId, study.id, { name: groupName, move: true });
    else r = await linkedStudies.linkAs(userId, study.id, title, groupName);
    if (r.error) throw new Error(r.error);
    return r.name ? { linkedTo: r.name } : {};
  } catch (err) {
    console.error('Linked Studies link failed:', err.message);
    const how = err.planned ? 'planned' : failed;
    return how ? { linkFailed: how } : {};
  }
}

// The details a member can change on a saved study, from Edit Study or the Save to
// Library form. Only what is given changes.
function applyDetails(study, { topic, tags, rating, shared }) {
  if (topic !== undefined) study.topic = String(topic).trim();
  if (tags !== undefined) {
    study.tags = String(tags).split(',').map(t => t.trim()).filter(Boolean);
  }
  if (rating !== undefined) {
    study.rating = Math.min(5, Math.max(0, parseInt(rating) || 0));
  }
  if (shared !== undefined) {
    const nextShared = shared === true;
    // Stamp sharedAt only on the private → shared transition so the community
    // feed can sort by "when shared". Leave the original stamp if already shared.
    if (nextShared && study.shared !== true) {
      study.sharedAt = new Date().toISOString();
    }
    study.shared = nextShared;
  }
}

// Why this study can't be put in Community, or '': a copy of a study shared privately
// (lib/study-shares.js). One already there keeps its place until it is taken down.
function communityRefusal(study, shared) {
  return shared === true && study.shared !== true ? privateCopyText(study) : '';
}

const SAVE_ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// ─── POST /api/library/save ──────────────────────────────────────────────────
// saveId: the id given to a study when it was generated (routes/study.js), sent with
// every save of it, so it is saved once however many saves arrive. A later one from
// the form (fromForm) gives the saved study the form's details; any other leaves it
// as it is. Its text, notes, marks and dates are never touched.
router.post('/api/library/save', requireAuth, async (req, res) => {
  const { topic, content, translation, tags, rating, studyLength, studyLevel, studyType, createdAt, shared } = req.body;
  if (!topic || !content) {
    return res.status(400).json({ success: false, error: 'Topic and content are required.' });
  }

  const parsedTags = Array.isArray(tags)
    ? tags.map(t => t.trim()).filter(Boolean)
    : (tags || '').split(',').map(t => t.trim()).filter(Boolean);

  const studies = readStudies();
  const saveId  = typeof req.body.saveId === 'string' && SAVE_ID_RE.test(req.body.saveId) ? req.body.saveId : null;
  const holder  = saveId ? studies.find(s => s.id === saveId) : null;
  if (holder && holder.userId === req.session.userId) {
    if (req.body.fromForm === true) {
      const refused = communityRefusal(holder, shared);
      if (refused) return res.status(403).json({ success: false, error: refused });
      applyDetails(holder, { topic, tags: parsedTags.join(','), rating, shared: shared === true });
      writeStudies(studies);
    }
    const link = mayUseLinkedStudies(req) ? await linkSavedStudy(req, holder, true) : {};
    return res.json({ success: true, study: holder, ...keptFlag(holder), ...link });
  }

  // From a live Room (room.js): the room's study has no save id, so the member's own
  // copy is known by its text, whatever they have since named it. Nothing is saved
  // or changed when they have one.
  if (req.body.fromRoom === true) {
    const have = studies.find(s => s.userId === req.session.userId && s.content === content);
    if (have) return res.json({ success: true, study: have, already: true, ...keptFlag(have) });
  }

  // The text of a study shared with them privately: a second copy is private too.
  const privateCopy = privateCopyWithText(studies, req.session.userId, content);
  if (privateCopy && shared === true) {
    return res.status(403).json({ success: false, error: privateCopyText(privateCopy) });
  }

  const userSettings = req.session.user && req.session.user.settings;
  const validLevels  = ['foundations', 'journeyman', 'scholar'];
  // The shared type list (lib/study-types.js), so a new type can never be
  // silently saved as 'doctrinal' again.
  const validTypes   = TYPE_KEYS;
  const now          = new Date().toISOString();
  const isShared     = shared === true;

  // Branch lineage (optional, additive). A study created by "branching" from
  // another carries parentId (the study it branched from) and rootId (the study
  // at the top of that branch's tree). Both default to null for a study created
  // normally (not by branching). Only a non-empty string is a valid id shape;
  // anything else (number, object, empty string, missing) coerces to null rather
  // than erroring. Dangling references are tolerated by design (graceful
  // orphaning) — we do NOT verify the referenced ids exist at save time.
  const coerceId = (v) => (typeof v === 'string' && v.trim() !== '') ? v : null;
  const parentId = coerceId(req.body.parentId);
  const rootId   = coerceId(req.body.rootId);

  // Branch provenance (optional, additive). sourcePrompt is the exact "Further
  // Studies" prompt text this study was branched from — used to gate that prompt
  // (one branch per prompt) when its parent is later viewed in the Library. It is
  // prompt text, not an id, so we trim to a non-empty string or null (never
  // coerceId). Null for any study not created by clicking a Further-Studies prompt.
  const coerceText = (v) => (typeof v === 'string' && v.trim() !== '') ? v.trim() : null;
  const sourcePrompt = coerceText(req.body.sourcePrompt);

  // Defense in depth: a branch (has a parentId) may never be an Explore study.
  // Explore STARTS a study journey; a branch CONTINUES one with a bounded type.
  // The client already disables Explore in branch mode, but the client can be
  // bypassed — so coerce a branch's Explore to the branch default here. Gentle
  // (matches the validTypes coercion pattern) and applies only to this new save;
  // existing records are never rewritten.
  let resolvedType = validTypes.includes(studyType) ? studyType : 'doctrinal';
  if (parentId && resolvedType === 'explore') resolvedType = 'pathway';

  const study = {
    id:          saveId && !holder ? saveId : randomUUID(),
    userId:      req.session.userId,
    topic:       topic.trim(),
    content,
    translation: translation || 'ASV',
    tags:        parsedTags,
    rating:      Math.min(5, Math.max(0, parseInt(rating) || 0)),
    // A new study is never a children's story: "children" saves as
    // Apprentice (Children's stories were removed).
    studyLevel:  studyLevel === 'children'
      ? 'foundations'
      : validLevels.includes(studyLevel)
        ? studyLevel
        : memberStudyLevel(userSettings),
    studyLength: ['Short', 'Standard', 'Deep'].includes(studyLength) ? studyLength : 'Short',
    studyType:   resolvedType,                // branches can never be 'explore' (coerced above)
    // Reading level actually used (high / college; lib/reading-level.js).
    // Stored only when it is one of those: any study made before reading
    // levels has no field and shows no label.
    ...(isReadingLevel(req.body.readingLevel) ? { readingLevel: req.body.readingLevel } : {}),
    parentId,                                 // id of the study this branched from; null if not a branch
    rootId,                                   // id of the tree root for this branch; null if not a branch
    sourcePrompt,                             // exact Further-Studies prompt text this branched from; null if not a prompt-branch
    // Study Map tags: the ones made when this study was generated (kept in the
    // member's session, matched by content — never taken from the client), or
    // tags worked out from the study itself, which the backfill later refines.
    map:         takeGeneratedMap(req.session, content) || deriveMap({ topic, content }),
    completedAt: null,                        // not completed until the member marks it complete
    shared:      isShared,                    // community-sharing flag (default false)
    sharedAt:    isShared ? now : null,       // stamp when first shared, for feed sort
    createdAt:   createdAt || now,
    savedAt:     now,
    ...(privateCopy ? { sharedCopy: { ...privateCopy.sharedCopy } } : {}),
  };

  studies.push(study);
  writeStudies(studies);

  const link = mayUseLinkedStudies(req) ? await linkSavedStudy(req, study, false) : {};

  res.json({ success: true, study, ...keptFlag(study), ...link });
});

// ─── PUT /api/library/:id ────────────────────────────────────────────────────
router.put('/api/library/:id', requireAuth, (req, res) => {
  const { topic, tags, rating, shared } = req.body;
  const studies = readStudies();
  const idx = studies.findIndex(
    s => s.id === req.params.id && s.userId === req.session.userId
  );
  if (idx === -1) return res.status(404).json({ success: false, error: 'Study not found.' });

  const refused = communityRefusal(studies[idx], shared);
  if (refused) return res.status(403).json({ success: false, error: refused });

  applyDetails(studies[idx], { topic, tags, rating, shared });
  writeStudies(studies);
  res.json({ success: true, study: studies[idx], ...keptFlag(studies[idx]) });
});

// ─── PUT /api/library/:id/completion ──────────────────────────────────────────
// "Mark complete" / "Undo". A study is not completed (no completedAt — every study
// saved before this existed) or Completed (completedAt = when it was marked).
// Only ever set by the member's own click: nothing marks a study complete on
// its own. Owner only — the lookup is by id AND the session's userId.
// Body: { completed: true | false }.
router.put('/api/library/:id/completion', requireAuth, (req, res) => {
  const completed = req.body && req.body.completed;
  if (typeof completed !== 'boolean') {
    return res.status(400).json({ success: false, error: 'Missing completion state.' });
  }
  const studies = readStudies();
  const idx = studies.findIndex(s => s.id === req.params.id && s.userId === req.session.userId);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Study not found.' });

  if (completed) {
    // Marking an already-completed study again keeps its original date.
    if (!studies[idx].completedAt) studies[idx].completedAt = new Date().toISOString();
  } else {
    studies[idx].completedAt = null;   // Undo: back to not completed, date cleared
  }
  writeStudies(studies);

  // Finished: the member's saved place in it is no longer needed. Undo does
  // not bring it back. Best effort — a damaged bookmark store changes nothing.
  if (completed) {
    deleteBookmarksForStudy(req.params.id, req.session.userId)
      .catch(err => console.error('Bookmark cascade (complete) failed:', err.message));
  }
  res.json({ success: true, completedAt: studies[idx].completedAt || null });
});

// ─── Archive ──────────────────────────────────────────────────────────────────
// Archived studies are put away: hidden from the Library's main list (shown
// under "Archived"), everything else untouched — completion, Community sharing,
// notes, bookmarks, Teacher sessions, tags, rating and lineage all stay as they
// are. Fields: archived (true / false) and archivedAt (ISO, null when not
// archived). A record without them is not archived. Owner only — matched by id
// AND the session's userId.
function setArchived(study, archived, now) {
  if (archived) {
    if (study.archived !== true) { study.archived = true; study.archivedAt = now; return true; }
    return false;   // already archived: keep its original date
  }
  if (study.archived === true || study.archivedAt) { study.archived = false; study.archivedAt = null; return true; }
  return false;
}

// ─── PUT /api/library/:id/archive ─────────────────────────────────────────────
// Body: { archived: true | false }.
router.put('/api/library/:id/archive', requireAuth, archiveLimiter, (req, res) => {
  const archived = req.body && req.body.archived;
  if (typeof archived !== 'boolean') {
    return res.status(400).json({ success: false, error: 'Missing archive state.' });
  }
  const studies = readStudies();
  const study = studies.find(s => s && s.id === req.params.id && s.userId === req.session.userId);
  if (!study) return res.status(404).json({ success: false, error: 'Study not found.' });
  if (setArchived(study, archived, new Date().toISOString())) {
    try { writeStudies(studies); }
    catch (err) {
      console.error('[library/archive]', err.message);
      return res.status(500).json({ success: false, error: 'Could not update this study. Nothing was changed.' });
    }
  }
  res.json({ success: true, archived: study.archived === true, archivedAt: study.archivedAt || null });
});

// ─── POST /api/library/archive ────────────────────────────────────────────────
// Bulk. Body: { ids: [...], archived: true | false }. At most ARCHIVE_BULK_MAX
// ids; each one is checked against the session's userId, and any that isn't the
// member's own (or doesn't exist) is skipped and reported. One write for the batch.
router.post('/api/library/archive', requireAuth, archiveLimiter, (req, res) => {
  const body = req.body || {};
  const archived = body.archived;
  if (typeof archived !== 'boolean') {
    return res.status(400).json({ success: false, error: 'Missing archive state.' });
  }
  if (!Array.isArray(body.ids) || !body.ids.length) {
    return res.status(400).json({ success: false, error: 'No studies were chosen.' });
  }
  if (body.ids.length > ARCHIVE_BULK_MAX) {
    return res.status(400).json({ success: false, error: `Choose at most ${ARCHIVE_BULK_MAX} studies at a time.` });
  }
  const ids = [...new Set(body.ids.filter(id => typeof id === 'string' && id))];
  const userId  = req.session.userId;
  const studies = readStudies();
  const now     = new Date().toISOString();
  const byId    = new Map();
  studies.forEach(s => { if (s && s.id && s.userId === userId) byId.set(s.id, s); });

  const updated = [], skipped = [];
  let changed = false;
  ids.forEach(id => {
    const s = byId.get(id);
    if (!s) { skipped.push(id); return; }
    if (setArchived(s, archived, now)) changed = true;
    updated.push({ id, archived: s.archived === true, archivedAt: s.archivedAt || null });
  });
  // Non-string or empty entries are skipped too.
  const badCount = body.ids.length - body.ids.filter(id => typeof id === 'string' && id).length;

  if (changed) {
    try { writeStudies(studies); }
    catch (err) {
      console.error('[library/archive bulk]', err.message);
      return res.status(500).json({ success: false, error: 'Could not update these studies. Nothing was changed.' });
    }
  }
  res.json({ success: true, updated, skipped, skippedCount: skipped.length + badCount });
});

// ─── POST /api/library/:id/opened ─────────────────────────────────────────────
// Notes when the member opens one of their own studies, so the Dashboard's
// "Currently studying" can put the most recently opened first. Best effort and
// throttled (at most one write per study per 30 minutes); never an error the
// member sees.
const OPENED_THROTTLE_MS = 30 * 60 * 1000;
router.post('/api/library/:id/opened', requireAuth, (req, res) => {
  try {
    const studies = readStudies();
    const s = studies.find(x => x.id === req.params.id && x.userId === req.session.userId);
    if (!s) return res.json({ success: false });
    const last = Date.parse(s.openedAt) || 0;
    if (Date.now() - last > OPENED_THROTTLE_MS) {
      s.openedAt = new Date().toISOString();
      writeStudies(studies);
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[library/opened]', err.message);
    res.json({ success: false });
  }
});

// ─── DELETE /api/library/:id ──────────────────────────────────────────────────
router.delete('/api/library/:id', requireAuth, async (req, res) => {
  const userId  = req.session.userId;
  const studyId = req.params.id;
  const mine    = s => s.id === studyId && s.userId === userId;
  if (!readStudies().some(mine)) return res.status(404).json({ success: false, error: 'Study not found.' });

  // A study kept in Start here is never deleted. Asked again after each wait below,
  // since it may have been tagged meanwhile.
  const refusedAsKept = () => {
    const study   = readStudies().find(mine);
    const refusal = study && startHere.deleteRefusal(study);
    if (refusal) res.status(refusal.status).json({ success: false, error: refusal.message });
    return !!refusal;
  };
  if (refusedAsKept()) return;

  // The owner's own Study Notes, kept lessons and Teacher sessions go with the study,
  // and go first, with every share of those Study Notes: if any of those stores
  // can't be read, nothing at all is deleted, rather than leaving orphans. Other
  // members' records for a shared study are theirs.
  try {
    notesStore.read(); keptStore.read(); sessionsStore.read(); sharesStore.read();
  } catch {
    return res.status(500).json({ success: false, error: 'The study could not be deleted right now. Nothing was changed.' });
  }
  try {
    await waitForAll(userId, studyId);
    if (refusedAsKept()) return;
    await deleteStudyNotes(userId, studyId);
    await deleteKeptLessons(userId, studyId);
    await deleteSessions(userId, studyId);
    await deleteSharesForStudy(userId, studyId);
  } catch (err) {
    console.error('Study delete, notes and sessions:', err.message);
    return res.status(500).json({ success: false, error: 'The study was not deleted: its Study Notes or Teacher sessions could not all be removed. Please try again.' });
  }

  if (refusedAsKept()) return;
  const studies = readStudies();
  const idx = studies.findIndex(mine);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Study not found.' });

  // Graceful orphaning: remove ONLY this one record. Do NOT walk the branch
  // tree, and do NOT touch, delete, or re-parent any study whose parentId/rootId
  // points at this id — children are left with their now-dangling lineage refs,
  // which a later UI phase surfaces as "parent study no longer available"
  // (mirroring the notepad studyExists pattern). No other record is modified.
  studies.splice(idx, 1);
  writeStudies(studies);

  // Cascade: delete this study's notepad + all its notes so nothing is orphaned.
  // Queued with other notepad writes; if the notepad store is damaged it removes
  // nothing (the notes are left orphaned rather than the store overwritten).
  notepadRoutes.deleteNotepadsForStudy(req.params.id, req.session.userId)
    .catch(err => console.error('Notepad cascade delete failed:', err.message));
  // …and every member's bookmark in it (a shared study may have readers' marks).
  deleteBookmarksForStudy(req.params.id, null)
    .catch(err => console.error('Bookmark cascade delete failed:', err.message));
  // …and the owner's highlights, bold and underline in it.
  deleteMarksForStudy(req.params.id)
    .catch(err => console.error('Marks cascade delete failed:', err.message));
  // …and its place in a Linked Studies group.
  linkedStudies.removeStudy(req.session.userId, req.params.id)
    .catch(err => console.error('Linked Studies cascade delete failed:', err.message));

  res.json({ success: true });
});

// ─── POST /api/library/ask ────────────────────────────────────────────────────
router.post('/api/library/ask', requireAuth, async (req, res) => {
  const { question, highlightedText, studyTopic, history } = req.body;
  // The highlight panel's Explore conversation (public/js/library.js ucpRunAsk,
  // grounded) asks for map-aware answers. Every other caller — the Ask AI panel,
  // Study Chat — leaves it off and gets exactly what it always got.
  const geoMaps = req.body.geo === true;
  // "Explain this word" (the Original tab): the client names a word by position
  // only; the verified data block is rebuilt from orig/ (lib/original.js) and
  // goes in the system prompt, hidden from the visible thread. The ORIGINAL
  // LANGUAGE RULE is added only when that block is present.
  const origBlock = req.body.original ? original.explainBlock(req.body.original) : null;
  const hasHistory = history && Array.isArray(history) && history.length > 0;
  if (!hasHistory && (!question || !String(question).trim())) {
    return res.status(400).json({ success: false, error: 'Question is required.' });
  }

  const { IRON_INK_CORE_PROMPT, PANEL_READING_LEVEL } = req.app.locals.prompts;
  // The signed-in member's reading level from Settings (never from the page),
  // whoever's study is open. Its block goes LAST.
  const readingLevel = memberReadingLevel(sessionSettings(req));
  const systemPrompt = ours(IRON_INK_CORE_PROMPT +
    '\n\nYou are answering inline questions from a student reading a saved study guide. ' +
    'Be concise and precise — 2–4 sentences for quick questions, more thorough for follow-ups in a chat. ' +
    'Stay within the confessionally Reformed framework at all times.' +
    (geoMaps ? '\n\n' + geo.GEO_RULE : '') +
    (origBlock ? '\n\n' + original.ORIGINAL_RULE + '\n\n' + origBlock.text : '') +
    '\n\n' + READER_RULE +
    '\n\n' + PANEL_READING_LEVEL[readingLevel]);

  // What the panel was opened on: the highlighted text and, where the page knows
  // it, the verses it belongs to (checked in lib/ai-text.js).
  const about = { selection: req.body.selection, ref: req.body.ref, scripture: req.body.scripture === true };

  let messages;
  if (hasHistory) {
    messages = conversation(history, about);
  } else {
    let content = typed(String(question).trim());
    if (highlightedText) {
      content = `I am reading a study on "${studyTopic || 'theology'}" and have selected this passage:\n\n"${passage(String(highlightedText).trim(), about)}"\n\n${content}`;
    }
    messages = [{ role: 'user', content }];
  }

  // The answer can take a while (and longer with a continuation): keep the
  // connection alive. Nothing but spaces is sent until the whole answer is
  // ready (lib/keep-alive.js).
  const keepAlive = startKeepAlive(res);
  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    // Unstreamed. If the answer reaches the ceiling it is continued (up to two
    // times) and joined; otherwise it fails with no text (lib/study-complete.js).
    const done = await generateCompleteStudy({
      messages,
      continueInstruction: ANSWER_CONTINUE_INSTRUCTION,
      call: (msgs) => client.messages.create(aiRequest({
        model:         'claude-opus-5-5',
        max_tokens:    PANEL_ANSWER_MAX_TOKENS,
        output_config: { effort: 'low' },
        system:        systemPrompt,
        messages:      msgs,
      })),
      // No member data and no question text in the log.
      onLimit: ({ continuations, restarts, outputTokens }) => {
        console.warn(`[panel-ask] answer reached max_tokens — reading="${readingLevel}" output_tokens=${outputTokens} max_tokens=${PANEL_ANSWER_MAX_TOKENS} continuations_so_far=${continuations} restarts_so_far=${restarts}`);
      },
    });
    if (done.continuations || done.restarts) {
      console.warn(`[panel-ask] answer finished after continuations=${done.continuations} restarts=${done.restarts} — reading="${readingLevel}" output_tokens=${done.outputTokens.join('+')}`);
    }
    // Every text block of every part, joined.
    const text = done.text;
    // Monitoring only (the reply is never altered): log Hebrew/Greek the AI wrote
    // that is not in the verified data block, so it can be watched in pm2.
    if (origBlock) {
      const stray = original.unverifiedRuns(text, origBlock);
      if (stray.length) {
        console.warn('[original] Explore reply for ' + origBlock.ref + ' (' + origBlock.word + ') has Hebrew/Greek not in the data block: ' +
          stray.slice(0, 8).join(' ') + (stray.length > 8 ? ' (+' + (stray.length - 8) + ' more)' : ''));
      }
    }
    // Only now, after joining: map-aware answers resolve {{place:...}} /
    // {{road:...}} markers against the gazetteer (plain names in the text, a map
    // payload alongside), then Scripture: the verified verse text (NASB primary,
    // ASV fallback) for each {{verse:...}} marker, with the Lockman notice when
    // NASB text appears.
    const geoOut = geoMaps ? geo.processGeoMarkers(text) : { text };
    const out = { success: true, answer: injectWithAttribution(geoOut.text) };
    // The map says so when the highlighted words name a place it doesn't show.
    const map = geoMaps && mapFor(req, geoOut.map, { words: about.selection, ref: about.ref, marked: geoOut.marked });
    if (map) out.map = map;
    keepAlive.send(out);
  } catch (err) {
    if (err instanceof IncompleteStudyError) {
      const i = err.info || {};
      console.warn(`[panel-ask] INCOMPLETE — not delivered: reason="${err.reason}" reading="${readingLevel}" continuations=${i.continuations} restarts=${i.restarts} output_tokens=${(i.outputTokens || []).join('+')}`);
      return keepAlive.send({ success: false, error: ANSWER_UNFINISHED_MESSAGE });
    }
    if (err && err.memberMessage) {
      console.warn('[panel-ask] not sent: ' + err.message);
      return keepAlive.send({ success: false, error: err.memberMessage });
    }
    if (err && err.isRefusal) {
      console.error('Inline ask: no text returned — stop_reason: refusal');
      return keepAlive.send({ success: false, error: 'Failed to get answer. Please try again.' });
    }
    // The AI service failed, possibly partway: no text, the same message.
    console.error('Inline ask error:', err && err.message);
    keepAlive.send({ success: false, error: ANSWER_UNFINISHED_MESSAGE });
  }
});

// ─── POST /api/library/verse ─────────────────────────────────────────────────
router.post('/api/library/verse', requireAuth, async (req, res) => {
  const { reference } = req.body;
  if (!reference || !String(reference).trim()) {
    return res.status(400).json({ success: false, error: 'Reference is required.' });
  }

  const ref = String(reference).trim();

  // Local, offline lookup: NASB (primary, from the on-demand cache) with a silent
  // ASV fallback — the same resolver the injection pipeline uses. No external Bible
  // API. When the resolved text is NASB, append the Lockman notice; an ASV fallback
  // gets the public-domain ASV note. Unresolvable → a gracious not-found.
  const r = resolve(ref);
  if (r) {
    const notice = r.source === 'NASB 1995'
      ? NASB_ATTRIBUTION
      : 'American Standard Version (1901, public domain)';
    const verse = '“' + r.text + '” — ' + ref + '\n\n' + notice;
    return res.json({ success: true, verse, source: r.source });
  }
  return res.json({ success: false, error: 'Verse not found. Check the reference format (e.g. John 3:16).' });
});

module.exports = router;
