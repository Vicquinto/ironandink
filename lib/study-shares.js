const fs   = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { createJsonStore } = require('./jsonStore');
const { deriveMap } = require('./study-map');
const { privateCopyText } = require('../public/js/study-badges');

// ─── Study Notes shared with a member ─────────────────────────────────────────
// A member shares one of their own studies with another member, read-only, with
// whichever parts of their Study Notes they tick (none: the study alone). One
// record per share (data/study_note_shares.json):
//   { id, ownerId, recipientId, studyId,
//     parts: { recaps, points, notes, teaching },   // shared besides the study
//     createdAt, updatedAt, hiddenByRecipient }
// One share per (ownerId, studyId, recipientId). Stop sharing deletes the record.
//
// A share is not a study-access rule: findReadableStudy, the Community feed and
// the Library are unchanged. Only the share routes (routes/study-shares.js) read
// it, and they read the OWNER's records with ownerId from this record, never
// from the request.

const sharesStore = createJsonStore(path.join(__dirname, '../data/study_note_shares.json'), 'Study Note shares');
// One record per owner: { userId, day, count }, new shares made that day (America/Denver).
const usageStore  = createJsonStore(path.join(__dirname, '../data/study_share_usage.json'), 'Study share usage');

const PARTS       = ['recaps', 'points', 'notes', 'teaching'];
const DAILY_MAX   = 20;   // new shares per owner per day
const PER_STUDY   = 10;   // people one study's notes can be shared with

const USERS_PATH   = path.join(__dirname, '../data/users.json');
const STUDIES_PATH = path.join(__dirname, '../data/studies.json');
function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function readUsers() { return readJson(USERS_PATH); }
function readStudies() { return fs.existsSync(STUDIES_PATH) ? readJson(STUDIES_PATH) : []; }

// { recaps, points, notes, teaching } as true/false from a request body, or null
// when the body isn't that shape. Nothing ticked is the study alone.
function cleanParts(v) {
  if (!v || typeof v !== 'object') return null;
  const out = {};
  for (const k of PARTS) {
    if (typeof v[k] !== 'boolean') return null;
    out[k] = v[k];
  }
  return out;
}

function isActive(u) { return !!u && u.isActive !== false; }

function todayStr() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' }); }
// Takes one of today's new shares, or says there are none left.
async function takeNewShare(userId) {
  const r = await usageStore.update(list => {
    const day = todayStr();
    let rec = list.find(x => x && x.userId === userId);
    if (!rec) { rec = { userId, day, count: 0 }; list.push(rec); }
    if (rec.day !== day) { rec.day = day; rec.count = 0; }
    if (rec.count >= DAILY_MAX) return { changed: false, ok: false };
    rec.count++;
    return { changed: true, ok: true };
  });
  return r.ok;
}

// The share a recipient may open: { share, study, owner }, or null for every
// "no" (unknown id, someone else's, stopped, owner suspended, study gone or no
// longer the owner's). Throws if the shares store can't be read.
function shareForRecipient(shareId, userId) {
  if (typeof shareId !== 'string' || !shareId) return null;
  const share = sharesStore.read().find(s => s && s.id === shareId);
  if (!share || share.recipientId !== userId) return null;
  let users, studies;
  try { users = readUsers(); studies = readStudies(); } catch { return null; }
  const owner = users.find(u => u.id === share.ownerId);
  if (!isActive(owner)) return null;
  const study = studies.find(s => s && s.id === share.studyId);
  if (!study || study.userId !== share.ownerId) return null;
  return { share, study, owner };
}

// Removes every share of a study (the owner deleted it). Resolves with how many.
function deleteSharesForStudy(ownerId, studyId) {
  return sharesStore.update(list => {
    let n = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const s = list[i];
      if (s && s.ownerId === ownerId && s.studyId === studyId) { list.splice(i, 1); n++; }
    }
    return { changed: n > 0, removed: n };
  }).then(r => r.removed);
}

function shareUrl(id) { return '/study-notes/shared/' + encodeURIComponent(id); }
function studyUrl(id) { return shareUrl(id) + '/study'; }

// ── A copy of their own ("Save to my Library") ────────────────────────────────
// The study a member already has of this one, or null: the copy they saved from it
// (sharedCopy), else one of theirs with the same text (saved in a live Room).
function copyOf(studies, userId, study) {
  const mine = studies.filter(s => s && s.userId === userId);
  return mine.find(s => s.sharedCopy && s.sharedCopy.studyId === study.id) ||
    mine.find(s => study.content && s.content === study.content) || null;
}
// Such a copy stays private: sharedCopy marks it for good, whatever is renamed,
// stopped or deleted, and it can't go to Community, to another member or into a live
// Room. privateCopyText(study) is the refusal, or '' for any other study.
//
// Rooms and a new save are given a study's text, not its id. This finds the member's
// private copy with that text (spacing aside), or null. Null too when they may use
// the text anyway: it is in Community, or they have it as an ordinary study.
function privateCopyWithText(studies, userId, content) {
  const plain = t => String(t || '').replace(/\s+/g, ' ').trim();
  const text  = plain(content);
  if (!text) return null;
  const copy = studies.find(s => s && s.userId === userId && s.sharedCopy && plain(s.content) === text);
  if (!copy) return null;
  const free = studies.some(s => s && !s.sharedCopy && (s.userId === userId || s.shared === true) && plain(s.content) === text);
  return free ? null : copy;
}
// Why this member can't show this text in a live Room, or ''. Throws if the studies
// can't be read.
function roomRefusal(userId, content) {
  return privateCopyText(privateCopyWithText(readStudies(), userId, content));
}
// Saves the member's own copy of a study shared with them, once. got: what
// shareForRecipient returned. Only the study itself is copied, field by field, so
// nothing else of the owner's can come with it; its Study Map tags are worked out
// afresh. sharedCopy: { studyId, by } is where it came from. One synchronous step,
// like every other write to studies.json. Returns { id, already }.
function saveCopy(userId, got) {
  const studies = readStudies();
  if (!Array.isArray(studies)) throw new Error('studies.json is not a list');
  const from = got.study;
  const have = copyOf(studies, userId, from);
  if (have) return { id: have.id, already: true };
  const now  = new Date().toISOString();
  const copy = {
    id:          randomUUID(),
    userId,
    topic:       from.topic || 'Untitled study',
    content:     from.content || '',
    translation: from.translation || 'ASV',
    tags:        [],
    rating:      0,
    ...(from.studyLevel ? { studyLevel: from.studyLevel } : {}),
    studyType:   from.studyType || 'doctrinal',
    ...(from.readingLevel ? { readingLevel: from.readingLevel } : {}),
    parentId:    null,
    rootId:      null,
    sourcePrompt: null,
    map:         deriveMap({ topic: from.topic, content: from.content }),
    completedAt: null,
    shared:      false,
    sharedAt:    null,
    createdAt:   now,
    savedAt:     now,
    sharedCopy:  { studyId: from.id, by: got.owner.fullName || 'A member' },
  };
  studies.push(copy);
  const tmp = `${STUDIES_PATH}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(studies, null, 2));
    fs.renameSync(tmp, STUDIES_PATH);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
  return { id: copy.id, already: false };
}

// The owner's shares of one study, for the owner's page: who, what, and the link
// (always to the study; it links on to the Study Notes when any are shared).
// Throws if the shares store can't be read.
function ownerShares(ownerId, studyId) {
  const list = sharesStore.read().filter(s => s && s.ownerId === ownerId && s.studyId === studyId);
  let users = [];
  try { users = readUsers(); } catch { /* names fall back below */ }
  return list
    .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0))
    .map(s => {
      const u = users.find(x => x.id === s.recipientId);
      return {
        id: s.id, recipientId: s.recipientId,
        name: (u && u.fullName) || 'A member',
        active: isActive(u),
        parts: Object.assign({}, s.parts),
        url: studyUrl(s.id),
        createdAt: s.createdAt || null, updatedAt: s.updatedAt || null,
      };
    });
}

module.exports = {
  sharesStore, PARTS, DAILY_MAX, PER_STUDY,
  cleanParts, isActive, takeNewShare, shareForRecipient, deleteSharesForStudy, copyOf, saveCopy, privateCopyText, privateCopyWithText, roomRefusal, shareUrl, studyUrl, ownerShares, readUsers, readStudies,
};
