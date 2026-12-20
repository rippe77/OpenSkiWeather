'use strict';
// Viewing never fetches neighbours. An explicit area save can reuse exact
// local map pixels through the same bounded provider queues.
const photoTiles = (() => {
  const isOsm=key=>key==='osm' || key==='outdoor';
  const memory = new Map(), pending = new Map(), cooldown = new Map(), gaps = new Map();
  const decoded = new Map(), writes = new WeakMap();
  let bytes = 0, inventory, checkAt=0;
  function cached(key) {
    const record = memory.get(key);
    if (!record) return;
    memory.delete(key);
    const now=Date.now(), stale=now>=record.expires;
    if (now<record.at || now>=record.at+deviceStore.retention ||
        (stale && (navigator.onLine || !(now<record.staleUntil)))) {
      bytes-=record.blob.size;
      return;
    }
    memory.set(key,record);
    return {blob:record.blob,stale};
  }
  function lifetime(response,at,style) {
    const control = response.headers.get('cache-control') || '';
    // Plan IGN permits private caching. This store belongs to one browser
    // profile and never supplies a shared cache or an exported area.
    if (/no-store|no-cache/i.test(control) || (style!=='france' && /private/i.test(control))) return 0;
    const max = /(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(control);
    const time = Date.parse(response.headers.get('date'));
    const age = Math.max(Number(response.headers.get('age') || 0),Number.isFinite(time)?(at-time)/1000:0);
    // MapAnt provides an absolute Expires time. Recheck a viewed tile
    // daily if the provider omits all freshness hints.
    const expiry = response.headers.get('expires');
    const until = max ? at+(Number(max[1])-age)*1000 : expiry ? Date.parse(expiry) :
      !control || /^public$/i.test(control) ? at+86400000 : 0;
    return until>at ? Math.min(until,at+deviceStore.retention) : 0;
  }
  // Paituli marks its WMTS response no-store. For the fixed CC BY 4.0
  // MML edition, keep only a lossless rendering of the selected map pixels.
  // The edition is part of the tile address. Never retain the response
  // as a substitute if this browser cannot capture the rendering.
  function renderMml(bitmap) {
    const el=canvas();
    el.getContext('2d').drawImage(bitmap,0,0);
    return new Promise(resolve=>el.toBlob(resolve,'image/png'));
  }
  function keep(key,entry) {
    const {blob}=entry;
    if (memory.has(key)) bytes-=memory.get(key).blob.size;
    memory.set(key,entry);
    bytes+=blob.size;
    while (bytes>(light3D ? 8 : 20)*1048576 || memory.size>600) {
      const oldest = memory.keys().next().value;
      bytes-=memory.get(oldest).blob.size;
      memory.delete(oldest);
    }
  }
  function address(key,{z,x,y}) {
    if (!Object.hasOwn(bases,key) || !bases[key][0] || ![x,y,z].every(Number.isInteger) ||
        z<0 || z>19 || x<0 || y<0 || x>=2**z || y>=2**z) throw Error('Invalid map tile');
    if (topoMaps.get(key)) return topoMaps.address(key,{z,x,y});
    // At close zooms Esri can otherwise return a successful grey placeholder.
    const query=key==='imagery' && z>=18 ? '?blankTile=false' : '';
    return 'https://server.arcgisonline.com/ArcGIS/rest/services/'+bases[key][0]+'/MapServer/tile/'+z+'/'+y+'/'+x+query;
  }
  // Check only visible, expired tiles. HTTP validators apply to the exact
  // URL and cannot establish the age of neighbouring tiles.
  async function stored(url) {
    const row=await deviceStore.find('map/'+url).catch(()=>null);
    const now=Date.now();
    if (!row?.blob || row.at>now || now>=row.at+deviceStore.retention) return;
    if (now<row.expires) { keep(url,row); return {blob:row.blob}; }
    if (now<row.staleUntil) {
      if (!navigator.onLine) keep(url,row);
      return {blob:row.blob,stale:true,id:row.id};
    }
  }
  // Only network misses wait. Different map services have independent queues.
  // A cancelled pan should never send the remaining view to the provider.
  const pools=new Map();
  async function fetchTile(url,job,style) {
    const {signal}=job.controller, host=new URL(url).hostname;
    const previous=await stored(url);
    signal.throwIfAborted();
    if (!navigator.onLine) throw Error('Basemap offline');
    if (previous && !previous.stale) return previous;
    job.previous=previous;
    const limit=topoMaps.get(style)?.parallel || 6;
    let pool=pools.get(host);
    if (!pool) pools.set(host,pool={active:0,waiting:[]});
    if (pool.active>=limit) {
      await new Promise((resolve,reject)=>{
        const cancel=()=>{
          pool.waiting.splice(pool.waiting.indexOf(resume),1);
          reject(signal.reason);
        };
        const resume=()=>{
          signal.removeEventListener('abort',cancel);
          resolve();
        };
        pool.waiting.push(resume);
        signal.addEventListener('abort',cancel,{once:true});
      });
    } else pool.active++;
    const timer=setTimeout(()=>job.controller.abort(),9000);
    try {
      signal.throwIfAborted();
      return await download(url,job,style,host,previous);
    } finally {
      clearTimeout(timer);
      if (pool.waiting.length) pool.waiting.shift()();
      else pool.active--;
    }
  }
  async function download(url,job,style,host,previous) {
    const {signal}=job.controller;
    if (cooldown.get(host)>Date.now()) throw Error('Basemap paused');
    const at = Date.now();
    const response = await fetch(url,{signal,credentials:'omit',cache:previous?'no-cache':'default'});
    if (response.status===429 || response.status===503) {
      const retry=response.headers.get('Retry-After');
      cooldown.set(host,Date.now()+Math.max(60000,+retry*1000 || Date.parse(retry)-Date.now() || 0));
    }
    const key='map/'+url;
    const control=response.headers.get('cache-control') || '';
    const mmlSnapshot=style==='finland' && !response.redirected && /no-store/i.test(control) && !/private/i.test(control);
    const expires=mmlSnapshot ? at+deviceStore.retention : lifetime(response,at,style);
    job.gap=response.status===404 && url.endsWith('?blankTile=false');
    if ((!response.ok && response.status<500) || (response.ok && !expires)) {
      job.refused=true;
      job.previous=null;
      if (previous && response.status!==429) deviceStore.discard(key,previous.id).catch(()=>{});
    }
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/'))
      throw Error('Basemap unavailable');
    const blob = await response.blob();
    if (blob.size>2097152) throw Error('Oversized tile');
    const bitmap = await createImageBitmap(blob);
    const valid = bitmap.width===256 && bitmap.height===256;
    if (!valid || signal.aborted) {
      bitmap.close();
      signal.throwIfAborted();
      throw Error('Invalid basemap tile');
    }
    // Hand the validated bitmap to the first painter. Bound abandoned
    // previews and concurrent 3D requests to four MiB of decoded pixels.
    if (decoded.size >= 16) {
      const oldest = decoded.keys().next().value;
      decoded.get(oldest).close();
      decoded.delete(oldest);
    }
    decoded.set(blob,bitmap);
    if (expires>Date.now()) {
      const grace=Number(/stale-if-error\s*=\s*"?(\d+)/i.exec(control)?.[1] ?? Infinity);
      const staleUntil=/must-revalidate|proxy-revalidate/i.test(control) ? expires :
        Math.min(at+deviceStore.retention,expires+grace*1000);
      // Copy pixels before paint() closes the bitmap. Encoding and disk
      // writes run alongside the first paint, outside the download queue.
      async function save() {
        const image=mmlSnapshot ? await renderMml(bitmap) : blob;
        if (!image?.size) return;
        const row={key,at,expires,staleUntil,blob:image};
        keep(url,row);
        await deviceStore.put('basemap',row);
        (await inventory)?.add(key);
      }
      const committed=save().catch(()=>{});
      writes.set(blob,committed);
      committed.finally(()=>writes.delete(blob));
    }
    return {blob};
  }
  function local(url,keys) {
    return cached(url) || ((!keys || keys.has('map/'+url)) ? stored(url) : undefined);
  }
  // Crop only a parent of this exact provider, style and location.
  async function parent(key,{z,x,y},depth=2,keys,signal) {
    const min=topoMaps.get(key)?.min || 0;
    for (let d=1;d<=depth && z-d>=min;d++) {
      signal?.throwIfAborted();
      const n=2**d;
      const url=address(key,{z:z-d,x:Math.floor(x/n),y:Math.floor(y/n)});
      const hit=await local(url,keys);
      if (hit) return {...hit,x:x%n,y:y%n,size:256/n};
    }
  }
  // Resolve each quadrant from the nearest finer zoom. A partial mosaic
  // can still improve a coarse parent or the local shaded backdrop.
  async function children(key,{z,x,y},keys,signal) {
    const parts=[];
    let covered=0;
    for (const n of [2,4]) {
      const level=z+Math.log2(n);
      if (level>bases[key][1] || covered===16) break;
      signal?.throwIfAborted();
      const candidates=[], side=256/n;
      for (let row=0;row<n;row++) for (let col=0;col<n;col++) {
        const quadrant=Math.floor(2*row/n)*2+Math.floor(2*col/n);
        if (parts.some(p=>p.quadrant===quadrant && p.side===128)) continue;
        let url;
        try { url=address(key,{z:level,x:x*n+col,y:y*n+row}); }
        catch { continue; } // A finer regional tile can be outside coverage.
        const hit=local(url,keys);
        if (hit) candidates.push(Promise.resolve(hit).then(item=>item &&
          {...item,quadrant,side,left:col*side,top:row*side}));
      }
      for (const part of await Promise.all(candidates)) if (part) {
        parts.push(part);
        covered+=n===2 ? 4 : 1;
      }
    }
    return {parts,complete:covered===16};
  }
  async function cachedTile(key,pos,ctx,signal,failure) {
    signal.throwIfAborted();
    // A transport failure can leave navigator.onLine true. In that case
    // read() has already checked the exact tile before trying the network.
    const exact=!failure && await local(address(key,pos));
    if (exact) {
      await paint(exact,ctx,signal);
      return exact.stale ? 'stale' : false;
    }
    if (topoMaps.get(key)?.country && deviceStore.fallback) {
      const pinned=await deviceStore.fallback(key,pos).catch(()=>null);
      if (pinned) {
        const {blob,factor}=pinned;
        await paint({blob,x:pos.x%factor,y:pos.y%factor,size:256/factor},ctx,signal);
        return 'stale';
      }
    }
    if (!inventory || Date.now()>=checkAt) {
      inventory=deviceStore.basemapKeys().catch(()=>null);
      checkAt=navigator.onLine ? Date.now()+5000 : Infinity;
    }
    const keys=await inventory;
    const {parts,complete}=await children(key,pos,keys,signal);
    let status=true;
    if (!complete) {
      const coarse=await parent(key,pos,5,keys,signal);
      if (coarse) {
        await paint(coarse,ctx,signal);
        if (coarse.stale) status='stale';
      } else if (navigator.onLine) {
        // Avoid starting new elevation requests on a failing connection.
        if (!parts.length) throw failure || Error('Basemap unavailable');
        status='partial';
      } else {
        signal.throwIfAborted();
        const terrain=await new Promise(resolve=>new TerrainSurface({kind:'relief'})
          .createTile(pos,(error,el)=>resolve(error ? null : el),signal));
        signal.throwIfAborted();
        if (terrain) {
          ctx.drawImage(terrain,0,0);
          status='relief';
        } else if (parts.length) status='partial';
        else throw Error('Basemap unavailable offline');
      }
    }
    for (const part of parts) await paint(part,ctx,signal);
    return status===true && parts.some(p=>p.stale) ? 'stale' : status;
  }
  // Only for missing high-zoom imagery. Fetch the visible parent
  // through the normal shared cache and never save a crop as an exact tile.
  async function coarser(key,{z,x,y},signal) {
    const hit=await read(key,{z:z-1,x:Math.floor(x/2),y:Math.floor(y/2)},signal,false);
    if (!hit || hit.failure) return hit;
    const size=(hit.size || 256)/2;
    return {blob:hit.blob,stale:hit.stale,size,x:(hit.x || 0)*2+x%2,y:(hit.y || 0)*2+y%2};
  }
  async function read(key,pos,signal,progressive,exact=false) {
    signal?.throwIfAborted();
    const url = address(key,pos), hit=cached(url);
    if (hit) return hit;
    if (gaps.get(url)>Date.now()) return coarser(key,pos,signal);
    let job=pending.get(url);
    if (!job) {
      const controller = new AbortController();
      job={controller,users:0};
      job.task=fetchTile(url,job,key).finally(()=>{
        if (pending.get(url)===job) pending.delete(url);
      });
      pending.set(url,job);
    }
    job.users++;
    let delay, abort;
    try {
      const waits=[job.task];
      if (!exact) waits.push(new Promise(ok=>{delay=setTimeout(async()=>{
        const spare=job.previous || await parent(key,pos).catch(()=>null);
        if (spare && !job.refused && navigator.onLine) ok({...spare,refresh:job.task});
      },progressive ? 500 : 2700);}));
      if (signal) waits.push(new Promise((_,fail)=>{
        abort=()=>fail(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
        if (signal.aborted) abort();
      }));
      return await Promise.race(waits);
    } catch (error) {
      if (signal?.aborted) throw error;
      // Some Esri 404 responses lack CORS headers. A browser reports them
      // as network errors. Retry those sooner than a confirmed gap.
      if (job.gap || (navigator.onLine && !job.refused && !job.previous &&
          error.name==='TypeError' && url.endsWith('?blankTile=false'))) {
        gaps.set(url,Date.now()+(job.gap ? 3600000 : 30000));
        if (gaps.size>512) gaps.delete(gaps.keys().next().value);
        return coarser(key,pos,signal);
      }
      if (job.refused) throw error;
      if (!navigator.onLine) return;
      return job.previous || {failure:error};
    } finally {
      clearTimeout(delay);
      signal?.removeEventListener('abort',abort);
      if (!--job.users && signal?.aborted) {
        if (pending.get(url)===job) pending.delete(url);
        job.controller.abort();
      }
    }
  }
  // Only the app's local map choices qualify. Never pin a cropped preview,
  // refused response, stale fallback or another provider's background.
  async function forArea(key,pos,signal,beforeDownload) {
    const style=topoMaps.get(key);
    if (!style?.country || style.country==='CH' || (style.country==='NO' && pos.z>11))
      throw Error('Map unavailable for direct download');
    const url=address(key,pos);
    const hit=await local(url);
    signal.throwIfAborted();
    if (hit && !hit.stale) return hit.blob;
    if (beforeDownload) await beforeDownload();
    const result=await read(key,pos,signal,false,true);
    if (!result?.blob || result.stale || result.size) throw Error('Missing local tile');
    await writes.get(result.blob);
    signal.throwIfAborted();
    // This also picks up the locally encoded MML image, never its no-store response.
    const saved=await local(url);
    if (!saved?.blob || saved.stale) throw Error('Tile not available for storage');
    return saved.blob;
  }
  async function paint(result,ctx,signal) {
    signal?.throwIfAborted();
    const bitmap=decoded.get(result.blob) || await createImageBitmap(result.blob);
    decoded.delete(result.blob);
    try {
      signal?.throwIfAborted();
      if (result.size) {
        const {x,y,size}=result;
        ctx.drawImage(bitmap,x*size,y*size,size,size,0,0,256,256);
      } else if (result.side) ctx.drawImage(bitmap,result.left,result.top,result.side,result.side);
      else ctx.drawImage(bitmap,0,0);
    } finally { bitmap.close(); }
  }
  async function tile(key,pos,ctx,signal,upgraded) {
    if (isOsm(key)) return osmTiles.paint(key,pos,ctx,signal);
    if (sentinel.isScene(key)) return scenes.paint(key,pos,ctx,signal);
    const result=navigator.onLine ? await read(key,pos,signal,!!upgraded) : null;
    if (!result || result.failure)
      return cachedTile(key,pos,ctx,signal ?? new AbortController().signal,result?.failure);
    await paint(result,ctx,signal);
    // Expose the pixels immediately. Keep Leaflet's layer load event a
    // persistence barrier for an immediate offline reload.
    if (upgraded && writes.has(result.blob)) {
      ctx.canvas?.classList.add('leaflet-tile-loaded');
      await writes.get(result.blob);
    }
    // Keep the preview during a slow request, then repaint the same canvas.
    // An unloaded tile must never be repainted after a pan or layer change.
    if (result.refresh && upgraded) result.refresh.then(async fresh=>{
      await paint(fresh,ctx,signal);
      upgraded();
    }).catch(()=>{});
    return result.stale ? 'stale' : !!result.size;
  }
  function canvas() {
    const el = document.createElement('canvas');
    el.width = el.height = 256;
    return el;
  }
  const Layer = L.GridLayer.extend({
    canvases() {
      return Array.from(this.getContainer()?.querySelectorAll('canvas') || []);
    },
    hasImage() { return this.canvases().some(el=>el.painted); },
    recover() {
      for (const el of this.canvases()) el.retry?.();
    },
    status() {
      const tiles=this.canvases();
      if (tiles.some(el=>el.coarse==='partial' || el.missing && !navigator.onLine))
        return 'Gaps in cached map';
      if (tiles.some(el=>el.coarse==='relief')) return 'Cached terrain fills map gaps';
      if (tiles.some(el=>el.coarse==='stale')) return 'Cached map · limited connection';
      if (tiles.some(el=>el.missing)) return tiles.some(el=>el.painted)
        ? 'Some map tiles unavailable' : 'Basemap unavailable · try another map';
      return tiles.some(el=>el.coarse) ? 'Cached map · limited detail' : '';
    },
    createTile(pos,done) {
      const el = canvas(), controller = new AbortController();
      const {signal}=controller, key=this.options.key, ctx=el.getContext('2d');
      const hosted=!sentinel.isScene(key);
      let timer, first=true;
      el.cancel=()=>{ clearTimeout(timer); controller.abort(); };
      const finish=(coarse,error)=>{
        if (signal.aborted) return;
        el.missing=!!error && !el.painted;
        if (!error) { el.painted=true; el.coarse=coarse; }
        const interrupted=error?.name==='TypeError' || error?.name==='AbortError';
        el.retry=hosted && (interrupted || !navigator.onLine || el.coarse) ? draw : null;
        if (first) {
          first=false;
          done(error,el);
          // One bounded retry for an interrupted connection without an
          // offline event. HTTP refusals and rate limits must not loop.
          if (hosted && !isOsm(key) && navigator.onLine && (interrupted || el.coarse)) timer=setTimeout(()=>{
            if (el.retry && navigator.onLine && !pending.has(address(key,pos))) el.retry();
          },4000);
        } else {
          if (el.painted) el.classList.add('leaflet-tile-loaded');
          this.fire('tileupdate');
        }
      };
      const draw=()=>{
        clearTimeout(timer);
        el.retry=null;
        tile(key,pos,ctx,signal,()=>finish(false)).then(coarse=>finish(coarse,null),error=>finish(null,error));
      };
      draw();
      return el;
    },
  });
  function layer(options) {
    return new Layer(options).on('tileunload',event=>event.tile.cancel?.());
  }
  async function protocol({url},controller) {
    const [key,pass,z,x,y]=url.slice('luodephoto://'.length).split('/');
    if (sentinel.isScene(key) && scenes.pass()!==pass) throw Error('Scene changed');
    const el=canvas();
    const result=await tile(key,{z:+z,x:+x,y:+y},el.getContext('2d'),controller.signal);
    controller.signal.throwIfAborted();
    if (result==='stale') { tileNote='Cached map · refresh failed'; activity(); }
    const blob = await new Promise(ok=>el.toBlob(ok));
    return {data:await blob.arrayBuffer()};
  }
  function disconnect() {
    // Let pending requests resolve from the local cache immediately.
    inventory=null;
    osmTiles.disconnect();
    for (const job of pending.values()) job.controller.abort();
    pending.clear();
  }
  return {isOsm,layer,protocol,tile,forArea,lifetime,disconnect,reconnect(){inventory=null;},usage:()=>bytes};
})();
