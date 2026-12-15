'use strict';
// Japan Meteorological Agency publishes these products as georeferenced PNGs.
// Use only published colour intervals. Keep the raster separate from the model grid.
const jmaData = (() => {
  const rain = [1, 5, 10, 20, 30, 50, 80];
  const colours = ['#f2f2ff', '#a0d2ff', '#218cff', '#0041ff', '#faf500', '#ff9900', '#ff2800', '#b40068'];
  const products = {
    jmaRadar: {
      name: 'JMA Radar', grid: '250 m', icon: 'satellite', metric: 'precip',
      path: 'nowc', page: 'nowc', element: 'hrpns', unit: 'mm/h', limits: rain,
      note: 'Radar and nowcast over land. Every 5 min, up to 30 min ahead.',
    },
    jmaRain: {
      name: 'JMA Precipitation', grid: '1 km', icon: 'cloud-rain', metric: 'precip',
      path: 'rasrf', page: 'kaikotan', element: 'rasrf', unit: 'mm', limits: rain,
      note: 'Total precipitation in the preceding hour, including snow as water equivalent.',
    },
    jmaSnow: {
      name: 'JMA Snowfall', grid: '5 km', icon: 'snowflake', metric: 'snow',
      path: 'snow', page: 'snow', element: 'snowf03h', unit: 'cm / 3 h', limits: [3, 5, 10, 15, 20, 25, 30],
      note: 'Estimated new snow in the period ending at the selected time.',
    },
    jmaDepth: {
      name: 'JMA Snow Depth', grid: '5 km', icon: 'ruler', metric: 'depth',
      path: 'snow', page: 'snow', element: 'snowd', unit: 'cm', limits: [5, 20, 50, 100, 150, 200],
      note: 'Estimated snow on the ground. Local depths can vary across a 5 km cell.',
    },
  };
  const periods = {
    3: products.jmaSnow.limits,
    6: [5, 10, 15, 20, 25, 30, 40],
    24: [10, 20, 30, 40, 50, 60, 70],
  };
  // Broad coastal margins include the ski areas while excluding the rest of the MSM domain.
  function covers(lat, lon) {
    lon = ((lon + 540) % 360 + 360) % 360 - 180;
    return [
      [40.9, 45.9, 139.1, 146.4], [36.8, 41.7, 137.5, 142.6],
      [34.4, 37.9, 135.3, 141.5], [33.1, 36.5, 130.7, 136.9],
      [30, 34.6, 128.3, 132.4], [32, 34.1, 132.1, 134.9],
      [33.9, 34.9, 129, 130], [28.8, 30.5, 128.5, 131.5],
      [25.8, 29.1, 126.3, 130.6], [23.8, 26, 122.6, 126.7],
      [31.9, 34.6, 138.5, 140.6], [26, 28.1, 141.5, 143],
    ].some(([s, n, w, e]) => lat >= s && lat <= n && lon >= w && lon <= e);
  }
  const base = 'https://www.jma.go.jp/bosai/jmatile/data/';
  function indices(product) {
    const suffixes = product.path === 'nowc' ? ['_N1', '_N2'] : [''];
    return suffixes.map((suffix) => base + product.path + '/targetTimes' + suffix + '.json');
  }
  function parse(s) {
    if (typeof s !== 'string' || !/^\d{14}$/.test(s)) return NaN;
    const date = new Date(s.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6Z'));
    return date.getTime() / 1000;
  }
  function times(product, entries) {
    const frames = new Map();
    for (const row of entries) {
      if (!Array.isArray(row?.elements) || !row.elements.includes(product.element)) continue;
      const t = parse(row.validtime), run = parse(row.basetime), lead = t - run;
      const member = row.member || 'none';
      if (!Number.isFinite(lead) || lead < 0 || !['none', 'immed'].includes(member)) continue;
      if (lead > (product.path === 'nowc' ? 1800 : 21600)) continue;
      const old = frames.get(t);
      if (old && old.run >= run) continue;
      frames.set(t, { t, run, prefix: base + [product.path, row.basetime, member, row.validtime,
        'surf', product.element].join('/') + '/' });
    }
    const sorted = [...frames.values()].sort((a, b) => a.t - b.t);
    const latest = sorted.findLast((f) => f.t === f.run);
    if (!latest) return [];
    // Analyses can be newer than the forecast run. Never show an older
    // forecast as a past observation. Archived rain frames use half-hour slots.
    return sorted.filter((f) => {
      if (f.t > latest.t) return true;
      if (f.t !== f.run) return false;
      if (f === latest || product.path !== 'rasrf') return true;
      return latest.t - f.t <= 12 * 3600 && f.t % 3600 === 0;
    });
  }
  function tilePlan(bounds, zoom) {
    // All four JMA image types use zoomUse="even", maxNativeZoom=10.
    // Odd levels can return HTTP 200 with a transparent placeholder.
    let z = Math.max(4, Math.min(10, Math.floor(zoom / 2) * 2));
    const [west, north, east, south] = bounds;
    const shift = Math.round((west + east) / 2 - 0.88);
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
    for (; z >= 4; z -= 2) {
      const n = 2 ** z;
      const x = Math.floor(clamp(west - shift, 0.835, 0.926) * n);
      const y = Math.floor(clamp(north, 0.35, 0.45) * n);
      const w = Math.ceil(clamp(east - shift, 0.835, 0.926) * n) - x;
      const h = Math.ceil(clamp(south, 0.35, 0.45) * n) - y;
      if (w * h <= 36 && w <= 15 && h <= 15 && w > 0 && h > 0)
        return { z, x, y, w, h, left: (x + shift * n) * 256, top: y * 256, units: n * 256 };
    }
  }
  function band(p, pixel) {
    if (pixel[3] !== 255) return '';
    const rgb = '#' + Array.from(pixel.slice(0, 3), (v) => v.toString(16).padStart(2, '0')).join('');
    const a = p.limits;
    const i = colours.slice(-a.length - 1).indexOf(rgb);
    if (i < 0) return '';
    const range = i === 0 ? '<' + a[0] : i === a.length ? '≥' + a.at(-1) : a[i - 1] + '–' + a[i];
    return range + ' ' + p.unit;
  }
  return { products, periods, covers, indices, times, tilePlan, colours, band };
})();
