const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../dist/osm-tiles.js','utf8');
const root='https://tiles.openfreemap.org/planet';
const example={z:14,x:8504,y:5834}, day=86400000;
function setup(disk=new Map()) {
  const request=[], painted=[], navigator={onLine:true};
  const state={now:1e12,edition:'20261214_190122_pt',request,painted,navigator,disk};
  const deviceStore={
    retention:180*day,find:async key=>disk.get(key),discard:async key=>disk.delete(key),
    put:async (kind,row)=>{assert.equal(kind,'basemap');disk.set(row.key,row);},
    savedTopo:async ()=>state.pack,
  };
  const apiMonitor={
    reused(){},
    async fetchJSON(url,signal,options,parse) {
      request.push(url);
      assert.equal(options.provider,'OpenFreeMap');
      if (url===root) return parse(Response.json({tiles:[root+'/'+state.edition+'/{z}/{x}/{y}.pbf']}));
      if (state.before) await state.before(signal);
      signal.throwIfAborted();
      return parse(new Response(new Uint8Array([5]),{headers:{'Cache-Control':state.control||'public'}}));
    },
  };
  const osmStyle={
    parse:bytes=>({id:bytes[0],weight:100}),
    draw:(ctx,data,pos,z,mono)=>painted.push([data.id,z,mono]),
  };
  const areaMaps={overlay:async (ctx,pos,key)=>painted.push(key)};
  const osm=vm.runInNewContext(source+'\nosmTiles',{
    deviceStore,apiMonitor,osmStyle,areaMaps,navigator,Blob,AbortSignal,AbortController,
    Date:{now:()=>state.now},setTimeout,clearTimeout,terrainData:{get:async()=>{throw Error('Missing DEM');}},
  });
  const paint=(key='osm',pos=example,signal)=>osm.paint(key,pos,{fillRect(){}},signal);
  return Object.assign(state,{paint,osm});
}

test('OpenFreeMap only accepts fixed planet paths and valid tile addresses, with overzoom above 14',()=>{
  const {osm}=setup();
  assert.equal(osm.edition({tiles:[root+'/20261214_190122_pt/{z}/{x}/{y}.pbf']}),'20261214_190122_pt');
  for (const prefix of [root+'/..',root+'.invalid/20261214_190122_pt','https://other.invalid/20261214_190122_pt'])
    assert.throws(()=>osm.edition({tiles:[prefix+'/{z}/{x}/{y}.pbf']}),/Unexpected/);
  assert.deepEqual({...osm.address({z:20,x:6401,y:127})},{z:14,x:100,y:1});
  for (const x of [-1,0.5,NaN,16384]) assert.throws(()=>osm.address({...example,x}),/Invalid/);
});

test('Two styles and neighbouring quadrants share a tile across memory, storage and an offline restart',async()=>{
  const a=setup();
  await Promise.all([a.paint(),a.paint('outdoor',{...example,x:8505})]);
  assert.deepEqual(a.request,[root,root+'/20261214_190122_pt/13/4252/2917.pbf']);
  assert.deepEqual(a.painted,[[5,13,true],[5,13,false]]);
  await a.paint();
  assert.equal(a.request.length,2);
  const b=setup(a.disk);
  b.navigator.onLine=false;
  const opening=b.paint('outdoor');
  b.osm.disconnect();
  assert.equal(await opening,'partial');
  assert.deepEqual(b.painted,[[5,13,false]]);
  b.now+=181*day;
  await assert.rejects(b.paint(),/No map/);
  assert.equal(b.request.length,0);
});

test('Unchanged editions keep their tile, updated editions refresh it and no-store clears older copies',async()=>{
  const a=setup();
  await a.paint();
  a.now+=day+1;
  await a.paint();
  assert.deepEqual(a.request.slice(2),[root]);
  a.now+=day+1;
  a.edition='20261221_110020_pt';
  a.control='no-store';
  await a.paint();
  assert.equal(a.request.at(-1),root+'/20261221_110020_pt/13/4252/2917.pbf');
  a.navigator.onLine=false;
  await assert.rejects(a.paint(),/No map/);
});

test('A provider pause limits new requests and permits pinned vectors or a coarser tile',async()=>{
  const a=setup();
  await a.paint();
  a.before=async()=>{throw Error('HTTP 429');};
  const child={x:17008,y:11668,z:15};
  assert.equal(await a.paint('outdoor',child),'stale');
  assert.deepEqual(a.painted.at(-1),[5,13,false]);
  a.pack={blob:new Blob(['[]'])};
  assert.equal(await a.paint('osm',child),'stale');
  assert.equal(a.painted.at(-1),'savedMono');
  assert.equal(a.request.length,3);
});

test('Cancelling a single map does not abort another style that is using the same data',async()=>{
  const a=setup(), controller=new AbortController();
  const started=Promise.withResolvers(), download=Promise.withResolvers();
  a.before=async()=>{started.resolve();await download.promise;};
  const pending=a.paint('osm',example,controller.signal);
  await started.promise;
  controller.abort();
  const fresh=a.paint('outdoor');
  download.resolve();
  await assert.rejects(pending,{name:'AbortError'});
  await fresh;
  assert.equal(a.request.length,2);
  assert.deepEqual(a.painted,[[5,13,false]]);
});
