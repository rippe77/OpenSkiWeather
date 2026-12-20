'use strict';
// Only the camera requests OpenFreeMap tiles. Offline area downloads keep
// their bounded Overpass extracts and never enumerate this service.
const osmTiles = (() => {
  const root='https://tiles.openfreemap.org/planet', provider='OpenFreeMap', day=86400000;
  const memory=new Map(), pending=new Map(), queue=[];
  let connection=new AbortController();
  let bytes=0, running=0, retryAt=0, catalog, checkAt=0;
  const keyOf=({z,x,y})=>'osm/v1/'+z+'/'+x+'/'+y;
  const read=key=>deviceStore.find(key).catch(()=>null);
  const write=row=>deviceStore.put('basemap',row).catch(()=>{});
  function parent(tile,z) {
    const n=2**(tile.z-z);
    return {z,x:Math.floor(tile.x/n),y:Math.floor(tile.y/n)};
  }
  function address({x,y,z}) {
    if (![x,y,z].every(Number.isInteger) || z<0 || z>20 || Math.min(x,y)<0 || Math.max(x,y)>=2**z)
      throw Error('Invalid map coordinates');
    // 512 display pixels per source tile. Overzoom the last published grid.
    return parent({x,y,z},Math.max(0,Math.min(14,z-1)));
  }
  function edition(data) {
    const value=data?.tiles?.[0];
    const match=typeof value==='string' && /^https:\/\/tiles\.openfreemap\.org\/planet\/(\d{8}_\d{6}(?:_[a-z0-9-]+)?)\/\{z\}\/\{x\}\/\{y\}\.pbf$/.exec(value);
    if (!match) throw Error('Unexpected OpenFreeMap tileset');
    return match[1];
  }
  async function version(signal) {
    const key='osm/planet', now=Date.now();
    const saved=await read(key);
    if (saved?.at<=now && now<saved.at+day) {
      try {
        const id=edition(JSON.parse(await saved.blob.text()));
        checkAt=saved.at+day;
        return id;
      } catch {}
    }
    const result=await apiMonitor.fetchJSON(root,AbortSignal.any([signal,AbortSignal.timeout(9000)]),
      {provider,label:'Map edition',format:'response'},async response=>{
        const data=await response.json();
        return {id:edition(data),tiles:data.tiles.slice(0,1),cache:cacheable(response)};
      });
    if (result.cache) await write({key,at:now,blob:new Blob([JSON.stringify({tiles:result.tiles})],{type:'application/json'})});
    checkAt=now+day;
    return result.id;
  }
  function current() {
    if (!catalog || Date.now()>=checkAt) {
      checkAt=Infinity;
      const {signal}=connection;
      catalog=version(signal).catch(error=>{
        if (!signal.aborted) checkAt=Date.now()+60000;
        throw error;
      });
    }
    return catalog;
  }
  function cacheable(response) {
    return !/no-store|no-cache|private|must-revalidate/i.test(response.headers.get('Cache-Control')||'');
  }
  function forget(key) {
    if (memory.has(key)) bytes-=memory.get(key).data.weight;
    memory.delete(key);
  }
  function keep(key,data,at,until) {
    forget(key);
    memory.set(key,{data,at,until});
    bytes+=data.weight;
    while (memory.size>48 || bytes>16*1048576) {
      forget(memory.keys().next().value);
    }
    return data;
  }
  function pump() {
    while (running<4 && queue.length) {
      const job=queue.shift();
      if (job.signal.aborted || !navigator.onLine || Date.now()<retryAt) {
        job.reject(Error('Map request paused'));
        continue;
      }
      running++;
      job.run().then(job.resolve,error=>{
        if (!job.signal.aborted && !/HTTP 404/.test(error.message)) retryAt=Date.now()+15000;
        job.reject(error);
      }).finally(()=>{running--;pump();});
    }
  }
  function request(url,signal) {
    return new Promise((resolve,reject)=>{
      const run=()=>apiMonitor.fetchJSON(url,AbortSignal.any([signal,AbortSignal.timeout(12000)]),
        {provider,label:'Vector map',format:'response'},async response=>{
          const max=4*1048576;
          if (+response.headers.get('Content-Length')>max) throw Error('Map tile too large');
          const blob=await response.blob();
          if (!blob.size || blob.size>max) throw Error('Missing map tile');
          const data=osmStyle.parse(new Uint8Array(await blob.arrayBuffer()));
          return {blob,data,cache:cacheable(response)};
        });
      queue.push({signal,run,resolve,reject});
      pump();
    });
  }
  async function load(tile,signal,localOnly=false) {
    const key=keyOf(tile), now=Date.now(), hit=memory.get(key);
    if (hit && now>=hit.at && now-hit.at<deviceStore.retention && (now<hit.until || localOnly || !navigator.onLine)) {
      apiMonitor.reused(provider,'memory');
      return keep(key,hit.data,hit.at,hit.until);
    }
    const saved=await read(key);
    signal.throwIfAborted();
    const valid=saved?.blob && saved.at<=now && now-saved.at<deviceStore.retention;
    async function restore(until) {
      const data=osmStyle.parse(new Uint8Array(await saved.blob.arrayBuffer()));
      apiMonitor.reused(provider,'device');
      return keep(key,data,saved.at,until);
    }
    if (valid && (localOnly || !navigator.onLine || now<saved.at+day)) {
      try { return await restore(saved.at+day); } catch {}
    }
    if (localOnly || !navigator.onLine) return;
    try {
      const online=AbortSignal.any([signal,connection.signal]);
      const id=await current();
      online.throwIfAborted();
      if (valid && saved.edition===id) {
        try { return await restore(checkAt); } catch {}
      }
      const result=await request(root+'/'+id+'/'+tile.z+'/'+tile.x+'/'+tile.y+'.pbf',online);
      signal.throwIfAborted();
      if (!result.cache) {
        forget(key);
        if (saved) await deviceStore.discard(key,saved.id).catch(()=>{});
        return result.data;
      }
      await write({key,at:now,edition:id,blob:result.blob});
      return keep(key,result.data,now,now+day);
    } catch (error) {
      signal.throwIfAborted();
      if (valid) return restore(now+60000);
      throw error;
    }
  }
  // Leaflet, MapLibre and the software renderer can all request quadrants
  // of the same tile. Abort only when the last consumer has gone away.
  async function shared(tile,signal) {
    const key=keyOf(tile);
    let slot=pending.get(key);
    if (!slot) {
      const controller=new AbortController();
      slot={controller,users:0};
      pending.set(key,slot);
      slot.task=load(tile,controller.signal).finally(()=>{
        if (pending.get(key)===slot) pending.delete(key);
      });
    }
    clearTimeout(slot.timer);
    slot.users++;
    let released=false;
    const release=()=>{
      if (released) return;
      released=true;
      if (!--slot.users && pending.get(key)===slot) slot.timer=setTimeout(()=>{
        if (!slot.users && pending.get(key)===slot) {
          pending.delete(key);
          slot.controller.abort();
        }
      },100);
    };
    signal.addEventListener('abort',release,{once:true});
    try { return await slot.task; }
    finally { signal.removeEventListener('abort',release); release(); }
  }
  async function paint(key,pos,ctx,signal=new AbortController().signal) {
    signal.throwIfAborted();
    const tile=address(pos), mono=key==='osm';
    const [image,rgba]=await Promise.all([
      shared(tile,signal).catch(()=>null),
      terrainData.get(pos,signal).then(t=>terrainPixels(t.heights,pos,reliefKind(),signal)).catch(()=>null),
    ]);
    signal.throwIfAborted();
    if (rgba) {
      if (mono) for (let i=0;i<rgba.length;i+=4) rgba[i]=rgba[i+2]=rgba[i+1];
      ctx.putImageData(new ImageData(rgba,256,256),0,0);
    } else {
      ctx.fillStyle=mono?'#dedede':'#e5e9d8';
      ctx.fillRect(0,0,256,256);
    }
    if (image) {
      osmStyle.draw(ctx,image,pos,tile.z,mono);
      return rgba ? false : 'partial';
    }
    // A user-pinned area can supply roads even after eviction of viewed
    // tiles. Keep the two sources separate and retain their credits.
    const topo=await deviceStore.savedTopo(pos).catch(()=>null);
    signal.throwIfAborted();
    if (topo) {
      await areaMaps.overlay(ctx,pos,mono?'savedMono':'savedTopo',{maps:{topo}});
      return 'stale';
    }
    for (let z=tile.z-1;z>=Math.max(0,tile.z-3);z--) {
      const data=await load(parent(tile,z),signal,true).catch(()=>null);
      signal.throwIfAborted();
      if (data) {
        osmStyle.draw(ctx,data,pos,z,mono);
        return 'stale';
      }
    }
    if (!rgba) throw Error('No map or terrain available');
    return 'relief';
  }
  function disconnect() {
    // Offline startup can coincide with the initial IndexedDB reads.
    // Cancel only network work so those tiles still reach the screen.
    connection.abort();
    connection=new AbortController();
    catalog=null;
    retryAt=0;
  }
  return {paint,disconnect,edition,address};
})();
