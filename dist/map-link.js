'use strict';
// A fragment describes a view, never an invitation or a saved area.
// Accept numeric coordinates and known controls only, no remote labels.
const mapLink = (() => {
  const maxZoom = 20;
  function pair(value,maxLat=85.0511,maxLon=180) {
    if (!/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(value)) return;
    const [a,b]=value.split(',').map(Number);
    if (Math.abs(a)<=maxLat && Math.abs(b)<=maxLon) return [a,b];
  }
  function parse(hash) {
    if (!hash.startsWith('#map=') || hash.length>2048) return;
    const params=new URLSearchParams(hash.slice(1));
    const center=pair(params.get('map')), pin=pair(params.get('pin'));
    const zoom=Number(params.get('z'));
    if (!center || !pin || !Number.isInteger(zoom) || zoom<2 || zoom>maxZoom) return;
    const camera=pair(params.get('cam'),70,360);
    return {center,zoom,pin:['Map point','Shared view',...pin],params,
      camera:camera && camera[0]>=0 ? camera : null};
  }
  function lastMap() {
    try { return parse(localStorage.getItem('luode-browse-v1') || ''); } catch {}
  }
  const initial = (!navigator.onLine || new URLSearchParams(location.search).get('offline') === 'browse')
    ? lastMap() : !location.search ? parse(location.hash) : null;
  const coord=ll=>ll.map(v=>+v.toFixed(5)).join(',');
  const longitude=x=>((x%360+540)%360)-180;
  const ski=['skiLifts','skiRuns','skiFreeride','skiTouring'];
  function create() {
    const center=glReady ? gl.getCenter() : map.getCenter().wrap();
    const params=new URLSearchParams({
      map:coord([center.lat,longitude(center.lng)]),
      z:Math.round(glReady ? gl.getZoom()+1 : map.getZoom()),
      pin:coord([place[2],longitude(place[3])]), t:hour+offset*3600, m:currentModel.id, base:$('basemap').value,
      layers:[...active].map(id=>id+'.'+Math.round(100*opacity[id])).join(','),
      focus:layer, ski:ski.map(id=>+($(id).getAttribute('aria-pressed')==='true')).join(''),
    });
    if (typeof outdoorMap!=='undefined') params.set('outdoor',outdoorMap.setting());
    if (typeof scenes!=='undefined' && scenes.pass()) {
      params.set('scene',scenes.pass());
      if (scenes.winter()) params.set('season','winter');
    }
    if (active.has('exposure') && fullExposureDay) params.set('day','1');
    for (const id of Object.keys(periods)) if (active.has(id)) params.set(id,periods[id]);
    if (glReady || relief) params.set('cam',coord([+$('tilt').value,(glReady ? gl.getBearing() : relief.bearing)%360]));
    else if (typeof mapCompass!=='undefined' && mapCompass.flat) params.set('rot',+mapCompass.flat.toFixed(2));
    const url=new URL(location.href);
    url.search='';
    url.hash=params.toString().replaceAll('%2C',',');
    return url.href;
  }
  function restore() {
    if (!initial) return;
    const {params}=initial;
    const base=sentinel.basemap(params.get('base'));
    if (Object.hasOwn(bases,base)) $('basemap').value=base;
    const stamp=Number(params.get('t'));
    if (Number.isInteger(stamp/3600) && Math.abs(stamp-hour)<=7*86400) offset=(stamp-hour)/3600;
    else modelChooser.say('Shared hour expired. Showing the current forecast.');
    for (const id of Object.keys(periods)) {
      const value=Number(params.get(id));
      if (layerSupport.windows[id].includes(value)) periods[id]=value;
    }
    const ids=(params.get('layers') || '').split(',');
    const restored=new Set();
    let image=false;
    for (const entry of ids) {
      const parts=/^([A-Za-z0-9_]+)\.(\d{1,3})$/.exec(entry);
      if (!parts || +parts[2]>100) continue;
      const id=parts[1];
      if (!Object.hasOwn(defs,id) || !Object.values(groups).some(group=>group.includes(id))) continue;
      if (imageryMap.products[id]) {
        if (image || (jmaData.products[id] && !jmaData.covers(...initial.center)) ||
            (localMaps.products[id] && !localMaps.allowed(id,initial.center))) continue;
        image=true;
      }
      restored.add(id);
      opacity[id]=+parts[2]/100;
    }
    if (restored.size || params.get('layers')==='') {
      active.clear();
      for (const id of restored) active.add(id);
      const focus=params.get('focus');
      layer=active.has(focus) ? focus : [...active].at(-1) || 'wind';
      group=Object.keys(groups).find(k=>groups[k].includes(layer)) || 'sky';
      fullExposureDay=params.get('day')==='1';
    }
    if (initial.camera) $('tilt').value=initial.camera[0];
    if (navigator.onLine) history.replaceState(null,'',location.pathname);
  }
  function skiSetting(id) {
    const flags=initial?.params.get('ski');
    if (/^[01]{4}$/.test(flags)) return flags[ski.indexOf(id)]==='1';
  }
  function setup() {
    const dialog=$('shareDialog'), input=$('mapLink');
    window.addEventListener('hashchange',()=>{
      if (!offlineMode && !location.search && parse(location.hash)) location.reload();
    });
    $('shareMap').hidden=offlineMode;
    $('shareMap').onclick=()=>{
      if (pastMap) return modelChooser.say('Return to the forecast to share this map.');
      input.value=create();
      $('shareMessage').textContent='Includes the map centre and forecast pin. Anyone opening the link needs their own access.';
      dialog.showModal();
    };
    $('closeShare').onclick=()=>dialog.close();
    $('copyLink').onclick=async()=>{
      try {
        await navigator.clipboard.writeText(input.value);
        $('shareMessage').textContent='Map link copied.';
      } catch {
        input.focus();
        input.select();
        $('shareMessage').textContent='Copy the selected link using your device controls.';
      }
    };
  }
  return {parse,initial,create,setup,restore,skiSetting,maxZoom};
})();
