// Run with node --test tests/weather-cache.test.cjs. No API credentials or network needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = (name) => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const next = () => new Promise((resolve) => setImmediate(resolve));

function cacheEnvironment() {
  const stats = [],
    clock = { now: () => clock.ms, ms: 100000000 };
  const context = vm.createContext({
    navigator: {onLine:true},
    Date: clock,
    AbortController,
    setTimeout: () => 0,
    clearTimeout() {},
    URLSearchParams,
    apiMonitor: { mapResult: (v) => stats.push(v) },
  });
  const api = vm.runInContext(
    read('model-runs') + '\n' + read('weather-cache') +
      '\n' +
      read('weather') +
      '\n' +
      read('models') +
      '\n;({weatherCache,gridPlan,gridCell})',
    context,
  );
  return { ...api, clock, stats, disconnect() { context.navigator.onLine = false; } };
}

test('Offline browsing uses matching samples only and honours the forecast display deadline', async () => {
  const {weatherCache, clock, disconnect} = cacheEnvironment();
  let calls = 0;
  const request = (points, fields, group = 'forecast-v1@unknown') => weatherCache.read(points, {
    group, fields, signal:new AbortController().signal,
    load:async () => { calls++; return [{hourly:{time:[0],wind:[0]}}]; },
  });
  const ll = [[1,2]];
  await request(ll,['wind']);
  disconnect();
  clock.ms += 65*60000;
  const saved = await request(ll,['wind']);
  assert.equal(saved.rows[0].hourly.wind[0],0);
  await assert.rejects(request(ll,['temperature']),/Offline/);
  await assert.rejects(request(ll,['wind'],'forecast-v1@other'),/Offline/);
  await assert.rejects(request([[1,3]],['wind']),/Offline/);
  clock.ms += 55*60000;
  await assert.rejects(request(ll,['wind']),/Offline/);
  assert.equal(calls,1);
});
test('An overlapping map fetches only missing points and a return trip fetches none', async () => {
  const { weatherCache, gridPlan, clock, stats } = cacheEnvironment();
  let requests = 0;
  const load = async (points) => {
    requests++;
    return points.map((p) => p.join('/'));
  };
  const run = (points, group = 'forecast') =>
    weatherCache.read(points, { group, load, mapLabel: 'map', signal: new AbortController().signal });
  const a = gridPlan([0.5, 0.4, 0.5025, 0.4016]);
  const b = gridPlan(a.bounds.map((v, i) => (i % 2 ? v : v + a.step)));
  const original = await run(a.points);
  assert.equal(stats.at(-1).downloaded, a.points.length);
  clock.ms += 60000;
  const moved = await run(b.points);
  assert.equal(moved.at, original.at);
  assert.equal(stats.at(-1).downloaded, b.points.length / b.n);
  const count = requests;
  assert.deepEqual((await run(a.points)).rows, original.rows);
  assert.equal(requests, count);
  await run(a.points, 'history');
  assert.equal(stats.at(-1).downloaded, a.points.length);
  clock.ms += weatherCache.lifetime - 60000;
  await run(a.points);
  assert.equal(stats.at(-1).downloaded, a.points.length);
  assert.equal(weatherCache.persistent(), false);
});
test('A cancelled camera can finish started requests without duplicate requests or stale UI', async () => {
  const { weatherCache, stats } = cacheEnvironment();
  let sent = 0,
    finish;
  const gate = new Promise((resolve) => (finish = resolve));
  const run = (signal) =>
    weatherCache.read(
      [
        [1, 2],
        [3, 4],
      ],
      {
        signal,
        mapLabel: 'map',
        group: 'forecast',
        load: async () => {
          sent++;
          await gate;
          return [10, 20];
        },
      },
    );
  const old = new AbortController();
  const obsolete = run(old.signal);
  await next();
  old.abort();
  const current = run(new AbortController().signal);
  await next();
  finish();
  await assert.rejects(obsolete, { name: 'AbortError' });
  assert.equal((await current).rows.join(','), '10,20');
  assert.equal(sent, 1);
  assert.equal(stats.length, 1);
  assert.equal(stats[0].shared, 2);
});
test('Failed batches are not cached as valid data and missing neighbours are never zero', async () => {
  const { weatherCache, gridCell, stats } = cacheEnvironment();
  const points = [
    [1, 2],
    [3, 4],
  ];
  const options = { signal: new AbortController().signal, batchSize: 1, mapLabel: 'map', group: 'forecast' };
  const partial = await weatherCache.read(points, {
    ...options,
    load: async ([p]) => {
      if (p[0] === 3) throw Error('offline');
      return [1];
    },
  });
  assert.equal(partial.rows[1], null);
  assert.equal(gridCell(0.5, 0.4, 2, [1, 1, 1, null]), null);
  const recovered = await weatherCache.read(points, { ...options, load: async () => [2] });
  assert.equal(recovered.rows.join(','), '1,2');
  assert.equal(stats.at(-1).memory, 1);
});
test('Grid retry sets aside only the selected estimate and preserves minute capacity and the ledger', async () => {
  const now = 100000000;
  const saved = [{key: 'day', at: now - 7200000, provider: 'Weather', weight: 12823}];
  const restore = async () => {
    const api = vm.runInNewContext(read('api-monitor') + '\napiMonitor', {
      Date: {now: () => now}, weatherCache: {requests: async () => saved},
    });
    await next();
    return api;
  };
  let api = await restore();
  const local = api.detailQuota(false, 2);
  assert.equal(local.budget, 0);
  assert.deepEqual([...local.blocked], ['24 h']);
  assert.ok(api.detailQuota(false, 2, local.blocked).budget > 0);
  assert.equal(api.detailQuota(false, 2).budget, 0);
  saved.push({key: 'hour', at: now - 120000, provider: 'Weather', weight: 4400});
  api = await restore();
  assert.deepEqual([...api.detailQuota(true, 1, local.blocked).blocked], ['1 h']);
  assert.equal(api.detailQuota(true, 1, local.blocked).budget, 0);
  assert.ok(api.detailQuota(true, 1, ['1 h', '24 h']).budget > 0);
  saved.push({key: 'minute', at: now, provider: 'Weather', weight: 420});
  api = await restore();
  const minute = api.detailQuota(false, 2, ['1 min', '1 h', '24 h']);
  assert.equal(minute.budget, 0);
  assert.deepEqual([...minute.blocked], ['1 min']);
});

test('Quota, HTTP errors, Retry-After, timeouts, network errors and search separation', async () => {
  const saved = new Map(),
    clock = { now: () => clock.ms, parse: Date.parse, ms: 100000000 };
  let code = 200,
    fetches = 0;
  const context = vm.createContext({
    Date: clock,
    $: () => null,
    weatherCache: { record: (r) => saved.set(r.key, r), requests: async () => [...saved.values()] },
    fetch: async (url, { signal }) => {
      fetches++;
      if (code === 'network') throw Error('offline');
      if (code === 'timeout')
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      return new Response('{}', { status: code, headers: { 'Retry-After': '12' } });
    },
  });
  const init = () => vm.runInContext('(()=>{' + read('api-monitor') + ';return apiMonitor;})()', context);
  let api = init();
  const get = (provider = 'Weather', signal = new AbortController().signal) =>
    api.fetchJSON(
      'https://example.test/secret?lat=123',
      signal,
      { label: 'Forecast map', points: 42, fields: 20, days: 15, provider },
      (r) => r,
    );
  await get();
  assert.equal([...saved.values()][0].weight, 90);
  code = 503;
  await assert.rejects(get(), /503/);
  code = 429;
  await assert.rejects(get(), /429/);
  api = init();
  await assert.rejects(get(), /12 s/);
  assert.equal(api.detailQuota(false, 2, ['1 min', '1 h', '24 h']).budget, 0);
  assert.equal(fetches, 3);
  code = 200;
  await get('Search');
  assert.equal([...saved.values()].at(-1).weight, 0);
  clock.ms += 12000;
  assert.ok(api.detailQuota(false, 2).budget > 0);
  await get();
  code = 'network';
  await assert.rejects(get());
  assert.equal([...saved.values()].at(-1).outcome, 'Network error');
  const controller = new AbortController();
  code = 'timeout';
  const timed = get('Weather', controller.signal);
  await next();
  controller.abort(new DOMException('Timed out', 'TimeoutError'));
  await assert.rejects(timed);
  assert.equal([...saved.values()].at(-1).outcome, 'Timeout');
  assert.equal(saved.size, 7);
  assert(!JSON.stringify([...saved.values()]).includes('secret'));
});

test('A layer change fetches only missing columns per coordinate and preserves the original deadline', async () => {
  const {weatherCache, clock} = cacheEnvironment(), calls = [];
  const points = [[1,2],[3,4]], start = clock.ms;
  const get = (points, fields) => weatherCache.read(points, {
    group: 'forecast', signal: new AbortController().signal, fields,
    load: async (batch, signal, jobs, requested) => {
      calls.push([batch.length, requested.join(',')]);
      return batch.map(() => ({model:'a', hourly: {time: [120,3720],
        ...Object.fromEntries(requested.map(f => [f,[0,null]]))}}));
    },
  });
  await get(points.slice(0,1), ['wind']);
  clock.ms += 9000;
  const result = await get(points, ['wind','temp']);
  assert.deepEqual(calls, [[1,'wind'],[1,'temp'],[1,'wind,temp']]);
  assert.equal(result.at, start);
  assert.equal(result.rows[0].hourly.wind[0], 0);
  await get(points, ['wind']);
  assert.equal(calls.length, 3);
  clock.ms = start + weatherCache.lifetime;
  await get(points, ['wind']);
  assert.deepEqual(calls.at(-1), [1,'wind']);
  assert.equal(calls.length, 4);
});

test('Overlapping requests wait for shared columns and never combine different forecast windows', async () => {
  const {weatherCache} = cacheEnvironment(), calls = [], gate = Promise.withResolvers();
  let time = 0;
  const get = fields => weatherCache.read([[1,2]], {
    group: 'forecast', signal: new AbortController().signal, fields,
    load: async (batch, signal, jobs, requested) => {
      calls.push(requested.join(','));
      if (calls.length === 1) await gate.promise;
      return [{hourly: {time:[time], ...Object.fromEntries(requested.map(f=>[f,[time]]))}}];
    },
  });
  const first = get(['wind']);
  await next();
  const second = get(['wind','temp']);
  gate.resolve();
  await first;
  const result = await second;
  assert.deepEqual(calls, ['wind','temp']);
  assert.equal(result.rows[0].hourly.temp[0], 0);
  time = 3600;
  const changed = await get(['wind','snow']);
  assert.equal(changed.rows[0].hourly.wind[0], time);
  assert.equal(changed.rows[0].hourly.temp, undefined);
});

test('A failed supplement leaves the earlier field usable and a later supplement can recover', async () => {
  const {weatherCache} = cacheEnvironment();
  const queries = [];
  const get = fields => weatherCache.read([[1,2]], {
    group: 'forecast', signal: new AbortController().signal, fields, mapLabel: 'Forecast map',
    load: async (batch, signal, jobs, requested) => {
      queries.push(requested.join(','));
      if (queries.length === 2) throw Error('HTTP 429');
      return [{hourly: {time:[0], [requested[0]]:[0]}}];
    },
  });
  await get(['wind']);
  const failed = await get(['wind','temp']);
  assert.match(failed.error.message, /429/);
  assert.equal(failed.rows[0], null);
  assert.equal((await get(['wind'])).rows[0].hourly.wind[0], 0);
  assert.equal((await get(['wind','temp'])).rows[0].hourly.temp[0], 0);
  assert.deepEqual(queries, ['wind','temp','temp']);
});

test('A cached map preview preserves holes and never replaces the complete result', async () => {
  const { weatherCache } = cacheEnvironment();
  const points = Array.from({length: 8}, (_, i) => [i, 1]);
  const options = {
    group: 'preview', mapLabel: 'Forecast map', signal: new AbortController().signal,
    load: async batch => batch.map(p => p[0]),
  };
  await weatherCache.read(points.slice(0,4), options);
  const frames = [];
  const result = await weatherCache.read(points, {...options, preview: nodes => frames.push([...nodes])});
  assert.deepEqual(frames, [[0,1,2,3,null,null,null,null]]);
  assert.deepEqual([...result.rows], [0,1,2,3,4,5,6,7]);
});

test('Detail pacing slows background batches near the reserve and recovers when the minute clears',async()=>{
  let now=100000000;
  const saved=[{key:'busy',at:now,provider:'Weather',weight:370}];
  const api=vm.runInNewContext(read('api-monitor')+'\napiMonitor',{
    Date:{now:()=>now},weatherCache:{requests:async()=>saved},
  });
  await next();
  const busy=api.detailQuota(false,2,[],10);
  assert.equal(busy.budget,50);
  assert(busy.spacing>0);
  assert(api.detailQuota(false,2).budget<busy.budget);
  now+=61000;
  assert.equal(api.detailQuota(false,2).spacing,0);
});
