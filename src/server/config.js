/*
 * Process configuration: the only place environment variables are read, and
 * validated. Everything else receives plain values.
 *
 *   PORT           0-65535 (default 8080). 0 lets the OS pick a free port.
 *   TRUSTED_PROXY  how many reverse proxies sit in front of the server
 *                  (default 0 = none). Only when it is set are
 *                  X-Forwarded-For, X-Forwarded-Host and
 *                  X-Forwarded-Proto believed, each counted by hops:
 *                  every proxy in the chain must append its own entry
 *                  to all three (the host and scheme it received the
 *                  request with, port included in the host when it is
 *                  not the scheme's default), and the value adopted
 *                  is the leftmost of the rightmost TRUSTED_PROXY
 *                  entries. A chain shorter than the hop count is not
 *                  believed at all. Forwarded and X-Forwarded-Port
 *                  are never read, so a proxy that sets only those
 *                  does not satisfy this. Behind a proxy without it,
 *                  every visitor shares the proxy's address and one
 *                  rate-limit bucket; with it set but no proxy
 *                  actually there, clients could pick their own
 *                  address.
 *   TRUSTED_PROXY_SOURCES
 *                  comma-separated CIDR ranges the connection must
 *                  come from for TRUSTED_PROXY to apply (default:
 *                  any source). Set it to the reverse proxies'
 *                  addresses so a client that reaches the server
 *                  directly, bypassing the proxy, cannot present
 *                  forwarded headers of its own. Only meaningful
 *                  with TRUSTED_PROXY set.
 *   HOST           address to listen on (default: every interface). An IP
 *                  address, or a host name the resolver maps to one; a
 *                  name is resolved once at listen time, so what it binds
 *                  depends on the machine's resolver configuration.
 *   LIMIT_PROFILE  standard (default) or small: the resource limits
 *                  of limits.js, scaled for a small machine.
 *   MAX_WISP_CONNECTIONS_PER_CLIENT / MAX_WISP_CONNECTIONS_TOTAL
 *                  individual overrides of the profile's Wisp
 *                  connection caps.
 *   MAX_CLIENT_BYTES_PER_SECOND
 *                  proxied bytes per second per client, both
 *                  directions together (default 104857600, 0 = no
 *                  byte-rate limit). A burst of two seconds' worth
 *                  is allowed before the rate binds.
 *   ALLOWED_ORIGINS
 *                  comma-separated origins (scheme://host[:port])
 *                  whose pages may open Wisp connections in
 *                  addition to this site's own pages. Same-site
 *                  requests are always allowed; this only widens
 *                  the browser check for embedding, and does not
 *                  affect non-browser clients.
 *   ALLOWED_DESTINATION_CIDRS
 *                  comma-separated CIDR ranges; when set, a
 *                  destination address must lie in one of them.
 *                  This narrows where the proxy may connect, it
 *                  never widens it: the range rules below and the
 *                  cloud metadata addresses apply regardless.
 *   ALLOW_PRIVATE_DESTINATIONS / ALLOW_LINK_LOCAL_DESTINATIONS /
 *   ALLOW_LOOPBACK_DESTINATIONS
 *                  1 lets every client reach that class of
 *                  destination address (default 0). The classes
 *                  are separate so an intranet deployment can open
 *                  private addresses without opening loopback.
 *                  Cloud metadata addresses are refused whatever
 *                  these say. In local mode all three are on.
 *   ALLOWED_DESTINATION_PORTS / BLOCKED_DESTINATION_PORTS
 *                  comma-separated ports. When the allow list is
 *                  set, only those destination ports are proxied.
 *                  The block list adds to the built-in blocked
 *                  ports (filter.js); it cannot unblock them.
 *   METRICS_LOG_INTERVAL_SECONDS
 *                  log a counters snapshot (metrics.js) on this
 *                  interval; 0 (default) logs none.
 *
 * Local mode is passed as an argument by the entry point
 * (readConfig(env, { local: true }), see start.js). In local mode HOST
 * defaults to 127.0.0.1 and must be a loopback address when set,
 * proxied connections may reach loopback / private addresses, and
 * there is no rate limit.
 *
 * An invalid value throws; start.js reports it and exits.
 */
import { isLoopbackAddress, parseCidr } from './ip-address.js';
import { resolveLimits } from './limits.js';

const DEFAULT_PORT = 8080;
const MAX_PROXY_HOPS = 10;
const DEFAULT_CLIENT_BYTES_PER_SECOND = 100 * 1024 * 1024;

function integerIn(name, value, min, max) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max} (got ${JSON.stringify(value)})`);
  }
  return Number(value);
}

function hostName(name, value) {
  if (!/^\S+$/.test(value)) {
    throw new Error(`${name} must be a host name or address without spaces (got ${JSON.stringify(value)})`);
  }
  return value;
}

function flag(name, value) {
  if (value === undefined) return false;
  if (value !== '0' && value !== '1') {
    throw new Error(`${name} must be 0 or 1 (got ${JSON.stringify(value)})`);
  }
  return value === '1';
}

function list(name, value) {
  if (value === undefined) return null;
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.some((entry) => entry === '')) {
    throw new Error(`${name} must be a comma-separated list without empty entries (got ${JSON.stringify(value)})`);
  }
  return entries;
}

function cidrList(name, value) {
  const entries = list(name, value);
  if (entries === null) return null;
  return entries.map((entry) => {
    const cidr = parseCidr(entry);
    if (!cidr) throw new Error(`${name} entry is not a CIDR range: ${JSON.stringify(entry)}`);
    return cidr;
  });
}

function portList(name, value) {
  const entries = list(name, value);
  if (entries === null) return null;
  return entries.map((entry) => integerIn(name, entry, 1, 65535));
}

function originList(name, value) {
  const entries = list(name, value);
  if (entries === null) return null;
  return entries.map((entry) => {
    let url;
    try {
      url = new URL(entry);
    } catch {
      throw new Error(`${name} entry is not an origin: ${JSON.stringify(entry)}`);
    }
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ||
        url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash) {
      throw new Error(`${name} entry must be scheme://host[:port] with no path: ${JSON.stringify(entry)}`);
    }
    // The URL parser's spelling, which is also how a browser
    // spells the Origin header for the same site.
    return url.origin;
  });
}

/*
 * Loopback spellings accepted for HOST in local mode: any 127.0.0.0/8
 * address and ::1 in any spelling (see ip-address.js), and the name
 * localhost with an optional trailing dot. A name is accepted as the
 * name itself; Node resolves it at listen time, and on a machine whose
 * resolver maps localhost elsewhere the bind follows the resolver - the
 * numeric forms do not have that dependence.
 */
function isLoopbackHost(host) {
  if (host.toLowerCase().replace(/\.$/, '') === 'localhost') return true;
  return isLoopbackAddress(host);
}

export function readConfig(env, { local = false } = {}) {
  const rawHost = env.HOST === undefined ? (local ? '127.0.0.1' : undefined) : hostName('HOST', env.HOST);
  // Brackets are URL spelling; listen() wants the bare address.
  const host = rawHost === undefined ? undefined : rawHost.replace(/^\[(.*)\]$/, '$1');
  // Local mode lets every proxied connection reach this machine's own
  // addresses; bound to a network interface it would hand that to the
  // whole network, so refuse to start.
  if (local && !isLoopbackHost(host)) {
    throw new Error(`HOST must be a loopback address in local mode (got ${JSON.stringify(host)})`);
  }
  const trustedProxy = env.TRUSTED_PROXY === undefined ? 0 : integerIn('TRUSTED_PROXY', env.TRUSTED_PROXY, 0, MAX_PROXY_HOPS);
  // Local mode trusts whoever connects with this machine's own
  // addresses; a reverse proxy in front would make every visitor
  // that person. The combination is a configuration error, not a
  // mode.
  if (local && trustedProxy > 0) {
    throw new Error('TRUSTED_PROXY must not be set in local mode');
  }
  const trustedProxySources = cidrList('TRUSTED_PROXY_SOURCES', env.TRUSTED_PROXY_SOURCES);
  if (trustedProxySources && trustedProxy === 0) {
    throw new Error('TRUSTED_PROXY_SOURCES has no effect without TRUSTED_PROXY');
  }

  const overrides = {};
  if (env.MAX_WISP_CONNECTIONS_PER_CLIENT !== undefined) {
    overrides.maxWispConnectionsPerClient =
      integerIn('MAX_WISP_CONNECTIONS_PER_CLIENT', env.MAX_WISP_CONNECTIONS_PER_CLIENT, 1, 4096);
  }
  if (env.MAX_WISP_CONNECTIONS_TOTAL !== undefined) {
    overrides.maxWispConnectionsTotal =
      integerIn('MAX_WISP_CONNECTIONS_TOTAL', env.MAX_WISP_CONNECTIONS_TOTAL, 1, 65536);
  }
  let limits;
  try {
    limits = resolveLimits(env.LIMIT_PROFILE ?? 'standard', overrides);
  } catch (err) {
    throw new Error(`LIMIT_PROFILE: ${err.message}`);
  }

  return {
    port: env.PORT === undefined ? DEFAULT_PORT : integerIn('PORT', env.PORT, 0, 65535),
    trustedProxy,
    trustedProxySources,
    host,
    local,
    limits,
    clientBytesPerSecond: env.MAX_CLIENT_BYTES_PER_SECOND === undefined
      ? DEFAULT_CLIENT_BYTES_PER_SECOND
      : integerIn('MAX_CLIENT_BYTES_PER_SECOND', env.MAX_CLIENT_BYTES_PER_SECOND, 0, 1024 * 1024 * 1024),
    allowedOrigins: originList('ALLOWED_ORIGINS', env.ALLOWED_ORIGINS),
    destinationCidrs: cidrList('ALLOWED_DESTINATION_CIDRS', env.ALLOWED_DESTINATION_CIDRS),
    destinationAccess: {
      private: flag('ALLOW_PRIVATE_DESTINATIONS', env.ALLOW_PRIVATE_DESTINATIONS),
      linkLocal: flag('ALLOW_LINK_LOCAL_DESTINATIONS', env.ALLOW_LINK_LOCAL_DESTINATIONS),
      loopback: flag('ALLOW_LOOPBACK_DESTINATIONS', env.ALLOW_LOOPBACK_DESTINATIONS),
    },
    destinationPorts: {
      allowed: portList('ALLOWED_DESTINATION_PORTS', env.ALLOWED_DESTINATION_PORTS),
      blocked: portList('BLOCKED_DESTINATION_PORTS', env.BLOCKED_DESTINATION_PORTS),
    },
    metricsLogIntervalSeconds: env.METRICS_LOG_INTERVAL_SECONDS === undefined
      ? 0
      : integerIn('METRICS_LOG_INTERVAL_SECONDS', env.METRICS_LOG_INTERVAL_SECONDS, 0, 86400),
  };
}
