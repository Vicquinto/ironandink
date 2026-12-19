// Reading level — how a study or an explanation is WORDED, separate from the
// study level (how much theology the reader already knows). The member sets it
// on the Settings page; lib/member-levels.js reads it (memberReadingLevel).
//
//   high | college — the level used, and what is saved on a study. Iron & Ink
//   is for adults: the reading level is for adults who don't want
//   college-level writing. (A "middle" saved before December 19, 2026 is read
//   as high; see lib/member-levels.js.)
//
// Studies append IRON_INK_READING_LEVEL[level] (server.js) last in their system
// prompt; highlight-panel answers append PANEL_READING_LEVEL[level].

const READING_LEVELS  = ['high', 'college'];

function isReadingLevel(v) {
  return READING_LEVELS.includes(v);
}

module.exports = { READING_LEVELS, isReadingLevel };
