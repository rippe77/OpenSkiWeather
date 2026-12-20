'use strict';
// The selection is in normalized Web Mercator, just like the weather grid.
// Dragging the map changes the location, dragging a corner changes the extent.
const areaTools = (() => {
  let selected, frame, target, previous, was3D;
  function point(box) {
    return ['Custom area','Selected rectangle',...coords((box[0]+box[2])/2,(box[1]+box[3])/2)];
  }
  let available=Infinity;
  async function storage() {
    try {
      const {usage,quota}=await navigator.storage.estimate();
      available=Math.max(0,quota-usage);
      if ($('areas').open) showSize();
    } catch {}
  }
  function draft() {
    const p=selected ? point(selected) : place.slice();
    if (selected) p[0]=$('customName').value.trim() || p[0];
    const area=areaPlan(p,areaWidth,currentModel,selected);
    const options={topo:$('areaBase').value!=='relief',mono:$('areaBase').value==='monochrome', scene:$('areaScene').value, start3D:$('area3D').checked};
    if (options.scene==='current') options.pass=scenes.pass();
    options.local=areaLocal.choices(area);
    if (area) {
      area.demZoom=terrainData.limit(area.bounds);
      const select=$('areaZoom'), manual=+select.value;
      const limit=Math.max(area.demZoom,...options.local.map(id=>{
        const m=topoMaps.get(id);
        return m.country==='NO'?11:m.max;
      }));
      const first=Math.max(area.z,...options.local.map(id=>topoMaps.get(id).min || 0));
      let zoom=first;
      const budget=Math.min(64*1048576,available/4);
      while (zoom<limit && areaLevels.bytes(areaLevels.plan({...area,zoom:zoom+1},options))<=budget) zoom++;
      const choices=[new Option('Auto · z'+zoom,'')];
      for (let z=first;z<=limit;z++) choices.push(new Option('z'+z+' · '+(area.metres/2**(z-area.z)).toFixed(1)+' m/px',z));
      select.replaceChildren(...choices);
      if (manual) select.value=String(Math.max(first,Math.min(limit,manual)));
      area.zoom=+select.value || zoom;
      areaLocal.choices(area);
    }
    return {p,area,options};
  }
  function estimate(area,options) {
    // Compressed tiles, forecast series and a typical regional ski extract.
    // The device may already hold some of the same files.
    const levels=areaLevels.plan(area,options);
    const count=area.tiles.length*(options.scene?2:1)+options.local.reduce((n,id)=>n+areaLocal.plan(area,id).tiles.length,0)+
      levels.reduce((n,row)=>n+row.count,0);
    const bytes=areaLocal.estimate(area,options.local)+area.tiles.length*(85000+(options.scene?42000:0))+(area.points.length+1)*43000+
      2450000+(options.topo?1250000:0)+areaLevels.bytes(levels);
    return areaLocal.sizeLabel(bytes)+' · '+count.toLocaleString('en')+' tiles'+(bytes>available?' · May exceed free space':'');
  }
  function update() {
    if ($('areaEditor').hidden) return;
    const rect=$('areaFrame');
    const [l,t,r,b]=frame;
    Object.assign(rect.style,{left:l+'px',top:t+'px',width:(r-l)+'px',height:(b-t)+'px'});
    const pos=(x,y)=>world(map.containerPointToLatLng([x,y]));
    const box=[...pos(l,t),...pos(r,b)];
    const p=point(box);
    const plan=areaPlan(p,0,currentModel,box);
    target=plan?.selection;
    $('drawUse').disabled=!target;
    const tooWide=Math.max(box[2]-box[0],box[3]-box[1])*40075.01669*Math.cos(p[2]*Math.PI/180)>100.01;
    $('drawSize').textContent=plan ? plan.size : tooWide ? 'Zoom in · max 100 km' : 'Outside model or map';
  }
  function limits() {
    const {x,y}=map.getSize();
    return [22,62,x-22,y-$('areaToolbar').offsetHeight-42];
  }
  function fit() {
    if ($('areaEditor').hidden) return;
    const [l,t,r,b]=limits();
    const dx=Math.max(0,Math.round((r-l)*.12)),dy=Math.max(0,Math.round((b-t)*.13));
    frame=[l+dx,t+dy,r-dx,b-dy];
    update();
  }
  function start() {
    $('areas').close();
    browseOffline.hideCoverage();
    was3D=!!(glReady || relief || glLoading);
    if (was3D) end3D();
    map.stop();
    gpsTracker.release();
    previous={center:map.getCenter(),zoom:map.getZoom(),bearing:mapCompass.flat};
    mapCompass.set(0);
    $('areaEditor').hidden=false;
    $('atlas').classList.add('drawing-area');
    document.querySelector('header').inert=true;
    fit();
    if (selected) {
      // Reopen a previous selection where all handles can be reached.
      const bounds=L.latLngBounds(coords(selected[0],selected[1]),coords(selected[2],selected[3]));
      map.fitBounds(bounds,{animate:false,paddingTopLeft:[32,72],paddingBottomRight:[32,$('areaToolbar').offsetHeight+52]});
      const a=map.latLngToContainerPoint(bounds.getNorthWest()),b=map.latLngToContainerPoint(bounds.getSouthEast());
      frame=[a.x,a.y,b.x,b.y];
      update();
    }
    $('drawCancel').focus();
  }
  function finish(use) {
    if (use && !target) return;
    map.stop();
    $('areaEditor').hidden=true;
    $('atlas').classList.remove('drawing-area');
    document.querySelector('header').inert=false;
    if (use) {
      selected=target;
      for (const b of $('areaSizes').children) b.setAttribute('aria-pressed','false');
      $('chooseArea').textContent='Edit selected area';
    } else map.setView(previous.center,previous.zoom,{animate:false});
    mapCompass.set(previous.bearing);
    if (was3D) toggle3D();
    $('offlineButton').click();
    $('chooseArea').focus();
  }
  function resize(edge,x,y) {
    const [l,t,r,b]=limits();
    const i=edge.includes('w')?0:2, j=edge.includes('n')?1:3;
    frame[i]=Math.round(i===0 ? Math.max(l,Math.min(frame[2]-55,x)) : Math.min(r,Math.max(frame[0]+55,x)));
    frame[j]=Math.round(j===1 ? Math.max(t,Math.min(frame[3]-55,y)) : Math.min(b,Math.max(frame[1]+55,y)));
    update();
  }
  function setup() {
    $('chooseArea').onclick=start;
    $('drawCancel').onclick=()=>finish(false);
    $('drawUse').onclick=()=>finish(true);
    map.on('move zoomend',update).on('resize',fit);
    $('map').addEventListener('click',e=>{
      if (!$('areaEditor').hidden) e.stopPropagation();
    },true);
    document.addEventListener('keydown',e=>{
      if ($('areaEditor').hidden || e.key!=='Escape') return;
      e.stopPropagation();
      e.preventDefault();
      finish(false);
    },true);
    for (const button of $('areaFrame').children) {
      const edge=button.dataset.edge;
      button.onpointerdown=e=>{
        e.preventDefault();
        button.setPointerCapture(e.pointerId);
      };
      button.onpointermove=e=>{
        if (!button.hasPointerCapture(e.pointerId)) return;
        const rect=$('map').getBoundingClientRect();
        resize(edge,e.clientX-rect.left,e.clientY-rect.top);
      };
      button.onkeydown=e=>{
        const offset={ArrowLeft:[-6,0],ArrowRight:[6,0],ArrowUp:[0,-6],ArrowDown:[0,6]}[e.key];
        if (!offset) return;
        e.preventDefault();
        resize(edge,frame[edge.includes('w')?0:2]+offset[0],frame[edge.includes('n')?1:3]+offset[1]);
      };
    }
    document.querySelectorAll('#areaOptions select').forEach(el=>el.onchange=showSize);
  }
  function reset() {
    selected=null;
    $('customName').value='';
    $('chooseArea').textContent='Choose on map';
  }
  function sync() {
    const pass=scenes.pass();
    const item=$('areaScene').querySelector('[value=current]');
    item.hidden=!pass;
    if (pass) item.textContent='Displayed · '+new Date(sentinel.passTime(pass)).toISOString().slice(0,10);
    else if (item.selected) $('areaScene').value='';
  }
  return {draft,setup,estimate,reset,sync,storage};
})();
