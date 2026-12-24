'use strict';
// ─── Permanent member deletion (Admin > Members > Delete) ───────────────────
// Removes one member's account and everything private to them, matched by the
// member's id or email only (never by name).
//
// Order of work, all or nothing:
//   1. Read every store. A store that exists but can't be read stops the delete.
//   2. If the member has anything other members can see or took part in
//      (SHARED below), refuse and change nothing. That rule is decided separately.
//   3. Save a copy of everything being removed to BACKUP_DIR (outside public/,
//      ignored by git, never session files). If the copy can't be saved, stop.
//   4. Write each changed file atomically (temp file, then rename), users.json
//      last. If any write fails, put back every file already written, as it was.
//   5. Only then end the member's signed-in sessions and live connections.
// Steps 1-4 run without a pause (no await), so no other request in this process
// can write a store between this read and this write (the safe stores in
// lib/jsonStore.js also read, change and write without a pause).
// Copies are removed after BACKUP_DAYS (pruneBackups, run daily from server.js).
//
// Kept on purpose (not the member's own content):
//   - admin_audit.json entries about the member (the admins' record of actions);
//   - Live Room chat lines and room invitation notices on OTHER members' records:
//     those name the sender only by display name, so they are never matched;
//   - other members' own records.

const fs   = require('fs');
const path = require('path');

const DATA_DIR    = path.join(__dirname, '..', 'data');
const BACKUP_DIR  = path.join(__dirname, '..', 'deleted-accounts');
// Tests point the copies elsewhere; the server always uses BACKUP_DIR.
const backupDirNow = () => process.env.MEMBER_DELETE_BACKUP_DIR || BACKUP_DIR;
const BACKUP_DAYS = 14;

const lc = s => String(s || '').trim().toLowerCase();

// Private stores: plain arrays, every record the member owns is removed.
// `label` is what the confirmation shows.
const PRIVATE_ARRAYS = [
  { file: 'invites.json',               label: 'Invitations',               match: (r, m) => lc(r.email) === m.email },
  { file: 'invite_requests.json',       label: 'Questionnaire answers',     match: (r, m) => lc(r.email) === m.email },
  { file: 'studies.json',               label: 'Studies (private)',         match: (r, m) => r.userId === m.id },
  { file: 'articles.json',              label: 'Articles (not published)',  match: (r, m) => r.userId === m.id },
  { file: 'dialogues.json',             label: 'Dialogues',                 match: (r, m) => r.userId === m.id },
  { file: 'teacher-sessions.json',      label: 'Teacher sessions',          match: (r, m) => r.userId === m.id },
  { file: 'teacher_lessons_kept.json',  label: 'Kept Teacher lessons',      match: (r, m) => r.userId === m.id },
  { file: 'study_notes.json',           label: 'Study Notes',               match: (r, m) => r.userId === m.id },
  { file: 'study_bookmarks.json',       label: 'Study bookmarks',           match: (r, m) => r.userId === m.id },
  { file: 'study_marks.json',           label: 'Study marks',               match: (r, m) => r.userId === m.id },
  { file: 'main_points.json',           label: 'Main points',               match: (r, m) => r.userId === m.id },
  { file: 'notepads.json',              label: 'Study notepads',            match: (r, m) => r.userId === m.id },
  { file: 'scripture_notes.json',       label: 'Scripture chapter notes',   match: (r, m) => r.userId === m.id },
  { file: 'study-ideas.json',           label: 'Study ideas',               match: (r, m) => r.userId === m.id },
  { file: 'selah.json',                 label: 'Selah entries',             match: (r, m) => r.userId === m.id || (r.userEmail && lc(r.userEmail) === m.email) },
  { file: 'lang_progress.json',         label: 'Language progress',         match: (r, m) => r.userId === m.id },
  { file: 'lang_sessions.json',         label: 'Language sessions',         match: (r, m) => r.userId === m.id },
  { file: 'feedback.json',              label: 'Feedback sent',             match: (r, m) => r.userId === m.id },
  { file: 'usage_events.json',          label: 'Usage events',              match: (r, m) => r.userId === m.id },
  { file: 'password_resets.json',       label: 'Password reset records',    match: (r, m) => r.userId === m.id },
  { file: 'recap_usage.json',           label: 'Daily counters',            match: (r, m) => r.userId === m.id },
  { file: 'dictionary_ai_usage.json',   label: 'Daily counters',            match: (r, m) => r.userId === m.id },
  { file: 'study_share_usage.json',     label: 'Daily counters',            match: (r, m) => r.userId === m.id },
];

// Anything another member can see or took part in. Any hit refuses the delete.
const SHARED = [
  { file: 'studies.json',          label: 'Studies shared to Community',   test: (r, m) => r.userId === m.id && r.shared === true },
  { file: 'articles.json',         label: 'Published articles',            test: (r, m) => r.userId === m.id && r.status === 'Published' },
  { file: 'comments.json',         label: 'Community comments',            test: (r, m) => r.userId === m.id },
  { file: 'community.json',        label: 'Amens on articles',             test: (r, m) => r.userId === m.id },
  { file: 'prayers.json',          label: 'Prayer requests',               test: (r, m) => r.userId === m.id },
  { file: 'prayer-praying.json',   label: '"Praying" marks',               test: (r, m) => r.userId === m.id },
  { file: 'prayer-comments.json',  label: 'Prayer comments',               test: (r, m) => r.userId === m.id },
  { file: 'study_note_shares.json', label: 'Shared Study Notes',           test: (r, m) => r.ownerId === m.id || r.recipientId === m.id },
  { file: 'rooms.json',            label: 'Live Rooms hosted or joined',   test: (r, m) => r.host === m.id || (Array.isArray(r.members) && r.members.includes(m.id)) },
];

class DeleteError extends Error {
  constructor(message, status) { super(message); this.status = status || 500; }
}

function filePath(dir, file) { return path.join(dir, file); }

// Raw text of a store, or null when it doesn't exist. A store that exists but
// can't be read stops everything (never guess at a member's data).
function readRaw(dir, file) {
  const p = filePath(dir, file);
  if (!fs.existsSync(p)) return null;
  try { return fs.readFileSync(p, 'utf8'); }
  catch (err) { throw new DeleteError('Could not read ' + file + '. Nothing was deleted.'); }
}
function parse(raw, file, want) {
  let v;
  try { v = JSON.parse(raw); } catch { throw new DeleteError('Could not read ' + file + ' (not valid JSON). Nothing was deleted.'); }
  if (want === 'array' && !Array.isArray(v)) throw new DeleteError('Unexpected format in ' + file + '. Nothing was deleted.');
  if (want === 'object' && (!v || typeof v !== 'object' || Array.isArray(v))) throw new DeleteError('Unexpected format in ' + file + '. Nothing was deleted.');
  return v;
}

function writeAtomic(p, text, fsImpl) {
  const tmp = p + '.' + process.pid + '.' + Date.now() + '.tmp';
  try {
    fsImpl.writeFileSync(tmp, text);
    fsImpl.renameSync(tmp, p);
  } catch (err) {
    try { fsImpl.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
}

// Work out everything the delete would do, without changing anything.
// Returns { member, counts: [{label, count}], shared: [{label, count}], changes }
// where changes = [{ file, before(raw), after(text), removed }].
function plan(memberId, opts) {
  const dir = (opts && opts.dataDir) || DATA_DIR;
  const usersRaw = readRaw(dir, 'users.json');
  if (usersRaw == null) throw new DeleteError('Member not found.', 404);
  const users = parse(usersRaw, 'users.json', 'array');
  const user  = users.find(u => u && u.id === memberId);
  if (!user) throw new DeleteError('Member not found.', 404);
  const m = { id: user.id, email: lc(user.email) };

  const cache = {};
  const load = (file, want) => {
    if (!(file in cache)) {
      const raw = readRaw(dir, file);
      cache[file] = raw == null ? null : { raw, data: parse(raw, file, want) };
    }
    return cache[file];
  };

  // Shared content first: a hit means a refusal.
  const shared = [];
  for (const s of SHARED) {
    const f = load(s.file, 'array');
    const n = f ? f.data.filter(r => r && s.test(r, m)).length : 0;
    if (n) shared.push({ label: s.label, count: n });
  }
  const msgs = load('messages.json', 'object');
  if (msgs) {
    const threads = Array.isArray(msgs.data.threads) ? msgs.data.threads : [];
    const n = threads.filter(t => t && Array.isArray(t.participants) && t.participants.includes(m.id)).length;
    if (n) shared.push({ label: 'Message conversations', count: n });
  }

  const changes = [];
  const counts  = [];
  const add = (label, n) => {
    if (!n) return;
    const c = counts.find(x => x.label === label);
    if (c) c.count += n; else counts.push({ label, count: n });
  };

  for (const s of PRIVATE_ARRAYS) {
    const f = load(s.file, 'array');
    if (!f) continue;
    const removed = f.data.filter(r => r && s.match(r, m));
    if (!removed.length) continue;
    const kept = f.data.filter(r => !(r && s.match(r, m)));
    changes.push({ file: s.file, before: f.raw, after: JSON.stringify(kept, null, 2), removed });
    add(s.label, removed.length);
  }

  // Legacy password-reset archives (one-time files from an old migration).
  let legacy = [];
  try { legacy = fs.readdirSync(dir).filter(n => /^password_resets_legacy_.+\.json$/.test(n)); } catch { legacy = []; }
  for (const file of legacy) {
    const f = load(file, 'array');
    const match = r => r && (r.userId === m.id || lc(r.email) === m.email);
    const removed = f.data.filter(match);
    if (!removed.length) continue;
    changes.push({ file, before: f.raw, after: JSON.stringify(f.data.filter(r => !match(r)), null, 2), removed });
    add('Password reset records', removed.length);
  }

  // Reading tracker: an object keyed by the member's email.
  const tracker = load('reading_tracker.json', 'object');
  if (tracker) {
    const keys = Object.keys(tracker.data).filter(k => lc(k) === m.email);
    if (keys.length) {
      const next = Object.assign({}, tracker.data);
      const removed = {};
      keys.forEach(k => { removed[k] = next[k]; delete next[k]; });
      changes.push({ file: 'reading_tracker.json', before: tracker.raw, after: JSON.stringify(next, null, 2), removed });
      add('Reading tracker', Object.keys(removed[keys[0]] || {}).length || 1);
    }
  }

  // Presence: { statuses: { [userId]: status } }.
  const presence = load('presence.json', 'object');
  if (presence && presence.data.statuses && Object.prototype.hasOwnProperty.call(presence.data.statuses, m.id)) {
    const statuses = Object.assign({}, presence.data.statuses);
    const removed = { [m.id]: statuses[m.id] };
    delete statuses[m.id];
    changes.push({ file: 'presence.json', before: presence.raw, after: JSON.stringify(Object.assign({}, presence.data, { statuses }), null, 2), removed });
  }

  // The account itself, written last.
  changes.push({ file: 'users.json', before: usersRaw, after: JSON.stringify(users.filter(u => !(u && u.id === m.id)), null, 2), removed: [user] });

  return { member: user, counts, shared, changes };
}

// The copy saved before deleting. The password hash is left out on purpose: it
// is never needed to restore an account (a reset sets a new password).
function backupDoc(p, actorId) {
  const files = {};
  p.changes.forEach(c => {
    files[c.file] = c.file === 'users.json'
      ? c.removed.map(u => { const x = Object.assign({}, u); if ('passwordHash' in x) x.passwordHash = '[not kept]'; return x; })
      : c.removed;
  });
  return { deletedAt: new Date().toISOString(), memberId: p.member.id, deletedBy: actorId || null, files };
}

function saveBackup(p, actorId, opts) {
  const dir = (opts && opts.backupDir) || backupDirNow();
  const fsImpl = (opts && opts.fs) || fs;
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = new Date().toISOString().replace(/[:.]/g, '-') + '-' + p.member.id.replace(/[^A-Za-z0-9-]/g, '') + '.json';
  const out = path.join(dir, name);
  fsImpl.writeFileSync(out, JSON.stringify(backupDoc(p, actorId), null, 2), { mode: 0o600 });
  return out;
}

// Deletes the member. Throws DeleteError (with .status) on any refusal or
// failure; on failure nothing has changed. opts: { actorId, dataDir, backupDir,
// fs (for tests: an fs-like object used for the backup and the writes) }.
function deleteMember(memberId, opts) {
  opts = opts || {};
  const dir = opts.dataDir || DATA_DIR;
  const fsImpl = opts.fs || fs;
  const p = plan(memberId, opts);
  if (p.shared.length) {
    const e = new DeleteError('This member has content other members can see or took part in, so the account was not deleted.', 409);
    e.shared = p.shared;
    throw e;
  }

  let backupPath;
  try { backupPath = saveBackup(p, opts.actorId, opts); }
  catch (err) { throw new DeleteError('Could not save a copy before deleting, so nothing was deleted.'); }

  const written = [];
  try {
    for (const c of p.changes) {
      writeAtomic(filePath(dir, c.file), c.after, fsImpl);
      written.push(c);
    }
  } catch (err) {
    const notRestored = [];
    for (const c of written.reverse()) {
      try { writeAtomic(filePath(dir, c.file), c.before, fsImpl); }
      catch { notRestored.push(c.file); }
    }
    console.error('[memberDelete] write failed; restored ' + (written.length - notRestored.length) + ' file(s)' +
      (notRestored.length ? '; NOT restored: ' + notRestored.join(', ') + ' (copy at ' + backupPath + ')' : ''));
    throw new DeleteError(notRestored.length
      ? 'Deleting failed and some files could not be put back. Check the server log.'
      : 'Deleting failed, and everything was put back as it was.');
  }

  return { member: p.member, counts: p.counts, backupPath };
}

// End every stored session for the member and close their live connections.
async function endMemberConnections(memberId, { sessionStore, io, userSockets, endUserSessions }) {
  let sessions = 0, sockets = 0;
  if (endUserSessions && sessionStore) {
    try { sessions = await endUserSessions(sessionStore, memberId); } catch { /* counted as 0 */ }
  }
  if (io && io.sockets && io.sockets.sockets) {
    const ids = new Set(userSockets && userSockets.get(memberId) ? userSockets.get(memberId) : []);
    io.sockets.sockets.forEach((s, id) => {
      if (s && ((s.data && s.data.userId === memberId) || s._dmUserId === memberId)) ids.add(id);
    });
    ids.forEach(id => {
      const s = io.sockets.sockets.get(id);
      if (s) { try { s.disconnect(true); sockets++; } catch { /* already gone */ } }
    });
  }
  if (userSockets) userSockets.delete(memberId);
  return { sessions, sockets };
}

// Remove backup copies older than BACKUP_DAYS. Never throws.
function pruneBackups(opts) {
  const dir = (opts && opts.backupDir) || backupDirNow();
  const now = (opts && opts.now) || Date.now();
  let removed = 0;
  try {
    if (!fs.existsSync(dir)) return 0;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(dir, name);
      try {
        if (now - fs.statSync(p).mtimeMs > BACKUP_DAYS * 86400000) { fs.unlinkSync(p); removed++; }
      } catch { /* skip this one */ }
    }
    if (removed) console.log('[memberDelete] removed ' + removed + ' deletion cop' + (removed === 1 ? 'y' : 'ies') + ' older than ' + BACKUP_DAYS + ' days');
  } catch (err) {
    console.error('[memberDelete] backup prune failed:', err.message);
  }
  return removed;
}

module.exports = { plan, deleteMember, endMemberConnections, pruneBackups, DeleteError, BACKUP_DIR, BACKUP_DAYS, PRIVATE_ARRAYS, SHARED };
