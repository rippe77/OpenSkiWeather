// No network. Exercise the same point cache, sampling planner and triangle
// interpolation used by the forecast renderer and the history time slider.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  vm = require('node:vm');
const Delaunator = require('../dist/vendor/delaunator.min.js');
const read = (name) => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const map = read('map');
const history = read('history-map');
const next = () => new Promise((resolve) => setImmediate(resolve));
function app() {
  const clock = { ms: 1800000000000, now: () => clock.ms };
  const timers = new Map();
  let tick = 0;
  const hits = [];
  const context = vm.createContext({
    Date: clock,
    Delaunator,
    AbortController,
    URLSearchParams,
    offlineMode: false,
    document: { hidden: false },
    apiMonitor: {
      mapResult() {},
      detailBudget() {
        return 100;
      },
    },
    setTimeout(fn, ms) {
      timers.set(++tick, { fn, ms });
      return tick;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    drawField() {},
    renderInspection() {},
    capture: async (batch) => {
      hits.push(batch);
      return { rows: batch };
    },
  });
  const api = vm.runInContext(
    [
      read('weather-cache'),
      read('weather'),
      read('models'),
      map.slice(map.indexOf('function weatherNode('), map.indexOf('const patchy')),
      history.slice(0, history.indexOf('function renderPastInspection')),
      read('grid-detail').replace(
        /return\s*\{\s*setup,/,
        'return {collect,triangulate,candidates,location,setup,',
      ),
      'grid={bounds:[0,0,1,1]};forecastSamples=capture;',
      '({weatherCache,gridDetail,gridPlan,weatherNode,world,coords,pastValue,blendPast,setState(s){pastMap=s}})',
    ].join('\n'),
    context,
  );
  return { ...api, clock, timers, context, hits };
}
const group = 'forecast-v1',
  hist = 'history-grid-v1/Europe/Paris/2026-12-13';
const viewport = [271488, 186292, 272851, 187162].map((n) => n / 524288);
const row = (v) => ({
  hourly: {
    time: [3600, 7200],
    wind_speed_10m: [v, 3],
    wind_direction_10m: [180, 90],
    wind_gusts_10m: [v + 2, 4],
    temperature_2m: [-v, 2],
    snowfall: [v / 2, 0],
    precipitation: [v / 3, 0],
    cloud_cover: [v * 2, 0],
  },
});
const surface = (nodes) => ({ bounds: [0.49, 0.49, 0.51, 0.51], n: 2, nodes });
const add = (a, g, points, load) =>
  a.weatherCache.read(points, { group: g, signal: new AbortController().signal, load });
function estimate(data, index) {
  return data.neighbors.reduce((sum, n, i) => sum + n[index] * data.weights[i], 0);
}
test('World-aligned detail budgets, map-edge rounding, nested grids and all-direction pans', async () => {
  const a = app(),
    d = a.gridDetail;
  const p = a.gridPlan(viewport);
  assert.equal(p.points.length, 42);
  const base = { ...p, nodes: p.points.map(() => row(1)) };
  const collect = () => d.collect(base, viewport, (v) => v, false, group);
  assert.equal(collect().visible.length, 20);
  assert.equal(d.candidates(p, viewport, 'base').length, 0);
  const auto = d.candidates(p, viewport, 'auto'),
    fine = d.candidates(p, viewport, 'fine');
  assert.equal(auto.length, 38);
  assert.equal(fine.length, 57);
  await add(a, group, auto, (b) => b.map(() => row(8)));
  assert.equal(collect().visible.length, 58);
  await add(a, group, fine, (b) => b.map(() => row(8)));
  assert.equal(collect().visible.length, 77);
  for (const [x, y] of [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
  ]) {
    const shift = viewport.map((v, i) => v + (i % 2 ? y : x) * p.step);
    const plan = a.gridPlan(shift);
    d.collect({ ...plan, nodes: plan.points.map(() => row(3)) }, shift, (v) => v, false, group);
    assert.equal(collect().visible.length, 77);
  }
  const tiny = [0.5, 0.5, 0.50001, 0.50001];
  assert.equal(d.candidates(a.gridPlan(tiny), tiny, 'fine').length, 0);
});
test('Zooming out preserves real extremes across all active weather layers and time steps', async () => {
  const a = app(),
    d = a.gridDetail,
    g = surface([4, 5, 7, 9].map(row));
  await add(a, group, [[0, 0]], () => [row(30)]);
  const enabled = ['wind', 'gust', 'temp', 'precip', 'snow', 'clouds'];
  function interpolate(hour, offline = false) {
    const { items, dx, dy } = d.collect(g, g.bounds, (r) => a.weatherNode(r, hour, enabled), offline, group);
    return d.triangulate(items, g.bounds, dx, dy);
  }
  const sample = interpolate(3600);
  for (const [i, v] of [30, 32, -30, 10, 15, 60].entries())
    assert.equal(estimate(sample(0.5, 0.5), 4 + i), v);
  assert.equal(sample(0.5, 0.5, true).neighbors[0].hourly.wind_speed_10m[0], 30);
  for (let ix = 1; ix < 20; ix++)
    for (let iy = 1; iy < 20; iy++) {
      const v = estimate(sample(0.49 + ix * 0.001, 0.49 + iy * 0.001), 4);
      assert.ok(v >= 4 - 1e-8 && v <= 30 + 1e-8);
    }
  assert.equal(estimate(interpolate(7200)(0.5, 0.5), 4), 3);
  assert.ok(estimate(interpolate(3600, true)(0.5, 0.5), 4) <= 9);
  a.clock.ms += a.weatherCache.lifetime;
  assert.ok(estimate(interpolate(3600)(0.5, 0.5), 4) <= 9);
});
test('History uses its own date window, time zone and daily reductions', async () => {
  const a = app(),
    d = a.gridDetail,
    days = (v) => [
      { temp: -v, precip: v },
      { temp: 0, precip: 3 },
    ];
  const g = surface([1, 2, 3, 4].map(days));
  await add(a, group, [[0, 0]], () => [row(30)]);
  await add(a, hist, [[0, 0]], () => [days(12)]);
  await add(a, hist.replace('Paris', 'Helsinki'), [[0, 0]], () => [days(85)]);
  await add(a, hist.replace('-13', '-12'), [[0, 0]], () => [days(99)]);
  a.clock.ms += 2 * 3600000;
  function value(key, all, index = 0) {
    a.setState({ index, all, length: 2 });
    const { items, dx, dy } = d.collect(g, g.bounds, (r) => a.pastValue(r, key), false, hist);
    const lookup = d.triangulate(items, g.bounds, dx, dy);
    assert.equal(a.blendPast(lookup(0.5, 0.5)), a.blendPast(lookup(0.5, 0.5, true), key));
    return a.blendPast(lookup(0.5, 0.5));
  }
  assert.equal(value('precip', true), 15);
  assert.equal(value('temp', true), -6);
  assert.equal(value('temp', false), -12);
  assert.equal(value('temp', false, 1), 0);
  a.clock.ms += 22 * 3600000;
  assert.ok(value('precip', true) <= 7);
});
test('Lazy detail pauses at quota, resumes in small batches and stops on a new view', async () => {
  const a = app(),
    controller = new AbortController();
  let budget = 0;
  a.context.apiMonitor.detailBudget = () => budget;
  const promise = a.gridDetail.refine(a.gridPlan(viewport), viewport, controller.signal);
  await next();
  async function advance(ms) {
    const t = [...a.timers.values()].find((t) => t.ms === ms);
    assert.ok(t);
    t.fn();
    await next();
  }
  assert.equal(a.hits.length, 0);
  await advance(450);
  assert.equal(a.hits.length, 0);
  budget = 40;
  await advance(15000);
  await advance(200);
  assert.equal(a.hits.length, 1);
  assert.equal(a.hits[0].length, 12);
  controller.abort();
  await promise;
  assert.equal(a.hits.length, 1);
  assert.equal(a.timers.size, 0);
});
test('Missing base requests keep the cached footprint without filling distant gaps', async () => {
  const a = app(),
    d = a.gridDetail;
  const plan = a.gridPlan(viewport),
    controller = new AbortController();
  const fine = d.candidates(plan, viewport, 'fine').slice(0, 8);
  await add(a, group, fine, (b) => b.map(() => row(30)));
  const cached = await d.cachedSurface(plan, controller.signal, null);
  assert.ok(cached.partial);
  assert.ok(cached.nodes.every((row) => !row));
  const { items, visible, dx, dy } = d.collect(
    cached,
    viewport,
    (r) => r.hourly.wind_speed_10m[0],
    false,
    group,
  );
  assert.equal(visible.length, 8);
  const at = d.triangulate(items, cached.bounds, dx, dy);
  assert.equal(a.blendPast(at(items[0].x, items[0].y)), 30);
  assert.equal(at(plan.bounds[0], plan.bounds[1]), null);
  controller.abort();
  assert.equal(await d.cachedSurface(plan, controller.signal, null), null);
});
test('Auto keeps every eligible centre when a model spacing floor rules out edge samples', () => {
  const a = app();
  const plan = a.gridPlan(viewport);
  plan.floorKm = plan.km * 0.6;
  const auto = a.gridDetail.candidates(plan, viewport, 'auto');
  assert.equal(auto.length, 18);
  assert.deepEqual(auto, a.gridDetail.candidates(plan, viewport, 'fine'));
});
