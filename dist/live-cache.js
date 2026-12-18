'use strict';
// Disposable, independent of forecast points, request history and saved areas.
// Store only successful public observations and images. Keys are hashes of
// the exact request (including run, frame, provider and projection).
const liveCache = (() => {
  const budget = () => typeof diskSpace === 'undefined' ? 32 * 1048576 : diskSpace.limit('live');
  const maxEntries = 4096;
  const maxPacked = 4 * 1024 * 1024, maxPackedEntries = 160, tileUnits = light3D ? 72 : 184;
  const stores = { tile: new Map(), radar: new Map(), station: new Map() };
  // Keep the far end of a timeline compressed so it cannot evict the nearest
  // decoded images. The persistent cache and saved areas have separate limits.
  const packed = new Map();
  function pack(id, entry) {
    const now = Date.now();
    packed.delete(id);
    if (!fresh(entry, now) || entry.blob.size > maxPacked) return;
    packed.set(id, entry);
    let bytes = 0;
    for (const [key, value] of [...packed].reverse()) {
      if (!fresh(value, now) || bytes + value.blob.size > maxPacked) packed.delete(key);
      else bytes += value.blob.size;
    }
    if (packed.size > maxPackedEntries) packed.delete(packed.keys().next().value);
  }
  let database, writable = false;
  function canPack(bytes, count) {
    return (writable && budget() > 0) || (bytes <= maxPacked && count <= maxPackedEntries);
  }
  function open() {
    if (!database) database = new Promise(resolve => {
      const req = indexedDB.open('luode-live', 1);
      let unavailable = false;
      const fail = () => {
        unavailable = true;
        clearTimeout(timer);
        resolve(null);
      };
      const timer = setTimeout(fail, 1200);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('meta', {keyPath: 'key'});
        req.result.createObjectStore('data');
      };
      req.onblocked = req.onerror = fail;
      req.onsuccess = () => {
        clearTimeout(timer);
        if (unavailable) return req.result.close();
        writable = !!globalThis.crypto?.subtle;
        req.result.onversionchange = () => { req.result.close(); database = null; writable = false; };
        resolve(req.result);
      };
    }).catch(() => null);
    return database;
  }
  async function digest(key) {
    try {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    } catch { return null; }
  }
  function fresh(entry, now) {
    return entry.at <= now && now < entry.expires;
  }
  // Inspect reusable data without touching LRU order, hit counts or expiry.
  function deadline(kind, provider, url) {
    const id = [kind, provider, url].join('|');
    const item = stores[kind].get(id);
    const entry = item?.ready ? item : packed.get(id);
    return entry && fresh(entry, Date.now()) ? entry.expires : 0;
  }
  // Only a hint for background work. Don't walk the entire disk cache again
  // on every seek. Foreground reads always check for the real payload.
  const recent = new Map();
  function recentSize(kind, provider, url) {
    const entry = recent.get([kind, provider, url].join('|'));
    return entry && fresh(entry, Date.now()) ? entry.size : 0;
  }
  function expires(headers, at, ttl) {
    const control = headers.get('cache-control') || '';
    if (/\b(no-store|private|no-cache)\b/i.test(control)) return at;
    const age = Math.max(0, Number(headers.get('age')) || 0);
    const max = /\bmax-age\s*=\s*"?(\d+)/i.exec(control);
    const until = Date.parse(headers.get('expires'));
    const limit = max ? at + (+max[1] - age) * 1000 : Number.isFinite(until) ? until : Infinity;
    return Math.min(at + ttl * 1000, limit);
  }
  // Inspect only small metadata records when enforcing the shared disk budget.
  function prune(rows, now, remove) {
    let count = 0, bytes = 0;
    const limit = budget();
    for (const row of rows.sort((a,b) => b.at - a.at)) {
      if (!fresh(row, now) || count >= maxEntries || bytes + row.size > limit) remove(row.key);
      else { count++; bytes += row.size; }
    }
    return bytes;
  }
  async function write(key, entry, trimOnly = false) {
    if ((!key && !trimOnly) || entry?.blob.size > 12000000) return;
    try {
      const db = await open();
      if (!db) return;
      if (typeof diskSpace !== 'undefined') await diskSpace.check();
      const tx = db.transaction(['meta', 'data'], 'readwrite');
      tx.onabort = () => {
        if (tx.error?.name === 'QuotaExceededError' && typeof diskSpace !== 'undefined') diskSpace.full();
        else writable = false;
      };
      const meta = tx.objectStore('meta'), data = tx.objectStore('data');
      const remove = id => { meta.delete(id); data.delete(id); };
      if (!trimOnly && !entry) remove(key);
      if (entry) {
        const {blob, at, expires} = entry;
        if (blob.size > budget()) return;
        meta.put({key, at, expires, size: blob.size, frame:entry.frame});
        data.put(entry, key);
      }
      const req = meta.getAll();
      let bytes;
      req.onsuccess = () => { bytes = prune(req.result, Date.now(), remove); };
      return new Promise(resolve => {
        tx.addEventListener('abort', resolve);
        tx.oncomplete = () => {
          if (typeof diskSpace !== 'undefined') diskSpace.report('live', bytes);
          resolve();
        };
      });
    } catch { writable = false; } // Private mode or storage pressure must not prevent live use.
  }
  async function lookup(key) {
    if (!key) return;
    try {
      const db = await open();
      if (!db) return;
      return await new Promise(resolve => {
        const req = db.transaction('data').objectStore('data').get(key);
        req.onerror = () => resolve();
        req.onsuccess = () => resolve(req.result);
      });
    } catch {}
  }
  async function load(url, opts, decode, item, id) {
    const {provider, label, ttl, reload, reserve, signal} = opts;
    function loaded(entry) {
      item.signal = null;
      item.ready = true;
      item.at = entry.at;
      item.expires = Math.min(entry.expires, entry.at + ttl * 1000);
      if (opts.kind !== 'station' && fresh(item, Date.now())) {
        recent.delete(id);
        recent.set(id, {at: item.at, expires: item.expires, size: entry.blob.size});
        if (recent.size > maxEntries) recent.delete(recent.keys().next().value);
      }
      if (opts.compact && stores[opts.kind].get(id) === item) {
        pack(id, {...entry, expires: item.expires});
        stores[opts.kind].delete(id);
      }
    }
    const compressed = !reload && packed.get(id);
    const key = await digest(id);
    const hit = !reload && (compressed || await lookup(key));
    signal?.throwIfAborted();
    if (hit && fresh(hit, Date.now()) && Date.now() - hit.at < ttl * 1000) {
      try {
        const result = await decode(hit.blob, hit.acquired);
        loaded(hit);
        apiMonitor.reused(provider, compressed ? 'memory' : 'device');
        return result;
      } catch {} // Re-fetch corrupt or incompatible records once.
    }
    packed.delete(id);
    recent.delete(id);
    if (hit) write(key);
    if (opts.offlineOnly || globalThis.navigator?.onLine === false) throw Error('Image or observation not stored');
    if (reserve && !reserve()) throw Error('Radar request limit');
    return apiMonitor.fetchJSON(url, signal || AbortSignal.timeout(22000),
      {provider, label, format: 'response', reload}, async response => {
        const at = Date.now(), blob = await response.blob();
        const acquired = response.headers.get('layer-time-actual');
        const result = await decode(blob, acquired);
        const entry = {at, expires: expires(response.headers, at, ttl), acquired, blob, frame:opts.frame};
        loaded(entry);
        if (entry.expires > Date.now()) write(key, entry);
        return result;
      });
  }
  function read(url, opts, decode) {
    const {provider, kind, units = 1, reload, ttl} = opts;
    const id = [kind, provider, url].join('|'), memory = stores[kind];
    const hit = memory.get(id), now = Date.now();
    memory.delete(id);
    if (!reload && hit && fresh(hit, now) && now - hit.at < ttl * 1000 && !hit.signal?.aborted) {
      memory.set(id, hit);
      apiMonitor.reused(provider, 'memory');
      return hit.task;
    }
    const item = {at: now, expires: now + ttl * 1000, units: opts.compact ? 0 : units, signal: opts.signal};
    item.task = load(url, opts, decode, item, id);
    memory.set(id, item);
    item.task.catch(() => { if (memory.get(id) === item) memory.delete(id); });
    const limit = kind === 'tile' ? tileUnits : kind === 'radar' ? 5 : 48;
    let cost = [...memory.values()].reduce((sum, entry) => sum + entry.units, 0);
    while (cost > limit) {
      const first = memory.keys().next().value;
      cost -= memory.get(first).units;
      memory.delete(first);
    }
    return item.task;
  }
  async function discard(kind, provider, url) {
    const id = [kind, provider, url].join('|');
    stores[kind].delete(id);
    packed.delete(id);
    recent.delete(id);
    write(await digest(id));
  }
  // Only the bundled public region and station lists. Always ask the server
  // online so a changed inventory is visible on the next visit.
  async function directory(file, provider, fetchList) {
    const key = await digest('directory|' + file);
    if (!navigator.onLine) {
      const saved = await lookup(key);
      if (!saved || !fresh(saved,Date.now())) throw Error('Directory unavailable offline');
      apiMonitor.reused(provider,'device');
      return JSON.parse(await saved.blob.text());
    }
    const list = await fetchList();
    if (Array.isArray(list)) {
      const at = Date.now(), blob = new Blob([JSON.stringify(list)]);
      write(key,{at,expires:at+86400000,blob});
    }
    return list;
  }
  // The frame index shares the tile's lifetime. No timeline request, URLs
  // from disk or station calls are sent to the network during replay.
  async function frames(layer, provider, kind, addresses) {
    const db = await open();
    if (!db) return [];
    const rows = await new Promise(resolve => {
      const req = db.transaction('meta').objectStore('meta').getAll();
      req.onerror = () => resolve([]);
      req.onsuccess = () => resolve(req.result.filter(item =>
        fresh(item, Date.now()) && item.frame?.layer === layer));
    });
    const keys = new Set(rows.map(item => item.key));
    const unique = new Map(rows.map(({frame}) => [frame.prefix, frame]));
    const hits = [];
    for (const f of unique.values()) {
      if (![f.t,f.run].every(Number.isFinite) || typeof f.prefix !== 'string') continue;
      const urls = addresses(f);
      const hashes = await Promise.all(urls.map(url => digest([kind,provider,url].join('|'))));
      if (hashes.some(hash => keys.has(hash))) hits.push({...f,offlineOnly:true});
    }
    return hits.sort((a,b) => a.t-b.t);
  }
  async function usage() {
    try {
      const db = await open();
      if (!db) return;
      return await new Promise(resolve => {
        const req = db.transaction('meta').objectStore('meta').getAll();
        req.onerror = () => resolve();
        req.onsuccess = () => resolve({
          count: req.result.length, bytes: req.result.reduce((sum, item) => sum + item.size, 0)
        });
      });
    } catch {}
  }
  return { read, discard, usage, frames, deadline, tileUnits, recentSize, directory, trim:() => write(null,null,true),
    get maxBytes() { return budget(); }, maxEntries, canPack };
})();
