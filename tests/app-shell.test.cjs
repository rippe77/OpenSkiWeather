const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = (file, encoding = 'utf8') => fs.readFileSync(__dirname + '/../dist/' + file, encoding);
const page = read('index.html');
const manifest = JSON.parse(read('manifest.webmanifest'));

test('The page and the installed app share one identity and scoped start URL', () => {
  assert.equal(manifest.name, 'OpenSkiWeather');
  assert.equal(manifest.short_name, manifest.name);
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.ok(page.includes('<title>' + manifest.name + ' ·'));
  for (const meta of ['application-name', 'apple-mobile-web-app-title']) {
    assert.ok(page.includes('name="' + meta + '" content="' + manifest.name + '"'));
  }
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'));
  for (const icon of manifest.icons.filter(icon => icon.type === 'image/png')) {
    const bytes = read(icon.src, null);
    assert.equal(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20), icon.sizes);
  }
});

test('Offline installation covers every local page dependency and app icon', async () => {
  const scope = 'https://example.test/mountains/';
  const cached = new Set();
  const handlers = {};
  const self = {
    registration: { scope },
    skipWaiting() {},
    addEventListener: (type, fn) => { handlers[type] = fn; },
  };
  const caches = {
    keys: async () => [],
    open: async () => ({
      addAll(requests) {
        for (const request of requests) {
          assert.ok(request.url.startsWith(scope));
          const ref = request.url.slice(scope.length);
          const file = ref.split('?')[0] || 'index.html';
          assert.ok(read(file, null).length, file);
          cached.add(ref);
        }
      },
    }),
  };
  vm.runInNewContext(read('sw.js'), { self, caches, URL, Request });
  let installing;
  handlers.install({ waitUntil: promise => { installing = promise; } });
  await installing;
  assert.ok(cached.has(''));
  for (const [, ref] of page.matchAll(/<(?:img|script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
    if (!ref.startsWith('https://')) assert.ok(cached.has(ref), ref);
  }
  for (const icon of manifest.icons) assert.ok(cached.has(icon.src), icon.src);
});

test('Saved map controls resolve SVG symbols from the cached sprite', async () => {
  const scope = 'https://example.test/mountains/';
  const handlers = {};
  const self = {
    registration: { scope },
    location: new URL(scope),
    clients: { get: async () => ({ url: scope + '?offline=latest' }) },
    addEventListener: (type, fn) => { handlers[type] = fn; },
  };
  const caches = { open: async () => ({ match: async (key) => key }) };
  vm.runInNewContext(read('sw.js'), { self, caches, URL });
  let response;
  handlers.fetch({
    request: new Request(scope + 'vendor/icons.svg#info'),
    clientId: 'offline',
    respondWith: (p) => { response = p; },
  });
  assert.equal(await response, scope + 'vendor/icons.svg');
});

test('The folded phone clock distinguishes dates in the forecast zone, including after midnight', () => {
  const format = vm.runInNewContext(read('weather.js') + '\nphoneTimeLabel', {
    weatherCache: { lifetime: 3600000 }, URLSearchParams,
  });
  const hour = Date.parse('2026-12-15T21:00Z') / 1000;
  assert.equal(format(hour, hour, 'Europe/Helsinki'), '23:00');
  assert.equal(format(hour + 3600, hour, 'Europe/Helsinki'), '16 Dec · 00:00');
  assert.equal(format(hour + 3600, hour, 'America/Denver'), '15:00');
  assert.equal(format(hour - 86400, hour, 'Asia/Kathmandu'), '15 Dec · 02:45');
});

test('Offline terrain workers and their imports start from the installed shell without a window client', async () => {
  const scope = 'https://example.test/mountains/';
  const handlers = {};
  const self = {
    registration: { scope },
    location: new URL(scope),
    clients: { get() { assert.fail('No window available during worker startup'); } },
    addEventListener: (type, fn) => { handlers[type] = fn; },
  };
  const caches = { open: async () => ({ match: async key => ({ ok:true, url:key }) }) };
  vm.runInNewContext(read('sw.js'), { self, caches, URL });
  const worker = scope + read('analysis-queue.js').match(/'(terrain-worker\.js\?v=\d+)'/)[1];
  const dependency = scope + read('terrain-worker.js').match(/importScripts\('([^']+)'\)/)[1];
  for (const [url, destination, referrer] of [[worker, 'worker', scope], [dependency, 'script', worker]]) {
    let response;
    handlers.fetch({
      request: { url, destination, referrer, method: 'GET' },
      clientId: 'not-a-window',
      respondWith: p => { response = p; },
    });
    assert.equal((await response).url, url);
  }
});
