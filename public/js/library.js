(function () {
  'use strict';

  var allStudies   = [];
  // The account in charge of Start here (GET /api/library startHere): its kept
  // studies stay in allStudies, so they open here, but no list shows them.
  var startHereInCharge = false;
  var keptIds           = new Set();
  var allDialogues = [];
  var dialoguesLoaded = false;
  var notesLoaded     = false;
  var studyBookmarks  = {};   // studyId → { sectionTitle } — "Stopped at" on the cards
  // Select mode (bulk Archive / Unarchive) on the Studies tab.
  var selectMode      = false;
  var selected        = new Set();   // ids of the selected cards (always ones in view)
  var visibleStudies  = [];          // the cards the current view shows, for Select all
  // Unfinished Teacher sessions (GET /api/teacher/in-progress): studyId ->
  // [{ kind, updatedAt }], for the "Unfinished lessons" view (value "in-progress").
  var teacherProgress       = {};
  var teacherProgressLoaded = false;
  // Study Notes (GET /api/study-notes/available): whether this member has the page,
  // and which studies have something on it.
  var studyNotesAllowed = false;
  var studyNotesIds     = new Set();
  var showingInProgress     = false;  // the view renderCards is drawing

  // ── Load studies on page load ──────────────────────────────────────────────
  async function loadStudies() {
    if (!document.getElementById('studyCardsGrid')) return;
    try {
      var res  = await fetch('/api/library');
      var data = await res.json();
      if (!data.success) throw new Error(data.error);
      allStudies = data.studies;
      startHereInCharge = !!data.startHere;
      keptIds = new Set(data.startHere ? data.startHere.keptIds : []);
      applyFilters();
      loadStudyBookmarks();
      loadTeacherProgress();
      loadStudyNotes();
      loadLinked();
      return true;
    } catch (err) {
      document.getElementById('studyCardsGrid').innerHTML =
        '<p class="library-empty">Failed to load studies. Please refresh.</p>';
    }
  }

  // Saved places (study-bookmark.js), fetched once for the cards. Best effort:
  // without them the cards simply have no "Stopped at" line.
  function loadStudyBookmarks() {
    fetch('/api/study-bookmarks')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success || !d.bookmarks) return;
        studyBookmarks = d.bookmarks;
        applyFilters();
      })
      .catch(function () {});
  }
  // In-progress Teacher sessions, fetched once. Best effort: without them the
  // Unfinished lessons view is simply empty. Only the member's own studies have cards.
  function loadTeacherProgress() {
    fetch('/api/teacher/in-progress')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success || !Array.isArray(d.items)) return;
        var map = {};
        d.items.forEach(function (it) {
          if (!it || typeof it.studyId !== 'string') return;
          (map[it.studyId] = map[it.studyId] || []).push({ kind: it.kind === 'check' ? 'check' : 'lesson', updatedAt: it.updatedAt });
        });
        teacherProgress = map;
      })
      .catch(function () {})
      .then(function () { teacherProgressLoaded = true; applyFilters(); });
  }
  // Best effort: without it there are simply no Study Notes links.
  function loadStudyNotes() {
    fetch('/api/study-notes/available')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success || !Array.isArray(d.studyIds)) return;
        studyNotesAllowed = d.allowed === true;
        studyNotesIds = new Set(d.studyIds);
        applyFilters();
        syncNotesLinks();
      })
      .catch(function () {});
  }
  // Share with a member: the same window as the Study Notes page (study-share.js).
  var libShareBtn = document.getElementById('libShareBtn');
  if (libShareBtn) libShareBtn.addEventListener('click', function () {
    if (currentInlineStudy && window.IronInkStudyShare) window.IronInkStudyShare.open(currentInlineStudy.id, libShareBtn);
  });
  function studyNotesHref(id) { return '/study-notes/' + encodeURIComponent(id); }
  // The open study's toolbar links (Study Notes; Share with a member, which has the
  // same member rule) and the Notes tab's links.
  function syncNotesLinks() {
    var link = document.getElementById('libNotesLink');
    if (link) {
      link.hidden = !(studyNotesAllowed && currentInlineStudy && currentInlineStudy.id);
      if (!link.hidden) link.href = studyNotesHref(currentInlineStudy.id);
    }
    var canShare = !!(studyNotesAllowed && window.IronInkStudyShare && currentInlineStudy && currentInlineStudy.id);
    // A copy of a study shared privately: the reason, in place of the button.
    var why = canShare ? window.privateCopyText(currentInlineStudy) : '';
    if (libShareBtn) libShareBtn.hidden = !canShare || !!why;
    var note = document.getElementById('libPrivateNote');
    if (note) { note.textContent = why; note.hidden = !why; }
    document.querySelectorAll('.notes-group-sn').forEach(function (a) { a.hidden = !studyNotesAllowed; });
  }
  function inProgressOf(id) {
    return Object.prototype.hasOwnProperty.call(teacherProgress, id) ? teacherProgress[id] : null;
  }
  function teacherResumeHref(id, kind) {
    return '/teacher/' + encodeURIComponent(id) + '?mode=' + (kind === 'check' ? 'check' : 'lesson') + '&resume=1';
  }

  // A place marked, moved by Listen, or removed in the reader keeps its card current.
  document.addEventListener('ironink:study-bookmark', function (e) {
    var d = e.detail || {};
    if (!d.studyId) return;
    if (d.removed) delete studyBookmarks[d.studyId];
    else studyBookmarks[d.studyId] = { sectionTitle: d.sectionTitle || '' };
    applyFilters();
  });

  // A copy of a study another member shared (sharedCopy, lib/study-shares.js).
  function sharedByText(s) {
    return s && s.sharedCopy && s.sharedCopy.by ? 'Shared by ' + s.sharedCopy.by : '';
  }
  function sharedByLabel(s) {
    var t = sharedByText(s);
    return t ? '<span class="study-card-shared-by" title="' + esc(t) + '">' + esc(t) + '</span>' : '';
  }
  // Saved from Shared with me, on this page: bring the list up to date.
  document.addEventListener('ironink:study-copied', function () { loadStudies(); });

  // ── Render cards ───────────────────────────────────────────────────────────
  // emptyMsg - what an empty view says (applyFilters decides: nothing saved,
  // nothing archived, or nothing matching the filters).
  function renderCards(studies, emptyMsg) {
    var grid = document.getElementById('studyCardsGrid');
    grid.classList.toggle('is-selecting', selectMode);

    if (!studies.length) {
      var p = document.createElement('p');
      p.className = 'library-empty';
      p.textContent = emptyMsg || 'No studies match these filters.';
      grid.textContent = '';
      grid.appendChild(p);
      return;
    }

    grid.innerHTML = studies.map(function (s) {
      var starsHtml = s.rating
        ? '<div class="study-card-rating">' +
            '&#9733;'.repeat(s.rating) +
            '<span class="empty-star">&#9733;</span>'.repeat(5 - s.rating) +
          '</div>'
        : '';

      var tagsHtml = s.tags && s.tags.length
        ? '<div class="study-card-tags">' +
            s.tags.map(function (t) {
              return '<span class="tag-badge">' + esc(t) + '</span>';
            }).join('') +
          '</div>'
        : '';

      var sharedBadge = s.shared === true
        ? '<span class="study-card-shared" title="Shared to Community">&#128101; Shared</span>'
        : '';

      // A quiet check mark with the date on a study the member marked complete.
      var completedBadge = s.completedAt
        ? '<span class="study-card-completed" title="Completed ' + esc(formatDate(s.completedAt)) + '">&#10003; ' +
            esc(formatDate(s.completedAt)) + '</span>'
        : '';

      var isArchived = s.archived === true;
      return '<div class="study-card' + (selected.has(s.id) ? ' is-selected' : '') + '" data-id="' + esc(s.id) + '" tabindex="0" role="button">' +
          '<div class="study-card-header">' +
            // Select mode only (CSS shows it under .is-selecting).
            '<label class="card-select" title="Select this study">' +
              '<input type="checkbox" class="card-select-box" data-id="' + esc(s.id) + '"' +
                (selected.has(s.id) ? ' checked' : '') + ' aria-label="Select ' + esc(s.topic) + '">' +
            '</label>' +
            '<h4 class="study-card-title">' + esc(s.topic) + '</h4>' +
          '</div>' +
          '<div class="study-card-meta">' +
            '<span class="study-card-date">' + formatDate(s.savedAt) + '</span>' +
            '<span class="study-card-translation">' + esc(s.translation || 'ASV') + '</span>' +
            studyTypeBadge(s.studyType) +
            studyLevelBadge(s.studyLevel) +
            sharedBadge +
            sharedByLabel(s) +
            completedBadge +
            lineageBadge(s) +
            // Words and reading time, from the study's text (study-badges.js).
            (window.studyLengthLabel ? window.studyLengthLabel(s.content) : '') +
            // The Unfinished lessons view mixes archived studies in: say which.
            (showingInProgress && isArchived ? '<span class="study-card-archived" title="Archived in your Library">Archived</span>' : '') +
          '</div>' +
          tagsHtml +
          starsHtml +
          // Card footer: the actions in their own row at the bottom, so the
          // title has the full width. Same buttons, same handlers (wired below).
          '<div class="study-card-footer">' +
            '<div class="card-header-btns">' +
              '<button class="card-archive-btn" data-id="' + esc(s.id) + '" title="' +
                (isArchived ? 'Bring this study back to your Library' : 'Put this study away (nothing is deleted)') + '">' +
                (isArchived ? 'Unarchive' : 'Archive') + '</button>' +
              '<button class="card-edit-btn" data-id="' + esc(s.id) + '" title="Edit">&#9998;</button>' +
              '<button class="card-idea-btn" data-id="' + esc(s.id) + '" title="Save as idea and delete" aria-label="Save as idea and delete">&#9734;&#xFE0E;</button>' +
              '<button class="card-delete-btn" data-id="' + esc(s.id) + '" title="Delete">&#10005;</button>' +
            '</div>' +
          '</div>' +
        '</div>';
    }).join('');

    // Wire up each card. The edit UI is now a single floating popup (built once,
    // see buildEditPopup) rather than an inline per-card panel — so an open editor
    // no longer stretches its rowmates in the grid.
    grid.querySelectorAll('.study-card').forEach(function (card) {
      var id    = card.dataset.id;
      var study = allStudies.find(function (s) { return s.id === id; }) || {};

      // The card shortens a long title with "..." (styles only: the heading still
      // holds all of it, for screen readers). Then, and only then, hovering shows it.
      var titleEl = card.querySelector('.study-card-title');
      titleEl.addEventListener('mouseenter', function () {
        var cut = titleEl.scrollWidth > titleEl.clientWidth || titleEl.scrollHeight > titleEl.clientHeight;
        if (cut) titleEl.title = study.topic || ''; else titleEl.removeAttribute('title');
      });

      drawCardLink(card);

      // One quiet line: "Stopped at" for a study with a saved place (text set as
      // text; a long section name is shortened) and the Study Notes link.
      var infoLine = document.createElement('div');
      infoLine.className = 'study-card-teacher study-card-info';
      var place = Object.prototype.hasOwnProperty.call(studyBookmarks, id) ? studyBookmarks[id] : null;
      if (place) {
        var placeLine = document.createElement('span');
        placeLine.className = 'study-card-place';
        placeLine.textContent = 'Stopped at: ' + (place.sectionTitle || 'your saved place');
        placeLine.title = placeLine.textContent;
        infoLine.appendChild(placeLine);
      }

      // Study Notes, when this study has something there.
      if (studyNotesAllowed && studyNotesIds.has(id)) {
        var snLink = document.createElement('a');
        snLink.className = 'study-card-teacher-go';
        snLink.href = studyNotesHref(id);
        snLink.textContent = 'Study Notes';
        infoLine.appendChild(snLink);
      }
      if (infoLine.firstChild) card.insertBefore(infoLine, card.querySelector('.study-card-footer'));

      // Unfinished lessons view: one line per unfinished Teacher session, with its
      // Continue link (opens the resume panel; never starts anything new).
      var progress = showingInProgress ? inProgressOf(id) : null;
      if (progress) {
        var footerEl = card.querySelector('.study-card-footer');
        ['lesson', 'check'].forEach(function (kind) {
          if (!progress.some(function (p) { return p.kind === kind; })) return;
          var line = document.createElement('div');
          line.className = 'study-card-teacher';
          var label = document.createElement('span');
          label.textContent = kind === 'check' ? 'Understanding check in progress' : 'Lesson in progress';
          var sep = document.createElement('span');
          sep.className = 'study-card-teacher-sep';
          sep.setAttribute('aria-hidden', 'true');
          sep.textContent = ' \u00b7 ';
          var go = document.createElement('a');
          go.className = 'study-card-teacher-go';
          go.href = teacherResumeHref(id, kind);
          go.textContent = 'Continue';
          line.appendChild(label);
          line.appendChild(sep);
          line.appendChild(go);
          if (footerEl) card.insertBefore(line, footerEl); else card.appendChild(line);
        });
      }

      // Card click → render study inline (skip if clicking the action buttons).
      // Select mode never reaches here: the grid's capture-phase handler
      // (onSelectClick) takes every click inside a card first. The check below
      // is only a second line of defence.
      card.addEventListener('click', function (e) {
        if (selectMode) return;
        // A Teacher Continue, Study Notes or Linked Studies link navigates on its own.
        if (e.target.closest && e.target.closest('.study-card-teacher-go')) return;
        if (e.target.classList.contains('card-edit-btn') ||
            e.target.classList.contains('card-idea-btn') ||
            e.target.classList.contains('card-archive-btn') ||
            e.target.classList.contains('card-delete-btn')) return;
        if (study) showStudyInline(study);
      });
      // Archive / Unarchive - at once, with Undo.
      card.querySelector('.card-archive-btn').addEventListener('click', function (e) {
        e.stopPropagation();
        archiveOne(study, study.archived !== true);
      });
      card.addEventListener('keydown', function (e) {
        if (selectMode) return;   // handled by onSelectKey (capture phase)
        // Enter on a Continue link follows the link, not the card.
        if (e.target.closest && e.target.closest('.study-card-teacher-go')) return;
        if (e.key === 'Enter') card.click();
      });

      // Edit button — open the floating popup anchored to this card
      card.querySelector('.card-edit-btn').addEventListener('click', function (e) {
        e.stopPropagation();
        openEditPopup(study, card);
      });

      // Delete button — [Archive instead] [Delete permanently] [Cancel]
      card.querySelector('.card-delete-btn').addEventListener('click', async function (e) {
        e.stopPropagation();
        var message = await buildDeleteMessage(study);
        confirmDelete(study, message, 'Delete permanently', async function () {
          await deleteStudy(id);
        });
      });

      // Save as idea and delete — keep the title, subject, type and depth as a
      // Study Idea, then delete through the same flow as Delete.
      card.querySelector('.card-idea-btn').addEventListener('click', async function (e) {
        e.stopPropagation();
        var message = await buildSaveAsIdeaMessage(study);
        confirmDelete(study, message, 'Save as idea and delete', async function () {
          await saveAsIdeaAndDelete(study);
        });
      });
    });

    syncSelectMode(grid);
  }

  // ── Select mode: one capture-phase guard on the grid ───────────────────────
  // While select mode is on, ONE click handler and ONE keydown handler sit on
  // the cards grid in the capture phase, so they run before anything inside a
  // card. For any click inside a card they cancel it, stop it there, and
  // toggle that card's checkbox. Nothing inside a card can open the study,
  // follow a link, rate or edit. A tap on a phone arrives as the same click.
  // The handlers come off when select mode ends. Inner focusable elements get
  // tabindex -1 meanwhile (the card itself stays the one tab stop) and get
  // their own tabindex back afterwards.
  var selectGrid = null;   // the grid the guard is bound to, or null

  function cardOf(e) {
    var t = e.target;
    var card = t && t.closest ? t.closest('.study-card') : null;
    return (card && selectGrid && selectGrid.contains(card)) ? card : null;
  }

  function toggleCard(card, checked) {
    var box = card.querySelector('.card-select-box');
    if (!box) return;
    box.checked = (typeof checked === 'boolean') ? checked : !box.checked;
    setSelected(card.dataset.id, box.checked, card);
  }

  function onSelectClick(e) {
    if (!selectMode) return;
    var card = cardOf(e);
    if (!card) return;
    e.stopPropagation();
    var box = card.querySelector('.card-select-box');
    if (e.target === box) {
      // The browser has already flipped the box for this click. Keep that
      // change and record it once. Cancelling here would make the browser
      // flip it back after this handler, which is the double-toggle trap.
      setSelected(card.dataset.id, box.checked, card);
      return;
    }
    // Anything else in the card, the box's <label> included: cancel the
    // click, so no link, label forwarding or default action runs, then toggle
    // the box ourselves, once.
    e.preventDefault();
    toggleCard(card);
  }

  function onSelectKey(e) {
    if (!selectMode) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    var card = cardOf(e);
    if (!card) return;
    // Space on the checkbox itself (focused by a click): let the browser's own
    // activation run. It arrives as one click, which onSelectClick records.
    if (e.key !== 'Enter' && e.target === card.querySelector('.card-select-box')) { e.stopPropagation(); return; }
    e.preventDefault();      // no page scroll on Space, no activation of inner controls
    e.stopPropagation();
    if (e.repeat) return;    // holding the key down doesn't flicker the box
    toggleCard(card);
  }

  var INNER_FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';
  function setInnerFocus(grid, off) {
    grid.querySelectorAll('.study-card').forEach(function (card) {
      card.querySelectorAll(INNER_FOCUSABLE).forEach(function (el) {
        if (off) {
          if (el.hasAttribute('data-sel-tabindex')) return;
          el.setAttribute('data-sel-tabindex', el.hasAttribute('tabindex') ? el.getAttribute('tabindex') : '');
          el.setAttribute('tabindex', '-1');
        } else if (el.hasAttribute('data-sel-tabindex')) {
          var prev = el.getAttribute('data-sel-tabindex');
          if (prev === '') el.removeAttribute('tabindex'); else el.setAttribute('tabindex', prev);
          el.removeAttribute('data-sel-tabindex');
        }
      });
      // The card is a toggle while selecting: say so to screen readers.
      if (off) card.setAttribute('aria-pressed', selected.has(card.dataset.id) ? 'true' : 'false');
      else card.removeAttribute('aria-pressed');
    });
  }

  // Bind or unbind the guard to match selectMode. Runs after every render, so
  // fresh cards are covered too.
  function syncSelectMode(grid) {
    grid = grid || document.getElementById('studyCardsGrid');
    if (!grid) return;
    if (selectMode) {
      if (selectGrid !== grid) {
        if (selectGrid) unbindSelectGuard();
        grid.addEventListener('click', onSelectClick, true);
        grid.addEventListener('keydown', onSelectKey, true);
        selectGrid = grid;
      }
      setInnerFocus(grid, true);
    } else {
      setInnerFocus(grid, false);
      if (selectGrid) unbindSelectGuard();
    }
  }
  function unbindSelectGuard() {
    selectGrid.removeEventListener('click', onSelectClick, true);
    selectGrid.removeEventListener('keydown', onSelectKey, true);
    selectGrid = null;
  }

  // ── Linked Studies ─────────────────────────────────────────────────────────
  // The member's named groups of studies (routes/linked-studies.js), set in the Edit
  // Study popup and shown on the Study Map. Only for a member who has them: the
  // server puts #libLinkedLine on the page then, and without it none of this runs.
  var linkedLine   = document.getElementById('libLinkedLine');
  var linkedGroups = null;   // [{ id, name, studyIds }]; null until loaded, or if it couldn't be
  var linkedEdit   = null;   // the popup's group as it opened: { name, place, orderTouched }
  var linkedAsking = false;  // the rename-or-move question is up, so the popup stays open

  function linkedClean(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  // A field's suggestions: the names of the member's groups.
  function fillGroupNames(list, groups) {
    list.textContent = '';
    (groups || []).forEach(function (x) {
      var o = document.createElement('option');
      o.value = x.name;
      list.appendChild(o);
    });
  }
  // Also for the Study page's Save to Library form (study.js).
  window.__ironLinkedNames = { clean: linkedClean, fill: fillGroupNames };
  function linkedKey(s) { return linkedClean(s).toLowerCase(); }
  function linkedGroupOf(id) {
    return (linkedGroups || []).find(function (g) { return g.studyIds.indexOf(id) !== -1; }) || null;
  }
  function loadLinked() {
    if (!linkedLine) return Promise.resolve();
    return fetch('/api/linked-studies')
      .then(function (r) { return r.json(); })
      .then(function (d) { linkedGroups = d && d.success && Array.isArray(d.groups) ? d.groups : null; })
      .catch(function () { linkedGroups = null; })
      .then(syncLinked);
  }
  // Everything on the page that shows a group, after the groups were read or changed.
  function syncLinked() {
    syncLinkedLine();
    document.querySelectorAll('#studyCardsGrid .study-card').forEach(drawCardLink);
  }
  // A card's line under its word count, "Study 2 · <group>", when its study is in a
  // group: the number the Study Map gives it, and a link there. Styles shorten a long
  // name; the text keeps all of it.
  function drawCardLink(card) {
    if (!linkedLine) return;
    var old = card.querySelector('.study-card-linked');
    if (old) old.remove();
    var id = card.dataset.id, g = linkedGroupOf(id);
    if (!g) return;
    var line = document.createElement('div');
    line.className = 'study-card-teacher study-card-linked';
    var a = document.createElement('a');
    a.className = 'study-card-teacher-go';
    a.href = linkedHref(g);
    var num = document.createElement('span');
    num.className = 'study-card-linked-num';
    num.textContent = 'Study ' + (g.studyIds.indexOf(id) + 1) + ' \u00b7 ';
    var name = document.createElement('span');
    name.className = 'study-card-linked-name';
    name.textContent = g.name;
    a.appendChild(num);
    a.appendChild(name);
    a.title = a.textContent;
    line.appendChild(a);
    card.querySelector('.study-card-meta').insertAdjacentElement('afterend', line);
  }
  function linkedHref(g) { return '/study-map#linked-' + encodeURIComponent(g.id); }
  // The open study's line, when its group has another study to go to.
  function syncLinkedLine() {
    if (!linkedLine) return;
    var g = currentInlineStudy && linkedGroupOf(currentInlineStudy.id);
    linkedLine.textContent = '';
    linkedLine.hidden = !(g && g.studyIds.length > 1);
    if (linkedLine.hidden) return;
    linkedLine.appendChild(document.createTextNode('Linked Studies: '));
    var a = document.createElement('a');
    a.href = linkedHref(g);
    a.textContent = g.name;
    linkedLine.appendChild(a);
  }

  var LINKED_ROW_HTML =
    '<div class="card-edit-row">' +
      '<div class="card-edit-linked">' +
        '<div class="card-edit-linked-name">' +
          '<label class="card-edit-label" for="cardEditGroup">Linked Studies group</label>' +
          '<input type="text" class="form-input" id="cardEditGroup" list="cardEditGroups" maxlength="80" autocomplete="off">' +
          '<datalist id="cardEditGroups"></datalist>' +
        '</div>' +
        '<div class="card-edit-linked-order">' +
          '<label class="card-edit-label" for="cardEditOrder">Order</label>' +
          '<input type="number" class="form-input" id="cardEditOrder" min="1" step="1" inputmode="numeric">' +
        '</div>' +
      '</div>' +
      '<p class="card-edit-linked-msg" role="alert" hidden></p>' +
    '</div>';

  function linkedMsg(text) {
    var p = editPopup.querySelector('.card-edit-linked-msg');
    p.textContent = text || '';
    p.hidden = !text;
    if (text && p.scrollIntoView) p.scrollIntoView({ block: 'nearest' });
  }
  function wireLinkedFields(el) {
    var name = el.querySelector('#cardEditGroup'), order = el.querySelector('#cardEditOrder');
    order.addEventListener('input', function () { linkedEdit.orderTouched = true; });
    // The place shown belongs to the group the study is in now, not to another one.
    name.addEventListener('input', function () {
      if (linkedEdit.orderTouched) return;
      order.value = linkedKey(name.value) === linkedKey(linkedEdit.name) ? linkedEdit.place : '';
    });
  }
  function fillLinkedFields(studyId) {
    var name = editPopup.querySelector('#cardEditGroup'), order = editPopup.querySelector('#cardEditOrder');
    var g = linkedGroupOf(studyId);
    linkedEdit = { name: g ? g.name : '', place: g ? String(g.studyIds.indexOf(studyId) + 1) : '', orderTouched: false };
    name.value  = linkedEdit.name;
    order.value = linkedEdit.place;
    name.disabled = order.disabled = !linkedGroups;
    linkedMsg('');
    fillGroupNames(editPopup.querySelector('#cardEditGroups'), linkedGroups);
  }
  function openLinkedFields(studyId) {
    fillLinkedFields(studyId);
    if (linkedGroups) return;
    loadLinked().then(function () {
      if (editPopupStudyId !== studyId) return;
      fillLinkedFields(studyId);
      if (!linkedGroups) linkedMsg('Linked Studies isn\u2019t available right now. You can still change everything else.');
    });
  }

  // What the popup's group fields ask for: null (nothing changed), { error }, or
  // the body to send. A new name for a group with other studies asks first.
  function readLinkedChange(studyId) {
    if (!linkedLine || !linkedGroups) return null;
    var orderEl = editPopup.querySelector('#cardEditOrder');
    var name    = linkedClean(editPopup.querySelector('#cardEditGroup').value);
    var raw     = orderEl.value.trim();
    var badOrder = (orderEl.validity && orderEl.validity.badInput) || (raw && !/^0*[1-9]\d{0,5}$/.test(raw));
    if (name && linkedEdit.orderTouched && badOrder) return { error: 'Order must be a whole number, such as 1 or 2.' };
    if (!name && linkedEdit.orderTouched && raw && !linkedEdit.name) return { error: 'Name a group to give this study an order in it.' };
    var orderChanged = !!name && linkedEdit.orderTouched && raw !== linkedEdit.place;
    if (name === linkedEdit.name && !orderChanged) return null;
    var body = { name: name };
    if (name && linkedEdit.orderTouched) body.order = raw ? parseInt(raw, 10) : null;
    return body;
  }
  function askLinkedRename(studyId, body) {
    var g = linkedGroupOf(studyId);
    var known = (linkedGroups || []).some(function (x) { return linkedKey(x.name) === linkedKey(body.name); });
    if (!body.name || !g || g.studyIds.length < 2 || known) return Promise.resolve(true);
    linkedAsking = true;
    return new Promise(function (resolve) {
      function answer(ok, rename) {
        return function () { if (rename) body.rename = true; linkedAsking = false; resolve(ok); };
      }
      showChoice('Rename the whole group from \u201c' + g.name + '\u201d to \u201c' + body.name + '\u201d, or move only this study to a new group?', [
        { label: 'Rename the group',     primary: true, onClick: answer(true, true) },
        { label: 'Move only this study', onClick: answer(true, false) },
        { label: 'Cancel', cancel: true, onClick: answer(false, false) },
      ]);
    });
  }
  // Resolves with '' or why the link was not saved.
  function saveLinked(studyId, body) {
    return fetch('/api/linked-studies/study/' + encodeURIComponent(studyId), {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success) return (d && d.error) || 'Please try again.';
        linkedGroups = d.groups;
        syncLinked();
        return '';
      })
      .catch(function () { return 'Please try again.'; });
  }

  // ── Floating edit popup (single instance, reused for every card) ────────────
  // Replaces the old inline .card-edit-panel. Fixed-positioned overlay so opening
  // the editor never changes card heights / stretches neighbors in the grid.
  var editPopup        = null;
  var editPopupStudyId = null;
  var editPopupRating  = 0;

  function buildEditPopup() {
    var el = document.createElement('div');
    el.id        = 'cardEditPopup';
    el.className = 'card-edit-popup';
    el.style.display = 'none';
    var starsHtml = [1, 2, 3, 4, 5].map(function (n) {
      return '<span class="edit-star" data-val="' + n + '">&#9733;</span>';
    }).join('');
    el.innerHTML =
      '<div class="card-edit-popup-inner">' +
        '<div class="card-edit-popup-header">' +
          '<span class="card-edit-popup-title">Edit Study</span>' +
          '<button class="card-edit-popup-close" title="Close">&times;</button>' +
        '</div>' +
        '<div class="card-edit-row">' +
          '<label class="card-edit-label">Title</label>' +
          '<input type="text" class="form-input card-edit-title">' +
        '</div>' +
        '<div class="card-edit-row">' +
          '<label class="card-edit-label">Tags <span class="card-edit-hint">(comma-separated)</span></label>' +
          '<input type="text" class="form-input card-edit-tags" placeholder="e.g. soteriology, TULIP">' +
        '</div>' +
        '<div class="card-edit-row">' +
          '<label class="card-edit-label">Rating</label>' +
          '<div class="edit-star-row">' + starsHtml + '</div>' +
        '</div>' +
        (linkedLine ? LINKED_ROW_HTML : '') +
        '<div class="card-edit-row">' +
          '<label class="share-toggle-row">' +
            '<input type="checkbox" class="card-edit-share">' +
            '<span class="share-toggle-label">Share to Community</span>' +
          '</label>' +
          '<p class="private-copy-note card-edit-private" hidden></p>' +
        '</div>' +
        '<div class="card-edit-actions">' +
          '<button class="card-edit-save">Save Changes</button>' +
          '<button class="card-edit-cancel">Cancel</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(el);
    if (linkedLine) wireLinkedFields(el);

    function highlightStars(n) {
      el.querySelectorAll('.edit-star').forEach(function (star) {
        star.classList.toggle('edit-star-active', parseInt(star.dataset.val) <= n);
      });
    }
    el.querySelectorAll('.edit-star').forEach(function (star) {
      star.addEventListener('mouseover', function () { highlightStars(parseInt(star.dataset.val)); });
      star.addEventListener('mouseout',  function () { highlightStars(editPopupRating); });
      star.addEventListener('click', function () {
        editPopupRating = parseInt(star.dataset.val);
        highlightStars(editPopupRating);
      });
    });

    el.querySelector('.card-edit-cancel').addEventListener('click', closeEditPopup);
    el.querySelector('.card-edit-popup-close').addEventListener('click', closeEditPopup);
    // Keep clicks inside the popup from bubbling to the outside-dismiss handler
    el.addEventListener('mousedown', function (e) { e.stopPropagation(); });

    el.querySelector('.card-edit-save').addEventListener('click', async function () {
      var id = editPopupStudyId;
      if (!id) return;
      var newTopic  = el.querySelector('.card-edit-title').value.trim();
      var newTags   = el.querySelector('.card-edit-tags').value;
      var newShared = el.querySelector('.card-edit-share').checked;
      if (!newTopic) { el.querySelector('.card-edit-title').focus(); return; }
      var link = readLinkedChange(id);
      if (link && link.error) { linkedMsg(link.error); return; }
      if (link && !(await askLinkedRename(id, link))) return;
      try {
        var res  = await fetch('/api/library/' + encodeURIComponent(id), {
          method:  'PUT',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ topic: newTopic, tags: newTags, rating: editPopupRating, shared: newShared }),
        });
        var data = await res.json();
        if (data.success) {
          var idx = allStudies.findIndex(function (s) { return s.id === id; });
          if (idx !== -1) allStudies[idx] = data.study;
          if (data.kept) keptIds.add(id); else keptIds.delete(id);
          var linkError = link ? await saveLinked(id, link) : '';
          if (linkError) {
            applyFilters();
            var notLinked = 'The title, tags, rating and sharing were saved. The Linked Studies group was not. ' + linkError;
            if (editPopupStudyId === id) linkedMsg(notLinked); else showAlert(notLinked);
            return;
          }
          closeEditPopup();
          applyFilters();
          showToast(data.kept ? 'Study updated and moved to Admin > Start here.'
            : newShared ? 'Study updated and shared to Community.' : 'Study updated.');
        } else {
          showToast('Error: ' + (data.error || 'Update failed.'), true);
        }
      } catch (err) {
        showToast('Error: ' + err.message, true);
      }
    });

    return el;
  }

  function openEditPopup(study, anchorEl) {
    if (!editPopup) editPopup = buildEditPopup();
    editPopupStudyId = study.id;
    editPopupRating  = study.rating || 0;
    editPopup.querySelector('.card-edit-title').value   = study.topic || '';
    editPopup.querySelector('.card-edit-tags').value    = (study.tags || []).join(', ');
    editPopup.querySelector('.card-edit-share').checked = study.shared === true;
    // A copy of a study shared privately: the reason, in place of the tick box. One
    // already in Community keeps the box, so it can be taken down.
    var why = window.privateCopyText(study), whyLine = editPopup.querySelector('.card-edit-private');
    whyLine.textContent = why;
    whyLine.hidden = !why;
    editPopup.querySelector('.share-toggle-row').style.display = why && study.shared !== true ? 'none' : '';
    editPopup.querySelectorAll('.edit-star').forEach(function (star) {
      star.classList.toggle('edit-star-active', parseInt(star.dataset.val) <= editPopupRating);
    });

    if (linkedLine) openLinkedFields(study.id);

    // Position: fixed overlay near the card, clamped to the viewport.
    editPopup.style.maxHeight  = '';
    editPopup.style.visibility = 'hidden';
    editPopup.style.display    = 'block';
    editPopup.scrollTop        = 0;
    var pw   = editPopup.offsetWidth;
    var ph   = editPopup.offsetHeight;
    var rect = anchorEl.getBoundingClientRect();
    var vw   = window.innerWidth, vh = window.innerHeight;
    var left = Math.min(Math.max(8, rect.left), vw - pw - 8);
    var top  = rect.top;
    if (top + ph > vh - 8) top = Math.max(8, vh - ph - 8);
    editPopup.style.left       = left + 'px';
    editPopup.style.top        = top + 'px';
    editPopup.style.visibility = '';
    setTimeout(function () { editPopup.querySelector('.card-edit-title').focus(); }, 40);
  }

  // A phone's keyboard covers part of the screen: keep the popup in what is left of
  // it, where it scrolls, so Save can be reached. Pinch zoom is left alone.
  function fitEditPopup() {
    var vv = window.visualViewport;
    if (!editPopup || editPopup.style.display === 'none' || !vv || vv.scale > 1.01) return;
    editPopup.style.maxHeight = Math.max(120, vv.height - 16) + 'px';
    var low = vv.offsetTop + vv.height - editPopup.offsetHeight - 8;
    var top = parseFloat(editPopup.style.top) || 0;
    editPopup.style.top = Math.max(vv.offsetTop + 8, Math.min(top, low)) + 'px';
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fitEditPopup);

  function closeEditPopup() {
    if (editPopup) editPopup.style.display = 'none';
    editPopupStudyId = null;
  }

  // Dismiss the edit popup on outside click or Esc
  document.addEventListener('mousedown', function (e) {
    if (editPopup && editPopup.style.display !== 'none' && !linkedAsking &&
        !e.target.closest('#cardEditPopup') &&
        !e.target.classList.contains('card-edit-btn')) {
      closeEditPopup();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && editPopup && editPopup.style.display !== 'none' && !linkedAsking) {
      closeEditPopup();
    }
  });

  // ── Inline study view (replaces card grid, matches Study page) ──────────────
  var libGuideArea  = document.getElementById('libGuideArea');
  var libGuideTitle = document.getElementById('libGuideTitle');
  var libGuideBadge = document.getElementById('libGuideBadge');
  var libGuideTypeBadge = document.getElementById('libGuideTypeBadge');
  var libGuideReadingLevel = document.getElementById('libGuideReadingLevel');
  var libGuideLength = document.getElementById('libGuideLength');
  var libGuideBody  = document.getElementById('libGuideBody');
  var studyCardsGrid = document.getElementById('studyCardsGrid');
  var libFilterBar   = document.querySelector('#tab-studies .library-filter-bar');
  var libLineageCrumb = document.getElementById('libLineageCrumb');
  var libBranchesList = document.getElementById('libBranchesList');
  var libTreeLaunch   = document.getElementById('libTreeLaunch');

  // The study currently shown inline. Captured at the top of showStudyInline so the
  // delegated Further-Studies click handler (below) knows which study it is
  // branching from — its id is the child's parentId, its rootId (or own id) the root.
  var currentInlineStudy = null;

  // Both lineage regions must be emptied AND hidden on every view change, so
  // stale lineage from a previously-viewed study never lingers (showStudyInline
  // serves both the card grid and the Notes tab).
  function clearLineageRegions() {
    if (libLineageCrumb) { libLineageCrumb.innerHTML = ''; libLineageCrumb.style.display = 'none'; }
    if (libBranchesList) { libBranchesList.innerHTML = ''; libBranchesList.style.display = 'none'; }
    if (libTreeLaunch)   { libTreeLaunch.style.display = 'none'; } // hidden until showStudyInline decides
  }

  // (a) Breadcrumb: "Part of: [root] › … › [this study]". Ancestors are clickable;
  // the current study is plain text. A deleted ancestor shows a dangling warning.
  function renderLineageCrumb(study) {
    if (!libLineageCrumb) return;
    var info = getParentChain(study);
    if (!info.chain.length && !info.danglingTop) return; // root/standalone → stay cleared
    var crumbs = [];
    if (info.danglingTop) {
      crumbs.push('<span class="crumb-dangling" title="An earlier study in this branch was deleted">&#9888; earlier study no longer available</span>');
    }
    info.chain.forEach(function (ancestor) {
      crumbs.push('<button type="button" class="crumb-link" data-id="' + esc(ancestor.id) + '">' + esc(ancestor.topic) + '</button>');
    });
    libLineageCrumb.innerHTML =
      '<span class="crumb-lead">Part of:</span> ' +
      crumbs.join('<span class="crumb-sep">&#8250;</span>');
    libLineageCrumb.style.display = 'block';
  }

  // (b) Branches list: direct children of this study, each opening its own view.
  function renderBranchesList(study) {
    if (!libBranchesList) return;
    var children = getChildren(study.id);
    if (!children.length) return; // no children → stay cleared
    var rows = children.map(function (c) {
      return '<button type="button" class="lib-branch-row" data-id="' + esc(c.id) + '">' +
               '<span class="lib-branch-topic">' + esc(c.topic) + '</span>' +
               studyTypeBadge(c.studyType) +
             '</button>';
    }).join('');
    libBranchesList.innerHTML =
      '<h4 class="lib-branches-heading">Branches from this study</h4>' +
      '<div class="lib-branches-rows">' + rows + '</div>';
    libBranchesList.style.display = 'block';
  }

  // Shared open-by-id for lineage clicks; guards the dangling/missing target case.
  function openStudyById(id) {
    var target = allStudies.find(function (s) { return s.id === id; });
    if (target) showStudyInline(target);
    else showToast('That study is no longer available.', true);
  }

  // Delegated click wiring (once) for both lineage regions.
  if (libLineageCrumb) {
    libLineageCrumb.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.crumb-link') : null;
      if (b && b.dataset.id) openStudyById(b.dataset.id);
    });
  }
  if (libBranchesList) {
    libBranchesList.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.lib-branch-row') : null;
      if (b && b.dataset.id) openStudyById(b.dataset.id);
    });
  }

  // Delegated Further-Studies branch click → NAVIGATE to /study to generate the
  // child (the Library has no in-page generator). No auto-save: a Library study is
  // by definition already persisted, so its id/rootId are the child's lineage. The
  // topic rides in the URL; the lineage rides in a consume-once sessionStorage blob
  // (never the URL). study.js's on-load reader adopts it iff the topic matches.
  if (libGuideBody) {
    libGuideBody.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.branch-suggestion') : null;
      if (!btn || !libGuideBody.contains(btn)) return;
      var topic = btn.getAttribute('data-branch-topic') || '';
      if (!topic || !currentInlineStudy) return;

      var parentId = currentInlineStudy.id;
      var rootId   = currentInlineStudy.rootId || currentInlineStudy.id;
      try {
        sessionStorage.setItem('ironBranchPending', JSON.stringify({
          parentId:     parentId,
          rootId:       rootId,
          parentTopic:  currentInlineStudy.topic, // for the "Branching from…" note on arrival
          sourcePrompt: topic,                    // provenance: the exact prompt this branch came from
          topic:        topic,
        }));
      } catch (err) { /* sessionStorage blocked — proceed with topic-only prefill */ }

      window.location.href = '/study?studyNext=' + encodeURIComponent(topic);
    });
  }

  function showStudyInline(study) {
    if (!libGuideArea) return;
    currentInlineStudy = study; syncNotesLinks(); // remember which study a Further-Studies click branches from
    renderArchivedNote(study);
    var sharedByLine = document.getElementById('libSharedBy');
    if (sharedByLine) { sharedByLine.textContent = sharedByText(study); sharedByLine.hidden = !sharedByLine.textContent; }
    // List-only controls (select toolbar, "N more in Archived") step aside.
    if (selectMode) { selectMode = false; selected.clear(); syncSelectMode(); }
    if (libSelectBar) libSelectBar.hidden = true;
    var archivedHint = document.getElementById('libArchivedHint');
    if (archivedHint) archivedHint.hidden = true;
    var startHereNote = document.getElementById('libStartHereNote');
    if (startHereNote) startHereNote.hidden = true;
    clearLineageRegions(); // wipe any prior study's lineage before repopulating
    libGuideTitle.textContent = study.topic;
    libGuideBadge.textContent = study.translation || 'ASV';
    // Same type badge as this study's Library card (shared study-badges.js).
    if (libGuideTypeBadge) libGuideTypeBadge.innerHTML = window.studyTypeBadge ? window.studyTypeBadge(study.studyType) : '';
    // The reading level it was worded at; nothing for a study without one.
    if (libGuideReadingLevel) libGuideReadingLevel.innerHTML = window.studyReadingLevelLabel ? window.studyReadingLevelLabel(study.readingLevel) : '';
    // Its length: words a reader sees and reading time (study-badges.js).
    if (libGuideLength) libGuideLength.innerHTML = window.studyLengthLabel ? window.studyLengthLabel(study.content) : '';
    libGuideBody.innerHTML    = renderMarkdown(study.content);
    // Upgrade Further-Studies lines into clickable branch buttons (shared enhancer).
    // Gate any prompt that already has a child branched from it: build the explored
    // set LIVE from this study's current children (their sourcePrompt values) — no
    // cached/persisted explored-state, so deleting a child frees its prompt on the
    // next open automatically. filter(Boolean) drops legacy children with no
    // sourcePrompt so they never gate. Stateless markup → safe to re-run per open.
    if (window.enhanceFurtherStudies) {
      var exploredSet = new Set(
        getChildren(study.id).map(function (c) { return c.sourcePrompt; }).filter(Boolean)
      );
      window.enhanceFurtherStudies(libGuideBody, exploredSet);
    }
    // Opposing Views: Part 1 note, Part 2 Hide/Show, Writing link (every Library
    // study is the member's own). Before the Teacher attach — see opposing-views.js.
    if (study.studyType === 'opposing' && window.IronInkOpposingViews) {
      window.IronInkOpposingViews.enhance(libGuideBody, { writeLink: { studyId: study.id } });
    }
    // Study with a Tutor / Teacher entry points (top / per-section / end-of-study).
    // Plus Mark complete / Completed · <date> with Undo (every Library study is the member's own).
    if (window.IronInkTeacher) {
      window.IronInkTeacher.attach(libGuideBody, {
        studyId: study.id,
        completion: { completedAt: study.completedAt || null, canChange: true },
        onCompletionChange: function (at) {
          study.completedAt = at;
          var rec = allStudies.find(function (s) { return s.id === study.id; });
          if (rec) rec.completedAt = at;
          applyFilters();
        },
      });
    }
    // Note the open for the Dashboard's "Currently studying" (best effort).
    fetch('/api/library/' + encodeURIComponent(study.id) + '/opened', { method: 'POST' }).catch(function () {});
    syncLinkedLine();          // "Linked Studies: <group>", when it has another study
    renderLineageCrumb(study); // breadcrumb above the body (cleared if root/standalone)
    renderBranchesList(study); // children below the body (cleared if none)
    // "View full tree" launcher: shown only when this study belongs to a tree —
    // a root with children OR a branch (has a parent). Standalone → nothing to view.
    if (libTreeLaunch) {
      libTreeLaunch.style.display = (getLineageRole(study) !== 'standalone') ? 'block' : 'none';
    }
    if (studyCardsGrid) studyCardsGrid.style.display = 'none';
    if (libFilterBar)   libFilterBar.style.display   = 'none';
    libGuideArea.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Notepad: bind this study so the panel + tooltip target the right notepad,
    // inject display-only markers onto anchored text (never mutates study.content),
    // and expose a re-render hook the notepad calls after add/delete.
    // `body` is the exact element markers render into; computeSelectionOccurrence
    // must count occurrences against this same container, not a hardcoded id.
    window.__notepadStudy = { id: study.id, title: study.topic, body: libGuideBody };
    window.__notepadRerenderMarkers = function () {
      if (window.__notepad) window.__notepad.injectMarkers(libGuideBody, study.id);
    };
    if (window.__notepad) {
      window.__notepad.setStudy(study.id, study.topic);
      window.__notepad.injectMarkers(libGuideBody, study.id);
    }
    // The member's own highlights, bold and underline (study-marks.js).
    if (window.IronInkStudyMarks) window.IronInkStudyMarks.attach(libGuideBody, study.id);
  }

  function backToLibrary() {
    if (libGuideArea) libGuideArea.style.display = 'none';
    currentInlineStudy = null; // no study is shown inline anymore
    loadStudyNotes();          // a note made while reading may add a card link
    clearLineageRegions(); // don't leave stale lineage behind the hidden view
    if (studyCardsGrid) studyCardsGrid.style.display = '';
    if (libFilterBar)   libFilterBar.style.display   = '';
    applyFilters();   // brings back the select toolbar / Archived hint state

    window.__notepadStudy = null;
    window.__notepadRerenderMarkers = null;
    if (window.__notepad) window.__notepad.clearStudy();
    if (window.IronInkStudyMarks) window.IronInkStudyMarks.detach();
  }

  var libBackBtn = document.getElementById('libBackBtn');
  if (libBackBtn) libBackBtn.addEventListener('click', backToLibrary);

  // ── Modal ──────────────────────────────────────────────────────────────────
  function openModal(study) {
    document.getElementById('modalTitle').textContent = study.topic;
    document.getElementById('modalBadge').textContent = study.translation || 'ASV';
    var body = document.getElementById('modalBody');
    body.className = 'guide-modal-body';
    body.innerHTML = renderMarkdown(study.content);
    if (study.studyType === 'opposing' && window.IronInkOpposingViews) {
      window.IronInkOpposingViews.enhance(body, study.id ? { writeLink: { studyId: study.id } } : {});
    }
    var modal = document.getElementById('guideModal');
    modal.style.display          = 'flex';
    document.body.style.overflow = 'hidden';
  }

  function closeModal() {
    if (!document.getElementById('guideModal')) return;   // pages without the Library's study pop-up
    document.getElementById('guideModal').style.display = 'none';
    document.body.style.overflow = '';
    if (upEl)  upEl.style.display  = 'none';
    // Route through closeIcm so a notepad hidden for the chat is restored.
    if (icmEl && icmEl.style.display !== 'none') closeIcm();
  }

  var closeModalBtn = document.getElementById('closeModal');
  var guideModalEl  = document.getElementById('guideModal');
  if (closeModalBtn) closeModalBtn.addEventListener('click', closeModal);
  if (guideModalEl)  guideModalEl.addEventListener('click', function (e) {
    if (e.target === guideModalEl) closeModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (treeModalEl && treeModalEl.style.display !== 'none') { closeTreeModal(); return; }
      if (icmEl && icmEl.style.display !== 'none') { closeIcm(); return; }
      if (upEl  && upEl.style.display  !== 'none') { upEl.style.display  = 'none'; return; }
      closeModal();
    }
  });

  // ── Bird's-eye tree view (Phase 5b) ──────────────────────────────────────────
  // A read-only modal showing an ENTIRE study tree (root + all descendants, every
  // depth). Reuses the platform's overlay idiom — same .guide-modal shell, close
  // button / backdrop-click / Escape as #guideModal — in its own #treeModal so it
  // stays clear of guideModal's notepad/ICM wiring. Computed fresh from allStudies
  // on every open; nothing cached.
  var treeModalEl    = document.getElementById('treeModal');
  var treeModalBody  = document.getElementById('treeModalBody');
  var treeModalSub   = document.getElementById('treeModalSub');

  // One <li> per node: a clickable row (topic + reused type badge) plus a nested
  // <ul> of children. The launched-from study gets the "you are here" highlight.
  function renderTreeNode(node, currentId) {
    if (!node || !node.study) return '';
    var s = node.study;
    var isCurrent = (s.id === currentId);
    var row = '<button type="button" class="tree-node-row' + (isCurrent ? ' tree-node-current' : '') +
                '" data-id="' + esc(s.id) + '"' + (isCurrent ? ' aria-current="true"' : '') + '>' +
                (isCurrent ? '<span class="tree-node-here">You are here</span>' : '') +
                '<span class="tree-node-topic">' + esc(s.topic) + '</span>' +
                studyTypeBadge(s.studyType) +
              '</button>';
    var childrenHtml = '';
    if (node.children && node.children.length) {
      childrenHtml = '<ul class="tree-children">' +
        node.children.map(function (c) { return renderTreeNode(c, currentId); }).join('') +
      '</ul>';
    }
    return '<li class="tree-node">' + row + childrenHtml + '</li>';
  }

  // Open the tree that `study` belongs to: walk UP to the highest SURVIVING
  // ancestor (chain[0], or the study itself if it has none), then render DOWN from
  // there so any node shows its whole tree. A dangling top (deleted ancestor) is
  // surfaced with a banner; we still render from the earliest survivor.
  function openTreeModal(study) {
    if (!treeModalEl || !treeModalBody || !study) return;
    var info = getParentChain(study);
    var rootStudy = info.chain.length ? info.chain[0] : study;
    var tree = getDescendantTree(rootStudy.id);

    var html = '';
    if (info.danglingTop) {
      html += '<div class="tree-dangling" title="An earlier study in this branch was deleted">' +
                '&#9888; An earlier study in this branch is no longer available — showing from the earliest surviving study.' +
              '</div>';
    }
    if (tree) {
      html += '<ul class="tree-root-list">' + renderTreeNode(tree, study.id) + '</ul>';
    } else {
      html += '<p class="tree-empty">This tree is no longer available.</p>';
    }
    treeModalBody.innerHTML = html;
    if (treeModalSub) treeModalSub.textContent = 'Root: ' + rootStudy.topic;

    treeModalEl.style.display    = 'flex';
    document.body.style.overflow = 'hidden';
  }

  function closeTreeModal() {
    if (!treeModalEl) return;
    treeModalEl.style.display    = 'none';
    document.body.style.overflow = '';
  }

  // Click a node → open that study inline (reusing openStudyById's lookup+guard),
  // and close the tree modal. Delegated once on the body.
  if (treeModalBody) {
    treeModalBody.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.tree-node-row') : null;
      if (b && b.dataset.id) { closeTreeModal(); openStudyById(b.dataset.id); }
    });
  }
  var closeTreeBtn = document.getElementById('closeTreeModal');
  if (closeTreeBtn) closeTreeBtn.addEventListener('click', closeTreeModal);
  if (treeModalEl) treeModalEl.addEventListener('click', function (e) {
    if (e.target === treeModalEl) closeTreeModal();
  });

  var libViewTreeBtn = document.getElementById('libViewTreeBtn');
  if (libViewTreeBtn) libViewTreeBtn.addEventListener('click', function () {
    if (currentInlineStudy) openTreeModal(currentInlineStudy);
  });

  // ── Delete ─────────────────────────────────────────────────────────────────
  // Builds a confirmation that states the study's actual footprint rather than a
  // bare "cannot be undone". Two of the three counts need no request: `shared` is
  // on the study record and children come from the already-loaded tree via
  // getChildren(). Only the note count is fetched, from the existing per-study
  // notepad endpoint — no new endpoint needed for the member-facing flow.
  //
  // Purely informational: it never blocks deletion, and a failed note lookup
  // degrades to omitting that line rather than stopping the user.
  // The delete dialog: [Archive instead] [<delete label>] [Cancel]. A study
  // that is already archived gets no Archive instead button. Delete is still a
  // hard delete.
  var DELETE_LEAD   = 'Delete this study permanently? It will also disappear from your Study Map, along with its notes and bookmark.';
  var ARCHIVE_HINT  = 'If you just want it out of the way, Archive it instead.';
  function confirmDelete(study, message, deleteLabel, onDelete) {
    var choices = [];
    if (study && study.archived !== true) {
      choices.push({ label: 'Archive instead', onClick: function () { archiveOne(study, true); } });
    }
    choices.push({ label: deleteLabel, primary: true, onClick: onDelete });
    choices.push({ label: 'Cancel', cancel: true });
    if (typeof showChoice === 'function') showChoice(message, choices);
    else showConfirm(message, deleteLabel, onDelete);   // older modal.js still cached
  }

  var DELETE_NOTES = 'Your Study Notes and Teacher sessions for this study will be deleted too.';
  async function buildDeleteMessage(study) {
    var lead = DELETE_LEAD + (study && study.archived !== true ? ' ' + ARCHIVE_HINT : '');
    var warnings = await deleteWarnings(study);
    return [lead, DELETE_NOTES].concat(warnings).join('\n\n');
  }

  // What else a delete touches, beyond the lead: Community feed, note count,
  // branches. Empty when nothing is attached.
  async function deleteWarnings(study) {
    var warnings = [];

    if (study && study.shared) {
      warnings.push('This study is shared to the Community and will be removed from the feed.');
    }

    var noteCount = 0;
    try {
      var res  = await fetch('/api/notepad/' + encodeURIComponent(study.id));
      var data = await res.json();
      noteCount = (data && data.notepad && data.notepad.notes) ? data.notepad.notes.length : 0;
    } catch (err) {
      noteCount = 0;
    }
    if (noteCount > 0) {
      warnings.push(noteCount + ' attached note' + (noteCount === 1 ? '' : 's') +
        ' will be permanently deleted.');
    }

    var childCount = getChildren(study.id).length;
    if (childCount > 0) {
      warnings.push(childCount === 1
        ? '1 study branched from this one will lose its link back to it.'
        : childCount + ' studies branched from this one will lose their link back to it.');
    }

    // Nothing attached — the lead is enough. The Rooms reassurance only reads
    // as reassurance next to a warning; alone it would just puzzle.
    if (!warnings.length) return [];
    return warnings.concat(['Live Rooms keep their own copy of a study and will not be affected.']);
  }

  async function deleteStudy(id) {
    try {
      var res  = await fetch('/api/library/' + encodeURIComponent(id), { method: 'DELETE' });
      var data = await res.json();
      if (data.success) {
        allStudies = allStudies.filter(function (s) { return s.id !== id; });
        applyFilters();
        loadLinked();   // it has left its group
        return true;
      } else {
        showAlert(data.error || 'Could not delete study.');
      }
    } catch (err) {
      showAlert('Error: ' + err.message);
    }
    return false;
  }

  // ── Save as idea and delete ────────────────────────────────────────────────
  // The delete confirmation (same footprint warnings), led by what is kept and
  // what goes: the idea keeps only the title, subject, type and depth.
  async function buildSaveAsIdeaMessage(study) {
    var warnings = await deleteWarnings(study);
    var lead = 'Save “' + (study.topic || 'this study') + '” to your Study Ideas, then delete the study?\n\n' +
      'The idea keeps its title, subject, type and depth, so you can study it again later from the Study page. ' +
      'The study itself is deleted permanently and disappears from your Study Map, along with its notes and bookmark.';
    var tail = (study && study.archived !== true) ? [ARCHIVE_HINT] : [];
    return [lead, DELETE_NOTES].concat(warnings).concat(tail).join('\n\n');
  }

  // Idea first, then the existing delete — so a failed save never costs a study.
  async function saveAsIdeaAndDelete(study) {
    var data = null;
    try {
      var res = await fetch('/api/study-ideas/from-study/' + encodeURIComponent(study.id), { method: 'POST' });
      try { data = await res.json(); } catch (e) { data = null; }
    } catch (err) {
      data = null;
    }
    if (!data || !data.success) {
      showAlert((data && data.error) || 'The idea couldn’t be saved, so the study was not deleted. Please try again.');
      return;
    }
    var deleted = await deleteStudy(study.id);
    if (deleted) showToast('Saved to your Study Ideas and deleted the study.');
    else showToast('Saved to your Study Ideas. The study was not deleted.', true);
  }

  // ── Filters ────────────────────────────────────────────────────────────────
  var filterTagEl    = document.getElementById('filterTag');
  var filterRatingEl = document.getElementById('filterRating');
  if (filterTagEl)    filterTagEl.addEventListener('input', applyFilters);
  if (filterRatingEl) filterRatingEl.addEventListener('change', applyFilters);

  // Main Library / Not completed / Completed — remembered in this browser, like the Study
  // Map's filter (its own key).
  var STATUS_FILTER_KEY = 'ironink_library_status_filter';
  var filterStatusEl = document.getElementById('filterStatus');
  if (filterStatusEl) {
    try {
      var savedStatus = localStorage.getItem(STATUS_FILTER_KEY);
      if (savedStatus === 'studying' || savedStatus === 'completed') filterStatusEl.value = savedStatus;
    } catch (e) {}
    // /library?view=in-progress or ?view=studying (the Dashboard's "See all")
    // opens that view. Unfinished lessons, like Archived, is never restored from the
    // remembered choice; the parameter is dropped from the address.
    try {
      var viewUrl = new URL(window.location.href);
      var viewParam = viewUrl.searchParams.get('view');
      if (viewParam === 'in-progress' || viewParam === 'studying') {
        filterStatusEl.value = viewParam;
        viewUrl.searchParams.delete('view');
        window.history.replaceState(null, '', viewUrl.pathname + viewUrl.search + viewUrl.hash);
      }
    } catch (e) {}
    filterStatusEl.addEventListener('change', function () {
      try { localStorage.setItem(STATUS_FILTER_KEY, filterStatusEl.value); } catch (e) {}
      applyFilters();
    });
  }

  // ── Archive ────────────────────────────────────────────────────────────────
  // Archive puts a study away: it leaves the main list (Main Library / Not completed /
  // Completed) and shows under "Archived". Nothing else about it changes —
  // completion, sharing, notes, bookmarks, Teacher sessions, tags, rating,
  // lineage (routes/library.js). Every change is made here at once and undone
  // if the server refuses it.
  function applyArchived(ids, archived, at) {
    ids.forEach(function (id) {
      var rec = allStudies.find(function (s) { return s.id === id; });
      if (!rec) return;
      rec.archived   = !!archived;
      rec.archivedAt = archived ? (at || rec.archivedAt || new Date().toISOString()) : null;
    });
  }

  var ARCHIVE_BULK_MAX = 200;   // the server's cap per request (routes/library.js)
  function sendArchive(ids, archived) {
    // Select all can pass the cap: send it in batches and merge the results.
    if (ids.length > ARCHIVE_BULK_MAX) {
      var parts = [];
      for (var i = 0; i < ids.length; i += ARCHIVE_BULK_MAX) parts.push(ids.slice(i, i + ARCHIVE_BULK_MAX));
      return Promise.all(parts.map(function (part) { return sendArchive(part, archived); }))
        .then(function (rs) {
          return rs.reduce(function (acc, r) {
            return { done: acc.done.concat(r.done), skipped: acc.skipped + r.skipped, at: acc.at || r.at };
          }, { done: [], skipped: 0, at: null });
        });
    }
    var single = ids.length === 1;
    var url    = single ? '/api/library/' + encodeURIComponent(ids[0]) + '/archive' : '/api/library/archive';
    return fetch(url, {
      method:  single ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(single ? { archived: archived } : { ids: ids, archived: archived }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success) throw new Error((d && d.error) || 'Could not update.');
        if (single) return { done: ids.slice(), skipped: 0, at: d.archivedAt || null };
        return {
          done:    (d.updated || []).map(function (u) { return u.id; }),
          skipped: d.skippedCount || 0,
          at:      (d.updated && d.updated[0] && d.updated[0].archivedAt) || null,
        };
      });
  }

  // Archive (or bring back) `ids`, refresh the view, then offer Undo.
  function changeArchive(ids, archived, isUndo) {
    if (!ids.length) return;
    var before = {};
    ids.forEach(function (id) {
      var rec = allStudies.find(function (s) { return s.id === id; });
      if (rec) before[id] = { archived: rec.archived === true, archivedAt: rec.archivedAt || null };
    });
    applyArchived(ids, archived);
    applyFilters();
    if (currentInlineStudy && ids.indexOf(currentInlineStudy.id) !== -1) renderArchivedNote(currentInlineStudy);
    sendArchive(ids, archived)
      .then(function (res) {
        if (res.at) applyArchived(res.done, archived, res.at);
        // Anything the server skipped goes back to how it was.
        ids.forEach(function (id) {
          if (res.done.indexOf(id) === -1 && before[id]) {
            var rec = allStudies.find(function (s) { return s.id === id; });
            if (rec) { rec.archived = before[id].archived; rec.archivedAt = before[id].archivedAt; }
          }
        });
        if (res.skipped) applyFilters();
        if (isUndo) { showToast(archived ? 'Archived again.' : 'Brought back.'); return; }
        var n = res.done.length;
        var msg = n === 1 && ids.length === 1
          ? (archived ? 'Archived.' : 'Unarchived.')
          : n + ' ' + (n === 1 ? 'study' : 'studies') + ' ' + (archived ? 'archived.' : 'unarchived.');
        if (res.skipped) msg += ' ' + res.skipped + ' could not be changed.';
        if (n) showUndoNotice(msg, function () { changeArchive(res.done, !archived, true); });
        else showToast(msg, true);
      })
      .catch(function (err) {
        Object.keys(before).forEach(function (id) {
          var rec = allStudies.find(function (s) { return s.id === id; });
          if (rec) { rec.archived = before[id].archived; rec.archivedAt = before[id].archivedAt; }
        });
        applyFilters();
        if (currentInlineStudy && before[currentInlineStudy.id]) renderArchivedNote(currentInlineStudy);
        showToast('Error: ' + (err.message || 'Could not update.'), true);
      });
  }

  function archiveOne(study, archived) {
    if (study && study.id) changeArchive([study.id], archived);
  }

  // A brief notice with an Undo button (the plain toast can't be clicked).
  var undoEl = null, undoTimer = null;
  function showUndoNotice(msg, onUndo) {
    if (!undoEl) {
      undoEl = document.createElement('div');
      undoEl.className = 'lib-undo-notice';
      undoEl.setAttribute('role', 'status');
      undoEl.setAttribute('aria-live', 'polite');
      var text = document.createElement('span');
      text.className = 'lib-undo-text';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lib-undo-btn';
      btn.textContent = 'Undo';
      undoEl.appendChild(text);
      undoEl.appendChild(btn);
      document.body.appendChild(undoEl);
    }
    undoEl.querySelector('.lib-undo-text').textContent = msg;
    var undoBtn = undoEl.querySelector('.lib-undo-btn');
    var fresh = undoBtn.cloneNode(true);      // drop the previous Undo's handler
    undoBtn.parentNode.replaceChild(fresh, undoBtn);
    fresh.addEventListener('click', function () { hideUndoNotice(); onUndo(); });
    undoEl.classList.add('visible');
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndoNotice, 7000);
  }
  function hideUndoNotice() {
    clearTimeout(undoTimer);
    if (undoEl) undoEl.classList.remove('visible');
  }

  // In the inline reader: a small "Archived · Unarchive" line for an archived study.
  var libArchivedNote = document.getElementById('libArchivedNote');
  var libUnarchiveBtn = document.getElementById('libUnarchiveBtn');
  function renderArchivedNote(study) {
    if (!libArchivedNote) return;
    libArchivedNote.hidden = !(study && study.archived === true && !keptIds.has(study.id));
  }
  if (libUnarchiveBtn) {
    libUnarchiveBtn.addEventListener('click', function () {
      if (currentInlineStudy) changeArchive([currentInlineStudy.id], false);
    });
  }

  // ── Select mode (bulk) ─────────────────────────────────────────────────────
  var libSelectBtn    = document.getElementById('libSelectBtn');
  var libSelectBar    = document.getElementById('libSelectBar');
  var libSelectAction = document.getElementById('libSelectAction');
  var libSelectAll    = document.getElementById('libSelectAll');
  var libSelectCancel = document.getElementById('libSelectCancel');

  function inArchivedView() { return !!(filterStatusEl && filterStatusEl.value === 'archived'); }
  function inProgressView() { return !!(filterStatusEl && filterStatusEl.value === 'in-progress'); }

  function setSelected(id, on, card) {
    if (on) selected.add(id); else selected.delete(id);
    if (card) {
      card.classList.toggle('is-selected', !!on);
      if (selectMode) card.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    updateSelectBar();
  }

  function updateSelectBar() {
    if (!libSelectBar) return;
    libSelectBar.hidden = !selectMode || readerOpen();
    if (libSelectBtn) {
      libSelectBtn.setAttribute('aria-pressed', selectMode ? 'true' : 'false');
      // No bulk Archive in the Unfinished lessons view (it mixes archived and not).
      libSelectBtn.hidden = selectMode || inProgressView();
    }
    if (!selectMode) return;
    var verb = inArchivedView() ? 'Unarchive' : 'Archive';
    var n = selected.size;
    libSelectAction.textContent = n ? verb + ' ' + n : verb + ' selected';
    libSelectAction.disabled = !n;
  }

  function setSelectMode(on) {
    selectMode = !!on;
    selected.clear();
    applyFilters();
  }

  if (libSelectBtn)    libSelectBtn.addEventListener('click', function () { setSelectMode(true); });
  if (libSelectCancel) libSelectCancel.addEventListener('click', function () { setSelectMode(false); });
  if (libSelectAll) {
    libSelectAll.addEventListener('click', function () {
      visibleStudies.forEach(function (s) { selected.add(s.id); });
      applyFilters();
    });
  }
  if (libSelectAction) {
    libSelectAction.addEventListener('click', function () {
      var ids = Array.from(selected);
      if (!ids.length) return;
      var archived = !inArchivedView();
      selectMode = false;
      selected.clear();
      changeArchive(ids, archived);   // refreshes the list, then offers Undo
    });
  }

  function applyFilters() {
    if (!document.getElementById('studyCardsGrid')) return;
    var tagVal    = document.getElementById('filterTag').value.toLowerCase().trim();
    var ratingVal = parseInt(document.getElementById('filterRating').value) || 0;
    var statusVal = filterStatusEl ? filterStatusEl.value : '';

    // Kept studies are listed in Admin > Start here, never here.
    var listed = allStudies.filter(function (s) { return !keptIds.has(s.id); });
    var startHereNote = document.getElementById('libStartHereNote');
    if (startHereNote) startHereNote.hidden = !startHereInCharge || readerOpen();

    // The view: Archived shows only archived studies; every other choice
    // (Main Library / Not completed / Completed) only the ones not archived.
    var viewArchived = statusVal === 'archived';
    // Unfinished lessons: studies with an unfinished Teacher session, archived or not.
    var viewInProgress = statusVal === 'in-progress';
    if (viewInProgress && selectMode) { selectMode = false; selected.clear(); }
    showingInProgress = viewInProgress;
    var inView = viewInProgress
      ? listed.filter(function (s) { return !!inProgressOf(s.id); })
      : listed.filter(function (s) { return (s.archived === true) === viewArchived; });

    var filtered = inView.filter(function (s) {
      var tagOk    = !tagVal    || (s.tags && s.tags.some(function (t) { return t.toLowerCase().includes(tagVal); }));
      var ratingOk = !ratingVal || (s.rating >= ratingVal);
      var statusOk = (!statusVal || viewArchived || viewInProgress) || (statusVal === 'completed' ? !!s.completedAt : !s.completedAt);
      return tagOk && ratingOk && statusOk;
    });

    // A selection only ever covers cards in view.
    var visible = {};
    filtered.forEach(function (s) { visible[s.id] = true; });
    selected.forEach(function (id) { if (!visible[id]) selected.delete(id); });
    visibleStudies = filtered;

    var emptyMsg = !allStudies.length
      ? 'No studies saved yet. Head to Study to generate your first study.'
      : !listed.length ? 'No other studies in your Library.'
      : (viewInProgress && !inView.length) ? (teacherProgressLoaded ? 'No unfinished Teacher lessons or understanding checks.' : 'Loading\u2026')
      : (viewArchived && !inView.length) ? 'Nothing archived yet.'
      : (!viewArchived && !inView.length) ? 'Every study is archived. Choose \u201cArchived\u201d to see them.'
      : 'No studies match these filters.';

    renderCards(filtered, emptyMsg);
    var narrowed = !!(tagVal || ratingVal || (statusVal && !viewArchived && !viewInProgress));
    renderStudyCount(filtered.length, narrowed, inView.length);
    updateSelectBar();

    // "N more in Archived": outside the Archived view, while a tag filter is
    // on, count the archived studies the same tag (and rating) would show there.
    var hint = document.getElementById('libArchivedHint');
    if (hint) {
      var more = 0;
      if (!viewArchived && !viewInProgress && tagVal) {   // Unfinished lessons already includes archived
        more = listed.filter(function (s) {
          if (s.archived !== true) return false;
          var tagOk    = s.tags && s.tags.some(function (t) { return t.toLowerCase().includes(tagVal); });
          var ratingOk = !ratingVal || (s.rating >= ratingVal);
          return tagOk && ratingOk;
        }).length;
      }
      hint.textContent = more ? more + ' more in Archived' : '';
      hint.hidden = !more || readerOpen();
    }
  }

  function readerOpen() {
    return !!(libGuideArea && libGuideArea.style.display === 'block');
  }

  // The hint switches the view to Archived; the tag (and rating) filter stay.
  var libArchivedHint = document.getElementById('libArchivedHint');
  if (libArchivedHint && filterStatusEl) {
    libArchivedHint.addEventListener('click', function () {
      filterStatusEl.value = 'archived';
      applyFilters();
      filterStatusEl.focus();
    });
  }

  // Plain count beside the filters: "42 studies", or "Showing 12 of 42 studies"
  // while a filter narrows the list. Counts within the current view: the
  // archived studies under Archived, the rest everywhere else.
  function renderStudyCount(shown, isFiltered, total) {
    var el = document.getElementById('libStudyCount');
    if (!el) return;
    var noun  = total === 1 ? 'study' : 'studies';
    el.textContent = !total ? ''
      : isFiltered ? 'Showing ' + shown + ' of ' + total + ' ' + noun
      : total + ' ' + noun;
  }

  // ── Markdown renderer (shared) ─────────────────────────────────────────────
  // renderMarkdown is now the shared global from /js/render-markdown.js, which
  // is loaded before this script. Do not redefine it locally — edit the shared
  // module so the Library view and the generated-study view render identically.

  // ── Tab switching ──────────────────────────────────────────────────────────
  document.querySelectorAll('.lib-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      var target = tab.dataset.tab;

      document.querySelectorAll('.lib-tab').forEach(function (t) {
        t.classList.remove('active');
      });
      tab.classList.add('active');

      document.querySelectorAll('.lib-tab-content').forEach(function (c) {
        c.style.display = 'none';
      });
      var panel = document.getElementById('tab-' + target);
      if (panel) panel.style.display = 'block';

      if (target === 'dialogues' && !dialoguesLoaded) {
        loadDialogues();
      }
      if (target === 'notes') {
        loadAllNotes();   // always refresh — notes change often
      }
    });
  });

  // ── Global notes view (all notes across studies, grouped by study) ──────────
  // Short plain-text preview for a collapsed note row: the quote if anchored,
  // otherwise the opening of the note body with markdown syntax stripped.
  function notePreview(n) {
    if (n.quote) return '“' + n.quote + '”';
    var t = String(n.content || '')
      .replace(/[#*_>`~]/g, ' ')
      .replace(/^\s*[-\d.]+\s+/gm, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t) return 'Empty note';
    return t.length > 90 ? t.slice(0, 90) + '…' : t;
  }

  // The Notes tab's open study groups: { studyId: true }, from this browser.
  var NOTES_OPEN_KEY = 'ironink_library_notes_open';
  function notesOpen() {
    var out = {};
    try {
      var list = JSON.parse(localStorage.getItem(NOTES_OPEN_KEY));
      if (Array.isArray(list)) list.forEach(function (id) { if (typeof id === 'string') out[id] = true; });
    } catch (e) {}
    return out;
  }
  function cssEscape(s) { return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }

  function loadAllNotes() {
    notesLoaded = true;
    var grid = document.getElementById('notesAllGrid');
    if (!grid) return;
    grid.innerHTML = '<p class="library-loading-msg">Loading&#8230;</p>';

    fetch('/api/notepad/all')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.success) throw new Error(data.error || 'Failed.');
        var groups = data.groups || [];
        if (!groups.length) {
          grid.innerHTML = '<p class="library-empty">No notes yet. Open a study and press Ctrl+Alt+N, or highlight text to save a note.</p>';
          return;
        }

        // Each study's group opens and closes; all closed until the member opens
        // one, and remembered in this browser.
        var open = notesOpen();
        grid.innerHTML =
          '<div class="notes-fold-all">' +
            '<button type="button" class="notes-fold-btn" data-open="1">Expand all</button>' +
            '<button type="button" class="notes-fold-btn" data-open="0">Collapse all</button>' +
          '</div>' +
          groups.map(function (g, gi) {
          // Each note is collapsed by default: a clickable summary (marker + a
          // short preview) that expands to the full rendered note on click.
          var notesHtml = g.notes.map(function (n) {
            var marker = (n.marker != null)
              ? '<span class="notes-allnote-marker">' + esc(String(n.marker)) + '</span>'
              : '';
            var preview = notePreview(n);
            var quoteBlock = n.quote
              ? '<div class="notes-allnote-quote">&ldquo;' + esc(n.quote) + '&rdquo;</div>'
              : '';
            return '<div class="notes-allnote notes-allnote--collapsed">' +
                '<div class="notes-allnote-summary" role="button" tabindex="0">' +
                  '<span class="notes-allnote-caret">&#9656;</span>' +
                  marker +
                  '<span class="notes-allnote-preview">' + esc(preview) + '</span>' +
                  '<button class="notes-allnote-del" data-study-id="' + esc(g.studyId) +
                    '" data-note-id="' + esc(n.id) + '" title="Delete note" aria-label="Delete note">&times;</button>' +
                '</div>' +
                '<div class="notes-allnote-full" style="display:none;">' +
                  quoteBlock +
                  '<div class="notes-allnote-body">' + renderMarkdown(n.content || '') + '</div>' +
                  // "Show map" for a note pinned from an answer with a map —
                  // the same link and behaviour as the notepad cards (notepad.js).
                  ((window.__notepad && window.__notepad.noteMapHtml) ? window.__notepad.noteMapHtml(n) : '') +
                '</div>' +
              '</div>';
          }).join('');

          var openBtn = g.studyExists
            ? '<button class="notes-group-open" data-id="' + esc(g.studyId) + '">Open study &rarr;</button>'
            : '<button class="notes-group-open" disabled title="Study no longer exists">Study deleted</button>';

          var isOpen = Object.prototype.hasOwnProperty.call(open, g.studyId);
          var bodyId = 'notes-group-body-' + gi;
          var count  = g.notes.length + ' note' + (g.notes.length === 1 ? '' : 's');
          return '<div class="notes-group' + (isOpen ? '' : ' is-collapsed') + '" data-study-id="' + esc(g.studyId) + '">' +
              '<div class="notes-group-head">' +
                '<button type="button" class="notes-group-toggle" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-controls="' + bodyId + '">' +
                  '<span class="notes-group-chevron" aria-hidden="true">&#9656;</span>' +
                  '<span class="notes-group-title">' + esc(g.studyTitle) + '</span>' +
                  '<span class="notes-group-count">' + count + '</span>' +
                '</button>' +
                '<a class="sn-link notes-group-sn" href="/study-notes/' + encodeURIComponent(g.studyId) + '"' + (studyNotesAllowed ? '' : ' hidden') + '>Study Notes</a>' +
                openBtn +
              '</div>' +
              '<div class="notes-group-body" id="' + bodyId + '">' + notesHtml + '</div>' +
            '</div>';
        }).join('');

        function setGroup(groupEl, isOpenNow) {
          groupEl.classList.toggle('is-collapsed', !isOpenNow);
          groupEl.querySelector('.notes-group-toggle').setAttribute('aria-expanded', isOpenNow ? 'true' : 'false');
        }
        function saveGroups() {
          var ids = [];
          grid.querySelectorAll('.notes-group:not(.is-collapsed)').forEach(function (g) { ids.push(g.getAttribute('data-study-id')); });
          // Studies not on the tab now (no notes at the moment) keep their state.
          Object.keys(open).forEach(function (id) { if (!grid.querySelector('.notes-group[data-study-id="' + cssEscape(id) + '"]')) ids.push(id); });
          try { localStorage.setItem(NOTES_OPEN_KEY, JSON.stringify(ids)); } catch (e) {}
        }
        grid.querySelectorAll('.notes-group-toggle').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var groupEl = btn.closest('.notes-group');
            setGroup(groupEl, groupEl.classList.contains('is-collapsed'));
            saveGroups();
          });
        });
        grid.querySelectorAll('.notes-fold-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            grid.querySelectorAll('.notes-group').forEach(function (g) { setGroup(g, btn.getAttribute('data-open') === '1'); });
            saveGroups();
          });
        });

        // Expand / collapse a note on summary click (or Enter/Space).
        grid.querySelectorAll('.notes-allnote-summary').forEach(function (summary) {
          function toggle() {
            var note  = summary.closest('.notes-allnote');
            var full  = note.querySelector('.notes-allnote-full');
            var caret = summary.querySelector('.notes-allnote-caret');
            var collapsed = note.classList.toggle('notes-allnote--collapsed');
            full.style.display = collapsed ? 'none' : 'block';
            if (caret) caret.innerHTML = collapsed ? '&#9656;' : '&#9662;';
          }
          summary.addEventListener('click', toggle);
          summary.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
          });
        });

        // Delete a note directly from the Notes view (styled confirm, like the
        // notepad panel's × ). stopPropagation so the click doesn't also expand.
        grid.querySelectorAll('.notes-allnote-del').forEach(function (delBtn) {
          delBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            var studyId = delBtn.dataset.studyId;
            var noteId  = delBtn.dataset.noteId;
            showConfirm('Delete this note? This cannot be undone.', 'Delete', function () {
              fetch('/api/notepad/' + encodeURIComponent(studyId) + '/note/' + encodeURIComponent(noteId), {
                method: 'DELETE',
              })
                .then(function (r) { return r.json(); })
                .then(function (data) {
                  if (!data.success) { showAlert('Could not delete note.'); return; }
                  loadAllNotes(); // re-render the grouped view
                  // Keep an open notepad + its reader markers in sync.
                  if (window.__notepadStudy && window.__notepadStudy.id === studyId) {
                    if (window.__notepad) window.__notepad.refresh();
                    if (typeof window.__notepadRerenderMarkers === 'function') window.__notepadRerenderMarkers();
                  }
                })
                .catch(function () { showAlert('Could not delete note.'); });
            });
          });
        });

        grid.querySelectorAll('.notes-group-open:not([disabled])').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var id    = btn.dataset.id;
            var study = allStudies.find(function (s) { return s.id === id; });
            // Switch to the Studies tab and open the study inline (markers render there).
            var studiesTab = document.querySelector('.lib-tab[data-tab="studies"]');
            if (studiesTab) studiesTab.click();
            if (study) {
              showStudyInline(study);
            } else {
              // allStudies not yet loaded on this session — fetch, then open.
              loadStudies().then(function () {
                var s = allStudies.find(function (x) { return x.id === id; });
                if (s) showStudyInline(s);
              });
            }
          });
        });
      })
      .catch(function () {
        grid.innerHTML = '<p class="library-empty">Could not load notes. Please refresh.</p>';
      });
  }

  // ── Load dialogues ─────────────────────────────────────────────────────────
  async function loadDialogues() {
    dialoguesLoaded = true;
    try {
      var res  = await fetch('/api/dialogues');
      var data = await res.json();
      if (!data.success) throw new Error(data.error);
      allDialogues = data.dialogues;
      renderDialogueCards(allDialogues);
    } catch (err) {
      document.getElementById('dialogueCardsGrid').innerHTML =
        '<p class="library-empty">Failed to load dialogues. Please refresh.</p>';
    }
  }

  // ── Render dialogue cards ──────────────────────────────────────────────────
  function renderDialogueCards(dialogues) {
    var grid = document.getElementById('dialogueCardsGrid');

    if (!dialogues.length) {
      grid.innerHTML = '<p class="library-empty">No dialogue sessions saved yet. Head to Dialogue to begin your first session.</p>';
      return;
    }

    grid.innerHTML = dialogues.map(function (d) {
      var exchanges = Math.ceil((d.transcript || []).length / 2);
      var exLabel   = exchanges + ' exchange' + (exchanges !== 1 ? 's' : '');
      return '<div class="study-card dialogue-card" data-id="' + esc(d.id) + '" tabindex="0" role="button">' +
        '<div class="study-card-header">' +
          '<h4 class="study-card-title">' + esc(d.topic) + '</h4>' +
          '<button class="card-delete-btn" data-id="' + esc(d.id) + '" title="Delete">&#10005;</button>' +
        '</div>' +
        '<div class="study-card-meta">' +
          '<span class="study-card-date">' + formatDate(d.savedAt) + '</span>' +
        '</div>' +
        '<div class="dialogue-card-meta">' +
          '<span class="position-badge-sm">' + esc(d.adversarialPosition) + '</span>' +
          '<span class="exchange-count">' + exLabel + '</span>' +
        '</div>' +
      '</div>';
    }).join('');

    grid.querySelectorAll('.dialogue-card').forEach(function (card) {
      card.addEventListener('click', function (e) {
        if (e.target.classList.contains('card-delete-btn')) return;
        var d = allDialogues.find(function (x) { return x.id === card.dataset.id; });
        if (d) openTranscriptModal(d);
      });
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') card.click();
      });
    });

    grid.querySelectorAll('.card-delete-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        showConfirm('Delete this dialogue session? This cannot be undone.', 'Delete', async function () {
          await deleteDialogue(btn.dataset.id);
        });
      });
    });
  }

  // ── Open transcript modal ──────────────────────────────────────────────────
  function openTranscriptModal(dialogue) {
    document.getElementById('modalTitle').textContent = dialogue.topic;
    document.getElementById('modalBadge').textContent = dialogue.adversarialPosition;

    var transcriptHtml = (dialogue.transcript || []).map(function (msg) {
      var isEngine   = msg.role === 'assistant';
      var roleLabel  = isEngine ? 'Adversary' : 'You';
      var cssClass   = isEngine ? 'transcript-engine' : 'transcript-student';
      return '<div class="transcript-msg ' + cssClass + '">' +
        '<div class="transcript-role">' + roleLabel + '</div>' +
        '<div class="transcript-content">' + renderTranscriptText(msg.content) + '</div>' +
      '</div>';
    }).join('');

    var body = document.getElementById('modalBody');
    body.className = 'guide-modal-body transcript-view';
    body.innerHTML = transcriptHtml || '<p class="library-empty">No messages in this session.</p>';

    var modal = document.getElementById('guideModal');
    modal.style.display          = 'flex';
    document.body.style.overflow = 'hidden';
  }

  function renderTranscriptText(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g,     '<em>$1</em>')
      .replace(/\n\n/g, '<br><br>')
      .replace(/\n/g,   '<br>');
  }

  // ── Delete dialogue ────────────────────────────────────────────────────────
  async function deleteDialogue(id) {
    try {
      var res  = await fetch('/api/dialogues/' + encodeURIComponent(id), { method: 'DELETE' });
      var data = await res.json();
      if (data.success) {
        allDialogues = allDialogues.filter(function (d) { return d.id !== id; });
        renderDialogueCards(allDialogues);
      } else {
        showAlert('Could not delete dialogue.');
      }
    } catch (err) {
      showAlert('Error: ' + err.message);
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────
  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // studyTypeBadge / studyLevelBadge now live in the shared window.* module
  // (public/js/study-badges.js), loaded before this script — do not reintroduce
  // private copies here (that drift is exactly what the consolidation removed).

  // ── Branch-lineage helpers (client-side tree over allStudies) ────────────────
  // Legacy studies have no parentId/rootId → they read as undefined/falsy, which
  // these helpers treat as "root/standalone". Nothing here errors on a missing
  // field, and a parentId that resolves to no study (deleted parent) is surfaced
  // as a dangling reference rather than followed blindly.

  // Direct children only (not whole-tree descendants).
  function getChildren(id) {
    if (!id) return [];
    return allStudies.filter(function (s) { return s.parentId === id; });
  }

  // Ordered ancestors from the ROOT down to (but NOT including) `study`.
  // Returns { chain: [...ancestors root-first], danglingTop: bool }. danglingTop
  // is true when a parentId in the chain points at a study that no longer exists
  // (deleted parent) — the chain stops there and the UI flags it.
  function getParentChain(study) {
    var chain   = [];
    var visited = {};          // guard against an accidental cycle
    var danglingTop = false;
    if (study) visited[study.id] = true;
    var currentId = study && study.parentId;
    while (currentId) {
      if (visited[currentId]) break;          // cycle → stop
      visited[currentId] = true;
      var parent = allStudies.find(function (s) { return s.id === currentId; });
      if (!parent) { danglingTop = true; break; } // deleted parent → dangling top
      chain.unshift(parent);                  // build root-first
      currentId = parent.parentId;
    }
    return { chain: chain, danglingTop: danglingTop };
  }

  // 'root' (no parent, ≥1 child) | 'branch' (has a parent) | 'standalone'.
  function getLineageRole(study) {
    if (study && study.parentId) return 'branch';
    return getChildren(study && study.id).length ? 'root' : 'standalone';
  }

  // Whole-tree walk DOWN from a root id: { study, children: [ ...same shape... ] }.
  // Reuses getChildren for each level and mirrors getParentChain's cycle guard — a
  // repeated id stops that path instead of looping forever. An id that doesn't
  // resolve in allStudies (e.g. a stale child ref) is skipped, not thrown on. Pure
  // function of allStudies; computed fresh each open (never cached).
  function getDescendantTree(rootId) {
    var visited = {};
    function build(id) {
      if (!id || visited[id]) return null;   // missing id or cycle → stop this path
      visited[id] = true;
      var s = allStudies.find(function (x) { return x.id === id; });
      if (!s) return null;                   // unresolved id → skip gracefully
      return {
        study: s,
        children: getChildren(id)
          .map(function (c) { return build(c.id); })
          .filter(Boolean),
      };
    }
    return build(rootId);
  }

  // Small pill for the card meta row. Standalone studies get no badge (keeps the
  // list clean); roots show their direct-child count; branches are flagged.
  function lineageBadge(study) {
    var role = getLineageRole(study);
    if (role === 'root') {
      var n = getChildren(study.id).length;
      var label = '🌱 Root · ' + n + ' ' + (n === 1 ? 'branch' : 'branches');
      return '<span class="study-card-lineage lineage-root">' + label + '</span>';
    }
    if (role === 'branch') {
      return '<span class="study-card-lineage lineage-branch">↳ Branch</span>';
    }
    return '';
  }

  function formatDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // ── Toast ──────────────────────────────────────────────────────────────────
  function showToast(msg, isError) {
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
    }, 2800);
  }

  // ── Reading font size ─────────────────────────────────────────────────────
  var RFONT_DEFAULT = 16, RFONT_MIN = 12, RFONT_MAX = 28, RFONT_STEP = 2;
  var rfontSize   = parseInt(localStorage.getItem('ironink_study_font_size'), 10) || RFONT_DEFAULT;
  var modalBodyEl = document.getElementById('modalBody');

  function applyModalFontSize(size) {
    rfontSize = Math.min(RFONT_MAX, Math.max(RFONT_MIN, size));
    if (modalBodyEl) modalBodyEl.style.fontSize = rfontSize + 'px';
    localStorage.setItem('ironink_study_font_size', rfontSize);
  }

  applyModalFontSize(rfontSize);

  var mFontDec   = document.getElementById('modalFontDec');
  var mFontReset = document.getElementById('modalFontReset');
  var mFontInc   = document.getElementById('modalFontInc');
  if (mFontDec) {
    mFontDec.addEventListener('click',   function () { applyModalFontSize(rfontSize - RFONT_STEP); });
    mFontReset.addEventListener('click', function () { applyModalFontSize(RFONT_DEFAULT); });
    mFontInc.addEventListener('click',   function () { applyModalFontSize(rfontSize + RFONT_STEP); });
  }

  // Inline study view shares the same reading font size
  function applyLibFontSize(size) {
    rfontSize = Math.min(RFONT_MAX, Math.max(RFONT_MIN, size));
    if (libGuideBody) libGuideBody.style.fontSize = rfontSize + 'px';
    localStorage.setItem('ironink_study_font_size', rfontSize);
  }
  if (libGuideBody) libGuideBody.style.fontSize = rfontSize + 'px';

  var libFontDec   = document.getElementById('libFontDecBtn');
  var libFontReset = document.getElementById('libFontResetBtn');
  var libFontInc   = document.getElementById('libFontIncBtn');
  if (libFontDec) {
    libFontDec.addEventListener('click',   function () { applyLibFontSize(rfontSize - RFONT_STEP); });
    libFontReset.addEventListener('click', function () { applyLibFontSize(RFONT_DEFAULT); });
    libFontInc.addEventListener('click',   function () { applyLibFontSize(rfontSize + RFONT_STEP); });
  }

  // ── Print / Download ──────────────────────────────────────────────────────
  var printArea = document.createElement('div');
  printArea.id = 'printArea';
  printArea.setAttribute('aria-hidden', 'true');
  document.body.appendChild(printArea);

  // Shared print/Save-as-PDF flow — fills the print area from a source element
  function printGuide(sourceEl) {
    if (!sourceEl) return;
    printArea.innerHTML = sourceEl.innerHTML;
    document.body.classList.add('is-printing');
    window.print();
  }

  var mPrintBtn = document.getElementById('modalPrint');
  if (mPrintBtn) {
    mPrintBtn.addEventListener('click', function () {
      printGuide(document.getElementById('modalBody'));
    });
  }

  var libPrintBtn = document.getElementById('libPrintBtn');
  if (libPrintBtn) {
    libPrintBtn.addEventListener('click', function () {
      printGuide(libGuideBody);
    });
  }

  window.addEventListener('afterprint', function () {
    document.body.classList.remove('is-printing');
    printArea.innerHTML = '';
  });

  // ── Unified highlight popup & inline chat ─────────────────────────────────
  // upEl / icmEl declared here so closeModal (defined earlier) can reference them
  // safely — JS var hoisting means they exist as undefined until assigned below.

  var upEl  = null;
  var icmEl = null;

  var upSelectedText    = '';
  var icmHistory        = [];
  var icmContextText    = '';
  var icmTopic          = '';
  var _pendingBroadcast = null;
  var _inScripture      = false;
  var _lookupOnly       = false;
  var _pendingPinData   = null;
  var PINS_KEY          = 'ironink_scripture_pins';

  // ── Build unified popup ────────────────────────────────────────────────────
  upEl = document.createElement('div');
  upEl.id = 'unifiedPopup';
  upEl.className = 'unified-popup';
  upEl.style.display = 'none';
  upEl.innerHTML =
    '<div class="up-header">' +
      '<div class="up-preview"></div>' +
      '<button class="up-close" title="Dismiss">×</button>' +
    '</div>' +
    '<div class="up-actions">' +
      '<button class="up-define-btn">Define</button>' +
      '<button class="up-ai-btn">Explore</button>' +
      '<button class="up-verse-btn">Verse Lookup</button>' +
      '<button class="up-note-btn">Add Note</button>' +
    '</div>' +
    '<div class="up-content" style="display:none;">' +
      '<div class="up-define-pane" style="display:none;">' +
        '<div class="up-definition"></div>' +
      '</div>' +
      '<div class="up-verse-pane" style="display:none;">' +
        '<div class="up-verse-result"></div>' +
      '</div>' +
      '<div class="up-ai-pane" style="display:none;">' +
        '<div class="up-ai-input-row">' +
          '<input type="text" class="up-ai-input" placeholder="Ask a question about this…">' +
          '<button class="up-ai-ask-btn">Ask</button>' +
        '</div>' +
        '<div class="up-ai-response" style="display:none;"></div>' +
        '<div class="up-ai-footer">' +
          '<button class="up-chat-btn">Open Full Chat →</button>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="up-share-footer" style="display:none;flex-direction:row;gap:0.5rem;justify-content:flex-end;padding:0.6rem 14px 0.8rem;margin-top:0.4rem;border-top:1px solid #ddd0b0;">' +
      '<button class="up-private-btn" style="background:transparent;color:#8a6c30;border:1px solid #6B4226;border-radius:4px;padding:5px 14px;font-size:0.82rem;cursor:pointer;font-family:\'EB Garamond\',Georgia,serif;letter-spacing:0.02em;">Keep Private</button>' +
      '<button class="up-share-btn" style="background:#5C1A28;color:#fff;border:none;border-radius:4px;padding:5px 14px;font-size:0.82rem;cursor:pointer;font-family:\'EB Garamond\',Georgia,serif;letter-spacing:0.02em;">Share to Chat</button>' +
    '</div>' +
    '<div class="up-pin-footer" style="display:none;flex-direction:row;gap:0.5rem;justify-content:flex-end;padding:0.6rem 14px 0.8rem;margin-top:0.4rem;border-top:1px solid #ddd0b0;">' +
      '<button class="up-pin-dismiss-btn" style="background:transparent;color:#8a6c30;border:1px solid #6B4226;border-radius:4px;padding:5px 14px;font-size:0.82rem;cursor:pointer;font-family:\'EB Garamond\',Georgia,serif;letter-spacing:0.02em;">Dismiss</button>' +
      '<button class="up-pin-btn" style="background:#5C1A28;color:#fff;border:none;border-radius:4px;padding:5px 14px;font-size:0.82rem;cursor:pointer;font-family:\'EB Garamond\',Georgia,serif;letter-spacing:0.02em;">Pin to Sidebar</button>' +
    '</div>' +
    '<div class="up-save-note-footer" style="display:none;flex-direction:row;gap:0.5rem;justify-content:flex-end;padding:0.6rem 14px 0.8rem;margin-top:0.4rem;border-top:1px solid #ddd0b0;">' +
      '<button class="up-save-note-dismiss" style="background:transparent;color:#8a6c30;border:1px solid #6B4226;border-radius:4px;padding:5px 14px;font-size:0.82rem;cursor:pointer;font-family:\'EB Garamond\',Georgia,serif;letter-spacing:0.02em;">Dismiss</button>' +
      '<button class="up-save-note-btn" style="background:#5C1A28;color:#fff;border:none;border-radius:4px;padding:5px 14px;font-size:0.82rem;cursor:pointer;font-family:\'EB Garamond\',Georgia,serif;letter-spacing:0.02em;">Save to Notepad</button>' +
    '</div>';
  document.body.appendChild(upEl);

  // ── Build chat modal element ───────────────────────────────────────────────
  icmEl = document.createElement('div');
  icmEl.id = 'inlineChatModal';
  icmEl.className = 'inline-chat-modal';
  icmEl.style.display = 'none';
  icmEl.innerHTML =
    '<div class="icm-inner">' +
      '<div class="icm-header">' +
        '<span class="icm-title">Study Chat</span>' +
        '<button class="icm-close" title="Close">×</button>' +
      '</div>' +
      '<div class="icm-context-box">' +
        '<div class="icm-context-label">Selected Passage</div>' +
        '<div class="icm-context-text"></div>' +
      '</div>' +
      '<div class="icm-thread"></div>' +
      '<div class="icm-input-row">' +
        '<textarea class="icm-input" placeholder="Ask a question…" rows="2"></textarea>' +
        '<button class="icm-send-btn">Send</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(icmEl);

  function showShareFooter(payload) {
    _pendingBroadcast = payload;
    var footer = upEl.querySelector('.up-share-footer');
    if (footer) { footer.style.display = 'flex'; clampUp(); }
  }

  function hideShareFooter() {
    _pendingBroadcast = null;
    var footer = upEl.querySelector('.up-share-footer');
    if (footer) footer.style.display = 'none';
  }

  function showPinFooter(data) {
    _pendingPinData = data;
    var footer = upEl.querySelector('.up-pin-footer');
    if (footer) { footer.style.display = 'flex'; clampUp(); }
  }

  function hidePinFooter() {
    _pendingPinData = null;
    var footer = upEl.querySelector('.up-pin-footer');
    if (footer) footer.style.display = 'none';
  }

  // Notepad "Save to Notepad" footer (Library reader only — where a study is
  // open). Mirrors the pin footer, but persists to the per-study notepad.
  var _pendingNoteData = null;
  var upOccurrence     = 0;   // which occurrence of upSelectedText was highlighted

  function notepadCtx() {
    return (window.__notepadStudy && !_lookupOnly) ? window.__notepadStudy : null;
  }

  // The current selection sits in a freshly generated study that hasn't been
  // saved to the Library yet (Study page draft, exposed by study.js). Such a
  // study has no id to attach notes to — notes are offered but require a save.
  function hasUnsavedDraft() {
    return !_lookupOnly && !window.__notepadStudy &&
           !!(window.__ironStudyDraft &&
              typeof window.__ironStudyDraft.hasUnsaved === 'function' &&
              window.__ironStudyDraft.hasUnsaved());
  }

  // Can the user take notes in the current context at all — either a bound study
  // or a saveable unsaved draft? Drives note-button/footer visibility.
  function canTakeNotes() {
    return !!notepadCtx() || hasUnsavedDraft();
  }

  // Resolve a notepad context, saving the draft first when needed. cb(ctx) runs
  // once a real study id is available; if the study must be saved, the app's
  // styled confirm modal gates it. cb is not called if the user cancels or the
  // save fails.
  function ensureNotepadCtx(cb) {
    var ctx = notepadCtx();
    if (ctx) { cb(ctx); return; }
    if (!hasUnsavedDraft()) return;
    // Dismiss the tooltip so it doesn't sit under the confirm modal.
    if (upEl) upEl.style.display = 'none';
    showConfirm(
      'Notes are saved with your study. Save this study to your Library to start taking notes?',
      'Save & Add Note',
      function () {
        window.__ironStudyDraft.save(function (err, savedCtx) {
          if (err || !savedCtx) {
            showToast('Could not save the study. Please try again.', true);
            return;
          }
          cb(savedCtx);
        });
      }
    );
  }

  // 0-based index of the current selection among all occurrences of `quote` in
  // the study body. Lets the marker land on the exact highlight rather than the
  // first match. Delegates to notepad.js `occurrenceOf` so save-time counting and
  // render-time marker placement share ONE clean-text implementation and count
  // against the SAME container. Falls back to 0 (first match) if undeterminable.
  function computeSelectionOccurrence(quote) {
    try {
      // The element markers are injected into for the bound study, exposed by
      // whichever page owns the notepad. NEVER assume libGuideBody: it does not
      // exist on the Study page, where relying on it silently forced every marker
      // to occurrence 0 (first match) — the divergence this fix removes.
      var container = (window.__notepadStudy && window.__notepadStudy.body) || libGuideBody;
      if (!container || !quote || !window.__notepad || !window.__notepad.occurrenceOf) return 0;
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) return 0;
      var selRange = sel.getRangeAt(0);
      if (!container.contains(selRange.startContainer)) return 0;
      return window.__notepad.occurrenceOf(
        container, quote, selRange.startContainer, selRange.startOffset);
    } catch (e) { return 0; }
  }

  function showSaveNoteFooter(data) {
    if (!canTakeNotes()) return;
    _pendingNoteData = data;
    var footer = upEl.querySelector('.up-save-note-footer');
    var btn    = upEl.querySelector('.up-save-note-btn');
    if (btn) { btn.textContent = 'Save to Notepad'; btn.disabled = false; }
    if (footer) { footer.style.display = 'flex'; clampUp(); }
  }

  function hideSaveNoteFooter() {
    _pendingNoteData = null;
    var footer = upEl.querySelector('.up-save-note-footer');
    if (footer) footer.style.display = 'none';
  }

  // ── Show unified popup ─────────────────────────────────────────────────────
  function showUp(text, rect) {
    upEl.querySelector('.up-preview').textContent =
      text.length > 110 ? text.slice(0, 110) + '…' : text;

    // Reset to button-only state
    upEl.querySelector('.up-content').style.display     = 'none';
    upEl.querySelector('.up-define-pane').style.display = 'none';
    upEl.querySelector('.up-ai-pane').style.display     = 'none';
    upEl.querySelector('.up-ai-input').value            = '';
    upEl.querySelector('.up-ai-response').style.display = 'none';
    upEl.querySelector('.up-ai-response').textContent   = '';
    upEl.querySelector('.up-definition').textContent    = '';
    upEl.querySelector('.up-verse-pane').style.display  = 'none';
    upEl.querySelector('.up-verse-result').textContent  = '';
    upEl.querySelector('.up-define-btn').classList.remove('up-btn-active');
    upEl.querySelector('.up-ai-btn').classList.remove('up-btn-active');
    upEl.querySelector('.up-verse-btn').classList.remove('up-btn-active');
    hideShareFooter();
    hidePinFooter();
    hideSaveNoteFooter();

    // "Add Note" shows whenever notes are possible — a study open in the Library
    // reader, or a freshly generated study that can be saved on demand.
    var noteBtn = upEl.querySelector('.up-note-btn');
    if (noteBtn) noteBtn.style.display = canTakeNotes() ? '' : 'none';

    // Measure collapsed height before committing to a position. display:flex (not
    // block) so the panel is a flex column — header/actions/footer fixed, the
    // results area the only scroller.
    upEl.style.top        = '0';
    upEl.style.left       = '0';
    upEl.style.visibility = 'hidden';
    upEl.style.display    = 'flex';
    var ph = upEl.offsetHeight || 80;

    var vw   = window.innerWidth;
    var vh   = window.innerHeight;
    var pw   = 388;
    var cx   = rect.left + rect.width / 2;
    var left = Math.min(Math.max(8, cx - pw / 2), vw - pw - 8);

    // Prefer below selection; flip above if it would clip the bottom
    var top = rect.bottom + 8;
    if (top + ph > vh - 8) top = rect.top - ph - 8;
    // Hard clamp: keep fully within viewport vertically
    top = Math.min(Math.max(8, top), vh - ph - 8);

    upEl.style.left       = left + 'px';
    upEl.style.top        = top  + 'px';
    upEl.style.visibility = '';
  }

  // Nudge popup upward if expansion pushed it below the viewport
  function clampUp() {
    if (!upEl || upEl.style.display === 'none') return;
    var ph  = upEl.offsetHeight;
    var top = parseInt(upEl.style.top, 10) || 0;
    var max = window.innerHeight - ph - 8;
    if (top > max) upEl.style.top = Math.max(8, max) + 'px';
  }

  // ── Shared study-context resolver ───────────────────────────────────────────
  // Determines the active study container and its display title. Used by the
  // selection popup (pass the selection's anchor node — the container must
  // contain it) and by the keyboard-summoned Ask AI panel (pass null — the
  // first currently-visible container wins). Returns null when none is active.
  function resolveStudyContext(anchorNode) {
    // Container "holds" the context if it contains the selection anchor, or —
    // when there is no selection — if it is currently visible on the page.
    function holds(el, visible) {
      if (!el) return false;
      return anchorNode ? el.contains(anchorNode) : visible;
    }
    function titleText(id, fallback) {
      var t = document.getElementById(id);
      return t ? t.textContent : (fallback || '');
    }

    var modal     = document.getElementById('guideModal');
    var modalBody = document.getElementById('modalBody');
    if (modal && modal.style.display !== 'none' && holds(modalBody, true)) {
      return { topic: titleText('modalTitle'), inScripture: false };
    }

    var roomGuideArea = document.getElementById('roomGuideArea');
    if (roomGuideArea && roomGuideArea.style.display !== 'none' &&
        holds(roomGuideArea, true)) {
      return { topic: titleText('roomGuideTitle'), inScripture: false };
    }

    var scriptureBody = document.getElementById('scriptureBody');
    if (holds(scriptureBody, true)) {
      return { topic: titleText('scriptureHeading', 'Scripture'), inScripture: true };
    }

    // A Bible Dictionary entry (Scripture page → Dictionary tab). Lookup only:
    // Pin and Add Note belong to a Bible chapter or a study, not to an entry.
    if (holds(document.getElementById('dictEntryBody'), true)) {
      return { topic: titleText('dictEntryTitle', 'Dictionary'), inScripture: false, lookupOnly: true };
    }

    var libGuideArea = document.getElementById('libGuideArea');
    if (libGuideArea && libGuideArea.style.display !== 'none' &&
        holds(libGuideArea, true)) {
      return { topic: titleText('libGuideTitle'), inScripture: false };
    }

    // Community reader (shared studies + articles). Lookup-only: there is no room
    // to broadcast into and no personal pin sidebar, so Share/Pin are suppressed.
    var communityReading  = document.getElementById('communityReading');
    var communityReadBody = document.getElementById('communityReadBody');
    if (communityReading && communityReading.style.display !== 'none' &&
        holds(communityReadBody, true)) {
      return { topic: titleText('communityReadTitle'), inScripture: false, lookupOnly: true };
    }

    // The Teacher page's study pane (never its conversation, which has Save this
    // point). Someone else's shared study is lookup only, as in the Community reader.
    if (holds(document.getElementById('teacherStudyBody'), true)) {
      return { topic: titleText('teacherStudyTitle'), inScripture: false, lookupOnly: !window.__notepadStudy };
    }

    var guideArea = document.getElementById('guideArea');
    if (guideArea && guideArea.style.display !== 'none' &&
        holds(guideArea, true)) {
      return { topic: titleText('guideTitle'), inScripture: false };
    }

    return null;
  }

  // ── Selection detection ────────────────────────────────────────────────────
  // A modal / form / dialog is open, so any selection is stale/incidental rather
  // than a deliberate highlight of study content. Covers: the Library study modal,
  // the Study-page "Save to Library" form, the Study Chat modal, the Share with a
  // member window, and any styled confirm/alert modal (modal.js). When any of these is up, the tooltip stays shut.
  function isBlockingOverlayOpen() {
    if (icmEl && icmEl.style.display !== 'none') return true;               // Study Chat
    var gm = document.getElementById('guideModal');
    if (gm && gm.style.display !== 'none') return true;                      // Library study modal
    var sp = document.getElementById('savePanel');
    if (sp && sp.style.display !== 'none') return true;                      // Save to Library form
    if (document.querySelector('.ironink-modal-overlay, .ss-overlay')) return true;   // confirm / alert, Share with a member
    return false;
  }

  // The mouseup landed on (or inside) a UI control rather than study text, so it
  // isn't a fresh highlight — e.g. clicking "Save to Library" while old highlighted
  // text is still selected. Suppress the tooltip in that case.
  function isUiControlTarget(t) {
    return !!(t && t.closest && t.closest(
      'button, input, textarea, select, label, a, ' +
      '.up-actions, .save-panel, .guide-actions, .card-edit-popup, .save-panel-btns'
    ));
  }

  // Verse numbers in study quotations (<sup class="guide-vnum">, html-sanitizer.js)
  // are for reading only. A highlight that spans one must not carry it into the
  // note quote, the Ask panel or a lookup: the quote has to match the number-free
  // text notepad.js anchors against. Unchanged when no number is selected.
  // Injected study UI (Teacher buttons, Listen bar, bookmark ribbon and bar —
  // anything .teacher-entry) is left out the same way, through the ONE rule
  // notepad.js anchors with (cleanRangeText), so a highlight that crosses a
  // section's "Teach me this section" button still matches the study text.
  function selectionTextWithoutNumbers(sel, range) {
    var t = (window.__notepad && window.__notepad.cleanRangeText)
      ? window.__notepad.cleanRangeText(range)
      : ((window.IronInkSanitize && window.IronInkSanitize.rangeTextWithoutNumbers)
          ? window.IronInkSanitize.rangeTextWithoutNumbers(range) : null);
    return t != null ? t : sel.toString();
  }
  function textWithoutVerseNumbers(el) {
    var r = document.createRange();
    r.selectNodeContents(el);
    var t = (window.__notepad && window.__notepad.cleanRangeText) ? window.__notepad.cleanRangeText(r) : null;
    if (t != null) return t;
    if (!el.querySelector || !el.querySelector('.guide-vnum')) return el.textContent;
    var copy = el.cloneNode(true);
    copy.querySelectorAll('.guide-vnum, .notepad-marker').forEach(function (n) { n.remove(); });
    return copy.textContent;
  }

  document.addEventListener('mouseup', function (e) {
    if (e.target.closest && (
          e.target.closest('#unifiedPopup') ||
          e.target.closest('#inlineChatModal') ||
          e.target.closest('#unifiedConvoPanel'))) return;

    // Only fire on a deliberate highlight of study content — never on top of an
    // open dialog/form, and never when the release lands on a UI control. This is
    // the single guard that kills the several "stale selection" tooltip symptoms.
    if (isBlockingOverlayOpen() || isUiControlTarget(e.target)) return;

    var sel = window.getSelection();
    if (!sel) return;

    // Single-click on <em>/<i>: italic foreign-language terms (Greek, Hebrew, Latin
    // transliterations) are naturally clicked rather than drag-selected. A single click
    // produces a collapsed selection that would otherwise exit silently — detect the
    // click target instead and use the element's text content as the lookup term.
    var emTarget = null;
    if (!sel.rangeCount || sel.isCollapsed) {
      var tgt = e.target;
      if (tgt) {
        if (tgt.tagName === 'EM' || tgt.tagName === 'I') {
          emTarget = tgt;
        } else if (tgt.closest) {
          emTarget = tgt.closest('em, i');
        }
      }
      if (!emTarget) return;
    }

    var selText, rect, anchorNode, startNode;

    if (emTarget) {
      selText    = textWithoutVerseNumbers(emTarget).trim();
      if (!selText || selText.length < 2) return;
      rect       = emTarget.getBoundingClientRect();
      anchorNode = emTarget;
      startNode  = emTarget;
    } else {
      var range  = sel.getRangeAt(0);
      selText = selectionTextWithoutNumbers(sel, range).trim();
      // Short words ("God", "sin") open the panel only in the member's own study,
      // where they can be marked.
      var ownStudy = !!(window.IronInkStudyMarks && window.IronInkStudyMarks.owns(range.startContainer));
      if (!selText || selText.length < (ownStudy ? 2 : 4)) return;
      rect       = range.getBoundingClientRect();
      startNode  = range.startContainer;   // where the highlight begins (Mark my place)
      // Normalize text node → parent element: text nodes inside <em>/<i> and other
      // inline elements may not pass Node.contains() uniformly across all browsers
      var cac = range.commonAncestorContainer;
      anchorNode = (cac.nodeType === 3) ? cac.parentElement : cac;
      if (!anchorNode) return;
    }

    // Resolve which study container the selection lives in (and its title)
    var ctx = resolveStudyContext(anchorNode);
    if (!ctx) return;

    _inScripture   = ctx.inScripture;
    _lookupOnly    = (ctx.lookupOnly === true);
    // Scripture reader: capture the chapter-note anchor (scripture-notes.js) while
    // the selection is live — the quote without verse numbers, which occurrence
    // of it, and the verses it covers. Its `text` (the passage with a space
    // between verses) becomes the selection text the panel shows and looks up;
    // the anchor's own quote is what a chapter note is saved against.
    var scriptureAnchor = (ctx.inScripture && window.__scriptureNotes)
      ? window.__scriptureNotes.captureSelection() : null;
    if (scriptureAnchor) selText = scriptureAnchor.text || scriptureAnchor.quote;
    ctx.scriptureAnchor = scriptureAnchor;
    // A study view with bookmarks (study-bookmark.js) offers Mark my place,
    // anchored at the start of this highlight. Never in Scripture.
    var bmCtrl = (!ctx.inScripture && window.IronInkStudyBookmark) ? window.IronInkStudyBookmark.forNode(startNode) : null;
    ctx.bookmark = bmCtrl ? { ctrl: bmCtrl, node: startNode } : null;
    // The member's own open study can be marked: these exact words, or the italic
    // term that was clicked (study-marks.js).
    ctx.marks = null;
    if (window.IronInkStudyMarks) {
      var markRange = range;
      if (emTarget) { markRange = document.createRange(); markRange.selectNodeContents(emTarget); }
      ctx.marks = window.IronInkStudyMarks.capture(markRange);
    }
    // Original tab: the Bible reference this highlight belongs to, if any — the
    // highlighted verse(s) on the Scripture page, or the verse quotation the
    // highlight sits in inside a study. null → the tab offers a reference box.
    ctx.origRef = scriptureAnchor
      ? { book: scriptureAnchor.book, chapter: scriptureAnchor.chapter,
          verseStart: scriptureAnchor.verseStart, verseEnd: scriptureAnchor.verseEnd }
      : (ctx.inScripture ? null : quotationRefAt(anchorNode, emTarget ? null : range));
    upSelectedText = selText;
    // Capture which occurrence was highlighted now, while the selection is live.
    upOccurrence   = scriptureAnchor ? scriptureAnchor.occurrence : computeSelectionOccurrence(selText);
    icmTopic       = ctx.topic;
    // Phase 1: the highlight-selection trigger now opens the unified conversation
    // panel (grounded), not the old #unifiedPopup tooltip. showUp() and the rest
    // of the old tooltip remain defined but unreachable pending Phase 2 removal.
    openUnifiedGrounded(selText, upOccurrence, ctx);
    // Suppress any legacy dictionary tooltip that may fire after its 400 ms debounce
    setTimeout(function () {
      var dictTt = document.getElementById('dictTooltip');
      if (dictTt && ucpEl && ucpEl.style.display !== 'none') dictTt.style.display = 'none';
    }, 450);
  });

  // True once the tooltip is engaged — a Define/Explore/Verse pane is open (a
  // result the user may still be reading), as opposed to the fresh, action-buttons
  // -only state. `.up-content` is display:none until a pane is activated.
  function upShowingResult() {
    var content = upEl && upEl.querySelector('.up-content');
    return !!(content && content.style.display !== 'none');
  }

  // Dismiss popup on click outside
  document.addEventListener('mousedown', function (e) {
    if (upEl && upEl.style.display !== 'none' &&
        !e.target.closest('#unifiedPopup') &&
        !e.target.closest('.tooltip-font-ctrl')) {
      // Don't let an incidental outside click destroy a lookup result — once a
      // pane is open it persists until the user explicitly closes it (×, Dismiss,
      // or a successful Save to Notepad). A fresh buttons-only tooltip still closes.
      if (upShowingResult()) return;
      upEl.style.display = 'none';
    }
  });
  // Prevent scrollbar/scroll clicks inside popup from bubbling to the dismiss handler
  upEl.addEventListener('mousedown', function (e) { e.stopPropagation(); });

  // ── Draggable header (shared helper — also used by #askAiPanel) ─────────────
  // Drags `el` by its `handle`, clamped to the viewport. Clicks on buttons in
  // the handle (e.g. the close ×) are ignored so they fire normally.
  function makeDraggable(el, handle) {
    var off = null;
    handle.addEventListener('mousedown', function (e) {
      if (e.target.closest('button')) return;
      var r = el.getBoundingClientRect();
      off = { x: e.clientX - r.left, y: e.clientY - r.top };
      document.body.style.userSelect = 'none';
    });
    document.addEventListener('mousemove', function (e) {
      if (!off) return;
      var vw = window.innerWidth, vh = window.innerHeight;
      var pw = el.offsetWidth,  ph = el.offsetHeight;
      el.style.left = Math.min(Math.max(0, e.clientX - off.x), vw - pw) + 'px';
      el.style.top  = Math.min(Math.max(0, e.clientY - off.y), vh - ph) + 'px';
    });
    document.addEventListener('mouseup', function () {
      if (!off) return;
      off = null;
      document.body.style.userSelect = '';
    });
  }
  makeDraggable(upEl, upEl.querySelector('.up-header'));

  // ── Popup interactions ─────────────────────────────────────────────────────
  upEl.querySelector('.up-close').addEventListener('click', function () {
    hideShareFooter();
    upEl.style.display = 'none';
  });

  upEl.querySelector('.up-share-btn').addEventListener('click', function () {
    var btn = this;
    if (_pendingBroadcast && window.roomSocket) {
      window.roomSocket.emit('room-tooltip-broadcast', _pendingBroadcast);
    }
    btn.textContent = 'Shared ✓';
    btn.disabled    = true;
    setTimeout(function () {
      hideShareFooter();
      btn.textContent = 'Share to Chat';
      btn.disabled    = false;
    }, 1500);
  });

  upEl.querySelector('.up-private-btn').addEventListener('click', function () {
    hideShareFooter();
  });

  upEl.querySelector('.up-pin-dismiss-btn').addEventListener('click', function () {
    hidePinFooter();
  });

  upEl.querySelector('.up-pin-btn').addEventListener('click', function () {
    var btn = this;
    if (!_pendingPinData) return;
    var pins = loadPins();
    pins.unshift({
      id:       Date.now(),
      type:     _pendingPinData.type,
      term:     _pendingPinData.term,
      content:  _pendingPinData.content,
      pinnedAt: new Date().toISOString(),
    });
    savePins(pins);
    renderPinSidebar(pins);
    btn.textContent = 'Pinned ✓';
    btn.disabled    = true;
    setTimeout(function () {
      hidePinFooter();
      btn.textContent = 'Pin to Sidebar';
      btn.disabled    = false;
    }, 1500);
  });

  // ── Notepad: "Add Note" (anchored personal note — skips AI) ─────────────────
  upEl.querySelector('.up-note-btn').addEventListener('click', function () {
    if (!window.__notepad) return;
    // Capture the selection now — ensureNotepadCtx may pop a confirm modal first.
    var quote = upSelectedText, occ = upOccurrence;
    ensureNotepadCtx(function (ctx) {
      upEl.style.display = 'none';
      window.__notepad.startAnchoredNote(ctx.id, ctx.title, quote, occ);
    });
  });

  // ── Notepad: "Save to Notepad" (anchored lookup — captures term + result) ───
  // Dismiss closes the whole tooltip (same as the × button), not just the footer.
  upEl.querySelector('.up-save-note-dismiss').addEventListener('click', function () {
    hideSaveNoteFooter();
    upEl.style.display = 'none';
  });

  upEl.querySelector('.up-save-note-btn').addEventListener('click', function () {
    var btn = this;
    if (!_pendingNoteData || !window.__notepad) return;
    // Capture the note data now — ensureNotepadCtx may pop a confirm modal first.
    var data = _pendingNoteData;
    ensureNotepadCtx(function (ctx) {
      btn.disabled    = true;
      btn.textContent = 'Saving…';
      window.__notepad.saveLookupNote(ctx.id, ctx.title, data, function (ok) {
        if (!ok) { btn.textContent = 'Save to Notepad'; btn.disabled = false; return; }
        // Saved: give clear feedback via the app toast, then close the tooltip cleanly.
        hideSaveNoteFooter();
        btn.textContent = 'Save to Notepad';
        btn.disabled    = false;
        upEl.style.display = 'none';
        showToast('Saved to Notepad');
      });
    });
  });

  upEl.querySelector('.up-define-btn').addEventListener('click', function () {
    upEl.querySelector('.up-content').style.display     = 'flex';
    upEl.querySelector('.up-define-pane').style.display = 'flex';
    upEl.querySelector('.up-ai-pane').style.display     = 'none';
    upEl.querySelector('.up-verse-pane').style.display  = 'none';
    upEl.querySelector('.up-define-btn').classList.add('up-btn-active');
    upEl.querySelector('.up-ai-btn').classList.remove('up-btn-active');
    upEl.querySelector('.up-verse-btn').classList.remove('up-btn-active');

    var defEl = upEl.querySelector('.up-definition');
    defEl.innerHTML = '<span class="up-loading">Looking up definition…</span>';
    clampUp();

    fetch('/api/dictionary/define', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ term: upSelectedText }),
    })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.error) {
        defEl.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">' + esc(data.error) + '</span>';
      } else {
        defEl.innerHTML = renderMarkdown(data.definition);
        if (!_lookupOnly && window.ROOM_CODE && window.isHost) {
          showShareFooter({ roomCode: window.ROOM_CODE, type: 'Define', term: upSelectedText, response: data.definition });
        }
        if (!_lookupOnly && _inScripture) {
          showPinFooter({ type: 'Define', term: upSelectedText, content: data.definition });
        }
        showSaveNoteFooter({ quote: upSelectedText, question: null, content: data.definition, source: 'define', occurrence: upOccurrence });
      }
      clampUp();
    })
    .catch(function () {
      defEl.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Definition unavailable.</span>';
      clampUp();
    });
  });

  upEl.querySelector('.up-ai-btn').addEventListener('click', function () {
    upEl.querySelector('.up-content').style.display     = 'flex';
    upEl.querySelector('.up-define-pane').style.display = 'none';
    upEl.querySelector('.up-verse-pane').style.display  = 'none';
    upEl.querySelector('.up-ai-pane').style.display     = 'flex';
    upEl.querySelector('.up-ai-btn').classList.add('up-btn-active');
    upEl.querySelector('.up-define-btn').classList.remove('up-btn-active');
    upEl.querySelector('.up-verse-btn').classList.remove('up-btn-active');
    clampUp();
    setTimeout(function () { upEl.querySelector('.up-ai-input').focus(); }, 40);
  });

  upEl.querySelector('.up-verse-btn').addEventListener('click', function () {
    upEl.querySelector('.up-content').style.display     = 'flex';
    upEl.querySelector('.up-define-pane').style.display = 'none';
    upEl.querySelector('.up-ai-pane').style.display     = 'none';
    upEl.querySelector('.up-verse-pane').style.display  = 'flex';
    upEl.querySelector('.up-verse-btn').classList.add('up-btn-active');
    upEl.querySelector('.up-define-btn').classList.remove('up-btn-active');
    upEl.querySelector('.up-ai-btn').classList.remove('up-btn-active');

    var verseEl = upEl.querySelector('.up-verse-result');
    verseEl.innerHTML = '<span class="up-loading">Looking up verse…</span>';
    clampUp();

    fetch('/api/library/verse', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ reference: upSelectedText }),
    })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.error) {
        verseEl.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">' + esc(data.error) + '</span>';
      } else {
        verseEl.innerHTML = renderMarkdown(data.verse);
        if (!_lookupOnly && window.ROOM_CODE && window.isHost) {
          showShareFooter({ roomCode: window.ROOM_CODE, type: 'Verse Lookup', term: upSelectedText, response: data.verse });
        }
        if (!_lookupOnly && _inScripture) {
          showPinFooter({ type: 'Verse Lookup', term: upSelectedText, content: data.verse });
        }
        showSaveNoteFooter({ quote: upSelectedText, question: null, content: data.verse, source: 'verse', occurrence: upOccurrence });
      }
      clampUp();
    })
    .catch(function () {
      verseEl.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Verse lookup unavailable.</span>';
      clampUp();
    });
  });

  upEl.querySelector('.up-ai-ask-btn').addEventListener('click', function () {
    var q = upEl.querySelector('.up-ai-input').value.trim();
    if (!q) { upEl.querySelector('.up-ai-input').focus(); return; }
    doInlineAsk(q);
  });

  upEl.querySelector('.up-ai-input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      var q = upEl.querySelector('.up-ai-input').value.trim();
      if (q) doInlineAsk(q);
    }
  });

  async function doInlineAsk(question) {
    var askBtn = upEl.querySelector('.up-ai-ask-btn');
    var resp   = upEl.querySelector('.up-ai-response');
    askBtn.disabled    = true;
    resp.style.display = 'block';
    resp.textContent   = 'Thinking…';

    try {
      var res  = await fetch('/api/library/ask', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          question:        question,
          highlightedText: upSelectedText,
          studyTopic:      icmTopic,
        }),
      });
      var data = await res.json();
      if (data.success) {
        resp.innerHTML = renderMarkdown(data.answer);
        if (!_lookupOnly && window.ROOM_CODE && window.isHost) {
          showShareFooter({ roomCode: window.ROOM_CODE, type: 'Explore', term: upSelectedText, response: data.answer });
        }
        if (!_lookupOnly && _inScripture) {
          showPinFooter({ type: 'Explore', term: upSelectedText, content: data.answer });
        }
        showSaveNoteFooter({ quote: upSelectedText, question: question, content: data.answer, source: 'explore', occurrence: upOccurrence });
      } else {
        resp.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Error: ' + esc(data.error || 'Failed.') + '</span>';
      }
      clampUp();
    } catch (err) {
      resp.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Error: ' + esc(err.message) + '</span>';
      clampUp();
    } finally {
      askBtn.disabled = false;
    }
  }

  upEl.querySelector('.up-chat-btn').addEventListener('click', function () {
    upEl.style.display = 'none';
    openIcm(upSelectedText, icmTopic);
  });


  // ── Chat modal ─────────────────────────────────────────────────────────────
  // Track whether the floating notepad was open when the chat launched, so we can
  // restore it on close. Study Chat is a full-screen modal; the notepad is a high
  // z-index floating panel — leaving both up makes them fight for the same space.
  // Hiding the notepad while the chat is open (and restoring it after) keeps both
  // features intact without an overlay/z-index conflict.
  var _notepadWasOpen = false;

  function openIcm(selectedText, topic) {
    icmContextText = selectedText;
    icmTopic       = topic;
    icmHistory     = [];

    icmEl.querySelector('.icm-context-text').textContent = selectedText;
    icmEl.querySelector('.icm-thread').innerHTML         = '';
    icmEl.querySelector('.icm-input').value              = '';

    // Stand the notepad down for the duration of the chat, remembering its state.
    _notepadWasOpen = !!(window.__notepad && window.__notepad.isOpen && window.__notepad.isOpen());
    if (_notepadWasOpen) window.__notepad.close();

    icmEl.style.display = 'flex';
    setTimeout(function () { icmEl.querySelector('.icm-input').focus(); }, 40);
  }

  function closeIcm() {
    icmEl.style.display = 'none';
    // Restore the notepad exactly as the user left it before opening the chat.
    if (_notepadWasOpen && window.__notepad) window.__notepad.open();
    _notepadWasOpen = false;
  }

  icmEl.querySelector('.icm-close').addEventListener('click', closeIcm);
  icmEl.addEventListener('click', function (e) {
    if (e.target === icmEl) closeIcm();
  });

  icmEl.querySelector('.icm-send-btn').addEventListener('click', doSendChat);
  icmEl.querySelector('.icm-input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSendChat(); }
  });

  function icmAppendMsg(role, text) {
    var thread = icmEl.querySelector('.icm-thread');
    var msg    = document.createElement('div');
    msg.className = 'icm-msg icm-msg-' + role;
    var label    = role === 'user' ? 'You' : 'Iron & Ink';
    var bodyHtml = esc(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\n/g, '<br>');
    msg.innerHTML =
      '<div class="icm-msg-label">' + label + '</div>' +
      '<div class="icm-msg-body">' + bodyHtml + '</div>';
    thread.appendChild(msg);
    thread.scrollTop = thread.scrollHeight;
  }

  async function doSendChat() {
    var input = icmEl.querySelector('.icm-input');
    var q     = input.value.trim();
    if (!q) return;

    var sendBtn = icmEl.querySelector('.icm-send-btn');
    sendBtn.disabled = true;
    input.value = '';

    var msgContent;
    if (icmHistory.length === 0 && icmContextText) {
      msgContent = 'I am reading a study on "' + icmTopic + '" and have selected this passage:\n\n"' +
        icmContextText + '"\n\n' + q;
    } else {
      msgContent = q;
    }

    icmAppendMsg('user', q);
    icmHistory.push({ role: 'user', content: msgContent });

    var loadEl = document.createElement('div');
    loadEl.className  = 'icm-loading';
    loadEl.textContent = 'Thinking…';
    var thread = icmEl.querySelector('.icm-thread');
    thread.appendChild(loadEl);
    thread.scrollTop = thread.scrollHeight;

    try {
      var res  = await fetch('/api/library/ask', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ history: icmHistory }),
      });
      var data = await res.json();
      loadEl.remove();
      if (data.success) {
        icmHistory.push({ role: 'assistant', content: data.answer });
        icmAppendMsg('assistant', data.answer);
      } else {
        icmAppendMsg('assistant', 'Error: ' + (data.error || 'Failed to get answer.'));
      }
    } catch (err) {
      loadEl.remove();
      icmAppendMsg('assistant', 'Error: ' + err.message);
    } finally {
      sendBtn.disabled = false;
      input.focus();
    }
  }

  // ── Scripture pin sidebar ──────────────────────────────────────────────────

  function loadPins() {
    try { return JSON.parse(localStorage.getItem(PINS_KEY) || '[]'); }
    catch { return []; }
  }

  function savePins(pins) {
    localStorage.setItem(PINS_KEY, JSON.stringify(pins));
  }

  function renderPinSidebar(pins) {
    var list  = document.getElementById('spsList');
    var empty = document.getElementById('spsEmpty');
    if (!list) return;

    // Pin to Sidebar is retired (chapter notes replaced it): the section shows
    // only for a member who still has pins saved from before.
    var legacy = document.getElementById('spsLegacyPins');
    if (legacy) legacy.style.display = (pins && pins.length) ? '' : 'none';

    list.innerHTML = '';

    if (!pins || !pins.length) {
      if (empty) empty.style.display = '';
      return;
    }
    if (empty) empty.style.display = 'none';

    var typeShort = { 'Define': 'Define', 'Explore': 'Explore', 'Verse Lookup': 'Verse' };

    pins.forEach(function (pin) {
      var item = document.createElement('div');
      item.className = 'sps-item';

      var label    = typeShort[pin.type] || pin.type;
      var termDisp = pin.term.length > 42 ? pin.term.slice(0, 42) + '…' : pin.term;

      var bodyHtml = '';
      try {
        bodyHtml = window.IronInkSanitize
          ? window.IronInkSanitize.markdown(pin.content || '')
          : '<pre>' + esc(pin.content || '') + '</pre>';
      } catch (e) {
        bodyHtml = esc(pin.content || '');
      }

      item.innerHTML =
        '<div class="sps-item-header">' +
          '<span class="sps-type-badge">' + esc(label) + '</span>' +
          '<span class="sps-item-term" title="' + esc(pin.term) + '">' + esc(termDisp) + '</span>' +
          '<button class="sps-remove-btn" aria-label="Remove pin" title="Remove">×</button>' +
        '</div>' +
        '<div class="sps-item-body">' + bodyHtml + '</div>';

      item.querySelector('.sps-remove-btn').addEventListener('click', function () {
        var updated = loadPins().filter(function (p) { return p.id !== pin.id; });
        savePins(updated);
        renderPinSidebar(updated);
      });

      list.appendChild(item);
    });
  }

  // Initialize sidebar on scripture page load
  if (document.getElementById('spsList')) {
    renderPinSidebar(loadPins());
  }

  // ── Standalone "Ask AI" floating panel (Ctrl+Alt+T) ─────────────────────────
  // A single-purpose, draggable panel for asking study questions without a
  // selection. Reuses the existing /api/library/ask endpoint with conversation
  // history, the shared makeDraggable helper, resolveStudyContext for context,
  // and renderMarkdown for answers — so its voice/formatting match the tooltip.
  var aapEl      = null;
  var aapTopic   = '';
  var aapHistory = [];

  function buildAskPanel() {
    var el = document.createElement('div');
    el.id        = 'askAiPanel';
    el.className = 'ask-ai-panel';
    el.style.display = 'none';
    el.innerHTML =
      '<div class="aap-header">' +
        '<span class="aap-title">Ask AI</span>' +
        '<kbd class="aap-hint">Ctrl+Alt+T</kbd>' +
        '<button class="aap-close" title="Close" aria-label="Close">×</button>' +
      '</div>' +
      '<div class="aap-thread"></div>' +
      '<div class="aap-input-row">' +
        '<textarea class="aap-input" rows="2" placeholder="Ask a question about this study…"></textarea>' +
        '<button class="aap-ask-btn">Ask</button>' +
      '</div>';
    document.body.appendChild(el);

    el.querySelector('.aap-close').addEventListener('click', closeAskPanel);
    el.querySelector('.aap-ask-btn').addEventListener('click', aapAsk);
    el.querySelector('.aap-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aapAsk(); }
    });
    // Don't let clicks inside the panel reach the popup's outside-dismiss handler
    el.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    makeDraggable(el, el.querySelector('.aap-header'));
    return el;
  }

  function openAskPanel() {
    if (!aapEl) aapEl = buildAskPanel();

    // Fresh session each summon: reset history, context, thread and input
    aapHistory = [];
    var ctx    = resolveStudyContext(null);
    aapTopic   = ctx ? ctx.topic : '';
    aapEl.querySelector('.aap-thread').innerHTML = '';
    aapEl.querySelector('.aap-input').value      = '';

    // Center on screen (no selection to anchor to), then draggable thereafter
    aapEl.style.visibility = 'hidden';
    aapEl.style.display    = 'flex';
    var pw = aapEl.offsetWidth, ph = aapEl.offsetHeight;
    aapEl.style.left = Math.max(8, (window.innerWidth  - pw) / 2) + 'px';
    aapEl.style.top  = Math.max(8, (window.innerHeight - ph) / 2) + 'px';
    aapEl.style.visibility = '';

    setTimeout(function () { aapEl.querySelector('.aap-input').focus(); }, 40);
  }

  function closeAskPanel() {
    if (aapEl) aapEl.style.display = 'none';
  }

  function toggleAskPanel() {
    if (aapEl && aapEl.style.display !== 'none') closeAskPanel();
    else openAskPanel();
  }

  function aapAppendMsg(role, bodyHtml) {
    var thread = aapEl.querySelector('.aap-thread');
    var msg    = document.createElement('div');
    msg.className = 'aap-msg aap-msg-' + role;
    msg.innerHTML =
      '<div class="aap-msg-label">' + (role === 'user' ? 'You' : 'Iron & Ink') + '</div>' +
      '<div class="aap-msg-body">' + bodyHtml + '</div>';
    thread.appendChild(msg);
    thread.scrollTop = thread.scrollHeight;
    return msg;
  }

  function aapAsk() {
    var input = aapEl.querySelector('.aap-input');
    var btn   = aapEl.querySelector('.aap-ask-btn');
    var q     = input.value.trim();
    if (!q) { input.focus(); return; }

    input.value  = '';
    btn.disabled = true;

    // First turn carries the inherited study context; later turns rely on the
    // accumulated history so the AI remembers the conversation.
    var content = (aapHistory.length === 0 && aapTopic)
      ? 'I am reading a study on "' + aapTopic + '". ' + q
      : q;

    aapAppendMsg('user', esc(q).replace(/\n/g, '<br>'));
    aapHistory.push({ role: 'user', content: content });

    var pending = aapAppendMsg('assistant', '<span class="up-loading">Thinking…</span>');
    var body    = pending.querySelector('.aap-msg-body');

    fetch('/api/library/ask', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ history: aapHistory }),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.success) {
          body.innerHTML = renderMarkdown(data.answer);
          aapHistory.push({ role: 'assistant', content: data.answer });
        } else {
          body.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Error: ' +
            esc(data.error || 'Failed.') + '</span>';
          aapHistory.pop();  // drop the unanswered user turn
        }
      })
      .catch(function (err) {
        body.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Error: ' +
          esc(err.message) + '</span>';
        aapHistory.pop();
      })
      .then(function () {
        btn.disabled = false;
        input.focus();
        var thread = aapEl.querySelector('.aap-thread');
        thread.scrollTop = thread.scrollHeight;
      });
  }

  // Ctrl+Alt+T summons / toggles the panel — mirrors the dm-badge.js pattern.
  // Phase 1: routes to the unified conversation panel (ungrounded). The old
  // toggleAskPanel()/#askAiPanel remain defined but unreachable pending Phase 2.
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.altKey && e.code === 'KeyT') {
      var tag = document.activeElement ? document.activeElement.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      toggleUnifiedUngrounded();
    }
  });

  // ══ Unified conversation panel (Phase 1) ═══════════════════════════════════
  // One centered, draggable, threaded panel replacing three overlapping widgets
  // as the reachable UI: #unifiedPopup (grounded tooltip), #askAiPanel (threaded
  // ask) and #inlineChatModal (grounded chat). Two entry points:
  //   • highlight a selection → grounded  (selection + Define/Explore/Verse)
  //   • Ctrl+Alt+T            → ungrounded (no selection, waiting for a question)
  // The threaded spine mirrors #askAiPanel; grounded turn-one folding mirrors the
  // old #inlineChatModal; answers route their pin to the notepad (the single pin
  // destination now — the Scripture "Pin to Sidebar" is retired here).
  var ucpEl               = null;
  var ucpHistory          = [];
  var ucpTopic            = '';
  var ucpSelection        = '';
  var ucpOccurrence       = null;
  var ucpGrounded         = false;
  var ucpLookupOnly       = false;
  var ucpPendingBroadcast = null;
  var ucpLastPin          = null;    // pin payload for the most recent answer
  var ucpLastPinned       = false;   // per-answer duplicate-pin guard
  var ucpScriptureAnchor  = null;    // chapter-note anchor when grounded in Scripture
  var ucpBookmark         = null;    // { ctrl, node } — a highlight in a study view with bookmarks
  var ucpOrigRef          = null;    // { book, chapter, verseStart, verseEnd } the highlight belongs to
  var ucpOrigWord         = null;    // { book, chapter, verse, index } — Explain-this-word data for Explore

  function buildUnifiedPanel() {
    var el = document.createElement('div');
    el.id        = 'unifiedConvoPanel';
    el.className = 'unified-convo-panel';
    el.style.display = 'none';
    el.innerHTML =
      '<div class="ucp-header">' +
        '<span class="ucp-title">Iron &amp; Ink</span>' +
        '<kbd class="ucp-hint">Ctrl+Alt+T</kbd>' +
        // Reading-text zoom — the Teacher page's A−/A/A+ buttons (.guide-font-btn).
        '<span class="ucp-zoom" role="group" aria-label="Panel text size">' +
          '<button class="guide-font-btn guide-font-btn-sm ucp-font-dec" title="Smaller text" aria-label="Smaller text">A&#8722;</button>' +
          '<button class="guide-font-btn guide-font-btn-md ucp-font-reset" title="Reset text size" aria-label="Reset text size">A</button>' +
          '<button class="guide-font-btn guide-font-btn-lg ucp-font-inc" title="Larger text" aria-label="Larger text">A+</button>' +
        '</span>' +
        '<button class="ucp-close" title="Close" aria-label="Close">×</button>' +
      '</div>' +
      '<div class="ucp-context" style="display:none;">' +
        '<div class="ucp-selection"></div>' +
      '</div>' +
      // Highlight colors, bold, underline, erase (study-marks.js): only for words
      // in the member's own open study.
      '<div class="ucp-marks" role="group" aria-label="Mark these words" style="display:none;"></div>' +
      // Action row — present in BOTH modes. Buttons operate on the target text
      // decided by the trigger: the original selection when grounded, the typed
      // input when ungrounded (see ucpActionText).
      '<div class="ucp-actions">' +
        '<button class="ucp-define-btn">Define</button>' +
        '<button class="ucp-explore-btn">Explore</button>' +
        '<button class="ucp-verse-btn">Verse Lookup</button>' +
        '<button class="ucp-orig-btn" title="The Hebrew or Greek behind this verse, word by word">Original</button>' +
        '<button class="ucp-note-btn">Add Note</button>' +
        '<button class="ucp-note-btn ucp-mark-btn" style="display:none;" title="Bookmark this spot — the study will offer to bring you back here">Mark my place</button>' +
      '</div>' +
      '<div class="ucp-notice" style="display:none;"></div>' +
      '<div class="ucp-thread"></div>' +
      '<div class="ucp-footer" style="display:none;">' +
        '<button class="ucp-share-btn" style="display:none;">Share to Chat</button>' +
        '<button class="ucp-pin-btn" style="display:none;">Pin to Notepad</button>' +
      '</div>' +
      // A note with no highlighted text is filed under a section (notepad.js).
      '<label class="ucp-filed" style="display:none;">Filed under: <select class="ucp-filed-select"></select></label>' +
      '<div class="ucp-input-row">' +
        '<textarea class="ucp-input" rows="2" placeholder="Ask a question…"></textarea>' +
        '<button class="ucp-ask-btn">Ask</button>' +
      '</div>';
    document.body.appendChild(el);

    el.querySelector('.ucp-close').addEventListener('click', closeUnifiedPanel);
    el.querySelector('.ucp-font-dec').addEventListener('click',   function () { ucpSetFont(ucpFontSize - UCP_FONT_STEP); });
    el.querySelector('.ucp-font-reset').addEventListener('click', function () { ucpSetFont(UCP_FONT_DEFAULT); });
    el.querySelector('.ucp-font-inc').addEventListener('click',   function () { ucpSetFont(ucpFontSize + UCP_FONT_STEP); });
    el.querySelector('.ucp-ask-btn').addEventListener('click', ucpAsk);
    el.querySelector('.ucp-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ucpAsk(); }
    });
    el.querySelector('.ucp-define-btn').addEventListener('click', ucpDefine);
    el.querySelector('.ucp-verse-btn').addEventListener('click', ucpVerse);
    el.querySelector('.ucp-orig-btn').addEventListener('click', ucpOriginal);
    el.querySelector('.ucp-explore-btn').addEventListener('click', ucpExplore);
    el.querySelector('.ucp-note-btn').addEventListener('click', ucpAddNote);
    el.querySelector('.ucp-mark-btn').addEventListener('click', ucpMarkPlace);
    el.querySelector('.ucp-pin-btn').addEventListener('click', ucpPin);
    el.querySelector('.ucp-share-btn').addEventListener('click', ucpShare);
    // Typing clears any lingering empty-input notice.
    el.querySelector('.ucp-input').addEventListener('input', ucpClearNotice);
    // Keep clicks inside the panel from reaching any outside-dismiss handler.
    el.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    makeDraggable(el, el.querySelector('.ucp-header'));
    return el;
  }

  // ── Panel text size (A−/A/A+) ───────────────────────────────────────────
  // Teacher's TFONT_* bounds and step (teacher.js), under the panel's OWN key so
  // it never moves another page's zoom. Sets the panel root's font-size; the
  // reading text (selection, messages, answer markdown, input) is em-based in
  // styles.css and scales off it. Chrome (title, tabs, Pin/Share, Ask, the map
  // and its links/caption) is rem/px-sized and stays put. Default 18px = the
  // Scripture page's verse text (FONT_DEFAULT in scripture.js).
  var UCP_FONT_DEFAULT = 18, UCP_FONT_MIN = 12, UCP_FONT_MAX = 28, UCP_FONT_STEP = 2;
  var UCP_FONT_KEY = 'ironink_panel_font_size';
  var ucpFontSize  = UCP_FONT_DEFAULT;

  function ucpLoadFont() {
    try {
      var v = parseInt(localStorage.getItem(UCP_FONT_KEY), 10);
      if (v) return Math.min(UCP_FONT_MAX, Math.max(UCP_FONT_MIN, v));
    } catch (e) {}
    return UCP_FONT_DEFAULT;
  }
  function ucpApplyFont(size) {
    ucpFontSize = Math.min(UCP_FONT_MAX, Math.max(UCP_FONT_MIN, size));
    if (ucpEl) ucpEl.style.fontSize = ucpFontSize + 'px';
  }
  function ucpSetFont(size) {
    ucpApplyFont(size);
    try { localStorage.setItem(UCP_FONT_KEY, ucpFontSize); } catch (e) {}
  }

  // Always centered on screen (like the mini-inbox), in both modes — never
  // anchored to the selection. Draggable thereafter via the shared helper.
  function centerUnifiedPanel() {
    ucpApplyFont(ucpLoadFont());   // every open, on every page — before measuring
    ucpEl.style.visibility = 'hidden';
    ucpEl.style.display    = 'flex';
    var pw = ucpEl.offsetWidth, ph = ucpEl.offsetHeight;
    ucpEl.style.left = Math.max(8, (window.innerWidth  - pw) / 2) + 'px';
    ucpEl.style.top  = Math.max(8, (window.innerHeight - ph) / 2) + 'px';
    ucpEl.style.visibility = '';
  }

  // Clears thread, history, footer and per-answer guard. Called on OPEN only —
  // never by pin, so pinning leaves the conversation and input intact.
  function ucpResetConversation() {
    ucpHistory          = [];
    ucpLastPin          = null;
    ucpLastPinned       = false;
    ucpPendingBroadcast = null;
    ucpOrigWord         = null;   // a new conversation carries no word's data
    if (!ucpEl) return;
    ucpEl.querySelector('.ucp-thread').innerHTML       = '';
    ucpEl.querySelector('.ucp-input').value            = '';
    ucpEl.querySelector('.ucp-footer').style.display   = 'none';
    ucpEl.querySelector('.ucp-pin-btn').style.display  = 'none';
    ucpEl.querySelector('.ucp-share-btn').style.display = 'none';
    ucpClearNotice();
  }

  // Grounded open: a selection was highlighted. `ctx` is the resolved study
  // context (topic / inScripture / lookupOnly).
  function openUnifiedGrounded(selText, occurrence, ctx) {
    if (!ucpEl) ucpEl = buildUnifiedPanel();
    ucpGrounded   = true;
    ucpSelection  = selText;
    ucpOccurrence = (typeof occurrence === 'number') ? occurrence : null;
    ucpTopic      = ctx ? ctx.topic : '';
    ucpLookupOnly = !!(ctx && ctx.lookupOnly);
    // Keep the shared module flags in sync so canTakeNotes()/ensureNotepadCtx()
    // (which read _lookupOnly) resolve correctly for this grounding.
    _lookupOnly   = ucpLookupOnly;
    _inScripture  = !!(ctx && ctx.inScripture);
    ucpScriptureAnchor = (ctx && ctx.scriptureAnchor) || null;
    ucpBookmark = (ctx && ctx.bookmark) || null;
    ucpOrigRef  = (ctx && ctx.origRef) || null;
    ucpShowMarks(ctx && ctx.marks);

    ucpResetConversation();
    ucpEl.querySelector('.ucp-context').style.display = '';
    ucpEl.querySelector('.ucp-selection').textContent =
      selText.length > 160 ? selText.slice(0, 160) + '…' : selText;
    ucpUpdateNoteBtn();
    centerUnifiedPanel();
    setTimeout(function () { ucpEl.querySelector('.ucp-input').focus(); }, 40);
  }

  // Ungrounded open: Ctrl+Alt+T, no selection. Inherits only the study topic.
  function openUnifiedUngrounded() {
    if (!ucpEl) ucpEl = buildUnifiedPanel();
    var ctx = resolveStudyContext(null);
    ucpGrounded   = false;
    ucpSelection  = '';
    ucpOccurrence = null;
    ucpTopic      = ctx ? ctx.topic : '';
    ucpLookupOnly = !!(ctx && ctx.lookupOnly);
    _lookupOnly   = ucpLookupOnly;
    _inScripture  = !!(ctx && ctx.inScripture);
    ucpScriptureAnchor = null;
    ucpBookmark        = null;   // Ctrl+Alt+T never marks a place
    ucpOrigRef         = null;   // Original uses the typed reference (or its box)
    ucpShowMarks(null);          // nothing is selected to mark

    ucpResetConversation();
    ucpEl.querySelector('.ucp-context').style.display = 'none';
    ucpUpdateNoteBtn();
    centerUnifiedPanel();
    setTimeout(function () { ucpEl.querySelector('.ucp-input').focus(); }, 40);
  }

  // The marking row, for the words this panel was opened on. Choosing one closes
  // the panel, so the mark can be seen.
  function ucpShowMarks(sel) {
    var box = ucpEl.querySelector('.ucp-marks');
    box.style.display = sel ? '' : 'none';
    if (sel) window.IronInkStudyMarks.fillControls(box, sel, closeUnifiedPanel);
    else box.textContent = '';
  }

  function closeUnifiedPanel() {
    if (ucpEl) ucpEl.style.display = 'none';
  }

  function toggleUnifiedUngrounded() {
    if (ucpEl && ucpEl.style.display !== 'none') closeUnifiedPanel();
    else openUnifiedUngrounded();
  }

  function ucpAppendMsg(kind, bodyHtml, labelOverride) {
    var thread = ucpEl.querySelector('.ucp-thread');
    var msg    = document.createElement('div');
    msg.className = 'ucp-msg ucp-msg-' + kind;
    var label = labelOverride || (kind === 'user' ? 'You' : 'Iron & Ink');
    msg.innerHTML =
      '<div class="ucp-msg-label">' + esc(label) + '</div>' +
      '<div class="ucp-msg-body">' + bodyHtml + '</div>';
    thread.appendChild(msg);
    thread.scrollTop = thread.scrollHeight;
    return msg;
  }

  // Text an action button operates on. The TRIGGER decides, once, for the whole
  // panel session: a grounded panel (highlight) always operates on the original
  // selection — typed text never overrides or redirects it; an ungrounded panel
  // (Ctrl+Alt+T) operates on the typed input. Returns '' only in the ungrounded
  // empty-input case, the one case that earns an inline notice. Anchoring is NOT
  // derived from this helper — it keys on `ucpGrounded` alone.
  function ucpActionText() {
    if (ucpGrounded && ucpSelection) return ucpSelection;
    return ucpEl.querySelector('.ucp-input').value.trim();
  }

  // Brief inline message when an action is clicked with no text to act on. The
  // buttons stay enabled — the notice just explains what's needed.
  function ucpNotice(msg) {
    var el = ucpEl && ucpEl.querySelector('.ucp-notice');
    if (!el) return;
    el.textContent   = msg;
    el.style.display = '';
  }
  function ucpClearNotice() {
    var el = ucpEl && ucpEl.querySelector('.ucp-notice');
    if (el) { el.textContent = ''; el.style.display = 'none'; }
  }

  // Scripture reader: notes go to the chapter notes (scripture-notes.js) rather
  // than a study notepad. Only a highlighted passage can carry one — every
  // chapter note is anchored — so an ungrounded panel offers no note there.
  function ucpScriptureNotes() {
    return (ucpGrounded && ucpScriptureAnchor && _inScripture && !_lookupOnly && window.__scriptureNotes)
      ? window.__scriptureNotes : null;
  }

  // Add Note shows only where a notepad study is bound (or a saveable draft), or
  // on a highlighted Scripture passage — the same gate as the pin affordance.
  // Hidden (not errored) elsewhere.
  // "Filed under" for a note or pin with no quote: shown only when the panel isn't
  // grounded on a highlight and a study is bound to the notepad.
  function ucpSyncFiled() {
    var row = ucpEl && ucpEl.querySelector('.ucp-filed');
    if (!row) return;
    var select = row.querySelector('select');
    var ok = !ucpGrounded && !!notepadCtx() && !ucpScriptureNotes() && window.__notepad && window.__notepad.fillSectionSelect &&
      window.__notepad.fillSectionSelect(select, window.__notepad.sectionNow());
    row.style.display = ok ? '' : 'none';
  }
  function ucpFiledSection() {
    var row = ucpEl && ucpEl.querySelector('.ucp-filed');
    if (!row || row.style.display === 'none' || !window.__notepad) return undefined;
    return window.__notepad.selectedSection(row.querySelector('select'));
  }

  function ucpUpdateNoteBtn() {
    ucpSyncFiled();
    var noteBtn = ucpEl && ucpEl.querySelector('.ucp-note-btn:not(.ucp-mark-btn)');
    if (noteBtn) noteBtn.style.display = (canTakeNotes() || ucpScriptureNotes()) ? '' : 'none';
    // Mark my place: only for a highlight inside a study view that has bookmarks
    // (Study page, Library reader, Community reader — never Scripture).
    var markBtn = ucpEl && ucpEl.querySelector('.ucp-mark-btn');
    if (markBtn) {
      var canMark = !!(ucpGrounded && ucpBookmark && ucpBookmark.ctrl && !_inScripture && ucpBookmark.ctrl.hasId());
      markBtn.style.display = canMark ? '' : 'none';
      markBtn.disabled = false;
      markBtn.textContent = 'Mark my place';
    }
  }

  // Mark my place — bookmark the block holding the start of the highlight
  // (study-bookmark.js). The panel stays open; a short line confirms it.
  function ucpMarkPlace() {
    if (!ucpBookmark || !ucpBookmark.ctrl) return;
    var btn = ucpEl.querySelector('.ucp-mark-btn');
    var target = ucpBookmark;
    btn.disabled = true;
    ucpClearNotice();
    target.ctrl.markAt(target.node, function (ok) {
      btn.disabled = false;
      if (ucpBookmark !== target) return;   // the panel moved on to another highlight
      ucpNotice(ok ? 'Place marked.' : 'Could not mark your place. Please try again.');
    });
  }

  // Open the notepad after a pin / note lands so the member sees the entry. Uses
  // open() (never toggle): if it is already open, it stays open.
  function ucpOpenNotepad() {
    if (window.__notepad && typeof window.__notepad.open === 'function') {
      window.__notepad.open();
    }
  }

  // After any answer (Define / Verse / Ask) surface the per-answer footer. Pin
  // shows only where a notepad study is bound (canTakeNotes → degrades to hidden
  // on the Scripture reader / Community); Share only for a room host outside a
  // lookup-only reader. Resets the duplicate-pin guard so THIS answer pins once.
  function ucpShowAnswerFooter(pinData, type, responseText, termForShare) {
    ucpLastPin    = pinData;
    ucpLastPinned = false;
    var footer   = ucpEl.querySelector('.ucp-footer');
    var pinBtn   = ucpEl.querySelector('.ucp-pin-btn');
    var shareBtn = ucpEl.querySelector('.ucp-share-btn');

    var canPin   = canTakeNotes() || !!ucpScriptureNotes();
    var canShare = !ucpLookupOnly && !!window.ROOM_CODE && !!window.isHost;

    pinBtn.style.display = canPin ? '' : 'none';
    pinBtn.disabled      = false;
    pinBtn.textContent   = ucpPinLabel();

    shareBtn.style.display = canShare ? '' : 'none';
    shareBtn.disabled      = false;
    shareBtn.textContent   = 'Share to Chat';
    ucpPendingBroadcast    = canShare
      ? { roomCode: window.ROOM_CODE, type: type, term: (termForShare || ucpSelection), response: responseText }
      : null;

    footer.style.display = (canPin || canShare) ? 'flex' : 'none';
  }

  // A failed answer leaves nothing to pin or share: the footer goes, and with it
  // the last answer's pin and broadcast payloads.
  function ucpHideAnswerFooter() {
    ucpLastPin          = null;
    ucpLastPinned       = false;
    ucpPendingBroadcast = null;
    if (!ucpEl) return;
    ucpEl.querySelector('.ucp-footer').style.display    = 'none';
    ucpEl.querySelector('.ucp-pin-btn').style.display   = 'none';
    ucpEl.querySelector('.ucp-share-btn').style.display = 'none';
  }
  var UCP_UNFINISHED = "We couldn't finish this answer. Please try again.";
  function ucpFailHtml(msg) {
    return '<span style="color:#5a0a0a;font-style:italic;">' + esc(msg || UCP_UNFINISHED) + '</span>';
  }

  function ucpPinLabel() {
    return ucpScriptureNotes() ? 'Pin to Chapter Notes' : 'Pin to Notepad';
  }

  // Pin the most recent answer to the notepad. Grounded → anchored note (carries
  // quote + occurrence, so the notepad's superscript-marker machinery fires);
  // ungrounded → free note (quote null). Never closes or resets the panel. On a
  // highlighted Scripture passage it pins to the chapter notes instead.
  function ucpPin() {
    var btn = ucpEl.querySelector('.ucp-pin-btn');
    if (!ucpLastPin || ucpLastPinned) return;

    // Scripture reader → the chapter notes, anchored to the highlighted passage.
    var sn = ucpScriptureNotes();
    if (sn) {
      var pin = ucpLastPin;
      btn.disabled    = true;
      btn.textContent = 'Pinning…';
      sn.saveNote(ucpScriptureAnchor,
        { question: pin.question, content: pin.content, source: pin.source, geo: pin.geo },
        function (ok) {
          if (!ok) { btn.textContent = ucpPinLabel(); btn.disabled = false; return; }
          ucpLastPinned   = true;
          btn.textContent = 'Pinned ✓';
          btn.disabled    = true;
          showToast('Saved to Chapter Notes');
        });
      return;
    }

    if (!window.__notepad) return;
    var data = ucpLastPin;
    if (!data.quote) data = Object.assign({}, data, { section: ucpFiledSection() });
    ensureNotepadCtx(function (ctx) {
      btn.disabled    = true;
      btn.textContent = 'Pinning…';
      window.__notepad.saveLookupNote(ctx.id, ctx.title, data, function (ok) {
        if (!ok) { btn.textContent = 'Pin to Notepad'; btn.disabled = false; return; }
        // Per-answer guard: this specific answer is pinned; a NEW answer re-enables.
        ucpLastPinned   = true;
        btn.textContent = 'Pinned ✓';
        btn.disabled    = true;
        showToast('Saved to Notepad');
        ucpOpenNotepad();   // reveal the entry that just landed
      });
    });
  }

  function ucpShare() {
    var btn = ucpEl.querySelector('.ucp-share-btn');
    if (ucpPendingBroadcast && window.roomSocket) {
      window.roomSocket.emit('room-tooltip-broadcast', ucpPendingBroadcast);
    }
    btn.textContent = 'Shared ✓';
    btn.disabled    = true;
    setTimeout(function () {
      btn.textContent = 'Share to Chat';
      btn.disabled    = false;
    }, 1500);
  }

  function ucpDefine() {
    var term = ucpActionText();
    if (!term) { ucpNotice('Type a word to define.'); return; }

    ucpClearNotice();
    // The trigger decides: a grounded panel defined the selection, so the pin
    // anchors to it — for every action, for the whole session. An ungrounded
    // panel defined a typed term, which has no reliable occurrence in the study,
    // so it pins as a free note.
    var anchored = ucpGrounded && !!ucpSelection;
    var msg  = ucpAppendMsg('assistant', '<span class="up-loading">Looking up definition…</span>', 'Definition');
    var body = msg.querySelector('.ucp-msg-body');
    fetch('/api/dictionary/define', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      // What was highlighted goes with its verses, when they are known; a typed word as typed.
      body:    JSON.stringify(anchored ? { term: term, ref: ucpOrigRef || undefined, scripture: _inScripture } : { term: term, typed: true }),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.notFound) {
          // Gracious miss, not an error — and on the offline path no AI was called.
          body.innerHTML = '<span style="color:#6B4226;font-style:italic;">' +
            esc(data.message || ('No definition found for “' + term + '”.')) + '</span>';
        } else if (data.error) {
          body.innerHTML = ucpFailHtml(data.error);
          ucpHideAnswerFooter();
        } else {
          // Provenance caption (Accordance-style): show which source answered —
          // Easton's Bible Dictionary, Webster's, etc. — beneath the definition.
          var srcHtml = data.sourceLabel
            ? '<div class="ucp-src" style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(107,66,38,0.2);font-size:0.78em;color:#6B4226;opacity:0.85;font-style:italic;">' + esc(data.sourceLabel) + '</div>'
            : '';
          body.innerHTML = renderMarkdown(data.definition) + srcHtml;
          // Easton's text is shown as published — its one-pin map comes from the
          // headword, so no words in it are turned into links.
          ucpAttachMap(body, data.map, data.source === 'eastons' ? { linkNames: false } : null);
          ucpShowAnswerFooter(
            { quote: anchored ? term : null, question: null, content: data.definition,
              source: 'define', occurrence: anchored ? ucpOccurrence : null,
              geo: ucpGeoRefs(data.map) },
            'Define', data.definition, term);
        }
        var t = ucpEl.querySelector('.ucp-thread'); t.scrollTop = t.scrollHeight;
      })
      .catch(function () {
        body.innerHTML = ucpFailHtml();
        ucpHideAnswerFooter();
      });
  }

  function ucpVerse() {
    // Verse Lookup resolves locally (NASB primary, ASV fallback) — no external API.
    var ref = ucpActionText();
    if (!ref) { ucpNotice('Type a verse reference to look up.'); return; }
    ucpClearNotice();
    // Same trigger-decides rule as Define (see ucpDefine).
    var anchored = ucpGrounded && !!ucpSelection;
    var msg  = ucpAppendMsg('assistant', '<span class="up-loading">Looking up verse…</span>', 'Verse');
    var body = msg.querySelector('.ucp-msg-body');
    fetch('/api/library/verse', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ reference: ref }),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.error) {
          body.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">' + esc(data.error) + '</span>';
        } else {
          body.innerHTML = renderMarkdown(data.verse);
          ucpShowAnswerFooter(
            { quote: anchored ? ref : null, question: null, content: data.verse,
              source: 'verse', occurrence: anchored ? ucpOccurrence : null },
            'Verse Lookup', data.verse, ref);
        }
        var t = ucpEl.querySelector('.ucp-thread'); t.scrollTop = t.scrollHeight;
      })
      .catch(function () {
        body.innerHTML = '<span style="color:#5a0a0a;font-style:italic;">Verse lookup unavailable.</span>';
      });
  }

  // ══ Original tab — the Hebrew / Greek behind a verse, word by word ══════════
  // Every word, transliteration, gloss, parsing and definition comes from the
  // STEPBible data on the server (lib/original.js) — never from the AI. All of
  // it is set with textContent: original-language strings are data, not HTML.
  var ORIG_MAX_VERSES = 10;
  var ORIG_ATTRIB_URL = 'https://www.STEPBible.org';
  var ORIG_CC_URL     = 'https://creativecommons.org/licenses/by/4.0/';
  var origFontsLoaded = false;

  // Noto Serif Hebrew (pointed Hebrew) and Noto Serif (polytonic Greek), from
  // Google Fonts, loaded the first time the tab is used.
  function origLoadFonts() {
    if (origFontsLoaded) return;
    origFontsLoaded = true;
    var link = document.createElement('link');
    link.rel  = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Noto+Serif+Hebrew:wght@400;600&family=Noto+Serif:wght@400;600&display=swap';
    document.head.appendChild(link);
  }

  var SUP_DIGITS = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
  function supNumbers(text) {
    var out = [];
    String(text || '').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, function (run) {
      out.push(parseInt(run.split('').map(function (c) { return SUP_DIGITS[c]; }).join(''), 10));
      return run;
    });
    return out;
  }

  // "Romans 5:1" / "1 John 2:1-3" → { book, chapter, verseStart, verseEnd }.
  // The book is checked by the server (same alias table as Verse Lookup).
  function parseRefText(s) {
    var m = String(s || '').trim().replace(/[‒–—―]/g, '-')
      .match(/^((?:[1-3]\s?)?[A-Za-z][A-Za-z .]*?)\s+(\d+)\s*:\s*(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return null;
    var a = parseInt(m[3], 10), b = m[4] ? parseInt(m[4], 10) : a;
    if (b < a) return null;
    return { book: m[1].trim(), chapter: parseInt(m[2], 10), verseStart: a, verseEnd: b };
  }

  // Inside a study, a highlight within a verse quotation knows its reference:
  // block form  > “text” — Ref (NASB 1995)   (blockquote.guide-bq)
  // inline form *“text”* — Ref               (<em> followed by " — Ref")
  // Multi-verse quotations carry superscript verse numbers (lib/asv.js), which
  // narrow the range to the verses the highlight actually covers.
  var QUOTE_REF_END_RE = /—\s*((?:[1-3]\s?)?[A-Za-z][A-Za-z .]*?\s\d+\s*:\s*\d+(?:\s*[-–]\s*\d+)?)\s*(?:\([^)]*\))?\s*$/;
  var QUOTE_REF_NEXT_RE = /^\s*—\s*((?:[1-3]\s?)?[A-Za-z][A-Za-z .]*?\s\d+\s*:\s*\d+(?:\s*[-–]\s*\d+)?)/;
  // The study text that follows `el` in its line, read across any marks
  // (study-marks.js) and without note markers.
  function textAfter(el) {
    var r = document.createRange();
    r.selectNodeContents(el.parentNode);
    r.setStartAfter(el);
    var t = (window.__notepad && window.__notepad.cleanRangeText) ? window.__notepad.cleanRangeText(r) : null;
    return t != null ? t : r.toString();
  }
  function quotationRefAt(node, range) {
    try {
      var el = node && (node.nodeType === 3 ? node.parentElement : node);
      if (!el || !el.closest) return null;
      var container = null, refText = null, m;
      var bq = el.closest('blockquote.guide-bq');
      if (bq) {
        m = (bq.textContent || '').match(QUOTE_REF_END_RE);
        if (m) { container = bq; refText = m[1]; }
      }
      if (!container) {
        var em = el.closest('em, i');
        var after = em ? textAfter(em) : '';
        m = after.match(QUOTE_REF_NEXT_RE);
        if (em && m && /^\s*“/.test(em.textContent || '')) { container = em; refText = m[1]; }
      }
      if (!container) return null;
      var ref = parseRefText(refText);
      if (!ref) return null;
      if (ref.verseEnd > ref.verseStart && range && container.contains(range.startContainer)) {
        var pre = document.createRange();
        pre.setStart(container, 0);
        pre.setEnd(range.startContainer, range.startOffset);
        var before = supNumbers(pre.toString());
        var inside = supNumbers(range.toString());
        var vs = before.length ? before[before.length - 1] : ref.verseStart;
        var ve = inside.length ? Math.max(vs, inside[inside.length - 1]) : vs;
        if (vs >= ref.verseStart && ve <= ref.verseEnd) { ref.verseStart = vs; ref.verseEnd = ve; }
      }
      return ref;
    } catch (e) { return null; }
  }

  function origRefLabel(r) {
    return r.book + ' ' + r.chapter + ':' + r.verseStart + (r.verseEnd > r.verseStart ? '-' + r.verseEnd : '');
  }

  // English words of the highlight, reduced to simple stems, for the
  // "possible match" tint. Short function words are left out.
  var ORIG_STOP = ('the and of to a an in is be for with that this his her its they them their you your ' +
    'our we us he she him it i me my o on at by as so then there not but from all have has had who whom ' +
    'which what will shall was were are am been do did does no nor or if into unto upon out up one').split(' ');
  function origStem(w) {
    w = String(w || '').toLowerCase().replace(/[^a-z]/g, '');
    if (w.length > 5) w = w.replace(/(ings|ing|edly|ed|es|ly|eth|est)$/, '');
    else if (w.length > 3) w = w.replace(/s$/, '');
    return w;
  }
  function origStems(text) {
    var set = {};
    String(text || '').split(/[^A-Za-z']+/).forEach(function (w) {
      var lw = w.toLowerCase().replace(/'s$/, '');
      if (!lw || ORIG_STOP.indexOf(lw) !== -1) return;
      var s = origStem(lw);
      if (s.length >= 3) set[s] = true;
    });
    return set;
  }

  function origAttribution() {
    var p = document.createElement('p');
    p.className = 'ucp-orig-attrib';
    p.appendChild(document.createTextNode('Original-language data: '));
    var a = document.createElement('a');
    a.href = ORIG_ATTRIB_URL; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = 'STEP Bible (STEPBible.org)';
    p.appendChild(a);
    p.appendChild(document.createTextNode(', based on work at Tyndale House, Cambridge. '));
    var cc = document.createElement('a');
    cc.href = ORIG_CC_URL; cc.target = '_blank'; cc.rel = 'noopener noreferrer';
    cc.textContent = 'CC BY 4.0';
    p.appendChild(cc);
    p.appendChild(document.createTextNode('.'));
    return p;
  }

  function origMessage(body, text, isError) {
    var p = document.createElement('p');
    p.className = 'ucp-orig-msg' + (isError ? ' ucp-orig-error' : '');
    p.textContent = text;
    body.appendChild(p);
  }

  // The panel's answer footer belongs to the latest Define/Verse/Explore answer;
  // word cards are not pinned (this stage), so an Original result hides it.
  function origHideFooter() {
    ucpLastPin = null;
    ucpPendingBroadcast = null;
    ucpEl.querySelector('.ucp-footer').style.display = 'none';
  }

  function ucpOriginal() {
    ucpClearNotice();
    origLoadFonts();
    if (ucpGrounded && ucpOrigRef) {
      var r = ucpOrigRef;
      var vEnd = Math.min(r.verseEnd, r.verseStart + ORIG_MAX_VERSES - 1);
      var url = '/api/original/' + encodeURIComponent(r.book) + '/' + encodeURIComponent(r.chapter) + '/' +
        r.verseStart + (vEnd > r.verseStart ? '-' + vEnd : '');
      ucpFetchOriginal(url, null, vEnd < r.verseEnd ? 'Showing the first ' + ORIG_MAX_VERSES + ' verses.' : '');
      return;
    }
    // Ctrl+Alt+T: a typed reference is the target, as for Verse Lookup.
    var typed = ucpGrounded ? '' : ucpEl.querySelector('.ucp-input').value.trim();
    if (typed) { ucpFetchOriginal('/api/original?ref=' + encodeURIComponent(typed.slice(0, 80)), null, ''); return; }
    ucpOriginalRefBox();
  }

  // No reference to go on — a small reference box inside the answer.
  function ucpOriginalRefBox() {
    origHideFooter();
    var msg  = ucpAppendMsg('assistant', '', 'Original');
    var body = msg.querySelector('.ucp-msg-body');
    var form = document.createElement('form');
    form.className = 'ucp-orig-refbox';
    var label = document.createElement('label');
    label.className = 'ucp-orig-msg';
    label.textContent = 'Type a reference, e.g. Romans 5:1';
    var input = document.createElement('input');
    input.type = 'text'; input.className = 'ucp-orig-refinput'; input.maxLength = 80;
    input.setAttribute('aria-label', 'Bible reference');
    input.placeholder = 'Romans 5:1';
    var btn = document.createElement('button');
    btn.type = 'submit'; btn.className = 'ucp-orig-refbtn'; btn.textContent = 'Show';
    label.appendChild(input);
    form.appendChild(label);
    form.appendChild(btn);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var ref = input.value.trim();
      if (!ref) { input.focus(); return; }
      ucpFetchOriginal('/api/original?ref=' + encodeURIComponent(ref.slice(0, 80)), msg, '');
    });
    body.appendChild(form);
    body.appendChild(origAttribution());
    setTimeout(function () { input.focus(); }, 30);
  }

  function ucpFetchOriginal(url, msg, extraNote) {
    origHideFooter();
    if (!msg) msg = ucpAppendMsg('assistant', '', 'Original');
    var body = msg.querySelector('.ucp-msg-body');
    body.textContent = '';
    var loading = document.createElement('span');
    loading.className = 'up-loading';
    loading.textContent = 'Looking up the original…';
    body.appendChild(loading);
    fetch(url, { headers: { 'Accept': 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        body.textContent = '';
        if (data && data.success) {
          renderOriginal(body, data, extraNote);
        } else {
          origMessage(body, (data && (data.note || data.error)) || 'Original-language data unavailable.', !(data && data.note));
          body.appendChild(origAttribution());
        }
        var t = ucpEl.querySelector('.ucp-thread'); t.scrollTop = t.scrollHeight;
      })
      .catch(function () {
        body.textContent = '';
        origMessage(body, 'Original-language data unavailable.', true);
        body.appendChild(origAttribution());
      });
  }

  // The word cards themselves are the shared component in orig-words.js (also
  // used by the Languages lesson pages); this tab adds the "possible match"
  // tint and routes "Explain this word" into this panel's Explore conversation.
  function renderOriginal(body, data, extraNote) {
    if (!window.IronInkOrigWords) {
      origMessage(body, 'Original-language data unavailable.', true);
      return;
    }
    // The tint compares glosses with the highlighted ENGLISH words — only when
    // the panel is grounded on a highlight.
    var hl = ucpGrounded ? origStems(ucpSelection) : {};
    var hasHl = Object.keys(hl).length > 0;
    var wrap = window.IronInkOrigWords.render(data, {
      extraNote: extraNote,
      tint: hasHl ? function (w) {
        return String(w.g || '').split(/[^A-Za-z']+/).some(function (gw) {
          var s = origStem(gw.replace(/'s$/i, ''));
          return s.length >= 3 && ORIG_STOP.indexOf(gw.toLowerCase()) === -1 && hl[s];
        });
      } : null,
      onExplain: function (pos, ref, w) { ucpExplainWord(pos, ref, w); },
    });
    body.appendChild(wrap);
    body.appendChild(origAttribution());
  }

  // Explain this word → an Explore question about it. The server rebuilds the
  // word's verified data from its position and adds the ORIGINAL LANGUAGE RULE.
  function ucpExplainWord(pos, ref, w) {
    ucpOrigWord = pos;
    ucpRunAsk('Explain ' + w.w + (w.t ? ' (' + w.t + ')' : '') + ' in ' + ref + '.');
  }

  // For pages outside the panel (the Languages lesson pages): open this panel
  // and ask about one word, with its verified data, exactly as the Original
  // tab's "Explain this word" does.
  window.IronInkPanel = window.IronInkPanel || {};
  window.IronInkPanel.explainWord = function (pos, ref, w) {
    openUnifiedUngrounded();
    ucpExplainWord(pos, ref, w);
  };

  // Add Note — leave a note without a lookup. The trigger decides anchoring for
  // the whole panel session: a GROUNDED panel always anchors to the original
  // selection, whether or not the input has text — typed text supplies the note
  // BODY, it never redirects the anchor. An UNGROUNDED panel always makes a free
  // note. Degrades: the button is hidden where no notepad study is bound, so
  // this rarely runs without a context.
  function ucpAddNote() {
    // Scripture reader → the chapter notes. Same two grounded paths as below:
    // empty input opens the composer (in the side panel) anchored to the
    // passage; typed text saves straight away as the note body.
    var sn = ucpScriptureNotes();
    if (sn) {
      var typedNote = ucpEl.querySelector('.ucp-input').value.trim();
      var anchor    = ucpScriptureAnchor;
      ucpClearNotice();
      if (!typedNote) {
        closeUnifiedPanel();   // the composer sits in the side panel, under this one
        sn.startNote(anchor);
        return;
      }
      sn.saveNote(anchor, { question: null, content: typedNote, source: 'personal' }, function (ok) {
        if (!ok) return;
        ucpEl.querySelector('.ucp-input').value = '';
        showToast('Saved to Chapter Notes');
      });
      return;
    }

    if (!window.__notepad) return;
    var typed = ucpEl.querySelector('.ucp-input').value.trim();

    if (ucpGrounded && ucpSelection) {
      ucpClearNotice();
      // Read the anchor now — ensureNotepadCtx may pop a confirm modal first.
      var quote = ucpSelection, occ = ucpOccurrence;

      // Grounded + empty input → open the composer pre-anchored to the selection;
      // the user writes the body there (it saves as an anchored 'personal' note).
      if (!typed) {
        ensureNotepadCtx(function (ctx) {
          // startAnchoredNote opens the notepad itself and pre-anchors the quote.
          window.__notepad.startAnchoredNote(ctx.id, ctx.title, quote, occ);
        });
        return;
      }

      // Grounded + typed text → save immediately, ANCHORED to the selection with
      // the typed text as the body (the James 1:5 case: highlight a verse, type a
      // prayer, the prayer anchors to the verse). Carrying quote + occurrence is
      // what fires the notepad's superscript-marker machinery; 'personal' is the
      // same source the composer branch above ultimately writes, so both grounded
      // paths produce an identically shaped note.
      ensureNotepadCtx(function (ctx) {
        window.__notepad.saveLookupNote(ctx.id, ctx.title,
          { quote: quote, question: null, content: typed, source: 'personal', occurrence: occ },
          function (ok) {
            if (!ok) return;
            ucpEl.querySelector('.ucp-input').value = '';
            showToast('Saved to Notepad');
            ucpOpenNotepad();   // reveal the entry that just landed
          });
      });
      return;
    }

    // Ungrounded + empty input → nothing to act on; explain what's needed.
    if (!typed) { ucpNotice('Type a note to add.'); return; }

    // Ungrounded + typed text → free note from the typed content.
    ucpClearNotice();
    var content = typed;
    var section = ucpFiledSection();
    ensureNotepadCtx(function (ctx) {
      window.__notepad.saveLookupNote(ctx.id, ctx.title,
        { quote: null, question: null, content: content, source: 'free', occurrence: null, section: section },
        function (ok) {
          if (!ok) return;
          ucpEl.querySelector('.ucp-input').value = '';
          showToast('Saved to Notepad');
          ucpOpenNotepad();   // reveal the entry that just landed
        });
    });
  }

  // Map under an answer that names ancient places / Roman roads (Define and
  // Explore). The answer text already carries the plain names — that is what
  // pins and history keep; the map is display only (public/js/geo-map.js).
  function ucpAttachMap(body, map, opts) {
    if (!map || !window.IronInkGeoMap) return;
    try { window.IronInkGeoMap.attach(body, map, opts); } catch (e) { /* the answer stands without it */ }
  }

  // What a pinned note keeps of an answer's map: references only (Pleiades ids,
  // canonical road names) — the server re-validates them and the note card
  // resolves them again when the reader opens its map. null when no map. A shaded
  // land keeps the id its pin had, where it has one.
  function ucpGeoRefs(map) {
    if (!map) return null;
    var places = (map.places || []).concat(map.regions || []).map(function (p) { return p && p.pleiadesId; }).filter(Boolean);
    var roads  = (map.roads  || []).map(function (r) { return r && (r.title || r.name); }).filter(Boolean);
    return (places.length || roads.length) ? { places: places, roads: roads } : null;
  }

  // Explore — an open AI question about the target text. Already conforms to the
  // trigger-decides rule and needs no precedence of its own: when grounded, typed
  // text is a FOLLOW-UP QUESTION about the selection (the ask endpoint carries
  // both — ucpRunAsk folds the selection into turn one and anchors the pin on
  // ucpGrounded), and an empty input explores the selection itself. Ungrounded,
  // it asks the typed text; nothing to act on → inline notice.
  function ucpExplore() {
    var input = ucpEl.querySelector('.ucp-input');
    var typed = input.value.trim();
    if (typed) {
      input.value = '';
      ucpRunAsk(typed);
    } else if (ucpGrounded && ucpSelection) {
      ucpClearNotice();
      ucpRunAsk('Please explore and explain this passage.');
    } else {
      ucpNotice('Type something to explore.');
    }
  }

  function ucpAsk() {
    var input = ucpEl.querySelector('.ucp-input');
    var q     = input.value.trim();
    if (!q) { input.focus(); return; }   // Ask with empty input just focuses (unchanged)
    input.value = '';
    ucpRunAsk(q);
  }

  // An answer that couldn't be finished (or any failure): no partial text,
  // nothing added to the conversation, nothing to pin or share, and the typed
  // question goes back in the box so trying again is one click. (Explore with no
  // typed text has nothing to put back.)
  function ucpAskFailed(body, msg, q) {
    body.innerHTML = ucpFailHtml(msg);
    ucpHistory.pop();   // drop the unanswered user turn
    ucpHideAnswerFooter();
    var input = ucpEl.querySelector('.ucp-input');
    if (input && !input.value.trim() && q && q !== 'Please explore and explain this passage.' && !ucpOrigWordAsk(q)) input.value = q;
  }
  // "Explain this word" builds its own question; it isn't something the member typed.
  function ucpOrigWordAsk(q) { return /^Explain .+ in .+\.$/.test(q) && !!ucpOrigWord; }

  // Shared ask runner used by both Ask and Explore. First turn folds context in:
  // grounded → selection preamble (mirrors the old #inlineChatModal); ungrounded →
  // topic-only preamble (mirrors #askAiPanel). Later turns are pure history mode.
  function ucpRunAsk(q) {
    q = (q || '').trim();
    if (!q) return;
    ucpClearNotice();
    var btn = ucpEl.querySelector('.ucp-ask-btn');
    btn.disabled = true;

    var content;
    if (ucpHistory.length === 0 && ucpGrounded && ucpSelection) {
      content = 'I am reading a study on "' + ucpTopic + '" and have selected this passage:\n\n"' +
        ucpSelection + '"\n\n' + q;
    } else if (ucpHistory.length === 0 && ucpTopic) {
      content = 'I am reading a study on "' + ucpTopic + '". ' + q;
    } else {
      content = q;
    }

    ucpAppendMsg('user', esc(q).replace(/\n/g, '<br>'));
    ucpHistory.push({ role: 'user', content: content });

    var pending = ucpAppendMsg('assistant', '<span class="up-loading">Thinking…</span>');
    var body    = pending.querySelector('.ucp-msg-body');

    fetch('/api/library/ask', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      // geo: a highlighted passage's Explore conversation gets map-aware answers
      // (places/roads it names are pinned under the answer). The ungrounded
      // Ctrl+Alt+T Ask panel does not.
      // original: after "Explain this word", the word's position — the server
      // rebuilds its verified data block from that (lib/original.js) for every
      // turn of this conversation. Omitted (undefined) otherwise.
      // selection, ref, scripture: what was highlighted, the verses it belongs to
      // when the page knows them, and whether it is on the Scripture page.
      body:    JSON.stringify({ history: ucpHistory, geo: ucpGrounded, original: ucpOrigWord || undefined,
        selection: ucpGrounded ? ucpSelection : undefined, ref: (ucpGrounded && ucpOrigRef) || undefined,
        scripture: ucpGrounded && _inScripture }),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.success) {
          body.innerHTML = renderMarkdown(data.answer);
          ucpAttachMap(body, data.map);
          ucpHistory.push({ role: 'assistant', content: data.answer });
          ucpShowAnswerFooter(
            { quote:      ucpGrounded ? ucpSelection : null,
              question:   q,
              content:    data.answer,
              source:     'explore',
              occurrence: ucpGrounded ? ucpOccurrence : null,
              geo:        ucpGeoRefs(data.map) },
            'Explore', data.answer, ucpGrounded ? ucpSelection : q);
        } else {
          ucpAskFailed(body, data.error, q);
        }
      })
      .catch(function () {
        // A dropped connection or a gateway timeout: the same plain message.
        ucpAskFailed(body, null, q);
      })
      .then(function () {
        btn.disabled = false;
        ucpEl.querySelector('.ucp-input').focus();
        var t = ucpEl.querySelector('.ucp-thread'); t.scrollTop = t.scrollHeight;
      });
  }

  // /library?open=<id> (a link from the Study Map, its Dashboard snapshot or the
  // Study page's notice) opens that study straight away. Only the member's
  // own studies are in allStudies; for any other id, such as one deleted since the
  // page with the link was opened, a message stays up until it is read. The parameter
  // is dropped from the address so Back to Library doesn't reopen it on refresh.
  function openFromAddress(loaded) {
    if (!document.getElementById('studyCardsGrid')) return;
    var openId = '';
    try { openId = new URLSearchParams(window.location.search).get('open') || ''; } catch (e) {}
    if (!openId) return;
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete('open');
      window.history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) {}
    if (!loaded) return;   // the page already says the studies could not be loaded
    if (allStudies.some(function (s) { return s.id === openId; })) openStudyById(openId);
    else showAlert('That study is no longer in your Library.');
  }

  loadStudies().then(openFromAddress);
})();
