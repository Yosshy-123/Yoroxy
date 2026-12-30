/*
 * Backpressure on the Wisp relay: a fast upstream and a client that
 * stops reading must not make the server buffer the whole download.
 *
 * Two caps bound what the server holds for one stream: the WebSocket
 * send buffer (options.send_buffer_limit_bytes, 2 MiB, in
 * src/server/wisp/server/options.js, reserved against in
 * src/server/wisp/websocket.js; while it is over the limit the
 * tcp_to_ws task stays parked in send() and stops reading the
 * destination) and the destination socket's receive queue
 * (RECV_QUEUE_LIMIT_BYTES, 1 MiB, in
 * src/server/wisp/server/net.js; the socket is paused while it holds
 * that much). Kernel buffers on both loopback legs add a few MiB on
 * top, and their sizes are the OS's business, so the exact plateau is
 * not asserted. The observable proxy is the upstream itself: how many
 * bytes it managed to hand to its socket. With backpressure that count
 * stalls far below the offered total and stays flat while the client
 * is paused; without it, the upstream would drain the whole body into
 * server memory at loopback speed. Resuming the client must then
 * deliver every byte, proving the stall was flow control, not a
 * dropped or truncated stream.
 *
 * BP-T2 covers the connection-wide byte budget (16 MiB shared by every
 * queue on the connection): with several fast streams on one connection
 * and a client that stops reading, the budget — not any single stream's
 * caps — is what pauses the upstreams, and every stream must resume and
 * deliver in full once the client reads again. A pause that never lifts
 * would leave the streams stalled forever after the client resumes.
 *
 * BP-T6 covers the chunk-object dimension of the receive queue: a
 * byte-at-a-time upstream's small chunks coalesce into the queue's
 * tail entry, so the queued objects stay in proportion to the
 * counted bytes instead of one object per byte. BP-T7 covers the
 * same shape on
 * the client side, in the ws receiver: an unfinished frame delivered
 * in tiny pieces, and a message split into many fragments, are cut at
 * the explicit chunk/fragment caps, while a maximum-size frame in
 * MSS-sized pieces and a message in hundreds of fragments pass.
 *
 * BP-T8 covers the event-loop bound on inbound floods: routing
 * yields between batches, so a timer fires while a flood of
 * refused CONNECTs is still draining instead of after all of
 * it. BP-T9 covers an unfinished message counting toward the
 * byte budget while it is held in the receiver. BP-T11 covers
 * that estimate returning to zero when a message completes,
 * fragmented or not, instead of leaking its fragment framing
 * into the budget for the connection's life, and BP-T11b a
 * teardown discarding in the completion chunk, before that
 * reset, charging the completed message once. BP-T10 covers
 * upstream reads filling the connection budget without
 * overshooting it a chunk per stream. BP-T12 covers a peer that
 * sends its close frame and then holds the TCP connection open:
 * the held bytes leave the budget at the close frame and later
 * bytes count toward nothing. BP-T13 covers the same ending
 * discarding the inbound queue, waking send waiters and arming
 * the grace terminate. BP-T16 covers the discard charge for
 * upstream bytes still in the destination socket's readable
 * buffer, outside the byte budget, at teardown. BP-T17 covers
 * a graceful close resuming a read-paused socket, even when
 * the pause reasons cleared after the ending, so the peer's
 * close reply or FIN can be read. BP-T19 covers inbound
 * reading pausing while a byte budget is crossed, so
 * completed frames cannot queue past the aggregate budget a
 * connection at a time, and a waiting upstream arming only
 * the latch of the level that bound its headroom. BP-T20
 * covers traffic flooding past a graceful close: counted
 * against the burst and inbound byte bounds and terminated
 * past either, instead of being parsed for the whole grace.
 */
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { WISP, connectPacket, wispAttempt, wispPacket, closeWs } from '../../support/wisp-client.mjs';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { ServerConnection, ServerStream } from '../../../src/server/wisp/server/connection.js';
import { AsyncWebSocket } from '../../../src/server/wisp/websocket.js';
import { WispBuffer, WispPacket, DataPayload } from '../../../src/server/wisp/packet.js';
import { NodeTCPSocket } from '../../../src/server/wisp/server/net.js';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';

const TOTAL = 64 * 1024 * 1024;
const CHUNK = Buffer.alloc(64 * 1024, 0x61);
const VOLUNTARY = 0x02; // Wisp CLOSE reason: the destination ended the stream

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * Waits until `queued()` has been flat for a full window and stays flat
 * (within one chunk) for a second one, and returns the plateau. One
 * flat window alone is not a stall: on a starved runner the upstream
 * may simply not have been scheduled yet, and it would resume filling
 * during the next window. That case re-enters the wait instead of
 * failing; only a count that never settles hits the deadline.
 */
async function waitForPlateau(queued, deadlineMs, label) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    let plateau = queued();
    let stableSince = Date.now();
    while (Date.now() - stableSince < 600) {
      assert.ok(Date.now() < deadline, `${label} (queued ${mib(queued())})`);
      await sleep(100);
      const now = queued();
      if (now !== plateau) {
        plateau = now;
        stableSince = Date.now();
      }
    }
    await sleep(600);
    if (queued() - plateau <= CHUNK.length) return plateau;
  }
}
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

/*
 * A TCP upstream that offers TOTAL bytes as fast as the relay accepts
 * them, honouring its own socket's drain. `queued()` is how many bytes
 * it has handed to the socket so far.
 */
async function startFastUpstream() {
  let socket = null;
  let queued = 0;
  const server = net.createServer((upstream) => {
    socket = upstream;
    upstream.on('error', () => {});
    const pump = () => {
      while (queued < TOTAL) {
        const n = Math.min(CHUNK.length, TOTAL - queued);
        queued += n;
        if (!upstream.write(n === CHUNK.length ? CHUNK : CHUNK.subarray(0, n))) {
          upstream.once('drain', pump);
          return;
        }
      }
      upstream.end();
    };
    pump();
  });
  return {
    port: await listenLoopback(server),
    queued: () => queued,
    close: () =>
      new Promise((resolve) => {
        socket?.destroy();
        server.close(resolve);
      }),
  };
}

describe('server: Wisp backpressure', () => {
  it('BP-T1: a client that stops reading stalls the upstream instead of buffering the download', async () => {
    const upstream = await startFastUpstream();
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);

    const attempt = await wispAttempt(port);
    assert.equal(attempt.status, 101);
    const ws = attempt.ws;
    let received = 0;
    let closeReason = null;
    ws.on('message', (data) => {
      const packet = Buffer.from(data);
      if (packet.readUInt32LE(1) !== 1) return;
      if (packet[0] === WISP.DATA) received += packet.length - 5;
      else if (packet[0] === WISP.CLOSE) closeReason = packet[5];
    });

    try {
      ws.send(connectPacket(1, '127.0.0.1', upstream.port));
      // The slow client: stop reading the WebSocket's TCP socket, so
      // everything the relay sends piles up against the caps instead
      // of being consumed. Paused before the stream's data can flow.
      // (_socket is the ws client's underlying net.Socket; there is no
      // public pause on the WebSocket itself.)
      ws._socket.pause();

      // Wait for the upstream's queued count to stop growing: the
      // relay's buffers and the kernel windows are full and the
      // upstream is parked on drain.
      const plateau = await waitForPlateau(
        () => upstream.queued(),
        30000,
        `upstream never stalled (of ${mib(TOTAL)} offered)`
      );
      assert.ok(plateau > 0, 'the upstream did start sending');
      assert.ok(
        plateau < TOTAL / 2,
        `upstream stalled at ${mib(plateau)} of ${mib(TOTAL)} offered: the relay's caps, not the whole body`
      );
      assert.equal(received, 0, 'the paused client consumed nothing while the upstream stalled');

      // The plateau held for a second flat window (waitForPlateau):
      // the buffered amount is bounded while the client stays paused.
      assert.ok(
        upstream.queued() - plateau <= CHUNK.length,
        `queued grew from ${mib(plateau)} to ${mib(upstream.queued())} while the client stayed paused`
      );

      // Resume: the whole body arrives, byte for byte in count, and
      // the stream ends normally.
      ws._socket.resume();
      const resumeDeadline = Date.now() + 30000;
      while (received < TOTAL) {
        assert.ok(Date.now() < resumeDeadline, `after resuming, only ${mib(received)} of ${mib(TOTAL)} arrived`);
        await sleep(100);
      }
      assert.equal(received, TOTAL, 'every offered byte was delivered after the pause');
      const closeDeadline = Date.now() + 15000;
      while (closeReason === null && Date.now() < closeDeadline) await sleep(50);
      assert.equal(closeReason, VOLUNTARY, 'the stream closed because the upstream ended, not by throttling');
    } finally {
      ws._socket?.resume();
      await closeWs(ws);
      await Promise.all([app.close(), upstream.close()]);
    }
  });

  it('BP-T2: the connection byte budget pauses many streams together and every one resumes', async () => {
    const STREAMS = 8;
    const PER_STREAM = 16 * 1024 * 1024;
    const offered = STREAMS * PER_STREAM;

    // One upstream port; each accepted socket offers PER_STREAM bytes.
    const sockets = new Set();
    let queued = 0;
    const upstreamServer = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      let sent = 0;
      const pump = () => {
        while (sent < PER_STREAM) {
          const n = Math.min(CHUNK.length, PER_STREAM - sent);
          sent += n;
          queued += n;
          if (!socket.write(n === CHUNK.length ? CHUNK : CHUNK.subarray(0, n))) {
            socket.once('drain', pump);
            return;
          }
        }
        socket.end();
      };
      pump();
    });
    const upstreamPort = await listenLoopback(upstreamServer);

    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);

    const attempt = await wispAttempt(port);
    assert.equal(attempt.status, 101);
    const ws = attempt.ws;
    const received = new Map();
    const closeReasons = new Map();
    ws.on('message', (data) => {
      const packet = Buffer.from(data);
      const streamId = packet.readUInt32LE(1);
      if (streamId < 1 || streamId > STREAMS) return;
      if (packet[0] === WISP.DATA) received.set(streamId, (received.get(streamId) || 0) + packet.length - 5);
      else if (packet[0] === WISP.CLOSE) closeReasons.set(streamId, packet[5]);
    });

    try {
      for (let id = 1; id <= STREAMS; id++) ws.send(connectPacket(id, '127.0.0.1', upstreamPort));
      ws._socket.pause();

      // The upstreams stall far below the offered total: the shared byte
      // budget bounds what the connection holds across all streams.
      const plateau = await waitForPlateau(
        () => queued,
        30000,
        `upstreams never stalled (of ${mib(offered)} offered)`
      );
      assert.ok(plateau > 0, 'the upstreams did start sending');
      assert.ok(
        plateau < offered / 2,
        `upstreams stalled at ${mib(plateau)} of ${mib(offered)} offered across ${STREAMS} streams`
      );

      // Resume: the budget drains, paused sockets read again, and every
      // stream delivers its full body and closes normally.
      ws._socket.resume();
      const resumeDeadline = Date.now() + 60000;
      const totalReceived = () => [...received.values()].reduce((a, b) => a + b, 0);
      while (totalReceived() < offered) {
        assert.ok(
          Date.now() < resumeDeadline,
          `after resuming, only ${mib(totalReceived())} of ${mib(offered)} arrived ` +
            `(per stream: ${[...received.values()].map(mib).join(', ')})`
        );
        await sleep(100);
      }
      for (let id = 1; id <= STREAMS; id++) {
        assert.equal(received.get(id), PER_STREAM, `stream ${id} delivered in full`);
      }
      const closeDeadline = Date.now() + 15000;
      while (closeReasons.size < STREAMS && Date.now() < closeDeadline) await sleep(50);
      for (let id = 1; id <= STREAMS; id++) {
        assert.equal(closeReasons.get(id), VOLUNTARY, `stream ${id} closed because its upstream ended`);
      }
    } finally {
      ws._socket?.resume();
      await closeWs(ws);
      for (const socket of sockets) socket.destroy();
      await Promise.all([app.close(), new Promise((resolve) => upstreamServer.close(resolve))]);
    }
  });

  it('BP-T3: DATA or CONTINUE queued behind the send reservation is dropped once its stream closes', async () => {
    // A fake ws whose sends never flush until released, so the
    // reservation fills and later frames wait on it.
    const sent = [];
    const flushers = [];
    const fakeWs = {
      OPEN: 1,
      readyState: 1,
      binaryType: null,
      on() {},
      send(data, cb) { sent.push(Buffer.from(data)); flushers.push(cb); },
      close() {},
      terminate() {},
      ping() {},
      pause() {},
      resume() {},
    };
    const ws = new AsyncWebSocket(fakeWs);
    const frame = (byte, size) => Buffer.alloc(size, byte);
    // Fill the 2 MiB reservation with frames that stay unflushed.
    const fillers = [];
    for (let i = 0; i < 4; i++) fillers.push(ws.send(frame(0x61 + i, 512 * 1024)));
    await sleep(10);
    assert.equal(sent.length, 4, 'the reservation is full of unflushed frames');

    // A stream's DATA waits for space; the stream then closes
    // (its CLOSE bypasses the reservation as a control frame).
    let streamOpen = true;
    const dataSend = ws.send(frame(0x02, 1024), { stillWanted: () => streamOpen });
    await sleep(10);
    streamOpen = false;
    // The stream's other task now tries its CONTINUE, as it does
    // after a destination write that raced the close.
    const continueSend = ws.send(frame(0x03, 16), {
      control: true,
      stillWanted: () => streamOpen,
    });
    const closeSend = ws.send(frame(0x04, 16), { control: true });
    assert.equal(await closeSend, true, 'the CLOSE goes out past the reservation');
    assert.equal(await continueSend, false, 'CONTINUE for the closed stream is dropped');
    // Space frees: the waiting DATA must be dropped, not sent
    // after the CLOSE (its stream id may already be reused).
    for (const flush of flushers.splice(0)) flush();
    assert.equal(await dataSend, false, 'DATA queued before the close is dropped');
    assert.ok(!sent.some((b) => b[0] === 0x02), 'the dropped DATA never reached the wire');
    assert.ok(!sent.some((b) => b[0] === 0x03), 'the dropped CONTINUE never reached the wire');
    assert.ok(sent.some((b) => b[0] === 0x04), 'the CLOSE did reach the wire');
    await Promise.all(fillers);
  });

  it('BP-T14: a packet is serialized only once its send reservation is granted', async () => {
    // Serializing before the reservation wait held a copy of
    // every waiting frame - one chunk per stream - outside
    // the byte budget for the whole wait: the caller's chunk
    // counted (BP-T2b), its copy did not, until the grant
    // counted the copy as the reservation. The packet now
    // waits as a packet, referencing the counted chunk, and
    // is serialized at handover; a waiter dropped as no
    // longer wanted is never serialized at all.
    const sent = [];
    const flushers = [];
    const fakeWs = {
      OPEN: 1,
      readyState: 1,
      binaryType: null,
      on() {},
      send(data, cb) { sent.push(Buffer.from(data)); flushers.push(cb); },
      close() {},
      terminate() {},
      ping() {},
      pause() {},
      resume() {},
    };
    const ws = new AsyncWebSocket(fakeWs);
    const frame = (byte, size) => Buffer.alloc(size, byte);
    const dataPacket = () => {
      const packet = new WispPacket({
        type: DataPayload.type,
        stream_id: 1,
        payload: new DataPayload({ data: new WispBuffer(new Uint8Array(1024).fill(0x02)) }),
      });
      let serializes = 0;
      const serialize = packet.serialize.bind(packet);
      packet.serialize = () => { serializes += 1; return serialize(); };
      return { packet, serializes: () => serializes };
    };

    const fillers = [];
    for (let i = 0; i < 4; i++) fillers.push(ws.send(frame(0x61 + i, 512 * 1024)));
    await sleep(10);
    assert.equal(sent.length, 4, 'the reservation is full of unflushed frames');

    const waiting = dataPacket();
    const dataSend = ws.send(waiting.packet, { stillWanted: () => true });
    await sleep(10);
    assert.equal(waiting.serializes(), 0,
      'no serialized copy exists while the frame waits for its reservation');
    assert.equal(sent.length, 4, 'and nothing was handed over');

    for (const flush of flushers.splice(0)) flush();
    assert.equal(await dataSend, true, 'the frame goes out once space frees');
    assert.equal(waiting.serializes(), 1, 'serialized once, at handover');
    assert.equal(sent.at(-1).length, 5 + 1024, 'header plus payload on the wire');
    assert.equal(sent.at(-1)[0], DataPayload.type);
    assert.equal(sent.at(-1).readUInt32LE(1), 1, 'for its stream');
    for (const flush of flushers.splice(0)) flush();
    await Promise.all(fillers);

    // A waiter whose stream closes while it waits is dropped
    // without ever being serialized.
    const refill = [];
    for (let i = 0; i < 4; i++) refill.push(ws.send(frame(0x61 + i, 512 * 1024)));
    await sleep(10);
    let streamOpen = true;
    const dropped = dataPacket();
    const droppedSend = ws.send(dropped.packet, { stillWanted: () => streamOpen });
    await sleep(10);
    streamOpen = false;
    ws.drop_unwanted_waiters();
    assert.equal(await droppedSend, false, 'the unwanted frame is dropped');
    assert.equal(dropped.serializes(), 0, 'and was never serialized');
    for (const flush of flushers.splice(0)) flush();
    await Promise.all(refill);
  });

  it('BP-T2b: a chunk a stream task is holding counts toward the byte budget', async () => {
    // Between leaving its queue and the send/write completing, a
    // chunk is held by the stream task (byte-rate wait, send
    // reservation wait, socket write). It must stay in the
    // connection's counted total for that whole span, in both
    // directions, or one held chunk per stream sits outside every
    // budget.
    let counted = 0;
    const conn = {
      adjust_queued_bytes: (delta) => { counted += delta; },
      charge_discarded_bytes: () => {},
      count_discarded_bytes: () => {},
      budget_pause_active: () => false,
      over_byte_budget: () => false,
      stream_budget: null,
      last_activity: 0,
      ws: { send: () => new Promise(() => {}) }, // never granted/flushed
    };
    const chunk = Buffer.alloc(64 * 1024, 0x62);
    let recvCalls = 0;
    const socket = {
      recv: async () => (++recvCalls === 1 ? chunk : null),
      send: () => new Promise(() => {}), // write never flushes
      close: () => {},
    };
    const stream = new ServerStream(conn, 1, 'example.com', socket);
    const tcpTask = stream.tcp_to_ws();
    tcpTask.catch(() => {});
    await sleep(50);
    assert.equal(counted, chunk.length, 'upstream chunk held for the client is counted');

    counted = 0;
    stream.put_data(chunk);
    assert.equal(counted, chunk.length, 'queued client chunk is counted');
    const wsTask = stream.ws_to_tcp();
    wsTask.catch(() => {});
    await sleep(50);
    assert.equal(counted, chunk.length, 'client chunk held for the destination stays counted');
  });

  it('BP-T4: DATA immediately followed by CLOSE reaches the destination in full, then FIN', async () => {
    // The CLOSE must not discard DATA still queued for the
    // destination: the queue drains first and only then does the
    // destination see FIN. Sent back to back with the CONNECT, so
    // the DATA is queued before the destination connection is even
    // established - the shape where most of the tail is at risk.
    let received = 0;
    let upstreamEnded = false;
    let upstreamSocket = null;
    const upstream = net.createServer((socket) => {
      upstreamSocket = socket;
      socket.on('error', () => {});
      socket.on('data', (data) => { received += data.length; });
      socket.on('end', () => { upstreamEnded = true; });
    });
    await listenLoopback(upstream);
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const attempt = await wispAttempt(port);
    assert.equal(attempt.status, 101);
    const ws = attempt.ws;
    try {
      const PACKETS = 10;
      const PACKET_BYTES = 1024;
      ws.send(connectPacket(1, '127.0.0.1', upstream.address().port));
      for (let i = 0; i < PACKETS; i++) {
        ws.send(wispPacket(WISP.DATA, 1, Buffer.alloc(PACKET_BYTES, 0x63)));
      }
      ws.send(wispPacket(WISP.CLOSE, 1, Buffer.from([VOLUNTARY])));
      const deadline = Date.now() + 10000;
      while (!(received === PACKETS * PACKET_BYTES && upstreamEnded)) {
        assert.ok(
          Date.now() < deadline,
          `destination got ${received} of ${PACKETS * PACKET_BYTES} bytes, FIN seen: ${upstreamEnded}`
        );
        await sleep(20);
      }
      assert.equal(received, PACKETS * PACKET_BYTES, 'every queued byte arrived before the FIN');
      assert.equal(upstreamEnded, true, 'the destination saw FIN after the drained DATA');
    } finally {
      await closeWs(ws);
      upstreamSocket?.destroy();
      await Promise.all([app.close(), new Promise((resolve) => upstream.close(resolve))]);
    }
  });

  it('BP-T5: upstream EOF drains queued DATA to the destination before FIN and the CLOSE packet', async () => {
    // A destination that half-closes (EOF) while client DATA is
    // still queued for it: the queue drains to the destination,
    // then FIN, and only then is the stream closed and announced.
    // The destination write is gated, so the ordering is exact.
    const events = [];
    const conn = {
      adjust_queued_bytes: () => {},
      charge_discarded_bytes: () => {},
      count_discarded_bytes: () => {},
      budget_pause_active: () => false,
      over_byte_budget: () => false,
      stream_budget: null,
      last_activity: 0,
      ws: {
        send: () => Promise.resolve(true),
        drop_unwanted_waiters: () => {},
      },
      close_stream: async (stream, reason) => { events.push(`close:${reason}`); },
    };
    let releaseSend = null;
    const socket = {
      current_attempt: { errored: false },
      recv: async () => null, // upstream EOF at once
      send: (data) => new Promise((resolve) => {
        releaseSend = () => { events.push(`sent:${data[0]}`); resolve(true); };
      }),
      end: () => { events.push('fin'); },
      close: () => { events.push('destroy'); },
    };
    const stream = new ServerStream(conn, 1, 'example.com', socket);
    stream.opened = true;
    for (const byte of [0x61, 0x62, 0x63]) stream.put_data(Buffer.alloc(1024, byte));
    const wsTask = stream.ws_to_tcp();
    const tcpTask = stream.tcp_to_ws();
    await sleep(20);
    assert.deepEqual(events, [], 'nothing is closed or announced while DATA is still queued');
    for (let i = 0; i < 3; i++) {
      releaseSend();
      await sleep(20);
    }
    await Promise.all([wsTask, tcpTask]);
    assert.deepEqual(
      events,
      ['sent:97', 'sent:98', 'sent:99', 'fin', `close:${VOLUNTARY}`],
      'queued DATA drains in order, then FIN, then the announced close'
    );
  });

  it('BP-T6: a byte-at-a-time upstream coalesces into the receive queue tail, then drains in full', async () => {
    // One byte at a time, each waited into the receive queue
    // before the next is written, so each byte arrives as its
    // own read chunk: queued as its own entry, the queue would
    // hold one chunk object per counted byte while nobody
    // reads, and the byte budgets would bound the bytes but
    // not the heap. Small chunks coalesce into the tail entry
    // instead (net.js queue_recv_chunk), up to one read chunk
    // (64 KiB), so the whole drip is one queued object, the
    // queue's byte accounting and the signed changes reported
    // to the connection total still sum to the bytes queued,
    // and draining delivers every byte in order. Past one read
    // chunk a new tail starts: the second phase drips 1 KiB
    // chunks of distinct bytes across that boundary and the
    // delivered stream is still byte-for-byte the written one,
    // in a handful of entries.
    let upstreamSocket = null;
    const upstream = net.createServer((socket) => {
      upstreamSocket = socket;
      socket.on('error', () => {});
      socket.setNoDelay(true);
    });
    await listenLoopback(upstream);
    const socket = new NodeTCPSocket(upstream.address().port);
    // The signed queue-byte changes the connection budget is
    // kept by (connection.js adjust_queued_bytes): coalescing
    // must report each merged chunk's bytes once, neither
    // dropping them nor re-reporting the tail it grew.
    let reportedBytes = 0;
    socket.on_queue_bytes = (delta) => { reportedBytes += delta; };
    const deadline = Date.now() + 30000;
    const writeAndWaitQueued = async (chunk) => {
      const bytesBefore = socket.data_queue.bytes;
      upstreamSocket.write(chunk);
      while (socket.data_queue.bytes < bytesBefore + chunk.length) {
        assert.ok(Date.now() < deadline, 'chunk never queued');
        await sleep(1);
      }
      assert.equal(socket.data_queue.bytes, bytesBefore + chunk.length,
        'the queue counts exactly the bytes written');
    };
    try {
      await socket.connect(['127.0.0.1']);
      const TOTAL_BYTES = 1400;
      for (let written = 0; written < TOTAL_BYTES; written++) {
        await writeAndWaitQueued(Buffer.from([0x64]));
      }
      assert.equal(socket.data_queue.size, 1,
        `queue holds ${socket.data_queue.size} chunk objects for ${socket.data_queue.bytes} dripped bytes`);
      assert.equal(socket.data_queue.bytes, TOTAL_BYTES);
      assert.equal(reportedBytes, TOTAL_BYTES,
        'the reported queue-byte changes sum to the bytes queued');
      // Drain what is queued without ending the upstream: the
      // coalesced entry arrives whole, and taking it releases
      // its bytes from both accountings.
      const first = await socket.recv();
      assert.equal(first.length, TOTAL_BYTES, 'the drip arrives as one chunk');
      assert.ok(first.every((byte) => byte === 0x64), 'bytes arrive uncorrupted');
      assert.equal(socket.data_queue.bytes, 0);
      assert.equal(reportedBytes, 0, 'draining releases the reported bytes');

      // Across the read-chunk boundary: 70 KiB in 1 KiB chunks,
      // each chunk a distinct byte value in sequence, nobody
      // reading. Entries fill to at most 64 KiB, so a second
      // entry starts past it; the object count stays in
      // proportion to the bytes, not the writes.
      const CHUNKS = 70;
      const expected = [];
      for (let i = 0; i < CHUNKS; i++) {
        const chunk = Buffer.alloc(1024, i);
        expected.push(chunk);
        await writeAndWaitQueued(chunk);
      }
      assert.equal(socket.data_queue.bytes, CHUNKS * 1024);
      assert.equal(reportedBytes, CHUNKS * 1024);
      assert.ok(socket.data_queue.size <= 2,
        `queue holds ${socket.data_queue.size} chunk objects for ${socket.data_queue.bytes} bytes`);
      upstreamSocket.end();
      const received = [];
      for (;;) {
        const data = await socket.recv();
        if (data == null) break;
        assert.ok(data.length <= 64 * 1024,
          'no delivered chunk exceeds one read chunk');
        received.push(data);
      }
      assert.deepEqual(Buffer.concat(received), Buffer.concat(expected),
        'every byte arrives in order across the coalescing boundary');
      assert.equal(socket.data_queue.bytes, 0);
      assert.equal(reportedBytes, 0);
    } finally {
      socket.close();
      upstreamSocket?.destroy();
      await new Promise((resolve) => upstream.close(resolve));
    }
  });

  it('BP-T7: the ws receiver caps buffered chunks and fragments, and admits MSS-sized pieces', async () => {
    // Raw sockets and hand-built masked frames: the ws client library
    // will not send an unfinished frame a byte at a time, nor split a
    // message into a thousand fragments, which are exactly the shapes
    // the receiver caps (src/server/wisp/server/http.js) exist for.
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const MASK = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const maskedFrame = (fin, opcode, payload) => {
      const length = payload.length;
      const header = [((fin ? 0x80 : 0) | opcode)];
      if (length < 126) header.push(0x80 | length);
      else if (length <= 0xffff) header.push(0x80 | 126, length >> 8, length & 0xff);
      else {
        header.push(0x80 | 127, 0, 0, 0, 0,
          (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
      }
      const masked = Buffer.from(payload);
      for (let i = 0; i < masked.length; i++) masked[i] ^= MASK[i % 4];
      return Buffer.concat([Buffer.from(header), MASK, masked]);
    };
    // Server frames are unmasked; collect { opcode, payload } as they
    // complete, and whether the socket has closed.
    const parseServerFrames = (buffer) => {
      const frames = [];
      let offset = 0;
      while (offset + 2 <= buffer.length) {
        const opcode = buffer[offset] & 0x0f;
        let length = buffer[offset + 1] & 0x7f;
        let headerLength = 2;
        if (length === 126) {
          if (offset + 4 > buffer.length) break;
          length = buffer.readUInt16BE(offset + 2);
          headerLength = 4;
        } else if (length === 127) {
          if (offset + 10 > buffer.length) break;
          length = Number(buffer.readBigUInt64BE(offset + 2));
          headerLength = 10;
        }
        if (offset + headerLength + length > buffer.length) break;
        frames.push({ opcode, payload: buffer.subarray(offset + headerLength, offset + headerLength + length) });
        offset += headerLength + length;
      }
      return frames;
    };
    const rawUpgrade = () => new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      const client = { socket, received: Buffer.alloc(0), closed: false };
      socket.on('error', () => {});
      socket.on('close', () => { client.closed = true; });
      let upgraded = false;
      socket.on('data', (data) => {
        client.received = Buffer.concat([client.received, data]);
        if (upgraded) return;
        const headEnd = client.received.indexOf('\r\n\r\n');
        if (headEnd === -1) return;
        const head = client.received.subarray(0, headEnd).toString('latin1');
        if (!head.startsWith('HTTP/1.1 101')) {
          reject(new Error(`upgrade refused: ${head.split('\r\n')[0]}`));
          return;
        }
        upgraded = true;
        client.received = client.received.subarray(headEnd + 4);
        resolve(client);
      });
      socket.on('connect', () => {
        socket.setNoDelay(true);
        socket.write(
          'GET /wisp/ HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n'
        );
      });
    });
    const framesOf = (client) => parseServerFrames(client.received);
    const closeCodeOf = (client) => {
      const close = framesOf(client).find((frame) => frame.opcode === 0x8);
      return close && close.payload.length >= 2 ? close.payload.readUInt16BE(0) : null;
    };
    const waitFor = async (predicate, label) => {
      const deadline = Date.now() + 15000;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, label);
        await sleep(20);
      }
    };
    const clients = [];
    try {
      // A message in more fragments than the cap: cut with 1008,
      // however small each fragment is.
      {
        const client = await rawUpgrade();
        clients.push(client);
        const fragments = [maskedFrame(false, 0x2, Buffer.from([0x02]))];
        for (let i = 0; i < 1100; i++) fragments.push(maskedFrame(false, 0x0, Buffer.from([0x61])));
        client.socket.write(Buffer.concat(fragments));
        await waitFor(() => client.closed, 'fragment flood was not cut');
        assert.equal(closeCodeOf(client), 1008, 'fragment flood closes 1008');
      }
      // The same shape under the cap is a message: 700 one-byte
      // fragments forming one DATA packet are routed (for a stream
      // that does not exist, so nothing answers), and the connection
      // still answers a ping afterwards.
      {
        const client = await rawUpgrade();
        clients.push(client);
        const message = wispPacket(WISP.DATA, 999, Buffer.alloc(695, 0x62));
        const fragments = [maskedFrame(false, 0x2, message.subarray(0, 1))];
        for (let i = 1; i < message.length - 1; i++) {
          fragments.push(maskedFrame(false, 0x0, message.subarray(i, i + 1)));
        }
        fragments.push(maskedFrame(true, 0x0, message.subarray(message.length - 1)));
        client.socket.write(Buffer.concat(fragments));
        client.socket.write(maskedFrame(true, 0x9, Buffer.from('hi')));
        await waitFor(
          () => framesOf(client).some((frame) => frame.opcode === 0xa),
          'no pong after a 700-fragment message'
        );
        assert.equal(client.closed, false, 'a 700-fragment message does not close the connection');
      }
      // An unfinished maximum-size frame delivered a byte at a time:
      // the receiver's buffered chunks pass the cap long before the
      // declared payload arrives, and the connection is cut there,
      // not after megabytes of chunk objects.
      {
        const client = await rawUpgrade();
        clients.push(client);
        const header = Buffer.from([
          0x82, 0xff, 0, 0, 0, 0, 0x00, 0x10, 0x00, 0x00, ...MASK,
        ]);
        client.socket.write(header);
        let sent = 0;
        while (!client.closed && sent < 3000) {
          client.socket.write(Buffer.from([0x63 ^ MASK[sent % 4]]));
          sent += 1;
          await new Promise((resolve) => setImmediate(resolve));
        }
        await waitFor(() => client.closed, 'byte-at-a-time frame was not cut');
        assert.ok(sent < 2048, `cut after ${sent} one-byte pieces, at the chunk cap`);
        assert.equal(closeCodeOf(client), 1008, 'buffered-chunk flood closes 1008');
      }
      // A maximum-size frame in MSS-sized pieces - about 700 chunks -
      // is admitted whole and routed, and the connection stays up.
      {
        const client = await rawUpgrade();
        clients.push(client);
        const message = wispPacket(WISP.DATA, 999, Buffer.alloc(1024 * 1024 - 5, 0x64));
        const frame = maskedFrame(true, 0x2, message);
        for (let offset = 0; offset < frame.length; offset += 1460) {
          client.socket.write(frame.subarray(offset, offset + 1460));
          await new Promise((resolve) => setImmediate(resolve));
        }
        client.socket.write(maskedFrame(true, 0x9, Buffer.from('hi')));
        await waitFor(
          () => framesOf(client).some((frame) => frame.opcode === 0xa),
          'no pong after a maximum-size frame in MSS-sized pieces'
        );
        assert.equal(client.closed, false, 'a maximum-size frame in MSS-sized pieces is admitted');
      }
    } finally {
      for (const client of clients) client.socket.destroy();
      await app.close();
    }
  });

  it('BP-T8: routing a refused-CONNECT flood yields to timers between batches', async () => {
    // With rate limiting off (no stream budget here) a blocked
    // CONNECT is refused with no charge and no invalid count,
    // so a flood of them is bounded only by how routing shares
    // the event loop. While the
    // inbound queue is non-empty recv() resolves in a
    // microtask; without a batch yield the whole flood routes
    // in one microtask chain and a timer scheduled behind it
    // fires only after every refusal. The assertion is the
    // ordering, not a wall-clock bound: the timer must fire
    // while refusals are still draining.
    class FakeWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; this.sent = []; }
      send(data, cb) { this.sent.push(Buffer.from(data)); if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { if (cb) cb(); }
    }
    const fake = new FakeWs();
    const conn = new ServerConnection(fake, { wisp_version: 1 });
    await conn.setup();
    const running = conn.run();
    const FLOOD = 5000;
    for (let i = 1; i <= FLOOD; i++) {
      fake.emit('message', connectPacket(i, '127.0.0.1', 25), true);
    }
    const closes = () => fake.sent.filter((packet) => packet[0] === WISP.CLOSE).length;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      closes() < FLOOD / 2,
      `timer fired with ${closes()} of ${FLOOD} refusals routed: routing yielded`
    );
    const deadline = Date.now() + 15000;
    while (closes() < FLOOD) {
      assert.ok(Date.now() < deadline, `only ${closes()} of ${FLOOD} refusals routed`);
      await sleep(20);
    }
    assert.ok(
      fake.sent.every((packet) => packet[0] !== WISP.CLOSE || packet[5] === WISP.HOST_BLOCKED),
      'every refusal is the blocked-port HostBlocked'
    );
    fake.emit('close');
    await running;
    await conn.cleanup();
  });

  it('BP-T9: an unfinished message counts toward the byte budget while held', async () => {
    // A message still arriving sits in the ws receiver, in no
    // queue yet. Held just under maxPayload on many
    // connections that parks that much memory per connection,
    // so it counts toward the budget while held, and leaves
    // the total when the message completes or the connection
    // ends.
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const clients = [];
    try {
      for (let i = 0; i < 4; i++) {
        const attempt = await wispAttempt(port);
        assert.equal(attempt.status, 101);
        clients.push(attempt.ws);
      }
      const PARTIAL = 900 * 1024;
      for (const ws of clients) ws.send(Buffer.alloc(PARTIAL, 0x65), { fin: false });
      const holdDeadline = Date.now() + 10000;
      while (app.gauges().wisp_queued_bytes_current < 3 * 1024 * 1024) {
        assert.ok(
          Date.now() < holdDeadline,
          `unfinished bytes not counted (gauge ${app.gauges().wisp_queued_bytes_current})`
        );
        await sleep(20);
      }
      assert.ok(
        app.gauges().wisp_queued_bytes_current <= 4 * (PARTIAL + 64 * 1024),
        `gauge ${app.gauges().wisp_queued_bytes_current} is the held partials, not more`
      );
      // Completing the messages routes them (invalid packets,
      // counted and dropped) and the held bytes leave the total.
      for (const ws of clients) ws.send(Buffer.alloc(10, 0x66));
      const drainDeadline = Date.now() + 10000;
      while (app.gauges().wisp_queued_bytes_current >= 1024 * 1024) {
        assert.ok(
          Date.now() < drainDeadline,
          `completed messages still counted (gauge ${app.gauges().wisp_queued_bytes_current})`
        );
        await sleep(20);
      }
    } finally {
      for (const ws of clients) ws.terminate();
      await app.close();
    }
  });

  it('BP-T11: the unfinished estimate returns to zero on completion, fragmented or not', () => {
    // The estimate is measured from raw chunks. Subtracting a
    // completed message as one frame's wire bytes would leave
    // a message in 105 one-byte fragments' 104 extra fragment
    // headers (624 bytes) in the estimate permanently, growing
    // the connection's counted total with every such message.
    // A chunk in which a message completes resets the estimate
    // instead. Driven here with the exact event order
    // the receiver produces - the message event, then the raw
    // chunk that carried its end - so the accounting is exact,
    // not sampled through a live socket.
    class FakeWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { if (cb) cb(); }
    }
    const fake = new FakeWs();
    const raw = new EventEmitter();
    const ws = new AsyncWebSocket(fake, raw);
    let reported = 0;
    ws.on_unfinished_change = (delta) => { reported += delta; };
    const chunk = (bytes) => raw.emit('data', Buffer.alloc(bytes));
    const complete = (payloadBytes) => {
      fake.emit('message', new ArrayBuffer(payloadBytes), true);
    };

    // Fragmented: 105 fragments of one payload byte, seven wire
    // bytes each (header, masking key, payload), one chunk per
    // fragment. The estimate grows while the message is held
    // and returns to zero when it completes, every time.
    for (let message = 0; message < 3; message++) {
      for (let fragment = 0; fragment < 105; fragment++) {
        if (fragment === 104) complete(105);
        chunk(7);
      }
      assert.equal(ws.unfinished_bytes, 0,
        `fragmented message ${message} leaves nothing in the estimate`);
      assert.equal(reported, 0, 'and nothing in the reported budget total');
    }

    // Unfragmented: a partial frame counts while held, and its
    // completion returns the estimate to zero.
    chunk(100);
    assert.equal(ws.unfinished_bytes, 100, 'a partial frame counts while held');
    complete(144);
    chunk(50);
    assert.equal(ws.unfinished_bytes, 0, 'an unfragmented completion resets it');
    assert.equal(reported, 0);

    // A ping interleaved between fragments is not part of the
    // message: its exact wire bytes come off its chunk and the
    // held estimate is unchanged.
    chunk(100);
    fake.emit('ping', Buffer.from('hi'));
    chunk(8); // 2-byte payload, header and masking key
    assert.equal(ws.unfinished_bytes, 100, 'an interleaved ping does not move the estimate');
    complete(144);
    chunk(50);
    assert.equal(ws.unfinished_bytes, 0);
    assert.equal(reported, 0);

    // The stated cost of the reset: a following message whose
    // first bytes shared the completion chunk is undercounted
    // by those bytes until it completes - bounded by that one
    // chunk of that one message, where the leak it replaces
    // accumulated for the connection's life.
    chunk(100);
    complete(94);
    chunk(150); // the completion, plus 50 bytes of the next message
    assert.equal(ws.unfinished_bytes, 0, 'the shared chunk resets the estimate');
    chunk(50);
    assert.equal(ws.unfinished_bytes, 50, 'later chunks of that message count again');
    complete(100);
    chunk(10);
    assert.equal(ws.unfinished_bytes, 0);
    assert.equal(reported, 0);
  });

  it('BP-T11b: discarding before the completion chunk is accounted charges a completed message once', () => {
    // A large DATA message arrives over several chunks: the
    // earlier chunks sit in the unfinished estimate, the final
    // chunk completes it into the inbound queue, and teardown
    // (a close frame in that same chunk, or the queue limit
    // the completed frame trips) discards before the raw chunk
    // is accounted and resets the estimate. The queue charge
    // already prices the whole payload, so the estimate - the
    // same message's first part - must only be released, not
    // charged again on top.
    class FakeWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { if (cb) cb(); }
    }
    const setup = () => {
      const fake = new FakeWs();
      const raw = new EventEmitter();
      const ws = new AsyncWebSocket(fake, raw);
      let reported = 0;
      let discarded = 0;
      ws.on_unfinished_change = (delta) => { reported += delta; };
      ws.on_discarded_bytes = (bytes) => { discarded += bytes; };
      return { fake, raw, ws, totals: () => ({ reported, discarded }) };
    };

    // Partial 100, completed payload 150 queued, close frame in
    // the completion chunk: charged 150, not 250.
    {
      const { fake, raw, ws, totals } = setup();
      raw.emit('data', Buffer.alloc(100));
      assert.equal(ws.unfinished_bytes, 100);
      fake.emit('message', wispPacket(WISP.DATA, 1, Buffer.alloc(150)), true);
      fake.readyState = 2; // the close frame shared the chunk
      raw.emit('data', Buffer.alloc(60));
      assert.equal(totals().discarded, 150,
        'the completed payload is charged once, its first part not again');
      assert.equal(ws.unfinished_bytes, 0, 'the estimate is still released');
      assert.equal(totals().reported, 0, 'and leaves the reported budget total');
    }

    // The queue-limit form: the completed frame itself trips
    // the inbound cap and is charged at the trip; the estimate
    // behind it adds nothing at the terminate's discard.
    {
      const { fake, raw, ws, totals } = setup();
      raw.emit('data', Buffer.alloc(500_000));
      const payload = 4 * 1024 * 1024 + 1;
      fake.emit('message', wispPacket(WISP.DATA, 1, Buffer.alloc(payload)), true);
      assert.equal(totals().discarded, payload,
        'the tripping payload is charged once, without the estimate on top');
      assert.equal(ws.unfinished_bytes, 0);
      assert.equal(totals().reported, 0);
    }

    // No completion: a genuinely unfinished message is still
    // charged whole at teardown, as before.
    {
      const { raw, ws, totals } = setup();
      raw.emit('data', Buffer.alloc(100));
      ws.discard_inbound();
      assert.equal(totals().discarded, 100,
        'an unfinished message with no completion charges its estimate');
      assert.equal(totals().reported, 0);
    }
  });

  it('BP-T10: upstream reads fill the connection budget without overshooting it', async () => {
    // Many fast streams on one connection, a client that stops
    // reading: upstream sockets pull only into the budget
    // headroom, so the counted total stops at the 16 MiB
    // connection budget instead of carrying past it by a chunk
    // per stream already in hand. The gauge is the counted
    // total the budget judges.
    const sockets = new Set();
    const upstream = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      const pump = () => {
        while (socket.write(CHUNK)) { /* until the kernel says stop */ }
        socket.once('drain', pump);
      };
      pump();
    });
    await new Promise((resolve) => upstream.listen(0, resolve));
    const app = createServer({ testOnly: { disableRateLimit: true, allowLocalTargets: true } });
    const port = await listenLoopback(app.server);
    const attempt = await wispAttempt(port);
    assert.equal(attempt.status, 101);
    const ws = attempt.ws;
    try {
      ws._socket.pause();
      const STREAMS = 64;
      for (let i = 1; i <= STREAMS; i++) {
        // Distinct loopback hosts, so the per-host stream limit
        // is not what stops a stream opening.
        ws.send(connectPacket(i, `127.0.0.${i}`, upstream.address().port));
      }
      const BUDGET = 16 * 1024 * 1024;
      let peak = 0;
      const deadline = Date.now() + 20000;
      while (peak < BUDGET - 1024 * 1024) {
        assert.ok(Date.now() < deadline, `budget never filled (peak ${mib(peak)})`);
        await sleep(50);
        peak = Math.max(peak, app.gauges().wisp_queued_bytes_current);
      }
      // Sample past the fill: the total must stay at the budget,
      // not keep growing a chunk per stream past it.
      for (let i = 0; i < 20; i++) {
        await sleep(50);
        peak = Math.max(peak, app.gauges().wisp_queued_bytes_current);
      }
      assert.ok(
        peak <= BUDGET + 256 * 1024,
        `counted peak ${mib(peak)} against the ${mib(BUDGET)} connection budget`
      );
    } finally {
      ws._socket?.resume();
      ws.terminate();
      for (const socket of sockets) socket.destroy();
      await Promise.all([app.close(), new Promise((resolve) => upstream.close(resolve))]);
    }
  });

  it('BP-T12: a peer close frame held open at TCP releases the counted bytes', async () => {
    // The peer sends its close frame and then holds the TCP
    // connection open without its FIN. The WebSocket has ended,
    // but the ws close event waits for the TCP close, so the
    // unfinished estimate would otherwise stay counted - and
    // every further byte the peer sent would add to it, up to
    // the connection budget - until the ws library's 30-second
    // close timeout. The counted bytes leave at the close
    // frame, and bytes after it count toward nothing.
    const app = createServer({ testOnly: { disableRateLimit: true } });
    const port = await listenLoopback(app.server);
    const attempt = await wispAttempt(port);
    assert.equal(attempt.status, 101);
    const ws = attempt.ws;
    try {
      // Hold an unfinished message so the gauge has bytes that
      // only the close can release.
      ws.send(Buffer.alloc(512 * 1024, 0x65), { fin: false });
      const holdDeadline = Date.now() + 10000;
      while (app.gauges().wisp_queued_bytes_current < 256 * 1024) {
        assert.ok(Date.now() < holdDeadline, 'unfinished bytes not counted');
        await sleep(20);
      }
      // A masked close frame (code 1000) written raw, with the
      // client socket paused so the client stack never reads
      // the server's close reply and never sends its FIN: the
      // TCP connection stays open past the close frame.
      ws._socket.pause();
      const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
      const code = Buffer.from([0x03 ^ mask[0], 0xe8 ^ mask[1]]); // 1000, masked
      ws._socket.write(Buffer.concat([Buffer.from([0x88, 0x82]), mask, code]));
      // Well inside the 5-second grace terminate: the release
      // is the close frame's doing, not the terminate's.
      const releaseDeadline = Date.now() + 4000;
      while (app.gauges().wisp_queued_bytes_current !== 0) {
        assert.ok(
          Date.now() < releaseDeadline,
          `counted bytes held past the close frame (gauge ${app.gauges().wisp_queued_bytes_current})`
        );
        await sleep(20);
      }
      // Garbage after the close frame is nobody's traffic: it
      // must not re-enter the counted total.
      ws._socket.write(Buffer.alloc(256 * 1024, 0x67));
      await sleep(300);
      assert.equal(app.gauges().wisp_queued_bytes_current, 0,
        'bytes after the close frame count toward nothing');
    } finally {
      ws._socket?.resume();
      ws.terminate();
      await app.close();
    }
  });

  it('BP-T13: a peer close frame discards the queue, wakes waiters, arms the grace', async () => {
    // The same ending as BP-T12, driven with the exact event
    // order the receiver produces - it leaves OPEN handling
    // the chunk, then the raw chunk is accounted - so the
    // queue discard, the waiter wake and the grace deadline
    // are exact, not sampled through a live socket.
    class FakeWs extends EventEmitter {
      constructor() {
        super();
        this.OPEN = 1;
        this.readyState = 1;
        this.terminations = 0;
      }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 2; }
      terminate() { this.terminations += 1; this.readyState = 3; this.emit('close'); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { if (cb) cb(); }
    }
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const fake = new FakeWs();
      const raw = new EventEmitter();
      const ws = new AsyncWebSocket(fake, raw);
      let reported = 0;
      ws.on_unfinished_change = (delta) => { reported += delta; };
      // A queued inbound frame and an unfinished message, both
      // counted, and a send waiter parked behind a full
      // reservation.
      fake.emit('message', new ArrayBuffer(100), true);
      raw.emit('data', Buffer.alloc(100));
      assert.equal(ws.unfinished_bytes, 0, 'the completion chunk resets the estimate');
      raw.emit('data', Buffer.alloc(50));
      assert.equal(ws.unfinished_bytes, 50, 'the next message counts while held');
      await ws.reserve(2 * 1024 * 1024); // the whole send reservation
      const waiter = ws.reserve(1024);
      let waiterResult = null;
      waiter.then((granted) => { waiterResult = granted; });
      // The close frame's chunk: the receiver has left OPEN.
      fake.readyState = 2;
      raw.emit('data', Buffer.alloc(8));
      assert.equal(ws.unfinished_bytes, 0, 'the estimate is released at the close frame');
      assert.equal(reported, 0, 'and leaves the reported budget total');
      assert.equal(ws.data_queue.bytes, 0, 'the queued frame is discarded, never routed');
      assert.equal(await ws.recv(), undefined, 'routing readers resolve instead of waiting');
      await Promise.resolve();
      assert.equal(waiterResult, false, 'the send waiter wakes refused');
      // Garbage after the close frame counts toward nothing.
      raw.emit('data', Buffer.alloc(1000));
      assert.equal(ws.unfinished_bytes, 0);
      assert.equal(reported, 0);
      // The peer holds TCP open: the grace terminate ends it.
      assert.equal(fake.terminations, 0, 'the peer gets its grace first');
      mock.timers.tick(4999);
      assert.equal(fake.terminations, 0, 'still inside the grace period');
      mock.timers.tick(1);
      assert.equal(fake.terminations, 1, 'no FIN at the grace deadline: terminated');
    } finally {
      mock.timers.reset();
    }
  });

  it('BP-T15: a throwing send or pong returns its reservation and control charge', async () => {
    // The send callback is what releases the reservation (and
    // a control frame's charge); a handover that throws never
    // fires it, so without returning them at the throw the
    // bytes stayed reserved against the send cap and the byte
    // budget for the connection's life.
    class ThrowingWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; }
      send() { throw new Error('send failed'); }
      pong() { throw new Error('pong failed'); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
    }
    resetMetrics();
    const ws = new AsyncWebSocket(new ThrowingWs());
    try {
      const data = new WispPacket({
        type: DataPayload.type,
        stream_id: 1,
        payload: new DataPayload({ data: new WispBuffer(Buffer.alloc(100)) }),
      });
      assert.equal(await ws.send(data), false, 'a throwing data send reports not handed over');
      assert.equal(ws.reserved_bytes, 0, 'its reservation is returned');
      assert.equal(await ws.send(data, { control: true }), false,
        'a throwing control send reports not handed over');
      assert.equal(ws.reserved_bytes, 0, 'its reservation is returned');
      assert.equal(ws.control_bytes, 0, 'and its control charge is returned');
      ws.reply_pong(Buffer.alloc(4));
      assert.equal(ws.reserved_bytes, 0, 'a throwing pong returns its reservation');
      assert.equal(ws.control_bytes, 0, 'and its control charge');
      assert.equal(metricsSnapshot().wisp_send_failed, 3,
        'each throwing handover is counted');
    } finally {
      resetMetrics();
      ws.terminate();
    }
  });
  it('BP-T18: a DATA frame whose flush fails counts discarded, not delivered', async () => {
    // Handover is not delivery: bytes_to_client counts in the
    // send callback once the frame flushes (connection.js
    // tcp_to_ws). A frame handed over whose flush then fails
    // asynchronously resolved send() true, so the
    // not-handed-over discard never saw it and its bytes
    // counted as neither delivered nor discarded. The paired
    // onFlushFailed counts them discarded from that callback,
    // without a second byte-rate charge. The two neighbours
    // pin the exactly-once edges: a flushed frame counts
    // delivered and not discarded, and a handover that throws
    // (BP-T15) counts discarded once, from send() resolving
    // false, with neither callback firing.
    class FlushWs extends EventEmitter {
      constructor(mode) {
        super();
        this.OPEN = 1;
        this.readyState = 1;
        this.mode = mode;
      }
      send(data, cb) {
        if (this.mode === 'throw') throw new Error('send failed');
        if (cb) cb(this.mode === 'error' ? new Error('flush failed') : null);
      }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { if (cb) cb(); }
    }
    const run = async (mode, bytes) => {
      resetMetrics();
      const ws = new AsyncWebSocket(new FlushWs(mode));
      let discarded = 0;
      const conn = {
        adjust_queued_bytes: () => {},
        charge_discarded_bytes: () => {},
        count_discarded_bytes: (n) => { discarded += n; },
        stream_budget: null,
        last_activity: 0,
        ws,
        close_stream: async () => {},
      };
      let recvCalls = 0;
      const socket = {
        current_attempt: { errored: false },
        recv: async () => (++recvCalls === 1 ? Buffer.alloc(bytes, 0x61) : null),
        close: () => {},
      };
      const stream = new ServerStream(conn, 1, 'example.com', socket);
      try {
        await stream.tcp_to_ws();
        return { discarded, snapshot: metricsSnapshot(), reserved: ws.reserved_bytes };
      } finally {
        resetMetrics();
        ws.terminate();
      }
    };
    const flushed = await run('ok', 1000);
    assert.equal(flushed.snapshot.bytes_to_client, 1000,
      'a flushed frame counts delivered');
    assert.equal(flushed.discarded, 0, 'and not discarded');
    assert.equal(flushed.reserved, 0);
    const failed = await run('error', 2000);
    assert.equal(failed.snapshot.bytes_to_client, undefined,
      'a frame whose flush failed was not delivered');
    assert.equal(failed.discarded, 2000,
      'its bytes count discarded from the send callback');
    assert.equal(failed.reserved, 0, 'its reservation is returned');
    const thrown = await run('throw', 3000);
    assert.equal(thrown.snapshot.bytes_to_client, undefined);
    assert.equal(thrown.discarded, 3000,
      'a throwing handover counts discarded exactly once');
    assert.equal(thrown.snapshot.wisp_send_failed, 1);
    assert.equal(thrown.reserved, 0);
  });
  it('BP-T16: discarding an attempt charges its socket readable buffer with its queue', async () => {
    // Bytes the destination sent while the byte budget (or the
    // receive-queue limit) had no room sit in the socket's
    // readable buffer, outside the counted budget: discarding
    // only the queue remainder charged none of them, so closing
    // a stream the budget had paused pulled a readable buffer
    // per stream for nothing. The discard charge is the queue
    // remainder plus the readable buffer captured before the
    // destroy, once - a second close charges nothing again.
    // (Bytes still in the kernel's receive buffer are not
    // charged; they were never pulled into this process.)
    const upstreamSockets = new Set();
    let offered = 0;
    const upstream = net.createServer((socket) => {
      upstreamSockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => upstreamSockets.delete(socket));
      socket.write(Buffer.alloc(offered, 0x62));
    });
    await listenLoopback(upstream);
    const port = upstream.address().port;
    const waitFor = async (what, ready) => {
      const deadline = Date.now() + 10000;
      while (!ready()) {
        assert.ok(Date.now() < deadline, `${what} never arrived`);
        await sleep(5);
      }
    };
    try {
      // No budget headroom: nothing is read into the queue, and
      // the readable buffer fills instead.
      offered = 256 * 1024;
      const paused = new NodeTCPSocket(port);
      let pausedDiscarded = 0;
      paused.on_discarded_bytes = (bytes) => { pausedDiscarded += bytes; };
      paused.budget_headroom = () => 0;
      await paused.connect(['127.0.0.1']);
      await waitFor('the readable buffer to fill',
        () => paused.socket.readableLength >= 64 * 1024);
      assert.equal(paused.data_queue.bytes, 0,
        'no headroom, so nothing was read into the queue');
      const pausedBuffered = paused.socket.readableLength;
      paused.close();
      assert.equal(pausedDiscarded, pausedBuffered,
        'the readable buffer is charged at teardown');
      paused.close();
      assert.equal(pausedDiscarded, pausedBuffered,
        'a second close charges nothing again');

      // Queue full and buffer behind it: both remainders are
      // charged together.
      offered = 2 * 1024 * 1024;
      const full = new NodeTCPSocket(port);
      let fullDiscarded = 0;
      full.on_discarded_bytes = (bytes) => { fullDiscarded += bytes; };
      await full.connect(['127.0.0.1']);
      await waitFor('the queue and buffer to fill',
        () => full.data_queue.bytes >= 1024 * 1024 &&
          full.socket.readableLength >= 64 * 1024);
      const fullRemainder = full.data_queue.bytes + full.socket.readableLength;
      full.close();
      assert.equal(fullDiscarded, fullRemainder,
        'queue remainder and readable buffer are charged together');

      // A losing, failed or deadline-cut attempt ends through
      // the same discard_attempt the winner's close uses; a
      // real race's loser timing is not deterministic, so the
      // attempt is driven directly.
      offered = 256 * 1024;
      const racing = new NodeTCPSocket(port);
      let racingDiscarded = 0;
      racing.on_discarded_bytes = (bytes) => { racingDiscarded += bytes; };
      racing.budget_headroom = () => 0;
      const attempt = racing.connect_one('127.0.0.1');
      await attempt.promise;
      await waitFor('the attempt buffer to fill',
        () => attempt.socket.readableLength >= 64 * 1024);
      const attemptBuffered = attempt.socket.readableLength;
      racing.discard_attempt(attempt);
      assert.equal(racingDiscarded, attemptBuffered,
        'a discarded attempt charges its readable buffer');
      racing.discard_attempt(attempt);
      assert.equal(racingDiscarded, attemptBuffered,
        'discarding the same attempt twice charges once');
      racing.close();
    } finally {
      for (const socket of upstreamSockets) socket.destroy();
      await new Promise((resolve) => upstream.close(resolve));
    }
  });

  it('BP-T17: a graceful close resumes a read-paused socket', async () => {
    // Paused for the byte budget (or the inbound queue, or a
    // frame burst), the socket never reads the peer's close
    // reply, so the ending waits for the grace terminate
    // instead of closing on the reply. close() resumes
    // whether or not a pause reason still stands: a reason
    // can clear after the ending without resuming (recv()
    // draining the discarded queue, the budget total falling
    // at the discard, the burst immediate - set_read_pause
    // resumes nothing once closed), so a cleanup close gated
    // on a standing reason would leave a peer-started ending
    // paused, its FIN unread, held to the grace terminate.
    // The peer-close cases below drive that real order -
    // mark_closed and the discard at the peer's close frame,
    // the reason clearing after it, then the cleanup close -
    // not a reason still standing at the close.
    class PausedWs extends EventEmitter {
      constructor(readyState = 1) {
        super();
        this.OPEN = 1;
        this.CONNECTING = 0;
        this.readyState = readyState;
        this.pauses = 0;
        this.resumes = 0;
      }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 2; }
      terminate() { this.readyState = 3; }
      ping() {}
      pause() { this.pauses += 1; }
      resume() { this.resumes += 1; }
    }
    // This side closes while the budget pause stands.
    const fake = new PausedWs();
    const ws = new AsyncWebSocket(fake);
    ws.set_budget_read_paused(true);
    assert.equal(fake.pauses, 1, 'the budget pause reaches the socket');
    ws.close(1001, 'server shutdown');
    assert.equal(fake.resumes, 1, 'the graceful close resumes reading for the reply');
    assert.equal(ws.read_pause_reasons.size, 0, 'no pause reason survives the close');
    clearTimeout(ws.close_grace_timer);

    // The discard inside this side's own close drops the
    // counted bytes, the budget total falls and the budget
    // reason clears during mark_closed, before the resume:
    // the resume must not be gated on the reason surviving
    // the discard. (The connection wires the queue's byte
    // changes to exactly that budget judgement.)
    const discardFake = new PausedWs();
    const discardWs = new AsyncWebSocket(discardFake);
    discardWs.set_budget_read_paused(true);
    discardWs.data_queue.put(new ArrayBuffer(1024));
    discardWs.data_queue.on_bytes_change = () =>
      discardWs.set_budget_read_paused(false);
    discardWs.close(1001, 'idle timeout');
    assert.equal(discardFake.resumes, 1,
      'a close whose discard cleared the reason still resumes');
    clearTimeout(discardWs.close_grace_timer);

    // The peer starts the ending while the inbound queue has
    // reading paused: its close frame shares the chunk with
    // the frames that paused reading, mark_closed discards
    // the queue, recv() then resolves and lifts the inbound
    // reason without resuming, and the cleanup close is what
    // must resume, so the peer's FIN is read.
    const peerFake = new PausedWs();
    const peerRaw = new EventEmitter();
    const peerWs = new AsyncWebSocket(peerFake, peerRaw);
    peerFake.emit('message', new ArrayBuffer(1024 * 1024), true);
    assert.equal(peerFake.pauses, 1, 'the inbound queue pauses reading');
    peerFake.readyState = 2; // ws answered the close frame
    peerRaw.emit('data', Buffer.alloc(16));
    assert.equal(await peerWs.recv(), undefined,
      'the discarded queue ends routing');
    assert.equal(peerWs.read_pause_reasons.size, 0,
      'recv lifted the inbound reason after the ending');
    assert.equal(peerFake.resumes, 0,
      'nothing resumed reading at the peer close itself');
    peerWs.close(undefined);
    assert.equal(peerFake.resumes, 1,
      'the cleanup close resumes reading for the FIN');
    clearTimeout(peerWs.close_grace_timer);

    // The same order with the budget reason: the discard
    // drops the counted total, the budget judgement lifts
    // the reason after the ending, and the cleanup close
    // still resumes.
    const budgetFake = new PausedWs();
    const budgetRaw = new EventEmitter();
    const budgetWs = new AsyncWebSocket(budgetFake, budgetRaw);
    budgetWs.set_budget_read_paused(true);
    budgetFake.readyState = 2;
    budgetRaw.emit('data', Buffer.alloc(16));
    budgetWs.set_budget_read_paused(false);
    assert.equal(budgetWs.read_pause_reasons.size, 0,
      'the budget reason cleared after the ending');
    budgetWs.close(undefined);
    assert.equal(budgetFake.resumes, 1,
      'the cleanup close resumes after the budget reason cleared');
    clearTimeout(budgetWs.close_grace_timer);

    // And with the burst reason: the burst immediate lifts
    // it a turn after the ending, and the cleanup close
    // still resumes.
    const burstFake = new PausedWs();
    const burstRaw = new EventEmitter();
    const burstWs = new AsyncWebSocket(burstFake, burstRaw);
    for (let i = 0; i < 1024; i += 1) burstFake.emit('ping', Buffer.alloc(0));
    assert.equal(burstFake.pauses, 1, 'the frame burst pauses reading');
    burstFake.readyState = 2;
    burstRaw.emit('data', Buffer.alloc(16));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(burstWs.read_pause_reasons.size, 0,
      'the burst reason cleared after the ending');
    burstWs.close(undefined);
    assert.equal(burstFake.resumes, 1,
      'the cleanup close resumes after the burst reason cleared');
    clearTimeout(burstWs.close_grace_timer);
  });

  it('BP-T19: inbound reading pauses while a byte budget is crossed', async () => {
    // The per-connection inbound pause alone lets every
    // connection queue 1 MiB of completed frames at once -
    // twice the global byte budget at either profile's
    // connection cap - whatever the aggregate total says.
    // While a budget is crossed, inbound reading pauses
    // instead; it resumes as soon as the total is back
    // under the budget, latch or not, because the pause
    // also blocks pongs and CLOSE packets. A held partial
    // message stays paused through the hysteresis band.
    class FakeWs extends EventEmitter {
      constructor() {
        super();
        this.OPEN = 1;
        this.readyState = 1;
        this.pauses = 0;
        this.resumes = 0;
      }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() { this.pauses += 1; }
      resume() { this.resumes += 1; }
    }
    const BUDGET = 16 * 1024 * 1024;
    const fake = new FakeWs();
    const conn = new ServerConnection(fake, { wisp_version: 1 });
    conn.queued_bytes_total = BUDGET;
    conn.ws.data_queue.put(Buffer.alloc(1024));
    assert.equal(fake.pauses, 1, 'over the budget, inbound reading pauses');
    conn.ws.data_queue.discard();
    assert.equal(conn.budget_paused, true, 'the hysteresis latch is still held');
    assert.equal(fake.resumes, 1,
      'back under the budget, inbound reading resumes inside the band');
    conn.ws.set_unfinished(128 * 1024);
    assert.equal(fake.pauses, 2, 'a held partial message pauses in the band');
    conn.ws.set_unfinished(0);
    assert.equal(fake.resumes, 2, 'and resumes when the message completes');
    await conn.cleanup();

    // A waiting upstream arms only the latch of the level
    // that bound its headroom: with the aggregate remainder
    // at zero and this connection's remainder to spare, its
    // own latch stays clear and the gateway is told the
    // headroom that bound the read; when its own remainder
    // is the tightest, its latch arms.
    const waiting = [];
    const stub = {
      setBudgetClearedNotify() {},
      adjustBytes() {},
      budgetPauseActive: () => false,
      byteHeadroom: () => 0,
      overBytes: () => true,
      markBudgetWaiting: (headroom) => waiting.push(headroom),
      dispose() {},
    };
    const conn2 = new ServerConnection(new FakeWs(), { wisp_version: 1, streamBudget: stub });
    conn2.queued_bytes_total = 13 * 1024 * 1024;
    conn2.note_budget_waiting();
    assert.equal(conn2.budget_paused, false,
      'the aggregate bound the read, not this connection');
    assert.deepEqual(waiting, [0], 'the gateway arms from the binding headroom');
    stub.byteHeadroom = () => 64 * 1024 * 1024;
    conn2.queued_bytes_total = BUDGET - 8 * 1024;
    conn2.note_budget_waiting();
    assert.equal(conn2.budget_paused, true,
      'its own budget bound the read, so its latch arms');
    assert.deepEqual(waiting, [0, 8 * 1024]);
    await conn2.cleanup();
  });

  it('BP-T20: a flood past a graceful close terminates at the existing bounds', () => {
    // Reading stays resumed through the close grace so the
    // peer's close reply can be read (BP-T17), but a peer
    // flooding frames instead of replying was parsed at
    // full rate for the whole grace: the burst pause and
    // the inbound byte bound judged only open traffic, and
    // closed traffic was dropped before either. Post-close
    // traffic now counts against those same bounds - 1024
    // frame events, the 4 MiB inbound queue limit in
    // discarded bytes - and past either the connection
    // terminates at once, logged and counted once.
    class FakeWs extends EventEmitter {
      constructor() {
        super();
        this.OPEN = 1;
        this.CONNECTING = 0;
        this.readyState = 1;
        this.terminations = 0;
      }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 2; }
      terminate() { this.terminations += 1; this.readyState = 3; this.emit('close'); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { if (cb) cb(); }
    }
    resetMetrics();
    try {
      // A replying peer's worth of traffic - a few racing
      // frames - ends nothing early.
      const calmFake = new FakeWs();
      const calmRaw = new EventEmitter();
      const calm = new AsyncWebSocket(calmFake, calmRaw);
      calm.close(1001, 'idle timeout');
      for (let i = 0; i < 10; i += 1) calmFake.emit('message', new ArrayBuffer(1024), true);
      calmRaw.emit('data', Buffer.alloc(64 * 1024));
      assert.equal(calmFake.terminations, 0, 'racing frames under the bounds keep the grace');
      clearTimeout(calm.close_grace_timer);

      // The frame bound: small frames past the burst limit.
      const frameFake = new FakeWs();
      const framed = new AsyncWebSocket(frameFake, new EventEmitter());
      framed.close(1001, 'idle timeout');
      for (let i = 0; i < 1023; i += 1) frameFake.emit('ping', Buffer.alloc(0));
      assert.equal(frameFake.terminations, 0, 'inside the burst bound the grace holds');
      frameFake.emit('ping', Buffer.alloc(0));
      assert.equal(frameFake.terminations, 1, 'the burst bound past the close terminates');
      frameFake.emit('ping', Buffer.alloc(0));
      assert.equal(frameFake.terminations, 1, 'and the drop is not counted twice');
      clearTimeout(framed.close_grace_timer);

      // The byte bound from the raw chunks, garbage after a
      // peer close frame included: no frame events at all.
      const byteFake = new FakeWs();
      const byteRaw = new EventEmitter();
      const byted = new AsyncWebSocket(byteFake, byteRaw);
      byted.close(1001, 'idle timeout');
      for (let i = 0; i < 3; i += 1) byteRaw.emit('data', Buffer.alloc(1024 * 1024));
      assert.equal(byteFake.terminations, 0, 'inside the byte bound the grace holds');
      byteRaw.emit('data', Buffer.alloc(1024 * 1024));
      assert.equal(byteFake.terminations, 1, 'the byte bound past the close terminates');
      clearTimeout(byted.close_grace_timer);

      // Without a raw socket the frame payloads carry the
      // byte bound instead, counted once either way.
      const bareFake = new FakeWs();
      const bare = new AsyncWebSocket(bareFake);
      bare.close(1001, 'idle timeout');
      for (let i = 0; i < 4; i += 1) bareFake.emit('message', new ArrayBuffer(1024 * 1024), true);
      assert.equal(bareFake.terminations, 1, 'payload bytes past the bound terminate');
      clearTimeout(bare.close_grace_timer);

      assert.equal(metricsSnapshot().wisp_post_close_flood_close, 3,
        'each flood cut is counted once');
    } finally {
      resetMetrics();
    }
  });
});
