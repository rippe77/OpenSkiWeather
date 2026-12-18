const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file=>fs.readFileSync(__dirname+'/../dist/'+file,'utf8');
const {topo,regions} = vm.runInNewContext(
  ['local-maps.js','bulletins.js','topo-maps.js'].map(read).join('\n')+'\n;({topo:topoMaps,regions:regionalBulletins})',
  {URLSearchParams,AbortSignal,liveData:{products:{}},layerHelp:{tips:{}},
   liveCache:{directory:(_url,_provider,get)=>get()},apiMonitor:{fetchJSON:async url=>JSON.parse(read(url))}});
function tile(lat,lon,z) {
  return {z,x:Math.floor((lon+180)/360*2**z),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)};
}
const locations = [
  [67.798,24.81,['finland','mapant']],
  [69.575,20.13,['norway','noraster']],
  [46.012,7.785,['swiss','swissTopo','swisswinter']],
  [42.875,140.658,['japan']],
  [45.941,6.86,['france']],
  [47.15,10.245,['austria']],
  [46.548,11.765,['suedtirol']],
  [50.07,-122.96,['canada']],
  [40.59,-111.637,['usgs']],
  [42.69,.96,['spain']],
  [46.54,12.14,[]], // Cortina, inside the rectangle but outside the province
  [45.07,7.68,[]], // Italy, outside South Tyrol
  [63.411,13.078,[]], // Sweden, inside Norway's rectangle
];
function choices(lat,lon,z=15,span=0.01) {
  const view={getNorth:()=>lat+span,getSouth:()=>lat-span,getWest:()=>lon-span,getEast:()=>lon+span};
  return Array.from(topo.choices(z,[lat,lon],view,regions,'mono'),pair=>Array.from(pair));
}
test('Only maps for the current region appear, regardless of the pin or the previous provider',async()=>{
  await regions.setup();
  for (const [lat,lon,keys] of locations) {
    assert.deepEqual(choices(lat,lon),keys.map(key=>[key,false]),lat+' '+lon);
    for (const id of keys) {
      const url = new URL(topo.address(id,tile(lat,lon,15)));
      assert.equal(url.protocol,'https:');
      assert.ok(topo.get(id).credit.includes('https://'));
      assert.throws(()=>topo.address(id,tile(-15,155,15)));
    }
  }
  assert.deepEqual(choices(67.798,24.81,10),[['finland',true],['mapant',false]]);
  assert.deepEqual(choices(67.798,24.81,6),[]);
  assert.deepEqual(choices(46.0,6.94,12,.06).map(([id])=>id).sort(),['france','swiss','swissTopo','swisswinter'].sort());
});
test('Zoom, style, row order and projected WMS bounds match the published grids',()=>{
  const p={z:15,y:7890,x:18642};
  for (const [z,layer] of [[11,'250k'],[12,'100k'],[13,'50k'],[14,'50k'],[15,'peruskartta_painovari'],[16,'peruskartta_painovari']]) {
    const uri=new URL(topo.address('finland',tile(67.798,24.81,z)));
    assert.equal(uri.searchParams.get('LAYER'),'paituli:mml_'+layer+'_2025');
    assert.equal(uri.searchParams.get('TILEMATRIX'),'EPSG:900913:'+z);
  }
  assert.match(topo.address('mapant',p),/z=15&y=7890&x=18642$/);
  assert.match(topo.address('norway',tile(69.575,20.13,13)),/topo\/default\/webmercator\/13\/1861\/4554.png$/);
  assert.match(topo.address('japan',tile(42.875,140.658,14)),/std\/14\/14593\/6028.png$/);
  assert.match(topo.address('swisswinter',tile(46.012,7.785,15)),/farbe-winter\/default\/current\/3857\/15\/17092\/11656.jpeg$/);
  const ca=new URL(topo.address('canada',tile(50.07,-122.96,14)));
  assert.equal(ca.searchParams.get('BBOX'),'-13690177.514,6457400.150,-13687731.529,6459846.134');
  assert.equal(ca.searchParams.get('SRS'),'EPSG:3857');
});
test('Invalid provider names, coordinates and unsupported zooms cannot produce tile URLs',()=>{
  const p=tile(67.79,24.81,15);
  for (const id of ['__proto__','constructor','https://invalid.test','unknown']) assert.throws(()=>topo.address(id,p));
  for (const x of [NaN,-1,'1',32768,0.5]) assert.throws(()=>topo.address('opentopo',{...p,x}));
  assert.throws(()=>topo.address('finland',tile(67.79,24.81,10)));
  assert.throws(()=>topo.address('opentopo',tile(0,0,18)));
  assert.match(topo.address('opentopo',tile(-40,172,13)),/^https:\/\/a.tile.opentopomap.org\//);
});
