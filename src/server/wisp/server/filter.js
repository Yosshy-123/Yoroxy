// Which destinations a stream may reach: the SSRF guard.
//
// Yoroxy patch: an allow-list, not a block-list. Only addresses
// ipaddr.js classifies as unicast are reachable by everyone, and not
// even those when the address is one of this host's own interfaces.
// Loopback, private, link-local and carrier-grade NAT addresses are
// separate classes, each reachable only when the connection's
// destination policy allows that class (decided per connection by
// src/server/wisp-gateway.js, default off for all). Cloud metadata
// addresses are refused for every connection, whatever the policy:
// no browsing needs them, and they answer with credentials. Every
// other range ipaddr.js knows is refused for everyone, as is an
// address that does not parse at all: reserved, multicast,
// broadcast, 6to4, Teredo, NAT64/SIIT embeddings (rfc6052), discard,
// benchmarking, documentation, segment routing, the deprecated
// ranges - and the anycast ranges (as112, amt, as112v6), which are
// globally routable but are DNS / multicast-relay infrastructure,
// not web destinations, so they get no exception from the
// allow-list. Anything ipaddr.js classifies in future is refused
// until it is judged here. An operator-configured destination CIDR
// allow-list narrows this further; it never widens it.

import ipaddr from "ipaddr.js";
import os from "node:os";
import { domainToASCII } from "node:url";
import { close_reasons, stream_types } from "../packet.js";
import { options } from "./options.js";
import { ipInAnyCidr } from "../../ip-address.js";

/*
 * Destination ports that are never proxied. A web page reaches
 * HTTP(S) and WebSocket endpoints; it never needs raw access to
 * mail submission (spam relay), remote administration (SSH,
 * telnet, RDP, VNC), file sharing (SMB, NFS, NetBIOS), directory
 * and database services, or unauthenticated infrastructure APIs
 * (Docker, Elasticsearch, Redis, MongoDB, memcached, rpcbind,
 * SNMP). Leaving those open would let anyone use the server to
 * probe and attack third parties' infrastructure. Alternate web
 * ports stay open: sites do serve HTTP from them. Operators can
 * add ports, or replace the open set with an allow list
 * (config.js); the built-in set cannot be unblocked.
 */
const BLOCKED_PORTS = new Set([
  22, 23, 25, 53, 111, 135, 139, 161, 389, 445, 465, 587, 636,
  2049, 2375, 3306, 3389, 5432, 5900, 6379, 9200, 11211, 27017,
]);

/*
 * Cloud instance metadata services. Several sit inside ranges a
 * policy may otherwise open (link-local, private, carrier-grade
 * NAT), so they are named explicitly and refused first.
 */
const METADATA_ADDRESSES = new Set([
  "169.254.169.254", // EC2 / GCP / Azure / OpenStack metadata
  "169.254.170.2", // ECS task metadata
  "100.100.100.200", // Alibaba Cloud metadata
  "fd00:ec2::254", // EC2 metadata over IPv6
]);

function normalized_ip(ip_str) {
  if (typeof ip_str !== "string" || !ipaddr.isValid(ip_str)) return null;
  let ip = ipaddr.parse(ip_str);
  if (ip.range() === "ipv4Mapped") ip = ip.toIPv4Address();
  return ip;
}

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
export function destination_policy(policy) {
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
export function is_valid_hostname(hostname) {
  if (typeof hostname !== "string" || hostname.length === 0) return false;
  // Length and percent are judged on the raw name, before any
  // conversion: a CONNECT frame can carry a megabyte of hostname,
  // and domainToASCII on it is work spent on a name that can never
  // be valid (the encoded form is never shorter than the raw one).
  // A percent is never part of a DNS name; in an address it would be
  // a zone id, which names a local interface, not a destination.
  if (hostname.length > 253 || hostname.includes("%")) return false;
  let name = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (!/^[\x00-\x7f]*$/.test(name)) {
    name = domainToASCII(name);
    if (!name) return false;
  }
  if (name.length === 0 || name.length > 253) return false;
  const label = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/i;
  return name.split(".").every((part) => label.test(part));
}

/*
 * Whether one destination address is refused for a connection
 * with this destination policy (see destination_policy). Metadata
 * addresses are refused before the policy is consulted, and an
 * operator CIDR allow-list, when given, must also contain the
 * address: it narrows, never widens.
 */
export function is_ip_blocked(ip_str, policy = false, destination_cidrs = null) {
  const ip = normalized_ip(ip_str);
  if (ip === null) return true;
  if (METADATA_ADDRESSES.has(ip.toString().toLowerCase())) return true;
  if (destination_cidrs && !ipInAnyCidr(ip.toString(), destination_cidrs)) return true;
  const range = ip.range();
  if (range === "unicast") return false;
  const address_class = RANGE_CLASS[range];
  if (address_class) return !destination_policy(policy)[address_class];
  return true;
}

// Checks that need no DNS answer: stream type, port, hostname shape.
// Returns a close reason, or 0 when the stream may proceed to lookup.
// Run before the hostname is logged or resolved, so a malformed name
// reaches neither the log nor the resolver.
export function check_stream_request(type, hostname, port, port_policy = null) {
  if (type !== stream_types.TCP) return close_reasons.HostBlocked; // UDP streams are disabled
  if (!Number.isInteger(port) || port < 1 || port > 65535) return close_reasons.InvalidInfo;
  if (BLOCKED_PORTS.has(port)) return close_reasons.HostBlocked;
  if (port_policy?.blocked?.includes(port)) return close_reasons.HostBlocked;
  if (port_policy?.allowed && !port_policy.allowed.includes(port)) return close_reasons.HostBlocked;
  if (typeof hostname !== "string" || hostname.length > 253 || hostname.includes("%")) {
    return close_reasons.InvalidInfo;
  }
  if (!ipaddr.isValid(hostname) && !is_valid_hostname(hostname)) return close_reasons.InvalidInfo;
  return 0;
}

/*
 * This host's own interface addresses, refreshed occasionally. A
 * destination that is one of them reaches this machine itself even
 * though the address is globally routable, so for a connection
 * without local permission it is refused like a loopback address:
 * the SSRF guard is about reaching this machine, not about which
 * range the address sits in.
 */
let own_addresses = new Set();
let own_addresses_at = 0;
function ownAddressSet() {
  const now = performance.now();
  if (now - own_addresses_at < 30_000) return own_addresses;
  own_addresses_at = now;
  const found = new Set();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      let ip = entry.address;
      if (ipaddr.isValid(ip)) {
        let parsed = ipaddr.parse(ip);
        if (parsed.range() === "ipv4Mapped") parsed = parsed.toIPv4Address();
        ip = parsed.toString();
      }
      found.add(ip.toLowerCase());
    }
  }
  own_addresses = found;
  return found;
}

function is_own_address(ip_str) {
  if (!ipaddr.isValid(ip_str)) return false;
  let parsed = ipaddr.parse(ip_str);
  if (parsed.range() === "ipv4Mapped") parsed = parsed.toIPv4Address();
  return ownAddressSet().has(parsed.toString().toLowerCase());
}

// The addresses from a DNS answer this connection may actually dial.
// Empty means every answer is blocked. The connection carries its
// destination policy (destinationPolicy, or the allowLocalTargets
// boolean shorthand) and the operator's destination CIDR
// allow-list, if any; this host's own interface addresses need
// the policy's ownAddress class like any other non-public class.
export function allowed_addresses(connection, addresses) {
  const policy = destination_policy(connection?.destinationPolicy ?? connection?.allowLocalTargets ?? false);
  const cidrs = connection?.destinationCidrs ?? null;
  return addresses.filter(
    (ip) => !is_ip_blocked(ip, policy, cidrs) && (policy.ownAddress || !is_own_address(ip)),
  );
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
