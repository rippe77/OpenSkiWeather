const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('Live maps replace only the image and restore the focused forecast without restarting sampling', () => {
  const active = new Set(['temp', 'wind']);
  const env = {
    URLSearchParams, location: {}, $: () => ({hidden: true}),
    jmaData: {products: {}}, liveData: {products: {opera: {}, satellite: {}}},
    active, layer: 'temp', group: 'live', groups: {sky: ['temp', 'wind'], live: ['opera', 'satellite']},
    layerSupport: {reason: () => ''}, renderLayers() {}, syncTerrain() {}, renderInspection() {},
    loadGrid() { assert.fail('Image changes must not restart the weather grid'); }, drawField() {},
  };
  const app = fs.readFileSync(__dirname + '/../dist/app.js', 'utf8');
  const api = vm.runInNewContext(fs.readFileSync(__dirname + '/../dist/imagery.js', 'utf8') +
    '\nimageryMap.sync = () => {};\n' +
    app.slice(app.indexOf('function enableLayer('), app.indexOf("$('opacity').oninput")) +
    '\n({enableLayer, imageryMap})', env);
  api.enableLayer('opera', true);
  assert.deepEqual([...active], ['temp', 'wind', 'opera']);
  api.enableLayer('satellite', true);
  assert.deepEqual([...active], ['temp', 'wind', 'satellite']);
  assert.equal(api.imageryMap.underlay(['temp', 'wind']), 'temp');
  api.imageryMap.exit({keepGroup: true});
  assert.equal(env.group, 'live');
  assert.equal(env.layer, 'temp');
  assert.deepEqual([...active], ['temp', 'wind']);
  api.enableLayer('opera');
  active.delete('temp');
  api.imageryMap.exit();
  assert.equal(env.layer, 'wind');
  assert.equal(env.group, 'sky');
  assert.deepEqual([...active], ['wind']);
});

// Hold the projection worker at a known frame and advance only the playback clock.
async function viewer(t, { expires = 0, saveData = false, provider = 'FMI',
  times = [300, 600, 3900], bytes = 1024, disk = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const rows = times.map(t => ({ t, run: t, prefix: String(t) }));
  const cached = new Set(), downloads = [];
  const elements = {}, requests = [];
  const $ = id => elements[id] ??= {
    style: {}, classList: { toggle() {} }, setAttribute(k,v) { this[k] = v; },
    removeAttribute(k) { delete this[k]; }, replaceChildren() {},
    getContext() { return { save(){}, restore(){}, rotate(){}, drawImage(m) { elements.jmaCanvas.value = m.value; } }; },
  };
  const env = {
    URLSearchParams, AbortController, AbortSignal, Date, performance: { now: Date.now }, location: {}, $,
    setTimeout, clearTimeout, setInterval, clearInterval,
    window: { addEventListener() {} }, document: { addEventListener() {}, createElement: () => ({style: {}}) },
    jmaData: { products: {}, covers: () => false }, livePanel: { moving() {} },
    mapCompass: {flat:0}, light3D: true, navigator: { onLine: true, connection: { saveData } },
    liveCache: {
      deadline: () => expires > Date.now() ? expires : 0,
      recentSize: (kind, provider, url) => expires > Date.now() && cached.has(url) ? bytes : 0,
      maxBytes: 32 * 1024 * 1024, maxEntries: 1024,
      canPack: bytes => disk || bytes <= 4 * 1024 * 1024,
    },
    apiMonitor: { paused: () => false, reused() {} },
    liveData: { products: { scan: { name: 'Scan' } } },
    localMaps: {
      products: { scan: { id: 'scan', name: 'Scan', local: true, provider, phase: 'Radar', raw: true, maxAge: 1800 } },
      allowed: () => true, frames: async () => rows, reset() {},
      async fetchScan(s, frame, signal) {
        signal.throwIfAborted();
        downloads.push(frame.t);
        cached.add(frame.prefix);
      },
      raster(s, frame) {
        cached.add(frame.prefix);
        const { promise, resolve, reject } = Promise.withResolvers();
        requests.push({ time: frame.t, reject, finish: () => resolve({
          m: { value: frame.t, width: 1, height: 1, read: () => frame.t,
            getContext: () => ({ getImageData: () => ({data: [0,0,0,255]}) }) },
          plan: { units: 1, left: 0, top: 0 },
        }) });
        return promise;
      },
    },
    map: {
      getCenter: () => ({lat: 60, lng: 24}), getZoom: () => 1,
      getSize: () => ({x: 1,y: 1}), getPixelOrigin() {},
      containerPointToLayerPoint: () => ({ add: () => ({x: 0, y: 0}) }),
    },
    active: new Set(['scan']), layer: 'scan', opacity: {scan: 1}, clock: String, world: () => [0,0],
    stampTime: () => env.imageHour, imageHour: null, stop() {}, show() {}, icon: String, box: () => [],
    glReady: false, relief: null, offlineMode: false, pastMap: null, movingMap: false, inspection: null,
  };
  const api = vm.runInNewContext(fs.readFileSync(__dirname + '/../dist/imagery.js','utf8') +
    '\nimageryMap', env);
  const tick = async (ms = 0) => {
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
  };
  api.setup();
  api.sync();
  await tick();
  await tick();
  requests[0].finish();
  await tick();
  function visible(time) {
    assert.equal($('jmaCanvas').hidden, false);
    assert.equal($('jmaCanvas').value, time);
    assert.equal($('jmaStamp').textContent, time + ' UTC');
    assert.equal(env.imageHour, Math.floor(time / 3600) * 3600);
    assert.equal(api.reading({}), 'Scan · ' + time);
  }
  visible(times.at(-1));
  return { $, requests, downloads, visible, api, tick };
}

test('Playback prepares one complete frame ahead and never separates the picture from its clock', async t => {
  const { $, requests, visible, tick } = await viewer(t);
  $('jmaPlay').onclick();
  await tick();
  visible(3900);
  requests[1].finish();
  await tick();
  await tick();
  visible(300);
  assert.deepEqual(requests.map(r => r.time), [3900, 300, 600]);
  await tick(1150);
  visible(300);
  requests[2].finish();
  await tick();
  visible(600);
  await tick();
  requests[3].finish();
  await tick(900);
  visible(600);
  await tick(50);
  visible(3900);
  assert.equal(requests.length, 4);
});

test('Pause, superseded scrubs and movement prevent stale frames from appearing', async t => {
  const { $, requests, visible, api, tick } = await viewer(t);
  $('jmaPlay').onclick();
  await tick();
  api.pause();
  requests[1].finish();
  await tick(1200);
  visible(3900);
  const scrub = i => $('jmaScrub').oninput({target: {value: i}});
  scrub(0);
  await tick(110);
  scrub(1);
  await tick(110);
  requests[3].finish();
  await tick();
  requests[2].finish();
  await tick();
  visible(600);
  scrub(0);
  await tick(110);
  api.moving();
  requests[4].finish();
  await tick();
  assert.equal($('jmaCanvas').hidden, true);
});

test('Pausing also cancels a fully prepared frame waiting for its display time', async t => {
  const { $, requests, visible, tick } = await viewer(t);
  $('jmaPlay').onclick();
  await tick();
  requests[1].finish();
  await tick();
  await tick();
  requests[2].finish();
  await tick();
  $('jmaPlay').onclick();
  await tick(1200);
  visible(300);
  assert.equal(requests.length, 3);
});

test('A failed animation frame stops playback with the preceding time and a retry action', async t => {
  const { $, requests, visible, tick } = await viewer(t);
  $('jmaPlay').onclick();
  await tick();
  requests[1].reject(Error('missing scan'));
  await tick(2000);
  visible(3900);
  assert.equal($('jmaRetry').hidden, false);
  assert.equal($('jmaPlay').innerHTML, 'play');
  $('jmaRetry').onclick();
  await tick();
  assert.equal(requests[2].time, 300);
  requests[2].finish();
  await tick();
  visible(300);
});

test('Layer selection prepares nearby scans without changing the map and a seek takes over in-flight work', async t => {
  const { $, requests, tick, visible } = await viewer(t, {expires: 500});
  const scrub = i => $('jmaScrub').oninput({target: {value: i}});
  await tick(90);
  assert.deepEqual(requests.map(r => r.time), [3900, 600]);
  visible(3900);
  scrub(1);
  await tick();
  requests[1].finish();
  await tick();
  visible(600);
  await tick(90);
  assert.equal(requests[2].time, 300);
  requests[2].finish();
  await tick();
  visible(600);
  scrub(0);
  await tick();
  visible(300);
  assert.equal(requests.length, 3);
  await tick(500);
  scrub(1);
  await tick(50);
  assert.equal(requests.length, 4);
  visible(300);
});

for (const options of [{expires: 0}, {expires: 5000, saveData: true}, {expires: 5000, provider: 'ECCC'}]) {
  test('No speculative requests with ' + JSON.stringify(options), async t => {
    const { tick, requests } = await viewer(t, options);
    await tick(500);
    assert.equal(requests.length, 1);
  });
}

test('Moving the map invalidates a speculative projection before it can commit', async t => {
  const { api, $, tick, requests } = await viewer(t, {expires: 5000});
  await tick(90);
  api.moving();
  requests[1].finish();
  await tick(500);
  assert.equal(requests.length, 2);
  assert.equal($('jmaCanvas').hidden, true);
});

const longSeries = Array.from({length: 16}, (_, i) => (i + 1) * 300);
async function warmScans(t, bytes, disk) {
  const v = await viewer(t, {expires: 60000, times: longSeries, bytes, disk});
  for (const i of [1, 2]) {
    await v.tick(500);
    v.requests[i].finish();
    await v.tick();
  }
  return v;
}

test('All 16 scans load nearest first but only the three closest need projection', async t => {
  const { $, requests, downloads, tick, visible } = await warmScans(t);
  for (let i = 0; i < 16; i++) await tick(500);
  assert.deepEqual(requests.map(r => r.time), [4800, 4500, 4200]);
  assert.deepEqual(downloads, longSeries.slice(0, -3).reverse());
  visible(4800);
  $('jmaScrub').oninput({target: {value: 14}});
  await tick();
  visible(4500);
  await tick(500);
  assert.equal(downloads.length, 13);
});

test('Large scans stop background work at the live cache budget', async t => {
  const { downloads, tick, visible } = await warmScans(t, 8 * 1024 * 1024);
  for (let i = 0; i < 8; i++) await tick(500);
  assert.deepEqual(downloads, [3900]);
  visible(4800);
});

test('Without device storage, only warm distant scans that fit in compressed memory', async t => {
  const { downloads, tick } = await warmScans(t, 2 * 1024 * 1024, false);
  for (let i = 0; i < 8; i++) await tick(500);
  assert.deepEqual(downloads, [3900, 3600]);
});

test('Moving the camera cancels the rest of a long scan queue', async t => {
  const { downloads, api, tick } = await warmScans(t);
  await tick(500);
  assert.ok(downloads.length > 0 && downloads.length < 13);
  const before = [...downloads];
  api.moving();
  await tick(5000);
  assert.deepEqual(downloads, before);
});

test('A burst of slider events draws only the last forecast hour and history date', () => {
  const callbacks = new Map(), draws = [], controls = {};
  const $ = id => controls[id] ??= {};
  let id = 0;
  const env = {
    $, animationTimer: 0, forecastSeek: 0, offset: 0,
    pastMap: { days: Array(30), length: 7, all: true },
    requestAnimationFrame(fn) { callbacks.set(++id, fn); return id; },
    cancelAnimationFrame(key) { callbacks.delete(key); },
    show() { draws.push(env.offset); },
    paintPastTime() { draws.push(env.pastMap.index); },
  };
  for (const [file, name, end] of [
    ['forecast.js', 'time', 'now'],
    ['history-map.js', 'pastScrub', 'pastAll'],
  ]) {
    const js = fs.readFileSync(__dirname + '/../dist/' + file, 'utf8');
    vm.runInNewContext(js.slice(js.indexOf("$('" + name + "').oninput"), js.indexOf("$('" + end + "').onclick")), env);
    for (const value of [2, 6, 3]) $(name).oninput({target: {value}});
    assert.equal(callbacks.size, 1);
    for (const draw of callbacks.values()) draw();
    callbacks.clear();
  }
  assert.deepEqual(draws, [3, 26]);
  assert.equal(env.pastMap.all, false);
});
