import assert from 'node:assert/strict';

const regionalViews=[
  ['finland',[67.798,24.81],15],
  ['france',[45.941,6.86],14],
  ['japan',[42.875,140.658],14],
];

const waterPixel=(page)=>page.evaluate(()=>{
  const tile=base.canvases().find(el=>el.painted);
  return Array.from(tile.getContext('2d').getImageData(128,128,1,1).data);
});

export async function checkTopoMaps(page,fixture,terrainPattern) {
  const pattern=({hostname,pathname})=>
    ['a.tile.opentopomap.org','cache.kartverket.no','www.mapant.fi','paituli.csc.fi'].includes(hostname) ||
    (hostname==='data.geopf.fr' && pathname==='/wmts') ||
    (hostname==='cyberjapandata.gsi.go.jp' && pathname.startsWith('/xyz/std/'));
  const requests=[];
  await page.route(pattern,route=>{
    const url=route.request().url(), host=new URL(url).hostname;
    requests.push(url);
    const headers={...fixture.headers};
    if (host==='paituli.csc.fi') {
      headers['Cache-Control']='no-cache, no-store, must-revalidate';
      headers.Expires='0';
    } else if (host==='data.geopf.fr') headers['Cache-Control']='private, max-age=1814400';
    else if (host!=='cyberjapandata.gsi.go.jp') headers['Cache-Control']='public, max-age=3600';
    return route.fulfill({...fixture,headers});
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
  // One square of water in a 4096-unit MVT. Both styles use this
  // geometry, even when re-opened from disk in a different document.
  const source='https://tiles.openfreemap.org/planet', paths=[];
  const water=Buffer.from('GiB4AgoFd2F0ZXIogCASEhgDIg4JAAAagEAAAIBA/z8ADw==','base64');
  await page.route(source+'**',route=>{
    const url=route.request().url();
    const headers={'Access-Control-Allow-Origin':'*','Cache-Control':'public, max-age=86400'};
    if (url===source) return route.fulfill({headers,json:{tiles:[source+'/20261214_190122_pt/{z}/{x}/{y}.pbf']}});
    paths.push(url);
    return route.fulfill({headers,contentType:'application/vnd.mapbox-vector-tile',body:water});
  });
  await page.route(terrainPattern,r=>r.fulfill(fixture));
  await select('outdoor');
  await ready('outdoor');
  assert.deepEqual(await waterPixel(page),[133,198,228,255]);
  const count=paths.length;
  assert(count && count===new Set(paths).size);
  assert.match(await page.locator('.leaflet-control-attribution').innerText(),/OpenMapTiles/);
  await select('osm');
  await ready('osm');
  assert.deepEqual(await waterPixel(page),[162,162,162,255]);
  assert.equal(paths.length,count);
  assert.equal(await page.evaluate(()=>mapLink.parse(new URL(mapLink.create()).hash).params.get('base')),'osm');
  await select('opentopo');
  await ready('opentopo');
  await select('mapant');
  await ready('mapant');
  assert.equal(await page.evaluate(()=>mapLink.parse(new URL(mapLink.create()).hash).params.get('base')),'mapant');
  assert.match(await page.locator('.leaflet-control-attribution').innerText(),/MapAnt/);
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
  assert.deepEqual(await page.evaluate(async ()=>{
    const tile={z:15,x:18642,y:7890};
    const result=await photoTiles.protocol({url:'luodephoto://osm/relief/15/18642/7890'},new AbortController());
    const pixels=await readReliefTile(tile,'outdoor');
    return [result.data.byteLength>0,...pixels.data.slice(0,4)];
  }),[true,133,198,228,255]);
  assert.equal(paths.length,count);
  await page.unroute(source+'**');
  await page.evaluate(()=>end3D());
  await page.unroute(terrainPattern);
  for (const [id,point,zoom] of regionalViews) {
    await move(point,zoom);
    await select(id);
    await ready(id);
  }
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

// Reopen the tiles viewed during checkTopoMaps in a fresh document.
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
  await page.selectOption('#basemap','osm',{force:true});
  await page.waitForFunction(()=>displayedBase()==='osm' && !base.isLoading() && base.hasImage());
  await page.evaluate(()=>browseOffline.remember());
  await page.goto(origin+'/');
  await page.waitForFunction(()=>!navigator.onLine && displayedBase()==='osm' && !base.isLoading() && base.hasImage());
  assert.deepEqual(await waterPixel(page),[162,162,162,255]);
  await page.selectOption('#basemap','outdoor',{force:true});
  await page.waitForFunction(()=>displayedBase()==='outdoor' && !base.isLoading() && base.hasImage());
  assert.deepEqual(await waterPixel(page),[133,198,228,255]);
  for (const [id,point,zoom] of regionalViews) {
    await page.evaluate(([point,zoom])=>{map.setView(point,zoom,{animate:false});},[point,zoom]);
    await page.selectOption('#basemap',id,{force:true});
    await page.waitForFunction(key=>!navigator.onLine && displayedBase()===key && !base.isLoading() &&
      base.canvases().some(c=>c.painted && !c.coarse),id);
    assert.deepEqual(await page.evaluate(()=>{
      const el=base.canvases().find(c=>c.painted && !c.coarse);
      return Array.from(el.getContext('2d').getImageData(0,0,1,1).data);
    }),[135,180,0,255],id);
  }
  await page.context().setOffline(false);
  await page.waitForFunction(()=>!location.search && navigator.onLine);
  await page.selectOption('#basemap',previous[2],{force:true});
  await page.evaluate(([center,zoom])=>{map.setView(center,zoom,{animate:false});},previous);
}
