'use strict';
// A browsed view can have holes. Only an explicit saved area guarantees a
// complete terrain grid and a verified forecast through its stated deadline.
const browseOffline = (() => {
  let ready = false, started = false, timer, prep, original, overlay, revision = 0;
  let holding = false;
  let shell = 'Preparing offline startup…';
  function status() {
    $('browseStatus').textContent = offlineMode || !navigator.onLine && navigator.serviceWorker?.controller
      ? 'Offline startup available' : shell;
    $('coverageToggle').disabled = !!(glReady || relief || offlineMode);
    $('coverageToggle').title = glReady || relief ? 'Switch to 2D for coverage' : '';
    $('coverageToggle').hidden = offlineMode;
  }
  async function prepare() {
    if (!navigator.onLine || !navigator.serviceWorker || !window.isSecureContext) {
      shell = 'Offline startup unavailable';
      status();
      return;
    }
    try {
      await Promise.race([prepareShell(),timeoutAfter(30000,'Could not verify offline startup')]);
      shell = 'Offline startup available';
      ready = true;
    } catch { shell = 'Offline startup unavailable · Reconnect and reload'; }
    status();
  }
  function keepView() {
    if (!started || offlineMode) return;
    try {
      // Only map parameters, never invitation links or place names.
      const params = new URLSearchParams(new URL(mapLink.create()).hash.slice(1));
      if (original) params.set('base',original);
      localStorage.setItem('luode-browse-v1', '#' + params.toString().replaceAll('%2C',','));
    } catch {}
  }
  // One coarse backdrop for the settled view. Never bulk-download Esri
  // imagery or warm a high-resolution mountain for a zoomed-out camera.
  async function backdrop(signal) {
    const network = navigator.connection;
    if (!navigator.onLine || document.hidden || network?.saveData || /2g/.test(network?.effectiveType) ||
        $('basemap').value === 'relief' || glReady || relief || !diskSpace.limit('terrain')) return;
    const [west,north,east,south] = box();
    // Reduce resolution until at most twelve 256px tiles cover the view.
    let z = Math.min(13,map.getZoom()), n;
    while (z > 0) {
      n = 2 ** z;
      if ((Math.ceil(east*n)-Math.floor(west*n)) * (Math.ceil(south*n)-Math.floor(north*n)) <= 12) break;
      z--;
    }
    n = 2 ** z;
    for (let y=Math.max(0,Math.floor(north*n)); y<Math.min(n,Math.ceil(south*n)); y++)
      for (let x=Math.floor(west*n); x<Math.ceil(east*n); x++) {
        if (signal.aborted || movingMap || !navigator.onLine || document.hidden) return;
        try { await terrainData.get({z,x:(x%n+n)%n,y},signal); } catch {}
      }
    if (overlay) draw();
  }
  function remember() {
    if (!started) return;
    keepView();
    prep?.abort();
    clearTimeout(timer);
    if (overlay) draw();
    if (navigator.onLine) timer = setTimeout(() => {
      prep = new AbortController();
      backdrop(prep.signal).catch(() => {});
    }, 1400);
  }
  // Keep the frame already on screen through a radio drop. Any new offline
  // view uses terrain, just like launching the app without a connection.
  function offlineMove() {
    if (!holding || navigator.onLine) return;
    holding = false;
    original = $('basemap').value;
    $('basemap').value = 'relief';
    baseLayer('relief');
  }
  function disconnect(initial = false) {
    prep?.abort();
    clearTimeout(timer);
    $('savedBadge').hidden = false;
    $('savedBadge').textContent = 'Offline · Cached map';
    document.body.classList.add('disconnected');
    $('offlineButton').classList.add('disconnected');
    const select = $('basemap');
    holding = !sentinel.isScene(select.value) && select.value !== 'relief';
    if (holding && (initial || !(glReady || relief || base?.hasImage?.()))) offlineMove();
    for (const option of select.options)
      option.disabled = option.value !== 'relief' && !sentinel.isScene(option.value);
    if (initial) return;
    if (point) { pointNote = 'Saved forecast'; pointChanged(); }
    cancelGrid();
    loadGrid();
  }
  function reconnect() {
    if (offlineId === 'browse') history.replaceState(null,'',location.pathname);
    $('savedBadge').hidden = true;
    $('offlineButton').classList.remove('disconnected');
    document.body.classList.remove('disconnected');
    const select = $('basemap');
    for (const option of select.options) option.disabled = false;
    if (holding) {
      holding = false;
      if (glReady) gl.refreshTiles('base');
      else if (relief) relief.schedule();
      else base?.recover?.();
    } else if (original) {
      select.value = original;
      baseLayer(original);
      original = null;
    } else base?.redraw?.();
    for (const layer of terrains.values()) layer.redraw();
    if (!ready) prepare();
    skiMap.refresh();
    remember();
  }
  function start(preferredBase) {
    started = true;
    window.addEventListener('pagehide',keepView);
    const trim = () => {
      for (const kind of ['terrain','ski','satellite','basemap']) deviceStore.put(kind).catch(() => {});
      liveCache.trim();
      weatherCache.prune();
    };
    diskSpace.watch(trim);
    diskSpace.check(true).then(() => {
      trim();
      deviceStore.importTerrain().catch(() => {});
    });
    if (!navigator.onLine) {
      original = sentinel.isScene(preferredBase) ? null : preferredBase;
      disconnect(true);
    } else {
      prepare();
      remember();
    }
  }

  function hideCoverage() {
    revision++;
    overlay?.remove();
    overlay = null;
    $('coverageLegend').hidden = true;
    $('coverageToggle').setAttribute('aria-pressed','false');
    $('coverageToggle').textContent = 'Show offline coverage';
  }
  function toggleCoverage() {
    $('areas').close();
    if (overlay) return hideCoverage();
    if (glReady || relief || offlineMode) return;
    overlay = L.layerGroup().addTo(map);
    $('coverageLegend').hidden = false;
    $('coverageToggle').setAttribute('aria-pressed','true');
    $('coverageToggle').textContent = 'Hide offline coverage';
    draw();
  }
  async function draw() {
    if (!overlay) return;
    const ticket = ++revision;
    const valid = () => revision === ticket && !!overlay;
    const label = $('coverageStatus');
    label.textContent = 'Checking this view…';
    const bounds = box(), z = map.getZoom(), centre = (bounds[0]+bounds[2])/2;
    const [w,n,e,s] = bounds;
    function rect([x0,y0,x1,y1],color) {
      const shift = Math.round(centre-(x0+x1)/2);
      if (x1+shift < w || x0+shift > e || y1 < n || y0 > s) return;
      L.rectangle([[coords(0,y0)[0],(x0+shift)*360-180],[coords(0,y1)[0],(x1+shift)*360-180]],
        {color,weight:1,fillOpacity:0.23,interactive:false}).addTo(overlay);
    }
    try {
      const [keys,areas] = await Promise.all([deviceStore.keys(),savedList()]);
      if (!valid()) return;
      overlay.clearLayers();
      const cells = new Set();
      for (const key of keys) {
        const [type,level,x,y] = key.split('/');
        if (type === 'ski' || +level < z-5 || +level > z) continue;
        const cell = [level,x,y].join('/');
        if (cells.has(cell)) continue;
        cells.add(cell);
        const scale = 2 ** level;
        rect([x/scale,y/scale,(+x+1)/scale,(+y+1)/scale],'#ffca55');
      }
      for (const area of areas) {
        const b = area.bounds || (await getPack(area.id))?.area?.bounds;
        if (!valid()) return;
        if (b) rect(b,area.end <= Date.now()/1000 ? '#ff6767' : '#9aeb69');
      }
      const fields = gridFields(pastMap);
      let samples = 0;
      const group = pastMap ? historyGroup(pastMap) : forecastGroup();
      await weatherCache.nearby(group, key => {
        const [lat,lng] = key.split(',').map(Number);
        const [x,y] = world({lat,lng});
        return x+Math.round(centre-x)>=w && x+Math.round(centre-x)<=e && y>=n && y<=s;
      }, (key,entry) => {
        if (!weatherCache.coversFields(entry.row,fields)) return;
        if (!pastMap && sampleAt(entry.row,stampTime())<0) return;
        const [lat,lng] = key.split(',').map(Number);
        if (samples++ < 900) L.circleMarker([lat,lng+360*Math.round(centre-(lng+180)/360)],
          {radius:3,color:'#112a32',weight:1,fillColor:'#85edff',fillOpacity:1,interactive:false}).addTo(overlay);
      },valid,{includeSaved:true,diskOnly:true});
      if (valid()) label.textContent = 'Zoom ' + z + ' · ' + samples + ' cached samples · ' + currentModel.name;
    } catch { if (valid()) label.textContent = 'Storage unavailable'; }
  }
  return {start,status,remember,disconnect,reconnect,offlineMove,hideCoverage,toggleCoverage,
    changedBase() { holding = false; original = null; remember(); }};
})();
