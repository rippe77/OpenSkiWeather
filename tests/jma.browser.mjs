import assert from 'node:assert/strict';

// Start with the legacy ?jma=radar shortcut exercised by the playback check.
export async function checkJapanLive(page) {
  const maps = page.locator('[data-local="maps"]');
  const rows = page.locator('#layerRows .layer-row > button:first-child');
  const japan = rows.filter({hasText: 'JMA'});
  const selected = async () => {
    assert.equal(await page.getAttribute('#liveTab','aria-pressed'),'true');
    assert.equal(await maps.getAttribute('aria-pressed'),'true');
  };
  await selected();
  assert.equal(await page.locator('#groups button').count(),5);
  assert(await page.locator('#groups').evaluate(el =>
    new Set([...el.children].map(b=>b.offsetTop)).size === 1 && el.scrollWidth <= el.clientWidth));
  assert.deepEqual(await rows.evaluateAll(items => items.slice(0,4).map(b=>b.getAttribute('aria-label'))),
    ['JMA Radar · 250 m','JMA Precipitation · 1 km','JMA Snowfall · 5 km','JMA Snow Depth · 5 km']);
  assert.match(await page.textContent('#jmaStamp'),/JST/);
  const headers = {'Access-Control-Allow-Origin':'*'};
  await page.route('https://www.jma.go.jp/bosai/amedas/**', route => {
    const url = route.request().url();
    if (url.endsWith('latest_time.txt')) return route.fulfill({headers, body:new Date().toISOString()});
    const json = url.endsWith('amedastable.json')
      ? {test:{enName:'Test station', lat:[42,52.5], lon:[140,39.6], alt:400}}
      : {test:{temp:[-6,0]}};
    return route.fulfill({headers,json});
  });
  await page.click('[data-local="stations"]');
  await page.locator('#localPanel .station-item').filter({hasText:'JMA · AMeDAS'}).waitFor();
  assert(await page.isHidden('#layerRows'));
  await maps.click();
  const model = await page.textContent('#modelName');
  await page.click('[aria-label="Remove JMA Radar layer"]');
  await selected();
  assert(await page.isHidden('#jmaControls'));
  const forecast = await page.evaluate(()=>[...active]);
  assert(forecast.length);
  await japan.filter({hasText:'Snowfall'}).click();
  assert.deepEqual(await page.locator('#periods button').allTextContents(),['3h','6h','24h']);
  await page.locator('#periods').getByText('24h',{exact:true}).click();
  assert.equal(await page.textContent('#legendName'),'JMA Snowfall · cm / 24 h');
  await page.click('[aria-label="Add JMA Snow Depth layer"]');
  assert.deepEqual(await page.evaluate(()=>[...active]),[...forecast,'jmaDepth']);
  assert.equal(await page.textContent('#modelName'),model);
  const move = ll => page.evaluate(p=>{map.setView(p,11,{animate:false});},ll);
  await move([45.93,6.87]);
  await selected();
  assert.equal(await japan.count(),0);
  assert(await rows.filter({hasText:'Europe radar'}).isVisible());
  assert.deepEqual(await page.evaluate(()=>[...active]),forecast);
  assert(await page.isHidden('#jmaControls'));
  await move([42.875,140.659]);
  await selected();
  assert.equal(await japan.count(),4);
  assert.equal(await rows.filter({hasText:'Europe radar'}).count(),0);
  assert.deepEqual(await page.evaluate(()=>[...active]),forecast);
}
