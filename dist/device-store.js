'use strict';
// This is a ceiling on opportunistic writes, never a storage reservation.
// Browsers expose a per-origin estimate, not the device's actual free space.
const diskSpace = (() => {
  const MiB = 1048576;
  let ceiling = 96 * MiB, next = 0, pending, pressure = Infinity;
  let onShrink, scheduled, last = 0;
  function shrink() {
    if (!onShrink || scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      last = Date.now();
      onShrink();
    }, Math.max(0,last + 30000 - Date.now()));
  }
  function allowance({quota, usage} = {}) {
    if (!Number.isFinite(quota) || !Number.isFinite(usage) || quota < 0 || usage < 0) return 96 * MiB;
    const reserve = Math.min(256 * MiB, quota * 0.2);
    return Math.max(0, Math.floor(Math.min(8192 * MiB, quota * 0.3, (quota - usage - reserve) / 3)));
  }
  async function check(force = false) {
    if (pending) return pending;
    if (!force && Date.now() < next) return;
    next = Date.now() + 30000;
    pending = (async () => {
      try {
        const estimate = await navigator.storage.estimate();
        const available = allowance(estimate);
        // Other tabs can write to a different database. Reconcile all
        // three when site usage is high even if the quota hasn't changed.
        if (!force && (available < ceiling || estimate.usage > available)) shrink();
        ceiling = available;
      } catch {}
    })();
    await pending;
    pending = null;
  }
  function full() {
    if (!pressure) return;
    pressure = Math.floor(Math.min(pressure, ceiling) / 2);
    if (pressure < MiB) pressure = 0;
    next = 0;
    shrink();
  }
  // The three databases have different expiry rules. Only divide capacity
  // between busy stores. A smaller store lends all its unused space.
  const sizes = {maps:0, live:0, weather:0};
  const pool = kind => kind === 'live' || kind === 'weather' ? kind : 'maps';
  const capacity = () => Math.min(ceiling,pressure);
  const used = () => sizes.maps + sizes.live + sizes.weather;
  const pointBytes = 8192; // estimate for a packed point, including its key
  function report(kind, bytes) {
    sizes[pool(kind)] = bytes;
    if (used() > capacity()) shrink();
  }
  function limit(kind) {
    let remaining = capacity(), busy = 3;
    const others = Object.keys(sizes).filter(key => key !== pool(kind)).map(key => sizes[key]);
    for (const bytes of others.sort((a,b) => a-b)) {
      if (bytes >= remaining / busy) break;
      remaining -= bytes;
      busy--;
    }
    return Math.floor(remaining / busy);
  }
  return { check, limit, report, capacity, used, pointBytes, full, watch:fn => { onShrink = fn; } };
})();

// Only the disk representation changes. Reuse the same compressed bytes
// across a browsing write, an area download and a later weather-only refresh.
const mapFiles = (() => {
  const gzip='application/gzip', packed=new WeakMap();
  function candidate(blob) {
    return blob?.size>0 && blob.type!==gzip && !/^image\/(png|jpeg|webp|gif|avif)\b/i.test(blob.type) &&
      typeof CompressionStream==='function' && typeof DecompressionStream==='function';
  }
  async function compress(blob) {
    try {
      const stream=blob.stream().pipeThrough(new CompressionStream('gzip'));
      const data=await new Response(stream).blob();
      if (data.size && data.size<blob.size) return new Blob([data],{type:gzip});
    } catch {} // Private mode or resource pressure must not prevent a save.
    return blob;
  }
  function pack(blob) {
    if (!candidate(blob)) return blob;
    if (!packed.has(blob)) packed.set(blob,compress(blob));
    return packed.get(blob);
  }
  async function unpack(blob,type='application/json') {
    if (blob?.type!==gzip) return blob;
    const stream=blob.stream().pipeThrough(new DecompressionStream('gzip'));
    const raw=new Blob([await new Response(stream).blob()],{type});
    packed.set(raw,Promise.resolve(blob));
    return raw;
  }
  return {candidate,pack,unpack};
})();

// One immutable file can be referenced by several saved maps and a replaceable
// cache entry. Pins and pack manifests must commit in the same transaction.
const deviceStore = (() => {
  let connection;
  const stores = ['catalog', 'files', 'pins', 'totals'];
  function open() {
    if (!connection) connection = new Promise((ok, fail) => {
      const req = indexedDB.open('luode-offline', 2);
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        fail(Error('Device storage busy'));
      }, 2500);
      req.onupgradeneeded = event => {
        const db = req.result;
        if (event.oldVersion < 1) {
          db.createObjectStore('areas', { keyPath: 'id' });
          db.createObjectStore('data', { keyPath: 'id' });
        }
        const catalog = db.createObjectStore('catalog', {keyPath: 'key'});
        catalog.createIndex('lru', ['kind','used']);
        catalog.createIndex('content', 'id');
        db.createObjectStore('files');
        db.createObjectStore('pins');
        db.createObjectStore('totals');
      };
      req.onerror = () => { clearTimeout(timer); fail(req.error); };
      req.onsuccess = () => {
        clearTimeout(timer);
        const db = req.result;
        if (expired) { db.close(); connection = null; return; }
        db.onversionchange = () => { db.close(); connection = null; };
        ok(db);
      };
    }).catch(error => { connection = null; throw error; });
    return connection;
  }
  const read = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  async function transaction(names, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      if (typeof deviceSpeed !== 'undefined') deviceSpeed.track(tx,mode);
      const tables = Object.fromEntries(names.map(name => [name,tx.objectStore(name)]));
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => {
        if (tx.error?.name === 'QuotaExceededError') diskSpace.full();
        reject(tx.error || Error('Storage unavailable'));
      };
      // Only await IndexedDB requests inside work. Hashing and decoding are
      // deliberately done outside the transaction so it stays active.
      Promise.resolve().then(() => work(tables)).then(value => { result = value; }, error => {
        try { tx.abort(); } catch {}
        reject(error);
      });
    });
  }
  const known = new WeakMap();
  async function identify(blob) {
    if (!known.has(blob)) known.set(blob, (async () => {
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
    })());
    return known.get(blob);
  }
  async function release(t, id) {
    if (id && !await read(t.pins.count(id)) && !await read(t.catalog.index('content').count(id)))
      t.files.delete(id);
  }
  // Access promotes an entry in the LRU but never renews its age. Older
  // terrain entries predate keepUntil, so recover their original load time.
  const retention = 180 * 86400000;
  function deadline(row) {
    if (row.keepUntil != null) return row.keepUntil;
    if (row.kind === 'terrain') return row.size ? row.expires - (row.ttl || 0) + retention : row.expires;
    return (row.at ?? row.used) + retention;
  }
  async function drop(t, total, row) {
    t.catalog.delete(row.key);
    total.count--;
    total.bytes -= row.size;
    if (row.size) total.files--;
    await release(t, row.id);
  }
  // Publish only committed totals, including space returned by WebP conversion.
  async function updateMaps(work) {
    const bytes = await transaction(stores,'readwrite',work);
    if (bytes == null) return;
    diskSpace.report('maps',bytes);
    return true;
  }
  const mapBytes = async t => (await read(t.totals.getAll())).reduce((n,item) => n + item.bytes,0);
  async function discard(key,id) {
    return updateMaps(async t => {
      const row = await read(t.catalog.get(key));
      if (!row || row.id !== id) return;
      const total = await read(t.totals.get(row.kind));
      await drop(t,total,row);
      t.totals.put(total,row.kind);
      return mapBytes(t);
    });
  }
  // A conversion may finish after eviction, refresh or another tab's write.
  // Replace only the matching file, preserving expiry and any saved pins.
  async function replaceFile(key,blob,matches,changes) {
    const id = await identify(blob);
    return updateMaps(async t => {
      const row = await read(t.catalog.get(key));
      const now = Date.now();
      if (!row || row.size<=blob.size || deadline(row)<=now || !matches(row,now)) return;
      const total = await read(t.totals.get(row.kind));
      if (!await read(t.files.count(id))) t.files.put(blob,id);
      t.catalog.put({...row,...changes,id,size:blob.size});
      total.bytes += blob.size-row.size;
      t.totals.put(total,row.kind);
      await release(t,row.id);
      return mapBytes(t);
    });
  }
  async function compactScene(key,at,blob) {
    if (!blob?.size || blob.type!=='image/webp') return;
    return replaceFile(key,blob,(row,now)=>row.kind==='satellite' && row.at===at &&
      !row.codec && row.expires>now,{codec:'webp',originalType:undefined});
  }
  async function compactOld(row) {
    const blob=await mapFiles.pack(row.blob);
    if (blob!==row.blob) await replaceFile(row.key,blob,current=>current.id===row.id,
      {originalType:row.blob.type});
  }
  // Keep reads concurrent. Batch promotions and re-read metadata inside
  // the write transaction so a delayed touch can't resurrect an evicted file.
  const touches = new Map();
  let touchTimer;
  function flushTouches(catalog) {
    clearTimeout(touchTimer);
    touchTimer = null;
    if (!touches.size) return;
    const batch = [...touches];
    touches.clear();
    const promote = table => Promise.all(batch.map(async ([key,used]) => {
      const row = await read(table.get(key));
      if (!row || row.used >= used || deadline(row) <= used) return;
      row.keepUntil ??= deadline(row);
      row.used = used;
      table.put(row);
    }));
    if (catalog) return promote(catalog);
    return transaction(['catalog'],'readwrite',t=>promote(t.catalog)).catch(()=>{});
  }
  function touch(key) {
    touches.set(key,Date.now());
    if (touches.size >= 128) return flushTouches();
    touchTimer ??= setTimeout(flushTouches,300);
  }
  async function find(key, touchOnly = false) {
    if (touchOnly) return touch(key);
    const result = await transaction(['catalog','files'], 'readonly', async t => {
      const row = await read(t.catalog.get(key));
      if (!row || deadline(row)<=Date.now()) return;
      const blob = row.id ? await read(t.files.get(row.id)) : null;
      if (row.id && !blob) return;
      if (blob) known.set(blob, Promise.resolve(row.id));
      touch(key);
      return {...row, keepUntil:deadline(row), blob};
    });
    // Keep streams outside the transaction. Migrate older files on use
    // without scanning the device or resetting their retention clock.
    if (result?.blob) {
      if (result.originalType===undefined && mapFiles.candidate(result.blob)) compactOld(result).catch(()=>{});
      result.blob=await mapFiles.unpack(result.blob,result.originalType);
    }
    return result;
  }
  const empty = () => ({count:0, bytes:0, files:0});
  const kinds = ['terrain','ski','satellite','basemap','outdoor'];
  const rangeFor = kind => IDBKeyRange.bound([kind,0],[kind,Infinity]);
  // Merge the heads of the existing per-kind indexes. No database upgrade
  // or blob reads are needed to evict the oldest item across all map types.
  async function trim(t, totals, changed) {
    const target = diskSpace.limit('maps');
    let bytes = 0, count = 0;
    for (const total of Object.values(totals)) {
      bytes += total.bytes;
      count += total.count;
    }
    // A burst of reads can precede a write that needs room. Promote hits
    // before consulting the eviction index even if the timer hasn't fired.
    if (bytes > target || count > 80000) await flushTouches(t.catalog);
    const queues = {};
    while (bytes > target || count > 80000) {
      const missing = kinds.filter(k => totals[k].count && !queues[k]?.length);
      if (missing.length) await Promise.all(missing.map(async k => {
        queues[k] = await read(t.catalog.index('lru').getAll(rangeFor(k), 32));
      }));
      let oldest;
      for (const queue of Object.values(queues)) {
        if (queue.length && (!oldest || queue[0].used < oldest.used)) oldest = queue[0];
      }
      if (!oldest) break;
      queues[oldest.kind].shift();
      await drop(t,totals[oldest.kind],oldest);
      changed.add(oldest.kind);
      bytes -= oldest.size;
      count--;
    }
    for (const key of changed) t.totals.put(totals[key],key);
    return bytes;
  }
  // Release the database between bounded passes. A foreground read or
  // an offline save can then run even with a full 80,000-entry catalog.
  let sweep;
  async function expire() {
    let range;
    for (;;) {
      const last = await transaction(stores,'readwrite',async t => {
        const entries = await read(t.catalog.getAll(range,256));
        const totals = {};
        const now = Date.now();
        for (const row of entries) if (deadline(row) <= now) {
          totals[row.kind] ??= await read(t.totals.get(row.kind));
          await drop(t,totals[row.kind],row);
        }
        for (const [kind,total] of Object.entries(totals)) t.totals.put(total,kind);
        if (entries.length === 256) return entries.at(-1).key;
      });
      if (!last) return;
      range = IDBKeyRange.lowerBound(last,true);
    }
  }
  async function put(kind, row, migrating = false) {
    if (row && mapFiles.candidate(row.blob)) {
      const blob=await mapFiles.pack(row.blob);
      row={...row,blob,originalType:row.blob.type};
    }
    await diskSpace.check();
    if (!row) {
      await flushTouches();
      await (sweep ??= expire().catch(error => { sweep = null; throw error; }));
    }
    const target = diskSpace.limit(kind);
    if (row && (!target || row.blob?.size > target)) return;
    const id = row?.blob ? await identify(row.blob) : null;
    await updateMaps(async t => {
      const totals = {};
      await Promise.all(kinds.map(async k => { totals[k] = await read(t.totals.get(k)) || empty(); }));
      const changed = new Set();
      if (row) {
        const total = totals[kind];
        changed.add(kind);
        const {blob, ...meta} = row;
        if (kind!=='terrain') meta.keepUntil = (meta.at ?? Date.now()) + retention;
        const old = await read(t.catalog.get(row.key));
        if (migrating && old) return;
        const size = blob?.size || 0;
        if (id && !await read(t.files.count(id))) t.files.put(blob,id);
        t.catalog.put({...meta, kind, id, size, used:migrating ? row.used : Date.now()});
        total.count += old ? 0 : 1;
        total.files += Number(size > 0) - Number(old?.size > 0);
        total.bytes += size - (old?.size || 0);
        if (old?.id && old.id !== id) await release(t,old.id);
      }
      return trim(t,totals,changed);
    });
  }
  // The earlier replaceable terrain cache has no user-saved areas. Move
  // newest tiles first, retaining their validators and original deadlines.
  // A concurrent map request can still read the old PNG during the move.
  let legacy;
  function oldTerrain() {
    return legacy ??= (async () => {
      const name = 'luode-terrain';
      if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === name)) return;
      const req = indexedDB.open(name,1);
      req.onupgradeneeded = () => req.transaction.abort();
      const db = await read(req);
      db.onversionchange = () => { db.close(); legacy = Promise.resolve(); };
      return db;
    })().catch(() => undefined);
  }
  async function terrain(key, touch) {
    const current = await find(key,touch);
    if (touch || current) return current;
    const db = await oldTerrain();
    if (!db) return;
    try {
      const tx = db.transaction(['meta','png']);
      const meta = await read(tx.objectStore('meta').get(key));
      if (meta) return {...meta,blob:await read(tx.objectStore('png').get(key))};
    } catch {}
    return find(key);
  }
  async function migrate() {
    const db = await oldTerrain();
    if (!db) return;
    const rows = await read(db.transaction('meta').objectStore('meta').index('used').getAll());
    let bytes = 0;
    for (const row of rows.reverse()) {
      const limit = diskSpace.limit('terrain');
      if (!limit || !row.size || bytes + row.size > limit) continue;
      const blob = await read(db.transaction('png').objectStore('png').get(row.key));
      if (!blob) continue;
      await put('terrain',{...row,blob},true);
      bytes += row.size;
    }
    db.close();
    legacy = Promise.resolve();
    indexedDB.deleteDatabase('luode-terrain');
  }
  function importTerrain() {
    return navigator.locks ? navigator.locks.request('luode-terrain-move',migrate) : migrate();
  }
  async function save(meta, pack, signal) {
    const files = new Map();
    const add = async blob => {
      const id = await identify(blob);
      files.set(id,blob);
      return id;
    };
    const json = value => add(new Blob([JSON.stringify(value)], {type:'application/json'}));
    const tiles = Object.fromEntries(await Promise.all(Object.entries(pack.tiles).map(async ([key,blob]) =>
      [key,await add(blob)])));
    const nodes = await Promise.all(pack.grid.nodes.map(json));
    const row = await json(pack.row);
    const skiFile = async blob => add(await mapFiles.pack(blob));
    const ski = pack.skiFiles ? await Promise.all(pack.skiFiles.map(skiFile)) :
      pack.ski ? [await skiFile(new Blob([JSON.stringify(pack.ski)],{type:'application/json'}))] : null;
    const outdoor = pack.outdoor && {...pack.outdoor,
      files:await Promise.all(pack.outdoor.files.map(skiFile))};
    // Pin optional map files with the same transaction and reference counts as terrain.
    const maps=pack.maps && {...pack.maps};
    if (maps?.topo) maps.topo={...maps.topo,blob:await skiFile(maps.topo.blob)};
    const pinRaster = async layer => {
      const tiles=Object.fromEntries(await Promise.all(Object.entries(layer.tiles).map(async ([key,blob])=>
        [key,await add(blob)])));
      return {...layer,tiles};
    };
    if (maps?.image) maps.image=await pinRaster(maps.image);
    if (maps?.local) {
      maps.local={...maps.local};
      for (const key of Object.keys(maps.local)) maps.local[key]=await pinRaster(maps.local[key]);
    }
    const refs = [...files.keys()];
    const manifest = {...pack, maps, outdoor, refs, tiles, ski, skiFiles:undefined, regional:!!pack.skiFiles,
      row, grid:{...pack.grid,nodes}};
    const bytes = [...files.values()].reduce((sum,blob) => sum + blob.size,0);
    signal?.throwIfAborted();
    await commit(meta.id, { ...meta, bytes, bounds:pack.area.bounds, z:pack.area.z },manifest,files,signal);
  }
  function commit(id, meta, manifest, files, signal) {
    savedVectors=undefined;
    return transaction([...stores,'areas','data'],'readwrite',async t => {
      const previous = await read(t.data.get(id));
      const prior = new Set(previous?.refs || []);
      for (const [hash,blob] of files || []) {
        if (prior.delete(hash)) continue;
        const pin = await read(t.pins.get(hash)) || {count:0,size:blob.size};
        if (!await read(t.files.count(hash))) t.files.put(blob,hash);
        pin.count++;
        t.pins.put(pin,hash);
      }
      for (const hash of prior) await unpin(t,hash);
      const entry=await read(t.areas.get(id));
      if (entry?.levels) {
        if (manifest) {
          meta.levels=entry.levels;
          meta.extraBytes=entry.extraBytes;
        } else {
          // Array keys share the existing store without colliding with
          // string manifest IDs. Reclaim every pin in this transaction.
          const range=IDBKeyRange.bound([id],[id,[]]);
          for (;;) {
            const rows=await read(t.data.getAll(range,128));
            if (!rows.length) break;
            for (const row of rows) {
              await unpin(t,row.hash);
              t.data.delete(row.id);
            }
          }
        }
      }
      signal?.throwIfAborted();
      if (!manifest) {
        t.areas.delete(id);
        t.data.delete(id);
        return;
      }
      t.data.put(manifest);
      t.areas.put(meta);
      const check = await read(t.data.get(id));
      if (check.at !== meta.at || check.refs.length !== files.size ||
          check.grid.nodes.length !== check.area.points.length ||
          Object.keys(check.tiles).length !== check.area.tiles.length) throw Error('Incomplete saved map');
      signal?.throwIfAborted();
    });
  }
  async function unpin(t,hash) {
    const pin=await read(t.pins.get(hash));
    if (!pin) throw Error('Missing saved file');
    if (--pin.count) t.pins.put(pin,hash);
    else { t.pins.delete(hash); await release(t,hash); }
  }
  const tileId=(id,kind,{z,x,y})=>[id,kind,z,x,y];
  function missing(id,kind,batch) {
    return transaction(['data'],'readonly',async t=>{
      const present=await Promise.all(batch.map(tile=>read(t.data.count(tileId(id,kind,tile)))));
      return batch.filter((_,i)=>!present[i]);
    });
  }
  async function saveDetails(id,level,items) {
    const hashes=await Promise.all(items.map(item=>identify(item.blob)));
    return transaction(['data','areas','files','pins'],'readwrite',async t=>{
      const entry=await read(t.areas.get(id));
      const row=entry?.levels?.find(r=>r.kind===level.kind && r.z===level.z);
      if (!row) throw Error('Area no longer available.');
      for (const [i,{tile,blob,gsi,partial}] of items.entries()) {
        const key=tileId(id,row.kind,tile);
        if (await read(t.data.count(key))) continue; // Also protects against a second tab.
        const hash=hashes[i];
        const pin=await read(t.pins.get(hash)) || {count:0,size:blob.size};
        if (!await read(t.files.count(hash))) t.files.put(blob,hash);
        pin.count++;
        t.pins.put(pin,hash);
        t.data.put({id:key,hash,gsi});
        row.done++;
        if (partial) row.partial=true;
        entry.extraBytes=(entry.extraBytes || 0)+blob.size;
      }
      t.areas.put(entry);
      return row.done;
    });
  }
  async function raster(t,hash,gsi) {
    if (!hash) return;
    const blob=await read(t.files.get(hash));
    if (!blob) return;
    known.set(blob,Promise.resolve(hash));
    return {blob,gsi};
  }
  // Read only the requested tile and its nearest saved parent. The returned
  // scale locates the correct quadrant when a download is still incomplete.
  async function detail(t,entry,kind,tile) {
    const rows=(entry.levels || []).filter(r=>r.kind===kind && r.done && r.z<=tile.z);
    for (const {z} of rows.reverse()) {
      const factor=2**(tile.z-z);
      const address={z,x:Math.floor(tile.x/factor),y:Math.floor(tile.y/factor)};
      const item=await read(t.data.get(tileId(entry.id,kind,address)));
      if (!item) continue;
      const result=await raster(t,item.hash,item.gsi);
      if (result) return {...result,factor};
    }
  }
  const detailTile=(pack,kind,tile)=>transaction(['data','files'],'readonly',t=>detail(t,pack,kind,tile));
  // In ordinary browsing read only the matching vector extract. Adjacent
  // display tiles share its decompression and the parsed geometry.
  let savedVectors;
  async function savedTopo({z,x,y}) {
    const n=2**z, u=(x+.5)/n, v=(y+.5)/n;
    const inside=([w,t,e,b])=>u>=w && u<=e && v>=t && v<=b;
    if (savedVectors?.until>Date.now() && inside(savedVectors.bounds)) return savedVectors.task;
    const hit=await transaction(['areas','data','files'],'readonly',async t=>{
      const entries=await read(t.areas.getAll());
      for (const entry of entries.sort((a,b)=>b.at-a.at)) {
        if (!entry.bounds || !inside(entry.bounds)) continue;
        const pack=await read(t.data.get(entry.id));
        const hash=pack.maps?.topo?.blob;
        if (hash) return {hash,bounds:entry.bounds,blob:await read(t.files.get(hash))};
      }
    });
    if (!hit?.blob) return;
    if (savedVectors?.hash!==hit.hash || savedVectors.until<=Date.now()) {
      savedVectors={hash:hit.hash,bounds:hit.bounds,until:Date.now()+30000,
        task:mapFiles.unpack(hit.blob).then(blob=>({blob}))};
    }
    return savedVectors.task;
  }
  // Browsing normally hits the source cache first. If that entry was
  // evicted, the matching area can still supply an offline raster without
  // opening all its weather, vector and terrain files.
  function fallback(kind,tile) {
    return transaction(['areas','data','files'],'readonly',async t=>{
      const entries=await read(t.areas.getAll());
      const n=2**tile.z;
      let best;
      for (const entry of entries.sort((a,b)=>b.at-a.at)) {
        if (!entry.bounds) continue;
        const [w,topy,e,b]=entry.bounds;
        if (tile.x>=e*n || tile.y>=b*n || tile.x+1<=w*n || tile.y+1<=topy*n) continue;
        let found=await detail(t,entry,kind,tile);
        if (!found) {
          const pack=await read(t.data.get(entry.id));
          const layer=kind==='terrain'?pack:pack.maps?.local?.[kind];
          if (!layer) continue;
          const factor=2**(tile.z-(layer.z ?? pack.area.z));
          if (factor<1) continue;
          const key=Math.floor(tile.x/factor)+'/'+Math.floor(tile.y/factor);
          const data=await raster(t,layer.tiles[key],pack.gsi?.includes(key));
          if (data) found={...data,factor};
        }
        if (found && (!best || found.factor<best.factor)) best=found;
        if (best?.factor===1) break;
      }
      return best;
    });
  }
  async function load(id) {
    const files = new Map();
    const pack = await transaction(['data','files','areas'],'readonly',async t => {
      const data = await read(t.data.get(id));
      if (data?.area?.zoom) data.levels=(await read(t.areas.get(id)))?.levels;
      await Promise.all((data?.refs || []).map(async hash => {
        const blob = await read(t.files.get(hash));
        if (!blob) throw Error('Incomplete saved map');
        files.set(hash,blob);
        known.set(blob,Promise.resolve(hash));
      }));
      return data;
    });
    if (!pack?.refs) return pack; // Original, self-contained offline areas.
    const parse = hash => files.get(hash).text().then(JSON.parse);
    for (const key of Object.keys(pack.tiles)) pack.tiles[key] = files.get(pack.tiles[key]);
    if (pack.maps?.topo) pack.maps.topo.blob=await mapFiles.unpack(files.get(pack.maps.topo.blob));
    for (const layer of [pack.maps?.image,...Object.values(pack.maps?.local || {})]) {
      if (!layer) continue;
      const tiles=layer.tiles;
      for (const key of Object.keys(tiles)) tiles[key]=files.get(tiles[key]);
    }
    pack.row = await parse(pack.row);
    pack.grid.nodes = await Promise.all(pack.grid.nodes.map(parse));
    if (pack.outdoor) pack.outdoor.files = await Promise.all(
      pack.outdoor.files.map(hash=>mapFiles.unpack(files.get(hash))));
    if (pack.ski) {
      await Promise.all(pack.ski.map(async hash=>files.set(hash,await mapFiles.unpack(files.get(hash)))));
      const rows = (await Promise.all(pack.ski.map(parse))).flat();
      if (pack.regional) {
        pack.skiFiles = pack.ski.map(hash => files.get(hash));
        const extent = skiData.extent(pack.area.bounds);
        pack.ski = rows.filter(row => skiData.intersects(skiData.decode(row),extent));
      } else pack.ski = rows;
    }
    return pack;
  }
  const list = () => transaction(['areas'],'readonly',async t =>
    (await read(t.areas.getAll())).sort((a,b) => b.at-a.at));
  const usage = kind => transaction(['totals'],'readonly',async t => await read(t.totals.get(kind)) || empty());
  // On an offline gap, locate nearby zooms without opening a transaction
  // for every possible child tile. Individual reads still check expiry.
  const basemapKeys = () => transaction(['catalog'],'readonly',async t =>
    new Set(await read(t.catalog.index('lru').getAllKeys(IDBKeyRange.bound(['basemap',0],['basemap',Infinity])))));
  const savedBytes = () => transaction(['pins','areas'],'readonly',async t => {
    // Bound the amount of metadata held in memory even for large regions.
    let bytes=0, range;
    for (;;) {
      const pins=await read(t.pins.getAll(range,512));
      for (const pin of pins) bytes+=pin.size;
      if (pins.length<512) break;
      const keys=await read(t.pins.getAllKeys(range,512));
      range=IDBKeyRange.lowerBound(keys.at(-1),true);
    }
    const old = (await read(t.areas.getAll())).filter(entry => !entry.bounds);
    return old.reduce((sum,item) => sum + (item.bytes ?? item.size ?? 0),bytes);
  });
  const keys = () => transaction(['catalog'],'readonly',async t =>
    (await read(t.catalog.index('lru').getAll(IDBKeyRange.bound(['terrain',0],['terrain',Infinity]))))
      .filter(row => row.size && deadline(row)>Date.now()).map(row => row.key));
  const outdoorIndex = () => transaction(['catalog'],'readonly',async t =>
    (await read(t.catalog.index('lru').getAll(rangeFor('outdoor'))))
      .filter(row => row.size && deadline(row)>Date.now()));
  return { savedTopo, missing, saveDetails, detailTile, fallback, outdoorIndex, open, list, load, save, find, put, discard, compactScene, retention, usage, savedBytes, keys, terrain, importTerrain,
    basemapKeys, trim:() => put(), remove:id=>commit(id) };
})();
