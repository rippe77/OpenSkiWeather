import { invitePage } from './invite.js';

const lifetime = 90 * 86400;
const cookieName = '__Host-osw';
const token = /^[A-Za-z0-9_-]{43}$/;
const invitation = 'OpenSkiWeather/invite/v1';
const encoder = new TextEncoder();
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

function decode(value) {
  if (!token.test(value)) return null;
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='), c => c.charCodeAt(0));
  return encode(bytes) === value ? bytes : null;
}

const immutable = /^\/(?:vendor\/)?[\w-][\w.-]*\.[a-f0-9]{20}\.(?:js|css|wasm|webmanifest|png|svg)$/;
const skiChunk = /^\/ski\/[a-f0-9]{14}\.json$/;
const inventories = new Set(['/outdoor-bc.json','/outdoor-historic.json','/outdoor-se.json','/outdoor-jp.json',
  '/ski/index.json', '/regions.json', '/snotel.json',
  '/sweden-snow.json', '/swiss-stations.json']);

function reply(body, status, extra = {}) {
  const headers = new Headers(extra);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(body, { status, headers });
}

// The link contains a derived invitation, never the secret that signs sessions.
function signingKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign', 'verify']);
}

async function match(secrets, signature, message) {
  const bytes = decode(signature);
  if (!bytes) return null;
  for (const secret of secrets) {
    const key = await signingKey(secret);
    if (await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(message))) return key;
  }
  return null;
}

const session = (origin, expires) => 'OpenSkiWeather/session/v1/' + origin + '/' + expires;

async function validSession(request, secrets, origin, now) {
  const cookies = (request.headers.get('Cookie') || '').split(';')
    .map(c => c.trim()).filter(c => c.startsWith(cookieName + '='));
  if (cookies.length !== 1) return false;
  const parts = /^(\d{10})\.([\w-]{43})$/.exec(cookies[0].slice(cookieName.length + 1));
  if (!parts || +parts[1] <= now || +parts[1] > now + lifetime) return false;
  return !!await match(secrets, parts[2], session(origin, parts[1]));
}

// Bound chunked requests as well as requests with a Content-Length header.
async function readKey(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > 43) return '';
  const reader = request.body.getReader();
  let value = '';
  for (;;) {
    const { done, value: chunk } = await reader.read();
    if (done) return value;
    if (value.length + chunk.length > 43) {
      await reader.cancel();
      return '';
    }
    value += String.fromCharCode(...chunk);
  }
}

async function exchange(request, secrets, origin, now) {
  const headers = request.headers;
  if (headers.get('Origin') !== origin || headers.get('X-OSW-Invite') !== '1' ||
      headers.get('Content-Type')?.split(';')[0] !== 'text/plain') return reply(null, 403);
  const key = await match(secrets, await readKey(request), invitation);
  if (!key) return reply(null, 403);
  const expires = now + lifetime;
  const sig = encode(await crypto.subtle.sign('HMAC', key, encoder.encode(session(origin, expires))));
  return reply(null, 204, {
    'Set-Cookie': cookieName + '=' + expires + '.' + sig +
      '; Path=/; Max-Age=' + lifetime + '; Secure; HttpOnly; SameSite=Lax',
  });
}

function landing(request, status) {
  const nonce = encode(crypto.getRandomValues(new Uint8Array(18)));
  const csp = [
    "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
    "connect-src 'self'", "img-src data:", "style-src 'nonce-" + nonce + "'", "script-src 'nonce-" + nonce + "'",
  ];
  return reply(request.method === 'HEAD' ? null : invitePage(nonce, status), status, {
    'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp.join('; '),
  });
}

export default {
  async fetch(request, env) {
    const { origin, pathname, protocol, hostname } = new URL(request.url);
    const now = Math.floor(Date.now() / 1000);
    if (protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(hostname))
      return reply(null, 403);
    const secrets = (env.INVITE_SECRETS || '').split(',').map(s => s.trim());
    const entry = pathname === '/' || pathname === '/index.html' || pathname === '/invite';
    if (secrets.length > 8 || !secrets.every(s => token.test(s)))
      return entry ? landing(request, 503) : reply(null, 503);
    if (pathname === '/session')
      return request.method === 'POST' ? exchange(request, secrets, origin, now) : reply(null, 405, {Allow:'POST'});
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(null, 405, {Allow:'GET, HEAD'});
    // Always consume a new invitation, including in browsers with an existing session.
    if (pathname === '/invite') return landing(request, 200);
    if (!await validSession(request, secrets, origin, now))
      return entry ? landing(request, 401) : reply(null, 401);

    const headers = new Headers();
    for (const name of ['Range', 'If-None-Match', 'If-Modified-Since']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    const asset = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers }));
    const response = reply(asset.body, asset.status, asset.headers);
    // The entry page and all errors stay uncached. Only authorised static
    // responses may enter this browser's private HTTP cache. Separate
    // sessions and direct navigations from reusable subresource requests.
    if (asset.status === 200 || asset.status === 304) {
      const hashed = immutable.test(pathname) || skiChunk.test(pathname);
      if (hashed || inventories.has(pathname)) {
        response.headers.append('Vary', 'Cookie, Sec-Fetch-Mode');
        const reusable = hashed && request.headers.get('Sec-Fetch-Mode') !== 'navigate';
        response.headers.set('Cache-Control', reusable
          ? 'private, max-age=31536000, immutable'
          : 'private, no-cache, must-revalidate');
      }
    }
    return response;
  },
};
