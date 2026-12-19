const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const source = name => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const terrain = source('terrain').split('// Intervals in vertical metres')[0];
const {build,stats,sample,analyse} = vm.runInNewContext([
  terrain, source('mountain-sun'), source('analysis-core'), source('route-analysis'),
  '({build:routeAnalysis.build,stats:routeAnalysis.stats,sample:routeAnalysis.terrain,analyse:analyseMountain})',
].join('\n'));
const distance = ([x,y],[u,v]) => Math.hypot(u-x,v-y);
const simple = heights => build([[[0,0],[20,0]]],heights,distance);
const tile = () => ({metres:10,size:10,rows:10,range:20,
  heights: Float32Array.from({length:100},(_,i)=>(i%10)*10)});

test('Section breaks preserve separate profile endpoints, recorded peaks and negative heights', () => {
  const profile = build([[[0,0],[3,0],[10,0]],[[20,0],[40,0]]], [[-5,10,0],[400,390]],distance);
  const s = stats(profile);
  assert.equal(profile.length,30);
  assert.equal(s.up,15);
  assert.equal(s.down,20);
  assert.equal(s.low,-5);
  assert.equal(s.high,400);
  const edges = profile.samples.filter(p=>p.d===10);
  assert.equal(edges.length,2);
  assert.equal(edges[0].elevation,0);
  assert.equal(edges[1].elevation,400);
  assert.equal(edges[1].start,true);
  assert.equal(s.steep,null);
  assert.equal(s.sun,null);
});
test('Terrain slope is independent of route grade. A complete track keeps its recorded heights', () => {
  const profile = simple([[0,0]]);
  sample(profile,tile(),(dem,p)=>[2.5+p.d/10,2.5]);
  const s = stats(profile);
  assert.equal(s.up,0);
  assert.equal(s.low,0);
  assert.equal(s.high,0);
  assert.equal(s.steepest,45);
  assert.equal(s.steep,20);
  assert.equal(profile.samples[1].aspect,270);
});
test('Missing elevations switch the whole profile to terrain. Holes prevent misleading totals', () => {
  const profile = simple([[1500,NaN]]);
  assert.equal(stats(profile).up,null);
  sample(profile,tile(),(dem,p)=>[2+p.d/10,2.5]);
  assert.equal(profile.samples[0].elevation,15);
  assert.equal(stats(profile).up,20);
  const partial = simple();
  const dem = tile();
  dem.heights[23] = NaN;
  sample(partial,dem,(dem,p)=>[2.5+p.d/10,2.5]);
  const s = stats(partial);
  assert.equal(s.up,null);
  assert.equal(s.down,null);
  assert.equal(s.steep,null);
  assert.equal(s.steepest,null);
  assert.equal(s.complete,false);
});
test('Distance above 30 degrees interpolates crossings and sun is weighted by horizontal length', () => {
  const profile = build([[[0,0],[10,0]],[[50,0],[80,0]]],null,distance);
  profile.samples.forEach((p,i)=>{
    p.angle = i===0 ? 20 : i===1 ? 40 : 30;
    p.sun = i<2 ? 0 : 8;
  });
  assert.equal(stats(profile).steep,5);
  assert.equal(stats(profile).sun,6);
  profile.samples[2].sun=null;
  assert.equal(stats(profile).sun,null);
});
test('Route sun uses one full local day on the terrain grid. Polar night is distinct from missing data', () => {
  const dem=tile();
  const job={dem,positions:[[4,4],[-1,4]],ll:[80,0],stamp:Date.UTC(2026,11,21)/1000,zone:'UTC'};
  const winter=analyse('routeSun',job);
  assert.equal(winter.hours[0],0);
  assert.equal(winter.hours[1],null);
  dem.heights.fill(0);
  const summer=analyse('routeSun',{...job,stamp:Date.UTC(2026,5,21)/1000});
  assert.equal(summer.hours[0],24);
});
test('Dense tracks have bounded sampling and keep full-resolution vertical statistics', () => {
  const line=Array.from({length:50000},(_,i)=>[i,0]);
  const p=build([line],[line.map((_,i)=>i===199 ? 30 : 0)],distance);
  assert.equal(p.length,49999);
  assert.ok(p.samples.length<=362);
  assert.equal(p.samples.at(-1).lng,49999);
  assert.equal(stats(p).high,30);
  const gap = build([line],[line.map((_,i)=>i===199 ? NaN : 0)],distance);
  assert.equal(stats(gap).up,null);
  assert.throws(()=>build([[[0,0],[0,0]]],null,distance), /measurable/);
});
