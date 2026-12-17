'use strict';
// Open-Meteo's model update feed reports API availability separately from
// initialisation and conversion. Allow for replication across API servers.
// https://open-meteo.com/en/docs/model-updates
const modelRuns = (() => {
  const minute = 60000, hour = 60 * minute, grace = 10 * minute;
  // Forecast API names differ from the storage domains. Best Match blends
  // several domains and has no single release time. GFS uses its primary grid.
  const domains = new Map([
    ['metno_nordic', 'metno_nordic_pp'],
    ['meteoswiss_icon_ch1', 'meteoswiss_icon_ch1'],
    ['meteoswiss_icon_ch2', 'meteoswiss_icon_ch2'],
    ['geosphere_claef_austria', 'geosphere_claef_austria'],
    ['icon_d2', 'dwd_icon_d2_native'],
    ['meteofrance_arome_france_hd', 'meteofrance_arome_france_hd'],
    ['meteofrance_arome_france', 'meteofrance_arome_france0025'],
    ['italia_meteo_arpae_icon_2i', 'italia_meteo_arpae_icon_2i'],
    ['ukmo_uk_deterministic_2km', 'ukmo_uk_deterministic_2km'],
    ['dmi_harmonie_arome_europe', 'dmi_harmonie_arome_europe'],
    ['knmi_harmonie_arome_netherlands', 'knmi_harmonie_arome_netherlands'],
    ['knmi_harmonie_arome_europe', 'knmi_harmonie_arome_europe'],
    ['icon_eu', 'dwd_icon_eu_native'],
    ['jma_msm', 'jma_msm'],
    ['gem_hrdps_west', 'cmc_gem_hrdps_west'],
    ['gem_hrdps_continental', 'cmc_gem_hrdps'],
    ['ncep_rrfs_conus', 'ncep_rrfs_conus'],
    ['gfs_hrrr', 'ncep_hrrr_conus'],
    ['ecmwf_ifs', 'ecmwf_ifs'],
    ['icon_global', 'dwd_icon_global_native'],
    ['gfs_global', 'ncep_gfs013'],
    ['ukmo_global_deterministic_10km', 'ukmo_global_deterministic_10km'],
    ['gem_global', 'cmc_gem_gdps_15km'],
    ['ecmwf_ifs025', 'ecmwf_ifs025'],
    ['ecmwf_aifs025_single', 'ecmwf_aifs025_single'],
    // Supplemental sources of Best Match, outside the model picker.
    ['icon_d2_ruc', 'dwd_icon_d2_ruc_native'],
    ['arpege_europe', 'meteofrance_arpege_europe'],
    ['gfs025', 'ncep_gfs025'],
  ]);
  const extraNames = {icon_d2_ruc: 'ICON-D2 RUC', arpege_europe: 'ARPEGE Europe', gfs025: 'GFS 0.25°'};
  const name = id => modelAtlas.byId.get(id)?.name || extraNames[id];
  // Estimate possible hourly sources, not provenance for an individual value.
  // Follow the order of ForecastapiController.swift's best_match branches.
  // Region edges and upstream model availability can differ from our atlas.
  const ifs = ['ecmwf_ifs', 'ecmwf_ifs025'], gfs = ['gfs_global', 'gfs025'];
  const global = ['icon_global', ...gfs, 'ecmwf_ifs'];
  const d2 = ['icon_d2', 'icon_d2_ruc', 'icon_eu', 'icon_global'];
  function region(ll) {
    const [lat, lon] = ll;
    const has = id => modelAtlas.byId.get(id).covers(ll);
    if (lat >= 49.35 && lat < 53.79 && lon >= 2.19 && lon < 7.66 && has('knmi_harmonie_arome_netherlands'))
      return ['knmi_harmonie_arome_netherlands', ...d2, ...ifs];
    if (lat >= 54.9 && has('metno_nordic')) return ['metno_nordic', ...ifs];
    if (lat > 49 && lat < 61.5 && lon > -11 && lon < 2.5 && has('ukmo_uk_deterministic_2km'))
      return ['ukmo_uk_deterministic_2km', 'ukmo_global_deterministic_10km', ...ifs];
    if (has('icon_d2')) return [...d2, ...gfs, 'ecmwf_ifs'];
    if (lat >= 42.1 && lat < 51.32 && lon >= -6.18 && lon < 8.35 && has('meteofrance_arome_france_hd'))
      return ['meteofrance_arome_france_hd', 'meteofrance_arome_france', 'arpege_europe', ...global];
    if (lat >= 44 && lat < 66 && has('dmi_harmonie_arome_europe'))
      return ['dmi_harmonie_arome_europe', 'icon_eu', 'ecmwf_ifs025', ...global];
    if (has('gfs_hrrr')) return ['gfs_hrrr', 'ncep_rrfs_conus', 'icon_global', ...gfs];
    if (lat >= 27.4 && lat < 42.65 && lon >= 125 && lon < 145 && has('jma_msm'))
      return ['jma_msm', ...global];
    return has('icon_eu') ? ['icon_eu', ...global] : global;
  }
  // Memoize the projection tests at the precision of the forecast request.
  const regions = new Map();
  function sources(ll) {
    if (!ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1]) ||
        Math.abs(ll[0]) > 90 || Math.abs(ll[1]) > 180) return [];
    const key = ll.map(v => v.toFixed(4)).join(',');
    if (!regions.has(key)) {
      if (regions.size >= 4096) regions.delete(regions.keys().next().value);
      regions.set(key, region(key.split(',').map(Number)));
    }
    return regions.get(key);
  }
  const records = new Map(), pending = new Map();
  const key = id => 'luode-model-run-v1/' + id;
  function valid(r, now) {
    return r && [r.init, r.available, r.interval, r.checked, r.previous].every(Number.isSafeInteger) &&
      r.interval >= hour && r.interval <= 12 * hour && r.interval % hour === 0 &&
      r.init > 0 && r.init <= r.available && r.available - r.init < 24 * hour &&
      r.available <= r.checked && r.checked <= now && now - r.available < 24 * hour &&
      r.previous >= 0 && r.previous <= r.available;
  }
  function record(id) {
    if (!domains.has(id)) return;
    if (!records.has(id)) {
      let saved;
      try { saved = JSON.parse(localStorage.getItem(key(id))); } catch {}
      records.set(id, valid(saved, Date.now()) ? saved : null);
    }
    return records.get(id);
  }
  function ready(r, now) {
    if (!r) return 0;
    const start = r.available + grace;
    return start <= now ? start : r.previous;
  }
  // Two publication intervals from acquisition, even during a provider
  // outage. A blend can change as soon as its fastest source updates.
  function displayAge(id, ll) {
    if (id) return 2 * (record(id)?.interval ?? hour);
    const ids = sources(ll);
    let interval = ids.length ? Infinity : hour;
    for (const source of ids) interval = Math.min(interval, record(source)?.interval ?? hour);
    return 2 * interval;
  }
  // An unchanged run can be late. Bound the extension to one hour beyond
  // its expected replacement, including when a feed stops advancing.
  function since(id, now) {
    const r = record(id), start = ready(r, now);
    if (start && now - start < 14 * hour && now < r.available + grace + r.interval + hour)
      return Math.max(start, now - 2 * r.interval + 1);
    return Math.max(start, now - hour + 1);
  }
  function bestSince(ll, now) {
    const ids = sources(ll);
    // A missing feed limits reuse to an hour. A known newer release
    // still wins, even if another feed is temporarily unreachable.
    let cutoff = ids.length ? 0 : now - hour + 1;
    for (const id of ids) cutoff = Math.max(cutoff, since(id, now));
    return cutoff;
  }
  function nextCheck(r) {
    return Math.max(r.checked + grace, r.available + r.interval);
  }
  function parse(data, prior) {
    const { last_run_initialisation_time: init, last_run_availability_time: available,
      update_interval_seconds: interval } = data;
    if (![init, available, interval].every(Number.isSafeInteger)) throw Error('Invalid run metadata');
    const now = Date.now();
    const r = { init: init * 1000, available: available * 1000, interval: interval * 1000,
      checked: now, previous: 0 };
    if (!valid(r, now)) throw Error('Invalid run times');
    // A lagging replica cannot move the generation backwards. A repeat
    // of the same run must never renew the original availability time.
    if (prior && (r.init <= prior.init || r.available <= prior.available))
      return { ...prior, checked: now };
    r.previous = ready(prior, now);
    return r;
  }
  const retry = new Map();
  function check(model, points = []) {
    if (model.id !== 'best_match') return checkSource(model.id);
    return checkSources(new Set(points.flatMap(sources)));
  }
  function checkSources(ids) {
    const checks = [...ids].map(checkSource).filter(Boolean);
    if (checks.length) return Promise.all(checks);
  }
  function checkSource(id) {
    if (!domains.has(id) || document.hidden || !navigator.onLine) return;
    if (pending.has(id)) return pending.get(id);
    const prior = record(id), now = Date.now();
    if (retry.get(id) > now || (prior && nextCheck(prior) > now)) return;
    const url = 'https://api.open-meteo.com/data/' + domains.get(id) + '/static/meta.json';
    const task = apiMonitor.fetchJSON(url, AbortSignal.timeout(3000),
      { label: name(id) + ' · Model run', provider: 'Open-Meteo metadata', format: 'response' },
      async response => parse(await response.json(), prior)
    ).then(r => {
      records.set(id, r);
      retry.delete(id);
      try { localStorage.setItem(key(id), JSON.stringify(r)); } catch {}
    }).catch(() => {
      retry.set(id, Date.now() + Math.max(grace, apiMonitor.paused('Open-Meteo metadata') * 1000));
    }).finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  }
  function status(model, ll) {
    const id = model.id, now = Date.now(), r = record(id);
    const stamp = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const fallback = model.name + ' · Forecast 1 h';
    if (id === 'best_match' && ll) {
      const ids = sources(ll);
      if (!ids.length) return fallback;
      const checking = ids.some(id => pending.has(id));
      const cutoff = bestSince(ll, now);
      const info = checking ? 'Checking model runs…' :
        cutoff === now - hour + 1 ? '1 h fallback' : 'Refresh from ' + stamp(cutoff);
      return 'Best Match · ' + info + '\nPossible sources at selected point · ' + ids.map(name).join(', ');
    }
    if (!domains.has(id)) return fallback;
    if (pending.has(id)) return model.name + ' · Checking model run…';
    const again = retry.get(id);
    if (!r) return fallback + (again ? '\nRetry ' + stamp(again) : '');
    if (r.available + grace > now) return model.name + ' · New run after ' + stamp(r.available + grace);
    const run = now >= r.available + grace + r.interval + hour ? fallback :
      model.name + ' · Run ' + stamp(r.init);
    return run + (again ? '\nRetry ' : '\nNext check ') + stamp(again || nextCheck(r));
  }
  return { check, checkSources, since, bestSince, displayAge, sources, status,
    release: id => ready(record(id), Date.now()) };
})();
