'use strict';
// The national download service publishes the summer map and aerial photos
// as PMTiles v3 and winter sheets as LV95 Cloud Optimized GeoTIFFs.
// One worker lives for one selected map. Never request an entire archive.
const originUrl='https://data.geo.admin.ch/';
const cache=new Map();
let archive, sheets, blocked=false;
async function request(url,options={}) {
  if (blocked) throw Error('Download paused');
  const res=await fetch(url,{...options,signal:AbortSignal.timeout(14000),credentials:'omit',redirect:'error'});
  if ([403,429,503].includes(res.status)) blocked=true;
  if (!res.ok) throw Error('Download failed');
  return res;
}
async function range(url,start,length) {
  if (![start,length,start+length].every(Number.isSafeInteger) || start<0 || length<=0 || length>2097152)
    throw Error('Invalid byte range');
  const key=url+'#'+start+'-'+length;
  if (cache.has(key)) return cache.get(key);
  const response=await request(url,{headers:{Range:'bytes='+start+'-'+(start+length-1)}});
  if (response.status!==206 || +response.headers.get('content-length')>length) {
    await response.body?.cancel();
    throw Error('Range not supported');
  }
  const bytes=await response.arrayBuffer();
  if (bytes.byteLength!==length) throw Error('Incomplete range');
  if (cache.size>=18) cache.delete(cache.keys().next().value);
  cache.set(key,bytes);
  return bytes;
}

// PMTiles tile IDs follow a Hilbert curve, offset by all preceding levels.
function tileId({z,x,y}) {
  let index=(4**z-1)/3;
  for (let side=2**(z-1);side>=1;side/=2) {
    const rx=(x&side)?1:0, ry=(y&side)?1:0;
    index+=side*side*((3*rx)^ry);
    if (!ry) {
      if (rx) { x=side-1-x; y=side-1-y; }
      [x,y]=[y,x];
    }
  }
  return index;
}
async function directory(gzip) {
  const stream=new Blob([gzip]).stream().pipeThrough(new DecompressionStream('gzip'));
  const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
  let p=0;
  function integer() {
    let n=0;
    for (let power=1;power<=2**49 && p<bytes.length;power*=128) {
      const b=bytes[p++];
      n+=(b&127)*power;
      if (!(b&128) && Number.isSafeInteger(n)) return n;
    }
    throw Error('Invalid directory entry');
  }
  const count=integer();
  if (!count || count>100000 || count*4>bytes.length) throw Error('Invalid directory');
  let id=0, next=0;
  const items=Array.from({length:count},()=>({id:id+=integer()}));
  for (const row of items) row.run=integer();
  for (const row of items) row.length=integer();
  for (const row of items) {
    const offset=integer();
    row.offset=offset ? offset-1 : next;
    next=row.offset+row.length;
  }
  return items;
}
async function openArchive(id) {
  const layer=id==='swiss'?'swissimage':'pixelkarte-farbe';
  const name='ch.swisstopo.'+layer;
  const url=originUrl+name+'/'+layer+'/'+name+'_3857_0.5.pmtiles';
  const head=await range(url,0,16384), view=new DataView(head);
  const offset=i=>Number(view.getBigUint64(i,true));
  if (new TextDecoder().decode(head.slice(0,7))!=='PMTiles' || view.getUint8(7)!==3 ||
      view.getUint8(97)!==2 || view.getUint8(98)!==1 || view.getUint8(99)!==3 ||
      offset(8)+offset(16)>head.byteLength) throw Error('Unknown Swiss map archive');
  const root=await directory(head.slice(offset(8),offset(8)+offset(16)));
  const leaves=new Map();
  return async tile=>{
    const target=tileId(tile);
    let list=root;
    for (let depth=0;depth<4;depth++) {
      const row=list.findLast(item=>item.id<=target);
      if (!row || (row.run && target>=row.id+row.run)) return null;
      if (row.run) {
        if (row.offset+row.length>offset(64)) throw Error('Map outside archive');
        return new Blob([await range(url,offset(56)+row.offset,row.length)],{type:'image/jpeg'});
      }
      if (row.offset+row.length>offset(48)) throw Error('Index outside archive');
      if (!leaves.has(row.offset)) {
        if (leaves.size>=8) leaves.delete(leaves.keys().next().value);
        leaves.set(row.offset,await directory(await range(url,offset(40)+row.offset,row.length)));
      }
      list=leaves.get(row.offset);
    }
    throw Error('Invalid map directory depth');
  };
}

// swisstopo's approximate WGS84 → LV95 transformation (metre accuracy).
function project(lat,lon) {
  const a=(lat*3600-169028.66)/10000,b=(lon*3600-26782.5)/10000;
  return [2600072.37+211455.93*b-10938.51*b*a-0.36*b*a*a-44.54*b*b*b,
    1200147.07+308807.95*a+3745.25*b*b+76.63*a*a-194.56*b*b*a+119.79*a*a*a];
}
async function winterSheets(box,z) {
  const scale=z>=14?25:z===13?50:z===12?100:z===11?200:500;
  const name='ch.swisstopo.landeskarte-farbe_winter_'+scale;
  const url=originUrl+'api/stac/v0.9/collections/'+name+'/items?bbox='+box.map(x=>x.toFixed(7)).join(',')+'&limit=100';
  const res=await request(url);
  if (+res.headers.get('content-length')>2097152) throw Error('Invalid sheet catalogue');
  const data=await res.json(), items=[];
  for (const f of data.features.slice(0,100)) {
    if (f.collection!==name || !/^swiss-map-raster\d+_\d+[a-z]*$/.test(f.id) ||
        f.bbox?.length!==4 || !f.bbox.every(Number.isFinite)) continue;
    const file=f.id+'_krelwinter_'+(scale/20)+'_2056.tif';
    const href=originUrl+name+'/'+f.id+'/'+file;
    if (f.assets?.[file]?.href===href) items.push({href,box:f.bbox});
  }
  if (!items.length) throw Error('No matching winter sheets');
  importScripts('vendor/geotiff.js?v=10');
  return items;
}
async function openSheet(url,metres) {
  const head=await range(url,0,16384);
  const tiff=await GeoTIFF.GeoTIFF.fromSource({
    fetch:slices=>Promise.all(slices.map(({offset,length})=>offset+length<=head.byteLength ?
      head.slice(offset,offset+length) : range(url,offset,length).then(bytes=>bytes.slice(0)))),
  });
  const image=await tiff.getImage(), [west,north]=image.getOrigin(), [dx,dy]=image.getResolution();
  const levels=await tiff.getImageCount();
  if (image.getGeoKeys().ProjectedCSTypeGeoKey!==2056 || ![west,north,dx,dy].every(Number.isFinite) ||
      dx<=0 || dy!==-dx || levels>12) throw Error('Unknown Swiss grid');
  const level=Math.max(0,Math.min(levels-1,Math.floor(Math.log2(metres/dx))));
  const im=await tiff.getImage(level);
  if (im.getSamplesPerPixel()!==3 || im.getTileWidth()>1024 || im.getTileHeight()>1024 ||
      im.getWidth()>30000 || im.getHeight()>30000) throw Error('Unknown winter raster');
  return {im,west,north,step:dx*image.getWidth()/im.getWidth()};
}
async function winter(tile,box) {
  sheets ??= winterSheets(box,tile.z);
  const n=2**tile.z, lon=x=>x/n*360-180, lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/n)))*180/Math.PI;
  const w=lon(tile.x),e=lon(tile.x+1),s=lat(tile.y+1),t=lat(tile.y);
  const metres=40075016.69*Math.cos((box[1]+box[3])*Math.PI/360)/(256*n);
  const rgba=new Uint8ClampedArray(256*256*4);
  const corners=[project(s,w),project(s,e),project(t,w),project(t,e)];
  for (const item of await sheets) {
    const [left,bottom,right,top]=item.box;
    if (w>=right || e<=left || s>=top || t<=bottom) continue;
    item.grid ??= openSheet(item.href,metres);
    const {im,west,north,step}=await item.grid;
    const xx=corners.map(([x])=>(x-west)/step), yy=corners.map(([,y])=>(north-y)/step);
    const x0=Math.max(0,Math.floor(Math.min(...xx))-1), x1=Math.min(im.getWidth(),Math.ceil(Math.max(...xx))+1);
    const y0=Math.max(0,Math.floor(Math.min(...yy))-1), y1=Math.min(im.getHeight(),Math.ceil(Math.max(...yy))+1);
    if (x1<=x0 || y1<=y0 || (x1-x0)*(y1-y0)>2097152) continue;
    const pixels=await im.readRasters({window:[x0,y0,x1,y1],interleave:true});
    for (let j=0;j<256;j++) {
      const latitude=lat(tile.y+(j+.5)/256);
      for (let i=0;i<256;i++) {
        const [u,v]=project(latitude,lon(tile.x+(i+.5)/256));
        const x=Math.floor((u-west)/step), y=Math.floor((north-v)/step);
        if (x<x0 || y<y0 || x>=x1 || y>=y1) continue;
        const p=3*((y-y0)*(x1-x0)+x-x0), k=4*(j*256+i);
        rgba[k]=pixels[p]; rgba[k+1]=pixels[p+1]; rgba[k+2]=pixels[p+2]; rgba[k+3]=255;
      }
    }
  }
  return rgba;
}
self.onmessage=async({data:{id,box,tile}})=>{
  try {
    if (!['swiss','swissTopo','swisswinter'].includes(id) || box.length!==4 || !box.every(Number.isFinite) ||
        ![tile.x,tile.y,tile.z].every(Number.isInteger) || tile.z<1 || tile.z>18 ||
        Math.min(tile.x,tile.y)<0 || Math.max(tile.x,tile.y)>=2**tile.z) throw Error('Invalid Swiss map');
    if (id==='swisswinter') {
      const pixels=await winter(tile,box);
      postMessage({pixels},[pixels.buffer]);
    } else {
      archive ??= openArchive(id);
      postMessage({blob:await (await archive)(tile)});
    }
  } catch { postMessage({blocked}); }
};
