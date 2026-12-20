const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
function fixture(extra={}) {
  const projection=source('weather').split('function world(ll)')[1].split('function gridCell')[0];
  return vm.runInNewContext('function world(ll)'+projection+source('area-maps')+';areaMaps',
    {Blob,URLSearchParams,AbortSignal,skiData:{extent:()=>[9,45,10,46]},...extra});
}
const tile={z:10,x:552,y:371}, box=[552.25/1024,371/1024,552.75/1024,371.5/1024];

test('Saved topo uses only bounded open vectors and breaks lines at gaps or invalid coordinates',async()=>{
  const api=fixture();
  const url=new URL(api.topoURL(box,1));
  assert.equal(url.host,'overpass.openstreetmap.fr');
  assert.match(url.searchParams.get('data'),/45\.000000,9\.000000,46\.000000,10\.000000/);
  const a={lat:45,lon:9},b={lat:45.1,lon:9.1};
  const data=api.vectorData({elements:[
    {type:'way',tags:{natural:'water'},geometry:[a,b,null,a,b,a]},
    {type:'node',tags:{name:'<i>Village</i>'},...a},
    {type:'node',tags:{name:'Bad coordinate'},lat:111,lon:9}]});
  const rows=JSON.parse(await data.blob.text());
  assert.deepEqual(rows.map(r=>r[0]),['river','lake','label']);
  assert.equal(rows[2][2],'<i>Village</i>');
  assert.throws(()=>api.vectorData({remark:'timeout',elements:[]}));
});

test('Image coverage excludes tile padding and counts only pixels supplied on the saved date',()=>{
  const api=fixture(), rgba=new Uint8ClampedArray(256*256*4).fill(255);
  assert.deepEqual([...api.coverage(tile,box,rgba)],[16384,16384]);
  rgba.fill(0,0,256*64*4);
  assert.deepEqual([...api.coverage(tile,box,rgba)],[8192,16384]);
  assert.deepEqual([...api.coverage(tile,box)],[0,16384]);
});

test('An unavailable basemap or overpass keeps the previous pack and does not change acquisition dates',async()=>{
  const api=fixture({apiMonitor:{fetchJSON:async()=>{throw Error('HTTP 429');}},
    scenes:{forArea:async()=>null}});
  const old={image:{pass:'old',tiles:{}},topo:{blob:new Blob(['existing'])}};
  const area={bounds:box,tiles:[tile],points:[]}, options={scene:'winter',topo:true};
  const result=await api.save(area,options,old,new AbortController().signal,()=>{});
  assert.equal(result.image,old.image);
  assert.equal(result.topo,old.topo);
  assert.deepEqual([...result.failed],['topo','image']);
  await assert.rejects(api.save(area,options,old,AbortSignal.abort(),()=>{}));
});

test('Offline 3D uses saved child heights across zooms and leaves unpinned neighbours empty',async()=>{
  const pack={area:{z:11},tiles:{'1104/742':true}};
  const api=fixture({terrainData:{get:async(addr,signal,local)=>{
    assert.equal(local,pack);
    assert.equal(addr.x,1104);
    return {heights:new Float32Array(65536).fill(785)};
  }}});
  const grid=await api.height(tile,pack);
  assert.equal(grid[0],785);
  assert.ok(Number.isNaN(grid[128]));
  assert.equal(await api.height({...tile,x:554},pack),null);
});
