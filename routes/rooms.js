const express        = require('express');
const fs             = require('fs');
const path           = require('path');
const { randomUUID } = require('crypto');
const { requireAuth, renderLayout, getIsAdmin } = require('./layout');
const { escapeHtml, inlineJson } = require('../lib/html');
const { logEvent } = require('../lib/usageLog');
const { getEntitlements } = require('../lib/entitlements');
const access = require('../lib/room-access');
const roomNumber = require('../lib/room-number');
const { roomRefusal } = require('../lib/study-shares');

const router     = express.Router();
const ROOMS_PATH = path.join(__dirname, '../data/rooms.json');
const USERS_PATH = path.join(__dirname, '../data/users.json');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function readRooms() {
  let rooms;
  try {
    if (!fs.existsSync(ROOMS_PATH)) return [];
    rooms = JSON.parse(fs.readFileSync(ROOMS_PATH, 'utf8'));
  } catch { return []; }
  // Every room needs its own id, separate from its number (lib/room-number.js).
  // Rooms saved without one get one, once.
  if (Array.isArray(rooms) && rooms.some(r => r && !r.id)) {
    rooms.forEach(r => { if (r && !r.id) r.id = randomUUID(); });
    try { writeRooms(rooms); } catch { /* given again next read */ }
  }
  return Array.isArray(rooms) ? rooms : [];
}

// A room by its id (addresses, API routes, live channels) or, for pages
// opened before rooms had ids, by its number, but only for someone already in
// that room. Anyone else gets "not found" whether or not the number exists, so
// these routes can't be used to test numbers around the wrong-guess limit
// (that is what POST /api/rooms/enter and /room/:ref are for). -1 if none.
function roomIndex(rooms, ref, userId) {
  const raw = String(ref == null ? '' : ref);
  const idx = rooms.findIndex(r => r && r.id === raw);
  if (idx !== -1) return idx;
  const num = roomNumber.normalize(raw);
  const byNum = num ? rooms.findIndex(r => r && r.code === num) : -1;
  return byNum !== -1 && access.inRoom(rooms[byNum], userId) ? byNum : -1;
}

function writeRooms(data) {
  fs.writeFileSync(ROOMS_PATH, JSON.stringify(data, null, 2));
}

function readUsers() {
  try {
    return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
  } catch { return []; }
}

function writeUsers(data) {
  fs.writeFileSync(USERS_PATH, JSON.stringify(data, null, 2));
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderMarkdown(text) {
  if (!text) return '';
  let html = text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/^#### (.+)$/gm, '<h5 class="guide-h5">$1</h5>')
    .replace(/^### (.+)$/gm,  '<h4 class="guide-h4">$1</h4>')
    .replace(/^## (.+)$/gm,   '<h3 class="guide-h3">$1</h3>')
    .replace(/^# (.+)$/gm,    '<h2 class="guide-h2">$1</h2>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g,     '<em>$1</em>')
    .replace(/^---$/gm,        '<hr class="guide-hr">')
    // Verse numbers (superscript digits in multi-verse quotations, lib/asv.js) →
    // the same <sup class="guide-vnum"> the client sanitizer builds. Runs only
    // after escaping, and emits nothing but fixed markup and plain ASCII digits.
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, run =>
      '<sup class="guide-vnum">' + run.split('').map(c => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join('') + ' </sup>');
  const lines = html.split('\n');
  const result = [];
  let inUl = false, inOl = false;
  for (const line of lines) {
    const ulM = line.match(/^[-*] (.+)/);
    const olM = line.match(/^\d+\. (.+)/);
    // Input was HTML-escaped above, so a markdown "> " quote line arrives as "&gt; ".
    const bqM = line.match(/^&gt; (.+)/);
    if (bqM) {
      if (inUl) { result.push('</ul>'); inUl = false; }
      if (inOl) { result.push('</ol>'); inOl = false; }
      result.push('<blockquote class="guide-bq">' + bqM[1] + '</blockquote>');
    } else if (ulM) {
      if (inOl) { result.push('</ol>'); inOl = false; }
      if (!inUl) { result.push('<ul class="guide-list">'); inUl = true; }
      result.push('<li>' + ulM[1] + '</li>');
    } else if (olM) {
      if (inUl) { result.push('</ul>'); inUl = false; }
      if (!inOl) { result.push('<ol class="guide-list guide-ol">'); inOl = true; }
      result.push('<li>' + olM[1] + '</li>');
    } else {
      if (inUl) { result.push('</ul>'); inUl = false; }
      if (inOl) { result.push('</ol>'); inOl = false; }
      const t = line.trim();
      if (!t) {
        result.push('<div class="guide-spacer"></div>');
      } else if (t.startsWith('<h') || t.startsWith('<hr')) {
        result.push(t);
      } else {
        result.push('<p class="guide-p">' + t + '</p>');
      }
    }
  }
  if (inUl) result.push('</ul>');
  if (inOl) result.push('</ol>');
  return result.join('\n');
}

// ─── GET /rooms ───────────────────────────────────────────────────────────────

router.get('/rooms', requireAuth, (req, res) => {
  const content = `
    <div class="page-header">
      <h2 class="page-title">Live Study Rooms</h2>
      <p class="page-subtitle">Join a shared study session or start one of your own.</p>
    </div>

    <div class="rooms-toolbar">
      <button class="btn-warm" id="startRoomBtn">Start a Shared Study</button>
    </div>

    <div class="rooms-notifications" id="roomsNotifications" style="display:none;">
      <h4 class="rooms-notif-heading">Invitations</h4>
      <ul class="rooms-notif-list" id="roomsNotifList"></ul>
    </div>

    <div class="rooms-list" id="roomsList">
      <p class="rooms-empty" id="roomsEmpty">No open rooms right now.</p>
    </div>

`;

  res.send(renderLayout({
    req,
    activeSection: 'rooms',
    tour:          'rooms',
    title:         'Live Study Rooms',
    content,
    scripts: `<script>window.USER_STUDY_LEVEL = ${inlineJson(((s) => (s === 'children' ? 'foundations' : s) || 'journeyman')(req.session.user && req.session.user.settings && req.session.user.settings.studyLevel))};</script><script src="/js/study-badges.js?v=9"></script><script src="/js/render-markdown.js?v=2"></script><script src="/js/enhance-further-studies.js?v=2"></script><script src="/js/rooms.js?v=9"></script><script src="/js/geo-map.js?v=4"></script><script src="/js/orig-words.js?v=2"></script><script src="/js/library.js?v=111"></script>`,
  }));
});

// ─── Entering a room by its number ───────────────────────────────────────────
// A signed-in member who gives a room's correct number enters it and is added
// to its members, so they don't need the number again. That works for open and
// private rooms, typed on the Rooms page or carried in a link. Not for someone
// the host removed: they need a new email invitation. Wrong numbers count
// towards the limit in lib/room-number.js. Returns { room } or { status, error }.
function enterByNumber(rooms, userId, userName, input, roomId) {
  if (roomNumber.lockedFor(userId)) return { status: 429, error: roomNumber.TOO_MANY_MSG };
  const num = roomNumber.normalize(input);
  let idx = num ? rooms.findIndex(r => r && r.code === num) : -1;
  if (idx !== -1 && roomId && rooms[idx].id !== roomId) idx = -1;
  if (idx === -1) {
    roomNumber.recordWrong(userId);
    return { status: 404, error: roomNumber.WRONG_NUMBER_MSG };
  }
  const room = rooms[idx];
  if (access.isRemoved(room, userId)) return { status: 403, error: access.PRIVATE_MSG };
  addMember(rooms, room, userId, userName);
  return { room };
}

// Add a member to a room (first time only, logged once).
function addMember(rooms, room, userId, userName) {
  if (!Array.isArray(room.members)) room.members = [];
  if (room.members.includes(userId)) return;
  room.members.push(userId);
  writeRooms(rooms);
  logEvent(userId, userName, 'room_joined', { roomId: room.id });
}

// A plain page with one message (wrong number, private room, too many tries).
function roomMessagePage(req, res, status, message, extraHtml, scripts) {
  return res.status(status).send(renderLayout({
    req,
    activeSection: 'rooms',
    title:         'Live Study Rooms',
    content: `
    <div class="page-header">
      <h2 class="page-title">Live Study Rooms</h2>
    </div>
    <p id="roomGateMsg" style="font-size:1.05rem;color:#5C1A28;margin:1rem 0 1.25rem;">${escHtml(message)}</p>
    ${extraHtml || ''}
    <a class="btn-warm" href="/rooms">Back to Live Rooms</a>`,
    scripts: scripts || '',
  }));
}

// POST /api/rooms/enter { number, roomId? } → { success, url } or { error }.
// With roomId (a locked room in the list), the number must be that room's.
router.post('/api/rooms/enter', requireAuth, (req, res) => {
  const rooms = readRooms();
  const userId = req.session.userId;
  const user = readUsers().find(u => u.id === userId);
  const roomId = req.body && typeof req.body.roomId === 'string' ? req.body.roomId : '';
  const r = enterByNumber(rooms, userId, user ? user.fullName : 'Unknown', req.body && req.body.number, roomId);
  if (r.error) return res.status(r.status).json({ success: false, error: r.error });
  res.json({ success: true, url: '/room/' + r.room.id });
});

// ─── GET /room/:ref ─────────────────────────────────────────────────────────
// :ref is the room's id (links from the Rooms list, notices, pages) or its
// number (links a host sends, "Join with code"). A number counts as entering
// it; the member is then sent on to the room's id address.

router.get('/room/:code', requireAuth, (req, res) => {
  const rooms  = readRooms();
  const ref    = String(req.params.code || '');
  const userId = req.session.userId;
  const users  = readUsers();
  const user   = users.find(u => u.id === userId);
  const userName = user ? user.fullName : 'Unknown';

  const byId = rooms.find(r => r && r.id === ref);
  if (!byId) {
    const r = enterByNumber(rooms, userId, userName, ref);
    if (r.error) return roomMessagePage(req, res, r.status, r.error);
    return res.redirect('/room/' + r.room.id);
  }
  const room = byId;
  const hostUser  = users.find(u => u.id === room.host);
  const hostEmail = hostUser ? hostUser.email : '';

  // A private room this member isn't in or invited to: ask for the number.
  // Nothing about the room (name, topic, study, chat, people) is shown.
  if (!access.canEnter(room, userId)) {
    const form = `
    <div style="display:flex;gap:0.5rem;max-width:420px;margin-bottom:0.75rem;">
      <input type="text" id="roomGateNumber" class="form-input" autocomplete="off" spellcheck="false" maxlength="20" aria-label="Room number" placeholder="Room number" style="flex:1;">
      <button type="button" id="roomGateBtn" class="btn-primary">Enter</button>
    </div>
    <p id="roomGateErr" role="alert" style="display:none;color:#8a2525;margin:0 0 1rem;"></p>`;
    const script = `<script>
    (function () {
      var input = document.getElementById('roomGateNumber'), btn = document.getElementById('roomGateBtn'), err = document.getElementById('roomGateErr');
      function go() {
        var n = input.value.trim(); if (!n) { input.focus(); return; }
        btn.disabled = true;
        fetch('/api/rooms/enter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number: n, roomId: ${inlineJson(room.id)} }) })
          .then(function (r) { return r.json(); })
          .then(function (d) { if (d.success) { window.location.href = d.url; return; } err.textContent = d.error || 'Not entered.'; err.style.display = 'block'; btn.disabled = false; })
          .catch(function (e) { err.textContent = e.message; err.style.display = 'block'; btn.disabled = false; });
      }
      btn.addEventListener('click', go);
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
      input.focus();
    })();
  </script>`;
    return roomMessagePage(req, res, 403, access.LOCKED_MSG, form, script);
  }

  addMember(rooms, room, userId, userName);

  // The number: everyone in an open room sees it (as before); in a private
  // room only the host does (People panel can replace it).
  const showNumber = !access.isPrivate(room) || room.host === userId;
  const numberHtml = showNumber
    ? `<span style="font-weight:600;color:#5C1A28;font-size:0.9rem;">Room number: <span id="roomNumberText">${escHtml(roomNumber.format(room.code))}</span></span>
          <button type="button" id="roomNumberCopy" data-number="${escHtml(room.code)}" onclick="(function(btn){navigator.clipboard.writeText(btn.getAttribute('data-number')).then(function(){var orig=btn.textContent;btn.textContent='Copied!';setTimeout(function(){btn.textContent=orig;},1500);});})(this)" style="background:transparent;border:1px solid #5C1A28;color:#5C1A28;border-radius:4px;padding:2px 8px;font-size:0.8rem;cursor:pointer;">Copy</button>`
    : '';

  const isPaused   = (room.status || 'active') === 'paused';
  const isRoomHost = room.host === userId;
  // In-room controls belong to the host alone. Admins manage rooms — pause,
  // resume, delete — from the Admin panel's Live Rooms tab, so an admin sitting
  // in someone else's room sees exactly what any other member sees rather than
  // host controls mixed into member UI. A paused room is no longer stuck for
  // want of a Resume button: the admin list offers Resume for any paused room.
  // Server-side authorisation on the pause/resume/delete endpoints is unchanged
  // and still accepts host || admin.
  const canControl = isRoomHost;

  if (isPaused && !canControl) {
    const levelLabel   = { foundations: 'Apprentice', journeyman: 'Journeyman', scholar: 'Scholar' }[room.studyLevel || 'journeyman'] || 'Journeyman';
    const topicText    = room.study && room.study.topic ? 'Currently studying: ' + escHtml(room.study.topic) : '';
    const studySection = room.study && room.study.content
      ? `<div id="roomGuideArea">
        <div class="guide-header-bar">
          <h3 id="roomGuideTitle">${escHtml(room.study.topic || '')}</h3>
          <span id="roomGuideBadge" class="guide-badge">${escHtml(room.study.translation || 'ASV')}</span>
        </div>
        ${room.study.author ? `<div id="roomGuideAuthor" style="font-size:0.85rem;color:#6B4226;font-style:italic;margin:0.15rem 0 0.35rem;">Shared by ${escHtml(room.study.author)}</div>` : ''}
        <div class="guide-font-toolbar" role="group" aria-label="Study text size">
          <button type="button" class="guide-font-btn guide-font-btn-sm" id="roomPausedFontDec" title="Smaller study text" aria-label="Smaller study text">A&#8722;</button>
          <button type="button" class="guide-font-btn guide-font-btn-md" id="roomPausedFontReset" title="Default study text" aria-label="Default study text">A</button>
          <button type="button" class="guide-font-btn guide-font-btn-lg" id="roomPausedFontInc" title="Larger study text" aria-label="Larger study text">A+</button>
        </div>
        <div id="roomGuideBody" class="guide-body">${renderMarkdown(room.study.content)}</div>
      </div>` : '';

    return res.send(renderLayout({
      req,
      activeSection: 'rooms',
      title:         room.name,
      content: `
    <div class="room-page" id="roomPage" style="padding-right:340px;">

      <div class="room-header">
        <h2 class="room-title">${escHtml(room.name)}</h2>
        <div class="room-meta">
          <span>Host: ${escHtml(room.hostName)}</span>
          <span style="background:#A0845C;color:#fff;border-radius:4px;padding:2px 10px;font-size:0.8rem;margin-left:0.5rem;">${levelLabel}</span>
        </div>
        <div style="margin-top:0.5rem;">${numberHtml}</div>
        <div style="font-style:italic;color:#5C1A28;font-size:0.95rem;margin-top:0.25rem;">${topicText}</div>
      </div>

      <div style="background:#f5ede0;border:1px solid #c4a882;border-left:4px solid #A0845C;border-radius:8px;padding:1rem 1.25rem;margin-bottom:1.5rem;">
        <div style="font-weight:700;color:#5C1A28;font-size:0.97rem;margin-bottom:0.2rem;">Room Paused</div>
        <div style="font-size:0.88rem;color:#6b5030;line-height:1.5;">This study session has been paused by the host. You are in read-only mode &mdash; all interactions are disabled until the host resumes.</div>
      </div>

      ${studySection}

    </div>

    <div style="position:fixed;right:0;top:0;width:320px;height:100vh;background:#f5ede0;border-left:1px solid #c4a882;display:flex;flex-direction:column;padding:1rem;box-sizing:border-box;z-index:100;">
      <div style="font-weight:600;font-size:0.9rem;color:#5C1A28;margin-bottom:0.75rem;">Room Chat <span style="font-weight:400;color:#6B4226;font-size:0.8rem;">(paused)</span></div>
      <div id="roomChatMessages" style="flex:1;overflow-y:auto;border:1px solid #c4a882;border-radius:8px;padding:0.75rem;background:#fff;margin-bottom:0.75rem;"></div>
      <div style="text-align:center;padding:0.5rem 0;font-size:0.85rem;color:#6B4226;font-style:italic;">Chat is paused</div>
    </div>`,
      scripts: `
  <script>
    window.ROOM_CODE    = ${inlineJson(room.id)};
    window.CURRENT_USER = ${inlineJson({ id: userId, name: userName, email: user ? user.email : '' })};
    window.ROOM_CHAT    = ${inlineJson(room.chat || [])};
  </script>
  <script>
    (function () {
      var socket = io();
      function joinRoom() {
        // Paused view carries identity too, so a paused occupant is deduped by
        // userId and named correctly in active members' live list. This stripped
        // view renders no members UI itself, so it only sends presence, never
        // consumes it.
        socket.emit('join-room', { roomCode: window.ROOM_CODE, name: window.CURRENT_USER ? window.CURRENT_USER.name : '', userId: window.CURRENT_USER ? window.CURRENT_USER.id : '' });
      }
      joinRoom();
      socket.on('connect', function () { joinRoom(); });
      socket.on('room-resumed', function () {
        var toast = document.createElement('div');
        toast.className = 'toast-msg';
        toast.textContent = 'Room resumed — reloading…';
        document.body.appendChild(toast);
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { toast.classList.add('visible'); });
        });
        setTimeout(function () { window.location.reload(); }, 2000);
      });
      socket.on('room-removed', function () { window.location.href = '/rooms'; });
      socket.on('room-closed', function () {
        var toast = document.createElement('div');
        toast.className = 'toast-msg';
        toast.textContent = 'The host has ended this study. Redirecting…';
        document.body.appendChild(toast);
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { toast.classList.add('visible'); });
        });
        setTimeout(function () { window.location.href = '/rooms'; }, 2000);
      });
      var chat = window.ROOM_CHAT || [];
      var container = document.getElementById('roomChatMessages');
      if (container && chat.length) {
        chat.forEach(function (m) {
          // Paused view is a stripped-down read-only snapshot with no card
          // renderer loaded; skip shared-result records so they don't render as
          // "undefined: undefined". They reappear in full once the room resumes.
          if (m && m.type && m.type !== 'message') return;
          var div = document.createElement('div');
          div.style.cssText = 'padding:0.25rem 0;font-size:0.9rem;border-bottom:1px solid #e8d9b8;';
          var strong = document.createElement('strong');
          strong.textContent = m.senderName;
          div.appendChild(strong);
          div.appendChild(document.createTextNode(': ' + m.message));
          container.appendChild(div);
        });
        container.scrollTop = container.scrollHeight;
      }
    })();
  </script>
  <script src="/js/text-size.js?v=1"></script>
  <script>
    // The active room's text size setting (room.js), so it carries over.
    if (window.IronInkTextSize) {
      window.IronInkTextSize.attach({
        target: document.getElementById('roomGuideBody'), key: 'ironink_room_font_size',
        dec: 'roomPausedFontDec', reset: 'roomPausedFontReset', inc: 'roomPausedFontInc',
      });
    }
  </script>
  <script src="/js/study-badges.js?v=9"></script>
  <script src="/js/render-markdown.js?v=2"></script>
  <script src="/js/enhance-further-studies.js?v=2"></script>
  <script src="/js/geo-map.js?v=4"></script><script src="/js/orig-words.js?v=2"></script><script src="/js/library.js?v=111"></script>`,
    }));
  }

  const safeName = room.name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const content = `
    <div class="room-page" id="roomPage" style="padding-right:340px;">

      <div class="room-header">
        <h2 class="room-title" id="roomTitle">${safeName}</h2>
        <div class="room-meta">
          <span id="roomHostLabel">Host: ${room.hostName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span>
          <span style="background:#A0845C;color:#fff;border-radius:4px;padding:2px 10px;font-size:0.8rem;margin-left:0.5rem;">${{ foundations: 'Apprentice', journeyman: 'Journeyman', scholar: 'Scholar' }[room.studyLevel || 'journeyman'] || 'Journeyman'}</span>
          <span id="roomMembersLabel"></span>
        </div>
        <div style="margin-top:0.5rem;display:flex;align-items:center;gap:0.5rem;">
          ${numberHtml}
        </div>
        <div id="roomCurrentTopic" style="font-style:italic;color:#5C1A28;font-size:0.95rem;margin-top:0.25rem;">${room.study && room.study.topic ? 'Currently studying: ' + room.study.topic.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : ''}</div>
        <div id="roomMembersList" style="margin-top:0.5rem;">
          <span style="font-size:0.8rem;color:var(--text-muted);">In this room:</span>
          <span id="roomMembersBadges"></span>
        </div>
      </div>

      <div style="margin-bottom:0.25rem;">
        <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;">
          ${room.host === userId ? `<button id="roomLoadLibraryBtn" style="background:#5C1A28;color:#fff;border:none;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;">Load from Library</button>` : ''}
          ${room.host === userId ? `<button id="roomLoadCommunityBtn" style="background:#5C1A28;color:#fff;border:none;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;">Load from Community</button>` : ''}
          ${room.host === userId ? `<button id="roomNewStudyBtn" style="background:transparent;color:#5C1A28;border:1px solid #5C1A28;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;">Clear Study</button>` : ''}
        </div>
        ${room.host === userId ? `<div id="roomLibraryPanel" style="display:none;background:#f5ede0;border:1px solid #c4a882;border-radius:8px;padding:1rem;margin-top:0.75rem;max-height:300px;overflow-y:auto;"></div>` : ''}
        ${room.host === userId ? `<div id="roomCommunityPanel" style="display:none;background:#f5ede0;border:1px solid #c4a882;border-radius:8px;padding:1rem;margin-top:0.75rem;max-height:300px;overflow-y:auto;"></div>` : ''}
      </div>

      <hr style="border:none;border-top:1px solid #d4b896;margin:0.9rem 0 0.5rem;" />
      <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.1em;color:#6B4226;margin-bottom:0.6rem;font-family:'EB Garamond',Georgia,serif;">Room Functions</div>
      <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;margin-bottom:1.5rem;">
        <button id="roomExitBtn" style="background:transparent;color:#5C1A28;border:1px solid #5C1A28;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;">Exit Room</button>
        ${canControl ? `<button id="roomPauseBtn" style="background:#A0845C;color:#fff;border:none;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;">${(room.status || 'active') === 'paused' ? 'Resume Room' : 'Pause Room'}</button>` : ''}
        ${isRoomHost && access.isPrivate(room) ? `<button id="roomPeopleBtn" style="background:transparent;color:#5C1A28;border:1px solid #5C1A28;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;">People</button>` : ''}
        ${canControl ? `<button id="roomDeleteBtn" style="background:#5a0a0a;color:#fff;border:none;border-radius:6px;padding:0.5rem 0.85rem;font-size:0.88rem;cursor:pointer;font-family:'EB Garamond',Georgia,serif;letter-spacing:0.02em;opacity:0.85;">Delete Room</button>` : ''}
      </div>

      <div id="roomGuideArea" style="display:none;">
        <div class="guide-header-bar">
          <h3 id="roomGuideTitle"></h3>
          <span id="roomGuideBadge" class="guide-badge"></span>
        </div>
        <div id="roomGuideAuthor" style="display:none;font-size:0.85rem;color:#6B4226;font-style:italic;margin:0.15rem 0 0.35rem;"></div>
        <div class="guide-font-toolbar">
          <button class="guide-font-btn guide-font-btn-sm" id="roomFontDecBtn">A&#8722;</button>
          <button class="guide-font-btn guide-font-btn-md" id="roomFontResetBtn">A</button>
          <button class="guide-font-btn guide-font-btn-lg" id="roomFontIncBtn">A+</button>
        </div>
        <div id="roomGuideBody" class="guide-body"></div>
        <div class="guide-actions">
          <button id="roomSaveBtn" class="btn-primary">Save to My Library</button>
        </div>
      </div>

      <div id="roomPresence" class="room-presence"></div>

    </div>

    <div style="position:fixed;right:0;top:0;width:320px;height:100vh;background:#f5ede0;border-left:1px solid #c4a882;display:flex;flex-direction:column;padding:1rem;box-sizing:border-box;z-index:100;">
      <div style="font-weight:600;font-size:0.9rem;color:#5C1A28;margin-bottom:0.75rem;">Room Chat</div>
      <div id="roomChatMessages" style="flex:1;overflow-y:auto;border:1px solid #c4a882;border-radius:8px;padding:0.75rem;background:#fff;margin-bottom:0.75rem;"></div>
      <div style="display:flex;gap:0.5rem;">
        <input type="text" id="roomChatInput" placeholder="Say something to the room…" autocomplete="off" style="flex:1;padding:0.5rem 0.75rem;border:1px solid #c4a882;border-radius:6px;font-size:0.9rem;">
        <button id="roomChatBtn" style="background:#5C1A28;color:#fff;border:none;border-radius:6px;padding:0.5rem 1rem;cursor:pointer;font-size:0.9rem;">Send</button>
      </div>
    </div>`;

  res.send(renderLayout({
    req,
    activeSection: 'rooms',
    title:         room.name,
    content,
    scripts: `
  <script>
    window.ROOM_CODE    = ${inlineJson(room.id)};
    window.CURRENT_USER = ${inlineJson({ id: userId, name: userName, email: user ? user.email : '' })};
    window.ROOM_HOST    = ${inlineJson(hostEmail)};
    window.ROOM_STUDY       = ${room.study ? inlineJson(room.study) : 'null'};
    window.ROOM_CHAT        = ${inlineJson(room.chat || [])};
    window.IS_ADMIN         = ${getIsAdmin(req)};
  </script>
  <script src="/js/study-badges.js?v=9"></script>
  <script src="/js/render-markdown.js?v=2"></script>
  <script src="/js/enhance-further-studies.js?v=2"></script>
  <script src="/js/room.js?v=29"></script>${isRoomHost && access.isPrivate(room) ? '\n  <script src="/js/room-people.js?v=2"></script>' : ''}
  <script src="/js/geo-map.js?v=4"></script><script src="/js/orig-words.js?v=2"></script><script src="/js/library.js?v=111"></script>`,
  }));
});

// ─── POST /api/rooms/:code/save-study ────────────────────────────────────────

router.post('/api/rooms/:code/save-study', requireAuth, (req, res) => {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  const code  = idx === -1 ? '' : rooms[idx].id;   // the live channel

  if (idx === -1) return res.status(404).json({ success: false, error: 'Room not found.' });
  // Showing a study to the room is a host control: the host, or an admin who
  // may read the room (an uninvited admin never handles a private room's study).
  const isHostS = rooms[idx].host === req.session.userId;
  if (!isHostS && !(getIsAdmin(req) && access.canRead(rooms[idx], req.session.userId, true))) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }
  if (access.isPaused(rooms[idx])) return res.status(409).json({ success: false, error: access.PAUSED_MSG });

  const { topic, content, translation, author } = req.body;
  // Their copy of a study shared with them privately can't be shown to a room.
  let refused;
  try { refused = roomRefusal(req.session.userId, content); }
  catch { return res.status(503).json({ success: false, error: 'That study can’t be loaded right now. Please try again.' }); }
  if (refused) return res.status(403).json({ success: false, error: refused });
  const study = { topic: topic || '', content: content || '', translation: translation || '' };
  // Attribution is additive: only community-loaded studies pass an author, so a
  // library load writes the exact same three-field record as before.
  if (author) study.author = author;
  rooms[idx].study = study;
  writeRooms(rooms);

  res.json({ success: true });
});

// ─── Chat persistence ─────────────────────────────────────────────────────────

const CHAT_HISTORY_LIMIT = 100;

// Stable, unique-enough id for a chat record. Timestamp-based so records sort by
// creation; the random suffix guards against collisions inside the same ms.
// Nothing reads it yet — it exists so a future per-message delete has a handle
// without a second migration.
function makeChatId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Single choke point for appending to a room's chat history — used by both the
// typed-message HTTP endpoint below and the tooltip-broadcast socket handler in
// server.js. Keeping the read/push/cap/write here means the 100-entry cap and
// the on-disk shape can never drift between the two writers. Returns false if
// the room does not exist.
function appendChatEntry(ref, entry) {
  const rooms = readRooms();
  const idx   = rooms.findIndex(r => r && r.id === ref);
  if (idx === -1) return false;

  if (!Array.isArray(rooms[idx].chat)) rooms[idx].chat = [];
  rooms[idx].chat.push(entry);

  if (rooms[idx].chat.length > CHAT_HISTORY_LIMIT) {
    rooms[idx].chat = rooms[idx].chat.slice(-CHAT_HISTORY_LIMIT);
  }

  writeRooms(rooms);
  return true;
}

// ─── POST /api/rooms/:code/chat ──────────────────────────────────────────────

router.post('/api/rooms/:code/chat', requireAuth, (req, res) => {
  const { message, id } = req.body;
  if (!message || !String(message).trim()) {
    return res.status(400).json({ success: false, error: 'Message is required.' });
  }
  // Only members of the room may post, and the name shown is the account's,
  // never one sent by the browser. The member's id is saved with the line.
  const allRooms = readRooms();
  const room = allRooms[roomIndex(allRooms, req.params.code, req.session.userId)];
  if (!room) return res.status(404).json({ success: false, error: 'Room not found.' });
  if (!access.inRoom(room, req.session.userId) || !access.canEnter(room, req.session.userId)) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }
  if (access.isPaused(room)) return res.status(409).json({ success: false, error: access.PAUSED_MSG });
  const sender = readUsers().find(u => u.id === req.session.userId);

  // Accept a client-supplied id so the sender's optimistic echo, the live relay
  // to other members, and the persisted record all share one id — which is what
  // lets any of them be targeted for deletion. Fall back to a server id if the
  // client omitted it or sent something outside the makeChatId charset.
  const safeId = (typeof id === 'string' && /^[a-z0-9]{1,40}$/i.test(id)) ? id : makeChatId();

  const ok = appendChatEntry(room.id, {
    type:       'message',
    id:         safeId,
    senderId:   req.session.userId,
    senderName: (sender && sender.fullName) || 'Member',
    message:    String(message).trim(),
  });
  if (!ok) return res.status(404).json({ success: false, error: 'Room not found.' });

  res.json({ success: true });
});

// ─── DELETE /api/rooms/:code/chat/:id ────────────────────────────────────────
// Remove a single chat entry (typed message or shared tooltip card) by id.
// Authorized host || admin, matching the existing room-action convention.
// Legacy records written before ids existed cannot be targeted (they have no
// id); they age out of the 100-entry cap instead. No migration is performed.

router.delete('/api/rooms/:code/chat/:id', requireAuth, (req, res) => {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  const code  = idx === -1 ? '' : rooms[idx].id;   // the live channel

  if (idx === -1) return res.status(404).json({ success: false, error: 'Room not found.' });

  const isHost  = rooms[idx].host === req.session.userId;
  const isAdmin = getIsAdmin(req) && access.canRead(rooms[idx], req.session.userId, true);
  if (!isHost && !isAdmin) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }

  const targetId = req.params.id;
  const chat     = Array.isArray(rooms[idx].chat) ? rooms[idx].chat : [];
  const kept     = chat.filter(m => !(m && m.id === targetId));

  if (kept.length === chat.length) {
    return res.status(404).json({ success: false, error: 'Message not found.' });
  }

  rooms[idx].chat = kept;
  writeRooms(rooms);

  // Broadcast so the entry disappears for every member currently in the room,
  // not just the person who deleted it.
  const io = req.app.locals.io;
  if (io) io.to(code).emit('room-chat-deleted', { id: targetId });

  res.json({ success: true });
});

// ─── DELETE /api/rooms/:code/study ───────────────────────────────────────────

router.delete('/api/rooms/:code/study', requireAuth, (req, res) => {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  const code  = idx === -1 ? '' : rooms[idx].id;   // the live channel

  if (idx === -1) return res.status(404).json({ success: false, error: 'Room not found.' });
  // Same rule as pausing: the host or any admin. Nothing of the study is sent
  // back, so an uninvited admin can clear it without seeing it.
  if (rooms[idx].host !== req.session.userId && !getIsAdmin(req)) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }
  if (access.isPaused(rooms[idx])) return res.status(409).json({ success: false, error: access.PAUSED_MSG });

  rooms[idx].study = null;
  writeRooms(rooms);
  const io = req.app.locals.io;
  if (io) io.to(code).emit('room-clear-study');
  res.json({ success: true });
});

// ─── POST /api/rooms/create ───────────────────────────────────────────────────

router.post('/api/rooms/create', requireAuth, (req, res) => {
  const { name, visibility, inviteEmail, studyLevel } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ success: false, error: 'Room name is required.' });
  }

  const userId = req.session.userId;
  const users  = readUsers();
  const host   = users.find(u => u.id === userId);

  // ── Live Rooms host gate (dark unless BILLING_ENABLED=true) ─────────────────
  // Joining a room (GET /room/:code) is never gated — free members study
  // alongside others. Only HOSTING/CREATING is the paid action. When billing is
  // off, canHostLiveRooms is always true and this never fires.
  const ent = getEntitlements(host);
  if (ent.billingEnabled && !ent.canHostLiveRooms) {
    return res.status(402).json({ success: false, error: 'host_subscription_required', upgradeUrl: '/pricing' });
  }

  const rooms  = readRooms();

  let code;
  code = roomNumber.generate(c => rooms.some(r => r.code === c));

  const now  = new Date().toISOString();
  const room = {
    id:         randomUUID(),
    code,
    name:       String(name).trim(),
    host:       userId,
    hostName:   host ? host.fullName : 'Unknown',
    visibility:  visibility === 'private' ? 'private' : 'open',
    studyLevel:  ['foundations', 'journeyman', 'scholar'].includes(studyLevel) ? studyLevel : 'journeyman',
    members:     [userId],
    invited:     [],
    createdAt:   now,
    status:      'active',
    study:       null,
    chat:        [],
  };

  // The optional invite matches an account by email; the room keeps the
  // member's id (who may enter a private room), their record gets the notice.
  const inviteTo = inviteEmail && String(inviteEmail).trim()
    ? users.find(u => u.email && u.email.toLowerCase() === String(inviteEmail).trim().toLowerCase() && u.id !== userId)
    : null;
  if (inviteTo) room.invited.push(inviteTo.id);

  rooms.push(room);
  writeRooms(rooms);

  if (inviteTo) {
    const invitee = inviteTo;
    {
      if (!Array.isArray(invitee.notifications)) invitee.notifications = [];
      invitee.notifications.push({
        id:        randomUUID(),
        type:      'room_invite',
        from:      host ? host.fullName : 'Someone',
        roomId:    room.id,
        roomName:  room.name,
        createdAt: now,
        read:      false,
      });
      const idx = users.findIndex(u => u.id === invitee.id);
      users[idx] = invitee;
      writeUsers(users);
    }
  }

  res.json({ success: true, code, id: room.id });
});

// ─── GET /api/rooms/notifications ────────────────────────────────────────────

router.get('/api/rooms/notifications', requireAuth, (req, res) => {
  const users = readUsers();
  const user  = users.find(u => u.id === req.session.userId);
  // Room invitation notices link by the room's id, never its number (the
  // invited member is not in the room yet). Older notices saved the number:
  // it is looked up and replaced here, and dropped if the room has gone.
  const rooms = readRooms();
  const notifications = ((user && user.notifications) || []).map(n => {
    if (!n || n.type !== 'room_invite') return n;
    const room = rooms.find(r => r && (r.id === n.roomId || (n.roomCode && r.code === n.roomCode)));
    const out = Object.assign({}, n, { roomId: room ? room.id : null });
    delete out.roomCode;
    return out;
  });
  res.json({ success: true, notifications });
});

// ─── POST /api/rooms/notifications/read ──────────────────────────────────────

router.post('/api/rooms/notifications/read', requireAuth, (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ success: false, error: 'Notification id required.' });

  const users = readUsers();
  const idx   = users.findIndex(u => u.id === req.session.userId);
  if (idx === -1) return res.status(404).json({ success: false, error: 'User not found.' });

  const notif = (users[idx].notifications || []).find(n => n.id === id);
  if (notif) notif.read = true;
  writeUsers(users);

  res.json({ success: true });
});

// ─── DELETE /api/rooms/:code ──────────────────────────────────────────────────

router.delete('/api/rooms/:code', requireAuth, (req, res) => {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  const code  = idx === -1 ? '' : rooms[idx].id;   // the live channel

  if (idx === -1) return res.status(404).json({ success: false, error: 'Room not found.' });

  const room    = rooms[idx];
  const userId  = req.session.userId;
  const isHost  = room.host === userId;
  const isAdmin = getIsAdmin(req);

  if (!isHost && !isAdmin) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }

  rooms.splice(idx, 1);
  writeRooms(rooms);

  const io = req.app.locals.io;
  if (io) io.to(code).emit('room-closed', { roomId: code });

  res.json({ success: true });
});

// ─── PATCH /api/rooms/:code/pause ────────────────────────────────────────────

router.patch('/api/rooms/:code/pause', requireAuth, (req, res) => {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  const code  = idx === -1 ? '' : rooms[idx].id;   // the live channel

  if (idx === -1) return res.status(404).json({ success: false, error: 'Room not found.' });
  if (rooms[idx].host !== req.session.userId && !getIsAdmin(req)) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }

  rooms[idx].status = 'paused';
  writeRooms(rooms);

  const io = req.app.locals.io;
  if (io) io.to(code).emit('room-paused', { roomId: code });

  res.json({ success: true });
});

// ─── PATCH /api/rooms/:code/resume ───────────────────────────────────────────

router.patch('/api/rooms/:code/resume', requireAuth, (req, res) => {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  const code  = idx === -1 ? '' : rooms[idx].id;   // the live channel

  if (idx === -1) return res.status(404).json({ success: false, error: 'Room not found.' });
  if (rooms[idx].host !== req.session.userId && !getIsAdmin(req)) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }

  rooms[idx].status = 'active';
  writeRooms(rooms);

  const io = req.app.locals.io;
  if (io) io.to(code).emit('room-resumed', { roomId: code });

  res.json({ success: true });
});

// ─── GET /api/rooms/list ──────────────────────────────────────────────────────

router.get('/api/rooms/list', requireAuth, (req, res) => {
  const rooms = readRooms();
  const io    = req.app.locals.io;
  const userId  = req.session.userId;
  const isAdmin = getIsAdmin(req);
  // Every signed-in member sees every room. A private room they are not in
  // shows only its name, host and a lock (invited members go straight in):
  // never its number, topic, study, chat or people. Open rooms are as before.
  const roomsOut = rooms.map(room => {
    if (access.isPrivate(room) && !access.inRoom(room, userId)) {
      const invited = access.isInvited(room, userId);
      return { id: room.id, name: room.name, hostName: room.hostName, visibility: 'private', locked: !invited, invited };
    }
    const liveCount = io ? (io.sockets.adapter.rooms.get(room.id)?.size ?? 0) : 0;
    const out = Object.assign({}, room, { liveCount });
    delete out.invited; delete out.removed;
    if (!access.canRead(room, userId, isAdmin)) {
      delete out.chat; delete out.study; delete out.members;
    }
    return out;
  });
  res.json({ success: true, rooms: roomsOut });
});

// ─── GET /api/rooms/:code/members ────────────────────────────────────────────

router.get('/api/rooms/:code/members', requireAuth, (req, res) => {
  const rooms = readRooms();
  const room  = rooms[roomIndex(rooms, req.params.code, req.session.userId)];

  if (!room) return res.status(404).json({ success: false, error: 'Room not found.' });
  if (!access.canRead(room, req.session.userId, getIsAdmin(req))) {
    return res.status(403).json({ success: false, error: 'Not authorized.' });
  }

  const users   = readUsers();
  const members = (room.members || []).map(memberId => {
    const user = users.find(u => u.id === memberId);
    return {
      id:     memberId,
      name:   user ? user.fullName : 'Unknown',
      email:  user ? user.email : '',
      isHost: memberId === room.host,
    };
  });

  res.json({ success: true, members });
});

// ─── Private room people (host only) ─────────────────────────────────────────
// GET    /api/rooms/:code/people                 who is in it and who is invited
// POST   /api/rooms/:code/invite        {email}  invite a member (matched by account)
// POST   /api/rooms/:code/people/:id/remove      withdraw an invitation, or remove
//        someone: they lose access at once and their live connection leaves.

function hostRoom(req, res) {
  const rooms = readRooms();
  const idx   = roomIndex(rooms, req.params.code, req.session.userId);
  if (idx === -1) { res.status(404).json({ success: false, error: 'Room not found.' }); return null; }
  if (rooms[idx].host !== req.session.userId) { res.status(403).json({ success: false, error: 'Not authorized.' }); return null; }
  if (!access.isPrivate(rooms[idx])) { res.status(400).json({ success: false, error: 'Only private rooms have an invitation list.' }); return null; }
  return { rooms, idx, room: rooms[idx] };
}

function peopleOf(room, users) {
  const name = id => { const u = users.find(x => x.id === id); return u ? u.fullName : 'Former member'; };
  const inIt = (room.members || []).filter(id => id !== room.host);
  return {
    members: inIt.map(id => ({ id, name: name(id) })),
    invited: (room.invited || []).filter(id => id !== room.host && !inIt.includes(id)).map(id => ({ id, name: name(id) })),
  };
}

router.get('/api/rooms/:code/people', requireAuth, (req, res) => {
  const h = hostRoom(req, res); if (!h) return;
  res.json(Object.assign({ success: true }, peopleOf(h.room, readUsers())));
});

router.post('/api/rooms/:code/invite', requireAuth, (req, res) => {
  const h = hostRoom(req, res); if (!h) return;
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ success: false, error: 'Enter the member\'s email address.' });
  const users   = readUsers();
  const invitee = users.find(u => u.email && u.email.toLowerCase() === email);
  if (!invitee || invitee.isActive === false) return res.status(404).json({ success: false, error: 'No member has that email address.' });
  if (invitee.id === h.room.host) return res.status(400).json({ success: false, error: 'You are the host of this room.' });
  if (!Array.isArray(h.room.invited)) h.room.invited = [];
  if (access.inRoom(h.room, invitee.id) || h.room.invited.includes(invitee.id)) {
    return res.json(Object.assign({ success: true, already: true }, peopleOf(h.room, users)));
  }
  h.room.invited.push(invitee.id);
  // An email invitation is how someone removed gets back in.
  if (Array.isArray(h.room.removed)) h.room.removed = h.room.removed.filter(id => id !== invitee.id);
  writeRooms(h.rooms);
  const host = users.find(u => u.id === h.room.host);
  if (!Array.isArray(invitee.notifications)) invitee.notifications = [];
  invitee.notifications.push({
    id: randomUUID(), type: 'room_invite', from: host ? host.fullName : 'Someone',
    roomId: h.room.id, roomName: h.room.name, createdAt: new Date().toISOString(), read: false,
  });
  writeUsers(users);
  res.json(Object.assign({ success: true }, peopleOf(h.room, users)));
});

router.post('/api/rooms/:code/people/:id/remove', requireAuth, (req, res) => {
  const h = hostRoom(req, res); if (!h) return;
  const target = String(req.params.id || '');
  if (target === h.room.host) return res.status(400).json({ success: false, error: 'The host cannot be removed.' });
  const before = (h.room.members || []).length + (h.room.invited || []).length;
  h.room.members = (h.room.members || []).filter(id => id !== target);
  h.room.invited = (h.room.invited || []).filter(id => id !== target);
  if (h.room.members.length + h.room.invited.length === before) {
    return res.status(404).json({ success: false, error: 'That person is not in this room.' });
  }
  // The room number no longer lets them in; an email invitation does.
  if (!Array.isArray(h.room.removed)) h.room.removed = [];
  if (!h.room.removed.includes(target)) h.room.removed.push(target);
  writeRooms(h.rooms);
  // Their invitation notice for this room goes too.
  const users = readUsers();
  const u = users.find(x => x.id === target);
  if (u && Array.isArray(u.notifications)) {
    const n = u.notifications.length;
    u.notifications = u.notifications.filter(x => !(x && x.type === 'room_invite' && (x.roomId === h.room.id || x.roomCode === h.room.code)));
    if (u.notifications.length !== n) writeUsers(users);
  }
  require('../lib/live').removeFromRoom(req.app, h.room.id, target);
  res.json(Object.assign({ success: true }, peopleOf(h.room, users)));
});

// POST /api/rooms/:code/new-number (host, private rooms): replace the number.
// The old one stops working at once; everyone already in the room stays (the
// room's pages and live connection use its id, not its number).
router.post('/api/rooms/:code/new-number', requireAuth, (req, res) => {
  const h = hostRoom(req, res); if (!h) return;
  h.room.code = roomNumber.generate(c => h.rooms.some(r => r.code === c));
  writeRooms(h.rooms);
  res.json({ success: true, number: h.room.code, display: roomNumber.format(h.room.code) });
});

// Exposed so server.js's tooltip-broadcast socket handler can persist a shared
// result through the same choke point the typed-chat endpoint uses.
router.appendChatEntry = appendChatEntry;
router.makeChatId      = makeChatId;
// Exposed so server.js's live-presence helper can resolve a room's host (to mark
// isHost) when computing occupants from the socket adapter.
router.readRooms       = readRooms;

module.exports = router;
