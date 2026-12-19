// Reading level — how a study is WORDED, separate from the study level (how
// much theology the reader already knows). The member picks a choice on the
// Study page; the server works out the level actually used and appends that
// block (IRON_INK_READING_LEVEL in server.js) last in the study system prompt.
//
//   choice (saved on the member, sent with each generate):
//     match | middle | high | college — anything missing or unknown is match.
//   level (used for the study, saved on the study record):
//     middle | high | college, or null for a Children's story (no block).

const READING_CHOICES = ['match', 'middle', 'high', 'college'];
const READING_LEVELS  = ['middle', 'high', 'college'];

// "Match my study level": Apprentice → middle, Journeyman → high, Scholar → college.
const MATCH_BY_STUDY_LEVEL = { foundations: 'middle', journeyman: 'high', scholar: 'college' };

// Explore has no study level, so "match" there means high school.
const EXPLORE_MATCH = 'high';

function normalizeReadingChoice(v) {
  return READING_CHOICES.includes(v) ? v : 'match';
}

function isReadingLevel(v) {
  return READING_LEVELS.includes(v);
}

// studyLevel and studyType are the RESOLVED values the route already uses for
// the prompt (so a missing level has already become the member's default or
// journeyman, and Children's on Opposing Views has already become foundations).
function resolveReadingLevel({ choice, studyLevel, studyType }) {
  if (studyLevel === 'children') return null;      // Children's: no reading level
  const c = normalizeReadingChoice(choice);
  if (c !== 'match') return c;                     // an explicit choice always wins
  if (studyType === 'explore') return EXPLORE_MATCH;
  return MATCH_BY_STUDY_LEVEL[studyLevel] || MATCH_BY_STUDY_LEVEL.journeyman;
}

module.exports = {
  READING_CHOICES, READING_LEVELS, MATCH_BY_STUDY_LEVEL, EXPLORE_MATCH,
  normalizeReadingChoice, isReadingLevel, resolveReadingLevel,
};
