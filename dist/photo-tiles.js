'use strict';
// Online HTTP reuse only. Hosted tiles are requested on demand, follow provider
// freshness deadlines and are never exported, prefetched or served offline.
const photoTiles = (() => {
  const memory = new Map(), pending = new Map(), cooldown = new Map();
  let bytes = 0;
  function cached(key) {
    const record = memory.get(key);
    if (!record) return;
    memory.delete(key);
    if (Date.now()>=record.expires || Date.now()<record.at) { bytes-=record.blob.size; return; }
    memory.set(key,record);
    return record.blob;
  }
  function lifetime(response,at) {
    const control = response.headers.get('cache-control') || '';
    const seconds = Number(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(control)?.[1]);
    const time = Date.parse(response.headers.get('date'));
    const age = Math.max(Number(response.headers.get('age') || 0),Number.isFinite(time)?(at-time)/1000:0);
    if (/no-store|no-cache|private/i.test(control) || !(seconds>age)) return 0;
    return at+Math.min(seconds-age,deviceStore.retention/1000)*1000;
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
    if (key==='swiss' || key==='swissTopo') {
      const n=2**z, lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/n)))*180/Math.PI;
      if ((x+1)*360/n-180 < 5.94 || x*360/n-180 > 10.5 || lat(y)<45.8 || lat(y+1)>47.82)
        throw Error('Outside Switzerland');
      return 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.'+bases[key][0]+'/default/current/3857/'+z+'/'+x+'/'+y+'.jpeg';
    }
    return 'https://server.arcgisonline.com/ArcGIS/rest/services/'+bases[key][0]+'/MapServer/tile/'+z+'/'+y+'/'+x;
  }
  // Check only visible, expired tiles. HTTP validators apply to the exact
  // URL and cannot establish the age of neighbouring tiles.
  async function stored(url) {
    const row=await deviceStore.find('map/'+url).catch(()=>null);
    const now=Date.now();
    if (!row?.blob || row.at>now || now>=row.at+deviceStore.retention) return;
    if (now<row.expires) { keep(url,row); return {blob:row.blob}; }
    if (now<row.staleUntil) return {blob:row.blob,stale:true,id:row.id};
  }
  async function fetchTile(url,job) {
    const {signal}=job.controller, host=new URL(url).hostname;
    const previous=await stored(url);
    signal.throwIfAborted();
    if (!navigator.onLine) throw Error('Basemap offline');
    if (previous && !previous.stale) return previous;
    job.previous=previous;
    if (cooldown.get(host)>Date.now()) throw Error('Basemap paused');
    const at = Date.now();
    const response = await fetch(url,{signal,credentials:'omit',cache:previous?'no-cache':'default'});
    if (response.status===429 || response.status===503) {
      const retry=response.headers.get('Retry-After');
      cooldown.set(host,Date.now()+Math.max(60000,+retry*1000 || Date.parse(retry)-Date.now() || 0));
    }
    const key='map/'+url;
    const expires=lifetime(response,at);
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
    bitmap.close();
    if (!valid) throw Error('Invalid basemap tile');
    signal.throwIfAborted();
    if (navigator.onLine && expires>Date.now()) {
      const control=response.headers.get('cache-control') || '';
      const grace=Number(/stale-if-error\s*=\s*"?(\d+)/i.exec(control)?.[1] ?? Infinity);
      const staleUntil=/must-revalidate|proxy-revalidate/i.test(control) ? expires :
        Math.min(at+deviceStore.retention,expires+grace*1000);
      const row={key,at,expires,staleUntil,blob};
      keep(url,row);
      await deviceStore.put('basemap',row).catch(()=>{});
    }
    return {blob};
  }
  // With poor reception a viewed parent can fill the gap at lower detail.
  // Never store this enlargement under the missing tile's address.
  async function parent(key,{z,x,y}) {
    for (let d=1;d<=2 && d<=z;d++) {
      const n=2**d;
      const url=address(key,{z:z-d,x:Math.floor(x/n),y:Math.floor(y/n)});
      const blob=cached(url);
      const hit=blob ? {blob} : await stored(url);
      if (hit) return {...hit,x:x%n,y:y%n,size:256/n};
    }
  }
  async function read(key,pos,signal,progressive) {
    signal?.throwIfAborted();
    if (!navigator.onLine) throw Error('Basemap offline');
    const url = address(key,pos), hit=cached(url);
    if (hit) return {blob:hit};
    let job=pending.get(url);
    if (!job) {
      const controller = new AbortController();
      const timer=setTimeout(()=>controller.abort(),9000);
      job={controller,users:0};
      job.task=fetchTile(url,job).finally(()=>{
        clearTimeout(timer);
        if (pending.get(url)===job) pending.delete(url);
      });
      pending.set(url,job);
    }
    job.users++;
    let delay, abort;
    try {
      const waits=[job.task];
      waits.push(new Promise(ok=>{delay=setTimeout(async()=>{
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
      if (signal?.aborted || !navigator.onLine || job.refused) throw error;
      const spare=job.previous || await parent(key,pos).catch(()=>null);
      if (!spare || !navigator.onLine) throw error;
      return spare;
    } finally {
      clearTimeout(delay);
      signal?.removeEventListener('abort',abort);
      if (!--job.users && signal?.aborted) {
        if (pending.get(url)===job) pending.delete(url);
        job.controller.abort();
      }
    }
  }
  async function paint(result,ctx,signal) {
    signal?.throwIfAborted();
    const bitmap=await createImageBitmap(result.blob);
    try {
      signal?.throwIfAborted();
      if (result.size) {
        const {x,y,size}=result;
        ctx.drawImage(bitmap,x*size,y*size,size,size,0,0,256,256);
      } else ctx.drawImage(bitmap,0,0);
    } finally { bitmap.close(); }
  }
  async function tile(key,pos,ctx,signal,upgraded) {
    if (sentinel.isScene(key)) return scenes.paint(key,pos,ctx,signal);
    const result = await read(key,pos,signal,!!upgraded);
    await paint(result,ctx,signal);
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
          if (hosted && (interrupted || el.coarse)) timer=setTimeout(()=>{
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
  return {layer,protocol,tile,lifetime,usage:()=>bytes};
})();
