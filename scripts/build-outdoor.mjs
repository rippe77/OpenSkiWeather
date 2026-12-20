// Rebuild the small regional extracts from reviewed downloads. See DATA_SOURCES.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir,date]=process.argv.slice(2);
if (!dir || !/^\d{4}-\d\d-\d\d$/.test(date)) throw Error('Expected input directory and YYYY-MM-DD');
const read=name=>JSON.parse(readFileSync(join(dir,name),'utf8'));
function store(group,license,rows) {
  if (!rows.length) throw Error('Empty '+group+' extract');
  rows.sort((a,b)=>String(a[0]).localeCompare(String(b[0]),'en'));
  const file='dist/outdoor-'+group+'.json';
  writeFileSync(file,JSON.stringify({date,license,rows})+'\n');
  console.log(file,rows.length);
}
function catalog(file) {
  const data=read(file);
  if (data.features.length!==data.numberMatched) throw Error('Incomplete collection');
  return data.features;
}
const bc='Contains information licensed under the Open Government Licence – British Columbia';
const camps=[];
for (const {properties:p,geometry:g} of catalog('bcsitesAll')) {
  if (p.NUM_CAMP_SITES>0 && g.type==='Point')
    camps.push([p.FOREST_FILE_ID,p.PROJECT_NAME,...g.coordinates.slice(0,2),p.NUM_CAMP_SITES]);
}
store('bc',bc,camps);

// Same latitude-first polyline5 format as the ski files.
function delta(d) {
  let bits=d<0 ? ~(d<<1) : d<<1, result='';
  while (bits>=32) {
    result+=String.fromCharCode(95+(bits&31));
    bits>>>=5;
  }
  return result+String.fromCharCode(63+bits);
}
const trails=[];
for (const {properties:p,geometry:g} of catalog('bctrails')) {
  const lines=g.type==='LineString'?[g.coordinates]:g.coordinates;
  for (const [i,line] of lines.entries()) {
    let a=0,b=0,s='';
    for (const [x,y] of line) {
      const lat=Math.round(y*1e5), lon=Math.round(x*1e5);
      if (s && lat===a && lon===b) continue;
      s+=delta(lat-a)+delta(lon-b);
      a=lat; b=lon;
    }
    const label=[p.LEGAL_TRAIL_NAME,p.TRADITIONAL_NAME].filter(v=>v && v!=='<Null>').join(' · ');
    trails.push([p.HIST_TRAIL_ID+'-'+i,label,s]);
  }
}
store('historic',bc,trails);
const huts=read('wkhuts').results.bindings;
for (const [country,code] of [['Q34','se'],['Q17','jp']]) {
  const unique=new Map();
  for (const row of huts) {
    if (!row.country.value.endsWith('/'+country) || !row.class.value.endsWith('/Q182676')) continue;
    const id=row.place.value.split('/').pop();
    const [lon,lat]=row.coord.value.slice(6,-1).split(' ').map(Number);
    const stf=row.site?.value;
    if (unique.has(id) && unique.get(id)[4]) continue;
    const details={name:row.native?.value,description:row.description?.value,english:row.english?.value,
      elevation:row.height && Number(row.height.value),capacity:row.beds && Number(row.beds.value),
      operator:row.operatorLabel?.value};
    unique.set(id,[id,row.placeLabel.value,lon,lat,
      /^https:\/\/www\.svenskaturistforeningen\.se\/boende\/[a-z0-9-]+\/$/.test(stf)?stf:null,details]);
  }
  store(code,'Wikidata · CC0',[...unique.values()]);
}
