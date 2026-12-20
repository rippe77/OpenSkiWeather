'use strict';
// This clock selects actual overpasses independently of the weather clock.
const scenes = (() => {
  let first=true, mode, list=[], loaded, index=-1, target=-1, region, lastCenter, worker, workerSignal;
  let version=0, serial=0, search, changing, timer, earliest, fromDisk=false;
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
    const instance=worker=new Worker('satellite-worker.js?v=50');
    workerSignal=new AbortController();
    const signal=workerSignal.signal, failed=new Map();
    instance.onmessage=async ({data})=>{
      if (worker!==instance) return;
      if (data.compact) {
        sceneCache.compact(data.compact).catch(()=>{});
      } else if (data.seq) {
        // Adjacent saved tiles often read the same TIFF range. A missing
        // block should not trigger dozens of identical requests per pack.
        const range=[data.id,data.band,data.offset,data.length,data.tile].join('/');
        if (failed.get(range)>Date.now()) {
          instance.postMessage({seq:data.seq});
          return;
        }
        try {
          const result=await sceneCache.range(data,signal);
          const reply=data.tile ? result : {bytes:result};
          if (!signal.aborted) instance.postMessage({seq:data.seq,...reply},[reply.bytes]);
        } catch {
          if (!signal.aborted) {
            failed.set(range,Date.now()+20000);
            if (failed.size>128) failed.delete(failed.keys().next().value);
            instance.postMessage({seq:data.seq});
          }
        }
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
      const start = performance.now();
      calls.set(ticket,{ok:finish(value=>{
        if (value.pixels) analysisQueue.metrics.satellite=performance.now()-start;
        ok(value);
      }),fail:finish(fail)});
      worker.postMessage({...message,version,ticket});
    });
  }
  function expand(open) {
    if (open && smallScreen.matches) mapTools.foldTimeline();
    $('sceneBody').hidden=!open;
    $('sceneExpand').setAttribute('aria-expanded',String(open));
  }
  function ui(message='',retry=false) {
    const f=list[target] || loaded;
    const zoom=scale()<10, outside=zoom || !region;
    const stamp=f ? utc(f.t) : 'Winter map';
    const short=f ? new Date(f.t).toLocaleDateString('en-GB',{
      day:'numeric',month:'short',year:'numeric',timeZone:'UTC',
    }).replace(/ (\d{4})$/,'\n$1') : zoom ? 'Zoom in' : changing ? 'Loading…' : 'No image';
    const status=message || (f ? (fromDisk || !navigator.onLine ? 'Cached · ' : '')+
      (f.local ? Math.round(f.local.snow)+'% snow/ice · '+Math.round(f.local.cloud)+'% cloud/shadow' :
        Math.round(f.cloud)+'% cloud in scene') : '');
    const button=$('sceneExpand');
    $('sceneDate').textContent=stamp;
    $('sceneShort').textContent=short;
    button.title='Satellite image · '+stamp+' · '+status;
    button.setAttribute('aria-label','Satellite image · '+stamp);
    $('sceneStatus').dataset.clock=f && !message ? new Date(f.t).toISOString().slice(11,16)+' UTC · ' : '';
    $('sceneStatus').textContent=status;
    $('sceneRetry').hidden=!retry;
    $('sceneRetry').textContent=zoom?'Zoom in':'Retry';
    $('sceneControls').hidden=list.length<2;
    $('sceneActions').hidden=outside;
    $('scenePrev').disabled=target<=0;
    $('sceneNext').disabled=target>=list.length-1;
    $('sceneRange').max=Math.max(1,list.length-1);
    $('sceneRange').value=Math.max(0,target);
    $('sceneRange').disabled=list.length<2;
    $('sceneRange').setAttribute('aria-valuetext',stamp);
    $('sceneEarlier').disabled=!!changing || !list.length;
    $('scenePicker').classList.toggle('busy',!!changing);
    $('scenePicker').classList.toggle('warning',retry || (!changing && !f));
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
    if (!mode || !sentinel.isScene(key) || !loaded || z<9) throw Error('Zoom in for Sentinel-2');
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
        showBase('sentinel');
        sceneCache.savePass(f,region);
        ui();
        browseOffline.remember();
      } catch { failed(signal); }
    },wait);
  }
  async function best(frames,center,signal,quiet=false) {
    const shortlist=[...frames].sort((a,b)=>sentinel.rank(b)-sentinel.rank(a)).slice(0,4);
    if (!quiet) ui('Checking snow and clouds near the centre…');
    await Promise.all(shortlist.map(async f=>{
      try { f.local=await ask({part:{id:f.id,epsg:f.epsg},center},signal); } catch {}
    }));
    signal.throwIfAborted();
    const score=f=>f.local ? f.local.snow*0.65+Math.min(38,f.sun)*0.45-f.local.cloud*1.6 : -200+sentinel.rank(f);
    return shortlist.sort((a,b)=>score(b)-score(a))[0];
  }
  // Freeze one pass for a whole pack. Never fill gaps using a different day.
  async function forArea(choice,center,signal,pass) {
    if (choice==='current' && pass && loaded?.pass===pass) return loaded;
    const bounds=sentinel.area(center);
    if (choice==='current') return sceneCache.restorePass(pass,bounds,center,signal);
    const pages=choice==='winter' ? [0,1] : [0];
    const results=await Promise.allSettled(pages.map(n=>sceneCache.catalog(bounds,center[0],choice,n,signal)));
    signal.throwIfAborted();
    const frames=sentinel.frames(results.flatMap(r=>r.value?.features||[]),center);
    if (!frames.length) throw Error('No matching Sentinel-2 scenes');
    return choice==='winter' ? best(frames,center,signal,true) : frames.at(-1);
  }
  async function load({earlier=false,force=false,pass=null,merge=false}={}) {
    const signal=begin(), center=position(), winter=!earlier && mode==='winter';
    const bounds=sentinel.area(center);
    region=bounds.join(',');
    lastCenter=center;
    ui(earlier?'Finding earlier scenes…':'Searching Sentinel-2…');
    try {
      // A winter shortcut can add dates well before the most recent page.
      // Keep the continuous catalog cursor separate so we can still fill gaps.
      const cursor=earlier ? Math.min(earliest ?? Infinity,loaded?.t ?? list[0].t)-1200000 : 0;
      const get=before=>sceneCache.catalog(bounds,center[0],winter?'winter':'latest',before,signal,force);
      const results=await Promise.allSettled(winter ? [get(0),get(1)] : [get(cursor)]);
      signal.throwIfAborted();
      const available=results.flatMap(r=>r.value?.features || []);
      const frames=sentinel.frames(available,center);
      const start=frames[0]?.t;
      if (pass && (!loaded || !navigator.onLine) && !frames.some(f=>f.pass===pass)) {
        const extra=await sceneCache.restorePass(pass,bounds,center,signal).catch(()=>null);
        signal.throwIfAborted();
        if (extra) { frames.push(extra); frames.sort((a,b)=>a.t-b.t); }
      }
      if (!frames.length && results.every(r=>r.status==='rejected')) throw Error('Catalog unavailable');
      const additions=frames.filter(f=>!earlier || f.t<cursor);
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
      if (!merge && !earlier) earliest=undefined;
      if (!winter && start) earliest=Math.min(earliest ?? Infinity,start);
      list=sentinel.timeline(earlier || merge ? list : [],additions);
      index=loaded?list.findIndex(f=>f.pass===loaded.pass):-1;
      select(list.findIndex(f=>f.pass===choice.pass));
    } catch { failed(signal); }
  }
  function viewport(force=false,pass=null) {
    const pos=position();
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
    load({pass:pass || (!force && loaded?.pass)});
  }
  function change(key) {
    begin();
    changing=false;
    const initial=first ? mapLink.initial?.params : null;
    first=false;
    const active=sentinel.isScene(key);
    $('scenePicker').hidden=!active;
    loaded=null;
    list=[];
    index=target=-1;
    region=null;
    earliest=undefined;
    mode=null;
    if (!active) { previews.clear(); viewport(); return; }
    // Only a dated shared or offline view overrides Best winter on entry.
    const shared=sentinel.basemap(initial?.get('base'))===key;
    const pass=shared ? initial.get('scene') : null;
    const dated=pass && sentinel.passTime(pass)<=Date.now();
    mode='winter';
    if (dated && initial.get('base')!=='winter' && initial.get('season')!=='winter') mode='latest';
    expand(!smallScreen.matches);
    viewport(true,dated ? pass : null);
  }
  function shortcut(name) {
    mode=name;
    load({force:name==='latest',merge:true});
  }
  function setup() {
    $('sceneRange').oninput=e=>select(+e.target.value,180);
    $('scenePrev').onclick=()=>select(target-1,70);
    $('sceneNext').onclick=()=>select(target+1,70);
    $('sceneExpand').onclick=()=>expand($('sceneBody').hidden);
    $('scenePicker').onkeydown=event=>{
      if (event.key==='Escape' && !$('sceneBody').hidden) {
        expand(false);
        $('sceneExpand').focus();
        event.stopPropagation();
      }
    };
    smallScreen.addEventListener('change',()=>{ if (mode) expand(!smallScreen.matches); });
    $('sceneEarlier').onclick=()=>load({earlier:true});
    $('sceneWinter').onclick=()=>shortcut('winter');
    $('sceneLatest').onclick=()=>shortcut('latest');
    $('sceneRetry').onclick=()=>{
      if (scale()<10) viewLocation(position(),10);
      else viewport(true);
    };
    window.addEventListener('online',()=>{ if (mode) viewport(true,loaded?.pass); });
  }
  return {change,paint,viewport,setup,forArea,render,fold:()=>expand(false),pass:()=>loaded?.pass,winter:()=>mode==='winter'};
})();
