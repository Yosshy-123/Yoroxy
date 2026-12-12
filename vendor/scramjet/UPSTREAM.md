# Vendored files (Scramjet / Wisp)

The proxy engine consists of Scramjet + the libcurl transport on the browser side and the Wisp server on the server side. Both are copied from npm packages and vendored here. Checksums are recorded in `checksums.json` in this directory and verified with `npm run verify:vendor`.

## Browser bundles (`public/scramjet/`)

| File | Source package | License |
| --- | --- | --- |
| `scramjet.js`, `scramjet.wasm.b64` | `@mercuryworkshop/scramjet@2.1.0` (`dist/`) | AGPL-3.0-only |
| `controller.api.js`, `controller.inject.js`, `controller.sw.js` | `@mercuryworkshop/scramjet-controller@0.1.0` (`dist/`) | AGPL-3.0-only |
| `libcurl.js` | `@mercuryworkshop/libcurl-transport@2.0.6` (`dist/index.js`) | AGPL-3.0-only |
| `sw.js` | This repository (service worker entry point, served as `/sw.js`) | AGPL-3.0-only |

Each bundle is the published build as-is, with only the `sourceMappingURL` comment removed. The wasm is vendored base64-encoded; the server decodes it at startup and serves it as `/scramjet/scramjet.wasm` (the repository contains text files only).

## Wisp server (`src/server/wisp/`)

Source: `@mercuryworkshop/wisp-js@0.5.4`, license **LGPL-3.0-or-later**. Copied from the package's `src/`, with `.mjs` renamed to `.js` and import paths adjusted.

- `packet.js`, `logging.js`, `websocket.js`
- `server/connection.js`, `server/filter.js`, `server/net.js`, `server/options.js`, `server/http.js`

The client implementation, CLI, wsproxy mode, extension classes, and browser compatibility shims are not included. The server answers only the Wisp endpoint (`/wisp/`, query string allowed), offers no extensions, and rejects UDP streams. Runtime dependencies are the npm packages `ws` and `ipaddr.js`.

Patches applied (each marked with a `Yoroxy patch` comment):

- `server/filter.js` / `server/connection.js`: reachability of local destinations is a per-connection setting (`allowPrivateIps` / `allowLoopbackIps`, both defaulting to `false`), decided by `src/server/wisp-gateway.js`. Destination judging is allow-list based: global unicast for everyone, loopback / unspecified with loopback permission, private / linkLocal / carrierGradeNat with private permission only, and every other range (reserved, multicast, 6to4, Teredo, NAT64/SIIT-embedded, and so on) plus unparseable addresses denied for everyone. Destination ports 25 and 587 are denied, and streams are capped at 256 per connection and 32 per host.
- `server/connection.js`: requests are validated before the hostname is logged or resolved. Invalid packets are counted and the connection is disconnected at the limit. Streams are tracked by object identity, so a reused stream_id cannot be closed by the previous stream's processing. Clients that do not answer pings are disconnected.
- `server/net.js`: all DNS answers are fetched (`all: true`), cached under the normalized hostname, coalesced for the same host, and limited in concurrency. The caller filters them through the allow-list and connects in order, with a deadline. Upstream sockets pause when the receive queue exceeds its byte cap and are destroyed on close.
- `websocket.js`: the send buffer is capped in bytes, and sends to a closed socket return immediately. The queue is a head-index FIFO that counts bytes.
- `packet.js`: the payload is a view into the received frame, and serialization writes into a single buffer. Invalid input throws `TypeError`.
- `server/http.js`: frames are at most 1 MiB, permessage-deflate is disabled, and only the `/wisp/` path is handled.
- `server/options.js`: holds only the settings the server actually reads, including the stream limits above.

## Checksum verification

```sh
npm run verify:vendor
```

This compares the SHA-256 of every file under `public/scramjet/**` and `src/server/wisp/**` against `checksums.json`. It fails if a file is unrecorded, missing, or different.

## Updating

1. Fetch the new package versions and replace the files in the layout above. Remove the bundles' `sourceMappingURL` comments and base64-encode the wasm.
2. Re-apply the Wisp server patches to the new copy (the `Yoroxy patch` comments mark them).
3. Re-record the checksums.

```sh
node scripts/verify-vendor.mjs --update
```

4. Confirm with `npm run verify:vendor` and the tests (`npm test`).
