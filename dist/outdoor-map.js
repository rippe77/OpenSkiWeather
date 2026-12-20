'use strict';
const outdoorMap = (() => {
  const {layers,names,sources,places,access}=outdoorData;
  const canvas=$('outdoorCanvas'), status=$('outdoorStatus'), savedKey='luode-outdoor-v1';
  const selected=new Set(), controlRows=new Map(), credits=new Set();
  let activeRegion, controller, timer, signature, ready=false, lines=[], marks=[], shown=[], renderTask;
  const node=(type,value,style)=>{
    const el=document.createElement(type);
    el.textContent=value;
    if (style) el.className=style;
    return el;
  };
  function link([title,url]) {
    const a=node('a',title+' ');
    a.insertAdjacentHTML('beforeend',icon('external-link'));
    a.href=url;
    a.target='_blank';
    a.rel='noopener noreferrer';
    return a;
  }
  function regionAt(center) {
    return outdoorData.region(center,regionalBulletins.country(center));
  }
  function local(region) {
    const signature=JSON.stringify(region);
    if (activeRegion===signature) return;
    activeRegion=signature;
    const entries=[...region.ids.map(key=>key==='bc'?['BC recreation sites',sources.bc[1]]:
      key==='historic'?['Historic trails of BC',sources.historic[1]]:sources[key]),...region.links];
    const list=$('outdoorLocal');
    list.hidden=!entries.length;
    list.replaceChildren(node('strong','Local sources'),...entries.map(link));
    const finland=region.ids.includes('fi');
    $('finlandHutsHint').hidden=!finland;
    if (finland) {
      const file=node('a','Download Finnish hut data · ODbL');
      file.href='outdoor-fihuts.json';
      file.download='outdoor-fihuts.json';
      list.append(file);
    }
    controlRows.get('historic').row.hidden=!region.ids.includes('historic');
    controlRows.get('closure').row.hidden=!region.ids.includes('ch');
  }
  function toggle(k) {
    if (!selected.delete(k)) selected.add(k);
    if (!offlineMode) try { localStorage.setItem(savedKey,JSON.stringify([...selected])); } catch {}
    sync();
    if (!offlineMode) browseOffline.remember();
    routeProfile.checkLayers();
    refresh(true);
  }
  function sync() {
    $('sledLegend').hidden=!selected.has('sled');
    for (const [k,{label,button}] of controlRows) {
      label.setAttribute('aria-pressed',String(selected.has(k)));
      syncLayerToggle(button,layers[k][0],selected.has(k));
    }
  }
  function setup() {
    const titles={hike:'Routes',hut:'Huts & camping',water:'Points of interest'};
    const list=$('outdoorRows');
    for (const k of names) {
      if (titles[k]) list.append(node('h3',titles[k]));
      const [name,glyph,colour]=layers[k];
      const row=node('div','','layer-row'), label=node('button',''), button=node('button','');
      const badge=node('span',glyph,'outdoor-symbol');
      badge.setAttribute('aria-hidden','true');
      badge.style.background=colour;
      label.append(badge,name);
      label.onclick=button.onclick=()=>toggle(k);
      row.append(label,button);
      list.append(row);
      if (k==='sled') {
        const legend=node('div','');
        legend.id='sledLegend';
        legend.hidden=true;
        label.setAttribute('aria-describedby',legend.id);
        for (const [mode,[title,colour]] of Object.entries(outdoorData.sledStyles)) {
          const key=node('span',title);
          const swatch=node('i','');
          swatch.style.borderColor=colour;
          if (mode==='ice') swatch.style.borderTopStyle='dashed';
          key.prepend(swatch);
          legend.append(key);
        }
        legend.append(node('p','Check permits, closures and ice locally. Some crossings are unmarked.'));
        list.append(legend);
      }
      if (k==='cabin') {
        const hint=node('p','Finland · Includes open, day, reservable and rental huts.');
        hint.id='finlandHutsHint';
        hint.hidden=true;
        label.setAttribute('aria-describedby',hint.id);
        list.append(hint);
      }
      controlRows.set(k,{row,label,button});
    }
    if (!offlineMode) try {
      const shared=mapLink.initial?.params.get('outdoor');
      const flags=shared==null ? JSON.parse(localStorage.getItem(savedKey)||'[]') : shared.split(',');
      for (const k of flags) if (names.includes(k)) selected.add(k);
    } catch {}
    $('closeOutdoor').onclick=()=>$('outdoorDialog').close();
    $('outdoorDialog').onkeydown=event=>{ if (event.key==='Escape') event.stopPropagation(); };
    $('outdoorPoint').onclick=()=>{
      $('outdoorDialog').close();
      pinInspection($('outdoorPoint').position,false);
    };
    sync();
    ready=true;
    window.addEventListener('online',()=>refresh(true));
    const checkClosures=()=>{
      if (selected.has('closure') && !document.hidden) refresh(true);
    };
    setInterval(checkClosures,30*60000);
    document.addEventListener('visibilitychange',checkClosures);
  }
  function restore(pack) {
    selected.clear();
    for (const k of pack?.selection||[]) if (names.includes(k)) selected.add(k);
    sync();
    refresh(true);
  }
  function moving() {
    controller?.abort();
    clearTimeout(timer);
    cancelAnimationFrame(renderTask);
    signature=null;
    canvas.hidden=true;
    shown=[];
  }
  const enabled=f=>selected.has(f.k);
  function refresh(force=false) {
    if (!ready || movingMap || offlineMode && !offlinePack) return;
    const region=offlinePack?.outdoor?.region || regionAt(localNet.center());
    local(region);
    const view=skiData.extent(box()), zoom=glReady?gl.getZoom()+1:map.getZoom();
    const finland=region.ids.includes('fi');
    const minZoom=k=>finland && k==='cabin' ? skiData.minZoom : layers[k][3];
    const flags=new Set([...selected].filter(k=>zoom>=minZoom(k) && (k!=='closure'||region.ids.includes('ch')) &&
      (k!=='historic'||region.ids.includes('historic'))));
    const key=[...view,zoom,glReady,!!relief,...flags,...region.ids].join('/');
    if (!force && signature===key) return;
    moving();
    signature=key;
    const hadFeatures=lines.length || marks.length;
    lines=[]; marks=[];
    if (hadFeatures) renderInspection();
    updateCredits([]);
    if (glReady) drawGL([]);
    const zoomIn=[...selected].some(k=>!controlRows.get(k).row.hidden && zoom<minZoom(k));
    if (!selected.size || !flags.size && !zoomIn) {
      status.textContent='Tap a line for its profile or a symbol for details.';
      return;
    }
    // Bound wide or tilted views without losing every route at the centre.
    let clipped=false;
    for (const [i,limit] of [[0,3],[1,1.8]]) {
      const span=view[i+2]-view[i];
      if (span<=limit) continue;
      view[i]+=(span-limit)/2;
      view[i+2]=view[i]+limit;
      clipped=true;
    }
    const hint=clipped?'Showing the centre. Zoom in for full coverage.':zoomIn?'Zoom in for more detail.':'';
    if (!flags.size) {
      status.textContent=hint || 'Zoom in or select a local layer.';
      return;
    }
    if (offlineMode && !offlinePack.outdoor) {
      status.textContent='No Outdoor data saved. Update this area online.';
      return;
    }
    const signal=(controller=new AbortController()).signal;
    status.textContent='Loading Outdoor data…';
    timer=setTimeout(async()=>{
      const preview=files=>{
        cancelAnimationFrame(renderTask);
        renderTask=requestAnimationFrame(()=>{
          if (!signal.aborted) draw(files,flags,view,finland);
        });
      };
      try {
        const result=await outdoorCache.load(view,flags,region.ids,signal,preview,offlinePack?.outdoor);
        if (signal.aborted) return;
        cancelAnimationFrame(renderTask);
        draw(result.files,flags,view,finland);
        const count=marks.length+lines.length;
        status.textContent=[count ? count.toLocaleString('en')+' points & sections.' : 'No features in this view.',
          result.missing || result.partial ? 'Partial coverage.' : '',result.stale ? 'Showing older data.' : '',
          result.files.some(f=>f.group==='closure')?'Red closures · Teal detours. Check with FEDRO.':'',
          flags.has('historic')?'Historical records only. Access unknown.':'',hint].filter(Boolean).join(' ');
      } catch {
        if (!signal.aborted) status.textContent='Outdoor data unavailable. Try again after zooming in.';
      }
    },force ? 60 : 350);
  }
  function updateCredits(rows) {
    const next=new Set(rows.map(f=>f.source));
    const credit=id=>'<a href="'+sources[id][1]+'" target="_blank" rel="noopener noreferrer">'+
      (id==='osm'?'© OpenStreetMap':sources[id][0].split(' · ')[0])+'</a>';
    for (const id of credits) if (!next.has(id)) {
      map.attributionControl?.removeAttribution(credit(id));
      credits.delete(id);
    }
    for (const id of next) if (!credits.has(id)) {
      map.attributionControl?.addAttribution(credit(id));
      credits.add(id);
    }
  }
  function entries(files,flags,view,finland) {
    const seen=new Set(), output=[];
    // Prefer live OSM tags over the national fallback for the same object.
    const ordered=finland ? [...files].sort((a,b)=>Number(a.group==='fihuts')-Number(b.group==='fihuts')) : files;
    for (const file of ordered) {
      for (const f of file.rows) {
        if (seen.has(f.id) || !flags && f.line?.length!==1) continue;
        const type=finland && outdoorData.finnishHut(f);
        const k=type && (!flags || flags.has('cabin')) ? 'cabin':f.k;
        if (flags && !flags.has(k) && !(f.source==='it' && flags.has('start'))) continue;
        if (f.encoded && !skiData.intersects(f,view)) continue;
        const line=outdoorData.lineFor(f);
        let w=Infinity,s=Infinity,e=-Infinity,n=-Infinity;
        for (const [x,y] of line) {
          w=Math.min(w,x); s=Math.min(s,y); e=Math.max(e,x); n=Math.max(n,y);
        }
        const bounds=[w,s,e,n];
        if (!skiData.intersects({bounds},view)) continue;
        seen.add(f.id);
        const [kind,,normal]=layers[k];
        const colour=f.sled ? outdoorData.sledStyles[f.sled][1] : f.detour?'#008078':normal;
        const title=f.sled ? 'Snowmobile · '+outdoorData.sledStyles[f.sled][0] : kind;
        output.push({...f,...type,k,line,outdoor:true,at:file.at,kind:title,colour,bounds,type:0,parts:[line]});
      }
    }
    // Give local records and closure notices priority over overlapping lines.
    return output.sort((a,b)=>priority(a)-priority(b));
  }
  function priority(f) {
    if (f.sled==='ice' || f.sled==='permit') return 1;
    return f.k==='closure'?0 : f.k==='cabin' && f.englishType?1 : f.k==='path'?5 : f.source==='osm'?3 :
      f.source==='huts'?1 : ['se','jp'].includes(f.source)?4:2;
  }
  // Keep even short connectors in the line network. Thin the strokes at
  // overview scales so adjacent trails are still distinguishable.
  const casing=z=>Math.min(2,1+z-skiData.minZoom);
  function stroke(k,z) {
    return k==='closure'?5:k==='path'?1.6:Math.min(3,1.4+.8*(z-skiData.minZoom));
  }
  function drawGL(features) {
    const id='luode-outdoors', source=gl.getSource(id);
    if (!source && !features.length) return;
    const z=gl.getZoom()+1;
    const data={type:'FeatureCollection',features:features.map(f=>({type:'Feature',
      properties:{colour:f.colour,width:stroke(f.k,z),casing:casing(z),ice:f.sled==='ice'},
      geometry:{type:'LineString',coordinates:f.line}}))};
    if (source) return source.setData(data);
    gl.addSource(id,{type:'geojson',data,maxzoom:16,tolerance:.45});
    for (const part of ['edge','path','ice']) {
      const edge=part==='edge', ice=part==='ice';
      gl.addLayer({id:id+'-'+part,source:id,type:'line',layout:{'line-cap':'round','line-join':'round'},
        ...(!edge && {filter:['==',['get','ice'],ice]}),
        paint:{'line-color':edge?'#ffffffb0':['get','colour'],'line-width':['+',edge?['get','casing']:0,['get','width']],
          ...(ice && {'line-dasharray':[2,2]})}},
        gl.getLayer('luode-gpx-edge')?'luode-gpx-edge':undefined);
    }
  }
  function draw(files,flags,view,finland) {
    const rows=entries(files,flags,view,finland);
    updateCredits(rows);
    lines=rows.filter(f=>f.line.length>1);
    marks=rows.filter(f=>f.line.length===1);
    const size=map.getSize(), ratio=Math.min(devicePixelRatio,2);
    canvas.width=size.x*ratio; canvas.height=size.y*ratio;
    const ctx=canvas.getContext('2d');
    ctx.scale(ratio,ratio);
    ctx.lineJoin=ctx.lineCap='round';
    const center=(glReady?gl:map).getCenter().lng;
    function project([lon,lat]) {
      const p=screenPoint(L.latLng(lat,lon+360*Math.round((center-lon)/360)));
      return p && Number.isFinite(p.x+p.y) && !(relief && p.x===-1 && p.y===-1) ? p : null;
    }
    const ordered=lines.slice().reverse();
    if (glReady) drawGL(ordered);
    else for (const f of ordered) {
      ctx.beginPath();
      let last;
      for (const coord of f.line) {
        const p=project(coord);
        if (p && last) ctx.lineTo(p.x,p.y);
        else if (p) ctx.moveTo(p.x,p.y);
        last=p;
      }
      const width=stroke(f.k,map.getZoom());
      ctx.strokeStyle='#ffffffb0'; ctx.lineWidth=width+casing(map.getZoom()); ctx.stroke();
      ctx.strokeStyle=f.colour; ctx.lineWidth=width;
      if (f.sled==='ice') ctx.setLineDash([2*width,2*width]);
      else if (f.k==='path' || f.k==='winter') ctx.setLineDash([6,4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    shown=[];
    const occupied=new Map();
    ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.font='bold 13px system-ui, sans-serif';
    for (const f of marks) {
      const p=project(f.line[0]);
      if (!p || p.x<0 || p.y<0 || p.x>size.x || p.y>size.y) continue;
      const x=Math.floor(p.x/12),y=Math.floor(p.y/12);
      const covered=occupied.get(x+','+y);
      if (covered) {
        // Several buildings can share a symbol even when more than 30 m
        // apart. Keep all of their records reachable from the visible one.
        if (finland && f.k==='cabin') (covered.huts??=[]).push(f);
        continue;
      }
      for (let dx=-1;dx<=1;dx++) for (let dy=-1;dy<=1;dy++) occupied.set((x+dx)+','+(y+dy),f);
      shown.push({p,f});
      ctx.beginPath(); ctx.arc(p.x,p.y,10,0,Math.PI*2);
      ctx.fillStyle=f.colour; ctx.fill();
      ctx.strokeStyle='white'; ctx.lineWidth=1.6; ctx.stroke();
      ctx.fillStyle='white'; ctx.fillText(layers[f.k][1],p.x,p.y+.5,15);
    }
    canvas.hidden=!rows.length;
    renderInspection();
  }
  function details(f) {
    const [lon,lat]=f.line[0];
    $('outdoorKind').textContent=f.sled ? layers.sled[0] : f.line.length===1 && f.source==='it' ? f.kind+' · Trailhead' : f.kind;
    $('sledWarning').hidden=!f.sled;
    $('outdoorNote').hidden=!!f.sled;
    $('outdoorTitle').textContent=f.label;
    $('outdoorTitle').lang=f.lang||'';
    const types=[f.nativeType,f.englishType].filter(Boolean);
    $('outdoorType').textContent=[...new Set(types)].join(' · ');
    $('outdoorType').hidden=!types.length;
    $('outdoorDescription').textContent=f.description||'';
    $('outdoorDescription').lang=f.lang||'';
    $('outdoorDescription').hidden=!f.description;
    $('outdoorText').textContent=f.note || (f.description || f.attributes?.length || types.length ? '':'No further description available.');
    $('outdoorText').hidden=!$('outdoorText').textContent;
    featureInfo.show($('outdoorDialog'),$('outdoorEnglish'),f);
    $('outdoorPoint').hidden=f.line.length!==1;
    $('outdoorPoint').position=L.latLng(lat,lon);
    $('outdoorCoord').textContent=(f.line.length===1 ? lat.toFixed(5)+', '+lon.toFixed(5)+' · ' : '')+
      (f.edition ? 'Edition '+f.edition+' · ':'')+'Retrieved '+new Date(f.at).toISOString().slice(0,16).replace('T',' ')+' UTC';
    const [name,url]=sources[f.source];
    $('outdoorSource').replaceChildren(link([name,url]));
    if (f.href) $('outdoorSource').append(' · ',link(['Original record',f.href]));
    // A symbol can hide another provider's record. Keep their attribution,
    // amenities and descriptions separate even when coordinates coincide.
    const other=$('outdoorOther');
    other.replaceChildren();
    let grouped=false;
    if (f.line.length===1) {
      const here=L.latLng(lat,lon);
      for (const candidate of marks) {
        if (candidate.id===f.id) continue;
        const [x,y]=candidate.line[0];
        const distance=here.distanceTo([y,x]);
        if (distance>30) {
          if (!f.huts?.includes(candidate)) continue;
          grouped=true;
        }
        const provider=candidate.source==='osm'?'OpenStreetMap':sources[candidate.source][0].split(' · ')[0];
        const button=node('button',candidate.label+' · '+provider+' · '+Math.round(distance)+' m');
        button.onclick=()=>details(candidate);
        other.append(button);
      }
    }
    other.hidden=!other.childElementCount;
    if (!other.hidden) other.prepend(node('strong',grouped?'Other records at this zoom':'Other records within 30 m'));
    if (!$('outdoorDialog').open) $('outdoorDialog').showModal();
    $('outdoorDialog').scrollTop=0;
  }
  function pointAt(ll) {
    if (!shown.length) return;
    const at=screenPoint(ll);
    let best=smallScreen.matches?17:12, hit;
    for (const {p,f} of shown) {
      const d=Math.hypot(p.x-at.x,p.y-at.y);
      if (d<best) { best=d; hit=f; }
    }
    return hit;
  }
  async function nearby(profile,signal) {
    const [w,s,e,n]=profile.bounds;
    const dx=.002/Math.max(.05,Math.cos((s+n)*Math.PI/360));
    const area=[w-dx,s-.002,e+dx,n+.002];
    if (area[2]-area[0]>1.5 || area[3]-area[1]>.8) {
      return {points:marks,partial:true};
    }
    const region=offlinePack?.outdoor?.region||regionAt([(s+n)/2,(w+e)/2]);
    const result=await outdoorCache.load(area,new Set([...places,...access]),region.ids,signal,null,
      offlineMode ? offlinePack?.outdoor||{files:[]} : null);
    return {points:entries(result.files,null,area,region.ids.includes('fi')),
      partial:!!(result.missing||result.stale||result.partial)};
  }
  function save(view,old,signal) {
    const [w,s,e,n]=view;
    // A cross-border rectangle can need more sources than its centre.
    const center=[(s+n)/2,(w+e)/2];
    const region=regionAt(center);
    function include(other) {
      for (const id of other.ids) if (!region.ids.includes(id)) region.ids.push(id);
      for (const link of other.links) if (!region.links.some(a=>a[1]===link[1])) region.links.push(link);
    }
    for (const lat of [s,center[0],n]) for (const lon of [w,center[1],e]) include(regionAt([lat,lon]));
    for (const cc of ['FI','NO','SE','CH','LI','IT','US','CA','JP'])
      if (regionalBulletins.intersects(cc,view)) include(outdoorData.region(center,cc));
    return outdoorCache.save(view,selected,region,old,signal,true);
  }
  return {setup,restore,save,refresh,moving,enabled,details,pointAt,nearby,
    setting:()=>[...selected].join(','),sections:()=>lines};
})();
