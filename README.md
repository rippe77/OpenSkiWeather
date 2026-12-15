<img src="dist/openskiweather.svg" width="82" height="82" alt="">

# OpenSkiWeather

**Mountain weather for freeriders.** Explore a mountain, compare forecast models and save a map before leaving coverage. OpenSkiWeather runs in the browser. The repository includes the static site, local data and tests. The map needs no application server, database service or private weather API key. The hosted beta adds an invitation check with a Cloudflare Worker.

## Private beta

Open your full invitation link once while online. The browser removes the invitation from the address bar and keeps a secure session for up to 90 days. Keep the original link private. You may need it again on a different device, after clearing cookies or when launching an installed copy in a separate browser profile.

The source is public. A self-hosted copy and existing offline downloads are independent of the beta. See [hosting and invitation setup](CONTRIBUTING.md#host-the-private-beta).

## Try it locally

From the repository root, serve the contents of [dist](dist) with any static HTTP server. For example, with Python 3 installed, run

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open [the local map](http://127.0.0.1:8000/). On Windows the equivalent launcher is `py -3` in place of `python3`. Use a modern browser. Opening the HTML file directly breaks relative fetches and service workers. The initial map and current weather require internet access. No package install or build step is needed.

## Explore the map

1. Search for a resort or coordinates. Try **Chamonix** for Alpine models or **Niseko** for Japanese radar. Hover or tap to inspect a point.
2. Select **Weather model** and compare the available fields and time horizon. Use **Grid detail** to show the sampled locations and inspect the lowest and highest samples in view. Zooming in cannot add detail beyond a provider’s underlying grid.
3. Switch between **Weather**, **Snow**, **Terrain** and **Live**. Combine forecast fields with lift and piste geometry. Use the timeline to distinguish the forecast hour from the acquisition time of a radar or satellite image.
4. Open **History**, choose 7, 14 or 30 completed days and select **Show on map**. Inspect daily values or the whole period. History uses weather model estimates. Station measurements are separate.
5. On a constrained connection or a phone, start in 2D with **Base** grid detail. Open **API** to inspect cache hits, estimated call usage and recent errors.

### Before going offline

Open **Offline**, choose a 10, 20 or 40 km area and save it while connected. Use the same browser or installed app that you plan to take into the mountains. Reopen the area in airplane mode and check its timestamp and coverage.

A pack contains terrain, a forecast for the selected model, and ski geometry when available. Live feeds, current bulletins and satellite basemaps need a connection. Local data can expire or be evicted. A new hostname has separate storage, so download packs again after a move.

> **Mountain safety**
>
> Check the current local avalanche bulletin, its validity period, resort closures and conditions on the ground. A blank radar tile, a low regional rating or a mapped piste cannot establish that a slope is safe or open.

## Develop and publish

Use Node.js 24 and run the test suite from the repository root.

```sh
node --test
```

Tests use local fixtures and mocks. The browser requests live data directly from third parties, which can receive the client IP address, queried coordinates and place names. Provider limits, network errors and regional coverage affect the live map.

| I want to… | Start here |
| --- | --- |
| Understand the map, sampling and offline storage | [Architecture](ARCHITECTURE.md) |
| Work on the code with a coding agent | [Agent instructions](AGENTS.md) |
| Report a problem, test a change or configure Workers Builds | [Contributing and releasing](CONTRIBUTING.md) |
| Check a provider, quota or attribution | [Data sources and notices](DATA_SOURCES.md) |
| Pick a development task | [Roadmap](ROADMAP.md) |

[GitHub Actions](.github/workflows/verify.yml) runs a deployment dry run on changes and pull requests. After the one-time Git connection, Cloudflare Workers Builds deploys from `main` using [the same checks](scripts/prepare-worker.mjs). Only Cloudflare holds the runtime signing secrets. Keep public static hosting disabled for the beta.

## Licensing

The [MIT licence](LICENSE) covers the original software and documentation. Libraries, map data, imagery, station records and services have separate terms. The [ski database](dist/ski/index.json) is shared under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The default Open-Meteo endpoint is for non-commercial use. Review [provider terms](DATA_SOURCES.md) before operating a public instance or changing its audience.
