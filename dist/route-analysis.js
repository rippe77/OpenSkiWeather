'use strict';
// Horizontal chainage is continuous across track breaks. No edge, vertical
// change or terrain exposure is ever inferred between separate parts.
const routeAnalysis = (() => {
  const valid = Number.isFinite;
  function vertical(lines) {
    let up = 0, down = 0, low = Infinity, high = -Infinity, complete = true;
    for (const heights of lines) {
      let last;
      for (const h of heights) {
        if (valid(h)) {
          low = Math.min(low,h);
          high = Math.max(high,h);
          if (valid(last)) {
            up += Math.max(0, h-last);
            down += Math.max(0, last-h);
          }
        } else complete = false;
        last = h;
      }
    }
    complete &&= valid(low);
    return {low, high, complete, up: complete ? up : null, down: complete ? down : null};
  }

  function build(lines, heights, distance) {
    const raw = heights && vertical(heights);
    let length = 0;
    const sections = [];
    let vertices = 0;
    for (const [part,line] of lines.entries()) {
      const along = new Float64Array(line.length);
      for (let i=1; i<line.length; i++) along[i] = along[i-1] + distance(line[i-1],line[i]);
      const size = along.at(-1);
      if (!(size > 0)) continue;
      vertices += line.length;
      sections.push({line, along, size, offset:length, elevations: heights?.[part]});
      length += size;
    }
    if (!length) throw Error('This track has no measurable length.');
    if (sections.length > 256) throw Error('Split this file into smaller groups of tracks for analysis.');
    // Bound the amount of terrain and grid work even for a long GPS recording.
    const spacing = Math.max(10, length/360), samples = [];
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (const {line,along,size,offset,elevations} of sections) {
      const steps = Math.max(1,Math.ceil(size/spacing));
      const distances = new Set([0,size]);
      for (let j=1; j<steps; j++) distances.add(size*j/steps);
      // Preserve exact bends and peaks on sparse routes as well as regular samples.
      if (vertices<=360) for (const distance of along) distances.add(distance);
      let i = 1;
      for (const d of [...distances].sort((a,b)=>a-b)) {
        while (i<line.length-1 && (along[i]<d || along[i]===along[i-1])) i++;
        const fraction = (d-along[i-1]) / (along[i]-along[i-1] || 1);
        const mix = (a,b) => fraction===0 ? a : fraction===1 ? b : a+(b-a)*fraction;
        const lng = mix(line[i-1][0],line[i][0]), lat = mix(line[i-1][1],line[i][1]);
        const recorded = elevations ? mix(elevations[i-1],elevations[i]) : NaN;
        samples.push({lat,lng,d:offset+d,start:d===0,elevation:recorded});
        west = Math.min(west,lng);
        east = Math.max(east,lng);
        south = Math.min(south,lat);
        north = Math.max(north,lat);
      }
    }
    return {length,samples,bounds:[west,south,east,north],raw};
  }

  function terrain(profile, dem, pixel) {
    const positions = [];
    for (const p of profile.samples) {
      const [x,y] = pixel(dem,p);
      positions.push([x,y]);
      const col = Math.floor(x), row = Math.floor(y);
      if (col<0 || row<0 || col>=dem.size || row>=dem.rows) continue;
      const reading = terrainAt(dem.heights, col, row, dem.metres, dem.size, dem.rows);
      if (!valid(reading.elevation)) continue;
      p.angle = reading.angle;
      p.aspect = reading.aspect;
      if (profile.raw?.complete) continue;
      // Tiles store cell-centre heights. Interpolate within the mosaic,
      // including across tile edges, without replacing holes with zero.
      const a = Math.floor(x-.5), b = Math.floor(y-.5);
      const dx = x-.5-a, dy = y-.5-b;
      const blend = r => mountainSun.height(dem,a,r)*(1-dx)+mountainSun.height(dem,a+1,r)*dx;
      const h = blend(b)*(1-dy)+blend(b+1)*dy;
      p.ground = valid(h) ? h : reading.elevation;
    }
    if (!profile.raw?.complete && profile.samples.some(p=>valid(p.ground))) {
      profile.usesTerrain = true;
      for (const p of profile.samples) p.elevation = p.ground;
    }
    return positions;
  }

  function stats({samples, length, raw, usesTerrain}) {
    const lines = [];
    let steepest = -Infinity, steep = 0, sun = 0, slopeGaps = false, sunGaps = false;
    for (const [i,p] of samples.entries()) {
      if (p.start) lines.push([]);
      lines.at(-1).push(p.elevation);
      if (valid(p.angle)) steepest = Math.max(steepest,p.angle);
      else slopeGaps = true;
      if (!valid(p.sun)) sunGaps = true;
      if (p.start) continue;
      const prev = samples[i-1], span = p.d-prev.d;
      if (!sunGaps) sun += span*(p.sun+prev.sun)/2;
      if (!slopeGaps) {
        const min = Math.min(p.angle,prev.angle), max = Math.max(p.angle,prev.angle);
        if (min>30) steep += span;
        else if (max>30) steep += span*(max-30)/(max-min);
      }
    }
    const heights = raw && !usesTerrain ? raw : vertical(lines);
    return {...heights, steepest:slopeGaps ? null : steepest, steep:slopeGaps ? null : steep,
      sun:sunGaps ? null : sun/length};
  }
  // Match the closest position on an actual segment, not a resampled vertex.
  // Keep the distance along the track separate from the lateral offset.
  function along(lines,points,distance,radius=150) {
    const bins=new Map(), best=new Map();
    const cell=x=>Math.floor(x*100);
    const origin=lines[0][0][0];
    const longitude=x=>x+360*Math.round((origin-x)/360);
    for (const point of points) {
      const [x,y]=point.line[0];
      const key=cell(longitude(x))+','+cell(y);
      if (!bins.has(key)) bins.set(key,[]);
      bins.get(key).push(point);
    }
    let offset=0;
    for (const line of lines) for (let i=1;i<line.length;i++) {
      const a=line[i-1], b=line[i], length=distance(a,b);
      if (!(length>0)) continue;
      const cos=Math.max(.01,Math.cos((a[1]+b[1])*Math.PI/360));
      const dy=radius/111000, dx=dy/cos;
      const minX=cell(Math.min(a[0],b[0])-dx), maxX=cell(Math.max(a[0],b[0])+dx);
      const minY=cell(Math.min(a[1],b[1])-dy), maxY=cell(Math.max(a[1],b[1])+dy);
      const u=(b[0]-a[0])*cos, v=b[1]-a[1];
      function check(point) {
        const [x,y]=point.line[0];
        const d=((longitude(x)-a[0])*cos*u+(y-a[1])*v)/(u*u+v*v);
        const t=Math.max(0,Math.min(1,d));
        const gap=distance([a[0]+t*(b[0]-a[0]),a[1]+t*v],point.line[0]);
        if (gap<=radius && gap<(best.get(point)?.gap??Infinity))
          best.set(point,{point,d:offset+length*t,gap});
      }
      if ((maxX-minX+1)*(maxY-minY+1)>1000) points.forEach(check);
      else for (let x=minX;x<=maxX;x++) for (let y=minY;y<=maxY;y++)
        bins.get(x+','+y)?.forEach(check);
      offset+=length;
    }
    const result=[];
    for (const stop of [...best.values()].sort((a,b)=>a.d-b.d)) {
      // Adjacent services can have independent records for the same hut.
      const last=result.at(-1);
      if (last && last.point.label===stop.point.label && last.point.k===stop.point.k &&
          stop.d-last.d<30 && distance(last.point.line[0],stop.point.line[0])<25) continue;
      result.push(stop);
    }
    return result;
  }
  return {build,terrain,stats,along};
})();
