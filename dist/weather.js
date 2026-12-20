'use strict';
const $ = (id) => document.getElementById(id);
const presets = [
  ['Plan de l’Aiguille', 'Chamonix · France', 45.902, 6.884],
  ['Lyngseidet', 'Lyngen Alps · Norway', 69.577, 20.218],
  ['Revelstoke', 'British Columbia · Canada', 51.002, -118.196],
  ['Niseko Annupuri', 'Hokkaido · Japan', 42.875, 140.659],
  ['Pallastunturi', 'Lapland · Finland', 68.056, 24.039],
  ['Cerro Catedral', 'Patagonia · Argentina', -41.169, -71.477],
  ['Treble Cone', 'Wānaka · New Zealand', -44.633, 168.896],
  ['Little Cottonwood Canyon', 'Utah · United States', 40.58, -111.651],
  ['Thredbo', 'Snowy Mountains · Australia', -36.503, 148.304],
  ['Valle Nevado', 'Andes · Chile', -33.355, -70.249],
  ['St Anton am Arlberg', 'Tyrol · Austria', 47.128, 10.26],
  ['Davos', 'Graubünden · Switzerland', 46.8, 9.84],
  ['Åre', 'Jämtland · Sweden', 63.398, 13.078],
  ['Mount Hotham', 'Victoria · Australia', -36.977, 147.132],
  ['Cerro Castor', 'Ushuaia · Argentina', -54.725, -68.017],
];
const numericFormats = new Map(), timeFormats = new Map();
function numericFormat(d) {
  if (!numericFormats.has(d)) numericFormats.set(d,new Intl.NumberFormat('en-GB',{maximumFractionDigits:d}));
  return numericFormats.get(d);
}
const fmt = (n, d = 0) =>
  Number.isFinite(n)
    ? numericFormat(d).format(
        Math.abs(n) < 0.5 * 10 ** -d ? 0 : n,
      )
    : '—';
const val = (v, unit, d = 0) => (Number.isFinite(v) ? fmt(v, d) + ' ' + unit : '—');
const hourNow = () => Math.floor(Date.now() / 3600000) * 3600;
function clock(s,tz,opts) {
  const options = {timeZone:tz || 'UTC',...opts};
  const key = JSON.stringify(options);
  if (!timeFormats.has(key)) {
    if (timeFormats.size>=64) timeFormats.delete(timeFormats.keys().next().value);
    timeFormats.set(key,new Intl.DateTimeFormat('en-GB',options));
  }
  return timeFormats.get(key).format(s*1000);
}
function phoneTimeLabel(stamp, now, zone) {
  const time = clock(stamp, zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (stamp === now) return time;
  const date = { day: 'numeric', month: 'short' };
  const day = clock(stamp, zone, date);
  return day === clock(now, zone, date) ? time : day + ' · ' + time;
}
const code = (c) =>
  !Number.isFinite(c)
    ? 'Condition unavailable'
    : c === 0
      ? 'Clear sky'
      : c === 1
        ? 'Mostly clear'
        : c === 2
          ? 'Partly cloudy'
          : c === 3
            ? 'Overcast'
            : c <= 48
              ? 'Fog'
              : c <= 57
                ? 'Drizzle'
                : c <= 65
                  ? 'Rain'
                  : c <= 67
                    ? 'Freezing rain'
                    : c <= 77
                      ? 'Snow'
                      : c <= 82
                        ? 'Rain showers'
                        : c <= 86
                          ? 'Snow showers'
                          : 'Thunderstorms';
function world(ll) {
  return [
    (ll.lng + 180) / 360,
    (1 - Math.asinh(Math.tan((Math.max(-85.0511, Math.min(85.0511, ll.lat)) * Math.PI) / 180)) / Math.PI) / 2,
  ];
}
function coords(x, y) {
  return [
    (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI,
    ((((x * 360) % 360) + 360) % 360) - 180,
  ];
}
function gridCell(gx, gy, n, nodes) {
  const ny = nodes.length / n;
  if (gx < 0 || gx > n - 1 || gy < 0 || gy > ny - 1) return null;
  const ix = Math.min(n - 2, Math.floor(gx)),
    iy = Math.min(ny - 2, Math.floor(gy));
  const fx = gx - ix,
    fy = gy - iy,
    of = iy * n + ix;
  const neighbors = [nodes[of], nodes[of + 1], nodes[of + n], nodes[of + n + 1]];
  if (neighbors.some((v) => v == null)) return null;
  const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
  return { neighbors, weights };
}
const defs = {
  wind: [
    'Wind',
    'm/s',
    'wind_speed_10m',
    [0, 4, 8, 12, 20, 25, 30, 40],
    ['#244957', '#3b8991', '#67b69d', '#d6d07a', '#f19763', '#ed624d', '#d72f70', '#8235b0'],
  ],
  gust: [
    'Wind gusts',
    'm/s',
    'wind_gusts_10m',
    [0, 5, 12, 20, 25, 30, 40],
    ['#2d4d62', '#57839b', '#9ca68c', '#d6a86e', '#e66f4c', '#d63878', '#8331ad'],
  ],
  fresh: [
    'New snow',
    'cm',
    'fresh',
    [0, 2, 10, 25, 60],
    ['#334c58', '#88aec1', '#87cfdd', '#9a9ee8', '#d38ae0'],
  ],
  snow: [
    'Snowfall',
    'cm/h',
    'snowfall',
    [0, 0.2, 1, 3, 6],
    ['#334451', '#6b9db6', '#88d3d9', '#a3a2eb', '#e29be3'],
  ],
  depth: [
    'Snow depth',
    'cm',
    'snow_depth',
    [0, 10, 50, 150, 300],
    ['#4a5558', '#71a0b7', '#86ccd1', '#8399d8', '#ac84bc'],
  ],
  freeze: [
    'Freezing level',
    'm',
    'freezing_level_height',
    [0, 750, 1500, 3000, 4500],
    ['#69699c', '#7d9ec4', '#73b6b1', '#c4c57c', '#d39364'],
  ],
  temp: [
    'Air temperature',
    '°C',
    'temperature_2m',
    [-25, -10, 0, 10, 25],
    ['#7c72b9', '#719cc7', '#68b1b5', '#b4c985', '#d59872'],
  ],
  precip: [
    'Precipitation',
    'mm/h',
    'precipitation',
    [0, 0.3, 1, 3, 8],
    ['#354753', '#588bab', '#71b9af', '#c4ca71', '#cd835c'],
  ],
  visibility: [
    'Visibility',
    'km',
    'visibility',
    [0, 0.5, 2, 10, 30],
    ['#c6a9c5', '#a498bd', '#7a9fa9', '#649296', '#41636d'],
  ],
  contours: ['Contours', '', null, [0, 1], ['#9cafbc', '#37566f']],
  slope: ['Slope angle', 'degrees', null, [30, 35, 40, 45], ['#f6d64e', '#f98f36', '#e6554d', '#c7457d']],
  aspect: ['Slope aspect', 'direction', null, [0, 1, 2, 3], ['#5884d6', '#60bfae', '#e0b65b', '#a478c7']],
  sunlight: ['Sun & shade', '', null, [0, 1], ['#162c59', '#00000000']],
  exposure: ['Sun exposure', 'h', null, [0, 1.5, 3, 6, 9, 12],
    ['#352e60', '#4b599b', '#399bae', '#ed9651', '#ffcc51', '#fff6b0']],
  sinceThaw: ['Snow since last thaw', 'cm', 'sinceThaw', [0, 2, 10, 25, 60],
    ['#374858', '#83bade', '#7ee4e2', '#a296ef', '#db76ca']],
  freshRain: ['Rain on fresh snow', 'mm', 'freshRain', [0, 1, 5, 15, 30],
    ['#364248', '#45a5b7', '#d2ca72', '#ec9b5b', '#dc5a68']],
  cycles: ['Freeze–thaw cycles', 'cycles', 'cycles', [0, 1, 2, 3, 5],
    ['#455262', '#72c3d6', '#c4e7a5', '#ecb568', '#cf706d']],
  drift: ['Wind transport potential', 'h', 'drift', [0, 3, 12, 24, 48],
    ['#344854', '#67b7b0', '#e3d282', '#efa058', '#bf5780']],
  future: [
    'Snow forecast',
    'cm',
    'future',
    [0, 2, 10, 25, 60],
    ['#334c58', '#88aec1', '#87cfdd', '#9a9ee8', '#d38ae0'],
  ],
  snowline: [
    'Snow line',
    'm',
    'snowfall_height',
    [0, 750, 1500, 3000, 4500],
    ['#7160a1', '#7d9ec4', '#73b6b1', '#c4c57c', '#d39364'],
  ],
  rainSnow: [
    'Rain on snow',
    'mm/h',
    'rainSnow',
    [0, 0.2, 1, 3, 8],
    ['#364248', '#5f9ac2', '#7ecddd', '#e9c66e', '#e37475'],
  ],
  wet: [
    'Wet bulb',
    '°C',
    'wet_bulb_temperature_2m',
    [-18, -8, -2, 0, 6],
    ['#8266be', '#689cdb', '#74cbca', '#ddc076', '#da795c'],
  ],
  clouds: [
    'Cloud cover',
    '%',
    'cloud_cover',
    [0, 25, 50, 75, 100],
    ['#32444f', '#688da0', '#92a5bd', '#b8c5d3', '#e5e9f2'],
  ],
  low: [
    'Low clouds',
    '%',
    'cloud_cover_low',
    [0, 25, 50, 75, 100],
    ['#253e50', '#6e8fa6', '#8697bd', '#aea4dc', '#ded6f9'],
  ],
  midCloud: [
    'Mid clouds',
    '%',
    'cloud_cover_mid',
    [0, 25, 50, 75, 100],
    ['#253e50', '#619995', '#88aeb2', '#a3c4d2', '#e1ecef'],
  ],
  high: [
    'High clouds',
    '%',
    'cloud_cover_high',
    [0, 25, 50, 75, 100],
    ['#23374d', '#5a7d95', '#93a4c5', '#bac8dd', '#f0f3ff'],
  ],
  cloudBase: [
    'Cloud base est.',
    'm AGL',
    'cloudBase',
    [0, 300, 800, 1500, 3000],
    ['#c48f95', '#b797c7', '#8899bb', '#6eaaa7', '#619983'],
  ],
  sun: [
    'Sunshine',
    'min/h',
    'sunshine_duration',
    [0, 15, 30, 45, 60],
    ['#3b464c', '#807960', '#b5995f', '#ecbb5e', '#fce287'],
  ],
};
const keys =
  'temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,snowfall,snow_depth,freezing_level_height,visibility,precipitation,weather_code,snowfall_height,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,sunshine_duration,dew_point_2m,wet_bulb_temperature_2m,rain,showers';
const periods = { fresh: 24, future: 24 };
let place = presets[0],
  hour = hourNow(),
  offset = 0,
  point = null,
  grid = null;
let pointAt = 0,
  pointNote = '',
  gridNote = '',
  gridAt = 0;
const cache = new Map();
const ttl = weatherCache.lifetime;
let imageHour = null;
const stampTime = () => imageHour ?? (hour + offset * 3600);
const locationKey = (p) => 'luode-v4-' + p[2].toFixed(4) + ',' + p[3].toFixed(4);
function locationLabel(p) {
  return (
    Math.abs(p[2]).toFixed(3) +
    '°' +
    (p[2] >= 0 ? 'N' : 'S') +
    '  ' +
    Math.abs(p[3]).toFixed(3) +
    '°' +
    (p[3] >= 0 ? 'E' : 'W')
  );
}
function rememberPoint(k, o) {
  cache.set(k, o);
  if (cache.size > 15) cache.delete(cache.keys().next().value);
}
function storePoint(k, o) {
  rememberPoint(k, o);
  try {
    const old = JSON.parse(localStorage.getItem('luode-points') || '[]').filter((x) => x !== k);
    while (old.length >= 7) localStorage.removeItem(old.shift());
    localStorage.setItem(k, JSON.stringify(o));
    localStorage.setItem('luode-points', JSON.stringify([...old, k]));
  } catch {}
}
function cacheGet(k) {
  try {
    return cache.get(k) || JSON.parse(localStorage.getItem(k));
  } catch {
    return null;
  }
}
function sampleAt(row, t) {
  const times = row.hourly.time;
  const i = Math.floor((t - times[0]) / 3600);
  return i >= 0 && i < times.length && t - times[i] < 3600 ? i : -1;
}
function total(values, from, count) {
  if (!values || from < 0 || from + count > values.length) return null;
  let sum = 0;
  for (let j = from; j < from + count; j++) {
    if (!Number.isFinite(values[j])) return null;
    sum += values[j];
  }
  return sum;
}
const snowInputs = {
  sinceThaw: ['snowfall', 'temperature_2m'],
  freshRain: ['snowfall', 'rain', 'showers'],
  cycles: ['temperature_2m'],
  drift: ['snowfall', 'temperature_2m', 'wind_speed_10m'],
};
// All intervals end at i. A missing column invalidates only the metrics
// that use it. These are weather indicators, not a snowpack simulation.
function snowReport(h, i) {
  const start = i - 71;
  const result = {snow:null, warm:null, windy:null, sun:null, rainAfter:null, lastSnow:null,
    sinceThaw:null, freshRain:null, cycles:null, drift:null};
  if (!h || start < 0 || !Number.isInteger(i) || i >= h.time.length) return result;
  for (let j = start; j <= i; j++)
    if (h.time[j] !== h.time[i] - (i - j) * 3600) return result;
  const complete = k => {
    for (let j = start; j <= i; j++) if (!Number.isFinite(h[k]?.[j])) return false;
    return true;
  };
  const snow = complete('snowfall'), temp = complete('temperature_2m'),
    wind = complete('wind_speed_10m'), rain = complete('rain') && complete('showers');
  if (snow) result.snow = total(h.snowfall, start, 72);
  if (complete('sunshine_duration')) result.sun = total(h.sunshine_duration, start, 72) / 3600;
  let last = -Infinity, loose = -Infinity, thaw = false;
  let warm = 0, windy = 0, cycles = 0, freshRain = 0, sinceThaw = 0, drift = 0, rainAfter = 0;
  for (let j = start; j <= i; j++) {
    const t = h.temperature_2m?.[j], strong = h.wind_speed_10m?.[j] > 10;
    if (strong) windy++;
    // Count liquid precipitation only after a preceding snowy hour.
    if (rain && last >= start) {
      const mm = h.rain[j] + h.showers[j];
      if (j - last <= 24) freshRain += mm;
      rainAfter += mm;
    }
    if (h.snowfall?.[j] > 0) {
      last = j;
      rainAfter = 0;
      loose = j;
      sinceThaw += h.snowfall[j];
    }
    if (t > 0) {
      warm++;
      thaw = true;
      sinceThaw = 0;
      loose = -Infinity;
    } else {
      if (t < 0 && thaw) { cycles++; thaw = false; }
      if (strong && j - loose < 24) drift++;
    }
  }
  if (temp) Object.assign(result, {warm, cycles});
  if (wind) result.windy = windy;
  if (snow && temp) result.sinceThaw = sinceThaw;
  if (snow && wind && temp) result.drift = drift;
  if (snow && rain) result.freshRain = freshRain;
  if (snow && last >= start) {
    result.lastSnow = h.time[last];
    if (rain && last < i) result.rainAfter = rainAfter;
  }
  return result;
}
const snowReadings = new WeakMap();
// Point reports include extra context. Map layers only need one column.
// For each immutable series compute all trailing windows in one pass.
// A triggering snowfall or thaw outside the window must not count.
function snowColumn(h,key) {
  const n = h.time.length, inputs = snowInputs[key];
  const out = new Float64Array(n).fill(NaN);
  const sums = new Float64Array(n+1);
  const cycles = key==='cycles', rain = key==='freshRain', depth = key==='sinceThaw';
  let first = 0, thaw = -1, snow = -Infinity, valid = 0, warm = false;
  const trigger = j => cycles ? h.temperature_2m?.[j]>0 : h.snowfall?.[j]>0;
  for (let j=0; j<n; j++) {
    const start = j-71;
    if (j && h.time[j]-h.time[j-1]!==3600) valid = j;
    for (const name of inputs) if (!Number.isFinite(h[name]?.[j])) valid = j+1;
    const t = h.temperature_2m?.[j], fresh = h.snowfall?.[j];
    if (t>0) { thaw = j; warm = true; }
    let value = 0;
    if (rain) {
      if (j-snow<=24) value = h.rain?.[j]+h.showers?.[j];
    } else if (cycles) {
      if (t<0 && warm) { value=1; warm=false; }
    } else if (depth && fresh>0) value = fresh;
    if (fresh>0) snow=j;
    if (key==='drift' && snow>thaw && j-snow<24 && h.wind_speed_10m?.[j]>10) value=1;
    sums[j+1] = sums[j]+(Number.isFinite(value) ? value : 0);
    if (start<valid) continue;
    first = Math.max(start,first);
    while (first<=j && !trigger(first)) first++;
    const from = depth ? Math.max(start,thaw+1) : Math.min(j+1,first+Number(rain));
    out[j] = sums[j+1]-sums[from];
  }
  return out;
}
function readValue(h, i, k) {
  if (!h || i < 0 || i >= h.time.length) return null;
  if (snowInputs[k]) {
    let columns = snowReadings.get(h);
    if (!columns) snowReadings.set(h,columns={});
    const v = (columns[k] ??= snowColumn(h,k))[i];
    return Number.isFinite(v) ? v : null;
  }
  if (k === 'fresh') return total(h.snowfall, i - periods.fresh + 1, periods.fresh);
  if (k === 'future') return total(h.snowfall, i + 1, periods.future);
  if (k === 'cloudBase') {
    const t = h.temperature_2m?.[i],
      dew = h.dew_point_2m?.[i];
    return Number.isFinite(t) && Number.isFinite(dew) ? Math.max(0, 125 * (t - dew)) : null;
  }
  if (k === 'rainSnow') {
    const depth = h.snow_depth?.[i - 1],
      rain = h.rain?.[i],
      showers = h.showers?.[i];
    if (![depth, rain, showers].every(Number.isFinite)) return null;
    return depth > 0 ? rain + showers : 0;
  }
  const v = h[k]?.[i];
  return Number.isFinite(v)
    ? v * (k === 'snow_depth' ? 100 : k === 'visibility' ? 0.001 : k === 'sunshine_duration' ? 1 / 60 : 1)
    : null;
}
function boundedRequest() {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
    28000,
  );
  return { controller, close: () => clearTimeout(timeout) };
}
// Map colours and pointer readouts need different columns. Derived values
// share their inputs, and moving particles need the wind vector as well.
function metricFields(ids, animate = false) {
  const fields = new Set();
  for (const id of ids) {
    const key = defs[id]?.[2];
    if (!key) continue;
    if (snowInputs[key]) snowInputs[key].forEach(field => fields.add(field));
    else if (key === 'fresh' || key === 'future') fields.add('snowfall');
    else if (key === 'rainSnow') fields.add('snow_depth').add('rain').add('showers');
    else if (key === 'cloudBase') fields.add('temperature_2m').add('dew_point_2m');
    else fields.add(key);
    if (id === 'wind' || (animate && ['gust','snow','precip'].includes(id)))
      fields.add('wind_speed_10m').add('wind_direction_10m');
    if (animate && id === 'precip') fields.add('snowfall');
  }
  return [...fields];
}
function gridFields(state) {
  if (state) return [state.forecast ? periodFields[state.metric] : state.metric];
  return metricFields(weatherLayers(), true);
}
function gridIncludes(surface, fields) {
  return surface?.nodes.every(row => !row || weatherCache.coversFields(row, fields));
}
async function request(points, signal, heights = null, label = 'Point forecast', model = currentModel, requested = keys) {
  const fields = heights
    ? 'temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,snowfall,visibility,weather_code'
    : requested;
  return fetchHourly(
    points,
    signal,
    fields,
    heights ? 2 : 4,
    Math.min(heights ? 9 : 11, Math.ceil(model.hours / 24) + 4),
    heights,
    'auto',
    heights ? 'Elevations' : label,
    model,
  );
}
async function fetchHourly(
  points,
  signal,
  fields,
  pastDays,
  forecastDays,
  heights = null,
  timezone = 'auto',
  label = 'Point history',
  model = currentModel,
) {
  if (points.some((ll) => !model.covers(ll) && !model.covers(ll.map((x) => +x.toFixed(4)))))
    throw Error('Outside model coverage');
  const q = new URLSearchParams({
    models: model.id,
    latitude: points.map((p) => p[0].toFixed(4)).join(','),
    longitude: points.map((p) => p[1].toFixed(4)).join(','),
    hourly: fields,
    past_days: pastDays,
    forecast_days: forecastDays,
    timeformat: 'unixtime',
    timezone,
    wind_speed_unit: 'ms',
  });
  if (heights) q.set('elevation', heights.join(','));
  return apiMonitor.fetchJSON(
    'https://api.open-meteo.com/v1/forecast?' + q,
    signal,
    {
      label: label + ' · ' + model.name,
      points: points.length,
      fields: fields.split(',').length,
      days: pastDays + forecastDays,
    },
    (raw) => {
      const rows = Array.isArray(raw) ? raw : [raw];
      if (rows.length !== points.length) throw Error('Incomplete forecast');
      const requested = fields.split(',');
      for (const row of rows) {
        const h = row?.hourly;
        if (!Array.isArray(h?.time) || !h.time.length || !h.time.every(Number.isFinite)) throw Error('Incomplete forecast');
        for (const k of requested) {
          // A provider can omit an unsupported variable. Preserve the other
          // layers, but reject malformed or truncated arrays.
          if (k !== 'temperature_2m' && h[k] == null) h[k] = Array(h.time.length).fill(null);
          if (!Array.isArray(h[k]) || h[k].length !== h.time.length) throw Error('Incomplete forecast');
        }
      }
      // A single missing coastal or boundary point must not discard its neighbours.
      const results = rows.map((row) => {
        row.model = model.id;
        const t = row.hourly.temperature_2m, i = sampleAt(row, hour);
        if (forecastDays > 1 && i < 0) return null;
        if (t && (!t.some(Number.isFinite) || (forecastDays > 1 && !Number.isFinite(t[i])))) return null;
        return row;
      });
      const mapBatch = /^(Forecast|History) (map|detail)$/.test(label);
      if (!mapBatch && results.includes(null)) throw Error('Empty model run');
      return results;
    },
  );
}
function forecastSamples(points, signal, label, force = false, model = currentModel, preview, requested) {
  const onMap = label === 'Forecast map' || label === 'Forecast detail';
  const fields = requested || (onMap ? gridFields(null) : keys.split(','));
  return weatherCache.read(points, {
    group: forecastGroup(model),
    fields,
    preview,
    signal,
    force,
    valid: (row) => (row.model || 'best_match') === model.id && sampleAt(row, hour) >= 0 &&
      (!fields.includes('temperature_2m') || !row.hourly.temperature_2m ||
        Number.isFinite(row.hourly.temperature_2m[sampleAt(row, hour)])),
    mapLabel: onMap ? label : null,
    load: (batch, inner, jobs, missing) => request(batch, inner, null, label, model, missing.join(',')),
  });
}
let pointRequest,
  gridRequest,
  pointSeq = 0,
  gridSeq = 0;

// Only use a local, current and complete four-corner neighbourhood as fallback.
// Rows may be in different time zones so match UTC instants before blending.
function regionalEstimate() {
  if (!grid || !hasGridTime(grid)) return null;
  if (!offlineMode && (Date.now() - gridAt > 6 * 3600000 ||
      !weatherCache.displayable(forecastGroup(), gridAt, Date.now(), place.slice(2, 4)))) return null;
  const [x, y] = world(L.latLng(place[2], place[3]));
  const [west, north, east, south] = grid.bounds,
    dx = (east - west) / (grid.n - 1),
    dy = (south - north) / (grid.nodes.length / grid.n - 1);
  if (
    !offlineMode &&
    Math.max(dx, dy) * 40075017 * Math.cos((place[2] * Math.PI) / 180) >
      Math.max(12000, currentModel.km * 1600)
  )
    return null;
  const cell = surfaceCell(grid, x, y);
  if (!cell) return null;
  const { neighbors, weights } = cell,
    closest = neighbors[weights.indexOf(Math.max(...weights))];
  const time = closest.hourly.time,
    hourly = { time };
  const blend = (v) => (v.every(Number.isFinite) ? v.reduce((sum, n, i) => sum + n * weights[i], 0) : null);
  const starts = neighbors.map((r) => Math.round((time[0] - r.hourly.time[0]) / 3600));
  for (const k of keys.split(',')) {
    hourly[k] = time.map((t, i) => {
      if (k === 'weather_code') return closest.hourly[k]?.[i] ?? null;
      const v = neighbors.map((r, j) => r.hourly[k]?.[i + starts[j]]);
      if (k !== 'wind_direction_10m') return blend(v);
      if (!v.every(Number.isFinite)) return null;
      const component = (fn) =>
        blend(
          v.map((angle, j) => {
            const speed = neighbors[j].hourly.wind_speed_10m?.[i + starts[j]];
            return speed == null ? null : fn((angle * Math.PI) / 180) * speed;
          }),
        );
      const east = component(Math.sin),
        north = component(Math.cos);
      if (east == null || north == null || Math.hypot(east, north) < 0.05) return null;
      return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
    });
  }
  return {
    timezone: closest.timezone,
    elevation: blend(neighbors.map((r) => r.elevation)),
    hourly,
    estimated: true,
  };
}
function useRegionalEstimate() {
  if (point || pointNote.startsWith('Loading')) return;
  const row = regionalEstimate();
  if (!row) return;
  point = row;
  pointAt = gridAt;
  pointNote = 'Map estimate';
  pointChanged();
}
async function loadPoint(force = false) {
  if (offlineMode) return offlinePoint();
  const seq = ++pointSeq,
    k = pointKeyFor(place), ll = place.slice(2, 4);
  pointRequest?.abort();
  let older = cacheGet(k);
  if (
    older &&
    (!weatherCache.displayable(forecastGroup(), older.at, Date.now(), ll) ||
      sampleAt(older.row, hour) < 0 ||
      (older.row.model || 'best_match') !== currentModel.id ||
      !Number.isFinite(older.row.hourly.temperature_2m[sampleAt(older.row, hour)]))
  )
    older = null;
  point = older?.row || null;
  pointAt = older?.at || 0;
  pointNote = older ? 'Saved forecast' : 'Loading point forecast…';
  const checking = modelRuns.check(currentModel, [ll]);
  if (checking) {
    // Keep a saved point visible while checking the publication time.
    pointChanged();
    await checking;
    if (seq !== pointSeq) return;
  }
  if (!force && older && weatherCache.freshAt(forecastGroup(), older.at, Date.now(), ll)) {
    rememberPoint(k, older);
    pointNote = navigator.onLine ? 'Updated' : 'Saved forecast';
    pointChanged();
    return;
  }
  if (!checking) pointChanged();
  const { controller, close } = boundedRequest();
  pointRequest = controller;
  try {
    const {
      rows: [r],
      at,
    } = await forecastSamples([ll], controller.signal, 'Point forecast', force, currentModel, ([row], at) => {
      if (seq !== pointSeq || pointAt >= at) return;
      point = row;
      pointAt = at;
      pointNote = 'Saved forecast';
      rememberPoint(k, { at, row });
      pointChanged();
    });
    if (seq !== pointSeq) return;
    point = r;
    pointAt = at;
    pointNote = navigator.onLine ? 'Updated' : 'Saved forecast';
    storePoint(k, { at: pointAt, row: r });
  } catch {
    if (seq !== pointSeq) return;
    if (!point) {
      point = regionalEstimate();
      if (point) pointAt = gridAt;
    }
    pointNote = point?.estimated ? 'Map estimate' : point ? 'Saved forecast' : 'Point forecast unavailable';
  } finally {
    close();
    if (seq === pointSeq) pointChanged();
  }
}
function hasGridTime(g) {
  return g?.nodes?.some((r) => r && sampleAt(r, stampTime()) >= 0);
}
function covers(g, b) {
  const box = g?.view || g?.bounds;
  return box && box[0] <= b[0] && box[1] <= b[1] && box[2] >= b[2] && box[3] >= b[3];
}
function cancelGrid() {
  gridSeq++;
  gridRequest?.abort();
  if (typeof gridDetail !== 'undefined') gridDetail.cancel();
}
// Align samples to the world, so nearby pans can reuse the same forecasts.
function gridPlan(b, m = currentModel) {
  if (m.domain) return regionalPlan(b, m);
  const dx = b[2] - b[0],
    dy = b[3] - b[1];
  const ll = coords((b[0] + b[2]) / 2, (b[1] + b[3]) / 2),
    km = modelAtlas.spacing(m, ll);
  const circumference = 40075.01669 * Math.cos((ll[0] * Math.PI) / 180);
  const minStep = km / circumference;
  const step = 2 ** Math.ceil(Math.log2(Math.max(dx / 9, dy / 7, minStep)));
  const west = Math.floor(b[0] / step),
    north = Math.max(0, Math.floor(b[1] / step));
  const east = Math.ceil(b[2] / step),
    south = Math.min(1 / step, Math.ceil(b[3] / step));
  const bounds = [west * step, north * step, east * step, south * step];
  const points = [];
  for (let y = north; y <= south; y++)
    for (let x = west; x <= east; x++) {
      const ll = coords(x * step, y * step);
      points.push(ll);
    }
  return { bounds, n: east - west + 1, points, step, floorKm: km, km: step * circumference, model: m.id };
}
function gridPreview(plan, seq, state) {
  return (nodes, at, times) => {
    if (seq !== gridSeq || movingMap || pastMap !== state) return;
    const frame = surfaceFor(plan, nodes, true, at);
    frame.times = times;
    frame.preview = true;
    if (historyMode(state)) state.grid = frame;
    else {
      frame.points = plan.points;
      grid = frame;
      gridAt = at;
    }
    drawField();
  };
}
async function loadGrid(force = false) {
  if (offlineMode) {
    drawField();
    renderInspection();
    return;
  }
  if (movingMap) return;
  cancelGrid();
  const seq = gridSeq;
  if (historyMode(pastMap)) return loadPastGrid(seq, force);
  if (!pastMap && !weatherLayers().length) {
    gridNote = '';
    drawField();
    return;
  }
  const b = box(),
    plan = gridPlan(b), fields = gridFields(pastMap);
  gridDetail.expire();
  if (grid && !gridIncludes(grid, fields)) grid = null;
  if (!plan) {
    grid = null;
    gridNote = 'Outside ' + currentModel.name + ' coverage';
    drawField();
    activity();
    return;
  }
  const checking = modelRuns.check(currentModel, plan.points);
  // On reload show the on-device mesh, including finer samples, while
  // publication times and the latest forecast are still in flight.
  if (!grid && !force) {
    gridRequest = new AbortController();
    const saved = await gridDetail.cachedSurface(plan, gridRequest.signal, pastMap);
    if (seq !== gridSeq || movingMap) return;
    if (saved) {
      grid = saved;
      grid.preview = true;
      gridAt = saved.at;
      gridNote = 'Updating weather…';
      drawField();
    }
  }
  if (checking) {
    await checking;
    if (seq !== gridSeq || movingMap) return;
  }
  const now = Date.now();
  if (
    !force &&
    covers(grid, b) &&
    !grid.partial &&
    grid.step === plan.step &&
    hasGridTime(grid) &&
    grid.points?.every((ll, i) => weatherCache.freshAt(forecastGroup(), grid.times?.[i] ?? gridAt, now, ll))
  ) {
    gridNote = '';
    weatherCache.reuse('Forecast map', grid.nodes.length);
    activity();
    gridRequest = new AbortController();
    return gridDetail.refine(plan, b, gridRequest.signal);
  }
  gridNote = 'Updating weather…';
  activity();
  drawField();
  const { controller, close } = boundedRequest();
  gridRequest = controller;
  try {
    const {
      rows: nodes,
      at,
      error,
      times,
      stale,
    } = await forecastSamples(plan.points, controller.signal, 'Forecast map', force, currentModel,
      covers(grid, b) && hasGridTime(grid) ? null : gridPreview(plan, seq, pastMap), fields);
    if (seq !== gridSeq) return;
    const partial = nodes.includes(null);
    if (!nodes.some(Boolean) || (partial && covers(grid, b) && !grid.partial && hasGridTime(grid))) {
      throw error || Error('Grid incomplete');
    }
    grid = surfaceFor(plan, nodes, partial, at);
    grid.points = plan.points;
    grid.times = times;
    // A partial pan must never extend the lifetime of the reused rows.
    gridAt = at;
    gridNote = partial ? 'Partial weather layer · Check API diagnostics' :
      stale ? 'Saved weather · Update incomplete' : '';
  } catch {
    if (seq !== gridSeq) return;
    if (!covers(grid, b) || !hasGridTime(grid)) {
      const fallback = await gridDetail.cachedSurface(plan, controller.signal, pastMap);
      if (seq !== gridSeq) return;
      grid = fallback;
      if (grid) gridAt = grid.at;
    }
    controller.abort();
    if (grid) grid.preview = false;
    gridNote = grid
      ? grid.partial
        ? 'Cached samples only · Check API diagnostics'
        : 'Saved weather layer · ' + new Date(gridAt).toLocaleDateString('en-GB')
      : 'Weather layer unavailable · Check API diagnostics';
  } finally {
    close();
    if (seq === gridSeq) {
      if (!navigator.onLine) gridNote = !grid ? 'No cached weather here' :
        (grid.partial ? 'Partial weather' : 'Cached weather') + ' · ' + areaTime(gridAt, 'UTC');
      useRegionalEstimate();
      activity();
      if (!controller.signal.aborted && grid) gridDetail.refine(plan, b, controller.signal);
      else {
        drawField();
        renderInspection();
      }
    }
  }
}
