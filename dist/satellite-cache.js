'use strict';
// Separate the short-lived search results from immutable, dated image blocks.
// A cached granule can serve many projections and all three renderers.
const sceneCache = (() => {
  const provider = 'Sentinel-2';
  const recent = new Map(), pending = new Map(), queue = [];
  let running = 0, bytes = 0;
  const writes = new WeakMap();
  const read = key => deviceStore.find(key).catch(()=>null);
  function put(row) { return deviceStore.put('satellite',row).catch(()=>{}); }
  async function catalog(bounds,lat,mode,earlier,signal,force=false) {
    const now=Date.now();
    const url = sentinel.query(bounds,lat,mode,now,earlier);
    const key = ['catalog',mode,bounds.join(','),earlier].join('/');
    const row = await read(key);
    let saved;
    if (row?.blob && row.at<=now) {
      try { saved = JSON.parse(await row.blob.text()); } catch {}
    }
    const reuse = () => {
      apiMonitor.reused(provider,'device');
      return {features:saved,cached:true};
    };
    signal.throwIfAborted();
    if (saved && (!navigator.onLine || (!force && row.expires>now))) return reuse();
    if (!navigator.onLine) throw Error('No saved scenes here');
    try {
      const features = await apiMonitor.fetchJSON(url,AbortSignal.any([signal,AbortSignal.timeout(18000)]),
        {provider,label:mode==='winter'?'Winter scenes':'Image timeline'},data=>{
          if (!Array.isArray(data?.features) || data.features.length>240) throw Error('Invalid catalog');
          return data.features;
        });
      signal.throwIfAborted();
      if (features.length) await put({key,at:now,expires:now+(mode==='winter'||earlier?sentinel.day*3:3600000),
        blob:new Blob([JSON.stringify(features)])});
      return {features,cached:false};
    } catch (error) {
      signal.throwIfAborted();
      if (saved) return reuse();
      throw error;
    }
  }
  // The chosen date can fall outside the newest catalog after a reload.
  // Keep the original features so offline reads run the same validation.
  function savePass(frame,bounds) {
    if (!navigator.onLine) return;
    const key='pass/'+frame.pass+'/'+bounds;
    const blob=new Blob([JSON.stringify(frame.parts.map(g=>g.feature))]);
    return put({key,at:Date.now(),blob});
  }
  async function restorePass(pass,bounds,center,signal) {
    const t=sentinel.passTime(pass);
    if (!t || t>Date.now()) return;
    const row=await read('pass/'+pass+'/'+bounds.join(','));
    if (row?.blob) {
      try {
        const match=sentinel.frames(JSON.parse(await row.blob.text()),center).find(f=>f.pass===pass);
        if (match) return match;
      } catch {}
    }
    if (!navigator.onLine) return;
    const result=await catalog(bounds,center[0],'latest',t+3600000,signal);
    return sentinel.frames(result.features,center).find(f=>f.pass===pass);
  }
  function remember(key,entry) {
    if (recent.has(key)) bytes-=recent.get(key).blob.size;
    recent.delete(key);
    recent.set(key,entry);
    bytes+=entry.blob.size;
    while (bytes>16*1048576) {
      const name=recent.keys().next().value;
      bytes-=recent.get(name).blob.size;
      recent.delete(name);
    }
    return entry;
  }
  async function load(key,url,offset,length,signal,tile) {
    let hit = recent.get(key);
    const source = hit?'memory':'device';
    hit ??= await read(key);
    signal.throwIfAborted();
    const usable = hit?.codec==='webp' ? tile && hit.blob?.type==='image/webp' && hit.blob.size<length :
      hit?.blob?.size===length;
    // A block belongs to one fixed pass. An earlier freshness deadline
    // triggers a check online while still allowing eligible offline reads.
    const reusable=(now=Date.now())=>usable && hit.at<=now && now<hit.at+deviceStore.retention &&
      now<(hit.staleUntil ?? hit.expires);
    const reuse=()=>{
      apiMonitor.reused(provider,source);
      return remember(key,hit);
    };
    if (reusable() && (!navigator.onLine || hit.expires>Date.now())) return reuse();
    if (!navigator.onLine) throw Error('Image block unavailable offline');
    if (running>=5) await new Promise(resolve=>queue.push(resolve));
    running++;
    try {
      signal.throwIfAborted();
      const range = 'bytes='+offset+'-'+(offset+length-1);
      return await apiMonitor.fetchJSON(url,AbortSignal.any([signal,AbortSignal.timeout(20000)]),
        {provider,label:'Satellite image block',format:'response',range},async response=>{
          // Never consume an entire scene if the server ignores Range.
          if (response.status!==206 || !response.headers.get('content-type')?.startsWith('image/tiff') ||
              Number(response.headers.get('content-length'))!==length) {
            response.body?.cancel().catch(()=>{});
            throw Error('Invalid satellite range');
          }
          const blob = await response.blob();
          if (blob.size!==length) throw Error('Truncated image');
          if (offset===0) {
            const magic=new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0);
            if (magic!==0x49492a00 && magic!==0x4d4d002a) throw Error('Not a TIFF image');
          }
          signal.throwIfAborted();
          const control=response.headers.get('cache-control') || '';
          const age=Math.max(0,Number(response.headers.get('age') || 0));
          const limit=deviceStore.retention/1000;
          const ttl=Math.min(limit,Number(/(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(control)?.[1] ?? limit)-age);
          if (/no-store|private|no-cache/i.test(control) || !(ttl>0)) {
            if (hit && (!recent.has(key) || recent.get(key)===hit)) {
              if (recent.delete(key)) bytes-=hit.blob.size;
              await writes.get(hit);
              const prior=hit.id ? hit : await read(key);
              if (prior?.id && prior.at===hit.at) await deviceStore.discard(key,prior.id).catch(()=>{});
            }
            return {blob};
          }
          const at=Date.now(), expires=at+ttl*1000;
          const grace=Number(/stale-if-error\s*=\s*"?(\d+)/i.exec(control)?.[1] ?? Infinity);
          const staleUntil=/must-revalidate|proxy-revalidate/i.test(control) ? expires :
            Math.min(at+deviceStore.retention,expires+grace*1000);
          const entry={key,at,expires,staleUntil,blob};
          remember(key,entry);
          writes.set(entry,put(entry));
          return entry;
        });
    } catch (error) {
      signal.throwIfAborted();
      if (reusable() && (!navigator.onLine || error.name==='TypeError' || error.name==='TimeoutError' ||
          /^HTTP 5\d\d\b/.test(error.message))) return reuse();
      throw error;
    } finally { running--; queue.shift()?.(); }
  }
  async function range({id,band,offset,length,tile},signal) {
    if (![offset,length].every(Number.isSafeInteger) || offset<0 || length<=0 || length>4194304 ||
        offset+length>536870912) throw Error('Invalid image block');
    if (tile!==undefined && (band!=='TCI' || offset<32768 || !Number.isInteger(tile) ||
        tile<128 || tile>1024)) throw Error('Invalid colour block');
    const url=sentinel.address(id,band);
    const key=['s2',id,band,offset,length].join('/');
    // TIFF metadata and decoder fallback reads always need original bytes.
    const request=tile ? key+'/colour' : key;
    let job=pending.get(request);
    if (!job || job.signal.aborted) {
      const task=load(key,url,offset,length,signal,tile).finally(()=>{
        if (pending.get(request)?.task===task) pending.delete(request);
      });
      job={task,signal};
      pending.set(request,job);
    }
    const entry=await job.task, bytes=await entry.blob.arrayBuffer();
    return tile ? {bytes,packed:entry.codec==='webp',at:entry.at} : bytes;
  }
  async function compact({id,offset,length,at,blob}) {
    const key=['s2',id,'TCI',offset,length].join('/');
    // Keep display independent of disk latency, but never let an original
    // TIFF block finish writing after its WebP replacement.
    await writes.get(recent.get(key));
    if (await deviceStore.compactScene(key,at,blob)) {
      const old=recent.get(key);
      if (old?.at===at) remember(key,{...old,blob,codec:'webp'});
    }
  }
  return {catalog,range,savePass,restorePass,compact};
})();
