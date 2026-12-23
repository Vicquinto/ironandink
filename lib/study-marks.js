const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

// Study marks — the rules, without the web parts (those are routes/study-marks.js).
//
// A mark is a position, never words:
//   { block, start, end, type, print }
//   block — the paragraph, heading, list item or quotation, counted from 0 down
//           the study as it is shown
//   start, end — character positions in that block's text, verse numbers left out
//   type  — one of MARK_TYPES
//   print — a fingerprint of the block's text (public/js/study-marks.js). If the
//           text ever differs, the page does not draw the mark.
// A selection across several blocks is one piece per block.

const COLORS     = ['yellow', 'green', 'blue', 'pink', 'orange'];
const MARK_TYPES = COLORS.concat(['bold', 'underline']);
const MAX_MARKS  = 2000;   // pieces in one study
const MAX_RANGES = 1000;   // pieces in one request
const PRINT_RE   = /^[0-9a-f]{14}$/;

// ── A study's block lengths ──────────────────────────────────────────────────
// Rendered with the page's own renderer (public/js/render-markdown.js), so both
// sides count the same blocks. Its output is only measured here, never shown, so
// the sanitizer (which needs a browser) is passed straight through.
let renderMarkdown = null;
function renderer() {
  if (!renderMarkdown) {
    const window = { IronInkSanitize: { sanitize: html => html } };
    const file = path.join(__dirname, '../public/js/render-markdown.js');
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window });
    renderMarkdown = window.renderMarkdown;
  }
  return renderMarkdown;
}

const BLOCK_RE  = /<(h[1-6]|p|li|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/g;
const PROMPT_RE = /^\s*Study prompt:\s*"([^"]+)"\s*$/;   // as enhance-further-studies.js
const ENTITIES  = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function visibleText(html) {
  return html
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
      if (name) return ENTITIES[name] || m;
      const code = parseInt(dec || hex, dec ? 10 : 16);
      return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m;
    })
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, '');   // verse numbers
}

// The length of every block, in order. A Further Studies suggestion counts as a
// block but has length 0: it turns into a button, so it can't be marked.
function blockLengths(content) {
  const html = renderer()(String(content || ''));
  return Array.from(html.matchAll(BLOCK_RE), m => {
    const text = visibleText(m[2]);
    return PROMPT_RE.test(text) ? 0 : text.length;
  });
}

// ── Checking a request ───────────────────────────────────────────────────────
// Returns { error } or { action, type, ranges } holding only the known fields.
//   add     type + ranges: a color replaces any other color there
//   remove  type + ranges: takes that one type off
//   erase   ranges: takes every mark off
//   discard blocks + prints: drops marks whose words no longer match
function checkRequest(body, content) {
  const bad = { error: 'That mark could not be read.' };
  if (!body || typeof body !== 'object') return bad;
  const { action, type, ranges } = body;
  if (!['add', 'remove', 'erase', 'discard'].includes(action)) return bad;
  const typed = action === 'add' || action === 'remove';
  if (typed && !MARK_TYPES.includes(type)) return { error: 'Unknown kind of mark.' };
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > MAX_RANGES) return bad;

  const lengths = action === 'discard' ? null : blockLengths(content);
  const clean = [];
  for (const r of ranges) {
    if (!r || !Number.isInteger(r.block) || r.block < 0 ||
        typeof r.print !== 'string' || !PRINT_RE.test(r.print)) return bad;
    if (!lengths) { clean.push({ block: r.block, print: r.print }); continue; }
    if (!Number.isInteger(r.start) || !Number.isInteger(r.end) || r.start < 0 || r.end <= r.start ||
        r.block >= lengths.length || r.end > lengths[r.block]) {
      return { error: 'That mark is outside the text of the study.' };
    }
    clean.push({ block: r.block, start: r.start, end: r.end, print: r.print });
  }
  return { action, type: typed ? type : null, ranges: clean };
}

// ── Applying it ──────────────────────────────────────────────────────────────
const sameText = (m, r) => m.block === r.block && m.print === r.print;

// `marks` with the range taken out of every mark whose type is in `types`.
function subtract(marks, r, types) {
  const out = [];
  marks.forEach(m => {
    if (!sameText(m, r) || !types.includes(m.type) || m.end <= r.start || m.start >= r.end) { out.push(m); return; }
    if (m.start < r.start) out.push({ ...m, end: r.start });
    if (m.end > r.end)     out.push({ ...m, start: r.end });
  });
  return out;
}

// In reading order, with touching marks of one type joined.
function tidy(marks) {
  const key = m => m.print + ' ' + m.type;
  const sorted = marks.slice().sort((a, b) =>
    a.block - b.block || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.start - b.start));
  const out = [];
  sorted.forEach(m => {
    const last = out[out.length - 1];
    if (last && sameText(last, m) && last.type === m.type && m.start <= last.end) last.end = Math.max(last.end, m.end);
    else out.push({ ...m });
  });
  return out;
}

function applyRequest(marks, req) {
  let out = marks;
  req.ranges.forEach(r => {
    if (req.action === 'discard') { out = out.filter(m => !sameText(m, r)); return; }
    if (req.action === 'erase')   { out = subtract(out, r, MARK_TYPES); return; }
    out = subtract(out, r, req.action === 'add' && COLORS.includes(req.type) ? COLORS : [req.type]);
    if (req.action === 'add') out.push({ block: r.block, start: r.start, end: r.end, type: req.type, print: r.print });
  });
  return tidy(out);
}

module.exports = { COLORS, MARK_TYPES, MAX_MARKS, MAX_RANGES, blockLengths, checkRequest, applyRequest };
