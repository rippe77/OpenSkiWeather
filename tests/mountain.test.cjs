const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const source = name => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const read = (files, expression, env = {}) =>
  vm.runInNewContext(files.map(source).join('\n') + '\n' + expression, {weatherCache:{lifetime:3600000},...env});
const weather = () => read(['weather'], '({snowReport,readValue,metricFields})');
const series = () => {
  const time = Array.from({length: 73}, (_, i) => 1735689600 + 3600*i);
  const h = {time};
  for (const k of ['temperature_2m','snowfall','rain','showers','wind_speed_10m','sunshine_duration'])
    h[k] = time.map(()=>0);
  return h;
};
test('Snow summary uses the last 72 complete hours, keeps chronology and excludes simultaneous rain', () => {
  const {snowReport, readValue} = weather(), h = series();
  h.snowfall[0] = 90;
  h.snowfall[9] = 4;
  h.snowfall[50] = 6;
  h.snowfall[70] = 7;
  h.temperature_2m[10] = 1;
  h.temperature_2m[12] = -1;
  h.temperature_2m[18] = 3;
  h.temperature_2m[21] = -1;
  h.rain[8] = 8;
  h.rain[9] = 1;
  h.rain[51] = 2;
  h.showers[71] = 1;
  h.sunshine_duration[61] = 1800;
  h.wind_speed_10m[43] = 20;
  h.wind_speed_10m[51] = 10;
  h.wind_speed_10m[72] = 12;
  const r = snowReport(h,72);
  assert.equal(r.snow,17);
  assert.equal(r.warm,2);
  assert.equal(r.windy,2);
  assert.equal(r.sun,0.5);
  assert.equal(r.rainAfter,1);
  assert.equal(readValue(h,72,'sinceThaw'),13);
  assert.equal(readValue(h,72,'freshRain'),3);
  assert.equal(readValue(h,72,'cycles'),2);
  assert.equal(readValue(h,72,'drift'),1);
});
test('Snow metrics keep zeroes, missing inputs and short or discontinuous windows distinct', () => {
  const {snowReport,metricFields}=weather(), h=series();
  assert.equal(snowReport(h,72).cycles,0);
  assert.equal(snowReport(h,72).rainAfter,null);
  assert.equal(snowReport(h,70).snow,null);
  h.snowfall[42]=null;
  assert.equal(snowReport(h,72).sinceThaw,null);
  assert.equal(snowReport(h,72).freshRain,null);
  assert.equal(snowReport(h,72).drift,null);
  assert.equal(snowReport(h,72).sun,0);
  h.time[25]+=3600;
  assert.equal(snowReport(h,72).warm,null);
  assert.deepEqual([...metricFields(['cycles'])],['temperature_2m']);
  assert.deepEqual([...metricFields(['freshRain'])].sort(),['rain','showers','snowfall']);
});

test('Weather-only updates keep the saved model, terrain and routes, and reject incomplete refreshes', async () => {
  const elements = {}, writes = [], requests = [];
  const $ = id => elements[id] ??= {children:[],classList:{add(){},remove(){}}};
  const previous = {id:'test', model:'original', place:['Test','Alps',45,6], km:10,
    tiles:{'1/2':{}},area:{z:12}, ski:[[1,'trail']],skiVersion:2};
  let fail = false, skiFetches = 0;
  const model = {id:previous.model};
  const data = {hourly:{temperature_2m:[0],time:[100]}};
  const save = read(['offline'], `prepareShell = async () => {};
    timeoutAfter = () => new Promise(()=>{});
    areaPlan = () => ({z:12, tiles:[{x:1,y:2}],points:[[45,6]],plan:{}});
    packEnd = () => 3700; listAreas = showSize = () => {};
    writePack = async (meta, data) => writes.push(data); getPack = () => writes.at(-1);
    saveArea`, {
    $, URLSearchParams, location:{}, navigator:{onLine:true}, setTimeout, clearTimeout, AbortController,
    Blob, writes, locationLabel:()=>'', modelAtlas:{byId:new Map([[previous.model,model]])},
    skiData:{load:async()=>{ skiFetches++; return []; }},
    forecastSamples:async (points,signal,label,force,m) => {
      requests.push([label,force,m.id]);
      return {at:100,rows:points.map(()=>fail ? {hourly:{temperature_2m:[null]}} : data)};
    },
    hourNow:()=>100, sampleAt:()=>0, surfaceFor:(p,nodes)=>({nodes}),
  });
  await save(previous,true);
  assert.equal(skiFetches,0);
  assert.deepEqual(requests,[['Offline update',true,'original']]);
  assert.equal(writes.length,1);
  assert.equal(writes[0].tiles,previous.tiles);
  assert.equal(writes[0].ski,previous.ski);
  assert.equal(writes[0].skiVersion,previous.skiVersion);
  assert.doesNotMatch($('areaStatus').textContent,/unavailable|failed/i);
  fail = true;
  await save(previous,true);
  assert.equal(writes.length,1);
  assert.match($('areaStatus').textContent,/incomplete/);
});

test('Field raster preserves vector direction, map holes, extremes and historical zeroes', () => {
  const field = read(['weather','models','grid-detail','analysis-core'],'rasterField',{
    Delaunator:require('../dist/vendor/delaunator.min.js'), Uint8ClampedArray, Float32Array,
  });
  const style = {stops:[0,10],palette:[[0,0,0],[200,100,0]],alpha:1};
  const bounds = [0,0,1,1], rows = [0,10,10,0].map((v,i)=>[i%2?-1:1,2,0,0,v]);
  const job = {bounds, grid:{n:2,bounds,nodes:rows}, cols:3,rows:3,items:[],dx:1,dy:1,
    styles:[style],animated:true};
  const frame = field(job);
  assert.deepEqual([...frame.rgba.slice(16,20)],[100,50,0,255]);
  assert.equal(frame.flow[20],0);
  assert.equal(frame.flow[21],2);
  rows[1][4] = null;
  assert.equal(field(job).rgba[19],0);
  job.history = true;
  job.grid.nodes = [0,0,0,0];
  assert.equal(field(job).rgba[19],255);
  job.grid.clip = [0,0,0.2,0.2];
  assert.equal(field(job).rgba[19],0);
});

test('Sun tracks ridges, unknown terrain, polar night and cloud weighting on the selected local day', () => {
  const sun = read(['mountain-sun'],'mountainSun');
  const dem = {size:101,heights:new Float32Array(101*101),metres:10,range:400};
  const bearing = {east:1,south:0,slope:0.3};
  assert.equal(sun.light(dem,50,50,bearing),1);
  dem.heights[50*101+70] = 100;
  assert.equal(sun.light(dem,50,50,bearing),0);
  assert.equal(sun.light(dem,50,50,{...bearing,east:-1}),1);
  dem.heights[50*101+70] = NaN;
  assert.equal(sun.light(dem,50,50,bearing),null);
  dem.heights.fill(0);
  const stamp=Date.parse('2026-03-20T12:00Z')/1000;
  const job={ll:[0,0],x:50,y:50,stamp,zone:'UTC',dem,
    h:{time:Array.from({length:24},(_,i)=>stamp+(i-12)*3600),cloud_cover:Array(24).fill(50)}};
  const r=sun.day(job);
  assert.ok(Math.abs(r.minutes-720)<=10);
  assert.equal(r.adjusted,r.minutes/2);
  assert.equal(r.windows.length,1);
  assert.equal(sun.day({...job,h:null}).adjusted,null);
  assert.equal(sun.day({...job,ll:[78,15],stamp:Date.parse('2026-12-21T12:00Z')/1000}).minutes,0);
  for(const [date,hours] of [['03-29',23],['10-25',25]]) {
    const dst=sun.day({...job,zone:'Europe/Paris',stamp:Date.parse('2026-'+date+'T12:00Z')/1000});
    assert.equal(dst.end-dst.start,3600*hours);
  }
});
test('Only shadows tint the daylight map and night uses a lighter uniform tint', () => {
  const sun = read(['mountain-sun'],'mountainSun');
  const dem = {size:101,heights:new Float32Array(101*101),metres:10,range:400,units:100,left:0,top:0};
  const stamp = Date.parse('2026-03-20T12:00Z')/1000;
  const job = {ll:[45,0],stamp,dem,cols:3,rows:3,bounds:[.48,.48,.52,.52]};
  const clear = sun.raster(job);
  assert.equal(clear.painted,9);
  assert.ok(clear.rgba.every(v=>v===0));
  assert.equal(clear.night,false);
  dem.heights.fill(1000,60*101,61*101);
  const shadow = sun.raster(job).rgba;
  assert.equal(shadow[3],255);
  assert.ok(shadow[2]>shadow[0]);
  const night = sun.raster({...job,stamp:stamp-43200});
  assert.equal(night.night,true);
  assert.ok(night.rgba[3]>0 && night.rgba[3]<shadow[3]);
  assert.ok(night.rgba.every((v,i)=>v===night.rgba[i%4]));
});
test('Exposure sums clear quarters in local time and keeps unknown terrain distinct from zero', () => {
  const sun = read(['analysis-core','mountain-sun'],'mountainSun');
  const dem = {size:101,heights:new Float32Array(101*101),metres:10,range:400,units:100,left:0,top:0};
  const stamp = Date.parse('2026-03-20T12:00Z')/1000;
  const job = {ll:[45,0],stamp,dem,x:50,y:50,zone:'UTC'};
  const noon = sun.exposureAt(job);
  const daily = sun.exposureAt({...job,fullDay:true});
  assert.ok(Math.abs(noon-6)<0.5 && Math.abs(daily-12)<0.5);
  assert.equal(sun.exposureAt({...job,stamp:stamp-43200}),0);
  assert.equal(sun.exposureAt({...job,stamp:stamp-43200,fullDay:true}),daily);
  const ridge = {...dem,heights:dem.heights.slice()};
  ridge.heights.fill(1000,60*101,61*101);
  assert.ok(sun.exposureAt({...job,dem:ridge})<noon);
  const exposure = {zone:'UTC',cols:3,rows:1,stops:[0,24],palette:[[0,0,0],[240,0,0]]};
  const view = {...job,positions:[[.5,.5],[.98,.5],null],exposure,cols:3,rows:1,shade:false};
  const draw = opts=>sun.raster({...view,...opts}).exposure;
  const result = draw();
  assert.equal(result.painted,1);
  assert.equal(result.gaps,1);
  assert.equal(result.rgba[7],0);
  assert.equal(result.rgba[11],0);
  assert.equal(result.rgba[0],Math.round(noon*10));
  assert.equal(draw({exposure:{...exposure,fullDay:true}}).rgba[0],Math.round(daily*10));
  const midnight = draw({stamp:stamp-43200});
  assert.equal(midnight.rgba[0],0);
  assert.equal(midnight.rgba[3],255);
  assert.equal(draw({positions:[null,null,[.5,.5]]}).rgba[11],255);
  assert.equal(sun.exposureAt({...job,x:98}),null);
  for (const [date,hours] of [['03-29',23],['10-25',25]]) {
    // At the summer pole the full local day is lit, including the repeated hour.
    const ll = [date==='03-29' ? 89 : -89,0];
    const polar = {...job,ll,zone:'Europe/Paris',stamp:Date.parse('2026-'+date+'T12:00Z')/1000};
    assert.equal(sun.exposureAt({...polar,fullDay:true}),hours);
    assert.equal(sun.exposureAt(polar),hours===23 ? 13 : 14);
  }
});
test('48 h model comparison matches timestamps, keeps dry runs and never sums gaps', () => {
  const compare=read(['analysis-core'],'compareSnow');
  const start=1700000000;
  const h={time:Array.from({length:49},(_,i)=>start+i*3600),snowfall_a:Array(49).fill(0),
    snowfall_b:Array(49).fill(1),snowfall_c:Array(49).fill(3)};
  h.snowfall_c[35]=null;
  const job={h,models:['a','b','c','d'],stamp:start};
  assert.deepEqual([...compare(job)],[0,48,null,null]);
  h.time[12]+=3600;
  assert.ok(compare(job).every(x=>x===null));
});

test('The analysis queue keeps the newest waiting hour and releases terrain when disabled', async () => {
  const workers = [];
  class Worker {
    constructor() { workers.push(this); this.jobs = []; }
    postMessage(data) { this.jobs.push(data); }
    resolve(data) { this.onmessage({data}); }
    terminate() { this.stopped = true; }
  }
  const queue=read(['analysis-queue'],'analysisQueue',{Worker});
  const dem = {size:256};
  const first = queue('shade',{dem,stamp:1}), middle = queue('shade',{dem,stamp:2});
  const latest = queue('shade',{dem,stamp:3}), point = queue('snow',{});
  assert.equal(workers.length,2);
  assert.equal(workers[0].jobs.length,1);
  assert.equal(await middle,null);
  workers[1].resolve('snow');
  assert.equal(await point,'snow');
  workers[0].resolve(1);
  assert.equal(await first,1);
  assert.equal(workers[0].jobs[1].job.dem,null);
  assert.equal(workers[0].jobs[1].job.stamp,3);
  queue.releaseShade();
  workers[0].resolve(3);
  assert.equal(await latest,3);
  assert.ok(workers[0].stopped);
  const reopened = queue('shade',{dem,stamp:4});
  assert.equal(workers[2].jobs[0].job.dem,dem);
  workers[2].resolve(4);
  assert.equal(await reopened,4);
});

test('Blocked workers fall back to the same calculations and valid six-hour blocks survive partial input', async () => {
  const queue = read(['weather','analysis-core','analysis-queue'],'analysisQueue');
  const h = series();
  h.rain[2] = null;
  h.snowfall[72] = 4;
  const {blocks,report} = await queue('snow',{h,stamp:h.time[72]});
  assert.equal(blocks.length,12);
  assert.equal(blocks[0].rain,null);
  assert.equal(blocks[1].rain,0);
  assert.equal(blocks.at(-1).snow,4);
  assert.equal(report.snow,4);
  assert.equal(report.freshRain,null);
});
