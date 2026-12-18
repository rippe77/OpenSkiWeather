'use strict';
// Share decoded terrain and in-flight work. The disk cache and saved
// areas reference the same immutable files, with separate lifetimes.
const terrainCache = (() => {
  const day = 86400000;
  const retention = typeof deviceStore === 'undefined' ? 180 * day : deviceStore.retention;
  const recent = new Map(), pending = new Map(), pauses = new Map();
  let hits = 0, misses = 0, decodedBytes = 0;
  const connect = async () => {
    try { await deviceStore.open(); return deviceStore; } catch { return null; }
  };
  const lookup = (store, key, touch) => store.terrain(key, touch);
  function forget(key) {
    decodedBytes -= recent.get(key)?.value?.heights?.byteLength || 0;
    recent.delete(key);
  }
  function remember(key, entry) {
    forget(key);
    recent.set(key, entry);
    decodedBytes += entry.value?.heights?.byteLength || 0;
    // One decoded 512 px WebP costs as much RAM as four 256 px tiles.
    while (recent.size > 48 || decodedBytes > 12 * 1048576) forget(recent.keys().next().value);
    return entry.value;
  }
  async function persist(conn, row) {
    if (!conn) return;
    try { await conn.put('terrain', row); } catch { /* Continue with the decoded tile. */ }
  }

  // Limit requests per origin, including requests queued by a moving map.
  const queues = new Map();
  const surveys = new Set(['https://datacube.services.geo.ca', 'https://idt2-geoserver.regione.veneto.it']);
  async function schedule(origin, signal, run) {
    if (!queues.has(origin)) queues.set(origin, { active: 0, waiting: [], next: 0 });
    const q = queues.get(origin);
    if (q.active >= (surveys.has(origin) ? 2 : 6)) await new Promise(resolve => q.waiting.push(resolve));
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
      const regional = origin === 'https://tiles.mapterhorn.com' || surveys.has(origin);
      const timer = setTimeout(stop, surveys.has(origin) ? 8000 : regional ? 4500 : 10000);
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
        let ttl = Math.min(retention, seconds === undefined ? retention : seconds * 1000);
        let decoded;
        if (response.status === 304 && old) {
          decoded = { blob: old.blob, value: old.value };
          if (!maxAge) ttl = old.ttl ?? ttl;
        }
        else if (response.status === 404 && source.optional) {
          decoded = { blob: null, value: null };
        } else {
          if (!response.ok) throw Error('Elevation tile unavailable');
          decoded = await decode(await response.blob());
        }
        // A successful survey response may contain only NoData. Keep its
        // negative entry as briefly as a missing tile at the survey edge.
        if (decoded.blob === null) ttl = Math.min(ttl, 6 * 3600000);
        controller.signal.throwIfAborted();
        if (/no-store|no-cache/i.test(control) || !ttl) return decoded.value;
        const row = {
          key, blob: decoded.blob, size: decoded.blob?.size || 0, used: now, expires: now + ttl, ttl,
          keepUntil: now + (decoded.blob && !/must-revalidate/i.test(control) ? retention : ttl),
          etag: response.headers.get('ETag') || (response.status === 304 ? old.etag : null),
          modified: response.headers.get('Last-Modified') || (response.status === 304 ? old.modified : null),
        };
        remember(key, { ...row, value: decoded.value });
        await persist(conn, row);
        return decoded.value;
      } catch (error) {
        // A missing zoom is normal. After a network failure avoid paying
        // another timeout for every coarser level on the same host.
        if (regional && !signal.aborted && (controller.signal.aborted || error.name === 'TypeError'))
          pauses.set(origin, Math.max(pauses.get(origin) || 0, Date.now()+15000));
        throw error;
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
    if (row.expires <= Date.now() && !refreshing.has(key) &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)) {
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
    if (row) row.keepUntil ??= row.expires - (row.ttl || 0) + retention;
    if (row?.keepUntil>Date.now()) {
      try {
        const value = row.blob === null ? null : await source.restore(row.blob);
        return reuse(source, { ...row, value }, conn);
      } catch {} // Repair a corrupt record from its original provider.
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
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
    if (row.retry <= Date.now() || row.keepUntil <= Date.now()) {
      forget(key);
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
    const stats = conn && await conn.usage('terrain').catch(() => null);
    return { count: stats?.files || 0, bytes: stats?.bytes || 0, persistent: !!stats, hits, misses };
  }
  function peek(key) {
    const row = cached(key);
    if (row?.expires <= Date.now()) return;
    return row?.value;
  }
  return { get, usage, peek };
})();
