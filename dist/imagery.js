'use strict';
// Independent image sources share one projection, frame clock and tile cache.
const imageryMap = (() => {
  const { periods, covers, indices, times, tilePlan, colours } = jmaData;
  const products = { ...jmaData.products, ...liveData.products };
  const params = new URLSearchParams(location.search);
  const local = Object.keys(jmaData.products).find((id) => id.slice(3).toLowerCase() === params.get('jma'));
  const shortcut = local || Object.keys(liveData.products).find((id) => id === params.get('live'));
  let source = null, lastMask, lastFrame;
  const zoom = () => glReady ? gl.getZoom() + 1 : map.getZoom();
  function feed(id) {
    const p = glReady ? gl.getCenter() : map.getCenter();
    return localMaps.products[id] || liveData.source(id, p.lat, p.lng, zoom());
  }
  const catalogs = new Map();
  const canvas = $('jmaCanvas'), glName = 'jma-weather';
  let key, product, frames = [], index = -1, live = true, snowHours = 3;
  let previous = 'wind', available = false, session = 0, lastCheck = 0;
  let playing = false, pending, retryFrame, timelineWarning = '', lastOverlay, lastPlan;
  let warmTimer, warming, direction = -1;
  const scans = new Map();
  const zone = () => source ? ' UTC' : ' JST';
  const displayTime = (s, day = false) => clock(s, source ? 'UTC' : 'Asia/Tokyo', {
    ...(day ? { day: 'numeric', month: 'short' } : {}),
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const selected = () => [...active].find((id) => products[id]);
  function inRegion() {
    const p = glReady ? gl.getCenter() : map.getCenter();
    return !offlineMode && covers(p.lat, p.lng);
  }
  function setup() {
    $('satYear').textContent = new Date().getUTCFullYear();
    if (offlineMode) return;
    $('liveTab').hidden = false;
    if (shortcut || livePanel.shortcut) {
      const areas = { alps: 0, norway: 1, canada: 2, japan: 3, finland: 4, andes: 5, nz: 6, utah: 7, au: 8, australia: 8, chile: 9, austria: 10, swiss: 11, sweden: 12, hotham: 13, ushuaia: 14, argentina: 5 };
      const area = params.get('area');
      if (local) place = presets[3];
      else if (Object.hasOwn(areas, area)) place = presets[areas[area]];
      map.setView(place.slice(2), local ? 11 : livePanel.shortcut ? 9 : shortcut === 'radar' ? 8 : 7, { animate: false });
      group = local ? 'japan' : 'live';
      if (shortcut && localMaps.allowed(shortcut,place.slice(2))) {
        active.clear();
        active.add(shortcut);
        layer = shortcut;
      }
      if (smallScreen.matches) setPane('layers',true);
      const url = new URL(location.href);
      for (const param of ['jma', 'live', 'area']) url.searchParams.delete(param);
      history.replaceState(null, '', url);
    }
    region();
    $('jmaExit').onclick = exit;
    $('jmaLive').onclick = () => {
      pause();
      live = true;
      if (frames.length) select(latest());
      if (Date.now() - lastCheck > 60000) refresh();
    };
    $('jmaRetry').onclick = () => {
      pause();
      if (retryFrame && frames.includes(retryFrame)) return select(frames.indexOf(retryFrame));
      catalogs.clear();
      refresh();
    };
    $('jmaScrub').oninput = (e) => {
      pause();
      select(+e.target.value, 45);
    };
    $('jmaPlay').onclick = () => {
      if (playing) {
        pause();
        scheduleWarm();
        return;
      }
      if (!frames.length || movingMap || document.hidden) return;
      playing = true;
      $('jmaPlay').innerHTML = icon('pause');
      $('jmaPlay').setAttribute('aria-label', source ? 'Pause observation animation' : 'Pause JMA animation');
      if (!pending) advance(true);
    };
    setInterval(() => {
      if (key && !document.hidden && !playing && !pastMap && !movingMap &&
          Date.now() - lastCheck >= (source || product.path === 'snow' ? 300000 : 60000)) refresh();
    }, 30000);
    window.addEventListener('online', () => { if (key) sync(true); });
    window.addEventListener('offline', () => {
      stopWarming();
      if (key) { pause(); timelineWarning = 'Offline · Saved images'; notice(); refresh(); }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { stopWarming(); pause(); }
      else if (key && Date.now() - lastCheck > 60000) refresh();
      else if (key && !lastOverlay && !pending) draw();
      else if (key) scheduleWarm();
    });
  }
  function region() {
    const visible = inRegion();
    $('jmaTab').hidden = !visible;
    if (available === visible) return;
    available = visible;
    if (!visible) {
      if (group === 'japan') group = 'sky';
      if (jmaData.products[selected()]) {
        restore();
        if (!pastMap) {
          sync();
          syncTerrain();
        }
      }
    }
    if (!pastMap) renderLayers();
  }
  function underlay(ids) {
    return ids.includes(previous) ? previous : ids.at(-1);
  }
  function restore(keepGroup = false) {
    const old = selected();
    if (!old) return;
    active.delete(old);
    if (!active.size) active.add(layerSupport.reason(previous) ? 'temp' : previous);
    if (layer === old) layer = underlay([...active]);
    if (!keepGroup && (group === 'japan' || group === 'live'))
      group = Object.keys(groups).find((g) => groups[g].includes(layer)) || 'sky';
  }
  function exit({keepGroup = false} = {}) {
    if (!selected()) return;
    // Image-only links need a new forecast. Stacked images leave the
    // existing samples, in-flight work and quota pause intact.
    const reuseGrid = active.size > 1;
    restore(keepGroup);
    layersChanged({reuseGrid});
  }
  function before(id) {
    if (products[id]) {
      const old = selected();
      if (!products[layer] && active.has(layer)) previous = layer;
      if (!$('week').hidden) toggleWeek(false);
      if (old) active.delete(old);
    }
  }
  function pause() {
    playing = false;
    if (pending?.play) cancelDraw();
    $('jmaPlay').innerHTML = icon('play');
    $('jmaPlay').setAttribute('aria-label', source ? 'Play observation animation' : 'Play JMA animation');
  }
  function sync(force = false) {
    const candidate = selected();
    const next = !pastMap && !offlineMode && (available || liveData.products[candidate]) ? candidate : undefined;
    if (!force && next === key) return;
    const targetTime = !live && frames[index]?.t;
    if (key) {
      pause();
      clearImage();
    }
    if (key !== next && source?.raw) localMaps.reset();
    if (key !== next && !force) live = true;
    key = next;
    direction = -1;
    source = feed(key);
    $('jmaScrub').setAttribute('aria-label', source ? 'Observation time' : 'JMA map time');
    $('jmaPlay').setAttribute('aria-label', source ? 'Play observation animation' : 'Play JMA animation');
    $('jmaLive').title = source ? 'Follow latest available image' : 'Follow the latest analysis';
    session++;
    frames = [];
    index = -1;
    lastCheck = 0;
    timelineWarning = '';
    $('forecastTimeline').classList.toggle('jma-mode', !!key);
    $('jmaControls').hidden = $('jmaRail').hidden = !key;
    $('jmaPoint').hidden = !key;
    if (!key) {
      live = true;
      if (imageHour != null) {
        imageHour = null;
        if (!pastMap) show();
      }
      return;
    }
    stop();
    product = { ...products[key] };
    if (key === 'jmaSnow') {
      product.element = 'snowf' + String(snowHours).padStart(2, '0') + 'h';
      product.limits = periods[snowHours];
      product.unit = 'cm / ' + snowHours + ' h';
    }
    $('jmaLive').textContent = source?.local && (source.daily || ['NASA','NOAA'].includes(source.provider)) ? 'Latest' : 'Live';
    $('jmaSource').title = 'Source · ' + (source?.provider || 'Japan Meteorological Agency');
    $('jmaSource').href = source?.href || 'https://www.jma.go.jp/bosai/' + product.page + '/';
    $('jmaSource').textContent = source?.title || product.name + ' · ' + product.grid;
    $('jmaStamp').textContent = 'Loading frames…';
    $('jmaStamp').removeAttribute('title');
    $('jmaPhase').textContent = '';
    $('jmaLive').setAttribute('aria-pressed', 'false');
    $('jmaScrub').removeAttribute('aria-valuetext');
    $('jmaPoint').textContent = 'Model values · ' + displayTime(stampTime(), true) + zone();
    $('jmaPlay').disabled = $('jmaLive').disabled = $('jmaScrub').disabled = true;
    $('jmaTicks').replaceChildren();
    $('jmaScrub').value = 0;
    notice(source ? 'Checking latest image…' : 'Loading JMA…');
    refresh(targetTime);
  }
  function legend(id) {
    if (localMaps.products[id]) return localMaps.legend(localMaps.products[id]);
    if (liveData.products[id]) return liveData.legend(id, feed(id));
    const p = id === key ? product : products[id];
    const colors = colours.slice(-p.limits.length - 1);
    $('legendName').textContent = p.name + ' · ' + p.unit;
    $('ramp').style.background = 'linear-gradient(90deg,' + colors.map((c, i) =>
      c + ' ' + (100 * i / colors.length) + '% ' + (100 * (i + 1) / colors.length) + '%').join(',') + ')';
    $('ticks').replaceChildren(...p.limits.map((limit, i) => {
      const tick = document.createElement('span');
      tick.style.left = 100 * (i + 1) / colors.length + '%';
      tick.textContent = limit;
      return tick;
    }));
    $('layerNote').textContent = p.note;
    if (id === 'jmaSnow') {
      $('periods').hidden = false;
      for (const h of Object.keys(periods)) {
        const b = document.createElement('button');
        b.textContent = h + 'h';
        b.setAttribute('aria-pressed', String(+h === snowHours));
        b.onclick = () => {
          if (+h === snowHours) return;
          snowHours = +h;
          sync(true);
          renderLegend();
        };
        $('periods').append(b);
      }
    }
  }
  function notice(msg = '', retry = false) {
    $('jmaState').textContent = msg || timelineWarning;
    $('jmaRetry').hidden = !navigator.onLine || !(retry || timelineWarning);
  }
  function latest() {
    const current = frames.findLastIndex((f) => f.t === f.run);
    return current < 0 && !navigator.onLine ? frames.length - 1 : current;
  }
  function list(url) {
    const hit = catalogs.get(url);
    if (hit && Date.now() >= hit.at && Date.now() - hit.at < 55000) {
      apiMonitor.reused(source?.provider || 'JMA', 'memory');
      return hit.task;
    }
    const channel = source;
    if (channel?.id === 'radar' && !liveData.reserve(Date.now()))
      return Promise.reject(Error('Radar request limit'));
    const task = apiMonitor.fetchJSON(url, AbortSignal.timeout(18000),
      channel ? { label: channel.title, provider: channel.provider, format: channel.format } :
        { label: 'JMA · ' + product.name.slice(4) + ' times', provider: 'JMA' },
      (data) => {
        const rows = channel ? liveData.frames(channel, data) : data;
        if (!Array.isArray(rows) || !rows.length) throw Error('Empty image timeline');
        return rows;
      });
    catalogs.set(url, { task, at: Date.now() });
    task.catch(() => { if (catalogs.get(url)?.task === task) catalogs.delete(url); });
    return task;
  }
  const frameKey = () => [key,source?.id || product.element].join('/');
  async function savedFrames() {
    const bounds = relief?.scene ? reliefBounds(relief.scene) : box();
    const p = source?.raw ? null : source ? liveData.plan(source,bounds,zoom()) : tilePlan(bounds,zoom());
    if (!source?.raw && !p) return [];
    if (p) p.size ??= 256;
    return liveCache.frames(frameKey(),source?.provider || 'JMA',source?.raw ? 'radar' : 'tile',
      f => frameURLs(f,p));
  }
  async function refresh(targetTime) {
    const token = ++session;
    lastCheck = Date.now();
    const offline = !navigator.onLine;
    const results = await Promise.allSettled(offline ? [savedFrames()] : source?.local ? [localMaps.frames(source)] : (source ? [source.url] : indices(product)).map(list));
    if (token !== session || !key || playing) return;
    const data = results.flatMap((r) => r.value || []);
    const next = source || offline ? data : times(product, data);
    if (offline && !next.length) {
      clearImage();
      frames = [];
      index = -1;
      $('jmaTicks').replaceChildren();
      $('jmaPlay').disabled = $('jmaScrub').disabled = $('jmaLive').disabled = true;
      $('jmaLive').textContent = 'Saved';
      timelineWarning = 'No saved images here';
      $('jmaStamp').textContent = 'Offline';
      if (imageHour != null) { imageHour = null; show(); }
      notice();
      return;
    }
    if (!offline && (!next.some(f=>f.run===f.t) || Date.now() / 1000 - next.findLast((f) => f.run === f.t).t >
        (source ? source.maxAge : product.path === 'snow' ? 8100 : product.path === 'nowc' ? 1800 : 3600))) {
      if (!frames.length) $('jmaStamp').textContent = 'No recent frames';
      $('jmaLive').setAttribute('aria-pressed', 'false');
      timelineWarning = frames.length ? 'Update unavailable · check time' : (source?.provider || 'JMA') + ' unavailable';
      notice();
      return;
    }
    const selectedTime = frames[index]?.t || targetTime;
    frames = next;
    const current = latest();
    timelineWarning = offline ? 'Offline · Saved images' : results.some((r) => r.status === 'rejected') ? 'Limited JMA coverage' : '';
    let pick = current;
    if (!live && selectedTime) {
      for (let i = 0; i < frames.length; ++i)
        if (Math.abs(frames[i].t - selectedTime) < Math.abs(frames[pick].t - selectedTime)) pick = i;
    }
    $('jmaPlay').disabled = $('jmaScrub').disabled = frames.length < 2;
    $('jmaLive').disabled = offline;
    $('jmaLive').textContent = offline ? 'Saved' : source?.local && (source.daily || ['NASA','NOAA'].includes(source.provider)) ? 'Latest' : 'Live';
    $('jmaScrub').max = Math.max(1,frames.length - 1);
    $('jmaTicks').replaceChildren(...[...new Set([0, current, frames.length - 1])].map((i) => {
      const tick = document.createElement('button');
      tick.type = 'button';
      tick.style.left = 100 * i / Math.max(1, frames.length - 1) + '%';
      const minutes = Math.round((frames[i].t - frames[current].t) / 60);
      tick.textContent = i === current ? 'Latest' :
        Math.abs(minutes) > 60 && minutes % 60 ? displayTime(frames[i].t) :
        (minutes > 0 ? '+' : '−') + (minutes % 60 ? Math.abs(minutes) + ' min' : Math.abs(minutes / 60) + ' h');
      tick.title = displayTime(frames[i].t, true) + zone();
      if (i === current) tick.className = 'jma-latest';
      tick.onclick = () => { pause(); select(i); };
      return tick;
    }));
    if (!pending && frames[pick].prefix === lastFrame?.prefix && frames[pick].t === lastFrame?.t &&
        lastOverlay && $('jmaRetry').hidden && !timelineWarning) {
      index = pick;
      lastFrame = frames[pick];
      $('jmaScrub').value = pick;
      scheduleWarm();
      return;
    }
    select(pick);
  }
  function select(i, wait = 0) {
    if (!frames[i]) return;
    if (index >= 0 && i !== index) direction = Math.sign(i - index);
    index = i;
    live = i === latest();
    $('jmaScrub').value = i;
    draw(wait);
  }
  function updateClock(f) {
    const mode = source?.local ? (f.run < f.t ? 'Projected' : key==='imerg' ? Math.floor((Date.now()/1000-f.t)/3600)+' h delay' : source.phase) : source ? (key === 'radar' ? 'Radar' : 'Satellite · IR') : f.t > f.run ? 'Forecast' : product.path === 'nowc' ? 'Radar' : 'Analysis';
    const title = source?.daily ? localNet.day(f.t) : displayTime(f.t, true) + zone();
    $('jmaScrub').value = index;
    $('jmaScrub').setAttribute('aria-valuetext', mode + ' · ' + title);
    $('jmaStamp').textContent = title;
    $('jmaStamp').title = mode + (source?.daily ? ' · '+localNet.day(f.run) :
      (source?.local ? ' · Reference ' : source ? ' · Observed ' : ' · Issued ') + displayTime(f.run, true) + zone());
    $('jmaLive').setAttribute('aria-pressed', String(live));
    $('jmaPhase').textContent = mode;
    // Open-Meteo points and stacked model fields retain their true hourly timestamps.
    const previousHour = imageHour;
    imageHour = source?.daily ? null : Math.floor(f.t / 3600) * 3600;
    $('jmaPoint').textContent = 'Model values · ' + displayTime(stampTime(), true) + zone();
    if (imageHour !== previousHour) show();
    else if (inspection) renderInspection();
  }
  // Cache a bounded number of decoded, timestamped tiles. Share inflight
  // downloads across pans and animation steps. Errors are always retryable.
  function tileURL(f, p, x, y, mask = false) {
    if (source?.local) return localMaps.address(source,f,p,x,y);
    return source ? liveData.address(source, f, p, x, y, mask)
      : f.prefix + [p.z, p.x + x, p.y + y].join('/') + '.png';
  }
  async function tile(url, size, f, job = pending) {
    const channel = source;
    const provider = channel?.provider || 'JMA';
    const opts = {
      provider, label: (channel?.name || product.name) + ' · tile',
      offlineOnly:f.offlineOnly, frame:{layer:frameKey(),t:f.t,run:f.run,prefix:f.prefix},
      kind: 'tile', units: (size / 256) ** 2, ttl: channel?.daily ? 21600 : 3600,
      reserve: channel?.id === 'radar' ? () => liveData.reserve(Date.now(), job.background) : null,
      signal: job.signal, compact: job.compact,
    };
    async function decode(blob, acquired) {
      if (!blob.type.startsWith('image/')) throw Error('Missing image');
      // GIBS may substitute a nearby time when a scan is missing.
      if (channel?.base && Date.parse(acquired) / 1000 !== f.t) throw Error('Different acquisition time');
      const image = new Image(), objectURL = URL.createObjectURL(blob);
      try {
        image.src = objectURL;
        await image.decode();
        if (image.naturalWidth !== size || image.naturalHeight !== size) throw Error('Invalid image size');
        return image;
      } finally { URL.revokeObjectURL(objectURL); }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await liveCache.read(url, {...opts, reload: !!attempt}, decode);
      } catch (error) {
        if (apiMonitor.paused(provider) || error.message === 'Radar request limit') {
          if (channel?.id === 'radar' && apiMonitor.paused(provider)) liveData.backoff(Date.now());
          if (channel?.id === 'radar') job.rateLimited = true;
          break;
        }
        if (attempt || job.background || key !== 'satellite' || playing || job !== pending || !navigator.onLine) break;
        await new Promise(resolve => setTimeout(resolve, 650));
        if (job !== pending || movingMap || playing || document.hidden) break;
      }
    }
    return null;
  }
  function advance(restart) {
    if (!playing) return;
    if (frames[index + 1]) draw(0, index + 1, 950);
    else if (restart) draw(0, 0);
    else pause();
  }
  function cancelDraw() {
    if (!pending) return;
    clearTimeout(pending.delay);
    if (pending.projecting || pending.raster) localMaps.reset();
    pending = null;
  }
  function clearImage() {
    stopWarming();
    scans.clear();
    cancelDraw();
    retryFrame = null;
    canvas.hidden = true;
    if (glReady && gl.getLayer(glName)) gl.removeLayer(glName);
    if (glReady && gl.getSource(glName)) gl.removeSource(glName);
    lastOverlay = lastPlan = lastMask = lastFrame = null;
    $('readJma').hidden = true;
  }
  function moving() {
    livePanel.moving();
    if (!key) return;
    pause();
    clearImage();
  }
  function alpha() {
    canvas.style.opacity = opacity[key];
    if (glReady && gl.getLayer(glName)) gl.setPaintProperty(glName, 'raster-opacity', opacity[key]);
  }
  function reading(ll) {
    const m = lastOverlay, p = lastPlan;
    if (!key || !m || !p || pastMap || movingMap) return '';
    const [u, v] = world(ll);
    const x = Math.floor(((u * p.units - p.left) % p.units + p.units) % p.units);
    const y = Math.floor(v * p.units - p.top);
    if (x >= m.width || y < 0 || y >= m.height) return '';
    if (key === 'satellite') return '';
    if (lastMask) {
      const mask = lastMask.getContext('2d').getImageData(x, y, 1, 1).data;
      if (mask[3] > 0) return 'Outside radar coverage';
      const echo = m.getContext('2d').getImageData(x, y, 1, 1).data;
      return echo[3] > 0 ? 'Radar echo · ' + displayTime(lastFrame.t) + zone() : '';
    }
    const pixel = m.getContext('2d').getImageData(x, y, 1, 1).data;
    if (source?.local) {
      const reading=m.read?.(x,y);
      if (reading) return source.name + ' · ' + reading;
      if (!pixel[3]) return 'No visible signal · coverage may be limited';
      const hex='#'+[...pixel.slice(0,3)].map(v=>v.toString(16).padStart(2,'0')).join('');
      return localMaps.pixelLabel(source,hex) || source.name+' · '+(source.daily?localNet.day(lastFrame.t):displayTime(lastFrame.t,true)+zone());
    }
    const range = jmaData.band(product, pixel);
    return range ? product.name + ' · ' + range : '';
  }
  function present() {
    const m = lastOverlay, p = lastPlan;
    if (!m || !p || !key || movingMap || relief?.adjusting) return;
    if (glReady) {
      // Upload through a separate canvas so later frames cannot overwrite a
      // cached projection or its point samples.
      const current = gl.getSource(glName);
      if (canvas.width !== m.width) canvas.width = m.width;
      if (canvas.height !== m.height) canvas.height = m.height;
      const ctx = canvas.getContext('2d');
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(m, 0, 0);
      if (current) {
        // MapLibre 5 uploads the canvas on pause. Its separate cache of
        // terrain textures also needs a style data event to redraw the drape.
        current.play();
        current.pause();
        gl.style.fire('data', { dataType: 'style' });
        return;
      }
      const corner = (x, y) => [
        (p.left + x) / p.units * 360 - 180,
        coords(0, (p.top + y) / p.units)[0],
      ];
      gl.addSource(glName, {
        type: 'canvas', canvas, animate: false,
        coordinates: [corner(0,0), corner(m.width,0), corner(m.width,m.height), corner(0,m.height)],
      });
      gl.addLayer({ id: glName, source: glName, type: 'raster', paint: {
        'raster-opacity': opacity[key], 'raster-fade-duration': 0, 'raster-resampling': key === 'satellite' ? 'linear' : 'nearest',
      } }, gl.getLayer('ski-areas') ? 'ski-areas' : undefined);
      return;
    }
    const ctx = canvas.getContext('2d');
    if (relief) {
      const s = relief.scene;
      if (!s?.picks) return;
      if (canvas.width !== s.width) canvas.width = s.width;
      if (canvas.height !== s.height) canvas.height = s.height;
      const scale = p.units / s.units;
      const src = new Uint32Array(m.getContext('2d').getImageData(0, 0, m.width, m.height).data.buffer);
      const frame = ctx.createImageData(s.width, s.height), dest = new Uint32Array(frame.data.buffer);
      for (let i = 0; i < s.picks.length; i++) {
        const a = s.picks[i];
        if (a < 0) continue;
        const x = Math.floor((s.left + a % s.size + 0.5) * scale - p.left);
        const y = Math.floor((s.top + Math.floor(a / s.size) + 0.5) * scale - p.top);
        if (x >= 0 && x < m.width && y >= 0 && y < m.height) dest[i] = src[y * m.width + x];
      }
      ctx.putImageData(frame, 0, 0);
    } else {
      const origin = map.containerPointToLayerPoint([0, 0]).add(map.getPixelOrigin());
      const size = map.getSize(), scale = (256 * 2 ** map.getZoom()) / p.units;
      if (canvas.width !== size.x) canvas.width = size.x;
      if (canvas.height !== size.y) canvas.height = size.y;
      // Transparent pixels in the replacement must also erase previous echoes.
      ctx.save();
      ctx.rotate(-mapCompass.flat*Math.PI/180);
      ctx.globalCompositeOperation = 'copy';
      ctx.imageSmoothingEnabled = key === 'satellite';
      ctx.drawImage(m, p.left * scale - origin.x, p.top * scale - origin.y, m.width * scale, m.height * scale);
      ctx.restore();
    }
    canvas.hidden = false;
    alpha();
  }
  function reliefBounds(s) {
    return [s.left / s.units, s.top / s.units, (s.left + s.size) / s.units, (s.top + s.size) / s.units];
  }
  // Tiles are already decoded in liveCache. Regional scans also need a worker
  // projection, so keep a small window of those for this exact camera only.
  function scanLimit(m) {
    const bytes = (light3D ? 26 : 40) * 1024 * 1024;
    return Math.min(3, Math.floor(bytes / (8 * m.width * m.height)));
  }
  function keepScan(f, result) {
    const expires = liveCache.deadline('radar', source.provider, f.prefix);
    if (!expires) return false;
    scans.delete(f.prefix);
    scans.set(f.prefix, { result, expires, at: Date.now() });
    const limit = scanLimit(result.m);
    while (scans.size > limit) scans.delete(scans.keys().next().value);
    return true;
  }
  function ready(f, p) {
    if (!p) return false;
    if (source?.raw) {
      const hit = scans.get(f.prefix), now = Date.now();
      return hit && hit.at <= now && now < hit.expires;
    }
    const cached = url => liveCache.deadline('tile', source?.provider || 'JMA', url);
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      if (!cached(tileURL(f, p, x, y))) return false;
      if (key === 'radar' && !cached(tileURL(f, p, x, y, true))) return false;
    }
    return true;
  }
  function stopWarming(f) {
    clearTimeout(warmTimer);
    const job = warming;
    warming = null;
    if (!job) return;
    // A seek to the scan being prepared takes over the running worker.
    // Tile requests for the same frame are shared by liveCache.read.
    if (job.frame === f) return job;
    job.controller?.abort();
    if (job.raster) localMaps.reset();
  }
  function canWarm() {
    return !playing && !pending && !movingMap && !document.hidden && navigator.onLine &&
      !navigator.connection?.saveData && !['slow-2g', '2g'].includes(navigator.connection?.effectiveType) &&
      source?.provider !== 'ECCC' && !apiMonitor.paused(source?.provider || 'JMA');
  }
  // Return unique request URLs even when the map shows repeated world copies.
  function frameURLs(f, p, mask = false) {
    if (source?.raw) return [f.prefix];
    const urls = new Set();
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++)
      urls.add(tileURL(f, p, x, y, mask));
    return [...urls];
  }
  async function warmFrame(job, urls) {
    const f = job.frame;
    if (source?.raw && !job.compact) {
      const bounds = relief?.scene ? reliefBounds(relief.scene) : box();
      job.raster = localMaps.raster(source, f, bounds, zoom());
      const result = await job.raster;
      return job === warming && keepScan(f, result);
    }
    job.controller = new AbortController();
    job.signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(24000)]);
    if (source?.raw) {
      await localMaps.fetchScan(source, f, job.signal, true);
      return true;
    }
    let cursor = 0, failed = false;
    const load = async () => {
      while (!failed && cursor < urls.length && warming === job && canWarm()) {
        if (!await tile(urls[cursor++], lastPlan.size, f, job)) failed = true;
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, urls.length) }, load));
    return !failed && cursor === urls.length;
  }
  function scheduleWarm() {
    stopWarming();
    const p = lastPlan;
    if (!lastFrame || frames.length < 2 || !ready(lastFrame, p) || !canWarm()) return;
    const provider = source?.provider || 'JMA', kind = source?.raw ? 'radar' : 'tile';
    const size = url => liveCache.recentSize(kind, provider, url);
    const sum = urls => urls.reduce((bytes, url) => bytes + size(url), 0);
    const current = frameURLs(lastFrame, p);
    const mask = key === 'radar' ? frameURLs(lastFrame, p, true) : [];
    // Fit decoded neighbours alongside the selected image and its shared mask.
    // The remaining times use compressed data, within the live storage budget.
    const tiles = current.length;
    const slots = source?.raw ? scanLimit(lastOverlay) - 1 :
      Math.floor(liveCache.tileUnits / (tiles * (p.size / 256) ** 2)) - (key === 'radar' ? 2 : 1);
    const limit = Math.floor((liveCache.maxEntries - mask.length) / tiles) - 1;
    const queue = [];
    for (let d = 1; d < frames.length && queue.length < limit; d++) {
      for (const step of [direction, -direction]) {
        const f = frames[index + d * step];
        if (f && queue.length < limit) queue.push(f);
      }
    }
    let estimate = sum(current), bytes = estimate + sum(mask), packed = 0, distance = 0;
    async function next() {
      while (distance < queue.length && canWarm()) {
        const compact = distance >= slots, f = queue[distance++];
        const urls = frameURLs(f, p), missing = urls.filter(url => !size(url));
        const cost = missing.length ? estimate : sum(urls);
        if (bytes + cost > liveCache.maxBytes) return;
        if (compact && !liveCache.canPack(packed + cost, (distance - slots) * tiles)) return;
        if (!missing.length && (!source?.raw || compact || ready(f, p))) {
          bytes += cost;
          if (compact) packed += cost;
          estimate = Math.max(estimate, cost);
          continue;
        }
        const job = { background: true, frame: f, compact };
        warming = job;
        try {
          const ok = await warmFrame(job, missing);
          if (job !== warming) return;
          if (job.rateLimited && canWarm()) {
            // Only our local RainViewer allowance ran out. Recheck the
            // visible view when capacity returns, keeping manual seeks free.
            warmTimer = setTimeout(scheduleWarm, liveData.waitForSlot(Date.now(), true) + 100);
            return;
          }
          if (!ok || !urls.every(size)) return;
          const loaded = sum(urls);
          bytes += loaded;
          if (compact) packed += loaded;
          estimate = Math.max(estimate, loaded);
        } catch {
          return; // A speculative failure must not change the displayed observation.
        } finally {
          if (warming === job) warming = null;
        }
        // Get immediate neighbours first, then yield between distant frames.
        warmTimer = setTimeout(next, distance <= 2 ? 0 : Math.max(150, tiles * 20));
        return;
      }
    }
    warmTimer = setTimeout(next, 80);
  }
  async function prepare(job, f, bounds) {
    if (source?.raw) {
      if (ready(f, lastPlan)) {
        apiMonitor.reused(source.provider, 'memory');
        const hit = scans.get(f.prefix);
        scans.delete(f.prefix);
        scans.set(f.prefix, hit);
        return hit.result;
      }
      // The worker decodes and projects regional scans before the clock advances.
      job.projecting = true;
      try {
        const result = await (job.raster || localMaps.raster(source, f, bounds, zoom()));
        if (pending === job) keepScan(f, result);
        return result;
      } finally {
        job.projecting = false;
      }
    }
    const p = source ? liveData.plan(source, bounds, zoom()) : tilePlan(bounds, zoom());
    if (!p) return { error: 'Outside image coverage' };
    p.size ??= 256;
    const mosaic = document.createElement('canvas');
    mosaic.width = p.w * p.size;
    mosaic.height = p.h * p.size;
    const mask = key === 'radar' ? document.createElement('canvas') : null;
    if (mask) {
      mask.width = mosaic.width;
      mask.height = mosaic.height;
    }
    const coverage = mask?.getContext('2d', { willReadFrequently: true });
    const ctx = mosaic.getContext('2d', { willReadFrequently: true });
    let failed = 0, cursor = 0;
    const next = async () => {
      while (cursor < p.w * p.h && pending === job && !job.rateLimited) {
        const n = cursor++, x = n % p.w, y = Math.floor(n / p.w);
        const [img, gaps] = await Promise.all([
          tile(tileURL(f, p, x, y), p.size, f),
          mask && tile(tileURL(f, p, x, y, true), p.size, f),
        ]);
        if (pending !== job) return;
        if (img) ctx.drawImage(img, p.size * x, p.size * y);
        else failed++;
        if (gaps) coverage.drawImage(gaps, p.size * x, p.size * y);
        else if (mask) mask.incomplete = true;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, p.w * p.h) }, next));
    if (pending !== job) return;
    if (job.rateLimited) return { error: 'Radar limit · retry in 1 min' };
    if (failed === p.w * p.h) return { error: 'Image tiles unavailable', missing: true };
    if (mask) {
      // Keep every gap pixel nontransparent so inspection can identify it.
      const strip = document.createElement('canvas');
      strip.width = strip.height = 16;
      const stripe = strip.getContext('2d');
      stripe.fillStyle = '#172d3a33';
      stripe.fillRect(0, 0, 16, 16);
      stripe.strokeStyle = '#1d354780';
      stripe.lineWidth = 2;
      stripe.moveTo(0, 16);
      stripe.lineTo(16, 0);
      stripe.stroke();
      coverage.globalCompositeOperation = 'source-in';
      coverage.fillStyle = coverage.createPattern(strip, 'repeat');
      coverage.fillRect(0, 0, mask.width, mask.height);
      ctx.drawImage(mask, 0, 0);
    }
    const warning = failed ? 'Some tiles unavailable' : mask?.incomplete ? 'Coverage mask incomplete' : '';
    return { m: mosaic, plan: p, mask, warning };
  }
  // One pending frame per view. Its download, decoding and composition run
  // during the current frame's display time, including the coverage mask.
  function draw(wait = 0, target = null, hold = 0) {
    cancelDraw();
    const i = target ?? index, f = frames[i];
    const warm = stopWarming(f);
    if (!key || !f || movingMap || pastMap || document.hidden || (relief && !relief.scene)) return;
    // A likely disk hit can skip the drag delay too. prepare() still verifies
    // every payload and never presents an unvalidated or stale image.
    const fast = ready(f, lastPlan) || (wait && lastPlan && !source?.raw &&
      frameURLs(f, lastPlan).every(url => liveCache.recentSize('tile', source?.provider || 'JMA', url)));
    const job = { play: target != null, raster: warm?.raster };
    pending = job;
    const bounds = relief?.scene ? reliefBounds(relief.scene) : box();
    const due = performance.now() + hold;
    retryFrame = null;
    if (!job.play && !fast) notice(source?.raw ? 'Reading radar…' : 'Loading tiles…');
    job.delay = setTimeout(async () => {
      let result;
      try {
        result = await prepare(job, f, bounds);
      } catch {
        result = { error: source?.raw ? 'Radar unavailable' : 'Image unavailable', missing: source?.raw };
      }
      if (pending !== job) return;
      if (result.error) {
        pending = null;
        // A newly listed analysis can precede its data. Only live mode
        // may fall back, and the earlier image keeps its own timestamp.
        const earlier = source?.raw ? i >= frames.length - 2 : !source && i === latest();
        if (result.missing && !job.play && live && earlier && i > 0) {
          timelineWarning = 'Latest unavailable · earlier frame';
          select(i - 1);
          live = true;
          return;
        }
        pause();
        retryFrame = f;
        const shown = frames.findIndex(row => row.t === lastFrame?.t && row.prefix === lastFrame?.prefix);
        if (shown >= 0) {
          index = shown;
          $('jmaScrub').value = shown;
        }
        if (!lastFrame) $('jmaStamp').textContent = 'No image';
        notice(result.error, true);
        return;
      }
      const commit = () => {
        if (pending !== job) return;
        pending = null;
        index = i;
        if (job.play) live = false;
        lastFrame = f;
        lastOverlay = result.m;
        lastPlan = result.plan;
        lastMask = result.mask;
        present();
        updateClock(f);
        notice(result.warning, !!result.warning);
        advance(!job.play);
        if (!playing && !result.warning && !timelineWarning) scheduleWarm();
      };
      const remaining = due - performance.now();
      if (remaining > 0) job.delay = setTimeout(commit, remaining);
      else commit();
    }, fast || warm ? 0 : wait);
  }
  let allowedKey = '';
  function viewport() {
    region();
    livePanel.viewport();
    const signature=Object.keys(localMaps.products).filter(k=>localMaps.allowed(k)).join();
    if (allowedKey!==signature) {
      allowedKey=signature;
      if (localMaps.products[selected()] && !localMaps.allowed(selected()) && !pastMap) {
        const old=selected();
        const replacement=old==='opera' || old==='fiRadar' || old==='usRate' || old==='caRain' ?
          ['fiRadar','opera','caRain','usRate','radar'].find(k=>localMaps.allowed(k)) : undefined;
        if (replacement) { enableLayer(replacement,false); return; }
        restore();
        group='live';
        layersChanged();
        return;
      }
      if (group==='live' && !pastMap) renderLayers();
    }
    if (key === 'satellite' && source !== feed(key)) {
      sync(true);
      renderLegend();
    } else if (key) {
      clearImage();
      if (!navigator.onLine) { pause(); refresh(); }
      else draw(70);
    }
  }
  function reproject() {
    if (relief && lastOverlay && !movingMap) present();
  }
  return { setup, sync, before, exit, underlay, pause, viewport, moving, reproject, reading, legend, alpha, products };
})();
