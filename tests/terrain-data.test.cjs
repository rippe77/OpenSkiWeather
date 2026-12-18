const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = name => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const layers = ['terrain', 'weather', 'terrain-data'].map(script).join('\n');
const point = (lat, lng) => ({lat, lng, wrap() { return this; }});
const solid = value => ({heights: new Float32Array(65536).fill(value)});
const signal = () => new AbortController().signal;

function fixture(load, onLine = true) {
  const calls = [];
  const context = {
    navigator:{onLine},
    L: {GridLayer:{extend: () => {}}}, AbortController, URLSearchParams,
    weatherCache: { lifetime: 3600000 },
    terrainCache: {peek() {}, async get(request) {
      calls.push(request);
      return load(...request.key.split('/'));
    }},
  };
  const data = vm.runInNewContext(layers + '\nterrainData', context);
  return {calls, data};
}

test('A point crosses four tile boundaries, interpolates their centres and computes downhill direction', async () => {
  const {calls, data} = fixture((name, z, x, y) => solid((x-8192)*10 + (y-8192)*20));
  const tile = data.point(point(0,0));
  const reading = tile.sample(await tile.load(signal()));
  assert.equal(calls.length, 4);
  assert.equal(reading.elevation, -15);
  assert.equal(reading.source, 'Mapzen');
  assert.equal(Math.round(reading.aspect), 333);
  assert.equal(Math.round(reading.metres * 10), 96);
  const wrapped = data.point(point(0,180));
  await wrapped.load(signal());
  assert.deepEqual(new Set(calls.slice(4).map(row => row.key.split('/')[2])), new Set(['16383','0']));
});

test('Zoom gates regional downloads and caps the fallback at the source zoom', async () => {
  const {calls, data} = fixture(() => solid(615));
  for (const z of [11,12,14,15,16,17]) {
    const factor = 2 ** (17-z);
    await data.get({z,x: Math.floor(116748/factor),y: Math.floor(48224/factor)});
  }
  assert.deepEqual(calls.map(r => r.key.split('/').slice(0,2).join('/')), [
    'global/11','dem/12','dem/14','dem1a/15','dem1a/16','dem1a/17',
  ]);
  assert.match(calls.at(-1).url, /\/dem1a_png\/17\/116748\/48224.png$/);
  await data.get({z:17,x:60000,y:60000});
  assert.equal(calls.at(-1).key, 'global/14/7500/7500');
  await assert.rejects(data.get({z:17, x:999999,y:41}), /Invalid terrain address/);
});

test('Sparse Japanese coverage falls through without converting NoData into sea level', async () => {
  const {calls, data} = fixture(name => {
    if (name === 'dem1a') throw Error('Missing');
    if (name === 'dem5a') return null;
    return solid(name === 'dem5b' ? NaN : 750);
  });
  const tile = data.point(point(42.875,140.659));
  const reading = tile.sample(await tile.load(signal()));
  assert.deepEqual(calls.map(r => r.key.split('/')[0]), ['dem1a','dem5a','dem5b','dem5c']);
  assert.equal(reading.source,'GSI DEM5C');
  assert.equal(reading.elevation,750);
  const partial = solid(0);
  partial.heights[42] = NaN;
  const secondary = fixture(name => name === 'dem1a' ? partial : solid(-12));
  const {heights} = await secondary.data.get({z:17, x:116748,y:48224});
  assert.equal(heights[0],0);
  assert.equal(heights[42],-12);
  assert(Number.isNaN(partial.heights[42]));
});

test('Alpine and Norwegian tiles request bounded grids in metric Web Mercator', async () => {
  const {data,calls} = fixture(() => solid(1000));
  for (const location of [point(45.902,6.884),point(69.581,20.218),point(67.8,24.8)]) {
    const tile = data.point(location);
    await tile.load(signal());
  }
  const [fr,no,fi] = calls.map(entry => new URL(entry.url));
  assert.equal(fr.hostname,'data.geopf.fr');
  assert.equal(fr.searchParams.get('CRS'),'EPSG:3857');
  assert.equal(fr.searchParams.get('BBOX'),'766204.77153,5764574.92515,766816.26776,5765186.42138');
  assert.equal(no.hostname,'hoydedata.no');
  assert.equal(no.searchParams.get('size'),'256,256');
  assert.equal(no.searchParams.get('bboxSR'),'3857');
  assert.equal(fi.hostname,'s3.amazonaws.com');
});

const fixtureSource = key => ({
  key, url:'https://example.org/' + key, optional:false,
  decode: async blob => ({blob, value:await blob.text()}),
});
function cache(fetch) {
  let now = 1000000;
  const context = {fetch, AbortController, URL, setTimeout, clearTimeout, Date:class extends Date {
    static now() {return now;}
  }};
  const api = vm.runInNewContext(script('terrain-cache')+'\nterrainCache',context);
  return {api, advance: ms => now += ms};
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('Shared requests survive cancellation and denied IndexedDB storage', async () => {
  const job = Promise.withResolvers();
  let requests=0, active;
  const {api} = cache((_, opts) => {requests++; active = opts.signal; return job.promise;});
  const first = new AbortController(), src = fixtureSource('first');
  const a = api.get(src,first.signal), b = api.get(src,signal());
  first.abort();
  await assert.rejects(a, {name:'AbortError'});
  await tick();
  assert.equal(active.aborted,false);
  job.resolve(new Response('one'));
  assert.equal(await b,'one');
  assert.equal(await api.get(src,signal()),'one');
  assert.equal(requests,1);
  assert.equal((await api.usage()).persistent,false);
  assert.equal(api.resize, undefined);
});

test('Expired pixels remain usable through a single conditional revalidation', async () => {
  const job = Promise.withResolvers(), requests = [];
  const {api,advance} = cache((url, opts) => {
    requests.push(opts);
    if (requests.length===1) return new Response('one',{headers:{ETag:'"original"','Cache-Control':'max-age=300'}});
    return job.promise;
  });
  const src = fixtureSource('stale');
  assert.equal(await api.get(src,signal()), 'one');
  advance(301000);
  assert.equal(await api.get(src,signal()),'one');
  assert.equal(await api.get(src,signal()),'one');
  assert.equal(requests.length,2);
  assert.equal(requests[1].headers['If-None-Match'],'"original"');
  job.resolve(new Response('two'));
  await tick();
  assert.equal(await api.get(src,signal()),'two');
});

test('A provider pause applies across tiles and no-store responses stay out of memory', async () => {
  let calls=0;
  const {api,advance} = cache(() => ++calls===1
    ? new Response('',{status:429,headers:{'Retry-After':'120'}})
    : new Response('ok',{headers:{'Cache-Control':'private, no-store'}}));
  await assert.rejects(api.get(fixtureSource('a'),signal()), /unavailable/);
  advance(61000);
  await assert.rejects(api.get(fixtureSource('b'),signal()), /paused/);
  assert.equal(calls,1);
  advance(60000);
  assert.equal(await api.get(fixtureSource('b'),signal()),'ok');
  assert.equal(api.peek('b'),undefined);
  assert.equal(calls,2);
});

test('An unloaded Leaflet tile stays silent while MapLibre cancellation settles its promise', async () => {
  const mock = {
    L: {GridLayer:{extend: value => value}}, AbortController, offlinePack:null,
    document:{createElement:()=>({})},
    terrainData:{get: (_, signal) => new Promise((resolve,reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    })},
  };
  const layer = vm.runInNewContext(script('terrain')+'\nTerrainSurface', mock);
  const completed = [];
  const done = err => completed.push(err?.name);
  const tile = layer.createTile({},done);
  tile.controller.abort();
  await tick();
  assert.deepEqual(completed,[]);
  const controller = new AbortController();
  layer.createTile({},done,controller.signal);
  controller.abort();
  await tick();
  assert.deepEqual(completed,['AbortError']);
});

test('Japan preserves negative heights, the explicit missing code and alpha masks', async () => {
  const rgba = new Uint8ClampedArray([255,255,156,255, 0,0,0,255, 128,0,0,255, 0,0,0,0]);
  const context = {
    L: {GridLayer:{extend: () => {}}}, AbortController, URLSearchParams, weatherCache:{lifetime:1},
    createImageBitmap: async () => ({width:256,height:256,close(){}}),
    document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData:()=>({data:rgba})})})},
    terrainCache:{async get(request) {
      const result = await request.restore({});
      assert.deepEqual([...result.heights],[-1,0,NaN,NaN]);
      return solid(0);
    }},
  };
  const data = vm.runInNewContext(layers+'\nterrainData',context);
  await data.get({z:17,x:116748,y:48224});
});

test('Offline terrain and point readout reuse the coarser backdrop without inventing detail', async () => {
  const parent = (_,z) => z === '10' ? solid(879) : null;
  const {data} = fixture(parent,false);
  const tile = await data.get({z:13,x:4096,y:4096});
  assert.equal(tile.heights[2243],879);
  const query = data.point(point(0,0));
  const result = query.sample(await query.load(signal()));
  assert.equal(result.elevation,879);
  assert.equal(Math.round(result.metres),153);
  await assert.rejects(fixture(parent).data.get({z:13,x:4096,y:4096}), /unavailable/);
  await assert.rejects(data.get({z:16,x:32768,y:32768}), /unavailable/);
});

test('Recently used terrain cannot stay visible beyond 180 days without a successful refresh', async () => {
  let calls=0;
  const {api,advance}=cache(() => new Response(String(++calls)));
  const src=fixtureSource('retention');
  assert.equal(await api.get(src,signal()),'1');
  advance(179*86400000);
  assert.equal(await api.get(src,signal()),'1');
  advance(86400000);
  assert.equal(api.peek(src.key),undefined);
  assert.equal(await api.get(src,signal()),'2');
});
