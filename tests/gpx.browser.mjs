import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Synthetic points only. A gap between segments must add neither distance nor climb.
const sample = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1" creator="test">
  <metadata><name>Test &lt;b&gt;track&lt;/b&gt;</name></metadata>
  <wpt lat="47.01" lon="10.01"><name>Point</name></wpt>
  <trk><trkseg>
    <trkpt lat="47.00" lon="10.00"><ele>0</ele><time>2025-01-01T00:00:00Z</time></trkpt>
    <trkpt lat="47.01" lon="10.00"><ele>125</ele></trkpt>
  </trkseg><trkseg>
    <trkpt lat="47.02" lon="10.02"><ele>500</ele></trkpt>
    <trkpt lat="47.03" lon="10.02"><ele>470</ele></trkpt>
  </trkseg></trk>
  <extensions><wpt lat="0" lon="0"/></extensions>
</gpx>`);
const openTerrain = async page => {
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('#terrainTab');
};
async function importFile(page, buffer, status) {
  const chooser = page.waitForEvent('filechooser');
  await page.click('#importGpx');
  await (await chooser).setFiles({name: 'sample.gpx', mimeType: 'application/gpx+xml', buffer});
  await page.waitForFunction(text => !$('importGpx').disabled && $('gpxMessage').textContent.includes(text), status);
}

export async function checkGpx(page) {
  await openTerrain(page);
  assert(await page.locator('#gpxLayer').isHidden());
  await page.evaluate(() => {
    navigator.storage.persisted = async () => false;
    navigator.storage.persist = async () => { window.persistenceRequested = true; return false; };
  });
  const before = await page.evaluate(() => [map.getCenter(), map.getZoom(), place, mapLink.create()]);
  await importFile(page, sample, 'Saved in this browser');
  await page.waitForFunction(() => window.persistenceRequested);
  assert.match(await page.locator('#gpxStorage').innerText(), /backup/);
  const list = page.locator('#gpxList');
  assert.equal(await list.locator('h3').innerText(), 'Test <b>track</b>');
  assert.equal(await list.locator('b').count(), 0);
  assert.match(await list.innerText(), /2\.22 km · ↑ 125 m · ↓ 30 m · 1 point/);
  assert.deepEqual(await page.evaluate(() => [map.getCenter(), map.getZoom(), place, mapLink.create()]), before);
  await list.getByText('View').click();
  await page.waitForFunction(() => !$('gpxCanvas').hidden && map.getBounds().contains([[47,10],[47.03,10.02]]));
  assert.deepEqual(await page.evaluate(() => place), before[2]);
  assert(await page.evaluate(() => {
    const {x,y} = screenPoint(L.latLng(47.01,10.01)), c = $('gpxCanvas');
    return c.getContext('2d').getImageData(x*devicePixelRatio,y*devicePixelRatio,1,1).data[3] > 0;
  }));
  // Click a line, not the separate waypoint. The forecast pin stays put.
  const target = await page.evaluate(() => {
    const {x,y} = screenPoint(L.latLng(47.005,10)), r=$('map').getBoundingClientRect();
    return [x+r.left,y+r.top];
  });
  const mobile = page.viewportSize().width < 500;
  if (mobile) await page.touchscreen.tap(...target);
  else await page.mouse.click(...target);
  await page.waitForSelector('#routeProfile');
  assert.equal(await page.locator('#profileTitle').innerText(), 'Test <b>track</b>');
  assert.equal(await page.locator('#profileTitle b').count(),0);
  assert.equal(await page.locator('#profileDistance').innerText(), '2.22 km');
  assert.equal(await page.locator('#profileUp').innerText(), '125 m');
  assert.equal(await page.locator('#profileDown').innerText(), '30 m');
  assert.equal(await page.locator('#profileHigh').innerText(), '500 m');
  assert.equal(await page.locator('#profileClimb').innerText(), '0h 25m');
  assert.deepEqual(await page.evaluate(() => place),before[2]);
  const slider = page.locator('#profileScrub'), box = await slider.boundingBox();
  const marker = page.locator('#profileMarker'), start = await marker.boundingBox();
  if (mobile) await page.touchscreen.tap(box.x+box.width*.8, box.y+box.height/2);
  else await page.mouse.move(box.x+box.width*.8, box.y+box.height/2);
  await page.waitForFunction(() => +$('profileScrub').value>7000);
  assert.notDeepEqual(await marker.boundingBox(),start);
  await slider.press('Home');
  assert.match(await page.locator('#profileValue').textContent(),/^0 m · 0 m/);
  await page.selectOption('#profileMetric','temp');
  assert.match(await page.locator('#profileStatus').innerText(),/grid/i);
  await page.click('#profileFold');
  assert(await page.locator('#profileStats').isHidden());
  assert(await page.locator('#profileGraph').isVisible());
  await page.click('#profileClose');
  assert(await marker.isHidden());
  await page.evaluate(([center, zoom]) => { map.setView(center, zoom, {animate:false}); }, before);
  await openTerrain(page);
  await importFile(page, sample, 'Already saved');
  assert.equal(await list.locator('section').count(), 1);
  await page.click('#closeGpx');
  await importFile(page, Buffer.from('<gpx><wpt lat="" lon="0"/></gpx>'), 'missing coordinates');
  assert.equal(await list.locator('section').count(), 1);
  await page.click('#closeGpx');
  await importFile(page, Buffer.from('<gpx><wpt lat="0" lon="0"/>'), 'valid GPX');
  await page.click('#closeGpx');
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args) {
      if (this.name === 'luode-gpx' && args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = transaction;
        throw new DOMException('Full', 'QuotaExceededError');
      }
      return transaction.apply(this, args);
    };
  });
  await importFile(page, Buffer.from('<gpx><wpt lat="0" lon="0"/></gpx>'), 'Storage full');
  assert.equal(await page.evaluate(async () => (await gpxLibrary.list()).length), 1);
  await page.click('#closeGpx');
  const route = Buffer.from('<g:gpx xmlns:g="http://www.topografix.com/GPX/1/0"><g:rte>' +
    '<g:rtept lat="0" lon="179.99"/><g:rtept lat="0" lon="-179.99"/></g:rte></g:gpx>');
  await importFile(page, route, 'Saved in this browser');
  assert.equal(await list.locator('section').count(), 2);
  assert.equal(await list.locator('section').first().locator('div').first().innerText(), '2.22 km');
  assert(await page.evaluate(async () => {
    const [row] = await gpxLibrary.list();
    const [w,,e] = gpxLibrary.parse(await (await gpxLibrary.original(row)).text()).bounds;
    return e-w < 0.03;
  }));
  await page.click('#closeGpx');
  assert.equal(await page.locator('#gpxControls .add-layer').count(), 1);
  await page.click('#gpxSwitch');
  await page.waitForSelector('#gpxTracks[aria-pressed="false"]');
  assert(await page.locator('#gpxCanvas').isHidden());
  assert.equal(await page.evaluate(async () => (await gpxLibrary.list()).length), 2);
  // Leave two durable chunks with no final save. Reloading the page will
  // release its lock just as terminating the recording tab would.
  await page.evaluate(async()=>{
    const draft=gpxLibrary.beginDraft(), at=Date.UTC(2026,0,1);
    const points=[{at,lat:45,lng:7,height:0}];
    await draft.flush(points);
    points.push({at:at+2000,lat:45.001,lng:7,height:12});
    await draft.flush(points);
    if (draft.unavailable) throw Error('GPX draft unavailable');
  });
}
export async function checkGpxReload(page) {
  await page.waitForFunction(()=>$('manageGpx').textContent.includes('(3)'));
  assert.deepEqual(await page.evaluate(async()=>{
    const row=(await gpxLibrary.list()).find(item=>item.name.startsWith('GPS '));
    const shape=gpxLibrary.parse(await (await gpxLibrary.original(row)).text());
    await gpxLibrary.remove(row.id);
    return [shape.heights,$('locate').getAttribute('aria-pressed'),
      await gpxLibrary.recoverDrafts(()=>{throw Error('Duplicate recovery');})];
  }),[[[0,12]],'false',0]);
  await openTerrain(page);
  await page.waitForSelector('#gpxSwitch[aria-pressed="false"]');
  assert(await page.locator('#gpxCanvas').isHidden());
  await page.click('#gpxTracks');
  await page.waitForSelector('#gpxSwitch[aria-pressed="true"]');
  const before = await page.evaluate(() => [map.getCenter(), map.getZoom()]);
  await page.click('#manageGpx');
  await page.locator('#gpxList section').filter({hasText:'Test <b>track</b>'}).getByText('View').click();
  await page.waitForSelector('#gpxCanvas');
  await page.evaluate(([center, zoom]) => { map.setView(center, zoom, {animate:false}); }, before);
  if (await page.locator('#hideLayers').isVisible()) await page.click('#hideLayers');
}
export async function checkGpxOffline(page) {
  await openTerrain(page);
  await page.waitForSelector('#gpxTracks[aria-pressed="true"]');
  await page.click('#manageGpx');
  await page.waitForFunction(() => !$('gpxList').inert);
  const tracks = page.locator('#gpxList section');
  assert.equal(await tracks.count(), 2);
  const track = tracks.filter({hasText:'Test <b>track</b>'});
  await track.getByText('Profile',{exact:true}).click();
  await page.waitForSelector('#routeProfile');
  assert.equal(await page.locator('#profileUp').innerText(), '125 m');
  assert.equal(await page.locator('#profileDown').innerText(), '30 m');
  await page.click('#profileClose');
  await openTerrain(page);
  await page.click('#manageGpx');
  const downloaded = page.waitForEvent('download');
  await track.getByText('Download').click();
  const file = await downloaded;
  assert.equal(file.suggestedFilename(), 'sample.gpx');
  assert.deepEqual(await readFile(await file.path()), sample);
  const remove = async accept => {
    page.once('dialog', d => accept ? d.accept() : d.dismiss());
    await track.getByText('Delete').click();
  };
  await remove(false);
  assert.equal(await tracks.count(), 2);
  await remove(true);
  await track.waitFor({state:'detached'});
  assert.equal(await tracks.count(), 1);
  assert.equal(await page.evaluate(async () => (await gpxLibrary.list()).length), 1);
  await page.click('#closeGpx');
  await page.click('#hideLayers');
}
