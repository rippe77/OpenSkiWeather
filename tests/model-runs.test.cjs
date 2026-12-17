const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = name => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const minute = 60000, hour = 60 * minute, start = Date.UTC(2026, 11, 17, 12);
const model = { id: 'icon_global', name: 'ICON Global' };
const group = 'forecast-v1@' + model.id;
const meta = (time, hours = 6) => ({
  last_run_initialisation_time: (time - 4 * hour) / 1000,
  last_run_availability_time: time / 1000,
  update_interval_seconds: hours * 3600,
});

function fixture(saved = new Map()) {
  const calls = [];
  const clock = { now: start + 20 * minute, data: meta(start), pause: 0 };
  const ctx = {
    Date: class extends Date { static now() { return clock.now; } },
    AbortSignal, AbortController, setTimeout: () => 0, clearTimeout() {},
    document: { hidden: false }, navigator: { onLine: true },
    localStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) },
    apiMonitor: {
      paused: () => clock.pause,
      mapResult() {},
      async fetchJSON(url, signal, options, parse) {
        calls.push({url, options});
        if (clock.pause) throw Error('HTTP 429');
        return parse({ json: async () => clock.feeds?.[url.split('/')[4]] ?? clock.data });
      },
    },
  };
  const api = vm.runInNewContext(['model-runs','weather-cache','weather','models'].map(source).join('\n') +
    '\n;({modelRuns,weatherCache,modelAtlas})', ctx);
  return { ...api, ctx, clock, calls, saved };
}

test('Named models have fixed feeds. Best Match without coordinates, unknown, hidden and offline skip checks', async () => {
  const { modelRuns, modelAtlas, calls } = fixture();
  for (const m of modelAtlas.catalog) await modelRuns.check(m);
  assert.equal(calls.length, modelAtlas.catalog.length - 1);
  assert.equal(new Set(calls.map(c => c.url)).size, calls.length);
  for (const { url, options } of calls) {
    assert.match(url, /^https:\/\/api\.open-meteo\.com\/data\/[a-z0-9_]+\/static\/meta\.json$/);
    assert.equal(options.provider, 'Open-Meteo metadata');
  }
  await modelRuns.check({id:'../bad'});
  assert.equal(calls.length, modelAtlas.catalog.length - 1);
  assert.equal(modelRuns.release('best_match'), 0);
  const hidden = fixture();
  hidden.ctx.document.hidden = true;
  await hidden.modelRuns.check(model);
  hidden.ctx.document.hidden = false;
  hidden.ctx.navigator.onLine = false;
  await hidden.modelRuns.check(model);
  assert.equal(hidden.calls.length, 0);
});

test('Shared checks survive reload, wait for availability plus ten minutes and ignore lagging replicas', async () => {
  const first = fixture();
  await Promise.all([first.modelRuns.check(model), first.modelRuns.check(model)]);
  assert.equal(first.calls.length, 1);
  assert.equal(first.calls[0].url, 'https://api.open-meteo.com/data/dwd_icon_global_native/static/meta.json');
  const { modelRuns, weatherCache, calls, clock } = fixture(first.saved);
  const acquired = clock.now, fresh = (at = acquired) => weatherCache.freshAt(group, at);
  clock.now = start + 6 * hour - 1;
  await modelRuns.check(model);
  assert.equal(calls.length, 0);
  assert(fresh());
  assert(!weatherCache.freshAt('forecast-v1', acquired));
  assert(!weatherCache.freshAt('history-point-v1@icon_global', acquired));
  assert(weatherCache.freshAt('history-grid-v1/Europe/Paris@icon_global/2026-12-17', acquired));
  assert(weatherCache.freshAt('elevation-v1@icon_global/1200,1800,2400', acquired));
  clock.now++;
  await modelRuns.check(model); // unchanged at the expected update
  assert.equal(calls.length, 1);
  assert(fresh());
  clock.now += 9 * minute;
  await modelRuns.check(model);
  assert.equal(calls.length, 1);
  clock.now += minute;
  clock.data = meta(clock.now);
  await modelRuns.check(model);
  assert.equal(calls.length, 2);
  assert(fresh());
  clock.now += 10 * minute - 1;
  assert(fresh());
  clock.now++;
  assert(!fresh());
  assert(!fresh(clock.now - 1));
  assert(fresh(clock.now));
  const release = clock.now;
  clock.now += 6 * hour;
  clock.data = meta(start);
  await modelRuns.check(model);
  assert.equal(modelRuns.release(model.id), release);
  assert(fresh(release));
  clock.now += hour;
  assert(!fresh(release));
});

test('Unverified metadata falls back to one hour and respects the provider cooldown', async () => {
  for (const data of [null, {}, meta(start, 0), meta(start, 24), meta(start + hour),
    meta(start - 25 * hour), { ...meta(start), last_run_initialisation_time: '123' }]) {
    const { modelRuns, weatherCache, clock } = fixture();
    clock.data = data;
    await modelRuns.check(model);
    assert.equal(modelRuns.release(model.id), 0);
    assert(!weatherCache.freshAt(group, clock.now - hour));
    assert(weatherCache.freshAt(group, clock.now - hour + 1));
  }
  const { modelRuns, clock, calls } = fixture();
  clock.pause = 1200;
  await modelRuns.check(model);
  clock.pause = 0;
  clock.now += 19 * minute;
  await modelRuns.check(model);
  assert.equal(calls.length, 1);
  clock.now += minute;
  await modelRuns.check(model);
  assert.equal(calls.length, 2);
  assert.equal(modelRuns.release(model.id), start + 10 * minute);
});

test('A request crossing the publication boundary cannot satisfy or overwrite the next run', async () => {
  const { modelRuns, weatherCache, clock } = fixture();
  clock.now = start + 9 * minute;
  await modelRuns.check(model);
  const old = Promise.withResolvers(), sent = Promise.withResolvers();
  const read = load => weatherCache.read([[45, 7]], {
    group, load, signal: new AbortController().signal,
  });
  const slow = read(async () => { sent.resolve(); return old.promise; });
  await sent.promise;
  clock.now += minute;
  const next = await read(async () => [2]);
  assert.equal(next.rows[0], 2);
  old.resolve([1]);
  await assert.rejects(slow, /run changed/);
  assert.equal((await read(async () => [3])).rows[0], 2);
});

test('A new run ends fresh reuse of supplements without invalidating another model', async () => {
  const { clock, modelRuns, weatherCache } = fixture();
  const other = 'forecast-v1@ecmwf_ifs';
  await modelRuns.check(model);
  const read = (key, field) => weatherCache.read([[45, 7]], {
    group: key, signal: new AbortController().signal, fields: [field],
    load: async () => [{ hourly: { time: [0], [field]: [1] } }],
  });
  const hits = key => {
    const seen = [];
    weatherCache.nearby(key, () => true, k => seen.push(k), () => true, { memoryOnly: true });
    return seen.length;
  };
  const initial = await read(group, 'wind');
  clock.now = start + 6 * hour;
  clock.data = meta(clock.now);
  await modelRuns.check(model);
  const filled = await read(group, 'snow');
  assert.equal(filled.at, initial.at);
  assert.equal(filled.rows[0].hourly.wind[0], 1);
  await read(other, 'snow');
  assert.equal(hits(group), 1);
  clock.now += 10 * minute;
  assert.equal(hits(group), 0);
  assert.equal(hits(other), 1);
  const replaced = await read(group, 'snow');
  assert.equal(replaced.rows[0].hourly.wind, undefined);
});

test('A visible model refreshes once at cutover and never repaints a superseded selection', async () => {
  const { modelRuns, modelAtlas, calls, ctx, clock } = fixture();
  const updates = [];
  const app = source('app');
  const code = app.slice(app.indexOf('const seenRuns ='), app.indexOf('setInterval(checkActiveRun'));
  const world = {
    ...ctx, modelRuns, modelAtlas, expireForecasts() {}, currentModel: model, offlineMode: false, movingMap: false,
    place: ['Test', '', 45, 7],
    gridDetail: {sourceTimes: () => new Map([[model.id, start]])},
    pastMap: null, inspection: null, pointAt: start, gridAt: start,
    loadPoint: () => updates.push('point'), loadGrid: () => updates.push('map'),
  };
  const poll = vm.runInNewContext(code + 'checkActiveRun', world);
  world.offlineMode = true;
  await poll();
  assert.equal(calls.length, 0);
  world.offlineMode = false;
  const waiting = poll();
  world.currentModel = modelAtlas.best;
  await waiting;
  assert.deepEqual(updates, []);
  world.currentModel = model;
  world.movingMap = true;
  await poll();
  assert.deepEqual(updates, []);
  world.movingMap = false;
  await poll();
  await poll();
  assert.deepEqual(updates, ['point', 'map']);
  clock.now = start + 6 * hour;
  clock.data = meta(clock.now);
  await poll();
  assert.equal(updates.length, 2);
  clock.now += 10 * minute;
  await poll();
  assert.deepEqual(updates, ['point', 'map', 'point', 'map']);
  assert.equal(calls.length, 2);
});

const finland = [68.056, 24.039], alps = [45.9, 6.865];
const blend = 'forecast-v1';

test('Best Match checks a shared set of plausible feeds per region without sending coordinates', async () => {
  const { modelRuns, modelAtlas, calls } = fixture();
  const best = modelAtlas.best;
  assert.deepEqual([...modelRuns.sources(finland)], ['metno_nordic', 'ecmwf_ifs', 'ecmwf_ifs025']);
  for (const [ll, id] of [[alps, 'icon_d2'], [[51,5], 'knmi_harmonie_arome_netherlands'],
    [[51,-1], 'ukmo_uk_deterministic_2km'], [[40,-105], 'gfs_hrrr'], [[36,138], 'jma_msm'],
    [[0,0], 'gfs_global']]) assert.ok(modelRuns.sources(ll).includes(id));
  await Promise.all([
    modelRuns.check(best, [finland, finland, [61,24], alps]),
    modelRuns.check(best, [alps]),
    modelRuns.check(modelAtlas.byId.get('metno_nordic')),
  ]);
  assert.equal(calls.length, new Set([...modelRuns.sources(finland), ...modelRuns.sources(alps)]).size);
  assert.equal(calls.length, new Set(calls.map(c => c.url)).size);
  for (const {url} of calls) assert.match(url, /^https:\/\/api\.open-meteo\.com\/data\/[a-z0-9_]+\/static\/meta\.json$/);
  assert.match(modelRuns.status(best, finland), /Possible sources at selected point.*Nordic/);
  assert.deepEqual([...modelRuns.sources([NaN, 0])], []);
});

test('A Nordic update only refreshes affected Best Match points and elevations after replication', async () => {
  const { modelRuns, modelAtlas, weatherCache, clock } = fixture();
  const points = [finland, alps], calls = [];
  clock.feeds = { metno_nordic_pp: meta(start, 1) };
  const check = () => modelRuns.check(modelAtlas.best, points);
  const read = () => weatherCache.read(points, {
    group: blend, signal: new AbortController().signal, mapLabel: 'Forecast map',
    load: async batch => {
      calls.push(batch.map(ll => ll[0]).join(','));
      return batch.map(() => calls.length);
    },
  });
  await check();
  const first = await read();
  clock.now = start + hour;
  clock.feeds.metno_nordic_pp = meta(clock.now, 1);
  await check();
  clock.now += 10 * minute - 1;
  assert.equal((await read()).at, first.at);
  clock.now++;
  const changed = await read();
  assert.deepEqual(calls, ['68.056,45.9', '68.056']);
  assert.deepEqual([...changed.rows], [2, 1]);
  assert.deepEqual([...changed.times], [clock.now, first.at]);
  const key = 'elevation-v1/500,700,900/';
  assert(!weatherCache.freshAt(key + '68.0560,24.0390/700', first.at));
  assert(weatherCache.freshAt(key + '45.9000,6.8650/700', first.at));
  clock.now += hour;
  await read();
  assert.equal(calls.length, 2, 'unchanged runs can be reused beyond one hour');
});

test('Best Match uses the one-hour fallback for missing feeds and still observes known releases', async () => {
  const { modelRuns, modelAtlas, clock, weatherCache } = fixture();
  clock.feeds = { metno_nordic_pp: {} };
  await modelRuns.check(modelAtlas.best, [finland, alps]);
  const fresh = (at, ll) => weatherCache.freshAt(blend, at, clock.now, ll);
  assert(!fresh(start, finland));
  assert(fresh(clock.now, finland));
  clock.now += hour;
  assert(!fresh(clock.now - hour, finland));
  assert(fresh(clock.now - hour + 1, finland));
  assert(fresh(clock.now - hour, alps));
});

test('An in-flight Best Match batch retains unaffected replies when one regional run changes', async () => {
  const { modelRuns, modelAtlas, clock, weatherCache } = fixture();
  clock.feeds = { metno_nordic_pp: meta(clock.now) };
  await modelRuns.check(modelAtlas.best, [finland, alps]);
  const old = Promise.withResolvers(), sent = Promise.withResolvers();
  const read = (points, load) => weatherCache.read(points, {
    group: blend, mapLabel: 'Forecast map', signal: new AbortController().signal, load,
  });
  const slow = read([finland, alps], () => { sent.resolve(); return old.promise; });
  await sent.promise;
  clock.now += 10 * minute;
  await read([finland], () => [3]);
  old.resolve([1, 2]);
  const late = await slow;
  assert.match(late.error.message, /run changed/);
  assert.deepEqual([...late.rows], [null, 2]);
  const result = await read([finland, alps], () => [4, 5]);
  assert.deepEqual([...result.rows], [3, 2]);
});

test('Every forecast model previews saved data while revalidating and keeps it through a quota pause', async () => {
  const { modelAtlas, weatherCache, clock } = fixture();
  for (const selected of modelAtlas.catalog) {
    const group = selected === modelAtlas.best ? blend : blend + '@' + selected.id;
    const run = (load, options = {}) => weatherCache.read([alps], {
      group, signal: new AbortController().signal, load, ...options,
    });
    const row = { model: selected.id, hourly: {time: [0], wind: [0]} };
    const first = await run(() => [row]);
    clock.now += hour;
    const previews = [], preview = ([r], at) => previews.push([r, at]);
    const old = Promise.withResolvers(), sent = Promise.withResolvers();
    const update = run(() => { sent.resolve(); return old.promise; }, {mapLabel: 'Forecast map', preview});
    await sent.promise;
    assert.deepEqual(previews, [[row, first.at]]);
    old.reject(Error('HTTP 429'));
    const result = await update;
    assert.equal(result.stale, 1);
    assert.equal(result.at, first.at);
    assert.equal(result.rows[0], row);
    assert.match(result.error.message, /429/);
    const fail = () => { throw Error('offline'); };
    await assert.rejects(run(fail, {preview}), /offline/);
    assert.equal(previews.length, 2);
    await assert.rejects(run(fail, {preview, force: true}), /offline/);
    await assert.rejects(run(fail, {preview, fields: ['rain']}), /offline/);
    await assert.rejects(run(fail, {preview, valid: () => false}), /offline/);
    assert.equal(previews.length, 2);
    assert.equal((await run(fail, {mapLabel:'Forecast detail'})).rows[0], null);
    const next = await run(() => [2], {preview});
    assert.equal(next.rows[0], 2);
    assert.equal(next.at, clock.now);
    assert.equal((await run(fail)).rows[0], 2);
    clock.now += 24 * hour;
    await assert.rejects(run(fail, {preview}), /offline/);
    assert.equal(previews.length, 3);
  }
});

test('Active Best Match polling refreshes only the views affected by a regional update', async () => {
  const { modelRuns, modelAtlas, ctx, clock } = fixture();
  const updates = [], selected = ['Test', '', ...alps];
  const hover = {pinned: false, fields: ['wind'], at: clock.now,
    latlng: {wrap: () => ({lat: finland[0], lng: finland[1]})}};
  const world = {
    ...ctx, modelRuns, modelAtlas, expireForecasts() {}, currentModel: modelAtlas.best, place: selected,
    offlineMode: false, movingMap: false, pastMap: null, inspection: hover, pointAt: clock.now, gridAt: clock.now,
    gridDetail: {sourceTimes: () => new Map(modelRuns.sources(finland).map(id => [id, world.gridAt]))},
    loadPoint: () => updates.push('point'), loadGrid: () => updates.push('map'),
    refreshHover: target => { assert.equal(target, hover); updates.push('hover'); },
  };
  const app = source('app');
  const code = app.slice(app.indexOf('const seenRuns ='), app.indexOf('setInterval(checkActiveRun'));
  const poll = vm.runInNewContext(code + 'checkActiveRun', world);
  clock.feeds = { metno_nordic_pp: meta(start, 1) };
  await poll();
  assert.deepEqual(updates, []);
  clock.now = start + hour;
  clock.feeds.metno_nordic_pp = meta(clock.now, 1);
  await poll();
  assert.deepEqual(updates, []);
  clock.now += 10 * minute;
  await poll();
  await poll();
  assert.deepEqual(updates, ['map', 'hover']);
});

test('Saved forecasts expire at twice the verified cadence from acquisition, including after reload', async () => {
  for (const hours of [1, 3, 6, 12]) {
    const first = fixture();
    first.clock.data = meta(start, hours);
    await first.modelRuns.check(model);
    const { weatherCache, clock } = fixture(first.saved);
    const at = clock.now, end = at + 2 * hours * hour;
    for (const key of [group, group + '/45.0000,7.0000', 'elevation-v1@icon_global/500,700,900']) {
      assert(weatherCache.displayable(key, at, end - 1));
      assert(!weatherCache.displayable(key, at, end));
      assert(!weatherCache.freshAt(key, at, end));
    }
  }
  const {weatherCache} = fixture();
  assert(weatherCache.displayable(group, start, start + 2 * hour - 1));
  assert(!weatherCache.displayable(group, start, start + 2 * hour));
  assert(!weatherCache.displayable(group, start + 1, start));
  assert(!weatherCache.displayable(group, NaN, start));
});

test('Best Match limits each saved point and elevation to the fastest local source', async () => {
  const { modelRuns, modelAtlas, weatherCache, clock } = fixture();
  clock.feeds = { metno_nordic_pp: meta(start, 1) };
  await modelRuns.check(modelAtlas.best, [finland, alps]);
  const read = load => weatherCache.read([finland, alps], {
    group: blend, mapLabel: 'Forecast map', signal: new AbortController().signal, load,
  });
  const first = await read(() => [10, 20]);
  clock.now += 2 * hour;
  assert(!weatherCache.displayable(blend, first.at, clock.now, finland));
  assert(weatherCache.displayable(blend, first.at, clock.now, alps));
  const key = 'elevation-v1/500,700,900/';
  assert(!weatherCache.displayable(key + '68.0560,24.0390/700', first.at));
  assert(weatherCache.displayable(key + '45.9000,6.8650/700', first.at));
  const seen = [];
  weatherCache.nearby(blend, () => true, k => seen.push(k), () => true, {memoryOnly: true, includeSaved: true});
  assert.deepEqual(seen, ['45.9000,6.8650']);
  const fail = () => { throw Error('HTTP 429'); };
  assert.deepEqual([...(await read(fail)).rows], [null, 20]);
  clock.now += 10 * hour;
  assert.deepEqual([...(await read(fail)).rows], [null, null]);
});

test('A late failure cannot put an expired preview back on the map', async () => {
  const { weatherCache, clock } = fixture();
  const frames = [];
  const read = load => weatherCache.read([alps], {
    group, signal: new AbortController().signal, mapLabel: 'Forecast map', load,
    preview: rows => frames.push(rows[0]),
  });
  await read(() => [1]);
  clock.now += 2 * hour - 1;
  const result = await read(() => { clock.now++; throw Error('timeout'); });
  assert.deepEqual(frames, [1]);
  assert.equal(result.stale, 0);
  assert.equal(result.rows[0], null);
});

test('Visible point, hover and elevation values expire without network activity during an outage', async () => {
  const { ctx, clock, weatherCache, calls } = fixture();
  const app = source('app'), at = clock.now, draws = [];
  const world = {
    ...ctx, weatherCache, offlineMode: false, forecastGroup: () => group, place: ['Test', '', ...alps],
    point: {}, pointAt: at, levels: [{}], levelsAt: at, pastMap: null,
    inspection: {forecast: {}, at, latlng: {wrap: () => ({lat: alps[0], lng: alps[1]})}},
    gridDetail: {expire: () => false},
    renderLevels: () => draws.push('levels'), pointChanged: () => draws.push('point'),
  };
  world.navigator.onLine = false;
  const poll = vm.runInNewContext(app.slice(app.indexOf('function expireForecasts()'),
    app.indexOf('setInterval(checkActiveRun')) + 'checkActiveRun', world);
  clock.now += 2 * hour - 1;
  await poll();
  assert.ok(world.point && world.inspection.forecast && world.levels.length);
  clock.now++;
  await poll();
  assert.equal(world.point, null);
  assert.equal(world.pointAt, 0);
  assert.equal(world.inspection.forecast, null);
  assert.equal(world.levels.length, 0);
  assert.deepEqual(draws, ['levels', 'point']);
  assert.equal(calls.length, 0);
});
