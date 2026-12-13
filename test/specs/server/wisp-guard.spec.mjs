/*
 * The Wisp relay's destination guard, beyond the local-user rule covered
 * in server.spec.mjs:
 *
 *   - SSRF: only unicast destinations are allowed for a non-local client.
 *     Every other address band (loopback, private, link-local, CGNAT,
 *     documentation, benchmarking, multicast, reserved, unspecified,
 *     IPv4-mapped and NAT64-embedded forms, ...) is refused with the Wisp
 *     HostBlocked close reason, before any connection is attempted.
 *   - UDP streams are refused; the relay carries TCP only.
 *   - Destination ports in the blocked set (mail, directory,
 *     database, and remote-administration services) are refused.
 *   - One connection may hold at most 256 streams in total and 32 streams
 *     to one host; the stream past the limit is refused with
 *     ConnThrottled.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { covers } from '../../support/traceability.mjs';
import { WISP, PacketCollector, connectPacket, wispAttempt, wispFetch, wispPacket, closeWs } from '../../support/wisp-client.mjs';
import { createServer } from '../../../src/server/create-server.js';

async function start(testOnly = {}) {
  const app = createServer({ testOnly: { disableRateLimit: true, ...testOnly } });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return { port: app.server.address().port, close: app.close };
}

/** Options that make the client a stranger: public Host, forwarded-for. */
const STRANGER = { host: 'proxy.example.com', headers: { 'X-Forwarded-For': '203.0.113.9' } };

describe('server: Wisp destination guard', () => {
  it('SEC-T6g: every non-unicast address band is refused for a non-local client', async () => {
    covers('SEC-T6g', ['SECURITY-WISP-GUARD', 'SECURITY-SSRF-ALLOWLIST']);
    const bands = [
      ['127.0.0.1', 'loopback'],
      ['127.53.0.1', 'loopback /8'],
      ['10.0.0.1', 'private 10/8'],
      ['172.16.0.1', 'private 172.16/12'],
      ['192.168.0.1', 'private 192.168/16'],
      ['169.254.1.1', 'link-local'],
      ['100.64.1.1', 'carrier-grade NAT'],
      ['192.0.2.1', 'documentation TEST-NET-1'],
      ['198.51.100.1', 'documentation TEST-NET-2'],
      ['203.0.113.1', 'documentation TEST-NET-3'],
      ['198.18.0.1', 'benchmarking'],
      ['224.0.0.1', 'multicast'],
      ['240.0.0.1', 'reserved'],
      ['255.255.255.255', 'broadcast'],
      ['0.0.0.0', 'unspecified'],
      ['0.1.2.3', 'this-network 0/8'],
      ['::1', 'IPv6 loopback'],
      ['::', 'IPv6 unspecified'],
      ['fe80::1', 'IPv6 link-local'],
      ['fd00::1', 'IPv6 unique-local'],
      ['ff02::1', 'IPv6 multicast'],
      ['2001:db8::1', 'IPv6 documentation'],
      ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
      ['::ffff:10.0.0.1', 'IPv4-mapped private'],
      ['64:ff9b::7f00:1', 'NAT64-embedded loopback'],
      ['64:ff9b::a00:1', 'NAT64-embedded private'],
      ['2002:7f00:1::1', '6to4-embedded loopback'],
      ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'Teredo'],
    ];
    const app = await start();
    try {
      for (const [address, band] of bands) {
        const res = await wispFetch(app.port, address, 80, STRANGER);
        assert.equal(res.closeReason, WISP.HOST_BLOCKED, `${address} (${band})`);
        assert.equal(res.body, '', `${address} (${band}): nothing crosses the wire`);
      }
    } finally {
      await app.close();
    }
  });

  it('SEC-T6h: UDP streams are refused, even for the person on this machine', async () => {
    covers('SEC-T6h', ['SECURITY-WISP-GUARD']);
    const app = await start();
    try {
      const attempt = await wispAttempt(app.port);
      assert.equal(attempt.status, 101);
      const ws = attempt.ws;
      try {
        const closeReason = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('UDP stream was neither refused nor answered')), 15000);
          ws.on('message', (data) => {
            const packet = Buffer.from(data);
            if (packet[0] === WISP.CLOSE && packet.readUInt32LE(1) === 1) {
              clearTimeout(timer);
              resolve(packet[5]);
            }
          });
          ws.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
          // Loopback destination from a loopback client: the SSRF guard
          // would allow this over TCP, so a refusal is the UDP rule.
          ws.send(connectPacket(1, '127.0.0.1', 53, WISP.UDP));
          ws.send(wispPacket(WISP.DATA, 1, Buffer.from('x')));
        });
        assert.equal(closeReason, WISP.HOST_BLOCKED, 'UDP is refused with HostBlocked');
      } finally {
        await closeWs(ws);
      }
    } finally {
      await app.close();
    }
  });

  it('SEC-T6i: blocked destination ports are refused', async () => {
    covers('SEC-T6i', ['SECURITY-WISP-GUARD']);
    const app = await start();
    try {
      for (const port of [22, 25, 53, 445, 587, 3306, 3389, 6379]) {
        // Loopback destination from a loopback client: only the port rule
        // can refuse this, and it must refuse before connecting (nothing
        // listens on these ports here).
        const res = await wispFetch(app.port, '127.0.0.1', port);
        assert.equal(res.closeReason, WISP.HOST_BLOCKED, `port ${port}`);
        assert.equal(res.body, '', `port ${port}`);
      }
    } finally {
      await app.close();
    }
  });
});

/*
 * Opens streams one at a time on one Wisp connection. A stream counts as
 * open once the target's greeting byte arrives over it, which proves the
 * guard let it through and the TCP connection is established; the target
 * holds every socket open, so the streams stay counted.
 */
async function openStreams(ws, count, hostnameFor, targetPort, firstId = 1) {
  const waiters = new Map();
  const onMessage = (data) => {
    const packet = Buffer.from(data);
    const id = packet.readUInt32LE(1);
    const waiter = waiters.get(id);
    if (!waiter) return;
    if (packet[0] === WISP.DATA) {
      waiters.delete(id);
      waiter.resolve('open');
    } else if (packet[0] === WISP.CLOSE) {
      waiters.delete(id);
      waiter.resolve(packet[5]);
    }
  };
  ws.on('message', onMessage);
  try {
    const results = [];
    for (let i = 0; i < count; i++) {
      const id = firstId + i;
      const outcome = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`stream ${id} never opened nor was refused`)), 20000);
        waiters.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
        });
      });
      ws.send(connectPacket(id, hostnameFor(i), targetPort));
      results.push(await outcome);
    }
    return results;
  } finally {
    ws.off('message', onMessage);
  }
}

describe('server: Wisp stream limits', () => {
  async function startHoldingTarget() {
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      socket.write('x');
    });
    await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
    return {
      port: server.address().port,
      close: () =>
        new Promise((resolve) => {
          for (const socket of sockets) socket.destroy();
          server.close(resolve);
        }),
    };
  }

  it('SEC-T6j: at most 32 streams to one host per connection', async () => {
    covers('SEC-T6j', ['SECURITY-WISP-GUARD', 'SECURITY-STREAM-LIMITS']);
    const target = await startHoldingTarget();
    const app = await start({ allowLocalTargets: true });
    try {
      const attempt = await wispAttempt(app.port);
      assert.equal(attempt.status, 101);
      try {
        const results = await openStreams(attempt.ws, 33, () => '127.0.0.1', target.port);
        assert.deepEqual(results.slice(0, 32), Array(32).fill('open'), 'the first 32 streams open');
        assert.equal(results[32], WISP.CONN_THROTTLED, 'the 33rd stream to the same host is throttled');
      } finally {
        await closeWs(attempt.ws);
      }
    } finally {
      await Promise.all([app.close(), target.close()]);
    }
  });

  it('SEC-T6k: at most 256 streams per connection in total', async () => {
    covers('SEC-T6k', ['SECURITY-WISP-GUARD', 'SECURITY-STREAM-LIMITS']);
    const target = await startHoldingTarget();
    const app = await start({ allowLocalTargets: true });
    try {
      const attempt = await wispAttempt(app.port);
      assert.equal(attempt.status, 101);
      try {
        // Distinct loopback hostnames, so the per-host limit (32) is not
        // what stops the 257th stream.
        const results = await openStreams(attempt.ws, 257, (i) => `127.0.${Math.floor(i / 250)}.${(i % 250) + 1}`, target.port);
        assert.deepEqual(results.slice(0, 256), Array(256).fill('open'), 'the first 256 streams open');
        assert.equal(results[256], WISP.CONN_THROTTLED, 'the 257th stream is throttled');
      } finally {
        await closeWs(attempt.ws);
      }
    } finally {
      await Promise.all([app.close(), target.close()]);
    }
  });
});

describe('server: Wisp teardown traffic and CONNECT rate', () => {
  it('SEC-T6m: DATA and CLOSE for an ended stream do not drop the connection', async () => {
    covers('SEC-T6m', ['SECURITY-WISP-GUARD', 'WISP-ENDED-STREAM-DATA']);
    // A target that answers once and hangs up, so the stream ends from
    // the server side while the client may still have data in flight.
    const target = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.end('hello');
    });
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
    const app = await start({ allowLocalTargets: true });
    try {
      const attempt = await wispAttempt(app.port);
      assert.equal(attempt.status, 101);
      const ws = attempt.ws;
      const packets = new PacketCollector(ws);
      try {
        ws.send(connectPacket(1, '127.0.0.1', target.address().port));
        // The server's CLOSE for stream 1 is the point after which the
        // stream is ended; everything sent to it from here is teardown
        // traffic crossing that close.
        await packets.waitFor((p) => p.type === WISP.CLOSE && p.streamId === 1);
        for (let i = 0; i < 60; i++) {
          ws.send(wispPacket(WISP.DATA, 1, Buffer.from('late')));
          ws.send(wispPacket(WISP.DATA, 999, Buffer.from('never existed')));
        }
        ws.send(wispPacket(WISP.CLOSE, 1, Buffer.from([0x02])));
        ws.send(wispPacket(WISP.CLOSE, 999, Buffer.from([0x02])));
        // The connection is still usable: a fresh stream reaches the
        // target and its answer comes back.
        ws.send(connectPacket(2, '127.0.0.1', target.address().port));
        const data = await packets.waitFor((p) => p.type === WISP.DATA && p.streamId === 2);
        assert.match(data.payload.toString(), /hello/);
        assert.equal(packets.closed, false, 'the connection survived teardown traffic');
      } finally {
        await closeWs(ws);
      }
    } finally {
      await app.close();
      await new Promise((resolve) => target.close(resolve));
    }
  });

  it('SEC-T6n: CONNECT packets are rate-limited per client', async () => {
    covers('SEC-T6n', ['SECURITY-WISP-GUARD', 'WISP-CONNECT-RATE-LIMIT']);
    // Rate limiting on (the start() default turns it off): one client
    // churning CONNECTs is throttled once its burst is spent, even
    // though every CONNECT here is refused on its own merits (port 25)
    // and no stream ever opens.
    const app = await start({ disableRateLimit: false });
    try {
      const attempt = await wispAttempt(app.port);
      assert.equal(attempt.status, 101);
      const ws = attempt.ws;
      const packets = new PacketCollector(ws);
      try {
        // Send in batches and wait for each batch's refusals before
        // sending more: the bucket refills while batches are in
        // flight, so a larger batch spends the burst before refill
        // can replace it on a slow runner.
        const batch = 40;
        const total = 2000;
        let sent = 0;
        let throttled = null;
        while (sent < total && !throttled) {
          for (let i = 0; i < batch; i++) {
            sent += 1;
            ws.send(connectPacket(sent, '127.0.0.1', 25));
          }
          await packets.waitFor(
            () => packets.packets.filter((p) => p.type === WISP.CLOSE).length >= sent,
            30000
          );
          throttled = packets.packets.find(
            (p) => p.type === WISP.CLOSE && p.closeReason === WISP.CONN_THROTTLED
          ) ?? null;
        }
        assert.ok(throttled, `throttling starts within ${total} CONNECTs`);
        const blockedBefore = packets.packets.filter(
          (p) => p.type === WISP.CLOSE && p.closeReason === WISP.HOST_BLOCKED && p.streamId < throttled.streamId
        ).length;
        assert.ok(blockedBefore >= 500, `the burst is generous before throttling (saw ${blockedBefore} refusals first)`);
        assert.ok(throttled.streamId <= total, 'throttling starts within the burst of CONNECTs');
        // A throttled CONNECT is a server limit refusal, not an
        // invalid packet: far more of them than the invalid-packet
        // disconnect limit leave the connection open.
        const before = packets.packets.filter((p) => p.type === WISP.CLOSE).length;
        for (let i = 0; i < 80; i++) {
          sent += 1;
          ws.send(connectPacket(sent, '127.0.0.1', 25));
        }
        await packets.waitFor(
          () => packets.packets.filter((p) => p.type === WISP.CLOSE).length >= before + 80,
          30000
        );
        assert.equal(packets.closed, false, 'throttled CONNECTs do not drop the connection');
      } finally {
        await closeWs(ws);
      }
    } finally {
      await app.close();
    }
  });
});
