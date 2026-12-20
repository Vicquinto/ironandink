(function () {
  'use strict';

  var startRoomBtn      = document.getElementById('startRoomBtn');
  var joinCodeInput     = null;
  var joinCodeBtn       = null;
  var createModal       = document.getElementById('roomsCreateModal');
  var createConfirm     = document.getElementById('roomsCreateConfirm');
  var createCancel      = document.getElementById('roomsCreateCancel');
  var roomNameInput     = document.getElementById('roomNameInput');
  var roomInviteEmail   = document.getElementById('roomInviteEmail');
  var roomVisibility    = document.getElementById('roomVisibility');
  var roomStudyLevel    = document.getElementById('roomStudyLevel');
  var createError       = document.getElementById('roomsCreateError');
  var notifSection      = document.getElementById('roomsNotifications');
  var notifList         = document.getElementById('roomsNotifList');
  var roomsList         = document.getElementById('roomsList');
  var roomsEmpty        = document.getElementById('roomsEmpty');

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── Toast ──────────────────────────────────────────────────────────────────
  function showToast(msg, isError) {
    var toast = document.createElement('div');
    toast.className = 'toast-msg' + (isError ? ' toast-error' : '');
    toast.textContent = msg;
    document.body.appendChild(toast);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { toast.classList.add('visible'); });
    });
    setTimeout(function () {
      toast.classList.remove('visible');
      setTimeout(function () { toast.remove(); }, 350);
    }, 3000);
  }

  // ── Notifications ──────────────────────────────────────────────────────────
  function loadNotifications() {
    fetch('/api/rooms/notifications')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.success) return;
        var unread = (data.notifications || []).filter(function (n) {
          return n.type === 'room_invite' && !n.read;
        });
        if (!unread.length) return;

        notifList.innerHTML = '';
        unread.forEach(function (n) {
          var li = document.createElement('li');
          li.className = 'rooms-notif-item';
          li.dataset.id = n.id;
          li.innerHTML =
            '<span class="rooms-notif-msg">' +
              esc(n.from) + ' invited you to a live study: <strong>' + esc(n.roomName) + '</strong>' +
            '</span>' +
            '<div class="rooms-notif-actions">' +
              (n.roomId ? '<a class="btn-warm rooms-notif-join" href="/room/' + esc(n.roomId) + '">Join Room</a>' : '') +
              '<button class="rooms-dismiss-btn" data-id="' + esc(n.id) + '">Dismiss</button>' +
            '</div>';
          notifList.appendChild(li);
        });

        notifSection.style.display = 'block';

        notifList.addEventListener('click', function (e) {
          var btn = e.target.closest('.rooms-dismiss-btn');
          if (!btn) return;
          var id = btn.dataset.id;
          fetch('/api/rooms/notifications/read', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ id: id }),
          }).then(function () {
            var item = notifList.querySelector('[data-id="' + id + '"]');
            if (item) item.remove();
            if (!notifList.querySelector('.rooms-notif-item')) {
              notifSection.style.display = 'none';
            }
          });
        });
      })
      .catch(function () {});
  }

  // ── Room List ──────────────────────────────────────────────────────────────
  function loadRooms() {
    fetch('/api/rooms/list')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.success) return;
        var rooms = data.rooms || [];
        if (!rooms.length) {
          roomsEmpty.style.display = 'block';
          return;
        }
        roomsEmpty.style.display = 'none';
        var html = rooms.map(function (room) {
          // A private room this member isn't in: name, host and a lock only.
          // Locked → ask for the number; invited → straight in.
          if (room.visibility === 'private' && (room.locked || room.invited)) {
            var btnStyle = 'display:block;width:100%;padding:0.6rem;background:#5C1A28;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:0.95rem;margin-top:0.5rem;text-align:center;text-decoration:none;box-sizing:border-box;font-family:inherit;';
            return '<div class="rooms-card" style="background:#f5ede0;border:1px solid #c4a882;border-radius:10px;padding:1.25rem 1.5rem;margin-bottom:1.25rem;max-width:420px;box-shadow:0 2px 6px rgba(0,0,0,0.08);">' +
              '<div style="display:block;font-size:1.15rem;font-weight:700;margin-bottom:4px;"><span aria-hidden="true">&#128274;</span> ' + esc(room.name) + '</div>' +
              '<div style="display:block;margin-bottom:4px;"><span class="rooms-badge rooms-badge-private">Private</span>' + (room.invited ? ' <span style="font-size:0.8rem;color:#5C1A28;">You\u2019re invited</span>' : '') + '</div>' +
              '<div style="display:block;font-size:0.85rem;color:var(--text-muted);margin-bottom:12px;">Host: ' + esc(room.hostName) + '</div>' +
              (room.invited
                ? '<a class="rooms-join-btn" href="/room/' + esc(room.id) + '" style="' + btnStyle + '">Join Room</a>'
                : '<button type="button" class="rooms-locked-btn" data-id="' + esc(room.id) + '" style="' + btnStyle + '">Enter room number</button>') +
            '</div>';
          }
          var paused    = room.status === 'paused';
          var liveCount = typeof room.liveCount === 'number' ? room.liveCount : 0;
          var badge = room.visibility === 'private'
            ? '<span class="rooms-badge rooms-badge-private">Private</span>'
            : '<span class="rooms-badge rooms-badge-open">Open</span>';
          var levelLabels = { foundations: 'Apprentice', journeyman: 'Journeyman', scholar: 'Scholar' };
          var levelBadge = '<span style="background:#A0845C;color:#fff;border-radius:4px;padding:2px 8px;font-size:0.75rem;">' +
            (levelLabels[room.studyLevel] || 'Journeyman') + '</span>';
          var pausedBadge = paused
            ? '<span style="background:#7a6040;color:#f5ede0;border-radius:4px;padding:2px 8px;font-size:0.75rem;margin-left:4px;letter-spacing:0.04em;">Paused</span>'
            : '';
          var cardBorder = paused ? 'border:1px solid #b09060;' : 'border:1px solid #c4a882;';
          var joinStyle = paused
            ? 'display:block;width:100%;padding:0.6rem;background:#9a8060;color:#f5ede0;border:none;border-radius:6px;cursor:pointer;font-size:0.95rem;margin-top:0.5rem;text-align:center;text-decoration:none;box-sizing:border-box;'
            : 'display:block;width:100%;padding:0.6rem;background:#5C1A28;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:0.95rem;margin-top:0.5rem;text-align:center;text-decoration:none;box-sizing:border-box;';
          return '<div class="rooms-card" style="background:#f5ede0;' + cardBorder + 'border-radius:10px;padding:1.25rem 1.5rem;margin-bottom:1.25rem;max-width:420px;box-shadow:0 2px 6px rgba(0,0,0,0.08);">' +
            '<div style="display:block;font-size:1.15rem;font-weight:700;margin-bottom:4px;">' + esc(room.name) + '</div>' +
            '<div style="display:block;margin-bottom:4px;">' + badge + ' ' + levelBadge + pausedBadge + '</div>' +
            '<div style="display:block;font-size:0.85rem;color:var(--text-muted);margin-bottom:4px;">Host: ' + esc(room.hostName) + '</div>' +
            '<div style="display:block;font-size:0.85rem;color:var(--text-muted);margin-bottom:12px;">' + liveCount + ' member' + (liveCount !== 1 ? 's' : '') + '</div>' +
            '<a class="rooms-join-btn" href="/room/' + esc(room.id) + '" style="' + joinStyle + '">' + (paused ? 'Paused' : 'Join Room') + '</a>' +
          '</div>';
        }).join('');
        roomsList.insertAdjacentHTML('afterbegin', html);
        roomsList.querySelectorAll('.rooms-locked-btn').forEach(function (b) {
          b.addEventListener('click', function () { openNumberPrompt(b.getAttribute('data-id')); });
        });
      })
      .catch(function () {});
  }

  // ── Entering by room number ────────────────────────────────────────────────
  // POST /api/rooms/enter checks the number (and the wrong-guess limit) on the
  // server. With roomId, the number must be that room's.
  function enterByNumber(number, roomId) {
    return fetch('/api/rooms/enter', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(roomId ? { number: number, roomId: roomId } : { number: number }),
    }).then(function (r) { return r.json(); });
  }

  function openNumberPrompt(roomId) {
    var overlay = document.createElement('div');
    overlay.className = 'invite-confirm-overlay';
    var card = document.createElement('div');
    card.className = 'invite-confirm-card';
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true');
    var msg = document.createElement('p');
    msg.className = 'invite-confirm-msg'; msg.style.marginBottom = '12px';
    msg.textContent = 'This is a private room. Enter the room number the host gave you.';
    var input = document.createElement('input');
    input.type = 'text'; input.className = 'form-input'; input.autocomplete = 'off'; input.maxLength = 20;
    input.setAttribute('aria-label', 'Room number'); input.style.marginBottom = '10px'; input.style.width = '100%';
    var err = document.createElement('p');
    err.setAttribute('role', 'alert'); err.style.cssText = 'display:none;color:#8a2525;font-size:0.9rem;margin:0 0 10px;';
    var row = document.createElement('div'); row.className = 'invite-confirm-actions';
    var cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn-warm invite-confirm-cancel-btn'; cancel.textContent = 'Cancel';
    var go = document.createElement('button'); go.type = 'button'; go.className = 'invite-confirm-delete-btn'; go.textContent = 'Enter';
    row.appendChild(cancel); row.appendChild(go);
    [msg, input, err, row].forEach(function (n) { card.appendChild(n); });
    overlay.appendChild(card); document.body.appendChild(overlay);
    function close() { overlay.remove(); }
    cancel.addEventListener('click', close);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    function submit() {
      var n = input.value.trim();
      if (!n) { input.focus(); return; }
      go.disabled = true;
      enterByNumber(n, roomId).then(function (d) {
        if (d.success) { window.location.href = d.url; return; }
        err.textContent = d.error || 'Not entered.'; err.style.display = 'block'; go.disabled = false;
      }).catch(function (e) { err.textContent = e.message; err.style.display = 'block'; go.disabled = false; });
    }
    go.addEventListener('click', submit);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); if (e.key === 'Escape') close(); });
    input.focus();
  }

  // ── Create Modal ───────────────────────────────────────────────────────────
  document.body.insertAdjacentHTML('beforeend',
    '<div id="roomsCreateModal" style="display:none;position:fixed;inset:0;background:var(--scrim);z-index:9999;align-items:center;justify-content:center;">' +
      '<div style="background:#E8D9B8;border:1px solid #c4a882;border-radius:10px;padding:2rem;max-width:460px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.25);box-sizing:border-box;">' +
        '<h4 style="font-family:Cinzel,serif;color:#5C1A28;font-size:1.2rem;margin:0 0 1.25rem;font-weight:600;">Start a Shared Study</h4>' +

        '<label style="display:block;font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;color:#5C1A28;margin-bottom:0.35rem;">Room Name</label>' +
        '<input type="text" id="roomNameInput" placeholder="e.g. Romans Study – Week 3" maxlength="80" autocomplete="off" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid #c4a882;border-radius:6px;background:#fff;font-size:0.97rem;margin-bottom:1rem;">' +

        '<label style="display:block;font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;color:#5C1A28;margin-bottom:0.35rem;">Study Level</label>' +
        '<select id="roomStudyLevel" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid #c4a882;border-radius:6px;background:#fff;font-size:0.97rem;margin-bottom:1rem;">' +
          '<option value="foundations">Apprentice</option>' +
          '<option value="journeyman">Journeyman</option>' +
          '<option value="scholar">Scholar</option>' +
        '</select>' +

        '<label style="display:block;font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;color:#5C1A28;margin-bottom:0.35rem;">Invite by Email <span style="font-weight:400;opacity:0.7;text-transform:none;">(optional)</span></label>' +
        '<input type="email" id="roomInviteEmail" placeholder="member@example.com" autocomplete="off" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid #c4a882;border-radius:6px;background:#fff;font-size:0.97rem;margin-bottom:1rem;">' +

        '<label style="display:block;font-size:0.82rem;text-transform:uppercase;letter-spacing:0.05em;color:#5C1A28;margin-bottom:0.35rem;">Visibility</label>' +
        '<select id="roomVisibility" style="width:100%;box-sizing:border-box;padding:0.55rem 0.75rem;border:1px solid #c4a882;border-radius:6px;background:#fff;font-size:0.97rem;margin-bottom:1.5rem;">' +
          '<option value="private">Private — Invite Only</option>' +
          '<option value="open">Open — Anyone Can Join</option>' +
        '</select>' +
        '<p id="roomPrivateNote" style="display:none;font-size:0.88rem;color:#5C1A28;line-height:1.5;margin:-0.75rem 0 1.25rem;">' +
          'Only people you invite or give the room number to can enter. Members can see the room\u2019s name and that you are the host. Iron &amp; Ink admins can close the room, but can\u2019t read it unless you invite them.' +
        '</p>' +

        '<p id="roomsCreateError" style="display:none;color:#c05050;font-size:0.88rem;margin:0 0 0.75rem;"></p>' +

        '<div style="display:flex;gap:0.75rem;justify-content:flex-end;">' +
          '<button id="roomsCreateCancel" class="btn-warm">Cancel</button>' +
          '<button id="roomsCreateConfirm" style="background:#5C1A28;color:#fff;border:none;border-radius:6px;padding:0.6rem 1.5rem;font-size:0.95rem;cursor:pointer;font-family:inherit;">Create Room</button>' +
        '</div>' +
      '</div>' +
    '</div>'
  );

  createModal     = document.getElementById('roomsCreateModal');
  createConfirm   = document.getElementById('roomsCreateConfirm');
  createCancel    = document.getElementById('roomsCreateCancel');
  roomNameInput   = document.getElementById('roomNameInput');
  roomInviteEmail = document.getElementById('roomInviteEmail');
  roomVisibility  = document.getElementById('roomVisibility');
  roomStudyLevel  = document.getElementById('roomStudyLevel');
  createError     = document.getElementById('roomsCreateError');
  var privateNote = document.getElementById('roomPrivateNote');
  function syncPrivateNote() { privateNote.style.display = roomVisibility.value === 'private' ? 'block' : 'none'; }
  roomVisibility.addEventListener('change', syncPrivateNote);

  startRoomBtn.addEventListener('click', function () {
    createError.style.display = 'none';
    roomNameInput.value       = '';
    roomInviteEmail.value     = '';
    roomVisibility.value      = 'open';
    syncPrivateNote();
    roomStudyLevel.value      = window.USER_STUDY_LEVEL || 'journeyman';
    createModal.style.display = 'flex';
    roomNameInput.focus();
  });

  createCancel.addEventListener('click', function () {
    createModal.style.display = 'none';
  });

  createModal.addEventListener('mousedown', function (e) {
    if (e.target === createModal) createModal.style.display = 'none';
  });

  createConfirm.addEventListener('click', function () {
    var name        = roomNameInput.value.trim();
    var inviteEmail = roomInviteEmail.value.trim();
    var visibility  = roomVisibility.value;

    if (!name) {
      createError.textContent   = 'Please enter a room name.';
      createError.style.display = 'block';
      roomNameInput.focus();
      return;
    }

    createConfirm.disabled    = true;
    createError.style.display = 'none';

    fetch('/api/rooms/create', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ name: name, visibility: visibility, inviteEmail: inviteEmail, studyLevel: roomStudyLevel.value }),
    })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.success) {
        window.location.href = '/room/' + (data.id || data.code);
      } else {
        createError.textContent   = data.error || 'Failed to create room.';
        createError.style.display = 'block';
        createConfirm.disabled    = false;
      }
    })
    .catch(function (err) {
      showToast('Error: ' + err.message, true);
      createConfirm.disabled = false;
    });
  });

  // ── Style Start button ─────────────────────────────────────────────────────
  if (startRoomBtn) {
    startRoomBtn.style.cssText = 'display:block;background:#5C1A28;color:#fff;border:none;border-radius:8px;padding:0.75rem 1.75rem;font-size:1rem;cursor:pointer;margin-bottom:1.25rem;';
  }

  // ── Join with Code ─────────────────────────────────────────────────────────
  if (startRoomBtn) {
    startRoomBtn.insertAdjacentHTML('afterend',
      '<div style="display:flex;gap:0.75rem;align-items:center;margin-bottom:1.5rem;max-width:420px;">' +
        '<input type="text" id="joinCodeInput" placeholder="Enter room code" maxlength="20" autocomplete="off" style="flex:1;padding:0.6rem 0.75rem;border:1px solid #c4a882;border-radius:6px;font-size:0.95rem;">' +
        '<button id="joinCodeBtn" style="background:#5C1A28;color:#fff;border:none;border-radius:6px;padding:0.6rem 1.25rem;font-size:0.95rem;cursor:pointer;white-space:nowrap;">Join Room</button>' +
      '</div>'
    );
    joinCodeInput = document.getElementById('joinCodeInput');
    joinCodeBtn   = document.getElementById('joinCodeBtn');
  }

  if (joinCodeBtn) {
    // Join with code: checked on the server (wrong numbers count towards the
    // limit); the message says what went wrong.
    joinCodeBtn.addEventListener('click', function () {
      var code = joinCodeInput.value.trim();
      if (!code) {
        showToast('Please enter a room code.', true);
        joinCodeInput.focus();
        return;
      }
      joinCodeBtn.disabled = true;
      enterByNumber(code).then(function (d) {
        if (d.success) { window.location.href = d.url; return; }
        joinCodeBtn.disabled = false;
        showToast(d.error || 'Could not join.', true);
      }).catch(function (e) { joinCodeBtn.disabled = false; showToast('Error: ' + e.message, true); });
    });
  }

  if (joinCodeInput) {
    joinCodeInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && joinCodeBtn) joinCodeBtn.click();
    });
  }

  // ── Init ───────────────────────────────────────────────────────────────────
  loadNotifications();
  loadRooms();

}());
