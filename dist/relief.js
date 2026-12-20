'use strict';
async function readReliefTile(address,key) {
  const tile=document.createElement('canvas');
  tile.width=tile.height=256;
  const ctx=tile.getContext('2d',{willReadFrequently:true});
  let detail;
  try {
    if (offlinePack) {
      if (key==='savedTopo' || key==='savedMono') {
        ctx.fillStyle='#e7e9dd';
        ctx.fillRect(0,0,256,256);
      }
      await areaMaps.overlay(ctx,address,key,offlinePack,false);
    } else detail=await photoTiles.tile(key,address,ctx);
  } catch { return null; }
  const data=ctx.getImageData(0,0,256,256).data;
  if (key==='mono') {
    for (let i=0;i<data.length;i+=4) {
      const gray=0.2126*data[i]+0.7152*data[i+1]+0.0722*data[i+2];
      data[i]=data[i+1]=data[i+2]=(gray*0.9+12.75)*0.94;
    }
  }
  return {data,stale:detail==='stale',temporary:!!detail};
}

// Software terrain renderer for browsers without WebGL2. A depth scan projects
// elevation samples towards the camera. Each visible pixel retains its source
// coordinate for picking and for the weather overlays.
class ReliefView {
  constructor() {
    this.bearing = -18;
    this.serial = 0;
    this.root = $('glmap');
    this.root.replaceChildren();
    const canvas = (this.canvas = document.createElement('canvas'));
    const dot = (this.dot = document.createElement('div'));
    dot.hidden = true;
    dot.className = 'pin gl-pin relief-marker';
    dot.append(document.createElement('span'));
    const credit = document.createElement('div');
    credit.className = 'relief-credit';
    this.credit = credit;
    this.root.append(canvas, dot, credit);
    this.root.classList.add('starting');
    this.root.hidden = false;
    this.bindGestures();
  }
  bindGestures() {
    const canvas = this.canvas,
      touches = new Map();
    let drag, spread, twist;
    const angle=()=>{
      const [a,b]=touches.values();
      return Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI;
    };
    const distance = () => {
      const [a, b] = [...touches.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    canvas.onpointerdown = (e) => {
      if (e.button !== 0 || !this.scene) return;
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 1) drag = { x: e.clientX, y: e.clientY };
      if (touches.size === 2) {
        spread = distance();
        twist={start:angle(),base:this.bearing};
        drag = null;
      }
    };
    canvas.onpointermove = (e) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size===2 && twist) {
        const delta=(angle()-twist.start+540)%360-180;
        if (twist.active || Math.abs(delta)>6) {
          twist.active=true;
          mapCompass.set(twist.base-delta);
        }
      }
      if (drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5) {
        canvas.style.transform = 'translate(' + (e.clientX - drag.x) + 'px,' + (e.clientY - drag.y) + 'px)';
        gpsTracker.release();
        if (!movingMap) startMove();
      }
    };
    canvas.onpointerup = (e) => {
      if (!touches.has(e.pointerId)) return;
      if (touches.size === 2 && spread) {
        const d = Math.round(Math.log2(distance() / spread));
        if (d && isFinite(d)) map.setZoom(map.getZoom() + d, { animate: false });
        spread = null;
      }
      touches.delete(e.pointerId);
      canvas.style.transform = '';
      if (!drag) {
        if (movingMap && !touches.size) this.schedule();
        return;
      }
      const dx = drag.x - e.clientX,
        dy = drag.y - e.clientY;
      drag = null;
      if (Math.hypot(dx, dy) <= 5) {
        const ll = this.location(e);
        if (ll) pinInspection(ll);
        if (movingMap) viewportChange();
        return;
      }
      const s = this.scene;
      if (!s) return;
      const v = dy / Math.max(0.4, s.ct),
        ratio = s.span / Math.max(canvas.clientWidth, canvas.clientHeight);
      const center = L.point(
        s.center.x + (dx * s.cb - v * s.sb) * ratio,
        s.center.y + (dx * s.sb + v * s.cb) * ratio,
      );
      map.setView(map.unproject(center, s.z), map.getZoom(), { animate: false });
    };
    canvas.onpointercancel = () => {
      drag = null;
      touches.clear();
      canvas.style.transform = '';
      if (movingMap) viewportChange();
    };
    canvas.onwheel = (e) => {
      e.preventDefault();
      if (this.wheel) return;
      map.setZoom(map.getZoom() - Math.sign(e.deltaY), { animate: false });
      this.wheel = setTimeout(() => {
        this.wheel = 0;
      }, 160);
    };
  }
  dispose() {
    this.serial++;
    clearTimeout(this.wheel);
    clearTimeout(this.refine);
    clearTimeout(this.debounce);
    cancelAnimationFrame(this.frame);
    this.root.replaceChildren();
    this.root.classList.remove('starting');
    this.scene = null;
  }
  // Respond immediately from existing elevation data, before requesting a new zoom.
  preview() {
    const s = this.scene;
    if (!s) return;
    const center = map.project(map.getCenter(), s.z);
    const cx = Math.floor(center.x) - s.left,
      cy = Math.floor(center.y) - s.top;
    const span = (light3D ? 440 : 640) / 2 ** (map.getZoom() - s.z);
    if (cx < 1 || cy < 1 || cx >= s.size - 1 || cy >= s.size - 1 || span > 1600 || span < 40) return;
    const ref = s.heights[cy * s.size + cx];
    if (!Number.isFinite(ref)) return;
    Object.assign(s, { center, cx, cy, ref, span });
    this.render(true);
  }
  schedule() {
    clearTimeout(this.debounce);
    clearTimeout(this.refine);
    cancelAnimationFrame(this.frame);
    this.serial++;
    this.adjusting = false;
    this.frame = requestAnimationFrame(() => this.preview());
    this.debounce = setTimeout(() => this.load(), 65);
  }
  async load() {
    const token = ++this.serial,
      key = displayedBase();
    const valid = () => token === this.serial && relief === this;
    const z = Math.min(offlinePack ? areaLevels.max(offlinePack) : Math.min(bases[key][1],terrainData.maxZoom), map.getZoom()),
      tiles = 2 ** z;
    const center = map.project(map.getCenter(), z);
    const span = (light3D ? 440 : 640) / 2 ** (map.getZoom() - z);
    const count = span >= 640 ? 6 : span >= 400 && light3D ? 5 : span >= 320 ? 4 : 3;
    const size = count * 256;
    const x0 = Math.round(center.x / 256 - count / 2),
      y0 = Math.round(center.y / 256 - count / 2);
    const left = x0 * 256,
      top = y0 * 256,
      cx = Math.floor(center.x) - left,
      cy = Math.floor(center.y) - top;
    const metres = (40075016.69 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (tiles * 256);
    const pass = sentinel.isScene(key) ? scenes.pass() : null;
    const kind = photoTiles.isOsm(key) ? reliefKind() : null;
    const old = this.scene;
    const reuse =
      old && old.z === z && old.left === left && old.top === top && old.size === size && old.key === key && old.pass === pass && old.kind === kind;
    const heights = reuse ? old.heights : new Float32Array(size * size).fill(NaN);
    const rgba = reuse ? old.rgba : new Uint8ClampedArray(size * size * 4);
    const ready = reuse ? old.ready : new Set();
    const scene = {
      heights,
      rgba,
      ready,
      stale:false,
      pass,
      kind,
      key,
      z,
      center,
      cx,
      cy,
      left,
      top,
      metres,
      size,
      span,
      units: tiles * 256,
    };
    const jobs = [];
    // The fallback already computes lighting from its elevation grid.
    const sources = key === 'relief' ? [true] : [true, false];
    const tx = cx >> 8,
      ty = cy >> 8;
    for (let y = 0; y < count; y++)
      for (let x = 0; x < count; x++) {
        const address = { x: (((x0 + x) % tiles) + tiles) % tiles, y: y0 + y, z };
        if (address.y < 0 || address.y >= tiles) continue;
        const distance = Math.hypot(x + 0.5 - cx / 256, y + 0.5 - cy / 256);
        const near = Math.max(Math.abs(x - tx), Math.abs(y - ty)) <= 1;
        for (const dem of sources) {
          const id = (dem ? 'h' : 'c') + x + '/' + y;
          if (ready.has(id)) continue;
          jobs.push({ url:address, dem, x, y, id, priority: (near ? 0 : 10) + distance + (dem ? 0 : 0.45), near });
        }
      }
    jobs.sort((a, b) => a.priority - b.priority);
    let remaining = jobs.filter((j) => j.near).length,
      missing = 0;
    let displayed = false,
      lastUpdate = 0;
    const present = (final) => {
      if (!valid()) return;
      const ref = heights[cy * size + cx];
      if (!Number.isFinite(ref)) return;
      scene.ref = ref;
      if (!displayed) this.credit.innerHTML = offlinePack ? areaMaps.credit(key) : key === 'relief' || photoTiles.isOsm(key) ? baseCredit(key) : baseCredit(key) + ' · ' + demCredit;
      this.scene = scene;
      this.render(!final);
      if (!displayed) {
        this.root.classList.remove('starting');
        $('map').style.visibility = 'hidden';
        if (map.hasLayer(base)) map.removeLayer(base);
        tileNote = scene.stale ? 'Cached map · refresh failed' : '';
        displayed = true;
        gpuNote = '';
        if (!final) {
          movingMap = false;
          imageryMap.viewport();
          clearTimeout(reloadTimer);
          reloadTimer = setTimeout(() => loadGrid(), 250);
        }
        activity();
      }
      lastUpdate = performance.now();
    };
    if (jobs.length) {
      gpuNote = 'Loading 3D terrain…';
      activity();
    }
    if (!remaining && jobs.length) present(false);
    const next = async () => {
      while (jobs.length && valid()) {
        const { url, dem, x, y, id, near } = jobs.shift();
        const source = dem
          ? offlinePack ? await areaMaps.height(url,offlinePack).catch(()=>null)
            : await terrainData.get(url).then(tile => tile.heights, () => null)
          : await readReliefTile(url,key);
        if (!valid()) return;
        const data = dem ? source : source?.data;
        if (!dem && source?.stale) {
          scene.stale=true;
          if (displayed) { tileNote='Cached map · refresh failed'; activity(); }
        }
        if (data) {
          const stride = dem ? 256 : 1024,
            dest = dem ? heights : rgba;
          for (let row = 0; row < 256; row++)
            dest.set(data.subarray(row * stride, (row + 1) * stride), ((y * 256 + row) * count + x) * stride);
          // A cached preview must be eligible for replacement on reconnect.
          if (dem || !source.temporary) ready.add(id);
        } else if (!offlinePack) missing++;
        if (near) remaining--;
        if (
          jobs.length &&
          ((!displayed && remaining <= 1) || (displayed && performance.now() - lastUpdate > 260))
        )
          present(false);
      }
    };
    await Promise.all(Array.from({ length: light3D ? 6 : 10 }, next));
    if (!valid()) return;
    const wasPresented = displayed;
    present(true);
    if (!displayed) {
      end3D();
      gpuNote = '3D elevation unavailable in this area';
      activity();
      setTimeout(() => {
        if (!glLoading && !relief) {
          gpuNote = '';
          activity();
        }
      }, 5000);
      return;
    }
    gpuNote = missing ? 'Some 3D tiles unavailable' : '';
    if (movingMap || !wasPresented) viewportChange();
    else {
      mapTools.draw();
      skiMap.refresh();
      drawField();
      renderInspection();
    }
  }
  queue() {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.refine);
    if (!this.scene) return;
    if (!this.adjusting) {
      this.adjusting = true;
      mapTools.moving();
      skiMap.moving();
      $('jmaCanvas').hidden = true;
      clearSurface();
      leaveHover();
      $('inspection').hidden = true;
    }
    this.frame = requestAnimationFrame(() => {
      if (!this.scene || relief !== this) return;
      this.render(true);
      this.refine = setTimeout(() => {
        this.adjusting = false;
        if (!this.scene || relief !== this || movingMap) return;
        this.render(false);
        mapTools.draw();
        skiMap.refresh();
        drawField();
        renderInspection();
      }, 140);
    });
  }
  render(preview = false) {
    const s = this.scene,
      { size, span, cx, cy, heights, rgba, ref, metres } = s;
    const w = map.getSize().x,
      h = map.getSize().y,
      max = Math.max(w, h);
    const res = light3D
        ? preview
          ? Math.min(0.5, 340 / max)
          : Math.min(1, 800 / max)
        : preview
          ? Math.min(0.75, 520 / max)
          : Math.min(1.25, 1152 / max),
      width = Math.round(w * res),
      height = Math.round(h * res);
    if (!w || !h) return;
    const ctx = this.canvas.getContext('2d', { alpha: false }),
      pitch = (+$('tilt').value * Math.PI) / 180;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const cb = Math.cos((this.bearing * Math.PI) / 180),
      sb = Math.sin((this.bearing * Math.PI) / 180);
    const ct = Math.cos(pitch),
      st = Math.sin(pitch),
      zoom = Math.max(width, height) / span;
    const fov = span * 1.52;
    const gain = 1.15 / metres;
    const picks = s.picks?.length === width * height ? s.picks : new Int32Array(width * height);
    s.weather = null; // Ground picks change even when the pixel dimensions stay fixed.
    picks.fill(-1);
    Object.assign(s, { cb, sb, ct, st, fov, gain, zoom, width, height, w, h, picks });
    const frame =
      s.frame?.width === width && s.frame?.height === height ? s.frame : ctx.createImageData(width, height);
    s.frame = frame;
    const out = frame.data,
      pixels = new Uint32Array(out.buffer);
    for (let y = 0; y < height; y++) {
      const t = Math.min(1, y / (height * 0.31));
      const r = 131 + 84 * t,
        g = 166 + 61 * t,
        b = 184 + 39 * t;
      pixels.fill(0xff000000 | (b << 16) | (g << 8) | r, y * width, (y + 1) * width);
    }
    const skyline = new Int32Array(width).fill(height);
    const contours = active.has('contours') ? opacity.contours : 0;
    const interval = contours && contourStep(s.z);
    const slope = active.has('slope') ? opacity.slope * 0.61 : 0,
      aspect = active.has('aspect') ? opacity.aspect * 0.61 : 0;
    const radius = span * 1.12;
    const step = preview ? (light3D ? 1.65 : 1.36) : 1.04;
    const start = -span * (0.56 + 0.21 * st);
    // Scan front to back. Draw only the newly visible part of each column.
    for (
      let d = start;
      d < radius;
      d += Math.min(preview ? 2.3 : 1.05, (step * (1 + (d * st) / fov)) / zoom)
    ) {
      const scale = zoom / (1 + (d * st) / fov),
        screenY = height * 0.5 - d * ct * scale;
      const haze = Math.min(1, Math.pow(Math.max(0, d / radius), 3.7));
      const fog = Math.max(haze, Math.min(1, Math.max(0, (d / span - 0.87) / 0.22)));
      let tx = cx + d * sb - (width * 0.5 * cb) / scale,
        ty = cy - d * cb - (width * 0.5 * sb) / scale;
      const dx = cb / scale,
        dy = sb / scale;
      for (let x = 0; x < width; x++, tx += dx, ty += dy) {
        if (!skyline[x] || tx < 1 || ty < 1 || tx >= size - 1 || ty >= size - 1) continue;
        const ix = tx | 0,
          iy = ty | 0,
          index = iy * size + ix,
          z = heights[index];
        if (!Number.isFinite(z)) continue;
        const fx = tx - ix,
          fy = ty - iy;
        const elev = preview
          ? z
          : (z * (1 - fx) + heights[index + 1] * fx) * (1 - fy) +
            (heights[index + size] * (1 - fx) + heights[index + size + 1] * fx) * fy;
        const y = Math.max(0, Math.round(screenY - (elev - ref) * gain * st * scale));
        if (!(y < skyline[x])) continue;
        const j = 4 * index;
        const east = (heights[index + 1] - heights[index - 1]) / (2 * metres);
        const south = (heights[index + size] - heights[index - size]) / (2 * metres);
        const slope2 = east * east + south * south;
        const light = 0.71 + 0.35 * Math.max(0, (0.72 + 0.57 * east + 0.39 * south) / Math.sqrt(1 + slope2));
        let r = (rgba[j + 3] ? rgba[j] : 133) * light,
          g = (rgba[j + 3] ? rgba[j + 1] : 155) * light,
          b = (rgba[j + 3] ? rgba[j + 2] : 150) * light;
        if (s.key === 'relief' || (offlinePack && !rgba[j+3])) {
          const band = Math.floor(z / 100);
          const contour = !contours &&
            (band !== Math.floor(heights[index - 1] / 100) || band !== Math.floor(heights[index - size] / 100));
          const level =
            132 +
            (85 * (0.68 + 0.52 * east + 0.52 * south)) / Math.sqrt(1 + slope2) -
            (contour ? (band % 5 === 0 ? 54 : 29) : 0);
          r = level - 7;
          g = level + 2;
          b = level + 4;
        }
        if (contours) {
          const ink = contours * contourInk(elev, east, south, metres, interval);
          r += (24 - r) * ink;
          g += (48 - g) * ink;
          b += (68 - b) * ink;
        }
        if (slope || aspect) {
          const angle = (Math.atan(Math.sqrt(slope2)) * 180) / Math.PI;
          if (slope && angle >= 30) {
            const c = palettes.slope[Math.min(3, Math.floor((angle - 30) / 5))];
            r += (c[0] - r) * slope;
            g += (c[1] - g) * slope;
            b += (c[2] - b) * slope;
          }
          if (aspect && angle >= 5) {
            const c =
              palettes.aspect[Math.floor((((Math.atan2(-east, south) * 180) / Math.PI + 405) % 360) / 90)];
            r += (c[0] - r) * aspect;
            g += (c[1] - g) * aspect;
            b += (c[2] - b) * aspect;
          }
        }

        r += (164 - r) * fog;
        g += (191 - g) * fog;
        b += (200 - b) * fog;
        for (let l = y; l < skyline[x]; l++) {
          const i = l * width + x;
          picks[i] = index;
          out[4 * i] = r;
          out[4 * i + 1] = g;
          out[4 * i + 2] = b;
        }
        skyline[x] = y;
      }
    }
    ctx.putImageData(frame, 0, 0);
    if (!this.adjusting) imageryMap.reproject();
    this.pin();
    mapCompass.refresh();
  }
  lookup(x, y) {
    const s = this.scene;
    if (!s?.picks) return null;
    const p =
      s.picks[
        Math.min(s.height - 1, Math.floor(y * s.height)) * s.width +
          Math.min(s.width - 1, Math.floor(x * s.width))
      ];
    if (p == null || p < 0) return null;
    return [(s.left + (p % s.size) + 0.5) / s.units, (s.top + Math.floor(p / s.size) + 0.5) / s.units];
  }
  location(event) {
    const r = this.canvas.getBoundingClientRect();
    const xy = this.lookup((event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height);
    return xy ? L.latLng(...coords(...xy)) : null;
  }
  local(ll) {
    const s = this.scene;
    if (!s) return null;
    const p = map.project(ll, s.z);
    const x = ((p.x - s.left + s.units * 1.5) % s.units) - s.units * 0.5,
      y = p.y - s.top;
    if (x < 1 || y < 1 || x >= s.size - 1 || y >= s.size - 1) return null;
    const index = Math.floor(y) * s.size + Math.floor(x);
    return { x, y, index };
  }
  reading(ll) {
    const p = this.local(ll);
    if (!p) return;
    const { size, heights, metres } = this.scene,
      i = p.index;
    const dx = (heights[i + 1] - heights[i - 1]) / (2 * metres),
      dy = (heights[i + size] - heights[i - size]) / (2 * metres);
    const angle = (Math.atan(Math.hypot(dx, dy)) * 180) / Math.PI;
    if (!Number.isFinite(angle)) return;
    return {
      elevation: heights[i],
      angle,
      aspect: angle < 5 ? null : ((Math.atan2(-dx, dy) * 180) / Math.PI + 360) % 360,
    };
  }
  project(ll) {
    const p = this.local(ll),
      s = this.scene;
    if (!p || !Number.isFinite(s.heights[p.index])) return L.point(-1, -1);
    const x = p.x - s.cx,
      y = p.y - s.cy,
      d = x * s.sb - y * s.cb;
    const scale = s.zoom / (1 + (d * s.st) / s.fov);
    return L.point(
      s.w * (0.5 + ((x * s.cb + y * s.sb) * scale) / s.width),
      s.h * (0.5 - ((d * s.ct + (s.heights[p.index] - s.ref) * s.gain * s.st) * scale) / s.height),
    );
  }
  pin() {
    const p = this.project(L.latLng(place[2], place[3]));
    this.dot.hidden = p.x < 0 || p.y < 0;
    this.dot.style.left = p.x + 'px';
    this.dot.style.top = p.y + 'px';
    this.dot.firstElementChild.textContent = place[0];
  }
}
