// ─── Shaded Bible lands on answer maps ───────────────────────────────────────
// A land (Canaan, Egypt) is shown as a soft shaded area, not a pin. The outlines are
// OpenBible.info's (geo/regions.json, built by scripts/build-geo-regions.js); nothing
// here draws or guesses one.
//
//   mapFor(req, map, { words, marked, ids, ref }) → the map to send, or null
//     words  — what the reader highlighted or looked up
//     marked — places the answer marked (lib/geo.js processGeoMarkers)
//     ids    — a saved note's place ids
//     ref    — the highlighted words' Scripture reference, when known
//
// It adds map.regions: [{ name, bands: [[[lat, lon], …], …], first?, pleiadesId? }],
// outermost band first, `first` on those the reader highlighted. A shaded land's own
// pin is left out. Then the "isn't marked" line (lib/geo-names.js) as usual.

const fs   = require('fs');
const path = require('path');
const { getIsAdmin } = require('../routes/layout');
const geo = require('./geo');
const { withNotice, placesNamed } = require('./geo-names');
const { normName } = geo;

// WHO SEES SHADED LANDS: administrators only, while this is on trial. This is the one
// place that decides; `return true` here opens it to every member.
function canSeeRegions(req) {
  return !!(req && req.session) && getIsAdmin(req);
}

const FILE = path.join(__dirname, '..', 'geo', 'regions.json');

// Pleiades entries for the same land: their pin gives way to the shading, and the
// first is what a pinned note keeps, as it always has. Edom has none: its entry is
// also the later Idumea, which was elsewhere. Canaan and Goshen have no entry.
const PIN_IDS = {
  Philistia: ['660988416'], Moab: ['857932176', '981247534'], Ammon: ['716520'], Egypt: ['766', '981503'],
  Assyria: ['29492', '569131178'], Babylonia: ['912816'],
};

// Never a person's name, so the bare word in a longer highlight ("brought down to
// Egypt") means the land. The others count there only as "land of Canaan".
const ONLY_LANDS = /\b(?:Goshen|Philistia|Egypt|Assyria|Babylonia)\b/g;
const MAX_WORDS_LEN = 4000;

let regions;   // undefined = not read yet; else Map<key, { name, bands }>
function load() {
  if (regions) return regions;
  regions = new Map();
  try {
    for (const r of JSON.parse(fs.readFileSync(FILE, 'utf8')).regions) {
      regions.set(normName(r.name), { name: r.name, bands: r.bands.map(b => b.map(([lon, lat]) => [lat, lon])) });
    }
  } catch (err) {
    console.warn('[Geo] geo/regions.json not available (' + (err.code || err.message) + ') — no shaded lands.');
  }
  return regions;
}

// A second Goshen, in southern Canaan, is named only in Joshua (10:41, 11:16; the town
// is 15:51). The outline is the one in Egypt, so it is not shown for that one.
function otherGoshen(key, { words, ref }) {
  return key === 'goshen' && (/\b(Joshua|Gibeon)\b/i.test(String(words || '')) || /^\s*josh/i.test(String(ref || '')));
}

function wantedRegions({ words, marked, ids, ref }) {
  const all = load(), out = new Map();
  function add(name, first) {
    const key = normName(name).replace(/^(?:the )?(?:land|country|kingdom) of (?:the )?/, '');
    const r = all.get(key);
    if (r && !out.has(key) && !otherGoshen(key, { words, ref })) out.set(key, first ? Object.assign({ first: true }, r) : r);
  }
  for (const p of placesNamed(words)) add(p.name, true);
  if (typeof words === 'string') for (const n of words.slice(0, MAX_WORDS_LEN).match(ONLY_LANDS) || []) add(n, true);
  for (const m of marked || []) {
    if (normName(m.name).endsWith('goshen') && m.hint && !/egypt/i.test(m.hint)) continue;
    add(m.name);
  }
  for (const id of Array.isArray(ids) ? ids : []) {
    const name = Object.keys(PIN_IDS).find(n => PIN_IDS[n].includes(String(id)));
    if (name) add(name);
  }
  return [...out.values()].map(r => PIN_IDS[r.name] ? Object.assign({ pleiadesId: PIN_IDS[r.name][0] }, r) : r);
}

function mapFor(req, map, about) {
  const list = canSeeRegions(req) ? wantedRegions(about) : [];
  if (list.length) {
    const pins = new Set(list.flatMap(r => PIN_IDS[r.name] || []));
    map = {
      places:  ((map && map.places) || []).filter(p => !pins.has(p.pleiadesId)),
      roads:   (map && map.roads) || [],
      regions: list,
    };
  }
  return withNotice(map, about.words, about.marked);
}

module.exports = { mapFor, canSeeRegions };
