'use strict';
// GPX, ski and Outdoor lines share one profile. Selecting a line leaves the
// forecast pin in place. Weather colours use the existing grid only.
const routeProfile = (() => {
  const panel = $('routeProfile'), marker = $('profileMarker'), path = $('profilePath');
  const metric = $('profileMetric'), scrub = $('profileScrub'), plot = $('profilePlot');
  const valid = Number.isFinite, distance = m => valid(m) ? mapTools.distance(m) : '—';
  const degrees = n => valid(n) ? fmt(n,1)+'°' : '—';
  const hours = n => {
    if (!valid(n)) return '—';
    const minutes = Math.round(n*60);
    return Math.floor(minutes/60)+'h '+String(minutes%60).padStart(2,'0')+'m';
  };
  const zone = () => point?.timezone || offlinePack?.row.timezone || 'UTC';
  const date = () => clock(stampTime(),zone(),{day:'numeric',month:'short',year:'numeric'});
  const isWeather = () => ['wind','temp','depth'].includes(metric.value);
  let current, redraw;

  function moving() {
    marker.hidden = true;
    path.setAttribute('hidden','');
  }
  function close() {
    if (!current) return;
    current.nearbyController?.abort();
    current.request.controller.abort();
    current.request.close();
    current = null;
    gpsTracker.route(null);
    clearTimeout(redraw);
    redraw = null;
    panel.hidden = true;
    moving();
    map.attributionControl?.removeAttribution(demCredit);
  }
  function checkLayers() {
    if (!current) return;
    const f = current.feature;
    if (f.outdoor ? !outdoorMap.enabled(f) : f.gpx ? !gpxRoutes.tracks().some(t=>t.gpx===f.gpx) : !skiMap.layerEnabled(f)) close();
  }
  function project(p) {
    const center = (glReady ? gl : map).getCenter().lng;
    return screenPoint(L.latLng(p.lat, p.lng+360*Math.round((center-p.lng)/360)));
  }
  function position() {
    if (movingMap) return;
    const p = project(current.samples[current.index]);
    marker.hidden = !(p.x>=0 && p.y>=0);
    marker.style.transform = 'translate('+p.x+'px,'+p.y+'px)';
  }
  function draw() {
    if (!current || movingMap) return;
    // Keep native depth-tested geometry on the pitched map.
    path.toggleAttribute('hidden',!!(glReady || relief));
    if (!glReady && !relief) {
      const d = current.samples.map(p => {
        const {x,y} = project(p);
        return (p.start ? 'M' : 'L') + x + ' ' + y;
      }).join('');
      path.firstElementChild.setAttribute('d', d);
    }
    position();
  }
  function layout() {
    if (!current) return;
    if (!$('week').hidden || !$('historyPanel').hidden ||
        (smallScreen.matches && (!$('layersPane').hidden || !$('pointPane').hidden))) return close();
    const size = map.getSize();
    const clockTop = $('forecastTimeline').offsetTop || size.y-60;
    const bottom = size.y - clockTop + 8;
    const side = id => smallScreen.matches || $(id).hidden ? 8 : $(id).offsetWidth+28;
    let left = side('layersPane'), right = side('pointPane');
    if (size.x-left-right < 355) left = right = 8;
    panel.style.width = Math.min(570,size.x-left-right)+'px';
    panel.style.left = (left + (size.x-left-right-panel.offsetWidth)/2)+'px';
    panel.style.bottom = bottom+'px';
    panel.style.maxHeight = Math.max(100,clockTop-85)+'px';
    chart();
  }
  function fit() {
    gpsTracker.release();
    const [w,s,e,n] = current.bounds;
    const size = map.getSize();
    const left = Math.min(36+$('layersPane').offsetWidth, size.x*.38);
    const right = Math.min(36+$('pointPane').offsetWidth, size.x*.38);
    const top = Math.min(glReady || relief ? 125 : 75,size.y*.23);
    const bottom = Math.min(size.y-panel.offsetTop+(glReady ? 84 : 32),size.y-top-60);
    if (glReady) gl.fitBounds([[w,s],[e,n]],{duration:0,maxZoom:16,padding:{left,right,top,bottom}});
    else map.fitBounds([[s,w],[n,e]],{animate:false,maxZoom:17,
      paddingTopLeft:[left,top],paddingBottomRight:[right,bottom]});
  }
  function scale() {
    const id = metric.value;
    if (id==='angle') return [[0,30,35,40,45],['#78d8c2',...defs.slope[4]],'°'];
    const key = id==='sun' ? 'exposure' : id;
    return [defs[key][3],defs[key][4],defs[key][1]];
  }
  function legend() {
    const [ticks,colours,unit] = scale();
    const labels = ticks.map((t,i) => {
      const label = document.createElement('span');
      label.style.setProperty('--swatch',colours[i]);
      label.textContent = t + (i===ticks.length-1 ? '+ '+unit : '');
      return label;
    });
    $('profileScale').replaceChildren(...labels);
  }
  function value(p) {
    if (metric.value==='angle') return degrees(p.angle)+(valid(p.aspect) ? ' '+compass(p.aspect) : '');
    if (metric.value==='sun') return hours(p.sun);
    return val(p.weather,defs[metric.value][1],metric.value==='depth' ? 0 : 1);
  }
  function chart() {
    if (!current) return;
    const {samples,length,summary,index} = current;
    const w=plot.clientWidth, h=plot.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio,2);
    plot.width = w*ratio;
    plot.height = h*ratio;
    const ctx = plot.getContext('2d');
    ctx.scale(ratio,ratio);
    const left = 43, right = w-7, top = 9, bottom = h-19, span = right-left;
    const dx = p => left + span*p.d/length;
    const {low,high} = summary;
    const dy = p => low===high ? (top+bottom)/2 : top+(high-p.elevation)/(high-low)*(bottom-top);
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = '#b2c8c0';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    if (valid(high)) {
      for (const height of low===high ? [high] : [low,(low+high)/2,high]) {
        const y = dy({elevation:height});
        ctx.fillText(fmt(height)+' m',left-6,y,36);
        ctx.fillStyle = '#ffffff22';
        ctx.fillRect(left,y,span,1);
        ctx.fillStyle = '#b2c8c0';
      }
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(current.loading ? 'Reading terrain…' : 'No elevation data here',w/2,bottom/2);
    }
    for (const f of [0,.5,1]) {
      ctx.textAlign = f===0 ? 'left' : f===1 ? 'right' : 'center';
      ctx.fillText(distance(length*f),left+span*f,h-6);
    }
    const [ticks,colours] = scale();
    const key = isWeather() ? 'weather' : metric.value;
    function tint(a,b) {
      if (!valid(a) || !valid(b)) return '#8d9f9e';
      const n = Math.max(0,ticks.findLastIndex(t => (a+b)/2>=t));
      return colours[n];
    }
    ctx.lineJoin = ctx.lineCap = 'round';
    for (let i=1; i<samples.length; i++) {
      const a=samples[i-1], b=samples[i];
      if (b.start) {
        ctx.fillStyle = '#d2e7e5aa';
        for (let y=top; y<bottom; y+=6) ctx.fillRect(dx(b),y,1,3);
        continue;
      }
      const x=dx(a), x2=dx(b), colour=tint(a[key],b[key]);
      ctx.fillStyle = ctx.strokeStyle = colour;
      ctx.fillRect(x,bottom+1,x2-x+.5,3);
      if (!valid(a.elevation) || !valid(b.elevation)) continue;
      ctx.beginPath();
      ctx.moveTo(x,dy(a));
      ctx.lineTo(x2,dy(b));
      ctx.lineWidth = 2.7;
      ctx.stroke();
      ctx.lineTo(x2,bottom);
      ctx.lineTo(x,bottom);
      ctx.closePath();
      ctx.globalAlpha = .2;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (!$('nearbyList').hidden && current.nearby) {
      let last=-Infinity;
      ctx.textAlign='center';
      ctx.font='bold 11px system-ui, sans-serif';
      for (const stop of current.nearby) {
        const x=dx(stop);
        if (x-last<16) continue;
        last=x;
        ctx.fillStyle=stop.point.colour;
        ctx.beginPath(); ctx.arc(x,top,7,0,Math.PI*2); ctx.fill();
        ctx.fillStyle='white';
        ctx.fillText(outdoorData.layers[stop.point.k][1],x,top+.5,11);
      }
    }
    const p = samples[index], x = dx(p), y = valid(p.elevation) ? dy(p) : bottom;
    ctx.fillStyle = '#faffec';
    ctx.fillRect(x-.65,top,1.3,bottom-top+4);
    ctx.beginPath();
    ctx.arc(x,y,4.2,0,Math.PI*2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#10201e';
    ctx.stroke();
    const readout = [distance(p.d),val(p.elevation,'m'),value(p)].join(' · ');
    $('profileValue').textContent = readout;
    scrub.setAttribute('aria-valuetext',readout);
    scrub.value = p.d/length*10000;
  }
  function select(index) {
    if (index===current.index) return;
    current.index = index;
    chart();
    position();
  }
  function display() {
    const s = current.summary = routeAnalysis.stats(current);
    $('profileDistance').textContent = distance(current.length);
    $('profileUp').textContent = val(s.up,'m');
    $('profileDown').textContent = val(s.down,'m');
    $('profileHigh').textContent = val(s.complete ? s.high : null,'m');
    $('profileMax').textContent = degrees(s.steepest);
    $('profileSteep').textContent = distance(s.steep);
    $('profileClimb').textContent = valid(s.up) ? hours(s.up/300) : '—';
    $('profileSun').textContent = hours(s.sun);
    const source = current.usesTerrain ? 'Terrain heights' : current.raw ? 'GPX heights' : '';
    const notes = [source];
    if (offlineMode && $('profileFit').disabled) notes.push('Extends outside saved area');
    if (current.loading) notes.push('Reading terrain…');
    else if (!current.dem) notes.push(current.error || 'Terrain unavailable');
    else {
      notes.push('≈ '+fmt(current.dem.metres)+' m terrain grid');
      if (!s.complete || s.steep==null) notes.push('Partial terrain');
      if (current.sunPending) notes.push('Calculating sunlight…');
      else if (s.sun==null) notes.push('Sun data incomplete');
    }
    if (isWeather()) {
      const count = current.samples.filter(p=>valid(p.weather)).length;
      notes.push(count ? (count===current.samples.length ? 'Forecast grid' : 'Partial forecast grid') :
        'No grid values here. Select the matching weather layer.');
      notes.push(clock(stampTime(),zone(),{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZoneName:'short'}));
    } else if (current.dem) notes.push(date()+' · '+zone().replaceAll('_',' '));
    $('profileStatus').textContent = notes.filter(Boolean).join(' · ');
    chart();
  }
  function weather() {
    if (!isWeather()) return;
    const stamp = stampTime(), field = defs[metric.value][2];
    for (const p of current.samples) {
      const read = gridReadings(p,stamp);
      p.weather = read?.(field);
    }
  }
  async function sunlight(job) {
    const day = date()+zone();
    if (!job.dem || job.day===day) return;
    job.day = day;
    job.sunPending = true;
    for (const p of job.samples) p.sun = null;
    display();
    const result = await analysisQueue('routeSun',{dem:job.dem,positions:job.positions,
      ll:job.ll,stamp:stampTime(),zone:zone()}).catch(()=>null);
    if (job!==current || job.day!==day) return;
    job.sunPending = false;
    job.samples.forEach((p,i) => { p.sun = result?.hours[i]; });
    display();
  }
  function update() {
    if (!current || redraw!=null) return;
    if (pastMap || !$('week').hidden || !$('historyPanel').hidden) return close();
    if (!isWeather() && (!current.dem || current.day===date()+zone())) return;
    redraw = setTimeout(() => {
      redraw = null;
      if (!current) return;
      weather();
      display();
      sunlight(current);
    },100);
  }
  async function terrain(job) {
    const [w,s,e,n] = job.bounds;
    const bounds = [...world({lat:n,lng:w}),...world({lat:s,lng:e})];
    job.ll = [(s+n)/2,(w+e)/2];
    const {controller} = job.request;
    try {
      if (offlineMode && !offlinePack) throw Error();
      const dem = await sunOverlay.mosaic(bounds,job.ll,controller.signal,true);
      if (current!==job) return;
      job.positions = routeAnalysis.terrain(job,dem,sunOverlay.pixel);
      job.dem = dem;
    } catch (error) {
      if (current!==job) return;
      job.error = error.message?.includes('Zoom in') ? 'Section too large for terrain analysis' : 'Terrain unavailable';
    } finally { job.request.close(); }
    job.loading = false;
    display();
    sunlight(job);
  }

  function fold(on) {
    panel.classList.toggle('folded',on);
    $('profileFold').setAttribute('aria-expanded',String(!on));
    $('profileFold').setAttribute('aria-label',on ? 'Expand profile' : 'Collapse profile');
  }
  function open(feature, clicked) {
    close();
    closeInspection();
    mapTools.close();
    if (!$('week').hidden) toggleWeek(false);
    if (smallScreen.matches) {
      setPane('point',false);
      setPane('layers',false);
      mapTools.foldTimeline();
    }
    const length = ([x,y],[u,v]) => L.latLng(y,x).distanceTo(L.latLng(v,u));
    let profile;
    try { profile = routeAnalysis.build(feature.parts,feature.heights,length); }
    catch (error) { return modelChooser.say(error.message); }
    current = {...profile,feature,request:boundedRequest(),index:0,loading:true};
    gpsTracker.route(current);
    if (clicked) {
      let best = Infinity;
      current.samples.forEach((p,i) => {
        const d = clicked.distanceTo(L.latLng(p.lat,p.lng));
        if (d<best) { best=d; current.index=i; }
      });
    }
    map.attributionControl?.addAttribution(demCredit);
    $('profileTitle').textContent = feature.label || feature.kind;
    const label = feature.parts.length>1 ? feature.parts.length+' sections' : 'Route profile';
    $('profileKind').textContent = feature.gpx ? 'GPX · '+label : feature.kind+' · Mapped section';
    const details = $('profileDetails');
    $('nearbyList').hidden=true;
    $('nearbyList').replaceChildren();
    $('profileNearby').setAttribute('aria-expanded','false');
    details.hidden = !feature.route && !feature.outdoor;
    if (feature.outdoor) {
      details.textContent=feature.description?'Route description':'Route details';
      details.onclick=()=>outdoorMap.details(feature);
    } else if (feature.route) {
      const info = skiData.routeInfo(feature.record);
      details.textContent = info?.description ? 'Route description' : 'Route details';
      details.onclick = () => skiMap.showRoute(feature, info);
    }
    $('profileNotes').hidden = true;
    $('profileInfo').setAttribute('aria-expanded','false');
    metric.value = 'angle';
    fold(map.getSize().y<570);
    panel.hidden = false;
    panel.scrollTop = 0;
    const [west,south,east,north] = current.bounds;
    const canFit = !offlineMode || offlineBounds?.contains(L.latLngBounds([south,west],[north,east]));
    $('profileFit').disabled = !canFit;
    legend();
    display();
    layout();
    const outside = !clicked || project(current.samples[current.index]).y>panel.offsetTop-15;
    if (outside && canFit) fit();
    draw();
    terrain(current);
  }
  async function nearby() {
    const job=current, list=$('nearbyList');
    list.hidden=!list.hidden;
    $('profileNearby').setAttribute('aria-expanded',String(!list.hidden));
    chart();
    if (list.hidden || job.nearby || job.nearbyController) return;
    list.textContent='Looking for places within 150 m…';
    const controller=job.nearbyController=new AbortController();
    try {
      const {points,partial}=await outdoorMap.nearby(job,controller.signal);
      if (current!==job) return;
      const metres=([x,y],[u,v])=>L.latLng(y,x).distanceTo(L.latLng(v,u));
      job.nearby=routeAnalysis.along(job.feature.parts,points,metres);
      const note=document.createElement('p');
      note.textContent=(partial?'Partial coverage. ':'')+(job.nearby.length ?
        'Within 150 m · Offsets are straight-line distances. Access may differ.' : 'No mapped places found within 150 m.');
      list.replaceChildren(note);
      let count=0;
      function more() {
        const end=Math.min(job.nearby.length,count+40);
        for (;count<end;count++) {
          const {d,point,gap}=job.nearby[count];
          const button=document.createElement('button');
          const symbol=document.createElement('span'), name=document.createElement('span');
          symbol.className='outdoor-symbol';
          symbol.textContent=outdoorData.layers[point.k][1];
          symbol.style.background=point.colour;
          name.textContent=point.label;
          button.append(distance(d),symbol,name,Math.round(gap)+' m off');
          button.onclick=()=>{
            let index=0;
            job.samples.forEach((s,i)=>{
              if (Math.abs(s.d-d)<Math.abs(job.samples[index].d-d)) index=i;
            });
            select(index);
            outdoorMap.details(point);
          };
          list.append(button);
        }
        if (count<job.nearby.length) {
          const next=document.createElement('button');
          next.textContent='More places';
          next.onclick=()=>{ next.remove(); more(); };
          list.append(next);
        }
      }
      more();
      chart();
    } catch {
      if (current===job) list.textContent='Nearby data unavailable. Reopen to retry.';
    } finally { job.nearbyController=null; }
  }
  function setup() {
    $('profileClose').onclick = close;
    $('profileFit').onclick = fit;
    $('profileFold').onclick = () => fold(!panel.classList.contains('folded'));
    $('profilePoint').onclick = () => {
      const p = current.samples[current.index];
      pinInspection(L.latLng(p.lat,p.lng),false);
    };
    $('profileNearby').onclick = nearby;
    $('profileInfo').onclick = () => {
      const notes = $('profileNotes');
      notes.hidden = !notes.hidden;
      $('profileInfo').setAttribute('aria-expanded',String(!notes.hidden));
      if (!notes.hidden) panel.scrollTop = panel.scrollHeight;
    };
    metric.onchange = () => { legend(); weather(); display(); };
    scrub.max = 10000;
    scrub.oninput = () => {
      const d = +scrub.value/10000*current.length;
      let best = Infinity, at = 0;
      current.samples.forEach((p,i) => {
        if (Math.abs(p.d-d)<best) { at=i; best=Math.abs(p.d-d); }
      });
      select(at);
    };
    scrub.onkeydown = e => {
      const step = {ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];
      if (!step) return;
      e.preventDefault();
      select(Math.max(0,Math.min(current.samples.length-1,current.index+step)));
    };
    scrub.onpointermove = e => {
      if (e.pointerType!=='mouse' || e.buttons) return;
      const r = scrub.getBoundingClientRect();
      scrub.value = (e.clientX-r.left)/r.width*10000;
      scrub.oninput();
    };
    document.addEventListener('keydown', e => {
      if (e.key==='Escape' && current && !document.querySelector('dialog[open]')) close();
    });
    const resize = new ResizeObserver(layout);
    for (const id of ['atlas','forecastTimeline','layersPane','pointPane','profileGraph','historyPanel','week']) resize.observe($(id));
  }
  return {open,close,draw,moving,setup,update,checkLayers,active:()=>!!current};
})();
