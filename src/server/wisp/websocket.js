// Async wrapper around one server-side WebSocket, plus the FIFO queue the
// stream tasks read from.
//
// Yoroxy patch: the send buffer is capped in bytes and space is reserved
// before a frame is handed over, so concurrent senders cannot each pass
// the check and overshoot the cap together; waiting is event-driven
// (send callbacks and close), never polled. Inbound frames count against
// the connection's byte budget. send() returns as soon as the socket is
// no longer open, and the queue is a head-index FIFO with byte
// accounting.

import { randomUUID } from "node:crypto";
import { WispPacket } from "./packet.js";
import { options } from "./server/options.js";

export function get_conn_id() {
  return randomUUID().split("-")[0];
}

export class AsyncWebSocket {
  constructor(ws) {
    this.ws = ws;
    this.closed = false;
    this.data_queue = new AsyncQueue();
    // Bytes handed to ws.send whose callback has not fired yet. Reserved
    // before sending, released by the callback: bufferedAmount alone is
    // only visible after the fact, which is too late to cap in aggregate.
    this.reserved_bytes = 0;
    this.send_waiters = []; // FIFO of { bytes, resolve }
    // Set by the connection: returns true when accepting `extra` more
    // inbound bytes would break the connection's byte budget.
    this.over_byte_budget = null;
    this.ws.binaryType = "arraybuffer";
    this.ws.on("message", (data) => {
      if (this.over_byte_budget && this.over_byte_budget(data.byteLength)) {
        this.terminate();
        return;
      }
      this.data_queue.put(data);
    });
    this.ws.on("close", () => {
      this.closed = true;
      this.data_queue.close();
      this.wake_send_waiters();
    });
    // An error event with no listener would end the process; the close
    // event that follows carries everything the cleanup needs.
    this.ws.on("error", () => {});
  }

  get is_open() {
    return !this.closed && this.ws.readyState === this.ws.OPEN;
  }

  /** Bytes queued toward the client and not yet flushed. */
  get send_queued_bytes() {
    return Math.max(this.reserved_bytes, this.ws.bufferedAmount || 0);
  }

  async recv() {
    return this.data_queue.get();
  }

  wake_send_waiters() {
    // Grant waiters in order while their reservation fits. A frame
    // larger than the whole limit goes when nothing else is in flight,
    // so one oversized chunk cannot deadlock the connection.
    while (this.send_waiters.length > 0) {
      const next = this.send_waiters[0];
      const fits = this.reserved_bytes + next.bytes <= options.send_buffer_limit_bytes;
      const alone = this.reserved_bytes === 0;
      if (this.is_open && !fits && !alone) break;
      this.send_waiters.shift();
      if (this.is_open) this.reserved_bytes += next.bytes;
      next.resolve(this.is_open);
    }
  }

  reserve(bytes) {
    return new Promise((resolve) => {
      this.send_waiters.push({ bytes, resolve });
      this.wake_send_waiters();
    });
  }

  // Resolves true once the frame is handed to the socket; false when the
  // socket is gone. Data frames wait for send-buffer space first, which
  // is what parks the upstream reader of a slow client. Control frames
  // (close, continue, info) pass { control: true } and go immediately:
  // they are tiny, and a close must not queue behind a stalled download.
  async send(data, { control = false } = {}) {
    if (data instanceof WispPacket) data = data.serialize();
    if (!this.is_open) return false;
    const bytes = data.byteLength ?? data.length ?? 0;
    if (!control && !(await this.reserve(bytes))) return false;
    if (!this.is_open) {
      if (!control) this.reserved_bytes = Math.max(0, this.reserved_bytes - bytes);
      return false;
    }
    if (control) this.reserved_bytes += bytes;
    this.ws.send(data, () => {
      this.reserved_bytes = Math.max(0, this.reserved_bytes - bytes);
      this.wake_send_waiters();
    });
    return true;
  }

  ping() {
    if (this.is_open) this.ws.ping();
  }

  on_pong(callback) {
    this.ws.on("pong", callback);
  }

  close(code, reason) {
    this.closed = true;
    this.data_queue.close();
    this.wake_send_waiters();
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      this.ws.close(code, reason);
    }
  }

  terminate() {
    this.closed = true;
    this.data_queue.close();
    this.wake_send_waiters();
    this.ws.terminate();
  }
}

// An async FIFO queue. Items are Buffers / Uint8Arrays / ArrayBuffers;
// `bytes` tracks their total size for backpressure decisions. close()
// lets readers drain what is already queued, then get() resolves
// undefined. Puts after close are dropped.
export class AsyncQueue {
  constructor() {
    this.items = [];
    this.head = 0;
    this.bytes = 0;
    this.closed = false;
    this.get_callbacks = [];
  }

  get size() {
    return this.items.length - this.head;
  }

  put(data) {
    if (this.closed) return false;
    this.items.push(data);
    this.bytes += data.byteLength ?? data.length ?? 0;
    this.get_callbacks.shift()?.();
    return true;
  }

  get_now() {
    if (this.size === 0) return undefined;
    const data = this.items[this.head];
    this.items[this.head] = undefined;
    this.head += 1;
    this.bytes -= data.byteLength ?? data.length ?? 0;
    if (this.head >= 1024 && this.head * 2 >= this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return data;
  }

  async get() {
    while (this.size === 0) {
      if (this.closed) return undefined;
      await new Promise((resolve) => this.get_callbacks.push(resolve));
    }
    return this.get_now();
  }

  close() {
    this.closed = true;
    let callback;
    while ((callback = this.get_callbacks.shift())) callback();
  }
}
