# Contributing to OpenSkiWeather

Thanks for helping skiers understand mountain weather. The project is a static browser app. Keep the map useful on a phone, on a slow connection and when a provider fails.

## Report a problem

Use a public mountain or approximate location that reproduces the problem. Include the browser, device, model, layer, displayed time zone, selected hour and steps. For sampling issues include zoom direction and grid detail. For failed requests include the provider and HTTP status from **API**. Remove exact personal positions, authentication data and private routes from screenshots and logs.

For a new data source, link its documentation and terms. Describe the coverage, variable, units, grid size, update interval, retention and missing-data codes. Check cross-origin access from a normal browser without credentials. A link to the original service can be useful when direct integration is unavailable.

## Work locally

1. Start from the latest `main` and use a focused branch, for example `git switch -c fix/history-midnight`. For an external contribution, use a fork.
2. Follow the [local setup](README.md#run-locally). The checked-in files under `dist/` are editable source. The directory is also the site root. Check the [project decisions](docs/DECISIONS.md) for the problem behind the feature and the relevant regression tests.
3. Add a regression test with deterministic data. Run the relevant file during development and the whole suite before proposing a change. Use Node.js 24. The unit tests need no installation. Worker and browser checks use the locked npm development tools.
4. Open a pull request describing what users will notice, what was tested and what remains uncertain. Include screenshots for visible changes. Keep unrelated formatting out of the diff.

```sh
node --test tests/grid-detail.test.cjs
node --test
git diff --check
```

The CI syntax check also runs `node --check` on each first-party script. Tests exercise browser code with controlled clocks, fixtures and simulated requests. They do not prove that a live provider is reachable or that a phone can render the map smoothly.

## Manual checks

Pick checks relevant to the change. Use one or two locations per run and avoid generating unnecessary provider traffic.

| Change | Procedure and expected result |
| --- | --- |
| Layout | Inspect a desktop map and a narrow touch screen. Search for a place, select layers, move the timeline and close the panels. The controls remain reachable |
| Forecast | Select a regional model near Davos, switch to another model and return. Check the source, horizon, missing fields and units. Pan outside the domain and verify the visible fallback |
| Grid and cache | Zoom into a ridge, enable sample markers, zoom out and return. Inspect Min/Max and API reuse. Repeat with another field. The cache should reuse matching points without mixing models |
| History | Select 14 days and show daily precipitation on the map. Compare the full period with the daily values. Verify local midnight and a missing day with a fixture |
| Imagery | Inspect Niseko and another region. Check the displayed source, acquisition time, range, units and missing coverage. Delay a frame locally, then pause or scrub. Verify the image and time stay together in 2D and on the 3D terrain itself. Simulate a failed request locally instead of exhausting a live quota |
| 3D and ski data | Enable terrain, rotate and return to 2D. Toggle lifts, pistes, freeride and ski touring independently. Open a route with and without a description. Check that the selected point, map credits and legend survive |
| Offline | Save a 10 km area, reopen it in airplane mode, then reconnect and cancel a refresh. The earlier saved copy must still open. Test upgrades from an old pack when changing storage or the worker |

## Refresh the ski database

1. Download **Runs** and **Lifts** GeoJSON from one [OpenSkiData](https://www.openskidata.org/) build. Automated downloads are limited to once per day. Keep the raw inputs outside the repository. Decompress them as `runs.geojson` and `lifts.geojson`.
2. Check that the files still use one feature per line beginning with `{"geometry"` and the expected collection terminator. The importer depends on that format. Verify the source build date and counts.
3. Run the builder from the repository root in a clean branch. Replace the example path and date with those of the source build.

```sh
node scripts/build-ski.mjs ../ski-input 2026-12-14
node --test tests/ski-map.test.cjs
```

4. Review changed counts and inspect a few resorts. Review new HTTPS website hosts before adding them to the allowlist in `dist/ski-data.js`. Check the Valloire sample in `scripts/check-browser.mjs` online and in a saved area. The builder replaces the index and removes obsolete hashed files. Update the date in the ski legend and the inventory in [DATA_SOURCES.md](DATA_SOURCES.md). Commit the complete index and all referenced files together. Keep the data downloadable under ODbL 1.0.
5. For station inventories or boundaries, document the upstream edition and transformation with the change. Those files do not yet have equivalent builders.

## Host the private beta

Use a dedicated Cloudflare Worker and the existing GitHub repository. The public source can still be run independently. Keep GitHub Pages disabled and avoid any public static mirror of this deployment.

1. Review the [provider register](DATA_SOURCES.md), in particular the basemaps and free weather service terms. Open [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) in your own Cloudflare account. Create a **Worker** by importing the existing GitHub repository. Grant Cloudflare access to this repository only.
2. Select `main` as production branch, use the repository root and the Worker name `openskiweather`. Leave the separate build command empty. Use `npx wrangler deploy` for deployment. Keep dependency installation enabled with Node.js 24 and disable non-production branch builds. The [Wrangler configuration](wrangler.jsonc) turns off version preview URLs.
3. Save and deploy. Until a valid runtime secret is set, the Worker returns HTTP 503 and withholds all assets. Copy the actual HTTPS origin from the dashboard.
4. In a trusted local terminal with Node.js 24, generate a signing secret and its matching invitation. Replace the example hostname with the deployed origin.

```sh
node scripts/invite.mjs https://openskiweather.example.workers.dev
```

5. Store the **PRIVATE** value in your password manager. In your Worker, open **Settings → Variables and Secrets**, add a runtime **Secret** named `INVITE_SECRETS`, paste the private value and deploy the change. Keep it out of build variables, Git, screenshots, issue trackers and chat. If configuring locally, use a gitignored `.dev.vars` file.
6. Share only the **SHARE** link privately. From a fresh browser, confirm that the bare URL requests an invitation and `/app.js` returns 401. Open the full link, confirm the address bar is clean and reload. Check an offline pack and the provider credits on the new host. Existing packs on another hostname stay there.

Anyone who receives the link can reuse or forward it. The link stays valid until its signing secret is removed. To grant separate access to another group, generate another pair and append its private value to the same runtime secret, separated by a comma. Up to eight groups are supported. Keep the individual values in a password manager because the dashboard hides stored secrets. To revoke one group, replace the list with the remaining values and deploy. This also invalidates that group's existing sessions on the next server request. Removing the whole secret locks the site. Previously downloaded files and saved offline packs cannot be recalled remotely.

### Release checks

For focused performance checks, install Playwright's matching Firefox with `npx playwright-core install firefox` and run `node scripts/check-performance.mjs`. Pass `chromium` or `firefox` to check one browser. The script intercepts all requests and exercises automatic engine selection, manual retesting, view links, tab reuse and blocked workers. Headless results cannot establish physical GPU performance.

The contour module is also part of the portable offline shell. Rebuild it with `wat2wasm scripts/wasm/contours.wat -o dist/contours.wasm` and run `node --test tests/optimizations.test.cjs`. The performance browser checks exercise the legacy database upgrade, worker buffer reuse, both contour implementations and local fallback.

The optional sun module is checked in for the portable build. After editing [sun.wat](scripts/wasm/sun.wat), use WABT's `wat2wasm scripts/wasm/sun.wat -o dist/sun.wasm`. Run `node --test tests/sun-engines.test.cjs` to check the compiled binary against the JavaScript reference.

Use Node.js 24. From a clean checkout, run the following to prepare a release locally without uploading it.

```sh
npm ci --ignore-scripts
npm run deploy -- --dry-run
node scripts/check-browser.mjs
```

On Linux the browser check uses a bundled Chromium executable. On other platforms it uses installed Chrome. Set `CHROME_BIN` to choose another executable. The local Worker uses disposable random test keys. The checks block live map and weather provider requests.

For a reusable Linux development environment such as Codex Cloud, install the locked tools with the first command above. After a lockfile change, repeat the install. Run `CI=true WRANGLER_SEND_METRICS=false npm run deploy -- --dry-run` to include the 390 px touch and 1300 px desktop checks in one pass. Keep `--dry-run` in the command. No production credentials are needed. These checks cover access and offline startup. Use the [manual checks](#manual-checks) for live coverage, saved data and device performance.

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/) deploys pushes to `main`. Wrangler runs [the release checks](scripts/prepare-worker.mjs) before uploading. In CI they include both viewport tests. Failing checks abort the deploy. The parallel GitHub Actions check runs the same command with `--dry-run` and has no deployment token. The production release does not wait for the separate GitHub status. If a release needs rollback, revert the change on GitHub and verify the resulting build. Keep the invitation secrets in place.

Only the generated `.worker-assets/` directory is served through the Worker. It contains the tested map, `LICENSE.txt` and `DATA_SOURCES.txt`. Staging embeds the Git revision and build time in the page and writes the same values to protected `build.json`. Check the **OpenSkiWeather build** line in the Workers Builds log against the app’s info dialog. Each build has its own timestamp, including dry runs of the same commit. The installer uses this timestamp to refresh the offline shell. Serving `dist/` directly shows **Portable copy** and skips the version check.

[Staging](scripts/fingerprint.mjs) rewrites quoted local references to include a hash of the final file contents. Keep the portable asset list in `dist/sw.js` in sync with the page and worker imports. List any new online-only dependencies alongside the lazy 3D library in the staging script. Check that a changed dependency updates its importers and unchanged files retain their URLs.

[Worker-first routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) charges a Worker request for each protected asset that reaches the server, including conditional checks. On the [free plan](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), reaching the request quota can interrupt online use. Direct requests from the browser to external providers have separate limits.
