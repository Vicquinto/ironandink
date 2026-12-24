'use strict';

// Does a member already have a study on this topic? Used by the Study page's
// "You already have a ... study" notice (routes/study-map.js). Compares words in
// titles and Study Map subjects only: no AI call, no network, nothing written.

const { getMap } = require('./study-map');
const { findType } = require('./study-types');

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for', 'with', 'from', 'by', 'its', 'his', 'their',
  'our', 'my', 'study', 'studies', 'doctrine', 'biblical', 'reformed', 'what', 'is', 'are', 'does', 'do', 'how', 'why',
  'about', 'vs', 'versus', 'bible', 'teach', 'teaches', 'say', 'says', 'understanding', 'introduction', 'overview']);
const CLOSE = 0.6;

function tokens(s) {
  const words = String(s || '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/['’]s\b/g, 's')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(t => t && !STOP.has(t))
    .map(t => (t.length > 4 && /s$/.test(t) && !/ss$/.test(t)) ? t.slice(0, -1) : t);
  return [...new Set(words)];
}

// Token overlap; a short topic wholly inside a longer one (two words or more,
// e.g. "Romans 8" and "Romans 8 and assurance") also counts as close.
function score(a, b) {
  if (!a.length || !b.length) return 0;
  const inter   = a.filter(t => b.includes(t)).length;
  const shorter = Math.min(a.length, b.length);
  const overlap = inter / (a.length + b.length - inter);
  return shorter >= 2 && inter === shorter ? Math.max(overlap, 0.75) : overlap;
}

// "a Book", "an Opposing Views"; '' when the study's type is not known.
function typeWithArticle(key) {
  const t = findType(key === 'deepdive' ? 'explore' : key);   // Deep Dive: Explore's old key
  return t ? (/^[aeiou]/i.test(t.label) ? 'an ' : 'a ') + t.label : '';
}

const savedOf = s => s.savedAt || s.createdAt || null;

// The member's most recent study close to `topic`, or null.
function findExisting(studies, userId, topic) {
  const wanted = tokens(topic);
  if (!userId || !wanted.length) return null;
  const hit = studies
    .filter(s => s && s.id && s.userId === userId)
    .sort((a, b) => (Date.parse(savedOf(b)) || 0) - (Date.parse(savedOf(a)) || 0))
    .find(s => score(wanted, tokens(s.topic)) >= CLOSE || score(wanted, tokens(getMap(s).subject)) >= CLOSE);
  return hit ? {
    id:       hit.id,
    topic:    String(hit.topic || 'Untitled study'),
    type:     typeWithArticle(hit.studyType),
    savedAt:  savedOf(hit),
    archived: hit.archived === true,
  } : null;
}

module.exports = { findExisting };
