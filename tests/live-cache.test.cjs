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
  const cache = vm.runInNewContext(src.replace('return { read, discard, usage };',
    'return { read, discard, usage, prune, expires };') + '\nliveCache', env);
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
