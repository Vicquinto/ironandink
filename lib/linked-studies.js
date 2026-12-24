'use strict';

// Linked Studies: a member's own named groups of saved studies, in order.
//
// Store: data/linked_studies.json, an array of
//   { id, userId, name, studyIds: [...], createdAt, updatedAt }
// studyIds is the order. Nothing is kept on the studies themselves. A study is in
// one group at most, and a group with no studies left is removed. Written only
// through the safe store (lib/jsonStore.js): a damaged file is never overwritten,
// and a missing one is "no groups yet".

const fs             = require('fs');
const path           = require('path');
const { randomUUID } = require('crypto');
const { createJsonStore } = require('./jsonStore');

const LINKED_PATH  = path.join(__dirname, '../data/linked_studies.json');
const STUDIES_PATH = path.join(__dirname, '../data/studies.json');
const NAME_MAX     = 80;

const store = createJsonStore(LINKED_PATH, 'linked studies', {
  valid: d => Array.isArray(d) && d.every(g => g && typeof g === 'object' && typeof g.name === 'string' && Array.isArray(g.studyIds)),
});

function cleanName(s) { return typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, ' ').trim() : ''; }
// Two names are the same whatever their upper or lower case and spacing.
function nameKey(s) { return cleanName(s).toLowerCase(); }

// The ids of the member's own saved studies. Throws if they can't be read, so
// that a damaged studies file is never mistaken for "every study was deleted".
function ownStudyIds(userId) {
  if (!fs.existsSync(STUDIES_PATH)) return new Set();
  const list = JSON.parse(fs.readFileSync(STUDIES_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(list)) throw new Error('studies.json is not a list');
  return new Set(list.filter(s => s && s.id && s.userId === userId).map(s => s.id));
}

// The member's groups by name: [{ id, name, studyIds }], only studies in `ownIds`.
// Throws if the store can't be read.
function groupsFor(userId, ownIds) {
  return store.read()
    .filter(g => g.userId === userId)
    .map(g => ({ id: g.id, name: g.name, studyIds: g.studyIds.filter(id => ownIds.has(id)) }))
    .filter(g => g.studyIds.length)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }));
}

// Put one of the member's studies in a group, move it, or take it out.
//   name:   the group's name; '' takes the study out
//   order:  1, 2, 3...; null = last; undefined = where it is now, or last if it is new there
//   rename: true = `name` is a new name for the whole group the study is in
// Resolves with { changed } or { status, error }. Rejects if a file can't be read or written.
function setLink(userId, studyId, { name, order, rename }) {
  return store.update(groups => {
    const own = ownStudyIds(userId);
    if (!own.has(studyId)) return { status: 404, error: 'Study not found.' };

    const before = JSON.stringify(groups);
    const now    = new Date().toISOString();
    const clean  = cleanName(name);
    const mine   = groups.filter(g => g.userId === userId);
    const from   = mine.find(g => g.studyIds.includes(studyId)) || null;
    const same   = clean ? mine.find(g => nameKey(g.name) === nameKey(clean)) || null : null;
    const others = g => g.studyIds.filter(id => id !== studyId && own.has(id));

    let to = null;
    if (rename) {
      if (!from || !clean) return { status: 409, error: 'This study is no longer in that group.' };
      if (same && same !== from) return { status: 409, error: 'You already have a group with that name.' };
      to = from;
      to.name = clean;
    } else if (same) {
      to = same;
      if (same === from) to.name = clean;         // the same name, typed with other capitals
    } else if (clean && from && !others(from).length) {
      to = from;                                  // the only study in it: a new name is a rename
      to.name = clean;
    } else if (clean) {
      to = { id: randomUUID(), userId, name: clean, studyIds: [], createdAt: now, updatedAt: now };
      groups.push(to);
    }

    if (to) {
      const place = to.studyIds.filter(id => own.has(id)).indexOf(studyId);
      const ids   = others(to);
      const at    = order === undefined ? (place === -1 ? ids.length : place)
                  : order === null ? ids.length : Math.min(order - 1, ids.length);
      ids.splice(at, 0, studyId);
      to.studyIds = ids;
    }
    mine.forEach(g => { if (g !== to && g.studyIds.includes(studyId)) g.studyIds = others(g); });
    for (let i = groups.length - 1; i >= 0; i--) {
      if (groups[i].userId === userId && !groups[i].studyIds.length) groups.splice(i, 1);
    }
    if (JSON.stringify(groups) === before) return { changed: false };
    [from, to].forEach(g => { if (g) g.updatedAt = now; });
    return { changed: true };
  });
}

// Cascade: the study was deleted, so it leaves its group and the rest close up.
// Rejects, removing nothing, if the store can't be read.
function removeStudy(userId, studyId) {
  return store.update(groups => {
    let changed = false;
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      if (g.userId !== userId || !g.studyIds.includes(studyId)) continue;
      g.studyIds = g.studyIds.filter(id => id !== studyId);
      changed = true;
      if (!g.studyIds.length) groups.splice(i, 1);
    }
    return { changed };
  });
}

module.exports = { NAME_MAX, cleanName, ownStudyIds, groupsFor, setLink, removeStudy };
