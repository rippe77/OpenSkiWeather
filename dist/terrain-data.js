'use strict';
// Provider pixels are samples at cell centres on a Web Mercator grid.
// Map layers request their display zoom. A point uses only the few native
// tiles around its coordinates, regardless of the visible map scale.
const terrainData = (() => {
  const size = 256, length = size * size, maxZoom = 18;
  const labels = {
    dem1a: 'GSI DEM1A', dem5a: 'GSI DEM5A', dem5b: 'GSI DEM5B', dem5c: 'GSI DEM5C',
    dem: 'GSI DEM10B', ign: 'IGN RGE ALTI', dtm: 'Kartverket DTM', global: 'Mapzen',
    mapterhorn: 'Mapterhorn', hrdem: 'NRCan 1 m',
    veneto2: 'Veneto 2 m', veneto5: 'Veneto 5 m',
  };
  // An archive covers many valleys. Its maximum only bounds the search.
  // A 512 px tile at zoom n matches four 256 px tiles at zoom n+1.
  function regionalZoom(lat, lng) {
    const [x,y] = world({lat,lng}).map(t => Math.floor(t * 64));
    const extra = Number(terrainCoverage[y]?.[x % 64]);
    if (!extra) return 0;
    // The 2 m Finnish grid in northern Lapland ends at provider zoom 14.
    // Adjacent Norwegian and Swedish data can extend deeper in the same archive.
    if (lat >= 65.5 && lat <= 69.5 && lng >= 24 && lng <= 29.5) return Math.min(15,13+extra);
    return Math.min(maxZoom, 13 + extra);
  }
  // Coarse request filters only. The provider's actual coverage and NoData
  // mask determine which samples can be used, including at national borders.
  function sources(lat, lng, zoom) {
    const list = [];
    if (zoom >= 12) {
      if ((lat >= 30 && lat <= 35.9 && lng >= 129 && lng <= 141.2) ||
          (lat >= 35 && lat <= 41.7 && lng >= 135 && lng <= 142.1) ||
          (lat >= 41.3 && lat <= 45.6 && lng >= 139 && lng <= 146.2)) {
        if (zoom >= 13) list.push(['dem1a', 17], ['dem5a', 15]);
        if (zoom >= 15) list.push(['dem5b', 15], ['dem5c', 15]);
        list.push(['dem', 14]);
      } else if (zoom >= 14 && ((lat >= 43.6 && lat <= 46.5 && lng >= 5 && lng <= 7.8) ||
                 (lat >= 42.3 && lat <= 43.3 && lng >= -1.9 && lng <= 3.2))) {
        list.push(['ign', 16]);
      } else if (zoom >= 14 && lat >= 57.8 && lat <= 71.3 && lng >= 4 &&
                 lng <= (lat < 63 ? 12.5 : lat < 66 ? 15.5 : lat < 68.5 ? 18.5 : 31.2) &&
                 lng >= (lat < 65 ? 4 : lat < 68.5 ? 10 : 14)) {
        list.push(['dtm', 16]);
      }
    }
    list.push(...terrainSurveys.candidates(lat,lng,zoom));
    if (zoom >= 13) {
      const top = Math.min(zoom, regionalZoom(lat,lng));
      for (let level = top; level >= 14; level--) list.push(['mapterhorn', level]);
      if (top === 13) list.push(['mapterhorn', 13]);
      // Finer regional surveys can exceed the direct WMS export grid.
      // Prefer the national service at equal spacing. Japan retains GSI order.
      if (list[0]?.[0] === 'ign' || list[0]?.[0] === 'dtm') list.sort((a,b) => b[1]-a[1]);
    }
    list.push(['global', 14]);
    if (zoom > 13) list.push(['mapterhorn', 13]);
    return list.map(([name, max]) => [name, Math.min(zoom, max)]);
  }
  function address(name, z, x, y) {
    if (name === 'mapterhorn') return 'https://tiles.mapterhorn.com/' + [z,x,y].join('/') + '.webp';
    const path = [z, x, y].join('/') + '.png';
    if (name === 'global') return 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + path;
    if (name.startsWith('dem')) return 'https://cyberjapandata.gsi.go.jp/xyz/' + name + '_png/' + path;
    const n = 2 ** z;
    const bbox = [x, n-y-1, x+1, n-y].map(v => ((v/n - 0.5) * 40075016.68557849).toFixed(5)).join(',');
    if (name.startsWith('veneto')) return terrainSurveys.veneto(name,bbox);
    if (name === 'ign') return 'https://data.geopf.fr/wms-r?' + new URLSearchParams({
      SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetMap', LAYERS: 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES',
      STYLES: '', CRS: 'EPSG:3857', BBOX: bbox, WIDTH: 256, HEIGHT: 256, FORMAT: 'image/x-bil;bits=32',
    });
    if (name === 'dtm') return 'https://hoydedata.no/arcgis/rest/services/DTM/ImageServer/exportImage?' +
      new URLSearchParams({ f: 'image', bbox, bboxSR: 3857, imageSR: 3857, size: '256,256', format: 'tiff',
        pixelType: 'F32', compression: 'None', interpolation: 'RSP_BilinearInterpolation' });
    throw Error('Unknown terrain provider');
  }
  function gsiHeights(rgba) {
    const heights = new Float32Array(rgba.length / 4);
    for (let i = 0; i < heights.length; i++) {
      const k = i * 4, v = rgba[k] * 65536 + rgba[k+1] * 256 + rgba[k+2];
      const metres = (v > 0x800000 ? v - 0x1000000 : v) / 100;
      heights[i] = rgba[k+3] && v !== 0x800000 && metres >= -500 && metres <= 9000 ? metres : NaN;
    }
    return heights;
  }
  function canvas(side = size) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = side;
    return tile.getContext('2d', { willReadFrequently: true });
  }
  async function decodeImage(blob, gsi, side = size) {
    const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    try {
      if (bitmap.width !== side || bitmap.height !== side) throw Error('Invalid terrain tile');
      const ctx = canvas(side);
      ctx.drawImage(bitmap, 0, 0);
      const rgba = ctx.getImageData(0, 0, side, side).data;
      if (side === 768) return { heights: terrainSurveys.venetoHeights(rgba) };
      if (side !== size) return { heights: terrainHeights(rgba) };
      return { heights: gsi ? gsiHeights(rgba) : terrainHeights(rgba), blob: gsi ? null : blob, gsi: gsi ? blob : null };
    } finally { bitmap.close(); }
  }
  // Existing saved packs and MapLibre both read the Terrarium encoding.
  const encoded = new WeakMap();
  function png(tile) {
    if (tile.blob) return Promise.resolve(tile.blob);
    if (!encoded.has(tile.heights)) {
      const job = encode(tile);
      encoded.set(tile.heights,job);
      job.catch(()=>encoded.delete(tile.heights));
    }
    return encoded.get(tile.heights);
  }
  async function encode(tile) {
    const ctx = canvas(), image = ctx.createImageData(size, size);
    for (let i = 0; i < length; i++) {
      const h = tile.heights[i];
      if (!Number.isFinite(h)) continue;
      const v = Math.round((h + 32768) * 256);
      const k = 4*i;
      image.data[k] = v >> 16;
      image.data[k+1] = (v >> 8) & 255;
      image.data[k+2] = v & 255;
      image.data[k+3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return new Promise((ok, fail) => ctx.canvas.toBlob(blob => blob ? ok(blob) : fail(Error('PNG failed'))));
  }
  let tiffLibrary;
  async function grid(name, blob, survey) {
    let heights, missing;
    if (name.startsWith('veneto')) {
      if (blob.type !== 'image/png') throw Error('Expected lossless Veneto terrain');
      ({ heights } = await decodeImage(blob, false, 768));
    } else if (name === 'ign') {
      if (blob.size !== length * 4) throw Error('Invalid elevation grid');
      const bytes = new DataView(await blob.arrayBuffer());
      heights = Float32Array.from({ length }, (_, i) => bytes.getFloat32(4*i, true));
    } else {
      if (!tiffLibrary) tiffLibrary = new Promise((ok, fail) => {
        const script = document.createElement('script');
        script.src = 'vendor/geotiff.js?v=10';
        script.onload = ok;
        script.onerror = () => { tiffLibrary = null; fail(Error('TIFF decoder unavailable')); };
        document.head.append(script);
      });
      await tiffLibrary;
      const tiff = await GeoTIFF.fromArrayBuffer(await blob.arrayBuffer());
      const image = await tiff.getImage();
      if (survey) survey.validate(image);
      if ((!survey && (image.getWidth() !== size || image.getHeight() !== size)) || image.getSamplesPerPixel() !== 1)
        throw Error('Invalid elevation grid');
      missing = image.getGDALNoData();
      heights = await image.readRasters({ interleave: true });
    }
    for (let i = 0; i < heights.length; i++) {
      const value = heights[i];
      if (value === missing || value < -500 || value > 9000) heights[i] = NaN;
    }
    if (survey) heights = survey.sample(heights);
    if (!heights.some(Number.isFinite)) return { blob: null, value: null };
    for (let i=0; i<length; i++) heights[i] = Math.round(heights[i]*256)/256;
    const value = { heights };
    value.blob = await png(value);
    return { blob: value.blob, value };
  }
  function source(name, z, x, y) {
    const gsi = name.startsWith('dem');
    const survey = name === 'hrdem' ? terrainSurveys.canada(x,y) : null;
    const restore = async blob => {
      if (name !== 'mapterhorn') return decodeImage(blob, gsi);
      // Lossy recompression changes the height encoded in each RGB triplet.
      const header = await blob.slice(0,16).text();
      if (!header.startsWith('RIFF') || !header.endsWith('WEBPVP8L')) throw Error('Expected lossless WebP terrain');
      return decodeImage(blob, false, 512);
    };
    return {
      key: [name,z,x,y].join('/'), optional: name !== 'global', url: survey?.url ?? address(name,z,x,y), restore,
      async decode(blob) {
        if (!blob.size || blob.size > 2 * 1048576) throw Error('Invalid terrain tile');
        if (survey || name.startsWith('veneto') || name === 'ign' || name === 'dtm') return grid(name, blob, survey);
        return { blob, value: await restore(blob) };
      },
    };
  }
  const saved = new WeakMap();
  function offline(blob, gsi) {
    if (!blob) throw Error('Outside saved area');
    if (!saved.has(blob)) saved.set(blob, decodeImage(blob, gsi));
    return saved.get(blob);
  }

  // Fill gaps from coarser sources only. Never persist an upscaled fallback
  // under the key of a failed or incomplete higher-resolution provider.
  function fill(output, heights, factor, x, y, side) {
    const span = factor * side / size;
    const startX = (x % span) * size, startY = (y % span) * size;
    for (let i = 0; i < length; i++) {
      if (Number.isFinite(output[i])) continue;
      if (factor === 1) {
        output[i] = heights[(startY+Math.floor(i/size))*side+startX+i%size];
        continue;
      }
      const u = Math.max(0, Math.min(side-1, (startX + i%size + 0.5)/factor - 0.5));
      const v = Math.max(0, Math.min(side-1, (startY + Math.floor(i/size) + 0.5)/factor - 0.5));
      const col = Math.min(side-2, Math.floor(u)), row = Math.min(side-2, Math.floor(v));
      const k = row * side + col, dx = u-col, dy = v-row;
      output[i] = (heights[k]*(1-dx) + heights[k+1]*dx)*(1-dy) +
        (heights[k+side]*(1-dx) + heights[k+side+1]*dx)*dy;
    }
  }
  // Offline only: use a coarser tile that actually exists on this device.
  // Never save an enlarged parent as a new high-resolution tile.
  function available(lat,lng,z,minimum = z-5) {
    const list = sources(lat,lng,z);
    if (globalThis.navigator?.onLine !== false) return list;
    const seen = new Set(list.map(item => item.join('/')));
    for (let level=z-1; level>=Math.max(0,minimum); level--) {
      for (const item of sources(lat,lng,level)) {
        const key = item.join('/');
        if (!seen.has(key)) { list.push(item); seen.add(key); }
      }
    }
    return list;
  }
  const complete = new WeakMap(), quadrants = new WeakMap();
  function allValid(heights) {
    if (!complete.has(heights)) complete.set(heights,heights.every(Number.isFinite));
    return complete.get(heights);
  }
  // Estimate the finest source intersecting the area independently of its
  // width. These are grid spacings, not guarantees of survey coverage.
  function limit([w,n,e,s]) {
    let finest=14;
    for (let j=0;j<=4;j++) for (let i=0;i<=4;i++) {
      const [lat,lon]=coords(w+(e-w)*i/4,n+(s-n)*j/4);
      for (const [,z] of sources(lat,lon,maxZoom)) finest=Math.max(finest,z);
    }
    return finest;
  }
  async function fromSaved({blob,gsi,factor},x,y) {
    const data=await offline(blob,gsi);
    if (factor===1) return data;
    const heights=new Float32Array(length).fill(NaN);
    fill(heights,data.heights,factor,x,y,size);
    return {heights};
  }
  async function get({ x, y, z }, signal = new AbortController().signal, pack = null, browsing = true) {
    if (![x,y,z].every(Number.isInteger) || z < 0 || z > 19 || x < 0 || y < 0 || Math.max(x,y) >= 2**z)
      throw Error('Invalid terrain address');
    if (pack) {
      if (pack.levels?.length && z>pack.area.z) {
        const hit=await deviceStore.detailTile(pack,'terrain',{x,y,z});
        signal.throwIfAborted();
        if (hit) return fromSaved(hit,x,y);
      }
      const factor=2**(z-(pack.area?.z ?? z));
      const key=Math.floor(x/factor)+'/'+Math.floor(y/factor);
      return fromSaved({blob:pack.tiles[key],gsi:pack.gsi?.includes(key),factor},x,y);
    }
    const [lat, lng] = coords((x+0.5)/2**z, (y+0.5)/2**z);
    const canReuse=browsing && typeof deviceStore!=='undefined' && deviceStore.fallback;
    let heights,pinned;
    // Prefer a more detailed source already in the browsing cache. Never
    // promote an enlarged preview to a new download at a finer scale.
    async function savedTile() {
      pinned ??= deviceStore.fallback('terrain',{x,y,z}).catch(()=>null);
      const hit=await pinned;
      signal.throwIfAborted();
      return hit;
    }
    for (const [name, level] of available(lat, lng, z)) {
      const factor = 2**(z-level);
      if (canReuse && globalThis.navigator?.onLine===false && factor>1) {
        const hit=await savedTile();
        if (hit && hit.factor<factor) {
          const value=await fromSaved(hit,x,y);
          if (!heights) return value;
          fill(heights,value.heights,1,x,y,size);
          break;
        }
      }
      const wide = name === 'mapterhorn', span = wide ? 2*factor : factor;
      const request = source(name, wide ? level-1 : level, Math.floor(x/span), Math.floor(y/span));
      const result = await terrainCache.get(request, signal).catch(() => null);
      signal.throwIfAborted();
      if (!result) continue;
      if (!heights && factor === 1 && allValid(result.heights)) {
        if (!wide) return result;
        if (!quadrants.has(result.heights)) quadrants.set(result.heights,[]);
        const parts = quadrants.get(result.heights), index = (y%2)*2+x%2;
        if (parts[index]) return parts[index];
        const quadrant = new Float32Array(length);
        const start = (y%2)*size*512 + (x%2)*size;
        for (let row=0, offset=start; row<size; row++,offset+=512)
          quadrant.set(result.heights.subarray(offset,offset+size),row*size);
        return parts[index] = { heights:quadrant };
      }
      heights ??= new Float32Array(length).fill(NaN);
      fill(heights, result.heights, factor, x, y, wide ? 512 : size);
      if (heights.every(Number.isFinite)) break;
    }
    if (!heights?.some(Number.isFinite)) {
      if (canReuse) {
        const hit=await savedTile();
        if (hit) return fromSaved(hit,x,y);
      }
      throw Error('Elevation tile unavailable');
    }
    return { heights };
  }

  function neighbourhood(pos, name, z, pack) {
    const scale = 2 ** z, width = scale * size;
    const wide = name === 'mapterhorn', side = wide ? 512 : size;
    const gx = pos[0]*width - 0.5, gy = pos[1]*width - 0.5;
    const left = Math.floor(gx), top = Math.floor(gy), tiles = new Map();
    const corners = [];
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const px = (left+i+width)%width, py = Math.min(width-1, Math.max(0, top+j));
      const x = Math.floor(px/side), y = Math.floor(py/side), key = x + '/' + y;
      if (!tiles.has(key)) tiles.set(key, pack ? {x,y,z} : source(name, wide ? z-1 : z, x, y));
      corners.push([key, (py%side)*side + px%side]);
    }
    async function savedPoint(tile) {
      if (tile.z===pack.area.z) return get(tile,undefined,pack);
      const hit=await deviceStore.detailTile(pack,'terrain',tile);
      if (hit?.factor===1) return offline(hit.blob,hit.gsi);
    }
    const dx = gx-left, dy = gy-top;
    return {
      id: [name, z, ...tiles.keys()].join('/'),
      warm() {
        if (pack) return;
        const values = new Map();
        for (const [key, request] of tiles) {
          const value = terrainCache.peek(request.key);
          if (value === undefined) return;
          values.set(key, value);
        }
        return values;
      },
      async load(signal) {
        const values = new Map();
        await Promise.all([...tiles].map(async ([key, item]) => {
          const value = pack ? await savedPoint(item) : await terrainCache.get(item, signal);
          values.set(key, value);
        }));
        return values;
      },
      read(values) {
        const [a,b,c,d] = corners.map(([key,i]) => values?.get(key)?.heights[i]);
        if (![a,b,c,d].every(Number.isFinite)) return;
        const elevation = (a*(1-dx)+b*dx)*(1-dy) + (c*(1-dx)+d*dx)*dy;
        const metres = pixelWidth({ z, y: 0 }, gy);
        const east = ((b-a)*(1-dy) + (d-c)*dy)/metres;
        const south = ((c-a)*(1-dx) + (d-b)*dx)/metres;
        const angle = Math.atan(Math.hypot(east,south)) * 180/Math.PI;
        const aspect = angle >= 5 ? (Math.atan2(-east,south)*180/Math.PI+360)%360 : null;
        return { elevation, angle, aspect, source: pack ? 'Saved terrain' : labels[name], metres };
      },
    };
  }
  function point(latlng, pack) {
    if (Math.abs(latlng.lat) > 85.051129) return;
    const ll = latlng.wrap(), pos = world(ll);
    const levels = pack ? [...(pack.levels || []).filter(r=>r.kind==='terrain' && r.done)
      .map(r=>['saved',r.z]).reverse(),['saved', pack.area.z]] : available(ll.lat, ll.lng, maxZoom, 8);
    if (pack) {
      const [x,y] = pos.map(v => Math.floor(v * 2**pack.area.z));
      if (!pack.tiles[x + '/' + y]) return;
    }
    const groups = levels.map(([name,z]) => neighbourhood(pos, name, z, pack));
    return {
      // Crossing an unused backup's boundary must not cancel a fine tile
      // that is still in flight. Match each backup by its own footprint.
      id: groups[0].id,
      async load(signal) {
        const result = new Map();
        for (const group of groups) {
          const data = await group.load(signal).catch(() => null);
          signal.throwIfAborted();
          result.set(group.id,data);
          if (group.read(data)) break;
        }
        return result;
      },
      sample(data) {
        for (const group of groups) {
          const values = data?.has(group.id) ? data.get(group.id) : group.warm();
          if (!values) {
            if (values === undefined) return;
            continue;
          }
          const reading = group.read(values);
          if (reading) return reading;
        }
        return { elevation: NaN };
      },
    };
  }
  return { get, png, point, maxZoom, limit };
})();
