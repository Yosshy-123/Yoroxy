/*
 * Process configuration: the only place the server's own environment
 * variables are read, and validated. Everything else receives plain
 * values. (UV_THREADPOOL_SIZE is the Node runtime's variable, not
 * configuration; net.js reads it at load to size DNS submission
 * concurrency to the thread pool the process was launched with.)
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
 *                  with TRUSTED_PROXY set. Ranges covering every
 *                  address of a family restrict no source of
 *                  that family; start.js warns.
 *   HOST           address to listen on (default: every interface). An IP
 *                  address, or a host name the resolver maps to one; a
 *                  name is resolved once at listen time, so what it binds
 *                  depends on the machine's resolver configuration.
 *   LIMIT_PROFILE  standard (default) or small: the resource limits
 *                  of limits.js, scaled for a small machine.
 *   MAX_WISP_CONNECTIONS_PER_CLIENT / MAX_WISP_CONNECTIONS_TOTAL
 *                  individual overrides of the profile's Wisp
 *                  connection caps. A per-client cap at or above
 *                  the total is accepted and never binds: the
 *                  total is the effective per-client ceiling as
 *                  well, and one client may hold all of it.
 *                  Below the total, the per-client cap steps
 *                  down as the total fills (limits.js
 *                  effectiveCap): from half full a client may
 *                  hold half its cap, from three quarters a
 *                  quarter, from nine tenths an eighth, so the
 *                  remainder spreads across clients; a client
 *                  already above the stepped cap keeps what it
 *                  holds and cannot add. The same step-down
 *                  applies to the per-client stream and
 *                  connecting budgets against their aggregate
 *                  caps, and to the per-client plain-HTTP
 *                  socket cap and upgrade-only waiting bound
 *                  against their totals (create-server.js).
 *   MAX_CLIENT_BYTES_PER_SECOND
 *                  proxied bytes per second per client, both
 *                  directions together (default 104857600, 0 = no
 *                  byte-rate limit). A burst of two seconds' worth
 *                  is allowed before the rate binds. Bytes are
 *                  charged a chunk at a time, in full, before
 *                  the chunk moves: at a low rate a large chunk
 *                  waits out its whole charge and then moves
 *                  whole, so delivery is silent for that wait
 *                  and then arrives in one piece rather than
 *                  paced out, and the client's other streams
 *                  queue behind the same debt. Page and static
 *                  bodies are charged to their own bucket at
 *                  this same rate, separate from the proxied
 *                  bucket: served whole while it is at or
 *                  above zero, charged down to one burst of
 *                  debt, and refused whole with a 429 and
 *                  Retry-After while it is in debt; a HEAD
 *                  and a 304 carry no body and are not
 *                  charged. Their flushed body bytes are
 *                  counted apart, as http_static_bytes_sent
 *                  (metrics.js).
 *   ALLOWED_ORIGINS
 *                  comma-separated origins (scheme://host[:port])
 *                  whose pages may open Wisp connections in
 *                  addition to this site's own pages. Same-site
 *                  requests are always allowed; this only widens
 *                  the browser check for those pages' Wisp
 *                  connections - it does not let them frame the
 *                  shell - and does not affect non-browser clients.
 *                  In local mode it admits nobody by itself: the
 *                  local-user gate is judged first, so an allowed
 *                  origin still needs a loopback Host from a
 *                  loopback
 *                  connection, and then reaches only the
 *                  destination classes opened below, not every
 *                  class local mode opens to this site's own
 *                  pages (wisp-gateway.js).
 *   ALLOWED_DESTINATION_CIDRS
 *                  comma-separated CIDR ranges; when set, a
 *                  destination address must lie in one of them.
 *                  This narrows where the proxy may connect, it
 *                  never widens it: the range rules below and the
 *                  cloud metadata and platform endpoint
 *                  addresses apply regardless. Ranges holding no
 *                  address a connection could dial - wholly in a
 *                  class that is not opened, or always refused -
 *                  are valid but leave the proxy with nothing to
 *                  reach; start.js warns, naming who is left
 *                  with nothing (local mode's same-site
 *                  connection opens every class, so there the
 *                  ranges can still serve it while an embedding
 *                  origin gets nothing).
 *   ALLOW_PRIVATE_DESTINATIONS / ALLOW_LINK_LOCAL_DESTINATIONS /
 *   ALLOW_LOOPBACK_DESTINATIONS
 *                  1 lets every client reach that class of
 *                  destination address (default 0). The classes
 *                  are separate so an intranet deployment can open
 *                  private addresses without opening loopback.
 *                  Cloud metadata and platform endpoint
 *                  addresses are refused whatever these say.
 *                  Local mode opens every class to the local
 *                  user's same-site connections instead
 *                  (wisp-gateway.js); these flags are
 *                  returned as set, and they are what an
 *                  embedding origin gets in local mode too.
 *   ALLOWED_DESTINATION_PORTS / BLOCKED_DESTINATION_PORTS
 *                  comma-separated ports. When the allow list is
 *                  set, only those destination ports are proxied.
 *                  The block list adds to the built-in blocked
 *                  ports (filter.js); it cannot unblock them. A
 *                  port named in both lists is blocked (the block
 *                  list is judged first, filter.js) and is
 *                  dropped from the allow list, and a built-in
 *                  blocked port named in either list is dropped
 *                  from both, so the counts the start-up log
 *                  prints are the effective ones. An allow list
 *                  emptied by those drops allows no port;
 *                  start.js warns.
 *                  Duplicates in any list are dropped the same
 *                  way, after normalization where a list has one
 *                  (origins, CIDR ranges).
 *   METRICS_LOG_INTERVAL_SECONDS
 *                  log a snapshot (metrics.js) on this interval
 *                  and as final snapshots when shutdown begins
 *                  and when its drain completes; 0 (default)
 *                  logs none, final snapshots included. The
 *                  counters in it are cumulative since process
 *                  start, not reset by a snapshot, and a counter
 *                  absent from a snapshot has not been touched
 *                  yet: read it as 0. The *_current gauges in it
 *                  are live values at the snapshot moment,
 *                  present even at 0, not counters.
 *
 * Standalone numeric values and the port lists are decimal
 * digits only, read as decimal: leading zeros are accepted
 * and mean what they say (PORT=08080 is 8080,
 * TRUSTED_PROXY=01 is one hop), never octal. A standalone
 * (non-list) value is judged as written, whitespace
 * included, so PORT with a leading space is refused;
 * whitespace is trimmed around a list entry only. A CIDR
 * prefix is narrower (ip-address.js parseCidr): one to
 * three decimal digits, so /08 is accepted and /0008 is
 * not, whitespace is trimmed around the address but not
 * between the slash and the prefix (8.8.8.8/ 24 is
 * refused), and an IPv4-mapped prefix counts the 96
 * embedding bits first (::ffff:10.0.0.0/120 is the
 * embedded /24).
 *
 * Local mode is passed as an argument by the entry point
 * (readConfig(env, { local: true }), see start.js). In local mode HOST
 * defaults to 127.0.0.1 and must be a loopback address when set,
 * only the local user (loopback Host, loopback connection, no
 * forwarding headers) is served - a name resolving to loopback
 * is refused on every route - that user's same-site proxied
 * connections may reach every destination class except cloud
 * metadata and platform endpoint addresses, an embedding
 * origin's only the classes the ALLOW_* flags open, and there
 * is no rate limit.
 *
 * An invalid value throws; start.js reports it and exits. A
 * variable the server does not read is ignored, but one whose
 * name is a near miss for a variable above - one letter out, a
 * transposed pair, the wrong case, a missing underscore - or
 * the name LOCAL, which selects nothing here, is named in a
 * start-up warning (unknownEnvWarnings below) - including
 * when another variable's invalid value stops the start - so
 * a typo does not silently leave the intended setting at its
 * default.
 * Unrelated variables the process inherits are not warned
 * about.
 */
import { isIpAddress, isLoopbackAddress, parseCidr } from './ip-address.js';
import { serializedOrigin } from './request-guard.js';
import { LIMIT_RANGES, resolveLimits } from './limits.js';
import { BLOCKED_PORTS } from './wisp/server/filter.js';

const DEFAULT_PORT = 8080;
const DEFAULT_CLIENT_BYTES_PER_SECOND = 100 * 1024 * 1024;
// The largest interval whose milliseconds fit the 32-bit
// signed range a Node timer accepts: past it setInterval
// warns and runs every millisecond instead, so the bound is
// the timer's, not a policy choice (start.js).
const MAX_METRICS_LOG_INTERVAL_SECONDS = 2147483;

/*
 * Every variable readConfig reads, the one list the typo
 * warning below judges against. A variable added to
 * readConfig belongs here in the same change, or its typos
 * go unwarned.
 */
const KNOWN_ENV_VARS = Object.freeze([
  'PORT',
  'HOST',
  'TRUSTED_PROXY',
  'TRUSTED_PROXY_SOURCES',
  'LIMIT_PROFILE',
  'MAX_WISP_CONNECTIONS_PER_CLIENT',
  'MAX_WISP_CONNECTIONS_TOTAL',
  'MAX_CLIENT_BYTES_PER_SECOND',
  'ALLOWED_ORIGINS',
  'ALLOWED_DESTINATION_CIDRS',
  'ALLOW_PRIVATE_DESTINATIONS',
  'ALLOW_LINK_LOCAL_DESTINATIONS',
  'ALLOW_LOOPBACK_DESTINATIONS',
  'ALLOWED_DESTINATION_PORTS',
  'BLOCKED_DESTINATION_PORTS',
  'METRICS_LOG_INTERVAL_SECONDS',
]);

// One letter substituted, inserted or deleted.
function oneEditApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// The same name with one adjacent pair swapped, the other
// one-keystroke typo oneEditApart counts as two.
function transposed(a, b) {
  if (a.length !== b.length) return false;
  const apart = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) apart.push(i);
  return apart.length === 2 && apart[1] === apart[0] + 1 &&
    a[apart[0]] === b[apart[1]] && a[apart[1]] === b[apart[0]];
}

/*
 * Start-up warnings for environment variables that look like
 * a mistyped configuration variable (the header above). The
 * judgement is deliberately narrow - one edit, a transposed
 * pair, or the same letters in the wrong case or without
 * their underscores - because the process inherits a whole
 * environment it did not choose: HOME, HOSTNAME, PATH and
 * the rest are not near misses by that measure and draw no
 * warning. Only names spelled like a variable are judged or
 * echoed, so a name carrying control characters cannot
 * forge a log line. Values are never read or echoed.
 */
export function unknownEnvWarnings(env) {
  const warnings = [];
  for (const name of Object.keys(env).sort()) {
    if (KNOWN_ENV_VARS.includes(name)) continue;
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) continue;
    if (name.toUpperCase() === 'LOCAL') {
      warnings.push(
        `${name} is not a configuration variable and is ignored: ` +
        'local mode is selected by the entry point (npm run start:local), ' +
        'not by the environment.',
      );
      continue;
    }
    const upper = name.toUpperCase();
    const squashed = upper.replaceAll('_', '').replaceAll('-', '');
    const meant = KNOWN_ENV_VARS.find((known) =>
      squashed === known.replaceAll('_', '') ||
      oneEditApart(upper, known) ||
      transposed(upper, known));
    if (meant) {
      warnings.push(
        `${name} is not a configuration variable and is ignored; did you mean ${meant}?`,
      );
    }
  }
  return warnings;
}

/*
 * A refusal names the variable and what it must be, never the
 * value supplied: start.js logs the message, and a value can
 * carry credentials (an origin with userinfo) or internal
 * addresses the start-up log otherwise keeps out. The operator
 * who set the variable can read it back from their own
 * configuration. A variable with no upper bound that binds
 * anything - a hop count past every chain a header can carry
 * is simply never believed, a byte rate past any link is the
 * unlimited 0 already spells - passes no max, and is bounded
 * only by exact representation: a digit string past the safe
 * integers would be read as a different number than the one
 * spelled (or as Infinity), silently, so it is refused like
 * any other value outside its range. The bounded variables
 * meet the same judgement; their maxima are far inside the
 * safe range, so it changes nothing for them.
 */
function integerIn(name, value, min, max = Infinity) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) ||
      number < min || number > max) {
    throw new Error(max === Infinity
      ? `${name} must be an integer from ${min} to ${Number.MAX_SAFE_INTEGER}`
      : `${name} must be an integer from ${min} to ${max}`);
  }
  return number;
}

function hostName(name, value) {
  // No whitespace and no control characters: the value is
  // echoed in the listen-failure log line (start.js), where a
  // control character - an escape sequence above all - would
  // let a configured value forge or repaint log lines. The
  // C1 controls (U+0080-U+009F, the CSI among them) are
  // control characters by the same judgement as the C0 range
  // and DEL, and no host name or address spells one. What
  // remains is judged by the resolver at listen time, as
  // before: a name that resolves nowhere fails there, naming
  // itself harmlessly.
  if (!/^\S+$/.test(value) || [...value].some((ch) => {
    const code = ch.codePointAt(0);
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  })) {
    throw new Error(`${name} must be a host name or address without spaces or control characters`);
  }
  return value;
}

function flag(name, value) {
  if (value === undefined) return false;
  if (value !== '0' && value !== '1') {
    throw new Error(`${name} must be 0 or 1`);
  }
  return value === '1';
}

function list(name, value) {
  if (value === undefined) return null;
  const entries = value.split(',').map((entry) => entry.trim());
  if (entries.some((entry) => entry === '')) {
    throw new Error(`${name} must be a comma-separated list without empty entries`);
  }
  return entries;
}

function cidrList(name, value) {
  const entries = list(name, value);
  if (entries === null) return null;
  const seen = new Set();
  const ranges = [];
  for (const entry of entries) {
    const cidr = parseCidr(entry);
    if (!cidr) throw new Error(`${name} entry is not a CIDR range`);
    // The same range spelled two ways (host bits set, or the
    // IPv4-mapped form) is one range; keeping both would inflate
    // the count the start-up log prints without widening anything.
    const masked = cidr.bytes.map((byte, i) => {
      const bits = cidr.prefix - i * 8;
      return bits >= 8 ? byte : bits <= 0 ? 0 : byte & ((0xff << (8 - bits)) & 0xff);
    });
    const key = `${cidr.family}/${cidr.prefix}/${masked.join('.')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ranges.push(cidr);
  }
  return ranges;
}

function portList(name, value) {
  const entries = list(name, value);
  if (entries === null) return null;
  return [...new Set(entries.map((entry) => integerIn(name, entry, 1, 65535)))];
}

function originList(name, value) {
  const entries = list(name, value);
  if (entries === null) return null;
  const origins = entries.map((entry) => {
    // The raw spelling is judged by the same serialized-origin
    // check an Origin header meets (request-guard.js): the URL
    // parser alone erases a lone '/', '?', '#' or backslash,
    // an empty userinfo and whitespace inside the name, and
    // silently decodes a percent spelling in the host, and an
    // entry it silently normalized would name an origin in a
    // spelling the operator did not write - and that no
    // browser Origin header spells either, so a percent-spelled
    // entry refuses startup and the canonical spelling is the
    // one to write. Case, a spelled-out default port, a
    // Unicode IDN name and a loose IPv4 spelling still
    // normalize, as they do on the header side.
    const url = serializedOrigin(entry);
    // Port 0 is no port a browser ever spells in an Origin; the
    // URL parser keeps it, so it is refused here rather than
    // admitted as an origin that can never match. An empty host
    // label (a leading dot, or two dots together) is the same:
    // the parser keeps it, no browser Origin spells it, and the
    // entry would only ever refuse. A host name past the DNS
    // lengths - a label over 63 characters, or the name over
    // 253 - is the same again, and is judged as the destination
    // hostname check judges it (filter.js is_valid_hostname):
    // on the parser's spelling, which is the punycode a browser
    // Origin carries, with a single trailing dot set aside, so
    // a 253-character name spelled with one is still the name
    // a browser can spell. An address literal is not a name
    // and is not length-judged. A single trailing dot is
    // otherwise left alone: it is a distinct origin a browser
    // can spell.
    const hostName = url && !isIpAddress(url.hostname)
      ? url.hostname.replace(/\.$/, '')
      : null;
    if (!url || url.port === '0' ||
        url.hostname.startsWith('.') || url.hostname.includes('..') ||
        (hostName !== null &&
          (hostName.length > 253 ||
            hostName.split('.').some((label) => label.length > 63)))) {
      throw new Error(`${name} entry must be scheme://host[:port] (http or https; no credentials, empty or over-long host label, over-long host name, percent spelling, path, query, fragment, or port 0)`);
    }
    // The URL parser's spelling, which is also how a browser
    // spells the Origin header for the same site.
    return url.origin;
  });
  // Deduplicated after normalization: a default port spelled out
  // and the same origin without it are one entry, and the count
  // the start-up log prints says so.
  return [...new Set(origins)];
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
  // Near-miss variable names, computed before any value is
  // judged so they survive a refusal: they ride on the
  // returned configuration, and on the thrown error, for
  // the start-up log (start.js) either way. A typo warning
  // lost exactly when the configuration is invalid - the
  // mistyped name beside the variable that failed - is the
  // one the operator most needs to see.
  const envWarnings = unknownEnvWarnings(env);
  try {
    const rawHost = env.HOST === undefined ? (local ? '127.0.0.1' : undefined) : hostName('HOST', env.HOST);
    // Brackets are URL spelling for an IP literal - IPv4 or IPv6,
    // an IPv6 zone id included, so a link-local address can name
    // its interface ('[fe80::1%eth0]'); listen() wants the bare
    // address, zone and all, and judges the interface name. A
    // bracketed non-address ('[]', a name) is a configuration
    // error, not an empty host to bind by accident. Double
    // brackets and an empty or repeated zone are refused here
    // too: isIpAddress strips brackets and zone for identity
    // comparison (ip-address.js), so it alone would accept
    // '[[::1]]' and '[fe80::1%]', which listen() then refuses
    // as a name that resolves nowhere - a startup failure either
    // way, but naming the brackets says what is wrong. An
    // unbracketed value is the resolver's to judge, a zone id
    // on an unbracketed IPv6 address included.
    let host = rawHost;
    if (rawHost !== undefined && (rawHost.startsWith('[') || rawHost.endsWith(']'))) {
      const bracketed = /^\[(.+)\]$/.exec(rawHost);
      const inner = bracketed?.[1];
      const zone = inner === undefined ? -1 : inner.indexOf('%');
      if (!bracketed || /[[\]]/.test(inner) ||
          (zone !== -1 && (zone === inner.length - 1 || inner.includes('%', zone + 1))) ||
          !isIpAddress(inner)) {
        throw new Error('HOST brackets must hold an IP address');
      }
      host = inner;
    }
    // Local mode lets every proxied connection reach this machine's own
    // addresses; bound to a network interface it would hand that to the
    // whole network, so refuse to start.
    if (local && !isLoopbackHost(host)) {
      throw new Error('HOST must be a loopback address in local mode');
    }
    const trustedProxy = env.TRUSTED_PROXY === undefined ? 0 : integerIn('TRUSTED_PROXY', env.TRUSTED_PROXY, 0);
    // Local mode trusts whoever connects with this machine's own
    // addresses; a reverse proxy in front would make every visitor
    // that person. The combination is a configuration error, not a
    // mode.
    if (local && trustedProxy > 0) {
      throw new Error('TRUSTED_PROXY must be 0 in local mode');
    }
    const trustedProxySources = cidrList('TRUSTED_PROXY_SOURCES', env.TRUSTED_PROXY_SOURCES);
    if (trustedProxySources && trustedProxy === 0) {
      throw new Error('TRUSTED_PROXY_SOURCES has no effect without TRUSTED_PROXY');
    }

    // The caps' ranges are limits.js's one definition
    // (LIMIT_RANGES), read here so the environment variables
    // accept exactly what resolveLimits would.
    const overrides = {};
    if (env.MAX_WISP_CONNECTIONS_PER_CLIENT !== undefined) {
      overrides.maxWispConnectionsPerClient = integerIn(
        'MAX_WISP_CONNECTIONS_PER_CLIENT',
        env.MAX_WISP_CONNECTIONS_PER_CLIENT,
        ...LIMIT_RANGES.maxWispConnectionsPerClient,
      );
    }
    if (env.MAX_WISP_CONNECTIONS_TOTAL !== undefined) {
      overrides.maxWispConnectionsTotal = integerIn(
        'MAX_WISP_CONNECTIONS_TOTAL',
        env.MAX_WISP_CONNECTIONS_TOTAL,
        ...LIMIT_RANGES.maxWispConnectionsTotal,
      );
    }
    const limitProfile = env.LIMIT_PROFILE ?? 'standard';
    let limits;
    try {
      limits = resolveLimits(limitProfile, overrides);
    } catch (err) {
      // Only a profile failure is LIMIT_PROFILE's: prefixing
      // every resolveLimits error with it named the wrong
      // variable for a cap override (those are judged above,
      // under their own names, so this is the profile case in
      // practice - but the prefix says only what it knows).
      if (err.message.startsWith('unknown limit profile')) {
        throw new Error(`LIMIT_PROFILE: ${err.message}`, { cause: err });
      }
      throw err;
    }

    const allowedPorts = portList('ALLOWED_DESTINATION_PORTS', env.ALLOWED_DESTINATION_PORTS);
    const blockedPorts = portList('BLOCKED_DESTINATION_PORTS', env.BLOCKED_DESTINATION_PORTS);
    // A built-in blocked port (filter.js) is refused whatever
    // either list says, so naming one changes nothing and it is
    // dropped from both lists; a port in both operator lists is
    // blocked and likewise leaves the allow list. An allow list
    // emptied this way stays an empty list, not null: it was
    // set, and it now allows nothing. A block list emptied this
    // way becomes null: it adds no blocked port, which is what
    // an unset block list means, and the start-up log prints no
    // blocked count for it.
    const effectiveBlocked = blockedPorts?.filter((port) => !BLOCKED_PORTS.has(port));
    const destinationPorts = {
      allowed: allowedPorts?.filter(
        (port) => !BLOCKED_PORTS.has(port) && !effectiveBlocked?.includes(port),
      ) ?? null,
      blocked: effectiveBlocked?.length ? effectiveBlocked : null,
    };

    return {
      envWarnings,
      // Whether TRUSTED_PROXY was set at all, as opposed to
      // defaulting to 0: the start-up warning (start.js) is for
      // the operator who never made the choice, and an explicit
      // 0 is that choice made.
      trustedProxyConfigured: env.TRUSTED_PROXY !== undefined,
      port: env.PORT === undefined ? DEFAULT_PORT : integerIn('PORT', env.PORT, 0, 65535),
      trustedProxy,
      trustedProxySources,
      host,
      local,
      limitProfile,
      limits,
      clientBytesPerSecond: env.MAX_CLIENT_BYTES_PER_SECOND === undefined
        ? DEFAULT_CLIENT_BYTES_PER_SECOND
        : integerIn('MAX_CLIENT_BYTES_PER_SECOND', env.MAX_CLIENT_BYTES_PER_SECOND, 0),
      allowedOrigins: originList('ALLOWED_ORIGINS', env.ALLOWED_ORIGINS),
      destinationCidrs: cidrList('ALLOWED_DESTINATION_CIDRS', env.ALLOWED_DESTINATION_CIDRS),
      destinationAccess: {
        private: flag('ALLOW_PRIVATE_DESTINATIONS', env.ALLOW_PRIVATE_DESTINATIONS),
        linkLocal: flag('ALLOW_LINK_LOCAL_DESTINATIONS', env.ALLOW_LINK_LOCAL_DESTINATIONS),
        loopback: flag('ALLOW_LOOPBACK_DESTINATIONS', env.ALLOW_LOOPBACK_DESTINATIONS),
      },
      destinationPorts,
      metricsLogIntervalSeconds: env.METRICS_LOG_INTERVAL_SECONDS === undefined
        ? 0
        : integerIn('METRICS_LOG_INTERVAL_SECONDS', env.METRICS_LOG_INTERVAL_SECONDS, 0, MAX_METRICS_LOG_INTERVAL_SECONDS),
    };
  } catch (err) {
    err.envWarnings = envWarnings;
    throw err;
  }
}
