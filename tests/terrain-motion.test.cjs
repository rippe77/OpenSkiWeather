const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function part(file, from, until) {
  const js = fs.readFileSync(__dirname + '/../dist/' + file, 'utf8');
  return js.slice(js.indexOf('function ' + from + '('), js.indexOf('function ' + until + '('));
}

test('3D hover reuses one terrain pick at the latest pointer pixel per frame', () => {
  const frames = new Map(), picks = [];
  let sequence = 0;
  const world = {
    $: () => ({ hidden: true }),
    L: { latLng: (lat, lng) => [lat, lng] },
    movingMap: false,
    inspection: null,
    requestAnimationFrame(fn) { frames.set(++sequence, fn); return sequence; },
    cancelAnimationFrame(id) { frames.delete(id); },
    inspectPointer(event, picked) { picks.push([event.clientX, picked]); },
  };
  vm.runInNewContext('let paintInspection, deferredPointer;\n' +
    part('inspection.js', 'queueInspection', 'leaveHover'), world);
  function paint() {
    assert.equal(frames.size, 1);
    const [fn] = frames.values();
    frames.clear();
    fn();
  }
  const pointer = (clientX) => ({ clientX, clientY: 3, pointerType: 'mouse' });
  const mouse = (x) => world.terrainPointer({ originalEvent: pointer(x), lngLat: { lat: 12, lng: x } });
  world.queueInspection(pointer(2));
  mouse(2);
  world.queueInspection(pointer(7.6));
  mouse(7);
  paint();
  world.queueInspection(pointer(8));
  mouse(7);
  paint();
  assert.deepEqual(picks, [[7.6, [12, 7]], [8, undefined]]);
  world.queueInspection({ ...pointer(9), buttons: 1 });
  world.queueInspection({ ...pointer(10), pointerType: 'touch' });
  world.inspection = { pinned: true };
  world.queueInspection(pointer(11));
  assert.equal(frames.size, 0);
});

test('The 3D pin stays on the nearest world copy without native depth checks during movement', () => {
  let added = 0, removed = 0;
  const dot = { style: {} };
  const container = { append(el) { el.parentNode = container; } };
  class Marker {
    setLngLat() { return this; }
    addTo() { added++; container.append(dot); }
    remove() { removed++; dot.parentNode = null; }
  }
  const view = {
    getCenter: () => ({ lng: 179 }),
    getCanvasContainer: () => container,
    project: ([x, y]) => ({ x, y }),
  };
  const create = vm.runInNewContext(part('map.js', 'terrainPin', 'box') + 'terrainPin',
    { movingMap: false, maplibregl: { Marker } });
  const pin = create(view, dot, -178, 45);
  pin.follow();
  pin.follow();
  assert.deepEqual([added, removed], [1, 1]);
  assert.equal(dot.parentNode, container);
  assert.match(dot.style.transform, /182px, 45px/);
  pin.settle();
  pin.settle();
  assert.equal(added, 2);
  pin.remove();
  assert.equal(dot.parentNode, null);
});

function motionFixture() {
  let time = 0, moving = false, ratio = 1.25, motion;
  const events = {}, canvas = new EventTarget(), window = new EventTarget();
  const view = {
    on(name, fn) { events[name] = fn; },
    getCanvas: () => canvas,
    getPixelRatio: () => ratio,
    isMoving: () => moving,
    setPixelRatio(value) {
      assert.equal(moving, false, 'resizing an active MapLibre drag stops it');
      assert.equal(motion.resizing, true);
      events.movestart({});
      ratio = value;
      events.moveend();
    },
  };
  const world = {
    window, AbortController, terrainPointer() {}, movingMap: false,
    glPin: null, light3D: false, performance: { now: () => time },
  };
  const watch = vm.runInNewContext(part('map.js', 'watchTerrainMotion', 'bindTerrainEvents') +
    'watchTerrainMotion', world);
  motion = watch(view);
  function down(pointerType) {
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType, button: 0 }));
    return ratio;
  }
  function drag(gaps, type = 'mousemove') {
    moving = world.movingMap = true;
    events.movestart({ originalEvent: { type } });
    events.render();
    for (const gap of gaps) {
      time += gap;
      events.render();
    }
    window.dispatchEvent(new Event('pointerup'));
    moving = false;
    events.moveend();
    motion.restore();
    world.movingMap = false;
    assert.equal(ratio, 1.25);
  }
  return { motion, down, drag, window, events, world };
}

test('Slow render intervals lighten only the next desktop mouse gesture and recover at rest', () => {
  const { motion, drag, down, world } = motionFixture();
  drag([16, 16, 120, 16]);
  assert.equal(down('mouse'), 1.25);
  drag([50, 40, 35, 25]);
  assert.equal(motion.sample.elapsed, 150);
  assert.equal(motion.sample.worst, 50);
  assert.equal(down('touch'), 1.25);
  drag([18, 19, 20, 23], 'touchmove');
  assert.equal(motion.sample.elapsed, 80);
  world.light3D = true;
  assert.equal(down('mouse'), 1.25);
  world.light3D = false;
  assert.equal(down('mouse'), 1.25 * 0.72);
  drag([16, 16, 16, 16]);
  assert.equal(down('mouse'), 1.25);
});

test('Clicks, cancelled presses and map removal do not leak a resize listener', () => {
  const { motion, drag, down, window, events } = motionFixture();
  drag([40, 40, 40, 40]);
  for (const name of ['pointerup', 'pointercancel', 'blur']) {
    assert.equal(down('mouse'), 1.25 * 0.72);
    window.dispatchEvent(new Event(name));
    assert.equal(motion.reduced, false);
  }
  down('mouse');
  events.remove();
  window.dispatchEvent(new Event('pointerup'));
  assert.equal(motion.reduced, true, 'the removed map must never be resized');
});
