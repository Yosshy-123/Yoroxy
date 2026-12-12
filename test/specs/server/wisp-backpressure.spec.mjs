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
      // upstream is parked on drain. A count that is merely slow
      // would keep creeping; require 600 ms of no growth at all.
      const deadline = Date.now() + 15000;
      let plateau = upstream.queued();
      let stableSince = Date.now();
      while (Date.now() - stableSince < 600) {
        assert.ok(Date.now() < deadline, `upstream never stalled (queued ${mib(upstream.queued())} of ${mib(TOTAL)})`);
        await sleep(100);
        const now = upstream.queued();
        if (now !== plateau) {
          plateau = now;
          stableSince = Date.now();
        }
      }
      assert.ok(plateau > 0, 'the upstream did start sending');
      assert.ok(
        plateau < TOTAL / 2,
        `upstream stalled at ${mib(plateau)} of ${mib(TOTAL)} offered: the relay's caps, not the whole body`
      );
      assert.equal(received, 0, 'the paused client consumed nothing while the upstream stalled');

      // Still flat after another interval (one chunk of slack for a
      // late window update): the buffered amount is bounded, it does
      // not grow for as long as the client stays paused.
      await sleep(600);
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
      const closeDeadline = Date.now() + 5000;
      while (closeReason === null && Date.now() < closeDeadline) await sleep(50);
      assert.equal(closeReason, VOLUNTARY, 'the stream closed because the upstream ended, not by throttling');
    } finally {
      ws._socket?.resume();
      await closeWs(ws);
      await Promise.all([app.close(), upstream.close()]);
    }
  });
});
