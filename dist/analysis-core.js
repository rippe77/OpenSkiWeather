'use strict';
// Pure calculations shared by the worker and the fallback. Only numbers
// for the displayed hour cross the thread boundary for a map frame.
function color(v, st, p) {
  let i = 1;
  while (i < st.length - 1 && v > st[i]) i++;
  let f = Math.max(0, Math.min(1, (v - st[i - 1]) / (st[i] - st[i - 1])));
  return p[i].map((c, j) => c * f + p[i - 1][j] * (1 - f));
}
function rasterField({grid, bounds, cols, rows, items, dx, dy, styles, animated, view, history}) {
  const mesh = gridDetail.triangulate(items, grid.bounds, dx, dy);
  const rgba = new Uint8ClampedArray(cols*rows*4);
  const stride = 4 + styles.length;
  const flow = new Float32Array(animated ? cols*rows*stride : 0).fill(NaN);
  const available = styles.map(() => false);
  const [west,north,east,south] = bounds;
  function weighted(cell, column) {
    let v = 0;
    for (let k=0; k<cell.weights.length; k++) {
      const w = cell.weights[k];
      if (w <= 1e-10) continue;
      const n = history ? cell.neighbors[k] : cell.neighbors[k][column];
      if (!Number.isFinite(n)) return NaN;
      v += w*n;
    }
    return v;
  }
  for (let i=0; i<cols*rows; i++) {
    const pos = view ? view.positions[i] : [
      west + (i%cols)/(cols-1)*(east-west), north + Math.floor(i/cols)/(rows-1)*(south-north),
    ];
    if (!pos || !inModelDomain(grid,...pos)) continue;
    const cell = mesh?.(...pos) || surfaceCell(grid,...pos);
    if (!cell) continue;
    if (animated) {
      const u = weighted(cell,0), v = weighted(cell,1);
      flow[i*stride] = view ? view.cb*u + view.sb*v : u;
      flow[i*stride+1] = view ? view.ct*(view.cb*v - view.sb*u) : v;
      flow[i*stride+2] = weighted(cell,2);
      flow[i*stride+3] = weighted(cell,3);
    }
    let amount = 0;
    const mix = [0,0,0];
    for (let j=0; j<styles.length; j++) {
      const value = weighted(cell,4+j);
      if (!Number.isFinite(value)) continue;
      if (animated) flow[i*stride+4+j] = value;
      available[j] = true;
      const {stops,palette,alpha,fade} = styles[j];
      const opacity = alpha * (fade ? Math.max(0, Math.min(1,value/stops[1])) : 1);
      const c = color(value,stops,palette);
      for (let k=0; k<3; k++) mix[k] = mix[k]*(1-opacity) + c[k]*opacity;
      amount = amount*(1-opacity) + opacity;
    }
    if (!amount) continue;
    for (let k=0; k<3; k++) rgba[4*i+k] = mix[k]/amount;
    rgba[4*i+3] = amount*255;
  }
  return {rgba, available, flow, stride};
}

function analyseMountain(kind, job) {
  switch (kind) {
    case 'field': return rasterField(job);
    case 'snow': return snowHistory(job);
    case 'models': return compareSnow(job);
    case 'day': return mountainSun.day(job);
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
