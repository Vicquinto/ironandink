// Builds geo/regions.json: soft outlines of a few Bible lands, for the shaded areas
// on answer maps (lib/geo-regions.js). Run by hand, only to refresh them:
//
//   node scripts/build-geo-regions.js
//
// Source: OpenBible.info's Bible Geocoding Data, at the fixed version below. Only the
// outlines listed here are kept, exactly as published: none is drawn, moved or
// smoothed by Iron & Ink. Each is up to nine nested shapes, the outermost where at
// least 10% of its sources put the land and the innermost up to 90%.

const fs   = require('fs');
const path = require('path');

const VERSION = '7eb18a5ee62f27b9b93bd6689ea272d76dd23b8f';   // commit, 2021-11-01
const RAW     = 'https://raw.githubusercontent.com/openbibleinfo/Bible-Geocoding-Data/' + VERSION + '/';
const OUT     = path.join(__dirname, '..', 'geo', 'regions.json');

// name → OpenBible.info place id. "Goshen" is theirs in Egypt (Genesis, Exodus), not
// the one in Joshua; "Moab" is the country, not the plains of Moab.
const LANDS = {
  Canaan: 'a581f0c', Goshen: 'a60f092', Philistia: 'ac71e65', Moab: 'aa0b1d6', Edom: 'a2735ff',
  Ammon: 'a6046fa', Egypt: 'af301ca', Assyria: 'a3d1321', Babylonia: 'a8394b8',
};

async function get(file) {
  const r = await fetch(RAW + file);
  if (!r.ok) throw new Error(file + ': ' + r.status);
  return r.text();
}
const rows = text => new Map(text.split('\n').filter(Boolean).map(l => { const o = JSON.parse(l); return [o.id, o]; }));

(async () => {
  const [readme, places, shapes] = await Promise.all([get('readme.md'), get('data/ancient.jsonl').then(rows), get('data/geometry.jsonl').then(rows)]);
  if (!/This data is licensed under a \[Creative Commons Attribution 4\.0\]/.test(readme)) throw new Error('License statement not found: check it before going on.');

  const regions = [];
  for (const [name, id] of Object.entries(LANDS)) {
    const place = places.get(id);
    const shape = shapes.get(place.identifications[0].resolutions[0].geometry_id);
    // Anything credited elsewhere (OpenStreetMap's license is stricter) is refused.
    if (place.geometry_credit || shape.source !== 'ancient' || shape.geometry !== 'isobands') throw new Error(name + ': not OpenBible.info’s own outline');
    const g = JSON.parse(await get('geometry/' + shape.isobands_geojson_file)).geometry;
    if (g.type !== 'MultiPolygon' || g.coordinates.some(p => p.length !== 1)) throw new Error(name + ': unexpected shape');
    regions.push({ name, openbibleId: id, file: 'geometry/' + shape.isobands_geojson_file, bands: g.coordinates.map(p => p[0]) });   // [lon, lat]
  }

  const about = {
    source:     'Bible Geocoding Data, OpenBible.info (https://www.openbible.info/geo/)',
    repository: 'https://github.com/openbibleinfo/Bible-Geocoding-Data',
    version:    'commit ' + VERSION + ', 2021-11-01',
    downloaded: new Date().toISOString().slice(0, 10),
    license:    'Creative Commons Attribution 4.0 (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/',
    credit:     'Shaded areas: OpenBible.info (CC BY 4.0)',
    note:       'Only these outlines are kept, unchanged; shown as soft shading. None is credited to OpenStreetMap.',
  };
  fs.writeFileSync(OUT, '{\n"about": ' + JSON.stringify(about, null, 1) + ',\n"regions": [\n' + regions.map(r => JSON.stringify(r)).join(',\n') + '\n]}\n');
  console.log(regions.map(r => r.name + ' ' + r.bands.length).join(', '));
})().catch(err => { console.error(err.message); process.exit(1); });
