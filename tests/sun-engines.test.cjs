const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=file=>fs.readFileSync(__dirname+'/../dist/'+file);
function fixture(env={}) {
  const sources=['analysis-core.js','mountain-sun.js','sun-engines.js'].map(read).join('\n');
  return vm.runInNewContext(sources+'\n;({mountainSun,sunEngines})',{
    setTimeout,clearTimeout,performance,fetch:async()=>({ok:true,arrayBuffer:()=>read('sun.wasm')}),...env
  });
}
function terrain() {
  const dem={size:192,rows:160,heights:new Float32Array(192*160),metres:25,range:1200,
    units:192,left:0,top:0};
  for(let i=0;i<dem.heights.length;i++) {
    dem.heights[i]=i%192===62 ? NaN : Math.round(256*(1800+300*Math.cos(i%192/20)))/256;
  }
  return dem;
}
function job(dem) {
  return {dem,stamp:Date.parse('2026-03-20T12:00Z')/1000,ll:[45,0],
    cols:66,rows:51,bounds:[0,0,1,.85],
    exposure:{zone:'UTC',fullDay:true,cols:29,rows:21,stops:[0,24],palette:[[0,0,0],[240,60,30]]}};
}
test('Real WASM and fast JS match reference shadows, holes, edge traces and daily totals',async()=>{
  for (const name of ['js','wasm']) {
    const {mountainSun,sunEngines}=fixture();
    const dem=terrain();
    const original=mountainSun.raster(job({...dem}));
    const accelerated=await sunEngines.render({...job(dem),engines:[name]});
    assert.equal(accelerated.engine,name);
    for(const key of ['rgba','gaps','painted']) {
      assert.deepEqual(accelerated[key],original[key]);
      assert.deepEqual(accelerated.exposure[key],original.exposure[key]);
    }
    const cached=await sunEngines.render({...job(dem),shade:false});
    assert.equal(cached.engine,'cached');
    assert.deepEqual(cached.exposure.rgba,original.exposure.rgba);
  }
});
test('Lost devices and a blocked WASM module fall through to JavaScript on the same job',async()=>{
  const {sunEngines}=fixture({sunGPU:{webgpu:()=>()=>Promise.reject(Error('device lost'))},
    fetch:async()=>{throw Error('offline')}});
  const result=await sunEngines.render({...job(terrain()),engines:['webgpu','wasm']});
  assert.equal(result.engine,'js');
  assert.ok(result.painted>0 && result.exposure.painted>0);
});
test('Only engines with matching pixels produce a benchmark time',async()=>{
  const {sunEngines}=fixture({sunGPU:{
    webgpu:()=>()=>[new Uint8Array(1)],webgl:()=>{throw Error('No GPU')}
  }});
  const results=await sunEngines.benchmark();
  assert.ok(Number.isFinite(results.js.ms));
  assert.ok(Number.isFinite(results.wasm.ms));
  assert.equal(results.webgpu.error,'Mismatch');
  assert.equal(results.webgl.error,'Unavailable');
});
