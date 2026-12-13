/*
 * Who is calling /wisp/.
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
import net from 'node:net';
import { domainToASCII } from 'node:url';
import { ipInAnyCidr, isIpAddress, isLoopbackAddress, normalizeIp, normalizeIpExact } from './ip-address.js';


/*
 * trustedProxy = number of reverse proxies in front of this server
 * (0: none). Only then are the X-Forwarded-* headers read, and the
 * hop count applies to every one of them the same way: each trusted
 * proxy appends its own entry, so the rightmost trustedProxy entries
 * are the trusted segment and the leftmost of those is the value the
 * outermost trusted proxy saw. Entries further left are
 * client-controlled and ignored. A chain shorter than the hop count
 * - or with an empty entry, which no appending proxy produces - is
 * not believed at all (fail-closed): the deployment does not match
 * the configuration, and guessing which entry to trust would let a
 * client that reached the server directly pick the value. The
 * proxies must append to X-Forwarded-For, X-Forwarded-Host and
 * X-Forwarded-Proto; Forwarded and X-Forwarded-Port are never read
 * (see config.js).
 */
function trustedChainValue(header, trustedProxy) {
  if (trustedProxy <= 0 || typeof header !== 'string') return null;
  const chain = header.split(',').map((entry) => entry.trim());
  if (chain.length < trustedProxy || chain.some((entry) => entry === '')) return null;
  return chain[chain.length - trustedProxy];
}

/*
 * Whether the forwarded headers may be believed for this request:
 * a hop count is configured, and - when the operator named the
 * proxies' source ranges (TRUSTED_PROXY_SOURCES) - the connection
 * actually came from one of them. A client that reaches the
 * server directly, bypassing the proxy, then cannot present
 * forwarded headers of its own even though the hop count is set.
 * Without source ranges any connection may present them, which is
 * safe only when nothing but the proxies can reach the server.
 */
export function trustedProxyApplies(req, trustedProxy = 0, trustedProxySources = null) {
  if (trustedProxy <= 0) return false;
  if (!trustedProxySources) return true;
  const address = req.socket && req.socket.remoteAddress;
  return typeof address === 'string' && ipInAnyCidr(address, trustedProxySources);
}

function chainValue(req, header, trustedProxy, trustedProxySources) {
  if (!trustedProxyApplies(req, trustedProxy, trustedProxySources)) return null;
  return trustedChainValue(req.headers[header], trustedProxy);
}

const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded', 'x-real-ip'];

/*
 * How the request's forwarding headers line up with the configured
 * hop count, for operator diagnostics (the gateway logs a
 * rate-limited warning on a mismatch; nothing here identifies the
 * client):
 *   'ok'             the chain is believed, or no proxy is
 *                    configured and none presented itself
 *   'unconfigured'   forwarding headers arrived but TRUSTED_PROXY
 *                    is 0: a proxy is likely in front, every
 *                    visitor shares its address and one bucket
 *   'missing'        TRUSTED_PROXY is set but no chain arrived:
 *                    the proxy is not appending, or the client
 *                    reached the server directly
 *   'short'          the chain has fewer entries than the hop
 *                    count (or an empty entry): not believed
 *   'untrusted-source' the connection is outside
 *                    TRUSTED_PROXY_SOURCES: not believed
 *   'invalid-entry'  the trusted entry is not an address: the
 *                    socket address is used instead
 */
export function forwardedChainStatus(req, trustedProxy = 0, trustedProxySources = null) {
  if (trustedProxy <= 0) {
    return FORWARDING_HEADERS.some((name) => req.headers[name] !== undefined)
      ? 'unconfigured'
      : 'ok';
  }
  if (!trustedProxyApplies(req, trustedProxy, trustedProxySources)) return 'untrusted-source';
  const header = req.headers['x-forwarded-for'];
  if (typeof header !== 'string') return 'missing';
  const chain = header.split(',').map((entry) => entry.trim());
  if (chain.length < trustedProxy || chain.some((entry) => entry === '')) return 'short';
  return isIpAddress(chain[chain.length - trustedProxy]) ? 'ok' : 'invalid-entry';
}

export function clientIp(req, trustedProxy = 0, trustedProxySources = null) {
  const forwarded = chainValue(req, 'x-forwarded-for', trustedProxy, trustedProxySources);
  // The trusted entry is believed only when it is an address. An
  // entry that is not one - a proxy writing a name, a placeholder,
  // or arbitrary text - would otherwise become a rate-limit key of
  // its own, and a client that can vary it (through a proxy that
  // copies a client header into the trusted position, or a chain
  // shorter in fact than configured) could mint buckets without
  // bound. Such a request keys by the socket's own address instead:
  // shared with everyone behind the same proxy, which is the safe
  // side of a deployment that does not match its configuration.
  if (forwarded !== null && isIpAddress(forwarded)) return forwarded;
  return req.socket && req.socket.remoteAddress;
}

/*
 * True when the request carried more than one Host header. That is a
 * malformed request (RFC 9112 3.2), and Node's parser keeps only the
 * first in req.headers, so which host the request was for is
 * ambiguous - and the page CSP and the same-site check both read
 * that host. rawHeaders is the only place the duplicate is still
 * visible; callers refuse the request instead of silently picking
 * one of the hosts.
 */
export function hasDuplicateHost(req) {
  const raw = req.rawHeaders ?? [];
  let seen = false;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (raw[i].toLowerCase() !== 'host') continue;
    if (seen) return true;
    seen = true;
  }
  return false;
}

export function clientKey(req, trustedProxy = 0, trustedProxySources = null) {
  return normalizeIp(clientIp(req, trustedProxy, trustedProxySources));
}

/*
 * True when the request has no usable Host header: absent on an
 * HTTP/1.1 (or later) request, which RFC 9112 3.2 makes a 400, or
 * present but empty at any version. Node's parser refuses the
 * absent case on the plain-HTTP path before routing, but an
 * upgrade request reaches the upgrade handler with it, and an
 * empty value passes the parser on both paths - so both paths
 * judge it here and refuse it the same way. An HTTP/1.0 request
 * without Host is served: it predates the header, and the page
 * rendering falls back to the origin-less policy.
 */
export function isMissingHost(req) {
  const host = req.headers.host;
  if (typeof host === 'string') return host.trim() === '';
  const major = req.httpVersionMajor ?? 1;
  const minor = req.httpVersionMinor ?? 1;
  return major > 1 || (major === 1 && minor >= 1);
}

function expectedHost(req, trustedProxy, trustedProxySources = null) {
  const forwarded = chainValue(req, 'x-forwarded-host', trustedProxy, trustedProxySources);
  if (forwarded !== null) return forwarded;
  const host = req.headers.host;
  return typeof host === 'string' ? host : '';
}

/*
 * The scheme the client used: https when this socket is encrypted, or
 * when the trusted segment of X-Forwarded-Proto says the outermost
 * trusted proxy terminated https. Anything else - no header, a chain
 * shorter than the hop count, a value that is not https - is http,
 * so HSTS and the spelled origin never claim a scheme no trusted
 * proxy reported.
 */
export function isSecureRequest(req, trustedProxy = 0, trustedProxySources = null) {
  if (req.socket && req.socket.encrypted) return true;
  const proto = chainValue(req, 'x-forwarded-proto', trustedProxy, trustedProxySources);
  return proto !== null && proto.toLowerCase() === 'https';
}

/*
 * Splits a Host header value into hostname and port (null when absent).
 * Returns null for a value that cannot be a host at all.
 */
function splitHost(value) {
  const text = String(value).trim().toLowerCase();
  if (text === '' || /[\s/@]/.test(text)) return null;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketed) {
    return { hostname: bracketed[1], port: bracketed[2] ? Number(bracketed[2]) : null, bracketed: true };
  }
  const colon = text.lastIndexOf(':');
  if (colon !== -1) {
    const hostname = text.slice(0, colon);
    const port = text.slice(colon + 1);
    // A colon left in the hostname is an unbracketed IPv6 literal (or
    // a second port): a Host header spells IPv6 in brackets, so this
    // is not a host at all.
    if (hostname.includes(':') || !/^\d+$/.test(port)) return null;
    return { hostname, port: Number(port), bracketed: false };
  }
  return { hostname: text, port: null, bracketed: false };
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
 * forwarded host only behind a trusted proxy, counted by hops like
 * X-Forwarded-For) and is normalized before it is spelled, never
 * copied raw: a Host header is client input, and nothing of it may
 * reach a response header unexamined. Normalization is the URL
 * parser's: IDN names become punycode, a non-canonical IPv4 spelling
 * (0x7f.1, 0177.0.0.1, 127.1) becomes the dotted quad a browser's
 * origin would carry, an IPv6 literal is compressed, and the scheme's
 * default port is dropped. What cannot be a host a browser would
 * spell in an origin - an unbracketed colon, a zone id or percent
 * spelling, an underscore or hyphen-edged label, a name over 253
 * characters or a label over 63 - is refused, and the page is served
 * with the origin-less policy instead. Naming the requested host
 * grants nothing 'self' would not - a spoofed Host only changes the
 * policy in the response to that same request.
 */
export function requestOrigin(req, trustedProxy = 0, trustedProxySources = null) {
  const raw = expectedHost(req, trustedProxy, trustedProxySources);
  // A percent is never part of a host spelling here: in a name it is
  // an encoding the URL parser would silently decode, in an IPv6
  // literal a zone id naming a local interface.
  if (raw.includes('%')) return null;
  const parts = splitHost(raw);
  if (!parts) return null;
  const { hostname, port, bracketed } = parts;
  if (port !== null && (port < 1 || port > 65535)) return null;
  const scheme = isSecureRequest(req, trustedProxy, trustedProxySources) ? 'https' : 'http';
  let host;
  if (bracketed) {
    if (net.isIP(hostname) !== 6) return null;
    // The URL parser's spelling: compressed, lower-case, an
    // IPv4-mapped tail in hex groups.
    host = new URL(`http://[${hostname}]`).hostname;
  } else {
    const name = hostname.replace(/\.$/, '');
    if (name === '' || name.length > 253) return null;
    const ascii = domainToASCII(name);
    if (!ascii || ascii.length > 253) return null;
    const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    if (!ascii.split('.').every((part) => label.test(part))) return null;
    host = ascii;
  }
  const shownPort = port === null || port === DEFAULT_PORTS[`${scheme}:`] ? '' : `:${port}`;
  return `${scheme}://${host}${shownPort}`;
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
export function isSameSiteRequest(req, trustedProxy = 0, trustedProxySources = null) {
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
  const expected = splitHost(expectedHost(req, trustedProxy, trustedProxySources));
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

/*
 * True when the request's Origin is one the operator explicitly
 * allowed (ALLOWED_ORIGINS, config.js): pages of those origins
 * may open Wisp connections in addition to this site's own. The
 * comparison is on the origin as a browser spells it - scheme,
 * host and port, normalized by the URL parser on both sides - so
 * a default port spelled out, or an IDN name in Unicode, still
 * matches its canonical entry. An opaque origin ("null") and a
 * missing Origin are not allowed by the list: the list names
 * sites, and a request that does not name one is judged by the
 * same-site check alone.
 */
export function isAllowedOrigin(req, allowedOrigins) {
  if (!allowedOrigins || allowedOrigins.length === 0) return false;
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return false;
  // ws/wss origins are spelled http/https by browsers; accept the
  // entry in either spelling by comparing on the web scheme.
  const spelled = url.origin.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:');
  return allowedOrigins.some((entry) =>
    entry.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:') === spelled);
}
