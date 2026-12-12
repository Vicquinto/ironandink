// ─── Bible Dictionary (Scripture page → Dictionary tab) ─────────────────────
// Two views, both server-rendered by routes/bible-dictionary.js:
//   • search (#dictSearchView): search box + A–Z, over a headword list fetched
//     once (GET /api/dictionary/index, cached by version). Remembers its last
//     search / letter in sessionStorage, so the back button and the tab return
//     to it. The letter is also in the URL fragment (#B).
//   • entry (#dictEntry): Easton's text; Scripture references open verified
//     verse text on tap (POST /api/dictionary/verse); text size control; the
//     headword's map where Define shows one.
// Every label and every piece of text is set with textContent / DOM nodes.
(function () {
  'use strict';

  var STATE_KEY = 'ironink_dict_state';
  var BOOT = window.DICT_BOOT || {};

  // Same folding as lib/eastons.js fold() — keep the two in step.
  function fold(s) {
    return String(s == null ? '' : s)
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function readState() {
    try { return JSON.parse(sessionStorage.getItem(STATE_KEY)) || {}; } catch (e) { return {}; }
  }
  function writeState(st) {
    try { sessionStorage.setItem(STATE_KEY, JSON.stringify(st)); } catch (e) { /* private mode */ }
  }

  // ── "Ask Iron & Ink" when Easton's has no entry ───────────────────────────
  // Nothing is sent until the member presses the button. Same chain and labels
  // as Define (POST /api/dictionary/fallback): Webster's or the free Dictionary
  // API for one word, else the AI; a phrase goes to the AI (Reformed context).
  // AI lookups are capped per day on the server.
  window.DictFallback = {
    render: function (container, term) {
      var wrap = document.createElement('div');
      wrap.className = 'dict-fallback';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-warm dict-fallback-btn';
      btn.textContent = 'Ask Iron & Ink for a definition';
      var out = document.createElement('div');
      out.className = 'dict-fallback-answer';
      out.setAttribute('aria-live', 'polite');
      wrap.appendChild(btn);
      wrap.appendChild(out);
      container.appendChild(wrap);

      btn.addEventListener('click', function () {
        btn.disabled = true;
        out.textContent = 'Looking up “' + term + '”…';
        fetch('/api/dictionary/fallback', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ term: term }),
        })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            out.textContent = '';
            if (data.limited || data.error) {
              var p = document.createElement('p');
              p.className = 'dict-fallback-note';
              p.textContent = data.message || data.error;
              out.appendChild(p);
              if (data.error) btn.disabled = false;
              return;
            }
            btn.hidden = true;
            var body = document.createElement('div');
            body.className = 'dict-fallback-body';
            // The same renderer Define's answers use (render-markdown.js).
            body.innerHTML = window.renderMarkdown ? window.renderMarkdown(data.definition || '') : '';
            if (!window.renderMarkdown) body.textContent = data.definition || '';
            out.appendChild(body);
            if (data.sourceLabel) {
              var src = document.createElement('div');
              src.className = 'dict-fallback-src';
              src.textContent = data.sourceLabel;
              out.appendChild(src);
            }
            if (data.map && window.IronInkGeoMap) {
              try {
                window.IronInkGeoMap.attach(body, data.map, data.source === 'eastons' ? { linkNames: false } : null);
              } catch (e) { /* the answer stands without it */ }
            }
          })
          .catch(function () {
            out.textContent = 'Definition unavailable. Try again.';
            btn.disabled = false;
          });
      });
    },
  };

  if (document.getElementById('dictSearchView')) initSearch();
  if (document.getElementById('dictEntry')) initEntry();

  // ── Search + A–Z ───────────────────────────────────────────────────────────
  function initSearch() {
    var input   = document.getElementById('dictSearchInput');
    var letters = document.getElementById('dictLetters');
    var status  = document.getElementById('dictStatus');
    var list    = document.getElementById('dictList');
    var miss    = document.getElementById('dictMiss');
    var MAX_MATCHES = 50;

    var words = [];          // [{ slug, word, f, toks, letter }]
    var byLetter = {};
    var current = { q: '', letter: '' };
    var active = -1;

    status.textContent = 'Loading the dictionary…';

    fetch('/api/dictionary/index?v=' + encodeURIComponent(BOOT.indexVersion || ''))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        (data.words || []).forEach(function (w) {
          var f = fold(w[1]);
          var item = { slug: w[0], word: w[1], f: f, toks: f.split(' '), letter: (f[0] || '').toUpperCase() };
          words.push(item);
          (byLetter[item.letter] = byLetter[item.letter] || []).push(item);
        });
        buildLetters();
        start();
      })
      .catch(function () {
        status.textContent = 'The dictionary could not be loaded. Please refresh the page.';
      });

    function buildLetters() {
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach(function (L) {
        if (!byLetter[L]) return;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'dict-letter';
        b.textContent = L;
        b.setAttribute('aria-pressed', 'false');
        b.addEventListener('click', function () {
          input.value = '';
          showLetter(L);
        });
        letters.appendChild(b);
      });
    }

    function start() {
      var st = readState();
      var hash = (location.hash || '').replace('#', '').toUpperCase();
      if (input.value.trim()) {               // an unknown direct link filled it in
        runSearch(input.value);
      } else if (/^[A-Z]$/.test(hash) && byLetter[hash]) {
        showLetter(hash);
      } else if (st.q) {
        input.value = st.q;
        runSearch(st.q);
      } else if (st.letter && byLetter[st.letter]) {
        showLetter(st.letter);
      } else {
        status.textContent = 'Search for a word or name, or choose a letter.';
      }
    }

    function markLetter(L) {
      Array.prototype.forEach.call(letters.children, function (b) {
        var on = b.textContent === L;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    function fillList(items) {
      list.textContent = '';
      active = -1;
      items.forEach(function (it, i) {
        var li = document.createElement('li');
        li.className = 'dict-list-item';
        li.setAttribute('role', 'option');
        li.id = 'dictOpt' + i;
        var a = document.createElement('a');
        a.href = '/scripture/dictionary/' + encodeURIComponent(it.slug);
        a.textContent = it.word;
        li.appendChild(a);
        list.appendChild(li);
      });
    }

    function showLetter(L) {
      current = { q: '', letter: L };
      writeState(current);
      if (history.replaceState) history.replaceState(null, '', '#' + L);
      markLetter(L);
      miss.hidden = true;
      list.classList.add('dict-list--letter');
      var items = byLetter[L] || [];
      fillList(items);
      status.textContent = items.length + (items.length === 1 ? ' entry' : ' entries') + ' under ' + L + '.';
    }

    // Rank: 0 exact (or the plural rule), 1 headword starts with the search,
    // 2 every typed word starts a word of the headword. A–Z within a rank.
    function search(q) {
      var f = fold(q);
      if (!f) return { exact: null, items: [] };
      var qt = f.split(' ');
      var last = qt[qt.length - 1];
      var lastAlts = [last];
      if (/es$/.test(last) && last.length > 3) lastAlts.push(last.slice(0, -2));
      if (/s$/.test(last) && last.length > 2)  lastAlts.push(last.slice(0, -1));
      var exactForms = lastAlts.map(function (l) { return qt.slice(0, -1).concat([l]).join(' '); });
      var ranked = [];
      var exact = null;
      words.forEach(function (w) {
        var rank = -1;
        if (exactForms.indexOf(w.f) !== -1) rank = 0;
        else if (w.f.indexOf(f) === 0) rank = 1;
        else if (qt.every(function (t, i) {
          var alts = (i === qt.length - 1) ? lastAlts : [t];
          return alts.some(function (a) { return w.toks.some(function (tok) { return tok.indexOf(a) === 0; }); });
        })) rank = 2;
        if (rank === -1) return;
        // Prefer the headword typed exactly over one reached by the plural rule.
        if (rank === 0 && (!exact || (w.f === f && exact.f !== f))) exact = w;
        ranked.push({ w: w, rank: rank });
      });
      ranked.sort(function (a, b) { return a.rank - b.rank; });   // stable: A–Z kept
      return { exact: exact, items: ranked.map(function (r) { return r.w; }) };
    }

    function runSearch(q) {
      var trimmed = String(q || '').trim();
      if (!trimmed) {
        current = { q: '', letter: '' };
        writeState(current);
        list.textContent = '';
        miss.hidden = true;
        markLetter('');
        status.textContent = 'Search for a word or name, or choose a letter.';
        return;
      }
      current = { q: trimmed, letter: '' };
      writeState(current);
      if (location.hash && history.replaceState) history.replaceState(null, '', location.pathname);
      markLetter('');
      list.classList.remove('dict-list--letter');
      var res = search(trimmed);
      if (!res.items.length) {
        list.textContent = '';
        status.textContent = '';
        renderMiss(trimmed);
        return;
      }
      miss.hidden = true;
      var shown = res.items.slice(0, MAX_MATCHES);
      fillList(shown);
      status.textContent = res.items.length > MAX_MATCHES
        ? 'Showing the first ' + MAX_MATCHES + ' of ' + res.items.length + ' matches.'
        : res.items.length + (res.items.length === 1 ? ' match.' : ' matches.');
    }

    // Nearest headwords: the last typed word cut back until some headword
    // starts with it (at least 3 letters).
    function nearest(q) {
      var f = fold(q);
      var stem = f.split(' ').pop() || '';
      for (var n = stem.length - 1; n >= 3; n--) {
        var s = stem.slice(0, n);
        var hits = words.filter(function (w) { return w.toks.some(function (t) { return t.indexOf(s) === 0; }); });
        if (hits.length) return hits.slice(0, 5);
      }
      return [];
    }

    function renderMiss(q) {
      miss.textContent = '';
      var p = document.createElement('p');
      p.className = 'dict-miss-line';
      p.textContent = 'Easton’s has no entry for “' + q + '”.';
      miss.appendChild(p);
      var near = nearest(q);
      if (near.length) {
        var d = document.createElement('p');
        d.className = 'dict-miss-near';
        d.appendChild(document.createTextNode('Did you mean: '));
        near.forEach(function (w, i) {
          if (i) d.appendChild(document.createTextNode(', '));
          var a = document.createElement('a');
          a.href = '/scripture/dictionary/' + encodeURIComponent(w.slug);
          a.textContent = w.word;
          d.appendChild(a);
        });
        miss.appendChild(d);
      }
      // The "Ask Iron & Ink" button (window.DictFallback, above).
      if (window.DictFallback && typeof window.DictFallback.render === 'function') {
        window.DictFallback.render(miss, q);
      }
      miss.hidden = false;
    }

    function setActive(i) {
      var items = list.children;
      if (!items.length) return;
      if (active >= 0 && items[active]) items[active].classList.remove('is-active');
      active = Math.max(0, Math.min(items.length - 1, i));
      items[active].classList.add('is-active');
      input.setAttribute('aria-activedescendant', items[active].id);
      items[active].scrollIntoView({ block: 'nearest' });
    }

    var timer = null;
    input.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(function () { runSearch(input.value); }, 120);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        if (active >= 0 && list.children[active]) {
          location.href = list.children[active].querySelector('a').href;
          return;
        }
        var res = search(input.value);
        if (res.exact) location.href = '/scripture/dictionary/' + encodeURIComponent(res.exact.slug);
        else runSearch(input.value);
      }
    });

    if (!BOOT.miss) input.focus();
  }

  // ── One entry ──────────────────────────────────────────────────────────────
  function initEntry() {
    var body = document.getElementById('dictEntryBody');

    // Text size — its own saved size, same range as the Bible reader.
    (function () {
      var FONT_DEFAULT = 18, FONT_MIN = 12, FONT_MAX = 32, FONT_STEP = 2;
      var LS_KEY = 'ironink_dictionary_font_size';
      var styleTag = document.createElement('style');
      document.head.appendChild(styleTag);
      var size = parseInt(localStorage.getItem(LS_KEY), 10) || FONT_DEFAULT;
      function apply() {
        styleTag.textContent = '#dictEntryBody .dict-sense { font-size: ' + size + 'px; }';
      }
      function set(s) {
        size = Math.min(FONT_MAX, Math.max(FONT_MIN, s));
        apply();
        try { localStorage.setItem(LS_KEY, size); } catch (e) { /* ignore */ }
      }
      apply();
      var dec = document.getElementById('dictFontDec');
      var rst = document.getElementById('dictFontReset');
      var inc = document.getElementById('dictFontInc');
      if (dec) dec.addEventListener('click', function () { set(size - FONT_STEP); });
      if (rst) rst.addEventListener('click', function () { set(FONT_DEFAULT); });
      if (inc) inc.addEventListener('click', function () { set(size + FONT_STEP); });
    })();

    // The headword's map, exactly as Define shows it (text left untouched).
    var mapEl = document.getElementById('dictMap');
    if (mapEl && window.DICT_ENTRY_MAP && window.IronInkGeoMap) {
      try { window.IronInkGeoMap.attach(mapEl, window.DICT_ENTRY_MAP, { linkNames: false }); } catch (e) { /* the entry stands without it */ }
    }

    // Scripture references: tap to show the verse under the line, tap again
    // to close. One open per paragraph.
    var cache = {};
    function verseBox(link) {
      var box = document.createElement('span');
      box.className = 'dict-verse';
      box.setAttribute('role', 'note');
      box.setAttribute('data-for', link.getAttribute('data-ref'));
      return box;
    }
    function fillBox(box, data) {
      box.textContent = '';
      if (!data || !data.success) {
        box.classList.add('dict-verse--err');
        box.textContent = (data && data.error) || 'That verse could not be shown.';
        return;
      }
      var q = document.createElement('span');
      q.className = 'dict-verse-text';
      q.textContent = '“' + data.text + '”';
      var cite = document.createElement('span');
      cite.className = 'dict-verse-ref';
      cite.textContent = ' — ' + data.ref + (data.source === 'ASV' ? ' (ASV)' : '');
      var note = document.createElement('span');
      note.className = 'dict-verse-notice';
      note.textContent = data.notice || '';
      box.appendChild(q);
      box.appendChild(cite);
      box.appendChild(note);
    }

    body.addEventListener('click', function (e) {
      var link = e.target.closest ? e.target.closest('.dict-ref') : null;
      if (!link || !body.contains(link)) return;
      e.preventDefault();
      var ref = link.getAttribute('data-ref');
      var para = link.closest('.dict-sense') || body;
      var open = para.querySelector('.dict-verse');
      var wasThis = open && open.previousSibling === link;
      if (open) {
        open.parentNode.removeChild(open);
        var prev = para.querySelector('.dict-ref[aria-expanded="true"]');
        if (prev) prev.setAttribute('aria-expanded', 'false');
      }
      if (wasThis) return;
      var box = verseBox(link);
      link.parentNode.insertBefore(box, link.nextSibling);
      link.setAttribute('aria-expanded', 'true');
      if (cache[ref]) { fillBox(box, cache[ref]); return; }
      box.textContent = 'Loading ' + ref + '…';
      fetch('/api/dictionary/verse', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ ref: ref }),
      })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && data.success) cache[ref] = data;
          fillBox(box, data);
        })
        .catch(function () { fillBox(box, null); });
    });
  }
})();
