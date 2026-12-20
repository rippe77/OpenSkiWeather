'use strict';
// Point forecasts and history share a daily table and chart. Each panel owns
// its time selection, including whether chart input should change the map.
function renderWeatherRows(rows, series, select) {
  rows.replaceChildren();
  const maxPrecip = Math.max(0.1, ...series.map((d) => d.precip || 0));
  const maxSnow = Math.max(0.1, ...series.map((d) => d.snow || 0));
  const min = Math.min(...series.map((d) => d.low).filter(Number.isFinite));
  const max = Math.max(...series.map((d) => d.high).filter(Number.isFinite));
  for (const [index, d] of series.entries()) {
    const tr = rows.insertRow();
    const date = document.createElement('th');
    date.scope = 'row';
    const b = document.createElement('button');
    b.innerHTML = icon(weatherSymbol(d.code)) + '<span>' + d.name + '</span> ' + d.date + (d.partial ? '*' : '');
    const dateText = d.noon == null ? d.name + ' ' + d.date :
      clock(d.noon, 'UTC', { day: 'numeric', month: 'short', year: 'numeric' });
    const label = dateText + (d.partial ? ' · Partial day' : '');
    b.setAttribute('aria-label', 'Hourly weather for ' + label);
    b.title = code(d.code) + ' · ' + label;
    b.disabled = !d.hours.length;
    b.onclick = () => select(d, index);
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
    if (Object.hasOwn(d, 'freeze')) {
      const freeze = tr.insertCell();
      freeze.className = 'week-freeze';
      freeze.textContent = fmt(d.freeze);
    }
  }
}

function drawWeatherChart(prefix, data, zone, hourly, metric, select) {
  const panel = $(prefix + 'Plot'), cursor = $(prefix + 'Cursor');
  const keys = { precip: $(prefix + 'RainKey'), snow: $(prefix + 'SnowKey') };
  for (const [k, button] of Object.entries(keys)) {
    button.disabled = !data.some((d) => Number.isFinite(d[k]));
  }
  const other = metric === 'snow' ? 'precip' : 'snow';
  if (keys[metric].disabled && !keys[other].disabled) metric = other;
  for (const [k, button] of Object.entries(keys)) {
    button.setAttribute('aria-pressed', String(!button.disabled && metric === k));
  }
  const isSnow = metric === 'snow';
  const unit = isSnow ? 'cm' : 'mm';
  const color = isSnow ? '#c1aff2' : '#83cee9';
  const temps = data.map((d) => d.temp).filter(Number.isFinite);
  const min = temps.length ? Math.floor(Math.min(...temps)) - 1 : 0;
  const max = temps.length ? Math.ceil(Math.max(...temps)) + 1 : 1;
  const peak = Math.max(1, Math.ceil(Math.max(...data.map((d) => d[metric] || 0))));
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
    clock(stamp, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  let path = '',
    gap = true;
  const interval = Math.max(1, Math.ceil((hourly ? 44 : 52) / step));
  data.forEach((d, i) => {
    const amount = d[metric];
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
    if (!Number.isFinite(d.temp)) gap = true;
    else {
      path += (gap ? 'M' : 'L') + x(i) + ' ' + y(d.temp);
      gap = false;
      if (step > 16 || (!Number.isFinite(data[i - 1]?.temp) && !Number.isFinite(data[i + 1]?.temp)))
        svg('circle', { cx: x(i), cy: y(d.temp), r: 2.6, fill: '#c0ef82' }, plot);
    }
    if (i % interval === 0) label(x(i), 131, hourly ? time(d.t) : d.date, 'middle');
  });
  svg(
    'path',
    { d: path, stroke: '#c0ef82', 'stroke-width': 2.3, fill: 'none', 'stroke-linejoin': 'round' },
    plot,
  );
  const guide = svg('path', { stroke: '#f1f8f2', 'stroke-dasharray': '3 3', opacity: 0.8 }, plot);
  const mark = svg('circle', { r: 4.5, fill: '#c0ef82', stroke: '#182727', 'stroke-width': 2 }, plot);
  const inspect = (i) => {
    const d = data[i];
    guide.setAttribute('d', 'M' + x(i) + ' 6V' + bottom);
    mark.style.display = !Number.isFinite(d.temp) ? 'none' : '';
    mark.setAttribute('cx', x(i));
    if (Number.isFinite(d.temp)) mark.setAttribute('cy', y(d.temp));
    const date = hourly ? time(d.t) + '–' + time(d.t + 3600) : d.name + ' ' + d.date + (d.partial ? '*' : '');
    const values = [date, val(d.temp, '°C', 1), val(d[metric], unit, 1)];
    $(prefix + 'Readout').textContent = values.join('  ·  ');
    if (i === +cursor.value) cursor.setAttribute('aria-valuetext', values.join(', '));
  };
  cursor.oninput = () => {
    inspect(+cursor.value);
    select?.(+cursor.value);
  };
  // Preview with the mouse without changing the map or the keyboard selection.
  cursor.onpointermove = (e) => {
    if (e.pointerType !== 'mouse' || e.buttons) return;
    const i = Math.floor((e.clientX - panel.getBoundingClientRect().left - left) / step);
    inspect(Math.min(data.length - 1, Math.max(0, i)));
  };
  cursor.onpointerleave = () => inspect(+cursor.value);
  inspect(+cursor.value);
  return { metric, inspect };
}
