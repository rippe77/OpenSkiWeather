// No external requests. Exercise the shipped index and the browser loader together.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  vm = require('node:vm');
const { createHash } = require('node:crypto');
const read = (f) => fs.readFileSync(__dirname + '/../dist/' + f, 'utf8');
const manifest = JSON.parse(read('ski/index.json'));
function loadModule(fetch) {
  return vm.runInNewContext(read('ski-data.js') + ';skiData', { fetch, DOMException, AbortSignal });
}
const ski = loadModule();
const xy = (lng, lat) => [(180 + lng) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2];
const view = (lng, lat, spread = 0.045) => [
  ...xy(lng - spread, lat + spread),
  ...xy(lng + spread, lat - spread),
];
test('Each ski feature has valid geometry and is reachable from all intersected map cells', () => {
  const counts = [0, 0, 0];
  for (const [id, file] of manifest.files.entries()) {
    const bytes = read('ski/' + file);
    assert.equal(file, createHash('sha256').update(bytes).digest('hex').slice(0, 14) + '.json');
    for (const record of JSON.parse(bytes)) {
      const {
        parts,
        type,
        bounds: [w, s, e, n],
      } = ski.decode(record);
      counts[type]++;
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
    return { ok: true, json: () => JSON.parse(read(url)) };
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
test('Failed downloads can be retried and cancelled views cannot overwrite current data', async () => {
  let fail = true;
  const api = loadModule(async (url) => ({ ok: !fail, json: () => JSON.parse(read(url)) }));
  const b = view(24.84, 67.79);
  await assert.rejects(api.load(b), /unavailable/);
  fail = false;
  await assert.rejects(
    api.load(b, () => false),
    { name: 'AbortError' },
  );
  assert.ok((await api.load(b)).length);
});

test('MapLibre reuses its terrain source when toggling lifts and pistes', async () => {
  const api = loadModule(async (url) => ({ ok: true, json: () => JSON.parse(read(url)) }));
  const b = view(24.84, 67.79);
  const features = await api.load(b);
  const layers = [],
    sources = {},
    controls = {};
  const el = () => ({
    pressed: 'true',
    getContext: () => ({}),
    getAttribute() {
      return this.pressed;
    },
    setAttribute(key, v) {
      this.pressed = v;
    },
    append() {},
    insertCell() {
      return el();
    },
    style: {},
  });
  const world = {
    $: (id) => (controls[id] ??= el()),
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
  assert.equal(layers.length, 8);
});
