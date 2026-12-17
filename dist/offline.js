'use strict';
const offlineId = new URLSearchParams(location.search).get('offline');
const offlineMode = offlineId !== null || !navigator.onLine;
let offlinePack = null,
  areaWidth = 20,
  downloadController = null,
  offlineBounds;
const offlineURLs = new Map();
let areasDB;
function openAreasDB() {
  if (!areasDB)
    areasDB = new Promise((resolve, reject) => {
      const req = indexedDB.open('luode-offline', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('areas', { keyPath: 'id' });
        req.result.createObjectStore('data', { keyPath: 'id' });
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
  return areasDB;
}
// The index and the entire pack commit together. A failed refresh never
// replaces a usable copy with half of a download.
async function areaTransaction(write, work) {
  const db = await openAreasDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['areas', 'data'], write ? 'readwrite' : 'readonly');
    tx.onabort = () => reject(tx.error || Error('Storage unavailable'));
    tx.oncomplete = () => resolve(result.result);
    const result = work(tx.objectStore('areas'), tx.objectStore('data'));
  });
}
async function savedList() {
  const list = await areaTransaction(false, (areas) => areas.getAll());
  return list.sort((a, b) => b.at - a.at);
}
function getPack(id) {
  return areaTransaction(false, (_, data) => data.get(id));
}
function writePack(meta, data) {
  return areaTransaction(true, (areas, store) => {
    store.put(data);
    areas.put(meta);
    // Verify inside the transaction so a failed read-back rolls back both stores.
    const check = store.get(data.id);
    check.onsuccess = () => {
      const pack = check.result;
      if (!pack || pack.at !== meta.at || pack.skiVersion !== data.skiVersion ||
          pack.ski?.length !== data.ski?.length || pack.grid?.nodes?.length !== data.area.points.length ||
          Object.keys(pack.tiles || {}).length !== data.area.tiles.length)
        store.transaction.abort();
    };
    return check;
  });
}
function areaPlan(p, km, model = currentModel) {
  const [x, y] = world(L.latLng(p[2], p[3]));
  const circumference = 40075.01669 * Math.cos((p[2] * Math.PI) / 180);
  const z = Math.max(2, Math.min(14, Math.floor(Math.log2((circumference * 5) / km))));
  const scale = 2 ** z,
    half = (km * scale) / (2 * circumference);
  const x0 = Math.floor(x * scale - half),
    y0 = Math.floor(y * scale - half);
  const x1 = Math.ceil(x * scale + half),
    y1 = Math.ceil(y * scale + half);
  if (x0 < 0 || x1 > scale || y0 < 0 || y1 > scale) return null;
  const bounds = [x0 / scale, y0 / scale, x1 / scale, y1 / scale];
  const tiles = [];
  for (let ty = y0; ty < y1; ty++) for (let tx = x0; tx < x1; tx++) tiles.push({ z, x: tx, y: ty });
  if (
    [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ].some(([i, j]) => !model.covers(coords(i / scale, j / scale)))
  )
    return null;
  const plan = gridPlan(bounds, model);
  const size =
    Math.round(((x1 - x0) * circumference) / scale) +
    ' × ' +
    Math.round(((y1 - y0) * circumference) / scale) +
    ' km';
  return { z, bounds, tiles, n: plan.n, points: plan.points, plan, size };
}
function showSize() {
  const plan = areaPlan(place, areaWidth);
  $('saveName').textContent = place[0];
  $('saveCoords').textContent = locationLabel(place);
  $('sizeNote').textContent = plan
    ? currentModel.name +
      ' · ' +
      plan.size +
      ' · ' +
      plan.tiles.length +
      ' terrain tiles · ' +
      plan.points.length +
      ' weather points'
    : 'Area outside coverage. Try a smaller area or Best Match.';
  $('saveArea').disabled = !plan || !navigator.onLine || Boolean(downloadController);
}
function timeoutAfter(ms, message) {
  return new Promise((_, reject) => setTimeout(() => reject(Error(message)), ms));
}
async function prepareShell() {
  if (!navigator.serviceWorker || !window.indexedDB || !window.isSecureContext)
    throw Error('To save areas, visit OpenSkiWeather over HTTPS in a modern browser.');
  const msg = 'Offline startup could not be verified. Visit OpenSkiWeather directly in your browser and retry.';
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', {
      scope: './',
      updateViaCache: 'none',
    });
    const worker = registration.installing || registration.waiting;
    if (worker)
      await new Promise((resolve, reject) => {
        const state = () => {
          if (worker.state === 'activated') resolve();
          else if (worker.state === 'redundant') reject(Error(msg));
        };
        worker.addEventListener('statechange', state);
        state();
      });
    const reg = await navigator.serviceWorker.ready;
    const channel = new MessageChannel();
    const verified = new Promise((resolve) => {
      channel.port1.onmessage = (e) => resolve(e.data);
    });
    reg.active.postMessage('check-shell', [channel.port2]);
    if (!(await verified)) throw Error(msg);
    channel.port1.close();
  } catch {
    throw Error(msg);
  }
}
async function fetchTerrain(address, signal) {
  const response = await fetch(L.Util.template(terrainURL, address), { signal });
  if (!response.ok) throw Error('Terrain unavailable. Try saving again.');
  const blob = await response.blob();
  const img = new Image();
  const url = URL.createObjectURL(blob);
  try {
    img.src = url;
    await img.decode();
    if (img.naturalWidth !== 256 || img.naturalHeight !== 256) throw Error('Invalid terrain tile.');
  } finally {
    URL.revokeObjectURL(url);
  }
  return blob;
}
function packEnd(row, at, others = []) {
  const date = historyDate(row.timezone);
  const start = date(at / 1000);
  const last = new Date(Date.parse(start + 'T12:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  const limit = row.hourly.time.find((t) => date(t) >= last) ?? Infinity;
  return Math.min(
    limit,
    ...[row, ...others].map((r) => {
      const end = forecastLimit(r);
      return end < 0 ? 0 : r.hourly.time[end] + 3600;
    }),
  );
}
function areaTime(at, zone) {
  return clock(at / 1000, zone, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}
async function saveArea(previous = null, weatherOnly = false) {
  if (downloadController || offlineMode || !navigator.onLine) return;
  const p = previous?.place || place.slice(),
    km = previous?.km || areaWidth,
    model = previous ? modelAtlas.byId.get(previous.model || 'best_match') : currentModel,
    area = model && areaPlan(p, km, model);
  if (!area) {
    $('areaStatus').textContent = 'Model or area no longer available. Save another area.';
    return;
  }
  if (previous && (previous.area.z !== area.z || area.tiles.some(t => !previous.tiles[t.x + '/' + t.y]))) {
    $('areaStatus').textContent = 'Terrain coverage has changed. Save a new area to update this map.';
    return;
  }
  const controller = (downloadController = new AbortController());
  const { signal } = controller;
  const status = $('areaStatus'),
    progress = $('areaProgress');
  const timeout = setTimeout(() => controller.abort('timeout'), 120000);
  const needed = previous ? [] : area.tiles;
  progress.max = needed.length + (weatherOnly ? 1 : 2) + Math.ceil((area.points.length + 1) / 10);
  progress.value = 0;
  $('saveName').textContent = p[0];
  $('saveCoords').textContent = locationLabel(p);
  if (previous) $('sizeNote').textContent = 'Reusing saved terrain · ' + area.size;
  $('areaSizes').hidden = Boolean(previous);
  $('areas').classList.add('downloading');
  $('savedAreas').inert = true;
  $('areas').scrollTop = 0;
  progress.hidden = $('stopArea').hidden = false;
  $('saveArea').hidden = true;
  $('offlineButton').classList.add('saving');
  for (const b of $('areaSizes').children) b.disabled = true;
  try {
    status.textContent = 'Checking offline startup…';
    await Promise.race([
      prepareShell(),
      timeoutAfter(28000, 'Offline startup timed out. Check the connection and retry.'),
    ]);
    signal.throwIfAborted();
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.quota && estimate.quota - estimate.usage < needed.length * 270000 + 4000000)
      throw Error('Insufficient storage. Free some space and try again.');
    const tiles = previous?.tiles || {},
      nodes = [],
      tasks = [];
    let ski = previous?.ski ?? null,
      skiVersion = previous?.skiVersion,
      skiFailed = false;
    if (!weatherOnly) tasks.push(async () => {
      try {
        const features = await skiData.load(area.bounds, () => !signal.aborted);
        ski = features.map((f) => f.record);
        skiVersion = skiData.packVersion;
      } catch {
        signal.throwIfAborted();
        skiFailed = true;
      }
    });
    const points = [[p[2], p[3]], ...area.points];
    let oldest = Infinity;
    for (let i = 0; i < points.length; i += 10)
      tasks.push(async () => {
        const { rows, at } = await forecastSamples(
          points.slice(i, i + 10),
          signal,
          previous ? 'Offline update' : 'Offline area',
          Boolean(previous),
          model,
        );
        oldest = Math.min(oldest, at);
        rows.forEach((row, j) => (nodes[i + j] = row));
      });
    for (const tile of needed)
      tasks.push(async () => {
        tiles[tile.x + '/' + tile.y] = await fetchTerrain(tile, signal);
      });
    status.textContent = previous ? 'Updating weather…' : 'Saving terrain and weather…';
    async function next() {
      while (tasks.length && !signal.aborted) {
        await tasks.shift()();
        progress.value++;
      }
    }
    await Promise.all(Array.from({ length: 4 }, next));
    signal.throwIfAborted();
    const row = nodes.shift(),
      at = oldest,
      end = packEnd(row, Date.now(), nodes);
    if (
      !end ||
      end <= hourNow() ||
      ![row, ...nodes].every(
        (r) =>
          sampleAt(r, hourNow()) >= 0 &&
          sampleAt(r, end - 3600) >= 0 &&
          r.hourly.temperature_2m
            .slice(sampleAt(r, hourNow()), sampleAt(r, end - 3600) + 1)
            .every(Number.isFinite),
      )
    )
      throw Error('The saved forecast would be incomplete. Try again later.');
    const data = {
      id: previous?.id || pointKeyFor(p, model) + '-' + km,
      model: model.id,
      km,
      at,
      end,
      place: p,
      area,
      ski,
      skiVersion,
      tiles,
      row,
      grid: surfaceFor(area.plan, nodes, false, at),
    };
    const bytes =
      Object.values(tiles).reduce((sum, b) => sum + b.size, 0) +
      new Blob([JSON.stringify({ row, nodes, ski })]).size;
    const meta = {
      id: data.id,
      model: model.id,
      at,
      end,
      zone: row.timezone,
      name: p[0],
      label: locationLabel(p),
      size: area.size,
      bytes,
      skiIncluded: Array.isArray(ski),
    };
    $('stopArea').hidden = true;
    status.textContent = 'Verifying saved area…';
    await writePack(meta, data);
    progress.value = progress.max;
    navigator.storage?.persist?.().catch(() => {});
    status.textContent = previous
      ? (weatherOnly ? 'Weather updated for ' : 'Area updated for ') + p[0] + '.'
      : 'Saved on this device. Choose Open offline to try the saved map.';
    if (skiFailed)
      status.textContent += ski
        ? ' Kept the previous ski map.'
        : ' Ski map unavailable. Update this area to retry.';
    await listAreas();
  } catch (e) {
    status.textContent = signal.aborted
      ? signal.reason === 'timeout'
        ? 'Download timed out. Please retry.'
        : 'Download cancelled.'
      : e.name === 'QuotaExceededError'
        ? 'Storage is full. Free up space and retry.'
        : e.message || 'Download failed. Please retry.';
    controller.abort();
  } finally {
    clearTimeout(timeout);
    downloadController = null;
    $('areas').classList.remove('downloading');
    $('savedAreas').inert = false;
    $('saveForm').hidden = !navigator.onLine;
    $('areaSizes').hidden = false;
    progress.hidden = $('stopArea').hidden = true;
    $('saveArea').hidden = false;
    $('offlineButton').classList.remove('saving');
    for (const b of $('areaSizes').children) b.disabled = false;
    showSize();
  }
}
async function listAreas() {
  const list = $('savedAreas');
  try {
    const saved = await savedList();
    list.replaceChildren();
    if (!saved.length) list.textContent = 'No areas saved in this browser.';
    for (const entry of saved) {
      const card = document.createElement('article');
      const name = document.createElement('strong');
      name.textContent = entry.name;
      const coordsLine = document.createElement('div');
      coordsLine.textContent =
        (modelAtlas.byId.get(entry.model || 'best_match')?.name || 'Saved model') +
        ' · ' +
        entry.label +
        ' · ' +
        entry.size +
        ' · ' +
        fmt(entry.bytes / 1048576, 1) +
        ' MB';
      const updated = document.createElement('div');
      updated.textContent = 'Saved ' + areaTime(entry.at, entry.zone);
      const expiry = document.createElement('div');
      expiry.textContent =
        entry.end <= Date.now() / 1000
          ? 'Weather expired · terrain only'
          : 'Forecast through ' +
            clock(entry.end - 3600, entry.zone, {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
              timeZoneName: 'short',
            });
      const actions = document.createElement('div');
      actions.className = 'area-actions';
      const open = document.createElement('button');
      open.textContent = 'Open offline';
      open.onclick = () => {
        location.href = './?offline=' + encodeURIComponent(entry.id);
      };
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.onclick = async () => {
        if (!confirm('Remove the saved map and forecast for ' + entry.name + ' from this device?')) return;
        try {
          await areaTransaction(true, (areas, store) => {
            store.delete(entry.id);
            return areas.delete(entry.id);
          });
          if (offlinePack?.id === entry.id) {
            location.replace('./?offline=latest');
            return;
          }
          await listAreas();
        } catch {
          $('areaStatus').textContent = 'Could not remove this area.';
        }
      };
      actions.append(open);
      if (!offlineMode) {
        const update = async (weatherOnly) => {
          if (downloadController) return;
          try {
            const previous = await getPack(entry.id);
            if (!previous || previous.area.tiles.length !== Object.keys(previous.tiles).length)
              throw Error('Missing terrain');
            await saveArea(previous, weatherOnly);
          } catch {
            $('areaStatus').textContent = 'Unable to read this map. Save the area again.';
          }
        };
        for (const [label, weatherOnly] of [['Update weather', true], ['Update area', false]]) {
          const refresh = document.createElement('button');
          refresh.textContent = label;
          refresh.className = 'area-refresh';
          refresh.title = weatherOnly ? 'Keep saved terrain and ski routes' : 'Refresh weather and ski routes';
          refresh.onclick = () => update(weatherOnly);
          actions.append(refresh);
        }
      }
      actions.append(remove);
      if (!entry.skiIncluded) coordsLine.textContent += ' · No ski map';
      card.append(name, coordsLine, updated, expiry, actions);
      list.append(card);
    }
  } catch {
    list.textContent = 'Device storage is unavailable. Use a standard browser window with site data enabled.';
  }
}
function setupAreas() {
  $('offlineButton').onclick = () => {
    if (!downloadController) {
      showSize();
      $('areaStatus').textContent =
        !navigator.onLine && !offlineMode ? 'No connection. Choose a saved area below.' : '';
    }
    $('saveForm').hidden = !navigator.onLine || offlineMode;
    $('goLive').hidden = !offlineMode;
    $('goLive').disabled = !navigator.onLine;
    $('areas').showModal();
    listAreas();
  };
  $('savedBadge').onclick = () => $('offlineButton').click();
  $('closeAreas').onclick = () => $('areas').close();
  $('saveArea').onclick = () => saveArea();
  $('stopArea').onclick = () => downloadController?.abort();
  $('goLive').onclick = () => location.assign('./');
  for (const button of $('areaSizes').children)
    button.onclick = () => {
      areaWidth = +button.dataset.km;
      for (const b of $('areaSizes').children) b.setAttribute('aria-pressed', String(b === button));
      showSize();
    };
  window.addEventListener('offline', () => {
    $('goLive').disabled = true;
    if (!offlineMode) {
      $('saveForm').hidden = !downloadController;
      $('saveArea').disabled = true;
      $('offlineButton').classList.add('disconnected');
      $('savedBadge').hidden = false;
      $('savedBadge').textContent = 'No signal · Open saved areas';
      document.body.classList.add('disconnected');
    }
  });
  window.addEventListener('online', () => {
    $('goLive').disabled = false;
    if (!offlineMode) {
      $('savedBadge').hidden = true;
      $('offlineButton').classList.remove('disconnected');
      document.body.classList.remove('disconnected');
      $('saveForm').hidden = false;
      showSize();
    }
  });
}
function localTileOptions() {
  return {
    bounds: offlineBounds,
    minNativeZoom: offlinePack.area.z,
    maxNativeZoom: offlinePack.area.z,
    noWrap: true,
  };
}
function offlinePoint() {
  if (!offlinePack) return;
  pointAt = offlinePack.at;
  const isOriginal = locationKey(place) === locationKey(offlinePack.place);
  point = null;
  if (grid)
    point = isOriginal
      ? offlinePack.row
      : offlineBounds.contains(place.slice(2, 4))
        ? regionalEstimate()
        : null;
  pointNote = point
    ? isOriginal
      ? 'Saved forecast'
      : 'Saved grid estimate'
    : grid
      ? 'Outside saved area'
      : 'Forecast expired';
  pointChanged();
}
function refreshOffline() {
  if (!offlinePack) return;
  const current = hourNow();
  if (offset) offset -= (current - hour) / 3600;
  hour = current;
  const valid = hour < offlinePack.end && sampleAt(offlinePack.row, hour) >= 0;
  grid = valid ? offlinePack.grid : null;
  gridAt = offlinePack.at;
  gridNote = valid ? '' : 'Forecast expired · saved terrain only';
  $('savedBadge').textContent = valid
    ? 'Offline · Saved ' + areaTime(offlinePack.at, offlinePack.row.timezone)
    : 'Offline · Forecast expired';
  const older = Date.now() - offlinePack.at >= 86400000;
  $('savedBadge').classList.toggle('expired', !valid || older);
  if (valid && older)
    $('savedBadge').textContent =
      'Offline · ' + Math.floor((Date.now() - offlinePack.at) / 3600000) + ' h old';
  $('groups').hidden = !valid;
  $('weekToggle').disabled = !valid;
  if (!valid) {
    for (const id of weatherLayers()) active.delete(id);
    layer = [...active].at(-1) || 'slope';
    group = 'terrain';
    renderLayers();
    toggleWeek(false);
  }
  offlinePoint();
}
async function startOffline() {
  document.body.classList.add('offline-view');
  $('savedBadge').hidden = false;
  $('savedBadge').textContent = 'Opening saved map…';
  $('basemap').value = 'mono';
  try {
    const id = offlineId && offlineId !== 'latest' ? offlineId : (await savedList())[0]?.id;
    const pack = id && (await getPack(id));
    if (
      !pack ||
      pack.area.tiles.length !== Object.keys(pack.tiles).length ||
      !modelAtlas.byId.has(pack.model || 'best_match') ||
      pack.grid.nodes.length !== (pack.area.points?.length ?? pack.area.n ** 2)
    )
      throw Error('This area is not available on this device. Choose another area or reconnect to save one.');
    pack.grid.clip = pack.area.bounds;
    offlinePack = pack;
    modelChooser.restore(pack.model || 'best_match');
    for (const [key, blob] of Object.entries(pack.tiles)) offlineURLs.set(key, URL.createObjectURL(blob));
    const [west, north, east, south] = pack.area.bounds;
    offlineBounds = L.latLngBounds(coords(west, south), coords(east, north));
    const z = pack.area.z;
    map.setMinZoom(z - 2);
    map.setMaxZoom(Math.min(17, z + 3));
    map.setMaxBounds(offlineBounds);
    map.options.maxBoundsViscosity = 1;
    map.setView(pack.place.slice(2, 4), Math.max(z - 1, map.getBoundsZoom(offlineBounds, true)), {
      animate: false,
    });
    base = new TerrainSurface({ kind: 'relief', ...localTileOptions(), maxZoom: 17, attribution: demCredit });
    base
      .on('tileload load', renderInspection)
      .on('tileerror', () => {
        tileNote = 'Saved terrain incomplete';
        activity();
      })
      .addTo(map);
    L.rectangle(offlineBounds, {
      interactive: false,
      weight: 2,
      fill: false,
      color: '#bded81',
      dashArray: '6 4',
    }).addTo(map);
    place = pack.place;
    $('name').textContent = place[0];
    $('region').textContent = place[1];
    $('coords').textContent = locationLabel(place);
    pin();
    renderLayers();
    skiMap.refresh();
    refreshOffline();
  } catch (e) {
    $('savedBadge').textContent = 'Offline · No map';
    $('weekToggle').disabled = true;
    $('layersToggle').disabled = $('pointToggle').disabled = true;
    $('forecastTimeline').hidden = true;
    setPane('point', false);
    setPane('layers', false);
    $('offlineButton').click();
    $('areaStatus').textContent = e.message;
  }
}
