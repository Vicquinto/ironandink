(function () {
  'use strict';

  // "Share with a member" (routes/study-shares.js): on the owner's Study Notes page
  // (its own button and "Shared with" line), and on a study open in the Library
  // (library.js calls IronInkStudyShare.open). Pick a member, tick what they can
  // read besides the study, see a preview, share; then, from a name already shared
  // with, change what's shared, copy the link or stop sharing.
  // Built with createElement/textContent only.

  // The study being shared: { id, shares, counts }. shares: null when they can't be
  // read. counts: what each part holds, null when that can't be read.
  var cur = null;
  var shareBtn = null;   // the button the window was opened from
  var line = null;       // the Study Notes page's "Shared with" line
  var PARTS = [
    { k: 'recaps',   label: 'Key points',              on: true },
    { k: 'points',   label: 'Your saved points',       on: true },
    { k: 'notes',    label: 'Your notes on the study', on: true },
    { k: 'teaching', label: 'Full teaching',           on: false,
      note: 'Your whole lesson with the Teacher, including your own questions and answers.' },
  ];

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function button(text, cls, onClick) {
    var b = el('button', cls || 'sn-btn', text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function api(method, path, data) {
    return fetch('/api/study-shares/' + path, {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    })
      .then(function (r) { return r.json().catch(function () { return null; }); })
      .then(function (d) {
        if (d && d.error === 'member_feature') throw new Error('Sharing is part of membership.');
        if (!d || !d.success) throw new Error((d && d.error) || 'Please try again.');
        return d;
      });
  }
  function studyPath(study, rest) { return encodeURIComponent(study.id) + (rest ? '/' + encodeURIComponent(rest) : ''); }

  // ── The "Shared with" line, on the Study Notes page and in the window ─────
  function drawNames(box) {
    box.appendChild(el('span', 'sn-shares-label', 'Shared with '));
    cur.shares.forEach(function (s, i) {
      if (i) box.appendChild(document.createTextNode(', '));
      var b = button(s.name + (s.active ? '' : ' (account not active)'), 'sn-share-name', function () { openChange(s, box === line ? b : shareBtn); });
      b.setAttribute('aria-label', 'Shared with ' + s.name + ': change what’s shared or stop sharing');
      box.appendChild(b);
    });
  }
  function drawLine() {
    if (!line) return;
    line.textContent = '';
    if (cur.shares === null) {
      line.hidden = false;
      line.appendChild(el('span', 'sn-muted', 'Who this is shared with can’t be shown right now.'));
      return;
    }
    line.hidden = !cur.shares.length;
    if (cur.shares.length) drawNames(line);
  }

  // ── Dialog shell ─────────────────────────────────────────────────────────
  var dlg = null;
  function closeDialog() {
    if (!dlg) return;
    var back = dlg.opener;
    document.removeEventListener('keydown', dlg.onKey);
    dlg.overlay.remove();
    dlg = null;
    if (back && document.body.contains(back)) back.focus();
    else shareBtn.focus();
  }
  function openDialog(title, opener) {
    if (dlg) closeDialog();
    var overlay = el('div', 'ss-overlay');
    var card = el('div', 'ss-dialog');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    var h = el('h3', 'ss-title', title);
    h.id = 'ssTitle';
    card.setAttribute('aria-labelledby', 'ssTitle');
    var close = button('×', 'ss-close', closeDialog);
    close.setAttribute('aria-label', 'Close');
    var inner = el('div', 'ss-inner');
    [close, h, inner].forEach(function (n) { card.appendChild(n); });
    overlay.appendChild(card);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeDialog(); });
    function onKey(e) {
      if (e.key === 'Escape') { closeDialog(); return; }
      if (e.key !== 'Tab') return;
      // Keep Tab inside the dialog.
      var f = Array.prototype.filter.call(card.querySelectorAll('button, input, a[href], textarea'), function (n) { return !n.disabled && n.offsetParent !== null; });
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    dlg = { overlay: overlay, card: card, title: h, inner: inner, onKey: onKey, opener: opener || shareBtn };
    return dlg;
  }
  function setView(title, build) {
    dlg.title.textContent = title;
    dlg.inner.textContent = '';
    build(dlg.inner);
    var first = dlg.inner.querySelector('.ss-search') || dlg.inner.querySelector('input, button, a[href]');
    if (first) first.focus();
  }
  function statusLine(parent) {
    var p = el('p', 'ss-status');
    p.setAttribute('role', 'status');
    parent.appendChild(p);
    return p;
  }

  // ── Pick a member ────────────────────────────────────────────────────────
  var members = null;
  // said: a line about what was just done, or nothing.
  function openPick(said) {
    openDialog('Share this study', shareBtn);
    setView('Share this study', function (box) {
      if (said) box.appendChild(statusLine(box)).textContent = said;
      if (cur.shares && cur.shares.length) {
        var who = el('p', 'ss-text');
        drawNames(who);
        who.appendChild(document.createTextNode('. Choose a name to change what’s shared or stop sharing.'));
        box.appendChild(who);
      }
      box.appendChild(el('p', 'ss-text', 'Choose a member. They’ll be able to read this study and what you tick next, and nothing else. You can change it or stop sharing at any time.'));
      var label = el('label', 'ss-label', 'Search members');
      var input = el('input', 'form-input ss-search');
      input.type = 'text'; input.id = 'ssSearch'; input.autocomplete = 'off';
      label.htmlFor = input.id;
      var list = el('ul', 'ss-members');
      list.setAttribute('aria-label', 'Members');
      var status = statusLine(box);
      box.insertBefore(label, status);
      box.insertBefore(input, status);
      box.insertBefore(list, status);
      function draw() {
        list.textContent = '';
        var q = input.value.toLowerCase().trim();
        var shown = (members || []).filter(function (m) { return !q || m.fullName.toLowerCase().indexOf(q) !== -1; });
        status.textContent = members && !shown.length ? 'No members found.' : '';
        shown.slice(0, 50).forEach(function (m) {
          var already = (cur.shares || []).find(function (s) { return s.recipientId === m.id; });
          var b = button(m.fullName, 'ss-member', function () {
            if (already) openChange(already, shareBtn);
            else ticksView(m);
          });
          if (already) b.appendChild(el('span', 'ss-member-note', ' — already shared'));
          var li = el('li');
          li.appendChild(b);
          list.appendChild(li);
        });
      }
      input.addEventListener('input', draw);
      if (members) { draw(); return; }
      status.textContent = 'Loading…';
      fetch('/api/study-shares/members')
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.error === 'member_feature') throw new Error('Sharing is part of membership.');
          if (!d || !d.success) throw new Error((d && d.error) || 'The list of members couldn’t be loaded. Please try again.');
          members = d.members || [];
          draw();
        })
        .catch(function (err) { status.textContent = err.message; });
    });
  }

  // ── What to share ────────────────────────────────────────────────────────
  function countText(k) {
    var counts = cur.counts;
    if (!counts) return '';
    if (k === 'teaching') return counts.teaching ? '' : ' (none yet; it will be shared as you add to it)';
    var n = counts[k] || 0;
    return n ? ' (' + n + ')' : ' (none yet; new ones will be shared as you add them)';
  }
  // The tick boxes; returns a function giving { recaps, points, notes, teaching }.
  function ticks(box, start, onChange) {
    var fs = el('fieldset', 'ss-parts');
    fs.appendChild(el('legend', 'ss-text', 'They can read the whole study. Choose what else to include:'));
    var inputs = {};
    PARTS.forEach(function (p) {
      var row = el('label', 'ss-part');
      var c = el('input');
      c.type = 'checkbox';
      c.checked = start ? !!start[p.k] : p.on;
      c.addEventListener('change', onChange);
      inputs[p.k] = c;
      row.appendChild(c);
      var t = el('span', 'ss-part-text', p.label);
      t.appendChild(el('span', 'ss-part-count', countText(p.k)));
      row.appendChild(t);
      fs.appendChild(row);
      if (p.note) fs.appendChild(el('p', 'ss-part-note', p.note));
    });
    box.appendChild(fs);
    return function () {
      var out = {};
      PARTS.forEach(function (p) { out[p.k] = inputs[p.k].checked; });
      return out;
    };
  }
  function anyTicked(parts) { return PARTS.some(function (p) { return parts[p.k]; }); }
  // Their view of the Study Notes; not offered while they would get the study alone.
  function previewLink(getParts) {
    var a = el('a', 'sn-link ss-preview', 'See what they’ll see');
    a.target = '_blank';
    a.rel = 'noopener';
    function update() {
      var parts = getParts();
      var list = PARTS.filter(function (p) { return parts[p.k]; }).map(function (p) { return p.k; });
      a.href = '/study-notes/' + encodeURIComponent(cur.id) + '/preview?parts=' + list.join(',');
      a.hidden = !list.some(function (k) { return !cur.counts || cur.counts[k]; });
    }
    a.update = update;
    return a;
  }

  function ticksView(member) {
    var study = cur;
    setView('Share with ' + member.fullName, function (box) {
      var get, prev, go;
      function changed() { prev.update(); }
      get = ticks(box, null, function () { changed(); });
      prev = previewLink(function () { return get(); });
      box.appendChild(prev);
      box.appendChild(el('p', 'ss-text ss-copy-note', 'They can save their own copy of the study and keep it if you stop sharing. They can’t share it with anyone else.'));
      var status = statusLine(box);
      var row = el('div', 'ss-actions');
      go = button('Share', 'btn-primary ss-primary', function () {
        var open = dlg;
        go.disabled = true;
        status.textContent = 'Sharing…';
        api('POST', studyPath(study), { recipientId: member.id, parts: get() })
          .then(function (d) {
            if (Array.isArray(d.shares)) study.shares = d.shares;
            drawLine();
            if (dlg && dlg === open) doneView(member.fullName, d.share, d.messageSent);
          })
          .catch(function (err) { go.disabled = false; status.textContent = err.message; });
      });
      row.appendChild(go);
      row.appendChild(button('Back', 'sn-btn', function () { openPick(); }));
      box.appendChild(row);
      changed();
    });
  }

  // ── The link: shown after sharing and when changing a share ──────────────
  // It opens the study, whatever else is shared.
  function linkRow(box, share) {
    if (!share || !share.url) return;
    var url = window.location.origin + share.url;
    var label = el('label', 'ss-label', 'Link to this study');
    var input = el('input', 'form-input ss-link');
    input.type = 'text'; input.readOnly = true; input.value = url; input.id = 'ssLink';
    label.htmlFor = input.id;
    var status = el('p', 'ss-status');
    status.setAttribute('role', 'status');
    var copy = button('Copy link', 'sn-btn', function () {
      function done() { status.textContent = 'Link copied.'; }
      function fallback() {
        input.focus(); input.select();
        try { if (document.execCommand('copy')) { done(); return; } } catch (e) {}
        status.textContent = 'Select the link and copy it.';
      }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, fallback);
      else fallback();
    });
    var wrap = el('div', 'ss-link-row');
    wrap.appendChild(input);
    wrap.appendChild(copy);
    [label, wrap, status].forEach(function (n) { box.appendChild(n); });
  }

  // messageSent: true (a Message with the link went to them), false (it couldn't
  // be sent), null (nothing new was shared, so no message).
  function doneView(name, share, messageSent) {
    setView('Shared with ' + name, function (box) {
      var what = share && share.studyOnly ? 'this study' : 'this study and your Study Notes';
      var text = messageSent === true
        ? 'They’ll get a message from you in Messages with the link, and can also find ' + what + ' in their Library, under Shared with me.'
        : messageSent === false
          ? 'Shared with ' + name + '. The message couldn’t be sent, but it’s in their Library under Shared with me.'
          : 'They can find ' + what + ' in their Library, under Shared with me.';
      box.appendChild(el('p', 'ss-text', text));
      box.appendChild(el('p', 'ss-text', 'To send them the link yourself, copy it here.'));
      linkRow(box, share);
      var row = el('div', 'ss-actions');
      row.appendChild(button('Done', 'btn-primary ss-primary', closeDialog));
      box.appendChild(row);
    });
  }

  // ── Change what's shared / Stop sharing ──────────────────────────────────
  function openChange(share, opener) {
    var study = cur;
    if (!dlg) openDialog('Shared with ' + share.name, opener);
    else dlg.opener = opener;
    setView('Shared with ' + share.name, function (box) {
      if (!share.active) box.appendChild(el('p', 'ss-text', 'This member’s account is not active, so they can’t see this now.'));
      var get, prev, save;
      function changed() { prev.update(); save.disabled = false; }
      get = ticks(box, share.parts, function () { changed(); });
      prev = previewLink(function () { return get(); });
      box.appendChild(prev);
      var status = statusLine(box);
      var row = el('div', 'ss-actions');
      save = button('Save', 'btn-primary ss-primary', function () {
        var parts = get();
        save.disabled = true;
        status.textContent = 'Saving…';
        api('PUT', studyPath(study, share.id), { parts: parts })
          .then(function (d) {
            if (Array.isArray(d.shares)) study.shares = d.shares;
            drawLine();
            status.textContent = 'Saved. ' + share.name + (anyTicked(parts) ? ' can read the study and what is ticked.' : ' can read the study only.');
            share = (study.shares || []).find(function (s) { return s.id === share.id; }) || share;
            changed();
          })
          .catch(function (err) { save.disabled = false; status.textContent = err.message; });
      });
      row.appendChild(save);
      row.appendChild(button('Stop sharing', 'btn-discard', function () {
        var name = share.name, id = share.id;
        closeDialog();
        var q = 'Stop sharing this study with ' + name + '? They won’t be able to see what you shared any more. If they saved their own copy of the study, they keep it.';
        function go() {
          api('DELETE', studyPath(study, id))
            .then(function (d) {
              study.shares = Array.isArray(d.shares) ? d.shares : (study.shares || []).filter(function (s) { return s.id !== id; });
              drawLine();
              // The Library has no "Shared with" line to show it, so the window does.
              if (line) shareBtn.focus();
              else if (cur === study && !dlg && document.body.contains(shareBtn) && !shareBtn.hidden) openPick('Stopped sharing with ' + name + '.');
            })
            .catch(function (err) { if (typeof window.showAlert === 'function') window.showAlert(err.message); else window.alert(err.message); });
        }
        if (typeof window.showConfirm === 'function') window.showConfirm(q, 'Stop sharing', go);
        else if (window.confirm(q)) go();
      }));
      row.appendChild(button('Close', 'sn-btn', closeDialog));
      box.appendChild(row);
      linkRow(box, share);
      changed();
    });
  }

  // ── A study open in the Library ──────────────────────────────────────────
  // Who it is shared with is asked for each time, so it is never out of date.
  function openFor(studyId, opener) {
    var study = cur = { id: studyId, shares: null, counts: null };
    shareBtn = opener;
    var open = openDialog('Share this study', opener), status;
    setView('Share this study', function (box) { status = statusLine(box); status.textContent = 'Loading…'; });
    api('GET', studyPath(study)).then(function (d) {
      study.shares = d.shares;
      study.counts = d.counts;
      if (dlg === open) openPick();
    }).catch(function (err) { status.textContent = err.message; });
  }
  window.IronInkStudyShare = { open: openFor };

  // ── The Study Notes page ─────────────────────────────────────────────────
  var BOOT = window.STUDY_NOTES_BOOT || {};
  if (BOOT.readOnly || !BOOT.canShare) return;
  line = document.getElementById('snShares');
  if (!line) return;
  // No button on a copy of a study shared with them privately; the line still shows
  // anyone it was shared with before, so that can be stopped.
  var pageBtn = document.getElementById('snShareBtn');
  shareBtn = pageBtn || line;
  cur = { id: BOOT.studyId, shares: Array.isArray(BOOT.shares) ? BOOT.shares : null, counts: BOOT.shareCounts || null };
  if (pageBtn) pageBtn.addEventListener('click', function () { openPick(); });
  drawLine();
})();
