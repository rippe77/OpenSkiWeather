'use strict';
// One running computation and at most one waiting frame per lane.
// Rapid scrubbing must never build up a long queue of obsolete hours.
const analysisQueue = (() => {
  const lanes = new Map();
  function start(lane, task) {
    lane.running = true;
    const finish = (result,error) => {
      if (lane.worker) lane.worker.onmessage = lane.worker.onerror = lane.worker.onmessageerror = null;
      lane.running = false;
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
      lane.worker ??= new Worker('analysis-worker.js?v=29');
      lane.worker.onmessage = e => finish(e.data);
      lane.worker.onerror = e => { e.preventDefault(); fallback(); };
      lane.worker.onmessageerror = fallback;
      const {kind,job} = task;
      lane.worker.postMessage({kind,job:kind==='shade' && lane.sent===job.dem ? {...job,dem:null} : job});
      if (kind==='shade') lane.sent = job.dem;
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
  return queue;
})();
