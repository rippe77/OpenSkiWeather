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
    Date: clock,
    AbortController,
    setTimeout: () => 0,
    clearTimeout() {},
    URLSearchParams,
    apiMonitor: { mapResult: (v) => stats.push(v) },
  });
  const api = vm.runInContext(
    read('weather-cache') +
      '\n' +
      read('weather') +
      '\n' +
      read('models') +
      '\n;({weatherCache,gridPlan,gridCell})',
    context,
  );
  return { ...api, clock, stats };
}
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
  assert.equal(fetches, 3);
  code = 200;
  await get('Search');
  assert.equal([...saved.values()].at(-1).weight, 0);
  clock.ms += 12000;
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
