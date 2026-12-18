const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../dist/map-link.js','utf8');
function link(env={}) {
  return vm.runInNewContext(source+'\nmapLink',{URL,URLSearchParams,navigator:{onLine:true},
    location:{search:'',hash:''},...env});
}
test('Shared links carry the view without an invitation, page query, place label or device name',()=>{
  const api=link({
    location:{href:'https://example.org/map/?offline=secret#key=private',search:'?offline=secret'},
    glReady:false,relief:null,map:{getCenter:()=>({wrap:()=>({lat:46,lng:7})}),getZoom:()=>11},
    hour:1800000000,offset:2,place:['My location','personal data',45,361],currentModel:{id:'best_match'},
    active:new Set(['wind','exposure']),layer:'exposure',opacity:{wind:.4,exposure:.65},
    fullExposureDay:true,periods:{},$:()=>({value:'mono',getAttribute:()=> 'true'}),
  });
  const url=new URL(api.create());
  assert.equal(url.pathname,'/map/');
  assert.equal(url.search,'');
  assert.doesNotMatch(url.hash,/private|secret|key=|location|personal/);
  const view=api.parse(url.hash);
  assert.deepEqual([...view.center],[46,7]);
  assert.deepEqual([...view.pin].slice(2),[45,1]);
  assert.equal(view.params.get('layers'),'wind.40,exposure.65');
  assert.equal(view.params.get('day'),'1');
  assert.equal(view.params.get('t'),'1800007200');
});
test('Reject invalid view coordinates and zoom levels and ignore unrelated hashes',()=>{
  const {parse}=link();
  for (const hash of ['#key=abc','#map=0,0&z=2','#map=0,3&pin=8,190&z=9',
    '#map=86,3&pin=8,0&z=8','#map=NaN,3&pin=8,0&z=2','#map=0,0&pin=1,2&z=21'])
    assert.equal(parse(hash),undefined);
  for (const z of [18,19,20]) assert.equal(parse('#map=67.8,24.8&pin=67.8,24.8&z='+z).zoom,z);
});
