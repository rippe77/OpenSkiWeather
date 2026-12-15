# Contributing to OpenSkiWeather

Thanks for helping skiers understand mountain weather. The project is a static browser app. Keep the map useful on a phone, on a slow connection and when a provider fails.

## Report a problem

Use a public mountain or approximate location that reproduces the problem. Include the browser, device, model, layer, displayed time zone, selected hour and steps. For sampling issues include zoom direction and grid detail. For failed requests include the provider and HTTP status from **API**. Remove exact personal positions, authentication data and private routes from screenshots and logs.

For a new data source, link its documentation and terms. Describe the coverage, variable, units, grid size, update interval, retention and missing-data codes. Check cross-origin access from a normal browser without credentials. A link to the original service can be useful when direct integration is unavailable.

## Work locally

1. Start from the latest `main` and use a focused branch, for example `git switch -c fix/history-midnight`. For an external contribution, use a fork.
2. Follow the [local setup](README.md#try-it-locally). The checked-in files under `dist/` are editable source. The directory is also the site root.
3. Add a regression test with deterministic data. Run the relevant file during development and the whole suite before proposing a change. Use Node.js 24. No package manager or API key is required.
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
| Imagery | Inspect Niseko and another region. Check the displayed source, acquisition time, range, units and missing coverage. Simulate a failed request locally instead of exhausting a live quota |
| 3D and ski data | Enable terrain, rotate and return to 2D. Toggle lifts and pistes independently. Check that the selected point, map credits and legend survive |
| Offline | Save a 10 km area, reopen it in airplane mode, then reconnect and cancel a refresh. The earlier saved copy must still open. Test upgrades from an old pack when changing storage or the worker |

## Refresh the ski database

1. Download **Runs** and **Lifts** GeoJSON from one [OpenSkiData](https://www.openskidata.org/) build. Automated downloads are limited to once per day. Keep the raw inputs outside the repository. Decompress them as `runs.geojson` and `lifts.geojson`.
2. Check that the files still use one feature per line beginning with `{"geometry"` and the expected collection terminator. The importer depends on that format. Verify the source build date and counts.
3. Run the builder from the repository root in a clean branch. Replace the example path and date with those of the source build.

```sh
node scripts/build-ski.mjs ../ski-input 2026-12-13
node --test tests/ski-map.test.cjs
```

4. Review changed counts and inspect a few resorts. The builder replaces the index and removes obsolete hashed files. Update the date in the ski legend and the inventory in [DATA_SOURCES.md](DATA_SOURCES.md). Commit the complete index and all referenced files together. Keep the data downloadable under ODbL 1.0.
5. For station inventories or boundaries, document the upstream edition and transformation with the change. Those files do not yet have equivalent builders.

## First GitHub import

Use a clean source snapshot that includes hidden files such as `.github/workflows/pages.yml` and excludes the previous host’s metadata, Git history and credentials. If the destination already has commits, clone it and import on a branch. Review any overlapping files before committing. Never force-push an import over existing history.

For an empty repository with a chosen owner and visibility, an authenticated maintainer can run the following in the extracted project directory. Replace `OWNER` and the repository name as appropriate. Confirm that the staged files match the intended public contents. The account or app needs permission to write workflow files.

```sh
git init -b main
git add .
git diff --cached --stat
git diff --cached --check
git commit -m "Import OpenSkiWeather with tests and Pages workflow"
git remote add origin https://github.com/OWNER/openskiweather.git
git push -u origin main
```

A public repository exposes all tracked source files. A published Pages site has its own visibility rules. Check both choices before publishing. See [GitHub Pages visibility](https://docs.github.com/en/pages/getting-started-with-github-pages/changing-the-visibility-of-your-github-pages-site).

## Publish on GitHub Pages

1. Review the [provider register](DATA_SOURCES.md) for the intended host, especially legacy basemaps and the scale of browser traffic. Preserve licences and source credits.
2. Enable Actions and select **Settings → Pages → Build and deployment → Source → GitHub Actions**. Keep the default branch named `main` or change the workflow’s branch checks together. Limit the `github-pages` deployment environment to the release branch.
3. Open **Actions → Test and publish → Run workflow**, select `main` and run it. A first push before Pages is configured runs tests only. Subsequent pushes to `main` with Pages enabled can publish automatically. A pull request only runs checks.
4. Verify the **Test site** and **Publish to Pages** jobs. Open the URL reported by the deployment. Reload at the project path and check the icon, a lazy 3D load, a ski region and a saved offline area. Verify `LICENSE.txt`, `DATA_SOURCES.txt` and `ski/index.json` beneath that URL.
5. Protect `main` with the **Test site** check when appropriate. Keep the previous host available during the transition. A new hostname needs a fresh install and new offline downloads. Avoid concurrent development in two source copies.

The [workflow](.github/workflows/pages.yml) pins actions to commit IDs, runs Node checks without live weather requests, adds two notice files to the runner’s site directory, and uploads only that directory. The deployment job uses GitHub’s Pages and OIDC permissions. No personal token belongs in the workflow.

If an import or deployment fails, inspect the failing job, Pages source setting, branch restrictions and workflow permissions. After a faulty release, revert the offending commit through a pull request and deploy the tested result. Confirm the service worker updates and existing packs still load. Do not clear users’ storage as a release strategy.

See [GitHub’s custom workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) and [manual workflow instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
