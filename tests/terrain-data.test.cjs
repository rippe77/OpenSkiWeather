const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = name => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const layers = ['terrain', 'weather', 'terrain-coverage', 'survey-coverage', 'terrain-surveys', 'terrain-data'].map(script).join('\n');
const point = (lat, lng) => ({lat, lng, wrap() { return this; }});
const solid = value => ({heights: new Float32Array(65536).fill(value)});
const signal = () => new AbortController().signal;

function fixture(load, onLine = true, deviceStore) {
  const calls = [];
  const context = {
    navigator:{onLine},deviceStore,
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
  for (const z of [11,12,13,14,15,16,17]) {
    const factor = 2 ** (17-z);
    await data.get({z,x: Math.floor(116748/factor),y: Math.floor(48224/factor)});
  }
  assert.deepEqual(calls.map(r => r.key.split('/').slice(0,2).join('/')), [
    'global/11','dem/12','dem1a/13','dem1a/14','dem1a/15','dem1a/16','dem1a/17',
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
  const {data,calls} = fixture(name => name==='mapterhorn' ? null : solid(1000));
  for (const location of [point(45.902,6.884),point(69.581,20.218),point(67.8,24.8)]) {
    const tile = data.point(location);
    await tile.load(signal());
  }
  const [fr,no] = calls.filter(r=>!r.key.startsWith('mapterhorn/')).map(entry => new URL(entry.url));
  assert.equal(calls[0].key.split('/')[1],'17');
  const fi = new URL(calls.find(r=>r.key.startsWith('mapterhorn/14/9320/')).url);
  assert.equal(fr.hostname,'data.geopf.fr');
  assert.equal(fr.searchParams.get('CRS'),'EPSG:3857');
  assert.equal(fr.searchParams.get('BBOX'),'766204.77153,5764574.92515,766816.26776,5765186.42138');
  assert.equal(no.hostname,'hoydedata.no');
  assert.equal(no.searchParams.get('size'),'256,256');
  assert.equal(no.searchParams.get('bboxSR'),'3857');
  assert.equal(fi.hostname,'tiles.mapterhorn.com');
  assert.match(fi.pathname,/^\/14\/\d+\/\d+\.webp$/);
});

const wide = value => ({heights:new Float32Array(512*512).fill(value)});

test('Regional terrain is bounded by the camera and uses the same native WebP for all four quadrants',async()=>{
  const tile = wide(0);
  for (let i=0;i<tile.heights.length;i++) tile.heights[i] = Math.floor(i/512)*10+i%512;
  const {data,calls}=fixture(name=>name==='mapterhorn' ? tile : solid(-4));
  const x=9323,y=3947;
  for (const z of [11,13,14,15,18,19]) {
    const factor=2**(z-14);
    await data.get({z,x:Math.floor(x*factor),y:Math.floor(y*factor)});
  }
  assert.deepEqual(calls.map(r=>r.key.split('/').slice(0,2).join('/')),[
    'global/11','mapterhorn/12','mapterhorn/13','mapterhorn/14','mapterhorn/14','mapterhorn/14',
  ]);
  for (let j=0;j<2;j++) for(let i=0;i<2;i++) {
    const part=await data.get({z:15,x:x*2+i,y:y*2+j});
    assert.equal(part.heights.length,65536);
    assert.equal(part.heights[0],256*(i+10*j));
    assert.equal(part.heights.at(-1),256*(i+10*j)+255*11);
    assert.equal(part.blob,undefined);
    assert.equal(calls.at(-1).url,'https://tiles.mapterhorn.com/14/9323/3947.webp');
  }
  const zoomed=await data.get({z:16,x:x*4+2,y:y*4+1});
  assert.equal(zoomed.heights[0],255.75+10*127.75);
});

test('A point straddling four WebPs uses the correct 512 pixel stride and native ground spacing',async()=>{
  const x=9323, y=3947, n=2**14;
  const lat=Math.atan(Math.sinh(Math.PI*(1-2*y/n)))*180/Math.PI;
  const {data,calls}=fixture((name,z,i,j)=>{
    assert.equal(name,'mapterhorn');
    const values=wide(NaN);
    values.heights[(j<y ? 511*512 : 0)+(i<x ? 511 : 0)]=(i-x)*10+(j-y)*20;
    return values;
  });
  const tile=data.point(point(lat,x*360/n-180));
  const reading=tile.sample(await tile.load(signal()));
  assert.equal(calls.length,4);
  assert.equal(reading.source,'Mapterhorn');
  assert(Math.abs(reading.elevation+15)<1e-6);
  assert.equal(Math.round(reading.metres*10),18);
  assert.equal(Math.round(reading.aspect),333);
});

test('A lossy photo must not enter the elevation cache',async()=>{
  const {data,calls}=fixture(()=>wide(0));
  await data.point(point(67.7837,24.8594)).load(signal());
  const lossy=new Blob(['RIFF0000WEBPVP8 '],{type:'image/webp'});
  await assert.rejects(calls[0].decode(lossy),/lossless WebP/);
  await assert.rejects(calls[0].restore(lossy),/lossless WebP/);
});

test('Missing fine tiles step down in the regional archive before Mapzen, including offline',async()=>{
  for (const online of [true,false]) {
    const {calls,data}=fixture((name,z)=>name==='mapterhorn' && +z===14 ? wide(681) : null,online);
    const tile=data.point(point(47.133,10.26));
    const reading=tile.sample(await tile.load(signal()));
    assert.equal(reading.elevation,681);
    assert.equal(reading.source,'Mapterhorn');
    assert.deepEqual(calls.map(r=>r.key.split('/')[1]),['17','16','15','14']);
  }
  const {data}=fixture(name=>name==='global'?solid(350):wide(NaN));
  const tile=data.point(point(67.7837,24.8594));
  const reading=tile.sample(await tile.load(signal()));
  assert.equal(reading.source,'Mapzen');
  assert.equal(reading.elevation,350);
});

test('The regional archive index includes major ski ranges and leaves uncovered regions on Mapzen',async()=>{
  for(const [lat,lon] of [[67.57,24.22],[66.16,29.153],[67.02,27.23],[68.43,27.43],[63.3,28.01],
    [63.43,13.079],[46.015,7.743],[47.13,10.26],[46.54,12.13],[42.67,0.93],[49.25,19.93],[48.94,19.58],
    [39.62,-106.373],[50.06,-122.96],[60.97,-149.1],[-43.49,171.55],[-36.5,148.3]]) {
    const {data}=fixture(name=>name==='mapterhorn'?wide(848):null);
    const sample=data.point(point(lat,lon));
    assert.equal(sample.sample(await sample.load(signal())).source,'Mapterhorn',lat+','+lon);
  }
  const {calls,data}=fixture(()=>solid(890));
  await data.point(point(-41.16,-71.44)).load(signal());
  assert.equal(calls[0].key.split('/')[0],'global');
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

test('A regional outage skips repeated zoom requests but preserves cached tiles and other hosts',async()=>{
  const src=key=>({...fixtureSource(key),optional:true,url:'https://tiles.mapterhorn.com/'+key});
  let count=0;
  const {api,advance}=cache(async()=>{
    count++;
    if (count===2) throw new TypeError('Network unavailable');
    return new Response('ok');
  });
  assert.equal(await api.get(src('a'),signal()),'ok');
  assert.equal(await api.get(src('b'),signal()),null);
  assert.equal(await api.get(src('c'),signal()),null);
  assert.equal(await api.get(src('a'),signal()),'ok');
  assert.equal(count,2);
  assert.equal(await api.get(fixtureSource('global'),signal()),'ok');
  advance(31000);
  assert.equal(await api.get(src('c'),signal()),'ok');
  assert.equal(count,4);
});

test('Decoded WebP terrain stays within the former 48 small tiles of memory',async()=>{
  const {api}=cache(async()=>new Response('ok'));
  for (let i=0;i<13;i++) {
    await api.get({...fixtureSource('m'+i),decode:async blob=>({blob,value:wide(i)})},signal());
  }
  assert.equal(api.peek('m0'),undefined);
  assert.equal(api.peek('m1').heights[0],1);
  assert.equal(api.peek('m12').heights[0],12);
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

test('Canadian survey requests use the native 1 m terrain model only at close zooms and inside coverage',async()=>{
  const {data,calls}=fixture(name=>name==='mapterhorn' ? wide(640) : solid(1778));
  await data.get({x:11265,y:21950,z:16});
  assert(!calls.some(req=>req.key.startsWith('hrdem/')));
  const tile = data.point(point(50.963080,-118.118999));
  const result = tile.sample(await tile.load(signal()));
  assert.equal(result.source,'NRCan 1 m');
  assert.equal(calls.at(-1).key,'hrdem/17/22530/43901');
  const url = new URL(calls.at(-1).url);
  assert.equal(url.host,'datacube.services.geo.ca');
  assert.equal(url.searchParams.get('identifier'),'dtm');
  assert.equal(url.searchParams.get('GridOffsets'),'1,-1');
  // Independently projected with GDAL / PROJ, including the CSRS datum shift.
  assert.equal(url.searchParams.get('boundingbox'),'-1577391.5,507224.5,-1577142.5,507473.5,urn:ogc:def:crs:EPSG::3979');
  await data.get({x:22530,y:43901,z:17});
  assert.equal(calls.at(-1).url,url.href);
  for (const [lat,lon] of [[51.089416,-115.764803],[39.62,-106.373],[67.78,24.86]]) {
    await data.point(point(lat,lon)).load(signal());
    assert(!calls.at(-1).key.startsWith('hrdem/'));
  }
  const sparse = fixture(name=>name==='hrdem' ? null : wide(1281));
  const whistler = sparse.data.point(point(50.088825,-122.941913));
  assert.equal(whistler.sample(await whistler.load(signal())).source,'Mapterhorn');
  assert.match(sparse.calls[0].key,/^hrdem\//);
});

const surveys = vm.runInNewContext(layers+'\nterrainSurveys',{
  L:{GridLayer:{extend(){}}}, weatherCache:{lifetime:3600000}, URLSearchParams,
});
test('Canada Atlas Lambert grid is validated before resampling and gaps stay missing',()=>{
  const grid=surveys.canada(22530,43901);
  const image={
    getOrigin:()=>[-1577392,507474],getResolution:()=>[1,-1],
    getSampleFormat:()=>3,getBitsPerSample:()=>32,
    getWidth:()=>250,getHeight:()=>250,getGeoKeys:()=>({ProjectedCSTypeGeoKey:3979}),
  };
  grid.validate(image);
  assert.throws(()=>grid.validate({...image,getOrigin:()=>[-1577392,507475]}),/HRDEM/);
  assert.throws(()=>grid.validate({...image,getResolution:()=>[2,-2]}),/HRDEM/);
  assert.throws(()=>grid.validate({...image,getSampleFormat:()=>1}),/HRDEM/);
  const east=Float32Array.from({length:250**2},(_,i)=>i%250);
  const north=Float32Array.from(east,(_,i)=>Math.floor(i/250));
  const i=128*256+128;
  assert(Math.abs(grid.sample(east)[i]-124.91157)<0.005);
  assert(Math.abs(grid.sample(north)[i]-124.73376)<0.005);
  east[124*250+124]=NaN;
  assert(Number.isNaN(grid.sample(east)[i]));
  assert(grid.sample(north).every(Number.isFinite));
});

test('Veneto uses the Cortina survey before the regional DTM and leaves other Alpine sources alone',async()=>{
  const {calls,data}=fixture(name=>name==='veneto2'?null:name==='veneto5'?solid(1224):wide(2000));
  const tile=data.point(point(46.538013,12.140773));
  assert.equal(tile.sample(await tile.load(signal())).source,'Veneto 5 m');
  assert.deepEqual(calls.map(r=>r.key.split('/').slice(0,2).join('/')),['veneto2/16','veneto5/15']);
  const urls=calls.map(r=>new URL(r.url));
  assert.equal(urls[0].host,'idt2-geoserver.regione.veneto.it');
  assert.deepEqual(urls.map(url=>url.searchParams.get('layers')),['rv:DTM_2m_clip','rv:DTM_RV_5m_3003']);
  for (const url of urls) {
    assert.equal(url.searchParams.get('width'),'768');
    assert.equal(url.searchParams.get('format'),'image/png');
    assert.match(url.searchParams.get('sld_body'),/extended="true"/);
  }
  await assert.rejects(calls[0].decode(new Blob(['bad'],{type:'text/xml'})),/lossless/);
  for(const [lat,lon] of [[46.6,11.83],[46.65,11.32],[47.13,10.26]]) {
    await data.point(point(lat,lon)).load(signal());
    assert.match(calls.at(-1).key,/^mapterhorn/);
  }
  assert.equal(surveys.candidates(46.54,12.14,14).length,0);
});

test('Veneto height codes are continuous, preserve the alpha mask and reject unrelated imagery',()=>{
  const rgba=new Uint8ClampedArray(768*768*4);
  function paint(i,r,g,b) {
    for(let y=0;y<3;y++) for(let x=0;x<3;x++) rgba.set([r,g,b,255],(768*y+3*i+x)*4);
  }
  paint(0,2,0,0);
  paint(1,5,254,0);
  paint(2,5,255,1);
  paint(3,8,255,255);
  paint(4,85,0,103);
  paint(5,11,0,255);
  rgba[5*12+3]=0;
  const heights=surveys.venetoHeights(rgba);
  assert.equal(heights[0],0);
  assert(Math.abs(heights[1]-44.824)<0.001 && Math.abs(heights[2]-45.176)<0.001);
  assert.equal(heights[3],90);
  assert(Math.abs(heights[4]-1241.824)<0.001);
  assert(Number.isNaN(heights[5]));
  paint(0,112,112,112);
  assert.throws(()=>surveys.venetoHeights(rgba),/encoding/);
});

test('Empty survey rasters expire after six hours and give newly published heights a chance',async()=>{
  let calls=0;
  const {api,advance}=cache(async()=>{calls++;return new Response('tile')});
  const source={...fixtureSource('blank'),optional:true,
    decode:async blob=>calls===1?{blob:null,value:null}:{blob,value:'fresh'}};
  assert.equal(await api.get(source,signal()),null);
  advance(5*3600e3);
  assert.equal(await api.get(source,signal()),null);
  assert.equal(calls,1);
  advance(3600e3);
  assert.equal(await api.get(source,signal()),'fresh');
});

test('Offline terrain uses finer browsed data first and a download never pins an enlarged saved preview',async()=>{
  let reads=0;
  const store={fallback:async()=>{ reads++; return {factor:8,blob:{}}; }};
  const tile={x:8192,y:8192,z:14};
  const {data}=fixture(()=>solid(326),false,store);
  assert.equal((await data.get(tile)).heights[0],326);
  assert.equal(reads,0);
  const empty=fixture(()=>null,true,store);
  await assert.rejects(empty.data.get(tile,signal(),null,false),/unavailable/);
  assert.equal(reads,0);
});
