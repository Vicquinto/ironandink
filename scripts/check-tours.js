'use strict';
// Checks that every guided tour still matches its page. Run before every commit:
//
//   node scripts/check-tours.js
//
// It copies the site's code (never its member data) to a temporary folder, makes
// up a brand-new member with no studies, and builds each tour's page for them,
// without a server, the internet or AI. It fails if:
//   - a step points at something that isn't on the page, or is hidden when it opens
//   - a highlight around neighbours would take in something else between them
//   - a button named in “quotes” is no longer on the page or in its scripts
//   - a computer tour isn't 3 or 4 steps, or a phone tour isn't 3
//   - the tours, their pages and the list in lib/tour-pages.js don't agree, or a
//     sign-up path doesn't mark the tours as not yet seen
//   - a phone step mentions a keyboard shortcut
// It can't tell whether a box looks right on the screen, or whether what a step
// says is still true.

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const http   = require('http');
const net    = require('net');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const TMP  = fs.mkdtempSync(path.join(os.tmpdir(), 'ironink-tours-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* left for the system to clear */ } });

const problems = [];
const fail = (where, what) => problems.push(where + ': ' + what);

// Where each tour's page is. Start here counts as published.
const PAGES = {
  dashboard: { file: 'dashboard', url: '/dashboard' },
  study:     { file: 'study',     url: '/study' },
  library:   { file: 'library',   url: '/library' },
  scripture: { file: 'scripture', url: '/scripture' },
  teacher:   { file: 'teacher',   url: '/teacher/made-up' },
  dialogue:  { file: 'dialogue',  url: '/dialogue' },
  rooms:     { file: 'rooms',     url: '/rooms' },
};

// Buttons a page's script adds, so they aren't in the page the server sends.
const ADDED_BY_SCRIPT = ['Join Room', 'Show me around'];

// A highlight that runs through to a neighbour: how many things it should take in.
const NEIGHBOURS = {
  '#bookSelect': 2,                      // the book and chapter menus
  '.sm-snap-sub': 2,                     // Currently studying, and what is listed under it
  '.lib-tab[data-tab="dialogues"]': 2,   // Dialogues and Notes
  '#filterTag': 3,                       // the tag box and two menus
  '#filterRating': 2,                    // the two menus
};

// ── The temporary copy ───────────────────────────────────────────────────────
function makeCopy() {
  for (const dir of ['lib', 'routes', 'middleware', 'courses', 'public/js']) {
    if (fs.existsSync(path.join(ROOT, dir))) fs.cpSync(path.join(ROOT, dir), path.join(TMP, dir), { recursive: true });
  }
  fs.mkdirSync(path.join(TMP, 'data'));
  for (const f of ['asv.json', 'kjv.json', 'whats-new.js']) fs.copyFileSync(path.join(ROOT, 'data', f), path.join(TMP, 'data', f));
  const { unseenTours } = require(path.join(TMP, 'lib/tour-pages'));
  const write = (f, v) => fs.writeFileSync(path.join(TMP, 'data', f), JSON.stringify(v));
  write('users.json', [{ id: 'new', fullName: 'Made Up', email: 'new@example.test', role: 'user', settings: {}, toursSeen: unseenTours() }]);
  // Someone else's shared study, so the Teacher page can open.
  write('studies.json', [{ id: 'made-up', userId: 'other', shared: true, topic: 'Made up', content: '# Made up\n\n## One\n\nWords.\n\n## Two\n\nWords.', savedAt: '2026-01-01T00:00:00Z' }]);
}

// Nothing here may reach outside this computer, or use a real key.
function seal() {
  for (const k of Object.keys(process.env)) if (/KEY|SECRET|TOKEN|MAIL|BILLING/i.test(k)) delete process.env[k];
  const refuse = () => { throw new Error('no network in this check'); };
  global.fetch = async () => refuse();
  http.request = http.get = require('https').request = require('https').get = refuse;
  net.Socket.prototype.connect = refuse;
}

function openPage(file, url) {
  const express = require('express');
  const app = express();
  app.use((req, res, next) => {
    const user = JSON.parse(fs.readFileSync(path.join(TMP, 'data/users.json'), 'utf8'))[0];
    req.session = { userId: user.id, user };
    next();
  });
  app.locals.prompts = {};
  const mod = require(path.join(TMP, 'routes', file));
  app.use(mod.router || mod);
  return new Promise((resolve, reject) => {
    const req = new http.IncomingMessage(new net.Socket());
    req.method = 'GET'; req.url = url; req.headers = {};
    const res = new http.ServerResponse(req);
    let out = '';
    res.write = (c) => { out += c; return true; };
    res.end = (c) => { if (c) out += c; resolve({ status: res.statusCode, html: out }); return res; };
    app(req, res, (err) => reject(err || new Error('no such page')));
  });
}

// ── Reading a page ───────────────────────────────────────────────────────────
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));

// Every element: { tag, attrs, parent }.
function elements(html) {
  const list = [], stack = [];
  const re = /<!--[\s\S]*?-->|<(script|style|textarea)\b([^>]*)>[\s\S]*?<\/\1>|<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    const tag = (m[1] || m[4]).toLowerCase();
    if (m[3]) {
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at !== -1) stack.length = at;
      continue;
    }
    const raw = m[1] ? m[2] : m[5], attrs = {};
    for (const a of raw.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1].toLowerCase()] = a[2] || a[3] || a[4] || '';
    const el = { tag, attrs, parent: stack[stack.length - 1] || null };
    list.push(el);
    if (!m[1] && !VOID.has(tag) && !/\/\s*$/.test(raw)) stack.push(el);
  }
  return list;
}
// '#a', '.b', 'a[href="/x"]' and combinations with spaces between: all the tours need.
function matchesOne(el, part) {
  const bits = part.match(/^[a-z]+|#[\w-]+|\.[\w-]+|\[[\w-]+="[^"]*"\]/g) || [];
  if (bits.join('') !== part) throw new Error('this check can’t read the target ' + part);
  return bits.every((b) => {
    if (b[0] === '#') return el.attrs.id === b.slice(1);
    if (b[0] === '.') return (el.attrs.class || '').split(/\s+/).includes(b.slice(1));
    if (b[0] === '[') { const [, k, v] = b.match(/^\[([\w-]+)="([^"]*)"\]$/); return el.attrs[k] === v; }
    return el.tag === b;
  });
}
function find(list, selector) {
  const parts = selector.trim().split(/\s+/), last = parts.pop();
  return list.filter((el) => {
    if (!matchesOne(el, last)) return false;
    let up = el.parent;
    for (const p of parts.slice().reverse()) {
      while (up && !matchesOne(up, p)) up = up.parent;
      if (!up) return false;
      up = up.parent;
    }
    return true;
  });
}
function isHidden(el) {
  for (let e = el; e; e = e.parent) if ('hidden' in e.attrs || /display:\s*none/.test(e.attrs.style || '')) return true;
  return false;
}
const plain = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').replace(/&[lr]squo;/g, '’');

// ── The checks ───────────────────────────────────────────────────────────────
async function main() {
  const src = fs.readFileSync(path.join(ROOT, 'public/js/tours.js'), 'utf8');
  const { TOURS } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

  process.env.NODE_PATH = path.join(ROOT, 'node_modules');
  Module._initPaths();
  seal();
  makeCopy();
  require(path.join(TMP, 'lib/start-here')).isPublished = () => true;
  const { TOUR_PAGES } = require(path.join(TMP, 'lib/tour-pages'));

  const names = (o) => Object.keys(o).sort().join(', ');
  const listed = TOUR_PAGES.slice().sort().join(', ');
  if (names(TOURS) !== listed) fail('lib/tour-pages.js', 'lists ' + listed + ', but tours.js has ' + names(TOURS));
  if (names(TOURS) !== names(PAGES)) fail('this check', 'knows the pages ' + names(PAGES) + ', but tours.js has ' + names(TOURS));
  for (const f of ['routes/auth.js', 'routes/invite.js', 'routes/admin.js']) {
    if (!/toursSeen\s*[:=]\s*unseenTours\(\)/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) fail(f, 'does not mark the tours as not yet seen');
  }

  let count = 0;
  for (const [page, forms] of Object.entries(TOURS)) {
    if (!PAGES[page]) continue;
    const { status, html } = await openPage(PAGES[page].file, PAGES[page].url);
    if (status !== 200) { fail(page, 'the page did not open (' + status + ')'); continue; }
    if (!html.includes('"page":"' + page + '","start":true')) fail(page, 'the page does not start this tour for a new member');

    const list = elements(html);
    const scripts = [...html.matchAll(/<script[^>]*\bsrc="(\/js\/[^"?]+)/g)].map((m) => fs.readFileSync(path.join(ROOT, 'public', m[1]), 'utf8')).join('\n');
    // The button's whole label, on the page as the server sends it.
    const isLabel = (n) => ADDED_BY_SCRIPT.includes(n)
      ? new RegExp('(>|= \')' + n + '(<|\')').test(scripts)
      : plain(html).includes('>' + n + '<');

    if (!forms.computer) fail(page, 'has no computer tour');
    for (const [form, steps] of Object.entries(forms)) {
      const enough = form === 'phone' ? steps.length === 3 : (steps.length === 3 || steps.length === 4);
      if (!enough) fail(page + ', ' + form, 'has ' + steps.length + ' steps');
      steps.forEach((step, i) => {
        count++;
        const where = page + ', ' + form + ', step ' + (i + 1) + ' “' + step.title + '”';
        for (const target of [].concat(step.target)) {
          const found = find(list, target);
          // Or made by one of the page's own scripts, such as the Live Rooms code box.
          const [, inside, kind, name] = target.match(/^(?:(\S+) )?([#.])([\w-]+)$/) || [];
          const made = !!name && (!inside || find(list, inside).length > 0) &&
            new RegExp((kind === '#' ? 'id="' : '(class="|className = \')') + name + '["\' ]').test(scripts);
          if (!found.length && !made) fail(where, 'points at ' + target + ', which is not on the page');
          else if (found.length && found.every(isHidden)) fail(where, 'points at ' + target + ', which is hidden when the page opens');
        }
        if (step.through) {   // of a list, only the one the page has
          const from = find(list, [].concat(step.target)[0])[0], to = [].concat(step.through).map((t) => find(list, t)[0]).find(Boolean);
          const between = from && to ? list.slice(list.indexOf(from), list.indexOf(to) + 1).filter((el) => el.parent === from.parent) : [];
          const expected = NEIGHBOURS[[].concat(step.target)[0]];
          if (!expected || between.length !== expected) fail(where, 'its highlight takes in ' + between.length + ' things, not ' + (expected || 'a number this check knows'));
        }
        const says = step.title + ' ' + step.text;
        if (!step.examples) for (const [, name] of says.matchAll(/“([^”]+)”/g)) {
          if (!isLabel(name)) fail(where, 'names “' + name + '”, which is no longer there');
        }
        if (form === 'phone' && /\b(ctrl|alt|shortcut|keyboard)\b/i.test(says)) fail(where, 'mentions the keyboard');
      });
    }
  }
  return count;
}

const { error, warn } = console;
console.error = console.warn = () => {};   // the pages log the missing data and network they do without
const speakUp = () => Object.assign(console, { error, warn });
main().then((count) => {
  speakUp();
  if (!problems.length) { console.log('Tours: all ' + count + ' steps match their pages.'); process.exit(0); }
  console.log('Tours: ' + problems.length + ' problem' + (problems.length === 1 ? '' : 's') + '.');
  problems.forEach((p) => console.log('  - ' + p));
  process.exit(1);
}).catch((err) => { speakUp(); console.log('Tours: the check could not run. ' + err.stack); process.exit(1); });
