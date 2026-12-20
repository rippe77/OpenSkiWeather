# <img src="dist/openskiweather.svg" width="46" height="46" alt=""> OpenSkiWeather

**Mountain weather for freeriders, worldwide.** Track incoming snow, check the wind at lift opening and compare conditions from valley to summit. Explore terrain in 3D and save the map and forecast before you lose reception.

**We recommend Google Chrome.** Full browser release checks run in Chromium. Separate performance and fallback checks cover both Chromium and Firefox.

[Run locally](#run-locally) · [Snow and wind](#snow-and-wind) · [Terrain](#terrain-and-ski-maps) · [Models](#choosing-a-model) · [History](#weather-history) · [Live data](#live-data) · [Offline](#offline-on-a-phone) · [API](#cache-and-api-diagnostics) · [Development](#development)

![Wind gusts over the Mont Blanc massif with animated trails, a 32.3 m/s maximum sample and the Plan de l’Aiguille forecast](docs/screenshots/chamonix-gusts.webp)

*Chamonix, France · 20 December 2026, 00:00 CET. The forecast at Plan de l’Aiguille shows 6.1 m/s wind from the southeast and gusts of 32.3 m/s. Compare **Wind** with **Wind gusts** before you pick an hour to head up.*

> [!IMPORTANT]
> These screenshots show examples captured in December 2026. Check the latest local avalanche bulletin, its validity period, resort closures and conditions on the ground before heading out. An unshaded area can mean missing data. A mapped line says nothing about whether a route is open or safe.

## Run locally

The map runs in a browser. It needs no build step, application server, database service or private weather API key. Serve [dist](dist) with any static HTTP server. With Python 3, run this command from the repository root.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open [the local map](http://127.0.0.1:8000/). On Windows, replace `python3` with `py -3`. Use HTTP on localhost or HTTPS on a deployed site. Opening the HTML file directly breaks data loading and offline storage. Connect to the internet for the first visit and for fresh data.

**Hosted beta.** Open your full invitation link once while online. The browser removes the invitation from the address bar and keeps a secure session for up to 90 days. Keep the link private. A different device, a separate app profile or cleared cookies may require it again. The public source can be hosted independently. See [beta hosting and invitation setup](CONTRIBUTING.md#host-the-private-beta).

**Check your version.** Open **ⓘ** or tap the version in the **API** panel. The hosted app shows the first 12 characters of the Git commit and the build time in your device’s time zone. **Matches server version** means this tab matches the deployed app. If a release failed, both may still show an older commit. Use **Check again** after a deployment and **Reload app** if the versions differ. Saved maps show their cached app version without contacting the server.

## Map tools

On phones, the side controls keep the compass, GPS and 3D within reach. Tap **⋯** for **Measure**, **Share** and the 3D angle controls. When GPS is on, speed and altitude take the top row between Layers and Forecast. Zoom buttons and the forecast crosshair move into **⋯**. Pinch to zoom as usual.

- **Share map** (chain icon) opens a link you can copy. Check the map centre and forecast pin before sharing. The link includes their coordinates, zoom, model, selected forecast hour, basemap, layers, opacity, ski overlays and the 2D bearing or 3D camera angles. The forecast window can change and live imagery opens at its latest available time. The link grants no access to the private beta. It excludes invitations, saved areas and measurements.

- **GPS** (arrow) starts continuous location updates. Tap again to stop. Use HTTPS or localhost and allow location access in your browser. The blue marker shows the latest fix. Its arrow shows direction of travel when available. Dragging the map pauses automatic centring while GPS stays on. Use the target beside the speed to resume following. The main crosshair still returns to the selected forecast point.
- **Compass** points north with its red tip. Drag the compass horizontally or use its left and right arrow keys. Tap it to reset north up in either view. You can also turn two fingers on the map or drag with the right mouse button in 2D. The bearing carries across 2D and 3D.
- **Measure distance** (ruler) lets you tap two or more points without moving the forecast pin. Pan or zoom to continue, choose **Undo** to remove a point and close the tool to clear the path. The total is horizontal distance. It excludes elevation gain and trail bends between taps.
- **Layers → Terrain → Import GPX** adds tracks, routes and waypoints from a UTF-8 GPX 1.0 or 1.1 file (up to 10 MiB and 100,000 points). Use **GPX tracks** to show or hide all imports together. The browser remembers this setting. **Saved tracks → View** fits the map to a file and leaves the forecast pin in place. Distance excludes gaps between track segments. Ascent and descent use the recorded elevations where complete.
- **Scale** shows metres or kilometres at the map centre. In a tilted view it is approximate and varies across the screen.
- **Elevation** appears below the coordinates when you hover or tap, including on weather and history maps. The source appears beside the height. A leading ≈ marks a temporary estimate from the displayed map. Once loaded, the same coordinate uses the same four surrounding terrain samples at any map zoom. The forecast model can use a different elevation. A dash means terrain data is unavailable. Saved areas use their own terrain tiles offline.
- **Map layers → Readout** lets you choose up to four extra readings for hover and tap. Active layers appear first. The default choices are wind, air temperature, new snow and snow depth. Select **Wind gusts** to add gusts. The browser remembers your choices.
- **Phone timeline** shows the selected forecast hour at bottom left in the forecast location’s time zone. A date appears for other days. Tap the time to open the days, slider and playback controls above it. Tap again to close. The browser remembers your choice.
- **Phone map key** shows the horizontal colour scale and units at bottom right, on the same row as the time. Open **Layers → Weather model** to check or change the model.

### Outdoor layers

Open **Layers → Outdoor** and select any combination. The choices stay on the map when switching weather layers, survive reloads and travel in shared links. Outdoor is off by default. Local sources follow the map centre. The list shows only local resources relevant to this region.

- Zoom 10 shows marked hiking, winter hiking, snowshoe, Nordic skiing, snowmobile, mountain biking and via ferrata routes at the same scale as pistes. A wide or tilted view may show only the central area. In Switzerland, **Closures & detours** shows reported closed sections in red and diversions in teal. Verify the current notices with the source. In British Columbia, **Historic trails** shows historical records only. Some lines may be impassable, inaccessible or no longer present.
- Zoom 11 adds huts, wilderness huts, chalets, cabins, shelters, campsites, fireplaces, drinking water, springs, peaks, passes and viewpoints. Tap a symbol for source notes, the retrieval time and **Weather at this point**. Zoom closer to separate overlapping symbols. Check reservations, access and seasonal availability with the operator. Water quality and flow can change.
- Zoom 14 adds smaller trails, trailheads, parking, footbridges and fords. Outdoor data varies by region. Missing symbols can mean missing coverage. Neither a mapped route nor the absence of a closure indicates that travel is permitted or safe.

**Outdoor → Snowmobile routes** combines worldwide OpenStreetMap coverage with the Finnish LIPAS inventory. Purple lines show designated routes and pink lines show other trails or mapped access. Orange highlights reported permits or fees. Dashed teal marks sections with reported ice crossings. Tap a line to open its profile and details. Finnish records distinguish official routes (*moottorikelkkareitti*) from other trails (*moottorikelkkaura*). The map can miss restrictions and ice crossings. Check permission, closures and ice conditions locally before travelling.

Saving an area includes available snowmobile routes automatically. The Finnish inventory downloads on demand and works from cache even if Overpass is unavailable. Worldwide coverage depends on the records loaded for each area.

In Finland, **Outdoor → Wilderness huts** shows open huts (autiotupa), day huts (päivätupa), reservable huts (varaustupa) and rental huts (vuokratupa) from zoom 10. Tap the symbol to check its type and other nearby records. One building may have separate open and reservable rooms. A day hut is for daytime use. Confirm access and bookings with the operator. **Shelters** covers lean-tos and other shelters separately.

Hover over a symbol or route for a preview. Tap a symbol for full details, or tap a line and choose **Route description** or **Route details**. Hut records can include beds, booking requirements, drinking water, heating and other facilities. Missing information means unknown. **Other records within 30 m** lets you inspect nearby symbols individually. Finnish site details may give the total length of a whole trail network.

The original name and text stay visible alongside any English supplied by the source. When a description has no English version, the app can use an installed browser translation model. Otherwise, check the source language and choose **Translate to English** to send the public text to MyMemory. The app caches the result on this device. Check important information against the original.

Tap a line to analyse the connected section. **Along the route** in any GPX, ski or Outdoor profile looks for mapped places within 150 m. Distances follow the recorded order, skipping gaps. The offset is straight-line distance from the track. A nearby building may be separated by a cliff or river. Select a row to inspect the point and move the profile cursor. Very long tracks use places in the current view and report partial coverage.

Outdoor uses the browser's shared map cache. It can reuse overlapping windows when offline. Saving an area requests all available Outdoor groups, including places and access points. You can turn layers on later. Check saved coverage before a trip. Cached attributes and source translations work offline. To obtain new fields in an older saved area, update the area online. Extra Finnish site details and generated translations use the browsing cache and can be evicted separately. External pages, reservations and current closure information require a connection. See [sources and licences](DATA_SOURCES.md#outdoor-layers).

### GPS in the field

The GPS strip shows device speed in km/h and GPS altitude in metres. Tap the strip to see accuracy, course, coordinates, approximate distance, elapsed time and fix age. A dash means the device did not supply the reading. GPS altitude can differ from mapped terrain elevation. A fix older than 30 seconds turns grey. Keep the page visible and the screen awake.

**Keep screen on** in the GPS strip requests a [screen wake lock](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API) for this session. It prevents automatic sleep while **Active**. The phone can release it to save power. The app requests it again on returning to the map if still selected, and releases it when GPS stops. Keeping the screen on and tracking continuously use more battery.

A locked screen or another app in the foreground can pause location updates, including in an installed PWA. For continuous screen-off recording, use a native GPS recorder with background location access and import its GPX later.

Open a route profile to see estimated distance to the route, remaining distance and ascent in profile order. The estimate uses the closest sampled segment. It may pick a different branch at a crossing. Travel time assumes your current speed and appears only near the route while moving. Check your route and conditions independently.

Select **Record GPX** to start a local recording. **Save GPX** ends the recording and keeps GPS running. **Stop GPS** also saves an active recording. A gap longer than 30 seconds starts a separate segment. A recording saves automatically at 70,000 fixes. Find the file under **Layers → Terrain → Saved tracks**. If browser storage fails, download a backup from the GPS strip.

While recording, the app saves new fixes locally about every five seconds and when the page becomes hidden. If the browser closes unexpectedly, opening the app again restores the last successful checkpoint to **Saved tracks**. Recovery requires IndexedDB and Web Locks. It keeps GPS off. Recent fixes can be lost and no track can be reconstructed for periods without GPS. Use **Save GPX** before closing.

On the ordinary online map the first fix sets a forecast point and sends rounded coordinates to weather services unless you are measuring, viewing a route or have moved away. Later fixes move the marker independently. Following can request new map tiles and weather grids. The browser remembers recent points and the map view. Check the centre and pin before sharing. Shared links exclude tracking state and GPX files. GPS also works inside saved areas without changing the saved forecast.

### Route profiles

Tap a visible GPX track, Outdoor line, ski touring route, freeride line or piste, or choose **Layers → Terrain → Saved tracks → Profile**. The map highlights the selected section. Move the pointer or drag across the elevation chart to follow it on the map. You can also use the arrow keys. **Fit** brings the section into view. The chevron folds the statistics away. **Point** opens the weather reading at the cursor and selects it as the forecast point.

- Distance is horizontal. A dashed vertical mark separates track segments. Ascent and descent follow the stored direction and skip gaps. The climb estimate assumes 300 vertical metres per hour. It excludes flat travel, descent and breaks.
- A complete GPX elevation series supplies heights and totals. Otherwise the profile uses terrain where available. The map's slope angle measures the hillside under the path, so a traverse can cross steep terrain while gaining very little height. **Over 30°** estimates the distance on slopes steeper than 30°. Sampling can miss steep pitches. Check local conditions and avalanche bulletins.
- Choose **Direct sun** to see potential hours of clear-sky sunshine at each point on the selected day. **Mean sun** averages these hours by distance. The calculation uses the displayed time zone, a 5 km terrain horizon and 15-minute intervals.
- **Temperature**, **Wind** and **Snow depth** use the available interpolated forecast grid at the selected hour. Switch on the matching map layer for more coverage. Grey marks missing colours. The profile makes no point forecast requests. Terrain and sunlight can load elevation tiles for the surrounding area. Offline, recorded GPX heights and available terrain remain usable.

### Keeping your GPX files

Use the same site address and browser profile to reopen your tracks offline. The app keeps the original files without an expiry date, separately from saved areas and the map cache. Importing the same bytes again keeps one copy. **Saved tracks → Download** saves an exact backup, including timestamps and extensions. **Delete** asks for confirmation.

The app requests persistent browser storage after import. A browser can decline the request, evict data under storage pressure or discard it when a private session ends. Clearing site data removes the files. Keep a backup outside the browser.

Import runs on your device. Shared map links omit GPX files but include the map centre. Viewing a track online can request maps and weather for that area. Choosing **Along the route** can send a rounded geographic window around the route to outdoor data providers. The app keeps the GPX file and its individual vertices on your device. For offline use, prepare the underlying map separately.

## Snow and wind

### How much snow will fall before the first lift?

1. Search for a resort, town or coordinates such as `45.902, 6.884`. Open the empty search box for 15 mountain destinations. Click or tap the map to move the forecast point.
2. Choose **Snow → Snow forecast**. Set the timeline to the start of the window and choose **24h**, **48h** or **72h**. To look back from lift opening, use **New snow** and choose **6h**, **12h**, **24h**, **48h** or **72h**.
3. Add **Wind** with **+**. Select an active layer to adjust its opacity or read its colour scale. Play the forecast hour by hour, drag the time slider or jump back to **Now**. The pause button beside the colour scale stops the moving trails independently.
4. Open **Forecast → Elevations**. Enter three heights in metres above sea level and choose **Update elevations (m)**. The comparison keeps the coordinates fixed and requests the forecast at each elevation.

![Snow forecast with wind trails and a three-column comparison of temperature, wind, gusts, snow and visibility near Chamonix](docs/screenshots/snow-and-elevations.webp)

*At noon on 19 December, the forecast ranges from +4.2 °C at 1,370 m to −9.3 °C at 3,170 m. Over the next 24 hours it gives 0.3 cm of snow at the lower elevation, 6.9 cm in the middle and 12.7 cm at the top.*

### Which hour looks best?

Open **7-day forecast** to compare local days. The green line shows mean temperature. Switch the bars between **Snowfall** and **Precip.** Select a row to see hourly weather. The map keeps the same local time if the model covers it. Drag across the chart, use the arrow keys or pick an hour card to change the map time. Hover to preview values. **All days** brings back the daily chart.

### Where will the most snow fall?

Choose **Full period → New snow → Show on map** in the forecast panel. For a single day, select its row or choose **Day**. For one hour, pick an hour card or choose **Hour**. The value beside the selector is for the selected point. The map uses the same interval across the whole view, in that point’s time zone.

The full period starts at local midnight today, including hours that have already passed. If the model ends early, the panel marks the last day with an asterisk and shows the cutoff time. The summary and map include the available part of that day. A missing hour within the interval leaves the result blank.

Switch layers to compare new snow, precipitation, mean temperature, lowest temperature, highest temperature or peak gust. A single hour has one temperature reading. Play or scrub through days or hours on the map, select **Full period** for the whole forecast or use **Back** to return to your original layers at the selected time.

<details>
<summary>See the hourly forecast for Sunday in Chamonix</summary>

![Saved forecast at Plan de l’Aiguille with Sunday 13 December selected. The chart shows 0.4 cm of snow from 15:00 to 16:00 local time.](docs/screenshots/hourly-forecast.webp)

The point panel shows snowfall for the previous and next 24 hours relative to the selected time. Daily totals use local midnight to midnight, so they can differ from either rolling total.

</details>

### Layer guide

| Find out | Layers and units |
| --- | --- |
| Where the wind is strongest | **Wind** and **Wind gusts** at 10 m above ground, in m/s. Trails travel downwind. The point panel names the direction the wind comes from. |
| How much snow is falling or already on the ground | **Snowfall** in cm/h, **Snow forecast** and **New snow** in cm, **Snow depth** in cm including older snow. Settling, wind and melt affect depth. |
| Where rain may reach the snowpack | **Precipitation** in mm/h includes snow as water equivalent. **Rain on snow** shows rain and showers where the model had snow cover one hour earlier. |
| Where the rain–snow transition may sit | **Air temperature** at 2 m and **Wet bulb** in °C. **Freezing level** and **Snow line** are separate heights above sea level in metres. |
| Whether the ridge may be in cloud | **Visibility** in km, **Cloud cover**, **Low clouds**, **Mid clouds** and **High clouds** in %. **Cloud base est.** uses temperature and dew point to estimate height above ground. **Sunshine** gives minutes in the preceding hour. |

Wind, gusts, precipitation and snowfall have animated overlays. Hourly gusts, precipitation and snowfall refer to the preceding hour. Hover over a layer or tap its information button for a definition. A dimmed option explains which field or time window is unavailable. A dash means a missing or incomplete value. Zero is a valid forecast.

## Point analysis

Pin a point or open **Forecast**, then choose **Snow · Models · Sun**. Set the time on the map first. The card uses the point’s local time zone when available. Elevation and downhill aspect come from the terrain model. Aspect is omitted on slopes below 5°.

- **Snow · 72 h** looks back from the selected hour. It shows new snow, liquid rain after the last snowy hour, hours above freezing, hours with wind above 10 m/s and model sunshine. Expand **6-hour history** for totals and peaks. These are model values, including future hours if you move ahead. A dash means some inputs were missing.
- **Models · 48 h** compares new snow after the selected hour. It loads only when opened and uses a single multi-model Open-Meteo request for snowfall. Each named model counts towards the provider quota. The range and median include only models with 48 complete hourly values. A short run gets a dash. The models may use different terrain heights and share inputs.
- **Sun & shade** shows local intervals of direct sun for the selected date. The clear-sky estimate checks the sun every five minutes against terrain within 5 km. The cloud-weighted estimate multiplies each interval by the clear fraction of the sky from the existing forecast. Actual sunshine also depends on cloud position and thickness.

The **Snow** menu includes four indicators for the same 72-hour window.

| Layer | What it counts |
| --- | --- |
| Snow since last thaw | Snowfall since the last hour above 0 °C, or all 72 hours if there was no thaw |
| Rain on fresh snow | Rain and showers within 24 hours after a snowy hour, counting each rainy hour once |
| Freeze–thaw cycles | Returns below 0 °C after a period above 0 °C |
| Wind transport potential | Hours above 10 m/s with snow in the current or previous 23 hours and no thaw since that snow |

These are weather indicators. Air temperature can differ from snow temperature. Wind transport, snow stability and route safety require local assessment.

Choose either sunlight layer under **Terrain**. Use **+** to combine them with each other or with snow, slope angle or aspect.

- **Sun & shade** shows mountain shadows in dark blue at 40% opacity by default. Sunlit slopes stay transparent. Drag the timeline to see shadows move. At night the map dims slightly and shows **Night**. Adjust **Opacity** to change the shading.
- **Sun exposure** estimates hours of direct sun. **To selected time** counts from local midnight to the time on the timeline. **Full day** covers the entire selected date. Both use the forecast time zone and sample the terrain every 15 minutes. Hover or tap to read the hours, including values above the colour scale’s 12 h limit.

Both layers assume clear skies and use the solar angle at the centre of the view. Clouds, trees, buildings and ridges beyond 5 km can reduce actual sunshine. Zoom in for finer terrain. Gaps can occur near saved area edges. A dash in the readout means the estimate is unavailable. The browser may download elevation tiles online. Both layers reuse them as you move through time and require no additional weather data. Offline they use only the saved terrain.

## Terrain and ski maps

Open **Layers → Basemap** to change the background in 2D or 3D. **Esri Mono** is the default. Choose **OSM Mono** for a greyscale OpenStreetMap or **Outdoor Topo** for coloured trails, roads, forests and water over shaded terrain. Both styles share the same vector tiles. Switching between them reuses the map data you have already loaded.

**Topographic** uses Esri cartography. **OpenTopoMap** is a separate worldwide contour map. Choose **Satellite** for ground imagery or **Shaded relief** for terrain with 100 m contours. Zoom, recenter on the pin, hide either side panel or use full screen. In **3D**, rotate the map, adjust **Tilt** and reset the bearing to north. Phones use a lighter 3D view. Switch back to 2D for faster panning on slower devices.

Open **Layers → Basemap → Winter map** at zoom 10 or closer. Each time you open the map it runs **Best winter** on Sentinel-2 imagery for the area. A shared link or offline view with a specific capture keeps that date when available. On a phone, tap the satellite date between the weather clock and the colour key. Tap again to fold the controls. Both clocks keep their own time. Opening either slider closes the other on a phone.

- **Contours** adds elevation lines and gentle hillshading without changing the capture or the selected weather layer. On any basemap, tap **+** beside **Layers → Terrain → Contours**. Tap the name to adjust opacity. The overlay stays on when you switch fields or basemaps. You can also toggle it under **History layers**. Line intervals narrow from 500 m to 10 m as you zoom in. Every fifth line is darker. Lighting is fixed from the northwest. Use **Sun & shade** for time-dependent shadows.
- **Latest** checks for the newest available pass over the map centre, even when cloudy. Publication can lag behind acquisition.
- **Best winter** looks for a snowy, well-lit view in the two most recent local winter seasons. It checks up to four candidates for clouds, cloud shadow and snow or ice around the map centre. The selected scene can be months old. Check its date before interpreting the snow.
- The arrows and slider browse the available captures in UTC. **Earlier** loads older dates. Shared links include the selected pass. Native colour pixels are 10 m. Zooming closer magnifies them. Clouds, terrain shadow, polar night and gaps in coverage can obscure the ground.

The separate **Satellite** option keeps the high-detail Esri photography.

Winter map saves space by compressing viewed Sentinel-2 colour blocks in the background. The first download and the snow and cloud classifications stay unchanged. A cached view can have small colour differences. Older blocks are eligible when you view them again. If WebP encoding is unavailable, the browser keeps the original blocks.

### Local basemaps

Open **Layers → Basemap** at zoom 7 or closer. The **Local maps** section follows the map view independently of the forecast pin. Near a border you may see both countries. Choose a map manually. Leaving its area or zoom range restores the last global basemap. A local map can have gaps at the edge of coverage.

| Location | Map choices |
| --- | --- |
| Finland | **MML Topo** at zoom 11+ uses the 2025 map series. **MapAnt** shows laser-derived orienteering detail with 2.5 m contours at close zooms. Vegetation and paths may be out of date. |
| Mainland Norway | **Norway Topo** and the traditional **Norway Raster** |
| Switzerland | **Swiss topo**, **Swiss aerial** and **Swiss Winter**. The winter colours do not show current snow conditions. |
| France, Austria, South Tyrol, Spain | **Plan IGN**, **Austria**, **South Tyrol** and **IGN Spain**, each within its own area |
| Japan | **GSI Japan** at zoom 9+, with Japanese labels |
| Canada and USA | **Toporama** and **USGS Topo**. Check the printed units on the US map. The app's own elevations remain in metres. |

![The Nants piste in 3D with slope bands, lifts and a point card reporting 36.4 degrees, south aspect and 1,644 m elevation](docs/screenshots/nants-3d.webp)

*Brévent–Flégère, France. Hover over a piste or tap it to pin the reading. Here the card identifies Nants, its mapped grade and the terrain and weather at that point.*

- **Zoom** reaches level 20 in 2D and 3D. A feature appears eight times larger than at level 17. Each layer stops downloading at its native limit. Further zoom enlarges the available pixels. If a detailed Esri satellite image is missing, the map can crop a wider view of the same location.
- **Terrain detail** follows the map zoom. Tap or hover to see the elevation and its source. Point readings use the finest available grid supported for that location, even on a zoomed-out map. The slope and aspect in the card can therefore differ from the visible layer. A temporary estimate from the map is marked with ≈.
- **Slope angle** shades terrain from 30° in five-degree bands, with a final band at 45° and above. **Slope aspect** shows the downhill direction for slopes of at least 5°. The 3D view exaggerates height by 15%. Angle calculations use the original elevations. Short steep sections can disappear between samples.
- Open **Layers → Terrain** and tap the name or the **+** beside **Lifts**, **Pistes**, **Freeride** or **Ski touring**. A check mark shows each active layer. Your choices stay visible on the map when you return to Weather or Snow. Zoom in for station markers, route names and smaller features. **Ski map legend** compares European, North American and Japanese piste grades. Grey indicates an unknown grade.
- **Freeride** shows orange dashed routes and shaded areas. **Ski touring** uses purple, including on shared sections. Both start off and remember your selection. Touring routes may mark ascents only. Check local access, closures and avalanche bulletins before heading out.
- Tap a route line or area and choose **Route description** to read the original text. Most features have no written description. **Route details** still shows available elevations and, for lines, the horizontal length of the selected section. A section may cover only part of a trip. Online, you can also open OpenSkiMap and any linked websites.
- The [ski map snapshot](dist/ski/index.json) contains 30,778 lifts, 104,604 lines and 12,781 polygons. The app loads regional files as needed. Coverage varies and the data contains no live lift status.

<details>
<summary>Elevation sources and ski area coverage</summary>

[Mapterhorn](https://mapterhorn.com/) combines public elevation surveys. The app uses its regional grids from zoom 13. It also reads surveys directly in Japan (GSI from zoom 12), the French Alps and Pyrenees (IGN from zoom 14), mainland Norway (Kartverket from zoom 14), the Veneto Alps (from zoom 15) and Canada (NRCan from zoom 17). A tap or hover checks the finest local grid independently of the camera zoom. [Mapzen](https://registry.opendata.aws/terrain-tiles/) supplies worldwide terrain. Where regional grids run out, global data may miss ridges, gullies and short steep sections.

| Region | Nominal horizontal spacing of available sources |
| --- | --- |
| Finland | National Land Survey of Finland 2 m via GeoCubes and Mapterhorn, including Lapland and the eastern ski areas |
| Sweden, Norway | Lantmäteriet and Kartverket 1 m where available on the mainland |
| Iceland, Scotland | 10 m in Iceland, local 1 m surveys in Scotland |
| Alps | Austria and Bavaria 1 m, Switzerland 0.5–2 m, France 0.5–5 m, Slovenia around 1 m |
| Italy | Veneto DTM 2 m near Cortina from zoom 16, 5 m around Civetta and Marmolada from zoom 15. Other areas include Aosta 2 m, South Tyrol 2.5 m, Trentino 5 m and TINITALY 10 m |
| Pyrenees | Spain 2 m with some 0.5 m surveys, France 0.5–5 m |
| Central Europe and the Tatras | Slovakia 1 m, Poland 1–5 m, Czechia 5 m, parts of Romania 0.5 m |
| USA, Canada | USGS 10 m and regional 1 m. Canadian HRDEM 1 m at locations including Revelstoke, Fernie and Mont Tremblant, plus 2 m via Mapterhorn. Gaps remain on Whistler Blackcomb and around Banff |
| Japan | GSI 1 m DEM1A where surveyed, including points at Niseko, Rusutsu and Hakuba. Zoom 13 and above tries the lidar surveys first. Other grids have 5 or 10 m spacing |
| New Zealand, Australia | Regional 1 m in New Zealand, 5 m in Australia and 2 m in parts of Tasmania |
| Elsewhere | Mapzen with variable source detail and a global Mapterhorn backup based on Copernicus GLO-30 |

These are source grid spacings. The delivered pixel spacing depends on latitude, zoom and coverage. For example, a 512 px tile at provider zoom 14 near Levi samples the 2 m Finnish model about every 1.8 m. Interpolation adds no survey detail. Vertical error varies with source and terrain. Check the [coverage map](https://mapterhorn.com/coverage), [source licences](https://mapterhorn.com/attribution) and [provider register](DATA_SOURCES.md#maps-and-terrain).

The Mapterhorn map covers its own archive. Direct surveys can be newer. Check the source beside a point height. Recently viewed fine terrain can be reused offline from the browsing cache. A saved area retains its own grid at up to zoom 14.

</details>

<details>
<summary>See which way the slopes above Les Praz face</summary>

![Slope aspect colours over the Flégère and Brévent lifts and pistes, with a north, east, south and west legend](docs/screenshots/flegere-aspect.webp)

</details>

## Choosing a model

Open **Layers → Weather model** for the map centre, or choose a model from **7-day forecast** or **History** for the forecast point. The picker checks availability, shows the provider, nominal grid and remaining hours, and flags gaps for the selected layer or period. Open the information icon for a model’s coverage and intended use.

**Best Match** blends forecasts automatically. **Local pick** favours a regional model that covers the requested field and time. To compare two models, keep the same pin, hour and layer and switch between them. The choice applies to the map, point, elevation comparison and history. Leaving a model’s region switches back to Best Match with a notice.

<details>
<summary>Explore all 25 model choices plus Best Match</summary>

![The forecast model picker in the French Alps, showing ICON CH2 as the local pick for gusts 103 hours ahead](docs/screenshots/model-selection.webp)

| Coverage | Forecasts in the catalogue |
| --- | --- |
| Global | IFS HRES, IFS 0.25°, AIFS, GFS, ICON Global, UKMO Global, GEM Global |
| Alps and central Europe | ICON CH1, ICON CH2, C-LAEF, ICON-D2, AROME HD, AROME, ICON 2I |
| Northern and western Europe | MET Nordic, UKV, DMI HARMONIE, KNMI NL, KNMI Europe, ICON-EU |
| North America | HRDPS West, HRDPS, RRFS, HRRR |
| Japan | JMA MSM, selected automatically in Japan unless you have made a manual choice |

The [model catalogue](dist/models.js) defines the regional grids and nominal forecast lengths. The ranking reflects coverage and grid spacing. Forecast accuracy varies with the weather and terrain. For a check against measurements, try [station comparisons](#checking-a-forecast-against-a-station).

</details>

### Why do values change when I zoom?

Hover for an interpolated **Map estimate**. Hold still or tap for a **Point forecast** at those coordinates. A point request can resolve a different model cell or elevation. Read the label below the values to see which source you have.

The map samples the current view at a spacing suited to the model. It aligns regional samples to the reference grid and reuses matching data from earlier pans and closer zooms. The map requests the fields needed to draw the active layers and their animations across the timeline. Switching layers adds missing fields at each location. For example, new snow and snow forecast both use the same hourly snowfall series. History has its own grid.

| Grid detail | What happens when the map stops moving |
| --- | --- |
| **Base** | Keeps the initial grid and any compatible cached samples. Useful on a slow connection. |
| **Auto** | Spreads samples across the view and gives priority to sharp changes in the displayed weather, up to 64 additional locations. |
| **Fine** | Progressively samples each base cell at 2 × 2, 4 × 4 and up to 8 × 8 where the model allows. The bar shows progress towards the additional sample locations. |

Fine can use thousands of weighted API calls for a wide view. Choose **Base** to stop extra requests. A smaller field list lowers data transfer and can reduce weighted calls. Switching to a new field may still need another request.

**Quota pause** reserves room for navigation and point forecasts. Sampling resumes automatically when capacity returns. Select **Quota pause** or its circular arrow to retry the current view despite the browser's hourly or daily estimate. If the minute reserve is reached, a click tries just one location. An Open-Meteo rate limit (HTTP 429) pauses sampling again. A countdown replaces the arrow until you can retry. The usage estimate stays intact.

Select the sample count to reveal the locations. **Min** and **Max** centre the map on the lowest and highest available samples in the view, including points under the panels. A local peak between samples can still be missed. Zooming cannot increase the forecast model’s native resolution.

## Weather history

**History** covers the last **7, 14 or 30 completed days**, ending yesterday in the forecast point’s time zone. Switch the chart between precipitation and snowfall, follow the temperature line and select a table row to inspect individual hours. These are hourly model estimates. For measured conditions, use **Live → Stations**.

| Which day brought the snow? | Where did it fall? |
| --- | --- |
| [![Fourteen days of temperature and snowfall at Plan de l’Aiguille, with the largest snowfall on 10 December](docs/screenshots/chamonix-history.webp)](docs/screenshots/chamonix-history.webp) | [![New snow across the Mont Blanc massif on 10 December, with a grid estimate at the pointer](docs/screenshots/daily-snow-map.webp)](docs/screenshots/daily-snow-map.webp) |
| The model estimates **22.3 cm** over 14 days at Plan de l’Aiguille, including **12.8 cm** on 10 December. | Choose **Show on map → New snow** and select 10 December. The highest sample in this view is **24.3 cm**. |

Play the days in sequence, scrub to a date or select **Full period**. Map the precipitation and snowfall totals, mean temperature, lowest low, highest high or strongest gust. Daily and full-period totals use different colour scales. The time zone on the timeline applies to the entire map.

## Live data

Open **Live → Maps** to follow a front. In Japan, JMA radar, precipitation, snowfall and snow depth appear first. Find AMeDAS observations under **Live → Stations** and the JMA MSM forecast under **Weather model** in the Weather tab. Choose one image sequence, adjust its opacity and combine it with terrain or a forecast layer. Play the frames, scrub to a time or return to **Live**. Look at the image timestamp as well as the model hour. The **Satellite** basemap shows the ground. **Satellite clouds** uses infrared images to track cloud systems day and night.

Selecting a Live image keeps your active forecast layers. The colour scale and opacity follow the selected image. **Grid detail** identifies the forecast variable and units for the samples, minimum and maximum. To see the image alone, turn off the forecast layers. To return to the previous layer's settings, remove the image using its check mark.

Once the selected image appears, the map starts loading the rest of the timeline for the visible area, nearest times first. Dragging the timeline gives your chosen time priority. This can use extra data even if you never press **Play**. Large images, cache space and provider limits can prevent the full series from loading. Background loading skips ECCC imagery and pauses when the browser reports Data Saver, a 2G connection or a hidden page.

During playback the map prepares one image ahead. On a slow connection the current image and its time stay visible until the next image is ready. If a frame fails, playback stops and **Retry** is available. The map flags partial coverage and leaves missing tiles empty.

![JMA snow depth over Hokkaido with the Niseko Annupuri pin, a colour scale in centimetres and the Japan Standard Time timeline](docs/screenshots/hokkaido-snow-depth.webp)

*Hokkaido, Japan · JMA analysis for 16 December 2026, 00:00 JST. The colours show snow depth in 5 km cells. Hover or tap a shaded cell to read its range. The wind and temperature readings still come from the selected forecast model.*

### Regional coverage

The menu follows the map centre. **Live → Sources** opens the local services, including links and provider charts where a direct overlay is unavailable. Coverage, update times and seasonal availability vary.

| Area | Maps, observations and local services |
| --- | --- |
| Worldwide, where covered | RainViewer radar and coverage mask, Meteosat, GOES and Himawari infrared imagery, global cloud mosaic, VIIRS snow cover, IMERG satellite precipitation and airport observations. Snow cover indicates the presence of snow. Satellite rain may arrive hours late. |
| Finland and the Nordics | FMI radar and 1–24 h totals, Luosto and Kaunispää precipitation type, FMI and SMHI observations, MET Norway radar, and seNorge snow depth, water equivalent, wetness and 24/72 h new snow. |
| Alps and Europe | EUMETNET OPERA radar and hourly totals, MeteoSwiss and GeoSphere Austria observations and regional avalanche services. |
| Japan | **JMA Radar** at 250 m over land, up to 30 minutes ahead. **JMA Precipitation** at 1 km. **JMA Snowfall** over 3, 6 or 24 h and **JMA Snow Depth** at 5 km. Hourly products extend up to six hours. AMeDAS stations and a separate 5 km JMA MSM forecast. |
| US and Canada | NOAA MRMS precipitation rate and type, NOHRSC snow depth and water equivalent, SNOTEL stations, ECCC rain, snow, precipitation type and radar extrapolation to 72 minutes, plus Avalanche Canada stations. |
| Andes and Patagonia | Satellite products and links to SINARAME, MeteoChile and mountain reports for Argentina and Chile. Ground radar coverage is limited. |
| Australia and New Zealand | Compare Snowy Hydro survey seasons, open Bureau of Meteorology stations and radar, and view NIWA mountain snow charts and local service links. |

**Live → Next 3h** plots precipitation and available gusts at the map centre or a tapped point. The source label identifies a MET Norway radar nowcast of up to two hours, Austria’s INCA nowcast or an Open-Meteo forecast in 15-minute intervals. Some model values are interpolated from hourly data.

### Checking a forecast against a station

Open **Live → Stations**, choose a variable and select a map marker or list entry. Check the station’s distance, reporting time and elevation where supplied. Depending on the network, you can inspect temperature, wind, gusts, snow depth, water equivalent and fresh snow over **24, 48 or 72 hours**.

<details>
<summary>Compare three forecasts with FMI observations at Laukukero, Finland</summary>

![Muonio Laukukero temperature observations and mean absolute errors for IFS, MET Nordic and GFS over 25 matched hours](docs/screenshots/laukukero-observations.webp)

Choose **Compare forecasts · 24 h lead** for temperature, wind or gusts. The app matches archived forecasts issued roughly a day earlier to reports within 30 minutes. Here IFS 0.25° had the smallest mean absolute temperature error over 25 matched hours. Rankings can change with the station, elevation and time window.

</details>

### Avalanche bulletins

**Live → Avalanche** shows published warning regions in 2D where supported. Select a region for the issuer, validity period, elevation bands, aspects and avalanche problems when available. Coverage includes parts of Europe and Canada. In Finland, open the FMI avalanche map from this panel. The map uses the highest published rating across the covered times and elevations. Elsewhere, follow the local service links or the bulletin link in the forecast panel. Always open the original bulletin for the complete assessment.

## Offline on a phone

After your first online visit, open **Offline** and look for **Offline startup available**. You can pan, zoom and switch between previously viewed basemaps, including **MML Topo**, **Plan IGN** and **GSI Japan**. Open the map at the zoom levels you need while online and let the images finish loading. The browser can evict these tiles when space runs low. Esri and OpenTopoMap stay in the browsing cache.

**OSM Mono** and **Outdoor Topo** can both reopen viewed areas from the shared cache. Use **Save area** to keep a separate OpenStreetMap extract, selected local maps and a Sentinel-2 image on this device. Saving either OSM style includes both. Saved areas use a smaller set of features, so details can differ from the live map. The app looks for the selected map at the current zoom first. It can crop a coarser tile or combine smaller, more detailed tiles from the same map. Where images are missing, the app uses cached shaded relief if available. Areas you have never viewed can be blank. On reconnect, the map fills gaps and replaces previews with the requested detail.

Reopening the app offline restores the last map position, forecast pin, model and layers saved in this browser. Offline startup restores the selected basemap from this browser’s cache. Previously viewed Sentinel-2 dates can reopen from this browser's cache if the matching image blocks are still available. Other dates or zoom levels can have gaps.

Use **Offline → Show offline coverage** in 2D. Yellow shows browsed terrain available at this zoom or a coarser scale. Blue dots mark compatible weather samples. Green shows saved areas and red shows saved areas whose forecast has expired. Coverage can have gaps. Browsing data can disappear as the app makes room. **Save area** before relying on a map for a trip.

| 1. Save an area | 2. Inspect terrain | 3. Replay the forecast |
| --- | --- | --- |
| ![Saved area in Chamonix with forecast expiry and update controls](docs/screenshots/save-area.webp) | ![Offline ski map with Aiguille du Midi cable car details, slope aspect, elevation, temperature and wind](docs/screenshots/offline-inspection.webp) | ![Saved gust forecast with ski routes, maximum sample and hourly slider on a phone](docs/screenshots/offline-gusts.webp) |

1. In the browser or installed app you plan to use, select a weather model. Open **Offline** and choose **10, 20 or 40 km** around the forecast point. Alternatively, select **Choose on map**, pan or zoom under the frame and drag its corners to define a rectangle. Choose **Use area** and optionally name it. The centre becomes the saved forecast point. Each side can be up to approximately 100 km within model coverage. Simple size presets round out to terrain tile boundaries.
2. Leave **Max zoom** on **Auto** or select the finest zoom you need. Auto estimates a budget for additional levels from available browser storage, up to 64 MiB. You can select higher detail even on a large rectangle. Check the estimated size and tile count. One more zoom level can quadruple the number of tiles. The displayed metres per pixel describe the map grid. Actual elevation and image detail depend on the source.
3. Under **Local maps**, tick any combination available for the rectangle. For example, save both **MML Topo** and **MapAnt** in Finland. A rectangle crossing a border can offer maps from both countries. Each choice shows its planned zoom range and estimated size. Norwegian downloads stop at zoom 11. Zooming closer magnifies the last available level.
4. **Shaded relief** is always available. **Outdoor Topo** adds roads, paths, waterways, mapped lakes and place names drawn locally from OpenStreetMap. Coverage varies and some shorelines may be incomplete. **Sentinel-2** adds one dated image. Choose **Best winter**, **Latest image**, or **Displayed image** when a Sentinel-2 image is already on the map. Clouds and snow count as image coverage. Missing pixels show relief. **Open in 3D** sets the initial view. Switch between 2D and 3D or change saved basemaps in **Layers** without a connection.
5. Choose **Save area** and keep the page open. Once the overview is saved, you can **Pause download** and use **Resume download** later. The download saves intermediate zoom levels and reuses tiles already stored. Under **Saved coverage**, check the overview, detailed tile counts, missing data and forecast expiry. The percentage for each overview counts received pixels inside the rectangle. Providers can return partial results, especially for large areas.
6. Use **Open offline** and test in airplane mode before leaving. **Layers → Basemap** switches saved maps. Available ski and Outdoor layers are included regardless of their visibility. Switch on routes, huts and other places in **Layers**. Forecasts away from the centre use the saved weather grid.
7. Reconnect and use **Update weather** to refresh just the forecast. **Update area** also requests routes, places, map overviews and missing detail. Previously saved detailed imagery keeps its original date across zoom levels. Save a new area to change the date, outline, maximum zoom or map choices, or to add multiple zoom levels to an older download. **Remove** releases unshared files. Expired forecasts leave terrain and maps available. Linked pages, new observations and current avalanche bulletins require a connection.

Browsing and area downloads share eligible source files in this browser profile. Saved files stay pinned when the app prunes the browsing cache. If a normal map request fails, a matching saved terrain or regional map tile can fill the gap. Forecasts follow the model cache rules independently. Use **Open offline** to access the complete saved snapshot.

For a home-screen shortcut, use your browser’s install or **Add to Home Screen** option where supported. Downloads belong to the browser profile and site address. A different hostname or app profile has separate storage. Browsers can evict data, so test downloads on the device you will carry.

## Cache and API diagnostics

**App updates.** When you open the hosted map online, it checks access and loads the current page. Your browser can reuse unchanged scripts, styles, icons and ski map files across releases. It checks for changes to station lists, regional boundaries and the ski index before reusing them. Offline updates reuse verified files and keep the previous version if a download fails. Leave site data in place to keep your saved areas and forecasts.

Open **API** to inspect the last 24 hours in this browser.

- **Requests** shows attempts, successes and errors. Select a source such as Open-Meteo, RainViewer or FMI. **Errors only** shows up to 20 recent failures for that source. The list includes weather images, station feeds, Outdoor lookups, searches and bulletins. Sentinel-2 searches and image requests are included. Hosted basemap, terrain and ski tiles are excluded.
- **Cache** shows reuse on the last base grid, storage by model and live data reused from memory and disk during this page visit. The browser keeps up to 600 recent weather points in memory and keeps up to 24,000 entries across models on disk as space permits. For a named forecast model, look here for the run time and the next check in UTC.
- **Cache → On this device** shows estimated site storage, the shared cache size and its current limit. Maps, terrain, ski data, Outdoor and Sentinel-2 share one pool. Space used by forecasts and live data adjusts with demand. The cache grows as you browse, up to **8 GiB** or **30% of the browser's site quota**, whichever is smaller. Limited headroom lowers the limit further. The app allocates nothing in advance. It removes the least recently used map entries first and keeps saved areas out of automatic cleanup. Shared files can appear in more than one category.
- Browsed maps, terrain, ski and Outdoor data and dated satellite images can stay for **up to 180 days**. Reading an entry does not extend its lifetime. Earlier provider freshness deadlines still trigger checks. On a slow connection, **Cached map** indicates a previously viewed tile or a less detailed version. Only the current view requests hosted basemap tiles. Their temporary cache stays separate from saved areas. Clearing site data removes these images. Forecasts, radar and observations keep their shorter lifetimes.
- The browser compresses ski maps, Outdoor files, regional boundaries, satellite catalogs and other uncompressed map data losslessly when the result is smaller. Older cached files are compressed as you view them. PNG, JPEG and WebP maps keep their existing image encoding. If the browser lacks compression support, the app keeps the original files.
- **Quota** estimates Open-Meteo weather calls remaining over the last minute, hour and day. Other providers have their own limits.
- **Performance** runs two independent tests on synthetic terrain in the background. **Sun & shade** and **Sun exposure** use the fastest verified daylight engine available among JavaScript, WebAssembly, WebGPU and WebGL2. You can override this choice for the current page. **Contours** automatically uses WebAssembly if every pixel matches JavaScript and it is over 10% faster. The tab keeps both rankings for up to 24 hours. **Run test** repeats both comparisons.

**Map activity** reports the animation rate, average frame interval and the 95th percentile (P95). A high P95 can reveal occasional pauses. **Interpolation** shows how long the weather calculation took and whether the app reused the grid. **Last weather grid** includes worker communication. **Browser resources** shows recent cache timings, weather reuse and, where supported, main thread stalls and estimated JavaScript memory use. These measurements stay in the browser.

**Forecast freshness.** A reload or app update on the same site keeps saved samples. The app checks [Open-Meteo's update feeds](https://open-meteo.com/en/docs/model-updates) around the expected publication time. It waits ten minutes after reported availability for the servers to sync, then refreshes affected samples. Late runs prompt another small check after ten minutes. A missing feed or a delay of over an hour beyond the expected switch limits reuse to one hour.

**Best Match** can blend different models by location, hour and variable. **API → Cache** lists possible sources for the selected point. These are estimates based on regional coverage. An update from any candidate can trigger a refresh for that region. Forecast requests still use Best Match.

**Saved forecast** and the **saved** count on the map flag earlier values while updates load or a request fails. A successful response replaces the old value. A sample disappears once its age reaches twice the model's update interval, measured from the original download. An hourly model has a two-hour limit and a six-hour model has a twelve-hour limit. Best Match uses the shortest interval among possible sources at each point. An unknown interval counts as one hour. The app checks age every minute while visible, even without a connection. Daily history summaries keep their 24-hour limit. Saved offline areas still require a manual update.

To check 3D performance, drag the WebGL map continuously for a second, release, then open **API → Performance**. **Last 3D drag** shows the average map render rate and longest gap between frames. A large gap can explain a visible hitch even when the average looks good. If most frames take over 32 ms, the next desktop mouse drag uses a lighter resolution. The map restores full detail when it stops. Try a second drag to compare.

The test makes no forecast requests. An unavailable GPU or blocked WebAssembly module leaves a JavaScript path. If workers are blocked, the map calculates locally without running the benchmark. Near the forecast quota, background detail requests slow down to protect capacity for navigation and point forecasts. Long hourly series use lossless delta compression when it reduces storage.

The browsed map can replay recent radar frames, weather satellite tiles and selected observations from this device. Check the timestamp and coverage before using them. Image reuse is limited to one hour, or six hours for daily products. Station data follows each feed’s refresh interval. A shorter provider expiry takes precedence. Live layers still need a connection to find new frames. Saved offline areas stay separate.

If a map stalls, switch to **Base** and check the last response. For HTTP 429, let the cooldown finish before retrying. One HTTP request can count as multiple weather calls. The estimates cover this browser only. Other users on the same network and provider accounting can affect the actual allowance.

## Development

The editable web app lives in [dist](dist). Run the unit tests from the repository root with Node.js 24.

```sh
node --test
```

For the Worker and browser checks, follow the [release instructions](CONTRIBUTING.md#release-checks). [GitHub Actions](.github/workflows/verify.yml) runs a deployment dry run. With the Git connection enabled, Cloudflare Workers Builds publishes from `main` after its own [checks](scripts/prepare-worker.mjs). Only Cloudflare needs the runtime signing secrets. Keep public static hosting disabled for the private beta.

[Project decisions](docs/DECISIONS.md) · [Architecture](ARCHITECTURE.md) · [Contributing and hosting](CONTRIBUTING.md) · [Agent instructions](AGENTS.md) · [Roadmap](ROADMAP.md) · [Screenshot gallery](docs/screenshots)

## Data, privacy and licensing

The browser requests data directly from providers. They may receive your IP address, map extent, queried coordinates and place names. The default Open-Meteo endpoint is for non-commercial use. Check [data sources, limits and notices](DATA_SOURCES.md) before hosting a public instance.

The [MIT licence](LICENSE) covers the original software and documentation. Third-party libraries, map data, imagery, station records and services retain their own terms.

- Forecasts and history from [Open-Meteo](https://open-meteo.com/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). OpenSkiWeather interpolates samples, converts units and calculates totals and comparisons.
- Screenshots use shaded relief and contours derived from [Mapzen Terrain Tiles and their sources](https://github.com/tilezen/joerd/blob/master/docs/attribution.md), reprojected [Japan Meteorological Agency](https://www.jma.go.jp/jma/en/copyright.html) snow imagery in the Japan example and [FMI open data](https://en.ilmatieteenlaitos.fi/open-data-licence) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) in Finland.
- Ski data from [OpenSkiData](https://www.openskidata.org/) / [OpenSkiMap.org](https://openskimap.org/), [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [Skimap.org](https://skimap.org/), [Who’s On First](https://whosonfirst.org/docs/licenses/) and [© Mapterhorn](https://mapterhorn.com/). The [modified ski database](dist/ski/index.json) is available under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
