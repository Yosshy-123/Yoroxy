// Which destinations a stream may reach: the SSRF guard.
//
// Yoroxy patch: an allow-list, not a block-list. Only addresses
// ipaddr.js classifies as unicast are reachable by everyone, and not
// even those when the address is one of this host's own interfaces.
// Loopback, unspecified, private, link-local and carrier-grade NAT
// addresses need the connection's local permission (decided per
// connection by src/server/wisp-gateway.js, default off). Every
// other range ipaddr.js knows is refused for everyone, as is an
// address that does not parse at all: reserved, multicast,
// broadcast, 6to4, Teredo, NAT64/SIIT embeddings (rfc6052), discard,
// benchmarking, documentation, segment routing, the deprecated
// ranges - and the anycast ranges (as112, amt, as112v6), which are
// globally routable but are DNS / multicast-relay infrastructure,
// not web destinations, so they get no exception from the
// allow-list. Anything ipaddr.js classifies in future is refused
// until it is judged here.

import ipaddr from "ipaddr.js";
import os from "node:os";
import { domainToASCII } from "node:url";
import { close_reasons, stream_types } from "../packet.js";
import { options } from "./options.js";

// Destination ports that are never proxied: SMTP and submission
// (25, 465, 587) would turn the server into a spam relay.
const BLOCKED_PORTS = new Set([25, 465, 587]);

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

// Local permission is one flag (see allowed_addresses): loopback and
// private ranges are reachable together or not at all, so the judge
// takes the single allow_local the connection carries.
export function is_ip_blocked(ip_str, allow_local = false) {
  if (typeof ip_str !== "string" || !ipaddr.isValid(ip_str)) return true;
  let ip = ipaddr.parse(ip_str);
  if (ip.range() === "ipv4Mapped") ip = ip.toIPv4Address();
  const range = ip.range();
  if (range === "unicast") return false;
  if (LOOPBACK_RANGES.has(range) || PRIVATE_RANGES.has(range)) return !allow_local;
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
// Empty means every answer is blocked. Local permission is one flag:
// the gateway either lets this connection reach this machine's
// addresses (loopback, private, and its own public addresses) or it
// does not, and no caller needs the ranges separated.
export function allowed_addresses(connection, addresses) {
  const allow_local = connection?.allowLocalTargets ?? false;
  return addresses.filter(
    (ip) => !is_ip_blocked(ip, allow_local) && (allow_local || !is_own_address(ip)),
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
