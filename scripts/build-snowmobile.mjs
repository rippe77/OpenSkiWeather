// Download the LIPAS WFS public route selection separately. Never include contact fields.
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeLine } from './outdoor-polyline.mjs';
if (!process.argv[2]) {
  const params=new URLSearchParams({
    service:'WFS',version:'1.0.0',request:'GetFeature',typeName:'lipas:lipas_kaikki_reitit',
    CQL_FILTER:'tyyppikoodi IN (4421,4422)',
    propertyName:'the_geom,id,kunta_nimi_fi,tyyppikoodi,nimi_fi,lisatieto_fi,tyyppi_nimi_en,tyyppi_nimi_fi,reitti_nimi_fi',
    srsName:'EPSG:3857',maxFeatures:5000,outputFormat:'application/json'
  });
  console.log('https://lipas.fi/geoserver/lipas/ows?'+params);
  process.exit(0);
}
const data=JSON.parse(readFileSync(process.argv[2],'utf8'));
const date=data.timeStamp?.slice(0,10);
if (!/^\d{4}-\d\d-\d\d$/.test(date) || !data.features?.length || data.features.length!==data.numberMatched)
  throw Error('Incomplete LIPAS response');
// WFS rounds output to four decimals. Request metres so the conversion
// retains short sections and does not quantize the network to ~11 m.
if (data.crs?.properties?.name!=='urn:ogc:def:crs:EPSG::3857') throw Error('Expected Web Mercator');
const degrees=m=>Math.round(m*180/Math.PI*1e5)/1e5;
const rows=[];
let collapsed=0;
for (const {id,geometry,properties:p} of data.features) {
  if (!Number.isSafeInteger(p.id) || ![4421,4422].includes(p.tyyppikoodi) ||
      !['LineString','MultiLineString'].includes(geometry.type)) throw Error('Unexpected snowmobile record');
  const parts=geometry.type==='LineString'?[geometry.coordinates]:geometry.coordinates;
  for (const [part,points] of parts.entries()) {
    const line=points.map(([x,y])=>[degrees(x/6378137),degrees(Math.atan(Math.sinh(y/6378137)))]);
    let w=180,e=-180,s=90,n=-90;
    for (const [x,y] of line) {
      if (!(x>19 && x<32 && y>59 && y<71)) throw Error('Unexpected WFS projection');
      w=Math.min(w,x); e=Math.max(e,x); s=Math.min(s,y); n=Math.max(n,y);
    }
    if (w===e && s===n) { collapsed++; continue; }
    const encoded=encodeLine(line);
    if (!encoded) throw Error('Empty section');
    const note=/@|\+358|\d{7}/.test(p.lisatieto_fi) ? null:p.lisatieto_fi;
    rows.push([id.split('.').at(-1)+'/'+part,p.id,p.tyyppikoodi,p.reitti_nimi_fi||p.nimi_fi,p.kunta_nimi_fi,
      note,[w,s,e,n],encoded]);
  }
}
rows.sort((a,b)=>a[0].localeCompare(b[0],'en'));
if (new Set(rows.map(r=>r[0])).size!==rows.length) throw Error('Duplicate section');
const license='LIPAS · University of Jyväskylä · CC BY 4.0 · https://api.lipas.fi/';
writeFileSync('dist/outdoor-fisled.json',JSON.stringify({date,license,rows})+'\n');
console.log(date,rows.length,'sections,',rows.filter(r=>r[2]===4421).length,'official,',collapsed,'zero-length sections omitted');
