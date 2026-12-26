// ─── "[Name] isn't marked on this map" ───────────────────────────────────────
// A map shows the places an answer mentions, which may not include the place the
// reader highlighted (highlight "land of Canaan" and the pins may be Egypt, Haran
// and Ur). This works out whether the highlighted words name a place or region
// and, when it isn't on the map, says so in one plain line.
//
//   withNotice(map, words, marked) → the same map, with map.notice (a string) when
//                            the words name something that isn't on it. marked: the
//                            places the answer marked (lib/geo.js), when there are any
//
// Words only: nothing here locates, adds or moves a pin, and no AI is asked. A name
// counts only when Easton's Bible Dictionary, the place data's curated Bible names
// or the short lists below say it is a place, or the answer marked it as one and it is
// a region or river that gets no pin. Anything else gets no line.

const eastons = require('./eastons');
const geo     = require('./geo');
const { normName } = geo;

const MAX_WORDS_LEN = 4000;   // highlighted text read
const MAX_NAMES     = 3;      // names in one line

const keySet = list => new Set(list.map(normName));

// Regions by their own name. The first group are countries whose Easton's entry
// opens with the person or people they are named for, or describes the country in
// other words, so the rule in fromEastons() can't tell.
const REGIONS = keySet([
  'Canaan', 'Moab', 'Edom', 'Philistia', 'Palestine', 'Gilead', 'Bashan', 'Chaldea',
  'Shinar', 'Padan-aram', 'Paddan-aram', 'Decapolis', 'Ethiopia', 'Egypt', 'Galilee',
  'Judea', 'Judaea', 'Idumea', 'Idumaea', 'Perea', 'Negev', 'Negeb', 'Syria', 'Mesopotamia',
  'Hauran', 'Argob', 'Trachonitis', 'Persia', 'Greece', 'Italy',
  'Ammon', 'Parthia', 'Illyricum', 'Spain', 'Arabia', 'India', 'Dalmatia', 'Hatti',
]);
// Named for a person or tribe: a region only when the words say so ("land of
// Judah"), never from the bare name, which is usually the person.
const PEOPLE_REGIONS = keySet([
  'Judah', 'Israel', 'Ephraim', 'Benjamin', 'Manasseh', 'Naphtali', 'Zebulun', 'Gad',
  'Midian', 'Uz', 'Seir',
]);
// "land of the Philistines" and so on.
const PEOPLES = new Map([
  ['Philistines', 'Philistia'], ['Canaanites', 'Canaan'], ['Canaanite', 'Canaan'],
  ['Chaldeans', 'Chaldea'], ['Chaldaeans', 'Chaldea'],
].map(([k, v]) => [normName(k), v]));
// Places the Easton's rule misses, because the entry opens another way or the name
// belongs to more than one place (so it has no pin without its region).
const PLACES = keySet([
  'Samaria', 'Antioch', 'Lebanon', 'Zion', 'Zoan', 'Shiloh', 'Ramah', 'Mamre', 'Machpelah',
  'Moriah', 'Horeb', 'Gethsemane', 'Golgotha', 'Calvary', 'Gilgal', 'Jabbok', 'Nebo',
  'Dothan', 'Paran', 'Shur', 'Etham', 'Elim', 'Rephidim', 'Peniel', 'Engedi', 'Tarshish',
  'Nain', 'Sychar', 'Arimathea', 'Siloam', 'Kidron', 'Eden', 'Babel', 'Bethphage', 'Mizpeh',
  'Mount of Olives', 'Nile', 'Nile River', 'River Nile', 'Red Sea', 'Adriatic Sea', 'Zered',
]);
// Easton's entries that read like a place to that rule but are a person, a people or
// an ordinary word.
const NOT_PLACES = keySet([
  'Adullamite', 'Ananiah', 'Armoury', 'Bear', 'Bela', 'Captivity', 'Castle', 'Chaldees',
  'Channel', 'Chapel', 'City', 'Colony', 'Eder', 'Elon', 'Encamp', 'Ephraim', 'Ephron',
  'Gittite', 'Gizonite', 'Haven', 'Hepher', 'Hold', 'Hurai', 'Jetheth', 'Kenites',
  'Inn', 'Magdalene', 'Micah', 'Piram', 'Shamgar', 'Sihon', 'So', 'Suburbs', 'Tamar', 'Titus',
]);

// Does an Easton's entry open by calling its headword a kind of place? "House of
// God. (1.) A place in Central Palestine, …", "Burning; the walled, a city in …".
const REGION_KIND = /^(region|district|country|province|territory|land|kingdom)$/i;
const OPENS_AS_PLACE = new RegExp(
  '^(?:[^.]{0,60}?[,;] )?(?:(?:probably|perhaps|also) )?(?:the name of )?' +
  '(?:an?|the|one of the|some) (?:[\\w-]+ ){0,4}?(' + [
    'city', 'cities', 'town', 'village', 'region', 'district', 'country', 'province',
    'island', 'mountain', 'mount', 'hill', 'river', 'harbour', 'port', 'sea', 'lake',
    'valley', 'plain', 'capital', 'seaport', 'fortress', 'territory', 'desert', 'brook',
    'spring', 'place', 'encampment', 'station', 'land', 'kingdom',
  ].join('|') + ')\\b', 'i');

function fromEastons(name, key) {
  if (NOT_PLACES.has(key)) return null;
  const e = eastons.lookup(name);
  if (!e || e.matched !== 'exact') return null;
  // One Define shows on a map of its own, or would if it had a pin (lib/geo.js).
  const own = geo.headwordEntry(e.word, e.senses);
  if (own) return { region: geo.isRegion(own) };
  const m = OPENS_AS_PLACE.exec(geo.firstSentenceOfFirstSense(e.senses[0]));
  return m ? { region: REGION_KIND.test(m[1]) } : null;
}

const MOUNT_RE = /^(?:mount|mt\.?)\s+/i;

// name → { region } when it is a known place, else null. asLand: the words said
// "land of …" (or country, kingdom, city…).
function known(name, asLand) {
  const key = normName(name);
  if (!key) return null;
  if (REGIONS.has(key)) return { region: true };
  if (PEOPLE_REGIONS.has(key)) return asLand ? { region: true } : null;
  if (PLACES.has(key)) return { region: false };
  const bible = geo.biblicalPlace(name);
  if (bible) return { region: geo.isRegion(bible) };
  const found = fromEastons(name, key);
  if (found) return found;
  // "Mount Moriah": the words say it is a mountain, so any Easton's headword will do.
  const mount = MOUNT_RE.exec(name);
  if (mount && eastons.lookup(name.slice(mount[0].length))) return { region: false };
  // "Beth-el" for "Bethel".
  return /[a-z]-[a-z]/i.test(name) ? known(name.replace(/-/g, ''), asLand) : null;
}

// ── Reading the highlighted words ─────────────────────────────────────────────
const LAND = '(?:lands?|country|region|territory|district|province|kingdom|city|town|village)';
const LEAD_RE = new RegExp('^(?:(?:and|out|in|into|to|unto|from|of|at|by|near|through|toward|towards)\\s+)*' +
  '(?:the\\s+)?(?:whole\\s+)?(' + LAND + '\\s+of\\s+)?(?:the\\s+)?', 'i');
// "land of Canaan" inside a longer passage: up to three capitalised words after it.
const NAME = '\\p{Lu}[\\p{L}\\p{M}’\'-]*';
const IN_PASSAGE_RE = new RegExp('(?<![\\p{L}\\p{M}])' + LAND + '\\s+of\\s+(?:the\\s+)?(' + NAME + '(?:\\s+(?:of\\s+)?' + NAME + '){0,2})', 'gu');

function tidy(s) {
  return String(s).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').replace(/['’]s$/i, '');
}

// The name as the reader saw it, except a heading in capitals.
function shown(name) {
  if (!/\p{L}{2}/u.test(name) || name !== name.toUpperCase()) return name;
  return name.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()).replace(/ Of /g, ' of ');
}

// The answer marked this name as a place, and it is a region or river with no pin.
function markedUnpinned(name, marked) {
  const key = normName(name);
  if (NOT_PLACES.has(key)) return null;
  const m = (marked || []).find(p => normName(p.name) === key);
  return m ? geo.unpinnedEntry(m.name, m.hint) : null;
}

function find(name, asLand, marked) {
  const people = asLand && PEOPLES.get(normName(name));
  const n = people || name;
  const k = known(n, asLand) || markedUnpinned(n, marked);
  return k ? { name: shown(n), region: k.region } : null;
}

// Highlighted words → [{ name, region }]. The words as a whole may be the name
// ("Canaan", "in the land of Canaan"); a longer passage names a place only where
// it says so ("… came into the land of Canaan …"), since a bare name there is as
// often a person.
function placesNamed(words, marked) {
  if (typeof words !== 'string') return [];
  const text = words.slice(0, MAX_WORDS_LEN).replace(/\s+/g, ' ').trim();
  const whole = tidy(text);
  if (!whole) return [];

  if (whole.length <= 60) {
    const lead = LEAD_RE.exec(whole);
    const name = whole.slice(lead[0].length);
    if (/^\p{Lu}/u.test(name)) {
      const hit = find(name, !!lead[1], marked);
      if (hit) return [hit];
    }
  }

  const out = [];
  for (const m of text.matchAll(IN_PASSAGE_RE)) {
    const parts = m[1].split(' ');
    for (let n = parts.length; n > 0; n--) {
      const hit = find(tidy(parts.slice(0, n).join(' ')), true, marked);
      if (!hit) continue;
      if (!out.some(o => normName(o.name) === normName(hit.name))) out.push(hit);
      break;
    }
  }
  return out;
}

function onMap(name, map) {
  const key = normName(name);
  // "Mount Zion" is "Zion", "Beth-el" is "Bethel"; but Mount Sinai isn't the Sinai region.
  const plain = n => normName(String(n).replace(MOUNT_RE, '')).replace(/ /g, '');
  return (map.regions || []).some(r => normName(r.name) === key) ||   // shaded (lib/geo-regions.js)
         (map.places || []).some(p => normName(p.name) === key || geo.placeHasName(p.pleiadesId, name) ||
                                      (!p.region && plain(p.name) === plain(name))) ||
         (map.roads || []).some(r => normName(r.name) === key || normName(r.title) === key);
}

// ── The line itself ───────────────────────────────────────────────────────────
function list(names) {
  return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

// missing: [{ name, region }]; pins: how many places the map does mark.
function lineFor(missing, pins) {
  const regions = missing.filter(p => p.region).map(p => p.name);
  const places  = missing.filter(p => !p.region).map(p => p.name);
  const out = [];
  if (regions.length === 1) out.push(regions[0] + " was a region, not a single place, so it isn't marked with a pin.");
  else if (regions.length)  out.push(list(regions) + " were regions, not single places, so they aren't marked with pins.");
  if (places.length) {
    out.push(list(places) + (places.length === 1 ? " isn't" : " aren't") + ' marked on this map.');
    if (pins === 1)    out.push('The place marked is another mentioned in this answer.');
    else if (pins > 1) out.push('The places marked are others mentioned in this answer.');
  }
  return out.join(' ');
}

function withNotice(map, words, marked) {
  if (!map) return map;
  const missing = placesNamed(words, marked).filter(p => !onMap(p.name, map)).slice(0, MAX_NAMES);
  const notice = lineFor(missing, (map.places || []).length + (map.regions || []).length);
  return notice ? Object.assign({}, map, { notice }) : map;
}

// The same line for a saved note none of whose places is pinned now: [{ name, region }].
function lineForNames(names) {
  return lineFor(names.map(p => find(p.name, true) || p).slice(0, MAX_NAMES), 0);
}

module.exports = { withNotice, lineForNames, placesNamed, REGIONS, PEOPLE_REGIONS, PLACES, NOT_PLACES };
