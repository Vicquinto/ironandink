'use strict';
// ─── Who may enter, read and change a Live Room ─────────────────────────────
// One set of rules for every room route (routes/rooms.js, routes/admin.js) and
// every live event (lib/live.js). Matched by member id only, never by name.
//
// Open rooms: anyone signed in may enter (opening the room adds them to its
//   members), exactly as before.
// Private rooms: the host, the people already in it (members), the people the
//   host invited by email (room.invited, member ids), and any signed-in member
//   who gives the room's number (routes/rooms.js enterByNumber), who is then
//   added to members. Removing someone takes them out of both lists and puts
//   them on room.removed: the number no longer lets them in until the host
//   invites them by email again.
// Admins: may pause, resume, close or delete any room, and clear its study,
//   but may read or enter a private room only if they are in it or invited.
// Paused rooms: no new chat, cards or study changes from anyone.

const PRIVATE_MSG = 'This room is private. Ask the host to invite you.';
const LOCKED_MSG  = 'This is a private room. Enter the room number the host gave you.';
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
// Removed by the host from a private room (until invited again by email).
function isRemoved(room, userId) {
  return !!(room && userId && isPrivate(room) && list(room.removed).includes(userId));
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

module.exports = { PRIVATE_MSG, LOCKED_MSG, PAUSED_MSG, isRemoved, isPrivate, isPaused, inRoom, isInvited, canEnter, canRead };
