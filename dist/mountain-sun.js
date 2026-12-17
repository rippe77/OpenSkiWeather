'use strict';
// Approximate solar direction from the equation of time and solar
// declination (NOAA fractional-year equations). No refraction or tree cover.
const mountainSun = (() => {
  const rad = Math.PI/180;
  function direction(stamp, [lat,lon]) {
    const d = new Date(stamp*1000), year = d.getUTCFullYear();
    const start = Date.UTC(year,0,1)/1000;
    const g = 2*Math.PI*(stamp-start-43200)/(Date.UTC(year+1,0,1)/1000-start);
    const eq = 229.18*(0.000075+0.001868*Math.cos(g)-0.032077*Math.sin(g)
      -0.014615*Math.cos(2*g)-0.040849*Math.sin(2*g));
    const decl = 0.006918-0.399912*Math.cos(g)+0.070257*Math.sin(g)
      -0.006758*Math.cos(2*g)+0.000907*Math.sin(2*g)-0.002697*Math.cos(3*g)+0.00148*Math.sin(3*g);
    const angle = ((stamp%86400)/240+eq/4+lon-180)*rad;
    const east = -Math.cos(decl)*Math.sin(angle);
    const south = Math.sin(lat*rad)*Math.cos(decl)*Math.cos(angle)-Math.cos(lat*rad)*Math.sin(decl);
    const up = Math.sin(lat*rad)*Math.sin(decl)+Math.cos(lat*rad)*Math.cos(decl)*Math.cos(angle);
    const length = Math.max(1e-10, Math.hypot(east,south));
    return {east:east/length,south:south/length,slope:up/length};
  }
  function height(dem,x,y) {
    x = Math.floor(x);
    y = Math.floor(y);
    if (x<0 || y<0 || x>=dem.size || y>=(dem.rows || dem.size)) return NaN;
    return dem.heights[y*dem.size+x];
  }
  // Every cell traces the same offsets from its centre. Compute them
  // once per solar direction, sampling more coarsely in the distance.
  function ray(dem,sun) {
    if (sun.slope<=0) return null;
    const path = [];
    for (let step=1; step*dem.metres<=dem.range; step+=Math.max(1,step/55)) {
      path.push(Math.floor(0.5+step*sun.east),Math.floor(0.5+step*sun.south),sun.slope*step*dem.metres);
    }
    return path;
  }
  // 0 shade, 1 lit, 2 night. Missing uphill terrain cannot imply direct light.
  function trace(dem,x,y,path) {
    if (!path) return 2;
    const here = height(dem,x,y);
    if (!Number.isFinite(here)) return null;
    let gap = false;
    const width = dem.size, rows = dem.rows || width;
    for (let i=0; i<path.length; i+=3) {
      const u = x+path[i], v = y+path[i+1];
      const z = u<0 || v<0 || u>=width || v>=rows ? NaN : dem.heights[v*width+u];
      if (!Number.isFinite(z)) gap = true;
      else if (z>here+path[i+2]) return 0;
    }
    return gap ? null : 1;
  }
  function light(dem,x,y,sun) {
    return trace(dem,Math.floor(x),Math.floor(y),ray(dem,sun));
  }
  // A point horizon is independent of forecast clouds and solar height.
  // Reuse only identical sequences of DEM cells, with no angle rounding.
  const horizons = new WeakMap();
  function horizonLight(dem,x,y,sun) {
    if (sun.slope<=0) return 2;
    x=Math.floor(x);
    y=Math.floor(y);
    const here=height(dem,x,y);
    if (!Number.isFinite(here)) return null;
    let cache=horizons.get(dem);
    if (cache?.x!==x || cache?.y!==y) {
      cache={x,y,angles:new Map()};
      horizons.set(dem,cache);
    }
    const path=ray(dem,{...sun,slope:1});
    let key='';
    for (let j=0;j<path.length;j+=3) key+=String.fromCharCode(path[j],path[j+1]);
    let horizon=cache.angles.get(key);
    if (!horizon) {
      let slope=-Infinity, gap=false;
      for (let j=0;j<path.length;j+=3) {
        const z=height(dem,x+path[j],y+path[j+1]);
        if (Number.isFinite(z)) slope=Math.max(slope,(z-here)/path[j+2]);
        else gap=true;
      }
      horizon={slope,gap};
      if (cache.angles.size>=768) cache.angles.delete(cache.angles.keys().next().value);
      cache.angles.set(key,horizon);
    }
    return horizon.slope>sun.slope ? 0 : horizon.gap ? null : 1;
  }
  let lastDay;
  function dayBounds(stamp,zone) {
    if (lastDay && lastDay.zone===zone && stamp>=lastDay.start && stamp<lastDay.end) return lastDay;
    const calendar = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const date = calendar.format(stamp*1000);
    let start = Math.floor(stamp/300)*300;
    while (calendar.format((start-300)*1000)===date) start-=300;
    let end = start;
    while (calendar.format(end*1000)===date) end+=300;
    lastDay = {start,end,zone};
    return lastDay;
  }
  function day({dem,x,y,stamp,ll,zone,h}) {
    const {start,end} = dayBounds(stamp,zone);
    let minutes = 0, missing = 0, adjusted = 0;
    const windows = [];
    for (let from=start; from<end; from+=300) {
      const t = from+150, sun = direction(t,ll);
      const state = horizonLight(dem,x,y,sun);
      if (state === null) missing+=5;
      if (state === 1) {
        minutes+=5;
        if (windows.at(-1)?.[1]===from) windows.at(-1)[1] += 300;
        else windows.push([from,from+300]);
        const i = h ? Math.floor((t-h.time[0])/3600) : -1;
        const cloud = h?.cloud_cover?.[i];
        if (!Number.isFinite(cloud) || cloud<0 || cloud>100 || t-h.time[i]>=3600) adjusted = null;
        else if (adjusted!=null) adjusted+=5*(1-cloud/100);
      }
    }
    return {windows,start,end,minutes,missing,adjusted:missing ? null : adjusted};
  }
  // One local day per terrain mosaic. Count completed 15-minute intervals
  // using their midpoints. A repeated hour is two distinct sets of samples.
  const schedules = new WeakMap(), interval = 900, unknown = 255;
  function schedule(dem,ll,stamp,zone,fullDay) {
    const {start,end} = dayBounds(stamp,zone);
    const key = [start,end,...ll].join('/');
    let data = schedules.get(dem);
    if (data?.key!==key) {
      const rays = [];
      for (let t=start+interval/2; t<end; t+=interval) rays.push(ray(dem,direction(t,ll)));
      data = {key,rays};
      schedules.set(dem,data);
    }
    return {data,limit:fullDay ? data.rays.length : Math.floor((stamp-start)/interval)};
  }
  function exposureAt({dem,x,y,ll,stamp,zone,fullDay}) {
    x = Math.floor(x);
    y = Math.floor(y);
    if (!Number.isFinite(height(dem,x,y))) return null;
    const {data,limit} = schedule(dem,ll,stamp,zone,fullDay);
    let count = 0;
    for (let t=0; t<limit; t++) {
      const code = trace(dem,x,y,data.rays[t]);
      if (code==null) return null;
      if (code===1) count++;
    }
    return count/4;
  }
  function cells(dem,bounds,positions,cols,rows) {
    // Negative indices distinguish sky in 3D (-1) and terrain gaps (-2).
    const indices = new Int32Array(cols*rows);
    for (let i=0; i<indices.length; i++) {
      const p = positions?.[i];
      if (positions && !p) { indices[i] = -1; continue; }
      const u = p ? p[0] : bounds[0]+(i%cols)/(cols-1)*(bounds[2]-bounds[0]);
      const v = p ? p[1] : bounds[1]+Math.floor(i/cols)/(rows-1)*(bounds[3]-bounds[1]);
      const x = Math.floor(u*dem.units-dem.left), y = Math.floor(v*dem.units-dem.top);
      indices[i] = Number.isFinite(height(dem,x,y)) ? y*dem.size+x : -2;
    }
    return indices;
  }
  function prepareExposure({dem,ll,stamp,bounds,positions,exposure:{cols,rows,zone,fullDay}}) {
    const {data,limit} = schedule(dem,ll,stamp,zone,fullDay);
    const pixels = cells(dem,bounds,positions,cols,rows);
    const n = pixels.length;
    // A changed 3D camera can project different cells onto the same bounds.
    // Store cumulative counts only up to the latest hour requested so far.
    if (data.pixels?.length!==n || pixels.some((p,i)=>p!==data.pixels[i])) {
      data.pixels = pixels;
      data.counts = [new Uint8Array(n)];
    }
    const paths = data.rays.slice(data.counts.length-1,limit).filter(Boolean);
    return {pixels,paths,data,limit};
  }
  // The synchronous path and worker use the same projections, schedules
  // and cumulative totals. Only daylight visibility is interchangeable.
  function prepare(job) {
    const {dem,stamp,ll,bounds,cols,rows,positions,shade=true,exposure} = job;
    const plan = {};
    if (exposure) plan.exposure = prepareExposure(job);
    if (shade) {
      const path = ray(dem,direction(stamp,ll));
      plan.shade = {pixels:cells(dem,bounds,positions,cols,rows),paths:path ? [path] : []};
    }
    return plan;
  }
  function exposureRaster(dem,{cols,rows,stops,palette},{pixels,data,limit,codes}) {
    const n = pixels.length, {counts,rays} = data;
    let slice = 0;
    while (counts.length<=limit) {
      const path = rays[counts.length-1], prev = counts.at(-1);
      if (!path) { counts.push(prev); continue; }
      const next = new Uint8Array(n);
      const states = codes?.[slice++];
      for (let i=0; i<n; i++) {
        const p = pixels[i];
        if (p<0 || prev[i]===unknown) { next[i] = unknown; continue; }
        const code = states ? states[i] : trace(dem,p%dem.size,Math.floor(p/dem.size),path);
        next[i] = code==null || code===unknown ? unknown : prev[i]+code;
      }
      counts.push(next);
    }
    const colours = Array.from({length:limit+1},(_,i)=>[...color(i/4,stops,palette),255]);
    const rgba = new Uint8ClampedArray(n*4);
    let gaps = 0, painted = 0;
    for (let i=0; i<n; i++) {
      if (pixels[i]===-1) continue;
      const value = counts[limit][i];
      if (pixels[i]===-2 || value===unknown) gaps++;
      else { rgba.set(colours[value],4*i); painted++; }
    }
    return {rgba,cols,rows,gaps,painted};
  }
  function raster(job,plan=prepare(job)) {
    const {dem,cols,rows,exposure} = job;
    const result = {};
    if (exposure) result.exposure = exposureRaster(dem,exposure,plan.exposure);
    if (!plan.shade) return result;
    const rgba = new Uint8ClampedArray(cols*rows*4);
    const {pixels,paths:[path],codes} = plan.shade;
    const colours = [[22,44,89,255],[0,0,0,0],[12,22,47,96]];
    let gaps = 0, painted = 0;
    for (let i=0; i<pixels.length; i++) {
      const p = pixels[i];
      if (p===-1) continue;
      const code = !path ? 2 : p<0 ? null : codes ? codes[0][i] : trace(dem,p%dem.size,Math.floor(p/dem.size),path);
      if (code == null || code===unknown) gaps++;
      else { rgba.set(colours[code],4*i); painted++; }
    }
    return {...result,rgba,cols,rows,gaps,painted,night:!path};
  }
  return {day,direction,light,raster,height,exposureAt,prepare,trace,ray};
})();
