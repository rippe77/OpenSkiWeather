'use strict';
// Map URLs, zoom limits and credits are local constants. A shared view can
// choose a known identifier, never a service URL, style or layer name.
const topoMaps = (() => {
  const link = (url, name) => '<a href="' + url + '" target="_blank" rel="noopener">' + name + '</a>';
  const cc = link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0');
  const swiss = (title, layer) => ({
    title, country:'CH', bounds:[5.94,45.8,10.5,47.82], max:17,
    credit:link('https://www.swisstopo.admin.ch/','©swisstopo'),
    url:(z,x,y) => 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.'+layer+'/default/current/3857/'+z+'/'+x+'/'+y+'.jpeg',
  });
  const norway = (title, layer) => ({
    title, country:'NO', bounds:[3.77,57.64,31.99,71.57], max:18,
    credit:link('https://www.kartverket.no/','©Kartverket')+' · '+cc,
    url:(z,x,y) => 'https://cache.kartverket.no/v1/wmts/1.0.0/'+layer+'/default/webmercator/'+z+'/'+y+'/'+x+'.png',
  });
  function wmts(service, layer, style, matrix, level, x, y, format='png') {
    return service+'?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile&LAYER='+layer+'&STYLE='+style+
      '&TILEMATRIXSET='+matrix+'&TILEMATRIX='+level+'&TILEROW='+y+'&TILECOL='+x+'&FORMAT=image/'+format;
  }
  function finland(z,x,y) {
    // At smaller scales the more detailed layers return a white HTTP 200.
    const scale=z>=15 ? 'peruskartta_painovari' : z>=13 ? '50k' : z===12 ? '100k' : '250k';
    return wmts('https://paituli.csc.fi/geoserver/gwc/service/wmts','paituli:mml_'+scale+'_2025',
      '', 'EPSG:3857','EPSG:900913:'+z,x,y);
  }
  function toporama(z,x,y) {
    // WMS 1.1.1 expects west, south, east, north in projected metres.
    const edge = Math.PI*6378137, size = 2*edge/2**z;
    const box=[x*size-edge,edge-(y+1)*size,(x+1)*size-edge,edge-y*size].map(v=>v.toFixed(3));
    return 'https://maps.geogratis.gc.ca/wms/toporama_en?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap'+
      '&LAYERS=WMS-Toporama&STYLES=&SRS=EPSG:3857&BBOX='+box.join(',')+'&WIDTH=256&HEIGHT=256&FORMAT=image/png';
  }
  // Natural Earth admin-1 IT-BZ, simplified to 0.006 degrees. A rectangle
  // would also offer the provincial map in Cortina and much of Trentino.
  const southTyrol = {type:'Polygon',coordinates:[[
    [10.452,46.547],[10.466,46.578],[10.459,46.624],[10.438,46.636],[10.396,46.639],[10.369,46.672],
    [10.394,46.701],[10.4,46.736],[10.429,46.756],[10.417,46.799],[10.445,46.823],[10.454,46.864],
    [10.486,46.846],[10.528,46.843],[10.647,46.864],[10.739,46.83],[10.749,46.819],[10.717,46.795],
    [10.723,46.786],[10.755,46.791],[10.795,46.777],[10.834,46.78],[10.87,46.764],[10.931,46.774],
    [10.997,46.769],[11.053,46.815],[11.092,46.912],[11.174,46.964],[11.314,46.987],[11.411,46.97],
    [11.472,47.007],[11.524,46.988],[11.596,47.0],[11.684,46.992],[11.735,46.971],[11.777,46.988],
    [11.823,46.993],[11.9,47.028],[12.015,47.04],[12.116,47.077],[12.181,47.085],[12.204,47.08],
    [12.204,47.053],[12.182,47.034],[12.122,47.011],[12.111,46.993],[12.142,46.928],[12.127,46.909],
    [12.172,46.899],[12.195,46.88],[12.267,46.868],[12.276,46.846],[12.269,46.789],[12.343,46.765],
    [12.37,46.711],[12.405,46.69],[12.47,46.676],[12.399,46.64],[12.389,46.619],[12.341,46.628],
    [12.208,46.595],[12.174,46.637],[12.09,46.667],[12.071,46.613],[12.022,46.539],[11.852,46.514],
    [11.832,46.504],[11.812,46.53],[11.778,46.51],[11.684,46.508],[11.641,46.473],[11.577,46.368],
    [11.538,46.354],[11.477,46.36],[11.455,46.335],[11.408,46.324],[11.388,46.281],[11.371,46.269],
    [11.328,46.294],[11.287,46.259],[11.217,46.224],[11.175,46.236],[11.154,46.266],[11.156,46.284],
    [11.202,46.339],[11.214,46.469],[11.202,46.504],[11.132,46.489],[11.086,46.524],[11.055,46.516],
    [11.064,46.458],[11.051,46.446],[10.997,46.479],[10.84,46.431],[10.798,46.447],[10.763,46.484],
    [10.745,46.485],[10.657,46.449],[10.625,46.454],[10.569,46.481],[10.488,46.497],[10.452,46.547],
  ]]};
  const maps = {
    opentopo:{
      title:'OpenTopoMap', max:17, parallel:2,
      credit:link('https://www.openstreetmap.org/copyright','©OpenStreetMap contributors')+
        ', SRTM · '+link('https://opentopomap.org/about','©OpenTopoMap')+' ('+
        link('https://creativecommons.org/licenses/by-sa/3.0/','CC BY-SA')+')',
      url:(z,x,y) => 'https://a.tile.opentopomap.org/'+z+'/'+x+'/'+y+'.png',
    },
    finland:{
      title:'MML Topo', country:'FI', bounds:[19,59.25,31.65,70.15], min:11, max:16, parallel:4,
      credit:link('https://www.maanmittauslaitos.fi/','©MML · Maastokartta 2025')+' · '+
        link('https://paituli.csc.fi/','CSC Paituli')+' · '+cc,
      url:finland,
    },
    mapant:{
      title:'MapAnt', country:'FI', bounds:[19,59.25,31.65,70.15], max:19, parallel:2,
      credit:link('https://www.mapant.fi/about.php','MapAnt.fi')+' · '+
        link('https://www.maanmittauslaitos.fi/','©MML 2016')+' · '+cc,
      url:(z,x,y) => 'https://www.mapant.fi/wmts/wmts_EPSG3857.php?z='+z+'&y='+y+'&x='+x,
    },
    norway:norway('Norway Topo','topo'),
    noraster:norway('Norway Raster','toporaster'),
    swiss:swiss('Swiss aerial','swissimage'),
    swissTopo:swiss('Swiss topo','pixelkarte-farbe'),
    swisswinter:swiss('Swiss Winter','pixelkarte-farbe-winter'),
    japan:{
      title:'GSI Japan', country:'JP', bounds:[122,24,146,46], min:9, max:18,
      credit:link('https://maps.gsi.go.jp/development/ichiran.html#std','国土地理院 · GSI Japan'),
      url:(z,x,y) => 'https://cyberjapandata.gsi.go.jp/xyz/std/'+z+'/'+x+'/'+y+'.png',
    },
    france:{
      title:'Plan IGN', country:'FR', bounds:[-5.25,41.25,9.7,51.25], max:19,
      credit:link('https://cartes.gouv.fr/','©IGN France · Plan IGN'),
      url:(z,x,y) => wmts('https://data.geopf.fr/wmts','GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2','normal','PM_0_19',z,x,y),
    },
    austria:{
      title:'Austria', country:'AT', bounds:[9.45,46.35,17.2,49.05], max:19,
      credit:link('https://basemap.at/','©basemap.at')+' · '+cc,
      url:(z,x,y) => 'https://mapsneu.wien.gv.at/basemap/geolandbasemap/normal/google3857/'+z+'/'+y+'/'+x+'.png',
    },
    suedtirol:{
      title:'South Tyrol', country:'IT', bounds:[10.35,46.2,12.51,47.11], area:southTyrol, max:18,
      credit:link('https://info-mapview.civis.bz.it/','©Autonome Provinz Bozen – Südtirol'),
      url:(z,x,y) => 'https://geoservices.buergernetz.bz.it/mapproxy/root/wmts/p_bz-BaseMap:Basemap-Standard/EPSG_3857/'+z+'/'+x+'/'+y+'.jpeg',
    },
    canada:{
      title:'Toporama', country:'CA', bounds:[-141.1,41.6,-52.5,83.3], max:17, parallel:4,
      credit:link('https://open.canada.ca/en/open-government-licence-canada','©NRCan · Toporama · Open Government Licence – Canada'),
      url:toporama,
    },
    usgs:{
      title:'USGS Topo', country:'US', bounds:[-180,18.8,-66.8,71.5], max:19,
      credit:link('https://www.usgs.gov/programs/national-geospatial-program/national-map','USGS · The National Map · elevations in ft'),
      url:(z,x,y) => 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/'+z+'/'+y+'/'+x,
    },
    spain:{
      title:'IGN Spain', country:'ES', bounds:[-18.3,27.5,4.4,44], max:19,
      credit:link('https://www.ign.es/','©IGN España · MTN')+' · '+cc,
      url:(z,x,y) => wmts('https://www.ign.es/wmts/mapa-raster','MTN','default','GoogleMapsCompatible',z,x,y,'jpeg'),
    },
  };
  const entries = Object.entries(maps);
  const bases = Object.fromEntries(entries.map(([id,m])=>[id,[id,m.max]]));
  const get = id => Object.hasOwn(maps,id) ? maps[id] : undefined;
  const overlaps = ([w,s,e,n],[west,south,east,north]) => w<east && e>west && s<north && n>south;
  // At mountain scale, allow a manual choice on either side of a border.
  // At wider scales only the centre counts, so the list stays short.
  function choices(zoom, center, view, regions, selected) {
    if (zoom<7) return [];
    const points=[center];
    if (zoom>=10) {
      const dy=(view.getNorth()-view.getSouth())/3, dx=(view.getEast()-view.getWest())/3;
      for (const y of [-dy,0,dy]) for (const x of [-dx,0,dx]) {
        if (x || y) points.push([center[0]+y, ((center[1]+x+540)%360)-180]);
      }
    }
    const locations=points.map(point=>[...point,regions.country(point)]);
    return entries.filter(([id,m])=>{
      if (!m.country) return false;
      const [w,s,e,n]=m.bounds;
      return locations.some(([lat,lon,cc])=>lat>=s && lat<=n && lon>=w && lon<=e &&
        (cc===m.country || (!regions.hasRegions() && selected===id)) &&
        (!m.area || regions.contains([lat,lon],m.area)));
    }).map(([id,m])=>[id,zoom<(m.min || 0)]);
  }
  function covers(m,{z,x,y}) {
    if (z<(m.min || 0) || z>m.max) return false;
    if (!m.bounds) return true;
    const n=2**z, lat=row=>Math.atan(Math.sinh(Math.PI*(1-2*row/n)))*180/Math.PI;
    return overlaps(m.bounds,[x*360/n-180,lat(y+1),(x+1)*360/n-180,lat(y)]);
  }
  function address(id,pos) {
    const m=get(id), {z,x,y}=pos;
    if (!m || ![x,y,z].every(Number.isInteger) || x<0 || y<0 || x>=2**z || y>=2**z || !covers(m,pos))
      throw Error('Outside map coverage');
    return m.url(z,x,y);
  }
  return {bases, entries, get, address, choices};
})();
