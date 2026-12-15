// Run on a clean checkout after prepare-worker.mjs. No production keys or provider requests.
import { createTestHarness } from 'wrangler';
import { chromium } from 'playwright-core';
import { randomBytes, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const secret = randomBytes(32).toString('base64url');
const key = createHmac('sha256', secret).update('OpenSkiWeather/invite/v1').digest('base64url');
const { build, ...config } = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const server = createTestHarness({ workers: [{config, secrets: {INVITE_SECRETS: secret}}] });

async function check(browser, origin, width) {
  const context = await browser.newContext({
    viewport: {width, height: 820}, hasTouch: width < 500, isMobile: width < 500,
  });
  const errors = [];
  await context.route('**/*', route => {
    const req = route.request();
    if (req.url().includes(key) || JSON.stringify(req.headers()).includes(key))
      errors.push('Invitation appeared in a request URL or headers');
    return req.url().startsWith(origin + '/') ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', err => errors.push(err.message));
  assert.equal((await page.goto(origin+'/')).status(), 401);
  assert.equal(await page.locator('#title').innerText(), 'Invitation required');
  for (const path of ['/app.js', '/ski/index.json', '/sw.js', '/?offline=latest'])
    assert.equal((await context.request.get(origin + path)).status(), 401);

  await page.goto(origin + '/invite#key=' + randomBytes(32).toString('base64url'));
  await page.getByText('Link unavailable').waitFor();
  assert.equal(page.url(), origin + '/invite');
  // A corrected invitation may arrive in the same tab as an expired one.
  await page.goto(origin + '/invite#key=' + key);
  await page.waitForURL(origin + '/');
  await page.waitForSelector('#map.leaflet-container');
  const cookies = await context.cookies();
  assert(cookies.some(c => c.name === '__Host-osw' && c.secure && c.httpOnly));
  assert(!JSON.stringify(cookies).includes(key));
  assert(!await page.evaluate(() => document.cookie.includes('__Host-osw')));
  for (const path of ['/ski/index.json', '/LICENSE.txt', '/DATA_SOURCES.txt'])
    assert.equal(await page.evaluate(async p => (await fetch(p)).status, path), 200);
  assert.equal((await page.reload()).status(), 200);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('./sw.js', {scope:'./'});
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(Error('Offline install failed')), 20000)),
    ]);
  });
  await page.reload();
  assert(await page.evaluate(() => !!navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.goto(origin + '/?offline=latest');
  await page.waitForSelector('#offlineButton', {state:'attached'});
  assert.equal(await page.title(), 'OpenSkiWeather · Mountain weather for freeriders');
  await context.setOffline(false);
  await context.clearCookies();
  assert.equal((await page.goto(origin + '/')).status(), 401);
  assert.equal(await page.locator('#title').innerText(), 'Invitation required');
  assert.deepEqual(errors, []);
  await context.close();
  console.log(width + 'px · Invite, cookie, protected map assets, offline shell and access after clearing cookies passed.');
}

let browser;
try {
  const { url } = await server.listen();
  let executablePath = process.env.CHROME_BIN;
  if (!executablePath && process.platform === 'linux') {
    const { default: binary } = await import('@sparticuz/chromium');
    executablePath = await binary.executablePath();
  }
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  for (const width of [390,1300]) await check(browser, url.origin, width);
} finally {
  await browser?.close();
  await server.close();
}
