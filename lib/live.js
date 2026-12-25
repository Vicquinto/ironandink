'use strict';
// ─── Live connections (Socket.IO): who is connected, and what they may do ────
// Every connection is identified from the member's signed-in session, the same
// session cookie the pages use (express-session, shared with Socket.IO through
// io.engine.use). The member's id, name and role come from their account
// record in data/users.json. Any id, name or role the browser sends is ignored.
//
// A connection is refused when there is no signed-in session, or the account
// is missing, suspended, or its password changed after this sign-in (the same
// rules as requireAuth in routes/layout.js). The account is checked again on
// every event, so a member suspended or deleted mid-connection is cut off at
// their next event even if a close was missed.
//
// Live Rooms follow the rules the pages already use (routes/rooms.js):
//   - a member may join a room's live channel only if they are in the room's
//     members list (opening /room/:code is what adds them);
//   - chat and shared tooltip cards: members of that room only;
//   - host controls (show a study, change the topic, clear the study): the
//     room's host or an admin.
// Messages are sent over HTTP (routes/messages.js, which already checks the
// two participants); live delivery goes to the sockets registered here for the
// recipient's id, which is now the id from the session, so nobody can register
// as someone else to receive their messages.

const fs   = require('fs');
const path = require('path');
const { isAdminRecord } = require('../routes/layout');
const access = require('./room-access');
const roomNumber = require('./room-number');
const { roomRefusal } = require('./study-shares');

const USERS_PATH = path.join(__dirname, '..', 'data', 'users.json');
const CHAT_ID_RE = /^[a-z0-9]{1,40}$/i;

function readUsers() {
  return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
}

// The account behind a session, or { reason } when there is none that may be
// used. Throws nothing.
function accountFor(sess) {
  if (!sess || !sess.userId) return { reason: 'signed-out' };
  let users;
  try { users = readUsers(); } catch { return { reason: 'unreadable' }; }
  const user = Array.isArray(users) ? users.find(u => u && u.id === sess.userId) : null;
  if (!user) return { reason: 'missing' };
  if (user.isActive === false) return { reason: 'suspended' };
  if (user.passwordChangedAt) {
    const changedAt = Date.parse(user.passwordChangedAt);
    if (!isNaN(changedAt) && !(sess.authAt >= changedAt)) return { reason: 'signed-out' };
  }
  return { user };
}


// Close live connections that match. The 'disconnect' handler below tidies
// the presence map and room lists.
function closeWhere(io, pred) {
  if (!io || !io.sockets || !io.sockets.sockets) return 0;
  let n = 0;
  Array.from(io.sockets.sockets.values()).forEach(s => {
    if (s && s.data && pred(s)) { try { s.disconnect(true); n++; } catch { /* gone */ } }
  });
  return n;
}
// Every live connection of one member (suspend, delete).
function closeUserConnections(app, userId) {
  const io = app && app.locals && app.locals.io;
  return userId ? closeWhere(io, s => s.data.userId === userId) : 0;
}
// The live connections opened with one signed-in session (log out).
function closeSessionConnections(app, sessionId) {
  const io = app && app.locals && app.locals.io;
  return sessionId ? closeWhere(io, s => s.data.sessionId === sessionId) : 0;
}

// Wire everything onto a Socket.IO server.
//   sessionMiddleware  the express-session middleware the pages use
//   userSockets        Map userId → Set<socketId> (Messages delivery, presence)
//   rooms              { readRooms, appendChatEntry, makeChatId }
//   presence           { broadcastPresence(io, userSockets), savePresenceStatus(id, status) }
function attachLive(io, { sessionMiddleware, userSockets, rooms, presence }) {
  // Load the session only on the handshake (the first request of a
  // connection), not on every later polling request.
  io.engine.use((req, res, next) => {
    const isHandshake = !req._query || req._query.sid === undefined;
    if (isHandshake) sessionMiddleware(req, res, next); else next();
  });

  io.use((socket, next) => {
    const sess = socket.request && socket.request.session;
    const acct = accountFor(sess);
    if (!acct.user) {
      const err = new Error('unauthorized');
      err.data = { reason: acct.reason };
      return next(err);
    }
    socket.data.userId    = acct.user.id;
    socket.data.name      = acct.user.fullName || 'Member';
    socket.data.sessionId = socket.request.sessionID || null;
    socket.data.authAt    = sess.authAt;
    next();
  });

  function broadcastRoomPresence(code) {
    if (code) io.to(code).emit('room-presence', { roomId: code, occupants: computeRoomOccupants(code) });
  }

  // Who is connected to room X right now, one entry per member however many
  // tabs they have open. [{ userId, name, isHost }].
  function computeRoomOccupants(code) {
    const ids = io.sockets.adapter.rooms.get(code);
    if (!ids) return [];
    let hostId = null;
    try { const room = rooms.readRooms().find(r => r.id === code); if (room) hostId = room.host; } catch { /* none */ }
    const byUser = new Map();
    ids.forEach(sid => {
      const s = io.sockets.sockets.get(sid);
      if (!s || !s.data || !s.data.userId || byUser.has(s.data.userId)) return;
      byUser.set(s.data.userId, { userId: s.data.userId, name: s.data.name || 'Member', isHost: !!(hostId && s.data.userId === hostId) });
    });
    return Array.from(byUser.values());
  }

  io.on('connection', (socket) => {
    // The member's current account, checked on every event. A connection whose
    // account is gone, suspended or signed out by a password change is closed.
    function me() {
      const acct = accountFor({ userId: socket.data.userId, authAt: socket.data.authAt });
      if (!acct.user) { socket.disconnect(true); return null; }
      socket.data.name = acct.user.fullName || 'Member';
      return acct.user;
    }
    // The room, if this member may use it: it exists, they are in its members
    // list, and (unless joining) this connection has joined its live channel.
    // The live channel is the room's id (never its number). Pages send the id;
    // pages opened before rooms had ids send the number, which is accepted
    // only from someone already in that room.
    function roomFor(user, ref, joining) {
      const raw = typeof ref === 'string' ? ref : '';
      if (!raw) return null;
      let room;
      try {
        const all = rooms.readRooms();
        room = all.find(r => r && r.id === raw);
        if (!room) {
          const num = roomNumber.normalize(raw);
          const byNum = num ? all.find(r => r && r.code === num) : null;
          if (byNum && access.inRoom(byNum, user.id)) room = byNum;
        }
      } catch { return null; }
      if (!room || !room.id) return null;
      if (!joining && !socket.rooms.has(room.id)) return null;
      // In the room (host or member) and, for a private room, still allowed in.
      if (!room || !access.inRoom(room, user.id) || !access.canEnter(room, user.id)) return null;
      return room;
    }
    function canHost(user, room) { return room.host === user.id || isAdminRecord(user); }
    // A paused room takes no new chat, cards or study changes from anyone.
    function refusePaused(room) {
      if (!access.isPaused(room)) return false;
      socket.emit('room-error', { roomId: room.id, error: access.PAUSED_MSG });
      return true;
    }

    // ── Live Rooms ──────────────────────────────────────────────────────────
    socket.on('join-room', (payload) => {
      const user = me(); if (!user) return;
      const raw  = typeof payload === 'string' ? payload : (payload && payload.roomCode);
      const room = roomFor(user, raw, true);
      if (!room) return;
      const code = room.id;   // live channel
      const prev = socket.data.roomCode;
      if (prev && prev !== code) { socket.leave(prev); broadcastRoomPresence(prev); }
      const already = socket.rooms.has(code);
      socket.join(code);
      socket.data.roomCode = code;
      if (!already) socket.to(code).emit('room-member-joined', { roomId: code, name: socket.data.name });
      broadcastRoomPresence(code);
    });

    socket.on('room-chat', (p) => {
      const user = me(); if (!user || !p) return;
      const room = roomFor(user, p.roomCode); if (!room || refusePaused(room)) return;
      const message = typeof p.message === 'string' ? p.message.trim() : '';
      if (!message) return;
      const id = (typeof p.id === 'string' && CHAT_ID_RE.test(p.id)) ? p.id : rooms.makeChatId();
      socket.to(room.id).emit('room-chat-message', { senderName: socket.data.name, senderId: user.id, message, id });
    });

    socket.on('room-tooltip-broadcast', (p) => {
      const user = me(); if (!user || !p) return;
      const room = roomFor(user, p.roomCode); if (!room || refusePaused(room)) return;
      const { type, term, response } = p;
      const id = rooms.makeChatId();
      io.to(room.id).emit('room-tooltip-broadcast', { id, type, term, response });
      try {
        rooms.appendChatEntry(room.id, { type: 'tooltip', id, broadcastType: type, term, response, senderId: user.id, senderName: socket.data.name });
      } catch (err) {
        console.error('Failed to persist shared tooltip result: ' + err.message);
      }
    });

    socket.on('room-study-result', (p) => {
      const user = me(); if (!user || !p) return;
      const room = roomFor(user, p.roomCode); if (!room || !canHost(user, room) || refusePaused(room)) return;
      // Their copy of a study shared with them privately goes to nobody else. The page
      // also saves the study (routes/rooms.js), and that answer tells the host why.
      try { if (roomRefusal(user.id, p.data && p.data.content)) return; } catch { return; }
      socket.to(room.id).emit('room-study-result', p.data);
    });
    socket.on('room-topic-update', (p) => {
      const user = me(); if (!user || !p) return;
      const room = roomFor(user, p.roomCode); if (!room || !canHost(user, room) || refusePaused(room)) return;
      socket.to(room.id).emit('room-topic-update', { topic: p.topic });
    });
    socket.on('room-clear-study', (p) => {
      const user = me(); if (!user || !p) return;
      const room = roomFor(user, p.roomCode); if (!room || !canHost(user, room) || refusePaused(room)) return;
      socket.to(room.id).emit('room-clear-study');
    });

    // ── Messages delivery + presence ────────────────────────────────────────
    // The browser still sends its id with 'dm-register' (older pages); it is
    // ignored: the connection is registered under the session's member.
    socket.on('dm-register', () => {
      const user = me(); if (!user) return;
      const id = user.id;
      const isNew = !userSockets.has(id) || userSockets.get(id).size === 0;
      socket._dmUserId = id;
      if (!userSockets.has(id)) userSockets.set(id, new Set());
      userSockets.get(id).add(socket.id);
      if (isNew) presence.broadcastPresence(io, userSockets);
    });

    socket.on('presence:set-status', (status) => {
      if (!socket._dmUserId) return;
      const user = me(); if (!user) return;
      if (!['available', 'away', 'dnd'].includes(status)) return;
      presence.savePresenceStatus(user.id, status);
      presence.broadcastPresence(io, userSockets);
    });

    socket.on('disconnect', () => {
      const id = socket._dmUserId;
      if (id) {
        const set = userSockets.get(id);
        if (set) {
          set.delete(socket.id);
          if (set.size === 0) { userSockets.delete(id); presence.broadcastPresence(io, userSockets); }
        }
      }
      if (socket.data && socket.data.roomCode) broadcastRoomPresence(socket.data.roomCode);
    });
  });

  io._iiBroadcastRoomPresence = broadcastRoomPresence;
  return { computeRoomOccupants, broadcastRoomPresence };
}

// Take one member's live connections out of a room at once (host removed them
// or withdrew their invitation). They are told, so the page can leave.
function removeFromRoom(app, code, userId) {
  const io = app && app.locals && app.locals.io;
  if (!io || !io.sockets || !io.sockets.sockets) return 0;
  let n = 0;
  Array.from(io.sockets.sockets.values()).forEach(s => {
    if (!s || !s.data || s.data.userId !== userId || !s.rooms.has(code)) return;
    s.emit('room-removed', { roomId: code });
    s.leave(code);
    if (s.data.roomCode === code) s.data.roomCode = null;
    n++;
  });
  // Refresh "In this room" for those still there.
  if (n && io._iiBroadcastRoomPresence) io._iiBroadcastRoomPresence(code);
  return n;
}

module.exports = { attachLive, accountFor, closeUserConnections, closeSessionConnections, removeFromRoom };
