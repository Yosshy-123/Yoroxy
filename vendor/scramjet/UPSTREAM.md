# Vendored files (Scramjet / Wisp)

The proxy engine consists of Scramjet + the libcurl transport on the browser side and the Wisp server on the server side. Both are copied from npm packages and vendored here, with local patches. Checksums are recorded in `checksums.json` in this directory and verified with `npm run verify:vendor`. The runtime npm dependencies are `ws` and `ipaddr.js`; the vendored Wisp code also uses this repository's `src/server/log-limit.js`.

## Browser bundles (`public/scramjet/`)

| File | Source package | Package license |
| --- | --- | --- |
| `scramjet.js`, `scramjet.wasm` | `@mercuryworkshop/scramjet@2.1.0` (`dist/scramjet.js`, `dist/scramjet.wasm`) | AGPL-3.0-only |
| `controller.api.js`, `controller.inject.js`, `controller.sw.js` | `@mercuryworkshop/scramjet-controller@0.1.0` (`dist/`) | AGPL-3.0-only |
| `libcurl.js`, `libcurl.wasm` | `@mercuryworkshop/libcurl-transport@2.0.6` (`dist/index.js`) | AGPL-3.0-only |
| `sw.js` | This repository (service worker entry point, served as `/sw.js` and `/scramjet/sw.js`) | AGPL-3.0-only |

`scramjet.js` and the controller files are the published builds unchanged apart from the removed trailing `sourceMappingURL` comment. Both wasm modules are vendored as binary files; the server validates them at startup and serves them as `/scramjet/scramjet.wasm` and `/scramjet/libcurl.wasm`.

Patches applied to `libcurl.js` (each marked with a `Yoroxy patch` comment): the published build embeds its wasm module as a base64 `data:` URL assigned to `wasmBinaryFile`. That string is decoded to `libcurl.wasm` and the assignment is changed to `libcurl.wasm` — a bare name, because the loader resolves it against the script's own directory (`/scramjet/`) — so the module transfers as binary and compiles as it streams in. The build only starts loading its module on its own when `wasmBinaryFile` is a `data:` URL, and otherwise waits for a `load_wasm(url)` call that the transport never makes; further patches make it start loading the file module immediately, keep `load_wasm` from restarting a load already under way, and record the load outcome on `globalThis.__yoroxyLibcurlState` (`loaded` / `aborted`): the `libcurl_load` / `libcurl_abort` document events can fire before the controller host registers its listeners, so the host needs a state it can query and poll instead of relying on the events alone.

Licenses inside the bundles: the libcurl-transport package metadata says AGPL-3.0-only while its bundled README copyright notice says AGPL-3.0-or-later. `libcurl.js` itself contains a libcurl.js component under LGPL-3.0 and C libraries under Apache-2.0 (mbedtls), MIT (cjson, brotli, nghttp2), and the zlib license, named with URLs in the bundle's copyright block. The Scramjet and controller tarballs ship no license file, only package metadata. The repository root `LICENSE` is the AGPL-3.0 text.

## Wisp server (`src/server/wisp/`)

Source: `@mercuryworkshop/wisp-js@0.5.4`, license **LGPL-3.0-or-later**. Copied from the package's `src/`, with `.mjs` renamed to `.js` and import paths adjusted:

- `packet.js`, `logging.js`, `websocket.js`
- `server/connection.js`, `server/filter.js`, `server/net.js`, `server/options.js`, `server/http.js`

The client implementation, CLI, wsproxy mode, extension classes, entry points, and browser compatibility shims are not included. The server answers only the Wisp endpoint (`/wisp/`, query string allowed), advertises no extensions, and rejects UDP streams. Whether a connection speaks Wisp v2 is decided by the presence of the `sec-websocket-protocol` header; without it the connection is v1 and has no Info exchange. The LGPL-3.0 text is in `LICENSE.LGPL-3.0` in this directory.

Each vendored file carries one `Yoroxy patch` comment at the top summarising its changes; the changes themselves are extensive (hundreds of lines per file against upstream), so updating is a three-way merge between the old upstream, the vendored copy, and the new upstream — the comments alone do not re-apply the patches. The patches:

- `server/filter.js` / `server/connection.js`: reachability of local destinations is a single per-connection flag (`allowLocalTargets`, defaulting to `false`), decided by `src/server/wisp-gateway.js`. Destination judging is allow-list based: global unicast for everyone (except this host's own interface addresses, which need the flag; the interface list is cached for 30 seconds), loopback / unspecified and private / uniqueLocal / linkLocal / carrierGradeNat only with the flag, and every other range (reserved, multicast, broadcast, 6to4, Teredo, NAT64/SIIT-embedded, and so on) plus unparseable addresses denied for everyone. IPv4-mapped IPv6 is unwrapped before judging. Destination ports 25, 465, and 587 are denied. Hostnames are validated before logging or resolution: at most 253 characters, IDN names converted to punycode, underscores accepted in labels, `%` refused, a trailing dot allowed, IP literals passed through.
- `server/connection.js`: invalid packets are counted — text frames, stream_id 0, duplicate CONNECT, CONTINUE from the client, unknown types, parse failures, and CONNECT packets refused by the rate limit — with the first few warned about through a shared log rate limiter and the connection disconnected at 50. DATA and CLOSE for an ended or unknown stream are teardown traffic and are dropped, not counted. Streams are tracked by object identity, so a reused stream_id cannot be closed by the previous stream's processing. The client send window starts at 128 packets; a CONTINUE with `buffer_remaining = 128 − queued` is sent every 64 packets received. Client data that would exceed the byte budget, an 8 MiB per-stream send queue, or 256 queued packets closes that stream as throttled. The bytes queued on a connection (inbound frames, per-stream queues in both directions, unflushed sends) count toward one byte budget that pauses the upstream sockets when crossed and resumes them at 75%; it is a pause threshold, not a hard cap. Clients that do not answer pings are disconnected (a ping every 30 seconds, roughly two intervals to answer, judged on the 30-second tick), the v2 handshake has a 10-second deadline, and a connection holding no streams, or a stream that moves no bytes, for 30 minutes is closed (also judged on the tick); ping replies do not count as activity. Warnings a client can trigger at will are rate-limited. The aggregate budgets and the CONNECT rate limit are supplied by the gateway (`streamBudget`); the vendored server on its own does not enforce them.
- `server/net.js`: all DNS answers are fetched (`all: true`) through the OS resolver, deduplicated, cached under the normalized hostname (answers 120 s, failures 10 s, local queue/timeout failures 1 s, at most 4096 entries, LRU-evicted), coalesced for the same host, and bounded in concurrency (6 lookups at once), wait-queue length (256 waiters, 2-second queue deadline) and per-lookup deadline (5 seconds). IP literals skip the cache. The caller filters answers through the allow-list; connection attempts to at most 16 survivors (IPv4/IPv6 interleaved beyond that) start staggered 250 ms apart — immediately when an earlier attempt fails — each under its own 10-second connect deadline, and the first to connect wins. When every attempt fails the cached answers are evicted. A stream's receive queue pauses its upstream socket at 1 MiB and resumes below 512 KiB; the connection byte budget pauses it too. Sockets use keep-alive (30 s) and NoDelay, and are destroyed on close.
- `websocket.js`: send-buffer space is reserved before a frame is handed over, so the 2 MiB cap on unflushed sends holds across concurrent senders (a single data frame larger than the cap passes when nothing else is in flight); waiting is event-driven. Control frames bypass the reservation wait under their own 64 KiB outstanding cap, past which the connection is terminated without sending; they still count toward the reserved bytes and the connection byte budget. Inbound frames count toward the connection byte budget, and a frame that would push the inbound queue past 4 MiB terminates the connection. Sends to a closed socket return immediately. The queue is a head-index FIFO that counts bytes.
- `packet.js`: the payload is a view into the received frame, and serialization writes into a single buffer. Fixed-size payloads (CONTINUE, CLOSE) must be exact; trailing bytes are malformed. Invalid input throws `TypeError`.
- `server/http.js`: frames are at most 1 MiB, permessage-deflate is disabled, and only the `/wisp/` path is handled. A failed handshake is not logged with a stack trace.
- `server/options.js`: holds only the settings the server actually reads, including `wisp_version: 2`. The limits: streams 256 per connection, 32 per host on one connection, and aggregate budgets of 512 per client, 64 per client and destination host, and 4096 overall; streams still connecting 128 per client and 512 overall; counted queued bytes 16 MiB per connection, 64 MiB per client, and 256 MiB overall, with the 4 MiB inbound-queue, 2 MiB unflushed-send, and 64 KiB control-frame caps above; the DNS cache and deadlines above; a 128-packet client send window; and the 30-minute idle timeout. (The 8 MiB / 256-packet per-stream send-queue limits and the invalid-packet, ping, and handshake limits live in `server/connection.js`; the 1 MiB frame cap in `server/http.js`; the connection caps — 8 per client, 512 overall — and the connection and CONNECT rate limits in the gateway, `src/server/wisp-gateway.js` and `src/server/create-server.js`.)
- `logging.js`: leveled logging (the default level is INFO; the gateway sets WARN on import, so destinations are logged only at info/debug) with rate-limited warning and error variants for events a client can trigger at will, backed by `src/server/log-limit.js`.

## Checksum verification

```sh
npm run verify:vendor
```

This compares every file under `public/scramjet/**` and `src/server/wisp/**` against `checksums.json` (SHA-256 of the contents; a symlink is recorded by its target text and other special files by kind, never followed or opened). It fails if a file is unrecorded, missing, or different, and says how to re-record. `npm test` and `npm run check` run it before the tests, and CI runs it as its own step, so a vendored change whose checksums were not re-recorded fails locally first. `.gitattributes` keeps checkout from rewriting these files' line endings, so the bytes verified are the bytes recorded.

## Updating

1. Fetch the new package versions (check the tarballs' integrity and the packages' license metadata, and the version ranges of the runtime dependencies `ws` and `ipaddr.js`). Replace the browser bundles in the layout above, without overwriting `public/scramjet/sw.js`, which is this repository's own file. Remove the Scramjet/controller bundles' trailing `sourceMappingURL` comments. Copy `dist/scramjet.wasm` as `scramjet.wasm`. For `libcurl.js`, decode the base64 `data:` URL assigned to `wasmBinaryFile` into `libcurl.wasm` and set the assignment to `libcurl.wasm` (a bare name: the loader prepends the script's directory), and re-apply the load-start and load-state patches described above, each with its `Yoroxy patch` comment.
2. Three-way merge the Wisp server: old upstream, current vendored copy, new upstream, keeping the patches described above and each file's summary comment.
3. Update the versions and licenses in this file.
4. Re-record the checksums (this prints what changed and writes the record atomically).

```sh
node scripts/verify-vendor.mjs --update
```

5. Confirm with `npm run check` and the full tests (`npm test`).
