(function () {
  'use strict';

  // Admin > Start here. Draws whatever GET /api/admin/start-here says; every rule
  // is the server's (lib/start-here.js). Built with textContent only.
  var root = document.getElementById('startHereAdmin');
  if (!root) return;
  var busy = false;
  var drafts = {};   // wording typed but not saved yet, by passage; kept while the tab is redrawn

  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function button(className, label, onClick, disabled) {
    var b = el('button', className, label);
    b.type = 'button';
    b.disabled = !!disabled;
    b.addEventListener('click', onClick);
    return b;
  }
  function list(items) {
    var ul = el('ul', 'start-here-problems');
    items.forEach(function (t) { ul.appendChild(el('li', null, t)); });
    return ul;
  }
  function day(iso) {
    var d = new Date(iso || NaN);
    return isNaN(d) ? 'date unknown' : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }

  function request(url, body) {
    return fetch(url, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : undefined).then(function (r) { return r.json(); });
  }

  // message: { text, items, isError } shown above the panel, or nothing.
  function load(message) {
    return request('/api/admin/start-here').then(function (d) {
      if (d.success) draw(d.state, message);
      else drawProblem(d.error, message);
    }).catch(function () { drawProblem('Could not load Start here. Please try again.', message); });
  }
  function send(action, body, doneText) {
    if (busy) return;
    busy = true;
    root.querySelectorAll('button, select, textarea').forEach(function (b) { b.disabled = true; });
    request('/api/admin/start-here/' + action, body).then(function (d) {
      busy = false;
      if (d.success) { draw(d.state, doneText ? { text: doneText } : null); return; }
      load({ text: d.error || 'Something went wrong.', items: d.missing, isError: true });
    }).catch(function () {
      busy = false;
      load({ text: 'The connection failed. The list below shows what is stored now.', isError: true });
    });
  }

  // Saving a wording: a refusal is shown beside the box, which keeps what was typed.
  function saveWording(studyId, passage, box, note) {
    if (busy) return;
    busy = true;
    var controls = Array.prototype.filter.call(root.querySelectorAll('button, select, textarea'), function (c) { return !c.disabled; });
    controls.forEach(function (c) { c.disabled = true; });
    function refuse(text) {
      busy = false;
      controls.forEach(function (c) { c.disabled = false; });
      note.textContent = text;
    }
    note.textContent = '';
    request('/api/admin/start-here/reword', { studyId: studyId, passageId: passage.id, text: box.value }).then(function (d) {
      if (!d.success) { refuse(d.error || 'Something went wrong. Nothing was saved.'); return; }
      busy = false;
      delete drafts[studyId + passage.id];
      draw(d.state, { text: 'Wording saved for the members’ copy. Your own study is not changed.' });
    }).catch(function () { refuse('The connection failed. Press “Save wording” again.'); });
  }

  // One flagged passage: the text from the study, and the box to word it differently.
  function passageBox(studyId, p) {
    var box = el('div', 'start-here-wording');
    box.appendChild(el('p', 'start-here-wording-label', p.whole === 'sentence' ? 'The sentence in your study' : 'The paragraph in your study'));
    box.appendChild(el('p', 'start-here-wording-text', p.context));
    if (p.hasQuotation) box.appendChild(el('p', 'start-here-row-meta', 'The Bible quotation in it stays as it is, so the box holds only the words to change.'));
    var label = el('label', 'start-here-wording-label', 'Wording members will see');
    var area = el('textarea', 'form-input');
    var key = studyId + p.id;
    area.rows = 4;
    area.maxLength = p.maxLength;
    area.value = Object.prototype.hasOwnProperty.call(drafts, key) ? drafts[key] : p.text;
    area.addEventListener('input', function () { drafts[key] = area.value; });
    label.appendChild(area);
    box.appendChild(label);
    var note = el('p', 'start-here-row-check start-here-row-check--bad');
    note.setAttribute('role', 'alert');
    box.appendChild(button('btn-warm', 'Save wording', function () { saveWording(studyId, p, area, note); }));
    box.appendChild(note);
    return box;
  }
  function savedWording(studyId, r) {
    var box = el('div', 'start-here-wording');
    if (r.stale) {
      box.appendChild(el('p', 'start-here-wording-label', 'Saved before the study changed, and not used'));
    } else {
      box.appendChild(el('p', 'start-here-wording-label', 'The original in your study'));
      box.appendChild(el('p', 'start-here-wording-text', r.context));
      box.appendChild(el('p', 'start-here-wording-label', 'Wording members will see'));
    }
    box.appendChild(el('p', 'start-here-wording-text', r.reworded));
    box.appendChild(button('btn-warm', 'Undo', function () {
      send('undo-wording', { studyId: studyId, rewordingId: r.id }, 'Undone. The original wording is back.');
    }));
    return box;
  }

  function drawMessage(m) {
    if (!m) return;
    var box = el('div', 'start-here-message' + (m.isError ? ' start-here-message--error' : ''));
    box.setAttribute('role', m.isError ? 'alert' : 'status');
    box.appendChild(el('p', null, m.text));
    if (m.items && m.items.length) box.appendChild(list(m.items));
    root.appendChild(box);
  }
  function drawProblem(text, message) {
    root.textContent = '';
    drawMessage(message && message.text !== text ? message : null);
    drawMessage({ text: text, isError: true });
  }

  function draw(s, message) {
    root.textContent = '';
    drawMessage(message);
    if (s.mode === 'other') {
      root.appendChild(el('p', 'start-here-line', 'Start here is managed by ' + s.inCharge.name + (s.inCharge.email ? ' (' + s.inCharge.email + ')' : '') + '.'));
      return;
    }
    if (s.mode === 'unset') { drawUnset(s.account); return; }
    drawOwner(s);
  }

  function drawUnset(a) {
    var who = a.name + (a.email ? ' (' + a.email + ')' : '');
    root.appendChild(el('p', 'start-here-line', 'No account is set for Start here yet. You are signed in as ' + who + '.'));
    root.appendChild(el('p', 'start-here-line', 'Studies tagged start-here in this account: ' + a.tagged));
    if (!a.tagged) root.appendChild(el('p', 'start-here-line', 'Tag your studies start-here in your Library first, then come back.'));
    root.appendChild(button('btn-primary', 'Use my account for Start here', function () {
      window.showConfirm('Use this account for Start here?\n\n' + who + '\nStudies tagged start-here: ' + a.tagged +
        '\n\nOnly this account will be able to choose and publish the studies.', 'Use my account', function () {
        send('claim', { confirm: true }, 'This account is now in charge of Start here.');
      });
    }, !a.tagged));
  }

  function drawOwner(s) {
    root.appendChild(el('p', 'start-here-line', 'In charge: ' + s.account.name + (s.account.email ? ' (' + s.account.email + ')' : '')));
    root.appendChild(el('p', 'start-here-line start-here-state', s.isPublished
      ? 'Published ' + day(s.publishedAt) + '. Members see a separate copy; changes here reach them only when you publish again.'
      : 'Not published. Members see nothing.'));

    if (!s.studies.length) root.appendChild(el('p', 'writing-empty', 'No studies in this account are tagged start-here.'));
    s.studies.forEach(function (st) { root.appendChild(studyRow(st, s.doctrines)); });

    var ready = el('div', 'start-here-ready');
    ready.appendChild(el('p', 'start-here-line', s.canPublish ? 'Ready to publish: five studies, one for each doctrine.' : 'Before you can publish:'));
    if (!s.canPublish) ready.appendChild(list(s.missing));
    root.appendChild(ready);

    var row = el('div', 'start-here-actions');
    row.appendChild(button('btn-primary', s.isPublished ? 'Publish again' : 'Publish', function () {
      window.showConfirm('Publish these five studies to all members?' + (s.isPublished ? '\n\nThey replace the five members see now.' : ''), 'Publish', function () {
        send('publish', { confirm: true, revision: s.revision }, 'Published. Members now see Start here on their Dashboard.');
      });
    }, !s.canPublish));
    if (s.isPublished) {
      row.appendChild(button('btn-discard', 'Take down', function () {
        window.showConfirm('Take Start here down? Members will no longer see it. Your own studies are not changed.', 'Take down', function () {
          send('take-down', { confirm: true }, 'Taken down. Members no longer see Start here.');
        });
      }));
    }
    row.appendChild(button('btn-warm', 'Check again', function () { load(); }));
    row.appendChild(button('btn-warm', 'Release this account', function () {
      window.showConfirm('Release this account from Start here?\n\nThe doctrine choices and any new wordings not yet published are cleared, and another admin could then take charge. ' +
        'Your start-here studies show in your Library again. Anything published stays up.', 'Release', function () {
        send('release', { confirm: true }, 'Released. No account is in charge of Start here now.');
      });
    }));
    root.appendChild(row);
  }

  function studyRow(st, doctrines) {
    var box = el('div', 'start-here-row');
    box.appendChild(el('p', 'start-here-row-title', st.title));
    box.appendChild(el('p', 'start-here-row-meta', 'Saved ' + day(st.savedAt) + ' · ' + st.words.toLocaleString('en-US') + ' words'));

    var tools = el('div', 'start-here-row-tools');
    var label = el('label', null, 'Doctrine ');
    var select = el('select', 'form-select');
    [{ key: '', label: 'Choose a doctrine…' }].concat(doctrines).forEach(function (d) {
      var o = el('option', null, d.label);
      o.value = d.key;
      select.appendChild(o);
    });
    select.value = st.doctrine;
    select.addEventListener('change', function () { send('assign', { studyId: st.id, doctrine: select.value }); });
    label.appendChild(select);
    tools.appendChild(label);
    var open = el('a', 'sn-link', 'Open study');
    open.href = '/library?open=' + encodeURIComponent(st.id);
    open.target = '_blank';
    open.rel = 'noopener';
    tools.appendChild(open);
    if (st.check.ok) {
      var read = el('a', 'sn-link', 'Read as members will see it');
      read.href = '/admin/start-here/read/' + encodeURIComponent(st.id);
      read.target = '_blank';
      read.rel = 'noopener';
      tools.appendChild(read);
    }
    tools.appendChild(button('btn-warm', 'Return to Library', function () {
      window.showConfirm('Return “' + st.title + '” to your Library?\n\nIts start-here tag is removed and it shows in your Library again. ' +
        'Nothing else in the study changes, and what members see now does not change.', 'Return to Library', function () {
        send('return', { confirm: true, studyId: st.id }, 'Returned. “' + st.title + '” is in your Library again.');
      });
    }));
    box.appendChild(tools);

    if (st.check.ok) {
      box.appendChild(el('p', 'start-here-row-check', st.check.quotations
        ? 'Bible quotations: ' + st.check.quotations + ' found, all convert cleanly.' : 'Bible quotations: none in this study.'));
    } else {
      box.appendChild(el('p', 'start-here-row-check start-here-row-check--bad', 'Bible quotations: not ready to publish.'));
      st.check.problems.forEach(function (p) {
        box.appendChild(list([(p.ref ? p.ref + ': ' : '') + p.reason + (p.start && !p.passage ? ' It starts: “' + p.start + '”' : '')]));
        if (p.passage) box.appendChild(passageBox(st.id, p.passage));
      });
    }
    (st.check.rewordings || []).forEach(function (r) { box.appendChild(savedWording(st.id, r)); });
    return box;
  }

  window.IronInkStartHereAdmin = { load: function () { load(); } };
})();
