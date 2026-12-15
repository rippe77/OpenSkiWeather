'use strict';
// Disposable, independent of forecast points, request history and saved areas.
// Store only successful public observations and images. Keys are hashes of
// the exact request (including run, frame, provider and projection).
const liveCache = (() => {
  const maxBytes = 32 * 1024 * 1024, maxEntries = 160;
  const stores = { tile: new Map(), radar: new Map(), station: new Map() };
  let database;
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
        req.result.onversionchange = () => { req.result.close(); database = null; };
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
    for (const row of rows.sort((a,b) => b.at - a.at)) {
      if (!fresh(row, now) || count >= maxEntries || bytes + row.size > maxBytes) remove(row.key);
      else { count++; bytes += row.size; }
    }
  }
  async function write(key, entry) {
    if (!key || entry?.blob.size > 12000000) return;
    try {
      const db = await open();
      if (!db) return;
      const tx = db.transaction(['meta', 'data'], 'readwrite');
      const meta = tx.objectStore('meta'), data = tx.objectStore('data');
      const remove = id => { meta.delete(id); data.delete(id); };
      if (!entry) return remove(key);
      const {blob, at, expires} = entry;
      meta.put({key, at, expires, size: blob.size});
      data.put(entry, key);
      const req = meta.getAll();
      req.onsuccess = () => prune(req.result, Date.now(), remove);
    } catch {} // Private mode or storage pressure must not prevent live use.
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
    const key = await digest(id);
    const hit = !reload && await lookup(key);
    signal?.throwIfAborted();
    if (hit && fresh(hit, Date.now()) && Date.now() - hit.at < ttl * 1000) {
      try {
        const result = await decode(hit.blob, hit.acquired);
        item.signal = null;
        item.at = hit.at;
        item.expires = Math.min(hit.expires, hit.at + ttl * 1000);
        apiMonitor.reused(provider, 'device');
        return result;
      } catch {} // Re-fetch corrupt or incompatible records once.
    }
    if (hit) write(key);
    if (reserve && !reserve()) throw Error('Radar request limit');
    return apiMonitor.fetchJSON(url, signal || AbortSignal.timeout(22000),
      {provider, label, format: 'response', reload}, async response => {
        const at = Date.now(), blob = await response.blob();
        const acquired = response.headers.get('layer-time-actual');
        const result = await decode(blob, acquired);
        item.signal = null;
        item.at = at;
        item.expires = expires(response.headers, at, ttl);
        if (item.expires > Date.now()) write(key, {at, expires: item.expires, acquired, blob});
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
    const item = {at: now, expires: now + ttl * 1000, units, signal: opts.signal};
    item.task = load(url, opts, decode, item, id);
    memory.set(id, item);
    item.task.catch(() => { if (memory.get(id) === item) memory.delete(id); });
    const limit = kind === 'tile' ? (light3D ? 72 : 184) : kind === 'radar' ? 5 : 48;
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
    write(await digest(id));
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
  return { read, discard, usage };
})();
