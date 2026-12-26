(function (global) {
  'use strict';

  // Small map under a highlight-panel answer (Define / Explore) that names
  // ancient places or Roman roads. The server resolves the AI's {{place:...}} /
  // {{road:...}} markers against trusted gazetteers (lib/geo.js) and sends
  //   map = { places: [{ name, title, lat, lon, pleiadesId, region? }],
  //           roads:  [{ name, title, geometry: [{ c, coords: [[lat, lon], …] }] }],
  //           regions?: [{ name, bands: [[[lat, lon], …], …], first? }] }
  // alongside the answer text, where each marker is already a plain name. This
  // pins the places, draws the roads, and turns those names in the rendered
  // answer into links that fly the map to their pin.
  //
  // Above the map: map.notice, when the highlighted words name a place that isn't on
  // it (lib/geo-names.js). Below: the places shown, by name; pressing one opens its
  // pin's label.
  //
  // regions are whole lands, sent only to readers who may see them (lib/geo-regions.js).
  // Each is nested bands, outermost first, laid over one another so the shading is
  // deepest at the heart and fades outward: no border line, no pin. Where a map has
  // two or more, each after the first also has its own lines or dots, shown again
  // beside its name in the list, so they are told apart without color. The map opens
  // on the ones marked first, the lands the reader highlighted.
  //
  // Leaflet (vendored, BSD-2-Clause) is loaded on first use only. Every label is
  // set as text (textContent / DOM nodes), never as HTML.
  //
  //   window.IronInkGeoMap.attach(answerBodyEl, map[, { linkNames: false }])
  // linkNames:false leaves the answer text untouched (Easton's entries, whose
  // one-pin map comes from the headword, not from markers in the text).
  // bare:true is a map with no header or Hide/Show toggle, always shown and
  // independent of the remembered preference — a saved note's map, which the
  // note card opens and closes itself (public/js/notepad.js).

  var LEAFLET_JS  = '/vendor/leaflet-1.9.4/leaflet.js';
  var LEAFLET_CSS = '/vendor/leaflet-1.9.4/leaflet.css';
  // The base map and what its printed names are. This one (Digital Atlas of the
  // Roman Empire) prints Roman-era names — Iudaea, Aegyptus — whatever period the
  // answer is about, so the map says so. Change printedNames with the map.
  var BASE_MAP = {
    url: 'https://dh.gu.se/tiles/imperium/{z}/{x}/{y}.png',
    printedNames: 'Place names printed on this map are from Roman times.',
  };
  var MIN_ZOOM = 4, MAX_ZOOM = 11, FIT_MAX_ZOOM = 8;
  // Shaded lands: an amber found nowhere on the base map (brown hills, green lowland,
  // red roads), and the lines or dots that tell one land from the next, each drawn on
  // a tile of TEXTURE_SIZE. The first land has none.
  var AREA_COLOR = '#F08C00', TEXTURE_COLOR = '#7A3E00', TEXTURE_SIZE = 12;
  var TEXTURES = [
    '',
    'M-3 3L3 -3M0 12L12 0M9 15L15 9',                 // lines rising
    'M3 3h.01M9 9h.01',                               // dots
    'M-3 9L3 15M0 0L12 12M9 -3L15 3',                 // lines falling
    'M0 6H12',                                        // lines across
    'M6 0V12',                                        // lines down
    'M0 6H12M6 0V12',                                 // squares
    'M0 0L12 12M0 12L12 0',                           // diamonds
    'M3 6H9',                                         // dashes
  ];
  var textureCount = 0;   // a page may hold several maps: each pattern needs its own id
  var HIDDEN_KEY = 'ironink_tooltip_map_hidden';

  var leafletPromise = null;

  function loadLeaflet() {
    if (global.L && global.L.map) return Promise.resolve(global.L);
    if (leafletPromise) return leafletPromise;
    leafletPromise = new Promise(function (resolve, reject) {
      if (!document.querySelector('link[data-leaflet-css]')) {
        var link = document.createElement('link');
        link.rel  = 'stylesheet';
        link.href = LEAFLET_CSS;
        link.setAttribute('data-leaflet-css', '');
        document.head.appendChild(link);
      }
      var s = document.createElement('script');
      s.src = LEAFLET_JS;
      s.onload  = function () { global.L ? resolve(global.L) : reject(new Error('Leaflet missing')); };
      s.onerror = function () { leafletPromise = null; reject(new Error('Leaflet failed to load')); };
      document.head.appendChild(s);
    });
    return leafletPromise;
  }

  function prefHidden() {
    try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch (e) { return false; }
  }
  function setPrefHidden(hidden) {
    try {
      if (hidden) localStorage.setItem(HIDDEN_KEY, '1');
      else localStorage.removeItem(HIDDEN_KEY);
    } catch (e) {}
  }

  // ── Payload validation (defence in depth — the server already validated) ──
  function str(s, max) {
    return (typeof s === 'string') ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  }
  function okLat(v) { return typeof v === 'number' && isFinite(v) && v >= -90 && v <= 90; }
  function okLon(v) { return typeof v === 'number' && isFinite(v) && v >= -180 && v <= 180; }

  function cleanMap(map) {
    if (!map || typeof map !== 'object') return null;
    var places = (Array.isArray(map.places) ? map.places : []).slice(0, 12).map(function (p) {
      if (!p || !okLat(p.lat) || !okLon(p.lon)) return null;
      var name = str(p.name, 80);
      if (!name) return null;
      return { name: name, title: str(p.title, 160), lat: p.lat, lon: p.lon, region: p.region === true };
    }).filter(Boolean);
    var roads = (Array.isArray(map.roads) ? map.roads : []).slice(0, 3).map(function (r) {
      if (!r || !Array.isArray(r.geometry)) return null;
      var name = str(r.name, 80);
      if (!name) return null;
      var lines = r.geometry.map(function (seg) {
        var coords = (seg && Array.isArray(seg.coords)) ? seg.coords.filter(function (c) {
          return Array.isArray(c) && okLat(c[0]) && okLon(c[1]);
        }) : [];
        return coords.length >= 2 ? { c: str(seg.c, 20), coords: coords } : null;
      }).filter(Boolean);
      return lines.length ? { name: name, title: str(r.title, 80), lines: lines } : null;
    }).filter(Boolean);
    var regions = (Array.isArray(map.regions) ? map.regions : []).slice(0, 12).map(function (r) {
      var name = r && str(r.name, 80);
      if (!name || !Array.isArray(r.bands)) return null;
      var bands = r.bands.slice(0, 12).filter(function (b) {
        return Array.isArray(b) && b.length >= 4 && b.every(function (c) { return Array.isArray(c) && okLat(c[0]) && okLon(c[1]); });
      });
      return bands.length ? { name: name, bands: bands, first: r.first === true } : null;
    }).filter(Boolean);
    return (places.length || roads.length || regions.length)
      ? { places: places, roads: roads, regions: regions, notice: str(map.notice, 400) } : null;
  }

  // ── Link the plain names in the rendered answer ───────────────────────────
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  // Wraps each whole-word occurrence of every name in a text node with a link
  // span. targets: [{ name, kind, idx }]. Skips text already inside a link or
  // control, and the map itself.
  function linkNames(root, targets, skipEl) {
    if (!targets.length) return;
    var sorted = targets.slice().sort(function (a, b) { return b.name.length - a.name.length; });
    var re;
    try {
      re = new RegExp('(^|[^\\p{L}\\p{M}])(' + sorted.map(function (t) { return escapeRe(t.name); }).join('|') +
        ')(?=[^\\p{L}\\p{M}]|$)', 'gu');
    } catch (e) { return; }   // no Unicode property escapes — leave the text plain
    var byName = {};
    sorted.forEach(function (t) { if (!byName[t.name]) byName[t.name] = t; });

    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var el = n.parentElement;
        if (!el || (skipEl && skipEl.contains(el))) return NodeFilter.FILTER_REJECT;
        if (el.closest('a, button, .geo-place-link, sup')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    nodes.forEach(function (node) {
      var text = node.nodeValue;
      re.lastIndex = 0;
      if (!re.test(text)) return;
      re.lastIndex = 0;
      var frag = document.createDocumentFragment();
      var last = 0, m;
      while ((m = re.exec(text))) {
        var start = m.index + m[1].length;
        var t = byName[m[2]];
        if (!t) continue;
        if (start > last) frag.appendChild(document.createTextNode(text.slice(last, start)));
        var span = document.createElement('span');
        span.className = 'geo-place-link geo-' + t.kind + '-link';
        span.setAttribute('role', 'button');
        span.setAttribute('tabindex', '0');
        span.setAttribute('data-geo-kind', t.kind);
        span.setAttribute('data-geo-idx', String(t.idx));
        span.textContent = m[2];
        frag.appendChild(span);
        last = start + m[2].length;
      }
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
  }

  function tooltipNode(name, title) {
    var el = document.createElement('div');
    var b = document.createElement('strong');
    b.textContent = name;
    el.appendChild(b);
    if (title && title !== name) {
      var sub = document.createElement('div');
      sub.className = 'geo-tip-sub';
      sub.textContent = title;
      el.appendChild(sub);
    }
    return el;
  }

  // Keeps a label inside the map. Above its pin when it fits there, else below;
  // slid sideways at an edge, clear of the zoom buttons where there is room, with
  // the arrow still at the pin. Replaces Leaflet's own placement, which centers
  // the label on the pin and lets the map's edge cut it off.
  var TIP_MAX = 240, TIP_EDGE = 4, TIP_GAP = 12, TIP_MARGIN = 6;   // TIP_MARGIN: leaflet.css's gap for the arrow
  function keepTipInside(L, tip) {
    tip._setPosition = function (pos) {
      var map = this._map, el = this._container;
      if (!map || !el) return;
      var size = map.getSize();
      var pin  = map.layerPointToContainerPoint(pos);
      var ctl  = map.zoomControl && map.zoomControl.getContainer();
      var ctlRight  = ctl ? ctl.offsetLeft + ctl.offsetWidth + TIP_EDGE : 0;
      var ctlBottom = ctl ? ctl.offsetTop + ctl.offsetHeight + TIP_EDGE : 0;

      el.style.maxWidth = Math.max(0, Math.min(TIP_MAX, size.x - ctlRight - TIP_EDGE)) + 'px';
      var w = el.offsetWidth, h = el.offsetHeight;
      // A pin dragged out of view takes its label with it.
      var inView = pin.x >= 0 && pin.y >= 0 && pin.x <= size.x && pin.y <= size.y;

      function spot(side) {
        var x = pin.x - w / 2;
        var y = side === 'top' ? pin.y - TIP_GAP - h : pin.y + TIP_GAP;
        if (!inView) return { side: side, x: x, y: y, score: 0 };
        var fits = y >= TIP_EDGE && y + h <= size.y - TIP_EDGE;
        y = Math.max(TIP_EDGE, Math.min(y, size.y - h - TIP_EDGE));
        x = Math.max(TIP_EDGE, Math.min(x, size.x - w - TIP_EDGE));
        var covered = x < ctlRight && y < ctlBottom;
        if (covered && ctlRight + w + TIP_EDGE <= size.x) { x = ctlRight; covered = false; }
        var atPin = pin.x >= x + 10 && pin.x <= x + w - 10;
        return { side: side, x: x, y: y, score: (fits ? 4 : 0) + (covered ? 0 : 2) + (atPin ? 1 : 0) };
      }
      var top = spot('top'), below = spot('bottom');
      var at = below.score > top.score ? below : top;

      L.DomUtil.removeClass(el, 'leaflet-tooltip-top');
      L.DomUtil.removeClass(el, 'leaflet-tooltip-bottom');
      L.DomUtil.addClass(el, 'leaflet-tooltip-' + at.side);
      el.style.setProperty('--geo-tip-arrow', Math.max(10, Math.min(pin.x - at.x, w - 10)) + 'px');
      L.DomUtil.setPosition(el, pos.add([
        at.x - pin.x,
        at.y - pin.y + (at.side === 'top' ? TIP_MARGIN : -TIP_MARGIN),
      ]).round());
    };
  }

  function attributionNode(m) {
    var el = document.createElement('div');
    el.className = 'geo-map-attrib';
    var parts = [
      ['Map: ', 'Digital Atlas of the Roman Empire', 'https://dh.gu.se/dare/', ' (CC BY 4.0)'],
      ['Places: ', 'Pleiades', 'https://pleiades.stoa.org', ' (CC BY)'],
      ['Roads: ', 'Itiner-e', 'https://itiner-e.org', ' (CC BY 4.0)'],
    ];
    if (m.regions.length) parts.push(['Shaded areas: ', 'OpenBible.info', 'https://www.openbible.info/geo/', ' (CC BY 4.0)']);
    parts.forEach(function (p, i) {
      if (i) el.appendChild(document.createTextNode(' · '));
      el.appendChild(document.createTextNode(p[0]));
      var a = document.createElement('a');
      a.href = p[2];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = p[1];
      el.appendChild(a);
      el.appendChild(document.createTextNode(p[3]));
    });
    return el;
  }

  function accentColor() {
    try {
      var v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      return v || '#5C1A28';
    } catch (e) { return '#5C1A28'; }
  }

  function summary(m) {
    var bits = [];
    if (m.regions.length) bits.push(m.regions.length + (m.regions.length === 1 ? ' area' : ' areas'));
    if (m.places.length) bits.push(m.places.length + (m.places.length === 1 ? ' place' : ' places'));
    if (m.roads.length)  bits.push(m.roads.length + (m.roads.length === 1 ? ' road' : ' roads'));
    return bits.join(', ');
  }

  function lineNode(className, text) {
    var el = document.createElement('p');
    el.className = className;
    el.textContent = text;
    return el;
  }

  // A region's one pin must not read as the spot where a whole land was.
  function placeText(p) {
    return p.region ? p.name + ' (a region; the pin only marks its general area)' : p.name;
  }

  function areaText(r) { return r.name + ' (approximate area)'; }

  function svgNode(name, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', name);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }
  // The lines or dots of the i-th land.
  function texturePath(i) {
    var dots = TEXTURES[i].indexOf('h.01') !== -1;
    return svgNode('path', { d: TEXTURES[i], fill: 'none', stroke: TEXTURE_COLOR, 'stroke-width': dots ? 3 : 1.2, 'stroke-linecap': dots ? 'round' : 'butt' });
  }
  // A small sample of a land's shading, beside its name in the list.
  function swatchNode(i) {
    var svg = svgNode('svg', { 'class': 'geo-map-swatch', viewBox: '0 0 24 12', 'aria-hidden': 'true', focusable: 'false' });
    svg.appendChild(svgNode('rect', { width: 24, height: 12, fill: AREA_COLOR, 'fill-opacity': 0.45 }));
    if (TEXTURES[i]) {
      [0, TEXTURE_SIZE].forEach(function (x) {
        var g = svgNode('svg', { x: x, width: TEXTURE_SIZE, height: TEXTURE_SIZE });
        g.appendChild(texturePath(i));
        svg.appendChild(g);
      });
    }
    return svg;
  }

  // Every place on the map by name, shaded lands first. Two places of one name
  // (Antioch) also show the name each has in the place data.
  function placeListNode(regions, places, onPress) {
    var el = document.createElement('div');
    el.className = 'geo-map-places';
    el.appendChild(lineNode('geo-map-places-label', regions.length + places.length === 1 ? 'Place shown' : 'Places shown'));
    var ul = document.createElement('ul');
    function item(text, kind, i) {
      var li  = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'geo-map-place';
      btn.textContent = text;
      if (kind === 'region' && regions.length > 1) btn.insertBefore(swatchNode(i % TEXTURES.length), btn.firstChild);
      btn.addEventListener('click', function () { onPress(kind, i); });
      li.appendChild(btn);
      ul.appendChild(li);
    }
    regions.forEach(function (r, i) { item(areaText(r), 'region', i); });
    places.forEach(function (p, i) {
      var twin = !p.region && places.some(function (q, j) { return j !== i && q.name === p.name; });
      item(twin && p.title && p.title !== p.name ? p.name + ' (' + p.title + ')' : placeText(p), 'place', i);
    });
    el.appendChild(ul);
    return el;
  }

  // ── Attach a map under an answer ──────────────────────────────────────────
  function attach(body, rawMap, opts) {
    var m = cleanMap(rawMap);
    if (!body || !m) return;

    var wrap = document.createElement('div');
    wrap.className = 'geo-map-wrap';

    var head = document.createElement('div');
    head.className = 'geo-map-head';
    var label = document.createElement('span');
    label.className = 'geo-map-label';
    label.textContent = 'Map · ' + summary(m);
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'geo-map-toggle';
    head.appendChild(label);
    head.appendChild(toggle);

    var frame = document.createElement('div');
    frame.className = 'geo-map-frame';
    var canvas = document.createElement('div');
    canvas.className = 'geo-map';
    if (m.notice) frame.appendChild(lineNode('geo-map-notice', m.notice));
    frame.appendChild(canvas);
    // Shown once some of the base map has loaded: until then no names are printed.
    var printed = lineNode('geo-map-printed', BASE_MAP.printedNames || '');
    printed.hidden = true;
    frame.appendChild(printed);
    if (m.places.length || m.regions.length) {
      frame.appendChild(placeListNode(m.regions, m.places, function (kind, i) {
        // On a short screen the map may be scrolled out of sight above its list.
        if (canvas.scrollIntoView) canvas.scrollIntoView({ block: 'nearest' });
        focusTarget(kind, i);
      }));
    }
    frame.appendChild(attributionNode(m));

    var bare = !!(opts && opts.bare);
    if (bare) wrap.classList.add('geo-map-wrap--bare');
    else wrap.appendChild(head);
    wrap.appendChild(frame);

    // Under the answer text, above the provenance caption when there is one.
    var src = body.querySelector('.ucp-src');
    if (src) body.insertBefore(wrap, src); else body.appendChild(wrap);

    var targets = [];
    m.regions.forEach(function (r, i) { targets.push({ name: r.name, kind: 'region', idx: i }); });
    m.places.forEach(function (p, i) { targets.push({ name: p.name, kind: 'place', idx: i }); });
    m.roads.forEach(function (r, i)  { targets.push({ name: r.name, kind: 'road',  idx: i }); });
    if (!opts || opts.linkNames !== false) linkNames(body, targets, wrap);

    var lmap = null, markers = [], roadBounds = [], building = null, wanted = -1;
    var areas = [], topArea = -1;   // [{ bounds, heart, shape, tip, texture }]; the land last pressed

    // Shading and land names lie under the pins and roads (Leaflet's overlayPane, 400).
    function addAreas(L) {
      if (!m.regions.length) return;
      lmap.createPane('geoRegionPane').style.zIndex = 350;
      lmap.createPane('geoRegionTexturePane').style.zIndex = 355;   // not blurred, unlike the shading
      lmap.createPane('geoRegionLabelPane').style.zIndex = 360;
      m.regions.forEach(function (r, i) {
        var last, texture = m.regions.length > 1 && TEXTURES[i % TEXTURES.length] ? 'geo-texture-' + (++textureCount) : '';
        var bounds = L.latLngBounds(r.bands[0]);
        r.bands.forEach(function (band) {
          last = L.polygon(band, {
            pane: 'geoRegionPane', stroke: false, fillColor: AREA_COLOR, fillOpacity: 0.065, interactive: false,
          }).addTo(lmap);
          // On every band too, so the lines or dots fade outward with the shading.
          if (texture) {
            L.polygon(band, {
              pane: 'geoRegionTexturePane', stroke: false, fillColor: 'url(#' + texture + ')', fillOpacity: 0.08, interactive: false,
            }).addTo(lmap);
          }
        });
        var text = document.createElement('span');
        text.textContent = r.name;
        var heart = last.getBounds().getCenter();
        var tip = L.tooltip({
          pane: 'geoRegionLabelPane', permanent: true, direction: 'center', opacity: 0.85, className: 'geo-region-label',
        }).setLatLng(heart).setContent(text).addTo(lmap);
        areas.push({ bounds: bounds, heart: heart, shape: r.bands[Math.floor(r.bands.length / 2)], tip: tip, texture: texture });
      });
      lmap.on('moveend resize', spaceAreaLabels);
    }

    // The patterns those bands are filled with. Leaflet makes the drawing they belong in
    // only once the map has a view, so this comes after it.
    function addTextures() {
      var pane = lmap.getPane('geoRegionTexturePane'), svg = pane && pane.querySelector('svg');
      if (!svg) return;
      areas.forEach(function (a, i) {
        if (!a.texture) return;
        var pattern = svgNode('pattern', { id: a.texture, width: TEXTURE_SIZE, height: TEXTURE_SIZE, patternUnits: 'userSpaceOnUse' });
        pattern.appendChild(texturePath(i % TEXTURES.length));
        svg.insertBefore(pattern, svg.firstChild);
      });
    }

    // Is a point of the map view inside this ring of [lat, lon]?
    function insideRing(pt, ring) {
      var inside = false;
      var pts = ring.map(function (c) { return lmap.latLngToContainerPoint(c); });
      for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        if ((pts[i].y > pt.y) !== (pts[j].y > pt.y) &&
            pt.x < (pts[j].x - pts[i].x) * (pt.y - pts[i].y) / (pts[j].y - pts[i].y) + pts[i].x) inside = !inside;
      }
      return inside;
    }

    // Each land's name goes at its heart, or a little off it but still well inside the
    // land, where it covers the fewest pins. (Names printed on the base map are part of
    // its pictures and can't be read here.) Neighbouring lands' names would run together
    // on a wide view: where they still meet, the land last pressed keeps its name, then
    // the earlier in the list; the others are still named there.
    var LABEL_STEPS = [[0, 0], [0, -1], [0, 1], [0, -2], [0, 2], [-0.5, 0], [0.5, 0], [0, -3], [0, 3]];
    function spaceAreaLabels() {
      var kept = [];
      var pins = markers.map(function (mk) { return lmap.latLngToContainerPoint(mk.getLatLng()); });
      areas.map(function (_a, i) { return i; })
        .sort(function (a, b) { return (b === topArea) - (a === topArea) || a - b; })
        .forEach(function (i) {
          var el = areas[i].tip.getElement();
          if (!el) return;
          var w = el.offsetWidth, h = el.offsetHeight;
          var heart = lmap.latLngToContainerPoint(areas[i].heart), best = null;
          LABEL_STEPS.forEach(function (s, n) {
            var x = heart.x + s[0] * w, y = heart.y + s[1] * h;
            if (n && !insideRing({ x: x, y: y }, areas[i].shape)) return;
            var r = { x: x, y: y, left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
            if (kept.some(function (k) {
              return r.left < k.right && k.left < r.right && r.top < k.bottom && k.top < r.bottom;
            })) return;
            r.covers = pins.filter(function (p) {
              return p.x > r.left - 8 && p.x < r.right + 8 && p.y > r.top - 8 && p.y < r.bottom + 8;
            }).length;
            if (!best || r.covers < best.covers) best = r;
          });
          el.style.visibility = best ? '' : 'hidden';
          if (!best) return;
          kept.push(best);
          areas[i].tip.setLatLng(best.x === heart.x && best.y === heart.y ? areas[i].heart : lmap.containerPointToLatLng([best.x, best.y]));
        });
    }

    function build() {
      if (lmap) return Promise.resolve(lmap);
      if (building) return building;
      building = loadLeaflet().then(function (L) {
        lmap = L.map(canvas, {
          minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM,
          attributionControl: false,   // attribution is the line under the map
          scrollWheelZoom: false,      // don't hijack the panel's scrolling
          worldCopyJump: false,
        });
        var tiles = L.tileLayer(BASE_MAP.url, { minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM, maxNativeZoom: 11 });
        // A tile that fails (offline, outside the atlas) just stays blank —
        // pins and roads still show on the parchment background.
        tiles.on('tileerror', function (e) { if (e && e.tile) e.tile.style.visibility = 'hidden'; });
        if (BASE_MAP.printedNames) tiles.once('tileload', function () { printed.hidden = false; });
        tiles.addTo(lmap);

        // One label at a time, so labels never cover each other; the open one is
        // placed again as the map moves or changes size.
        var openTip = null;
        lmap.on('tooltipopen', function (e) {
          if (e.tooltip.options.permanent) return;   // a land's name stays
          var prev = openTip;
          openTip = e.tooltip;
          if (prev && prev !== openTip) prev.close();
        });
        lmap.on('tooltipclose', function (e) { if (openTip === e.tooltip) openTip = null; });
        lmap.on('move resize', function () { if (openTip) openTip.update(); });

        var accent = accentColor();
        var all = [];

        m.roads.forEach(function (r, i) {
          var b = null;
          r.lines.forEach(function (ln) {
            var pl = L.polyline(ln.coords, {
              color: accent, weight: 3, opacity: 0.8,
              dashArray: ln.c === 'Hypothetical' ? '5 6' : null,
            }).addTo(lmap);
            pl.bindTooltip(tooltipNode(r.name, r.title), { sticky: true, className: 'geo-tip' });
            keepTipInside(L, pl.getTooltip());
            b = b ? b.extend(pl.getBounds()) : L.latLngBounds(pl.getBounds().getSouthWest(), pl.getBounds().getNorthEast());
          });
          roadBounds[i] = b;
          if (b) { all.push(b.getSouthWest()); all.push(b.getNorthEast()); }
        });

        m.places.forEach(function (p, i) {
          var mk = L.circleMarker([p.lat, p.lon], {
            radius: 6, weight: 2, color: accent, fillColor: '#F1E6CC', fillOpacity: 1,
          }).addTo(lmap);
          mk.bindTooltip(tooltipNode(placeText(p), p.title), { className: 'geo-tip' });
          keepTipInside(L, mk.getTooltip());
          markers[i] = mk;
          all.push(L.latLng(p.lat, p.lon));
        });

        addAreas(L);
        var first = m.regions.some(function (r) { return r.first; });
        if (first) all = [];   // open on what the reader highlighted; the list reaches the rest
        areas.forEach(function (a, i) {
          if (!first || m.regions[i].first) { all.push(a.bounds.getSouthWest()); all.push(a.bounds.getNorthEast()); }
        });

        var bounds = L.latLngBounds(all);
        if (all.length === 1) lmap.setView(all[0], 7);
        else lmap.fitBounds(bounds, { padding: [24, 24], maxZoom: FIT_MAX_ZOOM });
        addTextures();
        spaceAreaLabels();

        // The panel is resizable — keep Leaflet's idea of its size current.
        if (global.ResizeObserver) {
          new ResizeObserver(function () { if (lmap) lmap.invalidateSize(); }).observe(canvas);
        }
        return lmap;
      }).catch(function () {
        building = null;
        frame.classList.add('geo-map-failed');
        return null;
      });
      return building;
    }

    function setHidden(hidden) {
      frame.style.display = hidden ? 'none' : '';
      toggle.textContent  = hidden ? 'Show map' : 'Hide map';
      toggle.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      if (!hidden) build().then(function (map) { if (map) map.invalidateSize(); });
    }

    toggle.addEventListener('click', function () {
      var hide = frame.style.display !== 'none';
      setPrefHidden(hide);
      setHidden(hide);
    });

    function focusTarget(kind, idx) {
      if (frame.style.display === 'none') { setPrefHidden(false); setHidden(false); }
      build().then(function (map) {
        if (!map) return;
        if (kind === 'place' && markers[idx]) {
          var ll = markers[idx].getLatLng();
          wanted = idx;   // pressed again before the map arrives: only the last one's label opens
          markers[idx].openTooltip();
          map.once('moveend', function () { if (wanted === idx) markers[idx].openTooltip(); });
          map.flyTo(ll, Math.max(map.getZoom(), 7), { duration: 0.6 });
        } else if (kind === 'region' && areas[idx]) {
          wanted = -1;
          topArea = idx;
          map.flyToBounds(areas[idx].bounds, { padding: [16, 16], maxZoom: FIT_MAX_ZOOM, duration: 0.6 });
        } else if (kind === 'road' && roadBounds[idx]) {
          map.flyToBounds(roadBounds[idx], { padding: [20, 20], maxZoom: FIT_MAX_ZOOM, duration: 0.6 });
        }
      });
    }

    function onLink(e) {
      var t = e.target.closest && e.target.closest('.geo-place-link');
      if (!t || !body.contains(t)) return;
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      focusTarget(t.getAttribute('data-geo-kind'), parseInt(t.getAttribute('data-geo-idx'), 10));
    }
    body.addEventListener('click', onLink);
    body.addEventListener('keydown', onLink);

    setHidden(bare ? false : prefHidden());
  }

  global.IronInkGeoMap = { attach: attach };
})(window);
