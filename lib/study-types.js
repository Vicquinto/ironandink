'use strict';

// ── Study types & depth levels — the one list ────────────────────────────────
// Every place that names the study types or levels reads them from here:
//   - GET /study renders the type cards and the Study Level <select> from it
//     (OFFERED_TYPES — see retired below)
//   - POST /api/study/suggest-type classifies against OFFERED_TYPES
//   - the Study Planner (routes/planner.js) recommends from OFFERED_TYPES and
//     validates every "Build this study" result against them
//   - Study Ideas (routes/study-ideas.js) offers OFFERED_TYPES
//   - saving a study (routes/library.js) accepts every key in TYPE_KEYS,
//     retired ones included
// To add or rename a type or level, change it HERE. The generate route
// (routes/study.js) maps each type key to its prompt and each level key to its
// writing register — a new key also needs its entry there.
//
// label / desc are exactly what members read on the cards and in the select.
// noLevel: the type has no depth dial (the level field is hidden for it).
// storyMode: the level overrides the study type entirely (told as a story).
// waitNote: the loading-screen wait line for this type (DEFAULT_WAIT_NOTE below
//   when not set).
// hint: one short line shown under the topic row on the Study page while the
//   type is selected (nothing is shown when not set).
// retired: retired types stay valid for existing studies but are never offered
//   for new ones. They stay in STUDY_TYPES / TYPE_KEYS (saved studies keep their
//   type, badge and prompt entry), are left out of OFFERED_TYPES, and a new
//   generation or Study Idea asking for one gets RETIRED_FALLBACK instead
//   (offeredTypeKey below). 'open' was retired on November 22, 2026.
// noStoryMode: the type refuses a storyMode level (Children's). The Study page
//   disables that level while the type is selected, and the generate route
//   coerces it to Apprentice (foundations) — never the children's story prompt.

const STUDY_TYPES = [
  { key: 'doctrinal',  label: 'Doctrinal',         desc: 'Reformed doctrine, confessions & historical voices' },
  { key: 'explore',    label: 'Explore',           desc: 'Big subject? Get oriented, then branch into further studies.', noLevel: true },
  { key: 'historical', label: 'Historical',        desc: 'Bible or church history — timeline, places, what happened',
    hint: "What fits here: an event, journey, period, or movement from the Bible (the Exodus, Paul's journeys) or from church history (the Council of Nicaea, the Reformation, the Synod of Dort)." },
  { key: 'scripture',  label: 'Scripture & Verse', desc: 'Study a specific passage, verse by verse' },
  { key: 'people',     label: 'Subject',           desc: 'A person, place, or thing in Scripture or church history (Calvin, Augustine, Spurgeon, Tyndale)',
    hint: 'What fits here: a person, place, or thing from the Bible (David, Jerusalem, the Ark) or from church history (John Calvin, Augustine, Charles Spurgeon, William Tyndale, Geneva). For what one person taught on a single doctrine, use Doctrinal.' },
  { key: 'pathway',    label: 'Pathway',           desc: 'A full study that follows the subject where it leads — and opens further paths.' },
  { key: 'open',       label: 'Open',              desc: 'Not sure which to pick? Start here — fits the study to the subject.', retired: true },
  { key: 'book',       label: 'Book',              desc: 'A whole book of the Bible — who wrote it, when, why, and its place in Scripture.' },
  { key: 'opposing',   label: 'Opposing Views',    desc: 'A view you disagree with, in its own words. Then a biblical response. For differences among Reformed believers, use Doctrinal.', noStoryMode: true,
    waitNote: 'Opposing Views studies have two full parts and usually take 3 to 5 minutes.',
    hint: "What fits here: a view you don't hold, such as another religion, a Christian tradition you disagree with, a secular idea, or another Reformed position. Part 1 presents it as its own defenders would; Part 2 answers it from Scripture." },
];

// The wait line on the Study page's loading screen while a study generates.
// A type may set its own (waitNote above); every other type shows this one.
const DEFAULT_WAIT_NOTE = 'Please be patient — deep theological study takes time. Generation can take up to 2 minutes.';
function waitNoteFor(key) {
  const t = STUDY_TYPES.find(x => x.key === key);
  return (t && t.waitNote) || DEFAULT_WAIT_NOTE;
}

const DEFAULT_STUDY_TYPE = 'doctrinal';

// In the order the select shows them. desc is for the planner (members see
// only the label); it summarizes each level's writing register in routes/study.js.
const STUDY_LEVELS = [
  { key: 'children',    label: 'Children\'s', desc: 'A Bible story told warmly for a young child. Told as a story whatever the study type.', storyMode: true },
  { key: 'foundations', label: 'Apprentice',  desc: 'New to the topic: the core, settled doctrine in plain language, with terms explained.' },
  { key: 'journeyman',  label: 'Journeyman',  desc: 'Some theological vocabulary: the main contours and the distinctions that matter.' },
  { key: 'scholar',     label: 'Scholar',     desc: 'Comfortable with theology: full depth — the debates, the history, the hard nuances.' },
];

const TYPE_KEYS  = STUDY_TYPES.map(t => t.key);            // every type, retired included (save validation)
const OFFERED_TYPES     = STUDY_TYPES.filter(t => !t.retired); // what a NEW study may be
const OFFERED_TYPE_KEYS = OFFERED_TYPES.map(t => t.key);
const RETIRED_FALLBACK  = DEFAULT_STUDY_TYPE;                  // a retired type asked for anew becomes this
const LEVEL_KEYS = STUDY_LEVELS.map(l => l.key);

function findType(key)  { return STUDY_TYPES.find(t => t.key === key) || null; }
function findLevel(key) { return STUDY_LEVELS.find(l => l.key === key) || null; }

// The type a NEW study should use for `key`: the key itself when it is offered,
// RETIRED_FALLBACK when it names a retired type, null when it is not a type.
function offeredTypeKey(key) {
  const t = findType(key);
  if (!t) return null;
  return t.retired ? RETIRED_FALLBACK : t.key;
}

module.exports = { STUDY_TYPES, STUDY_LEVELS, DEFAULT_STUDY_TYPE, TYPE_KEYS, LEVEL_KEYS, findType, findLevel, DEFAULT_WAIT_NOTE, waitNoteFor,
  OFFERED_TYPES, OFFERED_TYPE_KEYS, RETIRED_FALLBACK, offeredTypeKey };
