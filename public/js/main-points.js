(function (global) {
  'use strict';

  // "Main points" above an open study (the Library reader, library.js). The page has
  // #libMainPoints and this script only for members who may use it: routes/main-points.js
  // mayUse(), which the server asks again on every request.
  //
  //   attach(study, body) puts the closed line in, for this study
  //   detach()            takes it out
  //
  // Nothing is asked of the server until the line is clicked. It sits OUTSIDE the
  // study's own text (`body`), so highlights, notes, bookmarks, Listen and the
  // Teacher's sections never count it, and printing leaves it out. Built with
  // createElement and textContent only.

  var FAILED  = "The main points couldn't be written. Try again.";
  var WRITING = 'Writing the main points...';
  var WRITE_AGAIN = 'Write the main points again? The ones here stay unless the new ones are finished.';
  var PART_LABELS = { 1: 'The view being examined', 2: 'The biblical answer' };

  var open = null;   // what is attached now: { study, host, body }

  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text) e.textContent = text;
    return e;
  }
  function button(className, text) {
    var b = el('button', className, text);
    b.type = 'button';
    return b;
  }

  function detach() {
    if (open) open.host.textContent = '';
    open = null;
  }

  // The study's section n, by the numbering the Teacher uses (teacher-entry.js).
  function sectionHeading(body, n) {
    var list = global.IronInkTeacher ? global.IronInkTeacher.teachableHeadings(body) : [];
    return (n && list[n - 1]) || null;
  }

  function goToSection(body, n) {
    var target = sectionHeading(body, n);
    if (!target) return;
    // In a hidden Opposing Views Part 2: open it first, or there is nowhere to go.
    if (global.IronInkOpposingViews) global.IronInkOpposingViews.reveal(target);
    var bar = body.querySelector('.study-listen-bar');   // stays at the top while listening
    target.style.scrollMarginTop = (16 + (bar && !bar.hidden ? bar.getBoundingClientRect().height : 0)) + 'px';
    // Reading goes on from the section, by keyboard or screen reader too.
    target.setAttribute('tabindex', '-1');
    target.addEventListener('blur', function done() {
      target.removeEventListener('blur', done);
      target.removeAttribute('tabindex');
      target.style.scrollMarginTop = '';
    });
    target.focus({ preventScroll: true });
    var still = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  }

  function attach(study, body) {
    detach();
    var host = document.getElementById('libMainPoints');
    if (!host || !study || !study.id || !body) return;
    var me = open = { study: study, host: host, body: body };

    var panel  = el('div', 'main-points');
    var toggle = button('main-points-toggle');
    var chevron = el('span', 'main-points-chevron', '\u25B8');
    chevron.setAttribute('aria-hidden', 'true');
    toggle.appendChild(chevron);
    toggle.appendChild(el('span', '', 'Main points'));
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'mainPointsBox');
    var box = el('div', 'main-points-box');
    box.id = 'mainPointsBox';
    box.hidden = true;
    var list   = el('div', 'main-points-list');
    var status = el('p', 'main-points-status');     // said aloud as it changes
    status.setAttribute('role', 'status');
    var foot   = el('div', 'main-points-foot');
    box.appendChild(list);
    box.appendChild(status);
    box.appendChild(foot);
    panel.appendChild(toggle);
    panel.appendChild(box);
    host.appendChild(panel);

    var shown = null;     // the answer on screen: { points, createdAt }
    var busy  = false;

    function footButton(text, onClick) {
      var b = button('main-points-link', text);
      b.addEventListener('click', onClick);
      foot.appendChild(b);
      return b;
    }

    function drawPoints() {
      list.textContent = '';
      var ul = null, part = null;
      shown.points.forEach(function (p) {
        if (!ul || p.part !== part) {
          part = p.part;
          if (PART_LABELS[part]) list.appendChild(el('p', 'main-points-part', PART_LABELS[part]));
          ul = el('ul', 'main-points-items');
          if (PART_LABELS[part]) ul.setAttribute('aria-label', PART_LABELS[part]);
          list.appendChild(ul);
        }
        var li = el('li');
        li.appendChild(el('span', 'main-points-text', p.text));
        var meta = el('span', 'main-points-meta');
        if (p.ref) meta.appendChild(el('span', 'main-points-ref', p.ref));
        if (sectionHeading(body, p.section)) {
          var go = button('main-points-link', 'Go to section');
          go.setAttribute('aria-label', 'Go to section: ' + p.sectionTitle);
          go.addEventListener('click', function () { goToSection(body, p.section); });
          meta.appendChild(go);
        }
        if (meta.firstChild) li.appendChild(meta);
        ul.appendChild(li);
      });
    }

    function drawFoot(failed, again) {
      foot.textContent = '';
      if (failed) footButton('Try again', function () { ask(again); });
      else if (shown) footButton('Write again', function () {
        global.showConfirm(WRITE_AGAIN, 'Write again', function () { if (open === me) ask(true); });
      });
    }

    // again: write new points in place of the ones shown. The server gives saved
    // points without an AI call, and joins one already being written.
    function ask(again) {
      if (busy) return;
      busy = true;
      // The button just used is about to go: keep the keyboard's place.
      if (foot.contains(document.activeElement)) toggle.focus();
      foot.textContent = '';
      status.className = 'main-points-status';
      status.textContent = WRITING;
      fetch('/api/main-points/' + encodeURIComponent(study.id), {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(again && shown ? { again: true, was: shown.createdAt } : {}),
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.success || !Array.isArray(d.points)) throw new Error('not written');
          return d;
        })
        .then(function (d) {
          busy = false;
          if (open !== me) return;
          shown = d;
          drawPoints();
          status.textContent = again ? 'New main points written.' : '';
          drawFoot(false);
        })
        .catch(function () {
          busy = false;
          if (open !== me) return;
          status.className = 'main-points-status main-points-failed';
          status.textContent = FAILED;
          drawFoot(true, again);
        });
    }

    toggle.addEventListener('click', function () {
      var opening = box.hidden;
      box.hidden = !opening;
      toggle.setAttribute('aria-expanded', opening ? 'true' : 'false');
      if (opening && !shown && !busy && !status.textContent) ask(false);
    });
  }

  global.IronInkMainPoints = { attach: attach, detach: detach };

}(window));
