# Data sources and notices

Reviewed 15 December 2026. This register distinguishes files shipped with the app from requests a visitor’s browser makes. Provider coverage, terms and capacity can change independently of the code. Consult the linked terms for the intended use and audience. This inventory does not certify every external feed for unrestricted reuse.

## Before running a public site

| Item | What to check |
| --- | --- |
| Forecast service | Keep the free endpoint within Open-Meteo’s non-commercial terms and request limits. A public code licence does not grant paid service capacity |
| Basemaps | Review the Esri legacy endpoints and required credits before launching a new instance. Use an authorised alternative if needed. No Esri tiles are included in the repository |
| Radar and imagery | Check each provider separately for browser access, caching, attribution, traffic and commercial-use limits. Retain the source and frame time with each image |
| Offline data | Retain terms and credits for terrain, model output and the ski database. Keep saved areas on the device. Review redistribution rights before adding export or sharing |
| Privacy | A direct request can disclose the IP address, map extent, point coordinates or a search string to a provider. Redact personal locations from public bug reports and test fixtures |

## Files included in the repository

The repository paths below start at `dist/`. On the hosted beta, open an invitation first and omit that prefix. All distributed data files are also available directly in the public repository.

| File | Origin and changes | Reuse and attribution |
| --- | --- | --- |
| `ski/index.json` and the files listed in it | [OpenSkiData](https://www.openskidata.org/), build 2026-12-14. Filtered to operating, non-private lifts, downhill and ski touring features. Geometry encoded and grouped by map region | The modified database is available under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Keep the index, listed data files and source credits available together |
| `alps-snapshot.json` | [Open-Meteo](https://open-meteo.com/), saved 2026-12-11 UTC. Archived forecast and samples for the default Alpine view. The app skips this file at startup and the hosted release excludes it | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit Open-Meteo and identify changes |
| `regions.json` | [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/). Simplified country outlines and bounding boxes used for regional discovery | Public domain. These approximate outlines have no authority over legal borders or warning zones |
| `snotel.json` | [USDA NRCS SNOTEL](https://www.nrcs.usda.gov/resources/data-and-reports/snow-and-water-interactive-map), 919 station records. Selected identifiers, names, locations, elevation and time offsets | Credit USDA Natural Resources Conservation Service. These are station metadata. Check source and partner notices for additional products. No blanket licence for other networks is asserted |
| `sweden-snow.json` | [SMHI](https://www.smhi.se/data/om-smhis-data/villkor-for-anvandning), 400 snow stations. Selected and reformatted directory fields | SMHI open data, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Preserve attribution and identify changes |
| `swiss-stations.json` | [Automatic weather stations](https://opendatadocs.meteoswiss.ch/a-data-groundbased/a1-automatic-weather-stations), 158 records. Station metadata reduced to fields needed for location and identification | Source: MeteoSwiss. Preserve this attribution when redistributing |

The three station files only locate stations. Measurements are requested separately. Source edition dates for these inventories and the boundary extraction are absent from this snapshot. Record them with future imports.

### Ski database

Data from [OpenSkiData](https://www.openskidata.org/) / [OpenSkiMap.org](https://openskimap.org/), [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), [Skimap.org](https://skimap.org/), [Who's On First](https://whosonfirst.org/docs/licenses/), [© Mapterhorn](https://mapterhorn.com/).

The 187 data files contain 30,778 lift records, 104,604 run lines and 12,781 polygons. There are 99,852 piste features, 11,366 freeride features and 6,540 touring features. Counts include sections and areas. The 373 features tagged for both downhill and touring count in both layers and share one geometry.

Of the 17,785 distinct freeride and touring sections and areas, 790 have an original description and 333 have HTTPS website tags. The regional files include these fields, the OpenSkiMap object ID and rounded minimum and maximum elevations from the line or outer boundary vertices. The browser estimates horizontal section length from the decoded line. Saved areas store these records locally. Links to OpenSkiMap and reviewed website hosts open only on request while online.

The importer classifies `downhill` features as Freeride when `difficulty` is `freeride` or `grooming` is `backcountry`. Other downhill features appear under Pistes. A `skitour` use independently adds Ski touring and may indicate only an ascent. Source tags and coverage vary by region.

The index includes the record layout, build date, credit text and file list. The public ski legend links to the index. Resolve each listed filename relative to that index to download the whole database. Derived databases distributed publicly must retain the applicable share-alike terms. Preserve attribution when displaying the data.

Use the published GeoJSON downloads for the [rebuild process](https://www.openskidata.org/). Automated downloads are limited to once a day. Direct access to OpenSkiMap vector tiles is prohibited. The app serves its own extracts.

## Services used at runtime

### Forecasts and places

[Open-Meteo Forecast API](https://open-meteo.com/en/docs) provides point, elevation and map forecasts plus the recent hourly model estimates used by History and Snow. The point comparison requests 48 hours of snowfall across named models. [Previous Runs](https://open-meteo.com/en/docs/previous-runs-api) supplies comparison forecasts. The [geocoder](https://open-meteo.com/en/docs/geocoding-api) resolves place names. Credit Open-Meteo and the underlying sources, including [GeoNames](https://www.geonames.org/) for place search.

Forecast data is provided under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). OpenSkiWeather converts units, samples at selected coordinates, interpolates fields, computes accumulations and local-day statistics, and estimates cloud base. Forecast history, radar, raw observations and previous forecast runs are distinct products.

[Model updates](https://open-meteo.com/en/docs/model-updates) provides initialisation time, API availability and usual update interval. The browser requests each relevant domain's public metadata from `api.open-meteo.com` without coordinates. Open-Meteo exempts these requests from daily and monthly call limits. For GFS Global the app tracks the primary GFS 0.11° grid. Supplemental fields may update at different times.

Best Match has no single run identifier. The browser estimates candidate hourly sources using the [Open-Meteo forecast controller](https://github.com/open-meteo/open-meteo/blob/main/Sources/App/Controllers/ForecastapiController.swift) and local model footprints. For example, the Nordic region uses MET Nordic and two IFS feeds. Some regions also track ICON-D2 RUC, ARPEGE Europe or GFS 0.25°. Actual coverage, fallback order and the contributing model for a particular variable or hour can differ. The app never sends extra point forecasts to identify a source.

The [free API terms](https://open-meteo.com/en/terms) and [pricing and call accounting](https://open-meteo.com/en/pricing) apply separately from the data licence.

- Free access is for non-commercial use. Published ceilings are 600 calls per minute, 5,000 per hour, 10,000 per day and 300,000 per month. Leave headroom. Open-Meteo can limit by both application and IP.
- The API panel estimates cost over the last minute, hour and day for this browser. It has no provider-side monthly balance. A single HTTP request may count as multiple calls. Local estimates multiply points and models by field and day factors.
- Map tiles and non-forecast services have their own rules. A host change cannot increase upstream entitlements. Avoid embedding any private paid-service key in a static site.

### Maps and terrain

- **Esri and contributors.** The app requests `World_Street_Map` for monochrome, `World_Topo_Map` for topography and `World_Imagery` for satellite imagery. Monochrome processing changes the displayed colours. Review [Esri service migration guidance](https://www.esri.com/arcgis-blog/products/developers/developers/open-source-developers-time-to-upgrade-to-the-new-arcgis-basemap-layer-service), [required credits](https://support.esri.com/en-us/knowledge-base/what-is-the-correct-way-to-cite-an-arcgis-online-basema-000012040) and [retirement dates](https://www.esri.com/arcgis-blog/products/arcgis-living-atlas/announcements/sunsetting-legacy-basemaps). A response from a public URL does not establish a right to use or redistribute its tiles. The current legacy calls have no project-specific entitlement recorded here. Viewed tiles use a temporary browser cache including IndexedDB. The app reuses eligible responses when the connection drops and when reopening a previously viewed map offline. Check that the deployment has appropriate permission for this use. Respect provider freshness and revalidation directives. See the [Esri terms summary](https://www.esri.com/content/dam/arcgisonline/docs/tou_summary.pdf). The app excludes hosted tiles from prefetching, bulk downloads, exports and saved area packages.
- **©swisstopo.** [SWISSIMAGE](https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10) and the regular and winter Swiss national maps use [WMTS](https://wmts.geo.admin.ch/EPSG/3857/1.0.0/WMTSCapabilities.xml) requests for the current view. Eligible viewed tiles can reappear from the same browser cache during outages. Source resolution varies. The app displays Web Mercator tiles up to zoom 17. See the [geodata terms](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices) and [geoservice conditions](https://www.geo.admin.ch/terms-of-use). Use the provider's separate download service to obtain datasets.
- **[OpenTopoMap](https://opentopomap.org/about).** Map data © OpenStreetMap contributors, SRTM. Cartography © OpenTopoMap, [CC BY-SA](https://creativecommons.org/licenses/by-sa/3.0/). Use only on demand. The community tile service has limited capacity and no availability guarantee.
- **Finland.** [National Land Survey of Finland](https://www.maanmittauslaitos.fi/kartat-ja-paikkatieto/aineistot-ja-rajapinnat/tuotekuvaukset/maastokarttasarja-rasteri), Maastokartta and Peruskartta 2025, via [CSC Paituli](https://research.csc.fi/paituli-service-description/), CC BY 4.0. Paituli marks WMTS responses `no-store`. The app uses the open licence to make a local lossless PNG from the displayed map pixels for this dated edition. It does not store the original response. The edition year is part of every tile address. [MapAnt.fi](https://www.mapant.fi/about.php) uses NLS laser scanning and topographic data (2016). Its [WMTS](https://www.mapant.fi/wmts/wmts_EPSG3857.php?request=getcapabilities) supplies an Expires deadline. Keep traffic modest.
- **[Kartverket](https://www.kartverket.no/en/api-and-data/terms-of-use).** ©Kartverket, CC BY 4.0. The mainland [WMTS](https://cache.kartverket.no/v1/wmts/1.0.0/WMTSCapabilities.xml) supplies Topo and Toporaster.
- **[GSI Japan](https://maps.gsi.go.jp/development/ichiran.html#std).** Standard Map, 国土地理院. Request only the current view and keep the source link visible offline. When the service omits freshness headers, check viewed tiles again after one day online.
- **European providers.** [Plan IGN](https://cartes.gouv.fr/) via the French Géoplateforme, [basemap.at](https://basemap.at/) Austria (CC BY 4.0), [Autonome Provinz Bozen – Südtirol](https://geoservices.buergernetz.bz.it/mapproxy/wmts/1.0.0/WMTSCapabilities.xml) Standard and [IGN España](https://www.ign.es/wmts/mapa-raster?request=GetCapabilities&service=WMTS) MTN (CC BY 4.0). Plan IGN allows a private browser cache. The app observes its `max-age` (currently 21 days) and keeps tiles local to the browser profile. A simplified [Natural Earth](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-admin-1-states-provinces/) IT-BZ polygon gates the South Tyrol option.
- **North America.** [USGS Topo](https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer), The National Map. [Toporama](https://maps.geogratis.gc.ca/wms/toporama_en?service=WMS&request=GetCapabilities) contains information licensed under the [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada). Request 256 px WMS images in EPSG:3857. If Toporama omits freshness headers, recheck after one day.

Hosted maps stay separate from saved areas. Never prefetch or export provider tiles. The device cache can reuse eligible viewed tiles for up to 180 days, subject to provider revalidation and storage limits.

- **Modified Copernicus Sentinel data.** [Sentinel-2 L2A cloud-optimised GeoTIFFs](https://registry.opendata.aws/sentinel-2-l2a-cogs/) hosted on AWS, discovered through [Earth Search](https://earth-search.aws.element84.com/v1/). The Sentinel-2 basemap reads true colour (TCI, 10 m) and scene classification (SCL, 20 m) with lower-resolution overviews. The browser reprojects the imagery and stores selected blocks and metadata locally. See the [Copernicus data terms](https://dataspace.copernicus.eu/terms-and-conditions). Classification can confuse snow, ice, clouds and shadows. Always retain the observation date.
- **Mapzen Terrain Tiles.** [Terrarium elevation tiles](https://registry.opendata.aws/terrain-tiles/) drive relief, contours, elevation, slope, aspect and mountain shadows. Elevation combines sources with different licences. Retain the [source-specific credits and conditions](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). Automatic offline browsing and saved areas store selected terrain tiles.
- **Mapterhorn and its contributors.** [Lossless WebP terrain tiles](https://mapterhorn.com/data-access) combine regional surveys with Copernicus GLO-30. Check the [source catalogue and credits](https://mapterhorn.com/attribution), [coverage](https://mapterhorn.com/coverage) and [caching guidance](https://mapterhorn.com/faq). Each dataset retains its own licence. The app decodes and interpolates elevations, crops tiles and derives terrain shading. The [archive index](https://download.mapterhorn.com/download_urls.json) bounds the zoom search. Individual tiles can be missing within a listed archive.
- **Finland.** Contains adapted [Elevation model 2 m](https://www.maanmittauslaitos.fi/en/maps-and-spatial-data/datasets-and-interfaces/product-descriptions/elevation-model-2-m) data from the National Land Survey of Finland 2025, via GeoCubes and Mapterhorn, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The 2 m interval refers to the source grid. The displayed height is interpolated. The [survey specification](https://www.maanmittauslaitos.fi/kartat-ja-paikkatieto/aineistot-ja-rajapinnat/tuotekuvaukset/korkeusmalli-2-m) reports average vertical accuracy of 0.3 m in class I and 0.3–1 m in class II. Some offshore and eastern border areas lack coverage. The app cannot determine a quality class for a particular tap.
- **Japan.** Adapted from the Geospatial Information Authority of Japan [GSI elevation tiles](https://maps.gsi.go.jp/development/ichiran.html#dem) under the [GSI terms of use](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html). The app decodes [signed centimetres](https://maps.gsi.go.jp/development/demtile.html) and the missing-value mask, and interpolates DEM1A, DEM5A/B/C and DEM10B where available. Coverage varies by survey and island.
- **France.** [IGN RGE ALTI](https://geoservices.ign.fr/rgealti) via Géoplateforme raster WMS, layer `ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES`, [Licence Ouverte and service terms](https://geoservices.ign.fr/cgu-licences). The app requests 256 × 256 floating-point elevation grids in EPSG:3857 over the French Alps and Pyrenees. It converts valid heights to Terrarium PNG.
- **Norway.** Adapted from the Norwegian Mapping Authority (Kartverket) [DTM ImageServer](https://hoydedata.no/arcgis/rest/services/DTM/ImageServer) via bilinear Web Mercator exports. The app converts valid heights to Terrarium PNG. [Provider terms](https://www.kartverket.no/en/api-and-data/terms-of-use) and [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- **Canada.** Natural Resources Canada [HRDEM mosaic](https://open.canada.ca/data/en/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b), CanElevation Series. Contains information licensed under the [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada). The [WCS](https://datacube.services.geo.ca/wrapper/ogc/elevation-hrdem-mosaic?service=WCS&request=GetCapabilities) supplies the bare-earth DTM in Canada Atlas Lambert on a 1 m grid, with orthometric heights referenced to CGVD2013. The app interpolates the grid to Web Mercator. The published project footprints limit requests. A gap in a survey may still return an empty GeoTIFF.
- **Italy.** [Regione del Veneto – L.R. n. 28/76 – Formazione della Carta Tecnica Regionale](https://idt2.regione.veneto.it/condizioni_utilizzo_geoportale/) under IODL 2.0. The [regional GeoServer](https://idt2-geoserver.regione.veneto.it/geoserver/ows?service=WMS&request=GetCapabilities) supplies the Cortina 2 m and regional 5 m DTM bands. The app requests a numerical elevation ramp as lossless PNG, checks the encoding and averages subpixels. The regional boundary limits requests. Terrain may change abruptly at survey edges. The grid and its computed slopes are estimates.

Terrain hosts receive tile addresses or bounding boxes. Geographic filters limit requests. Missing samples fall back to a coarser model where available. Grid spacing, vertical datum and measurement quality can vary, particularly at coverage boundaries. The browser derives point heights, gradients and shaded layers from these sources.

### Radar, snow, observations and regional services

The browser may crop, reproject, classify or recolour imagery and convert measurement units. The application preserves links to the issuing service. Direct integration can vary by season, selected layer, geographic extent, provider availability and browser cross-origin rules.

| Coverage | Source and product | Operational notes |
| --- | --- | --- |
| Global and regional | [Weather data by RainViewer](https://www.rainviewer.com/) for recent radar | Keep visible linked credit. The [public API](https://www.rainviewer.com/api.html) targets personal, educational and small community projects. Cache frames and back off on errors |
| Global and regional | [EUMETSAT](https://view.eumetsat.int/) for Meteosat and global infrared composites. [NASA EOSDIS GIBS](https://www.earthdata.nasa.gov/data/tools/worldview) for NOAA GOES, JMA Himawari, VIIRS snow cover and GPM IMERG rain | Contains modified EUMETSAT Meteosat imagery, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Retain acquisition dates and product credits. A satellite snow index cannot determine snow depth |
| Finland and Europe | [FMI](https://en.ilmatieteenlaitos.fi/open-data-licence) weather observations, reflectivity, accumulation and precipitation type. [EUMETNET OPERA](https://www.eumetnet.eu/observations/) radar products | Preserve FMI and EUMETNET OPERA attribution and CC BY 4.0 links for open products. Indicate reprojection and colour changes |
| Nordic countries | [MET Norway](https://api.met.no/doc/TermsOfService) nowcasting and regional radar, [seNorge / NVE](https://www.senorge.no/) snow model products, [SMHI](https://www.smhi.se/data/om-smhis-data/villkor-for-anvandning) observations | MET Norway permits identified low-volume direct browser requests. Respect expiry, credit and application-wide traffic rules. High traffic requires a caching proxy. Keep this deployment low-volume or disable that feed if needed |
| Central Europe | [GeoSphere Austria](https://data.hub.geosphere.at/) and [MeteoSwiss](https://opendatadocs.meteoswiss.ch/) stations | Source: MeteoSwiss. Keep the corresponding station, observation time, provider and product attribution |
| Japan | [Japan Meteorological Agency](https://www.jma.go.jp/jma/en/copyright.html) AMeDAS, radar and nowcast, precipitation, snowfall and snow depth | JMA site terms refer to the Public Data License v1.0 with exceptions. The app reprojects and combines the images. Nominal grids of 250 m, 1 km and 5 km apply to separate products. None supplies 1 km model wind |
| US | [NOAA MRMS](https://www.nssl.noaa.gov/projects/mrms/), [NOHRSC](https://www.nohrsc.noaa.gov/nsa/) and USDA NRCS SNOTEL | Radar rate and type, snow analysis, snow water equivalent and station readings have different timestamps and units |
| Canada | [ECCC MSC GeoMet](https://eccc-msc.github.io/open-data/usage-policy/readme_en/) radar, rates and extrapolation, [Avalanche Canada](https://avalanche.ca/weather/stations) stations | Observe the MSC end-use licence and usage limits. No bulk or batch WMS retrieval. Preserve separate provider names |
| Many countries | [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/ASOS/) airport stations | A nearby airport can sit far below a ski area. Check the original network and observation time |
| Australia, New Zealand and the Andes | [Snowy Hydro](https://www.snowyhydro.com.au/), [Bureau of Meteorology](https://www.bom.gov.au/), [NIWA](https://niwa.co.nz/), [MetService](https://www.metservice.com/), [SINARAME](https://www.argentina.gob.ar/) and [MeteoChile](https://climatologia.meteochile.gob.cl/) | Includes external links, seasonal series and provider images. Coverage varies. A link does not grant permission to store, mirror or redistribute a chart |

### Avalanche information

[EAWS regional boundaries](https://regions.avalanches.org/), [avalanche.report](https://avalanche.report/), [Naturvårdsverket](https://www.lavinprognoser.se/) and [Avalanche Canada](https://avalanche.ca/) supply regional information where available. Switzerland credits the WSL Institute for Snow and Avalanche Research SLF, CC BY 4.0. Norway credits “Varsler fra Snøskredvarslingen i Norge og www.varsom.no”. The map summarises published ratings across time and elevation. Consult the original service for the complete bulletin, coverage and validity. Other countries may have links only.

## Software shipped with the site

OpenSkiWeather’s original code and documentation use the MIT licence in the repository root. Deployment includes a copy as `LICENSE.txt`. Third-party notices ship beside the files in `vendor/`. Keep the full notices with copies. Version numbers below are included where identified in the shipped code.

| Component | Purpose | Notice in `vendor/` |
| --- | --- | --- |
| [Leaflet](https://leafletjs.com/) 1.9.4 | 2D map | BSD-2-Clause, `leaflet-LICENSE.txt` |
| [MapLibre GL JS](https://maplibre.org/) 5.14.0 | 3D terrain | BSD-3-Clause, `maplibre-LICENSE.txt` |
| [Delaunator](https://github.com/mapbox/delaunator) | Sample triangulation | ISC, `delaunator-LICENSE.txt` |
| [GeoTIFF.js](https://github.com/geotiffjs/geotiff.js) | Raster decoding | MIT, `geotiff-LICENSE.txt` |
| [Proj4js](https://github.com/proj4js/proj4js) 2.15.0 | Projection conversion | MIT, `proj4-LICENSE.txt` |
| [Lucide](https://lucide.dev/) including Feather-derived icons | UI sprite | ISC and MIT notices, `lucide-LICENSE.txt` |

The project name and artwork identify this application. No endorsement by a listed provider is implied. Review bundled dependencies again when replacing minified files. Preserve any additional notices supplied by upstream.
