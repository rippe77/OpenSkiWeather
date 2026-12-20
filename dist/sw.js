'use strict';
// Install after the first online visit. Only the local app shell is precached.
// User-selected terrain and model data live in independent IndexedDB records.
const version = 'luode-shell-67';
const assets = [
  './',
  'openskiweather.svg',
  'openskiweather-180.png',
  'openskiweather-192.png',
  'openskiweather-512.png',
  'openskiweather-maskable-512.png',
  'manifest.webmanifest',
  'style.css?v=67',
  'vendor/leaflet.css',
  'vendor/leaflet.js',
  'vendor/maplibre-gl.css',
  'vendor/icons.svg',
  'device-store.js?v=63',
  'terrain.js?v=60',
  'terrain-cache.js?v=50',
  'terrain-coverage.js?v=44',
  'survey-coverage.js?v=45',
  'terrain-surveys.js?v=45',
  'terrain-data.js?v=62',
  'inspection.js?v=56',
  'model-runs.js?v=34',
  'weather-cache.js?v=50',
  'api-monitor.js?v=56',
  'weather.js?v=50',
  'relief.js?v=64',
  'analysis-core.js?v=55',
  'analysis-queue.js?v=64',
  'analysis-worker.js?v=64',
  'performance.js?v=50',
  'sun-engines.js?v=30',
  'sun-gpu.js?v=30',
  'sun.wasm?v=30',
  'mountain-sun.js?v=30',
  'sun-overlay.js?v=62',
  'point-analysis.js?v=27',
  'satellite-data.js?v=40',
  'satellite-cache.js?v=53',
  'satellite.js?v=60',
  'topo-maps.js?v=51',
  'vendor/osm-vector.js',
  'osm-style.js?v=63',
  'osm-tiles.js?v=63',
  'photo-tiles.js?v=63',
  'satellite-worker.js?v=50',
  'satellite-pack.js?v=42',
  'map-link.js?v=66',
  'particles.js?v=50',
  'terrain-worker.js?v=60',
  'contours.wasm?v=50',
  'map.js?v=64',
  'weather-report.js?v=67',
  'forecast.js?v=67',
  'history.js?v=67',
  'history-map.js?v=50',
  'area-levels.js?v=62',
  'area-local.js?v=62',
  'swiss-offline.js?v=61',
  'area-tools.js?v=64',
  'area-maps.js?v=63',
  'offline.js?v=62',
  'vendor/delaunator.min.js',
  'grid-detail.js?v=64',
  'ski-data.js?v=57',
  'ski-map.js?v=65',
  'models.js?v=23',
  'model-chooser.js?v=67',
  'layer-support.js?v=27',
  'layer-help.js?v=66',
  'jma.js?v=10',
  'live-data.js?v=22',
  'live-cache.js?v=53',
  'local-maps.js?v=66',
  'observations.js?v=10',
  'bulletins.js?v=61',
  'live-panel.js?v=51',
  'radar-worker.js?v=50',
  'vendor/geotiff.js?v=10',
  'vendor/proj4.js?v=10',
  'imagery.js?v=66',
  'outdoor-data.js?v=59',
  'outdoor-cache.js?v=62',
  'feature-info.js?v=59',
  'outdoor-map.js?v=62',
  'route-analysis.js?v=56',
  'route-profile.js?v=64',
  'gpx.js?v=65',
  'gpx-map.js?v=65',
  'compass.js?v=64',
  'gps.js?v=65',
  'map-tools.js?v=65',
  'browse-offline.js?v=63',
  'app.js?v=67',
];
const absolute = (path) => new URL(path, self.registration.scope).href;
const urls = new Set(assets.map(absolute));
const fingerprint = /\.([a-f0-9]{20})(?=\.[a-z]+$)/;
const shellName = name => /^luode-shell-\d+(?:-\d+)?$/.test(name);
// The offline shell contains identical static bytes for every authorised
// user. Only these exact shell URLs can ignore the network cache's Vary.
const match = (cache, url) => cache.match(url, { ignoreVary: true });

async function reuse(previous, url, hash) {
  // The first upgrade can also reuse the old filename?v=N format.
  const cached = await match(previous, url) ||
    await previous.match(url.replace(fingerprint, ''), { ignoreSearch: true, ignoreVary: true });
  if (!cached?.ok) return;
  const bytes = await cached.clone().arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const prefix = Array.from(digest.subarray(0, 10), b => b.toString(16).padStart(2, '0')).join('');
  if (prefix === hash) return cached;
}

async function cacheAssets(shell, urls, previous) {
  const requests = [];
  await Promise.all(urls.map(async url => {
    const hash = fingerprint.exec(url)?.[1];
    if (previous && hash) {
      const cached = await reuse(previous, url, hash);
      if (cached) return shell.put(url, cached);
    }
    // Always check the entry page with the server, including on rebuilds
    // of the same commit. Hashed assets may already be in the HTTP cache.
    // Match the request mode of the page's tags. Otherwise Vary on the
    // authorised response forces a second download during installation.
    const mode = url.replace(fingerprint, '').endsWith('/vendor/icons.svg') ? 'same-origin'
      : hash && /\.(?:js|css|png|svg)$/.test(url) ? 'no-cors' : 'cors';
    requests.push(new Request(url, { mode, cache: hash ? 'default' : 'reload' }));
  }));
  if (requests.length) await shell.addAll(requests);
}
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      const old = names.findLast(name => shellName(name) && name !== version);
      const shell = await caches.open(version);
      try {
        await cacheAssets(shell, [...urls], old && await caches.open(old));
      } catch (error) {
        if (!names.includes(version)) await caches.delete(version);
        throw error;
      }
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      const old = (await caches.keys()).filter((k) => shellName(k) && k !== version);
      await Promise.all(old.map((k) => caches.delete(k)));
    })(),
  ),
);
self.addEventListener('message', (event) => {
  if (event.data !== 'check-shell') return;
  event.waitUntil(
    (async () => {
      const shell = await caches.open(version);
      try {
        const files = await Promise.all([...urls].map((u) => match(shell, u)));
        const missing = [...urls].filter((_, i) => !files[i]?.ok);
        if (missing.length) await cacheAssets(shell, missing);
        event.ports[0]?.postMessage(true);
      } catch {
        event.ports[0]?.postMessage(false);
      }
    })(),
  );
});
self.addEventListener('fetch', (event) => {
  const req = event.request,
    u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== self.location.origin) return;
  // The fragment selects a symbol in the cached SVG sprite, e.g. icons.svg#info.
  u.hash = '';
  const entry =
    req.mode === 'navigate' &&
    (u.pathname === new URL(absolute('./')).pathname || u.href.split('?')[0] === absolute('index.html'));
  if (!entry && !urls.has(u.href)) return;
  event.respondWith(
    (async () => {
      const key = entry ? absolute('./') : u.href;
      const cached = async () => (await match(await caches.open(version), key)) || Response.error();
      // Opening a pack takes the same cache-only path even on a connected device.
      const browse = u.searchParams.get('offline') === 'browse';
      if (entry && u.searchParams.has('offline') && !browse) return cached();
      // A worker importing scripts may have no window client. Its exact build
      // dependencies are already pinned by this shell, including offline.
      if (!entry && (req.destination === 'worker' ||
          (urls.has(req.referrer) && /\.js(?:\?|$)/.test(req.referrer)))) {
        const file = await match(await caches.open(version), key);
        if (file?.ok) return file;
      }
      if (!entry && event.clientId) {
        const client = await self.clients.get(event.clientId);
        if (client && new URL(client.url).searchParams.has('offline')) return cached();
      }
      try {
        const response = await fetch(req, { signal: AbortSignal.timeout(6000) });
        if (response.ok || response.status < 500) return response;
      } catch {}
      if (entry && !browse) return Response.redirect(absolute('./?offline=browse'), 302);
      return cached();
    })(),
  );
});
