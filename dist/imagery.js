'use strict';
// Independent image sources share one projection, frame clock and tile cache.
const imageryMap = (() => {
  const { periods, covers, indices, times, tilePlan, colours } = jmaData;
  const products = { ...jmaData.products, ...liveData.products };
  const params = new URLSearchParams(location.search);
  const local = Object.keys(jmaData.products).find((id) => id.slice(3).toLowerCase() === params.get('jma'));
  const shortcut = local || Object.keys(liveData.products).find((id) => id === params.get('live'));
  let source = null, lastMask, rateLimited;
  const zoom = () => glReady ? gl.getZoom() + 1 : map.getZoom();
  function feed(id) {
    const p = glReady ? gl.getCenter() : map.getCenter();
    return localMaps.products[id] || liveData.source(id, p.lat, p.lng, zoom());
  }
  const cache = new Map(), catalogs = new Map();
  const canvas = $('jmaCanvas'), glName = 'jma-weather';
  let key, product, frames = [], index = -1, live = true, snowHours = 3;
  let previous = 'wind', available = false, session = 0, paintId = 0, lastCheck = 0;
  let timer, delay, loading = false, timelineWarning = '', lastOverlay, lastPlan;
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
      if (frames.length) select(latest(), false);
      if (Date.now() - lastCheck > 60000) refresh();
    };
    $('jmaRetry').onclick = () => {
      catalogs.clear();
      refresh();
    };
    $('jmaScrub').oninput = (e) => {
      pause();
      select(+e.target.value, false, 105);
    };
    $('jmaPlay').onclick = () => {
      if (timer) return pause();
      if (!frames.length) return;
      $('jmaPlay').innerHTML = icon('pause');
      $('jmaPlay').setAttribute('aria-label', source ? 'Pause observation animation' : 'Pause JMA animation');
      if (index >= frames.length - 1) select(0, true);
      timer = setInterval(() => {
        if (loading || movingMap || (frames[index + 1] && warming)) return;
        if (index >= frames.length - 1) return pause();
        select(index + 1, true);
      }, 950);
      if (!loading) warmNext();
    };
    setInterval(() => {
      if (key && !document.hidden && !timer && !pastMap && !movingMap &&
          Date.now() - lastCheck >= (source || product.path === 'snow' ? 300000 : 60000)) refresh();
    }, 30000);
    window.addEventListener('online', () => { if (key) refresh(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pause();
      else if (key && Date.now() - lastCheck > 60000) refresh();
      else if (key && !lastOverlay && !loading) draw();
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
  function restore() {
    const old = selected();
    if (!old) return;
    active.delete(old);
    if (!active.size) active.add(layerSupport.reason(previous) ? 'temp' : previous);
    if (layer === old) layer = [...active].at(-1);
    if (group === 'japan' || group === 'live') group = Object.keys(groups).find((g) => groups[g].includes(layer)) || 'sky';
  }
  function exit() {
    if (!selected()) return;
    restore();
    layersChanged();
  }
  function before(id) {
    const old = selected();
    if (products[id]) {
      if (!old && !products[layer]) previous = layer;
      if (!$('week').hidden) toggleWeek(false);
      if (old) active.delete(old);
    }
  }
  function pause() {
    clearInterval(timer);
    timer = null;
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
    $('jmaRetry').hidden = !(retry || timelineWarning);
  }
  function latest() {
    return frames.findLastIndex((f) => f.t === f.run);
  }
  function list(url) {
    const hit = catalogs.get(url);
    if (hit && Date.now() - hit.at < 55000) return hit.task;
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
  async function refresh(targetTime) {
    const token = ++session;
    lastCheck = Date.now();
    const results = await Promise.allSettled(source?.local ? [localMaps.frames(source)] : (source ? [source.url] : indices(product)).map(list));
    if (token !== session || !key || timer) return;
    const data = results.flatMap((r) => r.value || []);
    const next = source ? data : times(product, data);
    if (!next.some(f=>f.run===f.t) || Date.now() / 1000 - next.findLast((f) => f.run === f.t).t >
        (source ? source.maxAge : product.path === 'snow' ? 8100 : product.path === 'nowc' ? 1800 : 3600)) {
      if (!frames.length) $('jmaStamp').textContent = 'No recent frames';
      $('jmaLive').setAttribute('aria-pressed', 'false');
      timelineWarning = frames.length ? 'Update unavailable · check time' : (source?.provider || 'JMA') + ' unavailable';
      notice();
      return;
    }
    const selectedTime = frames[index]?.t || targetTime;
    const oldPrefix = frames[index]?.prefix;
    frames = next;
    const current = latest();
    timelineWarning = results.some((r) => r.status === 'rejected') ? 'Limited JMA coverage' : '';
    let pick = current;
    if (!live && selectedTime) {
      for (let i = 0; i < frames.length; ++i)
        if (Math.abs(frames[i].t - selectedTime) < Math.abs(frames[pick].t - selectedTime)) pick = i;
    }
    $('jmaPlay').disabled = $('jmaScrub').disabled = frames.length < 2;
    $('jmaLive').disabled = false;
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
      tick.onclick = () => { pause(); select(i, false); };
      return tick;
    }));
    if (frames[pick].prefix === oldPrefix && lastOverlay && $('jmaRetry').hidden && !timelineWarning) {
      index = pick;
      $('jmaScrub').value = pick;
      return;
    }
    select(pick, false);
  }
  function select(i, playing, wait = 0) {
    const f = frames[i];
    if (!f) return;
    index = i;
    live = i === latest() && !playing;
    const mode = source?.local ? (f.run < f.t ? 'Projected' : key==='imerg' ? Math.floor((Date.now()/1000-f.t)/3600)+' h delay' : source.phase) : source ? (key === 'radar' ? 'Radar' : 'Satellite · IR') : f.t > f.run ? 'Forecast' : product.path === 'nowc' ? 'Radar' : 'Analysis';
    const title = source?.daily ? localNet.day(f.t) : displayTime(f.t, true) + zone();
    $('jmaScrub').value = i;
    $('jmaScrub').setAttribute('aria-valuetext', mode + ' · ' + title);
    $('jmaStamp').textContent = title;
    $('jmaStamp').title = mode + (source?.daily ? ' · '+localNet.day(f.run) :
      (source?.local ? ' · Reference ' : source ? ' · Observed ' : ' · Issued ') + displayTime(f.run, true) + zone());
    $('jmaLive').setAttribute('aria-pressed', String(live));
    $('jmaPhase').textContent = mode;
    // Open-Meteo points and stacked model fields retain their true hourly timestamps.
    imageHour = source?.daily ? null : Math.floor(f.t / 3600) * 3600;
    $('jmaPoint').textContent = 'Model values · ' + displayTime(stampTime(), true) + zone();
    draw(wait);
    show();
  }
  // Cache a bounded number of decoded, timestamped tiles. Share inflight
  // downloads across pans and animation steps. Errors are always retryable.
  function tileURL(f, p, x, y, mask = false) {
    if (source?.local) return localMaps.address(source,f,p,x,y);
    return source ? liveData.address(source, f, p, x, y, mask)
      : f.prefix + [p.z, p.x + x, p.y + y].join('/') + '.png';
  }
  function tile(url, size, f) {
    if (cache.has(url)) {
      const prior = cache.get(url);
      cache.delete(url);
      cache.set(url, prior);
      return prior;
    }
    const channel = source;
    if (channel?.id === 'radar' && !liveData.reserve(Date.now())) {
      rateLimited = true;
      return Promise.resolve(null);
    }
    const token = paintId;
    const task = (async () => {
      // Retry one failed satellite tile for a stationary view. Keep the
      // request tied to the same scan, even if a newer one has arrived.
      for (let attempt = 0; attempt < 2; attempt++) {
        let objectURL;
        try {
          const res = await fetch(url, {
            signal: AbortSignal.timeout(17000), credentials: 'omit',
            cache: attempt ? 'reload' : 'default',
          });
          if (res.status === 429) {
            if (channel?.id === 'radar') {
              liveData.backoff(Date.now());
              if (channel === source) rateLimited = true;
            }
            break;
          }
          if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) throw Error('Missing image');
          // GIBS may substitute a nearby time when a scan is missing.
          if (channel?.base && Date.parse(res.headers.get('layer-time-actual')) / 1000 !== f.t)
            throw Error('Different acquisition time');
          const image = new Image();
          objectURL = URL.createObjectURL(await res.blob());
          image.src = objectURL;
          await image.decode();
          if (image.naturalWidth !== size || image.naturalHeight !== size) throw Error('Invalid image size');
          return image;
        } catch {
          if (attempt || key !== 'satellite' || timer || token !== paintId || !navigator.onLine) break;
          await new Promise((resolve) => setTimeout(resolve, 650));
          if (token !== paintId || movingMap || timer || document.hidden) break;
        } finally {
          if (objectURL) URL.revokeObjectURL(objectURL);
        }
      }
      if (cache.get(url) === task) cache.delete(url);
      return null;
    })();
    cache.set(url, task);
    const cost = () => Array.from(cache.values()).reduce((sum, item) => sum + item.units, 0);
    task.units = (size / 256) ** 2;
    while (cost() > (light3D ? 72 : 184)) cache.delete(cache.keys().next().value);
    return task;
  }
  // Only prefetch the next animation frame. Keep the current image and
  // timestamp together while the next small viewport is on the wire.
  let warming = false;
  function warmNext() {
    const p = lastPlan, f = frames[index + 1], token = paintId;
    if (source?.raw || !timer || !p || !f || warming || p.w * p.h > 16) return;
    warming = true;
    let cursor = 0;
    const run = async () => {
      while (timer && token === paintId && cursor < p.w * p.h) {
        const n = cursor++;
        await tile(tileURL(f, p, n % p.w, Math.floor(n / p.w)), p.size, f);
      }
    };
    Promise.all(Array.from({ length: 4 }, run)).finally(() => {
      if (token === paintId) warming = false;
    });
  }
  function clearImage() {
    ++paintId;
    warming = false;
    clearTimeout(delay);
    loading = false;
    canvas.hidden = true;
    if (glReady && gl.getLayer(glName)) gl.removeLayer(glName);
    if (glReady && gl.getSource(glName)) gl.removeSource(glName);
    lastOverlay = lastPlan = lastMask = null;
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
      return echo[3] > 0 ? 'Radar echo · ' + displayTime(frames[index].t) + zone() : '';
    }
    const pixel = m.getContext('2d').getImageData(x, y, 1, 1).data;
    if (source?.local) {
      const reading=m.read?.(x,y);
      if (reading) return source.name + ' · ' + reading;
      if (!pixel[3]) return 'No visible signal · coverage may be limited';
      const hex='#'+[...pixel.slice(0,3)].map(v=>v.toString(16).padStart(2,'0')).join('');
      return localMaps.pixelLabel(source,hex) || source.name+' · '+(source.daily?localNet.day(frames[index].t):displayTime(frames[index].t,true)+zone());
    }
    const range = jmaData.band(product, pixel);
    return range ? product.name + ' · ' + range : '';
  }
  function present() {
    const m = lastOverlay, p = lastPlan;
    if (!m || !p || !key || movingMap || relief?.adjusting) return;
    if (glReady) {
      const corner = (x, y) => [
        (p.left + x) / p.units * 360 - 180,
        coords(0, (p.top + y) / p.units)[0],
      ];
      gl.addSource(glName, {
        type: 'canvas', canvas: m, animate: false,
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
      canvas.width = s.width;
      canvas.height = s.height;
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
      canvas.width = size.x;
      canvas.height = size.y;
      ctx.imageSmoothingEnabled = key === 'satellite';
      ctx.drawImage(m, p.left * scale - origin.x, p.top * scale - origin.y, m.width * scale, m.height * scale);
    }
    canvas.hidden = false;
    alpha();
  }
  function reliefBounds(s) {
    return [s.left / s.units, s.top / s.units, (s.left + s.size) / s.units, (s.top + s.size) / s.units];
  }
  function draw(wait = 0) {
    clearImage();
    const f = frames[index];
    if (!key || !f || movingMap || pastMap || document.hidden || (relief && !relief.scene)) return;
    const token = paintId;
    const bounds = relief?.scene ? reliefBounds(relief.scene) : box();
    if (source?.raw) {
      loading = true;
      notice('Reading radar…');
      delay = setTimeout(async () => {
        try {
          const {m,plan} = await localMaps.raster(source,f,bounds,zoom());
          if (token!==paintId) return;
          lastOverlay=m;
          lastPlan=plan;
          present();
          if (inspection) renderInspection();
          notice();
        } catch {
          if (token!==paintId) return;
          if (live && frames[index]===f && index>=frames.length-2 && index>0) {
            select(index-1,false);
            timelineWarning='Earlier scan · check time';
            live=true;
            return;
          }
          pause();
          notice('Radar unavailable',true);
        } finally { if (token===paintId) loading=false; }
      },wait);
      return;
    }
    const p = source ? liveData.plan(source, bounds, zoom()) : tilePlan(bounds, zoom());
    if (!p) return notice('Outside image coverage');
    p.size ??= 256;
    rateLimited = false;
    loading = true;
    notice('Loading tiles…');
    delay = setTimeout(async () => {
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
        while (cursor < p.w * p.h && paintId === token) {
          const n = cursor++, x = n % p.w, y = Math.floor(n / p.w);
          const [img, gaps] = await Promise.all([
            tile(tileURL(f, p, x, y), p.size, f),
            mask && tile(tileURL(f, p, x, y, true), p.size, f),
          ]);
          if (token !== paintId) return;
          if (img) ctx.drawImage(img, p.size * x, p.size * y);
          else failed++;
          if (gaps) coverage.drawImage(gaps, p.size * x, p.size * y);
          else if (mask) mask.incomplete = true;
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(6, p.w * p.h) }, next));
        if (token !== paintId) return;
        if (rateLimited) {
          pause();
          notice('Radar limit · retry in 1 min', true);
          return;
        }
        if (failed === p.w * p.h) {
          // A newly listed analysis can precede its tiles. Never substitute
          // an older image under a newer time or during deliberate scrubbing.
          if (!source && live && index === latest() && index > 0) {
            select(index - 1, false);
            timelineWarning = 'Latest unavailable · earlier frame';
            live = true;
            return;
          }
          notice('Image tiles unavailable', true);
          pause();
          return;
        }
        if (mask) {
          lastMask = mask;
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
        lastOverlay = mosaic;
        lastPlan = p;
        present();
        if (inspection) renderInspection();
        notice(failed ? 'Some tiles unavailable' : mask?.incomplete ? 'Coverage mask incomplete' : '',
          !!failed || !!mask?.incomplete);
        warmNext();
      } catch {
        if (token === paintId) {
          notice('Image unavailable', true);
          pause();
        }
      } finally {
        if (token === paintId) loading = false;
      }
    }, wait);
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
    } else if (key) draw(70);
  }
  function reproject() {
    if (relief && lastOverlay && !movingMap) present();
  }
  return { setup, sync, before, exit, pause, viewport, moving, reproject, reading, legend, alpha, products };
})();
