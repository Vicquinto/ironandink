const express = require('express');
const { requireAuth } = require('./layout');
const geo = require('../lib/geo');
const { lineForNames } = require('../lib/geo-names');
const { mapFor } = require('../lib/geo-regions');

const router = express.Router();
geo.init();

// Strict query parsing: a plain string (not an array/object from a repeated
// parameter), a sane total length, comma-separated items.
function listParam(v, maxLen) {
  if (typeof v !== 'string' || !v || v.length > maxLen) return [];
  return v.split(',').map(s => s.trim()).filter(Boolean);
}

// ─── GET /api/geo/resolve?places=<ids>&roads=<names> ─────────────────────────
// Turns the map references a saved note keeps (Pleiades ids, road names) back
// into the tooltip map payload, only when the reader opens that note's map.
// Ids must be numeric and road names follow the marker character rules; both
// must exist in the loaded gazetteers. Same caps as the tooltip map (12 / 3).
// Covered by the global /api/ rate limiter in server.js.
//
// POST takes the same two lists as JSON, plus words: the note's highlighted words,
// so its map can say when they name a place it doesn't show (lib/geo-names.js).
// Nothing is saved. GET stays for pages opened before POST existed.
function resolveMap(req, res, places, roads, words) {
  const map = mapFor(req, geo.resolveGeoRefs({ places, roads }), { words, ids: places });
  if (!map) {
    // Every place this note kept has since stopped being pinned: say so instead.
    const message = lineForNames(geo.unpinnedNames({ places, roads }));
    if (message) return res.json({ success: true, map: null, message });
    return res.status(404).json({ success: false, error: 'Map unavailable.' });
  }
  res.json({ success: true, map });
}

router.post('/api/geo/resolve', requireAuth, (req, res) => {
  const b = req.body || {};
  resolveMap(req, res, b.places, b.roads, b.words);
});

router.get('/api/geo/resolve', requireAuth, (req, res) => {
  const ids = listParam(req.query.places, 400)
    .filter(id => geo.PLACE_ID_RE.test(id))
    .slice(0, geo.MAX_PLACES * 2);
  const roads = listParam(req.query.roads, 400)
    .filter(n => n.length <= geo.MAX_MARKER && geo.CONTENT_OK_RE.test(n))
    .slice(0, geo.MAX_ROADS * 2);
  resolveMap(req, res, ids, roads);
});

module.exports = router;
