'use strict';
// Context only. No local inference of hazard levels and no cross-border fills.
const regionalBulletins = (() => {
  const { get, inBox } = localNet;
  const links = {
    FI: ['FMI avalanche forecast', 'https://en.ilmatieteenlaitos.fi/avalanche-forecast'],
    NO: ['Varsom · avalanche warnings', 'https://www.varsom.no/en/avalanches/warnings/'],
    SE: ['Swedish avalanche forecasts', 'https://www.lavinprognoser.se/en/'],
    CH: ['SLF avalanche bulletin', 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/'],
    AT: ['Austrian avalanche services', 'https://www.lawine.at/'],
    FR: ['Météo-France · mountain bulletins', 'https://meteofrance.com/meteo-montagne'],
    IT: ['AINEVA · avalanche bulletin', 'https://bollettini.aineva.it/'],
    DE: ['Bavarian avalanche service', 'https://www.lawinenwarndienst-bayern.de/'],
    CA: ['Avalanche Canada', 'https://avalanche.ca/map'],
    US: ['US avalanche centres', 'https://avalanche.org/'],
    JP: ['Japan Avalanche Network', 'https://data.nadare.jp/avalanche_informations?locale=en'],
    NZ: ['NZ Avalanche Advisory', 'https://www.avalanche.net.nz/'],
    AU: [
      'Mountain Safety Collective · conditions',
      'https://mountainsafetycollective.org/backcountry-conditions-reports',
    ],
    AR: ['CIAv · Bariloche reports', 'https://www.avalanchas.com.ar/reportes/'],
    CL: ['Andes Avalanche Center · community', 'https://www.andes-avalanche-center.org/'],
  };
  const extras = {
    NO: [
      ['seNorge · snow and climate', 'https://www.senorge.no/'],
      ['MET Norway · radar', 'https://www.yr.no/en/map/radar'],
    ],
    SE: [
      ['SMHI · radar', 'https://www.smhi.se/'],
      ['SMHI · observations', 'https://www.smhi.se/data/meteorologi/ladda-ner-meteorologiska-observationer'],
    ],
    FI: [
      ['FMI · avalanche map', 'https://cdn.fmi.fi/apps/avalanche-forecast/show-map.php?lang=en'],
      ['FMI · radar', 'https://en.ilmatieteenlaitos.fi/rain-and-cloudiness'],
    ],
    AT: [
      ['Tyrol · Euregio bulletin', 'https://avalanche.report/'],
      ['GeoSphere Austria', 'https://www.geosphere.at/'],
    ],
    CH: [
      ['SLF · snow and stations', 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/snow-maps/'],
      ['MeteoSwiss', 'https://www.meteoswiss.admin.ch/'],
    ],
    US: [
      [
        'USDA · SNOTEL',
        'https://www.nrcs.usda.gov/resources/data-and-reports/snow-and-water-interactive-map',
      ],
      ['NOAA · snow analysis', 'https://www.nohrsc.noaa.gov/nsa/'],
      ['NWS · radar', 'https://radar.weather.gov/'],
    ],
    CA: [
      ['ECCC · radar', 'https://weather.gc.ca/radar/index_e.html'],
      ['Avalanche Canada · weather stations', 'https://avalanche.ca/weather/stations'],
    ],
    JP: [
      ['JMA · radar and nowcast', 'https://www.jma.go.jp/bosai/nowc/'],
      ['JMA · AMeDAS', 'https://www.jma.go.jp/bosai/amedas/'],
    ],
    NZ: [
      ['MetService · rain radar', 'https://www.metservice.com/maps-radar/rain/radar/nz'],
      ['NIWA · snow and ice network', 'https://niwa.co.nz/freshwater/snow-and-ice-network'],
    ],
    AU: [
      ['Avalanche Australia · independent', 'https://www.avalancheaustralia.com.au/forecast.html'],
      ['Snowy Hydro · snow depth', 'https://www.snowyhydro.com.au/generation/live-data/snow-depths/'],
      ['BOM · Thredbo Top', 'https://reg.bom.gov.au/products/IDN60801/IDN60801.95909.shtml'],
      ['BOM · Perisher Valley', 'https://reg.bom.gov.au/products/IDN60801/IDN60801.94915.shtml'],
      ['BOM · Mount Buller', 'https://reg.bom.gov.au/products/IDV60801/IDV60801.94894.shtml'],
      ['BOM · Mount Hotham', 'https://reg.bom.gov.au/products/IDV60801/IDV60801.94906.shtml'],
      ['BOM · radar', 'https://reg.bom.gov.au/australia/radar/'],
    ],
    AR: [
      [
        'SINARAME · radar',
        'https://www.argentina.gob.ar/obras-publicas/recursos-hidricos/sistema-nacional-de-radares-meteorologicos-sinarame/imagenes',
      ],
      ['Andes Avalanche Center · community', 'https://www.andes-avalanche-center.org/'],
    ],
    CL: [
      ['MeteoChile · stations', 'https://climatologia.meteochile.gob.cl/application/index/menuTematicoEmas'],
      ['SENAPRED · mountain guidance', 'https://senapred.cl/excursion-en-montana-o-zonas-cordilleranas/'],
    ],
  };
  const europe = ['FR', 'CH', 'IT', 'AT', 'DE', 'NO', 'ES', 'AD', 'SI', 'IS', 'SK', 'PL', 'CZ', 'RO', 'GB'];
  const levels = ['Unrated', 'Low', 'Moderate', 'Considerable', 'High', 'Very high'];
  const colors = ['#899691', '#9ad743', '#ffe045', '#ff9837', '#f24c44', '#a93b66'];
  const level = (x) =>
    Math.max(
      0,
      levels.findIndex(
        (s) => s.toLowerCase().replaceAll(' ', '') === String(x).toLowerCase().replace(/[_ -]/g, ''),
      ),
    );
  const label = (s) => String(s || '').replaceAll('_', ' ');
  function ringContains([lat, lon], ring) {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x, y] = ring[i],
        [u, v] = ring[j];
      if (y > lat !== v > lat && lon < ((u - x) * (lat - y)) / (v - y) + x) hit = !hit;
    }
    return hit;
  }
  function contains(ll, geometry) {
    const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polys.some((poly) => ringContains(ll, poly[0]) && !poly.slice(1).some((r) => ringContains(ll, r)));
  }
  let regions = [];
  let lastCountry, lastPoint;
  function country(ll) {
    if (lastPoint && lastPoint[0] === ll[0] && lastPoint[1] === ll[1]) return lastCountry;
    lastPoint = ll.slice();
    lastCountry = regions.find(([, bounds, ring]) => inBox(ll, bounds) && ringContains(ll, ring))?.[0] || '';
    return lastCountry;
  }
  // Check the whole selected rectangle. A border can cross it even if the
  // centre and all four corners are on the other side.
  function intersects(code, [w,s,e,n], geometry) {
    const crosses = ring => {
      if (ringContains([(n+s)/2,(w+e)/2],ring)) return true;
      for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
        const [x,y]=ring[i], [u,v]=ring[j];
        if (Math.max(x,u)<w || Math.min(x,u)>e || Math.max(y,v)<s || Math.min(y,v)>n) continue;
        if (x>=w && x<=e && y>=s && y<=n) return true;
        // Intersect the interval of the segment inside each coordinate slab.
        const span=(a,b,lo,hi)=>a===b ? [0,1] : a<b ? [(lo-a)/(b-a),(hi-a)/(b-a)] :
          [(hi-a)/(b-a),(lo-a)/(b-a)];
        const a=span(x,u,w,e), b=span(y,v,s,n);
        if (Math.max(a[0],b[0],0)<=Math.min(a[1],b[1],1)) return true;
      }
      return false;
    };
    if (geometry) return crosses(geometry.coordinates[0]);
    return regions.some(([cc,[left,bottom,right,top],ring])=>cc===code &&
      left<e && right>w && bottom<n && top>s && crosses(ring));
  }
  async function setup() {
    regions = await get('regions.json', 'Natural Earth', 86400);
    lastPoint = null;
  }
  function link(ll) {
    return links[country(ll)];
  }
  const date = (t, z) =>
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: z,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(t);
  function time(str, zone = 'Europe/Vienna') {
    if (!str) return NaN;
    if (/(?:Z|[+-]\d\d:?\d\d)$/i.test(str)) return Date.parse(str);
    const raw = Date.parse(str.replace(' ', 'T') + 'Z');
    if (!Number.isFinite(raw)) return NaN;
    const local = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(raw);
    return 2 * raw - Date.parse(local.replace(' ', 'T') + 'Z');
  }
  function activeAt(from, to, now = Date.now()) {
    return from <= now && now < to;
  }
  function band(b) {
    const el = b.elevation || {},
      m = (x) => (/^\d+$/.test(x) ? x + ' m' : label(x));
    return [
      el.lowerBound ? 'above ' + m(el.lowerBound) : '',
      el.upperBound ? 'below ' + m(el.upperBound) : '',
      b.aspects?.join(' '),
      b.validTimePeriod !== 'all_day' ? label(b.validTimePeriod) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  async function eaws(id) {
    const zone = id === 'NO' ? 'Europe/Oslo' : 'Europe/Vienna';
    const load = async (t) => {
      const day = date(t, zone);
      const data = await get(
        'https://static.avalanche.report/eaws_bulletins/' + day + '/' + day + '-' + id + '.json',
        'EAWS',
        900,
      );
      return data.bulletins
        .map((b) => ({
          ...b,
          start: time(b.validTime?.startTime, zone),
          end: time(b.validTime?.endTime, zone),
        }))
        .filter((b) => activeAt(b.start, b.end))
        .sort((a, b) => time(b.publicationTime) - time(a.publicationTime));
    };
    let rows = await load(Date.now()).catch(() => []);
    if (!rows.length && new Date().getUTCHours() >= 13) rows = await load(Date.now() + 86400000);
    if (!rows.length) return [];
    const shapes = await get(
      'https://regions.avalanches.org/micro-regions/latest/' + id + '_micro-regions.geojson.json',
      'EAWS',
      86400,
    );
    const results = [];
    for (const f of shapes.features) {
      const code = f.properties.id;
      const matches = rows
        .flatMap((b) =>
          (b.regions || [])
            .filter((r) => r.regionID === code || code.startsWith(r.regionID + '-'))
            .map((r) => ({ b, r })),
        )
        .sort((a, b) => b.r.regionID.length - a.r.regionID.length);
      if (!matches.length) continue;
      const { b, r } = matches[0];
      const bands = (b.dangerRatings || []).map((d) => ({ rating: level(d.mainValue), text: band(d) }));
      const problems = (b.avalancheProblems || []).map((p) =>
        [label(p.problemType), band(p)].filter(Boolean).join(' · '),
      );
      const provider = b.source?.provider || {};
      results.push({
        geometry: f.geometry,
        title: r.name || code,
        code,
        provider: provider.name || 'EAWS',
        url: provider.website || links[id.slice(0, 2)]?.[1],
        start: b.start,
        end: b.end,
        rating: Math.max(0, ...bands.map((x) => x.rating)),
        bands,
        problems,
      });
    }
    return results;
  }
  async function sweden() {
    const reply = await get(
      'https://nvgis.naturvardsverket.se/geoserver/lavinprognoser/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=lavinprognoser:published_forecasts&outputformat=application/json&viewparams=lang:en;&srsName=EPSG:4326',
      'Lavinprognoser',
      900,
    );
    return reply.features.map(({ geometry, properties: p }) => ({
      geometry,
      title: p.location,
      provider: 'Naturvårdsverket',
      url: links.SE[1],
      start: time(p.valid_from, 'Europe/Stockholm'),
      end: time(p.valid_to, 'Europe/Stockholm'),
      rating: levels[p.risk] ? +p.risk : 0,
      bands: [],
      problems: [],
    }));
  }
  async function canada() {
    const root = 'https://avcan-services-api.prod.avalanche.ca/forecasts/en/';
    const [areas, products] = await Promise.all(
      ['areas', 'products'].map((k) => get(root + k, 'Avalanche Canada', 900)),
    );
    return areas.features.flatMap((f) => {
      const product = products.find(
        (p) => p.area?.id === f.id && activeAt(time(p.report?.dateIssued), time(p.report?.validUntil)),
      );
      if (!product) return [];
      const r = product.report,
        zone = r.timezone || 'America/Vancouver';
      const day = r.dangerRatings?.find((d) => date(time(d.date?.value), zone) === date(Date.now(), zone));
      const bands = Object.values(day?.ratings || {}).map((v) => ({
        text: v.display,
        rating: level(v.rating?.value),
      }));
      const problems = (r.problems || []).map((p) =>
        [
          p.type?.display,
          ...(p.factors || [])
            .filter((a) => ['aspect', 'elevation'].includes(a.type?.value))
            .map((a) => a.graphic?.alt),
        ]
          .filter(Boolean)
          .join(' · '),
      );
      return {
        geometry: f.geometry,
        title: r.title || 'Forecast area',
        provider: product.owner?.display || 'Avalanche Canada',
        url: product.url,
        start: time(r.dateIssued),
        end: time(r.validUntil),
        rating: Math.max(0, ...bands.map((x) => x.rating)),
        bands,
        problems,
      };
    });
  }
  async function areas(cc, ll) {
    let data = [];
    if (cc === 'CA') data = await canada();
    if (cc === 'SE') data = await sweden();
    if (europe.includes(cc)) {
      const zones = await get('https://regions.avalanches.org/outline_properties/index.json', 'EAWS', 86400);
      const near = zones
        .filter(
          ({ id, bbox }) =>
            europe.includes(id.split('-')[0]) &&
            /^[A-Z0-9-]+$/.test(id) &&
            inBox(ll, [bbox[0] - 0.36, bbox[1] - 0.25, bbox[2] + 0.36, bbox[3] + 0.25]),
        )
        .sort((a, b) => Number(b.id.startsWith(cc)) - Number(a.id.startsWith(cc)))
        .slice(0, 5);
      const results = await Promise.allSettled(near.map((z) => eaws(z.id)));
      data = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    }
    return data.filter(
      (r) => r.geometry && ['Polygon', 'MultiPolygon'].includes(r.geometry.type) && activeAt(r.start, r.end),
    );
  }
  return { country, intersects, hasRegions:()=>regions.length>0, setup, link, links, extras, levels, colors, contains, areas, time, activeAt, europe };
})();
