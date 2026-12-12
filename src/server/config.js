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
 *   HOST           address to listen on (default: every interface). An IP
 *                  address, or a host name the resolver maps to one; a
 *                  name is resolved once at listen time, so what it binds
 *                  depends on the machine's resolver configuration.
 *
 * Local mode is passed as an argument by the entry point
 * (readConfig(env, { local: true }), see start.js). In local mode HOST
 * defaults to 127.0.0.1 and must be a loopback address when set,
 * proxied connections may reach loopback / private addresses, and
 * there is no rate limit.
 *
 * An invalid value throws; start.js reports it and exits.
 */
import { isLoopbackAddress } from './ip-address.js';

const DEFAULT_PORT = 8080;
const MAX_PROXY_HOPS = 10;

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
  return {
    port: env.PORT === undefined ? DEFAULT_PORT : integerIn('PORT', env.PORT, 0, 65535),
    trustedProxy,
    host,
    local,
  };
}
