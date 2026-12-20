import assert from 'node:assert/strict';

// Only open data fixtures, including an independently verified saved map after
// losing the network. The production shell is prepared by check-browser.
export async function checkAreas(page,origin,screenshot=async()=>{}) {
  const pattern='https://overpass.openstreetmap.fr/**';
  await page.route(pattern,r=>r.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:{elements:[
    {type:'way',tags:{highway:'primary'},geometry:[{lon:27.10,lat:67.01},{lon:27.21,lat:67.03}]},
    {type:'node',tags:{place:'village',name:'Village'},lon:27.15,lat:67.02},
  ]}}));
  await page.evaluate(()=>{
    map.setView([67.02,27.15],12,{animate:false});
    // Exercise the real save, compression, verification, reopening and rendering
    // with deterministic weather, DEM and satellite pixels.
    fetchTerrain=async address=>{
      const c=document.createElement('canvas');
      c.width=c.height=256;
      const ctx=c.getContext('2d');
      for (let x=0;x<256;x++) {
        ctx.fillStyle='rgb(129,'+Math.round(115+90*Math.sin(x/41))+',0)';
        ctx.fillRect(x,0,1,256);
      }
      return new Promise(ok=>c.toBlob(ok));
    };
    forecastSamples=async points=>{
      const time=Array.from({length:96},(_,i)=>hourNow()+(i-24)*3600);
      return {at:Date.now(),rows:points.map(()=>({timezone:'UTC',elevation:355,
        hourly:{...Object.fromEntries(keys.split(',').map(k=>[k,time.map(()=>0)])),time,temperature_2m:time.map(()=>-4),wind_speed_10m:time.map(()=>6),
          wind_direction_10m:time.map(()=>45),snowfall:time.map(()=>0)}}))};
    };
    scenes.forArea=async()=>({t:Date.UTC(2026,0,4,9),pass:'GS2B_20260104T090000_000001'});
    scenes.render=async()=>{
      const pixels=new Uint8ClampedArray(65536*4);
      for (let i=0;i<pixels.length;i+=4) pixels.set([62,137,156,255],i);
      return {pixels,count:65536};
    };
  });
  await page.waitForFunction(()=>regionalBulletins.hasRegions());
  await page.click('#offlineButton');
  await page.click('#chooseArea');
  await page.waitForSelector('#areaFrame');
  await screenshot('editor');
  const corner=page.locator('#areaFrame [data-edge=se]');
  const before=await page.locator('#drawSize').textContent();
  const handle=await corner.boundingBox();
  await page.mouse.move(handle.x+21,handle.y+21);
  await page.mouse.down();
  await page.mouse.move(handle.x-3,handle.y-10,{steps:4});
  await page.mouse.up();
  assert.notEqual(await page.locator('#drawSize').textContent(),before);
  await corner.focus();
  await page.keyboard.press('ArrowUp');
  assert.notEqual(await page.locator('#drawSize').textContent(),before);
  await page.click('#drawUse');
  await page.fill('#customName','Test fell');
  await page.selectOption('#areaScene','winter');
  const z=await page.evaluate(()=>areaTools.draft().area.z);
  await page.selectOption('#areaZoom',String(z));
  const compact=await page.locator('#areaEstimate').textContent();
  await page.selectOption('#areaZoom',String(z+1));
  assert.notEqual(await page.locator('#areaEstimate').textContent(),compact);
  const local='#areaLocalChoices input';
  assert.deepEqual(await page.locator(local).evaluateAll(items=>items.map(i=>i.value)),['finland','mapant']);
  const initial=await page.locator('#areaEstimate').textContent();
  await page.check(local+'[value=finland]');
  await page.check(local+'[value=mapant]');
  assert.notEqual(await page.locator('#areaEstimate').textContent(),initial);
  // One cold MML download per tile and a fully warm MapAnt layer. Both
  // have to survive removing the browsing copies and updating weather.
  const cold='https://paituli.csc.fi/**',warm='https://www.mapant.fi/**';
  const {urls,body}=await page.evaluate(async()=>{
    const draft=areaTools.draft(), c=document.createElement('canvas');
    c.width=c.height=256;
    const g=c.getContext('2d');
    g.fillStyle='rgb(31,130,67)';
    g.fillRect(0,0,256,256);
    const blob=await new Promise(ok=>c.toBlob(ok)),at=Date.now();
    const {tiles,levels}=areaLocal.plan(draft.area,'mapant');
    for (const {z} of levels) {
      const grid=areaLevels.range(draft.area.bounds,z);
      for (let i=0;i<grid.count;i++) tiles.push(grid.at(i));
    }
    const urls=tiles.map(tile=>topoMaps.address('mapant',tile));
    for (const url of urls) await deviceStore.put('basemap',{key:'map/'+url,at,expires:at+86400000,blob});
    g.fillStyle='rgb(182,140,80)';
    g.fillRect(0,0,256,256);
    return {urls,body:c.toDataURL().split(',')[1]};
  });
  let coldHits=0,warmHits=0;
  await page.route(cold,route=>{
    coldHits++;
    return route.fulfill({contentType:'image/png',body:Buffer.from(body,'base64'),
      headers:{'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}});
  });
  await page.route(warm,route=>{warmHits++;return route.abort();});
  await page.check('#area3D');
  await screenshot('options');
  await page.evaluate(()=>{
    outdoorMap.restore({selection:[]});
    const read=fetchTerrain;
    const z=areaTools.draft().area.z;
    let interrupted=false;
    fetchTerrain=async (...args)=>{
      if (!interrupted && args[0].z>z) {
        interrupted=true;
        throw Error('Transient DEM failure');
      }
      return read(...args);
    };
  });
  await page.click('#saveArea');
  await page.waitForFunction(()=>!downloadController);
  assert.match(await page.locator('#areaStatus').innerText(),/Overview saved/);
  const card=page.locator('#savedAreas article').filter({hasText:'Test fell'}).first();
  const resume=card.getByText('Resume download',{exact:true});
  await resume.click();
  await page.waitForFunction(()=>!downloadController && $('areaStatus').textContent.includes('Detail saved'));
  assert.equal(await resume.count(),0);
  if (!await card.locator('details').evaluate(el=>el.open)) await card.locator('summary').click();
  assert.match(await card.innerText(),/100% pixels/);
  assert.match(await card.innerText(),/Outdoor Topo.*2 features/);
  assert.match(await card.innerText(),/MML Topo.*100% pixels/);
  assert.match(await card.innerText(),/MapAnt.*100% pixels/);
  assert.equal(warmHits,0);
  assert(coldHits>0);
  await page.evaluate(async urls=>{
    for (const url of urls) {
      const row=await deviceStore.find('map/'+url);
      await deviceStore.discard(row.key,row.id);
    }
  },urls);
  await page.evaluate(async()=>{
    const entry=(await deviceStore.list()).find(e=>e.name==='Test fell');
    const pack=await deviceStore.load(entry.id);
    if (!pack.outdoor.files.length || pack.outdoor.selection.length) throw Error('Outdoor requires prior selection');
    if (!entry.levels.length || entry.levels.some(row=>row.done!==row.count)) throw Error('Detail incomplete');
    const tile=areaLevels.range(pack.area.bounds,pack.area.z+1).at(0);
    for (const key of ['terrain','mapant','finland']) {
      const hit=await deviceStore.fallback(key,tile);
      if (hit?.factor!==1) throw Error('Missing pinned '+key);
    }
  });
  const hits=coldHits;
  await screenshot('saved');
  // No optional provider should run during a forecast-only refresh.
  await page.evaluate(()=>{
    scenes.forArea=()=>{throw Error('Unexpected image refresh');};
    fetchTerrain=()=>{throw Error('Unexpected terrain refresh');};
  });
  await card.getByText('Update weather',{exact:true}).click();
  await page.waitForFunction(()=>!downloadController && $('areaStatus').textContent.includes('Weather updated'));
  assert.equal(coldHits,hits);
  assert.equal(warmHits,0);
  const id=await page.evaluate(async()=>{
    const entry=(await deviceStore.list()).find(e=>e.name==='Test fell');
    const pack=await deviceStore.load(entry.id);
    if (!pack.area.selection || !pack.maps.image.tiles[Object.keys(pack.tiles)[0]]) throw Error('Missing selected image');
    if (pack.area.bounds.join()!==pack.area.selection.join()) throw Error('Selection changed');
    if (pack.levels.some(r=>r.done!==r.count)) throw Error('Lost detail on update');
    return entry.id;
  });
  await page.context().setOffline(true);
  try {
    await card.getByText('Open offline',{exact:true}).click();
    await page.waitForURL(/\?offline=/,{waitUntil:'load'});
    await page.waitForFunction(()=>typeof relief!=='undefined' && relief?.scene && !movingMap && relief.scene.key==='savedImage');
    assert(await page.evaluate(()=>relief.scene.rgba.some(x=>x>0)));
    await screenshot('3d');
    await page.click('#dimension');
    await page.waitForFunction(()=>!relief && !base.isLoading());
    if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
    await page.evaluate(()=>map.setZoom(offlinePack.area.z+1,{animate:false}));
    await page.waitForFunction(()=>base._tileZoom===offlinePack.area.z+1 && !base.isLoading());
    for (const [key,red] of [['mapant',31],['finland',182]]) {
      await page.selectOption('#basemap',key);
      await page.waitForFunction(key=>base.options.key===key && !base.isLoading(),key);
      assert(await page.evaluate(red=>Object.values(base._tiles).some(({el})=>
        el.getContext('2d').getImageData(el.width/2,el.height/2,1,1).data[0]===red),red));
    }
    await page.click('#hideLayers');
    await page.click('#dimension');
    await page.waitForFunction(()=>relief?.scene?.key==='finland' && !movingMap);
    assert(await page.evaluate(()=>relief.scene.rgba.some((v,i)=>i%4===0 && v===182)));
    await page.click('#dimension');
    await page.waitForFunction(()=>!relief && !base.isLoading());
    if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
    await page.selectOption('#basemap','savedMono');
    await page.waitForFunction(()=>base.options.key==='savedMono' && !base.isLoading());
    assert(await page.evaluate(()=>Object.values(base._tiles).some(({el})=>{
      const [r,g,b,a]=el.getContext('2d').getImageData(128,128,1,1).data;
      return r===g && r===b && a===255;
    })));
    await screenshot('mono');
    await page.selectOption('#basemap','savedTopo');
    await page.waitForFunction(()=>base.options.key==='savedTopo' && !base.isLoading());
    assert(await page.evaluate(()=>base.loadedHeights.size>0));
    await page.click('#hideLayers');
    await screenshot('topo');
    await page.click('#dimension');
    await page.waitForFunction(()=>relief?.scene?.key==='savedTopo' && !movingMap);
    await screenshot('3d-topo');
    if (await page.locator('#moreTools').isVisible()) await page.click('#moreTools');
    await page.click('#rightTurn');
    assert.equal(await page.evaluate(()=>mapCompass.bearing()),30);
    await page.click('#north');
    assert.equal(await page.evaluate(()=>mapCompass.bearing()),0);
    const center=await page.evaluate(()=>[map.getCenter().lat,map.getCenter().lng]);
    await page.context().setGeolocation({latitude:center[0],longitude:center[1],accuracy:12});
    await page.click('#locate');
    await page.waitForSelector('#gpsFix');
    if (await page.locator('#moreTools').isVisible()) {
      // In 3D the GPS strip takes the place of zoom in the top row.
      const bounds=await page.evaluate(()=>['layersToggle','gpsBar','pointToggle'].map(id=>{
        const {left,right,top}=$(id).getBoundingClientRect();
        return {left,right,top};
      }));
      assert.equal(bounds[0].top,bounds[1].top);
      assert.equal(bounds[1].top,bounds[2].top);
      assert(bounds[0].right<bounds[1].left && bounds[1].right<bounds[2].left);
      assert(await page.isHidden('#camera3d') && await page.isHidden('#zoomIn'));
      await page.click('#moreTools');
      assert(await page.isVisible('#tilt') && await page.isVisible('#zoomIn'));
      await page.keyboard.press('Escape');
      assert(await page.isHidden('#tilt'));
    }
    await page.click('#gpsSummary');
    await page.click('#gpsRecord');
    await page.waitForTimeout(1050);
    await page.context().setGeolocation({latitude:center[0]+.0001,longitude:center[1],accuracy:12});
    await page.waitForFunction(()=>$('gpsNote').textContent.includes('2 fixes'));
    await page.click('#gpsRecord');
    await page.waitForFunction(()=>$('gpsNote').textContent.includes('GPX saved'));
    await page.evaluate(async()=>{
      const row=(await gpxLibrary.list()).find(item=>item.name.startsWith('GPS '));
      if (!row?.hasPath) throw Error('Missing offline GPS track');
      await gpxLibrary.remove(row.id);
    });
    await page.click('#locate');
    assert(await page.locator('#gpsFix').isHidden());
    await page.click('#dimension');
    await page.waitForFunction(()=>!relief && !base.isLoading());
    if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
    await page.selectOption('#basemap','relief');
    await page.waitForFunction(()=>base.options.key==='relief' && !base.isLoading());
    await page.evaluate(async id=>{
      const [w,t,e,b]=offlinePack.area.bounds;
      const pos={z:18,x:Math.floor((w+e)*2**17),y:Math.floor((t+b)*2**17)};
      if (!(await deviceStore.savedTopo(pos))?.blob.size) throw Error('Missing pinned vectors');
      await deviceStore.remove(id);
      if (await deviceStore.savedTopo(pos)) throw Error('Orphaned vectors');
      const tile=areaLevels.range(offlinePack.area.bounds,offlinePack.area.z+1).at(0);
      if (await deviceStore.detailTile(offlinePack,'mapant',tile)) throw Error('Orphaned detail');
    },id);
  } finally {
    await page.context().setOffline(false);
    await page.unroute(pattern);
    await page.unroute(cold);
    await page.unroute(warm);
  }
  await page.goto(origin+'/');
  await page.waitForFunction(()=>!!$('offlineButton').onclick);
}
