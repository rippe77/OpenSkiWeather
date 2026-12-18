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
  const dateFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const dayId = (t) => dateFormat.format(new Date(t * 1000));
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
    d.partial = dayId(d.end + 3600) === d.key;
    d.snow = d.partial ? null : total(h.snowfall, indices[0] + 1, indices.length);
    d.precip = d.partial ? null : total(h.precipitation, indices[0] + 1, indices.length);
    [d.low, d.high] = averageRange(h, 'temperature_2m', indices);
    d.gust = averageRange(h, 'wind_gusts_10m', indices)[1];
    d.code = averageRange(h, 'weather_code', indices)[1];
    d.mid =
      indices.find((i) => clock(h.time[i], zone, { hour: '2-digit', hourCycle: 'h23' }) === '12') ??
      indices[Math.floor(indices.length / 2)];
  }
}
function selectedDay() {
  return Math.max(
    0,
    days.findIndex((d) => stampTime() >= d.start && stampTime() < d.end + 3600),
  );
}
function chooseDay(idx) {
  if (!days[idx]) return;
  const prev = days[selectedDay()];
  const hr = Math.round((stampTime() - prev.start) / 3600);
  chooseTime(Math.min(days[idx].end, days[idx].start + hr * 3600));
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
  $('week').querySelector('h2').textContent = heading + (days.at(-1)?.partial ? ' · * Partial last day' : '');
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
      btn.onclick = () => chooseDay(i);
      return btn;
    }),
  );
  renderWeek();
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
function renderWeek() {
  const container = $('weekTable');
  container.replaceChildren();
  $('weekLocation').textContent =
    currentModel.name +
    ' · ' +
    place[0] +
    (point ? ' · ' + (point.estimated ? 'Map estimate · ≈ ' : '') + val(point.elevation, 'm') : '') +
    (pointNote === 'Saved forecast' ? ' · Saved forecast' : '');
  document.querySelector('.charthead').hidden = !days.length;
  if (!days.length) {
    container.textContent = pointNote;
    $('chart').replaceChildren();
    $('hourly').replaceChildren();
    return;
  }
  const table = document.createElement('table');
  const labels = ['Day', 'Conditions', 'High / low', 'Snow', 'Precip.', 'Max gust', 'Noon freeze'];
  labels.forEach((label, i) => {
    const tr = table.insertRow();
    const th = document.createElement('th');
    th.textContent = label;
    tr.append(th);
    days.forEach((d, j) => {
      const td = tr.insertCell(),
        h = point.hourly;
      const content = [
        d.name + ' ' + d.date.split(' ')[0] + (d.partial ? '*' : ''),
        icon(weatherSymbol(d.code)),
        fmt(d.high) + '° / ' + fmt(d.low) + '°',
        val(d.snow, 'cm', 1),
        val(d.precip, 'mm', 1),
        val(d.gust, 'm/s', 1),
        val(h.freezing_level_height[d.mid], 'm'),
      ][i];
      if (!i) {
        const b = document.createElement('button');
        b.textContent = content;
        if (d.partial)
          b.title =
            'Partial forecast through ' +
            clock(d.end, point.timezone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        b.onclick = () => chooseDay(j);
        td.append(b);
      } else {
        td.innerHTML = content;
        if (i === 1) td.title = code(d.code);
      }
      td.dataset.idx = j;
    });
  });
  container.append(table);
}
function updateWeek() {
  const selected = selectedDay(),
    d = days[selected];
  if (!d) return;
  document
    .querySelectorAll('#weekTable td')
    .forEach((cell) => cell.classList.toggle('selected', +cell.dataset.idx === selected));
  $('chartDay').textContent =
    currentModel.name + ' · ' + d.name + ' ' + d.date + ' · ' + point.timezone.replaceAll('_', ' ');
  const h = point.hourly;
  const samples = d.indices.map((i) => ({ t: h.time[i], temp: h.temperature_2m[i], snow: h.snowfall[i] }));
  const el = $('chart');
  el.replaceChildren();
  const w = Math.max(260, el.clientWidth);
  const svgEl = svg(
    'svg',
    {
      viewBox: '0 0 ' + w + ' 124',
      role: 'img',
      'aria-label': 'Hourly temperature in Celsius and snowfall in centimetres',
    },
    el,
  );
  const temps = samples.map((r) => r.temp).filter(Number.isFinite),
    min = temps.length ? Math.floor(Math.min(...temps)) - 1 : 0,
    max = temps.length ? Math.ceil(Math.max(...temps)) + 1 : 1;
  const smax = Math.max(0.5, ...samples.map((r) => r.snow || 0)),
    x = (i) => 38 + ((w - 92) * i) / Math.max(1, samples.length - 1),
    y = (t) => 93 - ((t - min) / (max - min)) * 76;
  function label(xx, yy, s, anchor, fill) {
    svg('text', { x: xx, y: yy, 'text-anchor': anchor, fill, 'font-size': 11 }, svgEl).textContent = s;
  }
  for (let f of [0, 0.5, 1]) {
    const yy = 17 + f * 76;
    svg('path', { d: 'M38 ' + yy + 'H' + (w - 54), stroke: '#40514e', 'stroke-dasharray': '3 5' }, svgEl);
    label(32, yy + 4, fmt(max - f * (max - min), 1) + '°', 'end', '#c4d2be');
    label(w - 48, yy + 4, fmt(smax * (1 - f), 2) + ' cm', 'start', '#9dc8d9');
  }
  let path = '',
    gap = true;
  samples.forEach(({ t, temp, snow }, i) => {
    if (snow > 0)
      svg(
        'rect',
        {
          x: x(i) - 3,
          y: 93 - (snow / smax) * 76,
          width: 6,
          height: (snow / smax) * 76,
          rx: 2,
          fill: '#86bbcf',
        },
        svgEl,
      );
    if (temp == null) gap = true;
    else {
      path += (gap ? 'M' : 'L') + x(i) + ' ' + y(temp);
      gap = false;
    }
    if (i % (w < 510 ? 6 : 3) === 0)
      label(x(i), 115, clock(t, point.timezone, { hour: '2-digit', minute: '2-digit' }), 'middle', '#afc6c1');
    if (i === sampleAt(point, stampTime()) - d.indices[0])
      svg('path', { d: 'M' + x(i) + ' 12V93', stroke: '#f4f6ed', 'stroke-dasharray': '2 4' }, svgEl);
  });
  svg(
    'path',
    { d: path, stroke: '#c2e989', 'stroke-width': 2.4, fill: 'none', 'stroke-linejoin': 'round' },
    svgEl,
  );
  const scroll = $('hourly').scrollLeft;
  $('hourly').replaceChildren(
    ...d.indices.map((i) => {
      const b = document.createElement('button'),
        t = h.time[i];
      b.onclick = () => chooseTime(t);
      b.setAttribute('aria-pressed', String(sampleAt(point, stampTime()) === i));
      b.innerHTML =
        '<b>' +
        clock(t, point.timezone, { hour: '2-digit', minute: '2-digit' }) +
        '</b>' +
        icon(weatherSymbol(h.weather_code[i])) +
        '<strong>' +
        fmt(h.temperature_2m[i]) +
        '°</strong><span>' +
        val(h.snowfall[i], 'cm', 1) +
        '</span><span>' +
        val(h.wind_speed_10m[i], 'm/s', 1) +
        '</span>';
      return b;
    }),
  );
  const strip = $('hourly');
  strip.scrollLeft = scroll;
  const item = strip.querySelector('[aria-pressed="true"]');
  if (item) {
    const delta = item.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    if (delta < 0 || delta + item.offsetWidth > strip.clientWidth)
      strip.scrollLeft += delta - (strip.clientWidth - item.offsetWidth) / 2;
  }
}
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
