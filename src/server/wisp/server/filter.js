// Which destinations a stream may reach: the SSRF guard.
//
// Yoroxy patch: an allow-list, not a block-list. Only globally routable
// unicast addresses are reachable by everyone. Loopback / unspecified
// need the connection's loopback permission, private / link-local /
// carrier-grade NAT need its private permission (both decided per
// connection by src/server/wisp-gateway.js, default off). Every other
// range ipaddr.js knows - reserved, multicast, broadcast, 6to4, Teredo,
// NAT64/SIIT embeddings (rfc6052), discard, benchmarking, documentation,
// and anything added later - is refused for everyone, as is an address
// that does not parse at all.

import ipaddr from "ipaddr.js";
import { domainToASCII } from "node:url";
import { close_reasons, stream_types } from "../packet.js";
import { options } from "./options.js";

// Destination ports that are never proxied: SMTP submission would turn
// the server into a spam relay.
const BLOCKED_PORTS = new Set([25, 587]);

const LOOPBACK_RANGES = new Set(["loopback", "unspecified"]);
const PRIVATE_RANGES = new Set(["private", "uniqueLocal", "linkLocal", "carrierGradeNat"]);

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
  let name = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (!/^[\x00-\x7f]*$/.test(name)) {
    name = domainToASCII(name);
    if (!name) return false;
  }
  if (name.length === 0 || name.length > 253) return false;
  const label = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/i;
  return name.split(".").every((part) => label.test(part));
}

export function is_ip_blocked(ip_str, allow_private = false, allow_loopback = false) {
  if (typeof ip_str !== "string" || !ipaddr.isValid(ip_str)) return true;
  let ip = ipaddr.parse(ip_str);
  if (ip.range() === "ipv4Mapped") ip = ip.toIPv4Address();
  const range = ip.range();
  if (range === "unicast") return false;
  if (LOOPBACK_RANGES.has(range)) return !allow_loopback;
  if (PRIVATE_RANGES.has(range)) return !allow_private;
  return true;
}

// Checks that need no DNS answer: stream type, port, hostname shape.
// Returns a close reason, or 0 when the stream may proceed to lookup.
// Run before the hostname is logged or resolved, so a malformed name
// reaches neither the log nor the resolver.
export function check_stream_request(type, hostname, port) {
  if (type !== stream_types.TCP) return close_reasons.HostBlocked; // UDP streams are disabled
  if (!Number.isInteger(port) || port < 1 || port > 65535) return close_reasons.InvalidInfo;
  if (BLOCKED_PORTS.has(port)) return close_reasons.HostBlocked;
  if (!ipaddr.isValid(hostname) && !is_valid_hostname(hostname)) return close_reasons.InvalidInfo;
  return 0;
}

// The addresses from a DNS answer this connection may actually dial.
// Empty means every answer is blocked.
export function allowed_addresses(connection, addresses) {
  const allow_private = connection?.allowPrivateIps ?? false;
  const allow_loopback = connection?.allowLoopbackIps ?? false;
  return addresses.filter((ip) => !is_ip_blocked(ip, allow_private, allow_loopback));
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
