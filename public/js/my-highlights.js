(function (global) {
  'use strict';

  // "My highlights" above an open study (the Library reader, library.js): the
  // member's own highlights, underlines, bold and notes in it, gathered under the
  // study's section headings. The page has #libMyHighlights and this script only
  // for members who may use it: routes/library.js mayUseMyHighlights().
  //
  //   attach(body, studyId)  puts the closed line in, for the open study
  //   detach()               takes it out
  //
  // It finds nothing itself: study-marks.js says where each mark is, notepad.js
  // where each note is, by the rules they draw them with. The list is built from
  // the study on the page each time it is opened, and again when either of them
  // says something changed ('ironink:marks', 'ironink:notes'). Nothing is saved
  // and nothing is asked of the server here.
  //
  // It sits OUTSIDE the study's own text (`body`), so marks, notes, bookmarks,
  // Listen and the Teacher's sections never count it, and printing leaves it out.
  // Built with createElement and textContent; a note's text goes through the shared
  // sanitizer, as in the Notepad.

  var EMPTY    = 'Highlight, underline or bold as you read, and your marks will gather here.';
  var LOADING  = 'Gathering your highlights...';
  var NO_MARKS = 'Your highlights are not available right now.';
  var NO_NOTES = 'Your notes are not available right now.';
  var MARK_NAMES = { yellow: 'Yellow highlight', green: 'Green highlight', blue: 'Blue highlight',
                     pink: 'Pink highlight', orange: 'Orange highlight', bold: 'Bold', underline: 'Underline' };
  // Notes saved from the highlight panel's tools, by note.source. Ask saves as 'explore'.
  var SAVED_KINDS = { explore: 'Saved answer', define: 'Definition', verse: 'Verse' };

  // What is attached now: { host, body, id, notes, opened, list, status, box }. opened:
  // the saved answers open now, by note id; forgotten when the study is opened again.
  var open = null;

  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text) e.textContent = text;
    return e;
  }

  // ── Sentences ────────────────────────────────────────────────────────────
  // [{ start, end }] in `text`, spaces between them left out. When it isn't clear
  // that a sentence has ended, it hasn't: a passage may run long, never short.
  // A full stop after one of these does not end a sentence…
  var ABBR = words('dr mr mrs ms messrs st prof rev fr sr jr cf eg ie viz vs v vv ch chs chap p pp ca c al esp approx ' +
    'gen exod lev num deut josh judg kgs kin chr chron neh esth ps pss psa prov eccl eccles isa jer lam ezek hos ' +
    'obad mic nah hab zeph hag zech mal matt mt mk lk jn rom cor gal eph phil col thess thes tim tit philem phlm ' +
    'heb jas rev sam dan gk hebr');
  // …nor after one of these before a number ("Is. 53", but "that is. Then").
  var ABBR_NUM = words('is am no nos job joel song ex mark acts pet ruth lit art sec fig par bk ed vol q qq dt pr ver vers verse');
  function words(list) { var o = {}; list.split(' ').forEach(function (w) { o[w] = true; }); return o; }

  // A reference in brackets after a full stop belongs to what it follows.
  var REF_AFTER = /^\s*[(\[][^()\[\]]*\d\s*:\s*\d[^()\[\]]*[)\]][.,;]?(?=\s|$)/;

  function sentences(text) {
    var out = [], from = 0, m;
    var re = /([.!?]+)["'”’»)\]*]*(?=\s|$)/g;
    function push(to) {
      var s = from, e = to;
      while (s < e && /\s/.test(text.charAt(s))) s++;
      while (e > s && /\s/.test(text.charAt(e - 1))) e--;
      if (s < e) out.push({ start: s, end: e });
      from = to;
    }
    while ((m = re.exec(text))) {
      var to = re.lastIndex;
      var ref = text.slice(to).match(REF_AFTER);
      if (ref) { to += ref[0].length; }
      var next = text.slice(to).replace(/^\s+/, '');
      if (!next) break;
      if (!ref && !ends(text, from, m, next)) continue;
      if (ref && !/^["'“‘«(\[]*[A-Z0-9]/.test(next)) continue;
      push(to);
      re.lastIndex = to;
    }
    push(text.length);
    return out;
  }
  function ends(text, from, m, next) {
    if (/^[—–-]/.test(next)) return false;                      // …” — Romans 3:24
    var first = next.replace(/^["'“‘«(\[]+/, '').charAt(0);
    if (/[a-z]/.test(first)) return false;                      // “Why?” he asked
    if (m[1].length > 1 && /^\.+$/.test(m[1])) return false;    // …and then...
    if (/^\d+\s*:\s*\d/.test(next)) return false;               // any "Abc. 3:23"
    if (m[1] !== '.') return true;
    var token = (text.slice(from, m.index).match(/[A-Za-z0-9.:]+$/) || [''])[0];
    if (/^\d+$/.test(token)) return !!text.slice(from, m.index - token.length).trim();   // "1. God is…"
    if (/^[A-Za-z]$/.test(token)) return false;                 // J. Packer, v. 4
    var w = token.toLowerCase();
    if (/^(b\.c|a\.d|b\.c\.e|c\.e|u\.s)$/.test(w)) return !/\d/.test(first);
    if (/^([a-z]\.)+[a-z]$/.test(w)) return false;              // e.g. i.e. J.I.
    if (ABBR[w]) return false;
    return !(ABBR_NUM[w] && /\d/.test(first));
  }

  // ── What is marked, and where ────────────────────────────────────────────
  // { items, lost }. An item is one passage: { lines, notes, section }, a line being
  // whole sentences of one block: { block, start, end, touches }.
  function gather(me) {
    var marksApi = global.IronInkStudyMarks, pad = global.__notepad;
    var placed = marksApi.placed(me.body, me.id) || { placed: [], lost: [] };
    var notes  = (me.notes || []).filter(function (n) { return n.marker != null && n.quote; });
    var lost   = placed.lost.map(function (m) { return { mark: m }; });

    // The blocks marks are counted in. A few can't be marked, but can hold a note.
    var whole = pad.buildCleanText(me.body), at = new Map();
    whole.map.forEach(function (t) { at.set(t.node, t.start); });
    var blocks = marksApi.blocks(me.body).map(function (b) {
      if (!b.text) { var c = pad.buildCleanText(b.el); b = { el: b.el, text: c.text, map: c.map }; }
      return { el: b.el, text: b.text, map: b.map, at: b.map.length ? at.get(b.map[0].node) : -1, touches: [], joined: false };
    });

    placed.placed.forEach(function (m) {
      blocks[m.block].touches.push({ start: m.start, end: m.end, mark: m });
    });
    // A note's words can run through several blocks: a piece in each, kept together.
    notes.forEach(function (n) {
      var spot = pad.locateNote(me.body, n), last = null;
      if (spot) blocks.forEach(function (b) {
        if (b.at < 0) return;
        var s = Math.max(spot.start - b.at, 0), e = Math.min(spot.end - b.at, b.text.length);
        if (s >= e || !b.text.slice(s, e).trim()) return;
        if (last) b.joined = true;
        last = { start: s, end: e, note: n, noteEnds: false };
        b.touches.push(last);
      });
      if (last) last.noteEnds = true;
      else lost.push({ note: n });
    });

    // The headings: "# " (a part of the study) and its sections, as the Teacher has them.
    var heads = global.IronInkTeacher ? global.IronInkTeacher.sectionHeadings(me.body) : [];
    var parts = blocks.filter(function (b) { return b.el.tagName === 'H2' && heads.indexOf(b.el) === -1; });
    var part = null, section = null, prev = null, item = null, items = [];

    blocks.forEach(function (b) {
      if (!b.text) return;
      if (parts.indexOf(b) !== -1) { part = parts.length > 1 ? b : null; section = null; }
      else if (heads.indexOf(b.el) !== -1) section = b;
      var isHead = /^H[1-6]$/.test(b.el.tagName);
      var units = isHead ? [{ start: 0, end: b.text.length }] : sentences(b.text);
      var lines = [];
      units.forEach(function (u) {
        var t = b.touches.filter(function (x) { return x.start < u.end && x.end > u.start; });
        if (!t.length) return;
        var line = lines[lines.length - 1];
        // One mark or note across two sentences keeps them together.
        if (line && line.touches.some(function (x) { return t.indexOf(x) !== -1; })) {
          line.end = u.end;
          t.forEach(function (x) { if (line.touches.indexOf(x) === -1) line.touches.push(x); });
        } else lines.push({ block: b, start: u.start, end: u.end, touches: t });
      });
      lines.forEach(function (line, i) {
        var goesOn = i === 0 && item && prev &&
          (b.joined && line.touches.some(function (x) { return x.note && prev.touches.some(function (y) { return y.note === x.note; }); }) ||
           item.section === section && item.part === part && runsOn(prev, line));
        if (goesOn) item.lines.push(line);
        else items.push(item = { lines: [line], notes: [], section: section, part: part });
        line.touches.forEach(function (x) { if (x.noteEnds) item.notes.push(x.note); });
        prev = line;
      });
      if (!lines.length) prev = null;
    });
    return { items: items, lost: lost };
  }
  // The same mark to the end of one block and from the start of the next: one
  // selection, which is saved as a piece in each.
  function runsOn(a, b) {
    return a.touches.some(function (x) {
      return x.mark && !a.block.text.slice(x.end).trim() && b.touches.some(function (y) {
        return y.mark && y.mark.type === x.mark.type && !b.block.text.slice(0, y.start).trim();
      });
    });
  }

  // ── Drawing it ───────────────────────────────────────────────────────────
  // The words of a line, each piece with the classes the study draws its marks with.
  function drawLine(line) {
    var b = line.block;
    var kind = b.el.tagName === 'BLOCKQUOTE' ? ' mh-line--quote' : /^H/.test(b.el.tagName) ? ' mh-line--heading' : '';
    var out = el('span', 'mh-line' + kind), cuts = [];
    line.touches.forEach(function (t) { cuts.push(t.start, t.end); });
    b.map.forEach(function (t) {
      var from = Math.max(line.start, t.start), to = Math.min(line.end, t.start + t.len);
      if (from >= to) return;
      var italic = !!(t.node.parentNode.closest && t.node.parentNode.closest('em, i'));
      var edges = cuts.filter(function (c) { return c > from && c < to; }).concat([from, to])
        .sort(function (x, y) { return x - y; });
      for (var i = 0; i + 1 < edges.length; i++) {
        if (edges[i] === edges[i + 1]) continue;
        var types = line.touches.filter(function (x) { return x.mark && x.start <= edges[i] && x.end >= edges[i + 1]; })
          .map(function (x) { return 'sm-' + x.mark.type; });
        var cls = (types.length ? 'study-mark ' + types.join(' ') : '') + (italic ? ' mh-italic' : '');
        out.appendChild(el('span', cls.trim(), b.text.slice(edges[i], edges[i + 1])));
        line.touches.forEach(function (x) {
          if (x.noteEnds && x.end === edges[i + 1]) out.appendChild(noteNumber(x.note));
        });
      }
    });
    return out;
  }
  // The number the note has in the study.
  function noteNumber(note) {
    return el('sup', 'mh-num', String(note.marker));
  }

  // The references of the Bible quotations an item's marks are in, unless its words
  // already give them (library.js reads the reference, as the Original tab does).
  function references(item) {
    var out = [], text = item.lines.map(function (l) { return l.block.text.slice(l.start, l.end); }).join(' ');
    if (!global.IronInkQuotationRef) return out;
    item.lines.forEach(function (line) {
      line.touches.forEach(function (t) {
        var range = rangeOf(line.block, Math.max(t.start, line.start), Math.min(t.end, line.end));
        var ref = range && global.IronInkQuotationRef(range);
        if (ref && text.indexOf(ref.split(':')[0] + ':') === -1 && out.indexOf(ref) === -1) out.push(ref);
      });
    });
    return out;
  }
  function rangeOf(block, start, end) {
    var a = null, z = null;
    block.map.forEach(function (t) {
      if (!a && start < t.start + t.len) a = { node: t.node, offset: Math.max(0, start - t.start) };
      if (!z && end <= t.start + t.len)  z = { node: t.node, offset: Math.max(0, end - t.start) };
    });
    if (!a || !z) return null;
    var r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(z.node, z.offset);
    return r;
  }

  // What a note holds: its question, if it has one, and its text.
  function noteBody(box, note) {
    if (note.question) box.appendChild(el('p', 'mh-note-question', 'Asked: ' + note.question));
    var content = el('div', 'mh-note-text');
    if (!note.content) content.appendChild(el('em', '', 'No note text yet.'));
    else if (global.IronInkSanitize) content.innerHTML = global.IronInkSanitize.markdown(note.content);
    else content.textContent = note.content;
    box.appendChild(content);
  }

  // A note the member typed is shown in full. One saved from a tool of the highlight
  // panel is one line that opens in place. note.source, set when it was saved, says
  // which: 'personal' and 'free' are typed. (A saved answer edited later in the
  // Notepad is one text; whose words are whose can't be told, so it stays a line.)
  function drawNote(me, note, lost) {
    var box = el('div', 'mh-note');
    var kind = SAVED_KINDS[note.source];
    if (!kind) box.appendChild(el('p', 'mh-note-label', 'Your note ' + note.marker));
    if (lost) box.appendChild(el('p', 'mh-note-quote', '“' + String(note.quote).trim() + '”'));
    if (!kind) { noteBody(box, note); return box; }

    box.className += ' mh-note--saved';
    var line = el('button', 'mh-saved');
    line.type = 'button';
    line.setAttribute('data-note-id', note.id);
    var chevron = el('span', 'mh-chevron', '\u25B8');
    chevron.setAttribute('aria-hidden', 'true');
    line.appendChild(chevron);
    line.appendChild(el('span', 'mh-saved-num', String(note.marker)));
    // Cut short, when it is, by the stylesheet only: a screen reader has all of it.
    var about = String(note.source === 'explore' && note.question || note.quote).replace(/\s+/g, ' ').trim();
    line.appendChild(el('span', 'mh-saved-text', kind + ': ' + about));
    var body = el('div', 'mh-saved-body');
    body.id = 'mhSaved-' + note.id;
    line.setAttribute('aria-controls', body.id);
    noteBody(body, note);
    function show() {
      body.hidden = !me.opened[note.id];
      line.setAttribute('aria-expanded', body.hidden ? 'false' : 'true');
    }
    line.addEventListener('click', function () { me.opened[note.id] = !me.opened[note.id]; show(); });
    show();
    box.appendChild(line);
    box.appendChild(body);
    return box;
  }

  function drawItem(me, item) {
    var li = el('li', 'mh-item');
    var go = el('button', 'mh-passage');
    go.type = 'button';
    go.title = 'Go to this place in the study';
    item.lines.forEach(function (l) { go.appendChild(drawLine(l)); });
    references(item).forEach(function (ref) { go.appendChild(el('span', 'mh-ref', ref)); });
    li.appendChild(go);
    item.notes.forEach(function (n) { li.appendChild(drawNote(me, n)); });
    li.addEventListener('click', function (e) {
      // A saved answer is opened, closed and read in place.
      if (e.target.closest && e.target.closest('a, .mh-note--saved')) return;
      var sel = global.getSelection && global.getSelection();
      if (sel && !sel.isCollapsed && li.contains(sel.anchorNode)) return;   // choosing words, not clicking
      goTo(me, item);
    });
    return li;
  }

  function build(me) {
    if (me !== open || me.box.hidden) return;
    var marks = global.IronInkStudyMarks && global.IronInkStudyMarks.available(me.body, me.id);
    // Drawing the list again must not lose a keyboard reader's place on a saved answer.
    var at = me.list.contains(document.activeElement) && document.activeElement.getAttribute('data-note-id');
    me.list.textContent = '';
    if (marks === null || me.notes === undefined) { me.status.textContent = LOADING; return; }
    var got = gather(me), ul = null, last = null;
    got.items.forEach(function (item) {
      if (item.part && (!last || last.part !== item.part)) me.list.appendChild(el('h4', 'mh-part', item.part.text.trim()));
      if (!last || last.part !== item.part || last.section !== item.section) {
        if (item.section) me.list.appendChild(el('h5', 'mh-section', item.section.text.trim()));
        ul = el('ul', 'mh-items');
        me.list.appendChild(ul);
      }
      ul.appendChild(drawItem(me, item));
      last = item;
    });
    if (got.lost.length) {
      me.list.appendChild(el('h4', 'mh-part', 'Couldn’t find in the study'));
      ul = el('ul', 'mh-items');
      got.lost.forEach(function (x) {
        var li = el('li', 'mh-item mh-item--lost');
        if (x.note) li.appendChild(drawNote(me, x.note, true));
        else li.appendChild(el('p', 'mh-lost', (MARK_NAMES[x.mark.type] || 'Mark') + ' (its words were not saved with it)'));
        ul.appendChild(li);
      });
      me.list.appendChild(ul);
    }
    me.status.textContent = [marks ? '' : NO_MARKS, me.notes ? '' : NO_NOTES].filter(Boolean).join(' ') ||
      (got.items.length || got.lost.length ? '' : EMPTY);
    if (at) Array.prototype.some.call(me.list.querySelectorAll('.mh-saved'), function (b) {
      if (b.getAttribute('data-note-id') !== at) return false;
      b.focus({ preventScroll: true });
      return true;
    });
  }

  // ── Going to the place ───────────────────────────────────────────────────
  function goTo(me, item) {
    var line = item.lines[0], start = line.touches.reduce(function (n, t) { return Math.min(n, t.start); }, Infinity);
    // The study may have been drawn again since: read this block as it is now.
    var place = line.block.el, now = global.__notepad.buildCleanText(place);
    if (!me.body.contains(place)) return;
    if (global.IronInkOpposingViews) global.IronInkOpposingViews.reveal(place);   // a hidden Part 2
    // Reading goes on from here, by keyboard or screen reader too.
    var had = place.hasAttribute('tabindex');
    if (!had) place.setAttribute('tabindex', '-1');
    place.classList.add('mh-here');
    setTimeout(function () { place.classList.remove('mh-here'); }, 2400);
    if (!had) place.addEventListener('blur', function done() {
      place.removeEventListener('blur', done);
      place.removeAttribute('tabindex');
    });
    place.focus({ preventScroll: true });
    var range = rangeOf({ map: now.map }, Math.max(start, line.start), line.end) || place;
    var still = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    global.scrollTo({
      top: Math.max(0, range.getBoundingClientRect().top + global.pageYOffset - global.innerHeight / 3),
      behavior: still ? 'auto' : 'smooth',
    });
  }

  // ── The line itself ──────────────────────────────────────────────────────
  function detach() {
    if (open) open.host.textContent = '';
    open = null;
  }

  // Call before the study's marks and notes are asked for, so their answers are heard.
  function attach(body, studyId) {
    detach();
    var host = document.getElementById('libMyHighlights');
    if (!host || !body || !studyId) return;

    var panel  = el('div', 'my-highlights');
    var toggle = el('button', 'mh-toggle');
    toggle.type = 'button';
    var chevron = el('span', 'mh-chevron', '\u25B8');
    chevron.setAttribute('aria-hidden', 'true');
    toggle.appendChild(chevron);
    toggle.appendChild(el('span', '', 'My highlights'));
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'myHighlightsBox');
    var box = el('div', 'mh-box');
    box.id = 'myHighlightsBox';
    box.hidden = true;
    var status = el('p', 'mh-status');     // said aloud as it changes
    status.setAttribute('role', 'status');
    var list = el('div', 'mh-list');
    box.appendChild(status);
    box.appendChild(list);
    panel.appendChild(toggle);
    panel.appendChild(box);
    host.appendChild(panel);

    var me = open = { host: host, body: body, id: studyId, notes: undefined, opened: {}, box: box, status: status, list: list };
    toggle.addEventListener('click', function () {
      box.hidden = !box.hidden;
      toggle.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
      build(me);
    });
  }

  document.addEventListener('ironink:marks', function () { if (open) build(open); });
  document.addEventListener('ironink:notes', function (e) {
    if (!open || e.detail.studyId !== open.id) return;
    // A failed answer never takes away notes already here.
    if (e.detail.notes || !open.notes) open.notes = e.detail.notes;
    build(open);
  });

  global.IronInkMyHighlights = { attach: attach, detach: detach, sentences: sentences };
}(window));
