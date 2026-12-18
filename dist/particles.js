'use strict';
// Same trails on a transferred canvas or in the local fallback. Hold one
// ring per particle and sample the interleaved field without making views.
function particleRenderer(canvas, report) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Canvas unavailable');
  let field, tracks = [], last = 0, raf, frames = [], cpu = 0, fraction = 1;
  function reset(p) {
    p.x = Math.random()*field.w;
    p.y = Math.random()*field.h;
    p.age = Math.random();
    p.max = 1.9+Math.random()*2;
    p.phase = Math.random()*6.28;
    p.head = p.length = 0;
    return p;
  }
  function sample(p) {
    const {w,h,cols,rows,flow,stride} = field;
    if (p.x<0 || p.y<0 || p.x>=w || p.y>=h) return -1;
    const i = (Math.floor(p.y/h*(rows-1))*cols+Math.floor(p.x/w*(cols-1)))*stride;
    return Number.isFinite(flow[i]) ? i : -1;
  }
  function advance(dt) {
    const {flow} = field;
    for (const p of tracks) {
      const i = sample(p);
      if (i<0 || p.age>p.max) { reset(p); continue; }
      p.trail[2*p.head]=p.x;
      p.trail[2*p.head+1]=p.y;
      p.head = (p.head+1)%10;
      p.length = Math.min(10,p.length+1);
      p.age += dt;
      if (p.wind) {
        p.x += flow[i]*dt*4.8;
        p.y += flow[i+1]*dt*4.8;
      } else {
        p.x += (flow[i]*2+Math.sin(p.phase+p.age)*3)*dt;
        p.y += (flow[i+2]>0.01 ? 15 : 70)*dt;
      }
    }
  }
  function resize() {
    const {count,modes} = field;
    const target = Math.ceil(count*fraction);
    if (tracks.length>target) tracks.length=target;
    while (tracks.length<target) {
      const id = modes[tracks.length%modes.length];
      tracks.push(reset({id,wind:id==='wind'||id==='gust',trail:new Float32Array(20)}));
    }
  }
  function paint(stamp,still=false) {
    if (field.animate) raf = requestAnimationFrame(paint);
    const delta = stamp-last;
    if (!still && delta<field.minInterval) return;
    const start = performance.now();
    if (!still) advance(Math.min(0.06,delta/1000));
    last = stamp;
    const {mono,flow,w,h,style} = field;
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle = mono ? '#314653' : '#effbfd';
    ctx.lineWidth = 1.45;
    ctx.lineCap = 'round';
    for (const p of tracks) {
      const i = sample(p), mode = style[p.id];
      if (i<0 || !p.length || !Number.isFinite(flow[i+mode.column])) continue;
      ctx.globalAlpha = Math.min(0.93,0.31+p.age*0.28)*mode.alpha;
      if (!p.wind) {
        const v = flow[i+(p.id==='snow' ? 2 : 3)];
        if (v<0.025 || p.phase/6.28>Math.min(1,Math.sqrt(v))) continue;
        if (flow[i+2]>0.01) {
          ctx.beginPath();
          ctx.arc(p.x,p.y,1.55,0,Math.PI*2);
          ctx.fill();
          continue;
        }
        ctx.strokeStyle = mono ? '#234965' : '#b8e4ff';
      } else {
        if (flow[i]**2+flow[i+1]**2<0.0225) continue;
        ctx.strokeStyle = mono ? '#24353e' : '#e7ffef';
      }
      ctx.beginPath();
      const n = p.id==='precip' ? Math.min(3,p.length) : p.length;
      for (let j=n; j>0; j--) {
        const k = 2*((10+p.head-j)%10);
        ctx.lineTo(p.trail[k],p.trail[k+1]);
      }
      ctx.lineTo(p.x,p.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (still || delta>250) return;
    frames.push(delta);
    cpu += performance.now()-start;
    if (frames.length<24) return;
    const mean = cpu/frames.length;
    report({frames,ms:mean,count:tracks.length});
    frames = [];
    cpu = 0;
    // Leave room for compositing and interaction. Recover quality slowly.
    if (mean>12) fraction = Math.max(0.45,fraction-0.12);
    else if (mean<7) fraction = Math.min(1,fraction+0.04);
    resize();
  }
  return next => {
    cancelAnimationFrame(raf);
    if (!next) {
      ctx.clearRect(0,0,canvas.width,canvas.height);
      field = null;
      tracks = [];
      frames = [];
      cpu = 0;
      return;
    }
    const {w,h,dpr} = next;
    if (canvas.width!==Math.floor(w*dpr)) canvas.width=Math.floor(w*dpr);
    if (canvas.height!==Math.floor(h*dpr)) canvas.height=Math.floor(h*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const restart = field?.key!==next.key;
    field = next;
    if (restart) {
      tracks = [];
      fraction = 1;
      resize();
      for (let i=0; i<9; i++) advance(0.045);
    }
    paint(performance.now(),true);
  };
}

if (typeof document==='undefined' && typeof self!=='undefined') {
  let render;
  self.onmessage = ({data:{canvas,field}}) => {
    if (canvas) render = particleRenderer(canvas,stats=>self.postMessage({stats}));
    render(field);
    self.postMessage({ready:true});
  };
}
