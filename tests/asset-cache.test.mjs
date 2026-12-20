import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fingerprint } from '../scripts/fingerprint.mjs';
import { stageBuild } from '../scripts/build-info.mjs';

const read = file => readFileSync(new URL('../dist/' + file, import.meta.url));
const html = read('index.html').toString(), sw = read('sw.js').toString();
const build = fingerprint(html, sw, read);
const digest = /\.([0-9a-f]{20})(?=\.[a-z]+$)/;
const source = name => name.replace(digest, '');
const names = new Map([...build.files.keys()].map(name => [source(name), name]));
const text = file => build.files.get(names.get(file)).toString();
const scope = 'https://ski.example/maps/';

test('Staging hashes the final bytes of page, icon, worker and lazy dependencies', () => {
  for (const [file, bytes] of build.files) {
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
    assert.equal(digest.exec(file)?.[1], hash, file);
    if (file.startsWith('vendor/')) assert.deepEqual(bytes, read(source(file)));
    if (file === names.get('vendor/maplibre-gl.js')) assert(!build.sw.includes(file));
    else assert(build.sw.includes("'" + file + "'"), file);
  }
  for (const [, ref] of build.html.matchAll(/<(?:img|script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
    if (!ref.startsWith('https://')) assert(build.files.has(ref), ref);
  }
  for (const icon of JSON.parse(text('manifest.webmanifest')).icons) assert(build.files.has(icon.src));
  for (const [parent, file] of [
    ['app.js', 'vendor/icons.svg'], ['map.js', 'vendor/maplibre-gl.js'],
    ['analysis-queue.js', 'analysis-worker.js'], ['analysis-worker.js', 'weather.js'],
    ['analysis-worker.js', 'sun-engines.js'], ['sun-engines.js', 'sun.wasm'],
    ['area-local.js', 'swiss-offline.js'], ['swiss-offline.js', 'vendor/geotiff.js'],
    ['local-maps.js', 'radar-worker.js'], ['radar-worker.js', 'vendor/geotiff.js'],
    ['satellite.js', 'satellite-worker.js'], ['satellite-worker.js', 'satellite-pack.js'],
  ]) assert(text(parent).includes(names.get(file)), file);
  assert(text('live-data.js').includes("'0_0.png'"));
  assert(!text('app.js').includes('alps-snapshot.json'));
});

test('A dependency change updates its importers and leaves unrelated URLs stable', () => {
  const update = fingerprint(html, sw, file => file === 'sun.wasm' ? Buffer.from('new binary') : read(file));
  const changed = [...update.files.keys()].filter(file => !build.files.has(file)).map(source).sort();
  assert.deepEqual(changed, ['analysis-queue.js', 'analysis-worker.js', 'sun-engines.js', 'sun.wasm']);
  assert(!update.html.includes(names.get('analysis-queue.js')));
});

function offline() {
  const stores = new Map(), requested = [];
  const caches = {
    keys: async () => [...stores.keys()],
    delete: key => stores.delete(key),
    open(key) {
      if (!stores.has(key)) stores.set(key, new Map());
      const files = stores.get(key);
      return {
        match(url, options) {
          assert(options.ignoreVary);
          const key = options.ignoreSearch ? [...files.keys()].find(k => k.split('?')[0] === url) : url;
          return files.get(key)?.clone();
        },
        put: (url, response) => files.set(url, response),
        addAll(requests) {
          for (const r of requests) {
            assert(r.url.startsWith(scope));
            const name = r.url.slice(scope.length);
            requested.push(name);
            if (name === names.get('app.js')) assert.equal(r.mode, 'no-cors');
            if (name === names.get('vendor/icons.svg')) assert.equal(r.mode, 'same-origin');
            if (!name) assert.equal(r.cache, 'reload');
            const bytes = name ? build.files.get(name) : build.html;
            if (!bytes) throw Error('Download failed');
            files.set(r.url, new Response(bytes));
          }
        },
      };
    },
  };
  function load(time, script = build.sw) {
    const worker = stageBuild(build.html, script, 'a'.repeat(64), new Date(time));
    const handlers = {}, self = {
      registration: {scope}, skipWaiting() {}, clients: { claim() {} },
      addEventListener(type, fn) { handlers[type] = fn; },
    };
    vm.runInNewContext(worker.sw, { self, caches, URL, Request, crypto: webcrypto });
    return (type, options = {}) => {
      let result;
      handlers[type]({ ...options, waitUntil(p) { result = p; } });
      return result;
    };
  }
  return { stores, requested, load };
}

test('Offline upgrades verify legacy bytes, refresh HTML and repair only missing files', async () => {
  const { stores, requested, load } = offline();
  const prior = 'luode-shell-34-1';
  const legacy = new Map();
  for (const file of names.keys()) legacy.set(scope + file + '?v=34', new Response(read(file)));
  legacy.set(scope + 'style.css?v=34', new Response('incorrect content'));
  stores.set(prior, legacy);
  stores.set('other-site', new Map());
  const first = load(2);
  await first('install');
  assert(stores.has(prior));
  assert(requested.includes(names.get('style.css')));
  assert(!requested.includes(names.get('vendor/leaflet.js')));
  await first('activate');
  assert(!stores.has(prior));
  requested.length = 0;
  const next = load(3);
  await next('install');
  assert.deepEqual(requested, ['']);
  await next('activate');
  assert.equal(stores.size, 2);
  assert(stores.has('other-site'));
  const current = [...stores.values()].find(files => files.size > 0);
  assert(current.delete(scope + names.get('sun.wasm')));
  let repaired;
  await next('message', { data: 'check-shell', ports: [{ postMessage(ok) { repaired = ok; } }] });
  assert.equal(repaired, true);
  assert.deepEqual(requested, ['', names.get('sun.wasm')]);
});

test('An interrupted update keeps the working offline shell and discards the incomplete one', async () => {
  const { stores, load } = offline();
  await load(1)('install');
  const before = [...stores.keys()];
  const broken = load(2, build.sw.replace(names.get('app.js'), 'missing.js'));
  await assert.rejects(broken('install'), /Download failed/);
  assert.deepEqual([...stores.keys()], before);
  assert(stores.get(before[0]).has(scope + names.get('app.js')));
});
