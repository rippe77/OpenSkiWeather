const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=name=>fs.readFileSync(__dirname+'/../dist/'+name+'.js','utf8');
const env={URLSearchParams,URL};
const data=vm.runInNewContext(source('ski-data')+'\n'+source('outdoor-data')+'\noutdoorData',env);
const plain=x=>JSON.parse(JSON.stringify(x));
const jobs=(keys,lat,lon,cc)=>data.plans(new Set(keys),data.region([lat,lon],cc).ids).map(j=>j.key);

test('Outdoor sources follow the visible region, independent of forecast and adjacent countries',()=>{
  const keys=data.names;
  assert.ok(jobs(keys,67.8,24.8,'FI').includes('pisteet'));
  assert.ok(!jobs(keys,69,21,'NO').includes('pisteet'));
  assert.ok(jobs(keys,69,21,'NO').includes('Skiløype'));
  assert.ok(jobs(keys,45.9,6.8,'FR').includes('refuges'));
  assert.ok(jobs(keys,46.6,11.4,'IT').includes('starts'));
  assert.ok(jobs(keys,46.8,8.6,'CH').includes('closure'));
  assert.ok(!jobs(keys,48.6,8.6,'DE').includes('closure'));
  assert.ok(jobs(keys,68.3,18.6,'SE').includes('se'));
  assert.ok(jobs(keys,50.1,-122.96,'CA').includes('historic'));
  assert.ok(!jobs(keys,51.18,-115.57,'CA').includes('bc'));
  assert.ok(jobs(keys,43.6,-110.9,'US').includes('usfs'));
  assert.ok(jobs(keys,43.6,142.9,'JP').includes('jp'));
  assert.equal(data.region([43.6,142.9],'JP').links.length,2);
  assert.equal(data.region([36.7,137.8],'JP').links.length,0);
  assert.deepEqual(plain(jobs(['hut'],0,0,'')),['places']);
  assert.deepEqual(plain(jobs([],46.6,11.4,'IT')),[]);
});

test('Outdoor points distinguish springs, potable supplies, huts, rejected coordinates and original websites',()=>{
  const point=(id,tags,lat=49)=>({type:'node',id,lat,lon:9,tags});
  const rows=data.parse({source:'osm',key:'places'},{elements:[
    point(1,{natural:'spring',name:'<b>Water</b>',website:'javascript:bad'}),
    point(2,{amenity:'drinking_water'}),
    point(3,{tourism:'alpine_hut',capacity:'8',website:'https://www.mountainbothies.org.uk.evil.com/bothies/bad/'}),
    point(4,{tourism:'alpine_hut'},100),
    point(5,{tourism:'wilderness_hut',website:'https://www.mountainbothies.org.uk/bothies/islands/test/'}),
    {type:'way',id:6,tags:{amenity:'shelter'},center:{lat:62,lon:8}}
  ]}).rows;
  assert.deepEqual(plain(rows.map(r=>r.k)),['spring','water','hut','cabin','shelter']);
  assert.equal(rows[0].label,'<b>Water</b>');
  assert.ok(rows[2].href.startsWith('https://www.openstreetmap.org/'));
  assert.match(rows[2].note,/capacity 8/);
  assert.match(rows[3].href,/mountainbothies/);
  assert.throws(()=>data.parse({source:'osm',key:'places'},{elements:[],remark:'Timeout'}));
});

test('Clipped relations connect matching ends but never jump between parts or over missing geometry',()=>{
  const way=(...indices)=>({type:'way',geometry:indices.map(lon=>lon==null?null:{lon,lat:50})});
  const elements=[{type:'relation',id:1,tags:{route:'hiking',ref:'E4'},members:[
    way(0,1),way(2,1),way(4,5,null,7,8),way(13,14)]}];
  const rows=data.parse({source:'osm',key:'routes'},{elements}).rows;
  assert.deepEqual(plain(rows.map(r=>r.line.map(p=>p[0]))),[[0,1,2],[4,5],[7,8],[13,14]]);
  assert.equal(new Set(rows.map(r=>r.id)).size,4);
  const f={id:'a',properties:{tyyppikoodi:4405,nimi_fi:'Levi'},
    geometry:{type:'MultiLineString',coordinates:[[[24,67],[24.1,67]],[[24.2,67],[24.3,67]]]}};
  assert.equal(data.parse({source:'fi',key:'reitit'},{features:[f]}).rows.length,2);
});

test('Regional attributes survive extraction. Swiss detours differ from closed ways, Italy needs a start and CC0',()=>{
  const geometry={type:'LineString',coordinates:[[8,47],[8.001,47]]};
  const results=['detour','closed_way'].map((type,featureId)=>({featureId,geometry,
    properties:{sperrungen_type:type,title_en:'Valley',duration_en:'Until further notice'},
    layerBodId:'ch.astra.wanderland-sperrungen_umleitungen'}));
  const ch=data.parse({source:'ch',key:'closure'},{results}).rows;
  assert.ok(ch[0].detour && !ch[1].detour);
  assert.match(ch[1].note,/Until further notice/);
  const start={Id:'x',LicenseInfo:{License:'CC0'},TagIds:['winter hiking'],
    GpsInfo:[{Gpstype:'startingpoint',Longitude:11,Latitude:46}]};
  const it=data.parse({source:'it',key:'starts'},{Items:[start,{...start,LicenseInfo:{}},{...start,GpsInfo:[]}]}).rows;
  assert.equal(it.length,1);
  assert.equal(it[0].k,'winter');
  const hut=data.parse({source:'huts',key:'refuges'},{features:[{id:378,
    geometry:{type:'Point',coordinates:[6.92459,45.90445]},properties:{type:{id:7},places:{valeur:8},
      info_comp:{eau:{nom:'Water',valeur:'No'}}}}]}).rows[0];
  assert.match(hut.note,/8 beds.*Water.*No/);
  assert.equal(hut.k,'cabin');
});

test('Regional snapshot data stays in bounds, is separately credited and never enters the app shell',()=>{
  for (const [source,b] of Object.entries(data.extracts)) {
    const path=data.request({source,key:source},b);
    const raw=JSON.parse(fs.readFileSync(__dirname+'/../dist/'+path));
    const {rows}=data.parse({source,key:source},raw);
    assert.ok(raw.license && rows.length>20);
    assert.equal(new Set(rows.map(r=>r.id)).size,raw.rows.length);
    assert.ok(!fs.readFileSync(__dirname+'/../dist/sw.js','utf8').includes(path));
    for (const r of rows) {
      assert.ok(r.line.every(([x,y])=>x>=b[0]&&x<=b[2]&&y>=b[1]&&y<=b[3]),r.id);
      if (source==='historic') assert.ok(r.line.length>1 && r.k==='historic');
    }
  }
});

test('Along the route measures offsets to the nearest segment and excludes GPX gaps',()=>{
  const {along}=vm.runInNewContext(source('route-analysis')+';routeAnalysis');
  const distance=([x,y],[a,b])=>Math.hypot(x-a,y-b)*111000;
  const point=(x,y)=>({line:[[x,y]]});
  const r=along([[[0,0],[.01,0]],[[.03,0],[.04,0]]],
    [point(.035,0),point(.02,0),point(.005,.0013),point(.007,.0015)],distance);
  assert.deepEqual(plain(r.map(s=>[Math.round(s.d),Math.round(s.gap)])),[[555,144],[1665,0]]);
});

function cache() {
  const records=new Map(), clock={now:1e11};
  const deviceStore={
    retention:180*864e5, outdoorIndex:async()=>[...records.values()],
    find:async k=>records.get(k),put:async (_,entry)=>records.set(entry.key,entry)
  };
  let calls=0, failed=false;
  const navigator={onLine:true};
  const apiMonitor={fetchJSON:async (url,signal,options,parse)=>{
    calls++;
    if (failed) throw Error('HTTP 429');
    const elements=[{type:'node',id:1,tags:{tourism:'alpine_hut'},lon:6.5,lat:45.8}];
    return parse(Response.json({elements}));
  }};
  const outdoor=vm.runInNewContext(source('outdoor-cache')+';outdoorCache',{
    outdoorData:data,Blob,AbortController,setTimeout,clearTimeout,deviceStore,apiMonitor,Date:{now:()=>clock.now},navigator
  });
  const load=(area,pack=null)=>outdoor.load(area,new Set(['hut']),[],new AbortController().signal,null,pack);
  return {outdoor,records,load,navigator,clock,calls:()=>calls,fail:()=>{failed=true;}};
}
test('Outdoor cache coalesces, reuses larger windows, falls back across a pan and expires independently of saved areas',async()=>{
  const {outdoor,records,load,navigator,clock,calls}=cache();
  const view=[6.4,45.75,6.7,45.92];
  const [a,b]=await Promise.all([load(view),load(view)]);
  assert.equal(calls(),1);
  assert.equal(records.size,1);
  assert.equal(a.files[0].key,b.files[0].key);
  await load([6.45,45.77,6.6,45.89]);
  assert.equal(calls(),1);
  navigator.onLine=false;
  clock.now+=8*864e5;
  assert.equal((await load(view)).stale,1);
  const pan=await load([6.5,45.75,6.9,45.92]);
  assert.equal(pan.missing,1);
  assert.equal(pan.files.length,1);
  const saved={files:a.files.map(f=>f.blob)};
  records.clear();
  assert.equal((await load(view,saved)).files[0].rows[0].k,'hut');
  clock.now+=180*864e5;
  assert.equal((await load(view)).files.length,0);
  assert.equal((await load(view,saved)).files.length,1);
  assert.equal(calls(),1);
  assert.equal(outdoor.usable({group:'closure',at:0},6*3600000),false);
  assert.equal(outdoor.usable({group:'routes',at:0},6*3600000),true);
  assert.deepEqual(plain(outdoor.windows([179,43,181,44])),[[179,43,180,44],[-180,43,-179,44]]);
});

test('Failed revalidation keeps old places visible and backs off. A saved area retains its file after disk eviction',async()=>{
  const {outdoor,records,load,clock,calls,fail}=cache();
  const view=[6.4,45.75,6.7,45.92];
  const signal=new AbortController().signal;
  const first=await outdoor.save(view,new Set(['hut']),{ids:[]},null,signal);
  assert.equal(first.incomplete,false);
  clock.now+=8*864e5;
  fail();
  const preview=[];
  const stale=await outdoor.load(view,new Set(['hut']),[],signal,files=>preview.push(files.length));
  assert.deepEqual(preview,[1]);
  assert.equal(stale.stale,1);
  assert.equal(stale.files[0].rows[0].k,'hut');
  await load(view);
  assert.equal(calls(),2);
  clock.now+=180*864e5;
  records.clear();
  const second=await outdoor.save(view,new Set(),{ids:[]},first,signal);
  assert.equal(second.incomplete,true);
  assert.equal(second.files.length,1);
  assert.equal(second.files[0],first.files[0]);
  assert.equal((await load(view,second)).files[0].rows[0].k,'hut');
});
