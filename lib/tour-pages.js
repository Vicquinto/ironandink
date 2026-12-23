'use strict';
// Guided tours: which pages have one, and whether a member's starts by itself.
// This is the one list of tour pages. The steps are in public/js/tours.js, the
// code that shows them is public/js/tour-runner.js, and scripts/check-tours.js
// (run before every commit) checks that they all agree.
//
// A member's record keeps users.json toursSeen[page]: true once the tour has
// been shown. Older records may also hold pages whose tours were retired
// (selah, writing, study-map); nothing reads those any more.

const fs   = require('fs');
const path = require('path');

const STUDIES_PATH = path.join(__dirname, '../data/studies.json');

const TOUR_PAGES = ['dashboard', 'study', 'library', 'scripture', 'teacher', 'dialogue', 'rooms'];

// toursSeen for a new account, and after an admin's "Reset my tours". The
// explicit false on the Dashboard is what tells either from an older account.
function unseenTours() {
  return Object.fromEntries(TOUR_PAGES.map(p => [p, false]));
}

// Throws when the studies can't be read.
function hasSavedStudies(userId) {
  const studies = JSON.parse(fs.readFileSync(STUDIES_PATH, 'utf8'));
  if (!Array.isArray(studies)) throw new Error('studies.json is not a list');
  return studies.some(s => s && s.userId === userId);
}

// Does this page's tour start by itself for this member?
//   Dashboard — once, for a new account or a member with no saved studies. Never
//               when the studies can't be read.
//   The rest  — once, the first time the member opens the page.
function startsByItself(user, page) {
  if (!user || !TOUR_PAGES.includes(page)) return false;
  const seen = (user.toursSeen || {})[page];
  if (seen === true) return false;
  if (page !== 'dashboard') return true;
  try {
    const hasStudies = hasSavedStudies(user.id);
    return seen === false || !hasStudies;
  } catch { return false; }
}

module.exports = { TOUR_PAGES, unseenTours, startsByItself };
