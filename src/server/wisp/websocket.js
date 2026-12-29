// SPDX-License-Identifier: LGPL-3.0-or-later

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
// no longer open, and a caller may pass stillWanted to have the frame
// dropped if it stopped being wanted while waiting for its
// reservation (a stream closed meanwhile: its CLOSE bypassed the
// reservation, so its queued DATA or CONTINUE must not follow it);
// such a waiter is dropped from the queue when its stream closes,
// not left at its head blocking live frames behind it. Ping frames
// are answered here, not by ws autoPong (off in server/http.js):
// ws terminated a connection at 60 pending automatic pongs with
// no log and no counter, a server-initiated drop indistinguishable
// from a network failure. A pong reply instead charges the same
// control-frame cap as CLOSE / CONTINUE / INFO, and past the cap
// it is that same logged, counted terminate. The cost is the
// shared budget and the changed threshold: pongs now compete with
// the other control frames for the 64 KiB outstanding, and a
// client that stops reading is dropped only once that many
// control bytes are outstanding instead of at 60 pending pongs -
// bounded by the same cap either way, just a larger bound.
// Pings arriving in one event-loop turn are coalesced into one
// pong (the latest payload) sent on the next turn, so a ping
// flood behind a client that does read cannot make the server
// write a pong per ping; a client that sends one ping at a
// time still gets its pong, one turn later. Coalescing bounds
// the replies, not the inbound work: paced under the per-turn
// burst limit below, pings sustained tens of thousands a
// second indefinitely, counted nowhere. So every client ping,
// and every pong that does not answer a ping this side sent,
// counts as an invalid packet (on_client_ping /
// on_unsolicited_pong below) under the connection's existing
// limit and window - no new threshold. No legitimate shape is
// caught at that rate: the browser WebSocket API cannot send
// a ping and the server pings on its own interval, so
// liveness needs no client ping; a non-browser client pinging
// for keepalive is answered, and only pinging often enough to
// fill the invalid window (far oftener than the server's own
// interval) disconnects it. A pong answering the server's
// ping counts nothing and alone proves liveness. Inbound work is
// bounded per turn the same way for every frame kind: after a
// burst of frame events, and while the inbound queue is deep,
// the socket stops reading until the next turn or until the
// queue drains, so one flooding connection cannot hold the
// event loop in receiver callbacks and routing microtasks
// while timers and other connections wait. The bytes of a
// message still arriving - held in the receiver, in no queue
// yet - are estimated from the raw socket's chunks minus the
// frames completed in them and reported like the queue bytes,
// so an unfinished message counts toward the byte budgets
// instead of sitting outside them; the estimate is off by at
// most the framing of the fragments it cannot see. A
// WebSocket error event - the receiver rejecting a frame (past
// maxPayload, malformed) or a sender failure - is likewise
// logged and counted, unless this side already closed the
// connection (that drop was counted where it was decided) or the
// error is an ignorable network error (the peer went away).
// Inbound
// frames still queued when the socket closes are discarded, never
// routed: a CONNECT that arrived in the same flush as the close
// must not start stream creation and DNS work for a client that
// is already gone, and its bytes leave the budget at once. Every
// graceful close this wrapper sends - idle, shutdown, a failed
// handshake's 1002 - carries the same grace terminate: a peer
// that never answers the close frame would otherwise hold its
// connection slot until the ws library's own close timeout
// (30 seconds), and which ending it was does not change that.
// The queue is a head-index FIFO with byte accounting. Queue and
// reservation byte changes are reported through callbacks so the
// connection can keep its budget total in O(1).

import { randomUUID } from "node:crypto";
import { WispPacket } from "./packet.js";
import { options } from "./server/options.js";
import * as logging from "./logging.js";
import { count } from "../metrics.js";
import { isIgnorableNetworkError } from "../network-errors.js";

export function get_conn_id() {
  return randomUUID().split("-")[0];
}

// How long a peer gets to answer a graceful close before the
// connection is terminated anyway. A design choice: long enough
// for a live client on a slow path to finish the close
// handshake, far short of the ws library's 30-second close
// timeout, which is what held the slot before. The gateway's
// shutdown grace (2 seconds, wisp-gateway.js) destroys the
// socket sooner at shutdown; this is the bound for every other
// server-initiated close, the idle close and a failed handshake
// included.
const SOCKET_CLOSE_GRACE_MS = 5_000;

// Inbound frame events (message, ping, pong) one connection may
// deliver in one event-loop turn before its socket stops
// reading until the next turn. The receiver emits every frame
// in a socket chunk synchronously, and a flowing socket can
// deliver chunk after chunk in one turn, so without a bound a
// client sending small frames as fast as it can holds the
// loop in receiver callbacks - measured in seconds of delay
// for other requests under a blocked-CONNECT or empty-ping
// flood. A design choice: far above what a browsing client
// sends in a turn (its DATA packets are up to 64 KiB, so a
// burst this size is tens of megabytes), small enough that
// one turn of frame handling is a few milliseconds. The cost
// is a pause/resume per burst for a client that does send
// small frames faster than this, which the next turn lifts.
const FRAME_BURST_LIMIT = 1024;
// The inbound queue stops the socket reading at this depth, in
// frames or bytes, and resumes at half of both. Routing drains
// the queue in batches that yield to the loop (connection.js
// run), so a queue this deep is a sender outrunning routing;
// pausing bounds the queued frame objects (the byte cap in
// options.js alone admits hundreds of thousands of small
// frames) and gives routing, timers and other connections
// their turns while the sender waits in its kernel buffer.
// Design choices of the same order as the other queue caps:
// 1024 frames is the receiver chunk/fragment order, and
// 1 MiB is a quarter of the inbound byte cap that terminates
// the connection, so ordinary bursts pause and drain instead
// of reaching the terminate. A single socket chunk can carry
// the queue past either threshold before the pause takes
// effect - the pause stops the next chunk, not the one being
// emitted - so the bound is the threshold plus one chunk.
const INBOUND_PAUSE_FRAMES = 1024;
const INBOUND_PAUSE_BYTES = 1024 * 1024;

// Wire bytes of one client frame carrying `payload` bytes:
// the 2-byte header, the extended length when the payload
// needs it, and the 4-byte masking key client frames carry.
// Used only to estimate the unfinished-message bytes below.
function frame_wire_bytes(payload) {
  return payload + 2 + (payload < 126 ? 0 : payload <= 0xffff ? 2 : 8) + 4;
}

export class AsyncWebSocket {
  // `raw_socket` is the TCP socket under the WebSocket, when
  // the caller has it (server/http.js): its chunks are what
  // the unfinished-message estimate below is measured from.
  // Without it that estimate stays 0 and the rest is unchanged.
  constructor(ws, raw_socket = null) {
    this.ws = ws;
    this.closed = false;
    this.data_queue = new AsyncQueue();
    // Bytes handed to ws.send whose callback has not fired yet. Reserved
    // before sending, released by the callback: bufferedAmount alone is
    // only visible after the fact, which is too late to cap in aggregate.
    this.reserved_bytes = 0;
    // Outstanding control-frame bytes (pong replies included),
    // capped separately: they bypass the send reservation, so
    // without their own bound a client that stops reading could
    // make the server queue them without limit.
    this.control_bytes = 0;
    this.send_waiters = []; // FIFO of { bytes, resolve }
    // Armed by the first close() that sends a close frame
    // (SOCKET_CLOSE_GRACE_MS above); null until then.
    this.close_grace_timer = null;
    // Set by the connection: called with the signed change whenever
    // reserved_bytes moves, for its O(1) byte-budget total.
    this.on_reserved_change = null;
    // Set by the connection: a text frame is not a Wisp packet (the
    // protocol is binary), so it is reported as an invalid packet
    // instead of being routed.
    this.on_text_frame = null;
    // Set by the connection: every client ping and every
    // unsolicited pong counts as an invalid packet, per frame
    // (the handlers below, header comment), packed or paced.
    this.on_client_ping = null;
    this.on_unsolicited_pong = null;
    // Pings this side sent that no pong has answered yet
    // (ping below): a pong is solicited only against one of
    // these, and the pong deadline keeps this a handful.
    this.pings_outstanding = 0;
    this.pong_callback = null;
    // Why reading is paused, as a set of reasons ('burst',
    // 'inbound', 'budget'): the socket reads again only when
    // every reason has cleared, so one reason lifting cannot
    // resume reading into another reason's bound.
    this.read_pause_reasons = new Set();
    // Frame events delivered in the current turn, against
    // FRAME_BURST_LIMIT.
    this.frame_burst = 0;
    // The latest ping payload waiting for its coalesced pong,
    // and whether that pong is already scheduled.
    this.pending_pong = null;
    this.pong_scheduled = false;
    // Estimated bytes of a message still arriving, held in the
    // receiver (header comment), and the wire bytes of frames
    // completed since the last raw chunk was accounted. Set by
    // the connection: called with the signed change whenever
    // the estimate moves, for its byte-budget total.
    this.unfinished_bytes = 0;
    this.completed_frame_bytes = 0;
    this.on_unfinished_change = null;
    this.ws.binaryType = "arraybuffer";
    this.ws.on("message", (data, is_binary) => {
      // Frames racing the close are nobody's traffic: a text frame
      // after it must not keep counting as invalid (the count is
      // what drops a live connection, and this one is already
      // gone), and a binary one must not queue for routing.
      if (this.closed) return;
      this.note_frame_event();
      // A completed message leaves the receiver: its wire bytes
      // come off the unfinished estimate when the chunk that
      // carried its end is accounted (raw socket below). A text
      // message arrives as a string, a binary one as an
      // ArrayBuffer.
      this.completed_frame_bytes += frame_wire_bytes(
        typeof data === "string" ? Buffer.byteLength(data) : data.byteLength,
      );
      if (!is_binary) {
        if (this.on_text_frame) this.on_text_frame();
        return;
      }
      // The inbound queue has its own bound: routing drains it as
      // fast as packets arrive in normal use, so a deep queue is a
      // flood, and it is judged on the queue itself rather than on
      // every byte the connection holds in other directions.
      if (this.data_queue.bytes + data.byteLength > options.inbound_queue_limit_bytes) {
        // Logged and counted like the connection's other
        // server-initiated drops (pong deadline, invalid
        // packets, connection.js): a silent terminate is
        // indistinguishable from a network failure in both
        // the log and the metrics. No destination is named.
        logging.warn_limited(
          "inbound-queue-limit",
          `inbound queue past ${options.inbound_queue_limit_bytes} bytes, terminating`,
        );
        count("wisp_inbound_queue_close");
        this.terminate();
        return;
      }
      this.data_queue.put(data);
      if (this.data_queue.size >= INBOUND_PAUSE_FRAMES ||
          this.data_queue.bytes >= INBOUND_PAUSE_BYTES) {
        this.set_read_pause("inbound", true);
      }
    });
    this.ws.on("close", () => {
      this.closed = true;
      this.release_unfinished();
      // Discard, not drain: routing the backlog would start
      // stream creation and DNS lookups for a client that has
      // already closed (cleanup would stop the connects, but the
      // work and the budget churn are the client's to waste), and
      // the queued bytes would linger until cleanup.
      this.data_queue.discard();
      this.wake_send_waiters();
    });
    this.ws.on("ping", (data) => {
      // As message frames racing the close: a ping after it is
      // nobody's traffic and draws no pong (and no charge).
      if (this.closed) return;
      this.note_frame_event();
      if (this.on_client_ping) {
        this.on_client_ping();
        // The count may have reached the disconnect: a ping
        // past it draws no pong and needs no accounting.
        if (this.closed) return;
      }
      this.completed_frame_bytes += frame_wire_bytes(data.byteLength ?? data.length ?? 0);
      // Coalesced (header comment): only the latest payload is
      // kept, and one pong goes out on the next turn however
      // many pings arrived in this one.
      this.pending_pong = data;
      if (!this.pong_scheduled) {
        this.pong_scheduled = true;
        setImmediate(() => {
          this.pong_scheduled = false;
          const payload = this.pending_pong;
          this.pending_pong = null;
          if (!this.closed && payload !== null) this.reply_pong(payload);
        });
      }
    });
    // Pongs count for the burst bound and the unfinished
    // estimate like the other frames. One answering a ping
    // this side sent proves liveness (pong_callback, set
    // through on_pong); any other is unsolicited and counts
    // invalid, as a client ping does - paced under the burst
    // limit it otherwise sustained like a ping flood, and
    // kept the pong deadline fresh besides.
    this.ws.on("pong", (data) => {
      if (this.closed) return;
      this.note_frame_event();
      if (this.pings_outstanding > 0) {
        this.pings_outstanding -= 1;
        if (this.pong_callback) this.pong_callback();
      } else if (this.on_unsolicited_pong) {
        this.on_unsolicited_pong();
        if (this.closed) return;
      }
      this.completed_frame_bytes += frame_wire_bytes(data.byteLength ?? data.length ?? 0);
    });
    if (raw_socket) {
      // Registered after the ws stack's own data listener, so
      // by the time a chunk is accounted here the receiver has
      // already emitted the frames it completed. What remains
      // of the chunk, on top of what was already unfinished,
      // is the message still arriving: a client holding a
      // near-maxPayload message unfinished across many
      // connections otherwise parks that much memory per
      // connection outside every budget. The estimate counts
      // wire bytes, framing included, and a fragmented
      // message's extra fragment headers are subtracted only
      // once (the completed message is accounted as one
      // frame), so it can overstate by a few bytes per
      // fragment; a close frame's bytes are never subtracted,
      // but the close releases the whole estimate.
      raw_socket.on("data", (chunk) => {
        if (this.closed) return;
        const next = Math.max(
          0,
          this.unfinished_bytes + chunk.length - this.completed_frame_bytes,
        );
        this.completed_frame_bytes = 0;
        this.set_unfinished(next);
      });
    }
    // An error event with no listener would end the process; the
    // close event that follows carries everything the cleanup
    // needs. The error itself is the only record of why the
    // transport dropped the connection - the receiver rejecting
    // an oversized (maxPayload) or malformed frame closes with
    // 1009 / 1002 and emits it, a sender failure likewise - so
    // it is logged (code or name only, never the message) and
    // counted, like the other server-initiated drops. Two cases
    // are not counted: this side already closed or terminated
    // the connection, so the drop was logged and counted where
    // it was decided and this error is its echo; and an
    // ignorable network error, the peer going away, which is
    // not a drop this server decided. ws emits error at most
    // once per connection, so the counter is per connection
    // dropped, not per error.
    this.ws.on("error", (error) => {
      if (this.closed || isIgnorableNetworkError(error)) return;
      logging.warn_limited(
        "transport-error",
        `websocket transport error - ${error.code || error.name}`,
      );
      count("wisp_transport_close");
    });
  }

  get is_open() {
    return !this.closed && this.ws.readyState === this.ws.OPEN;
  }

  // One inbound frame event this turn. Past the burst limit
  // the socket stops reading until the next turn: the frames
  // already in the chunk being emitted still arrive (pausing
  // stops the next chunk), and the immediate that lifts the
  // pause is what lets timers and other connections run
  // between chunks of a flood.
  note_frame_event() {
    this.frame_burst += 1;
    if (this.frame_burst < FRAME_BURST_LIMIT || this.read_pause_reasons.has("burst")) return;
    this.set_read_pause("burst", true);
    setImmediate(() => {
      this.frame_burst = 0;
      this.set_read_pause("burst", false);
    });
  }

  set_read_pause(reason, paused) {
    const had = this.read_pause_reasons.has(reason);
    if (paused === had) return;
    if (paused) this.read_pause_reasons.add(reason);
    else this.read_pause_reasons.delete(reason);
    if (this.closed) return;
    if (this.read_pause_reasons.size > 0) this.ws.pause();
    else this.ws.resume();
  }

  // The connection's byte budget is full and this connection
  // is holding an unfinished message (connection.js): reading
  // stops so the message cannot grow the counted total
  // further past the budget, and resumes when the budget
  // clears. Pongs are not read while it holds either, so a
  // budget pause sustained past the pong deadline drops the
  // connection - the bound on holding the partial message.
  set_budget_read_paused(paused) {
    this.set_read_pause("budget", paused);
  }

  set_unfinished(bytes) {
    const delta = bytes - this.unfinished_bytes;
    if (delta === 0) return;
    this.unfinished_bytes = bytes;
    if (this.on_unfinished_change) this.on_unfinished_change(delta);
  }

  // The connection is ending: whatever partial message the
  // receiver held leaves the budget total with it.
  release_unfinished() {
    this.set_unfinished(0);
    this.completed_frame_bytes = 0;
    this.pending_pong = null;
  }

  adjust_reserved(delta) {
    // Report the change that actually happened: the clamp at
    // zero means a release larger than the reservation (a
    // double release crossing teardown) moves reserved_bytes
    // by less than delta, and reporting the full delta would
    // drive the connection's budget total below the bytes it
    // really holds.
    const before = this.reserved_bytes;
    this.reserved_bytes = Math.max(0, before + delta);
    const actual = this.reserved_bytes - before;
    if (actual !== 0 && this.on_reserved_change) this.on_reserved_change(actual);
  }

  // Charges bytes against the outstanding control-frame cap
  // (CLOSE / CONTINUE / INFO sends and pong replies share it).
  // The unit is the frame's payload bytes: a control send charges
  // its serialized packet, a pong its payload plus 2 (reply_pong).
  // Neither counts the WebSocket frame header a control send also
  // puts on the wire - the cap bounds outstanding payload, and
  // the pong's +2 exists so an empty pong charges something, not
  // to price headers exactly.
  // Past the cap the client is not reading: logged, counted and
  // terminated, whichever kind of control frame crossed it, and
  // false is returned so the frame is not sent. The charge is
  // released by release_control when the frame flushes (or is
  // dropped before handover, send below).
  charge_control(bytes) {
    if (this.control_bytes + bytes > options.control_buffer_limit_bytes) {
      logging.warn_limited(
        "control-buffer-limit",
        `control frames past ${options.control_buffer_limit_bytes} bytes outstanding, terminating`,
      );
      count("wisp_control_buffer_close");
      this.terminate();
      return false;
    }
    this.control_bytes += bytes;
    return true;
  }

  release_control(bytes) {
    this.control_bytes = Math.max(0, this.control_bytes - bytes);
  }

  // Answers a ping under the control cap (header comment). The
  // charge is payload plus 2, where a control send charges its
  // serialized bytes alone (charge_control): the +2 is the
  // minimum charge that keeps an empty ping, whose pong payload
  // is empty, spending the budget a flood of them would
  // otherwise queue without bound behind a client that stops
  // reading. Reserved like a control
  // send, so the unflushed pong counts in the connection's byte
  // budget until its callback fires.
  reply_pong(data) {
    if (!this.is_open) return;
    const bytes = (data.byteLength ?? data.length ?? 0) + 2;
    if (!this.charge_control(bytes)) return;
    this.adjust_reserved(bytes);
    this.ws.pong(data, false, () => {
      this.release_control(bytes);
      this.adjust_reserved(-bytes);
      this.wake_send_waiters();
    });
  }

  async recv() {
    const data = await this.data_queue.get();
    // Routing has drained the inbound queue back under half
    // of both pause thresholds: reading resumes (the message
    // handler pauses it again if the next burst refills it).
    if (this.read_pause_reasons.has("inbound") &&
        this.data_queue.size < INBOUND_PAUSE_FRAMES / 2 &&
        this.data_queue.bytes < INBOUND_PAUSE_BYTES / 2) {
      this.set_read_pause("inbound", false);
    }
    return data;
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

  reserve(bytes, stillWanted = null) {
    return new Promise((resolve) => {
      this.send_waiters.push({ bytes, resolve, stillWanted });
      this.wake_send_waiters();
    });
  }

  // Drops reservation waiters whose frame stopped being wanted (a
  // stream closed while its DATA waited for send space). Without
  // this, a dead frame at the head of the FIFO blocks every live
  // frame behind it until space for the dead frame frees, and its
  // chunk stays counted in the byte budget meanwhile. Called by
  // the connection when a stream closes.
  drop_unwanted_waiters() {
    const kept = [];
    for (const waiter of this.send_waiters) {
      if (waiter.stillWanted && !waiter.stillWanted()) waiter.resolve(false);
      else kept.push(waiter);
    }
    this.send_waiters = kept;
    this.wake_send_waiters();
  }

  // Resolves true once the frame is handed to the socket; false when the
  // socket is gone. Handover is not delivery: onFlushed, when
  // given, runs in the send callback only when the frame flushed
  // without error, which is where delivered bytes are counted
  // (connection.js). Data frames wait for send-buffer space
  // first, which is what parks the upstream reader of a slow
  // client. Control frames (close, continue, info) pass
  // { control: true } and go immediately: they are tiny, and a
  // close must not queue behind a stalled download. Their
  // outstanding bytes are still capped; past the cap the client
  // is not reading and the connection is terminated instead of
  // queueing control frames without bound.
  async send(data, { control = false, stillWanted = null, onFlushed = null } = {}) {
    if (data instanceof WispPacket) data = data.serialize();
    if (!this.is_open) return false;
    if (stillWanted && !stillWanted()) return false;
    const bytes = data.byteLength ?? data.length ?? 0;
    if (control) {
      // Logged, counted and terminated past the cap, as the
      // inbound-queue drop above (charge_control).
      if (!this.charge_control(bytes)) return false;
    } else if (!(await this.reserve(bytes, stillWanted))) {
      return false;
    }
    // Re-checked at handover, not only at entry: the reservation
    // wait above is exactly the window in which the stream can
    // close (and send its CLOSE past this frame).
    if (!this.is_open || (stillWanted && !stillWanted())) {
      if (control) this.release_control(bytes);
      else {
        this.adjust_reserved(-bytes);
        // The freed reservation may be exactly what the next
        // waiter needs; without waking it, it parks until some
        // unrelated send callback happens to fire - and when this
        // was the only frame in flight, none ever does.
        this.wake_send_waiters();
      }
      return false;
    }
    if (control) this.adjust_reserved(bytes);
    this.ws.send(data, (error) => {
      if (control) this.release_control(bytes);
      this.adjust_reserved(-bytes);
      this.wake_send_waiters();
      if (!error && onFlushed) onFlushed();
    });
    return true;
  }

  ping() {
    if (!this.is_open) return;
    this.ws.ping();
    this.pings_outstanding += 1;
  }

  on_pong(callback) {
    this.pong_callback = callback;
  }

  close(code, reason) {
    this.closed = true;
    this.release_unfinished();
    // As on a peer close: queued inbound frames are not routed
    // past the decision to close (an idle close, a cleanup), so
    // they are discarded and their bytes leave the budget now.
    this.data_queue.discard();
    this.wake_send_waiters();
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      this.ws.close(code, reason);
      // The grace terminate (SOCKET_CLOSE_GRACE_MS above), armed once
      // by the first close frame sent: a later close() sends no
      // second frame and does not restart the clock, and a peer
      // that answers in time leaves the timer to fire on a
      // closed socket, where terminate is nothing. A cleanup
      // close after the peer already closed sends no frame and
      // arms nothing.
      if (!this.close_grace_timer) {
        this.close_grace_timer = setTimeout(() => this.ws.terminate(), SOCKET_CLOSE_GRACE_MS);
        this.close_grace_timer.unref();
      }
    }
  }

  terminate() {
    this.closed = true;
    this.release_unfinished();
    // Discard, as close() does: a terminated connection's queued
    // frames are not routed - the client is being dropped, and
    // routing its backlog would start streams for it after the
    // drop - and their bytes leave the budget total at once.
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
