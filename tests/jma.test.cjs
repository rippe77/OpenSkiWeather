const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../dist/jma.js', 'utf8');
const { products, covers, indices, times, tilePlan, periods, band } =
  vm.runInNewContext(source + 'jmaData');
const stamp = (d) => new Date(d).toISOString().replace(/\D/g,'').slice(0,14);
const base = Date.parse('2026-12-31T23:40:00Z');
const at = (min) => stamp(base + min * 60000);
const frame = (start, end, element, member) => ({
  basetime: at(start), validtime: at(end), elements: [element], member,
});
test('Japan menu includes Hokkaido, Hakuba, Tohoku, Shikoku, Okinawa and wrapped views only in region', () => {
  for (const p of [[42.875,140.659],[36.69,137.86],[39.78,140.8],[33.74,133.12],[26.21,127.68],[42.9,-219.34]])
    assert.ok(covers(...p));
  for (const p of [[45.9,6.8],[63.2,21.6],[37.56,126.97],[35.2,129.07],[25.03,121.56],[43.1,131.87]])
    assert.ok(!covers(...p));
});
test('The 250 m radar stops after 30 minutes and prefers observations if the feeds straddle a run', () => {
  assert.equal(indices(products.jmaRadar).length,2);
  const items = [frame(0,35,'hrpns'), frame(0,30,'hrpns'), frame(0,5,'hrpns'),
    frame(-5,-5,'hrpns'), frame(0,0,'hrpns'),frame(5,5,'hrpns'),frame(5,10,'hrpns')];
  const frames = times(products.jmaRadar, items);
  assert.deepEqual(Array.from(frames, f=> f.t*1000-base), [-5,0,5,10,30].map(v=>v*60000));
  assert.match(frames[2].prefix, /20261231234500\/none\/20261231234500\/surf\/hrpns\/$/);
  assert.match(frames.at(-1).prefix, /20270101001000\/surf\/hrpns\/$/);
});
test('Only precipitation frames of the right member are used, excluding longer-range 5 km forecasts', () => {
  const items = [frame(0,420,'rasrf','none'),frame(0,360,'rasrf','immed'),frame(0,0,'sjfcstmap','none'),
    frame(-40,-40,'rasrf','none'),frame(0,0,'rasrf','immed'),frame(0,60,'rasrf','immed'),
    frame(-10,60,'rasrf','none'),frame(0,120,'rasrf','../'),frame(0,-10,'rasrf','immed')];
  const frames = times(products.jmaRain,items);
  assert.deepEqual(Array.from(frames, f=> (f.t*1000-base)/60000),[-40,0,60,360]);
  assert.match(frames[2].prefix, /rasrf\/20261231234000\/immed\/20270101004000\/surf\/rasrf\/$/);
  assert.equal(times(products.jmaRain,[{...items[1],basetime:'x'}]).length,0);
});
test('Snow depth and the three snow accumulation windows use distinct PNG products, one shared feed', () => {
  assert.equal(indices(products.jmaSnow)[0],indices(products.jmaDepth)[0]);
  const elements = ['snowd','snowf03h','snowf06h','snowf24h'];
  for (const element of elements) {
    const p = {...products.jmaSnow, element};
    const out = times(p,[-1440,0,60,360,420].map(m=>({...frame(Math.min(m,0),m),elements})));
    assert.equal(out.length,4);
    assert.ok(out.every(f=>f.prefix.endsWith('/surf/'+element+'/')));
  }
  assert.equal(periods[24].at(-1),70);
  assert.equal(periods[3][0],3);
});
test('Even native zooms, bounded requests and a zoom-independent world origin near Niseko', () => {
  const x = (140.659 + 180)/360, y = (1-Math.asinh(Math.tan(42.875*Math.PI/180))/Math.PI)/2;
  for (let z=2; z<=17; z++) {
    const d = 2.5 / (2 ** z), plan = tilePlan([x-d,y-d,x+d,y+d],z);
    assert.ok([4,6,8,10].includes(plan.z) && plan.w*plan.h<=36);
    assert.ok(plan.left<=x*plan.units && plan.left+256*plan.w>x*plan.units);
    assert.ok(plan.top<=y*plan.units && plan.top+256*plan.h>y*plan.units);
    if (z>=11) assert.equal(plan.z,10);
  }
  const p = tilePlan([x-1, y, x-1+0.0001, y+0.0001],14);
  assert.equal(p.x,912);
  assert.equal(p.y,376);
  assert.equal(p.left,(912-1024)*256);
});
test('Point inspection reads only exact colour bands, including the shorter depth palette', () => {
  const yellow = [250,245,0,255];
  assert.equal(band(products.jmaDepth, yellow), '50–100 cm');
  assert.equal(band(products.jmaRain, yellow), '20–30 mm');
  assert.equal(band(products.jmaRadar, [242,242,255,255]), '<1 mm/h');
  assert.equal(band(products.jmaDepth, [242,242,255,255]), '');
  assert.equal(band(products.jmaSnow, [180,0,104,255]), '≥30 cm / 3 h');
  assert.equal(band(products.jmaSnow, [250,245,0,0]), '');
  assert.equal(band(products.jmaDepth, [1,2,3,255]), '');
});
