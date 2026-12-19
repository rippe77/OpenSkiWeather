'use strict';
// Pure calculations shared by the worker and the fallback. Only numbers
// for the displayed hour cross the thread boundary for a map frame.
function color(v, st, p) {
  let i = 1;
  while (i < st.length - 1 && v > st[i]) i++;
  let f = Math.max(0, Math.min(1, (v - st[i - 1]) / (st[i] - st[i - 1])));
  return p[i].map((c, j) => c * f + p[i - 1][j] * (1 - f));
}
// The worker and synchronous fallback share this packet format. A hole
// in the base grid invalidates its whole cell, unlike a missing column.
function fieldPacket({items,grid,styles,history,...rest}) {
  const size = history ? 1 : 4 + styles.length;
  const xy = new Float64Array(2*items.length);
  const values = new Float64Array(size*(items.length+grid.nodes.length));
  const present = new Uint8Array(grid.nodes.length);
  function put(i,data) {
    for (let k=0; k<size; k++) {
      const n = history ? data : data?.[k];
      values[i*size+k] = Number.isFinite(n) ? n : NaN;
    }
  }
  for (let i=0; i<items.length; i++) {
    xy[2*i] = items[i].x;
    xy[2*i+1] = items[i].y;
    put(i,items[i].data);
  }
  grid.nodes.forEach((data,i) => {
    present[i] = data != null;
    put(items.length+i,data);
  });
  return {...rest,grid:{...grid,nodes:undefined},styles,history,xy,values,present};
}

// Only one projection is retained. Compare the ordered coordinates and
// hole mask exactly, including refinements that don't change sample count.
let fieldMesh;
function fieldGeometry({grid,bounds,cols,rows,xy,present,dx,dy,view}) {
  const key = JSON.stringify([grid,bounds,cols,rows,dx,dy]);
  const same = (a,b) => a.length===b.length && a.every((v,i)=>v===b[i]);
  if (fieldMesh?.key===key && fieldMesh.positions===view?.positions &&
      same(xy,fieldMesh.xy) && same(present,fieldMesh.present)) return fieldMesh;
  const count = xy.length/2;
  const items = Array.from({length:count},(_,i)=>({x:xy[2*i],y:xy[2*i+1],data:i}));
  const nodes = Array.from(present,(valid,i)=>valid ? count+i : null);
  const mesh = gridDetail.triangulate(items,grid.bounds,dx,dy);
  const index = new Uint32Array(cols*rows*4);
  const weights = new Float64Array(index.length);
  const [west,north,east,south] = bounds;
  for (let i=0; i<cols*rows; i++) {
    const pos = view ? view.positions[i] : [
      west + (i%cols)/(cols-1)*(east-west), north + Math.floor(i/cols)/(rows-1)*(south-north),
    ];
    if (!pos || !inModelDomain(grid,...pos)) continue;
    const cell = mesh?.(...pos) || surfaceCell(grid,...pos,nodes);
    if (!cell) continue;
    let j = 4*i;
    for (let k=0; k<cell.weights.length; k++) {
      if (cell.weights[k] <= 1e-10) continue;
      index[j] = cell.neighbors[k];
      weights[j++] = cell.weights[k];
    }
  }
  return fieldMesh = {key,xy,present,positions:view?.positions,index,weights};
}

function rasterField(job) {
  const packet = job.xy ? job : fieldPacket(job);
  const {cols, rows, styles, animated, view, history, values} = packet;
  const previous = fieldMesh;
  const geometry = fieldGeometry(packet);
  const {index,weights} = geometry;
  const rgba = packet.spare?.rgba?.length===cols*rows*4
    ? packet.spare.rgba.fill(0) : new Uint8ClampedArray(cols*rows*4);
  const stride = 4 + styles.length;
  const length = animated ? cols*rows*stride : 0;
  const flow = (packet.spare?.flow?.length===length ? packet.spare.flow : new Float32Array(length)).fill(NaN);
  const available = styles.map(() => false);
  const size = history ? 1 : stride;
  function weighted(start,column) {
    let v = 0;
    for (let k=start; k<start+4 && weights[k]; k++)
      v += weights[k]*values[index[k]*size+(history ? 0 : column)];
    return v;
  }
  const mix = [0,0,0];
  for (let i=0; i<cols*rows; i++) {
    const cell = i*4;
    if (!weights[cell]) continue;
    if (animated) {
      const u = weighted(cell,0), v = weighted(cell,1);
      flow[i*stride] = view ? view.cb*u + view.sb*v : u;
      flow[i*stride+1] = view ? view.ct*(view.cb*v - view.sb*u) : v;
      flow[i*stride+2] = weighted(cell,2);
      flow[i*stride+3] = weighted(cell,3);
    }
    let amount = 0;
    mix[0] = mix[1] = mix[2] = 0;
    for (let j=0; j<styles.length; j++) {
      const value = weighted(cell,4+j);
      if (!Number.isFinite(value)) continue;
      if (animated) flow[i*stride+4+j] = value;
      available[j] = true;
      const {stops,palette,alpha,fade} = styles[j];
      const opacity = alpha * (fade ? Math.max(0, Math.min(1,value/stops[1])) : 1);
      let p = 1;
      while (p<stops.length-1 && value>stops[p]) p++;
      const f = Math.max(0,Math.min(1,(value-stops[p-1])/(stops[p]-stops[p-1])));
      for (let k=0; k<3; k++) {
        const c = palette[p][k]*f + palette[p-1][k]*(1-f);
        mix[k] = mix[k]*(1-opacity) + c*opacity;
      }
      amount = amount*(1-opacity) + opacity;
    }
    if (!amount) continue;
    for (let k=0; k<3; k++) rgba[4*i+k] = mix[k]/amount;
    rgba[4*i+3] = amount*255;
  }
  return {rgba, available, flow, stride, reused:previous===geometry};
}

function analyseMountain(kind, job) {
  switch (kind) {
    case 'field': return rasterField(job);
    case 'snow': return snowHistory(job);
    case 'models': return compareSnow(job);
    case 'day': return mountainSun.day(job);
    case 'routeSun': {
      const {dem,positions,ll,stamp,zone} = job;
      return {hours: positions.map(([x,y]) =>
        mountainSun.exposureAt({dem,x,y,ll,stamp,zone,fullDay:true}))};
    }
    case 'shade': return mountainSun.raster(job);
    default: throw Error('Unknown analysis');
  }
}

function snowHistory({h,stamp}) {
  const end = h ? sampleAt({hourly:h},stamp) : -1;
  const report = snowReport(h,end);
  const blocks = [];
  if (end < 0) return {report,blocks};
  for (let i=end-71; i<=end; i+=6) {
    const t = h.time[end] - (end-i)*3600;
    const valid = i>=0 && h.time.slice(i,i+6).every((time,j)=>time===t+j*3600);
    const sum = key => valid ? total(h[key],i,6) : null;
    const peak = key => sum(key) == null ? null : Math.max(...h[key].slice(i,i+6));
    const rain = sum('rain'), showers = sum('showers');
    blocks.push({t:t+5*3600, snow:sum('snowfall'), rain:rain==null || showers==null ? null : rain+showers,
      temp:peak('temperature_2m'),wind:peak('wind_speed_10m')});
  }
  return {report,blocks};
}

// Precipitation is stamped at the end of the preceding hour. Never include
// the hour before the selection, or promote a short run to a 48 h total.
function compareSnow({h,models,stamp}) {
  const i = h.time.indexOf(stamp+3600);
  const valid = i>=0 && i+48<=h.time.length &&
    h.time.slice(i,i+48).every((t,j)=>t===stamp+(j+1)*3600);
  return models.map(id => {
    const values = h['snowfall_'+id] || (models.length===1 && h.snowfall);
    if (!valid || !values || values.length < i+48) return null;
    let sum = 0;
    for (let j=i; j<i+48; j++) {
      if (!Number.isFinite(values[j]) || values[j]<0) return null;
      sum += values[j];
    }
    return sum;
  });
}
