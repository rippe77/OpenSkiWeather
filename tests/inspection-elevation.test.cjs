const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = ['terrain', 'terrain-coverage', 'survey-coverage', 'terrain-surveys', 'terrain-data', 'weather', 'sun-overlay', 'inspection'].map(name =>
  fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8')).join('\n');
const step = 360 / (256 * 2 ** 14);
const point = (lng, pinned = false, z = 14) => ({
  latlng: { lat: -step * 2 ** (14-z), lng: lng + step * 0.5 * 2 ** (14-z), wrap() { return this; } }, pinned,
});
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(pack = null) {
  const timers = new Map(), downloads = [], updates = [];
  let target;
  const pixels = new Uint8ClampedArray(256 * 256 * 4);
  // Three adjacent pixels at sea level, below sea level and in the mountains.
  for (let i=0; i<2; i++) pixels.set([128,0,0,255, 127,226,0,255, 137,46,0,255, 137,46,0,255], i*1024);
  const loaded = new Map();
  const ctx = {
    L: { GridLayer: {extend: layer => layer} }, URLSearchParams, AbortController,
    offlineMode: !!pack, offlinePack: pack, base: null, terrains: new Map(), heightTiles: new Map(),
    weatherCache: { lifetime: 3600000 },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    terrainCache: {
      peek: key => loaded.get(key),
      async get(request, signal) {
        const job = Promise.withResolvers();
        downloads.push({ ...job, request, signal });
        const tile = await request.restore(await job.promise);
        loaded.set(request.key, tile);
        return tile;
      },
    },
    createImageBitmap: async () => ({ width: 256, height: 256, close() {}}),
    document: { createElement: () => ({getContext: () => ({
      drawImage() {}, getImageData: () => ({data: pixels}),
    })}) },
    redraw() { updates.push(api.inspectionElevation(target)); },
  };
  const api = vm.runInNewContext(source +
    '\nrenderInspection = redraw; ({inspectionElevation,cancelElevation})', ctx);
  return {
    downloads, updates, timers, close: api.cancelElevation,
    read(next, terrain) { target = next; return api.inspectionElevation(target, terrain); },
    hover() {
      const fn = [...timers.keys()].find(key => timers.get(key) === 200);
      assert(fn);
      timers.delete(fn);
      fn();
    },
  };
}

test('Hover samples the latest pixel from one shared tile and preserves zero and negative heights', async () => {
  const f = fixture();

  assert.equal(f.read(point(0)), 'Loading…');
  assert.equal(f.downloads.length, 0);
  f.hover();
  assert.equal(f.read(point(step)), 'Loading…');
  assert.equal(f.downloads.length, 1);
  f.downloads[0].resolve({});
  await flush();
  assert.deepEqual(f.updates, ['-30 m']);
  assert.equal(f.read(point(0)), '0 m');
  assert.equal(f.read(point(step * 1.5)), '1,160 m');
  assert.equal(f.read(point(step * 2)), '2,350 m');
  // The missing fourth pixel needs a coarser tile that has not been loaded.
  assert.equal(f.read(point(step * 3)), 'Loading…');
  f.close();
  assert.equal(f.read(point(step * 2, true)), '2,350 m');
  assert.equal(f.downloads.length, 1);
  assert.equal(f.timers.size, 0);
});

test('Pinning loads immediately, superseded or closed requests cannot repaint the card', async () => {
  const f = fixture();
  f.read(point(0));
  f.close();
  assert.equal(f.timers.size, 0);
  f.read(point(1, true));
  assert.equal(f.downloads.length, 1);
  f.read(point(0, true));
  assert(f.downloads[0].signal.aborted);
  f.downloads[1].resolve({});
  f.downloads[0].resolve({});
  await flush();
  assert.deepEqual(f.updates, ['0 m']);
  f.read(point(2, true));
  f.close();
  f.downloads[2].reject(Error('Closed'));
  await flush();
  assert.deepEqual(f.updates, ['0 m']);
  assert.equal(f.timers.size, 0);
});

test('Use visible terrain immediately and keep failed elevation independent of the model height', async () => {
  const f = fixture(), pin = point(0, true);
  pin.forecast = { elevation: 2800 };
  assert.equal(f.read(pin, {elevation: 1357.6}), '≈ 1,358 m');
  assert.equal(f.downloads.length, 1);
  f.read(pin);
  f.downloads[0].reject(Error('Tile unavailable'));
  await flush();
  assert.match(f.downloads[1].request.key, /^mapterhorn\/12\//);
  // This location straddles the western edge of the coarser grid.
  assert.equal(f.downloads.length, 3);
  for (const item of f.downloads.slice(1)) item.reject(Error('Backup unavailable'));
  await flush();
  assert.equal(f.read(pin), '—');
  assert.equal(f.downloads.length, 3);
  assert.equal(f.timers.size, 0);
});

test('Offline inspection reads the saved zoom and never fetches beyond the pack', async () => {
  const f = fixture({ area: { z: 10 }, tiles: { '512/512': {} } });
  assert.equal(f.read(point(0, false, 10)), 'Loading…');
  await flush();
  assert.deepEqual(f.updates, ['0 m']);
  assert.equal(f.read(point(1)), '—');
  assert.equal(f.downloads.length, 0);
});
