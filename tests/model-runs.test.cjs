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
      async fetchJSON(url, signal, options, parse) {
        calls.push({url, options});
        if (clock.pause) throw Error('HTTP 429');
        return parse({ json: async () => clock.data });
      },
    },
  };
  const api = vm.runInNewContext(['model-runs','weather-cache','weather','models'].map(source).join('\n') +
    '\n;({modelRuns,weatherCache,modelAtlas})', ctx);
  return { ...api, ctx, clock, calls, saved };
}

test('Each named model has a fixed metadata domain. Best Match, unknown, hidden and offline skip checks', async () => {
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

test('A new run drops retained samples, including recent supplements, without invalidating another model', async () => {
  const { clock, modelRuns, weatherCache } = fixture();
  const other = 'forecast-v1@ecmwf_ifs';
  await modelRuns.check(model);
  const read = (key, field) => weatherCache.read([[45, 7]], {
    group: key, signal: new AbortController().signal, fields: [field],
    load: async () => [{ hourly: { time: [0], [field]: [1] } }],
  });
  const hits = key => {
    const seen = [];
    weatherCache.nearby(key, () => true, k => seen.push(k), () => true, true);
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
    ...ctx, modelRuns, modelAtlas, currentModel: model, offlineMode: false, movingMap: false,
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
