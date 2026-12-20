'use strict';
// A single local data source drives all three renderers. Only camera and
// visibility changes affect this overlay. No weather requests or timers.
const skiMap = (() => {
  const canvas = $('skiCanvas'),
    ctx = canvas.getContext('2d');
  const controls = {
    lift: $('skiLifts'),
    piste: $('skiRuns'),
    freeride: $('skiFreeride'),
    touring: $('skiTouring'),
  };
  const enabled = (b) => b.getAttribute('aria-pressed') === 'true';
  const scale = () => (glReady ? gl.getZoom() + 1 : map.getZoom());
  const source = 'luode-ski';
  let generation = 0,
    display = [],
    savedData,
    ready = false,
    layerTimer;
  function notice(message) {
    $('skiNotice').textContent = message;
    $('skiNotice').hidden = !message;
  }
  function moving() {
    ++generation;
    clearTimeout(layerTimer);
    canvas.hidden = true;
    $('skiCredit').hidden = true;
    display = [];
  }
  function setup(sharedSetting) {
    ready = true;
    for (const btn of Object.values(controls)) {
      const key = 'luode-' + btn.id;
      const row = btn.parentElement;
      const name = btn.textContent.trim();
      const toggle = document.createElement('button');
      toggle.type = 'button';
      row.append(toggle);
      const sync = () => {
        row.classList.toggle('current-layer', enabled(btn));
        syncLayerToggle(toggle, name.toLowerCase(), enabled(btn));
      };
      try {
        const saved = localStorage.getItem(key);
        if (saved === 'on' || saved === 'off') btn.setAttribute('aria-pressed', String(saved === 'on'));
      } catch {}
      const shared = sharedSetting?.(btn.id);
      if (shared !== undefined) btn.setAttribute('aria-pressed',String(shared));
      sync();
      layerHelp.attachHelp(row, name, btn.dataset.help);
      btn.onclick = toggle.onclick = () => {
        btn.setAttribute('aria-pressed', String(!enabled(btn)));
        sync();
        layerHelp.hide();
        routeProfile.checkLayers();
        try {
          localStorage.setItem(key, enabled(btn) ? 'on' : 'off');
        } catch {}
        refresh();
      };
    }
    for (const [grade, text] of [
      ['novice', 'Novice'],
      ['easy', 'Easy'],
      ['intermediate', 'Intermediate'],
      ['advanced', 'Advanced'],
      ['expert', 'Expert'],
    ]) {
      const tr = document.createElement('tr');
      tr.insertCell().textContent = text;
      for (const region of [0, 1, 2]) {
        const c = skiData.describe([0, grade, region, '', '']).colour;
        const name = Object.keys(skiData.palette).find((k) => skiData.palette[k] === c);
        const swatch = document.createElement('i');
        swatch.style.background = c;
        tr.insertCell().append(swatch, name[0].toUpperCase() + name.slice(1));
      }
      $('skiGrades').append(tr);
    }
    for (const id of ['skiKey', 'skiCredit', 'aboutSki'])
      $(id).onclick = () => {
        $('skiGuide').showModal();
        $('skiGuide').scrollTop = 0;
      };
    $('closeSki').onclick = () => $('skiGuide').close();
    $('closeRoute').onclick = () => $('routeDialog').close();
    $('routeDialog').onkeydown = (event) => {
      // Escape dismisses the native dialog while keeping the selected point.
      if (event.key === 'Escape') event.stopPropagation();
    };
    window.addEventListener('online', () => {
      if (!offlineMode) refresh();
    });
    // Toggling the compact legend does not change the map viewport.
    const observer = new ResizeObserver(() => {
      if (display.length) labels();
    });
    observer.observe($('smallLegend'));
    // Refinement may move a min/max marker after the pistes have been drawn.
    // Recheck the label positions once after the last change, not per sample.
    let markerTimer,
      previousMarks = '';
    const marks = $('gridMarks');
    new MutationObserver(() => {
      if (!display.length || scale() < 12) return;
      const signature = Array.from(
        marks.querySelectorAll('.sample-label'),
        (node) => node.style.cssText + node.textContent.length,
      ).join('|');
      if (signature === previousMarks) return;
      previousMarks = signature;
      clearTimeout(markerTimer);
      markerTimer = setTimeout(() => {
        if (display.length && scale() >= 12) labels();
      }, 160);
    }).observe(marks, { childList: true });
  }
  function size(f, z) {
    const [w, s, e, n] = f.bounds;
    return (
      (Math.hypot(e - w, (n - s) / Math.max(0.08, Math.cos(((s + n) * Math.PI) / 360))) * 256 * 2 ** z) / 360
    );
  }
  function visible(f, z) {
    if (z >= 13) return true;
    const pixels = size(f, z);
    return f.type === 1 ? pixels >= 10 && z >= 11.5 : pixels >= (f.type === 2 ? 3 : 4);
  }
  function refresh() {
    if (!ready || movingMap || relief?.adjusting) return;
    moving();
    const token = generation;
    const valid = () => generation === token && !movingMap;
    const z = scale();
    const selected = new Set(Object.keys(controls).filter((key) => enabled(controls[key])));
    if (!selected.size || z < skiData.minZoom || (offlineMode && !offlinePack?.ski)) {
      if (glReady) renderGL([]);
      notice(
        !selected.size
          ? ''
          : z < skiData.minZoom
            ? 'Zoom in for ski layers'
            : offlinePack
              ? 'Update this area online to add ski data.'
              : '',
      );
      renderInspection();
      return;
    }
    const b = box();
    notice('');
    layerTimer = setTimeout(() => {
      if (valid()) notice('Loading ski map…');
    }, 600);
    const area = skiData.extent(b);
    const load = async () => {
      try {
        const features = offlineMode
          ? (savedData ??= offlinePack.ski.map(skiData.decode))
          : await skiData.load(b, valid);
        if (!valid()) return;
        clearTimeout(layerTimer);
        const inView = offlineMode ? features.filter((f) => skiData.intersects(f, area)) : features;
        const mapped = inView.map((f) => skiData.forLayers(f, selected)).filter(Boolean);
        display = mapped
          .filter((f) => visible(f, z))
          .sort((a, b) => a.type - b.type || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
        if (glReady) renderGL(display);
        if (display.length) {
          labels();
          $('skiCredit').hidden = false;
        }
        const routes = selected.has('freeride') || selected.has('touring');
        if (features.partial) notice('Partial ski coverage · Offline');
        else if (offlineMode && offlinePack.skiVersion !== skiData.packVersion && routes)
          notice('Update this saved area online to include routes and descriptions.');
        else if (!mapped.length) notice('No data mapped here for the selected ski layers.');
        else if (!display.length) notice('Zoom in for more detail');
        else {
          const missing = [];
          for (const key of ['freeride', 'touring'])
            if (selected.has(key) && !mapped.some((f) => f.layers.includes(key)))
              missing.push(key === 'freeride' ? 'freeride' : 'ski touring');
          notice(missing.length ? 'No mapped ' + missing.join(' or ') + ' here.' : '');
        }
      } catch (e) {
        if (!valid()) return;
        clearTimeout(layerTimer);
        display = [];
        canvas.hidden = true;
        if (glReady) gl.getSource(source)?.setData({ type: 'FeatureCollection', features: [] });
        notice('Ski map unavailable. Toggle a layer to retry.');
      }
      renderInspection();
    };
    load();
  }
  // WebGL geometry is draped by MapLibre so ridges hide the features behind them.
  function renderGL(features) {
    const collection = { type: 'FeatureCollection', features: [] };
    for (const f of features) {
      const properties = { t: f.type, c: f.colour, route: f.route };
      const geometry =
        f.type === 1
          ? { type: 'Polygon', coordinates: f.parts }
          : { type: 'LineString', coordinates: f.parts[0] };
      collection.features.push({ type: 'Feature', properties, geometry });
      if (f.type === 2) {
        const pts = f.parts[0];
        collection.features.push({
          type: 'Feature',
          properties: { t: 3 },
          geometry: { type: 'MultiPoint', coordinates: [pts[0], pts.at(-1)] },
        });
      }
    }
    const existing = gl.getSource(source);
    if (existing) {
      existing.setData(collection);
      return;
    }
    if (!features.length) return;
    gl.addSource(source, { type: 'geojson', data: collection, tolerance: 0.5, maxzoom: 16 });
    const is = (t) => ['==', ['get', 't'], t],
      value = ['get', 'c'];
    const width = (a, b) => ['interpolate', ['linear'], ['zoom'], 9, a, 13, b, 16, b + 1];
    const add = (id, type, filter, paint) =>
      gl.addLayer({
        id: 'ski-' + id,
        type,
        source,
        filter,
        paint,
        ...(type === 'line' ? { layout: { 'line-join': 'round', 'line-cap': 'round' } } : {}),
      });
    add('areas', 'fill', is(1), { 'fill-color': value, 'fill-opacity': 0.25 });
    add('edges', 'line', is(1), { 'line-color': value, 'line-width': 1, 'line-opacity': 0.64 });
    add('halo', 'line', is(0), {
      'line-width': width(1.7, 5),
      'line-color': '#ffffff',
      'line-opacity': 0.78,
    });
    for (const dashed of [false, true])
      add(dashed ? 'routes' : 'pistes', 'line', ['all', is(0), ['==', ['get', 'route'], dashed]], {
        'line-color': value,
        'line-width': width(0.9, 3.2),
        ...(dashed ? { 'line-dasharray': [2, 2] } : {}),
      });
    add('lift-case', 'line', is(2), {
      'line-color': '#ffffff',
      'line-width': width(1.4, 4),
      'line-opacity': 0.94,
    });
    add('cables', 'line', is(2), {
      'line-color': skiData.palette.lift,
      'line-width': width(0.85, 2.1),
      'line-dasharray': [3, 2],
    });
    add('stations', 'circle', is(3), {
      'circle-color': skiData.palette.lift,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 0, 10, 1, 13, 3.3],
      'circle-stroke-width': 0.9,
      'circle-stroke-color': 'white',
    });
  }
  function setupCanvas(w, h) {
    const dpr = Math.min(light3D ? 1.5 : 2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    canvas.hidden = false;
  }
  // Draw in world space on a texture for software 3D. The renderer's
  // depth buffer provides one visible world coordinate per screen pixel.
  function renderLines(c, project, z, factor = 1) {
    const detail = Math.max(0, Math.min(1, (z - 10) / 4)),
      r = (0.8 + 2.3 * detail) * factor;
    const lines = new Map(),
      liftsPath = new Path2D(),
      terminals = new Path2D();
    c.lineJoin = 'round';
    c.lineCap = 'round';
    const add = (path, part) => {
      const p = project(part[0]);
      path.moveTo(p.x, p.y);
      for (let i = 1; i < part.length; i++) {
        const q = project(part[i]);
        path.lineTo(q.x, q.y);
      }
    };
    const stroke = (path, colour, width, alpha = 1, dash = []) => {
      c.globalAlpha = alpha;
      c.strokeStyle = colour;
      c.lineWidth = width;
      c.setLineDash(dash);
      c.stroke(path);
    };
    for (const f of display) {
      if (f.type === 1) {
        const path = new Path2D();
        for (const ring of f.parts) {
          add(path, ring);
          path.closePath();
        }
        c.globalAlpha = 0.22;
        c.fillStyle = f.colour;
        c.fill(path, 'evenodd');
        stroke(path, f.colour, Math.max(0.85 * factor, r * 0.44), 0.68);
      } else if (f.type === 2) {
        const points = f.parts[0];
        add(liftsPath, points);
        if (z >= 11.6)
          for (const ll of [points[0], points.at(-1)]) {
            const p = project(ll),
              radius = (0.7 + detail * 2.35) * factor;
            terminals.moveTo(p.x + radius, p.y);
            terminals.arc(p.x, p.y, radius, 0, 2 * Math.PI);
          }
      } else {
        if (!lines.has(f.colour)) lines.set(f.colour, new Path2D());
        add(lines.get(f.colour), f.parts[0]);
      }
    }
    for (const path of lines.values()) stroke(path, '#ffffff', r + (0.6 + detail * 1.65) * factor, 0.74);
    for (const [colour, path] of lines)
      stroke(
        path,
        colour,
        r,
        z < 11 ? 0.76 : 0.96,
        colour === skiData.palette.orange || colour === skiData.palette.purple ? [r * 2, r * 1.9] : [],
      );
    const lw = (0.85 + 1.15 * detail) * factor;
    stroke(liftsPath, '#ffffff', lw * 2, 0.94);
    c.lineCap = 'butt';
    stroke(liftsPath, skiData.palette.lift, lw, 1, [3.2 * lw, 1.8 * lw]);
    stroke(terminals, '#ffffff', 1.8 * factor);
    c.fillStyle = skiData.palette.lift;
    c.fill(terminals);
    c.setLineDash([]);
    c.globalAlpha = 1;
  }
  function paintRelief(s) {
    const texture = document.createElement('canvas');
    texture.width = texture.height = s.size;
    const c = texture.getContext('2d', { willReadFrequently: true });
    const project = ([lon, lat]) => {
      const p = map.project(L.latLng(lat, lon), s.z);
      return { x: p.x - s.left, y: p.y - s.top };
    };
    renderLines(c, project, scale() + 0.6, Math.max(0.7, 1.4 / s.zoom));
    const src = new Uint32Array(c.getImageData(0, 0, s.size, s.size).data.buffer);
    const result = c.createImageData(s.width, s.height),
      dest = new Uint32Array(result.data.buffer);
    for (let i = 0; i < dest.length; i++) if (s.picks[i] >= 0) dest[i] = src[s.picks[i]];
    texture.width = s.width;
    texture.height = s.height;
    c.putImageData(result, 0, 0);
    ctx.drawImage(texture, 0, 0, s.w, s.h);
  }

  function labels() {
    if (!display.length || movingMap || relief?.adjusting) return;
    const { x: w, y: h } = map.getSize(),
      z = scale();
    if (!w || !h) return;
    setupCanvas(w, h);
    if (!glReady) {
      if (relief) {
        if (!relief.scene?.picks) return;
        paintRelief(relief.scene);
      } else {
        ctx.save();
        ctx.rotate(-mapCompass.flat*Math.PI/180);
        const origin = map.containerPointToLayerPoint([0, 0]).add(map.getPixelOrigin()),
          units = 256 * 2 ** z;
        const centre = map.getCenter().lng;
        if (offlinePack) {
          const [x0, y0, x1, y1] = offlinePack.area.bounds;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x0 * units - origin.x, y0 * units - origin.y, (x1 - x0) * units, (y1 - y0) * units);
          ctx.clip();
        }
        renderLines(
          ctx,
          ([lng, lat]) => {
            const [x, y] = world({ lat, lng: lng + 360 * Math.round((centre - lng) / 360) });
            return { x: x * units - origin.x, y: y * units - origin.y };
          },
          z,
        );
        if (offlinePack) ctx.restore();
        ctx.restore();
      }
    }
    if (z < 12) return;
    const chosen = [],
      names = new Set(),
      budget = Math.min(48, Math.floor((w * h) / 17500));
    // Keep names clear of controls, the weather key and the timeline.
    const frame = canvas.getBoundingClientRect();
    for (const node of document.querySelectorAll(
      '.map-tools > *, #zoomTools, .field-tools, #camera3d, #gpsBar, #forecastTimeline, #smallLegend, #skiCredit, .sample-label b',
    )) {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      chosen.push([
        r.left - frame.left + r.width / 2,
        r.top - frame.top + r.height / 2,
        r.width / 2 - 9,
        r.height / 2 - 5,
      ]);
    }
    const pinPoint = screenPoint(L.latLng(place[2], place[3]));
    chosen.push([pinPoint.x + 42, pinPoint.y, 74, 20]);
    const prioritized = display
      .filter((f) => f.type !== 1 && f.label)
      .map((f) => ({ f, pixels: size(f, z) }))
      .filter(({ pixels }) => pixels > 43)
      .sort((a, b) => b.pixels - a.pixels);
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const { f, pixels } of prioritized) {
      if (names.size >= budget) break;
      if (names.has(f.label)) continue;
      const text = f.label.length > 30 ? f.label.slice(0, 29) + '…' : f.label;
      const width = ctx.measureText(text).width;
      if (width > pixels * 1.35 && z < 14) continue;
      const line = f.parts[0],
        mid = Math.floor((line.length - 1) / 2);
      const [a, b] = [line[mid], line[mid + 1] || line[mid]];
      const lat = (a[1] + b[1]) / 2,
        lng = (a[0] + b[0]) / 2;
      const ll = L.latLng(lat, lng);
      if (offlinePack && !offlineBounds.contains(ll)) continue;
      const p = screenPoint(ll);
      const x = p.x,
        y = p.y;
      if (!Number.isFinite(x + y) || x < width / 2 + 12 || x + width / 2 > w - 12 || y < 18 || y > h - 22)
        continue;
      if (relief) {
        const visible = relief.lookup(x / w, y / h),
          xy = world({ lat, lng });
        if (!visible || Math.hypot(visible[0] - xy[0], visible[1] - xy[1]) * relief.scene.units > 5) continue;
      }
      if (
        chosen.some(
          ([cx, cy, dx, dy]) => Math.abs(x - cx) < dx + width / 2 + 20 && Math.abs(y - cy) < dy + 19,
        )
      )
        continue;
      names.add(f.label);
      chosen.push([x, y, width / 2 + 4, 15]);
      const lift = f.type === 2;
      ctx.beginPath();
      ctx.roundRect(x - width / 2 - 8, y - 10, width + 16, 20, 6);
      ctx.fillStyle = lift ? '#19272cf0' : '#fffffff2';
      ctx.fill();
      ctx.strokeStyle = lift ? '#ffffffea' : f.colour;
      ctx.lineWidth = 1.35;
      ctx.stroke();
      ctx.fillStyle = lift ? '#ffffff' : '#172829';
      ctx.fillText(text, x, y + 0.2);
    }
  }
  // Index only the current feature list. Retain the original sort order
  // for overlapping areas and avoid duplicating very long routes.
  const indexes = new WeakMap();
  function candidates(features,lon,lat,dx,dy) {
    if (features.length<80) return features;
    const cell = v => Math.floor(v*32);
    const west=cell(lon-dx), east=cell(lon+dx), south=cell(lat-dy), north=cell(lat+dy);
    if ((east-west+1)*(north-south+1)>64) return features;
    if (!indexes.has(features)) {
      const bins = new Map(), large = [];
      features.forEach((f,i)=>{
        const [w,s,e,n] = f.bounds.map(cell);
        if ((e-w+1)*(n-s+1)>64) return large.push(i);
        for (let x=w; x<=e; x++) for (let y=s; y<=n; y++) {
          const key = x*8192+y;
          if (!bins.has(key)) bins.set(key,[]);
          bins.get(key).push(i);
        }
      });
      indexes.set(features,{bins,large});
    }
    const {bins,large} = indexes.get(features);
    const matches = new Set(large);
    for (let x=west; x<=east; x++) for (let y=south; y<=north; y++)
      for (const i of bins.get(x*8192+y) || []) matches.add(i);
    return [...matches].sort((a,b)=>a-b).map(i=>features[i]);
  }
  // Ground-coordinate hit testing works for perspective views as well as
  // flat maps. The ruler and point inspection still use the same coordinates.
  function nearest(latlng, threshold, features = display) {
    if (!features.length) return;
    const lat = latlng.lat,
      wrapped = latlng.wrap().lng;
    const k = (256 * 2 ** scale()) / 360,
      ky = k / Math.max(0.08, Math.cos((lat * Math.PI) / 180));
    let found,
      best = threshold ** 2,
      interior;
    const nearby = features[0]?.gpx ? features : candidates(features,wrapped,lat,threshold/k,threshold/ky);
    for (const f of nearby) {
      const [w, s, e, n] = f.bounds;
      const lon = f.gpx ? wrapped + 360 * Math.round(((w+e)/2 - wrapped)/360) : wrapped;
      if (
        (lon - w) * k < -threshold ||
        (e - lon) * k < -threshold ||
        (lat - s) * ky < -threshold ||
        (n - lat) * ky < -threshold
      )
        continue;
      let inside = false;
      for (const line of f.parts) {
        let ax = (line[0][0] - lon) * k,
          ay = (line[0][1] - lat) * ky;
        for (let i = 1; i < line.length; i++) {
          const bx = (line[i][0] - lon) * k,
            by = (line[i][1] - lat) * ky,
            dx = bx - ax,
            dy = by - ay;
          if (f.type === 1 && ay > 0 !== by > 0 && ax - (ay * dx) / dy > 0) inside = !inside;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
          const d = (ax + dx * t) ** 2 + (ay + dy * t) ** 2;
          if (d < best && (f.type !== 1 || d < 4)) {
            found = f;
            best = d;
          }
          ax = bx;
          ay = by;
        }
      }
      if (inside) interior = f;
    }
    return found || interior;
  }
  function sectionAt(ll) {
    if (offlinePack && !offlineBounds.contains(ll)) return;
    const tolerance = smallScreen.matches ? 9 : 6;
    const hit = nearest(ll,tolerance,gpxRoutes.tracks()) || nearest(ll,tolerance,outdoorMap.sections()) || nearest(ll,tolerance);
    if (hit?.type === 0) return hit;
  }
  function showRoute(f, info) {
    const dialog = $('routeDialog');
    const area = f.type === 1;
    $('routeKind').textContent = f.kind;
    $('routeKind').style.setProperty('--ski', f.colour);
    $('routeTitle').textContent = f.label || (area ? 'Unnamed area' : 'Unnamed route');
    $('routeDescription').textContent = info?.description || (!info && offlineMode
      ? 'Update this saved area online to add route details.'
      : 'No written description in the map data.');
    $('routeDescription').classList.toggle('missing', !info?.description);
    featureInfo.show(dialog,$('routeEnglish'),{description:info?.description,line:f.parts[0]});
    $('routeLine').hidden = area;
    if (!area) {
      // The line may be a single section. Its order does not imply a direction of travel.
      const line = f.parts[0].map(([lng, lat]) => L.latLng(lat, lng));
      const metres = line.reduce((sum, p, i) => i ? sum + p.distanceTo(line[i - 1]) : sum, 0);
      $('routeLength').textContent = mapTools.distance(metres);
    }
    $('routeHeights').hidden = info?.low == null;
    if (info?.low != null) $('routeRange').textContent = info.low + '–' + info.high + ' m';
    $('routeStats').hidden = area && info?.low == null;
    const notes = [];
    if (!area) notes.push('Estimates for this mapped section only. Length is horizontal.');
    else if (info?.low != null) notes.push('Elevations are estimates along the mapped boundary.');
    if (f.layers.includes('touring')) notes.push('Ski touring routes may be ascents only.');
    $('routeExtent').textContent = notes.join(' ');
    $('routeExtent').hidden = !notes.length;
    const links = $('routeLinks');
    links.replaceChildren();
    function link(name, url) {
      const a = document.createElement('a');
      a.textContent = name;
      a.insertAdjacentHTML('beforeend', icon('external-link'));
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      links.append(a);
    }
    if (info && !offlineMode && navigator.onLine) {
      if (info.source) link('OpenSkiMap', info.source);
      for (const url of info.websites) link(new URL(url).hostname, url);
    }
    links.hidden = !links.childElementCount;
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  function read(latlng, pinned) {
    const el = $('readSki');
    const tolerance = pinned ? 11 : 6;
    const f = offlinePack && !offlineBounds.contains(latlng) ? null :
      outdoorMap.pointAt(latlng) || nearest(latlng,tolerance,outdoorMap.sections()) || nearest(latlng,tolerance);
    el.hidden = !f;
    if (!f) return;
    el.style.setProperty('--ski', f.type === 2 ? '#e4efea' : f.colour);
    $('readSkiName').textContent = f.label || f.kind;
    const open = $('routeOpen');
    open.setAttribute('aria-controls',f.outdoor ? 'outdoorDialog' : 'routeDialog');
    const preview=$('readOutdoorNote');
    preview.hidden=true;
    if (f.outdoor) {
      preview.textContent=f.english || f.description || f.note || '';
      preview.hidden=!preview.textContent;
      const point=f.line.length===1;
      const name=f.englishName && f.englishName!==f.label ? f.englishName : '';
      const type=f.label===f.kind ? '' : f.kind;
      $('readSkiKind').textContent=[name,type,!pinned && (point?'Click for details':'Click for profile')].filter(Boolean).join(' · ');
      open.hidden=!pinned;
      $('routeAction').textContent=point?'Place details':'Route details';
      open.onclick=()=>outdoorMap.details(f);
      return;
    }
    const kind = f.label ? f.kind : '';
    $('readSkiKind').textContent = !pinned && (f.route || f.type===0) ? [kind, f.type===0 ? 'Click for profile' : 'Click for details'].filter(Boolean).join(' · ') : kind;
    open.hidden = !pinned || !f.route;
    if (!open.hidden) {
      const info = skiData.routeInfo(f.record);
      $('routeAction').textContent = info?.description ? 'Route description' : 'Route details';
      open.onclick = () => showRoute(f, info);
    }
  }
  const layerEnabled = f => f.layers.some(key => enabled(controls[key]));
  return { setup, refresh, moving, labels, read, sectionAt, layerEnabled, showRoute };
})();
