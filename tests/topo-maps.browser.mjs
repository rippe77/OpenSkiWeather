import assert from 'node:assert/strict';

export async function checkTopoMaps(page,fixture,terrainPattern) {
  const pattern=/^https:\/\/(a\.tile\.opentopomap\.org|cache\.kartverket\.no|www\.mapant\.fi|paituli\.csc\.fi)\//;
  const requests=[];
  await page.route(pattern,route=>{
    requests.push(route.request().url());
    return route.fulfill({...fixture,headers:{...fixture.headers,'Cache-Control':'public, max-age=3600'}});
  });
  const start=await page.evaluate(()=>[localNet.center(),map.getZoom(),$('basemap').value]);
  const move=(point,zoom)=>page.evaluate(([point,zoom])=>{map.setView(point,zoom,{animate:false});},[point,zoom]);
  const select=id=>page.selectOption('#basemap',id,{force:true});
  const ready=id=>page.waitForFunction(key=>displayedBase()===key && !base.isLoading() && base.hasImage(),id);
  const options=()=>page.locator('#localBasemaps option').evaluateAll(nodes=>nodes.map(n=>n.value));
  await page.waitForFunction(()=>regionalBulletins.hasRegions());
  await move([67.798,24.81],15);
  assert.deepEqual(await options(),['finland','mapant']);
  assert.equal(requests.length,0);
  await select('opentopo');
  await ready('opentopo');
  await select('mapant');
  await ready('mapant');
  assert.equal(await page.evaluate(()=>mapLink.parse(new URL(mapLink.create()).hash).params.get('base')),'mapant');
  assert.match(await page.locator('.leaflet-control-attribution').innerText(),/MapAnt/);
  await page.route(terrainPattern,r=>r.fulfill(fixture));
  await page.evaluate(()=>software3D(0));
  await page.waitForFunction(()=>relief?.scene?.key==='mapant');
  const n=requests.filter(u=>u.includes('y=7890&x=18642')).length;
  assert.equal(n,1);
  // The actual 3D protocol and the software terrain view use the same device cache.
  assert.deepEqual(await page.evaluate(async ()=>{
    const tile={z:15,x:18642,y:7890};
    const controller=new AbortController();
    const result=await photoTiles.protocol({url:'luodephoto://mapant/map/15/18642/7890'},controller);
    return [result.data.byteLength>0,(await readReliefTile(tile,'mapant'))?.data.length];
  }),[true,256*256*4]);
  assert.equal(requests.filter(u=>u.includes('y=7890&x=18642')).length,n);
  await page.evaluate(()=>end3D());
  await page.unroute(terrainPattern);
  await move([69.575,20.13],13);
  assert.deepEqual(await options(),['norway','noraster']);
  assert.equal(await page.locator('#basemap').inputValue(),'opentopo');
  assert(!requests.some(url=>url.includes('kartverket.no')));
  await select('norway');
  await ready('norway');
  await move([63.411,13.078],13);
  assert.deepEqual(await options(),[]);
  assert.equal(await page.locator('#basemap').inputValue(),'opentopo');
  await select(start[2]);
  await move(...start.slice(0,2));
  await page.unroute(pattern);
}

// Reopen the Finnish tiles viewed during checkTopoMaps in a fresh document.
// The weather pin is deliberately left at the other test location.
export async function checkLocalMapOffline(page,origin) {
  const previous=await page.evaluate(()=>[localNet.center(),map.getZoom(),$('basemap').value]);
  await page.evaluate(()=>{map.setView([67.798,24.81],15,{animate:false});});
  await page.waitForFunction(()=>!!$('localBasemaps').querySelector('[value="mapant"]'));
  await page.selectOption('#basemap','mapant',{force:true});
  await page.waitForFunction(()=>displayedBase()==='mapant' && !base.isLoading() && base.hasImage());
  await page.evaluate(()=>browseOffline.remember());
  await page.context().setOffline(true);
  await page.goto(origin+'/');
  await page.waitForFunction(()=>!navigator.onLine && regionalBulletins.hasRegions() &&
    displayedBase()==='mapant' && !base.isLoading() && base.canvases().some(c=>c.painted && !c.coarse));
  assert.equal(await page.locator('#basemap').inputValue(),'mapant');
  assert.match(await page.locator('.leaflet-control-attribution').innerText(),/MapAnt/);
  assert.deepEqual(await page.locator('#localBasemaps option').allTextContents(),['MML Topo','MapAnt']);
  await page.context().setOffline(false);
  await page.waitForFunction(()=>!location.search && navigator.onLine);
  await page.selectOption('#basemap',previous[2],{force:true});
  await page.evaluate(([center,zoom])=>{map.setView(center,zoom,{animate:false});},previous);
}
