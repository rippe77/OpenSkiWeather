import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker from '../worker/index.js';

const origin = 'https://ski.example';
const secret = () => randomBytes(32).toString('base64url');
const invite = s => createHmac('sha256', s).update('OpenSkiWeather/invite/v1').digest('base64url');
const first = secret(), second = secret();
const signed = (s, expires) => {
  const sig = createHmac('sha256', s).update('OpenSkiWeather/session/v1/' + origin + '/' + expires).digest('base64url');
  return '__Host-osw=' + expires + '.' + sig;
};

function service(secrets = first, status = 200) {
  const assets = [];
  const env = {
    INVITE_SECRETS: secrets,
    ASSETS: { async fetch(r) {
      assets.push(r);
      return new Response(r.method === 'HEAD' || status === 304 ? null : 'protected', {
        status, headers: { 'cache-control': 'public, max-age=3600', 'content-type': 'text/plain', etag: '"file"' },
      });
    } },
  };
  const get = (path, cookie = '', method = 'GET', headers = {}) =>
    worker.fetch(new Request(new URL(path, origin), { method, headers: { cookie, ...headers } }), env);
  const post = (body, extra = {}) => worker.fetch(new Request(origin + '/session', {
    method: 'POST', headers: { origin, 'content-type': 'text/plain', 'x-osw-invite': '1', ...extra }, body,
  }), env);
  return { get, post, assets };
}

async function start(s, key = first) {
  const result = await s.post(invite(key));
  assert.equal(result.status, 204);
  const cookie = result.headers.get('set-cookie');
  assert.match(cookie, /^__Host-osw=\d+\.[\w-]{43};/);
  for (const directive of ['Secure', 'HttpOnly', 'Path=/', 'Max-Age=7776000', 'SameSite=Lax'])
    assert.ok(cookie.split('; ').includes(directive));
  assert.doesNotMatch(cookie, /Domain=/i);
  assert(!cookie.includes(key) && !cookie.includes(invite(key)));
  return cookie.split(';')[0];
}

test('Every path is gated, including offline navigation, icons, raw files and HEAD', async () => {
  const s = service();
  for (const path of ['/', '/index.html', '/?offline=latest', '/?key=' + invite(first),
    '/dist/index.html', '/app.js?v=10', '/sw.js', '/ski/index.json', '/openskiweather.svg',
    '/vendor/leaflet.js', '/manifest.webmanifest', '/LICENSE.txt', '/.env', '/%69ndex.html']) {
    for (const method of ['GET', 'HEAD']) {
      const r = await s.get(path, '', method);
      assert.equal(r.status, 401, path);
      assert.match(r.headers.get('cache-control'), /no-store/);
      assert.equal(r.headers.get('set-cookie'), null);
      const text = await r.text();
      assert(!text.includes(invite(first)) && !text.includes(first) && !text.includes('app.js'));
      if (method === 'HEAD') assert.equal(text, '');
    }
  }
  assert.equal(s.assets.length, 0);
});

test('Missing, empty or malformed Worker configuration fails closed', async () => {
  for (const config of [null, '', 'short', first + ',bad', first + ',', Array(9).fill(first).join(',')]) {
    const s = service(config);
    assert.equal((await s.post(invite(first))).status, 503);
    assert.equal((await s.get('/sw.js', signed(first, Math.floor(Date.now()/1000)+3600))).status, 503);
    assert.equal(s.assets.length, 0);
  }
});

test('Exchange requires a same-origin POST and a valid key, never echoes credentials', async () => {
  const s = service();
  for (const [body, headers] of [[invite(second)], [first], [''], ['x'.repeat(10000)], ['.'],
    [invite(first), {origin:'https://other.example'}], [invite(first),{'content-type':'application/json'}],
    [invite(first),{'x-osw-invite':''}], [invite(first),{'origin':'null'}]]) {
    const r = await s.post(body, headers);
    assert.ok([400,403,413].includes(r.status));
    assert(!r.headers.has('set-cookie') && !r.headers.has('access-control-allow-origin'));
    const output = await r.text();
    assert(!output.includes(invite(first)) && !output.includes(first));
  }
  assert.equal((await s.get('/session')).status, 405);
  assert.equal((await s.get('/app.js', '', 'POST')).status, 405);
  assert.equal(s.assets.length, 0);
});

test('Private assets work in an authorised browser without forwarding the session', async () => {
  const s = service();
  const cookie = await start(s);
  for (const path of ['/', '/sw.js', '/build.json', '/vendor/maplibre-gl.js', '/style.css?v=11']) {
    const r = await s.get(path, 'unrelated=yes; ' + cookie);
    assert.equal(await r.text(), 'protected');
    assert.match(r.headers.get('cache-control'), /private.*no-store/);
    assert.equal(s.assets.at(-1).headers.get('cookie'), null);
    assert.equal(s.assets.at(-1).url, origin + path);
  }
  assert.equal((await s.get('/invite', cookie)).status, 200);
  assert.equal(s.assets.length, 5);
});

test('Only authenticated fingerprinted assets get long-lived private caching', async () => {
  const s = service(), cookie = await start(s);
  const hash = 'abc0123456789def0123';
  const fixed = ['/app.' + hash + '.js', '/vendor/maplibre-gl.' + hash + '.js', '/sun.' + hash + '.wasm',
    '/style.' + hash + '.css', '/ski/0123456789abcd.json'];
  const mutable = ['/ski/index.json','/regions.json','/sweden-snow.json','/swiss-stations.json','/snotel.json'];
  for (const path of [...fixed, ...mutable]) {
    const r = await s.get(path, cookie);
    assert.equal(r.headers.get('cache-control'), fixed.includes(path)
      ? 'private, max-age=31536000, immutable' : 'private, no-cache, must-revalidate');
    assert.match(r.headers.get('vary'), /Cookie, Sec-Fetch-Mode/i);
    const nav = await s.get(path, cookie, 'GET', {'Sec-Fetch-Mode':'navigate'});
    assert.match(nav.headers.get('cache-control'), /no-cache/);
    const denied = await s.get(path, '', 'GET', {'If-None-Match':'"known"'});
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('cache-control'), /no-store/);
  }
  for (const path of ['/invite', '/index.html', '/build.json?hash=' + hash, '/sw.js?v=' + hash,
    '/app.js?v=' + hash, '/ski/not-a-hash.json', '/LICENSE.txt']) {
    assert.equal((await s.get(path, cookie)).headers.get('cache-control'), 'private, no-store');
  }
});

test('Authorised conditional reads keep validators and asset errors cannot persist', async () => {
  for (const status of [304, 404, 500]) {
    const s = service(first, status), cookie = await start(s);
    for (const path of ['/regions.json', '/ski/0123456789abcd.json']) {
      const r = await s.get(path, cookie, 'GET', {'If-None-Match':'"file"'});
      assert.equal(r.status, status);
      assert.equal(s.assets.at(-1).headers.get('if-none-match'), '"file"');
      assert.equal(r.headers.get('etag'), '"file"');
      assert.match(r.headers.get('cache-control'), status !== 304 ? /private.*no-store/
        : path.startsWith('/ski/') ? /private.*immutable/ : /private.*must-revalidate/);
    }
  }
});

test('Tampering, stale sessions and other hostnames fail, rotation is per invitation', async () => {
  const s = service(first + ', ' + second);
  const a = await start(s), b = await start(s, second);
  const other = service(second);
  const now = Math.floor(Date.now()/1000);
  for (const bad of [a + 'x', a.replace(/=\d+/, '=' + (now+40)), signed(first,now-1),
    signed(first,now+7776100), '__Host-osw=' + invite(first), a + '; ' + b,
    signed(invite(first),now+300), a.slice(0,-2)+'==']) {
    assert.equal((await s.get('/app.js', bad)).status, 401);
  }
  assert.equal((await s.get('https://other.example/', a)).status, 401);
  assert.equal((await other.post(invite(first))).status, 403);
  assert.equal((await other.get('/style.css', a)).status, 401);
  assert.equal((await other.get('/style.css', b)).status, 200);
  assert.equal((await other.get('/', b)).status, 200);
});

test('The invitation page cleans history before exchange and loads no third-party content', async () => {
  const r = await service().get('/invite');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await r.text();
  assert.doesNotMatch(html, /<script[^>]+src=|localStorage|sessionStorage|document\.cookie|app\.js/);
  const src = html.match(/<script[^>]*>([\s\S]+?)<\/script>/)[1];
  for (const [hash, status] of [['',0], ['#key=bad',0], ['#key='+invite(second),403], ['#key='+invite(first),204]]) {
    const events = [];
    const el = { textContent: '' };
    const location = {hash, pathname: '/invite', replace(path) { events.push(path); }};
    const task = vm.runInNewContext(src, {
      window: { addEventListener(name) { assert.equal(name, 'hashchange'); } },
      document: { getElementById: () => el }, location, URLSearchParams,
      history: { replaceState(_a, _b, path) { events.push('clean'); assert.equal(path, '/invite'); } },
      fetch: async (url, opts) => {
        events.push('exchange');
        assert.equal(url, '/session');
        assert.equal(opts.method, 'POST');
        assert.equal(opts.body, hash.slice(5));
        assert.equal(opts.redirect,'error');
        return { status };
      },
    });
    await task;
    assert.deepEqual(events, !hash ? [] : !status ? ['clean'] : status === 204 ? ['clean','exchange','/'] : ['clean','exchange']);
    assert(!el.textContent.includes(invite(first)) && !el.textContent.includes(invite(second)));
  }
});

test('Wrangler must run the access check and test the same release before deployment', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url)));
  assert.equal(config.main, 'worker/index.js');
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.assets.binding, 'ASSETS');
  assert.equal(config.assets.directory, './.worker-assets');
  assert.equal(config.preview_urls, false);
  assert.equal(config.build.command, 'node scripts/prepare-worker.mjs');
  assert.equal(config.vars?.INVITE_SECRETS, undefined);
});
