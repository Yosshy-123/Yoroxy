// SPDX-License-Identifier: LGPL-3.0-or-later

// DNS resolution and the upstream TCP socket.
//
// Yoroxy patch: lookup returns every answer (all: true) so the caller can
// filter them through the SSRF guard and fall back across addresses;
// identical lookups coalesce, resolver concurrency and the wait queue
// are bounded overall and per client (the caller passes its client
// key, so one client cannot hold every resolver slot or fill the
// wait queue), each lookup has a deadline, and failures are cached
// for far less time than answers - except a failure to get a
// resolver slot at all, which is the starting client's queue
// position, not the name's: it is not cached, and a caller that
// joined that lookup from another client retries under its own
// key instead of inheriting the refusal (DnsResolver.lookup).
// Connection attempts to the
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
// or office browsing at once, so the wait queue is sized for many
// simultaneous page loads, while one client may still hold only
// a bounded share of the slots and the queue: a flood of
// distinct names from one client delays its own lookups, not
// everyone else's. Waiters are granted to the client holding
// the fewest slots first (arrival order within that), so a client
// that queued a burst does not keep the pool while a client with
// one lookup waits behind the whole burst.
//
// dns.lookup runs getaddrinfo on the libuv thread pool, whose
// size is UV_THREADPOOL_SIZE as the process was launched (the
// runtime's own variable, read here at load; changing it in
// code after the pool exists does not resize the pool). The
// submission cap below follows that value only when it is
// spelled as a positive decimal integer, digits only; any
// other spelling is treated as four here, whatever pool the
// runtime itself made of it. Submitting more lookups than the pool has
// threads does not resolve more names at once: the excess
// waits in libuv's queue, invisible to the slot pool's fairness
// and counted in the lookup deadline, which starts at
// submission (DnsResolver.perform), so a queued lookup could
// time out before the resolver ever ran it, and compression
// jobs (static-routes.js) queued behind the whole excess. The
// submission cap therefore follows the pool's actual size,
// capped at sixteen, a design choice: a deployment that raised
// the pool gets real parallelism up to that cap instead of a
// fixed four, and past it the extra threads stay available to
// the pool's other work (compression, file and crypto jobs)
// rather than to lookups alone. At the default pool the cap is
// four - the parallelism that actually existed - with the
// remaining lookups waiting in the slot queue above, where the
// queue deadline and the fairness grant judge them and the
// lookup deadline has not started. The per-client cap keeps
// its three-eighths share of the submission cap (six of
// sixteen at the cap, two of four at the default pool), so one
// client still cannot hold every slot; the cost is a lone
// shared-NAT client's distinct names resolving two at a time
// at the default pool even while threads sit idle.
export function lookup_concurrency(threadpool_size) {
  const pool = /^[0-9]+$/.test(threadpool_size ?? "") && Number(threadpool_size) >= 1
    ? Number(threadpool_size)
    : 4;
  const max_concurrent = Math.min(16, pool);
  return {
    max_concurrent,
    max_per_client: Math.max(1, Math.ceil((max_concurrent * 6) / 16)),
  };
}
const LOOKUP_CONCURRENCY = lookup_concurrency(process.env.UV_THREADPOOL_SIZE);
const MAX_LOOKUP_WAITERS_PER_CLIENT = 64;
const CONNECT_TIMEOUT_MS = 10_000;
const CONNECT_STAGGER_MS = 250;
const KEEP_ALIVE_MS = 30_000;
// Pause reading from the destination while this much is queued for the
// client on this stream; the connection-wide byte budget can pause it
// sooner. Small chunks coalesce into the queue's tail entry up to one
// read chunk (queue_recv_chunk), so a destination sending a byte at a
// time makes one queued chunk object per read chunk of counted bytes,
// not one per byte: the byte limit bounds the queued objects in
// proportion to the bytes counted, however the destination chunks its
// writes. The chunk count pauses it too, bounding the queued objects
// however they were formed - the same shape the send queue's packet
// cap (connection.js put_data) and the deadline accounting's chunk
// cap (create-server.js MAX_UNACCOUNTED_CHUNKS) bound. 1024 is the
// same order as that cap, a design choice: a consumer that keeps up
// never lets the queue near it, and one that does not is paused with
// at most this many chunk objects held.
const RECV_QUEUE_LIMIT_BYTES = 1024 * 1024;
const RECV_QUEUE_LIMIT_CHUNKS = 1024;
// One pull read, and the socket's readable buffer size: the
// chunk a stream task forwards as one DATA packet, and the
// most the socket itself buffers per stream outside the byte
// budget while its queue is full or the budget is (charged
// to the byte rate if discarded, discard_attempt). 64 KiB is
// the chunk size flowing reads delivered, so packetisation is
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

const DNS_SWEEP_INTERVAL_MS = 10_000;
// Connection attempts per stream are capped: a name with hundreds of
// answers must not fan out into hundreds of sockets.
const MAX_CONNECT_ADDRESSES = 16;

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
  // eslint-disable-next-line no-control-regex -- the ASCII range is the point
  if (/^[\x00-\x7f]*$/.test(name)) return name;
  return domainToASCII(name) || name;
}

// A failure caused by this process says nothing about the
// name, so it is marked. The two kinds are kept apart because
// they are not the same fact about the caller: failing to get
// a resolver slot (the wait queue full for the starting
// client, or its queue deadline passed) is that client's
// queue position, so it is not cached at all and a joiner
// from another client retries under its own key
// (DnsResolver.lookup); a lookup that held a slot and outran
// its deadline is the name and resolver not answering, shared
// by every joiner and cached only very briefly - long enough
// that a flood of callers for one name does not each retry at
// once, short enough that a local overload is not inherited
// for the failure TTL.
const LOCAL_FAILURE_CACHE_MS = 1_000;
function local_lookup_failure(message, close_reason, slot_failure = false) {
  const error = new Error(message);
  error.local_failure = true;
  error.slot_failure = slot_failure;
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
  max_concurrent: LOOKUP_CONCURRENCY.max_concurrent,
  max_per_client: LOOKUP_CONCURRENCY.max_per_client,
  max_waiters: options.dns_max_waiters,
  max_waiters_per_client: MAX_LOOKUP_WAITERS_PER_CLIENT,
});

/*
 * Coalescing, caching DNS lookups over a resolver slot pool.
 * `resolve(hostname)` returns the resolver's addresses in
 * resolver order; the module instance below wires it to
 * dns.lookup, and tests wire it to a fake so queue-full and
 * timeout shapes are exact instead of depending on a real
 * resolver's timing. The cache's insertion order doubles as
 * LRU order: hits re-insert at the back, eviction takes from
 * the front.
 */
export class DnsResolver {
  constructor({
    pool,
    resolve,
    queue_timeout_ms = options.dns_queue_timeout_ms,
    lookup_timeout_ms = options.dns_lookup_timeout_ms,
  }) {
    this.pool = pool;
    this.resolve = resolve;
    this.queue_timeout_ms = queue_timeout_ms;
    this.lookup_timeout_ms = lookup_timeout_ms;
    this.cache = new Map(); // normalized hostname -> { expires, addresses } | { expires, error }
    this.inflight = new Map(); // normalized hostname -> { client_key, promise }
    this.last_sweep = 0;
  }

  // Expired entries are also dropped on access and by LRU
  // eviction, so the full sweep only needs to run
  // occasionally, not on every store.
  sweep(now) {
    if (now - this.last_sweep < DNS_SWEEP_INTERVAL_MS) return;
    this.last_sweep = now;
    for (const [key, entry] of this.cache) {
      if (now > entry.expires) this.cache.delete(key);
    }
  }

  store(key, entry) {
    this.sweep(performance.now());
    this.cache.delete(key); // a refresh counts as use, like a hit
    if (this.cache.size >= options.dns_cache_size) {
      // Expired entries go before live ones, however recently
      // they were touched: the periodic sweep may not have
      // run, and a flood of distinct names must not evict
      // answers still in use while dead entries hold the
      // space.
      const now = performance.now();
      for (const [cached_key, cached] of this.cache) {
        if (this.cache.size < options.dns_cache_size) break;
        if (now > cached.expires) this.cache.delete(cached_key);
      }
    }
    while (this.cache.size >= options.dns_cache_size) {
      this.cache.delete(this.cache.keys().next().value);
    }
    this.cache.set(key, entry);
  }

  async perform(hostname, client_key) {
    if (!(await this.pool.acquire(client_key, this.queue_timeout_ms))) {
      throw local_lookup_failure("DNS lookup queue full or timed out", "ConnThrottled", true);
    }
    // The lookup deadline starts when the lookup does, not
    // when it queued: time spent waiting for a slot is not
    // resolver time.
    const deadline = performance.now() + this.lookup_timeout_ms;
    // The slot is held until the resolver actually answers,
    // even when the caller has already timed out: releasing
    // it early would let timed-out lookups pile up past the
    // concurrency bound inside the resolver. A resolver call
    // that never answers therefore never returns its slot;
    // enough of those exhaust the pool for the life of the
    // process, and no deadline here can reclaim them.
    // Wrapped async: a resolver that throws synchronously
    // instead of rejecting must still return its slot
    // through the release below, not leak it.
    const lookup = (async () => this.resolve(hostname))();
    const release = () => this.pool.release(client_key);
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
      const deduped = [...new Set(answers)];
      if (deduped.length === 0) throw new Error("address not resolved");
      // Bounded before caching: at most MAX_CONNECT_ADDRESSES per
      // family, the most a connect walk can attempt of one family
      // (select_addresses). An answer naming more would otherwise
      // be held whole in the shared cache and re-judged whole by
      // allowed_addresses on every CONNECT to the name, outside
      // every byte and stream budget. The cost is a name whose
      // kept answers are all blocked or unreachable while a cut
      // one would have worked: it fails until the entry expires.
      const kept = [0, 0];
      return deduped.filter((address) => {
        const family = net.isIPv6(address) ? 1 : 0;
        kept[family] += 1;
        return kept[family] <= MAX_CONNECT_ADDRESSES;
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /*
   * Every address the hostname resolves to, in resolver
   * order. A literal IP answers itself. Throws when
   * resolution fails; failures are cached briefly
   * (dns_failure_ttl), answers for dns_ttl. `client_key`
   * identifies the client the lookup is for, for the
   * per-client slot cap; joining a lookup already in flight
   * for the same name starts no resolver work and spends no
   * slot, so the starting client's key is the one counted.
   *
   * A slot failure is the exception to both sharing and
   * caching: it says the starting client could not get a
   * resolver slot, nothing about the name or about a joiner
   * from another client, whose own share of the slots may be
   * free. It is not stored, and such a joiner retries once -
   * starting a lookup under its own key, or joining one
   * started meanwhile. Once is the bound that keeps the
   * retry from becoming a flood: every retry still goes
   * through the pool, so queued retries are bounded by the
   * waiter caps overall and per client, and a retry that
   * meets another slot failure is that caller's throttling,
   * answered as such. A joiner from the starting client
   * itself does not retry: its share is the one that was
   * full, and retrying would only queue it against itself.
   * The cost of the bound is a joiner whose one retry joins
   * a third client's lookup that then slot-fails: it is
   * throttled although its own share may be free, and its
   * next lookup - nothing was cached - starts afresh.
   */
  async lookup(hostname, client_key = null) {
    if (net.isIP(hostname)) return [hostname];
    const key = normalize_hostname(hostname);
    const own_key = String(client_key ?? "");
    let retried = false;
    for (;;) {
      const now = performance.now();
      const cached = this.cache.get(key);
      if (cached && now <= cached.expires) {
        this.cache.delete(key); // re-insert: most recently used last
        this.cache.set(key, cached);
        count(cached.error ? "dns_cache_hit_failure" : "dns_cache_hit");
        if (cached.error) throw cached.error;
        return cached.addresses;
      }
      if (cached) this.cache.delete(key);

      let entry = this.inflight.get(key);
      const joined = entry !== undefined;
      if (!entry) {
        entry = {
          client_key: own_key,
          promise: (async () => {
            try {
              count("dns_lookup");
              const addresses = await this.perform(key, client_key);
              this.store(key, { expires: performance.now() + options.dns_ttl * 1000, addresses });
              return addresses;
            } catch (error) {
              count(error.local_failure ? "dns_lookup_refused_local" : "dns_lookup_failure");
              if (!error.slot_failure) {
                const ttl = error.local_failure
                  ? LOCAL_FAILURE_CACHE_MS
                  : options.dns_failure_ttl * 1000;
                this.store(key, { expires: performance.now() + ttl, error });
              }
              throw error;
            } finally {
              this.inflight.delete(key);
            }
          })(),
        };
        this.inflight.set(key, entry);
      }
      try {
        return await entry.promise;
      } catch (error) {
        if (joined && !retried && error.slot_failure && entry.client_key !== own_key) {
          retried = true;
          continue;
        }
        throw error;
      }
    }
  }

  /*
   * Drops a cached answer, but only when the addresses
   * actually attempted are the whole cached set, or the
   * whole set a connect walk selects from it
   * (select_addresses). Called when every address a connect
   * walk was given has failed: the answer may be stale (the
   * host moved), and keeping it for the full TTL would
   * blackhole the name while a fresh lookup could succeed.
   * Selection from a cached answer is deterministic, so
   * when the selected set has failed whole, the addresses
   * the attempt cap cut would never be attempted from this
   * answer either: keeping it only repeats the same failing
   * selection until the TTL. The cost is one fresh lookup,
   * and discarding cut addresses that might have worked but
   * that this answer would never have offered a walk. An
   * attempted set that is neither - the destination filter
   * removed an address a walk would have selected, so the
   * walk attempted a different set - failing says nothing
   * about the addresses never tried, and a stream still
   * connecting on an older answer must not evict a newer
   * answer cached meanwhile. Compared as sets: the attempt
   * order is the caller's, not the cache's.
   */
  evict(hostname, addresses) {
    const key = normalize_hostname(hostname);
    const cached = this.cache.get(key);
    if (!cached || !cached.addresses || !addresses) return;
    const attempted = new Set(addresses);
    const same_set = (set) => set.length === attempted.size &&
      set.every((address) => attempted.has(address));
    if (same_set(cached.addresses) || same_set(select_addresses(cached.addresses))) {
      this.cache.delete(key);
    }
  }
}

const dns_resolver = new DnsResolver({
  pool: lookup_slots,
  resolve: async (hostname) => {
    const answers = await dns.lookup(hostname, { all: true, order: "verbatim" });
    return answers.map((answer) => answer.address);
  },
});

export function lookup_ip(hostname, client_key = null) {
  return dns_resolver.lookup(hostname, client_key);
}

export function evict_dns_cache(hostname, addresses) {
  dns_resolver.evict(hostname, addresses);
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
    // Set by the owning stream: bytes discarded undelivered on
    // the upstream side - a discarded receive queue's remainder
    // (the winner's at teardown, a losing, failed or
    // deadline-cut attempt's) plus what the attempt's socket
    // still held in its readable buffer, pulled from the
    // destination but never read into the queue because the
    // queue limit or the byte budget had no room - so the
    // connection charges them to the client's byte rate like
    // discarded client DATA (connection.js
    // charge_discarded_bytes). The stream task charges a chunk
    // only once it takes it from the queue, so the remainder
    // and the readable buffer together are what this process
    // pulled from the destination at the client's request and
    // never delivered; uncharged, closing a stream with a full
    // receive queue (or racing attempts that each received a
    // banner) pulled those bytes for nothing. Bytes still in
    // the kernel's receive buffer were never pulled into this
    // process and cannot be counted; that is the cost of
    // charging what is visible rather than estimating it.
    this.on_discarded_bytes = null;
    // Set by the owning stream: the gateway's connecting budget.
    // The stream's own unit (acquired when its CONNECT arrived)
    // covers the first attempt; acquire_attempt() spends another
    // unit for each further simultaneous attempt it does not
    // already cover and returns false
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

  // Discards one receive queue and reports what it held, plus
  // `buffered` bytes the attempt's socket held unread, for the
  // byte-rate charge (on_discarded_bytes above). Before a win
  // this.data_queue is the empty initial queue while every
  // attempt holds its own, so close() discarding it beside the
  // attempts never reports one queue twice; a queue discarded
  // twice reports its bytes once (websocket.js
  // AsyncQueue.discard).
  discard_queue(queue, buffered = 0) {
    const bytes = queue.discard() + buffered;
    if (bytes > 0 && this.on_discarded_bytes) this.on_discarded_bytes(bytes);
  }

  // Ends one attempt for good - it lost, failed, was cut by the
  // walk deadline, or the stream closed under it - returning
  // its connecting-budget unit and discarding what it pulled
  // undelivered: its queue remainder and, captured before the
  // destroy that would drop it, its socket's readable buffer.
  // The capture, destroy and discard are one synchronous step,
  // so no read can move a buffered byte into the queue (or
  // charge it as a dropped chunk, queue_recv_chunk) between
  // the capture and the discard and count it twice. A second
  // discard of the same attempt reports nothing again
  // (attempt.discarded).
  discard_attempt(attempt) {
    if (attempt.discarded) return;
    attempt.discarded = true;
    this.release_attempt_unit(attempt);
    const buffered = attempt.socket.readableLength;
    attempt.socket.destroy();
    this.discard_queue(attempt.data_queue, buffered);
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
   * Every simultaneous attempt beyond the first is covered by
   * a connecting-budget unit while it runs (acquire_attempt, set
   * by the owning stream): the stream's own unit plus the extra
   * units held equals the attempts running, so when the attempt
   * the stream's own unit covered fails while an extra-unit
   * attempt still runs, the next attempt starts under the unit
   * already held and spends no further one. An attempt that
   * starts only after the previous one failed is sequential,
   * holds no extra socket, and spends nothing beyond the
   * stream's own unit. When the budget is exhausted the
   * remaining addresses wait: each running attempt that fails
   * frees its unit, leaves the next attempt sequential, or
   * leaves a held unit covering it, and the walk resumes from
   * there, and while it waits the stagger timer keeps asking
   * the budget once per stagger interval, so a unit another
   * stream returns is picked up within that interval instead
   * of only when a running attempt of this walk fails - with
   * the first address blackholed, that failure is a whole
   * connect timeout away. No unit is reserved for a waiting
   * walk: a new stream or another waiting walk may take a
   * freed unit first, as admission has always allowed; the
   * retry only bounds how long this walk waits to ask again.
   * A momentarily exhausted budget does not by itself drop an
   * address. The walk as a whole, though, ends by the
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
        // The units this walk already holds beyond the
        // stream's own: an attempt that started on a unit
        // and is still running covers the next simultaneous
        // attempt when the attempt the stream's own unit
        // covered has failed, so a further unit is spent
        // only while the held extra units number fewer
        // than the attempts in flight. The stream's own
        // unit plus the extra units then always equals the
        // attempts running, never one more.
        let held_extra_units = 0;
        for (const attempt of this.attempts) {
          if (attempt.budget_acquired) held_extra_units += 1;
        }
        if (held_extra_units < in_flight && this.acquire_attempt) {
          if (!this.acquire_attempt()) {
            // The stagger timer doubles as the blocked walk's
            // retry (schedule_stagger below): it asks the
            // budget again one stagger interval later.
            schedule_stagger();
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
                  this.discard_attempt(attempt);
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
              this.discard_attempt(attempt);
              return;
            }
            if (this.destroyed) {
              settle();
              this.discard_attempt(attempt);
              reject_walk(new Error("stream closed while connecting"));
              return;
            }
            settle();
            this.current_attempt = attempt;
            this.socket = attempt.socket;
            this.data_queue = attempt.data_queue;
            // The connecting phase is over: every attempt's unit is
            // returned (the winner's socket is an established stream
            // now, counted there), and losers are destroyed.
            for (const other of this.attempts) {
              if (other === attempt) this.release_attempt_unit(other);
              else this.discard_attempt(other);
            }
            this.attempts.clear();
            resolve();
          },
          (error) => {
            in_flight -= 1;
            this.attempts.delete(attempt);
            this.discard_attempt(attempt);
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
      // One timer for both waits: the stagger before the next
      // simultaneous attempt, and - while the budget blocks - the
      // retry that asks the connecting budget again (above).
      // Either way the next address is attempted one stagger
      // interval later if it can be; a failure resumes the
      // walk at once and re-arms this timer from there, and
      // settle clears it, so neither wait outlives the walk.
      const schedule_stagger = () => {
        clearTimeout(stagger_timer);
        if (settled || next_index >= addresses.length) return;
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
    // budget_paused tracks the byte budget, which clears when
    // the connection says so (budget_cleared); the per-stream
    // queue limit is re-judged from the queue itself on every
    // pull in pump_attempt.
    const attempt = {
      socket, data_queue, promise: null, budget_paused: false,
      budget_acquired: false,
      // The growing tail entry small chunks coalesce into
      // (queue_recv_chunk): { buffer, length, view }, where view
      // is the queue's tail item, a subarray of buffer holding
      // length counted bytes. Null when the tail is not being
      // grown - it filled a read chunk, a chunk that did not fit
      // was queued behind it, or the consumer took it (recv).
      recv_coalesce: null,
      // Set when the established socket errors (a reset, a broken
      // pipe): the queue then closes exactly as it does on a
      // normal EOF, and this flag is how the stream tells the
      // two endings apart (connection.js tcp_to_ws, and
      // finish_drain_if_done for an error during the drain).
      errored: false,
      // Set by discard_attempt: a destroyed socket still
      // reports its readableLength, so without this a second
      // discard of the same attempt (a settled attempt still
      // in the attempts set when close() runs) would charge
      // the same buffered bytes again.
      discarded: false,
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
            // failing.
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

  // Queues one chunk read from the destination, coalescing it
  // into the queue's tail entry when the two fit in one read
  // chunk (RECV_READ_CHUNK_BYTES). Queue entries are plain
  // Buffers with no type or flags, and the stream task forwards
  // each entry as one DATA packet, so merging the tail changes
  // only packetisation, within the size a single read already
  // delivers: the byte stream, its order and the counted total
  // are unchanged, the merge accounting only the new chunk's
  // bytes (websocket.js replace_tail). Without it a destination
  // sending a byte at a time, each byte its own read, held one
  // chunk object per counted byte in the queue - the byte
  // budgets bounded the bytes, not the objects. The tail grows
  // in a backing buffer whose capacity doubles as needed, so
  // copying is amortised over the bytes merged instead of
  // re-copying the tail per small chunk, and the capacity stays
  // within twice the counted length it holds, so the heap held
  // stays in proportion to the bytes counted. A chunk that does
  // not fit behind the tail is queued as its own entry, and a
  // closed queue takes the ordinary put path, which drops the
  // chunk.
  queue_recv_chunk(attempt, chunk) {
    const { data_queue } = attempt;
    let coalesce = attempt.recv_coalesce;
    if (coalesce && data_queue.tail !== coalesce.view) {
      // The consumer took the tail, or it was discarded with
      // the queue: the backing buffer is no longer the queue's
      // to grow, and holding it would retain heap no counted
      // byte accounts for.
      attempt.recv_coalesce = null;
      coalesce = null;
    }
    const tail = data_queue.tail;
    if (!data_queue.closed && tail &&
        tail.length + chunk.length <= RECV_READ_CHUNK_BYTES) {
      if (!coalesce) {
        const capacity = Math.min(
          RECV_READ_CHUNK_BYTES, (tail.length + chunk.length) * 2,
        );
        coalesce = { buffer: Buffer.alloc(capacity), length: tail.length, view: null };
        tail.copy(coalesce.buffer);
        attempt.recv_coalesce = coalesce;
      } else if (coalesce.length + chunk.length > coalesce.buffer.length) {
        const capacity = Math.min(
          RECV_READ_CHUNK_BYTES,
          Math.max(coalesce.buffer.length * 2, coalesce.length + chunk.length),
        );
        const buffer = Buffer.alloc(capacity);
        coalesce.buffer.copy(buffer, 0, 0, coalesce.length);
        coalesce.buffer = buffer;
      }
      chunk.copy(coalesce.buffer, coalesce.length);
      coalesce.length += chunk.length;
      coalesce.view = coalesce.buffer.subarray(0, coalesce.length);
      data_queue.replace_tail(coalesce.view);
      // A full tail grows no further; dropping the state here
      // keeps the attempt from retaining the backing buffer
      // past the entry the queue itself holds.
      if (coalesce.length >= RECV_READ_CHUNK_BYTES) attempt.recv_coalesce = null;
      return;
    }
    attempt.recv_coalesce = null;
    if (!data_queue.put(chunk) && this.on_discarded_bytes) {
      // The queue is already closed or discarded, so the chunk
      // read from the destination is dropped undelivered:
      // charged like a queue remainder (discard_queue).
      this.on_discarded_bytes(chunk.length);
    }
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
  // buffer size (RECV_READ_CHUNK_BYTES), held outside the
  // byte budget while it waits and charged to the byte rate
  // if the attempt is discarded with it still unread
  // (discard_attempt); bytes behind it in the kernel's
  // receive buffer are counted by neither.
  pump_attempt(attempt) {
    if (this.destroyed || attempt.socket.destroyed) return;
    const { socket, data_queue } = attempt;
    while (true) {
      if (data_queue.bytes >= RECV_QUEUE_LIMIT_BYTES ||
          data_queue.size >= RECV_QUEUE_LIMIT_CHUNKS) {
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
      attempt.budget_paused = false;
      this.queue_recv_chunk(attempt, chunk);
    }
  }

  async recv() {
    const data = await this.data_queue.get();
    const attempt = this.current_attempt;
    // The consumer took the tail small chunks were coalescing
    // into: its backing buffer is the consumer's chunk now, and
    // the attempt must not retain it (or grow into it) past
    // this. Cleared before the pull below, which may start
    // coalescing into the new tail.
    if (attempt && data && attempt.recv_coalesce?.view === data) {
      attempt.recv_coalesce = null;
    }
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
      const on_close = () => done();
      socket.once("close", on_close);
      socket.end(Buffer.alloc(0), () => {
        socket.removeListener("close", on_close);
        done();
      });
    });
  }

  close() {
    this.destroyed = true;
    // The winner, when one won, holds this.data_queue and
    // this.socket, and discarding the attempt discards both;
    // before a win this.data_queue is the empty initial queue
    // and the attempts hold their own.
    const winner = this.current_attempt;
    this.current_attempt = null;
    this.socket = null;
    if (winner) this.discard_attempt(winner);
    else this.discard_queue(this.data_queue);
    for (const attempt of this.attempts) {
      this.discard_attempt(attempt);
    }
    this.attempts.clear();
  }
}
