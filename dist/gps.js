'use strict';
// Keep device readings separate from forecast values and terrain heights.
const gpsData = (() => {
  const valid=Number.isFinite;
  function read({coords:c,timestamp:at},now) {
    if (!c || !valid(at) || at>now+5000 || now-at>30000 ||
      !valid(c.latitude) || Math.abs(c.latitude)>85.0511 ||
      !valid(c.longitude) || Math.abs(c.longitude)>180) return;
    const positive=n=>valid(n) && n>=0 ? n : null;
    return {lat:c.latitude,lng:c.longitude,at,accuracy:positive(c.accuracy),
      height:valid(c.altitude)?c.altitude:null,vertical:positive(c.altitudeAccuracy),
      speed:positive(c.speed),course:valid(c.heading) && c.heading>=0 && c.heading<360 && c.speed!==0 ? c.heading:null};
  }
  // Estimate progress in the recorded direction. Never bridge two GPX parts.
  function progress(samples,fix) {
    const cos=Math.cos(fix.lat*Math.PI/180);
    let best;
    for (let i=1;i<samples.length;i++) {
      const a=samples[i-1],b=samples[i];
      if (b.start || b.d===a.d) continue;
      const x=(fix.lng-a.lng+360*Math.round((a.lng-fix.lng)/360))*cos,y=fix.lat-a.lat;
      const u=(b.lng-a.lng)*cos,v=b.lat-a.lat;
      const t=Math.max(0,Math.min(1,(x*u+y*v)/(u*u+v*v || 1)));
      const gap=111195*Math.hypot(x-t*u,y-t*v);
      if (best && best.gap<=gap) continue;
      best={gap,index:i,t,left:samples.at(-1).d-(a.d+t*(b.d-a.d))};
    }
    if (!best) return;
    let climb=0;
    for (let j=best.index;j<samples.length;j++) {
      const a=samples[j-1],b=samples[j];
      if (b.start) continue;
      if (!valid(a.elevation) || !valid(b.elevation)) {climb=null;break;}
      climb+=Math.max(0,b.elevation-a.elevation)*(j===best.index ? 1-best.t : 1);
    }
    return {...best,climb};
  }
  function gpx(points) {
    const name='GPS '+new Date(points[0].at).toISOString();
    const rows=['<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="OpenSkiWeather" xmlns="http://www.topografix.com/GPX/1/1">',
      '<trk><name>'+name+'</name><trkseg>'];
    for (const [i,p] of points.entries()) {
      if (i && p.at-points[i-1].at>30000) rows.push('</trkseg><trkseg>');
      rows.push('<trkpt lat="'+p.lat.toFixed(7)+'" lon="'+p.lng.toFixed(7)+'">'+
        (p.height==null ? '' : '<ele>'+p.height.toFixed(1)+'</ele>')+
        '<time>'+new Date(p.at).toISOString()+'</time></trkpt>');
    }
    rows.push('</trkseg></trk></gpx>');
    return rows.join('\n');
  }
  return {read,progress,gpx};
})();

// A screen lock only prevents idle sleep while the page is visible.
// The OS may revoke it at any time, especially in power-saving mode.
function gpsScreen(api, show) {
  let current, version=0;
  return async (wanted,visible)=>{
    const token=++version;
    if (current && wanted && visible) return;
    if (current) {
      const previous=current;
      current=null;
      previous.release().catch(()=>{});
    }
    if (!api) return show(false,'Unsupported');
    if (!wanted || !visible) return show(wanted,wanted?'Paused':'Off');
    show(true,'Requesting…');
    try {
      const lock=await api.request('screen');
      if (token!==version) return lock.release().catch(()=>{});
      if (lock.released) return show(false,'Released');
      current=lock;
      lock.addEventListener('release',()=>{
        if (current!==lock) return;
        current=null;
        show(document.hidden,document.hidden?'Paused':'Released');
      },{once:true});
      show(true,'Active');
    } catch {
      if (token===version) show(false,'Unavailable');
    }
  };
}

const gpsTracker = (() => {
  const bar=$('gpsBar'), dot=$('gpsFix'), locate=$('locate'), follow=$('gpsFollow');
  const record=$('gpsRecord'), stopButton=$('gpsStop');
  const distance=m=>mapTools.distance(m);
  const wake=$('gpsWake');
  const keepAwake=gpsScreen(navigator.wakeLock,(wanted,state)=>{
    wake.checked=wanted;
    $('wakeState').textContent=state;
  });
  let session, route, recording, draft, saving=false, failed=false, note='', dismiss;
  function checkpoint() {
    if (recording && !saving && !failed) draft?.flush(recording);
  }
  const age=p=>Math.max(0,Math.floor((Date.now()-p.at)/1000));
  const inside=p=>!offlineMode || !!offlineBounds?.contains([p.lat,p.lng]);
  const elapsed=seconds=>[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    .map(x=>String(x).padStart(2,'0')).join(':');
  function expand(on) {
    $('gpsDetails').hidden=!on;
    $('gpsSummary').setAttribute('aria-expanded',String(on));
    render();
  }
  function draw() {
    const p=session?.last;
    if (!p || !inside(p) || (relief && !relief.scene)) {dot.hidden=true;return;}
    const center=(glReady?gl:map).getCenter().lng;
    const pt=screenPoint(L.latLng(p.lat,p.lng+360*Math.round((center-p.lng)/360)));
    const size=map.getSize();
    dot.hidden=!(pt.x>=0 && pt.y>=0 && pt.x<=size.x && pt.y<=size.y);
    if (dot.hidden) return;
    dot.style.transform='translate('+pt.x+'px,'+pt.y+'px)';
    dot.classList.toggle('stale',age(p)>30);
    dot.firstElementChild.hidden=p.course==null || age(p)>30;
    if (!dot.firstElementChild.hidden)
      dot.firstElementChild.style.transform='rotate('+(p.course-mapCompass.bearing())+'deg)';
  }
  function render() {
    const s=session, p=s?.last, stale=p && age(p)>30;
    locate.setAttribute('aria-pressed',String(!!s));
    locate.title=s?'Stop GPS tracking':'Start GPS tracking';
    locate.setAttribute('aria-label',locate.title);
    const hidden=!s && !note && !recording && !saving;
    if (bar.hidden!==hidden) {
      bar.hidden=hidden;
      $('atlas').classList.toggle('gps-open',!hidden);
    }
    draw();
    if (bar.hidden) return;
    bar.classList.toggle('gps-stale',!p || stale || !!s.warning);
    bar.classList.toggle('recording',!!recording && !!s);
    const status=!s ? (saving?'Saving GPX…':failed?'Unsaved GPX':note) : s.warning ||
      (!p?'Finding GPS…':!inside(p)?'Outside saved area':stale?'Last fix':recording?'REC':'GPS');
    if ($('gpsStatus').textContent!==status) $('gpsStatus').textContent=status;
    const show=p && inside(p) && !s.warning;
    $('gpsSpeed').textContent=show ? (p.speed==null || stale?'—':(p.speed*3.6).toFixed(1))+' km/h':'';
    $('gpsHeight').textContent=show ? (p.height==null?'—':Math.round(p.height).toLocaleString('en-GB'))+' m':'';
    follow.hidden=!s;
    follow.disabled=!p || !inside(p) || stale;
    follow.setAttribute('aria-pressed',String(!!s?.follow));
    follow.title=s?.follow?'Pause GPS centring':'Follow GPS';
    follow.setAttribute('aria-label',follow.title);
    if ($('gpsDetails').hidden) return;
    $('gpsAccuracy').textContent=p?.accuracy==null?'—':'±'+distance(p.accuracy);
    $('gpsVertical').textContent=p?.vertical==null?'—':distance(p.vertical);
    $('gpsCourse').textContent=p?.course==null || stale?'—':Math.round(p.course)%360+'° '+compass(p.course);
    $('gpsTrip').textContent=s ? distance(s.metres):'—';
    $('gpsTime').textContent=s ? elapsed(age(s)):'—';
    $('gpsAge').textContent=p ? age(p)+' s ago':'—';
    $('gpsCoords').textContent=p ? p.lat.toFixed(5)+'°, '+p.lng.toFixed(5)+'°':'';
    const progress=p && !stale && !s.warning && route && gpsData.progress(route.samples,p);
    $('gpsRoute').hidden=!progress;
    if (progress) {
      const {gap,left,climb}=progress;
      $('gpsRoute').textContent='Route estimate · '+distance(gap)+' away · '+distance(left)+' left'+
        (climb==null ? '' : ' · ↑ '+distance(climb))+
        (p.speed>=.5 && !stale && gap<100 ? ' · ~'+Math.ceil(left/p.speed/60)+' min at current speed':'')+
        ' (profile order)';
    }
    $('wakeOption').hidden=!s;
    $('gpsNote').textContent=failed ? 'GPX save failed. Download a backup or retry before leaving.' : note || (recording ? 'Recording · '+recording.length+' fixes. '+
      (!draft || draft.unavailable ? 'No local backup. Save before leaving.' : 'Keep the map visible. Locking the phone can leave gaps.') :
      'Keep the map visible. Locking the phone can pause GPS, even in the installed app.');
    $('gpsExport').hidden=!recording || !failed;
    record.hidden=!s && !recording;
    record.disabled=saving || (!recording && (!p || stale));
    record.textContent=recording ? (failed?'Retry save':'Save GPX') : 'Record GPX';
    stopButton.textContent=s ? 'Stop GPS':'Close';
    stopButton.disabled=saving;
  }
  function release() {
    if (session?.follow) {session.follow=false;render();}
  }
  function centre(force=false) {
    const p=session?.last;
    if (!p || !session.follow || age(p)>30 || !inside(p) || !$('areaEditor').hidden) return;
    const view=glReady?gl:map;
    if (!force) {
      if (movingMap || glLoading || relief?.adjusting) return;
      // Use a dead band to avoid requesting new map data for GPS jitter.
      const size=map.getSize(), point=screenPoint(L.latLng(p.lat,p.lng));
      if (Math.hypot(point.x-size.x/2,point.y-size.y/2)<Math.min(size.x,size.y)*.12) return;
    }
    const z=glReady ? gl.getZoom()+1 : map.getZoom();
    const lng=p.lng+360*Math.round((view.getCenter().lng-p.lng)/360);
    viewLocation([p.lat,lng],!offlineMode && force ? Math.max(11,z) : z,true);
  }
  function receive(s,position) {
    if (session!==s) return;
    const p=gpsData.read(position,Date.now());
    if (!p) {s.warning='Waiting for GPS';render();return;}
    if (s.last && p.at<=s.last.at) return;
    const first=!s.last;
    if (s.anchor && p.at-s.last.at<=30000) {
      const d=L.latLng(p.lat,p.lng).distanceTo(s.anchor);
      if (d>=Math.max(3,Math.max(p.accuracy||0,s.anchor.accuracy||0)*.6)) {
        s.metres+=d;
        s.anchor=p;
      }
    } else s.anchor=p;
    s.last=p;
    s.warning='';
    if (recording && !saving && !failed && p.at-recording.at(-1).at>=1000) {
      recording.push(p);
      if (recording.length>=70000) save();
    }
    if (first && s.follow && place===s.original && !offlineMode && navigator.onLine && !route && !mapTools.measuring()) {
      const detail=p.accuracy==null?'Device location':'Accuracy ±'+distance(p.accuracy);
      updatePlace(['GPS start',detail,+p.lat.toFixed(4),+p.lng.toFixed(4)],false);
      livePanel.pin();
    }
    centre(first);
    render();
  }
  function briefly(text) {
    note=text;
    clearTimeout(dismiss);
    dismiss=setTimeout(()=>{if (note===text) {note='';render();}},6500);
    render();
  }
  function guard(e) {
    if (recording) {e.preventDefault();e.returnValue=true;}
  }
  function file(points=recording) {
    const name='GPS-'+new Date(points[0].at).toISOString().replaceAll(':','-')+'.gpx';
    return new File([gpsData.gpx(points)],name,{type:'application/gpx+xml'});
  }
  async function save() {
    if (!recording || saving) return;
    saving=true;
    render();
    try {
      await draft?.flush(recording);
      await gpxRoutes.saveRecording(file(),draft?.id);
      draft?.release();
      draft=null;
      failed=false;
      recording=null;
      window.removeEventListener('beforeunload',guard);
      briefly('GPX saved · Saved tracks');
    } catch {
      failed=true;
      expand(true);
    } finally { saving=false;render(); }
  }
  function stop(message='') {
    const s=session;
    session=null;
    if (s?.watch!=null) navigator.geolocation.clearWatch(s.watch);
    if (s) {
      clearInterval(s.timer);
      keepAwake(false,true);
    }
    clearTimeout(dismiss);
    note='';
    expand(false);
    if (recording && !failed) save();
    if (message) briefly(message);
  }
  function start() {
    if (session) return stop();
    if (saving || recording) return expand(true);
    if (!window.isSecureContext || !navigator.geolocation)
      return briefly('GPS requires HTTPS and location support.');
    clearTimeout(dismiss);
    note='';
    if (smallScreen.matches) {
      setPane('point',false);
      setPane('layers',false);
    }
    closeInspection();
    const s=session={at:Date.now(),original:place,follow:true,metres:0,generation:0};
    expand(false);
    keepAwake(false,true);
    let ticks=0;
    s.timer=setInterval(()=>{
      if (++ticks%5===0) checkpoint();
      render();
    },1000);
    watch(s);
  }
  function watch(s) {
    const run=++s.generation;
    if (s.watch!=null) navigator.geolocation.clearWatch(s.watch);
    try {
      s.watch=navigator.geolocation.watchPosition(pos=>{
        if (s.generation===run) receive(s,pos);
      },error=>{
        if (session!==s || s.generation!==run) return;
        if (error.code===1) return stop('GPS blocked · Check site permissions');
        s.warning=error.code===3?'GPS timed out · Waiting':'GPS unavailable · Waiting';
        render();
      },{enableHighAccuracy:true,maximumAge:0,timeout:15000});
    } catch {stop('GPS unavailable · Check site permissions');}
  }
  function setup() {
    locate.onclick=start;
    wake.disabled=!navigator.wakeLock;
    wake.onchange=()=>keepAwake(wake.checked,!document.hidden);
    $('gpsSummary').onclick=()=>{
      if (smallScreen.matches && $('gpsDetails').hidden) {
        setPane('point',false);
        setPane('layers',false);
      }
      expand($('gpsDetails').hidden);
    };
    const collapse=e=>{
      if (smallScreen.matches && !$('gpsDetails').hidden && !bar.contains(e.target)) expand(false);
    };
    document.addEventListener('pointerdown',collapse,true);
    document.addEventListener('focusin',collapse);
    let recovering=false;
    gpxLibrary.recoverDrafts((points,id)=>{
      recovering=true;
      return gpxRoutes.saveRecording(file(points),id,true);
    })
      .then(count=>{
        if (count && !session) briefly('Recovered GPX · Saved tracks');
      }).catch(()=>{
        if (recovering && !session) briefly('GPX recovery failed · Check storage');
      });
    follow.onclick=()=>{
      if (!session) return;
      session.follow=!session.follow;
      centre(true);
      render();
    };
    stopButton.onclick=()=>stop();
    $('gpsExport').onclick=()=>{
      if (!recording || saving) return;
      const backup=file(), link=document.createElement('a');
      link.href=URL.createObjectURL(backup);
      link.download=backup.name;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    };
    record.onclick=()=>{
      if (recording) return save();
      if (!session?.last) return;
      note='';
      recording=[session.last];
      draft=gpxLibrary.beginDraft();
      checkpoint();
      window.addEventListener('beforeunload',guard);
      render();
    };
    map.on('move',draw);
    $('map').addEventListener('keydown',e=>{if (e.key.startsWith('Arrow')) release();});
    map.on('dragstart',release);
    map.on('zoomstart',()=>{dot.hidden=true;});
    window.addEventListener('pagehide',()=>stop());
    document.addEventListener('visibilitychange',()=>{
      const s=session;
      if (!s) return;
      keepAwake(wake.checked,!document.hidden);
      if (document.hidden) return checkpoint();
      // A suspended watch may not emit again after a long interruption.
      if (!s.last || age(s.last)>15) watch(s);
      render();
    });
    document.addEventListener('keydown',e=>{if (e.key==='Escape') expand(false);});
  }
  return {setup,draw,release,route(value){route=value;render();}};
})();
