# Working on OpenSkiWeather

These instructions apply throughout the repository. Start with the requested task. Read the relevant section of [Project decisions](docs/DECISIONS.md) for the original problem, trade-offs and regression tests. [Roadmap](ROADMAP.md) items are proposals. Use [README.md](README.md) for the UI, [ARCHITECTURE.md](ARCHITECTURE.md) for data flow and [DATA_SOURCES.md](DATA_SOURCES.md) for providers and datasets.

## Start here

- Run `git status --short`. Preserve existing work. Make focused changes on the requested branch. GitHub `main` is the release source. A push can publish the beta. Keep hosting and access settings unchanged unless requested.
- Edit the files in `dist/` directly. They are the source for this buildless app. Never clear this directory as a build step. Run from the repository root.
- Keep interface text, tooltips, documentation and tests in English. Use SI units and explicit local dates, units and time zones.
- Preserve the worldwide, static, browser-only design. Avoid a dependency or service for a feature already covered by browser APIs. Keep private keys, provider credentials and personal trip data out of code, logs, screenshots and fixtures.
- Keep URLs relative to the app directory. The portable app can run under a subdirectory. The Worker serves the protected deployment at the origin root. Preserve the manifest scope and start URL, worker registration, offline URLs and lazy asset paths.
- The script order in `dist/index.html` matters. Browser files share a global lexical scope. Follow the existing closures and avoid globals that collide across scripts. Keep expensive 3D code lazy.

## Domain rules

- A missing value stays missing. Zero snowfall and a calm wind are valid. A failed request does not prove a field is unsupported. Update field definitions, availability checks, tooltips, units, colour scale, point readouts and tests together.
- Preserve camera-aligned sampling across pans and zooms. Reuse matching samples from more detailed views for every forecast and history layer. Respect model coverage, native spacing and lead time. Keep point forecasts, interpolated values, observations and image colour ranges distinguishable.
- Use `weatherCache.read` for reusable forecasts and `apiMonitor.fetchJSON` for monitored requests. Preserve model and time-window separation, shared in-flight requests, cancellation, backoff and the foreground request reserve. Refine only after the camera settles. Never retry a 429 in a tight loop.
- Match forecast instants in UTC. Group history in the selected time zone. Test 23- and 25-hour local days when changing accumulation logic. Interpolate wind components across north.
- Keep the existing `luode-` storage keys for compatibility. Routine pruning must never remove saved areas. Preserve the last working pack on failed refresh. Never silently substitute a different model in a saved pack.
- Distinguish published regional warnings from route decisions. Preserve original sources, validity periods, attribution, missing coverage and links. Never infer a slope safety rating from an overlay.
- Keep provider hosts fixed and validate remote paths, timestamps and numeric fields. Insert untrusted labels with `textContent`. Respect direct browser access restrictions and the [provider register](DATA_SOURCES.md).

## Change checklist

1. Add a focused regression test under `tests/` for the behaviour being changed. Use local fixtures and mocked requests. Run `node --test tests/weather-cache.test.cjs` or the appropriate focused file while iterating.
2. For offline shell changes, bump the cache version in `dist/sw.js`. Match changed asset query versions in the HTML, dynamic loaders and worker asset list. Keep large optional assets out of the initial shell.
3. Use Node.js 24. Run `node --test` and `git diff --check`. Unit tests need no install. For browser and Worker checks use the [local dry run](CONTRIBUTING.md#release-checks) with disposable test credentials.
4. Follow the relevant [manual checks](CONTRIBUTING.md#manual-checks). For rendering changes, inspect both a narrow touch layout and a desktop map. For data changes, check pending, missing, expired and rate-limited states.
5. Report what changed, test results, expected effects on network and storage, and anything unverified. Keep release and access changes within the user’s request.

## Special files

- Treat `dist/vendor/` as third-party code. Preserve its notices and document source/version changes.
- Regenerate `dist/ski/` as a unit with [the builder](scripts/build-ski.mjs). Preserve the index, hashed filenames, download access and ODbL attribution.
- The Cloudflare Worker checks access before serving any staged file. Keep credentials, generated links and `.worker-assets/` out of Git. Run the release checks for Worker changes. GitHub Actions verifies the code with read-only permissions.
