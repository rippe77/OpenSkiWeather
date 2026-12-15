'use strict';
// A single worker owns the compressed frame cache. No full-size RGBA raster
// is ever copied to the UI thread, even for the 7000 x 3500 US grid.
const files = new Map();
async function download(url) {
  if (files.has(url)) return files.get(url);
  const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(24000) });
  if (!r.ok) throw Error('Image missing');
  const bytes = await r.arrayBuffer();
  if (bytes.byteLength > 12000000) throw Error('Unexpected image size');
  files.set(url, bytes);
  while (files.size > 5) files.delete(files.keys().next().value);
  return bytes;
}
function inflate(data, format) {
  return new Response(new Blob(data).stream().pipeThrough(new DecompressionStream(format))).arrayBuffer();
}
function paeth(a, b, c) {
  const x = Math.abs(b - c),
    y = Math.abs(a - c),
    z = Math.abs(a + b - 2 * c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}
// MRMS GRIB2 template 5.41 uses a lossless greyscale PNG. Decoding the
// native bytes avoids the browser's conversion from 16 to 8 bits per channel.
async function mrms(bytes) {
  const buf = await inflate([bytes], 'gzip'),
    d = new DataView(buf);
  if (d.getUint32(0) !== 0x47524942 || d.getUint8(7) !== 2) throw Error('GRIB2 expected');
  let png, base, mul, divisor;
  for (let i = 16; i < buf.byteLength - 4; ) {
    const n = d.getUint32(i),
      section = d.getUint8(i + 4);
    if (n < 5 || i + n > buf.byteLength) throw Error('Section length');
    if (
      section === 3 &&
      (d.getUint32(i + 30) !== 7000 || d.getUint32(i + 34) !== 3500 || d.getUint8(i + 71) !== 0)
    )
      throw Error('Unexpected grid');
    if (section === 5) {
      if (d.getUint16(i + 9) !== 41) throw Error('Unexpected encoding');
      const scale = (p) => (d.getUint16(p) & 32767) * (d.getUint8(p) & 128 ? -1 : 1);
      base = d.getFloat32(i + 11);
      mul = 2 ** scale(i + 15);
      divisor = 10 ** scale(i + 17);
    }
    if (section === 7) png = i + 5;
    i += n;
  }
  if (
    !png ||
    d.getUint32(png) !== 0x89504e47 ||
    d.getUint32(png + 16) !== 7000 ||
    d.getUint32(png + 20) !== 3500 ||
    d.getUint8(png + 25) !== 0 ||
    d.getUint8(png + 28) !== 0
  )
    throw Error('Unexpected PNG');
  const bpp = d.getUint8(png + 24) / 8,
    parts = [];
  if (![1, 2].includes(bpp)) throw Error('Bit depth');
  for (let i = png + 8; i + 12 <= buf.byteLength; ) {
    const length = d.getUint32(i);
    if (d.getUint32(i + 4) === 0x49444154) parts.push(new Uint8Array(buf, i + 8, length));
    i += 12 + length;
  }
  const pixels = new Uint8Array(await inflate(parts, 'deflate')),
    stride = 7000 * bpp + 1;
  if (pixels.length !== stride * 3500) throw Error('Invalid PNG scanlines');
  for (let i = 0; i < pixels.length; i += stride) {
    const filter = pixels[i];
    if (!filter) continue;
    if (filter > 4) throw Error('PNG filter');
    for (let j = i + 1; j < i + stride; j++) {
      const l = j > i + bpp ? pixels[j - bpp] : 0,
        u = i ? pixels[j - stride] : 0,
        c = i && j > i + bpp ? pixels[j - bpp - stride] : 0;
      pixels[j] += filter === 1 ? l : filter === 2 ? u : filter === 3 ? (l + u) >> 1 : paeth(l, u, c);
    }
  }
  return {
    project: ([lon, lat]) => [(lon + 130) * 100, (55 - lat) * 100],
    read(x, y) {
      if (x < 0 || y < 0 || x >= 7000 || y >= 3500) return NaN;
      const i = y * stride + 1 + x * bpp;
      return (base + mul * (bpp === 1 ? pixels[i] : pixels[i] * 256 + pixels[i + 1])) / divisor;
    },
  };
}
async function geotiff(bytes, s, units) {
  if (typeof GeoTIFF === 'undefined') importScripts('vendor/geotiff.js?v=10', 'vendor/proj4.js?v=10');
  const tif = await GeoTIFF.fromArrayBuffer(bytes),
    base = await tif.getImage();
  // OPERA supplies reduced-resolution images. At continental zoom levels,
  // decode a matching overview rather than the whole 3800 x 4400 composite.
  const level =
    s.provider === 'OPERA'
      ? Math.min((await tif.getImageCount()) - 1, Math.max(0, Math.floor(Math.log2(19000 / units))))
      : 0;
  const im = level ? await tif.getImage(level) : base;
  const [ox, oy] = base.getOrigin(),
    [dx, dy] = im.getResolution(base);
  const projection = proj4(
    'EPSG:4326',
    s.provider === 'OPERA'
      ? '+proj=laea +lat_0=55 +lon_0=10 +x_0=1950000 +y_0=-2100000 +ellps=WGS84 +units=m +no_defs'
      : '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs',
  );
  let x0 = im.getWidth(),
    y0 = im.getHeight(),
    x1 = 0,
    y1 = 0,
    grid;
  const nodata = base.getGDALNoData();
  return {
    project(ll) {
      const [e, n] = projection.forward(ll),
        x = (e - ox) / dx,
        y = (n - oy) / dy;
      x0 = Math.min(x0, Math.floor(x));
      y0 = Math.min(y0, Math.floor(y));
      x1 = Math.max(x1, Math.ceil(x) + 1);
      y1 = Math.max(y1, Math.ceil(y) + 1);
      return [x, y];
    },
    async prepare() {
      x0 = Math.max(0, x0);
      y0 = Math.max(0, y0);
      x1 = Math.min(im.getWidth(), x1);
      y1 = Math.min(im.getHeight(), y1);
      if (x1 <= x0 || y1 <= y0) throw Error('Outside coverage');
      grid = await im.readRasters({ window: [x0, y0, x1, y1], samples: [0], interleave: true });
    },
    read(x, y) {
      if (x < x0 || y < y0 || x >= x1 || y >= y1) return NaN;
      const v = grid[(y - y0) * (x1 - x0) + x - x0];
      if (v === nodata) return NaN;
      if (s.provider === 'OPERA') return v;
      if (s.id === 'fiRadar') return v ? v * 0.5 - 32 : NaN;
      return typeof s.field === 'number' ? v * 0.01 : v - 1;
    },
  };
}
async function paint(s, plan, bytes) {
  const { w, h, top, left, units } = plan,
    step = units < 20000 ? 4 : 12;
  const source = s.provider === 'MRMS' ? await mrms(bytes) : await geotiff(bytes, s, units);
  const rows = [];
  for (let y = 0; y < h + step; y += step) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (top + y + 0.5)) / units))) * 180) / Math.PI,
      row = [];
    for (let x = 0; x < w + step; x += step)
      row.push(source.project([((left + x + 0.5) / units) * 360 - 180, lat]));
    rows.push(row);
  }
  await source.prepare?.();
  const samples = new Float32Array(w * h).fill(NaN),
    rgba = new Uint8ClampedArray(w * h * 4);
  const colors = s.colors.map((c) => parseInt(c.slice(1), 16));
  const types = { 1: 0, 2: 0, 3: 1, 6: 2, 7: 3, 91: 0, 96: 2 };
  for (let y = 0; y < h; y++) {
    const j = Math.floor(y / step),
      fy = y / step - j;
    for (let x = 0; x < w; x++) {
      const i = Math.floor(x / step),
        fx = x / step - i;
      const a = rows[j][i],
        b = rows[j][i + 1],
        c = rows[j + 1][i],
        d = rows[j + 1][i + 1];
      const at = (k) =>
        Math.floor((a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + d[k] * fx) * fy);
      let v = source.read(at(0), at(1)),
        idx;
      if (!Number.isFinite(v)) continue;
      if (s.id === 'usType') idx = v = types[v];
      else if (s.id === 'filuo' || s.id === 'fikau') idx = v = v - 2;
      else if (s.field === 'dbzh') idx = Math.min(9, Math.floor((v + 5) / 5));
      else {
        if (v <= 0) continue;
        idx = 0;
        while (idx + 1 < s.labels.length && v >= s.labels[idx + 1]) idx++;
      }
      const col = colors[idx],
        k = x + y * w;
      if (col == null) continue;
      samples[k] = v;
      rgba[k * 4] = col >> 16;
      rgba[k * 4 + 1] = (col >> 8) & 255;
      rgba[k * 4 + 2] = col & 255;
      rgba[k * 4 + 3] = 255;
    }
  }
  return { samples, rgba };
}
self.onmessage = async ({ data: { seq, s, url, plan } }) => {
  try {
    const { samples, rgba } = await paint(s, plan, await download(url));
    self.postMessage({ seq, samples, rgba }, [samples.buffer, rgba.buffer]);
  } catch (e) {
    self.postMessage({ seq, error: e.message });
  }
};
