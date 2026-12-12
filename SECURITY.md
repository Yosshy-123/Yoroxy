# Security

Yoroxy's threat model and defenses. There are three adversaries: arbitrary proxied web pages, external sites trying to embed the shell, and clients trying to use the proxy as a relay.

## Shell separation

- The UI (`shell-ui.html`) runs in a `sandbox="allow-scripts"` iframe (no `allow-same-origin`) with an opaque origin. No same-origin page can touch the UI's DOM, and the UI cannot touch theirs. Communication is `postMessage` only: both ends check the sender window and origin, accept only messages matching the allow-listed types, fields, types, and length limits, and hand handlers a copy rebuilt from the validated fields. Anything else is silently dropped.
- Messages from internal pages (new tab, error, settings) are checked on four points: origin, the sender being the tab's top frame, that tab currently showing that internal page, and message shape.
- Every proxied page is served from this app's origin, so the browser cannot tell sites apart. Delivery of a `window.open` handle's `postMessage` is decided by the shell and happens only when the receiving document can be positively identified (fail-closed). At most 8 trusted origins per tab.

## Keeping proxied pages out of the shell

- Scramjet masks `top` / `parent` / `frameElement` in page scripts, and the patch plugin makes the `Reflect` / `Object` descriptor routes return the page itself (or `null`) as well.
- Of the 13 reach techniques probed in `test/specs/security/reach-paths.spec.mjs`, 12 are blocked; only the one through `Object.getOwnPropertyDescriptors(window).top.get` reaches the container (residual risk R1). None of the 13 reaches the UI document.
- The patch is evaluated in the page realm and never returns shell-realm objects or functions to the page. Every `window.open` return value is a facade built in the page realm, `location` object included. The facade has no `document`.
- In opaque-origin documents (`origin === 'null'`, such as sandboxed embeds), creating new tabs and navigating the top level are suppressed.
- A nested iframe's `window.close()` does not close the tab. Only the top document of a script- or link-created tab can close it. Tabs opened with `rel=noopener` / `noreferrer` have no opener and cannot be closed from script.

## Bridge

The only route for a proxied page to ask the shell for anything is the bridge object (frozen, 7 functions) that the patch holds in a closure.

| Function | Purpose |
| --- | --- |
| `openTab` | Open a new tab / reuse a named tab |
| `closeTabOf` | Close the caller's own tab |
| `traverse` | History back / forward / go |
| `replaceNext` | Replace the history entry on the next load (meta refresh) |
| `consumeNativeTraverse` | Confirm a shell-initiated history move |
| `noteHistory` | Record pushState / replaceState |
| `prepareFormTarget` | Prepare the tab a form submits into |

Validation:

- URLs must be `about:blank` or an absolute http(s) URL, at most 8192 characters. Names are at most 200 characters; reserved names are rejected.
- `closeTabOf` / `traverse` / `replaceNext` / `consumeNativeTraverse` / `noteHistory` are valid only from a tab's top document. The `traverse` delta must be a non-zero integer with absolute value at most 1000.
- Script-created tabs are gated on user activation. The page's own claim is not trusted; the shell checks the browser's `navigator.userActivation`. Where that is unavailable, a rate limit of 3 per 10 seconds applies instead. Blocked popups are reported with a toast, and only a copy of the validated URL is kept.

## CSP / SRI

Every HTML page the server serves carries a CSP (both as an HTTP header and a `<meta>`; `frame-ancestors` is header-only).

- `script-src` lists only the hashes of that page's scripts. `'self'` is not allowed. External scripts carry SRI, and the UI page inlines its script bundle into the HTML and allows it by hash.
- `'wasm-unsafe-eval'` and `connect-src 'self' data:` are granted to the controller-host page only. `worker-src 'self'` goes only to pages that register the service worker; everywhere else it is `'none'`. `frame-src 'self'` goes only to the launcher and the container.
- The UI page has `default-src 'none'` and no network, frames, or forms.
- `frame-ancestors` is `'self'` for the UI and internal pages and `'none'` for the launcher and container (clickjacking protection for the shell). `X-Frame-Options` is sent alongside.
- HTML pages are served with `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Cross-Origin-Resource-Policy: same-origin`, and a minimized `Permissions-Policy` (camera, microphone, geolocation, payment, and the like are denied). Static assets and error responses carry `nosniff` and CORP only (stylesheets are `cross-origin`, because the sandboxed UI document fetches them from an opaque origin); the document-only headers are not repeated on subresource responses. No CORS headers are sent.
- Static serving is an allow-list of exactly two directories, `/assets/dist` (the bundles) and `/scramjet` (the vendored files). The asset sources under `assets/js/` and `assets/css/` are not served. Two routes sit outside the allow-list: the HTML pages, served from memory with their CSP, and `/sw.js`, the service worker script at the root path its scope requires. Dotfiles and the base64-encoded wasm sources (`.b64`) are not served. HTML cannot live under `assets/` or `scramjet/`; putting it there fails startup.
- Each page loads one minified script bundle (and, where it has styles, one stylesheet bundle) from `/assets/dist/`, referenced by content hash (`?v=` plus the first 12 hex digits of the bundle's SHA-256); the UI page's script bundle is inlined into its HTML instead, and the controller-host page loads the vendored scripts before its bundle. A static asset is served `Cache-Control: public, max-age=31536000, immutable` only when the `v` value matches the body's hash; any other `v`, and everything else (pages and `/sw.js` included), gets `no-cache` with ETag revalidation, so no URL can make a cache keep a body it does not identify.
- The wasm modules are stored base64-encoded (`public/scramjet/scramjet.wasm.b64` and `libcurl.wasm.b64`), decoded and validated at startup, and served as `/scramjet/scramjet.wasm` and `/scramjet/libcurl.wasm` with `application/wasm`. A corrupt source fails startup.

## Wisp gateway

Proxy traffic is accepted only as a WebSocket on `/wisp/`. Plain HTTP requests get 404, and upgrades to other paths are dropped.

Connection admission:

- Upgrades only from the same site (`Sec-Fetch-Site: cross-site`, or an `Origin` whose host does not match, gets 403). Non-browser clients can forge headers, so this stops browser-driven abuse.
- Rate limiting is per client, per connection: a burst of 300 connections, then 60 connections per second. IPv6 clients are counted per /64. Simultaneous connections are capped at 8 per client and 512 overall. Total HTTP sockets are capped at 1024.

Destination restrictions (SSRF guard):

- Destination IPs are checked against an allow-list. Globally routable unicast is allowed for everyone; loopback / unspecified only for connections with loopback permission, and private / uniqueLocal / linkLocal / carrierGradeNat only for connections with private permission. Reserved, multicast, broadcast, 6to4, Teredo, NAT64/SIIT-embedded, every other range, and unparseable addresses are denied for everyone. IPv4-mapped IPv6 is unwrapped before judging.
- All DNS answers are fetched, filtered through the allow-list, and connected to directly by IP (no re-resolution by hostname, so answers cannot be swapped).
- UDP streams are disabled. Destination ports 25 and 587 are denied.
- Streams are capped at 256 per connection and 32 per host. WebSocket frames are at most 1 MiB and permessage-deflate is disabled. Send buffers and receive queues are capped in bytes, so a slow client cannot make the server use unbounded memory. TCP connects have a 10-second deadline, and clients that do not answer pings are disconnected.

The local-destination exception is decided per connection. Loopback / private destinations are allowed for a connection when either of these holds:

- The server was started in local mode (`npm run start:local`). This applies to every connection, and rate limiting is also disabled. Listening is restricted to loopback addresses; specifying anything else refuses startup.
- The client is the person on this machine: the source address is loopback, the Host is a loopback name, there are no forwarding headers, and `TRUSTED_PROXY` is unset. Visitors arriving through a reverse proxy do not meet this condition.

## TLS and logging

- TLS terminates in the libcurl transport inside the browser. The server sees only the connection target (hostname and port) and the encrypted bytes; it cannot read the content.
- The Wisp log level is WARN. Destination hostnames are recorded only at info / debug and normally leave no trace. Invalid packets are warned about under a count limit, and connections over the limit are disconnected. Only validated hostnames proceed to logging and resolution, so a hostname containing newlines cannot forge log lines.
- Error responses contain no stack traces or raw request bytes.

## Test-only switches

The `testOnly` options of `createServer` (`allowLocalTargets`, `disableRateLimit`, `rateLimit`, `exposeTestHooks`) exist for tests only. The production entry points (`index.js` and `scripts/start-local.mjs`) call `startServer`, which does not accept or pass `testOnly`, and the options cannot be set from environment variables.
