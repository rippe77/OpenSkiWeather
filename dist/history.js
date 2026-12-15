'use strict';
// The map and its forecast clock stay independent of this point-only view.
const historyFields = 'temperature_2m,precipitation,snowfall,wind_gusts_10m,weather_code';
function historyDate(zone) {
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (t) => format.format(t * 1000);
}
function historyDays(row, now) {
  const h = row.hourly,
    zone = row.timezone;
  const localDay = historyDate(zone);
  const today = localDay(now);
  // Group actual instants by local date. DST transition days have 23 or 25 samples.
  const groups = new Map();
  h.time.forEach((t, i) => {
    const key = localDay(t);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const result = [];
  for (let n = 30; n > 0; n--) {
    // Only calendar arithmetic uses UTC. Weather values use the location's time zone.
    const noon = Date.parse(today + 'T12:00Z') / 1000 - n * 86400;
    const key = new Date(noon * 1000).toISOString().slice(0, 10);
    const indices = groups.get(key) || [];
    const start = indices[0];
    const complete =
      start > 0 &&
      indices.length >= 23 &&
      indices.length <= 25 &&
      indices.every((i) => h.time[i + 1] - h.time[i] === 3600);
    // Hourly accumulations are labelled by their end time. The last belongs
    // to this day even though its timestamp is the next local midnight.
    const hours = complete
      ? indices.map((i) => ({
          t: h.time[i],
          temp: h.temperature_2m[i],
          precip: h.precipitation[i + 1],
          snow: h.snowfall[i + 1],
          gust: h.wind_gusts_10m[i + 1],
          code: h.weather_code[i],
        }))
      : [];
    const temps = hours.map((r) => r.temp),
      gusts = hours.map((r) => r.gust);
    const codes = hours.map((r) => r.code).filter(Number.isFinite);
    const valid = hours.length && temps.every(Number.isFinite);
    result.push({
      key,
      noon,
      hours,
      name: clock(noon, 'UTC', { weekday: 'short' }),
      date: clock(noon, 'UTC', { day: 'numeric', month: 'short' }),
      code: codes.length ? Math.max(...codes) : null,
      low: valid ? Math.min(...temps) : null,
      high: valid ? Math.max(...temps) : null,
      temp: valid ? total(temps, 0, temps.length) / temps.length : null,
      precip: complete ? total(h.precipitation, start + 1, indices.length) : null,
      snow: complete ? total(h.snowfall, start + 1, indices.length) : null,
      gust: hours.length && gusts.every(Number.isFinite) ? Math.max(...gusts) : null,
    });
  }
  return { today, days: result, zone, elevation: row.elevation };
}

const historyCache = new Map();
let historyRequest,
  historyData,
  historyDay = null,
  historyLength = 7,
  historyMetric = 'precip';
function toggleHistory(open) {
  if (open && pastMap) exitPastMap();
  $('historyToggle').setAttribute('aria-expanded', String(open));
  $('historyPanel').hidden = !open;
  $('atlas').classList.toggle('history-open', open);
  if (!open) {
    historyRequest?.abort();
    historyRequest = null;
    return;
  }
  stop();
  imageryMap.pause();
  toggleWeek(false);
  closeInspection();
  if (smallScreen.matches) {
    setPane('point', false);
    setPane('layers', false);
  }
  loadHistory();
}
async function loadHistory(selectedDate) {
  function display() {
    renderHistory();
    const day = historyData.days.slice(-historyLength).find((d) => d.key === selectedDate);
    if (day) selectHistoryDay(day);
  }
  const model = currentModel,
    key = pointKeyFor(place, model);
  const now = Date.now() / 1000;
  const saved = historyCache.get(key);
  historyRequest?.abort();
  historyRequest = null;
  historyDay = null;
  $('historyLocation').textContent = place[0] === 'Map point' ? locationLabel(place) : place[0];
  $('historyPanel').scrollTop = 0;
  $('historyRetry').hidden = true;
  $('historyMap').disabled = true;
  $('historyStatus').textContent = '';
  $('historyData').hidden = true;
  historyData = null;
  if (saved && saved.today === historyDate(saved.zone)(now) && Date.now() - saved.at < ttl) {
    historyData = saved;
    display();
    return;
  }
  $('historyStatus').textContent = 'Loading past weather…';
  const { controller, close } = boundedRequest();
  historyRequest = controller;
  try {
    // One small hourly series serves all three periods. Extra boundary hours
    // avoid losing the first or last day when the UTC offset changes.
    const {
      rows: [row],
      at,
    } = await weatherCache.read([[place[2], place[3]]], {
      group: modelKey('history-point-v1', model),
      signal: controller.signal,
      valid: (r) => historyDate(r.timezone)(now) === historyDate(r.timezone)(r.hourly.time.at(-1)),
      load: (batch, inner) =>
        fetchHourly(batch, inner, historyFields, 31, 1, null, 'auto', 'Point history', model),
    });
    if (historyRequest !== controller) return;
    const data = historyDays(row, now);
    if (
      !data.days.some((d) => Number.isFinite(d.temp) || Number.isFinite(d.precip) || Number.isFinite(d.snow))
    )
      throw Error('Empty history');
    data.at = at;
    data.model = model;
    historyCache.set(key, data);
    if (historyCache.size > 10) historyCache.delete(historyCache.keys().next().value);
    historyData = data;
    $('historyStatus').textContent = '';
  } catch {
    if (historyRequest !== controller) return;
    if (saved && saved.today === historyDate(saved.zone)(now)) historyData = saved;
    $('historyStatus').textContent = historyData
      ? 'Showing saved history. Could not refresh.'
      : model.name + ' history unavailable here. Try another model.';
    $('historyRetry').hidden = false;
  } finally {
    close();
    if (historyRequest === controller) {
      historyRequest = null;
      if (historyData) display();
    }
  }
}

function renderHistory() {
  if (!historyData) return;
  const { days, zone, elevation } = historyData,
    series = days.slice(-historyLength);
  const first = series[0],
    last = series.at(-1);
  const withYear = (d) => clock(d.noon, 'UTC', { day: 'numeric', month: 'short', year: 'numeric' });
  $('historyDates').textContent =
    (first.key.slice(0, 4) === last.key.slice(0, 4) ? first.date : withYear(first)) + ' – ' + withYear(last);
  $('historyTimezone').textContent =
    historyData.model.name +
    ' · ' +
    zone.replaceAll('_', ' ') +
    (Number.isFinite(elevation) ? ' · ' + val(elevation, 'm') : '');
  const sum = (k) =>
    total(
      series.map((d) => d[k]),
      0,
      series.length,
    );
  const mean = sum('temp');
  $('historyMean').textContent = val(mean == null ? null : mean / series.length, '°C', 1);
  $('historyPrecip').textContent = val(sum('precip'), 'mm', 1);
  $('historySnow').textContent = val(sum('snow'), 'cm', 1);
  const rows = $('historyRows');
  rows.replaceChildren();
  const maxPrecip = Math.max(0.1, ...series.map((d) => d.precip || 0));
  const maxSnow = Math.max(0.1, ...series.map((d) => d.snow || 0));
  const min = Math.min(...series.map((d) => d.low).filter(Number.isFinite));
  const max = Math.max(...series.map((d) => d.high).filter(Number.isFinite));
  for (const d of series.slice().reverse()) {
    const tr = rows.insertRow();
    const date = document.createElement('th');
    date.scope = 'row';
    const b = document.createElement('button');
    b.innerHTML = icon(weatherSymbol(d.code)) + '<span>' + d.name + '</span> ' + d.date;
    b.setAttribute('aria-label', 'Hourly weather for ' + withYear(d));
    b.title = code(d.code) + ' · ' + withYear(d);
    b.disabled = !d.hours.length;
    b.onclick = () => selectHistoryDay(d === historyDay ? null : d);
    tr.onclick = (e) => {
      if (!e.target.closest('button')) b.click();
    };
    tr.append(date);
    date.append(b);
    const range = tr.insertCell();
    range.className = 'hist-range';
    if (d.low == null) range.textContent = '—';
    else {
      const span = Math.max(0.1, max - min);
      range.innerHTML =
        '<div><span>' + fmt(d.low, 1) + '°</span><i><b></b></i><span>' + fmt(d.high, 1) + '°</span></div>';
      const bar = range.querySelector('b');
      bar.style.left = ((d.low - min) / span) * 100 + '%';
      bar.style.width = ((d.high - d.low) / span) * 100 + '%';
    }
    const avg = tr.insertCell();
    avg.className = 'hist-mean';
    avg.textContent = fmt(d.temp, 1);
    function amount(v, peak, cls) {
      const cell = tr.insertCell();
      cell.className = cls;
      cell.textContent = fmt(v, 1);
      cell.style.setProperty('--amount', ((v || 0) / peak) * 100 + '%');
    }
    amount(d.precip, maxPrecip, 'hist-water');
    amount(d.snow, maxSnow, 'hist-snow');
    const gust = tr.insertCell();
    gust.className = 'hist-gust';
    gust.textContent = fmt(d.gust, 1);
  }
  $('historyData').hidden = false;
  $('historyMap').disabled = false;
  $('historyScroll').scrollTop = 0;
  selectHistoryDay(null);
}
function selectHistoryDay(day) {
  historyDay = day;
  const series = historyData.days;
  Array.from($('historyRows').rows).forEach((row, i) => {
    const selected = series.at(-1 - i) === day;
    row.classList.toggle('is-selected', selected);
    row.querySelector('button').setAttribute('aria-pressed', String(selected));
  });
  $('historyDaily').hidden = !day;
  $('historyScale').textContent = day ? day.name + ' ' + day.date : 'Daily overview';
  $('historyTempKey').textContent = day ? 'Temp.' : 'Mean temp.';
  $('historyHint').textContent = day
    ? 'Day mean ' + val(day.temp, '°C', 1) + ' · Max gust ' + val(day.gust, 'm/s', 1)
    : 'Select a row for hourly values';
  const cursor = $('historyCursor');
  cursor.max = (day ? day.hours.length : historyLength) - 1;
  cursor.value = day ? Math.floor(day.hours.length / 2) : +cursor.max;
  drawHistory();
  // Narrow screens scroll as one panel. Bring the plot back into view after a date selection.
  const panel = $('historyPanel');
  const head = document.querySelector('.history-plot-head');
  if (panel.scrollTop > 0) panel.scrollTop = panel.clientHeight < 460 ? head.offsetTop - 8 : 0;
}
function drawHistory() {
  if (!historyData || $('historyPanel').hidden) return;
  const panel = $('historyPlot'),
    cursor = $('historyCursor');
  const data = historyDay ? historyDay.hours : historyData.days.slice(-historyLength);
  const keys = { precip: $('historyRainKey'), snow: $('historySnowKey') };
  for (const [k, button] of Object.entries(keys)) {
    button.disabled = !data.some((d) => Number.isFinite(d[k]));
    if (button.disabled && historyMetric === k && data.some((d) => Number.isFinite(d[k === 'snow' ? 'precip' : 'snow'])))
      historyMetric = k === 'snow' ? 'precip' : 'snow';
  }
  for (const [k, button] of Object.entries(keys)) button.setAttribute('aria-pressed', String(!button.disabled && historyMetric === k));
  const isSnow = historyMetric === 'snow';
  const unit = isSnow ? 'cm' : 'mm';
  const color = isSnow ? '#c1aff2' : '#83cee9';
  const temps = data.map((d) => d.temp).filter(Number.isFinite);
  const min = temps.length ? Math.floor(Math.min(...temps)) - 1 : 0;
  const max = temps.length ? Math.ceil(Math.max(...temps)) + 1 : 1;
  const peak = Math.max(1, Math.ceil(Math.max(...data.map((d) => d[historyMetric] || 0))));
  const width = Math.max(230, panel.clientWidth);
  const left = 38,
    right = width - 50,
    top = 14,
    bottom = 110;
  const step = (right - left) / data.length;
  const x = (i) => left + step * (i + 0.5);
  const y = (t) => bottom - ((t - min) / (max - min)) * (bottom - top);
  const barW = Math.min(34, step * 0.56);
  panel.replaceChildren();
  const plot = svg('svg', { viewBox: '0 0 ' + width + ' 138', 'aria-hidden': 'true' }, panel);
  function label(x, y, text, anchor, fill = '#b7c9c4') {
    svg('text', { x, y, fill, 'text-anchor': anchor, 'font-size': 12 }, plot).textContent = text;
  }
  for (const f of [0, 0.5, 1]) {
    const yy = top + f * (bottom - top);
    svg(
      'path',
      {
        d: 'M' + left + ' ' + yy + 'H' + right,
        stroke: '#425450',
        'stroke-dasharray': f === 1 ? 'none' : '3 5',
      },
      plot,
    );
    label(left - 7, yy + 4, fmt(max - f * (max - min), 1) + '°', 'end', '#c0ef82');
    label(right + 6, yy + 4, fmt(peak * (1 - f), 1) + (f === 0 ? ' ' + unit : ''), 'start', color);
  }
  const time = (stamp) =>
    clock(stamp, historyData.zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  let path = '',
    gap = true;
  const interval = Math.max(1, Math.ceil((historyDay ? 44 : 52) / step));
  data.forEach((d, i) => {
    const amount = d[historyMetric];
    const h = (amount / peak) * (bottom - top);
    if (amount > 0)
      svg(
        'rect',
        {
          x: x(i) - barW / 2,
          y: bottom - h,
          width: barW,
          height: h,
          rx: Math.min(3, barW / 2),
          fill: color,
          opacity: 0.73,
        },
        plot,
      );
    if (d.temp == null) gap = true;
    else {
      path += (gap ? 'M' : 'L') + x(i) + ' ' + y(d.temp);
      gap = false;
      if (step > 16 || (!Number.isFinite(data[i - 1]?.temp) && !Number.isFinite(data[i + 1]?.temp)))
        svg('circle', { cx: x(i), cy: y(d.temp), r: 2.6, fill: '#c0ef82' }, plot);
    }
    if (i % interval === 0) label(x(i), 131, historyDay ? time(d.t) : d.date, 'middle');
  });
  svg(
    'path',
    { d: path, stroke: '#c0ef82', 'stroke-width': 2.3, fill: 'none', 'stroke-linejoin': 'round' },
    plot,
  );
  const guide = svg('path', { stroke: '#f1f8f2', 'stroke-dasharray': '3 3', opacity: 0.8 }, plot);
  const mark = svg('circle', { r: 4.5, fill: '#c0ef82', stroke: '#182727', 'stroke-width': 2 }, plot);
  const inspect = () => {
    const i = +cursor.value,
      d = data[i];
    guide.setAttribute('d', 'M' + x(i) + ' 6V' + bottom);
    mark.style.display = d.temp == null ? 'none' : '';
    mark.setAttribute('cx', x(i));
    mark.setAttribute('cy', y(d.temp));
    const date = historyDay ? time(d.t) + '–' + time(d.t + 3600) : d.name + ' ' + d.date;
    const values = [date, val(d.temp, '°C', 1), val(d[historyMetric], unit, 1)];
    $('historyReadout').textContent = values.join('  ·  ');
    cursor.setAttribute('aria-valuetext', values.join(', '));
  };
  cursor.oninput = inspect;
  cursor.onpointermove = (e) => {
    if (e.pointerType !== 'mouse') return;
    cursor.value = Math.floor((e.clientX - panel.getBoundingClientRect().left - left) / step);
    inspect();
  };
  inspect();
}
$('historyToggle').onclick = () => toggleHistory($('historyPanel').hidden);
$('closeHistory').onclick = () => {
  toggleHistory(false);
  $('historyToggle').focus();
};
$('historyRetry').onclick = () => loadHistory();
$('historyDaily').onclick = () => selectHistoryDay(null);
for (const button of $('historyPeriod').children) {
  button.onclick = () => {
    historyLength = +button.dataset.period;
    for (const option of $('historyPeriod').children)
      option.setAttribute('aria-pressed', String(option === button));
    renderHistory();
  };
}
for (const [id, metric] of [
  ['historyRainKey', 'precip'],
  ['historySnowKey', 'snow'],
]) {
  $(id).onclick = () => {
    historyMetric = metric;
    $('historyRainKey').setAttribute('aria-pressed', String(metric === 'precip'));
    $('historySnowKey').setAttribute('aria-pressed', String(metric === 'snow'));
    drawHistory();
  };
}
new ResizeObserver(drawHistory).observe($('historyPlot'));
