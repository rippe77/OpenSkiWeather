'use strict';
// Check one coordinate for all spatially eligible models when the picker opens.
// This is deliberately separate from map fetches: panning should never probe the catalogue.
const modelChooser = (() => {
  const picker = $('modelsDialog'),
    best = modelAtlas.best;
  const center = () => {
    const p = glReady ? gl.getCenter() : map.getCenter();
    return [p.lat, ((p.lng + 540) % 360) - 180];
  };
  const cache = new Map();
  let ready = false,
    pending,
    noticeTimer;
  const scopedKey = 'luode-weather-model';
  // Keep a deliberate model choice. For a new Japanese destination, default
  // to the local MSM forecast until the user picks a different model.
  let manual = false, autoJapan = false;
  function set(m) {
    currentModel = m;
    if (!manual) setPreference(null);
  }
  function setPreference(m) {
    if (!offlineMode)
      try {
        if (m) sessionStorage.setItem(scopedKey, m.id);
        else sessionStorage.removeItem(scopedKey);
      } catch {}
  }
  function say(message) {
    const el = $('modelNotice');
    clearTimeout(noticeTimer);
    el.textContent = message;
    el.hidden = false;
    noticeTimer = setTimeout(() => (el.hidden = true), 6200);
  }
  function sync() {
    if (!ready) return;
    const m = currentModel,
      loc = offlineMode ? place.slice(2, 4) : center();
    const km = modelAtlas.spacing(m, loc);
    $('modelName').textContent = m.name;
    $('modelSize').textContent = (m === best ? '≈ ' : '') + fmt(km, 1) + ' km';
    $('modelName').title = m.agency + ' · ' + m.region;
    $('modelButton').title = offlineMode
      ? 'Saved model'
      : m.name + ' · ' + m.agency + ' · Choose weather model';
    $('historyModel').textContent = $('weekModel').textContent = m.name;
    $('weekModel').disabled = offlineMode;
    $('modelButton').disabled = offlineMode;
    $('modelHint').textContent = offlineMode ? 'Saved model' : autoJapan ? 'Weather model · Auto' : 'Weather model';
    const last = days.at(-1);
    $('modelThrough').textContent =
      last && point && m !== best
        ? 'Until ' +
          clock(last.end, point.timezone, {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          })
        : '';
    $('modelThrough').hidden = !(last && m !== best && !pastMap);
    const compact = $('miniModel');
    compact.textContent = m.name;
    compact.setAttribute('aria-label', 'Model · ' + m.name);
    compact.title = m.name;
    $('modelTitle').textContent = smallScreen.matches ? 'Weather model · ' + m.name : 'Weather model';
    compact.hidden = offlineMode || smallScreen.matches;
    if (m !== best && m.domain && !offlineMode) {
      const [w, t, e, s] = box();
      const edge = [
        [w, t],
        [w, s],
        [e, t],
        [e, s],
      ].some((p) => !m.covers(coords(...p)));
      $('modelEdge').hidden = !edge;
    } else $('modelEdge').hidden = true;
  }
  function invalidate(next) {
    if (next === currentModel) return false;
    stop();
    stopPastPlay();
    closeInspection();
    clearTimeout(reloadTimer);
    cancelGrid();
    pointSeq++;
    pointRequest?.abort();
    levelSeq++;
    levelRequest?.abort();
    historyRequest?.abort();
    historyRequest = null;
    historyData = null;
    historyDay = null;
    grid = point = null;
    gridAt = pointAt = 0;
    gridNote = pointNote = missingNote = '';
    days = [];
    levels = [];
    levelKey = levelPlace = levelNote = '';
    set(next);
    if (pastMap) {
      pastMap.model = next;
      pastMap.grid = null;
      pastMap.originalKey = null;
      paintPastTime();
    }
    clearSurface();
    sync();
    return true;
  }
  function checkPlace(p) {
    if (!ready || offlineMode) return false;
    const loc = p.slice(2, 4);
    if (!currentModel.covers(loc)) manual = false;
    if (!manual && !pastMap) {
      const wasAuto = autoJapan;
      autoJapan = jmaData.covers(...loc);
      if (autoJapan) return invalidate(modelAtlas.byId.get('jma_msm'));
      if (wasAuto) return invalidate(best);
    }
    if (currentModel.covers(loc)) return false;
    say(currentModel.name + ' does not cover this point. Switched to Best Match.');
    return invalidate(best);
  }
  function moved() {
    if (!ready || offlineMode) return;
    if (!manual && !autoJapan && !pastMap && jmaData.covers(...center()) && jmaData.covers(place[2], place[3])) {
      autoJapan = true;
      if (invalidate(modelAtlas.byId.get('jma_msm'))) loadPoint();
    } else if (autoJapan && !jmaData.covers(...center())) {
      autoJapan = false;
      invalidate(best);
      loadPoint();
      if (!$('historyPanel').hidden) loadHistory();
    } else if (!currentModel.covers(center())) {
      manual = false;
      say('Outside ' + currentModel.name + ' coverage. Switched to Best Match.');
      invalidate(best);
      loadPoint();
      if (!$('historyPanel').hidden) loadHistory();
    }
    sync();
  }
  function choose(m, loc) {
    picker.close();
    const selectedDate = historyDay?.key;
    manual = true;
    autoJapan = false;
    setPreference(m);
    if (!invalidate(m)) {
      sync();
      return;
    }
    if (!m.covers(place.slice(2, 4))) {
      updatePlace(['Map centre', 'Selected terrain', ...loc], false);
      say('Forecast point moved to the map centre for ' + m.name + '.');
    } else {
      loadPoint();
      if (!$('historyPanel').hidden) loadHistory(selectedDate);
    }
    loadGrid();
    if (smallScreen.matches && $('historyPanel').hidden) setPane('layers', false);
  }
  function context() {
    const historic = historyMode(pastMap) || !$('historyPanel').hidden;
    const onPoint = !$('historyPanel').hidden || !$('week').hidden;
    const period = pastMap?.forecast ? pastMap : !$('week').hidden && days.length ? weekSelection() : null;
    const loc = onPoint ? place.slice(2, 4) : center();
    const image = !historic && typeof imageryMap !== 'undefined' && imageryMap.products[layer];
    const mapMetric = image ? image.metric : layer;
    const key = period?.metric || pastMap?.metric || (historic ? historyMetric : mapMetric);
    const fields = historic
      ? ['temperature_2m', 'precipitation', 'snowfall', 'wind_gusts_10m']
      : [
          'temperature_2m',
          'wind_speed_10m',
          'wind_gusts_10m',
          'snowfall',
          'snow_depth',
          'precipitation',
          'freezing_level_height',
          'rain',
          'showers',
        ];
    const aliases = { fresh: 'snowfall', future: 'snowfall', cloudBase: 'dew_point_2m', rainSnow: 'rain' };
    const metric = historic || period ? periodFields[key] :
      snowInputs[key]?.[0] || aliases[key] || defs[key]?.[2] || 'temperature_2m';
    if (!fields.includes(metric)) fields.push(metric);
    const label = period ? periodLabel(key, period) : historic ? pastMetrics[key][0] :
      defs[key]?.[2] ? defs[key][0] : 'Temperature';
    const stamp = historic ? hour : stampTime();
    let start = stamp,
      end = stamp;
    if (period) {
      ({start, end} = forecastSpan(period, key));
    } else if (historic) {
      const scope = pastMap || historyData;
      const day = pastMap ? !pastMap.all && pastMap.days[pastMap.index] : historyDay;
      const hours = (day ? [day] : scope?.days.slice(-(pastMap?.length || historyLength)))?.flatMap(
        (d) => d.hours,
      );
      const shift = metric === 'temperature_2m' ? 0 : 3600;
      start = hours?.length ? hours[0].t + shift : hour - 86400;
      end = hours?.length ? hours.at(-1).t + shift : hour - 3600;
    } else if (snowInputs[key]) start -= 71 * 3600;
    else if (key === 'fresh') start -= (periods.fresh - 1) * 3600;
    else if (key === 'future') {
      start += 3600;
      end += periods.future * 3600;
    }
    const interval = period ? forecastPeriodTitle(period) : historic
      ? 'History · ' +
        (pastMap
          ? pastMap.all
            ? pastMap.length + ' days'
            : pastMap.days[pastMap.index].date
          : historyDay?.date || historyLength + ' days')
      : offset
        ? (offset > 0 ? '+' : '') + offset + ' h'
        : 'Now';
    const title = (image ? 'Point forecast · ' : '') + label + (!historic && periods[key] ? ' ' + periods[key] + ' h' : '') + ' · ' + interval;
    return { onPoint, historic, image, key, loc, metric, fields, title, start, end, stamp };
  }
  function probe(rows, ctx, signal) {
    const { loc, fields, historic } = ctx;
    const q = new URLSearchParams({
      latitude: loc[0].toFixed(4),
      longitude: loc[1].toFixed(4),
      hourly: fields.join(','),
      past_hours: historic ? 768 : 96,
      forecast_hours: historic ? 1 : 169,
      models: rows.map((m) => m.id).join(','),
      timeformat: 'unixtime',
      wind_speed_unit: 'ms',
    });
    return apiMonitor.fetchJSON(
      'https://api.open-meteo.com/v1/forecast?' + q,
      signal,
      {
        label: historic ? 'History availability' : 'Model availability',
        points: 1,
        models: rows.length,
        fields: fields.length,
        days: historic ? 33 : 12,
      },
      (data) => {
        const h = data.hourly;
        if (!h?.time?.length) throw Error('Missing model data');
        const found = new Map();
        for (const m of rows) {
          const arr = (k) => h[k + '_' + m.id] || [];
          const temp = arr('temperature_2m');
          const last = temp.findLastIndex(Number.isFinite);
          const now = Math.round((hour - h.time[0]) / 3600);
          if (last < 0 || (!historic && !Number.isFinite(temp[now]))) continue;
          const available = {};
          for (const field of fields) available[field] = Uint8Array.from(arr(field), Number.isFinite);
          found.set(m.id, { start: h.time[0], end: h.time[last], available });
        }
        if (!found.size) throw Error('No current models');
        return found;
      },
    );
  }
  function rank(m, row, ctx) {
    const { start, end, metric, key, historic, stamp } = ctx;
    const due = !!row && row.end >= end;
    function complete(field, from = start, to = end) {
      const bits = row?.available[field],
        i = Math.round((from - row.start) / 3600),
        j = Math.round((to - row.start) / 3600);
      return bits && i >= 0 && j >= i && j < bits.length && bits.subarray(i, j + 1).every(Boolean);
    }
    const supports =
      due &&
      complete(metric) &&
      (!snowInputs[key] || snowInputs[key].every(field => complete(field))) &&
      (key !== 'cloudBase' || complete('temperature_2m')) &&
      (historic ||
        key !== 'rainSnow' ||
        (complete('showers') && complete('snow_depth', stamp - 3600, stamp - 3600)));
    // Prefer a complete time window first. Provider priorities break ties
    // inside very similar reference grids, without claiming verified skill.
    return {
      m,
      row,
      due,
      supports,
      score:
        m === best ? 999 : (supports ? 150 : due ? 75 : 0) + (m.domain ? 16 : 0) + m.priority - m.km * 0.9,
    };
  }
  function tag(t, s, cls) {
    const node = document.createElement(t);
    node.textContent = s;
    if (cls) node.className = cls;
    return node;
  }
  function render(rows, ctx, info, status) {
    const list = $('modelList');
    list.replaceChildren();
    const { loc, title, historic } = ctx;
    const valid = rows.filter((m) => (info ? info.has(m.id) : m === best));
    const ranked = valid.map((m) => rank(m, info?.get(m.id), ctx)).sort((a, b) => b.score - a.score);
    $('modelStatus').textContent = status;
    $('modelContext').textContent =
      (loc[0] < 0 ? fmt(-loc[0], 2) + '°S' : fmt(loc[0], 2) + '°N') +
      '  ' +
      fmt(Math.abs(loc[1]), 2) +
      '°' +
      (loc[1] < 0 ? 'W' : 'E') +
      ' · ' +
      title;
    let first = true;
    for (const { m, row, due, supports } of ranked) {
      const active = currentModel === m;
      const article = tag('article', '', 'model-row' + (active ? ' selected' : ''));
      const btn = tag('button', '', 'model-pick');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(active));
      btn.setAttribute('aria-label', m.name);
      const body = tag('span', '', 'model-desc');
      const main = tag('span', '', 'model-main');
      main.append(tag('strong', m.name));
      const top = first && m !== best && supports && m.domain;
      if (m === best || top) main.append(tag('em', m === best ? 'Auto' : 'Local pick'));
      if (m !== best) first = false;
      body.append(main, tag('small', m.agency));
      const detail = tag('span', '', 'model-res');
      const hours = row ? Math.max(0, Math.floor((row.end - hour) / 3600)) : m.hours;
      detail.append(
        tag('strong', m === best ? 'Variable' : fmt(m.km, 1) + ' km'),
        tag(
          'small',
          historic
            ? supports
              ? 'Full period'
              : row
                ? 'Gaps'
                : 'History'
            : hours >= 167
              ? '7 days'
              : hours + ' h left',
        ),
      );
      if (row && !supports)
        body.append(
          tag(
            'small',
            historic
              ? 'Incomplete history'
              : !due
                ? 'Ends before selected period'
                : ctx.image ? 'Point value unavailable' : 'Layer unavailable for this period',
            'field-gap',
          ),
        );
      if (!m.covers(place.slice(2, 4)))
        body.append(tag('small', 'Moves forecast point to map centre', 'field-gap'));
      const mark = tag('span', active ? '✓' : '', 'model-radio');
      btn.append(mark, body, detail);
      btn.onclick = () => choose(m, loc);
      const about = tag('button', '', 'model-info');
      about.innerHTML = icon('info');
      about.setAttribute('aria-label', 'About ' + m.name);
      about.setAttribute('aria-expanded', 'false');
      const detailText = tag('div', '', 'model-description');
      detailText.hidden = true;
      detailText.append(tag('strong', m.region), tag('p', m.summary));
      if (row) {
        const when = clock(row.end, point?.timezone || 'UTC', {
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit',
          timeZoneName: 'short',
        });
        if (!historic)
          detailText.append(
            tag(
              'p',
              hours >= 167
                ? 'Covers the full seven-day forecast.'
                : 'Forecast available through ' + when + '.',
            ),
          );
        const labels = {
          wind_speed_10m: 'Wind',
          wind_gusts_10m: 'Gusts',
          snowfall: 'Snowfall',
          snow_depth: 'Snow depth',
          precipitation: 'Precipitation',
          freezing_level_height: 'Freezing level',
        };
        const yes = [],
          no = [];
        for (const [k, l] of Object.entries(labels))
          if (row.available[k]) {
            const bits = row.available[k],
              i = Math.max(0, Math.round(((historic ? ctx.start : hour) - row.start) / 3600));
            (bits.subarray(i).some(Boolean) ? yes : no).push(l);
          }
        detailText.append(tag('p', yes.join(' · '), 'has-fields'));
        if (no.length) detailText.append(tag('p', 'Unavailable · ' + no.join(' · '), 'field-gap'));
      }
      about.onclick = () => {
        detailText.hidden = !detailText.hidden;
        about.setAttribute('aria-expanded', String(!detailText.hidden));
        if (!detailText.hidden) detailText.scrollIntoView({ block: 'nearest' });
      };
      article.append(btn, about, detailText);
      list.append(article);
    }
  }
  async function open(force = false) {
    imageryMap.pause();
    if (offlineMode) return;
    stop();
    stopPastPlay();
    const ctx = context(),
      { loc, onPoint, fields } = ctx;
    const view = center();
    const choices = modelAtlas.at(loc).filter((m) => !onPoint || m.covers(view));
    if (onPoint && ctx.historic && !historyData) ctx.title = pastMetrics[ctx.key][0] + ' · Recent history';
    const key = [
      ...loc.map((v) => v.toFixed(4)),
      fields.join(','),
      choices.map((m) => m.id).join(','),
      hour,
    ].join('/');
    const saved = cache.get(key);
    if (!picker.open) picker.showModal();
    $('modelList').scrollTop = 0;
    $('modelRetry').hidden = true;
    $('modelLocation').textContent = onPoint ? 'Forecast point & map centre' : 'Map centre';
    pending?.abort();
    if (!force && saved && Date.now() - saved.at < 20 * 60000) {
      render(choices, ctx, saved.info, 'Checked recently · ' + saved.info.size + ' available');
      return;
    }
    const ctl = (pending = new AbortController());
    const timeout = setTimeout(() => ctl.abort(), 16000);
    render(choices, ctx, null, 'Checking models at this location…');
    try {
      const info = await probe(choices, ctx, ctl.signal);
      if (pending !== ctl || !picker.open) return;
      cache.set(key, { at: Date.now(), info });
      if (cache.size > 32) cache.delete(cache.keys().next().value);
      render(choices, ctx, info, info.size + ' available · Checked with Open-Meteo');
    } catch {
      if (pending !== ctl || !picker.open) return;
      render(
        choices,
        ctx,
        saved?.info,
        saved
          ? 'Using last check · Refresh failed'
          : 'Could not verify coverage. Retry or use automatic selection.',
      );
      $('modelRetry').hidden = false;
    } finally {
      clearTimeout(timeout);
      if (pending === ctl) pending = null;
    }
  }
  function setup(sharedModel) {
    ready = true;
    smallScreen.addEventListener('change', sync);
    for (const id of ['modelButton', 'miniModel', 'historyModel', 'weekModel']) $(id).onclick = () => open();
    $('modelRetry').onclick = () => open(true);
    $('closeModels').onclick = () => picker.close();
    picker.addEventListener('close', () => {
      pending?.abort();
      pending = null;
    });
    if (!offlineMode)
      try {
        const prior = modelAtlas.byId.get(sharedModel ?? sessionStorage.getItem(scopedKey));
        if (prior?.covers(center()) && prior.covers(place.slice(2, 4))) {
          manual = true;
          set(prior);
        }
      } catch {}
    sync();
  }
  return {
    setup,
    say,
    sync,
    moved,
    checkPlace,
    restore: (id) => {
      set(modelAtlas.byId.get(id) || best);
      sync();
    },
  };
})();
