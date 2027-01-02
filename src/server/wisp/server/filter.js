// SPDX-License-Identifier: LGPL-3.0-or-later

// Which destinations a stream may reach: the SSRF guard.
//
// Yoroxy patch: an allow-list, not a block-list. Only addresses
// ipaddr.js classifies as unicast are reachable by everyone - for
// IPv6, only inside the global unicast range 2000::/3, since
// ipaddr.js puts every IPv6 address it has no named range for in
// its unicast bucket, allocated or not - and not even those when
// the address is one of this host's own interfaces. Loopback,
// private, link-local and carrier-grade NAT addresses are
// separate classes, each reachable only when the connection's
// destination policy allows that class (decided per connection by
// src/server/wisp-gateway.js, default off for all). Cloud metadata
// and platform endpoint addresses are refused for every
// connection, whatever the policy: no browsing needs them, and
// the metadata services answer with credentials. Every
// other range ipaddr.js knows is refused for everyone, as is an
// address that does not parse at all: reserved, multicast,
// broadcast, 6to4, Teredo, NAT64 embeddings (rfc6052), the
// deprecated IPv4-compatible embeddings (::/96 except :: and ::1,
// which ipaddr.js does not classify as their own range), discard,
// benchmarking, documentation, segment routing, the deprecated
// ranges - and the anycast ranges ipaddr.js classifies as such
// (as112, amt, as112v6), which are globally routable but are DNS /
// multicast-relay infrastructure, not web destinations, so they
// get no exception from the allow-list. An anycast range it
// classifies as ordinary unicast (192.12.109.0/24) is treated as
// unicast: the guard follows the library's classification rather
// than carrying its own range table beside it. Anything ipaddr.js
// classifies in future is refused
// until it is judged here. IPv4-mapped and SIIT embeddings
// (::ffff:0:0/96 and ::ffff:0:0:0/96) are not refused as ranges:
// they are unwrapped to the embedded IPv4 address and judged as
// that address - its class, the metadata list, the CIDR list -
// exactly as a literal destination is normalized before lookup
// (ip-address.js), so the arrival path cannot change the answer.
// An operator-configured destination CIDR allow-list narrows
// this further; it never widens it.

import ipaddr from "ipaddr.js";
import os from "node:os";
import { domainToASCII } from "node:url";
import { close_reasons, stream_types } from "../packet.js";
import { options } from "./options.js";
import { cidrInterval, ipInAnyCidr, isIpv4CompatibleAddress } from "../../ip-address.js";

/*
 * Destination ports that are never proxied. A web page reaches
 * HTTP(S) and WebSocket endpoints; it never needs raw access to
 * mail submission (spam relay), remote administration (SSH,
 * telnet, RDP, VNC, WinRM), file sharing (SMB, NFS, NetBIOS),
 * directory and database services, unauthenticated
 * infrastructure APIs (Docker, Elasticsearch, Redis, MongoDB,
 * memcached, rpcbind, SNMP, etcd, kubelet), or the debugging
 * endpoints on their conventional default ports: Chrome
 * DevTools Protocol on 9222, the Node inspector on 9229,
 * JDWP on 5005 and debugpy on 5678, all without
 * authentication, where connecting is code execution. The
 * Node inspector is also one a process can end up listening
 * on without its operator choosing a port: SIGUSR1 opens it
 * there unless the process handles the signal, as
 * lifecycle.js does for this one; another process on a host
 * this proxy may reach gets no such protection from that.
 * Leaving those open would let anyone use the server to probe
 * and attack third parties' infrastructure. The set names
 * each service's conventional ports - the plain and TLS
 * forms where both are conventional, as with WinRM and the
 * LDAP global catalog - not every port a service could be
 * moved to. Alternate web ports stay open: sites do serve
 * HTTP from them. Operators
 * can add ports, or replace the open set with an allow list
 * (config.js); the built-in set cannot be unblocked. Exported
 * for config.js, which drops these ports from both operator
 * lists so the counts the start-up log prints are the
 * effective ones; this set is the one definition.
 */
export const BLOCKED_PORTS = new Set([
  22, 23, 25, 53, 111, 135, 139, 161, 389, 445, 465, 587, 636,
  1433, 2049, 2375, 2379, 3268, 3269, 3306, 3389, 5005, 5432,
  5678, 5900, 5985, 5986, 6379, 9200, 9222, 9229, 10250, 11211,
  27017,
]);

/*
 * Cloud instance metadata services, and platform endpoints that
 * are not metadata: the Azure WireServer, which answers the host
 * node a VM runs on, and Oracle's private DNS resolver endpoint.
 * Several sit inside ranges a policy may otherwise open
 * (link-local, private, carrier-grade NAT), and the WireServer
 * address is ordinary unicast, so they are named explicitly and
 * refused first.
 */
const METADATA_ADDRESSES = new Set([
  "169.254.169.254", // EC2 / GCP / Azure / OpenStack metadata
  "169.254.170.2", // ECS task metadata
  "169.254.170.23", // EKS Pod Identity credentials
  "100.100.100.200", // Alibaba Cloud metadata
  "168.63.129.16", // Azure WireServer platform endpoint
  "169.254.0.23", // Tencent Cloud metadata
  "169.254.42.42", // Scaleway metadata
  "fd00:42::42", // Scaleway metadata over IPv6
  "fd00:ec2::254", // EC2 metadata over IPv6
  "fd00:ec2::23", // EKS Pod Identity credentials over IPv6
  "fd20:ce::254", // GCP metadata over IPv6
  "fd00:a9fe:a9fe::1", // Linode / OpenStack metadata over IPv6
  "fe80::a9fe:a9fe", // Linode / OpenStack metadata over IPv6
  "fd00:baba::254", // Alibaba Cloud metadata over IPv6
  "fd00:c1::a9fe:a9fe", // Oracle platform endpoint (private DNS resolver)
]);

/*
 * One address as judged everywhere in this file: an IPv4-mapped
 * or SIIT embedding is its embedded IPv4 address (the last 32
 * bits in both forms), as ip-address.js normalizes a literal
 * destination. ipaddr.js converts only the mapped form, so the
 * SIIT form (rfc6145) is built from its last two groups here.
 * A zone id names the local interface a DNS answer is reached
 * through, not part of the address: it is set aside before
 * judging, or a metadata or own-interface address spelled with
 * one would compare as a different address from the lists
 * below, which name addresses alone. The answer keeps its own
 * spelling for the dial (allowed_addresses), zone and all.
 * Null when the text is not an address at all.
 */
function normalized_ip(ip_str) {
  if (typeof ip_str !== "string" || !ipaddr.isValid(ip_str)) return null;
  const zone = ip_str.indexOf("%");
  let ip = ipaddr.parse(zone === -1 ? ip_str : ip_str.slice(0, zone));
  const range = ip.range();
  if (range === "ipv4Mapped" || range === "rfc6145") {
    const [high, low] = ip.parts.slice(6);
    ip = new ipaddr.IPv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
  }
  return ip;
}

// Exported for tests alone; production judges metadata
// addresses through is_candidate_blocked below.
export function is_metadata_address(ip_str) {
  const ip = normalized_ip(ip_str);
  return ip !== null && METADATA_ADDRESSES.has(ip.toString().toLowerCase());
}

/*
 * The destination classes a connection may reach, as separate
 * flags: loopback (this machine), private (RFC 1918 and unique
 * local), linkLocal, carrierGradeNat, and ownAddress (this host's
 * public interface addresses, which reach this machine without
 * being loopback). `policy` may be that object, or the boolean
 * allow-local shorthand (true: every class, false: none) that
 * callers without a finer distinction use.
 */
function destination_policy(policy) {
  if (policy === true) {
    return { loopback: true, private: true, linkLocal: true, carrierGradeNat: true, ownAddress: true };
  }
  if (!policy || typeof policy !== "object") {
    return { loopback: false, private: false, linkLocal: false, carrierGradeNat: false, ownAddress: false };
  }
  return {
    loopback: Boolean(policy.loopback),
    private: Boolean(policy.private),
    linkLocal: Boolean(policy.linkLocal),
    carrierGradeNat: Boolean(policy.carrierGradeNat),
    ownAddress: Boolean(policy.ownAddress),
  };
}

const RANGE_CLASS = {
  loopback: "loopback",
  // 0.0.0.0 / :: dial this machine on common stacks, so the
  // unspecified addresses are judged with loopback.
  unspecified: "loopback",
  private: "private",
  uniqueLocal: "private",
  linkLocal: "linkLocal",
  carrierGradeNat: "carrierGradeNat",
};

/*
 * Test if a hostname may be resolved. IDN names are converted to
 * punycode first (the Unicode and ASCII spellings are the same name),
 * a trailing dot is allowed, and underscores are accepted in labels:
 * resolvers handle them, internal names use them, and refusing them
 * would only break legitimate destinations - the SSRF decision is made
 * on the resolved addresses, not on the name's shape.
 */
function is_valid_hostname(hostname) {
  if (typeof hostname !== "string" || hostname.length === 0) return false;
  // Length is judged on the raw name with a trailing dot set
  // aside - the dot is not part of the 253 characters a name
  // may hold, so a 253-character name spelled with one is the
  // same name - and before any conversion, bounding the input
  // domainToASCII is asked to convert. A raw spelling over the
  // limit is therefore refused even when IDNA mapping would
  // remove ignored code points and produce a shorter encoded
  // name; the encoded spelling is judged by the same bound. A
  // CONNECT hostname too long to decode to a valid name at all
  // never reaches here as a string (packet.js).
  // A percent is never part of a DNS name; in an address it would be
  // a zone id, which names a local interface, not a destination.
  let name = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (name.length > 253 || hostname.includes("%")) return false;
  // eslint-disable-next-line no-control-regex -- the ASCII range is the point
  if (!/^[\x00-\x7f]*$/.test(name)) {
    name = domainToASCII(name);
    if (!name) return false;
  }
  if (name.length === 0 || name.length > 253) return false;
  const label = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/i;
  return name.split(".").every((part) => label.test(part));
}

/*
 * One candidate address, parsed once for every judgement made
 * on it - the class rules below and the own-address check at
 * the end of this file. The
 * IPv4-compatible embedding is judged on the original spelling,
 * before normalization would unwrap the dotted form as
 * IPv4-mapped, and kept as a flag on the candidate; `canonical`
 * is the normalized spelling both the metadata set and the
 * own-address set compare against. Null when the text is not an
 * address at all.
 */
function parse_candidate(ip_str) {
  if (isIpv4CompatibleAddress(ip_str)) return { compatible: true, ip: null, canonical: null };
  const ip = normalized_ip(ip_str);
  if (ip === null) return null;
  return { compatible: false, ip, canonical: ip.toString().toLowerCase() };
}

/*
 * Whether one parsed candidate is refused for a connection
 * whose destination policy is already normalized
 * (destination_policy): the policy object is built once per
 * connection answer, not rebuilt per candidate. Metadata and
 * IPv4-compatible addresses are refused before the policy is
 * consulted, and an operator CIDR allow-list, when given, must
 * also contain the address: it narrows, never widens.
 */
function is_candidate_blocked(candidate, policy, destination_cidrs) {
  if (candidate === null || candidate.compatible) return true;
  if (METADATA_ADDRESSES.has(candidate.canonical)) return true;
  if (destination_cidrs && !ipInAnyCidr(candidate.canonical, destination_cidrs)) return true;
  const range = candidate.ip.range();
  if (range === "unicast") {
    // ipaddr.js has no named range for most of the IPv6 space,
    // so its unicast bucket also holds addresses outside
    // the global unicast range 2000::/3 (1fff::1, 4000::1,
    // 8000::1, ...). Those are not web destinations and are
    // refused for everyone, like the
    // reserved ranges; IPv4-mapped and SIIT candidates were
    // unwrapped to IPv4 before this judgement.
    return candidate.ip.kind() === "ipv6" && (candidate.ip.parts[0] & 0xe000) !== 0x2000;
  }
  const address_class = RANGE_CLASS[range];
  if (address_class) return !policy[address_class];
  return true;
}

// Exported for tests alone; production judges candidates
// through allowed_addresses below.
export function is_ip_blocked(ip_str, policy = false, destination_cidrs = null) {
  return is_candidate_blocked(
    parse_candidate(ip_str),
    destination_policy(policy),
    destination_cidrs,
  );
}

/*
 * Whether any address in an operator CIDR allow-list is one a
 * connection with this destination policy could actually dial:
 * the start-up warning (start.js) for a list that narrows the
 * proxy to nothing - ranges wholly inside a class the policy
 * does not open, or inside the always-refused ranges and
 * addresses. Judged on intervals, not sampled addresses: a
 * range that straddles a class boundary (10.0.0.0/7 holds
 * private and public addresses) is reachable by its public
 * part, and a range holding only a metadata address is not,
 * however the class around it is opened.
 *
 * The allowed space is built from ipaddr.js's own special-range
 * table - the same classification is_candidate_blocked judges
 * by, read from the library rather than copied here, so the
 * warning cannot drift from the guard: unicast is what no
 * special range claims (for IPv6, inside 2000::/3 as above),
 * an opened class adds its ranges back, and the metadata
 * addresses, the IPv4-compatible embeddings (::/96 past :: and
 * ::1, which are the unspecified and loopback addresses) and -
 * without the ownAddress class - this host's own interface
 * addresses are cut out, as the guard cuts them. The own
 * addresses are read when this is called (start-up): the guard
 * re-reads them per DNS answer, so an interface address
 * assigned later can still empty a list this judged reachable,
 * and one removed later can refill a list it judged empty -
 * the warning is a start-up snapshot, like the log line it
 * rides with.
 */
function subtract_intervals(intervals, cuts) {
  let remaining = intervals;
  for (const [cut_start, cut_end] of cuts) {
    const next = [];
    for (const [start, end] of remaining) {
      if (cut_end <= start || cut_start >= end) {
        next.push([start, end]);
        continue;
      }
      if (start < cut_start) next.push([start, cut_start]);
      if (cut_end < end) next.push([cut_end, end]);
    }
    remaining = next;
  }
  return remaining;
}

function address_interval(ip) {
  const bytes = ip.kind() === "ipv4"
    ? ip.octets
    : ip.parts.flatMap((part) => [part >> 8, part & 0xff]);
  return cidrInterval({
    family: ip.kind() === "ipv4" ? 4 : 6,
    bytes,
    prefix: ip.kind() === "ipv4" ? 32 : 128,
  });
}

function allowed_intervals(family, policy) {
  const bits = family === 4 ? 32 : 128;
  const special_ranges = family === 4
    ? ipaddr.IPv4.prototype.SpecialRanges
    : ipaddr.IPv6.prototype.SpecialRanges;
  const special = [];
  for (const [name, ranges] of Object.entries(special_ranges)) {
    // One [address, prefix] pair, or a list of them.
    for (const [address, prefix] of Array.isArray(ranges[0]) ? ranges : [ranges]) {
      special.push({
        name,
        interval: cidrInterval({
          family,
          bytes: family === 4
            ? address.octets
            : address.parts.flatMap((part) => [part >> 8, part & 0xff]),
          prefix,
        }),
      });
    }
  }
  let allowed = subtract_intervals(
    [[0n, 1n << BigInt(bits)]],
    special.map(({ interval }) => interval),
  );
  if (family === 6) {
    // Unicast only inside the global unicast range 2000::/3,
    // as in is_candidate_blocked.
    allowed = subtract_intervals(allowed, [
      [0n, 0x2000n << 112n],
      [0x4000n << 112n, 1n << 128n],
    ]);
  }
  for (const { name, interval } of special) {
    const address_class = RANGE_CLASS[name];
    if (address_class && policy[address_class]) allowed.push(interval);
  }
  const cuts = [];
  for (const address of METADATA_ADDRESSES) {
    const ip = normalized_ip(address);
    if ((ip.kind() === "ipv4" ? 4 : 6) === family) cuts.push(address_interval(ip));
  }
  if (family === 6) cuts.push([2n, 1n << 32n]); // IPv4-compatible, past :: and ::1
  if (!policy.ownAddress) {
    for (const address of ownAddressSet()) {
      const ip = normalized_ip(address);
      if (ip && (ip.kind() === "ipv4" ? 4 : 6) === family) {
        cuts.push(address_interval(ip));
      }
    }
  }
  return subtract_intervals(allowed, cuts);
}

export function destination_cidrs_reachable(destination_cidrs, policy = false) {
  const normalized = destination_policy(policy);
  const allowed_by_family = new Map();
  for (const cidr of destination_cidrs) {
    if (!allowed_by_family.has(cidr.family)) {
      allowed_by_family.set(cidr.family, allowed_intervals(cidr.family, normalized));
    }
    const [start, end] = cidrInterval(cidr);
    const reachable = allowed_by_family.get(cidr.family)
      .some(([allowed_start, allowed_end]) => start < allowed_end && allowed_start < end);
    if (reachable) return true;
  }
  return false;
}

// Checks that need no DNS answer: stream type, port, hostname shape.
// Returns a close reason, or 0 when the stream may proceed to lookup.
// Run before the hostname is logged or resolved, so a malformed name
// reaches neither the log nor the resolver.
export function check_stream_request(type, hostname, port, port_policy = null) {
  // Validity first, blocked-ness second: a request that is not
  // even well-formed (an undefined stream type, a port outside
  // 1-65535, a hostname that is not a name) is InvalidInfo
  // whatever else it also is, so dressing a malformed request
  // as UDP or aiming it at a blocked port cannot turn a counted
  // protocol violation into a HostBlocked refusal. Only a
  // well-formed request reaches the blocked judgements: UDP
  // (this relay carries TCP only), a blocked port, or a port
  // outside the operator's policy - declined, and charged to
  // the CONNECT bucket like a request that proceeds
  // (connection.js).
  if (type !== stream_types.TCP && type !== stream_types.UDP) return close_reasons.InvalidInfo;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return close_reasons.InvalidInfo;
  // The length bound is the name's 253 characters with a
  // trailing dot set aside, as is_valid_hostname judges it:
  // the dot alone does not make a name too long.
  if (typeof hostname !== "string" || hostname.includes("%") ||
      hostname.length - (hostname.endsWith(".") ? 1 : 0) > 253) {
    return close_reasons.InvalidInfo;
  }
  // Hostname shape first: most destinations are names, and
  // judging one as an address first pays ipaddr.js a parse
  // attempt that fails (measured an order of magnitude dearer
  // than the shape check), while an IPv4 literal passes the
  // shape check as numeric labels and an IPv6 literal fails it
  // on its colons at once. The judgement is the same either
  // way: a name, or an address literal, or InvalidInfo. An IPv6
  // literal may arrive bracketed, as it stands in a URL: the
  // transport hands the host over in that form, so the brackets
  // are accepted here and removed by normalize_hostname
  // (net.js) before lookup; the address inside is then judged
  // by the same allow-list as the bare spelling. A bracketed
  // IPv4 address is not a form any URL takes and stays invalid.
  const bracketed_ipv6 = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : null;
  if (!is_valid_hostname(hostname) && !ipaddr.isValid(hostname) &&
      !(bracketed_ipv6 !== null && bracketed_ipv6.includes(":") &&
        ipaddr.isValid(bracketed_ipv6))) {
    return close_reasons.InvalidInfo;
  }
  if (type === stream_types.UDP) return close_reasons.HostBlocked;
  if (BLOCKED_PORTS.has(port)) return close_reasons.HostBlocked;
  if (port_policy?.blocked?.includes(port)) return close_reasons.HostBlocked;
  if (port_policy?.allowed && !port_policy.allowed.includes(port)) return close_reasons.HostBlocked;
  return 0;
}

/*
 * This host's own interface addresses. A destination that is one
 * of them reaches this machine itself even though the address is
 * globally routable, so for a connection without local permission
 * it is refused like a loopback address: the SSRF guard is about
 * reaching this machine, not about which range the address sits
 * in.
 *
 * The set is read fresh, never cached: an address assigned since
 * a cached copy was taken (DHCP, a VPN coming up) is exactly the
 * one a stale set would wave through as ordinary unicast. The
 * enumeration is paid only when a candidate actually reaches the
 * own-address check below - a candidate the class rules already
 * refused, and a connection allowed its own addresses, never pay
 * it - and once per DNS answer, not once per address in it. That
 * bounds it to one enumeration per stream that gets this far,
 * beside the DNS lookup and TCP connect the stream is already
 * paying for.
 */
function ownAddressSet() {
  const found = new Set();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      // An IPv4 interface address arrives from the OS already
      // in the canonical dotted-quad form a candidate's
      // canonical spelling takes, so it needs no parse to
      // compare equal; the family says which entries those are.
      // An IPv6 entry is still parsed (normalized_ip): its
      // spelling is canonicalized (compression, case) and an
      // IPv4-mapped or SIIT entry unwraps to the IPv4 address
      // a candidate would name. An entry that does not parse
      // is kept as spelled, lowercased, as before.
      if (entry.family === "IPv4") {
        found.add(entry.address.toLowerCase());
        continue;
      }
      const parsed = normalized_ip(entry.address);
      found.add((parsed ? parsed.toString() : entry.address).toLowerCase());
    }
  }
  return found;
}

// The addresses from a DNS answer this connection may actually dial.
// Empty means every answer is blocked. The connection carries its
// destination policy (destinationPolicy, or the allowLocalTargets
// boolean shorthand) and the operator's destination CIDR
// allow-list, if any. This host's own interface addresses need
// two things open, not one: their own class (loopback, private,
// link-local, carrier-grade NAT, or ordinary unicast, which is
// always open) under the class rules, and the policy's
// ownAddress class here. ownAddress alone reaches only an own
// unicast address; an own private address under a policy that
// opens ownAddress but not private is still refused, as is an
// own unicast address under a policy that does not open
// ownAddress.
// Each candidate is parsed once (parse_candidate) and that parse
// serves both the class rules and the own-address comparison;
// the addresses returned are the answer's own spellings.
export function allowed_addresses(connection, addresses) {
  const policy = destination_policy(connection?.destinationPolicy ?? connection?.allowLocalTargets ?? false);
  const cidrs = connection?.destinationCidrs ?? null;
  const candidates = [];
  for (const address of addresses) {
    const candidate = parse_candidate(address);
    if (!is_candidate_blocked(candidate, policy, cidrs)) {
      candidates.push({ address, canonical: candidate.canonical });
    }
  }
  if (policy.ownAddress || candidates.length === 0) {
    return candidates.map((candidate) => candidate.address);
  }
  const own_addresses = ownAddressSet();
  return candidates
    .filter((candidate) => !own_addresses.has(candidate.canonical))
    .map((candidate) => candidate.address);
}

// Stream-count limits for one connection, counted before the new stream
// is added (streams still connecting are already in the map, so they
// count). `hostname` is the normalized destination name.
export function check_stream_limits(connection, hostname) {
  if (connection.streams.size >= options.stream_limit_total) {
    return close_reasons.ConnThrottled;
  }
  let per_host = 0;
  for (const stream of connection.streams.values()) {
    if (stream.hostname === hostname) {
      per_host += 1;
      if (per_host >= options.stream_limit_per_host) return close_reasons.ConnThrottled;
    }
  }
  return 0;
}
