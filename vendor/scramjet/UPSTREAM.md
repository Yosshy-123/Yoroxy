# Vendored files (Scramjet / Wisp)

The proxy engine consists of Scramjet + the libcurl transport on the browser side and the Wisp server on the server side. Both are copied from npm packages and vendored here. Checksums are recorded in `checksums.json` in this directory and verified with `npm run verify:vendor`.

## Browser bundles (`public/scramjet/`)

| File | Source package | License |
| --- | --- | --- |
| `scramjet.js`, `scramjet.wasm.b64` | `@mercuryworkshop/scramjet@2.1.0` (`dist/`) | AGPL-3.0-only |
| `controller.api.js`, `controller.inject.js`, `controller.sw.js` | `@mercuryworkshop/scramjet-controller@0.1.0` (`dist/`) | AGPL-3.0-only |
| `libcurl.js`, `libcurl.wasm.b64` | `@mercuryworkshop/libcurl-transport@2.0.6` (`dist/index.js`) | AGPL-3.0-only |
| `sw.js` | This repository (service worker entry point, served as `/sw.js`) | AGPL-3.0-only |

Each bundle is the published build unchanged, apart from the removed `sourceMappingURL` comment and the libcurl patches described below. Both wasm modules are vendored base64-encoded; the server decodes them at startup and serves them as `/scramjet/scramjet.wasm` and `/scramjet/libcurl.wasm` (the repository contains text files only, and the `.b64` sources themselves are not served).

Patches applied to `libcurl.js` (each marked with a `Yoroxy patch` comment): the published build embeds its wasm module as a base64 `data:` URL assigned to `wasmBinaryFile`. That string is extracted to `libcurl.wasm.b64` and the assignment is changed to `libcurl.wasm` — a bare name, because the loader resolves it against the script's own directory (`/scramjet/`) — so the module transfers as binary and compiles as it streams in. The build only starts loading its module on its own when `wasmBinaryFile` is a `data:` URL, and otherwise waits for a `load_wasm(url)` call that the transport never makes; further patches make it start loading the file module immediately, keep `load_wasm` from restarting a load already under way, and record the load outcome on `globalThis.__yoroxyLibcurlState` (`loaded` / `aborted`): the `libcurl_load` / `libcurl_abort` document events can fire before the controller host registers its listeners, so the host needs a state it can query and poll instead of relying on the events alone.

## Wisp server (`src/server/wisp/`)

Source: `@mercuryworkshop/wisp-js@0.5.4`, license **LGPL-3.0-or-later**. Copied from the package's `src/`, with `.mjs` renamed to `.js` and import paths adjusted.

- `packet.js`, `logging.js`, `websocket.js`
- `server/connection.js`, `server/filter.js`, `server/net.js`, `server/options.js`, `server/http.js`

The client implementation, CLI, wsproxy mode, extension classes, and browser compatibility shims are not included. The server answers only the Wisp endpoint (`/wisp/`, query string allowed), advertises no extensions, and rejects UDP streams. Runtime dependencies are the npm packages `ws` and `ipaddr.js`.

Patches applied (each marked with a `Yoroxy patch` comment):

- `server/filter.js` / `server/connection.js`: reachability of local destinations is a single per-connection flag (`allowLocalTargets`, defaulting to `false`), decided by `src/server/wisp-gateway.js`. Destination judging is allow-list based: global unicast for everyone (except this host's own interface addresses, which need the flag), loopback / unspecified and private / uniqueLocal / linkLocal / carrierGradeNat only with the flag, and every other range (reserved, multicast, broadcast, 6to4, Teredo, NAT64/SIIT-embedded, and so on) plus unparseable addresses denied for everyone. Destination ports 25, 465, and 587 are denied. Hostnames are validated with IDN names converted to punycode and underscores accepted in labels.
- `server/connection.js`: requests are validated before the hostname is logged or resolved. Invalid packets are counted (including CLOSE for a stream that does not exist): the first 5 are warned about, and the connection is disconnected at 50. Streams are tracked by object identity, so a reused stream_id cannot be closed by the previous stream's processing. The bytes queued on a connection (inbound frames, per-stream queues in both directions, unflushed sends) count toward one byte budget that pauses the producers when crossed; it is a pause threshold, not a hard cap. Clients that do not answer pings are disconnected (a ping every 30 seconds, two intervals to answer), the handshake has a 10-second deadline, and a connection holding no streams, or a stream that moves no bytes, for 30 minutes is closed; ping replies do not count as activity. Warnings a client can trigger at will are rate-limited.
- `server/net.js`: all DNS answers are fetched (`all: true`), cached under the normalized hostname (answers 120 s, failures 10 s, at most 4096 entries), coalesced for the same host, and bounded in concurrency (6 lookups at once), wait-queue length (256 waiters, 2-second queue deadline) and per-lookup deadline (5 seconds). The caller filters answers through the allow-list; connection attempts to at most 16 survivors start staggered 250 ms apart under a 10-second connect deadline and the first to connect wins. A stream's receive queue pauses its upstream socket at 1 MiB, the connection byte budget pauses it too, and sockets are destroyed on close.
- `websocket.js`: send-buffer space is reserved before a frame is handed over, so the 2 MiB cap on unflushed sends holds across concurrent senders; waiting is event-driven. Control frames bypass the reservation under their own 64 KiB outstanding cap, past which the connection is terminated. Inbound frames count toward the connection byte budget and the inbound queue itself is capped at 4 MiB. Sends to a closed socket return immediately. The queue is a head-index FIFO that counts bytes.
- `packet.js`: the payload is a view into the received frame, and serialization writes into a single buffer. Fixed-size payloads (CONTINUE, CLOSE) must be exact; trailing bytes are malformed. Invalid input throws `TypeError`.
- `server/http.js`: frames are at most 1 MiB, permessage-deflate is disabled, and only the `/wisp/` path is handled. A failed handshake is not logged with a stack trace.
- `server/options.js`: holds only the settings the server actually reads. The limits: streams 256 per connection, 32 per host on one connection, and aggregate budgets of 512 per client, 64 per client and destination host, and 4096 overall; streams still connecting 128 per client and 512 overall; counted queued bytes 16 MiB per connection, 64 MiB per client, and 256 MiB overall, with the 4 MiB inbound-queue, 2 MiB unflushed-send, and 64 KiB control-frame caps above; the DNS cache and deadlines above; a 128-packet client send window; and the 30-minute idle timeout. (The 8 MiB per-stream send-queue limit and the invalid-packet, ping, and handshake limits live in `server/connection.js`; the 1 MiB frame cap in `server/http.js`.)
- `logging.js`: leveled logging (the gateway sets WARN, so destinations are logged only at info/debug) with rate-limited warning and error variants for events a client can trigger at will.

## Checksum verification

```sh
npm run verify:vendor
```

This compares the SHA-256 of every file under `public/scramjet/**` and `src/server/wisp/**` against `checksums.json`. It fails if a file is unrecorded, missing, or different. `npm test` and `npm run check` run it before the tests, and CI runs it as its own step, so a vendored change whose checksums were not re-recorded fails locally first. Checkout does not rewrite these files' line endings (see `.gitattributes`), so the bytes verified are the bytes recorded.

## Updating

1. Fetch the new package versions and replace the files in the layout above. Remove the bundles' `sourceMappingURL` comments and base64-encode the wasm. For `libcurl.js`, extract the base64 `data:` URL assigned to `wasmBinaryFile` into `libcurl.wasm.b64` (76-column lines) and set the assignment to `libcurl.wasm` (a bare name: the loader prepends the script's directory), and re-apply the load-start and load-state patches described above, each with its `Yoroxy patch` comment.
2. Re-apply the Wisp server patches to the new copy (the `Yoroxy patch` comments mark them).
3. Re-record the checksums.

```sh
node scripts/verify-vendor.mjs --update
```

4. Confirm with `npm run verify:vendor` and the tests (`npm test`).
