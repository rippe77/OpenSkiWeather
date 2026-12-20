'use strict';
const offlineId = new URLSearchParams(location.search).get('offline');
const offlineMode = offlineId !== null && offlineId !== 'browse';
let offlinePack = null,
  areaWidth = 20,
  downloadController = null,
  offlineBounds;
function savedList() { return deviceStore.list(); }
function getPack(id) { return deviceStore.load(id); }
function writePack(meta, data, signal) { return deviceStore.save(meta, data, signal); }
function areaPlan(p, km, model = currentModel, selection = null, detail = 0) {
  const [x, y] = world(L.latLng(p[2], p[3]));
  const circumference = 40075.01669 * Math.cos((p[2] * Math.PI) / 180);
  const width = km / circumference;
  const box = selection || [x-width/2,y-width/2,x+width/2,y+width/2];
  const dx=box[2]-box[0], dy=box[3]-box[1];
  if (!box.every(Number.isFinite) || !(dx>0 && dy>0) ||
      Math.max(dx,dy)*circumference>100.01 || ![-1,0,1].includes(detail)) return null;
  const z = Math.max(2, Math.min(14, Math.floor(Math.log2(5/Math.max(dx,dy)))+detail));
  const scale = 2 ** z;
  const x0 = Math.floor(box[0]*scale), y0 = Math.floor(box[1]*scale);
  const x1 = Math.ceil(box[2]*scale), y1 = Math.ceil(box[3]*scale);
  if (x0<0 || x1>scale || y0<0 || y1>scale) return null;
  // Custom areas retain the selected rectangle. Only DEM reads round outwards.
  const bounds = selection || [x0/scale,y0/scale,x1/scale,y1/scale];
  const tiles = [];
  for (let ty=y0;ty<y1;ty++) for (let tx=x0;tx<x1;tx++) tiles.push({z,x:tx,y:ty});
  for (const i of [bounds[0],bounds[2]]) for (const j of [bounds[1],bounds[3]])
    if (!model.covers(coords(i,j))) return null;
  const plan=gridPlan(bounds,model);
  const size=[0,1].map(i=>+((bounds[i+2]-bounds[i])*circumference).toFixed(2)).join(' × ')+' km';
  return {z,bounds,tiles,n:plan.n,points:plan.points,plan,size,detail,selection,
    metres:circumference*1000/(256*scale)};
}
function showSize() {
  if (offlineMode || downloadController) return;
  const {p,area,options}=areaTools.draft();
  $('saveName').hidden=!!area?.selection;
  $('customName').hidden=!area?.selection;
  $('saveName').textContent=p[0];
  $('saveCoords').textContent=locationLabel(p);
  $('sizeNote').textContent=area
    ? area.size+' · Terrain z'+area.z+(area.zoom>area.z?'–'+Math.min(area.zoom,area.demZoom):'')+
      (options.scene?' · Sentinel-2 to z'+Math.min(14,area.zoom):'')+' · '+
      currentModel.name+' · '+area.points.length+' weather points'
    : 'Outside model coverage or map limits. Adjust the area or choose Best Match.';
  $('areaEstimate').textContent=area ? '≈ '+areaTools.estimate(area,options) : '';
  $('saveArea').disabled=!area || !navigator.onLine;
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
async function fetchTerrain(address, signal, gsi) {
  const tile = await terrainData.get(address, signal, null, false);
  if (!tile.heights.every(Number.isFinite)) throw Error('Terrain incomplete. Try saving again.');
  if (tile.gsi) {
    gsi.push(address.x + '/' + address.y);
    return tile.gsi;
  }
  return terrainData.png(tile);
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
  const draft=previous ? null : areaTools.draft();
  const p=previous?.place || draft.p, km=previous?.km ?? (draft?.area?.selection ? 0 : areaWidth);
  const model=previous ? modelAtlas.byId.get(previous.model || 'best_match') : currentModel;
  const options=previous ? previous.options : draft.options;
  const area=previous ? model && areaPlan(p,km,model,previous.area.selection,previous.area.detail) : draft.area;
  if (!area) {
    $('areaStatus').textContent = 'Model or area no longer available. Save another area.';
    return;
  }
  if (previous?.area.zoom) {
    area.zoom=previous.area.zoom;
    area.demZoom=previous.area.demZoom;
  }
  if (previous && (previous.area.z !== area.z || area.tiles.some(t => !previous.tiles[t.x + '/' + t.y]))) {
    $('areaStatus').textContent = 'Terrain coverage has changed. Save a new area to update this map.';
    return;
  }
  const controller = (downloadController = new AbortController());
  const { signal } = controller;
  const status = $('areaStatus'),
    progress = $('areaProgress');
  const localBudget=!weatherOnly && options?.local?.length ? options.local.length*areaLocal.timeLimit : 0;
  const timeout = setTimeout(() => controller.abort('timeout'), weatherOnly?120000:300000+localBudget);
  const needed = previous ? [] : area.tiles;
  progress.max = needed.length + (weatherOnly ? 1 : 3) + Math.ceil((area.points.length + 1) / 10);
  if (!weatherOnly && options?.scene) progress.max+=area.tiles.length;
  if (!weatherOnly) for (const id of options?.local || []) progress.max+=areaLocal.plan(area,id).tiles.length;
  progress.value = 0;
  $('customName').hidden=true;
  $('saveName').hidden=false;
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
    const levels=previous?.levels || (area.zoom ? areaLevels.plan(area,options) : []);
    const extraBytes=weatherOnly ? 0 : (levels.length ? areaLevels.bytes(levels) : 0)+areaLocal.estimate(area,options?.local)+(options?.topo?1250000:0)+(options?.scene?area.tiles.length*42000:0);
    if (estimate?.quota && estimate.quota - estimate.usage < needed.length * 270000 + 4000000 + extraBytes)
      throw Error('Insufficient storage. Free some space and try again.');
    const tiles = previous?.tiles || {}, gsi = previous?.gsi || [],
      nodes = [],
      tasks = [];
    let outdoor = previous?.outdoor, outdoorFailed = false;
    if (!weatherOnly) tasks.push(async () => {
      try {
        outdoor = await outdoorMap.save(skiData.extent(area.bounds),outdoor,signal);
        outdoorFailed = outdoor?.incomplete;
      } catch {
        signal.throwIfAborted();
        outdoorFailed = true;
      }
    });
    let ski = previous?.ski ?? null, skiFiles = previous?.skiFiles,
      skiVersion = previous?.skiVersion,
      skiFailed = false;
    if (!weatherOnly) tasks.push(async () => {
      try {
        const chunks = [];
        const features = await skiData.load(area.bounds, () => !signal.aborted, chunks);
        skiFiles = chunks;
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
        tiles[tile.x + '/' + tile.y] = await fetchTerrain(tile, signal, gsi);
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
    let maps=previous?.maps;
    if (!weatherOnly && options && (options.topo || options.scene || options.local?.length)) {
      status.textContent='Saving selected maps…';
      // The detailed tiles and overview must refer to the same acquisition.
      const fixed=maps?.image && levels.some(r=>r.kind==='savedImage' && r.done);
      const request=fixed ? {...options,scene:'current',pass:maps.image.pass} : options;
      maps=await areaMaps.save(area,request,maps,signal,()=>progress.value++);
      signal.throwIfAborted();
    }
    const data = {
      id: previous?.id || crypto.randomUUID(),
      maps,options,
      model: model.id,
      km,
      at,
      end,
      place: p,
      area,
      ski,
      skiFiles,
      skiVersion,
      outdoor,
      tiles,
      gsi,
      row,
      grid: surfaceFor(area.plan, nodes, false, at),
    };
    const meta = {
      id: data.id,
      model: model.id,
      at,
      end,
      zone: row.timezone,
      name: p[0],
      label: locationLabel(p),
      size: area.size,
      skiIncluded: Array.isArray(ski),
      skiRetained: skiFailed && Array.isArray(ski),
      outdoorIncluded: !!outdoor?.files.length,
      outdoorPartial: outdoorFailed || outdoor?.incomplete,
    };
    if (area.zoom) meta.levels=levels;
    if (options) meta.coverage=areaMaps.report(area,maps,options,meta);
    $('stopArea').hidden = true;
    status.textContent = 'Verifying saved area…';
    await writePack(meta, data, signal);
    clearTimeout(timeout);
    progress.value = progress.max;
    navigator.storage?.persist?.().catch(() => {});
    status.textContent = previous
      ? (weatherOnly ? 'Weather updated for ' : 'Area updated for ') + p[0] + '.'
      : 'Saved on this device. Choose Open offline to try the saved map.';
    if (maps?.failed?.length || maps?.image?.partial || maps?.topo?.partial || Object.values(maps?.local || {}).some(m=>m.partial))
      status.textContent+=' Check saved map coverage below.';
    if (outdoorFailed) status.textContent += ' Outdoor coverage incomplete. Kept any previously saved data.';
    if (skiFailed)
      status.textContent += ski
        ? ' Kept the previous ski map.'
        : ' Ski map unavailable. Update this area to retry.';
    if (!weatherOnly && levels.length && areaLevels.pending(levels))
      await downloadDetails({...data,levels},signal);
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
    status.scrollIntoView?.({block:'nearest'});
  }
}
async function downloadDetails(pack,signal) {
  const status=$('areaStatus'),progress=$('areaProgress'),stop=$('stopArea');
  const message=status.textContent;
  stop.textContent='Pause download';
  stop.hidden=progress.hidden=false;
  try {
    await areaLevels.download(pack,signal,progress,status);
    status.textContent=areaLevels.pending(pack.levels)
      ? 'Overview saved. Some detail is unavailable. Check coverage or resume later.'
      : message;
  } catch (error) {
    const reason=error.name==='QuotaExceededError'?'Storage is full.':signal.aborted?'Download paused.':'Download interrupted.';
    status.textContent=reason+' Saved tiles are available. Resume to download missing detail.';
  } finally {
    stop.textContent='Cancel download';
    stop.hidden=progress.hidden=true;
  }
}
async function resumeArea(id) {
  if (downloadController || offlineMode || !navigator.onLine) return;
  const controller=downloadController=new AbortController();
  $('savedAreas').inert=true;
  $('areas').classList.add('downloading');
  $('offlineButton').classList.add('saving');
  $('saveArea').hidden=true;
  $('areas').scrollTop=0;
  try {
    const pack=await getPack(id);
    $('saveName').hidden=false;
    $('customName').hidden=true;
    $('saveName').textContent=pack.place[0];
    $('saveCoords').textContent=locationLabel(pack.place);
    $('sizeNote').textContent=pack.area.size;
    $('areaStatus').textContent='Detail saved on this device.';
    await downloadDetails(pack,controller.signal);
    await listAreas();
  } catch {
    $('areaStatus').textContent='Unable to resume the saved area.';
  } finally {
    downloadController=null;
    $('savedAreas').inert=false;
    $('areas').classList.remove('downloading');
    $('offlineButton').classList.remove('saving');
    $('saveArea').hidden=false;
    $('saveForm').hidden=!navigator.onLine;
    showSize();
    $('areaStatus').scrollIntoView({block:'nearest'});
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
      name.textContent = entry.name || 'Saved area';
      const coordsLine = document.createElement('div');
      coordsLine.textContent =
        (modelAtlas.byId.get(entry.model || 'best_match')?.name || 'Saved model') +
        ' · ' +
        (entry.label || 'Earlier download') +
        ' · ' +
        entry.size +
        ' · ' +
        fmt((entry.bytes+(entry.extraBytes||0)) / 1048576, 1) +
        ' MiB';
      const updated = document.createElement('div');
      updated.textContent = 'Saved ' + areaTime(entry.at, entry.zone || 'UTC');
      const expiry = document.createElement('div');
      expiry.textContent =
        !Number.isFinite(entry.end) || entry.end <= Date.now() / 1000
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
          await deviceStore.remove(entry.id);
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
        if (areaLevels.pending(entry.levels)) {
          const resume=document.createElement('button');
          resume.textContent='Resume download';
          resume.className='area-refresh';
          resume.onclick=()=>resumeArea(entry.id);
          actions.append(resume);
        }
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
          refresh.title = weatherOnly ? 'Keep terrain, saved maps, ski and Outdoor data' : 'Refresh weather, saved maps, ski and Outdoor data';
          refresh.onclick = () => update(weatherOnly);
          actions.append(refresh);
        }
      }
      actions.append(remove);
      if (entry.outdoorIncluded || entry.outdoorPartial)
        coordsLine.textContent += entry.outdoorPartial ? ' · Partial Outdoor' : ' · Outdoor';
      if (!entry.skiIncluded) coordsLine.textContent += ' · No ski map';
      card.append(name, coordsLine, updated, expiry);
      if (entry.coverage) card.append(areaMaps.summary([...entry.coverage,...areaLevels.report(entry.levels)]));
      card.append(actions);
      list.append(card);
    }
  } catch {
    list.textContent = 'Device storage is unavailable. Use a standard browser window with site data enabled.';
  }
}
function setupAreas() {
  areaTools.setup();
  $('offlineButton').onclick = () => {
    browseOffline.status();
    if (!downloadController) {
      areaTools.sync();
      areaTools.storage();
      showSize();
      $('areaStatus').textContent =
        !navigator.onLine && !offlineMode ? 'Offline · Only downloaded data is available.' : '';
    }
    $('saveForm').hidden = (!navigator.onLine && !downloadController) || offlineMode;
    $('goLive').hidden = !offlineMode;
    $('browseMap').hidden = !offlineMode;
    $('goLive').disabled = !navigator.onLine;
    $('areas').showModal();
    listAreas();
  };
  $('savedBadge').onclick = () => $('offlineButton').click();
  $('closeAreas').onclick = () => $('areas').close();
  $('saveArea').onclick = () => saveArea();
  $('stopArea').onclick = () => downloadController?.abort();
  $('goLive').onclick = () => location.assign('./');
  $('browseMap').onclick = () => location.assign('./?offline=browse');
  $('coverageToggle').onclick = browseOffline.toggleCoverage;
  $('coverageClose').onclick = browseOffline.hideCoverage;
  for (const button of $('areaSizes').children)
    button.onclick = () => {
      areaTools.reset();
      areaWidth = +button.dataset.km;
      for (const b of $('areaSizes').children) b.setAttribute('aria-pressed', String(b === button));
      showSize();
    };
  window.addEventListener('offline', () => {
    $('goLive').disabled = true;
    if (!offlineMode) {
      $('saveForm').hidden = !downloadController;
      $('saveArea').disabled = true;
      browseOffline.disconnect();
    }
  });
  window.addEventListener('online', () => {
    $('goLive').disabled = false;
    if (!offlineMode) {
      browseOffline.reconnect();
      $('saveForm').hidden = false;
      showSize();
    }
  });
}
function localTileOptions() {
  return {
    bounds: offlineBounds,
    minNativeZoom: offlinePack.area.z,
    maxNativeZoom: areaLevels.max(offlinePack),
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
    if (pastMap?.forecast) exitPastMap();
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
    const [west, north, east, south] = pack.area.bounds;
    offlineBounds = L.latLngBounds(coords(west, south), coords(east, north));
    const z = pack.area.z;
    map.setMinZoom(z - 2);
    map.setMaxZoom(Math.min(mapLink.maxZoom, Math.max(z+6,areaLevels.max(pack)+2)));
    map.setMaxBounds(offlineBounds);
    map.options.maxBoundsViscosity = 1;
    const initial=pack.area.selection && !pack.options?.start3D
      ? map.getBoundsZoom(offlineBounds,false,L.point(20,120))
      : Math.max(z-1,map.getBoundsZoom(offlineBounds,true));
    map.setView(pack.place.slice(2,4),initial, {
      animate: false,
    });
    areaMaps.menu(pack);
    base = new TerrainSurface({ kind: reliefKind(), savedBase:true, key:$('basemap').value,
      ...localTileOptions(), maxZoom: mapLink.maxZoom, attribution:areaMaps.credit($('basemap').value) });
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
    outdoorMap.restore(pack.outdoor);
    skiMap.refresh();
    refreshOffline();
    if (pack.options?.start3D) toggle3D();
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
