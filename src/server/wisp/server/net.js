// DNS resolution and the upstream TCP socket.
//
// Yoroxy patch: lookup returns every answer (all: true) so the caller can
// filter them through the SSRF guard and fall back across addresses;
// identical lookups coalesce, resolver concurrency and the wait queue
// are bounded, each lookup has a deadline, and failures are cached for
// far less time than answers. Connection attempts to the surviving
// addresses start staggered (Happy Eyeballs style) instead of waiting
// for each to fail in turn. The socket keeps the connection alive,
// pauses when its queue or the connection's byte budget says so, and
// resumes when the reason that paused it clears.

import dns from "node:dns/promises";
import net from "node:net";
import { domainToASCII } from "node:url";
import * as logging from "../logging.js";
import { AsyncQueue } from "../websocket.js";
import { options } from "./options.js";

// Resolver concurrency is small: lookups coalesce per name and
// answers cache, so a handful of slots serves page loads, and a
// flood of distinct names queues (bounded, with its own deadline)
// instead of fanning out into the resolver.
const MAX_CONCURRENT_LOOKUPS = 6;
const CONNECT_TIMEOUT_MS = 10_000;
const CONNECT_STAGGER_MS = 250;
const KEEP_ALIVE_MS = 30_000;
// Pause reading from the destination while this much is queued for the
// client on this stream; the connection-wide byte budget can pause it
// sooner. Resume at half.
const RECV_QUEUE_LIMIT_BYTES = 1024 * 1024;

// Insertion order doubles as LRU order: hits re-insert at the back,
// eviction takes from the front.
const dns_cache = new Map(); // normalized hostname -> { expires, addresses } | { expires, error }
const DNS_SWEEP_INTERVAL_MS = 10_000;
let dns_last_sweep = 0;
// Connection attempts per stream are capped: a name with hundreds of
// answers must not fan out into hundreds of sockets.
const MAX_CONNECT_ADDRESSES = 16;
const dns_inflight = new Map(); // normalized hostname -> Promise<string[]>
let lookups_running = 0;
const lookup_waiters = [];

/*
 * Canonical form for cache keys, per-host limits and dialing: trimmed,
 * lower-cased, one trailing dot removed, and IDN names converted to
 * punycode so the Unicode and ASCII spellings of one name are one
 * identity. A name domainToASCII rejects is returned lower-cased as-is;
 * validation (filter.js) refuses it before it gets here.
 */
export function normalize_hostname(hostname) {
  const name = String(hostname).trim().toLowerCase().replace(/\.$/, "");
  if (/^[\x00-\x7f]*$/.test(name)) return name;
  return domainToASCII(name) || name;
}

// A failure caused by this process (the wait queue is full, or a
// deadline passed) says nothing about the name, so it is marked and
// lookup_ip caches it only very briefly: long enough that a flood
// of callers for one name does not each retry at once, short enough
// that a local overload is not inherited for the failure TTL.
const LOCAL_FAILURE_CACHE_MS = 1_000;
function local_lookup_failure(message) {
  const error = new Error(message);
  error.local_failure = true;
  return error;
}

function acquire_lookup_slot() {
  const deadline = performance.now() + options.dns_queue_timeout_ms;
  if (lookups_running < MAX_CONCURRENT_LOOKUPS) {
    lookups_running += 1;
    return Promise.resolve(true);
  }
  if (lookup_waiters.length >= options.dns_max_waiters) return Promise.resolve(false);
  return new Promise((resolve) => {
    const waiter = { resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const index = lookup_waiters.indexOf(waiter);
      if (index !== -1) lookup_waiters.splice(index, 1);
      resolve(false);
    }, Math.max(0, deadline - performance.now()));
    waiter.timer.unref();
    lookup_waiters.push(waiter);
  });
}

function release_lookup_slot() {
  const next = lookup_waiters.shift();
  if (next) {
    clearTimeout(next.timer);
    next.resolve(true); // the slot passes straight to the waiter
  } else {
    lookups_running -= 1;
  }
}

// Expired entries are also dropped on access and by LRU eviction, so
// the full sweep only needs to run occasionally, not on every store.
function sweep_dns_cache(now) {
  if (now - dns_last_sweep < DNS_SWEEP_INTERVAL_MS) return;
  dns_last_sweep = now;
  for (const [key, entry] of dns_cache) {
    if (now > entry.expires) dns_cache.delete(key);
  }
}

async function perform_lookup(hostname) {
  if (!(await acquire_lookup_slot())) {
    throw local_lookup_failure("DNS lookup queue full or timed out");
  }
  // The lookup deadline starts when the lookup does, not when it
  // queued: time spent waiting for a slot is not resolver time.
  const deadline = performance.now() + options.dns_lookup_timeout_ms;
  // The slot is held until the resolver actually answers, even when the
  // caller has already timed out: releasing it early would let timed-out
  // lookups pile up past the concurrency bound inside the resolver.
  const lookup = dns.lookup(hostname, { all: true, order: "verbatim" });
  lookup.then(release_lookup_slot, release_lookup_slot);
  let timer = null;
  try {
    const answers = await Promise.race([
      lookup,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(local_lookup_failure(`DNS lookup for ${hostname} timed out`)),
          Math.max(0, deadline - performance.now()),
        );
        timer.unref();
      }),
    ]);
    const addresses = [...new Set(answers.map((answer) => answer.address))];
    if (addresses.length === 0) throw new Error("address not resolved");
    return addresses;
  } finally {
    clearTimeout(timer);
  }
}

// Every address the hostname resolves to, in resolver order. A literal IP
// answers itself. Throws when resolution fails; failures are cached
// briefly (dns_failure_ttl), answers for dns_ttl.
export async function lookup_ip(hostname) {
  if (net.isIP(hostname)) return [hostname];
  const key = normalize_hostname(hostname);
  const now = performance.now();
  const cached = dns_cache.get(key);
  if (cached && now <= cached.expires) {
    dns_cache.delete(key); // re-insert: most recently used last
    dns_cache.set(key, cached);
    if (cached.error) throw cached.error;
    return cached.addresses;
  }
  if (cached) dns_cache.delete(key);

  let inflight = dns_inflight.get(key);
  if (!inflight) {
    inflight = (async () => {
      try {
        const addresses = await perform_lookup(key);
        logging.debug(`Domain resolved: ${key} -> ${addresses.join(", ")}`);
        store_dns(key, { expires: performance.now() + options.dns_ttl * 1000, addresses });
        return addresses;
      } catch (error) {
        const ttl = error.local_failure
          ? LOCAL_FAILURE_CACHE_MS
          : options.dns_failure_ttl * 1000;
        store_dns(key, { expires: performance.now() + ttl, error });
        throw error;
      } finally {
        dns_inflight.delete(key);
      }
    })();
    dns_inflight.set(key, inflight);
  }
  return inflight;
}

/*
 * Drops a cached answer. Called when every connection attempt to the
 * cached addresses failed: the answer may be stale (the host moved),
 * and keeping it for the full TTL would blackhole the name while a
 * fresh lookup could succeed.
 */
export function evict_dns_cache(hostname) {
  dns_cache.delete(normalize_hostname(hostname));
}

function store_dns(key, entry) {
  sweep_dns_cache(performance.now());
  dns_cache.delete(key); // a refresh counts as use, like a hit
  while (dns_cache.size >= options.dns_cache_size) {
    dns_cache.delete(dns_cache.keys().next().value);
  }
  dns_cache.set(key, entry);
}

/*
 * The addresses actually attempted, capped at MAX_CONNECT_ADDRESSES.
 * Families are interleaved in resolver order so the cap cannot spend
 * every attempt on one family while the other - the one that might
 * work - is cut off entirely.
 */
function select_addresses(addresses) {
  if (addresses.length <= MAX_CONNECT_ADDRESSES) return addresses;
  const queues = [[], []];
  for (const address of addresses) queues[net.isIPv6(address) ? 1 : 0].push(address);
  // The resolver's first answer leads: its family is attempted first,
  // then the families alternate.
  if (net.isIPv6(addresses[0])) queues.reverse();
  const selected = [];
  while (selected.length < MAX_CONNECT_ADDRESSES && (queues[0].length || queues[1].length)) {
    for (const queue of queues) {
      if (queue.length && selected.length < MAX_CONNECT_ADDRESSES) selected.push(queue.shift());
    }
  }
  return selected;
}

export class NodeTCPSocket {
  constructor(port) {
    this.port = port;
    this.socket = null;
    this.connected = false;
    this.destroyed = false;
    this.data_queue = new AsyncQueue();
    // Set by the owning stream: () => true while the connection's
    // byte budget pause is active (hysteresis included). Checked
    // after every chunk and on recv.
    this.budget_pause_active = null;
    // Set by the owning stream: signed queue-byte changes, for the
    // connection's O(1) byte-budget total. Applied to every attempt's
    // queue, so bytes received before an attempt wins already count.
    this.on_queue_bytes = null;
    this.attempts = new Set();
    // The attempt that won connect(); its pause state is the one recv()
    // and budget_cleared() act on.
    this.current_attempt = null;
  }

  /*
   * Connects to one of the addresses (already filtered by the SSRF
   * guard; the hostname is never dialed directly, so DNS cannot answer
   * differently between check and dial). Attempts start staggered: the
   * next address begins CONNECT_STAGGER_MS after the previous, or at
   * once when one fails, and the first to connect wins. Losers are
   * destroyed. Data a winning attempt received before the win is kept
   * in its queue and becomes the stream's queue.
   */
  connect(all_addresses) {
    const addresses = select_addresses(all_addresses);
    if (addresses.length === 0) return Promise.reject(new Error("address not resolved"));
    return new Promise((resolve, reject) => {
      let next_index = 0;
      let failures = 0;
      let last_error = null;
      let settled = false;
      let stagger_timer = null;

      const start_next = () => {
        if (settled || next_index >= addresses.length) return;
        const address = addresses[next_index];
        next_index += 1;
        const attempt = this.connect_one(address);
        this.attempts.add(attempt);
        attempt.promise.then(
          () => {
            if (settled) {
              attempt.socket.destroy();
              return;
            }
            if (this.destroyed) {
              settled = true;
              clearTimeout(stagger_timer);
              attempt.socket.destroy();
              reject(new Error("stream closed while connecting"));
              return;
            }
            settled = true;
            clearTimeout(stagger_timer);
            this.current_attempt = attempt;
            this.socket = attempt.socket;
            this.data_queue = attempt.data_queue;
            this.connected = true;
            for (const other of this.attempts) {
              if (other !== attempt) {
                other.socket.destroy();
                other.data_queue.discard();
              }
            }
            this.attempts.clear();
            resolve();
          },
          (error) => {
            this.attempts.delete(attempt);
            attempt.data_queue.discard();
            failures += 1;
            last_error = error;
            if (settled) return;
            if (this.destroyed) {
              settled = true;
              clearTimeout(stagger_timer);
              reject(new Error("stream closed while connecting"));
              return;
            }
            if (next_index < addresses.length) {
              clearTimeout(stagger_timer);
              start_next();
              schedule_stagger();
            } else if (failures >= addresses.length) {
              settled = true;
              clearTimeout(stagger_timer);
              reject(last_error ?? new Error("address not resolved"));
            }
          },
        );
      };
      const schedule_stagger = () => {
        clearTimeout(stagger_timer);
        if (next_index >= addresses.length) return;
        stagger_timer = setTimeout(() => {
          start_next();
          schedule_stagger();
        }, CONNECT_STAGGER_MS);
        stagger_timer.unref();
      };

      start_next();
      schedule_stagger();
    });
  }

  connect_one(address) {
    const socket = new net.Socket();
    const data_queue = new AsyncQueue();
    data_queue.on_bytes_change = this.on_queue_bytes;
    // Why reading is paused, tracked separately: the per-stream queue
    // limit clears as recv() drains, the connection byte budget clears
    // when the connection says so (budget_cleared), and reading resumes
    // only when neither holds.
    const attempt = { socket, data_queue, promise: null, queue_paused: false, budget_paused: false };
    attempt.promise = new Promise((resolve, reject) => {
      let connected = false;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, KEEP_ALIVE_MS);
      const timer = setTimeout(() => {
        socket.destroy(new Error("connect timed out"));
      }, CONNECT_TIMEOUT_MS);
      timer.unref();
      socket.once("connect", () => {
        clearTimeout(timer);
        connected = true;
        resolve();
      });
      socket.on("data", (data) => {
        data_queue.put(data);
        if (data_queue.bytes >= RECV_QUEUE_LIMIT_BYTES) attempt.queue_paused = true;
        if (this.budget_pause_active && this.budget_pause_active()) attempt.budget_paused = true;
        if (attempt.queue_paused || attempt.budget_paused) socket.pause();
      });
      socket.on("error", (error) => {
        clearTimeout(timer);
        if (!connected) reject(error);
        else if (this.socket === socket) {
          // No destination and no error.message (it can embed the
          // address): warnings are kept, browsing history is not.
          logging.warn_limited(
            "upstream-tcp",
            `tcp stream ended with error - ${error.code || error.name}`,
          );
        }
      });
      socket.on("close", () => {
        clearTimeout(timer);
        if (this.socket === socket) {
          this.socket = null;
          this.connected = false;
          data_queue.close();
        } else if (this.destroyed) {
          data_queue.close();
        }
        if (!connected) reject(new Error("connect closed"));
      });
      socket.connect({ host: address, port: this.port });
    });
    return attempt;
  }

  async recv() {
    const data = await this.data_queue.get();
    const attempt = this.current_attempt;
    if (attempt && this.data_queue.bytes < RECV_QUEUE_LIMIT_BYTES / 2) {
      attempt.queue_paused = false;
      // The budget pause may have cleared while this stream was
      // parked in recv() with an empty queue and no data event to
      // re-check it.
      if (!(this.budget_pause_active && this.budget_pause_active())) attempt.budget_paused = false;
      this.maybe_resume(attempt);
    }
    return data;
  }

  // The connection's byte budget is back under its limit: a socket
  // paused for the budget alone reads again, without waiting for a
  // recv() that may never come because the client is waiting for the
  // very bytes this socket stopped reading.
  // Whether any attempt is paused for the byte budget: the
  // connection notifies only those sockets when the pause clears.
  has_budget_paused() {
    if (this.current_attempt?.budget_paused) return true;
    for (const attempt of this.attempts) if (attempt.budget_paused) return true;
    return false;
  }

  budget_cleared() {
    for (const attempt of this.attempts) {
      attempt.budget_paused = false;
      this.maybe_resume(attempt);
    }
    if (this.current_attempt) {
      this.current_attempt.budget_paused = false;
      this.maybe_resume(this.current_attempt);
    }
  }

  maybe_resume(attempt) {
    if (this.destroyed || attempt.queue_paused || attempt.budget_paused) return;
    if (!attempt.socket.destroyed) attempt.socket.resume();
  }

  // Resolves once the chunk is flushed (or the socket is gone, in which
  // case the stream tasks observe the close through recv()).
  async send(data) {
    const socket = this.socket;
    if (!socket || socket.destroyed) return;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      socket.once("close", done);
      socket.write(data, () => {
        socket.removeListener("close", done);
        done();
      });
    });
  }

  close() {
    this.destroyed = true;
    this.current_attempt = null;
    this.data_queue.discard();
    for (const attempt of this.attempts) {
      attempt.socket.destroy();
      attempt.data_queue.discard();
    }
    this.attempts.clear();
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}
