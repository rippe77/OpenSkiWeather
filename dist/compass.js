'use strict';
// Bearings are clockwise from north. Leaflet still lays tiles out north-up.
// Rotate only the map pane, keeping its controls and the UI in screen space.
const mapCompass = (() => {
  const rad=Math.PI/180, button=$('north');
  let flat=0, pane, rotating=false, lastAngle;
  const wrap=value=>((value%360+540)%360)-180;
  const bearing=()=>glReady ? gl.getBearing() : relief ? relief.bearing : flat;
  function refresh() {
    const angle=bearing(), rounded=(Math.round(angle)%360+360)%360;
    gpsTracker.draw();
    if (angle===lastAngle) return;
    lastAngle=angle;
    $('needle').style.transform='rotate('+(-angle)+'deg)';
    button.title='North up · '+rounded+'° · Drag to rotate';
    button.setAttribute('aria-label','Reset north up, bearing '+rounded+' degrees. Use left and right arrows to rotate.');
  }
  function turn(p,angle) {
    const c=Math.cos(angle), s=Math.sin(angle);
    return L.point(c*p.x-s*p.y,s*p.x+c*p.y);
  }
  function centred(p,angle) {
    const mid=map.getSize().divideBy(2);
    return turn(L.point(p).subtract(mid),angle).add(mid);
  }
  function envelope(bounds) {
    if (!flat) return bounds;
    const c=Math.abs(Math.cos(flat*rad)), s=Math.abs(Math.sin(flat*rad));
    const {x,y}=bounds.getSize(), mid=bounds.getCenter();
    const half=L.point(c*x+s*y,c*y+s*x).divideBy(2);
    return L.bounds(mid.subtract(half),mid.add(half));
  }
  // Adapt just this Leaflet 1.9 map. The larger tile envelope is independent
  // of the screen size used by picking, weather and all overlay canvases.
  function leaflet() {
    const content=map.getPane('mapPane');
    pane=L.DomUtil.create('div','bearing-pane');
    content.before(pane);
    pane.append(content);
    const input=map.containerPointToLayerPoint, output=map.layerPointToContainerPoint;
    map.containerPointToLayerPoint=p=>input.call(map,flat ? centred(p,flat*rad) : p);
    map.layerPointToContainerPoint=p=>{
      const q=output.call(map,p);
      return flat ? centred(q,-flat*rad) : q;
    };
    const bounds=map.getPixelBounds;
    map.getPixelBounds=(...args)=>envelope(bounds.apply(map,args));
    // Coverage rectangles use Leaflet's canvas renderer. Its default
    // bounds assume that just the top-left corner and size define a view.
    const updateBounds=L.Renderer.prototype._update;
    L.Renderer.prototype._update=function() {
      updateBounds.call(this);
      if (this._map!==map || !flat) return;
      const view=map.getPixelBounds(), origin=map.getPixelOrigin();
      const pad=view.getSize().multiplyBy(this.options.padding);
      this._bounds=L.bounds(view.min.subtract(origin).subtract(pad).floor(),
        view.max.subtract(origin).add(pad).ceil());
    };
    const add=map.addLayer, adapted=new WeakSet();
    map.addLayer=layer=>{
      if (layer instanceof L.GridLayer && !adapted.has(layer)) {
        adapted.add(layer);
        const tiled=layer._getTiledPixelBounds, valid=layer._isValidTile;
        let view;
        layer._getTiledPixelBounds=center=>{
          view=tiled.call(layer,center);
          return envelope(view);
        };
        // Test the other two separating axes as well. This avoids
        // downloading whole triangular corners outside a tilted viewport.
        layer._isValidTile=tile=>{
          if (!valid.call(layer,tile)) return false;
          if (!flat || !view) return true;
          const side=layer.getTileSize(), size=view.getSize();
          const delta=tile.add([.5,.5]).scaleBy(side).subtract(view.getCenter());
          const p=turn(delta,-flat*rad), c=Math.abs(Math.cos(flat*rad)), s=Math.abs(Math.sin(flat*rad));
          return 2*Math.abs(p.x)<size.x+side.x*c+side.y*s+2 &&
            2*Math.abs(p.y)<size.y+side.x*s+side.y*c+2;
        };
      }
      return add.call(map,layer);
    };
    // Fit GPX and route bounds inside the usable screen after accounting
    // for the angle and for the space occupied by asymmetric side panels.
    const fit=map.fitBounds;
    map.fitBounds=(area,options={})=>{
      if (!flat || relief) return fit.call(map,area,options);
      const bounds=L.latLngBounds(area);
      const tl=L.point(options.paddingTopLeft || [0,0]), br=L.point(options.paddingBottomRight || [0,0]);
      const space=map.getSize().subtract(tl).subtract(br);
      const rectangle=L.bounds(map.project(bounds.getNorthWest(),0),map.project(bounds.getSouthEast(),0));
      const size=envelope(rectangle).getSize();
      const scale=Math.min(space.x/size.x,space.y/size.y);
      const zoom=Math.max(map.getMinZoom(),Math.min(map.getMaxZoom(),options.maxZoom??Infinity,Math.floor(Math.log2(scale))));
      const offset=turn(br.subtract(tl),flat*rad).divideBy(2**(zoom+1));
      return map.setView(map.unproject(rectangle.getCenter().add(offset),0),zoom,options);
    };
    // Undo screen rotation before Leaflet applies drag limits, wrapping and
    // inertia. Its default parent scale includes our rotated bounding box.
    const drag=map.dragging._draggable, update=drag._updatePosition;
    drag._updatePosition=function() {
      if (flat) {
        const e=this._lastEvent.touches?.[0] || this._lastEvent;
        const delta=L.point(e.clientX,e.clientY).subtract(this._startPoint);
        this._newPos=this._startPos.add(turn(delta,flat*rad));
      }
      update.call(this);
    };
    // Saved areas limit motion in geographic axes, even when the map
    // is upside down. Leaflet computed its drag limits in screen axes.
    map.on('dragstart',()=>{
      const limit=map.options.maxBounds;
      if (!flat || !limit || !map.dragging._viscosity) return;
      const view=map.getPixelBounds(), area=L.latLngBounds(limit);
      map.dragging._offsetLimit=L.bounds(
        view.min.subtract(map.project(area.getNorthWest())),
        view.max.subtract(map.project(area.getSouthEast())));
    });
    // Leaflet computes a pinch displacement in layer coordinates but receives
    // screen points. Rotate the midpoint and preserve the finger separation.
    const mouse=map.mouseEventToContainerPoint;
    map.mouseEventToContainerPoint=e=>{
      const point=mouse.call(map,e);
      return flat && map.touchZoom?._zooming && e.identifier!=null ? centred(point,flat*rad) : point;
    };
    let twist;
    const el=$('map');
    const angle=t=>Math.atan2(t[1].clientY-t[0].clientY,t[1].clientX-t[0].clientX)/rad;
    el.addEventListener('touchstart',e=>{
      twist=e.touches.length===2 && $('areaEditor').hidden ? {start:angle(e.touches),base:flat} : null;
    },{passive:true,capture:true});
    el.addEventListener('touchmove',e=>{
      if (!twist || e.touches.length!==2) return;
      const delta=wrap(angle(e.touches)-twist.start);
      if (!rotating && Math.abs(delta)<6) return;
      set(twist.base-delta,true);
    },{passive:true,capture:true});
    const end=()=>{
      if (twist && rotating) finish();
      twist=null;
    };
    el.addEventListener('touchend',end);
    el.addEventListener('touchcancel',end);
    dragControl(el,2);
  }
  function apply(value) {
    flat=wrap(value);
    pane.style.transform=flat ? 'rotate('+(-flat)+'deg)' : '';
    pane.style.setProperty('--bearing',flat+'deg');
    refresh();
  }
  function finish() {
    if (!rotating) return;
    rotating=false;
    map.fire('moveend');
  }
  function set(value,preview=false) {
    if (!Number.isFinite(value) || !$('areaEditor').hidden) return;
    if (glReady) gl.setBearing(value);
    else if (relief) {
      relief.bearing=wrap(value);
      relief.queue();
    } else {
      if (!rotating && flat===wrap(value)) return;
      if (!rotating) {
        rotating=true;
        map.fire('movestart');
      }
      apply(value);
      if (!preview) finish();
      return;
    }
    refresh();
  }
  function dragControl(el,mouseButton) {
    let drag;
    el.addEventListener('pointerdown',e=>{
      if (e.button!==mouseButton || !e.isPrimary || !$('areaEditor').hidden) return;
      drag={x:e.clientX,base:bearing(),id:e.pointerId};
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove',e=>{
      if (drag?.id!==e.pointerId) return;
      const dx=e.clientX-drag.x;
      if (!drag.moved && Math.abs(dx)<4) return;
      drag.moved=true;
      set(drag.base+dx*.75,true);
    });
    const release=e=>{
      if (drag?.id!==e.pointerId) return;
      const reset=el===button && !drag.moved && e.type==='pointerup';
      drag=null;
      finish();
      if (reset) set(0);
    };
    el.addEventListener('pointerup',release);
    el.addEventListener('lostpointercapture',release);
    if (el!==button) el.addEventListener('contextmenu',e=>e.preventDefault());
  }
  function setup() {
    leaflet();
    dragControl(button,0);
    button.onclick=e=>{if (!e.detail) set(0);};
    button.onkeydown=e=>{
      if (e.key!=='ArrowLeft' && e.key!=='ArrowRight') return;
      e.preventDefault();
      set(bearing()+(e.key==='ArrowRight' ? 15 : -15));
    };
    const angle=Number(mapLink.initial?.params.get('rot'));
    apply(Number.isFinite(angle) && Math.abs(angle)<=360 ? angle : 0);
  }
  // Use the same camera samples as 3D, without a perspective transform.
  function mesh(cols,rows) {
    const {x:w,y:h}=map.getSize(), units=256*2**map.getZoom();
    const mid=map.getPixelBounds().getCenter(), cb=Math.cos(flat*rad), sb=Math.sin(flat*rad);
    const positions=new Array(cols*rows);
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const x=w*(i/(cols-1)-.5), y=h*(j/(rows-1)-.5);
      positions[j*cols+i]=[(mid.x+cb*x-sb*y)/units,(mid.y+sb*x+cb*y)/units];
    }
    return {cols,rows,positions,cb,sb,ct:1};
  }
  return {setup,set,apply,bearing,refresh,mesh,get flat(){return flat;}};
})();
