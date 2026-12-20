'use strict';
// Personal imports live outside every replaceable cache and saved map area.
const gpxLibrary = (() => {
  const type = 'application/gpx+xml', maxBytes = 10 * 1024 * 1024;
  const colours = ['#32e3ff', '#ff9364', '#e6ff5e', '#fc85d3', '#ac9bff'];
  class ImportError extends Error {}

  function parse(text) {
    // Never resolve document types, stylesheets or links from a route file.
    if (/<!DOCTYPE|<\?xml-stylesheet/i.test(text)) throw new ImportError('Unsupported XML declaration.');
    const root = new DOMParser().parseFromString(text, 'application/xml').documentElement;
    if (root.localName !== 'gpx' || root.getElementsByTagNameNS('*', 'parsererror').length ||
        (root.namespaceURI && !/^https?:\/\/www\.topografix\.com\/GPX\/1\/[01]$/.test(root.namespaceURI)))
      throw new ImportError('Choose a valid GPX 1.0 or 1.1 file.');
    function* children(parent, tag) {
      for (const child of parent.children)
        if (child.namespaceURI === root.namespaceURI && (!tag || child.localName === tag)) yield child;
    }
    const value = (node, tag) => children(node, tag).next().value?.textContent.trim();
    const number = s => s && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s) ? Number(s) : NaN;
    const lines = [], points = [], heights = [];
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity, anchor;
    let name = '', firstPath = '', firstPoint = '', length = 0, count = 0, up = 0, down = 0, elevations = true;
    function coordinate(node, previous = anchor) {
      if (++count > 100000) throw new ImportError('Too many points. Split the file into smaller tracks.');
      const lat = number(node.getAttribute('lat')?.trim()), lon = number(node.getAttribute('lon')?.trim());
      if (!(Math.abs(lat) <= 85.0511 && Math.abs(lon) <= 180))
        throw new ImportError('A point is missing coordinates or falls outside the map.');
      anchor ??= lon;
      const lng = lon + 360 * Math.round(((previous ?? lon) - lon) / 360);
      west = Math.min(west, lng);
      east = Math.max(east, lng);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
      return [lng, lat];
    }
    function segment(node, tag) {
      const line = [], altitudes = [];
      let last, height;
      for (const p of children(node, tag)) {
        const xy = coordinate(p, last?.lng), here = L.latLng(xy[1], xy[0]);
        const ele = number(value(p, 'ele'));
        if (last) {
          length += last.distanceTo(here);
          if (!Number.isFinite(ele) || !Number.isFinite(height)) elevations = false;
          else if (ele > height) up += ele - height;
          else down += height - ele;
        }
        line.push(xy);
        altitudes.push(ele);
        last = here;
        height = ele;
      }
      if (line.length === 1) points.push(line[0]);
      else if (line.length) { lines.push(line); heights.push(altitudes); }
    }
    for (const node of children(root)) {
      switch (node.localName) {
        case 'metadata': name = value(node, 'name'); break;
        case 'wpt':
          firstPoint ||= value(node, 'name');
          points.push(coordinate(node));
          break;
        case 'trk':
        case 'rte':
          firstPath ||= value(node, 'name');
          if (node.localName === 'trk') {
            for (const part of children(node, 'trkseg')) segment(part, 'trkpt');
          } else segment(node, 'rtept');
          break;
      }
    }
    if (!count) throw new ImportError('No track, route or waypoint found in this file.');
    const stats = [];
    if (lines.length) {
      stats.push(mapTools.distance(length));
      if (elevations) stats.push('↑ ' + Math.round(up) + ' m', '↓ ' + Math.round(down) + ' m');
    }
    if (points.length) stats.push(points.length + (points.length === 1 ? ' point' : ' points'));
    return {name: name || value(root, 'name') || firstPath || firstPoint, stats: stats.join(' · '),
      lines, points, heights, bounds: [west, south, east, north]};
  }

  // A file is saved only after the whole transaction commits.
  function transaction(mode, run, tables = ['routes']) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('luode-gpx', 2);
      request.onupgradeneeded = event => {
        if (event.oldVersion < 1) request.result.createObjectStore('routes', {keyPath: 'id'});
        request.result.createObjectStore('drafts');
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        request.onsuccess = () => request.result.close();
        reject(new Error('Database blocked'));
      };
      request.onsuccess = () => {
        const db = request.result;
        try {
          const tx = db.transaction(tables, mode, {durability: mode === 'readwrite' ? 'strict' : 'default'});
          let result;
          tx.oncomplete = () => resolve(result);
          tx.onabort = () => reject(tx.error);
          run(tx.objectStore(tables[0]), value => { result = value; }, tx);
        } catch (error) {
          reject(error);
        } finally {
          db.close();
        }
      };
    });
  }
  function list() {
    return transaction('readonly', (store, done) => {
      const read = store.getAll();
      read.onsuccess = () => done(read.result.sort((a,b) => b.at - a.at));
    });
  }
  function remove(id) {
    return transaction('readwrite', store => store.delete(id));
  }
  // Checkpoint only new GPX fields. Keep a lock until the completed file
  // replaces its chunks so a second tab cannot recover a live recording.
  const range = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
  const lockName = id => 'luode-gpx-' + id;
  function beginDraft() {
    if (!navigator.locks || !crypto.randomUUID) return null;
    const id = crypto.randomUUID();
    let release, ready, offset = 0;
    const end = new Promise(resolve => { release = resolve; });
    const acquired = new Promise(resolve => { ready = resolve; });
    navigator.locks.request(lockName(id), () => {
      ready(true);
      return end;
    }).catch(() => ready(false));
    let pending = Promise.resolve();
    const draft = {id, release, unavailable: false, flush};
    function flush(points) {
      // Retrying a failed transaction writes the same range, without a gap.
      pending = pending.then(async () => {
        if (offset >= points.length) return;
        if (!await acquired) throw Error('GPX lock unavailable');
        const chunk = points.slice(offset).map(({lat,lng,at,height}) => ({lat,lng,at,height}));
        await transaction('readwrite', store => store.put(chunk, [id, offset]), ['drafts']);
        offset += chunk.length;
        draft.unavailable = false;
      }).catch(() => { draft.unavailable = true; });
      return pending;
    }
    return draft;
  }
  async function recoverDrafts(restore) {
    if (!navigator.locks) return 0;
    const keys = await transaction('readonly', (store, done) => {
      const read = store.getAllKeys();
      read.onsuccess = () => done(read.result);
    }, ['drafts']);
    let count = 0;
    for (const id of new Set(keys.map(key => key[0]))) {
      await navigator.locks.request(lockName(id), {ifAvailable:true}, async lock => {
        if (!lock) return;
        const blocks = await transaction('readonly', (store, done) => {
          const read = store.getAll(range(id));
          read.onsuccess = () => done(read.result);
        }, ['drafts']);
        if (!blocks.length) return;
        await restore(blocks.flat(), id);
        count++;
      });
    }
    return count;
  }
  async function save(file, index, draftId) {
    if (file.size > maxBytes) throw new ImportError('GPX files can be up to 10 MiB.');
    const bytes = await file.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
    catch { throw new ImportError('Choose a UTF-8 GPX file.'); }
    const shape = parse(text);
    if (!crypto.subtle) throw new ImportError('Use HTTPS or localhost to save GPX files.');
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const id = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
    const filename = file.name.replace(/\.gpx$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'Route';
    const blob = await mapFiles.pack(new Blob([bytes], {type}));
    const duplicate = await transaction('readwrite', (store, done, tx) => {
      const read = store.getKey(id);
      read.onsuccess = () => {
        if (!read.result) store.add({
          id, blob, filename: filename + '.gpx', at: Date.now(), name: (shape.name || filename).slice(0, 160),
          bounds: shape.bounds, hasPath: !!shape.lines.length, stats: shape.stats, colour: colours[index % colours.length],
        });
        if (draftId) tx.objectStore('drafts').delete(range(draftId));
        done(!!read.result);
      };
    }, draftId ? ['routes','drafts'] : ['routes']);
    return {id, shape, duplicate};
  }
  const original = row => mapFiles.unpack(row.blob, type);
  return {list, save, remove, original, parse, ImportError, beginDraft, recoverDrafts};
})();
