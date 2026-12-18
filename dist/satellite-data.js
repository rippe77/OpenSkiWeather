'use strict';
// Each frame is one Sentinel-2 overpass. Adjacent granules can complete it,
// but a different observation must never be used to fill its holes.
const sentinel = (() => {
  const day = 86400000;
  const isScene = key => key === 'sentinel';
  // Old shared views and browser preferences named the two shortcuts as separate basemaps.
  const basemap = key => key==='winter' || key==='latest' ? 'sentinel' : key;
  function timeline(previous, additions) {
    const passes = new Map(previous.map(f=>[f.pass,f]));
    for (const f of additions) {
      const old = passes.get(f.pass);
      if (old?.local && !f.local && old.id===f.id) passes.set(f.pass,{...f,local:old.local});
      else passes.set(f.pass,f);
    }
    return [...passes.values()].sort((a,b)=>a.t-b.t);
  }
  const base = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/';
  const fields = ['properties.datetime','properties.eo:cloud_cover','properties.s2:snow_ice_percentage',
    'properties.view:sun_elevation','properties.proj:epsg','properties.earthsearch:s3_path',
    'properties.s2:datatake_id','-assets','-links'];
  const percent = n => Number.isFinite(n) && n >= 0 && n <= 100;
  const idPattern = /^S2[ABC]_(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z]{2})_(20\d\d)(\d\d)(\d\d)_(\d{1,2})_L2A$/;
  function path(id) {
    const m = idPattern.exec(id);
    if (!m || +m[1] < 1 || +m[1] > 60 || +m[5] < 1 || +m[5] > 12 || +m[6] < 1 || +m[6] > 31)
      throw Error('Invalid Sentinel-2 granule');
    return [+m[1],m[2],m[3],m[4],+m[5],id].join('/');
  }
  function address(id,band) {
    if (band !== 'TCI' && band !== 'SCL') throw Error('Invalid Sentinel-2 band');
    return base + path(id) + '/' + band + '.tif';
  }
  function passTime(pass) {
    const m=/^GS2[ABC]_(20\d\d)(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)_\d{6}$/.exec(pass);
    if (!m) return;
    const t=Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]);
    if (new Date(t).toISOString().replaceAll(/[-:]/g,'').slice(0,15)===pass.slice(5,20)) return t;
  }
  function granule(f,now) {
    const p = f?.properties, id = f?.id, m = typeof id === 'string' && idPattern.exec(id);
    if (!p || !m || f.collection !== 'sentinel-2-l2a') return;
    const pass = p['s2:datatake_id']?.split?.('_N')[0];
    const t = Date.parse(p.datetime), epsg = p['proj:epsg'];
    const cloud = p['eo:cloud_cover'], snow = p['s2:snow_ice_percentage'], sun = p['view:sun_elevation'];
    if (!passTime(pass) || !Number.isFinite(t) || t>now ||
        !percent(cloud) || !percent(snow) || !Number.isFinite(sun) || sun < -90 || sun > 90 ||
        ![32600 + +m[1],32700 + +m[1]].includes(epsg)) return;
    const iso = new Date(t).toISOString().slice(0,10).replaceAll('-','');
    if (iso !== m[4]+m[5]+m[6] || pass.slice(1,4)!==id.slice(0,3)) return;
    try {
      if (p['earthsearch:s3_path'] !== 's3://sentinel-cogs/sentinel-s2-l2a-cogs/' + path(id)) return;
    } catch { return; }
    const b = f.bbox, shape = f.geometry;
    if (!Array.isArray(b) || b.length!==4 || !b.every(Number.isFinite) || b[0]<-180 || b[2]>180 ||
        b[1]<-90 || b[3]>90 || b[2]<=b[0] || b[3]<=b[1] || !shape) return;
    if (!Array.isArray(shape.coordinates)) return;
    const rings = shape.type==='Polygon' ? [shape.coordinates?.[0]] :
      shape.type==='MultiPolygon' ? shape.coordinates.map(c => c?.[0]) : null;
    if (!rings?.length || !rings.every(r => Array.isArray(r) && r.length>=4 && r.length<2000 &&
        r.every(pt=>Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])))) return;
    return {pass,id,t,epsg,cloud,snow,sun,b,rings,feature:f};
  }
  function covers(g,[lat,lon]) {
    const [w,s,e,n] = g.b;
    if (lon<w || lon>e || lat<s || lat>n) return false;
    return g.rings.some(ring=>{
      let inside = false;
      for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
        const [x,y] = ring[i], [u,v] = ring[j];
        if ((y>lat)!==(v>lat) && lon<(u-x)*(lat-y)/(v-y)+x) inside = !inside;
      }
      return inside;
    });
  }
  function rank(g) {
    return Math.min(60,g.snow)*0.55 + Math.min(g.sun,38)*0.5 - g.cloud*1.25;
  }
  function frames(features,center,now=Date.now()) {
    const groups = new Map();
    for (const f of features) {
      const g = granule(f,now);
      if (!g) continue;
      if (!groups.has(g.pass)) groups.set(g.pass,new Map());
      groups.get(g.pass).set(g.id,g);
    }
    const result = [];
    for (const group of groups.values()) {
      // Prefer the granule with the most room around the map centre.
      const distance = g => Math.min(...[center[1]-g.b[0],g.b[2]-center[1]].map(x=>x*Math.cos(center[0]*Math.PI/180)),
        center[0]-g.b[1],g.b[3]-center[0]);
      const parts = [...group.values()].sort((a,b)=>distance(b)-distance(a));
      const first = parts.find(g=>covers(g,center));
      if (first) result.push({...first,parts:[first,...parts.filter(g=>g!==first)].slice(0,12)});
    }
    return result.sort((a,b)=>a.t-b.t);
  }
  function area([lat,lng]) {
    const y = Math.floor(lat*5)/5, x = Math.floor(lng*5)/5;
    const margin = Math.min(1.6,0.34/Math.cos(y*Math.PI/180));
    return [Math.max(-180,x-margin),Math.max(-90,y-0.32),Math.min(180,x+0.2+margin),
      Math.min(90,y+0.52)].map(v=>+v.toFixed(3));
  }
  function query(bounds,lat,mode,now=Date.now(),before=0) {
    const params = new URLSearchParams({collections:'sentinel-2-l2a',bbox:bounds.join(','),limit:240,fields:fields.join(',')});
    const iso = t => new Date(t).toISOString();
    if (mode==='winter') {
      // Winter in the local hemisphere, including late-season high sun.
      const month = lat<0 ? 4 : 10;
      let year = new Date(now).getUTCFullYear();
      if (Date.UTC(year,month,1)>now) year--;
      year -= before;
      const start = Date.UTC(year,month,1);
      const end = Math.min(now,Date.UTC(year,month+6,1)-1);
      params.set('datetime',iso(start)+'/'+iso(end));
      params.set('sortby','+properties.eo:cloud_cover');
    } else {
      params.set('sortby','-properties.datetime');
      if (before) params.set('datetime','../'+iso(before-1));
    }
    return 'https://earth-search.aws.element84.com/v1/search?'+params;
  }
  return {isScene,basemap,timeline,address,frames,area,query,rank,day,passTime};
})();
