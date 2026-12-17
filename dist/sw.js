'use strict';
// This worker is installed on demand. Only the local app shell is precached.
// User-selected terrain and model data live in independent IndexedDB records.
const version = 'luode-shell-32';
const assets = [
  './',
  'openskiweather.svg',
  'openskiweather-180.png',
  'openskiweather-192.png',
  'openskiweather-512.png',
  'openskiweather-maskable-512.png',
  'manifest.webmanifest',
  'style.css?v=30',
  'vendor/leaflet.css',
  'vendor/leaflet.js',
  'vendor/maplibre-gl.css',
  'vendor/icons.svg',
  'terrain.js?v=27',
  'inspection.js?v=32',
  'model-runs.js?v=32',
  'weather-cache.js?v=32',
  'api-monitor.js?v=32',
  'weather.js?v=32',
  'relief.js?v=12',
  'analysis-core.js?v=27',
  'analysis-queue.js?v=32',
  'analysis-worker.js?v=32',
  'performance.js?v=31',
  'sun-engines.js?v=30',
  'sun-gpu.js?v=30',
  'sun.wasm?v=30',
  'mountain-sun.js?v=30',
  'sun-overlay.js?v=30',
  'point-analysis.js?v=27',
  'map-link.js?v=30',
  'map.js?v=31',
  'forecast.js?v=32',
  'history.js?v=10',
  'history-map.js?v=23',
  'offline.js?v=27',
  'vendor/delaunator.min.js',
  'grid-detail.js?v=32',
  'ski-data.js?v=19',
  'ski-map.js?v=30',
  'models.js?v=23',
  'model-chooser.js?v=30',
  'layer-support.js?v=27',
  'layer-help.js?v=29',
  'jma.js?v=10',
  'live-data.js?v=22',
  'live-cache.js?v=22',
  'local-maps.js?v=22',
  'observations.js?v=10',
  'bulletins.js?v=10',
  'live-panel.js?v=18',
  'radar-worker.js?v=12',
  'vendor/geotiff.js?v=10',
  'vendor/proj4.js?v=10',
  'imagery.js?v=26',
  'map-tools.js?v=19',
  'app.js?v=32',
];
const absolute = (path) => new URL(path, self.registration.scope).href;
const urls = new Set(assets.map(absolute));
async function cacheAssets(shell, urls) {
  await shell.addAll(urls.map((url) => new Request(url, { cache: 'reload' })));
}
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const shell = await caches.open(version);
      await cacheAssets(shell, [...urls]);
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      const old = (await caches.keys()).filter((k) => k.startsWith('luode-shell-') && k !== version);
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
        const files = await Promise.all([...urls].map((u) => shell.match(u)));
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
      const cached = async () => (await (await caches.open(version)).match(key)) || Response.error();
      // Opening a pack takes the same cache-only path even on a connected device.
      if (entry && u.searchParams.has('offline')) return cached();
      if (!entry && event.clientId) {
        const client = await self.clients.get(event.clientId);
        if (client && new URL(client.url).searchParams.has('offline')) return cached();
      }
      try {
        const response = await fetch(req, { signal: AbortSignal.timeout(6000) });
        if (response.ok || response.status < 500) return response;
      } catch {}
      if (entry) return Response.redirect(absolute('./?offline=latest'), 302);
      return cached();
    })(),
  );
});
