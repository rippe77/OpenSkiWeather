'use strict';
// One running computation and at most one waiting frame per lane.
// Rapid scrubbing must never build up a long queue of obsolete hours.
const analysisQueue = (() => {
  const lanes = new Map();
  const metrics = {};
  let spare;
  const workerURL = 'analysis-worker.js?v=55';
  function start(lane, task) {
    lane.running = true;
    const started = Date.now();
    const finish = (result,error) => {
      if (lane.worker) lane.worker.onmessage = lane.worker.onerror = lane.worker.onmessageerror = null;
      lane.running = false;
      if (!error) metrics[task.kind] = {ms: Date.now()-started, worker: !!lane.worker, engine: result?.engine, reused:result?.reused, compute:result?.compute};
      if (error) task.reject(error);
      else task.resolve(result);
      if (lane.release) return queue.releaseShade();
      if (lane.waiting) {
        const next = lane.waiting;
        lane.waiting = null;
        start(lane,next);
      }
    };
    function fallback() {
      lane.worker?.terminate();
      lane.worker = null;
      lane.sent = null;
      lane.local = true;
      try { finish(analyseMountain(task.kind,task.job)); }
      catch (error) { finish(null,error); }
    }
    if (lane.local) return fallback();
    try {
      lane.worker ??= new Worker(workerURL);
      lane.worker.onmessage = e => e.data?.analysisFailed ? fallback() : finish(e.data);
      lane.worker.onerror = e => { e.preventDefault(); fallback(); };
      lane.worker.onmessageerror = fallback;
      const {kind,job} = task;
      const terrain=kind==='shade' || kind==='day';
      if (kind==='field') {
        // Keep the original job intact for local replay if the worker dies.
        const packet = fieldPacket(job);
        if (job.view && lane.view===job.view) packet.view = true;
        const buffers = [packet.xy.buffer,packet.present.buffer,packet.values.buffer];
        if (spare) {
          packet.spare = spare;
          buffers.push(spare.rgba.buffer,spare.flow.buffer);
          spare = null;
        }
        lane.worker.postMessage({kind,job:packet},buffers);
        lane.view = job.view;
      } else lane.worker.postMessage({kind,job:terrain && lane.sent===job.dem ? {...job,dem:null} : job});
      if (terrain) lane.sent = job.dem;
    } catch { fallback(); }
  }
  const queue = (kind,job) => new Promise((resolve,reject) => {
    const key = kind === 'field' || kind === 'shade' ? kind : 'point';
    if (!lanes.has(key)) lanes.set(key,{});
    const lane = lanes.get(key);
    lane.release = false;
    const task = {kind,job,resolve,reject};
    if (!lane.running) return start(lane,task);
    lane.waiting?.resolve(null);
    lane.waiting = task;
  });
  queue.releaseShade = () => {
    const lane = lanes.get('shade');
    if (!lane) return;
    lane.waiting?.resolve(null);
    lane.waiting = null;
    if (!lane.running) {
      lane.worker?.terminate();
      lanes.delete('shade');
    } else lane.release = true;
  };
  // The particle renderer may still need the current flow for replay.
  // Return only a superseded frame, never a buffer still on display.
  queue.retire = frame => {
    if (frame && lanes.get('field')?.worker) spare = {rgba:frame.rgba,flow:frame.flow};
  };
  queue.workerURL = workerURL;
  queue.metrics = metrics;
  queue.workerCount = () => [...lanes.values()].filter(lane=>lane.worker).length;
  return queue;
})();

// Tile jobs differ from time frames. Keep all visible tiles and skip
// cancelled tiles before cloning their DEM into the worker.
const terrainPixels = (() => {
  const ids = new WeakMap(), queue = [];
  let worker, local = false, running = false, serial = 0;
  const url = 'terrain-worker.js?v=60';
  function pump() {
    if (running) return;
    while (queue.length && queue[0].signal.aborted) {
      const task = queue.shift();
      task.reject(task.signal.reason);
    }
    if (!queue.length) return;
    running = true;
    const {heights,coords,kind,resolve,reject} = queue.shift();
    const start = performance.now();
    function finish(output) {
      if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
      running = false;
      if (output) {
        analysisQueue.metrics.tile = {ms:Math.round(performance.now()-start),worker:!!worker,
          engine:output.engine,compute:output.compute,kind};
        resolve(output.rgba);
      }
      queueMicrotask(pump);
    }
    function fallback() {
      worker?.terminate();
      worker = null;
      local = true;
      try { finish({rgba:terrainRaster(heights,coords,kind),engine:'js'}); }
      catch (error) { reject(error); finish(); }
    }
    if (local) return fallback();
    try {
      worker ??= new Worker(url);
      worker.onerror = e => { e.preventDefault(); fallback(); };
      worker.onmessageerror = fallback;
      worker.onmessage = ({data}) => data.failed ? fallback() : finish(data);
      if (!ids.has(heights)) ids.set(heights,++serial);
      const id = [ids.get(heights),coords.z,coords.y].join('/');
      worker.postMessage({id,heights,coords,kind,engine:deviceSpeed.contours()});
    } catch { fallback(); }
  }
  const pixels = (heights,{x,y,z},kind,signal) => new Promise((resolve,reject)=>{
    queue.push({heights,coords:{x,y,z},kind,signal,resolve,reject});
    pump();
  });
  pixels.url = url;
  pixels.active = () => !!worker;
  return pixels;
})();
