const express = require('express');
const { requireAuth, renderLayout, getIsAdmin } = require('./layout');
const { escapeHtml, inlineJson } = require('../lib/html');
const { studyLengthText } = require('../public/js/study-badges');
const startHere = require('../lib/start-here');

// ─── Start here ───────────────────────────────────────────────────────────────
// Member pages (read only) and the Admin > Start here actions. The rules live in
// lib/start-here.js. Nothing here calls the AI or API.Bible.

const router = express.Router();

const UNAVAILABLE = 'These studies aren’t available right now.';

// ── Dashboard card ────────────────────────────────────────────────────────────
// Only while a set is published. A damaged file leaves the card off (it is
// logged, and shown in Admin); the rest of the Dashboard is unaffected.
function renderDashboardCard() {
  try { if (!startHere.isPublished()) return ''; } catch { return ''; }
  return `
    <a class="start-here-card" href="/start-here">
      <span class="start-here-card-title">Start here</span>
      <span class="start-here-card-text">Five studies on the doctrines of grace, ready to read or listen to.</span>
    </a>`;
}

function sendUnavailable(req, res, status) {
  res.status(status).send(renderLayout({
    req, activeSection: 'start-here', title: 'Start here',
    content: `
    <div class="page-header">
      <h2 class="page-title">Start here</h2>
      <p class="page-subtitle">${UNAVAILABLE}</p>
    </div>`,
  }));
}

function sendStudy(req, res, { label, content, backHref, backLabel }) {
  res.send(renderLayout({
    req, activeSection: 'start-here', title: label,
    content: `
    <div class="shared-study">
      <div class="page-header">
        <h2 class="page-title">${escapeHtml(label)}</h2>
        <span class="study-length shared-study-length">${escapeHtml(studyLengthText(content))}</span>
        <a class="sn-link" href="${escapeHtml(backHref)}">${escapeHtml(backLabel)}</a>
      </div>
      <div id="startHereTools" class="teacher-entry-top"></div>
      <div class="guide-font-toolbar">
        <button type="button" class="guide-font-btn guide-font-btn-sm" id="startHereFontDec" aria-label="Smaller text">A&#8722;</button>
        <button type="button" class="guide-font-btn guide-font-btn-md" id="startHereFontReset" aria-label="Reset text size">A</button>
        <button type="button" class="guide-font-btn guide-font-btn-lg" id="startHereFontInc" aria-label="Larger text">A+</button>
      </div>
      <div class="guide-body" id="startHereBody"></div>
    </div>`,
    scripts: `<script src="/js/render-markdown.js?v=2"></script>
<script src="/js/read-aloud.js?v=2"></script>
<script src="/js/study-listen.js?v=3"></script>
<script src="/js/text-size.js?v=1"></script>
<script>window.START_HERE_BOOT = ${inlineJson({ content })};</script>
<script src="/js/start-here.js?v=1"></script>`,
  }));
}

// Pages hold Bible text filled in for this visit only, so no browser or proxy keeps a copy.
function noStore(req, res, next) { res.set('Cache-Control', 'no-store'); next(); }

// ─── GET /start-here ──────────────────────────────────────────────────────────
router.get('/start-here', requireAuth, noStore, (req, res) => {
  let studies;
  try { studies = startHere.publishedStudies(); } catch { return sendUnavailable(req, res, 500); }
  if (!studies) return sendUnavailable(req, res, 404);
  res.send(renderLayout({
    req, activeSection: 'start-here', title: 'Start here',
    content: `
    <div class="page-header">
      <h2 class="page-title">Start here</h2>
      <p class="page-subtitle">The doctrines of grace, in five studies. Read them, or press Listen to hear them read aloud.</p>
    </div>
    <div class="start-here-list">
      ${studies.map(s => `<a class="start-here-item" href="/start-here/${escapeHtml(s.key)}">
        <span class="start-here-item-title">${escapeHtml(s.label)}</span>
        <span class="study-length">${escapeHtml(studyLengthText(s.content))}</span>
      </a>`).join('\n      ')}
    </div>
    <p class="start-here-phone-note">Want to make your own? It works best on a computer.</p>`,
  }));
});

// ─── GET /start-here/:key ─────────────────────────────────────────────────────
router.get('/start-here/:key', requireAuth, noStore, (req, res) => {
  let study;
  try { study = startHere.publishedStudy(req.params.key); } catch { return sendUnavailable(req, res, 500); }
  if (!study) return sendUnavailable(req, res, 404);
  sendStudy(req, res, { label: study.label, content: study.content, backHref: '/start-here', backLabel: 'Back to Start here' });
});

// ═══ Admin > Start here ═══════════════════════════════════════════════════════
// Admins only, and past the first step only the account in charge: every rule is
// checked in lib/start-here.js with the session's own user id.
function requireAdminApi(req, res, next) {
  if (getIsAdmin(req)) return next();
  res.status(403).json({ success: false, error: 'Admins only.' });
}
function requireAdminPage(req, res, next) {
  if (getIsAdmin(req)) return next();
  res.redirect('/dashboard');
}

const DAMAGED = 'The Start here file (data/start_here.json) is damaged and cannot be read. ' +
  'It has not been changed, and nothing can be changed here until it is repaired or restored from a backup. ' +
  'Members do not see Start here in the meantime.';

function sendError(res, err) {
  if (err instanceof startHere.Refused) return res.status(err.status).json(Object.assign({ success: false, error: err.message }, err.extra));
  if (err instanceof startHere.StoreUnreadableError) return res.status(500).json({ success: false, damaged: true, error: DAMAGED });
  console.error('[start-here]', err.message);
  res.status(500).json({ success: false, error: 'Something went wrong. Nothing was changed.' });
}

router.get('/api/admin/start-here', requireAuth, requireAdminApi, noStore, (req, res) => {
  try { res.json({ success: true, state: startHere.adminState(req.session.userId) }); }
  catch (err) { sendError(res, err); }
});

// Every change answers with the fresh state, so the tab always shows what is stored.
function action(confirmed, run) {
  return async (req, res) => {
    const body = req.body || {};
    if (confirmed && body.confirm !== true) return res.status(400).json({ success: false, error: 'This needs to be confirmed first.' });
    try {
      await run(req.session.userId, body);
      res.json({ success: true, state: startHere.adminState(req.session.userId) });
    } catch (err) { sendError(res, err); }
  };
}
const admin = [requireAuth, requireAdminApi];
router.post('/api/admin/start-here/claim',     admin, action(true,  id => startHere.claim(id)));
router.post('/api/admin/start-here/release',   admin, action(true,  id => startHere.release(id)));
router.post('/api/admin/start-here/assign',    admin, action(false, (id, b) => startHere.assign(id, b.studyId, b.doctrine)));
router.post('/api/admin/start-here/return',    admin, action(true,  (id, b) => startHere.returnToLibrary(id, b.studyId)));
router.post('/api/admin/start-here/reword',    admin, action(false, (id, b) => startHere.reword(id, b.studyId, b.passageId, b.text)));
router.post('/api/admin/start-here/undo-wording', admin, action(false, (id, b) => startHere.undoRewording(id, b.studyId, b.rewordingId)));
router.post('/api/admin/start-here/publish',   admin, action(true,  (id, b) => startHere.publish(id, b.revision)));
router.post('/api/admin/start-here/take-down', admin, action(true,  id => startHere.takeDown(id)));

// The study exactly as members will see it, from its converted copy.
router.get('/admin/start-here/read/:studyId', requireAuth, requireAdminPage, noStore, (req, res) => {
  try {
    const p = startHere.preview(req.session.userId, req.params.studyId);
    sendStudy(req, res, { label: p.label, content: p.content, backHref: '/admin', backLabel: 'Back to Admin' });
  } catch (err) {
    const refused = err instanceof startHere.Refused;
    if (!refused && !(err instanceof startHere.StoreUnreadableError)) console.error('[start-here]', err.message);
    res.status(refused ? err.status : 500).send(renderLayout({
      req, activeSection: 'admin', title: 'Start here',
      content: `
    <div class="page-header">
      <h2 class="page-title">Start here</h2>
      <p class="page-subtitle">${escapeHtml(refused ? err.message : err instanceof startHere.StoreUnreadableError ? DAMAGED : 'Something went wrong.')}</p>
    </div>`,
    }));
  }
});

module.exports = router;
module.exports.renderDashboardCard = renderDashboardCard;
