// No external requests. Exercise the shipped index and the browser loader together.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  vm = require('node:vm');
const { createHash } = require('node:crypto');
const read = (f) => fs.readFileSync(__dirname + '/../dist/' + f, 'utf8');
const manifest = JSON.parse(read('ski/index.json'));
function loadModule(fetch) {
  return vm.runInNewContext(read('ski-data.js') + ';skiData', { fetch, DOMException, AbortSignal, URL, navigator: {onLine:true} });
}
const ski = loadModule();
const xy = (lng, lat) => [(180 + lng) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2];
const view = (lng, lat, spread = 0.045) => [
  ...xy(lng - spread, lat + spread),
  ...xy(lng + spread, lat - spread),
];
test('Reading a ski map near day 180 does not renew the index or the in-memory routes',async()=>{
  const retention=180*86400000;
  let now=retention-1, reads=0;
  const navigator={onLine:true};
  const deviceStore={retention,async find(key) {
    reads++;
    if (now<retention) return {blob:new Blob([read(key)]),keepUntil:retention};
  }};
  const api=vm.runInNewContext(read('ski-data.js')+';skiData',{
    deviceStore, navigator, AbortSignal, Date:class extends Date {static now(){return now;}},
    fetch:async()=>{throw new TypeError('Network interrupted');},
  });
  const area=view(24.84,67.79);
  assert.ok((await api.load(area)).length>0);
  const count=reads;
  await api.load(area);
  assert.equal(reads,count);
  now++;
  navigator.onLine=false;
  await assert.rejects(api.load(area),/offline/);
  assert.equal(reads,count+1);
});
test('Each ski feature has valid geometry and is reachable from all intersected map cells', () => {
  const counts = [0, 0, 0];
  const layerCounts = { piste: 0, freeride: 0, touring: 0 };
  const details = { features: 0, descriptions: 0, websites: 0 };
  for (const [id, file] of manifest.files.entries()) {
    const bytes = read('ski/' + file);
    assert.equal(file, createHash('sha256').update(bytes).digest('hex').slice(0, 14) + '.json');
    for (const record of JSON.parse(bytes)) {
      const {
        parts, layers,
        type,
        bounds: [w, s, e, n],
      } = ski.decode(record);
      counts[type]++;
      if (layers.includes('freeride') || layers.includes('touring')) {
        const info = ski.routeInfo(record);
        assert.match(info.source, /^https:\/\/openskimap\.org\/\?obj=[a-f0-9]{40}$/);
        assert.ok(info.low == null || info.low <= info.high);
        details.features++;
        if (info.description) details.descriptions++;
        if (info.websites.length) details.websites++;
      } else assert.equal(record[7], undefined);
      if (type !== 2) {
        assert.ok(layers.length && new Set(layers).size === layers.length);
        assert.ok(!(layers.includes('piste') && layers.includes('freeride')));
        for (const layer of layers) layerCounts[layer]++;
      }
      for (const line of parts) {
        assert.ok(line.length >= (type === 1 ? 4 : 2));
        if (type === 1) assert.ok(line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1]);
        for (const [x, y] of line) assert.ok(Math.abs(x) <= 180 && Math.abs(y) <= 85.0512);
      }
      const tile = (x, y) => xy(x, y).map((u) => Math.floor(2048 * u));
      const [a, b] = tile(w, n),
        [c, d] = tile(e, s);
      for (let i = a; i <= c; i++)
        for (let j = b; j <= d; j++) {
          const ids = manifest.index[i + j * 2048];
          assert.ok(
            ids === id || (Array.isArray(ids) && ids.includes(id)),
            file + ' absent from ' + i + '/' + j,
          );
        }
    }
  }
  assert.deepEqual(counts, [manifest.counts.run, manifest.counts.area, manifest.counts.lift]);
  assert.deepEqual(layerCounts, manifest.layers);
  assert.deepEqual(details, manifest.routeDetails);
  assert.ok(details.descriptions && details.websites);
  assert.ok(layerCounts.freeride && layerCounts.touring);
});
test('Route notes survive offline storage, including missing text and zero elevation', () => {
  const data = ['a'.repeat(40), 0, 509, 'Original <text> · Å', ['https://catamounttrail.org/']];
  const record = [0, 'unknown', 0, 'Section', '', '??AA', ['touring'], data];
  const saved = ski.decode(JSON.parse(JSON.stringify(record)));
  const info = ski.routeInfo(saved.record);
  assert.equal(info.description, data[3]);
  assert.equal(info.low, 0);
  assert.equal(info.high, 509);
  assert.deepEqual(Array.from(info.websites), data[4]);
  assert.equal(ski.routeInfo(record.slice(0, 7)), null);
  record[7] = ['bad&id=2', null, null, null, ['javascript:alert(1)', 'http://example.org',
    'https://user@catamounttrail.org', 'https://localhost', 'https://127.0.0.1/']];
  const invalid = ski.routeInfo(record);
  assert.equal(invalid.websites.length, 0);
  assert.equal(invalid.source, null);
  assert.equal(invalid.description, '');
  assert.equal(invalid.low, null);
});
test('Only the terrain group shows ski controls, including after leaving history', () => {
  const script = read('app.js');
  const elements = { groups: {}, skiControls: {}, outdoorControls: {} };
  const world = {
    $: (id) => elements[id],
    document: { querySelectorAll: () => [] },
    pastMap: null,
    group: 'sky',
  };
  const render = vm.runInNewContext(
    script.slice(script.indexOf('function renderLayerGroups('), script.indexOf('function renderLayers(')) +
      'renderLayerGroups', world,
  );
  for (const group of ['sky', 'terrain', 'snow', 'outdoor', 'live', 'japan', 'terrain']) {
    world.group = group;
    render();
    assert.equal(elements.groups.hidden, false);
    assert.equal(elements.skiControls.hidden, group !== 'terrain', group);
    assert.equal(elements.outdoorControls.hidden, group !== 'outdoor', group);
  }
  world.pastMap = {};
  render();
  assert.ok(elements.groups.hidden && elements.skiControls.hidden);
  world.pastMap = null;
  render();
  assert.ok(!elements.groups.hidden && !elements.skiControls.hidden);
});

test('Freeride and ski touring stay distinct from pistes and old saved maps still decode', () => {
  const feature = (grade, layers) => ski.decode([0, grade, 0, 'Test', '', '??AA', layers]);
  const old = feature('freeride');
  assert.equal(old.colour, ski.palette.orange);
  assert.deepEqual([...old.layers], ['freeride']);
  assert.deepEqual([...feature('extreme').layers], ['piste']);
  const shared = feature('advanced', ['freeride', 'touring']);
  const shown = (...layers) => ski.forLayers(shared, new Set(layers));
  assert.equal(shown('piste'), null);
  assert.equal(shown('freeride').colour, ski.palette.orange);
  assert.equal(shown('touring').colour, ski.palette.purple);
  assert.equal(shown('touring', 'freeride').colour, ski.palette.purple);
  assert.equal(shown('freeride').colour, ski.palette.orange);
  assert.match(shown('touring').kind, /Ski touring/);
  assert.match(shown('freeride').kind, /Freeride/);
  assert.match(shown('freeride').kind, /advanced/);
  assert.ok(!ski.forLayers(feature('unknown', ['touring']), new Set(['piste', 'freeride'])));
});
test('Regional grading, names and route markings use the same schema as the legend', () => {
  for (const [region, easy, intermediate] of [
    [0, 'blue', 'red'],
    [1, 'green', 'blue'],
    [2, 'green', 'red'],
  ]) {
    const info = (g) => ski.describe([0, g, region, '', '']);
    assert.equal(info('easy').colour, ski.palette[easy]);
    assert.equal(info('intermediate').colour, ski.palette[intermediate]);
    assert.ok(info('freeride').route);
    assert.equal(info('unknown').colour, ski.palette.grey);
  }
  const lift = ski.describe([2, 'chair_lift', 0, 'Levi West', 'W']);
  assert.equal(lift.label, 'W · Levi West');
  assert.equal(lift.kind, 'Chairlift');
});
test('Resort views are local, reusable after zoom/pan, and serializable offline', async () => {
  const requests = [];
  const api = loadModule(async (url) => {
    assert.match(url, /^ski\//);
    requests.push(url);
    return { ok: true, blob: () => new Blob([read(url)]) };
  });
  for (const [name, lng, lat, convention] of [
    ['Levi', 24.84, 67.79, 0],
    ['Chamonix', 6.855, 45.943, 0],
    ['Revelstoke', -118.12, 50.96, 1],
    ['Niseko', 140.67, 42.85, 2],
  ]) {
    const b = view(lng, lat),
      features = await api.load(b);
    assert.ok(
      features.some((f) => f.type === 2),
      name + ' lifts',
    );
    assert.ok(
      features.some((f) => f.type === 0 && f.record[2] === convention),
      name + ' grading',
    );
    const lookups = requests.length;
    assert.ok(api.files(manifest, b).length < manifest.files.length / 5);
    await api.load(view(lng, lat, 0.01));
    await api.load(b);
    assert.equal(requests.length, lookups, name + ' reuses data after zoom');
    const stored = JSON.parse(JSON.stringify(features.map((f) => f.record)));
    assert.deepEqual(
      stored.map(ski.decode).map((f) => f.label),
      Array.from(features, (f) => f.label),
    );
    assert.deepEqual(
      Array.from(api.files(manifest, b)),
      Array.from(
        api.files(
          manifest,
          b.map((v, i) => (i % 2 ? v : v + 1)),
        ),
      ),
    );
  }
});
test('Both route layers retain local descriptions after reopening an area without network access', async () => {
  const online = loadModule(async (url) => ({ ok: true, blob: () => new Blob([read(url)]) }));
  const offline = loadModule(() => assert.fail('Opening saved route details must not fetch'));
  for (const [layer, lng, lat] of [
    ['touring', 6.42997, 45.15612],
    ['freeride', -72.5057, 44.92078],
  ]) {
    const features = await online.load(view(lng, lat, 0.02));
    const saved = structuredClone(features.map((f) => f.record));
    const routes = saved.map(offline.decode).map((f) => offline.forLayers(f, new Set([layer])));
    const route = routes.find((f) => f?.route && offline.routeInfo(f.record)?.description);
    assert.ok(route, layer + ' description');
    const info = offline.routeInfo(route.record);
    assert.equal(info.description, route.record[7][3]);
    assert.ok(info.low < info.high);
  }
});
test('Failed downloads can be retried and cancelled views cannot overwrite current data', async () => {
  let fail = true;
  const api = loadModule(async (url) => ({ ok: !fail, blob: () => new Blob([read(url)]) }));
  const b = view(24.84, 67.79);
  await assert.rejects(api.load(b), /unavailable/);
  fail = false;
  await assert.rejects(
    api.load(b, () => false),
    { name: 'AbortError' },
  );
  assert.ok((await api.load(b)).length);
});

test('MapLibre 5 subscriptions keep ski labels aligned after moving the 3D camera', () => {
  const script = read('map.js');
  const events = {};
  let draws = 0, moves = 0;
  const world = {
    gl: {
      on(name, callback) {
        events[name] = callback;
        return { unsubscribe() { delete events[name]; } };
      },
    },
    glReady: true,
    movingMap: false,
    terrainMotion: null,
    weatherMesh: null,
    startMove() { world.movingMap = true; },
    cameraMoved() { world.movingMap = false; moves++; },
    skiMap: { labels() { draws++; } },
    mapTools: { draw() {} },
  };
  vm.runInNewContext(
    script.slice(script.indexOf('function bindTerrainEvents('), script.indexOf('async function toggle3D(')) +
      'bindTerrainEvents();', world,
  );
  events.movestart();
  events.idle();
  assert.equal(draws, 0);
  events.moveend();
  events.resize();
  events.idle();
  assert.equal(moves, 2);
  assert.equal(draws, 1);
});

test('MapLibre reuses its terrain source across all ski layers and saved routes', async () => {
  const api = loadModule(async (url) => ({ ok: true, blob: () => new Blob([read(url)]) }));
  const b = view(6.87, 45.93);
  const features = await api.load(b);
  const layers = [],
    sources = {},
    controls = {};
  const el = (id) => ({
    id,
    textContent: id,
    dataset: {},
    parentElement: { append(toggle) { this.toggle = toggle; }, classList: { toggle() {} } },
    pressed: ['skiFreeride', 'skiTouring'].includes(id) ? 'false' : 'true',
    getContext: () => ({}),
    getAttribute() {
      return this.pressed;
    },
    setAttribute(key, v) {
      if (key === 'aria-pressed') this.pressed = v;
    },
    append() {},
    insertCell() {
      return el();
    },
    style: {},
  });
  const world = {
    $: (id) => (controls[id] ??= el(id)),
    layerHelp: { attachHelp() {}, hide() {} },
    routeProfile: { checkLayers() {} },
    icon: (name) => name,
    glReady: true,
    movingMap: false,
    offlineMode: false,
    relief: null,
    skiData: { ...api, load: async () => features },
    box: () => b,
    map: { getSize: () => ({ x: 0, y: 0 }) },
    renderInspection() {},
    setTimeout,
    clearTimeout,
    document: { createElement: el },
    window: { addEventListener() {} },
    ResizeObserver: class {
      observe() {}
    },
    MutationObserver: class {
      observe() {}
    },
    gl: {
      getZoom: () => 12,
      addLayer: (layer) => layers.push(layer),
      getSource: (key) => sources[key],
      addSource(key, v) {
        assert.ok(!sources[key]);
        sources[key] = {
          ...v,
          setData(data) {
            this.data = data;
          },
        };
      },
    },
  };
  const app = read('app.js');
  vm.runInNewContext(app.slice(app.indexOf('function syncLayerToggle('), app.indexOf('function renderLayerGroups(')), world);
  const overlay = vm.runInNewContext(read('ski-map.js') + ';skiMap', world);
  overlay.setup();
  overlay.refresh();
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await tick();
  const source = sources['luode-ski'];
  const visible = (t) => source.data.features.filter((f) => f.properties.t === t);
  assert.ok(visible(0).length && visible(1).length && visible(2).length);
  assert.equal(visible(3).length, visible(2).length);
  assert.ok(visible(3).every((f) => f.geometry.coordinates.length === 2));
  assert.deepEqual(
    layers.map((l) => l.id),
    [
      'ski-areas',
      'ski-edges',
      'ski-halo',
      'ski-pistes',
      'ski-routes',
      'ski-lift-case',
      'ski-cables',
      'ski-stations',
    ],
  );
  controls.skiLifts.onclick();
  await tick();
  assert.equal(visible(2).length + visible(3).length, 0);
  assert.ok(visible(0).length);
  controls.skiRuns.onclick();
  assert.equal(source.data.features.length, 0);
  controls.skiLifts.onclick();
  await tick();
  assert.equal(visible(0).length + visible(1).length, 0);
  assert.ok(visible(2).length);
  controls.skiLifts.onclick();
  const toggle = controls.skiFreeride.parentElement.toggle;
  assert.equal(toggle.pressed, 'false');
  assert.equal(toggle.innerHTML, 'plus');
  toggle.onclick();
  await tick();
  assert.equal(controls.skiFreeride.pressed, 'true');
  assert.equal(toggle.pressed, 'true');
  assert.equal(toggle.innerHTML, 'check');
  const routes = (colour) => visible(0).filter((f) => f.properties.route && f.properties.c === colour);
  const orange = routes(api.palette.orange).length;
  assert.ok(orange);
  assert.equal(visible(0).length, orange);
  controls.skiTouring.onclick();
  await tick();
  const purple = routes(api.palette.purple).length;
  assert.ok(purple && routes(api.palette.orange).length);
  const saved = JSON.parse(JSON.stringify(features.map((f) => f.record)));
  world.offlineMode = true;
  world.offlinePack = { ski: saved, skiVersion: api.packVersion };
  world.skiData.load = () => assert.fail('Saved maps must use local ski data');
  controls.skiFreeride.onclick();
  await tick();
  assert.equal(toggle.pressed, 'false');
  assert.equal(toggle.innerHTML, 'plus');
  assert.equal(visible(0).length, purple);
  assert.equal(routes(api.palette.purple).length, purple);
  assert.equal(controls.skiNotice.hidden, true);
  delete world.offlinePack.skiVersion;
  overlay.refresh();
  await tick();
  assert.match(controls.skiNotice.textContent, /Update this saved area/);
  assert.equal(layers.length, 8);
});
