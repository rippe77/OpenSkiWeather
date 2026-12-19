import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

export async function checkImageryCache(page,fixture) {
  const pack=readFileSync('.worker-assets/sw.js','utf8').match(/satellite-pack\.[a-f0-9]{20}\.js/)[0];
  const result=await page.evaluate(async script=>{
    // Both formats compress this low-contrast tile. WebP must beat the
    // actual stored payload, while preserving the original no-data row.
    const tile=128, rgb=new Uint8Array(tile*tile*3);
    let seed=1;
    for (let i=0;i<rgb.length;i++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      rgb[i]=180+(seed>>>30);
    }
    rgb.fill(0,0,tile*3);
    const at=Date.now()-1000, expires=at+86400000;
    const id='S2A_32TLR_20250303_0_L2A', offset=65536, length=rgb.length;
    const key=['s2',id,'TCI',offset,length].join('/');
    const before=await deviceStore.usage('satellite');
    await deviceStore.put('satellite',{key,at,expires,blob:new Blob([rgb])});
    const worker=new Worker(script);
    const blob=await new Promise((ok,fail)=>{
      worker.onmessage=e=>ok(e.data);
      worker.onerror=()=>fail(Error('Encoder unavailable'));
      worker.postMessage({tile,rgb});
    });
    worker.terminate();
    const compact=at=>sceneCache.compact({id,offset,length,at,blob});
    await compact(at-1);
    const original=await deviceStore.find(key);
    const bytes=new Uint8Array(await original.blob.arrayBuffer());
    const untouched=blob.size<original.size && original.size<length && bytes.length===length &&
      bytes.every((v,i)=>v===rgb[i]);
    await compact(at);
    const row=await deviceStore.find(key);
    const after=await deviceStore.usage('satellite');
    const bitmap=await createImageBitmap(row.blob);
    const ctx=new OffscreenCanvas(tile,tile).getContext('2d');
    ctx.drawImage(bitmap,0,0);
    bitmap.close();
    const alpha=Array.from(ctx.getImageData(0,0,1,2).data).filter((_,i)=>i%4===3);
    await deviceStore.discard(key,row.id);
    await compact(at);
    return [untouched,row.codec,blob.size<length,row.at===at,row.expires===expires,
      row.keepUntil===at+deviceStore.retention,after.bytes-before.bytes===blob.size,
      after.count-before.count,alpha,!await deviceStore.find(key)];
  },pack);
  assert.deepEqual(result,[true,'webp',true,true,true,true,true,1,[0,255],true]);

  const route='https://server.arcgisonline.com/**/World_Imagery/**';
  let requests=0;
  await page.route(route,r=>{
    requests++;
    // Missing Esri imagery can give a 404 with no CORS headers.
    if (r.request().url().includes('/tile/19/')) return r.abort('failed');
    return r.fulfill({...fixture,headers:{...fixture.headers,'Cache-Control':'public, max-age=86400'}});
  });
  await page.selectOption('#basemap','imagery',{force:true});
  const ready=()=>page.waitForFunction(()=>displayedBase()==='imagery' && !base.isLoading() && base.hasImage());
  await ready();
  const original=await page.evaluateHandle(()=>base);
  const count=requests;
  assert(count>0);
  const connection=async online=>{
    await page.context().setOffline(!online);
    await page.waitForFunction(online=>navigator.onLine===online && $('savedBadge').hidden===online,online);
  };
  await connection(false);
  assert(await page.evaluate(old=>old===base && base.hasImage(),original));
  await connection(true);
  assert(await page.evaluate(old=>old===base && base.hasImage(),original));
  assert.equal(requests,count);
  await connection(false);
  const zoom=await page.evaluate(()=>map.getZoom());
  await page.evaluate(()=>map.panBy([24,0],{animate:false}));
  await ready();
  assert.equal(await page.locator('#basemap').inputValue(),'imagery');
  assert.equal(await page.locator('#basemap option[value="topo"]').isDisabled(),false);
  // The centre of the zoomed view is covered by a previously viewed parent.
  await page.evaluate(()=>map.zoomIn(1,{animate:false}));
  await page.waitForFunction(()=>!base.isLoading() && base.canvases().some(el=>el.coarse===true));
  assert.deepEqual(await page.evaluate(()=>{
    const tile=base.canvases().find(el=>el.coarse===true);
    return Array.from(tile.getContext('2d').getImageData(128,128,1,1).data);
  }),[135,180,0,255]);
  // Downsample previously viewed imagery when looking at a wider area.
  await page.evaluate(z=>map.setZoom(z-1,{animate:false}),zoom);
  await page.waitForFunction(()=>!base.isLoading() && base.canvases().some(el=>el.coarse===true));
  assert.equal(requests,count);
  await page.selectOption('#basemap','relief',{force:true});
  await page.evaluate(z=>map.setZoom(z,{animate:false}),zoom);
  await page.selectOption('#basemap','imagery',{force:true});
  await ready();
  assert.equal(requests,count);
  await connection(true);
  await ready();
  await page.evaluate(()=>map.setZoom(20,{animate:false}));
  await ready();
  assert.deepEqual(await page.evaluate(()=>[
    map.getZoom(),mapLink.parse(new URL(mapLink.create()).hash).zoom,
    base.canvases().some(el=>el.coarse===true),
  ]),[20,20,true]);
  await page.evaluate(z=>map.setZoom(z,{animate:false}),zoom);
  await ready();
  await page.selectOption('#basemap','mono',{force:true});
  await page.unroute(route);
  await original.dispose();
}
