// ─── Invite provisioning ─────────────────────────────────────────────────────
// Single source of truth for creating an invite record + emailing the invite
// link. Both automatic seams and the admin panel funnel through here so the
// invite token, the 48h expiry, the /register?token=… URL shape, and the email
// copy can never drift between them.
//
// Today three callers use this, each naming how the person came to be invited
// (stored on the invite as `source`, which picks the email wording):
//   • POST /api/invite-request        — auto-invite on submission (no admin step)   → 'questionnaire'
//   • POST /api/admin/invite-requests/:id/invite  — admin approve button             → 'questionnaire'
//     (the person filled in the questionnaire; an admin only re-sent their link)
//   • POST /api/admin/invite/send     — admin manual send                            → 'admin'
//
// FUTURE: a billing/Stripe-webhook "payment succeeded → grant access" handler
// will live alongside this as a parallel automatic seam, reusing this exact
// invite-creation + email infrastructure (call createAndSendInvite from the
// webhook once the payment is verified). No billing is built here yet — this note
// only marks where that seam attaches so it reuses this code rather than
// re-inlining a fourth copy.

const fs   = require('fs');
const path = require('path');
const { appBaseUrl } = require('./baseUrl');
const { randomUUID } = require('crypto');
const { sendMail } = require('./mailer');
const { escapeHtml } = require('./html');

const INVITES_PATH = path.join(__dirname, '../data/invites.json');

// Missing file is treated as an empty array and created on first write. Mirrors
// the readJSON/writeJSON idiom used across the route files.
function readInvites() {
  try {
    if (!fs.existsSync(INVITES_PATH)) return [];
    return JSON.parse(fs.readFileSync(INVITES_PATH, 'utf8'));
  } catch { return []; }
}

function writeInvites(invites) {
  fs.writeFileSync(INVITES_PATH, JSON.stringify(invites, null, 2));
}

// The account-link email has two versions, chosen by how the person was invited:
//   'questionnaire' — they completed the public questionnaire (the default)
//   'admin'         — Carlo or Jamie invited them from Admin
// Anything that sends a link again for an existing invite passes that invite's
// own `source`, so a resent link always matches how the person was invited.
const INVITE_SOURCES = ['questionnaire', 'admin'];
function inviteEmailContent(source, toName, inviteUrl) {
  const admin   = source === 'admin';
  const subject = admin ? "You're invited to Iron & Ink" : 'Your Iron & Ink account link';
  const opening = admin
    ? "You've been invited to Iron & Ink. Click the link below to set up your account."
    : 'Welcome to Iron & Ink. Click the link below to set up your account and begin your study.';
  return {
    subject,
    text: `${toName},\n\n${opening}\n\n${inviteUrl}\n\nThis link expires in 48 hours.\n\nSoli Deo Gloria,\nIron & Ink`,
    html: `<p>${escapeHtml(toName)},</p>
<p>${escapeHtml(opening)}</p>
<p><a href="${escapeHtml(inviteUrl)}">${escapeHtml(inviteUrl)}</a></p>
<p>This link expires in 48 hours.</p>
<p><em>Soli Deo Gloria,</em><br>Iron &amp; Ink</p>`,
  };
}

// Send the account-link email through lib/mailer.js. Returns true on a
// successful send, false on any failure (relay not configured or a relay error —
// the mailer logs the real cause). Never throws into its caller — the caller
// decides what to do with a false result. The name comes from the public form,
// so it is escaped in the HTML part (it would otherwise let anyone put their own
// markup into a genuine Iron & Ink email sent to another address).
async function sendInviteEmail(toEmail, toName, inviteUrl, source) {
  const result = await sendMail(Object.assign({ tag: 'invite', to: toEmail }, inviteEmailContent(source, toName, inviteUrl)));
  if (result.ok) console.log('[sendInviteEmail] sent to', toEmail, '(' + (source === 'admin' ? 'admin' : 'questionnaire') + ')');
  else console.error('[sendInviteEmail] failed for', toEmail);
  return result.ok;
}

// Find an existing invite for an email that is still usable (not yet redeemed
// and not past its 48h expiry). Used by callers to avoid minting a second link
// when a live one already exists. Returns the invite record or null.
function findActiveInvite(email) {
  const norm = String(email || '').trim().toLowerCase();
  const now  = new Date();
  return readInvites().find(i =>
    i.email && i.email.toLowerCase() === norm &&
    !i.used &&
    new Date(i.expiresAt) > now
  ) || null;
}

// Create an invite record, persist it, and email the link to the applicant.
// Returns { invite, inviteUrl, emailSent }. The email is AWAITED and its result
// surfaced via emailSent — callers must not ignore it.
//
// The link is built from APP_BASE_URL (lib/baseUrl.js), never the request's
// Host header — the public invite-request form calls this unauthenticated, so
// a forged Host would otherwise put a real invite token in a genuine Iron & Ink
// email pointing at another site. Throws (before any record is written) if
// APP_BASE_URL isn't configured, so no invite exists without a working link.
async function createAndSendInvite(email, name, opts) {
  const source = opts && INVITE_SOURCES.includes(opts.source) ? opts.source : 'questionnaire';
  const base = appBaseUrl();
  if (!base) {
    throw new Error('APP_BASE_URL is not set to a valid http(s) URL — cannot build invite links.');
  }
  const cleanEmail = String(email).trim().toLowerCase();
  const cleanName  = String(name).trim();
  const token      = randomUUID();
  const now        = new Date();
  const expires    = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  const invite = {
    id:        randomUUID(),
    token,
    email:     cleanEmail,
    name:      cleanName,
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    used:      false,
    source,
  };

  const invites = readInvites();
  invites.push(invite);
  writeInvites(invites);

  const inviteUrl = `${base}/register?token=${token}`;
  const emailSent = await sendInviteEmail(cleanEmail, cleanName, inviteUrl, invite.source);

  return { invite, inviteUrl, emailSent };
}

module.exports = {
  INVITES_PATH,
  readInvites,
  writeInvites,
  findActiveInvite,
  sendInviteEmail,
  inviteEmailContent,
  createAndSendInvite,
};
