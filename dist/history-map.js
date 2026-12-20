'use strict';
// The period map shares controls and rendering. History uses daily rows,
// while forecast periods always reuse the normal hourly forecast grid.
let pastMap = null;
const historyMode = (state) => !!state && !state.forecast;
const mapSurface = () => historyMode(pastMap) ? pastMap.grid : grid;
const periodFields = {
  temp: 'temperature_2m', low: 'temperature_2m', high: 'temperature_2m',
  precip: 'precipitation', snow: 'snowfall', gust: 'wind_gusts_10m',
};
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
// The selected point fixes the UTC boundaries for every sample. Temperature
// is instantaneous. Snow, water and gusts belong to the hour ending at t+1.
function forecastSpan(state, key) {
  const first = state.all ? state.days[0] : state.days[state.index];
  const last = state.all ? state.days.at(-1) : first;
  const interval = periodFields[key] !== 'temperature_2m';
  const start = (state.hourly ? state.stamp : first.start) + (interval ? 3600 : 0);
  const end = state.hourly ? start : last.end + (interval ? 3600 : 0);
  return { start, end: Math.min(end, state.through) };
}
function forecastPeriodValue(row, key, state) {
  const values = row?.hourly?.[periodFields[key]];
  if (!values) return null;
  const {start, end} = forecastSpan(state, key);
  const first = sampleAt(row, start), count = (end - start) / 3600 + 1;
  if (first < 0 || count < 1 || !Number.isInteger(count) || first + count > values.length) return null;
  const kind = pastMetrics[key][5];
  let result = kind === 'max' ? -Infinity : kind === 'min' ? Infinity : 0;
  let day = 0, daySum = 0, dayHours = 0;
  for (let i = 0; i < count; i++) {
    const value = values[first + i], t = start + i * 3600;
    if (row.hourly.time[first + i] !== t || !Number.isFinite(value)) return null;
    if (kind === 'min') result = Math.min(result, value);
    else if (kind === 'max') result = Math.max(result, value);
    else if (kind === 'sum') result += value;
    else {
      // As in the table, every local day contributes one mean, even at DST.
      daySum += value;
      dayHours++;
      if (i === count - 1 || (state.all && t === state.days[day].end)) {
        result += daySum / dayHours;
        day++;
        daySum = dayHours = 0;
      }
    }
  }
  return kind === 'mean' ? result / day : result;
}
function forecastPeriodTitle(state) {
  const d = state.days[state.index];
  const time = t => clock(t, state.zone, {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  if (state.hourly) {
    const repeated = d.hours.length > 24 && d.hours.some(({t}) => t !== state.stamp && time(t) === time(state.stamp));
    const label = repeated ? clock(state.stamp, state.zone, {hour:'2-digit', minute:'2-digit', timeZoneName:'short'}) : time(state.stamp);
    return d.date + ' · ' + label;
  }
  const last = state.all ? state.days.at(-1) : d;
  const title = state.all && state.days.length > 1 ? state.days[0].date + ' – ' + last.date : d.name + ' ' + d.date;
  return title + (last.partial || state.through < last.end + 3600 ? ' · to ' + time(state.through) : '');
}
function periodLabel(key, state = pastMap) {
  return state.hourly && periodFields[key] === 'temperature_2m' ? 'Temperature' : pastMetrics[key][0];
}
function pastStyle() {
  const [, unit, , scale, colors, kind] = pastMetrics[pastMap.metric];
  const cumulative = kind === 'sum';
  const multiplier = !cumulative ? 1 : pastMap.hourly ? 0.2 :
    pastMap.all ? Math.ceil(pastMap.length / 3) : 1;
  return {
    label: periodLabel(pastMap.metric),
    unit,
    stops: (scale || pastMetrics.temp[3]).map((v) => v * multiplier),
    palette: (colors || pastMetrics.temp[4]).map(rgb),
    cumulative,
  };
}
function pastValue(row, key) {
  if (!row) return null;
  if (pastMap.forecast) return forecastPeriodValue(row, key, pastMap);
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
  const rows = await fetchHourly(
    points,
    signal,
    [...new Set(fields.map(id => periodFields[id]))].join(','),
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
  const { latlng, pinned, failed } = inspection;
  const past = pastMap.forecast ? (pinned ? point : null) : inspection.past;
  const grid = mapSurface(), { metric } = pastMap;
  const ll = latlng.wrap();
  let cell;
  if (grid && !past) {
    const [x, y] = world(latlng);
    if (inModelDomain(grid, x, y)) cell = gridDetail.lookup(x, y, true) || surfaceCell(grid, x, y);
  }
  $('readCoords').textContent = locationLabel([null, null, ll.lat, ll.lng]);
  const keys = [metric, ...Object.keys(pastMetrics).filter((k) =>
    k !== metric && (!pastMap.hourly || !['low', 'high'].includes(k)))];
  updateReadings(keys.map(k=>[periodLabel(k),
    val(past ? pastValue(past,k) : blendPast(cell,k),pastMetrics[k][1],1)]));
  const source = past
    ? pastMap.forecast ? (point.estimated ? 'Map estimate' : 'Point forecast') : 'Point estimate'
    : pinned && !failed && (!pastMap.forecast || pointNote.startsWith('Loading'))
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
  $('layersTitle').textContent = pastMap.forecast ? 'Forecast layers' : 'History layers';
  livePanel.render();
  renderLayerGroups();
  $('stack').hidden = true;
  const rows = $('layerRows');
  rows.replaceChildren();
  for (const [key, [, , symbol]] of Object.entries(pastMetrics)) {
    if (pastMap.hourly && ['low', 'high'].includes(key)) continue;
    const name = periodLabel(key);
    const row = document.createElement('div'),
      button = document.createElement('button');
    const selected = pastMap.metric === key;
    row.className = 'layer-row' + (selected ? ' current-layer' : '');
    button.innerHTML = icon(symbol) + name + (selected ? icon('check') : '');
    button.setAttribute('aria-pressed', String(selected));
    button.onclick = () => {
      const sameField = pastMap.forecast && periodFields[pastMap.metric] === periodFields[key];
      pastMap.metric = key;
      renderPastLayers();
      if (pastMap.forecast) paintPastTime();
      if (!sameField) loadGrid();
      renderInspection();
      if (smallScreen.matches) setPane('layers', false);
    };
    row.append(button);
    if (pastMap.hourly) {
      const help = periodFields[key] === 'temperature_2m' ? 'Air temperature at the selected time.' :
        name + ' for the hour starting at the selected time.';
      layerHelp.attachHelp(row, name, help, layerSupport.reason(key));
    } else layerHelp.attach(row, key, true);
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
  $('layerNote').textContent = pastMap.forecast
    ? (layerSupport.reason(pastMap.metric) || (pastMap.hourly ? 'Selected hour' :
        pastMap.all ? 'Full forecast period' : 'Selected local day') + ' · Tap for a point estimate.')
    : (cumulative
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
  if (pastMap.forecast) {
    pastMap.stamp = forecastDayTime(d, pastMap.stamp, zone);
    $('forecastStep').textContent = pastMap.hourly ? 'Daily' : 'Hourly';
    $('pastStamp').textContent = forecastPeriodTitle(pastMap);
  } else $('pastStamp').textContent = all ? days[start].date + ' – ' + days.at(-1).date : d.name + ' ' + d.date;
  $('phonePast').textContent = $('pastStamp').textContent;
  $('pastZone').textContent = pastMap.model.name + ' · ' + zone.replaceAll('_', ' ');
  $('pastAll').setAttribute('aria-pressed', String(all));
  const scrub = $('pastScrub');
  scrub.max = pastMap.hourly ? (days.at(-1).end - days[0].start) / 3600 : length - 1;
  scrub.value = pastMap.hourly ? (pastMap.stamp - days[0].start) / 3600 : index - start;
  scrub.setAttribute('aria-label', pastMap.forecast ? (pastMap.hourly ? 'Forecast hour' : 'Forecast day') : 'History day');
  scrub.setAttribute('aria-valuetext', $('pastStamp').textContent);
  scrub.style.setProperty('--pos', (+scrub.value / Math.max(1, +scrub.max)) * 100 + '%');
  $('pastPlay').disabled = +scrub.max < 1;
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
  pastMap.index = index ?? (pastMap.forecast ? pastMap.index : days.length - 1);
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
  $('pastPlay').setAttribute('aria-label', pastMap.forecast ? 'Play forecast period' : 'Play history');
}
function openPastMap() {
  if (!historyData || pastMap) return;
  toggleHistory(false);
  const days = historyData.days;
  enterPeriodMap({
    model: currentModel, zone: historyData.zone, days, metric: historyMetric, length: historyLength,
    all: !historyDay, index: historyDay ? days.indexOf(historyDay) : days.length - 1, grid: null,
  });
}
function openForecastMap() {
  if (!point || !days.length || pastMap) return;
  const state = weekSelection();
  toggleWeek(false);
  enterPeriodMap({...state, length: days.length});
}
function enterPeriodMap(state) {
  stop();
  closeInspection();
  cancelGrid();
  clearTimeout(reloadTimer);
  gridNote = '';
  pastMap = {
    ...state, alpha: 0.57, timer: null,
    priorLayersOpen: !$('layersPane').hidden,
    terrain: [...active].filter((k) => k !== 'contours' && groups.terrain.includes(k)),
  };
  if (!state.forecast) pastMap.originalKey = pastKey(pastMap, [place[2], place[3]]);
  $('pastExit').querySelector('span').textContent = state.forecast ? 'Back' : 'Forecast';
  $('pastExit').title = state.forecast ? 'Return to the hourly forecast map' : 'Return to the forecast';
  $('pastExit').setAttribute('aria-label', $('pastExit').title);
  $('pastPeriod').hidden = !!state.forecast;
  $('forecastStep').hidden = !state.forecast;
  $('pastTimeline').setAttribute('aria-label', state.forecast ? 'Forecast period timeline' : 'Weather history timeline');
  // Avoid mixing period colours with slope or aspect on entry.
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
  setPastPeriod(state.length, state.all ? null : state.index);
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
  if (previous.forecast) {
    const next = Math.round((previous.stamp - hour) / 3600);
    if (days.length) offset = Math.min(+$('time').max, Math.max(+$('time').min, next));
  } else {
    historyLength = previous.length;
    for (const b of $('historyPeriod').children)
      b.setAttribute('aria-pressed', String(+b.dataset.period === historyLength));
    if (['snow', 'precip'].includes(previous.metric)) historyMetric = previous.metric;
    $('historyRainKey').setAttribute('aria-pressed', String(historyMetric === 'precip'));
    $('historySnowKey').setAttribute('aria-pressed', String(historyMetric === 'snow'));
  }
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
  if (previous.forecast) show();
  loadGrid();
}
for (const key of ['snow', 'precip', 'temp', 'low', 'high', 'gust'])
  $('weekLayer').add(new Option(pastMetrics[key][0], key));
$('weekMap').onclick = openForecastMap;
$('historyMap').onclick = openPastMap;
$('pastExit').onclick = exitPastMap;
$('pastRetry').onclick = () => loadGrid();
$('pastScrub').oninput = (e) => {
  if (pastMap.timer) stopPastPlay();
  cancelAnimationFrame(pastMap.seek);
  if (pastMap.hourly) selectForecastHour(+e.target.value);
  else pastMap.index = pastMap.days.length - pastMap.length + +e.target.value;
  pastMap.all = false;
  pastMap.seek = requestAnimationFrame(paintPastTime);
};
$('pastScrub').onclick = () => {
  if (pastMap.all) choosePastDate(pastMap.days.length - pastMap.length + +$('pastScrub').value);
};
function selectForecastHour(hourIndex) {
  pastMap.stamp = pastMap.days[0].start + hourIndex * 3600;
  pastMap.index = pastMap.days.findIndex(day => pastMap.stamp <= day.end);
}
$('forecastStep').onclick = () => {
  stopPastPlay();
  pastMap.all = false;
  pastMap.hourly = !pastMap.hourly;
  if (pastMap.hourly && ['low','high'].includes(pastMap.metric)) pastMap.metric = 'temp';
  renderPastLayers();
  paintPastTime();
};
$('pastAll').onclick = () => {
  stopPastPlay();
  if (pastMap.hourly) {
    pastMap.hourly = false;
    renderPastLayers();
  }
  pastMap.all = !pastMap.all;
  paintPastTime();
};
for (const b of $('pastPeriod').children) b.onclick = () => setPastPeriod(+b.dataset.length, null);
$('pastPlay').onclick = () => {
  if (pastMap.timer) return stopPastPlay();
  const last = +$('pastScrub').max;
  let position = +$('pastScrub').value;
  const seek = () => {
    if (pastMap.hourly) selectForecastHour(position);
    else pastMap.index = pastMap.days.length - pastMap.length + position;
    pastMap.all = false;
    paintPastTime();
  };
  if (pastMap.all || position === last) position = 0;
  seek();
  $('pastPlay').innerHTML = icon('pause');
  $('pastPlay').setAttribute('aria-label', pastMap.forecast ? 'Pause forecast period' : 'Pause history');
  pastMap.timer = setInterval(() => {
    if (!pastMap || !mapSurface() || movingMap) return;
    position++;
    seek();
    if (position === last) stopPastPlay();
  }, 1050);
};
