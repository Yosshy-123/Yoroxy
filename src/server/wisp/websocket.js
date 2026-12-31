// SPDX-License-Identifier: LGPL-3.0-or-later

// Async wrapper around one server-side WebSocket, plus the FIFO queue the
// stream tasks read from.
//
// Yoroxy patch: the send buffer is capped in bytes and space is reserved
// before a frame is handed over, so concurrent senders cannot each pass
// the check and overshoot the cap together; waiting is event-driven
// (send callbacks and close), never polled. A packet is serialized
// only once its reservation is granted (control frames, which do
// not wait, serialize at once): serializing first held a copy of
// every waiting frame - one chunk per stream - outside the byte
// budget for the whole wait, where the packet itself only
// references the chunk its caller already counts. Control frames bypass the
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
// the replies, not the inbound work: paced under the burst
// limit below, pings sustained tens of thousands a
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
// bounded the same way for every frame kind: after every burst
// of frame events the socket stops reading for one turn, and
// while the inbound queue is deep it stops until the
// queue drains, so one flooding connection cannot hold the
// event loop in receiver callbacks and routing microtasks
// while timers and other connections wait. The bytes of a
// message still arriving - held in the receiver, in no queue
// yet - are estimated from the raw socket's chunks and
// reported like the queue bytes, so an unfinished message
// counts toward the byte budgets instead of sitting outside
// them. A chunk in which a message completed resets the
// estimate to zero (the raw-socket handler below): the
// completed message's fragment framing cannot be seen from
// here, and subtracting only a single frame's wire bytes for
// it left the extra fragment headers in the estimate
// permanently, a few bytes per fragment per message, until
// the connection closed. The cost is the other direction: a
// following message whose first bytes shared that chunk is
// undercounted by those bytes for its whole life - at most
// one chunk's worth of one message, and only until it
// completes - where the leak it replaces grew without bound
// over the connection's life. A
// WebSocket error event - the receiver rejecting a frame (past
// maxPayload, malformed) or a sender failure - is likewise
// logged and counted, unless this side already closed the
// connection (that drop was counted where it was decided) or the
// error is an ignorable network error (the peer went away).
// Inbound
// frames still queued when the socket closes are discarded, never
// routed: a CONNECT that arrived in the same flush as the close
// must not start stream creation and DNS work for a client that
// is already gone, and its bytes leave the budget at once. The
// DATA payload of a discarded frame, and the unfinished-message
// estimate, are reported through on_discarded_bytes so the
// connection charges them to the client's byte rate like every
// other discarded DATA (connection.js charge_discarded_bytes):
// uncharged, a client could fill the inbound queue, disconnect
// before routing, and repeat for nothing. Only the DATA payload
// is charged for a queued frame - it is parsed at discard, the
// one moment its payload size is needed without routing it, and
// a non-DATA or malformed frame charges nothing, as routing it
// would have charged no DATA either. The unfinished estimate
// cannot be parsed, so it is charged whole, wire framing and a
// possible non-DATA message included: the cost of bounding the
// partial message at all, and at most one message per teardown.
// One exception: when a message completed in the chunk being
// handled but that chunk has not been accounted yet, the
// estimate still holds the completed message's earlier bytes,
// and the message itself is charged from the queue (or was
// routed, or charged nothing as non-DATA) - charging the
// estimate too would price its first part twice, so then it is
// only released. Every
// graceful close - one this wrapper sends (idle, shutdown, a
// failed handshake's 1002) and one the peer starts with its own
// close frame - carries the same grace terminate: a peer that
// never answers the close frame, or answers it and then holds
// the TCP connection open without its FIN, would otherwise hold
// its connection slot until the ws library's own close timeout
// (30 seconds), and which ending it was does not change that.
// The peer-started ending is judged where it is seen, in the raw
// chunk handler below: the receiver has left OPEN (the close
// frame arrived, or it rejected a frame), so the unfinished
// estimate is released, the inbound queue discarded and send
// waiters woken at once instead of at the TCP close, and bytes
// the peer sends after its close frame count toward nothing
// in the budget. They are not free, though: reading stays
// resumed through the grace so the close reply can be read
// (close below), and a peer flooding frames instead of
// replying would otherwise be parsed at full rate for the
// whole grace - the burst pause and the inbound byte bound
// both judge only open traffic, and the handlers dropped
// closed traffic before either. So post-close traffic is
// counted against those same two bounds - FRAME_BURST_LIMIT
// frame events, inbound_queue_limit_bytes discarded bytes,
// no new threshold - and past either the connection is
// terminated at once instead of at the grace deadline.
// Pausing instead would also stop the close reply being
// read, holding the slot to the grace deadline for a peer
// that was finishing; terminating past the bound keeps a
// replying peer's ending graceful (a close reply is one
// small frame, far under either bound) and cuts only a
// peer sending a burst's worth of traffic past its ending.
// The cost is a peer with that much legitimately in flight
// when this side closed - an upload racing a shutdown
// close - ending in a terminate (a reset) instead of the
// graceful FIN; its streams were already ended by the
// close either way. Bytes are counted once: from the raw
// chunks when the raw socket is handed over (which also
// sees garbage and unfinished fragments no frame event
// reports, as after a peer close frame), else from the
// frame payloads.
// The costs: a frame queued from the same chunk as the close
// frame is discarded with the queue, never routed, and a peer
// whose FIN is merely slow is terminated at the grace deadline
// all the same - it had already ended the WebSocket either way.
// The queue is a head-index FIFO with byte accounting. Queue and
// reservation byte changes are reported through callbacks so the
// connection can keep its budget total in O(1).

import { randomUUID } from "node:crypto";
import { DataPayload, WispBuffer, WispPacket } from "./packet.js";
import { options } from "./server/options.js";
import * as logging from "./logging.js";
import { count } from "../metrics.js";
import { isIgnorableNetworkError } from "../network-errors.js";

export function get_conn_id() {
  return randomUUID().split("-")[0];
}

// How long a peer gets to finish a graceful close - answering
// this side's close frame, or following its own with the TCP
// FIN - before the connection is terminated anyway. A design
// choice: long enough for a live client on a slow path to
// finish the close handshake, far short of the ws library's
// 30-second close timeout, which is what held the slot before.
// server/http.js passes this same bound as the ws closeTimeout,
// so a close that never reaches this wrapper (its direct
// ws.close calls) is bounded the same way; the wrapper arms its
// own because it is handed a socket whose server options it
// does not control. The gateway's shutdown
// grace (2 seconds, wisp-gateway.js) destroys the socket sooner
// at shutdown; this is the bound for every other ending, the
// idle close, a failed handshake and a peer's own close frame
// included.
export const SOCKET_CLOSE_GRACE_MS = 5_000;

// Inbound frame events (message, ping, pong) one connection
// may deliver before its socket stops reading for one
// event-loop turn. The count is cumulative, not per turn: it
// is reset only when the pause it triggers lifts, so a
// connection pauses for one turn after every 1024 frame
// events however they were paced. The receiver emits every
// frame in a socket chunk synchronously, and a flowing socket
// can deliver chunk after chunk in one turn, so without a
// bound a client sending small frames as fast as it can holds
// the loop in receiver callbacks - measured in seconds of
// delay for other requests under a blocked-CONNECT or
// empty-ping flood. A design choice: far above what a
// browsing client sends at once (its DATA packets are up to
// 64 KiB, so a burst this size is tens of megabytes), small
// enough that the frame handling between pauses is a few
// milliseconds. The cost is a pause/resume per 1024 frames
// for a client that does send small frames faster than this,
// which the next turn lifts.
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

// Wire bytes of one client control frame carrying `payload`
// bytes: the 2-byte header and the 4-byte masking key client
// frames carry (a control payload is at most 125 bytes, so
// no extended length). Control frames are never fragmented,
// so this is exact; used only to keep a ping or pong that
// interleaves with an unfinished message out of that
// message's estimate below.
function control_frame_wire_bytes(payload) {
  return payload + 2 + 4;
}

export class AsyncWebSocket {
  // `raw_socket` is the TCP socket under the WebSocket, when
  // the caller has it (server/http.js): its chunks are what
  // the unfinished-message estimate below is measured from.
  // Without it that estimate stays 0 and the rest is unchanged.
  constructor(ws, raw_socket = null) {
    this.ws = ws;
    this.closed = false;
    // Waits that must not outlive the connection, woken by
    // mark_closed: the CONNECT-refusal pacing sleep
    // (connection.js run, sleep there), the same shape a
    // stream's byte-rate sleep waits on. Slept through, a
    // pacing wait delays cleanup - streams and budgets held
    // - past the ending that already happened.
    this.close_waiters = new Set();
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
    // Armed by the first ending that starts a graceful close,
    // this side's close() or the peer's close frame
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
    // Frame events delivered since the last burst pause
    // lifted, against FRAME_BURST_LIMIT.
    this.frame_burst = 0;
    // Traffic arriving after the ending (header comment):
    // frame events and discarded bytes, against the same
    // burst and inbound-queue bounds, past which the grace
    // wait ends in a terminate. Bytes come from the raw
    // chunks when there is a raw socket, else from frame
    // payloads - never both, or one frame would count twice.
    this.has_raw_socket = raw_socket !== null;
    this.post_close_frames = 0;
    this.post_close_bytes = 0;
    this.post_close_flooded = false;
    // The latest ping payload waiting for its coalesced pong,
    // and whether that pong is already scheduled.
    this.pending_pong = null;
    this.pong_scheduled = false;
    // Estimated bytes of a message still arriving, held in the
    // receiver (header comment); whether a message completed
    // since the last raw chunk was accounted, which resets
    // the estimate at that chunk; and the exact wire bytes of
    // control frames completed in the same span, which come
    // off the chunk instead. Set by the connection: called
    // with the signed change whenever the estimate moves, for
    // its byte-budget total.
    this.unfinished_bytes = 0;
    this.completed_message = false;
    this.completed_control_bytes = 0;
    this.on_unfinished_change = null;
    // Set by the connection: discarded inbound DATA payload bytes
    // plus the unfinished estimate, at teardown (discard_inbound),
    // for its byte-rate charge.
    this.on_discarded_bytes = null;
    this.ws.binaryType = "arraybuffer";
    this.ws.on("message", (data, is_binary) => {
      // Frames racing the close are nobody's traffic: a text frame
      // after it must not keep counting as invalid (the count is
      // what drops a live connection, and this one is already
      // gone), and a binary one must not queue for routing.
      // It still counts toward the post-close flood bound
      // (header comment), as every frame kind does.
      if (this.closed) {
        this.note_post_close_frame(data.byteLength ?? data.length ?? 0);
        return;
      }
      this.note_frame_event();
      // A completed message leaves the receiver: the chunk
      // that carried its end resets the unfinished estimate
      // when it is accounted (raw socket below), whatever
      // fragment framing the message arrived in.
      this.completed_message = true;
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
        // The frame that crossed the limit is discarded with
        // the queue behind it (terminate below), so its DATA
        // payload is charged like the tripping chunk at the
        // send-queue limit (connection.js put_data).
        const discarded = this.discarded_data_bytes(data);
        if (discarded > 0 && this.on_discarded_bytes) {
          this.on_discarded_bytes(discarded);
        }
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
      // Discard, not drain: routing the backlog would start
      // stream creation and DNS lookups for a client that has
      // already closed (cleanup would stop the connects, but the
      // work and the budget churn are the client's to waste), and
      // the queued bytes would linger until cleanup.
      this.mark_closed();
    });
    this.ws.on("ping", (data) => {
      // As message frames racing the close: a ping after it is
      // nobody's traffic and draws no pong (and no charge).
      if (this.closed) {
        this.note_post_close_frame(data.byteLength ?? data.length ?? 0);
        return;
      }
      this.note_frame_event();
      if (this.on_client_ping) {
        this.on_client_ping();
        // The count may have reached the disconnect: a ping
        // past it draws no pong and needs no accounting.
        if (this.closed) return;
      }
      this.completed_control_bytes += control_frame_wire_bytes(data.byteLength ?? data.length ?? 0);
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
      if (this.closed) {
        this.note_post_close_frame(data.byteLength ?? data.length ?? 0);
        return;
      }
      this.note_frame_event();
      if (this.pings_outstanding > 0) {
        this.pings_outstanding -= 1;
        if (this.pong_callback) this.pong_callback();
      } else if (this.on_unsolicited_pong) {
        this.on_unsolicited_pong();
        if (this.closed) return;
      }
      this.completed_control_bytes += control_frame_wire_bytes(data.byteLength ?? data.length ?? 0);
    });
    if (raw_socket) {
      // Registered after the ws stack's own data listener, so
      // by the time a chunk is accounted here the receiver has
      // already emitted the frames it completed. A chunk in
      // which a message completed resets the estimate to
      // zero: everything held before it has left the receiver,
      // and how much of the chunk was that message's fragment
      // framing - which subtracting one frame's wire bytes
      // left behind permanently, a few bytes per fragment -
      // cannot be told from here. The cost is a following
      // message whose first bytes shared the chunk: those
      // bytes are not counted for that message's life, at
      // most one chunk's worth of one message (header
      // comment). In a chunk with no completed message, what
      // remains of it past any control frames completed in it
      // (exact wire bytes: a ping interleaved between
      // fragments is not part of the message), on top of what
      // was already unfinished, is the message still
      // arriving: a client holding a near-maxPayload message
      // unfinished across many connections otherwise parks
      // that much memory per connection outside every budget.
      // The estimate counts wire bytes, fragment framing
      // included, until the completion reset clears both.
      raw_socket.on("data", (chunk) => {
        if (this.closed) {
          // Post-close bytes, garbage and unfinished
          // fragments included (header comment): counted
          // toward the flood bound, toward nothing else.
          this.note_post_close_bytes(chunk.length);
          return;
        }
        if (this.ws.readyState !== this.ws.OPEN) {
          // The receiver left OPEN while handling this chunk:
          // the peer's close frame arrived (ws has answered it
          // and waits for the TCP FIN, which a peer holding the
          // connection open may never send), or the receiver
          // rejected a frame and ws is closing with 1002 / 1009
          // (its error event already fired, synchronously,
          // before this handler). Either way the WebSocket has
          // ended and only the TCP close is outstanding, so the
          // teardown the ws close event would do happens now:
          // the unfinished estimate and the queued inbound
          // bytes leave the budget, send waiters wake, and the
          // grace terminate bounds the wait for the FIN. Bytes
          // after the close frame are nobody's traffic: the
          // closed flag above keeps them out of the estimate,
          // where they used to accumulate against the budget
          // until the TCP close. A frame completed earlier in
          // this same chunk is discarded with the queue
          // (header comment).
          this.mark_closed();
          this.arm_close_grace();
          return;
        }
        const next = this.completed_message
          ? 0
          : Math.max(
            0,
            this.unfinished_bytes + chunk.length - this.completed_control_bytes,
          );
        this.completed_message = false;
        this.completed_control_bytes = 0;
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

  // Every ending marks the socket closed the same way: the
  // flag the handlers judge by, the close waiters' wake
  // (close_waiters above), the inbound discard and the send
  // waiters' wake. What differs per ending - a grace
  // terminate, a close frame, a terminate - stays at the
  // call site.
  mark_closed() {
    this.closed = true;
    for (const wake of [...this.close_waiters]) wake();
    this.close_waiters.clear();
    this.discard_inbound();
    this.wake_send_waiters();
  }

  // One inbound frame event. At the burst limit the socket
  // stops reading for one turn: the frames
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

  // One frame event after the ending. The payload bytes
  // count only without a raw socket, whose chunks count
  // them instead (post_close_bytes above).
  note_post_close_frame(payload_bytes) {
    this.post_close_frames += 1;
    if (!this.has_raw_socket) this.post_close_bytes += payload_bytes;
    this.judge_post_close_flood();
  }

  note_post_close_bytes(bytes) {
    this.post_close_bytes += bytes;
    this.judge_post_close_flood();
  }

  // Past either existing bound the peer is flooding an
  // ended connection instead of finishing its close:
  // logged, counted and terminated now, as the inbound
  // queue and control buffer drops are, instead of being
  // parsed until the grace deadline. Terminating marks
  // closed again (a no-op) and destroys the socket, so
  // later frames never arrive; a frame already in the
  // chunk being emitted is judged by the flooded flag, so
  // the drop is logged and counted once.
  judge_post_close_flood() {
    if (this.post_close_flooded ||
        (this.post_close_frames < FRAME_BURST_LIMIT &&
        this.post_close_bytes < options.inbound_queue_limit_bytes)) return;
    this.post_close_flooded = true;
    logging.warn_limited(
      "post-close-flood",
      "traffic past the close bounds, terminating",
    );
    count("wisp_post_close_flood_close");
    this.terminate();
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

  // A byte budget is crossed, or held at its latch while
  // this connection holds an unfinished message
  // (connection.js update_budget_read_pause): reading stops
  // so inbound frames cannot grow the counted total further
  // past the budget, and resumes when the total is back
  // under it - for a held partial message, when the latch
  // clears at the resume fraction. Pongs are not read while
  // it holds either, so a budget pause sustained past the
  // pong deadline drops the connection - the bound on
  // holding the queued and partial bytes.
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
  // receiver held leaves the budget total with it. Returns the
  // estimate it held, for discard_inbound's charge.
  release_unfinished() {
    const bytes = this.unfinished_bytes;
    this.set_unfinished(0);
    this.completed_message = false;
    this.completed_control_bytes = 0;
    this.pending_pong = null;
    return bytes;
  }

  // Teardown discarding the inbound side: queued frames are
  // dropped unrouted and the unfinished estimate released, and
  // the DATA they held is reported for the byte-rate charge
  // (header comment). Every ending goes through here - the ws
  // close event, the peer's close frame, close(), terminate(),
  // and connection cleanup - and whichever comes first charges:
  // the queue is empty and the estimate zero for the rest, so
  // nothing is charged twice. The discard itself happens before
  // the report, so a failing charge cannot leave the bytes
  // counted in the budget.
  // The DATA payload of one inbound frame, or 0 for a non-DATA
  // or malformed frame: what discarding it charges.
  discarded_data_bytes(frame) {
    try {
      const packet = WispPacket.parse_all(
        new WispBuffer(new Uint8Array(frame)),
      );
      return packet.type === DataPayload.type ? packet.payload.data.size : 0;
    } catch {
      return 0;
    }
  }

  discard_inbound() {
    let bytes = 0;
    for (let i = this.data_queue.head; i < this.data_queue.items.length; i += 1) {
      bytes += this.discarded_data_bytes(this.data_queue.items[i]);
    }
    this.data_queue.discard();
    // A message completed since the last raw chunk was
    // accounted: the estimate is that message's earlier bytes,
    // already charged whole from the queue above (header
    // comment), so it is released without a second charge.
    const completed = this.completed_message;
    const unfinished = this.release_unfinished();
    if (!completed) bytes += unfinished;
    if (bytes > 0 && this.on_discarded_bytes) this.on_discarded_bytes(bytes);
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
    try {
      this.ws.pong(data, false, () => {
        this.release_control(bytes);
        this.adjust_reserved(-bytes);
        this.wake_send_waiters();
      });
    } catch (error) {
      // As a throwing send below: the callback that releases
      // the charges will never fire, so they are returned here.
      this.release_control(bytes);
      this.adjust_reserved(-bytes);
      this.wake_send_waiters();
      logging.warn_limited(
        "send-failed",
        `websocket pong failed - ${error.code || error.name}`,
      );
      count("wisp_send_failed");
    }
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
  // (connection.js), and onFlushFailed, its pair, runs there
  // only when the callback reports an error, which is where
  // the same bytes count as discarded instead. Exactly one of
  // the pair runs for a handed-over frame, and neither runs
  // when send resolves false - not handed over, or the
  // handover itself threw below - where the caller counts the
  // discard from the false, so no frame is counted twice or
  // in neither counter. Data frames wait for send-buffer space
  // first, which is what parks the upstream reader of a slow
  // client. Control frames (close, continue, info) pass
  // { control: true } and go immediately: they are tiny, and a
  // close must not queue behind a stalled download. Their
  // outstanding bytes are still capped; past the cap the client
  // is not reading and the connection is terminated instead of
  // queueing control frames without bound.
  async send(data, { control = false, stillWanted = null, onFlushed = null, onFlushFailed = null } = {}) {
    if (!this.is_open) return false;
    if (stillWanted && !stillWanted()) return false;
    // A packet's size is known without serializing it
    // (packet.js serialized_size), and it is serialized only
    // at handover below, once its reservation is granted: a
    // waiter then holds the packet, referencing the chunk its
    // caller already counts in the byte budget, instead of a
    // serialized copy counted nowhere until the grant. A raw
    // frame arrives already materialised by its caller and is
    // handed over as it is. Control frames do not wait, so
    // theirs is serialized at handover like any other, with
    // no copy held across a wait either way.
    const packet = data instanceof WispPacket ? data : null;
    const bytes = packet
      ? packet.serialized_size
      : data.byteLength ?? data.length ?? 0;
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
    try {
      this.ws.send(packet ? packet.serialize() : data, (error) => {
        if (control) this.release_control(bytes);
        this.adjust_reserved(-bytes);
        this.wake_send_waiters();
        if (!error) onFlushed?.();
        else onFlushFailed?.();
      });
    } catch (error) {
      // The handover itself threw (or serializing did), so the
      // callback that releases the reservation - and a control
      // frame's charge - will never fire: returned here, or the
      // bytes stay reserved against the send cap and the byte
      // budget for the connection's life. Logged and counted
      // like the transport error above, and false is returned
      // as for a socket already gone: the frame was not handed
      // over either way.
      if (control) this.release_control(bytes);
      this.adjust_reserved(-bytes);
      this.wake_send_waiters();
      logging.warn_limited(
        "send-failed",
        `websocket send failed - ${error.code || error.name}`,
      );
      count("wisp_send_failed");
      return false;
    }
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

  // The grace terminate (SOCKET_CLOSE_GRACE_MS above), armed
  // once by whichever ending starts the graceful close first:
  // a later ending does not restart the clock, and a peer that
  // finishes in time leaves the timer to fire on a closed
  // socket, where terminate is nothing.
  arm_close_grace() {
    if (this.close_grace_timer) return;
    this.close_grace_timer = setTimeout(() => this.ws.terminate(), SOCKET_CLOSE_GRACE_MS);
    this.close_grace_timer.unref();
  }

  close(code, reason) {
    // As on a peer close: queued inbound frames are not routed
    // past the decision to close (an idle close, a cleanup), so
    // they are discarded and their bytes leave the budget now.
    this.mark_closed();
    // Reading resumes, whatever paused it (burst, inbound
    // queue, byte budget): paused, the peer's close reply - or
    // its TCP FIN, when the peer started the ending and the
    // socket is already CLOSING, as a cleanup close after a
    // peer close frame that shared a chunk with the frames
    // that paused reading finds it - is never read, and the
    // socket is held to the grace terminate below instead of
    // closing on the reply. The resume is unconditional, not
    // gated on a reason still standing: a reason can clear
    // after the ending without resuming - recv() draining the
    // discarded queue lifts 'inbound', the budget total
    // falling at the discard lifts 'budget', the burst
    // immediate lifts 'burst', and set_read_pause resumes
    // nothing once closed - so a cleanup close that found no
    // reason left would leave the socket paused and the FIN
    // unread, held to the grace terminate. (The ws library
    // happens to resume the raw socket itself when a peer
    // close frame concludes; the wrapper does not rely on
    // that side effect.) Resume is idempotent, so a second
    // close resuming again costs nothing. Frames the peer
    // sends meanwhile are parsed by the receiver and dropped
    // by the handlers above, which see this.closed; that
    // parsing is bounded by the post-close flood count
    // (header comment), past which the connection terminates
    // instead of waiting out the grace.
    this.read_pause_reasons.clear();
    this.ws.resume();
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      this.ws.close(code, reason);
      this.arm_close_grace();
    }
    // A cleanup close after the peer already closed sends no
    // frame and arms nothing: the peer's ending armed the grace
    // itself, or the TCP close already happened.
  }

  terminate() {
    // Discard, as close() does: a terminated connection's queued
    // frames are not routed - the client is being dropped, and
    // routing its backlog would start streams for it after the
    // drop - and their bytes leave the budget total at once.
    this.mark_closed();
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

  // The last queued item, or undefined when the queue is empty.
  get tail() {
    return this.size === 0 ? undefined : this.items[this.items.length - 1];
  }

  // Replaces the tail item in place, accounting the byte
  // difference. The size does not change, so no waiting reader
  // is woken: a reader waits only while the queue is empty, and
  // the put that made it non-empty already woke one. The
  // upstream receive queue grows its tail this way when small
  // chunks coalesce into it (net.js queue_recv_chunk); every
  // other queue only puts and gets.
  replace_tail(data) {
    const old = this.tail;
    if (old === undefined) return false;
    this.items[this.items.length - 1] = data;
    this.adjust_bytes(
      (data.byteLength ?? data.length ?? 0) -
      (old.byteLength ?? old.length ?? 0),
    );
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
  // bytes must not linger in an owner's aggregate total. Returns
  // the bytes dropped, so the owner can charge discarded DATA
  // (connection.js); a second discard drops and returns nothing,
  // which is what keeps overlapping teardown paths from
  // charging one queue twice.
  discard() {
    const bytes = this.bytes;
    this.items = [];
    this.head = 0;
    this.adjust_bytes(-bytes);
    this.close();
    return bytes;
  }
}
