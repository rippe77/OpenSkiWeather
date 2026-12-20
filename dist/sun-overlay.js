'use strict';
// Terrarium heights stay local. Keep a small decoded tile pool for pans,
// and reuse a single projected height field across all timeline frames.
const sunOverlay = (() => {
  const range = 5000;
  let frame, pointMosaic, revision = 0;
  async function tile(x,y,z,pack,signal) {
    const n = 2 ** z;
    if (y<0 || y>=n) return;
    x = (x%n+n)%n;
    return (await terrainData.get({ x, y, z }, signal, pack)).heights;
  }
  function pointTile(latlng) {
    if (!offlineMode || offlinePack) return terrainData.point(latlng, offlinePack);
  }
  async function pointTerrain(ll,signal) {
    const point = pointTile(L.latLng(...ll));
    if (!point) return;
    const reading = point.sample() || point.sample(await point.load(signal));
    if (Number.isFinite(reading?.elevation)) return reading;
  }
  async function mosaic(bounds,ll,signal,forRoute=false) {
    const [w,n,e,s] = bounds, pack = offlinePack;
    const circumference = 40075016.69*Math.cos(ll[0]*Math.PI/180);
    const span = Math.max(e-w,s-n)*circumference;
    if (span>150000 || e<w || Math.abs(ll[0])>85.0511) throw Error('Zoom in for terrain sunlight.');
    // A selected route can afford finer sampling than a moving viewport.
    // Target four tiles across, including the horizon on both sides.
    const tileWidth = forRoute ? (span+2*range)/4 : Math.max(4300,span/4);
    const target=Math.floor(Math.log2(circumference/tileWidth));
    const z=pack ? Math.max(pack.area.z,Math.min(target,areaLevels.max(pack,'terrain'))) : Math.min(13,target);
    const units = 256*2**z, metres = circumference/units;
    const margin = Math.ceil(range/metres)+2;
    const [west,north,east,south] = pack?.area.bounds || [-Infinity,0,Infinity,1];
    const x0 = Math.floor(Math.max(west*units,w*units-margin)/256);
    const y0 = Math.floor(Math.max(north*units,n*units-margin)/256);
    const x1 = Math.ceil(Math.min(east*units,e*units+margin)/256);
    const y1 = Math.ceil(Math.min(south*units,s*units+margin)/256);
    const size = (x1-x0)*256, rows = (y1-y0)*256;
    if (size<=0 || rows<=0 || size*rows>64*65536) throw Error('Terrain outside the available area.');
    const heights = new Float32Array(size*rows).fill(NaN), todo = [];
    for (let y=y0; y<y1; y++) for (let x=x0; x<x1; x++) todo.push([x,y]);
    async function load() {
      while (todo.length) {
        signal.throwIfAborted();
        const [x,y] = todo.pop();
        const data = await tile(x,y,z,pack,signal).catch(()=>null);
        if (!data) continue;
        let offset = (y-y0)*256*size + (x-x0)*256;
        for (let j=0; j<256; j++,offset+=size) heights.set(data.subarray(j*256,(j+1)*256),offset);
      }
    }
    await Promise.all(Array.from({length:4},load));
    signal.throwIfAborted();
    if (!heights.some(Number.isFinite)) throw Error('Terrain unavailable. Try again later.');
    return {heights,size,rows,metres,range,units,left:x0*256,top:y0*256};
  }
  function pixel(dem,latlng) {
    const [u,v] = world(latlng);
    const x = u*dem.units-dem.left;
    return [x+dem.units*Math.round((dem.size/2-x)/dem.units),v*dem.units-dem.top];
  }
  async function day(ll,stamp,zone,h,signal) {
    const latlng = L.latLng(...ll), pos = world(latlng);
    const key=ll.join('/');
    const saved=pointMosaic?.key===key && pointMosaic.pack===offlinePack;
    const dem = saved ? pointMosaic.dem : await mosaic([...pos,...pos],ll,signal);
    signal.throwIfAborted();
    if (!saved && dem.heights.every(Number.isFinite)) pointMosaic={key,dem,pack:offlinePack};
    const [x,y] = pixel(dem,latlng);
    return analysisQueue('day',{dem,x,y,stamp,ll,zone,h});
  }
  const timeZone = () => point?.timezone || offlinePack?.row.timezone || 'UTC';
  function reading(latlng,stamp) {
    const dem = frame?.dem;
    if (!dem) return {};
    const [x,y] = pixel(dem,latlng).map(Math.floor);
    const elevation = mountainSun.height(dem,x,y);
    if (!Number.isFinite(elevation)) return {};
    const code = active.has('sunlight') ? mountainSun.light(dem,x,y,mountainSun.direction(stamp,frame.ll)) : null;
    const hours = active.has('exposure') ? mountainSun.exposureAt({
      dem,x,y,stamp,ll:frame.ll,zone:timeZone(),fullDay:fullExposureDay,
    }) : null;
    const terrain = terrainAt(dem.heights,x,y,dem.metres,dem.size,dem.rows);
    return {hours,label:['Shade','Sun','Night'][code],terrain:Number.isFinite(terrain.angle) ? terrain : null};
  }
  function clear() {
    if ((!active.has('sunlight') && !active.has('exposure')) || pastMap) analysisQueue.releaseShade();
    if (!frame) return;
    revision++;
    frame.controller.abort();
    frame = null;
    $('sunCanvas').hidden = true;
    $('exposureCanvas').hidden = true;
    sunNote = '';
    activity();
    map.attributionControl?.removeAttribution(demCredit);
  }
  function paint(canvas,{rgba,cols,rows,painted}) {
    canvas.width = cols;
    canvas.height = rows;
    canvas.getContext('2d').putImageData(new ImageData(rgba,cols,rows),0,0);
    canvas.hidden = !painted;
  }
  async function draw(bounds,stamp,view,cols,rows) {
    const canvas = $('sunCanvas'), daily = $('exposureCanvas');
    const shade = active.has('sunlight'), showExposure = active.has('exposure');
    if (!shade) canvas.hidden = true;
    if (!showExposure) daily.hidden = true;
    canvas.style.opacity = opacity.sunlight;
    daily.style.opacity = opacity.exposure;
    const exposure = showExposure ? {cols,rows,zone:timeZone(),fullDay:fullExposureDay,
      stops:defs.exposure[3],palette:palettes.exposure} : null;
    if (!view) {
      const size = map.getSize(), step = Math.max(3,Math.max(size.x,size.y)/520);
      cols = Math.ceil(size.x/step)+1;
      rows = Math.ceil(size.y/step)+1;
      if (exposure) {
        const spacing = Math.max(5,Math.max(size.x,size.y)/200);
        exposure.cols = Math.ceil(size.x/spacing)+1;
        exposure.rows = Math.ceil(size.y/spacing)+1;
      }
    }
    const key = [bounds,cols,rows].join('/');
    if (!frame || frame.key!==key || frame.pack!==offlinePack) {
      clear();
      const controller = new AbortController();
      const ll = coords((bounds[0]+bounds[2])/2,(bounds[1]+bounds[3])/2);
      frame = {key,controller,ll,pack:offlinePack,promise:mosaic(bounds,ll,controller.signal)};
      map.attributionControl?.addAttribution(demCredit);
      sunNote = 'Loading terrain…';
    }
    const engines = deviceSpeed.engines();
    const selection = [stamp,shade,exposure?.zone,exposure?.fullDay,engines].join('/');
    if (frame.selection===selection && frame.view===view) return;
    Object.assign(frame,{selection,view});
    const id = ++revision;
    try {
      const dem = await frame.promise;
      if (id!==revision) return;
      frame.dem = dem;
      if (showExposure && daily.hidden) {
        sunNote = 'Calculating sun exposure…';
        activity();
      }
      const result = await analysisQueue('shade',{dem,stamp,ll:frame.ll,bounds,cols,rows,positions:view?.positions,shade,exposure,engines});
      if (id!==revision || !result) return;
      if (shade) paint(canvas,result);
      if (showExposure) paint(daily,result.exposure);
      const gaps = result.gaps || result.exposure?.gaps;
      sunNote = [result.night && 'Night',gaps && 'Terrain gaps · No estimate in missing areas'].filter(Boolean).join(' · ');
      activity();
      renderInspection();
    } catch (error) {
      if (id!==revision) return;
      canvas.hidden = true;
      daily.hidden = true;
      sunNote = error.message || 'Terrain unavailable.';
      activity();
    }
  }
  return {draw,clear,pointTile,pointTerrain,day,reading,mosaic,pixel};
})();
