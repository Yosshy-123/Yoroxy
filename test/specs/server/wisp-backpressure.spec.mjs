/*
 * Backpressure on the Wisp relay: a fast upstream and a client that
 * stops reading must not make the server buffer the whole download.
 *
 * Two caps bound what the server holds for one stream: the WebSocket
 * send buffer (SEND_BUFFER_LIMIT, 2 MiB, in src/server/wisp/websocket.js;
 * while it is over the limit the tcp_to_ws task stays parked in send()
 * and stops reading the destination) and the destination socket's
 * receive queue (RECV_QUEUE_LIMIT_BYTES, 1 MiB, in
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
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { WISP, connectPacket, wispAttempt, closeWs } from '../../support/wisp-client.mjs';
import { covers } from '../../support/traceability.mjs';
import { createServer } from '../../../src/server/create-server.js';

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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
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
    covers('BP-T1', ['SERVER-WISP-BACKPRESSURE']);
    const upstream = await startFastUpstream();
    const app = createServer({ testOnly: { disableRateLimit: true } });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;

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
    covers('BP-T2', ['SERVER-WISP-BACKPRESSURE']);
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
    await new Promise((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstreamServer.address().port;

    const app = createServer({ testOnly: { disableRateLimit: true } });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;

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
});
