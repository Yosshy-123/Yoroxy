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

- `packet.js`, `extensions.js`, `logging.js`, `websocket.js`, `compat.js`
- `server/connection.js`, `server/filter.js`, `server/net.js`,
  `server/options.js`, `server/http.js`

The client implementation, the CLI and the wsproxy mode are not included:
the server only answers the Wisp endpoint (`/wisp/`).

Local patches, each marked with a `Yoroxy patch` comment at the site:

- `server/connection.js` / `server/filter.js`: whether a connection may
  reach private / loopback destinations is a per-connection setting
  (`allowPrivateIps` / `allowLoopbackIps`, both default `false`) decided by
  `src/server/wisp-gateway.js`, instead of the process-wide
  `options.allow_private_ips` / `options.allow_loopback_ips`. This keeps
  the SSRF guard on for everyone except the person on this machine (and
  local mode / tests, where the gateway allows it for every connection).
- `server/http.js`: paths that do not end in `/` are refused instead of
  being served by the wsproxy mode, which is not vendored.

Runtime dependencies of the vendored server are the npm packages `ws` and
`ipaddr.js` (see `package.json`).
