'use strict';
// Decode only the COG blocks intersecting the camera. The page owns all
// network I/O, cancellation and persistent storage, including range checks.
importScripts('vendor/geotiff.js?v=10','vendor/proj4.js?v=10');
const replies = new Map(), files = new Map(), blocks = new Map();
let serial = 0, current = 0, memory = 0;
function range(id,band,offset,length,version) {
  if (version !== current) throw Error('View changed');
  return new Promise((ok,fail)=>{
    const seq = ++serial;
    replies.set(seq,{ok,fail});
    postMessage({seq,id,band,offset,length,version});
  });
}
function open(g,band,version) {
  const key = g.id + '/' + band;
  if (files.has(key)) return files.get(key);
  const task = (async()=>{
    const head = await range(g.id,band,0,32768,version);
    const tiff = await GeoTIFF.GeoTIFF.fromSource({
      fetch:slices=>Promise.all(slices.map(({offset,length})=>offset+length<=head.byteLength ?
        head.slice(offset,offset+length) : range(g.id,band,offset,length,current))),
    });
    const main = await tiff.getImage(), size = band==='SCL' ? 5490 : 10980;
    const [west,north] = main.getOrigin();
    const [dx,dy] = main.getResolution();
    if (main.getWidth()!==size || main.getHeight()!==size || dx!==109800/size || dy!==-dx ||
        main.getGeoKeys().ProjectedCSTypeGeoKey!==g.epsg || ![west,north].every(Number.isFinite))
      throw Error('Unexpected image grid');
    const project = proj4('EPSG:4326','+proj=utm +zone='+(g.epsg%100)+(g.epsg>=32700?' +south':'')+
      ' +datum=WGS84 +units=m +no_defs');
    return {key,tiff,project,west,north,size,levels:await tiff.getImageCount()};
  })();
  files.set(key,task);
  if (files.size>20) files.delete(files.keys().next().value);
  task.catch(()=>{if (files.get(key)===task) files.delete(key);});
  return task;
}
async function overview(file,metres) {
  const level = Math.min(file.levels-1,Math.max(0,Math.floor(Math.log2(metres*file.size/109800))));
  const im = await file.tiff.getImage(level);
  const size = im.getWidth(), tile = im.getTileWidth();
  if (size>file.size || size!==im.getHeight() || tile>1024 || tile!==im.getTileHeight() || tile<128 ||
      im.getSamplesPerPixel()!==(file.size===5490 ? 1 : 3)) throw Error('Unexpected image layout');
  return {im,size,tile,key:file.key+'/'+level,scale:size/109800};
}
function block(info,i,j) {
  const {im,size,tile,key} = info;
  const name = key+'/'+i+'/'+j;
  const old = blocks.get(name);
  if (old) { blocks.delete(name); blocks.set(name,old); return old.task; }
  const x = i*tile, y = j*tile, right = Math.min(size,x+tile), bottom = Math.min(size,y+tile);
  const task = im.readRasters({window:[x,y,right,bottom],interleave:true});
  const bytes = (right-x)*(bottom-y)*im.getSamplesPerPixel();
  blocks.set(name,{task,bytes});
  memory += bytes;
  while (memory>36*1048576) {
    const first = blocks.keys().next().value;
    memory -= blocks.get(first).bytes;
    blocks.delete(first);
  }
  task.catch(()=>{
    if (blocks.get(name)?.task===task) { memory-=bytes; blocks.delete(name); }
  });
  return task;
}
// SCL categories 8–10 are clouds, 3 is cloud shadow and 11 is snow/ice.
// Score a 6 km square around the skier, not the entire 110 km granule.
async function snowCheck(g,center,version) {
  const file = await open(g,'SCL',version);
  const {im,scale,size} = await overview(file,180);
  const [x,y] = file.project.forward([center[1],center[0]]);
  const cx = Math.floor((x-file.west)*scale), cy = Math.floor((file.north-y)*scale);
  const d = Math.round(3000*scale);
  const window = [Math.max(0,cx-d),Math.max(0,cy-d),Math.min(size,cx+d),Math.min(size,cy+d)];
  if (window[0]>=window[2] || window[1]>=window[3]) throw Error('Outside scene');
  const pixels = await im.readRasters({window,interleave:true});
  let cloud = 0, snow = 0, valid = 0;
  for (const p of pixels) {
    if (p<=1 || p>11) continue;
    valid++;
    if (p===3 || (p>=8 && p<=10)) cloud++;
    if (p===11) snow++;
  }
  if (valid < d*d) throw Error('Too little coverage');
  return {snow:100*snow/valid,cloud:100*cloud/valid};
}
const latitude = v=>Math.atan(Math.sinh(Math.PI*(1-2*v)))*180/Math.PI;
async function render({x,y,z},parts,version) {
  const n = 2**z, w = x*360/n-180, e = (x+1)*360/n-180;
  const top = latitude(y/n), bottom = latitude((y+1)/n);
  const metres = 156543.033928*Math.cos((top+bottom)*Math.PI/360)/n;
  const pixels = new Uint8ClampedArray(256*256*4);
  let count = 0;
  for (const g of parts) {
    if (version!==current) throw Error('View changed');
    const [left,south,right,north] = g.b;
    if (w>=right || e<=left || top<=south || bottom>=north) continue;
    try {
      const file = await open(g,'TCI',version);
      const info = await overview(file,metres);
      const {scale,size,tile} = info;
      // A regular projection mesh avoids a full UTM conversion per pixel.
      const mesh = Array.from({length:17},(_,j)=>Array.from({length:17},(_,i)=>{
        const [u,v] = file.project.forward([w+(e-w)*i/16,latitude((y+j/16)/n)]);
        return [(u-file.west)*scale,(file.north-v)*scale];
      }));
      const points = mesh.flat(), xs = points.map(p=>p[0]), ys = points.map(p=>p[1]);
      const loaded = new Map(), jobs = [];
      const start = a=>Math.max(0,Math.floor(Math.min(...a)/tile));
      const end = a=>Math.floor(Math.min(size-1,Math.max(...a))/tile);
      for (let j=start(ys);j<=end(ys);j++) for (let i=start(xs);i<=end(xs);i++) {
        if (version!==current) throw Error('View changed');
        jobs.push(block(info,i,j).then(data=>loaded.set(j*128+i,data),()=>{}));
      }
      await Promise.all(jobs);
      if (version!==current) throw Error('View changed');
      for (let j=0;j<256;j++) {
        const row = j>>4, fy = (j%16+0.5)/16;
        for (let i=0;i<256;i++) {
          const at = (j*256+i)*4;
          if (pixels[at+3]) continue;
          const col = i>>4, fx = (i%16+0.5)/16;
          const a=mesh[row][col], b=mesh[row][col+1], c=mesh[row+1][col], d=mesh[row+1][col+1];
          const u = Math.floor((a[0]*(1-fx)+b[0]*fx)*(1-fy)+(c[0]*(1-fx)+d[0]*fx)*fy);
          const v = Math.floor((a[1]*(1-fx)+b[1]*fx)*(1-fy)+(c[1]*(1-fx)+d[1]*fx)*fy);
          if (u<0 || v<0 || u>=size || v>=size) continue;
          const data = loaded.get(Math.floor(v/tile)*128+Math.floor(u/tile));
          if (!data) continue;
          const k = ((v%tile)*data.width+u%tile)*3;
          if (!data[k] && !data[k+1] && !data[k+2]) continue;
          pixels[at]=data[k]; pixels[at+1]=data[k+1]; pixels[at+2]=data[k+2]; pixels[at+3]=255;
          count++;
        }
      }
      if (count===65536) break;
    } catch { /* Another granule of this same pass may cover the gap. */ }
  }
  if (!count) throw Error('No image at this location');
  return {pixels,count};
}
onmessage = async ({data})=>{
  if (data.seq) {
    const r = replies.get(data.seq);
    replies.delete(data.seq);
    if (data.bytes) r?.ok(data.bytes);
    else r?.fail(Error('Missing image data'));
    return;
  }
  const {ticket,version,part,center,address,parts} = data;
  if (!ticket) { current=version; return; }
  try {
    const value = part ? await snowCheck(part,center,version) : await render(address,parts,version);
    postMessage({ticket,value},value.pixels ? [value.pixels.buffer] : []);
  } catch (error) { postMessage({ticket,error:error.message}); }
};
