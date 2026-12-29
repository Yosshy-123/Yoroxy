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
 * BP-T6 covers the chunk-count dimension of the receive queue: a
 * byte-at-a-time upstream makes one queued chunk object per byte, so
 * the byte cap alone never pauses it. BP-T7 covers the same shape on
 * the client side, in the ws receiver: an unfinished frame delivered
 * in tiny pieces, and a message split into many fragments, are cut at
 * the explicit chunk/fragment caps, while a maximum-size frame in
 * MSS-sized pieces and a message in hundreds of fragments pass.
 *
 * BP-T8 covers the event-loop bound on inbound floods: routing
 * yields between batches, so a timer fires while a flood of
 * refused CONNECTs is still draining instead of after all of
 * it. BP-T9 covers an unfinished message counting toward the
 * byte budget while it is held in the receiver. BP-T10 covers
 * upstream reads filling the connection budget without
 * overshooting it a chunk per stream.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { WISP, connectPacket, wispAttempt, wispPacket, closeWs } from '../../support/wisp-client.mjs';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { ServerConnection, ServerStream } from '../../../src/server/wisp/server/connection.js';
import { AsyncWebSocket } from '../../../src/server/wisp/websocket.js';
import { NodeTCPSocket } from '../../../src/server/wisp/server/net.js';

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
    // established - the shape that used to lose most of the tail.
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

  it('BP-T6: a byte-at-a-time upstream pauses on queued chunk count, then drains in full', async () => {
    // One byte at a time, each waited into the receive queue
    // before the next is written, so each byte is its own
    // queued chunk: the queue's byte cap (1 MiB) never binds
    // on a few thousand bytes, and without the chunk-count
    // cap the queue would hold every byte as a separate chunk
    // object while nobody reads. With it, pulling stops at
    // 1024 queued chunks and the rest stays in the socket
    // buffer and kernel; draining then resumes it and every
    // byte arrives.
    const TOTAL_BYTES = 1400;
    let upstreamSocket = null;
    const upstream = net.createServer((socket) => {
      upstreamSocket = socket;
      socket.on('error', () => {});
      socket.setNoDelay(true);
    });
    await listenLoopback(upstream);
    const socket = new NodeTCPSocket(upstream.address().port);
    try {
      await socket.connect(['127.0.0.1']);
      const deadline = Date.now() + 30000;
      for (let written = 0; written < TOTAL_BYTES; written++) {
        upstreamSocket.write(Buffer.from([0x64]));
        // Wait for this byte to land in the queue as its own
        // chunk before writing the next, until the chunk cap
        // stops the pulling: past it the queue size stops
        // growing however long the wait, which is the pause.
        const sizeBefore = socket.data_queue.size;
        while (socket.data_queue.size === sizeBefore &&
               socket.data_queue.size < 1024) {
          assert.ok(Date.now() < deadline, `byte ${written} never queued`);
          await sleep(1);
        }
      }
      upstreamSocket.end();
      await sleep(300); // let any unpaused queue finish absorbing
      assert.ok(
        socket.data_queue.size <= 1024,
        `queue holds ${socket.data_queue.size} chunk objects for ${socket.data_queue.bytes} bytes`
      );
      assert.ok(
        socket.data_queue.bytes < TOTAL_BYTES,
        `queue absorbed ${socket.data_queue.bytes} of ${TOTAL_BYTES} bytes while nobody read`
      );
      // Drain: pulling resumes and delivers the rest.
      let received = 0;
      for (;;) {
        const data = await socket.recv();
        if (data == null) break;
        assert.ok(data.every((byte) => byte === 0x64), 'bytes arrive uncorrupted');
        received += data.length;
      }
      assert.equal(received, TOTAL_BYTES, 'every dripped byte arrived after the pause');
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
    // connections it used to park that much memory per
    // connection outside every budget, with the queued-bytes
    // gauge reading 0. It counts now, and leaves the total
    // when the message completes or the connection ends.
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
});
