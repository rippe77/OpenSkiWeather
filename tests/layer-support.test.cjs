const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const read = (file) => fs.readFileSync(__dirname + '/../dist/' + file + '.js', 'utf8');
const env = { weatherCache: { lifetime: 3600000 }, URLSearchParams };
const { support, fetchHourly } = vm.runInNewContext(
  [read('weather'), read('layer-support'), '({support: layerSupport, fetchHourly})'].join('\n'), env);
const t = 1765000800;
const row = () => {
  const time = Array.from({length: 73}, (_, i) => t + (i - 24) * 3600);
  const zeros = () => time.map(() => 0);
  return { hourly: {
    time, temperature_2m: zeros(), snowfall: zeros(), freezing_level_height: time.map(() => null),
    snow_depth: zeros(), rain: zeros(), showers: zeros(), dew_point_2m: zeros(),
  } };
};
test('Unknown data, unavailable fields, local gaps and real zeroes remain distinct', () => {
  assert.equal(Object.keys(support.evaluate([], t, 'JMA MSM').blocked).length, 0);
  const a = row(), b = row();
  b.hourly.freezing_level_height[24] = 0;
  const single = support.evaluate([a], t, 'JMA MSM').blocked;
  assert.match(single.freeze, /JMA MSM/);
  for (const id of ['snow', 'depth', 'rainSnow', 'cloudBase', 'temp', 'fresh']) assert.equal(single[id], undefined);
  assert.equal(support.evaluate([a, b], t, 'Auto').blocked.freeze, undefined);
  assert.match(support.evaluate([a, b], t + 3600, 'Auto').blocked.freeze, /hour/);
});
test('A wind-only response leaves unrequested layers selectable and evaluates real gaps', () => {
  const hourly = {time:[t], wind_speed_10m:[0], wind_direction_10m:[0], wind_gusts_10m:[null]};
  const {blocked} = support.evaluate([{hourly}], t, 'Wind');
  assert.deepEqual(Object.keys(blocked), ['gust']);
});
test('Derived layers and accumulation lengths require complete inputs', () => {
  const a = row();
  a.hourly.snow_depth[23] = null;
  a.hourly.dew_point_2m[24] = null;
  a.hourly.snowfall[10] = null;
  const {blocked, spans} = support.evaluate([a], t, 'Auto');
  assert.ok(blocked.cloudBase && blocked.rainSnow);
  assert.deepEqual([...spans.fresh], [6, 12]);
  assert.deepEqual([...spans.future], [24, 48]);
  assert.ok(support.evaluate([a], t + 3600 * 25, 'Auto').blocked.future);
});
test('Unavailable layers preserve independent imagery and terrain, falling back only when necessary', () => {
  const {keep, main} = support.reconcile(['freeze','slope','jmaDepth'], 'freeze', {freeze:'no'});
  assert.deepEqual([...keep], ['slope', 'jmaDepth']);
  assert.equal(main, 'jmaDepth');
  assert.equal(support.reconcile(['freeze'], 'freeze', {freeze:'no'}).main, 'wind');
  assert.equal(support.reconcile(['freeze'], 'freeze', {freeze:'no', wind:'no'}).main, 'temp');
  assert.equal(support.reconcile([], 'wind', {wind:'no'}).keep.length, 0);
});
test('A missing optional column does not discard a model run, malformed arrays still fail', async () => {
  const makeRequest = (fields) => {
    env.apiMonitor = {fetchJSON: (url, signal, meta, accept) => accept({hourly:{time:[t], ...fields}})};
    return fetchHourly([[43,141]], null, 'temperature_2m,freezing_level_height', 0, 1, null, 'auto',
      'Point forecast', { id:'jma_msm', name:'JMA MSM', covers:() => true });
  };
  const [a] = await makeRequest({temperature_2m:[0]});
  assert.equal(a.hourly.freezing_level_height[0], null);
  assert.ok(support.evaluate([a], t, 'JMA MSM').blocked.freeze);
  await assert.rejects(makeRequest({temperature_2m:[0],freezing_level_height:[]}), /Incomplete/);
  await assert.rejects(makeRequest({freezing_level_height:[100]}), /Incomplete/);
});
