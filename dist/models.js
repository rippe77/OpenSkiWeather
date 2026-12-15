'use strict';
// Coverage and spacing from the Open-Meteo domain definitions and forecast API:
// https://github.com/open-meteo/open-meteo/tree/7baab4b1dcc61889a48df6052d2818ffb66e2de0/Sources/App
// https://open-meteo.com/en/docs . Projections use a spherical Earth.
// A domain is only a spatial filter. A live data check also runs in the picker.
const modelAtlas = (() => {
  const R = 6371229,
    rad = Math.PI / 180,
    { cos, sin, atan2, asin, tan, pow, atan, sqrt } = Math;
  function rotated(pole, meridian) {
    const a = (90 + pole) * rad,
      c = cos(a),
      s = sin(a);
    return {
      forward(lat, lon) {
        const y = lat * rad,
          x = (lon - meridian) * rad;
        return [
          -atan2(cos(y) * sin(x), c * cos(y) * cos(x) + s * sin(y)) / rad,
          asin(s * cos(y) * cos(x) - c * sin(y)) / rad,
        ];
      },
      inverse(x, y) {
        x *= rad;
        y *= rad;
        return [
          asin(s * cos(y) * cos(x) - c * sin(y)) / rad,
          ((meridian - atan2(sin(x), s * tan(y) + c * cos(x)) / rad + 540) % 360) - 180,
        ];
      },
    };
  }
  function conic(lat0, lon0) {
    const n = sin(lat0 * rad),
      f = (R * cos(lat0 * rad) * pow(tan(((90 + lat0) * rad) / 2), n)) / n;
    return {
      forward(lat, lon) {
        const r = f / pow(tan(((90 + lat) * rad) / 2), n),
          a = n * (lon - lon0) * rad;
        return [r * sin(a), -r * cos(a)];
      },
      inverse(x, y) {
        return [(2 * atan(pow(f / Math.hypot(x, y), 1 / n))) / rad - 90, lon0 + atan2(x, -y) / n / rad];
      },
    };
  }
  function equalArea(lat0, lon0) {
    const c = cos(lat0 * rad),
      s = sin(lat0 * rad);
    return {
      forward(lat, lon) {
        const y = lat * rad,
          x = (lon - lon0) * rad,
          k = R * sqrt(2 / (1 + s * sin(y) + c * cos(y) * cos(x)));
        return [k * cos(y) * sin(x), k * (c * sin(y) - s * cos(y) * cos(x))];
      },
      inverse(x, y) {
        const d = Math.hypot(x, y),
          a = 2 * asin(d / (2 * R));
        return d
          ? [
              asin(cos(a) * s + (y * sin(a) * c) / d) / rad,
              lon0 + atan2(x * sin(a), d * c * cos(a) - y * s * sin(a)) / rad,
            ]
          : [lat0, lon0];
      },
    };
  }
  const geographic = { forward: (lat, lon) => [lon, lat], inverse: (x, y) => [y, x] };
  function grid(proj, nx, ny, [west, south], dx, dy = dx) {
    const index = (ll) => {
      const [x, y] = proj.forward(...ll);
      return [(x - west) / dx, (y - south) / dy];
    };
    const node = (i, j) => proj.inverse(west + i * dx, south + j * dy);
    const covers = (ll) => {
      const [i, j] = index(ll);
      return i >= -1e-7 && j >= -1e-7 && i <= nx - 1 + 1e-7 && j <= ny - 1 + 1e-7;
    };
    return { index, node, covers, nx, ny };
  }
  function corners(proj, nx, ny, sw, ne) {
    const a = proj.forward(...sw),
      b = proj.forward(...ne);
    return grid(proj, nx, ny, a, (b[0] - a[0]) / (nx - 1), (b[1] - a[1]) / (ny - 1));
  }
  const regular = (nx, ny, lon, lat, dx, dy = dx) => grid(geographic, nx, ny, [lon, lat], dx, dy);
  const swiss = rotated(43, 190),
    dmi = conic(55.5, -8),
    us = conic(38.5, -97.5);
  const alpine = [-6.46, -4.06],
    conus = grid(us, 1799, 1059, us.forward(21.1381, -122.72), 3000);
  const catalog = [];
  function add(id, name, agency, km, hours, region, summary, domain = null, priority = 0) {
    catalog.push({
      id,
      name,
      agency,
      km,
      hours,
      region,
      summary,
      domain,
      priority,
      covers: (ll) => !domain || domain.covers(ll),
    });
  }
  add(
    'best_match',
    'Best Match',
    'Open-Meteo',
    0,
    168,
    'Worldwide',
    'Automatic blend. Regional forecasts take priority where available. Global models fill later hours and gaps.',
  );
  add(
    'metno_nordic',
    'MET Nordic',
    'MET Norway',
    1,
    60,
    'Nordic countries',
    'Post-processed Nordic forecast. Useful for local temperature, wind and new snow. Snow depth may be missing.',
    corners(conic(63, 15), 1796, 2321, [52.30272, 1.9184653], [72.18527, 41.764282]),
    10,
  );
  add(
    'meteoswiss_icon_ch1',
    'ICON CH1',
    'MeteoSwiss',
    1,
    33,
    'Alps & central Europe',
    'Short-range Alpine detail for wind, snowfall and freezing level. Use CH2 for a longer outlook.',
    grid(swiss, 1089, 705, alpine, 0.01),
    10,
  );
  add(
    'meteoswiss_icon_ch2',
    'ICON CH2',
    'MeteoSwiss',
    2,
    120,
    'Alps & central Europe',
    'Multi-day Alpine outlook with a broader grid than CH1.',
    grid(swiss, 545, 353, alpine, 0.02),
    9,
  );
  add(
    'geosphere_claef_austria',
    'C-LAEF',
    'GeoSphere Austria',
    1,
    60,
    'Central Europe',
    'High-resolution Austrian forecast for short-range mountain weather.',
    corners(geographic, 1300, 945, [43.002, 5.0317], [51.498, 22.5682]),
    5,
  );
  add(
    'icon_d2',
    'ICON-D2',
    'DWD',
    2.2,
    48,
    'Central Europe',
    'Detailed short-range wind, gusts, snow and freezing levels. Uses the published D2 reference grid.',
    regular(1215, 746, -3.94, 43.18, 0.02),
    6,
  );
  add(
    'meteofrance_arome_france_hd',
    'AROME HD',
    'Météo-France',
    1.3,
    48,
    'France & nearby regions',
    'Fine wind and precipitation detail. Choose standard AROME if snowfall is missing.',
    regular(2801, 1791, -12, 37.5, 0.01),
    4,
  );
  add(
    'meteofrance_arome_france',
    'AROME',
    'Météo-France',
    2.5,
    48,
    'France & nearby regions',
    'Short-range precipitation, snowfall and wind around the French ranges.',
    regular(1121, 717, -12, 37.5, 0.025),
    5,
  );
  add(
    'italia_meteo_arpae_icon_2i',
    'ICON 2I',
    'ItaliaMeteo / ARPAE',
    2,
    72,
    'Italy & surrounding ranges',
    'Useful for the southern Alps and Apennines, including snow depth and freezing level.',
    regular(761, 761, 3, 33.7, 0.025, 0.02),
    4,
  );
  add(
    'ukmo_uk_deterministic_2km',
    'UKV',
    'UK Met Office',
    2,
    54,
    'Britain & Ireland',
    'Short-range regional forecast with visibility and gusts. Includes neighbouring waters.',
    grid(equalArea(54.9, -2.5), 1042, 970, [-1158000, -1036000], 2000),
    3,
  );
  add(
    'dmi_harmonie_arome_europe',
    'DMI HARMONIE',
    'DMI',
    2,
    60,
    'Northern & central Europe',
    'Useful for wind, visibility and precipitation across northern Europe.',
    grid(dmi, 1906, 1606, dmi.forward(39.671, -25.421997), 2000),
    3,
  );
  add(
    'knmi_harmonie_arome_netherlands',
    'KNMI NL',
    'KNMI',
    2,
    60,
    'Benelux',
    'Detailed Low Countries forecast for wind and precipitation.',
    regular(390, 390, 0, 49, 0.029, 0.018),
    5,
  );
  add(
    'knmi_harmonie_arome_europe',
    'KNMI Europe',
    'KNMI',
    5.5,
    60,
    'North-west Europe',
    'Broader HARMONIE grid covering parts of northern Europe.',
    corners(rotated(-35, -8), 676, 564, [39.740627, -25.162262], [62.619324, 38.75702]),
    1,
  );
  add(
    'icon_eu',
    'ICON-EU',
    'DWD',
    7,
    120,
    'Europe',
    'Multi-day European overview for fronts, snow and wind. Uses the published ICON-EU reference grid.',
    regular(1377, 657, -23.5, 29.5, 0.0625),
    3,
  );
  add(
    'jma_msm',
    'JMA MSM',
    'Japan Meteorological Agency',
    5,
    78,
    'Japan & nearby areas',
    'Regional Japanese model for precipitation and new snow. Gusts and snow depth can be missing.',
    regular(481, 505, 120, 22.4, 0.0625, 0.05),
    10,
  );
  add(
    'gem_hrdps_west',
    'HRDPS West',
    'Environment Canada',
    1,
    48,
    'Western Canada',
    'Detailed forecast over the western Canadian mountains.',
    grid(rotated(33.443381, 86.463574), 1330, 1180, [-22.18489, 5.308595 - 1180 * 0.00899], 0.00899),
    10,
  );
  add(
    'gem_hrdps_continental',
    'HRDPS',
    'Environment Canada',
    2.5,
    48,
    'Canada & northern US',
    'Short-range wind and snow guidance for Canadian ranges.',
    corners(rotated(-36.0885, 245.305), 2540, 1290, [39.626034, -133.62952], [47.876457, -40.708557]),
    7,
  );
  add(
    'ncep_rrfs_conus',
    'RRFS',
    'NOAA / NCEP',
    3,
    84,
    'Contiguous US & fringes',
    'Regional storm, snowfall and wind forecast. Includes parts of southern Canada.',
    conus,
    8,
  );
  add(
    'gfs_hrrr',
    'HRRR',
    'NOAA / NCEP',
    3,
    48,
    'Contiguous US & fringes',
    'Short-range US model for rapidly changing precipitation and wind.',
    conus,
    6,
  );
  add(
    'ecmwf_ifs',
    'IFS HRES',
    'ECMWF',
    9,
    168,
    'Worldwide',
    'Global forecast for large weather systems and the medium range. Grid spacing varies with location.',
    null,
    8,
  );
  add(
    'icon_global',
    'ICON Global',
    'DWD',
    13,
    168,
    'Worldwide',
    'Global comparison for fronts, wind and freezing levels.',
    null,
    6,
  );
  add(
    'gfs_global',
    'GFS',
    'NOAA / NCEP',
    13,
    168,
    'Worldwide',
    'Global outlook with broad variable coverage, including gusts and visibility.',
    null,
    7,
  );
  add(
    'ukmo_global_deterministic_10km',
    'UKMO Global',
    'UK Met Office',
    10,
    168,
    'Worldwide',
    'Global outlook for precipitation, visibility and wind.',
    null,
    5,
  );
  add(
    'gem_global',
    'GEM Global',
    'Environment Canada',
    15,
    168,
    'Worldwide',
    'Global Canadian forecast for large-scale systems and snow.',
    null,
    4,
  );
  add(
    'ecmwf_ifs025',
    'IFS 0.25°',
    'ECMWF',
    25,
    168,
    'Worldwide',
    'Coarser IFS output for a synoptic view. Less suitable for valley-scale decisions.',
  );
  add(
    'ecmwf_aifs025_single',
    'AIFS',
    'ECMWF',
    25,
    168,
    'Worldwide',
    'AI-based global forecast. Use for broad patterns. Some surface fields are missing.',
  );
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const best = catalog[0];
  function at(ll) {
    return catalog.filter((m) => m.covers(ll));
  }
  function spacing(model, ll, lead = 0) {
    if (model.km) return model.km;
    const [lat, lon] = ll;
    const has = (id) => byId.get(id).covers(ll);
    if (lat >= 54.9 && has('metno_nordic') && lead < 60) return 1;
    if (lead < 48 && (has('icon_d2') || (lat >= 49.35 && lat < 53.79 && lon >= 2.19 && lon < 7.66))) return 2;
    if (lead < 48 && lat > 42.1 && lat < 51.32 && lon > -6.18 && lon < 8.35) return 1.5;
    if (lead < 54 && lat > 49 && lat < 61.5 && lon > -11 && lon < 2.5 && has('ukmo_uk_deterministic_2km'))
      return 2;
    if (lead < 60 && lat >= 44 && lat < 66 && has('dmi_harmonie_arome_europe')) return 2;
    if (lead < 84 && has('ncep_rrfs_conus')) return 3;
    if (lead < 78 && has('jma_msm')) return 5;
    return lead < 120 && has('icon_eu') ? 7 : 9;
  }
  return { catalog, byId, best, at, spacing };
})();
let currentModel = modelAtlas.best;
const modelKey = (prefix, m = currentModel) => (m === modelAtlas.best ? prefix : prefix + '@' + m.id);
const forecastGroup = (m = currentModel) => modelKey('forecast-v1', m);
const pointKeyFor = (p, m = currentModel) => modelKey(locationKey(p), m);

// Construct a nested lattice in the regional projection. Every child grid
// reuses the parent nodes. The same addresses serve all map fields and hours.
function regionalPlan(b, m, limit = 9) {
  const g = m.domain,
    [west, north, east, south] = b;
  const project = (x, y) => g.index(coords(x, y));
  const points = [];
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (let j = 0; j <= 8; j++)
    for (let i = 0; i <= 8; i++) {
      if (i && j && i !== 8 && j !== 8) continue;
      const [x, y] = project(west + (i * (east - west)) / 8, north + (j * (south - north)) / 8);
      x0 = Math.min(x, x0);
      x1 = Math.max(x, x1);
      y0 = Math.min(y, y0);
      y1 = Math.max(y, y1);
    }
  // A wrapping or worldwide view still has to cover the domain, but never
  // request samples outside its index range.
  if (east - west >= 0.5 || !Number.isFinite(x0 + x1 + y0 + y1)) {
    x0 = y0 = 0;
    x1 = g.nx - 1;
    y1 = g.ny - 1;
  }
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(g.nx - 1, x1);
  y1 = Math.min(g.ny - 1, y1);
  if (x0 > x1 || y0 > y1) return null;
  const stride =
    2 ** Math.max(0, Math.ceil(Math.log2(Math.max((x1 - x0) / limit, (y1 - y0) / (limit - 2), 1))));
  function axis(lo, hi, n) {
    const out = [];
    for (let v = Math.floor(lo / stride) * stride; v <= Math.ceil(hi / stride) * stride; v += stride)
      out.push(Math.min(n - 1, v));
    if (out.length === 1) {
      if (out[0] === n - 1) out.unshift(Math.max(0, out[0] - stride));
      else out.push(Math.min(n - 1, out[0] + stride));
    }
    return [...new Set(out)];
  }
  const xs = axis(x0, x1, g.nx),
    ys = axis(y0, y1, g.ny).reverse();
  const bounds = b.slice();
  let dx = 0,
    dy = 0;
  const xy = [];
  for (const j of ys)
    for (const i of xs) {
      const ll = g.node(i, j),
        [x, y] = world({ lat: ll[0], lng: ll[1] });
      for (const k of [xy.length - 1, xy.length - xs.length]) {
        if (k < 0 || (k === xy.length - 1 && xy.length % xs.length === 0)) continue;
        dx = Math.max(dx, Math.abs(x - xy[k][0]));
        dy = Math.max(dy, Math.abs(y - xy[k][1]));
      }
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
      xy.push([x, y]);
      points.push(ll);
    }
  return {
    bounds,
    view: b,
    n: xs.length,
    step: stride,
    points,
    model: m.id,
    layout: { xs, ys, dx, dy },
    km: stride * m.km,
  };
}
function nativeCandidates(plan, b, detail) {
  const { xs, ys } = plan.layout,
    domain = modelAtlas.byId.get(plan.model).domain;
  if (detail === 'base' || plan.step === 1) return [];
  const candidates = [];
  for (let j = 0; j < ys.length * 2 - 1; j++)
    for (let i = 0; i < xs.length * 2 - 1; i++) {
      const centre = i % 2 && j % 2;
      if (!(i % 2 || j % 2) || (!centre && detail !== 'fine')) continue;
      const mid = (arr, k) => Math.floor((arr[Math.floor(k / 2)] + arr[Math.ceil(k / 2)]) / 2);
      const u = mid(xs, i),
        v = mid(ys, j);
      if ((i % 2 && xs.includes(u)) || (j % 2 && ys.includes(v))) continue;
      const ll = domain.node(u, v),
        [x, y] = world({ lat: ll[0], lng: ll[1] });
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      candidates.push({ ll, rank: Math.hypot(i - xs.length + 1, j - ys.length + 1) + (centre ? 0 : 100) });
    }
  return candidates
    .sort((a, b) => a.rank - b.rank)
    .slice(0, detail === 'fine' ? 144 : 44)
    .map((p) => p.ll);
}
function surfaceCell(surface, x, y, nodes = surface.nodes) {
  const {
    n,
    bounds: [w, t, e, s],
    layout,
  } = surface;
  if (!layout)
    return gridCell(((x - w) / (e - w)) * (n - 1), ((y - t) / (s - t)) * (nodes.length / n - 1), n, nodes);
  const g = modelAtlas.byId.get(surface.model).domain;
  const [i, j] = g.index(coords(x, y));
  function fractional(a, v) {
    for (let k = 1; k < a.length; k++) {
      const t = (v - a[k - 1]) / (a[k] - a[k - 1]);
      if (t >= -1e-8 && t <= 1 + 1e-8) return k - 1 + Math.min(1, Math.max(0, t));
    }
    return -1;
  }
  return gridCell(fractional(layout.xs, i), fractional(layout.ys, j), n, nodes);
}
function inModelDomain(surface, x, y) {
  if (surface.clip) {
    const [w, t, e, s] = surface.clip;
    if (x < w || y < t || x > e || y > s) return false;
  }
  if (!surface.layout) return true;
  return modelAtlas.byId.get(surface.model).covers(coords(x, y));
}
function surfaceFor(plan, nodes, partial, at) {
  const { bounds, n, step, layout, model, km, view } = plan;
  return {
    bounds,
    n,
    step,
    nodes,
    partial,
    at,
    layout,
    model,
    km,
    view,
    points: layout ? plan.points : undefined,
  };
}
function forecastLimit(row) {
  if (!row) return -1;
  const h = row.hourly;
  return h.temperature_2m.findLastIndex(Number.isFinite);
}
