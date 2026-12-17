'use strict';
importScripts('vendor/delaunator.min.js', 'model-runs.js?v=34', 'weather-cache.js?v=34', 'weather.js?v=34',
  'models.js?v=23', 'grid-detail.js?v=34', 'analysis-core.js?v=27', 'mountain-sun.js?v=30');
let lastTerrain;
self.onmessage = async ({data:{kind,job}}) => {
  try {
    if (kind==='shade' || kind==='benchmark') {
      if (typeof sunEngines==='undefined') importScripts('sun-gpu.js?v=30','sun-engines.js?v=30');
      if (kind==='benchmark') {
        const results=await sunEngines.benchmark(progress=>self.postMessage({progress}));
        self.postMessage({results});
        return;
      }
    }
    if (kind==='shade' || kind==='day') {
      if (job.dem) lastTerrain=job.dem;
      else job.dem=lastTerrain;
    }
    const result=kind==='shade' ? await sunEngines.render(job) : analyseMountain(kind,job);
    const buffers=[result.rgba, result.flow, result.exposure?.rgba].filter(Boolean).map(array=>array.buffer);
    self.postMessage(result,buffers);
  } catch {
    // Surface asynchronous errors to the queue so it can replay locally.
    self.postMessage({analysisFailed:true});
  }
};
