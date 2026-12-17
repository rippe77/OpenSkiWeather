'use strict';
// A point snapshot is tied to the selected forecast hour. Only the Models
// tab starts a comparison request. Missing hours never become dry hours.
const pointAnalysis = (() => {
  const dialog = $('analysisDialog'), body = $('analysisBody');
  let tab, request, locationRequest;
  const time = (stamp,zone) => clock(stamp,zone,{hour:'2-digit',minute:'2-digit'});
  const date = (stamp,zone) => clock(stamp,zone,{day:'numeric',month:'short'});
  const when = (t,zone) => date(t,zone)+' · '+time(t,zone);
  const duration = m => m==null ? '—' : Math.floor(Math.round(m)/60)+' h '+Math.round(m)%60+' min';
  function el(tag,text,cls) {
    const node = document.createElement(tag);
    if (text!=null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function line(iconName,label,value) {
    const row = el('div',null,'analysis-row');
    row.innerHTML = icon(iconName);
    row.append(el('span',label),el('strong',value));
    return row;
  }
  function summary(label,value) {
    const div = el('div',null,'analysis-summary');
    div.append(el('span',label),el('strong',value));
    return div;
  }
  function showMap(id) {
    dialog.close();
    closeInspection();
    if (smallScreen.matches) setPane('point',false);
    if (!active.has(id)) enableLayer(id);
  }
  function mapButton(id) {
    const button = el('button',active.has(id) ? 'Return to map' : 'Show '+defs[id][0].toLowerCase()+' on map','analysis-link');
    button.onclick = () => showMap(id);
    return button;
  }
  function snowView({report:r,blocks},zone,stamp) {
    const rain = r.snow===0 ? 'No snowfall' : r.lastSnow===stamp ? 'No later hours' :
      r.rainAfter===0 ? 'None' : val(r.rainAfter,'mm',1);
    const nodes = [
      summary('New snow · 72 h',val(r.snow,'cm',1)),
      line('cloud-rain','Rain after last snow',rain),
      line('thermometer','Above 0 °C',val(r.warm,'h')),
      line('wind','Wind above 10 m/s',val(r.windy,'h')),
      line('sun','Model sunshine',val(r.sun,'h',1)),
    ];
    if (r.lastSnow!=null) nodes.push(el('p','Last snowfall · '+when(r.lastSnow,zone)));
    const details = el('details');
    details.append(el('summary','6-hour history'),el('p','Local end time · Totals for snow and rain, peaks for air temperature and wind.'));
    const table = el('table');
    const header = table.createTHead().insertRow();
    for (const label of ['End','cm','mm','°C','m/s']) header.append(el('th',label));
    const rows = table.createTBody();
    for (const b of blocks) {
      const row = rows.insertRow();
      row.insertCell().textContent = when(b.t,zone);
      for (const key of ['snow','rain','temp','wind']) row.insertCell().textContent = fmt(b[key],1);
    }
    details.append(table);
    if (blocks.length) nodes.push(details);
    nodes.push(el('h3','Snow indicators · 72 h'),
      line('snowflake','Snow since last thaw',val(r.sinceThaw,'cm',1)),
      line('cloud-rain','Rain on fresh snow',val(r.freshRain,'mm',1)),
      line('refresh-cw','Freeze–thaw cycles',fmt(r.cycles)),
      line('wind','Wind transport potential',val(r.drift,'h')));
    const source = point?.estimated ? (offlineMode ? 'Saved grid estimate' : 'Map estimate') : offlineMode ? 'Saved forecast' :
      pointNote==='Updated' ? 'Model forecast' : 'Saved model data';
    nodes.push(el('p',currentModel.name+' · '+source+' ending at the selected hour. Includes forecast hours when you move ahead. A dash means incomplete data.'));
    const method = el('details');
    method.append(el('summary','How to read these indicators'),el('p',
      'We count snow after the last hour above 0 °C, rain within 24 hours after snowfall and returns below zero after a thaw. Wind transport hours need wind above 10 m/s and snow in the last 24 hours with no thaw since. The window is limited to 72 hours. These estimates cannot establish snow stability or slope safety.'));
    nodes.push(method);
    return nodes;
  }
  async function compare(ll,stamp,zone,signal) {
    if (offlineMode) throw Error('Saved areas include one model. Go online to compare models.');
    const models = modelAtlas.at(ll).filter(m=>m!==modelAtlas.best);
    const ids = models.map(m=>m.id);
    const iso = t => new Date(t*1000).toISOString().slice(0,16);
    const q = new URLSearchParams({
      latitude:ll[0].toFixed(4),longitude:ll[1].toFixed(4),hourly:'snowfall',
      models:ids.join(','),timeformat:'unixtime',start_hour:iso(stamp+3600),end_hour:iso(stamp+48*3600),
    });
    const {rows:[data]} = await weatherCache.read([ll],{
      group:'snow-compare-v1/'+stamp+'/'+ids.join(','),signal,
      load:async (_,inner)=>[await apiMonitor.fetchJSON('https://api.open-meteo.com/v1/forecast?'+q,inner,
        {label:'Snow model comparison',models:ids.length,days:2},data=>{
          const h = data?.hourly;
          if (!Array.isArray(h?.time) || !h.time.length || !h.time.every(Number.isFinite))
            throw Error('Missing model times.');
          const hourly = {time:h.time};
          for (const id of ids) {
            const field = 'snowfall_'+id;
            const values = h[field] || (ids.length===1 && h.snowfall);
            if (Array.isArray(values)) hourly[field] = values;
          }
          if (Object.keys(hourly).length===1) throw Error('No snowfall series for this period.');
          return {hourly};
        })],
    });
    const totals = await analysisQueue('models',{h:data.hourly,models:ids,stamp});
    if (signal.aborted || !totals) return [];
    const ranked = models.map((m,i)=>({name:m.name,cm:totals[i]}))
      .sort((a,b)=>(b.cm??-1)-(a.cm??-1));
    const complete = ranked.filter(m=>m.cm!=null), n = complete.length;
    const max = complete[0]?.cm, min = complete.at(-1)?.cm;
    const nodes = [
      summary('New snow · next 48 h',n>1 ? fmt(min,1)+'–'+val(max,'cm',1) : val(max,'cm',1)),
      el('p',n+' of '+models.length+' models cover all 48 hours through '+when(stamp+48*3600,zone)+'.'),
    ];
    if (n>1) {
      const middle = (complete[Math.floor(n/2)].cm+complete[Math.floor((n-1)/2)].cm)/2;
      nodes.push(line('snowflake','Median',val(middle,'cm',1)),line('layers','Highest minus lowest',val(max-min,'cm',1)));
    }
    const table = el('table',null,'model-snow');
    const head = table.createTHead().insertRow();
    head.append(el('th','Model'),el('th','New snow'));
    const rows = table.createTBody();
    for (const {name,cm} of ranked) {
      const row = rows.insertRow();
      row.insertCell().textContent = name;
      const amount = row.insertCell();
      amount.textContent = val(cm,'cm',1);
      if (cm>0) amount.style.setProperty('--snow',100*cm/max+'%');
    }
    nodes.push(table,el('p','Open-Meteo · Named models covering this point. A dash means incomplete coverage. Models can use different elevations and are not independent. The range is not a probability interval.'));
    return nodes;
  }
  function dayView(result,zone) {
    const {windows,minutes,adjusted,missing,start,end} = result;
    const bar = el('div',null,'day-track');
    bar.setAttribute('aria-hidden','true');
    const nodes = [summary('Direct sun · clear sky',(missing ? '≥ ' : '')+duration(minutes)),bar];
    for (const [from,to] of windows) {
      const part = el('span');
      part.style.left = (from-start)/(end-start)*100+'%';
      part.style.width = (to-from)/(end-start)*100+'%';
      bar.append(part);
      nodes.push(line('sunrise',time(from,zone)+' – '+(to===end ? '24:00' : time(to,zone)),duration((to-from)/60)));
    }
    if (!windows.length && !missing) nodes.push(el('p','No direct sun on this day.'));
    if (missing) nodes.push(el('p',duration(missing)+' of daylight with unknown terrain. Sun intervals may be incomplete.'));
    nodes.push(line('cloud-sun','Cloud-weighted sun',duration(adjusted)),
      el('p','Each sunlit interval is weighted by the clear fraction of the sky from '+currentModel.name+'. A dash means missing coverage. Cloud position and thickness can change actual sunshine.'),
      mapButton('sunlight'),
      el('p','Approximate local times in 5-minute steps. Terrain within 5 km can block the sun. Trees, buildings and more distant ridges are excluded.'));
    return nodes;
  }
  async function select(next) {
    tab = next;
    request?.abort();
    request = new AbortController();
    const {signal} = request, ll = place.slice(2,4), zone = point?.timezone || offlinePack?.row.timezone || 'UTC';
    const stamp = Math.floor(stampTime()/3600)*3600;
    for (const button of $('analysisTabs').children)
      button.setAttribute('aria-pressed',String(button.dataset.analysis===tab));
    $('analysisTime').textContent = (tab==='day' ? date(stamp,zone) : when(stamp,zone))+' · '+zone.replaceAll('_',' ');
    body.scrollTop = 0;
    body.replaceChildren(el('p',tab==='models' ? 'Comparing snowfall…' : tab==='day' ? 'Checking the mountain horizon…' : 'Reading snow history…'));
    try {
      const h = point?.hourly;
      let nodes;
      if (tab==='models') nodes = await compare(ll,stamp,zone,signal);
      else if (tab==='day') {
        const result = await sunOverlay.day(ll,stamp,zone,h,signal);
        if (result) nodes = dayView(result,zone);
      } else {
        if (!h) throw Error(pointNote || 'Point forecast unavailable.');
        const result = await analysisQueue('snow',{h,stamp});
        if (result) nodes = snowView(result,zone,stamp);
      }
      if (!signal.aborted && nodes) body.replaceChildren(...nodes);
    } catch (error) {
      if (signal.aborted) return;
      const message = error.message==='Failed to fetch' ? 'Connection failed. Try again later.' : error.message;
      body.replaceChildren(el('p',message || 'Data unavailable.'));
    }
  }
  function open() {
    stop();
    imageryMap.pause();
    dialog.showModal();
    $('analysisTitle').textContent = place[0];
    const label = locationLabel(place);
    $('analysisLocation').textContent = label;
    locationRequest = new AbortController();
    const {signal} = locationRequest;
    sunOverlay.pointTerrain(place.slice(2,4),signal).catch(()=>null).then(reading=>{
      if (signal.aborted) return;
      const aspect = reading?.aspect;
      $('analysisLocation').textContent = label+' · '+(reading ?
        val(reading.elevation,'m')+(Number.isFinite(aspect) ? ' · '+compass(aspect) : '') :
        Number.isFinite(point?.elevation) ? val(point.elevation,'m')+' model elevation' : 'Terrain unavailable');
    });
    select('snow');
  }
  function setup() {
    $('pointAnalysis').onclick = $('readAnalysis').onclick = open;
    $('analysisClose').onclick = () => dialog.close();
    dialog.onclose = () => { request?.abort(); locationRequest?.abort(); };
    for (const button of $('analysisTabs').children) button.onclick = () => select(button.dataset.analysis);
  }
  return {setup,refresh:()=>{ if (dialog.open) select(tab); }};
})();
