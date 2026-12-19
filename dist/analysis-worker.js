'use strict';
importScripts('vendor/delaunator.min.js', 'model-runs.js?v=34', 'weather-cache.js?v=50', 'weather.js?v=50',
  'models.js?v=23', 'grid-detail.js?v=50', 'analysis-core.js?v=55', 'mountain-sun.js?v=30');
let lastTerrain, lastView;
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
    if (kind==='field') {
      if (job.view===true) job.view=lastView;
      else lastView=job.view;
    }
    const start=performance.now();
    const result=kind==='shade' ? await sunEngines.render(job) : analyseMountain(kind,job);
    result.compute=performance.now()-start;
    const buffers=[result.rgba, result.flow, result.exposure?.rgba].filter(Boolean).map(array=>array.buffer);
    self.postMessage(result,buffers);
  } catch {
    // Surface asynchronous errors to the queue so it can replay locally.
    self.postMessage({analysisFailed:true});
  }
};
