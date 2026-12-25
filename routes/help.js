const express = require('express');
const { escapeHtml, inlineJson } = require('../lib/html');
const router  = express.Router();
const fs      = require('fs');
const path    = require('path');
const { randomUUID } = require('crypto');
const { sendMail } = require('../lib/mailer');
const { requireAuth, renderLayout } = require('./layout');
const { TOUR_PAGES } = require('../lib/tour-pages');
const startHere = require('../lib/start-here');
// Reuse the single ADMIN_NOTIFY_EMAIL source of truth from invite.js — no second
// address constant. (invite.js exports the same env-driven value it uses itself.)
const { ADMIN_NOTIFY_EMAIL } = require('./invite');

const USERS_PATH_H   = path.join(__dirname, '../data/users.json');
const FEEDBACK_PATH  = path.join(__dirname, '../data/feedback.json');

// Best-effort admin notification when a member submits feedback. Goes through
// lib/mailer.js like every other email; sendMail never throws and logs its own
// failures, so a send problem can never break the feedback submission.
async function sendFeedbackNotification({ fullName, text, submittedAt }) {
  const result = await sendMail({
    tag:  'feedbackNotify',
    to:   ADMIN_NOTIFY_EMAIL,
    subject: 'New Iron & Ink feedback',
    text: `A member has submitted feedback.\n\nName: ${fullName}\nSubmitted: ${submittedAt}\n\nFeedback:\n${text}\n\nView it in the Admin panel.\n\nSoli Deo Gloria,\nIron & Ink`,
    html: `<p>A member has submitted feedback.</p>
<p><strong>Name:</strong> ${escapeHtml(fullName)}<br><strong>Submitted:</strong> ${escapeHtml(submittedAt)}</p>
<p><strong>Feedback:</strong></p>
<p style="white-space:pre-wrap;">${escapeHtml(text)}</p>
<p>View it in the Admin panel.</p>
<p><em>Soli Deo Gloria,</em><br>Iron &amp; Ink</p>`,
  });
  if (result.ok) console.log('[feedbackNotify] sent to', ADMIN_NOTIFY_EMAIL);
}

function readJSON(p) {
  try {
    if (!fs.existsSync(p)) return [];
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { return []; }
}

function writeJSON(p, data) {
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
}

// Start here is listed only while members can open it.
function startHerePublished() {
  try { return startHere.isPublished(); } catch { return false; }
}

router.get('/help', requireAuth, (req, res) => {
  const content = `
    <div class="help-wrap">
      <div class="copy-card">
        <div class="copy-site-name">Iron &amp; Ink</div>
        <h1 class="copy-page-title">Getting Started</h1>

        <div class="copy-section-heading">Welcome</div>
        <p class="copy-body">Welcome to Iron &amp; Ink &mdash; a quick orientation before you begin.</p>

        <hr class="copy-rule">

        <div class="copy-section-heading">The Features</div>
        <ul class="welcome-feature-list" style="margin-top:16px;">
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Dashboard</span>
            <span class="welcome-feature-desc">Your home page. It shows the verse of the day, the studies you&#39;re working on, and what&#39;s new on the site.</span>
          </li>${startHerePublished() ? `
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Start here</span>
            <span class="welcome-feature-desc">Five ready-made studies on the doctrines of grace, to read or listen to. Open them from your Dashboard.</span>
          </li>` : ''}
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Devotional</span>
            <span class="welcome-feature-desc">A new devotional each day, with Scripture, explanation, application and prayer. Ask a question about it, press Study this passage to go deeper, or look back at past days.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Study</span>
            <span class="welcome-feature-desc">Generate a structured, confessionally Reformed study on any theological topic, passage, or question, or on a person or event from church history, at your chosen study level and reading level.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Study with a Teacher</span>
            <span class="welcome-feature-desc">Open a study and choose Study with a Teacher. A teacher takes you through it section by section and answers your questions. Check my understanding asks you a few questions about it.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Listen</span>
            <span class="welcome-feature-desc">Press Listen at the top of a study to hear it read aloud. While it&#39;s reading, tap a paragraph to jump to it. The button shows only if your browser can read aloud.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Dialogue</span>
            <span class="welcome-feature-desc">Sharpen your understanding by defending the Reformed position against an AI trained to raise the strongest objections from other traditions.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Writing</span>
            <span class="welcome-feature-desc">Write an article, sermon, letter or teaching guide with a writing companion you talk with as you go. Write it yourself, write it together, or ask for a first draft. When it&#39;s finished, you can submit it for review, and once approved it&#39;s published to the community.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">My Articles</span>
            <span class="welcome-feature-desc">Your drafts and finished articles. Deleted articles wait here until you restore them or remove them for good.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Library</span>
            <span class="welcome-feature-desc">The studies and dialogues you save live here, along with your notes. Filter your studies by tag, rating or status. Archive puts a study away without deleting it.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Study Map</span>
            <span class="welcome-feature-desc">All your saved studies, arranged by area of theology, by book of the Bible, or by date. Only you can see it.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Scripture</span>
            <span class="welcome-feature-desc">Read the Bible, keep notes on a chapter, track your reading, and look things up in the Bible Dictionary.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Languages</span>
            <span class="welcome-feature-desc">Short lessons that teach you to read biblical Greek and Hebrew, starting with the alphabet.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Selah</span>
            <span class="welcome-feature-desc">Your private space for prayer, meditation and journaling. You can ask for an AI reflection on what you wrote. Press Save Entry to keep both.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Community</span>
            <span class="welcome-feature-desc">Read articles and studies shared by other members, and share prayer requests.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Prayer Requests</span>
            <span class="welcome-feature-desc">In Community, share requests and pray for one another. You may post without your name showing to other members, though the administrators can still see who posted. Mark a prayer answered when the Lord provides.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Messages</span>
            <span class="welcome-feature-desc">Write to other members one-on-one, and see who is online.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Live Rooms</span>
            <span class="welcome-feature-desc">Study together in real time. Start a room or join one with a code, read a study together, and talk in the chat.</span>
          </li>
        </ul>

        <hr class="copy-rule">

        <div class="copy-section-heading">Study Level and Reading Level</div>
        <p class="copy-body">You set two things once, in Settings, under Study Preferences. Every study you generate uses them, and so do the explanations in the highlight panel.</p>
        <ul class="welcome-feature-list" style="margin-top:16px;">
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Study level</span>
            <span class="welcome-feature-desc">How much you already know. Apprentice, Journeyman or Scholar sets how deep a study goes and how many terms it explains.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Reading level</span>
            <span class="welcome-feature-desc">How studies and explanations are worded for you: High school or College. High school is clear, natural English for adults who don't want college-level writing; College uses full theological vocabulary. It changes the words and sentences, never the theology. You can mix them, for example Scholar with High school wording.</span>
          </li>
        </ul>
        <p class="copy-body">The Study page shows both under the topic box, with a link to change them in Settings. Explore studies have no study level, so only the reading level applies there. Answers in the highlight panel (Define, Explore, Ask and Ctrl&nbsp;+&nbsp;Alt&nbsp;+&nbsp;T) follow your reading level on every page; dictionary entries and Scripture are always shown word for word. An open study shows the reading level it was written at.</p>

        <hr class="copy-rule">

        <div class="copy-section-heading">Study Notes</div>
        <p class="copy-body">Study Notes keeps what you learn in Study with a Teacher, one page per study. Open it from the study&#39;s card in your Library, beside Print in an open study, or from the Teacher page.</p>
        <ul class="welcome-feature-list" style="margin-top:16px;">
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Saving a point</span>
            <span class="welcome-feature-desc">On a computer, select part of one of the teacher&#39;s finished replies and choose <strong>Save this point</strong> beside it. On a phone, select the words and tap <strong>Save this point</strong> in the bar below the conversation. You can add a note of your own. Scripture in a point is kept as its reference, and always shown from the verified text.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Key points</span>
            <span class="welcome-feature-desc">A short AI summary of the teaching in one section, written when you move on from it or end a session. If a section has teaching but no key points, press <strong>Create recap</strong>. It is a summary, so the full teaching is there to check it against.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">What&#39;s on the page</span>
            <span class="welcome-feature-desc">Section by section, in the study&#39;s order: the key points, your saved points, your notes on the study text, and the full teaching from your lessons. Points and notes that belong to no section come after.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Sections</span>
            <span class="welcome-feature-desc">Click a section&#39;s title to open or close it, or use <strong>Expand all</strong> and <strong>Collapse all</strong>. <strong>Teach me this section</strong>, beside each title, opens the teacher there.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Moving a point</span>
            <span class="welcome-feature-desc">Choose <strong>Move to section&#8230;</strong> under a saved point to place it under another section.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Printing</span>
            <span class="welcome-feature-desc">Choose <strong>Print</strong> at the top of the page. You can include the full teaching.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Deleting</span>
            <span class="welcome-feature-desc"><strong>Delete these Study Notes</strong>, at the bottom of the page, removes your saved points and key points for that study, and earlier lessons kept from Start over if you tick the box. Your notes on the study text and your current lesson stay. Deleting a lesson removes that conversation but keeps your points and key points. Deleting a study from your Library also deletes your Study Notes, notes and Teacher sessions for it.</span>
          </li>
        </ul>

        <hr class="copy-rule">

        <div class="copy-section-heading">Sharing Study Notes</div>
        <p class="copy-body">You can share your Study Notes for one of your own studies with another Iron &amp; Ink member, such as your husband or wife or a study partner. They can read and print what you share, and read the study itself. They can&#39;t change anything of yours, and they can&#39;t see anything you haven&#39;t shared. They can save their own copy of the study, without your notes, to study with the Teacher and take notes. They can&#39;t share that copy with anyone else.</p>
        <ul class="welcome-feature-list" style="margin-top:16px;">
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Sharing</span>
            <span class="welcome-feature-desc">Open the study in your Library, or its Study Notes page, and choose <strong>Share with a member</strong>. Pick the member, and tick what they can read: Key points, Your saved points, Your notes on the study, and Full teaching. Full teaching is not ticked to begin with, because it includes your own questions and answers in the lesson. <strong>See what they&#39;ll see</strong> shows the page exactly as they will. When you share, they get a message from you in Messages with a link to read the study and, if you shared any Study Notes, a second link to open those. <strong>Copy link</strong> gives you the link to the study too.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">What they see</span>
            <span class="welcome-feature-desc">The study, and with it the parts of your Study Notes you ticked, as they are now and including anything you add later. They find it in their Library, under <strong>Shared with me</strong>: <strong>Read the study</strong> opens the study, and <strong>Open Study Notes</strong> opens your notes. If a page was already open when you change something, they see the change when they open or reload it.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Changing or stopping</span>
            <span class="welcome-feature-desc">The names you&#39;ve shared with are listed when you choose <strong>Share with a member</strong>, and under the title of the Study Notes page. Choose a name to change what&#39;s shared, copy the link again, or <strong>Stop sharing</strong>. After you stop, the link only says it is no longer shared. Deleting the study from your Library stops every share of it. If they saved their own copy of the study, they keep it.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Discuss this</span>
            <span class="welcome-feature-desc">Either of you can press <strong>Discuss this</strong> on a section, its key points, a saved point or a note to talk it over in Messages. Your message goes in your usual conversation with the other person, with a short quote of what you&#39;re discussing and a link that opens it in their own view of the Study Notes. If you&#39;ve shared with several people, you choose who it goes to. It appears only on what is shared, and on your own Study Notes only while they are shared with someone.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Studies shared with you</span>
            <span class="welcome-feature-desc">Open them from <strong>Shared with me</strong> in your Library. A shared study is read only. <strong>Save to my Library</strong> makes your own copy, so you can use the Teacher and add your own notes and highlights. Nothing you do to your copy changes the original, and it stays yours if the other member stops sharing. Once you have one, the button reads <strong>Open my copy</strong>. Because the study was shared with you privately, your copy can&#39;t be shared with another member, posted to Community or loaded into a Live Room. <strong>Remove from my list</strong> takes one off your list; the member who shared it can still stop sharing it.</span>
          </li>
          <li class="welcome-feature-item">
            <span class="welcome-feature-name">Limits</span>
            <span class="welcome-feature-desc">You can share any study in your Library except a copy of one that was shared with you privately, with up to 10 members per study and 20 new shares a day.</span>
          </li>
        </ul>

        <hr class="copy-rule">

        <div class="copy-section-heading">A Few Things Worth Knowing</div>
        <div class="welcome-highlight-note" style="margin-top:16px;">
          <strong>Tours.</strong> Press <strong>Show me around</strong> at the top of a page to see its short tour again. You can skip a tour at any step. Or start one here: <a href="/dashboard?tour=1" style="color:var(--accent);">Dashboard</a>, <a href="/study?tour=1" style="color:var(--accent);">Study</a>, <a href="/library?tour=1" style="color:var(--accent);">Library</a> or <a href="/scripture?tour=1" style="color:var(--accent);">Scripture</a>. On a computer there are also tours of <a href="/dialogue?tour=1" style="color:var(--accent);">Dialogue</a> and <a href="/rooms?tour=1" style="color:var(--accent);">Live Rooms</a>, and of a lesson when you Study with a Teacher.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>How to select words.</strong> On a computer, click at the start of the words, hold the button down, drag to the end, and let go. On a phone, press and hold a word, then drag the handles at each end.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>On a phone.</strong> Selecting words doesn&#39;t open the highlight panel, but tapping a word in italics does. In your own studies, selecting words shows a bar for highlighting. Keyboard shortcuts work only on a computer.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Choosing a study.</strong> The Study page offers eight kinds of study. Type a topic and press <strong>Suggest a study type</strong> if you&#39;re not sure which to use. <strong>Plan a Study</strong> helps you think an idea through. <strong>Study Ideas</strong> keeps a private list for later.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>The highlight panel.</strong> On a computer, select words in a study, a Bible chapter, a dictionary entry or a Community article, and a panel opens. <strong>Define</strong> explains a word. <strong>Explore</strong> and <strong>Ask</strong> answer your questions. <strong>Verse Lookup</strong> finds a passage, and <strong>Original</strong> shows the Hebrew or Greek behind a verse. In your own studies and in Scripture, you can also add a note. On the Study, Library, Scripture and Community pages, press <strong>Ctrl + Alt + T</strong> to open the panel without selecting anything.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Mark up your studies.</strong> In a study of your own, select any words and choose a highlight color, <strong>B</strong> for bold or <strong>U</strong> for underline. On a computer the choices are in the box that opens; on a phone they are in a bar at the bottom of the screen. Your marks save by themselves, and only you can see them. To take one off, select the words and choose <strong>Erase</strong>.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Notes on a study.</strong> On a computer, select words and choose <strong>Add Note</strong>, or press <strong>Ctrl + Alt + N</strong> in an open study.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Save your place in a study.</strong> On a computer, select a word and choose <strong>Mark my place</strong>. Next time you open the study, choose <strong>Go to my place</strong>.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>When you finish a study.</strong> Choose <strong>Mark complete</strong>. You can undo it at any time.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Save your place in Scripture.</strong> Click or tap a verse number to save your place.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>The Bible Dictionary.</strong> On the Scripture page, the <strong>Dictionary</strong> tab opens Easton&#39;s Bible Dictionary (1897). Search for any word or name, or browse A to Z. Tap a Scripture reference in an entry to read the verse, and follow &ldquo;See&rdquo; links to related entries. Easton&#39;s teaching is sound, though some of its archaeology, dates and place identifications are out of date.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Text size.</strong> Use <strong>A&#8722;</strong>, <strong>A</strong> and <strong>A+</strong> to make the text smaller or larger.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>Your inbox, anywhere.</strong> On a computer, press <strong>Ctrl + Alt + M</strong> to open a floating mini-inbox from any page, so you can read and reply to messages without leaving what you&#39;re doing.
        </div>
        <div class="welcome-highlight-note" style="margin-top:12px;">
          <strong>What&#39;s new.</strong> The latest changes are on your Dashboard. Choose <strong>See all updates</strong> for the full list.
        </div>

        <hr class="copy-rule">

        <div class="copy-section-heading">Suggestions &amp; Feedback</div>
        <p class="copy-body" style="margin-bottom:16px;">Have an idea, a comment, or something that isn&#39;t working as you&#39;d expect? Send it our way &mdash; we read every note.</p>
        <textarea id="feedbackInput" class="chat-textarea" rows="5"
                  placeholder="Share a suggestion, comment, or piece of feedback&#8230;"></textarea>
        <div style="display:flex; align-items:center; gap:14px; margin-top:14px;">
          <button class="btn-primary" id="feedbackSubmitBtn" style="margin-bottom:0;">Submit</button>
          <span id="feedbackMsg" style="display:none; font-size:0.9rem; color:var(--warm-brown);"></span>
        </div>

        <p class="copy-body" style="margin-top:20px;">You can also reach us directly at
          <a href="mailto:contact@ironandinktheology.com" style="color:var(--accent); text-decoration:none;">contact@ironandinktheology.com</a>
          &mdash; for questions, problems, or anything you&#39;d like to tell us.</p>

        <div class="copy-back">
          <a href="/dashboard">&#8592; Back to Dashboard</a>
        </div>
      </div>
    </div>`;

  res.send(renderLayout({
    req,
    activeSection: 'help',
    title: 'Getting Started',
    content,
    scripts: `<script>
(function () {
  var input = document.getElementById('feedbackInput');
  var btn   = document.getElementById('feedbackSubmitBtn');
  var msg   = document.getElementById('feedbackMsg');
  if (!input || !btn) return;

  function showMsg(text, isError) {
    msg.textContent = text;
    msg.style.color = isError ? '#5a0a0a' : 'var(--warm-brown)';
    msg.style.display = 'inline';
  }

  btn.addEventListener('click', async function () {
    var text = input.value.trim();
    if (!text) { showMsg('Please enter some feedback first.', true); input.focus(); return; }
    btn.disabled = true;
    msg.style.display = 'none';
    try {
      var r    = await fetch('/api/feedback', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ text: text }),
      });
      var data = await r.json();
      if (data.success) {
        input.value = '';
        showMsg('Thank you — your feedback has been sent.', false);
      } else {
        showMsg(data.error || 'Could not send feedback. Please try again.', true);
      }
    } catch (err) {
      showMsg('Error: ' + err.message, true);
    } finally {
      btn.disabled = false;
    }
  });
}());
</script>`,
  }));
});

// ─── POST /api/tour-seen ──────────────────────────────────────────────────────
// A guided tour has been shown (public/js/tour-runner.js).
router.post('/api/tour-seen', requireAuth, (req, res) => {
  const { page } = req.body;
  if (!page || !TOUR_PAGES.includes(page)) return res.json({ success: false });
  try {
    const users = JSON.parse(fs.readFileSync(USERS_PATH_H, 'utf8'));
    const idx   = users.findIndex(u => u.id === req.session.userId);
    if (idx !== -1) {
      if (!users[idx].toursSeen) users[idx].toursSeen = {};
      users[idx].toursSeen[page] = true;
      fs.writeFileSync(USERS_PATH_H, JSON.stringify(users, null, 2));
    }
    res.json({ success: true });
  } catch {
    res.json({ success: false });
  }
});

// ─── POST /api/feedback ───────────────────────────────────────────────────────
// Members submit suggestions/feedback from the Help page. The submitter's id and
// name come from the session — they never type their own name.
router.post('/api/feedback', requireAuth, (req, res) => {
  const text = (req.body && req.body.text ? String(req.body.text) : '').trim();
  if (!text) {
    return res.status(400).json({ success: false, error: 'Feedback cannot be empty.' });
  }

  const user = req.session.user || {};
  const record = {
    id:          randomUUID(),
    userId:      user.id || req.session.userId,
    fullName:    user.fullName || 'Unknown',
    text,
    submittedAt: new Date().toISOString(),
  };
  const feedback = readJSON(FEEDBACK_PATH);
  feedback.push(record);
  writeJSON(FEEDBACK_PATH, feedback);

  // Best-effort admin notification. Fire-and-forget: never awaited into the
  // response path, and its own try/catch swallows failures — so a mail error
  // can never lose the (already-saved) feedback or surface an error to the member.
  sendFeedbackNotification(record).catch(() => {});

  res.json({ success: true });
});

module.exports = router;
