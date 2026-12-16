const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const logged = [], hits = [];
  let now = 1800000000000, code = 200, control = '', value = 'data';
  const env = {
    Date: {now: () => now, parse: Date.parse},
    crypto, TextEncoder, AbortSignal, setTimeout, clearTimeout, light3D: true,
    // Denied storage must leave memory caching and downloads operational.
    indexedDB: {open() { throw Error('Storage disabled'); }},
    apiMonitor: {
      reused: (...args) => hits.push(args),
      fetchJSON: async (url, signal, opts, decode) => {
        logged.push(opts.provider);
        if (code !== 200) throw Error('HTTP ' + code);
        return decode(new Response(value, {headers: {'cache-control': control}}));
      },
    },
  };
  const src = fs.readFileSync(__dirname + '/../dist/live-cache.js', 'utf8');
  const cache = vm.runInNewContext(src.replace('return { read, discard, usage, deadline, tileUnits };',
    'return { read, discard, usage, deadline, tileUnits, prune, expires };') + '\nliveCache', env);
  return {
    logged, hits, cache,
    advance(ms) { now += ms; },
    configure(body, header = '', status = 200) { value = body; control = header; code = status; },
    get: (url, provider = 'FMI') => cache.read(url, {kind: 'station', provider, ttl: 300}, async blob => {
      const data = await blob.text();
      if (data === 'bad') throw Error('Invalid data');
      return data;
    }),
  };
}
test('Live responses share concurrent reads, expire on time and isolate providers and frames', async () => {
  const f = fixture();
  const url = 'https://example.test/scan?t=1';
  const a = f.get(url), b = f.get(url);
  assert.equal(a, b);
  assert.equal(await a, 'data');
  f.configure('next');
  assert.equal(await f.get(url, 'JMA'), 'next');
  assert.equal(await f.get(url + '2'), 'next');
  f.advance(299999);
  assert.equal(await f.get(url), 'data');
  f.advance(1);
  assert.equal(await f.get(url), 'next');
  assert.deepEqual(f.logged, ['FMI','JMA','FMI','FMI']);
  assert.deepEqual(f.hits, [['FMI','memory'],['FMI','memory']]);
  f.configure('rewound');
  f.advance(-1000);
  assert.equal(await f.get(url), 'rewound');
});
test('Live cache discards failed downloads and malformed payloads and respects source cache rules', async () => {
  const f = fixture();
  f.configure('none', '', 503);
  await assert.rejects(f.get('a'), /503/);
  f.configure('bad');
  await assert.rejects(f.get('a'), /Invalid/);
  f.configure('once', 'no-store');
  assert.equal(await f.get('a'), 'once');
  f.configure('short', 'public, max-age=10');
  assert.equal(await f.get('a'), 'short');
  f.advance(10000);
  f.configure('new');
  assert.equal(await f.get('a'), 'new');
  const expires = f.cache.expires;
  assert.equal(expires(new Headers({'Cache-Control': 'max-age=15', Age: '10'}), 1000, 60), 6000);
  assert.equal(expires(new Headers({'Cache-Control': 'private'}), 1000, 60), 1000);
});
test('Only completed, reusable live data has a deadline for instant timeline selection', async () => {
  const f = fixture();
  const deadline = () => f.cache.deadline('station', 'FMI', 'scan');
  f.configure('once', 'no-store');
  await f.get('scan');
  assert.equal(deadline(), 0);
  f.configure('tile', 'max-age=5');
  const inflight = f.get('scan');
  assert.equal(deadline(), 0);
  await inflight;
  assert.equal(deadline(), 1800000005000);
  assert.equal(f.cache.deadline('station', 'JMA', 'scan'), 0);
  f.advance(5000);
  assert.equal(deadline(), 0);
});
test('Distant tiles stay compressed within 4 MiB and expire on their original deadline', async () => {
  const f = fixture();
  const get = (url, compact = true) => f.cache.read(url,
    {kind: 'tile', provider: 'Test', ttl: 300, compact}, blob => blob.size);
  const deadline = url => f.cache.deadline('tile', 'Test', url);
  const size = 2 * 1024 * 1024;
  f.configure(new Uint8Array(size), 'max-age=2');
  await get('near', false);
  for (const name of ['a','b','c']) await get(name);
  assert.ok(deadline('near'));
  assert.equal(deadline('a'), 0);
  assert.ok(deadline('b'));
  f.advance(1500);
  assert.equal(await get('b', false), size);
  assert.equal(f.logged.length, 4);
  f.advance(500);
  assert.equal(deadline('b'), 0);
  assert.equal(deadline('c'), 0);
  f.configure('once', 'private');
  await get('private');
  assert.equal(deadline('private'), 0);
});
test('Live storage evicts expired and future entries and enforces both caps newest first', () => {
  const {cache} = fixture();
  const rows = Array.from({length: 170}, (_, key) => ({key, size: 10, at: key, expires: 201}));
  const removed = [];
  cache.prune([...rows, {key:'expired',at:190,expires:200}, {key:'future',at:210,expires:250}],
    200, id => removed.push(id));
  assert.deepEqual(removed, ['future','expired',9,8,7,6,5,4,3,2,1,0]);
  const big = [];
  cache.prune(rows.slice(0,4).map(row => ({...row, size: 10000000})), 200, id => big.push(id));
  assert.deepEqual(big, [0]);
});
