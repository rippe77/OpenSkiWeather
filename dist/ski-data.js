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
  // Reviewed website tags from this snapshot. Only expose links on explicit
  // request. Never fetch, embed or cache external pages with a saved area.
  const routeHosts = new Set(`
    avalanchequebec.ca catamounttrail.org cdn-s-www.ledauphine.com cieniawa-ski.pl cimonesci.it
    clubandino.cl leukerbad.ch mont-sainte-anne.com ornahog.se schweizmobil.ch sielok.hu
    superiorhighlandbc.org touren.montafon.at www.almenrausch.at www.amden-weesen.ch
    www.camptocamp.org www.cari.swiss www.dachstein.at www.drei-zinnen.info www.feldberg-erlebnis.de
    www.fs.usda.gov www.gemmi.ch www.google.com www.graubuenden.ch www.hochkoenig.at
    www.ilpiaceredellamontagna.it www.la-grave.com www.lesgets.com www.leukerbad.ch www.lunada.org
    www.obertauern.com www.opensnowmap.org www.pirkankierros.fi www.rangger-koepfl.at
    www.schweizmobil.ch www.sepaq.com www.sf-laubendorf.de www.skiliftschilt.ch www.skiwhitewater.com
    www.steina-sachsen.de www.strava.com www.sudelfeld.de www.tschiertschen.ch www.utahscanyoncountry.com
    www.valleedaulps.com www.valloire.net www.valmeinier.com www.winterrodeln.org
  `.trim().split(/\s+/));
  function routeInfo(record) {
    if (!Array.isArray(record[7])) return null;
    const [id, low, high, description, sites] = record[7];
    const heights = Number.isFinite(low) && Number.isFinite(high) && low <= high;
    const websites = [];
    for (const site of Array.isArray(sites) ? sites : []) {
      try {
        const url = new URL(site);
        if (url.protocol === 'https:' && !url.username && !url.password && !url.port && routeHosts.has(url.hostname))
          websites.push(url.href);
      } catch {}
    }
    return {
      source: typeof id === 'string' && /^[a-f0-9]{40}$/.test(id) ? 'https://openskimap.org/?obj=' + id : null,
      low: heights ? low : null,
      high: heights ? high : null,
      description: typeof description === 'string' ? description.trim() : '',
      websites,
    };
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
    const now=Date.now(), hit=cache.get(file);
    cache.delete(file);
    if (hit?.until>now) {
      cache.set(file,hit);
      return hit.task;
    }
    const item={until:now+(typeof deviceStore==='undefined' ? Infinity : deviceStore.retention)};
    item.task = (async () => {
      if (file !== 'index.json' && !/^[0-9a-f]{14}\.json$/.test(file)) throw Error('Invalid ski file');
      const key = 'ski/' + file, index = file === 'index.json';
      let saved;
      try { saved = await deviceStore.find(key); } catch {}
      const parse = async blob => {
        const value = JSON.parse(await blob.text());
        if (index && (!value.index || !Array.isArray(value.files))) throw Error('Invalid ski index');
        return {value: index ? value : value.map(decode), blob};
      };
      const reuse=async()=>{
        const result=await parse(saved.blob);
        item.until=saved.keepUntil ?? item.until;
        return result;
      };
      if (saved && (!index || !navigator.onLine)) {
        try { return await reuse(); } catch {}
      }
      if (!navigator.onLine) throw Error('Ski file unavailable offline');
      let response;
      try {
        response=await fetch(key,{cache:index ? 'no-cache' : 'force-cache',signal:AbortSignal.timeout(16000)});
      } catch (error) {
        if (index && saved?.keepUntil>Date.now() && (error.name==='TypeError' || error.name==='TimeoutError'))
          return reuse();
        throw error;
      }
      if (response.status>=500 && index && saved?.keepUntil>Date.now()) return reuse();
      if (!response.ok) throw Error('Ski map unavailable');
      const result = await parse(await response.blob());
      if (typeof deviceStore !== 'undefined') deviceStore.put('ski',{key,at:now,blob:result.blob}).catch(()=>{});
      return result;
    })().catch(error => {
      if (cache.get(file) === item) cache.delete(file);
      throw error;
    });
    cache.set(file,item);
    while (cache.size > 24) cache.delete(cache.keys().next().value);
    return item.task;
  }
  async function load(b, valid = () => true, chunks) {
    const {value:index} = await read('index.json');
    const todo = files(index, b),
      area = extent(b),
      result = [];
    async function worker() {
      while (todo.length && valid()) {
        let chunk;
        try { chunk = await read(todo.shift()); }
        catch (error) {
          if (navigator.onLine || chunks) throw error;
          result.partial = true;
          continue;
        }
        const {value:group,blob} = chunk;
        chunks?.push(blob);
        for (const f of group) if (intersects(f, area)) result.push(f);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
    if (!valid()) throw new DOMException('View changed', 'AbortError');
    return result;
  }
  return { minZoom: 10, line, packVersion: 3, palette, describe, decode, forLayers, routeInfo, files, extent, intersects, load };
})();
