'use strict';
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const palettes = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, v[4].map(rgb)]));
function color(v, st, p) {
  let i = 1;
  while (i < st.length - 1 && v > st[i]) i++;
  let f = Math.max(0, Math.min(1, (v - st[i - 1]) / (st[i] - st[i - 1])));
  return p[i].map((c, j) => c * f + p[i - 1][j] * (1 - f));
}
// Use a lighter terrain budget on phones, including landscape orientation.
const light3D = matchMedia('(max-width: 760px), (pointer: coarse) and (max-width: 1180px)').matches;
// Restore the current tab's 2D viewport before starting any weather calls.
function savedView() {
  try {
    const view = JSON.parse(sessionStorage.getItem('luode-view-v1'));
    const valid = (lat, lng) =>
      Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85.0512 && Math.abs(lng) <= 180;
    if (
      !view ||
      !Number.isInteger(view.zoom) ||
      view.zoom < 2 ||
      view.zoom > 17 ||
      !Array.isArray(view.center) ||
      !valid(...view.center) ||
      !Array.isArray(view.pin) ||
      !valid(view.pin[2], view.pin[3]) ||
      typeof view.pin[0] !== 'string' ||
      typeof view.pin[1] !== 'string'
    )
      return;
    // A one-time fix restored in a later visit is no longer a current position.
    if (view.pin[0] === 'My location') view.pin = ['Map point', 'Previous location', view.pin[2], view.pin[3]];
    return view;
  } catch {}
}
const previousView = savedView();
if (previousView)
  place = presets.find((p) => locationKey(p) === locationKey(previousView.pin)) || previousView.pin;
function rememberView() {
  if (offlineMode || glReady || relief) return;
  const { lat, lng } = map.getCenter().wrap();
  try {
    sessionStorage.setItem(
      'luode-view-v1',
      JSON.stringify({ pin: place, center: [lat, lng], zoom: map.getZoom() }),
    );
  } catch {}
}
const map = L.map('map', {
  center: previousView?.center || [place[2], place[3]],
  zoom: previousView?.zoom ?? 11,
  minZoom: 2,
  maxZoom: 17,
  zoomControl: false,
  worldCopyJump: true,
  preferCanvas: true,
  attributionControl: true,
});
map.attributionControl.setPrefix(false);
const bases = {
  imagery: ['World_Imagery', 19],
  mono: ['World_Street_Map', 19],
  topo: ['World_Topo_Map', 19],
  relief: [null, 14],
};
const terrainURL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const demCredit =
  'DEM: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen &amp; sources</a>';
const mapCredit =
  'Tiles © <a target="_blank" rel="noopener" href="https://www.esri.com/">Esri &amp; contributors</a>';
let marker,
  relief = null,
  base,
  gl = null,
  glReady = false,
  glPin,
  glLoading = false,
  movingMap = false,
  tileNote = '',
  demNote = '',
  gpuNote = '',
  missingNote = '';
const terrains = new Map(),
  heightTiles = new Map();
// Esri's pre-rendered shaded relief can return placeholder images at resort zooms.
const baseUrl = (key) =>
  key === 'relief'
    ? 'luodeterrain://relief/{z}/{x}/{y}'
    : 'https://server.arcgisonline.com/ArcGIS/rest/services/' + bases[key][0] + '/MapServer/tile/{z}/{y}/{x}';
function activity() {
  const msg = [gpuNote, tileNote, demNote, gridNote, missingNote].filter(Boolean).join(' · ');
  $('activity').textContent = msg;
}
function glBaseSource(key) {
  return {
    type: 'raster',
    tiles: [baseUrl(key)],
    maxzoom: bases[key][1],
    tileSize: 256,
    attribution: key === 'relief' ? demCredit : mapCredit,
  };
}
function glBaseLayer(key) {
  const mono = key === 'mono';
  return {
    id: 'base',
    type: 'raster',
    source: 'base',
    paint: {
      'raster-brightness-max': mono ? 0.94 : 0.88,
      'raster-saturation': mono ? -1 : -0.12,
      'raster-contrast': mono ? -0.1 : 0,
      'raster-fade-duration': 0,
    },
  };
}
function switchGlBase(key) {
  // Keep the basemap below all terrain overlays and respect its native zoom limit.
  gl.removeLayer('base');
  gl.removeSource('base');
  gl.addSource('base', glBaseSource(key));
  gl.addLayer(glBaseLayer(key), gl.getStyle().layers[0]?.id);
}
function baseLayer(k) {
  if (base) map.removeLayer(base);
  tileNote = '';
  activity();
  document.querySelector('.frame').dataset.base = k;
  base =
    k === 'relief'
      ? new TerrainSurface({
          kind: 'relief',
          maxNativeZoom: bases[k][1],
          maxZoom: 17,
          attribution: demCredit,
        })
      : L.tileLayer(baseUrl(k), {
          className: k === 'mono' ? 'monochrome-map' : '',
          maxNativeZoom: bases[k][1],
          maxZoom: 17,
          attribution: mapCredit,
        });
  if (!glReady && !relief) base.addTo(map);
  let errors = 0,
    loaded = 0;
  const ref = base;
  base
    .on('loading', () => {
      errors = loaded = 0;
    })
    .on('tileload', () => loaded++)
    .on('tileerror', () => errors++)
    .on('load', () => {
      if (ref === base) {
        tileNote =
          errors && !loaded
            ? 'Basemap unavailable · try another map'
            : errors
              ? 'Some map tiles unavailable'
              : '';
        activity();
      }
    });
  if (glReady) switchGlBase(k);
  if (relief) relief.schedule();
}
function pin() {
  relief?.pin();
  const ll = [place[2], place[3]],
    label = document.createElement('span');
  label.textContent = place[0];
  if (marker) marker.remove();
  marker = L.marker(ll, {
    icon: L.divIcon({ className: 'pin', iconSize: [12, 12], iconAnchor: [6, 6] }),
    interactive: false,
    keyboard: false,
  })
    .addTo(map)
    .bindTooltip(label, { permanent: true, direction: 'right', offset: [9, 0], className: 'point-label' });
  if (glReady) {
    glPin?.remove();
    const dot = document.createElement('div');
    dot.className = 'pin gl-pin';
    dot.append(label.cloneNode(true));
    glPin = new maplibregl.Marker({ element: dot }).setLngLat([ll[1], ll[0]]).addTo(gl);
  }
}
function box() {
  if (relief?.scene) {
    const { center, units, span } = relief.scene,
      r = span * 1.35;
    return [(center.x - r) / units, (center.y - r) / units, (center.x + r) / units, (center.y + r) / units];
  }
  const b = glReady ? gl.getBounds() : map.getBounds();
  return [...world(b.getNorthWest()), ...world(b.getSouthEast())];
}
function viewLocation(ll, z) {
  if (glReady) gl.jumpTo({ center: [ll[1], ll[0]], zoom: z - 1 });
  else map.setView(ll, z, { animate: false });
}
function screenPoint(ll) {
  if (relief) return relief.project(ll);
  return glReady ? gl.project([ll.lng, ll.lat]) : map.latLngToContainerPoint(ll);
}
function pointerLocation(event) {
  if (relief) return relief.location(event);
  if (!glReady) return map.mouseEventToLatLng(event);
  const b = $('glmap').getBoundingClientRect(),
    ll = gl.unproject([event.clientX - b.left, event.clientY - b.top]);
  return L.latLng(ll.lat, ll.lng);
}
const field = $('surface'),
  particles = $('particles'),
  fctx = field.getContext('2d'),
  pctx = particles.getContext('2d');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let trackKey;
let motionOn = !reduce.matches,
  raf = 0,
  tracks = [],
  flow = [],
  cols = 0,
  rows = 0,
  W = 0,
  H = 0,
  last = 0;
function clearSurface() {
  gridDetail.clear();
  cancelAnimationFrame(raf);
  fctx.clearRect(0, 0, field.width, field.height);
  pctx.clearRect(0, 0, W, H);
  flow = [];
}

// Reproject the weather grid once per settled camera, in screen coordinates.
// Projecting a coarse mesh avoids a synchronous GPU read for each sample.
// The animated canvas stays outside MapLibre, so the terrain can go idle.
let weatherMesh;
function screenWeather(bounds) {
  if (weatherMesh && weatherMesh.cols === cols && weatherMesh.rows === rows) return weatherMesh;
  const [west, north, east, south] = bounds;
  const nx = light3D ? 28 : 48,
    ny = light3D ? 22 : 40,
    vertices = [];
  const bearing = (gl.getBearing() * Math.PI) / 180,
    cb = Math.cos(bearing),
    sb = Math.sin(bearing);
  const ct = Math.cos((gl.getPitch() * Math.PI) / 180);
  const depth = new Float64Array(cols * rows).fill(Infinity);
  const positions = new Array(cols * rows);
  for (let j = 0; j <= ny; j++) {
    const v = north + ((south - north) * j) / ny,
      lat = coords(0, v)[0];
    for (let i = 0; i <= nx; i++) {
      const u = west + ((east - west) * i) / nx,
        screen = gl.project([360 * u - 180, lat]);
      vertices.push({
        x: (screen.x * (cols - 1)) / W,
        y: (screen.y * (rows - 1)) / H,
        u,
        v,
        d: u * sb - v * cb,
      });
    }
  }
  function triangle(a, b, c) {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      ex = c.x - a.x,
      ey = c.y - a.y;
    const det = dx * ey - dy * ex;
    if (!(det > 1e-6) || !Number.isFinite(det)) return;
    const minX = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x))),
      maxX = Math.min(cols - 1, Math.floor(Math.max(a.x, b.x, c.x)));
    const minY = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y))),
      maxY = Math.min(rows - 1, Math.floor(Math.max(a.y, b.y, c.y)));
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const p = ((x - a.x) * ey - (y - a.y) * ex) / det,
          q = ((y - a.y) * dx - (x - a.x) * dy) / det,
          r = 1 - p - q;
        if (p < -1e-6 || q < -1e-6 || r < -1e-6) continue;
        const idx = y * cols + x,
          d = r * a.d + p * b.d + q * c.d;
        if (d >= depth[idx]) continue;
        depth[idx] = d;
        positions[idx] = [r * a.u + p * b.u + q * c.u, r * a.v + p * b.v + q * c.v];
      }
  }
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      const i = y * (nx + 1) + x,
        j = i + nx + 1;
      triangle(vertices[i], vertices[i + 1], vertices[j]);
      triangle(vertices[j], vertices[i + 1], vertices[j + 1]);
    }
  weatherMesh = { cols, rows, positions, cb, sb, ct };
  return weatherMesh;
}
function weatherNode(r, stamp, enabled) {
  if (!r) return null;
  const i = sampleAt(r, stamp),
    h = r.hourly,
    dir = readValue(h, i, 'wind_direction_10m'),
    spd = readValue(h, i, 'wind_speed_10m'),
    a = (dir * Math.PI) / 180;
  const wind = spd != null && dir != null ? spd : 0;
  return [
    -Math.sin(a) * wind,
    Math.cos(a) * wind,
    readValue(h, i, 'snowfall') || 0,
    readValue(h, i, 'precipitation') || 0,
    ...enabled.map((id) => readValue(h, i, defs[id][2])),
  ];
}
const patchy = new Set([
  'fresh',
  'future',
  'precip',
  'snow',
  'depth',
  'clouds',
  'high',
  'midCloud',
  'low',
  'sun',
  'rainSnow',
]);
function drawField() {
  layerSupport.sync();
  missingNote = '';
  const surfaceGrid = pastMap ? pastMap.grid : grid;
  const enabled = pastMap ? [pastMap.metric] : weatherLayers();
  const size = map.getSize();
  if (!surfaceGrid || movingMap || relief?.adjusting || !enabled.length || !size.x || !size.y) {
    clearSurface();
    activity();
    return;
  }
  gridDetail.clear();
  cancelAnimationFrame(raf);
  W = size.x;
  H = size.y;
  const terrainView = Boolean(glReady || relief);
  const step = terrainView ? Math.max(12, Math.ceil(Math.max(W, H) / 145)) : 8;
  cols = Math.ceil(W / step) + 1;
  rows = Math.ceil(H / step) + 1;
  const historic = pastMap && pastStyle();
  const stamp = stampTime(),
    readNode = historic ? (row) => pastValue(row, pastMap.metric) : (row) => weatherNode(row, stamp, enabled);
  const nodes = surfaceGrid.nodes.map(readNode),
    b = box(),
    mesh = glReady ? screenWeather(b) : null,
    view = mesh || relief?.scene,
    g = surfaceGrid.bounds,
    n = surfaceGrid.n,
    img = fctx.createImageData(cols, rows);
  gridDetail.prepare(surfaceGrid, b, enabled, readNode, historic);
  const available = enabled.map(() => false);
  flow = new Array(cols * rows);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const pos = mesh
        ? mesh.positions[y * cols + x]
        : relief
          ? relief.lookup(x / (cols - 1), y / (rows - 1))
          : [b[0] + (x / (cols - 1)) * (b[2] - b[0]), b[1] + (y / (rows - 1)) * (b[3] - b[1])];
      if (!pos) continue;
      const gx = ((pos[0] - g[0]) / (g[2] - g[0])) * (n - 1);
      const gy = ((pos[1] - g[1]) / (g[3] - g[1])) * (nodes.length / n - 1);
      if (!inModelDomain(surfaceGrid, pos[0], pos[1])) continue;
      const cell =
        gridDetail.lookup(pos[0], pos[1]) ||
        (surfaceGrid.layout ? surfaceCell(surfaceGrid, pos[0], pos[1], nodes) : gridCell(gx, gy, n, nodes));
      if (!cell) continue;
      if (historic) {
        const value = blendPast(cell);
        if (value == null) continue;
        available[0] = true;
        const { stops, palette, cumulative } = historic;
        const alpha = pastMap.alpha * (cumulative ? Math.min(1, value / stops[1]) : 1);
        if (alpha > 0) img.data.set([...color(value, stops, palette), 255 * alpha], 4 * (y * cols + x));
        continue;
      }
      const { neighbors, weights } = cell;
      const sample = neighbors[0].map((_, j) => {
        if (neighbors.some((v, k) => weights[k] > 1e-10 && v[j] === null)) return null;
        return neighbors.reduce((s, v, k) => s + v[j] * weights[k], 0);
      });
      const i = y * cols + x;
      if (view) {
        const { cb, sb, ct } = view,
          [u, v] = sample;
        sample[0] = cb * u + sb * v;
        sample[1] = ct * (cb * v - sb * u);
      }
      flow[i] = sample;
      let amount = 0;
      const mix = [0, 0, 0];
      enabled.forEach((id, j) => {
        const v = sample[4 + j];
        if (v == null) return;
        available[j] = true;
        const stops = defs[id][3],
          c = color(v, stops, palettes[id]);
        const a = opacity[id] * (patchy.has(id) ? Math.max(0, Math.min(1, v / stops[1])) : 1);
        for (let ch = 0; ch < 3; ch++) mix[ch] = mix[ch] * (1 - a) + c[ch] * a;
        amount = amount * (1 - a) + a;
      });
      if (amount) img.data.set([...mix.map((x) => x / amount), 255 * amount], i * 4);
    }

  const unavailable = enabled.filter((_, i) => !available[i]);
  if (unavailable.length && !gridNote)
    missingNote = historic
      ? 'History unavailable for this date'
      : unavailable.map((id) => defs[id][0]).join(', ') + ' unavailable at this time';
  activity();
  // Forecast hours and history days are already in the grid. Replace all
  // pixels (including new gaps) together without clearing the previous field.
  if (field.width !== cols) field.width = cols;
  if (field.height !== rows) field.height = rows;
  fctx.putImageData(img, 0, 0);
  const animated = animationLayer() ? enabled.filter((_, i) => available[i]) : [];
  const modes = [
    animated.findLast((k) => k === 'wind' || k === 'gust'),
    animated.findLast((k) => k === 'precip' || k === 'snow'),
  ].filter(Boolean);
  // A new detail batch changes the field without changing the camera.
  // Keep the existing particle trails while the samples arrive.
  if (!modes.length) {
    pctx.resetTransform();
    pctx.clearRect(0, 0, particles.width, particles.height);
    return;
  }
  const dpr = terrainView ? Math.min(1, 1800 / Math.max(W, H)) : Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.floor(W * dpr), height = Math.floor(H * dpr);
  if (particles.width !== width) particles.width = width;
  if (particles.height !== height) particles.height = height;
  pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const key = [W, H, currentModel.id, ...modes].join('/');
  if (trackKey !== key) {
    trackKey = key;
    tracks = Array.from(
      {
        length: Math.min(
          terrainView ? (light3D ? 195 : 750) : 2300,
          Math.ceil((W * H) / (terrainView ? 950 : modes.length > 1 ? 350 : 470)),
        ),
      },
      (_, i) => spawn(modes[i % modes.length]),
    );
    for (let n = 0; n < 9; n++) advance(0.045);
  }
  last = performance.now();
  paint(last, true);
}
function spawn(id) {
  return {
    id,
    x: Math.random() * W,
    y: Math.random() * H,
    age: Math.random(),
    max: 1.9 + Math.random() * 2,
    trail: [],
    phase: Math.random() * 6.28,
  };
}
function sample(p) {
  return p.x < 0 || p.y < 0 || p.x >= W || p.y >= H
    ? null
    : flow[
        Math.min(rows - 1, Math.floor((p.y / H) * (rows - 1))) * cols +
          Math.min(cols - 1, Math.floor((p.x / W) * (cols - 1)))
      ];
}
function advance(dt) {
  for (let i = 0; i < tracks.length; i++) {
    const p = tracks[i],
      id = p.id,
      s = sample(p);
    if (!s || p.age > p.max) {
      tracks[i] = spawn(id);
      continue;
    }
    p.trail.push([p.x, p.y]);
    if (p.trail.length > 10) p.trail.shift();
    p.age += dt;
    if (id === 'wind' || id === 'gust') {
      p.x += s[0] * dt * 4.8;
      p.y += s[1] * dt * 4.8;
    } else {
      p.x += (s[0] * 2 + Math.sin(p.phase + p.age) * 3) * dt;
      p.y += (s[2] > 0.01 ? 15 : 70) * dt;
    }
  }
}
function paint(stamp, still = false) {
  cancelAnimationFrame(raf);
  if (movingMap || !flow.length || !animationLayer()) return;
  if (!still && (glReady || relief) && stamp - last < (light3D ? 48 : 32)) {
    if (motionOn && !document.hidden) raf = requestAnimationFrame(paint);
    return;
  }
  if (!still) advance(Math.min(0.06, (stamp - last) / 1000));
  last = stamp;
  pctx.clearRect(0, 0, W, H);
  const mono = offlinePack || $('basemap').value === 'mono';
  const windColor = mono ? '#24353e' : '#e7ffef';
  pctx.fillStyle = mono ? '#314653' : '#effbfd';
  pctx.lineWidth = 1.45;
  pctx.lineCap = 'round';
  const layers = weatherLayers();
  for (const p of tracks) {
    const s = sample(p),
      id = p.id;
    if (!s || !p.trail.length || s[4 + layers.indexOf(id)] == null) continue;
    pctx.globalAlpha = Math.min(0.93, 0.31 + p.age * 0.28) * Math.min(1, opacity[id] * 2.6);
    if (id === 'snow' || id === 'precip') {
      pctx.strokeStyle = mono ? '#234965' : '#b8e4ff';
      const v = id === 'snow' ? s[2] : s[3];
      if (v < 0.025 || p.phase / 6.28 > Math.min(1, Math.sqrt(v))) continue;
      if (s[2] > 0.01) {
        pctx.beginPath();
        pctx.arc(p.x, p.y, 1.55, 0, Math.PI * 2);
        pctx.fill();
        continue;
      }
    } else {
      if (Math.hypot(s[0], s[1]) < 0.15) continue;
      pctx.strokeStyle = windColor;
    }
    pctx.beginPath();
    const history = id === 'precip' ? p.trail.slice(-3) : p.trail;
    pctx.moveTo(...history[0]);
    for (let j = 1; j < history.length; j++) pctx.lineTo(...history[j]);
    pctx.lineTo(p.x, p.y);
    pctx.stroke();
  }
  pctx.globalAlpha = 1;
  if (motionOn && !document.hidden) raf = requestAnimationFrame(paint);
}
function readTerrain(ll) {
  if (relief) return relief.reading(ll);
  if (!glReady) return (base?.readingAt ? base : terrains.values().next().value)?.readingAt(map, ll);
  for (let zoom = 14; zoom >= 0; zoom--) {
    const p = map.project(ll.wrap(), zoom).floor(),
      x = Math.floor(p.x / 256),
      y = Math.floor(p.y / 256);
    const z = heightTiles.get([zoom, x, y].join('/'));
    if (z) return terrainAt(z, p.x - x * 256, p.y - y * 256, pixelWidth({ y, z: zoom }, p.y - y * 256));
  }
}
function syncTerrain() {
  demNote = '';
  for (const key of ['slope', 'aspect']) {
    if (terrains.has(key) && (!active.has(key) || glReady || relief)) {
      terrains.get(key).remove();
      terrains.delete(key);
    }
    if (relief) continue;
    if (glReady) {
      if (!active.has(key) && gl.getLayer(key)) {
        gl.removeLayer(key);
        gl.removeSource(key);
      }
      if (!active.has(key)) continue;
      if (!gl.getLayer(key)) {
        gl.addSource(key, {
          type: 'raster',
          tiles: ['luodeterrain://' + key + '/{z}/{x}/{y}'],
          tileSize: 256,
          maxzoom: 14,
        });
        gl.addLayer(
          { id: key, type: 'raster', source: key },
          gl.getLayer('ski-areas') ? 'ski-areas' : undefined,
        );
      }
      gl.setPaintProperty(key, 'raster-opacity', opacity[key]);
    } else if (active.has(key)) {
      if (!terrains.has(key)) {
        const surface = new TerrainSurface({
          kind: key,
          zIndex: 4,
          maxNativeZoom: offlinePack?.area.z ?? 14,
          ...(offlinePack ? localTileOptions() : {}),
          maxZoom: 17,
          attribution: demCredit,
        });
        surface
          .on('tileload load', renderInspection)
          .on('tileerror', () => {
            demNote = 'Some elevation tiles unavailable';
            activity();
          })
          .addTo(map);
        terrains.set(key, surface);
      }
      terrains.get(key).setOpacity(opacity[key]);
    }
  }
  relief?.queue();
  activity();
}
let reloadTimer, settleTimer;
function cameraMoved() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    if (!glReady || gl.isMoving()) return;
    weatherMesh = null;
    viewportChange();
  }, 95);
}
function startMove() {
  skiMap.moving();
  imageryMap.moving();
  trackKey = null;
  clearTimeout(settleTimer);
  weatherMesh = null;
  movingMap = true;
  mapTools.moving();
  clearSurface();
  clearTimeout(reloadTimer);
  cancelGrid();
  leaveHover();
  $('inspection').hidden = true;
}
function viewportChange() {
  rememberView();
  movingMap = false;
  mapTools.draw();
  modelChooser.moved();
  imageryMap.viewport();
  skiMap.refresh();
  drawField();
  renderInspection();
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => loadGrid(), offlineMode ? 0 : 300);
}
map
  .on('movestart zoomstart', () => {
    if (!glReady) startMove();
  })
  .on('moveend resize', () => {
    if (relief) relief.schedule();
    else if (!glReady) viewportChange();
  });
let mapLibrary,
  bootGeneration = 0,
  cancelBoot;
async function load3D() {
  if (!mapLibrary)
    mapLibrary = new Promise((resolve, reject) => {
      const js = document.createElement('script');
      js.src = 'vendor/maplibre-gl.js';
      js.onload = () => {
        maplibregl.addProtocol('luodeterrain', async ({ url }) => {
          const [kind, z, x, y] = url.slice('luodeterrain://'.length).split('/');
          const tile = await new Promise((ok, fail) =>
            new TerrainSurface({ kind }).createTile({ z: +z, x: +x, y: +y }, (err, item) =>
              err ? fail(err) : ok(item),
            ),
          );
          heightTiles.set([z, x, y].join('/'), tile.heights);
          while (heightTiles.size > (light3D ? 36 : 90)) heightTiles.delete(heightTiles.keys().next().value);
          renderInspection();
          const blob = await new Promise((ok) => tile.toBlob(ok));
          return { data: await blob.arrayBuffer() };
        });
        resolve();
      };
      js.onerror = reject;
      document.head.append(js);
    });
  return mapLibrary;
}
function end3D() {
  bootGeneration++;
  cancelBoot?.();
  cancelBoot = null;
  clearTimeout(settleTimer);
  weatherMesh = null;
  $('atlas').classList.remove('terrain-view');
  relief?.dispose();
  relief = null;
  gpuNote = '';
  const center = glReady ? gl.getCenter() : map.getCenter(),
    zoom = glReady ? Math.round(gl.getZoom() + 1) : map.getZoom();
  glReady = false;
  glPin?.remove();
  glPin = null;
  gl?.remove();
  gl = null;
  glLoading = false;
  $('glmap').hidden = true;
  $('camera3d').hidden = true;
  $('map').style.visibility = '';
  field.hidden = particles.hidden = false;
  $('dimension').setAttribute('aria-pressed', 'false');
  $('dimension').disabled = false;
  heightTiles.clear();
  map.setView([center.lat, center.lng], zoom, { animate: false });
  if (!map.hasLayer(base)) base.addTo(map);
  syncTerrain();
  viewportChange();
}
function software3D() {
  $('atlas').classList.add('terrain-view');
  relief = new ReliefView();
  glLoading = false;
  $('dimension').disabled = false;
  $('dimension').setAttribute('aria-pressed', 'true');
  $('camera3d').hidden = false;
  startMove();
  syncTerrain();
  relief.load();
}
function bindTerrainEvents() {
  // MapLibre 5 returns a subscription from each on() call.
  gl.on('movestart', startMove);
  gl.on('moveend', cameraMoved);
  gl.on('resize', cameraMoved);
  gl.on('idle', () => {
    if (glReady && !movingMap) {
      skiMap.labels();
      mapTools.draw();
    }
    if (!glReady || movingMap || !weatherMesh || (!pastMap && !weatherLayers().length)) return;
    // The last DEM tiles can change the projection after movement.
    if (weatherMesh.settled) return;
    weatherMesh = null;
    drawField();
    if (weatherMesh) weatherMesh.settled = true;
  });
  gl.on('pitchend', () => {
    $('tilt').value = gl.getPitch();
  });
  gl.on('click', (e) => pinInspection(L.latLng(e.lngLat.lat, e.lngLat.lng)));
  gl.on('error', (e) => {
    if (e.sourceId === 'heights') {
      demNote = 'Some terrain tiles unavailable';
      activity();
    }
  });
}
async function toggle3D() {
  if (offlineMode) return;
  if (glReady || relief || glLoading) {
    end3D();
    return;
  }
  const boot = ++bootGeneration;
  glLoading = true;
  $('dimension').setAttribute('aria-pressed', 'true');
  gpuNote = 'Loading 3D terrain…';
  activity();
  leaveHover();
  try {
    const check = document
      .createElement('canvas')
      .getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!check) return software3D();
    check.getExtension('WEBGL_lose_context')?.loseContext();
    await load3D();
    if (boot !== bootGeneration) return;
    $('glmap').hidden = false;
    const c = map.getCenter(),
      baseKey = $('basemap').value;
    gl = new maplibregl.Map({
      container: 'glmap',
      doubleClickZoom: !mapTools.measuring(),
      pixelRatio: Math.min(
        light3D ? 0.9 : 1.25,
        window.devicePixelRatio || 1,
        (light3D ? 900 : 2048) / Math.max(1, map.getSize().x, map.getSize().y),
      ),
      cancelPendingTileRequestsWhileZooming: true,
      fadeDuration: 0,
      center: [c.lng, c.lat],
      zoom: map.getZoom() - 1,
      pitch: +$('tilt').value,
      bearing: -18,
      maxPitch: 70,
      minZoom: 1,
      maxZoom: 16,
      attributionControl: false,
      style: {
        version: 8,
        sources: {
          base: glBaseSource(baseKey),
          heights: {
            type: 'raster-dem',
            tiles: [terrainURL],
            tileSize: 256,
            maxzoom: 14,
            encoding: 'terrarium',
            attribution: demCredit,
          },
        },
        layers: [glBaseLayer(baseKey)],
        terrain: { source: 'heights', exaggeration: 1.15 },
        sky: {
          'sky-color': '#87afbd',
          'horizon-color': '#cbdedb',
          'fog-color': '#a3b9bf',
          'horizon-fog-blend': 0.4,
          'sky-horizon-blend': 0.65,
          'fog-ground-blend': 0.3,
        },
      },
    });
    gl.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('3D load timeout')), 9000);
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      cancelBoot = finish;
      gl.once('load', finish);
    });
    if (boot !== bootGeneration) return;
    cancelBoot = null;
    if ($('basemap').value !== baseKey) switchGlBase($('basemap').value);
    glReady = true;
    startMove();
    glLoading = false;
    gpuNote = '';
    $('map').style.visibility = 'hidden';
    map.removeLayer(base);
    tileNote = '';
    $('atlas').classList.add('terrain-view');
    $('camera3d').hidden = false;
    $('dimension').disabled = false;
    $('dimension').setAttribute('aria-pressed', 'true');
    bindTerrainEvents();
    pin();
    syncTerrain();
    cameraMoved();
  } catch (err) {
    if (boot !== bootGeneration) return;
    end3D();
    software3D();
  }
}
function rotateView(angle) {
  if (relief) {
    relief.bearing = angle ? relief.bearing + angle : 0;
    relief.queue();
  } else if (glReady) gl.rotateTo(angle ? gl.getBearing() + angle : 0);
}
$('dimension').onclick = toggle3D;
$('leftTurn').onclick = () => rotateView(-30);
$('rightTurn').onclick = () => rotateView(30);
$('north').onclick = () => rotateView(0);
$('tilt').oninput = (e) => (relief ? relief.queue() : gl?.setPitch(+e.target.value));
$('zoomIn').onclick = () => (glReady ? gl.zoomIn({ duration: 220 }) : map.zoomIn(1, { animate: !relief }));
$('zoomOut').onclick = () => (glReady ? gl.zoomOut({ duration: 220 }) : map.zoomOut(1, { animate: !relief }));
$('center').onclick = () =>
  viewLocation([place[2], place[3]], Math.max(10, glReady ? gl.getZoom() + 1 : map.getZoom()));
$('basemap').onchange = (e) => {
  const key = e.target.value;
  baseLayer(key);
  if (!motionOn) paint(performance.now(), true);
  try {
    sessionStorage.setItem('luode-basemap', key);
  } catch {}
};
