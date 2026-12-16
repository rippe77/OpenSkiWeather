// Usage: node scripts/build-ski.mjs <directory containing lifts.geojson and runs.geojson> <YYYY-MM-DD>
// Use one OpenSkiData build (https://www.openskidata.org/). Download at most once/day.
// The files are GeoJSON feature collections with one feature per line.
// Keep the modified, downloadable database under ODbL 1.0.
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const [dir, date] = process.argv.slice(2);
if (!dir || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Missing input directory or build date');
const out = 'dist/ski',
  n = 2048,
  cells = new Map(),
  coverage = new Map();
const counts = { lift: 0, run: 0, area: 0 };
const layers = { piste: 0, freeride: 0, touring: 0 };
const routeDetails = { features: 0, descriptions: 0, websites: 0 };
function routeInfo(p, coords) {
  if (!/^[a-f0-9]{40}$/.test(p.id)) throw Error('Invalid OpenSkiMap object ID');
  const heights = coords.map((point) => point[2]);
  const valid = heights.every(Number.isFinite);
  const info = [
    p.id,
    valid ? Math.round(Math.min(...heights)) : null,
    valid ? Math.round(Math.max(...heights)) : null,
  ];
  const text = typeof p.description === 'string' ? p.description.trim() : '';
  const sites = [...new Set((p.websites || []).filter((url) => typeof url === 'string' && url.startsWith('https://')))];
  if (text || sites.length) info.push(text || null);
  if (sites.length) info.push(sites);
  routeDetails.features++;
  if (text) routeDetails.descriptions++;
  if (sites.length) routeDetails.websites++;
  return info;
}
// Touring often describes an ascent. Only a separate downhill tag marks a descent.
function runLayers(p) {
  const keys = [];
  if (p.uses.includes('downhill'))
    keys.push(p.difficulty === 'freeride' || p.grooming === 'backcountry' ? 'freeride' : 'piste');
  if (p.uses.includes('skitour')) keys.push('touring');
  return keys;
}
function tile(lng, lat) {
  return [
    Math.floor((n * (lng + 180)) / 360),
    Math.floor((n * (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI)) / 2),
  ];
}
function morton(k) {
  const x = k % n,
    y = Math.floor(k / n);
  let result = 0;
  for (let i = 0; i < 11; i++) result |= (((x >> i) & 1) << (2 * i)) | (((y >> i) & 1) << (2 * i + 1));
  return result;
}
function signed(d) {
  let out = '',
    v = d < 0 ? ~(d << 1) : d << 1;
  while (v >= 32) {
    out += String.fromCharCode(95 + (v & 31));
    v >>>= 5;
  }
  return out + String.fromCharCode(63 + v);
}
// Encoded polyline at 1e-5 degree precision, with latitude first.
function encode(coords) {
  let a = 0,
    b = 0,
    s = '',
    count = 0;
  for (const [lon, lat] of coords) {
    const x = Math.round(1e5 * lat),
      y = Math.round(1e5 * lon);
    if (s && x === a && y === b) continue;
    s += signed(x - a) + signed(y - b);
    a = x;
    b = y;
    count++;
  }
  return { s, count };
}
for (const type of ['lifts', 'runs']) {
  const lift = type === 'lifts';
  const input = createInterface({
    input: fs.createReadStream(join(dir, type + '.geojson')),
    crlfDelay: Infinity,
  });
  let end = false,
    features = 0;
  for await (const line of input) {
    if (line.trim() === ']}') {
      end = true;
      continue;
    }
    if (!line.startsWith('{"geometry"')) continue;
    const { geometry: g, properties: p } = JSON.parse(line);
    if (p.status !== 'operating' || p.access === 'private') continue;
    const keys = lift ? [] : runLayers(p);
    if (!lift && !keys.length) continue;
    const area = g.type === 'Polygon';
    if (!area && g.type !== 'LineString') throw Error('Check geometry type ' + g.type);
    const coords = area ? g.coordinates[0] : g.coordinates;
    const lines = (area ? g.coordinates : [coords]).map(encode);
    // Very short features can collapse to one point at polyline precision.
    if (lines.some((l) => l.count < (area ? 4 : 2))) continue;
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    for (const [lon, lat] of coords) {
      x0 = Math.min(lon, x0);
      x1 = Math.max(lon, x1);
      y0 = Math.min(lat, y0);
      y1 = Math.max(lat, y1);
    }
    if (!Number.isFinite(x0 + x1 + y0 + y1) || x1 - x0 > 2 || y1 - y0 > 2)
      throw Error('Check feature extent ' + p.id);
    const [x, y] = tile((x0 + x1) / 2, (y0 + y1) / 2);
    const cell = x + y * n;
    const round = (d) => Math.round(d * 1e5) / 1e5;
    const [west, north] = tile(round(x0), round(y1)),
      [east, south] = tile(round(x1), round(y0));
    for (let i = west; i <= east; i++)
      for (let j = north; j <= south; j++) {
        const k = i + j * n;
        if (!coverage.has(k)) coverage.set(k, new Set());
        coverage.get(k).add(cell);
      }
    const record = [
      lift ? 2 : area ? 1 : 0,
      lift ? p.liftType || 'lift' : p.difficulty || 'unknown',
      lift ? 0 : p.difficultyConvention === 'north_america' ? 1 : p.difficultyConvention === 'japan' ? 2 : 0,
      String(p.name || ''),
      String(p.ref || ''),
      area ? lines.map((l) => l.s) : lines[0].s,
    ];
    // Keep the six-field form for ordinary pistes and lifts. Store shared geometry once.
    if (keys.includes('freeride') || keys.includes('touring')) record.push(keys, routeInfo(p, coords));
    for (const key of keys) layers[key]++;
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push(JSON.stringify(record));
    counts[lift ? 'lift' : area ? 'area' : 'run']++;
    features++;
  }
  if (!end || !features) throw Error('Check input schema or truncated file: ' + type);
}
fs.mkdirSync(out, { recursive: true });
const files = [],
  groups = new Map();
let batch = [],
  bytes = 0;
function flush() {
  if (!batch.length) return;
  const payload = '[' + batch.join(',\n') + ']\n';
  const file = createHash('sha256').update(payload).digest('hex').slice(0, 14) + '.json';
  fs.writeFileSync(join(out, file), payload);
  files.push(file);
  batch = [];
  bytes = 0;
}
for (const cell of [...cells.keys()].sort((a, b) => morton(a) - morton(b))) {
  const records = cells.get(cell),
    size = records.reduce((s, r) => s + r.length, 0);
  if (bytes + size > 90000) flush();
  groups.set(cell, files.length);
  batch.push(...records);
  bytes += size;
}
flush();
const index = {};
for (const [k, entries] of [...coverage].sort((a, b) => a[0] - b[0])) {
  const ids = [...new Set([...entries].map((c) => groups.get(c)))];
  index[k] = ids.length === 1 ? ids[0] : ids;
}
const manifest = {
  date,
  counts,
  layers,
  routeDetails,
  license: 'https://opendatacommons.org/licenses/odbl/1-0/',
  source: 'https://www.openskidata.org/',
  credits:
    "OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First, © Mapterhorn",
  format:
    '[0 line, 1 polygon or 2 lift; grade or lift type; 0 Europe, 1 North America or 2 Japan; name; ref; encoded polyline5 or polygon rings; optional layer names (default piste for non-lifts); optional route details [OpenSkiMap object ID, low and high vertex elevations in metres, optional description, optional HTTPS websites]]. Layer counts overlap on shared routes. Index key = x + 2048*y at zoom 11. Files are relative to this manifest.',
  files,
  index,
};
fs.writeFileSync(join(out, 'index.json'), JSON.stringify(manifest) + '\n');
for (const f of fs.readdirSync(out))
  if (/^[0-9a-f]{14}\.json$/.test(f) && !files.includes(f)) fs.unlinkSync(join(out, f));
console.log({ counts, layers, routeDetails, files: files.length, cells: coverage.size });
