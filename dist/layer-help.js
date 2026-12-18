'use strict';
const layerHelp = (() => {
  const tips = {
    wind: 'Wind speed 10 m above ground. The moving trails show where the air is going. The point forecast gives the direction it comes from.',
    gust: 'Peak wind speed 10 m above ground during the preceding hour. Gusts can be much stronger than the sustained wind.',
    temp: 'Air temperature 2 m above the local ground. Nearby summits and valleys can have very different temperatures.',
    precip: 'Rain, showers and snow combined as liquid water during the preceding hour. One millimetre equals one litre per square metre.',
    visibility: 'Estimated horizontal viewing distance near the ground in fog or precipitation. A featureless snow surface can still make it hard to see.',
    freeze: 'Altitude above sea level where the modelled air temperature reaches 0 °C. Snow can fall below this height.',
    clouds: 'Percentage of sky covered by clouds at any height. Layers can overlap, so their individual percentages do not add up.',
    low: 'Share of the sky covered by low clouds. A low cloud deck can obscure ridges and lifts.',
    midCloud: 'Share of the sky covered by middle-level clouds, which can soften shadows on snow.',
    high: 'Share of the sky covered by high clouds, including thin ice clouds.',
    cloudBase: 'Estimated height above the ground where rising air would start forming clouds. Calculated from temperature and dew point.',
    sun: 'Minutes of direct sunshine during the preceding hour. Local mountain shadows may be missing.',
    fresh: 'Total new snowfall over the period ending at the chosen hour. Settling, wind and melt can change the depth on the ground.',
    future: 'Total new snowfall over the period starting at the chosen hour. Only periods with a complete forecast can be selected.',
    snow: 'New snow during the preceding hour, in centimetres. Actual depth depends on snow density and wind.',
    depth: 'Estimated total snow on the ground, including older snow. A model grid cell can cover several slopes.',
    snowline: 'Estimated altitude above sea level where falling precipitation changes between rain and snow. Snow cover on the ground can extend lower.',
    wet: 'Temperature air can reach through evaporation at the current humidity. It can help explain why snow falls in air warmer than 0 °C.',
    rainSnow: 'Rain and showers during the preceding hour where the model showed snow on the ground one hour earlier.',
    slope: 'Steepness of the terrain from elevation data. Shading starts at 30°. Short, steep sections can be missed at this resolution.',
    aspect: 'Compass direction a slope faces downhill. Shading is shown on slopes of at least 5°.',
    contours: 'Elevation lines and fixed northwest lighting reveal ridges in bright snow. Every fifth line is darker. Spacing changes with zoom. The shading does not track the sun.',
    sunlight: 'Blue marks shadows cast by terrain within 5 km. Sunlit areas stay transparent. A lighter tint covers the map at night. Clouds, trees and buildings are excluded. Check the point readout for gaps.',
    exposure: 'Hours of direct sun from midnight to the selected time or over the full local day. The map checks terrain within 5 km every 15 minutes under clear skies. Clouds, trees and buildings can reduce actual sunshine. A dash means missing terrain.',
    sinceThaw: 'Snowfall since the last hour above 0 °C in the preceding 72 hours. If there was no thaw, this is the 72-hour snowfall. Air temperature is a proxy for melt.',
    freshRain: 'Rain and showers within 24 hours after a snowy hour. Both must occur in the selected 72 hours. Each rainy hour counts once.',
    cycles: 'Number of times the air went above 0 °C and subsequently below 0 °C during the preceding 72 hours. Zero alone does not count. Snow temperature may differ.',
    drift: 'Hours in the last 72 with wind above 10 m/s, air at or below 0 °C and snow in the same or previous 23 hours without a later thaw. A weather indicator only. Actual transport and slope safety are unknown.',
    jmaRadar: 'Japanese weather radar and short-term precipitation estimates. Over land the 250 m product extends up to 30 minutes ahead.',
    jmaRain: 'Rain and melted snow over the previous hour. JMA analyses and short forecasts use a 1 km grid.',
    jmaSnow: 'Estimated snowfall over 3, 6 or 24 hours ending at the time shown in Japan. The colours represent ranges.',
    jmaDepth: 'Estimated depth of snow on the ground in Japan. The colour at a point gives a range for a 5 km cell.',
    radar: 'RainViewer combines ground radars. Stronger echoes often indicate heavier precipitation. Shaded gaps are outside nominal radar coverage. Zoom out to follow a front.',
    satellite: 'Infrared images show clouds day and night. Colder areas often indicate higher clouds. Snow, cold ground and low clouds can look alike. Zoom out to see the whole system.',
  };
  const historyTips = {
    temp: 'Average air temperature for the selected local day or date range.',
    low: 'Lowest hourly temperature during the selected day or date range.',
    high: 'Highest hourly temperature during the selected day or date range.',
    gust: 'Strongest wind gust during the selected day or date range.',
    precip: 'Total precipitation as liquid water, including melted snow. Days follow the time zone of the original forecast point.',
    snow: 'Total new snowfall for the selected local day or date range. Settling and melt affect the depth on the ground.',
  };
  const tip = $('mapHelp');
  let anchor, pinned, timer;
  function hide() {
    clearTimeout(timer);
    tip.hidden = true;
    anchor = pinned = null;
  }
  function show(el, stick) {
    if (!el.isConnected) return;
    if (stick && pinned === el) return hide();
    hide();
    anchor = el;
    if (stick) pinned = el;
    const { heading, help, reason } = el.dataset;
    tip.children[0].textContent = heading;
    tip.children[1].textContent = help;
    tip.children[2].textContent = reason || '';
    tip.hidden = false;
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const right = r.right + 12, left = r.left - w - 12;
    const side = right + w < innerWidth - 8 ? right : left > 8 ? left : null;
    const x = side ?? Math.max(8, Math.min(innerWidth - w - 8, r.left));
    const y = side != null ? (r.top + r.bottom - h) / 2 :
      r.top > h + 12 ? r.top - h - 8 : r.bottom + 8;
    tip.style.left = x + 'px';
    tip.style.top = Math.max(8, Math.min(innerHeight - h - 8, y)) + 'px';
  }
  function bind(node, heading, help, reason = '', trigger = node) {
    node.dataset.heading = heading;
    node.dataset.help = help;
    node.dataset.reason = reason;
    node.setAttribute('aria-description', (help + ' ' + reason).trim());
    if (node !== trigger) trigger.setAttribute('aria-description', node.getAttribute('aria-description'));
    node.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse' && !pinned) {
        clearTimeout(timer);
        timer = setTimeout(() => show(node), 350);
      }
    });
    node.addEventListener('pointerleave', () => { if (!pinned) hide(); });
    node.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) show(node); });
    node.addEventListener('focusout', () => { if (anchor === node) hide(); });
    trigger.addEventListener('click', () => show(node, true));
  }
  function attach(row, id, past = false) {
    const name = (past ? pastMetrics : defs)[id][0];
    attachHelp(row, name, (past ? historyTips : tips)[id], layerSupport.reason(id));
  }
  function attachHelp(row, name, help, message = '') {
    const info = document.createElement('button');
    info.type = 'button';
    info.className = 'layer-info';
    info.innerHTML = icon('info');
    info.setAttribute('aria-label', 'About ' + name);
    for (const button of row.children) {
      button.disabled = !!message;
      button.setAttribute('aria-description', (help + ' ' + message).trim());
    }
    if (message) {
      row.classList.add('not-available');
      row.querySelector('.add-layer')?.replaceChildren();
      row.addEventListener('click', (e) => { if (!info.contains(e.target)) show(row, true); });
    }
    row.insertBefore(info, row.querySelector('.add-layer'));
    bind(row, name, help, message, info);
  }
  function pointTip(node, id, description, unavailable = false) {
    node.tabIndex = 0;
    node.classList.add('explained');
    node.setAttribute('role','button');
    // The summary contains a live numeric value. Let its children provide
    // the accessible name so changes to that value are announced too.
    if (!node.querySelector('strong')) node.setAttribute('aria-label', description || defs[id][0]);
    bind(node, description || defs[id][0], tips[id], unavailable ? 'No model value at this point and hour.' : '');
    node.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        node.click();
      }
    };
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !tip.hidden) {
      e.stopPropagation();
      hide();
    }
  }, true);
  document.addEventListener('pointerdown', (e) => { if (!anchor?.contains(e.target)) hide(); }, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  function setup() {
    for (const [el, id, title] of [['fresh','fresh','Past 24h snowfall'],['nextSnow','future','Next 24h snowfall']])
      pointTip($(el).parentElement, id, title);
    const controls = {
      basemap: 'Choose a background map. Local maps appear near their coverage. Leaving it restores your last global map. Satellite is reference photography. Live shows recent weather imagery.',
      opacity: 'Blend the active layer with the map beneath it.',
      gridMin: 'Find the lowest model sample in this map view.',
      gridMax: 'Find the highest model sample in this map view.',
      gridDots: 'Show where the model was sampled. Interpolated colours between samples are estimates.',
      heightTab: 'Compare the forecast at three elevations above sea level at this point.',
      historyRainKey: historyTips.precip, historySnowKey: historyTips.snow,
      jmaTab: 'Local radar, precipitation and snow maps for Japan.',
      liveTab: 'Regional radar, satellite and snow maps, nearby stations, short forecasts and avalanche bulletins.',
    };
    for (const [id, label] of Object.entries(controls)) $(id).title = label;
  }
  return { setup, attach, attachHelp, pointTip, tips, hide };
})();
