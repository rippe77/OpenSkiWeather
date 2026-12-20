'use strict';
// Personal, on-demand snapshots. Keep the requested map scale separate from
// the elevation grid, with a bounded overview and streamed detail.
const areaLocal = (() => {
  const sources=topoMaps.entries.filter(([,style])=>style.country);
  function available(area) {
    if (!area) return [];
    const box=skiData.extent(area.bounds);
    return sources.filter(([,m])=>{
      const [w,s,e,n]=m.bounds;
      return w<box[2] && e>box[0] && s<box[3] && n>box[1] &&
        regionalBulletins.intersects(m.country,box,m.area);
    });
  }
  // Approximate stored KiB per 256 px tile, including the locally rendered
  // PNGs for MML and Swiss Winter. Actual sizes vary with map content.
  const tileKiB={finland:80,mapant:48,norway:112,noraster:124,japan:68,france:92,
    austria:88,suedtirol:20,canada:44,usgs:28,spain:24,swissTopo:36,swiss:24,swisswinter:180};
  function plan(area,id) {
    const m=topoMaps.get(id);
    if (!m?.country) throw Error('Unknown local map');
    // Kartverket's z12+ services include separately licensed Geovekst data.
    const max=m.country==='NO' ? 11 : m.max;
    const min=m.min || 0;
    let z=Math.max(min,Math.min(max,area.zoom ? area.z : area.z+(area.detail<0?0:area.detail>0?2:1)));
    const [w,n,e,s]=area.bounds;
    function extent() {
      const t=2**z;
      return [Math.floor(w*t),Math.floor(n*t),Math.ceil(e*t),Math.ceil(s*t)];
    }
    let [x0,y0,x1,y1]=extent();
    while (z>min && (x1-x0)*(y1-y0)>144) {
      z--;
      [x0,y0,x1,y1]=extent();
    }
    if ((x1-x0)*(y1-y0)>400) throw Error('Local map too large');
    const tiles=[];
    for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++) tiles.push({z,x,y});
    const unit=(tileKiB[id] || 48)*1024;
    const levels=area.zoom ? areaLevels.levels(area,id,z,max,unit) : [];
    const bytes=tiles.length*unit;
    return {z,tiles,bytes,levels};
  }
  const sizeLabel=bytes=>bytes>=1073741824 ? (bytes/1073741824).toFixed(2)+' GiB' : bytes<104858 ? Math.ceil(bytes/1024)+' KiB' : (bytes/1048576).toFixed(1)+' MiB';
  const estimate=(area,ids=[])=>ids.reduce((sum,id)=>sum+plan(area,id).bytes,0);
  // Retain checks across detail and size changes, never across providers
  // that have disappeared from the new selection.
  function choices(area) {
    const group=$('areaLocalMaps'), list=$('areaLocalChoices');
    const options=available(area);
    group.hidden=!options.length;
    const key=options.map(([id])=>id).join(',');
    if (list.dataset.maps!==key) {
      const checked=new Set([...list.querySelectorAll(':checked')].map(el=>el.value));
      list.dataset.maps=key;
      list.replaceChildren(...options.map(([id,m])=>{
        const label=document.createElement('label'), input=document.createElement('input');
        input.type='checkbox';
        input.value=id;
        input.checked=checked.has(id);
        input.onchange=showSize;
        label.append(input,m.title,document.createElement('small'));
        return label;
      }));
    }
    const ids=[];
    for (const input of list.querySelectorAll('input')) {
      if (input.checked) ids.push(input.value);
      if (!area.zoom) continue;
      const {z,bytes,levels}=plan(area,input.value);
      input.nextElementSibling.textContent='z'+z+(levels.length?'–'+levels.at(-1).z:'')+' · ≈ '+sizeLabel(bytes+areaLevels.bytes(levels));
    }
    return ids;
  }
  // The Swiss web service is for viewing. Use the separate official
  // download archives, decoding only the intersecting ranges in a worker.
  const timeLimit=90000;
  let swissRetry=0;
  function swissSource(id,tiles,signal) {
    // A cached winter tile must contain every sheet it intersects, even
    // when the user's first rectangle covers only one corner of the tile.
    const first=tiles[0],last=tiles.at(-1),n=2**first.z;
    const box=skiData.extent([first.x/n,first.y/n,(last.x+1)/n,(last.y+1)/n]);
    let worker;
    async function read(tile,allowNetwork) {
      const key=['swiss-download-v1',id,tile.z,tile.x,tile.y].join('/');
      const prior=await deviceStore.find(key).catch(()=>null);
      if (prior?.blob && prior.expires>Date.now()) return prior.blob;
      signal.throwIfAborted();
      if (!allowNetwork || Date.now()<swissRetry) throw Error('Swiss download paused');
      worker ??= new Worker('swiss-offline.js?v=61');
      const data=await new Promise((ok,fail)=>{
        const timeout=setTimeout(()=>finish(),20000);
        const cancel=()=>finish();
        function finish(data) {
          clearTimeout(timeout);
          signal.removeEventListener('abort',cancel);
          if (data?.blocked) swissRetry=Date.now()+90000;
          if (data?.blob || data?.pixels) ok(data);
          else fail(Error('Swiss map unavailable'));
        }
        signal.addEventListener('abort',cancel,{once:true});
        worker.onerror=worker.onmessageerror=cancel;
        worker.onmessage=({data})=>finish(data);
        worker.postMessage({id,tile,box});
      }).catch(e=>{worker.terminate(); worker=null; throw e;});
      let blob=data.blob;
      if (data.pixels) {
        const el=document.createElement('canvas');
        el.width=el.height=256;
        el.getContext('2d').putImageData(new ImageData(data.pixels,256,256),0,0);
        blob=await new Promise(ok=>el.toBlob(ok,'image/png'));
      }
      if (!blob?.size) throw Error('Empty Swiss raster');
      const at=Date.now();
      await deviceStore.put('basemap',{key,at,expires:at+86400000,blob}).catch(()=>{});
      return blob;
    }
    return {read,close:()=>worker?.terminate()};
  }
  async function measure(blob,tile,bounds) {
    const bitmap=await createImageBitmap(blob);
    try {
      if (bitmap.width!==256 || bitmap.height!==256) return 0;
      const el=document.createElement('canvas');
      el.width=el.height=256;
      const ctx=el.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(bitmap,0,0);
      const data=ctx.getImageData(0,0,256,256).data;
      // Some providers answer outside their coverage with a white image.
      let ink=false;
      for (let i=0;i<data.length;i+=4) if (data[i+3] && (data[i]<250 || data[i+1]<250 || data[i+2]<250)) {
        ink=true;
        break;
      }
      return ink ? areaMaps.coverage(tile,bounds,data)[0] : 0;
    } finally { bitmap.close(); }
  }
  function pause(ms,signal) {
    return new Promise((resolve,reject)=>{
      const cancel=()=>{clearTimeout(timer);reject(signal.reason);};
      const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve();},ms);
      signal.addEventListener('abort',cancel,{once:true});
    });
  }
  // The overview and every detailed level use the same eligibility checks,
  // archive renderer, cache and per-source network pacing.
  function reader(id,grid,bounds,signal) {
    const archive=topoMaps.get(id).country==='CH' ?
      swissSource(id,[grid.at(0),grid.at(grid.count-1)],signal) : null;
    let last=0,errors=0;
    async function beforeDownload() {
      if (errors>=4) throw Error('Map downloads paused');
      if (id==='mapant' && Date.now()-last<180) await pause(180,signal);
      signal.throwIfAborted();
      last=Date.now();
    }
    return {
      async read(tile) {
        try { topoMaps.address(id,tile); } catch { return null; }
        try {
          const blob=archive ? await archive.read(tile,errors<4) : await photoTiles.forArea(id,tile,signal,beforeDownload);
          const count=await measure(blob,tile,bounds);
          if (errors<4) errors=0;
          return count ? {blob,count,partial:count<areaMaps.coverage(tile,bounds)[1]} : null;
        } catch (error) {
          errors++;
          throw error;
        }
      },
      close:()=>archive?.close(),
    };
  }
  async function save(area,id,before,signal,step) {
    const {z,tiles}=plan(area,id);
    const m=topoMaps.get(id);
    const out={z,tiles:{},counts:{},valid:0,total:0,bytes:0,retained:false};
    const old=before?.z===z ? before : null;
    const task=AbortSignal.any([signal,AbortSignal.timeout(timeLimit)]);
    const source=reader(id,{at:i=>tiles[i],count:tiles.length},area.bounds,task);
    const status=typeof document!=='undefined' && document.getElementById?.('areaStatus');
    try {
      for (const [index,tile] of tiles.entries()) {
        if (status) status.textContent='Saving '+m.title+' · '+(index+1)+'/'+tiles.length+' tiles…';
        signal.throwIfAborted();
        const key=tile.x+'/'+tile.y;
        const size=areaMaps.coverage(tile,area.bounds)[1];
        out.total+=size;
        let blob, count=0;
        if (size && !task.aborted) {
          try {
            const item=await source.read(tile);
            if (item) ({blob,count}=item);
          } catch { signal.throwIfAborted(); }
        }
        if (old?.counts[key]>count) {
          blob=old.tiles[key];
          count=old.counts[key];
          out.retained=true;
        }
        if (count) {
          out.valid+=count;
          out.tiles[key]=blob;
          out.counts[key]=count;
          out.bytes+=blob.size;
        }
        step();
      }
    } finally { source.close(); }
    signal.throwIfAborted();
    out.partial=out.valid<out.total;
    if (before && out.partial && before.valid/before.total>out.valid/out.total)
      return {...before,retained:true};
    return out;
  }

  // Leaflet sizes the canvas with CSS. Increase its backing resolution for
  // detailed maps, keeping the 3D renderer's fixed 256 px buffers unchanged.
  async function draw(ctx,{x,y,z},layer,native) {
    const factor=2**(layer.z-z), side=256/factor;
    if (native && factor>1) {
      const scale=Math.min(4,factor);
      const backing=document.createElement('canvas');
      backing.width=backing.height=256;
      backing.getContext('2d').drawImage(ctx.canvas,0,0);
      ctx.canvas.width=ctx.canvas.height=256*scale;
      ctx.scale(scale,scale);
      ctx.drawImage(backing,0,0);
    }
    for (let j=Math.floor(y*factor);j<Math.ceil((y+1)*factor);j++) {
      for (let i=Math.floor(x*factor);i<Math.ceil((x+1)*factor);i++) {
        const blob=layer.tiles[i+'/'+j];
        if (!blob) continue;
        const bitmap=await createImageBitmap(blob);
        try { ctx.drawImage(bitmap,(i-x*factor)*side,(j-y*factor)*side,side,side); }
        finally { bitmap.close(); }
      }
    }
  }
  return {available,plan,choices,estimate,reader,save,draw,sizeLabel,timeLimit};
})();
