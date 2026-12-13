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
// not only per stream. The socket keeps the connection alive,
// pauses when its queue or the connection's byte budget says so, and
// resumes when the reason that paused it clears.

import dns from "node:dns/promises";
import net from "node:net";
import { domainToASCII } from "node:url";
import * as logging from "../logging.js";
import { AsyncQueue } from "../websocket.js";
import { options } from "./options.js";
import { count } from "../../metrics.js";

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
    throw local_lookup_failure("DNS lookup queue full or timed out");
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
          () => reject(local_lookup_failure("DNS lookup timed out")),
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
   * Every attempt beyond the first spends a connecting-budget unit
   * while it runs (acquire_attempt, set by the owning stream). When
   * the budget is exhausted no further addresses are attempted: the
   * attempts already running decide the outcome, and if they all
   * fail the stream fails rather than queueing for budget - under
   * that much connecting load, refusing is the bound working.
   */
  connect(all_addresses) {
    if (this.destroyed) return Promise.reject(new Error("stream closed while connecting"));
    const addresses = select_addresses(all_addresses);
    if (addresses.length === 0) return Promise.reject(new Error("address not resolved"));
    return new Promise((resolve, reject) => {
      let next_index = 0;
      let started = 0;
      let in_flight = 0;
      let no_more = false; // every address attempted, or the budget said no
      let last_error = null;
      let settled = false;
      let stagger_timer = null;

      const start_next = () => {
        if (settled || no_more || this.destroyed) return;
        if (next_index >= addresses.length) {
          no_more = true;
          return;
        }
        let budget_acquired = false;
        if (started > 0 && this.acquire_attempt) {
          if (!this.acquire_attempt()) {
            no_more = true;
            clearTimeout(stagger_timer);
            return;
          }
          budget_acquired = true;
        }
        const address = addresses[next_index];
        next_index += 1;
        started += 1;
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
              settled = true;
              clearTimeout(stagger_timer);
              this.release_attempt_unit(attempt);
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
            if (settled) return;
            if (this.destroyed) {
              settled = true;
              clearTimeout(stagger_timer);
              reject(new Error("stream closed while connecting"));
              return;
            }
            if (!no_more && next_index < addresses.length) {
              clearTimeout(stagger_timer);
              start_next();
              schedule_stagger();
            }
            if (!settled && in_flight === 0 &&
                (no_more || next_index >= addresses.length)) {
              settled = true;
              clearTimeout(stagger_timer);
              reject(last_error ?? new Error("address not resolved"));
            }
          },
        );
      };
      const schedule_stagger = () => {
        clearTimeout(stagger_timer);
        if (settled || no_more || next_index >= addresses.length) return;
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
    const attempt = {
      socket, data_queue, promise: null, queue_paused: false, budget_paused: false,
      budget_acquired: false,
    };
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
