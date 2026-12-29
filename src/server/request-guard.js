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
function trustedProxyApplies(req, trustedProxy = 0, trustedProxySources = null) {
  if (trustedProxy <= 0) return false;
  if (!trustedProxySources) return true;
  const address = req.socket && req.socket.remoteAddress;
  return typeof address === 'string' && ipInAnyCidr(address, trustedProxySources);
}

function chainValue(req, header, trustedProxy, trustedProxySources) {
  if (!trustedProxyApplies(req, trustedProxy, trustedProxySources)) return null;
  return trustedChainValue(req.headers[header], trustedProxy);
}

const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded', 'x-real-ip', 'via'];

// What each chain decides, and what is used instead when that
// chain is not believed. The three chains fall back
// independently - a missing X-Forwarded-Host changes the
// requested host, not the client identity - so the diagnostic
// names the chain and its own fallback, never another chain's.
const CHAIN_FALLBACKS = Object.freeze({
  'x-forwarded-for': 'client identity falls back to the connection address',
  'x-forwarded-host': 'the requested host falls back to the Host header (or the absolute-form authority)',
  'x-forwarded-proto': 'the scheme falls back to the socket (https only on a TLS socket)',
});

/*
 * How the request's forwarding headers line up with the configured
 * hop count, for operator diagnostics (the gateway logs a
 * rate-limited warning per issue on a Wisp upgrade; plain HTTP
 * requests are not diagnosed, and nothing here identifies the
 * client). Returns one issue per chain that is not believed -
 * { chain, status, fallback, advice } - and an empty array when
 * every chain is believed, or no proxy is configured and none
 * presented itself. The advice is per status (and, for a header
 * this server never reads, per chain): the fix for a chain that
 * arrived with no hop count configured is the opposite of the
 * fix for one that did not arrive with a hop count set, and one
 * generic line would send the operator the wrong way for half
 * of them. All three chains the hop count is applied to are
 * judged, not only X-Forwarded-For: a proxy appending one but not
 * the others is the same deployment mismatch, and the host and
 * scheme fall back silently without this.
 *   'unconfigured'   the chain arrived but TRUSTED_PROXY is 0:
 *                    it is ignored (a proxy is likely in front)
 *   'missing'        TRUSTED_PROXY is set but the chain did not
 *                    arrive: the proxy is not appending, or the
 *                    client reached the server directly
 *   'short'          the chain has fewer entries than the hop
 *                    count (or an empty entry): not believed
 *   'untrusted-source' the connection is outside
 *                    TRUSTED_PROXY_SOURCES: no chain is believed
 *   'invalid-entry'  the trusted X-Forwarded-For entry is not an
 *                    address: the socket address is used instead
 */
const CHAIN_NAMES = Object.freeze({
  'x-forwarded-for': 'X-Forwarded-For',
  'x-forwarded-host': 'X-Forwarded-Host',
  'x-forwarded-proto': 'X-Forwarded-Proto',
});

// What to change for one issue, in the operator's terms. Each
// status has a different cause, so each gets its own advice;
// the chain is named where the fix is per chain.
function chainAdvice(chain, status) {
  const name = CHAIN_NAMES[chain] ?? chain;
  switch (status) {
    case 'unconfigured':
      // A header this server never reads does not become read
      // by setting the hop count: the proxy must append the
      // three chains that are read.
      return CHAIN_NAMES[chain]
        ? 'If a reverse proxy fronts this server, set TRUSTED_PROXY to the number of proxies ' +
          'in front; if none does, the header is client-sent and ignored as configured.'
        : `${name} is never read. If a reverse proxy fronts this server, configure it to append ` +
          'X-Forwarded-For, X-Forwarded-Host and X-Forwarded-Proto, and set TRUSTED_PROXY to ' +
          'the number of proxies in front.';
    case 'missing':
      return `Configure every trusted proxy to append ${name}, check TRUSTED_PROXY is not ` +
        'higher than the number of proxies actually in front, and make sure clients cannot ' +
        'reach this server directly, bypassing the proxy.';
    case 'short':
      return `Check every trusted proxy appends its own ${name} entry (an empty entry voids ` +
        'the chain) and TRUSTED_PROXY does not exceed the number of proxies actually in front.';
    case 'untrusted-source':
      return "Check TRUSTED_PROXY_SOURCES names the reverse proxies' own address ranges and " +
        'traffic actually arrives through one of them; do not widen it to client ranges.';
    case 'invalid-entry':
      return 'Configure the trusted proxy to append the client IP address itself to ' +
        'X-Forwarded-For, not a host name or a placeholder.';
  }
}

function chainIssue(chain, status, fallback) {
  return { chain, status, fallback, advice: chainAdvice(chain, status) };
}

export function forwardedChainStatus(req, trustedProxy = 0, trustedProxySources = null) {
  const chains = Object.keys(CHAIN_FALLBACKS);
  if (trustedProxy <= 0) {
    const present = chains.filter((name) => req.headers[name] !== undefined);
    if (present.length > 0) {
      return present.map((chain) => chainIssue(chain, 'unconfigured', CHAIN_FALLBACKS[chain]));
    }
    // A forwarding header this server never reads still says a
    // proxy is likely in front; name it, and only it.
    return FORWARDING_HEADERS
      .filter((name) => req.headers[name] !== undefined)
      .map((chain) => chainIssue(chain, 'unconfigured', 'the header is ignored'));
  }
  if (!trustedProxyApplies(req, trustedProxy, trustedProxySources)) {
    return [chainIssue(
      'source',
      'untrusted-source',
      'no forwarded chain is believed: client identity, the requested host and the scheme ' +
        'fall back to the connection address, the Host header (or the absolute-form authority) and the socket',
    )];
  }
  const issues = [];
  for (const chain of chains) {
    const header = req.headers[chain];
    if (typeof header !== 'string') {
      issues.push(chainIssue(chain, 'missing', CHAIN_FALLBACKS[chain]));
      continue;
    }
    const entries = header.split(',').map((entry) => entry.trim());
    if (entries.length < trustedProxy || entries.some((entry) => entry === '')) {
      issues.push(chainIssue(chain, 'short', CHAIN_FALLBACKS[chain]));
      continue;
    }
    if (chain === 'x-forwarded-for' &&
        !isIpAddress(entries[entries.length - trustedProxy])) {
      issues.push(chainIssue(chain, 'invalid-entry', CHAIN_FALLBACKS[chain]));
    }
  }
  return issues;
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
 * Splits a request target into the raw origin-form target to route
 * on and, for an absolute-form target (scheme://authority/path,
 * RFC 9112 3.2.2), the authority that replaces the Host header.
 * An origin server must accept absolute-form and must ignore the
 * Host header when it arrives, using the authority instead; the
 * authority is validated as a host (splitHost, a bracketed IPv6
 * literal checked as one, no userinfo, no percent spelling) and
 * only the http/https schemes this server speaks are accepted.
 * The path is the raw remainder after the authority, never run
 * through the URL parser: that parser resolves dot segments, so
 * /a/../container.html would route as /container.html in
 * absolute-form while the same spelling in origin-form is a 404.
 * An empty remainder is '/', a bare query is '/?...'. Returns
 * null for a malformed absolute-form target (bad scheme or
 * authority, a fragment); callers refuse it with a 400. Any other
 * target - origin-form, asterisk-form, a bare authority - is
 * returned as-is with no authority, for the caller to route or
 * refuse as before.
 */
export function parseRequestTarget(url) {
  const target = typeof url === 'string' ? url : '';
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(target);
  if (!scheme) return { target, authority: null };
  if (!['http', 'https'].includes(scheme[1].toLowerCase())) return null;
  const rest = target.slice(scheme[0].length);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const remainder = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
  if (remainder.includes('#')) return null;
  if (authority.includes('%') || authority.includes('\\')) return null;
  const parts = splitHost(authority);
  if (!parts) return null;
  if (parts.bracketed && net.isIP(parts.hostname) !== 6) return null;
  if (!parts.bracketed && /[[\]]/.test(authority)) return null;
  return {
    target: remainder === '' ? '/' : remainder.startsWith('?') ? `/${remainder}` : remainder,
    authority,
  };
}

// The host the request was addressed to, before any trusted
// forwarding: the absolute-form authority when there is one (the
// Host value is ignored then, RFC 9112 3.2.2), else the Host
// header. '' when neither names a host, or the absolute-form
// target is malformed (callers refuse that case themselves).
function addressedHost(req) {
  const parsed = parseRequestTarget(req.url);
  if (parsed === null) return '';
  if (parsed.authority !== null) return parsed.authority;
  const host = req.headers.host;
  return typeof host === 'string' ? host : '';
}

/*
 * True when the request carried more than one Host header. That is a
 * malformed request (RFC 9112 3.2), and Node's parser keeps only the
 * first in req.headers, so which host the request was for is
 * ambiguous - and the page CSP and the same-site check both read
 * that host. rawHeaders is the only place the duplicate is still
 * visible; callers refuse the request instead of silently picking
 * one of the hosts. An absolute-form target does not excuse it:
 * its authority replaces the Host value for routing, but more
 * than one Host header is still the malformed request RFC 9112
 * 3.2 makes a 400.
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
 * present but empty at any version. The server is created with
 * requireHostHeader: false (create-server.js), so Node does not
 * answer the absent case itself - its bare 400 would bypass
 * admission, the counters and the security headers - and every
 * path (plain, checkContinue, checkExpectation, CONNECT,
 * upgrade) judges it here and refuses it in its own shape.
 * An HTTP/1.0 request without Host is served: it predates the
 * header, and the page
 * rendering falls back to the origin-less policy. An
 * absolute-form target does not excuse a missing Host either:
 * HTTP/1.1 requires the header even when the authority replaces
 * its value for routing (RFC 9112 3.2). A malformed
 * absolute-form target is refused by the caller as such, not
 * as a missing host.
 */
export function isMissingHost(req) {
  if (parseRequestTarget(req.url) === null) return false;
  const host = req.headers.host;
  if (typeof host === 'string') return host.trim() === '';
  const major = req.httpVersionMajor ?? 1;
  const minor = req.httpVersionMinor ?? 1;
  return major > 1 || (major === 1 && minor >= 1);
}

/*
 * True when a Host header is present but its value cannot be a
 * host at all: splitHost refuses it (a port outside 1-65535, an
 * unbracketed colon, whitespace, '/' or '@'), or it is a
 * bracketed literal that is not an IPv6 address - brackets are
 * IPv6 spelling, so [example.com] and [127.0.0.1] name no host.
 * That is the whole judgement: a name a browser would not spell
 * in an origin (an underscore label, a percent spelling) is
 * not refused here - requestOrigin simply spells no origin
 * for it - because the request itself is still routable and
 * refusing more than this would be strictness without a
 * malformed request behind it. An absent Host is not invalid
 * here: isMissingHost judges that (an HTTP/1.0 request without
 * one is served), and an empty one is missing there and
 * invalid here, refused either way. An absolute-form
 * authority replaces the Host value for routing but does not
 * excuse an invalid one, as with a duplicate or a missing
 * Host: the header the client sent is malformed either way.
 * Callers refuse it with a 400 on every path.
 */
export function hasInvalidHost(req) {
  const host = req.headers.host;
  if (typeof host !== 'string') return false;
  const parts = splitHost(host);
  if (!parts) return true;
  return parts.bracketed && net.isIP(parts.hostname) !== 6;
}

/*
 * True when an Expect header names an expectation this server
 * does not understand. Expect is a list (RFC 9110 10.1.1), and
 * Node joins repeated Expect lines into that list, so the
 * judgement is over its elements: empty elements - an empty
 * header, a stray comma - name no expectation, and every
 * element that does name one must be 100-continue (compared
 * case-insensitively, as a token is). Anything else is a
 * different expectation, however it is spelled: a parameter
 * (100-continue;foo=bar), a value (foo=100-continue) or a
 * quoted string names something other than the bare
 * 100-continue token, and a list mixing it with another
 * expectation (100-continue, banana) still names the other
 * one. The unknown case is a 417 (RFC 9110 10.1.1).
 *
 * This one judgement is shared by every path - plain,
 * CONNECT and upgrade - because Node's own classification is
 * not it: on the plain path Node emits checkContinue for any
 * value merely containing the text 100-continue and
 * checkExpectation for the rest, and only on HTTP/1.1, so
 * delegating to that classification let the mixed spellings
 * through with a 100 while the same header on a CONNECT or an
 * upgrade was a 417, and an unknown expectation on HTTP/1.0
 * was silently ignored on the plain path alone. The version
 * does not change what the field names, so it does not change
 * the judgement: an unknown expectation is a 417 on HTTP/1.0
 * too, on the plain and CONNECT paths alike (an HTTP/1.0
 * upgrade is already a 400, the handshake itself being
 * HTTP/1.1, wisp-gateway.js). A known 100-continue needs no
 * answer of its own on any path: no route reads a body, so
 * the final response is the answer (create-server.js), and
 * on a CONNECT or an upgrade that final status refuses or
 * switches the connection either way.
 */
export function hasUnknownExpect(req) {
  const expect = req.headers.expect;
  if (typeof expect !== 'string') return false;
  return expect
    .split(',')
    .map((element) => element.trim().toLowerCase())
    .filter((element) => element !== '')
    .some((element) => element !== '100-continue');
}

/*
 * True when the request carries a body this server never reads:
 * any Transfer-Encoding (chunked or not - the framing alone can
 * still be malformed after the headers, in a chunk extension, a
 * trailer, or a coding the parser refuses), or a Content-Length
 * naming more than zero bytes. A Content-Length of exactly 0
 * carries no body and is not one. The judgement is shared by
 * every path that answers without consuming a body - the plain
 * paths, which close the connection with their answer instead
 * of promising keep-alive over bytes they will not parse
 * (create-server.js), and the WebSocket handshake, which
 * refuses a body outright rather than handing its bytes to the
 * frame receiver (wisp-gateway.js).
 */
export function hasRequestBody(req) {
  if (req.headers['transfer-encoding'] !== undefined) return true;
  const length = req.headers['content-length'];
  return length !== undefined && Number(length) !== 0;
}

/*
 * True when the request line names an HTTP version this server
 * does not speak. It speaks HTTP/1.0 and HTTP/1.1; the parser
 * also accepts spellings such as HTTP/2.0 and HTTP/0.9, which
 * no client of this server legitimately sends (HTTP/2 arrives
 * over its own connection preface, never as an HTTP/1 request
 * line) and a front proxy may judge differently from this
 * server. Those are refused 505 (RFC 9112 2.5) on every path
 * instead of being served as if they were HTTP/1.1. Versions
 * the parser itself refuses (HTTP/1.2, HTTP/3.0) never reach
 * this judgement.
 */
export function hasUnsupportedHttpVersion(req) {
  const major = req.httpVersionMajor ?? 1;
  const minor = req.httpVersionMinor ?? 1;
  return !(major === 1 && (minor === 0 || minor === 1));
}

function expectedHost(req, trustedProxy, trustedProxySources = null) {
  const forwarded = chainValue(req, 'x-forwarded-host', trustedProxy, trustedProxySources);
  if (forwarded !== null) return forwarded;
  return addressedHost(req);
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
 * Returns null for a value that cannot be a host at all, a port
 * outside 1-65535 included: every caller judges the same hosts.
 */
function splitHost(value) {
  const text = String(value).trim().toLowerCase();
  if (text === '' || /[\s/@]/.test(text)) return null;
  let hostname;
  let port = null;
  let bracketed = false;
  const bracketedMatch = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketedMatch) {
    hostname = bracketedMatch[1];
    port = bracketedMatch[2] ? Number(bracketedMatch[2]) : null;
    bracketed = true;
  } else {
    const colon = text.lastIndexOf(':');
    if (colon === -1) {
      hostname = text;
    } else {
      hostname = text.slice(0, colon);
      const portText = text.slice(colon + 1);
      // A colon left in the hostname is an unbracketed IPv6 literal (or
      // a second port): a Host header spells IPv6 in brackets, so this
      // is not a host at all.
      if (hostname.includes(':') || !/^\d+$/.test(portText)) return null;
      port = Number(portText);
    }
  }
  if (port !== null && (port < 1 || port > 65535)) return null;
  return { hostname, port, bracketed };
}

const DEFAULT_PORTS = { 'http:': 80, 'https:': 443 };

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
  // The addressed host: an absolute-form authority replaces the
  // Host header here too, so a rebound name cannot dress itself
  // as loopback in the header while addressing itself in the
  // target (or the other way round).
  const host = addressedHost(req);
  if (host === '') return false;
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
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  return allowedOrigins.includes(url.origin);
}
