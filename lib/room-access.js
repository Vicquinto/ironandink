'use strict';
// ─── Who may enter, read and change a Live Room ─────────────────────────────
// One set of rules for every room route (routes/rooms.js, routes/admin.js) and
// every live event (lib/live.js). Matched by member id only, never by name.
//
// Open rooms: anyone signed in may enter (opening the room adds them to its
//   members), exactly as before.
// Private rooms: only the host, the people already in it (members), and the
//   people the host invited (room.invited, member ids). Having the link or the
//   code is not enough. Removing someone takes them out of both lists.
// Admins: may pause, resume, close or delete any room, and clear its study,
//   but may read or enter a private room only if they are in it or invited.
// Paused rooms: no new chat, cards or study changes from anyone.

const PRIVATE_MSG = 'This room is private. Ask the host to invite you.';
const PAUSED_MSG  = 'This room is paused.';

const isPrivate = room => !!room && room.visibility === 'private';
const isPaused  = room => !!room && (room.status || 'active') === 'paused';
const list      = v => (Array.isArray(v) ? v : []);

// In the room already: the host or a member.
function inRoom(room, userId) {
  return !!(room && userId && (room.host === userId || list(room.members).includes(userId)));
}
function isInvited(room, userId) {
  return !!(room && userId && list(room.invited).includes(userId));
}
// May open the room page (and be added to its members).
function canEnter(room, userId) {
  if (!room || !userId) return false;
  return !isPrivate(room) || inRoom(room, userId) || isInvited(room, userId);
}
// May read its chat, study and who is in it outside the room page (lists,
// member lists): people in it, and admins for open rooms only.
function canRead(room, userId, isAdmin) {
  if (!room || !userId) return false;
  return inRoom(room, userId) || (!isPrivate(room) && !!isAdmin);
}

module.exports = { PRIVATE_MSG, PAUSED_MSG, isPrivate, isPaused, inRoom, isInvited, canEnter, canRead };
