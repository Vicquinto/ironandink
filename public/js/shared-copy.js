(function () {
  'use strict';

  // "Save to my Library" on a study shared with this member (routes/study-shares.js):
  // on the shared study's page (shared-study.js) and in the Library's Shared with me
  // tab (shared-with-me.js). The server makes the copy, once. With a copy, the button
  // is "Open my copy". Built with createElement/textContent only.
  function openLink(copyId) {
    var a = document.createElement('a');
    a.className = 'btn-warm shared-copy-btn';
    a.href = '/library?open=' + encodeURIComponent(copyId);
    a.textContent = 'Open my copy';
    return a;
  }

  // Returns the button and its status line, in one element.
  function control(shareId, copyId) {
    var box = document.createElement('span');
    box.className = 'shared-copy';
    var status = document.createElement('span');
    status.className = 'shared-copy-status';
    status.setAttribute('role', 'status');
    if (copyId) {
      box.appendChild(openLink(copyId));
      box.appendChild(status);
      return box;
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-warm shared-copy-btn';
    btn.textContent = 'Save to my Library';
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      btn.disabled = true;
      status.textContent = 'Saving…';
      fetch('/api/study-shares/with-me/' + encodeURIComponent(shareId) + '/copy', { method: 'POST' })
        .then(function (r) { return r.json().catch(function () { return null; }); })
        .then(function (d) {
          if (!d || !d.success || !d.studyId) throw new Error((d && d.error) || 'The study couldn’t be saved. Please try again.');
          var link = openLink(d.studyId);
          box.replaceChild(link, btn);
          status.textContent = d.already ? 'You already have a copy.' : 'Saved to your Library.';
          link.focus();
          // The Library's own list, when this is the Library page (library.js).
          document.dispatchEvent(new CustomEvent('ironink:study-copied'));
        })
        .catch(function (err) { btn.disabled = false; status.textContent = err.message; });
    });
    box.appendChild(btn);
    box.appendChild(status);
    return box;
  }

  window.IronInkSharedCopy = { control: control };
})();
