(function (global) {
  'use strict';

  // Study marks — a member's own highlights, bold and underline in a study they
  // own (Library reader, Study page, Teacher page). Saved by routes/study-marks.js.
  //
  // A mark is a position: which block of the study, and the characters in it. Its
  // text is read through notepad.js buildCleanText, the same rule notes anchor
  // with, so verse numbers, note markers and every button added to a study are
  // left out both when a mark is saved and when it is drawn.
  //
  // Drawing wraps the study's own text in <span class="study-mark …">. It adds no
  // text and replaces no block, so notes, Listen and Mark my place read exactly
  // what they did before. (Spans, never <em>/<i>: a click on those is a lookup.)
  //
  // Each mark carries a fingerprint of its block's text. If the text ever
  // differs, the mark is not drawn and not moved: a line above the study says so.
  //
  // Choosing a mark: on a computer, a row in the highlight panel (library.js). On
  // a phone, a bar at the bottom of the screen while words are selected, clear of
  // the phone's own Copy menu.

  var COLORS = ['yellow', 'green', 'blue', 'pink', 'orange'];
  var LABELS = { yellow: 'Yellow', green: 'Green', blue: 'Blue', pink: 'Pink', orange: 'Orange',
                 bold: 'Bold', underline: 'Underline' };
  var BLOCK_SEL  = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, .branch-suggestion, .branch-explored';
  var SKIP_SEL   = '.teacher-entry, [data-anchor-skip]';
  // A Further Studies suggestion: a button in the Library, a plain line on the
  // Teacher page. It keeps its place in the count but can't be marked.
  var PROMPT_RE  = /^\s*Study prompt:\s*"([^"]+)"\s*$/;

  var UNAVAILABLE = 'Marks are not available right now.';
  var NOT_SAVED   = 'Your mark was not saved. Please try again.';

  var current = null;   // { container, id, marks, available, notice, asked, shown }

  // ── The study's text ─────────────────────────────────────────────────────
  function cleanText(el) { return global.__notepad.buildCleanText(el); }

  // Every block in order: { el, text, map }. text is '' for one that can't be marked.
  function blocksOf(container) {
    var out = [];
    container.querySelectorAll(BLOCK_SEL).forEach(function (el) {
      if (el.closest(SKIP_SEL)) return;
      var outer = el.parentElement && el.parentElement.closest(BLOCK_SEL);
      if (outer && container.contains(outer)) return;
      var built = /^(H[1-6]|P|LI|BLOCKQUOTE)$/.test(el.tagName) ? cleanText(el) : null;
      if (!built || PROMPT_RE.test(built.text)) out.push({ el: el, text: '', map: [] });
      else out.push({ el: el, text: built.text, map: built.map });
    });
    return out;
  }

  // A 53-bit fingerprint (cyrb53) as 14 hex digits. It only answers "is this
  // still the same text?"; the words can't be read back from it.
  function fingerprint(text) {
    var h1 = 0xdeadbeef ^ text.length, h2 = 0x41c6ce57 ^ text.length;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return ('00000000000000' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)).slice(-14);
  }

  // ── Drawing ──────────────────────────────────────────────────────────────
  function clearDrawn(container) {
    container.querySelectorAll('span.study-mark').forEach(function (s) {
      var parent = s.parentNode;
      while (s.firstChild) parent.insertBefore(s.firstChild, s);
      s.remove();
      parent.normalize();
    });
    container.querySelectorAll('.guide-vnum').forEach(function (v) {
      COLORS.forEach(function (c) { v.classList.remove('sm-' + c); });
    });
  }

  function drawBlock(block, marks) {
    // The color runs on behind a verse number that sits inside a highlight.
    block.el.querySelectorAll('.guide-vnum').forEach(function (v) {
      var next = block.map.find(function (m) {
        return v.compareDocumentPosition(m.node) & Node.DOCUMENT_POSITION_FOLLOWING;
      });
      if (!next) return;
      marks.forEach(function (m) {
        if (COLORS.indexOf(m.type) !== -1 && m.start < next.start && m.end > next.start) v.classList.add('sm-' + m.type);
      });
    });

    // Cut the text where any mark starts or ends; each piece takes the classes of
    // every mark over it. Last piece first, so earlier positions stay true.
    var cuts = [];
    marks.forEach(function (m) { cuts.push(m.start, m.end); });
    cuts = cuts.filter(function (c, i) { return cuts.indexOf(c) === i; }).sort(function (a, b) { return a - b; });
    var pieces = [];
    for (var i = 0; i + 1 < cuts.length; i++) {
      var over = marks.filter(function (m) { return m.start <= cuts[i] && m.end >= cuts[i + 1]; });
      if (over.length) {
        pieces.push({ start: cuts[i], end: cuts[i + 1],
          cls: 'study-mark ' + over.map(function (m) { return 'sm-' + m.type; }).join(' ') });
      }
    }
    block.map.slice().reverse().forEach(function (t) {
      pieces.slice().reverse().forEach(function (p) {
        var a = Math.max(p.start, t.start) - t.start;
        var b = Math.min(p.end, t.start + t.len) - t.start;
        if (a >= b) return;
        if (b < t.node.nodeValue.length) t.node.splitText(b);
        var piece = a > 0 ? t.node.splitText(a) : t.node;
        var span = document.createElement('span');
        span.className = p.cls;
        piece.parentNode.insertBefore(span, piece);
        span.appendChild(piece);
      });
    });
  }

  // Which marks still fit the study's text, and which don't: { blocks, placed, lost }.
  function place(state) {
    var out = { blocks: [], placed: [], lost: [] }, prints = {};
    if (!state.marks.length) return out;
    out.blocks = blocksOf(state.container);
    state.marks.forEach(function (m) {
      var b = out.blocks[m.block];
      if (b && !(m.block in prints)) prints[m.block] = b.text ? fingerprint(b.text) : null;
      (!b || prints[m.block] !== m.print || m.end > b.text.length ? out.lost : out.placed).push(m);
    });
    return out;
  }

  // My highlights (my-highlights.js) lists the marks, and listens for this.
  function changed() { document.dispatchEvent(new CustomEvent('ironink:marks')); }

  function draw(state) {
    clearDrawn(state.container);
    var now = place(state), lost = now.lost, blocks = now.blocks, byBlock = {};
    if (now.placed.length) {
      now.placed.forEach(function (m) { (byBlock[m.block] = byBlock[m.block] || []).push(m); });
      Object.keys(byBlock).forEach(function (k) { drawBlock(blocks[k], byBlock[k]); });
    }
    if (lost.length) {
      var one = lost.length === 1;
      notice(state, (one ? '1 mark can’t be shown' : lost.length + ' marks can’t be shown') +
        ' because the text of this study has changed.', one ? 'Remove it' : 'Remove them', function () {
          save(state, { action: 'discard', ranges: lost.map(function (m) { return { block: m.block, print: m.print }; }) });
        });
    } else notice(state, null);
  }

  // One quiet line above the study: outside its text, so it is never read aloud,
  // noted, marked or printed with it.
  function notice(state, text, label, onClick) {
    if (state.notice) state.notice.remove();
    state.notice = null;
    if (!text) return;
    var p = document.createElement('p');
    p.className = 'study-marks-notice';
    p.setAttribute('role', 'status');
    p.appendChild(document.createTextNode(text));
    if (label) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.addEventListener('click', onClick);
      p.appendChild(document.createTextNode(' '));
      p.appendChild(btn);
    }
    state.container.parentNode.insertBefore(p, state.container);
    state.notice = p;
  }

  function toast(text) {
    var t = document.createElement('div');
    t.className = 'toast-msg toast-error study-marks-toast';
    t.setAttribute('role', 'alert');
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add('visible'); }, 20);
    setTimeout(function () { t.remove(); }, 6000);
  }

  // ── Loading and saving ───────────────────────────────────────────────────
  // Answers can arrive out of order; only one newer than what is shown is drawn.
  function show(state, asked, marks) {
    if (state !== current || asked < state.shown) return;
    state.shown = asked;
    state.available = true;
    state.marks = marks;
    draw(state);
    changed();
  }

  function url(state) { return '/api/study-marks/' + encodeURIComponent(state.id); }

  function load(state) {
    if (!state.id) return;
    var asked = ++state.asked;
    fetch(url(state))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success || !Array.isArray(d.marks)) throw new Error('marks');
        show(state, asked, d.marks);
      })
      .catch(function () {
        if (state !== current || asked < state.shown) return;
        state.available = false;
        notice(state, UNAVAILABLE);
        changed();
      });
  }

  // The mark is drawn from the server's answer, never before it, so what the
  // member sees is always what is saved. One save at a time, in order.
  var queue = Promise.resolve();
  function save(state, change) {
    queue = queue.then(function () {
      var asked = ++state.asked, body = JSON.stringify(change);
      return fetch(url(state), {
        method:    'POST',
        headers:   { 'Content-Type': 'application/json' },
        body:      body,
        keepalive: body.length < 50000,   // finish even if the member leaves the page
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.success && Array.isArray(d.marks)) { show(state, asked, d.marks); return; }
          toast(d && d.unavailable ? UNAVAILABLE + ' Your mark was not saved.'
              : d && d.full ? d.error : NOT_SAVED);
        })
        .catch(function () { toast(NOT_SAVED); });
    });
  }

  // ── The selected words ───────────────────────────────────────────────────
  // A Range as { state, ranges }, or null when none of the open study is in it.
  // Read while the selection is live; it stays good after the selection is gone.
  function capture(range) {
    var state = current;
    if (!state || !range || range.collapsed || !range.intersectsNode(state.container)) return null;
    if (inHighlights(range.startContainer) || inHighlights(range.endContainer)) return null;
    if (!global.__notepad || !global.__notepad.buildCleanText) return null;
    if (state.available === false) { load(state); return null; }   // perhaps it is back
    var ranges = [];
    blocksOf(state.container).forEach(function (b, i) {
      if (!b.text || !range.intersectsNode(b.el)) return;
      var start = -1, end = -1;
      b.map.forEach(function (t) {
        if (!range.intersectsNode(t.node)) return;
        var from = t.node === range.startContainer ? range.startOffset : 0;
        var to   = t.node === range.endContainer   ? range.endOffset   : t.len;
        if (from >= to) return;
        if (start === -1) start = t.start + from;
        end = t.start + to;
      });
      while (start !== -1 && start < end && /\s/.test(b.text.charAt(start)))   start++;
      while (end > start && /\s/.test(b.text.charAt(end - 1))) end--;
      if (start !== -1 && start < end) {
        ranges.push({ block: i, start: start, end: end, print: fingerprint(b.text), text: b.text });
      }
    });
    return ranges.length ? { state: state, ranges: ranges } : null;
  }

  // Words in the My highlights panel are a copy of the study's, not the study.
  function inHighlights(node) {
    var at = node && (node.nodeType === 3 ? node.parentNode : node);
    return !!(at && at.closest && at.closest('.my-highlights'));
  }

  // Every selected word already has this mark.
  function isOn(sel, type) {
    return sel.ranges.every(function (r) {
      var at = r.start;
      sel.state.marks.filter(function (m) { return m.type === type && m.block === r.block && m.print === r.print; })
        .sort(function (a, b) { return a.start - b.start; })
        .forEach(function (m) { if (m.start <= at && m.end > at) at = m.end; });
      return at >= r.end;
    });
  }

  function apply(sel, type) {
    var state = sel.state;
    var action = type === 'erase' ? 'erase' : isOn(sel, type) ? 'remove' : 'add';
    var ranges = sel.ranges.map(function (r) {
      var start = r.start, end = r.end;
      if (action !== 'add') {   // leave no marked space behind beside the words
        while (start > 0 && /\s/.test(r.text.charAt(start - 1))) start--;
        while (end < r.text.length && /\s/.test(r.text.charAt(end))) end++;
      }
      return { block: r.block, start: start, end: end, print: r.print };
    });
    var change = { action: action, ranges: ranges };
    if (action !== 'erase') change.type = type;
    if (state.id) { save(state, change); return; }

    // A fresh study that isn't in the Library yet: save it first, as notes do.
    var draft = global.__ironStudyDraft;
    if (action !== 'add' || !draft || !draft.hasUnsaved()) return;
    global.showConfirm('Marks are saved with your study. Save this study to your Library to start marking it?', 'Save & Mark', function () {
      draft.save(function (err, saved) {
        if (err || !saved || !saved.id) { toast('Could not save the study. Please try again.'); return; }
        if (state !== current) return;
        if (!state.id) state.id = saved.id;
        save(state, change);
      });
    });
  }

  // ── The buttons: five colors, B, U, Erase ────────────────────────────────
  function fillControls(box, sel, onPick) {
    box.textContent = '';
    COLORS.concat(['bold', 'underline', 'erase']).forEach(function (type) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sm-btn sm-btn-' + type;
      btn.setAttribute('data-mark', type);
      if (type === 'erase') { btn.textContent = 'Erase'; btn.title = 'Take the marks off these words'; }
      else {
        btn.title = LABELS[type];
        btn.setAttribute('aria-label', LABELS[type]);
        btn.setAttribute('aria-pressed', isOn(sel, type) ? 'true' : 'false');
        if (type === 'bold')      btn.textContent = 'B';
        if (type === 'underline') btn.textContent = 'U';
      }
      btn.addEventListener('click', function () { onPick(); apply(sel, type); });
      box.appendChild(btn);
    });
  }

  // ── The phone bar ────────────────────────────────────────────────────────
  var bar = null, pressing = null, lastPointer = '';

  function usingTouch() {
    if (lastPointer) return lastPointer !== 'mouse';
    return !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
  }
  function release() { clearTimeout(pressing); pressing = null; }
  function hideBar() { if (bar) bar.remove(); bar = null; }
  function panelOpen() {
    var p = document.getElementById('unifiedConvoPanel');
    return !!(p && p.style.display !== 'none') || !!document.querySelector('.ironink-modal-overlay');
  }
  function onSelection() {
    if (pressing) return;
    var s = global.getSelection && global.getSelection();
    var live = current && usingTouch() && !panelOpen() && s && s.rangeCount && !s.isCollapsed;
    var sel = live ? capture(s.getRangeAt(0)) : null;
    hideBar();
    if (!sel) return;
    bar = document.createElement('div');
    bar.className = 'study-marks-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Mark the selected words');
    // Pressing a button must not lose the bar when the phone drops the selection:
    // hold it a moment, then look at the selection again.
    var hold = function () { clearTimeout(pressing); pressing = setTimeout(function () { release(); onSelection(); }, 800); };
    bar.addEventListener('pointerdown', hold);
    bar.addEventListener('touchstart', hold, { passive: true });
    bar.addEventListener('mousedown', function (e) { e.preventDefault(); });
    fillControls(bar, sel, function () {
      release();
      hideBar();
      var now = global.getSelection();
      if (now) now.removeAllRanges();
    });
    document.body.appendChild(bar);
  }

  var timer = null;
  document.addEventListener('pointerdown', function (e) { lastPointer = e.pointerType || ''; }, true);
  document.addEventListener('selectionchange', function () {
    if (!current) return;
    clearTimeout(timer);
    timer = setTimeout(onSelection, 250);
  });

  // ── Which study is open ──────────────────────────────────────────────────
  function detach() {
    if (!current) return;
    notice(current, null);
    release();
    hideBar();
    current = null;
  }

  // Call after the study is on the page and its buttons are in place. Only for
  // the member's own study; studyId is null for one not saved yet.
  function attach(container, studyId) {
    detach();
    if (!container) return;
    current = { container: container, id: studyId || null, marks: [], available: null, notice: null, asked: 0, shown: 0 };
    load(current);
  }

  // A fresh study was just saved: same page, same text, now with an id.
  function setId(container, studyId) {
    if (current && current.container === container && !current.id) current.id = studyId;
    else if (!current || current.container !== container || current.id !== studyId) attach(container, studyId);
  }

  // For My highlights, which shows the marks of the study open here and no other.
  function opened(container, studyId) {
    return current && current.container === container && current.id === studyId ? current : null;
  }

  global.IronInkStudyMarks = {
    blocks: blocksOf,
    // { placed, lost }, or null when that study isn't the one open.
    placed: function (container, studyId) { var s = opened(container, studyId); return s && place(s); },
    // true, false, or null while they are still loading.
    available: function (container, studyId) { var s = opened(container, studyId); return s ? s.available : null; },
    inHighlights: inHighlights,
    attach: attach,
    detach: detach,
    setId: setId,
    capture: capture,
    fillControls: fillControls,
    owns: function (node) { return !!(current && node && current.container.contains(node)); },
  };
}(window));
