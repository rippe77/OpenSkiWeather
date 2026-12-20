// Run on a clean checkout after prepare-worker.mjs. No production keys or provider requests.
import { createTestHarness } from 'wrangler';
import { chromium } from 'playwright-core';
import { randomBytes, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { checkGpx, checkGpxReload, checkGpxOffline } from '../tests/gpx.browser.mjs';
import { checkWrappedLayer } from '../tests/layer-layout.browser.mjs';
import { checkAreas } from '../tests/areas.browser.mjs';
import { checkOutdoor } from '../tests/outdoor.browser.mjs';
import { checkSatellitePicker } from '../tests/satellite-picker.browser.mjs';
import { checkImageryCache } from '../tests/imagery-cache.browser.mjs';
import { checkWeek } from '../tests/forecast.browser.mjs';
import { checkJapanLive } from '../tests/jma.browser.mjs';
import { checkNavigation } from '../tests/navigation.browser.mjs';
import { checkTopoMaps, checkLocalMapOffline } from '../tests/topo-maps.browser.mjs';

const secret = randomBytes(32).toString('base64url');
const key = createHmac('sha256', secret).update('OpenSkiWeather/invite/v1').digest('base64url');
const { build, ...config } = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const buildInfo = JSON.parse(readFileSync('.worker-assets/build.json', 'utf8'));
const server = createTestHarness({ workers: [{config, secrets: {INVITE_SECRETS: secret}}] });

async function checkBuild(page) {
  const { revision, builtAt } = buildInfo;
  const version = page.locator('#buildVersion'), time = page.locator('#buildTime');
  const reload = page.locator('#reloadBuild');
  const status = text => page.locator('#buildStatus').getByText(text).waitFor();
  await page.click('#aboutToggle');
  await status('Matches server version');
  assert.equal(await version.getAttribute('title'), revision);
  assert.equal(await time.getAttribute('datetime'), builtAt);
  assert(await reload.isHidden());

  // A second deployment of the same commit also invalidates the displayed build.
  await page.route('**/build.json', route => route.fulfill({
    json: {revision, builtAt: new Date(Date.parse(builtAt) + 60000).toISOString()},
  }), {times: 1});
  await page.click('#checkBuild');
  await status('Different version on server');
  assert(await reload.isVisible());
  assert.equal(await time.getAttribute('datetime'), builtAt);
  await page.route('**/build.json', route => route.fulfill({status: 401}), {times: 1});
  await page.click('#checkBuild');
  await status('Could not verify server version');
  assert(await reload.isHidden());
  await page.route('**/build.json', route => route.fulfill({
    json: {revision: (revision.startsWith('a') ? 'b' : 'a').repeat(64), builtAt},
  }), {times: 1});
  await page.click('#checkBuild');
  await status('Different version on server');
  assert.equal(await version.getAttribute('title'), revision);
  await Promise.all([page.waitForEvent('load'), reload.click()]);
  assert(await page.locator('#about').isHidden());
  await page.waitForSelector('#skiTouring[aria-pressed="true"]', {state:'attached'});
  assert.equal(await page.locator('#skiFreeride').getAttribute('aria-pressed'), 'true');
}

const terrainPattern = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**';
async function terrainFixture(page, color = 'rgb(135,180,0)') { // Terrarium 1,972 m above sea level
  const png = await page.evaluate(color => {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 256;
    const ctx = tile.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0,0,256,256);
    return tile.toDataURL().split(',')[1];
  }, color);
  return {headers: {'Access-Control-Allow-Origin':'*'}, contentType:'image/png', body:Buffer.from(png,'base64')};
}

async function checkElevation(page, width) {
  const fixture = await terrainFixture(page);
  let tiles = 0;
  await page.route(terrainPattern, route => {
    if (route.request().url().includes('/terrarium/14/')) tiles++;
    return route.fulfill(fixture);
  });
  const x = width / 2 - 60, y = 300;
  const height = page.locator('#readElevation');
  if (width < 500) await page.touchscreen.tap(x,y);
  else await page.mouse.move(x,y);
  await height.getByText('1,972 m', {exact:true}).waitFor();
  assert.equal(await page.locator('#readClose').isVisible(), width < 500);
  assert.equal(await page.locator('#readMetrics > div').count(), 4);
  assert.equal(await page.locator('#inspection .read-elevation').count(), 1);
  assert.equal((await page.locator('#readDem').innerText()).trim(), '· Mapzen');
  // Keep the source, elevation and unit together in the narrow point card.
  await page.evaluate(() => {
    const source = document.getElementById('readDem'), previous = source.textContent;
    const row = source.closest('.read-elevation');
    for (const font of ['', 'DejaVu Sans, monospace']) {
      row.style.fontFamily = font;
      for (const label of ['NRCan 1 m','Veneto 2 m','GSI DEM1A']) {
        source.textContent = ' · ' + label;
        if (row.scrollWidth > row.clientWidth || row.offsetHeight > Math.ceil(parseFloat(getComputedStyle(row).lineHeight)))
          throw Error('Wrapped elevation for ' + label + ' in ' + getComputedStyle(row).fontFamily);
      }
    }
    row.style.removeProperty('font-family');
    source.textContent = previous;
  });
  assert(await page.locator('#inspection').evaluate(el => el.scrollWidth <= el.clientWidth));
  if (width >= 500) {
    await page.mouse.click(x,y);
    await page.locator('#readClose').waitFor();
    assert.equal(await height.innerText(), '1,972 m');
  }
  assert.equal(tiles, 1);
  await page.click('#readClose');
  await page.unroute(terrainPattern);
}

async function checkMap(page, context, width) {
  // Leaflet creates the map before the final scripts install the controls.
  await page.waitForFunction(() => document.getElementById('mapScale')?.textContent &&
    document.getElementById('measure')?.onclick != null);
  const scale = page.locator('#mapScale');
  const label = await scale.innerText();
  const scaleWidth = (await scale.boundingBox()).width;
  assert.match(label, /^\d+ (km|m)$/);
  const mobile = width < 500;
  if (mobile) {
    const button = page.locator('[aria-controls="hourPicker"]');
    const folded = await button.boundingBox();
    assert(await page.locator('#time').isHidden());
    assert(await page.locator('#play').isHidden());
    assert(await page.locator('#now').isHidden());
    assert.match(await button.innerText(), /^\d\d:\d\d$/);
    assert(folded.width < width / 2 && folded.height <= 44);
    assert(await page.locator('#miniModel').isHidden());
    const key = await page.locator('#smallLegend').boundingBox();
    const ramp = await page.locator('#smallLegend .ramp').boundingBox();
    const ticks = page.locator('#smallLegend .ticks span');
    assert(folded.x < 16 && folded.x + folded.width < key.x);
    assert(width - key.x - key.width < 16 && ramp.width > ramp.height);
    assert.equal(key.y + key.height, folded.y + folded.height);
    assert((await ticks.first().boundingBox()).x < (await ticks.last().boundingBox()).x);
    await button.tap();
    assert(await page.locator('#time').isVisible());
    const picker = await page.locator('#hourPicker').boundingBox();
    assert(picker.y + picker.height < folded.y);
    assert(picker.y + picker.height < key.y);
    assert.deepEqual(await button.boundingBox(), folded);
    assert.deepEqual(await page.locator('#smallLegend').boundingBox(), key);
    await button.tap();
    assert(await page.locator('#time').isHidden());
    await page.tap('#layersToggle');
    await page.tap('#modelButton');
    await page.waitForSelector('#modelsDialog[open]');
    await page.keyboard.press('Escape');
    if (await page.locator('#hideLayers').isVisible()) await page.tap('#hideLayers');
  } else assert(await page.locator('#time').isVisible());

  const before = await page.evaluate(() => place.slice(2, 4));
  if (await page.locator('#moreTools').isVisible()) await page.click('#moreTools');
  await page.click('#measure');
  await page.waitForSelector('#measure[aria-pressed="true"]',{state:'attached'});
  await page.waitForSelector('#toolBar');
  if (mobile) assert(await page.locator('#measure').isHidden());
  const click = (x,y) => mobile ? page.touchscreen.tap(x,y) : page.mouse.click(x,y);
  await click(width/2 - 60, 300);
  await page.waitForSelector('#measurePath circle');
  await click(width/2 + 60, 390);
  await page.waitForSelector('#measurePath line');
  assert.match(await page.locator('#toolStatus').innerText(), /km · 2 points/);
  assert.deepEqual(await page.evaluate(() => place.slice(2,4)), before);
  await page.click('#zoomIn');
  await page.waitForFunction(old => {
    const bar = document.getElementById('mapScale');
    const kmPerPixel = parseFloat(bar.textContent) / bar.getBoundingClientRect().width;
    return !bar.hidden && Math.abs(kmPerPixel / old - 0.5) < 0.02;
  }, parseFloat(label) / scaleWidth);
  assert.equal(await page.locator('#measurePath circle').count(), 2);
  await page.click('#undoMeasure');
  assert.equal(await page.locator('#measurePath circle').count(), 1);
  await page.click('#endTool');
  assert.equal(await page.locator('#measurePath circle').count(), 0);

  await checkElevation(page, width);
  await checkNavigation(page,context);

  // Both route types are mapped around Chamonix in the local snapshot.
  await page.evaluate(() => map.setView([45.93, 6.87], 12, {animate: false}));
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('#readoutButton');
  const option = id => page.locator('#readoutOptions input[value="' + id + '"]');
  assert(!(await option('gust').isChecked()));
  await option('depth').uncheck();
  await option('gust').check();
  await page.click('#readoutDone');
  assert.deepEqual(await page.evaluate(() => inspectionMetrics()), ['wind','temp','fresh','gust']);
  await page.click('#readoutButton');
  await page.click('#readoutReset');
  assert(await option('depth').isChecked());
  assert(!(await option('gust').isChecked()));
  await page.click('#closeReadout');
  assert.deepEqual(await page.evaluate(() => inspectionMetrics()), ['wind','temp','fresh','depth']);
  const skiControls = page.locator('#skiControls');
  assert(await skiControls.isHidden());
  const pane = page.locator('#layersPane');
  const weather = await page.locator('#layerRows').boundingBox();
  await page.mouse.move(weather.x + 80, weather.y + 60);
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => document.getElementById('layersPane').scrollTop > 0);
  assert(await page.evaluate(() => {
    const pane = document.getElementById('layersPane');
    const scroll = pane.scrollTop;
    renderLayers();
    return pane.scrollTop === scroll && document.getElementById('layerRows').scrollTop === 0;
  }));
  for (const group of ['snow', 'live', 'terrain']) {
    await page.click('[data-group="' + group + '"]');
    assert.equal(await pane.evaluate(el => el.scrollTop), 0);
    const overflow = await page.locator('#layerRows').evaluate(el => el.scrollHeight - el.clientHeight);
    assert.equal(overflow, 0, group + ' layer list overflow in pixels at ' + width + 'px');
    if (group === 'snow') await checkWrappedLayer(page);
    if (group === 'live') {
      // Use a local forecast grid while live provider requests are blocked.
      await page.evaluate(() => {
        cancelGrid();
        const plan = gridPlan(box());
        const nodes = plan.points.map(() => ({hourly: {
          time: [stampTime()], wind_speed_10m: [7], wind_direction_10m: [180],
        }}));
        gridAt = Date.now();
        grid = surfaceFor(plan, nodes, false, gridAt);
        drawField();
      });
      const radar = page.locator('#layerRows .layer-row').filter({hasText: 'Europe radar'});
      const detail = page.locator('#gridControls');
      const samples = await page.locator('#gridCount').innerText();
      assert.match(samples, /^[1-9]/);
      await page.evaluate(() => $('gridDots').click());
      assert.equal(await page.locator('#gridMarks canvas').evaluate(el=>+el.dataset.diameter),mobile ? 5 : 8);
      assert.equal(await page.locator('.sample-label').first().evaluate(el=>el.offsetWidth),mobile ? 7 : 10);
      await page.evaluate(() => $('gridDots').click());
      for (const button of ['button:first-child', '.add-layer']) {
        await radar.locator(button).click();
        assert.match(await page.locator('#legendName').innerText(), /Europe radar · dBZ/);
        assert(await detail.isVisible());
        assert.match(await page.locator('#modelGrid').innerText(), /Wind · m\/s/);
        assert.equal(await page.locator('#gridCount').innerText(), samples);
        assert.equal(await page.locator('#gridMax b').innerText(), '7');
        await radar.locator('.add-layer').click();
        assert.equal(await page.locator('#liveTab').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#legendName').innerText(), 'Wind · m/s');
        assert(await page.locator('#opacity').isVisible());
        assert(await detail.isVisible());
        assert.equal(await page.locator('#gridCount').innerText(), samples);
      }
      await page.click('[data-local="stations"]');
      assert.equal(await page.locator('#localPanel').evaluate(el => getComputedStyle(el).overflowY), 'visible');
    }
  }
  assert.equal(await page.locator('#terrainTab').innerText(), 'Terrain');
  assert(await skiControls.isVisible());
  assert.equal(await skiControls.locator('.layer-row:visible').count(), 4);
  const rows = await page.locator('#layerRows').boundingBox();
  assert((await skiControls.boundingBox()).y >= rows.y + rows.height);
  for (const id of ['skiLifts', 'skiRuns', 'skiFreeride', 'skiTouring']) {
    const control = page.locator('#' + id);
    const row = skiControls.locator('.layer-row').filter({has: control});
    const toggle = row.locator('.add-layer');
    const wasOn = ['skiLifts', 'skiRuns'].includes(id);
    assert.equal(await control.getAttribute('aria-pressed'), String(wasOn));
    assert.equal(await toggle.getAttribute('aria-pressed'), String(wasOn));
    await (wasOn ? control : toggle).click();
    assert.equal(await control.getAttribute('aria-pressed'), String(!wasOn));
    assert.equal(await toggle.getAttribute('aria-pressed'), String(!wasOn));
  }
  await skiControls.getByRole('button', {name:'About Ski touring'}).click();
  assert.match(await page.locator('#mapHelp').innerText(), /ascents only/);
  await page.waitForSelector('#skiCredit');
  await page.click('#skiKey');
  assert.match(await page.locator('#skiGuide').innerText(), /ascents only/);
  await page.click('#closeSki');
  await page.click('[data-group="sky"]');
  assert(await skiControls.isHidden());
  assert(await page.locator('#skiCredit').isVisible());
  await page.click('[data-group="terrain"]');
  assert.equal(await page.locator('#skiTouring').getAttribute('aria-pressed'), 'true');
  await page.click('[data-group="sky"]');
  if (mobile) await page.click('#hideLayers');

  // Select a mapped point on the Rhodos touring route in the local Valloire extract.
  const target = await page.evaluate(() => {
    const latlng = [45.15612, 6.42997];
    map.setView(latlng, 15, {animate: false});
    const box = map.getContainer().getBoundingClientRect();
    const point = map.latLngToContainerPoint(latlng);
    return [box.left + point.x, box.top + point.y];
  });
  await page.waitForSelector('#skiCredit');
  const previous = await page.evaluate(() => place);
  const reliefTile = await terrainFixture(page);
  await page.route(terrainPattern, r => r.fulfill(reliefTile));
  await click(...target);
  await page.waitForSelector('#profileDetails');
  assert.match(await page.locator('#profileTitle').innerText(), /Rhodos/);
  assert.match(await page.locator('#profileKind').innerText(), /Ski touring.*Mapped section/);
  assert.equal(await page.locator('#profileDetails').innerText(), 'Route description');
  await page.waitForFunction(() => $('profileHigh').textContent === '1,972 m' &&
    $('profileMax').textContent === '0°' && $('profileSun').textContent !== '—');
  assert.deepEqual(await page.evaluate(() => place), previous);
  await page.click('#profileDetails');
  await page.waitForSelector('#routeDialog[open]');
  assert.match(await page.locator('#routeDescription').innerText(), /Valloire/);
  assert.match(await page.locator('#routeRange').innerText(), / m$/);
  assert.match(await page.locator('#routeLength').innerText(), / km$/);
  assert.equal(await page.locator('#routeLinks a').first().getAttribute('rel'), 'noopener noreferrer');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#routeDialog', {state:'hidden'});
  assert(await page.locator('#profileDetails').isVisible());
  assert.equal(await page.locator('#profileDistance').innerText(), await page.locator('#routeLength').textContent());
  await page.click('#profilePoint');
  await page.waitForSelector('#readClose');
  assert(await page.locator('#routeProfile').isHidden());
  await page.click('#readClose');
  await page.unroute(terrainPattern);
}

async function checkLiveCache(page) {
  const levi='https://tiles.mapterhorn.com/14/9323/3947.webp';
  // Lossless 512 px WebP with solid RGB quadrants #800000 to #830000.
  const webp='UklGRkYAAABXRUJQVlA4TDoAAAAv/8F/AB8QH/yP+Q8rGGQb6SVf8iUfYACN6P8EfP7y/Md//Md//Md//Mdwm588//Ef//Ef//Ef/zEc';
  let regional=0;
  await page.route(levi,route=>{
    regional++;
    return route.fulfill({contentType:'image/webp',headers:{'Access-Control-Allow-Origin':'*'},body:Buffer.from(webp,'base64')});
  });
  const heights=()=>page.evaluate(async()=>{
    const reads=[0,1,2,3].map(async i=>{
      const tile=await terrainData.get({z:15,x:9323*2+i%2,y:3947*2+Math.floor(i/2)});
      return tile.heights[0];
    });
    const point=terrainData.point(L.latLng(67.7837,24.8594));
    const sample=point.sample(await point.load(new AbortController().signal));
    return [sample.source, ...await Promise.all(reads)];
  });
  assert.deepEqual(await heights(),['Mapterhorn',0,256,512,768]);
  assert.equal(regional,1);
  const street = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/17/48224/116748';
  const streetTile = await terrainFixture(page);
  let streets = 0;
  await page.route(street, route => {
    streets++;
    return route.fulfill({...streetTile,headers:{...streetTile.headers,'Cache-Control':'max-age=86400'}});
  });
  const streetMap = () => page.evaluate(async () => {
    const ctx = document.createElement('canvas').getContext('2d');
    await photoTiles.tile('mono',{z:17,x:116748,y:48224},ctx);
    return Array.from(ctx.getImageData(0,0,1,1).data);
  });
  assert.deepEqual(await streetMap(),[135,180,0,255]);
  assert.equal(streets,1);
  const gsi = 'https://cyberjapandata.gsi.go.jp/xyz/dem1a_png/17/116748/48224.png';
  const tile = await terrainFixture(page, 'rgb(1,253,211)');
  let downloads = 0;
  await page.route(gsi, route => {
    downloads++;
    // Signed 24-bit GSI centimetres, 1,305.15 m.
    return route.fulfill(tile);
  });
  const elevation = () => page.evaluate(async () => {
    const sample = terrainData.point(L.latLng(42.875, 140.659));
    const reading = sample.sample(await sample.load(new AbortController().signal));
    return [reading.source, Math.round(reading.elevation * 100)];
  });
  assert.deepEqual(await elevation(), ['GSI DEM1A', 130515]);
  assert.equal(downloads, 1);
  let calls = 0;
  await page.route('https://fixture.invalid/**', route => {
    calls++;
    return route.fulfill({
      status: route.request().url().endsWith('bad') ? 429 : 200,
      headers: {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=300'},
      json: {wind: 0},
    });
  });
  const read = () => page.evaluate(() => localNet.get('https://fixture.invalid/station', 'FMI', 300));
  assert.deepEqual(await read(), {wind: 0});
  assert.deepEqual(await read(), {wind: 0});
  // Both the Blob and the redacted request record must survive this reload.
  await page.waitForFunction(async () => {
    const stats = await liveCache.usage();
    const rows = await weatherCache.requests();
    return stats?.count >= 2 && rows?.some(row => row.provider === 'FMI' && row.outcome === 'OK');
  });
  assert.equal((await page.reload()).status(), 200);
  assert.deepEqual(await heights(),['Mapterhorn',0,256,512,768]);
  assert.equal(regional,1);
  await page.unroute(levi);
  assert.deepEqual(await streetMap(),[135,180,0,255]);
  assert.equal(streets,1);
  await page.unroute(street);
  assert.deepEqual(await elevation(), ['GSI DEM1A', 130515]);
  assert.equal(downloads, 1);
  await page.unroute(gsi);
  assert.deepEqual(await read(), {wind: 0});
  assert.equal(calls, 1);
  await page.evaluate(async () => {
    for (let i=0; i<2; i++) await localNet.get('https://fixture.invalid/bad', 'FMI', 300).catch(() => {});
  });
  assert.equal(calls, 2);
  await page.click('#apiToggle');
  await page.waitForSelector('#apiProvider option[value="FMI"]', {state:'attached'});
  await page.selectOption('#apiProvider', 'FMI');
  await page.click('#apiFilter');
  await page.waitForSelector('#apiRows li .bad');
  assert.equal(await page.locator('#apiRows li').count(), 1);
  assert.match(await page.locator('#apiRows').innerText(), /HTTP 429/);
  assert.match(await page.locator('#apiState').innerText(), /FMI paused/);
  assert.equal(await page.locator('#apiCount').innerText(), '2');
  await page.click('[aria-controls="apiCache"]');
  assert.match(await page.locator('#liveHits').innerText(), /1 device/);
  await page.waitForFunction(() => $('terrainStorage').textContent.includes('tile'));
  assert.equal(await page.locator('#apiCache select').count(),0);
  assert.match(await page.locator('#deviceUsage').innerText(),/KiB|MiB|GiB/);
  assert.match(await page.locator('#sharedStorage').innerText(),/[\d.,]+ [KMG]iB \/ [\d.,]+ [KMG]iB/);
  assert(await page.locator('#apiPanel').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.click('[aria-controls="apiPerformance"]');
  await page.waitForFunction(()=>!document.getElementById('sunMode').disabled,null,{timeout:21000});
  const scores=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('luode-sun-speed-v1')).results);
  assert(Number.isFinite(scores.js.ms) && Number.isFinite(scores.wasm.ms));
  assert.equal(await page.evaluate(()=>deviceSpeed.engines()[0]),Object.keys(scores)
    .filter(k=>Number.isFinite(scores[k].ms)).sort((a,b)=>scores[a].ms-scores[b].ms)[0]);
  await page.selectOption('#sunMode','js');
  assert.equal(await page.locator('#speedChoice').innerText(),'JavaScript');
  await page.selectOption('#sunMode','auto');
  assert(await page.locator('#apiPanel').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.click('#apiClose');
}

async function checkPlayback(page, origin) {
  const end = Math.floor(Date.now() / 600000) * 600;
  const past = ['first', 'second', 'last'].map((id, i) => ({
    path: '/v2/radar/' + id, time: end - (2 - i) * 600,
  }));
  const images = await page.evaluate(() => ['#ff0000', '#00ff00', '#0000ff', null].map(colour => {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 512;
    if (colour) {
      const ctx = tile.getContext('2d');
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 512, 512);
    }
    return tile.toDataURL().split(',')[1];
  }));
  const headers = {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=300'};
  const gate = Promise.withResolvers();
  const requests = [];
  await page.route('https://api.rainviewer.com/**', route =>
    route.fulfill({headers, json: {radar: {past}}}));
  await page.route('https://tilecache.rainviewer.com/**', async route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const i = past.findIndex(frame => path.startsWith(frame.path + '/'));
    if (i === 0) await gate.promise;
    return route.fulfill({headers, contentType: 'image/png', body: Buffer.from(images[i] ?? images[3], 'base64')});
  });
  const warming = page.waitForRequest('**/v2/radar/first/**');
  await page.goto(origin + '/?live=radar&area=finland');
  await page.waitForSelector('#jmaCanvas:visible');
  if (await page.locator('#jmaPlay').isHidden()) await page.click('[aria-controls="jmaRail"]');
  const state = () => page.evaluate(() => {
    const canvas = document.getElementById('jmaCanvas');
    return {
      hidden: canvas.hidden, stamp: document.getElementById('jmaStamp').textContent,
      pixel: [...canvas.getContext('2d').getImageData(10, 10, 1, 1).data],
    };
  });
  const latest = await state();
  assert.deepEqual(latest.pixel, [0, 0, 255, 255]);
  try {
    // The nearest frame was fetched before Play. Take over the pending
    // oldest frame and keep the latest image visible until it arrives.
    await warming;
    assert.ok(requests.some(path => path.startsWith('/v2/radar/second/')));
    await page.click('#jmaPlay');
    assert.deepEqual(await state(), latest);
  } finally {
    gate.resolve();
  }
  await page.waitForFunction(() => document.getElementById('jmaScrub').value === '0');
  const first = await state();
  assert.deepEqual(first.pixel, [255, 0, 0, 255]);
  assert.notEqual(first.stamp, latest.stamp);
  await page.click('#jmaPlay');
  const count = requests.length;
  await page.locator('#jmaScrub').press('ArrowRight');
  await page.waitForFunction(stamp => document.getElementById('jmaStamp').textContent !== stamp, first.stamp);
  assert.deepEqual((await state()).pixel, [0, 255, 0, 255]);
  assert.equal(requests.length, count);
  assert.equal(new Set(requests).size, count);
  await page.evaluate(() => browseOffline.remember());
  await page.context().setOffline(true);
  await page.goto(origin + '/');
  await page.waitForSelector('#jmaCanvas:visible');
  assert.deepEqual((await state()).pixel,latest.pixel);
  assert.equal(await page.locator('#jmaScrub').getAttribute('max'),'2');
  assert.equal(requests.length,count);
  await page.waitForFunction(() => regionalBulletins.country([68.056,24.039]) === 'FI');
  await page.context().setOffline(false);
}

async function checkLongTimeline(page, origin) {
  // Both past scans and forecasts, crossing the old frame and tile limits.
  const end = Math.floor(Date.now() / 300000) * 300000;
  const codes = Array.from({length: 24}, (_, i) =>
    new Date(end + (i - 17) * 300000).toISOString().replace(/\D/g, '').slice(0, 14));
  const catalog = codes.map((validtime, i) => ({
    basetime: codes[Math.min(17, i)], validtime, member: 'none', elements: ['hrpns'],
  }));
  const tiles = await page.evaluate(() => ['red', 'green', 'blue'].map(colour => {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 256;
    const ctx = tile.getContext('2d');
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, 256, 256);
    return tile.toDataURL().split(',')[1];
  }));
  const headers = {'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=300'};
  const requests = [];
  await page.route('https://www.jma.go.jp/bosai/jmatile/data/nowc/**', route => {
    const url = route.request().url();
    if (url.includes('targetTimes')) return route.fulfill({headers, json: catalog});
    requests.push(url);
    const i = url.includes('/' + codes[0] + '/surf/') ? 0 : url.includes('/' + codes.at(-1) + '/surf/') ? 2 : 1;
    return route.fulfill({headers, contentType: 'image/png', body: Buffer.from(tiles[i], 'base64')});
  });
  await page.goto(origin + '/?jma=radar');
  await page.waitForSelector('#jmaCanvas:visible');
  const current = requests.filter(url => url.includes('/' + codes[17] + '/surf/'));
  assert.ok(current.length);
  const expected = catalog.flatMap(({basetime, validtime}) => current.map(url =>
    url.replace(codes[17] + '/none/' + codes[17], basetime + '/none/' + validtime)));
  await page.waitForFunction(urls => urls.every(url => liveCache.recentSize('tile', 'JMA', url)), expected);
  assert.equal(await page.locator('#jmaScrub').inputValue(), '17');
  if (await page.locator('#jmaPlay').isHidden()) await page.click('[aria-controls="jmaRail"]');
  for (const [key, channel] of [['Home', 0], ['End', 2]]) {
    await page.locator('#jmaScrub').press(key);
    await page.waitForFunction(channel => document.getElementById('jmaCanvas')
      .getContext('2d').getImageData(10, 10, 1, 1).data[channel] === 255, channel);
  }
  assert.deepEqual(requests.sort(), expected.sort());
}

async function checkAnalysis(page) {
  // The preceding radar test saves a view in Japan. Restore the Alpine
  // default before using a European time zone and testing UTC noon/night.
  await page.evaluate(() => sessionStorage.removeItem('luode-view-v1'));
  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('pointAnalysis')?.onclick);
  await page.waitForFunction(()=>document.getElementById('speedStatus').textContent.includes('this tab'));
  const fixture = await terrainFixture(page);
  const headers = {'Access-Control-Allow-Origin':'*'};
  let requests = 0, tiles = 0;
  const forecast = 'https://api.open-meteo.com/v1/forecast?**';
  await page.route(terrainPattern, route => {
    tiles++;
    return route.fulfill(fixture);
  });
  await page.route(forecast, route => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.has('start_hour')) return route.fallback();
    requests++;
    assert.equal(query.get('hourly'),'snowfall');
    const start = Date.parse(query.get('start_hour')+'Z')/1000;
    const time = Array.from({length:48},(_,i)=>start+i*3600);
    assert.equal(time.at(-1),Date.parse(query.get('end_hour')+'Z')/1000);
    const hourly = {time};
    query.get('models').split(',').forEach((id,i)=>{
      hourly['snowfall_'+id] = time.map(()=>i===2 ? null : i===1 ? 1 : 0);
    });
    return route.fulfill({headers,json:{hourly}});
  });
  await page.evaluate(() => {
    cancelGrid();
    pointSeq++;
    pointRequest?.abort();
    hour = Date.UTC(2026,2,20,12)/1000;
    offset = 0;
    const time = Array.from({length:120},(_,i)=>stampTime()+(i-72)*3600);
    const hourly = {time};
    for (const [field,value] of Object.entries({temperature_2m:-5,wind_speed_10m:14,snowfall:0.5,
      cloud_cover:25,sunshine_duration:600,rain:0,showers:0})) hourly[field] = time.map(()=>value);
    point = {hourly,timezone:'Europe/Paris'};
    setPane('point',true);
  });
  await page.click('#pointAnalysis');
  const summary = page.locator('#analysisBody .analysis-summary strong');
  assert.equal(await summary.innerText(),'36 cm');
  assert.equal(requests,0);
  for (let i=0; i<2; i++) {
    await page.click('[data-analysis=models]');
    await page.waitForSelector('.model-snow');
    assert.equal(await summary.innerText(),'0–48 cm');
    assert.equal(await page.locator('.model-snow tbody tr:last-child td:last-child').innerText(),'—');
    await page.click('[data-analysis=snow]');
  }
  assert.equal(requests,1);
  await page.click('[data-analysis=day]');
  await page.waitForSelector('.day-track span');
  await page.click('#analysisBody button');
  await page.waitForSelector('#sunCanvas:visible');
  // A draw keeps the last image visible until the next worker reply.
  // Verify daylight before waiting for a different frame at midnight.
  const waitForLight = alpha => page.waitForFunction(expected => document.getElementById('sunCanvas')
    .getContext('2d').getImageData(1,1,1,1).data[3]===expected, alpha);
  await waitForLight(0);
  assert.equal(await page.locator('#sunCanvas').evaluate(c=>c.style.opacity),'0.4');
  const before = tiles;
  await page.evaluate(() => enableLayer('exposure'));
  await page.waitForSelector('#exposureCanvas:visible');
  const exposurePixel = () => page.evaluate(() => Array.from($('exposureCanvas')
    .getContext('2d').getImageData(1,1,1,1).data));
  const noon = await exposurePixel();
  assert.equal(noon[3],255);
  const hours = () => page.evaluate(() => sunOverlay.reading(map.getCenter(),stampTime()).hours);
  const morning = await hours();
  assert(morning>5 && morning<8);
  await page.evaluate(() => {
    offset -= 12;
    drawField();
  });
  await waitForLight(96);
  assert.match(await page.locator('#activity').textContent(),/Night/);
  assert.equal(await hours(),0);
  const midnight = await exposurePixel();
  assert.notDeepEqual(midnight,noon);
  assert.equal(midnight[3],255);
  await page.evaluate(() => $('periods').lastElementChild.click());
  await page.waitForFunction(rgb => $('exposureCanvas').getContext('2d')
    .getImageData(1,1,1,1).data.some((v,i)=>v!==rgb[i]),midnight);
  assert.equal(await page.locator('#periods [aria-pressed=true]').innerText(),'Full day');
  assert((await hours())>11);
  assert.notDeepEqual(await exposurePixel(),noon);
  await page.evaluate(() => {
    offset += 12;
    drawField();
  });
  await waitForLight(0);
  assert.doesNotMatch(await page.locator('#activity').textContent(),/Night/);
  assert(before>0);
  assert.equal(tiles,before);
  assert.equal(requests,1);
  const workers = page.workers().filter(w => /\/analysis-worker\.[a-f0-9]{20}\.js$/.test(new URL(w.url()).pathname));
  assert(workers.length>=2);
  for (const worker of workers) assert.equal(await worker.evaluate('typeof rasterField'),'function');
  await page.evaluate(() => {
    active.delete('sunlight');
    drawField();
  });
  assert(await page.locator('#sunCanvas').isHidden());
  assert(await page.locator('#exposureCanvas').isVisible());
  await page.evaluate(() => {
    active.delete('exposure');
    drawField();
  });
  assert(await page.locator('#exposureCanvas').isHidden());
  await page.unroute(terrainPattern);
  await page.unroute(forecast);
}

async function seedOldStorage(page) {
  await page.evaluate(async () => {
    function seed(name, populate) {
      return new Promise((ok,fail) => {
        const request = indexedDB.open(name,1);
        request.onupgradeneeded = () => populate(request.result);
        request.onerror = () => fail(request.error);
        request.onsuccess = () => { request.result.close(); ok(); };
      });
    }
    await seed('luode-gpx',db => db.createObjectStore('routes',{keyPath:'id'}));
    await seed('luode-offline',db => {
      db.createObjectStore('areas',{keyPath:'id'}).put({id:'old',at:10,bytes:5,size:'20 × 20 km'});
      db.createObjectStore('data',{keyPath:'id'}).put({id:'old',at:10,model:'best_match',
        area:{bounds:[0.5,0.3,0.51,0.31]}});
    });
    await seed('luode-terrain',db => {
      const meta = db.createObjectStore('meta',{keyPath:'key'});
      const key = 'global/14/101/201', blob = new Blob(['legacy']);
      meta.createIndex('used','used');
      meta.put({key,used:Date.now(),size:blob.size,expires:Date.now()+3600000});
      db.createObjectStore('png').put(blob,key);
      db.createObjectStore('state').put({files:1,count:1,bytes:blob.size},'total');
    });
  });
}

async function checkOfflineStorage(page) {
  await page.waitForFunction(async () => (await deviceStore.keys()).includes('global/14/101/201'));
  const result = await page.evaluate(async () => {
    const key = 'global/14/101/201';
    const blob = (await deviceStore.find(key)).blob;
    const old = await deviceStore.load('old');
    const oldBytes = await deviceStore.savedBytes();
    await deviceStore.remove('old');
    // The compressed browsing file and both saved areas share one file.
    // The map stays readable even after all browsing entries are evicted.
    const skiKey='ski/test.json', at=Date.now()-179*86400000;
    const lines=JSON.stringify(Array.from({length:80},(_,i)=>
      [0,'freeride',0,'Ylläs '+i,'','??AA',['freeride']]));
    const source=new Blob([lines],{type:'application/json'});
    await deviceStore.put('ski',{key:skiKey,blob:source,at});
    const ski=await deviceStore.find(skiKey);
    if (ski.size>=source.size || ski.keepUntil!==at+deviceStore.retention || await ski.blob.text()!==lines)
      throw Error('Ski file compression changed content or expiry');
    const row = {snowfall:0};
    const pack = {
      at:100, row, grid:{nodes:[row]}, tiles:{'101/201':blob}, skiFiles:[ski.blob],
      area:{z:14,bounds:[0,0,1,1],tiles:[key],points:[[0,0]]},
    };
    const save = (id,data=pack) => deviceStore.save({id,at:data.at},{...data,id});
    await save('a');
    const bytes = await deviceStore.savedBytes();
    await save('b');
    const shared = await deviceStore.savedBytes();
    await deviceStore.remove('a');
    let failed = false;
    try { await save('b',{...pack,at:200,grid:{nodes:[]}}); }
    catch { failed = true; }
    // Simulate storage pressure. A failed refresh and an evicted browsing
    // entry must both leave the other area's original snapshot usable.
    navigator.storage.estimate = async () => ({quota:100,usage:99});
    await diskSpace.check(true);
    await Promise.all([liveCache.trim(),weatherCache.prune()]);
    await deviceStore.trim();
    const evicted = !await deviceStore.find(key) && !await deviceStore.find(skiKey);
    // Fill a small, otherwise empty map pool across categories. Reading
    // the older ski tile protects it when the terrain tile needs space.
    navigator.storage.estimate = async () => ({quota:90000,usage:0});
    await diskSpace.check(true);
    const size = Math.floor(diskSpace.limit('maps') * 0.4);
    // Keep the intended eviction pressure after lossless compression.
    const file = tag => new Blob([tag,crypto.getRandomValues(new Uint8Array(size-1))]);
    await deviceStore.put('ski',{key:'test-ski',blob:file('s')});
    await deviceStore.put('satellite',{key:'test-scene',blob:file('i')});
    await new Promise(resolve => setTimeout(resolve,10));
    await deviceStore.find('test-ski',true);
    await deviceStore.put('terrain',{key:'test-dem',blob:file('d'),expires:Date.now()+60000});
    const mixed = Boolean(await deviceStore.find('test-ski') && !await deviceStore.find('test-scene') &&
      await deviceStore.find('test-dem') && (await deviceStore.usage('satellite')).bytes === 0);
    navigator.storage.estimate = async () => ({quota:100,usage:99});
    await diskSpace.check(true);
    await deviceStore.trim();
    delete navigator.storage.estimate;
    await diskSpace.check(true);
    const saved = await deviceStore.load('b');
    if (!saved.refs.includes(ski.id) || JSON.stringify(saved.ski)!==lines ||
        await saved.skiFiles[0].text()!==lines) throw Error('Saved ski map lost its shared file');
    await deviceStore.remove('b');
    return [old.model,oldBytes,bytes>0,bytes===shared,failed,evicted,mixed,saved.at,saved.grid.nodes[0].snowfall,
      await saved.tiles['101/201'].text(),await deviceStore.savedBytes()];
  });
  assert.deepEqual(result,['best_match',5,true,true,true,true,true,100,0,'legacy',0]);
}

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
  await seedOldStorage(page);
  for (const path of ['/app.js', '/ski/index.json', '/sw.js', '/build.json', '/?offline=latest'])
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
  const script = await page.locator('script[src^="app."]').getAttribute('src');
  assert.match(script, /^app\.[a-f0-9]{20}\.js$/);
  const app = await context.request.get(origin + '/' + script);
  assert.equal(app.status(), 200);
  assert.match(app.headers()['cache-control'], /private.*immutable/);
  const regions = await context.request.get(origin + '/regions.json');
  assert.equal(regions.status(), 200);
  assert(regions.headers().etag);
  const check = await context.request.get(origin + '/regions.json', {
    headers: {'If-None-Match': regions.headers().etag},
  });
  assert.equal(check.status(), 304);
  assert.match(check.headers()['cache-control'], /private.*no-cache/);
  for (const path of ['/ski/index.json', '/LICENSE.txt', '/DATA_SOURCES.txt'])
    assert.equal(await page.evaluate(async p => (await fetch(p)).status, path), 200);
  console.log(width + 'px · Protected assets passed. Checking map controls.');
  await checkMap(page, context, width);
  await checkImageryCache(page, await terrainFixture(page));
  await checkTopoMaps(page, await terrainFixture(page),terrainPattern);
  await checkSatellitePicker(page, width);
  await checkOutdoor(page);
  await checkGpx(page);
  await checkBuild(page);
  await checkGpxReload(page);
  console.log(width + 'px · Map controls and build checks passed. Checking persistent storage and provider filters.');
  await checkLiveCache(page);
  await checkPlayback(page, origin);
  await checkLongTimeline(page, origin);
  await checkJapanLive(page);
  await checkAnalysis(page);
  await checkWeek(page);
  console.log(width + 'px · Cache, diagnostics, playback and mountain analysis passed. Checking offline startup.');
  await page.evaluate(async () => {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(Error('Offline install failed')), 20000)),
    ]);
  });
  await page.reload();
  assert(await page.evaluate(() => !!navigator.serviceWorker.controller));
  await checkAreas(page,origin);
  await checkLocalMapOffline(page,origin);
  const topo=await terrainFixture(page,'rgb(24,62,81)');
  const route='https://server.arcgisonline.com/**/World_Topo_Map/**';
  let requested=0;
  await page.route(route,r=>{
    requested++;
    return r.fulfill({...topo,headers:{...topo.headers,'Cache-Control':'public, max-age=86400'}});
  });
  await page.selectOption('#basemap','topo',{force:true});
  const hasTopo=()=>page.waitForFunction(()=>displayedBase()==='topo' && !base.isLoading() &&
    base.canvases().some(el=>el.painted && !el.coarse));
  await hasTopo();
  const onlineCount=requested;
  assert(onlineCount>0);
  await page.evaluate(() => browseOffline.remember());
  await context.setOffline(true);
  await page.goto(origin + '/');
  await page.waitForFunction(() => !navigator.onLine && !!document.getElementById('coverageToggle')?.onclick);
  assert.equal(page.url(),origin+'/?offline=browse');
  assert.equal(await page.locator('#basemap').inputValue(),'topo');
  await hasTopo();
  assert.equal(requested,onlineCount);
  assert.deepEqual(await page.evaluate(()=>{
    const el=base.canvases().find(el=>el.painted && !el.coarse);
    return Array.from(el.getContext('2d').getImageData(0,0,1,1).data);
  }),[24,62,81,255]);
  assert.equal(await page.evaluate(async () => {
    const sample = terrainData.point(L.latLng(42.875,140.659));
    return Math.round(sample.sample(await sample.load(new AbortController().signal)).elevation*100);
  }),130515);
  await page.click('#offlineButton');
  await page.click('#coverageToggle');
  await page.waitForFunction(() => $('coverageStatus').innerText.includes('Zoom'));
  await page.click('#coverageClose');
  await checkOfflineStorage(page);
  await checkGpxOffline(page);
  await context.setOffline(false);
  await page.waitForFunction(() => !location.search && $('basemap').value === 'topo' && !$('basemap').disabled);
  await context.setOffline(true);
  await page.goto(origin + '/?offline=latest');
  await page.waitForSelector('#offlineButton', {state:'attached'});
  assert.equal(await page.title(), 'OpenSkiWeather · Mountain weather for freeriders');
  // This fresh profile has no saved areas. Wait for the asynchronous lookup.
  await page.click('#closeAreas');
  await page.click('#apiToggle');
  await page.click('#apiVersion');
  assert.equal(await page.locator('#buildTime').getAttribute('datetime'), buildInfo.builtAt);
  assert.equal(await page.locator('#buildStatus').innerText(), 'Offline · Showing saved version');
  assert(await page.locator('#checkBuild').isHidden());
  await context.setOffline(false);
  await context.clearCookies();
  const denied = await context.request.get(origin + '/' + script, {
    headers: {'If-None-Match': app.headers().etag},
  });
  assert.equal(denied.status(), 401);
  assert.match(denied.headers()['cache-control'], /no-store/);
  assert.equal((await page.goto(origin + '/')).status(), 401);
  assert.equal((await page.goto(origin + '/?offline=browse')).status(), 401);
  assert.equal(await page.locator('#title').innerText(), 'Invitation required');
  assert.deepEqual(errors, []);
  await context.close();
  console.log(width + 'px · Map tools, timeline, live cache, API diagnostics, invite, cookie, protected map assets, offline shell and access after clearing cookies passed.');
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
