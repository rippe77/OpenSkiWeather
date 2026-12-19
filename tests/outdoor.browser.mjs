import assert from 'node:assert/strict';

// Only synthetic routes are used. Exercise the same tap handler used by
// Leaflet and MapLibre, with the terrain and forecast requests blocked.
export async function checkOutdoor(page, screenshot=async()=>{}) {
  const pattern='https://overpass.openstreetmap.fr/**';
  let requests=0;
  await page.route(pattern,r=>{
    requests++;
    const q=new URL(r.request().url()).searchParams.get('data');
    const elements=q.includes('alpine_hut')?
      [{type:'node',id:9001,lat:47.0003,lon:10.006,tags:{name:'North <b>hut</b>',tourism:'alpine_hut',capacity:'8'}}]:
      q.includes('via_ferrata')?[{type:'relation',id:9002,tags:{route:'hiking',name:'Test ridge'},
        members:[{type:'way',geometry:[{lat:47,lon:9.99},{lat:47,lon:10.01}]}]}]:[];
    return r.fulfill({json:{elements},headers:{'Access-Control-Allow-Origin':'*'}});
  });
  const switchTo=async (lat,lon)=> {
    await page.evaluate(([lat,lon])=>map.setView([lat,lon],14,{animate:false}) && null,[lat,lon]);
    await page.waitForFunction(()=>!movingMap);
  };
  await switchTo(47,10);
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('[data-group="outdoor"]');
  const toggle=name=>page.locator('#outdoorRows').getByRole('button',{name,exact:true}).click();
  await toggle('Hiking routes');
  await toggle('Mountain huts');
  await page.waitForFunction(()=>outdoorMap.sections().length===1 && !!outdoorMap.pointAt(L.latLng(47.0003,10.006)));
  assert(await page.evaluate(()=>$('groups').scrollWidth<=$('groups').clientWidth+1));
  assert(await page.locator('#outdoorRows').getByText('Closures & detours').isHidden());
  await page.evaluate(()=>$('layersPane').scrollTop=0);
  await screenshot('layers');
  assert.equal(await page.evaluate(()=>mapLink.parse(new URL(mapLink.create()).hash).params.get('outdoor')),'hike,hut');
  const before=requests;
  await page.evaluate(()=>outdoorMap.refresh(true));
  await page.waitForFunction(()=>outdoorMap.sections().length===1);
  assert.equal(requests,before);

  await page.evaluate(()=>pinInspection(L.latLng(47.0003,10.006)));
  assert.equal(await page.locator('#outdoorTitle').textContent(),'North <b>hut</b>');
  assert.equal(await page.locator('#outdoorTitle b').count(),0);
  assert.match(await page.locator('#outdoorText').innerText(),/capacity 8/);
  await page.click('#closeOutdoor');
  await page.evaluate(()=>pinInspection(L.latLng(47,10.001)));
  await page.waitForSelector('#routeProfile');
  assert.equal(await page.locator('#profileTitle').textContent(),'Test ridge');
  await page.click('#profileNearby');
  await page.waitForSelector('#nearbyList button');
  assert.match(await page.locator('#nearbyList').innerText(),/33 m off/);
  await screenshot('route');
  await page.click('#nearbyList button');
  assert(await page.locator('#outdoorDialog').isVisible());
  await page.click('#closeOutdoor');
  await page.click('#profileClose');
  // New area extracts are pinned independently of browsing eviction.
  assert(await page.evaluate(async()=>{
    const outdoor=await outdoorMap.save([9.99,46.998,10.01,47.002],null,new AbortController().signal);
    const id='outdoor-fixture';
    await deviceStore.save({id,at:1},{id,at:1,outdoor,area:{points:[[47,10]],tiles:[],bounds:[0,0,1,1],z:12},tiles:{},row:{},grid:{nodes:[{}]}});
    const pack=await deviceStore.load(id);
    const saved=await outdoorCache.load([9.99,46.998,10.01,47.002],new Set(['hike','hut']),[],
      new AbortController().signal,null,pack.outdoor);
    await deviceStore.remove(id);
    return saved.files.some(f=>f.rows.some(r=>r.label==='Test ridge')) &&
      saved.files.some(f=>f.rows.some(r=>r.note==='capacity 8'));
  }));
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('[data-group="outdoor"]');
  await toggle('Hiking routes');
  await toggle('Mountain huts');
  await switchTo(46.8,8.25);
  await page.waitForFunction(()=>!$('outdoorLocal').hidden && $('outdoorLocal').textContent.includes('swisstopo'));
  await switchTo(67.8,24.81);
  await page.waitForFunction(()=>$('outdoorLocal').textContent.includes('LIPAS'));
  assert(!await page.locator('#outdoorLocal').innerText().then(s=>s.includes('swisstopo')));
  // Same-origin regional inventories also need the protected site cookie.
  assert(await page.evaluate(async()=>{
    const result=await outdoorCache.load([18.4,68.1,18.7,68.4],new Set(['hut']),['se'],
      new AbortController().signal,null,{files:[]});
    if (result.files.length) return false;
    const fetched=await outdoorCache.load([18.4,68.1,18.7,68.4],new Set(['hut']),['se'],
      new AbortController().signal);
    return fetched.files.some(file=>file.rows.some(f=>f.label.includes('Abiskojaure')));
  }));
  await page.unroute(pattern);
}
