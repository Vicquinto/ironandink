(function () {
  'use strict';

  let currentGuide    = null;
  let selectedRating  = 0;
  let abortController = null;
  let studyGenerated  = false;
  let savedStudyId    = null;   // set once the current draft has been persisted
  var selectedLength  = 'Short';
  var selectedType    = 'doctrinal';

  // Branch lineage queued by a "Further Studies" click. These are non-null ONLY
  // between a branch click and the very next generate. pendingBranchTopic is the
  // guard: at generate time we apply the lineage only if the topic being
  // generated still equals the topic the branch click queued — so a from-scratch
  // study, a curated pick, or an Appointed Study can never inherit stale lineage.
  var pendingParentId    = null;
  var pendingRootId      = null;
  var pendingBranchTopic = null;
  var pendingSourcePrompt = null; // exact prompt text the queued branch came from (provenance)
  var branchSaving       = false; // guards the auto-save round-trip against double-clicks

  // ── DOM refs ──────────────────────────────────────────────────────────────
  const topicInput       = document.getElementById('topicInput');
  const generateBtn      = document.getElementById('generateBtn');
  // Resolved here with the other refs, not beside its handlers below: branch mode
  // can engage during top-level init (the Library-consume path calls
  // showBranchNote before that point), and setSuggestVisible must find the button.
  const suggestTypeBtn   = document.getElementById('suggestTypeBtn');
  const studyLoading     = document.getElementById('studyLoading');
  const loadingTopicName = document.getElementById('loadingTopicName');
  const stopBtn          = document.getElementById('stopGenerationBtn');
  const guideArea       = document.getElementById('guideArea');
  const guideTitle      = document.getElementById('guideTitle');
  const guideBadge      = document.getElementById('guideBadge');
  const guideTypeBadge  = document.getElementById('guideTypeBadge');
  const guideBody       = document.getElementById('guideBody');
  const saveLibraryBtn  = document.getElementById('saveLibraryBtn');
  const dismissGuideBtn = document.getElementById('dismissGuideBtn');
  const savePanel       = document.getElementById('savePanel');
  const saveTopicInput  = document.getElementById('saveTopicInput');
  const saveTagsInput   = document.getElementById('saveTagsInput');
  const saveShareInput  = document.getElementById('saveShareInput');
  const confirmSaveBtn  = document.getElementById('confirmSaveBtn');
  const cancelSaveBtn   = document.getElementById('cancelSaveBtn');
  const topicBrowser    = document.getElementById('topicBrowser');
  const stars           = document.querySelectorAll('.star');
  const fontDecBtn        = document.getElementById('fontDecBtn');
  const fontResetBtn      = document.getElementById('fontResetBtn');
  const fontIncBtn        = document.getElementById('fontIncBtn');
  const studyTypePicker   = document.getElementById('studyTypePicker');
  const guideReadingLevel  = document.getElementById('guideReadingLevel');
  const guideLength        = document.getElementById('guideLength');
  const levelsLineStudy    = document.getElementById('studyLevelsLineStudy');
  const levelsLink         = document.getElementById('studyLevelsLink');

  // ── The member's levels ─────────────────────────────────────────────────────
  // Both are set in Settings only; the server reads them for every study and
  // ignores any level a page sends. The page shows them in one quiet line
  // (#studyLevelsLine, rendered by the server from the same settings). Explore
  // has no study level, so that part of the line is hidden while it is selected.
  function updateLevelsLine() {
    if (levelsLineStudy) levelsLineStudy.hidden = (selectedType === 'explore');
  }

  // Going to Settings from the line and coming back in the same tab keeps the
  // topic and study type as they were (sessionStorage: this tab only, kept for
  // 30 minutes, used once).
  var RETURN_KEY = 'ironink.studyCreatorReturn';
  if (levelsLink) {
    levelsLink.addEventListener('click', function () {
      try {
        sessionStorage.setItem(RETURN_KEY, JSON.stringify({
          topic: topicInput ? topicInput.value : '', type: selectedType, at: Date.now(),
        }));
      } catch (e) { /* storage unavailable — nothing to keep */ }
    });
  }

  // The topic browser shows in the input/browser state.
  function applyBrowserVisibility() {
    if (topicBrowser) topicBrowser.style.display = 'block';
  }

  // Topic-box hint for the selected type (only Opposing Views has its own).
  var DEFAULT_TOPIC_PLACEHOLDER = topicInput ? topicInput.placeholder : '';
  var TYPE_PLACEHOLDERS = { opposing: 'e.g. Islam, evolution, Roman Catholicism, or the problem of evil' };
  function updateTopicPlaceholder() {
    if (topicInput) topicInput.placeholder = TYPE_PLACEHOLDERS[selectedType] || DEFAULT_TOPIC_PLACEHOLDER;
  }

  // The selected type's hint line under the topic row (the card's data-hint,
  // from lib/study-types.js). textContent only; hidden for types without one.
  var typeHintEl = document.getElementById('studyTypeHint');
  function updateTypeHint() {
    if (!typeHintEl) return;
    var opt  = studyTypePicker && studyTypePicker.querySelector('.study-type-option[data-type="' + selectedType + '"]');
    var hint = (opt && opt.getAttribute('data-hint')) || '';
    typeHintEl.textContent = hint;
    typeHintEl.hidden = !hint;
  }

  // ── Study-type picker ────────────────────────────────────────────────────────
  // A type change updates the topic placeholder, the type's hint line and the
  // levels line (Explore shows only the reading level).
  function updateLevelVisibility() {
    updateTopicPlaceholder();
    updateTypeHint();
    updateLevelsLine();
  }
  if (studyTypePicker) {
    studyTypePicker.querySelectorAll('.study-type-option').forEach(function (opt) {
      opt.addEventListener('click', function () {
        // A disabled option (Explore, while a branch is queued) is inert: clicking
        // it must not change the selection — but it must not be silent either.
        // Surface the same on-card explanation the user gets on hover.
        if (opt.classList.contains('is-disabled')) { flashExploreLockTip(opt); return; }
        studyTypePicker.querySelectorAll('.study-type-option').forEach(function (o) {
          o.classList.remove('study-type-option--active');
          o.setAttribute('aria-checked', 'false');
        });
        opt.classList.add('study-type-option--active');
        opt.setAttribute('aria-checked', 'true');
        selectedType = opt.dataset.type || 'doctrinal';
        updateLevelVisibility();
        // Picking a type by hand supersedes any suggestion — leaving the reason
        // beside a different selection would misrepresent what was recommended.
        clearSuggestNote();
      });
    });
    updateLevelVisibility(); // reflect the default selection on load
  }

  // ── Font size control ─────────────────────────────────────────────────────
  var FONT_DEFAULT = 16;
  var FONT_MIN     = 12;
  var FONT_MAX     = 28;
  var FONT_STEP    = 2;
  var studyFontSize = parseInt(localStorage.getItem('ironink_study_font_size'), 10) || FONT_DEFAULT;

  function applyFontSize(size) {
    studyFontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, size));
    guideBody.style.fontSize = studyFontSize + 'px';
    localStorage.setItem('ironink_study_font_size', studyFontSize);
  }

  applyFontSize(studyFontSize);

  if (fontDecBtn) {
    fontDecBtn.addEventListener('click',   function () { applyFontSize(studyFontSize - FONT_STEP); });
    fontResetBtn.addEventListener('click', function () { applyFontSize(FONT_DEFAULT); });
    fontIncBtn.addEventListener('click',   function () { applyFontSize(studyFontSize + FONT_STEP); });
  }

  // ── Prefill from dialogue gap analysis ───────────────────────────────────
  var urlPrefill = new URLSearchParams(window.location.search).get('studyNext');
  if (urlPrefill && topicInput) { topicInput.value = urlPrefill; topicInput.focus(); }

  // Back from Settings (the levels line's link): put the topic and study type
  // back as the member left them. A ?studyNext= prefill wins over it.
  (function restoreAfterSettings() {
    var saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(RETURN_KEY) || 'null');
      sessionStorage.removeItem(RETURN_KEY);
    } catch (e) { saved = null; }
    if (!saved || typeof saved !== 'object' || !(Date.now() - (saved.at || 0) < 30 * 60 * 1000)) return;
    if (typeof saved.type === 'string' && saved.type) applyBranchDefaultType(saved.type);
    if (!urlPrefill && topicInput && typeof saved.topic === 'string' && saved.topic) {
      topicInput.value = saved.topic;
      if (typeof syncSuggestEnabled === 'function') syncSuggestEnabled();
    }
  })();

  // A link may also name the study type (Devotional: ?studyNext=...&studyType=scripture).
  // Only a type that has a card here counts; anything else leaves the page as it
  // was. It fills in the page and nothing more: the member clicks Generate.
  var urlType = new URLSearchParams(window.location.search).get('studyType');
  if (urlPrefill && urlType && studyTypePicker &&
      Array.from(studyTypePicker.querySelectorAll('.study-type-option')).some(function (o) { return o.dataset.type === urlType; })) {
    applyBranchDefaultType(urlType);
  }

  // ── Consume pending branch lineage handed off from the Library (4c) ──────────
  // When a Further-Studies button is clicked in the Library, library.js writes
  // {parentId, rootId, parentTopic, topic} to sessionStorage and navigates here
  // with ?studyNext=<topic>. Lineage never rides in the URL (privacy) — only the
  // topic does. Read the blob ONCE, clear it immediately (consume-once, so a later
  // manual /study visit can't inherit stale lineage), then apply it into 4b's
  // existing pending* module vars ONLY if its topic matches the prefilled topic.
  // From there the generate-time guard and save builders (4b) work unchanged.
  try {
    var pendingRaw = sessionStorage.getItem('ironBranchPending');
    if (pendingRaw) {
      sessionStorage.removeItem('ironBranchPending'); // consume-once, before any parse can throw
      var pending = JSON.parse(pendingRaw);
      // Topic-match guard: only adopt lineage if the stored branch topic equals
      // the topic we actually prefilled. A mismatch (or malformed blob) is ignored,
      // so a stale/foreign parent can never be stamped onto this study.
      if (pending && pending.topic && urlPrefill && pending.topic === urlPrefill) {
        pendingParentId     = pending.parentId || null;
        pendingRootId       = pending.rootId   || null;
        pendingBranchTopic  = pending.topic;
        pendingSourcePrompt = pending.sourcePrompt || pending.topic; // provenance (fallback to topic)
        showBranchNote(pending.parentTopic); // "Branching from: <parent study>"
        applyBranchDefaultType();            // Library branches default the picker to Pathway too

      }
    }
  } catch (err) { /* malformed blob — already cleared; lineage stays null */ }

  // ── Length picker ─────────────────────────────────────────────────────────
  var lengthPicker = document.getElementById('studyLengthPicker');
  if (lengthPicker) {
    lengthPicker.querySelectorAll('.study-length-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        lengthPicker.querySelectorAll('.study-length-btn').forEach(function (b) {
          b.classList.remove('study-length-btn--active');
        });
        btn.classList.add('study-length-btn--active');
        selectedLength = btn.dataset.length;
      });
    });
  }

  // ── Accordion ─────────────────────────────────────────────────────────────
  document.querySelectorAll('.topic-cat-header').forEach(function (btn) {
    btn.addEventListener('click', function () {
      btn.closest('.topic-category').classList.toggle('open');
    });
  });

  // ── Generate "ready" cue ─────────────────────────────────────────────────
  // When a curated topic or story is loaded into the box (but not yet generated),
  // draw the eye to Generate with a gentle glow + one-time pulse. Re-triggering the
  // pulse requires removing the class, forcing reflow, then re-adding it — so tapping
  // a second story re-cues rather than sitting statically lit.
  function markGenerateReady() {
    if (!generateBtn) return;
    generateBtn.classList.remove('is-ready');
    void generateBtn.offsetWidth; // force reflow so the keyframe restarts
    generateBtn.classList.add('is-ready');
  }
  function clearGenerateReady() {
    if (generateBtn) generateBtn.classList.remove('is-ready');
  }

  // ── Topic item click — populate input only, do not generate ──────────────
  document.querySelectorAll('.topic-item').forEach(function (btn) {
    btn.addEventListener('click', function () {
      clearPendingLineage(); // picking a curated topic is a fresh, non-branch intent
      topicInput.value = btn.dataset.topic;
      markGenerateReady();
      checkExisting();
      generateBtn.focus();
    });
  });

  // ── "You already have a study on this" notice ─────────────────────────────
  // The server looks in the member's saved studies as they are now (POST
  // /api/study-map/existing), so a deleted study never shows. The notice appears
  // when a topic is typed or filled in. Generate Study is the only way to create:
  // pressed before the notice was shown for a topic, it asks first and, on a match,
  // shows the notice instead; the next press generates. Each topic is asked about
  // once. If the check fails or is slow, Generate simply goes ahead.
  var EXIST_WAIT_MS = 4000;
  var existShownFor = Object.create(null);   // topics the notice has been shown for
  var existNotice   = null;                  // { key, id } while the notice is up
  var existSeq      = 0;                     // the latest check; older answers are dropped
  var existHolding  = null;                  // the topic a pressed Generate is waiting on
  var existTimer    = null;

  function topicKey(s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); }

  // Resolves with the server's answer, or null if the check failed or took too long.
  function askServer(url, body) {
    var opts = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' };
    var ask = fetch(url, opts)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { return d && d.success ? d : null; })
      .catch(function () { return null; });
    var late = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, EXIST_WAIT_MS); });
    return Promise.race([ask, late]);
  }

  function existBox() {
    var el = document.getElementById('studyDupNotice');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'studyDupNotice';
    el.className = 'study-dup-notice';
    el.setAttribute('role', 'status');
    el.hidden = true;
    var bar = document.querySelector('.study-search-bar');
    if (bar && bar.parentNode) bar.parentNode.insertBefore(el, bar.nextSibling);
    return el;
  }
  function hideExisting() {
    var el = document.getElementById('studyDupNotice');
    if (el) { el.hidden = true; el.textContent = ''; }
    existNotice = null;
  }
  // Built with DOM nodes and textContent only — the title is the member's own text.
  function showExisting(key, match) {
    existShownFor[key] = true;
    if (existNotice && existNotice.key === key && existNotice.id === match.id) return;
    var el = existBox();
    el.textContent = '';
    var msg = document.createElement('span');
    msg.className = 'study-dup-text';
    msg.appendChild(document.createTextNode('You already have ' + (match.type || 'a') + ' study on '));
    var strong = document.createElement('strong');
    strong.textContent = match.topic;
    msg.appendChild(strong);
    var when = match.savedAt ? new Date(match.savedAt) : null;
    msg.appendChild(document.createTextNode(
      (when && !isNaN(when) ? ' from ' + when.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '') +
      '. Open it, or press Generate Study to make a new one.' + (match.archived ? ' It is in your archive.' : '')));
    var open = document.createElement('button');
    open.type = 'button';
    open.className = 'study-dup-btn';
    open.textContent = 'Open it';
    open.addEventListener('click', function () { openExisting(match.id, open); });
    el.appendChild(msg);
    el.appendChild(open);
    el.hidden = false;
    existNotice = { key: key, id: match.id };
  }

  // Still there: open it. Gone: say so in place of the notice, until the topic
  // changes. If that can't be checked, the Library opens and says what it finds.
  function openExisting(id, btn) {
    var key = existNotice ? existNotice.key : '';
    existSeq++;   // a check still on its way must not clear what this shows
    btn.disabled = true;
    askServer('/api/study-map/existing/' + encodeURIComponent(id)).then(function (d) {
      btn.disabled = false;
      if (d && d.exists === false) {
        if (studyInProgress || topicKey(topicInput.value) !== key) return;   // the member has moved on
        hideExisting();
        var box = existBox();
        box.textContent = 'That study is no longer in your Library.';
        box.hidden = false;
        return;
      }
      window.location.href = '/library?open=' + encodeURIComponent(id);
    });
  }

  // Show, update or clear the notice for the topic now in the box. Never stops anything.
  function checkExisting() {
    clearTimeout(existTimer);
    var topic = topicInput.value.trim(), key = topicKey(topic);
    if (!existNotice || existNotice.key !== key) hideExisting();
    if (key.length < 2 || studyInProgress || existHolding === key) return;
    existHolding = null;   // a press waiting on some other topic is off
    var seq = ++existSeq;
    askServer('/api/study-map/existing', { topic: topic }).then(function (d) {
      if (!d || seq !== existSeq || studyInProgress || topicKey(topicInput.value) !== key) return;
      if (d.match) showExisting(key, d.match); else hideExisting();
    });
  }
  function checkExistingSoon() {
    if (!existNotice || existNotice.key !== topicKey(topicInput.value)) hideExisting();
    existSeq++;
    existHolding = null;   // the topic changed after Generate was pressed: that press is off
    clearTimeout(existTimer);
    existTimer = setTimeout(checkExisting, 500);
  }
  // Coming back to this page: a notice still up is checked again.
  function recheckExisting() { if (existNotice && !document.hidden) checkExisting(); }
  document.addEventListener('visibilitychange', recheckExisting);
  window.addEventListener('pageshow', function (e) { if (e.persisted) recheckExisting(); });

  // Generate Study, or Enter in the topic box.
  function pressGenerate() {
    if (studyInProgress) return;
    var topic = topicInput.value.trim(), key = topicKey(topic);
    if (!topic) { topicInput.focus(); return; }
    clearGenerateReady(); // generation started — drop the "loaded" cue
    if (existShownFor[key]) { generateGuide(topic); return; }
    if (existHolding === key) return;   // this press is already being checked
    clearTimeout(existTimer);
    existHolding = key;
    var seq = ++existSeq;
    askServer('/api/study-map/existing', { topic: topic }).then(function (d) {
      if (seq !== existSeq) return;
      existHolding = null;
      if (topicKey(topicInput.value) !== key) return;
      if (d && d.match) showExisting(key, d.match);
      else generateGuide(topic);
    });
  }

  // ── Generate button ────────────────────────────────────────────────────────
  generateBtn.addEventListener('click', pressGenerate);

  topicInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      if (studyInProgress) { e.preventDefault(); return; }
      if (topicInput.value.trim()) pressGenerate();
    }
  });

  // Once the user starts typing their own topic, the "loaded a curated topic" cue
  // no longer applies — drop it.
  topicInput.addEventListener('input', clearGenerateReady);
  topicInput.addEventListener('input', checkExistingSoon);

  // ── Further Studies → clickable branch suggestions ───────────────────────────
  // The anchor-matching / button-building core now lives in the shared module
  // /js/enhance-further-studies.js (window.enhanceFurtherStudies), loaded before
  // this script — the same consolidation pattern as renderMarkdown. Do not
  // reintroduce a private copy here; edit the shared module so the study page and
  // the Library view upgrade Further-Studies lines identically. The study page's
  // own delegated click handler on #guideBody (below) stays here — it is the
  // in-place branch behavior, distinct from the Library's navigate behavior.

  // Small "Branching from: …" banner shown above the type picker while a branch
  // is queued. Created lazily and reused.
  function showBranchNote(parentTopic) {
    var note = document.getElementById('branchNote');
    if (!note) {
      note = document.createElement('div');
      note.id = 'branchNote';
      note.className = 'branch-note';
      if (studyTypePicker && studyTypePicker.parentNode) {
        studyTypePicker.parentNode.insertBefore(note, studyTypePicker);
      }
    }
    note.textContent = 'Branching from: ';
    var strong = document.createElement('strong');
    strong.textContent = parentTopic || 'this study';
    note.appendChild(strong);

    note.style.display = 'block';
    // Explore is journey-starting; a branch continues one. The "why" now lives on
    // the Explore card itself (hover + click tooltip), naming this parent topic.
    disableExploreOption(parentTopic);
    // A branch already has its type decided; suggesting another would just muddle
    // it. Driven from here (and re-shown in clearBranchNote) so the button can
    // never be left visible in branch mode, whichever path queued the branch.
    setSuggestVisible(false);
  }
  function clearBranchNote() {
    var note = document.getElementById('branchNote');
    if (note) { note.style.display = 'none'; note.textContent = ''; }
    enableExploreOption(); // single consistent un-disable point (every clear path calls this)
    setSuggestVisible(true);
  }

  // ── Suggest a study type ────────────────────────────────────────────────────
  // Asks the AI which of the seven types fits the typed topic, then highlights it
  // in the picker with a one-line reason. Purely advisory: nothing is disabled,
  // the picker stays live, and the member's selection at Generate always wins.
  // Fires only on an explicit button click — never on typing, blur or focus.
  var suggestBusy = false;

  // A suggestion is only meaningful where there is a picker to highlight. Rooms
  // generate studies but have no type picker, so if this file is ever loaded on
  // such a view every entry point below no-ops rather than half-running — a
  // button that resolves to nothing, or a note explaining a highlight that
  // cannot appear. Checked at each entry point, not once at load, so it holds
  // however the flow is reached.
  function suggestAvailable() {
    return !!(suggestTypeBtn && studyTypePicker);
  }

  function setSuggestVisible(visible) {
    if (!suggestAvailable()) return;
    suggestTypeBtn.style.display = visible ? '' : 'none';
    if (!visible) clearSuggestNote();
  }

  // Enabled only with a topic to classify. Left alone while a request is in
  // flight so the in-progress label isn't overwritten by an input event.
  function syncSuggestEnabled() {
    if (!suggestAvailable() || suggestBusy) return;
    suggestTypeBtn.disabled = !(topicInput && topicInput.value.trim());
  }

  // Sibling of #branchNote, deliberately NOT the same element: branch mode owns
  // that one, and a queued branch plus a suggestion would otherwise overwrite
  // each other. Same insertion point and styling so the two read alike.
  function suggestNoteEl() {
    if (!suggestAvailable()) return null;   // nothing to attach the note to
    var note = document.getElementById('suggestNote');
    if (!note) {
      note = document.createElement('div');
      note.id = 'suggestNote';
      note.className = 'branch-note';
      note.style.display = 'none';
      if (studyTypePicker && studyTypePicker.parentNode) {
        // Directly beneath the picker: the note explains the highlight, so it
        // reads after the cards rather than before them. (#branchNote stays
        // above the picker — that one is branch mode's and is unchanged.)
        studyTypePicker.parentNode.insertBefore(note, studyTypePicker.nextSibling);
      }
    }
    return note;
  }

  function showSuggestNote(typeKey, reason) {
    var note = suggestNoteEl();
    if (!note) return;
    note.textContent = 'Suggested: ';
    var strong = document.createElement('strong');
    var opt    = studyTypePicker && studyTypePicker.querySelector('.study-type-option[data-type="' + typeKey + '"]');
    var label  = opt && opt.querySelector('.study-type-name');
    // Show the card's own label — `people` reads as "Subject" in the picker, so the
    // raw key would name a type the member cannot see.
    strong.textContent = label ? label.textContent : typeKey;
    note.appendChild(strong);
    note.appendChild(document.createTextNode(' — ' + reason + ' You can still pick any type.'));
    note.style.display = 'block';
  }

  function showSuggestError(msg) {
    var note = suggestNoteEl();
    if (!note) return;
    note.textContent = msg;
    note.style.display = 'block';
  }

  // A reason shown next to a different selection would be misleading, so it is
  // cleared whenever the topic or the chosen type moves away from what was suggested.
  function clearSuggestNote() {
    var note = document.getElementById('suggestNote');
    if (note) { note.style.display = 'none'; note.textContent = ''; }
  }

  // No picker means no suggestion to make: leave the button unwired and hidden
  // rather than letting it fire a request whose answer could not be applied.
  if (suggestTypeBtn && !studyTypePicker) {
    suggestTypeBtn.style.display = 'none';
  }

  if (suggestAvailable()) {
    suggestTypeBtn.addEventListener('click', async function () {
      var topic = topicInput ? topicInput.value.trim() : '';
      if (!topic || suggestBusy) return;

      suggestBusy = true;
      suggestTypeBtn.disabled    = true;
      suggestTypeBtn.textContent = 'Thinking…';
      clearSuggestNote();

      try {
        var res = await fetch('/api/study/suggest-type', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ topic: topic }),
        });
        var data = await res.json();
        if (data && data.success) {
          applyBranchDefaultType(data.type);   // highlight only — never locks
          showSuggestNote(data.type, data.reason);
        } else {
          // Picker deliberately untouched on failure.
          showSuggestError((data && data.error) || 'Could not suggest a type. Please try again.');
        }
      } catch (err) {
        showSuggestError('Could not suggest a type. Please try again.');
      } finally {
        suggestBusy = false;
        suggestTypeBtn.textContent = 'Suggest a study type';
        syncSuggestEnabled();
      }
    });
  }

  // Reflect the topic the page loaded with — the button ships disabled in the
  // markup, but a ?topic= prefill or a queued branch means there may already be
  // one, and no 'input' event fires for a programmatic value.
  syncSuggestEnabled();

  // ── Branch-mode Explore lock ────────────────────────────────────────────────
  // Explore is for STARTING a study journey; a branch CONTINUES one and must use a
  // bounded type. While a branch is queued we disable (never hide) the Explore
  // picker option. disable is driven from showBranchNote, enable from
  // clearBranchNote — so both engage points (queueBranch, on-load consume) and
  // every clear path (typing, curated pick, dismiss, post-generate reset) stay in
  // sync through one pair of functions.
  var exploreTipTimer = null; // click-flash auto-hide timer for the Explore lock tip

  function exploreOption() {
    return studyTypePicker
      ? studyTypePicker.querySelector('.study-type-option[data-type="explore"]')
      : null;
  }
  // The card-anchored explanation, naming the parent when we have it and falling
  // back to a generic phrasing when we don't. Shown on hover (CSS) and on click.
  function exploreLockMessage(parentTopic) {
    var t = (parentTopic && String(parentTopic).trim()) ? String(parentTopic).trim() : '';
    return t
      ? 'Explore is for starting a new study journey. Since you’re branching from “' + t + '”, choose a focused study type.'
      : 'Explore is for starting a new study journey. Since you’re branching from another study, choose a focused study type.';
  }
  // Build (or refresh) the tooltip element on the Explore card with the message.
  function attachExploreLockTip(opt, parentTopic) {
    var tip = opt.querySelector('.explore-lock-tip');
    if (!tip) {
      tip = document.createElement('span');
      tip.className = 'explore-lock-tip';
      tip.setAttribute('role', 'tooltip');
      opt.appendChild(tip);
    }
    tip.textContent = exploreLockMessage(parentTopic);
  }
  // Click feedback: surface the SAME explanation immediately, then auto-hide.
  function flashExploreLockTip(opt) {
    var tip = opt.querySelector('.explore-lock-tip');
    if (!tip) return;
    tip.classList.add('is-visible');
    if (exploreTipTimer) clearTimeout(exploreTipTimer);
    exploreTipTimer = setTimeout(function () {
      tip.classList.remove('is-visible');
      exploreTipTimer = null;
    }, 2800);
  }
  function disableExploreOption(parentTopic) {
    var opt = exploreOption();
    if (!opt) return;
    opt.classList.add('is-disabled');
    opt.setAttribute('aria-disabled', 'true');
    attachExploreLockTip(opt, parentTopic); // hover/click "why", naming the parent
    // A disabled type must never be the active selection: fall back to the branch
    // default (Pathway). This is the defensive path in case Explore was somehow
    // active when branch mode began.
    if (selectedType === 'explore') {
      applyBranchDefaultType();
    }
  }
  function enableExploreOption() {
    var opt = exploreOption();
    if (!opt) return;
    opt.classList.remove('is-disabled');
    opt.removeAttribute('aria-disabled');
    // Tear the tooltip down completely so nothing lingers outside branch mode.
    if (exploreTipTimer) { clearTimeout(exploreTipTimer); exploreTipTimer = null; }
    var tip = opt.querySelector('.explore-lock-tip');
    if (tip) tip.remove();
  }
  // Abandon any queued branch lineage (user changed intent) and hide the banner.
  function clearPendingLineage() {
    pendingParentId    = null;
    pendingRootId      = null;
    pendingBranchTopic = null;
    pendingSourcePrompt = null;
    clearBranchNote();
  }

  // Typing a topic manually abandons a queued branch (fresh intent).
  topicInput.addEventListener('input', function () {
    if (pendingBranchTopic !== null) clearPendingLineage();
    // A new topic invalidates any suggestion made about the old one.
    clearSuggestNote();
    syncSuggestEnabled();
  });

  // Branch mode defaults the picker to Pathway — a full study that itself ends in
  // a Further Studies section, so branch trees can keep growing. Fully user-changeable
  // before Generate. One place sets both selectedType and the picker UI so queueBranch,
  // the Library-consume path, and the Explore-lock fallback stay in sync.
  // Defaults to 'pathway' so the branch-mode callers below are unchanged; the
  // "Suggest a study type" flow passes the suggested key instead. Selecting a
  // type here is a starting point, never a lock — the picker stays live and
  // whatever is selected at Generate wins.
  function applyBranchDefaultType(type) {
    var target = type || 'pathway';
    // A type with no card here (a retired type such as Open, from an old idea
    // or a stale page) shows Doctrinal — the same fallback the server applies.
    if (studyTypePicker && !studyTypePicker.querySelector('.study-type-option[data-type="' + target + '"]')) target = 'doctrinal';
    selectedType = target;
    if (studyTypePicker) {
      studyTypePicker.querySelectorAll('.study-type-option').forEach(function (o) {
        var isDefault = (o.dataset.type === target);
        o.classList.toggle('study-type-option--active', isDefault);
        o.setAttribute('aria-checked', isDefault ? 'true' : 'false');
      });
    }
    updateLevelVisibility();
  }

  // ── Study Planner bridge ─────────────────────────────────────────────────────
  // "Build this study" in the planner (study-planner.js) fills the creator here:
  // type and subject — already validated server-side against the real options.
  // Like a curated pick it's a fresh intent (no branch lineage), and like a
  // suggestion it never locks anything: the member reviews and clicks Generate
  // as usual. Levels are never filled in: they come from Settings. A level an
  // old idea or plan still carries is ignored.
  window.__ironStudyCreator = {
    fill: function (plan) {
      if (!plan || !plan.subject || !topicInput) return false;
      clearPendingLineage();
      clearSuggestNote();
      // A type with no card (retired, e.g. Open) becomes Doctrinal inside
      // applyBranchDefaultType, so an old idea never leaves a stale selection.
      if (studyTypePicker && plan.type) {
        applyBranchDefaultType(plan.type);
      }
      topicInput.value = plan.subject;
      syncSuggestEnabled();
      markGenerateReady();
      checkExisting();
      return true;
    },
    // A topic put in the box some other way (Appointed Study).
    topicFilled: checkExisting,
  };

  // Queue an in-place branch generate against a known parent id. Sets the pending
  // lineage, pre-fills the topic, defaults the picker, shows the note, scrolls up.
  // Does NOT auto-generate; the user reviews the type and clicks Generate.
  //  • rootId: if the on-screen study is itself a branch, share its root; else the
  //    parent is a root, so its own id is the root.
  function queueBranch(topic, parentId) {
    pendingParentId    = parentId || null;
    pendingRootId      = (currentGuide && currentGuide.rootId)
      ? currentGuide.rootId
      : (parentId || null);
    pendingBranchTopic = topic;
    pendingSourcePrompt = topic; // provenance: the exact prompt this branch came from

    // Programmatic .value set does NOT fire 'input', so it won't self-abandon the
    // lineage we just queued.
    if (topicInput) { topicInput.value = topic; checkExisting(); }

    // Default the type to Pathway but keep it fully user-changeable; reflect the
    // default in the picker UI. The user's picker choice at Generate wins.
    applyBranchDefaultType();

    // Surface the queued branch and send the user up to review + Generate.
    showBranchNote(currentGuide && currentGuide.topic);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (topicInput) topicInput.focus();
  }

  // Delegated click → QUEUE an in-place branch generate. Does NOT auto-generate.
  if (guideBody) {
    guideBody.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.branch-suggestion') : null;
      if (!btn || !guideBody.contains(btn)) return;
      var topic = btn.getAttribute('data-branch-topic') || '';
      if (!topic) return;
      if (branchSaving) return; // an auto-save is already in flight; ignore extra clicks

      // Already-saved parent: queue immediately against its existing id.
      if (savedStudyId) { queueBranch(topic, savedStudyId); return; }

      // Unsaved parent: it must be persisted FIRST so the child can link to a real
      // id — generating the child would otherwise replace it in-page and lose it
      // (no navigation, so the save-guard never fires). Persist via the existing
      // notepad bridge, then link. Do NOT queue lineage or show the note until the
      // id is confirmed, so "Branching from …" is always truthful.
      if (!currentGuide || !window.__ironStudyDraft || typeof window.__ironStudyDraft.save !== 'function') {
        showToast("Couldn't save the current study to branch from it — please try again.", true);
        return;
      }
      branchSaving = true;
      window.__ironStudyDraft.save(function (err, saved) {
        branchSaving = false;
        if (err || !saved || !saved.id) {
          // Fail visibly rather than silently dropping the branch link. The bridge
          // did not persist, so no lineage is queued; the user stays on the study.
          showToast("Couldn't save the current study to branch from it — please try again.", true);
          return;
        }
        // The bridge's markStudySaved() has already set savedStudyId, cleared the
        // unsaved guard, and bound the notepad. Link the child to the new id.
        queueBranch(topic, saved.id);
      });
    });
  }

  // ── Star rating ────────────────────────────────────────────────────────────
  stars.forEach(function (star) {
    star.addEventListener('mouseover', function () { highlightStars(parseInt(star.dataset.val)); });
    star.addEventListener('mouseout',  function () { highlightStars(selectedRating); });
    star.addEventListener('click',     function () {
      selectedRating = parseInt(star.dataset.val);
      highlightStars(selectedRating);
    });
  });

  function highlightStars(count) {
    stars.forEach(function (s) {
      s.classList.toggle('active', parseInt(s.dataset.val) <= count);
    });
  }

  // ── Stop button ────────────────────────────────────────────────────────────
  if (stopBtn) {
    stopBtn.addEventListener('click', function () {
      if (abortController) {
        abortController.abort();
      }
    });
  }

  // ── Patience loading screen — rotating Scripture verses ────────────────────
  // Reuses the Verse-of-the-Day pool injected as window.STUDY_VERSES. NOTE: the
  // verse pool is read LAZILY (inside the functions below), never cached at init —
  // study.js can load before the inline <script> that assigns window.STUDY_VERSES,
  // so caching it at init would freeze an empty array. Reading fresh makes the
  // script-tag ordering irrelevant.
  var verseTextEl  = document.getElementById('studyVerseText');
  var verseRefEl   = document.getElementById('studyVerseRef');
  var verseCopyEl  = document.getElementById('studyVerseCopyright');
  var verseRotator = document.getElementById('studyVerseRotator');
  var verseTimer   = null;   // the one timer: the next step of the verse on screen

  // How long each verse stays, all in milliseconds. Reading time is base + perWord
  // for each word of the verse (not its reference or credit line), kept between min
  // and max, and counted from the moment the verse has fully faded in.
  var VERSE_TIMING = {
    base:    4000,
    perWord: 450,
    min:     10000,
    max:     45000,
    fadeOut: 200,   // the old verse fades this long before the new one replaces it
    fadeIn:  500,   // keep equal to the opacity transition on .study-verse-rotator (styles.css)
  };

  function verseReadingTime(text) {
    var words = String(text || '').split(/[\s\u2014]+/).filter(function (w) { return /[a-z0-9]/i.test(w); }).length;
    return Math.min(VERSE_TIMING.max, Math.max(VERSE_TIMING.min, VERSE_TIMING.base + VERSE_TIMING.perWord * words));
  }

  var lastVerseIdx = -1;

  function getVersePool() {
    return (window.STUDY_VERSES && window.STUDY_VERSES.length) ? window.STUDY_VERSES : [];
  }

  function paintVerse() {
    var versePool = getVersePool(); // read fresh every call
    if (!versePool.length || !verseTextEl) return;
    var idx = Math.floor(Math.random() * versePool.length);
    // Avoid repeating the same verse twice in a row.
    if (versePool.length > 1 && idx === lastVerseIdx) idx = (idx + 1) % versePool.length;
    lastVerseIdx = idx;
    var v = versePool[idx];
    // Fade out, swap, fade back in for a gentle transition.
    if (verseRotator) verseRotator.classList.remove('is-visible');
    verseTimer = setTimeout(function () {
      verseTextEl.textContent = '“' + v.text + '”';
      // Label matches the source actually served (NASB 1995 primary, ASV fallback),
      // with the Lockman notice shown only when NASB text is displayed.
      var source = v.source || 'ASV';
      if (verseRefEl) verseRefEl.textContent = v.ref + ' — ' + source;
      if (verseCopyEl) {
        verseCopyEl.textContent = (source === 'NASB 1995' && window.NASB_ATTRIBUTION)
          ? window.NASB_ATTRIBUTION : '';
      }
      if (verseRotator) verseRotator.classList.add('is-visible');
      verseTimer = setTimeout(paintVerse, VERSE_TIMING.fadeIn + verseReadingTime(v.text));
    }, VERSE_TIMING.fadeOut);
  }

  function startVerseRotation() {
    var versePool = getVersePool(); // read fresh every call
    if (!versePool.length) return;
    stopVerseRotation();
    lastVerseIdx = -1;
    paintVerse();   // each verse sets the timer for the next
  }

  function stopVerseRotation() {
    if (verseTimer) { clearTimeout(verseTimer); verseTimer = null; }
  }

  // ── Guide generation ───────────────────────────────────────────────────────
  var STUDY_UNFINISHED = "We couldn't finish this study. Please try again.";

  // One study at a time: while one is being written, Generate Study and the
  // topic box's Enter/Go key do nothing. Locked just before the request and
  // always unlocked in its finally — finished, failed or stopped.
  var studyInProgress = false;
  function setStudyLock(locked) {
    studyInProgress = locked;
    if (generateBtn) {
      generateBtn.disabled = locked;
      if (locked) generateBtn.setAttribute('aria-busy', 'true');
      else generateBtn.removeAttribute('aria-busy');
    }
  }

  async function generateGuide(topic) {
    if (studyInProgress) return; // a study is already being written
    clearGenerateReady(); // generation started — drop any "loaded" cue (covers Enter / branch paths)
    clearTimeout(existTimer); existSeq++; existHolding = null;   // no check outlives this
    hideExisting();       // and any "you already have a study" notice
    studyGenerated = false;
    savedStudyId   = null;
    // Reset the save button in case a prior draft left it in the "saved" state.
    if (saveLibraryBtn) { saveLibraryBtn.textContent = 'Save to Library'; saveLibraryBtn.disabled = false; }
    // A new draft has no notepad binding yet.
    window.__notepadStudy = null;
    window.__notepadRerenderMarkers = null;
    if (window.__notepad) window.__notepad.clearStudy();
    showState('loading');
    loadingTopicName.textContent = topic;
    // The wait line for the type being generated: its own waitNote (the card's
    // data-wait-note, from lib/study-types.js) or the default. Every way into a
    // study — typed, curated, Appointed, Planner Build, Study Ideas, a branch —
    // generates here, so this is the one place it is set.
    var patienceMsg = document.getElementById('studyPatienceMsg');
    if (patienceMsg) {
      var typeCard = studyTypePicker && studyTypePicker.querySelector('.study-type-option[data-type="' + selectedType + '"]');
      var typeNote = typeCard && typeCard.getAttribute('data-wait-note');
      patienceMsg.textContent = typeNote || patienceMsg.getAttribute('data-default') || patienceMsg.textContent;
    }

    abortController = new AbortController();
    setStudyLock(true);

    try {
      var res  = await fetch('/api/study/generate', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        // No levels: the server reads both from the member's settings.
        body:    JSON.stringify({ topic, length: selectedLength, studyType: selectedType }),
        signal:  abortController.signal,
      });
      var data = await res.json();

      // Free-tier paywall (inert while billing is dark — the 402 never fires then).
      // A friendly upgrade prompt instead of the generic error toast.
      if (res.status === 402 && data && data.error === 'free_limit_reached') {
        showState('browser');
        var msg = (data.message || "You've used your free studies this month.")
          + ' Upgrade for unlimited studies and to host your own Live Rooms.';
        if (typeof showConfirm === 'function') {
          showConfirm(msg, 'Upgrade',
            function () { window.location.href = (data.upgradeUrl || '/pricing'); },
            function () {});
        } else {
          window.location.href = (data.upgradeUrl || '/pricing');
        }
        return;
      }

      if (!data.success) { var genErr = new Error(data.error || STUDY_UNFINISHED); genErr.fromServer = true; throw genErr; }

      currentGuide = { studyLength: selectedLength, studyType: selectedType, ...data };

      // Apply queued branch lineage ONLY if this generate is the one the branch
      // click queued — i.e. the topic still equals the branch topic. Anything else
      // (from-scratch, curated pick, Appointed Study) fails the guard and gets null
      // lineage. Then consume the queue so nothing can inherit it afterward. This
      // is the reset guarantee: lineage is non-null only for an immediately-
      // preceding branch click on this exact topic.
      if (pendingBranchTopic !== null && topic === pendingBranchTopic) {
        currentGuide.parentId     = pendingParentId;
        currentGuide.rootId       = pendingRootId;
        currentGuide.sourcePrompt = pendingSourcePrompt;
      } else {
        currentGuide.parentId     = null;
        currentGuide.rootId       = null;
        currentGuide.sourcePrompt = null;
      }
      pendingParentId    = null;
      pendingRootId      = null;
      pendingBranchTopic = null;
      pendingSourcePrompt = null;
      clearBranchNote();

      guideTitle.textContent   = data.topic;
      guideBadge.textContent   = data.translation || 'ASV';
      // The study's type, as the Library card shows it (shared study-badges.js).
      if (guideTypeBadge) guideTypeBadge.innerHTML = window.studyTypeBadge ? window.studyTypeBadge(currentGuide.studyType) : '';
      // The reading level the server actually used (the member's setting).
      if (guideReadingLevel) guideReadingLevel.innerHTML = window.studyReadingLevelLabel ? window.studyReadingLevelLabel(currentGuide.readingLevel) : '';
      // Its length: words a reader sees and reading time (study-badges.js).
      if (guideLength) guideLength.innerHTML = window.studyLengthLabel ? window.studyLengthLabel(data.content) : '';
      guideBody.innerHTML      = renderMarkdown(data.content);
      window.enhanceFurtherStudies(guideBody);
      // Opposing Views: Part 1 note, Part 2 Hide/Show, and the Writing link
      // (a fresh draft is saved first, like Teacher). Before the Teacher attach,
      // so its end block stays outside Part 2 (see opposing-views.js).
      if (currentGuide.studyType === 'opposing' && window.IronInkOpposingViews) {
        window.IronInkOpposingViews.enhance(guideBody, {
          writeLink: {
            resolveId: function (cb) {
              window.__ironStudyDraft.save(function (err, saved) { cb(err, saved && saved.id); });
            },
          },
        });
      }
      // Study with a Tutor / Teacher needs a saved study; a fresh draft is saved to the
      // Library first (same notepad bridge save), then the page opens. Mark complete
      // works the same way: the draft is saved first, then marked.
      if (window.IronInkTeacher) {
        window.IronInkTeacher.attach(guideBody, {
          resolveId: function (cb) {
            window.__ironStudyDraft.save(function (err, saved) { cb(err, saved && saved.id); });
          },
          completion: { completedAt: null, canChange: true },
        });
      }
      // Highlights, bold and underline: not saved yet, so the first mark asks to
      // save the study (study-marks.js).
      if (window.IronInkStudyMarks) window.IronInkStudyMarks.attach(guideBody, null);
      showState('guide');
      studyGenerated = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      // Tell Study Ideas (study-ideas.js) which subject was just generated, so an
      // idea built into the creator is taken off the list once its study exists.
      try {
        document.dispatchEvent(new CustomEvent('ironink:study-generated', { detail: { topic: topic } }));
      } catch (e) { /* very old browser — ideas simply stay listed */ }

    } catch (err) {
      if (err.name === 'AbortError') {
        showState('browser');
        return;
      }
      // No study text is ever shown on failure. The topic stays in the box and
      // the type, study level and reading level stay as they were, so trying
      // again is one click. A dropped connection or a gateway timeout (no JSON
      // back) gets the same plain message as an unfinished study.
      showState('browser');
      showToast(err && err.fromServer ? err.message : STUDY_UNFINISHED, true);
    } finally {
      abortController = null;
      setStudyLock(false);
    }
  }

  // A topic the page opened with (?studyNext=, a branch, or back from Settings).
  if (topicInput && topicInput.value.trim()) checkExisting();

  // ── UI state management ────────────────────────────────────────────────────
  function showState(state) {
    studyLoading.style.display = 'none';
    guideArea.style.display    = 'none';
    savePanel.style.display    = 'none';
    topicBrowser.style.display = 'none';
    stopVerseRotation(); // stop the loading-screen verse rotator on any state change

    if (state === 'loading') {
      studyLoading.style.display = 'flex';
      startVerseRotation();
    } else if (state === 'guide') {
      guideArea.style.display    = 'block';
    } else if (state === 'save') {
      savePanel.style.display    = 'block';
    } else {
      // Browser state: the topic browser.
      applyBrowserVisibility();
    }
  }

  // ── Dismiss guide ──────────────────────────────────────────────────────────
  dismissGuideBtn.addEventListener('click', function () {
    studyGenerated = false;
    currentGuide = null;
    savedStudyId = null;
    topicInput.value = '';
    checkExisting();       // clears a notice left for the old topic
    clearPendingLineage(); // drop any queued branch when the study is dismissed
    // Unbind the notepad so it doesn't linger on a dismissed draft.
    window.__notepadStudy = null;
    window.__notepadRerenderMarkers = null;
    if (window.__notepad) window.__notepad.clearStudy();
    showState('browser');
  });

  // ── Open save panel ────────────────────────────────────────────────────────
  saveLibraryBtn.addEventListener('click', function () {
    if (!currentGuide) return;
    saveTopicInput.value = currentGuide.topic;
    saveTagsInput.value  = '';
    if (saveShareInput) saveShareInput.checked = false;
    selectedRating = 0;
    highlightStars(0);
    openGroupField();
    showState('save');
  });

  cancelSaveBtn.addEventListener('click', function () {
    showState('guide');
  });

  // ── Linked Studies ─────────────────────────────────────────────────────────
  // Only for a member who has them (PLANNER_BOOT.linked). The subject the study was
  // generated from goes with the save, so the server can tell a plan's study even
  // when it is renamed here (routes/library.js).
  function addGeneratedTopic(body) {
    if (window.PLANNER_BOOT && window.PLANNER_BOOT.linked) body.generatedTopic = currentGuide.topic;
  }
  // The Save to Library form's group field; not on the page for anyone else. It is
  // filled with the group the study's plan would link it to or, once the study has
  // been saved some other way, the group it is in.
  var saveGroupInput = document.getElementById('saveGroupInput');
  var groupFilled  = null;    // what the field was filled with; null until loaded, or if it couldn't be
  var groupTouched = false, groupSeq = 0;
  function openGroupField() {
    if (!saveGroupInput) return;
    saveGroupInput.value = '';
    saveGroupInput.disabled = true;
    groupFilled = null;
    groupTouched = false;
    loadGroupField();
  }
  function loadGroupField() {
    var my = ++groupSeq, savedId = savedStudyId;
    var topic = savedId || currentGuide.parentId ? null : currentGuide.topic;   // a branch is not from a plan
    fetch('/api/linked-studies' + (topic ? '?topic=' + encodeURIComponent(topic) : ''))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (my !== groupSeq) return;
        if (!d || !d.success) throw new Error('unavailable');
        window.__ironLinkedNames.fill(document.getElementById('saveGroupNames'), d.groups);
        var inGroup = d.groups.find(function (g) { return g.studyIds.indexOf(savedId) !== -1; });
        groupFilled = savedId ? (inGroup ? inGroup.name : '') : d.planned || '';
        if (!groupTouched) saveGroupInput.value = groupFilled;
        saveGroupInput.disabled = false;
        document.getElementById('saveGroupNote').hidden = true;
      })
      .catch(function () {
        if (my === groupSeq) document.getElementById('saveGroupNote').hidden = groupFilled !== null;
      });
  }
  if (saveGroupInput) saveGroupInput.addEventListener('input', function () { groupTouched = true; });
  // What the form's field adds to the save (routes/library.js linkSavedStudy). A name
  // left as it was filled in sends nothing: the study links as it would without the form.
  function addGroupChoice(body) {
    if (!saveGroupInput) return;
    var name = window.__ironLinkedNames.clean(saveGroupInput.value);
    if (groupFilled === null || name === groupFilled) return;
    body.groupName = name;
  }

  // The saved message, with what became of the link. The longer ones stay longer.
  function showSaved(msg, data) {
    if (data.linkedTo && window.__ironStudyPlanner && window.__ironStudyPlanner.linksChanged) window.__ironStudyPlanner.linksChanged();
    if (data.linkedTo) showToast(msg + ' Linked to ' + data.linkedTo + '.', false, 5000);
    else if (data.linkFailed === 'unlink') {
      showToast(msg + ' It couldn\u2019t be taken out of its group. You can do that with the pencil in your Library.', false, 9000);
    } else if (data.linkFailed) {
      showToast(msg + (data.linkFailed === 'planned' ? ' It couldn\u2019t be linked to its group.'
        : ' If it is part of a plan, it couldn\u2019t be linked.') + ' You can link it with the pencil in your Library.', false, 9000);
    } else showToast(msg);
  }

  // True once `guide` is no longer the study in hand: another is on screen or being
  // written. A save that finishes late must not touch that one.
  function movedOn(guide) { return studyInProgress || !!(currentGuide && currentGuide !== guide); }

  // ── Confirm save ───────────────────────────────────────────────────────────
  // Every save of a study carries its saveId, so the server saves it once: if a note
  // or another tool saved it first, this updates that same study.
  var savingForm = false;
  confirmSaveBtn.addEventListener('click', async function () {
    if (!currentGuide || savingForm) return;   // a second press while the first is saving
    var guide = currentGuide;

    var body = {
      saveId:      savedStudyId || currentGuide.saveId,
      fromForm:    true,
      topic:       saveTopicInput.value.trim() || currentGuide.topic,
      content:     currentGuide.content,
      translation: currentGuide.translation,
      tags:        saveTagsInput.value,
      rating:      selectedRating,
      studyLength: currentGuide.studyLength,
      studyLevel:  currentGuide.studyLevel,
      readingLevel: currentGuide.readingLevel || null,
      studyType:   currentGuide.studyType,
      parentId:    currentGuide.parentId || null,
      rootId:      currentGuide.rootId || null,
      sourcePrompt: currentGuide.sourcePrompt || null,
      shared:      !!(saveShareInput && saveShareInput.checked),
      createdAt:   new Date().toISOString(),
    };
    addGeneratedTopic(body);
    addGroupChoice(body);
    savingForm = true;

    try {
      var res  = await fetch('/api/library/save', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      });
      var data = await res.json();

      if (data.success) {
        if (!movedOn(guide)) {
          studyGenerated = false;
          currentGuide = null;
          topicInput.value = '';
          checkExisting();   // clears a notice left for the old topic
          showState('browser');
        }
        showSaved(data.kept ? 'Saved. This study is kept in Admin > Start here.'
          : body.shared ? 'Saved to Library and shared to Community.' : 'Saved to Library.', data);
      } else {
        showToast('Error: ' + (data.error || 'Save failed.'), true);
      }
    } catch (err) {
      showToast('Error: ' + err.message, true);
    } finally {
      savingForm = false;
    }
  });

  // ── Notepad bridge: take notes on a freshly generated (unsaved) study ────────
  // The floating notepad keys everything by study id, which an unsaved draft does
  // not have yet. When the user tries to add/save a note on such a draft, the
  // tooltip (library.js) calls into this bridge to persist the study first, then
  // continues the note flow seamlessly. Saving here uses sensible defaults (no
  // tags/rating, not shared) so the user isn't forced through the full save form.
  function markStudySaved(study) {
    savedStudyId   = study.id;
    studyGenerated = false;                 // draft is persisted → drop the unload guard
    // Reflect the saved state.
    if (saveLibraryBtn) {
      saveLibraryBtn.textContent = 'Saved to Library ✓';
      saveLibraryBtn.disabled    = true;
    }
    // Bind the floating notepad to the now-saved study so notes + markers work,
    // including display-only markers injected into this page's study body.
    // `body` is the exact element markers render into; computeSelectionOccurrence
    // must count occurrences against this same container, not a hardcoded id.
    window.__notepadStudy = { id: study.id, title: study.topic, body: guideBody };
    window.__notepadRerenderMarkers = function () {
      if (window.__notepad) window.__notepad.injectMarkers(guideBody, study.id);
    };
    if (window.__notepad) {
      window.__notepad.setStudy(study.id, study.topic);
      window.__notepad.injectMarkers(guideBody, study.id);
    }
    if (window.IronInkStudyMarks) window.IronInkStudyMarks.setId(guideBody, study.id);
    // Saved while the form is open: show the group it has just gone to.
    if (saveGroupInput && savePanel.style.display === 'block') loadGroupField();
  }

  window.__ironStudyDraft = {
    // True only when an unsaved, freshly generated study is on screen.
    hasUnsaved: function () {
      return !!(studyGenerated && currentGuide && !savedStudyId);
    },
    // Persist the current draft, then invoke onDone(err, { id, title }).
    save: function (onDone) {
      if (typeof onDone !== 'function') onDone = function () {};
      if (!currentGuide) { onDone(new Error('No study to save.')); return; }
      if (savedStudyId)  { onDone(null, { id: savedStudyId, title: currentGuide.topic }); return; }

      var guide = currentGuide;
      var body = {
        saveId:      currentGuide.saveId,
        topic:       currentGuide.topic,
        content:     currentGuide.content,
        translation: currentGuide.translation,
        tags:        '',
        rating:      0,
        studyLength: currentGuide.studyLength,
        studyLevel:  currentGuide.studyLevel,
        readingLevel: currentGuide.readingLevel || null,
        studyType:   currentGuide.studyType,
        parentId:    currentGuide.parentId || null,
        rootId:      currentGuide.rootId || null,
        sourcePrompt: currentGuide.sourcePrompt || null,
        shared:      false,
        createdAt:   new Date().toISOString(),
      };
      addGeneratedTopic(body);

      fetch('/api/library/save', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(body),
      })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data.success && data.study) {
            if (!movedOn(guide)) markStudySaved(data.study);
            showSaved('Saved to Library.', data);
            onDone(null, { id: data.study.id, title: data.study.topic });
          } else {
            onDone(new Error(data.error || 'Save failed.'));
          }
        })
        .catch(function (err) { onDone(err); });
    },
  };

  // ── Markdown renderer ──────────────────────────────────────────────────────
  // renderMarkdown is now the shared global from /js/render-markdown.js, which
  // is loaded before this script. Do not redefine it locally — edit the shared
  // module so this view and the Library view always render identically.

  // ── Toast ──────────────────────────────────────────────────────────────────
  function showToast(msg, isError, ms) {
    var toast = document.createElement('div');
    toast.className = 'toast-msg' + (isError ? ' toast-error' : '');
    toast.textContent = msg;
    document.body.appendChild(toast);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { toast.classList.add('visible'); });
    });
    setTimeout(function () {
      toast.classList.remove('visible');
      setTimeout(function () { toast.remove(); }, 350);
    }, ms || 2800);
  }

  // ── Unsaved study guard ────────────────────────────────────────────────────
  window.addEventListener('beforeunload', function (e) {
    if (studyGenerated) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  document.querySelectorAll('.sidebar a').forEach(function (link) {
    link.addEventListener('click', function (e) {
      if (!studyGenerated) return;
      e.preventDefault();
      var href = link.getAttribute('href');
      showLeaveConfirm(
        'You have an unsaved study. If you leave now it will be lost.',
        function () { studyGenerated = false; window.location.href = href; },
        null
      );
    });
  });

})();
