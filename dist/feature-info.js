'use strict';
// Public map records only. Never pass a private GPX track or a weather pin.
const featureInfo = (() => {
  const languageByCountry={
    FI:'fi',SE:'sv',NO:'no',IS:'is',DK:'da',FR:'fr',IT:'it',AT:'de',DE:'de',CH:'de',LI:'de',
    ES:'es',PT:'pt',SI:'sl',CZ:'cs',SK:'sk',PL:'pl',RO:'ro',BG:'bg',HR:'hr',GR:'el',TR:'tr',
    JP:'ja',CN:'zh',KR:'ko',RU:'ru',UA:'uk',GE:'ka',CL:'es',AR:'es',NZ:'en',AU:'en',GB:'en',US:'en',
  };
  let names;
  const languages=[...new Set([...Object.values(languageByCountry),'nl','et','ca','hu','sr','lt','lv','fa','ne'])]
    .filter(x=>x!=='en');
  const node=(type,value)=>{
    const el=document.createElement(type);
    el.textContent=value;
    return el;
  };
  const active=new WeakMap();
  function begin(dialog) {
    active.get(dialog)?.abort();
    const controller=new AbortController();
    active.set(dialog,controller);
    dialog.addEventListener('close',()=>controller.abort(),{once:true,signal:controller.signal});
    return controller.signal;
  }
  async function cached(key) {
    try {
      const row=await deviceStore.find(key);
      if (row?.blob) return {at:row.at,...JSON.parse(await row.blob.text())};
    } catch {}
  }
  const store=(key,data)=>deviceStore.put('outdoor',{key,at:Date.now(),
    blob:new Blob([JSON.stringify(data)],{type:'application/json'})}).catch(()=>{});

  // Keep the entire published network distinct from the tapped line segment.
  function facts(record) {
    const p=record.properties||{}, rows=[];
    for (const [field,label,unit] of [
      ['route-length-km','Network / route',' km'],['lit-route-length-km','Lit',' km'],
      ['rest-places-count','Rest areas',''],['ski-track-traditional?','Classic',''],
      ['ski-track-freestyle?','Skating',''],['free-use?','Free access',''],
      ['toilet?','Toilet',''],['fireplace?','Fireplace',''],['drinking-water?','Drinking water','']
    ]) {
      const value=p[field];
      if (typeof value==='boolean') rows.push([label,value?'Yes':'No']);
      else if (Number.isFinite(value) && value>=0) rows.push([label,value+unit]);
    }
    return rows;
  }
  async function site({lipas:id,attributes=[]},signal) {
    const el=$('outdoorFacts');
    el.replaceChildren();
    el.hidden=true;
    const show=rows=>{
      if (signal.aborted) return;
      el.replaceChildren(...rows.map(([label,value])=>{
        const row=document.createElement('div');
        row.append(node('dt',label),node('dd',value));
        return row;
      }));
      el.hidden=!rows.length;
    };
    show(attributes);
    if (!Number.isSafeInteger(id) || id<1) return;
    const key='lipas-site/1/'+id;
    const saved=await cached(key);
    if (saved) show([...attributes,...saved.rows]);
    if (signal.aborted || offlineMode || !navigator.onLine || saved && Date.now()-saved.at<7*864e5) return;
    try {
      const rows=await apiMonitor.fetchJSON('https://api.lipas.fi/v2/sports-sites/'+id,
        AbortSignal.any([signal,AbortSignal.timeout(12000)]),{provider:'LIPAS',label:'Site details'},data=>{
          if (data['lipas-id']!==id || data.status!=='active' || !data.properties) throw Error('Missing site');
          return facts(data);
        });
      if (signal.aborted) return;
      show([...attributes,...rows]);
      await store(key,{rows});
    } catch {} // Keep previously retrieved facts and the WFS description.
  }

  // MyMemory accepts up to 500 UTF-8 bytes per segment. Prefer sentence
  // boundaries, then spaces. Never split a Unicode code point.
  function segments(text) {
    const encoder=new TextEncoder(), size=value=>encoder.encode(value).length, out=[];
    let part='', bytes=0;
    for (const ch of text) {
      const count=size(ch);
      if (bytes+count>500) {
        const cut=Math.max(part.lastIndexOf('. ')+1,part.lastIndexOf('\n'));
        const i=cut>part.length/2 ? cut : part.lastIndexOf(' ');
        out.push(i>0 ? part.slice(0,i) : part);
        part=i>0 ? part.slice(i).trimStart() : '';
        bytes=size(part);
      }
      part+=ch;
      bytes+=count;
    }
    if (part.trim()) out.push(part);
    return out;
  }
  async function online(text,language,signal) {
    const parts=[];
    for (const q of segments(text)) {
      signal.throwIfAborted();
      const url='https://api.mymemory.translated.net/get?'+new URLSearchParams({q,langpair:language+'|en'});
      parts.push(await apiMonitor.fetchJSON(url,signal,{provider:'MyMemory',label:'English translation'},data=>{
        const value=data.responseData?.translatedText;
        if (+data.responseStatus!==200 || data.quotaFinished || typeof value!=='string' || !value.trim() ||
            value.length>4000) throw Error('Translation unavailable');
        return value.trim();
      }));
    }
    return parts.join(' ');
  }
  async function translation(el,feature,signal) {
    el.replaceChildren();
    el.hidden=true;
    const {description,english,englishName,label,lang,line}=feature;
    const provided=[englishName!==label && englishName,english!==description && english].filter(Boolean);
    const show=(label,text)=>{
      const p=node('p',text);
      p.lang='en';
      el.replaceChildren(node('strong',label),p);
      el.hidden=false;
    };
    if (provided.length) show('English',provided.join('\n'));
    const original=description || (!englishName && lang && label!==feature.kind && label);
    if (!original || english || lang==='en') return;
    const [lon,lat]=line[0];
    const suggested=lang || languageByCountry[regionalBulletins.country([lat,lon])];
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(original));
    const key='map-english/1/'+(lang||suggested||'other')+'/'+Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    const saved=await cached(key);
    if (signal.aborted) return;
    const display=({translation,provider})=>show('English · '+provider,[...provided,translation].join('\n'));
    if (saved && (!lang || lang===saved.language)) return display(saved);

    // Use an installed language model automatically only for a known source
    // language. No model downloads or third-party requests on opening a card.
    const options={sourceLanguage:lang,targetLanguage:'en'};
    if (lang && globalThis.Translator) {
      let engine,timer;
      try {
        // Some Chromium builds expose Translator but never resolve the
        // capability check. Keep manual translation usable in that case.
        const availability=await Promise.race([Translator.availability(options),
          new Promise(resolve=>{ timer=setTimeout(resolve,750); })]);
        if (availability==='available' && !signal.aborted) {
          const local=AbortSignal.any([signal,AbortSignal.timeout(8000)]);
          engine=await Translator.create({...options,signal:local});
          const result=(await engine.translate(original,{signal:local})).trim();
          if (result && !signal.aborted) {
            const entry={translation:result,provider:'On-device translation',language:lang};
            display(entry);
            return store(key,entry);
          }
        }
      } catch {} finally { clearTimeout(timer); engine?.destroy(); }
    }
    if (signal.aborted || offlineMode || !navigator.onLine) return;
    const form=document.createElement('div'), select=document.createElement('select');
    select.setAttribute('aria-label','Translate from');
    select.add(new Option('From language',''));
    if (!names) {
      names=new Intl.DisplayNames(['en'],{type:'language'});
      languages.sort((a,b)=>names.of(a).localeCompare(names.of(b)));
    }
    for (const l of new Set([...languages,lang].filter(Boolean))) select.add(new Option(names.of(l),l));
    select.value=suggested && suggested!=='en' ? suggested:'';
    const button=node('button','Translate to English');
    const note=node('small','Sends only the public '+(description?'description':'name')+' to MyMemory.');
    button.type='button';
    button.disabled=!select.value;
    select.onchange=()=>{ button.disabled=!select.value; };
    button.onclick=async()=>{
      const language=select.value;
      if (!language || signal.aborted || offlineMode || !navigator.onLine) return;
      button.disabled=select.disabled=true;
      button.textContent='Translating…';
      try {
        const result=await online(original,language,AbortSignal.any([signal,AbortSignal.timeout(20000)]));
        if (signal.aborted) return;
        const entry={translation:result,provider:'MyMemory translation',language};
        display(entry);
        await store(key,entry);
      } catch {
        button.textContent='Try again';
        note.textContent='Translation unavailable. Retry sends the text to MyMemory.';
        button.disabled=select.disabled=false;
      }
    };
    form.append(select,button,note);
    el.append(form);
    el.hidden=false;
  }
  function show(dialog,el,feature) {
    const signal=begin(dialog);
    if (feature.outdoor) site(feature,signal);
    translation(el,feature,signal).catch(()=>{});
  }
  return {show,facts,segments};
})();
