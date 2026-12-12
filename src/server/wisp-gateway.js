/*
 * The door to Wisp (/wisp/): decides which WebSocket upgrades reach it, and
 * hands them over. Only this file knows the admission rules for Wisp
 * traffic.
 *
 *   - the upgrade must come from a page of this same site
 *     (request-guard.js);
 *   - the client must be within its rate limit (rate-limit.js), charged
 *     once per connection: one Wisp connection carries every proxied
 *     request of a shell, so connections are also capped per client
 *     (MAX_CONNECTIONS_PER_CLIENT) instead of charging per request.
 *
 * Who may reach this machine's own addresses through the proxy is decided
 * here, per connection: the person on this machine (isLocalUser), or
 * everyone when allowLocalTargets is set (local mode and tests). Everyone
 * else is held back by the SSRF guard in wisp/server/filter.js, which
 * refuses loopback, private and other non-public destination addresses.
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
import { clientKey, isLocalUser, isSameSiteRequest } from './request-guard.js';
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
 * Simultaneous Wisp connections allowed per client key. One shell holds
 * one connection; a handful covers several shells and reconnects while
 * still bounding what one client can hold open.
 */
export const MAX_CONNECTIONS_PER_CLIENT = 8;

/*
 * Simultaneous Wisp connections across all clients. Each one can hold
 * hundreds of streams, so the total is bounded well below what the
 * process could otherwise be made to hold.
 */
export const MAX_CONNECTIONS_TOTAL = 512;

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
 * @param {{ limiter: object|null, trustedProxy?: number,
 *           allowLocalTargets?: boolean }} deps
 *   `limiter` is null when rate limiting is off (local mode, tests).
 *   `allowLocalTargets` lets every connection reach loopback / private
 *   destinations; off, only the person on this machine may.
 * @returns {{
 *   handleUpgrade(req, socket, head): boolean,
 *   close(): void,
 * }} handleUpgrade returns false when the upgrade is not for Wisp at all
 *   (the caller then refuses it some other way).
 */
export function createWispGateway({ limiter, trustedProxy = 0, allowLocalTargets = false }) {
  const connections = new Map(); // client key -> Set<socket>
  let total = 0;
  let closed = false;
  // Aggregate stream budgets, shared by every connection this gateway
  // admits: per-connection limits alone let a client with the maximum
  // connections multiply them, and many clients multiply that again.
  let totalStreams = 0;
  const streamsByClient = new Map(); // client key -> open streams

  function streamBudgetFor(key) {
    return {
      tryAcquire() {
        if (totalStreams >= wispOptions.stream_limit_global) return false;
        const mine = streamsByClient.get(key) || 0;
        if (mine >= wispOptions.stream_limit_per_client) return false;
        totalStreams += 1;
        streamsByClient.set(key, mine + 1);
        return true;
      },
      release() {
        totalStreams = Math.max(0, totalStreams - 1);
        const mine = (streamsByClient.get(key) || 1) - 1;
        if (mine <= 0) streamsByClient.delete(key);
        else streamsByClient.set(key, mine);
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
    socket.once('close', forget);
    socket.once('error', forget);
  }

  function handleUpgrade(req, socket, head) {
    if (!isWispPath(req)) return false;
    const reject = (status, headers = {}) => {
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
    if (!isSameSiteRequest(req, trustedProxy)) {
      reject(403);
      return true;
    }
    if (total >= MAX_CONNECTIONS_TOTAL) {
      reject(503);
      return true;
    }
    const key = clientKey(req, trustedProxy);
    const open = connections.get(key);
    if (open && open.size >= MAX_CONNECTIONS_PER_CLIENT) {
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
    const allowLocal = allowLocalTargets || isLocalUser(req, trustedProxy);
    track(key, socket);
    routeRequest(req, socket, head, {
      allowPrivateIps: allowLocal,
      allowLoopbackIps: allowLocal,
      streamBudget: streamBudgetFor(key),
    });
    return true;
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
    if (limiter) limiter.dispose();
  }

  return { handleUpgrade, close };
}
