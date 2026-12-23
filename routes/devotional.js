const express   = require('express');
const Anthropic = require('@anthropic-ai/sdk');
const { aiRequest, conversation, ours, READER_RULE } = require('../lib/ai-text');
const { requireAuth, renderLayout }  = require('./layout');
const { getDailyDevotional, getDevotionalArchive } = require('./dashboard');
const { injectWithAttribution, parseReference, resolve } = require('../lib/asv');
const { logEvent } = require('../lib/usageLog');
const { escapeHtml, inlineJson } = require('../lib/html');

// inlineJson (lib/html.js): JSON for inline <script> embeds, '<' escaped.

const router = express.Router();

// Today's passage: the reference on the one verse quotation in the devotional's
// Scripture section ("> “…” — Romans 8:1-4 (NASB 1995)", lib/asv.js). '' when
// there is not exactly one, or it is not a real reference: then no button.
function passageOf(content) {
  const section = String(content || '').split(/^## /m).find(s => /^Scripture\b/.test(s)) || '';
  const quotes  = [...section.matchAll(/^[ \t]*> “.*” — ([^()\n]+) \((?:NASB 1995|ASV)\)/gm)];
  if (quotes.length !== 1) return '';
  const ref = quotes[0][1].trim();
  return parseReference(ref) && resolve(ref) ? ref : '';
}

router.get('/devotional', requireAuth, async (req, res) => {
  const [devotionalContent, archiveEntries] = await Promise.all([
    getDailyDevotional(req),
    Promise.resolve(getDevotionalArchive()),
  ]);
  const passage = passageOf(devotionalContent);
  const dateStr = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  // Log the open only when a real devotional was actually served to the member.
  if (devotionalContent) {
    const dv = req.session.user || {};
    logEvent(dv.id || req.session.userId, dv.fullName, 'devotional_read', {});
  }

  const content = `
    <div class="page-header">
      <h2 class="page-title">Daily Devotional</h2>
      <p class="page-subtitle">${dateStr}</p>
    </div>

    <div class="devot-full-card">
      ${devotionalContent
        ? `<div class="guide-font-toolbar">
        <button class="guide-font-btn guide-font-btn-sm" id="devotFontDec">A&#8722;</button>
        <button class="guide-font-btn guide-font-btn-md" id="devotFontReset">A</button>
        <button class="guide-font-btn guide-font-btn-lg" id="devotFontInc">A+</button>
      </div>
      <div id="devotionalContent" class="devot-content"></div>${passage ? `
      <a class="btn-primary" href="/study?studyNext=${encodeURIComponent(passage)}&amp;studyType=scripture">Study this passage</a>` : ''}`
        : `<p class="devot-unavailable">Today's devotional is unavailable. Please try refreshing.</p>`}
    </div>

    <div class="devot-interact-card">
      <div class="devot-interact-heading">Reflect &amp; Ask</div>
      <p class="devot-interact-sub">Ask a question about today's Scripture, exposition, or application.</p>
      <div id="devotChatHistory" class="devot-chat-history"></div>
      <div class="devot-input-row">
        <input type="text" id="devotQuestion" class="devot-input"
               placeholder="What does this passage teach about…" />
        <button id="devotAskBtn" class="btn-primary">Ask</button>
      </div>
    </div>

    <div class="devot-archive-card">
      <div class="devot-archive-heading">Browse Past Devotionals</div>
      <div id="devotArchiveList"></div>
    </div>`;

  const scripts = `
  <script>
    var devotionalText   = ${inlineJson(devotionalContent || '')};
    var devotChatHistory = [];
    var archiveEntries   = ${inlineJson(archiveEntries)};

    // Escape plain-text fields before they go into innerHTML strings.
    function devotEsc(s) {
      if (window.IronInkSanitize) return window.IronInkSanitize.escape(s);
      var d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }

    // ── Render devotional content ──────────────────────────────────────────
    (function() {
      var el = document.getElementById('devotionalContent');
      if (!el || !devotionalText) return;
      try {
        // Shared sanitizer (marked + allowlist); escaped text if it's missing.
        if (window.IronInkSanitize) el.innerHTML = window.IronInkSanitize.markdown(devotionalText);
        else el.textContent = devotionalText;
      } catch (e) {
        console.error('Devotional render error:', e);
        el.textContent = devotionalText;
      }
    })();

    // ── Font size controls ─────────────────────────────────────────────────
    (function() {
      var FONT_DEFAULT = 18, FONT_MIN = 12, FONT_MAX = 32, FONT_STEP = 2;
      var LS_KEY = 'ironink_devot_font_size';

      var styleTag = document.createElement('style');
      document.head.appendChild(styleTag);

      var fontSize = parseInt(localStorage.getItem(LS_KEY), 10) || FONT_DEFAULT;

      function applySize() {
        // Headings and quotes: their styles.css sizes (.devot-content), in
        // proportion, so they are unchanged at the default.
        var k = fontSize / FONT_DEFAULT;
        styleTag.textContent =
          '#devotionalContent p, #devotionalContent li { font-size: ' + fontSize + 'px; }' +
          '#devotionalContent h2 { font-size: calc(1.1rem * ' + k + '); }' +
          '#devotionalContent h3 { font-size: calc(1.02rem * ' + k + '); }' +
          '#devotionalContent blockquote { font-size: calc(1.1rem * ' + k + '); }';
      }

      function setSize(s) {
        fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, s));
        applySize();
        localStorage.setItem(LS_KEY, fontSize);
      }

      applySize();

      var decBtn   = document.getElementById('devotFontDec');
      var resetBtn = document.getElementById('devotFontReset');
      var incBtn   = document.getElementById('devotFontInc');
      if (decBtn)   decBtn.addEventListener('click', function() { setSize(fontSize - FONT_STEP); });
      if (resetBtn) resetBtn.addEventListener('click', function() { setSize(FONT_DEFAULT); });
      if (incBtn)   incBtn.addEventListener('click', function() { setSize(fontSize + FONT_STEP); });
    })();

    // ── Ask interaction ────────────────────────────────────────────────────
    function askDevotional() {
      var input    = document.getElementById('devotQuestion');
      var question = input ? input.value.trim() : '';
      if (!question) return;
      input.value = '';

      appendDevotMsg('user', question);

      var apiContent = devotChatHistory.length === 0
        ? "Today's devotional reading:\\n\\n" + devotionalText + "\\n\\nMy question: " + question
        : question;
      devotChatHistory.push({ role: 'user', content: apiContent });

      var btn = document.getElementById('devotAskBtn');
      if (btn) { btn.disabled = true; btn.textContent = 'Asking…'; }

      fetch('/api/devotional/ask', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ history: devotChatHistory }),
      })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (btn) { btn.disabled = false; btn.textContent = 'Ask'; }
        if (data.success) {
          appendDevotMsg('assistant', data.answer);
          devotChatHistory.push({ role: 'assistant', content: data.answer });
        } else {
          appendDevotMsg('error', data.error || 'Failed to get a response.');
        }
      })
      .catch(function() {
        if (btn) { btn.disabled = false; btn.textContent = 'Ask'; }
        appendDevotMsg('error', 'An error occurred. Please try again.');
      });
    }

    function appendDevotMsg(role, text) {
      var container = document.getElementById('devotChatHistory');
      if (!container) return;
      var el = document.createElement('div');
      el.className = 'devot-msg devot-msg--' + role;
      if (role === 'assistant') {
        try {
          if (window.IronInkSanitize) el.innerHTML = window.IronInkSanitize.markdown(text);
          else el.textContent = text;
        } catch(e) {
          el.textContent = text;
        }
      } else {
        el.textContent = text;
      }
      container.appendChild(el);
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    // ── Wire up button and Enter key ───────────────────────────────────────
    var devotAskBtn = document.getElementById('devotAskBtn');
    if (devotAskBtn) devotAskBtn.addEventListener('click', askDevotional);

    var devotInput = document.getElementById('devotQuestion');
    if (devotInput) devotInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askDevotional(); }
    });

    // ── Archive rendering ──────────────────────────────────────────────────
    (function() {
      var list = document.getElementById('devotArchiveList');
      if (!list) return;

      if (!archiveEntries || archiveEntries.length === 0) {
        list.innerHTML = '<p class="devot-archive-empty">No past devotionals yet. Check back tomorrow.</p>';
        return;
      }

      archiveEntries.forEach(function(entry, idx) {
        var dateLabel = entry.date
          ? new Date(entry.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
          : entry.date;

        var item = document.createElement('div');
        item.className = 'devot-archive-item';

        var header = document.createElement('div');
        header.className = 'devot-archive-item-header';
        header.setAttribute('role', 'button');
        header.setAttribute('tabindex', '0');
        header.setAttribute('aria-expanded', 'false');
        header.innerHTML =
          '<div class="devot-archive-meta">' +
            '<span class="devot-archive-date">' + dateLabel + '</span>' +
            (entry.scripture ? '<span class="devot-archive-scripture">' + devotEsc(entry.scripture) + '</span>' : '') +
          '</div>' +
          (entry.snippet ? '<div class="devot-archive-snippet">' + devotEsc(entry.snippet) + '</div>' : '') +
          '<span class="devot-archive-toggle">&#9662;</span>';

        var body = document.createElement('div');
        body.className = 'devot-archive-item-body';
        if (entry.content) {
          try {
            if (window.IronInkSanitize) body.innerHTML = window.IronInkSanitize.markdown(entry.content);
            else body.textContent = entry.content;
          } catch(e) {
            body.textContent = entry.content;
          }
        }

        function toggle() {
          var open = body.classList.contains('open');
          body.classList.toggle('open', !open);
          header.setAttribute('aria-expanded', String(!open));
          var chevron = header.querySelector('.devot-archive-toggle');
          if (chevron) chevron.innerHTML = open ? '&#9662;' : '&#9652;';
        }

        header.addEventListener('click', toggle);
        header.addEventListener('keydown', function(e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        });

        item.appendChild(header);
        item.appendChild(body);
        list.appendChild(item);
      });
    })();
  </script>`;

  res.send(renderLayout({ req, activeSection: 'devotional', title: 'Daily Devotional', content, scripts }));
});

router.post('/api/devotional/ask', requireAuth, async (req, res) => {
  const { history } = req.body;

  if (!Array.isArray(history) || history.length === 0) {
    return res.status(400).json({ success: false, error: 'No message provided.' });
  }

  const { IRON_INK_CORE_PROMPT } = req.app.locals.prompts;
  const systemPrompt = ours(IRON_INK_CORE_PROMPT +
    '\n\nYou are helping a student reflect on today\'s Reformed daily devotional. ' +
    'Engage thoughtfully with questions about the Scripture passage, exposition, or application. ' +
    'Be precise, pastorally warm, and doctrinally serious. Stay within the confessionally Reformed framework. ' +
    'Keep responses focused — 3–5 sentences for simple questions, more thorough for deep theological ones.' +
    '\n\n' + READER_RULE);

  try {
    const client  = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const message = await client.messages.create(aiRequest({
      model:      'claude-sonnet-4-6',
      max_tokens: 600,
      system:     systemPrompt,
      messages:   conversation(history),
    }));
    // Core-prompt answers quote Scripture via {{verse:...}} markers — insert the
    // verified verse text (NASB primary, ASV fallback) and append the Lockman
    // notice when NASB text appears.
    res.json({ success: true, answer: injectWithAttribution(message.content[0].text) });
  } catch (err) {
    console.error('Devotional ask error:', err.message);
    res.status(500).json({ success: false, error: 'Failed to get answer. Please try again.' });
  }
});

module.exports = router;
