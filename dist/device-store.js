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
    return Math.max(0, Math.floor(Math.min(5120 * MiB, quota * 0.3, (quota - usage - reserve) / 3)));
  }
  async function check(force = false) {
    if (pending) return pending;
    if (!force && Date.now() < next) return;
    next = Date.now() + 30000;
    pending = (async () => {
      try {
        const available = allowance(await navigator.storage.estimate());
        if (!force && available < ceiling) shrink();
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
  // An animation cannot displace the entire terrain or route collection.
  const share = { terrain: 0.45, live: 0.32, ski: 0.08, weather: 0.15 };
  function limit(kind) {
    const total = Math.min(ceiling,pressure);
    const standard = Math.min(1536*MiB,Math.floor(total*0.6));
    const basemaps = Math.floor((total-standard)/3);
    if (kind==='basemap') return basemaps;
    return kind==='satellite' ? total-standard-basemaps : Math.floor(standard*share[kind]);
  }
  return { check, limit, full, watch:fn => { onShrink = fn; } };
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
    if (row.kind === 'ski') return row.used + retention;
    if (row.kind === 'terrain') return row.size ? row.expires - (row.ttl || 0) + retention : row.expires;
    return Infinity;
  }
  async function drop(t, total, row) {
    t.catalog.delete(row.key);
    total.count--;
    total.bytes -= row.size;
    if (row.size) total.files--;
    await release(t, row.id);
  }
  async function discard(key,id) {
    return transaction(stores,'readwrite',async t => {
      const row = await read(t.catalog.get(key));
      if (!row || row.id !== id) return;
      const total = await read(t.totals.get(row.kind));
      await drop(t,total,row);
      t.totals.put(total,row.kind);
    });
  }
  // A background conversion may finish after eviction, refresh or another
  // tab's conversion. Replace only the original TCI bytes in one transaction.
  async function compactScene(key,at,blob) {
    if (!blob?.size || blob.type!=='image/webp') return;
    const id = await identify(blob);
    return transaction(stores,'readwrite',async t => {
      const row = await read(t.catalog.get(key));
      const now = Date.now();
      if (row?.kind!=='satellite' || row.at!==at || row.codec || row.size<=blob.size ||
          row.expires<=now || deadline(row)<=now) return;
      const total = await read(t.totals.get(row.kind));
      if (!await read(t.files.count(id))) t.files.put(blob,id);
      t.catalog.put({...row,id,size:blob.size,codec:'webp'});
      total.bytes += blob.size-row.size;
      t.totals.put(total,row.kind);
      await release(t,row.id);
      return true;
    });
  }
  async function find(key, touchOnly = false) {
    return transaction(['catalog','files'], 'readwrite', async t => {
      const row = await read(t.catalog.get(key));
      if (!row || deadline(row)<=Date.now()) return;
      row.keepUntil ??= deadline(row);
      row.used = Date.now();
      t.catalog.put(row);
      if (touchOnly) return;
      const blob = row.id ? await read(t.files.get(row.id)) : null;
      if (row.id && !blob) return;
      if (blob) known.set(blob, Promise.resolve(row.id));
      return {...row, blob};
    });
  }
  async function trim(t, kind, total, target) {
    const index = t.catalog.index('lru');
    while (total.bytes > target || total.count > 20000) {
      const rows = await read(index.getAll(IDBKeyRange.bound([kind,0],[kind,Infinity]), 64));
      if (!rows.length) break;
      for (const row of rows) {
        if (total.bytes <= target && total.count <= 20000) break;
        await drop(t,total,row);
      }
    }
    t.totals.put(total,kind);
  }
  const empty = () => ({count:0, bytes:0, files:0});
  const swept = new Set();
  async function put(kind, row, migrating = false) {
    await diskSpace.check();
    const target = diskSpace.limit(kind);
    if (row && (!target || row.blob?.size > target)) return;
    const id = row?.blob ? await identify(row.blob) : null;
    await transaction(stores,'readwrite', async t => {
      const total = await read(t.totals.get(kind)) || empty();
      if (!row && !swept.has(kind) && ['terrain','ski','satellite','basemap'].includes(kind)) {
        const range = IDBKeyRange.bound([kind,0],[kind,Infinity]);
        const entries = await read(t.catalog.index('lru').getAll(range));
        const now = Date.now();
        for (const entry of entries) if (deadline(entry)<=now) await drop(t,total,entry);
        swept.add(kind);
      }
      if (row) {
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
      await trim(t,kind,total,target);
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
    const ski = pack.skiFiles ? await Promise.all(pack.skiFiles.map(add)) : pack.ski ? [await json(pack.ski)] : null;
    const refs = [...files.keys()];
    const manifest = {...pack, refs, tiles, ski, skiFiles:undefined, regional:!!pack.skiFiles,
      row, grid:{...pack.grid,nodes}};
    const bytes = [...files.values()].reduce((sum,blob) => sum + blob.size,0);
    signal?.throwIfAborted();
    await commit(meta.id, { ...meta, bytes, bounds:pack.area.bounds, z:pack.area.z },manifest,files,signal);
  }
  function commit(id, meta, manifest, files, signal) {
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
      for (const hash of prior) {
        const pin = await read(t.pins.get(hash));
        if (!pin) throw Error('Missing saved file');
        if (--pin.count) t.pins.put(pin,hash);
        else { t.pins.delete(hash); await release(t,hash); }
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
  async function load(id) {
    const files = new Map();
    const pack = await transaction(['data','files'],'readonly',async t => {
      const data = await read(t.data.get(id));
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
    pack.row = await parse(pack.row);
    pack.grid.nodes = await Promise.all(pack.grid.nodes.map(parse));
    if (pack.ski) {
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
    const pins = await read(t.pins.getAll());
    const old = (await read(t.areas.getAll())).filter(entry => !entry.bounds);
    return [...pins,...old].reduce((sum,item) => sum + (item.bytes ?? item.size ?? 0),0);
  });
  const keys = () => transaction(['catalog'],'readonly',async t =>
    (await read(t.catalog.index('lru').getAll(IDBKeyRange.bound(['terrain',0],['terrain',Infinity]))))
      .filter(row => row.size && deadline(row)>Date.now()).map(row => row.key));
  return { open, list, load, save, find, put, discard, compactScene, retention, usage, savedBytes, keys, terrain, importTerrain,
    basemapKeys, remove:id=>commit(id) };
})();
