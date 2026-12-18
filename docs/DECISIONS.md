# Why OpenSkiWeather works this way

OpenSkiWeather started as a weather map of Finland. It now helps freeriders worldwide compare a ridge with the valley, check recent snowfall and take a forecast into an area without reception. Keep the interface and documentation in English. Use the [mountain and snowflake logo](../dist/openskiweather.svg). The older `luode-` storage names let existing installations keep their data.

These are the reasons behind current choices. Follow the [architecture](../ARCHITECTURE.md) for implementation details and the [roadmap](../ROADMAP.md) for open work. When a decision changes, update its rationale and the corresponding check.

## Keep the map readable on a phone

The weather layer needs the strongest colours. Start with **Monochrome** so roads, borders and place names remain useful under the overlay. Respect an existing basemap choice. A skier should be able to inspect a point with a mouse or a tap, understand the units and open help without relying on hover.

Desktop 3D was useful while phone panning was slow. Keep 3D optional and lazy. The [renderer](../dist/map.js) already reduces pixel density, mesh size and particle count on small screens. Before lowering quality further, compare the same view in 2D and 3D on a real phone. Check that the selected point, lifts, pistes and weather remain aligned after switching back. A narrow Chromium viewport tests layout but cannot establish phone GPU performance.

The WebGL map measures render intervals during mouse and touch drags separately from the weather animation. A desktop mouse drag with at least four intervals and a majority over 32 ms triggers 72% resolution on each axis for the next mouse press. Use the previous measurement because resizing during a drag stops the MapLibre gesture. Return to full resolution after settling or a cancelled press. Once reduced, stay there for subsequent drags while the mean exceeds 20 ms to avoid alternating at the threshold. Keep these measurements in memory. During movement, project the selected marker without synchronously sampling terrain depth. Recheck occlusion at rest. Hover uses the latest pointer per frame and reuses the terrain coordinate from the corresponding mouse event. See [motion tests](../tests/terrain-motion.test.cjs).

On phones, reserve a single bottom row for the time on the left and a horizontal colour key with units on the right. Keep both in place as the slider opens above them. Include the date for other days in the forecast time zone. Keep the model selector in **Layers** to free space below **Forecast**. A desktop with the layers pane closed still shows the model name. Keep live source credits, warnings and retry actions accessible.

Scroll the Layers pane as a whole so a swipe over a map layer or station moves the same list. Preserve the scroll position during updates and start at the top when switching tabs. Under **Terrain**, list the four ski layers below slope angle and aspect. Each has an independent toggle so switching groups leaves the chosen ski layers on the map.

Selecting a radar by name used to replace the forecast. Removing it could leave the layer settings empty. Show one Live or JMA image at a time and preserve the forecast selection and sampling queue. Label the forecast grid separately from the image scale and hide numerical forecast badges while adjusting an image. Check both the layer name and the plus button, then remove the image without leaving the tab.

Freeride and ski touring are optional layers so visitors can focus on pistes or isolate a route. A touring line can be an ascent. Keep its explicit use independent of difficulty, draw shared sections once in purple when touring is on and retain both uses in the point details. The [ski map tests](../tests/ski-map.test.cjs) check filtering, shared geometry and saved areas.

Route descriptions travel with the regional ski records so they also work without reception. Keep the original text and distinguish missing descriptions from older downloads that need an update. A line may describe only one section of a tour. Label the horizontal length accordingly and omit length for areas. Keep external pages out of saved areas and open them only when requested.

The ruler handles map taps until closed so measuring a path leaves the forecast point in place. Device location is a one-time request initiated by the user. The [browser checks](../scripts/check-browser.mjs) test the folded and expanded phone layout and use a simulated public location.

Show terrain elevation below the coordinates on every map, independently of the four optional weather readings. The forecast cell and the ground under the pointer can differ considerably on a ridge. Preserve zero and negative heights and leave gaps empty. [Elevation tests](../tests/inspection-elevation.test.cjs) cover a moving pointer, late responses and saved terrain.

A map zoom controls how much terrain to request for the viewport. For a single point, keep a fixed source grid so zooming alone cannot change the final height. Sample four pixel centres, including across tile edges. Use the same grid for the point gradient. Try regional data before Mapzen where covered. The background layer may be coarser, so show the point source and distinguish the temporary visible height with ≈.

All terrain consumers share provider requests, including cancellation and rate-limit pauses. Store separate source tiles so a transient fallback cannot hide a later high-resolution response. Size browsing storage automatically from browser quota and usage. Show actual usage estimates and evict least-recently-used tiles independently of saved areas. [Terrain tests](../tests/terrain-data.test.cjs) cover source selection, interpolation and cache behaviour. [Chromium checks](../scripts/check-browser.mjs) verify reuse after reload.

Keep browsing files for up to 180 days under the automatic storage budget. A read changes eviction priority only. A map tile validator describes one URL. Check expired tiles on demand and use regional inventories for ski files and [Sentinel-2 passes](../tests/satellite.test.cjs). Keep [hosted online maps](../tests/photo-tiles.test.cjs) out of saved areas. Preserve the independent, shorter forecast and observation lifetimes. A satellite pass represents a single observation in UTC. Never combine passes or change forecast time when browsing images.

## Preserve detail across zoom levels

Shared forecast views use validated URL fragments. Include only coordinates and display settings. Never include a saved pack, names of private places, access keys or the sender's query string. Opening a view does not change saved ski preferences. Live imagery follows current availability.

Space background batches farther apart as any reserve approaches. Charge shorter forecasts according to the requested days. Store exact deltas of scaled integers when the resulting series and its metadata take less space. Keep the previous array decoder, null values, original precision and expiry dates.

The original report was a patch of roughly **30 m/s wind** disappearing on zoom-out. A coarser grid can skip a known high value, leaving interpolation to smooth over the ridge. The same failure can hide a cold valley or a pocket of fresh snow.

- Reuse fresh, compatible samples across pans, zooms and reloads for **every forecast and history field**. Base mode can reuse finer points. It only turns off new refinement requests.
- Match sampling to the model grid where known. Min and Max describe available samples inside the view. A finer display cannot recover an unsampled peak. Keep a map estimate distinct from a point forecast and from a station reading.
- Show available data first. Refine in small batches after movement stops, leaving capacity for a new view or tap. An old request may warm the cache but must never redraw a newer view.

**Regression check.** Pick a model and hour. Zoom into a ridge, show samples, pan away, return, zoom out and reload. Reselect the same hour and model if needed. Check the original location while its sample is still fresh and in view. The value there should survive even if the wider view has a different maximum. Repeat with snow, temperature and a completed day of history. Compare reuse and weighted calls in **API**. Switch models and confirm the old model's values disappear.

Start with [grid tests](../tests/grid-detail.test.cjs), [cache tests](../tests/weather-cache.test.cjs) and [model tests](../tests/models.test.cjs). The [cache limits](../dist/weather-cache.js) are shared across models. Measure misses, evictions and storage before increasing them. Browser diagnostics estimate local demand. Other devices can share an IP and a batch can consume multiple calls.

A fixed hourly expiry could download the same six-hour model run repeatedly. Use the [provider's availability timestamp](https://open-meteo.com/en/docs/model-updates) plus its recommended ten-minute replication delay. Initialisation identifies the run. Conversion can finish before the API serves the result. Keep the previous run during replication, retry late metadata at ten-minute intervals and respect longer provider cooldowns. Cap extensions at one hour past the expected switch. Best Match uses the latest eligible release among the estimated sources at each coordinate. Missing metadata limits reuse to an hour. A known earlier deadline still applies.

Removing samples as soon as a new run arrived erased local extremes while the map waited for a replacement. Keep compatible saved values visible until two update intervals have elapsed since acquisition. For Best Match, take the shortest candidate interval at each point. Use one hour for an unknown interval. Check display deadlines locally even during outages and remove only the expired samples. Refresh the selected point and active grid in the background under the existing detail budget. Retain the old acquisition time through network errors and quota pauses. Never mix models or forecast generations when adding columns. [Model run tests](../tests/model-runs.test.cjs) cover regional cutovers, delayed replies, failed updates and saved previews for all models.

Waiting for every batch left the map blank on slow connections. Show one partial frame while the rest arrives and defer availability decisions until the load completes. Centre-first ranking left the edges sparse during quota pauses. Distribute each pass across the view and visit each coarser level before proceeding to 4 × 4 and 8 × 8 in Fine. Keep the foreground reserve, per-batch quota check and Base option.

The browser's rolling estimate can pause sampling for hours even when the provider would accept a request. **Retry** wakes the existing queue and overrides only the hourly or daily estimates blocking that view. Preserve the usage log. At the minute reserve a manual retry may request one location. Keep the reserve for every automatic batch. A new view or HTTP 429 cancels the override. Retain successful samples and respect the provider countdown before retrying missing locations.

Requesting 20 hourly variables at every map point used much of the available quota for hidden fields. Request the inputs for the visible layers and their animations, retaining the time series for scrubbing. Fill missing columns on demand without extending the life of earlier data. The configurable pointer readout is a single location. Its optional rows must never expand the entire map request. Test model isolation, supplements after a layer change, unknown fields and a return to a cached layer.

Refine near strong changes only after preserving broad coverage. Use the already requested temperature, snow or wind values at the selected time. Compare wind components so directions either side of north stay close. Keep Auto within 64 additional points and preserve the native grid floor. The [grid tests](../tests/grid-detail.test.cjs) compare a flat field with an isolated peak.

## Separate snow, sunlight and uncertainty

GPU support alone does not predict speed. A separate worker runs a small synthetic horizon test after startup and compares every cell with the reference implementation. The median of three warm runs includes terrain uploads and readback. Reuse the ranking for at most a day in the current tab. The map can start without waiting. Skip mismatches, timeouts and lost devices and replay on the next verified engine. Preserve the original synchronous path when the worker cannot be started. The benchmark does not change how other layers render. See [engine tests](../tests/sun-engines.test.cjs) and [browser checks](../scripts/check-performance.mjs).

The 72-hour snow indicators use model weather and a bounded lookback. Surface air above freezing is a proxy for thaw. Strong wind with recent cold snow suggests possible transport. Neither measures snow stability. Keep unavailable inputs distinct from dry or calm conditions. A missing wind value must leave a complete snowfall sum intact.

Compare named models only when requested. A multi-model call can consume quota for each model. Match the same 48 hourly intervals in UTC and exclude incomplete totals from the median and range. The result describes disagreement among the available models.

Calculate clear-sky sunlight in the browser. The point calculation checks each five-minute interval of the local calendar day. A 5 km horizon limits tile traffic and computation. Show incomplete terrain and label the cloud-weighted duration separately. In a saved area use only saved terrain and weather. Keep interpolation and analysis in workers and drop superseded frames during scrubbing. See [mountain tests](../tests/mountain.test.cjs) and [browser checks](../scripts/check-browser.mjs).

Keep sunlit areas transparent on the shadow layer so underlying snow and terrain colours remain readable. Shade the whole view lightly at night and label it. Show cumulative clear-sky hours on a separate exposure layer. Sample at 15-minute midpoints from local midnight to the selected time or the end of that calendar day, including shorter and longer days at daylight saving transitions. A missing line of sight makes the affected total unknown. Keep cumulative counts in memory for the current projection and date so time changes can reuse the work. Limit the 2D exposure grid to 200 intervals along its longer edge and reuse the projected mesh in 3D.

## Reuse live data without changing observation time

Repeated pans and page reloads can download the same large radar scan. Cache timestamped weather images and selected station responses separately from offline packs. Use the full request identity and retain acquisition metadata for validation. A disk hit keeps its original deadline. Exclude warning feeds and personal nowcast queries from the live disk cache. Honour shorter provider cache rules, discard failed reads and keep the map working when device storage is unavailable. See [live cache tests](../tests/live-cache.test.cjs) and the [browser checks](../scripts/check-browser.mjs).

Prepare one frame ahead during image playback, including any coverage mask or worker projection. Commit pixels, observation time, model hour and inspection values together. A delayed frame extends the previous display interval. Pause, camera movement and a new selection must invalidate superseded work. Keep transparent pixels transparent when replacing the previous frame. For forecasts and history the grid already contains multiple times, so draw each complete colour field in one pass. See [playback tests](../tests/imagery.test.cjs).

Manual scrubbing can jump straight to either end of the timeline. Give the selected frame priority, then work through all available times in both directions, favouring the last drag direction. Load one frame at a time with up to three concurrent tile requests. Leave the last 20 of the 90 RainViewer requests per minute for foreground use and resume when space opens. Respect provider expiry, backoff, visibility and data saving settings. Skip speculative ECCC WMS requests.

Many small tiles can fill an entry count before they use much space. Allow up to 4,096 live entries within the adaptive live budget. Estimate the next frame from observed payload sizes to avoid continually evicting earlier frames. Keep distant tiles and radar files compressed in up to 4 MiB of memory. Project at most three scans including the selected one, scoped to the current camera. Coalesce rapid forecast and history input events before drawing the next screen update. See the [long timeline browser check](../scripts/check-browser.mjs) and [scan tests](../tests/imagery.test.cjs).

## Explain which data the skier is seeing

| Question | Decision and check |
| --- | --- |
| Which model should I pick? | Rank by local coverage, requested field, forecast horizon and grid spacing. Describe why a model fits. Claims about accuracy need matched observations. Test the same point near a domain edge and beyond the last valid hour. |
| Why is Freezing level unavailable? | Explain a confirmed missing field or incomplete window. A timeout leaves support unknown. Keep zero valid and independent terrain and imagery usable. See [layer tests](../tests/layer-support.test.cjs). |
| What fell over the last two weeks? | Keep point history and daily overlays on the same local calendar. Check a 14-day period across a clock change, including the final midnight. Distinguish model history from observations and rolling totals from complete days. |
| Does Japan have 1 km wind? | The 1 km layer is precipitation. The 250 m radar and 5 km snow products are separate images. JMA MSM supplies 5 km numerical forecasts by default in Japan when no manual choice applies. See [JMA tests](../tests/jma.test.cjs). A finer wind feed remains an [open question](../ROADMAP.md#4-data-maintenance). |

Use the [regional coverage guide](../README.md#regional-coverage) and [provider register](../DATA_SOURCES.md) when extending the map. Where direct browser access or permitted use is unclear, link to the issuing service. A research-only feed needs explicit permission for this public project. Preserve the source and validity of regional warnings. A mapped piste or slope angle cannot tell a skier whether a route is open or safe.

## Keep field use independent of hosting

Aim for zero recurring hosting and data costs within provider limits. Keep the portable app in `dist/`. Browsers fetch data directly, so the app needs no weather backend. The Cloudflare Worker controls entry to the hosted beta. Weather requests do not pass through it.

- **Offline use.** Restore the last browsed view when reception drops. Show partial coverage separately from saved areas. Browsing entries can expire or be evicted. Share immutable files and keep saved references in the same transaction as the area. Test [storage pressure](../tests/device-store.test.cjs) and upgrades in [Chromium](../scripts/check-browser.mjs). A deliberately saved area must survive routine pruning and an interrupted update. Test a real pack in airplane mode, then check that expired weather leaves the terrain readable. A change of origin requires a new download.
- **App updates.** Repeated visits used to download the whole app and an expired forecast. Keep the entry page and version check fresh, give unchanged assets stable content-based URLs and revalidate mutable inventories. Restrict HTTP caching to the private browser cache. Verify [offline upgrades](../tests/asset-cache.test.mjs) against both legacy and current filenames and keep the previous shell usable if a download fails.
- **Publishing.** GitHub `main` is the single release source. Keep the source public and the hosted beta invitation-only. There is no separate deployment branch. The [subdirectory tests](../tests/pages.test.cjs) protect portability. They do not require enabling GitHub Pages. Keep the original ChatGPT Sites permissions independent.
- **Verification.** Use the [local release checks](../CONTRIBUTING.md#release-checks) and [access tests](../tests/access.test.mjs). A green GitHub check verifies the candidate locally in CI. Confirm an actual release in Workers Builds separately. Keep real invitations, credentials and private locations out of this public repository.
