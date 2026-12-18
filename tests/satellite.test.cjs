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

function cache() {
  let clock=now, status=206;
  const navigator={onLine:true}, disk=new Map(), requests=[];
  const deviceStore={
    retention:180*sentinel.day,
    async find(key) {
      const row=disk.get(key);
      if (row && clock<row.at+this.retention) return row;
    },
    async put(kind,row) {assert.equal(kind,'satellite'); disk.set(row.key,row);},
  };
  const apiMonitor={
    reused(){},
    async fetchJSON(url,signal,options,parse) {
      requests.push({url,options});
      if (!options.range) return parse({features:[feature()]});
      return parse(new Response(Uint8Array.from([73,73,42,0]),{status,headers:{
        'Content-Type':'image/tiff','Content-Length':'4','Cache-Control':'public, max-age=31536000'}}));
    },
  };
  const open=()=>vm.runInNewContext(script('cache')+'\nsceneCache',{sentinel,navigator,deviceStore,apiMonitor,Blob,
    Date:class extends Date {static now(){return clock;}},AbortSignal});
  return {open,navigator,requests,disk,advance:ms=>clock+=ms,respond:n=>status=n};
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

test('Legacy winter and latest links resolve to the one dated basemap, separate from Esri',()=>{
  for (const key of ['winter','latest','sentinel']) {
    assert.equal(sentinel.basemap(key),'sentinel');
    assert(sentinel.isScene(sentinel.basemap(key)));
  }
  assert.equal(sentinel.basemap('imagery'),'imagery');
  assert.equal(sentinel.isScene('imagery'),false);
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
