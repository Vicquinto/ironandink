(function () {
  'use strict';

  // Floating Notepad — take notes while reading a study without ever altering the
  // study. Shell modeled on the mini-inbox (dm-widget.js): fixed-position, built
  // once, toggled by a keyboard shortcut (Ctrl+Alt+N), exposed on window. Adds
  // dragging, a minimize control, and position memory (localStorage). The editor
  // is a plain textarea; notes are written and stored as markdown (rendered with
  // the app-global `marked` on display), mirroring the Selah editor pattern.

  var POS_KEY = 'ironink_notepad_pos';

  var widgetEl     = null;
  var isOpen       = false;
  var isMinimized  = false;
  var curStudyId   = null;
  var curStudyName = '';
  var notesCache   = [];      // notes for the current study
  var pendingAnchor = null;   // { quote } while composing an anchored personal note
  var editingId    = null;    // note id currently being edited inline

  // ── Utilities ─────────────────────────────────────────────────────────────

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMd(text) {
    if (!text) return '';
    try {
      // Shared sanitizer: marked + allowlist (marked alone passes raw HTML through).
      if (window.IronInkSanitize) return window.IronInkSanitize.markdown(text);
    } catch (e) { /* fall through */ }
    return '<p>' + esc(text).replace(/\n/g, '<br>') + '</p>';
  }

  var SOURCE_LABEL = {
    define:   'Define',
    explore:  'Explore',
    verse:    'Verse',
    personal: 'Note',
    free:     'Note',
  };

  function toast(msg) {
    // Reuse the app's toast if present; otherwise no-op quietly.
    if (typeof window.showToast === 'function') { window.showToast(msg); }
  }

  // ── Position memory ─────────────────────────────────────────────────────────

  function loadPos() {
    try { return JSON.parse(localStorage.getItem(POS_KEY) || '{}') || {}; }
    catch { return {}; }
  }

  function savePos() {
    if (!widgetEl) return;
    var pos = {
      left:      widgetEl.style.left,
      top:       widgetEl.style.top,
      minimized: isMinimized,
    };
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  }

  // ── Draggable header (clamped to viewport; ignores clicks on buttons) ───────
  function makeDraggable(el, handle) {
    var off = null;
    handle.addEventListener('mousedown', function (e) {
      if (e.target.closest('button')) return;
      var r = el.getBoundingClientRect();
      // Switch to pure top/left anchoring before dragging so the panel isn't
      // fighting any right/bottom offset (keeps vertical drag free).
      el.style.right  = '';
      el.style.bottom = '';
      el.style.left   = r.left + 'px';
      el.style.top    = r.top  + 'px';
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
      savePos();
    });
  }

  // ── Widget DOM (created once, reused) ───────────────────────────────────────

  function createWidget() {
    var el = document.createElement('div');
    el.id = 'notepadWidget';
    el.className = 'notepad-widget';
    el.style.display = 'none';
    el.setAttribute('aria-label', 'Notepad');
    el.innerHTML = [
      '<div class="notepad-header">',
        '<span class="notepad-title">Notepad</span>',
        '<kbd class="notepad-hint">Ctrl+Alt+N</kbd>',
        '<button class="notepad-min" id="notepadMin" aria-label="Minimize" title="Minimize">&#8211;</button>',
        '<button class="notepad-close" id="notepadClose" aria-label="Close" title="Close">&times;</button>',
      '</div>',
      '<div class="notepad-study" id="notepadStudy"></div>',
      '<div class="notepad-body" id="notepadBody">',
        '<div class="notepad-notes-list" id="notepadNotesList"></div>',
      '</div>',
      '<div class="notepad-composer" id="notepadComposer">',
        '<div class="notepad-anchor-banner" id="notepadAnchorBanner" style="display:none;"></div>',
        '<label class="notepad-filed" id="notepadFiled" style="display:none;">Filed under: <select id="notepadFiledSelect"></select></label>',
        '<textarea class="notepad-input" id="notepadInput" rows="3" ',
          'placeholder="Write a note… (markdown: **bold**, *italic*, &gt; quote, # heading, - list)"></textarea>',
        '<div class="notepad-composer-actions">',
          '<button class="notepad-cancel-anchor" id="notepadCancelAnchor" style="display:none;">Cancel</button>',
          '<button class="notepad-add-btn" id="notepadAddBtn">Add Note</button>',
        '</div>',
      '</div>',
    ].join('');
    document.body.appendChild(el);

    // Restore saved position / minimized state. Always anchor by top/left (never
    // right/bottom) so the panel is freely draggable and not pinned to an edge.
    var pos = loadPos();
    el.style.right  = '';
    el.style.bottom = '';
    if (pos.left || pos.top) {
      if (pos.left) el.style.left = pos.left;
      if (pos.top)  el.style.top  = pos.top;
    } else {
      // Default resting place: bottom-right corner, expressed as top/left.
      var dw = 340, dh = 460;
      el.style.left = Math.max(8, window.innerWidth  - dw - 20) + 'px';
      el.style.top  = Math.max(8, window.innerHeight - dh - 20) + 'px';
    }

    document.getElementById('notepadClose').addEventListener('click', closeWidget);
    document.getElementById('notepadMin').addEventListener('click', toggleMinimize);
    document.getElementById('notepadAddBtn').addEventListener('click', addComposedNote);
    document.getElementById('notepadCancelAnchor').addEventListener('click', clearPendingAnchor);

    makeDraggable(el, el.querySelector('.notepad-header'));

    if (pos.minimized) { isMinimized = true; el.classList.add('notepad-minimized'); }

    return el;
  }

  // ── Open / close / minimize ─────────────────────────────────────────────────

  function toggleWidget() {
    if (isOpen) { closeWidget(); } else { openWidget(); }
  }

  function openWidget() {
    if (!widgetEl) widgetEl = createWidget();
    var wasOpen = isOpen;
    widgetEl.style.display = 'flex';
    isOpen = true;
    renderStudyLabel();
    refresh();
    if (!wasOpen) syncFiled(true);
  }

  // ── Filing a note with no quote under a section ─────────────────────────────
  // The bound study's sections, numbered as the Teacher and Study Notes number
  // them (teacher-entry.js), and the one the member is in now: the lesson's
  // current section on the Teacher page (window.__notepadStudy.currentSection),
  // else the nearest section heading at or above the top of the visible study.
  function boundBody() {
    var ctx = window.__notepadStudy;
    return (ctx && ctx.body && ctx.id === curStudyId && window.IronInkTeacher) ? ctx.body : null;
  }
  function headingText(h) {
    var c = h.cloneNode(true);
    c.querySelectorAll(NON_TEXT_SELECTOR).forEach(function (n) { n.remove(); });
    return c.textContent.replace(/\s+/g, ' ').trim();
  }
  function studySections() {
    var body = boundBody();
    if (!body) return [];
    return window.IronInkTeacher.teachableHeadings(body).map(function (h, i) { return { n: i + 1, title: headingText(h) }; });
  }
  function sectionNow() {
    var ctx = window.__notepadStudy, body = boundBody();
    if (!body) return null;
    if (typeof ctx.currentSection === 'function') {
      var cur = parseInt(ctx.currentSection(), 10);
      return cur >= 1 ? cur : null;
    }
    var top = Math.max(0, body.getBoundingClientRect().top) + 4, found = null;
    window.IronInkTeacher.sectionHeadings(body).forEach(function (h) {
      if (h.getClientRects().length && h.getBoundingClientRect().top <= top) found = h;
    });
    var i = found ? window.IronInkTeacher.teachableHeadings(body).indexOf(found) : -1;
    return i >= 0 ? i + 1 : null;
  }
  // Fills a <select> with the sections and "Whole study (general)", choosing
  // `chosen` (a section number or null). false when the study has no sections.
  function fillSectionSelect(select, chosen) {
    var list = studySections();
    select.textContent = '';
    if (!list.length) return false;
    list.concat([{ n: null, title: 'Whole study (general)' }]).forEach(function (s) {
      var o = document.createElement('option');
      o.value = s.n === null ? '' : String(s.n);
      o.textContent = s.title;
      select.appendChild(o);
    });
    select.value = chosen ? String(chosen) : '';
    return true;
  }
  function selectedSection(select) {
    var n = parseInt(select && select.value, 10);
    return n >= 1 ? n : null;
  }
  // The composer's line: shown for a note with no quote while a study is open.
  // fresh: choose the section the member is in now (else keep their choice).
  function syncFiled(fresh) {
    var row = document.getElementById('notepadFiled');
    var select = document.getElementById('notepadFiledSelect');
    if (!row || !select) return;
    var keep = fresh ? sectionNow() : selectedSection(select);
    var ok = !pendingAnchor && fillSectionSelect(select, keep);
    row.style.display = ok ? '' : 'none';
  }

  function closeWidget() {
    if (widgetEl) widgetEl.style.display = 'none';
    isOpen = false;
  }

  function toggleMinimize() {
    if (!widgetEl) return;
    isMinimized = !isMinimized;
    widgetEl.classList.toggle('notepad-minimized', isMinimized);
    var btn = document.getElementById('notepadMin');
    if (btn) btn.innerHTML = isMinimized ? '&#9633;' : '&#8211;';
    savePos();
  }

  // ── Study context ───────────────────────────────────────────────────────────

  function setStudy(studyId, studyName) {
    var changed = (studyId !== curStudyId);
    curStudyId   = studyId || null;
    curStudyName = studyName || '';
    if (changed) { notesCache = []; clearPendingAnchor(); syncFiled(true); }
    if (isOpen) { renderStudyLabel(); refresh(); }
  }

  function clearStudy() {
    curStudyId   = null;
    curStudyName = '';
    notesCache   = [];
    clearPendingAnchor();
    if (isOpen) { renderStudyLabel(); renderNotesList(); }
  }

  function renderStudyLabel() {
    var el = document.getElementById('notepadStudy');
    if (!el) return;
    el.textContent = curStudyId ? curStudyName : 'No study open';
    el.classList.toggle('notepad-study--empty', !curStudyId);
    var composer = document.getElementById('notepadComposer');
    if (composer) composer.style.display = curStudyId ? '' : 'none';
  }

  // ── Fetch + render notes ────────────────────────────────────────────────────

  function refresh() {
    if (!curStudyId) { notesCache = []; renderNotesList(); return; }
    var listEl = document.getElementById('notepadNotesList');
    if (listEl && !notesCache.length) {
      listEl.innerHTML = '<div class="notepad-empty">Loading…</div>';
    }
    fetch('/api/notepad/' + encodeURIComponent(curStudyId))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.success) { notesCache = data.notepad.notes || []; renderNotesList(); }
      })
      .catch(function () {
        if (listEl) listEl.innerHTML = '<div class="notepad-empty">Could not load notes.</div>';
      });
  }

  // One note card. Shared with the Scripture chapter notes (scripture-notes.js),
  // which pass opts: editing (show the inline editor), refLabel (a verse
  // reference shown in the head), quote (text to show in place of note.quote —
  // display only) and quoteMax (shorten the quote to a snippet).
  // Every stored value is escaped or goes through the sanitized markdown path.
  function noteHtml(note, opts) {
    opts = opts || {};
    var markerBadge = (note.marker != null)
      ? '<span class="notepad-note-marker">' + esc(String(note.marker)) + '</span>'
      : '';
    var sourceBadge = '<span class="notepad-note-source notepad-src-' + esc(note.source) + '">' +
      esc(SOURCE_LABEL[note.source] || 'Note') + '</span>';
    var refHtml = opts.refLabel
      ? '<span class="notepad-note-ref">' + esc(opts.refLabel) + '</span>'
      : '';
    var quoteText = String((opts.quote != null ? opts.quote : note.quote) || '');
    if (opts.quoteMax && quoteText.length > opts.quoteMax) {
      quoteText = quoteText.slice(0, opts.quoteMax).replace(/\s+\S*$/, '') + '…';
    }
    var quoteHtml = note.quote
      ? '<div class="notepad-note-quote">' + esc(quoteText) + '</div>'
      : '';
    var questionHtml = note.question
      ? '<div class="notepad-note-question">Asked: ' + esc(note.question) + '</div>'
      : '';
    var bodyHtml = opts.editing
      ? '<div class="notepad-note-edit">' +
          '<textarea class="notepad-edit-input" rows="4">' + esc(note.content || '') + '</textarea>' +
          '<div class="notepad-edit-actions">' +
            '<button class="notepad-edit-cancel" data-id="' + esc(note.id) + '">Cancel</button>' +
            '<button class="notepad-edit-save" data-id="' + esc(note.id) + '">Save</button>' +
          '</div>' +
        '</div>'
      : '<div class="notepad-note-content">' +
          (note.content ? renderMd(note.content) : '<em class="notepad-note-blank">No note text yet — click Edit to add.</em>') +
        '</div>';

    return '<div class="notepad-note" data-note-id="' + esc(note.id) + '"' +
             (note.marker != null ? ' data-marker="' + esc(String(note.marker)) + '"' : '') + '>' +
        '<div class="notepad-note-head">' +
          markerBadge + sourceBadge + refHtml +
          '<span class="notepad-note-spacer"></span>' +
          '<button class="notepad-note-edit-btn" data-id="' + esc(note.id) + '" title="Edit">&#9998;</button>' +
          '<button class="notepad-note-del-btn" data-id="' + esc(note.id) + '" title="Delete">&times;</button>' +
        '</div>' +
        quoteHtml + questionHtml + bodyHtml + noteMapHtml(note) +
      '</div>';
  }

  // ── Saved note maps ─────────────────────────────────────────────────────────
  // A note pinned from a tooltip answer that had a map keeps references to its
  // places and roads (note.geo: Pleiades ids, road names — never coordinates).
  // The card shows a quiet "Show map" link; opening it resolves the references
  // (/api/geo/resolve) and draws the map in the card with the tooltip map
  // component (public/js/geo-map.js). One note map is open at a time.
  var GEO_MAP_JS = '/js/geo-map.js?v=3';
  var openNoteMap = null;   // { link, host } of the open note map

  function noteGeo(note) {
    var g = note && note.geo;
    if (!g || typeof g !== 'object') return null;
    var places = Array.isArray(g.places) ? g.places.filter(function (id) { return /^\d{1,12}$/.test(String(id)); }) : [];
    var roads  = Array.isArray(g.roads)  ? g.roads.filter(function (r) { return typeof r === 'string' && r; }) : [];
    return (places.length || roads.length) ? { places: places, roads: roads } : null;
  }

  function noteMapHtml(note) {
    var g = noteGeo(note);
    if (!g) return '';
    return '<div class="notepad-note-geo">' +
        '<button type="button" class="notepad-note-map-link" aria-expanded="false"' +
          ' data-geo-places="' + esc(g.places.join(',')) + '"' +
          ' data-geo-roads="' + esc(g.roads.join(',')) + '">Show map</button>' +
        '<div class="notepad-note-map" style="display:none;"></div>' +
      '</div>';
  }

  var geoMapLoading = null;
  function loadGeoMap() {
    if (window.IronInkGeoMap) return Promise.resolve(window.IronInkGeoMap);
    if (geoMapLoading) return geoMapLoading;
    geoMapLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = GEO_MAP_JS;
      s.onload  = function () { window.IronInkGeoMap ? resolve(window.IronInkGeoMap) : reject(new Error('missing')); };
      s.onerror = function () { geoMapLoading = null; reject(new Error('load failed')); };
      document.head.appendChild(s);
    });
    return geoMapLoading;
  }

  function closeNoteMap(state) {
    if (!state) return;
    state.host.innerHTML = '';
    state.host.style.display = 'none';
    state.link.textContent = 'Show map';
    state.link.setAttribute('aria-expanded', 'false');
    if (openNoteMap === state) openNoteMap = null;
  }

  function openNoteMapFor(link) {
    var host = link.parentNode && link.parentNode.querySelector('.notepad-note-map');
    if (!host) return;
    // Only one note map at a time (a card re-render may already have removed it).
    if (openNoteMap) closeNoteMap(openNoteMap);
    // Clicks inside a note's map belong to the map — they stop at its container
    // (after Leaflet has handled them) and never reach the card, which on the
    // Scripture page scrolls to its verse and flashes the marker on click.
    if (!host.__geoClickGuard) {
      host.__geoClickGuard = true;
      host.addEventListener('click', function (e) { e.stopPropagation(); });
    }
    var state = { link: link, host: host };
    openNoteMap = state;
    link.textContent = 'Hide map';
    link.setAttribute('aria-expanded', 'true');
    host.style.display = '';
    host.innerHTML = '';
    var loading = document.createElement('div');
    loading.className = 'notepad-note-map-msg';
    loading.textContent = 'Loading map…';
    host.appendChild(loading);

    function unavailable() {
      if (openNoteMap !== state) return;
      host.innerHTML = '';
      var msg = document.createElement('div');
      msg.className = 'notepad-note-map-msg';
      msg.textContent = 'Map unavailable';
      host.appendChild(msg);
    }

    var qs = 'places=' + encodeURIComponent(link.getAttribute('data-geo-places') || '') +
             '&roads=' + encodeURIComponent(link.getAttribute('data-geo-roads') || '');
    Promise.all([
      fetch('/api/geo/resolve?' + qs).then(function (r) { return r.json(); }),
      loadGeoMap(),
    ]).then(function (res) {
      var data = res[0], G = res[1];
      if (openNoteMap !== state) return;               // closed while loading
      if (!data || !data.success || !data.map) { unavailable(); return; }
      host.innerHTML = '';
      G.attach(host, data.map, { bare: true, linkNames: false });
      if (!host.querySelector('.geo-map-wrap')) unavailable();
    }).catch(unavailable);
  }

  document.addEventListener('click', function (e) {
    var link = e.target.closest && e.target.closest('.notepad-note-map-link');
    if (!link) return;
    e.preventDefault();
    if (openNoteMap && openNoteMap.link === link) closeNoteMap(openNoteMap);
    else openNoteMapFor(link);
  });


  function renderNotesList() {
    var listEl = document.getElementById('notepadNotesList');
    if (!listEl) return;

    if (!curStudyId) {
      listEl.innerHTML = '<div class="notepad-empty">Open a study in the Library to take notes.</div>';
      return;
    }
    if (!notesCache.length) {
      listEl.innerHTML = '<div class="notepad-empty">No notes yet. Highlight text in the study, or write one below.</div>';
      return;
    }

    listEl.innerHTML = notesCache.map(function (n) {
      return noteHtml(n, { editing: editingId === n.id });
    }).join('');

    listEl.querySelectorAll('.notepad-note-del-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { deleteNote(btn.dataset.id); });
    });
    listEl.querySelectorAll('.notepad-note-edit-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { editingId = btn.dataset.id; renderNotesList(); focusEdit(); });
    });
    listEl.querySelectorAll('.notepad-edit-cancel').forEach(function (btn) {
      btn.addEventListener('click', function () { editingId = null; renderNotesList(); });
    });
    listEl.querySelectorAll('.notepad-edit-save').forEach(function (btn) {
      btn.addEventListener('click', function () { saveEdit(btn.dataset.id); });
    });
  }

  function focusEdit() {
    var ta = document.querySelector('.notepad-edit-input');
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }

  // ── Composer (free note or pending anchored personal note) ──────────────────

  function setPendingAnchor(quote, occurrence) {
    pendingAnchor = { quote: quote, occurrence: (typeof occurrence === 'number' ? occurrence : null) };
    var banner = document.getElementById('notepadAnchorBanner');
    var cancel = document.getElementById('notepadCancelAnchor');
    if (banner) {
      banner.style.display = '';
      banner.innerHTML = '<span class="notepad-anchor-label">Anchored to:</span> ' +
        '<span class="notepad-anchor-quote">“' + esc(quote) + '”</span>';
    }
    if (cancel) cancel.style.display = '';
    var addBtn = document.getElementById('notepadAddBtn');
    if (addBtn) addBtn.textContent = 'Save Anchored Note';
    syncFiled(false);
  }

  function clearPendingAnchor() {
    pendingAnchor = null;
    var banner = document.getElementById('notepadAnchorBanner');
    var cancel = document.getElementById('notepadCancelAnchor');
    if (banner) { banner.style.display = 'none'; banner.innerHTML = ''; }
    if (cancel) cancel.style.display = 'none';
    var addBtn = document.getElementById('notepadAddBtn');
    if (addBtn) addBtn.textContent = 'Add Note';
    syncFiled(false);
  }

  function addComposedNote() {
    if (!curStudyId) return;
    var input = document.getElementById('notepadInput');
    if (!input) return;
    var text = input.value.trim();
    // Free note requires text; anchored personal note may start empty (rare) but we
    // require at least the quote — which pendingAnchor guarantees.
    if (!text && !pendingAnchor) { input.focus(); return; }

    var payload = pendingAnchor
      ? { quote: pendingAnchor.quote, question: null, content: text, source: 'personal', occurrence: pendingAnchor.occurrence }
      : { quote: null,                question: null, content: text, source: 'free',     occurrence: null,
          section: selectedSection(document.getElementById('notepadFiledSelect')) };

    var addBtn = document.getElementById('notepadAddBtn');
    if (addBtn) addBtn.disabled = true;

    postNote(payload, function (ok) {
      if (addBtn) addBtn.disabled = false;
      if (!ok) return;
      input.value = '';
      clearPendingAnchor();
      refreshAndMarkers();
    });
  }

  function postNote(payload, cb) {
    fetch('/api/notepad/' + encodeURIComponent(curStudyId) + '/note', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.success && data.note) {
          notesCache.push(data.note);
          notesCache = sortNotes(notesCache);
        }
        if (cb) cb(!!data.success, data.note);
      })
      .catch(function () { if (cb) cb(false); });
  }

  function sortNotes(notes) {
    return notes.slice().sort(function (a, b) {
      var am = (typeof a.marker === 'number') ? a.marker : Infinity;
      var bm = (typeof b.marker === 'number') ? b.marker : Infinity;
      if (am !== bm) return am - bm;
      return new Date(a.ts) - new Date(b.ts);
    });
  }

  function saveEdit(noteId) {
    var ta = document.querySelector('.notepad-note[data-note-id="' + cssEsc(noteId) + '"] .notepad-edit-input');
    if (!ta) return;
    var content = ta.value;
    fetch('/api/notepad/' + encodeURIComponent(curStudyId) + '/note/' + encodeURIComponent(noteId), {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ content: content }),
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.success) {
          var n = notesCache.find(function (x) { return x.id === noteId; });
          if (n) { n.content = content; notesChanged(curStudyId, notesCache); }
          editingId = null;
          renderNotesList();
        }
      })
      .catch(function () {});
  }

  function deleteNote(noteId) {
    // Use the app's styled confirmation modal (modal.js), not the native dialog.
    var doDelete = function () {
      fetch('/api/notepad/' + encodeURIComponent(curStudyId) + '/note/' + encodeURIComponent(noteId), {
        method: 'DELETE',
      })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data.success) {
            notesCache = notesCache.filter(function (x) { return x.id !== noteId; });
            if (editingId === noteId) editingId = null;
            refreshAndMarkers();
          }
        })
        .catch(function () {});
    };
    if (typeof window.showConfirm === 'function') {
      window.showConfirm('Delete this note? This cannot be undone.', 'Delete', doDelete);
    } else {
      doDelete();
    }
  }

  function cssEsc(s) {
    return String(s).replace(/["\\]/g, '\\$&');
  }

  // Re-render the notes list and, if a study reader is on the page, refresh its
  // markers so numbering stays in sync after add/delete.
  function refreshAndMarkers() {
    renderNotesList();
    if (typeof window.__notepadRerenderMarkers === 'function') {
      window.__notepadRerenderMarkers();
    }
  }

  // ── Public entry points used by the tooltip (library.js) ────────────────────

  // (c) Anchored personal note: capture quote, open notepad, let the user write.
  function startAnchoredNote(studyId, studyName, quote, occurrence) {
    setStudy(studyId, studyName);
    if (isMinimized) toggleMinimize();
    openWidget();
    setPendingAnchor(quote, occurrence);
    var input = document.getElementById('notepadInput');
    if (input) { input.value = ''; setTimeout(function () { input.focus(); }, 40); }
  }

  // (b) Anchored lookup: save the highlighted quote + question + AI result. The
  // note is editable afterward so the user can trim long results.
  function saveLookupNote(studyId, studyName, data, doneCb) {
    setStudy(studyId, studyName);
    postNote({
      quote:      data.quote,
      question:   data.question || null,
      content:    data.content || '',
      source:     data.source || 'personal',
      occurrence: (typeof data.occurrence === 'number' ? data.occurrence : null),
      // A pinned answer's map, as references (lib/geo.js sanitizeGeoRefs).
      geo:        data.geo || null,
      // A note with no quote is filed under a section: the caller's choice, else
      // the one the member is in now.
      section:    data.quote ? null : (data.section !== undefined ? data.section : sectionNow()),
    }, function (ok, note) {
      if (ok) {
        renderNotesList();
        if (typeof window.__notepadRerenderMarkers === 'function') window.__notepadRerenderMarkers();
      }
      if (doneCb) doneCb(ok, note);
    });
  }

  var notesAsked = 0, notesTold = 0;
  // My highlights (my-highlights.js) lists the notes, and listens for this. notes:
  // null when they could not be read.
  function notesChanged(studyId, notes) {
    document.dispatchEvent(new CustomEvent('ironink:notes', { detail: { studyId: studyId, notes: notes } }));
  }

  // ── Display-only markers in the study reader ────────────────────────────────
  // Injects superscript markers into an already-rendered container by matching
  // each anchored note's quote text. Never touches stored study content. If a
  // quote can't be found, no marker is rendered (the note still lists normally).
  function injectMarkers(container, studyId) {
    if (!container || !studyId) return;
    var asked = ++notesAsked;
    function tell(notes) {   // answers can arrive out of order: only a newer one is told
      if (asked < notesTold) return;
      notesTold = asked;
      notesChanged(studyId, notes);
    }
    // Always clear any prior markers first so re-injection can't duplicate.
    removeMarkers(container);
    fetch('/api/notepad/' + encodeURIComponent(studyId))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.success) { tell(null); return; }
        if (studyId === curStudyId) notesCache = data.notepad.notes || [];
        var anchored = (data.notepad.notes || []).filter(function (n) {
          return n.marker != null && n.quote;
        }).sort(function (a, b) { return a.marker - b.marker; });
        // repair: notes saved since the Listen release may carry a position
        // that is too high (see REPAIR_SINCE). placeMarker falls back to the
        // quote itself for those and reports the position it found.
        anchored.forEach(function (note) {
          placeMarker(container, note, null, {
            repair: function (found) { repairOccurrence(studyId, note, found); },
          });
        });
        tell(data.notepad.notes || []);
      })
      .catch(function () { tell(null); });
  }

  // Quietly store the corrected position of a note that the redraw had to
  // find by its quote. Once per note per page load; a refusal changes nothing
  // (the marker is drawn either way and the note is never hidden).
  var repairSent = {};
  function repairOccurrence(studyId, note, found) {
    if (!note || !note.id || repairSent[note.id]) return;
    repairSent[note.id] = true;
    var from = (typeof note.occurrence === 'number') ? note.occurrence : null;
    fetch('/api/notepad/' + encodeURIComponent(studyId) + '/note/' + encodeURIComponent(note.id) + '/occurrence', {
      method:  'PUT',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ from: from, occurrence: found }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success) return;
        note.occurrence = found;
        notesCache.forEach(function (n) { if (n.id === note.id) n.occurrence = found; });
      })
      .catch(function () {});
  }

  // className: the marker class to clear — 'notepad-marker' (default) for study
  // markers, 'scripture-note-marker' for the Scripture chapter notes.
  function removeMarkers(container, className) {
    container.querySelectorAll('.' + (className || 'notepad-marker')).forEach(function (m) { m.remove(); });
  }

  // Everything that is never part of the anchored text, in ONE place. Both the
  // save-time count (occurrenceOf) and the redraw (placeMarker) read the text
  // through buildCleanText, which skips these; the highlight's quote is taken
  // with the same rule (cleanRangeText). Covers:
  //   - note markers (study + Scripture) and verse numbers (study quotations +
  //     the Scripture reader) — display-only
  //   - .teacher-entry — ALL UI injected into a study body: the Teacher
  //     buttons (top, beside each heading, end), Mark complete, the Listen
  //     button and player bar (study-listen.js), the bookmark ribbon and the
  //     "Pick up where you left off" bar (study-bookmark.js)
  //   - [data-anchor-skip] — a generic opt-out for any future injected UI
  // New UI placed inside a study must carry .teacher-entry (or
  // data-anchor-skip) and is then left out of anchoring automatically.
  var NON_TEXT_SELECTOR = '.notepad-marker, .scripture-note-marker, .guide-vnum, .verse-num, ' +
                          '.teacher-entry, [data-anchor-skip]';

  // Notes saved from this moment (commit b5b191d, Listen) until the fix below
  // was deployed may carry a position that is too high: the save-time count
  // used to include the Listen / bookmark / Teacher UI text the redraw skips.
  // Only these notes get the quote fallback + repair in placeMarker; older
  // notes are matched exactly as before.
  var REPAIR_SINCE = Date.parse('2026-11-15T00:32:49Z');
  function inRepairWindow(note) {
    var t = note && note.ts ? Date.parse(note.ts) : NaN;
    return !isNaN(t) && t >= REPAIR_SINCE;
  }

  // The text of a Range (the live highlight) as anchoring sees it: with every
  // NON_TEXT_SELECTOR element left out. Null when the range holds none of them,
  // so the caller keeps its usual selection text unchanged.
  function cleanRangeText(range) {
    if (!range) return null;
    var frag = range.cloneContents();
    if (!frag.querySelector || !frag.querySelector(NON_TEXT_SELECTOR)) return null;
    frag.querySelectorAll(NON_TEXT_SELECTOR).forEach(function (m) { m.remove(); });
    return frag.textContent || '';
  }

  // Flatten `container` into marker-free text plus a map from each global char
  // offset back to the DOM text node that supplies it. Save-time occurrence
  // counting (library.js `computeSelectionOccurrence`) and this render-time
  // placement MUST see the SAME text, or indices drift and markers land on the
  // wrong occurrence. Both therefore operate on this one clean representation:
  // injected markers excluded, element boundaries collapsed (so a multi-word
  // phrase that spans <strong>/<em>/block edges is still counted as one match).
  function buildCleanText(container) {
    var walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    var text = '', map = [], node;
    while ((node = walker.nextNode())) {
      var parent = node.parentNode;
      // Injected UI, note markers and verse numbers (NON_TEXT_SELECTOR) are
      // not study text: leaving them out keeps every note's quote + occurrence
      // matching the same text it was saved against.
      if (parent && parent.closest && parent.closest(NON_TEXT_SELECTOR)) continue;
      var v = node.nodeValue || '';
      if (!v) continue;
      map.push({ start: text.length, node: node, len: v.length });
      text += v;
    }
    return { text: text, map: map };
  }

  // Map a global char offset in the clean text back to { node, offset }. Returns
  // the text node holding the character that ends at `off`, so splitting there
  // lands immediately after it. Null if it can't be resolved (→ no marker).
  function locateOffset(map, off) {
    for (var k = 0; k < map.length; k++) {
      var m = map[k];
      if (off > m.start && off <= m.start + m.len) return { node: m.node, offset: off - m.start };
    }
    if (map.length && off === 0) return { node: map[0].node, offset: 0 };
    return null;
  }

  // Save-time counterpart to placeMarker: the 0-based index of the occurrence of
  // `quote` the user highlighted, where the highlight point is the live selection's
  // (node, offset). Counts over the SAME buildCleanText(container).text that
  // placeMarker searches, against the SAME container markers render into — so
  // save-time and render-time cannot diverge (the whole cause of the wrong-
  // occurrence bug). `container` MUST be the element passed to injectMarkers for
  // this study (libGuideBody in the Library reader, guideBody on the Study page).
  // opts.foldNames: count as placeMarker does with the same option.
  function occurrenceOf(container, quote, node, offset, opts) {
    quote = String(quote || '');
    if (!container || !quote || !node) return 0;
    try {
      var built = buildCleanText(container);   // identical to placeMarker's search text
      var text  = built.text;
      // Where the selection point falls in THAT text, read off the same map
      // (not re-measured another way), so injected UI or anything else
      // buildCleanText skips can never shift the count again.
      var pointOffset = cleanOffsetOf(container, built.map, node, offset);
      if (opts && opts.foldNames) {
        var same = comparable(text, quote);
        text = same.text; quote = same.quote;
      }
      // Count only whole occurrences that END at/before the highlight point; the
      // highlighted occurrence itself starts AT the point and must not be counted.
      var count = 0, i = 0;
      while ((i = text.indexOf(quote, i)) !== -1 && i + quote.length <= pointOffset) {
        count++; i += quote.length;
      }
      return count;
    } catch (e) { return 0; }
  }

  // The clean-text offset of a DOM point (node, offset) inside `container`.
  //   - A text node buildCleanText kept: its start in the map + the offset.
  //   - Otherwise (an element boundary, or a point inside skipped UI / a verse
  //     number / a marker): the start of the first kept text node at or after
  //     the point; the end of the text when there is none.
  function cleanOffsetOf(container, map, node, offset) {
    for (var k = 0; k < map.length; k++) {
      if (map[k].node === node) return map[k].start + Math.max(0, Math.min(offset, map[k].len));
    }
    var pt = document.createRange();
    pt.setStart(node, offset);
    pt.collapse(true);
    for (var j = 0; j < map.length; j++) {
      // comparePoint: -1 = before the point, 0 = at it, 1 = after it
      if (pt.comparePoint(map[j].node, 0) >= 0) return map[j].start;
    }
    return map.length ? map[map.length - 1].start + map[map.length - 1].len : 0;
  }

  // Scripture chapter notes in the Old Testament (opts.foldNames). The NASB text
  // there once had "Lord" and "God" where it now has "LORD" and "GOD", so both the
  // page and the quote are read the old way. A note then finds the same words and
  // counts the same occurrences whichever text it was saved on, or is shown on. A
  // quote not found like that (part of a name, "LO") is looked for with capitals
  // ignored. Every length stays the same, so offsets still fit the page.
  function foldNames(s) { return s.replace(/\bLORD\b/g, 'Lord').replace(/\bGOD\b/g, 'God'); }
  function foldCase(s) { return s.replace(/[A-Z]/g, function (c) { return c.toLowerCase(); }); }
  function comparable(text, quote) {
    var t = foldNames(text), q = foldNames(quote);
    if (t.indexOf(q) !== -1 || t.replace(/\s+/g, '').indexOf(q.replace(/\s+/g, '')) !== -1) return { text: t, quote: q };
    return { text: foldCase(text), quote: foldCase(quote) };
  }

  // Whitespace-insensitive fallback: the end offset in `text` of the target-th
  // occurrence of `quote` when all whitespace is ignored on both sides, or -1.
  // Lets a note saved against differently spaced text (the NASB small-caps fix:
  // "B ehold , the" → "Behold, the") still find its passage.
  function looseOccurrenceEnd(text, quote, target) {
    var q = quote.replace(/\s+/g, '');
    if (!q) return -1;
    var stripped = '', pos = [];
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (!/\s/.test(ch)) { stripped += ch; pos.push(i); }
    }
    var from = 0, idx, seen = 0;
    while ((idx = stripped.indexOf(q, from)) !== -1) {
      if (seen === target) return pos[idx + q.length - 1] + 1;
      seen++;
      from = idx + q.length;
    }
    return -1;
  }

  // Where a note's words are in the clean text: { start, end, repairedTo, map }, or
  // null when they can't be found. For placeMarker, which has the opts.
  function findNote(container, note, opts) {
    var quote = String(note.quote || '').trim();
    if (!quote) return null;

    // Place the marker on the SAME occurrence the user highlighted. `occurrence`
    // is a 0-based index of the match within the study body (stable because the
    // body is never edited). Legacy notes without it fall back to the first match.
    var target = (typeof note.occurrence === 'number' && note.occurrence >= 0) ? note.occurrence : 0;

    var built = buildCleanText(container);
    var text  = built.text;
    if (opts && opts.foldNames) {
      var same = comparable(text, quote);
      text = same.text; quote = same.quote;
    } else if (opts && opts.anyCase && text.replace(/\s+/g, '').indexOf(quote.replace(/\s+/g, '')) === -1) {
      text = foldCase(text); quote = foldCase(quote);
    }

    // Find the target-th occurrence of the (possibly multi-word) phrase.
    var from = 0, idx, seen = 0, hit = -1;
    while ((idx = text.indexOf(quote, from)) !== -1) {
      if (seen === target) { hit = idx; break; }
      seen++;
      from = idx + quote.length;
    }
    var end = (hit === -1) ? -1 : hit + quote.length;
    if (end === -1 && opts && opts.looseSpace) end = looseOccurrenceEnd(text, quote, target);

    // Repair (study notes saved since the Listen release only — REPAIR_SINCE):
    // the saved position may be too high, so when it matches nothing, find the
    // quote itself and use the occurrence nearest the saved position (exact
    // text first, then ignoring whitespace for a quote that carries a line
    // break). The corrected position is reported once the marker is drawn.
    // Older notes never get here and match exactly as before.
    var repairedTo = null;
    if (end === -1 && opts && typeof opts.repair === 'function' && inRepairWindow(note)) {
      var near = nearestOccurrence(text, quote, target);
      if (near) {
        end = near.end;
        if (near.index !== target) repairedTo = near.index;
      }
    }
    // Occurrence genuinely not found → render NO marker rather than a wrong one.
    if (end === -1) return null;

    // Where the words begin: the same count of characters back from the end, or of
    // letters when the match ignored whitespace.
    var start = end - quote.length;
    if (text.slice(Math.max(0, start), end) !== quote) {
      var left = quote.replace(/\s+/g, '').length;
      for (start = end; start > 0 && left > 0; start--) if (!/\s/.test(text.charAt(start - 1))) left--;
    }
    return { start: start, end: end, repairedTo: repairedTo, map: built.map };
  }

  // The same, for a study note, as injectMarkers looks for it; changes nothing.
  function locateNote(container, note) { return findNote(container, note, { repair: function () {} }); }

  // className: 'notepad-marker' (default, study notes — opens the notepad on
  // click) or 'scripture-note-marker' (Scripture chapter notes). opts.looseSpace:
  // if the exact quote isn't found, retry ignoring whitespace (Scripture chapter
  // notes only; study notes keep exact matching). opts.anyCase: if that finds
  // nothing either, retry ignoring capitals. opts.foldNames: see above. Returns the
  // marker element, or null when the quote could not be matched.
  function placeMarker(container, note, className, opts) {
    var found = findNote(container, note, opts);
    if (!found) return null;

    // Anchor at the end of the matched phrase. The phrase may span several text
    // nodes; locateOffset resolves the node holding its final character.
    var pos = locateOffset(found.map, found.end);
    if (!pos || !pos.node.parentNode) return null; // unmappable → no marker, never a wrong one

    var parent = pos.node.parentNode;
    var after  = (pos.offset >= (pos.node.nodeValue || '').length)
      ? pos.node.nextSibling            // phrase ends exactly at this node's edge
      : pos.node.splitText(pos.offset); // split so the marker sits right after it

    var sup = document.createElement('sup');
    sup.className = className || 'notepad-marker';
    sup.setAttribute('data-note-id', note.id);
    sup.setAttribute('data-marker', String(note.marker));
    sup.setAttribute('role', 'button');
    sup.setAttribute('tabindex', '0');
    sup.title = 'Note ' + note.marker;
    sup.textContent = note.marker;
    parent.insertBefore(sup, after); // `after` null → appended at end of parent
    if (found.repairedTo !== null) opts.repair(found.repairedTo);
    return sup;
  }

  // Every occurrence of `quote` in `text`, as end offsets: exact matches, or
  // with `loose` all whitespace ignored on both sides (same rule as
  // looseOccurrenceEnd).
  function occurrenceEnds(text, quote, loose) {
    var ends = [], from = 0, idx;
    if (!loose) {
      while ((idx = text.indexOf(quote, from)) !== -1) {
        ends.push(idx + quote.length);
        from = idx + quote.length;
      }
      return ends;
    }
    var q = quote.replace(/\s+/g, '');
    if (!q) return ends;
    var stripped = '', pos = [];
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (!/\s/.test(ch)) { stripped += ch; pos.push(i); }
    }
    while ((idx = stripped.indexOf(q, from)) !== -1) {
      ends.push(pos[idx + q.length - 1] + 1);
      from = idx + q.length;
    }
    return ends;
  }

  // The occurrence of `quote` nearest the saved index `target` (ties → the
  // earlier one): { index, end }, or null when the quote isn't in the text.
  // Whitespace-insensitive matches are used only when there is no exact one.
  function nearestOccurrence(text, quote, target) {
    var ends = occurrenceEnds(text, quote, false);
    if (!ends.length) ends = occurrenceEnds(text, quote, true);
    if (!ends.length) return null;
    var best = 0;
    for (var k = 1; k < ends.length; k++) {
      if (Math.abs(k - target) < Math.abs(best - target)) best = k;
    }
    return { index: best, end: ends[best] };
  }

  // Marker click → open notepad and reveal the note.
  document.addEventListener('click', function (e) {
    var marker = e.target.closest ? e.target.closest('.notepad-marker') : null;
    if (!marker) return;
    e.preventDefault();
    var noteId = marker.getAttribute('data-note-id');
    openWidget();
    if (isMinimized) toggleMinimize();
    revealNote(noteId);
  });

  function revealNote(noteId) {
    // Ensure the list reflects the latest notes, then scroll + flash.
    function doReveal() {
      var el = document.querySelector('.notepad-note[data-note-id="' + cssEsc(noteId) + '"]');
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('notepad-note--flash');
      setTimeout(function () { el.classList.remove('notepad-note--flash'); }, 1600);
    }
    var exists = notesCache.some(function (n) { return n.id === noteId; });
    if (exists) { renderNotesList(); setTimeout(doReveal, 30); }
    else {
      // notesCache may be stale (e.g. panel first opened) — fetch then reveal
      fetch('/api/notepad/' + encodeURIComponent(curStudyId))
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data.success) { notesCache = data.notepad.notes || []; renderNotesList(); setTimeout(doReveal, 30); }
        })
        .catch(function () {});
    }
  }

  // ── Keyboard shortcut: Ctrl+Alt+N (mirrors dm-badge.js's Ctrl+Alt+M) ────────

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.altKey && e.code === 'KeyN') {
      var tag = document.activeElement ? document.activeElement.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      toggleWidget();
    }
  });

  // ── Public API ──────────────────────────────────────────────────────────────
  window.__notepad = {
    toggle:            toggleWidget,
    open:              openWidget,
    close:             closeWidget,
    isOpen:            function () { return isOpen; },
    setStudy:          setStudy,
    clearStudy:        clearStudy,
    refresh:           refresh,
    startAnchoredNote: startAnchoredNote,
    saveLookupNote:    saveLookupNote,
    injectMarkers:     injectMarkers,
    // Shared with the study marks (study-marks.js): one rule for what is text.
    buildCleanText:    buildCleanText,
    occurrenceOf:      occurrenceOf,
    // The highlight's text as anchoring sees it (injected UI, markers and
    // verse numbers left out), or null when none are in the range.
    cleanRangeText:    cleanRangeText,
    revealNote:        revealNote,
    // Shared with the Scripture chapter notes (scripture-notes.js).
    noteHtml:          noteHtml,
    // The "Show map" link for a note with saved map references ('' when none);
    // also used by the Library All Notes overview. Opening is handled here.
    noteMapHtml:       noteMapHtml,
    placeMarker:       placeMarker,
    locateNote:        locateNote,
    fillSectionSelect: fillSectionSelect,
    selectedSection:   selectedSection,
    sectionNow:        sectionNow,
    removeMarkers:     removeMarkers,
  };
})();
