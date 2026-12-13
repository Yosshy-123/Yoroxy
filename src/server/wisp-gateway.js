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
 * addresses; wisp/server/filter.js): everyone when
 * allowLocalTargets is set (local mode and tests), the classes
 * the operator opened for everyone, and loopback plus this host's
 * own addresses for the person on this machine (isLocalUser) -
 * being on this machine is not by itself a reason to reach the
 * LAN around it. Cloud metadata addresses are refused for
 * everyone regardless.
 *
 * Only /wisp/ upgrades are Wisp traffic. A plain HTTP request to /wisp/,
 * and an upgrade to any other path, are not handled here: the caller
 * answers them (404 / socket destroyed). A refused upgrade is answered
 * with a bare HTTP status line on the socket (403 / 429); there is no
 * response object yet.
 *
 * Depends on request-guard and the vendored wisp server (wisp/). It does
 * not serve pages or static files and does not read process.env.
 */
import http from 'node:http';
import {
  clientKey,
  forwardedChainStatus,
  isAllowedOrigin,
  isLocalUser,
  isSameSiteRequest,
} from './request-guard.js';
import { createByteRateLimiter, createRateLimiter } from './rate-limit.js';
import { resolveLimits } from './limits.js';
import { warnLimited } from './log-limit.js';
import { count } from './metrics.js';
import { routeRequest } from './wisp/server/http.js';
import { securityHeaderLines } from './security-headers.js';
import { options as wispOptions } from './wisp/server/options.js';
import * as wispLogging from './wisp/logging.js';
import { WISP_PATH } from './wisp-path.js';

// The vendored wisp server logs every connection and destination at info
// level. Destinations are the visitor's browsing history: keep warnings
// and errors only.
wispLogging.set_level(wispLogging.WARN);

/*
 * The per-client cap that applies at a given aggregate fill. Up
 * to half full, every client may hold its whole cap (sized for
 * shared NAT, limits.js); past that the cap steps down, so the
 * remaining connections spread across clients instead of going
 * to whoever already holds the most. Clients above the stepped
 * cap keep what they hold and simply cannot add until the
 * aggregate drains or they close some.
 */
function effectiveCap(cap, total, totalCap) {
  const fill = totalCap > 0 ? total / totalCap : 1;
  if (fill < 0.5) return cap;
  if (fill < 0.75) return Math.max(1, Math.ceil(cap / 2));
  if (fill < 0.9) return Math.max(1, Math.ceil(cap / 4));
  return Math.max(1, Math.ceil(cap / 8));
}

// The path must be exactly /wisp/; a query string is allowed and
// ignored (the vendored server applies the same rule to the pathname).
function isWispPath(req) {
  const url = typeof req.url === 'string' ? req.url : '';
  return url.split('?')[0] === WISP_PATH;
}

/*
 * The upgrade must actually be a WebSocket handshake (RFC 6455 4.2.1)
 * before it may spend rate-limit budget: a malformed request is refused
 * for free instead of charging the client it claims to be.
 */
function isWebSocketUpgrade(req) {
  const h = req.headers;
  const hasToken = (value, token) =>
    typeof value === 'string' && value.toLowerCase().split(',').map((t) => t.trim()).includes(token);
  if (!hasToken(h.connection, 'upgrade')) return false;
  if (!hasToken(h.upgrade, 'websocket')) return false;
  if (h['sec-websocket-version'] !== '13') return false;
  const key = h['sec-websocket-key'];
  // The key is a base64-encoded 16-byte nonce: exactly 24 characters,
  // canonical alphabet and padding, decoding to 16 bytes that
  // re-encode to the same text. Buffer.from alone is too forgiving -
  // it skips characters outside the alphabet and tolerates missing
  // padding - so spellings a real client never sends are refused.
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return false;
  return Buffer.from(key, 'base64').toString('base64') === key;
}

/**
 * @param {object} deps
 *   `limiter` is null when rate limiting is off (local mode, tests).
 *   `allowLocalTargets` lets every connection reach loopback / private
 *   destinations; off, the destination classes are decided per
 *   connection as described at the top of this file. The rest are
 *   the operator configuration of config.js, as plain values.
 * @returns {{
 *   handleUpgrade(req, socket, head): boolean,
 *   close(): void,
 * }} handleUpgrade returns false when the upgrade is not for Wisp at all
 *   (the caller then refuses it some other way).
 */
/*
 * CONNECT packets per client, across all its connections. A page
 * load opens dozens of TCP connections and a heavy page a few
 * hundred in a burst, so the bucket holds 600 and refills 100 per
 * second: far above browsing, far below a script churning CONNECTs
 * (each one costs DNS and socket work) as fast as it can send them.
 * A refused CONNECT earns a throttled close and nothing else; it
 * is not a protocol violation. Off when the connection limiter is
 * off (local mode, tests).
 */
const CONNECT_RATE_LIMIT = Object.freeze({ capacity: 600, refillPerSecond: 100 });

export function createWispGateway({
  limiter,
  trustedProxy = 0,
  trustedProxySources = null,
  allowLocalTargets = false,
  limits = resolveLimits(),
  allowedOrigins = null,
  destinationCidrs = null,
  destinationAccess = null,
  destinationPorts = null,
  clientBytesPerSecond = 0,
}) {
  const connections = new Map(); // client key -> Set<socket>
  let total = 0;
  let closed = false;
  const connectLimiter = limiter ? createRateLimiter(CONNECT_RATE_LIMIT) : null;
  // The per-client byte rate, shared across the client's
  // connections and both directions. Off with the other rate
  // limits (local mode, tests) and when configured to 0.
  const byteRateLimiter = limiter && clientBytesPerSecond > 0
    ? createByteRateLimiter({ bytesPerSecond: clientBytesPerSecond })
    : null;
  /*
   * The aggregate stream, connecting and queued-byte budgets live
   * in the vendored options object the connection code reads
   * (wisp/server/options.js), which is process-wide - as are the
   * DNS cache and the connection counters here in effect, since
   * one process serves one deployment. The configured limits are
   * written into it so a small deployment's aggregate budgets
   * match its connection caps.
   */
  wispOptions.stream_limit_per_client = limits.streamLimitPerClient;
  wispOptions.stream_limit_per_host_per_client = limits.streamLimitPerHostPerClient;
  wispOptions.stream_limit_global = limits.streamLimitGlobal;
  wispOptions.connecting_limit_per_client = limits.connectingLimitPerClient;
  wispOptions.connecting_limit_global = limits.connectingLimitGlobal;
  wispOptions.client_byte_budget = limits.clientByteBudget;
  wispOptions.global_byte_budget = limits.globalByteBudget;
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
    if (totalQueuedBytes > wispOptions.global_byte_budget) {
      globalBudgetPaused = true;
    } else if (
      globalBudgetPaused &&
      totalQueuedBytes <= wispOptions.global_byte_budget * wispOptions.budget_resume_fraction
    ) {
      globalBudgetPaused = false;
      notifyBudgetCleared(null);
    }
    if (mine > wispOptions.client_byte_budget) {
      clientBudgetPaused.set(key, true);
    } else if (
      clientBudgetPaused.get(key) &&
      mine <= wispOptions.client_byte_budget * wispOptions.budget_resume_fraction
    ) {
      clientBudgetPaused.delete(key);
      notifyBudgetCleared(key);
    }
  }

  function streamBudgetFor(key) {
    const listener = { key, notify: () => {} };
    return {
      tryAcquire(hostname) {
        if (totalStreams >= wispOptions.stream_limit_global) return false;
        const mine = streamsByClient.get(key) || 0;
        if (mine >= effectiveCap(
          wispOptions.stream_limit_per_client, totalStreams, wispOptions.stream_limit_global,
        )) return false;
        let hosts = streamsByClientHost.get(key);
        const perHost = hosts?.get(hostname) || 0;
        if (perHost >= wispOptions.stream_limit_per_host_per_client) return false;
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
        if (totalConnecting >= wispOptions.connecting_limit_global) return false;
        const mine = connectingByClient.get(key) || 0;
        if (mine >= effectiveCap(
          wispOptions.connecting_limit_per_client,
          totalConnecting,
          wispOptions.connecting_limit_global,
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
          (queuedBytesByClient.get(key) || 0) + extra > wispOptions.client_byte_budget ||
          totalQueuedBytes + extra > wispOptions.global_byte_budget
        );
      },
      budgetPauseActive() {
        return globalBudgetPaused || clientBudgetPaused.get(key) === true;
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
    const reject = (status, headers = {}) => {
      count(`wisp_upgrade_rejected_${status}`);
      const extra = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('');
      const security = securityHeaderLines().join('\r\n');
      socket.end(
        `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n${security}\r\n${extra}\r\n`,
      );
      // A peer that never reads must not hold the socket open.
      setTimeout(() => socket.destroy(), 1000).unref();
    };
    if (closed) {
      reject(503);
      return true;
    }
    // Operator diagnostic: the forwarding headers and the
    // configured hop count disagree, so client identity is not
    // what the deployment intends (everyone sharing one bucket,
    // or forwarded headers being ignored). Rate-limited, and
    // nothing about the client is logged.
    const chainStatus = forwardedChainStatus(req, trustedProxy, trustedProxySources);
    if (chainStatus !== 'ok') {
      count(`forwarded_chain_${chainStatus.replaceAll('-', '_')}`);
      warnLimited(
        `forwarded-chain-${chainStatus}`,
        `Forwarded headers do not match TRUSTED_PROXY=${trustedProxy} (${chainStatus}); ` +
          'client identity falls back to the connection address. ' +
          'Check the reverse proxy appends X-Forwarded-For/Host/Proto and TRUSTED_PROXY counts its hops.',
      );
    }
    if (!isSameSiteRequest(req, trustedProxy, trustedProxySources) &&
        !isAllowedOrigin(req, allowedOrigins)) {
      reject(403);
      return true;
    }
    if (total >= limits.maxWispConnectionsTotal) {
      reject(503);
      return true;
    }
    const key = clientKey(req, trustedProxy, trustedProxySources);
    const open = connections.get(key);
    if (open && open.size >= effectiveCap(
      limits.maxWispConnectionsPerClient, total, limits.maxWispConnectionsTotal,
    )) {
      reject(429);
      return true;
    }
    if (!isWebSocketUpgrade(req)) {
      reject(400);
      return true;
    }
    if (limiter && !limiter.take(key)) {
      reject(429, { 'Retry-After': String(limiter.retryAfterSeconds(key)) });
      return true;
    }
    count('wisp_upgrade_accepted');
    track(key, socket);
    routeRequest(req, socket, head, {
      allowLocalTargets,
      destinationPolicy: destinationPolicyFor(req),
      destinationCidrs,
      destinationPorts,
      streamBudget: streamBudgetFor(key),
      clientKey: key,
    });
    return true;
  }

  /*
   * Which destination classes this connection may reach. Local
   * mode and tests open every class. Otherwise the operator's
   * per-class settings apply to everyone, and the person on this
   * machine additionally reaches loopback and this host's own
   * addresses - the addresses they could reach directly anyway.
   * Private and link-local addresses around the machine are not
   * opened by being on it: a public instance that happens to run
   * on a home or office machine must not become a way into that
   * LAN for whoever is sitting at it through a browser page, and
   * local mode is the explicit way to ask for that.
   */
  function destinationPolicyFor(req) {
    if (allowLocalTargets) {
      return { loopback: true, private: true, linkLocal: true, carrierGradeNat: true, ownAddress: true };
    }
    const access = destinationAccess ?? {};
    const localUser = isLocalUser(req, trustedProxy);
    return {
      loopback: Boolean(access.loopback) || localUser,
      private: Boolean(access.private),
      linkLocal: Boolean(access.linkLocal),
      // Carrier-grade NAT space is the ISP's internal network;
      // it follows the private setting.
      carrierGradeNat: Boolean(access.private),
      ownAddress: Boolean(access.loopback) || localUser,
    };
  }

  /** Closes every live Wisp connection and releases the limiter's timer. */
  function close() {
    if (closed) return;
    closed = true;
    for (const set of connections.values()) {
      for (const socket of set) socket.destroy();
    }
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
  }

  return { handleUpgrade, close };
}
