'use strict';
// Cache whole, outward-rounded geographic windows. A closer zoom can reuse
// one larger window, and offline pans can combine overlapping smaller ones.
const outdoorCache = (() => {
  const schema=2, hour=3600000, memory=new Map(), pending=new Map(), failures=new Map();
  const intersects=([w,s,e,n],[a,b,c,d])=> w<c && s<d && e>a && n>b;
  const covers=([w,s,e,n],[a,b,c,d])=>w<=a && s<=b && e>=c && n>=d;
  const age=key=>key==='closure' ? hour/2 : 7*24*hour;
  const usable=(file,now,pinned=false)=>file.group==='closure' ? now-file.at<6*hour :
    pinned || now-file.at<deviceStore.retention;
  function windows([w,s,e,n]) {
    const shift=360*Math.floor((w+180)/360);
    w-=shift;
    e-=shift;
    return e>180 ? [[w,s,180,n],[-180,s,e-360,n]] : [[w,s,e,n]];
  }
  function roundBox([w,s,e,n],group) {
    const step = group==='path'||group==='access' ? 64 : 32;
    const floor=x=>Math.floor(x*step)/step, ceil=x=>Math.ceil(x*step)/step;
    return [floor(w),floor(s),ceil(e),ceil(n)];
  }
  function keep(file) {
    memory.delete(file.key);
    memory.set(file.key,file);
    let bytes=0;
    for (const f of [...memory.values()].reverse()) {
      bytes+=f.blob.size;
      if (bytes>12582912 && f!==file) memory.delete(f.key);
    }
    while (memory.size>32) memory.delete(memory.keys().next().value);
    return file;
  }
  async function index() {
    const rows=await deviceStore.outdoorIndex().catch(()=>[]);
    const files=new Map(rows.filter(row=>row.bounds).map(row=>[row.key,row]));
    for (const [k,v] of memory) files.set(k,v);
    return [...files.values()].filter(f=>usable(f,Date.now())).sort((a,b)=>b.at-a.at);
  }
  async function read(meta) {
    if (memory.has(meta.key)) return memory.get(meta.key);
    const blob=(await deviceStore.find(meta.key))?.blob;
    if (!blob) return;
    return keep({...JSON.parse(await blob.text()),blob});
  }
  async function download(job,bounds,key,signal) {
    const provider=outdoorData.sources[job.source][0].split(' · ')[0];
    const local=Object.hasOwn(outdoorData.extracts,job.source);
    const value=await apiMonitor.fetchJSON(outdoorData.request(job,bounds),signal,
      {provider,label:'Outdoor · '+job.key,format:local?'json':'response'}, async response=>{
        // Relative protected assets require the normal same-origin session.
        if (local) return outdoorData.parse(job,response);
        const limit=30*1024*1024;
        if (+response.headers.get('Content-Length')>limit) throw Error('Zoom in for Outdoor data');
        const text=await response.text();
        if (text.length>limit) throw Error('Zoom in for Outdoor data');
        return outdoorData.parse(job,job.source==='no' ? text : JSON.parse(text));
      });
    const meta={schema,key,bounds,group:job.key,source:job.source,at:Date.now(),partial:value.partial};
    const file={...meta,rows:value.rows};
    const blob=new Blob([JSON.stringify(file)],{type:'application/json'});
    keep({...file,blob});
    await deviceStore.put('outdoor',{...meta,blob}).catch(()=>{});
    return {...file,blob};
  }
  // The view and a concurrent area download may need the same response.
  // Stop the network transfer only when its last consumer has left.
  async function shared(job,bounds,signal) {
    const key='outdoor/1/'+job.key+'/'+bounds.join(',');
    if (failures.get(key)>Date.now()) throw Error('Outdoor retry delayed');
    let slot=pending.get(key);
    if (!slot || slot.controller.signal.aborted) {
      const controller=new AbortController();
      slot={controller,users:0};
      pending.set(key,slot);
      const timeout=setTimeout(()=>controller.abort(),30000);
      slot.task=download(job,bounds,key,controller.signal).catch(error=>{
        if (!controller.signal.aborted || slot.users) {
          failures.set(key,Date.now()+60000);
          if (failures.size>100) failures.delete(failures.keys().next().value);
        }
        throw error;
      }).finally(()=>{
        clearTimeout(timeout);
        if (pending.get(key)===slot) pending.delete(key);
      });
    }
    slot.users++;
    let released=false;
    const release=()=>{
      if (released) return;
      released=true;
      if (!--slot.users) slot.controller.abort();
    };
    signal.addEventListener('abort',release,{once:true});
    try { return await slot.task; }
    finally { signal.removeEventListener('abort',release); release(); }
  }
  const decoded=new WeakMap();
  function unpack(blob) {
    if (!decoded.has(blob)) decoded.set(blob,blob.text().then(text=>({...JSON.parse(text),blob})));
    return decoded.get(blob);
  }
  const saved=pack=>Promise.all((pack?.files||[]).map(unpack));
  async function load(view,selection,regionIds,signal,notify,pack=null) {
    const files=pack ? await saved(pack) : await index();
    const results=new Map(), queue=[];
    let missing=0, stale=0, partial=0;
    for (const job of outdoorData.plans(selection,regionIds)) {
      for (const area of windows(view)) queue.push({job,area});
    }
    async function run({job,area}) {
      // A combined routes file covers Nordic-only requests. The converse
      // is a useful preview offline, but must never claim complete coverage.
      const coversGroup=f=>f.group===job.key || job.key==='nordic' && f.group==='routes';
      const matches=files.filter(f=>(coversGroup(f) || job.key==='routes' && f.group==='nordic' && selection.has('nordic')) &&
        usable(f,Date.now(),!!pack) && intersects(f.bounds,area));
      // Prefer a complete covering window to stale or clipped fragments.
      const score=f=>Number(coversGroup(f))*4+Number(covers(f.bounds,area)&&!f.partial)*2+Number(f.schema===schema);
      matches.sort((a,b)=>score(b)-score(a));
      const cached=[];
      for (const entry of matches) {
        signal.throwIfAborted();
        const f=entry.rows ? entry : await read(entry).catch(()=>null);
        if (!f) continue;
        cached.push(f);
        if (coversGroup(f) && covers(f.bounds,area) && !f.partial || cached.length>=10) break;
      }
      signal.throwIfAborted();
      const rounded=roundBox(area,job.key);
      const whole=cached.find(f=>coversGroup(f) && covers(f.bounds,area) &&
        (!f.partial || covers(rounded,f.bounds)));
      const expired=whole && (whole.schema!==schema || Date.now()-whole.at>age(job.key));
      const id=job.key+'/'+area.join(',');
      if (cached.length) {
        results.set(id,cached);
        notify?.([...results.values()].flat());
      }
      if ((!whole || expired) && !pack && navigator.onLine!==false) {
        try {
          const fresh=await shared(job,outdoorData.extracts[job.source]||rounded,signal);
          signal.throwIfAborted();
          results.set(id,fresh.partial ? [fresh,...cached.filter(f=>!f.partial)] : [fresh]);
          if (fresh.partial) partial++;
          notify?.([...results.values()].flat());
          return;
        } catch { signal.throwIfAborted(); }
      }
      if (!whole) missing++;
      if (expired) stale++;
      if (cached.some(f=>f.partial)) partial++;
    }
    // Serialize public Overpass queries, while local services run separately.
    async function worker(queue) {
      while (queue.length) {
        signal.throwIfAborted();
        await run(queue.shift());
      }
    }
    const local=queue.filter(x=>x.job.source!=='osm');
    await Promise.all([worker(queue.filter(x=>x.job.source==='osm')),worker(local),worker(local)]);
    signal.throwIfAborted();
    return {files:[...new Set([...results.values()].flat())],missing,partial,stale};
  }
  async function save(view,selection,region,old,signal,all=false) {
    const on=new Set([...(old?.selection||[]),...selection]);
    // A user may switch a layer off after visiting it. Pin its local files too
    // without changing which layers are initially visible.
    const extra=[];
    const allowed=new Set(outdoorData.plans(new Set(outdoorData.names),region.ids).map(j=>j.key));
    allowed.add('nordic');
    const used=new Set();
    for (const meta of await index()) {
      if (!allowed.has(meta.group) || used.has(meta.group) || !covers(meta.bounds,view)) continue;
      const file=await read(meta).catch(()=>null);
      if (file) { extra.push(file); used.add(meta.group); }
    }
    if (!all && !on.size && !extra.length) return old;
    // Freeze points along routes too. Keep successful sources when another
    // service fails and retain prior pinned files on an incomplete refresh.
    const wanted=new Set(all ? outdoorData.names : on);
    if ([...on].some(k=>outdoorData.routes.includes(k))) {
      for (const key of [...outdoorData.places,...outdoorData.access]) wanted.add(key);
    }
    const result=await load(view,wanted,region.ids,signal);
    const files=new Map([...extra,...result.files].map(file=>[file.key,file]));
    const incomplete=!!(result.missing||result.stale||result.partial);
    for (const file of await saved(old)) {
      if (!incomplete && result.files.some(f=>f.group===file.group && covers(f.bounds,view))) continue;
      if (usable(file,Date.now(),true) && (!files.has(file.key) || files.get(file.key).partial && !file.partial))
        files.set(file.key,file);
    }
    return {files:[...files.values()].map(f=>f.blob),selection:[...on],region,incomplete};
  }
  return {load,save,intersects,windows,roundBox,usable};
})();
