/*
 * Who is calling /wisp/ (SEC-05).
 *
 * Wisp is an open relay by design, so a page on any other website could
 * otherwise use a visitor's browser to reach arbitrary hosts through this
 * server. Three cheap checks, applied before Wisp sees the upgrade:
 *
 *   clientKey(req)         the address rate limits are counted against
 *   isSameSiteRequest(req) rejects browser requests made from another origin
 *   isLocalUser(req)       the person using the proxy is on this machine
 *
 * The first two do not stop a non-browser client, which can send any headers
 * it likes. isLocalUser decides who may use the proxy to reach this machine's
 * own addresses (see wisp-gateway.js).
 *
 * Address spellings are normalized (ip-address.js) before any comparison:
 * 127.000.0.1, 0177.0.0.1, ::ffff:0:7f00:1 and 0:0:0:0:0:0:0:1 are the
 * same identities as their canonical forms, for rate limits and for the
 * loopback decision alike.
 */
import { isLoopbackAddress, normalizeIp, normalizeIpExact } from './ip-address.js';


/*
 * trustedProxy = number of reverse proxies in front of this server (0: none).
 * Only then is X-Forwarded-For read, and only the entry the outermost
 * trusted proxy appended: entries further left are client-controlled.
 */
export function clientIp(req, trustedProxy = 0) {
  const socketIp = req.socket && req.socket.remoteAddress;
  if (trustedProxy > 0) {
    const header = req.headers['x-forwarded-for'];
    if (typeof header === 'string') {
      const chain = header.split(',').map((s) => s.trim()).filter(Boolean);
      if (chain.length >= trustedProxy) return chain[chain.length - trustedProxy];
    }
  }
  return socketIp;
}

export function clientKey(req, trustedProxy = 0) {
  return normalizeIp(clientIp(req, trustedProxy));
}

function expectedHost(req, trustedProxy) {
  if (trustedProxy > 0) {
    const forwarded = req.headers['x-forwarded-host'];
    if (typeof forwarded === 'string' && forwarded) {
      // The first entry is the host the outermost trusted proxy
      // received the request for; proxies that append their own
      // view of the host add it to the right. (X-Forwarded-For is
      // the opposite shape: each proxy appends the address it saw,
      // so the trusted entry is counted from the right there.)
      const chain = forwarded.split(',').map((s) => s.trim()).filter(Boolean);
      if (chain.length > 0) return chain[0];
    }
  }
  const host = req.headers.host;
  return typeof host === 'string' ? host : '';
}

/*
 * Splits a Host header value into hostname and port (null when absent).
 * Returns null for a value that cannot be a host at all.
 */
function splitHost(value) {
  const text = String(value).trim().toLowerCase();
  if (text === '' || /[\s/@]/.test(text)) return null;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketed) return { hostname: bracketed[1], port: bracketed[2] ? Number(bracketed[2]) : null };
  const colon = text.lastIndexOf(':');
  if (colon !== -1) {
    const port = text.slice(colon + 1);
    if (!/^\d+$/.test(port)) return null;
    return { hostname: text.slice(0, colon), port: Number(port) };
  }
  return { hostname: text, port: null };
}

const DEFAULT_PORTS = { 'http:': 80, 'https:': 443, 'ws:': 80, 'wss:': 443 };

/*
 * The origin this request was made to, as "scheme://host[:port]", or
 * null when the host cannot be spelled safely. The page CSP names this
 * origin explicitly next to 'self' (pages/csp.js): in Firefox the
 * shell document the launcher writes into an about:blank window does
 * not match its own origin against 'self', so same-origin frames and
 * styles are refused there without the explicit spelling.
 *
 * The host comes from the same place isSameSiteRequest trusts (the
 * forwarded host only behind a trusted proxy) and is rebuilt from
 * validated parts, never copied raw: a Host header is client input,
 * and nothing of it may reach a response header unexamined. Naming
 * the requested host grants nothing 'self' would not - a spoofed Host
 * only changes the policy in the response to that same request.
 */
export function requestOrigin(req, trustedProxy = 0) {
  const parts = splitHost(expectedHost(req, trustedProxy));
  if (!parts) return null;
  const { hostname, port } = parts;
  if (port !== null && (port < 1 || port > 65535)) return null;
  const isIpv6 = hostname.includes(':');
  const name = hostname.replace(/\.$/, '');
  const valid = isIpv6
    ? /^[0-9a-f:.]+$/.test(name)
    : /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(name);
  if (!valid) return null;
  let scheme = 'http';
  if (req.socket && req.socket.encrypted) {
    scheme = 'https';
  } else if (trustedProxy > 0) {
    const proto = req.headers['x-forwarded-proto'];
    if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
      scheme = 'https';
    }
  }
  const host = isIpv6 ? `[${name}]` : name;
  return `${scheme}://${host}${port === null ? '' : `:${port}`}`;
}

/*
 * True unless a browser says the request comes from another site:
 *   - Sec-Fetch-Site: cross-site, or
 *   - an Origin whose host differs from the host being requested (this
 *     includes the opaque origin "null").
 * A request without Origin is allowed: same-origin GETs do not send one.
 *
 * Host comparison is by hostname and effective port: an Origin of
 * https://example.com and a Host of example.com:443 are the same host,
 * as are http://example.com and example.com. The scheme itself is not
 * compared - behind a TLS-terminating proxy the Origin scheme is https
 * while this server sees plain HTTP - but a non-web scheme is refused.
 * Hostnames compare after trailing-dot removal; address spellings
 * compare after normalization, so [0:0:0:0:0:0:0:1] matches [::1].
 */
export function isSameSiteRequest(req, trustedProxy = 0) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const defaultPort = DEFAULT_PORTS[url.protocol];
  if (defaultPort === undefined) return false;
  const expected = splitHost(expectedHost(req, trustedProxy));
  if (!expected) return false;
  const originPort = url.port === '' ? defaultPort : Number(url.port);
  const expectedPort = expected.port === null ? defaultPort : expected.port;
  if (originPort !== expectedPort) return false;
  const originName = url.hostname.replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
  const expectedName = expected.hostname.replace(/\.$/, '');
  if (originName === expectedName) return true;
  // Same address, different spelling (mapped / expanded / leading
  // zeros), compared exactly: a neighbouring address in the same
  // IPv6 /64 is a different host.
  return normalizeIpExact(originName) === normalizeIpExact(expectedName) &&
    (isLoopbackAddress(originName) || originName.includes(':') || /^\d/.test(originName));
}

const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded', 'x-real-ip'];

/*
 * True when the person using the proxy is on the machine it runs on: the
 * connection comes from a loopback address, to a loopback host name, and no
 * reverse proxy sits in between. Such a person could reach this machine's
 * addresses anyway, so letting the proxy do it for them gives nothing away.
 *
 * Any sign of a reverse proxy makes the answer no: TRUSTED_PROXY is set, or
 * the request carries a forwarding header, or the Host is not a loopback
 * name. A proxy on the same machine otherwise makes every visitor look like
 * a loopback client, which is what TRUSTED_PROXY (see config.js) is for.
 * Loopback is judged on the normalized address, so alternate spellings
 * (0177.0.0.1, [0:0:0:0:0:0:0:1], localhost.) count the same as the
 * canonical forms - and only those.
 */
export function isLocalUser(req, trustedProxy = 0) {
  if (trustedProxy > 0) return false;
  if (FORWARDING_HEADERS.some((name) => req.headers[name] !== undefined)) return false;
  const host = req.headers.host;
  if (typeof host !== 'string') return false;
  const split = splitHost(host);
  if (!split) return false;
  const name = split.hostname.replace(/\.$/, '');
  if (name !== 'localhost' && !isLoopbackAddress(name)) return false;
  const address = req.socket && req.socket.remoteAddress;
  return typeof address === 'string' && isLoopbackAddress(address);
}
