'use strict';
// History and forecasts share the camera, terrain and colour canvas. Their
// sample caches and clocks are separate so a date change needs no network I/O.
let pastMap = null;
const pastMetrics = {
  precip: [
    'Precipitation',
    'mm',
    'cloud-rain',
    [0, 1, 5, 15, 30, 60],
    ['#335375', '#429ada', '#39d1bf', '#c4dc54', '#ff9938', '#e74570'],
    'sum',
  ],
  snow: [
    'New snow',
    'cm',
    'snowflake',
    [0, 1, 5, 10, 25, 50],
    ['#2b546b', '#64cdea', '#6093ff', '#9864f8', '#e76bc8', '#ffad8b'],
    'sum',
  ],
  temp: [
    'Mean temperature',
    '°C',
    'thermometer',
    [-30, -15, -5, 0, 5, 15, 30],
    ['#8d51ce', '#5369d4', '#4eb9ed', '#82dbcb', '#bdd655', '#f8ae43', '#e95d54'],
    'mean',
  ],
  low: ['Lowest temperature', '°C', 'arrow-down', null, null, 'min'],
  high: ['Highest temperature', '°C', 'arrow-up', null, null, 'max'],
  gust: [
    'Peak gust',
    'm/s',
    'wind',
    [0, 5, 10, 15, 25, 40],
    ['#3a6985', '#45b5b4', '#8dce72', '#f5d166', '#f09354', '#cb4576'],
    'max',
  ],
};
function pastStyle() {
  const [label, unit, , scale, colors, kind] = pastMetrics[pastMap.metric];
  const cumulative = kind === 'sum';
  const multiplier = cumulative && pastMap.all ? { 7: 3, 14: 5, 30: 10 }[pastMap.length] : 1;
  return {
    label,
    unit,
    stops: (scale || pastMetrics.temp[3]).map((v) => v * multiplier),
    palette: (colors || pastMetrics.temp[4]).map(rgb),
    cumulative,
  };
}
function pastValue(row, key) {
  if (!row) return null;
  if (!pastMap.all) return row[pastMap.index]?.[key] ?? null;
  const values = row.slice(-pastMap.length).map((d) => d?.[key]);
  if (!values.every(Number.isFinite)) return null;
  switch (pastMetrics[key][5]) {
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    case 'mean':
      return total(values, 0, values.length) / values.length;
    default:
      return total(values, 0, values.length);
  }
}
function blendPast(cell, key) {
  if (!cell) return null;
  let v = 0;
  for (let i = 0; i < cell.neighbors.length; i++) {
    if (!cell.weights[i]) continue;
    const value = key ? pastValue(cell.neighbors[i], key) : cell.neighbors[i];
    if (!Number.isFinite(value)) return null;
    v += value * cell.weights[i];
  }
  return v;
}
// Every tile uses the selected point's midnight boundaries, including on
// opposite sides of a time-zone border. Only reduce the columns requested.
function pastDaily(row, days) {
  const h = row.hourly;
  return days.map((d) => {
    const count = d.hours.length;
    if (!count) return null;
    const start = sampleAt(row, d.hours[0].t);
    if (start < 0 || start + count >= h.time.length) return null;
    const day = {};
    if (h.temperature_2m) {
      const temps = h.temperature_2m.slice(start, start + count);
      const valid = temps.every(Number.isFinite);
      day.temp = valid ? total(temps, 0, count) / count : null;
      day.low = valid ? Math.min(...temps) : null;
      day.high = valid ? Math.max(...temps) : null;
    }
    if (h.precipitation) day.precip = total(h.precipitation, start + 1, count);
    if (h.snowfall) day.snow = total(h.snowfall, start + 1, count);
    if (h.wind_gusts_10m) {
      const gusts = h.wind_gusts_10m.slice(start + 1, start + count + 1);
      day.gust = gusts.every(Number.isFinite) ? Math.max(...gusts) : null;
    }
    return day;
  });
}
async function requestPast(points, signal, state, label, fields) {
  const columns = {temp:'temperature_2m', low:'temperature_2m', high:'temperature_2m',
    precip:'precipitation', snow:'snowfall', gust:'wind_gusts_10m'};
  const rows = await fetchHourly(
    points,
    signal,
    [...new Set(fields.map(id => columns[id]))].join(','),
    32,
    1,
    null,
    'GMT',
    label,
    state.model,
  );
  return rows.map((row) => row && pastDaily(row, state.days));
}
function pastKey(state, ll) {
  return [state.model.id, state.zone, state.days.at(-1).key, ...ll.map((v) => v.toFixed(4))].join('/');
}
function historyGroup(state) {
  return 'history-grid-v1/' + modelKey(state.zone + '/' + state.days.at(-1).key, state.model);
}
function historySamples(points, signal, state, onMap, force = false, detail = false, preview) {
  const label = detail ? 'History detail' : onMap ? 'History map' : 'History pin';
  return weatherCache.read(points, {
    // Different local midnight boundaries must not share daily summaries.
    group: historyGroup(state),
    fields: onMap ? gridFields(state) : Object.keys(pastMetrics),
    signal,
    force,
    batchSize: 10,
    preview,
    mapLabel: onMap ? label : null,
    load: (batch, inner, jobs, missing) => requestPast(batch, inner, state, label, missing),
  });
}
async function loadPastGrid(seq, force) {
  const state = pastMap,
    bounds = box(),
    plan = gridPlan(bounds, state.model);
  if (state.grid && !gridIncludes(state.grid, gridFields(state))) state.grid = null;
  if (!plan) {
    state.grid = null;
    gridNote = 'Outside ' + state.model.name + ' coverage';
    drawField();
    activity();
    return;
  }
  if (
    !force &&
    covers(state.grid, bounds) &&
    state.grid.step === plan.step &&
    Date.now() - state.grid.at < weatherCache.ageLimit(historyGroup(state)) &&
    !state.grid.partial
  ) {
    gridNote = '';
    weatherCache.reuse('History map', state.grid.nodes.length);
    gridRequest = new AbortController();
    return gridDetail.refine(plan, bounds, gridRequest.signal);
  }
  if (!covers(state.grid, bounds) || state.grid.step !== plan.step) state.grid = null;
  const { controller, close } = boundedRequest();
  gridRequest = controller;
  gridNote = 'Loading weather history…';
  $('pastRetry').hidden = true;
  drawField();
  try {
    const { rows: nodes, at } = await historySamples(plan.points, controller.signal, state, true, force,
      false, state.grid ? null : gridPreview(plan, seq, state));
    if (seq !== gridSeq || state !== pastMap) return;
    const partial = nodes.includes(null);
    if (nodes.some(Boolean)) state.grid = surfaceFor(plan, nodes, partial, at);
    if (!state.grid) {
      const fallback = await gridDetail.cachedSurface(plan, controller.signal, state);
      if (seq !== gridSeq || state !== pastMap) return;
      state.grid = fallback;
    }
    gridNote = partial ? (state.grid ? 'Some history samples unavailable' : 'History layer unavailable') : '';
    if (!state.grid) stopPastPlay();
    $('pastRetry').hidden = !partial;
    if (state.grid) gridDetail.refine(plan, bounds, controller.signal);
    else {
      drawField();
      renderInspection();
    }
  } catch {
    if (seq !== gridSeq || state !== pastMap) return;
    gridNote = 'History layer unavailable · Check API diagnostics';
    $('pastRetry').hidden = false;
    drawField();
  } finally {
    close();
  }
}
async function resolvePastPin(target) {
  const state = pastMap,
    ll = target.latlng.wrap(),
    coords = [ll.lat, ll.lng],
    key = pastKey(state, coords);
  if (!state.model.covers(coords)) {
    target.failed = true;
    return;
  }
  if (key === state.originalKey) {
    target.past = state.days;
    return;
  }
  const { controller, close } = boundedRequest();
  hoverRequest = controller;
  try {
    const {
      rows: [row],
    } = await historySamples([coords], controller.signal, state, false);
    if (inspection !== target || pastMap !== state) return;
    target.past = row;
    if (!movingMap) drawField();
  } catch {
    target.failed = true;
  } finally {
    close();
    if (hoverRequest === controller) hoverRequest = null;
    if (inspection === target) renderInspection();
  }
}
function renderPastInspection(panel, cursor, size) {
  const { latlng, pinned, past, failed } = inspection;
  const { grid, metric } = pastMap;
  const ll = latlng.wrap();
  let cell;
  if (grid && !past) {
    const [x, y] = world(latlng);
    if (inModelDomain(grid, x, y)) cell = gridDetail.lookup(x, y, true) || surfaceCell(grid, x, y);
  }
  $('readCoords').textContent = locationLabel([null, null, ll.lat, ll.lng]);
  const keys = [metric, ...Object.keys(pastMetrics).filter((k) => k !== metric)];
  $('readMetrics').replaceChildren(
    ...keys.map((k) => {
      const line = document.createElement('div'),
        label = document.createElement('span'),
        value = document.createElement('strong');
      label.textContent = pastMetrics[k][0];
      value.textContent = val(past ? pastValue(past, k) : blendPast(cell, k), pastMetrics[k][1], 1);
      line.append(label, value);
      return line;
    }),
  );
  const source = past
    ? 'Point estimate'
    : pinned && !failed
      ? 'Loading point…'
      : cell
        ? 'Grid estimate'
        : gridNote || 'No data';
  $('readSource').textContent = pastMap.model.name + ' · ' + source + ' · ' + $('pastStamp').textContent;
  $('readClose').hidden = !pinned;
  panel.hidden = false;
  positionInspection(panel, cursor, size);
}

function renderPastLayers() {
  layerHelp.hide();
  $('layersTitle').textContent = 'History layers';
  livePanel.render();
  renderLayerGroups();
  $('stack').hidden = true;
  const rows = $('layerRows');
  rows.replaceChildren();
  for (const [key, [name, , symbol]] of Object.entries(pastMetrics)) {
    const row = document.createElement('div'),
      button = document.createElement('button');
    const selected = pastMap.metric === key;
    row.className = 'layer-row' + (selected ? ' current-layer' : '');
    button.innerHTML = icon(symbol) + name + (selected ? icon('check') : '');
    button.setAttribute('aria-pressed', String(selected));
    button.onclick = () => {
      pastMap.metric = key;
      renderPastLayers();
      loadGrid();
      renderInspection();
      if (smallScreen.matches) setPane('layers', false);
    };
    row.append(button);
    layerHelp.attach(row, key, true);
    rows.append(row);
  }
  const row = document.createElement('div'), label = document.createElement('button'),
    toggle = document.createElement('button');
  row.className = 'layer-row';
  label.innerHTML = icon(icons.contours) + layerLabel('contours');
  label.setAttribute('aria-pressed',String(active.has('contours')));
  syncLayerToggle(toggle,'contours',active.has('contours'));
  label.onclick = toggle.onclick = toggleContours;
  row.append(label,toggle);
  layerHelp.attach(row,'contours');
  rows.append(row);
  renderPastLegend();
}
function renderPastLegend() {
  const { label, unit, stops, palette, cumulative } = pastStyle();
  document.querySelector('.layer-settings').hidden = false;
  $('smallLegend').hidden = !$('layersPane').hidden;
  $('legendName').textContent = label + ' · ' + unit;
  $('motion').hidden = true;
  $('periods').hidden = true;
  $('opacity').value = pastMap.alpha * 100;
  $('alpha').textContent = Math.round(pastMap.alpha * 100) + '%';
  $('layerNote').textContent =
    (cumulative
      ? pastMap.all
        ? pastMap.length + '-day total'
        : 'Daily total'
      : pastMap.all
        ? pastMap.length + '-day period'
        : 'Daily value') + ' · Tap for a point estimate.';
  const fraction = (v) => (v - stops[0]) / (stops.at(-1) - stops[0]);
  $('ramp').style.background =
    'linear-gradient(to right,' +
    palette.map((c, i) => 'rgb(' + c.join(',') + ') ' + fraction(stops[i]) * 100 + '%').join(',') +
    ')';
  $('ticks').replaceChildren(
    ...[0, 0.5, 1].map((f) => {
      const span = document.createElement('span');
      span.textContent = fmt(stops[0] + f * (stops.at(-1) - stops[0]), 1) + (f === 1 ? '+' : '');
      return span;
    }),
  );
  $('smallLegend').replaceChildren(
    ...['legendName', 'ramp', 'ticks'].map((id) => {
      const el = $(id).cloneNode(true);
      el.removeAttribute('id');
      el.className = id;
      return el;
    }),
  );
}
function paintPastTime() {
  const { index, days, length, all, zone } = pastMap;
  const start = days.length - length;
  const d = days[index];
  $('pastStamp').textContent = all ? days[start].date + ' – ' + days.at(-1).date : d.name + ' ' + d.date;
  $('phonePast').textContent = $('pastStamp').textContent;
  $('pastZone').textContent = pastMap.model.name + ' · ' + zone.replaceAll('_', ' ');
  $('pastAll').setAttribute('aria-pressed', String(all));
  $('pastScrub').value = index - start;
  $('pastScrub').setAttribute('aria-valuetext', $('pastStamp').textContent);
  $('pastScrub').style.setProperty('--pos', ((index - start) / (length - 1)) * 100 + '%');
  $('pastTimeline').classList.toggle('whole-period', all);
  for (const b of $('pastDates').children)
    b.setAttribute('aria-pressed', String(!all && +b.dataset.index === index));
  const rail = $('pastDates'),
    selected = rail.children[index - start];
  if (!all && selected && rail.scrollWidth > rail.clientWidth) {
    const pos = selected.getBoundingClientRect().left - rail.getBoundingClientRect().left;
    if (pos < 0 || pos + selected.offsetWidth > rail.clientWidth)
      rail.scrollLeft += pos - (rail.clientWidth - selected.offsetWidth) / 2;
  }
  renderPastLegend();
  drawField();
  renderInspection();
}
function setPastPeriod(length, index) {
  stopPastPlay();
  const { days } = pastMap;
  pastMap.length = length;
  pastMap.all = index == null;
  pastMap.index = index ?? days.length - 1;
  $('pastScrub').max = length - 1;
  for (const b of $('pastPeriod').children)
    b.setAttribute('aria-pressed', String(+b.dataset.length === length));
  const buttons = days.slice(-length).map((d, i) => {
    const b = document.createElement('button');
    const idx = days.length - length + i;
    b.dataset.index = idx;
    b.textContent = d.date.split(' ')[0];
    b.title = d.name + ' ' + d.date;
    b.setAttribute('aria-label', b.title);
    b.onclick = () => choosePastDate(idx);
    return b;
  });
  $('pastDates').replaceChildren(...buttons);
  $('pastDates').scrollLeft = $('pastDates').scrollWidth;
  paintPastTime();
}
function choosePastDate(index) {
  stopPastPlay();
  pastMap.index = index;
  pastMap.all = false;
  paintPastTime();
}
function stopPastPlay() {
  if (!pastMap) return;
  cancelAnimationFrame(pastMap.seek);
  clearInterval(pastMap.timer);
  pastMap.timer = null;
  $('pastPlay').innerHTML = icon('play');
  $('pastPlay').setAttribute('aria-label', 'Play history');
}
function openPastMap() {
  if (!historyData || pastMap) return;
  stop();
  closeInspection();
  toggleHistory(false);
  cancelGrid();
  clearTimeout(reloadTimer);
  gridNote = '';
  const days = historyData.days;
  pastMap = {
    model: currentModel,
    zone: historyData.zone,
    days,
    metric: historyMetric,
    alpha: 0.57,
    length: historyLength,
    all: !historyDay,
    index: historyDay ? days.indexOf(historyDay) : days.length - 1,
    grid: null,
    timer: null,
    priorLayersOpen: !$('layersPane').hidden,
    terrain: [...active].filter((k) => k !== 'contours' && groups.terrain.includes(k)),
  };
  // A tap on the original pin should reproduce the table without another request.
  pastMap.originalKey = pastKey(pastMap, [place[2], place[3]]);
  // Avoid mixing historical colours with slope or aspect on entry.
  pastMap.terrain.forEach((k) => active.delete(k));
  imageryMap.sync();
  $('ticks').classList.remove('jma-ticks');
  $('atlas').classList.add('past-map');
  modelChooser.sync();
  $('historyToggle').setAttribute('aria-label', 'Point history');
  $('historyToggle').title = 'Point history';
  $('pastExit').hidden = $('pastTimeline').hidden = false;
  $('forecastTimeline').hidden = true;
  setPane('layers', !smallScreen.matches);
  renderPastLayers();
  setPastPeriod(historyLength, historyDay ? days.indexOf(historyDay) : null);
  syncTerrain();
  loadGrid();
}
function exitPastMap() {
  if (!pastMap) return;
  stopPastPlay();
  cancelGrid();
  clearTimeout(reloadTimer);
  closeInspection();
  const previous = pastMap;
  historyLength = previous.length;
  for (const b of $('historyPeriod').children)
    b.setAttribute('aria-pressed', String(+b.dataset.period === historyLength));
  if (['snow', 'precip'].includes(previous.metric)) historyMetric = previous.metric;
  $('historyRainKey').setAttribute('aria-pressed', String(historyMetric === 'precip'));
  $('historySnowKey').setAttribute('aria-pressed', String(historyMetric === 'snow'));
  pastMap = null;
  previous.terrain.forEach((k) => active.add(k));
  $('atlas').classList.remove('past-map');
  modelChooser.sync();
  $('historyToggle').setAttribute('aria-label', 'Weather history');
  $('historyToggle').title = 'Weather history';
  $('pastExit').hidden = $('pastTimeline').hidden = $('pastRetry').hidden = true;
  $('forecastTimeline').hidden = false;
  $('layersTitle').textContent = 'Map layers';
  imageryMap.sync();
  gridNote = '';
  setPane('layers', !smallScreen.matches && previous.priorLayersOpen);
  renderLayers();
  syncTerrain();
  loadGrid();
}
$('historyMap').onclick = openPastMap;
$('pastExit').onclick = exitPastMap;
$('pastRetry').onclick = () => loadGrid();
$('pastScrub').oninput = (e) => {
  if (pastMap.timer) stopPastPlay();
  cancelAnimationFrame(pastMap.seek);
  pastMap.index = pastMap.days.length - pastMap.length + +e.target.value;
  pastMap.all = false;
  pastMap.seek = requestAnimationFrame(paintPastTime);
};
$('pastScrub').onclick = () => {
  if (pastMap.all) choosePastDate(pastMap.days.length - pastMap.length + +$('pastScrub').value);
};
$('pastAll').onclick = () => {
  stopPastPlay();
  pastMap.all = !pastMap.all;
  paintPastTime();
};
for (const b of $('pastPeriod').children) b.onclick = () => setPastPeriod(+b.dataset.length, null);
$('pastPlay').onclick = () => {
  if (pastMap.timer) return stopPastPlay();
  const last = pastMap.days.length - 1;
  if (pastMap.all || pastMap.index === last) pastMap.index = last + 1 - pastMap.length;
  pastMap.all = false;
  paintPastTime();
  $('pastPlay').innerHTML = icon('pause');
  $('pastPlay').setAttribute('aria-label', 'Pause history');
  pastMap.timer = setInterval(() => {
    if (!pastMap || !pastMap.grid || movingMap) return;
    pastMap.index++;
    paintPastTime();
    if (pastMap.index === last) stopPastPlay();
  }, 1050);
};
