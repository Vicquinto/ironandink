#!/usr/bin/env node
// ─── Build geo/unpinned.json: regions and rivers whose point is not their own ───
// Pleiades gives every region and river one point. For many it is not a spot in that
// land or on that river, but one of these:
//   box       the center of a rough box on the atlas page
//   derived   worked out from other places, or borrowed from one of them
//   town      exactly a town's point
// lib/geo.js puts no pin on those, except the few it lists as reviewed. Towns,
// mountains and other single sites are never listed. No point is changed here.
//
// Run by scripts/build-geo-data.js after it writes geo/places.json, or by hand:
//   node scripts/build-geo-unpinned.js [pleiades-places.csv.gz]
'use strict';
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const zlib = require('zlib');
const { isRegion } = require('../lib/geo');

const GEO = path.join(__dirname, '..', 'geo');
const CSV = process.argv[2] || path.join(os.tmpdir(), 'iron-ink-geo-build', 'pleiades-places.csv.gz');

// Read by hand in Pleiades: called precise there, but the point is a box's center.
const BOX_BY_HAND = new Set([
  '991345',     // Byzacena: an atlas box's center kept as a point
  '84624811',   // Balochistan: a ten-degree rectangle
]);

const words  = types => String(types || '').split(',').map(t => t.trim()).filter(Boolean);
const OTHER_LAND = /^(satrapy|kingdom|territory|diocese-roman|regio-augusti|nome-gr|nome-egyptian)$/;
const RIVER_TOO  = /^(river|mouth|estuary|watercourse|reservoir|canal|water-open|label|labeled feature|unlocated)$/;
const isLand  = types => isRegion({ types }) ||
  (words(types).some(t => OTHER_LAND.test(t)) && words(types).every(t => OTHER_LAND.test(t) || t === 'label' || t === 'unlocated'));
const isRiver = types => words(types).includes('river') && words(types).every(t => RIVER_TOO.test(t));
const isTown  = types => words(types).some(t => /^(settlement|urban|fortified-settlement|port|station|fort|fort-2)$/.test(t));

// The three columns needed, from a CSV with quoted fields: id → { precision, lat, lon }.
function readCsv(text) {
  const out = new Map();
  let head = null, row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === '\n') {
      row.push(field); field = '';
      if (c === ',') continue;
      if (!head) head = row.map(h => h.trim());
      else {
        const at = k => row[head.indexOf(k)];
        out.set(at('id'), { precision: at('locationPrecision'), lat: +at('reprLat'), lon: +at('reprLong') });
      }
      row = [];
    } else if (c !== '\r') field += c;
  }
  return out;
}

const places = JSON.parse(fs.readFileSync(path.join(GEO, 'places.json'), 'utf8')).places;
const source = readCsv(zlib.gunzipSync(fs.readFileSync(CSV)).toString('utf8'));
const spot   = p => p[3] + ',' + p[4];
const towns  = new Set(places.filter(p => isTown(p[5])).map(spot));

const why = {}, count = { regions: 0, rivers: 0 };
for (const p of places) {
  const id = String(p[0]), land = isLand(p[5]);
  if (!land && !isRiver(p[5])) continue;
  const s = source.get(id);
  if (!s) throw new Error('Not in the Pleiades file: ' + id + ' ' + p[1]);
  // The point we hold may be older than the file's. Atlas boxes are centered on
  // quarter degrees, so one we hold there that has since moved off it was a box.
  const moved = Math.abs(s.lat - p[3]) + Math.abs(s.lon - p[4]) > 2e-4;
  const grid  = (p[3] * 4) % 1 === 0 && (p[4] * 4) % 1 === 0;
  const reason = s.precision === 'rough' || BOX_BY_HAND.has(id) || (moved && grid) ? 'box'
    : s.precision === 'related' ? 'derived'
    : towns.has(spot(p)) ? 'town' : null;
  if (!reason) continue;
  (why[reason] = why[reason] || []).push(id);
  count[land ? 'regions' : 'rivers']++;
}

fs.writeFileSync(path.join(GEO, 'unpinned.json'), JSON.stringify({
  about: 'Pleiades regions and rivers whose one point is a rough box center, averaged from other places, or a town’s. Built by scripts/build-geo-unpinned.js; read by lib/geo.js.',
  source: 'Pleiades (https://pleiades.stoa.org), CC BY 3.0',
  count,
  box: why.box || [], derived: why.derived || [], town: why.town || [],
}) + '\n');
console.log('  geo/unpinned.json — ' + count.regions + ' regions and ' + count.rivers + ' rivers not pinned');
