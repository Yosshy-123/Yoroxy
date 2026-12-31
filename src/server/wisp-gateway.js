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
 *     A refused upgrade is charged to the refusal bucket
 *     (create-server.js) against the socket's own address -
 *     never an identity the request claims - and a refusal past
 *     that bucket is answered 429 instead of its own status, so
 *     refusal churn is bounded without an accepted upgrade ever
 *     spending or meeting that bucket. The shutdown ('closed')
 *     503 is the exception: it spends nothing, as the plain and
 *     CONNECT drain 503s spend nothing.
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
 * Method and handshake malformedness (request-guard.js
 * webSocketHandshakeRefusal) are judged before all of that -
 * shutdown, the local gate, the origin check and the caps
 * included - so a malformed upgrade's answer does not depend
 * on gateway state; create-server.js judges them first, before
 * the socket's forwarded client is assigned, and the gateway
 * repeats the judgement at its own door.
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
  isAllowedOrigin,
  isLocalUser,
  isSameSiteRequest,
  isSecureRequest,
  parseRequestTarget,
  webSocketHandshakeRefusal,
} from './request-guard.js';
import { createByteRateLimiter, createRateLimiter } from './rate-limit.js';
import { effectiveCap, resolveLimits } from './limits.js';
import { warnLimited } from './log-limit.js';
import { count } from './metrics.js';
import { routeRequest } from './wisp/server/http.js';
import { refuseSocket } from './error-handlers.js';
import { options as wispOptions } from './wisp/server/options.js';
import { WISP_PATH } from './wisp-path.js';

// The path must be exactly /wisp/; a query string is allowed and
// ignored. An absolute-form target routes on its raw path part,
// authority replacing the Host header (request-guard.js); a
// malformed one is not the Wisp path (the caller refuses it as
// the malformed request it is).
function isWispPath(req) {
  const parsed = parseRequestTarget(req.url);
  return parsed !== null && parsed.target.split('?')[0] === WISP_PATH;
}

/**
 * @param {object} deps
 *   `limiter` is null when rate limiting is off (local mode, tests);
 *   `chargeRefusal(socket)` spends one token of the caller's
 *   refusal bucket, shared with every other answered refusal
 *   that never reaches admission: null when the refusal may
 *   answer with its own status, else the Retry-After seconds
 *   for the 429 that answers instead (create-server.js).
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
 *   streamBudgetFor(key): object,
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
 * pauses behind a pacing slot shared by every connection of the
 * client (reserveConnectPace below), so refusal replies leave at
 * the refill rate in aggregate rather than at that rate per
 * connection, which multiplied it by the connection count; a
 * connection that disconnects instead of waiting its slot out
 * leaves no debt behind for the ones that stay.
 * Off when the connection limiter is off (local mode, tests).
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
  chargeRefusal = null,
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
  // CONNECT refusal pacing, shared per client key across its
  // connections (reserveConnectPace in streamBudgetFor):
  // key -> { next, refs }, next being the monotonic time the
  // client's next pacing slot opens. refs counts the live
  // budgets holding the entry, so the map holds only clients
  // with a live connection and cannot grow with every key
  // that ever refused; a client that disconnects entirely
  // and reconnects starts pacing afresh, which the connection
  // rate and the still-empty CONNECT bucket price.
  const connectPaceByClient = new Map();

  function notifyBudgetCleared(key) {
    for (const listener of budgetListeners) {
      if (key === null || listener.key === key) listener.notify();
    }
  }

  function adjustQueuedBytes(key, delta) {
    // After close() zeroed the totals, the releases the graceful
    // closes cause must not subtract a second time and drive the
    // gauge negative (close below). The budget stays shut from
    // then on - no new unit, no headroom, pause held - so the
    // zeroed totals are never spent again while the existing
    // connections are still cleaning up.
    if (closed) return;
    totalQueuedBytes += delta;
    const mine = (queuedBytesByClient.get(key) || 0) + delta;
    if (mine === 0) queuedBytesByClient.delete(key);
    else queuedBytesByClient.set(key, mine);
    // Both latches are judged and set before either is
    // notified: a notified connection resumes reading at
    // once, and the bytes that read pulls in adjust these
    // totals reentrantly, inside the notify. Judging the
    // client latch after the global notify, on the `mine`
    // from before it, overwrote the latch that reentrant
    // adjustment had just set - clearing a client pause its
    // resumed reading had already re-earned. With the
    // latches set first, the reentrant adjustment judges
    // them on the totals it actually produced, and this
    // call has nothing left to overwrite when it returns.
    let cleared = null; // notify key: null = every client
    let notify = false;
    if (totalQueuedBytes > limits.globalByteBudget) {
      globalBudgetPaused = true;
    } else if (
      globalBudgetPaused &&
      totalQueuedBytes <= limits.globalByteBudget * wispOptions.budget_resume_fraction
    ) {
      globalBudgetPaused = false;
      notify = true;
    }
    if (mine > limits.clientByteBudget) {
      clientBudgetPaused.set(key, true);
    } else if (
      clientBudgetPaused.get(key) &&
      mine <= limits.clientByteBudget * wispOptions.budget_resume_fraction
    ) {
      clientBudgetPaused.delete(key);
      if (!notify) cleared = key;
      notify = true;
    }
    if (notify) notifyBudgetCleared(cleared);
  }

  function streamBudgetFor(key) {
    const listener = { key, notify: () => {} };
    // This budget's share of the client's pacing entry
    // (connectPaceByClient above), held only while pacing can
    // happen at all: with the bucket off takeConnect never
    // refuses and no slot is ever reserved.
    let pace = null;
    if (connectLimiter !== null) {
      pace = connectPaceByClient.get(key);
      if (!pace) {
        pace = { next: 0, refs: 0 };
        connectPaceByClient.set(key, pace);
      }
      pace.refs += 1;
    }
    return {
      tryAcquire(hostname) {
        if (closed) return false;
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
        if (closed) return false;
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
        if (closed) return false;
        return connectLimiter === null || connectLimiter.take(key);
      },
      // Reserves this client's next CONNECT-refusal pacing
      // slot and returns how long routing on this connection
      // pauses before its next packet (connection.js): one
      // refill interval for a lone refusal, as before, and
      // one interval more for each refusal another connection
      // of the same client has already reserved a slot for.
      // The slots are virtual - reserving one only advances
      // the client's next-open time - so concurrent refusers
      // queue behind each other in reservation order and the
      // aggregate refusal rate is the refill rate, where a
      // fixed per-connection pause multiplied it by the
      // connection count (measured at roughly 670 replies a
      // second over eight connections against a 100/s refill).
      // Outstanding reservations are bounded by the client's
      // live connections, each of which waits its slot out
      // before it can reserve another - but only if the debt
      // a departed connection leaves behind is forgiven: a
      // connection that reserves and disconnects at once,
      // beside a keeper connection holding the entry open,
      // otherwise stacks one interval per churned connection
      // onto pace.next without limit, and the keeper's next
      // refusal waits the whole stack (measured at two
      // seconds after two hundred churned reservations, with
      // one live connection left). The slot is therefore
      // capped at one interval per live budget, this one
      // included: no wait exceeds refs intervals, however
      // the debt was accrued. The cost is that churn can
      // earn refusal replies faster than the refill rate -
      // each churned connection's slot is capped instead of
      // queued behind its predecessors' - priced by the
      // connection admission that churn itself spends, where
      // the uncapped queue priced a live connection's
      // routing pause by connections that no longer exist.
      // A further cost is that a refused connection's queued
      // packets - DATA for its live streams included - wait
      // the shared queue's length, not one interval, while
      // other connections of the client are also being
      // refused; a connection that is not refused never
      // waits. 0 when the bucket is off and takeConnect
      // never refuses. Monotonic time, as the buckets use
      // (rate-limit.js): a wall-clock step must not open
      // every slot at once or freeze them.
      reserveConnectPace() {
        if (closed || pace === null) return 0;
        const intervalMs = 1000 / CONNECT_RATE_LIMIT.refillPerSecond;
        const now = performance.now();
        const slot = Math.min(
          Math.max(now, pace.next),
          now + (pace.refs - 1) * intervalMs,
        );
        pace.next = slot + intervalMs;
        return slot - now + intervalMs;
      },
      // Milliseconds this stream should pause before moving
      // `bytes` more, under the client's byte rate; 0 when the
      // rate is off or the client is within it.
      waitBytes(bytes) {
        if (closed) return 0;
        return byteRateLimiter === null ? 0 : byteRateLimiter.waitMs(key, bytes);
      },
      // Discarded bytes nobody waits out: charged only down
      // to one burst of debt (rate-limit.js chargeDiscarded),
      // so churn cannot stack future debt past the byte rate.
      chargeDiscardedBytes(bytes) {
        if (closed || byteRateLimiter === null) return;
        byteRateLimiter.chargeDiscarded(key, bytes);
      },
      adjustBytes(delta) {
        adjustQueuedBytes(key, delta);
      },
      overBytes(extra = 0) {
        return closed ||
          (queuedBytesByClient.get(key) || 0) + extra > limits.clientByteBudget ||
          totalQueuedBytes + extra > limits.globalByteBudget;
      },
      budgetPauseActive() {
        return closed || globalBudgetPaused || clientBudgetPaused.get(key) === true;
      },
      // Bytes this client's connections may still add to the
      // counted total before a budget is crossed, the tighter
      // of the client's and the overall budget (connection.js
      // budget_headroom).
      byteHeadroom() {
        if (closed) return 0;
        return Math.min(
          limits.clientByteBudget - (queuedBytesByClient.get(key) || 0),
          limits.globalByteBudget - totalQueuedBytes,
        );
      },
      // An upstream socket is waiting for headroom: reading
      // stopped at a budget instead of crossing it, so the
      // hysteresis latch of each level that bound the
      // headroom - its remainder at or under it, ties
      // included - is armed while that level's total is
      // still above the resume fraction, and the drain back
      // under it notifies the waiting connections
      // (connection.js note_budget_waiting). A level with
      // remainder to spare does not arm: its budget never
      // bound the read, and pausing for it would stall
      // reads until it drains to its fraction.
      markBudgetWaiting(headroom) {
        if (closed) return;
        const clientBytes = queuedBytesByClient.get(key) || 0;
        if (limits.clientByteBudget - clientBytes <= headroom &&
            clientBytes >
              limits.clientByteBudget * wispOptions.budget_resume_fraction) {
          clientBudgetPaused.set(key, true);
        }
        if (limits.globalByteBudget - totalQueuedBytes <= headroom &&
            totalQueuedBytes >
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
        if (pace !== null) {
          pace.refs -= 1;
          if (pace.refs <= 0 && connectPaceByClient.get(key) === pace) {
            connectPaceByClient.delete(key);
          }
          pace = null;
        }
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
      // Every answered refusal spends one refusal-bucket token
      // for the socket's own address (a forwarded identity a
      // malformed or cross-site request claims is never
      // charged, create-server.js), except the shutdown
      // ('closed') 503, which spends nothing like the plain
      // and CONNECT drain 503s.
      // Past the bucket the answer is a 429 with Retry-After
      // instead of the refusal's own status, counted as that
      // cause: the churn is bounded, and an accepted upgrade
      // neither spends nor meets this bucket, so sharing the
      // socket address - shared NAT, or the proxy every visitor
      // arrives through - can mask a refusal's status but
      // cannot refuse a well-formed upgrade.
      const retryAfter = chargeRefusal && !(status === 503 && reason === 'closed')
        ? chargeRefusal(socket)
        : null;
      if (retryAfter !== null) {
        status = 429;
        headers = { 'Retry-After': String(retryAfter) };
        reason = 'refusal_rate';
      }
      count(`wisp_upgrade_rejected_${status}`);
      // A refusal status can have unlike causes - a 403 is
      // the local gate or the origin check, a 503 shutdown or
      // the total connection cap, a 429 the per-client cap,
      // the connection rate or the refusal bucket - and the
      // status counter alone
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
      refuseSocket(socket, status, headers, {
        secure: isSecureRequest(req, trustedProxy, trustedProxySources),
      });
    };
    // Method and handshake first (request-guard.js): a
    // malformed upgrade is refused as what it is, whatever the
    // gateway's state - draining, local mode, a foreign origin
    // or a full cap does not rename it - and the forwarded-
    // chain diagnostic below never runs for one. The caller
    // has usually judged this already, before assigning the
    // socket's forwarded client (create-server.js); repeating
    // it keeps this door's order its own.
    const handshakeRefusal = webSocketHandshakeRefusal(req);
    if (handshakeRefusal) {
      reject(handshakeRefusal.status, handshakeRefusal.headers);
      return 'rejected';
    }
    if (closed) {
      reject(503, {}, 'closed');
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
    // it does. This runs only for a well-formed Wisp upgrade
    // past the local gate: plain HTTP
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
    if (limiter && !limiter.take(key)) {
      reject(429, { 'Retry-After': String(limiter.retryAfterSeconds(key)) }, 'rate');
      return 'rejected';
    }
    count('wisp_upgrade_accepted');
    track(key, socket);
    const streamBudget = streamBudgetFor(key);
    try {
      routeRequest(req, socket, head, {
        allowLocalTargets,
        destinationPolicy: destinationPolicyFor(req, sameSite),
        destinationCidrs,
        destinationPorts,
        streamBudget,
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
    } catch (err) {
      // No connection took ownership of the budget, so its
      // pacing share is handed back here instead of standing
      // until the gateway closes.
      streamBudget.dispose();
      throw err;
    }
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
   * and this host's own addresses in classes already open -
   * loopback itself and ordinary unicast, not an own private,
   * carrier-grade NAT or link-local address, whose class
   * stays shut (filter.js allowed_addresses: an own address
   * needs its class and the ownAddress class both open) -
   * when the connection is same-site.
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
   * tell shutdown from a dropped connection; one closer throwing
   * is logged and does not stop the rest - that socket is left
   * to the grace destroy below, like a peer that never answers.
   * A socket whose peer does not answer within
   * SHUTDOWN_CLOSE_GRACE_MS - including one whose
   * WebSocket handshake never completed, so no closer ever
   * registered - is destroyed then. The returned promise
   * resolves when every socket has closed or the grace has run
   * out, whichever comes first; calling close again returns the
   * same promise. Admission stops at once (closed, above), and
   * the budget totals are zeroed here: the close events the
   * graceful closes cause must not subtract a second time
   * (track's forget checks closed). Zeroing alone would hand
   * the whole budget back while those connections are still
   * cleaning up - a connect walk still running could take a
   * fresh connecting unit, upstream reads would see a full
   * byte headroom again, and an old stream's release would
   * then subtract from a unit taken after the zeroing - so
   * closed also shuts the budget itself (streamBudgetFor):
   * no new stream or connecting unit, no byte headroom, the
   * pause held, no CONNECT token, pacing slot or byte-rate
   * debt taken on a budget that outlives the close. Releases after that subtract from totals
   * already at zero and stay there.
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
    connectPaceByClient.clear();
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
          try {
            closers.get(socket)?.();
          } catch (err) {
            warnLimited('gateway-close', 'Graceful Wisp close failed:', err.code || err.name);
          }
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

  // streamBudgetFor is the budget handleUpgrade hands each
  // connection; it is returned as well so tests can drive a
  // budget through shutdown directly, where staging the same
  // window through live connections is a race with their
  // cleanup.
  return { handleUpgrade, gauges, close, streamBudgetFor };
}
