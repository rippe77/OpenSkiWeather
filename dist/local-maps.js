'use strict';
// Fixed origins only. Coalesce identical requests and evict failed attempts.
const localNet = (() => {
  const cache = new Map();
  // Exclude personal point lookups, warning bulletins and large
  // historical CSV files from persistent storage.
  const stations = new Set(['IEM', 'FMI', 'SMHI', 'JMA', 'USDA', 'GeoSphere', 'MeteoSwiss', 'Snowy Hydro']);
  const directories = new Set(['regions.json','snotel.json','swiss-stations.json','sweden-snow.json']);
  function get(url, provider, ttl = 300, format = 'json', extra = {}) {
    if (stations.has(provider) && url.startsWith('https://') && !url.includes('lat_lon=') &&
        !url.endsWith('_recent.csv') && format !== 'headers') {
      return liveCache.read(url, {provider, label: 'Station data', kind: 'station', ttl}, async blob => {
        const text = await blob.text();
        if (!text.trim() || /^\s*(?:<!doctype html|<html)/i.test(text) ||
            (provider === 'FMI' && /<(?:\w+:)?(?:Service)?ExceptionReport\b/i.test(text)))
          throw Error('Invalid station data');
        if (format !== 'json') return text;
        const data = JSON.parse(text);
        if (!data || typeof data !== 'object' || data.error) throw Error('Invalid station data');
        return data;
      });
    }
    const item = cache.get(url);
    if (item?.expires > Date.now()) {
      apiMonitor.reused?.(provider, 'memory');
      return item.task;
    }
    const request = () => apiMonitor.fetchJSON(
      url,
      AbortSignal.timeout(22000),
      { provider, label: provider + ' · regional data', format, ...extra },
      (d) => d,
    );
    const task = directories.has(url) ? liveCache.directory(url,provider,request) : request();
    cache.set(url, { task, expires: Date.now() + ttl * 1000 });
    // Keep at most one long MeteoSwiss year-to-date CSV in memory.
    if (url.endsWith('_recent.csv'))
      for (const key of cache.keys()) {
        if (key !== url && key.endsWith('_recent.csv')) cache.delete(key);
      }
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    task.catch(() => {
      if (cache.get(url)?.task === task) cache.delete(url);
    });
    return task;
  }
  const center = () => {
    const p = glReady ? gl.getCenter() : map.getCenter();
    return [p.lat, ((((p.lng + 540) % 360) + 360) % 360) - 180];
  };
  const inBox = ([a, b], [w, s, e, n]) => a >= s && a <= n && b >= w && b <= e;
  const iso = (t) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
  const day = (t) => iso(t).slice(0, 10);
  return { get, center, inBox, iso, day };
})();

const localMaps = (() => {
  const { get, center, inBox, iso, day } = localNet;
  const products = {};
  const regions = {
    eu: [-11, 35, 34, 72],
    fi: [19, 59, 32, 70.6],
    lap: [20, 65.6, 32, 70.6],
    no: [4, 57.8, 31.8, 71.5],
    us: [-130, 23, -60, 49.05],
    ca: [-141, 41, -52, 65],
  };
  function allowed(id, p = center()) {
    if (jmaData.products[id]) return jmaData.covers(...p);
    const region = products[id]?.region;
    if (!region) return true;
    const cc = typeof regionalBulletins === 'undefined' ? '' : regionalBulletins.country(p);
    if (cc && ['no', 'fi', 'lap'].includes(region)) {
      if (region === 'no') return cc === 'NO' && p[0] < 72;
      if (region === 'lap') return cc === 'FI' && inBox(p, regions.lap);
      if (region === 'fi' && cc !== 'FI') return false;
    }
    if (region === 'us' && cc === 'CA') return false;
    if (region === 'us' && cc === 'US') return inBox(p, regions.us);
    if (region === 'ca' && cc === 'US' && p[0] < 45) return false;
    if (region === 'no' && ((p[0] < 68 && p[1] > 18) || (p[0] < 63 && p[1] > 13))) return false;
    if (region === 'us' && p[1] > -95 && p[0] > 45.1) return false;
    return inBox(p, regions[region]);
  }
  const dbz = [
    '#7381c8',
    '#5bc7fe',
    '#3bdccc',
    '#2ac66a',
    '#a7d61d',
    '#fada25',
    '#ff952b',
    '#ef4847',
    '#bd1e7a',
    '#fc96ee',
  ];
  const rate = ['#009424', '#45c000', '#c3e400', '#ffb006', '#ff4730', '#e70000', '#9c0000'];
  const water = [0.2, 0.5, 1, 2, 5, 10, 20];
  const depth = ['#ccf57a', '#d9ffff', '#b3ffff', '#80ebff', '#40ccff', '#0099ff', '#0019ff', '#000099'];
  const fresh = [depth[0], '#e5e5e5', ...depth.slice(1)];
  const geo = 'https://geo.weather.gc.ca/geomet?';
  const nve = 'https://kart.nve.no/enterprise/services/seNorgeGrid_png/ImageServer/WMSServer?';
  const nohrsc =
    'https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer';
  const nasa = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/';
  const links = {
    FMI: 'https://en.ilmatieteenlaitos.fi/open-data',
    OPERA: 'https://www.eumetnet.eu/observations/',
    MRMS: 'https://www.nssl.noaa.gov/projects/mrms/',
    ECCC: 'https://weather.gc.ca/radar/index_e.html',
    NVE: 'https://www.senorge.no/',
    NOAA: 'https://www.nohrsc.noaa.gov/nsa/',
    NASA: 'https://worldview.earthdata.nasa.gov/',
  };
  function product(id, name, provider, region, field, unit, colors, labels, note, options = {}) {
    const raw = ['FMI', 'OPERA', 'MRMS'].includes(provider);
    const daily = ['NVE'].includes(provider) || id === 'snowCover';
    const icon = /snow|depth|swe|wetness/i.test(id) ? 'snowflake' : 'cloud-rain';
    products[id] = {
      id,
      name,
      local: true,
      region,
      provider,
      href: links[provider],
      title: name,
      field,
      grid: '1 km',
      unit,
      colors,
      labels,
      note,
      icon,
      metric: icon === 'snowflake' ? 'depth' : 'precip',
      raw,
      daily,
      size: 512,
      maxZoom: 9,
      maxAge: daily ? 86400 * 4 : 5400,
      phase: daily ? 'Daily model' : 'Radar',
      ...options,
    };
    if (id === 'imerg') products[id].title = 'NASA · IMERG';
    if (id === 'snowCover') products[id].title = 'NASA · VIIRS snow';
    if (id === 'opera') products[id].title = 'OPERA · EU radar';
    if (id === 'operaTotal') products[id].title = 'OPERA · 1 h';
    if (id === 'usType' || id === 'usRate') products[id].title = 'NOAA · ' + name;
    layerHelp.tips[id] = note + ' Source · ' + provider + '. Blank areas may have no coverage.';
  }
  const echo =
    'Radar reflectivity every 5 min. Mountains may block the beam. Stronger echoes often indicate heavier precipitation.';
  product('fiRadar', 'FMI radar', 'FMI', 'fi', 'dbzh', 'dBZ', dbz, ['−5', '10', '25', '40+'], echo, {
    grid: '250 m',
  });
  for (const [site, name] of [
    ['filuo', 'Luosto'],
    ['fikau', 'Kaunispää'],
  ])
    product(
      site,
      name + ' · type',
      'FMI',
      'lap',
      site,
      'aloft',
      ['#51d46e', '#d383fa', '#66d5fb', '#ffd453', '#ee6560'],
      ['Rain', 'Wet', 'Dry', 'Graupel', 'Hail'],
      'Radar classification at beam height. Wet and dry refer to snow in the air. Surface conditions can differ.',
      { grid: '250 m' },
    );
  for (const h of [1, 3, 6, 12, 24])
    product(
      'fiRain' + h,
      'FMI total · ' + h + ' h',
      'FMI',
      'fi',
      h,
      'mm',
      rate,
      water,
      'Radar precipitation over the preceding ' +
        h +
        ' hours. Water equivalent, including snow. Updated hourly.',
      { maxAge: 10800, phase: 'Radar total' },
    );
  product(
    'opera',
    'Europe radar',
    'OPERA',
    'eu',
    'dbzh',
    'dBZ',
    dbz,
    ['−5', '10', '25', '40+'],
    echo + ' EUMETNET OPERA · CC BY 4.0.',
  );
  product(
    'operaTotal',
    'Europe · 1 h',
    'OPERA',
    'eu',
    'acrr',
    'mm',
    rate,
    water,
    'Radar precipitation over the previous hour, expressed as water. EUMETNET OPERA · CC BY 4.0.',
    { maxAge: 10800, phase: 'Radar total' },
  );
  product(
    'usRate',
    'MRMS rate',
    'MRMS',
    'us',
    'PrecipRate',
    'mm/h',
    rate,
    water,
    'NOAA radar precipitation rate, sampled every two minutes. Snow is expressed as liquid equivalent.',
  );
  product(
    'usType',
    'MRMS type',
    'MRMS',
    'us',
    'PrecipFlag',
    'class',
    ['#39c487', '#58c5ff', '#f88d39', '#eb4059'],
    ['Rain', 'Snow', 'Storm', 'Hail'],
    'NOAA precipitation classification. Convective and hail flags describe radar signatures.',
  );
  product(
    'caType',
    'ECCC type',
    'ECCC',
    'ca',
    'Radar_1km_SfcPrecipType',
    'surface',
    ['#379bf4', '#ba67cf', '#02c505', '#fe3537'],
    ['Snow', 'Mix', 'Rain', 'Freezing'],
    'Surface precipitation type estimate. Deeper colours indicate higher rates. Yellow indicates ice pellets.',
  );
  product(
    'caSnow',
    'ECCC snow',
    'ECCC',
    'ca',
    'RADAR_1KM_RSNO',
    'cm/h',
    [
      '#92cffd',
      '#00d9f7',
      '#00ed25',
      '#067a00',
      '#fffc00',
      '#ff8e00',
      '#ff0000',
      '#ff008c',
      '#9c31bb',
      '#33004d',
    ],
    ['Light', 'Heavy'],
    'Snowfall rate assuming radar echoes represent snow. Check precipitation type too.',
  );
  product(
    'caRain',
    'ECCC rain',
    'ECCC',
    'ca',
    'RADAR_1KM_RRAI',
    'mm/h',
    [
      '#92cffd',
      '#00d9f7',
      '#00ed25',
      '#067a00',
      '#fffc00',
      '#ff8e00',
      '#ff0000',
      '#ff008c',
      '#9c31bb',
      '#33004d',
    ],
    ['Light', 'Heavy'],
    'Precipitation rate assuming rain. Check precipitation type too.',
  );
  product(
    'caNext',
    'ECCC +72 min',
    'ECCC',
    'ca',
    'Radar_1km_dBZ-Extrapolation',
    'dBZ',
    [
      '#92cffd',
      '#00d9f7',
      '#00ed25',
      '#067a00',
      '#fffc00',
      '#ff8e00',
      '#ff0000',
      '#ff008c',
      '#9c31bb',
      '#33004d',
    ],
    ['Weak', 'Strong'],
    'Play to project the latest echoes forward. Extrapolation does not predict new cells.',
  );
  for (const [id, name, field, colors, labels, unit, note] of [
    ['noDepth', 'Snow depth', 'sd', depth, ['Bare', '25', '100', '400+'], 'cm', 'Modelled total snow depth.'],
    [
      'noSwe',
      'Snow water',
      'swe',
      depth,
      ['Bare', '50', '250', '2k+'],
      'mm',
      'Water stored in the snowpack, expressed as liquid depth.',
    ],
    [
      'noSnow1',
      'New snow · 24 h',
      'sdfsw',
      fresh,
      ['Bare', '0', '10', '75+'],
      'cm',
      'Modelled fresh snow over one day.',
    ],
    [
      'noSnow3',
      'New snow · 72 h',
      'sdfsw3d',
      fresh,
      ['Bare', '0', '10', '75+'],
      'cm',
      'Modelled fresh snow over three days.',
    ],
    [
      'noWetness',
      'Snow wetness',
      'lwc',
      ['#ccf57a', '#ffff00', '#dea3ff', '#91deff'],
      ['Bare', 'Wet', 'Moist', 'Dry'],
      'pack',
      'Modelled liquid water content in the snowpack.',
    ],
  ])
    product(
      id,
      name,
      'NVE',
      'no',
      field,
      unit,
      colors,
      labels,
      note + ' Daily estimate from NVE / seNorge. Local wind redistribution can be substantial.',
      { title: 'NVE · ' + name },
    );
  for (const [id, name, field, unit, colors] of [
    [
      'usDepth',
      'US snow depth',
      2,
      'cm',
      [
        '#abc1bf',
        '#66c1c4',
        '#63a9cb',
        '#5079c8',
        '#3c3fc2',
        '#5720c3',
        '#7d01bb',
        '#b404b1',
        '#a91377',
        '#992b50',
        '#8b4545',
      ],
    ],
    [
      'usSwe',
      'US snow water',
      6,
      'mm',
      [
        '#80a5c0',
        '#5f7eb5',
        '#4448ab',
        '#462ca7',
        '#501490',
        '#8722a4',
        '#9b3394',
        '#bd589a',
        '#bd7290',
        '#c38e96',
        '#b39e99',
      ],
    ],
  ])
    product(
      id,
      name,
      'NOAA',
      'us',
      field,
      unit,
      colors,
      ['1', '10', '50', '150', '500', '1k+'],
      'Latest NOAA NOHRSC analysis. ' +
        (field === 6 ? 'Water stored in the snowpack.' : 'Estimated snowpack thickness.'),
      { maxAge: 129600, phase: 'Analysis', size: 256 },
    );
  product(
    'snowCover',
    'Snow cover',
    'NASA',
    null,
    'VIIRS_NOAA20_NDSI_Snow_Cover',
    'NDSI',
    ['#f0f089', '#f0d289', '#f0b489', '#f09689', '#f08081', '#ff0000'],
    ['1', '40', '70', '100'],
    'Daily NASA VIIRS snow index, scaled 1–100. The 375 m sensor data is resampled for the map. Higher values indicate a stronger snow signal. Cloud, darkness and missing scans can hide snow.',
    { phase: 'Daily scan', grid: '375 m', maxZoom: 8, size: 256 },
  );
  product(
    'imerg',
    'Satellite rain',
    'NASA',
    null,
    'IMERG_Precipitation_Rate_30min',
    'mm/h',
    rate,
    water,
    'NASA IMERG satellite precipitation estimate. Half-hourly images arrive several hours late. Snowfall estimates are uncertain.',
    { phase: 'Delayed', grid: '10 km', maxZoom: 6, size: 256, maxAge: 86400 },
  );
  for (const p of Object.values(products)) if (p.provider === 'NASA') p.base = nasa + p.field + '/default/';
  Object.assign(liveData.products, products);

  function filename(s, t) {
    const date = day(t).replaceAll('-', '/'),
      ts = iso(t).replace(/[-:]/g, '').slice(0, 13);
    const file = ts.replace('T', '');
    if (s.provider === 'OPERA')
      return (
        'https://s3.r1.cloud.eumetsat.int/openradar-24h/' +
        date +
        '/OPERA/COMP/OPERA@' +
        ts +
        '@0@' +
        s.field.toUpperCase() +
        '.tiff'
      );
    if (s.provider === 'MRMS') {
      const field = s.field + '_00.00';
      return (
        'https://noaa-mrms-pds.s3.amazonaws.com/CONUS/' +
        field +
        '/' +
        file.slice(0, 8) +
        '/MRMS_' +
        field +
        '_' +
        ts.replace('T', '-') +
        '00.grib2.gz'
      );
    }
    const root = 'https://fmi-opendata-radar-geotiff.s3.eu-west-1.amazonaws.com/' + date + '/';
    if (typeof s.field === 'number')
      return root + 'finradfast/' + file + '_composite_cappi_600_acrr' + s.field + 'h_finradfast_qc.tif';
    if (s.id === 'fiRadar') return root + 'finrad/' + file + '_finland_cappi_600_dbzh_finrad_qc.tif';
    return (
      root +
      s.id +
      '/' +
      file +
      '_' +
      s.id +
      '_ppi_' +
      (s.id === 'filuo' ? '0.1' : '0.3') +
      '_hclass_finrad_qc.tif'
    );
  }
  async function frames(s) {
    let end = Date.now() / 1000,
      step = 300,
      count = 13,
      run;
    if (s.provider === 'NASA') {
      const headers = await get(
        s.base + 'GoogleMapsCompatible_Level' + s.maxZoom + '/0/0/0.png',
        'NASA',
        180,
        'headers',
      );
      end = Date.parse(headers.get('layer-time-actual')) / 1000;
      step = s.daily ? 86400 : 1800;
      if (s.daily) end = Math.min(end, Math.floor(Date.now() / 86400000) * 86400 - 86400);
      count = s.daily ? 7 : 13;
    } else if (s.provider === 'NVE') {
      end = Math.floor(end / 86400) * 86400 - 86400;
      count = 7;
      step = 86400;
    } else if (s.provider === 'NOAA') {
      const data = await get(
        nohrsc +
          '/' +
          s.field +
          '/query?where=1%3D1&returnGeometry=false&outFields=idp_validtime,idp_issueddate,name&f=json',
        'NOAA',
      );
      end = Number(data.features[0].attributes.idp_validtime) / 1000;
      count = 1;
    } else if (s.provider === 'ECCC') {
      const xml = await get(
        geo + 'service=WMS&version=1.3.0&request=GetCapabilities&layer=' + s.field,
        'ECCC',
        120,
        'xml',
      );
      const dim = new DOMParser()
        .parseFromString(xml, 'application/xml')
        .querySelector('Dimension[name="time"]');
      const [a, b] = dim.textContent.trim().split('/');
      end = Date.parse(b) / 1000;
      if (s.id === 'caNext') run = Date.parse(a) / 1000;
      step = 360;
      count = Math.min(31, 1 + Math.round((end - Date.parse(a) / 1000) / step));
    } else {
      const hourly = typeof s.field === 'number' || s.field === 'acrr';
      step = hourly ? 3600 : s.provider === 'MRMS' ? 120 : 300;
      const lag = hourly ? 900 : s.provider === 'MRMS' ? 300 : s.provider === 'OPERA' ? 720 : 360;
      end = Math.floor((end - lag) / step) * step;
      count = hourly ? 12 : 16;
    }
    if (!Number.isFinite(end) || end > Date.now() / 1000 + 4800 || !(count > 0)) return [];
    return Array.from({ length: count }, (_, i) => {
      const t = end - step * (count - 1 - i);
      return { t, run: run ?? t, prefix: s.raw ? filename(s, t) : s.id + '-' + t + '-' + (run || '') };
    });
  }
  function address(s, f, p, col, row) {
    const n = 2 ** p.z,
      x = (((p.x + col) % n) + n) % n,
      y = p.y + row;
    const time = s.daily ? day(f.t) : iso(f.t);
    if (s.base)
      return s.base + time + '/GoogleMapsCompatible_Level' + s.maxZoom + '/' + [p.z, y, x].join('/') + '.png';
    const edge = (v) => ((v / n - 0.5) * 40075016.68557849).toFixed(4);
    const bbox = [edge(x), edge(n - y - 1), edge(x + 1), edge(n - y)].join(',');
    if (s.provider === 'NOAA')
      return (
        nohrsc +
        '/export?' +
        new URLSearchParams({
          f: 'image',
          format: 'png32',
          bbox,
          bboxSR: 3857,
          imageSR: 3857,
          size: '256,256',
          transparent: true,
          layers: 'show:' + (s.field + 1),
          v: f.t,
        })
      );
    return (
      (s.provider === 'NVE' ? nve : geo) +
      new URLSearchParams({
        SERVICE: 'WMS',
        VERSION: '1.1.1',
        REQUEST: 'GetMap',
        STYLES: '',
        LAYERS: s.field,
        FORMAT: 'image/png',
        TRANSPARENT: 'TRUE',
        SRS: 'EPSG:3857',
        BBOX: bbox,
        WIDTH: p.size,
        HEIGHT: p.size,
        TIME: time,
        ...(s.id === 'caNext' ? { DIM_REFERENCE_TIME: iso(f.run) } : {}),
      })
    );
  }
  function legend(s) {
    $('legendName').textContent = s.name + ' · ' + s.unit;
    $('ramp').style.background =
      'linear-gradient(90deg,' +
      s.colors
        .map((c, i) => c + ' ' + (i * 100) / s.colors.length + '% ' + ((i + 1) * 100) / s.colors.length + '%')
        .join(',') +
      ')';
    $('ticks').replaceChildren(
      ...s.labels.map((v) => Object.assign(document.createElement('span'), { textContent: v })),
    );
    $('layerNote').textContent = s.note;
  }
  let worker,
    pending,
    sequence = 0,
    idle;
  function reset() {
    clearTimeout(idle);
    pending?.controller.abort();
    pending?.reject(Error('Cancelled'));
    worker?.terminate();
    pending = worker = null;
  }
  // Distant times only need the original scan. The worker projects it on demand.
  function fetchScan(s, f, signal, compact = false) {
    return liveCache.read(f.prefix, {
      offlineOnly:f.offlineOnly, frame:{layer:s.id+'/'+s.id,t:f.t,run:f.run,prefix:f.prefix},
      kind: 'radar', provider: s.provider, label: s.name, ttl: 3600, signal, compact,
    }, async blob => {
      if (blob.size > 12000000) throw Error('Unexpected image size');
      const [a,b] = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
      if (s.provider === 'MRMS' ? a !== 31 || b !== 139 : !((a === 73 || a === 77) && a === b))
        throw Error('Unexpected radar format');
      return blob;
    });
  }
  function raster(s, f, bounds, zoom) {
    if (pending) reset();
    clearTimeout(idle);
    const [west, north, east, south] = bounds;
    const units = Math.min(256 * 2 ** Math.min(zoom, 13), 1280 / Math.max(east - west, south - north));
    const left = Math.floor(west * units),
      top = Math.floor(north * units);
    const w = Math.ceil(east * units) - left,
      h = Math.ceil(south * units) - top;
    const plan = { units, left, top, w, h };
    if (!worker) worker = new Worker('radar-worker.js?v=50');
    return new Promise((resolve, reject) => {
      const seq = ++sequence;
      const controller = new AbortController();
      pending = { reject, controller };
      worker.onerror = reset;
      idle = setTimeout(reset, 43000);
      worker.onmessage = ({ data }) => {
        if (seq !== data.seq) return;
        pending = null;
        clearTimeout(idle);
        idle = setTimeout(reset, 60000);
        if (data.error) {
          liveCache.discard('radar', s.provider, f.prefix);
          return reject(Error(data.error));
        }
        analysisQueue.metrics.radar = data.ms;
        const m = document.createElement('canvas');
        m.width = w;
        m.height = h;
        m.getContext('2d').putImageData(new ImageData(data.rgba, w, h), 0, 0);
        const samples = data.samples;
        const kinds = ['filuo', 'fikau', 'usType'].includes(s.id);
        m.read = (x, y) => {
          const value = samples[x + w * y];
          return Number.isFinite(value) ? (kinds ? s.labels[value] : fmt(value, 1) + ' ' + s.unit) : '';
        };
        resolve({ m, plan });
      };
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(24000)]);
      fetchScan(s, f, signal).then(blob => {
        if (pending?.controller === controller) worker.postMessage({ s, plan, blob, seq });
      }).catch(error => {
        if (pending?.controller !== controller) return;
        pending = null;
        reset();
        reject(error);
      });
    });
  }
  // Exact colour lookup only. Do not assign numerical measurements to
  // antialiased or interpolated display colours.
  const ndsi =
    'f0f080f0f081f0f082f0f083f0f084f0f085f0f086f0f087f0f088f0f089f0f08af0f08bf0f08cf0f08df0f08ef0f08ff0f090f0f091f0f092f0f093f0d280f0d281f0d282f0d283f0d284f0d285f0d286f0d287f0d288f0d289f0d28af0d28bf0d28cf0d28df0d28ef0d28ff0d290f0d291f0d292f0d293f0b480f0b481f0b482f0b483f0b484f0b485f0b486f0b487f0b488f0b489f0b48af0b48bf0b48cf0b48df0b48ef0b48ff0b490f0b491f0b492f0b493f09680f09681f09682f09683f09684f09685f09686f09687f09688f09689f0968af0968bf0968cf0968df0968ef0968ff09690f09691f09692f09693f07880f07980f07a80f07b80f07c80f07d80f07e80f07f80f08080f08081f08181f08182f08282f08283f08383f08384f08484f08485f08585ff0000'.match(
      /.{6}/g,
    );
  function pixelLabel(s, hex) {
    if (s.id === 'snowCover') {
      const first = ndsi.indexOf(hex.slice(1)),
        last = ndsi.lastIndexOf(hex.slice(1));
      if (first >= 0) return 'Snow index · ' + (first + 1) + (first === last ? '' : '–' + (last + 1));
    }
    const idx = s.colors.indexOf(hex);
    if (idx < 0) return '';
    if (s.provider === 'NOAA') {
      const limits = [1, 5, 10, 25, 50, 100, 150, 250, 500, 750, 1000];
      return s.name + ' · ' + limits[idx] + (limits[idx + 1] ? '–' + limits[idx + 1] : '+') + ' ' + s.unit;
    }
    if (s.provider === 'NVE') {
      const labels =
        s.field === 'sd'
          ? ['Bare', '0–25', '25–50', '50–100', '100–150', '150–200', '200–400', '400+']
          : s.field === 'swe'
            ? ['Bare', '0–50', '50–100', '100–250', '250–500', '500–1,000', '1,000–2,000', '2,000+']
            : s.field === 'lwc'
              ? s.labels
              : ['Bare', 'None', 'Possible', '0–5', '5–10', '10–25', '25–50', '50–75', '75+'];
      return s.name + ' · ' + labels[idx] + (/^\d/.test(labels[idx]) ? ' ' + s.unit : '');
    }
    return '';
  }
  function regionMap(cc, ll) {
    if (cc === 'NO') {
      const [lat, lon] = ll;
      const area =
        lat > 69.7 && lon > 22
          ? 'finnmark'
          : lat >= 68.3
            ? 'troms'
            : lat >= 64
              ? 'nordland'
              : lat >= 62
                ? 'central_norway'
                : lon < 8
                  ? 'western_norway'
                  : 'eastern_norway';
      const url = 'https://api.met.no/weatherapi/radar/2.0/?area=' + area;
      return [
        ['Precipitation type', url + '&type=preciptype&content=image'],
        ['Radar animation', url + '&type=preciptype&content=animation'],
        ['24 h total', url + '&type=accumulated_24h&content=image'],
      ];
    }
    return [];
  }
  return { products, pixelLabel, regionMap, allowed, frames, filename, address, legend, fetchScan, raster, reset };
})();
