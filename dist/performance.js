'use strict';
// A separate disposable Worker measures the same daylight job on this
// device. It never uses the current location, forecast or production map.
const deviceSpeed = (() => {
  const names={wasm:'WebAssembly',webgpu:'WebGPU',webgl:'WebGL2',js:'JavaScript'};
  const key='luode-sun-speed-v1';
  let results={}, target='auto', status='Waiting for the map', worker, timeout, measured=false;
  const valid = value=>Number.isFinite(value?.ms) && value.ms>=0;
  let particleSample, contourScore, contourTest, observer, retest = false;
  const disk = {readonly:[],readwrite:[]}, stalls = [];
  let reused = 0, requests = 0;
  function track(tx,mode) {
    const start = performance.now();
    tx.addEventListener('complete',()=>{
      const values = disk[mode];
      values.push(performance.now()-start);
      if (values.length>64) values.shift();
    });
  }
  function hits(saved,total) {
    reused += saved;
    requests += total;
  }
  function particles(sample) {
    particleSample = {...sample,at:performance.now()};
  }
  const contours = () => contourScore?.engine==='wasm' ? 'wasm' : 'js';
  const contourKey = 'luode-contour-speed-v1';
  function measureContours() {
    if (contourTest) return;
    let timer;
    function finish(score) {
      clearTimeout(timer);
      contourTest?.terminate();
      contourTest = null;
      if (!score) {
        contourScore = null;
        try { sessionStorage.removeItem(contourKey); } catch {}
      } else {
        contourScore = score;
        try { sessionStorage.setItem(contourKey,JSON.stringify({score,at:Date.now()})); } catch {}
      }
      paint();
    }
    try {
      contourTest = new Worker(terrainPixels.url);
      paint();
      contourTest.onmessage = ({data}) => finish(data.failed ? null : data);
      contourTest.onerror = e => { e.preventDefault(); finish(); };
      contourTest.onmessageerror = () => finish();
      timer = setTimeout(()=>finish(),5000);
      contourTest.postMessage({kind:'benchmark'});
    } catch { finish(); }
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
    const {field,shade,tile}=analysisQueue.metrics;
    const time=stat=>stat ? stat.ms+' ms' : '—';
    $('perfRenderer').textContent=glReady ? 'WebGL2 · 3D' : relief ? 'Canvas · 3D' : 'Canvas · 2D';
    const drag=terrainMotion?.sample;
    $('perfDrag').textContent=drag?.elapsed ?
      Math.round(1000*drag.count/drag.elapsed)+' fps · '+Math.round(drag.worst)+' ms max' : '—';
    const ms = n => Number.isFinite(n) ? fmt(n,1)+' ms' : '—';
    const percentile = (a,p) => [...a].sort((a,b)=>a-b)[Math.ceil(a.length*p)-1];
    $('perfWorkers').textContent=analysisQueue.workerCount()+Number(terrainPixels.active())+Number(particleLayer.offscreen());
    const now=performance.now();
    const sample = now-particleSample?.at<1800 ? particleSample : null;
    const frames = sample?.frames || [];
    const avg = frames.reduce((n,t)=>n+t,0)/frames.length;
    $('perfFrames').textContent=avg ? Math.round(1000/avg)+' fps' : 'Idle';
    $('perfInterval').textContent=avg ? ms(avg)+' · '+ms(percentile(frames,0.95)) : '—';
    $('perfParticles').textContent=(particleLayer.offscreen() ? 'Offscreen' : 'Canvas')+
      (sample ? ' · '+ms(sample.ms) : '');
    $('perfCompute').textContent=field ? (field.worker ? ms(field.compute) : 'Local JS')+
      (field.reused ? ' · reused grid' : ' · new grid') : '—';
    $('perfTile').textContent=tile ? time(tile)+' · '+names[tile.engine] : '—';
    $('perfRadar').textContent=ms(analysisQueue.metrics.radar);
    $('perfSatellite').textContent=ms(analysisQueue.metrics.satellite);
    $('perfContourJS').textContent=ms(contourScore?.js);
    $('perfContourWasm').textContent=ms(contourScore?.wasm);
    $('perfContour').textContent=contourTest ? 'Testing…' : names[contours()];
    $('perfDisk').textContent=ms(percentile(disk.readonly,0.5))+' · '+ms(percentile(disk.readwrite,0.5));
    $('perfHits').textContent=requests ? Math.round(100*reused/requests)+'%' : '—';
    $('perfLong').textContent=observer ? stalls.filter(t=>now-t<60000).length : '—';
    const heap=performance.memory?.usedJSHeapSize;
    $('perfHeap').textContent=heap ? fmt(heap/1048576)+' MiB' : '—';
    $('perfField').textContent=time(field);
    const label=shade?.worker ? names[shade.engine] || 'Cached / night' : 'Local JS';
    $('perfSun').textContent=shade ? time(shade)+' · '+label : '—';
  }
  function paint() {
    const winner=order()[0];
    const chosen=engines()[0];
    $('speedStatus').textContent=status;
    $('runSpeed').disabled=!!worker || !!contourTest;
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
    // Serialize the timed kernels so simultaneous benchmarks do not
    // distort the rankings on devices with only a few CPU cores.
    if (!contourScore || retest) measureContours();
    retest = false;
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
    $('runSpeed').onclick=()=>{
      retest=true;
      run();
    };
    if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
      observer = new PerformanceObserver(list=>{
        for (const entry of list.getEntries()) stalls.push(entry.startTime);
        while (stalls.length && performance.now()-stalls[0]>60000) stalls.shift();
      });
      observer.observe({type:'longtask'});
    }
    try {
      const cached=JSON.parse(sessionStorage.getItem(contourKey));
      const age=Date.now()-cached?.at;
      if (age>=0 && age<86400000 && Number.isFinite(cached?.score?.js)) contourScore=cached.score;
    } catch {}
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
    if (measured && contourScore) return;
    function idle() {
      if ((measured && contourScore) || document.hidden) return;
      if (window.requestIdleCallback) window.requestIdleCallback(start,{timeout:3000});
      else setTimeout(start,500);
    }
    function start() {
      if (!document.hidden) {
        document.removeEventListener('visibilitychange',idle);
        if (!measured) run();
        else if (!worker && !contourScore) measureContours();
      }
    }
    document.addEventListener('visibilitychange',idle);
    setTimeout(idle,1500);
  }
  return {setup,engines,report,particles,contours,track,hits};
})();
