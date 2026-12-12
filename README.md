# Yoroxy

A web proxy with a tabbed UI. [Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 running in the browser rewrites pages, traffic goes from the libcurl transport through a Wisp WebSocket to the server, and the server makes the TCP connection to the destination. TLS terminates in the browser (libcurl); the server sees only the encrypted bytes and the connection target.

## Running

Requires Node.js 22 or later.

```sh
npm ci --omit=dev
npm start          # http://localhost:8080
```

To run it only for yourself on your own machine, use local mode.

```sh
npm run start:local
```

| Mode | `npm start` | `npm run start:local` |
| --- | --- | --- |
| Listen address | All interfaces (set with `HOST`) | `127.0.0.1` (loopback only; startup fails on any other address) |
| Proxy destinations | Public addresses only | Loopback and private addresses also allowed |
| Rate limiting | Yes | No |

In local mode, sites running locally can also be opened through the proxy. Use `npm start` to run it as a public server. See [SECURITY.md](SECURITY.md) for the destination restrictions in detail.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Listen port, `0`-`65535`. `0` lets the OS pick a free port |
| `HOST` | All interfaces | Listen address (an IP address, or a host name the resolver maps to one). In local mode the default is `127.0.0.1`, and only loopback addresses (or `localhost`) may be specified |
| `TRUSTED_PROXY` | `0` | Number of reverse proxies in front of the server, `0`-`10`. `X-Forwarded-For` / `X-Forwarded-Host` / `X-Forwarded-Proto` are trusted only when this is set, counted by hops. Must be `0` (or unset) in local mode |

Invalid values cause startup to fail with an error. Local mode is enabled only by `npm run start:local`; no environment variable enables it. In local mode a non-loopback `HOST` or a non-zero `TRUSTED_PROXY` is a startup error, not a mode.

## Architecture

The shell has a two-layer structure.

- **Container** (`public/container.html`): the core holding tabs, history, and state. Tabs sit side by side as same-origin iframes (30 at most). The launcher (`public/index.html`) injects the shell into an `about:blank` window and opens it.
- **UI** (`public/shell-ui.html`): the tab bar, address bar, and other chrome. It runs in a `sandbox="allow-scripts"` iframe with an opaque origin and talks to the container only through validated `postMessage`.
- **controller-host** (`public/internal/controller-host.html`): a hidden document holding the Scramjet controller and the libcurl transport. The controller lives in a real document so it can talk to the service worker even when the shell runs inside `about:blank`. Proxied pages work only while the shell tab is alive.
- **Patch plugin** (`public/assets/js/container/scramjet-patch.js`): enters proxied pages and routes `window.open`, link and form targets, history operations, and the like into the shell's tabs. It also intercepts requests for powerful features and asks the shell for permission before the page's API runs (see Site permissions below).
- **Server** (`src/server/`): serves the shell pages and static files and relays the `/wisp/` WebSocket. Pages carry CSP and SRI; static files are loaded into memory at startup, and the wasm modules are decoded from their base64 sources at startup. Compressible bodies of at least 1 KB (pages, scripts, stylesheets, wasm, and the like) are also served gzip- or brotli-compressed by `Accept-Encoding`: each compressed variant is built on the first request that selects it, cached for the life of the server, and dropped in favour of the plain body when it is not smaller. The large vendored bodies a first navigation needs have their brotli variant built once the server is listening and idle, so that navigation does not pay for the compression.

Proxied page URLs take the form `/sj/<controllerId>/<frameId>/<encoded real URL>` and cannot be used for reloading or sharing. The encoded part is the real URL's UTF-8 bytes XORed with a keystream and written as unpadded base64url behind a `~` marker (`public/assets/js/common/url-codec.js`), so no readable part of the real URL - host, path, or query - appears in the proxied URL, and a plain base64 decode of it yields no readable text either. The keystream is seeded from the URL's byte length: URLs of different lengths use different keystreams, and URLs of the same byte length share one. The fragment is not obfuscated at all - it stays percent-encoded, readable as-is, because the browser needs it for anchor scrolling and `location.hash`. This is obfuscation against keyword scanning of request URLs, not encryption: the codec ships in the client, so anyone who reads it can decode, and a filter that knows a URL it is looking for can encode that URL itself and match the result. The encoded length also reveals the real URL's byte length. Cookies and storage are virtualized by Scramjet.

## Site permissions

When a proxied site asks for a powerful feature (camera, microphone, location, and the like), the shell shows a dialog naming the site's real origin and the feature, with **Block**, **Always allow**, and **Allow** choices. The site's request runs only if you allow it. **Block** also stops the same site asking again for the same feature in the same form for 5 minutes. **Always allow** is remembered per origin, feature, and request form (such as MIDI with or without sysex); grants are listed under **Settings → Site permissions**, where each one can be removed individually or all at once. See [SECURITY.md](SECURITY.md) for the full list of prompted, unprompted, and always-denied features, and for the connection, stream, and rate limits.

## Directory layout

```text
index.js           Server entry point (`npm start`)
public/            Shell pages and static files
  assets/js/       Scripts for the shell, UI, and internal pages (sources)
  assets/css/      Stylesheets (sources)
  assets/dist/     Per-page minified bundles built from the sources
  internal/        controller-host, new tab, error, and settings pages
  scramjet/        Vendored Scramjet / controller / libcurl (see vendor/scramjet/UPSTREAM.md)
src/server/        HTTP server and Wisp gateway
  pages/           Page registry, CSP, and HTML rewriting
  wisp/            Vendored Wisp server (see above)
scripts/           Asset bundling, start:local, vendored-file checksum verification
test/              Unit / E2E / visual / a11y tests
  specs/           Spec files (server/, security/, static/, unit/ subdirectories)
  support/         Test harness, browser/shell helpers, traceability, visual checks
  visual/          Visual spec and baselines/ (base64 screenshots)
  a11y/            Accessibility scan spec
  fixtures/        Target site the proxy tests navigate to
  fonts/           Bundled test fonts (base64 woff2) pinned for screenshots
  traceability.json  Requirement IDs the specs declare coverage of
vendor/scramjet/   Provenance and checksums of the vendored files
.github/workflows/ CI workflow (ci.yml)
```

## Development

Each page loads its minified script bundle (and stylesheet bundle, where it has styles) from `public/assets/dist/`, referenced by content hash (`?v=<hash>`); the UI page's script bundle is inlined into its HTML, and the controller-host page loads the vendored scripts before its bundle. The bundles are built from the sources under `public/assets/js/` and `public/assets/css/` (the per-page source lists live in `scripts/build-assets.mjs`), and the sources themselves are not served. After changing a source, regenerate the bundles and commit the result:

```sh
npm run build       # Rebuild public/assets/dist/ and the pages' bundle references
```

```sh
npm ci                           # Development dependencies
npx playwright install chromium  # First-time setup for the E2E tests
npm test            # All tests (including Playwright E2E); verify:vendor runs first
npm run test:unit   # Unit tests only
npm run lint        # eslint
npm run check       # lint + verify:vendor + unit
npm run verify:vendor  # Verify vendored-file checksums
npm run audit       # npm audit: fail on moderate-or-higher advisories in any dependency, development ones included
```

Restart the server after changing scripts or bundles (CSP hashes and static files are loaded at startup).

A single spec file runs standalone, with its own servers: `node --test test/specs/newwindow-links.spec.mjs`. The full run executes spec files in parallel worker processes, each with its own app and fixture server pair. `node test/run-coverage.mjs` runs the server unit tests with Node's built-in coverage and writes `test/reports/lcov.info` (report only, no thresholds; a coverage failure does not fail CI either).

| Test variable | Default | Meaning |
| --- | --- | --- |
| `YOROXY_TEST_JOBS` | `2` (capped by available parallelism) | Spec files run in parallel; `1` is fully serial. CI sets `4` |
| `YOROXY_TEST_SERIAL_FILES` | Unset | Comma-separated path substrings pinning spec files to a serial tail after the parallel batch |
| `YOROXY_TEST_BROWSER` | `chromium` | Browser engine for the E2E specs: `chromium` or `firefox` |
| `YOROXY_UPDATE_BASELINES` | Unset | `1` recaptures the visual baselines instead of comparing against them |

CI (`.github/workflows/ci.yml`) runs three jobs on pushes to `main` and on pull requests: lint, `verify:vendor` (the vendored files under `public/scramjet/` and `src/server/wisp/` still match the checksums in `vendor/scramjet/checksums.json`), unit tests, and report-only coverage, on the oldest supported Node line and the newest LTS line; the full suite on Chromium, visual tests included; and a Firefox subset - the launcher-injected shell, the internal pages, and the CSP and site-permission specs, the routes whose behaviour differs by engine. No step is retried, so a flaky failure stays visible until its cause is fixed. The coverage report is uploaded whenever it is produced; the test reports and failure artifacts are uploaded only when a browser job fails or is cancelled, and the failed tests are also listed in the run summary. Playwright's browser binaries are cached between runs, keyed to `package-lock.json`.

To run the Firefox subset locally, install the browser once and select the engine; the arguments are spec-file path substrings, the same list CI passes:

```sh
npx playwright install firefox
YOROXY_TEST_BROWSER=firefox node test/run-all.mjs launcher newwindow-standalone-fallback newwindow-handle-modes tab-history-e2e discord-cta settings-appearance settings-search-engines settings-storage-fallback i18n-english-ui urlbar-resolution security/csp security/permissions
```

The visual spec is not part of the Firefox subset.

The visual tests compare screenshots against committed baselines (`test/visual/baselines/*.png.b64`, base64 text like the bundled fonts) with the fonts pinned to the bundled subsets under `test/fonts/`, so they do not depend on the host's installed fonts. A baseline decodes to an ordinary PNG for viewing:

```sh
base64 -d test/visual/baselines/newtab-horizontal-light.png.b64 > /tmp/newtab-horizontal-light.png
```

Recapture a baseline only for an intentional layout change: `YOROXY_UPDATE_BASELINES=1 node test/run-all.mjs layout.visual`, then decode and review the new images before committing. A baseline no spec names any more fails the visual run; delete it with the screenshot that used it.

## License

AGPL-3.0-only. See [vendor/scramjet/UPSTREAM.md](vendor/scramjet/UPSTREAM.md) for the licenses of the vendored files.
