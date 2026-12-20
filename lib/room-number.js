'use strict';
// ─── Room numbers ───────────────────────────────────────────────────────────
// The room number (room.code) is what a host reads out or sends so people can
// enter. It is NOT the room's internal id: addresses, API routes and live
// channels use room.id (a random UUID), so a number can be replaced ("New
// number") without disturbing anyone in the room, and pages, lists and Admin
// never need the number to refer to a room.
//
// New numbers: 8 characters from 32 letters and digits that are easy to read
// out loud (no I, O, 0 or 1), from a secure random source: about 10^12
// possibilities. Shown as two groups of four ("K7MP 2QXA"); typed with or
// without the space, a hyphen, or lower case. Existing 6-character numbers
// keep working.
//
// Wrong guesses: each member may get the number wrong 10 times in 15 minutes;
// after that they must wait 15 minutes. Kept in memory (resets on restart).

const { randomInt } = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LENGTH   = 8;
const WRONG_NUMBER_MSG = "That number isn't right. Please check with the host.";
const TOO_MANY_MSG     = 'Too many wrong room numbers. Please wait 15 minutes and try again.';
const LIMIT     = 10;
const WINDOW_MS = 15 * 60 * 1000;
const WAIT_MS   = 15 * 60 * 1000;

function generate(taken) {
  let code;
  do {
    code = '';
    for (let i = 0; i < LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  } while (taken && taken(code));
  return code;
}

// "k7mp-2qxa " → "K7MP2QXA"; '' when it can't be a room number.
function normalize(input) {
  const s = String(input == null ? '' : input).replace(/[\s-]+/g, '').toUpperCase();
  return /^[A-Z0-9]{4,16}$/.test(s) ? s : '';
}

function format(code) {
  const s = String(code || '');
  return s.length === 8 ? s.slice(0, 4) + ' ' + s.slice(4) : s;
}

// ── Wrong-guess limit ───────────────────────────────────────────────────────
const tries = new Map(); // userId → { wrong: [timestamps], until: ms }
function lockedFor(userId, now) {
  const t = tries.get(userId);
  now = now || Date.now();
  return t && t.until > now ? t.until - now : 0;
}
function recordWrong(userId, now) {
  now = now || Date.now();
  const t = tries.get(userId) || { wrong: [], until: 0 };
  t.wrong = t.wrong.filter(x => now - x < WINDOW_MS);
  t.wrong.push(now);
  if (t.wrong.length >= LIMIT) { t.until = now + WAIT_MS; t.wrong = []; }
  tries.set(userId, t);
}
function _resetTries() { tries.clear(); }

module.exports = { generate, normalize, format, lockedFor, recordWrong, _resetTries,
  WRONG_NUMBER_MSG, TOO_MANY_MSG, LIMIT, WINDOW_MS, WAIT_MS, LENGTH };
