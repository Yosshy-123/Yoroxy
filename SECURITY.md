# Security notes

This file describes what Yoroxy protects against, what it deliberately does
not, and the rules that keep it that way. Code comments refer to it by
section name.

The proxy engine is Scramjet: a service worker (`/sw.js`, root scope) routes
proxied requests under `/sj/<controllerId>/<frameId>/<encoded URL>` back to
the shell window that owns the tab, which fetches them through a libcurl
transport over a Wisp WebSocket (`/wisp/`). A proxied page therefore only
works while its shell window is alive; an internal page opened on its own
hands its destination to a shell window (`/container.html?goto=<url>`)
instead of proxying it directly.

## R1: proxied sites share the app's origin (residual risk)

Every proxied site is served by the service worker under `/sj/...` on the
same origin as the shell (`container.html`) and its tab `<iframe>`s are not
sandboxed. A script of a proxied page therefore runs with the same origin
as the shell:

- Scramjet masks `top` / `parent` / `frameElement` inside the proxy, and
  the hardening in `public/assets/js/container/scramjet-patch.js` answers
  the `Reflect` / `Object` descriptor routes to them with the page itself
  (or `null`). Together they block 12 of the 13 techniques the suite probes
  for reaching the shell's document
  (`test/specs/security/reach-paths.spec.mjs`). **One still reaches it:**
  `Object.getOwnPropertyDescriptors(window).top.get`, whose getter returns
  the real top window. The test snapshot is exact, so any change in this
  list is noticed.
- The browser interface (`shell-ui.html`) is the exception: it runs in an
  iframe with `sandbox="allow-scripts"` and no `allow-same-origin`, an opaque
  origin no page of the app can reach. It talks to the container by
  `postMessage` only, and every message is validated
  (`protocol/validators.js`, `protocol/ui-messages.js`).
- What a script that reached the container can do is limited by the container's
  CSP (hash-only `script-src`, no inline script) and its small API surface
  (`window.__yoroxyShell` exposes only the frozen bridge functions the
  Scramjet patch calls; the exact list is pinned by
  `test/specs/security/exposure.spec.mjs`).
- The same origin also means a proxied page can read and write what the app
  keeps in `localStorage` (the settings under `yoroxy:settings`, including the
  default search engine) and the `window.top` property the settings fall back
  to when storage is unavailable (`__yoroxySettingsMemory`). Settings are
  validated again on every load (`common/settings/schema.js`, `sanitize`),
  which stops malformed values but not a well-formed change.

Documents with an opaque origin get no bridge access: the patch is
installed only in proxied documents of a tab, and every bridge call is
checked against the tab's current window, so a sandboxed iframe or a
`data:` document a proxied page creates cannot call the bridge as the tab.
The interface document is the deliberate opaque-origin case above: it can
only send validated `postMessage`s.

Removing R1 needs one origin per proxied site, which is an architecture change
and is not part of the current design.

## The Wisp relay has no authentication

`/wisp/` relays TCP streams to other sites. UDP streams are refused, and
so are destination ports 25 and 587 (mail submission). There is no login.
A connection is accepted when:

1. it comes from a page of this same site, judged by the browser's `Origin`
   and `Sec-Fetch-Site` headers (`src/server/request-guard.js`). **A client that
   is not a browser can send any headers**, so this stops other websites from
   using the relay through their visitors' browsers, not a determined script;
2. the client is within its rate limit: a burst of 300 connections, then 60
   per second per client (IPv6 clients are counted per /64). The limit is
   charged once per connection, because one connection carries a whole
   shell's traffic; simultaneous connections are capped at 8 per client
   (`src/server/wisp-gateway.js`).

Only the WebSocket upgrade to `/wisp/` is the relay. A plain HTTP request to
`/wisp/` is a 404, and an upgrade to any other path is refused.

A server reachable from the internet is therefore an open relay for anyone who
can send HTTP. If that is not acceptable, put authentication in front of it
(a reverse proxy with a login, a VPN, an allow-list). This is a decision, not
an oversight: the application itself does not add a login.

TLS for proxied sites is terminated in the browser (the libcurl transport),
so for `https:` destinations the server relays encrypted bytes and sees the
destination host and port, not the content. For `http:` destinations the
content crosses the server in plain text, as it does on the network.

The SSRF guard (`src/server/wisp/server/filter.js`) is an allow-list: a
stream is allowed only when the destination address is a unicast address.
Loopback, private, link-local, carrier-grade NAT, documentation,
benchmarking, multicast, reserved and unspecified addresses are refused,
including IPv4-mapped, NAT64-embedded, 6to4 and Teredo forms of them. The
destination name is resolved first and the address that was checked is
the address that is connected to, so a DNS answer that changes cannot
slip past it. A refused stream is answered with the Wisp `HostBlocked`
close reason and nothing else. One connection may hold at most 256
streams in total and 32 streams to one host; a stream past either limit
is refused with the `ConnThrottled` close reason. Whether a connection may reach local
addresses is decided per connection (`src/server/wisp-gateway.js`):

- **the person on this machine** can reach this machine's own addresses
  (`http://localhost:3000`, `http://192.168.x.x/`, and sites whose DNS answer
  is a private or "fake IP" address). Such a person could reach them without
  the proxy, so nothing is given away. Someone counts as local only when the
  connection comes from a loopback address, the `Host` is `localhost`, a
  `127.x.x.x` address or `[::1]`, **no** forwarding header (`X-Forwarded-*`,
  `Forwarded`, `X-Real-IP`) is present, and `TRUSTED_PROXY` is not set
  (`isLocalUser` in `src/server/request-guard.js`);
- **everyone else** goes through the guard and gets `HostBlocked` for those
  addresses.

A reverse proxy on the same machine that adds no forwarding header, and sends
a `localhost` Host to the app, would make every visitor look local: configure
it to send `X-Forwarded-For` and set `TRUSTED_PROXY`, which switches the local
exception off.

## Local mode (`npm run start:local`)

`LOCAL=1` runs the server for the person on this machine only: it listens on
`127.0.0.1` (an explicit `HOST` must also be a loopback address; anything
else is refused at start-up), every proxied connection may reach
loopback / private addresses, and there is no rate limit. It is for running
Yoroxy on your own machine and using it from that same machine.

## Reverse proxies (`TRUSTED_PROXY`)

`TRUSTED_PROXY=n` says that `n` reverse proxies sit in front of the server;
only then are `X-Forwarded-For` / `X-Forwarded-Host` believed. Set it to the
real number of proxies: too low and every visitor shares the proxy's address
and one rate-limit bucket; too high (or set with no proxy) and clients can
choose their own address.

TLS and `Strict-Transport-Security` are not handled by the app; the TLS
terminator must send HSTS. The Wisp WebSocket must be forwarded by the proxy
as an upgrade to `/wisp/`.

## Content-Security-Policy

Pages built by the server (`src/server/pages/`) get a CSP as an HTTP header and
as a `<meta>` element (the shell is also written into an `about:blank`
window, where no header applies):

- `script-src` lists the SHA-256 hash of each script. `'self'` is
  deliberately absent, as it would also allow any same-origin script. The
  server computes the hashes at start-up and adds `integrity` attributes;
  after changing a script, restart the server.
- `'wasm-unsafe-eval'` appears on one page only,
  `internal/controller-host.html`: it runs the Scramjet core and the
  libcurl transport, which compile WebAssembly from bytes. The allowance
  does not permit `eval()` or inline scripts, and no other page carries
  it.
- `connect-src` is `'self'`, except on the controller host, where it is
  `'self' data:` (`'self'` covers the `/wisp/` WebSocket, `data:` the
  libcurl transport's embedded WebAssembly module). It cannot reach the
  network.
- `style-src` is `'self'`: no page uses inline `<style>` or `style=""`.
- `shell-ui.html` (the sandboxed interface) is the exception to the shape
  above: its scripts are written into the page and pinned by their inline
  hashes (an opaque-origin document cannot use `integrity` without CORS
  headers on every asset), and its policy is stricter: `default-src 'none'`,
  `connect-src 'none'`, no frames, no forms, no wasm allowance.
- A page with an inline script, an inline event handler or a `javascript:` URL
  makes the server refuse to start.
- Browser scripts are classic scripts, not ES modules, because a module graph
  cannot be covered by hashes.
- `frame-ancestors` is sent in the HTTP header policy: `'self'` for the
  pages the shell embeds in iframes (the interface, the internal pages,
  the controller host), `'none'` for the launcher and the shell itself,
  which are top-level documents. Other sites cannot frame any of them.
  It is omitted from the `<meta>` copy, where the directive has no
  effect; apart from it, the header and `<meta>` policies are identical.

## Static files

Only `/assets/*` and `/scramjet/*` are served as static files, plus `/sw.js`
(the service worker entry, served with `Service-Worker-Allowed: /`). HTML is
served from memory, with its CSP, and never from disk. The server refuses to
start if `assets/` or `scramjet/` contains an `.html` file. The Scramjet
WebAssembly module is stored base64-encoded
(`public/scramjet/scramjet.wasm.b64`) and served decoded, with gzip/brotli
compression when the client accepts it, at `/scramjet/scramjet.wasm`; the
`.b64` file itself is not served.

## Logging and errors

- Error responses carry a short message only (`{"error":"not found"}` and
  the like); no stack trace or file path is sent. A refused Wisp stream
  carries only its close-reason byte.
- Proxied destinations are the visitor's browsing history: the Wisp server
  logs warnings and errors only, not connections or destinations
  (`src/server/wisp-gateway.js`).
- Do not log environment variables, request headers, cookies or request
  bodies. The only environment variables the server reads are `PORT`,
  `TRUSTED_PROXY`, `HOST` and `LOCAL` (`src/server/config.js`).

## Resource limits

Keep-alive and header timeouts are set (`src/server/create-server.js`), Wisp
connections are rate limited and capped per client (above), streams inside
one Wisp connection are capped (256 in total, 32 per host, above), and the
Wisp server bounds each stream's send buffer. The Node defaults apply to
the request timeout and to the number of HTTP connections. No load test
has been run, so no further limits are set yet.

On the client side, a Scramjet controller frame belongs to a tab. Frames
of closed tabs go back into a pool and are reused for new tabs, so opening
and closing tabs does not accumulate frames without bound; the pool is
bounded by the tab limit.

## Test-only switches

`createServer({ testOnly })` can allow proxied connections to reach local
addresses for everyone (the guard above is off), turn the rate limit off
(`disableRateLimit`), replace it with a test-sized one (`rateLimit:
{ capacity, refillPerSecond }`), or keep `window.Yoroxy` in the pages.
They exist for the test suite; `index.js` must never pass `testOnly`
(checked by `test/specs/static/refactor-rules.spec.mjs`).

## Vendored Scramjet / Wisp

See `vendor/scramjet/UPSTREAM.md`. `npm run verify:vendor` checks that the
served bundles and the Wisp server sources are the recorded ones, including
the local patches listed there.

## Reporting a vulnerability

No reporting contact has been set for this project yet.
