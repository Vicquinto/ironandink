const express = require('express');
const { randomUUID } = require('crypto');
const rateLimit = require('express-rate-limit');
const { requireAuth, renderLayout } = require('./layout');
const { escapeHtml, inlineJson } = require('../lib/html');
const teacher = require('./teacher');
const notesPage = require('./study-notes');
const shares = require('../lib/study-shares');
const messages = require('./messages');
const { sharesStore, cleanParts, isActive, takeNewShare, shareForRecipient, copyOf, saveCopy, privateCopyText, shareUrl, studyUrl, ownerShares, readUsers, readStudies, PARTS, PER_STUDY } = shares;

// ─── A study shared with a member ─────────────────────────────────────────────
// Owner: share one of THEIR OWN studies with another member, with whichever parts
// of their Study Notes they tick (none: the study alone), change it, stop sharing
// (lib/study-shares.js). From the study open in the Library or its Study Notes page.
// Recipient: read only. The shared page, its teaching (only while ticked), the
// study's text (read only) and the "Shared with me" list; and "Save to my Library",
// which makes a copy of the study that is theirs. Every recipient route
// looks the share up by id AND the session's userId (shareForRecipient) and then
// reads the OWNER's records with the owner's id from the share record. Nothing
// here writes to the owner's notes, sessions or study, and no other route in the
// app treats a share as access to anything.

const router = express.Router();

const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      30,
  message:  { success: false, error: 'Too many requests. Please wait a moment and try again.' },
  standardHeaders: true,
  legacyHeaders:   false,
});
function gate(req, res, next) {
  if (teacher.memberGated(req)) return res.status(402).json({ success: false, error: 'member_feature', upgradeUrl: '/pricing' });
  next();
}
const UNAVAILABLE = 'Sharing is unavailable right now. Nothing was changed. Please try again later.';
function unavailable(res) { return res.status(500).json({ success: false, error: UNAVAILABLE }); }

// The member's own study, or null.
function ownStudy(userId, studyId) {
  let studies;
  try { studies = readStudies(); } catch { return null; }
  const s = studies.find(x => x && x.id === studyId);
  return s && s.userId === userId ? s : null;
}

// The id of the member's own copy of a study shared with them, or null.
function copyId(userId, study) {
  try { const c = copyOf(readStudies(), userId, study); return c ? c.id : null; }
  catch { return null; }
}
// The parts the person shared with has besides the study: ticked, with something in
// them. If the notes can't be read just now, what is ticked decides.
function partsFor(share, study) {
  const parts = share.parts || {};
  const ticked = PARTS.filter(k => parts[k]);
  if (!ticked.length) return ticked;
  try { return notesPage.sharedParts(notesPage.notesModel(share.ownerId, study.id, study), parts); }
  catch { return ticked; }
}
// The owner's shares of a study and what each part holds: { shares, counts }.
// Throws if the shares can't be read; counts is null if only the notes can't be.
function ownerView(ownerId, studyId) {
  const list = ownerShares(ownerId, studyId);
  try {
    const model = notesPage.notesModel(ownerId, studyId, ownStudy(ownerId, studyId));
    return { shares: notesPage.describeShares(list, model), counts: notesPage.shareCounts(model) };
  } catch { return { shares: list, counts: null }; }
}

// The Message a new share sends (fixed wording) and the links that go under it: the
// study first, then the Study Notes when any are shared.
function shareMessage(topic, id, withNotes) {
  const name = '“' + String(topic || 'a study').trim() + '”';
  const link = { href: studyUrl(id), label: 'Read the study' };
  return withNotes ? {
    text: 'I’ve shared my study on ' + name + ' with you, along with my Study Notes on it. You can read them here:\n' +
      '(They’re read-only. I can stop sharing at any time.)',
    link, link2: { href: shareUrl(id), label: 'Open Study Notes' },
  } : {
    text: 'I’ve shared my study on ' + name + ' with you. You can read it here:\n' +
      '(It’s read-only. I can stop sharing at any time.)',
    link,
  };
}

// One page for every "no": never says whose, or what, or why.
function notShared(req, res, study) {
  if (study) notesPage.messagePage(req, res, 404, 'This study is no longer shared with you.', 'Shared study');
  else notesPage.messagePage(req, res, 404, 'These Study Notes are no longer shared with you.');
}
// Looks up the recipient's share; answers the request itself (and returns null)
// when there isn't one or the store can't be read. study: for the study's own page.
function recipientShare(req, res, json, study) {
  let got;
  try { got = shareForRecipient(req.params.shareId, req.session.userId); }
  catch {
    if (json) { unavailable(res); return null; }
    notesPage.messagePage(req, res, 500, 'Shared Study Notes are unavailable right now. Please try again later.');
    return null;
  }
  if (!got) {
    if (json) res.status(404).json({ success: false, error: 'These Study Notes are no longer shared with you.' });
    else notShared(req, res, study);
    return null;
  }
  return got;
}

// ═══ Owner ═══════════════════════════════════════════════════════════════════

// ─── GET /api/study-shares/members ────────────────────────────────────────────
// Who the owner can share with: active members other than themselves, by name.
router.get('/api/study-shares/members', requireAuth, gate, (req, res) => {
  let users;
  try { users = readUsers(); } catch { return unavailable(res); }
  const members = users
    .filter(u => u && u.id !== req.session.userId && u.fullName && isActive(u))
    .map(u => ({ id: u.id, fullName: u.fullName }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
  res.json({ success: true, members });
});

// ═══ Recipient: "Shared with me" (declared before the /:studyId routes) ══════

// ─── GET /api/study-shares/with-me ────────────────────────────────────────────
router.get('/api/study-shares/with-me', requireAuth, (req, res) => {
  const userId = req.session.userId;
  let list;
  try { list = sharesStore.read().filter(s => s && s.recipientId === userId && s.hiddenByRecipient !== true); }
  catch { return unavailable(res); }
  const out = [];
  list.forEach(s => {
    let got;
    try { got = shareForRecipient(s.id, userId); } catch { got = null; }
    if (!got) return;
    const parts = partsFor(got.share, got.study);
    out.push({
      id: s.id,
      topic: got.study.topic || 'Untitled study',
      ownerName: got.owner.fullName || 'A member',
      sharedAt: s.createdAt || null,
      parts,
      studyUrl: studyUrl(s.id),
      notesUrl: parts.length ? shareUrl(s.id) : null,
      copyId: copyId(userId, got.study),
    });
  });
  out.sort((a, b) => (Date.parse(b.sharedAt) || 0) - (Date.parse(a.sharedAt) || 0));
  res.json({ success: true, shares: out });
});

// ─── POST /api/study-shares/with-me/:shareId/copy ────────────────────────────
// "Save to my Library": the member's own copy of the study shared with them, saved
// once. The share is looked up by id AND the session's userId, as everywhere here.
// Not a study they generated: nothing is counted or logged.
router.post('/api/study-shares/with-me/:shareId/copy', requireAuth, writeLimiter, (req, res) => {
  let got, r;
  try { got = shareForRecipient(req.params.shareId, req.session.userId); }
  catch { return unavailable(res); }
  if (!got) return res.status(404).json({ success: false, error: 'This study is no longer shared with you.' });
  try { r = saveCopy(req.session.userId, got); }
  catch (err) {
    console.error('[study-shares] copy:', err.message);
    return res.status(500).json({ success: false, error: 'The study couldn’t be saved. Please try again.' });
  }
  res.json({ success: true, studyId: r.id, already: r.already });
});

// ─── PUT /api/study-shares/with-me/:shareId/hide ─────────────────────────────
// "Remove from my list": the share itself stays (it's the owner's to stop).
router.put('/api/study-shares/with-me/:shareId/hide', requireAuth, writeLimiter, async (req, res) => {
  const userId = req.session.userId;
  let r;
  try {
    r = await sharesStore.update(list => {
      const s = list.find(x => x && x.id === req.params.shareId && x.recipientId === userId);
      if (!s) return { changed: false, found: false };
      if (s.hiddenByRecipient === true) return { changed: false, found: true };
      s.hiddenByRecipient = true;
      return { changed: true, found: true };
    });
  } catch (err) {
    console.error('[study-shares] hide:', err.message);
    return unavailable(res);
  }
  if (!r.found) return res.status(404).json({ success: false, error: 'That is no longer in your list.' });
  res.json({ success: true });
});

// ═══ Owner, per study ════════════════════════════════════════════════════════

// ─── GET /api/study-shares/:studyId ───────────────────────────────────────────
// Not gated: an owner can always see and stop their shares.
router.get('/api/study-shares/:studyId', requireAuth, (req, res) => {
  if (!ownStudy(req.session.userId, req.params.studyId)) return res.status(404).json({ success: false, error: 'Study not found.' });
  let view;
  try { view = ownerView(req.session.userId, req.params.studyId); } catch { return unavailable(res); }
  res.json({ success: true, shares: view.shares, counts: view.counts });
});

// ─── POST /api/study-shares/:studyId ──────────────────────────────────────────
// Body: { recipientId, parts: { recaps, points, notes, teaching } }, each true or
// false; all false shares the study alone. Sharing with
// someone already shared with changes what's shared instead (no second share).
router.post('/api/study-shares/:studyId', requireAuth, gate, writeLimiter, async (req, res) => {
  const ownerId = req.session.userId;
  const studyId = req.params.studyId;
  const b = req.body || {};
  const parts = cleanParts(b.parts);
  if (!parts) return res.status(400).json({ success: false, error: 'Choose what to share.' });
  const study = ownStudy(ownerId, studyId);
  if (!study) return res.status(404).json({ success: false, error: 'Only your own studies can be shared.' });
  if (study.sharedCopy) return res.status(403).json({ success: false, error: privateCopyText(study) });
  if (typeof b.recipientId !== 'string' || !b.recipientId) return res.status(400).json({ success: false, error: 'Choose a member to share with.' });
  if (b.recipientId === ownerId) return res.status(400).json({ success: false, error: 'You can’t share with yourself.' });
  let users;
  try { users = readUsers(); } catch { return unavailable(res); }
  const recipient = users.find(u => u && u.id === b.recipientId);
  if (!isActive(recipient) || !recipient.fullName) return res.status(404).json({ success: false, error: 'That member can’t be found.' });

  let mine;
  try { mine = sharesStore.read().filter(s => s && s.ownerId === ownerId && s.studyId === studyId); }
  catch { return unavailable(res); }
  const existing = mine.find(s => s.recipientId === recipient.id);
  if (!existing && mine.length >= PER_STUDY) return res.status(400).json({ success: false, error: `This study is already shared with ${PER_STUDY} people, which is the most for one study.` });
  if (!existing) {
    let ok;
    try { ok = await takeNewShare(ownerId); }
    catch (err) { console.error('[study-shares] usage:', err.message); return unavailable(res); }
    if (!ok) return res.status(429).json({ success: false, error: 'No more new shares can be made today. Please try again tomorrow.' });
  }

  const now = new Date().toISOString();
  let r;
  try {
    r = await sharesStore.update(list => {
      const mine = list.filter(s => s && s.ownerId === ownerId && s.studyId === studyId);
      const same = mine.find(s => s.recipientId === recipient.id);
      if (same) {
        same.parts = parts;
        same.updatedAt = now;
        return { changed: true, id: same.id, created: false };
      }
      if (mine.length >= PER_STUDY) return { changed: false, full: true };
      const share = { id: randomUUID(), ownerId, recipientId: recipient.id, studyId, parts, createdAt: now, updatedAt: now, hiddenByRecipient: false };
      list.push(share);
      return { changed: true, id: share.id, created: true };
    });
  } catch (err) {
    console.error('[study-shares] share:', err.message);
    return unavailable(res);
  }
  if (r.full) return res.status(400).json({ success: false, error: `This study is already shared with ${PER_STUDY} people, which is the most for one study.` });

  // A new share: a Message from the owner, in their 1:1 thread, with the link.
  // The share stands whether or not the message can be sent. Re-sharing (a
  // change of parts) sends nothing.
  let messageSent = null;
  if (r.created) {
    try {
      const m = shareMessage(study.topic, r.id, partsFor({ ownerId, parts }, study).length > 0);
      await messages.sendAs(req.app, Object.assign({ from: ownerId, to: recipient.id }, m));
      messageSent = true;
    } catch (err) {
      console.error('[study-shares] share message:', err.message);
      messageSent = false;
    }
  }
  let list;
  try { list = ownerView(ownerId, studyId).shares; } catch { list = null; }
  res.json({ success: true, created: r.created, messageSent, share: list ? list.find(s => s.id === r.id) : { id: r.id, url: studyUrl(r.id) }, shares: list });
});

// ─── PUT /api/study-shares/:studyId/:shareId ──────────────────────────────────
// "Change what's shared". Body: { parts }.
router.put('/api/study-shares/:studyId/:shareId', requireAuth, gate, writeLimiter, async (req, res) => {
  const ownerId = req.session.userId;
  const parts = cleanParts(req.body && req.body.parts);
  if (!parts) return res.status(400).json({ success: false, error: 'Choose what to share.' });
  let r;
  try {
    r = await sharesStore.update(list => {
      const s = list.find(x => x && x.id === req.params.shareId && x.ownerId === ownerId && x.studyId === req.params.studyId);
      if (!s) return { changed: false, found: false };
      s.parts = parts;
      s.updatedAt = new Date().toISOString();
      return { changed: true, found: true };
    });
  } catch (err) {
    console.error('[study-shares] change:', err.message);
    return unavailable(res);
  }
  if (!r.found) return res.status(404).json({ success: false, error: 'That share is no longer here.' });
  let list;
  try { list = ownerView(ownerId, req.params.studyId).shares; } catch { list = null; }
  res.json({ success: true, shares: list });
});

// ─── DELETE /api/study-shares/:studyId/:shareId ───────────────────────────────
// "Stop sharing". Not gated. The record is deleted; nothing is left of it.
router.delete('/api/study-shares/:studyId/:shareId', requireAuth, writeLimiter, async (req, res) => {
  const ownerId = req.session.userId;
  let r;
  try {
    r = await sharesStore.update(list => {
      const i = list.findIndex(x => x && x.id === req.params.shareId && x.ownerId === ownerId && x.studyId === req.params.studyId);
      if (i === -1) return { changed: false, found: false };
      list.splice(i, 1);
      return { changed: true, found: true };
    });
  } catch (err) {
    console.error('[study-shares] stop:', err.message);
    return unavailable(res);
  }
  if (!r.found) return res.status(404).json({ success: false, error: 'That share is no longer here.' });
  let list;
  try { list = ownerView(ownerId, req.params.studyId).shares; } catch { list = null; }
  res.json({ success: true, shares: list });
});

// ─── GET /study-notes/:studyId/preview?parts=recaps,points,notes,teaching ─────
// The owner's own notes exactly as a share with those parts shows them: the
// same read-only boot the recipient gets.
router.get('/study-notes/:studyId/preview', requireAuth, (req, res) => {
  if (teacher.memberGated(req)) return res.redirect('/pricing?from=teacher');
  const userId = req.session.userId;
  const study  = ownStudy(userId, req.params.studyId);
  if (!study) return notesPage.messagePage(req, res, 404, 'Only Study Notes on your own studies can be shared.');
  const want = String(req.query.parts || '').split(',');
  const parts = {};
  PARTS.forEach(k => { parts[k] = want.includes(k); });
  if (!PARTS.some(k => parts[k])) return notesPage.messagePage(req, res, 400, 'Tick at least one part to see a preview.');
  let model, owner;
  try {
    model = notesPage.notesModel(userId, study.id, study);
    owner = readUsers().find(u => u.id === userId);
  } catch {
    return notesPage.messagePage(req, res, 500, 'Study Notes are unavailable right now. Please try again later.');
  }
  const ownerName = (owner && owner.fullName) || 'You';
  const boot = notesPage.sharedBoot(model, parts, {
    study, ownerName, preview: true,
    foldKey: 'preview_' + study.id,
    teachingUrl: '/api/study-notes/' + encodeURIComponent(study.id) + '/teaching',
    openHref: '/library?open=' + encodeURIComponent(study.id),
  });
  notesPage.renderNotesPage(req, res, {
    boot,
    sub: 'Notes by ' + ownerName,
    readHref: boot.openHref,
    banner: 'Preview: this is what the member you share with will see. Nothing on this page can be changed.',
    tools: `<a class="sn-link" href="/study-notes/${escapeHtml(encodeURIComponent(study.id))}">Back to your Study Notes</a>`,
  });
});

// ═══ "Discuss this" ══════════════════════════════════════════════════════════
// The owner and a share's recipient talk over one item of the shared Study Notes
// in their own Messages thread. The client names the item only by kind and id;
// the server finds it in the owner's stored notes, checks it is shared with the
// other person, and builds the quote and the link itself.
//   item: { kind: 'section' | 'recap' | 'point' | 'note', section?, id? }
//   scope: { shareId } (the recipient) or { studyId } (the owner)

const DISCUSS_MAX = 2000;
const MARKER_RE = /\{\{\s*verse\s*:\s*([^}]+?)\s*\}\}/gi;
const OTHER_MARKER_RE = /\{\{\s*[a-z]+\s*:\s*([^}|]+?)(?:\|[^}]*)?\s*\}\}/gi;
// Plain text for a quote: a verse marker becomes its reference in brackets (never
// verse text), other markers their plain name, markdown marks dropped.
function plainQuote(text, max) {
  let s = String(text || '')
    .replace(MARKER_RE, '($1)')
    .replace(OTHER_MARKER_RE, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  max = max || 300;
  if (s.length > max) s = s.slice(0, max - 1).replace(/\s+\S*$/, '').trimEnd() + '…';
  return s;
}
const PART1 = 'From Part 1 (the opposing view)';

// The item in the owner's Study Notes: { key, label, quote, needs } or null.
// needs: the part that must be shared for the other person to have it.
function findItem(model, study, item) {
  if (!item || typeof item !== 'object') return null;
  const n = Number.isInteger(item.section) ? item.section : null;
  const secTitle = num => { const s = model.sections.find(x => x.n === num); return s ? s.title : null; };
  const part1 = num => teacher.partOf(study, num) === 1;
  if (item.kind === 'section') {
    const title = n === null ? null : secTitle(n);
    if (title === null) return null;
    return { key: 's' + n, label: 'Section · ' + title + (part1(n) ? ' · ' + PART1 : ''), quote: '', needs: n === 0 ? 'teaching' : null };
  }
  if (item.kind === 'recap') {
    const rec = n !== null && model.recaps.find(r => r && r.section === n);
    const title = n === null ? null : secTitle(n);
    if (!rec || title === null) return null;
    return { key: 'k' + n, label: 'Key points · ' + title + (part1(n) ? ' · ' + PART1 : ''), quote: plainQuote((rec.lines || []).map(l => '• ' + l).join(' ')), needs: 'recaps' };
  }
  if (item.kind === 'point') {
    const p = typeof item.id === 'string' && model.points.find(x => x && x.id === item.id);
    if (!p) return null;
    const title = Number.isInteger(p.section) ? secTitle(p.section) : null;
    return { key: 'p' + p.id, label: 'Saved point · ' + (title || 'Other points') + (p.part1 === true ? ' · ' + PART1 : ''), quote: plainQuote(p.text), needs: 'points' };
  }
  if (item.kind === 'note') {
    const note = typeof item.id === 'string' && model.notes.find(x => x && x.id === item.id);
    if (!note) return null;
    const title = Number.isInteger(note.section) ? secTitle(note.section) : null;
    // The member's own words; a highlighted passage is not quoted (it can hold verse text).
    const words = plainQuote(note.content || note.question || '') || '(a note on a highlighted passage)';
    return { key: 'n' + note.id, label: 'Note · ' + (title || 'The study'), quote: words, needs: 'notes' };
  }
  return null;
}
// A section needs no part of its own, but Study Notes must be shared at all.
function hasPart(share, needs) {
  const parts = (share && share.parts) || {};
  return needs ? !!parts[needs] : PARTS.some(k => parts[k]);
}

// Works out who is discussing what with whom. Answers the request itself (and
// returns null) on any "no".
function resolveDiscuss(req, res, q) {
  const me = req.session.userId;
  const gone = () => res.status(404).json({ success: false, error: 'These Study Notes are no longer shared with you.' });
  let study, ownerId, eligible, role;
  try {
    if (typeof q.shareId === 'string' && q.shareId) {
      const got = shareForRecipient(q.shareId, me);
      if (!got) { gone(); return null; }
      role = 'recipient'; study = got.study; ownerId = got.share.ownerId;
      eligible = [{ share: got.share, toId: ownerId, name: got.owner.fullName || 'A member' }];
    } else if (typeof q.studyId === 'string' && q.studyId) {
      study = ownStudy(me, q.studyId);
      if (!study) { res.status(404).json({ success: false, error: 'Study not found.' }); return null; }
      role = 'owner'; ownerId = me;
      const users = readUsers();
      eligible = sharesStore.read()
        .filter(s => s && s.ownerId === me && s.studyId === study.id)
        .map(s => ({ share: s, toId: s.recipientId, user: users.find(u => u.id === s.recipientId) }))
        .filter(x => isActive(x.user))
        .map(x => ({ share: x.share, toId: x.toId, name: x.user.fullName || 'A member' }));
      if (!eligible.length) { res.status(400).json({ success: false, error: 'These Study Notes aren’t shared with anyone now.' }); return null; }
    } else {
      res.status(400).json({ success: false, error: 'Nothing to discuss.' });
      return null;
    }
  } catch {
    unavailable(res);
    return null;
  }
  let model;
  try { model = notesPage.notesModel(ownerId, study.id, study); }
  catch { unavailable(res); return null; }
  const found = findItem(model, study, q.item);
  if (!found) { res.status(404).json({ success: false, error: 'That is no longer in these Study Notes.' }); return null; }
  eligible = eligible.filter(x => hasPart(x.share, found.needs));
  if (!eligible.length) {
    if (role === 'recipient') gone();
    else res.status(400).json({ success: false, error: 'That part isn’t shared with anyone.' });
    return null;
  }
  return { role, study, found, eligible };
}
function itemFrom(v) {
  if (!v || typeof v !== 'object') return null;
  const n = parseInt(v.section, 10);
  return { kind: String(v.kind || ''), section: Number.isInteger(n) ? n : null, id: typeof v.id === 'string' ? v.id : null };
}

// ─── GET /api/study-notes/discuss/preview ─────────────────────────────────────
// ?shareId= | ?studyId=, &kind= &section= &id=  →  { label, quote, to: [{ id, name }] }
router.get('/api/study-notes/discuss/preview', requireAuth, (req, res) => {
  const q = req.query || {};
  const d = resolveDiscuss(req, res, { shareId: q.shareId, studyId: q.studyId, item: itemFrom(q) });
  if (!d) return;
  res.json({ success: true, label: d.found.label, quote: d.found.quote, to: d.eligible.map(x => ({ id: x.share.id, name: x.name })) });
});

// ─── POST /api/study-notes/discuss ────────────────────────────────────────────
// Body: { shareId | studyId, item, text, to? (a share id, when the owner has
// shared with several) }. Sent as the member, in the 1:1 thread with the other
// person, with the quote block and a link to the item in THEIR own view.
router.post('/api/study-notes/discuss', requireAuth, writeLimiter, async (req, res) => {
  const b = req.body || {};
  const text = typeof b.text === 'string' ? b.text.replace(/\r\n?/g, '\n').trim() : '';
  if (!text) return res.status(400).json({ success: false, error: 'Write a message first.' });
  if (text.length > DISCUSS_MAX) return res.status(400).json({ success: false, error: 'That message is too long. Please shorten it.' });
  const d = resolveDiscuss(req, res, { shareId: b.shareId, studyId: b.studyId, item: itemFrom(b.item) });
  if (!d) return;
  let target;
  if (d.role === 'recipient') target = d.eligible[0];
  else if (typeof b.to === 'string' && b.to) target = d.eligible.find(x => x.share.id === b.to);
  else if (d.eligible.length === 1) target = d.eligible[0];
  if (!target) return res.status(400).json({ success: false, error: d.role === 'owner' && b.to ? 'That part isn’t shared with them now.' : 'Choose who to send this to.' });
  // The link opens the RECEIVING person's own view at the item.
  const href = (d.role === 'recipient'
    ? '/study-notes/' + encodeURIComponent(d.study.id)
    : shareUrl(target.share.id)) + '#item=' + d.found.key;
  let sent;
  try {
    sent = await messages.sendAs(req.app, {
      from: req.session.userId, to: target.toId, text,
      quote: { label: d.found.label, text: d.found.quote },
      link:  { href, label: 'Open in Study Notes' },
    });
  } catch (err) {
    console.error('[study-shares] discuss:', err.message);
    return res.status(500).json({ success: false, error: 'Messages are unavailable right now. Nothing was sent.' });
  }
  res.json({ success: true, name: target.name, threadId: sent.threadId });
});

// ═══ Recipient pages ═════════════════════════════════════════════════════════
// Not gated: viewing a share is read only and makes no AI calls, so a free
// member can read what's shared with them.

// ─── GET /study-notes/shared/:shareId ─────────────────────────────────────────
router.get('/study-notes/shared/:shareId', requireAuth, (req, res) => {
  const got = recipientShare(req, res, false);
  if (!got) return;
  const { share, study, owner } = got;
  // The study alone: there are no notes to show.
  if (!PARTS.some(k => share.parts && share.parts[k])) return res.redirect(studyUrl(share.id));
  let model;
  try { model = notesPage.notesModel(share.ownerId, study.id, study); }
  catch {
    return notesPage.messagePage(req, res, 500, 'Shared Study Notes are unavailable right now. Please try again later.');
  }
  const base = shareUrl(share.id);
  const ownerName = owner.fullName || 'A member';
  const boot = notesPage.sharedBoot(model, share.parts || {}, {
    study, ownerName,
    foldKey: 'shared_' + share.id,
    shareId: share.id,
    teachingUrl: '/api' + base + '/teaching',
    openHref: base + '/study',
  });
  notesPage.renderNotesPage(req, res, {
    boot,
    sub: 'Notes by ' + ownerName,
    readHref: boot.openHref,
  });
});

// ─── GET /api/study-notes/shared/:shareId/teaching ────────────────────────────
// The owner's teaching, only while Full teaching is ticked (checked every time).
router.get('/api/study-notes/shared/:shareId/teaching', requireAuth, (req, res) => {
  const got = recipientShare(req, res, true);
  if (!got) return;
  if (!(got.share.parts && got.share.parts.teaching)) return res.status(404).json({ success: false, error: 'These Study Notes are no longer shared with you.' });
  let lessons;
  try { lessons = notesPage.lessonsFor(got.share.ownerId, got.study.id); }
  catch { return res.status(500).json({ success: false, error: 'The teaching is unavailable right now.' }); }
  notesPage.sendTeaching(res, lessons, req.query);
});

// ─── GET /study-notes/shared/:shareId/study ───────────────────────────────────
// The study's text, read only: no notepad, no highlight tools, no Teacher, no
// bookmark, no Mark complete. The stored text already holds its verse text.
router.get('/study-notes/shared/:shareId/study', requireAuth, (req, res) => {
  const got = recipientShare(req, res, false, true);
  if (!got) return;
  const { share, study, owner } = got;
  const base  = shareUrl(share.id);
  const notes = partsFor(share, study).length > 0;
  res.send(renderLayout({
    req, activeSection: 'library', title: study.topic || 'Study',
    content: `
    <div class="shared-study">
      <div class="page-header">
        <p class="teacher-topbar-label">Shared study</p>
        <h2 class="page-title">${escapeHtml(study.topic || 'Untitled study')}</h2>
        <span class="guide-type-badge-slot shared-study-type-badge" id="sharedStudyTypeBadge"></span>
        <span class="guide-reading-level-slot shared-study-reading-level" id="sharedStudyReadingLevel"></span>
        <span class="guide-length-slot shared-study-length" id="sharedStudyLength"></span>
        <p class="page-subtitle">Shared by ${escapeHtml(owner.fullName || 'a member')}${notes ? ' with their Study Notes' : ''}. Read only here: on your own copy you can take notes, highlight and use the Teacher.</p>
        <div id="sharedCopySlot"></div>
        <div class="shared-study-links">
          ${notes ? `<a class="sn-link" href="${escapeHtml(base)}">Open Study Notes</a>` : ''}
          <a class="sn-link" href="/library">Back to Library</a>
        </div>
      </div>
      <div id="sharedStudyBody" class="reading-body shared-study-body"></div>
    </div>`,
    scripts: `<script src="/js/study-badges.js?v=9"></script>
<script src="/js/render-markdown.js?v=2"></script>
<script src="/js/opposing-views.js?v=3"></script>
<script>window.SHARED_STUDY_BOOT = ${inlineJson({ shareId: share.id, copyId: copyId(req.session.userId, study), content: study.content || '', studyType: study.studyType || null, readingLevel: study.readingLevel || null })};</script>
<script src="/js/shared-copy.js?v=1"></script>
<script src="/js/shared-study.js?v=5"></script>`,
  }));
});

module.exports = router;
