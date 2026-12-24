const fs   = require('fs');
const path = require('path');
const { escapeHtml, inlineJson } = require('../lib/html');
const { BILLING_ENABLED, getEntitlements } = require('../lib/entitlements');
const USERS_PATH_L    = path.join(__dirname, '../data/users.json');
const { messagesStore, unreadCount } = require('../lib/messages-store');
const { startsByItself } = require('../lib/tour-pages');
const INVITE_REQUESTS_PATH_L = path.join(__dirname, '../data/invite_requests.json');

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.redirect('/');
  // Mid-session suspension check: bounce an already-logged-in member whose
  // account was suspended. Strict === false so legacy records without the
  // field are unaffected. Fail open on a read error — don't lock everyone out.
  try {
    const users = JSON.parse(fs.readFileSync(USERS_PATH_L, 'utf8'));
    const user  = users.find(u => u.id === req.session.userId);
    if (user && user.isActive === false) {
      return req.session.destroy(() => res.redirect('/login?suspended=1'));
    }
    // The account no longer exists (deleted from Admin > Members): the session
    // ends. Only when users.json was read, so a read error still fails open.
    if (!user) {
      return req.session.destroy(() => res.redirect('/'));
    }
    // Password reset backstop: a session authenticated before the account's
    // last password change is over (the reset also deletes stored sessions
    // directly — this catches anything that missed). authAt is stamped at
    // every sign-in; a session without it predates this check, so it counts
    // as "before" — only for accounts that have reset since.
    if (user && user.passwordChangedAt) {
      const changedAt = Date.parse(user.passwordChangedAt);
      if (!isNaN(changedAt) && !(req.session.authAt >= changedAt)) {
        return req.session.destroy(() => res.redirect('/login'));
      }
    }
  } catch { /* fail open */ }
  next();
}

// Admin status lives on the user record in two fields: `role` ('admin' |
// 'user') and the legacy boolean `isAdmin`. Either marks an admin. This is the
// single definition — every admin check goes through it.
function isAdminRecord(user) {
  return !!(user && (user.role === 'admin' || user.isAdmin === true));
}

// Always decided from the CURRENT user record, never the isAdmin copy cached in
// the session at login — otherwise a demoted admin kept admin access until
// their session expired. Fails closed if users.json can't be read.
function getIsAdmin(req) {
  if (!req.session.userId) return false;
  try {
    const users = JSON.parse(fs.readFileSync(USERS_PATH_L, 'utf8'));
    return isAdminRecord(users.find(u => u.id === req.session.userId));
  } catch { return false; }
}

// What tour-runner.js needs for a page with a guided tour (renderLayout's
// `tour`): its name, and whether it may start by itself on this visit.
function getTour(req, page) {
  if (!page) return null;
  let start = false;
  try {
    const users = JSON.parse(fs.readFileSync(USERS_PATH_L, 'utf8'));
    start = startsByItself(users.find(u => u.id === req.session.userId), page);
  } catch { /* no tour by itself; Show me around still works */ }
  return { page, start };
}

// The nav's unread badge. Read only, through the safe store: if messages.json
// can't be read, the badge is left off (the page still renders) and nothing is
// written; the Messages page itself then says Messages are unavailable.
function getDmUnreadCount(userId) {
  if (!userId) return 0;
  try { return unreadCount(messagesStore.read(), userId); }
  catch { return 0; }
}

// Count invite requests still awaiting admin approval (status === 'pending').
// Mirrors getDmUnreadCount: read-only, fails closed to 0 on any error so a bad
// file never blocks page rendering.
function getPendingInviteCount() {
  try {
    if (!fs.existsSync(INVITE_REQUESTS_PATH_L)) return 0;
    const data = JSON.parse(fs.readFileSync(INVITE_REQUESTS_PATH_L, 'utf8'));
    return (Array.isArray(data) ? data : []).filter(r => r.status === 'pending').length;
  } catch { return 0; }
}

// True only when billing is ON and this member lacks member features (a real free
// member). Always false while dark, so the nav renders byte-for-byte as today.
// Fails safe to false (unlocked) on any read error — never lock the nav on a hiccup.
function isMemberLocked(req) {
  if (!BILLING_ENABLED) return false;
  if (!req.session || !req.session.userId) return false;
  try {
    const users = JSON.parse(fs.readFileSync(USERS_PATH_L, 'utf8'));
    const ent = getEntitlements(users.find(u => u.id === req.session.userId));
    return ent.billingEnabled && !ent.canUseMemberFeatures;
  } catch { return false; }
}

// Member-only nav items and the /pricing?from= tag each links to when locked.
const MEMBER_LOCKED_NAV = { dialogue: 'dialogue', writing: 'article', 'my-articles': 'article', selah: 'selah' };

// Menu symbols. Dialogue and Messages are drawn (thin gold lines, in the
// icon's own colour) so no phone can show them as a coloured emoji picture;
// every other symbol is a text character followed by U+FE0E, which asks for
// the plain text form rather than an emoji. The CSS adds
// font-variant-emoji: text where browsers support it.
const NAV_SVG = {
  speech:   '<svg class="nav-svg" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3H4a1.5 1.5 0 0 1-1.5-1.5V6A1.5 1.5 0 0 1 4 4.5z"/></svg>',
  envelope: '<svg class="nav-svg" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="2.5" y="5" width="15" height="10.5" rx="1.2"/><path d="M3 5.6l7 5.4 7-5.4"/></svg>',
};
function navIcon(icon) {
  return icon.startsWith('<svg') ? icon : icon + '&#xFE0E;';
}

// tour: the page's name in lib/tour-pages.js, only on the page the tour is for
// (activeSection is shared by several pages, so it can't say).
function renderLayout({ req, activeSection, title, content, scripts = '', head = '', tour = null }) {
  const navItems = [
    { id: 'dashboard',   label: 'Dashboard',   href: '/dashboard',   icon: '&#9685;' },
    { id: 'devotional',  label: 'Devotional',  href: '/devotional',  icon: '&#9788;' },
    { id: 'study',       label: 'Study',       href: '/study',       icon: '&#10016;' },
    { id: 'dialogue',    label: 'Dialogue',    href: '/dialogue',    icon: NAV_SVG.speech },
    { id: 'writing',     label: 'Writing',     href: '/writing',     icon: '&#9998;' },
    { id: 'library',     label: 'Library',     href: '/library',     icon: '&#8801;' },
    { id: 'study-map',   label: 'Study Map',   href: '/study-map',   icon: '&#10023;' },
    { id: 'scripture',   label: 'Scripture',   href: '/scripture',   icon: '&#10070;' },
    { id: 'languages',   label: 'Languages',   href: '/languages',   icon: '&#945;' },
    { id: 'selah',       label: 'Selah',       href: '/selah',       icon: '&#10022;' },
    { id: 'community',   label: 'Community',   href: '/community',   icon: '&#9678;' },
    { id: 'messages',    label: 'Messages',    href: '/messages',    icon: NAV_SVG.envelope },
    { id: 'rooms',       label: 'Live Rooms',  href: '/rooms',       icon: '&#9689;' },
    { id: 'my-articles', label: 'My Articles', href: '/my-articles', icon: '&#9634;' },
    { id: 'settings',    label: 'Settings',    href: '/settings',    icon: '&#9881;' },
  ];

  const isAdmin     = getIsAdmin(req);
  const userId      = req.session ? req.session.userId : '';
  const dmUnread    = getDmUnreadCount(userId);
  const pendingInvites = isAdmin ? getPendingInviteCount() : 0;
  const memberLocked   = isMemberLocked(req);

  const navHTML = navItems.map(item => {
    const isMessages = item.id === 'messages';
    // Member-only lock (dark => never applies; nav is identical to today). A locked
    // item advertises the upgrade: it keeps its icon and label, gains a muted
    // "Member" badge, and points at /pricing?from=<feature> instead of the feature.
    const lockFrom = memberLocked ? MEMBER_LOCKED_NAV[item.id] : undefined;
    const isLocked = !!lockFrom;
    const href     = isLocked ? `/pricing?from=${lockFrom}` : item.href;
    const lockBadge = isLocked
      ? ` <span class="nav-member-badge" style="margin-left:6px;font-size:0.6rem;letter-spacing:0.06em;text-transform:uppercase;color:#A0845C;border:1px solid rgba(160,132,92,0.5);border-radius:3px;padding:1px 5px;vertical-align:middle;white-space:nowrap;">Member</span>`
      : '';
    const badgeHtml  = isMessages
      ? `<span id="dmBadge" class="sidebar-dm-badge" style="display:none;"></span>`
      : '';
    return `
        <a href="${href}" class="nav-item${item.id === activeSection ? ' active' : ''}${isLocked ? ' nav-item-locked' : ''}">
          <span class="nav-icon"${isMessages ? ' style="position:relative;"' : ''}>${navIcon(item.icon)}${badgeHtml}</span>
          <span class="nav-label">${item.label}${lockBadge}</span>
        </a>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} — Iron &amp; Ink</title>
  <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@400;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/css/shepherd.css">
  ${head}
  <link rel="stylesheet" href="/css/styles.css?v=160">
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
</head>
<body>
  <header class="mobile-topbar" id="mobileTopbar">
    <button type="button" class="mobile-menu-btn" id="mobileMenuBtn" aria-controls="sidebar" aria-expanded="false">
      <span class="mobile-menu-bars" aria-hidden="true">&#9776;&#xFE0E;</span> Menu
    </button>
    <a href="/dashboard" class="mobile-topbar-title">Iron &amp; Ink</a>
  </header>
  <div class="sidebar-backdrop" id="sidebarBackdrop" hidden></div>
  <div class="app-container">
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-header">
        <div class="logo-area">
          <div class="logo-title">Iron &amp; Ink</div>
          <div class="logo-tagline">Iron sharpens iron</div>
          <div class="sidebar-rule"></div>
        </div>
        <button class="sidebar-toggle" id="sidebarToggle" title="Toggle sidebar" aria-label="Toggle sidebar">&#9776;&#xFE0E;</button>
      </div>
      <div class="sidebar-nav-wrap" id="sidebarNavWrap">
        <div class="sidebar-scroll" id="sidebarScroll">
          <nav class="sidebar-nav" id="sidebarNav">
            ${navHTML}
          </nav>
          <div class="sidebar-footer">
            ${isAdmin ? `<a href="/admin" class="nav-item admin-link${activeSection === 'admin' ? ' active' : ''}">
              <span class="nav-icon" style="position:relative;">&#9873;&#xFE0E;${pendingInvites > 0 ? `<span class="sidebar-dm-badge">${pendingInvites > 99 ? '99+' : pendingInvites}</span>` : ''}</span>
              <span class="nav-label">Admin</span>
            </a>` : ''}
            ${BILLING_ENABLED ? `<a href="/pricing" class="nav-item upgrade-link${activeSection === 'pricing' ? ' active' : ''}">
              <span class="nav-icon">&#9733;&#xFE0E;</span>
              <span class="nav-label">Upgrade</span>
            </a>` : ''}
            <a href="/what-we-believe" class="nav-item believe-link${activeSection === 'believe' ? ' active' : ''}">
              <span class="nav-icon">&#10013;&#xFE0E;</span>
              <span class="nav-label">About</span>
            </a>
            <a href="/copyright" class="nav-item copyright-link">
              <span class="nav-icon">&#169;&#xFE0E;</span>
              <span class="nav-label">Copyright</span>
            </a>
            <a href="/help" class="nav-item help-link${activeSection === 'help' ? ' active' : ''}">
              <span class="nav-icon">&#9432;&#xFE0E;</span>
              <span class="nav-label">Help</span>
            </a>
            <a href="/logout" class="logout-link">
              <span class="nav-icon">&#8617;&#xFE0E;</span>
              <span class="nav-label">Logout</span>
            </a>
          </div>
        </div>
      </div>
    </aside>
    <main class="main-content" id="mainContent">
      ${content}
    </main>
  </div>
  <script>
    window.__tour           = ${inlineJson(getTour(req, tour))};
    window.__dmUnread       = ${dmUnread};
    window.__currentUserId  = ${inlineJson(userId || '')};
  </script>
  <script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
  <script src="/js/html-sanitizer.js?v=2"></script>
  <script src="/js/modal.js?v=13"></script>
  <script src="/js/app.js?v=9"></script>
  <script src="/js/dictionary.js?v=11"></script>
  <script src="/socket.io/socket.io.js"></script>
  <script src="/js/dm-badge.js?v=3"></script>
  <script src="/js/dm-widget.js?v=4"></script>
  <script src="/js/notepad.js?v=20"></script>
  ${scripts}
  <script type="module" src="/js/tour-runner.js?v=17"></script>
  <script>
  (function () {
    function updateSidebarFade() {
      var scroller = document.getElementById('sidebarScroll');
      var wrap     = document.getElementById('sidebarNavWrap');
      if (!scroller || !wrap) return;
      var overflows = scroller.scrollHeight > scroller.clientHeight;
      var atBottom  = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      wrap.classList.toggle('has-below', overflows && !atBottom);
    }
    document.addEventListener('DOMContentLoaded', function () {
      var scroller = document.getElementById('sidebarScroll');
      if (!scroller) return;
      updateSidebarFade();
      scroller.addEventListener('scroll', updateSidebarFade, { passive: true });
      window.addEventListener('resize', updateSidebarFade);
    });
  })();
  </script>
</body>
</html>`;
}

module.exports = { requireAuth, renderLayout, getIsAdmin, isAdminRecord };
