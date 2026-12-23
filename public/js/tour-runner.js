/**
 * Shows the guided tours (public/js/tours.js) with Shepherd.js.
 *
 * window.__tour (routes/layout.js) is null on a page without a tour, or
 *   { page, start }   start: it may begin by itself on this visit
 *                     (decided on the server, lib/tour-pages.js).
 *
 * Tours are an extra. Anything that goes wrong here takes the tour off the
 * page and leaves the page working: every entry point runs through safely().
 */

import Shepherd from '/js/shepherd.mjs';
import { TOURS } from '/js/tours.js?v=17';

const TOUR = window.__tour || null;
// Phones, and tablets: anything narrow, or worked mainly by touch.
const SMALL = window.matchMedia('(max-width: 768px), (pointer: coarse)').matches;
const STEPS = TOUR && TOURS[TOUR.page] ? (SMALL ? TOURS[TOUR.page].phone : TOURS[TOUR.page].computer) : null;

let current = null;   // the tour now showing: { tour, end }

function safely(fn) {
  return function () {
    try {
      const r = fn.apply(this, arguments);
      if (r && r.catch) r.catch(giveUp);
      return r;
    } catch (err) { giveUp(err); }
  };
}

// Something failed: nothing of the tour may stay behind and block the page.
function giveUp(err) {
  console.error('[tour]', err);
  try { if (current) current.end(); } catch (_) { /* removed below */ }
  current = null;
  document.querySelectorAll('.shepherd-element, .shepherd-modal-overlay-container, .tour-frame').forEach((el) => el.remove());
}

// ── What is showing ──────────────────────────────────────────────────────────
function isShowing(el) {
  return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}
function targetOf(step) {
  return [].concat(step.target).map((s) => document.querySelector(s)).find(isShowing) || null;
}
// What a step points at now: its target, and the neighbour it runs through to.
function partsOf(def) {
  const from = targetOf(def);
  const to = from && def.through ? targetOf({ target: def.through }) : null;
  return [from, to].filter(Boolean);
}
// The box around all of them, never past the screen's edge: that would widen the page.
function around(parts) {
  const r = parts.map((p) => p.getBoundingClientRect());
  const left = Math.min(...r.map((q) => q.left)), top = Math.min(...r.map((q) => q.top));
  const right = Math.min(document.documentElement.clientWidth, Math.max(...r.map((q) => q.right)));
  return { left, top, width: right - left, height: Math.max(...r.map((q) => q.bottom)) - top };
}
// An open menu, dialog or floating panel: a tour never starts on top of one.
const LAYERS = '[role="dialog"], [aria-modal="true"], [class*="overlay"], [class*="modal"], [class*="popup"], ' +
  '.sidebar-backdrop, .unified-convo-panel, .ask-ai-panel, .dm-widget, .notepad-widget';
function somethingIsOpen() {
  return Array.from(document.querySelectorAll(LAYERS)).some((el) =>
    !el.closest('.shepherd-element, .shepherd-modal-overlay-container') &&
    isShowing(el) && getComputedStyle(el).position === 'fixed');
}

// ── Seen ─────────────────────────────────────────────────────────────────────
// Saved to the member's account as soon as the first step shows, so leaving
// partway doesn't bring the tour back. If that fails, this browser remembers,
// and the save is tried again on the next visit.
const UNSAVED_KEY = TOUR ? 'ironink_tour_seen_' + (window.__currentUserId || '') + '_' + TOUR.page : '';
function remembered() { try { return localStorage.getItem(UNSAVED_KEY) === '1'; } catch (_) { return false; } }
function remember(on) {
  try { if (on) localStorage.setItem(UNSAVED_KEY, '1'); else localStorage.removeItem(UNSAVED_KEY); } catch (_) { /* no storage */ }
}
async function markSeen() {
  remember(true);
  try {
    const r = await fetch('/api/tour-seen', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: TOUR.page }),
    });
    if (r.ok && (await r.json()).success) remember(false);
  } catch (_) { /* remembered in this browser */ }
}

// ── The tour ─────────────────────────────────────────────────────────────────
function startTour() {
  if (current) return;
  const steps = STEPS.map((def) => ({ def, parts: [], el: null })).filter((s) => targetOf(s.def));
  if (!steps.length) return;

  const tour = new Shepherd.Tour({
    useModalOverlay: true,
    keyboardNavigation: false,   // the arrow keys belong to the box being pointed at
    defaultStepOptions: { cancelIcon: { enabled: true, label: 'Skip tour' } },
  });

  let over = false;
  const cleanUp = [];
  const finished = () => {
    if (over) return;
    over = true;
    current = null;
    cleanUp.forEach((f) => f());
  };
  const end = () => { if (!over) tour.cancel(); };
  current = { tour, end };
  tour.on('complete', finished);
  tour.on('cancel', finished);

  // Escape closes it wherever the keyboard is.
  const onKey = safely((e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(); } });
  document.addEventListener('keydown', onKey, true);
  cleanUp.push(() => document.removeEventListener('keydown', onKey, true));

  // Room below a short page, so each target can be scrolled clear of the box.
  if (SMALL) {
    document.body.classList.add('tour-room');
    cleanUp.push(() => document.body.classList.remove('tour-room'));
  }

  // Using the thing pointed at ends the tour, so whatever it opens is never
  // left under the tour's shade.
  const watched = new Set();
  const used = safely((e) => {
    if (over) return;
    const now = steps.find((s, i) => tour.getCurrentStep() === tour.steps[i]);
    if (!now || !now.parts.some((p) => p.contains(e.target))) return;
    const field = e.target.closest && e.target.closest('input, textarea, select');
    end();
    if (field) field.focus({ preventScroll: true });   // the tour hands focus back to where it was
  });
  cleanUp.push(() => watched.forEach((p) => ['click', 'input'].forEach((type) => p.removeEventListener(type, used))));

  // Finds what a step points at, each time it shows. Two neighbours share one
  // highlight: an empty frame laid around them, which clicks pass through.
  const aim = (s) => {
    const parts = partsOf(s.def);
    if (!parts.length) return s.el;
    s.parts = parts;
    parts.filter((p) => !watched.has(p)).forEach((p) => {
      watched.add(p);
      ['click', 'input'].forEach((type) => p.addEventListener(type, used));
    });
    if (parts.length === 1) return (s.el = parts[0]);
    if (!s.frame) {
      s.frame = document.createElement('div');
      s.frame.className = 'tour-frame';
      document.body.appendChild(s.frame);
      cleanUp.push(() => s.frame.remove());
    }
    const box = around(parts);
    Object.assign(s.frame.style, {
      left: box.left + window.scrollX + 'px', top: box.top + window.scrollY + 'px',
      width: box.width + 'px', height: box.height + 'px',
    });
    return (s.el = s.frame);
  };

  steps.forEach((s, i) => {
    const def = s.def;
    const last = i === steps.length - 1;
    const text = document.createElement('div');
    text.textContent = (i === 0 && def.ifFirst ? def.ifFirst + ' ' : '') + def.text;
    const buttons = [{ text: 'Skip tour', classes: 'shepherd-btn-skip', action: safely(end) }];
    if (i > 0) buttons.push({ text: 'Back', classes: 'shepherd-btn-back', action: safely(() => tour.back()) });
    buttons.push(last
      ? { text: 'Got it', classes: 'shepherd-btn-finish', action: safely(() => tour.complete()) }
      : { text: 'Next', classes: 'shepherd-btn-next', action: safely(() => tour.next()) });

    tour.addStep({
      id: 'tour-' + i, title: def.title, text, buttons,
      classes: SMALL ? 'tour-docked' + (def.dock === 'top' ? ' tour-docked-top' : '') : '',
      attachTo: { element: () => aim(s), on: def.on || 'bottom' },
      modalOverlayOpeningPadding: def.pad || 0,
      scrollTo: true,
      scrollToHandler: safely(() => bringIntoView(s)),
    });
  });

  tour.on('show', safely(({ step }) => settle(step, steps[tour.steps.indexOf(step)])));
  tour.start().catch(giveUp);
  markSeen();
}

// The target at the middle of a computer screen; near the top on a phone, clear
// of the bar there and of the box, which sits at the bottom (or lower down, if
// the box is at the top).
function bringIntoView({ el, def }) {
  if (SMALL && def.dock === 'top') {
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, -window.innerHeight * 0.6);
  } else if (SMALL || el.getBoundingClientRect().height > window.innerHeight * 0.6) {
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, -64);
  } else if (def.on === 'top' && window.innerHeight < 600) {   // a short window: leave the room above it for the box
    el.scrollIntoView({ block: 'end' });
    window.scrollBy(0, 40);
  } else {
    el.scrollIntoView({ block: 'center' });
  }
}

// Once a step is in place: the box must be whole on the screen, or it moves to
// the corner. If it isn't there at all, the tour goes. For as long as the step
// shows, it follows its target if the page draws that again or moves it.
function settle(step, s) {
  const started = Date.now();
  const turn = s.turn = {};
  const look = safely(() => {
    if (!current || current.tour.getCurrentStep() !== step || s.turn !== turn) return;
    const box = step.el && step.el.getBoundingClientRect();
    const waited = Date.now() - started;
    if (waited > 150 && hasMoved(s) && (s.moves = (s.moves || 0) + 1) <= 20) { current.tour.show(step.id); return; }
    if (waited > 2000) { setTimeout(look, 250); return; }   // from here the member may scroll it away
    if (waited > 1500 && !(box && box.width && box.height && isShowing(step.el))) throw new Error('the box did not show');
    if (waited > 150 && box && (box.top < 0 || box.left < 0 || box.right > window.innerWidth + 1 || box.bottom > window.innerHeight + 1)) {
      step.el.classList.add('tour-docked');
    }
    setTimeout(look, 100);
  });
  look();
}
function hasMoved(s) {
  const parts = partsOf(s.def);
  if (!parts.length) return false;
  if (parts.length !== s.parts.length || parts.some((p, i) => p !== s.parts[i])) return true;
  if (parts.length === 1) return false;
  const now = around(parts), was = s.frame.getBoundingClientRect();
  return ['left', 'top', 'width', 'height'].some((k) => Math.abs(now[k] - was[k]) > 2);
}

// ── Show me around ───────────────────────────────────────────────────────────
function addReplayButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tour-replay';
  btn.textContent = 'Show me around';
  btn.addEventListener('click', safely(() => {
    // An open study hides what the tour points at: go back to the page's start.
    if (canBegin()) startTour();
    else window.location.href = window.location.pathname + '?tour=1';
  }));
  const links = document.querySelector('.teacher-topbar-links');
  const title = document.querySelector('.page-header .page-title');
  if (links) links.prepend(btn);
  else if (title) title.after(btn);
}

// The step it opens with is showing (a study opened at once hides the Library's list).
function canBegin() {
  return !!targetOf(STEPS.find((s) => !s.optional));
}

function init() {
  if (!STEPS) return;
  addReplayButton();

  // From Help: /study?tour=1
  const url = new URL(window.location.href);
  const asked = url.searchParams.get('tour') === '1';
  if (asked) {
    url.searchParams.delete('tour');
    window.history.replaceState(window.history.state, '', url);
  } else if (TOUR.start && remembered()) {
    markSeen();
    return;
  } else if (!TOUR.start) return;

  // After a moment, so the page's own scripts have filled it in.
  setTimeout(safely(() => {
    if (canBegin() && !somethingIsOpen()) startTour();
  }), 800);
}

safely(init)();
