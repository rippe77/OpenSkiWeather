'use strict';
// An older cached HTML document can request the current entry point
// without its new dependencies. Recover once, retaining the requested view.
(() => {
  const url = new URL(location.href);
  if (typeof forecastPeriodValue === 'undefined' || !document.getElementById('weekLayer') ||
      typeof drawWeatherChart === 'undefined' || !document.getElementById('weekCursor') ||
      typeof gpsTracker === 'undefined' || typeof mapCompass === 'undefined' || !document.getElementById('gpsWake') ||
      typeof featureInfo === 'undefined' || !document.getElementById('outdoorEnglish') || typeof skiData === 'undefined' || !skiData.minZoom ||
      typeof outdoorMap === 'undefined' || !document.getElementById('outdoorControls') || typeof liveCache === 'undefined' || typeof mapTools === 'undefined' || !document.getElementById('measure') || typeof livePanel === 'undefined' || typeof liveData === 'undefined' || typeof imageryMap === 'undefined' ||
      typeof layerSupport === 'undefined' || typeof layerHelp === 'undefined' ||
      typeof pointAnalysis === 'undefined' || typeof sunOverlay === 'undefined' ||
      typeof terrainCoverage === 'undefined' || typeof terrainData === 'undefined' || typeof terrainCache === 'undefined' || typeof deviceStore === 'undefined' ||
      typeof areaLocal === 'undefined' || !document.getElementById('areaLocalMaps') || typeof topoMaps === 'undefined' || typeof photoTiles === 'undefined' || !document.getElementById('localBasemaps') || typeof scenes === 'undefined' || typeof sentinel === 'undefined' ||
      typeof sceneCache === 'undefined' || !document.getElementById('sceneWinter') ||
      !sunOverlay.pointTile || !document.getElementById('readElevation') || !document.getElementById('readDem') ||
      typeof analysisQueue === 'undefined' || typeof deviceSpeed === 'undefined' || typeof modelRuns === 'undefined' ||
      !document.getElementById('perfDrag') || !document.getElementById('apiModelRun') ||
      !document.getElementById('analysisDialog') || typeof mapLink === 'undefined' || !document.getElementById('shareDialog') ||
      !document.getElementById('liveTab') || !document.getElementById('buildInfo') ||
      !document.getElementById('phoneTime') || !document.getElementById('terrainTab') || !document.getElementById('routeOpen')) {
    if (navigator.onLine && !url.searchParams.has('offline') && !url.searchParams.has('reloadShell')) {
      url.searchParams.set('reloadShell', '68');
      location.replace(url.href);
    } else {
      const label = document.getElementById('source');
      if (label) label.textContent = 'Map files unavailable. Reconnect and reload the page.';
    }
    throw Error('Incomplete map files');
  }
  if (url.searchParams.has('reloadShell')) {
    url.searchParams.delete('reloadShell');
    history.replaceState(null, '', url);
  }
})();
function results(list, note) {
  const el = $('results');
  el.replaceChildren();
  el.hidden = false;
  if (note) {
    const e = document.createElement('p');
    e.textContent = note;
    el.append(e);
  }
  for (const p of list) {
    let b = document.createElement('button'),
      s = document.createElement('small');
    b.type = 'button';
    b.textContent = p[0];
    s.textContent = p[1];
    b.append(s);
    b.onclick = () => {
      clearTimeout(searchTimer);
      searchSeq++;
      $('query').value = '';
      updatePlace(p);
      $('query').blur();
    };
    el.append(b);
  }
}
const query = $('query');
function matches(s) {
  s = s.toLowerCase();
  return presets.filter((p) => (p[0] + ' ' + p[1]).toLowerCase().includes(s));
}
function latlng(s) {
  let m = s.match(/^\s*([-+]?\d+(?:\.\d+)?)\s*[,;]\s*([-+]?\d+(?:\.\d+)?)\s*$/);
  return m && Math.abs(+m[1]) <= 85 && Math.abs(+m[2]) <= 180
    ? ['Map point', 'Coordinates', +m[1], +m[2]]
    : null;
}
let searchTimer,
  searchSeq = 0;
async function search(s) {
  const seq = ++searchSeq,
    c = latlng(s);
  if (c) {
    results([c], 'Coordinates');
    return;
  }
  if (s.length < 2) {
    results(matches(s), 'Mountain destinations');
    return;
  }
  const found = matches(s);
  results(found, 'Searching places…');
  try {
    const data = await apiMonitor.fetchJSON(
      'https://geocoding-api.open-meteo.com/v1/search?count=8&language=en&name=' + encodeURIComponent(s),
      AbortSignal.timeout(9000),
      { label: 'Place lookup', provider: 'Search' },
      (data) => {
        if (!data || (data.results && !Array.isArray(data.results))) throw Error('Invalid search response');
        return data;
      },
    );
    if (seq !== searchSeq) return;
    const hits = (data.results || []).map((p) => [
      p.name,
      [p.admin1, p.country].filter(Boolean).join(' · '),
      p.latitude,
      p.longitude,
    ]);
    results(
      [...found, ...hits],
      hits.length || found.length
        ? 'Select a location'
        : 'No places found. Try a nearby town or latitude, longitude.',
    );
  } catch {
    if (seq === searchSeq)
      results(found, 'Global search unavailable. Choose a destination or enter coordinates.');
  }
}
query.onfocus = () => {
  if (!query.value) results(presets, 'Mountain destinations');
};
query.oninput = () => {
  searchSeq++;
  clearTimeout(searchTimer);
  const v = query.value.trim();
  searchTimer = setTimeout(() => search(v), 270);
};
$('searchform').onsubmit = (e) => {
  e.preventDefault();
  clearTimeout(searchTimer);
  let s = query.value.trim(),
    p = latlng(s);
  if (p) {
    searchSeq++;
    query.value = '';
    updatePlace(p);
  } else search(s);
};
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.search')) {
    searchSeq++;
    clearTimeout(searchTimer);
    $('results').hidden = true;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (document.querySelector('dialog[open]')) return;
    if (!$('apiPanel').hidden) return apiMonitor.toggle(false);
    searchSeq++;
    clearTimeout(searchTimer);
    $('results').hidden = true;
    query.blur();
  }
});
$('results').addEventListener('focusout', (e) => {
  if (e.relatedTarget && !e.relatedTarget.closest('.search')) $('results').hidden = true;
});
function icon(name) {
  return '<svg class="ico" aria-hidden="true"><use href="vendor/icons.svg#' + name + '"></use></svg>';
}
document.querySelectorAll('[data-icon]').forEach((e) => (e.outerHTML = icon(e.dataset.icon)));
const groups = {
  sky: [
    'wind',
    'gust',
    'temp',
    'precip',
    'visibility',
    'freeze',
    'clouds',
    'low',
    'midCloud',
    'high',
    'cloudBase',
    'sun',
  ],
  snow: ['future', 'fresh', 'snow', 'depth', 'snowline', 'freeze', 'wet', 'rainSnow',
    'sinceThaw', 'freshRain', 'cycles', 'drift'],
  outdoor: [],
  terrain: ['contours', 'slope', 'aspect', 'sunlight', 'exposure'],
  live: [
    ...Object.keys(jmaData.products),
    ...Object.keys(localMaps.products).filter(k=>localMaps.products[k].region),
    'radar', 'satellite', 'snowCover', 'imerg',
  ],
};
const icons = {
  wind: 'wind',
  gust: 'gauge',
  temp: 'thermometer',
  precip: 'cloud-rain',
  visibility: 'eye',
  freeze: 'mountain-snow',
  clouds: 'cloud',
  low: 'cloud-fog',
  midCloud: 'cloudy',
  high: 'cloud',
  cloudBase: 'cloud-fog',
  sun: 'sun',
  fresh: 'snowflake',
  future: 'calendar-days',
  snow: 'cloud-snow',
  depth: 'ruler',
  snowline: 'mountain-snow',
  wet: 'droplets',
  rainSnow: 'cloud-rain',
  contours: 'layers',
  slope: 'mountain',
  aspect: 'compass',
  sunlight: 'sunrise',
  exposure: 'sun',
  sinceThaw: 'snowflake',
  freshRain: 'cloud-rain',
  cycles: 'refresh-cw',
  drift: 'wind',
};
const notes = {
  fresh: 'Accumulation ending at the selected hour.',
  future: 'Accumulation after the selected hour.',
  snowline: 'Height above sea level where the model provides a snow line.',
  cloudBase: 'Estimated condensation level above ground.',
  wet: 'Air temperature adjusted for evaporative cooling.',
  rainSnow: 'Rain and showers where the previous hour had snow cover.',
  contours: 'Fixed NW lighting · Every fifth line is darker.',
  slope: 'Terrain shaded from 30° in five-degree bands.',
  aspect: 'Downhill direction on slopes of 5° or more.',
  sunlight: 'Blue marks mountain shadows. Sunlit slopes stay clear.',
  exposure: 'Direct sun under clear skies · Local day in 15-minute steps.',
  sinceThaw: 'Last 72 h · Snow since air last rose above 0 °C.',
  freshRain: 'Last 72 h · Rain within 24 h of snowfall.',
  cycles: 'Last 72 h · Above 0 °C then below 0 °C.',
  drift: 'Last 72 h · Wind above 10 m/s with recent cold snow.',
  sun: 'Minutes of sunshine in the preceding hour.',
};
for (const [id, p] of Object.entries(imageryMap.products)) {
  defs[id] = [p.name, p.unit, null];
  icons[id] = p.icon;
}
const active = new Set(['wind']);
let layer = 'wind',
  group = 'sky';
const opacity = Object.fromEntries(
  Object.keys(defs).map((id) => [
    id,
    groups.terrain.includes(id) ? 0.9 : id === 'wind' ? 0.4 : id === 'radar' ? 0.88 : id === 'satellite' ? 0.67 : imageryMap.products[id] ? 0.61 : 0.5,
  ]),
);
opacity.contours = 0.7;
opacity.sunlight = 0.4;
opacity.exposure = 0.65;
let fullExposureDay = false;
const solarLayer = id => id === 'sunlight' || id === 'exposure';
const weatherLayers = () => [...active].filter((id) => !groups.terrain.includes(id) && !imageryMap.products[id]);
const animationLayer = () =>
  !pastMap &&
  weatherLayers()
    .reverse()
    .find((id) => ['gust', 'wind', 'snow', 'precip'].includes(id));
const isTerrain = () => groups.terrain.includes(layer);
const layerLabel = (id) => defs[id][0] + (periods[id] ? ' · ' + periods[id] + 'h' : '');
const smallScreen = matchMedia('(max-width: 860px)');
function setPane(id, open) {
  const button = $(id + 'Toggle'),
    pane = $(id + 'Pane');
  if (smallScreen.matches && open) {
    const other = id === 'point' ? 'layers' : 'point';
    setPane(other, false);
    toggleWeek(false);
    toggleHistory(false);
  }
  pane.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  $('atlas').classList.toggle(id + '-open', open);
  $('smallLegend').hidden = !$('layersPane').hidden || (!pastMap && !active.size);
  if (open && (!inspection?.pinned || smallScreen.matches)) closeInspection();
}
function toggleWeek(open) {
  if (open) {
    stop();
    if (pastMap) exitPastMap();
    imageryMap.exit();
    toggleHistory(false);
    closeInspection();
    if (smallScreen.matches) {
      setPane('point', false);
      setPane('layers', false);
    }
  }
  $('weekToggle').setAttribute('aria-expanded', String(open));
  $('week').hidden = !open;
  if (open) {
    $('week').scrollTop = 0;
    weekHourly = false;
    weekScope = 'all';
    $('weekLayer').value = weekMetric;
    renderWeek();
    updateWeek();
  }
}
for (const id of ['layers', 'point']) {
  $(id + 'Toggle').onclick = () => setPane(id, $(id + 'Pane').hidden);
  $(id === 'layers' ? 'hideLayers' : 'hidePoint').onclick = () => setPane(id, false);
}
$('weekToggle').onclick = () => toggleWeek($('week').hidden);
$('closeWeek').onclick = () => {
  toggleWeek(false);
  $('weekToggle').focus();
};
$('retryPoint').onclick = () => loadPoint(true);
(() => {
  const { revision, built } = $('buildInfo').dataset;
  const check = $('checkBuild'), reload = $('reloadBuild'), status = $('buildStatus');
  $('aboutToggle').onclick = $('apiVersion').onclick = () => {
    $('about').showModal();
    $('about').scrollTop = 0;
    if (!check.hidden && !check.disabled) checkVersion();
  };
  if (!built) return; // The portable dist/ directory has no release metadata.

  const format = (stamp) => new Date(stamp).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit',
    minute: '2-digit', second: '2-digit', timeZoneName: 'short',
  });
  const label = (sha) => sha ? sha.slice(0, 12) : 'Local build';
  $('buildVersion').textContent = (revision ? 'Version ' : '') + label(revision);
  $('buildVersion').title = revision;
  $('buildTime').dateTime = built;
  $('buildTime').textContent = 'Built ' + format(built);
  $('buildTime').hidden = false;
  $('apiVersion').textContent = label(revision);
  $('apiVersion').hidden = false;
  if (offlineMode || !navigator.onLine) {
    status.textContent = 'Offline · Showing saved version';
    return;
  }
  reload.onclick = () => location.reload();
  check.hidden = false;
  check.onclick = checkVersion;
  async function checkVersion() {
    check.disabled = true;
    reload.hidden = true;
    status.textContent = 'Checking server…';
    try {
      const response = await fetch('./build.json', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw Error();
      const current = await response.json();
      if (typeof current.revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})?$/.test(current.revision) ||
          new Date(current.builtAt).toISOString() !== current.builtAt) throw Error();
      const matches = revision === current.revision && built === current.builtAt;
      status.textContent = matches ? 'Matches server version' :
        'Different version on server · ' + label(current.revision) + ' · Built ' + format(current.builtAt);
      reload.hidden = matches;
    } catch {
      status.textContent = 'Could not verify server version';
    } finally {
      check.disabled = false;
    }
  }
})();
$('closeAbout').onclick = () => $('about').close();
$('expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    document.body.classList.toggle('focus-mode');
  }
};
document.addEventListener('fullscreenchange', () => {
  $('expand').innerHTML = icon(document.fullscreenElement ? 'shrink' : 'expand');
  $('expand').setAttribute('aria-label', document.fullscreenElement ? 'Exit full screen' : 'Full screen');
});
if (!document.fullscreenEnabled) $('expand').hidden = true;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (pastMap && !inspection?.pinned && !smallScreen.matches && !query.value && !$('about').open)
      exitPastMap();
    toggleHistory(false);
    toggleWeek(false);
    if (smallScreen.matches) {
      setPane('layers', false);
      setPane('point', false);
    }
  }
});
function defaultPanes() {
  setPane('layers', !smallScreen.matches);
  setPane('point', !smallScreen.matches);
}
smallScreen.addEventListener('change', defaultPanes);
function renderLegend() {
  if (pastMap) return renderPastLegend();
  document.querySelector('.layer-settings').hidden = !active.size;
  $('smallLegend').hidden = !$('layersPane').hidden || !active.size;
  if (!active.size) return;
  const image = !!imageryMap.products[layer];
  const jma = !!jmaData.products[layer];
  if (!image) {
    const [name, unit, key, st, colors] = defs[layer],
      discrete = isTerrain() && layer !== 'exposure';
    const title = layer === 'exposure' && fullExposureDay ? 'Full day sun' : layerLabel(layer);
    $('legendName').textContent = title + (unit ? ' · ' + unit : '');
    $('ramp').style.background =
      'linear-gradient(90deg,' +
      colors
        .map((c, i) =>
          discrete
            ? c + ' ' + i * 100/colors.length + '% ' + (i + 1) * 100/colors.length + '%'
            : c + ' ' + ((st[i] - st[0]) / (st.at(-1) - st[0])) * 100 + '%',
        )
        .join(',') +
      ')';
    if (layer === 'sunlight') {
      $('ramp').style.background += ', repeating-conic-gradient(#4b605e 0 25%, #81928d 0 50%) 0 0 / 8px 8px';
    }
    const interval = layer === 'contours' && contourStep(offlinePack ? Math.max(offlinePack.area.z,Math.min(areaLevels.max(offlinePack),map.getZoom())) : relief?.scene?.z ??
      Math.min(terrainData.maxZoom, glReady ? Math.round(gl.getZoom() + 1) : map.getZoom()));
    const labels =
      layer === 'wind' || layer === 'gust'
        ? ['0', '10', '20', '30', '40+']
        : layer === 'slope'
          ? ['30°+', '35°+', '40°+', '45°+']
          : layer === 'contours' ? [interval + ' m', 'Bold ' + interval * 5 + ' m']
          : layer === 'sunlight' ? ['Shade', 'Sun']
          : layer === 'exposure' ? ['0', '3', '6', '9', '12+']
          : layer === 'aspect'
            ? ['N', 'E', 'S', 'W']
            : [fmt(st[0]), fmt((st[0] + st.at(-1)) / 2, 1), fmt(st.at(-1))];
    $('ticks').replaceChildren(
      ...labels.map((v) => {
        const e = document.createElement('span');
        e.textContent = v;
        return e;
      }),
    );
  }
  $('ticks').classList.toggle('jma-ticks', jma);
  $('periods').hidden = !periods[layer] && layer !== 'exposure';
  $('periods').replaceChildren();
  $('layerNote').textContent = notes[layer] || '';
  if (image) imageryMap.legend(layer);
  $('smallLegend').innerHTML =
    '<strong>' +
    $('legendName').textContent +
    '</strong><div class="ramp"></div><div class="ticks' + (jma ? ' jma-ticks' : '') + '">' +
    $('ticks').innerHTML +
    '</div>';
  $('smallLegend').querySelector('.ramp').style.background = $('ramp').style.background;
  $('opacity').value = opacity[layer] * 100;
  $('alpha').textContent = Math.round(opacity[layer] * 100) + '%';
  if (layer === 'exposure') {
    for (const fullDay of [false, true]) {
      const btn = document.createElement('button');
      btn.textContent = fullDay ? 'Full day' : 'To selected time';
      btn.setAttribute('aria-pressed', String(fullExposureDay === fullDay));
      btn.onclick = () => {
        fullExposureDay = fullDay;
        renderLegend();
        drawField();
        renderInspection();
      };
      $('periods').append(btn);
    }
  } else if (periods[layer]) {
    const choices = layerSupport.windows[layer];
    choices.forEach((h) => {
      const btn = document.createElement('button');
      btn.textContent = h + 'h';
      btn.disabled = !layerSupport.allowed(layer, h);
      btn.title = btn.disabled ? 'Incomplete snowfall data for this period' : 'Total snowfall over ' + h + ' hours';
      btn.setAttribute('aria-pressed', String(h === periods[layer]));
      btn.onclick = () => {
        periods[layer] = h;
        renderLayers();
        drawField();
        renderInspection();
      };
      $('periods').append(btn);
    });
  }
  $('motion').hidden = !animationLayer();
  $('motion').innerHTML = icon(motionOn ? 'pause' : 'play');
  $('motion').setAttribute('aria-label', motionOn ? 'Pause animation' : 'Resume animation');
  $('motion').title = $('motion').getAttribute('aria-label');
}
function syncLayerToggle(toggle, name, on) {
  toggle.className = 'add-layer';
  toggle.setAttribute('aria-pressed', String(on));
  toggle.innerHTML = icon(on ? 'check' : 'plus');
  toggle.title = (on ? 'Remove ' : 'Add ') + name + ' layer';
  toggle.setAttribute('aria-label', toggle.title);
}
function renderLayerGroups() {
  $('groups').hidden = Boolean(pastMap);
  $('outdoorControls').hidden = Boolean(pastMap) || group !== 'outdoor';
  $('skiControls').hidden = Boolean(pastMap) || group !== 'terrain';
  document
    .querySelectorAll('[data-group]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.group === group)));
}
function renderLayers() {
  if (pastMap) return renderPastLayers();
  $('sceneContours').setAttribute('aria-pressed', String(active.has('contours')));
  const scroll = $('layersPane').scrollTop;
  layerHelp.hide();
  livePanel.render();
  renderLayerGroups();
  $('count').textContent = active.size;
  $('layerRows').replaceChildren(
    ...groups[group].filter(id => group !== 'live' || localMaps.allowed(id)).map((id) => {
      const line = document.createElement('div'),
        select = document.createElement('button'),
        toggle = document.createElement('button');
      line.className = 'layer-row' + (id === layer && active.size ? ' current-layer' : '');
      select.innerHTML = icon(icons[id]) + layerLabel(id);
      const product = imageryMap.products[id];
      if (product) {
        line.classList.add('jma-row');
        const badge = document.createElement('span');
        badge.textContent = product.grid;
        select.append(badge);
        select.setAttribute('aria-label', product.name + ' · ' + product.grid);
      }
      select.setAttribute('aria-pressed', String(id === layer && active.has(id)));
      select.setAttribute('aria-label', select.getAttribute('aria-label') || layerLabel(id));
      select.onclick = () => {
        enableLayer(id, !active.has(id));
      };
      syncLayerToggle(toggle, product ? product.name : defs[id][0].toLowerCase(), active.has(id));
      toggle.onclick = () => {
        if (id === 'contours') return toggleContours();
        if (active.has(id)) {
          if (product) return imageryMap.exit({keepGroup: true});
          active.delete(id);
          if (layer === id) layer = [...active].at(-1) || 'wind';
          layersChanged({reuseGrid: solarLayer(id)});
        } else enableLayer(id);
      };
      line.append(select, toggle);
      layerHelp.attach(line, id);
      return line;
    }),
  );
  $('stack').replaceChildren(
    ...[...active].map((id) => {
      const chip = document.createElement('button');
      chip.title = 'Adjust ' + defs[id][0];
      chip.textContent = defs[id][0];
      chip.setAttribute('aria-pressed', String(id === layer));
      chip.onclick = () => {
        layer = id;
        livePanel.maps();
        group = Object.keys(groups).find((g) => groups[g].includes(id));
        renderLayers();
        drawField();
        renderInspection();
      };
      return chip;
    }),
  );
  $('stack').hidden = active.size < 2;
  renderLegend();
  $('layersPane').scrollTop = scroll;
}
function enableLayer(id, replace = false) {
  if (layerSupport.reason(id)) return;
  // Switching Live images preserves the forecast beneath them.
  const image = !!imageryMap.products[id];
  imageryMap.before(id);
  if (replace && !image && id !== 'contours') {
    // Contours remain a reference when switching the weather field.
    const previous = layer === 'contours' ? [...active].reverse().find(key => key !== 'contours') : layer;
    if (previous) active.delete(previous);
  }
  active.delete(id);
  active.add(id);
  layer = id;
  layersChanged({reuseGrid: image || id === 'contours' || (solarLayer(id) && !replace)});
}
// Keep the selected weather or live layer in focus while comparing scenes.
function toggleContours() {
  if (active.has('contours')) {
    active.delete('contours');
    if (layer === 'contours') layer = [...active].at(-1) || 'wind';
  } else {
    if (!active.size) layer = 'contours';
    active.add('contours');
  }
  layersChanged({reuseGrid:true});
}
$('sceneContours').onclick = toggleContours;
function layersChanged({reuseGrid = false} = {}) {
  if (typeof browseOffline !== 'undefined') browseOffline.remember();
  imageryMap.sync();
  renderLayers();
  syncTerrain();
  if (reuseGrid) drawField();
  else loadGrid();
  renderInspection();
}
$('opacity').oninput = (e) => {
  if (pastMap) {
    pastMap.alpha = +e.target.value / 100;
    $('alpha').textContent = e.target.value + '%';
    drawField();
    return;
  }
  opacity[layer] = +e.target.value / 100;
  $('alpha').textContent = e.target.value + '%';
  if (imageryMap.products[layer]) imageryMap.alpha();
  else if (layer === 'sunlight') $('sunCanvas').style.opacity = opacity[layer];
  else if (layer === 'exposure') $('exposureCanvas').style.opacity = opacity[layer];
  else if (isTerrain()) syncTerrain();
  else drawField();
};
$('motion').onclick = () => {
  motionOn = !motionOn;
  renderLegend();
  drawField();
};
reduce.addEventListener('change', () => {
  motionOn = !reduce.matches;
  renderLegend();
  drawField();
});
document.querySelectorAll('[data-group]').forEach(
  (b) =>
    (b.onclick = () => {
      group = b.dataset.group;
      livePanel.maps();
      renderLayers();
      $('layersPane').scrollTop = 0;
    }),
);
// Expire displayed values locally even when metadata checks are offline,
// the provider is throttling requests, or the tab has just been restored.
function expireForecasts() {
  if (offlineMode) return;
  const now = Date.now(), group = forecastGroup(), ll = place.slice(2, 4);
  const redraw = gridDetail.expire(now);
  const pos = inspection?.forecast && inspection.latlng.wrap();
  const expiredHover = pos && !weatherCache.displayable(group, inspection.at, now, [pos.lat, pos.lng]);
  if (expiredHover) Object.assign(inspection, { forecast: null, at: 0, saved: false, failed: true });
  if (levels.length && !weatherCache.displayable(group, levelsAt, now, ll)) {
    levels = [];
    levelNote = 'Elevation forecasts expired';
    renderLevels();
  }
  if (point && !weatherCache.displayable(group, pointAt, now, ll)) {
    point = null;
    pointAt = 0;
    pointNote = 'Point forecast unavailable';
    pointChanged();
  } else {
    if (redraw && (!pastMap || pastMap.forecast)) drawField();
    if (redraw || expiredHover) renderInspection();
  }
}
function refresh() {
  if (offlineMode) return refreshOffline();
  expireForecasts();
  const newHour = hourNow();
  if (hour !== newHour) {
    if (offset) offset -= (newHour - hour) / 3600;
    hour = newHour;
  }
  loadPoint();
  loadGrid();
  if (!$('historyPanel').hidden) loadHistory();
}
// A local wake-up handles the replication delay between ordinary refreshes.
// The metadata requests themselves run only when a relevant source is due.
const seenRuns = new Map();
async function checkActiveRun() {
  if (offlineMode || document.hidden) return;
  expireForecasts();
  if (!navigator.onLine || movingMap) return;
  const model = currentModel, selected = place;
  const idsAt = ll => model === modelAtlas.best ? modelRuns.sources(ll) : [model.id];
  const pointIds = idsAt(selected.slice(2, 4));
  const mapTimes = (!pastMap || pastMap.forecast) && gridAt ? gridDetail.sourceTimes() : new Map();
  const hover = !pastMap && inspection?.fields?.length && !inspection.pinned ? inspection : null;
  const pos = hover?.latlng.wrap();
  const hoverIds = pos ? idsAt([pos.lat, pos.lng]) : [];
  const ids = new Set([...pointIds, ...mapTimes.keys(), ...hoverIds]);
  await modelRuns.checkSources(ids);
  if (currentModel !== model || place !== selected || offlineMode || document.hidden || movingMap) return;
  const changed = new Map();
  for (const id of ids) {
    const key = model.id + '/' + id, release = modelRuns.release(id);
    if (!release || release === seenRuns.get(key)) continue;
    seenRuns.set(key, release);
    changed.set(id, release);
  }
  if (!changed.size) return;
  if (pointAt && pointIds.some(id => pointAt < changed.get(id))) loadPoint();
  if ((!pastMap || pastMap.forecast) && [...changed].some(([id, release]) => mapTimes.get(id) < release)) loadGrid();
  if (hover && hover === inspection && hoverIds.some(id => hover.at < changed.get(id))) refreshHover(hover);
}
setInterval(checkActiveRun, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopPastPlay();
    stop();
    particleLayer.update(null);
  } else if (hour !== hourNow() || !weatherCache.freshAt(forecastGroup(), pointAt, Date.now(), place.slice(2, 4))) refresh();
  else {
    checkActiveRun();
    drawField();
  }
});
window.addEventListener('online', refresh);
setInterval(() => {
  if (!document.hidden) refresh();
}, 30 * 60000);
function init() {
  for (const [text, href] of [
    ...bulletins,
    ...['AU','CL','CH','AT','SE','JP'].map(cc=>regionalBulletins.links[cc]),
    ['European avalanche services', 'https://www.avalanches.org/'],
    ['United States', 'https://avalanche.org/'],
  ]) {
    const a = document.createElement('a');
    a.textContent = text;
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    $('links').append(a);
  }
  defaultPanes();
  pointAnalysis.setup();
  setupInspection();
  mapTools.setup();
  outdoorMap.setup();
  scenes.setup();
  mapLink.setup();
  setupAreas();
  apiMonitor.setup();
  deviceSpeed.setup();
  gridDetail.setup();
  skiMap.setup(mapLink.skiSetting);
  layerHelp.setup();
  prepareBasemaps();
  livePanel.setup(()=>{
    refreshBasemaps();
    if ($('areas').open) showSize();
    outdoorMap.refresh();
  });
  imageryMap.setup();
  modelChooser.setup(mapLink.initial?.params.get('m'));
  $('basemap').value = 'mono';
  if (offlineMode) return startOffline();
  try {
    const saved = sentinel.basemap(sessionStorage.getItem('luode-basemap'));
    if (Object.hasOwn(bases, saved)) $('basemap').value = saved;
  } catch {}
  mapLink.restore();
  baseLayer(updateBasemaps());
  if (mapLink.initial) syncTerrain();
  skiMap.refresh();
  outdoorMap.refresh();
  imageryMap.sync();
  renderLayers();
  updatePlace(place, false);
  loadGrid();
  browseOffline.start();
  if (mapLink.initial?.camera) toggle3D(mapLink.initial.camera[1]);
}
init();
