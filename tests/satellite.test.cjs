const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = name => fs.readFileSync(__dirname + '/../dist/satellite-'+name+'.js','utf8');
const sentinel = vm.runInNewContext(script('data')+'\nsentinel',{URLSearchParams});
const center=[45.9,6.87], bounds=sentinel.area(center);
const now=Date.UTC(2026,0,10), pass='GS2A_20251211T103341_059908';
function feature(part='LR') {
  const id='S2A_32T'+part+'_20251211_1_L2A';
  return {id,collection:'sentinel-2-l2a',bbox:[6,45,7,46],
    geometry:{type:'Polygon',coordinates:[[[6,45],[7,45],[7,46],[6,46],[6,45]]]},
    properties:{datetime:'2025-12-11T10:38:00Z','eo:cloud_cover':5,'s2:snow_ice_percentage':73,
      'view:sun_elevation':26,'proj:epsg':32632,'s2:datatake_id':pass+'_N05.00',
      'earthsearch:s3_path':'s3://sentinel-cogs/sentinel-s2-l2a-cogs/32/T/'+part+'/2025/12/'+id}};
}
test('A dated capture joins only the same pass, requires centre coverage and validates fixed AWS paths',()=>{
  const f=feature(), other=feature('LS');
  const list=sentinel.frames([f,f,other],center,now);
  assert.equal(list.length,1);
  assert.equal(list[0].parts.length,2);
  assert.equal(list[0].pass,pass);
  assert.equal(sentinel.frames([f],[45.9,7.2],now).length,0);
  assert.equal(sentinel.frames([f],center,now-40*sentinel.day).length,0);
  assert.equal(sentinel.passTime('GS2A_20250230T103341_059908'),undefined);
  assert.throws(()=>sentinel.address(f.id,'../TCI'));
  assert.throws(()=>sentinel.address('../'+f.id,'TCI'));
  assert.equal(sentinel.address(f.id,'TCI'),
    'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/32/T/LR/2025/12/'+f.id+'/TCI.tif');
  for (const [k,v] of [['proj:epsg',32631],['eo:cloud_cover',null],['view:sun_elevation',91],
    ['s2:datatake_id','fake'],['earthsearch:s3_path','https://invalid.example']]) {
    const bad=feature();
    bad.properties[k]=v;
    assert.equal(sentinel.frames([bad],center,now).length,0);
  }
});

test('Local winter windows switch hemispheres, while latest and earlier retain chronological order',()=>{
  const query=(lat,mode,cursor)=>new URL(sentinel.query(bounds,lat,mode,now,cursor)).searchParams;
  assert.equal(query(46,'winter',0).get('datetime'),'2025-11-01T00:00:00.000Z/2026-01-10T00:00:00.000Z');
  assert.equal(query(-46,'winter',1).get('datetime'),'2024-05-01T00:00:00.000Z/2024-10-31T23:59:59.999Z');
  assert.equal(query(46,'latest',now).get('datetime'),'../2026-01-09T23:59:59.999Z');
  assert.equal(query(46,'latest',0).get('sortby'),'-properties.datetime');
  const frame=sentinel.frames([feature()],center,now)[0];
  assert.ok(sentinel.rank(frame)>sentinel.rank({...frame,cloud:78}));
  assert.ok(sentinel.rank(frame)>sentinel.rank({...frame,snow:0}));
});

function cache(control='public, max-age=31536000') {
  let clock=now, status=206;
  const navigator={onLine:true}, disk=new Map(), requests=[];
  const deviceStore={
    retention:180*sentinel.day,
    async find(key) {
      const row=disk.get(key);
      if (row && clock<row.at+this.retention) return row;
    },
    async put(kind,row) {assert.equal(kind,'satellite'); disk.set(row.key,{...row,id:'file'});},
    async discard(key,id) {if (disk.get(key)?.id===id) disk.delete(key);},
  };
  const apiMonitor={
    reused(){},
    async fetchJSON(url,signal,options,parse) {
      requests.push({url,options});
      if (!options.range) return parse({features:[feature()]});
      if (!status) throw new TypeError('Connection lost');
      return parse(new Response(Uint8Array.from([73,73,42,0]),{status,headers:{
        'Content-Type':'image/tiff','Content-Length':'4','Cache-Control':control}}));
    },
  };
  const open=()=>vm.runInNewContext(script('cache')+'\nsceneCache',{sentinel,navigator,deviceStore,apiMonitor,Blob,
    Date:class extends Date {static now(){return clock;}},AbortSignal});
  return {open,navigator,requests,disk,advance:ms=>clock+=ms,respond:n=>status=n,policy:value=>control=value};
}
const signal=new AbortController().signal;
test('One area check refreshes the latest catalog after an hour without fetching dated image data',async()=>{
  const f=cache();
  const read=()=>f.open().catalog(bounds,46,'latest',0,signal);
  assert.equal((await read()).cached,false);
  assert.equal((await read()).cached,true);
  f.advance(3600000);
  assert.equal((await read()).cached,false);
  f.navigator.onLine=false;
  f.advance(179*sentinel.day);
  assert.equal((await read()).cached,true);
  f.advance(sentinel.day);
  await assert.rejects(read(),/No saved scenes/);
  assert.equal(f.requests.length,2);
});

test('An older shared pass can be fetched by date and restored offline after it leaves the first catalog',async()=>{
  const f=cache();
  const restore=()=>f.open().restorePass(pass,bounds,center,signal);
  const scene=await restore();
  assert.equal(scene.pass,pass);
  assert.equal(new URL(f.requests[0].url).searchParams.get('datetime'),'../2025-12-11T11:33:40.999Z');
  await f.open().savePass(scene,bounds.join(','));
  f.navigator.onLine=false;
  assert.equal((await restore()).pass,pass);
  assert.equal(f.requests.length,1);
  assert.equal(await f.open().restorePass('invalid',bounds,center,signal),undefined);
});

test('TIFF ranges coalesce, transfer independently, expire at 180 days and reject full downloads',async()=>{
  const f=cache(), api=f.open(), block={id:feature().id,band:'TCI',offset:0,length:4};
  const [a,b]=await Promise.all([api.range(block,signal),api.range(block,signal)]);
  assert.notEqual(a,b);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].options.range,'bytes=0-3');
  f.navigator.onLine=false;
  f.advance(179*sentinel.day);
  assert.equal((await f.open().range(block,signal)).byteLength,4);
  f.advance(sentinel.day);
  await assert.rejects(api.range(block,signal),/offline/);
  f.navigator.onLine=true;
  f.respond(200);
  await assert.rejects(api.range(block,signal),/Invalid satellite range/);
  await assert.rejects(api.range({...block,length:4194305},signal),/Invalid image block/);
  assert.equal(f.requests.length,2);
});

test('A dated Sentinel range can outlast HTTP freshness offline but never its original 180 days',async()=>{
  const f=cache('max-age=3600'), api=f.open(), block={id:feature().id,band:'SCL',offset:0,length:4};
  const data=await api.range(block,signal);
  f.advance(179*sentinel.day);
  f.respond(0);
  assert.deepEqual(await api.range(block,signal),data);
  f.navigator.onLine=false;
  assert.deepEqual(await f.open().range(block,signal),data);
  f.advance(sentinel.day);
  await assert.rejects(api.range(block,signal),/offline/);
  await assert.rejects(f.open().range(block,signal),/offline/);
  assert.equal(f.requests.length,2);
});

test('Sentinel respects explicit offline restrictions and refreshes the same range online',async()=>{
  for (const control of ['no-store','max-age=30,must-revalidate','max-age=30, stale-if-error=10']) {
    const f=cache(control), block={id:feature().id,band:'TCI',offset:0,length:4};
    await f.open().range(block,signal);
    f.advance(40000);
    f.navigator.onLine=false;
    await assert.rejects(f.open().range(block,signal),/offline/);
    f.navigator.onLine=true;
    assert.equal((await f.open().range(block,signal)).byteLength,4);
    assert.equal(f.requests.length,2);
  }
});

test('A Sentinel response that withdraws caching also retires the older offline block',async()=>{
  const f=cache('max-age=30'), api=f.open(), block={id:feature().id,band:'TCI',offset:0,length:4};
  await api.range(block,signal);
  f.advance(31000);
  f.policy('no-store');
  await api.range(block,signal);
  f.navigator.onLine=false;
  await assert.rejects(api.range(block,signal),/offline/);
  await assert.rejects(f.open().range(block,signal),/offline/);
  assert.equal(f.disk.size,0);
});

test('Legacy winter and latest links resolve to the one dated basemap, separate from Esri',()=>{
  for (const key of ['winter','latest','sentinel']) {
    assert.equal(sentinel.basemap(key),'sentinel');
    assert(sentinel.isScene(sentinel.basemap(key)));
  }
  assert.equal(sentinel.basemap('imagery'),'imagery');
  assert.equal(sentinel.isScene('imagery'),false);
});

test('Only explicit colour block reads accept a packed range, preserving the original deadline',async()=>{
  const f=cache(), api=f.open(), block={id:feature().id,band:'TCI',offset:80000,length:4,tile:1024};
  const request=await api.range(block,signal);
  assert.equal(request.at,now);
  assert.equal(request.bytes.byteLength,4);
  const [key]=f.disk.keys(), row=f.disk.get(key);
  const blob=new Blob(['img'],{type:'image/webp'});
  f.disk.set(key,{...row,codec:'webp',blob});
  f.navigator.onLine=false;
  const offline=f.open();
  const packed=await offline.range(block,signal);
  assert.equal(packed.packed,true);
  assert.equal(packed.bytes.byteLength,3);
  assert.equal(f.requests.length,1);
  await assert.rejects(offline.range({...block,tile:undefined},signal),/offline/);
  await assert.rejects(offline.range({...block,band:'SCL'},signal),/Invalid/);
  await assert.rejects(offline.range({...block,offset:0},signal),/Invalid/);
  f.advance(180*sentinel.day);
  await assert.rejects(offline.range(block,signal),/offline/);
  f.navigator.onLine=true;
  assert.equal((await offline.range(block,signal)).bytes.byteLength,4);
  assert.equal(f.requests.length,2);
});

test('The timeline merges winter and recent dates once per pass in acquisition order',()=>{
  const winter={pass:'march',id:'a',t:3,local:{snow:84,cloud:3}};
  const recent=[{pass:'june',id:'b',t:6},{pass:'july',id:'c',t:7}];
  const merged=sentinel.timeline(recent,[winter,recent[0]]);
  assert.deepEqual(Array.from(merged,f=>f.t),[3,6,7]);
  const earlier=sentinel.timeline(merged,[{pass:'feb',id:'d',t:2},{pass:'march',id:'a',t:3}]);
  assert.deepEqual(Array.from(earlier,f=>f.t),[2,3,6,7]);
  assert.equal(earlier[1].local.snow,84);
  assert.equal(sentinel.timeline(earlier,[{pass:'march',id:'other',t:3}])[1].local,undefined);
});

test('A cached RGB block preserves holes and valid dark pixels, and repairs only a damaged range',async()=>{
  const requests=[], tile=128, pixels=new Uint8ClampedArray(tile*tile*4);
  pixels.set([182,190,200,0, 0,0,0,255, 74,75,76,255]);
  const data=new Uint8Array(tile*tile*3).fill(42);
  let corrupt=false;
  const ctx=vm.createContext({
    importScripts(){}, Blob,
    GeoTIFF:{getDecoder:async()=>({decode:async(_,buffer)=>buffer})},
    createImageBitmap:async()=>{
      if (corrupt) throw Error('Bad WebP');
      return {width:tile,height:tile,close(){}};
    },
    OffscreenCanvas:class {
      getContext() { return {drawImage(){},getImageData(){return {data:pixels};}}; }
    },
    postMessage(request) {
      requests.push(request);
      queueMicrotask(()=>ctx.onmessage({data:{seq:request.seq,packed:!!request.tile,
        bytes:request.tile ? new ArrayBuffer(16) : data.buffer}}));
    },
  });
  const read=vm.runInContext(script('worker')+'\ncolourBlock',ctx);
  const im={planarConfiguration:1,getTileHeight:()=>tile,getFileDirectory:()=>({
    TileOffsets:[0,65536],TileByteCounts:[0,data.length],BitsPerSample:[8,8,8],
  })};
  const load=()=>read({id:feature().id,im,tile,size:2*tile},1,0,'block');
  const rgb=await load();
  assert.deepEqual(Array.from(rgb.slice(0,9)),[0,0,0,0,0,1,74,75,76]);
  assert.equal(rgb.width,tile);
  corrupt=true;
  assert.equal((await load())[0],42);
  assert.deepEqual(requests.map(r=>r.tile),[tile,tile,undefined]);
  assert(requests.every(r=>r.offset===65536 && r.band==='TCI' && r.length===data.length));
});
