// Run with node --test tests/*.test.cjs. All coordinates and hourly responses are local fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  vm = require('node:vm');
const read = (name) => fs.readFileSync(__dirname + '/../dist/' + name + '.js', 'utf8');
const slice = (name, from, to) => {
  const s = read(name);
  return s.slice(from ? s.indexOf(from) : 0, s.indexOf(to));
};
function fixture() {
  const requests = [];
  let layers = ['temp'];
  const elements = {};
  const smallScreen = { matches: true, addEventListener(event, callback) { this.resize = callback; } };
  const context = vm.createContext({
    setTimeout: () => 0,
    clearTimeout() {},
    AbortController,
    URLSearchParams,
    offlinePack: null,
    offlineMode: false,
    L: { latLng: (lat, lng) => ({ lat, lng }) },
    document: { getElementById: id => elements[id] ??= {
      hidden: true, addEventListener() {}, setAttribute(name, value) { this[name] = value; },
    } },
    smallScreen,
    layer: 'wind',
    weatherLayers: () => layers,
    glReady: false,
    map: { getCenter: () => ({ lat: 45.902, lng: 6.884 }) },
    apiMonitor: {
      mapResult() {},
      async fetchJSON(url, signal, meta, accept) {
        const q = new URL(url).searchParams;
        requests.push(q);
        const model = q.get('models'),
          value = model === 'meteoswiss_icon_ch1' ? -12 : model === 'ecmwf_ifs' ? 4 : 0;
        const time = [Math.floor(Date.now() / 3600000) * 3600];
        const hourly = { time };
        if (model.includes(',')) {
          for (const m of model.split(','))
            for (const field of q.get('hourly').split(','))
              hourly[field + '_' + m] = [m === 'icon_d2' || field === 'snow_depth' ? null : value];
          return accept({ hourly });
        }
        for (const field of q.get('hourly').split(',')) hourly[field] = [value];
        return accept(
          q
            .get('latitude')
            .split(',')
            .map(() => ({ timezone: 'UTC', hourly })),
        );
      },
    },
  });
  const api = vm.runInContext(
    [
      read('model-runs'),
      read('weather-cache').replace(/return\s*\{\s*read,/, 'return {pack,unpack,read,'),
      read('weather'),
      read('models'),
      slice('history-map', null, 'function renderPastInspection'),
      slice('history', null, 'function toggleHistory'),
      slice('forecast', null, 'function chooseDay'),
      slice('offline', 'function areaPlan', 'function showSize'),
      slice('offline', 'function packEnd', 'function areaTime'),
      read('grid-detail').replace(/return\s*\{\s*setup,/, 'return {candidates,setup,'),
      read('model-chooser').replace(/return\s*\{\s*setup,/, 'return {context,probe,rank,setup,'),
      '({modelAtlas,modelChooser,world,coords,gridPlan,gridDetail,forecastSamples,forecastGroup,pointKeyFor,historyGroup,pastKey,weatherCache,surfaceFor,surfaceCell,inModelDomain,areaPlan,packEnd,hour,forecastDayTime,forecastPeriodValue,gridFields,daysFor(row,stamp){point=row;hour=stamp;buildDays();return days;}})',
    ].join('\n'),
    context,
  );
  return { ...api, requests, elements, smallScreen, get: (id) => api.modelAtlas.byId.get(id),
    setLayers: (...ids) => { layers = ids; } };
}
const alps = [45.902, 6.884],
  lapland = [68.056, 24.039],
  japan = [42.875, 140.659];
function viewport(api, ll, km) {
  const [x, y] = api.world({ lat: ll[0], lng: ll[1] });
  const d = km / (2 * 40075 * Math.cos((ll[0] * Math.PI) / 180));
  return [x - d, y - d * 0.7, x + d, y + d * 0.7];
}

test('Phones keep the model in Layers and desktops retain the collapsed pane shortcut', () => {
  const { modelChooser, elements, smallScreen, modelAtlas } = fixture();
  modelChooser.setup();
  assert.equal(elements.miniModel.hidden, true);
  assert.equal(elements.modelButton.disabled, false);
  assert.equal(typeof elements.modelButton.onclick, 'function');
  assert.equal(elements.modelName.textContent, modelAtlas.best.name);
  smallScreen.matches = false;
  smallScreen.resize();
  assert.equal(elements.miniModel.hidden, false);
  assert.equal(elements.miniModel.textContent, modelAtlas.best.name);
});

test('Regional domains select different models in Finland, the Alps, Japan and North America', () => {
  const a = fixture();
  const ids = (ll) => new Set(a.modelAtlas.at(ll).map((m) => m.id));
  assert.ok(ids(lapland).has('metno_nordic') && ids([63.1, 21.6]).has('metno_nordic'));
  assert.ok(!ids(lapland).has('meteoswiss_icon_ch1') && !ids(lapland).has('dmi_harmonie_arome_europe'));
  assert.ok(ids(alps).has('meteoswiss_icon_ch1') && !ids(alps).has('metno_nordic'));
  assert.ok(ids(japan).has('jma_msm') && !ids(japan).has('icon_d2'));
  assert.ok(ids([51, -118]).has('gem_hrdps_west'));
  assert.ok(ids([40.58, -111.651]).has('gfs_hrrr'));
  assert.ok(a.modelAtlas.at([-44.633, 168.896]).every((m) => !m.domain));
  assert.equal(a.modelAtlas.byId.size, a.modelAtlas.catalog.length);
  for (const { id, domain: g } of a.modelAtlas.catalog.filter((m) => m.domain)) {
    for (const [x, y] of [
      [0, 0],
      [g.nx - 1, g.ny - 1],
      [112.7, 140.5],
    ]) {
      const ll = g.node(x, y),
        [u, v] = g.index(ll);
      assert.ok(Math.hypot(u - x, v - y) < 1e-6 && g.covers(ll), id);
    }
  }
});

test('Nested samples use reference nodes through zooms and stop at one cell', () => {
  const a = fixture();
  for (const [ll, id] of [
    [alps, 'meteoswiss_icon_ch1'],
    [lapland, 'metno_nordic'],
    [japan, 'jma_msm'],
    [[51, -118], 'gem_hrdps_west'],
    [[40.58, -111.651], 'gfs_hrrr'],
  ]) {
    const m = a.get(id),
      g = m.domain,
      wide = viewport(a, ll, 56 * m.km),
      tight = viewport(a, ll, 4 * m.km);
    const plan = a.gridPlan(wide, m),
      fine = a.gridPlan(tight, m);
    const extra = a.gridDetail.candidates(plan, wide, 'fine');
    assert.ok(plan.step >= 4 && extra.length && plan.points.length <= 99, id);
    assert.equal(fine.step, 1);
    assert.equal(a.gridDetail.candidates(fine, tight, 'fine').length, 0);
    for (const coord of [...plan.points, ...extra, ...fine.points]) {
      assert.ok(g.covers(coord));
      assert.ok(g.index(coord).every((x) => Math.abs(x - Math.round(x)) < 1e-6));
    }
    const screen = a.world({ lat: ll[0], lng: ll[1] });
    const surface = a.surfaceFor(
      fine,
      fine.points.map((_, i) => i),
      false,
      0,
    );
    const cell = a.surfaceCell(surface, ...screen);
    assert.equal(cell.neighbors.length, 4);
    assert.ok(Math.abs(cell.weights.reduce((x, y) => x + y) - 1) < 1e-6);
    assert.ok(a.inModelDomain(surface, ...screen));
    surface.clip = [0, 0, 0.001, 0.001];
    assert.equal(a.inModelDomain(surface, ...screen), false);
    const zoom = a.gridPlan(viewport(a, ll, 28 * m.km), m);
    assert.ok(
      zoom.points.some((x) => plan.points.some((y) => String(x) === String(y))),
      id,
    );
  }
  assert.equal(a.gridPlan(viewport(a, japan, 20), a.get('meteoswiss_icon_ch1')), null);
});

test('Global grid respects model spacing and preserves Auto samples in Fine', () => {
  const a = fixture();
  for (const id of ['ecmwf_ifs', 'ecmwf_ifs025', 'best_match']) {
    for (const km of [1, 10, 60, 120, 240, 600]) {
      const b = viewport(a, alps, km),
        m = a.get(id),
        plan = a.gridPlan(b, m);
      assert.ok(plan.km >= plan.floorKm && plan.floorKm > 0);
      const fine = new Set(a.gridDetail.candidates(plan, b, 'fine').map(String));
      assert.ok(a.gridDetail.candidates(plan, b, 'auto').every((p) => fine.has(String(p))));
      if (km < 5) assert.equal(fine.size, 0);
    }
  }
});

test('Map, hover and point forecasts share columns without promoting a partial row to a full forecast', async () => {
  const a = fixture(), signal = new AbortController().signal;
  const sample = async (...ids) => {
    a.setLayers(...ids);
    return (await a.forecastSamples([alps], signal, 'Forecast map')).rows[0];
  };
  const last = () => a.requests.at(-1).get('hourly');
  await sample('wind');
  assert.equal(last(), 'wind_speed_10m,wind_direction_10m');
  const wind = await sample('wind','temp');
  assert.equal(last(), 'temperature_2m');
  assert.equal(wind.hourly.wind_speed_10m[0], 0);
  await sample('wind');
  assert.equal(a.requests.length, 2);
  await sample('cloudBase');
  assert.equal(last(), 'dew_point_2m');
  await sample('fresh');
  assert.equal(last(), 'snowfall');
  await sample('future');
  assert.equal(a.requests.length, 4);
  await sample('rainSnow');
  assert.equal(last(), 'snow_depth,rain,showers');
  await sample('gust','precip');
  assert.equal(last(), 'wind_gusts_10m,precipitation');
  await a.forecastSamples([alps], signal, 'Map hover', false, a.modelAtlas.best, null, ['visibility','temperature_2m']);
  assert.equal(last(), 'visibility');
  const point = await a.forecastSamples([alps], signal, 'Point forecast');
  assert.equal(Object.keys(point.rows[0].hourly).length, 21);
  assert.ok(!last().includes('wind_speed_10m') && last().includes('weather_code'));
  const before = a.requests.length;
  await sample('low','midCloud','high');
  assert.equal(a.requests.length, before);
});

test('API and cache isolate concurrent models for the same coordinates, including offline and history', async () => {
  const a = fixture(),
    ch = a.get('meteoswiss_icon_ch1'),
    ifs = a.get('ecmwf_ifs');
  const signal = new AbortController().signal;
  const sample = async (m) =>
    (await a.forecastSamples([alps], signal, 'Forecast map', false, m)).rows[0].hourly.temperature_2m[0];
  assert.deepEqual(await Promise.all([sample(ch), sample(ifs)]), [-12, 4]);
  assert.equal(await sample(ch), -12);
  assert.equal(a.requests.length, 2);
  assert.deepEqual(new Set(a.requests.map((q) => q.get('models'))), new Set([ch.id, ifs.id]));
  const state = { zone: 'Europe/Paris', days: [{ key: '2026-12-01' }], model: ch };
  assert.notEqual(a.historyGroup(state), a.historyGroup({ ...state, model: ifs }));
  assert.notEqual(a.historyGroup(state), a.historyGroup({ ...state, zone: 'Europe/Helsinki' }));
  assert.notEqual(a.pastKey(state, alps), a.pastKey({ ...state, model: ifs }, alps));
  assert.equal(a.weatherCache.ageLimit(a.historyGroup(state)), 86400000);
  assert.equal(a.forecastGroup(a.modelAtlas.best), 'forecast-v1');
  const p = ['Place', 'Region', ...alps];
  assert.notEqual(a.pointKeyFor(p, ch), a.pointKeyFor(p, ifs));
  assert.equal(a.areaPlan(p, 10, ch).plan.model, ch.id);
  assert.equal(a.areaPlan(['Point', 'Japan', ...japan], 10, ch), null);
  await assert.rejects(a.forecastSamples([japan], signal, 'Point forecast', false, ch), /coverage/);
  assert.equal(a.requests.length, 2);
});

test('Live checks filter null runs and rank the entire accumulation window, including zero precipitation', async () => {
  const a = fixture(),
    chooser = a.modelChooser;
  const ctx = chooser.context(),
    ch = a.get('meteoswiss_icon_ch1'),
    ifs = a.get('ecmwf_ifs');
  const info = await chooser.probe(
    [a.modelAtlas.best, ch, ifs, a.get('icon_d2')],
    ctx,
    new AbortController().signal,
  );
  assert.equal(info.has('icon_d2'), false);
  assert.equal(chooser.rank(ch, info.get(ch.id), ctx).supports, true);
  const snow = { ...ctx, key: 'future', metric: 'snowfall', start: a.hour + 3600, end: a.hour + 48 * 3600 };
  const row = { start: a.hour, end: snow.end, available: { snowfall: new Uint8Array(49).fill(1) } };
  const global = chooser.rank(ifs, row, snow);
  assert.ok(chooser.rank(ch, row, snow).score > global.score);
  assert.ok(chooser.rank(ch, { ...row, end: snow.end - 3600 }, snow).score < global.score);
  row.available.snowfall[20] = 0;
  assert.ok(chooser.rank(ch, row, snow).score < global.score);
});

test('Short runs stop at the last real hour, preserving a partial day and the shortest offline horizon', () => {
  const a = fixture(),
    start = Date.UTC(2026, 11, 14) / 1000;
  const row = (n) => ({
    timezone: 'UTC',
    hourly: {
      time: Array.from({ length: 72 }, (_, i) => start + i * 3600),
      temperature_2m: Array.from({ length: 72 }, (_, i) => (i < n ? 1 : null)),
      snowfall: Array(72).fill(1),
      precipitation: Array(72).fill(0),
    },
  });
  const days = a.daysFor(row(25), start);
  assert.equal(days.length, 2);
  assert.equal(days[0].snow, 24);
  assert.equal(days[1].indices.length, 1);
  assert.equal(days[1].partial, true);
  assert.equal(days[1].snow, null);
  assert.equal(a.packEnd(row(31), start * 1000, [row(27)]), start + 27 * 3600);
});

test('Forecast chart hours, day totals and local noon agree through both clock changes', () => {
  const app = fixture();
  for (const [month, length] of [[2, 23], [9, 25]]) {
    const start = Date.UTC(2026, month, month === 2 ? 28 : 24, month === 2 ? 11 : 10) / 1000;
    const time = Array.from({length: 120}, (_, i) => start + (i - 24) * 3600);
    const hourly = {
      time, temperature_2m: time.map(() => -3), snowfall: time.map(() => 1),
      precipitation: time.map(() => 0), wind_gusts_10m: time.map(() => 5),
      freezing_level_height: time.map((_, i) => i),
    };
    const timezone = 'Europe/Paris';
    const [, day] = app.daysFor({timezone, hourly}, start);
    assert.equal(day.hours.length, length);
    assert.equal(day.temp, -3);
    assert.equal(day.snow, length);
    assert.equal(day.precip, 0);
    assert.equal(day.freeze, 24 + length);
    assert.equal(app.forecastDayTime(day, start, timezone), start + length * 3600);
    const first = day.indices[0], end = day.indices.at(-1) + 1;
    hourly.snowfall[first] = 90;
    hourly.snowfall[end] = 3;
    hourly.precipitation[first + 1] = null;
    hourly.wind_gusts_10m[end] = 18;
    const [, revised] = app.daysFor({timezone, hourly}, start);
    assert.equal(revised.hours[0].snow, 1);
    assert.equal(revised.hours.at(-1).snow, 3);
    assert.equal(revised.snow, length + 2);
    assert.equal(revised.gust, 18);
    assert.equal(revised.precip, null);
  }
});

test('Forecast selection clamps to a short model run without inventing a noon or a full day', () => {
  const app = fixture(), start = Date.UTC(2026, 11, 20) / 1000;
  const time = Array.from({length: 30}, (_, i) => start + i * 3600);
  const hourly = {time, temperature_2m: time.map(() => 0), snowfall: time.map(() => 1),
    freezing_level_height: time.map(() => 2400)};
  const [full, short] = app.daysFor({timezone:'UTC', hourly}, start);
  assert.equal(full.temp, 0);
  assert.equal(full.precip, null);
  assert.equal(short.partial, true);
  assert.equal(short.freeze, null);
  assert.equal(short.temp, null);
  assert.equal(short.snow, null);
  assert.equal(short.hours[0].snow, 1);
  assert.equal(short.hours.at(-1).snow, null);
  assert.equal(app.forecastDayTime(short, start + 12 * 3600, 'UTC'), time.at(-1));
});

test('Forecast periods reuse the ordinary forecast cache and only request missing source fields', async () => {
  const app = fixture(), signal = new AbortController().signal;
  app.setLayers('fresh');
  await app.forecastSamples([alps], signal, 'Forecast map');
  for (const metric of ['snow','low','high','temp','gust','precip','snow']) {
    const fields = app.gridFields({forecast:true, metric});
    await app.forecastSamples([alps], signal, 'Forecast detail', false, app.modelAtlas.best, null, fields);
  }
  assert.deepEqual(app.requests.map(q => q.get('hourly')),
    ['snowfall','temperature_2m','wind_gusts_10m','precipitation']);
});

test('Forecast maps share hourly cache fields and aggregate local days, whole periods and hours', () => {
  const app = fixture();
  for (const [month, length] of [[2,23],[9,25]]) {
    const start = Date.UTC(2026,month,month === 2 ? 28 : 24,12) / 1000;
    const time = Array.from({length:220}, (_, i) => start + (i - 20) * 3600);
    const hourly = {
      time, temperature_2m: time.map((_, i) => i - 80),
      snowfall: time.map(() => 1), precipitation: time.map(() => 0),
      wind_gusts_10m: time.map(() => 3),
    };
    const point = {timezone:'Europe/Paris', hourly};
    const days = app.daysFor(point, start);
    const state = {forecast:true, days, index:1, through:time.at(-1), all:false, hourly:false};
    const value = key => app.forecastPeriodValue(point, key, state);
    const first = days[1].indices[0], end = first + length;
    hourly.snowfall[first] = 50;
    hourly.snowfall[end] = 6;
    hourly.wind_gusts_10m[first] = 55;
    hourly.wind_gusts_10m[end] = 15;
    assert.equal(value('snow'), length + 5);
    assert.equal(value('precip'), 0);
    assert.equal(value('gust'), 15);
    for (const key of ['temp','low','high']) {
      assert.equal(value(key), days[1][key]);
      assert.deepEqual([...app.gridFields({...state, metric:key})], ['temperature_2m']);
    }
    assert.deepEqual([...app.gridFields({...state, metric:'snow'})], ['snowfall']);
    assert.deepEqual([...app.gridFields({...state, metric:'precip'})], ['precipitation']);
    assert.deepEqual([...app.gridFields({...state, metric:'gust'})], ['wind_gusts_10m']);
    state.all = true;
    assert.equal(value('snow'), 6 * 24 + length + 54);
    assert.equal(value('low'), days[0].low);
    assert.equal(value('high'), days.at(-1).high);
    assert.equal(value('temp'), days.reduce((sum,d) => sum + d.temp, 0) / days.length);
    assert.equal(value('gust'), 55);
    hourly.snowfall[end - 1] = null;
    assert.equal(value('snow'), null);
    assert.equal(value('precip'), 0);
    state.all = false;
    state.hourly = true;
    state.stamp = time[end - 1];
    assert.equal(value('snow'), 6);
    assert.equal(value('temp'), hourly.temperature_2m[end - 1]);
    assert.equal(value('gust'), 15);
    // A neighbouring grid node can use a different local date and UTC start.
    const shifted = Object.fromEntries(Object.entries(hourly).map(([k,arr]) => [k,arr.slice(4)]));
    assert.equal(app.forecastPeriodValue({timezone:'UTC',hourly:shifted},'snow',state),6);
    shifted.time[end - 4] += 3600;
    assert.equal(app.forecastPeriodValue({hourly:shifted},'snow',state),null);
  }
});

test('Forecast map clips a partial last day to the point horizon and rejects gaps inside it', () => {
  const app = fixture(), start = Date.UTC(2026,11,20) / 1000;
  const time = Array.from({length: 50}, (_, i) => start + i * 3600);
  const hourly = {time, temperature_2m:time.map((_,i) => i < 30 ? 0 : null),
    snowfall:time.map(() => 2), precipitation:time.map(() => 0)};
  const point = {timezone:'UTC', hourly};
  const days = app.daysFor(point, start);
  const state = {forecast:true, days, index:1, through:time[29], all:true};
  const snow = () => app.forecastPeriodValue(point, 'snow', state);
  assert.equal(snow(),58);
  state.all = false;
  assert.equal(snow(),10);
  hourly.snowfall[28] = null;
  assert.equal(snow(),null);
  assert.equal(app.forecastPeriodValue(point, 'gust', state),null);
  state.hourly = true;
  state.stamp = time[29];
  assert.equal(snow(),null);
  assert.equal(app.forecastPeriodValue(point, 'temp', state),0);
});

test('Stored series preserve timestamps, temperatures, large numbers, gaps and old cache entries', () => {
  const { pack, unpack } = fixture().weatherCache;
  for (const time of [
    [1800000000, 1800003600, 1800007200],
    [1800000000, 1800007200],
  ]) {
    const entry = {
      key: 'test',
      at: 10,
      row: {
        model: 'metno_nordic',
        hourly: {
          time,
          temperature_2m: [0, -42.16, null],
          visibility: [25000, null, 0],
          precipitation: [0, 0.003, 2.5],
        },
      },
    };
    assert.equal(JSON.stringify(unpack(structuredClone(pack(entry)))), JSON.stringify(entry));
    assert.equal(unpack(entry), entry);
  }
});

test('Boundary gaps keep the valid points of a batch and retry only the missing point', async () => {
  const { weatherCache } = fixture();
  const requested = [];
  const points = [alps, [45.8, 6.9]];
  const read = () =>
    weatherCache.read(points, {
      group: 'forecast-v1@meteoswiss_icon_ch1',
      mapLabel: 'Forecast map',
      signal: new AbortController().signal,
      load: async (batch) => {
        requested.push(batch.length);
        return batch.length === 2 ? [{ model: 'a' }, null] : [{ model: 'b' }];
      },
    });
  const first = await read();
  assert.equal(first.rows[0].model, 'a');
  assert.equal(first.rows[1], null);
  const second = await read();
  assert.equal(second.rows[1].model, 'b');
  assert.deepEqual(requested, [2, 1]);
});

test('Delta packing saves space without losing gaps, zeros or large changes',()=>{
  const {pack,unpack}=fixture().weatherCache;
  const time=Array.from({length:360},(_,i)=>1800000000+i*3600);
  const series=time.map((_,i)=>i===8 ? 28000 : i===9 ? -28000 : i%5 ? (i-180)/100 : null);
  const entry={key:'series',at:10,row:{hourly:{time,series,zero:time.map(()=>0)}}};
  const stored=pack(entry);
  assert(stored.arrays.series.delta.byteLength<time.length*2);
  assert.equal(stored.arrays.zero.delta.byteLength,time.length);
  assert.equal(JSON.stringify(unpack(structuredClone(stored))),JSON.stringify(entry));
});

test('Custom download boundaries survive detail changes without moving the forecast grid',()=>{
  const a=fixture(), box=viewport(a,lapland,32), p=['Trip','Test',...lapland];
  const plans=[-1,0,1].map(detail=>a.areaPlan(p,20,a.modelAtlas.best,box,detail));
  for (const plan of plans) {
    assert.deepEqual([...plan.bounds],box);
    assert.deepEqual(plan.points,plans[0].points);
    assert.ok(plan.tiles.length<=121);
    for (const [i,j] of [[0,1],[0,3],[2,1],[2,3]])
      assert.ok(plan.tiles.some(({x,y,z})=>Math.floor(box[i]*2**z)===x && Math.floor(box[j]*2**z)===y));
  }
  assert.ok(plans[2].metres<plans[1].metres && plans[1].metres<plans[0].metres);
  for (const invalid of [[0,0,0,0],[.5,.4,.49,.42],[.5,NaN,.501,.42],viewport(a,lapland,102)])
    assert.equal(a.areaPlan(p,20,a.modelAtlas.best,invalid),null);
  assert.equal(a.areaPlan(p,20,a.get('meteoswiss_icon_ch1'),box),null);
});
