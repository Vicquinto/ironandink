(function (global) {
  'use strict';

  // Shared study-card badge helpers. Single source of truth for both the saved-study
  // Library view (library.js) and the Community shared-studies view (community.js) —
  // consolidated from two drifting copies (Community's studyTypeBadge label map had
  // gone stale, missing `people`/`pathway`, so a Pathway study showed as DOCTRINAL).
  // Do not fork these again; edit here so every view labels studies identically.
  // Mirrors the render-markdown.js / enhance-further-studies.js consolidation pattern.

  // Type pill. Complete, current label map — `people` displays as SUBJECT (the type
  // was broadened from persons to persons/places/things), `pathway` as PATHWAY and
  // `opposing` as OPPOSING VIEWS.
  global.studyTypeBadge = function studyTypeBadge(type) {
    var t = type || 'doctrinal';
    if (t === 'deepdive') t = 'explore'; // legacy records saved under the old Deep Dive key
    var labels = { doctrinal: 'DOCTRINAL', explore: 'EXPLORE', historical: 'HISTORICAL', scripture: 'SCRIPTURE', open: 'OPEN', people: 'SUBJECT', pathway: 'PATHWAY', book: 'BOOK', opposing: 'OPPOSING VIEWS' };
    // studyType is stored as the client sent it (and shared studies render on
    // other members' screens), so only a KNOWN key ever reaches the class
    // attribute; anything else renders as the default.
    if (!Object.prototype.hasOwnProperty.call(labels, t)) t = 'doctrinal';
    var label  = labels[t];
    return '<span class="study-type-badge study-type-badge-' + t + '">' + label + '</span>';
  };

  // Writing-level pill. Renders nothing for a missing/unknown level — it never
  // fabricates one, so a study saved without a level simply carries no level badge.
  global.studyLevelBadge = function studyLevelBadge(level) {
    var labels = { children: 'CHILDREN’S', foundations: 'APPRENTICE', journeyman: 'JOURNEYMAN', scholar: 'SCHOLAR' };
    var label  = Object.prototype.hasOwnProperty.call(labels, level) ? labels[level] : '';
    if (!label) return '';
    return '<span class="study-level-badge study-level-badge-' + level + '">' + label + '</span>';
  };

  // Reading level (how the study was worded: high / college, saved on the study
  // when it was generated; lib/reading-level.js). A small plain label, not a
  // pill or a reward. A "middle" saved before Middle school was removed reads as
  // High school. Nothing for a missing/unknown value, so a Children's story or
  // any study made before reading levels shows no label.
  global.studyReadingLevelLabel = function studyReadingLevelLabel(level) {
    if (level === 'middle') level = 'high';
    var labels = { high: 'High school reading level', college: 'College reading level' };
    var label  = Object.prototype.hasOwnProperty.call(labels, level) ? labels[level] : '';
    if (!label) return '';
    return '<span class="study-reading-level">' + label + '</span>';
  };

  // Lineage pill derived PURELY from a study's own parentId — no children lookup and
  // no cross-study resolution. A study with a parent is a Branch; anything else gets
  // no badge. (The Library computes a richer Root/Branch-with-count pill from the
  // full local tree; Community cannot, since a viewer has no access to other members'
  // studies, so here we show only what a single record can prove about itself.)
  global.studyLineageBadge = function studyLineageBadge(study) {
    if (study && study.parentId) {
      return '<span class="study-card-lineage lineage-branch">↳ Branch</span>';
    }
    return '';
  };

  // Study length, worked out from the study's stored text every time it is
  // shown (nothing is saved on the study), so every study ever saved shows it.
  // Counts the words a reader actually sees, Scripture included: markdown
  // symbols, HTML tags and comments, script/style blocks, and the superscript
  // verse numbers inside multi-verse quotations are left out; an un-inserted
  // {{verse:...}} / {{place:...}} / {{road:...}} marker counts as the words the
  // page shows for it, and any other {{...}} marker counts as nothing.
  // Information only: no totals, averages or goals are built from it.
  var SUPERSCRIPT_DIGITS_RE = /[\u00B9\u00B2\u00B3\u2070\u2074-\u2079]+/g;
  // A word: letters/digits, joined by an apostrophe, hyphen or a number's ":"
  // "." "," (so "God's", "well-known" and "3:16" are one word each). Built at
  // run time so a browser without Unicode property escapes falls back to Latin
  // letters instead of failing to load this file.
  var WORD_RE;
  try { WORD_RE = new RegExp("[\\p{L}\\p{N}]+(?:['\u2019\\-:.,][\\p{L}\\p{N}]+)*", 'gu'); }
  catch (e) { WORD_RE = /[A-Za-z0-9\u00C0-\u024F]+(?:['\u2019\-:.,][A-Za-z0-9\u00C0-\u024F]+)*/g; }
  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201D', ldquo: '\u201C', hellip: '\u2026' };

  global.studyVisibleText = function studyVisibleText(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')                                 // HTML comments (hidden)
      .replace(/<(script|style|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ') // never shown
      .replace(/\{\{\s*(verse|place|road)\s*:\s*([^}|]*?)(?:\|[^}]*)?\}\}/gi, function (m, kind, inner) {
        return ' ' + (kind.toLowerCase() === 'place' ? inner.split(',')[0] : inner) + ' ';
      })
      .replace(/\{\{[\s\S]*?\}\}/g, ' ')                                      // any other marker
      .replace(/<\/?[a-z][^>]*>/gi, ' ')                                       // tags (their text stays)
      .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, function (m, e) {
        if (e[0] === '#') { var n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n ? String.fromCodePoint(n) : ' '; }
        return Object.prototype.hasOwnProperty.call(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : ' ';
      })
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')                                  // images (not shown)
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')                                // links: their words only
      .replace(SUPERSCRIPT_DIGITS_RE, ' ');                                   // verse numbers
  };

  global.studyWordCount = function studyWordCount(text) {
    var m = global.studyVisibleText(text).match(WORD_RE);
    return m ? m.length : 0;
  };

  // Words ÷ 200, rounded to the nearest minute, at least 1.
  global.studyReadMinutes = function studyReadMinutes(words) {
    return Math.max(1, Math.round((Number(words) || 0) / 200));
  };

  // "2,956 words · about 15 min read". Nothing for an empty study.
  global.studyLengthText = function studyLengthText(text) {
    var words = global.studyWordCount(text);
    if (!words) return '';
    return words.toLocaleString('en-US') + (words === 1 ? ' word' : ' words') +
      ' \u00B7 about ' + global.studyReadMinutes(words) + ' min read';
  };

  global.studyLengthLabel = function studyLengthLabel(text) {
    var t = global.studyLengthText(text);
    return t ? '<span class="study-length">' + t + '</span>' : '';
  };

  // A member's own copy of a study another member shared with them privately
  // (sharedCopy, lib/study-shares.js) can't be shared further. The line shown where
  // sharing would be, and the server's answer; '' for every other study.
  global.privateCopyText = function privateCopyText(study) {
    if (!study || !study.sharedCopy) return '';
    var by = String(study.sharedCopy.by || '').trim() || 'Another member';
    return by + ' shared this study with you privately, so it can\u2019t be shared further.';
  };

}(typeof window !== 'undefined' ? window : module.exports));
