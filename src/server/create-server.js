/*
 * Assembles the HTTP server. Nothing listens until the caller says so, and
 * nothing here reads process.env or touches process-wide state (see
 * config.js and lifecycle.js), so tests can create and close servers freely.
 *
 *   const { server, close } = createServer({ trustedProxy });
 *   server.listen(port);
 *
 * Options:
 *   publicDir      directory served (default: ../../public)
 *   trustedProxy   reverse proxies in front (see config.js)
 *   local          true: run for the person on this machine only
 *                  (start.js argument): every proxied connection may reach
 *                  loopback / private addresses and there is no rate
 *                  limit. The caller binds the listen address.
 *   testOnly       switches that exist for the test suite and must never be
 *                  set by the real entry points (index.js and
 *                  scripts/start-local.mjs, through start.js):
 *     allowLocalTargets  true: proxied connections may reach loopback /
 *                        private addresses for everyone. Off, only the
 *                        person on this machine may (see
 *                        wisp-gateway.js); everyone else is refused: the
 *                        SSRF guard.
 *     disableRateLimit   true: no per-client rate limit on /wisp/
 *     rateLimit          { capacity, refillPerSecond } replacing
 *                        DEFAULT_RATE_LIMIT
 *     exposeTestHooks    keep window.Yoroxy in the served pages
 *
 * The Wisp gateway (and the WebSocket stack under it) is imported on
 * the first upgrade request, not at start-up: serving the shell needs
 * none of it, and the import is a noticeable share of the time to
 * listen. The first upgrade waits for the import; later ones use the
 * gateway directly.
 *
 * Returns { server, close }.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequestHandler } from './static-routes.js';
import { buildShellPages } from './pages/page-registry.js';
import { createRateLimiter } from './rate-limit.js';
import { isIgnorableNetworkError } from './network-errors.js';
import { warnLimited } from './log-limit.js';
import { WISP_PATH } from './wisp-path.js';
import { hasDuplicateHost, isMissingHost } from './request-guard.js';
import {
  watchStreams,
  handleRoutingError,
  handleUpgradeError,
  installServerErrorHandlers,
} from './error-handlers.js';
import { securityHeaderLines } from './security-headers.js';

const DEFAULT_PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');

/*
 * Charged once per Wisp connection, not per proxied request: one
 * connection carries a whole shell's traffic. 300 connections of burst,
 * then 60 per second per client, is far above any person's browsing
 * (reconnects included) and still stops a script from churning
 * connections against the server. Simultaneous connections are capped
 * separately in wisp-gateway.js.
 */
const DEFAULT_RATE_LIMIT = Object.freeze({ capacity: 300, refillPerSecond: 60 });

/*
 * Keep-alive and header timeouts exceed the 60 s idle timeout common to load
 * balancers (e.g. AWS ALB): a server that closes an idle connection first
 * makes the balancer reuse a dead socket and return sporadic 502s.
 * headersTimeout must be larger than keepAliveTimeout.
 */
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS = 70_000;
// A whole request (headers plus body; this server takes no bodies) must
// finish well inside the header timeout's order of magnitude, and the
// number of simultaneous sockets is bounded: each Wisp connection is
// capped separately in wisp-gateway.js, this caps everything else.
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_CONNECTIONS = 1024;
// How long after listen before the large vendored bodies are
// pre-compressed (static-routes.js): long enough that a server created
// and closed at once (tests) never pays for it, short enough to be
// done before a first web navigation in real use.
const PREWARM_DELAY_MS = 1_000;
// While close() waits for the HTTP server, idle connections are
// dropped on this cadence: a request that was in flight when close
// began finishes into a keep-alive connection that is idle only
// afterwards, and without a later sweep it would hold shutdown for
// the whole keep-alive timeout.
const CLOSE_IDLE_SWEEP_MS = 100;

export function createServer({ publicDir = DEFAULT_PUBLIC_DIR, trustedProxy = 0, local = false, testOnly = {} } = {}) {
  if (local && trustedProxy > 0) {
    throw new Error('local mode and trustedProxy cannot be combined');
  }
  const {
    allowLocalTargets = false,
    disableRateLimit = false,
    rateLimit = DEFAULT_RATE_LIMIT,
    exposeTestHooks = false,
  } = testOnly;

  const root = path.resolve(publicDir);
  const pages = buildShellPages({ publicDir: root, exposeTestHooks });
  const handleRequest = createRequestHandler({ publicDir: root, pages, trustedProxy });
  // Wisp carries the proxied traffic over one WebSocket per shell. Who may
  // reach loopback / private destinations through it is decided per
  // connection in wisp-gateway.js; local mode and tests may allow it for
  // everyone.
  const limiter = disableRateLimit || local ? null : createRateLimiter(rateLimit);

  let gateway = null;
  let gatewayLoading = null;
  let closed = false;
  function loadGateway() {
    if (!gatewayLoading) {
      gatewayLoading = import('./wisp-gateway.js').then(
        ({ createWispGateway }) => {
          gateway = createWispGateway({
            limiter,
            trustedProxy,
            allowLocalTargets: allowLocalTargets || local,
          });
          if (closed) gateway.close();
          return gateway;
        },
        (err) => {
          // A failed import must not poison every later upgrade: the
          // next one retries the load from scratch.
          gatewayLoading = null;
          throw err;
        },
      );
    }
    return gatewayLoading;
  }

  const server = http.createServer((req, res) => {
    watchStreams(req, res);

    try {
      handleRequest(req, res);
    } catch (err) {
      handleRoutingError(err, res, req);
    }
  });

  server.on('upgrade', (req, socket, head) => {
    // Covers the socket until the gateway takes it over; the gateway
    // and the WebSocket install their own error handling, so this
    // one is removed on a successful handover instead of logging
    // every later socket error a second time.
    const onSocketError = (err) => {
      // Code/name only, rate-limited: a client can produce these at
      // will, and the error object can carry request details.
      if (!isIgnorableNetworkError(err)) {
        warnLimited('upgrade-socket', 'Socket error during upgrade:', err.code || err.name);
      }
    };
    socket.on('error', onSocketError);
    const handOver = (loaded) => {
      try {
        if (loaded.handleUpgrade(req, socket, head)) {
          socket.removeListener('error', onSocketError);
        } else {
          socket.destroy();
        }
      } catch (err) {
        handleUpgradeError(err, socket);
      }
    };

    // A duplicate or missing Host header is a malformed request,
    // refused the same way as on the plain-HTTP path
    // (static-routes.js): the same-site check reads that host, and
    // Node kept only the first of a duplicate.
    if (hasDuplicateHost(req) || isMissingHost(req)) {
      const headers = securityHeaderLines().join('\r\n');
      socket.end(`HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n${headers}\r\n\r\n`);
      setTimeout(() => socket.destroy(), 1000).unref();
      return;
    }
    const url = typeof req.url === 'string' ? req.url : '';
    if (url.split('?')[0] !== WISP_PATH) {
      socket.destroy();
      return;
    }
    if (gateway) {
      handOver(gateway);
      return;
    }
    if (closed) {
      socket.destroy();
      return;
    }
    loadGateway().then(
      (loaded) => {
        if (closed || socket.destroyed) {
          socket.destroy();
          return;
        }
        handOver(loaded);
      },
      (err) => handleUpgradeError(err, socket),
    );
  });

  // Pre-compress the large vendored bodies once listening and idle, so
  // a first web navigation does not wait on compression. The timer is
  // unref'd and cleared on close: it never keeps the process alive.
  let prewarmTimer = null;
  server.once('listening', () => {
    prewarmTimer = setTimeout(() => {
      prewarmTimer = null;
      handleRequest.prewarmLargeVariants().catch(() => {});
    }, PREWARM_DELAY_MS);
    prewarmTimer.unref();
  });

  installServerErrorHandlers(server);
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.maxConnections = MAX_CONNECTIONS;

  let closePromise = null;
  /*
   * Shutdown: stop accepting first, so no new connection or upgrade
   * can arrive while the rest is being torn down; then close Wisp
   * (its sockets are upgraded connections the HTTP server would
   * otherwise wait on) and drop idle HTTP connections, repeatedly
   * while waiting (CLOSE_IDLE_SWEEP_MS). A gateway
   * still loading is closed as soon as it arrives; upgrades after
   * close are refused above. A closed server cannot listen again:
   * its gateway, limiter and pages are gone, so a second listen
   * would serve a shell whose proxy is dead.
   */
  const listen = server.listen.bind(server);
  server.listen = (...args) => {
    if (closed) throw new Error('server is closed and cannot listen again');
    return listen(...args);
  };
  function close() {
    if (closePromise) return closePromise;
    closed = true;
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    closePromise = (async () => {
      const httpClosed = server.listening
        ? new Promise((resolve) => server.close(() => resolve()))
        : Promise.resolve();
      if (!gateway && gatewayLoading) await gatewayLoading.catch(() => {});
      // The gateway owns the limiter and disposes it on close; when
      // the gateway never arrived (its import failed), disposal is
      // still owed here.
      if (gateway) gateway.close();
      else if (limiter) limiter.dispose();
      server.closeIdleConnections();
      const sweep = setInterval(() => server.closeIdleConnections(), CLOSE_IDLE_SWEEP_MS);
      sweep.unref();
      try {
        await httpClosed;
      } finally {
        clearInterval(sweep);
      }
    })();
    return closePromise;
  }

  return { server, close };
}
