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
  ]);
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
  // An unchanged run can be late. Bound the extension to one hour beyond
  // its expected replacement, including when a feed stops advancing.
  function since(id, now) {
    const r = record(id), start = ready(r, now);
    if (start && now - start < 14 * hour && now < r.available + grace + r.interval + hour) return start;
    return Math.max(start, now - hour + 1);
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
  function check(model) {
    const id = model.id;
    if (!domains.has(id) || document.hidden || !navigator.onLine) return;
    if (pending.has(id)) return pending.get(id);
    const prior = record(id), now = Date.now();
    if (retry.get(id) > now || (prior && nextCheck(prior) > now)) return;
    const url = 'https://api.open-meteo.com/data/' + domains.get(id) + '/static/meta.json';
    const task = apiMonitor.fetchJSON(url, AbortSignal.timeout(3000),
      { label: model.name + ' · Model run', provider: 'Open-Meteo metadata', format: 'response' },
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
  function status(model) {
    const id = model.id, now = Date.now(), r = record(id);
    const stamp = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const fallback = model.name + ' · Forecast 1 h';
    if (!domains.has(id)) return fallback;
    if (pending.has(id)) return model.name + ' · Checking model run…';
    const again = retry.get(id);
    if (!r) return fallback + (again ? '\nRetry ' + stamp(again) : '');
    if (r.available + grace > now) return model.name + ' · New run after ' + stamp(r.available + grace);
    const run = now >= r.available + grace + r.interval + hour ? fallback :
      model.name + ' · Run ' + stamp(r.init);
    return run + (again ? '\nRetry ' : '\nNext check ') + stamp(again || nextCheck(r));
  }
  return { check, since, status, release: id => ready(record(id), Date.now()) };
})();
