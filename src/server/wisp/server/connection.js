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
// queued on the connection - inbound frames, per-stream queues both
// ways, unflushed sends - count toward one byte budget that pauses
// the producers when crossed, and the gateway's aggregate budgets
// bound streams, connecting streams and counted queued bytes across
// connections. Invalid packets are counted: a few
// warnings, then the connection is dropped; DATA or CLOSE for a
// stream that is already gone is teardown traffic, not invalid. A client
// that stops answering pings is terminated, and a connection or stream
// that moves no bytes for the idle timeout is closed - ping replies do
// not count as activity.

import * as logging from "../logging.js";
import * as filter from "./filter.js";
import { AsyncQueue, AsyncWebSocket, get_conn_id } from "../websocket.js";
import { evict_dns_cache, lookup_ip, normalize_hostname, NodeTCPSocket } from "./net.js";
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
// A client gets two ping intervals to answer before it is terminated.
const PONG_DEADLINE_MS = PING_INTERVAL_MS * 2;
// Invalid packets: warn about the first few in the window, drop
// the connection at the cap. The window slides: a long-lived
// connection that produced a few malformed packets hours apart is
// not accumulating toward a drop, only a burst of them is.
const INVALID_WARN_LIMIT = 5;
const INVALID_CLOSE_LIMIT = 50;
const INVALID_WINDOW_MS = 60_000;
// How long an idle connection gets to answer the graceful close
// before it is terminated anyway.
const IDLE_CLOSE_GRACE_MS = 5_000;

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}
// Bytes a client may queue toward one destination before the stream is
// throttled. The CONTINUE window (send_buffer_size packets) is the normal
// flow control; this only stops a client ignoring it.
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
    this.closed = false;
    this.budget_acquired = false;
    this.connecting_acquired = false;
    this.last_activity = performance.now();
    // The upstream socket pauses while a byte-budget pause is active
    // (this connection's, the client's, or the global one), not only
    // when this stream's own queue is full.
    this.socket.budget_pause_active = () => conn.budget_pause_active();
    this.socket.on_queue_bytes = (delta) => conn.adjust_queued_bytes(delta);
    // Simultaneous connection attempts beyond the first spend
    // connecting-budget units (net.js); the stream's own unit,
    // acquired at CONNECT, covers the first.
    if (conn.stream_budget) {
      this.socket.acquire_attempt = () => conn.stream_budget.tryAcquireConnecting();
      this.socket.release_attempt = () => conn.stream_budget.releaseConnecting();
    }
  }

  touch() {
    this.last_activity = performance.now();
    this.conn.last_activity = this.last_activity;
  }

  async setup(addresses) {
    await this.socket.connect(addresses);
    if (this.closed) {
      this.socket.close();
      return;
    }
    this.tcp_to_ws().catch((error) => {
      logging.error(`(${this.conn.conn_id}) a tcp to ws task encountered an error - ${error}`);
      this.close();
    });
    this.ws_to_tcp().catch((error) => {
      logging.error(`(${this.conn.conn_id}) a ws to tcp task encountered an error - ${error}`);
      this.close();
    });
  }

  async tcp_to_ws() {
    while (true) {
      const data = await this.socket.recv();
      if (data == null) break;
      this.touch();
      // The client's byte rate (gateway): pause this stream, not
      // the connection, while the client is over its rate. The
      // upstream socket's queue fills meanwhile and its own pause
      // stops the reading, so the wait does not buffer without
      // bound. Activity is touched again after the wait: the
      // stream was moving bytes, just slowly.
      const wait = this.conn.stream_budget?.waitBytes(data.byteLength) ?? 0;
      if (wait > 0) {
        count("byte_rate_pause");
        await sleep(wait);
        if (this.closed) break;
        this.touch();
      }
      count("bytes_to_client", data.byteLength);
      const packet = new WispPacket({
        type: DataPayload.type,
        stream_id: this.stream_id,
        payload: new DataPayload({ data: new WispBuffer(data) }),
      });
      if (!(await this.conn.ws.send(packet))) break;
    }
    await this.close(close_reasons.Voluntary);
  }

  async ws_to_tcp() {
    while (true) {
      const data = await this.send_buffer.get();
      if (data == null) break;
      this.touch();
      // As tcp_to_ws, in the other direction: the send queue and
      // the CONTINUE window hold the client back while this
      // stream waits out the client's byte rate.
      const wait = this.conn.stream_budget?.waitBytes(data.byteLength) ?? 0;
      if (wait > 0) {
        count("byte_rate_pause");
        await sleep(wait);
        if (this.closed) break;
        this.touch();
      }
      count("bytes_from_client", data.byteLength);
      await this.socket.send(data);
      this.packets_sent += 1;
      if (this.packets_sent % (options.send_buffer_size / 2) !== 0) continue;
      const packet = new WispPacket({
        type: ContinuePayload.type,
        stream_id: this.stream_id,
        payload: new ContinuePayload({
          buffer_remaining: Math.max(0, options.send_buffer_size - this.send_buffer.size),
        }),
      });
      this.conn.ws.send(packet, { control: true });
    }
    await this.close();
  }

  close_buffers() {
    this.closed = true;
    // Discard, not close: nobody drains these queues after teardown,
    // and their bytes must leave the connection's budget total now.
    this.send_buffer.discard();
    this.socket.close();
  }

  async close(reason = null, send_packet = true) {
    await this.conn.close_stream(this, reason, send_packet);
  }

  put_data(data) {
    if (this.closed) return;
    if (
      this.send_buffer.bytes + data.byteLength > SEND_QUEUE_LIMIT_BYTES ||
      this.send_buffer.size >= options.send_buffer_size * 2 ||
      this.conn.over_byte_budget(data.byteLength)
    ) {
      this.close(close_reasons.ConnThrottled);
      return;
    }
    this.touch();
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
  } = {}) {
    this.ws = new AsyncWebSocket(ws);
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
    this.ping_task = null;
    this.last_pong = performance.now();
    // Last stream activity (create / data / close), for the idle
    // timeout. Deliberately not updated by pongs.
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
    // Every byte this connection is holding - inbound frames not yet
    // routed, per-stream queues in both directions, WebSocket sends
    // not yet flushed - as a running total. Each queue and the send
    // reservation report their signed changes, so the budget check is
    // O(1) however many streams are open.
    this.queued_bytes_total = 0;
    // Hysteresis for this connection's own budget: paused once over
    // the limit, cleared only back under the resume fraction, so a
    // socket does not pause and resume on alternate chunks.
    this.budget_paused = false;
    const adjust = (delta) => this.adjust_queued_bytes(delta);
    this.ws.data_queue.on_bytes_change = adjust;
    this.ws.on_reserved_change = adjust;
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
  }

  // The only moment a socket paused for a budget can learn it may
  // read again: it produces no data events while paused, and its
  // stream may be parked waiting for exactly those bytes. Only
  // sockets actually paused for a budget are notified.
  notify_budget_cleared() {
    if (this.budget_pause_active()) return;
    for (const stream of this.streams.values()) {
      if (stream.socket.has_budget_paused()) stream.socket.budget_cleared();
    }
  }

  budget_pause_active() {
    return this.budget_paused || (this.stream_budget?.budgetPauseActive() ?? false);
  }

  over_byte_budget(extra = 0) {
    return (
      this.queued_bytes_total + extra > options.connection_byte_budget ||
      (this.stream_budget?.overBytes(extra) ?? false)
    );
  }

  async setup() {
    logging.info(`setting up new wisp v${this.wisp_version} connection with id ${this.conn_id}`);
    if (this.wisp_version === 2) {
      try {
        await this.setup_wisp_v2();
      } catch (error) {
        logging.warn_limited("handshake", `(${this.conn_id}) error during wisp v2 handshake: ${error.message}`);
        await this.cleanup();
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
        this.ws.terminate();
        return;
      }
      // Idle deadlines, judged on stream activity only.
      if (this.streams.size === 0 && now - this.last_activity > options.idle_timeout_ms) {
        // A graceful close with a reason, not a termination: the
        // client can tell an idle drop from a network failure and
        // reconnect when it next has traffic, instead of treating
        // every stream as broken. A peer that does not answer the
        // close is terminated after the grace period; the ping
        // task stops either way, so this fires once.
        logging.warn_limited("idle-connection", `(${this.conn_id}) idle connection closed`);
        count("wisp_idle_close");
        clearInterval(this.ping_task);
        this.ping_task = null;
        this.ws.close(1001, "idle timeout");
        const grace = setTimeout(() => this.ws.terminate(), IDLE_CLOSE_GRACE_MS);
        grace.unref();
        return;
      }
      for (const stream of [...this.streams.values()]) {
        if (now - stream.last_activity > options.idle_timeout_ms) {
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
    try {
      data = await Promise.race([
        this.ws.recv(),
        new Promise((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new HandshakeError("handshake timed out")),
            HANDSHAKE_TIMEOUT_MS,
          );
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (data == null) throw new HandshakeError("ws closed before handshake complete");
    let packet;
    try {
      packet = WispPacket.parse_all(new WispBuffer(new Uint8Array(data)));
    } catch (error) {
      throw new HandshakeError(`malformed handshake packet: ${error.message}`);
    }
    if (packet.type !== InfoPayload.type) {
      throw new HandshakeError(`unexpected packet of type ${packet.type}`);
    }
  }

  // Counts a malformed or out-of-place packet inside the sliding
  // window. Returns false when the connection has used up its
  // allowance and is being dropped. Only protocol violations are
  // counted here; a refusal by the server's own rate or budget
  // limits is answered with a throttled close and counts for
  // nothing, however often it happens.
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

  create_stream(stream_id, type, hostname, port) {
    const normalized = normalize_hostname(hostname);
    const limit_reason = filter.check_stream_limits(this, normalized);
    if (limit_reason) {
      count("stream_refused_limit");
      this.send_close_packet(stream_id, limit_reason);
      return;
    }
    if (this.stream_budget && !this.stream_budget.tryAcquire(normalized)) {
      count("stream_refused_budget");
      this.send_close_packet(stream_id, close_reasons.ConnThrottled);
      return;
    }
    if (this.stream_budget && !this.stream_budget.tryAcquireConnecting()) {
      count("stream_refused_connecting_budget");
      this.stream_budget.release(normalized);
      this.send_close_packet(stream_id, close_reasons.ConnThrottled);
      return;
    }
    count("stream_opened");
    const socket = new NodeTCPSocket(port);
    const stream = new ServerStream(this, stream_id, normalized, socket);
    stream.budget_acquired = Boolean(this.stream_budget);
    stream.connecting_acquired = Boolean(this.stream_budget);
    this.streams.set(stream_id, stream);
    this.last_activity = performance.now();
    (async () => {
      try {
        const addresses = await lookup_ip(normalized, this.client_key);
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
        try {
          await stream.setup(allowed);
        } catch (error) {
          // Every attempt to the cached addresses failed; the answer
          // may be stale, so the next stream to this name resolves
          // afresh instead of inheriting the same addresses.
          evict_dns_cache(normalized);
          throw error;
        }
      } catch (error) {
        if (this.streams.get(stream_id) !== stream) return;
        logging.warn_limited("stream-failed", `(${this.conn_id}) creating a stream failed - ${error.code || error.name}`);
        await stream.close(close_reasons.NetworkError);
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
    this.last_activity = performance.now();
    if (this.streams.get(stream.stream_id) !== stream) {
      stream.close_buffers();
      return;
    }
    this.streams.delete(stream.stream_id);
    if (reason) {
      logging.info(`(${this.conn_id}) closing stream for reason ${reason}`);
    }
    stream.close_buffers();
    if (reason && send_packet) await this.send_close_packet(stream.stream_id, reason);
  }

  route_packet(buffer) {
    const packet = WispPacket.parse_all(buffer);
    if (packet.stream_id === 0) {
      this.note_invalid("received packet with stream ID 0 after handshake");
      return;
    }
    const stream = this.streams.get(packet.stream_id);

    if (packet.type === ConnectPayload.type) {
      if (stream) {
        this.note_invalid("received a CONNECT packet for a stream which already exists");
        return;
      }
      if (this.stream_budget && !this.stream_budget.takeConnect()) {
        // Over the CONNECT rate: a throttled close, and nothing
        // else. Behind shared NAT one client key is many people,
        // and a burst past the rate is a limit working, not a
        // protocol violation - it must not accumulate toward
        // dropping the connection (note_invalid).
        count("connect_rate_refused");
        this.send_close_packet(packet.stream_id, close_reasons.ConnThrottled);
        return;
      }
      const { stream_type, port, hostname } = packet.payload;
      // Validate before the hostname is resolved. The destination
      // is never logged: it is the visitor's browsing history.
      const refusal = filter.check_stream_request(
        stream_type, hostname.trim(), port, this.destinationPorts,
      );
      if (refusal) {
        count("stream_refused_request");
        this.send_close_packet(packet.stream_id, refusal);
        return;
      }
      this.create_stream(packet.stream_id, stream_type, hostname, port);
    } else if (packet.type === DataPayload.type) {
      // DATA for a stream that is gone is ordinary teardown traffic:
      // the client cannot know the exact moment the server closed
      // it, and in-flight data crossing a close must not accumulate
      // toward dropping the whole connection. Dropped silently.
      if (!stream) return;
      stream.put_data(packet.payload.data.bytes);
    } else if (packet.type === ContinuePayload.type) {
      this.note_invalid("client sent a CONTINUE packet, this should never be possible");
    } else if (packet.type === ClosePayload.type) {
      // Same teardown race as DATA above: both sides closing at
      // once is not a protocol violation.
      if (!stream) return;
      stream.close(packet.payload.reason, false);
    } else {
      this.note_invalid(`received packet of unexpected type ${packet.type}`);
    }
  }

  async send_close_packet(stream_id, reason) {
    await this.ws.send(new WispPacket({
      type: ClosePayload.type,
      stream_id,
      payload: new ClosePayload({ reason: reason || close_reasons.Unknown }),
    }), { control: true });
  }

  async run() {
    while (true) {
      const data = await this.ws.recv();
      if (data == null) break;
      try {
        // data is an ArrayBuffer; the Uint8Array constructor does not copy.
        this.route_packet(new WispBuffer(new Uint8Array(data)));
      } catch (error) {
        if (!this.note_invalid(`routing a packet failed - ${error.message}`)) break;
      }
    }
    await this.cleanup();
  }

  async cleanup() {
    if (this.cleaned_up) return;
    this.cleaned_up = true;
    clearInterval(this.ping_task);
    for (const stream of [...this.streams.values()]) {
      await this.close_stream(stream);
    }
    // Inbound frames still queued - pipelined behind a failed
    // handshake, or left when routing stopped at the invalid-packet
    // limit - are discarded, not drained: nobody routes them now,
    // and their bytes must leave the connection's budget total and
    // the gateway's aggregate totals with the connection, instead
    // of counting against every later connection.
    this.ws.data_queue.discard();
    logging.info(`(${this.conn_id}) wisp connection closed`);
    this.stream_budget?.dispose();
    this.ws.close();
  }
}
