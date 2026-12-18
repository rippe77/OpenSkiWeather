import assert from 'node:assert/strict';

// Three dates, one shared pass. Stub only the provider and TIFF decoder so the
// actual controls, shared links, scene selection and weather clock run together.
export async function checkSatellitePicker(page, width) {
  const mobile = width < 500;
  const route = 'https://earth-search.aws.element84.com/**';
  const feature = day => {
    const id = 'S2A_32TLR_202503' + day + '_0_L2A';
    return {id, collection:'sentinel-2-l2a', bbox:[6,45,7,47],
      geometry:{type:'Polygon',coordinates:[[[6,45],[7,45],[7,47],[6,47],[6,45]]]},
      properties:{datetime:'2025-03-' + day + 'T10:38:00Z', 'eo:cloud_cover':5,
        's2:snow_ice_percentage':75, 'view:sun_elevation':27, 'proj:epsg':32632,
        's2:datatake_id':'GS2A_202503' + day + 'T103341_059908_N05.00',
        'earthsearch:s3_path':'s3://sentinel-cogs/sentinel-s2-l2a-cogs/32/T/LR/2025/3/' + id}};
  };
  await page.route(route, r => {
    const params = new URL(r.request().url()).searchParams;
    const winter = params.get('sortby').includes('cloud_cover');
    const earlier = params.get('datetime')?.startsWith('../');
    return r.fulfill({headers:{'Access-Control-Allow-Origin':'*'},
      json:{features:winter ? [feature('03'),feature('11')] : [feature(earlier?'01':'11')]}});
  });
  const hour = await page.evaluate(() => {
    const RealWorker = window.Worker;
    window.Worker = class extends RealWorker {
      constructor(url,...options) {
        if (!String(url).includes('satellite-worker')) return new RealWorker(url,...options);
        return {
          terminate() {},
          postMessage({ticket,part}) {
            if (!ticket) return;
            const value=part ? {snow:part.id.includes('20250303') ? 97 : 20, cloud:0} :
              {pixels:new Uint8ClampedArray(256*256*4),count:65536};
            queueMicrotask(()=>this.onmessage({data:{ticket,value}}));
          },
        };
      }
    };
    return stampTime();
  });
  const button = page.locator('#sceneExpand');
  const body = page.locator('#sceneBody');
  const waitForPass = date => page.waitForFunction(date=>scenes.pass()?.includes(date),date);
  const openWinter = async () => {
    await page.selectOption('#basemap',{label:'Winter map'},{force:true});
    await waitForPass('20250303');
    assert(await page.evaluate(()=>scenes.winter()));
  };
  await openWinter();
  if (mobile) {
    assert(await body.isHidden());
    const time = await page.locator('[aria-controls="hourPicker"]').boundingBox();
    const chip = await button.boundingBox();
    const key = await page.locator('#smallLegend').boundingBox();
    assert(time.x + time.width < chip.x && chip.x + chip.width < key.x);
    assert.equal(chip.y + chip.height, time.y + time.height);
    assert.equal(chip.y + chip.height, key.y + key.height);
    await button.tap();
    const panel = await body.boundingBox();
    assert(panel.y + panel.height < chip.y && panel.height < 120);
    assert(panel.x >= 0 && panel.x + panel.width <= width);
  }
  const before = await page.evaluate(() => [layer,...active]);
  await page.click('#sceneContours');
  assert.equal(await page.getAttribute('#sceneContours','aria-pressed'),'true');
  assert.deepEqual(await page.evaluate(() => [layer,...active]), [...before,'contours']);
  assert(await page.evaluate(() => terrains.has('contours') && !inspectionMetrics().includes('contours')));
  assert.match(await page.evaluate(() => mapLink.create()),/contours\.70/);
  await page.locator('#sceneActions').evaluate(el => {
    for (const font of ['', 'DejaVu Sans, monospace', 'monospace']) {
      el.style.fontFamily = font;
      if (el.scrollWidth > el.clientWidth || [...el.children].some(b => b.scrollWidth > b.clientWidth))
        throw Error('Satellite controls overflow in ' + getComputedStyle(el).fontFamily);
    }
    el.style.removeProperty('font-family');
  });
  await page.click('#sceneLatest');
  await waitForPass('20250311');
  assert.equal(await page.getAttribute('#sceneContours','aria-pressed'),'true');
  await page.click('#sceneContours');
  assert.deepEqual(await page.evaluate(() => [layer,...active]), before);
  assert(await page.evaluate(() => !terrains.has('contours')));
  await page.click('#sceneWinter');
  await waitForPass('20250303');
  assert.match(await page.evaluate(()=>mapLink.create()),/base=sentinel.*scene=GS2A_20250303/);
  assert.equal(await page.locator('#sceneRange').getAttribute('max'),'1');
  await page.click('#sceneNext');
  await waitForPass('20250311');
  await page.click('#scenePrev');
  await waitForPass('20250303');
  await page.click('#sceneEarlier');
  await waitForPass('20250301');
  assert.equal(await page.locator('#sceneRange').getAttribute('max'),'2');
  await page.click('#sceneLatest');
  await waitForPass('20250311');
  assert.equal(await page.evaluate(()=>stampTime()),hour);
  if (mobile) {
    await page.tap('[aria-controls="hourPicker"]');
    assert(await body.isHidden());
    assert(await page.locator('#hourPicker').isVisible());
    await button.tap();
    assert(await page.locator('#hourPicker').isHidden());
  }
  await button.click();
  assert(await body.isHidden());
  await page.selectOption('#basemap','mono',{force:true});
  assert(await button.isHidden());
  // Latest applies only while the map is open. Reopening runs Best winter again.
  await openWinter();
  assert.equal(await page.evaluate(()=>stampTime()),hour);
  await page.selectOption('#basemap','mono',{force:true});
  await page.unroute(route);
  // The same switch is available with other basemaps and weather fields.
  await page.evaluate(() => setPane('layers',true));
  await page.click('#terrainTab');
  await page.click('[aria-label="Add contours layer"]');
  assert.deepEqual(await page.evaluate(() => [layer,...active]), [...before,'contours']);
  await page.locator('#layerRows .layer-row').filter({hasText:'Contours'}).locator('button').first().click();
  assert.equal(await page.evaluate(() => layer),'contours');
  await page.evaluate(() => enableLayer('temp',true));
  assert(await page.evaluate(() => active.has('contours') && active.has('temp') && layer === 'temp'));
  for (const key of ['imagery','topo','relief']) {
    await page.selectOption('#basemap',key,{force:true});
    assert(await page.evaluate(() => map.hasLayer(terrains.get('contours'))));
  }
  assert.equal(await page.evaluate(() => base.options.kind),'hillshade');
  await page.click('[aria-label="Remove contours layer"]');
  assert.equal(await page.evaluate(() => base.options.kind),'relief');
  await page.selectOption('#basemap','mono',{force:true});
  // The next check reloads this disposable page.
}
