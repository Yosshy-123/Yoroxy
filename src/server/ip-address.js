/*
 * IP address spelling normalization.
 *
 * The same address has many spellings - 127.0.0.1, 127.000.0.1,
 * 0177.0.0.1, 2130706433, ::ffff:127.0.0.1, ::ffff:0:7f00:1,
 * 0:0:0:0:0:0:0:1 - and resolvers and sockets accept most of them.
 * Anything that keys rate limits or decides "is this loopback" must
 * compare the address, not the spelling, or the alternate spellings
 * become separate identities.
 */
import net from 'node:net';

/*
 * inet_aton forms: 1-4 dot-separated parts, each decimal, octal (leading
 * 0) or hex (0x). The last part fills the remaining bytes. Returns the
 * four bytes, or null when the text is not such an address.
 */
function parseIpv4Loose(text) {
  if (typeof text !== 'string' || text === '') return null;
  const parts = text.split('.');
  if (parts.length > 4) return null;
  const values = [];
  for (const part of parts) {
    if (!/^(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9]\d*)$/.test(part)) return null;
    values.push(/^0[xX]/.test(part) ? parseInt(part, 16) : part.length > 1 && part.startsWith('0') ? parseInt(part, 8) : Number(part));
  }
  const last = values[values.length - 1];
  const tailBytes = 4 - (values.length - 1);
  if (last >= 256 ** tailBytes) return null;
  if (values.slice(0, -1).some((v) => v > 255)) return null;
  const bytes = values.slice(0, -1);
  for (let i = tailBytes - 1; i >= 0; i -= 1) bytes.push(Math.floor(last / 256 ** i) % 256);
  return bytes;
}

/** The eight 16-bit groups of an IPv6 address, or null. */
function expandIpv6(text) {
  if (typeof text !== 'string') return null;
  let name = text.toLowerCase();
  // A zone id names a local interface, not part of the address
  // identity, so it is stripped before the groups are read. An
  // empty or repeated zone names no interface: that spelling is
  // not an address, and stripping it anyway would let it pass
  // as the bare address (config.js refuses the same spellings
  // in a bracketed HOST for this reason).
  const zone = name.indexOf('%');
  if (zone !== -1) {
    if (zone === name.length - 1 || name.includes('%', zone + 1)) return null;
    name = name.slice(0, zone);
  }
  if (!net.isIPv6(name)) return null;
  // An embedded IPv4 tail counts as two groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(name);
  let tailGroups = [];
  if (v4) {
    const bytes = v4[1].split('.').map(Number);
    tailGroups = [(bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]];
    // Drop the separator colon before the tail, but not half of a
    // "::" compression: ::1.2.3.4 and 1::1.2.3.4 keep theirs.
    name = name.slice(0, name.length - v4[1].length).replace(/([^:]):$/, '$1');
    if (name === '') name = '::';
  }
  const halves = name.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length > 1
    ? [...head, ...Array(8 - tailGroups.length - head.length - tail.length).fill('0'), ...tail]
    : head;
  const values = [...groups.map((g) => parseInt(g, 16)), ...tailGroups];
  return values.length === 8 && values.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffff)
    ? values
    : null;
}

/** The IPv4 bytes embedded in an IPv4-mapped (::ffff:a.b.c.d) or
 * SIIT (::ffff:0:a.b.c.d) IPv6 address, or null. */
function ipv4MappedBytes(groups) {
  if (!groups) return null;
  const [a, b, c, d, e, f, g, h] = groups;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) {
    return [g >> 8, g & 0xff, h >> 8, h & 0xff];
  }
  // ::ffff:0:a.b.c.d is the SIIT form; its last 32 bits are the IPv4
  // address too, and a socket peer reported that way is that address.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff && f === 0) {
    return [g >> 8, g & 0xff, h >> 8, h & 0xff];
  }
  return null;
}

/*
 * True for the deprecated IPv4-compatible form, ::/96 with an IPv4
 * address in the last 32 bits, in any spelling. :: and ::1 are not
 * embeddings - they are the unspecified and loopback addresses -
 * so they are excluded. Judged on the expanded groups: ipaddr.js
 * classifies the hex form (::7f00:1) as unicast and the dotted
 * form (::127.0.0.1) as IPv4-mapped, so neither its range nor its
 * normalized form names this range.
 */
export function isIpv4CompatibleAddress(text) {
  if (typeof text !== 'string') return false;
  const groups = expandIpv6(text.trim().replace(/^\[(.*)\]$/, '$1'));
  if (!groups) return false;
  if (!groups.slice(0, 6).every((v) => v === 0)) return false;
  return !(groups[6] === 0 && (groups[7] === 0 || groups[7] === 1));
}

/** True for 127.0.0.0/8 and ::1 in any spelling, mapped forms included. */
export function isLoopbackAddress(text) {
  if (typeof text !== 'string') return false;
  const name = text.trim().replace(/^\[(.*)\]$/, '$1');
  const v4 = parseIpv4Loose(name);
  if (v4) return v4[0] === 127;
  const groups = expandIpv6(name);
  if (!groups) return false;
  const mapped = ipv4MappedBytes(groups);
  if (mapped) return mapped[0] === 127;
  return groups.slice(0, 7).every((v) => v === 0) && groups[7] === 1;
}

/*
 * True when the text is an IP address in any spelling this module
 * recognizes (inet_aton forms and bracketed IPv6 included). A value
 * that is not an address - a forwarded header entry a proxy filled
 * with something else, say - must never become an identity of its
 * own: every distinct string would be a distinct rate-limit bucket.
 */
export function isIpAddress(text) {
  if (typeof text !== 'string') return false;
  const ip = text.trim().replace(/^\[(.*)\]$/, '$1');
  return parseIpv4Loose(ip) !== null || expandIpv6(ip) !== null;
}

/*
 * Rate-limit key for an IP. Every spelling of one address collapses to
 * one key; an IPv6 client is keyed by its /64, because one subscriber
 * normally owns a whole /64 and could otherwise rotate through
 * addresses to dodge the limit. Text that is not an address keys as
 * 'unknown', shared by every such caller, never as itself.
 */
export function normalizeIp(address) {
  if (!address) return 'unknown';
  const ip = String(address).trim().replace(/^\[(.*)\]$/, '$1');
  const v4 = parseIpv4Loose(ip);
  if (v4) return v4.join('.');
  const groups = expandIpv6(ip);
  if (!groups) return 'unknown';
  const mapped = ipv4MappedBytes(groups);
  if (mapped) return mapped.join('.');
  return groups.slice(0, 4).map((g) => g.toString(16)).join(':') + '::/64';
}

/*
 * Exact-address key: every spelling of one address collapses to one
 * key, and different addresses never share one. Host comparison
 * uses this, not normalizeIp: keying an IPv6 host by its /64 would
 * call every address in the subnet the same host.
 */
export function normalizeIpExact(address) {
  if (!address) return 'unknown';
  const ip = String(address).trim().replace(/^\[(.*)\]$/, '$1');
  const v4 = parseIpv4Loose(ip);
  if (v4) return v4.join('.');
  const groups = expandIpv6(ip);
  if (!groups) return ip.toLowerCase();
  const mapped = ipv4MappedBytes(groups);
  if (mapped) return mapped.join('.');
  return groups.map((g) => g.toString(16)).join(':');
}

/*
 * CIDR ranges, for operator-configured allow-lists (destination
 * addresses, trusted-proxy sources). A range is "address/prefix"
 * in either family; an IPv4-mapped or SIIT IPv6 address is its
 * embedded IPv4 address, as everywhere else here, so
 * ::ffff:10.0.0.0/104, ::ffff:0:10.0.0.0/104 and 10.0.0.0/8
 * name the same range (the prefix counts the 96 embedding bits
 * first: /120 is the embedded /24). Host bits below the prefix are
 * masked off, not an error: 10.0.0.1/8 is the range an operator
 * means by it. parseCidr returns null for text that is not a
 * range, so configuration validation can refuse it by name.
 *
 * This is operator input, judged strictly where the loose
 * spellings above are not: an IPv4 range is a dotted quad only
 * (127.1, 0177.0.0.1 and 0x7f000001 are refused - an operator
 * who typed one of those spellings into a range list almost
 * certainly did not mean the address a resolver would make of
 * it), a zone id is refused (fe80::1%eth0/64 names an interface
 * of this machine, not a range that travels), and brackets are
 * IPv6 spelling, so a bracketed IPv4 address is refused too.
 * The prefix is one to three decimal digits (/08 is /8, /0008
 * is refused), and whitespace is trimmed around the whole
 * text and around the address but not between the slash and
 * the prefix (8.8.8.8/ 24 is refused).
 */
function parseIpv4Strict(text) {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const bytes = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return null;
    bytes.push(Number(part));
  }
  return bytes;
}

export function parseCidr(text) {
  if (typeof text !== 'string') return null;
  const match = /^(.+)\/(\d{1,3})$/.exec(text.trim());
  if (!match) return null;
  const rawAddress = match[1].trim();
  if (rawAddress.includes('%')) return null;
  const bracketed = /^\[(.*)\]$/.test(rawAddress);
  const address = rawAddress.replace(/^\[(.*)\]$/, '$1');
  let prefix = Number(match[2]);
  if (!address.includes(':')) {
    if (bracketed) return null;
    const v4 = parseIpv4Strict(address);
    if (!v4 || prefix > 32) return null;
    return { family: 4, bytes: v4, prefix };
  }
  const groups = expandIpv6(address);
  if (!groups) return null;
  const mapped = ipv4MappedBytes(groups);
  if (mapped) {
    // The prefix counts the 96 embedding bits first.
    if (prefix < 96 || prefix > 128) return null;
    prefix -= 96;
    return { family: 4, bytes: mapped, prefix };
  }
  if (prefix > 128) return null;
  const bytes = [];
  for (const group of groups) bytes.push(group >> 8, group & 0xff);
  return { family: 6, bytes, prefix };
}

/*
 * An address (any spelling) as { family, bytes } for CIDR
 * membership, an IPv4-mapped or SIIT IPv6 address as its
 * embedded IPv4 address, or null when the text is no address.
 * Parsed once per ipInAnyCidr call, not once per range: the
 * spelling work (loose IPv4, IPv6 expansion) is the same
 * whatever range the address is then judged against.
 */
function addressBytes(address) {
  if (typeof address !== 'string') return null;
  const text = address.trim().replace(/^\[(.*)\]$/, '$1');
  const v4 = parseIpv4Loose(text);
  if (v4) return { family: 4, bytes: v4 };
  const groups = expandIpv6(text);
  if (!groups) return null;
  const mapped = ipv4MappedBytes(groups);
  if (mapped) return { family: 4, bytes: mapped };
  const bytes = [];
  for (const group of groups) bytes.push(group >> 8, group & 0xff);
  return { family: 6, bytes };
}

/** True when a parsed address lies in a parsed CIDR range. */
function ipInCidr(parsed, cidr) {
  if (!parsed || !cidr || parsed.family !== cidr.family) return false;
  const { bytes } = parsed;
  const fullBytes = Math.floor(cidr.prefix / 8);
  for (let i = 0; i < fullBytes; i += 1) {
    if (bytes[i] !== cidr.bytes[i]) return false;
  }
  const restBits = cidr.prefix % 8;
  if (restBits === 0) return true;
  const mask = (0xff << (8 - restBits)) & 0xff;
  return (bytes[fullBytes] & mask) === (cidr.bytes[fullBytes] & mask);
}

/** True when `address` lies in any of the parsed CIDR ranges. */
export function ipInAnyCidr(address, cidrs) {
  const parsed = addressBytes(address);
  return cidrs.some((cidr) => ipInCidr(parsed, cidr));
}

/*
 * A parsed CIDR range as a half-open interval [start, end) over
 * its family's address space, host bits masked off (parseCidr
 * keeps them; the range is the masked block). BigInt because an
 * IPv6 interval does not fit a number. The start-up warnings
 * (start.js) judge whole ranges with these - whether a list
 * covers every address, whether any address in it is reachable
 * (filter.js) - which per-address membership cannot answer.
 */
export function cidrInterval(cidr) {
  const bits = cidr.family === 4 ? 32 : 128;
  let value = 0n;
  for (const byte of cidr.bytes) value = (value << 8n) | BigInt(byte);
  const size = 1n << BigInt(bits - cidr.prefix);
  const start = value - (value % size);
  return [start, start + size];
}

/*
 * True when the ranges together cover every address of one
 * family: an IPv4 source (an IPv4-mapped or SIIT IPv6 source
 * counts as its IPv4 address, ipInCidr above) is judged against the
 * IPv4 ranges, a native IPv6 source against the IPv6 ones,
 * so covering one family alone restricts nothing for sources
 * of that family and still restricts the other. Judged on
 * the union, so halves that meet (0.0.0.0/1 with 128.0.0.0/1)
 * cover what neither covers alone.
 */
export function cidrsCoverAddressFamily(cidrs, family) {
  const intervals = cidrs
    .filter((cidr) => cidr.family === family)
    .map(cidrInterval)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  let covered = 0n;
  for (const [start, end] of intervals) {
    if (start > covered) break;
    if (end > covered) covered = end;
  }
  return covered >= (1n << BigInt(family === 4 ? 32 : 128));
}

