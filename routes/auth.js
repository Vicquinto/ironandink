const express = require('express');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const { logEvent } = require('../lib/usageLog');

const router = express.Router();
const USERS_PATH = path.join(__dirname, '../data/users.json');

function readUsers() {
  return JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
}

function writeUsers(users) {
  fs.writeFileSync(USERS_PATH, JSON.stringify(users, null, 2));
}

// Stamp the moment of a successful login onto the user record. Purely additive:
// reads the whole users array, sets one field on the matched user, rewrites the
// whole object (preserving every other field). Never throws into the login flow —
// a failed stamp must not block a valid login, so failures are logged and swallowed.
function stampLastLogin(userId) {
  try {
    const users = readUsers();
    const idx   = users.findIndex(u => u.id === userId);
    if (idx === -1) return;
    users[idx].lastLogin = new Date().toISOString();
    writeUsers(users);
  } catch (err) {
    console.error('[stampLastLogin] failed for', userId, ':', err.message);
  }
}

// GET /login — login page (redirect to dashboard if already logged in)
router.get('/login', (req, res) => {
  if (req.session.userId) return res.redirect('/dashboard');
  const notice = req.query.reset === '1'
    ? 'Password updated. Please sign in.'
    : req.query.suspended === '1'
      ? 'Your account has been suspended. Please contact the administrator.'
      : null;
  res.send(renderLoginPage({ error: null, notice }));
});

// POST /api/login
router.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.json({ success: false, error: 'Email and password are required.' });
  }

  const users = readUsers();
  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());

  if (!user) {
    return res.json({ success: false, error: 'Invalid email or password.' });
  }

  if (user.needsSetup) {
    req.session.setupEmail = user.email;
    return res.json({ success: false, redirect: '/setup-password' });
  }

  const match = await bcrypt.compare(password, user.passwordHash);
  if (!match) {
    return res.json({ success: false, error: 'Invalid email or password.' });
  }

  // Suspended accounts: credentials are valid but login is blocked. No session
  // is established. Active unless explicitly isActive === false.
  if (user.isActive === false) {
    return res.json({ success: false, error: 'Your account has been suspended. Please contact the administrator.' });
  }

  req.session.userId = user.id;
  req.session.authAt = Date.now();   // see requireAuth's passwordChangedAt check
  req.session.user = {
    id:       user.id,
    email:    user.email,
    fullName: user.fullName,
    settings: user.settings,
    stats:    user.stats,
    isAdmin:  user.role === 'admin' || user.isAdmin === true,
  };

  // Additive usage stamp — does not alter the session snapshot above or the response.
  stampLastLogin(user.id);
  logEvent(user.id, user.fullName, 'login', {});

  return res.json({ success: true, redirect: '/dashboard' });
});

// GET /setup-password — first-run password setup
router.get('/setup-password', (req, res) => {
  if (!req.session.setupEmail) return res.redirect('/');
  res.send(renderSetupPage({ error: null }));
});

// POST /api/setup-password
router.post('/api/setup-password', async (req, res) => {
  const { password, confirm } = req.body;
  const email = req.session.setupEmail;

  if (!email) return res.json({ success: false, error: 'Session expired. Please start over.' });
  if (!password || password.length < 8) {
    return res.json({ success: false, error: 'Password must be at least 8 characters.' });
  }
  if (password !== confirm) {
    return res.json({ success: false, error: 'Passwords do not match.' });
  }

  const users = readUsers();
  const idx = users.findIndex(u => u.email === email);
  if (idx === -1) return res.json({ success: false, error: 'User not found.' });

  users[idx].passwordHash = await bcrypt.hash(password, 10);
  users[idx].needsSetup = false;
  users[idx].toursSeen = { study: false, scripture: false, selah: false, rooms: false, library: false, dialogue: false, writing: false, teacher: false };
  writeUsers(users);

  delete req.session.setupEmail;
  req.session.userId = users[idx].id;
  req.session.authAt = Date.now();   // see requireAuth's passwordChangedAt check
  req.session.user = {
    id:       users[idx].id,
    email:    users[idx].email,
    fullName: users[idx].fullName,
    settings: users[idx].settings,
    stats:    users[idx].stats,
    isAdmin:  users[idx].role === 'admin' || users[idx].isAdmin === true,
  };

  // Capture the first login too, via the same shared helper (separate whole-object
  // write; setup-password is a rare first-run path so the extra write is negligible).
  stampLastLogin(users[idx].id);
  logEvent(users[idx].id, users[idx].fullName, 'login', {});

  return res.json({ success: true, redirect: '/dashboard' });
});

// GET /logout
router.get('/logout', (req, res) => {
  const sid = req.sessionID;
  req.session.destroy(() => {
    // Close the live connections opened with this sign-in (other devices stay).
    require('../lib/live').closeSessionConnections(req.app, sid);
    res.redirect('/login');
  });
});

// ─── HTML Renderers ────────────────────────────────────────────────────────

function loginStyles() {
  return `
    <style>
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        background: #E8D9B8; color: #1E1208;
        font-family: Georgia, 'Times New Roman', serif;
        min-height: 100vh; display: flex;
        align-items: center; justify-content: center;
      }
      .login-container { width: 100%; max-width: 420px; padding: 20px; }
      .login-header { text-align: center; margin-bottom: 36px; }
      .login-brand {
        display: block;
        width: 100%;
        max-width: 360px;
        height: auto;
        margin: 0 auto 24px;
      }
      .login-tagline { font-size: 0.9rem; color: #A0845C; font-style: italic; }
      .login-card {
        background: #DDD0B0;
        border: 1px solid #A0845C;
        border-radius: 8px; padding: 36px;
      }
      .form-group { margin-bottom: 20px; }
      .form-label {
        display: block; font-size: 0.78rem; color: #1E1208;
        margin-bottom: 7px; letter-spacing: 0.07em; text-transform: uppercase;
      }
      .form-input {
        width: 100%; background: #E8D9B8;
        border: 1px solid #A0845C;
        color: #1E1208; padding: 12px 14px;
        font-size: 0.95rem; font-family: Georgia, serif;
        border-radius: 4px; outline: none; transition: border-color 0.15s;
      }
      .form-input:focus { border-color: #5C1A28; }
      .btn-submit {
        width: 100%; background: #5C1A28; color: #E8D9B8 !important;
        border: none; padding: 13px; font-size: 1rem;
        font-family: Georgia, serif; border-radius: 4px;
        cursor: pointer; letter-spacing: 0.05em; margin-top: 6px;
        transition: background 0.15s;
      }
      .btn-submit:hover { background: #6B4226; }
      .error-msg {
        background: rgba(180,60,60,0.15);
        border: 1px solid rgba(180,60,60,0.4);
        color: #5a0a0a; padding: 10px 14px;
        border-radius: 4px; font-size: 0.85rem;
        margin-bottom: 18px; display: none;
      }
      .error-msg.visible { display: block; }
      .footer-text {
        text-align: center; font-size: 0.75rem;
        color: #A0845C; margin-top: 22px;
      }
      .welcome-text {
        font-size: 0.9rem; color: #1E1208;
        margin-bottom: 22px; line-height: 1.6;
      }
    </style>`;
}

function renderLoginPage({ error, notice }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Iron &amp; Ink — Login</title>
  <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@400;600;700&display=swap" rel="stylesheet">
  ${loginStyles()}
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
</head>
<body>
  <div class="login-container">
    <div class="login-header">
      <img src="/images/brand.jpg" alt="Iron & Ink — Iron sharpens iron, Proverbs 27:17" class="login-brand">
    </div>
    <div class="login-card">
      ${notice ? `<div style="background:rgba(80,140,80,0.12);border:1px solid rgba(80,140,80,0.3);color:#2D5A3E;padding:10px 14px;border-radius:4px;font-size:0.85rem;margin-bottom:16px;">${notice}</div>` : ''}
      <div class="error-msg${error ? ' visible' : ''}" id="errorMsg">${error || ''}</div>
      <form id="loginForm">
        <div class="form-group">
          <label class="form-label" for="email">Email</label>
          <input class="form-input" type="email" id="email" name="email" required autocomplete="email">
        </div>
        <div class="form-group">
          <label class="form-label" for="password">Password</label>
          <div style="position:relative;">
            <input class="form-input" type="password" id="password" name="password" required autocomplete="current-password">
            <button type="button" tabindex="-1" onclick="var i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';" style="background:none;border:none;cursor:pointer;position:absolute;right:0.75rem;top:50%;transform:translateY(-50%);font-size:1.1rem;color:#6B4226;line-height:1;">&#128065;</button>
          </div>
        </div>
        <button class="btn-submit" type="submit">Enter</button>
      </form>
      <p style="text-align:center; margin-top:16px;">
        <a href="/forgot-password" style="font-size:0.78rem; color:#5C1A28; text-decoration:none;">Forgot password?</a>
      </p>
    </div>
    <p class="footer-text">A Reformed Theological Study Platform &mdash; <a href="/" style="color:#A0845C; text-decoration:none;">Home</a></p>
  </div>
  <script>
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('email').value;
      const password = document.getElementById('password').value;
      const errEl = document.getElementById('errorMsg');
      errEl.classList.remove('visible');

      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await res.json();

      if (data.success || data.redirect) {
        window.location.href = data.redirect;
      } else {
        errEl.textContent = data.error || 'Login failed.';
        errEl.classList.add('visible');
      }
    });
  </script>
</body>
</html>`;
}

function renderSetupPage({ error }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Iron &amp; Ink — Set Password</title>
  ${loginStyles()}
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
</head>
<body>
  <div class="login-container">
    <div class="login-header">
      <img src="/images/brand.jpg" alt="Iron & Ink — Iron sharpens iron, Proverbs 27:17" class="login-brand">
      <p class="login-tagline">Welcome — set your password to begin</p>
    </div>
    <div class="login-card">
      <p class="welcome-text">
        Welcome, Carlo. This is your first login. Please set a password to secure your account.
      </p>
      <div class="error-msg${error ? ' visible' : ''}" id="errorMsg">${error || ''}</div>
      <form id="setupForm">
        <div class="form-group">
          <label class="form-label" for="password">New Password</label>
          <div style="position:relative;">
            <input class="form-input" type="password" id="password" required minlength="8" placeholder="Minimum 8 characters">
            <button type="button" tabindex="-1" onclick="var i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';" style="background:none;border:none;cursor:pointer;position:absolute;right:0.75rem;top:50%;transform:translateY(-50%);font-size:1.1rem;color:#6B4226;line-height:1;">&#128065;</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="confirm">Confirm Password</label>
          <div style="position:relative;">
            <input class="form-input" type="password" id="confirm" required placeholder="Repeat password">
            <button type="button" tabindex="-1" onclick="var i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';" style="background:none;border:none;cursor:pointer;position:absolute;right:0.75rem;top:50%;transform:translateY(-50%);font-size:1.1rem;color:#6B4226;line-height:1;">&#128065;</button>
          </div>
        </div>
        <button class="btn-submit" type="submit">Set Password &amp; Enter</button>
      </form>
    </div>
  </div>
  <script>
    document.getElementById('setupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = document.getElementById('password').value;
      const confirm = document.getElementById('confirm').value;
      const errEl = document.getElementById('errorMsg');
      errEl.classList.remove('visible');

      const res = await fetch('/api/setup-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, confirm })
      });
      const data = await res.json();

      if (data.success) {
        window.location.href = data.redirect;
      } else {
        errEl.textContent = data.error || 'Setup failed.';
        errEl.classList.add('visible');
      }
    });
  </script>
</body>
</html>`;
}

module.exports = router;
