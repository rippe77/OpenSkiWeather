const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  vm = require('node:vm');
const read = (file) => fs.readFileSync(__dirname + '/../dist/' + file, 'utf8');
const env = {
  URLSearchParams,
  AbortSignal,
  liveData: { products: {} },
  liveCache: { directory: (url, provider, request) => request() },
  layerHelp: { tips: {} },
  apiMonitor: { fetchJSON: async (url) => JSON.parse(read(url)) },
};
const { lm, obs, rep } = vm.runInNewContext(
  ['jma.js', 'local-maps.js', 'observations.js', 'bulletins.js'].map(read).join('\n') +
    '\n;({lm:localMaps,obs:observations,rep:regionalBulletins})',
  env,
);
test('Regional tools use the country at the actual map centre including cross-border ski areas', async () => {
  await rep.setup();
  for (const [lat, lon, cc] of [
    [-36.503, 148.304, 'AU'],
    [-41.169, -71.477, 'AR'],
    [-33.355, -70.249, 'CL'],
    [-44.633, 168.896, 'NZ'],
    [45.902, 6.884, 'FR'],
    [47.128, 10.26, 'AT'],
    [46.8, 9.84, 'CH'],
    [51.002, -118.196, 'CA'],
    [40.58, -111.651, 'US'],
    [68.056, 24.039, 'FI'],
    [69.577, 20.218, 'NO'],
    [63.398, 13.078, 'SE'],
    [42.875, 140.659, 'JP'],
  ]) {
    const ll = [lat, lon];
    assert.equal(rep.country(ll), cc);
    assert.ok(rep.link(ll)[1].startsWith('https://'));
    for (const id of ['jmaRadar', 'jmaRain', 'jmaSnow', 'jmaDepth'])
      assert.equal(lm.allowed(id, ll), cc === 'JP');
    assert.equal(lm.allowed('noWetness', ll), cc === 'NO');
    assert.equal(lm.allowed('fiRadar', ll), cc === 'FI');
    assert.equal(lm.allowed('usType', ll), cc === 'US');
    assert.ok(lm.allowed('imerg', ll) && lm.allowed('snowCover', ll));
  }
  assert.ok(obs.networks('NZ', [-44, 169]).includes('AU__ASOS'));
  assert.ok(obs.networks('CL', [-33, -70]).includes('AR__ASOS'));
});
test('UTC dates, native grid steps and raw radar keys survive day and year boundaries', async () => {
  const t = Date.parse('2026-01-01T00:00:00Z') / 1000;
  const url = (id, ts = t) => lm.filename(lm.products[id], ts);
  assert.match(url('opera'), /2026\/01\/01\/OPERA\/COMP\/OPERA@20260101T0000@0@DBZH.tiff$/);
  assert.match(url('operaTotal'), /@0@ACRR.tiff$/);
  assert.match(
    url('fiRadar', t - 300),
    /2025\/12\/31\/finrad\/202512312355_finland_cappi_600_dbzh_finrad_qc.tif$/,
  );
  assert.match(url('fiRain24'), /finradfast\/202601010000_composite_cappi_600_acrr24h_finradfast_qc.tif$/);
  assert.match(url('usRate'), /PrecipRate_00.00_20260101-000000.grib2.gz$/);
  for (const [id, step] of [
    ['usRate', 120],
    ['opera', 300],
    ['operaTotal', 3600],
    ['fiRain1', 3600],
    ['noWetness', 86400],
  ]) {
    const frames = await lm.frames(lm.products[id]);
    assert.equal(frames[1].t - frames[0].t, step);
    assert.ok(frames.every((f) => f.t === f.run && f.t <= Date.now() / 1000));
  }
});
test('Geographic time tiles use original order, date and source run', () => {
  const t = Date.parse('2026-02-26T09:00:00Z') / 1000;
  const p = { z: 6, x: -1, y: 31, size: 512 };
  const u = (id) => new URL(lm.address(lm.products[id], { t, run: t - 360 }, p, 0, 1));
  assert.match(u('imerg').pathname, /09:00:00Z\/GoogleMapsCompatible_Level6\/6\/32\/63.png$/);
  assert.match(u('snowCover').pathname, /2026-02-26\/GoogleMapsCompatible_Level8\/6\/32\/63.png$/);
  assert.equal(u('noWetness').searchParams.get('TIME'), '2026-02-26');
  assert.equal(u('caNext').searchParams.get('DIM_REFERENCE_TIME'), '2026-02-26T08:54:00Z');
  assert.equal(u('usDepth').searchParams.get('layers'), 'show:3');
  assert.equal(u('usSwe').searchParams.get('layers'), 'show:7');
  for (const [id, s] of Object.entries(lm.products)) {
    assert.ok(['precip', 'depth'].includes(s.metric));
    assert.ok(env.layerHelp.tips[id]?.length > 30);
  }
});
test('Observations preserve zero, reject missing and invalid readings and merge only concurrent metrics', () => {
  const t = Math.floor(Date.now() / 1000);
  const a = obs.clean([
    { t, temp: 0, depth: 0 },
    { t, wind: '3', temp: null, gust: -1 },
    { t: t - 3600, wind: 'M', depth: '' },
    { t: t + 7200, temp: 10 },
  ]);
  assert.equal(a.length, 1);
  assert.deepEqual({ ...a[0] }, { t, temp: 0, depth: 0, wind: 3 });
});
test('Model error is based on common hours, one station reading per hour and real zeros', () => {
  const field = 'temperature_2m_previous_day1_';
  const h = {
    time: [3600, 7200, 10800, 14400, 18000],
    [field + 'a']: [0, 1, 2, null, 5],
    [field + 'b']: [1, 2, 3, 2000, null],
  };
  const rows = h.time.map((t, i) => ({ t, temp: i })).concat({ t: 3610, temp: 30 });
  const result = obs.scores(rows, h, ['b', 'a', 'c'], 'temp');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    { id: 'a', n: 3, mae: 0 },
    { id: 'b', n: 3, mae: 1 },
  ]);
  assert.equal(obs.scores(rows.slice(0, 2), h, ['b', 'a'], 'temp').length, 0);
});
test('Bulletins expire exactly at the local deadline and respect geometry holes', () => {
  assert.equal(rep.time('2026-12-15 18:00', 'Europe/Stockholm'), Date.parse('2026-12-15T17:00Z'));
  assert.equal(rep.time('2026-04-15T16:00:00', 'Europe/Oslo'), Date.parse('2026-04-15T14:00Z'));
  assert.ok(rep.activeAt(10, 12, 10));
  assert.ok(!rep.activeAt(10, 12, 12) && !rep.activeAt(10, 12, 8) && !rep.activeAt(10, NaN, 11));
  const g = {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
      [
        [1, 1],
        [2, 1],
        [2, 2],
        [1, 2],
      ],
    ],
  };
  assert.ok(rep.contains([0.5, 0.5], g));
  assert.ok(!rep.contains([1.5, 1.5], g));
  assert.ok(!rep.contains([5, 5], g));
});
test('Station inventories are packaged without a runtime backend', () => {
  for (const file of ['snotel.json', 'swiss-stations.json', 'sweden-snow.json']) {
    const stations = JSON.parse(read(file));
    assert.ok(stations.length > 100);
    assert.ok(
      stations.every(([id, name, lat, lon]) => id && name && Number.isFinite(lat) && Number.isFinite(lon)),
    );
  }
});
