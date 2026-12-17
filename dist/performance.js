'use strict';
// A separate disposable Worker measures the same daylight job on this
// device. It never uses the current location, forecast or production map.
const deviceSpeed = (() => {
  const names={wasm:'WebAssembly',webgpu:'WebGPU',webgl:'WebGL2',js:'JavaScript'};
  const key='luode-sun-speed-v1';
  let results={}, target='auto', status='Waiting for the map', worker, timeout, measured=false;
  const valid = value=>Number.isFinite(value?.ms) && value.ms>=0;
  const paints=[];
  function frame(stamp) {
    paints.push(stamp);
    if (paints.length>240) paints.shift();
  }
  function order() {
    return Object.keys(names).filter(k=>valid(results[k])).sort((a,b)=>results[a].ms-results[b].ms);
  }
  function engines() {
    const ranked=order();
    if (!ranked.length) return ['wasm','js'];
    return target==='auto' ? ranked : [target,...ranked.filter(k=>k!==target)];
  }
  function redraw() {
    if (active.has('sunlight') || active.has('exposure')) drawField();
  }
  function report() {
    const {field,shade}=analysisQueue.metrics;
    const time=stat=>stat ? stat.ms+' ms' : '—';
    $('perfRenderer').textContent=glReady ? 'WebGL2 · 3D' : relief ? 'Canvas · 3D' : 'Canvas · 2D';
    const drag=terrainMotion?.sample;
    $('perfDrag').textContent=drag?.elapsed ?
      Math.round(1000*drag.count/drag.elapsed)+' fps · '+Math.round(drag.worst)+' ms max' : '—';
    $('perfWorkers').textContent=analysisQueue.workerCount();
    const now=performance.now();
    const fps=paints.filter(t=>now-t<1000).length;
    $('perfFrames').textContent=fps ? fps+' fps' : 'Idle';
    $('perfField').textContent=time(field);
    const label=shade?.worker ? names[shade.engine] || 'Cached / night' : 'Local JS';
    $('perfSun').textContent=shade ? time(shade)+' · '+label : '—';
  }
  function paint() {
    const winner=order()[0];
    const chosen=engines()[0];
    $('speedStatus').textContent=status;
    $('runSpeed').disabled=!!worker;
    $('sunMode').disabled=!!worker || !winner;
    $('sunMode').value=target;
    $('speedChoice').textContent=winner ? names[chosen] : '—';
    for (const [id,label] of Object.entries(names)) {
      const row=$('speed-'+id), value=results[id];
      row.classList.toggle('fastest',id===winner);
      row.firstElementChild.textContent=label+(id===winner ? ' · fastest' : '');
      row.lastElementChild.textContent=valid(value) ? fmt(value.ms,1)+' ms' : value?.error || '—';
      $('sunMode').querySelector('[value="'+id+'"]').disabled=!valid(value);
    }
    report();
  }
  function stop(message) {
    clearTimeout(timeout);
    worker?.terminate();
    worker=null;
    status=message;
    paint();
  }
  function run() {
    if (worker) return;
    measured=true;
    try {
      worker=new Worker(analysisQueue.workerURL);
      status='Starting local test…';
      paint();
      timeout=setTimeout(()=>stop('Test timed out. Kept the previous setting.'),16000);
      worker.onerror=e=>{
        e.preventDefault();
        stop('Test worker unavailable. The map can still run locally.');
      };
      worker.onmessageerror=()=>stop('Could not read the test results.');
      worker.onmessage=({data})=>{
        if (data.progress) {
          status='Testing '+names[data.progress]+'…';
          paint();
          return;
        }
        if (!data.results || !valid(data.results.js)) return stop('Test failed. Kept the previous setting.');
        results=data.results;
        target='auto';
        try { sessionStorage.setItem(key,JSON.stringify({results,at:Date.now()})); } catch {}
        stop('Fastest verified result selected.');
        redraw();
      };
      worker.postMessage({kind:'benchmark'});
    } catch {stop('Test worker unavailable. The map can still run locally.');}
  }
  function setup() {
    for (const [id,label] of Object.entries(names)) {
      const row=document.createElement('div');
      row.id='speed-'+id;
      row.append(document.createElement('span'),document.createElement('strong'));
      $('speedScores').append(row);
      $('sunMode').append(new Option(label,id));
    }
    $('sunMode').onchange=()=>{
      target=$('sunMode').value;
      status=target==='auto' ? 'Fastest verified result selected.' : 'Manual selection for this page.';
      paint();
      redraw();
    };
    $('runSpeed').onclick=run;
    try {
      const cached=JSON.parse(sessionStorage.getItem(key));
      const age=Date.now()-cached?.at;
      if (age>=0 && age<86400000 && valid(cached?.results?.js)) {
        results=cached.results;
        status='Using the test from this tab.';
        measured=true;
      }
    } catch {}
    paint();
    if (measured) return;
    function idle() {
      if (measured || document.hidden) return;
      if (window.requestIdleCallback) window.requestIdleCallback(start,{timeout:3000});
      else setTimeout(start,500);
    }
    function start() {
      if (!measured && !document.hidden) {
        document.removeEventListener('visibilitychange',idle);
        run();
      }
    }
    document.addEventListener('visibilitychange',idle);
    setTimeout(idle,1500);
  }
  return {setup,engines,report,frame};
})();
