// Async wrapper around one server-side WebSocket, plus the FIFO queue the
// stream tasks read from.
//
// Yoroxy patch: the send buffer is capped in bytes and space is reserved
// before a frame is handed over, so concurrent senders cannot each pass
// the check and overshoot the cap together; waiting is event-driven
// (send callbacks and close), never polled. Control frames bypass the
// reservation but have their own outstanding cap, past which the
// connection is terminated. Inbound frames count against the
// connection's byte budget. send() returns as soon as the socket is
// no longer open, and the queue is a head-index FIFO with byte
// accounting. Queue and reservation byte changes are reported through
// callbacks so the connection can keep its budget total in O(1).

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
    // Outstanding control-frame bytes, capped separately: they bypass
    // the send reservation, so without their own bound a client that
    // stops reading could make the server queue them without limit.
    this.control_bytes = 0;
    this.send_waiters = []; // FIFO of { bytes, resolve }
    // Set by the connection: called with the signed change whenever
    // reserved_bytes moves, for its O(1) byte-budget total.
    this.on_reserved_change = null;
    // Set by the connection: a text frame is not a Wisp packet (the
    // protocol is binary), so it is reported as an invalid packet
    // instead of being routed.
    this.on_text_frame = null;
    this.ws.binaryType = "arraybuffer";
    this.ws.on("message", (data, is_binary) => {
      if (!is_binary) {
        if (this.on_text_frame) this.on_text_frame();
        return;
      }
      // The inbound queue has its own bound: routing drains it as
      // fast as packets arrive in normal use, so a deep queue is a
      // flood, and it is judged on the queue itself rather than on
      // every byte the connection holds in other directions.
      if (this.data_queue.bytes + data.byteLength > options.inbound_queue_limit_bytes) {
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

  adjust_reserved(delta) {
    if (delta === 0) return;
    this.reserved_bytes = Math.max(0, this.reserved_bytes + delta);
    if (this.on_reserved_change) this.on_reserved_change(delta);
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
      if (this.is_open) this.adjust_reserved(next.bytes);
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
  // Their outstanding bytes are still capped; past the cap the client
  // is not reading and the connection is terminated instead of queueing
  // control frames without bound.
  async send(data, { control = false } = {}) {
    if (data instanceof WispPacket) data = data.serialize();
    if (!this.is_open) return false;
    const bytes = data.byteLength ?? data.length ?? 0;
    if (control) {
      if (this.control_bytes + bytes > options.control_buffer_limit_bytes) {
        this.terminate();
        return false;
      }
      this.control_bytes += bytes;
    } else if (!(await this.reserve(bytes))) {
      return false;
    }
    if (!this.is_open) {
      if (control) this.control_bytes = Math.max(0, this.control_bytes - bytes);
      else this.adjust_reserved(-bytes);
      return false;
    }
    if (control) this.adjust_reserved(bytes);
    this.ws.send(data, () => {
      if (control) this.control_bytes = Math.max(0, this.control_bytes - bytes);
      this.adjust_reserved(-bytes);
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
    // Discard, not close: a terminated connection's queued frames
    // are not routed - the client is being dropped, and routing its
    // backlog would open streams for it after the drop - and their
    // bytes leave the connection's budget total at once. A peer
    // that closes on its own keeps the draining close() above.
    this.data_queue.discard();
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
    // Called with the signed change whenever `bytes` moves, so an
    // owner keeping an aggregate total never has to rescan queues.
    this.on_bytes_change = null;
  }

  adjust_bytes(delta) {
    if (delta === 0) return;
    this.bytes += delta;
    if (this.on_bytes_change) this.on_bytes_change(delta);
  }

  get size() {
    return this.items.length - this.head;
  }

  put(data) {
    if (this.closed) return false;
    this.items.push(data);
    this.adjust_bytes(data.byteLength ?? data.length ?? 0);
    this.get_callbacks.shift()?.();
    return true;
  }

  get_now() {
    if (this.size === 0) return undefined;
    const data = this.items[this.head];
    this.items[this.head] = undefined;
    this.head += 1;
    this.adjust_bytes(-(data.byteLength ?? data.length ?? 0));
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

  // Drops everything queued without draining: the byte total is
  // released at once and waiting readers resolve undefined. For
  // teardown paths where nobody will read the queue again, so its
  // bytes must not linger in an owner's aggregate total.
  discard() {
    this.items = [];
    this.head = 0;
    this.adjust_bytes(-this.bytes);
    this.close();
  }
}
