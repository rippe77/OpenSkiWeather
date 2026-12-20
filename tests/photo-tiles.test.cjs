const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = ['topo-maps.js','photo-tiles.js'].map(file=>fs.readFileSync(__dirname+'/../dist/'+file,'utf8')).join('\n');
const day = 86400000;
function setup(control='public, max-age=86400',extra={}) {
  const saved = new Map(), requests=[], paints=[];
  const deviceStore = {
    retention:180*day,
    async find(key) { return saved.get(key); },
    async basemapKeys() { return new Set(saved.keys()); },
    async put(kind,row) { assert.equal(kind,'basemap'); saved.set(row.key,row); },
    async discard(key) { saved.delete(key); },
  };
  let now=1000, code=200, backdrop=false, encode=true;
  const navigator={onLine:true};
  const fetch=async (url,options)=>{
    requests.push({url,options});
    if (typeof code==='function') await code(url);
    if (!code) throw Error('Disconnected');
    return new Response('image'+requests.length,{status:typeof code==='function'?200:code,
      headers:{'Content-Type':'image/png','Cache-Control':control,...extra}});
  };
  const ctx={drawImage:(bitmap,...coords)=>paints.push([bitmap.data,...coords])};
  function open() {
    const api=vm.runInNewContext(source+'\nObject.assign(bases,topoMaps.bases);photoTiles',{
      L:{GridLayer:{extend:()=>class {}}},deviceStore,URL,AbortController,setTimeout,clearTimeout,
      document:{createElement() {
        let pixels;
        return {
          getContext:()=>({drawImage:bitmap=>{ pixels=bitmap.data; }}),
          toBlob:done=>done(encode ? new Blob(['rendered '+pixels],{type:'image/png'}) : null),
        };
      }},
      Date:class extends Date {static now(){return now;}},navigator,fetch,
      bases:{mono:['World_Street_Map',19],imagery:['World_Imagery',19]},sentinel:{isScene:()=>false},
      TerrainSurface:class {
        createTile(pos,done) {
          if (backdrop) done(null,{data:'terrain'});
          else done(Error('No offline terrain'));
        }
      },
      light3D:false,createImageBitmap:async blob=>({width:256,height:256,data:await blob.text(),close(){}}),
    });
    const draw=(key='mono',pos={z:17,x:68354,y:46619},...options)=>api.tile(key,pos,ctx,...options);
    draw.forArea=(key,pos)=>api.forArea(key,pos,new AbortController().signal);
    return draw;
  }
  return {open,requests,paints,saved,navigator,deviceStore,advance:t=>now+=t,respond:n=>code=n,terrain:()=>backdrop=true,
    failEncoding:()=>encode=false};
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

test('A complete outage reuses viewed tiles without extending their 180-day deadline',async()=>{
  const f=setup();
  await f.open()();
  f.advance(179*day);
  f.respond(503);
  assert.equal(await f.open()(),'stale');
  f.respond(0);
  assert.equal(await f.open()(),'stale');
  assert.equal(f.paints.at(-1)[0],'image1');
  f.navigator.onLine=false;
  assert.equal(await f.open()(),'stale');
  assert.equal(f.requests.length,3);
  f.advance(day);
  await assert.rejects(f.open()(),/offline/i);
  assert.equal(f.requests.length,3);
  f.navigator.onLine=true;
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
    f.navigator.onLine=false;
    await assert.rejects(f.open()(),/offline/i);
    assert.equal(f.requests.length,2);
  }
  const f=setup();
  await f.open()();
  f.advance(day);
  f.respond(403);
  await assert.rejects(f.open()(),/unavailable/);
  assert.equal(f.saved.size,0);
});

test('Offline panning reuses memory and disk and never substitutes another basemap',async()=>{
  for (const key of ['imagery','swiss']) {
    const f=setup(), draw=f.open();
    await draw(key);
    f.navigator.onLine=false;
    assert.equal(await f.open()(key),false);
    await assert.rejects(f.open()('mono'),/offline/i);
    f.saved.clear();
    assert.equal(await draw(key),false);
    assert.equal(f.requests.length,1);
    assert.equal(f.paints.length,3);
  }
});

test('Offline zoom uses details from two levels down and crops a parent five levels up',async()=>{
  const f=setup(), draw=f.open(), key='imagery';
  await draw(key,{z:8,x:133,y:90});
  await draw(key,{z:14,x:8525,y:5770});
  await draw(key,{z:15,x:17048,y:11543});
  f.navigator.onLine=false;
  f.paints.length=0;
  assert.equal(await f.open()(key,{z:13,x:4262,y:2885}),true);
  assert.deepEqual(f.paints,[
    ['image1',48,40,8,8,0,0,256,256],
    ['image2',128,0,128,128],
    ['image3',0,192,64,64],
  ]);
  assert.equal(f.saved.size,3);
  assert.equal(f.requests.length,3);
});

test('An offline zoom-out can be assembled entirely from cached children',async()=>{
  const f=setup(), draw=f.open();
  for (const y of [114,115]) for (const x of [234,235]) await draw('imagery',{x,y,z:8});
  f.paints.length=0;
  f.navigator.onLine=false;
  await f.open()('imagery',{x:117,y:57,z:7});
  assert.deepEqual(f.paints,[
    ['image1',0,0,128,128],['image2',128,0,128,128],
    ['image3',0,128,128,128],['image4',128,128,128,128],
  ]);
  assert.equal(f.requests.length,4);
  assert.equal(f.saved.size,4);
});

test('Zoom 19 requests a real image or crops the closest covered parent, including offline',async()=>{
  const f=setup(), draw=f.open(), pos={x:298349,y:126306,z:19};
  await draw('imagery',{x:74587,y:31576,z:17});
  f.respond(404);
  assert.equal(await draw('imagery',pos),true);
  assert.match(f.requests[1].url,/tile\/19\/126306\/298349\?blankTile=false$/);
  assert.deepEqual(f.paints.at(-1),['image1',64,128,64,64,0,0,256,256]);
  assert.equal(f.saved.size,1);
  await draw('imagery',pos);
  assert.equal(f.requests.length,3);
  f.navigator.onLine=false;
  assert.equal(await f.open()('imagery',pos),true);
  assert.deepEqual(f.paints.at(-1),f.paints.at(-2));
  assert.equal(f.requests.length,3);
});

test('Closer cached imagery can fill a zoom 17 map after a disconnect',async()=>{
  const f=setup(), draw=f.open();
  await draw('imagery',{x:298349,y:126306,z:19});
  f.navigator.onLine=false;
  assert.equal(await f.open()('imagery',{x:74587,y:31576,z:17}),'partial');
  assert.deepEqual(f.paints.at(-1),['image1',64,128,64,64]);
  assert.equal(f.requests.length,1);
});

test('A high zoom CORS error can fall back to a visible parent without hiding later recovery',async()=>{
  const f=setup(), draw=f.open(), pos={x:298348,y:126306,z:19};
  f.respond(url=>{ if (url.includes('/19/')) throw new TypeError('Failed to fetch'); });
  assert.equal(await draw('imagery',pos),true);
  assert.deepEqual(f.paints.at(-1),['image2',0,0,128,128,0,0,256,256]);
  assert.equal(f.saved.size,1);
  f.advance(30001);
  f.respond(200);
  assert.equal(await draw('imagery',pos),false);
  assert.equal(f.requests.length,3);
});

test('A cached quadrant survives a broken connection and offline terrain fills just the gaps',async()=>{
  const f=setup(), draw=f.open(), pos={x:117,y:57,z:7};
  await draw('imagery',{x:235,y:114,z:8});
  f.respond(0);
  assert.equal(await draw('imagery',pos),'partial');
  f.navigator.onLine=false;
  f.terrain();
  f.paints.length=0;
  assert.equal(await draw('imagery',pos),'relief');
  assert.deepEqual(f.paints,[['terrain',0,0],['image1',128,0,128,128]]);
  assert.equal(f.requests.length,2);
  assert.equal(f.saved.size,1);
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

test('Viewed regional maps retain separate credits, URLs, and offline images',async()=>{
  const f=setup(), draw=f.open(), pos={z:15,x:17092,y:11656};
  await draw('swissTopo',pos);
  await draw('swisswinter',pos);
  assert.equal(f.saved.size,2);
  f.navigator.onLine=false;
  await f.open()('swissTopo',pos);
  assert.equal(f.paints.at(-1)[0],'image1');
  await f.open()('swisswinter',pos);
  assert.equal(f.paints.at(-1)[0],'image2');
  assert.equal(f.requests.length,2);
});

test('Storage respects Expires, missing freshness for open maps and explicit restrictions',async()=>{
  for (const [id,control,stored] of [['mapant','',1],['canada','',1],['japan','',1],
    ['opentopo','',1],['imagery','public',1],['mono','',1],['mono','no-store',0],
    ['canada','max-age=0',0],['canada','no-store',0],['japan','no-store',0],['japan','max-age=0',0],
    ['france','private, no-store, max-age=1200',0],['france','private, no-cache',0],
    ['finland','private, no-store',0]]) {
    const f=setup(control,id==='mapant'?{Expires:new Date(day).toUTCString()}:{});
    const tiles={canada:[14,2595,5550],japan:[14,14593,6028],france:[14,8504,5832]};
    const [z,x,y]=tiles[id] || [15,18642,7890];
    await f.open()(id,{z,x,y});
    assert.equal(f.saved.size,stored,id);
    if (stored) {
      f.navigator.onLine=false;
      assert.equal(await f.open()(id,{z,x,y}),false);
      f.advance(day+1);
      assert.equal(await f.open()(id,{z,x,y}),'stale');
    }
  }
});

test('MML, IGN France and GSI survive reopening offline with their own refresh schedules',async()=>{
  for (const [id,xyz,control,days] of [
    ['finland',[15,18642,7890],'no-cache, no-store, must-revalidate',180],
    ['france',[14,8504,5832],'private, max-age=1814400',21],
    ['japan',[14,14593,6028],'',1],
  ]) {
    const [z,x,y]=xyz, pos={z,x,y};
    const f=setup(control,id==='finland'?{Expires:'0'}:{});
    const expected=id==='finland' ? 'rendered image1' : 'image1';
    await f.open()(id,pos);
    assert.equal(f.saved.size,1,id);
    f.advance(days*day-1);
    await f.open()(id,pos);
    assert.equal(f.requests.length,1,id);
    f.navigator.onLine=false;
    assert.equal(await f.open()(id,pos),false,id);
    assert.equal(f.paints.at(-1)[0],expected,id);
    if (days<180) {
      f.advance(1);
      f.navigator.onLine=true;
      f.respond(503);
      assert.equal(await f.open()(id,pos),'stale',id);
      assert.equal(f.requests[1].options.cache,'no-cache',id);
      f.navigator.onLine=false;
      f.advance((180-days)*day-1);
      assert.equal(await f.open()(id,pos),'stale',id);
      assert.equal(f.paints.at(-1)[0],expected,id);
    }
    f.advance(1);
    await assert.rejects(f.open()(id,pos),/offline/i);
    assert.equal(f.requests.length,days<180?2:1,id);
  }
});

test('A failed MML snapshot still paints online and never keeps the service response',async()=>{
  const f=setup('no-cache, no-store, must-revalidate');
  f.failEncoding();
  const draw=f.open(), pos={z:15,x:18642,y:7890};
  await draw('finland',pos);
  assert.equal(f.paints.at(-1)[0],'image1');
  assert.equal(f.saved.size,0);
  f.navigator.onLine=false;
  await assert.rejects(draw('finland',pos),/offline/i);
});

test('Community tile queues cap parallel downloads, cancel a pan and leave other providers responsive',async()=>{
  const f=setup(), draw=f.open(), gate=Promise.withResolvers(), controller=new AbortController();
  f.respond(url=>url.includes('opentopomap') ? gate.promise : null);
  const a=draw('opentopo',{z:9,x:255,y:220});
  const b=draw('opentopo',{z:9,x:256,y:220});
  const c=draw('opentopo',{z:9,x:257,y:220},controller.signal);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.requests.length,2);
  controller.abort();
  await assert.rejects(c,{name:'AbortError'});
  await draw('mono');
  assert.equal(f.requests.length,3);
  gate.resolve();
  await Promise.all([a,b]);
  assert.equal(f.requests.length,3);
});

test('An area pins eligible local pixels only and respects rate limits, exact scale and no-store',async()=>{
  const pos={z:15,x:18642,y:7890};
  const source=setup('no-store'), draw=source.open();
  assert.equal(await (await draw.forArea('finland',pos)).text(),'rendered image1');
  await assert.rejects(draw.forArea('mapant',pos));
  for (const id of ['mono','imagery','opentopo','swissTopo','swisswinter','swiss','norway','noraster'])
    await assert.rejects(draw.forArea(id,pos),/unavailable/);
  assert.equal(source.requests.length,2);

  const f=setup(), save=f.open().forArea;
  await save('mapant',pos);
  const reopened=f.open().forArea;
  await reopened('mapant',pos);
  assert.equal(f.requests.length,1);
  f.advance(day+1);
  f.respond(429);
  await assert.rejects(reopened('mapant',pos));
  await assert.rejects(reopened('mapant',{...pos,x:pos.x+1}));
  assert.equal(f.requests.length,2);
});

test('Normal offline browsing can crop a matching saved local map after cache eviction',async()=>{
  const f=setup(), draw=f.open();
  f.navigator.onLine=false;
  const tile={x:4711,y:2013,z:13};
  f.deviceStore.fallback=async (key,pos)=>{
    assert.equal(key,'mapant');
    assert.equal(pos,tile);
    return {blob:new Blob(['saved map']),factor:4};
  };
  assert.equal(await draw('mapant',tile),'stale');
  assert.deepEqual(f.paints,[['saved map',192,64,64,64,0,0,256,256]]);
  assert.equal(f.requests.length,0);
  assert.equal(f.saved.size,0);
});
