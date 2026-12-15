# OpenSkiWeather roadmap

These are proposed priorities. Use the acceptance checks to turn an item into an issue. Add measurements and a device or test environment before setting performance targets.

## 1. Cloudflare beta release

| Work | Acceptance check |
| --- | --- |
| Validate access | Open an invitation and reload. Check the manifest, 3D renderer, radar worker and ski index. Verify that a clean browser cannot fetch them without a session. A saved area reopens offline |
| Review provider terms for the new host | Record endpoint terms and attribution for every enabled basemap. Verify the browser origin works with representative weather and radar providers. Keep a working relief option if a provider is unavailable |
| Verify the handover | Publish a tested commit, record the URL and confirm the old site still works. Explain the new origin and re-download of offline packs before redirecting any users |
| Check release recovery | Revert a trial change on a development branch. Verify the prior assets and existing offline data still work after an upgrade |

## 2. Forecast quality and API usage

- **Retain local extremes across zooms.** Replay a fixed route in the Alps, Japan and the Nordics. Record point count, missed peaks, cache reads and weighted requests for fresh snow, temperature, precipitation and gusts. A retained in-view sample must keep its value at the same model and instant.
- **Expose sampling uncertainty.** Distinguish the model’s reference spacing from rendered sample spacing. For sparse or partially failed views, verify the legend and inspector communicate the gap.
- **Compare forecasts with observations.** Build on the existing previous-run comparison. Show station elevation, model elevation, lead time and count of matched observations. Suppress rankings when evidence is sparse.
- **Budget long sessions.** Replay a pan, zoom and return sequence across models and history windows. Measure foreground latency while idle sampling is active. Check throttling, recovery and conservative estimates on shared networks.

## 3. Field use

- **Phone 3D performance.** Record frame times, memory and context loss on representative Android and iOS hardware. Compare 2D and 3D on the same saved route. Reduce texture or mesh cost only where the trace supports it. Keep 2D usable after a failed 3D start.
- **Offline resilience.** Exercise interrupted refresh, inadequate space, expired forecasts and application upgrades on actual installed apps. Confirm a failed refresh preserves the previous readable pack.
- **Country borders and missing coverage.** Test overlapping Alpine and Nordic services, the Andes, Japan, Australia and New Zealand at the start and end of winter. Show the issuing service and validity on every warning. Keep links available where direct embedding fails.

## 4. Data maintenance

- Add repeatable station-directory and boundary imports with source URLs, dates, validation and licence notices. The ski database already has a builder. The other bundled inventories currently lack complete import scripts.
- Establish a reviewed cadence for ski-data refreshes. Compare feature counts, index integrity, visible map credits and the size of the download for a typical resort.
- Evaluate replacements for the [legacy Esri street and topographic services](https://www.esri.com/arcgis-blog/products/arcgis-living-atlas/announcements/sunsetting-legacy-basemaps) ahead of their scheduled December 2029 retirement. Compare labels, monochrome readability, attribution, permitted use, cost and browser access.
- Investigate higher-resolution wind data for Japan. Record an explicit public redistribution or browser-use grant, real grid spacing, model cycle and forecast horizon before adding a source. Radar resolution alone cannot answer this question.
