import assert from 'node:assert/strict';

// Use local inventories and mock all external data. Exercise the tap handler used by
// Leaflet and MapLibre, with the terrain and forecast requests blocked.
export async function checkOutdoor(page, screenshot=async()=>{}) {
  const pattern='https://overpass.openstreetmap.fr/**';
  let requests=0;
  await page.route(pattern,r=>{
    requests++;
    const q=new URL(r.request().url()).searchParams.get('data');
    const elements=q.includes('alpine_hut')?
      [{type:'node',id:9001,lat:47.0003,lon:10.006,tags:{name:'North <b>hut</b>',tourism:'alpine_hut',capacity:'8',beds:'6',toilets:'no',
        'name:en':'North hut',description:'Hütte mit Ofen.','description:en':'Hut with stove.'}},
        {type:'node',id:9003,lat:47.0004,lon:10.006,tags:{name:'Neighbour',tourism:'alpine_hut',fee:'no'}}]:
      q.includes('via_ferrata')?[{type:'relation',id:9002,tags:{route:'hiking',name:'Test ridge'},
        members:[{type:'way',geometry:[{lat:47,lon:9.99},{lat:47,lon:10.01}]}]}]:[];
    return r.fulfill({json:{elements},headers:{'Access-Control-Allow-Origin':'*'}});
  });
  const switchTo=async (lat,lon,z=14)=> {
    await page.evaluate(([lat,lon,z])=>map.setView([lat,lon],z,{animate:false}) && null,[lat,lon,z]);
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
  assert.equal(await page.locator('#outdoorDescription').innerText(),'Hütte mit Ofen.');
  assert.match(await page.locator('#outdoorEnglish').innerText(),/North hut.*Hut with stove/s);
  assert.match(await page.locator('#outdoorFacts').innerText(),/Beds.*6.*Toilets.*no/s);
  await screenshot('hut');
  await page.click('#outdoorOther button');
  assert.equal(await page.locator('#outdoorTitle').textContent(),'Neighbour');
  assert(await page.locator('#outdoorEnglish').isHidden());
  assert.match(await page.locator('#outdoorFacts').innerText(),/Fee.*no/s);
  await page.click('#closeOutdoor');
  await page.evaluate(()=>pinInspection(L.latLng(47,10.001)));
  await page.waitForSelector('#routeProfile');
  assert.equal(await page.locator('#profileTitle').textContent(),'Test ridge');
  await page.click('#profileNearby');
  await page.waitForSelector('#nearbyList button');
  assert.match(await page.locator('#nearbyList').innerText(),/33 m off/);
  await screenshot('route');
  await page.locator('#nearbyList button').first().click();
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
      saved.files.some(f=>f.rows.some(r=>r.note==='capacity 8' && r.english==='Hut with stove.'));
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
  const lipas='https://lipas.fi/**', site='https://api.lipas.fi/**', translate='https://api.mymemory.translated.net/**';
  const headers={'Access-Control-Allow-Origin':'*'};
  const description='Talvella auki.';
  const requestsToTranslate=[];
  let details=0;
  await page.route(lipas,r=>r.fulfill({headers,json:{features:[{id:'sample',
    geometry:{type:'LineString',coordinates:[[27.1,67.02],[27.2,67.02]]},
    properties:{tyyppikoodi:4402,id:101,nimi_fi:'Esimerkkilatu',tyyppi_nimi_fi:'Hiihtolatu',
      tyyppi_nimi_en:'Ski track',lisatieto_fi:description}}]}}));
  await page.route(site,r=>{
    details++;
    return r.fulfill({headers,json:{'lipas-id':101,status:'active',properties:{
      'ski-track-traditional?':true,'lit-route-length-km':0}}});
  });
  await page.route(translate,r=>{
    requestsToTranslate.push(r.request().url());
    return r.fulfill({headers,json:{responseStatus:200,responseData:{translatedText:'Open in winter.'}}});
  });
  await switchTo(67.02,27.15,9);
  const oldRequests=requests;
  await toggle('Cross-country skiing');
  await page.waitForFunction(()=>$('outdoorStatus').textContent.includes('Zoom in'));
  assert.equal(requests,oldRequests);
  await switchTo(67.02,27.15,10);
  await page.waitForFunction(()=>outdoorMap.sections().some(f=>f.k==='nordic'));
  assert.equal(await page.evaluate(()=>{
    skiMap.read(L.latLng(67.02,27.15),false);
    return $('readSkiName').textContent;
  }),'Esimerkkilatu');
  assert.equal(details,0);
  await page.evaluate(()=>{
    // Simulate a browser with an unresponsive on-device capability check.
    window.savedTranslator=Object.getOwnPropertyDescriptor(window,'Translator');
    Object.defineProperty(window,'Translator',{configurable:true,value:{availability:()=>new Promise(()=>{})}});
    pinInspection(L.latLng(67.02,27.15));
  });
  await page.click('#profileDetails');
  await page.waitForSelector('#outdoorFacts');
  assert.match(await page.locator('#outdoorFacts').innerText(),/0 km.*Classic.*Yes/s);
  assert.equal(await page.locator('#outdoorDescription').innerText(),description);
  assert.match(await page.locator('#outdoorType').innerText(),/Hiihtolatu.*Ski track/);
  assert.equal(requestsToTranslate.length,0);
  await page.click('#outdoorEnglish button');
  await page.waitForFunction(()=>$('outdoorEnglish').textContent.includes('Open in winter.'));
  assert.deepEqual([...new URL(requestsToTranslate[0]).searchParams],[['q',description],['langpair','fi|en']]);
  assert.equal(await page.locator('#outdoorDescription').innerText(),description);
  await screenshot('translation');
  await page.click('#closeOutdoor');
  await page.evaluate(()=>{
    if (window.savedTranslator) Object.defineProperty(window,'Translator',window.savedTranslator);
    else delete window.Translator;
    delete window.savedTranslator;
  });
  await page.context().setOffline(true);
  try {
    await page.waitForFunction(()=>!navigator.onLine);
    await page.click('#profileDetails');
    await page.waitForSelector('#outdoorFacts');
    await page.waitForFunction(()=>$('outdoorEnglish').textContent.includes('Open in winter.'));
  } finally { await page.context().setOffline(false); }
  assert.equal(details,1);
  assert.equal(requestsToTranslate.length,1);
  await page.click('#closeOutdoor');
  await page.click('#profileClose');
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('[data-group="outdoor"]');
  await toggle('Cross-country skiing');
  for (const route of [pattern,lipas,site,translate]) await page.unroute(route);

  // The regional file must stand alone when both live services are down.
  await page.route(pattern,r=>r.abort());
  await page.route(lipas,r=>r.abort());
  assert(await page.locator('#finlandHutsHint').isVisible());
  await toggle('Wilderness huts');
  await page.waitForFunction(()=>outdoorMap.pointAt(L.latLng(67.0201894,27.1759204))?.label.includes('Karhunjuomalampi'));
  await page.evaluate(()=>pinInspection(L.latLng(67.0201894,27.1759204)));
  assert.match(await page.locator('#outdoorType').innerText(),/Päivätupa.*Day hut/);
  assert.match(await page.locator('#outdoorCoord').innerText(),/Edition/);
  await screenshot('day-hut');
  await page.click('#closeOutdoor');
  await page.context().setOffline(true);
  try {
    await page.waitForFunction(()=>!navigator.onLine);
    // A different part of Finland is covered by the same cached inventory.
    await switchTo(68.29784,23.817,13);
    await page.waitForFunction(()=>outdoorMap.pointAt(L.latLng(68.29784,23.817))?.label.includes('Sioskuru'));
    await page.evaluate(()=>pinInspection(L.latLng(68.29784,23.817)));
    const first=await page.locator('#outdoorType').innerText();
    await screenshot('combined-huts');
    await page.locator('#outdoorOther button').filter({hasText:'Sioskuru'}).first().click();
    const both=first+' '+await page.locator('#outdoorType').innerText();
    assert.match(both,/Varaustupa.*Reservable hut/);
    assert.match(both,/Autiotupa.*Open wilderness hut/);
    await page.click('#closeOutdoor');
  } finally { await page.context().setOffline(false); }
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('[data-group="outdoor"]');
  await toggle('Wilderness huts');
  // The Finnish lines must work without Overpass, also from a saved area.
  await switchTo(67.02,27.15,10);
  assert(await page.locator('#sledLegend').isHidden());
  await toggle('Snowmobile routes');
  await page.waitForFunction(()=>outdoorMap.sections().some(f=>f.k==='sled' && f.source==='fi'));
  assert.equal(await page.evaluate(()=>mapLink.parse(new URL(mapLink.create()).hash).params.get('outdoor')),'sled');
  await page.locator('#sledLegend').scrollIntoViewIfNeeded();
  await screenshot('sled');
  assert(await page.evaluate(async()=>{
    const bounds=[27.13,67.02,27.16,67.05], signal=new AbortController().signal;
    const pack=await outdoorMap.save(bounds,null,signal);
    const saved=await outdoorCache.load(bounds,new Set(['sled']),['fi'],signal,null,pack);
    return saved.files.some(f=>f.group==='fisled' && f.rows.some(r=>r.sled==='trail' && r.encoded));
  }));
  await page.context().setOffline(true);
  try {
    await page.waitForFunction(()=>!navigator.onLine);
    await switchTo(67.03997,27.1421);
    await page.waitForFunction(()=>outdoorMap.sections().some(f=>f.label.includes('Kiimaselän')));
    await page.evaluate(()=>pinInspection(L.latLng(67.03997,27.1421)));
    await page.click('#profileDetails');
    assert.match(await page.locator('#outdoorType').innerText(),/Moottorikelkkaura.*Snowmobile trail/);
    assert(await page.locator('#sledWarning').isVisible());
    await screenshot('trail');
    await page.click('#closeOutdoor');
    await page.click('#profileClose');

    // Site-wide statistics must not erase a section's permit notice.
    await page.evaluate(()=>deviceStore.put('outdoor',{key:'lipas-site/1/526534',at:Date.now(),
      blob:new Blob([JSON.stringify({rows:[['Network / route','12 km']]})],{type:'application/json'})}));
    await switchTo(64.16459,27.06255);
    await page.waitForFunction(()=>outdoorMap.sections().some(f=>f.lipas===526534));
    await page.evaluate(()=>pinInspection(L.latLng(64.16459,27.06255)));
    await page.click('#profileDetails');
    await page.waitForFunction(()=>$('outdoorFacts').textContent.includes('12 km'));
    assert.match(await page.locator('#outdoorFacts').innerText(),/Permit or fee reported/);
    await screenshot('permit');
    await page.click('#closeOutdoor');
    await page.click('#profileClose');
  } finally { await page.context().setOffline(false); }

  await page.unroute(pattern);
  await page.route(pattern,r=>{
    const q=new URL(r.request().url()).searchParams.get('data');
    const elements=q.includes('snowmobile')?[{type:'way',id:9004,
      tags:{name:'Lake crossing',snowmobile:'designated',ice_road:'yes',toll:'snowmobile'},
      geometry:[{lat:67.85,lon:20.21},{lat:67.85,lon:20.25}]}]:[];
    return r.fulfill({headers,json:{elements}});
  });
  await switchTo(67.85,20.23);
  await page.waitForFunction(()=>outdoorMap.sections().some(f=>f.sled==='ice'));
  assert(await page.evaluate(()=>outdoorMap.sections().every(f=>f.source==='osm')));
  await page.evaluate(()=>pinInspection(L.latLng(67.85,20.23)));
  await page.click('#profileDetails');
  assert.match(await page.locator('#outdoorType').innerText(),/Ice crossing/);
  assert.match(await page.locator('#outdoorFacts').innerText(),/Toll.*snowmobile/s);
  await screenshot('ice');
  await page.click('#closeOutdoor');
  await page.click('#profileClose');
  if (await page.locator('#layersPane').isHidden()) await page.click('#layersToggle');
  await page.click('[data-group="outdoor"]');
  await toggle('Snowmobile routes');
  assert(await page.locator('#sledLegend').isHidden());
  await page.unroute(pattern);
  await page.unroute(lipas);
  await switchTo(47,10);
  await page.waitForFunction(()=>$('finlandHutsHint').hidden);
}
