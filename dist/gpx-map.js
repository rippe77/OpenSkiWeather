'use strict';
const gpxRoutes = (() => {
  const source = 'luode-gpx', outline = '#112237', shapes = new Map();
  const key = 'luode-gpx-visible';
  let rows = [], enabled = true, pending = false, loading = false, rendered;
  const dialog = $('gpxDialog'), canvas = $('gpxCanvas'), message = $('gpxMessage');

  // Native lines follow the pitched terrain and the camera while dragging.
  function drawGL() {
    const current = gl.getSource(source);
    if (current && current === rendered) return;
    if (!current && (!enabled || !shapes.size)) return;
    const data = {type: 'FeatureCollection', features: []};
    for (const {id, colour} of enabled ? rows : []) {
      const shape = shapes.get(id);
      if (!shape) continue;
      const add = (type, coordinates) => {
        if (coordinates.length) data.features.push({type: 'Feature', properties: {colour},
          geometry: {type, coordinates}});
      };
      add('MultiLineString', shape.lines);
      add('MultiPoint', shape.points);
    }
    if (current) current.setData(data);
    else {
      gl.addSource(source, {type: 'geojson', data, maxzoom: 16, tolerance: 0.4});
      for (const [suffix, width, colour] of [['edge', 7, outline], ['path', 4, ['get','colour']]]) {
        gl.addLayer({id: source + '-' + suffix, type: 'line', source,
          filter: ['==', ['geometry-type'], 'LineString'], layout: {'line-cap':'round','line-join':'round'},
          paint: {'line-color': colour, 'line-width': width}});
      }
      gl.addLayer({id: source + '-point', type: 'circle', source,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {'circle-radius': 5, 'circle-color': ['get','colour'], 'circle-stroke-width': 2,
          'circle-stroke-color': outline}});
    }
    rendered = gl.getSource(source);
  }

  // Use stored bounds to decode one nearby file at a time,
  // then check the current camera again before picking up another file.
  function intersects([w,s,e,n], view) {
    const shift = 360 * Math.round((view.getCenter().lng - (w+e)/2) / 360);
    return view.intersects([[s,w+shift],[n,e+shift]]);
  }
  async function loadNearby() {
    const view = glReady ? gl.getBounds() : map.getBounds().pad(relief ? 1 : .15);
    const bounds = L.latLngBounds([view.getSouth(), view.getWest()], [view.getNorth(), view.getEast()]);
    const row = rows.find(r => !shapes.has(r.id) && !r.failed && intersects(r.bounds, bounds));
    if (!row) return;
    loading = true;
    try {
      const file = await gpxLibrary.original(row);
      const text = await file.text();
      if (rows.includes(row)) shapes.set(row.id, gpxLibrary.parse(text));
    } catch {
      row.failed = true;
      $('gpxNotice').textContent = 'Could not display a GPX file. Open Saved tracks to retry.';
      $('gpxNotice').hidden = false;
    } finally {
      loading = false;
      rendered = null;
      draw();
    }
  }
  function draw() {
    canvas.hidden = true;
    if (enabled && !loading && !movingMap && shapes.size < rows.length) loadNearby();
    if (glReady) return drawGL();
    rendered = null;
    if (!enabled || !shapes.size || movingMap) return;
    const size = map.getSize(), ratio = Math.min(devicePixelRatio, 2);
    canvas.width = size.x * ratio;
    canvas.height = size.y * ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.lineJoin = ctx.lineCap = 'round';
    const center = map.getCenter().lng, view = map.getBounds();
    for (const row of rows) {
      const shape = shapes.get(row.id);
      if (!shape) continue;
      const [w,,e] = shape.bounds, offset = 360 * Math.round((center - (w+e)/2) / 360);
      if (!relief && !intersects(shape.bounds, view)) continue;
      function project([lng, lat]) {
        const p = screenPoint(L.latLng(lat, lng + offset));
        return relief && p.x === -1 && p.y === -1 ? null : p;
      }
      ctx.beginPath();
      for (const line of shape.lines) {
        let last;
        for (const coord of line) {
          const p = project(coord);
          if (p && last) ctx.lineTo(p.x, p.y);
          else if (p) ctx.moveTo(p.x, p.y);
          last = p;
        }
      }
      ctx.lineWidth = 7;
      ctx.strokeStyle = outline;
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.strokeStyle = row.colour;
      ctx.stroke();
      ctx.fillStyle = row.colour;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 2;
      for (const coord of shape.points) {
        const p = project(coord);
        if (!p) continue;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    canvas.hidden = false;
  }

  function fit(row) {
    const [w,s,e,n] = row.bounds;
    if (offlineMode && !offlineBounds?.contains(L.latLngBounds([s,w],[n,e]))) {
      message.textContent = 'This route extends outside the saved area. Open the full map to view it.';
      return;
    }
    dialog.close();
    gpsTracker.release();
    closeInspection();
    if (smallScreen.matches) setPane('layers', false);
    if (w === e && s === n) return viewLocation([s,w], 15);
    const size = map.getSize();
    const left = Math.min(42 + $('layersPane').offsetWidth, size.x * .38);
    const right = Math.min(42 + $('pointPane').offsetWidth, size.x * .38);
    const top = Math.min(90, size.y * .2), bottom = Math.min(145, size.y * .28);
    if (glReady) gl.fitBounds([[w,s],[e,n]], {duration: 0, maxZoom: 15, padding: {left,right,top,bottom}});
    else map.fitBounds([[s,w],[n,e]], {maxZoom: 16, animate: false,
      paddingTopLeft: [left,top], paddingBottomRight: [right,bottom]});
  }

  function track(row, shape) {
    return {type:0, gpx:row.id, label:row.name, kind:'GPX', colour:row.colour,
      bounds:row.bounds, parts:shape.lines, heights:shape.heights};
  }
  function tracks() {
    if (!enabled) return [];
    return rows.filter(row => shapes.get(row.id)?.lines.length).map(row => track(row,shapes.get(row.id)));
  }
  async function analyse(row) {
    let shape = shapes.get(row.id);
    if (!shape) {
      const file = await gpxLibrary.original(row);
      shape = gpxLibrary.parse(await file.text());
    }
    if (!shape.lines.length) {
      message.textContent = 'A profile needs a track or route with at least two points.';
      return;
    }
    shapes.set(row.id,shape);
    if (!enabled) setVisible(true);
    dialog.close();
    routeProfile.open(track(row,shape));
  }
  async function download(row) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await gpxLibrary.original(row));
    a.download = row.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  function renderList() {
    const list = $('gpxList');
    list.replaceChildren();
    for (const row of rows) {
      const item = document.createElement('section');
      const name = document.createElement('h3'), stats = document.createElement('div');
      name.textContent = row.name;
      name.style.borderColor = row.colour;
      stats.textContent = row.stats;
      item.append(name, stats);
      const actions = document.createElement('div');
      actions.className = 'gpx-actions';
      function button(label, action) {
        const el = document.createElement('button');
        el.textContent = label;
        el.onclick = action;
        actions.append(el);
      }
      button('View', () => {
        if (!enabled) setVisible(true);
        fit(row);
      });
      if (row.hasPath !== false)
        button('Profile', () => run(() => analyse(row)));
      button('Download', () => run(() => download(row)));
      button('Delete', () => {
        if (confirm('Permanently delete “' + row.name + '” from this browser?')) run(async () => {
          await gpxLibrary.remove(row.id);
          await refresh();
          message.textContent = 'Deleted from this browser.';
        });
      });
      item.append(actions);
      list.append(item);
    }
  }
  async function refresh(imported) {
    rows = await gpxLibrary.list();
    const ids = new Set(rows.map(row => row.id));
    for (const id of shapes.keys()) if (!ids.has(id)) shapes.delete(id);
    if (imported && ids.has(imported.id)) shapes.set(imported.id, imported.shape);
    $('gpxNotice').hidden = true;
    if (dialog.open) renderList();
    sync();
  }
  function sync() {
    routeProfile.checkLayers();
    rendered = null;
    $('gpxLayer').hidden = $('manageGpx').hidden = !rows.length;
    $('manageGpx').textContent = 'Saved tracks (' + rows.length + ')';
    $('gpxLayer').classList.toggle('current-layer', enabled);
    $('gpxTracks').setAttribute('aria-pressed', String(enabled));
    syncLayerToggle($('gpxSwitch'), 'GPX tracks', enabled);
    draw();
  }
  function setVisible(on) {
    enabled = on;
    try { localStorage.setItem(key, on ? 'on' : 'off'); } catch {}
    sync();
  }
  async function run(task) {
    if (pending) return;
    pending = true;
    $('gpxList').inert = $('importGpx').disabled = true;
    message.textContent = '';
    try {
      await task();
    } catch (error) {
      message.textContent = error instanceof gpxLibrary.ImportError ? error.message :
        error?.name === 'QuotaExceededError' ? 'Storage full. Free space and try again.' :
        'Could not read or save this GPX. Check the file and browser storage permissions.';
      if (dialog.open) renderList();
      else {
        $('gpxNotice').textContent = message.textContent;
        $('gpxNotice').hidden = false;
      }
    } finally {
      $('gpxList').inert = $('importGpx').disabled = pending = false;
    }
  }
  async function storageStatus(request = false) {
    let persistent = false;
    try {
      persistent = await navigator.storage?.persisted?.();
      if (request && !persistent) persistent = await navigator.storage.persist();
    } catch {} // Private browsing and some engines do not grant persistent storage.
    $('gpxStorage').textContent = persistent
      ? 'Persistent storage enabled. Clearing site data removes your routes. Keep a backup.'
      : 'The browser can remove site data when space runs low. Keep a backup.';
  }
  function open() {
    layerHelp.hide();
    dialog.showModal();
    dialog.scrollTop = 0;
    storageStatus();
  }
  function setup() {
    try { enabled = localStorage.getItem(key) !== 'off'; } catch {}
    layerHelp.attachHelp($('gpxLayer'), 'GPX tracks',
      'Show or hide all imported tracks, routes and waypoints. Saved tracks stay in this browser.');
    $('gpxTracks').onclick = $('gpxSwitch').onclick = () => {
      layerHelp.hide();
      setVisible(!enabled);
    };
    $('closeGpx').onclick = () => dialog.close();
    dialog.onkeydown = e => { if (e.key === 'Escape') e.stopPropagation(); };
    $('manageGpx').onclick = () => {
      open();
      run(refresh);
    };
    $('importGpx').onclick = () => $('gpxFile').click();
    $('gpxFile').onchange = e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      open();
      run(async () => {
        message.textContent = 'Importing…';
        const imported = await gpxLibrary.save(file, rows.length);
        storageStatus(true);
        message.textContent = imported.duplicate ? 'Already saved. Showing the existing track.' : 'Saved in this browser.';
        await refresh(imported);
        if (!enabled) setVisible(true);
      });
    };
    dialog.onclose = () => { if (!dialog.open) $('gpxList').replaceChildren(); };
    run(refresh);
  }
  async function saveRecording(file,draftId,recovered=false) {
    const saved=await gpxLibrary.save(file,rows.length,draftId);
    await refresh(saved);
    if (recovered) return;
    storageStatus(true);
    if (!enabled) setVisible(true);
  }
  return {draw, setup, tracks, saveRecording};
})();
