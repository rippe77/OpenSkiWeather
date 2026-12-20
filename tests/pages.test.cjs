// Check deployment from a GitHub project subdirectory without contacting a host.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const site = new URL('https://owner.github.io/openskiweather/');
const dist = path.resolve(__dirname, '../dist');
const read = file => fs.readFileSync(path.join(dist, file), 'utf8');

function assertLocal(ref, base = site) {
  const url = new URL(ref, base);
  assert.ok(url.href.startsWith(site.href), 'Project path escaped by ' + ref);
  const local = url.pathname.slice(site.pathname.length) || 'index.html';
  const file = path.join(dist, local);
  assert.ok(fs.statSync(file).isFile(), file);
  return url;
}

test('Page assets, worker registration, lazy 3D and radar inputs resolve below the Pages path', () => {
  const html = read('index.html');
  for (const [, ref] of html.matchAll(/<(?:img|script|link|a)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
    if (!ref.startsWith('https://')) assertLocal(ref);
  }
  const offline = read('offline.js');
  const registration = offline.match(/serviceWorker\.register\(['"]([^'"]+)['"],\s*\{\s*scope:\s*['"]([^'"]+)['"]/);
  assert.ok(registration);
  assertLocal(registration[1]);
  assert.equal(new URL(registration[2], site).href, site.href);
  assertLocal(read('map.js').match(/js\.src\s*=\s*['"]([^'"]+)['"]/)[1]);
  const worker = assertLocal(read('local-maps.js').match(/new Worker\(['"]([^'"]+)['"]/)[1]);
  const imports = read('radar-worker.js').match(/importScripts\(([^)]+)\)/)[1];
  for (const [, script] of imports.matchAll(/['"]([^'"]+)['"]/g)) assertLocal(script, worker);
  const ski = assertLocal('ski/index.json');
  for (const file of JSON.parse(read('ski/index.json')).files) assertLocal(file, ski);
});

test('Offline navigation and network fallback remain scoped to this project', async () => {
  const handlers = {};
  const shell = new Response('saved app');
  const self = {
    registration: { scope: site.href },
    location: site,
    addEventListener(name, fn) { handlers[name] = fn; },
  };
  const caches = {
    open: async () => ({ match: async key => key === site.href ? shell : undefined }),
  };
  let requests = 0;
  const fetch = async () => { requests++; throw Error('Disconnected'); };
  vm.runInNewContext(read('sw.js'), { self, URL, caches, fetch, Response, AbortSignal });
  function navigate(url) {
    let result;
    handlers.fetch({
      request: { url: new URL(url, site).href, method: 'GET', mode: 'navigate' },
      respondWith(task) { result = task; },
    });
    return result;
  }
  assert.equal(await navigate('?offline=latest'), shell);
  assert.equal(await navigate('index.html?offline=existing'), shell);
  assert.equal(navigate('/another-project/'), undefined);
  assert.equal(navigate('https://weather.example/api/'), undefined);
  assert.equal(requests, 0);
  const redirect = await navigate('./');
  assert.equal(requests, 1);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), site.href + '?offline=browse');
  assert.equal(await navigate('?offline=browse'), shell);
});

test('Site contains distributable files and preserves vendor notices', () => {
  const checkTree = dir => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      assert.ok(!item.name.startsWith('.'), file);
      assert.ok(item.isFile() || item.isDirectory(), file);
      if (item.isDirectory()) checkTree(file);
      else {
        assert.equal(fs.statSync(file).nlink, 1, file);
        assert.doesNotMatch(item.name, /\.(?:pem|key|pfx|p12|zip|tar|gz|log)$/i);
      }
    }
  };
  checkTree(dist);
  for (const name of ['leaflet', 'maplibre', 'geotiff', 'proj4', 'lucide', 'delaunator']) {
    assert.match(read('vendor/' + name + '-LICENSE.txt'), /copyright/i);
  }
  const ski = JSON.parse(read('ski/index.json'));
  assert.equal(ski.license, 'https://opendatacommons.org/licenses/odbl/1-0/');
  assert.match(ski.credits, /OpenStreetMap/);
  assert.ok(read('index.html').includes(ski.license));
});

test('Offline terrain renderer, its worker and the page load matching cached versions',()=>{
  const shell=read('sw.js');
  const terrain=read('terrain-worker.js').match(/importScripts\('([^']+)'\)/)[1];
  const worker=read('analysis-queue.js').match(/'(terrain-worker\.js\?v=\d+)'/)[1];
  const queue=read('index.html').match(/"(analysis-queue\.js\?v=\d+)"/)[1];
  for (const asset of [terrain,worker,queue]) assert.ok(shell.includes("'"+asset+"'"),asset);
  assert.ok(read('index.html').includes('"'+terrain+'"'));
});
