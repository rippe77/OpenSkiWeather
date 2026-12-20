# How OpenSkiWeather works

OpenSkiWeather is a static web application. [dist/](dist) contains the editable source and the files served to browsers. No build process fetches forecasts or assembles pages. A separate [ski data builder](scripts/build-ski.mjs) regenerates a dataset when maintainers choose to refresh it.

## A camera move

```mermaid
flowchart TD
    A["Pan or zoom ends"] --> B["Choose a sampling grid for the view and model"]
    B --> C["Reuse matching memory and IndexedDB samples"]
    C --> D["Fetch missing coordinates in batches"]
    C --> E["Render available samples"]
    D --> E
    E --> F["Refine after the camera settles"]
    F --> G["Merge samples and redraw the surface"]
    G --> H["Map, point estimate and sample extrema"]
```

[map.js](dist/map.js) waits 300 ms after movement before requesting the next grid. When a complete surface is unavailable, the map can draw one early preview from cached points or the first returned batch. Only the completed load can change layer availability. [weather.js](dist/weather.js) and [history-map.js](dist/history-map.js) maintain separate request state. A newer view cancels queued work and invalidates obsolete render results. An already-started shared download may populate the cache without replacing the current view.

### Where a number comes from

- **Model selection.** [models.js](dist/models.js) describes forecast domains, projections, nominal spacing and lead times. [model-chooser.js](dist/model-chooser.js) checks eligible models when the picker opens. Ranking favours usable coverage and local detail. It does not measure forecast skill. Best Match is the general default. Japan can select JMA MSM automatically until the user chooses a model.
- **Base grid.** Regional grids map the viewport into reference-grid coordinates and choose a stride. Other models use a world-aligned grid with power-of-two spacing and an approximate model spacing floor. Panning reuses shared nodes. The number of points varies with view, model and latitude.
- **Refinement.** [grid-detail.js](dist/grid-detail.js) incorporates compatible samples from earlier views even in Base mode. Auto uses up to 64 extra locations. A broad pass precedes extra points along strong temperature, snow and wind gradients. Contrast is measured in the displayed fields at the selected hour when refinement starts. Fine progressively divides each base interval by 2, 4 and 8 up to the model spacing limit. The first idle delay is 450 ms. Subsequent batches wait 200 ms. Each batch has up to 12 forecast points or 10 history points, subject to estimated headroom. Sample markers and Min/Max describe available samples in the viewport. An unsampled local maximum can still be missed.
- **Surface.** A base grid cell supplies weighted neighbours. Delaunator triangulates retained and new points for the refined surface. Screen-space rendering and [point inspection](dist/inspection.js) share those samples. Values outside valid coverage and incomplete inputs remain missing. Point forecasts can replace a labelled map estimate.
- **Time and units.** Match rows by Unix seconds even across time-zone boundaries. Wind direction wraps through north, so blend vector components. Keep snowfall in cm, snow depth distinct from fresh snow, liquid precipitation in mm, wind in m/s and temperature in °C. Field conversions and display units live in [weather.js](dist/weather.js).
- **Availability.** [layer-support.js](dist/layer-support.js) checks actual fields and complete accumulation windows. Changing the model can disable a layer. Missing input and an unsuccessful request have different UI semantics.

## Rendering and data ownership

[index.html](dist/index.html) loads classic scripts in dependency order. They share bindings in one page. [app.js](dist/app.js) wires events and starts the app after the modules load. [style.css](dist/style.css) handles desktop panels and the mobile layout.

| Responsibility | Files in `dist/` | Behaviour |
| --- | --- | --- |
| Forecast point | `weather.js`, `forecast.js`, `inspection.js` | Coordinate forecast, timelines, elevation comparison and hover or tap readouts |
| Point analysis | `point-analysis.js`, `analysis-core.js` | Rolling snow indicators and six-hour blocks, hourly snowfall comparison by named model and local sun intervals |
| Computation | `analysis-queue.js`, `analysis-worker.js`, `analysis-core.js` | Separate queues for the interpolated weather surface, shadow raster and point analyses. Each runs one job and keeps the latest waiting job. The same functions run locally if workers are unavailable |
| Particles | `particles.js`, `map.js` | Transfer a dedicated canvas to a worker where supported. Reuse trail buffers and adjust particle counts to measured drawing costs. Local Canvas drawing provides the same animation if worker startup fails |
| Terrain overlays | `terrain-worker.js`, `terrain.js`, `contours.wasm` | Queue visible tile jobs, skip cancelled work and share derivatives for up to six recently used height tiles. Select the contour engine separately from sunlight |
| Sun, shade and exposure | `sun-overlay.js`, `mountain-sun.js` | Share one Terrarium height field from decoded tiles or a saved pack. Trace sunlight up to 5 km. The worker draws instantaneous shadows and caches cumulative counts of sunlit quarters for one projected view and local day |
| Solar acceleration | `performance.js`, `sun-engines.js`, `sun-gpu.js`, `sun.wasm` | Compare complete daylight batches in an isolated worker. The solar worker reuses the terrain buffer, up to 12 shadow masks and the current daily series. The point worker keeps a bounded horizon cache for identical ray paths on the last terrain mosaic |
| Shared forecast | `map-link.js` | Restore validated coordinates before Leaflet starts. Apply a supported model and known layers before grid loading. A URL fragment carries the view and cannot grant access |
| History | `history.js`, `history-map.js` | Completed local days and map statistics for 7, 14 or 30 days |
| Terrain | `map.js`, `terrain.js`, `terrain-data.js`, `terrain-cache.js`, `relief.js` | Leaflet and canvas in 2D, lazy MapLibre GL JS and software fallback for 3D, decoded elevation for slope and aspect |
| Ski layers | `ski-data.js`, `ski-map.js` | A zoom-11 spatial index selects regional files for lifts, pistes, freeride and touring. The renderers filter shared geometry by use. Offline areas save every available use regardless of layer visibility |
| Outdoor | `outdoor-data.js`, `outdoor-cache.js`, `outdoor-map.js`, `feature-info.js` | Select regional sources and bounded queries, retain separate point and line records, render on canvas or MapLibre and reuse the ski line picker. Public feature details keep source descriptions and English versions together. The weather grid is independent |
| Route profiles | `route-analysis.js`, `route-profile.js` | Sample each separate line by horizontal distance. Share one terrain mosaic with the sunlight worker and read weather from the active forecast grid. Abort tile work on close and discard superseded results |
| Personal GPX tracks | `gpx.js`, `gpx-map.js` | Read GPX locally, preserve track breaks, project lines and points on canvas or drape them on MapLibre terrain. One saved visibility switch covers all files |
| Map tools | `map-tools.js` | One-shot device location, metric scale, multi-point distance and the phone timeline |
| Imagery | `jma.js`, `live-data.js`, `local-maps.js`, `imagery.js` | Region selection, provider clocks, reprojection, legends and cached frames |
| Raster processing | `radar-worker.js` | Decodes selected regional products off the UI thread, with GeoTIFF.js and proj4js loaded when needed |
| Observations | `observations.js`, `live-panel.js`, `bulletins.js` | Nearby stations, previous-run checks, public provider links and published warnings |
| Help | `layer-help.js`, `index.html` | Layer definitions, coverage limits, licensing and safety context |

The history map uses the selected point’s time zone throughout a view. Daily temperatures use the start of each hour. Precipitation, snowfall and peak gusts use the period ending at the following hourly timestamp, including the next midnight. A local day can contain 23, 24 or 25 hours. Incomplete periods must not produce reassuring totals.

Imagery has its own acquisition and forecast times. JMA imagery uses Japan Standard Time. Other image feeds can display UTC. A coloured image pixel can represent a range or category. Changing imagery never changes a model’s numeric grid resolution.

The weather worker keeps one array of interpolation indices and weights. Its inputs include the camera projection, model and clip, ordered sample positions and base-grid holes. Time steps and layer changes supply packed values. Retired colour and flow buffers can be transferred back after their replacement is displayed. The map uses a single canvas for sample dots and keeps extreme labels in the DOM. Rolling snow indicators are cached by hourly series and requested column.

The radar worker keeps the most recent source-pixel lookup for the same source geometry and viewport. It reads a new scan and its own missing-data value on every frame. Satellite projections use a bounded cache of 17 × 17 meshes keyed by map address, UTM zone, origin and resolution. A capture date never supplies pixels to another capture.

After a cacheable image is visible, `imagery.js` works outward through the selected timeline for that view. It shares in-flight reads with manual selections. Nearby tiles stay decoded. More distant tiles and radar files stay compressed until needed. Worker projections include the matching samples for point inspection. Changing layers or moving the map drops projections and stops background work. A bounded list of recent payload sizes and deadlines helps skip repeated background work and estimate whether another frame will fit. Foreground reads always verify the actual data and its expiry.

## Storage and request budgets

[Terrain data](dist/terrain-data.js) serves Leaflet, both 3D renderers, [sun analysis](dist/sun-overlay.js), inspections and offline downloads. Map requests use the display zoom capped by source. Large sun mosaics and offline areas have their own bounded, coarser grids. Source PNGs stay compressed on disk. IGN float grids, Veneto DTM and Kartverket and NRCan GeoTIFFs are converted to Terrarium PNG. The TIFF decoder loads on demand. A fallback never replaces the missing provider's data in storage.

[Regional surveys](dist/terrain-surveys.js) request at most two tiles per origin at a time. NRCan exports the native 1 m grid with a one-cell margin for interpolation. Veneto WMS uses an explicit 16-bit colour ramp with a step of about 0.18 m and a 3 × 3 subpixel average. Encoding precision is independent of survey accuracy. Empty survey tiles can be retried after six hours. Direct survey tiles and their fallbacks have independent cache keys.

To refresh [survey coverage](dist/survey-coverage.js), extract the [Canadian DTM footprints](https://ftp.maps.canada.ca/pub/elevation/dem_mne/HRDEMmosaic_mosaiqueMNEHR/Metadata_HRDEMmosaic_mosaiqueMNEHR_DTM_MNT.gdb.zip) and download the [Veneto boundary](https://idt2-geoserver.regione.veneto.it/geoserver/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=rv%3Ac0104031_regione&outputFormat=application%2Fjson&srsName=EPSG%3A4326) outside the repository. Run `python3 scripts/build-survey-coverage.py /path/to/metadata.gdb /path/to/veneto.geojson` with GDAL Python bindings. Only this maintenance step uses GDAL. Bump the asset and shell versions after a change.

One [Mapterhorn](https://mapterhorn.com/data-access) 512 px WebP at zoom n covers four 256 px display tiles at n + 1. Cache its original bytes once under the provider coordinates. The decoded height grid counts four times toward the 12 MiB memory limit. Leaflet, MapLibre and saved areas receive 256 px crops or resampled grids. The camera reaches zoom 20 while the terrain grid stops at 18. The [regional index](dist/terrain-coverage.js) records a search ceiling per zoom 6 archive. To refresh it, download [download_urls.json](https://download.mapterhorn.com/download_urls.json) outside the repository and run `node scripts/build-terrain-coverage.mjs /path/to/download_urls.json`. Bump the asset and shell versions after a change.

The [point readout](dist/inspection.js) starts on tap or after a 200 ms hover. It samples a small neighbourhood at a fixed source zoom, even across tile edges. Bilinear interpolation uses pixel centres. The local gradient yields slope and downhill aspect. A missing corner triggers the next source for the whole neighbourhood. Offline reads use only saved blobs. Terrain adds no forecast fields or weather requests.

| Store | Contents and lifetime |
| --- | --- |
| Memory in [weather-cache.js](dist/weather-cache.js) | Up to 600 recent sample entries plus in-flight request sharing |
| IndexedDB `luode-weather` | Shared target of 24,000 entries across model namespaces. Forecasts and elevations follow model availability. Display ends after two update intervals. Routine storage pruning keeps a 24-hour ceiling. Point history and multi-model comparisons use one hour. History grid summaries use 24 hours |
| IndexedDB `luode-weather/requests` | Rolling request records for diagnostics. Entries include labels, timings, estimated weights and status codes |
| Session and local storage | View, manual model choice, last verified update per source, basemap, ski and Outdoor preferences, recent point forecasts and radar budget, with different lifetimes |
| IndexedDB `luode-live` | [Live cache](dist/live-cache.js) for selected public observations and dated weather images. At most 4,096 entries. Frame metadata expires with its payload. Prune expired records and evict oldest first |
| IndexedDB `luode-offline` | [Device storage](dist/device-store.js) for replaceable terrain, ski, Outdoor, hosted basemap and Sentinel-2 data and protected area snapshots. All five browsing categories share up to 80,000 records. Evict by last use across categories. The [terrain cache](dist/terrain-cache.js) also keeps 48 recent decoded entries in memory. Remove browsing entries after 180 days and respect earlier provider deadlines |
| IndexedDB `luode-gpx` | Imported files keyed by a digest of their original bytes. Store lossless gzip when smaller and retain bounds for on-demand decoding near the camera. Only an explicit deletion removes a file in the app |
| Cache Storage `luode-shell-*` | Versioned app assets for offline startup |

The app checks the browser's storage estimate on startup and at most once per 30 seconds during writes. It leaves the smaller of 256 MiB or 20% of the site quota as headroom. The target for browsing data is the smallest of 8 GiB, 30% of quota and a third of the remaining space above that reserve. With no estimate it uses 96 MiB. No space is preallocated. A quota error halves the target for the session.

The [map file codec](dist/device-store.js) uses native gzip streams outside IndexedDB transactions for ski and Outdoor JSON, region and station directories, satellite catalogs, pass lists and raw image ranges. PNG, JPEG and WebP images bypass gzip. Store the smaller payload and charge its actual bytes. Read old plain files directly and compact eligible browsing files on access only if the stored file still matches. Decoding recovers the original bytes before range checks or JSON parsing. The compressed ski file can also back a pinned area. A conversion leaves the original age and any saved references intact.

The three databases share that target. The map pool and live cache report payload bytes. Forecasts use an estimate of 8 KiB per point. Each database can borrow all unused capacity. When demand exceeds the target, keep smaller stores at their current size and divide the rest equally among the busy ones. Rebalance after committed writes, coalescing cleanup under pressure. This is a soft limit across independent transactions. The browser's site estimate includes the shell, saved areas and storage overhead.

Schema version 2 of `luode-weather` builds a separate spatial index from primary keys without reading hourly arrays. Each forecast or history namespace is isolated. Narrow views query neighbouring zoom-10 columns and check exact bounds including wrapped longitudes. Wide views scan the selected group. All point writes and removals update the index in the same transaction. Schema version 2 of `luode-live` maintains transactional byte and record totals, expiry and acquisition indexes and a frame-layer index. Only the upgrade scans the full metadata table.

The map pool merges the oldest entries from the five last-use categories within one transaction. Read-only lookups batch promotions for 300 ms or 128 keys. An eviction flushes promotions before selecting victims. Promotion never renews expiry. Eviction removes a file only after checking remaining catalog references and saved-area pins. The browser checks expiry on access and scans metadata in batches at startup.

[Contours](dist/terrain.js) use the same height grids as slope and aspect. Local gradients convert vertical offsets into approximate pixel distances for line smoothing. Fade crowded lines and emphasize every fifth line. Static northwest light provides contrast even where snow obscures texture. Leaflet and MapLibre share the tile renderer. Software 3D uses the same shading function on its scene grid.

[Basemap definitions](dist/topo-maps.js) fix provider URLs, credits, extents and native zoom limits. The selector uses the regional bulletin country lookup and a simplified South Tyrol outline. At zoom 10 and closer it samples nine points to offer both sides of borders. Recheck the menu when the country directory loads and when the camera settles. Keep the country directory for up to 180 days for offline selection. Station directory expiry is unchanged.

[Hosted map tiles](dist/photo-tiles.js) share on-demand work across Leaflet, MapLibre and software 3D. A fresh exact match needs no request. The browser can conditionally revalidate each expired visible URL. One changed tile cannot establish a neighbouring tile's freshness. Offline startup, panning and zooming preserve the selected basemap. Check memory and IndexedDB for an eligible exact response first. On a gap, use a key inventory to locate tiles from the same style up to two zooms finer or five zooms coarser. Crop or combine them only for display. In offline browsing, cached relief can fill the remaining gaps. Never persist a composite under the missing tile address. In 2D a slow response can replace a cached preview in the same canvas. Provider restrictions take precedence. Access updates LRU order, while a successful replacement resets the age. Cleanup at startup releases expired files only when no other catalog record or saved area references them.

[Satellite selection](dist/satellite.js) uses [Earth Search metadata](dist/satellite-data.js) for a small region. The latest list is fresh for one hour, winter and past lists for three days. The single Sentinel-2 basemap combines loaded dates by overpass ID in acquisition order. Latest and Best winter share the picker and keep separate catalog keys. Older links using either preset as a basemap still open the selected pass. [The range cache](dist/satellite-cache.js) coalesces identical compressed blocks and accepts only bounded partial TIFF responses. [A worker](dist/satellite-worker.js) reads the appropriate pyramid level, checks local snow and cloud classifications for winter candidates and projects UTM pixels onto Web Mercator tiles. Adjacent granules must belong to the same pass. The centre tile is prepared before committing a new date. Changing date cancels outstanding work. A short freshness period triggers an online check for the same range. After a network failure or offline, an eligible dated block remains usable for up to 180 days from acquisition, subject to provider revalidation and stale-use limits.

An optional [encoding worker](dist/satellite-pack.js) converts one decoded 8-bit RGB tile at a time to WebP at quality 0.92. A lossless alpha channel preserves the Sentinel no-data mask. The queue shares the 36 MiB decoded block cache and drops evicted jobs. Headers, classification rasters and other TIFF layouts keep their original bytes. A smaller WebP replaces the original range atomically under its existing key, size accounting and expiry. Late conversions cannot restore evicted entries. On decode failure an online client can fetch the exact TIFF range again.

Version 2 imports the earlier `luode-terrain` cache and still reads self-contained saved areas. A SHA-256 digest identifies each immutable file. The browsing catalog and the saved area manifests reference the same terrain and regional ski files. Saved areas can also share identical weather snapshots. The compressed, expiring weather point cache stays independent. The manifest, file references and saved-area index commit atomically. Removing the last catalog entry and saved reference releases a file.

The `luode` prefix predates the OpenSkiWeather name. Storage is partitioned by browser origin. A new hostname starts with separate storage. Two paths on one hostname can share IndexedDB and cache names, even though worker registration scopes differ.

A sample key combines its group with coordinates rounded to four decimal places. Groups distinguish model, forecast, point history and map history. Map history adds the reference time zone and final local date. The time selector reuses the loaded series. Never refresh the timestamp of a whole grid using just the newest row.

[model-runs.js](dist/model-runs.js) shares one in-flight metadata check per source in the tab. It schedules the next check from the last API availability plus the reported interval. A visible tab checks its local deadlines once a minute. Best Match takes the latest cutoff across candidate sources for each coordinate. A mixed-region batch checks each reply separately so requests started before a switch cannot overwrite newer samples. No model check runs for a saved offline area.

Display and reuse have separate deadlines. A compatible previous forecast can appear while a replacement loads or the provider is unavailable. The map tracks individual acquisition times, including finer samples retained across zooms. Saved rows keep their original timestamps. They cannot satisfy an update, supply columns for a newer run or complete an offline pack.

At each location, request only the missing columns for the selected layers, including inputs for derived values and particle motion. Group points with matching gaps into one request. A hover requests its visible metrics independently. Full point forecasts and offline packs require all columns. Merge hourly columns only for the same model and identical UTC time arrays, keeping the oldest timestamp. History merges daily summaries within the same date window. An unrequested column conveys no information about model support.

[api-monitor.js](dist/api-monitor.js) estimates forecast cost from locations, models, fields and days. It records errors, handles provider cooldowns and shares updates via BroadcastChannel where available. The weather cache allows up to two concurrent sample batches. The same monitor records station feeds, image requests and raw radar downloads with zero forecast weight. The panel groups requests by provider and reports per-page live reuse separately. The diagnostics panel has no authoritative view of other devices, provider accounting or the entire application’s quota.

## Offline startup

1. [offline.js](dist/offline.js) registers [sw.js](dist/sw.js) automatically during an online visit and checks the shell. [Browsing offline](dist/browse-offline.js) saves the last map parameters locally. On a settled basemap view it can prepare up to twelve coarse elevation tiles for a shaded backdrop. It skips this work on a data-saving or 2G connection.
2. [Area controls](dist/area-tools.js) capture a rectangle in normalized Web Mercator. The planner tests model coverage, keeps custom forecast bounds exact and rounds terrain requests out to whole tiles. [Saved maps](dist/area-maps.js) render bounded OSM vectors locally and snapshot a single Sentinel-2 pass as WebP where supported. [Regional maps](dist/area-local.js) intersect the selection with country and provincial outlines. The saved zoom can differ from the elevation zoom. In 2D the renderer increases the canvas resolution for finer data. Both views crop coarser maps and combine finer tiles over relief. The [Swiss worker](dist/swiss-offline.js) reads range requests from PMTiles archives or reprojects LV95 winter sheets to the map grid. The 2D and software 3D views use the same local files. The 3D overview downsamples adjacent saved elevations. Updates retain terrain and model. Weather-only updates also retain the previous map files and routes.
3. The app validates the shared forecast horizon and commits a usable overview, including available ski and Outdoor groups independently of visibility. The earliest applicable model expiry can shorten the seven-day window.
4. [Detail levels](dist/area-levels.js) iterate each source from coarse to fine. The planner computes tile counts from the bounds. Batches of up to 16 tiles commit file pins, address records and progress together. Array keys in the existing data store separate these records from string overview IDs. Opening an area reads its overview and progress. Panning loads individual files on demand. A missing tile falls back to the matching part of its nearest saved parent. A resume skips committed addresses. Deletion releases the overview and detail pins atomically.
5. Failed navigation redirects to `?offline=browse`. Offline browsing restores the last view and reads compatible cached data. A 401 still reaches the user online. Explicit area IDs and `?offline=latest` open the cached shell and saved pack directly. Expired weather leaves the terrain available. Browser storage may still be cleared.

The hosted installer downloads a fresh entry page and compares each asset with the previous shell. It verifies the first 80 bits of SHA-256 against the new filename, including when migrating from query-versioned files. It copies matching bytes, downloads missing or changed files and removes the previous shell only after successful installation. A failed install discards the incomplete shell. The installer leaves saved areas and weather databases alone.

Deployments must preserve relative URLs. Update the shell version for shell changes, keep the asset list and query versions aligned, and test upgrades with an existing pack. See [release checks](CONTRIBUTING.md#manual-checks).

## Hosted invitation flow

The map in `dist/` remains self-contained. Cloudflare serves the beta at the origin root. [The Worker](worker/index.js) runs before the static asset binding for every request. It serves a minimal, same-origin [invitation page](worker/invite.js) without loading third-party code. Missing or invalid secret configuration fails closed.

A guest follows `/invite#key=…`. The browser removes the fragment from its history entry and submits the 32-byte invitation as base64url in the body of a same-origin POST to `/session`. The Worker verifies the invitation with HMAC-SHA-256. It signs a host-bound, expiring session under a separate message prefix and sends a Secure, HttpOnly, SameSite=Lax cookie for up to 90 days. Separate per-group signing secrets allow selective revocation. No account database or per-user tracking is required.

The entry page, invitation flow, service worker, build metadata, unversioned scripts and errors use `private, no-store`. After authorisation, the browser can cache content-addressed subresources and ski chunks privately for up to one year. Station inventories, region boundaries, the ski index and direct navigation to versioned assets require revalidation. The Worker forwards validators to the asset binding so an unchanged file can return 304. Cacheable responses vary by cookie and fetch mode.

The offline service worker explicitly saves the authorised shell on demand. A denied online request returns 401. An authorised device can keep using previously downloaded files offline after access is withdrawn. The public source and independently hosted copies remain accessible.
