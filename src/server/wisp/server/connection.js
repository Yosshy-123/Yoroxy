// SPDX-License-Identifier: LGPL-3.0-or-later

// One Wisp connection: handshake, packet routing, and the stream tasks
// that move bytes between the WebSocket and each destination socket.
//
// Yoroxy patch: streams live in a Map and every close path checks object
// identity, so a stream_id reused after a close can never be killed by
// the previous stream's tasks. Requests are validated (type, port,
// hostname) before anything is logged or resolved; UDP streams are
// refused. Stream-count limits are enforced when the CONNECT arrives,
// counting streams still connecting, and aggregate per-client / global
// stream budgets are acquired there and released on close. The bytes
// held on the connection - inbound frames, a message still
// arriving in the receiver, per-stream queues both ways, chunks
// a stream task is moving, unflushed sends - count toward one
// byte budget that pauses the producers when crossed (upstream
// sockets read only into the budget headroom, net.js), and the
// gateway's aggregate budgets
// bound streams, connecting streams and counted queued bytes across
// connections. Invalid packets are counted, a CONNECT with
// invalid stream info among them: a few warnings, then the
// connection is dropped. DATA or CLOSE for a stream that is
// already gone is teardown traffic crossing the close, exempt
// against credits each announced close grants - a refused
// CONNECT's credits, and a close announced for a stream that
// never opened, rationed separately, so refusals
// cannot mint the exemption without bound (grant_teardown_credits); past
// the credits, and empty DATA anywhere, counts as invalid. DATA
// arriving during an upstream-EOF drain, before the close is
// announced, is the same crossing traffic and is exempt against
// one CONTINUE window of credits granted when that drain begins
// (begin_drain); past them it counts as invalid too, so a drain
// held open by its queued tail cannot discard DATA without bound
// on byte-rate debt alone. A client
// that stops answering pings is terminated, and a connection or stream
// that moves no bytes for the idle timeout is closed - ping replies do
// not count as activity. A client CLOSE and a clean upstream EOF do
// not discard DATA still queued for the destination: the queue drains
// to the destination and only then is FIN sent (begin_drain), so the
// tail of an upload that ends in an immediate CLOSE still arrives.
// The queued amount stays bounded by the per-stream send-queue limit
// and the byte budgets, and the stream stays registered - holding its
// stream and byte budgets, its id, and its idle deadline - until the
// drain and the upstream's own ending complete, so a slow destination
// (or one that never ends its side after FIN) holds those longer than
// an immediate teardown would; the idle timeout is the bound on that.
// A CONNECT reusing such a stream's id during the drain is refused
// with a CLOSE and counts nothing invalid, since the client that
// closed the stream cannot see the hold (route_packet).
// Upstream bytes read after a client CLOSE are discarded, but they
// are still charged to the client's byte rate and counted apart
// from delivered bytes, so closing early does not make the pull
// free or invisible. Proxied DATA this server discards
// undelivered - client DATA for a gone stream, during a drain,
// past the send-queue limit, still queued toward the
// destination or unrouted in the inbound queue when a stream
// or the connection is torn down, consumed by a failed v2
// handshake (setup_wisp_v2), an unfinished inbound
// message, and upstream bytes still queued toward the client
// or still unread in the destination socket's readable
// buffer (the winner's remainder, or a losing, failed or
// deadline-cut attempt's, net.js) - is charged to the
// same rate (charge_discarded_bytes), as is a chunk a stream
// task took and then could not deliver (counted in the same
// discard counter without a second charge, count_discarded_bytes):
// the teardown credits exempt
// crossing packets from the invalid count, not from the rate,
// and a packet-counted credit alone let a window of maximum-size
// packets (or an upstream-EOF drain held open by its queued
// tail) discard megabytes for nothing. The cost is that
// legitimate crossing DATA is charged too, exactly as bytes
// delivered would have been; it is not waited out, because the
// bytes have already arrived and pausing routing for the wait
// would block the connection's live streams behind them - the
// debt instead delays the client's subsequent bytes in either
// direction, but only down to one burst of debt: nobody sleeps
// this charge out, so in full it let connection churn stack
// future debt faster than the byte rate and throttle everyone
// sharing the client key (rate-limit.js chargeDiscarded).
// Discarded bytes past that floor are charged nothing at this
// rate; the invalid-packet, connection and CONNECT limits
// still bound how fast they can be presented.

import * as logging from "../logging.js";
import * as filter from "./filter.js";
import { AsyncQueue, AsyncWebSocket, get_conn_id } from "../websocket.js";
import { evict_dns_cache, lookup_ip, normalize_hostname, NodeTCPSocket, select_addresses } from "./net.js";
import {
  WispBuffer,
  WispPacket,
  ContinuePayload,
  ClosePayload,
  ConnectPayload,
  DataPayload,
  InfoPayload,
  close_reasons,
} from "../packet.js";
import { options } from "./options.js";
import { count } from "../../metrics.js";

export class HandshakeError extends Error {}

const HANDSHAKE_TIMEOUT_MS = 10_000;
const PING_INTERVAL_MS = 30_000;
// A client gets at least two ping intervals to answer a ping
// before it is terminated. The deadline runs from the last pong
// (or setup), and the first ping goes out one interval after
// that, so the deadline is three intervals from the last pong:
// two intervals measured from the last pong would leave only
// one interval to answer the first ping sent after it. Depending
// on where the last pong fell inside an interval, the grace for
// the first unanswered ping is two to three intervals; a client
// that never answers is held up to three intervals from setup.
const PONG_DEADLINE_MS = PING_INTERVAL_MS * 3;
// Invalid packets: warn about the first few in the window, drop
// the connection at the cap. The window slides: a long-lived
// connection that produced a few malformed packets hours apart is
// not accumulating toward a drop, only a burst of them is.
const INVALID_WARN_LIMIT = 5;
const INVALID_CLOSE_LIMIT = 50;
const INVALID_WINDOW_MS = 60_000;
// Teardown credits a refused CONNECT may mint inside one window,
// in CONTINUE windows (grant_teardown_credits). A design choice:
// eight refused streams' worth of in-flight packets per minute
// covers a page whose destinations are refused in a bunch, and
// past it a client cannot replenish its gone-stream exemption
// by asking for blocked destinations, however many CONNECT
// tokens it spends on them.
const REFUSED_CONNECT_CREDIT_WINDOWS = 8;
// Packets routed per event-loop turn. While the inbound queue
// is non-empty recv() resolves in a microtask, so without a
// bound the run loop routes a whole flood - each refused
// CONNECT drawing its CLOSE packet - in one microtask chain
// and timers and other connections wait seconds. A design
// choice: routing a refused CONNECT costs tens of
// microseconds, so a batch this size is a few milliseconds,
// and a browsing client's packets (CONNECTs are rate-limited,
// DATA is window-limited) rarely queue this deep, so the
// yield is not on its path.
const ROUTE_BATCH_PACKETS = 64;

// Credits are held as [expiry, count] batches, expiry rounded up
// to the next second: a grant is one batch however many credits
// it carries, grants inside the same second merge, and at most
// one batch per second of the window is ever live - the array
// cannot grow with the number of credits minted or consumed,
// only with the window's length in seconds. The rounding makes
// a credit live 60-61 seconds instead of exactly the window.
function credit_expiry(now) {
  return Math.ceil((now + INVALID_WINDOW_MS) / 1000) * 1000;
}

// The close reason a stream that never opened is announced
// with, judged from what actually failed so the client's error
// page can name the failure instead of guessing: a name the
// resolver would not answer is UnreachableHost, a walk every
// address refused is ConnRefused, a walk that got no answer is
// NoResponse, and a lookup this server itself cut short carries
// its reason from net.js (throttled queue, lookup deadline).
// Anything mixed or unrecognised stays the coarse NetworkError:
// a specific reason the evidence does not support would be a
// wronger answer than the coarse one. `phase` is where the
// failure happened ('lookup' or 'connect'); a connect failure's
// per-attempt codes ride on the error (net.js). The connect
// deadline is judged before the per-attempt codes: a walk the
// deadline cut short (net.js, behind a blocked connecting
// budget) may hold addresses never attempted, or attempts the
// deadline itself ended, so the codes of the attempts that did
// fail - every one refused included - are not evidence about
// the whole set, and the walk is NoResponse whatever they say.
// A walk every address actually refused settles on its last
// failure before any deadline can fire (the deadline timer is
// cleared on settle, net.js), so it carries no connect_deadline
// and stays ConnRefused.
export function stream_failure_reason(error, phase) {
  if (error?.close_reason && close_reasons[error.close_reason]) {
    return close_reasons[error.close_reason];
  }
  if (phase === "lookup") return close_reasons.UnreachableHost;
  const codes = error?.attempt_codes ?? [];
  if (error?.connect_deadline ||
      (codes.length > 0 && codes.every((code) => code === "ETIMEDOUT"))) {
    return close_reasons.NoResponse;
  }
  if (codes.length > 0 && codes.every((code) => code === "ECONNREFUSED")) {
    return close_reasons.ConnRefused;
  }
  if (codes.length > 0 &&
      codes.every((code) => code === "EHOSTUNREACH" || code === "ENETUNREACH")) {
    return close_reasons.UnreachableHost;
  }
  return close_reasons.NetworkError;
}
function prune_credits(state, now) {
  const { batches } = state;
  while (state.head < batches.length && batches[state.head][0] <= now) {
    state.total -= batches[state.head][1];
    state.head += 1;
  }
  if (state.head === batches.length) {
    batches.length = 0;
    state.head = 0;
  } else if (state.head >= 1024 && state.head * 2 >= batches.length) {
    state.batches = batches.slice(state.head);
    state.head = 0;
  }
}
function add_credits(state, expiry, amount) {
  if (amount <= 0) return;
  if (state.head === state.batches.length) {
    state.batches.length = 0;
    state.head = 0;
  }
  const last = state.batches[state.batches.length - 1];
  if (last && last[0] === expiry) last[1] += amount;
  else state.batches.push([expiry, amount]);
  state.total += amount;
}
// A byte-rate wait is charged in full (rate-limit.js), so at a
// low configured rate it can exceed the largest delay a single
// timer accepts (2^31-1 ms, past which Node fires almost at
// once). Sleep in slices instead of waking early and moving
// the bytes ahead of the rate. The wait ends early when its
// owner closes - a stream, for a byte-rate wait; the socket,
// for the CONNECT-refusal pacing wait (run) - through the
// owner's close_waiters, which its close wakes: the chunk a
// byte-rate wait holds stays counted in the byte budget for
// the whole wait, so a stream closed during a long debt wait
// (idle timeout, client CLOSE, connection cleanup) must
// release its chunk then, not when the debt would have been
// repaid - at a low rate that is hours, and the held bytes
// would keep the client and global budgets paused for
// everyone; a pacing wait slept through a close likewise
// delays cleanup past the ending that already happened.
async function sleep(ms, owner) {
  let remaining = ms;
  while (remaining > 0 && !owner.closed) {
    const slice = Math.min(remaining, 60_000);
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        owner.close_waiters.delete(wake);
        resolve();
      }, slice);
      timer.unref();
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      owner.close_waiters.add(wake);
    });
    remaining -= slice;
  }
}
// Bytes a client may queue toward one destination before the stream is
// throttled. The CONTINUE window (send_buffer_size packets, options.js)
// is packet-counted and this limit is byte-counted, and the two do not
// reconcile for large packets: a client honouring the window with
// packets over 64 KiB toward a destination that is not draining fills
// this queue (128 KiB packets at the 65th, 1 MiB packets at the 9th,
// inside the 128-packet window) and is closed ConnThrottled without a
// CONTINUE ever being due. That is the deliberate trade-off, not an
// oversight: the window cannot advertise bytes, shrinking it to the 8
// packets that would fit this queue at the 1 MiB frame cap would cut
// the bundled client's in-flight bytes per stream from 8 MiB to
// 512 KiB (its packets are at most 64 KiB, so a full window of them is
// exactly this limit and never trips it), and raising this limit to
// fit a window of maximum-size packets would only move the same close
// to the connection byte budget (16 MiB, options.js) while letting one
// stream hold that whole budget. The byte caps are the resource bound
// and win over the window; a client that chunks at 64 KiB or below
// stays inside both on one stream, and the aggregate budgets can still
// throttle a window-honouring client running many full streams at
// once, which no per-stream window could prevent either.
const SEND_QUEUE_LIMIT_BYTES = 8 * 1024 * 1024;

export class ServerStream {
  constructor(conn, stream_id, hostname, socket) {
    this.conn = conn;
    this.stream_id = stream_id;
    this.hostname = hostname; // normalized, for the per-host limit
    this.socket = socket;
    this.send_buffer = new AsyncQueue();
    this.send_buffer.on_bytes_change = (delta) => conn.adjust_queued_bytes(delta);
    this.packets_sent = 0;
    // Whether the destination connection was established. A
    // server close announced before that (the destination
    // blocked after lookup, DNS or connect failure, throttling
    // while still connecting) is a refusal the client could
    // produce for one CONNECT token, like a refused CONNECT, so its
    // teardown credits come out of the same ration
    // (close_stream); only an opened stream's close grants a
    // full window.
    this.opened = false;
    this.closed = false;
    // Graceful ending (begin_drain): draining is set once no more
    // client DATA is accepted and the queued DATA is on its way to
    // the destination ahead of FIN; client_closed says the client
    // asked for the ending, so nothing more is sent to it for this
    // stream (upstream bytes are read and discarded) and no CLOSE
    // is announced back. read_done / write_done are the two
    // directions finishing - upstream EOF, and the queue drained
    // and FIN sent - and the stream is torn down only when both
    // hold, announcing pending_close_reason if there is one (a
    // clean upstream EOF the client has not itself closed over).
    this.draining = false;
    this.client_closed = false;
    // DATA packets still exempt during an upstream-EOF drain
    // (begin_drain, route_packet); zero outside one.
    this.drain_data_credits = 0;
    this.read_done = false;
    this.write_done = false;
    this.pending_close_reason = null;
    this.close_waiters = new Set(); // byte-rate sleeps to wake on close
    this.budget_acquired = false;
    this.connecting_acquired = false;
    this.last_activity = performance.now();
    // The upstream socket reads only into the byte-budget
    // headroom (this connection's, the client's and the global
    // one, whichever is tightest) and reports when it is
    // waiting for headroom, so the pause hysteresis can be
    // armed before the budget is crossed (net.js).
    this.socket.budget_headroom = () => conn.budget_headroom();
    this.socket.on_budget_waiting = () => conn.note_budget_waiting();
    this.socket.on_queue_bytes = (delta) => conn.adjust_queued_bytes(delta);
    this.socket.on_discarded_bytes = (bytes) => conn.charge_discarded_bytes(bytes);
    // Simultaneous connection attempts beyond the first spend
    // connecting-budget units (net.js); the stream's own unit,
    // acquired at CONNECT, covers the first.
    if (conn.stream_budget) {
      this.socket.acquire_attempt = () => conn.stream_budget.tryAcquireConnecting();
      this.socket.release_attempt = () => conn.stream_budget.releaseConnecting();
    }
  }

  // Only moving bytes counts as activity: an empty DATA frame
  // must not extend the stream's or the connection's idle deadline.
  touch(byte_length) {
    if (byte_length === 0) return;
    this.last_activity = performance.now();
    this.conn.last_activity = this.last_activity;
  }

  async setup(addresses) {
    await this.socket.connect(addresses);
    if (this.closed) {
      this.socket.close();
      return;
    }
    this.opened = true;
    // A task that fails internally ends the stream as
    // NetworkError, announced like an upstream reset: closing
    // without a reason would leave the client holding a stream
    // that simply vanishes, with nothing to tell it the stream
    // is over. A stream the client already closed is announced
    // nothing (close_stream), and one already torn down is a
    // no-op there, so both tasks failing sends one CLOSE.
    this.tcp_to_ws().catch((error) => {
      logging.error(`(${this.conn.conn_id}) a tcp to ws task encountered an error - ${error.stack || error}`);
      this.close(close_reasons.NetworkError);
    });
    this.ws_to_tcp().catch((error) => {
      logging.error(`(${this.conn.conn_id}) a ws to tcp task encountered an error - ${error.stack || error}`);
      this.close(close_reasons.NetworkError);
    });
  }

  // A chunk a stream task has taken from its queue is still held
  // by the connection - through the byte-rate wait, the send
  // reservation wait and the socket write - so it counts toward
  // the byte budget until the task lets go of it. The queues
  // report their own bytes; without this, one held chunk per
  // stream (the upstream chunk size, times every stream) sat
  // outside every budget. The serialized copy a send makes
  // after its reservation is granted (websocket.js) is counted
  // separately by that reservation, as both exist from then on.
  hold_chunk(data) {
    this.conn.adjust_queued_bytes(data.byteLength);
    return () => this.conn.adjust_queued_bytes(-data.byteLength);
  }

  async tcp_to_ws() {
    // Set when a DATA frame could not be handed to the client
    // at all (below): that ending is judged after the loop,
    // apart from the upstream EOF the loop otherwise ends on.
    let send_failed = false;
    while (true) {
      const data = await this.socket.recv();
      if (data == null) break;
      const release = this.hold_chunk(data);
      try {
        // The client already closed this stream and its queued
        // DATA is draining to the destination (client_close):
        // upstream bytes are read and discarded, so a destination
        // answering the drained tail cannot block on a full send
        // buffer and stall the drain, and nothing is sent to the
        // client for a stream it has closed. Discarded bytes do
        // not count as activity: a destination that never ends
        // its side after FIN - one streaming on past the client's
        // close - is then cut by the idle deadline running from
        // the last byte that mattered, instead of holding the
        // stream for as long as it keeps sending. They are still
        // charged to the client's byte rate below, and counted
        // apart from bytes_to_client (delivered bytes only):
        // discarding is this server pulling upstream bytes at
        // the client's request, so exempting it from the rate
        // would let request-then-CLOSE cycles download without
        // limit under a configured rate, and leaving it
        // uncounted would hide that volume from the operator.
        const discarded = this.client_closed;
        if (discarded) count("bytes_discarded_after_client_close", data.byteLength);
        else this.touch(data.byteLength);
        // The client's byte rate (gateway): pause this stream, not
        // the connection, while the client is over its rate. The
        // upstream socket's queue fills meanwhile and its own pause
        // stops the reading, so the wait does not buffer without
        // bound. Activity is touched again after the wait: the
        // stream was moving bytes, just slowly. A discarded chunk
        // waits the same way - the wait is what holds the next
        // recv, and so the upstream pull, to the rate - but
        // touches nothing, before or after.
        const wait = this.conn.stream_budget?.waitBytes(data.byteLength) ?? 0;
        if (wait > 0) {
          count("byte_rate_pause");
          await sleep(wait, this);
          if (this.closed) {
            // Charged above and now discarded undelivered: it
            // counts in the discard counter, without a second
            // charge (count_discarded_bytes) - unless it was
            // read after the client's CLOSE and already counted
            // there, above.
            if (!discarded) this.conn.count_discarded_bytes(data.byteLength);
            break;
          }
          if (!discarded) this.touch(data.byteLength);
        }
        if (discarded) continue;
        const packet = new WispPacket({
          type: DataPayload.type,
          stream_id: this.stream_id,
          payload: new DataPayload({ data: new WispBuffer(data) }),
        });
        // stillWanted is re-checked after the send-reservation
        // wait: a stream closed meanwhile has already sent its
        // CLOSE (control frames bypass the reservation), and its
        // queued DATA must not follow that CLOSE onto the wire -
        // the id may already belong to a new stream. A stream the
        // client closed meanwhile is the same from the client's
        // side, except the stream itself lives on to drain its
        // queued DATA to the destination, so this task keeps
        // reading and discarding (above) instead of ending. Counted
        // in the send callback, once the frame has flushed to the
        // client - the same definition as bytes_from_client,
        // counted once a chunk flushes to the destination: a
        // frame dropped at handover, or one whose send fails,
        // was not delivered and must not inflate the counter. A
        // frame handed over whose flush then fails asynchronously
        // counts in the discard counter from that same callback
        // (onFlushFailed, websocket.js), without a second charge:
        // send resolved true, so the not-handed-over discard
        // below never sees it, and without the pair it counted
        // as neither delivered nor discarded.
        if (!(await this.conn.ws.send(packet, {
          stillWanted: () => !this.closed && !this.client_closed,
          onFlushed: () => count("bytes_to_client", data.byteLength),
          onFlushFailed: () => this.conn.count_discarded_bytes(data.byteLength),
        }))) {
          if (this.client_closed && !this.closed) {
            // The CLOSE arrived while this chunk waited: it was
            // charged to the rate above and is discarded here
            // instead of sent, so it counts with the chunks
            // read after the CLOSE (above), not as delivered.
            count("bytes_discarded_after_client_close", data.byteLength);
            continue;
          }
          // Neither closed by us nor by the client, yet the
          // frame was not handed over: the WebSocket itself is
          // gone or closing (websocket.js send). That is not
          // the destination ending the stream, and the loop
          // must not fall through to the clean-EOF judgement
          // below - no Voluntary announcement, and no draining
          // queued DATA to the destination for a client that
          // is no longer there. The chunk was charged above
          // and is discarded undelivered, so it counts in the
          // discard counter without a second charge
          // (count_discarded_bytes).
          this.conn.count_discarded_bytes(data.byteLength);
          send_failed = true;
          break;
        }
        // Handed over after the send-reservation wait: touch
        // again, as after the byte-rate wait above - the
        // chunk was moving, just slowly, and a reservation
        // wait past the idle deadline must not leave the
        // stream judged idle from when the chunk was taken.
        this.touch(data.byteLength);
      } finally {
        release();
      }
    }
    if (this.closed) return;
    if (send_failed) {
      await this.close(close_reasons.NetworkError);
      return;
    }
    // The queue closes the same way on a normal EOF and on an
    // upstream error (a reset mid-stream); the attempt's errored
    // flag is the difference. An errored ending is announced as
    // NetworkError at once and whatever DATA is still queued for
    // the destination is discarded with the stream: the
    // destination is gone, so there is nothing to drain to. A
    // clean EOF is a half-close: DATA still queued for the
    // destination drains to it ahead of FIN (begin_drain), and
    // the voluntary close is announced only once that drain
    // completes, so the announcement never overtakes the tail it
    // would otherwise have discarded. An error arriving
    // during that drain - the destination resetting after its
    // FIN, while the tail is still being written to it -
    // replaces the pending voluntary reason with NetworkError
    // (finish_drain_if_done re-judges the attempt's errored
    // flag before announcing), so the client is told the
    // stream failed, not that it ended cleanly. When the
    // client already closed the stream there is nothing to
    // announce; this EOF is simply the read side finishing
    // the drain.
    if (this.socket.current_attempt?.errored) {
      await this.close(close_reasons.NetworkError);
      return;
    }
    this.read_done = true;
    if (!this.client_closed) this.pending_close_reason = close_reasons.Voluntary;
    this.begin_drain();
    await this.finish_drain_if_done();
  }

  async ws_to_tcp() {
    while (true) {
      const data = await this.send_buffer.get();
      if (data == null) break;
      const release = this.hold_chunk(data);
      try {
        this.touch(data.byteLength);
        // As tcp_to_ws, in the other direction: the send queue and
        // the CONTINUE window hold the client back while this
        // stream waits out the client's byte rate.
        const wait = this.conn.stream_budget?.waitBytes(data.byteLength) ?? 0;
        if (wait > 0) {
          count("byte_rate_pause");
          await sleep(wait, this);
          if (this.closed) {
            // Charged above and now discarded undelivered: it
            // counts in the discard counter, without a second
            // charge (count_discarded_bytes).
            this.conn.count_discarded_bytes(data.byteLength);
            break;
          }
          this.touch(data.byteLength);
        }
        // Counted only once flushed to the destination: a chunk
        // handed to a socket that is already gone (send resolves
        // false, net.js) was not delivered. Only a delivered
        // chunk advances packets_sent toward the next CONTINUE:
        // advancing it on a failed send reopened the client's
        // window for a packet that never arrived, inviting more
        // DATA into a stream whose destination is gone. The
        // failed chunk was charged above and is discarded, so
        // it counts in the discard counter instead, without a
        // second charge (count_discarded_bytes).
        if (!(await this.socket.send(data))) {
          this.conn.count_discarded_bytes(data.byteLength);
          continue;
        }
        // Delivered after the destination-write wait: touch
        // again, as tcp_to_ws does after its reservation
        // wait, so the idle deadline runs from the delivery,
        // not from when the chunk was taken.
        this.touch(data.byteLength);
        count("bytes_from_client", data.byteLength);
        this.packets_sent += 1;
        if (this.packets_sent % (options.send_buffer_size / 2) !== 0) continue;
        const packet = new WispPacket({
          type: ContinuePayload.type,
          stream_id: this.stream_id,
          payload: new ContinuePayload({
            buffer_remaining: Math.max(0, options.send_buffer_size - this.send_buffer.size),
          }),
        });
        // As DATA above: no CONTINUE for a stream already closed
        // (its CLOSE may already be on the wire, and the id may
        // have been reused), and none while draining either: the
        // window it would reopen accepts no more DATA, so inviting
        // the client to send more only manufactures drops.
        this.conn.ws.send(packet, {
          control: true,
          stillWanted: () => !this.closed && !this.draining,
        });
      } finally {
        release();
      }
    }
    // The queue ends drained (begin_drain closed it and every
    // queued chunk above was written to the destination) or
    // discarded by a teardown that already closed the stream.
    // Only the drained ending sends FIN, after the last write,
    // and the write side is done only once that ending has
    // settled: a reset the read side reported as a clean EOF
    // surfaces as an error on the ending itself (net.js end),
    // and announcing before it settled would call that
    // ending Voluntary. The stream itself is torn down once
    // the read side has also finished (finish_drain_if_done);
    // until then it stays registered, holding its budgets
    // and idle deadline.
    if (this.closed) return;
    await this.socket.end();
    this.write_done = true;
    await this.finish_drain_if_done();
  }

  // Starts the graceful ending: no more client DATA is accepted
  // (route_packet) and the send queue is closed, which lets
  // ws_to_tcp drain what is already queued to the destination
  // and then send FIN instead of the queue being discarded
  // under it. The amount that can be held this way is what the
  // queue already held - bounded by the per-stream send-queue
  // limit in put_data and counted in the byte budgets the whole
  // time - so draining adds hold time, not hold size: a slow
  // destination keeps the stream, its budgets and its id for as
  // long as the drain (and, after a client CLOSE, the upstream's
  // own ending) takes, with the stream idle timeout as the bound
  // when no bytes move. A stream still connecting drains the
  // same way once setup starts its tasks; if the connect fails,
  // the failure close discards the queue as before.
  // An upstream-EOF drain (the client has not closed) also
  // grants one CONTINUE window of DATA credits
  // (options.send_buffer_size packets, the same window an
  // announced close credits, grant_teardown_credits): a client
  // honouring the window has at most that many packets in
  // flight toward this stream, and it cannot know the stream
  // is ending until the announcement behind the queued tail,
  // so those crossing packets are exempt (route_packet) and
  // DATA past them counts as invalid. The cost is that a
  // client not honouring the window is dropped at the invalid
  // cap during the drain instead of discarding without bound
  // on byte-rate debt alone. A client-CLOSE drain grants
  // nothing: DATA after the client's own CLOSE already counts.
  begin_drain() {
    if (this.draining || this.closed) return;
    this.draining = true;
    if (!this.client_closed) this.drain_data_credits = options.send_buffer_size;
    this.send_buffer.close();
  }

  // The client closed the stream. Its queued DATA still drains
  // to the destination ahead of FIN (begin_drain); upstream
  // bytes arriving meanwhile are read and discarded (tcp_to_ws),
  // and DATA the client had queued toward itself is dropped from
  // the send reservation now rather than after its CLOSE. A
  // stream that never opened and holds nothing has nothing to
  // drain, so it closes at once instead of connecting only to
  // send FIN. The client's close reason is not announced back
  // and does not change the drain: whatever it was, the queued
  // tail was sent before it.
  client_close() {
    this.client_closed = true;
    this.pending_close_reason = null;
    this.conn.ws.drop_unwanted_waiters();
    if (!this.opened && this.send_buffer.size === 0) {
      this.close();
      return;
    }
    this.begin_drain();
  }

  // Tears the stream down once both directions have finished a
  // drain: the queue drained and FIN sent, and the upstream EOF
  // seen. Announcing pending_close_reason here, and only here,
  // is what keeps a clean upstream EOF's CLOSE packet behind
  // the client DATA that was queued when the EOF arrived.
  // The errored flag is re-judged immediately before that
  // announcement: an error that landed during the drain
  // raises the reason to NetworkError here, and only an
  // error after this point - the announcement already
  // begun - is beyond recall.
  async finish_drain_if_done() {
    if (this.closed || !this.read_done || !this.write_done) return;
    if (this.pending_close_reason !== null &&
        this.socket.current_attempt?.errored) {
      this.pending_close_reason = close_reasons.NetworkError;
    }
    await this.close(this.pending_close_reason, this.pending_close_reason !== null);
  }

  close_buffers() {
    this.closed = true;
    // Wake byte-rate sleeps and drop send-reservation waiters for
    // this stream's frames: both hold a chunk counted in the byte
    // budget, and neither may outlive the stream (sleep above,
    // websocket.js drop_unwanted_waiters).
    for (const wake of [...this.close_waiters]) wake();
    this.close_waiters.clear();
    this.conn.ws.drop_unwanted_waiters();
    // DATA still queued here is discarded undelivered, and was
    // never charged: ws_to_tcp charges a chunk only once it
    // takes it from the queue, so the queue's remainder is
    // charged now (charge_discarded_bytes), whichever teardown
    // this is - the ConnThrottled close at a full queue, an
    // upstream reset, the idle timeout, connection cleanup. A
    // drained queue holds nothing and charges nothing, and a
    // second teardown charges nothing again. The upstream
    // receive queue's remainder is charged the same way by
    // socket.close() (net.js on_discarded_bytes): tcp_to_ws
    // charges a chunk only once it takes it, so what is still
    // queued toward the client was read from the destination
    // and never delivered.
    this.conn.charge_discarded_bytes(this.send_buffer.discard());
    // Discard, not close: nobody drains these queues after teardown,
    // and their bytes must leave the connection's budget total now.
    this.socket.close();
  }

  async close(reason = null, send_packet = true) {
    await this.conn.close_stream(this, reason, send_packet);
  }

  put_data(data) {
    // Draining accepts no more DATA (route_packet judges the
    // packet; this only keeps a late chunk out of the closed
    // queue and off the idle deadline). Discarded either way,
    // so charged like every other discarded DATA
    // (charge_discarded_bytes); route_packet charges the
    // draining case itself and never reaches here with it.
    if (this.closed || this.draining) {
      this.conn.charge_discarded_bytes(data.byteLength);
      return;
    }
    if (
      this.send_buffer.bytes + data.byteLength > SEND_QUEUE_LIMIT_BYTES ||
      this.send_buffer.size >= options.send_buffer_size * 2 ||
      this.conn.over_byte_budget(data.byteLength)
    ) {
      // Counted, not logged: this is the server's own limit
      // closing one stream, the ConnThrottled close packet
      // already tells the client, and a client can produce
      // these per stream at will. The stream idle close in
      // setup is counted the same way. An upstream reset and a
      // stream task error are not counted here: neither is a
      // limit or timeout decision of this server - the reset is
      // the destination ending the stream (announced as
      // NetworkError, tcp_to_ws) and the task error is already
      // error-logged where it is caught (setup).
      count("stream_throttled_close");
      // The chunk that crossed the limit is discarded with
      // the stream, as the queue behind it is (close_buffers
      // charges that remainder): both are charged, so filling
      // the queue and tripping this close is not a way to move
      // a queueful of bytes past the rate for nothing.
      this.conn.charge_discarded_bytes(data.byteLength);
      this.close(close_reasons.ConnThrottled);
      return;
    }
    this.touch(data.byteLength);
    this.send_buffer.put(data);
  }
}

export class ServerConnection {
  constructor(ws, {
    wisp_version,
    allowLocalTargets = false,
    destinationPolicy = null,
    destinationCidrs = null,
    destinationPorts = null,
    streamBudget = null,
    clientKey = null,
    rawSocket = null,
  } = {}) {
    this.ws = new AsyncWebSocket(ws, rawSocket);
    // Whether this connection may reach this machine's own addresses
    // is decided per connection by the gateway (the person on this
    // machine may, everyone else may not), so it cannot live in the
    // process-wide options object. filter.js reads this field. It
    // defaults to false: the SSRF guard is on unless the gateway
    // says otherwise for this one connection.
    this.allowLocalTargets = allowLocalTargets;
    // The finer-grained form of the same decision, when the
    // gateway made one: which destination classes this connection
    // may reach, the operator's destination CIDR allow-list, and
    // the destination port policy. filter.js reads these.
    this.destinationPolicy = destinationPolicy;
    this.destinationCidrs = destinationCidrs;
    this.destinationPorts = destinationPorts;
    this.wisp_version = wisp_version || options.wisp_version;
    this.streams = new Map(); // stream_id -> ServerStream
    this.conn_id = get_conn_id();
    this.invalid_packet_times = []; // monotonic timestamps inside the window
    // Teardown credits (note_gone_stream_packet), as expiry
    // batches (add_credits above), consumed from the head; and
    // the credits refused CONNECTs have minted inside the
    // window, against their separate cap.
    this.teardown_credits = { batches: [], head: 0, total: 0 };
    this.refusal_credit_grants = { batches: [], head: 0, total: 0 };
    this.ping_task = null;
    this.last_pong = performance.now();
    // Last time bytes moved on any stream, for the idle timeout.
    // Deliberately not updated by pongs, stream creation or close.
    this.last_activity = performance.now();
    this.cleaned_up = false;
    // Aggregate stream budget from the gateway (per client and global).
    // Null only when a connection is built without a gateway (tests of
    // the vendored server alone); per-connection limits still apply.
    this.stream_budget = streamBudget;
    // The gateway's identity for this client (rate limits and
    // budgets are counted against it there); DNS lookups carry it
    // so resolver slots are capped per client (net.js). Null when
    // built without a gateway, which the slot pool caps as one
    // shared bucket.
    this.client_key = clientKey;
    this.ws.on_text_frame = () => this.note_invalid("received a text frame, the protocol is binary");
    this.ws.on_client_ping = () => this.note_invalid("received a client ping");
    this.ws.on_unsolicited_pong = () => this.note_invalid("received an unsolicited pong");
    // Every byte this connection is holding - inbound frames not yet
    // routed, a message still arriving (websocket.js
    // unfinished_bytes), per-stream queues in both directions,
    // chunks a stream task is holding (hold_chunk), WebSocket
    // sends not yet flushed - as a running total. Each queue,
    // hold_chunk, the send reservation and the unfinished
    // estimate report their signed changes, so the budget check
    // is O(1) however many streams are open.
    this.queued_bytes_total = 0;
    // Hysteresis for this connection's own budget: paused once over
    // the limit, cleared only back under the resume fraction, so a
    // socket does not pause and resume on alternate chunks.
    this.budget_paused = false;
    const adjust = (delta) => this.adjust_queued_bytes(delta);
    this.ws.data_queue.on_bytes_change = adjust;
    this.ws.on_discarded_bytes = (bytes) => this.charge_discarded_bytes(bytes);
    this.ws.on_reserved_change = adjust;
    this.ws.on_unfinished_change = adjust;
    if (this.stream_budget) {
      this.stream_budget.setBudgetClearedNotify(() => this.notify_budget_cleared());
    }
  }

  adjust_queued_bytes(delta) {
    this.queued_bytes_total += delta;
    if (this.stream_budget) this.stream_budget.adjustBytes(delta);
    if (this.queued_bytes_total > options.connection_byte_budget) {
      this.budget_paused = true;
    } else if (
      this.budget_paused &&
      this.queued_bytes_total <= options.connection_byte_budget * options.budget_resume_fraction
    ) {
      this.budget_paused = false;
      this.notify_budget_cleared();
    }
    this.update_budget_read_pause();
  }

  // Inbound reading pauses while a byte budget is crossed,
  // and while a budget latch is held and this connection is
  // holding more than a chunk of unfinished message, so
  // neither completed frames nor a partial message can grow
  // the counted total further past the budget (websocket.js
  // set_budget_read_paused). Completed frames are judged on
  // the crossing itself, not the latch: the per-connection
  // inbound pause alone (websocket.js INBOUND_PAUSE_BYTES)
  // lets every connection queue that much at once, which at
  // either profile's connection cap is twice the global
  // budget, while a pause held through the whole hysteresis
  // band would block this connection's pongs and CLOSE
  // packets long after headroom returned. The unfinished
  // threshold is one socket chunk: a frame merely in
  // transit is not paused for the latch, a held partial
  // message is, and it stays paused to the resume fraction
  // because resuming it in the band lets the same message
  // grow the total past the budget again chunk by chunk.
  // Judged on every counted change, so the growth of the
  // queue or the unfinished message itself is what trips it
  // when another connection filled the aggregate budget; a
  // connection whose own counted bytes do not move while
  // others drain the total back under the budget learns of
  // it at the latch clear (notify_budget_cleared), so its
  // pause can outlast the crossing into the band.
  update_budget_read_pause() {
    this.ws.set_budget_read_paused(
      this.over_byte_budget() ||
      (this.budget_pause_active() && this.ws.unfinished_bytes > 64 * 1024),
    );
  }

  // The only moment a socket paused for a budget can learn it may
  // read again: it produces no data events while paused, and its
  // stream may be parked waiting for exactly those bytes. Only
  // sockets actually paused for a budget are notified.
  notify_budget_cleared() {
    this.update_budget_read_pause();
    if (this.budget_pause_active()) return;
    for (const stream of this.streams.values()) {
      if (stream.socket.has_budget_paused()) stream.socket.budget_cleared();
    }
  }

  budget_pause_active() {
    return this.budget_paused || (this.stream_budget?.budgetPauseActive() ?? false);
  }

  // Bytes upstream sockets may still read into the counted
  // total before a budget is crossed: the tightest of this
  // connection's, the client's and the global budget.
  budget_headroom() {
    return Math.min(
      options.connection_byte_budget - this.queued_bytes_total,
      this.stream_budget?.byteHeadroom() ?? Infinity,
    );
  }

  // An upstream socket is waiting for headroom (net.js). The
  // counted total is at or near a budget but may not have
  // crossed it - reading stopped at the budget instead of
  // past it - so the hysteresis latch is armed here, while
  // the total is still above the resume fraction: without
  // it, the drain back under the fraction would be no
  // transition and nothing would tell the socket to read
  // again. Only the level that bound the headroom arms its
  // latch, here and in the gateway (wisp-gateway.js
  // markBudgetWaiting): a level with remainder to spare
  // pausing this connection - or, at the global level,
  // every connection - until it drains to its fraction
  // would stall reads its budget never bound.
  note_budget_waiting() {
    const headroom = this.budget_headroom();
    if (options.connection_byte_budget - this.queued_bytes_total <= headroom &&
        this.queued_bytes_total >
          options.connection_byte_budget * options.budget_resume_fraction) {
      this.budget_paused = true;
    }
    this.stream_budget?.markBudgetWaiting(headroom);
    this.update_budget_read_pause();
  }

  over_byte_budget(extra = 0) {
    return (
      this.queued_bytes_total + extra > options.connection_byte_budget ||
      (this.stream_budget?.overBytes(extra) ?? false)
    );
  }

  async setup() {
    if (this.wisp_version === 2) {
      try {
        await this.setup_wisp_v2();
      } catch (error) {
        count("wisp_handshake_failed");
        logging.warn_limited("handshake", `(${this.conn_id}) error during wisp v2 handshake: ${error.message}`);
        // 1002 protocol error: the handshake did not complete,
        // so this is not the normal closure (1000) a finished
        // connection gets. A close already in flight - shutdown's
        // 1001, the peer's own - is not overwritten: the wrapper
        // only sends a close on an open socket (websocket.js),
        // and a peer that never answers the 1002 is terminated
        // after the wrapper's grace period, as an idle close is,
        // instead of holding its connection slot for the ws
        // library's close timeout.
        await this.cleanup(1002);
        throw error;
      }
    }
    // Initial CONTINUE: the client's send window for new streams.
    this.ws.send(new WispPacket({
      type: ContinuePayload.type,
      stream_id: 0,
      payload: new ContinuePayload({ buffer_remaining: options.send_buffer_size }),
    }), { control: true });
    this.last_pong = performance.now();
    this.last_activity = performance.now();
    this.ws.on_pong(() => {
      this.last_pong = performance.now();
    });
    this.ping_task = setInterval(() => {
      const now = performance.now();
      if (now - this.last_pong > PONG_DEADLINE_MS) {
        logging.warn_limited("pong-deadline", `(${this.conn_id}) no pong within ${PONG_DEADLINE_MS}ms, terminating`);
        count("wisp_pong_deadline_close");
        // As the idle close below, this fires once: the counter
        // is per connection dropped, and a terminate whose close
        // event is slow must not count (or log) again each tick.
        clearInterval(this.ping_task);
        this.ping_task = null;
        this.ws.terminate();
        return;
      }
      // Idle deadlines, judged on stream activity only.
      if (this.streams.size === 0 && now - this.last_activity > options.idle_timeout_ms) {
        // A graceful close with a reason, not a termination: the
        // client can tell an idle drop from a network failure and
        // reconnect when it next has traffic, instead of treating
        // every stream as broken. A peer that does not answer the
        // close is terminated after the wrapper's grace period
        // (websocket.js); the ping task stops either way, so this
        // fires once.
        logging.warn_limited("idle-connection", `(${this.conn_id}) idle connection closed`);
        count("wisp_idle_close");
        clearInterval(this.ping_task);
        this.ping_task = null;
        this.ws.close(1001, "idle timeout");
        return;
      }
      for (const stream of [...this.streams.values()]) {
        if (now - stream.last_activity > options.idle_timeout_ms) {
          // Counted, not logged, as the throttled stream close
          // (put_data): the TransferTimeout close packet tells
          // the client, and idle streams close per stream.
          count("stream_idle_close");
          stream.close(close_reasons.TransferTimeout);
        }
      }
      this.ws.ping();
    }, PING_INTERVAL_MS);
    this.ping_task.unref();
  }

  async setup_wisp_v2() {
    // No extensions are offered: UDP streams are disabled and there is
    // no MOTD or password auth, so the extension list is empty and the
    // client's list needs no parsing beyond the packet shape.
    this.ws.send(new WispPacket({
      type: InfoPayload.type,
      stream_id: 0,
      payload: new InfoPayload({ major_ver: this.wisp_version, minor_ver: 0, extensions: null }),
    }), { control: true });
    let timer = null;
    let data;
    // A text frame during the handshake fails it, as a
    // malformed Info packet does: the protocol is binary, and
    // a client speaking text is not mid-handshake with a v2
    // peer that a later Info packet could still complete.
    // Counted as the invalid packet it also is (note_invalid),
    // once: further text frames in the same flush are the same
    // failure, not new ones. The ordinary handler is restored
    // when the race settles, so a text frame after a completed
    // handshake is judged by the run loop's rule, not this one.
    // Arrival order decides, not flush boundaries: a binary
    // packet already queued arrived before this text frame, so
    // the text frame is judged by the ordinary rule even though
    // recv() has not resolved yet (its resolution is a
    // microtask behind the synchronous frame events of one
    // flush, and the race must not let a text frame that
    // followed the Info packet win it). Only a text frame
    // arriving with nothing queued precedes the Info packet
    // and fails the handshake.
    const onTextFrame = this.ws.on_text_frame;
    let textSeen = false;
    // Set the moment a race failure is initiated (the text
    // handler and the timer below, before either rejects), so
    // the recv() handler under it can tell a frame it took
    // after the handshake had already failed from the frame
    // that won the race, whatever order their microtasks run.
    let raceFailed = false;
    let rejectTextFrame;
    const textFrame = new Promise((_resolve, reject) => { rejectTextFrame = reject; });
    this.ws.on_text_frame = () => {
      if (this.ws.data_queue.size > 0) {
        onTextFrame();
        return;
      }
      if (textSeen) return;
      textSeen = true;
      raceFailed = true;
      this.note_invalid("received a text frame during the handshake, the protocol is binary");
      rejectTextFrame(new HandshakeError("text frame during handshake"));
    };
    // The recv() in the race keeps its claim on the inbound
    // queue when it loses: a frame arriving behind the text
    // frame (or the timeout) is still taken out of the queue
    // by it, so the teardown discard (websocket.js
    // discard_inbound) never sees it. DATA taken that way is
    // discarded undelivered and is charged here, as queued
    // DATA is there; a non-DATA or malformed frame charges
    // nothing, as there (discarded_data_bytes). The frame
    // that wins the race is not charged here - raceFailed is
    // still false when this handler runs for it, the handler
    // having been attached before the race - it is judged
    // below, where a DATA winner is charged and an Info
    // winner leaves the DATA behind it to the run loop.
    const recv = this.ws.recv();
    recv.then((frame) => {
      if (raceFailed && frame != null) {
        this.charge_discarded_bytes(this.ws.discarded_data_bytes(frame));
      }
    });
    try {
      data = await Promise.race([
        recv,
        textFrame,
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => {
            raceFailed = true;
            reject(new HandshakeError("handshake timed out"));
          }, HANDSHAKE_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
    } catch (error) {
      raceFailed = true;
      throw error;
    } finally {
      clearTimeout(timer);
      this.ws.on_text_frame = onTextFrame;
    }
    if (data == null) throw new HandshakeError("ws closed before handshake complete");
    let packet;
    try {
      packet = WispPacket.parse_all(new WispBuffer(new Uint8Array(data)));
    } catch (error) {
      throw new HandshakeError(`malformed handshake packet: ${error.message}`);
    }
    if (packet.type !== InfoPayload.type) {
      // DATA consumed as the handshake packet is discarded
      // undelivered, charged as gone-stream DATA is
      // (route_packet); the DATA queued behind it is the
      // teardown discard's, so neither is charged twice.
      if (packet.type === DataPayload.type) {
        this.charge_discarded_bytes(packet.payload.data.size);
      }
      throw new HandshakeError(`unexpected packet of type ${packet.type}`);
    }
    // The Info packet is connection-level: stream 0, as the
    // server's own Info is sent. One naming a stream is not a
    // handshake, whatever version it carries.
    if (packet.stream_id !== 0) {
      throw new HandshakeError(`Info packet with stream ID ${packet.stream_id}`);
    }
    // The client must actually speak the version it asked for
    // (any Sec-WebSocket-Protocol selects v2, wisp/server/http.js):
    // an Info naming another major version is not a v2 handshake.
    // The minor version and the extension list are deliberately
    // not interpreted, malformed extension bytes included: the
    // server's own Info above offered no extensions, so the
    // negotiation result is already on the wire - none are
    // granted, whatever the client listed - and a client that
    // requires one (UDP, password auth) can see that and leave.
    // Validating the list would mean parsing a format nothing
    // here acts on, and refusing unknown extension ids or a
    // higher minor version would break clients that merely
    // support more than this server while needing none of it.
    // IncompatibleExtensions is therefore never sent: there is
    // no extension whose absence makes the plain TCP relay
    // incompatible, and a UDP CONNECT is refused per stream
    // (HostBlocked, filter.js) like any other blocked request.
    // The cost of the tolerance is that a client speaking
    // garbage in the extension bytes still gets a working v2
    // TCP connection; it gains no extension by doing so.
    if (packet.payload.major_ver !== 2) {
      throw new HandshakeError(`unsupported wisp major version ${packet.payload.major_ver}`);
    }
  }

  // Counts a malformed or out-of-place packet inside the sliding
  // window. Returns false when the connection has used up its
  // allowance and is being dropped. Only protocol violations are
  // counted here - a CONNECT whose stream info is invalid
  // (InvalidInfo) among them; a refusal by the server's own
  // rate or budget limits, and a CONNECT refused as blocked
  // (HostBlocked), count for nothing here, however often they
  // happen.
  note_invalid(message) {
    const now = performance.now();
    const times = this.invalid_packet_times;
    while (times.length > 0 && now - times[0] > INVALID_WINDOW_MS) times.shift();
    times.push(now);
    count("invalid_packet");
    if (times.length <= INVALID_WARN_LIMIT) {
      logging.warn_limited("invalid-packet", `(${this.conn_id}) ${message}`);
    }
    if (times.length >= INVALID_CLOSE_LIMIT) {
      logging.warn_limited("invalid-packet", `(${this.conn_id}) too many invalid packets, closing`);
      count("wisp_invalid_close");
      this.ws.terminate();
      return false;
    }
    return true;
  }

  // DATA or CLOSE for a stream that is already gone: the client
  // cannot know the exact moment the server closed it, so packets
  // in flight crossing that close are teardown traffic, not a
  // protocol violation. The exemption is credited per
  // server-initiated close, not per connection: a client
  // honouring the CONTINUE window has at most send_buffer_size
  // packets in flight toward one stream, so each close the
  // server announces grants that many credits, expiring after
  // the invalid-packet window. A connection-wide allowance of
  // one window was the wrong dimension - a page teardown closing
  // its 256 streams at once legitimately crosses thousands of
  // packets - and an unbounded exemption would let a client
  // flood gone-stream packets forever and never accumulate
  // toward a drop. Credits outstanding are capped at every
  // stream the connection may hold times the window, the most
  // teardown traffic that can legitimately be in flight; a
  // close announced past the cap grants only the room left.
  // A refused CONNECT is different: no stream ever existed, and
  // although a well-formed one is charged to the CONNECT bucket
  // (route_packet), the bucket's burst alone is a few hundred
  // refusals at once, so an uncapped grant per refusal would
  // let a client mint a full cap of credits with them and
  // spend them on gone-stream packets that then never count -
  // replenishing them the same way, forever. So credits minted
  // by refused CONNECTs (validation, stream limits, budgets,
  // the CONNECT rate) and by closes of streams that were
  // admitted but never opened (blocked after lookup, DNS or
  // connect failure) are capped separately, by total granted
  // inside the window rather than outstanding, so consuming
  // them does not reopen the mint. The close packet itself is
  // still sent either way; only the exemption is rationed.
  grant_teardown_credits(refused_connect = false) {
    const now = performance.now();
    prune_credits(this.teardown_credits, now);
    const cap = options.stream_limit_total * options.send_buffer_size;
    let grant = Math.min(options.send_buffer_size, cap - this.teardown_credits.total);
    if (refused_connect) {
      prune_credits(this.refusal_credit_grants, now);
      const refusal_cap = REFUSED_CONNECT_CREDIT_WINDOWS * options.send_buffer_size;
      grant = Math.min(grant, refusal_cap - this.refusal_credit_grants.total);
      if (grant <= 0) return;
      add_credits(this.refusal_credit_grants, credit_expiry(now), grant);
    }
    add_credits(this.teardown_credits, credit_expiry(now), grant);
  }

  note_gone_stream_packet() {
    prune_credits(this.teardown_credits, performance.now());
    const credits = this.teardown_credits;
    if (credits.total > 0) {
      const head = credits.batches[credits.head];
      head[1] -= 1;
      credits.total -= 1;
      if (head[1] === 0) {
        credits.head += 1;
        if (credits.head === credits.batches.length) {
          credits.batches.length = 0;
          credits.head = 0;
        }
      }
      return;
    }
    this.note_invalid("packet for a stream that is already gone, past the teardown credits");
  }

  create_stream(stream_id, hostname, port) {
    const normalized = normalize_hostname(hostname);
    const limit_reason = filter.check_stream_limits(this, normalized);
    if (limit_reason) {
      count("stream_refused_limit");
      this.send_close_packet(stream_id, limit_reason, true);
      return;
    }
    if (this.stream_budget && !this.stream_budget.tryAcquire(normalized)) {
      count("stream_refused_budget");
      this.send_close_packet(stream_id, close_reasons.ConnThrottled, true);
      return;
    }
    if (this.stream_budget && !this.stream_budget.tryAcquireConnecting()) {
      count("stream_refused_connecting_budget");
      this.stream_budget.release(normalized);
      this.send_close_packet(stream_id, close_reasons.ConnThrottled, true);
      return;
    }
    let socket;
    let stream;
    try {
      socket = new NodeTCPSocket(port);
      stream = new ServerStream(this, stream_id, normalized, socket);
    } catch (err) {
      // No stream took ownership of the units above, so
      // they go back here instead of standing until the
      // gateway closes.
      if (this.stream_budget) {
        this.stream_budget.releaseConnecting();
        this.stream_budget.release(normalized);
      }
      throw err;
    }
    stream.budget_acquired = Boolean(this.stream_budget);
    stream.connecting_acquired = Boolean(this.stream_budget);
    this.streams.set(stream_id, stream);
    // Creating a stream is not activity for the idle deadline, and
    // neither is closing one (close_stream): only bytes moving are
    // (ServerStream.touch). A client cycling CONNECT/CLOSE without
    // moving bytes must not keep an otherwise idle connection
    // alive past the deadline.
    (async () => {
      let phase = "lookup";
      try {
        const addresses = await lookup_ip(normalized, this.client_key);
        phase = "connect";
        if (this.streams.get(stream_id) !== stream) return; // closed during lookup
        const allowed = filter.allowed_addresses(this, addresses);
        if (allowed.length === 0) {
          // No destination in the log: it is the visitor's browsing
          // history, and warnings are kept.
          count("stream_refused_destination");
          logging.warn_limited("stream-refused", `(${this.conn_id}) refusing to create a stream (destination blocked)`);
          await stream.close(close_reasons.HostBlocked);
          return;
        }
        // The addresses handed to the connect walk: the allowed
        // subset, capped as connect() caps it. Only their
        // failure is evidence about the cached answer, and only
        // when that set is the whole cached set or the whole
        // set a walk selects from it (evict_dns_cache compares
        // sets, net.js): a name whose selected addresses were
        // filtered out has not been shown stale.
        const attempted = select_addresses(allowed);
        try {
          await stream.setup(attempted);
          // Counted at establishment, not at admission: a stream
          // still resolving or connecting has opened nothing, and
          // one that fails below is stream_failed, never both.
          if (this.streams.get(stream_id) === stream) count("stream_opened");
        } catch (error) {
          // A walk in which every address failed
          // (all_addresses_failed, net.js) is evidence the
          // answer may be stale, so the next stream to this
          // name resolves afresh instead of inheriting the
          // same addresses. A walk cut short by its deadline
          // behind a blocked connecting budget - late
          // addresses never started, or started late and still
          // running when the deadline ended them - has not
          // shown their failure, and evicting on it would drop
          // a possibly good answer for a local budget
          // shortage. A stream the client closed while
          // connecting is not that evidence either: its connect
          // rejects because the socket was destroyed under it,
          // and evicting then would let one client flush the
          // shared cache for everyone by cycling CONNECT/CLOSE
          // against a name.
          if (this.streams.get(stream_id) === stream && error.all_addresses_failed) {
            evict_dns_cache(normalized, attempted);
          }
          throw error;
        }
      } catch (error) {
        if (this.streams.get(stream_id) !== stream) return;
        count("stream_failed");
        // Code only when there is one: a resolver or connect
        // error's message embeds the destination, which is the
        // visitor's browsing history. A codeless error is this
        // process's own (a lookup queue or deadline, a stream
        // closed while connecting), and its message names no
        // destination, so it is the diagnostic worth logging.
        logging.warn_limited("stream-failed", `(${this.conn_id}) creating a stream failed - ${error.code || error.message}`);
        await stream.close(stream_failure_reason(error, phase));
      } finally {
        this.release_connecting(stream);
      }
    })();
  }

  // Identity-checked: only the stream currently registered under its id
  // can close (and announce) itself, so tasks of a replaced stream are
  // no-ops.
  release_connecting(stream) {
    if (!stream.connecting_acquired) return;
    stream.connecting_acquired = false;
    this.stream_budget?.releaseConnecting();
  }

  async close_stream(stream, reason = null, send_packet = true) {
    if (stream.budget_acquired) {
      stream.budget_acquired = false;
      this.stream_budget?.release(stream.hostname);
    }
    this.release_connecting(stream);
    if (this.streams.get(stream.stream_id) !== stream) {
      stream.close_buffers();
      return;
    }
    this.streams.delete(stream.stream_id);
    stream.close_buffers();
    // A stream the client already closed gets no announcement
    // back, whatever ended it here (its drain finishing, the
    // idle timeout, an upstream error): the client has closed
    // its side and a CLOSE for that id can only cross whatever
    // the id does next.
    if (reason && send_packet && !stream.client_closed) {
      await this.send_close_packet(stream.stream_id, reason, !stream.opened);
    }
  }

  // Proxied DATA this server discards undelivered, charged to
  // the client's byte rate and counted apart from delivered
  // bytes (header comment, metrics.js bytes_discarded):
  // gone-stream and draining DATA in route_packet, the chunk
  // that trips the send-queue limit and a late chunk in
  // put_data, both queue remainders at stream teardown
  // (close_buffers, and net.js for the upstream side),
  // DATA a failed v2 handshake consumed (setup_wisp_v2), and
  // unrouted inbound DATA with the unfinished-message estimate
  // at connection teardown (websocket.js discard_inbound).
  // Those are every discard of proxied DATA that no task took:
  // a chunk a stream task took from its queue was charged
  // there, delivered or not, and when it is then discarded -
  // the stream closed during its byte-rate wait, the
  // destination send failed, the frame could not be handed to
  // the client or its flush failed after handover - it is
  // counted in the same counter through count_discarded_bytes
  // below, without a second charge. The
  // upstream remainder - the
  // queue's plus the destination socket's readable buffer,
  // which the byte budget never counted while it waited - is
  // what it never took of what this process pulled. Bytes
  // still in the kernel's receive buffer were never pulled
  // and are not charged; they cannot be counted from here.
  // Upstream bytes read after a client
  // CLOSE are the one discard not charged here: tcp_to_ws
  // waits them out at the rate and counts them apart
  // (bytes_discarded_after_client_close). The wait this charge
  // returns is not slept out - the bytes have already arrived,
  // and pausing routing for it would block the connection's
  // live streams behind discarded bytes; the debt delays the
  // client's subsequent bytes instead, in either direction,
  // and reconnecting does not clear it (rate-limit.js). The
  // charge stops at one burst of debt (chargeDiscardedBytes):
  // past that floor discarded bytes are counted here but
  // charged nothing at the byte rate. No byte_rate_pause is
  // counted: no chunk waits.
  charge_discarded_bytes(bytes) {
    if (bytes <= 0) return;
    count("bytes_discarded", bytes);
    this.stream_budget?.chargeDiscardedBytes(bytes);
  }

  // The counter half alone, for a chunk a stream task already
  // charged to the byte rate when it took it and then discarded
  // undelivered (tcp_to_ws, ws_to_tcp): counting it here keeps
  // bytes_discarded the whole discarded volume, and charging
  // it again through charge_discarded_bytes would bill the
  // same bytes twice.
  count_discarded_bytes(bytes) {
    if (bytes <= 0) return;
    count("bytes_discarded", bytes);
  }

  // One CONNECT against the per-client bucket (wisp-gateway.js);
  // true when it may proceed, and always true when rate limiting
  // is off (no budget, or a budget whose limiter is off).
  charge_connect() {
    return !this.stream_budget || this.stream_budget.takeConnect();
  }

  // How long routing pauses after a CONNECT the bucket refused:
  // this client's next shared pacing slot (wisp-gateway.js
  // reserveConnectPace), so refusal replies leave at the rate
  // tokens return in aggregate across the client's connections,
  // not at that rate per connection. A budget without pacing
  // (tests) paces nothing.
  connect_pace_ms() {
    return this.stream_budget?.reserveConnectPace?.() ?? 0;
  }

  // Routes one packet. The return is a pacing delay in
  // milliseconds for the run loop, set only by a CONNECT the
  // rate bucket refused (below); every other packet returns
  // undefined and routing continues at once.
  route_packet(buffer) {
    // A packet that does not parse is the client's invalid
    // packet, counted here; an error routing a packet that
    // parsed is this server's failure and propagates to the
    // run loop, which counts and logs it apart
    // (wisp_routing_error) instead of accumulating it toward
    // the invalid-packet drop. The parse is the whole
    // boundary: nothing past it is judged malformed by
    // throwing.
    let packet;
    try {
      packet = WispPacket.parse_all(buffer);
    } catch (error) {
      this.note_invalid(`routing a packet failed - ${error.message}`);
      return;
    }
    try {
      return this.route_parsed_packet(packet);
    } catch (error) {
      // A CONNECT whose routing failed inside this server -
      // stream creation throwing before the stream registered,
      // above all - still owes the client an ending for that
      // id: unannounced, the client holds a stream that never
      // opens and never closes. NetworkError, as a stream task
      // failing internally is announced (ServerStream.setup).
      // Only an id no stream is registered under: a registered
      // stream is live in the client's view too, and a CLOSE
      // for it would read as that stream ending; its own
      // ending announces itself. Stream 0 is the connection's,
      // never a stream to close. The error itself propagates
      // to the run loop's count and log either way.
      if (packet.type === ConnectPayload.type && packet.stream_id !== 0 &&
          !this.streams.has(packet.stream_id)) {
        this.send_close_packet(packet.stream_id, close_reasons.NetworkError, true);
      }
      throw error;
    }
  }

  route_parsed_packet(packet) {
    if (packet.stream_id === 0) {
      // Discarded DATA is charged even here, as gone-stream
      // DATA is below; the invalid count is separate.
      if (packet.type === DataPayload.type) {
        this.charge_discarded_bytes(packet.payload.data.size);
      }
      this.note_invalid("received packet with stream ID 0 after handshake");
      return;
    }
    const stream = this.streams.get(packet.stream_id);

    if (packet.type === ConnectPayload.type) {
      if (stream) {
        // A CONNECT reusing the id of a stream the client itself
        // closed, still draining its queued DATA to the
        // destination (client_close), is a client that reasonably
        // believes the id is free: the drain is this server's
        // hold, invisible to it. Refuse it with a CLOSE it can
        // act on (retry under another id, or once the drain
        // ends) and count nothing invalid - silently counting it
        // blackholed the reused id, and repeating the cycle
        // dropped the connection at the invalid cap for traffic
        // no rule the client could see was broken. The refusal is
        // a refused CONNECT for teardown-credit purposes, rationed
        // like the others (send_close_packet), so it cannot mint
        // exemption without bound. DATA for the id is still judged
        // as the old stream's (below): after the client's own
        // CLOSE it counts, refusal or not, because the two
        // streams' DATA cannot be told apart on the wire.
        // A duplicate CONNECT for a stream the client has not
        // closed stays a silent invalid packet: the stream is
        // live in the client's own view too, and a CLOSE for the
        // id would read as that live stream ending.
        if (stream.client_closed) {
          // Charged like any other CONNECT that draws a reply
          // (below): uncharged, repeating this against one
          // draining stream drew close packets without bound
          // for as long as the drain lasted. The reply is the
          // same ConnThrottled either way; an empty bucket
          // additionally paces routing (route_packet's return).
          const charged = this.charge_connect();
          if (!charged) count("connect_rate_refused");
          this.send_close_packet(packet.stream_id, close_reasons.ConnThrottled, true);
          return charged ? undefined : this.connect_pace_ms();
        }
        this.note_invalid("received a CONNECT packet for a stream which already exists");
        return;
      }
      const { stream_type, port, hostname } = packet.payload;
      // Validate before the hostname is resolved, so a malformed
      // name reaches neither the log nor the resolver. The two
      // refusals differ in what they cost. An invalid request
      // (InvalidInfo: an undefined stream type, a port outside
      // 1-65535, a hostname that is not a name) is a protocol
      // violation no real client sends, so it counts as an
      // invalid packet and spends no CONNECT budget: without
      // the count, a client could flood invalid CONNECTs
      // forever, each drawing a close packet, and the
      // connection would never be dropped. A blocked request
      // (HostBlocked: UDP, a blocked port, a port outside the
      // operator's policy) is well-formed, so it counts nothing
      // invalid - but it is charged to the CONNECT bucket like
      // a CONNECT that proceeds: uncharged, one connection
      // repeating it drew tens of thousands of close packets a
      // second and held most of a core indefinitely, and the
      // charge is what makes the bucket (and the pacing below)
      // bound it. The cost of charging is that a page asking
      // for many blocked destinations spends the same budget
      // its real streams need - behind shared NAT, everyone's
      // budget for that client key - and past the bucket it
      // hears ConnThrottled instead of HostBlocked. The
      // destination is never logged either way: it is the
      // visitor's browsing history, so the invalid-packet log
      // names no part of it.
      const refusal = filter.check_stream_request(
        stream_type, hostname, port, this.destinationPorts,
      );
      if (refusal === close_reasons.InvalidInfo) {
        count("stream_refused_request");
        this.send_close_packet(packet.stream_id, refusal, true);
        this.note_invalid("received a CONNECT packet with invalid stream info");
        return;
      }
      if (!this.charge_connect()) {
        // Over the CONNECT rate: a throttled close, and nothing
        // else - for a blocked request as for one that would
        // have proceeded, so the reply does not say which. The
        // return paces routing behind the client's shared
        // pacing slot (run): the close packet itself is the
        // work a refusal flood makes the server do, and
        // answering each packet at once left that work
        // unbounded however the CONNECTs were charged, while
        // counting refusals as invalid would drop a shared-NAT
        // connection for a burst that is a limit working, not
        // a protocol violation (note_invalid). Pacing bounds
        // the client's refusal replies to the refill rate in
        // aggregate; the cost is that packets queued behind a
        // refused CONNECT on the same connection - DATA for
        // its live streams included - wait the shared queue
        // behind every refusal the client's other connections
        // reserved ahead of them, and a CONNECT routed after
        // the wait may find a refilled token and proceed
        // instead of being refused.
        count("connect_rate_refused");
        this.send_close_packet(packet.stream_id, close_reasons.ConnThrottled, true);
        return this.connect_pace_ms();
      }
      if (refusal) {
        count("stream_refused_request");
        this.send_close_packet(packet.stream_id, refusal, true);
        return;
      }
      this.create_stream(packet.stream_id, hostname, port);
    } else if (packet.type === DataPayload.type) {
      // Empty DATA moves no bytes and no real client sends it
      // (the transport only frames bytes a destination socket
      // produced or a page wrote); it is an out-of-place packet,
      // counted like any other, for a live stream or a gone one.
      if (packet.payload.data.size === 0) {
        this.note_invalid("received an empty DATA packet");
        return;
      }
      // DATA for a stream that is gone is teardown traffic
      // crossing the close, exempt against the credits that
      // close granted (note_gone_stream_packet) and dropped
      // either way. The credits exempt it from the invalid
      // count only: discarded, it is still charged to the
      // byte rate (charge_discarded_bytes), within the credits
      // and past them alike.
      if (!stream) {
        this.charge_discarded_bytes(packet.payload.data.size);
        this.note_gone_stream_packet();
        return;
      }
      // DATA for a draining stream is dropped either way, but
      // the two drainings judge it differently. After the
      // client's own CLOSE it is a packet past the end of the
      // stream the client itself declared, which no real client
      // sends: counted, so flooding it still drops the
      // connection. During an upstream-EOF drain the CLOSE
      // announcement is still behind the queued tail
      // (tcp_to_ws), so the client cannot know the stream is
      // ending and its DATA is teardown traffic crossing that
      // close, exempt against the one CONTINUE window of
      // credits the drain granted (begin_drain), as gone-stream
      // DATA is against its close's credits; past them it
      // counts as invalid, so an EOF drain held open by a slow
      // destination cannot discard DATA without bound on
      // byte-rate debt alone, which routing never waits out.
      // Either way it is discarded DATA and charged to the
      // byte rate (charge_discarded_bytes), within the credits
      // and past them alike.
      if (stream.draining) {
        this.charge_discarded_bytes(packet.payload.data.size);
        if (stream.client_closed) {
          this.note_invalid("received a DATA packet after the client's CLOSE for the stream");
        } else if (stream.drain_data_credits > 0) {
          stream.drain_data_credits -= 1;
        } else {
          this.note_invalid("received a DATA packet during an upstream-EOF drain, past the teardown credits");
        }
        return;
      }
      stream.put_data(packet.payload.data.bytes);
    } else if (packet.type === ContinuePayload.type) {
      this.note_invalid("client sent a CONTINUE packet, this should never be possible");
    } else if (packet.type === ClosePayload.type) {
      // Same teardown race as DATA above: both sides closing at
      // once is not a protocol violation, within the same
      // credits.
      if (!stream) {
        this.note_gone_stream_packet();
        return;
      }
      // A second CLOSE from the client is a packet past the end
      // it already declared, counted as DATA after its CLOSE is
      // above. A first CLOSE during an upstream-EOF drain is
      // both sides closing at once: the drain continues and the
      // pending announcement is cancelled (client_close).
      if (stream.client_closed) {
        this.note_invalid("received a second CLOSE packet for the stream");
        return;
      }
      stream.client_close();
    } else {
      this.note_invalid(`received packet of unexpected type ${packet.type}`);
    }
  }

  async send_close_packet(stream_id, reason, refused_connect = false) {
    // Every close the server announces - a stream it closed, a
    // CONNECT it refused - can have the client's packets
    // crossing it; credit that teardown before the announcement
    // goes out (note_gone_stream_packet). A refused CONNECT's
    // credits, and a never-opened stream's, come out of the
    // separate ration there (close_stream). Most callers do
    // not await this - routing must not park behind a close
    // announcement - so a failure here is counted and logged
    // here rather than surfacing as an unhandled rejection in
    // a caller that never held the promise; the stream or
    // refusal it announced is already settled either way.
    try {
      this.grant_teardown_credits(refused_connect);
      await this.ws.send(new WispPacket({
        type: ClosePayload.type,
        stream_id,
        payload: new ClosePayload({ reason: reason || close_reasons.Unknown }),
      }), { control: true });
    } catch (error) {
      count("wisp_close_packet_failed");
      logging.error_limited("close-packet-failed", `(${this.conn_id}) sending a close packet failed - ${error.stack || error}`);
    }
  }

  async run() {
    let routed = 0;
    while (true) {
      const data = await this.ws.recv();
      if (data == null) break;
      let pace_ms = 0;
      try {
        // data is an ArrayBuffer; the Uint8Array constructor does not copy.
        pace_ms = this.route_packet(new WispBuffer(new Uint8Array(data))) || 0;
      } catch (error) {
        // Not a parse failure - route_packet counts those
        // invalid itself - so this is an internal routing
        // error: counted and logged apart, the packet dropped
        // and routing continued, as it was when this counted
        // invalid, but without spending the client's
        // invalid-packet allowance on this server's failure.
        // The log is rate-limited under its own key, as a
        // client that can trigger the error at will would
        // otherwise write a line per packet.
        count("wisp_routing_error");
        logging.error_limited("routing-error", `(${this.conn_id}) routing a packet failed - ${error.stack || error}`);
      }
      if (pace_ms > 0) {
        // A CONNECT the rate bucket refused (route_packet):
        // routing waits its shared pacing slot out before the
        // next packet, so the client's refusal replies are
        // bounded by the refill rate instead of the sender's.
        // The wait is a timer, so other connections, pings and
        // timers run through it; this connection's queued
        // packets wait behind it. It ends early when the
        // socket closes (sleep, websocket.js close_waiters):
        // the next recv() then resolves null and cleanup runs,
        // instead of both waiting the slot out. Unref'd, as
        // every other timer here: a pacing wait alone must not
        // hold the process open once shutdown has closed
        // everything else.
        routed = 0;
        await sleep(pace_ms, this.ws);
        continue;
      }
      routed += 1;
      if (routed >= ROUTE_BATCH_PACKETS) {
        routed = 0;
        // Yield to timers and I/O (ROUTE_BATCH_PACKETS above):
        // a setImmediate turn, not a microtask, is what lets
        // the rest of the process run between batches.
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    await this.cleanup();
  }

  // Server shutdown (wisp-gateway.js): a graceful 1001 close, so
  // the client can tell a going-away server from a dropped
  // connection and reconnect elsewhere. Queued inbound frames
  // are discarded by the wrapper's close, the run loop ends, and
  // cleanup closes the streams; the gateway destroys the socket
  // if the peer does not answer within its grace period.
  shutdown() {
    this.ws.close(1001, "server shutdown");
  }

  async cleanup(close_code = undefined) {
    if (this.cleaned_up) return;
    this.cleaned_up = true;
    clearInterval(this.ping_task);
    try {
      for (const stream of [...this.streams.values()]) {
        try {
          await this.close_stream(stream);
        } catch (error) {
          // One stream failing to close must not stop the
          // rest, or the discard and close below. The failure
          // is logged here rather than masking the ending that
          // brought the connection to cleanup (a failed
          // handshake's error is the caller's to throw).
          logging.error(`(${this.conn_id}) closing a stream during cleanup failed - ${error.stack || error}`);
        }
      }
    } finally {
      // Inbound frames still queued - pipelined behind a failed
      // handshake, or left when routing stopped at the invalid-packet
      // limit - are discarded, not drained: nobody routes them now,
      // and their bytes must leave the connection's budget total and
      // the gateway's aggregate totals with the connection, instead
      // of counting against every later connection.
      this.ws.discard_inbound();
      this.stream_budget?.dispose();
      this.ws.close(close_code);
    }
  }
}
