const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../dist/photo-tiles.js', 'utf8');
const day = 86400000;
function setup(control='public, max-age=86400') {
  const saved = new Map(), requests=[], paints=[];
  const deviceStore = {
    retention:180*day,
    async find(key) { return saved.get(key); },
    async put(kind,row) { assert.equal(kind,'basemap'); saved.set(row.key,row); },
    async discard(key) { saved.delete(key); },
  };
  let now=1000, code=200;
  const navigator={onLine:true};
  const fetch=async (url,options)=>{
    requests.push({url,options});
    if (typeof code==='function') await code();
    if (!code) throw Error('Disconnected');
    return new Response('image'+requests.length,{status:typeof code==='function'?200:code,
      headers:{'Content-Type':'image/png','Cache-Control':control}});
  };
  const ctx={drawImage:(bitmap,...coords)=>paints.push([bitmap.data,...coords])};
  function open() {
    const api=vm.runInNewContext(source+'\nphotoTiles',{
      L:{GridLayer:{extend:()=>class {}}},deviceStore,URL,AbortController,setTimeout,clearTimeout,
      Date:class extends Date {static now(){return now;}},navigator,fetch,
      bases:{mono:['World_Street_Map',19],imagery:['World_Imagery',19],swiss:['swissimage',17]},sentinel:{isScene:()=>false},
      light3D:false,createImageBitmap:async blob=>({width:256,height:256,data:await blob.text(),close(){}}),
    });
    return (key='mono',pos={z:17,x:68354,y:46619},...options)=>api.tile(key,pos,ctx,...options);
  }
  return {open,requests,paints,saved,navigator,advance:t=>now+=t,respond:n=>code=n};
}

test('Both hosted map providers share requests and survive a reload within the freshness window',async()=>{
  for (const key of ['mono','swiss']) {
    const f=setup(), draw=f.open();
    await Promise.all([draw(key),draw(key)]);
    f.advance(day-1);
    await f.open()(key);
    assert.equal(f.requests.length,1);
    assert.equal(f.saved.size,1);
    f.advance(1);
    await draw(key);
    assert.equal(f.requests.length,2);
    assert.equal(f.requests[1].options.cache,'no-cache');
    assert.equal(f.paints.at(-1)[0],'image2');
  }
});

test('Temporary outages reuse stale viewed imagery for at most 180 days, never in offline mode',async()=>{
  const f=setup();
  await f.open()();
  f.advance(179*day);
  f.respond(503);
  assert.equal(await f.open()(),'stale');
  f.respond(0);
  assert.equal(await f.open()(),'stale');
  assert.equal(f.paints.at(-1)[0],'image1');
  f.navigator.onLine=false;
  await assert.rejects(f.open()(),/offline/);
  assert.equal(f.requests.length,3);
  f.navigator.onLine=true;
  f.advance(day);
  await assert.rejects(f.open()(),/Disconnected/);
});

test('Provider cache restrictions and explicit tile refusals override local retention',async()=>{
  for (const control of ['no-store','no-cache','private','max-age=0','s-maxage=5000']) {
    const f=setup(control);
    await f.open()();
    assert.equal(f.saved.size,0);
  }
  for (const control of ['max-age=100, must-revalidate','max-age=120, stale-if-error=300']) {
    const f=setup(control);
    await f.open()();
    f.advance(day);
    f.respond(0);
    await assert.rejects(f.open()(),/Disconnected/);
  }
  const f=setup();
  await f.open()();
  f.advance(day);
  f.respond(403);
  await assert.rejects(f.open()(),/unavailable/);
  assert.equal(f.saved.size,0);
});

test('A coarser tile fills a gap without being written as the more detailed tile',async()=>{
  const f=setup(), draw=f.open();
  await draw('mono',{z:16,x:34177,y:23309});
  f.respond(0);
  assert.equal(await draw(),true);
  assert.deepEqual(f.paints.at(-1),['image1',0,128,128,128,0,0,256,256]);
  assert.equal(f.saved.size,1);
});

test('A slow Esri tile upgrades the on-screen preview and leaves an unloaded tile alone',async()=>{
  for (const unload of [false,true]) {
    const f=setup(), draw=f.open(), gate=Promise.withResolvers(), controller=new AbortController();
    await draw('imagery',{z:16,x:34177,y:23309});
    f.respond(()=>gate.promise);
    let updated=false;
    const result=await draw('imagery',undefined,controller.signal,()=>{updated=true;});
    assert.equal(result,true);
    assert.equal(f.paints.at(-1)[0],'image1');
    if (unload) controller.abort();
    gate.resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(updated,!unload);
    assert.equal(f.paints.at(-1)[0],unload?'image1':'image2');
    assert.equal(f.requests.length,2);
  }
});

test('A rate limit pauses other Esri requests even when a parent preview is available',async()=>{
  const f=setup(), draw=f.open();
  await draw('imagery',{z:16,x:34177,y:23309});
  f.respond(429);
  await assert.rejects(draw('imagery'),/unavailable/);
  assert.equal(await draw('imagery',{z:17,x:68355,y:46619}),true);
  assert.equal(f.requests.length,2);
  f.advance(60001);
  f.respond(200);
  assert.equal(await draw('imagery'),false);
  assert.equal(f.requests.length,3);
});
