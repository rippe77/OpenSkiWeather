'use strict';
importScripts('terrain.js?v=60');

let moduleTask;
async function contourEngine() {
  const request = await fetch('contours.wasm?v=50');
  if (!request.ok) throw Error('Contours unavailable');
  const {instance} = await WebAssembly.instantiate(await request.arrayBuffer());
  const {memory,run} = instance.exports;
  const input = new Float32Array(memory.buffer,0,65536);
  const output = new Uint8ClampedArray(memory.buffer,262144,262144);
  const scale = new Float64Array(memory.buffer,524288,256);
  return (z,coords) => {
    input.set(z);
    for (let y=0; y<256; y++) scale[y]=pixelWidth(coords,y);
    run(contourStep(coords.z));
    return output.slice();
  };
}

// Include both copies and reject even a single differing byte. The daylight
// ranking is independent, as these kernels have different memory costs.
async function benchmarkContours() {
  const coords = {y:2916,z:13};
  const z = Float32Array.from({length:65536},(_,i) =>
    i%569===0 ? NaN : Math.round(9000*Math.sin(i/61)+300*Math.cos(i/73))/16);
  const wasm = await (moduleTask ??= contourEngine());
  const js = () => terrainRaster(z,coords,'contours');
  const ref = js(), actual = wasm(z,coords);
  if (!ref.every((v,i)=>actual[i]===v)) throw Error('Mismatch');
  const times = {js:[],wasm:[]};
  for (let i=0; i<5; i++) {
    for (const name of i%2 ? ['wasm','js'] : ['js','wasm']) {
      const start = performance.now();
      for (let k=0; k<3; k++) name==='js' ? js() : wasm(z,coords);
      if (i) times[name].push((performance.now()-start)/3);
    }
  }
  const median = a => a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
  const a = median(times.js), b = median(times.wasm);
  return {js:a,wasm:b,engine:b<a*0.9 ? 'wasm' : 'js'};
}

// The page issues one job at a time. Share gradients only for the exact
// decoded elevation buffer, zoom and row, never across DEM replacements.
const gradients = new Map();
self.onmessage = async ({data:{id,heights,coords,kind,engine}}) => {
  try {
    if (kind==='benchmark') {
      self.postMessage(await benchmarkContours());
      return;
    }
    const start = performance.now();
    let rgba;
    if (kind==='contours' && engine==='wasm') {
      try { rgba = (await (moduleTask ??= contourEngine()))(heights,coords); } catch {}
    }
    const used = rgba ? 'wasm' : 'js';
    if (!rgba) {
      let pair = gradients.get(id);
      if (!pair) {
        pair = {x:new Float64Array(65536),y:new Float64Array(65536)};
        if (gradients.size>=6) gradients.delete(gradients.keys().next().value);
        gradients.set(id,pair);
      }
      rgba = terrainRaster(heights,coords,kind,pair);
    }
    self.postMessage({rgba,engine:used,compute:performance.now()-start},[rgba.buffer]);
  } catch { self.postMessage({failed:true}); }
};
