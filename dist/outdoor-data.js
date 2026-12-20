'use strict';
// Each row is one point or one contiguous line. A route relation or a LIPAS
// network can contain branches, gaps and links to other routes.
const outdoorData = (() => {
  // Display name, map glyph, colour, minimum zoom (Leaflet scale).
  const layers = {
    hike:['Hiking routes','◆','#e58b1f',skiData.minZoom],
    path:['Trails','┈','#86513d',14],
    winter:['Winter hiking','✳︎','#dc519a',skiData.minZoom],
    shoe:['Snowshoe','❄︎','#6266c8',skiData.minZoom],
    nordic:['Cross-country skiing','≋','#1382bc',skiData.minZoom],
    sled:['Snowmobile routes','S','#5d4bdf',skiData.minZoom],
    mtb:['Mountain biking','◇','#219060',skiData.minZoom],
    ferrata:['Via ferrata','⋀','#c3432c',skiData.minZoom],
    closure:['Closures & detours','!','#cd213d',skiData.minZoom],
    historic:['Historic trails','◇','#81525b',skiData.minZoom],
    hut:['Mountain huts','⌂','#c64b39',11],
    cabin:['Wilderness huts','⌂','#965030',11],
    chalet:['Chalets & cabins','⌂','#89613c',11],
    shelter:['Shelters','△','#71502e',11],
    camp:['Campsites','⛺︎','#387544',11],
    fire:['Fireplaces','♨','#be5723',11],
    water:['Drinking water','●','#106cac',11],
    spring:['Springs','≈','#006978',11],
    peak:['Peaks','▲','#503866',11],
    pass:['Mountain passes','⋁','#705380',11],
    view:['Viewpoints','◉','#305786',11],
    start:['Trailheads & parking','P','#294988',14],
    bridge:['Bridges & fords','↔','#324855',14],
  };
  const names = Object.keys(layers);
  const routes = names.slice(0,names.indexOf('hut'));
  const places = names.slice(routes.length,names.indexOf('start')), access = ['start','bridge'];
  const osmRoutes = routes.filter(k => !['path','closure','historic','sled'].includes(k));
  const sources = {
    osm:['© OpenStreetMap contributors · ODbL','https://www.openstreetmap.org/copyright'],
    fisled:['LIPAS · Finland snowmobile routes · CC BY 4.0','https://api.lipas.fi/'],
    fihuts:['© OpenStreetMap contributors · Finland huts · ODbL','https://www.openstreetmap.org/copyright'],
    fi:['LIPAS · University of Jyväskylä · CC BY 4.0','https://api.lipas.fi/'],
    no:['Kartverket · Turrutebasen · CC BY 4.0','https://kartkatalog.geonorge.no/metadata/turrutebasen/d1422d17-6d95-4ef1-96ab-8af31744dd63'],
    huts:['Refuges.info · CC BY-SA 2.0','https://www.refuges.info/'],
    ch:['swisstopo · FEDRO · Swiss Hiking Federation & cantons','https://map.geo.admin.ch/'],
    us:['USDA Forest Service · National Forest System Trails','https://data.fs.usda.gov/geodata/edw/datasets.php'],
    bc:['Province of British Columbia · Open Government Licence – BC','https://catalogue.data.gov.bc.ca/dataset/recreation-sites-subset-information-purposes-only'],
    historic:['Province of British Columbia · Open Government Licence – BC','https://catalogue.data.gov.bc.ca/dataset/historic-trails-of-british-columbia'],
    se:['Wikidata · CC0','https://www.wikidata.org/'],
    jp:['Wikidata · CC0','https://www.wikidata.org/'],
    it:['Open Data Hub · LTS · CC0','https://tourism.api.opendatahub.com/'],
  };
  // Lazy regional files. Their publication date is independent of the cache age.
  const extracts={fisled:[19,59,32,71],fihuts:[19,59,32,71],bc:[-140,47,-113,61],historic:[-140,47,-113,61],se:[10,55,25,70],jp:[122,24,147,46]};
  const valid = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    Math.abs(p[0])<=180 && Math.abs(p[1])<=90;
  const text = v => typeof v==='string' || Number.isFinite(v) ? String(v).trim().slice(0,1000) : '';
  const join = (...items) => items.map(text).filter(Boolean).join(' · ');
  const prose=v=>typeof v==='string' ? v.trim().slice(0,6000) : '';
  const refugeNames={
    'Eau à moins de 100m':'Water within 100 m','Eau à proximité':'Nearby water',
    'Eau gratuite en libre accès':'Free water access','Poêle':'Stove','Cheminée':'Fireplace',
    'Couvertures':'Blankets','Latrines':'Toilet','Manque un mur':'Missing wall',
    'Places sur Matelas':'Mattress places','Forêt à proximité':'Nearby forest',
    'Forêt à moins de 100m':'Forest within 100 m'
  };
  function equipment(p) {
    const rows=[];
    for (const [k,v] of Object.entries(p.info_comp||{})) {
      if (k==='places' && p.places?.valeur!=null) continue;
      const name=text(v?.nom), value=text(v?.valeur);
      if (!name || !value) continue;
      const label=Object.hasOwn(refugeNames,name) ? refugeNames[name] : name;
      const translation=({Oui:'Yes',Non:'No',Inconnu:'Unknown'})[value];
      rows.push([label,typeof translation==='string'?translation:value]);
    }
    return rows;
  }
  const fields=[
    'access','access:conditional','opening_hours','opening_hours:seasonal','seasonal','winter_room',
    'reservation','fee','charge','beds','capacity:beds','capacity:pitches','capacity:tents','capacity:winter_room',
    'mattress','blankets','heating','fireplace','stove','wood_provided','kitchen','cooking','gas','drinking_water',
    'toilets','shower','hot_water','sauna','power_supply','electricity','internet_access','mobile_phone:reception',
    'wheelchair','pets','dog','lockable','tents','cabins','caravans','bench','bin','picnic_table','openfire',
    'surface','trail_visibility','sac_scale','mtb:scale','network','osmc:symbol','operator'
  ];
  function attributes(t) {
    const rows=[];
    for (const key of fields) {
      const value=text(t[key]);
      if (!value) continue;
      const field=key.replaceAll('_',' ').replaceAll(':',' · ');
      rows.push([field[0].toUpperCase()+field.slice(1),value.replaceAll('_',' ')]);
    }
    return rows.length ? rows : undefined;
  }
  function region([lat,lon], country) {
    const within = (w,s,e,n) => lon>=w && lon<=e && lat>=s && lat<=n;
    const ids = [], links = [];
    if (country==='FI') {
      ids.push('fi');
      links.push(['Luontoon.fi · Huts','https://www.luontoon.fi/fi/lajit/retkeily-ja-ulkoilu/kartta?filter=cottage']);
    }
    if (country==='NO') ids.push('no');
    if (country==='CH' || country==='LI' || within(9.47,47.05,9.64,47.26)) ids.push('ch');
    if (country==='US') ids.push('us');
    if (country==='IT' && within(10.36,46.2,12.5,47.11)) ids.push('it');
    if (within(4.5,43.5,16.9,48) || within(-2.2,42,3.3,43.5)) ids.push('huts');
    if (country==='SE' || country==='JP') ids.push(country.toLowerCase());
    if (country==='SE') links.push(['STF trails','https://www.svenskaturistforeningen.se/guider-tips/leder/'],
      ['STF huts','https://www.svenskaturistforeningen.se/boende/fjallstuga/']);
    if (country==='GB' && lat>54.6) links.push(['Mountain Bothies Association','https://www.mountainbothies.org.uk/bothies/']);
    const rockyBorder=lat>=54 ? -120 : -114.1-Math.max(0,lat-49.6)*1.32;
    if (country==='CA' && within(-139.1,48.2,rockyBorder,60)) {
      ids.push('bc','historic');
      links.push(['Recreation Sites and Trails BC',
      'https://catalogue.data.gov.bc.ca/dataset/recreation-sites-and-trails-rstbc-recreational-trails']);
    }
    if (country==='JP' && within(142.5,43.15,143.5,43.95)) links.push(['Daisetsuzan trails & closures',
      'https://www.daisetsuzan.or.jp/info/hiking/'],['Emergency huts','https://www.daisetsuzan.or.jp/info/hiking/shelter/']);
    return {ids,links};
  }
  // Request related features together. Avoid unbounded path/parking queries
  // on wide views. A bounding box is the only location data sent.
  function plans(selection,regionIds) {
    const jobs = [];
    function add(source,key,keys) {
      if ((source==='osm' || regionIds.includes(source)) && keys.some(k=>selection.has(k)))
        jobs.push({source,key});
    }
    add('osm','places',places);
    add('osm','sled',['sled']);
    if (regionIds.includes('fi') && selection.has('sled')) jobs.push({source:'fisled',key:'fisled'});
    // A wide ski view should not have to download an entire hiking/MTB network.
    const onlyNordic=selection.has('nordic') && !osmRoutes.some(k=>k!=='nordic' && selection.has(k));
    add('osm',onlyNordic?'nordic':'routes',osmRoutes);
    add('osm','access',access);
    add('osm','path',['path']);
    // Load the small national file independently of live Overpass and WFS.
    if (regionIds.includes('fi') && selection.has('cabin')) jobs.push({source:'fihuts',key:'fihuts'});
    add('fi','pisteet',['hut','shelter','cabin','camp','fire']);
    add('fi','reitit',['hike','nordic','mtb']);
    add('huts','refuges',['hut','cabin','shelter','water','spring']);
    add('no','Fotrute',['hike']);
    add('no','Skiløype',['nordic']);
    add('us','usfs',['hike']);
    add('bc','bc',['camp']);
    add('historic','historic',['historic']);
    for (const cc of ['se','jp']) add(cc,cc,['hut']);
    add('it','starts',['hike','winter','start']);
    for (const k of ['hike','winter','shoe','closure']) add('ch',k,[k]);
    return jobs;
  }
  const swiss = {hike:'ch.swisstopo.swisstlm3d-wanderwege',winter:'ch.astra.winterwanderwege',
    shoe:'ch.astra.schneeschuhwanderwege',closure:'ch.astra.wanderland-sperrungen_umleitungen'};
  function request({source,key},box) {
    if (Object.hasOwn(extracts,source)) return 'outdoor-'+source+'.json';
    const [w,s,e,n]=box, bbox=[s,w,n,e].join(',');
    const url = (root,params) => root+'?'+new URLSearchParams(params);
    if (source==='osm') {
      const byType = {
        places:'nwr["tourism"~"^(alpine_hut|wilderness_hut|chalet|camp_site|viewpoint)$"];nwr["amenity"~"^(shelter|drinking_water|bbq)$"];nwr["natural"~"^(peak|spring|saddle)$"];node["mountain_pass"="yes"];nwr["leisure"="firepit"];',
        access:'nwr["amenity"="parking"];nwr["highway"="trailhead"];nwr["ford"];way["bridge"]["highway"~"^(track|path|footway|bridleway|cycleway|steps)$"];',
        sled:'.sled;way(r.sled);way["route"="snowmobile"];way["snowmobile"];way["highway"="snowmobile"];way["piste:type"="snowmobile"];',
        nordic:'rel["piste:type"="nordic"];rel["route"="ski"]["ski"="nordic"];way["piste:type"="nordic"];',
        routes:'rel["piste:type"="nordic"];rel["route"~"^(hiking|foot|mtb|snowshoe|ski|piste|winter_hiking)$"];way["piste:type"~"^(nordic|hike|snowshoe)$"];way["highway"="via_ferrata"];way["mtb:scale"];',
        path:'way["highway"~"^(path|footway|bridleway|steps)$"]["area"!="yes"];',
      };
      const prefix=key==='sled'?'rel["route"="snowmobile"]->.sled;':'';
      const output=key==='places'||key==='access' ? 'center' : 'geom('+bbox+')';
      return url('https://overpass.openstreetmap.fr/api/interpreter',
        {data:'[out:json][timeout:22][bbox:'+bbox+'];'+prefix+'('+byType[key]+');out '+output+' 12000;'});
    }
    if (source==='fi') {
      const points=key==='pisteet', codes=points?'301,302,304,202,206':'4402,4404,4405,4411';
      return url('https://lipas.fi/geoserver/lipas/ows',{
        service:'WFS',version:'1.0.0',request:'GetFeature',typeName:'lipas:lipas_kaikki_'+key,
        CQL_FILTER:"tyyppikoodi IN ("+codes+") AND BBOX(the_geom,"+box+",'EPSG:4326')",
        propertyName:'the_geom,id,kunta_nimi_fi,tyyppikoodi,nimi_fi,lisatieto_fi,tyyppi_nimi_en,tyyppi_nimi_fi'+(points?'':',reitti_nimi_fi'),
        outputFormat:'application/json',srsName:'EPSG:4326',maxFeatures:5000});
    }
    if (source==='no') {
      const crs='urn:ogc:def:crs:EPSG::4326';
      return url('https://wfs.geonorge.no/skwms1/wfs.turogfriluftsruter',{
        service:'WFS',request:'GetFeature',version:'2.0.0',typenames:'app:'+key,bbox:bbox+','+crs,srsName:crs,count:2000});
    }
    if (source==='huts') return url('https://www.refuges.info/api/bbox',{bbox:box,format:'geojson',detail:'complet'});
    if (source==='ch') return url('https://api3.geo.admin.ch/rest/services/ech/MapServer/identify',{
      geometryType:'esriGeometryEnvelope',geometry:box,imageDisplay:'800,600,96',mapExtent:box,layers:'all:'+swiss[key],
      returnGeometry:true,sr:4326,lang:'en',tolerance:0,geometryFormat:'geojson'});
    if (source==='us') return url('https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_TrailNFSPublish_01/MapServer/0/query',{
      geometry:box,geometryType:'esriGeometryEnvelope',spatialRel:'esriSpatialRelIntersects',inSR:4326,outSR:4326,
      outFields:'objectid,trail_name,trail_type,trail_class,trail_surface',resultRecordCount:1000,f:'geojson'});
    if (source==='it') return url('https://tourism.api.opendatahub.com/v1/ODHActivityPoi',{
      latitude:(s+n)/2,longitude:(w+e)/2,radius:Math.ceil(Math.hypot((e-w)*.7,n-s)*56000),
      pagesize:200,tagfilter:'hiking',source:'lts',removenullvalues:true});
    throw Error('Unknown Outdoor source');
  }

  const sledStyles={
    route:['Designated route','#5d4bdf'],
    trail:['Trail or access','#ba3b91'],
    permit:['Permit or fee','#d45b12'],
    ice:['Ice crossing','#008b9b'],
  };
  const sledFields=['snowmobile','snowmobile:conditional','access','access:conditional','seasonal',
    'opening_hours','toll','toll:snowmobile','fee','charge','ice_road','winter_road','operator','surface'];
  const blocked=t=>['no','private','use_sidepath','agricultural','forestry','proposed'].includes(t.snowmobile) ||
    t.area==='yes' || t.state==='proposed' || t.disused==='yes' || t.abandoned==='yes' || ['construction','proposed'].includes(t.highway) ||
    (['private','no'].includes(t.access) || ['private','no'].includes(t.motor_vehicle)) &&
      !['designated','yes','permissive','official','permit'].includes(t.snowmobile);
  function sledStyle(t,signed) {
    if (t.ice_road==='yes' || t.ice_road==='designated' || t.surface==='ice') return 'ice';
    const charge=t.charge && !/^(?:no|0(?:[.,]0+)?(?: |$))/.test(t.charge);
    if (charge || ['permit','customers','members'].includes(t.snowmobile) || t.access==='permit' ||
        ['yes','snowmobile'].includes(t.toll) || t['toll:snowmobile']==='yes' || t.fee==='yes') return 'permit';
    if (t.snowmobile==='permissive') return 'trail';
    return signed || ['designated','official'].includes(t.snowmobile) ? 'route':'trail';
  }
  // Only explicit statements in the Finnish record count. A place name
  // like Jääsjärvi or a note about not needing a permit is insufficient.
  function lipasSled(code,label,description) {
    const route=code===4421, attributes=[];
    const ice=/(?:^|[ (])jää(?:reitti|ura|yhteys|osuus)\b/im.test(label+'\n'+description) ||
      /kulkee talvisin jäätä pitkin/i.test(description);
    const fee=/(?:^|[.\n]\s*)maksullinen (?:moottori)?kelkkaura\b|reitti on maksullinen|ilman uralupaa ajaminen kielletty/i.test(description);
    if (fee) attributes.push(['Access','Permit or fee reported']);
    if (ice) attributes.push(['Terrain','Includes ice crossing']);
    if (/ura on suljettuna/i.test(description)) attributes.push(['Source notice','Closure mentioned. Verify current status.']);
    return {sled:ice?'ice':fee?'permit':route?'route':'trail',
      nativeType:route?'Moottorikelkkareitti':'Moottorikelkkaura',
      englishType:route?'Official snowmobile route':'Snowmobile trail',
      attributes:attributes.length ? attributes:undefined};
  }
  // Preserve membership order, names and refs. Break the line at a denied
  // way or a change of access or ice tags, even within a signed route.
  function snowmobileWays(elements) {
    const ways=new Map(), members=new Set(), output=[];
    for (const w of elements) if (w.type==='way' && Number.isSafeInteger(w.id)) ways.set(w.id,w);
    for (const rel of elements) {
      if (rel.type!=='relation' || rel.tags?.route!=='snowmobile' || !Number.isSafeInteger(rel.id)) continue;
      let group;
      for (const [index,member] of (rel.members||[]).entries()) {
        if (member.type!=='way') continue;
        members.add(member.ref);
        const way=ways.get(member.ref);
        if (!way || blocked(rel.tags) || blocked(way.tags||{})) { group=null; continue; }
        const t={...rel.tags};
        for (const key of sledFields) if (way.tags?.[key]) t[key]=way.tags[key];
        const style=sledStyle(t,true), signature=JSON.stringify([style,...sledFields.map(k=>t[k])]);
        if (group?.signature!==signature) {
          group={...rel,tags:t,style,signature,part:index+1,members:[]};
          output.push(group);
        }
        group.members.push(way);
      }
    }
    for (const w of ways.values()) {
      const t=w.tags||{};
      if (members.has(w.id) || blocked(t)) continue;
      const signed=t.route==='snowmobile' || t.highway==='snowmobile' || t['piste:type']==='snowmobile';
      // Legal access on an ordinary road doesn't make it a snowmobile trail.
      const track=!t.highway || ['path','track','bridleway'].includes(t.highway) ||
        t.ice_road==='yes' || t.winter_road==='yes' || t['snowmobile:name'];
      if (!signed && !['designated','official'].includes(t.snowmobile) &&
          !(track && ['yes','customers','members','permissive','permit'].includes(t.snowmobile))) continue;
      output.push({...w,style:sledStyle(t,signed)});
    }
    return output;
  }
  // National polylines stay compact on disk. Decode only visible sections.
  const decoded=new WeakMap();
  function lineFor(row) {
    if (!row.encoded) return row.line;
    if (!decoded.has(row)) decoded.set(row,skiData.line(row.encoded));
    return decoded.get(row);
  }
  function osmKey(t,group) {
    if (group==='path') return 'path';
    if (group==='access') return t.ford && t.ford!=='no' || t.bridge && t.bridge!=='no' ? 'bridge' :
      t.amenity==='parking' || t.highway==='trailhead' ? 'start' : null;
    if (group==='routes' || group==='nordic') {
      if (t.highway==='via_ferrata') return 'ferrata';
      if (t['piste:type']==='nordic' || (t.route==='ski' && t.ski==='nordic')) return 'nordic';
      if (t.route==='mtb' || t['mtb:scale']) return 'mtb';
      if (t.route==='snowshoe' || t['piste:type']==='snowshoe') return 'shoe';
      if (t.route==='winter_hiking' || t['piste:type']==='hike' || t.winter_hiking==='yes') return 'winter';
      if (t.route==='hiking' || t.route==='foot') return 'hike';
      return null;
    }
    if (t.mountain_pass==='yes') return 'pass';
    if (t.leisure==='firepit') return 'fire';
    return ({alpine_hut:'hut',wilderness_hut:'cabin',chalet:'chalet',camp_site:'camp',viewpoint:'view'})[t.tourism] ||
      ({shelter:'shelter',drinking_water:'water',bbq:'fire'})[t.amenity] ||
      ({peak:'peak',spring:'spring',saddle:'pass'})[t.natural];
  }
  // The same building can have both open and reservable rooms. Only label
  // a specific use when published names say so. A fee alone proves neither.
  function finnishHut(f) {
    if (!['osm','fi'].includes(f.source) || !['cabin','hut','shelter','chalet'].includes(f.k)) return;
    const original=join(f.label,f.localName);
    const name=(/tupa|tuvat|kämppä|stuga/i.test(original) ? original:join(original,f.englishName)).toLowerCase();
    const types=[];
    if (/autio(?:tu(?:pa|vat)|kämppä|-\s*(?:ja|&))|ödestuga|open wilderness hut/.test(name))
      types.push(['Autiotupa','Open wilderness hut']);
    if (/päivä(?:tu(?:pa|vat)|-\s*(?:ja|&))|raststuga|dagstuga|day(?:[ -]trip)? hut/.test(name))
      types.push(['Päivätupa','Day hut']);
    if (/varaus(?:tu(?:pa|vat)|-\s*(?:ja|&))|reserveringsstuga|reservable (?:wilderness )?hut/.test(name))
      types.push(['Varaustupa','Reservable hut']);
    if (/vuokra(?:tu(?:pa|vat)|kämppä|-\s*(?:ja|&))|hyresstuga|rental (?:wilderness )?hut/.test(name))
      types.push(['Vuokratupa','Rental hut']);
    if (!types.length) return;
    return {nativeType:types.map(t=>t[0]).join(' / '),englishType:types.map(t=>t[1]).join(' / ')};
  }
  function parse({source,key,edition},data) {
    if (source==='fihuts') {
      if (!/^\d{4}-\d\d-\d\d$/.test(data.date) || !data.rows?.length) throw Error('Invalid hut inventory');
      // Keep exactly the same identity as live OSM, including node vs way.
      return parse({source:'osm',key:'places',edition:data.date},{elements:data.rows});
    }
    const rows=[];
    let partial=false;
    const add=(id,k,geometry,name,info,href,extra={}) => {
      if (!Object.hasOwn(layers,k) || !geometry) return;
      const label=text(name) || layers[k][0], note=text(info);
      const group=key==='nordic'?'routes':key;
      const put=(suffix,points) => {
        if (!points.length || !points.every(valid)) return;
        const line=points.map(([x,y])=>[x,y]);
        rows.push({id:source+'/'+group+'/'+id+suffix,k,label,note,source,href,...extra,line});
      };
      const {type,coordinates:c}=geometry;
      if (type==='Point') put('',[c]);
      if (type==='LineString' || type==='MultiLineString') {
        (type==='LineString' ? [c] : c).forEach((line,i)=>{
          if (line.length>1) put('/'+i,line);
        });
      }
    };
    if (source==='osm') {
      if (data.remark || !Array.isArray(data.elements)) throw Error('Incomplete Overpass response');
      partial=data.elements.length>=12000;
      for (const item of key==='sled'?snowmobileWays(data.elements):data.elements) {
        const t=item.tags || {}, k=edition?'cabin':key==='sled'?'sled':osmKey(t,key);
        if (!k || !Number.isSafeInteger(item.id) || !['way','node','relation'].includes(item.type)) continue;
        const id=item.type+'/'+item.id;
        const operatorSite=typeof t.website==='string' && /^https:\/\/www\.(?:mountainbothies\.org\.uk\/bothies|svenskaturistforeningen\.se\/boende)\/[a-z0-9/-]+$/.test(t.website);
        const href=operatorSite ? t.website : 'https://www.openstreetmap.org/'+id;
        const local=(field)=>{
          const variants=Object.keys(t).filter(k=>k.startsWith(field+':') && /^[a-z]{2}$/.test(k.slice(field.length+1)));
          const native=variants.find(k=>!k.endsWith(':en') && (!t[field] || t[k]===t[field]));
          const read=field==='description' ? prose:text;
          const en=read(t[field+':en']);
          const value=read(t[field]) || read(t[native]) || en;
          return {value,lang:native?.slice(-2) || (value && value===en ? 'en':undefined),en:en && en!==value ? en:undefined};
        };
        const title=local(t['piste:name'] && k==='nordic'?'piste:name':'name'), desc=local('description');
        const name=k==='sled' ? join(t['snowmobile:name']||title.value,t['snowmobile:ref']||t.ref) : join(title.value,t.ref);
        const extra={englishName:title.en,description:desc.value||undefined,english:desc.en,
          lang:desc.lang || (!desc.value ? title.lang:undefined),attributes:attributes(t)};
        if (k==='sled') {
          extra.sled=item.style;
          extra.englishType=sledStyles[item.style][0];
          const facts=extra.attributes||[];
          for (const tag of ['snowmobile','snowmobile:conditional','toll','toll:snowmobile','ice_road','winter_road'])
            if (text(t[tag])) facts.push([tag[0].toUpperCase()+tag.slice(1).replaceAll('_',' ').replace(':',' · '),text(t[tag])]);
          if (facts.length) extra.attributes=facts;
        }
        if (key==='places') {
          if (edition) extra.edition=edition;
          const localName=t['name:fi']||t['name:sv'];
          if (localName && localName!==title.value) extra.localName=text(localName);
        }
        const info=join(text(t.shelter_type).replaceAll('_',' '),t.highway==='trailhead'?'Trailhead':'',
          t.ford && t.ford!=='no' ? 'Ford' : '',t.ele && Number.isFinite(+t.ele) ? t.ele+' m':'',
          ...['piste:difficulty','piste:grooming','piste:oneway',t['piste:lit']?'piste:lit':'lit','capacity']
            .filter(a=>text(t[a])).map(a=>a.replace('piste:','').replaceAll('_',' ')+' '+text(t[a]).replaceAll('_',' ')));
        if (key==='places' || key==='access') {
          const p=item.center||item;
          add(id,k,{type:'Point',coordinates:[p.lon,p.lat]},name,info,href,extra);
          continue;
        }
        // Clipped Overpass geometry may have nulls between visits to the view.
        const lines=[];
        for (const member of item.members||[item]) {
          if (member.type!=='way') continue;
          let line=[];
          const flush=()=>{ if (line.length>1) lines.push(line); line=[]; };
          for (const p of member.geometry||[]) {
            if (p && valid([p.lon,p.lat])) line.push([p.lon,p.lat]);
            else flush();
          }
          flush();
        }
        // Merge consecutive touching member ways only within the same relation.
        // Never join nearby endpoints just because they look close on screen.
        const joined=[];
        const same=(a,b)=>a[0]===b[0] && a[1]===b[1];
        for (const part of lines) {
          const last=joined.at(-1);
          if (last && item.type==='relation' && (same(last.at(-1),part[0]) || same(last.at(-1),part.at(-1)))) {
            if (!same(last.at(-1),part[0])) part.reverse();
            for (let i=1;i<part.length;i++) last.push(part[i]);
          } else joined.push(part);
        }
        const geometry={type:'MultiLineString',coordinates:joined};
        add(key==='sled' && item.part ? id+'/'+item.part:id,k,geometry,name,info,href,extra);
        // A ski track can be mapped on the same way as a summer bike trail.
        if (key==='routes' && k==='nordic' && (t.route==='mtb' || t['mtb:scale']))
          add(id+'/mtb','mtb',geometry,name,info,href,extra);
      }
    } else if (Object.hasOwn(extracts,source)) {
      if (!/^\d{4}-\d\d-\d\d$/.test(data.date)) throw Error('Invalid regional extract');
      if (source==='fisled') {
        if (!data.rows?.length) throw Error('Empty LIPAS inventory');
        for (const [id,lipas,code,label,town,description,bounds,encoded] of data.rows) {
          if (!Number.isSafeInteger(lipas) || lipas<=0 || ![4421,4422].includes(code) ||
              !Array.isArray(bounds) || bounds.length!==4 || !valid(bounds) || !valid(bounds.slice(2)) ||
              typeof encoded!=='string' || !encoded) throw Error('Invalid LIPAS section');
          rows.push({id:'fi/sled/'+id,k:'sled',source:'fi',...lipasSled(code,label,description),label:text(label)||layers.sled[0],
            lipas,lang:'fi',note:text(town),description:prose(description),edition:data.date,bounds,encoded,
            href:'https://www.lipas.fi/liikuntapaikat/'+lipas});
        }
        return {rows,partial};
      }
      const edition='Edition '+data.date;
      for (const [id,label,x,y,extra,details={}] of data.rows) {
        if (source==='historic') {
          add(id,'historic',{type:'LineString',coordinates:skiData.line(x)},label,
            join('Historical record only. Public access and a passable trail are not established.',edition));
        } else if (source==='bc') {
          add(id,'camp',{type:'Point',coordinates:[x,y]},label,join(id,extra+' campsites',edition));
        } else if (/^Q[0-9]+$/.test(id)) {
          const stf=/^https:\/\/www\.svenskaturistforeningen\.se\/boende\/[a-z0-9-]+\/$/.test(extra);
          const info=join(Number.isFinite(details.elevation)?details.elevation+' m':'',
            Number.isFinite(details.capacity)?'capacity '+details.capacity:'',details.operator,edition);
          add(id,'hut',{type:'Point',coordinates:[x,y]},details.name||label,info,
            stf ? extra : 'https://www.wikidata.org/wiki/'+id,
            {lang:source==='se'?'sv':'ja',englishName:text(label),description:prose(details.description),english:prose(details.english)});
        }
      }
    } else if (source==='no') {
      const xml=new DOMParser().parseFromString(data,'application/xml');
      if (xml.documentElement.localName!=='FeatureCollection') throw Error('Invalid WFS response');
      const members=xml.getElementsByTagNameNS('*','member');
      partial=members.length>=2000;
      for (const item of members) {
        const get=tag=>item.getElementsByTagNameNS('*',tag)[0]?.textContent;
        const lines=Array.from(item.getElementsByTagNameNS('*','posList'),el=>{
          const v=el.textContent.trim().split(/\s+/).map(Number), line=[];
          for (let i=0;i<v.length;i+=2) line.push([v[i+1],v[i]]);
          return line;
        });
        add(get('lokalId'),key==='Skiløype'?'nordic':'hike',{type:'MultiLineString',coordinates:lines},
          get('rutenavn'),join(get('rutenummer'),get('gradering'),get('oppdateringsdato')?.slice(0,10)),undefined,{lang:'no'});
      }
    } else if (source==='it') {
      partial=data.TotalPages>1;
      for (const item of data.Items) {
        if (item.LicenseInfo?.License!=='CC0' || item.LicenseInfo.ClosedData || item.Active===false) continue;
        const p=item.GpsInfo?.find(p=>p.Gpstype?.includes('starting'));
        if (!p) continue;
        const lang=['it','de','en'].find(key=>item.Detail?.[key]?.BaseText) ||
          ['it','de','en'].find(key=>item.Detail?.[key]?.Title);
        const local=item.Detail?.[lang], en=item.Detail?.en;
        add(item.Id,item.TagIds?.includes('winter hiking')?'winter':'hike',
          {type:'Point',coordinates:[p.Longitude,p.Latitude]},local?.Title||item.Shortname,'',undefined,
          {lang,englishName:text(en?.Title),description:prose(local?.BaseText),english:prose(en?.BaseText)});
      }
    } else {
      const items=source==='ch' ? data.results : data.features;
      partial=!!data.exceededTransferLimit || items.length>=({ch:201,fi:5000,us:1000}[source]||Infinity);
      for (const f of items) {
        const p=f.properties||f.attributes;
        if (source==='fi') {
          const k=({301:'shelter',302:'cabin',304:'hut',202:'camp',206:'fire',4404:'hike',4405:'hike',
            4402:'nordic',4411:'mtb'})[p.tyyppikoodi];
          const site=Number(p.id);
          const lipas=Number.isSafeInteger(site) && site>0 ? site : undefined;
          add(f.id,k,f.geometry,p.reitti_nimi_fi||p.nimi_fi,
            join(p.reitti_nimi_fi && p.nimi_fi!==p.reitti_nimi_fi ? p.nimi_fi:'',p.kunta_nimi_fi),
            lipas && 'https://www.lipas.fi/liikuntapaikat/'+lipas,
            {lipas,lang:'fi',nativeType:text(p.tyyppi_nimi_fi),englishType:text(p.tyyppi_nimi_en),
              description:prose(p.lisatieto_fi),english:prose(p.lisatieto_en),englishName:text(p.reitti_nimi_en||p.nimi_en)});
        } else if (source==='huts') {
          const k=({10:'hut',7:'cabin',9:'hut',23:'spring',29:'shelter'})[p.type?.id];
          if (!Number.isSafeInteger(f.id)) continue;
          const desc=[p.etat?.valeur,p.remarque?.valeur,p.acces?.valeur].map(prose).filter(Boolean).join('\n');
          const attrs=equipment(p);
          add(f.id,k,f.geometry,p.nom,join(Number.isFinite(p.coord?.alt)?p.coord.alt+' m':'',
            p.places?.valeur!=null ? p.places.valeur+' beds':''),
            'https://www.refuges.info/point/'+f.id+'/',
            {lang:'fr',nativeType:text(p.type?.valeur),englishType:({7:'Unstaffed hut',10:'Staffed hut',
              9:'Trail hostel',23:'Water point',29:'Shelter'})[p.type?.id],
              description:desc || prose(p.description?.valeur),attributes:attrs});
        } else if (source==='ch' && f.layerBodId===swiss[key]) {
          const detour=p.sperrungen_type==='detour';
          const lang=['de','fr','it'].find(l=>p['abstract_'+l]||p['title_'+l]);
          const title=key==='closure' ? p['title_'+lang]||p.title_en|| (detour?'Detour':'Closure') : p.namer||p.hikingtype;
          const link=/^https:\/\/schweizmobil\.ch\/en\/[a-z-]+\/route-\d+$/.test(p.chmurl_en) ? p.chmurl_en:undefined;
          add(f.featureId,key,f.geometry,title,
            join(p.sperrungen_type_en,p.duration_en,p.reason_en,p.beschreibr,p.technikr_en),link,
            {detour:detour||undefined,lang,englishName:text(p.title_en),
              nativeType:join(p['sperrungen_type_'+lang],p['duration_'+lang],p['reason_'+lang]),
              description:prose(p['abstract_'+lang]||p.abstract_en),english:prose(p.abstract_en)});
        } else if (source==='us' && p.trail_type==='TERRA') {
          add(f.id,'hike',f.geometry,p.trail_name,join('Forest trail',p.trail_surface));
        }
      }
    }
    return {rows,partial};
  }
  return {layers,names,routes,places,access,sources,extracts,region,plans,request,parse,finnishHut,sledStyles,lineFor};
})();
