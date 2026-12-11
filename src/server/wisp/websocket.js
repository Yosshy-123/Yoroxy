// Async wrapper around one server-side WebSocket, plus the FIFO queue the
// stream tasks read from.
//
// Yoroxy patch: the send buffer is capped in bytes (a slow client pauses
// the upstream socket instead of growing memory), send() returns as soon
// as the socket is no longer open instead of polling a dead socket
// forever, and the queue is a head-index FIFO with byte accounting.

import { randomUUID } from "node:crypto";
import { WispPacket } from "./packet.js";

export function get_conn_id() {
  return randomUUID().split("-")[0];
}

// Pause sending while more than this is queued in the WebSocket; resume
// once it drains to half. One shell's traffic is far below this; the cap
// exists so a client that stops reading cannot make the server buffer an
// unbounded download.
const SEND_BUFFER_LIMIT = 2 * 1024 * 1024;

// Inbound frames buffered while the run loop is busy. The loop only routes
// packets, so a queue anywhere near this size is a misbehaving client.
const RECV_QUEUE_LIMIT_BYTES = 16 * 1024 * 1024;

export class AsyncWebSocket {
  constructor(ws) {
    this.ws = ws;
    this.closed = false;
    this.data_queue = new AsyncQueue();
    this.ws.binaryType = "arraybuffer";
    this.ws.on("message", (data) => {
      if (this.data_queue.bytes + data.byteLength > RECV_QUEUE_LIMIT_BYTES) {
        this.terminate();
        return;
      }
      this.data_queue.put(data);
    });
    this.ws.on("close", () => {
      this.closed = true;
      this.data_queue.close();
    });
    // An error event with no listener would end the process; the close
    // event that follows carries everything the cleanup needs.
    this.ws.on("error", () => {});
  }

  get is_open() {
    return !this.closed && this.ws.readyState === this.ws.OPEN;
  }

  async recv() {
    return this.data_queue.get();
  }

  // Resolves true once the frame is handed to the socket and the send
  // buffer is back under the limit; false when the socket is gone.
  async send(data) {
    if (data instanceof WispPacket) data = data.serialize();
    if (!this.is_open) return false;
    this.ws.send(data);
    while (this.is_open && this.ws.bufferedAmount > SEND_BUFFER_LIMIT / 2) {
      // Above the limit the caller (an upstream socket task) stays parked
      // here, which is what stops it reading more from the destination.
      if (this.ws.bufferedAmount <= SEND_BUFFER_LIMIT) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return this.is_open;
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
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      this.ws.close(code, reason);
    }
  }

  terminate() {
    this.closed = true;
    this.data_queue.close();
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
