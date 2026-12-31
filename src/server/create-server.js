/*
 * Assembles the HTTP server. Nothing listens until the caller says so, and
 * nothing here reads process.env or touches process-wide state (see
 * config.js and lifecycle.js), so tests can create and close servers freely.
 *
 *   const { server, close } = createServer({ trustedProxy });
 *   server.listen(port);
 *
 * Options (every default is the one in the signature below;
 * start.js passes the operator configuration config.js read,
 * so a bare createServer() is not the deployed configuration):
 *   publicDir      directory served (default: ../../public)
 *   trustedProxy   reverse proxies in front (see config.js;
 *                  default 0, none believed)
 *   local          true: run for the person on this machine only
 *                  (start.js argument): only the local user (a loopback
 *                  Host from a loopback connection, no sign of a
 *                  reverse proxy; request-guard.js) is served at all,
 *                  on the plain-HTTP routes and the Wisp upgrade alike,
 *                  and that user's same-site proxied connections
 *                  may reach every destination class except cloud
 *                  metadata and platform endpoint addresses, with
 *                  the token buckets below off, the byte rate
 *                  included (an ALLOWED_ORIGINS embedding page
 *                  gets only the operator-opened classes, and the
 *                  connection, stream and queued-byte caps still
 *                  apply). Anyone else - a rebound name resolving
 *                  to loopback included - is refused. The caller
 *                  binds the listen address. Default false.
 *   limits         resource limits (limits.js; default the
 *                  standard profile, resolveLimits())
 *   trustedProxySources
 *                  CIDR ranges forwarded headers are believed
 *                  from (default null: any source, which matters
 *                  only with trustedProxy above 0)
 *   allowedOrigins origins whose pages may open /wisp/
 *                  connections (default null: none, same-site
 *                  only)
 *   destinationCidrs
 *                  CIDR ranges a destination must lie in
 *                  (default null: no CIDR narrowing)
 *   destinationAccess
 *                  the operator-opened destination classes
 *                  (default null: every class closed, the
 *                  local user's loopback class aside;
 *                  wisp-gateway.js)
 *   destinationPorts
 *                  the operator's destination port lists
 *                  (default null: no operator list; the
 *                  built-in blocked ports still refuse)
 *   clientBytesPerSecond
 *                  the per-client proxied byte rate (default
 *                  0: that rate is off here; the deployed
 *                  default is config.js's, which start.js
 *                  passes in)
 *   testOnly       switches that exist for the test suite and must never be
 *                  set by the real entry points (index.js and
 *                  scripts/start-local.mjs, through start.js):
 *     allowLocalTargets  true: every proxied connection may reach
 *                        every destination class except cloud
 *                        metadata and platform endpoint
 *                        addresses, whoever it comes from, and
 *                        the local gate on the upgrade is
 *                        bypassed (the plain-HTTP local gate
 *                        is not). This is the test switch only;
 *                        local mode never sets it. Off, the
 *                        destination policy is wisp-gateway.js's:
 *                        the classes the operator opened, the
 *                        local user's loopback class, and in
 *                        local mode every
 *                        class for that user's same-site
 *                        connections; everyone else is refused
 *                        the closed classes: the SSRF guard.
 *     disableRateLimit   true: every token bucket is off - the
 *                        static, Wisp-connection and refusal
 *                        buckets created below, and with them
 *                        the gateway's CONNECT and byte-rate
 *                        buckets, which hang off the connection
 *                        limiter. The connection, stream and
 *                        queued-byte caps and the deadlines
 *                        still apply. Local mode turns the
 *                        same buckets off the same way, so
 *                        the three replacements below have no
 *                        effect under either.
 *     rateLimit          { capacity, refillPerSecond } replacing
 *                        DEFAULT_RATE_LIMIT, the Wisp-connection
 *                        bucket alone
 *     refusalRateLimit   { capacity, refillPerSecond } replacing
 *                        REFUSAL_RATE_LIMIT
 *     staticRateLimit    { capacity, refillPerSecond } replacing
 *                        STATIC_RATE_LIMIT
 *     exposeTestHooks    mark the served pages data-yoroxy-test="1",
 *                        which leaves the window.Yoroxy global
 *                        in place instead of sealing it
 *     headerDeadlineMs   the incomplete-request deadline below,
 *                        replaced (it must be positive) so
 *                        tests need not wait it out
 *     responseFlushStallMs
 *                        the response-flush stall deadline below,
 *                        replaced the same way
 *
 * The Wisp gateway (and the WebSocket stack under it) is not
 * imported at start-up: serving the shell needs none of it, and
 * the import is a noticeable share of the time to listen. Once
 * listening and idle it is imported ahead of need (the prewarm
 * below), so an import failure surfaces in the log at start-up
 * instead of on the first visitor's upgrade; an upgrade that
 * arrives before that waits for the import, and later ones use
 * the gateway directly.
 *
 * Returns { server, close, gauges }: gauges() reads the
 * current-value metrics gauges (metrics.js) - the socket
 * categories counted here and the gateway's live totals.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequestHandler } from './static-routes.js';
import { buildShellPages } from './pages/page-registry.js';
import { createByteRateLimiter, createRateLimiter } from './rate-limit.js';
import { isIgnorableNetworkError } from './network-errors.js';
import { warnLimited, errorLimited } from './log-limit.js';
import { WISP_PATH } from './wisp-path.js';
import { clientKey, hasDuplicateHost, hasInvalidHost, hasRequestBody, hasUnknownExpect, hasUnsupportedHttpVersion, isAllowedOrigin, isMissingHost, isSameSiteRequest, isSecureRequest, parseRequestTarget, webSocketHandshakeRefusal } from './request-guard.js';
import { effectiveCap, resolveLimits } from './limits.js';
import { normalizeIp } from './ip-address.js';
import { count } from './metrics.js';
import {
  watchStreams,
  handleRoutingError,
  handleUpgradeError,
  installServerErrorHandlers,
  refuseSocket,
  sendJsonError,
} from './error-handlers.js';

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
 * Plain-HTTP requests per client, CONNECT included: it is
 * admitted through this same bucket before its 405 (the
 * connect listener below), so churning CONNECTs costs what
 * churning plain requests costs. A shell load fetches dozens
 * of assets and a shared-NAT client key is many people
 * loading at once, so the bucket is deep; it exists to stop a
 * script hammering the static routes (each answer can be
 * megabytes of wasm) and to bound the work an admitted or
 * admission-refused request can cause, not to shape ordinary
 * browsing. A request past it is answered 429 with
 * Connection: close (static-routes.js admitRequest), in the
 * plain shape as in the bare CONNECT shape: the 429 spends
 * no token, so keep-alive would let a client past the bucket
 * draw uncharged 429s at line rate. The answered refusals
 * that never reach admission spend the refusal bucket below
 * instead.
 */
const STATIC_RATE_LIMIT = Object.freeze({ capacity: 1200, refillPerSecond: 200 });

/*
 * Answered refusals per socket address, for every refusal
 * that never reaches admission and so spends no static token:
 * an upgrade refusal this boundary or the gateway answers (a
 * malformed upgrade, a cross-site one, one past a connection
 * cap), a malformed request the parser refused (clientError,
 * error-handlers.js), a plain request or CONNECT on an
 * upgrade-only socket, and a complete plain request past the
 * per-socket request cap that Node drops with its own bare
 * 503 (the dropRequest listener below). Each spends one
 * token, and a refusal past the bucket is answered 429 with
 * Retry-After instead of its own status - the dropped request
 * excepted: its bare 503 is Node's, queued before any listener
 * could shape it, so past the bucket its socket is destroyed
 * instead, which stops later chunks being parsed at all (the
 * chunk already being parsed is finished either way) at the
 * cost of any admitted responses still in flight ahead of the
 * excess on that socket. Without it those refusals were
 * entries with no rate at all: an admitted or
 * admission-refused plain request or CONNECT spends a static
 * token and an accepted upgrade a connection token (60 per
 * second above), but a refused upgrade, a malformed request,
 * an upgrade-only 503 and a dropped excess request spent
 * nothing, so connections could be churned against the
 * refusal paths as fast as they could be opened - each
 * refusal closes its socket, which bounds how many stand at
 * once, not how fast they are replaced. One bucket across all
 * of them, so alternating refusal shapes does not multiply
 * the rate. The numbers are the static bucket's, a design
 * choice: a refusal costs about a malformed plain request's
 * work, so it is priced the same, burst included - a
 * shared-NAT address, or the proxy every visitor arrives
 * through, can produce legitimate refusals in a bunch (a busy
 * cap, cross-site pages), and the burst is what keeps those
 * answering with their own status. The charge is the socket's
 * own address, never a forwarded identity the request claims:
 * a malformed or cross-site sender must not be able to spend
 * a claimed victim's budget, and a malformed request's
 * forwarded chain is inside unparsed bytes that cannot be
 * believed at all. The cost of that key is the sharing
 * itself: behind shared NAT or a trusted proxy one churner
 * can empty the bucket for everyone sharing the socket
 * address, whose refusals then answer 429 instead of their
 * own status until it refills. Accepted traffic neither
 * spends nor meets this bucket, so that sharing can mask a
 * refusal but cannot refuse a well-formed request or upgrade;
 * the one reach past that is a socket that pipelines complete
 * requests past the per-socket cap while the shared bucket is
 * empty, whose admitted responses the destroy above can cut -
 * a sequential keep-alive client never presents a dropped
 * request, however many requests it makes, because the cap's
 * last answer says Connection: close and it reconnects.
 * A refusal that is not answered - a socket destroyed with
 * nothing written because a response is still in flight ahead
 * of it or the FIN is already sent - spends nothing: no 429
 * could be written for it either, and the request ahead of
 * it on that socket already spent its token. A dropped
 * request past a shutdown FIN is that shape - its bare 503
 * cannot be written - and spends nothing either. The drain 503
 * spends nothing either, in every shape it is answered - a
 * plain request, a CONNECT, a well-formed /wisp/ upgrade
 * refused 'closed' at this boundary or by the gateway: it
 * exists only while shutdown drains the sockets admitted
 * before it, a finite set no new connection joins, and
 * charging one shape of it would let the bucket mask that
 * shape as a 429 the others never answer. Off with the other
 * token buckets (local mode, tests).
 */
const REFUSAL_RATE_LIMIT = Object.freeze({ capacity: 1200, refillPerSecond: 200 });

/*
 * Keep-alive and header timeouts exceed the 60 s idle timeout common to load
 * balancers (e.g. AWS ALB): a server that closes an idle connection first
 * makes the balancer reuse a dead socket and return sporadic 502s.
 * headersTimeout must be larger than keepAliveTimeout.
 */
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS = 70_000;
// A whole request (headers plus body; this server takes no bodies) must
// finish well inside the header timeout's order of magnitude. The
// number of simultaneous sockets is bounded where maxConnections is
// set below.
const REQUEST_TIMEOUT_MS = 120_000;
// Slowloris bound: a request that has started arriving must
// finish arriving - headers and body - within this long of the
// moment the server is waiting on it (see the connection
// handler for the accounting). The header timeout above cannot
// serve here - it also governs idle keep-alive sockets and must
// stay above the load balancer's idle timeout - so this deadline
// is armed only while bytes of an incomplete request are
// outstanding and no response is in flight: an idle keep-alive
// socket, with nothing outstanding, is never armed.
const HEADER_DEADLINE_MS = 15_000;
// Slow-reader bound, the response-side counterpart of the
// incomplete-request deadline: a plain-HTTP socket with response
// bytes still buffered (socket.writableLength above zero) whose
// flushing makes no progress for this long is destroyed, counted
// http_response_flush_stall. Progress is socket.bytesWritten
// advancing: the buffered count itself does not fall while a
// draining reader is fed slice by slice - each flushed slice is
// replaced by the next, and the sampled count sits at one slice -
// where bytesWritten advances exactly as fast as the reader lets
// the writer proceed.
// Without it a client that stops reading a large asset holds its
// HTTP socket slot - and the buffered body - without bound: the
// header deadline is paused while a response is in flight, the
// keep-alive timeout governs only idle sockets, and the request
// timeout governs receiving the request, so none of them ends a
// stalled flush. Progress, not total time, is the test: a reader
// that keeps draining, however slowly, is never cut, where a
// total response deadline would truncate exactly the slow
// download it should let finish. That test is only observable
// because large bodies are written in slices (static-routes.js
// writeBody): one multi-megabyte chunk counts into bytesWritten
// whole the moment it is handed over, and holds writableLength at
// its full length until it has flushed entire, so a draining
// reader would be indistinguishable from a stopped one. The
// value is a design choice:
// twice the incomplete-request deadline, so a reader gets longer
// to resume than a sender gets to finish arriving, and inside
// the keep-alive timeout. The cost is a download paused - by
// the reader, or by a network stall - for longer than this with
// bytes still buffered here: the connection is cut and the
// client must retry, where before it could resume indefinitely.
// A response already flushed into the kernel is not this
// deadline's business (writableLength 0): the keep-alive timeout
// bounds that socket instead. The sweep that judges progress
// runs at a quarter of the stall window (capped at a second),
// so the cut lands within a quarter-window of the deadline
// however the window is set, and a progressing reader is
// observed often enough that its progress is seen.
const RESPONSE_FLUSH_STALL_MS = 30_000;
// Cap on the per-socket unaccounted-byte buffer the deadline
// accounting retains (pipelined bytes whose request has not
// been emitted yet). A design choice: far above the header cap,
// far below anything a non-pipelining client can produce, since
// its bytes are accounted chunk by chunk. Past it the accounting
// is dropped and the deadline alone governs the socket.
const MAX_UNACCOUNTED_BUFFER_BYTES = 128 * 1024;
// Cap on the chunk objects the deadline accounting retains for
// those bytes (one per data event, so a byte-at-a-time sender
// makes one per byte). Past it the retained chunks are joined
// into one buffer - a copy of at most the byte cap above, paid
// once per this many chunks instead of on every chunk - so the
// per-chunk object overhead stays bounded however slowly the
// bytes arrive. A design choice, like the byte cap.
const MAX_UNACCOUNTED_CHUNKS = 1024;
// Requests one socket may present over its life. Node emits
// every pipelined request as it parses, however many responses
// are still unflushed, so without a bound a client can pipeline
// tens of thousands of requests on one socket and make the
// server hold a response object (and its queued body) for each
// - measured at roughly 1.5-1.7 KiB of RSS per extra held
// pipelined request on a page or 404 route and roughly
// 7-9 KiB on a static-asset route (100 sockets pipelining
// 256 requests each behind a body the client is not reading,
// RSS against the same sockets holding one request each).
// The bound therefore has to be read as a product with the
// plain-HTTP socket cap (limits.js): what one socket may
// hold, times how many sockets may hold it at once, is a
// term of the memory sizing (README.md, Deploying), however
// long the holding lasts - a reader draining slowly enough
// to keep making flushing progress holds its pipelined
// responses past every stall deadline, and the static rate
// bucket only prices how fast they accumulate, not how many
// stand once accumulated. The obvious backpressure, pausing
// the socket while too many responses are in flight and
// resuming as they finish,
// is not available here: the deadline accounting below needs a
// data listener on the socket, and with that listener present
// pause/resume crashes the process inside Node's socketOnData
// when a pipelined flood resumes (measured on Node 24,
// ERR_INTERNAL_ASSERTION; the listener ahead of the parser's
// avoids the crash only by never receiving data, which would
// silently disable the accounting). So the bound is Node's own
// per-socket request cap: at most this many plain requests are
// ever emitted on one socket, in flight or not, and the last
// response carries Connection: close. The number is a design
// choice, sized by that product: at the standard profile's
// 1,024 plain-HTTP sockets, 32 held responses a socket at the
// measured asset-route cost extrapolate to roughly 256 MiB,
// inside the 1 GiB sizing beside the 256 MiB queued-byte
// pause threshold, where 256 a socket would extrapolate to
// roughly 2 GiB on that route and past the sizing on the
// page route too; at the small profile's 256 sockets the
// same cap extrapolates to roughly 64 MiB. A browser holds a
// handful of requests per connection and does not pipeline,
// and a shell load's dozens of assets spread over its
// connections, so 32 is still far above either; the cost is
// a sequential keep-alive connection replaced after every
// 32 requests instead of every 256, which the client's next
// request does transparently.
//
// What happens past the cap is this server's wiring, not
// Node's alone (accountRequest and the dropRequest listener
// below). When the cap-th plain request is emitted the socket
// is paused and never resumed - the crash above is in the
// resume, and nothing past the cap will be served, so there
// is nothing to resume for - which stops later chunks being
// parsed at all. Excess already in the chunk being parsed is
// beyond that: Node emits dropRequest for each complete plain
// request past the cap in it and queues its own bare 503 for
// each (no security headers, no JSON body - an answer this
// server does not shape, because Node writes it before any
// listener could replace it; the successful 101, written by
// the ws library, is the other). Those drops are counted
// (http_requests_dropped_cap) and each spends a refusal-bucket
// token (REFUSAL_RATE_LIMIT above); past that bucket the
// socket is destroyed, which stops later chunks being parsed
// but not the rest of the chunk already being parsed - Node
// finishes that chunk, drops and bare 503 queueing included,
// however the listener ends the socket - and cuts any admitted
// responses still in flight ahead of the excess. That cost
// falls only on a socket pipelining past the cap at a rate the
// bucket does not cover; a client that does not pipeline past
// it presents no dropped request at all. Once every admitted
// response has finished the socket is ended,
// which may cut queued bare 503s: the last admitted response
// already said Connection: close, so the excess is the
// client's to retry on a new connection either way. It is
// not destroyed as soon as that ending flushes: the excess
// bytes still unread in the receive buffer would turn the
// destroy into a reset, discarding admitted response bytes
// the client has not read yet. A peer that still holds the
// socket open once the ending has flushed is destroyed
// after the incomplete-request deadline instead, so the
// socket's budget counts are bounded either way. That
// deadline is not armed for bytes past the cap - complete
// dropped requests are not an incomplete request, and a
// partial one behind them will never be served - so a peer
// that reads the ending closes with the last admitted
// response instead of lingering to the keep-alive timeout,
// and neither ending is counted as a header deadline. A
// CONNECT, an upgrade
// or a malformed request past the cap in that same chunk is
// not a dropRequest at all: Node still emits it, and its own
// handler judges it as it would behind any in-flight
// response.
const MAX_REQUESTS_PER_SOCKET = 32;
// Request headers are a Host, an Accept-Encoding and a cookie at
// most for this server; Node's default cap, stated explicitly so
// it cannot drift with the runtime.
const MAX_HEADER_SIZE_BYTES = 16 * 1024;
// How long after listen before the large vendored bodies are
// pre-compressed (static-routes.js): long enough that a server created
// and closed at once (tests) never pays for it, short enough to be
// done before a first web navigation in real use.
const PREWARM_DELAY_MS = 1_000;
// While close() waits for the HTTP server, idle connections are
// ended on this cadence: a request that was in flight when close
// began finishes into a keep-alive connection that is idle only
// afterwards, and without a later sweep it would hold shutdown for
// the whole keep-alive timeout. The sweep is this server's own,
// not server.closeIdleConnections(): that drops a socket whose
// response has finished even while its bytes are still buffered
// for a slow client, truncating the download shutdown was meant
// to let finish. Only a socket with nothing in flight and
// nothing unflushed (writableLength 0) is ended here, and ending
// here is a FIN, not a destroy (closeIdleSockets below): bytes
// already flushed into the kernel for a slow reader are still
// unread by that reader, and a destroy can reset the connection
// over them. The destroy comes only once the whole drain is
// judged done (close below), by which point reading after the
// FIN has had its chance to reveal work still owed.
const CLOSE_IDLE_SWEEP_MS = 100;

export function createServer({
  publicDir = DEFAULT_PUBLIC_DIR,
  trustedProxy = 0,
  trustedProxySources = null,
  local = false,
  limits = resolveLimits(),
  allowedOrigins = null,
  destinationCidrs = null,
  destinationAccess = null,
  destinationPorts = null,
  clientBytesPerSecond = 0,
  testOnly = {},
} = {}) {
  if (local && trustedProxy > 0) {
    throw new Error('local mode and trustedProxy cannot be combined');
  }
  const {
    allowLocalTargets = false,
    disableRateLimit = false,
    rateLimit = DEFAULT_RATE_LIMIT,
    refusalRateLimit = REFUSAL_RATE_LIMIT,
    staticRateLimit = STATIC_RATE_LIMIT,
    exposeTestHooks = false,
    headerDeadlineMs = HEADER_DEADLINE_MS,
    responseFlushStallMs = RESPONSE_FLUSH_STALL_MS,
  } = testOnly;
  if (!(headerDeadlineMs > 0)) {
    throw new Error('testOnly.headerDeadlineMs must be positive');
  }
  if (!(responseFlushStallMs > 0)) {
    throw new Error('testOnly.responseFlushStallMs must be positive');
  }

  const root = path.resolve(publicDir);
  const pages = buildShellPages({ publicDir: root, exposeTestHooks });
  // The limiters hold a sweep interval from creation: if
  // anything below throws while assembling the server (the
  // static routes refusing the tree, an invalid rate limit),
  // the intervals are disposed before the error propagates,
  // not left running in a process that has no server.
  let staticLimiter = null;
  let staticByteLimiter = null;
  let handleRequest;
  let limiter = null;
  let refusalLimiter = null;
  try {
    staticLimiter = disableRateLimit || local ? null : createRateLimiter(staticRateLimit);
    // Page and static bodies spend their own byte bucket at
    // the proxied rate (rate-limit.js chargeStatic), separate
    // from the gateway's bucket so neither spends the other's;
    // off with the other rate limits and at a configured 0.
    staticByteLimiter = disableRateLimit || local ||
        !(clientBytesPerSecond > 0)
      ? null
      : createByteRateLimiter({ bytesPerSecond: clientBytesPerSecond });
    handleRequest = createRequestHandler({
      publicDir: root,
      pages,
      trustedProxy,
      trustedProxySources,
      staticLimiter,
      staticByteLimiter,
      local,
    });
    limiter = disableRateLimit || local ? null : createRateLimiter(rateLimit);
    refusalLimiter = disableRateLimit || local ? null : createRateLimiter(refusalRateLimit);
  } catch (err) {
    staticLimiter?.dispose();
    staticByteLimiter?.dispose();
    limiter?.dispose();
    refusalLimiter?.dispose();
    throw err;
  }
  // One answered refusal against the refusal bucket
  // (REFUSAL_RATE_LIMIT above), shared by this boundary's
  // refusals, the gateway's and the parser's (error-handlers.js),
  // so alternating refusal shapes does not multiply the rate:
  // null when the refusal may answer with its own status (a
  // token spent, or the bucket off), else the Retry-After
  // seconds for the 429 that answers instead. Keyed by the
  // socket's own address, normalized as clientKey normalizes
  // it, never a forwarded identity the request claims - a
  // malformed request has no parsed identity to claim with.
  function chargeRefusal(socket) {
    if (!refusalLimiter) return null;
    const socketKey = normalizeIp(socket.remoteAddress);
    return refusalLimiter.take(socketKey)
      ? null
      : refusalLimiter.retryAfterSeconds(socketKey);
  }
  // The HTTPS judgement every refusal and error answered here
  // carries for HSTS (security-headers.js), counted by trusted
  // hops as the static routes count it.
  const secureRequest = (req) => isSecureRequest(req, trustedProxy, trustedProxySources);
  // Wisp carries the proxied traffic over one WebSocket per shell. Who may
  // reach loopback / private destinations through it is decided per
  // connection in wisp-gateway.js. Local mode and the test-only switch
  // are passed separately: local mode gates the upgrade on the local
  // user and opens every class to their same-site connections,
  // the test switch opens every class to everyone and bypasses
  // that gate.

  let gateway = null;
  let gatewayLoading = null;
  let closed = false;
  function loadGateway() {
    if (!gatewayLoading) {
      gatewayLoading = import('./wisp-gateway.js').then(
        ({ createWispGateway }) => {
          let created;
          try {
            created = createWispGateway({
              limiter,
              chargeRefusal,
              trustedProxy,
              trustedProxySources,
              allowLocalTargets,
              localMode: local,
              limits,
              allowedOrigins,
              destinationCidrs,
              destinationAccess,
              destinationPorts,
              clientBytesPerSecond,
            });
          } catch (err) {
            // A gateway that fails to be created is a failed
            // load like a failed import below: not cached, so
            // the next upgrade retries from scratch instead of
            // meeting this rejection forever.
            gatewayLoading = null;
            throw err;
          }
          gateway = created;
          if (closed) {
            // The load landed after close() gave up waiting for
            // it, so nobody awaits this close: a failure is
            // logged here rather than surfacing as an unhandled
            // rejection in a process already shutting down.
            // Its own bucket: the gateway's per-socket close
            // warnings (wisp-gateway.js) must not suppress it.
            const logCloseFailure = (err) =>
              errorLimited('gateway-late-close', 'Wisp gateway close failed:', err.code || err.name);
            try {
              gateway.close().catch(logCloseFailure);
            } catch (err) {
              logCloseFailure(err);
            }
          }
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

  /*
   * Plain-HTTP socket counting, the HTTP half of the socket
   * budgets (the connection handler below assigns each socket;
   * maxConnections at the bottom is only the combined ceiling).
   * A socket inside both the total and the per-client HTTP cap -
   * the per-client cap stepping down as the total fills, like
   * every per-client cap (limits.js effectiveCap) - is counted
   * here and may serve plain requests. A socket past
   * either cap is not refused outright - it may be the Wisp
   * connection the other budget still has room for - but it is
   * upgrade-only: a plain request on it is a 503, and if it has
   * not presented an upgrade within the grace period (the
   * incomplete-request deadline, reused as the bound for
   * presenting a whole request) it is disconnected. Without
   * this, plain-HTTP sockets could fill the combined ceiling
   * and starve Wisp entirely, per client as well as in total;
   * with it, each budget is reachable however full the other is.
   * A counted socket leaves the count only when the gateway
   * accepts (tracks) its upgrade, or when it closes: a refused
   * upgrade stays counted until its socket is gone, so refused
   * upgrades cannot be mass-produced outside every budget.
   * Upgrade-only sockets are themselves bounded by the Wisp
   * caps they are waiting to enter - at most that many can be
   * accepted at once, in total and per client, the per-client
   * bound stepping down with the Wisp total's fill exactly as
   * admission there does (upgradeOnlyPerClientBound below) -
   * so one client cannot fill the combined ceiling with idle
   * sockets that never upgrade, past the per-client HTTP cap
   * that used to destroy them at connect. Counted HTTP
   * sockets, upgrade-only sockets and accepted Wisp sockets
   * are three disjoint categories, each bounded on its own;
   * the combined ceiling
   * below is their sum, so no category's sockets can make
   * another category's budget unreachable.
   *
   * Behind a trusted proxy the per-client half of this cannot
   * be judged at connect: every visitor arrives from the
   * proxy's address, and the forwarded identity is inside the
   * first request's headers. Such a socket is therefore
   * counted against the total alone (or held upgrade-only
   * past it) with no client key, and assignForwardedClient
   * below attaches it to its forwarded client at that first
   * request, CONNECT or upgrade, applying the per-client cap
   * and the upgrade-only per-client bound retroactively: a
   * counted socket past its client's cap moves to
   * upgrade-only, so its plain request meets the same 503 an
   * over-cap socket meets without a proxy, and its upgrade
   * is admitted from the Wisp budget the same way; a socket
   * past the upgrade-only bound itself is refused at that
   * presentation (503, as the plain and gateway refusals
   * are) instead of destroyed at a connect that could not
   * know its client. A later presentation naming a different
   * forwarded client - a proxy pooling backend connections
   * across clients - is judged the same way under the new
   * client: the socket's per-client place moves to that
   * client, a counted socket past the new client's cap moves
   * to upgrade-only or is refused past the upgrade-only
   * bound, and an upgrade-only socket stays upgrade-only
   * with only its per-client waiting place moved, never
   * promoted to a counted socket the total did not admit.
   * A presentation naming the client the socket already
   * stands under is not re-judged, so a socket counted past
   * a bound that has since stepped down keeps its place, as
   * above. A socket that never presents a
   * request has no forwarded identity to judge and stays in
   * the total alone, bounded by that cap, the combined
   * ceiling and the keep-alive and header timeouts - the
   * proxy is the only place that can bound those per client.
   */
  const sockets = new Set(); // every admitted socket, for the close sweep
  const socketsByClient = new Map(); // client key -> counted plain-HTTP sockets
  let httpSocketCount = 0; // counted plain-HTTP sockets, all clients
  const upgradeOnlyByClient = new Map(); // client key -> upgrade-only sockets
  let upgradeOnlyCount = 0; // upgrade-only sockets, all clients
  // The per-client upgrade-only bound at the Wisp budget's
  // current fill: the same stepped cap (limits.js
  // effectiveCap) the gateway would judge this client's next
  // Wisp connection by, so a client cannot hold more waiting
  // sockets than could be admitted as it fills. Judged only
  // when a socket takes a waiting place (connect, and
  // assignForwardedClient behind a trusted proxy): sockets
  // already waiting past a bound that has since stepped down
  // keep their places, as a client above the stepped Wisp
  // cap keeps its connections. Before the gateway loads
  // there are no Wisp connections to fill it, so the bound
  // is the whole per-client cap.
  function upgradeOnlyPerClientBound() {
    return effectiveCap(
      limits.maxWispConnectionsPerClient,
      gateway ? gateway.gauges().wisp_connections_current : 0,
      limits.maxWispConnectionsTotal,
    );
  }
  // The per-client plain-HTTP bound at a given counted total:
  // the same stepped cap every per-client budget is judged by
  // (limits.js effectiveCap), so as the HTTP total fills the
  // remaining sockets spread across clients instead of going
  // to whoever already holds the most. The total judged is
  // the one before the candidate socket, as at every other
  // admission: at connect the candidate is not counted yet,
  // and at forwarded-client assignment the socket is counted
  // already, so its own place is left out there - the same
  // socket meets the same bound on either path. Sockets
  // already counted past a bound that has since stepped down
  // keep their places, as above.
  function httpPerClientBound(total) {
    return effectiveCap(
      limits.maxHttpConnectionsPerClient,
      total,
      limits.maxHttpConnections,
    );
  }
  const socketState = new WeakMap(); // socket -> counting + deadline accounting
  // The per-client places alone, released apart from their
  // totals when a socket's forwarded client changes
  // (assignForwardedClient below): each is released only when
  // it was taken - behind a trusted proxy a socket can hold a
  // place in a total before it has a client key, and one
  // refused at assignment for a per-client bound never took a
  // per-client place to release. At most one of the two is
  // held, under state.clientKey.
  function releaseClientPlace(state, flag, byClient) {
    if (!state[flag]) return;
    state[flag] = false;
    const open = (byClient.get(state.clientKey) || 1) - 1;
    if (open <= 0) byClient.delete(state.clientKey);
    else byClient.set(state.clientKey, open);
  }
  const releaseUpgradeOnlyClient = (state) =>
    releaseClientPlace(state, 'countedUpgradeOnlyClient', upgradeOnlyByClient);
  const releaseCountedClient = (state) =>
    releaseClientPlace(state, 'countedClientSocket', socketsByClient);
  function releaseUpgradeOnly(state) {
    if (!state?.countedUpgradeOnly) return;
    state.countedUpgradeOnly = false;
    upgradeOnlyCount = Math.max(0, upgradeOnlyCount - 1);
    releaseUpgradeOnlyClient(state);
  }
  function releaseHttpSocket(state) {
    if (!state) return;
    if (state.countedHttpSocket) {
      state.countedHttpSocket = false;
      httpSocketCount = Math.max(0, httpSocketCount - 1);
    }
    releaseCountedClient(state);
  }
  /*
   * Attaches a socket admitted behind a trusted proxy to the
   * forwarded client its presentation names, applying the
   * per-client caps retroactively (the counting comment
   * above): at its first request, CONNECT or upgrade, and
   * again whenever a later presentation names a different
   * forwarded client, as a proxy pooling backend connections
   * across clients presents. A no-op without a trusted proxy
   * - the connection handler judged the connection address
   * at connect - and on a presentation naming the client the
   * socket already stands under. The old per-client place
   * is released and the new one judged in this one
   * synchronous judgement, so the socket is never counted to
   * two clients at once and a refused presentation leaves it
   * holding only its place in a total, counted to neither
   * client, until it closes - the shape a first presentation
   * refused past a bound already leaves. Returns false only
   * when the socket is past the upgrade-only bound itself,
   * where the caller refuses the presentation; a socket
   * merely moved to upgrade-only returns true and meets that
   * category's ordinary disposition (a plain request's 503
   * in handlePlainRequest and the CONNECT listener, an
   * upgrade admitted to the gateway). The forwarded key is
   * judged exactly as every other per-client judgement
   * judges it (clientKey: an untrusted source or a chain
   * that does not match the hop count falls back to the
   * connection address, and a forwarded entry that is not an
   * address is never an identity), so assignment mints no
   * bucket the rate limits would not.
   */
  function assignForwardedClient(req) {
    const state = socketState.get(req.socket);
    if (!state || trustedProxy === 0) return true;
    const key = clientKey(req, trustedProxy, trustedProxySources);
    if (key === state.clientKey) return true;
    // The client changed (or is first known): its old
    // per-client place, if any, is released under the old key
    // before the new key stands, and the judgement below
    // takes a place under the new client or none. The place
    // in a total is kept throughout: a counted socket stays
    // counted unless it moves to upgrade-only below, and an
    // upgrade-only socket is never promoted.
    releaseCountedClient(state);
    releaseUpgradeOnlyClient(state);
    state.clientKey = key;
    if (state.countedHttpSocket) {
      const open = socketsByClient.get(key) || 0;
      if (open < httpPerClientBound(httpSocketCount - 1)) {
        state.countedClientSocket = true;
        socketsByClient.set(key, open + 1);
        // A socket an earlier presentation left upgrade-only
        // in the counted total - refused past the upgrade-only
        // bound under that client - stands counted again under
        // a client with room for it.
        state.upgradeOnly = false;
        return true;
      }
      // Past its client's cap: the socket is upgrade-only
      // from here, as it would have been admitted at connect
      // had its client been known there. It leaves the
      // counted category only once its upgrade-only place is
      // taken below: one refused for the upgrade-only bound
      // keeps the counted place it was admitted with until
      // it closes, as a refused upgrade does, so the refusal
      // flushing is not outside every budget.
      state.upgradeOnly = true;
      state.upgradeOnlyReason = 'per_client';
    } else if (!state.countedUpgradeOnly) {
      // No place in either total: the gateway has accepted
      // this socket, or its counts were released at its close,
      // so there is no per-client place to move.
      return true;
    }
    // Upgrade-only, whether past the total at connect or
    // under an earlier client - its place in the total
    // already taken, its client's released above or not yet
    // taken - or just judged above, still holding its counted
    // place. The bound is the Wisp caps it is waiting to
    // enter, per client (stepped down with the Wisp total's
    // fill, upgradeOnlyPerClientBound) and in total, as at
    // connect. The reason names the bound that refuses: a
    // socket that was
    // upgrade-only past the HTTP total at connect carries
    // 'total' from there, but the per-client bound below is
    // what refuses it now, and the refusal is counted as
    // that bound's (the upgrade handler, and the plain and
    // CONNECT refusals that read the same reason).
    if ((upgradeOnlyByClient.get(key) || 0) >= upgradeOnlyPerClientBound()) {
      state.upgradeOnlyReason = 'per_client';
      return false;
    }
    if (!state.countedUpgradeOnly) {
      if (upgradeOnlyCount >= limits.maxWispConnectionsTotal) {
        state.upgradeOnlyReason = 'total';
        return false;
      }
      releaseHttpSocket(state);
      state.countedUpgradeOnly = true;
      upgradeOnlyCount += 1;
    }
    state.countedUpgradeOnlyClient = true;
    upgradeOnlyByClient.set(key, (upgradeOnlyByClient.get(key) || 0) + 1);
    return true;
  }
  // An upgrade refused at this boundary, before the gateway:
  // counted like a gateway refusal and answered with a bare
  // status line, destroyed once it has flushed (refuseSocket),
  // so the socket's budget count and ceiling slot are held for
  // the flush, not for a fixed linger. Charged to the refusal
  // bucket for the socket's own address, exactly as a gateway
  // refusal is (wisp-gateway.js): one bucket across every
  // answered refusal, so alternating refusal shapes does not
  // multiply the rate, and past it the answer is a 429 counted
  // as that cause instead of the refusal's own status. The one
  // exception is the drain refusal ('closed'): like the plain and
  // CONNECT drain 503s it spends nothing (REFUSAL_RATE_LIMIT
  // above).
  function rejectUpgradeSocket(socket, status, reason = null, req = null, headers = {}) {
    const retryAfter = status === 503 && reason === 'closed' ? null : chargeRefusal(socket);
    if (retryAfter !== null) {
      status = 429;
      reason = 'refusal_rate';
      headers = { 'Retry-After': String(retryAfter) };
    }
    count(`wisp_upgrade_rejected_${status}`);
    if (reason) count(`wisp_upgrade_rejected_${status}_${reason}`);
    refuseSocket(socket, status, headers, {
      stylesheet: req !== null && handleRequest.isStylesheetRequest(req),
      secure: req !== null && secureRequest(req),
    });
  }

  /*
   * A plain-HTTP request with a response object: every plain
   * entry Node can emit - the ordinary request, checkContinue
   * and checkExpectation (the Expect listeners below) - shares
   * everything up to routing: stream watching, the
   * finished-response counter, and the ending, drain and
   * upgrade-only refusals in that order, so none can drift
   * into answering a request another would have refused
   * first. `serve` is what answers once those pass.
   */
  function handlePlainRequest(req, res, serve) {
    watchStreams(req, res);
    res.on('finish', () => count(`http_response_${Math.floor(res.statusCode / 100)}xx`));

    // A plain request parsed only after the shutdown sweep
    // ended this socket as idle (endSocketGracefully resumes
    // it once the FIN has flushed, so work that had arrived
    // but not yet been parsed is seen at all): the FIN is
    // already sent, so no answer - not even the drain 503
    // below - can be written for it. It is read and discarded
    // instead of destroying the socket: bytes of an earlier
    // download may still be unread by the client on this same
    // socket, and a destroy with this request's bytes unread
    // in the receive buffer would reset the connection over
    // them. Reading on also lets the peer's own FIN arrive
    // and close the socket; a peer that holds its side open
    // instead is destroyed at the ending's deadline, which is
    // also the bound on how long a body can be discarded
    // here. Shutdown waits for that peer from here on
    // (endingWait): the response object Node made for this
    // request never finishes - nothing can be written for
    // it - so the socket itself closing is what completes
    // the ending, and accountRequest counts no response in
    // flight for it (below). Counted as the drain refusal it
    // is, without the 503 answer the drain refusal below
    // writes and without a finished-response count.
    const endingState = socketState.get(req.socket);
    if (endingState?.ending) {
      count('http_drain_refused');
      endingState.endingWait = true;
      req.resume();
      return;
    }

    // This server takes no request bodies: no route reads one,
    // so a request carrying a body (hasRequestBody,
    // request-guard.js) is answered without consuming it, and
    // the connection closes with the answer - Connection:
    // close on this response and on any pipelined response
    // already emitted behind it, the socket ended once they
    // have all finished (accountRequest). Promising keep-alive
    // instead would be a lie the parser then breaks: a body
    // that is malformed after its headers - an invalid chunk, a
    // trailer naming Content-Length, a Transfer-Encoding the
    // strict parser refuses, a chunk extension spelled with
    // the bad whitespace RFC 9112 allows and the strict parser
    // does not - destroys the connection after a keep-alive
    // answer, and a request pipelined behind it is lost with
    // no warning to retry it. Reading the body away instead
    // would hold the answer until the whole body arrived and
    // make the server receive however much a client chose to
    // send to a route that never wanted it; closing costs one
    // reconnect after an answer that is a refusal or a redirect
    // in every ordinary case (a form submission to a proxied
    // address, a wrong method), and shell traffic, which sends
    // no bodies, never pays it. The closing answer is owed even
    // when the body's framing is itself malformed - the parser
    // reports that only after the request was emitted, while
    // the answer may still be building - so the clientError it
    // raises does not cut the answer off (the
    // installServerErrorHandlers call below). A
    // Content-Length of 0 carries
    // no body and keeps the connection like any other request.
    const bodyState = socketState.get(req.socket);
    if (bodyState && (bodyState.closeAfterResponse || hasRequestBody(req))) {
      bodyState.closeAfterResponse = true;
      res.setHeader('Connection', 'close');
    }

    // Shutdown has begun and the listening socket is still
    // draining (close below): a request that arrives now on a
    // connection that was idle when close began is refused,
    // not served. A connection that already had a request in
    // flight or arriving when close began (drainAdmitted, set
    // by close) may finish that work - its headers may only
    // complete, and be emitted, during the drain - but the
    // mark is consumed by the first request admitted after
    // close (servePlainRequest, once admission has passed it),
    // so each socket admits at most one new request during
    // the drain. A request admission refuses - malformed, past
    // the static rate, a rebound name in local mode - does not
    // consume it: it was never admitted, and the work the
    // mark exists to let finish is still owed its one
    // admission. Each such refusal is priced as it is outside
    // the drain (a static token, or the closing 429 past the
    // bucket), and a socket left idle between them is ended
    // by the close sweep, so repeating them holds neither
    // the mark's socket nor shutdown. Without consuming it
    // at admission, a connection with a partial request at
    // close could keep pipelining fresh requests and be
    // served without bound for as long as the drain lasted.
    // Requests the parser had already emitted before close
    // began are not judged here at all: however many were
    // pipelined, they are in flight and finish. The bound is
    // that set plus the one request the mark admits after
    // close; the next is refused 503.
    if (closed && !socketState.get(req.socket)?.drainAdmitted) {
      count('http_drain_refused');
      res.setHeader('Connection', 'close');
      res.once('finish', () => req.socket.end());
      sendJsonError(req, res, 503, 'service unavailable', {
        stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req),
      });
      return;
    }

    // Behind a trusted proxy this request is where the
    // socket takes its forwarded client - first, or again
    // when it names a different one - and the per-client
    // cap is applied to it (assignForwardedClient): a socket
    // that moves to upgrade-only here, or is past the
    // upgrade-only bound itself, meets the refusal below
    // exactly as an over-cap socket does without a proxy.
    assignForwardedClient(req);

    // An upgrade-only socket (past the plain-HTTP caps above)
    // gets an explicit 503 for a plain request, and the
    // connection closes with it: it was admitted for the Wisp
    // budget, not as a way to queue plain requests past the cap
    // and upgrade afterwards. The refusal never reaches
    // admission, so it spends no static token; it spends a
    // refusal-bucket token for the socket's own address
    // instead (REFUSAL_RATE_LIMIT above), and past that bucket
    // the answer is the 429 an admission rate refusal answers,
    // counted as that cause and not as the upgrade-only
    // refusal it masks, as a masked upgrade refusal is counted.
    const state = socketState.get(req.socket);
    if (state?.upgradeOnly) {
      const retryAfter = chargeRefusal(req.socket);
      res.setHeader('Connection', 'close');
      res.once('finish', () => req.socket.end());
      if (retryAfter !== null) {
        count('http_refusal_rate_refused');
        res.setHeader('Retry-After', String(retryAfter));
        sendJsonError(req, res, 429, 'too many requests', {
          stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req),
        });
      } else {
        count(`http_connection_refused_${state.upgradeOnlyReason}`);
        sendJsonError(req, res, 503, 'service unavailable', {
          stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req),
        });
      }
      return;
    }
    serve(req, res);
  }

  /*
   * One plain request, whichever entry emitted it: the drain
   * and upgrade-only refusals (handlePlainRequest), then
   * admission (static-routes.js admitRequest: the static rate
   * charge, the target, Host and HTTP-version judgements, and
   * the local-mode gate), then the Expect judgement
   * (hasUnknownExpect, request-guard.js - the list judgement
   * every path shares, not Node's substring classification
   * that chose the entry), and only then routing. An unknown
   * expectation is the JSON 417, counted, and only for an
   * admitted request: a request refused ahead of it is
   * counted as that refusal, not as an expectation refusal,
   * so an unknown Expect is no way around any of them.
   * No entry writes a 100: no route reads a request body, so
   * there is never a body to invite - a request carrying one
   * is answered with Connection: close without consuming it
   * (handlePlainRequest), and a request carrying none has
   * nothing to continue. The final response is the answer
   * either way, and a client that was holding its body for
   * the 100 never sends it. Without a checkContinue listener
   * Node would write that 100 itself, before any of this,
   * for any value merely containing the text 100-continue.
   */
  function servePlainRequest(req, res) {
    handlePlainRequest(req, res, (request, response) => {
      try {
        const parsed = handleRequest.admitRequest(request, response);
        if (parsed === null) return;
        // Admission passed: this request is the one the drain
        // mark admits, if shutdown has begun and the mark is
        // still held (handlePlainRequest above). Consumed
        // here, not when the request was first presented, so
        // a request admission refused leaves the mark for the
        // work it was set for; an unknown Expect below is
        // still this admitted request's answer and spends it.
        if (closed) {
          const drainState = socketState.get(request.socket);
          if (drainState) drainState.drainAdmitted = false;
        }
        if (hasUnknownExpect(request)) {
          count('http_expectation_refused');
          sendJsonError(request, response, 417, 'expectation failed', {
            stylesheet: handleRequest.isStylesheetRequest(request), secure: secureRequest(request),
          });
          return;
        }
        // Routing is async only where a precondition waits for
        // a compressed variant to settle, or a page precondition
        // waits for its body-write turn (static-routes.js);
        // its failures take the same path as a synchronous
        // routing throw.
        handleRequest.routeAdmittedRequest(request, response, parsed).catch((err) => {
          handleRoutingError(err, response, request, {
            stylesheet: handleRequest.isStylesheetRequest(request), secure: secureRequest(request),
          });
        });
      } catch (err) {
        handleRoutingError(err, response, request, {
          stylesheet: handleRequest.isStylesheetRequest(request), secure: secureRequest(request),
        });
      }
    });
  }

  // requireHostHeader: false - Node's own answer to a missing
  // Host is a bare 400 written by the parser, before admission:
  // no rate charge, no local gate, no counter, no security
  // headers, and a different shape from every other refusal
  // this server chooses. With it off, the request is emitted
  // like any other and isMissingHost (request-guard.js) judges
  // it in admission, on the plain, checkContinue,
  // checkExpectation, CONNECT and upgrade paths alike; an
  // HTTP/1.0 request without Host is still served, as it
  // predates the header.
  // insecureHTTPParser: false, stated explicitly like the
  // header cap so it cannot drift with the runtime: the strict
  // parser is what refuses a duplicate Content-Length, a
  // Content-Length beside a Transfer-Encoding, an obs-fold and
  // the other smuggling shapes before any request is emitted.
  // Its cost is the valid forms it also refuses - a chunk
  // extension spelled with bad whitespace is the measured one
  // - which meet a bare 400 (or, behind a body answer already
  // closing the connection, that answer and then the close)
  // instead of being served; relaxing the parser to admit
  // them would admit the smuggling shapes with them.
  const server = http.createServer(
    { maxHeaderSize: MAX_HEADER_SIZE_BYTES, requireHostHeader: false, insecureHTTPParser: false },
    (req, res) => servePlainRequest(req, res),
  );

  server.on('upgrade', (req, socket, head) => {
    // Covers the socket until the gateway takes it over; the gateway
    // and the WebSocket install their own error handling, so this
    // one is removed on acceptance instead of logging every later
    // socket error a second time. A refused socket keeps it until
    // it closes: nothing else is listening for its errors while
    // the refusal flushes.
    const onSocketError = (err) => {
      // Code/name only, rate-limited: a client can produce these at
      // will, and the error object can carry request details.
      if (!isIgnorableNetworkError(err)) {
        warnLimited('upgrade-socket', 'Socket error during upgrade:', err.code || err.name);
      }
    };
    socket.on('error', onSocketError);
    const state = socketState.get(socket);
    // An upgrade pipelined behind a plain request whose response
    // is still in flight - its first compressed variant still
    // building, say - is refused by destroying the socket,
    // counted as a 503 upgrade refusal, with nothing written.
    // Node emits the upgrade as soon as it is parsed, ahead of
    // that response: handing it over would write the 101 (and
    // then WebSocket frames) before the response, and a bare
    // refusal status would reach the client as if it answered
    // the earlier request, whose response would then be lost
    // or arrive after it. Destroying cuts the earlier response
    // off with the connection itself, so the client sees one
    // failed connection and retries both requests on a new
    // one; that retry is the cost, and it falls only on a
    // client that pipelines an upgrade behind an unfinished
    // response, which a browser reusing an idle connection
    // never does. The socket's plain-HTTP budget count is
    // released at its close, as for any refused upgrade, and
    // the in-flight count is left for the cut-off response's
    // own close to settle (the accounting upgrade listener
    // below), so neither is released early or lost.
    //
    // An upgrade parsed only after the shutdown sweep ended
    // this socket as idle (endSocketGracefully resumes it
    // once the FIN has flushed) is refused the same way, for
    // the same count: the FIN is already sent, so neither a
    // 101 nor a refusal status can be written, and destroying
    // is what ends the socket instead of leaving shutdown to
    // wait for a peer that may never close its side. Unlike
    // a plain request in the same position, which is read
    // and discarded to protect an unread download on the
    // socket (handlePlainRequest), an upgrade pipelined
    // behind a download is not a shape a browser produces,
    // and the client retries it on a new connection either
    // way; that retry, over a connection the destroy may
    // reset, is the cost.
    if (state?.ending || state?.responsesInFlight > 0) {
      // Already gone (destroyed before this ran): nothing is
      // refused to anyone, so nothing is counted.
      if (!socket.destroyed) count('wisp_upgrade_rejected_503');
      socket.destroy();
      return;
    }
    // The upgrade arrived inside the grace period an upgrade-only
    // socket was given; from here the gateway's decision (or the
    // import deadline below) governs the socket, not the grace.
    if (state?.upgradeOnlyTimer) {
      clearTimeout(state.upgradeOnlyTimer);
      state.upgradeOnlyTimer = null;
    }
    const handOver = (loaded) => {
      try {
        const outcome = loaded.handleUpgrade(req, socket, head);
        if (outcome === 'accepted') {
          // Tracked as a Wisp connection: the Wisp caps govern
          // it now, so it leaves the plain-HTTP count here -
          // the only moment it may, short of closing. The
          // gateway-tracked mark is what shutdown excludes
          // from its sweep (closeIdleSockets below): a refused
          // or import-waiting upgrade is upgraded for the
          // accounting, but the gateway does not own it.
          if (state) state.gatewayTracked = true;
          releaseHttpSocket(state);
          releaseUpgradeOnly(state);
          socket.removeListener('error', onSocketError);
        } else if (outcome !== 'rejected') {
          // Not for Wisp after all (the path check below should
          // have caught it): refused and counted like any other
          // upgrade refusal at this boundary.
          rejectUpgradeSocket(socket, 404, null, req);
        }
        // 'rejected': the gateway is ending the socket; its
        // plain-HTTP count is released at its close, so a
        // refused upgrade holds its budget until it is gone.
      } catch (err) {
        handleUpgradeError(err, socket);
      }
    };

    // The target, Host, version, path, method and handshake
    // judgements come before the gateway's drain (closed),
    // local-gate, origin, cap and rate judgements, so a
    // malformed upgrade is refused as what it is (400, or the
    // 405 / 426 / 417 / 505 its shape names) and a non-Wisp
    // upgrade is a 404, even while draining or in local mode,
    // where a well-formed /wisp/ upgrade is a 503 or a 403,
    // and even past a connection cap or from a foreign origin:
    // malformedness is a property of the request, not of the
    // gateway's state. That split is deliberate, not drift:
    // only a well-formed upgrade to /wisp/ is Wisp traffic, and
    // only Wisp traffic is subject to the gateway's admission.
    // A malformed request spends no connection-rate budget and
    // no budget of an identity it claims; what it spends is a
    // refusal-bucket token for the socket's own address
    // (REFUSAL_RATE_LIMIT above), as every answered
    // upgrade refusal does, so bare-entry churn is bounded in
    // rate as well as by the socket budgets above (the counts,
    // the combined ceiling, the incomplete-request deadline)
    // and each refusal destroying its socket once flushed.
    //
    // A malformed absolute-form target is refused as the bad
    // request it is; a well-formed one routes on its raw path
    // with its authority as the host (request-guard.js).
    const parsed = parseRequestTarget(req.url);
    if (parsed === null) {
      rejectUpgradeSocket(socket, 400, null, req);
      return;
    }
    // A duplicate, missing or invalid Host header is a malformed
    // request, refused the same way as on the plain-HTTP path
    // (static-routes.js): the same-site check reads that host, and
    // Node kept only the first of a duplicate. An absolute-form
    // authority replaces the Host value, but does not excuse
    // the header's absence, duplication or invalidity.
    if (hasDuplicateHost(req) || isMissingHost(req) || hasInvalidHost(req)) {
      rejectUpgradeSocket(socket, 400, null, req);
      return;
    }
    // A version this server does not speak is a 505 here as on
    // the plain and CONNECT paths (request-guard.js), before
    // the path judgement: an HTTP/2.0 upgrade is not a
    // WebSocket handshake this server accepts, whatever path
    // it names. An HTTP/1.0 upgrade keeps the handshake
    // judgement's 400 - 1.0 is a version this server speaks,
    // just not one the handshake exists in (request-guard.js).
    if (hasUnsupportedHttpVersion(req)) {
      rejectUpgradeSocket(socket, 505, null, req);
      return;
    }
    if (parsed.target.split('?')[0] !== WISP_PATH) {
      rejectUpgradeSocket(socket, 404, null, req);
      return;
    }
    // Method and handshake malformedness, judged here before
    // the socket's forwarded client and its cap are assigned
    // below, so a malformed upgrade past that cap is still its
    // own refusal and not the cap's 503; the gateway repeats
    // the judgement at its door (wisp-gateway.js).
    const handshakeRefusal = webSocketHandshakeRefusal(req);
    if (handshakeRefusal) {
      rejectUpgradeSocket(socket, handshakeRefusal.status, null, req, handshakeRefusal.headers);
      return;
    }
    // Shutdown, and behind a trusted proxy origin too, judged
    // here before the assignment below for the same reason:
    // assigning the forwarded client can refuse past the
    // upgrade-only bound, and that budget 503 must not mask
    // the shutdown 503, which spends no refusal token, or the
    // origin 403. Without a trusted proxy the assignment is a
    // no-op and cannot mask anything, so the gateway's order
    // - the local gate before the origin check - stands. The
    // gateway repeats both judgements at its door
    // (wisp-gateway.js), so judging them here admits nothing
    // the gateway would refuse; a cross-site upgrade refused
    // here does not reach the gateway's forwarded-chain
    // diagnostic.
    if (closed) {
      rejectUpgradeSocket(socket, 503, 'closed', req);
      return;
    }
    if (trustedProxy > 0 &&
        !isSameSiteRequest(req, trustedProxy, trustedProxySources) &&
        !isAllowedOrigin(req, allowedOrigins)) {
      rejectUpgradeSocket(socket, 403, 'origin', req);
      return;
    }
    // A well-formed Wisp upgrade behind a trusted proxy is
    // where the socket takes its forwarded client
    // (assignForwardedClient), after the judgements above -
    // those refusals spend no per-client budget. A
    // socket past its client's HTTP cap moves to upgrade-only
    // and is admitted to the gateway from the Wisp budget,
    // as without a proxy; one past the upgrade-only bound
    // itself could not be accepted however it upgraded, and
    // is refused here with the 503 the gateway's own cap
    // refusals answer, counted by its cause, instead of the
    // connect-time destroy a client known at connect meets.
    if (!assignForwardedClient(req)) {
      rejectUpgradeSocket(socket, 503, socketState.get(socket)?.upgradeOnlyReason, req);
      return;
    }
    if (gateway) {
      handOver(gateway);
      return;
    }
    // The first upgrade waits for the gateway import, but not
    // without bound: the socket is counted meanwhile, and a
    // hung import must not hold it (and its budget) forever.
    // The incomplete-request deadline is the bound, as for the
    // upgrade-only grace above - a design choice, generous for
    // a local module load. A refusal here is counted like the
    // gateway's own 503 - unless the client disconnected while
    // waiting: then there is nobody to refuse, and neither the
    // timer nor a failed import counts or logs it as one.
    let importSettled = false;
    const importTimer = setTimeout(() => {
      if (importSettled) return;
      importSettled = true;
      if (socket.destroyed) return;
      rejectUpgradeSocket(socket, 503, null, req);
    }, headerDeadlineMs);
    importTimer.unref();
    loadGateway().then(
      (loaded) => {
        if (importSettled) return;
        importSettled = true;
        clearTimeout(importTimer);
        // Disconnected while waiting (destroyed, or a half-close
        // that ended either side): destroyed here, before the
        // gateway can count it accepted or track it.
        if (!socket.readable || !socket.writable) {
          socket.destroy();
          return;
        }
        // Even when close() ran during the import, the loaded
        // gateway refuses the upgrade itself (503, counted), so
        // the socket gets the same answer as any other refusal.
        handOver(loaded);
      },
      (err) => {
        if (importSettled) return;
        importSettled = true;
        clearTimeout(importTimer);
        if (socket.destroyed) return;
        // The gateway was never reached, so nothing has been
        // written on the socket: the refusal is the bare 500
        // every other rejected status gets, counted by
        // rejectUpgradeSocket, and the failure is logged at
        // error level under the same key and shape as the
        // prewarm path below.
        errorLimited('gateway-import', 'Wisp gateway import failed:', err.code || err.name, err.message);
        rejectUpgradeSocket(socket, 500, null, req);
      },
    );
  });

  // Once listening and idle: pre-compress the large vendored
  // bodies, so a first web navigation does not wait on
  // compression, and import the Wisp gateway ahead of the first
  // upgrade, so an import failure is logged and counted at
  // start-up, before any visitor's upgrade depends on it. That
  // surfacing does not replace the upgrade's own: the counters
  // and logs are not exclusive. An upgrade that arrives while
  // this import is in flight shares its promise, so one failure
  // is counted and logged here and again as that upgrade's 500
  // refusal, unless it disconnected while waiting (the upgrade
  // handler above); and a failed import is not cached (loadGateway),
  // so a later first upgrade retries it and, failing again, is
  // counted and logged as its own 500 refusal on top of the
  // start-up count. The import stays lazy with respect to
  // listen - serving the shell never waits for it. The timer
  // is unref'd and cleared on close: it never keeps the
  // process alive, and a server created and closed at once
  // (tests) pays for neither.
  let prewarmTimer = null;
  // The response-flush sweep (checkResponseFlush above): started
  // with the listener, since no socket exists before it, and
  // stopped when close() finishes, so it judges the drain too.
  // Unref'd: it never keeps the process alive on its own.
  let flushSweep = null;
  server.once('listening', () => {
    flushSweep = setInterval(
      checkResponseFlush,
      Math.max(10, Math.min(1_000, Math.floor(responseFlushStallMs / 4))),
    );
    flushSweep.unref();
    prewarmTimer = setTimeout(() => {
      prewarmTimer = null;
      handleRequest.prewarmLargeVariants().catch((err) => {
        // Counted and logged like the gateway prewarm below:
        // a silent failure here leaves every first visit
        // paying compression with nothing naming why.
        count('static_prewarm_failed');
        errorLimited('static-prewarm', 'Static prewarm failed:', err.code || err.name, err.message);
      });
      if (!closed && !gateway) {
        loadGateway().catch((err) => {
          count('wisp_gateway_import_failed');
          errorLimited('gateway-import', 'Wisp gateway import failed:', err.code || err.name, err.message);
        });
      }
    }, PREWARM_DELAY_MS);
    prewarmTimer.unref();
  });

  /*
   * Per-socket guards, before any request is parsed:
   *   - the plain-HTTP socket caps, total and per client (the
   *     counting above the server): a socket inside both is
   *     counted and may serve plain requests; a socket past
   *     either is upgrade-only, so the Wisp budget stays
   *     reachable however many plain sockets are held, and a
   *     client's Wisp connections do not eat its HTTP allowance
   *     or the other way round. Without a trusted proxy the
   *     per-client cap is judged on the connection address,
   *     here at connect; behind one, every visitor shares the
   *     proxy's address, so only the total cap is judged here
   *     and the per-client cap is applied retroactively at the
   *     first request, when the forwarded identity is known
   *     (assignForwardedClient, the counting comment above).
   *     Both apply in local mode too: the local gate refuses a
   *     rebound page's requests, but its sockets still arrive
   *     and must be bounded like anyone's.
   *   - the incomplete-request deadline (HEADER_DEADLINE_MS).
   *
   * The deadline needs to know whether bytes of an incomplete
   * request are outstanding, including bytes Node's parser has
   * already swallowed: a pipelined partial header in the same
   * chunk as the previous request, or an unfinished body the
   * handler already answered, produce no further data event to
   * arm on and would otherwise sit until the header or request
   * timeout. So received bytes are accounted here, in arrival
   * order, against the requests Node emits: empty lines before
   * a request line are the parser's to ignore and are consumed
   * as no request's bytes, a header block ends
   * at its blank line, a Content-Length body is that many bytes,
   * and whatever is left over is the next request's bytes.
   * Node remains the only validator - this accounting decides
   * nothing but whether the deadline is armed, and where it
   * cannot account it falls back to arming the deadline
   * whenever no response is in flight, which can close an idle
   * socket early but never leaves an incomplete request
   * unbounded. A chunked or otherwise unframed body resyncs at
   * its end (bytes after it are the next request's, accounted
   * from there). More pipelined bytes than the buffer cap does
   * not resync: the dropped bytes held header boundaries the
   * accounting can no longer place, so pretending the next
   * emitted request resyncs it would leave stale framing queued
   * against later bytes - the socket stays deadline-governed
   * for its life instead, and no further bytes are retained.
   *
   * The deadline runs only while the server is waiting on the
   * client: while a response is in flight it is paused, and it
   * arms fresh when that response finishes with bytes still
   * outstanding. Node emits pipelined requests before earlier
   * responses finish, so in-flight responses are counted, not
   * flagged. A pipelined request behind a slow response, or
   * a body still arriving while the handler answers, therefore
   * gets its full window from the finish, and an idle keep-alive
   * socket with nothing outstanding is never armed at all.
   */
  function refreshDeadline(socket, state) {
    // A destroyed socket owes nothing and can receive nothing:
    // a response cut off by destroying the socket (a malformed
    // request or an upgrade pipelined behind it, error-handlers.js
    // and the upgrade handler above) still runs its done, and
    // arming here would count an http_header_deadline for a
    // socket that is already gone.
    if (socket.destroyed) {
      if (state.headerTimer) clearTimeout(state.headerTimer);
      state.headerTimer = null;
      return;
    }
    const incomplete =
      state.bufferLength > 0 ||
      state.headersAwaitingInfo ||
      (state.bodyRemaining !== null && state.bodyRemaining > 0) ||
      state.unknownBody ||
      state.unknownExcess;
    // Past the per-socket request cap the outstanding bytes
    // are excess this socket will never serve - complete
    // dropped requests, a partial one behind them, the cap-th
    // request's own unfinished body - and the socket is ended
    // once the admitted responses finish (accountRequest).
    // A socket closing after a body answer
    // (closeAfterResponse, handlePlainRequest) is the same:
    // its outstanding bytes are a body nobody reads and
    // whatever was pipelined behind it, and its ending is
    // already decided. A socket whose ending has begun
    // (endSocketGracefully) is the same again, whichever
    // ending it is: the ending's own deadline destroys a peer
    // that holds its side open, and bytes read after a
    // shutdown FIN are discarded work, not an incomplete
    // request being waited on. Arming here would count any
    // of those endings as an http_header_deadline, which
    // none of them is.
    if (state.upgraded || state.ending || !incomplete || state.responsesInFlight > 0 ||
        state.closeAfterResponse ||
        state.plainRequestsEmitted >= MAX_REQUESTS_PER_SOCKET) {
      if (state.headerTimer) clearTimeout(state.headerTimer);
      state.headerTimer = null;
      return;
    }
    if (state.headerTimer) return;
    state.headerTimer = setTimeout(() => {
      state.headerTimer = null;
      // Destroyed after arming but before the close handler
      // cleared this timer: the same miscount as above.
      if (socket.destroyed) return;
      count('http_header_deadline');
      socket.destroy();
    }, headerDeadlineMs);
    state.headerTimer.unref();
  }
  /*
   * The peer half-closed (httpAllowHalfOpen below): end our side
   * once nothing is owed. A response still in flight - the
   * first compression variant still building, say - holds the
   * socket open until it finishes; the request handler's done
   * calls this again then. A complete pipelined header block
   * the parser has not emitted yet (headersAwaitingInfo) is
   * also owed a response, so it holds the socket the same way.
   * An idle keep-alive socket, and one whose peer stopped
   * mid-request, end at once: nothing complete is outstanding
   * and nothing more can arrive. An upgraded socket is not
   * this handler's to end: an accepted one is the WebSocket
   * stack's, a refused or import-waiting one is ended by
   * whoever refuses or destroys it.
   */
  function endAfterPeerEnd(socket, state) {
    if (!state.peerEnded || state.upgraded) return;
    if (state.responsesInFlight > 0 || state.headersAwaitingInfo) return;
    socket.end();
  }
  /*
   * One shutdown sweep (CLOSE_IDLE_SWEEP_MS): end only sockets
   * that are idle and fully flushed. A socket with a response in
   * flight, a pipelined request outstanding, an unfinished
   * request arriving, or bytes still buffered for a slow client
   * (writableLength > 0) is left to finish; the next sweep
   * judges it again. Ending is endSocketGracefully, the same
   * ending a socket at the per-socket request cap or after a
   * body answer gets, with one difference: a socket ended
   * here with nothing accounted outstanding is read again
   * once its FIN has flushed (endSocketGracefully), because
   * work that had arrived but not yet been parsed - an
   * upgrade, say - is otherwise invisible to every count
   * above, and a paused, ended socket observes neither that
   * work nor the peer's FIN, leaving shutdown to wait out
   * the ending's deadline for a socket that was never idle
   * at all. What that reading reveals is refused by the
   * ending guards in the request, upgrade and CONNECT
   * handlers. A destroy here instead would
   * reset the connection over response bytes that have flushed
   * into the kernel (writableLength 0) but that a slow reader
   * has not read yet, truncating a download that had, by every
   * count this server keeps, already finished. Only a socket
   * the gateway tracks as a Wisp connection belongs to its
   * graceful close and is excluded here: a refused upgrade,
   * and one still waiting for the gateway import, is not
   * gateway-owned, so it is judged like any other socket - a
   * refusal still flushing (writableLength > 0) is left to
   * finish, and once flushed (or, for the import wait, at
   * once) it is ended like an idle socket. A socket whose
   * accounting was lost (unknownExcess) with nothing in
   * flight and nothing buffered is idle as far as anything
   * observable says, and is ended like one - leaving it
   * would hold shutdown for a keep-alive timeout over a
   * socket that may simply be idle; it is not read again
   * after its FIN, though - bytes the accounting lost track
   * of may be excess that will never be served, as at the
   * request cap, and shutdown waits for its peer or the
   * ending's deadline instead (endingWait). A socket whose
   * ending has already begun - at the per-socket request
   * cap, after a body answer, or in an earlier sweep - is
   * left to that ending: its FIN is queued or sent, the
   * bytes still accounted against it are excess or an
   * unread body that will never be served, and only the
   * peer holding its side open past the ending's deadline
   * keeps it here.
   */
  function closeIdleSockets() {
    for (const socket of sockets) {
      const state = socketState.get(socket);
      if (!state || state.gatewayTracked) continue;
      if (state.ending) continue;
      if (state.responsesInFlight > 0) continue;
      if (socket.writableLength !== 0) continue;
      if (state.bufferLength > 0 || state.headersAwaitingInfo) continue;
      if (state.bodyRemaining !== null && state.bodyRemaining > 0) continue;
      if (state.unknownBody) continue;
      endSocketGracefully(socket, state, state.unknownExcess || state.accountingLost);
    }
  }
  /*
   * One response-flush sweep (RESPONSE_FLUSH_STALL_MS above): a
   * plain-HTTP socket with response bytes buffered for a reader
   * that has stopped draining is destroyed once bytesWritten has
   * not advanced for the stall window. Advancing is progress,
   * whenever it happens, so a slow reader that keeps draining is
   * never cut; merely queueing more response bytes behind the
   * stalled ones advances nothing - pipelined responses are
   * written only as the socket drains - so pipelining cannot
   * restart the clock and hold the slot indefinitely. The first
   * sweep that sees bytes buffered starts the clock, so a
   * response gets the full window from when it is first observed
   * unflushed, not from when the request arrived. Gateway-tracked
   * and upgraded sockets are excluded: a Wisp connection's sends
   * are bounded by its own budgets and idle deadline, and a
   * refused upgrade or CONNECT is destroyed once its refusal
   * flushes (refuseSocket), inside a second either way. The sweep
   * keeps running while shutdown drains, so a download that
   * never flushes ends close() at the stall window instead of
   * holding it until the process shutdown budget forces exit; a
   * progressing download still finishes first.
   */
  function checkResponseFlush() {
    const now = performance.now();
    for (const socket of sockets) {
      const state = socketState.get(socket);
      if (!state || state.gatewayTracked || state.upgraded) continue;
      if (socket.destroyed) continue;
      if (socket.writableLength === 0) {
        state.flushBytesWritten = null;
        continue;
      }
      if (state.flushBytesWritten === null ||
          socket.bytesWritten > state.flushBytesWritten) {
        state.flushBytesWritten = socket.bytesWritten;
        state.flushProgressAt = now;
      } else if (now - state.flushProgressAt >= responseFlushStallMs) {
        count('http_response_flush_stall');
        socket.destroy();
      }
    }
  }
  /*
   * The unaccounted bytes are retained as the chunk list they
   * arrived in, with their total length, never joined per chunk:
   * joining on every data event would copy the whole retained
   * buffer each time, so a header arriving a byte at a time
   * would cost a copy quadratic in its length. The blank-line search below resumes
   * where the last one stopped - within the last two bytes
   * already seen, the carry a blank line split across chunks can
   * start in - so in that drip it searches the new chunk plus
   * that carry, not the retained bytes. Bytes that were already
   * retained behind a body or a header awaiting its framing are
   * searched when they become the next header block, each byte
   * once. The search cursor (the chunk holding the resume
   * offset, and where that chunk starts) is kept with the
   * offset, so resuming does not walk the chunk list from its
   * head on every byte either.
   */
  function clearBuffered(state) {
    state.chunks.length = 0;
    state.chunkHead = 0;
    state.bufferLength = 0;
    state.headerSearchFrom = 0;
    state.headerSearchIndex = 0;
    state.headerSearchChunkStart = 0;
  }
  // Drops the first `bytes` retained bytes, accounted to a header
  // block or a body. The next header block starts at the new
  // head, so the blank-line search restarts there. A partly
  // consumed chunk's tail is a subarray, which keeps the chunk's
  // whole backing buffer alive - a socket read's pool slice, or
  // the coalesced buffer below - however few live bytes remain:
  // a small pipelined remainder behind a large accounted header
  // or body would pin the backing for as long as the socket
  // holds it. When the tail is under a quarter of the backing
  // (a design choice: retained backing then stays within a
  // small multiple of the live bytes, and the copy is at most
  // that quarter), the tail is copied into its own exact-size
  // buffer instead - allocUnsafeSlow, because a pooled copy
  // would pin a pool slice of its own. Each later partial
  // consumption of the copy re-judges against its smaller
  // backing, so the copies shrink geometrically and their total
  // stays linear in the first tail.
  function consumeBuffered(state, bytes) {
    state.bufferLength -= bytes;
    let remaining = bytes;
    while (remaining > 0) {
      const chunk = state.chunks[state.chunkHead];
      if (chunk.length <= remaining) {
        remaining -= chunk.length;
        state.chunks[state.chunkHead] = null;
        state.chunkHead += 1;
      } else {
        const tail = chunk.subarray(remaining);
        if (tail.length * 4 < chunk.buffer.byteLength) {
          const copy = Buffer.allocUnsafeSlow(tail.length);
          tail.copy(copy);
          state.chunks[state.chunkHead] = copy;
        } else {
          state.chunks[state.chunkHead] = tail;
        }
        remaining = 0;
      }
    }
    if (state.chunkHead === state.chunks.length) {
      state.chunks.length = 0;
      state.chunkHead = 0;
    } else if (state.chunkHead > state.chunks.length - state.chunkHead) {
      // The consumed prefix outnumbers the live chunks: drop it
      // so the array does not grow with the socket's life. Each
      // chunk is moved once per halving, so this stays linear.
      state.chunks.splice(0, state.chunkHead);
      state.chunkHead = 0;
    }
    state.headerSearchFrom = 0;
    state.headerSearchIndex = state.chunkHead;
    state.headerSearchChunkStart = 0;
  }
  // The byte at a live-byte offset at or after the given chunk,
  // or -1 past the end. Only the blank-line search's lookahead
  // (one or two bytes past a line feed) uses it, so the walk is
  // a chunk or two however the bytes arrived.
  function bufferedByteAt(state, fromIndex, fromChunkStart, offset) {
    let chunkStart = fromChunkStart;
    for (let i = fromIndex; i < state.chunks.length; i += 1) {
      const chunk = state.chunks[i];
      if (offset < chunkStart + chunk.length) return chunk[offset - chunkStart];
      chunkStart += chunk.length;
    }
    return -1;
  }
  // Where the current header block ends: the offset just past
  // its blank line ("\n\n" or "\n\r\n", whichever starts first),
  // or -1 while no blank line has arrived. Searched from the
  // resume offset; on a miss the offset advances to within the
  // last two bytes seen, the carry the next search re-examines
  // with the bytes that follow.
  function findHeaderEnd(state) {
    let chunkStart = state.headerSearchChunkStart;
    for (let i = state.headerSearchIndex; i < state.chunks.length; i += 1) {
      const chunk = state.chunks[i];
      let searchAt = Math.max(0, state.headerSearchFrom - chunkStart);
      for (;;) {
        const lf = chunk.indexOf(0x0a, searchAt);
        if (lf === -1) break;
        const pos = chunkStart + lf;
        const next = bufferedByteAt(state, i, chunkStart, pos + 1);
        if (next === 0x0a) return pos + 2;
        if (next === 0x0d &&
            bufferedByteAt(state, i, chunkStart, pos + 2) === 0x0a) {
          return pos + 3;
        }
        searchAt = lf + 1;
      }
      chunkStart += chunk.length;
    }
    state.headerSearchFrom = Math.max(0, state.bufferLength - 2);
    // The cursor for the resume offset, found from the tail: it
    // lies within the last two bytes, so the walk back covers a
    // chunk or two however many chunks are retained.
    let suffix = 0;
    for (let i = state.chunks.length - 1; i >= state.chunkHead; i -= 1) {
      suffix += state.chunks[i].length;
      if (suffix >= state.bufferLength - state.headerSearchFrom) {
        state.headerSearchIndex = i;
        state.headerSearchChunkStart = state.bufferLength - suffix;
        break;
      }
    }
    return -1;
  }
  // Joins the retained chunks into one buffer once they pass
  // MAX_UNACCOUNTED_CHUNKS, bounding the chunk objects a slow
  // sender makes the accounting hold. The resume offset is a
  // live-byte offset and survives the join; only its cursor
  // moves, to the one chunk now holding it.
  function coalesceBuffered(state) {
    if (state.chunks.length - state.chunkHead <= MAX_UNACCOUNTED_CHUNKS) return;
    state.chunks = [Buffer.concat(state.chunks.slice(state.chunkHead), state.bufferLength)];
    state.chunkHead = 0;
    state.headerSearchIndex = 0;
    state.headerSearchChunkStart = 0;
  }
  // Assigns buffered bytes to the requests Node has emitted, in
  // order, until what is left is an incomplete header block, a
  // body still arriving, or a complete header block whose
  // request Node has not emitted yet (pipelined behind a
  // response). Framing facts come from the emitted request's
  // headers; the blank-line search only finds where its header
  // block ended in the byte stream.
  function assignBuffered(state) {
    for (;;) {
      if (state.unknownBody) {
        clearBuffered(state);
        return;
      }
      if (state.bodyRemaining !== null) {
        if (state.bufferLength === 0) return;
        const take = Math.min(state.bufferLength, state.bodyRemaining);
        consumeBuffered(state, take);
        state.bodyRemaining -= take;
        if (state.bodyRemaining > 0) return;
        state.bodyRemaining = null;
        continue;
      }
      if (!state.headersAwaitingInfo) {
        if (state.bufferLength === 0) return;
        // Empty lines ahead of the request line are ignored by
        // Node's parser, so they are no header block of their
        // own: left in, the blank-line search below would take
        // the first pair as a block and leave the real block
        // accounted as a further request Node never emits,
        // arming the deadline against an idle socket and
        // holding the shutdown sweep off it. Only the complete
        // forms the parser ignores are consumed ("\n" and
        // "\r\n", repeated); a trailing lone "\r" may still
        // become the second form or a malformed line, so it
        // stays outstanding until the next byte decides.
        let emptyLines = 0;
        for (;;) {
          const first = bufferedByteAt(
            state, state.chunkHead, 0, emptyLines);
          if (first === 0x0a) {
            emptyLines += 1;
          } else if (first === 0x0d &&
              bufferedByteAt(state, state.chunkHead, 0,
                emptyLines + 1) === 0x0a) {
            emptyLines += 2;
          } else {
            break;
          }
        }
        if (emptyLines > 0) {
          consumeBuffered(state, emptyLines);
          if (state.bufferLength === 0) return;
        }
        const headerEnd = findHeaderEnd(state);
        if (headerEnd === -1) return;
        consumeBuffered(state, headerEnd);
        state.headersAwaitingInfo = true;
      }
      const info = state.infoQueue.shift();
      if (!info) return;
      state.headersAwaitingInfo = false;
      if (info.unknownBody) {
        state.unknownBody = true;
        clearBuffered(state);
        return;
      }
      state.bodyRemaining = info.contentLength;
    }
  }
  server.on('connection', (socket) => {
    // Shutdown draining (close below): the listening socket is
    // still open until in-flight work flushes, but nothing new
    // is admitted through it. Destroyed at connect with no
    // response, and counted like the other connect-time drops
    // (http_socket_refused_* past the upgrade-only bound below,
    // http_socket_dropped_ceiling past the combined ceiling):
    // a drain that turns connections away must not be the one
    // refusal nothing records.
    if (closed) {
      count('http_socket_refused_drain');
      socket.destroy();
      return;
    }
    // Behind a trusted proxy the client is not known until
    // the first request's forwarded headers are parsed: no
    // key here, the total cap alone judged, and
    // assignForwardedClient attaches the socket to its
    // forwarded client then.
    const key = trustedProxy === 0 ? clientKey({ socket, headers: {} }, 0) : null;
    const perClientOpen = key === null ? 0 : socketsByClient.get(key) || 0;
    const overTotal = httpSocketCount >= limits.maxHttpConnections;
    const overPerClient = key !== null && perClientOpen >= httpPerClientBound(httpSocketCount);
    const counted = !overTotal && !overPerClient;
    if (!counted) {
      // Upgrade-only admission is bounded by the Wisp caps
      // (above), the per-client bound stepped down with the
      // Wisp total's fill: past them the socket could not be
      // accepted however it upgraded, so it is refused at
      // connect like the per-client excess used to be.
      const upgradeOnlyPerClient = key === null ? 0 : upgradeOnlyByClient.get(key) || 0;
      if (upgradeOnlyCount >= limits.maxWispConnectionsTotal ||
          (key !== null && upgradeOnlyPerClient >= upgradeOnlyPerClientBound())) {
        // Destroyed at connect with no response: counted apart
        // from http_connection_refused_*, the plain request or
        // CONNECT refused as upgrade-only answered 503 (on an
        // admitted upgrade-only socket, or at assignment past
        // the bound itself; past the refusal bucket its 429
        // counts in http_refusal_rate_refused instead).
        // The reason is the upgrade-only bound that refused,
        // not the HTTP cap that made the socket upgrade-only:
        // past the HTTP total with the per-client bound full,
        // the per-client bound is the refusal, and the other
        // way round likewise.
        count(`http_socket_refused_${
          upgradeOnlyCount >= limits.maxWispConnectionsTotal ? 'total' : 'per_client'
        }`);
        socket.destroy();
        return;
      }
      upgradeOnlyCount += 1;
      if (key !== null) upgradeOnlyByClient.set(key, upgradeOnlyPerClient + 1);
    }
    if (counted) {
      httpSocketCount += 1;
      if (key !== null) socketsByClient.set(key, perClientOpen + 1);
    }
    const state = {
      headerTimer: null,
      responsesInFlight: 0,
      // Plain requests emitted on this socket, against
      // MAX_REQUESTS_PER_SOCKET: at the cap the socket is
      // paused and ended once the admitted responses finish
      // (accountRequest).
      plainRequestsEmitted: 0,
      // The connection closes once the responses in flight
      // finish: a request carried a body nobody reads
      // (handlePlainRequest). Every response from that request
      // on carries Connection: close.
      closeAfterResponse: false,
      ending: false, // the graceful ending below has begun, once
      // Shutdown waits for this ending's peer: unread bytes
      // are held against it, or a plain request parsed after
      // the FIN is being discarded (handlePlainRequest).
      endingWait: false,
      endTimer: null, // destroys an ended socket the peer still holds
      upgraded: false, // any upgrade: HTTP accounting ends there
      gatewayTracked: false, // accepted by the gateway; shutdown's sweep excludes only this
      peerEnded: false, // the peer half-closed; see endAfterPeerEnd
      drainAdmitted: false, // work in flight at close; see close()
      clientKey: key,
      countedHttpSocket: counted,
      countedClientSocket: counted && key !== null,
      // Past a plain-HTTP cap: admitted only to present an
      // upgrade (the request handler answers a plain request
      // 503), and disconnected if none arrives in the grace
      // period below.
      upgradeOnly: !counted,
      countedUpgradeOnly: !counted,
      // Its per-client upgrade-only place, taken at connect
      // when the client is known there and at assignment
      // behind a trusted proxy (assignForwardedClient).
      countedUpgradeOnlyClient: !counted && key !== null,
      upgradeOnlyReason: overTotal ? 'total' : 'per_client',
      upgradeOnlyTimer: null,
      chunks: [], // received bytes not yet accounted, in arrival order
      chunkHead: 0, // first live chunk; the consumed prefix is dropped lazily
      bufferLength: 0, // total live bytes in chunks
      headerSearchFrom: 0, // live-byte offset before which no blank line starts
      headerSearchIndex: 0, // chunk holding headerSearchFrom
      headerSearchChunkStart: 0, // live-byte offset where that chunk starts
      headersAwaitingInfo: false,
      bodyRemaining: null, // Content-Length bytes still expected
      unknownBody: false, // chunked / unframed body in progress
      unknownExcess: false, // deadline-governed until resync (chunked end)
      accountingLost: false, // buffer cap exceeded; never resyncs
      infoQueue: [], // framing of emitted requests, in order
      onData: null,
      // Response-flush stall accounting (checkResponseFlush
      // below): bytesWritten at the last observed progress, and
      // when that progress was seen. Null while nothing is
      // buffered.
      flushBytesWritten: null,
      flushProgressAt: 0,
    };
    socketState.set(socket, state);
    sockets.add(socket);
    socket.on('end', () => {
      state.peerEnded = true;
      endAfterPeerEnd(socket, state);
    });
    if (state.upgradeOnly) {
      state.upgradeOnlyTimer = setTimeout(() => {
        state.upgradeOnlyTimer = null;
        if (socket.destroyed) return;
        count('http_upgrade_only_timeout');
        socket.destroy();
      }, headerDeadlineMs);
      state.upgradeOnlyTimer.unref();
    }
    const onData = (chunk) => {
      // Once the ending has begun the accounting has nothing
      // left to judge: a cap or body ending never reads again,
      // and bytes read after a shutdown FIN are discarded work
      // for the ending guards, not framing to retain or a
      // deadline to arm (refreshDeadline). Retaining them
      // would also hold up to the buffer cap against a socket
      // that is only waiting for its peer to close.
      if (state.upgraded || state.ending) return;
      if (!state.unknownBody && !state.accountingLost) {
        state.chunks.push(chunk);
        state.bufferLength += chunk.length;
        assignBuffered(state);
        if (state.bufferLength > MAX_UNACCOUNTED_BUFFER_BYTES) {
          clearBuffered(state);
          state.headersAwaitingInfo = false;
          state.bodyRemaining = null;
          state.infoQueue.length = 0;
          state.unknownExcess = true;
          state.accountingLost = true;
        } else {
          coalesceBuffered(state);
        }
      }
      refreshDeadline(socket, state);
    };
    state.onData = onData;
    socket.on('data', onData);
    socket.once('close', () => {
      sockets.delete(socket);
      if (state.headerTimer) clearTimeout(state.headerTimer);
      if (state.upgradeOnlyTimer) clearTimeout(state.upgradeOnlyTimer);
      if (state.endTimer) clearTimeout(state.endTimer);
      releaseHttpSocket(state);
      releaseUpgradeOnly(state);
    });
  });
  /*
   * Ends a socket whose connection is closing - it reached
   * the per-socket request cap, it answered a request
   * carrying a body nobody reads, or the shutdown sweep
   * judged it idle (closeIdleSockets) - once nothing
   * admitted is still in flight: FIN after whatever is
   * already queued - the admitted responses, and any bare
   * 503 Node queued for a dropped request ahead of the
   * ending. Never an immediate destroy, and not a destroy
   * as soon as the ending flushes either: the first would
   * cut the admitted responses still in flight, and the
   * second would reset the connection over bytes still
   * unread in the receive buffer, discarding admitted
   * response bytes the client has not read yet - both are
   * the ending cutting a client it already answered.
   * A peer that reads the FIN closes its side and the socket
   * is gone; a peer that still holds it once the ending has
   * flushed is destroyed after the incomplete-request
   * deadline (the bound reused for the upgrade-only grace),
   * so it cannot hold the socket's budget counts without
   * bound. That destroy is not counted as a header deadline:
   * nothing incomplete was being waited on. The deadline
   * and upgrade-only timers end with the ending: neither
   * governs a socket whose ending is already decided, and
   * either firing would count the ending as something it
   * is not.
   *
   * waitForPeer says whether shutdown waits for that peer
   * (close below) and whether reading ever resumes, and the
   * two go together. At the cap and after a body answer it
   * is true, and reading stops for good (the cap already
   * paused its socket; a body socket is paused here), so
   * bytes still arriving - the rest of an unread body,
   * excess past the cap in a later chunk - are never parsed
   * into work this socket has already said it will not do.
   * A sweep ending whose accounting was lost is the same:
   * the unaccounted bytes may be that same excess. Only a
   * sweep ending with nothing accounted outstanding passes
   * false, and that socket is read again once its FIN has
   * flushed: the sweep's idle judgement cannot see work
   * that had arrived but not yet been parsed, and with
   * httpAllowHalfOpen a paused, ended socket observes
   * neither that work nor the peer's FIN, so shutdown would
   * wait out the whole ending deadline for a socket that
   * was never idle - with no other handle holding the
   * process open, a close() promise still pending when the
   * event loop emptied. Resuming lets the peer's FIN close
   * the socket, and lets the ending guards in the request,
   * upgrade and CONNECT handlers refuse whatever work the
   * reading reveals; the ending deadline stays as the
   * backstop for a peer that neither closes nor sends
   * anything the guards can end. Shutdown does not wait
   * for such a peer unless the reading reveals a plain
   * request being discarded (handlePlainRequest raises
   * endingWait then): once nothing else is owed, close
   * destroys the ending instead of waiting for the peer,
   * so a peer that simply holds an idle socket open -
   * one that never presented a request included - cannot
   * hold shutdown either.
   */
  function endSocketGracefully(socket, state, waitForPeer = true) {
    if (state.ending || socket.destroyed) return;
    state.ending = true;
    state.endingWait = waitForPeer;
    if (state.headerTimer) clearTimeout(state.headerTimer);
    state.headerTimer = null;
    if (state.upgradeOnlyTimer) clearTimeout(state.upgradeOnlyTimer);
    state.upgradeOnlyTimer = null;
    socket.pause();
    socket.end(() => {
      if (socket.destroyed) return;
      state.endTimer = setTimeout(() => socket.destroy(), headerDeadlineMs);
      state.endTimer.unref();
      if (!waitForPeer) socket.resume();
    });
  }
  // Each emitted request contributes its framing to the
  // accounting and holds the deadline paused until its response
  // finishes; the finish re-arms it if bytes are still
  // outstanding (an unfinished body, a pipelined partial).
  // A checkContinue or checkExpectation request is emitted
  // instead of a request (below), so it is accounted through
  // this same function by hand: its response - a routed body,
  // a 417 - is in flight like any other, and a body the
  // client was holding for the expectation is framed the same
  // way. Every plain entry counts against the per-socket cap
  // the same way (MAX_REQUESTS_PER_SOCKET): at the cap the
  // socket is paused and never resumed, so later chunks are
  // not parsed into drops at all, and the finish that drains
  // the last admitted response ends the socket.
  //
  // A plain request parsed after the socket's ending began
  // is accounted for none of this: it is discarded
  // unanswered (handlePlainRequest), so no response is in
  // flight to settle, no framing is owed to the accounting,
  // and counting it against the cap could pause the socket
  // in the middle of that discard, leaving its bytes unread
  // for the ending's destroy to reset over an unread
  // download. Node's own per-socket cap still bounds how
  // many such requests are ever emitted; past it they are
  // dropRequests, counted there. This runs before
  // handlePlainRequest for the Expect entries and after it
  // for an ordinary request, and the ending mark settles
  // the count the same way in both orders: never taken.
  function accountRequest(req, res) {
    const state = socketState.get(req.socket);
    if (!state || state.ending) return;
    state.responsesInFlight += 1;
    state.plainRequestsEmitted += 1;
    if (state.plainRequestsEmitted === MAX_REQUESTS_PER_SOCKET) {
      req.socket.pause();
    }
    let responseDone = false;
    const done = () => {
      // finish and close both fire for one response; it counts once.
      if (responseDone) return;
      responseDone = true;
      state.responsesInFlight -= 1;
      refreshDeadline(req.socket, state);
      // A peer that half-closed while this response was in
      // flight gets its FIN now that the response has finished
      // (endAfterPeerEnd); with a pipelined request still owed,
      // that request's finish is the one that ends it.
      endAfterPeerEnd(req.socket, state);
      if (state.responsesInFlight === 0 &&
          (state.closeAfterResponse ||
           state.plainRequestsEmitted >= MAX_REQUESTS_PER_SOCKET)) {
        endSocketGracefully(req.socket, state);
      }
    };
    res.once('finish', done);
    res.once('close', done);
    if (state.accountingLost) {
      // Deadline-governed for the socket's life (see above): no
      // framing is queued against bytes that are not retained.
      refreshDeadline(req.socket, state);
      return;
    }
    // A newly emitted request is where accounting resyncs after
    // a chunked body: bytes after its end are accounted from
    // there, and this request's framing is the first of them.
    state.unknownExcess = false;
    let info;
    if (req.headers['transfer-encoding'] !== undefined) {
      info = { unknownBody: true };
    } else if (req.headers['content-length'] === undefined) {
      info = { contentLength: 0 };
    } else {
      const length = Number(req.headers['content-length']);
      info = Number.isInteger(length) && length >= 0
        ? { contentLength: length }
        : { unknownBody: true };
    }
    state.infoQueue.push(info);
    assignBuffered(state);
    if (info.unknownBody) {
      // The body's end is the only resync point, and bytes
      // pipelined behind it in its final chunk were discarded
      // with the body. The socket is already closing with the
      // body answer (handlePlainRequest), so no deadline arms
      // against it (refreshDeadline); the accounting is kept
      // only so the shutdown sweep and the drain judgement
      // read the same outstanding-work facts as for any other
      // socket until it is gone. Framing queued for requests
      // already emitted behind the body is discarded with
      // their bytes: left queued, it would be assigned to the
      // next request's bytes instead of its own.
      req.once('end', () => {
        state.unknownBody = false;
        state.unknownExcess = true;
        state.infoQueue.length = 0;
        refreshDeadline(req.socket, state);
      });
    }
    refreshDeadline(req.socket, state);
  }
  server.on('request', accountRequest);
  /*
   * A complete plain request past the per-socket cap, in the
   * chunk that was already being parsed when the cap was
   * reached (later chunks are never read: accountRequest
   * paused the socket). Node queues its own bare 503 for it -
   * no security headers, no JSON body, and no response object,
   * so it counts in no http_response_* class - and this
   * listener is where it is recorded instead:
   * http_requests_dropped_cap, once per dropped request Node
   * parsed. Each drop also spends a refusal-bucket token for
   * the socket's own address (REFUSAL_RATE_LIMIT above), as
   * every other answered refusal that never reaches admission
   * does, so a pipelined flood past the cap is priced like the
   * refusal churn the bucket exists for instead of parsing and
   * queueing a bare 503 per excess request at no rate. Past
   * the bucket the socket is destroyed: that stops later
   * chunks being parsed - the rest of the chunk already being
   * parsed is still parsed and dropped, counted here as it
   * arrives - and it cuts admitted responses still in flight
   * ahead of the excess, the cost stated at
   * MAX_REQUESTS_PER_SOCKET. Inside the bucket the socket is
   * not destroyed: their finish ends it (accountRequest);
   * with nothing in flight, it is ended here. Either ending
   * may cut bare 503s Node queued behind it - the last
   * admitted response already said Connection: close, so the
   * excess is retried on a new connection regardless. The
   * same drop past the cap can arrive while plain requests
   * parsed after a shutdown FIN are being discarded
   * (handlePlainRequest): Node's cap still counts those
   * emissions, its bare 503 cannot be written past the FIN,
   * and the drop is counted here the same way, with the
   * ending already begun - but it spends no bucket token and
   * destroys nothing, as an unanswered refusal past a FIN
   * spends nothing (REFUSAL_RATE_LIMIT above).
   */
  server.on('dropRequest', (_req, socket) => {
    count('http_requests_dropped_cap');
    const state = socketState.get(socket);
    if (!state?.ending && chargeRefusal(socket) !== null) {
      socket.destroy();
      return;
    }
    if (state && state.responsesInFlight === 0) {
      endSocketGracefully(socket, state);
    }
  });
  // HTTP accounting ends on a socket that will not serve plain
  // requests again: an upgrade (accepted or refused) or a
  // refused CONNECT (below).
  function endHttpAccounting(socket) {
    const state = socketState.get(socket);
    if (!state) return;
    // The incomplete-request deadline and its data listener end
    // here: an accepted Wisp connection is long-lived by design,
    // and a refused upgrade or CONNECT socket is being ended by
    // whoever refused it, not kept as HTTP. This mark is for the
    // accounting only, accepted or not; whether the gateway
    // owns the socket for shutdown is gatewayTracked, set on
    // acceptance in the upgrade handler above. The plain-HTTP
    // count is not
    // released here - only gateway acceptance or the socket's
    // close releases it (the upgrade handler above).
    state.upgraded = true;
    // responsesInFlight is not reset here: an upgrade behind an
    // in-flight response was already refused by destroying the
    // socket (the upgrade handler above), and that response's
    // close is what settles its count. Resetting it would lose
    // the count and let the later close drive it negative,
    // misjudging the socket for the deadline, the peer-end
    // handler and the close sweep. An accepted upgrade has no
    // response in flight and no request can be emitted after
    // it, so its count is already 0 and stays there.
    // The accounting's retained bytes (up to the unaccounted
    // buffer cap) and queued framing are dead weight from here:
    // onData is removed below and no request is emitted for an
    // upgraded socket, so nothing would ever drain them, and
    // the state lives as long as the connection does. Empty
    // them now instead of holding them for its whole life.
    // The framing flags go with them: left set, a refused or
    // import-waiting upgrade would read to the shutdown sweep
    // as a request still arriving, and only the refusal's own
    // destroy would ever clear it - shutdown judges such a
    // socket on its writableLength flush instead
    // (closeIdleSockets above).
    clearBuffered(state);
    state.headersAwaitingInfo = false;
    state.bodyRemaining = null;
    state.unknownBody = false;
    state.unknownExcess = false;
    state.infoQueue.length = 0;
    if (state.headerTimer) clearTimeout(state.headerTimer);
    state.headerTimer = null;
    if (state.onData) socket.removeListener('data', state.onData);
  }
  server.on('upgrade', (_req, socket) => endHttpAccounting(socket));

  /*
   * The Expect entries. Node's classification chooses the
   * entry, never the answer: checkContinue for any value
   * merely containing the text 100-continue (a mixed list, a
   * parameter, a quoted string included), checkExpectation
   * for any other Expect value, and only on HTTP/1.1 - an
   * HTTP/1.0 Expect arrives as an ordinary request instead.
   * All three go through servePlainRequest, which judges the
   * header itself (hasUnknownExpect, request-guard.js) after
   * admission: an unknown expectation is the counted JSON
   * 417 whichever entry carried it, and no entry writes a
   * 100 (servePlainRequest above). Without the checkContinue
   * listener Node would write that 100 itself, before
   * admission, for the mixed spellings too; without
   * checkExpectation it
   * would answer its own bare 417, uncounted and in no shape
   * this server chose. Neither entry is a 'request' event,
   * so both are accounted by hand (accountRequest).
   */
  server.on('checkContinue', (req, res) => {
    accountRequest(req, res);
    servePlainRequest(req, res);
  });
  server.on('checkExpectation', (req, res) => {
    accountRequest(req, res);
    servePlainRequest(req, res);
  });

  /*
   * A CONNECT request: this server is an origin server, not a
   * tunnel, so the method is refused - a bare 405 naming the
   * methods served, counted under its own counter, on a socket
   * destroyed once the refusal flushes (refuseSocket). Without
   * this listener Node destroys the socket with no answer at
   * all. The refusals ahead of the 405 keep the plain path's
   * priority, in its order: a CONNECT pipelined behind a
   * response still in flight, or parsed only after the
   * shutdown sweep ended its socket as idle and the FIN is
   * already sent (endSocketGracefully), is destroyed with
   * nothing written, as an upgrade or a malformed request
   * there is (a bare status would overtake that response,
   * or cannot be written past the FIN at all), then the drain
   * refusal, then the upgrade-only refusal, then admission
   * itself - the static rate charge, the target, Host and
   * version judgements, and the local-mode gate (static-routes.js
   * admitBareRequest, the bare shape of the plain admission) -
   * and then an Expect this server does not understand, a bare
   * 417 where the plain path answers the same refusal as JSON.
   * So a CONNECT is no way around any of them: past the rate
   * it is a 429, with a duplicate, missing or invalid Host a
   * 400, with an unsupported version a 505, from a rebound
   * name in local mode a 403, and only an
   * admitted CONNECT with an understood Expect meets the 405.
   * The CONNECT target is ordinarily authority-form - the
   * tunnel destination being asked for - and admission never
   * reads that form as the addressed host: the Host judgements
   * and isLocalUser read the Host header (static-routes.js),
   * so naming loopback as the destination does not make a
   * rebound page the local user, and naming somewhere else
   * does not make the local user a stranger. An absolute-form
   * CONNECT target is the exception admission makes for every
   * absolute-form target: its authority replaces the Host
   * header as the addressed host, so in local mode such a
   * CONNECT naming a loopback authority from a loopback
   * connection is admitted and meets the 405, not the local
   * gate's 403 - no tunnel is opened either way. The
   * upgrade-only refusal spends a refusal-bucket token for
   * the socket's own address, as on the plain path, and past
   * that bucket answers a bare 429 with Retry-After instead
   * of its 503. Each refusal is
   * counted as it is on the plain path (http_drain_refused,
   * http_connection_refused_*, http_refusal_rate_refused for
   * that masked 429, http_rate_refused,
   * http_local_refused, http_expectation_refused; a target or
   * Host 400 has no reason counter there either) and under
   * http_connect_refused as well - that counter is every
   * CONNECT this listener refused, whatever answered it. An
   * admission that throws is answered with a bare 500: it is
   * counted in http_connect_refused like every other refusal
   * here, and nothing has been written on the socket yet. The
   * drain mark is consumed by an admitted CONNECT as by any
   * admitted request: one new request per socket.
   */
  server.on('connect', (req, socket) => {
    const onSocketError = (err) => {
      if (!isIgnorableNetworkError(err)) {
        warnLimited('connect-socket', 'Socket error during CONNECT:', err.code || err.name);
      }
    };
    socket.on('error', onSocketError);
    const state = socketState.get(socket);
    count('http_connect_refused');
    if (state?.ending || state?.responsesInFlight > 0) {
      // A CONNECT parsed after the shutdown FIN is a drain
      // refusal, as metrics.js states; one refused only for a
      // response still in flight is not.
      if (state.ending) count('http_drain_refused');
      socket.destroy();
      return;
    }
    // The socket is being ended by this refusal either way:
    // HTTP accounting, the upgrade-only grace and the deadline
    // end here, as for a refused upgrade (above).
    if (state?.upgradeOnlyTimer) {
      clearTimeout(state.upgradeOnlyTimer);
      state.upgradeOnlyTimer = null;
    }
    endHttpAccounting(socket);
    // The drain mark is consumed only once admission passes
    // this CONNECT (below), as on the plain path: a CONNECT
    // admission refuses was never admitted and does not spend
    // it. Every CONNECT answer ends the socket either way, so
    // the mark has no later request to admit here; the
    // consumption point is the plain path's, not a second
    // rule for this listener.
    if (closed && !state?.drainAdmitted) {
      count('http_drain_refused');
      refuseSocket(socket, 503, {}, { stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req) });
      return;
    }
    // As on the plain path: behind a trusted proxy a CONNECT
    // is where the socket takes its forwarded client, first
    // or again on a change, and one past its client's cap
    // meets the upgrade-only refusal below instead of
    // admission.
    assignForwardedClient(req);
    if (state?.upgradeOnly) {
      // Charged to the refusal bucket, as the plain path's
      // upgrade-only refusal is: admission and its static
      // token are never reached here.
      const retryAfter = chargeRefusal(socket);
      if (retryAfter !== null) {
        count('http_refusal_rate_refused');
        refuseSocket(socket, 429, { 'Retry-After': String(retryAfter) }, {
          stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req),
        });
      } else {
        count(`http_connection_refused_${state.upgradeOnlyReason}`);
        refuseSocket(socket, 503, {}, { stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req) });
      }
      return;
    }
    try {
      if (!handleRequest.admitBareRequest(req, socket)) return;
    } catch (err) {
      // Admission threw: nothing was admitted, so the drain
      // mark is not consumed here either (above).
      if (!isIgnorableNetworkError(err)) {
        errorLimited('connect-admission', 'CONNECT admission error:', err);
      }
      refuseSocket(socket, 500, {}, { stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req) });
      return;
    }
    // Admitted: the drain mark, if held, is consumed here
    // (above), as an admitted plain request consumes it.
    if (closed && state) state.drainAdmitted = false;
    if (hasUnknownExpect(req)) {
      count('http_expectation_refused');
      refuseSocket(socket, 417, {}, { stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req) });
      return;
    }
    refuseSocket(socket, 405, { Allow: 'GET, HEAD' }, {
      stylesheet: handleRequest.isStylesheetRequest(req), secure: secureRequest(req),
    });
  });

  // A clientError is answered with a bare status only when
  // nothing is owed on the socket. Behind an answer that
  // already said Connection: close - a request carrying a
  // body nobody reads, whose framing may itself be the
  // malformed part, and anything pipelined behind it - the
  // admitted responses are left to finish: destroying the
  // socket here would cut off an answer still building (a
  // first compressed variant, a page precondition), and the
  // client was promised that answer and then the close, not
  // a bare 400 after it and not a cut connection instead of
  // it. The last finish ends the socket (accountRequest);
  // with nothing in flight and no ending begun, it is ended
  // here, gracefully, so bytes already queued flush ahead of
  // the FIN. A reader that stops draining that answer is
  // bounded by the response-flush stall deadline, and a peer
  // holding the ended socket by the ending's deadline, as
  // for any closing answer. A malformed request pipelined
  // behind a response still in flight that promised
  // keep-alive, or parsed after the socket's ending began
  // and the FIN is already sent, is destroyed with nothing
  // written, like an upgrade or CONNECT there: a bare status
  // would overtake that response or cannot be written past
  // the FIN, and the client retries on a new connection
  // (error-handlers.js counts it as the client error it is
  // either way).
  installServerErrorHandlers(
    server,
    (socket) => {
      const state = socketState.get(socket);
      if (!state) return false;
      if (state.closeAfterResponse) {
        if (!state.ending && state.responsesInFlight === 0) {
          endSocketGracefully(socket, state);
        }
        return true;
      }
      if (state.responsesInFlight > 0 || state.ending) {
        socket.destroy();
        return true;
      }
      return false;
    },
    chargeRefusal,
  );
  // A client that half-closes after sending its request (FIN
  // right behind the headers) still expects the response. By
  // default Node ends the socket when the peer's FIN arrives,
  // and a response that is not ready in that same moment - a
  // first compression variant still building - never arrives.
  // httpAllowHalfOpen keeps the writable side ours to end: the
  // connection handler ends it at once for an idle socket, and
  // after the last in-flight response finishes for a busy one
  // (endAfterPeerEnd).
  server.httpAllowHalfOpen = true;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.maxRequestsPerSocket = MAX_REQUESTS_PER_SOCKET;
  // Node counts every socket here, upgraded Wisp sockets
  // included, so the ceiling is the sum of the three disjoint
  // categories it contains (the counting above): counted
  // plain-HTTP sockets up to the HTTP cap, upgrade-only sockets
  // up to the Wisp total cap, and accepted Wisp sockets up to
  // that same cap (wisp-gateway.js). A ceiling of any two
  // categories would make the third unreachable whenever those
  // two filled - upgrade-only sockets held against a full HTTP
  // budget could not enter a Wisp budget that still had room.
  // The ceiling alone does not separate the categories - plain
  // sockets could fill it - so the counts above enforce each
  // category's own cap.
  server.maxConnections = limits.maxHttpConnections + 2 * limits.maxWispConnectionsTotal;
  // A socket past that ceiling is dropped by Node before the
  // connection handler ever sees it: counted, not logged, and
  // the drop event's addresses are not recorded (metrics.js).
  server.on('drop', () => count('http_socket_dropped_ceiling'));

  let closePromise = null;
  /*
   * Shutdown: admit nothing new (the connection and request
   * handlers and the upgrade path all refuse once closed), close
   * Wisp gracefully (a 1001 close with a grace period,
   * wisp-gateway.js), and end idle, fully flushed HTTP
   * connections, repeatedly while waiting (CLOSE_IDLE_SWEEP_MS).
   *
   * server.close() itself is called only once nothing is owed:
   * it destroys sockets it judges idle, and a socket whose
   * response has finished into its write buffer for a slow
   * client is judged idle with the download still unflushed -
   * and one whose response has flushed into the kernel is
   * judged idle with the download still unread - so calling
   * it at once truncates exactly the download shutdown
   * should let finish. So the listening socket stays open while
   * draining, admitting nothing, until every socket the
   * gateway does not track - plain-HTTP, a refused upgrade
   * still flushing its refusal, one still waiting for the
   * gateway import - has no response in flight and nothing
   * unflushed, no ending that waits for its peer is still
   * open, and the gateway has finished its graceful close;
   * then server.close() stops the listener. An ending
   * socket that waits for its peer is waited for, not
   * destroyed: its peer reading the last bytes and closing
   * is what completes it, and a peer that never does is
   * destroyed at the ending's deadline (endSocketGracefully).
   * An idle ending that waits for nobody does not hold
   * shutdown for a peer that simply holds its side open;
   * if reading after its FIN reveals a plain request being
   * discarded, it starts waiting for that peer then
   * (handlePlainRequest). Once nothing else is owed, such
   * an ending is destroyed here rather than left to
   * server.close(): the idle sockets Node destroys there
   * are the ones a response has finished on, so a socket
   * that never presented a request - a preconnect, a pooled
   * proxy backend connection - would otherwise hold the
   * close callback until its peer closed or the ending's
   * deadline destroyed it, past the process shutdown
   * budget, over a connection that owed nothing. The cost
   * is the one Node's own idle destroy already exacts on a
   * served socket: work that crossed the FIN but had not
   * been parsed when the drain completed is reset away
   * instead of being read and refused by kind, and that
   * work was never going to be answered either way, so its
   * client retries on a new connection as it would after
   * the FIN.
   * A download that never flushes holds
   * close() only until the response-flush stall deadline cuts
   * it (checkResponseFlush), or the process shutdown budget
   * forces exit first (lifecycle.js). A gateway still loading
   * is waited for only up to the incomplete-request deadline,
   * and closed as soon
   * as it arrives if that is later. A closed server cannot listen again: its
   * gateway, limiter and pages are gone, so a second listen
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
    // Connections with work already in flight or arriving may
    // finish it during the drain (the request handler above);
    // idle connections may not start new work.
    for (const socket of sockets) {
      const state = socketState.get(socket);
      if (!state) continue;
      state.drainAdmitted =
        state.responsesInFlight > 0 ||
        state.bufferLength > 0 ||
        state.headersAwaitingInfo ||
        (state.bodyRemaining !== null && state.bodyRemaining > 0) ||
        state.unknownBody;
    }
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    closePromise = (async () => {
      let resolveHttpClosed;
      const httpClosed = new Promise((resolve) => { resolveHttpClosed = resolve; });
      let httpCloseStarted = false;
      let gatewayDone = false;
      // server.close() once nothing is owed (above). Called
      // whether or not the server is listening yet: before
      // listen() has completed it cancels the pending listen,
      // where skipping it (because `listening` is still false)
      // would let the bind complete after close() and serve a
      // closed server - and until it is called, the closed flag
      // refuses everything the pending listen might admit.
      // Never listened at all, the callback's not-running error
      // is ignored.
      const maybeCloseHttp = () => {
        if (httpCloseStarted || !gatewayDone) return;
        const idleEndings = [];
        for (const socket of sockets) {
          const state = socketState.get(socket);
          // Gateway-tracked only (closeIdleSockets): a refused
          // upgrade waits here on its writableLength flush. An
          // ending socket that waits for its peer waits here
          // too, until the peer closes or the ending's
          // deadline destroys it: destroying it here would
          // reset the connection over bytes the peer may not
          // have read yet (closeIdleSockets above). An idle
          // ending that waits for nobody, with nothing
          // unflushed, is collected for the destroy below; a
          // peer holding its side open past its FIN cannot
          // hold shutdown.
          if (!state || state.gatewayTracked) continue;
          if (state.ending && state.endingWait) return;
          if (state.ending) {
            if (socket.writableLength > 0) return;
            idleEndings.push(socket);
            continue;
          }
          if (state.responsesInFlight > 0 || socket.writableLength > 0) return;
          // A request still arriving (a partial header, a body
          // outstanding, a complete header the parser has not
          // emitted) is owed its drain admission too, so the
          // drain is not done while it is still arriving. The
          // sweep re-judges every CLOSE_IDLE_SWEEP_MS, and the
          // incomplete-request deadline bounds the wait.
          if (state.bufferLength > 0 || state.headersAwaitingInfo) return;
          if (state.bodyRemaining !== null && state.bodyRemaining > 0) return;
          if (state.unknownBody) return;
        }
        httpCloseStarted = true;
        server.close(() => resolveHttpClosed());
        // The idle endings are destroyed, not left to
        // server.close() (above): its callback would wait
        // for a peer that never presented a request until
        // that peer closed or the ending's deadline fired.
        // Destroying only once this judgement has passed -
        // not at the sweep's FIN - is what lets reading
        // after that FIN reveal work first and raise
        // endingWait for a discarded plain request while
        // other work still drains.
        for (const socket of idleEndings) socket.destroy();
      };
      closeIdleSockets();
      const sweep = setInterval(() => {
        closeIdleSockets();
        maybeCloseHttp();
      }, CLOSE_IDLE_SWEEP_MS);
      sweep.unref();
      try {
        if (!gateway && gatewayLoading) {
          // Bounded, like the upgrade's own wait for the same
          // load: a hung load must not hold shutdown
          // forever. In the real process the lifecycle's
          // 5-second forced exit (lifecycle.js) is the
          // effective bound on this wait; the 15-second
          // deadline here is what bounds close() when
          // createServer() is used on its own, with no
          // lifecycle installed. Past the deadline close
          // proceeds without the gateway; when the load
          // does land, loadGateway closes the gateway it
          // built (closed is set), and
          // the limiter disposal below has already happened -
          // the gateway's own close disposing it again is a
          // second clearInterval, which is nothing.
          let importTimer = null;
          await Promise.race([
            gatewayLoading.catch(() => {}),
            new Promise((resolve) => {
              importTimer = setTimeout(resolve, headerDeadlineMs);
              importTimer.unref();
            }),
          ]);
          clearTimeout(importTimer);
        }
        // The gateway owns the limiter and disposes it on close;
        // when the gateway never arrived (its import failed),
        // disposal is still owed here. Its promise resolves once
        // every Wisp socket has answered the graceful close or
        // the grace has destroyed it.
        // A gateway close that throws, synchronously or by
        // rejecting, must not leave the HTTP server listening:
        // the failure is carried as a rejection, the HTTP close
        // is started on either outcome, and the error still
        // reaches close()'s caller once both have settled -
        // Promise.all would reject at the gateway's failure
        // while the drain still owed the sweep below its
        // re-judgements, and the finally would clear that sweep
        // with the server still listening.
        let gatewayClosed;
        try {
          gatewayClosed = gateway ? gateway.close() : Promise.resolve();
        } catch (err) {
          gatewayClosed = Promise.reject(err);
        }
        if (!gateway && limiter) limiter.dispose();
        if (staticLimiter) staticLimiter.dispose();
        if (staticByteLimiter) staticByteLimiter.dispose();
        // The refusal bucket is this server's, shared with the
        // gateway but not owned by it: disposed here, not in
        // the gateway's close.
        if (refusalLimiter) refusalLimiter.dispose();
        const gatewaySettled = () => {
          gatewayDone = true;
          maybeCloseHttp();
        };
        gatewayClosed.then(gatewaySettled, gatewaySettled);
        maybeCloseHttp();
        const [gatewayResult] = await Promise.allSettled([gatewayClosed, httpClosed]);
        if (gatewayResult.status === 'rejected') throw gatewayResult.reason;
      } finally {
        clearInterval(sweep);
        if (flushSweep) clearInterval(flushSweep);
        flushSweep = null;
      }
    })();
    return closePromise;
  }

  /*
   * Current-value gauges for the metrics snapshot (metrics.js),
   * read from the counts admission itself judges. The gateway
   * is imported lazily (above); before it loads there are no
   * Wisp connections, streams or queued bytes to count, so its
   * gauges read exactly 0 rather than being absent - a gauge
   * absent from a snapshot would read as a counter's 0 only by
   * the wrong rule (metrics.js).
   */
  function gauges() {
    return {
      http_sockets_current: httpSocketCount,
      http_upgrade_only_sockets_current: upgradeOnlyCount,
      ...(gateway ? gateway.gauges() : {
        wisp_connections_current: 0,
        wisp_streams_current: 0,
        wisp_streams_connecting_current: 0,
        wisp_queued_bytes_current: 0,
      }),
    };
  }

  return { server, close, gauges };
}
