'use strict';
const livePanel = (() => {
  const { center } = localNet,
    reports = regionalBulletins,
    obs = observations;
  const shortcut = ['maps', 'stations', 'nowcast', 'alerts'].find(
    (k) => k === new URLSearchParams(location.search).get('live'),
  );
  let mode = shortcut || 'maps',
    ready = false,
    signature = '',
    sequence = 0,
    delay,
    geo,
    dialogSequence = 0,
    stationKey = 'temp',
    picked = false;
  const panel = $('localPanel'),
    dialog = $('localDialog'),
    body = $('localBody'),
    marks = $('stationMarks');
  const names = new Intl.DisplayNames('en', { type: 'region' });
  const region = (cc) => (cc ? names.of(cc) : 'Worldwide');
  const position = (ll) => ll.map((v) => v.toFixed(3) + '°').join('  ');
  const now = () => Date.now() / 1000;
  const stamp = (t) =>
    clock(t, 'UTC', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }) + ' UTC';
  const clockOnly = (t) => clock(t, 'UTC', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const fmtData = (k, v) => val(v, obs.metrics[k][1], 1);
  function node(parent, tag, text, cls) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    parent.append(n);
    return n;
  }
  const note = (parent, text) => node(parent, 'p', text, 'local-note');
  const title = (parent, text) => node(parent, 'h3', text, 'local-heading');
  function button(parent, text, action, cls = 'local-action') {
    const b = node(parent, 'button', text, cls);
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  function link(parent, entry) {
    if (!entry || !/^https:\/\//.test(entry[1])) return;
    const a = node(parent, 'a', entry[0] + ' ↗', 'local-link');
    a.href = entry[1];
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  function open(text) {
    $('localTitle').textContent = text;
    body.replaceChildren();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    return ++dialogSequence;
  }
  function sources(cc) {
    open(region(cc) + ' · local services');
    regionalTools(body, cc);
    title(body, 'Avalanche & mountain conditions');
    link(body, reports.links[cc] || ['Avalanche services', 'https://www.avalanches.org/']);
    for (const item of reports.extras[cc] || []) link(body, item);
    if (reports.europe.includes(cc)) {
      link(body, ['EAWS · European avalanche services', 'https://www.avalanches.org/']);
      link(body, [
        'Copernicus · wet / dry snow catalogue',
        'https://land.copernicus.eu/en/products/snow/high-resolution-wet-dry-snow',
      ]);
    }
    title(body, 'Live map sources');
    const seen = new Set();
    for (const s of Object.values(localMaps.products)) {
      if (!localMaps.allowed(s.id) || seen.has(s.href)) continue;
      seen.add(s.href);
      link(body, [s.provider + ' · ' + s.name, s.href]);
    }
    link(body, ['RainViewer · radar coverage', 'https://www.rainviewer.com/']);
    link(body, ['Iowa Environmental Mesonet · airport records', 'https://mesonet.agron.iastate.edu/ASOS/']);
    link(body, ['Open-Meteo · previous forecast runs', 'https://open-meteo.com/en/docs/previous-runs-api']);
    note(
      body,
      'Live data is requested directly from providers. Some services restrict embedding or publish only in winter. Open the regional service to check current coverage.',
    );
  }
  function chart(parent, values, unit, bars = false) {
    const all = values.map((v) => v.y).filter(Number.isFinite);
    if (!all.length) return note(parent, 'No measurements for this period.');
    const low = Math.min(...all, bars ? 0 : Infinity),
      high = Math.max(...all);
    const head = node(parent, 'div', null, 'between local-numbers');
    node(head, 'span', 'Min  ' + fmt(low, 2));
    node(head, 'strong', 'Max  ' + fmt(high, 2) + ' ' + unit);
    const wrap = node(parent, 'div', null, 'local-chart'),
      w = 320,
      h = 90;
    const plot = svg(
      'svg',
      {
        viewBox: '0 0 ' + w + ' ' + h,
        role: 'img',
        'aria-label': 'Range ' + fmt(low, 2) + ' to ' + fmt(high, 2) + ' ' + unit,
      },
      wrap,
    );
    for (const y of [6, 44, 84])
      svg('path', { d: 'M0 ' + y + ' H320', stroke: '#425652', 'stroke-dasharray': '3 4' }, plot);
    const start = values[0].t,
      end = values.at(-1).t;
    let path = '',
      prev;
    for (const r of values) {
      if (!Number.isFinite(r.y)) {
        prev = null;
        continue;
      }
      const x = 6 + (308 * (r.t - start)) / Math.max(1, end - start);
      const y = high === low ? (bars ? 84 : 44) : 84 - ((r.y - low) * 78) / (high - low);
      if (bars) {
        const bar = svg(
          'rect',
          { x: x - 4, y: y - 1, width: 8, height: 85 - y, rx: 2, fill: '#88d6f1' },
          plot,
        );
        svg('title', {}, bar).textContent = clockOnly(r.t) + ' · ' + fmt(r.y, 2) + ' ' + unit;
      } else {
        path += (prev && r.t - prev.t < 5500 ? ' L' : ' M') + x + ' ' + y;
        const dot = svg('circle', { cx: x, cy: y, r: 1.75, fill: '#c0ef82' }, plot);
        svg('title', {}, dot).textContent = stamp(r.t) + ' · ' + fmt(r.y, 1) + ' ' + unit;
      }
      prev = r;
    }
    if (path) svg('path', { d: path, stroke: '#c0ef82', 'stroke-width': 1.7, fill: 'none' }, plot);
    const foot = node(parent, 'div', null, 'between local-numbers');
    node(foot, 'span', clockOnly(start));
    node(foot, 'span', 'UTC');
    node(foot, 'span', clockOnly(end));
  }
  function stationDetails(s, key) {
    const ticket = open(s.name),
      row = s.rows.at(-1);
    note(
      body,
      [s.source, s.elevation != null ? fmt(s.elevation) + ' m ASL' : '', fmt(s.km, 1) + ' km from centre']
        .filter(Boolean)
        .join(' · '),
    );
    title(body, stamp(row.t));
    const metrics = node(body, 'div', null, 'local-values');
    const entries = Object.keys(obs.metrics).filter((k) => Number.isFinite(row[k]));
    let selected = entries.includes(key) ? key : entries[0],
      hours = 24,
      revision = 0;
    const tabs = node(body, 'div', null, 'segments local-duration');
    const output = node(body, 'div');
    for (const k of entries) {
      const b = button(
        metrics,
        '',
        () => {
          selected = k;
          load();
        },
        'local-stat',
      );
      b.dataset.metric = k;
      node(b, 'span', obs.metrics[k][0]);
      node(b, 'strong', fmtData(k, row[k]));
    }
    for (const n of [24, 48, 72])
      button(
        tabs,
        n + ' h',
        () => {
          hours = n;
          load();
        },
        '',
      ).dataset.hours = n;
    const valid = (id) => ticket === dialogSequence && revision === id && dialog.open;
    async function load() {
      const id = ++revision;
      for (const b of tabs.children) b.setAttribute('aria-pressed', +b.dataset.hours === hours);
      for (const b of metrics.children) b.setAttribute('aria-pressed', b.dataset.metric === selected);
      output.replaceChildren();
      note(output, 'Loading station history…');
      const history = await obs.historyFor(s, hours).catch(() => s.rows);
      if (!valid(id)) return;
      const rows = history.filter((r) => r.t >= row.t - hours * 3600 && r.t <= row.t);
      const values = rows.filter((r) => Number.isFinite(r[selected]));
      output.replaceChildren();
      if (values.length < 2)
        return note(
          output,
          'A recent measurement is available. The station has no usable history for this variable.',
        );
      title(
        output,
        obs.metrics[selected][0] +
          ' · ' +
          fmt((values.at(-1).t - values[0].t) / 3600, 1) +
          ' h of ' +
          hours +
          ' h',
      );
      chart(
        output,
        rows.map((r) => ({ t: r.t, y: r[selected] })),
        obs.metrics[selected][1],
      );
      if (['depth', 'swe'].includes(selected)) {
        const delta = values.at(-1)[selected] - values[0][selected];
        note(
          output,
          'Change · ' +
            (delta > 0 ? '+' : '') +
            fmtData(selected, delta) +
            '. Settling, wind and melt also affect the change.',
        );
      }
      if (!['wind', 'temp', 'gust'].includes(selected)) return;
      const compare = button(output, 'Compare forecasts · 24 h lead', async () => {
        compare.disabled = true;
        compare.textContent = 'Checking archived forecasts…';
        const ranks = await obs.compare(s, rows, selected).catch(() => []);
        if (!valid(id)) return;
        compare.remove();
        if (ranks.length < 2) return note(output, 'Insufficient shared hours for a comparison.');
        title(output, 'Mean absolute error · ' + ranks[0].n + ' matched hours');
        for (const [i, r] of ranks.entries()) {
          const line = node(output, 'div', null, 'between rank-line');
          node(line, 'span', i + 1 + '   ' + (modelAtlas.byId.get(r.id)?.name || r.id));
          node(line, 'strong', val(r.mae, obs.metrics[selected][1], 2));
        }
        note(
          output,
          'Lower is better for this sample. Open-Meteo forecasts from about 24 hours earlier, matched to the nearest report within 30 min. Short records, elevation differences and gust intervals can skew results.',
        );
      });
    }
    load();
  }
  function markers(list, key) {
    marks.replaceChildren();
    const seen = [];
    for (const s of list) {
      const pt = screenPoint(L.latLng(s.lat, s.lon));
      if (
        !pt ||
        pt.x < 0 ||
        pt.y < 0 ||
        pt.x > marks.clientWidth ||
        pt.y > marks.clientHeight ||
        seen.some((p) => Math.abs(p.x - pt.x) < 79 && Math.abs(p.y - pt.y) < 34)
      )
        continue;
      seen.push(pt);
      const text = fmtData(key, s.rows.at(-1)[key]);
      const b = button(marks, text, () => stationDetails(s, key), 'station-marker');
      b.style.left = pt.x + 'px';
      b.style.top = pt.y + 'px';
      b.title = s.name + ' · ' + stamp(s.rows.at(-1).t);
      b.setAttribute('aria-label', s.name + ' · ' + text);
    }
    return seen.length;
  }
  const nzSites = [
    ['Mt Larkins', 1900, 'mt-larkins'],
    ['Mueller Hut', 1818, 'mueller-hut'],
    ['Mt Potts', 2128, 'mt-potts'],
    ['Mt Philistine', 1655, 'mt-philistine'],
    ['Upper Rakaia', 1752, 'upper-rakaia'],
    ['Murchison Mountains', 1140, 'murchison-mtns'],
  ];
  const bomSites = [
    ['Thredbo Top', -36.49, 148.29, 1957, 'IDN60801', '95909'],
    ['Mount Hotham', -36.98, 147.13, 1849, 'IDV60801', '94906'],
    ['Perisher Valley', -36.41, 148.41, 1738, 'IDN60801', '94915'],
    ['Mount Buller', -37.15, 146.44, 1707, 'IDV60801', '94894'],
  ];
  function australianStations() {
    const sites = bomSites
      .map(([name, lat, lon, height, section, id]) => ({
        name,
        lat,
        lon,
        height,
        km: obs.distance(center(), { lat, lon }),
        url: 'https://reg.bom.gov.au/products/' + section + '/' + section + '.' + id + '.shtml',
      }))
      .filter((s) => s.km < 275)
      .sort((a, b) => a.km - b.km);
    if (!sites.length) return;
    title(panel, 'Australian alpine stations');
    note(panel, 'Open observations directly at the Bureau of Meteorology.');
    for (const s of sites) {
      link(panel, [s.name + ' · ' + fmt(s.height) + ' m', s.url]);
      const pt = screenPoint(L.latLng(s.lat, s.lon));
      if (!pt || pt.x < 0 || pt.y < 0 || pt.x > marks.clientWidth || pt.y > marks.clientHeight) continue;
      const a = node(marks, 'a', s.name + ' ↗', 'station-marker');
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.left = pt.x + 'px';
      a.style.top = pt.y + 'px';
      a.title = 'BOM · ' + fmt(s.km, 1) + ' km away · ' + fmt(s.height) + ' m ASL';
    }
  }
  async function snowSeason() {
    const ticket = open('Snowy Mountains · snow depth');
    note(body, 'Loading Snowy Hydro observations…');
    const data = await obs.snowyHydro().catch(() => ({}));
    if (ticket !== dialogSequence) return;
    body.replaceChildren();
    note(
      body,
      'Snowy Hydro · seasonal measurements in centimetres. Dates are local. Gaps between surveys are not daily readings.',
    );
    const tabs = node(body, 'div', null, 'segments local-duration');
    const output = node(body, 'div');
    const names = Object.keys(data).sort(
      (a, b) => Number(b === 'Spencers Creek') - Number(a === 'Spencers Creek'),
    );
    const draw = (selected) => {
      output.replaceChildren();
      for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.textContent === selected));
      const years = Object.entries(data[selected]).reverse();
      const max = Math.max(1, ...years.flatMap(([, r]) => r.map((o) => o.y)));
      for (const [year, rows] of years) {
        const last = rows.at(-1),
          peak = rows.reduce((a, b) => (a.y > b.y ? a : b));
        const label = (r) => clock(r.t, 'UTC', { month: 'short', day: 'numeric' });
        title(output, year + ' · peak ' + fmt(peak.y, 1) + ' cm on ' + label(peak));
        const el = node(output, 'div', null, 'local-chart');
        const plot = svg(
          'svg',
          { viewBox: '0 0 320 88', role: 'img', 'aria-label': year + ' snow surveys' },
          el,
        );
        for (let i = 0; i < 12; i++)
          svg(
            'path',
            { d: 'M' + (3 + i * 26.2) + ' 5 v78', stroke: '#3d534c', 'stroke-dasharray': '3 4' },
            plot,
          );
        for (const r of rows) {
          const x = 3 + (((r.t - Date.UTC(+year, 0, 1) / 1000) / 86400) * 314) / 366,
            y = 81 - (r.y / max) * 75;
          const bar = svg('rect', { x, y: y - 1, width: 3, height: 83 - y, rx: 1, fill: '#b9ee86' }, plot);
          svg('title', {}, bar).textContent = label(r) + ' · ' + fmt(r.y, 1) + ' cm';
        }
        const foot = node(output, 'div', null, 'between local-numbers');
        for (const m of ['Jan', 'Apr', 'Jul', 'Oct', 'Dec']) node(foot, 'span', m);
        note(
          output,
          rows.length + ' surveys · last report ' + label(last) + ' ' + year + ' · ' + fmt(last.y, 1) + ' cm',
        );
      }
    };
    for (const k of names) button(tabs, k, () => draw(k), '');
    if (names.length) draw(names[0]);
    else note(output, 'No seasonal survey returned.');
    link(body, [
      'Snowy Hydro · snow depth records',
      'https://www.snowyhydro.com.au/generation/live-data/snow-depths/',
    ]);
  }
  function publicImage(titleText, choices, credit, explain) {
    open(titleText);
    dialog.classList.add('local-wide');
    const select = node(body, 'select', null, 'local-select');
    select.setAttribute('aria-label', 'Image source');
    const status = note(body, '');
    const anchor = node(body, 'a');
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    const img = node(anchor, 'img', null, 'local-img');
    img.referrerPolicy = 'no-referrer';
    const render = () => {
      const [name, url] = choices[+select.value];
      img.hidden = true;
      status.textContent = 'Loading ' + name + '…';
      img.alt = name;
      img.onload = () => {
        img.hidden = false;
        status.textContent = explain;
      };
      img.onerror = () => {
        status.textContent = 'Image unavailable. Check the original source below.';
      };
      img.src = url;
      anchor.href = url;
    };
    choices.forEach(([name], i) => {
      node(select, 'option', name).value = i;
    });
    select.hidden = choices.length === 1;
    select.onchange = render;
    link(body, credit);
    render();
  }
  function regionalTools(parent, cc) {
    if (parent === $('localExtras') && ['CL', 'AR'].includes(cc)) {
      note(parent, 'Radar coverage is limited in the Andes. Satellite rain is delayed.');
    }
    if (cc === 'AU') button(parent, 'Snowy Hydro · compare seasons', snowSeason);
    if (cc === 'NZ')
      button(parent, 'NIWA · mountain snow charts', () =>
        publicImage(
          'New Zealand · snow depth',
          nzSites.map(([name, h, id]) => [
            name + ' · ' + fmt(h) + ' m',
            'https://webstatic.niwa.co.nz/snow-plots/' + id + '-ews-snow-depth-web.png',
          ]),
          ['NIWA · Snow and Ice Network', 'https://niwa.co.nz/freshwater/snow-and-ice-network'],
          'Check the date on the station chart. Tap to open at full size.',
        ),
      );
    if (cc === 'NO')
      button(parent, 'MET Norway · local radar', () =>
        publicImage(
          'MET Norway · local radar',
          localMaps.regionMap(cc, center()),
          ['MET Norway', 'https://www.met.no/en'],
          'Original regional imagery. See the time and precipitation key on the image.',
        ),
      );
    if (cc === 'FI' && mode === 'alerts')
      button(parent, 'Open FMI avalanche map', () =>
        publicImage(
          'Finland · avalanche forecast',
          [['FMI map', 'https://cdn.fmi.fi/apps/avalanche-forecast/show-map.php?lang=en']],
          reports.links.FI,
          'Check the publication date and forecast period on the original map.',
        ),
      );
  }

  function stationList(list) {
    const cc = reports.country(center());
    regionalTools(panel, cc);
    const available = Object.keys(obs.metrics).filter((k) =>
      list.some((s) => Number.isFinite(s.rows.at(-1)[k])),
    );
    if (!available.length) {
      if (cc === 'AU') australianStations();
      return notice('No recent stations found within 220 km. Check the local services.');
    }
    if (!available.includes(stationKey)) stationKey = available[0];
    const head = node(panel, 'div', null, 'between local-filter');
    title(head, 'Observations');
    const sel = node(head, 'select');
    sel.setAttribute('aria-label', 'Station measurement');
    for (const k of available) node(sel, 'option', obs.metrics[k][0]).value = k;
    sel.value = stationKey;
    sel.onchange = () => {
      stationKey = sel.value;
      panel.replaceChildren();
      stationList(list);
    };
    const rows = list.filter((s) => Number.isFinite(s.rows.at(-1)[stationKey]));
    const visible = markers(rows, stationKey);
    if (cc === 'AU') australianStations();
    if (!visible)
      button(panel, 'Show nearest station on map', () => viewLocation([rows[0].lat, rows[0].lon], 9));
    note(panel, 'Distance from map centre · tap a reading for history and forecast errors.');
    const table = node(panel, 'div', null, 'station-list');
    for (const s of rows) {
      const r = s.rows.at(-1);
      const b = button(table, '', () => stationDetails(s, stationKey), 'station-item');
      const info = node(b, 'div');
      node(info, 'strong', s.name);
      node(
        info,
        'small',
        fmt(s.km, 1) +
          ' km' +
          (Number.isFinite(s.elevation) ? ' · ' + fmt(s.elevation) + ' m' : '') +
          ' · ' +
          (s.type === 'seDepth' ? stamp(r.t) : clockOnly(r.t) + ' UTC'),
      );
      node(info, 'small', s.source);
      node(b, 'b', fmtData(stationKey, r[stationKey]));
      if (now() - r.t > 7200) b.classList.add('older');
    }
    note(
      panel,
      'Latest reports up to 6 h old, daily snow up to 36 h old. Airport and valley winds can differ greatly from ridge winds.',
    );
  }
  function forecast(ll, result) {
    const rows = result.rows.filter((r) => r.t > now() - 900 && r.t < now() + 10860);
    if (!rows.some((r) => r.t > now() && Number.isFinite(r.v)))
      return notice('No current short-range forecast at this point.');
    title(panel, result.title);
    note(panel, (picked ? 'Selected point' : 'Map centre') + ' · ' + position(ll));
    chart(
      panel,
      rows.map((r) => ({ t: r.t, y: r.v })),
      result.unit,
      true,
    );
    const gust = Math.max(...rows.map((r) => r.gust).filter(Number.isFinite));
    if (Number.isFinite(gust)) title(panel, 'Peak gust · ' + fmt(gust, 1) + ' m/s');
    note(panel, result.note + ' Tap the map to move the forecast point.');
    const table = node(panel, 'div', null, 'local-forecast');
    for (const r of rows) {
      const row = node(table, 'div', null, 'between');
      node(row, 'span', clockOnly(r.t));
      node(row, 'strong', val(r.v, result.unit, 2));
      if (Number.isFinite(gust)) node(row, 'span', val(r.gust, 'm/s', 1));
    }
  }
  function rating(parent, r) {
    const item = node(parent, 'div', null, 'danger-row');
    const score = node(item, 'strong', r.rating || '–', 'danger-score');
    score.style.background = reports.colors[r.rating];
    const col = node(item, 'div');
    node(col, 'strong', r.title || r.code);
    node(col, 'small', reports.levels[r.rating] + ' · ' + r.provider);
  }
  function detail(r) {
    open('Avalanche bulletin');
    if (!reports.activeAt(r.start, r.end))
      return note(body, 'This bulletin has expired. Check the issuing service.');
    rating(body, r);
    note(body, 'Valid from ' + stamp(r.start / 1000) + ' to ' + stamp(r.end / 1000));
    if (r.bands.length) title(body, 'Published danger ratings');
    for (const d of r.bands)
      note(body, (d.rating || '–') + ' · ' + reports.levels[d.rating] + (d.text ? ' · ' + d.text : ''));
    if (r.problems.length) title(body, 'Avalanche problems');
    for (const text of r.problems) note(body, text);
    note(
      body,
      'Highest regional level shown on the map. A summary cannot establish slope safety. Read the full bulletin before planning a route.',
    );
    link(body, ['Full bulletin · ' + r.provider, r.url]);
  }
  function alerts(cc, ll, list) {
    title(panel, 'Avalanche bulletins');
    regionalTools(panel, cc);
    if (list.length)
      expiry = setTimeout(
        () => viewport(true),
        Math.max(100, Math.min(...list.map((r) => r.end)) - Date.now() + 50),
      );
    const current = list.find((r) => reports.contains(ll, r.geometry));
    if (!glReady && !relief && list.length) {
      geo = L.layerGroup().addTo(map);
      for (const r of list) {
        const color = reports.colors[r.rating];
        const poly = L.geoJSON(
          { type: 'Feature', geometry: r.geometry, properties: {} },
          {
            style: {
              color,
              weight: 1.6,
              fillOpacity: r.rating ? 0.35 : 0.08,
              dashArray: r.rating ? null : '4 4',
            },
            bubblingMouseEvents: false,
          },
        ).addTo(geo);
        poly.eachLayer((l) => {
          l.options.bubblingMouseEvents = false;
          l.on('click', () => detail(r));
        });
      }
    } else if (list.length) note(panel, 'Switch to 2D for bulletin boundaries.');
    if (current) {
      const card = button(panel, '', () => detail(current), 'bulletin-card');
      node(card, 'small', 'MAP CENTRE');
      rating(card, current);
      node(card, 'small', 'Until ' + stamp(current.end / 1000));
      node(
        card,
        'span',
        current.bands.length || current.problems.length ? 'Elevation & aspects →' : 'Bulletin details →',
      );
    } else
      note(panel, 'No current mapped rating at the centre. Danger is unknown in unrated or unshaded areas.');
    if (list.length) {
      const key = node(panel, 'div', null, 'danger-key');
      reports.colors.forEach((c, i) => {
        const a = node(key, 'span', i || '–');
        a.style.background = c;
        a.title = reports.levels[i];
      });
      note(
        panel,
        'Unrated · 1 Low → 5 Very high. Highest published level across elevations and periods. Tap a region for details.',
      );
    }
    note(panel, 'Check the full local bulletin. A regional forecast cannot establish route safety.');
    link(panel, reports.links[cc] || ['Avalanche services', 'https://www.avalanches.org/']);
    for (const e of reports.extras[cc] || []) link(panel, e);
    if (cc === 'NO') note(panel, 'Varsler fra Snøskredvarslingen i Norge og www.varsom.no');
    if (cc === 'CH') note(panel, 'WSL Institute for Snow and Avalanche Research SLF · CC BY 4.0');
    if (reports.europe.includes(cc))
      note(panel, 'Regional services via EAWS · boundaries from regions.avalanches.org.');
    if (!list.length) button(panel, 'Refresh', () => viewport(true));
  }
  function notice(msg) {
    note(panel, msg);
    button(panel, 'Retry', () => viewport(true));
  }
  let expiry;
  function clear() {
    clearTimeout(expiry);
    clearTimeout(delay);
    sequence++;
    marks.replaceChildren();
    if (geo) {
      geo.remove();
      geo = null;
    }
    signature = '';
  }
  function render() {
    const use = group === 'live' && !pastMap && !offlineMode;
    $('liveMenu').hidden = !use;
    const show = use && mode !== 'maps';
    $('atlas').classList.toggle('bulletin-view', show && mode === 'alerts');
    $('layersPane').classList.toggle('live-pane', use);
    $('layersPane').classList.toggle('live-detail', show);
    panel.hidden = !show;
    $('layerRows').hidden = show;
    if (!use) {
      clear();
      return;
    }
    const ll = picked && mode === 'nowcast' ? place.slice(2) : center(),
      cc = reports.country(ll);
    $('localRegion').textContent = region(cc);
    $('localExtras').replaceChildren();
    if (mode === 'maps') regionalTools($('localExtras'), cc);
    $('localLinks').onclick = () => sources(cc);
    document
      .querySelectorAll('[data-local]')
      .forEach((b) => b.setAttribute('aria-pressed', b.dataset.local === mode));
    if (!show) {
      clear();
      return;
    }
    const key = [
      mode,
      ...ll,
      cc,
      glReady,
      !!relief,
      ready,
      map.getZoom(),
      map.getSize().x,
      map.getSize().y,
    ].join();
    if (key === signature) return;
    clear();
    signature = key;
    const ticket = sequence;
    panel.replaceChildren();
    note(
      panel,
      'Loading ' +
        (mode === 'nowcast' ? 'short forecast' : mode === 'alerts' ? 'bulletins' : 'observations') +
        '…',
    );
    if (!ready) return;
    delay = setTimeout(async () => {
      let result;
      try {
        result = await (mode === 'stations'
          ? obs.stations(cc, ll)
          : mode === 'alerts'
            ? reports.areas(cc, ll)
            : obs.next(cc, ll));
      } catch {}
      if (ticket !== sequence) return;
      panel.replaceChildren();
      panel.scrollTop = 0;
      if (mode === 'alerts') alerts(cc, ll, result || []);
      else if (!result) notice('Source unavailable. Try again or open local services.');
      else if (mode === 'stations') stationList(result);
      else forecast(ll, result);
    }, 350);
  }
  function moving() {
    clear();
    picked = false;
  }
  function viewport(force = false) {
    if (force) clear();
    render();
  }
  function pin() {
    if (group === 'live' && mode === 'nowcast') {
      picked = true;
      viewport(true);
    }
  }
  function maps() {
    mode = 'maps';
    picked = false;
  }
  function setup() {
    if (offlineMode) return;
    reports
      .setup()
      .catch(() => {})
      .finally(() => {
        ready = true;
        if (group === 'live' && !pastMap) renderLayers();
        else render();
        updateBulletin(place);
      });
    document.querySelectorAll('[data-local]').forEach(
      (b) =>
        (b.onclick = () => {
          mode = b.dataset.local;
          picked = false;
          if (mode === 'maps') $('layerRows').scrollTop = 0;
          if (mode === 'alerts') {
            imageryMap.pause();
            stop();
          }
          render();
        }),
    );
    $('localClose').onclick = () => dialog.close();
    dialog.onclose = () => {
      dialogSequence++;
      dialog.classList.remove('local-wide');
      body.replaceChildren();
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && group === 'live' && mode !== 'maps') viewport(true);
    });
    setInterval(() => {
      if (!document.hidden && group === 'live' && mode !== 'maps') viewport(true);
    }, 300000);
  }
  return { setup, render, viewport, moving, pin, maps, shortcut };
})();
