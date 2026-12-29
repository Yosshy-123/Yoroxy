/*
 * The door to Wisp (/wisp/): decides which WebSocket upgrades reach it, and
 * hands them over. Only this file knows the admission rules for Wisp
 * traffic.
 *
 *   - the upgrade must come from a page of this same site, or of
 *     an origin the operator explicitly allowed (request-guard.js);
 *   - the client must be within its rate limits (rate-limit.js):
 *     connections are charged once each and capped per client,
 *     CONNECT packets are charged per client across its
 *     connections, since each one costs DNS and socket work, and
 *     proxied bytes are charged per client against a byte rate.
 *
 * A client key is an egress address: behind shared NAT it is a
 * whole school or office, so per-client caps are sized for many
 * people and the aggregate caps are what bound the process. As an
 * aggregate cap fills, admission tightens for clients already
 * holding a large share, so a latecomer with nothing still gets
 * in while one client cannot take the whole remainder.
 *
 * Who may reach which destination classes through the proxy is
 * decided here, per connection, as separate classes (loopback,
 * private, link-local, carrier-grade NAT, this host's own
 * addresses; wisp/server/filter.js): everyone when the test-only
 * allowLocalTargets switch is set, every class for the person on
 * this machine in local mode when the connection is this site's
 * own shell (or a non-browser client, which sends no Origin),
 * the classes the operator opened for everyone, and loopback
 * plus this host's own addresses for the person on this machine
 * (isLocalUser) in public mode - being on this machine is not
 * by itself a reason to reach the LAN around it. A page of an
 * ALLOWED_ORIGINS embedding origin that happens to be served
 * from this machine inherits neither grant, in local mode or
 * public: it reaches only the classes the operator opened for
 * everyone (ALLOW_*_DESTINATIONS). Cloud metadata and
 * platform endpoint addresses are refused for everyone
 * regardless.
 *
 * Local mode is gated on isLocalUser itself, before the origin
 * check: binding loopback does not keep a web page out, because
 * a name the attacker controls can resolve to 127.0.0.1 (DNS
 * rebinding) and the page's same-site upgrade then arrives with
 * that name as its Host. Only a loopback Host from a loopback
 * connection with no sign of a reverse proxy is the person on
 * this machine; anyone else is refused the upgrade outright, so
 * local mode's open destination classes and absent rate limit
 * are never handed to a rebound page. ALLOWED_ORIGINS does not
 * widen this: it is judged only after the local gate, so an
 * allowed embedding origin still cannot open a local-mode
 * connection unless it is also the local user - and when it is
 * (the embedding page is served from this machine), it still
 * gets only the operator-opened classes above, not every
 * class. The test-only allowLocalTargets switch is the one
 * bypass, and only tests set it.
 *
 * Only /wisp/ upgrades are Wisp traffic. A plain HTTP request to /wisp/
 * and an upgrade to any other path are not handled here: the caller
 * answers the first as a plain route (404 for /wisp/ itself) and the
 * second with a bare 404 status line on the socket. A refused
 * upgrade here is likewise answered with a bare HTTP status line
 * on the socket (400 / 403 / 405 / 417 / 426 / 429 / 503 / 505); there
 * is no response object yet.
 *
 * Depends on request-guard and the vendored wisp server (wisp/). It does
 * not serve pages or static files and does not read process.env.
 */
import {
  clientKey,
  forwardedChainStatus,
  hasRequestBody,
  hasUnknownExpect,
  hasUnsupportedHttpVersion,
  isAllowedOrigin,
  isLocalUser,
  isSameSiteRequest,
  parseRequestTarget,
} from './request-guard.js';
import { createByteRateLimiter, createRateLimiter } from './rate-limit.js';
import { resolveLimits } from './limits.js';
import { warnLimited } from './log-limit.js';
import { count } from './metrics.js';
import { routeRequest } from './wisp/server/http.js';
import { refuseSocket } from './error-handlers.js';
import { options as wispOptions } from './wisp/server/options.js';
import { WISP_PATH } from './wisp-path.js';

/*
 * The per-client cap that applies at a given aggregate fill. Up
 * to half full, every client may hold its whole cap (sized for
 * shared NAT, limits.js); past that the cap steps down, so the
 * remaining connections spread across clients instead of going
 * to whoever already holds the most. Clients above the stepped
 * cap keep what they hold and simply cannot add until the
 * aggregate drains or they close some. A per-client cap at or
 * above the aggregate cap never steps down: configuring it
 * that way waives the per-client restriction and leaves the
 * aggregate as the only ceiling (config.js), so a small
 * deployment that sets both caps to the same number admits
 * that many connections from one client, not half of them.
 */
function effectiveCap(cap, total, totalCap) {
  if (cap >= totalCap) return cap;
  const fill = totalCap > 0 ? total / totalCap : 1;
  if (fill < 0.5) return cap;
  if (fill < 0.75) return Math.max(1, Math.ceil(cap / 2));
  if (fill < 0.9) return Math.max(1, Math.ceil(cap / 4));
  return Math.max(1, Math.ceil(cap / 8));
}

// The path must be exactly /wisp/; a query string is allowed and
// ignored. An absolute-form target routes on its raw path part,
// authority replacing the Host header (request-guard.js); a
// malformed one is not the Wisp path (the caller refuses it as
// the malformed request it is).
function isWispPath(req) {
  const parsed = parseRequestTarget(req.url);
  return parsed !== null && parsed.target.split('?')[0] === WISP_PATH;
}

/*
 * The upgrade must actually be a WebSocket handshake (RFC 6455 4.2.1)
 * before it may spend rate-limit budget: a malformed request is refused
 * for free instead of charging the client it claims to be. Returns
 * null for a well-formed handshake, else the refusal to answer:
 * a 400 for a malformed one, a 426 only for the one case
 * RFC 6455 4.2.2 names - a Sec-WebSocket-Version was presented
 * and is not the supported 13 - carrying the Upgrade and
 * Sec-WebSocket-Version headers that tell the client what to
 * retry with, and a 417 for an otherwise well-formed handshake
 * carrying an Expect this server does not understand (RFC 9110
 * 10.1.1; Node emits its Expect entries only on the plain
 * path, so without this the expectation would be silently
 * ignored and the upgrade accepted). The judgement is the
 * shared list judgement (hasUnknownExpect, request-guard.js):
 * every named element must be 100-continue. A missing version
 * is malformed (400), not a version negotiation. Every
 * refusal here is
 * before the rate charge, the 417 included.
 */
function webSocketHandshakeRefusal(req) {
  const badRequest = { status: 400, headers: {} };
  // A version this server does not speak is a 505, as on the
  // plain and CONNECT paths (request-guard.js); create-server.js
  // refuses it before the gateway is reached, and the judgement
  // is repeated here so the gateway's own answer does not
  // depend on its caller. RFC 6455 4.1: the handshake is an
  // HTTP/1.1 request. An HTTP/1.0 upgrade is refused here,
  // before any version negotiation: 426 would invite a retry
  // this server would refuse again on the same terms.
  if (hasUnsupportedHttpVersion(req)) return { status: 505, headers: {} };
  const major = req.httpVersionMajor ?? 1;
  const minor = req.httpVersionMinor ?? 1;
  if (major < 1 || (major === 1 && minor < 1)) return badRequest;
  // The handshake carries no body: a Content-Length naming
  // bytes, or any Transfer-Encoding, would hand those bytes
  // to the frame receiver as if they were frames. Refused
  // here like the rest of a malformed handshake, before any
  // rate budget is spent; a Content-Length of 0 is no body.
  if (hasRequestBody(req)) return badRequest;
  const h = req.headers;
  const hasToken = (value, token) =>
    typeof value === 'string' && value.toLowerCase().split(',').map((t) => t.trim()).includes(token);
  if (!hasToken(h.connection, 'upgrade')) return badRequest;
  // Upgrade names the one protocol being switched to, exactly:
  // the ws stack compares the whole value (case-insensitively),
  // so 'websocket, h2c' would pass a token check here, spend
  // rate-limit budget and count as accepted, then draw the ws
  // stack's own bare 400. Refuse it here instead.
  if (typeof h.upgrade !== 'string' || h.upgrade.trim().toLowerCase() !== 'websocket') return badRequest;
  if (h['sec-websocket-version'] !== '13') {
    // An empty value presents no version, like a missing one.
    return h['sec-websocket-version'] === undefined || h['sec-websocket-version'].trim() === ''
      ? badRequest
      : { status: 426, headers: { Upgrade: 'websocket', 'Sec-WebSocket-Version': '13' } };
  }
  const key = h['sec-websocket-key'];
  // The key is a base64-encoded 16-byte nonce: exactly 24 characters,
  // canonical alphabet and padding, decoding to 16 bytes that
  // re-encode to the same text. Buffer.from alone is too forgiving -
  // it skips characters outside the alphabet and tolerates missing
  // padding - so spellings a real client never sends are refused.
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return badRequest;
  if (Buffer.from(key, 'base64').toString('base64') !== key) return badRequest;
  // Sec-WebSocket-Protocol, when present, is a comma-separated
  // list of RFC 9110 tokens (RFC 6455 4.1). Anything else - a
  // space inside a token, an empty entry, a separator character -
  // is a malformed handshake, refused here like the rest instead
  // of reaching the ws stack, which would answer its own bare
  // 400 after admission had already charged the client and
  // counted the upgrade as accepted. A repeated token is the
  // same shape: the ws stack's subprotocol parser refuses it.
  // Tokens compare exactly, as the ws stack's parser does, so
  // case variants are distinct offers. The value is not
  // otherwise interpreted: any well-formed list selects the v2
  // handshake (wisp/server/http.js).
  const protocol = h['sec-websocket-protocol'];
  if (protocol !== undefined) {
    const token = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
    if (typeof protocol !== 'string' ||
        !new RegExp(`^${token}(?:[ \\t]*,[ \\t]*${token})*$`).test(protocol)) return badRequest;
    const offered = protocol.split(',').map((t) => t.trim());
    if (new Set(offered).size !== offered.length) return badRequest;
  }
  // Judged last, on an otherwise well-formed handshake: a
  // malformed one is the 400 (or 426) above whatever Expect it
  // also carries, and only a handshake that would have been
  // accepted meets the 417 instead of the 101.
  if (hasUnknownExpect(req)) return { status: 417, headers: {} };
  return null;
}

/**
 * @param {object} deps
 *   `limiter` is null when rate limiting is off (local mode, tests).
 *   `allowLocalTargets` (test-only) lets every connection reach
 *   loopback / private destinations and bypasses the local gate;
 *   `localMode` gates the upgrade on isLocalUser and then opens
 *   every destination class to that user's same-site
 *   connections. Off, the destination
 *   classes are decided per connection as described at the top
 *   of this file. The rest are the operator configuration of
 *   config.js, as plain values.
 * @returns {{
 *   handleUpgrade(req, socket, head): 'accepted' | 'rejected' | false,
 *   gauges(): object,
 *   close(): Promise<void>,
 * }} handleUpgrade returns 'accepted' only when the socket was
 *   tracked as a Wisp connection (the caller then releases its
 *   plain-HTTP socket count), 'rejected' when this gateway
 *   refused it and is ending the socket (the count is released
 *   at its close), and false when the upgrade is not for Wisp at
 *   all (the caller then refuses it some other way).
 */
/*
 * CONNECT packets per client, across all its connections. A page
 * load opens dozens of TCP connections and a heavy page a few
 * hundred in a burst, so the bucket holds 600 and refills 100 per
 * second: far above browsing, far below a script churning CONNECTs
 * (each one costs DNS and socket work, and a refused one still
 * costs its close packet) as fast as it can send them. Every
 * well-formed CONNECT is charged, one refused as blocked (UDP, a
 * blocked or unlisted port) included; only an invalid one is not,
 * counted as an invalid packet instead (connection.js). A CONNECT
 * the bucket refuses earns a throttled close and nothing else -
 * it is not a protocol violation - and routing on that connection
 * pauses for one refill interval, so refusal replies leave at the
 * refill rate rather than the sender's. Off when the connection
 * limiter is off (local mode, tests).
 */
const CONNECT_RATE_LIMIT = Object.freeze({ capacity: 600, refillPerSecond: 100 });

/*
 * How long a Wisp connection gets to answer the graceful 1001
 * close at shutdown before its socket is destroyed. A design
 * choice inside the process shutdown budget (lifecycle.js
 * forces exit at five seconds): long enough for a live client
 * to finish its close handshake, short enough that a peer that
 * never answers cannot hold shutdown to the force-exit.
 */
const SHUTDOWN_CLOSE_GRACE_MS = 2_000;

export function createWispGateway({
  limiter,
  trustedProxy = 0,
  trustedProxySources = null,
  allowLocalTargets = false,
  localMode = false,
  limits = resolveLimits(),
  allowedOrigins = null,
  destinationCidrs = null,
  destinationAccess = null,
  destinationPorts = null,
  clientBytesPerSecond = 0,
}) {
  const connections = new Map(); // client key -> Set<socket>
  // socket -> graceful-shutdown closer, registered by the Wisp
  // connection itself once the WebSocket exists (http.js): the
  // gateway tracks raw sockets, but only the connection can send
  // the 1001 close and tear its streams down in order.
  const closers = new Map();
  let total = 0;
  let closed = false;
  let closePromise = null;
  const connectLimiter = limiter ? createRateLimiter(CONNECT_RATE_LIMIT) : null;
  // The per-client byte rate, shared across the client's
  // connections and both directions. Off with the other rate
  // limits (local mode, tests) and when configured to 0.
  const byteRateLimiter = limiter && clientBytesPerSecond > 0
    ? createByteRateLimiter({ bytesPerSecond: clientBytesPerSecond })
    : null;
  /*
   * Aggregate budgets, shared by every connection this gateway
   * admits: per-connection limits alone let a client with the
   * maximum connections multiply them, and many clients multiply
   * that again. Streams (total, per client, per client and host),
   * streams still connecting, and queued bytes (per client and
   * overall) are all counted here; a connection reports its byte
   * changes and asks before it grows.
   */
  let totalStreams = 0;
  const streamsByClient = new Map(); // client key -> open streams
  const streamsByClientHost = new Map(); // client key -> Map<host, open streams>
  let totalConnecting = 0;
  const connectingByClient = new Map();
  let totalQueuedBytes = 0;
  const queuedBytesByClient = new Map();
  // Hysteresis state for the byte budgets: paused once over the
  // limit, cleared only back under the resume fraction.
  let globalBudgetPaused = false;
  const clientBudgetPaused = new Map(); // client key -> boolean
  const budgetListeners = new Set(); // { key, notify }

  function notifyBudgetCleared(key) {
    for (const listener of budgetListeners) {
      if (key === null || listener.key === key) listener.notify();
    }
  }

  function adjustQueuedBytes(key, delta) {
    totalQueuedBytes += delta;
    const mine = (queuedBytesByClient.get(key) || 0) + delta;
    if (mine === 0) queuedBytesByClient.delete(key);
    else queuedBytesByClient.set(key, mine);
    if (totalQueuedBytes > limits.globalByteBudget) {
      globalBudgetPaused = true;
    } else if (
      globalBudgetPaused &&
      totalQueuedBytes <= limits.globalByteBudget * wispOptions.budget_resume_fraction
    ) {
      globalBudgetPaused = false;
      notifyBudgetCleared(null);
    }
    if (mine > limits.clientByteBudget) {
      clientBudgetPaused.set(key, true);
    } else if (
      clientBudgetPaused.get(key) &&
      mine <= limits.clientByteBudget * wispOptions.budget_resume_fraction
    ) {
      clientBudgetPaused.delete(key);
      notifyBudgetCleared(key);
    }
  }

  function streamBudgetFor(key) {
    const listener = { key, notify: () => {} };
    return {
      tryAcquire(hostname) {
        if (totalStreams >= limits.streamLimitGlobal) return false;
        const mine = streamsByClient.get(key) || 0;
        if (mine >= effectiveCap(
          limits.streamLimitPerClient, totalStreams, limits.streamLimitGlobal,
        )) return false;
        let hosts = streamsByClientHost.get(key);
        const perHost = hosts?.get(hostname) || 0;
        if (perHost >= limits.streamLimitPerHostPerClient) return false;
        totalStreams += 1;
        streamsByClient.set(key, mine + 1);
        if (!hosts) {
          hosts = new Map();
          streamsByClientHost.set(key, hosts);
        }
        hosts.set(hostname, perHost + 1);
        return true;
      },
      release(hostname) {
        totalStreams = Math.max(0, totalStreams - 1);
        const mine = (streamsByClient.get(key) || 1) - 1;
        if (mine <= 0) streamsByClient.delete(key);
        else streamsByClient.set(key, mine);
        const hosts = streamsByClientHost.get(key);
        if (hosts) {
          const perHost = (hosts.get(hostname) || 1) - 1;
          if (perHost <= 0) hosts.delete(hostname);
          else hosts.set(hostname, perHost);
          if (hosts.size === 0) streamsByClientHost.delete(key);
        }
      },
      // The connecting budget: one unit per stream in its
      // connecting phase (DNS plus its first TCP attempt), and one
      // more per further simultaneous attempt (net.js spends them
      // through this same pair). Bounded separately from
      // established streams, so a CONNECT flood - or a name with
      // many addresses - cannot fan out sockets without limit
      // while established streams stay under their own caps.
      tryAcquireConnecting() {
        if (totalConnecting >= limits.connectingLimitGlobal) return false;
        const mine = connectingByClient.get(key) || 0;
        if (mine >= effectiveCap(
          limits.connectingLimitPerClient,
          totalConnecting,
          limits.connectingLimitGlobal,
        )) return false;
        totalConnecting += 1;
        connectingByClient.set(key, mine + 1);
        return true;
      },
      releaseConnecting() {
        totalConnecting = Math.max(0, totalConnecting - 1);
        const mine = (connectingByClient.get(key) || 1) - 1;
        if (mine <= 0) connectingByClient.delete(key);
        else connectingByClient.set(key, mine);
      },
      takeConnect() {
        return connectLimiter === null || connectLimiter.take(key);
      },
      // One refill interval of the CONNECT bucket, for pacing
      // routing after a refusal (connection.js); 0 when the
      // bucket is off and takeConnect never refuses.
      connectRefillMs: connectLimiter === null
        ? 0
        : 1000 / CONNECT_RATE_LIMIT.refillPerSecond,
      // Milliseconds this stream should pause before moving
      // `bytes` more, under the client's byte rate; 0 when the
      // rate is off or the client is within it.
      waitBytes(bytes) {
        return byteRateLimiter === null ? 0 : byteRateLimiter.waitMs(key, bytes);
      },
      adjustBytes(delta) {
        adjustQueuedBytes(key, delta);
      },
      overBytes(extra = 0) {
        return (
          (queuedBytesByClient.get(key) || 0) + extra > limits.clientByteBudget ||
          totalQueuedBytes + extra > limits.globalByteBudget
        );
      },
      budgetPauseActive() {
        return globalBudgetPaused || clientBudgetPaused.get(key) === true;
      },
      // Bytes this client's connections may still add to the
      // counted total before a budget is crossed, the tighter
      // of the client's and the overall budget (connection.js
      // budget_headroom).
      byteHeadroom() {
        return Math.min(
          limits.clientByteBudget - (queuedBytesByClient.get(key) || 0),
          limits.globalByteBudget - totalQueuedBytes,
        );
      },
      // An upstream socket is waiting for headroom: reading
      // stopped at a budget instead of crossing it, so the
      // hysteresis latches are armed while the totals are
      // still above the resume fraction, and the drain back
      // under it notifies the waiting connections
      // (connection.js note_budget_waiting).
      markBudgetWaiting() {
        if ((queuedBytesByClient.get(key) || 0) >
            limits.clientByteBudget * wispOptions.budget_resume_fraction) {
          clientBudgetPaused.set(key, true);
        }
        if (totalQueuedBytes >
            limits.globalByteBudget * wispOptions.budget_resume_fraction) {
          globalBudgetPaused = true;
        }
      },
      setBudgetClearedNotify(notify) {
        listener.notify = notify;
        budgetListeners.add(listener);
      },
      dispose() {
        budgetListeners.delete(listener);
      },
    };
  }

  function track(key, socket) {
    let set = connections.get(key);
    if (!set) {
      set = new Set();
      connections.set(key, set);
    }
    set.add(socket);
    total += 1;
    let forgotten = false;
    const forget = () => {
      if (forgotten) return;
      forgotten = true;
      // close() has already zeroed the total and cleared the map;
      // the close/error events its destroys cause must not subtract
      // a second time.
      if (closed) return;
      total -= 1;
      set.delete(socket);
      if (set.size === 0) connections.delete(key);
    };
    // Counted until close, not until error: an error event does not
    // mean the socket is gone, and forgetting then would let the
    // client hold more connections than the cap. The error listener
    // stays so a socket error is never unhandled.
    socket.once('close', forget);
    socket.on('error', () => {});
  }

  function handleUpgrade(req, socket, head) {
    if (!isWispPath(req)) return false;
    // Disconnected before handover (destroyed, or a half-close
    // that ended either side - it can happen while the caller
    // waited for this gateway to import): destroyed here,
    // before any refusal or acceptance is counted, any budget
    // is spent, or the socket is tracked as a connection.
    if (!socket.readable || !socket.writable) {
      socket.destroy();
      return 'rejected';
    }
    const reject = (status, headers = {}, reason = null) => {
      count(`wisp_upgrade_rejected_${status}`);
      // A refusal status can have unlike causes - a 403 is
      // the local gate or the origin check, a 503 shutdown or
      // the total connection cap, a 429 the per-client cap or
      // the connection rate - and the status counter alone
      // cannot say which one a burst of them was, so the
      // reason is counted alongside it (metrics.js). The
      // status counter stays: it is the total.
      if (reason) count(`wisp_upgrade_rejected_${status}_${reason}`);
      // Destroyed as soon as the refusal has flushed
      // (refuseSocket): the socket is counted against the
      // plain-HTTP budget until it closes (create-server.js),
      // and a refused upgrade left to linger would hold that
      // count - and a slot of the combined socket ceiling -
      // for the whole linger, free for a client to
      // mass-produce.
      refuseSocket(socket, status, headers);
    };
    if (closed) {
      reject(503, {}, 'closed');
      return 'rejected';
    }
    // A WebSocket handshake is a GET (RFC 6455 4.1). Any other
    // method is refused here, with the same headers as every
    // other refusal and before it can spend rate-limit budget or
    // be counted as accepted: handed to the ws stack it would
    // answer a bare 405 of its own after admission.
    if (req.method !== 'GET') {
      reject(405, { Allow: 'GET' });
      return 'rejected';
    }
    // The local gate (see the top of this file) comes before the
    // origin check, so ALLOWED_ORIGINS cannot admit a non-local
    // user to a local-mode server. The test-only switch is the
    // only bypass.
    if (localMode && !allowLocalTargets && !isLocalUser(req, trustedProxy)) {
      reject(403, {}, 'local');
      return 'rejected';
    }
    // Operator diagnostic: a forwarding chain and the configured
    // hop count disagree, so what that chain decides is not what
    // the deployment intends. Each chain falls back on its own
    // (request-guard.js), so each issue is counted and logged
    // naming its chain, its fallback and the fix for that
    // status (request-guard.js) - a missing X-Forwarded-Host
    // does not move client identity, and the log must not say
    // it does. This runs on the Wisp upgrade only: plain HTTP
    // requests fall back the same way, undiagnosed. Rate-
    // limited per chain and status, and nothing about the
    // client is logged.
    for (const issue of forwardedChainStatus(req, trustedProxy, trustedProxySources)) {
      count(`forwarded_chain_${issue.chain.replaceAll('-', '_')}_${issue.status.replaceAll('-', '_')}`);
      warnLimited(
        `forwarded-chain-${issue.chain}-${issue.status}`,
        `Forwarded chain ${issue.chain} does not match TRUSTED_PROXY=${trustedProxy} (${issue.status}); ` +
          `${issue.fallback}. ${issue.advice}`,
      );
    }
    const sameSite = isSameSiteRequest(req, trustedProxy, trustedProxySources);
    if (!sameSite && !isAllowedOrigin(req, allowedOrigins)) {
      reject(403, {}, 'origin');
      return 'rejected';
    }
    if (total >= limits.maxWispConnectionsTotal) {
      reject(503, {}, 'total');
      return 'rejected';
    }
    const key = clientKey(req, trustedProxy, trustedProxySources);
    const open = connections.get(key);
    if (open && open.size >= effectiveCap(
      limits.maxWispConnectionsPerClient, total, limits.maxWispConnectionsTotal,
    )) {
      reject(429, {}, 'cap');
      return 'rejected';
    }
    const handshakeRefusal = webSocketHandshakeRefusal(req);
    if (handshakeRefusal) {
      reject(handshakeRefusal.status, handshakeRefusal.headers);
      return 'rejected';
    }
    if (limiter && !limiter.take(key)) {
      reject(429, { 'Retry-After': String(limiter.retryAfterSeconds(key)) }, 'rate');
      return 'rejected';
    }
    count('wisp_upgrade_accepted');
    track(key, socket);
    routeRequest(req, socket, head, {
      allowLocalTargets,
      destinationPolicy: destinationPolicyFor(req, sameSite),
      destinationCidrs,
      destinationPorts,
      streamBudget: streamBudgetFor(key),
      clientKey: key,
      onConnection: (conn) => {
        closers.set(socket, () => conn.shutdown());
        socket.once('close', () => closers.delete(socket));
        // Shutdown began while the WebSocket handshake was still
        // completing: this connection missed the close sweep, so
        // it closes itself the moment it exists.
        if (closed) conn.shutdown();
      },
    });
    return 'accepted';
  }

  /*
   * Which destination classes this connection may reach. The
   * test-only switch opens every class to everyone; local mode
   * opens every class too, but only to a same-site connection
   * (this site's own shell, or a non-browser client with no
   * Origin) that passed the isLocalUser gate above. Otherwise
   * the operator's per-class settings apply to everyone, and
   * the person on this machine additionally reaches loopback
   * and this host's own addresses - the addresses they could
   * reach directly anyway - when the connection is same-site.
   * A page of an allowed embedding origin served from this
   * machine is still somebody else's page, in local mode as in
   * public: it gets only what the operator opened for
   * everyone. Private and link-local addresses around the
   * machine are not opened by being on it either: a public
   * instance that happens to run on a home or office machine
   * must not become a way into that LAN for whoever is sitting
   * at it through a browser page, and local mode is the
   * explicit way to ask for that.
   */
  function destinationPolicyFor(req, sameSite) {
    if (allowLocalTargets || (localMode && sameSite)) {
      return { loopback: true, private: true, linkLocal: true, carrierGradeNat: true, ownAddress: true };
    }
    const access = destinationAccess ?? {};
    const localGrant = sameSite && isLocalUser(req, trustedProxy);
    return {
      loopback: Boolean(access.loopback) || localGrant,
      private: Boolean(access.private),
      linkLocal: Boolean(access.linkLocal),
      // Carrier-grade NAT space is the ISP's internal network;
      // it follows the private setting.
      carrierGradeNat: Boolean(access.private),
      ownAddress: Boolean(access.loopback) || localGrant,
    };
  }

  /*
   * Closes every live Wisp connection gracefully and releases
   * the limiters' timers. Each connection is sent a 1001 close
   * (going away) through its registered closer, so a client can
   * tell shutdown from a dropped connection; a socket whose peer
   * does not answer within SHUTDOWN_CLOSE_GRACE_MS - including one whose
   * WebSocket handshake never completed, so no closer ever
   * registered - is destroyed then. The returned promise
   * resolves when every socket has closed or the grace has run
   * out, whichever comes first; calling close again returns the
   * same promise. Admission stops at once (closed, above), and
   * the budget totals are zeroed here: the close events the
   * graceful closes cause must not subtract a second time
   * (track's forget checks closed).
   */
  function close() {
    if (closePromise) return closePromise;
    closed = true;
    const live = [...connections.values()].flatMap((set) => [...set]);
    connections.clear();
    total = 0;
    totalStreams = 0;
    streamsByClient.clear();
    streamsByClientHost.clear();
    totalConnecting = 0;
    connectingByClient.clear();
    totalQueuedBytes = 0;
    queuedBytesByClient.clear();
    globalBudgetPaused = false;
    clientBudgetPaused.clear();
    budgetListeners.clear();
    if (connectLimiter) connectLimiter.dispose();
    if (byteRateLimiter) byteRateLimiter.dispose();
    if (limiter) limiter.dispose();
    closePromise = (async () => {
      if (live.length === 0) return;
      await new Promise((resolve) => {
        let remaining = live.length;
        const grace = setTimeout(() => {
          for (const socket of live) socket.destroy();
          resolve();
        }, SHUTDOWN_CLOSE_GRACE_MS);
        grace.unref();
        const done = () => {
          remaining -= 1;
          if (remaining === 0) {
            clearTimeout(grace);
            resolve();
          }
        };
        for (const socket of live) {
          if (socket.destroyed) {
            done();
            continue;
          }
          socket.once('close', done);
          closers.get(socket)?.();
        }
      });
    })();
    return closePromise;
  }

  /*
   * The live totals the aggregate caps judge, for the metrics
   * snapshot's current-value gauges (metrics.js): read from
   * the same counters admission checks, never a copy kept in
   * step beside them. After close() they read 0, because close
   * zeroes them as it takes the connections over (above).
   */
  function gauges() {
    return {
      wisp_connections_current: total,
      wisp_streams_current: totalStreams,
      wisp_streams_connecting_current: totalConnecting,
      wisp_queued_bytes_current: totalQueuedBytes,
    };
  }

  return { handleUpgrade, gauges, close };
}
