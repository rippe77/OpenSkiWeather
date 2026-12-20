'use strict';
// A location accumulates the requested forecast columns. History uses a
// separate set of daily summaries, keyed by time zone and date window.
const gridDetail = (() => {
  const keyOf = (ll) => ll.map((v) => v.toFixed(4)).join(',');
  const inside = (p, b) => p.x >= b[0] && p.x <= b[2] && p.y >= b[1] && p.y <= b[3];
  function project(ll, b) {
    let [x, y] = world({ lat: ll[0], lng: ll[1] });
    x += Math.round((b[0] + b[2]) / 2 - x);
    return { x, y, ll: [ll[0], x * 360 - 180] };
  }
  let mode = 'auto',
    dots = false,
    field,
    note = '', progress, retryNow, quotaReason = '',
    generation = 0,
    selected = [];
  let retained = new Map(),
    retainedGroup;
  const groupFor = (state) => (historyMode(state) ? historyGroup(state) : forecastGroup());
  function remember(key, entry) {
    if ((retained.get(key)?.at ?? 0) <= entry.at) retained.set(key, entry);
  }
  // Preserve exact dyadic grid positions across reloads. The API key
  // rounds to 4 decimals, which can move edge samples a few metres.
  // One projected position per rounded key and view centre. This is shared
  // by retention, visibility checks and field preparation across hours.
  const projected = new Map();
  let projectedCenter;
  function location(key, b) {
    const center = (b[0]+b[2])/2;
    if (center!==projectedCenter) {
      projected.clear();
      projectedCenter=center;
    }
    const hit = projected.get(key);
    if (hit) return hit;
    const p = project(key.split(',').map(Number), b);
    const snap = (v) => Math.round(v * 65536) / 65536;
    const x = snap(p.x),
      y = snap(p.y);
    if (keyOf(coords(x, y)) === key) {
      p.x = x;
      p.y = y;
      p.ll = [coords(x, y)[0], x * 360 - 180];
    }
    if (projected.size>=8192) projected.delete(projected.keys().next().value);
    projected.set(key,p);
    return p;
  }
  function inView(key, b) {
    return inside(location(key, b), b);
  }
  function trimRetained(group, now, bounds) {
    const before = retained.size;
    for (const [key, entry] of retained) {
      if (!weatherCache.displayable(group + '/' + key, entry.at, now) || (bounds && !inView(key, bounds)))
        retained.delete(key);
    }
    return retained.size !== before;
  }
  // The oldest timestamp on a mixed grid says nothing about adjacent
  // points. Remove individual nodes and leave holes for the next refresh.
  function expire(now = Date.now()) {
    if (offlineMode || !grid) return false;
    const group = forecastGroup();
    const trimmed = retainedGroup === group && trimRetained(group, now);
    let removed = false, oldest = Infinity;
    for (const [i, row] of grid.nodes.entries()) {
      if (!row) continue;
      const at = grid.times?.[i] ?? gridAt;
      if (weatherCache.displayable(group, at, now, grid.points?.[i])) {
        oldest = Math.min(oldest, at);
        continue;
      }
      grid.nodes[i] = null;
      removed = true;
    }
    if (!removed && !trimmed) return false;
    if (removed) grid.partial = true;
    if (oldest === Infinity && retainedGroup === group) {
      const fields = gridFields(pastMap);
      for (const entry of retained.values())
        if (weatherCache.coversFields(entry.row, fields)) oldest = Math.min(oldest, entry.at);
    }
    if (oldest === Infinity) {
      grid = null;
      gridAt = 0;
      if (!historyMode(pastMap)) gridNote = 'Forecast expired';
    } else grid.at = gridAt = oldest;
    return true;
  }
  function mergeMemory(group, b) {
    if (retainedGroup !== group) {
      retainedGroup = group;
      retained.clear();
    }
    trimRetained(group, Date.now(), b);
    weatherCache.nearby(
      group,
      (key) => inView(key, b),
      remember,
      () => true,
      { memoryOnly: true, includeSaved: true },
    );
  }
  // Interleave low coordinate bits first. Each short batch spreads across
  // the view, even if a quota pause interrupts a pass midway through.
  function order(i, j) {
    let rank = 0;
    for (let bit = 1; bit <= 128; bit *= 2)
      rank = rank * 4 + (i & bit ? 1 : 0) + (j & bit ? 2 : 0);
    return rank;
  }
  // One unit of contrast is enough to prioritise an interval. Read only
  // the active columns, never fetch a new field just for the planner.
  function contrasts(plan, surface, state) {
    if (!surface.nodes || surface.partial) return null;
    const scales = {temp:3, low:state ? 3 : 35, high:state ? 3 : 35, wet:3, wind:5, gust:6, snow:state ? 5 : 1,
      fresh:5, future:5, sinceThaw:5, depth:20, precip:2, drift:4, cycles:1, freshRain:2};
    const ids = (state ? [state.metric] : weatherLayers()).filter(id => scales[id]);
    if (!ids.length) return null;
    const rows = new Map(), stamp = stampTime();
    const [west,north,east,south] = surface.bounds, n = surface.n;
    for (const [i,row] of surface.nodes.entries()) {
      if (!row) continue;
      const ll = surface.points?.[i] || coords(west + i%n*(east-west)/(n-1),
        north + Math.floor(i/n)*(south-north)/(surface.nodes.length/n-1));
      const values = [];
      for (const id of ids) {
        const get = k => readValue(row.hourly, sampleAt(row,stamp), k);
        const v = state ? pastValue(row,id) : get(defs[id][2]);
        values.push(Number.isFinite(v) ? v/scales[id] : null);
        if (id === 'wind') {
          const angle = get('wind_direction_10m');
          const speed = Number.isFinite(v) && Number.isFinite(angle) ? v/scales.wind : null;
          for (const f of [Math.cos, Math.sin]) values.push(speed == null ? null : speed*f(angle*Math.PI/180));
        }
      }
      rows.set(keyOf(ll),values);
    }
    return plan.points.map(ll => rows.get(keyOf(ll)));
  }
  function candidates(plan, b, detail, values) {
    if (detail === 'base') return [];
    const { bounds, step, n, points, layout } = plan;
    const seen = new Set(points.map(keyOf)), out = [];
    const domain = layout && modelAtlas.byId.get(plan.model).domain;
    const rows = points.length / n;
    const contrast = (x,y) => {
      if (!values) return 0;
      const corners = [Math.floor(y),Math.ceil(y)].flatMap(j =>
        [Math.floor(x),Math.ceil(x)].map(i => values[j*n+i])).filter(Boolean);
      let score = 0;
      for (let k = 0; k < (corners[0]?.length || 0); k++) {
        const finite = corners.map(row => row[k]).filter(Number.isFinite);
        if (finite.length > 1) score = Math.max(score, Math.max(...finite)-Math.min(...finite));
      }
      return score;
    };
    for (let scale = 2; scale <= (detail === 'fine' ? 8 : values ? 4 : 2); scale *= 2) {
      // Split native intervals at integer model nodes, including clipped edges.
      if (layout && step < scale) break;
      const axis = (values, k) => {
        const a = values[Math.floor(k / scale)], z = values[Math.ceil(k / scale)];
        return a + Math.floor((z - a) * (k % scale) / scale);
      };
      const pass = [];
      for (let j = 0; j <= (rows - 1) * scale; j++)
        for (let i = 0; i <= (n - 1) * scale; i++) {
          if (!(i % 2 || j % 2)) continue;
          const centre = i % 2 && j % 2;
          let ll;
          if (layout) {
            ll = domain.node(axis(layout.xs, i), axis(layout.ys, j));
            if (!inside(project(ll, b), b)) continue;
          } else {
            if (plan.km / scale * (centre ? Math.SQRT2 : 1) < plan.floorKm) continue;
            const x = bounds[0] + step * i / scale, y = bounds[1] + step * j / scale;
            if (!inside({ x, y }, b)) continue;
            ll = coords(x, y);
          }
          const key = keyOf(ll);
          if (seen.has(key)) continue;
          seen.add(key);
          pass.push({ll, centre, rank: order(i, j), score:contrast(i/scale,j/scale)});
        }
      pass.sort((a, b) => b.centre - a.centre || a.rank - b.rank);
      // Keep the first view-wide pass. Spend spare Auto capacity on
      // unresolved edges, then quarter-cell centres across strong gradients.
      if (detail === 'auto') {
        const count = scale === 2 ? Math.max(pass.filter(p=>p.centre).length, Math.ceil(pass.length*2/3)) : 0;
        // Even when the baseline fills the budget, reserve up to 16
        // places for the largest gradients after broad initial coverage.
        const first = Math.min(48,count);
        out.push(...pass.splice(0,first).map(p=>p.ll));
        const extra = pass.filter(p => p.score >= 1 && (scale === 2 || p.centre));
        extra.sort((a,b) => b.score - a.score);
        const added = new Set(extra.slice(0,64-out.length));
        for (const p of added) out.push(p.ll);
        for (const p of pass) {
          if (out.length>=Math.min(count,64)) break;
          if (!added.has(p)) out.push(p.ll);
        }
        if (out.length === 64) break;
        continue;
      }
      if (values) {
        // Interleave high-contrast locations with the usual distributed order.
        const hot = pass.filter(p => p.score >= 1).sort((a,b) => b.score-a.score);
        const rest = pass.filter(p => p.score < 1);
        for (let i=0; i<Math.max(rest.length,hot.length); i++) {
          if (rest[i]) out.push(rest[i].ll);
          if (hot[i]) out.push(hot[i].ll);
        }
        continue;
      }
      out.push(...pass.map(p => p.ll));
    }
    return out;
  }
  function cancel() {
    generation++;
    retryNow = null;
    note = '';
    progress = null;
    renderStatus();
  }

  function renderStatus() {
    const paused = !offlineMode && note === 'Quota pause';
    const seconds = paused && apiMonitor.paused('Weather');
    const state = $('gridState');
    state.hidden = paused;
    state.textContent = offlineMode ? 'Saved grid' : paused ?
      (seconds ? 'Open-Meteo · 429' : quotaReason) : note;
    const button = $('gridRetry');
    button.hidden = !paused;
    button.disabled = !paused || !!seconds;
    if (!paused) return;
    const remaining = seconds >= 120 ? Math.ceil(seconds / 60) + ' min' : seconds + ' s';
    $('gridRetryTime').textContent = seconds ? remaining : '';
    button.ariaLabel = seconds ? 'Quota pause. Retry in ' + remaining : 'Quota pause. Retry';
    button.title = state.textContent + (seconds ? ' · Retry in ' + remaining :
      ' · Retry missing samples for this view without clearing the usage estimate.');
  }
  function delay(ms, signal, interruptible = false) {
    return new Promise((resolve) => {
      const retry = () => done(true);
      function done(clicked) {
        clearTimeout(id);
        signal.removeEventListener('abort', done);
        if (retryNow === retry) retryNow = null;
        resolve(clicked === true);
      }
      const id = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
      if (interruptible) retryNow = retry;
    });
  }
  function repaint() {
    drawField();
    renderInspection();
  }
  // A small forecast region can fall between base nodes. Include retained
  // detail in the once-a-minute check, keeping one timestamp per source.
  function sourceTimes() {
    const times = new Map();
    if (!grid || (!pastMap && !weatherLayers().length)) return times;
    const named = currentModel !== modelAtlas.best;
    function track(ll, at) {
      for (const id of named ? [currentModel.id] : modelRuns.sources(ll))
        if (at < (times.get(id) ?? Infinity)) times.set(id, at);
    }
    if (named) times.set(currentModel.id, gridAt);
    else grid.points?.forEach((ll, i) => track(ll, grid.times?.[i] ?? gridAt));
    if (retainedGroup === forecastGroup()) {
      const fields = gridFields(pastMap);
      for (const [key, entry] of retained)
        if (weatherCache.coversFields(entry.row, fields)) track(key.split(',').map(Number), entry.at);
    }
    return times;
  }
  async function refine(plan, b, signal) {
    const state = pastMap,
      surface = mapSurface(),
      history = historyMode(state),
      ticket = ++generation,
      group = groupFor(state), fields = gridFields(state);
    const valid = () => ticket === generation && !signal.aborted && state === pastMap && !offlineMode;
    if (!valid() || !surface) return;
    const visible = (key) => inView(key, surface.bounds);
    try {
      // Paint current RAM hits immediately, even when the viewport has
      // changed zoom. Fold in on-device samples before any new requests.
      repaint();
      await weatherCache.nearby(group, visible, remember, valid, {
        known: key => retained.has(key), includeSaved: true, bounds: surface.bounds,
      });
      if (!valid()) return;
      const needed = ll => {
        const entry = retained.get(keyOf(ll));
        return !entry || !weatherCache.freshAt(group, entry.at, Date.now(), ll) ||
          !weatherCache.coversFields(entry.row, fields);
      };
      const targets = candidates(plan, b, mode, mode === 'base' ? null : contrasts(plan,surface,state));
      // Revisit saved detail from earlier zooms after the regular pass.
      // Preserve the Base opt-out, Auto budget and per-batch quota checks.
      if (!history && mode !== 'base' && !surface.partial) {
        const planned = new Set([...plan.points, ...targets].map(keyOf));
        for (const [key, entry] of retained) {
          if (mode === 'auto' && targets.length >= 64) break;
          if (planned.has(key) || !weatherCache.coversFields(entry.row, fields) || !inView(key, b)) continue;
          const ll = key.split(',').map(Number);
          if (needed(ll)) targets.push(ll);
        }
      }
      const missing = targets.filter(needed);
      if (mode === 'fine' && targets.length && !surface.partial)
        progress = { total: targets.length, done: targets.length - missing.length };
      if (!missing.length || surface.partial || globalThis.navigator?.onLine === false) {
        repaint();
        return;
      }
      note = 'Refining…';
      repaint();
      // One batch at a time. Recompute the headroom after every batch,
      // including foreground work in other tabs and server cooldowns.
      let wait = 450, partial = false, painted = Date.now(), retry = [], rateLimited = false;
      const days = history ? 33 : Math.min(15,Math.ceil(currentModel.hours/24)+8);
      const quota = () => apiMonitor.detailQuota(history, fields.length, retry, days);
      while (missing.length && valid()) {
        if (wait) await delay(wait, signal);
        wait = 200;
        if (!valid()) return;
        if (document.hidden) {
          note = 'Paused';
          break;
        }
        const cooldown = apiMonitor.paused('Weather');
        if (cooldown) retry = [];
        let {budget, blocked, spacing} = quota();
        if (!budget || rateLimited) {
          const wasPaused = note === 'Quota pause';
          note = 'Quota pause';
          quotaReason = blocked.length ? blocked.at(-1) + ' estimate' : 'Open-Meteo · 429';
          rateLimited = false;
          if (!wasPaused) repaint();
          renderStatus();
          // A click wakes this queue, never a second grid load. A provider
          // cooldown can also arrive from another tab while we wait.
          const clicked = await delay(cooldown ? 1000 : 15000, signal, !cooldown);
          if (!valid()) return;
          if (!clicked || document.hidden || apiMonitor.paused('Weather')) {
            wait = 0;
            continue;
          }
          retry = [...new Set([...retry, ...blocked])];
          // A foreground click can try one location even when the automatic
          // minute reserve is full. Subsequent batches still check that reserve.
          budget = quota().budget || 1;
        }
        note = 'Refining…';
        renderStatus();
        const batch = missing.splice(0, Math.min(history ? 10 : 12, budget)).filter(needed);
        if (!batch.length) continue;
        if (spacing) wait = Math.max(wait,Math.ceil(spacing*batch.length));
        const result = history
          ? await historySamples(batch, signal, state, true, false, true)
          : await forecastSamples(batch, signal, 'Forecast detail', false, currentModel, null, fields);
        if (!valid()) return;
        if (progress) progress.done += result.rows?.filter(Boolean).length || 0;
        if (result.error) {
          if (apiMonitor.paused('Weather') || /^HTTP 429\b/.test(result.error.message)) {
            retry = [];
            // A short cooldown may already have expired while another
            // request in this batch was finishing. Still pause once.
            rateLimited = true;
            missing.unshift(...batch.filter((_, i) => !result.rows?.[i]));
            wait = 0;
            continue;
          }
          note = 'Partial';
          break;
        }
        if (result.rows?.includes(null)) partial = true;
        // Large fine grids should not rebuild the mesh for every dozen points.
        if (missing.length && (!progress || Date.now() - painted >= 650)) {
          repaint();
          painted = Date.now();
        }
      }
      if (!valid()) return;
      if (!missing.length) note = partial ? 'Partial' : '';
    } catch {
      if (!valid()) return;
      note = 'Partial';
    }
    repaint();
  }
  function collect(surface, b, readNode, offline, group, fields) {
    const all = new Map();
    const [west, north, east, south] = surface.bounds,
      n = surface.n;
    const dx = (east - west) / (n - 1),
      dy = (south - north) / (surface.nodes.length / n - 1);
    for (const [i, row] of surface.nodes.entries()) {
      if (!row) continue;
      const ll = surface.points?.[i] || coords(west + (i % n) * dx, north + Math.floor(i / n) * dy);
      const { x, y } = project(ll, surface.bounds);
      all.set(keyOf(ll), { x, y, ll: [ll[0], x * 360 - 180], row, at: surface.times?.[i] ?? surface.at });
    }
    if (!offline) {
      mergeMemory(group, surface.bounds);
      for (const [key, entry] of retained) {
        if (!weatherCache.coversFields(entry.row, fields)) continue;
        const p = location(key, surface.bounds);
        const existing = all.get(key);
        if (existing && existing.at > entry.at) continue;
        all.set(key, {x:existing?.x ?? p.x,y:existing?.y ?? p.y,ll:p.ll,row:entry.row,at:entry.at});
      }
    }
    const items = [...all.values()];
    for (const p of items) p.data = readNode(p.row);
    return {
      items,
      visible: items.filter((p) => inside(p, b) && (!surface.clip || inside(p, surface.clip))),
      dx: surface.layout ? surface.layout.dx * 1.65 : dx,
      dy: surface.layout ? surface.layout.dy * 1.65 : dy,
    };
  }
  // Piecewise linear interpolation over retained and current samples. Each
  // triangle is indexed into small buckets so the render loop never scans
  // the entire archive. Positive barycentric weights preserve sample bounds.
  function triangulate(samples, bounds, dx, dy) {
    if (samples.length < 3 || typeof Delaunator === 'undefined') return null;
    const [x0, y0] = bounds,
      bins = new Map();
    const binsPerCell = Math.max(2, Math.min(16, Math.ceil(Math.sqrt(samples.length / 30))));
    const binX = (x) => Math.floor((binsPerCell * (x - x0)) / dx);
    const binY = (y) => Math.floor((binsPerCell * (y - y0)) / dy);
    const triangles = Delaunator.from(
      samples,
      (p) => p.x,
      (p) => p.y,
    ).triangles;
    for (let i = 0; i < triangles.length; i += 3) {
      const a = samples[triangles[i]],
        b = samples[triangles[i + 1]],
        c = samples[triangles[i + 2]];
      const x1 = Math.min(a.x, b.x, c.x),
        x2 = Math.max(a.x, b.x, c.x),
        y1 = Math.min(a.y, b.y, c.y),
        y2 = Math.max(a.y, b.y, c.y);
      // Do not fill failed map batches with distant observations.
      if (x2 - x1 > 1.001 * dx || y2 - y1 > 1.001 * dy) continue;
      const bx = b.x - a.x,
        by = b.y - a.y,
        cx = c.x - a.x,
        cy = c.y - a.y,
        det = bx * cy - cx * by;
      if (Math.abs(det) < 1e-22) continue;
      const tri = { a, b, c, bx: bx / det, by: by / det, cx: cx / det, cy: cy / det };
      for (let y = binY(y1); y <= binY(y2); y++)
        for (let x = binX(x1); x <= binX(x2); x++) {
          const key = y * 1024 + x;
          if (!bins.has(key)) bins.set(key, []);
          bins.get(key).push(tri);
        }
    }
    return (x, y, raw) => {
      const list = bins.get(binY(y) * 1024 + binX(x));
      if (!list) return null;
      for (const { a, b, c, bx, by, cx, cy } of list) {
        const rx = x - a.x,
          ry = y - a.y;
        const q = rx * cy - ry * cx,
          r = ry * bx - rx * by,
          t = 1 - q - r;
        if (Math.min(q, r, t) < -1e-8) continue;

        const k = raw ? 'row' : 'data';
        // At a vertex, an unrelated neighbour with missing data must
        // not erase the valid model value at that location.
        if (Math.max(t, q, r) > 1 - 1e-10)
          return { neighbors: [(t > 0.5 ? a : q > 0.5 ? b : c)[k]], weights: [1] };
        return { neighbors: [a[k], b[k], c[k]], weights: [t, q, r] };
      }
      return null;
    };
  }
  function lookup(x, y, raw = false) {
    return field?.(x, y, raw);
  }
  function clear() {
    field = null;
    selected = [];
    $('gridMarks').replaceChildren();
    $('gridControls').hidden = true;
    $('apiGrid').hidden = true;
    $('smallLegend').querySelector('.compact-grid')?.remove();
  }
  function position(p) {
    const screen = p.screen ??= screenPoint(L.latLng(...p.ll));
    if (
      !screen ||
      !Number.isFinite(screen.x + screen.y) ||
      screen.x < 0 ||
      screen.y < 0 ||
      screen.x >= W ||
      screen.y >= H
    )
      return null;
    return screen;
  }

  let markers;
  function paintMarks(ordered, style, wind, showValues) {
    const container = $('gridMarks'),
      fragment = document.createDocumentFragment(),
      occupied = [];
    const high = ordered[0],
      low = ordered.at(-1);
    function add(p, label) {
      const screen = position(p);
      if (!screen || occupied.some((q) => Math.abs(q.x - screen.x) < 86 && Math.abs(q.y - screen.y) < 38))
        return;
      const mark = document.createElement('span');
      mark.style.left = screen.x + 'px';
      mark.style.top = screen.y + 'px';
      mark.className =
        'sample-label' + (wind && p.value >= 20 ? ' intense' : '') + (screen.y < 46 ? ' below' : '');
      const badge = document.createElement('b');
      badge.textContent = (label ? label + ' ' : '') + fmt(p.value, 1);
      badge.style.left = Math.min(W - 45, Math.max(45, screen.x)) - screen.x + 'px';
      mark.append(badge);
      fragment.append(mark);
      occupied.push(screen);
    }
    if (showValues && high && (high.value !== low.value || dots || (wind && high.value >= 20))) add(high, 'MAX');
    if (showValues && wind)
      for (const p of ordered) {
        if (p.value < 20 || occupied.length >= 6) break;
        const screen = position(p);
        if (
          p !== high &&
          screen &&
          occupied.every((q) => Math.hypot(screen.x - q.x, screen.y - q.y) > Math.max(95, W / 8))
        )
          add(p, '');
      }
    if (dots) {
      if (showValues && low && low.value !== high.value) add(low, 'MIN');
      markers ??= document.createElement('canvas');
      const dpr = Math.min(window.devicePixelRatio || 1,2);
      const small = matchMedia('(max-width: 860px), (pointer: coarse) and (max-width: 1180px)').matches;
      const diameter = small ? 5 : 8;
      markers.dataset.diameter = diameter;
      if (markers.width !== Math.round(W*dpr)) markers.width = Math.round(W*dpr);
      if (markers.height !== Math.round(H*dpr)) markers.height = Math.round(H*dpr);
      const ctx = markers.getContext('2d');
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.clearRect(0,0,W,H);
      ctx.lineWidth = 1;
      for (const p of ordered) {
        const screen = position(p);
        if (!screen) continue;
        ctx.beginPath();
        ctx.arc(screen.x,screen.y,diameter/2,0,Math.PI*2);
        ctx.strokeStyle = '#0e2225bc';
        ctx.stroke();
        ctx.fillStyle = 'white';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(screen.x,screen.y,diameter/2-1,0,Math.PI*2);
        ctx.fillStyle = 'rgb(' + color(p.value, style.stops, style.palette).join(',') + ')';
        ctx.fill();
      }
      fragment.prepend(markers);
    }
    container.replaceChildren(fragment);
  }
  function prepare(surface, b, enabled, readNode, historic) {
    const group = groupFor(pastMap);
    if (retainedGroup !== group) {
      retainedGroup = group;
      retained.clear();
    }
    if (!offlineMode && !historyMode(pastMap) && point && !point.estimated &&
        weatherCache.displayable(group, pointAt, Date.now(), place.slice(2, 4))) {
      remember(keyOf(place.slice(2, 4)), { at: pointAt, row: point });
    }
    const { items, visible, dx, dy } = collect(surface, b, readNode, offlineMode, group, gridFields(pastMap));
    // The worker builds the render mesh. Build a local copy only if an
    // inspector actually needs a neighbourhood for this frame.
    field = (...args) => {
      field = triangulate(items,surface.bounds,dx,dy);
      return field?.(...args);
    };
    const samples = {items,dx,dy};
    // Imagery has its own scale and opacity. Sampling belongs to the
    // underlying forecast, never to the pixels in the image.
    const image = !pastMap && imageryMap.products[layer];
    const metric = pastMap ? pastMap.metric : image ? imageryMap.underlay(enabled) : layer;
    if (!enabled.includes(metric)) return samples;
    const style = historic || {
      unit: defs[metric][1],
      label: defs[metric][0],
      stops: defs[metric][3],
      palette: palettes[metric],
    };
    const idx = 4 + enabled.indexOf(metric);
    for (const p of visible) p.value = historic ? p.data : p.data[idx];
    const ordered = visible
      .filter((p) => Number.isFinite(p.value) && (!(glReady || relief || mapCompass.flat) || position(p)))
      .sort((a, b) => b.value - a.value);
    const total = ordered.length;
    const now = Date.now();
    const saved = offlineMode || historyMode(pastMap) ? 0 :
      ordered.filter(p => !weatherCache.freshAt(group, p.at, now, p.ll)).length;
    surface.saved = saved;
    const savedLabel = saved ? ' · ' + saved + ' saved' : '';
    const count = total + ' sample' + (total === 1 ? '' : 's');
    const spacing = surface.km ? ' · ' + fmt(surface.km, 1) + ' km base' : '';
    $('modelGrid').textContent = image
      ? 'Forecast · ' + layerLabel(metric) + ' · ' + style.unit + spacing
      : surface.layout
        ? (surface.step === 1 ? 'Model grid' : 'Every ' + surface.step + ' cells') + spacing
        : offlineMode
          ? 'Saved samples' + spacing
          : 'Adaptive sampling' + spacing;
    $('modelGrid').title = surface.layout
      ? 'Reference grid for ' + currentModel.name
      : 'Approximate map sample spacing at the centre';
    $('apiGrid').textContent =
      currentModel.name +
      ' · ' +
      style.label +
      ' · ' +
      count + ' in view' +
      spacing +
      ' · ' +
      surface.nodes.filter(Boolean).length +
      ' base points incl. edges' + savedLabel;
    $('apiGrid').hidden = false;
    $('gridControls').hidden = false;
    $('gridModes').hidden = offlineMode;
    $('gridCount').textContent = saved ? total + ' pts' + savedLabel :
      note === 'Quota pause' ? count : count + ' in view';
    renderStatus();
    $('gridProgress').hidden = offlineMode || !progress;
    if (progress) {
      $('gridProgress').max = progress.total;
      $('gridProgress').value = progress.done;
      $('gridProgress').title = progress.done + ' of ' + progress.total + ' additional locations loaded';
    }
    const range = [ordered.at(-1), ordered[0]];
    selected = range;
    for (const [i, id] of ['gridMin', 'gridMax'].entries()) {
      const p = range[i],
        btn = $(id);
      btn.disabled = !p;
      btn.querySelector('b').textContent = p ? fmt(p.value, 1) : '—';
      btn.title = p
        ? 'Centre on ' + (i ? 'maximum' : 'minimum') + ' sample · ' + val(p.value, style.unit, 1)
        : 'No samples inside the map';
    }
    if (!image && ordered.length) {
      const row = document.createElement('div');
      row.className = 'compact-grid';
      row.textContent = total + ' pts' + (savedLabel || ' · Max ' + val(ordered[0].value, style.unit, 1));
      $('smallLegend').append(row);
    }
    if ((historic ? pastMap.alpha : opacity[metric]) > 0)
      paintMarks(ordered, style, metric === 'wind' || metric === 'gust', !image);
    return samples;
  }
  function setup() {
    $('gridRetry').onclick = () => {
      if (!retryNow || document.hidden || offlineMode || navigator.onLine === false) return;
      retryNow();
    };
    for (const btn of $('gridModes').children)
      btn.onclick = () => {
        if (mode === btn.dataset.mode) return;
        mode = btn.dataset.mode;
        for (const item of $('gridModes').children) item.setAttribute('aria-pressed', String(item === btn));
        loadGrid();
      };
    $('gridDots').onclick = () => {
      dots = !dots;
      $('gridDots').setAttribute('aria-pressed', String(dots));
      drawField();
    };
    for (const [i, id] of ['gridMin', 'gridMax'].entries())
      $(id).onclick = () => {
        const p = selected[i];
        if (!p) return;
        if (smallScreen.matches) setPane('layers', false);
        if (!relief) viewLocation(p.ll, glReady ? gl.getZoom() + 1 : map.getZoom());
        if (!mapTools.measuring()) pinInspection(L.latLng(...p.ll));
      };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && note === 'Paused' && !movingMap) loadGrid();
    });
  }
  // When new base requests failed, allow a cached area to remain
  // visible in its true footprint. No extrapolation beyond its samples.
  async function cachedSurface(plan, signal, state) {
    const group = groupFor(state), fields = gridFields(state),
      points = new Map();
    const valid = () => !signal.aborted && state === pastMap && !offlineMode;
    await weatherCache.nearby(
      group,
      (key) => inView(key, plan.bounds),
      (key, entry) => { if (weatherCache.coversFields(entry.row, fields)) points.set(key, entry); },
      valid,
      { includeSaved: true, bounds: plan.bounds },
    );
    if (!valid() || !points.size) return null;
    retainedGroup = group;
    retained = points;
    const surface = surfaceFor(
      plan,
      plan.points.map((ll) => points.get(keyOf(ll))?.row || null),
      true,
      Math.min(...Array.from(points.values(), (p) => p.at)),
    );
    surface.times = plan.points.map(ll => points.get(keyOf(ll))?.at);
    if (!historyMode(state)) surface.points = plan.points;
    return surface;
  }
  return { setup, prepare, lookup, clear, cancel, refine, cachedSurface, triangulate, sourceTimes, expire };
})();
