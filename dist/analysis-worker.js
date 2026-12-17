'use strict';
importScripts('vendor/delaunator.min.js', 'weather-cache.js?v=23', 'weather.js?v=29',
  'models.js?v=23', 'grid-detail.js?v=27', 'analysis-core.js?v=27', 'mountain-sun.js?v=29');
let lastTerrain;
self.onmessage = ({data:{kind,job}}) => {
  if (kind==='shade') {
    if (job.dem) lastTerrain = job.dem;
    else job.dem = lastTerrain;
  }
  const result = analyseMountain(kind,job);
  const buffers = [result.rgba, result.flow, result.exposure?.rgba].filter(Boolean).map(array => array.buffer);
  self.postMessage(result,buffers);
};
