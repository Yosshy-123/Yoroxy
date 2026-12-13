# Yoroxy

A web proxy with a tabbed browser UI. [Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 running in the browser rewrites pages, traffic goes from the libcurl transport through a Wisp WebSocket to the server, and the server makes the TCP connection to the destination.

For `https://` destinations, TLS terminates in the browser (libcurl): the server sees the connection target (hostname and port, which it resolves and dials) and the encrypted bytes, not the content. For `http://` destinations there is no encryption, and the server and the network path can read the traffic.

The UI is in English only.

## Quick start

Requires Node.js 22 or later.

```sh
npm ci --omit=dev
npm start          # http://localhost:8080
```

Opening `/` opens the shell in a new `about:blank` tab and sends the original tab to a neutral page. If the browser blocks that pop-up, the launcher page offers a button to open the shell instead. Proxied pages work only while the shell tab is alive; closing or reloading it discards every tab (the shell asks before unloading). There are no bookmarks and no session restore.

To run Yoroxy only for yourself on your own machine, use local mode:

```sh
npm run start:local
```

| | `npm start` | `npm run start:local` |
| --- | --- | --- |
| Listen address | All interfaces (set with `HOST`) | Loopback only (`127.0.0.1` by default; another loopback address may be set with `HOST`, anything else fails startup) |
| Proxy destinations | Public addresses; loopback/private addresses only for a connection from this machine itself (see [SECURITY.md](SECURITY.md)) | Loopback and private addresses for every connection |
| Rate limiting | Yes | No (connection, stream, and byte caps still apply) |

Local mode is enabled only by `npm run start:local`; no environment variable enables it. In local mode a non-loopback `HOST` or a non-zero `TRUSTED_PROXY` is a startup error.

## Using the shell

- **Tabs**: at most 30. Drag to reorder, middle-click to close, right-click for Reload / Duplicate / Move / Close tab / Close other tabs / Close tabs to the right (or below, in vertical layout). Duplicating copies the tab's history. Closing the last tab opens a New Tab. Ctrl/Cmd-click and middle-click on a link open a background tab; Shift-click opens a foreground tab. A blocked pop-up is reported with a toast that can open it.
- **Address bar**: a host name opens over `https://` (loopback hosts over `http://`); anything else is a search with the default engine. `yoroxy://newtab`, `yoroxy://settings`, `yoroxy://error`, and `about:blank` are recognised. Unsupported schemes (`mailto:`, `javascript:`, …) show an error instead of searching. Input containing credentials is never sent to a search engine, and passwords are not shown in the address bar. Each tab keeps its own address-bar draft; Escape discards it, Alt+Enter opens the input in a new tab.
- **Shortcuts**: Alt+T new tab, Alt+W close tab, Alt+L focus the address bar, Alt+1–8 activate a tab by position, Alt+9 the last tab, mouse back/forward buttons for history. These also work while a proxied page has focus. (Ctrl+T and friends belong to the browser and cannot be used.)
- **Settings** (gear icon, or `yoroxy://settings`): tab layout (horizontal / vertical; vertical becomes a drawer on narrow windows), search engines, site permissions, and reset. The theme follows the operating system's light/dark preference; there is no theme switch. Settings are stored in the browser's local storage for this origin; where storage is unavailable they are kept in memory, a warning is shown, and they are lost when the shell closes. Reset restores defaults and clears custom engines and site-permission grants.

### Search engines

The default is Startpage. Built in: Startpage, DuckDuckGo, Bing, Google, Yahoo, Brave. Custom engines can be added (at most 20; name at most 40 characters; template at most 2048 characters, must contain `%s` for the query, and `%s` may not be in the host part). A template using `http://` or containing credentials draws a warning. Deleting the custom engine that is the default falls back to Startpage.

### Site permissions

When a proxied site asks for a powerful feature (camera, microphone, location, and the like), the shell shows a dialog naming the site's real origin and the feature, with **Block**, **Always allow**, and **Allow**. The request runs only if you allow it, and the browser's own prompt or device picker may still follow. Dismissing the dialog (Escape or a backdrop click) counts as **Block**. **Block** also refuses the same site asking again for the same feature in the same form for 5 minutes. **Always allow** is remembered per origin, feature, and request form (such as MIDI with or without sysex), up to 200 grants; grants are listed under **Settings → Site permissions**, where each can be removed individually or all at once. A request from a background tab waits until its tab is brought forward; a dialog left unanswered for 120 seconds is withdrawn and the request denied. See [SECURITY.md](SECURITY.md) for the full list of prompted, unprompted, and always-denied features.

## Deploying

The bundled server speaks plain HTTP only and has no authentication or access control. Anyone who can reach it can use it as a relay to arbitrary TCP destinations (except UDP and ports 25/465/587); the same-site check on the WebSocket stops browser-driven abuse from other sites, but non-browser clients can forge the headers it reads. Read [SECURITY.md](SECURITY.md) before exposing an instance.

A public deployment needs:

- **A dedicated origin** (its own subdomain). Everything is served from absolute paths, the service worker scope is `/`, and settings and proxied-site storage live on this origin, so sharing an origin with another app collides. The shell cannot be embedded in another site's iframe.
- **HTTPS termination in front** (a reverse proxy), because the service worker requires a secure context and plain-HTTP delivery would let a network attacker replace the shell. The proxy must forward the `/wisp/` WebSocket upgrade and preserve `Host` and `Origin`.
- **`TRUSTED_PROXY` set to the number of reverse proxies in front**, when there are any. Every one of them must append its own entry to `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto`. If the forwarded chain is shorter than the hop count, none of it is believed. Setting `TRUSTED_PROXY` without proxies in front lets clients spoof their source address; leaving it unset behind a proxy makes every visitor share one rate-limit bucket. `Forwarded` and `X-Forwarded-Port` are never read.

Resource sizing: the caps in [SECURITY.md](SECURITY.md) add up to roughly 6,100 sockets — up to 1,024 HTTP connections, 512 Wisp connections, 4,096 upstream streams, and a 512-unit connecting budget that counts every simultaneous connection attempt beyond a stream's first — plus the listener, resolver, and file descriptors. Give the process a file-descriptor limit of at least 8,192 (`ulimit -n` / `LimitNOFILE`); under a lower limit the caps are unreachable and connections fail with `EMFILE` first. Counted queued bytes pause producers at 256 MiB overall, but that is a pause threshold, not a hard memory cap: chunks already in hand, copies in flight, socket buffers, and the preloaded static bodies sit on top of it, so provision at least 1 GiB of RAM for an instance expected to reach the caps.

The process shuts down gracefully on SIGINT/SIGTERM (forced after 5 seconds; a second signal exits immediately) and exits on unexpected errors, so run it under a supervisor that restarts it. With `PORT=0` the chosen port is printed in the startup log.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Listen port, `0`–`65535`. `0` lets the OS pick a free port |
| `HOST` | All interfaces | Listen address: an IP address (bracketed IPv6 accepted) or a host name the resolver maps to one. In local mode the default is `127.0.0.1` and only loopback addresses or `localhost` may be specified; `localhost` binds wherever the resolver points it |
| `TRUSTED_PROXY` | `0` | Number of reverse proxies in front, `0`–`10`; see Deploying. Must be `0` (or unset) in local mode |

Invalid values fail startup with an error. There are no other environment variables, and no configuration file.

## Architecture

The shell has two layers, plus a hidden host document:

- **Launcher** (`public/index.html`): injects the shell into an `about:blank` window and opens it.
- **Container** (`public/container.html`): holds tabs, history, and state. Tabs are same-origin iframes side by side (30 at most).
- **UI** (`public/shell-ui.html`): tab bar, address bar, dialogs. It runs in a `sandbox="allow-scripts"` iframe with an opaque origin and talks to the container only through validated `postMessage`.
- **controller-host** (`public/internal/controller-host.html`): a hidden document holding the Scramjet controller and the libcurl transport. The controller lives in a real document so it can talk to the service worker even when the shell runs inside `about:blank`.
- **Patch plugin** (`public/assets/js/container/scramjet-patch.js`): enters proxied pages and routes `window.open`, link and form targets, history operations, and the like into the shell's tabs. It also intercepts powerful-feature requests and asks the shell before the page's API runs.
- **Server** (`src/server/`): serves the shell pages and static files and relays the `/wisp/` WebSocket. Pages carry CSP and, for external scripts, SRI. Static files are loaded into memory at startup; the wasm modules are validated at startup. Compressible bodies of at least 1 KB are also served gzip- or brotli-compressed per `Accept-Encoding`: each variant is built on the first request that selects it, cached for the life of the server, and dropped in favour of the plain body when it is not smaller. The large vendored bodies a first navigation needs have both compressed variants built shortly after the server starts listening (brotli is offered only in secure contexts, so a plain-HTTP first navigation selects gzip).

Proxied page URLs take the form `/sj/<controllerId>/<frameId>/<encoded real URL>`. They work only inside the shell that created them: they cannot be shared, bookmarked, or reopened after the shell closes (reloading a tab inside the shell works). The encoded part is the real URL's UTF-8 bytes XORed with a keystream and written as unpadded base64url behind a `~` marker (`public/assets/js/common/url-codec.js`), so no readable part of the real URL — host, path, or query — appears in the proxied URL, and a plain base64 decode of it yields no readable text either. The keystream is seeded from the URL's byte length, so URLs of the same byte length share one. The fragment stays percent-encoded and readable (a leading `~` is escaped), because the browser needs it for anchor scrolling and `location.hash`; fragments are not sent to the server. This is obfuscation against keyword scanning of request URLs, not encryption: the codec ships in the client, so anyone who reads it can decode, a filter that knows a URL it is looking for can encode that URL itself and match the result, and the encoded length reveals approximately the real URL's byte length. Cookies and storage are virtualized per site by Scramjet.

## Known limitations

- Links and forms inside closed shadow DOM cannot be planned into shell tabs; they behave natively.
- UDP streams are disabled, and destination ports 25, 465, and 587 are refused.
- Destination addresses are restricted by an allow-list (see [SECURITY.md](SECURITY.md)); private and loopback destinations need local mode or a connection from the server machine itself.
- The build targets Chrome 111+, Firefox 121+, and Safari 16.2+. CI verifies Chromium and a Firefox subset; Safari is not covered by automated tests.

## Directory layout

```text
index.js           Server entry point (`npm start`)
package.json       Scripts, engines, and dependencies (package-lock.json pins them)
eslint.config.js   Lint configuration (`npm run lint`)
SECURITY.md        Security model and operator warnings
LICENSE            AGPL-3.0 license text
.gitignore         Ignored paths (node_modules/, OS/editor files)
.gitattributes     Line-ending and binary-file rules
public/            Shell pages and static files
  index.html       Launcher page
  container.html   Shell container page
  shell-ui.html    Shell user-interface page
  assets/js/       Scripts for the shell, UI, and internal pages (sources)
  assets/css/      Stylesheets (sources)
  assets/dist/     Per-page minified bundles built from the sources
  internal/        controller-host, new tab, error, and settings pages
  scramjet/        Vendored Scramjet / controller / libcurl (see vendor/scramjet/UPSTREAM.md)
src/server/        HTTP server and Wisp gateway
  pages/           Page registry, CSP, and HTML rewriting
  wisp/            Vendored Wisp server (see vendor/scramjet/UPSTREAM.md)
scripts/           Asset bundling, start:local, vendored-file checksum verification
test/              Unit / E2E / visual / a11y tests
  run-all.mjs      Test orchestrator (`npm test`)
  run-coverage.mjs Server/unit coverage run (report only)
  specs/           Spec files (server/, security/, static/, unit/ subdirectories)
  support/         Test harness, browser/shell helpers, traceability, visual checks
  visual/          Visual spec and baselines/ (PNG screenshots)
  a11y/            Accessibility scan spec
  fixtures/        Target site the proxy tests navigate to
  fonts/           Bundled test fonts (woff2) pinned for screenshots
  traceability.json  Requirement IDs the specs declare coverage of
  firefox-subset.txt Spec files in the Firefox subset (one path substring per line)
vendor/scramjet/   Provenance and checksums of the vendored files
.github/workflows/ CI workflow (ci.yml)
.github/dependabot.yml Dependency update pull requests (npm and GitHub Actions)
```

## Development

Each page loads its minified script bundle (and stylesheet bundle, where it has styles) from `public/assets/dist/`, referenced by content hash (`?v=<hash>`); the UI page's script bundle is inlined into its HTML, and the controller-host page loads the vendored scripts (without a hash reference) before its bundle. The bundles are built from the sources under `public/assets/js/` and `public/assets/css/`; the per-page source lists live in `scripts/build-assets.mjs`, and the sources themselves are not served. A new source file must be added to a bundle list or the build fails; browser sources are classic scripts (no `import`/`export`). After changing a source, regenerate the bundles and commit the result:

```sh
npm run build       # Rebuild public/assets/dist/ and the pages' bundle references
```

Restart the server after changing bundles, pages, or vendored files (CSP hashes and static files are loaded at startup). Changing a vendored file also requires re-recording its checksum (see [vendor/scramjet/UPSTREAM.md](vendor/scramjet/UPSTREAM.md)).

```sh
npm ci                           # Development dependencies
npx playwright install chromium  # First-time setup for the E2E tests
npm test            # All tests (including Playwright E2E); verify:vendor runs first
npm run test:unit   # Unit tests only
npm run lint        # eslint (bundles and vendored files are excluded)
npm run check       # lint + verify:vendor + unit
npm run verify:vendor  # Verify vendored-file checksums
npm run audit       # npm audit: fail on moderate-or-higher advisories in any dependency, development ones included
```

A single spec file runs standalone, with its own servers: `node --test test/specs/newwindow-links.spec.mjs`. `node test/run-all.mjs <substring...>` runs the spec files whose paths contain any of the substrings. The full run executes spec files in parallel worker processes, each with its own app and fixture server pair. `node test/run-coverage.mjs` runs the server and unit specs with Node's built-in coverage and writes `test/reports/lcov.info` (report only, no thresholds; in CI a coverage failure does not fail the run).

| Test variable | Default | Meaning |
| --- | --- | --- |
| `YOROXY_TEST_JOBS` | `2` (capped by available parallelism) | Spec files run in parallel; `1` is fully serial. CI sets `4` |
| `YOROXY_TEST_SERIAL_FILES` | Unset | Comma-separated path substrings pinning spec files to a serial tail after the parallel batch |
| `YOROXY_TEST_BROWSER` | `chromium` | Browser engine for the E2E specs: `chromium` or `firefox` |
| `YOROXY_UPDATE_BASELINES` | Unset | `1` recaptures the visual baselines instead of comparing against them |
| `YOROXY_TEST_APP_PORT` / `YOROXY_TEST_FIXTURE_PORT` | Unset (free ports) | Pin the app / fixture server ports |
| `YOROXY_COVERAGE_FILE` | `test/reports/coverage.ndjson` | Where specs record the requirement IDs they covered; set by the traceability tests to a scratch file |
| `YOROXY_TRACEABILITY_STATIC_ONLY` | Unset | `1` limits the traceability report to its static checks; `test/run-all.mjs` sets it for filtered runs, which cannot cover every requirement |

CI (`.github/workflows/ci.yml`) runs on pushes to `main`, on pull requests, and weekly on a schedule, in four job definitions: lint, `verify:vendor`, and unit tests on the oldest supported Node line and the newest LTS line, with report-only coverage on the oldest line; the full suite on Chromium, visual tests included; a Firefox subset — the launcher-injected shell, the internal pages, and the CSP, site-permission, and shell-isolation security specs, the routes whose behaviour differs by engine; and `npm audit`, failing on moderate-or-higher advisories in any dependency. The weekly run executes every job, so a new advisory or a browser/Node change is noticed even in a week with no commits. No step is retried, so a flaky failure stays visible until its cause is fixed. The coverage report is uploaded whenever it is produced; test reports and failure artifacts are uploaded when a browser job fails or is cancelled, and failed tests are listed in the run summary when a summary was produced. Playwright's browser binaries are cached between runs, keyed by OS, browser, and `package-lock.json`. The workflow's actions are pinned by commit SHA, and Dependabot (`.github/dependabot.yml`) proposes npm and GitHub Actions updates as weekly pull requests, so every bump runs the full suite before it lands.

To run the Firefox subset locally, install the browser once and select the engine. The subset is the spec-file path substrings listed in `test/firefox-subset.txt`, the same list CI passes:

```sh
npx playwright install firefox
YOROXY_TEST_BROWSER=firefox node test/run-all.mjs $(cat test/firefox-subset.txt)
```

The visual spec is not part of the Firefox subset. Visual tests compare screenshots against committed baselines (`test/visual/baselines/*.png`) with the fonts pinned to the bundled subsets under `test/fonts/`, so they do not depend on the host's installed fonts.

Recapture a baseline only for an intentional layout change: `YOROXY_UPDATE_BASELINES=1 node test/run-all.mjs layout.visual`, then review the new images before committing. A baseline no spec names any more fails the visual run; delete it with the screenshot that used it.

New specs declare the requirement IDs they cover, and `test/traceability.json` records the requirement set; a full run reports any requirement with no passing test.

## License

AGPL-3.0-only (see `LICENSE`). The vendored files carry their own licenses — see [vendor/scramjet/UPSTREAM.md](vendor/scramjet/UPSTREAM.md). The bundled test fonts are under the DejaVu license (`test/fonts/LICENSE-DejaVu.txt`); the npm dependencies (`ws`, `ipaddr.js`, and the development dependencies) carry their own licenses in their packages.
