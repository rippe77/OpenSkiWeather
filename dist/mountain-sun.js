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
  // 0 shade, 1 lit, 2 night. Sample every near pixel, progressively more
  // coarsely at distance. Missing uphill terrain cannot imply direct light.
  function light(dem,x,y,sun) {
    if (sun.slope<=0) return 2;
    // Trace from the centre of the origin cell, independent of subpixel
    // offsets introduced by a pan or a different canvas resolution.
    x = Math.floor(x)+0.5;
    y = Math.floor(y)+0.5;
    const here = height(dem,x,y);
    if (!Number.isFinite(here)) return null;
    let gap = false;
    for (let step=1; step*dem.metres<=dem.range; step+=Math.max(1,step/55)) {
      const z = height(dem,x+step*sun.east,y+step*sun.south);
      if (!Number.isFinite(z)) gap = true;
      else if (z>here+sun.slope*step*dem.metres) return 0;
    }
    return gap ? null : 1;
  }
  function day({dem,x,y,stamp,ll,zone,h}) {
    const calendar = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const date = calendar.format(stamp*1000);
    let start = Math.floor(stamp/300)*300;
    while (calendar.format((start-300)*1000)===date) start-=300;
    let end = start, minutes = 0, missing = 0, adjusted = 0;
    const windows = [];
    while (calendar.format(end*1000)===date) {
      const t = end+150, sun = direction(t,ll);
      const state = light(dem,x,y,sun);
      if (state === null) missing+=5;
      if (state === 1) {
        minutes+=5;
        if (windows.at(-1)?.[1]===end) windows.at(-1)[1] += 300;
        else windows.push([end,end+300]);
        const i = h ? Math.floor((t-h.time[0])/3600) : -1;
        const cloud = h?.cloud_cover?.[i];
        if (!Number.isFinite(cloud) || cloud<0 || cloud>100 || t-h.time[i]>=3600) adjusted = null;
        else if (adjusted!=null) adjusted+=5*(1-cloud/100);
      }
      end+=300;
    }
    return {windows,start,end,minutes,missing,adjusted:missing ? null : adjusted};
  }
  function raster({dem,stamp,ll,bounds,cols,rows,positions}) {
    const rgba = new Uint8ClampedArray(cols*rows*4);
    const sun = direction(stamp,ll);
    const colours = [[45,57,116,205],[255,214,106,108],[21,30,66,200]];
    let gaps = 0, painted = 0;
    for (let i=0; i<cols*rows; i++) {
      const p = positions ? positions[i] : [
        bounds[0]+(i%cols)/(cols-1)*(bounds[2]-bounds[0]),
        bounds[1]+Math.floor(i/cols)/(rows-1)*(bounds[3]-bounds[1]),
      ];
      if (!p) continue;
      const code = light(dem,p[0]*dem.units-dem.left,p[1]*dem.units-dem.top,sun);
      if (code == null) gaps++;
      else { rgba.set(colours[code],4*i); painted++; }
    }
    return {rgba,gaps,painted};
  }
  return {day,direction,light,raster,height};
})();
