'use strict';
// Recent images use their own observation clock and never spend forecast quota.
// Keep provider hosts fixed. Only accept times and constrained paths from feeds.
const liveData = (() => {
  const products = {
    radar: { name: 'Weather radar', icon: 'cloud-rain', grid: 'dBZ', unit: 'dBZ', metric: 'precip' },
    satellite: { name: 'Satellite clouds', icon: 'satellite', grid: 'IR', unit: 'IR', metric: 'clouds' },
  };
  const timeISO = (t) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
  const gibs = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/';
  const eumet = 'https://view.eumetsat.int/geoserver/';
  const rain = 'https://tilecache.rainviewer.com';
  const radar = {
    id: 'radar', provider: 'RainViewer', title: 'RainViewer · Radar', href: 'https://www.rainviewer.com/',
    url: 'https://api.rainviewer.com/public/weather-maps.json', step: 600, maxZoom: 7, size: 512,
    maxAge: 2700, format: 'json',
  };
  function meteosat(id, name, field, step = 600, maxZoom = 7) {
    return {
      id, title: 'EUMETSAT · ' + name, provider: 'EUMETSAT', href: 'https://view.eumetsat.int/',
      url: eumet + id + '/wms?service=WMS&request=GetCapabilities', format: 'xml',
      field, step, maxZoom, maxAge: step === 10800 ? 28800 : 7200, size: 512,
    };
  }
  function nasa(name, field) {
    const base = gibs + field + '_Band13_Clean_Infrared/default/';
    return {
      id: field, title: 'NASA · ' + name, provider: 'NASA GIBS',
      href: 'https://worldview.earthdata.nasa.gov/', step: 600, maxAge: 9000, maxZoom: 6, size: 256,
      url: base + 'GoogleMapsCompatible_Level6/0/0/0.png', format: 'headers', base,
    };
  }
  const sources = {
    global: meteosat('mumi', 'Geo Ring', 'worldcloudmap_ir108', 10800, 5),
    europe: meteosat('mtg_fd', 'Meteosat', 'ir105_hrfi'),
    north: meteosat('msg_fes', 'Meteosat', 'ir108', 900, 6),
    indian: meteosat('msg_iodc', 'Indian Ocean', 'ir108', 900, 6),
    east: nasa('GOES East', 'GOES-East_ABI'),
    west: nasa('GOES West', 'GOES-West_ABI'),
    pacific: nasa('Himawari', 'Himawari_AHI'),
  };
  function source(id, lat, lng, zoom) {
    if (id === 'radar') return radar;
    if (id !== 'satellite') return null;
    const lon = ((lng + 180) % 360 + 360) % 360 - 180;
    if (zoom < 5 || Math.abs(lat) > 76) return sources.global;
    if (lon < -178 || lon >= 95) return sources.pacific;
    if (lon < -105) return sources.west;
    if (lon < -38) return sources.east;
    if (lon > 31) return sources.indian;
    return Math.abs(lat) > 68 ? sources.north : sources.europe;
  }
  function radarFrames(feed, now) {
    if (!Array.isArray(feed?.radar?.past)) return [];
    const unique = new Map();
    for (const item of feed.radar.past) {
      const { time: t, path } = item || {};
      if (!Number.isSafeInteger(t) || t <= 0 || t > now + 60 ||
          !/^\/v2\/radar\/[a-zA-Z0-9_-]{1,64}$/.test(path)) continue;
      unique.set(t, { t, run: t, prefix: rain + path });
    }
    const items = [...unique.values()].sort((a, b) => a.t - b.t);
    return items.filter((f) => f.t >= items.at(-1).t - 7200).slice(-13);
  }
  function satelliteFrames(s, end, now) {
    const t = Date.parse(end) / 1000;
    if (!Number.isFinite(t) || t > now + 60 || t <= 0) return [];
    const count = s.step === 10800 ? 9 : 7200 / s.step + 1;
    return Array.from({ length: count }, (_, i) => {
      const t0 = t - (count - 1 - i) * s.step;
      return { t: t0, run: t0, prefix: s.id + '/' + timeISO(t0) };
    });
  }
  function frames(s, data) {
    const now = Date.now() / 1000;
    if (s === radar) return radarFrames(data, now);
    if (s.base) return satelliteFrames(s, data.get('layer-time-actual'), now);
    const xml = new DOMParser().parseFromString(data, 'application/xml');
    const layer = [...xml.getElementsByTagNameNS('*', 'Name')].find((node) =>
      [s.field, s.id + ':' + s.field].includes(node.textContent.trim()) && node.parentElement.localName === 'Layer');
    const time = layer?.parentElement.querySelector('Dimension[name="time"]');
    return satelliteFrames(s, time?.getAttribute('default'), now);
  }
  function plan(s, bounds, zoom) {
    // Limit a full radar playback to at most 78 image requests and six
    // reusable masks. Repeated world copies share the same source tiles.
    const [west, north, east, south] = bounds;
    for (let z = Math.min(s.maxZoom, Math.max(0, Math.floor(zoom))); z >= 0; z--) {
      const n = 2 ** z;
      const x = Math.floor(west * n), y = Math.max(0, Math.floor(north * n));
      const w = Math.ceil(east * n) - x, h = Math.min(n, Math.ceil(south * n)) - y;
      const limit = s === radar ? 6 : s.base ? 16 : 6;
      if (w > 0 && h > 0 && Math.min(n, w) * h <= limit && w <= 8 && h <= 8)
        return { z, x, y, w, h, size: s.size, left: x * s.size, top: y * s.size, units: n * s.size };
    }
  }
  function address(s, f, p, col, row, mask = false) {
    const n = 2 ** p.z;
    const x = ((p.x + col) % n + n) % n, y = p.y + row;
    if (s === radar) {
      const base = mask ? rain + '/v2/coverage/0' : f.prefix;
      return base + '/' + [p.size, p.z, x, y, mask ? 0 : 2, '0_0.png'].join('/');
    }
    if (s.base) return s.base + timeISO(f.t) + '/GoogleMapsCompatible_Level6/' + [p.z, y, x].join('/') + '.png';
    const edge = (v) => ((v / n - 0.5) * 40075016.68557849).toFixed(4);
    const bbox = [edge(x), edge(n - y - 1), edge(x + 1), edge(n - y)];
    const query = new URLSearchParams({
      SERVICE: 'WMS', VERSION: '1.1.1', REQUEST: 'GetMap', LAYERS: s.id + ':' + s.field,
      STYLES: '', SRS: 'EPSG:3857', BBOX: bbox.join(','), WIDTH: p.size, HEIGHT: p.size,
      FORMAT: 'image/png', TRANSPARENT: 'TRUE', TIME: timeISO(f.t),
    });
    return eumet + 'wms?' + query;
  }
  // Restrict outgoing RainViewer traffic even during repeated scrubs and
  // pans. Share the sliding window across sequential visits in this tab.
  const budgetKey = 'luode-radar-requests';
  let requests = [], retryAt = 0;
  try {
    const list = JSON.parse(sessionStorage.getItem(budgetKey));
    if (Array.isArray(list)) requests = list.filter(Number.isFinite).slice(-90);
  } catch {}
  function backoff(now) { retryAt = now + 60000; }
  function waitForSlot(now, background = false) {
    requests = requests.filter((v) => now - v < 60000 && v <= now);
    // Keep room for a new view, its coverage mask and a manual seek.
    const oldest = requests.at(background ? -70 : -90);
    return Math.max(0, retryAt - now, oldest == null ? 0 : oldest + 60000 - now);
  }
  function reserve(now, background = false) {
    if (waitForSlot(now, background)) return false;
    requests.push(now);
    try { sessionStorage.setItem(budgetKey, JSON.stringify(requests)); } catch {}
    return true;
  }
  function legend(id, s) {
    const radar = id === 'radar';
    $('legendName').textContent = radar ? 'Radar reflectivity · dBZ' : 'Infrared · ' + (s?.step / 60 >= 60 ? '3 h' : s.step / 60 + ' min');
    const colors = radar ? ['#cec087', '#88ddee', '#00a3e0', '#0077aa', '#005588', '#ffee00', '#ffaa00', '#ff4400', '#c10000', '#ffaaff', '#ff77ff'] :
      s.base ? ['#141414', '#7b7b7b', '#c6c6c6', '#00c6ed', '#001966', '#00a735', '#afff00', '#ffe500', '#ff4300', '#790000', '#df86c6'] :
      ['#191919', '#777', '#ccc', '#fff'];
    $('ramp').style.background = 'linear-gradient(90deg, ' + colors.join(',') + ')';
    const labels = radar ? ['10', '20', '30', '40', '50', '60+'] : ['Warmer', 'Colder'];
    $('ticks').replaceChildren(...labels.map((v) => {
      const tag = document.createElement('span');
      tag.textContent = v;
      return tag;
    }));
    $('layerNote').textContent = radar
      ? 'Stronger echoes often mean heavier precipitation. Stripes mark areas outside radar coverage.'
      : 'Cold areas often show high clouds. Cold ground and low clouds can look similar. Zoom out for a wider view.';
  }
  return { products, source, radarFrames, satelliteFrames, frames, plan, address, reserve, waitForSlot, backoff, legend };
})();
