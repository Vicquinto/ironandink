(function () {
  'use strict';

  var currentStudy      = null;
  var roomCode          = window.ROOM_CODE;
  var isHost            = !!(window.CURRENT_USER && window.CURRENT_USER.email === window.ROOM_HOST);
  // Only the host holds controls inside a room. An admin who is not the host is
  // treated as an ordinary member here — including being redirected out when the
  // room is paused — because admins pause, resume and delete rooms from the
  // Admin panel's Live Rooms tab instead. The server still authorises those
  // actions for host || admin; only this UI surface narrowed.
  var canControl        = isHost;
  // Chat moderation (per-message delete) follows the server's room-action rule:
  // host OR admin. window.IS_ADMIN is injected by the room page before this loads.
  var canModerate       = isHost || !!window.IS_ADMIN;

  console.log('isHost: ' + isHost);

  var roomLoading       = document.getElementById('roomLoading');
  var guideArea         = document.getElementById('roomGuideArea');
  var guideTitle        = document.getElementById('roomGuideTitle');
  var guideBadge        = document.getElementById('roomGuideBadge');
  var guideBody         = document.getElementById('roomGuideBody');
  var guideAuthor       = document.getElementById('roomGuideAuthor');
  var saveBtn           = document.getElementById('roomSaveBtn');
  var membersLabel      = document.getElementById('roomMembersLabel');
  var chatInput         = document.getElementById('roomChatInput');
  var chatBtn           = document.getElementById('roomChatBtn');
  var chatMessages      = document.getElementById('roomChatMessages');
  var fontDecBtn        = document.getElementById('roomFontDecBtn');
  var fontResetBtn      = document.getElementById('roomFontResetBtn');
  var fontIncBtn        = document.getElementById('roomFontIncBtn');
  var loadLibraryBtn    = document.getElementById('roomLoadLibraryBtn');
  var libraryPanel      = document.getElementById('roomLibraryPanel');
  var loadCommunityBtn  = document.getElementById('roomLoadCommunityBtn');
  var communityPanel    = document.getElementById('roomCommunityPanel');
  var roomExitBtn       = document.getElementById('roomExitBtn');
  var roomPauseBtn      = document.getElementById('roomPauseBtn');
  var roomNewStudyBtn   = document.getElementById('roomNewStudyBtn');
  var roomDeleteBtn     = document.getElementById('roomDeleteBtn');

  // ── Font size control ─────────────────────────────────────────────────────
  var FONT_DEFAULT  = 16;
  var FONT_MIN      = 12;
  var FONT_MAX      = 28;
  var FONT_STEP     = 2;
  var roomFontSize  = parseInt(localStorage.getItem('ironink_room_font_size'), 10) || FONT_DEFAULT;

  function applyRoomFontSize(size) {
    roomFontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, size));
    if (guideBody) guideBody.style.fontSize = roomFontSize + 'px';
    localStorage.setItem('ironink_room_font_size', roomFontSize);
  }

  applyRoomFontSize(roomFontSize);

  if (fontDecBtn) {
    fontDecBtn.addEventListener('click',   function () { applyRoomFontSize(roomFontSize - FONT_STEP); });
    fontResetBtn.addEventListener('click', function () { applyRoomFontSize(FONT_DEFAULT); });
    fontIncBtn.addEventListener('click',   function () { applyRoomFontSize(roomFontSize + FONT_STEP); });
  }

  // ── Socket.io ──────────────────────────────────────────────────────────────
  var socket = io();
  window.roomSocket = socket;
  window.isHost     = isHost;

  function joinRoom() {
    socket.emit('join-room', {
      roomCode: roomCode,
      name:     window.CURRENT_USER ? window.CURRENT_USER.name : '',
      userId:   window.CURRENT_USER ? window.CURRENT_USER.id : '',
    });
  }

  joinRoom();

  socket.on('connect', function () {
    joinRoom();
  });

  socket.on('room-study-result', function (data) {
    displayStudy(data);
  });

  socket.on('room-closed', function () {
    showToast('The host has ended this study. Redirecting…');
    setTimeout(function () { window.location.href = '/rooms'; }, 1800);
  });

  socket.on('room-topic-update', function (data) {
    var topicEl = document.getElementById('roomCurrentTopic');
    if (topicEl && data.topic) topicEl.textContent = 'Currently studying: ' + data.topic;
  });


  // Live occupancy: the server recomputes from the adapter room and pushes this
  // on every join and leave. Drives both the count and the "In this room" list.
  socket.on('room-presence', function (data) {
    renderPresence(data && data.occupants);
  });

  socket.on('room-member-joined', function (data) {
    // The list itself refreshes via 'room-presence'; this handler only owns the
    // arrival toast + chime.
    var joinerName = (data && data.name) ? data.name : 'A new member';
    showToast(joinerName + ' joined the room.');
    playJoinChime();
  });

  socket.on('room-paused', function () {
    if (canControl) {
      if (roomPauseBtn) {
        roomPauseBtn.textContent = 'Resume Room';
        roomPauseBtn.disabled    = false;
      }
      showToast('Room paused — members have been redirected.');
    } else {
      showToast('Host has paused this room. Redirecting…');
      setTimeout(function () { window.location.href = '/rooms'; }, 2000);
    }
  });

  socket.on('room-resumed', function () {
    if (!canControl) window.location.reload();
  });

  socket.on('room-clear-study', function () {
    clearStudy();
  });

  // The server refused something (for now only: "This room is paused.").
  // Shown once even when the live event and the saved copy are both refused.
  var lastRefusal = { msg: '', at: 0 };
  function showRefusal(msg) {
    if (!msg) return;
    var now = Date.now();
    if (msg === lastRefusal.msg && now - lastRefusal.at < 2000) return;
    lastRefusal = { msg: msg, at: now };
    showToast(msg, true);
  }
  function reportRefusal(r) {
    if (r && !r.ok) r.json().then(function (d) { if (d && d.error) showRefusal(d.error); }).catch(function () {});
  }
  socket.on('room-error', function (data) { showRefusal(data && data.error); });

  // The host removed this member or withdrew their invitation: leave the room.
  socket.on('room-removed', function () {
    showToast('The host has removed you from this room.');
    setTimeout(function () { window.location.href = '/rooms'; }, 1800);
  });

  socket.on('room-chat-message', function (data) {
    appendChatMessage(data.senderName, data.message, data.id);
  });

  socket.on('room-tooltip-broadcast', function (data) {
    renderTooltipCard(data);
  });

  // A message/card was deleted somewhere; drop it from this member's chat too.
  // Entries are tagged with data-chat-id, so we match by id. A no-op if the node
  // isn't present (e.g. the deleter, who already removed it optimistically).
  socket.on('room-chat-deleted', function (data) {
    if (!data || !data.id || !chatMessages) return;
    var node = chatMessages.querySelector('[data-chat-id="' + data.id + '"]');
    if (node) node.remove();
  });

  // Parchment-card renderer for a shared tooltip result. Called both live (from
  // the socket event above) and on join (from the ROOM_CHAT replay below), so a
  // replayed card renders identically to a live one. `data` carries
  // { type, term, response, id } — the shape the socket event delivers.
  function renderTooltipCard(data) {
    if (!chatMessages) return;
    var div = document.createElement('div');
    div.className = 'room-chat-entry';
    div.style.cssText = 'background:#f0e6c8;border-left:4px solid #5C1A28;border-radius:4px;padding:0.5rem 0.75rem;margin:0.25rem 0;font-size:0.875rem;';
    if (data.id) div.setAttribute('data-chat-id', data.id);
    div.innerHTML =
      '<div style="font-weight:700;color:#5C1A28;margin-bottom:0.25rem;display:flex;align-items:baseline;gap:0.4rem;">' +
        '<span style="flex:1;min-width:0;">' + escHtml(data.type) + ': ' + escHtml(data.term) + '</span>' +
        chatDelBtn(data.id) +
      '</div>' +
      '<div>' + renderMarkdown(data.response) + '</div>';
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  // ── Live occupancy (count + "In this room" list) ────────────────────────────
  // Both are driven by the server's 'room-presence' event, which the server
  // recomputes from the Socket.IO adapter room and pushes on every join AND
  // leave. The count and the list therefore always reflect who is socket-
  // connected right now — no fire-once fetch, no stale persisted roster. (The
  // persisted room.members roster and its /members endpoint remain, unused here.)
  function renderPresence(occupants) {
    occupants = occupants || [];
    if (membersLabel) {
      membersLabel.textContent = occupants.length + ' member' + (occupants.length !== 1 ? 's' : '');
    }
    var container = document.getElementById('roomMembersBadges');
    if (container) {
      container.innerHTML = ' ' + occupants.map(function (m) {
        return '<span style="background:#f5ede0;border:1px solid #c4a882;border-radius:12px;padding:2px 10px;font-size:0.8rem;margin-right:4px;display:inline-block;">' +
          (m.isHost ? '&#9679; ' : '') + escHtml(m.name || 'Guest') +
        '</span>';
      }).join('');
    }
  }

  // ── Load from Library ──────────────────────────────────────────────────────
  function loadLibraryPanel() {
    if (!libraryPanel) return;
    if (communityPanel) communityPanel.style.display = 'none';   // panels are mutually exclusive
    libraryPanel.innerHTML = '<p style="font-size:0.9rem;color:var(--text-muted);">Loading…</p>';
    libraryPanel.style.display = 'block';

    fetch('/api/library')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var studies = (data.success && data.studies) ? data.studies : [];
        if (!studies.length) {
          libraryPanel.innerHTML = '<p style="font-size:0.9rem;color:var(--text-muted);">No saved studies yet.</p>';
          return;
        }

        var studyMap = {};
        studies.forEach(function (s) { studyMap[s.id] = s; });

        libraryPanel.innerHTML =
          '<p style="font-size:0.85rem;color:#5C1A28;font-weight:600;margin:0 0 0.75rem;">Select a study to load into the room</p>' +
          studies.map(function (s) {
            // A copy of a study shared privately can't be loaded: the reason instead.
            var why  = window.privateCopyText(s);
            var date = new Date(s.savedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
            return '<div class="' + (why ? 'room-lib-private' : 'room-lib-card') + '" data-id="' + escHtml(s.id) + '" style="background:#fff;border:1px solid #c4a882;border-radius:8px;padding:0.75rem 1rem;margin-bottom:0.5rem;' + (why ? '' : 'cursor:pointer;') + '">' +
              '<span style="font-weight:600;font-size:1rem;color:#3a2a1a;display:block;margin-bottom:0.25rem;">' + escHtml(s.topic) + '</span>' +
              '<span style="font-size:0.8rem;color:#6B4226;">' + date + '</span>' +
              (why ? '<p class="private-copy-note">' + escHtml(why) + '</p>' : '') +
            '</div>';
          }).join('');

        libraryPanel.querySelectorAll('.room-lib-card').forEach(function (card) {
          card.addEventListener('mouseenter', function () { card.style.background = '#f5ede0'; });
          card.addEventListener('mouseleave', function () { card.style.background = '#fff'; });
          card.addEventListener('click', function () {
            var study = studyMap[card.dataset.id];
            if (!study) return;
            var studyData = { topic: study.topic, content: study.content, translation: study.translation || 'ASV', success: true };
            displayStudy(studyData);
            socket.emit('room-study-result', { roomCode: roomCode, data: studyData });
            fetch('/api/rooms/' + encodeURIComponent(roomCode) + '/save-study', {
              method:  'POST',
              headers: { 'Content-Type': 'application/json' },
              body:    JSON.stringify({ topic: study.topic, content: study.content, translation: study.translation || 'ASV' }),
            }).then(reportRefusal).catch(function () {});
            libraryPanel.style.display = 'none';
          });
        });
      })
      .catch(function () {
        libraryPanel.innerHTML = '<p style="font-size:0.9rem;color:#c05050;">Failed to load library.</p>';
      });
  }

  // ── Load from Community ─────────────────────────────────────────────────────
  // Mirrors loadLibraryPanel, but sources studies shared by OTHER members and
  // attributes the original author. The feed (/api/community/studies) already
  // returns full content + authorName; we do not touch that endpoint (it also
  // feeds the public Community board), so the host's own shared studies are
  // filtered out here, client-side, by comparing against the current user id.
  function loadCommunityPanel() {
    if (!communityPanel) return;
    if (libraryPanel) libraryPanel.style.display = 'none';   // panels are mutually exclusive
    communityPanel.innerHTML = '<p style="font-size:0.9rem;color:var(--text-muted);">Loading…</p>';
    communityPanel.style.display = 'block';

    fetch('/api/community/studies')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        // Show everything shared to Community — the panel means exactly its
        // label. The host's own shared studies appear here too (attributed like
        // any other); the overlap with Load-from-Library is harmless since both
        // produce the same snapshot.
        var studies = (data.success && data.studies) ? data.studies : [];
        if (!studies.length) {
          communityPanel.innerHTML = '<p style="font-size:0.9rem;color:var(--text-muted);">No community studies shared yet.</p>';
          return;
        }

        var studyMap = {};
        studies.forEach(function (s) { studyMap[s.id] = s; });

        communityPanel.innerHTML =
          '<p style="font-size:0.85rem;color:#5C1A28;font-weight:600;margin:0 0 0.75rem;">Select a community study to load into the room</p>' +
          studies.map(function (s) {
            var date = s.sharedAt ? new Date(s.sharedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
            return '<div class="room-comm-card" data-id="' + escHtml(s.id) + '" style="background:#fff;border:1px solid #c4a882;border-radius:8px;padding:0.75rem 1rem;margin-bottom:0.5rem;cursor:pointer;">' +
              '<span style="font-weight:600;font-size:1rem;color:#3a2a1a;display:block;margin-bottom:0.25rem;">' + escHtml(s.topic) + '</span>' +
              '<span style="font-size:0.8rem;color:#6B4226;">Shared by ' + escHtml(s.authorName || 'Unknown') + (date ? ' &middot; ' + date : '') + '</span>' +
            '</div>';
          }).join('');

        communityPanel.querySelectorAll('.room-comm-card').forEach(function (card) {
          card.addEventListener('mouseenter', function () { card.style.background = '#f5ede0'; });
          card.addEventListener('mouseleave', function () { card.style.background = '#fff'; });
          card.addEventListener('click', function () {
            var study = studyMap[card.dataset.id];
            if (!study) return;
            // Same path as a library load, plus author for attribution.
            var studyData = { topic: study.topic, content: study.content, translation: study.translation || 'ASV', author: study.authorName || 'Unknown', success: true };
            displayStudy(studyData);
            socket.emit('room-study-result', { roomCode: roomCode, data: studyData });
            fetch('/api/rooms/' + encodeURIComponent(roomCode) + '/save-study', {
              method:  'POST',
              headers: { 'Content-Type': 'application/json' },
              body:    JSON.stringify({ topic: study.topic, content: study.content, translation: study.translation || 'ASV', author: study.authorName || 'Unknown' }),
            }).then(reportRefusal).catch(function () {});
            communityPanel.style.display = 'none';
          });
        });
      })
      .catch(function () {
        communityPanel.innerHTML = '<p style="font-size:0.9rem;color:#c05050;">Failed to load community studies.</p>';
      });
  }

  // ── Display Study ──────────────────────────────────────────────────────────
  function displayStudy(data) {
    currentStudy = data;
    if (saveBtn) { saveBtn.textContent = 'Save to My Library'; saveBtn.disabled = false; }
    if (guideTitle)      guideTitle.textContent  = data.topic || '';
    if (guideBadge)      guideBadge.textContent  = data.translation || 'ASV';
    if (guideBody)       guideBody.innerHTML     = renderMarkdown(data.content || '');
    // Attribution shows only for community-loaded studies (author present).
    // Library loads carry no author, so the line stays hidden — as before.
    if (guideAuthor) {
      if (data.author) {
        guideAuthor.textContent   = 'Shared by ' + data.author;
        guideAuthor.style.display = 'block';
      } else {
        guideAuthor.textContent   = '';
        guideAuthor.style.display = 'none';
      }
    }
    if (roomLoading)     roomLoading.style.display   = 'none';
    if (guideArea)       guideArea.style.display     = 'block';

    var topicEl = document.getElementById('roomCurrentTopic');
    if (topicEl && data.topic) topicEl.textContent = 'Currently studying: ' + data.topic;

    socket.emit('room-topic-update', { roomCode: roomCode, topic: data.topic });
  }

  // ── Clear Study ────────────────────────────────────────────────────────────
  function clearStudy() {
    currentStudy = null;
    if (guideTitle)  guideTitle.textContent  = '';
    if (guideBadge)  guideBadge.textContent  = '';
    if (guideBody)   guideBody.innerHTML     = '';
    if (guideArea)   guideArea.style.display = 'none';
    var topicEl = document.getElementById('roomCurrentTopic');
    if (topicEl) topicEl.textContent = '';
  }

  // ── Save to Library ────────────────────────────────────────────────────────
  // The server saves a room's study once for each member. The button says when it is
  // saved but can still be pressed: a member who deletes their copy can save it again.
  if (saveBtn) {
    saveBtn.addEventListener('click', async function () {
      if (!currentStudy) return;
      var study = currentStudy;
      saveBtn.disabled = true;
      try {
        var res  = await fetch('/api/library/save', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            topic:       study.topic,
            content:     study.content,
            translation: study.translation,
            tags:        '',
            rating:      0,
            createdAt:   new Date().toISOString(),
            fromRoom:    true,
          }),
        });
        var data = await res.json();
        if (data.success) {
          if (study === currentStudy) saveBtn.textContent = 'Saved to Library ✓';
          showToast(!data.already ? 'Saved to Library.'
            : data.kept ? 'You already have this study, in Admin > Start here.'
            : data.study && data.study.archived === true ? 'This study is already in your Library, under Archived.'
            : 'This study is already in your Library.');
        } else {
          showToast('Error: ' + (data.error || 'Save failed.'), true);
        }
      } catch (err) {
        showToast('Error: ' + err.message, true);
      } finally {
        if (study === currentStudy) saveBtn.disabled = false;
      }
    });
  }

  // ── Exit Room ─────────────────────────────────────────────────────────────
  if (roomExitBtn) {
    roomExitBtn.addEventListener('click', function () {
      socket.disconnect();
      window.location.href = '/rooms';
    });
  }

  // ── Pause / Resume Room ───────────────────────────────────────────────────
  if (roomPauseBtn) {
    roomPauseBtn.addEventListener('click', function () {
      var resuming = roomPauseBtn.textContent.trim() === 'Resume Room';
      var endpoint = resuming ? 'resume' : 'pause';
      roomPauseBtn.disabled = true;

      fetch('/api/rooms/' + encodeURIComponent(roomCode) + '/' + endpoint, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
      })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.success) throw new Error(data.error || 'Request failed.');
        if (resuming) {
          roomPauseBtn.textContent = 'Pause Room';
          roomPauseBtn.disabled    = false;
          showToast('Room resumed.');
        }
        // Pause: 'room-paused' socket event updates button state and re-enables
      })
      .catch(function (err) {
        showToast('Error: ' + err.message, true);
        roomPauseBtn.disabled = false;
      });
    });
  }

  // ── Delete Room ─────────────────────────────────────────────────────────────
  // Wired at module top level (NOT inside the host-only block) so a non-host
  // admin — for whom the server also renders this button (isHost || isAdmin) —
  // gets a live button too. The server enforces the same permission on DELETE.
  if (roomDeleteBtn) {
    roomDeleteBtn.addEventListener('click', function () {
      showConfirm('Delete this room? This cannot be undone.', 'Delete Room', function () {
        fetch('/api/rooms/' + encodeURIComponent(roomCode), { method: 'DELETE' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data && data.success) {
              window.location.href = '/rooms';
            } else {
              showToast('Error: ' + ((data && data.error) || 'Could not delete room.'), true);
            }
          })
          .catch(function (err) {
            showToast('Error: ' + (err && err.message ? err.message : 'Could not delete room.'), true);
          });
      });
    });
  }

  // ── Chat ──────────────────────────────────────────────────────────────────
  // Stable id, same scheme/charset as the server's makeChatId. Generated on the
  // client so the sender's optimistic echo, the live relay to others, and the
  // persisted record all share one id — the handle deletion targets.
  function makeChatId() {
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // Small × delete affordance. Rendered only for host/admin, and only when the
  // entry has an id (legacy id-less records can't be targeted). Everyone else,
  // and legacy records, get ''.
  function chatDelBtn(id) {
    if (!canModerate || !id) return '';
    return '<button class="room-chat-del-btn" title="Delete" aria-label="Delete message">&times;</button>';
  }

  function sendChat() {
    if (!chatInput) return;
    var msg = chatInput.value.trim();
    if (!msg) return;
    var senderName = window.CURRENT_USER ? window.CURRENT_USER.name : 'Anonymous';
    var id = makeChatId();

    appendChatMessage(senderName, msg, id);
    chatInput.value = '';

    socket.emit('room-chat', { roomCode: roomCode, message: msg, senderName: senderName, id: id });

    fetch('/api/rooms/' + encodeURIComponent(roomCode) + '/chat', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ senderName: senderName, message: msg, id: id }),
    }).then(reportRefusal).catch(function () {});
  }

  function appendChatMessage(sender, message, id) {
    if (!chatMessages) return;
    var div = document.createElement('div');
    div.className = 'room-chat-entry';
    div.style.cssText = 'padding:0.25rem 0;font-size:0.9rem;border-bottom:1px solid #e8d9b8;display:flex;align-items:baseline;gap:0.4rem;';
    if (id) div.setAttribute('data-chat-id', id);
    div.innerHTML =
      '<span style="flex:1;min-width:0;"><strong>' + escHtml(sender) + '</strong>: ' + escHtml(message) + '</span>' +
      chatDelBtn(id);
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  // Optimistically remove the entry, then call the endpoint. On failure, put the
  // node back where it was and surface a brief error so the UI never drifts from
  // the server. On success the server also broadcasts room-chat-deleted; by then
  // the node is already gone here, so that broadcast is a harmless no-op.
  function deleteChatEntry(id, node) {
    var parent = node.parentNode;
    var next   = node.nextSibling;
    node.remove();

    fetch('/api/rooms/' + encodeURIComponent(roomCode) + '/chat/' + encodeURIComponent(id), {
      method: 'DELETE',
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok || !body.success) {
            throw new Error((body && body.error) || 'Delete failed.');
          }
        });
      })
      .catch(function (err) {
        if (parent) parent.insertBefore(node, next);
        showToast('Could not delete message: ' + (err && err.message ? err.message : 'error'), true);
      });
  }

  // Delegated so it covers live and replayed entries alike, without per-entry
  // listeners. Reads the id from the entry's data-chat-id.
  if (chatMessages) {
    chatMessages.addEventListener('click', function (e) {
      var btn = e.target.closest('.room-chat-del-btn');
      if (!btn) return;
      var entry = btn.closest('[data-chat-id]');
      if (!entry) return;
      deleteChatEntry(entry.getAttribute('data-chat-id'), entry);
    });
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  if (chatBtn) {
    chatBtn.addEventListener('click', sendChat);
  }

  if (chatInput) {
    chatInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') sendChat();
    });
  }

  // ── Markdown renderer ──────────────────────────────────────────────────────
  // renderMarkdown is now the shared global from /js/render-markdown.js, which
  // is loaded before this script. Do not redefine it locally — edit the shared
  // module so this view renders identically to the study and library views.

  // ── Join chime ─────────────────────────────────────────────────────────────
  function playJoinChime() {
    try {
      var Ctx  = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx  = new Ctx();
      var osc  = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      // Soft two-note ascending chime: C5 → E5
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.13);
      gain.gain.setValueAtTime(0, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0.11, ctx.currentTime + 0.02);
      gain.gain.setValueAtTime(0.11, ctx.currentTime + 0.13);
      gain.gain.linearRampToValueAtTime(0.09, ctx.currentTime + 0.15);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.75);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.75);
      setTimeout(function () { try { ctx.close(); } catch (e) {} }, 900);
    } catch (e) {}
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
    }, 2800);
  }

  // ── Host-only UI ──────────────────────────────────────────────────────────
  if (isHost) {
    if (loadLibraryBtn) {
      loadLibraryBtn.addEventListener('click', function () {
        if (libraryPanel && libraryPanel.style.display !== 'none') {
          libraryPanel.style.display = 'none';
          return;
        }
        loadLibraryPanel();
      });
    }

    if (loadCommunityBtn) {
      loadCommunityBtn.addEventListener('click', function () {
        if (communityPanel && communityPanel.style.display !== 'none') {
          communityPanel.style.display = 'none';
          return;
        }
        loadCommunityPanel();
      });
    }

    // ── Clear Study modal ──────────────────────────────────────────────────
    if (roomNewStudyBtn) {
      var newStudyModal = document.createElement('div');
      newStudyModal.style.cssText = 'display:none;position:fixed;inset:0;background:var(--scrim);z-index:9999;align-items:center;justify-content:center;';
      newStudyModal.innerHTML =
        '<div style="background:#E8D9B8;border:1px solid #5C1A28;border-radius:8px;padding:2rem 2.25rem;max-width:380px;width:90%;font-family:\'EB Garamond\',Georgia,serif;box-shadow:0 8px 32px rgba(0,0,0,0.35);">' +
          '<h4 style="margin:0 0 0.75rem;color:#5C1A28;font-size:1.15rem;font-weight:600;">Clear Study</h4>' +
          '<p style="margin:0 0 1.5rem;color:#3a2a1a;font-size:0.97rem;line-height:1.55;">Clear the current study content? The room stays open, and you can load another study from your Library.</p>' +
          '<div style="display:flex;gap:0.75rem;justify-content:flex-end;">' +
            '<button class="btn-warm" id="newStudyModalCancel">Cancel</button>' +
            '<button id="newStudyModalConfirm" style="background:#5C1A28;color:#fff;border:none;border-radius:4px;padding:6px 16px;font-size:0.9rem;font-family:inherit;cursor:pointer;">Clear &amp; Continue</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(newStudyModal);

      var newStudyCancel  = newStudyModal.querySelector('#newStudyModalCancel');
      var newStudyConfirm = newStudyModal.querySelector('#newStudyModalConfirm');

      newStudyCancel.addEventListener('click', function () {
        newStudyModal.style.display = 'none';
      });
      newStudyModal.addEventListener('click', function (e) {
        if (e.target === newStudyModal) newStudyModal.style.display = 'none';
      });
      newStudyConfirm.addEventListener('click', function () {
        clearStudy();
        socket.emit('room-clear-study', { roomCode: roomCode });
        fetch('/api/rooms/' + encodeURIComponent(roomCode) + '/study', { method: 'DELETE' })
          .then(reportRefusal).catch(function () {});
        newStudyModal.style.display = 'none';
      });

      roomNewStudyBtn.addEventListener('click', function () {
        newStudyModal.style.display = 'flex';
      });
    }
  }

  // ── Init ───────────────────────────────────────────────────────────────────
  // Occupancy populates itself: joinRoom() (above) emits 'join-room', the server
  // replies with a 'room-presence' broadcast, and the handler fills the count and
  // the list. Nothing to fetch here.

  if (window.ROOM_STUDY && window.ROOM_STUDY.content) {
    displayStudy(window.ROOM_STUDY);
  }

  if (window.ROOM_CHAT && window.ROOM_CHAT.length) {
    window.ROOM_CHAT.forEach(function (m) {
      // Branch on record type. Legacy records written before shared results were
      // persisted have no `type` field — treat them as typed messages so existing
      // rooms replay exactly as before.
      if (m && m.type === 'tooltip') {
        renderTooltipCard({ type: m.broadcastType, term: m.term, response: m.response, id: m.id });
      } else {
        appendChatMessage(m.senderName, m.message, m.id);
      }
    });
  }

}());
