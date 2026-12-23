const express  = require('express');
const fs       = require('fs');
const path     = require('path');
const ExcelJS  = require('exceljs');
const { randomUUID } = require('crypto');
const { requireAuth, renderLayout, getIsAdmin, isAdminRecord } = require('./layout');
const { sanitizeArticleHtml } = require('../lib/articleHtml');
const { appBaseUrl } = require('../lib/baseUrl');
const { escapeHtml, inlineJson } = require('../lib/html');
const { listDevotionals, deleteDevotional, clearAllDevotionals } = require('./dashboard');
const { readEvents, writeEvents } = require('../lib/usageLog');
// Invite provisioning (create record + email link) lives in one shared module so
// the admin approve/send buttons and the auto-invite-on-submission path can never
// drift apart. See lib/invites.js.
const { createAndSendInvite, findActiveInvite } = require('../lib/invites');

const router               = express.Router();
const ARTICLES_PATH        = path.join(__dirname, '../data/articles.json');
const STUDIES_PATH         = path.join(__dirname, '../data/studies.json');
const USERS_PATH           = path.join(__dirname, '../data/users.json');
const AMENS_PATH           = path.join(__dirname, '../data/community.json');
const COMMENTS_PATH        = path.join(__dirname, '../data/comments.json');
const INVITES_PATH         = path.join(__dirname, '../data/invites.json');
const INVITE_REQUESTS_PATH = path.join(__dirname, '../data/invite_requests.json');
const ROOMS_PATH           = path.join(__dirname, '../data/rooms.json');
const FEEDBACK_PATH        = path.join(__dirname, '../data/feedback.json');

function requireAdmin(req, res, next) {
  if (!req.session.userId) return res.redirect('/');
  if (getIsAdmin(req)) return next();
  return res.redirect('/dashboard');
}

// ─── Admin tab registry ───────────────────────────────────────────────────────
// Single source of truth for the admin panel's tabs. Drives three things:
//   1. the tab buttons rendered below,
//   2. which panel is shown/hidden on switch (public/js/admin.js),
//   3. which loader(s) run when a tab is opened.
//
// `key`   — matches both the button's data-tab value and the panel element id,
//           which is 'adminTab' + the key capitalised (pending → adminTabPending).
// `label` — button text.
// `load`  — names of the client-side loader functions to call when the tab is
//           opened, or null if the panel needs no fetch. Pending and Published
//           are null because they load eagerly once at startup instead.
//
// Adding a tab: add one entry here plus its panel div in the template below.
const ADMIN_TABS = [
  { key: 'pending',     label: 'Pending Submissions', load: null },
  { key: 'published',   label: 'Published Articles',  load: null },
  { key: 'content',     label: 'Content Management',  load: ['loadContentStudies'] },
  { key: 'startHere',   label: 'Start here',          load: ['loadStartHere'] },
  { key: 'invitations', label: 'Invitations',         load: ['loadInviteRequests', 'loadSentInvites'] },
  { key: 'rooms',       label: 'Live Rooms',          load: ['loadAdminRooms'] },
  { key: 'members',     label: 'Members',             load: ['loadMembers'] },
  { key: 'feedback',    label: 'Feedback',            load: ['loadFeedback'] },
  { key: 'devotionals', label: 'Devotionals',         load: ['loadDevotionals'] },
  { key: 'usage',       label: 'Usage',               load: ['loadUsage'] },
];

const ADMIN_DEFAULT_TAB = 'pending';

function readJSON(p) {
  try {
    if (!fs.existsSync(p)) return [];
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { return []; }
}

function writeJSON(p, data) {
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
}

function getAuthorName(userId) {
  try {
    const users = JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
    const user  = users.find(u => u.id === userId);
    return user ? user.fullName : 'Unknown';
  } catch { return 'Unknown'; }
}

// ─── GET /admin ───────────────────────────────────────────────────────────────
router.get('/admin', requireAuth, requireAdmin, (req, res) => {
  const content = `
    <div class="page-header">
      <h2 class="page-title">Admin Panel</h2>
      <p class="page-subtitle">Review submissions and manage the community feed.</p>
    </div>

    <div id="adminFeed">
      <!-- Always-visible live-presence indicator: the "quick glance before I deploy"
           surface. Populated and refreshed client-side from GET /api/presence. -->
      <div id="adminPresenceBar" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; background:var(--card-bg); border:1px solid rgba(160,132,92,0.3); border-radius:6px; padding:10px 14px; margin-bottom:18px; font-size:0.85rem; color:var(--dark-cream);">
        <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#9a6a1f; flex-shrink:0;" id="adminPresenceDot"></span>
        <span style="font-weight:600; color:var(--text);">Currently active:</span>
        <span id="adminPresenceNames">Checking…</span>
      </div>

      <div class="admin-tabs">
        ${ADMIN_TABS.map(t =>
          `<button class="admin-tab${t.key === ADMIN_DEFAULT_TAB ? ' active' : ''}" data-tab="${t.key}">${t.label}</button>`
        ).join('\n        ')}
      </div>

      <div id="adminTabPending" class="admin-tab-content">
        <div id="pendingList" class="article-list-container"></div>
        <p id="pendingEmpty" class="writing-empty" style="display:none;">No pending submissions.</p>
      </div>

      <div id="adminTabPublished" class="admin-tab-content" style="display:none;">
        <div id="publishedList" class="article-list-container"></div>
        <p id="publishedEmpty" class="writing-empty" style="display:none;">No published articles.</p>
      </div>

      <div id="adminTabRooms" class="admin-tab-content" style="display:none;">
        <div id="adminRoomsList"></div>
        <p id="adminRoomsEmpty" class="writing-empty" style="display:none;">No active rooms.</p>
      </div>

      <div id="adminTabMembers" class="admin-tab-content" style="display:none;">
        <div id="memberList" class="article-list-container"></div>
        <p id="memberEmpty" class="writing-empty" style="display:none;">No members.</p>
      </div>

      <div id="adminTabContent" class="admin-tab-content" style="display:none;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:16px;">
          <p style="font-size:0.82rem; color:var(--dark-cream); line-height:1.5; margin:0; max-width:70ch;">Studies shared to the Community. Open a study's footprint to see everywhere it lives before removing it. Members' private studies are not listed here.</p>
          <label style="font-size:0.82rem; color:var(--dark-cream); display:flex; align-items:center; gap:8px; white-space:nowrap; cursor:pointer;">
            <input type="checkbox" id="contentShowAll"> Include private studies
          </label>
        </div>
        <div id="contentStudyList" class="article-list-container"></div>
        <p id="contentStudyEmpty" class="writing-empty" style="display:none;">No shared studies.</p>

        <div class="admin-testing-utils" style="background:var(--card-bg); border:1px solid rgba(160,132,92,0.25); border-radius:6px; padding:16px 20px; margin-top:32px;">
          <h3 class="community-section-label" style="margin-bottom:8px;">Testing Utilities</h3>
          <p style="font-size:0.82rem; color:var(--dark-cream); margin-bottom:12px; line-height:1.5;">Reset your own guided tours so the onboarding pop-ups show again as you visit each page. Only affects your account.</p>
          <button class="btn-warm" id="resetMyToursBtn" style="font-size:0.82rem; padding:6px 16px;">Reset my tours</button>
        </div>
      </div>

      <div id="adminTabStartHere" class="admin-tab-content" style="display:none;">
        <!-- Drawn by public/js/admin-start-here.js from routes/start-here.js. -->
        <div id="startHereAdmin" class="start-here-admin"><p class="writing-empty">Loading&#8230;</p></div>
      </div>

      <div id="adminTabFeedback" class="admin-tab-content" style="display:none;">
        <div id="feedbackList" class="article-list-container"></div>
        <p id="feedbackEmpty" class="writing-empty" style="display:none;">No feedback submissions yet.</p>
      </div>

      <div id="adminTabDevotionals" class="admin-tab-content" style="display:none;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:16px;">
          <p style="font-size:0.82rem; color:var(--dark-cream); line-height:1.5; margin:0; max-width:60ch;">Archived daily devotionals. Scripture in newly generated devotionals is verified text inserted by the system (NASB 1995, with the ASV as a backup); older entries generated before that change may contain unverified text and can be deleted here. Deleting today's entry lets it regenerate.</p>
          <button class="btn-discard" id="devotionalsClearAllBtn" style="white-space:nowrap;">Clear all</button>
        </div>
        <div id="devotionalsList" class="article-list-container"></div>
        <p id="devotionalsEmpty" class="writing-empty" style="display:none;">No archived devotionals.</p>
      </div>

      <div id="adminTabUsage" class="admin-tab-content" style="display:none;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:16px;">
          <p style="font-size:0.82rem; color:var(--dark-cream); line-height:1.5; margin:0; max-width:70ch;">Live presence — who is signed in and connected right now, with their self-set status. This view refreshes on open and will grow to hold historical usage in a later phase.</p>
          <span id="usageOnlineCount" class="article-status-badge status-published" style="white-space:nowrap;">—</span>
        </div>
        <div id="usageOnlineList" class="article-list-container"></div>
        <p id="usageOnlineEmpty" class="writing-empty" style="display:none;">No one is currently online.</p>

        <div class="admin-usage-report" style="background:var(--card-bg); border:1px solid rgba(160,132,92,0.25); border-radius:6px; padding:18px 20px; margin-top:32px;">
          <h3 class="community-section-label" style="margin-bottom:8px;">Usage Report</h3>
          <p style="font-size:0.82rem; color:var(--dark-cream); margin-bottom:14px; line-height:1.5; max-width:70ch;">Download historical activity as an Excel workbook (Summary, By Member, Activity Log). Dates are US Mountain Time (America/Denver); pick a From/To range, or check "All Time" for every event. "Generate &amp; Archive" downloads the report and then removes exactly the events it covered from the raw log, keeping everything outside the range.</p>
          <div style="display:flex; gap:14px; align-items:flex-end; flex-wrap:wrap;">
            <div>
              <label style="display:block; font-size:0.75rem; color:var(--dark-cream); margin-bottom:5px; text-transform:uppercase; letter-spacing:0.05em;">From</label>
              <input class="form-input" type="date" id="usageReportFrom" style="width:auto;">
            </div>
            <div>
              <label style="display:block; font-size:0.75rem; color:var(--dark-cream); margin-bottom:5px; text-transform:uppercase; letter-spacing:0.05em;">To</label>
              <input class="form-input" type="date" id="usageReportTo" style="width:auto;">
            </div>
            <button class="btn-warm" id="usageClearBtn" type="button" style="margin-bottom:0; white-space:nowrap;">Clear</button>
            <label style="display:flex; align-items:center; gap:6px; font-size:0.85rem; color:var(--dark-cream); white-space:nowrap; margin-bottom:9px; cursor:pointer;">
              <input type="checkbox" id="usageAllTime"> All Time
            </label>
            <button class="btn-primary" id="usageReportBtn" style="margin-bottom:0; white-space:nowrap;">Generate Report</button>
            <button class="btn-warm" id="usageArchiveBtn" style="margin-bottom:0; white-space:nowrap;">Generate &amp; Archive</button>
          </div>
          <p id="usageReportStatus" style="font-size:0.82rem; color:var(--dark-cream); margin-top:12px; display:none;"></p>
        </div>
      </div>

      <div id="adminTabInvitations" class="admin-tab-content" style="display:none;">

        <div style="background:var(--card-bg); border:1px solid rgba(160,132,92,0.25); border-radius:6px; padding:20px 24px; margin-bottom:28px;">
          <h3 class="community-section-label" style="margin-bottom:14px;">Direct Invite</h3>
          <div id="directInviteErr" style="display:none; color:#5a0a0a; font-size:0.9rem; margin-bottom:10px;"></div>
          <div id="directInviteLink" style="display:none; background:rgba(160,132,92,0.1); border:1px solid rgba(160,132,92,0.3); border-radius:5px; padding:12px 16px; margin-bottom:12px;">
            <p style="font-size:0.9rem; color:var(--dark-cream); margin-bottom:6px;">Invite link:</p>
            <p id="directInviteLinkText" style="font-family:'Courier New',monospace; font-size:0.8rem; color:var(--accent); word-break:break-all;"></p>
            <button class="btn-warm" id="copyDirectLinkBtn" style="margin-top:10px; font-size:0.82rem; padding:5px 14px;">Copy</button>
          </div>
          <form id="directInviteForm" style="display:flex; gap:12px; align-items:flex-end; flex-wrap:wrap;">
            <div style="flex:1; min-width:140px;">
              <label style="display:block; font-size:0.78rem; color:var(--dark-cream); margin-bottom:5px; text-transform:uppercase; letter-spacing:0.05em;">Name</label>
              <input class="form-input" type="text" id="directInviteName" placeholder="Full name">
            </div>
            <div style="flex:2; min-width:200px;">
              <label style="display:block; font-size:0.78rem; color:var(--dark-cream); margin-bottom:5px; text-transform:uppercase; letter-spacing:0.05em;">Email</label>
              <input class="form-input" type="email" id="directInviteEmail" placeholder="email@example.com">
            </div>
            <button class="btn-primary" type="submit" id="directInviteBtn" style="white-space:nowrap; margin-bottom:0;">Send Invite</button>
          </form>
        </div>

        <h3 class="community-section-label" style="margin-bottom:16px;">Pending Requests</h3>
        <div id="inviteRequestList" class="article-list-container"></div>
        <p id="inviteRequestEmpty" class="writing-empty" style="display:none;">No pending requests.</p>

        <div id="inviteLinkBox" style="display:none; margin:20px 0; background:rgba(179,140,51,0.1); border:1px solid rgba(179,140,51,0.3); border-radius:6px; padding:16px 18px;">
          <p style="color:var(--dark-cream); font-size:0.85rem; margin-bottom:10px;">Invite link generated. Copy and send this to the applicant:</p>
          <p id="inviteLinkText" style="font-family:'Courier New',monospace; font-size:0.8rem; color:var(--accent); word-break:break-all;"></p>
          <button class="btn-warm" id="copyInviteLinkBtn" style="margin-top:12px; font-size:0.78rem; padding:6px 14px;">Copy Link</button>
        </div>

        <h3 id="sentInviteHeader" class="community-section-label" style="margin-top:32px; margin-bottom:16px;">Sent Invites</h3>
        <div id="sentInviteList" class="article-list-container"></div>
        <p id="sentInviteEmpty" class="writing-empty" style="display:none;">No invites sent yet.</p>
      </div>
    </div>

    <div id="adminReading" style="display:none;">
      <div class="reading-topbar">
        <button class="btn-warm" id="adminBackBtn">&#8592; Back to Admin</button>
        <div id="adminReadBadges" class="reading-badges"></div>
      </div>
      <div class="reading-card">
        <h2 id="adminReadTitle" class="reading-title"></h2>
        <p id="adminReadMeta" class="community-read-meta-text" style="margin-bottom:20px;"></p>
        <div id="adminReadBody" class="reading-body"></div>
      </div>
      <div id="adminReadActions" class="admin-read-actions"></div>
    </div>

    <div id="rejectModal" class="end-modal-overlay" style="display:none;">
      <div class="end-session-card">
        <h4 style="color:var(--text); margin-bottom:14px; font-size:1rem;">Rejection Note</h4>
        <p style="color:var(--warm-brown); font-size:0.82rem; margin-bottom:12px;">This note will be shown to the author on their My Articles page.</p>
        <textarea id="rejectNoteInput" class="chat-textarea" rows="3"
                  placeholder="Reason for rejection (shown to author)&#8230;"></textarea>
        <div class="end-session-actions" style="margin-top:14px;">
          <button class="btn-primary" id="rejectConfirmBtn">Confirm Rejection</button>
          <button class="btn-discard" id="rejectCancelBtn">Cancel</button>
        </div>
      </div>
    </div>`;

  res.send(renderLayout({
    req,
    activeSection: 'admin',
    title:         'Admin Panel',
    content,
    scripts: `<script>window.ADMIN_TABS = ${inlineJson(ADMIN_TABS)};</script>
<script src="/js/study-badges.js?v=8"></script>
<script src="/js/article-html.js?v=2"></script>
<script src="/js/admin-start-here.js?v=1"></script>
<script src="/js/admin.js?v=31"></script>
<script>
(function () {
  var form     = document.getElementById('directInviteForm');
  var errEl    = document.getElementById('directInviteErr');
  var linkBox  = document.getElementById('directInviteLink');
  var linkText = document.getElementById('directInviteLinkText');
  var copyBtn  = document.getElementById('copyDirectLinkBtn');
  var btn      = document.getElementById('directInviteBtn');
  if (!form) return;
  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    errEl.style.display = 'none';
    linkBox.style.display = 'none';
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      var r    = await fetch('/api/admin/invite/send', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          name:  document.getElementById('directInviteName').value.trim(),
          email: document.getElementById('directInviteEmail').value.trim(),
        }),
      });
      var data = await r.json();
      if (data.success) {
        linkText.textContent  = data.inviteUrl;
        linkBox.style.display = 'block';
        form.reset();
      } else {
        errEl.textContent   = data.error || 'Failed to generate invite.';
        errEl.style.display = 'block';
      }
    } catch (err) {
      errEl.textContent   = 'Error: ' + err.message;
      errEl.style.display = 'block';
    }
    btn.disabled    = false;
    btn.textContent = 'Send Invite';
  });
  copyBtn.addEventListener('click', function () {
    navigator.clipboard.writeText(linkText.textContent).then(function () {
      copyBtn.textContent = 'Copied!';
      setTimeout(function () { copyBtn.textContent = 'Copy'; }, 2000);
    });
  });
}());
</script>`,
  }));
});

// ─── GET /api/admin/pending ───────────────────────────────────────────────────
router.get('/api/admin/pending', requireAuth, requireAdmin, (req, res) => {
  const amens    = readJSON(AMENS_PATH);
  const comments = readJSON(COMMENTS_PATH);
  const articles = readJSON(ARTICLES_PATH)
    .filter(a => a.status === 'Pending')
    .map(a => ({
      ...a,
      contentHtml:  sanitizeArticleHtml(a.contentHtml || ''),
      authorName:   getAuthorName(a.userId),
      amenCount:    amens.filter(x => x.articleId === a.id).length,
      commentCount: comments.filter(x => x.articleId === a.id).length,
    }))
    .sort((a, b) => new Date(a.updatedAt) - new Date(b.updatedAt));
  res.json({ success: true, articles });
});

// ─── GET /api/admin/published ─────────────────────────────────────────────────
router.get('/api/admin/published', requireAuth, requireAdmin, (req, res) => {
  const amens    = readJSON(AMENS_PATH);
  const comments = readJSON(COMMENTS_PATH);
  const articles = readJSON(ARTICLES_PATH)
    .filter(a => a.status === 'Published')
    .map(a => ({
      ...a,
      contentHtml:  sanitizeArticleHtml(a.contentHtml || ''),
      authorName:   getAuthorName(a.userId),
      amenCount:    amens.filter(x => x.articleId === a.id).length,
      commentCount: comments.filter(x => x.articleId === a.id).length,
    }))
    .sort((a, b) => {
      if (a.pinned && !b.pinned) return -1;
      if (!a.pinned && b.pinned) return 1;
      return new Date(b.publishedAt || b.updatedAt) - new Date(a.publishedAt || a.updatedAt);
    });
  res.json({ success: true, articles });
});

// ─── GET /api/admin/articles/:id ─────────────────────────────────────────────
router.get('/api/admin/articles/:id', requireAuth, requireAdmin, (req, res) => {
  const articles = readJSON(ARTICLES_PATH);
  const article  = articles.find(a => a.id === req.params.id);
  if (!article) return res.status(404).json({ success: false, error: 'Article not found.' });
  res.json({ success: true, article: { ...article, contentHtml: sanitizeArticleHtml(article.contentHtml || ''), authorName: getAuthorName(article.userId) } });
});

// ─── POST /api/admin/:id/approve ─────────────────────────────────────────────
router.post('/api/admin/:id/approve', requireAuth, requireAdmin, (req, res) => {
  const articles = readJSON(ARTICLES_PATH);
  const idx      = articles.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Article not found.' });
  articles[idx].status        = 'Published';
  articles[idx].publishedAt   = new Date().toISOString();
  articles[idx].pinned        = articles[idx].pinned || false;
  articles[idx].rejectionNote = null;
  articles[idx].updatedAt     = new Date().toISOString();
  writeJSON(ARTICLES_PATH, articles);
  res.json({ success: true, article: articles[idx] });
});

// ─── POST /api/admin/:id/reject ───────────────────────────────────────────────
router.post('/api/admin/:id/reject', requireAuth, requireAdmin, (req, res) => {
  const { note }  = req.body;
  const articles  = readJSON(ARTICLES_PATH);
  const idx       = articles.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Article not found.' });
  articles[idx].status        = 'Complete';
  articles[idx].rejectionNote = (note || '').trim() || 'Returned for revision.';
  articles[idx].updatedAt     = new Date().toISOString();
  writeJSON(ARTICLES_PATH, articles);
  res.json({ success: true, article: articles[idx] });
});

// ─── PATCH /api/admin/:id/pin ─────────────────────────────────────────────────
router.patch('/api/admin/:id/pin', requireAuth, requireAdmin, (req, res) => {
  const articles = readJSON(ARTICLES_PATH);
  const idx      = articles.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Article not found.' });
  articles[idx].pinned    = !articles[idx].pinned;
  articles[idx].updatedAt = new Date().toISOString();
  writeJSON(ARTICLES_PATH, articles);
  res.json({ success: true, pinned: articles[idx].pinned });
});

// ─── PATCH /api/admin/:id/unpublish ──────────────────────────────────────────
router.patch('/api/admin/:id/unpublish', requireAuth, requireAdmin, (req, res) => {
  const articles = readJSON(ARTICLES_PATH);
  const idx      = articles.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Article not found.' });
  articles[idx].status      = 'Complete';
  articles[idx].publishedAt = null;
  articles[idx].pinned      = false;
  articles[idx].updatedAt   = new Date().toISOString();
  writeJSON(ARTICLES_PATH, articles);
  res.json({ success: true, article: articles[idx] });
});

// ─── GET /api/admin/studies — Content Management list ────────────────────────
// Defaults to shared studies only: those are the ones published to the Community
// and therefore the ones content management is actually responsible for. Pass
// ?all=1 to include members' private studies — an explicit, opt-in action, since
// browsing private studies is a real privacy intrusion and should never be the
// default view. Returns metadata only; study bodies are never included here.
router.get('/api/admin/studies', requireAuth, requireAdmin, (req, res) => {
  const includeAll = req.query.all === '1';
  const studies    = readJSON(STUDIES_PATH);

  const list = studies
    .filter(s => includeAll || s.shared === true)
    .map(s => ({
      id:         s.id,
      topic:      s.topic,
      studyType:  s.studyType  || null,
      studyLevel: s.studyLevel || null,
      shared:     s.shared === true,
      sharedAt:   s.sharedAt || null,
      savedAt:    s.savedAt || s.createdAt || null,
      ownerName:  getAuthorName(s.userId),
    }))
    .sort((a, b) => new Date(b.savedAt || 0) - new Date(a.savedAt || 0));

  res.json({ success: true, studies: list, includeAll });
});

// ─── GET /api/admin/studies/:id/footprint ────────────────────────────────────
// Everywhere a study currently lives, gathered before any destructive action.
//
// Deliberately does NOT report Live Room usage: a room stores a snapshot copy of
// a study ({topic, content, translation}) with no study id, so there is no stored
// reference to query — and equally, no risk, since deleting a study cannot affect
// a room that already holds its own copy.
router.get('/api/admin/studies/:id/footprint', requireAuth, requireAdmin, (req, res) => {
  const id      = req.params.id;
  const studies = readJSON(STUDIES_PATH);
  const study   = studies.find(s => s.id === id);

  if (!study) return res.status(404).json({ success: false, error: 'Study not found.' });

  // Notes live in the notepad store keyed by studyId. One pad per (studyId, userId),
  // so sum across pads rather than assuming a single pad.
  const notepads  = readJSON(path.join(__dirname, '../data/notepads.json'));
  const noteCount = notepads
    .filter(p => p.studyId === id)
    .reduce((sum, p) => sum + ((p.notes || []).length), 0);

  const childCount    = studies.filter(s => s.parentId === id).length;
  const dialogueCount = readJSON(path.join(__dirname, '../data/dialogues.json'))
    .filter(d => d.linkedStudyId === id).length;

  res.json({
    success: true,
    footprint: {
      id:            study.id,
      topic:         study.topic,
      studyType:     study.studyType  || null,
      studyLevel:    study.studyLevel || null,
      savedAt:       study.savedAt || study.createdAt || null,
      ownerName:     getAuthorName(study.userId),
      shared:        study.shared === true,
      sharedAt:      study.sharedAt || null,
      noteCount,
      childCount,
      dialogueCount,
    },
  });
});

// ─── PATCH /api/admin/studies/:id/unshare — admin backstop ───────────────────
// Removes a study from the Community feed by setting shared === false. This does
// NOT delete the study — it returns to being private in the owner's Library.
router.patch('/api/admin/studies/:id/unshare', requireAuth, requireAdmin, (req, res) => {
  const studies = readJSON(STUDIES_PATH);
  const idx     = studies.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Study not found.' });
  studies[idx].shared   = false;
  studies[idx].sharedAt = null;
  writeJSON(STUDIES_PATH, studies);
  res.json({ success: true });
});

// ─── POST /api/admin/invite/send ─────────────────────────────────────────────
router.post('/api/admin/invite/send', requireAuth, requireAdmin, async (req, res) => {
  const { name, email } = req.body;
  if (!name || !email) {
    return res.status(400).json({ success: false, error: 'Name and email are required.' });
  }

  // Preserve today's guard: refuse a second active (un-used, un-expired) invite
  // for the same email. findActiveInvite lives in lib/invites.js alongside the
  // create/send logic so this check stays consistent everywhere.
  if (findActiveInvite(email)) {
    return res.json({ success: false, error: 'An active invite for this email already exists.' });
  }

  let inviteUrl;
  try {
    ({ inviteUrl } = await createAndSendInvite(email, name, { source: 'admin' }));
  } catch (err) {
    console.error('[admin/invite/send] createAndSendInvite failed:', err.message);
    return res.status(500).json({ success: false, error: 'Invite not sent: ' + err.message });
  }

  res.json({ success: true, inviteUrl });
});

// ─── GET /api/admin/invite-requests ──────────────────────────────────────────
router.get('/api/admin/invite-requests', requireAuth, requireAdmin, (req, res) => {
  const requests = readJSON(INVITE_REQUESTS_PATH)
    .filter(r => r.status === 'pending')
    .sort((a, b) => new Date(a.submittedAt) - new Date(b.submittedAt));
  res.json({ success: true, requests });
});

// ─── POST /api/admin/invite-requests/:id/invite ───────────────────────────────
router.post('/api/admin/invite-requests/:id/invite', requireAuth, requireAdmin, async (req, res) => {
  const requests = readJSON(INVITE_REQUESTS_PATH);
  const idx      = requests.findIndex(r => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Request not found.' });

  const record   = requests[idx];
  let inviteUrl;
  try {
    ({ inviteUrl } = await createAndSendInvite(record.email, record.name, { source: 'questionnaire' }));
  } catch (err) {
    console.error('[admin/invite-requests/invite] createAndSendInvite failed:', err.message);
    return res.status(500).json({ success: false, error: 'Invite not sent: ' + err.message });
  }

  requests[idx].status    = 'invited';
  requests[idx].invitedAt = new Date().toISOString();
  writeJSON(INVITE_REQUESTS_PATH, requests);

  res.json({ success: true, inviteUrl });
});

// ─── POST /api/admin/invite-requests/:id/decline ─────────────────────────────
router.post('/api/admin/invite-requests/:id/decline', requireAuth, requireAdmin, (req, res) => {
  const requests = readJSON(INVITE_REQUESTS_PATH);
  const idx      = requests.findIndex(r => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Request not found.' });
  requests[idx].status     = 'declined';
  requests[idx].declinedAt = new Date().toISOString();
  writeJSON(INVITE_REQUESTS_PATH, requests);
  res.json({ success: true });
});

// ─── GET /api/admin/invites ───────────────────────────────────────────────────
// Newest-first list of sent invites, each enriched with the applicant's original
// application (reason + doctrinal answers) joined from invite_requests.json by
// lowercase email. This is the reliable record of a signup — it replaces the
// unreliable notification email. Join in memory; no schema change.
router.get('/api/admin/invites', requireAuth, requireAdmin, (req, res) => {
  const invites  = readJSON(INVITES_PATH)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const requests = readJSON(INVITE_REQUESTS_PATH);

  // email (lowercase) → most-recent matching request. A member may have submitted
  // more than once over time, so keep the latest by submittedAt.
  const reqByEmail = new Map();
  for (const r of requests) {
    if (!r || !r.email) continue;
    const key  = r.email.toLowerCase();
    const prev = reqByEmail.get(key);
    if (!prev || new Date(r.submittedAt) > new Date(prev.submittedAt)) {
      reqByEmail.set(key, r);
    }
  }

  // Pending (unused, unexpired) invites also carry their full link, built the
  // same way the invite email builds it, so the admin can hand it over directly
  // ("Copy invite link") if email ever fails. This endpoint is admin-only.
  const base = appBaseUrl();
  const now  = new Date();
  const enriched = invites.map(i => {
    const r = i.email ? reqByEmail.get(i.email.toLowerCase()) : null;
    const pending = !i.used && new Date(i.expiresAt) > now;
    return {
      ...i,
      inviteUrl: pending && base && i.token ? `${base}/register?token=${encodeURIComponent(i.token)}` : null,
      application: r ? {
        reason:      r.reason || '',
        doctrines:   r.doctrines || null,
        submittedAt: r.submittedAt || null,
        autoInvited: r.autoInvited === true,
        invitedAt:   r.invitedAt || null,
      } : null,
    };
  });

  res.json({ success: true, invites: enriched });
});

// ─── DELETE /api/admin/invites/:id ───────────────────────────────────────────
router.delete('/api/admin/invites/:id', requireAuth, requireAdmin, (req, res) => {
  const invites = readJSON(INVITES_PATH);
  const idx     = invites.findIndex(i => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Invite not found.' });
  invites.splice(idx, 1);
  writeJSON(INVITES_PATH, invites);
  res.json({ success: true });
});

// ─── GET /api/admin/rooms ────────────────────────────────────────────────────
// That a room exists, its host, date, member count, visibility and status:
// never its chat, study or who is in it (private rooms are for their members).
router.get('/api/admin/rooms', requireAuth, requireAdmin, (req, res) => {
  const rooms = require('./rooms').readRooms();   // gives older rooms their id
  const users = readJSON(USERS_PATH);
  const roomAccess = require('../lib/room-access');
  const result = rooms.map(r => {
    const host = users.find(u => u.id === r.host);
    return {
      // Actions use the id. The number is shown for open rooms, and for a
      // private room only to an admin who is in it.
      id:          r.id,
      code:        (!roomAccess.isPrivate(r) || roomAccess.inRoom(r, req.session.userId)) ? r.code : null,
      name:        r.name,
      hostName:    r.hostName || (host ? host.fullName : 'Unknown'),
      memberCount: Array.isArray(r.members) ? r.members.length : 0,
      createdAt:   r.createdAt,
      visibility:  r.visibility,
      // Drives which of Pause / Resume the admin list offers. Same default as
      // the room page uses for records saved before status was introduced.
      status:      r.status || 'active',
    };
  }).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ success: true, rooms: result });
});

// ─── GET /api/admin/members ──────────────────────────────────────────────────
// Read-only roster. Explicitly whitelists fields — passwordHash and any other
// sensitive data are never serialized into the response.
router.get('/api/admin/members', requireAuth, requireAdmin, (req, res) => {
  const members = readJSON(USERS_PATH).map(u => {
    const stats = u.stats || {};
    return {
      id:               u.id,
      fullName:         u.fullName || 'Unknown',
      email:            u.email || '',
      role:             isAdminRecord(u) ? 'Admin' : 'Member',
      isActive:         u.isActive !== false,
      comped:           u.comped === true,
      lastLogin:        u.lastLogin || null,
      accountStatus:    u.needsSetup ? 'Pending setup' : 'Active',
      joinedAt:         u.createdAt || null,
      studiesCompleted: stats.studiesCompleted || 0,
      dialogueSessions: stats.dialogueSessions || 0,
      articlesWritten:  stats.articlesWritten  || 0,
    };
  });
  // Newest members first. Accounts from before join dates were recorded have
  // none; they come last, by name.
  const joined = m => { const t = Date.parse(m.joinedAt); return isNaN(t) ? null : t; };
  members.sort((a, b) => {
    const ta = joined(a), tb = joined(b);
    if (ta !== null && tb !== null) return tb - ta;
    if (ta !== null) return -1;
    if (tb !== null) return 1;
    return a.fullName.localeCompare(b.fullName);
  });
  // Always a fresh list: never stored by the browser or anything in between.
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, members });
});

// ─── POST /api/admin/members/:id/suspend ─────────────────────────────────────
// Reversible suspension (blocks login, keeps all data). Only flips isActive.
router.post('/api/admin/members/:id/suspend', requireAuth, requireAdmin, (req, res) => {
  const users = readJSON(USERS_PATH);
  const idx   = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Member not found.' });
  if (users[idx].id === req.session.userId) {
    return res.status(400).json({ success: false, error: 'You cannot suspend your own account.' });
  }
  if (isAdminRecord(users[idx])) {
    return res.status(400).json({ success: false, error: 'Administrators cannot be suspended.' });
  }
  users[idx].isActive = false;
  writeJSON(USERS_PATH, users);
  // Their pages stop at the next request (requireAuth); live connections close now.
  require('../lib/live').closeUserConnections(req.app, users[idx].id);
  res.json({ success: true });
});

// ─── Permanent delete (Admin > Members > Delete) ─────────────────────────────
// lib/member-delete.js does the work (all or nothing, with a 14-day copy).
// Refused for: yourself, any admin, a member with content other members can see
// or took part in (listed with counts), and a typed email that doesn't match.
const memberDelete = require('../lib/member-delete');

function deleteGuard(req, target) {
  if (!target) return { status: 404, error: 'Member not found.' };
  if (target.id === req.session.userId) return { status: 400, error: 'You cannot delete your own account.' };
  if (isAdminRecord(target)) return { status: 400, error: 'Administrator accounts cannot be deleted.' };
  return null;
}

// GET: what a delete would remove (for the confirmation), changing nothing.
router.get('/api/admin/members/:id/delete-preview', requireAuth, requireAdmin, (req, res) => {
  const target = readJSON(USERS_PATH).find(u => u && u.id === req.params.id);
  const refused = deleteGuard(req, target);
  if (refused) return res.status(refused.status).json({ success: false, error: refused.error });
  try {
    const p = memberDelete.plan(target.id);
    res.json({ success: true, member: { id: target.id, fullName: target.fullName || '', email: target.email || '' }, counts: p.counts, shared: p.shared });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// POST { confirmEmail }: delete the account.
router.post('/api/admin/members/:id/delete', requireAuth, requireAdmin, async (req, res) => {
  const target = readJSON(USERS_PATH).find(u => u && u.id === req.params.id);
  const refused = deleteGuard(req, target);
  if (refused) return res.status(refused.status).json({ success: false, error: refused.error });
  const typed = String((req.body && req.body.confirmEmail) || '').trim().toLowerCase();
  if (!typed || typed !== String(target.email || '').trim().toLowerCase()) {
    return res.status(400).json({ success: false, error: "The email you typed doesn't match this member's email." });
  }

  let result;
  try {
    result = memberDelete.deleteMember(target.id, { actorId: req.session.userId });
  } catch (err) {
    console.error('[memberDelete] not deleted (' + target.id + '):', err.message);
    const body = { success: false, error: err.message };
    if (err.shared) body.shared = err.shared;
    return res.status(err.status || 500).json(body);
  }

  const ended = await memberDelete.endMemberConnections(target.id, {
    sessionStore:    req.sessionStore,
    io:              req.app && req.app.locals && req.app.locals.io,
    userSockets:     req.app && req.app.locals && req.app.locals.userSockets,
    endUserSessions: require('./password-reset').endUserSessions,
  });

  // The audit keeps the member's id and the counts only (no name or email).
  logAdminAudit({
    action:   'member_deleted',
    actorId:  req.session.userId,
    targetId: target.id,
    removed:  result.counts,
    sessionsEnded: ended.sessions,
  });
  res.json({ success: true, counts: result.counts });
});

// ─── POST /api/admin/members/:id/reinstate ───────────────────────────────────
router.post('/api/admin/members/:id/reinstate', requireAuth, requireAdmin, (req, res) => {
  const users = readJSON(USERS_PATH);
  const idx   = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Member not found.' });
  users[idx].isActive = true;
  writeJSON(USERS_PATH, users);
  res.json({ success: true });
});

// ─── POST /api/admin/members/:id/role — promote / demote ──────────────────────
// Body { role: 'admin' | 'user' }. Admin-only (requireAdmin, which re-reads the
// acting user's record on every request). Rules:
//  - no changing your own role (another admin must do it) — so nobody locks
//    themselves out by accident;
//  - suspended members can't be promoted (reinstate first);
//  - the last remaining active admin can't be demoted.
// Writes BOTH fields — `role` and the legacy `isAdmin` — so a stale
// isAdmin:true can never keep a demoted member an admin. Takes effect on the
// member's next request (getIsAdmin reads the record, not the session). Every
// change is appended to data/admin_audit.json and logged to the console.
const ADMIN_AUDIT_PATH = path.join(__dirname, '../data/admin_audit.json');

function logAdminAudit(entry) {
  const record = Object.assign({ id: randomUUID(), at: new Date().toISOString() }, entry);
  try {
    const log = readJSON(ADMIN_AUDIT_PATH);
    log.push(record);
    writeJSON(ADMIN_AUDIT_PATH, log);
  } catch (err) {
    console.error('[adminAudit] could not write audit log:', err.message);
  }
  console.log('[adminAudit]', JSON.stringify(record));
}

router.post('/api/admin/members/:id/role', requireAuth, requireAdmin, (req, res) => {
  const role = req.body && req.body.role;
  if (role !== 'admin' && role !== 'user') {
    return res.status(400).json({ success: false, error: 'Role must be "admin" or "user".' });
  }

  const users = readJSON(USERS_PATH);
  const idx   = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Member not found.' });
  const target = users[idx];

  if (target.id === req.session.userId) {
    return res.status(400).json({ success: false, error: 'You cannot change your own role. Ask another administrator.' });
  }

  const wasAdmin = isAdminRecord(target);
  if (wasAdmin === (role === 'admin')) {
    return res.status(400).json({ success: false, error: wasAdmin ? 'This member is already an administrator.' : 'This member is not an administrator.' });
  }
  if (role === 'admin' && target.isActive === false) {
    return res.status(400).json({ success: false, error: 'Reinstate this member before making them an administrator.' });
  }
  if (role === 'user') {
    const activeAdmins = users.filter(u => isAdminRecord(u) && u.isActive !== false);
    if (activeAdmins.length <= 1 && activeAdmins.some(u => u.id === target.id)) {
      return res.status(400).json({ success: false, error: 'You cannot remove the last remaining administrator.' });
    }
  }

  users[idx].role    = role;
  users[idx].isAdmin = role === 'admin';
  writeJSON(USERS_PATH, users);

  const actor = users.find(u => u.id === req.session.userId) || {};
  logAdminAudit({
    action:      'role_change',
    actorId:     req.session.userId,
    actorName:   actor.fullName || '',
    targetId:    target.id,
    targetName:  target.fullName || '',
    targetEmail: target.email || '',
    from:        wasAdmin ? 'admin' : 'user',
    to:          role,
  });

  res.json({ success: true, role: role === 'admin' ? 'Admin' : 'Member' });
});

// ─── Comp toggle (billing groundwork) ────────────────────────────────────────
// Sets/clears the `comped` flag on a user record. Purely additive and inert:
// nothing in login, presence, or study flows reads `comped` yet — this is
// groundwork for future billing. Both routes use the whole-object rewrite idiom
// (readJSON → mutate one field → writeJSON), so every other field is preserved.
router.post('/api/admin/members/:id/comp', requireAuth, requireAdmin, (req, res) => {
  const users = readJSON(USERS_PATH);
  const idx   = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Member not found.' });
  users[idx].comped = true;
  writeJSON(USERS_PATH, users);
  res.json({ success: true, comped: true });
});

router.post('/api/admin/members/:id/uncomp', requireAuth, requireAdmin, (req, res) => {
  const users = readJSON(USERS_PATH);
  const idx   = users.findIndex(u => u.id === req.params.id);
  if (idx === -1) return res.status(404).json({ success: false, error: 'Member not found.' });
  users[idx].comped = false;
  writeJSON(USERS_PATH, users);
  res.json({ success: true, comped: false });
});

// ─── POST /api/admin/reset-my-tours ──────────────────────────────────────────
// Testing utility: resets ONLY the currently-logged-in admin's toursSeen flags
// back to all-false, so every guided tour fires again on their next visit.
// Touches nothing but this one user's toursSeen. Valid pages come from help.js's
// VALID_TOUR_PAGES so the list stays in sync (required lazily; require() is
// cached, and this avoids any module load-order fragility).
router.post('/api/admin/reset-my-tours', requireAuth, requireAdmin, (req, res) => {
  try {
    const { VALID_TOUR_PAGES } = require('./help');
    const pages = Array.isArray(VALID_TOUR_PAGES) ? VALID_TOUR_PAGES : [];

    const users = readJSON(USERS_PATH);
    const idx   = users.findIndex(u => u.id === req.session.userId);
    if (idx === -1) return res.status(404).json({ success: false, error: 'User not found.' });

    // Rebuild toursSeen as all-false for every valid tour page — this user only.
    const toursSeen = {};
    pages.forEach(p => { toursSeen[p] = false; });
    users[idx].toursSeen = toursSeen;

    writeJSON(USERS_PATH, users);
    res.json({ success: true, pages });
  } catch (err) {
    console.error('[reset-my-tours]', err.message);
    res.status(500).json({ success: false, error: 'Could not reset tours.' });
  }
});

// ─── GET /api/admin/feedback ─────────────────────────────────────────────────
// Read-only list of member-submitted suggestions/feedback, newest first.
router.get('/api/admin/feedback', requireAuth, requireAdmin, (req, res) => {
  const feedback = readJSON(FEEDBACK_PATH)
    .slice()
    .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
  res.json({ success: true, feedback });
});

// ─── Devotional archive management (admin) ───────────────────────────────────
// List every archived devotional (newest first) so an admin can review/purge.
router.get('/api/admin/devotionals', requireAuth, requireAdmin, (req, res) => {
  res.json({ success: true, devotionals: listDevotionals() });
});

// Delete one archived devotional by its date (YYYY-MM-DD). Regenerates as verified
// ASV on the next visit/cron if it was today's.
router.delete('/api/admin/devotionals/:date', requireAuth, requireAdmin, (req, res) => {
  const removed = deleteDevotional(req.params.date);
  res.json({ success: true, removed });
});

// Purge the entire devotional archive (for the ASV cleanup).
router.delete('/api/admin/devotionals', requireAuth, requireAdmin, (req, res) => {
  const removed = clearAllDevotionals();
  res.json({ success: true, removed });
});

// ─── Usage report (Phase 2) ──────────────────────────────────────────────────
// Historical usage lives silently in data/usage_events.json (written by
// lib/usageLog). Nothing surfaces it live — it is only ever read here, on demand,
// as a downloadable Excel workbook. The live-presence surfaces from Phase 1 are
// untouched by any of this.

// Event types captured in Phase 2, in display order. Kept here as the single
// source of truth for both aggregation and the report columns.
const USAGE_TYPES = [
  { key: 'login',            label: 'Logins' },
  { key: 'study_generated',  label: 'Studies' },
  { key: 'dialogue_started', label: 'Dialogues' },
  { key: 'article_written',  label: 'Articles' },
  { key: 'room_joined',      label: 'Room Joins' },
  { key: 'devotional_read',  label: 'Devotionals' },
];

const TYPE_LABEL = {
  login: 'Login', study_generated: 'Study Generated', dialogue_started: 'Dialogue Started',
  article_written: 'Article Written', room_joined: 'Room Joined', devotional_read: 'Devotional Read',
};

// Events are stored in UTC ISO (correct). The admin, however, thinks and picks
// dates in their local calendar — US Mountain Time. All report DISPLAY and
// FILTERING is done in this zone so an evening event doesn't slip onto the next
// UTC day and get missed. Storage is untouched. Configurable, defaulting to
// America/Denver (honors daylight saving automatically via Intl).
const REPORT_TIMEZONE = 'America/Denver';

// Convert a UTC ISO timestamp to its calendar date ('YYYY-MM-DD') in `tz`.
// en-CA formats as YYYY-MM-DD; formatToParts avoids any locale-string ambiguity.
function localDateInTz(iso, tz) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return get('year') + '-' + get('month') + '-' + get('day');
}

// Inclusive whole-day range filter, TIMEZONE-AWARE. `from`/`to` are the admin's
// local 'YYYY-MM-DD' bounds (or ''); an event is included if its timestamp,
// converted to REPORT_TIMEZONE, has a calendar date within [from, to] inclusive.
// This exact function scopes BOTH the report and the archive-trim — they call the
// identical predicate — which is what makes the trim provably scoped to exactly
// what the report covered.
function filterEventsByRange(events, from, to) {
  return events.filter(function (ev) {
    if (!ev || !ev.at) return false;
    const d = localDateInTz(ev.at, REPORT_TIMEZONE);
    if (!d) return false;
    if (from && d < from) return false;
    if (to   && d > to)   return false;
    return true;
  });
}

// Human-readable timestamp for cells, rendered in REPORT_TIMEZONE (local Mountain
// time), stored as text so no spreadsheet reinterpretation occurs. e.g.
// "Jul 24, 2026, 6:00 PM".
function fmtStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  return d.toLocaleString('en-US', {
    timeZone: REPORT_TIMEZONE,
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

// A readable one-line rendering of an event's meta for the Activity Log sheet.
function metaText(ev, rooms) {
  const m = (ev && ev.meta) || {};
  if (ev.type === 'study_generated') {
    return [m.topic, m.studyType ? '(' + m.studyType + ')' : ''].filter(Boolean).join(' ');
  }
  if (ev.type === 'room_joined') {
    // By room name: a private room's number is never shown in Admin. Older
    // entries saved the number; it is only shown if it belongs to no current
    // private room.
    rooms = rooms || [];
    const room = rooms.find(r => r && ((m.roomId && r.id === m.roomId) || (m.code && r.code === m.code)));
    if (room) return 'Room: ' + (room.name || '');
    return m.code ? 'Room ' + m.code : (m.roomId ? 'A room since deleted' : '');
  }
  return '';
}

// GET /api/admin/usage-report?from=YYYY-MM-DD&to=YYYY-MM-DD
// Streams an .xlsx. Read-only — never mutates the log.
router.get('/api/admin/usage-report', requireAuth, requireAdmin, async (req, res) => {
  try {
    const from = (req.query.from || '').slice(0, 10);
    const to   = (req.query.to   || '').slice(0, 10);

    const all      = readEvents();
    const filtered = filterEventsByRange(all, from, to);

    // ── Aggregate in JavaScript (no spreadsheet formulas) ──
    const totals  = {};
    USAGE_TYPES.forEach(function (t) { totals[t.key] = 0; });

    const members = {}; // key: userId (or name) → per-member tallies
    filtered.forEach(function (ev) {
      if (totals[ev.type] !== undefined) totals[ev.type]++;
      const key = ev.userId || ('name:' + (ev.fullName || 'Unknown'));
      if (!members[key]) {
        members[key] = { name: ev.fullName || 'Unknown', lastAt: null };
        USAGE_TYPES.forEach(function (t) { members[key][t.key] = 0; });
      }
      const mem = members[key];
      if (mem[ev.type] !== undefined) mem[ev.type]++;
      if (!mem.lastAt || ev.at > mem.lastAt) { mem.lastAt = ev.at; mem.name = ev.fullName || mem.name; }
    });

    const memberRows = Object.keys(members).map(function (k) { return members[k]; })
      .sort(function (a, b) { return (b.login - a.login) || String(b.lastAt).localeCompare(String(a.lastAt)); });

    const logRows = filtered.slice().sort(function (a, b) {
      return String(b.at).localeCompare(String(a.at)); // newest first
    });

    // ── Build workbook ──
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Iron & Ink';
    const ARIAL = { name: 'Arial', size: 11 };
    const HEADER = { name: 'Arial', size: 11, bold: true };

    function styleHeader(ws) {
      ws.getRow(1).font = HEADER;
      ws.getRow(1).alignment = { vertical: 'middle' };
    }

    // Sheet 1 — Summary
    const s1 = wb.addWorksheet('Summary');
    s1.columns = [
      { header: 'Metric', key: 'metric', width: 32, style: { font: ARIAL } },
      { header: 'Value',  key: 'value',  width: 40, style: { font: ARIAL } },
    ];
    styleHeader(s1);
    s1.addRow({ metric: 'Date range (local)', value: (from || 'all') + ' to ' + (to || 'all') });
    s1.addRow({ metric: 'Timezone', value: REPORT_TIMEZONE + ' (US Mountain)' });
    s1.addRow({ metric: 'Report generated', value: fmtStamp(new Date().toISOString()) });
    s1.addRow({ metric: 'Total events', value: filtered.length });
    s1.addRow({ metric: 'Distinct active members', value: memberRows.length });
    s1.addRow({ metric: '', value: '' });
    USAGE_TYPES.forEach(function (t) { s1.addRow({ metric: t.label, value: totals[t.key] }); });

    // Sheet 2 — By Member
    const s2 = wb.addWorksheet('By Member');
    s2.columns = [
      { header: 'Member',      key: 'name',              width: 26, style: { font: ARIAL } },
      { header: 'Logins',      key: 'login',             width: 10, style: { font: ARIAL } },
      { header: 'Studies',     key: 'study_generated',   width: 10, style: { font: ARIAL } },
      { header: 'Dialogues',   key: 'dialogue_started',  width: 11, style: { font: ARIAL } },
      { header: 'Articles',    key: 'article_written',   width: 10, style: { font: ARIAL } },
      { header: 'Room Joins',  key: 'room_joined',       width: 12, style: { font: ARIAL } },
      { header: 'Devotionals', key: 'devotional_read',   width: 13, style: { font: ARIAL } },
      { header: 'Last Active', key: 'lastActive',        width: 24, style: { font: ARIAL } },
    ];
    styleHeader(s2);
    memberRows.forEach(function (m) {
      s2.addRow({
        name: m.name, login: m.login, study_generated: m.study_generated,
        dialogue_started: m.dialogue_started, article_written: m.article_written,
        room_joined: m.room_joined, devotional_read: m.devotional_read,
        lastActive: fmtStamp(m.lastAt),
      });
    });

    // Sheet 3 — Activity Log
    const reportRooms = require('./rooms').readRooms();
    const s3 = wb.addWorksheet('Activity Log');
    s3.columns = [
      { header: 'Timestamp',  key: 'ts',    width: 24, style: { font: ARIAL } },
      { header: 'Member',     key: 'name',  width: 26, style: { font: ARIAL } },
      { header: 'Event',      key: 'type',  width: 20, style: { font: ARIAL } },
      { header: 'Details',    key: 'meta',  width: 44, style: { font: ARIAL } },
    ];
    styleHeader(s3);
    logRows.forEach(function (ev) {
      s3.addRow({
        ts: fmtStamp(ev.at), name: ev.fullName || 'Unknown',
        type: TYPE_LABEL[ev.type] || ev.type, meta: metaText(ev, reportRooms),
      });
    });

    const fname = 'iron-ink-usage-' + (from || 'all') + '-to-' + (to || 'all') + '.xlsx';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="' + fname + '"');
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('[usage-report] failed:', err.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: 'Could not generate report.' });
  }
});

// POST /api/admin/usage-report/archive  { from, to }
// Trims the raw log AFTER a successful download. Removes ONLY the events that fall
// within the same range the report covered — matched by the identical
// filterEventsByRange predicate AND then by id — so anything outside the range is
// provably preserved. The client only calls this once the .xlsx has downloaded.
router.post('/api/admin/usage-report/archive', requireAuth, requireAdmin, (req, res) => {
  try {
    const from = ((req.body && req.body.from) || '').slice(0, 10);
    const to   = ((req.body && req.body.to)   || '').slice(0, 10);

    const all       = readEvents();
    const toRemove  = filterEventsByRange(all, from, to);
    const removeIds = new Set(toRemove.map(function (e) { return e.id; }));
    const remaining = all.filter(function (e) { return !removeIds.has(e.id); });

    writeEvents(remaining);
    res.json({ success: true, removed: toRemove.length, remaining: remaining.length });
  } catch (err) {
    console.error('[usage-report archive] failed:', err.message);
    res.status(500).json({ success: false, error: 'Could not archive events.' });
  }
});

module.exports = router;
