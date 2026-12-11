# Vendored Scramjet / Wisp files

The proxy engine is Scramjet with a libcurl transport in the browser and a
Wisp server on this machine. The files below are vendored copies; their
checksums are recorded in `checksums.json` next to this file and checked by
`node scripts/verify-vendor.mjs` (`--update` records a new baseline after a
deliberate vendor update or patch change).

## Browser bundles (`public/scramjet/`)

| File | Source package | License |
| --- | --- | --- |
| `scramjet.js`, `scramjet.wasm.b64` (the wasm, base64-encoded; the server decodes it) | `@mercuryworkshop/scramjet@2.1.0` (`dist/`) | AGPL-3.0-only |
| `controller.api.js`, `controller.inject.js`, `controller.sw.js` | `@mercuryworkshop/scramjet-controller@0.1.0` (`dist/`) | AGPL-3.0-only |
| `libcurl.js` | `@mercuryworkshop/libcurl-transport@2.0.6` (`dist/index.js`) | AGPL-3.0-only |
| `sw.js` | this repository (service worker entry, served at `/sw.js`) | AGPL-3.0-only |

The `sourceMappingURL` comment is removed from each bundle; the code is
otherwise the published build.

## Wisp server (`src/server/wisp/`)

Source: `@mercuryworkshop/wisp-js@0.5.4`, license **LGPL-3.0-or-later**.
Copied from the package's `src/` tree, `.mjs` renamed to `.js` with import
paths adjusted:

- `packet.js`, `logging.js`, `websocket.js`
- `server/connection.js`, `server/filter.js`, `server/net.js`,
  `server/options.js`, `server/http.js`

The client implementation, the CLI, the wsproxy mode, the extension
classes and the browser compatibility shim are not included: the server
only answers the Wisp endpoint (`/wisp/`, query string allowed), offers
no extensions, and refuses UDP streams.

Local patches, each marked with a `Yoroxy patch` comment at the site:

- `server/connection.js` / `server/filter.js`: whether a connection may
  reach private / loopback destinations is a per-connection setting
  (`allowPrivateIps` / `allowLoopbackIps`, both default `false`) decided
  by `src/server/wisp-gateway.js`. The destination check is an
  allow-list: globally routable unicast for everyone, loopback /
  unspecified with the loopback permission, private / link-local /
  carrier-grade NAT with the private permission, every other range
  (reserved, multicast, 6to4, Teredo, NAT64/SIIT embeddings, ...) and
  unparseable addresses refused for everyone. Destination ports 25 and
  587 are refused, and stream counts are limited per connection (256
  total, 32 per host).
- `server/connection.js`: requests are validated before the hostname is
  logged or resolved; invalid packets are counted and the connection is
  dropped past a cap; streams are tracked by identity so a reused
  stream_id cannot be closed by a previous stream's tasks; a client
  that stops answering pings is terminated.
- `server/net.js`: DNS answers are fetched whole (`all: true`), cached
  by normalized hostname, coalesced while in flight and bounded in
  concurrency; the caller filters the answers through the allow-list
  and dials them in order with a connect deadline. Upstream sockets
  pause when their receive queue grows past a byte cap and are
  destroyed on close.
- `websocket.js`: the send buffer is capped in bytes, sending to a
  closed socket returns instead of polling it, and queues are
  head-index FIFOs with byte accounting.
- `packet.js`: payloads are views into the received frame and
  serialization writes one buffer; invalid input throws `TypeError`.
- `server/http.js`: frames are capped at 1 MiB, permessage-deflate is
  off, and only the `/wisp/` pathname is served.
- `server/options.js`: only settings the server reads, with the stream
  limits above.

Runtime dependencies of the vendored server are the npm packages `ws` and
`ipaddr.js` (see `package.json`).
