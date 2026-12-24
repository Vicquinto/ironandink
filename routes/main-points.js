'use strict';

// Main points of the member's own saved study (lib/main-points.js).

const express = require('express');
const { requireAuth, getIsAdmin } = require('./layout');
const { aiLimiter } = require('../middleware/rateLimit');
const { startKeepAlive } = require('../lib/keep-alive');
const { getOrWrite, forPage, ownStudy } = require('../lib/main-points');

const router = express.Router();

// WHO MAY USE MAIN POINTS. The one place it is decided: the address below asks it,
// and so does the Library page (routes/library.js), which leaves the panel and its
// script out for everyone else. Trial: admins only.
function mayUse(req) { return getIsAdmin(req); }

const FAILED = "The main points couldn't be written. Try again.";

// ─── POST /api/main-points/:studyId ───────────────────────────────────────────
// Sent only by a click: opening the panel, "Try again" or "Write again"
// ({ again: true, was }). Saved points come back at once, with no AI call.
router.post('/api/main-points/:studyId', requireAuth, aiLimiter, async (req, res) => {
  if (!mayUse(req)) return res.status(403).json({ success: false, error: 'Not available.' });
  const userId  = req.session.userId;
  const studyId = req.params.studyId;
  let study;
  try { study = ownStudy(userId, studyId); }
  catch { return res.status(503).json({ success: false, error: FAILED }); }
  if (!study) return res.status(404).json({ success: false, error: 'Study not found.' });

  const body = req.body || {};
  const work = getOrWrite({
    prompts:  req.app.locals.prompts,
    userId, studyId,
    fullName: req.session.user && req.session.user.fullName,
    again:    body.again === true,
    was:      typeof body.was === 'string' ? body.was : null,
  });
  // Writing can take a while: spaces keep the connection open (lib/keep-alive.js).
  // It goes on, and is saved, even if the page is closed.
  const answer = startKeepAlive(res);
  const r = await work;
  answer.send(r.record ? { success: true, ...forPage(r.record, study) }
    : { success: false, error: r.reason === 'missing' ? 'Study not found.' : FAILED });
});

module.exports = router;
module.exports.mayUse = mayUse;
