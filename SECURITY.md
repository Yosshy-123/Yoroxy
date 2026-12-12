# Security

Yoroxy's threat model and defenses. There are three adversaries: arbitrary proxied web pages, external sites trying to embed the shell, and clients trying to use the proxy as a relay.

## Shell separation

- The UI (`shell-ui.html`) runs in a `sandbox="allow-scripts"` iframe (no `allow-same-origin`) with an opaque origin. No same-origin page can touch the UI's DOM, and the UI cannot touch theirs. Communication is `postMessage` only: both ends check the sender window and origin, accept only messages matching the allow-listed types, fields, types, and length limits, and hand handlers a copy rebuilt from the validated fields. Anything else is silently dropped.
- Messages from internal pages (new tab, error, settings) are checked on four points: origin, the sender being the tab's top frame, that tab currently showing that internal page, and message shape.
- Every proxied page is served from this app's origin, so the browser cannot tell sites apart. Delivery of a `window.open` handle's `postMessage` is decided by the shell and happens only when the receiving document can be positively identified (fail-closed). At most 8 trusted origins per tab.

## Keeping proxied pages out of the shell

- Scramjet masks `top` / `parent` / `frameElement` in page scripts, and the patch plugin makes the `Reflect` / `Object` descriptor routes return the page itself (or `null`) as well.
- Of the 13 reach techniques probed in `test/specs/security/reach-paths.spec.mjs`, 12 are blocked; only the one through `Object.getOwnPropertyDescriptors(window).top.get` reaches the container; that one route is a known residual risk. None of the 13 reaches the UI document.
- The patch is evaluated in the page realm and never returns shell-realm objects or functions to the page. Every `window.open` return value is a facade built in the page realm, `location` object included. The facade has no `document`.
- In opaque-origin documents (`origin === 'null'`, such as sandboxed embeds), creating new tabs and navigating the top level are suppressed.
- A nested iframe's `window.close()` does not close the tab. Only the top document of a script- or link-created tab can close it. Tabs opened with `rel=noopener` / `noreferrer` have no opener and cannot be closed from script.

## Bridge

The only route for a proxied page to ask the shell for anything is the bridge object (frozen, 11 functions) that the patch holds in a closure.

| Function | Purpose |
| --- | --- |
| `openTab` | Open a new tab / reuse a named tab |
| `closeTabOf` | Close the caller's own tab |
| `traverse` | History back / forward / go |
| `replaceNext` | Replace the history entry on the next load (meta refresh) |
| `consumeNativeTraverse` | Confirm a shell-initiated history move |
| `noteHistory` | Record pushState / replaceState |
| `prepareFormTarget` | Prepare the tab a form submits into |
| `noteTempWindowName` | Note a temporary `window.name` set by a form submission |
| `requestPermission` | Ask whether a powerful feature may be used (see Site permissions) |
| `shortcut` | Report a shell shortcut pressed in the active tab (new tab, close, focus address, activate by digit, back, forward) |
| `openerHandle` | A `postMessage` / `closed` handle to the caller's opener tab, or `null` when it has none |

Validation:

- URLs must be `about:blank` or an absolute http(s) URL, at most 8192 characters. Names are truncated to 200 characters rather than rejected for length; reserved names are rejected.
- `closeTabOf` / `traverse` / `replaceNext` / `consumeNativeTraverse` / `noteHistory` / `noteTempWindowName` are valid only from a tab's top document. The `traverse` delta must be a non-zero integer with absolute value at most 1000.
- `requestPermission` takes a feature list of at most 8 entries, checked against the allow-list of 26 powerful features, plus an optional detail object naming the form of a single feature (MIDI with or without sysex, an XR session's required features, the origin a storage-access request names, and the like); a detail outside its defined shape denies the request. The origin is derived by the shell from the requesting document itself, never taken from the caller, so a nested frame's request is attributed to that frame's site. Every failure is a denial: an unknown feature, a caller the shell cannot place in a tab, or the requesting document navigating away or its tab closing while the prompt is up. In-flight requests are capped (64 overall, 32 per tab), and at most 8 distinct requests queue for the dialog; identical requests join the one already queued or showing.
- Script-created tabs are gated on user activation. The page's own claim is not trusted; the shell checks the browser's `navigator.userActivation`. Where that is unavailable, a rate limit of 3 per 10 seconds applies instead. Blocked popups are reported with a toast, and only a copy of the validated URL is kept.

## Site permissions

Every proxied page shares this app's origin, so the browser's own permission state cannot tell sites apart. Powerful-feature requests are therefore gated by the shell, per site:

- The patch intercepts the request APIs for 26 powerful features: `camera`, `microphone`, `display-capture`, `geolocation`, `clipboard-read`, `payment`, `notifications`, `publickey-credentials-get`, `publickey-credentials-create`, `credential-management`, `midi`, `usb`, `serial`, `hid`, `bluetooth`, `idle-detection`, `device-motion`, `device-orientation`, `window-management`, `local-fonts`, `storage-access`, `screen-wake-lock`, `xr-spatial-tracking`, `encrypted-media`, `speaker-selection`, and `persistent-storage`. Before the page's API runs, the patch asks the shell through the bridge, and the shell UI shows a dialog naming the requesting site's real origin and the feature, with **Block**, **Always allow**, and **Allow** choices. The dialog lives in the UI document, where no proxied page can draw over it, read it, or click it. Only an allowed request proceeds to the native API, and the browser's own prompt or device picker may still follow. A blocked request fails with the usual denial error for that API (such as `NotAllowedError`). Dismissing the dialog (Escape or a backdrop click) blocks the request.
- **Always allow** is stored per origin, feature, and request form in the settings: an entry covers a request only when its detail matches the request's exactly, so a grant for MIDI without sysex does not cover a request with it. At most 200 entries are stored; an "always" answer that cannot be stored behaves as allow-once and the user is told it was not saved. Stored grants are listed under **Settings → Site permissions** and can be removed there individually or all at once; removal takes effect on the site's next request.
- One dialog shows at a time, and only for the active tab: a request from a background tab waits in the queue until its tab is brought forward. A dialog left unanswered for 120 seconds is withdrawn and the request is denied.
- A **Block** answer starts a 5-minute cooldown, held in memory only: the same origin asking again for any of the blocked features in the same form is denied without a dialog. A dialog that times out or is withdrawn is not a block and starts no cooldown.
- `navigator.permissions.query` answers `prompt` for every gated feature (including `payment-handler`, the query name beside `payment`), whatever the browser holds for the proxy origin, so one site's grant never reads as another site's; the returned status keeps that state through change events. Features outside the gated set answer natively.
- `fullscreen`, `clipboard-write`, `picture-in-picture`, and `autoplay` are delegated without the dialog. The browser's own gesture and autoplay rules still apply.
- Features with no intercepted request API to prompt on are denied outright in each tab frame's `allow` delegation: `accelerometer`, `ambient-light-sensor`, `attribution-reporting`, `browsing-topics`, `compute-pressure`, `gamepad`, `gyroscope`, `identity-credentials-get`, `interest-cohort`, `join-ad-interest-group`, `keyboard-map`, `magnetometer`, `otp-credentials`, `run-ad-auction`, `shared-storage`, `shared-storage-select-url`, and `web-share`.
- The container document's `Permissions-Policy` header allows the delegated features for `(self)` and denies the features above with `()`, together with `battery`, `document-domain`, `navigation-override`, `shared-autofill`, `sync-xhr`, `unload`, and `vertical-scroll`, which no frame delegation names. Each tab iframe's `allow` attribute spells out the same delegation of prompted, unprompted, and denied features. The injected shell document carries no `Permissions-Policy` header, so on that route the frame delegation alone governs, with the same result. Every other document the server serves denies all of these features with `()` except `clipboard-write`, `fullscreen`, and `picture-in-picture`, which stay `(self)` for ordinary shell actions. Five prompted features (`notifications`, `credential-management`, `device-motion`, `device-orientation`, `persistent-storage`) have no `Permissions-Policy` name and are controlled by the prompt alone. Proxied documents themselves carry no denial header; the prompt is the gate.

## CSP / SRI

Every HTML page the server serves carries a CSP (both as an HTTP header and a `<meta>`; `frame-ancestors` is header-only).

- `script-src` lists only the hashes of that page's scripts. `'self'` is not allowed. External scripts carry SRI, and the UI page inlines its script bundle into the HTML and allows it by hash.
- `'wasm-unsafe-eval'` is granted to the controller-host page only. `connect-src` allows this origin on every page except the UI, where it is `'none'`. `worker-src` for this origin goes only to pages that register the service worker; everywhere else it is `'none'`. `frame-src` for this origin goes only to the launcher and the container. Where a directive allows this origin it spells it both as `'self'` and as the explicit origin the page was requested from: the shell document the launcher writes into an `about:blank` window inherits the policy, and in Firefox that document does not match its own origin against `'self'`, so its frames and styles would be refused without the explicit spelling. The explicit origin is rebuilt from validated, normalized request parts (IDN names in punycode, non-canonical IPv4 spellings as the dotted quad, IPv6 compressed, the scheme's default port dropped; a host that cannot be spelled that way gets the origin-less policy) and names only the origin the response was requested from. Page renderings are cached per origin in a bounded cache (64 entries, least recently used evicted), because the origin comes from a request header a client can vary at will.
- The UI page has `default-src 'none'` and no network, frames, or forms.
- `frame-ancestors` allows this origin for the UI and internal pages and `'none'` for the launcher and container (clickjacking protection for the shell). `X-Frame-Options` is sent alongside.
- HTML pages are served with `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Cross-Origin-Resource-Policy: same-origin`, and a `Permissions-Policy` (the container delegates the prompted and unprompted features to `(self)` for its tab frames and denies the rest; every other page denies them all except `clipboard-write`, `fullscreen`, and `picture-in-picture` — see Site permissions). A page request that arrived over HTTPS, directly or through a trusted proxy that says so, also carries `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains`). Static assets and error responses carry `nosniff` and CORP only (stylesheets are `cross-origin`, because the sandboxed UI document fetches them from an opaque origin); the document-only headers are not repeated on subresource responses. No CORS headers are sent. Only GET and HEAD are served: another method on a known resource is a 405 JSON error with `Allow: GET, HEAD`, and on anything else a 404 JSON error. A request with two `Host` headers is a 400 JSON error (plain HTTP and the WebSocket upgrade alike), because which host it was for is ambiguous and the CSP and the same-site check both read that host.
- Static serving is an allow-list of exactly two directories, `/assets/dist` (the bundles) and `/scramjet` (the vendored files). The asset sources under `assets/js/` and `assets/css/` are not served. Two routes sit outside the allow-list: the HTML pages, served from memory with their CSP, and `/sw.js`, the service worker script at the root path its scope requires. Dotfiles and the base64-encoded wasm sources (`.b64`) are not served. HTML cannot live under `assets/` or `scramjet/`; putting it there fails startup.
- Each page loads one minified script bundle (and, where it has styles, one stylesheet bundle) from `/assets/dist/`, referenced by content hash (`?v=` plus the first 12 hex digits of the bundle's SHA-256); the UI page's script bundle is inlined into its HTML instead, and the controller-host page loads the vendored scripts before its bundle. A static asset is served `Cache-Control: public, max-age=31536000, immutable` only when the `v` value matches the body's hash; any other `v`, and `/sw.js`, gets `no-cache` with ETag revalidation, so no URL can make a cache keep a body it does not identify. Pages get `private, no-cache` with ETag revalidation: the body and CSP spell the requested origin, so a shared cache must not store one host's rendering to serve to another. A page response's `Vary` names the request headers the rendering actually depends on — `Accept-Encoding` when the body is compressible, `Host` always, and `X-Forwarded-Host` / `X-Forwarded-Proto` only when `TRUSTED_PROXY` makes them readable.
- The wasm modules are stored base64-encoded (`public/scramjet/scramjet.wasm.b64` and `libcurl.wasm.b64`), decoded and validated at startup, and served as `/scramjet/scramjet.wasm` and `/scramjet/libcurl.wasm` with `application/wasm`. A corrupt source fails startup.

## Wisp gateway

Proxy traffic is accepted only as a WebSocket on `/wisp/`. Plain HTTP requests get 404, and upgrades to other paths are dropped.

Connection admission:

- Upgrades only from the same site (`Sec-Fetch-Site: cross-site`, or an `Origin` whose host does not match, gets 403). Non-browser clients can forge headers, so this stops browser-driven abuse.
- Behind reverse proxies, `TRUSTED_PROXY` is the number of proxies in front of the server, and every one of them must append its own entry to `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto` (the host, with a non-default port, and scheme it received the request with). The hop count is applied to all three the same way: the rightmost `TRUSTED_PROXY` entries are the trusted segment, the leftmost of those is adopted, and entries further left are client-controlled and ignored. A chain shorter than the hop count is not believed at all. `Forwarded` and `X-Forwarded-Port` are never read. With `TRUSTED_PROXY` unset, no forwarded header is believed.
- Rate limiting is per client. Connections are charged once each: a burst of 300, then 60 per second. CONNECT packets are charged per client across all its connections: a burst of 600, then 100 per second; a CONNECT refused by this limit also counts as an invalid packet on its connection. IPv6 clients are counted per /64. Simultaneous connections are capped at 8 per client and 512 overall. Total HTTP sockets are capped at 1024. Rate limiting is off in local mode.

Destination restrictions (SSRF guard):

- Destination IPs are checked against an allow-list. Local permission is a single per-connection flag: with it, loopback / unspecified, private / uniqueLocal / linkLocal / carrierGradeNat, and this host's own interface addresses are allowed; without it, only globally routable unicast addresses that are not this host's own are allowed. Reserved, multicast, broadcast, 6to4, Teredo, NAT64/SIIT-embedded, every other range, and unparseable addresses are denied for everyone. IPv4-mapped IPv6 is unwrapped before judging.
- All DNS answers are fetched, filtered through the allow-list, and connected to directly by IP (no re-resolution by hostname, so answers cannot be swapped).
- UDP streams are disabled. Destination ports 25, 465, and 587 are denied.
- Streams are capped at 256 per connection and 32 per host on one connection, with aggregate budgets of 512 streams per client, 64 per client and destination host, and 4096 overall. Streams still connecting (DNS plus TCP attempts) are capped separately at 128 per client and 512 overall. WebSocket frames are at most 1 MiB and permessage-deflate is disabled. Queued bytes are counted toward one budget at each level — 16 MiB per connection (inbound frames waiting to be routed, per-stream queues in both directions, and unflushed WebSocket sends, control frames included), 64 MiB per client, and 256 MiB overall. Crossing a budget pauses the producers (upstream sockets stop reading, new data toward a destination is refused); it is a pause threshold rather than a hard cap, so a frame or chunk already in hand can carry a total past it, and the per-queue caps (4 MiB inbound, 2 MiB unflushed sends, 64 KiB outstanding control frames) still apply on top. TCP connects have a 10-second deadline, clients that do not answer pings are disconnected, and a connection holding no streams, or a stream that moves no bytes, for 30 minutes is closed; ping replies do not count as activity.

The local-destination exception is decided per connection. Loopback / private destinations are allowed for a connection when either of these holds:

- The server was started in local mode (`npm run start:local`). This applies to every connection, and rate limiting is also disabled. Listening is restricted to loopback addresses; startup fails if any other address is specified.
- The client is the person on this machine: the source address is loopback, the Host is a loopback name, there are no forwarding headers, and `TRUSTED_PROXY` is unset. Visitors arriving through a reverse proxy do not meet this condition.

## TLS and logging

- TLS terminates in the libcurl transport inside the browser. The server sees only the connection target (hostname and port) and the encrypted bytes; it cannot read the content.
- The Wisp log level is WARN. Destination hostnames are recorded only at info / debug and normally leave no trace. Invalid packets are warned about under a count limit, and connections over the limit are disconnected. Only validated hostnames proceed to logging and resolution, so a hostname containing newlines cannot forge log lines.
- Error responses contain no stack traces or raw request bytes.

## Test-only switches

The `testOnly` options of `createServer` (`allowLocalTargets`, `disableRateLimit`, `rateLimit`, `exposeTestHooks`) exist for tests only. The production entry points (`index.js` and `scripts/start-local.mjs`) call `startServer`, which does not accept or pass `testOnly`, and the options cannot be set from environment variables.
