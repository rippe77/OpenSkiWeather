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
  const elements = {};
  let tick = 0;
  const hits = [];
  const context = vm.createContext({
    Date: clock,
    Delaunator,
    AbortController,
    URLSearchParams,
    offlineMode: false,
    weatherLayers: () => ['wind'],
    document: { hidden: false, getElementById: id => elements[id] ??= {children: []}, addEventListener() {} },
    navigator: { onLine: true },
    apiMonitor: {
      mapResult() {},
      paused: () => 0,
      detailQuota() {
        return {budget: 100, blocked: []};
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
      read('model-runs'),
      read('weather-cache'),
      read('weather'),
      read('models'),
      map.slice(map.indexOf('function weatherNode('), map.indexOf('const patchy')),
      history.slice(0, history.indexOf('function renderPastInspection')),
      read('grid-detail').replace(
        /return\s*\{\s*setup,/,
        'return {collect,triangulate,candidates,contrasts,location,setup,',
      ),
      'grid={bounds:[0,0,1,1]};forecastSamples=capture;',
      '({weatherCache,gridDetail,gridPlan,weatherNode,world,coords,pastValue,blendPast,pastDaily,historySamples,setState(s){pastMap=s}})',
    ].join('\n'),
    context,
  );
  async function advance(ms) {
    const timer = [...timers.values()].find(t => t.ms === ms);
    assert.ok(timer, 'Expected a ' + ms + ' ms timer');
    timer.fn();
    await next();
  }
  api.gridDetail.setup();
  return { ...api, clock, timers, context, hits, elements, advance };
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
test('Fine spreads 2, 4 and 8 subdivisions across every visible cell before the next level', () => {
  const a = app(), b = [0.5, 0.375, 0.75, 0.5625];
  const plan = a.gridPlan(b);
  const nx = plan.n - 1, ny = plan.points.length / plan.n - 1;
  const fine = a.gridDetail.candidates(plan, b, 'fine');
  const all = [...plan.points, ...fine];
  const xy = all.map(([lat,lng]) => a.world({lat,lng}).map((x,i) => (x-b[i]) / plan.step));
  assert.equal(all.length, (8 * nx + 1) * (8 * ny + 1));
  for (const scale of [2, 4, 8]) {
    const level = xy.slice(0, (scale * nx + 1) * (scale * ny + 1));
    const keys = new Set(level.map(p => p.map(v => Math.round(v * scale)).join(',')));
    assert.equal(keys.size, level.length);
    for (let x = 0; x <= nx * scale; x++) for (let y = 0; y <= ny * scale; y++)
      assert.ok(keys.has(x + ',' + y));
  }
  const first = xy.slice(plan.points.length, plan.points.length + 12);
  assert.equal(new Set(first.map(([x, y]) => (x >= nx / 2) + ',' + (y >= ny / 2))).size, 4);
});

test('Auto adds finer samples at sharp gradients without changing flat coverage or exceeding Fine', () => {
  const a = app(), d = a.gridDetail, plan = a.gridPlan(viewport);
  const base = d.candidates(plan, viewport, 'auto');
  const flat = plan.points.map(() => [0]);
  const hot = Math.floor(plan.points.length / 2) + 2;
  const peak = flat.map((values,i) => i === hot ? [5] : values);
  const original = new Set(base.map(String));
  assert.deepEqual(d.candidates(plan,viewport,'auto',flat),base);
  const auto = d.candidates(plan,viewport,'auto',peak);
  assert.ok(auto.length > base.length && auto.length <= 64);
  const fine = new Set(d.candidates(plan,viewport,'fine').map(String));
  const xy = ([lat,lng]) => a.world({lat,lng});
  const centre = xy(plan.points[hot]);
  assert.ok(auto.every(p => fine.has(String(p))));
  for (const p of auto.filter(q => !original.has(String(q))))
    assert.ok(xy(p).every((x,k) => Math.abs(x-centre[k]) <= plan.step + 1e-10));
});
test('Contrast follows the selected hour and active weather, including wind across north', () => {
  const a = app(), d = a.gridDetail, plan = a.gridPlan(viewport);
  const nodes = plan.points.map(()=>row(9));
  const get = () => d.candidates(plan,viewport,'auto',d.contrasts(plan,{...plan,nodes},null));
  const count = d.candidates(plan,viewport,'auto').length;
  const peak = nodes[Math.floor(nodes.length/2)+2].hourly;
  vm.runInContext('hour=3600',a.context);
  nodes.forEach(r=>r.hourly.wind_direction_10m[0]=359);
  peak.wind_direction_10m[0]=1;
  assert.equal(get().length,count);
  peak.wind_direction_10m[0]=180;
  assert.ok(get().length>count);
  a.context.weatherLayers=()=>['temp'];
  assert.equal(get().length,count);
  peak.temperature_2m[0]=1;
  assert.ok(get().length>count);
  a.context.weatherLayers=()=>['snow'];
  peak.snowfall[0]=0;
  assert.ok(get().length>count);
  vm.runInContext('hour=7200',a.context);
  assert.equal(get().length,count);
});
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
  const density = [8, 4, 2].find(n => p.km / n >= p.floorKm);
  assert.ok(density >= 4 && fine.length > 57);
  assert.equal(new Set(fine.map(String)).size, fine.length);
  await add(a, group, auto, (b) => b.map(() => row(8)));
  assert.equal(collect().visible.length, 58);
  await add(a, group, fine, (b) => b.map(() => row(8)));
  assert.equal(collect().visible.length, 20 + fine.length);
  for (const [x, y] of [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
  ]) {
    const shift = viewport.map((v, i) => v + (i % 2 ? y : x) * p.step);
    const plan = a.gridPlan(shift);
    d.collect({ ...plan, nodes: plan.points.map(() => row(3)) }, shift, (v) => v, false, group);
    assert.equal(collect().visible.length, 20 + fine.length);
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
  assert.equal(estimate(interpolate(3600)(0.5, 0.5), 4), 30);
  const replacement = Promise.withResolvers();
  const pending = add(a, group, [[0, 0]], () => replacement.promise);
  await next();
  assert.equal(estimate(interpolate(3600)(0.5, 0.5), 4), 30);
  replacement.resolve([row(15)]);
  await pending;
  assert.equal(estimate(interpolate(3600)(0.5, 0.5), 4), 15);
  a.clock.ms += 24 * a.weatherCache.lifetime;
  assert.ok(estimate(interpolate(3600)(0.5, 0.5), 4) <= 9);
});
test('History fetches just the new metric, reusing one temperature series for all three reductions', async () => {
  const a = app(), calls = [], signal = new AbortController().signal;
  const state = {zone:'UTC', days:[{key:'2026-01-01',hours:[{t:0},{t:3600}]}]};
  a.context.fetchHourly = async (points, signal, fields) => {
    calls.push(fields);
    return [{hourly: {time:[0,3600,7200], [fields]: [2,4,0]}}];
  };
  const get = async metric => {
    state.metric = metric;
    return (await a.historySamples([[45,6]], signal, state, true)).rows[0][0];
  };
  assert.equal((await get('low')).low, 2);
  assert.equal((await get('high')).high, 4);
  assert.equal((await get('temp')).temp, 3);
  assert.equal((await get('snow')).snow, 4);
  assert.equal((await get('low')).low, 2);
  assert.deepEqual(calls, ['temperature_2m', 'snowfall']);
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
  a.context.apiMonitor.detailQuota = () => ({budget, blocked: ['24 h']});
  const promise = a.gridDetail.refine(a.gridPlan(viewport), viewport, controller.signal);
  await next();
  const {advance} = a;
  assert.equal(a.hits.length, 0);
  await advance(450);
  assert.equal(a.hits.length, 0);
  budget = 40;
  await advance(15000);
  assert.equal(a.hits.length, 1);
  assert.equal(a.hits[0].length, 12);
  controller.abort();
  await promise;
  assert.equal(a.hits.length, 1);
  assert.equal(a.timers.size, 0);
});
test('Retry wakes the current queue once, continues after success and expires on a new view', async () => {
  const a = app(), button = a.elements.gridRetry;
  a.context.apiMonitor.detailQuota = (history, fields, retry) =>
    ({budget: retry?.includes('24 h') ? 30 : 0, blocked: ['24 h']});
  const start = () => {
    const controller = new AbortController();
    const task = a.gridDetail.refine(a.gridPlan(viewport), viewport, controller.signal);
    return {controller, task};
  };
  const first = start();
  await next();
  await a.advance(450);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(button.ariaLabel, 'Quota pause. Retry');
  assert.equal(a.elements.gridRetryTime.textContent, '');
  assert.equal(a.elements.gridState.hidden, true);
  assert.equal(a.elements.gridState.textContent, '24 h estimate');
  assert.match(button.title, /24 h estimate/);
  button.onclick();
  button.onclick();
  await next();
  assert.equal(button.hidden, true);
  assert.equal(a.elements.gridState.hidden, false);
  assert.equal(a.hits.length, 1);
  assert.ok(a.hits[0].length <= 12);
  await a.advance(200);
  assert.equal(a.hits.length, 2);
  first.controller.abort();
  await first.task;
  const second = start();
  await next();
  await a.advance(450);
  assert.equal(a.hits.length, 2);
  second.controller.abort();
  button.onclick();
  await second.task;
  assert.equal(a.hits.length, 2);
  assert.equal(a.timers.size, 0);
});
test('A manual attempt at the minute reserve tries one point then pauses automatic sampling', async () => {
  const a = app(), controller = new AbortController();
  a.context.apiMonitor.detailQuota = () => ({budget: 0, blocked: ['1 min']});
  const task = a.gridDetail.refine(a.gridPlan(viewport), viewport, controller.signal);
  await next();
  await a.advance(450);
  a.elements.gridRetry.onclick();
  await next();
  assert.equal(a.hits[0].length, 1);
  await a.advance(200);
  assert.equal(a.elements.gridRetry.hidden, false);
  await a.advance(15000);
  assert.equal(a.hits.length, 1);
  controller.abort();
  await task;
});
test('HTTP 429 revokes a manual retry, honours the server wait and keeps the failed locations queued', async () => {
  const a = app(), controller = new AbortController(), button = a.elements.gridRetry;
  let seconds = 0;
  a.context.apiMonitor.paused = () => seconds;
  a.context.apiMonitor.detailQuota = (history, fields, retry) =>
    ({budget: !seconds && retry?.length ? 12 : 0, blocked: ['24 h']});
  a.context.forecastSamples = async batch => {
    a.hits.push(batch);
    if (a.hits.length === 1) {
      seconds = 2;
      return {error: Error('HTTP 429 · Rate limit'), rows: batch.map((point, i) => i ? null : point)};
    }
    return {rows: batch};
  };
  const task = a.gridDetail.refine(a.gridPlan(viewport), viewport, controller.signal);
  await next();
  await a.advance(450);
  button.onclick();
  await next();
  assert.equal(button.disabled, true);
  assert.equal(button.ariaLabel, 'Quota pause. Retry in 2 s');
  assert.equal(a.elements.gridRetryTime.textContent, '2 s');
  assert.equal(a.elements.gridState.textContent, 'Open-Meteo · 429');
  button.onclick();
  await next();
  assert.equal(a.hits.length, 1);
  seconds = 0;
  await a.advance(1000);
  assert.equal(button.disabled, false);
  assert.equal(button.ariaLabel, 'Quota pause. Retry');
  assert.equal(a.elements.gridRetryTime.textContent, '');
  assert.equal(a.hits.length, 1);
  button.onclick();
  await next();
  assert.deepEqual(a.hits[1].slice(0, 11), a.hits[0].slice(1));
  assert.ok(!a.hits[1].includes(a.hits[0][0]));
  controller.abort();
  await task;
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

test('Expired refinement samples remain visible at quota and are requested again when it clears', async () => {
  const a = app(), d = a.gridDetail, plan = a.gridPlan(viewport);
  const controller = new AbortController();
  const targets = d.candidates(plan, viewport, 'auto');
  await add(a, group, targets, points => points.map(() => row(30)));
  a.clock.ms += a.weatherCache.lifetime;
  const cached = await d.cachedSurface(plan, controller.signal, null);
  const count = () => d.collect(cached, viewport, r => r, false, group).visible.length;
  assert.equal(count(), targets.length);
  let budget = 0;
  a.context.apiMonitor.detailQuota = () => ({budget, blocked: ['24 h']});
  const pending = d.refine(plan, viewport, controller.signal);
  await next();
  await a.advance(450);
  assert.equal(a.hits.length, 0);
  assert.equal(count(), targets.length);
  budget = 12;
  await a.advance(15000);
  assert.deepEqual(a.hits[0], targets.slice(0,12));
  controller.abort();
  await pending;
});

test('Expiry removes individual base and retained samples without erasing younger neighbours', async () => {
  const a = app(), d = a.gridDetail, plan = a.gridPlan(viewport);
  const old = a.clock.ms, detail = d.candidates(plan, viewport, 'auto').slice(0, 1);
  await add(a, group, detail, () => [row(30)]);
  const base = {...plan, nodes: plan.points.map(() => row(8)), at: old, partial: false,
    times: plan.points.map((_, i) => old + (i ? 1000 : 0))};
  a.context.testGrid = base;
  vm.runInContext('grid=testGrid;gridAt=grid.at', a.context);
  const count = () => d.collect(base, viewport, r => r, false, group).items.length;
  assert.equal(count(), plan.points.length + 1);
  a.clock.ms += 2 * a.weatherCache.lifetime - 1;
  assert.equal(d.expire(), false);
  a.clock.ms++;
  assert.equal(d.expire(), true);
  assert.equal(base.nodes[0], null);
  assert.equal(base.partial, true);
  assert.equal(base.at, old + 1000);
  assert.equal(count(), plan.points.length - 1);
  a.clock.ms += 1000;
  a.context.offlineMode = true;
  assert.equal(d.expire(), false);
  assert.ok(base.nodes[1]);
  a.context.offlineMode = false;
  assert.equal(d.expire(), true);
  assert.equal(vm.runInContext('grid', a.context), null);
});
