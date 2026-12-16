const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../dist/live-data.js', 'utf8');
const data = vm.runInNewContext(source + '\nliveData', {URLSearchParams});
const satellite = (lat, lon, z = 7) => data.source('satellite', lat, lon, z);
const radar = data.source('radar');
const now = Date.parse('2026-03-01T10:00:00Z') / 1000;
const end = new Date(now * 1000).toISOString();
test('Select imagery independently of weather model across regions, date line and zooms', () => {
  for (const [lat, lon, id] of [
    [46, 7, 'mtg_fd'], [69, 24, 'msg_fes'], [28, 85, 'msg_iodc'],
    [51, -118, 'GOES-West_ABI'], [21, -158, 'GOES-West_ABI'], [-41,-71, 'GOES-East_ABI'],
    [43, 141, 'Himawari_AHI'], [-44, -191, 'Himawari_AHI'], [79, 10, 'mumi'],
  ]) assert.equal(satellite(lat, lon).id, id);
  assert.equal(satellite(43, 141, 4).id, 'mumi');
  assert.equal(data.source('wind', 46, 7, 5), null);
});
test('Radar is chronological, fixed-host, deduplicated and limited to recent observations', () => {
  const obs = (age) => ({time:now-age, path:'/v2/radar/abc_32'});
  const feed = {host:'https://invalid.invalid', radar:{past:[
    obs(0), null, obs(600), obs(7200), obs(7201), obs(-600), obs(0), {...obs(1200),path:'//invalid.invalid'}
  ]}};
  const frames = data.radarFrames(feed, now);
  assert.deepEqual(Array.from(frames, f => f.t), [now-7200, now-600, now]);
  const p = {x:-1,y:5,z:7,size:512};
  assert.equal(data.address(radar, frames[0], p, 0, 0), 'https://tilecache.rainviewer.com/v2/radar/abc_32/512/7/127/5/2/0_0.png');
  assert.match(data.address(radar, frames[1], p, 0, 0, true), /coverage\/0\/512\/7\/127\/5/);
});
test('Satellite timelines end at the published acquisition time and use provider-specific tile schemes', () => {
  for (const s of [satellite(46,7), satellite(69,24), satellite(51,-118), satellite(46,7,3)]) {
    const frames = data.satelliteFrames(s, end, now);
    assert.equal(frames.at(-1).t, now);
    assert.equal(frames[1].t - frames[0].t, s.step);
    assert.equal(now - frames[0].t, s.step === 10800 ? 86400 : 7200);
    assert.equal(data.satelliteFrames(s, end, now-120).length, 0);
    assert.equal(data.satelliteFrames(s, 'invalid', now).length, 0);
    const url = new URL(data.address(s, frames.at(-1), {x:4,y:7,z:5,size:s.size}, 0, 0));
    if (s.base) assert.match(url.pathname, /10:00:00Z\/GoogleMapsCompatible_Level6\/5\/7\/4.png$/);
    else {
      assert.equal(url.searchParams.get('TIME'), '2026-03-01T10:00:00Z');
      assert.equal(url.searchParams.get('SRS'), 'EPSG:3857');
      const [w,south,e,n] = url.searchParams.get('BBOX').split(',').map(Number);
      assert.ok(e > w && n > south);
    }
  }
});
test('Bound tile plans and throttle rapid playback, including server-side backoff', () => {
  for (const s of [radar, satellite(43,141), satellite(46,7)]) {
    for (const b of [[0,0,1,1],[0.2,0.2,0.28,0.3],[0.99,0.05,1.02,0.051]]) {
      const p = data.plan(s, b, 13);
      assert.ok(p.z <= s.maxZoom && Math.min(2**p.z,p.w) * p.h <= (s.base ? 16 : 6));
    }
  }
  for (let i=0; i<70; i++) assert.equal(data.reserve(i, true), true);
  assert.equal(data.reserve(70, true), false);
  assert.equal(data.waitForSlot(70, true), 59930);
  assert.equal(data.waitForSlot(70), 0);
  for (let i=70; i<90; i++) assert.equal(data.reserve(i), true);
  assert.equal(data.reserve(59999), false);
  assert.equal(data.waitForSlot(59999, true), 21);
  assert.equal(data.reserve(60000), true);
  data.backoff(62000);
  assert.equal(data.waitForSlot(62001, true), 59999);
  assert.equal(data.reserve(121999), false);
  assert.equal(data.reserve(122000), true);
});
test('The offline shell matches every versioned script and stylesheet in the online map', () => {
  const read = (file) => fs.readFileSync(__dirname + '/../dist/' + file, 'utf8');
  const html = read('index.html');
  const worker = read('sw.js');
  const assets = vm.runInNewContext(worker.slice(0, worker.indexOf('const absolute')) + 'assets');
  const scripts = [...html.matchAll(/(?:script src|link rel="stylesheet" href)="([^"]+)"/g)].map(m=>m[1]);
  assert.ok(scripts.length > 20);
  for (const asset of scripts) {
    assert.ok(assets.includes(asset), asset);
    assert.ok(read(asset.split('?')[0]).length > 0);
  }
  assert.ok(scripts.findIndex(s=>s.startsWith('live-data.js')) < scripts.findIndex(s=>s.startsWith('imagery.js')));
  assert.ok(scripts.at(-1).startsWith('app.js'));
});
test('Stale HTML refreshes once and preserves deep links, offline packs never redirect', () => {
  const app = fs.readFileSync(__dirname+'/../dist/app.js','utf8');
  const guard = app.slice(0,app.indexOf('function results'));
  const replaced = [];
  const env = {
    URL, navigator:{onLine:true}, location:{href:'https://example.test/?live=radar&area=finland',
      replace:(url)=>replaced.push(url)}, document:{getElementById:()=>null},
  };
  assert.throws(()=>vm.runInNewContext(guard, env), /Incomplete map files/);
  assert.match(replaced[0], /live=radar&area=finland&reloadShell=/);
  env.location.href = replaced[0];
  assert.throws(()=>vm.runInNewContext(guard, env), /Incomplete map files/);
  env.location.href = 'https://example.test/?offline=latest';
  assert.throws(()=>vm.runInNewContext(guard, env), /Incomplete map files/);
  assert.equal(replaced.length,1);
});
