'use strict';
// A separate disposable store keeps routine browsing independent of offline packs.
const weatherCache = (() => {
  // All model namespaces share one eviction budget. Never multiply storage
  // by the number of models. Forecast payloads are packed on disk below.
  const maxPoints = 24000,
    memoryLimit = 600,
    lifetime = 60 * 60000,
    day = 86400000;
  const ageLimit = (key) => (key.startsWith('history-grid-v1/') ? day : lifetime);
  const forecast = /^(?:forecast|elevation)-v1(?:@|\/|$)/;
  const named = /^(?:forecast|elevation)-v1@([a-z0-9_]+)(?:\/|$)/;
  // Best Match keeps its unqualified forecast and elevation keys.
  function coordinates(key) {
    return key.split('/')[key.startsWith('elevation-') ? 2 : 1]?.split(',').map(Number);
  }
  // Retention is only for display. A saved value never satisfies a refresh,
  // a supplement, a new offline pack or an in-flight request after cutover.
  function displayable(key, at, now = Date.now(), ll) {
    if (!Number.isFinite(at) || at > now) return false;
    const age = now - at;
    if (!forecast.test(key)) return age < ageLimit(key);
    // Verified intervals range from one to twelve hours. Skip coordinate
    // parsing and model projections for the common case of recent samples.
    if (age < 2 * lifetime) return true;
    if (age >= day) return false;
    const id = named.exec(key)?.[1];
    return age < modelRuns.displayAge(id, id ? undefined : ll ?? coordinates(key));
  }
  function since(key, now = Date.now(), ll) {
    const model = named.exec(key);
    if (model) return modelRuns.since(model[1], now);
    if (forecast.test(key)) return modelRuns.bestSince(ll ?? coordinates(key), now);
    return now - ageLimit(key) + 1;
  }
  function freshAt(key, at, now = Date.now(), ll) {
    return at <= now && at >= since(key, now, ll);
  }
  const memory = new Map(),
    pending = new Map();
  let db,
    available = true,
    pruneTimer,
    activeBatches = 0;
  const waiting = [];

  // A separate key-only table allows upgrading a full cache without
  // deserializing any hourly series. Preserve slashes in history groups.
  const scale = 1024;
  function indexPoint(cells,key) {
    const split = key.lastIndexOf('/');
    const ll = key.slice(split+1).split(',').map(Number);
    if (ll.length !== 2 || !ll.every(Number.isFinite)) return;
    const [x,y] = world({lat:ll[0],lng:ll[1]});
    cells.put({key,group:key.slice(0,split),x:Math.floor((x-Math.floor(x))*scale),y:Math.floor(y*scale)});
  }
  function regions(group,[west,north,east,south]) {
    // Pad for four-decimal coordinate keys and dyadic grid snapping.
    const left = Math.floor(west*scale)-1, right = Math.floor(east*scale)+1;
    const ranges = [];
    if (right-left > 48) {
      // Wider views use a single group range instead of hundreds of requests.
      ranges.push(IDBKeyRange.bound([group],[group,[]]));
    } else for (let col = left; col <= right; col++) {
      const x = ((col%scale)+scale)%scale;
      ranges.push(IDBKeyRange.bound([group,x,Math.floor(north*scale)-1],[group,x,Math.floor(south*scale)+1]));
    }
    return ranges;
  }
  function connect() {
    if (!db)
      db = new Promise((resolve) => {
        let timer;
        const unavailable = () => {
          clearTimeout(timer);
          available = false;
          resolve(null);
        };
        timer = setTimeout(unavailable, 2000);
        try {
          const open = indexedDB.open('luode-weather', 2);
          open.onupgradeneeded = ({oldVersion}) => {
            // Building the index on a full v1 store can take longer than
            // opening a connection. Don't disable the cache mid-upgrade.
            clearTimeout(timer);
            if (!oldVersion) for (const name of ['points', 'requests']) {
              const store = open.result.createObjectStore(name, { keyPath: 'key' });
              store.createIndex('at', 'at');
            }
            const cells = open.result.createObjectStore('cells',{keyPath:'key'});
            cells.createIndex('region',['group','x','y']);
            if (oldVersion) {
              const points = open.transaction.objectStore('points');
              function migrate(after) {
                const keys = points.getAllKeys(after,512);
                keys.onsuccess = () => {
                  for (const key of keys.result) indexPoint(cells,key);
                  if (keys.result.length===512) migrate(IDBKeyRange.lowerBound(keys.result.at(-1),true));
                };
              }
              migrate();
            }
          };
          open.onerror = open.onblocked = unavailable;
          open.onsuccess = () => {
            clearTimeout(timer);
            if (!available) {
              open.result.close();
              return;
            }
            open.result.onversionchange = () => {
              open.result.close();
              db = null;
            };
            resolve(open.result);
          };
        } catch {
          unavailable();
        }
      });
    return db;
  }

  async function transaction(name, mode, run) {
    const database = await connect();
    if (!database) return;
    try {
      return await new Promise((resolve, reject) => {
        const tx = database.transaction(name === 'points' ? ['points','cells'] : name, mode);
        if (typeof deviceSpeed !== 'undefined') deviceSpeed.track(tx,mode);
        tx.onabort = () => reject(tx.error);
        const result = run(tx.objectStore(name));
        tx.oncomplete = () => resolve(result?.());
      });
    } catch (error) {
      if (error?.name === 'QuotaExceededError' && typeof diskSpace !== 'undefined') diskSpace.full();
      else available = false;
    }
  }

  // Bulk key reads avoid one cursor round trip per expired sample. Keep
  // daily summaries on their longer clock and apply the cap oldest first.
  function prune() {
    clearTimeout(pruneTimer);
    pruneTimer = null;
    const now = Date.now();
    const pointLimit = typeof diskSpace === 'undefined' ? maxPoints :
      Math.min(maxPoints, Math.floor(diskSpace.limit('weather') / diskSpace.pointBytes));
    transaction('requests', 'readwrite', (store) => {
      const old = store.index('at').getAllKeys(IDBKeyRange.upperBound(now - day));
      old.onsuccess = () => old.result.forEach((key) => store.delete(key));
    });
    return transaction('points', 'readwrite', (store) => {
      const cells = store.transaction.objectStore('cells');
      const remove = key => { store.delete(key); cells.delete(key); };
      const index = store.index('at');
      const old = index.getAllKeys(IDBKeyRange.upperBound(now - day));
      const hourly = index.getAllKeys(IDBKeyRange.bound(now - day, now - lifetime, true, false));
      const count = store.count();
      let retained;
      count.onsuccess = () => {
        let remaining = count.result;
        const expired = new Set(old.result);
        // Keep the 24 h physical cap. The shorter per-coordinate display
        // deadlines are checked on read, without decoding rows during pruning.
        for (const key of hourly.result) if (!forecast.test(key) && ageLimit(key) === lifetime) expired.add(key);
        remaining -= expired.size;
        retained = Math.min(remaining, pointLimit);
        if (remaining === 0 && count.result) {
          store.clear();
          cells.clear();
          return;
        }
        expired.forEach(remove);
        if (remaining <= pointLimit) return;
        const excess = index.getAllKeys(null, remaining - pointLimit);
        excess.onsuccess = () => excess.result.forEach(remove);
      };
      return () => reportPoints(retained);
    });
  }
  function reportPoints(count) {
    if (typeof diskSpace !== 'undefined') diskSpace.report('weather', count * diskSpace.pointBytes);
  }
  function save(table, values) {
    if (!pruneTimer) pruneTimer = setTimeout(prune, 12000);
    if (typeof diskSpace !== 'undefined') {
      diskSpace.check();
      if (table === 'points' && !diskSpace.limit('weather')) return;
    }
    return transaction(table, 'readwrite', (store) => {
      for (const v of values) {
        store.put(v);
        if (table === 'points') indexPoint(store.transaction.objectStore('cells'),v.key);
      }
      if (table === 'points' && typeof diskSpace !== 'undefined') {
        const count = store.count();
        return () => reportPoints(count.result);
      }
    });
  }
  function requests() {
    return transaction('requests', 'readonly', (store) => {
      const all = store.index('at').getAll(IDBKeyRange.lowerBound(Date.now() - day));
      return () => all.result;
    });
  }
  // Zigzag deltas favour slowly varying weather series. Zero marks a gap
  // and leaves the previous value intact. Keep the typed array when the
  // extra metadata would outweigh the savings.
  function encodeSeries(values,wide) {
    const none = wide ? -2147483648 : -32768;
    const Type = wide ? Int32Array : Int16Array;
    const fixed = Type.from(values, v => v == null ? none : Math.round(v*100));
    if (fixed.byteLength < 64) return fixed;
    const bytes = [];
    let prev = 0;
    for (const v of fixed) {
      if (v === none) { bytes.push(0); continue; }
      const diff = v-prev;
      prev = v;
      let word = diff<0 ? -diff*2 : diff*2+1;
      while (word>=128) {
        bytes.push(128 | (word & 127));
        word >>>= 7;
      }
      bytes.push(word);
    }
    return bytes.length+32 < fixed.byteLength ? {delta:Uint8Array.from(bytes),length:fixed.length} : fixed;
  }
  function decodeSeries(bytes) {
    const values = [];
    let prev = 0, word = 0, shift = 0;
    for (const b of bytes) {
      word |= (b & 127) << shift;
      if (b & 128) { shift+=7; continue; }
      if (!word) values.push(null);
      else {
        prev += word & 1 ? word>>>1 : -(word>>>1);
        values.push(prev/100);
      }
      word = shift = 0;
    }
    return values;
  }
  // Compact the large hourly series without changing precision or nulls.
  function pack(entry) {
    if (!entry.row?.hourly) return entry;
    const { hourly, ...row } = entry.row;
    const arrays = {};
    for (const [field, values] of Object.entries(hourly)) {
      if (field === 'time' && values.length && values.every((v, i) => v === values[0] + i * 3600)) {
        arrays.time = { start: values[0], hours: values.length };
        continue;
      }
      if (field === 'time') {
        arrays.time = values;
        continue;
      }
      const scaled = values.every(
        (v) =>
          v == null ||
          (Number.isFinite(v) && Math.abs(v) < 32767 && Math.abs(Math.round(v * 100) - v * 100) < 1e-6),
      );
      if (!scaled) {
        arrays[field] = values;
        continue;
      }
      arrays[field] = encodeSeries(values,values.some(v=>Math.abs(v)>327));
    }
    return { ...entry, row, arrays };
  }
  function unpack(entry) {
    if (!entry?.arrays) return entry;
    const { arrays, ...stored } = entry;
    const hourly = {};
    for (const [field, a] of Object.entries(arrays)) {
      if (field === 'time' && Number.isInteger(a.hours))
        hourly.time = Array.from({ length: a.hours }, (_, i) => a.start + 3600 * i);
      else if (ArrayBuffer.isView(a?.delta)) {
        hourly[field] = decodeSeries(a.delta);
        if (hourly[field].length !== a.length) return;
      } else if (ArrayBuffer.isView(a)) {
        const none = a.BYTES_PER_ELEMENT === 4 ? -2147483648 : -32768;
        hourly[field] = Array.from(a, (v) => (v === none ? null : v / 100));
      } else hourly[field] = a;
    }
    return { ...stored, row: { ...stored.row, hourly } };
  }
  function remember(entry) {
    memory.delete(entry.key);
    memory.set(entry.key, entry);
    if (memory.size > memoryLimit) memory.delete(memory.keys().next().value);
  }
  // The index scan reads keys only. Decode series only for points inside
  // this map, in the same forecast or history time zone and date window.
  function nearby(group, wanted, accept, alive, { memoryOnly, known, includeSaved, diskOnly, bounds } = {}) {
    const prefix = group + '/',
      now = Date.now(), limit = now - (forecast.test(group) ? day : ageLimit(group)) + 1;
    const eligible = includeSaved ? displayable : freshAt;
    const seen = new Set();
    function take(entry) {
      if (
        !entry ||
        !alive() ||
        !entry.key.startsWith(prefix) ||
        entry.at > now ||
        entry.at < limit
      )
        return;
      const key = entry.key.slice(prefix.length);
      if (!wanted(key) || !eligible(entry.key, entry.at, now)) return;
      seen.add(entry.key);
      accept(key, entry);
    }
    if (!diskOnly) for (const entry of memory.values()) take(entry);
    if (memoryOnly) return;
    return transaction('points', 'readonly', (store) => {
      const requests = bounds
        ? regions(group,bounds).map(range => store.transaction.objectStore('cells').index('region').getAllKeys(range))
        : [store.index('at').getAllKeys(IDBKeyRange.lowerBound(limit))];
      requests.at(-1).onsuccess = () => {
        if (!alive()) return;
        const keys = requests.flatMap(req => req.result).filter(
          (key) =>
            key.startsWith(prefix) &&
            !seen.has(key) &&
            !known?.(key.slice(prefix.length)) &&
            wanted(key.slice(prefix.length)),
        );
        // A small rolling window avoids queuing thousands of obsolete reads after a pan.
        function next() {
          if (!alive() || !keys.length) return;
          const get = store.get(keys.pop());
          get.onsuccess = () => {
            take(unpack(get.result));
            next();
          };
        }
        for (let i = 0; i < 12; i++) next();
      };
    });
  }
  async function counts() {
    return transaction('points', 'readonly', (store) => {
      const req = store.index('at').getAllKeys(IDBKeyRange.lowerBound(Date.now() - day));
      return () => {
        const all = new Map();
        for (const k of req.result) {
          const id = k.match(/@([a-z0-9_]+)/)?.[1] || 'best_match';
          all.set(id, (all.get(id) || 0) + 1);
        }
        return all;
      };
    });
  }
  async function occupancy() {
    return transaction('points', 'readonly', (store) => {
      const count = store.count();
      return () => count.result;
    });
  }
  function pointKey(group, ll) {
    // Match the exact precision sent to Open-Meteo, independent of camera or layer.
    return group + '/' + ll.map((c) => c.toFixed(4)).join(',');
  }
  function fresh(entry, valid) {
    return entry && freshAt(entry.key, entry.at) && valid(entry.row);
  }
  // An explicitly empty column is a provider result. An absent column
  // hasn't been requested yet. Daily summaries share a date-window key.
  function hasField(row, field) {
    return Array.isArray(row) ? row.some(d => d && Object.hasOwn(d, field)) :
      !!row?.hourly && Object.hasOwn(row.hourly, field);
  }
  function coversFields(row, fields) {
    return !fields || fields.every(f => hasField(row, f));
  }
  function combine(previous, entry) {
    const a = previous.row, b = entry.row;
    let row;
    if (Array.isArray(b)) {
      if (!Array.isArray(a) || a.length !== b.length) return entry;
      row = b.map((day, i) => day && a[i] ? {...a[i], ...day} : day || a[i]);
    } else {
      const time = a.hourly.time;
      if (a.model !== b.model || time.length !== b.hourly.time.length ||
          !time.every((t, i) => t === b.hourly.time[i])) return entry;
      row = {...a, ...b, hourly: {...a.hourly, ...b.hourly}};
    }
    // A supplement must never refresh an older field's lifetime.
    return {...entry, at: previous.at, row};
  }
  // Limit large map batches across consecutive camera positions. Obsolete queued
  // work is skipped. Batches that already reached the API can still fill the cache.
  function acquire() {
    if (activeBatches < 2) {
      activeBatches++;
      return Promise.resolve();
    }
    return new Promise((resolve) => waiting.push(resolve));
  }
  function release() {
    if (waiting.length) waiting.shift()();
    else activeBatches--;
  }
  async function read(
    points,
    { group, load, signal, valid = () => true, force = false, batchSize = 12, mapLabel, suffixes, preview, fields },
  ) {
    const jobs = points.map((ll, i) => ({
      ll,
      i,
      key: pointKey(group, ll) + (suffixes ? '/' + suffixes[i] : ''),
    }));
    const entries = Array(jobs.length).fill(null),
      saved = Array(jobs.length).fill(null),
      disk = [],
      missing = [];
    const stats = { label: mapLabel, total: jobs.length, memory: 0, device: 0, shared: 0, downloaded: 0 };
    let error = null;
    const disconnected = globalThis.navigator?.onLine === false;
    const keepSaved = !force && forecast.test(group) && (preview || mapLabel === 'Forecast map' || disconnected);
    function keep(job, entry) {
      if (!keepSaved || !entry || entry.at <= (saved[job.i]?.at ?? 0)) return;
      if (displayable(job.key, entry.at) &&
          valid(entry.row) && coversFields(entry.row, fields)) saved[job.i] = entry;
    }
    // A slow request can cross the display deadline after the first frame.
    function fallback(i) {
      const entry = saved[i];
      return entry && displayable(entry.key, entry.at) ? entry : null;
    }
    for (const job of jobs) {
      const entry = memory.get(job.key);
      if (!force && fresh(entry, valid)) {
        if (coversFields(entry.row, fields)) {
          entries[job.i] = entry;
          stats.memory++;
        } else missing.push(job);
        remember(entry);
      } else if (force) missing.push(job);
      else {
        keep(job, entry);
        disk.push(job);
      }
    }
    if (disk.length) {
      const found = await transaction('points', 'readonly', (store) => {
        const gets = disk.map((job) => store.get(job.key));
        return () => gets.map((req) => unpack(req.result));
      });
      disk.forEach((job, i) => {
        const entry = found?.[i];
        if (fresh(entry, valid)) {
          if (coversFields(entry.row, fields)) {
            entries[job.i] = entry;
            stats.device++;
          } else missing.push(job);
          remember(entry);
        } else {
          keep(job, entry);
          missing.push(job);
        }
      });
    }
    signal.throwIfAborted();
    // Offer one early frame from cached matches or the first returned
    // batch. A partial frame can never satisfy a subsequent full load.
    function showAvailable() {
      if (!preview || signal.aborted) return;
      const frame = entries.map((entry, i) => entry || fallback(i));
      const available = frame.filter(Boolean);
      if (available.length < Math.min(4, frame.length) || entries.every(Boolean)) return;
      preview(frame.map(e => e?.row ?? null), Math.min(...available.map(e => e.at)), frame.map(e => e?.at));
      preview = null;
    }
    if (missing.length) showAvailable();
    if (disconnected && missing.length) {
      if (!mapLabel) for (const {i} of missing) entries[i] = fallback(i);
      if (entries.includes(null)) error = Error('Offline · No cached samples');
      missing.length = 0;
    }
    async function batch() {
      const own = [],
        joined = [];
      let requested;
      // Group only matching gaps in the same multi-coordinate API call.
      for (let left = missing.length; left && own.length < batchSize; left--) {
        const job = missing.shift(),
          hit = memory.get(job.key),
          task = pending.get(job.key);
        const cached = !force && fresh(hit, valid) ? hit : null;
        if (cached && coversFields(hit.row, fields)) {
          entries[job.i] = hit;
          stats.memory++;
        } else if (task && freshAt(job.key, task.started)) joined.push({ job, task });
        else {
          const need = cached && fields ? fields.filter(f => !hasField(hit.row, f)) : fields;
          if (requested && requested.join() !== need.join()) {
            missing.push(job);
            continue;
          }
          requested = need;
          if (fields) job.previous = cached;
          own.push(job);
        }
      }
      if (own.length) {
        const started = Date.now();
        const task = (async () => {
          const { controller, close } = boundedRequest();
          try {
            const rows = await load(
              own.map((p) => p.ll),
              controller.signal,
              own,
              requested,
            );
            // A Best Match batch can straddle two different release regions.
            // Keep unaffected replies, never overwrite a newer generation.
            let reason;
            const at = started;
            const result = new Map();
            for (const [i, job] of own.entries()) {
              if (!freshAt(job.key, started)) {
                reason = Error('Forecast run changed');
                continue;
              }
              if (rows[i] == null) continue;
              let entry = { key: job.key, at, row: rows[i] };
              if (fresh(job.previous, valid)) entry = combine(job.previous, entry);
              result.set(job.key, entry);
              if (coversFields(entry.row, fields)) entries[job.i] = entry;
              else if (job.previous && !job.retried) {
                // The time window rolled over while adding columns.
                job.retried = true;
                missing.push(job);
              }
              remember(entry);
              stats.downloaded++;
            }
            await save('points', Array.from(result.values(), pack));
            return { result, reason };
          } catch (reason) {
            return { reason };
          } finally {
            close();
          }
        })();
        task.started = started;
        for (const job of own) pending.set(job.key, task);
        const reply = await task;
        for (const job of own) if (pending.get(job.key) === task) pending.delete(job.key);
        if (reply.reason) error = reply.reason;
      }
      for (const { job, task } of joined) {
        const reply = await task;
        if (reply.result?.has(job.key)) {
          const entry = reply.result.get(job.key);
          if (coversFields(entry.row, fields)) {
            entries[job.i] = entry;
            stats.shared++;
          } else missing.push(job);
        } else if (reply.reason) error = reply.reason;
      }
    }
    async function worker() {
      while (missing.length && !signal.aborted && !error) {
        if (mapLabel) await acquire();
        try {
          if (!signal.aborted && !error && missing.length) {
            await batch();
            showAvailable();
          }
        } finally {
          if (mapLabel) release();
        }
      }
    }
    await Promise.all(Array.from({ length: mapLabel ? 2 : 1 }, worker));
    signal.throwIfAborted();
    if (typeof deviceSpeed !== 'undefined') deviceSpeed.hits(stats.memory+stats.device,stats.total);
    if (mapLabel?.endsWith('detail')) {
      apiMonitor.detailComplete?.();
    } else if (mapLabel) apiMonitor.mapResult(stats);
    if (!mapLabel && (error || entries.includes(null))) throw error || Error('Requested point unavailable');
    // Only the base map can use a saved row in a failed batch. Detail
    // queues still need the holes to retry, and point loads must reject.
    let stale = 0;
    if (mapLabel === 'Forecast map') {
      for (const { i } of jobs) if (!entries[i] && fallback(i)) {
        entries[i] = saved[i];
        stale++;
      }
    }
    const at = Math.min(Date.now(), ...entries.filter(Boolean).map((e) => e.at));
    return { rows: entries.map((e) => e?.row ?? null), times: entries.map(e => e?.at), at, error, stale };
  }
  return {
    read,
    prune,
    since,
    displayable,
    freshAt,
    coversFields,
    nearby,
    ageLimit,
    maxPoints,
    occupancy,
    counts,
    lifetime,
    requests,
    record: (entry) => save('requests', [entry]),
    persistent: () => available,
    reuse(label, total) {
      apiMonitor.mapResult({ label, total, memory: total, device: 0, shared: 0, downloaded: 0 });
    },
  };
})();
