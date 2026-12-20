'use strict';
// Keep the overview readable while additional zoom levels are downloading.
const areaMaps = (() => {
  const cap=16000;
  function topoURL(bounds,detail) {
    const [w,s,e,n]=skiData.extent(bounds);
    const box=[s,w,n,e].map(x=>x.toFixed(6)).join(',');
    let roads='motorway|trunk|primary|secondary|tertiary|unclassified';
    if (detail>=0) roads+='|residential|track|path';
    if (detail>0) roads+='|service|footway|cycleway|bridleway|steps';
    const query='[out:json][timeout:25][bbox:'+box+'];('+
      'way["highway"~"^('+roads+')$"]["area"!="yes"];'+
      'way["waterway"~"^(river|canal|stream)$"];way["natural"="water"];'+
      'way["railway"="rail"];node["place"~"^(city|town|village|hamlet|locality)$"]["name"];'+
      'node["natural"="peak"]["name"];);out geom('+box+') '+cap+';';
    return 'https://overpass.openstreetmap.fr/api/interpreter?'+new URLSearchParams({data:query});
  }
  function vectorData(data) {
    if (data.remark || !Array.isArray(data.elements)) throw Error('Incomplete topo response');
    const parts=[];
    for (const item of data.elements) {
      const t=item.tags||{};
      const kind=item.type==='node' ? 'label' : t.natural==='water'?'lake': t.waterway?'river':t.railway?'rail':
        ['path','track','footway','steps','bridleway','cycleway'].includes(t.highway)?'path':'road';
      const name=typeof t.name==='string'? t.name.trim().slice(0,55):'';
      if (kind==='label' && !name) continue;
      let part=[];
      function end() {
        if (part.length>=4 || kind==='label' && part.length===2) {
          const closed=kind==='lake' && part[0]===part.at(-2) && part[1]===part.at(-1);
          parts.push([kind==='lake' && !closed?'river':kind,part,kind==='label'?name:'']);
        }
        part=[];
      }
      for (const ll of item.geometry||[item]) {
        if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lon) ||
            Math.abs(ll.lat)>85.0511 || Math.abs(ll.lon)>180) { end(); continue; }
        const [x,y]=world({lat:ll.lat,lng:ll.lon});
        part.push(Math.round(x*1e8),Math.round(y*1e8));
      }
      end();
    }
    const partial=data.elements.length>=cap;
    if (!parts.length) throw Error('No topo features in the area');
    return {blob:new Blob([JSON.stringify(parts)],{type:'application/json'}),count:parts.length,partial,at:Date.now()};
  }
  async function topography(area,signal) {
    return apiMonitor.fetchJSON(topoURL(area.bounds,area.zoom>=14 ? 1 : area.detail),AbortSignal.any([signal,AbortSignal.timeout(35000)]),
      {provider:'© OpenStreetMap contributors',label:'Offline topography',format:'response'},async response=>{
        const limit=30*1024*1024;
        if (+response.headers.get('Content-Length')>limit) throw Error('Topo response too large');
        const text=await response.text();
        if (text.length>limit) throw Error('Topo response too large');
        return vectorData(JSON.parse(text));
      });
  }
  const canvas=()=>{
    const el=document.createElement('canvas');
    el.width=el.height=256;
    return el.getContext('2d',{willReadFrequently:true});
  };
  function encode(pixels) {
    const ctx=canvas();
    ctx.putImageData(new ImageData(pixels,256,256),0,0);
    return new Promise((ok,fail)=>ctx.canvas.toBlob(blob=>blob?ok(blob):fail(Error('Image encoding failed')),'image/webp',.88));
  }
  // Count pixels inside the actual selection, excluding tile padding.
  function coverage(tile,bounds,rgba) {
    const box=bounds.map((v,i)=>Math.min(256,Math.max(0,Math.round((v*2**tile.z-(i%2?tile.y:tile.x))*256))));
    const [w,n,e,s]=box;
    const total=(e-w)*(s-n);
    if (!rgba) return [0,total];
    let count=0;
    for (let y=n;y<s;y++) for (let x=w;x<e;x++) if (rgba[(y*256+x)*4+3]) count++;
    return [count,total];
  }
  async function capture(area,options,signal,step) {
    const [w,n,e,s]=area.bounds;
    const frame=await scenes.forArea(options.scene,coords((w+e)/2,(n+s)/2),signal,options.pass);
    if (!frame) throw Error('Image unavailable');
    let valid=0,total=0;
    const tiles={},queue=[...area.tiles];
    async function next() {
      while (queue.length) {
        signal.throwIfAborted();
        const tile=queue.shift();
        let pixels;
        try {
          const result=await scenes.render(frame,tile,signal);
          signal.throwIfAborted();
          const blob=await encode(result.pixels);
          tiles[tile.x+'/'+tile.y]=blob;
          pixels=result.pixels;
        } catch { signal.throwIfAborted(); }
        const [count,size]=coverage(tile,area.bounds,pixels);
        valid+=count; total+=size;
        step();
      }
    }
    await Promise.all([next(),next()]);
    if (!valid) throw Error('No imagery on this pass');
    return {pass:frame.pass,t:frame.t,tiles,valid,total,partial:valid<total};
  }
  async function save(area,options,old,signal,step) {
    const result={topo:old?.topo,image:old?.image,failed:[]};
    // Keep an earlier successful layer intact when an optional provider fails.
    for (const key of ['topo','image']) {
      if (!(key==='topo'?options.topo:options.scene)) continue;
      if (key==='image' && options.scene==='current' && old?.image && !old.image.partial) continue;
      const task=AbortSignal.any([signal,AbortSignal.timeout(key==='topo'?36000:150000)]);
      try {
        const value=key==='topo' ? await topography(area,task) : await capture(area,options,task,step);
        const prior=old?.[key];
        if (prior && value.partial && (!prior.partial || (key==='image'?prior.valid>=value.valid:prior.count>=value.count)))
          throw Error('Incomplete replacement');
        result[key]=value;
      } catch {
        signal.throwIfAborted();
        result.failed.push(key);
      }
    }
    if (options.local?.length) {
      result.local={};
      for (const id of options.local) {
        const before=old?.local?.[id];
        try {
          const value=await areaLocal.save(area,id,before,signal,step);
          if (!value.valid) throw Error('No local coverage');
          result.local[id]=value;
        } catch {
          signal.throwIfAborted();
          if (before) result.local[id]=before;
          result.failed.push(id);
        }
      }
    }
    return result;
  }
  function report(area,maps,options,meta) {
    const rows=[['Terrain · 2D and 3D',area.tiles.length+'/'+area.tiles.length+' tiles'],
      ['Weather',area.points.length+1+' samples'],['Ski map',meta.skiIncluded?(meta.skiRetained?'Kept earlier data':'Loaded'):'Unavailable',!meta.skiIncluded||meta.skiRetained]];
    if (meta.outdoorIncluded || meta.outdoorPartial)
      rows.push(['Outdoor',meta.outdoorPartial?'Partial coverage':'Loaded',!!meta.outdoorPartial]);
    for (const key of ['topo','image']) {
      if (!(key==='topo'?options?.topo:options?.scene)) continue;
      const item=maps?.[key], failed=maps?.failed?.includes(key);
      const note=!item?'Unavailable':key==='topo'?item.count+' features'+(item.partial?' · Partial':''):
        Math.floor(100*item.valid/item.total)+'% pixels · '+date(item);
      rows.push([key==='topo'?(options.mono?'Monochrome':'Outdoor topo'):'Sentinel-2',note+(failed&&item?' · Kept earlier data':''),!!(failed||item?.partial||!item)]);
    }
    for (const id of options?.local || []) {
      const item=maps?.local?.[id], failed=maps?.failed?.includes(id);
      const note=item ? Math.floor(100*item.valid/item.total)+'% pixels · z'+item.z+
        ' · '+areaLocal.sizeLabel(item.bytes) : '0% · Unavailable';
      rows.push([topoMaps.get(id).title,note+((item?.retained || (failed && item))?' · Kept earlier data':''),
        !!(failed||item?.partial||item?.retained||!item)]);
    }
    return rows;
  }
  const date=image=>new Date(image.t).toISOString().slice(0,16).replace('T',' ')+' UTC';
  function summary(rows) {
    const details=document.createElement('details'),title=document.createElement('summary'),ul=document.createElement('ul');
    const partial=rows.some(r=>r[2]);
    title.textContent=partial?'Coverage · Check missing data':'Saved coverage';
    if (partial) title.className='partial';
    details.open=partial;
    for (const [label,value,warn] of rows) {
      const li=document.createElement('li');
      li.textContent=label+' · '+value;
      if (warn) li.className='partial';
      ul.append(li);
    }
    details.append(title,ul);
    return details;
  }
  const drawings=new WeakMap();
  function vectors(blob) {
    if (!drawings.has(blob)) drawings.set(blob,blob.text().then(text=>{
      const order=['lake','river','path','rail','road','label'];
      return JSON.parse(text).map(([kind,points,name])=>{
        let w=Infinity,n=Infinity,e=-Infinity,s=-Infinity;
        for (let i=0;i<points.length;i+=2) {
          w=Math.min(w,points[i]); e=Math.max(e,points[i]);
          n=Math.min(n,points[i+1]); s=Math.max(s,points[i+1]);
        }
        return {kind,points,name,w,n,e,s};
      }).sort((a,b)=>order.indexOf(a.kind)-order.indexOf(b.kind));
    }));
    return drawings.get(blob);
  }
  async function drawTopo(ctx,{x,y,z},blob) {
    const data=await vectors(blob),scale=(2**z)*256/1e8;
    const left=x*256,top=y*256;
    ctx.save();
    ctx.fillStyle='rgba(185,215,164,.23)';
    ctx.fillRect(0,0,256,256);
    ctx.lineJoin=ctx.lineCap='round';
    const occupied=new Set();
    for (const {kind,points,name,w,n,e,s} of data) {
      const pad=name?100:4;
      if (e*scale<left-pad || w*scale>left+256+pad || s*scale<top-pad || n*scale>top+256+pad) continue;
      if (name) {
        const cell=Math.floor(w*scale/100)+'/'+Math.floor(n*scale/18);
        if (occupied.has(cell)) continue;
        occupied.add(cell);
        const u=w*scale-left,v=n*scale-top;
        ctx.font='600 12px system-ui'; ctx.textAlign='center';
        ctx.lineWidth=3; ctx.strokeStyle='#fffef4'; ctx.fillStyle='#192d26';
        ctx.strokeText(name,u,v,142); ctx.fillText(name,u,v,142);
        continue;
      }
      ctx.beginPath();
      for (let i=0;i<points.length;i+=2)
        ctx.lineTo(points[i]*scale-left,points[i+1]*scale-top);
      if (kind==='lake') { ctx.fillStyle='#96cfe2'; ctx.fill(); }
      if (kind==='road') {
        ctx.strokeStyle='#79654b'; ctx.lineWidth=3; ctx.stroke();
        ctx.strokeStyle='#fff5cd'; ctx.lineWidth=1.65;
      } else {
        ctx.lineWidth=1.2;
        ctx.strokeStyle=kind==='rail'?'#484c4e':kind==='path'?'#885637':'#388cb5';
        if (kind==='path' || kind==='rail') ctx.setLineDash(kind==='path'?[3,3]:[7,2]);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
  // 3D can use a coarser camera zoom than the saved DEM. Assemble only
  // overlapping children, leaving missing terrain outside the pack empty.
  function children({x,y,z},pack) {
    const factor=2**(pack.area.z-z);
    if (factor<1 || factor>4) return [];
    const size=256/factor,tiles=[];
    for (let j=0;j<factor;j++) for (let i=0;i<factor;i++) {
      const tile={x:x*factor+i,y:y*factor+j,z:pack.area.z};
      const id=tile.x+'/'+tile.y;
      if (pack.tiles[id]) tiles.push({tile,id,left:i*size,top:j*size,size,factor});
    }
    return tiles;
  }
  async function height(address,pack) {
    if (address.z>pack.area.z && pack.levels?.length) return (await terrainData.get(address,undefined,pack)).heights;
    const parts=children(address,pack);
    if (!parts.length) return null;
    if (address.z===pack.area.z) return (await terrainData.get(address,undefined,pack)).heights;
    const output=new Float32Array(65536).fill(NaN);
    for (const {tile,left,top,size,factor} of parts) {
      const {heights}=await terrainData.get(tile,undefined,pack);
      for (let j=0;j<size;j++) for (let i=0;i<size;i++)
        output[(top+j)*256+left+i]=heights[(j*256+i)*factor];
    }
    return output;
  }
  async function overlay(ctx,address,key,pack,native=true) {
    if (key==='savedTopo' || key==='savedMono') {
      await drawTopo(ctx,address,pack.maps.topo.blob);
      if (key==='savedMono') {
        const image=ctx.getImageData(0,0,256,256), pixels=image.data;
        for (let i=0;i<pixels.length;i+=4)
          pixels[i]=pixels[i+1]=pixels[i+2]=.213*pixels[i]+.715*pixels[i+1]+.072*pixels[i+2];
        ctx.putImageData(image,0,0);
      }
      return;
    }
    if (pack.levels?.some(r=>r.kind===key && r.done && r.z<=address.z)) {
      const hit=await deviceStore.detailTile(pack,key,address);
      if (hit) {
        const side=256/hit.factor, bitmap=await createImageBitmap(hit.blob);
        try { ctx.drawImage(bitmap,(address.x%hit.factor)*side,(address.y%hit.factor)*side,side,side,0,0,256,256); }
        finally { bitmap.close(); }
        return;
      }
    }
    if (pack.maps?.local?.[key]) return areaLocal.draw(ctx,address,pack.maps.local[key],native);
    if (key!=='savedImage') return;
    if (address.z>pack.area.z) return areaLocal.draw(ctx,address,{z:pack.area.z,tiles:pack.maps.image.tiles},false);
    for (const {id,left,top,size} of children(address,pack)) {
      const blob=pack.maps.image.tiles[id];
      if (!blob) continue;
      const bitmap=await createImageBitmap(blob);
      try { ctx.drawImage(bitmap,left,top,size,size); }
      finally { bitmap.close(); }
    }
  }
  function credit(key) {
    if (offlinePack.options?.local?.includes(key) || offlinePack.maps?.local?.[key]) return topoMaps.get(key).credit+' · '+demCredit;
    if (key==='savedTopo' || key==='savedMono') return '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors · ODbL</a> · '+demCredit;
    if (key==='savedImage') return baseCredit('sentinel')+' · '+date(offlinePack.maps.image)+' · '+demCredit;
    return demCredit;
  }
  function menu(pack) {
    const el=$('basemap');
    el.replaceChildren(new Option('Shaded relief','relief'));
    if (pack.maps?.topo) {
      el.add(new Option('Outdoor topo','savedTopo'));
      el.add(new Option('Monochrome','savedMono'));
    }
    if (pack.maps?.image) el.add(new Option('Sentinel-2 · '+date(pack.maps.image),'savedImage'));
    const local=(pack.options?.local || Object.keys(pack.maps?.local || {}))
      .filter(id=>pack.maps?.local?.[id] || pack.levels?.some(r=>r.kind===id && r.done));
    for (const key of local) el.add(new Option(topoMaps.get(key).title,key));
    el.value=pack.options?.mono && pack.maps?.topo?'savedMono':pack.maps?.image?'savedImage':local[0] || (pack.maps?.topo?'savedTopo':'relief');
    document.body.classList.toggle('saved-maps',el.options.length>1);
    el.onchange=()=>{
      if (map.hasLayer(base)) map.removeLayer(base);
      base.options.key=el.value;
      base.options.kind=reliefKind();
      base.options.attribution=credit(el.value);
      if (relief) relief.schedule();
      else base.addTo(map);
    };
  }
  return {save,report,summary,date,coverage,encode,vectorData,topoURL,overlay,height,menu,credit};
})();
