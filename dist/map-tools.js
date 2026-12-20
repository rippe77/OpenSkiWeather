'use strict';
// Horizontal distances use the same spherical earth as Leaflet. The scale
// samples the screen at the centre, where a pitched view is least distorted.
const mapTools = (() => {
  let vertices = null;
  const measuring = () => vertices !== null;
  const distance = (m) => m < 1000 ? Math.round(m) + ' m' : +(m / 1000).toFixed(2) + ' km';
  function scale(maxMetres) {
    const unit = 10 ** Math.floor(Math.log10(maxMetres));
    return [5, 2, 1].find(n => n * unit <= maxMetres) * unit;
  }
  function draw() {
    mapCompass.refresh();
    outdoorMap.refresh();
    gpxRoutes.draw();
    routeProfile.draw();
    const bar = $('mapScale'), r = $('map').getBoundingClientRect();
    const at = dx => pointerLocation({clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2});
    const span = r.width < 400 ? 78 : 96;
    const a = at(-span / 2), b = at(span / 2);
    const metres = a && b && a.distanceTo(b);
    bar.hidden = !(metres > 0);
    if (!bar.hidden) {
      const length = scale(metres);
      bar.textContent = distance(length);
      bar.style.width = span * length / metres + 'px';
    }
    const svg = $('measurePath');
    svg.replaceChildren();
    if (!measuring()) return;
    const element = (name, attrs) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.append(el);
    };
    let lng = (glReady ? gl : map).getCenter().lng;
    const points = vertices.map(ll => {
      lng = ll.lng + Math.round((lng - ll.lng) / 360) * 360;
      const p = screenPoint(L.latLng(ll.lat, lng));
      return relief && p.x === -1 && p.y === -1 ? null : p;
    });
    for (let i = 1; i < points.length; i++) {
      const p = points[i-1], q = points[i];
      if (p && q) element('line', {x1:p.x, y1:p.y, x2:q.x, y2:q.y});
    }
    for (const p of points) if (p) element('circle', {cx:p.x, cy:p.y, r:5});
  }
  function moving() {
    outdoorMap.moving();
    $('gpxCanvas').hidden = true;
    routeProfile.moving();
    $('measurePath').replaceChildren();
    $('mapScale').hidden = true;
  }
  function status(text) {
    $('toolBar').hidden = false;
    $('toolStatus').textContent = text;
  }
  function close() {
    if (measuring()) {
      map.doubleClickZoom.enable();
      gl?.doubleClickZoom.enable();
    }
    vertices = null;
    $('toolBar').hidden = $('undoMeasure').hidden = true;
    $('measure').setAttribute('aria-pressed', 'false');
    $('measurePath').replaceChildren();
  }
  function update() {
    const count = vertices.length;
    $('undoMeasure').hidden = !count;
    const total = vertices.reduce((sum, p, i) => sum + (i ? p.distanceTo(vertices[i-1]) : 0), 0);
    status(count < 2 ? (count ? 'Tap the next point' : 'Tap the map to start') :
      distance(total) + ' · ' + count + ' points');
    draw();
  }
  function add(ll) {
    vertices.push(ll.wrap());
    update();
  }
  function begin() {
    gpsTracker.release();
    routeProfile.close();
    close();
    closeInspection();
    if (smallScreen.matches) {
      setPane('point', false);
      setPane('layers', false);
    }
  }
  function foldTimeline(compact=true) {
    $('atlas').classList.toggle('compact-time', compact);
    for (const button of document.querySelectorAll('.fold-time')) {
      button.setAttribute('aria-expanded', String(!compact));
      button.title = (compact ? 'Expand' : 'Minimize') + ' timeline';
      button.setAttribute('aria-label', button.title);
    }
  }
  function setup() {
    routeProfile.setup();
    gpxRoutes.setup();
    mapCompass.setup();
    gpsTracker.setup();
    const more=$('moreTools');
    const toggle=open=>more.setAttribute('aria-expanded',String(open));
    more.onclick=()=>toggle(more.getAttribute('aria-expanded')!=='true');
    const dismiss=e=>{
      if (more.getAttribute('aria-expanded')==='true' && !more.contains(e.target) && !$('mapExtras').contains(e.target)) toggle(false);
    };
    document.addEventListener('pointerdown',dismiss,true);
    document.addEventListener('focusin',dismiss);
    smallScreen.addEventListener('change',()=>toggle(false));
    $('mapExtras').addEventListener('click',e=>{
      if (e.target.closest('#measure,#shareMap,#center')) toggle(false);
    });
    document.addEventListener('keydown',e=>{
      if (e.key==='Escape' && more.getAttribute('aria-expanded')==='true') {
        e.stopImmediatePropagation();
        toggle(false);
        more.focus();
      }
    },true);
    $('measure').onclick = () => {
      if (measuring()) return close();
      begin();
      vertices = [];
      map.doubleClickZoom.disable();
      gl?.doubleClickZoom.disable();
      $('measure').setAttribute('aria-pressed', 'true');
      update();
    };
    $('undoMeasure').onclick = () => { vertices.pop(); update(); };
    $('endTool').onclick = close;
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !$('toolBar').hidden && !document.querySelector('dialog[open]') && $('apiPanel').hidden) {
        e.stopPropagation();
        close();
      }
    }, true);
    let compact = true;
    try { compact = localStorage.getItem('luode-compact-time') !== 'false'; } catch {}
    foldTimeline(compact);
    for (const button of document.querySelectorAll('.fold-time')) button.onclick = () => {
      const folded = !$('atlas').classList.contains('compact-time');
      if (!folded) scenes.fold();
      foldTimeline(folded);
      try { localStorage.setItem('luode-compact-time', String(folded)); } catch {}
    };
    // Let long layer names wrap without pushing the legend into the open picker.
    const resize = new ResizeObserver(entries => {
      for (const {target} of entries) {
        if (target.id==='sceneBody' || target.classList.contains('jma-clock')) {
          const property=target.id==='sceneBody' ? '--scene-height' : '--live-height';
          $('atlas').style.setProperty(property, target.offsetHeight + 'px');
          continue;
        }
        const key = target.id === 'smallLegend';
        if (key || !target.hidden)
          $('atlas').style.setProperty(key ? '--legend-height' : '--clock-height', target.offsetHeight + 'px');
      }
    });
    resize.observe($('smallLegend'));
    resize.observe($('sceneBody'));
    resize.observe(document.querySelector('.jma-clock'));
    for (const clock of document.querySelectorAll('.timeline')) resize.observe(clock);
    draw();
  }
  return { setup, close, foldTimeline, measuring, add, draw, moving, distance };
})();
