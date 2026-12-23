(function () {
  'use strict';

  // A Start here study (routes/start-here.js), read only: the text, its size, and
  // Listen. Nothing here can note, highlight, bookmark or change it, and nothing
  // calls the server.
  var body = document.getElementById('startHereBody');
  if (!body) return;
  var content = String((window.START_HERE_BOOT || {}).content || '');
  if (window.renderMarkdown) body.innerHTML = window.renderMarkdown(content);   // ends in the shared sanitizer
  else body.textContent = content;

  if (window.IronInkTextSize) {
    window.IronInkTextSize.attach({
      target: body, key: 'ironink_study_font_size',   // the member's usual study text size
      dec: 'startHereFontDec', reset: 'startHereFontReset', inc: 'startHereFontInc',
    });
  }
  // Without the Teacher buttons or a bookmark: study-listen.js adds only its
  // own button and player (and adds none where the browser cannot speak).
  if (window.IronInkStudyListen) window.IronInkStudyListen.attach(body, document.getElementById('startHereTools'));
})();
