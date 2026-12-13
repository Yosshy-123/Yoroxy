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
  // identity; net.isIPv6 does not accept one, so strip it first.
  const zone = name.indexOf('%');
  if (zone !== -1) name = name.slice(0, zone);
  if (!net.isIPv6(name)) return null;
  // An embedded IPv4 tail counts as two groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(name);
  let tailGroups = [];
  if (v4) {
    const bytes = v4[1].split('.').map(Number);
    tailGroups = [(bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]];
    name = name.slice(0, name.length - v4[1].length).replace(/:$/, '');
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

/** The IPv4 bytes of an IPv4-mapped IPv6 address (::ffff:a.b.c.d and the
 * ::ffff:0:xxxx:xxxx spelling), or null. */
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
  return parseIpv4Loose(ip.replace(/%.*$/, '')) !== null || expandIpv6(ip) !== null;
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
  const v4 = parseIpv4Loose(ip.replace(/%.*$/, ''));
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
  const ip = String(address).trim();
  const v4 = parseIpv4Loose(ip.replace(/%.*$/, ''));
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
 * in either family; an IPv4-mapped IPv6 address is its IPv4
 * address, as everywhere else here, so ::ffff:10.0.0.0/120 and
 * 10.0.0.0/8 name the same range. Host bits below the prefix are
 * masked off, not an error: 10.0.0.1/8 is the range an operator
 * means by it. parseCidr returns null for text that is not a
 * range, so configuration validation can refuse it by name.
 */
export function parseCidr(text) {
  if (typeof text !== 'string') return null;
  const match = /^(.+)\/(\d{1,3})$/.exec(text.trim());
  if (!match) return null;
  const address = match[1].trim().replace(/^\[(.*)\]$/, '$1');
  let prefix = Number(match[2]);
  const v4 = parseIpv4Loose(address.replace(/%.*$/, ''));
  if (v4) {
    if (prefix > 32) return null;
    return { family: 4, bytes: v4, prefix };
  }
  const groups = expandIpv6(address);
  if (!groups) return null;
  const mapped = ipv4MappedBytes(groups);
  if (mapped) {
    // The mapped prefix counts the 96 mapped bits first.
    if (prefix < 96 || prefix > 128) return null;
    prefix -= 96;
    return { family: 4, bytes: mapped, prefix };
  }
  if (prefix > 128) return null;
  const bytes = [];
  for (const group of groups) bytes.push(group >> 8, group & 0xff);
  return { family: 6, bytes, prefix };
}

/** True when `address` (any spelling) lies in a parsed CIDR range. */
export function ipInCidr(address, cidr) {
  if (typeof address !== 'string' || !cidr) return false;
  const text = address.trim().replace(/^\[(.*)\]$/, '$1');
  let bytes;
  const v4 = parseIpv4Loose(text.replace(/%.*$/, ''));
  if (v4) {
    if (cidr.family !== 4) return false;
    bytes = v4;
  } else {
    const groups = expandIpv6(text);
    if (!groups) return false;
    const mapped = ipv4MappedBytes(groups);
    if (mapped) {
      if (cidr.family !== 4) return false;
      bytes = mapped;
    } else {
      if (cidr.family !== 6) return false;
      bytes = [];
      for (const group of groups) bytes.push(group >> 8, group & 0xff);
    }
  }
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
  return cidrs.some((cidr) => ipInCidr(address, cidr));
}
