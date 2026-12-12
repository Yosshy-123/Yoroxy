// DNS resolution and the upstream TCP socket.
//
// Yoroxy patch: lookup returns every answer (all: true) so the caller can
// filter them through the SSRF guard and fall back across addresses;
// identical lookups coalesce, resolver concurrency is bounded, and the
// cache is keyed by the normalized hostname. The socket connects with a
// deadline, keeps the connection alive, and pauses when its receive
// queue holds too much.

import dns from "node:dns/promises";
import net from "node:net";
import * as logging from "../logging.js";
import { AsyncQueue } from "../websocket.js";
import { options } from "./options.js";

const MAX_CONCURRENT_LOOKUPS = 32;
const CONNECT_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_MS = 30_000;
// Pause reading from the destination while this much is queued for the
// client; resume at half. The WebSocket send cap parks the consumer
// first, so this bounds what a slow client can make the server hold.
const RECV_QUEUE_LIMIT_BYTES = 1024 * 1024;

const dns_cache = new Map(); // normalized hostname -> { time, addresses } | { time, error }
const dns_inflight = new Map(); // normalized hostname -> Promise<string[]>
let lookups_running = 0;
const lookup_waiters = [];

export function normalize_hostname(hostname) {
  const name = String(hostname).trim().toLowerCase();
  return name.endsWith(".") ? name.slice(0, -1) : name;
}

function acquire_lookup_slot() {
  if (lookups_running < MAX_CONCURRENT_LOOKUPS) {
    lookups_running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => lookup_waiters.push(resolve));
}

function release_lookup_slot() {
  const next = lookup_waiters.shift();
  if (next) next(); // the slot passes straight to the waiter
  else lookups_running -= 1;
}

// Entries are inserted in time order, so expired ones sit at the front;
// sweeping stops at the first fresh entry. An entry read after its TTL
// is still caught by the per-access check in lookup_ip.
function sweep_dns_cache(now) {
  const ttl_ms = options.dns_ttl * 1000;
  for (const [key, entry] of dns_cache) {
    if (now - entry.time <= ttl_ms) break;
    dns_cache.delete(key);
  }
}

async function perform_lookup(hostname) {
  await acquire_lookup_slot();
  try {
    const answers = await dns.lookup(hostname, { all: true, order: "verbatim" });
    const addresses = [...new Set(answers.map((answer) => answer.address))];
    if (addresses.length === 0) throw new Error("address not resolved");
    return addresses;
  } finally {
    release_lookup_slot();
  }
}

// Every address the hostname resolves to, in resolver order. A literal IP
// answers itself. Throws when resolution fails (the failure is cached
// for the same TTL as an answer).
export async function lookup_ip(hostname) {
  if (net.isIP(hostname)) return [hostname];
  const key = normalize_hostname(hostname);
  const now = Date.now();
  const cached = dns_cache.get(key);
  if (cached && now - cached.time <= options.dns_ttl * 1000) {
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
        store_dns(key, { time: Date.now(), addresses });
        return addresses;
      } catch (error) {
        store_dns(key, { time: Date.now(), error });
        throw error;
      } finally {
        dns_inflight.delete(key);
      }
    })();
    dns_inflight.set(key, inflight);
  }
  return inflight;
}

function store_dns(key, entry) {
  sweep_dns_cache(entry.time);
  if (!dns_cache.has(key)) {
    while (dns_cache.size >= options.dns_cache_size) {
      dns_cache.delete(dns_cache.keys().next().value);
    }
  }
  dns_cache.set(key, entry);
}

export class NodeTCPSocket {
  constructor(hostname, port) {
    this.hostname = hostname;
    this.port = port;
    this.socket = null;
    this.connected = false;
    this.destroyed = false;
    this.data_queue = new AsyncQueue();
  }

  // Tries each address in order until one connects. The addresses are
  // already filtered by the SSRF guard; the hostname is never dialed
  // directly, so DNS cannot answer differently between check and dial.
  async connect(addresses) {
    let last_error = null;
    for (const address of addresses) {
      if (this.destroyed) throw new Error("stream closed while connecting");
      try {
        await this.connect_one(address);
        return;
      } catch (error) {
        last_error = error;
      }
    }
    throw last_error ?? new Error("address not resolved");
  }

  connect_one(address) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      this.socket = socket;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, KEEP_ALIVE_MS);
      const timer = setTimeout(() => {
        socket.destroy(new Error(`connect to ${this.hostname} timed out`));
      }, CONNECT_TIMEOUT_MS);
      timer.unref();
      socket.once("connect", () => {
        clearTimeout(timer);
        this.connected = true;
        resolve();
      });
      socket.on("data", (data) => {
        this.data_queue.put(data);
        if (this.data_queue.bytes >= RECV_QUEUE_LIMIT_BYTES) socket.pause();
      });
      socket.on("error", (error) => {
        clearTimeout(timer);
        if (!this.connected) reject(error);
        else logging.warn(`tcp stream to ${this.hostname} ended with error - ${error.message}`);
      });
      socket.on("close", () => {
        clearTimeout(timer);
        const was_connected = this.connected;
        if (this.socket === socket) this.socket = null;
        this.connected = false;
        // A failed attempt leaves the queue open for the next address.
        if (was_connected || this.destroyed) this.data_queue.close();
        if (!was_connected) reject(new Error(`connect to ${this.hostname} closed`));
      });
      socket.connect({ host: address, port: this.port });
    });
  }

  async recv() {
    const data = await this.data_queue.get();
    if (this.socket && this.data_queue.bytes < RECV_QUEUE_LIMIT_BYTES / 2) {
      this.socket.resume();
    }
    return data;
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
    this.data_queue.close();
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}
