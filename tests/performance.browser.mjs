import assert from 'node:assert/strict';

// Seed the pre-index schemas before any application code opens the stores.
export async function legacyCaches(page,origin) {
  await page.route(origin+'/empty',r=>r.fulfill({contentType:'text/html',body:'<!doctype html>'}));
  await page.goto(origin+'/empty');
  await page.evaluate(async()=>{
    function create(name,fill) {
      return new Promise((ok,fail)=>{
        const req=indexedDB.open(name,1);
        req.onupgradeneeded=()=>fill(req.result);
        req.onerror=()=>fail(req.error);
        req.onsuccess=()=>{req.result.close();ok();};
      });
    }
    const at=Date.now()-4000;
    await create('luode-weather',db=>{
      const points=db.createObjectStore('points',{keyPath:'key'});
      points.createIndex('at','at');
      db.createObjectStore('requests',{keyPath:'key'}).createIndex('at','at');
      for (const group of ['history-grid-v1/Europe/Paris/2026-01-01','forecast-v1@icon_seamless']) {
        for (const location of ['0.0000,179.9900','0.0000,-179.9900','45.0000,8.0000'])
          points.put({key:group+'/'+location,at,row:{value:0}});
      }
    });
    await create('luode-live',db=>{
      const meta=db.createObjectStore('meta',{keyPath:'key'}), data=db.createObjectStore('data');
      for (const [key,seconds] of [['old',-1],['valid',3600]]) {
        const expires=at+seconds*1000;
        meta.put({key,at,expires,size:3});
        data.put({at,expires,blob:new Blob(['abc'])},key);
      }
    });
  });
}
export async function checkOptimizations(page,origin) {
  const snapshot=await page.evaluate(async()=>{
    const lists=[];
    for (const group of ['history-grid-v1/Europe/Paris/2026-01-01','forecast-v1@icon_seamless']) {
      const keys=[];
      await weatherCache.nearby(group,()=>true,(key,entry)=>keys.push([key,entry.row.value]),
        ()=>true,{diskOnly:true,includeSaved:true,bounds:[.9999,.4999,1.0001,.5001]});
      lists.push(keys.sort());
    }
    await liveCache.trim();
    return {lists,stats:await liveCache.usage()};
  });
  const expected=[['0.0000,-179.9900',0],['0.0000,179.9900',0]];
  assert.deepEqual(snapshot.lists,[expected,expected]);
  assert.deepEqual(snapshot.stats,{count:1,bytes:3});
  await page.route(origin+'/fixture',r=>r.fulfill({headers:{'cache-control':'max-age=300'},body:'tile'}));
  const result=await page.evaluate(async url=>{
    const params={provider:'Fixture',kind:'tile',ttl:300,reload:true};
    for (let i=0; i<2; i++) {
      await liveCache.read(url,params,b=>b.size);
      await liveCache.trim();
    }
    const stats=await liveCache.usage();
    await liveCache.discard('tile','Fixture',url);
    await liveCache.trim();
    return [stats,await liveCache.usage()];
  },origin+'/fixture');
  assert.deepEqual(result,[{count:2,bytes:7},{count:1,bytes:3}]);
  await page.waitForFunction(()=>!!sessionStorage.getItem('luode-contour-speed-v1'));
  const check=await page.evaluate(async()=>{
    const heights=Float32Array.from({length:65536},(_,i)=>i%177 ? i%1550 : NaN);
    const coords={x:1,y:2916,z:13}, signal=new AbortController().signal;
    for (const kind of ['slope','aspect','contours']) {
      const pixels=await terrainPixels(heights,coords,kind,signal);
      const ref=terrainRaster(heights,coords,kind);
      if (!pixels.every((v,i)=>ref[i]===v)) throw Error('Terrain mismatch');
    }
    const bounds=[0,0,1,1];
    const job={grid:{bounds,n:2,nodes:Array(4).fill([0,2,0,0,5])},bounds,
      items:[],cols:2,rows:2,dx:1,dy:1,styles:[{stops:[0,10],palette:[[0,0,0],[100,0,0]],alpha:1}],
      animated:true,view:{positions:[[0,0],[1,0],[0,1],[1,1]],cb:1,sb:0,ct:1}};
    const a=await analysisQueue('field',job);
    job.grid.nodes[0]=[0,2,0,0,9];
    const b=await analysisQueue('field',job);
    const original=a.rgba[0];
    analysisQueue.retire(a);
    job.view={...job.view,positions:[null,null,null,null]};
    const c=await analysisQueue('field',job);
    if (c.reused || c.rgba.some(Boolean) || c.flow.some(Number.isFinite)) throw Error('Stale field buffer');
    return [original,b.rgba[0],b.reused,analysisQueue.metrics.field.worker,
      analysisQueue.metrics.tile.worker,analysisQueue.metrics.tile.engine===deviceSpeed.contours()];
  });
  assert.deepEqual(check,[50,90,true,true,true,true]);
}
