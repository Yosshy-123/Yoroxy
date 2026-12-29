// SPDX-License-Identifier: LGPL-3.0-or-later

// DNS resolution and the upstream TCP socket.
//
// Yoroxy patch: lookup returns every answer (all: true) so the caller can
// filter them through the SSRF guard and fall back across addresses;
// identical lookups coalesce, resolver concurrency and the wait queue
// are bounded overall and per client (the caller passes its client
// key, so one client cannot hold every resolver slot or fill the
// wait queue), each lookup has a deadline, and failures are cached
// for far less time than answers. Connection attempts to the
// surviving addresses start staggered (Happy Eyeballs style) instead
// of waiting for each to fail in turn, and every simultaneous
// attempt beyond the first spends a unit of the gateway's
// connecting budget (options.js), so attempts are bounded in total,
// not only per stream. The socket keeps the connection alive
// and reads in paused mode, pulling only what its queue limit
// and the byte-budget headroom allow (pump_attempt), so the
// counted total is not carried past a budget by a chunk per
// stream already in hand. It is half-open
// capable (allowHalfOpen): a destination FIN closes the receive
// queue for draining but does not FIN the write side back, so DATA
// still queued for the destination can be written after its EOF and
// FIN follows that tail (end, connection.js begin_drain); destroy
// (close) remains the immediate teardown for every other ending.

import dns from "node:dns/promises";
import net from "node:net";
import { domainToASCII } from "node:url";
import * as logging from "../logging.js";
import { AsyncQueue } from "../websocket.js";
import { options } from "./options.js";
import { count } from "../../metrics.js";
import { isIpAddress, normalizeIpExact } from "../../ip-address.js";

// Resolver concurrency: lookups coalesce per name and answers
// cache, so the slots serve distinct names only. A client key is
// an egress address, and behind shared NAT that is a whole school
// or office browsing at once, so the pool and the wait queue are
// sized for many simultaneous page loads, while one client may
// still hold only a bounded share of the slots and the queue: a
// flood of distinct names from one client delays its own lookups,
// not everyone else's. Waiters are granted to the client holding
// the fewest slots first (arrival order within that), so a client
// that queued a burst does not keep the pool while a client with
// one lookup waits behind the whole burst.
const MAX_CONCURRENT_LOOKUPS = 16;
const MAX_LOOKUPS_PER_CLIENT = 6;
const MAX_LOOKUP_WAITERS_PER_CLIENT = 64;
const CONNECT_TIMEOUT_MS = 10_000;
const CONNECT_STAGGER_MS = 250;
const KEEP_ALIVE_MS = 30_000;
// Pause reading from the destination while this much is queued for the
// client on this stream; the connection-wide byte budget can pause it
// sooner. Resume at half. The chunk count pauses it too: a destination
// sending a byte at a time makes one queued chunk object per byte, so
// the byte limit alone let the queue hold tens of thousands of chunk
// objects (megabytes of heap) for a few tens of kilobytes counted -
// the same shape the send queue's packet cap (connection.js put_data)
// and the deadline accounting's chunk cap (create-server.js
// MAX_UNACCOUNTED_CHUNKS) already bound. 1024 is the same order as
// that cap, a design choice: a consumer that keeps up never lets the
// queue near it however the destination chunks its writes, and one
// that does not is paused with at most this many chunk objects held.
const RECV_QUEUE_LIMIT_BYTES = 1024 * 1024;
const RECV_QUEUE_LIMIT_CHUNKS = 1024;
// One pull read, and the socket's readable buffer size: the
// chunk a stream task forwards as one DATA packet, and the
// most the socket itself buffers uncounted per stream while
// its queue is full or the budget is. 64 KiB is the chunk
// size flowing reads delivered, so packetisation is
// unchanged. Below the minimum, headroom is not worth a read:
// reading a few bytes at a time into tiny DATA packets while
// the budget drains is churn, so the socket waits for the
// budget hysteresis to clear instead (connection.js
// note_budget_waiting). A design choice, a quarter of a
// chunk: the wait ends at the resume fraction, where the
// headroom is megabytes, so the minimum only decides where
// reading stops, not where it resumes.
const RECV_READ_CHUNK_BYTES = 64 * 1024;
const RECV_MIN_BUDGET_READ_BYTES = 16 * 1024;

// Insertion order doubles as LRU order: hits re-insert at the back,
// eviction takes from the front.
const dns_cache = new Map(); // normalized hostname -> { expires, addresses } | { expires, error }
const DNS_SWEEP_INTERVAL_MS = 10_000;
let dns_last_sweep = 0;
// Connection attempts per stream are capped: a name with hundreds of
// answers must not fan out into hundreds of sockets.
const MAX_CONNECT_ADDRESSES = 16;
const dns_inflight = new Map(); // normalized hostname -> Promise<string[]>

/*
 * Canonical form for cache keys, per-host limits and dialing:
 * lower-cased, one trailing dot removed, and IDN names converted to
 * punycode so the Unicode and ASCII spellings of one name are one
 * identity. An address literal is canonicalized the same way
 * (ip-address.js): 127.1, 0177.0.0.1, 2130706433, ::ffff:127.0.0.1
 * and 127.0.0.1 are one destination, and keying per-host limits or
 * the DNS cache by spelling would let each spelling hold its own
 * share. A bracketed IPv6 literal - the form the transport hands
 * over for a URL host - canonicalizes to the same address as the
 * bare spelling (filter.js accepts that form, and only that
 * bracketed form). A zone-id spelling is not canonicalized:
 * validation refuses it as a destination, and a zone names an
 * interface, not just an address. A name domainToASCII
 * rejects is returned lower-cased as-is; validation refuses it
 * before it gets here.
 */
export function normalize_hostname(hostname) {
  const name = String(hostname).toLowerCase().replace(/\.$/, "");
  // An IPv6 literal destination arrives from the transport
  // under an encoded hostname (its curl is built without IPv6
  // support and cannot resolve the literal form;
  // public/scramjet/libcurl.js): decode it to the address, so
  // lookup, per-host limits and the destination allow-list
  // judge the address itself, exactly as the bracketed and
  // bare spellings are judged. The encoded form sits under
  // .invalid, which no real name resolves under; a form whose
  // decoding is not an IPv6 address stays a name and fails
  // resolution as one.
  const encoded = /^yoroxy-ipv6-([0-9a-f-]+)\.invalid$/.exec(name);
  if (encoded) {
    const address = encoded[1].replaceAll("-", ":");
    if (address.includes(":") && isIpAddress(address)) {
      return normalizeIpExact(address);
    }
  }
  if (!name.includes("%") && isIpAddress(name)) {
    return normalizeIpExact(name);
  }
  if (/^[\x00-\x7f]*$/.test(name)) return name;
  return domainToASCII(name) || name;
}

// A failure caused by this process (the wait queue is full, or a
// deadline passed) says nothing about the name, so it is marked and
// lookup_ip caches it only very briefly: long enough that a flood
// of callers for one name does not each retry at once, short enough
// that a local overload is not inherited for the failure TTL.
const LOCAL_FAILURE_CACHE_MS = 1_000;
function local_lookup_failure(message, close_reason = null) {
  const error = new Error(message);
  error.local_failure = true;
  // The wisp close reason this failure is announced with
  // (connection.js): a full lookup queue is this server
  // throttling, a lookup that outran its deadline is a name
  // that got no answer; neither is a name that does not exist.
  error.close_reason = close_reason;
  return error;
}

/*
 * Resolver slots, bounded overall and per client. acquire(key,
 * timeout_ms) resolves true when a slot is held for that client,
 * false when the wait queue (overall or the client's share of it)
 * is full or the queue deadline passes. Waiters are granted to
 * the client holding the fewest slots first, arrival order
 * breaking ties, among those whose client is under its cap: a
 * waiter held back only by its own client's cap does not block
 * clients behind it, and one client's burst does not hold the
 * pool against another client's single lookup. A missing key is
 * one shared bucket, so a caller without a client identity is
 * capped like any client.
 */
export class LookupSlotPool {
  constructor({ max_concurrent, max_per_client, max_waiters, max_waiters_per_client }) {
    this.max_concurrent = max_concurrent;
    this.max_per_client = max_per_client;
    this.max_waiters = max_waiters;
    this.max_waiters_per_client = max_waiters_per_client;
    this.running = 0;
    this.running_by_client = new Map(); // client key -> slots held
    this.waiters = []; // { key, resolve, timer } in arrival order
  }

  can_run(key) {
    return this.running < this.max_concurrent &&
      (this.running_by_client.get(key) || 0) < this.max_per_client;
  }

  grant(key) {
    this.running += 1;
    this.running_by_client.set(key, (this.running_by_client.get(key) || 0) + 1);
  }

  acquire(client_key, timeout_ms) {
    const key = String(client_key ?? "");
    // A new arrival may take a free slot only when no queued waiter
    // could: the queue is not jumped by a client that happens to be
    // under its cap while an eligible waiter is ahead of it.
    if (this.can_run(key) && this.waiters.every((waiter) => !this.can_run(waiter.key))) {
      this.grant(key);
      return Promise.resolve(true);
    }
    const queued_for_client = this.waiters.reduce(
      (count, waiter) => count + (waiter.key === key ? 1 : 0),
      0,
    );
    if (this.waiters.length >= this.max_waiters ||
        queued_for_client >= this.max_waiters_per_client) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const waiter = { key, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) this.waiters.splice(index, 1);
        resolve(false);
      }, Math.max(0, timeout_ms));
      waiter.timer.unref();
      this.waiters.push(waiter);
    });
  }

  release(client_key) {
    const key = String(client_key ?? "");
    this.running = Math.max(0, this.running - 1);
    const held = (this.running_by_client.get(key) || 1) - 1;
    if (held <= 0) this.running_by_client.delete(key);
    else this.running_by_client.set(key, held);
    // Grant every waiter that can now run. One release frees one
    // slot overall, but it can also unblock a waiter whose client
    // was at its cap while slots sat free. Among the waiters that
    // can run, the client holding the fewest slots goes first and
    // arrival order breaks ties, so slots spread across clients
    // instead of following one client's burst to the end.
    while (this.running < this.max_concurrent) {
      let best = -1;
      let best_held = Infinity;
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i];
        if (!this.can_run(waiter.key)) continue;
        const waiter_held = this.running_by_client.get(waiter.key) || 0;
        if (waiter_held < best_held) {
          best = i;
          best_held = waiter_held;
          if (best_held === 0) break; // earliest waiter of an idle client
        }
      }
      if (best === -1) break;
      const [waiter] = this.waiters.splice(best, 1);
      clearTimeout(waiter.timer);
      this.grant(waiter.key);
      waiter.resolve(true);
    }
  }
}

const lookup_slots = new LookupSlotPool({
  max_concurrent: MAX_CONCURRENT_LOOKUPS,
  max_per_client: MAX_LOOKUPS_PER_CLIENT,
  max_waiters: options.dns_max_waiters,
  max_waiters_per_client: MAX_LOOKUP_WAITERS_PER_CLIENT,
});

// Expired entries are also dropped on access and by LRU eviction, so
// the full sweep only needs to run occasionally, not on every store.
function sweep_dns_cache(now) {
  if (now - dns_last_sweep < DNS_SWEEP_INTERVAL_MS) return;
  dns_last_sweep = now;
  for (const [key, entry] of dns_cache) {
    if (now > entry.expires) dns_cache.delete(key);
  }
}

async function perform_lookup(hostname, client_key) {
  if (!(await lookup_slots.acquire(client_key, options.dns_queue_timeout_ms))) {
    throw local_lookup_failure("DNS lookup queue full or timed out", "ConnThrottled");
  }
  // The lookup deadline starts when the lookup does, not when it
  // queued: time spent waiting for a slot is not resolver time.
  const deadline = performance.now() + options.dns_lookup_timeout_ms;
  // The slot is held until the resolver actually answers, even when the
  // caller has already timed out: releasing it early would let timed-out
  // lookups pile up past the concurrency bound inside the resolver.
  const lookup = dns.lookup(hostname, { all: true, order: "verbatim" });
  const release = () => lookup_slots.release(client_key);
  lookup.then(release, release);
  let timer = null;
  try {
    const answers = await Promise.race([
      lookup,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(local_lookup_failure("DNS lookup timed out", "NoResponse")),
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
// briefly (dns_failure_ttl), answers for dns_ttl. `client_key`
// identifies the client the lookup is for, for the per-client slot
// cap; joining a lookup already in flight for the same name starts
// no resolver work and spends no slot, so the starting client's key
// is the one counted.
export async function lookup_ip(hostname, client_key = null) {
  if (net.isIP(hostname)) return [hostname];
  const key = normalize_hostname(hostname);
  const now = performance.now();
  const cached = dns_cache.get(key);
  if (cached && now <= cached.expires) {
    dns_cache.delete(key); // re-insert: most recently used last
    dns_cache.set(key, cached);
    count(cached.error ? "dns_cache_hit_failure" : "dns_cache_hit");
    if (cached.error) throw cached.error;
    return cached.addresses;
  }
  if (cached) dns_cache.delete(key);

  let inflight = dns_inflight.get(key);
  if (!inflight) {
    inflight = (async () => {
      try {
        count("dns_lookup");
        const addresses = await perform_lookup(key, client_key);
        store_dns(key, { expires: performance.now() + options.dns_ttl * 1000, addresses });
        return addresses;
      } catch (error) {
        count(error.local_failure ? "dns_lookup_refused_local" : "dns_lookup_failure");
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
 * Drops a cached answer, but only when the addresses actually
 * attempted are the whole cached set. Called when every
 * address a connect walk was given has failed: the
 * answer may be stale (the host
 * moved), and keeping it for the full TTL would blackhole the
 * name while a fresh lookup could succeed. An attempted subset -
 * addresses the destination filter removed, or the attempt cap
 * cut - failing says nothing about the addresses never tried,
 * and a stream still connecting on an older answer must not
 * evict a newer answer cached meanwhile. Compared as sets: the
 * attempt order is the caller's, not the cache's.
 */
export function evict_dns_cache(hostname, addresses) {
  const key = normalize_hostname(hostname);
  const cached = dns_cache.get(key);
  if (!cached || !cached.addresses || !addresses) return;
  const attempted = new Set(addresses);
  const same = cached.addresses.length === attempted.size &&
    cached.addresses.every((address) => attempted.has(address));
  if (same) dns_cache.delete(key);
}

function store_dns(key, entry) {
  sweep_dns_cache(performance.now());
  dns_cache.delete(key); // a refresh counts as use, like a hit
  if (dns_cache.size >= options.dns_cache_size) {
    // Expired entries go before live ones, however recently they
    // were touched: the periodic sweep may not have run, and a
    // flood of distinct names must not evict answers still in
    // use while dead entries hold the space.
    const now = performance.now();
    for (const [cached_key, cached] of dns_cache) {
      if (dns_cache.size < options.dns_cache_size) break;
      if (now > cached.expires) dns_cache.delete(cached_key);
    }
  }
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
export function select_addresses(addresses) {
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
    // Set by the owning stream: the byte-budget headroom
    // upstream reads may fill, and a report that a socket is
    // waiting for headroom (connection.js). Null when no
    // stream owns the socket yet, where reads are bounded by
    // the queue limit alone.
    this.budget_headroom = null;
    this.on_budget_waiting = null;
    // Set by the owning stream: signed queue-byte changes, for the
    // connection's O(1) byte-budget total. Applied to every attempt's
    // queue, so bytes received before an attempt wins already count.
    this.on_queue_bytes = null;
    // Set by the owning stream: the established socket errored.
    // The attempt's errored flag records it for the read task,
    // but during an EOF drain that task has already finished
    // and the stream is only writing its queued tail out; the
    // report is what lets it replace the pending voluntary
    // announcement with NetworkError in that window
    // (connection.js note_upstream_error). Null when no stream
    // owns the socket yet.
    this.on_error = null;
    // Set by the owning stream: the gateway's connecting budget.
    // The stream's own unit (acquired when its CONNECT arrived)
    // covers the first attempt; acquire_attempt() spends another
    // unit for each further simultaneous attempt and returns false
    // when the budget is exhausted, and release_attempt() returns
    // one. Null when there is no gateway budget (the vendored
    // server alone in tests), where per-connection limits apply.
    this.acquire_attempt = null;
    this.release_attempt = null;
    this.attempts = new Set();
    // The attempt that won connect(); its pause state is the one recv()
    // and budget_cleared() act on.
    this.current_attempt = null;
  }

  // Returns an attempt's connecting-budget unit, once: an attempt
  // can end by failing, by losing to the winner, or by the stream
  // closing under it, and whichever comes first releases it.
  release_attempt_unit(attempt) {
    if (!attempt.budget_acquired) return;
    attempt.budget_acquired = false;
    if (this.release_attempt) this.release_attempt();
  }

  /*
   * Connects to one of the addresses (already filtered by the SSRF
   * guard; the hostname is never dialed directly, so DNS cannot answer
   * differently between check and dial). Attempts start staggered: the
   * next address begins CONNECT_STAGGER_MS after the previous, or at
   * once when one fails, and the first to connect wins. Losers are
   * destroyed. Data a winning attempt received before the win is kept
   * in its queue and becomes the stream's queue.
   *
   * Every simultaneous attempt beyond the first spends a
   * connecting-budget unit while it runs (acquire_attempt, set by
   * the owning stream); an attempt that starts only after the
   * previous one failed is sequential, holds no extra socket, and
   * spends nothing beyond the stream's own unit. When the budget
   * is exhausted the remaining addresses wait (budget_blocked):
   * each running attempt that fails frees its unit - or leaves
   * the next attempt sequential - and the walk resumes from
   * there, so a momentarily exhausted budget does not by itself
   * drop an address. The walk as a whole, though, ends by the
   * deadline an unblocked staggered walk ends by - the last
   * address's stagger offset plus one connect timeout - armed
   * when the budget first blocks it: sequential retries behind
   * a blocked budget would otherwise hold the stream and its
   * connecting unit for one connect timeout per address. Past
   * that deadline the remaining addresses are not attempted,
   * so whether a late address is attempted can depend on the
   * budget's timing; that is the cost of the bound, and an
   * unblocked walk is unchanged. A rejection from the walk
   * therefore carries all_addresses_failed: whether every
   * address had been started and none was still running when
   * the walk ended, so the whole set is shown to have failed.
   * Only that is evidence about the whole set - the caller
   * evicts the cached DNS answer on that evidence alone
   * (connection.js), never on a walk the deadline cut short
   * behind a blocked budget, and never on one it cut after
   * every address had started but some were still running:
   * those attempts were ended by the deadline, not shown to
   * fail.
   */
  connect(all_addresses) {
    if (this.destroyed) return Promise.reject(new Error("stream closed while connecting"));
    const addresses = select_addresses(all_addresses);
    if (addresses.length === 0) return Promise.reject(new Error("address not resolved"));
    return new Promise((resolve, reject) => {
      let next_index = 0;
      let in_flight = 0;
      let budget_blocked = false; // addresses remain, waiting on the connecting budget
      let last_error = null;
      // Every failed attempt's error code, so the caller can
      // tell a walk every address refused from a mixed one
      // (connection.js close reason).
      const attempt_codes = [];
      let settled = false;
      let stagger_timer = null;
      let deadline_timer = null; // armed on the first budget block, below
      const walk_started = performance.now();
      // Every way the walk ends goes through here, so neither
      // timer outlives it: a deadline timer left armed after a
      // settle would only find `settled` set when it fired,
      // holding the walk's closure until then for nothing.
      const settle = () => {
        settled = true;
        clearTimeout(stagger_timer);
        clearTimeout(deadline_timer);
      };
      // Every rejection of the walk goes through here, so the
      // all_addresses_failed bit (above) is set by the walk
      // itself, never reconstructed by the caller from the
      // address list it handed over. Only the final failure
      // below passes it: the deadline ending still-running
      // attempts, and a stream closed under the walk, end it
      // without showing the whole set failed.
      const reject_walk = (error, all_addresses_failed = false) => {
        error.all_addresses_failed = all_addresses_failed;
        error.attempt_codes = attempt_codes;
        reject(error);
      };

      const start_next = () => {
        if (settled || this.destroyed) return;
        if (next_index >= addresses.length) return;
        let budget_acquired = false;
        if (in_flight > 0 && this.acquire_attempt) {
          if (!this.acquire_attempt()) {
            budget_blocked = true;
            clearTimeout(stagger_timer);
            if (!deadline_timer) {
              // The whole-walk deadline (above): derived from
              // the stagger and the connect timeout, so it is
              // the bound an unblocked walk already ends by,
              // not a separate allowance. Every settle path
              // clears the timer, so it never outlives the walk.
              const walk_deadline_ms =
                CONNECT_STAGGER_MS * (addresses.length - 1) + CONNECT_TIMEOUT_MS;
              deadline_timer = setTimeout(() => {
                if (settled || this.destroyed) return;
                settle();
                for (const attempt of this.attempts) {
                  this.release_attempt_unit(attempt);
                  attempt.socket.destroy();
                  attempt.data_queue.discard();
                }
                this.attempts.clear();
                const deadline_error = last_error ?? new Error("connect timed out");
                deadline_error.connect_deadline = true;
                reject_walk(deadline_error);
              }, Math.max(0, walk_deadline_ms - (performance.now() - walk_started)));
              deadline_timer.unref();
            }
            return;
          }
          budget_acquired = true;
        }
        budget_blocked = false;
        const address = addresses[next_index];
        next_index += 1;
        in_flight += 1;
        const attempt = this.connect_one(address);
        attempt.budget_acquired = budget_acquired;
        this.attempts.add(attempt);
        attempt.promise.then(
          () => {
            in_flight -= 1;
            if (settled) {
              this.release_attempt_unit(attempt);
              attempt.socket.destroy();
              return;
            }
            if (this.destroyed) {
              settle();
              this.release_attempt_unit(attempt);
              attempt.socket.destroy();
              reject_walk(new Error("stream closed while connecting"));
              return;
            }
            settle();
            this.current_attempt = attempt;
            this.socket = attempt.socket;
            this.data_queue = attempt.data_queue;
            this.connected = true;
            // The connecting phase is over: every attempt's unit is
            // returned (the winner's socket is an established stream
            // now, counted there), and losers are destroyed.
            for (const other of this.attempts) {
              this.release_attempt_unit(other);
              if (other !== attempt) {
                other.socket.destroy();
                other.data_queue.discard();
              }
            }
            this.attempts.clear();
            resolve();
          },
          (error) => {
            in_flight -= 1;
            this.attempts.delete(attempt);
            this.release_attempt_unit(attempt);
            attempt.data_queue.discard();
            last_error = error;
            attempt_codes.push(error.code ?? null);
            if (settled) return;
            if (this.destroyed) {
              settle();
              reject_walk(new Error("stream closed while connecting"));
              return;
            }
            // A failed attempt frees its budget unit (above) and
            // may leave the next attempt sequential: either way
            // a budget-blocked walk resumes here, and a walk
            // that was merely staggered advances at once instead
            // of waiting out the stagger.
            if (next_index < addresses.length) {
              clearTimeout(stagger_timer);
              start_next();
              schedule_stagger();
            }
            if (!settled && in_flight === 0 && next_index >= addresses.length) {
              settle();
              // Every address started, none still running, and
              // the stream was not closed under the walk (that
              // path returned above): the whole set failed.
              reject_walk(last_error ?? new Error("address not resolved"), true);
            }
          },
        );
      };
      const schedule_stagger = () => {
        clearTimeout(stagger_timer);
        if (settled || budget_blocked || next_index >= addresses.length) return;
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
    // allowHalfOpen: the destination's FIN must not automatically
    // FIN the write side back (header comment), or DATA still
    // queued for the destination at its EOF could never be
    // written. The write side ends explicitly, after that queue
    // drains (end), or by destroy (close).
    const socket = new net.Socket({
      allowHalfOpen: true,
      readableHighWaterMark: RECV_READ_CHUNK_BYTES,
    });
    const data_queue = new AsyncQueue();
    data_queue.on_bytes_change = this.on_queue_bytes;
    // Why reading is waiting, tracked separately: the per-stream
    // queue limit clears as recv() drains, the byte budget
    // clears when the connection says so (budget_cleared), and
    // pump_attempt re-judges both on every pull.
    const attempt = {
      socket, data_queue, promise: null, queue_paused: false, budget_paused: false,
      budget_acquired: false,
      // Set when the established socket errors (a reset, a broken
      // pipe): the queue then closes exactly as it does on a
      // normal EOF, and this flag is how the stream tells the
      // two endings apart (connection.js tcp_to_ws, and
      // finish_drain_if_done for an error during the drain).
      errored: false,
    };
    attempt.promise = new Promise((resolve, reject) => {
      let connected = false;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, KEEP_ALIVE_MS);
      const timer = setTimeout(() => {
        const error = new Error("connect timed out");
        error.code = "ETIMEDOUT";
        socket.destroy(error);
      }, CONNECT_TIMEOUT_MS);
      timer.unref();
      socket.once("connect", () => {
        clearTimeout(timer);
        connected = true;
        resolve();
      });
      // Paused-mode reading (pump_attempt): the socket never
      // flows on its own, so a chunk is pulled only when the
      // queue limit and the budget headroom both allow it.
      socket.on("readable", () => this.pump_attempt(attempt));
      socket.on("error", (error) => {
        clearTimeout(timer);
        if (!connected) reject(error);
        else {
          attempt.errored = true;
          if (this.socket === socket) {
            // No destination and no error.message (it can embed the
            // address): warnings are kept, browsing history is not.
            logging.warn_limited(
              "upstream-tcp",
              `tcp stream ended with error - ${error.code || error.name}`,
            );
            // Only the winning attempt's error is the stream's:
            // a loser destroyed after another attempt won is
            // this server's own teardown, not the destination
            // failing. Reported after the flag is set, so the
            // stream judges the same state either way.
            if (this.on_error) this.on_error();
          }
        }
      });
      // The destination's FIN: the receive queue closes for
      // draining (queued chunks still reach the stream task,
      // then recv resolves null), while the write side stays
      // open for DATA still queued toward the destination
      // (allowHalfOpen above). The socket itself closes once
      // the write side also ends (end) or is destroyed (close).
      socket.on("end", () => {
        data_queue.close();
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

  // Pulls what the queue limit and the budget headroom allow
  // into the attempt's queue. Each read is sized by the
  // headroom at that moment, and putting the chunk into the
  // queue charges it to the counted total synchronously, so
  // the next read - this socket's or another stream's - sees
  // the reduced headroom: upstream reads fill the budget to
  // at most the minimum-read remainder instead of overshooting
  // it by a chunk per stream. The loop is bounded by the
  // queue limit: it stops when the queue is full, when the
  // socket has no more buffered, or when the headroom runs
  // below the minimum read, whichever comes first. What the
  // socket itself buffers meanwhile is at most its readable
  // buffer size (RECV_READ_CHUNK_BYTES), uncounted like every
  // socket buffer.
  pump_attempt(attempt) {
    if (this.destroyed || attempt.socket.destroyed) return;
    const { socket, data_queue } = attempt;
    while (true) {
      if (data_queue.bytes >= RECV_QUEUE_LIMIT_BYTES ||
          data_queue.size >= RECV_QUEUE_LIMIT_CHUNKS) {
        attempt.queue_paused = true;
        return;
      }
      const queue_room = RECV_QUEUE_LIMIT_BYTES - data_queue.bytes;
      const headroom = this.budget_headroom ? this.budget_headroom() : Infinity;
      if (headroom < RECV_MIN_BUDGET_READ_BYTES && headroom <= queue_room) {
        if (!attempt.budget_paused) {
          attempt.budget_paused = true;
          if (this.on_budget_waiting) this.on_budget_waiting();
        }
        return;
      }
      const allowance = Math.min(queue_room, headroom, RECV_READ_CHUNK_BYTES);
      // Read at most what is buffered: read(n) with n past the
      // buffered amount returns null and waits for n bytes, so
      // sizing the read by the allowance alone would stall a
      // small response until a whole chunk or EOF arrived.
      const buffered = socket.readableLength;
      if (buffered === 0) {
        // Nothing buffered now. The bare read() is what asks
        // the stream for more and lets it notice EOF: without
        // it, a destination that ended while its last bytes
        // sat buffered is never seen to end once those bytes
        // are pulled, and the queue never closes. At EOF the
        // queue closes for draining here if the 'end' event
        // has not already.
        socket.read();
        if (socket.readableEnded) data_queue.close();
        return;
      }
      const chunk = socket.read(Math.min(allowance, buffered));
      if (chunk === null) return;
      attempt.queue_paused = false;
      attempt.budget_paused = false;
      data_queue.put(chunk);
    }
  }

  async recv() {
    const data = await this.data_queue.get();
    const attempt = this.current_attempt;
    // Draining the queue is what makes room under its limit,
    // and the budget may have cleared while this stream was
    // parked in recv(): pull again either way. pump_attempt
    // re-judges the limits, so this cannot over-read.
    if (attempt) this.pump_attempt(attempt);
    return data;
  }

  // Whether any attempt is paused for the byte budget: the
  // connection notifies only those sockets when the pause clears.
  has_budget_paused() {
    if (this.current_attempt?.budget_paused) return true;
    for (const attempt of this.attempts) if (attempt.budget_paused) return true;
    return false;
  }

  // The connection's byte budget is back under its resume
  // fraction: a socket waiting for headroom pulls again,
  // without waiting for a recv() that may never come because
  // the client is waiting for the very bytes this socket
  // stopped reading.
  budget_cleared() {
    for (const attempt of this.attempts) {
      attempt.budget_paused = false;
      this.pump_attempt(attempt);
    }
    if (this.current_attempt) {
      this.current_attempt.budget_paused = false;
      this.pump_attempt(this.current_attempt);
    }
  }

  // Resolves true once the chunk is flushed, false when the socket
  // is gone or the write fails (the stream tasks observe the close
  // through recv() either way). The caller counts bytes only on
  // true: a chunk handed to a dead socket was not delivered.
  async send(data) {
    const socket = this.socket;
    if (!socket || socket.destroyed) return false;
    return new Promise((resolve) => {
      let settled = false;
      const done = (flushed) => {
        if (!settled) {
          settled = true;
          resolve(flushed);
        }
      };
      const on_close = () => done(false);
      socket.once("close", on_close);
      socket.write(data, (error) => {
        socket.removeListener("close", on_close);
        done(!error);
      });
    });
  }

  // FIN after everything already written: the stream's queued
  // DATA has drained through send() (each write awaited), and
  // ending flushes anything still buffered ahead of the FIN,
  // so the destination reads the whole tail and then EOF
  // instead of a reset discarding the unread part. The read
  // side stays open until the destination ends it or the
  // stream is torn down (close); a socket already gone needs
  // no FIN. Resolves once the ending has flushed or failed,
  // so the caller judges the stream's ending only after
  // this has settled.
  //
  // The zero-length final write adds no bytes to the stream;
  // it is what makes a reset the read side reported as a
  // clean EOF surface as the error it is. A destination
  // that writes a partial answer and then resets is read
  // as data then EOF on some runtimes (measured on Node 22:
  // 'end' with no error, where Node 24 raises ECONNRESET),
  // and a bare socket.end() over that socket finishes
  // cleanly too, so nothing would ever tell the stream the
  // ending was a failure. Ending with an empty write fails
  // with ECONNRESET on that socket and finishes cleanly on
  // a destination that merely half-closed, which is the
  // difference the close announcement is judged on
  // (connection.js finish_drain_if_done).
  async end() {
    const socket = this.socket;
    if (!socket || socket.destroyed || socket.writableEnded) return;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      socket.once("close", done);
      socket.end(Buffer.alloc(0), done);
    });
  }

  close() {
    this.destroyed = true;
    this.current_attempt = null;
    this.data_queue.discard();
    for (const attempt of this.attempts) {
      this.release_attempt_unit(attempt);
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
