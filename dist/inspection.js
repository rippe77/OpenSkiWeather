'use strict';

let inspection = null;
let hoverTimer;
let hoverRequest;
let paintInspection, deferredPointer;
let lastLookup = 0;
const readoutKey = 'luode-readout', defaultReadings = ['temp', 'wind', 'fresh', 'depth'];
let extraReadings = [...defaultReadings];
function inspectionMetrics() {
  const terrain = offlinePack || isTerrain();
  const secondary = terrain ? ['slope', 'aspect', 'temp', 'wind'] : extraReadings;
  // Image colour bands are not model measurements.
  return [...new Set([layer, ...[...active].reverse(), ...secondary]
    .filter(id => id !== 'contours')
    .map(id => imageryMap.products[id]?.metric || id))].slice(0, terrain ? 4 : 5);
}
function setupReadout() {
  const choices = [...new Set([...groups.sky, ...groups.snow])].filter(id => defs[id]?.[2]);
  try {
    const saved = JSON.parse(localStorage.getItem(readoutKey));
    if (Array.isArray(saved)) extraReadings = [...new Set(saved.filter(id => choices.includes(id)))].slice(0, 4);
  } catch {}
  const dialog = $('readoutDialog'), inputs = new Map();
  function update(save) {
    for (const [id, input] of inputs) {
      input.checked = extraReadings.includes(id);
      input.disabled = !input.checked && extraReadings.length >= 4;
    }
    $('readoutCount').textContent = extraReadings.length === 4 ? '4 of 4 · Uncheck to swap' :
      extraReadings.length + ' of 4 selected';
    if (!save) return;
    try { localStorage.setItem(readoutKey, JSON.stringify(extraReadings)); } catch {}
    if (inspection?.pinned) renderInspection();
    else if (inspection) closeInspection();
  }
  for (const id of choices) {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox';
    input.value = id;
    input.onchange = () => {
      extraReadings = extraReadings.filter(k => k !== id);
      if (input.checked && extraReadings.length < 4) extraReadings.push(id);
      update(true);
    };
    inputs.set(id, input);
    label.append(input, defs[id][0]);
    $('readoutOptions').append(label);
  }
  update(false);
  $('readoutButton').onclick = () => dialog.showModal();
  $('readoutReset').onclick = () => { extraReadings = [...defaultReadings]; update(true); };
  $('closeReadout').onclick = $('readoutDone').onclick = () => dialog.close();
}

function compass(degrees) {
  if (!Number.isFinite(degrees)) return '';
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(degrees / 45) % 8];
}

// Match the map's refined weather surface while a coordinate forecast loads.
function gridReadings(latlng, stamp) {
  if (!grid) return null;
  const [x, y] = world(latlng);
  if (!inModelDomain(grid, x, y)) return null;
  const cell = gridDetail.lookup(x, y, true) || surfaceCell(grid, x, y);
  if (!cell) return null;
  const corners = cell.neighbors.map((row) => ({ data: row.hourly, index: sampleAt(row, stamp) }));
  if (corners.some((corner) => corner.index < 0)) return null;

  function blend(getValue) {
    let total = 0;
    for (let i = 0; i < corners.length; i++) {
      if (cell.weights[i] === 0) continue;
      const { data, index } = corners[i];
      const value = getValue(data, index);
      if (!Number.isFinite(value)) return null;
      total += value * cell.weights[i];
    }
    return total;
  }

  // Interpolate wind vectors so 359° and 1° average to north.
  function component(trig) {
    return blend((data, index) => {
      const dir = readValue(data, index, 'wind_direction_10m');
      const speed = readValue(data, index, 'wind_speed_10m');
      if (dir == null || speed == null) return null;
      return trig((dir * Math.PI) / 180) * speed;
    });
  }
  return (key) => {
    if (key !== 'wind_direction_10m') return blend((data, index) => readValue(data, index, key));
    const east = component(Math.sin),
      north = component(Math.cos);
    if (east == null || north == null || Math.hypot(east, north) < 0.05) return null;
    return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
  };
}

let elevationRequest;
function cancelElevation() {
  if (!elevationRequest) return;
  clearTimeout(elevationRequest.timer);
  elevationRequest.controller?.abort();
  elevationRequest = null;
}

function inspectionElevation(target, terrain) {
  // Never substitute the coarser forecast cell's elevation for this pixel.
  const tile = sunOverlay.pointTile(target.latlng);
  target.ground = null;
  if (tile?.id !== elevationRequest?.id) cancelElevation();
  if (!tile) return val(terrain?.elevation, 'm');
  const reading = tile.sample(elevationRequest?.data);
  if (reading) {
    target.ground = reading;
    return val(reading.elevation, 'm');
  }
  // The pointer can cross a NoData boundary within the same tile.
  if (elevationRequest?.data) cancelElevation();
  if (elevationRequest?.failed) return '—';
  if (!elevationRequest) {
    const task = elevationRequest = { id: tile.id };
    async function load() {
      const { controller, close } = boundedRequest();
      task.controller = controller;
      try {
        task.data = await tile.load(controller.signal);
        task.failed = !task.data;
      } catch {
        task.failed = true;
      } finally {
        close();
        // Resample at the latest pointer position, even within one forecast cell.
        if (elevationRequest === task) renderInspection();
      }
    }
    if (target.pinned || offlinePack) load();
    else task.timer = setTimeout(load, 200);
  }
  return Number.isFinite(terrain?.elevation) ? '≈ ' + val(terrain.elevation, 'm') : 'Loading…';
}

function inspectionValues(get, reading, sun) {
  const values = {};
  for (const [id, [label, unit, key]] of Object.entries(defs)) {
    if (!key) continue;
    const value = get?.(key);
    const precision = [
      'freeze',
      'depth',
      'snowline',
      'cloudBase',
      'sun',
      'clouds',
      'high',
      'low',
      'midCloud',
    ].includes(id)
      ? 0
      : 1;
    let formatted = val(value, unit, precision);
    if (id === 'wind' && value > 0) formatted += ' ' + compass(get('wind_direction_10m'));
    values[id] = [layerLabel(id), formatted];
  }
  const solar = active.has('sunlight') || active.has('exposure');
  if (offlinePack || active.has('slope') || active.has('aspect') || active.has('contours') || solar) {
    values.sunlight = ['Sun & shade', sun.label || '—'];
    if (active.has('exposure')) values.exposure = [fullExposureDay ? 'Full day sun' : 'Sun exposure', val(sun.hours,'h',2)];
    const valid = Number.isFinite(reading?.elevation) && Number.isFinite(reading?.angle);
    const missing = solar || reading ? '—' : demNote ? 'Unavailable' : 'Loading…';
    values.slope = ['Slope angle', valid ? fmt(reading.angle, 1) + '°' : missing];
    let aspect = missing;
    if (valid)
      aspect =
        reading.aspect === null
          ? 'Below 5°'
          : compass(reading.aspect) + ' · ' + (Math.round(reading.aspect) % 360) + '°';
    values.aspect = ['Slope aspect', aspect];
  }
  return values;
}

function positionInspection(panel, cursor, size) {
  const gap = 15,
    edge = 8,
    w = panel.offsetWidth,
    h = panel.offsetHeight;
  const rightEdge = pastMap || $('pointPane').hidden ? size.x : $('pointPane').offsetLeft;
  const leftEdge = $('layersPane').hidden ? edge : $('layersPane').offsetLeft + $('layersPane').offsetWidth;
  const bottomEdge = $(pastMap ? 'pastTimeline' : 'forecastTimeline').offsetTop;
  let left = cursor.x + gap;
  let top = cursor.y - h / 2;
  if (left + w > rightEdge - edge) {
    if (cursor.x - gap - w >= leftEdge) left = cursor.x - gap - w;
    else {
      left = cursor.x - w / 2;
      top = cursor.y < size.y / 2 ? cursor.y + gap : cursor.y - h - gap;
    }
  }
  panel.style.left = Math.max(edge, Math.min(left, size.x - w - edge)) + 'px';
  panel.style.top = Math.max(edge, Math.min(top, bottomEdge - h - edge)) + 'px';
}

function updateReadings(readings) {
  const list = $('readMetrics');
  while (list.children.length>readings.length) list.lastElementChild.remove();
  for (const [i,[name,text]] of readings.entries()) {
    let line = list.children[i];
    if (!line) {
      line = document.createElement('div');
      line.append(document.createElement('span'),document.createElement('strong'));
      list.append(line);
    }
    if (line.firstChild.textContent!==name) line.firstChild.textContent=name;
    if (line.lastChild.textContent!==text) line.lastChild.textContent=text;
  }
}

function renderInspection() {
  const panel = $('inspection');
  if (!inspection || movingMap) {
    panel.hidden = true;
    return;
  }
  const { latlng, pinned, forecast } = inspection;
  $('readAnalysis').hidden = !pinned || !!pastMap;
  const size = map.getSize(),
    cursor = screenPoint(latlng);
  if (cursor.x < 0 || cursor.y < 0 || cursor.x > size.x || cursor.y > size.y) {
    closeInspection();
    return;
  }
  skiMap.read(latlng, pinned);
  const band = imageryMap.reading(latlng);
  $('readJma').hidden = !band;
  $('readJma').textContent = band;
  const solar = !pastMap && (active.has('sunlight') || active.has('exposure'));
  const sun = solar ? sunOverlay.reading(latlng, stampTime()) : {};
  const terrain = readTerrain(latlng) || sun.terrain;
  $('readElevation').textContent = inspectionElevation(inspection, terrain);
  const ground = inspection.ground;
  $('readDem').textContent = ground?.source ? ' · ' + ground.source : '';
  $('readElevation').parentElement.title = ground?.source
    ? ground.source + ' · ' + fmt(ground.metres, 1) + ' m grid · interpolated height above sea level'
    : 'Terrain height above sea level';
  if (pastMap) return renderPastInspection(panel, cursor, size);
  const stamp = stampTime();
  const row = pinned ? point : forecast;
  const index = row ? sampleAt(row, stamp) : -1;
  const get = index >= 0 ? (key) => readValue(row.hourly, index, key) : gridReadings(latlng, stamp);
  const values = inspectionValues(get, ground || terrain, sun);
  const metrics = inspectionMetrics();
  const ll = latlng.wrap();
  $('readCoords').textContent =
    Math.abs(ll.lat).toFixed(4) +
    '°' +
    (ll.lat < 0 ? 'S' : 'N') +
    '  ' +
    Math.abs(ll.lng).toFixed(4) +
    '°' +
    (ll.lng < 0 ? 'W' : 'E');
  updateReadings(metrics.map(key=>values[key]));
  let source = get ? (grid?.saved ? 'Saved map estimate' : 'Map estimate') : 'Forecast unavailable';
  if (index >= 0)
    source = row.estimated
      ? 'Map estimate'
      : (pinned ? pointNote !== 'Updated' : inspection.saved)
        ? 'Saved forecast'
        : 'Point forecast';
  else if (!get && (pinned ? pointNote.startsWith('Loading') : !inspection.failed))
    source = 'Loading forecast…';
  const time = clock(stamp, row?.timezone || point?.timezone, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  if (offlineMode)
    source = get ? (row?.estimated || !row ? 'Saved grid' : 'Saved forecast') : 'No saved weather';
  $('readSource').textContent =
    (currentModel.covers([ll.lat, ll.lng])
      ? currentModel.name + ' · ' + source
      : 'Outside ' + currentModel.name) +
    ' · ' +
    time;
  $('readClose').hidden = !pinned;
  panel.hidden = false;
  positionInspection(panel, cursor, size);
}

function cancelHover() {
  clearTimeout(hoverTimer);
  cancelAnimationFrame(paintInspection);
  paintInspection = deferredPointer = null;
  hoverRequest?.abort();
  hoverRequest = null;
}

function closeInspection() {
  cancelHover();
  cancelElevation();
  if (inspection) map.attributionControl?.removeAttribution(demCredit);
  inspection = null;
  $('inspection').hidden = true;
  $('map').classList.remove('inspecting');
}

function queueInspection(e) {
  if (!$('historyPanel').hidden) return;
  if (e.pointerType === 'touch' || e.buttons || movingMap || inspection?.pinned) return;
  deferredPointer = { event: e };
  if (paintInspection != null) return;
  paintInspection = requestAnimationFrame(() => {
    paintInspection = null;
    const { event, latlng } = deferredPointer;
    deferredPointer = null;
    if ($('historyPanel').hidden) inspectPointer(event, latlng);
  });
}
// MapLibre has already picked the terrain for the mouse event following
// pointermove. Reuse that result only for the same pixel in this frame.
function terrainPointer({ originalEvent, lngLat }) {
  const e = deferredPointer?.event;
  // PointerEvent can carry subpixels where MouseEvent uses whole CSS pixels.
  if (e && Math.floor(e.clientX) === Math.floor(originalEvent.clientX) &&
      Math.floor(e.clientY) === Math.floor(originalEvent.clientY))
    deferredPointer.latlng = L.latLng(lngLat.lat, lngLat.lng);
}
function leaveHover() {
  if (!inspection?.pinned) closeInspection();
}

function refreshHover(target) {
  clearTimeout(hoverTimer);
  if (target.forecast) target.saved = true;
  target.failed = false;
  const delay = Math.max(450, lastLookup + 1100 - Date.now());
  hoverTimer = setTimeout(() => resolveHover(target), delay);
  renderInspection();
}
async function resolveHover(target) {
  const { controller, close } = boundedRequest();
  hoverRequest = controller;
  lastLookup = Date.now();
  const ll = target.latlng.wrap();
  try {
    const checking = modelRuns.check(currentModel, [[ll.lat, ll.lng]]);
    if (checking) await checking;
    if (inspection !== target) return;
    const {
      rows: [row], at,
    } = await forecastSamples([[ll.lat, ll.lng]], controller.signal, 'Map hover',
      false, currentModel, ([saved], time) => {
        if (inspection !== target || time <= target.at) return;
        Object.assign(target, {forecast: saved, at: time, saved: true});
        renderInspection();
      }, target.fields);
    if (inspection !== target) return;
    Object.assign(target, {forecast: row, at, saved: false});
    // The full point forecast has its own cache. Hover data stays in weatherCache.
    if (!movingMap && !pastMap) drawField();
  } catch {
    target.failed = true;
  } finally {
    close();
    if (hoverRequest === controller) hoverRequest = null;
    if (inspection === target) renderInspection();
  }
}

function inspectPointer(event, picked) {
  if (routeProfile.active() || mapTools.measuring() || event.pointerType === 'touch' || event.buttons || movingMap || inspection?.pinned) return;
  if (event.target.closest('.leaflet-control,.maplibregl-ctrl')) return leaveHover();
  const latlng = picked || pointerLocation(event);
  if (!latlng) return leaveHover();
  const ll = latlng.wrap();
  const key = pointKeyFor([null, null, ll.lat, ll.lng]);
  if (inspection?.key === key) {
    // The terrain pixel can change within one rounded forecast coordinate.
    inspection.latlng = latlng;
    return renderInspection();
  }
  cancelHover();
  const target = { latlng, key, pinned: false };
  if (!inspection) map.attributionControl?.addAttribution(demCredit);
  inspection = target;
  if (pastMap || offlineMode || !currentModel.covers([ll.lat, ll.lng])) return renderInspection();
  target.fields = metricFields(inspectionMetrics());
  const known = cache.get(key);
  const now = Date.now();
  if (known && weatherCache.displayable(forecastGroup(), known.at, now, [ll.lat, ll.lng]) &&
      sampleAt(known.row, stampTime()) >= 0) {
    target.forecast = known.row;
    target.at = known.at;
    if (weatherCache.freshAt(forecastGroup(), known.at, now, [ll.lat, ll.lng])) return renderInspection();
  }
  if (target.fields.length) return refreshHover(target);
  renderInspection();
}

function pinInspection(latlng, pickRoute = true) {
  if (mapTools.measuring()) return mapTools.add(latlng);
  const outdoor = pickRoute && !pastMap && outdoorMap.pointAt(latlng);
  if (outdoor) return outdoorMap.details(outdoor);
  const section = pickRoute && !pastMap && skiMap.sectionAt(latlng);
  if (section) return routeProfile.open(section, latlng);
  routeProfile.close();
  const ll = latlng.wrap();
  updatePlace(['Map point', 'Selected terrain', ll.lat, ll.lng], false);
  if (typeof livePanel!=='undefined') livePanel.pin();
  map.attributionControl?.addAttribution(demCredit);
  inspection = { latlng, pinned: true };
  if (historyMode(pastMap)) resolvePastPin(inspection);
  $('map').classList.add('inspecting');
  renderInspection();
}
function setupInspection() {
  setupReadout();
  for (const container of [$('map'), $('glmap')]) {
    container.addEventListener('pointermove', queueInspection);
    container.addEventListener('pointerleave', leaveHover);
    container.addEventListener('pointerdown', leaveHover);
  }
  map.on('click', (event) => pinInspection(event.latlng));
  $('readClose').onclick = closeInspection;
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeInspection();
  });
}
