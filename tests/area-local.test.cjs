const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {gzipSync}=require('node:zlib');
const source=file=>fs.readFileSync(__dirname+'/../dist/'+file,'utf8');
const read=name=>source(name+'.js');
function api(extra={}) {
  const regions=JSON.parse(source('regions.json'));
  const extent=read('ski-data').split('function extent(b) {')[1].split('function intersects')[0];
  const files=['local-maps','bulletins','topo-maps','area-maps','area-levels','area-local'];
  return vm.runInNewContext('const skiData={extent(b){'+extent+'};'+files.map(read).join('\n')+
    ';({areaLocal,areaMaps,areaLevels,regionalBulletins})',{
      liveData:{products:{}},layerHelp:{tips:{}},liveCache:{directory:(_url,_provider,get)=>get()},
      apiMonitor:{fetchJSON:async()=>regions},URLSearchParams,AbortSignal,setTimeout,clearTimeout,...extra,
    });
}
function area(lat,lon,d=.005) {
  const x=v=>(v+180)/360,y=v=>(1-Math.asinh(Math.tan(v*Math.PI/180))/Math.PI)/2;
  return {bounds:[x(lon-d),y(lat+d),x(lon+d),y(lat-d)],z:14,detail:0};
}
test('A saved rectangle offers every local source within its boundaries, including border crossings',async()=>{
  const {areaLocal,regionalBulletins}=api();
  await regionalBulletins.setup();
  for (const [lat,lon,keys] of [
    [67.798,24.81,['finland','mapant']],[69.575,20.13,['norway','noraster']],
    [46.012,7.785,['swiss','swissTopo','swisswinter']],[42.875,140.658,['japan']],
    [45.941,6.86,['france']],[47.15,10.245,['austria']],[46.548,11.765,['suedtirol']],
    [50.07,-122.96,['canada']],[40.59,-111.637,['usgs']],[42.69,.96,['spain']],
    [46.54,12.14,[]],[63.411,13.078,[]],
  ]) assert.deepEqual(Array.from(areaLocal.available(area(lat,lon)),([id])=>id),keys);
  const border=areaLocal.available(area(46,6.94,.09));
  assert.deepEqual(Array.from(border,([id])=>id),['swiss','swissTopo','swisswinter','france']);
});
test('A single bounded scale respects provider limits even when the terrain is finer or coarser',()=>{
  const {areaLocal:local}=api();
  const a=area(67.798,24.81);
  assert.equal(local.plan({...a,z:8,detail:-1},'finland').z,11);
  assert.equal(local.plan({...a,z:14,detail:1},'finland').z,16);
  for (const id of ['norway','noraster']) assert.equal(local.plan(area(69.575,20.13),id).z,11);
  assert.ok(local.plan(area(67.798,24.81,.35),'mapant').tiles.length<=144);
  assert.equal(local.estimate(a,['finland','mapant']),local.plan(a,'finland').bytes+local.plan(a,'mapant').bytes);
  for (const id of ['mono','imagery','opentopo','constructor','__proto__']) assert.throws(()=>local.plan(a,id));
});
test('Local refresh retains missing tiles and no-data responses never count towards coverage',async()=>{
  let missing=false, calls=0;
  const pixels=new Uint8ClampedArray(256*256*4).fill(255);
  const {areaLocal:local}=api({
    photoTiles:{forArea:async(_id,_tile,_signal,permit)=>{await permit();calls++; if(missing) throw Error('HTTP 429'); return new Blob(['image']);}},
    createImageBitmap:async()=>({width:256,height:256,close(){}}),
    document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData(){return {data:pixels};}})})},
  });
  const a=area(67.798,24.81,.023);
  const save=(old,signal=new AbortController().signal)=>local.save(a,'finland',old,signal,()=>{});
  assert.equal((await save()).valid,0);
  for (let i=0;i<pixels.length;i+=4) pixels[i]=80;
  const complete=await save();
  assert.ok(complete.valid && !complete.partial);
  calls=0;
  missing=true;
  const next=await save(complete);
  assert.equal(next.retained,true);
  assert.equal(next.valid,complete.valid);
  assert.equal(next.bytes,complete.bytes);
  assert.ok(calls<=4);
  await assert.rejects(save(next,AbortSignal.abort()),/abort/i);
});
function swiss(extra={}) {
  return vm.runInNewContext(read('swiss-offline')+';({tileId,directory,project,range,openArchive,winterSheets})',
    {self:{},AbortSignal,TextDecoder,Blob,Response,DecompressionStream,...extra});
}
test('Swiss archive IDs, compressed offsets and the LV95 reference point match the download grid',async()=>{
  const worker=swiss();
  for (const [x,y,index] of [[0,0,1],[0,1,2],[1,1,3],[1,0,4]])
    assert.equal(worker.tileId({x,y,z:1}),index);
  const items=await worker.directory(gzipSync(Uint8Array.from([2,4,2,1,1,5,7,12,0])));
  assert.deepEqual(Array.from(items,r=>[r.id,r.run,r.offset,r.length]),[[4,1,11,5],[6,1,16,7]]);
  const [x,y]=worker.project(46.951082877,7.438632495);
  assert.ok(Math.abs(x-2600000)<2 && Math.abs(y-1200000)<2);
});
test('Swiss saves reject unrestricted responses, untrusted sheet links and repeated requests after a 429',async()=>{
  let calls=0;
  const worker=swiss({fetch:async(url,{headers})=>{
    calls++;
    assert.equal(headers.Range,'bytes=0-16383');
    return new Response('denied',{status:429});
  }});
  await assert.rejects(worker.openArchive('swissTopo'));
  await assert.rejects(worker.openArchive('swiss'));
  assert.equal(calls,1);
  await assert.rejects(swiss({fetch:async()=>new Response('full')}).openArchive('swiss'),/Range/);
  const bad={collection:'ch.swisstopo.landeskarte-farbe_winter_25',id:'swiss-map-raster25_1348',
    bbox:[7,46,8,47],assets:{'swiss-map-raster25_1348_krelwinter_1.25_2056.tif':{href:'https://example.test/tile'}}};
  await assert.rejects(swiss({fetch:async()=>Response.json({features:[bad]})}).winterSheets(bad.bbox,14),/No matching/);
});

test('A wide area keeps its explicit zoom and every intermediate level without allocating the high zoom grid',()=>{
  const {areaLevels}=api();
  const a={...area(67.02,27.15,.42),z:9,zoom:19,demZoom:15};
  const rows=areaLevels.plan(a,{local:['finland','mapant'],scene:'winter'});
  const levels=kind=>Array.from(rows.filter(r=>r.kind===kind),r=>r.z);
  assert.deepEqual(levels('terrain'),[10,11,12,13,14,15]);
  assert.deepEqual(levels('savedImage'),[10,11,12,13,14]);
  assert.deepEqual(levels('finland'),[12,13,14,15,16]);
  assert.deepEqual(levels('mapant'),[10,11,12,13,14,15,16,17,18,19]);
  assert.ok(rows.at(-1).count>1e6);
  assert.ok(areaLevels.bytes(rows)>1e9);
  const grid=areaLevels.range(a.bounds,19);
  assert.equal(grid.count,rows.at(-1).count);
  assert.equal(grid.at(grid.count-1).x,Math.ceil(a.bounds[2]*2**19)-1);
  assert.equal(grid.at(grid.count-1).y,Math.ceil(a.bounds[3]*2**19)-1);
  assert.equal(grid.at(0).x,Math.floor(a.bounds[0]*2**19));
  const no=areaLevels.plan({...area(69.57,20.13,.3),z:9,zoom:18,demZoom:16},{local:['noraster']});
  assert.deepEqual(Array.from(no.filter(r=>r.kind==='noraster'),r=>r.z),[10,11]);
});

test('Interrupted detail saves commit bounded batches, resume only holes and pause repeated failures',async()=>{
  let unavailable=true;
  const seen=new Set(), calls=[], sizes=[];
  const {areaLevels}=api({
    navigator:{onLine:true},
    deviceStore:{
      missing:async (id,kind,list)=>list.filter(t=>!seen.has(t.x)),
      saveDetails:async (id,row,items)=>{
        sizes.push(items.length);
        for (const {tile} of items) seen.add(tile.x);
        return seen.size;
      }
    },
    fetchTerrain:async tile=>{
      calls.push(tile.x);
      if (unavailable && tile.x>=18) throw Error('Provider unavailable');
      return new Blob(['terrain']);
    }
  });
  const area={bounds:[0,0,40/64,1/64],z:5,zoom:6,demZoom:6};
  const pack={area,id:'test',levels:areaLevels.plan(area,{})};
  const run=()=>areaLevels.download(pack,new AbortController().signal,{},{});
  await run();
  assert.ok(calls.length>=22 && calls.length<=23); // One additional request may already be in flight.
  assert.deepEqual(sizes,[16,2]);
  assert.equal(areaLevels.max(pack),6);
  assert.equal(areaLevels.pending(pack.levels),true);
  assert.equal(areaLevels.report(pack.levels)[0][2],true);
  assert.equal(areaLevels.bytes(pack.levels),22*85000);
  unavailable=false;
  calls.length=0;
  await run();
  assert.equal(calls[0],18);
  assert.equal(calls.length,22);
  assert.equal(seen.size,40);
  assert.equal(areaLevels.pending(pack.levels),false);
});
