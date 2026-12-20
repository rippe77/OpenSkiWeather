'use strict';
// The overview is a complete, usable area. Higher levels are independent
// batches, smallest zoom first. Never allocate a whole high-zoom rectangle.
const areaLevels = (() => {
  function range(bounds,z) {
    const n=2**z, [w,t,e,b]=bounds;
    const x=Math.floor(w*n), y=Math.floor(t*n);
    const width=Math.ceil(e*n)-x, height=Math.ceil(b*n)-y;
    return {count:width*height,at:i=>({x:x+i%width,y:y+Math.floor(i/width),z})};
  }
  function levels(area,kind,base,limit,bytes) {
    const rows=[];
    for (let z=base+1;z<=Math.min(area.zoom,limit);z++) {
      const {count}=range(area.bounds,z);
      rows.push({kind,z,count,done:0,estimate:count*bytes});
    }
    return rows;
  }
  function plan(area,options) {
    const rows=levels(area,'terrain',area.z,area.demZoom,85000);
    if (options.scene) rows.push(...levels(area,'savedImage',area.z,14,42000));
    for (const id of options.local || []) rows.push(...areaLocal.plan(area,id).levels);
    return rows.sort((a,b)=>a.z-b.z);
  }
  const bytes=rows=>rows.reduce((n,r)=>n+r.estimate*(r.count-r.done)/r.count,0);
  const pending=rows=>rows?.some(r=>r.done<r.count);
  const title=key=>key==='terrain'?'Terrain':key==='savedImage'?'Sentinel-2':topoMaps.get(key).title;
  function report(rows=[]) {
    const out=[];
    for (const kind of new Set(rows.map(r=>r.kind))) {
      const group=rows.filter(r=>r.kind===kind);
      let count=0,done=0;
      for (const r of group) { count+=r.count; done+=r.done; }
      const zoom='z'+group[0].z+(group.length>1?'–'+group.at(-1).z:'');
      out.push([title(kind)+' '+zoom,done+'/'+count+' tiles',count!==done || group.some(r=>r.partial)]);
    }
    return out;
  }
  function max(pack,kind) {
    let z=pack.area.z;
    for (const row of pack.levels || []) if (row.done && (!kind || row.kind===kind)) z=Math.max(z,row.z);
    if (!kind && pack.area.zoom) for (const layer of Object.values(pack.maps?.local || {})) z=Math.max(z,layer.z);
    return z;
  }
  async function source(pack,row,grid,signal) {
    const {area,maps}=pack;
    if (row.kind==='terrain') return {async read(tile) {
      const gsi=[];
      const blob=await fetchTerrain(tile,signal,gsi);
      return {blob,gsi:!!gsi.length};
    }};
    if (row.kind==='savedImage') {
      const pass=maps?.image?.pass;
      if (!pass) throw Error('Update the area to obtain an image first.');
      const [w,n,e,s]=area.bounds;
      const frame=await scenes.forArea('current',coords((w+e)/2,(n+s)/2),signal,pass);
      if (frame?.pass!==pass) throw Error('Saved satellite pass unavailable.');
      return {async read(tile) {
        const {pixels}=await scenes.render(frame,tile,signal);
        const [valid,total]=areaMaps.coverage(tile,area.bounds,pixels);
        if (!valid) return null;
        return {blob:await areaMaps.encode(pixels),partial:valid<total};
      }};
    }
    return areaLocal.reader(row.kind,grid,area.bounds,signal);
  }
  async function download(pack,signal,progress,status) {
    const rows=pack.levels;
    const paused=new Set();
    progress.max=rows.reduce((n,r)=>n+r.count,0);
    progress.value=rows.reduce((n,r)=>n+r.done,0);
    for (const row of rows) {
      if (row.done===row.count || paused.has(row.kind)) continue;
      const grid=range(pack.area.bounds,row.z),resume=row.done>0;
      let reader,errors=0;
      try {
        signal.throwIfAborted();
        try { reader=await source(pack,row,grid,signal); }
        catch { signal.throwIfAborted(); paused.add(row.kind); continue; }
        for (let i=0;i<grid.count && errors<4;i+=16) {
          signal.throwIfAborted();
          const batch=Array.from({length:Math.min(16,grid.count-i)},(_,k)=>grid.at(i+k));
          const missing=resume ? await deviceStore.missing(pack.id,row.kind,batch) : batch;
          const ready=[];
          async function next() {
            while (missing.length && !signal.aborted && errors<4) {
              const tile=missing.shift();
              status.textContent='Saving '+title(row.kind)+' · z'+row.z+' · '+(row.done+ready.length+1)+'/'+grid.count+' tiles…';
              try {
                const item=await reader.read(tile);
                if (item) ready.push({...item,tile});
                if (errors<4) errors=0;
              } catch { errors++; }
            }
          }
          // Limit terrain and image processing to two tiles. Swiss archive
          // workers and each individual local map have one active reader.
          if (row.kind==='terrain' || row.kind==='savedImage') await Promise.all([next(),next()]);
          else await next();
          if (ready.length) {
            const done=await deviceStore.saveDetails(pack.id,row,ready);
            progress.value+=done-row.done;
            row.done=done;
          }
          signal.throwIfAborted();
          if (!navigator.onLine) throw Error('Connection lost.');
        }
        if (errors>=4) paused.add(row.kind);
      } finally { reader?.close?.(); }
    }
  }
  return {range,levels,plan,bytes,pending,report,max,download};
})();
