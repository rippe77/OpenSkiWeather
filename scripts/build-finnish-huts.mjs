// Run with the JSON response to finnish-huts.overpassql. The independent
// ODbL extract keeps OSM IDs and public visitor tags, not raw editing metadata.
import { readFileSync, writeFileSync } from 'node:fs';
const data=JSON.parse(readFileSync(process.argv[2],'utf8'));
const date=data.osm3s?.timestamp_osm_base?.slice(0,10);
if (!/^\d{4}-\d\d-\d\d$/.test(date) || data.remark || !data.elements?.length)
  throw Error('Expected a complete, dated Overpass response');
const fields=new Set([
  'name','name:fi','name:sv','name:en','name:se','description','description:fi','description:sv','description:en',
  'tourism','shelter_type','ele','capacity','access','opening_hours','seasonal','reservation','fee','charge',
  'beds','mattress','blankets','heating','fireplace','stove','wood_provided','kitchen','cooking','gas','drinking_water',
  'toilets','shower','hot_water','sauna','power_supply','electricity','wheelchair','pets','dog','lockable','operator'
]);
const rows=[];
for (const item of data.elements) {
  const {id,type,tags:t}=item, {lon,lat}=item.center||item;
  const name=t.name||'';
  if (!Number.isSafeInteger(id) || !['node','way','relation'].includes(type) ||
      !(lat>59 && lat<71 && lon>19 && lon<32)) throw Error('Unexpected Finnish location');
  // A named toilet, sign or fireplace beside a hut is not the hut itself.
  if (t.highway || t.leisure || t.ruins || t.disused==='yes' || t.abandoned==='yes' ||
      ['private','no'].includes(t.access) || t.amenity && t.amenity!=='shelter' ||
      t.tourism && !['wilderness_hut','alpine_hut','chalet'].includes(t.tourism) ||
      /was:|palanut|purettu|yksityinen|raunio|tulipaikka|käymälä|opastustaulu/i.test(name)) continue;
  const hut=/päivätu(pa|vat)|varaustu(pa|vat)|autiotu(pa|vat)|vuokratu(pa|vat)|vuokrakämppä|autiokämppä|raststuga|ödestuga|reserveringsstuga|hyresstuga|dagstuga|day.trip hut|reservable hut|rental hut|open wilderness hut/i;
  if (!['wilderness_hut','alpine_hut'].includes(t.tourism) &&
      ![name,t['name:fi'],t['name:sv'],t['name:en']].some(n=>n && hut.test(n))) continue;
  if (t.landuse && !t.building && !t.tourism) continue;
  const tags=Object.fromEntries(Object.entries(t).filter(([k])=>fields.has(k)));
  rows.push({id,type,lon,lat,tags});
}
if (!rows.length) throw Error('No huts in input');
rows.sort((a,b)=>a.type.localeCompare(b.type,'en') || a.id-b.id);
const license='© OpenStreetMap contributors · ODbL 1.0 · https://www.openstreetmap.org/copyright';
writeFileSync('dist/outdoor-fihuts.json',JSON.stringify({date,license,rows})+'\n');
console.log(date,rows.length,'Finnish hut records');
