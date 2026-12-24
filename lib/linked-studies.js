'use strict';

// Linked Studies: a member's own named groups of saved studies, in order.
//
// Store: data/linked_studies.json, an array of
//   { id, userId, name, studyIds: [...], createdAt, updatedAt }
// studyIds is the order. Nothing is kept on the studies themselves. A study is in
// one group at most, and a group with no studies left is removed.
//
// The same array holds the member's plans from Plan a Study, so that a study made
// from one weeks later, or on another device, can join its group (joinPlan):
//   { kind: 'plan', id, userId, conversationId, name, groupId, studyIds: [],
//     titles: [{ title, studyId }], createdAt, updatedAt }
// titles is the plan's order. studyId is the one study a title has linked; it is
// kept even after the member unlinks, moves or deletes that study, so nothing is
// ever linked back. A study saved with its group name cleared, or changed to another
// group, takes its title too (linkAs). groupId is null until the plan's first study is saved.
// studyIds is always empty: a plan is never a group.
//
// Written only through the safe store (lib/jsonStore.js): a damaged file is never overwritten,
// and a missing one is "no groups yet".

const fs             = require('fs');
const path           = require('path');
const { randomUUID } = require('crypto');
const { createJsonStore } = require('./jsonStore');

const LINKED_PATH  = path.join(__dirname, '../data/linked_studies.json');
const STUDIES_PATH = path.join(__dirname, '../data/studies.json');
const NAME_MAX     = 80;
const PLANS_MAX    = 20;    // kept for each member, the newest
const TITLE_MAX    = 200;   // the planner's subject cap (routes/planner.js)
const PLAN_TITLES_MAX = 4;  // the planner's MAX_PLAN_STUDIES

const isPlan = g => g.kind === 'plan';

const store = createJsonStore(LINKED_PATH, 'linked studies', {
  valid: d => Array.isArray(d) && d.every(g => g && typeof g === 'object' && typeof g.name === 'string' && Array.isArray(g.studyIds) &&
    (!isPlan(g) || Array.isArray(g.titles))),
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
    .filter(g => g.userId === userId && !isPlan(g))
    .map(g => ({ id: g.id, name: g.name, studyIds: g.studyIds.filter(id => ownIds.has(id)) }))
    .filter(g => g.studyIds.length)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }));
}

// The member's group of this name, whatever its capitals and spacing, or a new empty
// one added to `records`.
function namedGroup(records, userId, name, now) {
  let g = records.find(x => !isPlan(x) && x.userId === userId && nameKey(x.name) === nameKey(name));
  if (!g) {
    g = { id: randomUUID(), userId, name, studyIds: [], createdAt: now, updatedAt: now };
    records.push(g);
  }
  return g;
}

// Put one of the member's studies in a group, move it, or take it out.
//   name:   the group's name; '' takes the study out
//   order:  1, 2, 3...; null = last; undefined = where it is now, or last if it is new there
//   rename: true = `name` is a new name for the whole group the study is in
//   move:   true = a new name never renames the group, even when the study is alone in it
// Resolves with { changed, name } (name: the group it is now in, or null) or
// { status, error }. Rejects if a file can't be read or written.
function setLink(userId, studyId, { name, order, rename, move }) {
  return store.update(groups => {
    const own = ownStudyIds(userId);
    if (!own.has(studyId)) return { status: 404, error: 'Study not found.' };

    const before = JSON.stringify(groups);
    const now    = new Date().toISOString();
    const clean  = cleanName(name);
    const mine   = groups.filter(g => g.userId === userId && !isPlan(g));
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
    } else if (clean && from && !move && !others(from).length) {
      to = from;                                  // the only study in it: a new name is a rename
      to.name = clean;
    } else if (clean) {
      to = namedGroup(groups, userId, clean, now);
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
      if (groups[i].userId === userId && !isPlan(groups[i]) && !groups[i].studyIds.length) groups.splice(i, 1);
    }
    // A plan already joined to this group goes by the group's name.
    if (to) groups.forEach(p => { if (isPlan(p) && p.userId === userId && p.groupId === to.id) p.name = to.name; });
    const nowIn = to ? to.name : null;
    if (JSON.stringify(groups) === before) return { changed: false, name: nowIn };
    [from, to].forEach(g => { if (g) g.updatedAt = now; });
    return { changed: true, name: nowIn };
  });
}

// Cascade: the study was deleted, so it leaves its group and the rest close up.
// Rejects, removing nothing, if the store can't be read.
function removeStudy(userId, studyId) {
  return store.update(groups => {
    let changed = false;
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i];
      if (isPlan(g) || g.userId !== userId || !g.studyIds.includes(studyId)) continue;
      g.studyIds = g.studyIds.filter(id => id !== studyId);
      changed = true;
      if (!g.studyIds.length) groups.splice(i, 1);
    }
    return { changed };
  });
}

// ── Plans from Plan a Study ───────────────────────────────────────────────────
// A group name for a plan: the planner's, or the first study's title when it gave
// no usable one, cut at a word to fit a group's name.
function planName(name, titles) {
  const given = cleanName(name);
  if (given && given.length <= NAME_MAX) return given;
  const first = cleanName(titles[0]);
  if (first.length <= NAME_MAX) return first;
  return first.slice(0, NAME_MAX + 1).replace(/\s+\S*$/, '').slice(0, NAME_MAX).replace(/[\s,;:.–—-]+$/, '');
}

// The body of a plan request, checked: { conversationId, titles, name } or null.
// A plan of fewer than two different studies is not one to link.
function checkPlan(body) {
  const b = body || {};
  if (typeof b.conversationId !== 'string' || !/^[\w-]{8,64}$/.test(b.conversationId)) return null;
  if (!Array.isArray(b.titles) || b.titles.length > PLAN_TITLES_MAX) return null;
  const titles = [];
  for (const raw of b.titles) {
    const t = cleanName(raw);
    if (!t || t.length > TITLE_MAX) return null;
    if (!titles.some(x => nameKey(x) === nameKey(t))) titles.push(t);
  }
  if (titles.length < 2) return null;
  return { conversationId: b.conversationId, titles, name: planName(b.name, titles) };
}

const plansOf = (records, userId) => records
  .map((p, i) => ({ p, i }))
  .filter(x => isPlan(x.p) && x.p.userId === userId)
  .sort((a, b) => String(b.p.updatedAt).localeCompare(String(a.p.updatedAt)) || b.i - a.i)
  .map(x => x.p);   // newest first

// The group a plan's studies are in, or would join: its own, else one with its name.
function groupOfPlan(records, plan) {
  const mine = records.filter(g => !isPlan(g) && g.userId === plan.userId);
  return mine.find(g => g.id === plan.groupId) || mine.find(g => nameKey(g.name) === nameKey(plan.name)) || null;
}

// The revised titles in their order, each keeping the study it has linked. A title
// that has linked a study stays though the revision drops it, after the one it
// followed, so the order of what is already built holds.
function reviseTitles(was, titles) {
  const next = titles.map(t => was.find(w => nameKey(w.title) === nameKey(t)) || { title: t, studyId: null });
  was.forEach((w, i) => {
    if (!w.studyId || next.includes(w)) return;
    let at = 0;
    for (let k = i - 1; k >= 0; k--) {
      const n = next.indexOf(was[k]);
      if (n !== -1) { at = n + 1; break; }
    }
    next.splice(at, 0, w);
  });
  return next;
}

// Adds the plan to `records`, or brings up to date the one from the same
// conversation. Only a plan with nothing left to build is left as it is, when what
// comes next shares neither a title nor the name with it: that is another plan.
function putPlan(records, userId, { conversationId, titles, name }) {
  const now  = new Date().toISOString();
  let plan   = plansOf(records, userId).find(p => p.conversationId === conversationId) || null;
  if (plan) {
    const shares = plan.titles.some(t => titles.some(x => nameKey(x) === nameKey(t.title)));
    if (plan.titles.every(t => t.studyId) && !shares && nameKey(plan.name) !== nameKey(name)) plan = null;
  }
  if (!plan) {
    plan = { kind: 'plan', id: randomUUID(), userId, conversationId, name, groupId: null, studyIds: [], titles: [], createdAt: now, updatedAt: now };
    records.push(plan);
  }
  plan.titles = reviseTitles(plan.titles, titles);
  const own = records.find(g => !isPlan(g) && g.userId === userId && g.id === plan.groupId);
  plan.name = own ? own.name : name;
  plan.updatedAt = now;
  plansOf(records, userId).filter(p => p !== plan).slice(PLANS_MAX - 1)
    .forEach(old => records.splice(records.indexOf(old), 1));
  const group = groupOfPlan(records, plan);
  return group ? group.name : plan.name;
}

// Save a plan (checkPlan's result). Resolves with { name }: what its studies will be
// linked as. Rejects if the store can't be read or written.
function savePlan(userId, plan) {
  return store.update(records => ({ changed: true, name: putPlan(records, userId, plan) }));
}
// The same answer without saving anything. Throws if the store can't be read.
function previewPlan(userId, plan) { return putPlan(store.read(), userId, plan); }

// Where a study generated as `title` belongs: { plan, slot }, from the newest of the
// member's plans with that title; null if none has it, or it has had its study.
function findSlot(records, userId, title) {
  const key = nameKey(title);
  if (!key) return null;
  for (const plan of plansOf(records, userId)) {
    const slot = plan.titles.find(t => nameKey(t.title) === key);
    if (slot) return slot.studyId ? null : { plan, slot };
  }
  return null;
}

// Puts the study in its plan's group, next to its neighbours in the plan that are in
// the group, or last if it has none. The plan's first study makes the group, or joins
// the end of one that already has its name. Returns the group's name.
function seat(records, { plan, slot }, studyId) {
  const now   = new Date().toISOString();
  const group = groupOfPlan(records, plan) || namedGroup(records, plan.userId, plan.name, now);
  const at    = plan.titles.indexOf(slot);
  const place = t => (t.studyId ? group.studyIds.indexOf(t.studyId) : -1);
  const prev  = plan.titles.slice(0, at).map(place).filter(i => i !== -1).pop();
  const next  = plan.titles.slice(at + 1).map(place).find(i => i !== -1);
  group.studyIds.splice(prev !== undefined ? prev + 1 : next !== undefined ? next : group.studyIds.length, 0, studyId);
  group.updatedAt = now;
  slot.studyId = studyId;
  plan.groupId = group.id;
  plan.name    = group.name;
  return group.name;
}

// The name a study generated as `title` would be linked as, or '' if no plan has a
// place for it. Throws if the store can't be read.
function plannedName(userId, title) {
  const records = store.read();
  const found   = findSlot(records, userId, title);
  if (!found) return '';
  const group = groupOfPlan(records, found.plan);
  return group ? group.name : found.plan.name;
}

// A study was just saved that was generated as `title`: it joins its plan's group.
// Resolves with { name } when it joined, {} when there is nothing to join. Rejects
// if it could not be done; err.planned is true when the study is known to be a plan's.
function joinPlan(userId, studyId, title) {
  let planned = false;
  return store.update(records => {
    const found = findSlot(records, userId, title);
    if (!found) return {};
    planned = true;
    return { changed: true, name: seat(records, found, studyId) };
  }).catch(err => { err.planned = planned; throw err; });
}

// A study was just saved with `name` in the form's group field, changed from what the
// form had filled in ('' = cleared). `title` is what it was generated as, or null when
// it can't be a plan's study. Resolves with { name }, or {} when it was not linked.
//   - a plan's study, while none of the plan's studies has made its group: the name
//     becomes the plan's, so the later ones follow
//   - a plan's study, once the plan has its group: only this one goes to `name`
//   - any other study: joins the end of the group of that name, or starts it
// Whatever is chosen, the plan's title has had its study and links no other.
function linkAs(userId, studyId, title, name) {
  const clean = cleanName(name);
  return store.update(records => {
    const found = title ? findSlot(records, userId, title) : null;
    if (!clean) {
      if (found) found.slot.studyId = studyId;
      return { changed: !!found };
    }
    if (found) {
      const own = records.find(g => !isPlan(g) && g.userId === userId && g.id === found.plan.groupId);
      if (!own) found.plan.name = clean;
      if (!own || nameKey(own.name) === nameKey(clean)) return { changed: true, name: seat(records, found, studyId) };
      found.slot.studyId = studyId;
    }
    const now   = new Date().toISOString();
    const group = namedGroup(records, userId, clean, now);
    group.studyIds.push(studyId);
    group.updatedAt = now;
    return { changed: true, name: group.name };
  });
}

module.exports = { NAME_MAX, cleanName, ownStudyIds, groupsFor, setLink, removeStudy, planName, checkPlan, savePlan, previewPlan, plannedName, joinPlan, linkAs };
