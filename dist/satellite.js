'use strict';
// This clock selects actual overpasses independently of the weather clock.
const scenes = (() => {
  let first=true, mode, list=[], loaded, index=-1, target=-1, region, lastCenter, worker, workerSignal;
  let version=0, serial=0, search, changing, timer, page=0, fromDisk=false;
  const calls = new Map(), previews=new Map();
  const utc = t=>new Date(t).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',
    hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
  const position = ()=>localNet.center();
  const scale = ()=>Math.round(glReady ? gl.getZoom()+1 : map.getZoom());
  function stopWorker() {
    version++;
    workerSignal?.abort();
    worker?.terminate();
    worker=null;
    for (const job of calls.values()) job.fail(Error('Scene changed'));
    calls.clear();
  }
  function ensureWorker() {
    if (worker) return;
    const instance=worker=new Worker('satellite-worker.js?v=39');
    workerSignal=new AbortController();
    const signal=workerSignal.signal;
    instance.onmessage=async ({data})=>{
      if (worker!==instance) return;
      if (data.seq) {
        try {
          const bytes=await sceneCache.range(data,signal);
          if (!signal.aborted) instance.postMessage({seq:data.seq,bytes},[bytes]);
        } catch { if (!signal.aborted) instance.postMessage({seq:data.seq}); }
      } else {
        const job=calls.get(data.ticket);
        calls.delete(data.ticket);
        if (data.error) job?.fail(Error(data.error));
        else job?.ok(data.value);
      }
    };
    instance.onerror=()=>{ if (worker===instance) stopWorker(); };
    instance.postMessage({version});
  }
  function ask(message,signal) {
    return new Promise((ok,fail)=>{
      signal?.throwIfAborted();
      ensureWorker();
      const ticket=++serial;
      const abort=()=>{ calls.delete(ticket); fail(signal.reason); };
      signal?.addEventListener('abort',abort,{once:true});
      const finish=fn=>value=>{signal?.removeEventListener('abort',abort); fn(value);};
      calls.set(ticket,{ok:finish(ok),fail:finish(fail)});
      worker.postMessage({...message,version,ticket});
    });
  }
  function ui(message='',retry=false) {
    const f=list[target] || loaded;
    $('sceneDate').textContent=f ? utc(f.t) : mode==='winter'?'Winter satellite':'Latest satellite';
    $('sceneStatus').textContent=message || (f ? (fromDisk || !navigator.onLine ? 'Cached · ' : '')+
      (f.local ? Math.round(f.local.snow)+'% snow/ice · '+Math.round(f.local.cloud)+'% cloud/shadow near centre' :
        Math.round(f.cloud)+'% cloud in source scene') : '');
    $('sceneRetry').hidden=!retry;
    $('sceneRetry').textContent=scale()<10?'Zoom in':'Retry';
    $('sceneControls').hidden=!list.length;
    $('scenePrev').disabled=target<=0;
    $('sceneNext').disabled=target>=list.length-1;
    $('sceneRange').max=Math.max(1,list.length-1);
    $('sceneRange').value=Math.max(0,target);
    $('sceneRange').disabled=list.length<2;
    $('sceneRange').setAttribute('aria-valuetext',f?utc(f.t):'Unavailable');
    $('sceneEarlier').disabled=!!changing || !list.length || (mode==='winter' && page>=6);
    $('sceneLatest').disabled=!!changing || !list.length;
    $('sceneLatest').textContent=mode==='winter'?'Best winter':'Latest';
    $('scenePicker').classList.toggle('busy',!!changing);
  }
  function keyOf(f,{z,x,y}) { return [f.pass,z,x,y].join('/'); }
  async function render(f,address,signal) {
    const key=keyOf(f,address);
    if (previews.has(key)) return previews.get(key);
    const parts=f.parts.map(({id,b,epsg})=>({id,b,epsg}));
    const value=await ask({parts,address},signal);
    signal?.throwIfAborted();
    if (value.count===65536) {
      previews.set(key,value);
      while (previews.size>(light3D?40:96)) previews.delete(previews.keys().next().value);
    }
    return value;
  }
  async function paint(key,{z,x,y},ctx,signal) {
    if (mode!==key || !loaded || z<9) throw Error('Zoom in for Sentinel-2');
    const f=loaded;
    const {pixels,count}=await render(f,{x,y,z},signal);
    if (loaded!==f) throw Error('Scene changed');
    ctx.putImageData(new ImageData(pixels,256,256),0,0);
    return count<65536;
  }
  function begin() {
    clearTimeout(timer);
    search?.abort();
    search=new AbortController();
    stopWorker();
    changing=true;
    return search.signal;
  }
  function failed(signal) {
    if (signal.aborted) return;
    changing=false;
    target=index;
    const paused=apiMonitor.paused('Sentinel-2');
    const msg=!navigator.onLine?'No saved image here':paused?'Satellite limit · Retry in '+paused+' s':
      'Image unavailable';
    ui(msg+(loaded?' · Previous image kept':''),true);
  }
  async function select(i,wait=0) {
    if (!list[i]) return;
    const signal=begin(), f=list[i];
    target=i;
    ui('Loading image…');
    timer=setTimeout(async()=>{
      try {
        const [lat,lng]=position(), z=Math.min(14,scale());
        const [x,y]=world({lat,lng}).map(v=>Math.floor(v*2**z));
        await render(f,{z,x,y},signal);
        if (signal.aborted) return;
        loaded=f;
        index=i;
        changing=false;
        showBase(mode);
        sceneCache.savePass(f,region);
        ui();
        browseOffline.remember();
      } catch { failed(signal); }
    },wait);
  }
  async function best(frames,center,signal) {
    const shortlist=[...frames].sort((a,b)=>sentinel.rank(b)-sentinel.rank(a)).slice(0,4);
    ui('Checking snow and clouds near the centre…');
    await Promise.all(shortlist.map(async f=>{
      try { f.local=await ask({part:{id:f.id,epsg:f.epsg},center},signal); } catch {}
    }));
    signal.throwIfAborted();
    const score=f=>f.local ? f.local.snow*0.65+Math.min(38,f.sun)*0.45-f.local.cloud*1.6 : -200+sentinel.rank(f);
    return shortlist.sort((a,b)=>score(b)-score(a))[0];
  }
  async function load(earlier=false,force=false,pass=null) {
    const signal=begin(), center=position(), winter=mode==='winter';
    const bounds=sentinel.area(center);
    region=bounds.join(',');
    lastCenter=center;
    ui(earlier?'Finding earlier scenes…':'Searching Sentinel-2…');
    try {
      const cursor=earlier ? winter?page+1:list[0].t-1200000 : 0;
      const get=before=>sceneCache.catalog(bounds,center[0],mode,before,signal,force);
      const results=await Promise.allSettled(winter && !earlier ? [get(0),get(1)] : [get(cursor)]);
      signal.throwIfAborted();
      const available=results.flatMap(r=>r.value?.features || []);
      const frames=sentinel.frames(available,center);
      if (pass && (!loaded || !navigator.onLine) && !frames.some(f=>f.pass===pass)) {
        const extra=await sceneCache.restorePass(pass,bounds,center,signal).catch(()=>null);
        signal.throwIfAborted();
        if (extra) { frames.push(extra); frames.sort((a,b)=>a.t-b.t); }
      }
      if (!frames.length && results.every(r=>r.status==='rejected')) throw Error('Catalog unavailable');
      const additions=frames.filter(f=>!earlier || f.t<list[0].t);
      if (!additions.length) {
        changing=false;
        target=index;
        ui(earlier?'No earlier scenes found':'No scenes at this location',!earlier);
        return;
      }
      const choice=additions.find(f=>f.pass===pass) || (earlier?additions.at(-1):
        winter?await best(additions,center,signal):additions.at(-1));
      signal.throwIfAborted();
      fromDisk=results.every(r=>!r.value || r.value.cached);
      page=earlier?page+1:1;
      list=earlier ? [...additions,...list] : additions;
      index=loaded?list.findIndex(f=>f.pass===loaded.pass):-1;
      select(list.indexOf(choice));
    } catch { failed(signal); }
  }
  function viewport(force=false,pass=null) {
    const pos=position();
    const inSwiss=pos[0]>=45.8 && pos[0]<=47.82 && pos[1]>=5.94 && pos[1]<=10.5;
    for (const id of ['swiss','swissTopo']) {
      const option=$('basemap').querySelector('[value="'+id+'"]');
      option.hidden=!inSwiss && $('basemap').value!==id;
    }
    if (!mode) return;
    if (scale()<10 || pos[0]>84 || pos[0]<-56) {
      begin();
      changing=false;
      region=null;
      list=[];
      loaded=null;
      index=target=-1;
      if (displayedBase()!=='relief') showBase('relief');
      ui(scale()<10?'Images start at zoom 10':'Outside Sentinel-2 coverage',scale()<10);
      return;
    }
    const moved=region!==sentinel.area(pos).join(',') ||
      (lastCenter && Math.hypot(pos[0]-lastCenter[0],(pos[1]-lastCenter[1])*Math.cos(pos[0]*Math.PI/180))>0.065);
    if (!force && !moved) return;
    load(false,false,pass || (!force && loaded?.pass));
  }
  function change(key) {
    begin();
    changing=false;
    mode=sentinel.isScene(key)?key:null;
    $('scenePicker').hidden=!mode;
    loaded=null;
    list=[];
    index=target=-1;
    region=null;
    const initial=first ? mapLink.initial : null;
    first=false;
    if (!mode) { previews.clear(); viewport(); return; }
    $('sceneExpand').setAttribute('aria-expanded','true');
    $('sceneBody').hidden=false;
    const pass=initial?.params.get('base')===key ? initial.params.get('scene') : null;
    viewport(true,pass);
  }
  function setup() {
    $('sceneRange').oninput=e=>select(+e.target.value,180);
    $('scenePrev').onclick=()=>select(target-1,70);
    $('sceneNext').onclick=()=>select(target+1,70);
    $('sceneExpand').onclick=()=>{
      const open=$('sceneBody').hidden;
      $('sceneBody').hidden=!open;
      $('sceneExpand').setAttribute('aria-expanded',String(open));
    };
    $('sceneEarlier').onclick=()=>load(true);
    $('sceneLatest').onclick=()=>load(false,true);
    $('sceneRetry').onclick=()=>{
      if (scale()<10) viewLocation(position(),10);
      else viewport(true);
    };
    window.addEventListener('online',()=>{ if (mode) viewport(true,loaded?.pass); });
  }
  return {change,paint,viewport,setup,pass:()=>loaded?.pass};
})();
