'use strict';
// A single OpenMapTiles vector tile can supply many display tiles, including
// both colour schemes. Keep geometry in its native coordinate space.
const osmStyle = (() => {
  const size=4096;
  function parse(bytes) {
    const layers=osmVector.layers(bytes), paths=new Map(), names=[];
    let vertices=0;
    for (const id of ['landcover','water','waterway','building','boundary','transportation','place','mountain_peak']) {
      const layer=layers[id];
      if (!layer) continue;
      if (layer.length>50000 || !(layer.extent>0)) throw Error('Invalid map layer');
      const scale=size/layer.extent;
      for (let i=0;i<layer.length;i++) {
        const feature=layer.feature(i), p=feature.properties, kind=p.class;
        if (feature.type===1 && (id==='place' || id==='mountain_peak')) {
          const peak=id==='mountain_peak';
          if (peak && kind!=='peak') continue;
          const name=p.name || p['name:en'];
          if (typeof name!=='string' || !name.trim()) continue;
          const point=feature.loadGeometry()[0]?.[0];
          if (!point) continue;
          const x=point.x*scale,y=point.y*scale;
          if (x<0 || y<0 || x>=size || y>=size) continue;
          const height=peak && Number.isFinite(p.ele) && p.ele>0 && p.ele<9000 ? ' '+Math.round(p.ele)+' m':'';
          const major=['city','town','country','state','continent'].includes(kind);
          names.push({x,y,peak,major,rank:(major?0:peak?30:60)+(Number(p.rank)||0),
            text:(peak?'△ ':'')+name.trim().slice(0,55)+height});
          continue;
        }
        let group;
        if (feature.type===3) {
          if (id==='landcover' && ['ice','wood','grass','sand'].includes(kind)) group=kind;
          if (id==='water' || id==='building') group=id;
        } else if (feature.type===2) {
          if (id==='boundary' && Number(p.admin_level)<=4) group=id;
          if (id==='waterway') group=id;
          if (id==='transportation') {
            if (['path','track'].includes(kind)) group='path';
            else if (['rail','transit'].includes(kind)) group='rail';
            else if (['motorway','trunk','primary','secondary'].includes(kind)) group='major';
            else if (['minor','tertiary','service','residential','unclassified'].includes(kind)) group='road';
          }
        }
        if (!group) continue;
        if (!paths.has(group)) paths.set(group,new Path2D());
        const path=paths.get(group);
        for (const line of feature.loadGeometry()) {
          if (line.length<2) continue;
          vertices+=line.length;
          if (vertices>500000) throw Error('Map tile too complex');
          path.moveTo(line[0].x*scale,line[0].y*scale);
          for (let j=1;j<line.length;j++) path.lineTo(line[j].x*scale,line[j].y*scale);
          if (feature.type===3) path.closePath();
        }
      }
    }
    names.sort((a,b)=>a.rank-b.rank);
    return {paths,names,weight:vertices*24+names.length*200+1024};
  }
  function draw(ctx,data,{x,y,z},level,mono) {
    const factor=2**(z-level), side=256*factor, scale=side/size;
    const left=(x%factor)*256, top=(y%factor)*256;
    const {paths,names}=data;
    const tint=(color,gray)=>mono?gray:color;
    function fill(key,color,gray) {
      if (!paths.has(key)) return;
      ctx.fillStyle=tint(color,gray);
      ctx.fill(paths.get(key),'evenodd');
    }
    function line(key,width,color,gray,dash=[]) {
      if (!paths.has(key)) return;
      ctx.strokeStyle=tint(color,gray);
      ctx.lineWidth=width/scale;
      ctx.setLineDash(dash.map(d=>d/scale));
      ctx.stroke(paths.get(key));
    }
    ctx.save();
    ctx.translate(-left,-top);
    ctx.scale(scale,scale);
    ctx.lineJoin=ctx.lineCap='round';
    fill('grass','#bbd99f55','#eeeeee33');
    fill('wood','#50956177','#61616147');
    fill('ice','#f3fcff99','#ffffff88');
    fill('sand','#f8e6ab9c','#efefef77');
    fill('water','#85c6e4','#a2a2a2');
    line('waterway',1.45,'#4298c0','#737373');
    line('boundary',1.2,'#66486a','#555555',[6,3,1,3]);
    if (z>=14) fill('building','#957c6ab0','#72727299');
    if (z>=11) line('path',1.25,'#8a4622','#494949',[3,3]);
    line('rail',1.1,'#595154','#575757',[6,3]);
    const width=z<9?1.6:z<14?2.8:4;
    line('road',width,'#9b9283','#888888');
    line('major',width+1.5,'#8c6842','#585858');
    line('road',width-.95,'#fffdf5','#fafafa');
    line('major',width+.1,'#ffda88','#ffffff');
    ctx.restore();

    // Resolve collisions over the whole source tile. A name crossing the
    // boundary between two canvas tiles must be accepted by both halves.
    ctx.save();
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.lineJoin='round';
    ctx.lineWidth=3.3;
    ctx.strokeStyle='rgba(255,255,255,.92)';
    ctx.fillStyle=tint('#192e29','#232323');
    const used=new Set();
    for (const name of names) {
      if (name.peak && z<10) continue;
      const font=name.major ? 14 : name.peak ? 11 : 12;
      const w=Math.min(158,name.text.length*font*.61+8);
      const u=Math.max(w/2,Math.min(side-w/2,name.x*scale)),v=Math.max(9,Math.min(side-9,name.y*scale));
      const a=Math.floor((u-w/2)/16), b=Math.floor((u+w/2)/16), row=Math.floor(v/18);
      let skip=false;
      for (let k=a;k<=b;k++) if (used.has(row*65536+k)) {skip=true;break;}
      if (skip) continue;
      for (let k=a;k<=b;k++) used.add(row*65536+k);
      if (u+w/2+3<left || u-w/2-3>left+256 || v+12<top || v-12>top+256) continue;
      ctx.font=(name.major?'700 ':'600 ')+font+'px system-ui, sans-serif';
      ctx.strokeText(name.text,u-left,v-top,w);
      ctx.fillText(name.text,u-left,v-top,w);
    }
    ctx.restore();
  }
  return {parse,draw};
})();
