const express   = require('express');
const fs        = require('fs');
const path      = require('path');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('./layout');
const { createJsonStore } = require('../lib/jsonStore');
const { MAX_MARKS, checkRequest, applyRequest } = require('../lib/study-marks');

// Study marks — a member's own highlights, bold and underline in a saved study.
//
// Store: data/study_marks.json, an array of
//   { userId, studyId, marks: [{ block, start, end, type, print }], updatedAt }
// Positions and fingerprints only: no study wording and no verse wording
// (lib/study-marks.js). The study itself is never changed.
//
// userId is always the session's, and only the study's owner can read or change
// marks in it. Same fail-closed, atomic, one-write-at-a-time store as the notes
// and bookmarks (lib/jsonStore.js): a damaged file is never overwritten.

const router       = express.Router();
const MARKS_PATH   = path.join(__dirname, '../data/study_marks.json');
const STUDIES_PATH = path.join(__dirname, '../data/studies.json');

const marksStore = createJsonStore(MARKS_PATH, 'study marks', {
  valid: d => Array.isArray(d) && d.every(r => r && typeof r === 'object' && Array.isArray(r.marks)),
});

// Under the global /api/ limiter, as bookmarks have.
const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      50,
  message:  { success: false, error: 'Too many requests. Please wait a moment and try again.' },
  standardHeaders: true,
  legacyHeaders:   false,
});

function storeUnavailable(res) {
  return res.status(503).json({ success: false, unavailable: true, error: 'Marks are not available right now.' });
}

// The member's OWN study, or null. A study shared with them is not theirs to mark.
function ownStudy(studyId, userId) {
  try {
    const studies = JSON.parse(fs.readFileSync(STUDIES_PATH, 'utf8'));
    return studies.find(s => s && s.id === studyId && s.userId === userId) || null;
  } catch { return null; }
}

const isRecord = (r, userId, studyId) => r.userId === userId && r.studyId === studyId;

// ─── GET /api/study-marks/:studyId ────────────────────────────────────────────
router.get('/api/study-marks/:studyId', requireAuth, (req, res) => {
  const userId  = req.session.userId;
  const studyId = req.params.studyId;
  if (!ownStudy(studyId, userId)) return res.status(404).json({ success: false, error: 'Study not found.' });
  let rec;
  try { rec = marksStore.read().find(r => isRecord(r, userId, studyId)); }
  catch { return storeUnavailable(res); }
  res.json({ success: true, marks: rec ? rec.marks : [] });
});

// ─── POST /api/study-marks/:studyId ───────────────────────────────────────────
// One change: { action, type, ranges } (lib/study-marks.js checkRequest). Only
// the change is sent, never the whole set, so a phone and a computer can't wipe
// out each other's marks. Answers with the study's marks as they now stand.
router.post('/api/study-marks/:studyId', requireAuth, writeLimiter, async (req, res) => {
  const userId  = req.session.userId;
  const studyId = req.params.studyId;
  const study   = ownStudy(studyId, userId);
  if (!study) return res.status(404).json({ success: false, error: 'Study not found.' });
  const change = checkRequest(req.body, study.content);
  if (change.error) return res.status(400).json({ success: false, error: change.error });

  let result;
  try {
    result = await marksStore.update(records => {
      const i     = records.findIndex(r => isRecord(r, userId, studyId));
      const was   = i === -1 ? [] : records[i].marks;
      const marks = applyRequest(was, change);
      if (marks.length > MAX_MARKS && marks.length > was.length) return { full: true };
      if (JSON.stringify(marks) === JSON.stringify(was)) return { marks };
      if (!marks.length) records.splice(i, 1);
      else {
        const rec = { userId, studyId, marks, updatedAt: new Date().toISOString() };
        if (i === -1) records.push(rec); else records[i] = rec;
      }
      return { changed: true, marks };
    });
  } catch { return storeUnavailable(res); }
  if (result.full) {
    return res.status(409).json({ success: false, full: true,
      error: 'This study has as many marks as it can hold. Erase some to add more.' });
  }
  res.json({ success: true, marks: result.marks });
});

// Cascade helper: the study was deleted, so its marks go too. Rejects (removing
// nothing) if the store can't be read.
function deleteMarksForStudy(studyId) {
  return marksStore.update(records => {
    const before = records.length;
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].studyId === studyId) records.splice(i, 1);
    }
    return { changed: records.length !== before };
  });
}

module.exports = router;
module.exports.deleteMarksForStudy = deleteMarksForStudy;
