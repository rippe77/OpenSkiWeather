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
    pauses = new Map();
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
        : row.code >= 400
          ? 'Request rejected'
          : row.outcome;
  const failure = (row) => !['Pending', 'OK', 'Cancelled', 'Interrupted'].includes(row.outcome);
  const codeText = (row) => (row.code ? 'HTTP ' + row.code : row.outcome);
  function usage(now) {
    const rows = [...log.values()].filter((r) => r.at > now - day).sort((a, b) => b.at - a.at);
    const windows = limits.map(([label, seconds, limit]) => {
      const used = rows.reduce((sum, r) => sum + (r.at > now - seconds * 1000 ? r.weight : 0), 0);
      return { label, limit, used, left: Math.max(0, limit - used) };
    });
    return { rows, windows, errors: rows.filter(failure) };
  }
  function accept(row) {
    const previous = log.get(row.key);
    if (previous && previous.outcome !== 'Pending' && row.outcome === 'Pending') return;
    if (row.at < Date.now() - day) return;
    if (row.retryAt) pauses.set(row.provider, Math.max(pauses.get(row.provider) || 0, row.retryAt));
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
      refresh();
    };
  } catch {}
  function update(row) {
    accept(row);
    weatherCache.record(row);
    try {
      channel?.postMessage(row);
    } catch {}
    refresh();
  }
  function cooldown(response) {
    const raw = response.headers.get('Retry-After');
    if (raw && /^\d+$/.test(raw)) return Date.now() + Number(raw) * 1000;
    const until = Date.parse(raw);
    return until > Date.now() ? until : Date.now() + 60000;
  }
  function paused(provider) {
    return Math.max(0, Math.ceil(((pauses.get(provider) || 0) - Date.now()) / 1000));
  }
  async function fetchJSON(
    url,
    signal,
    { label, points = 1, fields = 1, days = 1, models = 1, provider = 'Weather', format = 'json' },
    parse,
  ) {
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
      const response = await fetch(url, { signal });
      row.code = response.status;
      if (!response.ok) {
        row.outcome = 'HTTP error';
        if (row.code === 429) row.retryAt = cooldown(response);
        throw Error('HTTP ' + row.code + ' · ' + cause(row));
      }
      const result = parse(format === 'headers' ? response.headers :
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
    if (!$('apiPanel').hidden) updateOccupancy();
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
          ? row.points + ' pt · ~' + row.weight.toFixed(1) + ' calls'
          : row.provider === 'Search' ? 'Place search' : row.provider + (row.label.endsWith('regional data')?' data':' timeline');
      const duration =
        row.ms == null ? '' : row.ms < 1000 ? row.ms + ' ms' : (row.ms / 1000).toFixed(1) + ' s';
      const meta = textNode('small', time(row.at) + ' · ' + detail);
      item.append(title, status, meta, textNode('small', duration));
      if (failure(row)) item.title = codeText(row) + ' · ' + cause(row);
      list.append(item);
    }
  }
  function refresh() {
    if (!$('apiToggle')) return;
    const now = Date.now();
    for (const [key, row] of log) {
      if (row.at <= now - day) {
        log.delete(key);
        logRevision++;
      } else if (row.outcome === 'Pending' && row.at < now - 125000) {
        log.set(key, { ...row, outcome: 'Interrupted' });
        logRevision++;
      }
    }
    if (document.hidden && $('apiPanel').hidden) return;
    const { rows, windows, errors } = usage(now);
    const last = errors[0],
      warn = last && now - last.at < 60000;
    const hold = ['Weather', 'Search', 'JMA']
      .filter((p) => paused(p))
      .map((p) => p + ' paused · HTTP 429 · ' + paused(p) + ' s')
      .join(' / ');
    const button = $('apiToggle');
    button.classList.toggle('alert', !!(warn || hold));
    button.title =
      'API diagnostics · ' +
      number(windows[0].left) +
      ' estimated calls left this minute' +
      (last ? ' · Last error ' + codeText(last) : '');
    if ($('apiPanel').hidden) return;
    $('apiCount').textContent = number(rows.length);
    $('apiCalls').textContent = number(windows[2].used);
    $('apiErrors').textContent = number(errors.length);
    $('apiState').textContent =
      hold || (rows.some((r) => r.outcome === 'Pending') ? 'Fetching…' : 'This browser');
    $('apiState').classList.toggle('bad', !!hold);
    $('apiLatest').hidden = !last;
    if (last)
      $('apiLatest').textContent =
        'Last error · ' +
        time(last.at) +
        ' · ' +
        last.label +
        ' · ' +
        (last.code ? codeText(last) + ' · ' + cause(last) : last.outcome);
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
      ? (cacheCount == null ? 'Up to ' : number(cacheCount) + ' / ') +
        number(weatherCache.maxPoints) +
        ' points · Forecast 1 h · History grid 24 h'
      : 'Device storage unavailable · Memory only';
    if (visibleRevision !== logRevision) {
      renderRows(errorOnly ? errors : rows);
      visibleRevision = logRevision;
    }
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
      updateOccupancy();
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
  // Reserve capacity for a new view and the selected point. A full
  // forecast uses 20 fields over 15 days. Use a conservative history budget.
  function detailBudget(history) {
    if (paused('Weather')) return 0;
    const windows = usage(Date.now()).windows;
    const headroom = Math.min(...windows.map((w, i) => w.left - [180, 600, 1000][i]));
    return Math.max(0, Math.floor(headroom / (history ? 33 / 14 : (2 * 15) / 14)));
  }
  function detailComplete() {
    if (!$('apiPanel').hidden) updateOccupancy();
  }
  return { fetchJSON, mapResult, setup, toggle, detailBudget, detailComplete };
})();
