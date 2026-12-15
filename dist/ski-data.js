'use strict';
// See ski/index.json for the source, ODbL attribution and compact record schema.
// Coordinates stay in longitude, latitude order for both MapLibre and Leaflet.
const skiData = (() => {
  const liftNames = {
    chair_lift: 'Chairlift',
    gondola: 'Gondola',
    funicular: 'Funicular',
    magic_carpet: 'Magic carpet',
    cable_car: 'Cable car',
    mixed_lift: 'Mixed lift',
    platter: 'Platter lift',
    drag_lift: 'Drag lift',
    rope_tow: 'Rope tow',
    't-bar': 'T-bar',
    'j-bar': 'J-bar',
    railway: 'Mountain railway',
  };
  const palette = {
    green: '#008954',
    blue: '#0868e5',
    red: '#e73244',
    black: '#22202d',
    orange: '#f27d13',
    purple: '#8a31d2',
    grey: '#828996',
    lift: '#242c34',
  };
  function pisteColour(grade, region) {
    if (grade === 'novice' || (grade === 'easy' && region !== 0)) return 'green';
    if (grade === 'easy' || (grade === 'intermediate' && region === 1)) return 'blue';
    if (grade === 'intermediate') return 'red';
    if (grade === 'advanced' || grade === 'expert' || grade === 'extreme') return 'black';
    return 'grey';
  }
  function describe([type, grade, region, name, ref, , usage]) {
    // Older saved areas only recorded a difficulty and no separate route uses.
    const layers = type === 2 ? ['lift'] : usage ?? [grade === 'freeride' ? 'freeride' : 'piste'];
    const label = [ref, name === ref ? '' : name].filter(Boolean).join(' · ');
    const primary = layers[0];
    const route = primary === 'touring' || primary === 'freeride';
    let kind, key;
    if (primary === 'lift') {
      kind = liftNames[grade] || 'Lift';
      key = 'lift';
    } else if (primary === 'touring') {
      kind = 'Ski touring';
      key = 'purple';
    } else if (primary === 'freeride') {
      kind = type === 1 ? 'Freeride area' : 'Freeride route';
      key = 'orange';
    } else {
      kind = grade === 'unknown' ? 'Unrated piste' : grade[0].toUpperCase() + grade.slice(1) + ' piste';
      key = pisteColour(grade, region);
    }
    if (route && grade !== 'unknown' && grade !== 'freeride') kind += ' · ' + grade;
    if (layers.length > 1) kind += ' · Ski touring';
    return { type, grade, kind, label, layers, colour: palette[key], route };
  }
  function forLayers(f, selected) {
    // Draw a shared section once without changing the cached descent style.
    if (f.layers.length > 1 && selected.has('touring'))
      return { ...f, colour: palette.purple, route: true };
    return selected.has(f.layers[0]) ? f : null;
  }
  function line(encoded) {
    let i = 0,
      x = 0,
      y = 0;
    function delta() {
      let bits = 0,
        v = 0,
        c;
      do {
        if (i >= encoded.length || bits > 30) throw Error('Invalid ski geometry');
        c = encoded.charCodeAt(i++) - 63;
        v |= (c & 31) << bits;
        bits += 5;
      } while (c >= 32);
      return v & 1 ? ~(v >>> 1) : v >>> 1;
    }
    const points = [];
    while (i < encoded.length) {
      y += delta();
      x += delta();
      points.push([x / 100000, y / 100000]);
    }
    return points;
  }
  function decode(record) {
    const parts = record[0] === 1 ? record[5].map(line) : [line(record[5])];
    let w = 180,
      s = 90,
      e = -180,
      n = -90;
    for (const [x, y] of parts[0]) {
      if (!Number.isFinite(x + y) || Math.abs(x) > 180 || Math.abs(y) > 90)
        throw Error('Invalid ski geometry');
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      n = Math.max(n, y);
    }
    return { ...describe(record), parts, bounds: [w, s, e, n], record };
  }
  // Collect complete intersecting lines, including geometry crossing a file boundary.
  function files(manifest, b) {
    const out = new Set(),
      scale = 2048;
    const x0 = Math.floor(b[0] * scale),
      x1 = Math.min(x0 + scale - 1, Math.floor(b[2] * scale));
    for (
      let j = Math.max(0, Math.floor(b[1] * scale));
      j <= Math.min(scale - 1, Math.floor(b[3] * scale));
      j++
    ) {
      for (let i = x0; i <= x1; i++) {
        const ids = manifest.index[(((i % scale) + scale) % scale) + j * scale];
        if (ids == null) continue;
        if (Array.isArray(ids)) ids.forEach((id) => out.add(id));
        else out.add(ids);
      }
    }
    return [...out].map((i) => manifest.files[i]);
  }
  function extent(b) {
    const lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
    return [360 * b[0] - 180, lat(b[3]), 360 * b[2] - 180, lat(b[1])];
  }
  function intersects(f, area) {
    const [w, s, e, n] = f.bounds;
    const wrap = 360 * Math.round((area[0] + area[2] - w - e) / 720);
    return e + wrap >= area[0] && w + wrap <= area[2] && s <= area[3] && n >= area[1];
  }
  const cache = new Map();
  function read(file) {
    if (cache.has(file)) {
      const task = cache.get(file);
      cache.delete(file);
      cache.set(file, task);
      return task;
    }
    const task = fetch('ski/' + file, {
      cache: file === 'index.json' ? 'no-cache' : 'force-cache',
      signal: AbortSignal.timeout(16000),
    })
      .then((r) => {
        if (!r.ok) throw Error('Ski map unavailable');
        return r.json();
      })
      .then((v) => (file === 'index.json' ? v : v.map(decode)))
      .catch((e) => {
        if (cache.get(file) === task) cache.delete(file);
        throw e;
      });
    cache.set(file, task);
    while (cache.size > 24) cache.delete(cache.keys().next().value);
    return task;
  }
  async function load(b, valid = () => true) {
    const index = await read('index.json');
    const todo = files(index, b),
      area = extent(b),
      result = [];
    async function worker() {
      while (todo.length && valid()) {
        const group = await read(todo.shift());
        for (const f of group) if (intersects(f, area)) result.push(f);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
    if (!valid()) throw new DOMException('View changed', 'AbortError');
    return result;
  }
  return { packVersion: 2, palette, describe, decode, forLayers, files, extent, intersects, load };
})();
