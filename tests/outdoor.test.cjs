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
  assert.match(hut.note,/8 beds/);
  assert.deepEqual(plain(hut.attributes),[['Water','No']]);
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
      assert.ok(data.lineFor(r).every(([x,y])=>x>=b[0]&&x<=b[2]&&y>=b[1]&&y<=b[3]),r.id);
      if (source==='fisled') assert.ok(data.lineFor(r).length>1 && r.k==='sled');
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

test('Marked routes start with pistes, including shared Nordic and MTB ways. Minor paths stay local',()=>{
  const ski=vm.runInNewContext(source('ski-data')+';skiData');
  for (const k of data.routes) assert.equal(data.layers[k][3],k==='path'?14:ski.minZoom);
  assert.equal(ski.minZoom,10);
  const elements=[{type:'way',id:10,tags:{'piste:type':'nordic','mtb:scale':'0',
    'piste:name':'Test trail','piste:difficulty':'easy','piste:grooming':'classic+skating','piste:lit':'no',lit:'yes'},
    geometry:[{lon:27,lat:67},{lon:27.002,lat:67}]}];
  const both=data.parse({source:'osm',key:'routes'},{elements}).rows;
  assert.deepEqual(plain(both.map(f=>f.k)),['nordic','mtb']);
  assert.notEqual(both[0].id,both[1].id);
  assert.match(both[0].note,/easy.*classic\+skating.*lit no/);
  const [job]=data.plans(new Set(['nordic']),['fi']);
  const query=new URL(data.request(job,[27,66.8,27.5,67.1])).searchParams.get('data');
  assert.match(query,/nordic/);
  assert.doesNotMatch(query,/hiking|mtb:scale/);
  assert.equal(data.parse(job,{elements}).rows.length,1);
});

test('Outdoor names and descriptions retain both languages and present only mapped amenities',()=>{
  const elements=[{type:'node',id:1,lat:60,lon:24,tags:{tourism:'chalet','name:fi':'Mökki','name:en':'Cabin',
    'description:fi':'Vain talvella.','description:en':'Winter only.',beds:'4',toilets:'no',heating:'wood_stove'}},
    {type:'node',id:2,lat:46,lon:7,tags:{tourism:'alpine_hut',name:'Refuge',description:'En montagne',
      'description:en':'In the mountains',winter_room:'yes',reservation:'required',fee:'yes'}}];
  const [cabin,hut]=data.parse({source:'osm',key:'places'},{elements}).rows;
  assert.equal(cabin.k,'chalet');
  assert.equal(cabin.label,'Mökki');
  assert.equal(cabin.englishName,'Cabin');
  assert.equal(cabin.lang,'fi');
  assert.equal(cabin.description,'Vain talvella.');
  assert.equal(cabin.english,'Winter only.');
  assert.deepEqual(plain(cabin.attributes),[['Beds','4'],['Heating','wood stove'],['Toilets','no']]);
  assert.equal(hut.description,'En montagne');
  assert.equal(hut.english,'In the mountains');
  assert.deepEqual(plain(hut.attributes),[['Winter room','yes'],['Reservation','required'],['Fee','yes']]);
});

test('Regional huts keep native notes and structured equipment, including unknowns and zero values',()=>{
  const geometry={type:'Point',coordinates:[6.5,45.9]};
  const job={source:'huts',key:'refuges'};
  assert.equal(new URL(data.request(job,[6,45,7,46])).searchParams.get('detail'),'complet');
  const [hut]=data.parse(job,{features:[{id:12,geometry,properties:{nom:'Exemple',type:{id:7,valeur:'cabane non gardée'},
    remarque:{valeur:'La nuit.'},acces:{valeur:'À pied.'},info_comp:{
      poele:{nom:'Poêle',valeur:'Oui'},eau:{nom:'Eau à proximité',valeur:'Inconnu'},places_matelas:{nom:'Places sur Matelas',valeur:0}
    }}}]}).rows;
  assert.equal(hut.description,'La nuit.\nÀ pied.');
  assert.equal(hut.nativeType,'cabane non gardée');
  assert.equal(hut.englishType,'Unstaffed hut');
  assert.deepEqual(plain(hut.attributes),[['Stove','Yes'],['Nearby water','Unknown'],['Mattress places','0']]);
  const [fi]=data.parse({source:'fi',key:'pisteet'},{features:[{id:'a',geometry,properties:{tyyppikoodi:301,id:1234,
    tyyppi_nimi_fi:'Laavu',tyyppi_nimi_en:'Lean-to',lisatieto_fi:'Polun varrella'}}]}).rows;
  assert.equal(fi.description,'Polun varrella');
  assert.equal(fi.lipas,1234);
  assert.equal(fi.englishType,'Lean-to');
  for (const source of ['se','jp']) {
    const raw=JSON.parse(fs.readFileSync(__dirname+'/../dist/outdoor-'+source+'.json'));
    const rows=data.parse({source,key:source},raw).rows;
    assert.ok(rows.some(f=>f.english && f.description && f.label!==f.englishName));
    assert.ok(rows.some(f=>f.note.includes('capacity')));
  }
});

test('Site facts preserve zero and translations respect UTF-8 limits even for Japanese notes',()=>{
  const api=vm.runInNewContext(source('feature-info')+';featureInfo',{TextEncoder});
  assert.deepEqual(plain(api.facts({properties:{'route-length-km':7,'lit-route-length-km':0,
    'ski-track-traditional?':true,'free-use?':false,'toilet?':null}})),
    [['Network / route','7 km'],['Lit','0 km'],['Classic','Yes'],['Free access','No']]);
  const text='山小屋の説明'.repeat(65)+'🏔'.repeat(50);
  const parts=api.segments(text);
  assert.equal(parts.join(''),text);
  for (const p of parts) assert.ok(Buffer.byteLength(p)<=500 && p.isWellFormed());
});

test('Earlier Outdoor files stay visible offline, then refresh to fetch newly supported fields',async()=>{
  const {records,load,navigator,calls}=cache();
  const bounds=[6,45,7,46], key='outdoor/1/places/'+bounds;
  const old={key,bounds,group:'places',source:'osm',at:1e11};
  const blob=new Blob([JSON.stringify({...old,rows:[{label:'Saved hut',note:'Old text'}]})]);
  records.set(key,{...old,blob});
  navigator.onLine=false;
  assert.equal((await load(bounds)).files[0].rows[0].note,'Old text');
  assert.equal(calls(),0);
  navigator.onLine=true;
  const updated=await load(bounds);
  assert.equal(updated.files[0].schema,2);
  await load(bounds);
  assert.equal(calls(),1);
  assert.equal((await load(bounds,{files:[blob]})).files[0].rows[0].note,'Old text');
});

test('A combined route window can supply Nordic skiing. Nordic alone is partial for other activities',async()=>{
  const {outdoor,calls}=cache();
  const view=[27.1,67,27.2,67.1];
  const pack=group=>({files:[new Blob([JSON.stringify({key:group,at:1e11,schema:2,group,bounds:view,rows:[]})])]});
  const load=(group,keys)=>outdoor.load(view,new Set(keys),[],new AbortController().signal,null,pack(group));
  const result=await load('routes',['nordic']);
  assert.equal(result.files.length,1);
  assert.equal(result.missing,0);
  const partly=await load('nordic',['nordic','hike']);
  assert.equal(partly.files.length,1);
  assert.equal(partly.missing,1);
  assert.equal((await load('nordic',['hike'])).files.length,0);
  assert.equal(calls(),0);
});

test('Finnish huts use one existing layer and distinguish mixed huts from availability or fee tags',()=>{
  const keys=['cabin'];
  assert.ok(jobs(keys,67.02,27.15,'FI').includes('fihuts'));
  assert.ok(!jobs(keys,68.3,18.6,'SE').includes('fihuts'));
  assert.ok(!jobs(['shelter'],67.02,27.15,'FI').includes('fihuts'));
  const kind=(label,extra={})=>data.finnishHut({label,source:'osm',k:'cabin',...extra})?.englishType;
  assert.equal(kind('Karhunjuomalampi päivätupa'),'Day hut');
  assert.equal(kind('Stugan ödestuga'),'Open wilderness hut');
  assert.equal(kind('Varaus- ja autiotupa'),'Open wilderness hut / Reservable hut');
  assert.equal(kind('Autio- ja varaustuvat'),'Open wilderness hut / Reservable hut');
  assert.equal(kind('Maja varaustupa',{englishName:'Rental hut'}),'Reservable hut');
  assert.equal(kind('Vuokrakämppä',{k:'chalet'}),'Rental hut');
  assert.equal(kind('Päivätupa',{k:'shelter',source:'fi'}),'Day hut');
  assert.equal(kind('Maja',{attributes:[['Fee','yes']]}),undefined);
  assert.equal(kind('Autiotupa',{k:'fire'}),undefined);
});

test('National extract survives lost providers and keeps live OSM IDs, original names and amenity details',()=>{
  const job={source:'fihuts',key:'fihuts'};
  const raw=JSON.parse(fs.readFileSync(__dirname+'/../dist/'+data.request(job,[])));
  const {rows}=data.parse(job,raw);
  assert.ok(rows.every(f=>f.k==='cabin' && f.source==='osm' && f.edition===raw.date));
  assert.ok(rows.some(f=>f.label==='Huttujärvi vuokratupa'));
  assert.ok(rows.some(f=>f.label==='Huttuloma autiotupa'));
  assert.ok(rows.some(f=>f.label==='Karhunjuomalampi päivätupa'));
  const hut=rows.find(f=>f.label==='Sioskuru varaustupa');
  assert.match(hut.englishName,/Reservable/);
  assert.equal(new Map(hut.attributes).get('Reservation'),'required');
  const live=data.parse({source:'osm',key:'places'},{elements:raw.rows.filter(r=>r.tags.name===hut.label)});
  assert.equal(hut.id,live.rows[0].id);
  assert.equal(hut.href,live.rows[0].href);
  assert.ok(!raw.rows.some(r=>r.tags.phone || r.tags.email || r.tags['contact:phone']));
  assert.throws(()=>data.parse(job,{date:raw.date,rows:[]}));
  assert.throws(()=>data.parse(job,{date:'invalid',rows:raw.rows}));
});

test('Snowmobile requests are opt-in, separate from ski tracks and include route member access tags',()=>{
  assert.equal(data.layers.sled[3],data.layers.nordic[3]);
  assert.deepEqual(plain(jobs(['sled'],67,27,'FI')),['sled','fisled']);
  assert.deepEqual(plain(jobs(['sled'],67.9,20.3,'SE')),['sled']);
  assert.deepEqual(plain(jobs(['sled'],47,-72,'CA')),['sled']);
  assert.deepEqual(plain(jobs(['nordic'],67,27,'FI')),['nordic','reitit']);
  const q=new URL(data.request({source:'osm',key:'sled'},[19,67,20,68])).searchParams.get('data');
  for (const fragment of ['rel["route"="snowmobile"]','way(r.sled)','way["snowmobile"]','out geom(67,19,68,20)'])
    assert.ok(q.includes(fragment));
  assert.doesNotMatch(q,/hiking|nordic/);
});

test('Snowmobile routes preserve names and split at denied, fee and ice sections without duplicate ways',()=>{
  const way=(id,tags={})=>({id,type:'way',tags,geometry:[{lon:id,lat:50},{lon:id+1,lat:50}]});
  const route=(id,refs,tags={})=>({type:'relation',id,tags:{route:'snowmobile',name:'Ridge',...tags},
    members:refs.map(ref=>({type:'way',ref}))});
  const elements=[route(50,[1,2,3,4,5,6,7]),way(1),way(2),way(3,{snowmobile:'no'}),
    way(4,{toll:'snowmobile'}),way(5,{ice_road:'yes','snowmobile:conditional':'no @ (Apr-Nov)'}),
    way(6,{access:'private'}),way(7),way(8,{snowmobile:'yes',highway:'residential'}),
    way(9,{snowmobile:'permissive',highway:'track','snowmobile:name':'Side trail'}),
    way(10,{snowmobile:'designated',charge:'0'}),way(11,{snowmobile:'permit'}),
    way(12,{snowmobile:'private'}),way(13,{snowmobile:'yes',highway:'track'}),
    route(51,[13],{access:'private'}),way(14,{route:'snowmobile',state:'proposed'})];
  const rows=data.parse({source:'osm',key:'sled'},{elements}).rows;
  assert.deepEqual(plain(rows.map(r=>r.sled)),['route','permit','ice','route','trail','route','permit']);
  assert.deepEqual(plain(rows.map(r=>r.line.map(p=>p[0]))),[[1,2,3],[4,5],[5,6],[7,8],[9,10],[10,11],[11,12]]);
  assert.ok(rows.slice(0,4).every(r=>r.label==='Ridge' && r.href.endsWith('/relation/50')));
  assert.equal(rows[4].label,'Side trail');
  assert.ok(rows[2].attributes.some(([k,v])=>k.includes('conditional') && v.includes('Apr-Nov')));
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
});

test('Finland keeps official routes separate from other snowmobile trails and decodes each line on demand',()=>{
  const job={source:'fisled',key:'fisled'}, raw=JSON.parse(fs.readFileSync(__dirname+'/../dist/outdoor-fisled.json'));
  const {rows}=data.parse(job,raw);
  assert.match(raw.license,/LIPAS.*CC BY 4.0/);
  assert.ok(rows.every(r=>r.k==='sled' && !r.line && r.source==='fi' && r.href.endsWith('/'+r.lipas)));
  assert.ok(rows.filter(r=>r.sled==='route' && r.nativeType==='Moottorikelkkareitti').length>800);
  assert.ok(rows.filter(r=>r.nativeType==='Moottorikelkkaura').length>1500);
  assert.ok(rows.some(r=>r.sled==='ice' && r.label.includes('jääreitti')));
  assert.ok(rows.some(r=>r.sled==='permit' && r.description.includes('Maksullinen kelkkaura')));
  assert.ok(rows.some(r=>r.label.includes('Jääsjärvi') && r.sled!=='ice'));
  assert.ok(rows.some(r=>r.description.includes('ei tarvitse ostaa') && r.sled!=='permit'));
  const trail=rows.find(r=>r.label.includes('Kiimaselän'));
  const line=data.lineFor(trail);
  assert.ok(line.length>1);
  assert.equal(line,data.lineFor(trail));
  assert.equal(trail.line,undefined);
  assert.throws(()=>data.parse(job,{date:raw.date,rows:[]}));
  assert.throws(()=>data.parse(job,{date:raw.date,rows:[['bad',9,4402]]}));
});

test('Saving all Outdoor groups with no visible layer keeps them available without enabling them',async()=>{
  const {outdoor,records,load,navigator,calls}=cache();
  const view=[6.4,45.75,6.7,45.92];
  const pack=await outdoor.save(view,new Set(),{ids:[]},null,new AbortController().signal,true);
  assert.deepEqual([...pack.selection],[]);
  assert.deepEqual([...records.values()].map(row=>row.group).sort(),['access','path','places','routes','sled']);
  const before=calls();
  navigator.onLine=false;
  records.clear();
  assert.equal((await load(view,pack)).files[0].rows[0].k,'hut');
  assert.equal(calls(),before);
});
