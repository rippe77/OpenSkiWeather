import assert from 'node:assert/strict';

export async function checkNavigation(page,context) {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({latitude:46.8,longitude:9.8,accuracy:18});
  await page.click('#locate');
  await page.waitForFunction(()=>place[2]===46.8 && place[3]===9.8);
  await page.click('#gpsSummary');
  assert.match(await page.locator('#gpsAccuracy').innerText(),/18 m/);
  await page.waitForSelector('#gpsFix');
  await context.setGeolocation({latitude:46.801,longitude:9.801,accuracy:10});
  await page.waitForFunction(()=>$('gpsCoords').textContent.includes('46.80100'));
  assert.equal(await page.evaluate(()=>place[2]),46.8);
  await page.click('#gpsStop');
  assert(await page.locator('#gpsFix').isHidden());

  // Send deterministic speed, elevation, errors and late notifications.
  await page.evaluate(()=>{
    const geo=navigator.geolocation;
    const time=Date.now()-4000;
    geo.watchPosition=(ok,error)=>{
      window.emitFix=(i)=>ok({timestamp:time+i*1500,coords:{latitude:46.8+i*.001,
        longitude:9.8,accuracy:4,altitude:1234+i,speed:5,heading:90}});
      window.emitFailure=error;
      return 0;
    };
    geo.clearWatch=id=>window.watchCleared=id;
  });
  await page.click('#locate');
  await page.evaluate(()=>emitFix(0));
  assert.equal(await page.locator('#gpsSpeed').innerText(),'18.0 km/h');
  assert.equal(await page.locator('#gpsHeight').innerText(),'1,234 m');
  await page.click('#gpsSummary');
  assert.match(await page.locator('#gpsCourse').innerText(),/90° E/);
  assert(!await page.isChecked('#gpsWake'));
  await page.click('#gpsRecord');
  await page.evaluate(()=>{emitFailure({code:3});});
  assert.match(await page.locator('#gpsStatus').innerText(),/Waiting/);
  await page.evaluate(()=>emitFix(1));
  assert.equal(await page.locator('#gpsStatus').innerText(),'REC');
  // Simulate leaving the visible page. The second fix should be flushed
  // immediately even if the five-second timer hasn't run yet.
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const readDraft=()=>page.evaluate(()=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('luode-gpx');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result;
      const read=db.transaction('drafts').objectStore('drafts').getAll();
      read.onsuccess=()=>resolve(read.result.flat());
      read.onerror=()=>reject(read.error);
      db.close();
    };
  }));
  for (let i=0;i<60 && (await readDraft()).length<2;i++) await page.waitForTimeout(50);
  assert.deepEqual((await readDraft()).map(p=>p.height),[1234,1235]);
  await page.evaluate(()=>{
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.evaluate(()=>gpxLibrary.recoverDrafts(()=>{throw Error('Still recording');})),0);
  await page.click('#gpsRecord');
  await page.waitForFunction(()=>$('gpsNote').textContent.includes('GPX saved'));
  assert.deepEqual(await readDraft(),[]);
  assert.deepEqual(await page.evaluate(async()=>{
    const [row]=await gpxLibrary.list();
    const shape=gpxLibrary.parse(await (await gpxLibrary.original(row)).text());
    await gpxLibrary.remove(row.id);
    return shape.heights;
  }),[[1234,1235]]);
  await page.evaluate(()=>$('manageGpx').click());
  await page.waitForFunction(()=>$('gpxLayer').hidden && !$('importGpx').disabled);
  await page.click('#closeGpx');
  await page.click('#gpsSummary');

  const north=page.locator('#north');
  await north.press('ArrowRight');
  assert.equal(await page.evaluate(()=>mapCompass.flat),15);
  await page.evaluate(()=>mapCompass.set(90));
  const result=await page.evaluate(()=>{
    const {x,y}=map.getSize(), center=map.getCenter();
    const east=screenPoint(L.latLng(center.lat,center.lng+.05));
    const ll=map.containerPointToLatLng([x*.25,y*.75]),point=screenPoint(ll);
    const mesh=mapCompass.mesh(5,5);
    const [u,v]=world(ll);
    return [east.y<y*.5,Math.abs(east.x-x/2)<1,Math.hypot(point.x-x*.25,point.y-y*.75)<1,
      Math.abs(mesh.positions[16][0]-u)<1e-8,Math.abs(mesh.positions[16][1]-v)<1e-8,
      mapLink.parse(new URL(mapLink.create()).hash).params.get('rot')];
  });
  assert.deepEqual(result,[true,true,true,true,true,'90']);
  await page.evaluate(()=>{map.fire('dragstart');});
  assert.equal(await page.locator('#gpsFollow').getAttribute('aria-pressed'),'false');
  await page.click('#gpsFollow');
  await north.click();
  assert.equal(await page.evaluate(()=>mapCompass.flat),0);
  await page.click('#locate');
  assert.equal(await page.evaluate(()=>{emitFix(2);return window.watchCleared;}),0);
  assert(await page.locator('#gpsFix').isHidden());
  await page.click('#locate');
  await page.evaluate(()=>emitFailure({code:1}));
  assert.equal(await page.locator('#locate').getAttribute('aria-pressed'),'false');
  assert.match(await page.locator('#gpsStatus').innerText(),/blocked/);
  await page.click('#gpsSummary');
  await page.click('#gpsStop');
  await page.evaluate(()=>{
    delete navigator.geolocation.watchPosition;
    delete navigator.geolocation.clearWatch;
    delete window.emitFailure;
    delete window.emitFix;
    delete window.watchCleared;
  });
}
