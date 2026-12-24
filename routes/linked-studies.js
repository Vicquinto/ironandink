const express   = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('./layout');
const { NAME_MAX, cleanName, ownStudyIds, groupsFor, setLink, checkPlan, savePlan, previewPlan, plannedName } = require('../lib/linked-studies');

// Linked Studies (lib/linked-studies.js): read and changed from the Library's Edit
// Study panel, shown on the Study Map, and filled by Plan a Study's plans. userId is always the session's, and only the
// member's own groups and studies can be read or changed.

const router = express.Router();

// Who has Linked Studies: every signed-in member, as with the Library. The one place
// this is decided; the Library, the Study Map, Plan a Study and the routes below all
// ask here. What each may reach is their own only (userId, lib/linked-studies.js).
function mayUseLinkedStudies(req) { return !!(req.session && req.session.userId); }

function gate(req, res, next) {
  if (!mayUseLinkedStudies(req)) return res.status(404).json({ success: false, error: 'Not found.' });
  next();
}

// Under the global /api/ limiter, as marks and bookmarks have.
const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      50,
  message:  { success: false, error: 'Too many requests. Please wait a moment and try again.' },
  standardHeaders: true,
  legacyHeaders:   false,
});

function sendGroups(res, userId, more) {
  res.json({ success: true, groups: groupsFor(userId, ownStudyIds(userId)), ...more });
}
function unavailable(res, err) {
  console.error('[linked-studies]', err.message);
  return res.status(503).json({ success: false, error: 'Linked Studies isn’t available right now.' });
}

// ─── GET /api/linked-studies ──────────────────────────────────────────────────
// ?topic=<what a study was generated from> also answers with `planned`: the name its
// plan would link it as, or '' (the Study page's Save to Library form).
router.get('/api/linked-studies', requireAuth, gate, (req, res) => {
  const { topic } = req.query;
  try { sendGroups(res, req.session.userId, typeof topic === 'string' ? { planned: plannedName(req.session.userId, topic) } : {}); }
  catch (err) { unavailable(res, err); }
});

// ─── PUT /api/linked-studies/study/:studyId ───────────────────────────────────
// Body: { name, order?, rename? } (setLink). Answers with the groups as they now are.
router.put('/api/linked-studies/study/:studyId', requireAuth, gate, writeLimiter, async (req, res) => {
  const { name, order, rename } = req.body || {};
  if (typeof name !== 'string') return res.status(400).json({ success: false, error: 'Missing group name.' });
  if (cleanName(name).length > NAME_MAX) {
    return res.status(400).json({ success: false, error: `Please keep the group’s name to ${NAME_MAX} characters.` });
  }
  if (order !== undefined && order !== null && !(Number.isInteger(order) && order >= 1)) {
    return res.status(400).json({ success: false, error: 'Order must be a whole number, such as 1 or 2.' });
  }
  try {
    const r = await setLink(req.session.userId, req.params.studyId, { name, order, rename: rename === true });
    if (r.error) return res.status(r.status).json({ success: false, error: r.error });
    sendGroups(res, req.session.userId);
  } catch (err) { unavailable(res, err); }
});

// ─── POST /api/linked-studies/plan ────────────────────────────────────────────
// Body: { conversationId, titles: [2 to 4], name, preview? }. Saves a plan from Plan
// a Study when the member builds from it, or brings up to date the one saved from
// the same conversation. preview: true saves nothing. Either way answers with
// { name }: what the plan's studies will be linked as.
router.post('/api/linked-studies/plan', requireAuth, gate, writeLimiter, async (req, res) => {
  const plan = checkPlan(req.body);
  if (!plan) return res.status(400).json({ success: false, error: 'This plan can’t be linked.' });
  try {
    const name = req.body.preview === true
      ? previewPlan(req.session.userId, plan)
      : (await savePlan(req.session.userId, plan)).name;
    res.json({ success: true, name });
  } catch (err) { unavailable(res, err); }
});

module.exports = { router, mayUseLinkedStudies };
