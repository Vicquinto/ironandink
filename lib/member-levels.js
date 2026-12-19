'use strict';
// A member's two levels, read ONE way everywhere. Both are set only on the
// Settings page.
//
//   Study level   — how much the member already knows (Apprentice / Journeyman
//                   / Scholar). Studies, the "Written for you" line, Settings,
//                   Plan a Study, Dialogue, Writing and Teacher all read it
//                   through memberStudyLevel(), so they can never disagree.
//   Reading level — how studies and explanations are worded for the member
//                   (Middle school / High school / College). Studies and every
//                   AI answer in the highlight panel read it through
//                   memberReadingLevel().
//
// Old saved values are read, never rewritten in users.json:
//   study level   "children" (Children's stories were retired) → foundations;
//                 missing or unknown → journeyman (the default it always had).
//   reading level "match" (retired "Match my study level"), missing or unknown
//                 → high.

const { READING_LEVELS } = require('./reading-level');

const MEMBER_STUDY_LEVELS  = ['foundations', 'journeyman', 'scholar'];
const DEFAULT_STUDY_LEVEL  = 'journeyman';
const DEFAULT_READING_LEVEL = 'high';

const STUDY_LEVEL_LABELS   = { foundations: 'Apprentice', journeyman: 'Journeyman', scholar: 'Scholar' };
const READING_LEVEL_LABELS = { middle: 'Middle school', high: 'High school', college: 'College' };

function memberStudyLevel(settings) {
  const v = settings && settings.studyLevel;
  if (v === 'children') return 'foundations';
  return MEMBER_STUDY_LEVELS.includes(v) ? v : DEFAULT_STUDY_LEVEL;
}

function memberReadingLevel(settings) {
  const v = settings && settings.readingLevel;
  return READING_LEVELS.includes(v) ? v : DEFAULT_READING_LEVEL;
}

// The signed-in member's settings, as the session holds them (the Settings
// save keeps the session copy current).
function sessionSettings(req) {
  return (req && req.session && req.session.user && req.session.user.settings) || null;
}

module.exports = {
  MEMBER_STUDY_LEVELS, DEFAULT_STUDY_LEVEL, DEFAULT_READING_LEVEL,
  STUDY_LEVEL_LABELS, READING_LEVEL_LABELS,
  memberStudyLevel, memberReadingLevel, sessionSettings,
};
