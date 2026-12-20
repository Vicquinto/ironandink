// Private room "People" panel, for the host only (loaded only on their page).
// Invite a member by email (matched to their account), withdraw an invitation,
// or remove someone. Removing takes effect at once on the server, including
// their live connection. Built with DOM nodes and textContent throughout.
(function () {
  'use strict';
  var btn  = document.getElementById('roomPeopleBtn');
  var code = window.ROOM_CODE;
  if (!btn || !code) return;
  var base = '/api/rooms/' + encodeURIComponent(code);

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text != null) n.textContent = text;
    return n;
  }

  var overlay = el('div', { class: 'invite-confirm-overlay', style: 'display:none;' });
  var card    = el('div', { class: 'invite-confirm-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'roomPeopleHeading', style: 'max-width:460px;' });
  card.appendChild(el('h4', { class: 'invite-confirm-heading', id: 'roomPeopleHeading' }, 'People in this private room'));
  var msg   = el('p', { class: 'invite-confirm-msg', role: 'status', style: 'margin-bottom:10px;min-height:1.2em;' });
  var lists = el('div');
  var label = el('label', { for: 'roomPeopleEmail', class: 'form-label', style: 'display:block;margin:12px 0 6px;' }, 'Invite a member by email');
  var row   = el('div', { style: 'display:flex;gap:8px;margin-bottom:14px;' });
  var input = el('input', { id: 'roomPeopleEmail', class: 'form-input', type: 'email', autocomplete: 'off', style: 'flex:1;' });
  var inviteBtn = el('button', { type: 'button', class: 'invite-confirm-delete-btn' }, 'Invite');
  row.appendChild(input); row.appendChild(inviteBtn);
  // New number: the old one stops working at once; everyone in the room stays.
  var numRow = el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0 12px;padding-top:10px;border-top:1px solid #d4b896;' });
  numRow.appendChild(el('span', { style: 'font-size:0.88rem;color:#3a2010;' }, 'Room number: replace it if it was shared too widely.'));
  var newNumBtn = el('button', { type: 'button', class: 'btn-warm', style: 'font-size:0.82rem;padding:4px 12px;white-space:nowrap;' }, 'New number');
  numRow.appendChild(newNumBtn);
  var actions = el('div', { class: 'invite-confirm-actions' });
  var closeBtn = el('button', { type: 'button', class: 'btn-warm invite-confirm-cancel-btn' }, 'Close');
  actions.appendChild(closeBtn);
  [msg, lists, label, row, numRow, actions].forEach(function (n) { card.appendChild(n); });
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  function say(text, isError) { msg.textContent = text || ''; msg.style.color = isError ? '#8a2525' : '#3a2010'; }

  function section(title, people, actionLabel) {
    var wrap = el('div', { style: 'margin-bottom:10px;' });
    wrap.appendChild(el('div', { style: 'font-weight:600;color:#5C1A28;font-size:0.9rem;margin-bottom:4px;' }, title));
    if (!people.length) { wrap.appendChild(el('div', { style: 'font-size:0.88rem;color:#6B4226;' }, 'No one yet.')); return wrap; }
    people.forEach(function (p) {
      var line = el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid #d4b896;font-size:0.92rem;color:#3a2010;' });
      line.appendChild(el('span', null, p.name));
      var b = el('button', { type: 'button', style: 'background:transparent;color:#8a2525;border:1px solid #8a2525;border-radius:4px;padding:2px 10px;font-size:0.82rem;cursor:pointer;' }, actionLabel);
      b.addEventListener('click', function () { remove(p, actionLabel, b); });
      line.appendChild(b);
      wrap.appendChild(line);
    });
    return wrap;
  }
  function render(d) {
    lists.innerHTML = '';
    lists.appendChild(section('In the room', d.members || [], 'Remove'));
    lists.appendChild(section('Invited', d.invited || [], 'Withdraw'));
  }
  function call(url, opts) {
    return fetch(url, opts).then(function (r) { return r.json().catch(function () { return { success: false, error: 'Request failed.' }; }); });
  }
  function load() {
    say('Loading…');
    call(base + '/people').then(function (d) {
      if (!d.success) return say(d.error || 'Could not load.', true);
      say(''); render(d);
    }).catch(function (e) { say('Could not load: ' + e.message, true); });
  }
  function remove(p, actionLabel, b) {
    b.disabled = true;
    call(base + '/people/' + encodeURIComponent(p.id) + '/remove', { method: 'POST' }).then(function (d) {
      if (!d.success) { b.disabled = false; return say(d.error || 'Not changed.', true); }
      say(actionLabel === 'Remove' ? p.name + ' was removed.' : 'Invitation to ' + p.name + ' withdrawn.');
      render(d);
    }).catch(function (e) { b.disabled = false; say(e.message, true); });
  }
  inviteBtn.addEventListener('click', function () {
    var email = input.value.trim();
    if (!email) return say('Enter the member\u2019s email address.', true);
    inviteBtn.disabled = true;
    call(base + '/invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email }) })
      .then(function (d) {
        inviteBtn.disabled = false;
        if (!d.success) return say(d.error || 'Not invited.', true);
        input.value = '';
        say(d.already ? 'That member already has access.' : 'Invitation sent.');
        render(d);
      }).catch(function (e) { inviteBtn.disabled = false; say(e.message, true); });
  });
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') inviteBtn.click(); });

  newNumBtn.addEventListener('click', function () {
    if (!window.confirm('Replace the room number? The old number will stop working at once. Everyone already in the room stays.')) return;
    newNumBtn.disabled = true;
    call(base + '/new-number', { method: 'POST' }).then(function (d) {
      newNumBtn.disabled = false;
      if (!d.success) return say(d.error || 'Not changed.', true);
      var text = document.getElementById('roomNumberText');
      var copy = document.getElementById('roomNumberCopy');
      if (text) text.textContent = d.display;
      if (copy) copy.setAttribute('data-number', d.number);
      say('New room number: ' + d.display + '. The old one no longer works.');
    }).catch(function (e) { newNumBtn.disabled = false; say(e.message, true); });
  });

  function close() { overlay.style.display = 'none'; }
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && overlay.style.display !== 'none') close(); });
  btn.addEventListener('click', function () { overlay.style.display = 'flex'; load(); input.focus(); });
})();
