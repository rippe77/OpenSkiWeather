'use strict';
const bulletins = [
  ['Mont Blanc bulletin', 'https://en.chamonix.com/bulletin-avalanche'],
  ['Norwegian avalanche warnings', 'https://www.varsom.no/en/avalanches/warnings/'],
  ['Avalanche Canada forecast map', 'https://avalanche.ca/map'],
  ['Niseko Avalanche Information', 'https://www.niseko.ne.jp/en/niseko-avalanche-report/'],
  ['Finnish avalanche forecast', 'https://en.ilmatieteenlaitos.fi/avalanche-forecast'],
  ['Bariloche avalanche bulletin', 'https://www.avalanchas.com.ar/'],
  ['New Zealand avalanche advisory', 'https://www.avalanche.net.nz/'],
  ['Salt Lake avalanche forecast', 'https://utahavalanchecenter.org/forecast/salt-lake'],
];
function svg(tag, attrs, parent) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.append(e);
  return e;
}
let days = [],
  animationTimer = 0,
  forecastSeek = 0,
  levels = [],
  levelRequest,
  levelSeq = 0,
  levelKey = '',
  levelsAt = 0,
  levelPlace = '',
  levelNote = '';
function weatherSymbol(c) {
  if (c == null) return 'cloud-off';
  return c === 0
    ? 'sun'
    : c <= 2
      ? 'cloud-sun'
      : c === 3
        ? 'cloud'
        : c <= 48
          ? 'cloud-fog'
          : c <= 57
            ? 'cloud-drizzle'
            : c <= 67
              ? 'cloud-rain'
              : c <= 77
                ? 'cloud-snow'
                : c <= 82
                  ? 'cloud-rain'
                  : c <= 86
                    ? 'cloud-snow'
                    : 'cloud-lightning';
}
function updateBulletin(p) {
  const item = bulletins[presets.indexOf(p)] || (typeof regionalBulletins !== 'undefined' && regionalBulletins.link(p.slice(2))),
    link = $('bulletinLink');
  link.textContent = item ? item[0] : 'Avalanche bulletins';
  link.href = item ? item[1] : '#sources';
  link.target = item ? '_blank' : '_self';
  link.onclick = item
    ? null
    : (e) => {
        e.preventDefault();
        $('about').showModal();
      };
}
function localDate(stamp) {
  return clock(stamp, point?.timezone, { month: 'short', day: 'numeric' });
}
function averageRange(h, field, idxs) {
  const values = idxs.map((i) => h[field]?.[i]).filter(Number.isFinite);
  return values.length ? [Math.min(...values), Math.max(...values)] : [null, null];
}
function buildDays() {
  days = [];
  if (!point) return;
  const h = point.hourly,
    zone = point.timezone;
  const dayId = historyDate(zone);
  const today = dayId(hour);
  let current;
  const limit = forecastLimit(point);
  for (let i = 0; i <= limit; i++) {
    const t = h.time[i],
      key = dayId(t);
    if (offlinePack && t >= offlinePack.end) break;
    if (!current && key !== today) continue;
    if (current?.key !== key) {
      if (days.length === 7) break;
      current = {
        key,
        start: t,
        indices: [],
        date: localDate(t),
        name: clock(t, zone, { weekday: 'short' }),
      };
      days.push(current);
    }
    current.indices.push(i);
  }
  for (const d of days) {
    const indices = d.indices;
    d.end = h.time[indices.at(-1)];
    d.partial = dayId(d.start - 3600) === d.key || dayId(d.end + 3600) === d.key;
    // Open-Meteo stamps each accumulation at the end of the interval. Use
    // the same local hours for the cards, plot and daily totals as History.
    d.hours = indices.map((i) => {
      const t = h.time[i];
      const next = i + 1 <= limit && h.time[i + 1] === t + 3600;
      return {
        t,
        temp: h.temperature_2m[i],
        snow: next ? h.snowfall?.[i + 1] : null,
        precip: next ? h.precipitation?.[i + 1] : null,
        gust: next ? h.wind_gusts_10m?.[i + 1] : null,
        code: h.weather_code?.[i],
        wind: h.wind_speed_10m?.[i],
      };
    });
    const sum = (field) => d.partial ? null : total(d.hours.map((r) => r[field]), 0, indices.length);
    d.snow = sum('snow');
    d.precip = sum('precip');
    const temps = sum('temp');
    d.temp = temps == null ? null : temps / indices.length;
    [d.low, d.high] = averageRange(h, 'temperature_2m', indices);
    const gusts = d.hours.map((r) => r.gust);
    d.gust = gusts.every(Number.isFinite) ? Math.max(...gusts) : null;
    d.code = averageRange(h, 'weather_code', indices)[1];
    const noon = indices.find((i) => clock(h.time[i], zone, { hour: '2-digit', hourCycle: 'h23' }) === '12');
    d.freeze = h.freezing_level_height?.[noon] ?? null;
  }
}
function selectedDay() {
  return Math.max(
    0,
    days.findIndex((d) => stampTime() >= d.start && stampTime() < d.end + 3600),
  );
}
function forecastDayTime(day, stamp, zone) {
  // Keep the local clock across 23/25-hour days. For a skipped time,
  // use the next available hour. A short model run ends at its last sample.
  if (stamp >= day.start && stamp <= day.end) return stamp;
  const local = (t) => clock(t, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const target = local(stamp);
  return day.hours.find(({ t }) => local(t) >= target)?.t ?? day.end;
}
function chooseDay(idx) {
  if (days[idx]) chooseTime(forecastDayTime(days[idx], stampTime(), point.timezone));
}
function chooseTime(t) {
  imageryMap.exit();
  stop();
  offset = Math.round((t - hour) / 3600);
  show();
}
function pointChanged() {
  buildDays();
  const key = pointKeyFor(place);
  if (levelPlace !== key) {
    levelSeq++;
    levelRequest?.abort();
    levels = [];
    levelKey = '';
    levelNote = '';
    levelPlace = '';
    if (point) {
      const z = Math.max(1, Math.min(8999, Math.round(point.elevation || 0)));
      const delta = Math.min(900, Math.max(250, Math.round((z * 0.4) / 100) * 100));
      $('lower').value = Math.max(0, z - delta);
      $('mid').value = z;
      $('upper').value = Math.min(9000, z + delta);
      levelPlace = key;
    }
  }
  if (!$('heights').hidden && point) loadLevels();
  $('time').disabled = $('play').disabled = $('now').disabled = !days.length;
  if (!days.length) stop();
  if (days.length) {
    $('time').min = Math.round((days[0].start - hour) / 3600);
    $('time').max = Math.round((days.at(-1).end - hour) / 3600);
    offset = Math.min(+$('time').max, Math.max(+$('time').min, offset));
  }
  $('days').style.gridTemplateColumns = 'repeat(' + Math.max(1, days.length) + ',1fr)';
  const heading = days.length >= 7 ? '7-day forecast' : 'Forecast';
  $('weekToggle').querySelector('span').textContent = heading;
  $('weekToggle').setAttribute('aria-label', heading);
  $('week').querySelector('h2').textContent = heading;
  $('week').setAttribute('aria-label', heading);
  modelChooser.sync();
  $('days').replaceChildren(
    ...days.map((d, i) => {
      const btn = document.createElement('button');
      btn.className = 'day';
      btn.innerHTML =
        '<span>' +
        (i ? d.name + ' ' + d.date.split(' ')[0] : 'Today') +
        '</span><span>' +
        (d.partial
          ? 'To ' + clock(d.end, point.timezone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
          : icon('snowflake') + val(d.snow, 'cm', 1)) +
        '</span>';
      btn.title =
        d.name + ' ' + d.date + ' · ' + (d.partial ? 'Partial day' : val(d.snow, 'cm', 1) + ' snowfall');
      btn.onclick = () => {
        if (!$('week').hidden) weekScope = 'day';
        chooseDay(i);
      };
      return btn;
    }),
  );
  if (!$('week').hidden) renderWeek();
  pointAnalysis.refresh();
  show();
}
function updatePlace(p, zoom = true) {
  closeInspection();
  place = p;
  const modelChanged = modelChooser.checkPlace(p);
  updateBulletin(p);
  $('name').textContent = p[0];
  $('region').textContent = p[1];
  $('coords').textContent = locationLabel(p);
  pin();
  if (zoom) viewLocation([p[2], p[3]], 11);
  rememberView();
  loadPoint();
  if (modelChanged && !movingMap) loadGrid();
  if (!$('historyPanel').hidden) loadHistory();
  $('results').hidden = true;
}
function show() {
  const stamp = stampTime(),
    tz = point?.timezone || 'UTC',
    h = point?.hourly,
    i = point ? sampleAt(point, stamp) : -1;
  const get = (k) => readValue(h, i, k);
  $('time').value = offset;
  const text = clock(stamp, tz, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  $('stamp').textContent = offlineMode && !point ? 'Saved terrain' : text;
  $('phoneTime').textContent = offlineMode && !point ? 'Saved terrain' : phoneTimeLabel(stamp, hour, tz);
  $('time').setAttribute('aria-valuetext', text);
  $('timeZone').textContent =
    (tz || 'UTC').replaceAll('_', ' ') +
    ' · ' +
    (offset === 0 ? 'Now' : (offset > 0 ? '+' : '') + offset + 'h');
  if (offlineMode)
    $('timeZone').textContent = point ? 'Saved forecast · ' + tz.replaceAll('_', ' ') : pointNote;
  $('now').classList.toggle('is-now', offset === 0);
  $('time').style.setProperty(
    '--pos',
    ((offset - $('time').min) / Math.max(1, +$('time').max - $('time').min)) * 100 + '%',
  );
  const dayIdx = selectedDay();
  Array.from($('days').children).forEach((btn, idx) =>
    btn.setAttribute('aria-pressed', String(dayIdx === idx)),
  );
  $('temp').textContent = fmt(get('temperature_2m'));
  $('condition').textContent = i >= 0 ? code(get('weather_code')) : '';
  const symbol = weatherSymbol(get('weather_code'));
  if ($('weatherIcon').dataset.symbol!==symbol) {
    $('weatherIcon').innerHTML = icon(symbol);
    $('weatherIcon').dataset.symbol = symbol;
  }
  $('coords').textContent =
    locationLabel(place) + (point ? '  ·  ' + (point.estimated ? '≈ ' : '') + val(point.elevation, 'm') : '');
  $('retryPoint').hidden =
    offlineMode ||
    (!point?.estimated && pointNote !== 'Point forecast unavailable' && pointNote !== 'Saved forecast');
  $('fresh').textContent = val(total(h?.snowfall, i - 23, 24), 'cm', 1);
  $('nextSnow').textContent = i >= 0 ? val(total(h?.snowfall, i + 1, 24), 'cm', 1) : '—';
  const wind = get('wind_speed_10m');
  const vals = [
    ['snowflake', 'Snow depth', val(get('snow_depth'), 'cm')],
    [
      'wind',
      'Wind from',
      wind == null ? '—' : val(wind, 'm/s', 1) + ' ' + compass(get('wind_direction_10m')),
    ],
    ['gauge', 'Gusts', val(get('wind_gusts_10m'), 'm/s', 1)],
    ['thermometer', 'Freezing level', val(get('freezing_level_height'), 'm')],
    ['mountain-snow', 'Snow line', val(get('snowfall_height'), 'm')],
    ['eye', 'Visibility', val(get('visibility'), 'km', 1)],
    ['cloud', 'Cloud cover', val(get('cloud_cover'), '%')],
  ];
  const metrics = $('metrics');
  for (const [idx,[id,label,value]] of vals.entries()) {
    let line = metrics.children[idx];
    if (!line || line.classList.contains('missing-value') !== (value==='—')) {
      const row = document.createElement('div'), name = document.createElement('dt');
      name.innerHTML = icon(id)+label;
      row.append(name,document.createElement('dd'));
      const metric = ['depth','wind','gust','freeze','snowline','visibility','clouds'][idx];
      layerHelp.pointTip(name,metric,label,value==='—');
      if (value==='—') row.className = 'missing-value';
      if (line) line.replaceWith(row);
      else metrics.append(row);
      line = row;
    }
    if (line.lastChild.textContent!==value) line.lastChild.textContent = value;
  }
  $('source').textContent =
    currentModel.name +
    ' · ' +
    pointNote +
    (pointAt
      ? ' ' +
        clock(pointAt / 1000, tz, {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          timeZoneName: 'short',
        })
      : '');
  if (!$('heights').hidden) renderLevels();
  if (!$('week').hidden) updateWeek();
  drawField();
  renderInspection();
}
async function loadLevels(force = false) {
  if (offlineMode || !point) return;
  const heights = ['lower', 'mid', 'upper'].map((id) => $(id).valueAsNumber);
  const seq = ++levelSeq;
  levelRequest?.abort();
  if (!(heights[0] < heights[1] && heights[1] < heights[2])) {
    levels = [];
    levelKey = '';
    levelNote = 'Enter three increasing elevations.';
    renderLevels();
    return;
  }
  const model = currentModel,
    k = pointKeyFor(place, model) + '/' + heights.join('/') + '/' + hour;
  const ll = place.slice(2, 4);
  const checking = modelRuns.check(model, [ll]);
  if (checking) {
    await checking;
    if (seq !== levelSeq) return;
  }
  if (!force && k === levelKey && levels.length && weatherCache.freshAt(forecastGroup(model), levelsAt, Date.now(), ll)) {
    renderLevels();
    return;
  }
  if (levelKey !== k || !weatherCache.displayable(forecastGroup(model), levelsAt, Date.now(), ll)) levels = [];
  levelKey = k;
  levelNote = levels.length ? 'Saved forecasts · Updating…' : 'Loading forecasts…';
  renderLevels();
  const { controller, close } = boundedRequest();
  levelRequest = controller;
  try {
    const { rows: result, at } = await weatherCache.read(
      heights.map(() => [place[2], place[3]]),
      {
        group: modelKey('elevation-v1', model) + '/' + heights.join(','),
        suffixes: heights,
        signal: controller.signal,
        force,
        valid: (r) => sampleAt(r, hour) >= 0,
        preview(rows, at) {
          if (seq !== levelSeq || (levels.length && levelsAt >= at)) return;
          levels = rows;
          levelsAt = at;
          levelNote = 'Saved forecasts · Updating…';
          renderLevels();
        },
        load: (batch, inner, jobs) =>
          request(
            batch,
            inner,
            jobs.map((j) => heights[j.i]),
            'Elevations',
            model,
          ),
      },
    );
    if (seq !== levelSeq) return;
    levels = result;
    levelsAt = at;
    levelNote = model.name + ' · ' + heights.map((z) => fmt(z) + ' m').join(' / ');
  } catch {
    if (seq === levelSeq) levelNote = levels.length ? 'Saved forecasts · Update failed' :
      'Elevation forecasts unavailable. Try updating again.';
  } finally {
    close();
    if (seq === levelSeq) renderLevels();
  }
}
function renderLevels() {
  $('levelStatus').textContent = levelNote;
  $('levelTable').replaceChildren();
  if (!levels.length || !point) return;
  const rows = levels.map((r) => {
    const i = sampleAt(r, stampTime()),
      h = r.hourly,
      v = (k) => readValue(h, i, k);
    return [
      val(r.elevation, 'm'),
      val(v('temperature_2m'), '°C', 1),
      val(v('wind_speed_10m'), 'm/s', 1),
      compass(v('wind_direction_10m')) || '—',
      val(v('wind_gusts_10m'), 'm/s', 1),
      i < 0 ? '—' : val(total(h.snowfall, i + 1, 24), 'cm', 1),
      val(v('visibility'), 'km', 1),
    ];
  });
  const labels = ['Height', 'Temp.', 'Wind', 'From', 'Gusts', 'Next 24h', 'Visibility'];
  const t = document.createElement('table');
  labels.forEach((name, i) => {
    const tr = t.insertRow();
    tr.insertCell().textContent = name;
    for (const row of rows) tr.insertCell().textContent = row[i];
  });
  $('levelTable').append(t);
  const time = document.createElement('p');
  time.className = 'sub';
  time.textContent = $('stamp').textContent + ' · ' + point.timezone.replaceAll('_', ' ');
  $('levelTable').append(time);
}
function switchDetails(heights) {
  $('overviewTab').setAttribute('aria-pressed', String(!heights));
  $('heightTab').setAttribute('aria-pressed', String(heights));
  $('overview').hidden = heights;
  $('heights').hidden = !heights;
  if (heights) loadLevels();
}
$('overviewTab').onclick = () => switchDetails(false);
$('heightTab').onclick = () => switchDetails(true);
$('heightForm').onsubmit = (e) => {
  e.preventDefault();
  loadLevels(true);
};
let weekScope = 'all', weekHourly = false, weekMetric = 'snow', weekSeries, weekChart;
function weekSelection() {
  const metric = $('weekLayer').value;
  return {
    forecast: true, model: currentModel, zone: point.timezone, days, metric,
    all: weekScope === 'all', hourly: weekScope === 'hour',
    index: selectedDay(), stamp: stampTime(),
    through: Math.min(point.hourly.time[forecastLimit(point)], offlinePack?.end ?? Infinity),
  };
}
function syncWeekSelection() {
  const layer = $('weekLayer'), hourly = weekScope === 'hour';
  if (hourly && ['low', 'high'].includes(layer.value)) layer.value = 'temp';
  for (const option of layer.options) {
    option.hidden = hourly && ['low', 'high'].includes(option.value);
    if (option.value === 'temp') option.textContent = hourly ? 'Temperature' : pastMetrics.temp[0];
  }
  const state = weekSelection();
  for (const b of $('weekScope').children)
    b.setAttribute('aria-pressed', String(b.dataset.scope === weekScope));
  const value = forecastPeriodValue(point, state.metric, state);
  const title = forecastPeriodTitle(state);
  $('weekValue').textContent = title + ' · ' + val(value, pastMetrics[state.metric][1], 1);
  const { start, end } = forecastSpan(state, state.metric);
  $('weekMap').disabled = start > end;
  $('weekMap').title = start > end ? 'No complete interval at the end of the run.' :
    'Show ' + layer.selectedOptions[0].textContent.toLowerCase() + ' · ' + title;
}
for (const button of $('weekScope').children) {
  button.onclick = () => {
    weekScope = button.dataset.scope;
    weekHourly = weekScope !== 'all';
    updateWeek();
  };
}
$('weekLayer').onchange = () => {
  const key = $('weekLayer').value;
  if (key === 'precip' || key === 'snow') {
    weekMetric = key;
    redrawWeek();
  } else syncWeekSelection();
};
function renderWeek() {
  weekSeries = weekChart = null;
  $('weekLocation').textContent = place[0] === 'Map point' ? locationLabel(place) : place[0];
  $('weekStatus').textContent = days.length ? '' : pointNote || 'Forecast unavailable';
  $('weekData').hidden = !days.length;
  $('weekMap').disabled = !days.length;
  if (!days.length) return;
  const zone = point.timezone;
  const period = {...weekSelection(), all: true, hourly: false};
  const first = days[0], last = days.at(-1);
  const partial = last.partial || period.through < last.end + 3600;
  const withYear = (t) => clock(t, zone, { day: 'numeric', month: 'short', year: 'numeric' });
  $('weekDates').textContent = first === last ? withYear(first.start) :
    (first.key.slice(0, 4) === last.key.slice(0, 4) ? first.date : withYear(first.start)) + ' – ' + withYear(last.start);
  if (partial) $('weekDates').textContent += ' · to ' +
    clock(period.through, zone, {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  $('weekTimezone').textContent = [
    zone.replaceAll('_', ' '),
    Number.isFinite(point.elevation) ? (point.estimated ? '≈ ' : '') + val(point.elevation, 'm') : '',
    point.estimated ? 'Map estimate' : pointNote === 'Saved forecast' ? pointNote : '',
  ].filter(Boolean).join(' · ');
  for (const [id, key] of [['weekMean','temp'], ['weekPrecip','precip'], ['weekSnow','snow']])
    $(id).textContent = val(forecastPeriodValue(point, key, period), pastMetrics[key][1], 1);
  $('weekNote').textContent = (partial ? '* Full period includes the available hours of the last day. ' : '') +
    'Precipitation includes the water equivalent of snow.';
  renderWeatherRows($('weekRows'), days, (day, index) => {
    weekHourly = !weekHourly || day !== days[selectedDay()];
    weekScope = weekHourly ? 'day' : 'all';
    chooseDay(index);
    const panel = $('week');
    panel.scrollTop = panel.clientHeight < 460 ? panel.querySelector('.history-plot-head').offsetTop - 8 : 0;
  });
}
function renderForecastHours(day) {
  const zone = point.timezone;
  const time = (t) => clock(t, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  $('hourly').replaceChildren(...day.hours.map(({ t, temp, snow, wind, code: condition }) => {
    const b = document.createElement('button');
    b.onclick = () => {
      weekScope = 'hour';
      chooseTime(t);
    };
    b.title = code(condition) + ' · ' + clock(t, zone, { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
    b.innerHTML = '<b>' + time(t) + '</b>' + icon(weatherSymbol(condition)) +
      '<strong>' + val(temp, '°C') + '</strong><span>' + val(snow, 'cm', 1) +
      '</span><span>' + val(wind, 'm/s', 1) + '</span>';
    return b;
  }));
}
function updateWeek() {
  const index = selectedDay(), day = days[index];
  if (!day || $('week').hidden) return;
  syncWeekSelection();
  const zone = point.timezone, data = weekHourly ? day.hours : days;
  const position = weekHourly ? Math.max(0, sampleAt(point, stampTime()) - day.indices[0]) : index;
  for (const [i, row] of Array.from($('weekRows').rows).entries()) {
    row.classList.toggle('is-selected', i === index);
    const button = row.querySelector('button');
    button.setAttribute('aria-pressed', String(weekHourly && i === index));
    if (i === index) button.setAttribute('aria-current', 'date');
    else button.removeAttribute('aria-current');
  }
  $('weekDaily').hidden = !weekHourly;
  $('weekScale').textContent = weekHourly ? day.name + ' ' + day.date :
    'Daily overview · ' + clock(stampTime(), zone, {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  $('weekTempKey').textContent = weekHourly ? 'Temp.' : 'Mean temp.';
  $('weekHint').textContent = weekHourly
    ? 'Max gust ' + val(day.gust, 'm/s', 1) + ' · Noon freeze ' + val(day.freeze, 'm')
    : 'Select a row for hourly values';
  const cursor = $('weekCursor');
  cursor.setAttribute('aria-label', weekHourly ? 'Select forecast hour' : 'Select forecast day');
  cursor.max = data.length - 1;
  cursor.value = position;
  // Only rebuild the SVG and hour buttons when their data or layout changes.
  if (!weekChart || data !== weekSeries) {
    weekChart = drawWeatherChart('week', data, zone, weekHourly, weekMetric, (i) => {
      weekScope = weekHourly ? 'hour' : 'day';
      const t = weekHourly ? data[i].t : forecastDayTime(days[i], stampTime(), zone);
      // A drag can cross many samples before a map frame is ready.
      if (animationTimer) stop();
      cancelAnimationFrame(forecastSeek);
      offset = Math.round((t - hour) / 3600);
      forecastSeek = requestAnimationFrame(show);
    });
    weekMetric = weekChart.metric;
  } else weekChart.inspect(position);
  const strip = $('hourly');
  strip.hidden = !weekHourly;
  if (weekHourly && data !== weekSeries) renderForecastHours(day);
  weekSeries = data;
  if (!weekHourly) return;
  const item = strip.children[position];
  for (const button of strip.children) button.setAttribute('aria-pressed', String(button === item));
  const delta = item.getBoundingClientRect().left - strip.getBoundingClientRect().left;
  if (delta < 0 || delta + item.offsetWidth > strip.clientWidth)
    strip.scrollLeft += delta - (strip.clientWidth - item.offsetWidth) / 2;
}
$('weekDaily').onclick = () => {
  weekScope = 'all';
  weekHourly = false;
  updateWeek();
};
function redrawWeek() {
  weekChart = null;
  updateWeek();
}
for (const [id, metric] of [['weekRainKey', 'precip'], ['weekSnowKey', 'snow']]) {
  $(id).onclick = () => {
    $('weekLayer').value = weekMetric = metric;
    redrawWeek();
  };
}
new ResizeObserver(redrawWeek).observe($('weekPlot'));
function stop() {
  cancelAnimationFrame(forecastSeek);
  if (animationTimer) clearInterval(animationTimer);
  animationTimer = 0;
  $('play').innerHTML = icon('play');
  $('play').setAttribute('aria-label', 'Play forecast');
}
$('play').onclick = () => {
  if (animationTimer) {
    stop();
    return;
  }
  if (offset >= +$('time').max) offset = 0;
  $('play').innerHTML = icon('pause');
  $('play').setAttribute('aria-label', 'Pause forecast');
  show();
  animationTimer = setInterval(() => {
    if (offset >= +$('time').max) {
      stop();
      return;
    }
    offset++;
    show();
  }, 900);
};
$('time').oninput = (e) => {
  if (animationTimer) stop();
  // A fast drag can cross several hours before the next screen refresh.
  cancelAnimationFrame(forecastSeek);
  offset = +e.target.value;
  forecastSeek = requestAnimationFrame(show);
};
$('now').onclick = () => {
  stop();
  offset = 0;
  show();
};
