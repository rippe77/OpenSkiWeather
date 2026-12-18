'use strict';
// The replaceable terrain cache has no access to the saved-area database.
// Keep metadata separate so touching or pruning a tile never reads its PNG.
const terrainCache = (() => {
  const MiB = 1048576, day = 86400000, choices = [100, 250, 500, 1024];
  const storageKey = 'luode-terrain-limit';
  const recent = new Map(), pending = new Map(), pauses = new Map();
  let db, limit = 250, capacity = Infinity, hits = 0, misses = 0, writes = true;
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (choices.includes(saved)) limit = saved;
  } catch {}
  const budget = () => Math.min(limit * MiB, capacity);

  function transaction(conn, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(['meta', 'png', 'state'], mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
      action(tx.objectStore('meta'), tx.objectStore('png'), tx.objectStore('state'), value => result = value);
    });
  }
  const totals = conn => transaction(conn, 'readonly', (_, __, state, done) => {
    state.get('total').onsuccess = e => done(e.target.result || { count: 0, bytes: 0 });
  });
  // Serialize accounting, replacement and LRU eviction across tabs.
  function store(conn, record, target = budget()) {
    return transaction(conn, 'readwrite', (meta, png, state) => {
      state.get('total').onsuccess = e => {
        const total = e.target.result || { count: 0, bytes: 0 };
        function prune() {
          if (total.bytes <= target && total.count <= 20000) return state.put(total, 'total');
          meta.index('used').openCursor().onsuccess = event => {
            const cursor = event.target.result;
            if (!cursor || (total.bytes <= target && total.count <= 20000)) {
              state.put(total, 'total');
              return;
            }
            total.bytes -= cursor.value.size;
            if (cursor.value.size) total.files--;
            total.count--;
            png.delete(cursor.primaryKey);
            cursor.delete();
            cursor.continue();
          };
        }
        if (!record) return prune();
        const { blob, ...row } = record;
        meta.get(row.key).onsuccess = event => {
          const old = event.target.result;
          total.bytes += row.size - (old?.size || 0);
          total.files = (total.files || 0) + Number(row.size > 0) - Number(old?.size > 0);
          if (!old) total.count++;
          meta.put(row);
          png.put(blob, row.key);
          prune();
        };
      };
    });
  }
  async function open() {
    const conn = await new Promise((resolve, reject) => {
      const request = indexedDB.open('luode-terrain', 1);
      request.onupgradeneeded = () => {
        const d = request.result;
        d.createObjectStore('meta', { keyPath: 'key' }).createIndex('used', 'used');
        d.createObjectStore('png');
        d.createObjectStore('state');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(Error('Terrain storage blocked'));
    });
    conn.onversionchange = () => { conn.close(); db = null; };
    try {
      const { quota, usage } = await navigator.storage.estimate();
      const { bytes } = await totals(conn);
      if (Number.isFinite(quota - usage)) capacity = Math.max(0, Math.floor((quota - usage + bytes) / 4));
    } catch {}
    await store(conn);
    return conn;
  }
  const connect = () => db ??= open().catch(() => null);
  function lookup(conn, key, touchOnly = false) {
    return transaction(conn, 'readwrite', (meta, png, _, done) => {
      meta.get(key).onsuccess = event => {
        const row = event.target.result;
        if (!row) return;
        row.used = Date.now();
        meta.put(row);
        if (!touchOnly) png.get(key).onsuccess = e => done({ ...row, blob: e.target.result });
      };
    });
  }
  function remember(key, entry) {
    recent.delete(key);
    recent.set(key, entry);
    while (recent.size > 48) recent.delete(recent.keys().next().value);
    return entry.value;
  }
  async function persist(conn, row) {
    if (!conn || !writes || row.size > budget()) return;
    try {
      await store(conn, row);
    } catch (error) {
      // Leave space for the user's saved areas even if the quota shrinks.
      if (error?.name === 'QuotaExceededError') {
        try {
          capacity = Math.floor((await totals(conn)).bytes / 2);
          await store(conn);
          return;
        } catch {}
      }
      writes = false;
    }
  }

  // Limit requests per origin, including requests queued by a moving map.
  const queues = new Map();
  async function schedule(origin, signal, run) {
    if (!queues.has(origin)) queues.set(origin, { active: 0, waiting: [], next: 0 });
    const q = queues.get(origin);
    if (q.active >= 6) await new Promise(resolve => q.waiting.push(resolve));
    q.active++;
    try {
      signal.throwIfAborted();
      if (origin === 'https://data.geopf.fr') {
        const wait = Math.max(0, q.next - performance.now());
        q.next = performance.now() + wait + 250;
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      }
      signal.throwIfAborted();
      if (Date.now() < pauses.get(origin)) throw Error('Terrain provider paused');
      return await run();
    } finally {
      q.active--;
      q.waiting.shift()?.();
    }
  }
  async function download(source, old, signal, conn) {
    const { key, url, decode } = source;
    const origin = new URL(url).origin;
    return schedule(origin, signal, async () => {
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(stop, 10000);
      try {
        // Use the browser HTTP cache's validators where CORS disallows
        // explicit headers. A conditional 304 keeps the original bytes.
        const headers = old?.etag ? { 'If-None-Match': old.etag } :
          old?.modified ? { 'If-Modified-Since': old.modified } : null;
        const request = extra => fetch(url, {
          signal: controller.signal, credentials: 'omit', cache: old ? 'no-cache' : 'default', ...extra,
        });
        let response;
        try { response = await request(headers ? { headers } : {}); }
        catch (error) {
          if (!headers || controller.signal.aborted) throw error;
          response = await request({});
        }
        if (response.status === 429 || response.status === 503) {
          const retry = response.headers.get('Retry-After');
          const ms = Number(retry) * 1000 || Date.parse(retry) - Date.now();
          pauses.set(origin, Date.now() + Math.max(60000, ms || 0));
        }
        const now = Date.now(), control = response.headers.get('Cache-Control') || '';
        // Kartverket returns hh:mm:ss instead of seconds.
        const maxAge = /(?:^|,)\s*max-age=(\d+(?::\d\d:\d\d)?)\s*(?:,|$)/i.exec(control);
        const seconds = maxAge?.[1].split(':').reduce((n, v) => n*60 + Number(v), 0);
        let ttl = Math.min(90 * day, seconds === undefined ? 90 * day : seconds * 1000);
        let decoded;
        if (response.status === 304 && old) {
          decoded = { blob: old.blob, value: old.value };
          if (!maxAge) ttl = old.ttl ?? ttl;
        }
        else if (response.status === 404 && source.optional) {
          decoded = { blob: null, value: null };
          ttl = Math.min(ttl, 6 * 3600000);
        } else {
          if (!response.ok) throw Error('Elevation tile unavailable');
          decoded = await decode(await response.blob());
        }
        controller.signal.throwIfAborted();
        if (/no-store|no-cache/i.test(control) || !ttl) return decoded.value;
        const row = {
          key, blob: decoded.blob, size: decoded.blob?.size || 0, used: now, expires: now + ttl, ttl,
          etag: response.headers.get('ETag') || (response.status === 304 ? old.etag : null),
          modified: response.headers.get('Last-Modified') || (response.status === 304 ? old.modified : null),
        };
        remember(key, { ...row, value: decoded.value });
        await persist(conn, row);
        return decoded.value;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      }
    });
  }
  const refreshing = new Set();
  function reuse(source, row, conn) {
    hits++;
    const key = source.key;
    if (row.expires <= Date.now() && !refreshing.has(key)) {
      refreshing.add(key);
      download(source, row, new AbortController().signal, conn).catch(() => {
        row.expires = Date.now() + 60000;
      }).finally(() => refreshing.delete(key));
    }
    return remember(key, row);
  }
  async function read(source, signal) {
    const { key } = source;
    const conn = await connect();
    const row = conn && await lookup(conn, key).catch(() => null);
    signal.throwIfAborted();
    if (row) {
      try {
        const value = row.blob === null ? null : await source.restore(row.blob);
        return reuse(source, { ...row, value }, conn);
      } catch {} // Repair a corrupt record from its original provider.
    }
    misses++;
    try {
      return await download(source, null, signal, conn);
    } catch (error) {
      // Avoid repeatedly probing the same unavailable upstream while a
      // pointer moves. Transport failures are never written to IndexedDB.
      if (!source.optional || signal.aborted) throw error;
      return remember(key, { value: null, retry: Date.now() + 30000 });
    }
  }

  function cached(key) {
    const row = recent.get(key);
    if (!row) return;
    if (row.retry <= Date.now()) {
      recent.delete(key);
      return;
    }
    // Keep hot tiles near the end of both LRUs without a write per frame.
    if (Date.now() - row.used >= 1000) {
      row.used = Date.now();
      remember(key, row);
      connect().then(conn => conn && lookup(conn, key, true)).catch(() => {});
    }
    return row;
  }
  // A cancelled hover must not abort a tile still needed by another layer.
  function get(source, signal) {
    signal.throwIfAborted();
    const { key } = source;
    const row = cached(key);
    if (row) return connect().then(conn => reuse(source, row, conn));
    let job = pending.get(key);
    if (!job) {
      const controller = new AbortController();
      job = { controller, users: 0, task: read(source, controller.signal) };
      pending.set(key, job);
    } else hits++;
    job.users++;
    return new Promise((resolve, reject) => {
      function release() {
        signal.removeEventListener('abort', abort);
        if (!--job.users) {
          pending.delete(key);
          job.controller.abort();
        }
      }
      function abort() { release(); reject(signal.reason); }
      signal.addEventListener('abort', abort, { once: true });
      job.task.then(value => {
        if (!signal.aborted) { release(); resolve(value); }
      }, error => {
        if (!signal.aborted) { release(); reject(error); }
      });
    });
  }
  async function usage() {
    const conn = await connect();
    const stats = conn && await totals(conn).catch(() => null);
    return { count: stats?.files || 0, bytes: stats?.bytes || 0, persistent: !!stats && writes && budget() > 0,
      bytesLimit: budget(), limit, hits, misses };
  }
  async function resize(size) {
    if (!choices.includes(size)) return;
    limit = size;
    try { localStorage.setItem(storageKey, String(limit)); } catch {}
    const conn = await connect();
    if (conn) await store(conn).catch(() => { writes = false; });
  }
  function peek(key) {
    const row = cached(key);
    if (row?.expires <= Date.now()) return;
    return row?.value;
  }
  return { get, usage, resize, peek };
})();
