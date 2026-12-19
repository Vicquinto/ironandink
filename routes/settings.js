const express = require('express');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const { requireAuth, renderLayout } = require('./layout');
const { BILLING_ENABLED, getEntitlements } = require('../lib/entitlements');
const { READING_LEVELS } = require('../lib/reading-level');
const { MEMBER_STUDY_LEVELS, memberStudyLevel, memberReadingLevel } = require('../lib/member-levels');

const router = express.Router();
const USERS_PATH = path.join(__dirname, '../data/users.json');

function readUsers() { return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8')); }
function writeUsers(u) { fs.writeFileSync(USERS_PATH, JSON.stringify(u, null, 2)); }

function sel(current, value) {
  return current === value ? ' selected' : '';
}

router.get('/settings', requireAuth, (req, res) => {
  const user = req.session.user;
  const s = user.settings || {};
  const studyLevel   = memberStudyLevel(s);
  const readingLevel = memberReadingLevel(s);

  // ── Plan section (dark unless BILLING_ENABLED=true) ─────────────────────────
  // Reads the FRESH member record for tier + meter (never the session snapshot).
  // When billing is off this produces an empty string, leaving Settings unchanged.
  let planSection = '';
  if (BILLING_ENABLED) {
    let fresh = null;
    try { fresh = readUsers().find(u => u.id === req.session.userId); } catch { /* fall through */ }
    const ent = getEntitlements(fresh);
    let tierLabel, detail, cta;
    if (ent.tier === 'comp') {
      tierLabel = 'Complimentary';
      detail = 'You have full member access at no charge. Grace upon grace.';
      cta = '';
    } else if (ent.tier === 'paid') {
      tierLabel = 'Member';
      detail = 'Unlimited studies and the ability to host your own Live Rooms.';
      cta = `<a class="btn-primary" href="/api/billing/portal">Manage subscription</a>`;
    } else {
      tierLabel = 'Free';
      detail = `${ent.studiesUsed} of ${ent.studyLimit} free studies used this month.`;
      cta = `<a class="btn-primary" href="/pricing">Go unlimited &amp; host your own Live Rooms</a>`;
    }
    planSection = `
    <div class="settings-section">
      <div class="settings-section-title">Plan</div>
      <p style="font-size:0.95rem;color:var(--text);margin-bottom:6px;"><strong>${tierLabel}</strong></p>
      <p style="font-size:0.9rem;color:var(--text-muted);margin-bottom:${cta ? '16px' : '0'};">${detail}</p>
      ${cta}
    </div>`;
  }

  const content = `
    <div class="page-header">
      <h2 class="page-title">Settings</h2>
      <p class="page-subtitle">Manage your profile and preferences.</p>
    </div>
${planSection}

    <div class="settings-section">
      <div class="settings-section-title">Profile</div>
      <form id="profileForm">
        <div class="form-group">
          <label class="form-label">Full Name</label>
          <input class="form-input" type="text" id="fullName" value="${escapeHtml(user.fullName || '')}" required>
        </div>
        <div class="form-group">
          <label class="form-label">Email</label>
          <input class="form-input" type="email" id="email" value="${escapeHtml(user.email || '')}" required>
        </div>
        <div class="settings-save-row">
          <button class="btn-primary" type="submit">Save Profile</button>
          <span class="save-message" id="profileMsg">Saved.</span>
        </div>
      </form>
    </div>

    <div class="settings-section">
      <div class="settings-section-title">Change Password</div>
      <form id="passwordForm">
        <div class="form-group">
          <label class="form-label">Current Password</label>
          <div style="position:relative;">
            <input class="form-input" type="password" id="currentPassword" autocomplete="current-password">
            <button type="button" tabindex="-1" onclick="var i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';" style="background:none;border:none;cursor:pointer;position:absolute;right:0.75rem;top:50%;transform:translateY(-50%);font-size:1.1rem;color:#6B4226;line-height:1;">&#128065;</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">New Password</label>
          <div style="position:relative;">
            <input class="form-input" type="password" id="newPassword" minlength="8" autocomplete="new-password">
            <button type="button" tabindex="-1" onclick="var i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';" style="background:none;border:none;cursor:pointer;position:absolute;right:0.75rem;top:50%;transform:translateY(-50%);font-size:1.1rem;color:#6B4226;line-height:1;">&#128065;</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Confirm New Password</label>
          <div style="position:relative;">
            <input class="form-input" type="password" id="confirmPassword" autocomplete="new-password">
            <button type="button" tabindex="-1" onclick="var i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';" style="background:none;border:none;cursor:pointer;position:absolute;right:0.75rem;top:50%;transform:translateY(-50%);font-size:1.1rem;color:#6B4226;line-height:1;">&#128065;</button>
          </div>
        </div>
        <div class="settings-save-row">
          <button class="btn-primary" type="submit">Change Password</button>
          <span class="save-message" id="passwordMsg">Password updated.</span>
        </div>
      </form>
    </div>

    <div class="settings-section" id="study-preferences">
      <div class="settings-section-title">Study Preferences</div>
      <form id="prefsForm">
        <div class="form-group">
          <label class="form-label">Preferred Bible Translation</label>
          <select class="form-select" id="bibleTranslation" disabled>
            <option value="ASV" selected>ASV — American Standard Version (1901)</option>
          </select>
          <p class="form-hint" style="margin-top:0.4rem;font-size:0.85rem;color:var(--text-muted);">Study Scripture is served as the verified public-domain ASV, inserted by the system.</p>
        </div>
        <div class="form-group">
          <label class="form-label">Default Writing Tier</label>
          <select class="form-select" id="defaultWritingTier">
            <option value="tier1"${sel(s.defaultWritingTier, 'tier1')}>Tier 1 — I&#39;ll write it</option>
            <option value="tier2"${sel(s.defaultWritingTier, 'tier2')}>Tier 2 — Let&#39;s write it together</option>
            <option value="tier3"${sel(s.defaultWritingTier, 'tier3')}>Tier 3 — Write it for me</option>
          </select>
        </div>
        <!-- The member's two levels (lib/member-levels.js). Set here and only
             here; studies, the highlight panel, Plan a Study, Dialogue, Writing
             and Teacher all read them. Old saved values show as what they mean
             now: "children" as Apprentice, "match"/missing as High school. -->
        <div class="settings-level-pair">
          <div class="form-group">
            <label class="form-label" for="studyLevel">Study Level</label>
            <select class="form-select" id="studyLevel" aria-describedby="studyLevelHint">
              <option value="foundations"${sel(studyLevel, 'foundations')}>Apprentice</option>
              <option value="journeyman"${sel(studyLevel, 'journeyman')}>Journeyman</option>
              <option value="scholar"${sel(studyLevel, 'scholar')}>Scholar</option>
            </select>
            <p class="form-hint settings-level-hint" id="studyLevelHint">How much you already know.</p>
          </div>
          <div class="form-group">
            <label class="form-label" for="readingLevel">Reading Level</label>
            <select class="form-select" id="readingLevel" aria-describedby="readingLevelHint">
              <option value="middle"${sel(readingLevel, 'middle')}>Middle school</option>
              <option value="high"${sel(readingLevel, 'high')}>High school</option>
              <option value="college"${sel(readingLevel, 'college')}>College</option>
            </select>
            <p class="form-hint settings-level-hint" id="readingLevelHint">How studies and explanations are worded for you.</p>
          </div>
        </div>
        <div class="settings-save-row">
          <button class="btn-primary" type="submit">Save Preferences</button>
          <span class="save-message" id="prefsMsg">Saved.</span>
        </div>
      </form>
    </div>`;

  const scripts = `
  <script>
    async function postJSON(url, body) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return res.json();
    }

    function flash(id, isError, msg) {
      const el = document.getElementById(id);
      el.textContent = msg || el.textContent;
      el.style.color = isError ? '#5a0a0a' : '#2D5A3E';
      el.classList.add('visible');
      setTimeout(() => el.classList.remove('visible'), 3000);
    }

    document.getElementById('profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = await postJSON('/api/settings/profile', {
        fullName: document.getElementById('fullName').value,
        email: document.getElementById('email').value,
      });
      flash('profileMsg', !data.success, data.error || 'Saved.');
    });

    document.getElementById('passwordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPass = document.getElementById('newPassword').value;
      const confirm = document.getElementById('confirmPassword').value;
      if (newPass !== confirm) return flash('passwordMsg', true, 'Passwords do not match.');
      const data = await postJSON('/api/settings/password', {
        currentPassword: document.getElementById('currentPassword').value,
        newPassword: newPass,
      });
      flash('passwordMsg', !data.success, data.error || 'Password updated.');
      if (data.success) document.getElementById('passwordForm').reset();
    });

    document.getElementById('prefsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = await postJSON('/api/settings/preferences', {
        bibleTranslation:   document.getElementById('bibleTranslation').value,
        defaultWritingTier: document.getElementById('defaultWritingTier').value,
        studyLevel:         document.getElementById('studyLevel').value,
        readingLevel:       document.getElementById('readingLevel').value,
      });
      flash('prefsMsg', !data.success, data.error || 'Saved.');
    });
  </script>`;

  res.send(renderLayout({ req, activeSection: 'settings', title: 'Settings', content, scripts }));
});

// POST /api/settings/profile
router.post('/api/settings/profile', requireAuth, (req, res) => {
  const { fullName, email } = req.body;
  if (!fullName || !email) return res.json({ success: false, error: 'Name and email are required.' });

  const users = readUsers();
  const idx = users.findIndex(u => u.id === req.session.userId);
  if (idx === -1) return res.json({ success: false, error: 'User not found.' });

  users[idx].fullName = fullName.trim();
  users[idx].email = email.trim().toLowerCase();
  writeUsers(users);

  req.session.user.fullName = users[idx].fullName;
  req.session.user.email = users[idx].email;
  res.json({ success: true });
});

// POST /api/settings/password
router.post('/api/settings/password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.json({ success: false, error: 'All password fields are required.' });
  }
  if (newPassword.length < 8) {
    return res.json({ success: false, error: 'New password must be at least 8 characters.' });
  }

  const users = readUsers();
  const idx = users.findIndex(u => u.id === req.session.userId);
  if (idx === -1) return res.json({ success: false, error: 'User not found.' });

  const match = await bcrypt.compare(currentPassword, users[idx].passwordHash);
  if (!match) return res.json({ success: false, error: 'Current password is incorrect.' });

  users[idx].passwordHash = await bcrypt.hash(newPassword, 10);
  writeUsers(users);
  res.json({ success: true });
});

// POST /api/settings/preferences
router.post('/api/settings/preferences', requireAuth, (req, res) => {
  const { bibleTranslation, defaultWritingTier, studyLevel, readingLevel } = req.body;
  if (!MEMBER_STUDY_LEVELS.includes(studyLevel)) return res.json({ success: false, error: 'Please choose a study level.' });
  if (!READING_LEVELS.includes(readingLevel))     return res.json({ success: false, error: 'Please choose a reading level.' });

  const users = readUsers();
  const idx = users.findIndex(u => u.id === req.session.userId);
  if (idx === -1) return res.json({ success: false, error: 'User not found.' });

  users[idx].settings = Object.assign({}, users[idx].settings, { bibleTranslation, defaultWritingTier, studyLevel, readingLevel });
  writeUsers(users);

  req.session.user.settings = users[idx].settings;
  res.json({ success: true });
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = router;
