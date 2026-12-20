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
  renderWeatherRows($('historyRows'), series.slice().reverse(), (day) =>
    selectHistoryDay(day === historyDay ? null : day));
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
  const head = panel.querySelector('.history-plot-head');
  if (panel.scrollTop > 0) panel.scrollTop = panel.clientHeight < 460 ? head.offsetTop - 8 : 0;
}
function drawHistory() {
  if (!historyData || $('historyPanel').hidden) return;
  const data = historyDay ? historyDay.hours : historyData.days.slice(-historyLength);
  historyMetric = drawWeatherChart('history', data, historyData.zone, !!historyDay, historyMetric).metric;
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
