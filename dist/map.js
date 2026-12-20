'use strict';
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const palettes = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, v[4].map(rgb)]));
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
      view.zoom > mapLink.maxZoom ||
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
const previousView = mapLink.initial || savedView();
if (previousView)
  place = presets.find((p) => locationKey(p) === locationKey(previousView.pin)) || previousView.pin;
function rememberView() {
  if (offlineMode) return;
  browseOffline.remember();
  if (glReady || relief) return;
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
  maxZoom: mapLink.maxZoom,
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
  relief: [null, terrainData.maxZoom],
  osm: [null, terrainData.maxZoom],
  outdoor: [null, terrainData.maxZoom],
  sentinel: [null,14],
  ...topoMaps.bases,
};
const demCredit =
  'DEM: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen</a>' +
  ' · <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a>' +
  ' · <a href="https://open.canada.ca/data/en/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b" target="_blank" rel="noopener">NRCan</a>' +
  ' · <a href="https://idt2.regione.veneto.it/condizioni_utilizzo_geoportale/" target="_blank" rel="noopener">Veneto</a>' +
  ' · <a href="https://maps.gsi.go.jp/development/ichiran.html#dem" target="_blank" rel="noopener">GSI Japan</a>' +
  ' · <a href="https://geoservices.ign.fr/rgealti" target="_blank" rel="noopener">IGN</a>' +
  ' · <a href="https://www.kartverket.no/en/api-and-data/terms-of-use" target="_blank" rel="noopener">Kartverket</a>';
const mapCredit =
  'Tiles © <a target="_blank" rel="noopener" href="https://www.esri.com/">Esri &amp; contributors</a>';
let marker,
  relief = null,
  base,
  gl = null,
  glReady = false,
  glPin,
  terrainMotion,
  glLoading = false,
  movingMap = false,
  tileNote = '',
  demNote = '',
  sunNote = '',
  gpuNote = '',
  missingNote = '';
const terrains = new Map(),
  heightTiles = new Map();
function baseCredit(key) {
  if (key==='relief') return demCredit;
  if (photoTiles.isOsm(key)) return '<span class="map-source-extra"><a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a> · </span>'+
    '<a href="https://openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> · '+
    '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap<span class="map-source-extra"> contributors</span></a>'+
    '<span class="map-source-extra"> · '+demCredit+'</span>';
  if (sentinel.isScene(key)) return '<a href="https://dataspace.copernicus.eu/" target="_blank" rel="noopener">Modified Copernicus Sentinel data</a> · AWS';
  if (topoMaps.get(key)) return topoMaps.get(key).credit;
  return mapCredit;
}
const reliefKind = () => active.has('contours') ? 'hillshade' : 'relief';
const baseUrl = key => key==='relief' ? 'luodeterrain://' + reliefKind() + '/{z}/{x}/{y}' :
  'luodephoto://' + key + '/' + (sentinel.isScene(key) ? scenes.pass() || 'pending' : photoTiles.isOsm(key) ? reliefKind() : 'map') + '/{z}/{x}/{y}';
function activity() {
  const msg = [gpuNote, tileNote, demNote, sunNote, gridNote, missingNote].filter(Boolean).join(' · ');
  $('activity').textContent = msg;
}
function glBaseSource(key) {
  return {
    type: 'raster',
    tiles: [baseUrl(key)],
    maxzoom: bases[key][1],
    tileSize: 256,
    ...(topoMaps.get(key)?.bounds ? {bounds:topoMaps.get(key).bounds} : {}),
    attribution: baseCredit(key),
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
// The selected satellite pass may still be loading. Both 3D renderers
// start with the actual visible basemap and switch when the preview is ready.
function displayedBase() {
  return base?.options.key || 'relief';
}
// A regional option never selects itself. Keep the last global choice when
// leaving its footprint, even after reopening a tab or restoring a shared map.
let globalBase = 'mono';
function prepareBasemaps() {
  try {
    const saved = sessionStorage.getItem('luode-global-base');
    if (Object.hasOwn(bases,saved) && !topoMaps.get(saved)?.country) globalBase=saved;
  } catch {}
  // Allow the session / shared view to restore its id before filtering.
  for (const [id,m] of topoMaps.entries)
    if (m.country) $('localBasemaps').append(new Option(m.title,id));
}
function updateBasemaps() {
  const menu=$('basemap'), group=$('localBasemaps'), key=menu.value;
  const zoom=Math.round(glReady ? gl.getZoom()+1 : map.getZoom());
  const view=glReady ? gl.getBounds() : map.getBounds();
  const options=topoMaps.choices(zoom, localNet.center(), view, regionalBulletins, key);
  // Remove unavailable options, including on mobile pickers that ignore hidden.
  const signature=options.map(([id,disabled])=>id+Number(disabled)).join(',');
  if (signature!==group.dataset.options) {
    group.dataset.options=signature;
    group.hidden=!options.length;
    group.replaceChildren(...options.map(([id,disabled])=>{
      const m=topoMaps.get(id);
      const option=new Option(m.title+(disabled?' · zoom '+m.min+'+':''),id);
      option.disabled=disabled;
      return option;
    }));
  }
  menu.value=topoMaps.get(key)?.country && !options.some(([id,disabled])=>key===id && !disabled)
    ? globalBase : key;
  return menu.value;
}
function refreshBasemaps() {
  if (offlineMode || !base) return;
  const before=$('basemap').value;
  if (updateBasemaps()!==before) $('basemap').dispatchEvent(new Event('change'));
}
function baseLayer(k) {
  if (!topoMaps.get(k)?.country) {
    globalBase=k;
    try { sessionStorage.setItem('luode-global-base',k); } catch {}
  }
  scenes.change(k);
  if (!sentinel.isScene(k)) showBase(k);
  else if (!base || sentinel.isScene(base.options.key) || !navigator.onLine) showBase('relief');
}
function showBase(k) {
  if (base) map.removeLayer(base);
  tileNote = '';
  activity();
  document.querySelector('.frame').dataset.base = k;
  base =
    k === 'relief'
      ? new TerrainSurface({
          kind: reliefKind(),
          maxNativeZoom: bases[k][1],
          maxZoom: mapLink.maxZoom,
          attribution: demCredit,
        })
      : photoTiles.layer({
          key:k, updateWhenIdle:true, kind:photoTiles.isOsm(k) ? reliefKind() : undefined,
          className: k === 'mono' ? 'monochrome-map' : '',
          maxNativeZoom: bases[k][1],
          maxZoom: mapLink.maxZoom,
          attribution: baseCredit(k),
        });
  if (!glReady && !relief) base.addTo(map);
  let errors = 0, limited = false,
    loaded = 0;
  const ref = base;
  let reliefCredit=false;
  function creditBackdrop(visible) {
    if (visible===reliefCredit) return;
    reliefCredit=visible;
    if (visible) map.attributionControl.addAttribution(demCredit);
    else map.attributionControl.removeAttribution(demCredit);
  }
  base
    .on('remove',()=>creditBackdrop(false))
    .on('loading', () => {
      errors = loaded = 0;
      limited=false;
    })
    .on('tileload', e => {
      loaded++;
      if (e.tile.coarse==='stale' || !limited) limited=e.tile.coarse;
    })
    .on('tileerror', () => errors++)
    .on('load tileupdate', () => {
      if (ref === base && !ref.isLoading()) {
        if (bases[k][0]) creditBackdrop(ref.canvases().some(el=>el.coarse==='relief'));
        tileNote = bases[k][0] || photoTiles.isOsm(k) ? ref.status() :
          limited==='stale' ? 'Cached map · refresh failed' : errors && !loaded
            ? sentinel.isScene(k) ? '' : 'Basemap unavailable · try another map'
            : errors
              ? 'Some map tiles unavailable'
              : limited ? sentinel.isScene(k) ? 'Partial satellite coverage' : 'Cached map · limited detail' : '';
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
    glPin = terrainPin(gl, dot, ll[1], ll[0]);
  }
}
function terrainPin(view, dot, lng, lat) {
  const marker = new maplibregl.Marker({ element: dot }).setLngLat([lng, lat]);
  let attached = false;
  // The native marker reads the GPU depth buffer to check for occlusion.
  // Keep its last opacity and project the same element until the camera rests.
  function follow() {
    if (attached) {
      marker.remove();
      attached = false;
    }
    if (!dot.parentNode) view.getCanvasContainer().append(dot);
    const wrap = Math.round((view.getCenter().lng - lng) / 360);
    const p = view.project([lng + 360 * wrap, lat]);
    dot.style.transform = 'translate(-50%, -50%) translate(' + p.x + 'px, ' + p.y + 'px)';
  }
  function settle() {
    if (attached) return;
    marker.addTo(view);
    attached = true;
  }
  if (movingMap) follow();
  else settle();
  return { follow, settle, remove: () => marker.remove() };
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
function viewLocation(ll, z, following=false) {
  if (!following) gpsTracker.release();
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
const field = $('surface'), fctx = field.getContext('2d');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let shownField, motionOn = !reduce.matches, fieldRevision = 0, cols = 0, rows = 0, W = 0, H = 0;

// The offscreen canvas owns its animation clock. Keep at most one update
// waiting during a seek. A blocked or lost worker can replay the last field.
const particleLayer = (() => {
  let worker, local, latest, waiting = false, busy = false, sent = false;
  function fallback() {
    worker?.terminate();
    worker = null;
    const canvas = $('particles');
    const fresh = canvas.cloneNode(false);
    canvas.replaceWith(fresh);
    local = particleRenderer(fresh,deviceSpeed.particles);
    local(latest);
  }
  function send() {
    if (busy) { waiting = true; return; }
    busy = true;
    waiting = false;
    try {
      if (!sent) {
        const canvas = $('particles').transferControlToOffscreen();
        worker.postMessage({canvas,field:latest},[canvas]);
        sent = true;
      } else worker.postMessage({field:latest});
    } catch { fallback(); }
  }
  function update(data) {
    latest = data;
    if (local) return local(data);
    if (!worker) {
      if (!data) return;
      if (!globalThis.Worker || !$('particles').transferControlToOffscreen) return fallback();
      try {
        worker = new Worker('particles.js?v=50');
        worker.onerror = e => { e.preventDefault(); fallback(); };
        worker.onmessageerror = fallback;
        worker.onmessage = ({data}) => {
          if (data.stats) return deviceSpeed.particles(data.stats);
          busy = false;
          if (waiting) send();
        };
      } catch { return fallback(); }
    }
    send();
  }
  return {update,offscreen:()=>!!worker};
})();
function clearSurface() {
  fieldRevision++;
  gridDetail.clear();
  fctx.clearRect(0, 0, field.width, field.height);
  particleLayer.update(null);
  analysisQueue.retire(shownField);
  shownField = null;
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
  'rainSnow', 'freshRain', 'drift', 'cycles', 'sinceThaw',
]);
function drawField() {
  routeProfile.update();
  layerSupport.sync();
  missingNote = '';
  const surfaceGrid = pastMap ? pastMap.grid : grid;
  const enabled = pastMap ? [pastMap.metric] : weatherLayers();
  const size = map.getSize();
  const hasSize = !movingMap && !relief?.adjusting && size.x && size.y;
  const solar = (active.has('sunlight') || active.has('exposure')) && !pastMap;
  const weather = surfaceGrid && enabled.length;
  if (!hasSize || (!weather && !solar)) {
    sunOverlay.clear();
    clearSurface();
    activity();
    return;
  }
  gridDetail.clear();
  W = size.x;
  H = size.y;
  const terrainView = Boolean(glReady || relief);
  const step = terrainView ? Math.max(12, Math.ceil(Math.max(W, H) / 145)) : 8;
  cols = Math.ceil(W / step) + 1;
  rows = Math.ceil(H / step) + 1;
  const b = box(), stamp = stampTime();
  let view = null;
  if (glReady) view = screenWeather(b);
  else if (relief?.scene) {
    const scene = relief.scene;
    if (scene.weather?.cols!==cols || scene.weather?.rows!==rows) {
      const {cb,sb,ct} = scene;
      scene.weather = {cols,rows,cb,sb,ct,positions:Array.from({length:cols*rows}, (_,i) =>
        relief.lookup((i%cols)/(cols-1),Math.floor(i/cols)/(rows-1)))};
    }
    view = scene.weather;
  }
  if (!terrainView && mapCompass.flat) {
    if (!weatherMesh || weatherMesh.cols!==cols || weatherMesh.rows!==rows)
      weatherMesh=mapCompass.mesh(cols,rows);
    view=weatherMesh;
  }
  if (solar) sunOverlay.draw(b,stamp,view,cols,rows);
  else sunOverlay.clear();
  if (!weather) {
    clearSurface();
    activity();
    return;
  }
  const historic = pastMap && pastStyle();
  const readings = new Map();
  function readNode(row) {
    if (!readings.has(row)) readings.set(row,historic ? pastValue(row,pastMap.metric) : weatherNode(row,stamp,enabled));
    return readings.get(row);
  }
  const {bounds,n,model,layout,clip} = surfaceGrid;
  const gridData = {bounds,n,model,layout,clip,nodes:surfaceGrid.nodes.map(readNode)};
  const samples = gridDetail.prepare(surfaceGrid,b,enabled,readNode,historic);
  const styles = historic
    ? [{...historic,alpha:pastMap.alpha,fade:historic.cumulative}]
    : enabled.map(id => ({stops:defs[id][3],palette:palettes[id],alpha:opacity[id],fade:patchy.has(id)}));
  const revision = ++fieldRevision;
  analysisQueue('field',{grid:gridData,bounds:b,cols,rows,...samples,styles,view,
    history:!!historic,animated:!!animationLayer()}).then(result => {
    if (!result || revision !== fieldRevision || movingMap) return;
    presentField(result,enabled,historic,terrainView);
    analysisQueue.retire(shownField);
    shownField = result;
  }).catch(() => {
    if (revision !== fieldRevision) return;
    clearSurface();
    missingNote = 'Weather rendering unavailable';
    activity();
  });
}
function presentField({rgba,available,flow:nextFlow,stride},enabled,historic,terrainView) {
  const img = new ImageData(rgba,cols,rows);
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
  if (!modes.length) return particleLayer.update(null);
  const dpr = terrainView ? Math.min(1,1800/Math.max(W,H)) : Math.min(window.devicePixelRatio || 1,2);
  const style = {};
  for (const id of modes)
    style[id] = {column:4+enabled.indexOf(id),alpha:Math.min(1,opacity[id]*2.6)};
  particleLayer.update({
    key:[W,H,currentModel.id,terrainView,...modes].join('/'),
    flow:nextFlow, stride, w:W, h:H, dpr, cols, rows, modes, style,
    animate:motionOn && !document.hidden, mono:!!offlinePack || ['mono','osm'].includes($('basemap').value),
    minInterval:terrainView ? (light3D ? 48 : 32) : 0,
    count:Math.min(terrainView ? (light3D ? 195 : 750) : 2300,
      Math.ceil(W*H/(terrainView ? 950 : modes.length>1 ? 350 : 470))),
  });
}
function readTerrain(ll) {
  if (relief) return relief.reading(ll);
  if (!glReady) return (base?.readingAt ? base : terrains.values().next().value)?.readingAt(map, ll);
  // The 3D renderer exaggerates height. Inspect only raw terrain samples.
  if (!heightTiles.size) return;
  const wrapped = ll.wrap();
  for (let zoom = terrainData.maxZoom; zoom >= 0; zoom--) {
    const p = map.project(wrapped, zoom).floor(),
      x = Math.floor(p.x / 256),
      y = Math.floor(p.y / 256);
    const z = heightTiles.get([zoom, x, y].join('/'));
    if (z) return terrainAt(z, p.x - x * 256, p.y - y * 256, pixelWidth({ y, z: zoom }, p.y - y * 256));
  }
}
function syncTerrain() {
  demNote = '';
  // Shaded relief normally includes 100 m lines. Draw just one set when
  // the user selects the adjustable, zoom-dependent contours instead.
  if (base && (offlinePack || displayedBase() === 'relief' || photoTiles.isOsm(displayedBase())) && base.options.kind !== reliefKind()) {
    base.options.kind = reliefKind();
    if (glReady) gl.getSource('base').setTiles([baseUrl(displayedBase())]);
    else if (!relief) base.redraw();
    else if (photoTiles.isOsm(displayedBase())) relief.schedule();
  }
  for (const key of ['contours', 'slope', 'aspect']) {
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
          maxzoom: terrainData.maxZoom,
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
          maxNativeZoom: offlinePack?.area.z ?? terrainData.maxZoom,
          ...(offlinePack ? localTileOptions() : {}),
          maxZoom: mapLink.maxZoom,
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
  if (terrainMotion?.resizing) return;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    if (!glReady || gl.isMoving()) return;
    terrainMotion.restore();
    glPin?.settle();
    weatherMesh = null;
    viewportChange();
  }, 95);
}
function startMove() {
  if (terrainMotion?.resizing) return;
  glPin?.follow();
  sunOverlay.clear();
  skiMap.moving();
  imageryMap.moving();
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
  if (layer === 'contours') renderLegend();
  refreshBasemaps();
  scenes.viewport();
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
        maplibregl.addProtocol('luodephoto',photoTiles.protocol);
        maplibregl.addProtocol('luodeterrain', async ({ url }, controller) => {
          const [kind, z, x, y] = url.slice('luodeterrain://'.length).split('/');
          const address = { z: +z, x: +x, y: +y };
          if (kind === 'heights') {
            const tile = await terrainData.get(address, controller.signal, offlinePack);
            const blob = await terrainData.png(tile);
            return { data: await blob.arrayBuffer() };
          }
          const tile = await new Promise((ok, fail) =>
            new TerrainSurface({ kind }).createTile(address, (err, item) =>
              err ? fail(err) : ok(item), controller.signal,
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
  const angle=mapCompass.bearing();
  relief?.dispose();
  relief = null;
  gpuNote = '';
  const center = glReady ? gl.getCenter() : map.getCenter(),
    zoom = glReady ? Math.round(gl.getZoom() + 1) : map.getZoom();
  glReady = false;
  glPin?.remove();
  glPin = null;
  gl?.remove();
  terrainMotion = null;
  gl = null;
  glLoading = false;
  mapCompass.apply(angle);
  $('glmap').hidden = true;
  $('camera3d').hidden = true;
  $('map').style.visibility = '';
  field.hidden = $('particles').hidden = false;
  $('dimension').setAttribute('aria-pressed', 'false');
  $('dimension').disabled = false;
  heightTiles.clear();
  map.setView([center.lat, center.lng], zoom, { animate: false });
  if (!map.hasLayer(base)) base.addTo(map);
  syncTerrain();
  viewportChange();
}
let reliefLibrary;
async function software3D(bearing) {
  const boot = bootGeneration;
  glLoading = true;
  try {
    reliefLibrary ??= new Promise((ok,fail)=>{
      const script = document.createElement('script');
      script.src = 'relief.js?v=64';
      script.onload = ok;
      script.onerror = fail;
      document.head.append(script);
    });
    await reliefLibrary;
  } catch {
    reliefLibrary = null;
    if (boot===bootGeneration) {
      end3D();
      gpuNote = '3D terrain unavailable';
      activity();
    }
    return;
  }
  if (boot!==bootGeneration) return;
  $('atlas').classList.add('terrain-view');
  relief = new ReliefView();
  if (Number.isFinite(bearing)) relief.bearing = bearing;
  glLoading = false;
  $('dimension').disabled = false;
  $('dimension').setAttribute('aria-pressed', 'true');
  $('camera3d').hidden = false;
  startMove();
  syncTerrain();
  relief.load();
}
function watchTerrainMotion(view) {
  let drag, last, slow = false, originalRatio, release, resizing = false;
  function resize(ratio) {
    // MapLibre emits a synchronous move/resize sequence for a pixel ratio
    // change. It must not invalidate overlays or restart the weather grid.
    resizing = true;
    try {
      view.setPixelRatio(ratio);
    } finally {
      resizing = false;
    }
  }
  function restore() {
    if (originalRatio == null) return;
    release.abort();
    resize(originalRatio);
    originalRatio = null;
    if (!movingMap) glPin?.settle();
  }
  // MapLibre 5 stops an active drag on resize. Use the previous drag to
  // decide before mousedown, and never resize in the middle of a gesture.
  view.getCanvas().addEventListener('pointerdown', (event) => {
    if (!slow || light3D || event.pointerType !== 'mouse' || ![0, 2].includes(event.button) ||
        originalRatio != null || movingMap || view.isMoving()) return;
    originalRatio = view.getPixelRatio();
    release = new AbortController();
    const finish = () => {
      if (!view.isMoving() && !movingMap) restore();
    };
    for (const type of ['pointerup', 'pointercancel', 'blur'])
      window.addEventListener(type, finish, { signal: release.signal });
    glPin?.follow();
    resize(originalRatio * 0.72);
  });
  view.on('remove', () => release?.abort());
  view.on('mousemove', terrainPointer);
  view.on('movestart', ({ originalEvent }) => {
    const type = originalEvent?.type;
    if (!resizing && (type === 'mousemove' || type === 'touchmove'))
      drag = { mouse: type === 'mousemove', count: 0, slow: 0, elapsed: 0, worst: 0 };
  });
  view.on('render', () => {
    if (movingMap) glPin?.follow();
    if (!drag) return;
    const now = performance.now();
    if (drag.previous != null) {
      const gap = now - drag.previous;
      drag.count++;
      drag.elapsed += gap;
      drag.worst = Math.max(drag.worst, gap);
      if (gap > 32) drag.slow++;
    }
    drag.previous = now;
  });
  view.on('moveend', () => {
    if (!drag || resizing) return;
    if (drag.count >= 4) {
      last = drag;
      // Require sustained slow frames. Leave fast desktops at full quality.
      if (drag.mouse)
        slow = drag.slow > drag.count / 2 || (originalRatio != null && drag.elapsed / drag.count > 20);
    }
    drag = null;
  });
  return {
    get resizing() { return resizing; },
    get reduced() { return originalRatio != null; },
    get sample() { return last; },
    restore,
  };
}
function bindTerrainEvents() {
  // MapLibre 5 returns a subscription from each on() call.
  gl.on('movestart', startMove);
  gl.on('move', () => mapCompass.refresh());
  gl.on('dragstart', () => gpsTracker.release());
  gl.on('moveend', cameraMoved);
  gl.on('resize', cameraMoved);
  gl.on('idle', () => {
    if (terrainMotion?.reduced) return;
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
async function toggle3D(bearing = mapCompass.flat) {
  if (offlineMode && !offlinePack) return;
  browseOffline.hideCoverage();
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
  // Saved areas always use the local depth renderer. No remote style or DEM.
  if (offlinePack) return software3D(bearing);
  try {
    const check = document
      .createElement('canvas')
      .getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!check || (!navigator.onLine && !mapLibrary)) return software3D(bearing);
    check.getExtension('WEBGL_lose_context')?.loseContext();
    await load3D();
    if (boot !== bootGeneration) return;
    $('glmap').hidden = false;
    const c = map.getCenter(),
      baseKey = displayedBase(), baseTemplate = baseUrl(baseKey);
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
      bearing,
      maxPitch: 70,
      minZoom: 1,
      maxZoom: mapLink.maxZoom - 1,
      attributionControl: false,
      style: {
        version: 8,
        sources: {
          base: glBaseSource(baseKey),
          heights: {
            type: 'raster-dem',
            tiles: ['luodeterrain://heights/{z}/{x}/{y}'],
            tileSize: 256,
            maxzoom: terrainData.maxZoom,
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
    if (baseUrl(displayedBase()) !== baseTemplate) switchGlBase(displayedBase());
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
    terrainMotion = watchTerrainMotion(gl);
    bindTerrainEvents();
    pin();
    syncTerrain();
    cameraMoved();
  } catch (err) {
    if (boot !== bootGeneration) return;
    end3D();
    return software3D(bearing);
  }
}
function rotateView(angle) {
  mapCompass.set(mapCompass.bearing()+angle);
}
$('dimension').onclick = () => toggle3D();
$('leftTurn').onclick = () => rotateView(-30);
$('rightTurn').onclick = () => rotateView(30);
$('tilt').oninput = (e) => (relief ? relief.queue() : gl?.setPitch(+e.target.value));
$('zoomIn').onclick = () => (glReady ? gl.zoomIn({ duration: 220 }) : map.zoomIn(1, { animate: !relief }));
$('zoomOut').onclick = () => (glReady ? gl.zoomOut({ duration: 220 }) : map.zoomOut(1, { animate: !relief }));
$('center').onclick = () => {
  viewLocation([place[2], place[3]], Math.max(10, glReady ? gl.getZoom() + 1 : map.getZoom()));
};
$('basemap').onchange = (e) => {
  const key = e.target.value;
  baseLayer(key);
  browseOffline.remember();
  if (sentinel.isScene(key) && smallScreen.matches) setPane('layers',false);
  if (!motionOn) paint(performance.now(), true);
  try {
    sessionStorage.setItem('luode-basemap', key);
  } catch {}
};
