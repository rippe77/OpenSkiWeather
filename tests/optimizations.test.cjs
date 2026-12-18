const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = name => fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
function load(names,expr) {
  return vm.runInNewContext(names.map(source).join('\n')+'\n'+expr,{
    Delaunator:require('../dist/vendor/delaunator.min.js'),weatherCache:{lifetime:3600000},
    importScripts(){},self:{},Float64Array,Uint8ClampedArray,Float32Array,
  });
}

test('Time steps reuse interpolation weights while holes, samples and projections invalidate them',()=>{
  const render = load(['weather','models','grid-detail','analysis-core'],'rasterField');
  const bounds = [0,0,1,1], data = v=>[0,1,0,0,v];
  const job = {bounds, grid:{n:2,bounds,nodes:[0,1,2,3].map(data)},cols:3,rows:3,
    dx:1,dy:1,items:[],animated:true,styles:[{stops:[0,10],palette:[[0,0,0],[100,100,100]],alpha:1}]};
  const frame = render(job);
  assert.equal(frame.reused,false);
  assert.equal(frame.rgba[16],15);
  job.grid.nodes[3][4]=9;
  const next=render(job);
  assert.equal(next.reused,true);
  assert.equal(next.rgba[16],30);
  job.grid.nodes[3]=null;
  assert.equal(render(job).reused,false);
  assert.equal(render(job).rgba[19],0);
  job.items = [[0,0],[0,1],[1,1],[1,0],[.5,.5]].map(([x,y],i)=>({x,y,data:data(i)}));
  assert.equal(render(job).rgba[16],40);
  job.items[4].data=data(null);
  assert.equal(render(job).rgba[19],0);
  assert.equal(render(job).rgba[3],255);
  job.items[4].x = .6;
  assert.equal(render(job).reused,false);
  job.view = {positions:Array(9).fill([0,1]),cb:0,sb:1,ct:1};
  assert.equal(render(job).flow[0],1);
  assert.equal(render(job).reused,true);
  job.view.positions=Array(9).fill(null);
  assert.equal(render(job).rgba[3],0);
  job.grid.clip = [.2,.2,.3,.3];
  assert.equal(render(job).reused,false);
});

test('Rolling snow map columns match independent reports across thaws, gaps and old snowfall',()=>{
  const {snowReport,readValue} = load(['weather'],'({snowReport,readValue})');
  for (const gap of ['time','temperature_2m','snowfall','rain','wind_speed_10m','none']) {
    const time = Array.from({length:400},(_,i)=>3600*i);
    const h = {time,temperature_2m:time.map((_,i)=>i%41===0 ? 2 : i%5 ? -2 : 0),
      wind_speed_10m:time.map((_,i)=>i%3 ? 15 : 9),rain:time.map((_,i)=>i%7===0 ? 0.1 : 0),
      showers:time.map((_,i)=>i%3 ? 0 : .3),snowfall:time.map((_,i)=>i%91===0 || i%135===0 ? 0.7 : 0)};
    if (h[gap]) h[gap][126]=null;
    for (let i=0; i<time.length; i++) {
      const expected = snowReport(h,i);
      for (const k of ['sinceThaw','freshRain','cycles','drift']) {
        const value = readValue(h,i,k);
        if (expected[k]==null) assert.equal(value,null);
        else assert.ok(Number.isFinite(value) && Math.abs(value-expected[k])<1e-10,[i,k,value,expected[k]]);
      }
    }
  }
});

test('Terrain classification and cached gradients preserve cursor colours and transparent gaps',()=>{
  const {terrainRaster,terrainAt,pixelWidth}=load(['terrain'],'({terrainRaster,terrainAt,pixelWidth})');
  const z = Float32Array.from({length:65536},(_,i)=>i%711===0 ? NaN : (i%37)*3+(i%11)*5);
  const coords={y:2916,z:13}, cache = {x:new Float64Array(z.length),y:new Float64Array(z.length)};
  const first = terrainRaster(z,coords,'slope',cache);
  const next = terrainRaster(z,coords,'aspect',cache);
  assert.deepEqual(next,terrainRaster(z,coords,'aspect'));
  for (let i=0; i<z.length; i+=19) {
    const y = i>>8;
    const {angle,aspect}=terrainAt(z,i%256,y,pixelWidth(coords,y));
    const r=angle>=45 ? 199 : angle>=40 ? 230 : angle>=35 ? 249 : angle>=30 ? 246 : 0;
    assert.equal(first[i*4],isFinite(z[i]) ? r : 0);
    const a=aspect==null ? 0 : [88,96,224,164][Math.floor(((aspect+45)%360)/90)];
    assert.equal(next[i*4],isFinite(z[i]) ? a : 0);
  }
});

test('Compiled contours match the JS raster, including tile edges, negative heights and NoData', async()=>{
  const {terrainRaster,pixelWidth,contourStep}=load(['terrain'],'({terrainRaster,pixelWidth,contourStep})');
  const {instance} = await WebAssembly.instantiate(fs.readFileSync(__dirname+'/../dist/contours.wasm'));
  const {memory,run}=instance.exports;
  const z = new Float32Array(memory.buffer,0,65536), scales=new Float64Array(memory.buffer,524288,256);
  const rgba = new Uint8ClampedArray(memory.buffer,262144,262144);
  for (let i=0; i<z.length; i++) z[i] = i%359 ? Math.round(32000*Math.sin(i/90))/8 : NaN;
  for (const zoom of [9,13,16,19]) {
    const coords={z:zoom,y:Math.floor(2**zoom*.3)};
    for (let y=0; y<256; y++) scales[y]=pixelWidth(coords,y);
    run(contourStep(zoom));
    const ref=terrainRaster(z,coords,'contours');
    assert.equal(ref.findIndex((v,i)=>rgba[i]!==v),-1);
  }
});

test('Radar coordinates depend on viewport and source geometry, independently of frame values',()=>{
  const build=load(['radar-worker'],'radarProjection');
  const plan={w:16,h:16,left:120,top:120,units:256};
  const s={key:'test',width:100,height:100,project:([x,y])=>[x+50,y+50]};
  const a=build(s,plan);
  assert.equal(a.positions.length,256);
  assert.equal(build(s,{...plan}),a);
  const b=build(s,{...plan,top:121});
  assert.notDeepEqual(a.positions,b.positions);
  assert.notEqual(build({...s,key:'other'},{...plan,top:121}),b);
});

test('MRMS PNG scanline shortcuts match the reference for both bit depths and every filter',()=>{
  const {undoFilters,paeth}=load(['radar-worker'],'({undoFilters,paeth})');
  for (const bpp of [1,2]) for (let filter=0; filter<5; filter++) {
    const stride=1+32*bpp, raw=Uint8Array.from({length:stride*12},(_,i)=>i*137);
    for (let y=0; y<12; y++) raw[y*stride]=(filter+y)%5;
    const ref=raw.slice();
    for (let i=0; i<ref.length; i+=stride) for (let j=i+1; j<i+stride; j++) {
      const a=j>i+bpp ? ref[j-bpp] : 0, b=i ? ref[j-stride] : 0;
      const c=i && j>i+bpp ? ref[j-bpp-stride] : 0;
      ref[j] += [0,a,b,(a+b)>>1,paeth(a,b,c)][ref[i]];
    }
    undoFilters(raw,stride,bpp);
    assert.deepEqual(raw,ref);
  }
  assert.throws(()=>undoFilters([5,1],2,1),/filter/);
});

test('Particle trails stop on camera movement and scale back after sustained slow paints',()=>{
  let t=0, next, strokes=0, clears=0;
  const stats=[];
  const renderer=vm.runInNewContext(source('particles')+'\nparticleRenderer',{
    performance:{now(){ t+=14; return t; }},
    requestAnimationFrame(fn){next=fn; return 1;},
    cancelAnimationFrame(){next=null;},
  });
  const canvas={getContext:()=>({
    setTransform(){},clearRect(){clears++;},beginPath(){},lineTo(){},stroke(){strokes++;},
  })};
  const render=renderer(canvas,entry=>stats.push(entry));
  const field={w:500,h:300,cols:2,rows:2,dpr:1,stride:5,mode:'wind',modes:['wind'],count:100,
    animate:true,key:'test',minInterval:0,style:{wind:{alpha:.5,column:4}},
    flow:new Float32Array([1,0,0,0,1,1,0,0,0,1,1,0,0,0,1,1,0,0,0,1])};
  render(field);
  for (let i=1;i<=48;i++) next(20*i);
  assert.equal(stats.length,2);
  assert.ok(stats[1].count<stats[0].count);
  assert.ok(strokes>0);
  render(null);
  assert.equal(next,null);
  assert.ok(clears>=50);
  strokes=0;
  render({...field,flow:new Float32Array(20).fill(NaN),animate:false});
  assert.equal(strokes,0);
  assert.equal(next,null);
});

test('Ski hit index keeps long routes and preserves overlap order on both sides of a cell edge',()=>{
  const text=source('ski-map');
  const candidates=vm.runInNewContext(text.slice(text.indexOf('  const indexes ='),text.indexOf('  // Ground-coordinate'))+'\ncandidates');
  const features=Array.from({length:500},(_,i)=>({bounds:[i,i,i+.01,i+.01]}));
  const big={bounds:[-10,-10,10,10]}, edge={bounds:[-.03,-.01,-.001,.01]};
  features.splice(1,0,big,edge);
  const hits=candidates(features,.001,0,.005,.005);
  assert.deepEqual([...hits],[features[0],big,edge]);
  const replacement=features.filter(f=>f!==edge);
  assert.deepEqual([...candidates(replacement,.001,0,.005,.005)],[features[0],big]);
});
