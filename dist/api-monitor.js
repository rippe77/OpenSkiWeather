'use strict';
// Only counts, timings and result codes enter the request log. No coordinates,
// search strings, URLs or response bodies are stored in the ledger.
const apiMonitor = (() => {
  const limits = [
    ['Last minute', 60, 600],
    ['Last hour', 3600, 5000],
    ['Last 24 h', 86400, 10000],
  ];
  const day = 86400000,
    log = new Map(),
    pauses = new Map(),
    hits = new Map();
  const providerName = id => id === 'Weather' ? 'Open-Meteo' : id === 'Search' ? 'Place search' : id;
  let cacheCount,
    lastMap,
    channel,
    timer,
    errorOnly = false,
    logRevision = 0,
    visibleRevision = -1;
  const time = (stamp) => new Date(stamp).toLocaleTimeString('en-GB', { hour12: false });
  const number = (value) => Math.round(value).toLocaleString('en-US');
  const cause = (row) =>
    row.code === 429
      ? 'Rate limit'
      : row.code >= 500
        ? 'Server error'
        : row.code === 403 || row.code === 401
          ? 'Access denied'
          : row.code >= 400
          ? 'Request rejected'
          : row.outcome;
  const failure = (row) => !['Pending', 'OK', 'Cancelled', 'Interrupted'].includes(row.outcome);
  const codeText = (row) => (row.code ? 'HTTP ' + row.code : row.outcome);
  function reused(provider, kind) {
    const row = hits.get(provider) || { memory: 0, device: 0 };
    row[kind]++;
    hits.set(provider, row);
    logRevision++;
  }
  // Keep the sorted log for the panel. Quota checks only need weighted
  // weather rows. Recompute at the exact next rolling-window boundary.
  let ordered, estimate;
  function usage(now) {
    ordered ??= [...log.values()].sort((a,b)=>b.at-a.at);
    return {rows:ordered,windows:quota(now)};
  }
  function quota(now) {
    if (estimate && now>=estimate.at && now<estimate.until) return estimate.windows;
    let until = Infinity;
    const windows = limits.map(([label,seconds,limit])=>({label,limit,seconds,used:0}));
    for (const row of log.values()) {
      if (!row.weight) continue;
      for (const win of windows) {
        const deadline = row.at+win.seconds*1000;
        if (deadline<=now) continue;
        win.used += row.weight;
        until = Math.min(until,deadline);
      }
    }
    for (const win of windows) win.left = Math.max(0,win.limit-win.used);
    estimate = {at:now,until,windows};
    return windows;
  }
  function accept(row) {
    const previous = log.get(row.key);
    if (previous && previous.outcome !== 'Pending' && row.outcome === 'Pending') return;
    if (row.at < Date.now() - day) return;
    if (row.retryAt) pauses.set(row.provider, Math.max(pauses.get(row.provider) || 0, row.retryAt));
    if ((previous?.weight || 0)!==row.weight || (previous?.at!==row.at && row.weight)) estimate = null;
    ordered = null;
    log.set(row.key, row);
    logRevision++;
  }
  async function restore() {
    const saved = await weatherCache.requests();
    for (const row of saved || []) accept(row);
  }
  const ready = restore();
  try {
    channel = new BroadcastChannel('luode-api');
    channel.onmessage = (event) => {
      accept(event.data);
      schedule();
    };
  } catch {}
  function update(row) {
    accept(row);
    weatherCache.record(row);
    try {
      channel?.postMessage(row);
    } catch {}
    schedule();
  }
  // Tile batches can settle together. Keep accounting synchronous but
  // coalesce sorting and panel updates during playback.
  let queued = false;
  function schedule() {
    if (queued || !$('apiToggle')) return;
    queued = true;
    setTimeout(() => { queued = false; refresh(); }, 120);
  }
  function cooldown(response) {
    const raw = response.headers.get('Retry-After');
    if (raw && /^\d+$/.test(raw)) return Date.now() + Math.max(1, Number(raw)) * 1000;
    const until = Date.parse(raw);
    return until > Date.now() ? until : Date.now() + 60000;
  }
  function paused(provider) {
    return Math.max(0, Math.ceil(((pauses.get(provider) || 0) - Date.now()) / 1000));
  }
  async function fetchJSON(
    url,
    signal,
    { label, points = 1, fields = 1, days = 1, models = 1, provider = 'Weather', format = 'json', reload = false, range },
    parse,
  ) {
    if (globalThis.navigator?.onLine === false) throw Error('Offline · No cached response');
    await ready;
    signal.throwIfAborted();
    if (paused(provider))
      throw Error('HTTP 429 · ' + provider + ' requests paused. Try again in ' + paused(provider) + ' s.');
    const at = Date.now();
    const row = {
      key: at + '-' + Math.random().toString(36).slice(2),
      at,
      label,
      provider,
      points,
      weight:
        provider === 'Weather' ? models * points * Math.max(1, fields / 10) * Math.max(1, days / 14) : 0,
      outcome: 'Pending',
    };
    update({ ...row });
    try {
      const response = await fetch(url, format === 'response'
        ? {signal, credentials: 'omit', cache: range ? 'no-store' : reload ? 'reload' : 'no-cache',
            ...(range ? {headers:{Range:range}, redirect:'error'} : {})}
        : {signal});
      row.code = response.status;
      if (!response.ok) {
        row.outcome = 'HTTP error';
        if (row.code === 429) row.retryAt = cooldown(response);
        throw Error('HTTP ' + row.code + ' · ' + cause(row));
      }
      const result = await parse(format === 'response' ? response : format === 'headers' ? response.headers :
        format === 'xml' ? await response.text() : await response.json());
      row.outcome = 'OK';
      return result;
    } catch (error) {
      if (row.outcome === 'Pending') {
        row.outcome = signal.aborted
          ? signal.reason?.name === 'TimeoutError' || signal.reason === 'timeout'
            ? 'Timeout'
            : 'Cancelled'
          : row.code
            ? 'Invalid data'
            : 'Network error';
      }
      throw error;
    } finally {
      row.ms = Math.max(0, Date.now() - at);
      update(row);
    }
  }

  function mapResult(stats) {
    lastMap = stats;
    scheduleOccupancy();
    refresh();
  }
  function textNode(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function renderRows(rows) {
    const list = $('apiRows');
    list.replaceChildren();
    if (!rows.length) {
      list.append(
        textNode(
          'p',
          errorOnly ? 'No errors recorded in the last 24 hours.' : 'No requests in the last 24 hours.',
        ),
      );
      return;
    }
    for (const row of rows.slice(0, 20)) {
      const item = document.createElement('li');
      const title = textNode('strong', row.label);
      const status = textNode(
        'span',
        row.outcome === 'OK' ? row.code : row.outcome === 'HTTP error' ? codeText(row) : row.outcome,
      );
      if (failure(row)) status.className = 'bad';
      const detail =
        row.provider === 'Weather'
          ? 'Open-Meteo · ' + row.points + ' pt · ~' + row.weight.toFixed(1) + ' calls'
          : providerName(row.provider);
      const duration =
        row.ms == null ? '' : row.ms < 1000 ? row.ms + ' ms' : (row.ms / 1000).toFixed(1) + ' s';
      const meta = textNode('small', time(row.at) + ' · ' + detail);
      item.append(title, status, meta, textNode('small', duration));
      if (failure(row)) item.title = codeText(row) + ' · ' + cause(row);
      list.append(item);
    }
  }
  function renderSources(rows) {
    const select = $('apiProvider'), chosen = select.value;
    const counts = new Map();
    for (const row of rows) {
      const summary = counts.get(row.provider) || {total: 0, errors: 0};
      summary.total++;
      if (failure(row)) summary.errors++;
      counts.set(row.provider, summary);
    }
    const options = [...counts].sort(([a],[b]) => providerName(a).localeCompare(providerName(b)))
      .map(([id, summary]) => {
        const option = textNode('option', providerName(id) + ' · ' + number(summary.total) +
          (summary.errors ? ' · ' + number(summary.errors) + (summary.errors === 1 ? ' error' : ' errors') : ''));
        option.value = id;
        return option;
      });
    select.options.length = 1;
    select.append(...options);
    select.value = counts.has(chosen) ? chosen : '';
    const list = $('liveHits');
    list.replaceChildren();
    if (!hits.size) list.textContent = 'No live data reused yet.';
    for (const [provider, hit] of hits) {
      const line = textNode('div', providerName(provider));
      line.append(textNode('strong', number(hit.memory) + ' memory · ' + number(hit.device) + ' device'));
      list.append(line);
    }
  }
  function refresh() {
    if (!$('apiToggle')) return;
    const now = Date.now();
    for (const [key, row] of log) {
      if (row.at <= now - day) {
        log.delete(key);
        ordered = null;
        logRevision++;
      } else if (row.outcome === 'Pending' && row.at < now - 125000) {
        ordered = null;
        log.set(key, { ...row, outcome: 'Interrupted' });
        logRevision++;
      }
    }
    if (document.hidden && $('apiPanel').hidden) return;
    const { rows, windows } = usage(now);
    const last = rows.find(failure),
      warn = last && now - last.at < 60000;
    const hold = [...pauses.keys()]
      .filter((p) => paused(p))
      .map((p) => providerName(p) + ' paused · HTTP 429 · ' + paused(p) + ' s')
      .join(' / ');
    const button = $('apiToggle');
    button.classList.toggle('alert', !!(warn || hold));
    button.title =
      'API diagnostics · ' +
      number(windows[0].left) +
      ' estimated calls left this minute' +
      (last ? ' · Last error ' + providerName(last.provider) + ' · ' + codeText(last) : '');
    if ($('apiPanel').hidden) return;
    if (!$('apiPerformance').hidden) deviceSpeed.report();
    if (visibleRevision !== logRevision) renderSources(rows);
    const provider = $('apiProvider').value;
    const filtered = provider ? rows.filter(row => row.provider === provider) : rows;
    const errors = filtered.filter(failure);
    $('apiCount').textContent = number(filtered.length);
    $('apiSuccess').textContent = number(filtered.filter(row => row.outcome === 'OK').length);
    $('apiCalls').textContent = number(windows[2].used);
    $('apiErrors').textContent = number(errors.length);
    $('apiState').textContent =
      hold || (rows.some((r) => r.outcome === 'Pending') ? 'Fetching…' : 'This browser');
    $('apiState').classList.toggle('bad', !!hold);
    const recent = errors[0];
    $('apiLatest').hidden = !recent;
    if (recent)
      $('apiLatest').textContent = 'Last error · ' + time(recent.at) + ' · ' + providerName(recent.provider) +
        ' · ' + recent.label + ' · ' + (recent.code ? codeText(recent) + ' · ' + cause(recent) : recent.outcome);
    for (const [i, w] of windows.entries()) {
      const line = $('apiLimits').children[i];
      line.querySelector('strong').textContent = number(w.left) + ' / ' + number(w.limit);
      const bar = line.querySelector('progress');
      bar.value = w.left;
      bar.classList.toggle('low', w.left < w.limit * 0.2);
    }
    const m = lastMap;
    $('apiCacheTitle').textContent = m ? m.label + ' · Last load' : 'Map cache';
    $('apiHitCount').textContent = m ? m.memory + m.device + ' / ' + m.total + ' reused' : '—';
    $('apiHitInfo').textContent = m
      ? m.memory +
        ' in memory · ' +
        m.device +
        ' on device · ' +
        m.downloaded +
        ' fetched' +
        (m.shared ? ' · ' + m.shared + ' shared' : '') +
        (m.total > m.memory + m.device + m.downloaded + m.shared ? ' · Incomplete' : '')
      : 'Waiting for a weather layer.';
    $('apiCacheNote').textContent = weatherCache.persistent()
      ? (cacheCount == null ? 'Checking storage…' : number(cacheCount) + ' stored points · History grid 24 h')
      : 'Device storage unavailable · Memory only';
    $('apiModelRun').innerText = offlineMode ? 'Saved area · Manual updates' :
      modelRuns.status(currentModel, place.slice(2, 4));
    if (visibleRevision !== logRevision) {
      renderRows(errorOnly ? errors : filtered);
      visibleRevision = logRevision;
    }
  }
  async function storageSummary(points) {
    const [stats, ski, saved, live, images, maps, outdoor] = await Promise.all([
      terrainCache.usage(), deviceStore.usage('ski').catch(() => null),
      deviceStore.savedBytes().catch(() => null), liveCache.usage(),
      deviceStore.usage('satellite').catch(() => null),
      deviceStore.usage('basemap').catch(() => null), deviceStore.usage('outdoor').catch(() => null),
    ]);
    const requests = stats.hits + stats.misses;
    const size = value => value == null ? 'Unavailable' : value < 1048576
      ? number(Math.ceil(value / 1024)) + ' KiB' : value < 1073741824
        ? (value/1048576).toFixed(1) + ' MiB' : (value/1073741824).toFixed(2) + ' GiB';
    const mapBytes = [stats, ski, images, maps, outdoor].reduce((n,item) => n + (item?.bytes || 0),0);
    const shared = mapBytes + (live?.bytes || 0) + (points || 0) * diskSpace.pointBytes;
    $('sharedStorage').textContent = size(shared) + ' / ' + size(diskSpace.capacity());
    $('terrainHits').textContent = requests ? '· ' + Math.round(stats.hits * 100 / requests) + '% reused' : '';
    const stored = (item,unit) => number(item.count) + ' ' + unit + (item.count === 1 ? '' : 's') +
      ' · ' + size(item.bytes);
    $('terrainStorage').textContent = stats.persistent ? stored(stats,'tile') : 'Memory only';
    $('outdoorStorage').textContent = outdoor ? stored(outdoor,'file') : 'Memory only';
    $('skiStorage').textContent = ski ? size(ski.bytes) : 'Memory only';
    $('sceneStorage').textContent = images ? size(images.bytes) : 'Memory only';
    $('photoStorage').textContent = maps ? size(maps.bytes) : 'Memory only';
    $('savedStorage').textContent = size(saved);
    $('liveStorage').textContent = live ? stored(live,'file') : 'Memory only';
    try {
      const {usage} = await navigator.storage.estimate();
      $('deviceUsage').textContent = size(usage);
    } catch { $('deviceUsage').textContent = 'Unavailable'; }
  }
  let occupancyTimer;
  function scheduleOccupancy() {
    if ($('apiPanel').hidden || $('apiCache').hidden || occupancyTimer) return;
    occupancyTimer = setTimeout(()=>{
      occupancyTimer = null;
      if (!$('apiPanel').hidden && !$('apiCache').hidden) updateOccupancy();
    },750);
  }
  function updateOccupancy() {
    weatherCache.counts().then((counts) => {
      const list = $('modelCounts');
      list.replaceChildren();
      if (!counts?.size) {
        list.textContent = 'No stored points yet.';
        return;
      }
      for (const [id, n] of [...counts].sort((a, b) => b[1] - a[1])) {
        const item = textNode('div', modelAtlas.byId.get(id)?.name || id);
        item.append(textNode('strong', number(n)));
        list.append(item);
      }
    });
    weatherCache.occupancy().then((count) => {
      cacheCount = count;
      storageSummary(count);
      refresh();
    });
  }
  function toggle(open) {
    $('apiPanel').hidden = !open;
    $('apiToggle').setAttribute('aria-expanded', String(open));
    if (open) {
      closeInspection();
      refresh();
      restore().then(refresh);
      if (!$('apiCache').hidden) updateOccupancy();
    }
    clearInterval(timer);
    timer = setInterval(refresh, open ? 1000 : 15000);
  }
  function setup() {
    for (const [label, , limit] of limits) {
      const line = document.createElement('div'),
        bar = document.createElement('progress');
      bar.max = limit;
      bar.setAttribute('aria-label', label + ' estimated calls remaining');
      line.append(textNode('span', label), bar, document.createElement('strong'));
      $('apiLimits').append(line);
    }
    $('apiToggle').onclick = () => toggle($('apiPanel').hidden);
    $('apiClose').onclick = () => toggle(false);
    $('apiProvider').onchange = () => { visibleRevision = -1; refresh(); };
    for (const button of $('apiViews').children) button.onclick = () => {
      for (const tab of $('apiViews').children) {
        tab.setAttribute('aria-pressed', String(tab === button));
        $(tab.getAttribute('aria-controls')).hidden = tab !== button;
      }
      $('apiPanel').scrollTop = 0;
      if (!$('apiCache').hidden) updateOccupancy();
      refresh();
    };
    $('apiFilter').onclick = () => {
      errorOnly = !errorOnly;
      $('apiFilter').setAttribute('aria-pressed', String(errorOnly));
      visibleRevision = -1;
      refresh();
    };
    toggle(false);
    ready.then(refresh);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
  }
  // Keep the foreground reserve. Charge the worst case for the enabled
  // columns, even if a particular batch will only need a supplement.
  function detailQuota(history, fields = 20, retry = [], days = 15) {
    const windows = quota(Date.now());
    const weight = history ? 33 / 14 : Math.max(1, fields / 10) * Math.max(1,days/14);
    const blocked = [];
    const headroom = windows.map((w, i) => {
      const period = ['1 min', '1 h', '24 h'][i];
      const left = w.left - [180, 600, 1000][i];
      // Only a user retry for this view can set aside a blocking long
      // estimate. Keep the minute reserve on every automatic batch.
      if (i && retry.includes(period)) return Infinity;
      if (left < weight) blocked.push(period);
      return left;
    });
    const budget = paused('Weather') ? 0 : Math.max(0, Math.floor(Math.min(...headroom) / weight));
    // Keep rapid initial coverage. As the reserve approaches, spread
    // background batches out so navigation and taps can go first.
    const pressure = Math.min(headroom[0]/140,headroom[1]/600,headroom[2]/1000);
    const spacing = Math.max(0,1-Math.max(0,pressure))*weight*60000/420;
    return {budget, blocked, spacing};
  }
  function detailComplete() {
    scheduleOccupancy();
  }
  return { fetchJSON, paused, reused, mapResult, setup, toggle, detailQuota, detailComplete };
})();
