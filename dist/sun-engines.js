'use strict';
// A batch is one grid and one or more solar directions. The Worker owns
// all acceleration state. Never retain device objects on the UI thread.
const sunEngines = (() => {
  const unknown = 255;
  // Flatten the interior so a trace only needs a signed linear offset.
  // At saved area edges keep the exact row/column and gap checks.
  function batch(dem,{pixels,paths}) {
    const n = pixels.length, width = dem.size, height = dem.rows || width;
    const edge = [], indices = pixels.slice();
    let left=0, right=0, top=0, bottom=0;
    const rays = paths.map(path => {
      const offsets = new Int32Array(path.length/3), rises = new Float64Array(offsets.length);
      for (let j=0; j<offsets.length; j++) {
        const x=path[3*j], y=path[3*j+1];
        left=Math.max(left,-x);
        right=Math.max(right,x);
        top=Math.max(top,-y);
        bottom=Math.max(bottom,y);
        offsets[j]=y*width+x;
        rises[j]=path[3*j+2];
      }
      return {offsets,rises};
    });
    for (let i=0;i<n;i++) {
      const p=pixels[i];
      if (p<0) continue;
      const x=p%width, y=Math.floor(p/width);
      if (x<left || x>=width-right || y<top || y>=height-bottom) {
        indices[i]=-1;
        edge.push(i);
      }
    }
    return {dem,indices,rays,edge,n};
  }
  function javascript({dem,indices,rays,n}) {
    const z=dem.heights;
    return rays.map(({offsets,rises})=>{
      const out=new Uint8Array(n);
      for (let i=0;i<n;i++) {
        const p=indices[i];
        if (p<0) {out[i]=unknown;continue;}
        const base=z[p];
        let value=1;
        for (let j=0;j<offsets.length;j++) {
          const elevation=z[p+offsets[j]];
          if (elevation>base+rises[j]) {value=0;break;}
          if (!Number.isFinite(elevation)) value=unknown;
        }
        out[i]=value;
      }
      return out;
    });
  }
  async function wasm() {
    const response=await fetch('sun.wasm?v=30');
    if (!response.ok) throw Error('WASM unavailable');
    const {instance}=await WebAssembly.instantiate(await response.arrayBuffer());
    const {memory,scan}=instance.exports;
    let last;
    return ({dem,indices,rays,n})=>{
      const pixels=dem.heights.byteLength, output=pixels+indices.byteLength;
      const start=Math.ceil((output+n)/8)*8;
      const length=Math.max(...rays.map(r=>r.offsets.length));
      const extra=start+16*length-memory.buffer.byteLength;
      if (extra>0) memory.grow(Math.ceil(extra/65536));
      const bytes=memory.buffer;
      if (last!==dem) {
        new Float32Array(bytes,0,dem.heights.length).set(dem.heights);
        last=dem;
      }
      new Int32Array(bytes,pixels,n).set(indices);
      const offsets=new Int32Array(bytes,start,4*length);
      const rises=new Float64Array(bytes,start,2*length);
      return rays.map(ray=>{
        const count=ray.offsets.length;
        for (let i=0;i<count;i++) {
          offsets[4*i]=4*ray.offsets[i];
          rises[2*i+1]=ray.rises[i];
        }
        scan(pixels,output,start,start+16*count,n);
        return new Uint8Array(bytes,output,n).slice();
      });
    };
  }
  // Terrarium cells are exact multiples of 1/256 m. Integer comparisons
  // preserve the strict horizon test on GPUs without double precision.
  function terrain(dem) {
    return Int32Array.from(dem.heights,z=>Number.isFinite(z) ? Math.round(z*256) : -2147483648);
  }
  function directions(rays) {
    // Each header holds a half-open range of (offset,rise) pairs.
    const out=new Int32Array(2*(rays.length+rays.reduce((n,r)=>n+r.offsets.length,0)));
    let next=rays.length;
    rays.forEach(({offsets,rises},j)=>{
      out[2*j]=next;
      for (let i=0;i<offsets.length;i++,next++) {
        out[2*next]=offsets[i];
        out[2*next+1]=Math.min(1<<26,Math.floor(rises[i]*256));
      }
      out[2*j+1]=next;
    });
    return out;
  }
  function unpack(raw,n,count,stride) {
    return Array.from({length:count},(_,j)=>raw.slice(j*stride,j*stride+n));
  }
  const makers={js:()=>javascript,wasm,webgpu:()=>sunGPU.webgpu(terrain,directions,unpack),
    webgl:()=>sunGPU.webgl(terrain,directions,unpack)};
  const initialized=new Map();
  function deadline(promise,ms) {
    let timer;
    return Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Engine timeout')),ms);
    })]).finally(()=>clearTimeout(timer));
  }
  async function run(name,dem,plan) {
    if (!plan.pixels.length || plan.paths.some(p=>!p.length)) return javascript(batch(dem,plan));
    if (!initialized.has(name)) initialized.set(name,deadline(Promise.resolve().then(makers[name]),4000));
    const engine=await initialized.get(name);
    const input=batch(dem,plan);
    const result=await deadline(Promise.resolve(engine(input)),4000);
    for (let j=0;j<result.length;j++) {
      for (const i of input.edge) {
        const p=plan.pixels[i];
        result[j][i]=mountainSun.trace(dem,p%dem.size,Math.floor(p/dem.size),plan.paths[j]) ?? unknown;
      }
    }
    return result;
  }
  const failed=new Set();
  const shadows=new WeakMap();
  function shadowCache(dem,pixels) {
    let cache=shadows.get(dem);
    if (cache?.pixels.length!==pixels.length || pixels.some((p,i)=>p!==cache.pixels[i])) {
      cache={pixels,hours:new Map()};
      shadows.set(dem,cache);
    }
    return cache.hours;
  }
  async function render(job) {
    const plan=mountainSun.prepare(job);
    let engine='cached';
    for (const task of Object.values(plan)) {
      if (!task.paths.length) continue;
      const hours=task===plan.shade ? shadowCache(job.dem,task.pixels) : null;
      const key=[job.stamp,...job.ll].join('/');
      if (hours?.has(key)) {
        task.codes=hours.get(key);
        continue;
      }
      for (const name of new Set([...(job.engines || ['wasm']),'js'])) {
        if (!Object.hasOwn(makers,name) || failed.has(name)) continue;
        try {
          task.codes=await run(name,job.dem,task);
          engine=name;
          break;
        } catch { failed.add(name); }
      }
      if (!task.codes) engine='js';
      else if (hours) {
        if (hours.size>=12) hours.delete(hours.keys().next().value);
        hours.set(key,task.codes);
      }
    }
    return {...mountainSun.raster(job,plan),engine};
  }
  // Use a deterministic Terrarium-height fixture. Benchmark cold views
  // after shader / module compilation, including upload and readback.
  async function benchmark(progress=()=>{}) {
    const size=448, dem={size,rows:size,metres:50,range:5000,heights:new Float32Array(size*size)};
    for (let i=0;i<dem.heights.length;i++) {
      const x=i%size,y=Math.floor(i/size);
      dem.heights[i]=x===166 && y<210 ? NaN :
        Math.round((1800+320*Math.sin(x/34+y/60)+170*Math.cos(y/15)+65*Math.sin(x/6))*256)/256;
    }
    const pixels=Int32Array.from({length:96*60},(_,i)=>(104+4*Math.floor(i/96))*size+112+2*(i%96));
    pixels[0]=-1;
    for (let i=1;i<pixels.length;i++) if (!Number.isFinite(dem.heights[pixels[i]])) pixels[i]=-2;
    const paths=Array.from({length:20},(_,i)=>mountainSun.ray(dem,
      mountainSun.direction(Date.UTC(2026,3,1,7)/1000+i*1800,[46,7])));
    const fixture={pixels,paths};
    const expected=paths.map(path=>Uint8Array.from(pixels,p=>p<0 ? unknown :
      mountainSun.trace(dem,p%size,Math.floor(p/size),path) ?? unknown));
    const results={};
    for (const name of ['js','wasm','webgpu','webgl']) {
      progress(name);
      try {
        const states=await run(name,dem,fixture);
        if (expected.some((row,j)=>row.some((v,i)=>v!==states[j][i]))) {
          results[name]={error:'Mismatch'};
          continue;
        }
        const times=[];
        for (let i=0;i<3;i++) {
          const start=performance.now();
          await run(name,{...dem},fixture);
          times.push(performance.now()-start);
        }
        results[name]={ms:times.sort((a,b)=>a-b)[1]};
      } catch {
        results[name]={error:'Unavailable'};
      }
    }
    return results;
  }
  return {run,render,benchmark};
})();
