'use strict';
// Normalized observations use UTC seconds and SI units. Missing values never
// become zero. Fetch long histories only after the user picks a station.
const observations = (() => {
  const { get, iso, day, inBox } = localNet;
  const now = () => Date.now() / 1000;
  const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? NaN : +v);
  const celsius = (v) => (num(v) - 32) / 1.8;
  const utc = (v) => Date.parse(v) / 1000;
  const metrics = {
    temp: ['Temperature', '°C'],
    wind: ['Wind', 'm/s'],
    gust: ['Gust', 'm/s'],
    depth: ['Snow depth', 'cm'],
    swe: ['Water equivalent', 'mm'],
    fresh: ['New snow · 24 h', 'cm'],
  };
  function distance([a, b], p) {
    const rad = Math.PI / 180,
      u = Math.sin(((p.lat - a) * rad) / 2),
      v = Math.sin(((p.lon - b) * rad) / 2);
    return (
      12742 * Math.asin(Math.min(1, Math.sqrt(u * u + Math.cos(a * rad) * Math.cos(p.lat * rad) * v * v)))
    );
  }
  function nearby(ll, rows, n = 12) {
    return rows
      .map((p) => ({ ...p, km: distance(ll, p) }))
      .filter((p) => p.km < 220)
      .sort((a, b) => a.km - b.km)
      .slice(0, n);
  }
  function clean(rows) {
    const result = new Map();
    for (const r of rows) {
      if (!Number.isFinite(r.t) || r.t < now() - 3600 * 99 || r.t > now() + 300) continue;
      const row = result.get(r.t) || { t: r.t };
      for (const k in metrics) {
        const v = num(r[k]);
        if (
          !Number.isFinite(v) ||
          (k !== 'temp' && v < 0) ||
          (k === 'temp' && Math.abs(v) > 100) ||
          (['wind', 'gust'].includes(k) && v > 150) ||
          v >= 9999
        )
          continue;
        row[k] = v;
      }
      if (Object.keys(row).length > 1) result.set(r.t, row);
    }
    return [...result.values()].sort((a, b) => a.t - b.t);
  }
  const station = (p, rows) => ({ ...p, rows: clean(rows) });
  const settled = async (tasks) =>
    (await Promise.allSettled(tasks)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  async function limited(items, fn, limit = 3) {
    const out = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(items.length, limit) }, async () => {
        while (next < items.length) {
          const i = next++;
          try {
            out[i] = await fn(items[i]);
          } catch {}
        }
      }),
    );
    return out.filter(Boolean);
  }
  function networks(cc, [lat, lon]) {
    if (cc === 'NZ') return ['AU__ASOS', 'NF__ASOS'];
    if (cc === 'CL' || cc === 'AR') return ['CL__ASOS', 'AR__ASOS'];
    if (cc === 'CA')
      return [
        'CA_' +
          (lon < -129 && lat > 59
            ? 'YT'
            : lon < -117
              ? 'BC'
              : lon < -110
                ? 'AB'
                : lon < -95
                  ? 'SK'
                  : lon < -76
                    ? 'ON'
                    : 'QC') +
          '_ASOS',
      ];
    if (cc === 'US')
      return [
        (lat > 53
          ? 'AK'
          : lon < -119 && lat > 45
            ? 'WA'
            : lon < -117
              ? 'CA'
              : lon < -114
                ? 'NV'
                : lon < -109 && lat < 42
                  ? 'UT'
                  : lat > 44
                    ? 'MT'
                    : lat > 41
                      ? 'WY'
                      : lon < -102
                        ? 'CO'
                        : lon < -74
                          ? 'NY'
                          : 'VT') + '_ASOS',
      ];
    if (cc === 'GB') return ['GB__ASOS'];
    return /^[A-Z]{2}$/.test(cc) ? [cc + '__ASOS'] : [];
  }
  const iem = 'https://mesonet.agron.iastate.edu/';
  async function airports(network) {
    const r = await get(iem + 'api/1/currents.json?network=' + network, 'IEM', 600);
    return r.data
      .filter((x) => x.lat != null && x.lon != null)
      .map((x) =>
        station(
          {
            id: x.station,
            network,
            localDate: x.local_date,
            name: x.name + ' · ' + x.station,
            lat: +x.lat,
            lon: +x.lon,
            source: 'IEM · airport',
            type: 'iem',
          },
          [
            {
              t: utc(x.utc_valid),
              temp: celsius(x.tmpf),
              wind: num(x.sknt) * 0.514444,
              gust: num(x.gust) * 0.514444,
            },
          ],
        ),
      );
  }
  async function airportHistory(p, hours) {
    // IEM partitions daily reports by station-local date, including across UTC midnight.
    const today = utc(p.localDate + 'T00:00:00Z');
    const days = Array.from({ length: Math.ceil(hours / 24) + 1 }, (_, i) => day(today - i * 86400));
    const data = await limited(
      days,
      (date) =>
        get(
          iem +
            'api/1/obhistory.json?station=' +
            encodeURIComponent(p.id) +
            '&network=' +
            p.network +
            '&date=' +
            date,
          'IEM',
          1800,
        ),
      2,
    );
    return data.flatMap((d) =>
      d.data.map((r) => ({
        t: utc(r.utc_valid),
        temp: celsius(r.tmpf),
        wind: num(r.sknt) * 0.514444,
        gust: num(r.gust) * 0.514444,
      })),
    );
  }
  async function finland([lat, lon], id) {
    const query = id
      ? 'fmisid=' + id
      : 'bbox=' +
        [Math.floor(lon) - 2, Math.floor(lat) - 1, Math.ceil(lon) + 2, Math.ceil(lat) + 1].join(',');
    const start = iso(Math.floor(now() / 600) * 600 - (id ? 73 * 3600 : 1800));
    const xml = await get(
      'https://opendata.fmi.fi/wfs?service=WFS&version=2.0.0&request=getFeature&storedquery_id=fmi::observations::weather::timevaluepair&' +
        query +
        '&parameters=ws_10min,wg_10min,snow_aws,t2m&timestep=' +
        (id ? 60 : 10) +
        '&starttime=' +
        start,
      'FMI',
      600,
      'xml',
    );
    const doc = new DOMParser().parseFromString(xml, 'application/xml'),
      rows = new Map();
    const tags = (node, name) => node.getElementsByTagNameNS('*', name);
    const txt = (node, name) => tags(node, name)[0]?.textContent?.trim();
    for (const obs of tags(doc, 'PointTimeSeriesObservation')) {
      const match = tags(obs, 'Location')[0]
        ?.getAttribute('gml:id')
        ?.match(/fmisid-(\d+)-pos-(\w+)/);
      if (!match) continue;
      const [, number, field] = match,
        [lat, lon] = (txt(obs, 'pos') || '').split(/\s+/).map(Number);
      const key = { ws_10min: 'wind', wg_10min: 'gust', snow_aws: 'depth', t2m: 'temp' }[field];
      if (!rows.has(number))
        rows.set(number, {
          id: number,
          lat,
          lon,
          name: txt(tags(obs, 'Location')[0], 'name') || 'FMI ' + number,
          source: 'FMI',
          type: 'fi',
          rows: [],
        });
      for (const tv of tags(obs, 'MeasurementTVP')) {
        const v = num(txt(tv, 'value'));
        rows.get(number).rows.push({ t: utc(txt(tv, 'time')), [key]: key === 'depth' && v === -1 ? 0 : v });
      }
    }
    return [...rows.values()].map((s) => station(s, s.rows));
  }
  async function sweden(id) {
    const groups = new Map();
    await settled(
      [
        [4, 'wind'],
        [21, 'gust'],
        [1, 'temp'],
      ].map(async ([number, key]) => {
        const q = id ? 'station/' + id + '/period/latest-months' : 'station-set/all/period/latest-hour';
        const r = await get(
          'https://opendata-download-metobs.smhi.se/api/version/latest/parameter/' +
            number +
            '/' +
            q +
            '/data.json',
          'SMHI',
          1800,
        );
        for (const a of id ? [{ ...r.station, value: r.value }] : r.station) {
          if (!groups.has(a.key))
            groups.set(a.key, {
              id: a.key,
              name: a.name,
              lat: a.latitude,
              lon: a.longitude,
              elevation: a.height,
              type: 'se',
              source: 'SMHI',
              rows: [],
            });
          for (const v of a.value || [])
            if (v.date / 1000 > now() - 74 * 3600 && v.quality !== 'R')
              groups.get(a.key).rows.push({ t: v.date / 1000, [key]: v.value });
        }
      }),
    );
    return [...groups.values()].map((s) => station(s, s.rows));
  }
  const jp = 'https://www.jma.go.jp/bosai/amedas/';
  const jst = (t) =>
    iso(t + 32400)
      .slice(0, 13)
      .replace(/[-:]/g, '')
      .replace('T', '_');
  function japanRow(t, x) {
    const v = (k) => (x[k]?.[1] === 0 ? num(x[k][0]) : NaN);
    return { t, temp: v('temp'), wind: v('wind'), depth: v('snow'), fresh: v('snow24h') };
  }
  async function japan() {
    const [names, time] = await Promise.all([
      get(jp + 'const/amedastable.json', 'JMA', 86400),
      get(jp + 'data/latest_time.txt', 'JMA', 300, 'xml'),
    ]);
    let t = Math.floor(utc(time.trim()) / 3600) * 3600,
      values;
    const url = () => jp + 'data/map/' + jst(t).replace('_', '') + '0000.json';
    try {
      values = await get(url(), 'JMA', 1800);
    } catch {
      t -= 3600;
      values = await get(url(), 'JMA', 1800);
    }
    return Object.entries(values).flatMap(([id, x]) => {
      const a = names[id];
      if (!a) return [];
      return station(
        {
          id,
          name: a.enName || id,
          lat: a.lat[0] + a.lat[1] / 60,
          lon: a.lon[0] + a.lon[1] / 60,
          elevation: a.alt,
          source: 'JMA · AMeDAS',
          type: 'jp',
        },
        [japanRow(t, x)],
      );
    });
  }
  async function japanHistory(id, hours) {
    const slots = Array.from({ length: Math.ceil(hours / 3) + 1 }, (_, i) =>
      jst((Math.floor(now() / 10800) - i) * 10800),
    );
    const replies = await limited(
      slots,
      (slot) => get(jp + 'data/point/' + id + '/' + slot + '.json', 'JMA', 900),
      2,
    );
    return replies.flatMap((r) =>
      Object.entries(r).map(([time, x]) =>
        japanRow(utc(time.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6+09:00')), x),
      ),
    );
  }
  const canada = 'https://weather.prod.avalanche.ca/stations';
  async function canadian(ll) {
    const stations = await get(canada, 'Avalanche Canada', 86400);
    const close = nearby(
      ll,
      stations.map((a) => ({
        id: a.stationId,
        name: a.name,
        lat: a.latitude,
        lon: a.longitude,
        elevation: a.elevation,
        type: 'ca',
        source: 'Avalanche Canada · ' + a.source,
      })),
      8,
    );
    return limited(close, async (s) =>
      station(
        s,
        (await get(canada + '/' + s.id + '/measurements', 'Avalanche Canada', 1800)).map((a) => ({
          t: utc(a.measurementDateTime),
          temp: a.airTempAvg,
          depth: a.snowHeight,
          swe: a.snowWaterEquivalent,
          wind: num(a.windSpeedAvg) / 3.6,
          gust: num(a.windSpeedGust) / 3.6,
        })),
      ),
    );
  }
  async function directory(file, ll, source, type, n) {
    const data = await get(file, source, 86400);
    return nearby(
      ll,
      data.map(([id, name, lat, lon, elevation, offset]) => ({
        id,
        name,
        lat,
        lon,
        elevation,
        offset,
        source,
        type,
      })),
      n,
    );
  }
  async function usa(ll) {
    const list = await directory('snotel.json', ll, 'USDA · SNOTEL', 'us', 14);
    if (!list.length) return [];
    const query =
      'stationTriplets=' +
      list.map((p) => p.id).join(',') +
      '&elements=SNWD,WTEQ,TOBS&duration=HOURLY&beginDate=' +
      day(now() - 4 * 86400) +
      '&endDate=' +
      day(now() + 86400);
    const data = await get(
      'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?' + query,
      'USDA',
      1800,
    );
    return data.flatMap((a) => {
      const p = list.find((s) => s.id === a.stationTriplet);
      if (!p) return [];
      return station(
        p,
        a.data.flatMap((el) =>
          el.values.map((r) => {
            const t = utc(r.date.replace(' ', 'T') + 'Z') - p.offset * 3600;
            switch (el.stationElement.elementCode) {
              case 'SNWD':
                return { t, depth: num(r.value) * 2.54 };
              case 'WTEQ':
                return { t, swe: num(r.value) * 25.4 };
              case 'TOBS':
                return { t, temp: celsius(r.value) };
              default:
                return { t };
            }
          }),
        ),
      );
    });
  }
  const atRoot = 'https://dataset.api.hub.geosphere.at/v1/';
  async function austria(ll, id) {
    const path = '/tawes-v1-10min';
    const meta = await get(atRoot + 'station/current' + path + '/metadata', 'GeoSphere', 86400);
    const close = id ? meta.stations.filter((x) => x.id === id) : nearby(ll, meta.stations, 15);
    const query = '?parameters=FF,FFX,TL,SCHNEE&station_ids=' + close.map((a) => a.id).join(',');
    const t = Math.floor(now() / 600) * 600;
    const r = await get(
      atRoot +
        'station/' +
        (id ? 'historical' : 'current') +
        path +
        query +
        (id ? '&start=' + iso(t - 73 * 3600).slice(0, 16) + '&end=' + iso(t).slice(0, 16) : ''),
      'GeoSphere',
      600,
    );
    return r.features.flatMap((f) => {
      const s = close.find((a) => a.id === f.properties.station),
        p = f.properties.parameters;
      if (!s) return [];
      return station(
        { ...s, elevation: s.altitude, type: 'at', source: 'GeoSphere Austria' },
        r.timestamps.map((time, i) => ({
          t: utc(time),
          wind: p.FF?.data[i],
          gust: p.FFX?.data[i],
          temp: p.TL?.data[i],
          depth: p.SCHNEE?.data[i],
        })),
      );
    });
  }
  async function swissStation(p, history = false) {
    const url =
      'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/' +
      p.id +
      '/ogd-smn_' +
      p.id +
      '_t_' +
      (history ? 'recent' : 'now') +
      '.csv';
    const data = await get(url, 'MeteoSwiss', history ? 900 : 600, 'xml');
    const [head, ...rows] = (data.slice(0, data.indexOf('\n')) + '\n' + data.slice(-110000))
      .trim()
      .split(/\r?\n/);
    const fields = head.split(';');
    return station(
      p,
      rows.map((line) => {
        const f = line.split(';'),
          v = (k) => num(f[fields.indexOf(k)]);
        return {
          t: utc(f[1]?.replace(/^(..)\.(..)\.(....) (..:..)$/, '$3-$2-$1T$4Z')),
          temp: v('tre200s0'),
          wind: v('fkl010z0'),
          gust: v('fkl010z1'),
          depth: v('htoauts0'),
        };
      }),
    );
  }
  async function swiss(ll) {
    return limited(await directory('swiss-stations.json', ll, 'MeteoSwiss', 'ch', 7), (p) => swissStation(p));
  }
  async function swedishSnow(ll) {
    const list = await directory('sweden-snow.json', ll, 'SMHI · daily', 'seDepth', 6);
    return limited(list, async (p) => {
      const r = await get(
        'https://opendata-download-metobs.smhi.se/api/version/latest/parameter/8/station/' +
          p.id +
          '/period/latest-months/data.json',
        'SMHI',
        3600,
      );
      return station(
        p,
        r.value
          .filter((v) => v.quality !== 'R')
          .map((v) => ({ t: v.date / 1000, depth: num(v.value) * 100 })),
      );
    });
  }
  async function snowyHydro() {
    const year = new Date().getUTCFullYear();
    const data = await get(
      'https://www.snowyhydro.com.au/wp-content/themes/snowyhydro/inc/getData.php?yearA=' +
        year +
        '&yearB=' +
        (year - 1),
      'Snowy Hydro',
      3600,
    );
    const series = {};
    for (const y of [year, year - 1]) {
      for (const row of data[y]?.snowyhydro?.level || []) {
        for (const s of [row.snow].flat()) {
          if (!s || s['-quality'] === 'B' || !Number.isFinite(num(s['#text']))) continue;
          const name = s['-name'];
          if (!['Spencers Creek', 'Deep Creek', 'Three Mile Dam'].includes(name)) continue;
          const years = (series[name] ??= {});
          (years[y] ??= []).push({ t: utc(row['-date'] + 'T00:00Z'), y: num(s['#text']) });
        }
      }
    }
    return series;
  }
  async function stations(cc, ll) {
    const fn = { US: usa, CA: canadian, FI: finland, JP: japan, SE: () => sweden(), AT: austria, CH: swiss }[
      cc
    ];
    const tasks = networks(cc, ll).map(airports);
    if (fn) tasks.unshift(fn(ll));
    if (cc === 'SE') tasks.push(swedishSnow(ll));
    const rows = await settled(tasks);
    const fresh = rows.filter((s) => s.rows.at(-1)?.t >= now() - (s.type === 'seDepth' ? 36 : 6) * 3600);
    return nearby(ll, fresh, 24);
  }
  async function historyFor(p, hours) {
    let extra = [];
    if (p.type === 'iem') extra = await airportHistory(p, hours);
    if (p.type === 'fi') extra = (await finland([], p.id))[0]?.rows;
    if (p.type === 'se') extra = (await sweden(p.id))[0]?.rows;
    if (p.type === 'at') extra = (await austria([], p.id))[0]?.rows;
    if (p.type === 'ch') extra = (await swissStation(p, true)).rows;
    if (p.type === 'jp') extra = await japanHistory(p.id, hours);
    return clean([...(extra || []), ...p.rows]);
  }
  async function next(cc, [lat, lon]) {
    const a = lat.toFixed(3),
      b = lon.toFixed(3),
      start = now() - 900;
    if (['NO', 'SE', 'FI', 'DK'].includes(cc)) {
      try {
        const d = await get(
          'https://api.met.no/weatherapi/nowcast/2.0/complete?lat=' + a + '&lon=' + b,
          'MET Norway',
          300,
        );
        const rows = d.properties.timeseries.map((r) => ({
          t: utc(r.time),
          v: r.data.instant.details.precipitation_rate,
          gust: r.data.instant.details.wind_speed_of_gust,
        }));
        if (
          d.properties.meta.radar_coverage === 'ok' &&
          rows.some((r) => r.t > now() && Number.isFinite(r.v))
        )
          return {
            rows,
            step: 5,
            title: 'MET Norway · radar',
            unit: 'mm/h',
            note: 'Radar nowcast · up to 2 hours. The plotted rate is instantaneous.',
          };
      } catch {}
    }
    if (cc === 'AT') {
      try {
        const d = await get(
          atRoot +
            'timeseries/forecast/nowcast-v1-15min-1km?lat_lon=' +
            a +
            ',' +
            b +
            '&parameters=ff,fx,rr,pt,t2m',
          'GeoSphere',
          600,
        );
        const p = d.features[0].properties.parameters;
        const rows = d.timestamps
          .map((time, i) => ({ t: utc(time), v: p.rr.data[i], gust: p.fx.data[i] }))
          .filter((r) => r.t > start && r.t <= now() + 10800);
        if (rows.some((r) => r.t > now() && Number.isFinite(r.v)))
          return {
            rows,
            step: 15,
            title: 'GeoSphere · INCA',
            unit: 'mm / 15 min',
            note: 'Austria · 1 km nowcast. Total precipitation per interval.',
          };
      } catch {}
    }
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=' +
      a +
      '&longitude=' +
      b +
      '&minutely_15=precipitation,wind_gusts_10m&forecast_minutely_15=13&timeformat=unixtime&wind_speed_unit=ms';
    const d = (await get(url, 'Weather', 600, 'json', { fields: 2, label: 'Next 3 hours' })).minutely_15;
    return {
      rows: d.time.map((t, i) => ({ t, v: d.precipitation[i], gust: d.wind_gusts_10m[i] })),
      step: 15,
      title: 'Open-Meteo · forecast',
      unit: 'mm / 15 min',
      note: 'Model precipitation per interval. Values may be interpolated from hourly forecasts. No direct radar nowcast available here.',
    };
  }
  const vars = { temp: 'temperature_2m', wind: 'wind_speed_10m', gust: 'wind_gusts_10m' };
  function scores(rows, hourly, models, key) {
    const times = new Map();
    for (const r of rows) {
      if (!Number.isFinite(r[key])) continue;
      const t = Math.round(r.t / 3600) * 3600,
        prev = times.get(t);
      if (!prev || Math.abs(t - r.t) < Math.abs(t - prev.t)) times.set(t, r);
    }
    const series = models
      .map((id) => ({ id, values: hourly[vars[key] + '_previous_day1_' + id] }))
      .filter((m) => m.values?.some(Number.isFinite));
    const err = series.map((m) => ({ id: m.id, mae: 0, n: 0 }));
    hourly.time.forEach((t, i) => {
      const sample = times.get(t);
      if (!sample || !series.every((m) => Number.isFinite(m.values[i]))) return;
      err.forEach((e, j) => {
        e.mae += Math.abs(sample[key] - series[j].values[i]);
        e.n++;
      });
    });
    return err
      .filter((e) => e.n >= 3)
      .map((e) => ({ ...e, mae: e.mae / e.n }))
      .sort((a, b) => a.mae - b.mae);
  }
  async function compare(p, rows, key) {
    const regional = modelAtlas
      .at([p.lat, p.lon])
      .find((m) =>
        [
          'metno_nordic',
          'jma_msm',
          'icon_d2',
          'gfs_hrrr',
          'meteoswiss_icon_ch1',
          'meteofrance_arome_france',
        ].includes(m.id),
      );
    const models = ['ecmwf_ifs025', 'gfs_global'];
    if (regional) models.push(regional.id);
    const request = async (ids) => {
      const url =
        'https://previous-runs-api.open-meteo.com/v1/forecast?latitude=' +
        p.lat.toFixed(4) +
        '&longitude=' +
        p.lon.toFixed(4) +
        '&hourly=' +
        Object.values(vars)
          .map((v) => v + '_previous_day1')
          .join(',') +
        '&models=' +
        ids.join(',') +
        '&past_days=4&forecast_days=1&timeformat=unixtime&wind_speed_unit=ms';
      const h = (
        await get(url, 'Weather', 3600, 'json', {
          models: ids.length,
          fields: 3,
          days: 5,
          label: 'Station · previous runs',
        })
      ).hourly;
      return scores(rows, h, ids, key);
    };
    try {
      return await request(models);
    } catch (e) {
      if (!regional || /429/.test(e.message)) throw e;
      return request(models.slice(0, 2));
    }
  }
  return { metrics, stations, snowyHydro, historyFor, next, compare, scores, clean, distance, networks };
})();
