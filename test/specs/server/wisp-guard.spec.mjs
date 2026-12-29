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
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { WISP, PacketCollector, connectPacket, wispAttempt, wispFetch, wispPacket, closeWs } from '../../support/wisp-client.mjs';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { normalize_hostname } from '../../../src/server/wisp/server/net.js';
import { isIpAddress, normalizeIpExact } from '../../../src/server/ip-address.js';
import { ServerConnection, ServerStream, HandshakeError, stream_failure_reason } from '../../../src/server/wisp/server/connection.js';
import { WispBuffer } from '../../../src/server/wisp/packet.js';
import { AsyncWebSocket } from '../../../src/server/wisp/websocket.js';
import { options as wispOptions } from '../../../src/server/wisp/server/options.js';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';
import { EventEmitter } from 'node:events';

async function start(testOnly = {}) {
  const app = createServer({ testOnly: { disableRateLimit: true, ...testOnly } });
  return { port: await listenLoopback(app.server), close: app.close };
}

/** Options that make the client a stranger: public Host, forwarded-for. */
const STRANGER = { host: 'proxy.example.com', headers: { 'X-Forwarded-For': '203.0.113.9' } };

describe('server: Wisp destination guard', () => {
  it('SEC-T6g: every non-unicast address band is refused for a non-local client', async () => {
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
          // Loopback destination from a loopback client, on a port
          // the port rule allows: the SSRF guard would allow this
          // over TCP, so a refusal is the UDP rule alone.
          ws.send(connectPacket(1, '127.0.0.1', 80, WISP.UDP));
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

  it('SEC-T6i2: an upstream reset ends the stream as NetworkError, not Voluntary', async () => {
    const NETWORK_ERROR = 0x03; // close_reasons.NetworkError (packet.js)
    // The target answers with a partial body, then resets the
    // connection instead of closing it: the client must be told
    // the stream failed, not that it ended voluntarily as a
    // clean EOF would be announced.
    const target = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => {
        socket.write('partial', () => socket.resetAndDestroy());
      });
    });
    await listenLoopback(target);
    const app = await start();
    try {
      const res = await wispFetch(app.port, '127.0.0.1', target.address().port);
      assert.equal(res.closeReason, NETWORK_ERROR,
        'a reset upstream is a network error, not a voluntary close');
    } finally {
      await app.close();
      await new Promise((resolve) => target.close(resolve));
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

  it('SEC-T6j2: address spellings of one host share the per-host identity', () => {
    // Per-host limits and the DNS cache key on normalize_hostname:
    // every spelling the resolver treats as 127.0.0.1 must be the
    // same key, or each spelling holds its own per-host share.
    for (const spelling of ['127.0.0.1', '127.1', '127.000.0.1', '0177.0.0.1', '0x7f000001', '2130706433', '::ffff:127.0.0.1', '::ffff:7f00:1', '127.0.0.1.']) {
      assert.equal(normalize_hostname(spelling), '127.0.0.1', spelling);
    }
    assert.equal(normalize_hostname('::1'), normalize_hostname('0:0:0:0:0:0:0:1'));
    // The bracketed URL form and the transport's encoded-hostname
    // form of an IPv6 literal are the same destination as the
    // bare spelling; an encoded form that decodes to no IPv6
    // address stays a name.
    assert.equal(normalize_hostname('[::1]'), normalize_hostname('::1'));
    assert.equal(normalize_hostname('yoroxy-ipv6---1.invalid'),
      normalize_hostname('::1'));
    assert.equal(
      normalize_hostname('yoroxy-ipv6-2606-4700-4700--1111.invalid'),
      normalize_hostname('2606:4700:4700::1111'));
    assert.equal(normalize_hostname('yoroxy-ipv6-zzzz.invalid'),
      'yoroxy-ipv6-zzzz.invalid');
    assert.equal(normalize_hostname('EXAMPLE.com.'), 'example.com');
    // An IPv6 literal with an embedded IPv4 tail after "::" is an
    // address net.isIPv6 and the resolver accept; the identity
    // parser must accept and canonicalize it too.
    assert.equal(isIpAddress('::1.2.3.4'), true);
    assert.equal(normalizeIpExact('::1.2.3.4'), normalizeIpExact('::102:304'));
    assert.equal(normalizeIpExact('1::1.2.3.4'), normalizeIpExact('1::102:304'));
  });

  it('NET-T1: an IPv6 literal destination opens in bracketed and encoded form, and is blocked like the bare form', async () => {
    const target = net.createServer((socket) => {
      socket.on('data', () => socket.end('hello'));
      socket.on('error', () => {});
    });
    await new Promise((resolve) => target.listen(0, '::1', resolve));
    const app = await start();
    try {
      const targetPort = target.address().port;
      // The local client may reach loopback: both spellings of
      // the literal connect to the ::1 target.
      for (const hostname of ['[::1]', 'yoroxy-ipv6---1.invalid']) {
        const res = await wispFetch(app.port, hostname, targetPort);
        assert.equal(res.body, 'hello', hostname);
      }
      // A stranger may not: the encoded form is judged as the
      // loopback address it names, not waved through as a name.
      for (const hostname of ['[::1]', 'yoroxy-ipv6---1.invalid']) {
        const res = await wispFetch(app.port, hostname, targetPort, STRANGER);
        assert.equal(res.closeReason, WISP.HOST_BLOCKED, hostname);
        assert.equal(res.body, '', hostname);
      }
    } finally {
      await app.close();
      await new Promise((resolve) => target.close(resolve));
    }
  });

  it('NET-T2: a refused connection is announced ConnRefused, not the coarse NetworkError', async () => {
    const probe = net.createServer();
    const closedPort = await listenLoopback(probe);
    await new Promise((resolve) => probe.close(resolve));
    const app = await start();
    try {
      const res = await wispFetch(app.port, '127.0.0.1', closedPort);
      assert.equal(res.closeReason, 0x44, 'ConnRefused (packet.js)');
      assert.equal(res.body, '');
    } finally {
      await app.close();
    }
    // The classification itself: only evidence that distinguishes
    // the failure earns a specific reason.
    const withCodes = (codes, extra = {}) =>
      Object.assign(new Error('x'), { attempt_codes: codes }, extra);
    assert.equal(stream_failure_reason(new Error('x'), 'lookup'), 0x42,
      'a name that would not resolve is UnreachableHost');
    assert.equal(stream_failure_reason(
      Object.assign(new Error('x'), { close_reason: 'ConnThrottled' }), 'lookup'),
    0x49, 'a lookup this server cut short keeps its reason');
    assert.equal(stream_failure_reason(
      withCodes(['ECONNREFUSED', 'ECONNREFUSED']), 'connect'), 0x44);
    assert.equal(stream_failure_reason(
      withCodes(['ECONNREFUSED', 'ETIMEDOUT']), 'connect'), 0x03,
      'a mixed walk stays NetworkError');
    assert.equal(stream_failure_reason(withCodes(['ETIMEDOUT']), 'connect'),
      0x43, 'no answer is NoResponse');
    assert.equal(stream_failure_reason(
      withCodes([], { connect_deadline: true }), 'connect'), 0x43);
    assert.equal(stream_failure_reason(withCodes(['EHOSTUNREACH']), 'connect'),
      0x42);
    assert.equal(stream_failure_reason(withCodes([null]), 'connect'), 0x03);
  });

  it('SEC-T6s: CONNECT/CLOSE without bytes does not extend the connection idle deadline', async () => {
    // Only bytes moving count as activity: a stream created and
    // closed (here refused as loopback for a connection with no
    // destination policy) must leave last_activity where it was.
    class FakeWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
    }
    const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
    conn.last_activity = 0;
    conn.create_stream(1, 1, '127.0.0.1', 80);
    // Let the lookup/refusal/close path run to completion.
    for (let i = 0; i < 50 && conn.streams.size > 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(conn.streams.size, 0, 'the refused stream closed');
    assert.equal(conn.last_activity, 0, 'create and close moved no bytes, so no activity');
    await conn.cleanup();
  });

  it('SEC-T6k: at most 256 streams per connection in total', async () => {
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
    // A target that answers once and hangs up, so the stream ends from
    // the server side while the client may still have data in flight.
    const target = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.end('hello');
    });
    await listenLoopback(target);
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
    // Rate limiting on (the start() default turns it off): one client
    // churning CONNECTs is throttled once its burst is spent. Every
    // CONNECT here is well-formed and charged, then refused on its
    // destination (loopback for a stranger), so no stream opens.
    // A blocked-port CONNECT is charged the same way; only a
    // malformed one spends nothing (SEC-T6n2).
    const app = await start({ disableRateLimit: false });
    try {
      const attempt = await wispAttempt(app.port, STRANGER);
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
            ws.send(connectPacket(sent, '127.0.0.1', 80));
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
          ws.send(connectPacket(sent, '127.0.0.1', 80));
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

  it('SEC-T6n2c: a blocked-CONNECT flood is answered at the refill rate', async () => {
    // Blocked CONNECTs are charged like any other (SEC-T6n2),
    // and once the bucket is empty each rate refusal paces
    // routing for one refill interval, so the close packets a
    // flood draws leave at about the refill rate instead of
    // tens of thousands a second. 900 blocked CONNECTs at once:
    // the 600-token burst is answered at once, the rest only as
    // tokens refill, so collecting every reply takes well over
    // a second however fast the sender is. The connection is
    // not dropped: a refusal is a limit working, not an invalid
    // packet.
    const app = await start({ disableRateLimit: false });
    try {
      const attempt = await wispAttempt(app.port, STRANGER);
      assert.equal(attempt.status, 101);
      const ws = attempt.ws;
      const packets = new PacketCollector(ws);
      try {
        const total = 900;
        const started = Date.now();
        for (let id = 1; id <= total; id++) ws.send(connectPacket(id, '8.8.8.8', 22));
        await packets.waitFor(
          () => packets.packets.filter((p) => p.type === WISP.CLOSE).length >= total,
          30000
        );
        const elapsed = Date.now() - started;
        assert.ok(elapsed >= 1000,
          `replies past the burst are paced by the refill (took ${elapsed}ms)`);
        const reasons = packets.packets.filter((p) => p.type === WISP.CLOSE)
          .map((p) => p.closeReason);
        assert.ok(reasons.includes(WISP.HOST_BLOCKED), 'the burst is refused HostBlocked');
        assert.ok(reasons.includes(WISP.CONN_THROTTLED),
          'past the bucket the same request is refused ConnThrottled');
        assert.equal(packets.closed, false, 'the flood does not drop the connection');
      } finally {
        await closeWs(ws);
      }
    } finally {
      await app.close();
    }
  });
});

describe('server: CONNECT charging and stream counters', () => {
  class FakeWs extends EventEmitter {
    constructor() { super(); this.OPEN = 1; this.readyState = 1; this.sent = []; }
    send(data, cb) { this.sent.push(Buffer.from(data)); if (cb) cb(); }
    close() { this.readyState = 3; this.emit('close'); }
    terminate() { this.close(); }
    ping() {}
    pause() {}
    resume() {}
  }
  const route = (conn, packet) => conn.route_packet(new WispBuffer(new Uint8Array(packet)));

  it('SEC-T6n2: a blocked CONNECT is charged; an invalid one is not', async () => {
    // Every well-formed CONNECT spends a bucket token, one
    // refused as blocked included: uncharged, repeating a
    // blocked CONNECT drew close packets without bound. Past
    // the bucket the reply is the same ConnThrottled a CONNECT
    // that would have proceeded gets, and routing is paced one
    // refill interval (the return), so refusal replies leave
    // at the refill rate. An invalid CONNECT spends nothing:
    // it counts as an invalid packet instead (SEC-T6n2b).
    let charges = 0;
    let tokens = 2;
    const streamBudget = {
      takeConnect: () => { charges += 1; if (tokens === 0) return false; tokens -= 1; return true; },
      connectRefillMs: 10,
      adjustBytes: () => {},
      overBytes: () => false,
      budgetPauseActive: () => false,
      waitBytes: () => 0,
      setBudgetClearedNotify: () => {},
      dispose: () => {},
    };
    const fake = new FakeWs();
    const conn = new ServerConnection(fake, { wisp_version: 1, streamBudget });
    try {
      resetMetrics();
      // Blocked port and UDP: charged, refused HostBlocked
      // while the bucket has tokens.
      assert.equal(route(conn, connectPacket(1, '127.0.0.1', 25)), undefined);
      assert.equal(fake.sent.at(-1)[5], WISP.HOST_BLOCKED);
      assert.equal(route(conn, connectPacket(2, '127.0.0.1', 80, WISP.UDP)), undefined);
      assert.equal(fake.sent.at(-1)[5], WISP.HOST_BLOCKED);
      assert.equal(charges, 2, 'blocked CONNECTs spend CONNECT budget');
      assert.equal(metricsSnapshot().stream_refused_request, 2);
      // Bucket empty: a blocked CONNECT and a well-formed one
      // alike get ConnThrottled and pace routing.
      assert.equal(route(conn, connectPacket(3, '127.0.0.1', 25)), 10,
        'a rate-refused blocked CONNECT paces routing one refill interval');
      assert.equal(fake.sent.at(-1)[5], WISP.CONN_THROTTLED);
      assert.equal(route(conn, connectPacket(4, '127.0.0.1', 80)), 10);
      assert.equal(fake.sent.at(-1)[5], WISP.CONN_THROTTLED);
      assert.equal(metricsSnapshot().connect_rate_refused, 2);
      assert.equal(metricsSnapshot().stream_refused_request, 2,
        'a rate refusal counts as rate-refused, not as a refused request');
      // Invalid stream info: no charge, no pace, InvalidInfo.
      assert.equal(route(conn, connectPacket(5, '127.0.0.1', 0)), undefined);
      assert.equal(fake.sent.at(-1)[5], 0x41, 'port 0 is InvalidInfo');
      assert.equal(charges, 4, 'an invalid CONNECT spends no CONNECT budget');
    } finally {
      resetMetrics();
      await conn.cleanup();
    }
  });

  it('SEC-T6n2b: an InvalidInfo CONNECT counts as invalid; a HostBlocked one does not', async () => {
    // The two validation refusals differ in both accounts
    // (SEC-T6n2): a blocked CONNECT spends CONNECT budget, an
    // invalid one counts as an invalid packet instead. In the
    // invalid-packet accounting:
    // a blocked destination (or UDP, which this relay does not
    // carry) is a well-formed request declined, however often
    // it is asked; invalid stream info (an undefined stream
    // type, a port outside 1-65535, a hostname that is not a
    // name) is a protocol violation, and a flood of it drops the
    // connection at the same limit as any other invalid packet
    // instead of drawing close packets without bound.
    const INVALID_INFO = 0x41; // close_reasons.InvalidInfo (packet.js)
    let charges = 0;
    const streamBudget = {
      takeConnect: () => { charges += 1; return true; },
      adjustBytes: () => {},
      overBytes: () => false,
      budgetPauseActive: () => false,
      waitBytes: () => 0,
      setBudgetClearedNotify: () => {},
      dispose: () => {},
    };
    try {
      resetMetrics();
      const fake = new FakeWs();
      const conn = new ServerConnection(fake, { wisp_version: 1, streamBudget });
      route(conn, connectPacket(1, '127.0.0.1', 25)); // blocked port
      assert.equal(fake.sent.at(-1)[5], WISP.HOST_BLOCKED);
      // Port 80, which the port rule allows, so this refusal is
      // the UDP rule alone, not the blocked-port rule.
      route(conn, connectPacket(2, '127.0.0.1', 80, WISP.UDP));
      assert.equal(fake.sent.at(-1)[5], WISP.HOST_BLOCKED,
        'UDP is HostBlocked, a declined well-formed request');
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'a HostBlocked CONNECT is not an invalid packet');
      route(conn, connectPacket(3, 'not a hostname!', 80));
      assert.equal(fake.sent.at(-1)[5], INVALID_INFO, 'a malformed hostname is InvalidInfo');
      route(conn, connectPacket(4, '127.0.0.1', 0));
      assert.equal(fake.sent.at(-1)[5], INVALID_INFO, 'port 0 is InvalidInfo');
      route(conn, connectPacket(5, '127.0.0.1', 80, 0x03)); // no such stream type
      assert.equal(fake.sent.at(-1)[5], INVALID_INFO,
        'an undefined stream type is InvalidInfo, not a HostBlocked refusal');
      // Validity is judged before blocked-ness: dressing a
      // malformed request as UDP, or aiming it at a blocked
      // port, does not turn it into a free HostBlocked refusal.
      route(conn, connectPacket(6, 'not a hostname!', 53, WISP.UDP));
      assert.equal(fake.sent.at(-1)[5], INVALID_INFO, 'UDP with a malformed hostname is InvalidInfo');
      route(conn, connectPacket(7, '127.0.0.1', 0, WISP.UDP));
      assert.equal(fake.sent.at(-1)[5], INVALID_INFO, 'UDP to port 0 is InvalidInfo');
      route(conn, connectPacket(8, 'not a hostname!', 25));
      assert.equal(fake.sent.at(-1)[5], INVALID_INFO, 'a blocked port with a malformed hostname is InvalidInfo');
      assert.equal(metricsSnapshot().invalid_packet, 6,
        'each InvalidInfo CONNECT counts as an invalid packet');
      assert.equal(metricsSnapshot().stream_refused_request, 8,
        'all eight validation refusals count as refused requests');
      assert.equal(charges, 2, 'only the two blocked CONNECTs spend CONNECT budget');
      // Up to the invalid-packet limit (50 in the window): the
      // connection is dropped, not left to answer forever.
      for (let id = 9; id <= 52; id++) route(conn, connectPacket(id, 'not a hostname!', 80));
      assert.equal(metricsSnapshot().invalid_packet, 50);
      assert.equal(metricsSnapshot().wisp_invalid_close, 1,
        'the InvalidInfo flood drops the connection');
      assert.equal(fake.readyState, 3, 'the connection was terminated');
      await conn.cleanup();

      // The same volume of HostBlocked CONNECTs drops nothing.
      resetMetrics();
      const fake2 = new FakeWs();
      const conn2 = new ServerConnection(fake2, { wisp_version: 1, streamBudget });
      for (let id = 1; id <= 60; id++) route(conn2, connectPacket(id, '127.0.0.1', 25));
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'HostBlocked CONNECTs never accumulate toward a drop');
      assert.equal(fake2.readyState, 1, 'the connection survives them');
      assert.equal(charges, 62, 'each of them spends CONNECT budget instead');
      await conn2.cleanup();
    } finally {
      resetMetrics();
    }
  });

  it('SEC-T6n3: stream_opened counts establishment, stream_failed counts a failed connect', async () => {
    const target = http.createServer((_req, res) => res.end('hello'));
    await listenLoopback(target);
    const app = await start({ allowLocalTargets: true });
    try {
      resetMetrics();
      const opened = await wispFetch(app.port, '127.0.0.1', target.address().port);
      assert.match(opened.body, /hello/);
      assert.equal(metricsSnapshot().stream_opened, 1, 'an established stream counts once');
      assert.equal(metricsSnapshot().stream_failed, undefined);
      // A port nothing listens on: admitted, then the connect
      // fails - stream_failed, and stream_opened does not move.
      const closedPort = target.address().port;
      await new Promise((resolve) => target.close(resolve));
      const failed = await wispFetch(app.port, '127.0.0.1', closedPort);
      assert.equal(failed.body, '');
      assert.equal(metricsSnapshot().stream_failed, 1, 'a failed connect counts as failed');
      assert.equal(metricsSnapshot().stream_opened, 1, 'and never as opened');
    } finally {
      resetMetrics();
      await app.close();
      target.close();
    }
  });
});

describe('server: Wisp cancellation', () => {
  it('SEC-T6o2: frames queued behind a close are not routed after it', async () => {
    // CONNECT + DATA + close delivered in one flush: the frames
    // are still queued when the close is processed. Routing the
    // backlog would start stream creation and a DNS lookup for a
    // client that is already gone (cleanup stops the connect
    // itself, which is why the counters, not only the target,
    // are asserted). Driven at the connection object so the
    // queue-then-close order is exact, not a race between packets.
    let targetConns = 0;
    let targetData = '';
    const target = net.createServer((socket) => {
      targetConns += 1;
      socket.on('data', (d) => { targetData += d.toString(); });
      socket.on('error', () => {});
    });
    await listenLoopback(target);
    class FakeWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
    }
    try {
      resetMetrics();
      const fake = new FakeWs();
      const conn = new ServerConnection(fake, { wisp_version: 1, allowLocalTargets: true });
      await conn.setup();
      const running = conn.run();
      fake.emit('message', connectPacket(1, '127.0.0.1', target.address().port), true);
      fake.emit('message', wispPacket(WISP.DATA, 1, Buffer.from('after-close')), true);
      fake.readyState = 3;
      fake.emit('close');
      await running;
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(targetConns, 0, 'no stream is opened for a closed connection');
      assert.equal(targetData, '', 'no DATA is delivered after the close');
      const counters = metricsSnapshot();
      assert.equal(counters.stream_opened, undefined, 'the queued CONNECT is not routed');
      assert.equal(counters.dns_lookup, undefined, 'and starts no DNS lookup');
      assert.equal(counters.dns_cache_hit, undefined);
    } finally {
      await new Promise((resolve) => target.close(resolve));
    }
  });

  it('SEC-T6p2: a cancelled send waiter neither blocks nor starves live frames; queue-limit, pong-deadline, ping/pong-flood, transport and stream limit/timeout drops are counted', async () => {
    // Fake ws whose send callbacks are released by hand, so the
    // reservation queue can be staged exactly.
    class FakeWs extends EventEmitter {
      constructor() {
        super();
        this.OPEN = 1;
        this.readyState = 1;
        this.callbacks = [];
        this.pongs = [];
        this.pongCallbacks = [];
      }
      send(data, cb) { this.callbacks.push(cb); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
      pong(data, mask, cb) { this.pongs.push([data, mask]); this.pongCallbacks.push(cb); }
    }
    const limit = wispOptions.send_buffer_limit_bytes;
    // Case 1: the cancelled frame is granted its reservation,
    // drops it at handover, and the live waiter behind it must
    // be woken by the freed space - nothing else is in flight to
    // wake it later.
    {
      const fake = new FakeWs();
      const aws = new AsyncWebSocket(fake);
      assert.equal(await aws.send(new Uint8Array(limit)), true);
      let wanted = true;
      const cancelled = aws.send(new Uint8Array(1000), { stillWanted: () => wanted });
      const live = aws.send(new Uint8Array(limit - 500));
      wanted = false;
      fake.callbacks.shift()(); // flush the first frame
      assert.equal(await cancelled, false, 'the cancelled frame is dropped');
      const liveResult = await Promise.race([
        live,
        new Promise((resolve) => setTimeout(() => resolve('parked'), 500)),
      ]);
      assert.equal(liveResult, true, 'the live waiter is woken by the freed reservation');
    }
    // Case 2: drop_unwanted_waiters removes the cancelled waiter
    // from the head of the queue at stream close, resolving it
    // false and letting the live frame behind it proceed once
    // space frees.
    {
      const fake = new FakeWs();
      const aws = new AsyncWebSocket(fake);
      assert.equal(await aws.send(new Uint8Array(limit)), true);
      let wanted = true;
      const cancelled = aws.send(new Uint8Array(limit), { stillWanted: () => wanted });
      const live = aws.send(new Uint8Array(1000));
      wanted = false;
      aws.drop_unwanted_waiters();
      assert.equal(await cancelled, false, 'the dropped waiter resolves false');
      fake.callbacks.shift()();
      const liveResult = await Promise.race([
        live,
        new Promise((resolve) => setTimeout(() => resolve('parked'), 500)),
      ]);
      assert.equal(liveResult, true, 'the live frame proceeds after the drop');
    }
    // Case 3: the server-initiated drops that terminate a
    // connection - inbound queue past its limit, control
    // frames past theirs, no pong within the deadline - are
    // each counted once, like the invalid-packet drop
    // (SEC-T6n2b), not silent or log-only.
    try {
      resetMetrics();
      {
        const fake = new FakeWs();
        const aws = new AsyncWebSocket(fake);
        fake.emit('message', new ArrayBuffer(wispOptions.inbound_queue_limit_bytes + 1), true);
        assert.equal(fake.readyState, 3, 'an inbound flood terminates the connection');
        assert.equal(metricsSnapshot().wisp_inbound_queue_close, 1,
          'and the drop is counted');
        fake.emit('message', new ArrayBuffer(wispOptions.inbound_queue_limit_bytes + 1), true);
        assert.equal(metricsSnapshot().wisp_inbound_queue_close, 1,
          'frames racing the terminate do not count it again');
        assert.equal(aws.closed, true);
      }
      {
        const fake = new FakeWs();
        const aws = new AsyncWebSocket(fake);
        // The fake never flushes, so the first control frame
        // stays outstanding at exactly the limit and one more
        // byte crosses it.
        assert.equal(
          await aws.send(new Uint8Array(wispOptions.control_buffer_limit_bytes), { control: true }),
          true,
        );
        assert.equal(await aws.send(new Uint8Array(1), { control: true }), false,
          'the control frame past the limit is not sent');
        assert.equal(fake.readyState, 3, 'a client not reading control frames is terminated');
        assert.equal(metricsSnapshot().wisp_control_buffer_close, 1,
          'and the drop is counted');
      }
      {
        const fake = new FakeWs();
        fake.send = (data, cb) => { if (cb) cb(); };
        const conn = new ServerConnection(fake, { wisp_version: 1 });
        mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
        try {
          await conn.setup();
          // Two intervals since the last pong is not yet the
          // deadline: the first ping after it went out one
          // interval in, so the client still has its two
          // intervals to answer that ping (connection.js
          // PONG_DEADLINE_MS). Three intervals is.
          conn.last_pong = performance.now() - 61_000;
          mock.timers.tick(30_000);
          assert.equal(fake.readyState, 1, 'two intervals without a pong does not terminate');
          assert.equal(metricsSnapshot().wisp_pong_deadline_close, undefined);
          conn.last_pong = performance.now() - 91_000;
          mock.timers.tick(30_000);
          assert.equal(fake.readyState, 3, 'no pong within the deadline terminates');
          assert.equal(metricsSnapshot().wisp_pong_deadline_close, 1,
            'and the drop is counted');
          mock.timers.tick(60_000);
          assert.equal(metricsSnapshot().wisp_pong_deadline_close, 1,
            'the deadline fires once per connection, not per tick');
        } finally {
          mock.timers.reset();
        }
        await conn.cleanup();
      }
      // Case 4: a ping is answered by the wrapper (ws autoPong
      // is off, so its silent 60-pending-pong terminate cannot
      // happen), echoing the payload unmasked, charged to the
      // control cap as payload plus the 2-byte frame header -
      // an empty ping still charges its header - and released
      // when the pong flushes. Pings in one turn coalesce into
      // one pong with the latest payload, sent on the next
      // turn, so a ping flood draws one pong per turn.
      {
        const fake = new FakeWs();
        const aws = new AsyncWebSocket(fake);
        fake.emit('ping', Buffer.from('abc'));
        fake.emit('ping', Buffer.from('abcd'));
        assert.equal(fake.pongs.length, 0, 'no pong in the turn the pings arrived');
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(fake.pongs, [[Buffer.from('abcd'), false]],
          'one coalesced pong echoes the latest ping payload, unmasked');
        assert.equal(aws.control_bytes, 6, 'the unflushed pong charges the control cap');
        assert.equal(aws.reserved_bytes, 6, 'and the send reservation');
        fake.pongCallbacks.shift()();
        assert.equal(aws.control_bytes, 0, 'the charge is released on flush');
        assert.equal(aws.reserved_bytes, 0);
        fake.emit('ping', Buffer.alloc(0));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(aws.control_bytes, 2, 'an empty ping charges its frame header');
        fake.pongCallbacks.shift()();
        assert.equal(metricsSnapshot().wisp_control_buffer_close, 1,
          'answered pings count no drop');
      }
      // Case 5: pongs share the control cap with the other
      // control frames. With the cap nearly full of an
      // unflushed control frame, one maximum-size ping crosses
      // it: no pong is sent, the connection is terminated, and
      // the drop counts as the control-buffer drop above. A
      // ping racing that terminate draws nothing.
      {
        const fake = new FakeWs();
        const aws = new AsyncWebSocket(fake);
        assert.equal(
          await aws.send(
            new Uint8Array(wispOptions.control_buffer_limit_bytes - 100),
            { control: true },
          ),
          true,
        );
        fake.emit('ping', Buffer.alloc(125));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(fake.pongs.length, 0, 'the pong past the shared cap is not sent');
        assert.equal(fake.readyState, 3, 'a ping flood past the cap terminates');
        assert.equal(metricsSnapshot().wisp_control_buffer_close, 2,
          'and counts as the control-buffer drop, once');
        fake.emit('ping', Buffer.alloc(125));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(fake.pongs.length, 0, 'a ping racing the terminate draws no pong');
        assert.equal(metricsSnapshot().wisp_control_buffer_close, 2,
          'and does not count the drop again');
      }
      // Case 5b: every client ping and every unsolicited pong
      // counts toward the invalid-packet limit per frame, not
      // only past the frame burst limit: paced under that
      // limit, both sustained tens of thousands a second
      // counted nowhere. A pong answering the server's ping
      // counts nothing and is the only pong that refreshes
      // liveness; a keepalive ping is answered and counts one,
      // so occasional pinging stays far under the limit while
      // the 50th in the window disconnects.
      {
        const fake = new FakeWs();
        fake.send = (data, cb) => { if (cb) cb(); };
        const conn = new ServerConnection(fake, { wisp_version: 1 });
        const before = metricsSnapshot().invalid_packet ?? 0;
        const closesBefore = metricsSnapshot().wisp_invalid_close ?? 0;
        mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
        try {
          await conn.setup();
          const sentinel = performance.now() - 1000;
          conn.last_pong = sentinel;
          fake.emit('pong', Buffer.alloc(0));
          assert.equal(conn.last_pong, sentinel,
            'an unsolicited pong does not prove liveness');
          assert.equal(metricsSnapshot().invalid_packet ?? 0, before + 1,
            'and counts one invalid packet');
          conn.ws.ping();
          fake.emit('pong', Buffer.alloc(0));
          assert.ok(conn.last_pong > sentinel,
            'a pong answering the server ping proves liveness');
          assert.equal(metricsSnapshot().invalid_packet ?? 0, before + 1,
            'and counts nothing invalid');
          for (let i = 0; i < 48; i++) fake.emit('pong', Buffer.alloc(0));
          assert.equal(metricsSnapshot().invalid_packet ?? 0, before + 49);
          assert.equal(fake.readyState, 1, 'the connection is still open at 49');
          fake.emit('pong', Buffer.alloc(0));
          assert.equal(fake.readyState, 3, 'the 50th unsolicited pong disconnects');
          assert.equal(metricsSnapshot().wisp_invalid_close ?? 0, closesBefore + 1,
            'counted as the invalid-packet drop, once');
          for (let i = 0; i < 2000; i++) fake.emit('pong', Buffer.alloc(0));
          assert.equal(metricsSnapshot().invalid_packet ?? 0, before + 50,
            'pongs racing the disconnect count nothing more');
        } finally {
          mock.timers.reset();
        }
        await conn.cleanup();
      }
      {
        const fake = new FakeWs();
        fake.send = (data, cb) => { if (cb) cb(); };
        const conn = new ServerConnection(fake, { wisp_version: 1 });
        const before = metricsSnapshot().invalid_packet ?? 0;
        fake.emit('ping', Buffer.from('abc'));
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(fake.pongs, [[Buffer.from('abc'), false]],
          'a keepalive ping is answered');
        assert.equal(metricsSnapshot().invalid_packet ?? 0, before + 1,
          'and counts one invalid packet');
        for (let i = 0; i < 48; i++) fake.emit('ping', Buffer.alloc(0));
        assert.equal(fake.readyState, 1, 'the connection is still open at 49 pings');
        fake.emit('ping', Buffer.alloc(0));
        assert.equal(metricsSnapshot().invalid_packet ?? 0, before + 50,
          'each ping counts one invalid packet');
        assert.equal(fake.readyState, 3, 'and the 50th ping disconnects');
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(fake.pongs.length, 1,
          'pings cut by the disconnect draw no coalesced pong');
        await conn.cleanup();
      }
      // Case 6: a WebSocket error event - the receiver
      // rejecting an oversized frame (maxPayload) is the
      // measured shape, carrying its WS_ERR code - is counted
      // as a transport close. An ignorable network error (the
      // peer went away) and an error echoing this side's own
      // close count nothing: the first is no drop this server
      // decided, the second was counted where it was decided.
      {
        const fake = new FakeWs();
        new AsyncWebSocket(fake);
        const oversized = new RangeError('Max payload size exceeded');
        oversized.code = 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH';
        fake.emit('error', oversized);
        assert.equal(metricsSnapshot().wisp_transport_close, 1,
          'a receiver error counts as a transport close');
      }
      {
        const fake = new FakeWs();
        new AsyncWebSocket(fake);
        const reset = new Error('read ECONNRESET');
        reset.code = 'ECONNRESET';
        fake.emit('error', reset);
        assert.equal(metricsSnapshot().wisp_transport_close, 1,
          'an ignorable network error counts nothing');
      }
      {
        const fake = new FakeWs();
        const aws = new AsyncWebSocket(fake);
        aws.close(1001, 'idle timeout');
        const oversized = new RangeError('Max payload size exceeded');
        oversized.code = 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH';
        fake.emit('error', oversized);
        assert.equal(metricsSnapshot().wisp_transport_close, 1,
          'an error after this side closed counts nothing');
      }
      // Case 7: the stream-level limit and timeout closes are
      // counted (not logged): put_data past the byte budget
      // closes the stream ConnThrottled, and a stream moving
      // no bytes past the idle timeout closes TransferTimeout.
      // Each counts once; a second put_data on the closed
      // stream and a second idle tick count nothing.
      {
        const fake = new FakeWs();
        fake.send = (data, cb) => { if (cb) cb(); };
        const conn = new ServerConnection(fake, { wisp_version: 1 });
        const socket = {
          budget_pause_active: null,
          on_queue_bytes: null,
          close() {},
          has_budget_paused: () => false,
          budget_cleared: () => {},
        };
        const stream = new ServerStream(conn, 1, 'example.com', socket);
        conn.streams.set(1, stream);
        conn.queued_bytes_total = wispOptions.connection_byte_budget;
        stream.put_data(Buffer.from('x'));
        assert.equal(stream.closed, true, 'data past the byte budget closes the stream');
        assert.equal(metricsSnapshot().stream_throttled_close, 1,
          'and the throttled close is counted');
        stream.put_data(Buffer.from('x'));
        assert.equal(metricsSnapshot().stream_throttled_close, 1,
          'data for the closed stream does not count it again');
        conn.queued_bytes_total = 0;
        await conn.cleanup();
      }
      {
        const fake = new FakeWs();
        fake.send = (data, cb) => { if (cb) cb(); };
        const conn = new ServerConnection(fake, { wisp_version: 1 });
        const socket = {
          budget_pause_active: null,
          on_queue_bytes: null,
          close() {},
          has_budget_paused: () => false,
          budget_cleared: () => {},
        };
        const stream = new ServerStream(conn, 1, 'example.com', socket);
        conn.streams.set(1, stream);
        mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
        try {
          await conn.setup();
          stream.last_activity = performance.now() - wispOptions.idle_timeout_ms - 1;
          mock.timers.tick(30_000);
          assert.equal(stream.closed, true, 'a stream idle past the timeout is closed');
          assert.equal(metricsSnapshot().stream_idle_close, 1,
            'and the idle close is counted');
          mock.timers.tick(30_000);
          assert.equal(metricsSnapshot().stream_idle_close, 1,
            'the idle close counts once per stream, not per tick');
        } finally {
          mock.timers.reset();
        }
        await conn.cleanup();
      }
      // Case 8: the same paths over a real connection, not only
      // the fake above - a ping draws exactly one pong echoing
      // its payload (a second ping's pong follows it, with no
      // duplicate of the first between), and a frame past
      // maxPayload is closed 1009 by the receiver and counted
      // as a transport close.
      {
        const app = await start();
        try {
          const attempt = await wispAttempt(app.port);
          assert.equal(attempt.status, 101);
          const ws = attempt.ws;
          // No CONTINUE wait: it can arrive before a collector
          // attaches, and the ping handler is installed when the
          // connection is created at upgrade, before open.
          const pongs = [];
          ws.on('pong', (data) => pongs.push(Buffer.from(data)));
          const nextPong = () => Promise.race([
            new Promise((resolve) => ws.once('pong', resolve)),
            new Promise((_resolve, reject) =>
              setTimeout(() => reject(new Error('no pong within 5s')), 5000).unref()),
          ]);
          const first = nextPong();
          ws.ping(Buffer.from('abc'));
          await first;
          const second = nextPong();
          ws.ping(Buffer.from('def'));
          await second;
          assert.deepEqual(pongs, [Buffer.from('abc'), Buffer.from('def')],
            'each ping draws one pong echoing its payload');
          await closeWs(ws);

          const transportBefore = metricsSnapshot().wisp_transport_close;
          const oversizedAttempt = await wispAttempt(app.port);
          assert.equal(oversizedAttempt.status, 101);
          const oversizedWs = oversizedAttempt.ws;
          const closeCode = Promise.race([
            new Promise((resolve) => oversizedWs.once('close', resolve)),
            new Promise((_resolve, reject) =>
              setTimeout(() => reject(new Error('oversized frame not closed within 5s')), 5000).unref()),
          ]);
          oversizedWs.send(Buffer.alloc(1024 * 1024 + 1));
          assert.equal(await closeCode, 1009,
            'a frame past maxPayload is closed 1009');
          assert.equal(metricsSnapshot().wisp_transport_close, transportBefore + 1,
            'and counted as a transport close');
        } finally {
          await app.close();
        }
      }
    } finally {
      resetMetrics();
    }
  });

  it('SEC-T6q2: closing a stream ends its byte-rate wait; bytes discarded after a client CLOSE wait and count apart', async () => {
    // A chunk held through a byte-rate wait counts in the byte
    // budget; at a low configured rate the wait is proportional
    // to the debt, so closing the stream must end the wait and
    // release the chunk at once, not when the debt is repaid.
    class FakeWs extends EventEmitter {
      constructor() { super(); this.OPEN = 1; this.readyState = 1; }
      send(data, cb) { if (cb) cb(); }
      close() { this.readyState = 3; this.emit('close'); }
      terminate() { this.close(); }
      ping() {}
      pause() {}
      resume() {}
    }
    let gatewayBytes = 0;
    const streamBudget = {
      waitBytes: () => 60_000,
      adjustBytes: (delta) => { gatewayBytes += delta; },
      overBytes: () => false,
      budgetPauseActive: () => false,
      setBudgetClearedNotify: () => {},
      dispose: () => {},
      tryAcquireConnecting: () => true,
      releaseConnecting: () => {},
    };
    const conn = new ServerConnection(new FakeWs(), { wisp_version: 1, streamBudget });
    let recvCalls = 0;
    const socket = {
      budget_pause_active: null,
      on_queue_bytes: null,
      acquire_attempt: null,
      release_attempt: null,
      async recv() {
        recvCalls += 1;
        if (recvCalls === 1) return Buffer.alloc(1000);
        return new Promise(() => {});
      },
      async send() {},
      close() {},
      has_budget_paused: () => false,
      budget_cleared: () => {},
    };
    const stream = new ServerStream(conn, 1, 'example.com', socket);
    conn.streams.set(1, stream);
    const task = stream.tcp_to_ws();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(conn.queued_bytes_total, 1000, 'the held chunk counts while waiting');
    assert.equal(gatewayBytes, 1000);
    await stream.close();
    const taskResult = await Promise.race([
      task.then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('parked'), 1000)),
    ]);
    assert.equal(taskResult, 'done', 'the wait ends at close, not after 60s of debt');
    assert.equal(conn.queued_bytes_total, 0, 'the held chunk leaves the budget at close');
    assert.equal(gatewayBytes, 0, 'and the gateway aggregate with it');
    await conn.cleanup();

    // Upstream bytes read after the client's CLOSE are
    // discarded while the queued DATA drains, but the pull is
    // not free: each discarded chunk is charged to the byte
    // rate and waits it out before the next recv, so
    // request-then-CLOSE cycles cannot download past a
    // configured rate, and the volume is counted apart from
    // bytes_to_client (delivered only). Discarded bytes are
    // still not activity: the idle deadline keeps running
    // from the last byte that mattered.
    try {
      resetMetrics();
      const charges = [];
      const discardBudget = {
        waitBytes: (bytes) => { charges.push(bytes); return 25; },
        adjustBytes: () => {},
        overBytes: () => false,
        budgetPauseActive: () => false,
        setBudgetClearedNotify: () => {},
        dispose: () => {},
        tryAcquireConnecting: () => true,
        releaseConnecting: () => {},
      };
      const discardConn = new ServerConnection(new FakeWs(), {
        wisp_version: 1,
        streamBudget: discardBudget,
      });
      let discardRecvCalls = 0;
      const discardSocket = {
        budget_pause_active: null,
        on_queue_bytes: null,
        acquire_attempt: null,
        release_attempt: null,
        async recv() {
          discardRecvCalls += 1;
          return discardRecvCalls <= 4 ? Buffer.alloc(1000) : null;
        },
        async send() {},
        close() {},
        has_budget_paused: () => false,
        budget_cleared: () => {},
      };
      const discardStream = new ServerStream(discardConn, 1, 'example.com', discardSocket);
      discardConn.streams.set(1, discardStream);
      discardStream.client_closed = true;
      const activity = performance.now() - 1000;
      discardStream.last_activity = activity;
      discardConn.last_activity = activity;
      const started = performance.now();
      await discardStream.tcp_to_ws();
      const elapsed = performance.now() - started;
      assert.deepEqual(charges, [1000, 1000, 1000, 1000],
        'every discarded chunk is charged to the byte rate');
      assert.ok(elapsed >= 80,
        `the discarded flood waits out the rate (4 x 25ms), took ${elapsed}ms`);
      assert.equal(metricsSnapshot().bytes_discarded_after_client_close, 4000,
        'discarded volume is counted');
      assert.equal(metricsSnapshot().byte_rate_pause, 4,
        'each discarded chunk counts its pause');
      assert.equal(metricsSnapshot().bytes_to_client, undefined,
        'discarded bytes are not delivered bytes');
      assert.equal(discardStream.last_activity, activity,
        'discarded bytes do not extend the stream idle deadline');
      assert.equal(discardConn.last_activity, activity,
        'nor the connection idle deadline');
      await discardConn.cleanup();
    } finally {
      resetMetrics();
    }
  });
});

describe('server: Wisp packet accounting', () => {
  class FakeWs extends EventEmitter {
    constructor() { super(); this.OPEN = 1; this.readyState = 1; this.closeCodes = []; }
    send(data, cb) { if (cb) cb(); }
    close(code) { this.closeCodes.push(code); this.readyState = 3; this.emit('close'); }
    terminate() { this.close(); }
    ping() {}
    pause() {}
    resume() {}
  }
  const route = (conn, packet) => conn.route_packet(new WispBuffer(new Uint8Array(packet)));

  it('SEC-T6m2: empty DATA is invalid, and gone-stream packets are exempt only against teardown credits', async () => {
    const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
    try {
      resetMetrics();
      // Empty DATA: for a stream that never existed and (by the
      // same rule) a live one; a real client never sends it.
      route(conn, wispPacket(WISP.DATA, 1, Buffer.alloc(0)));
      route(conn, wispPacket(WISP.DATA, 999, Buffer.alloc(0)));
      assert.equal(metricsSnapshot().invalid_packet, 2, 'each empty DATA counts as invalid');

      // No server-initiated close, no credits: a gone-stream
      // packet out of nowhere is invalid at once. The exemption
      // is credited per close, not a connection-wide allowance.
      resetMetrics();
      route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      assert.equal(metricsSnapshot().invalid_packet, 1, 'no close announced, no teardown credit');

      // One announced close credits one CONTINUE window of
      // teardown traffic crossing it.
      resetMetrics();
      await conn.send_close_packet(999, 0x02);
      for (let i = 0; i < wispOptions.send_buffer_size; i++) {
        route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'gone-stream DATA within the credited window is teardown, not invalid');
      // Past the credits, DATA and CLOSE alike count as invalid:
      // the exemption is not an unlimited flood channel.
      for (let i = 0; i < 5; i++) route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      for (let i = 0; i < 5; i++) route(conn, wispPacket(WISP.CLOSE, 999, Buffer.from([0x02])));
      assert.equal(metricsSnapshot().invalid_packet, 10, 'gone-stream packets past the credits count');

      // Credits expire with the window: an aged grant no longer
      // exempts anything.
      resetMetrics();
      await conn.send_close_packet(998, 0x02);
      conn.teardown_credits.batches = conn.teardown_credits.batches.map(([t, c]) => [t - 61_000, c]);
      route(conn, wispPacket(WISP.DATA, 998, Buffer.from('late')));
      assert.equal(metricsSnapshot().invalid_packet, 1, 'expired credits exempt nothing');
    } finally {
      resetMetrics();
      await conn.cleanup();
    }
  });

  it('SEC-T6m3: a many-stream teardown does not drop the connection', async () => {
    // A page teardown: the server closes every stream the
    // connection may hold at once, and each stream's in-flight
    // window crosses its close. That is stream_limit_total
    // windows of legitimate teardown traffic - a per-connection
    // allowance of one window counted it as invalid and dropped
    // the connection for closing a page.
    const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
    try {
      resetMetrics();
      for (let id = 1; id <= wispOptions.stream_limit_total; id++) {
        await conn.send_close_packet(id, 0x02);
      }
      // The cap is the same product: further announced closes
      // grant nothing while the credits are unspent, so the
      // exemption stays bounded however closes are announced.
      for (let i = 0; i < wispOptions.send_buffer_size; i++) {
        await conn.send_close_packet(1000 + i, 0x02);
      }
      const teardownPackets = wispOptions.stream_limit_total * wispOptions.send_buffer_size;
      for (let i = 0; i < teardownPackets; i++) {
        route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'every credited teardown packet is exempt');
      assert.equal(metricsSnapshot().wisp_invalid_close, undefined, 'the connection survives its teardown');
      route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      assert.equal(metricsSnapshot().invalid_packet, 1,
        'past the credited cap, gone-stream packets count again');
    } finally {
      resetMetrics();
      await conn.cleanup();
    }
  });

  it('SEC-T6m3b: refused CONNECTs cannot mint teardown credits without bound', async () => {
    // A blocked destination counts as nothing invalid
    // (SEC-T6n2b), but each refusal used to grant a
    // full CONTINUE window of teardown credits: a few hundred
    // blocked CONNECTs filled the credit cap, and thousands of
    // gone-stream packets then counted as nothing, replenished
    // the same way. Refused CONNECTs now mint credits only up
    // to a separate ration per window (eight windows), counted
    // by total granted, so consuming them does not reopen it.
    const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
    try {
      resetMetrics();
      for (let id = 1; id <= 300; id++) route(conn, connectPacket(id, '127.0.0.1', 25));
      const ration = 8 * wispOptions.send_buffer_size;
      assert.equal(conn.teardown_credits.total, ration,
        '300 blocked CONNECTs mint only the refused-CONNECT ration');
      assert.ok(conn.teardown_credits.batches.length <= 2,
        'credits are held as expiry batches, not one entry per credit');
      for (let i = 0; i < ration; i++) {
        route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'gone-stream packets inside the ration are teardown');
      for (let i = 0; i < 10; i++) {
        route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, 10,
        'past the ration they count again');
      // Asking again does not replenish within the window.
      for (let id = 301; id <= 600; id++) route(conn, connectPacket(id, '127.0.0.1', 25));
      assert.equal(conn.teardown_credits.total, 0, 'the ration is spent for the window');
      route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      assert.equal(metricsSnapshot().invalid_packet, 11);
      // A close of a stream that existed is not rationed: it
      // grants its window as before.
      await conn.send_close_packet(999, 0x02);
      for (let i = 0; i < wispOptions.send_buffer_size; i++) {
        route(conn, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, 11,
        'a real close still credits its teardown window');
    } finally {
      resetMetrics();
      await conn.cleanup();
    }
  });

  it('SEC-T6m3d: a stream closed before it opened mints only the refused ration', async () => {
    // The ration above covered CONNECTs refused before a
    // stream existed. A stream admitted and then closed
    // before its destination connection opened is the same
    // refusal one step later: 127.0.0.1:443 from a
    // connection with no destination policy passes validation
    // (443 is no blocked port), is looked up, and is then
    // refused HostBlocked; a connect that fails is closed
    // ConnRefused. Each such close used to grant a full
    // CONTINUE window outside the ration, so a few hundred of
    // them filled the credit cap exactly as blocked CONNECTs
    // did. Only an opened stream's close is unrationed.
    const ration = 8 * wispOptions.send_buffer_size;
    // Batches stay inside the per-host stream limit (32), so
    // every stream is admitted and reaches the lookup/connect
    // refusal under test, never the limit refusal.
    const refuse320 = async (conn, port) => {
      for (let batch = 0; batch < 10; batch++) {
        for (let i = 1; i <= 32; i++) {
          route(conn, connectPacket(batch * 32 + i, '127.0.0.1', port));
        }
        for (let waited = 0; conn.streams.size > 0; waited++) {
          assert.ok(waited < 1000, 'the refused streams all close');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
    };
    try {
      resetMetrics();
      const blocked = new ServerConnection(new FakeWs(), { wisp_version: 1 });
      await refuse320(blocked, 443);
      assert.equal(metricsSnapshot().stream_refused_destination, 320,
        'every stream was refused after lookup, none at a limit');
      assert.equal(blocked.teardown_credits.total, ration,
        '320 never-opened HostBlocked closes mint only the ration');
      for (let i = 0; i < ration; i++) {
        route(blocked, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'gone-stream packets inside the ration are teardown');
      for (let i = 0; i < 10; i++) {
        route(blocked, wispPacket(WISP.DATA, 999, Buffer.from('late')));
      }
      assert.equal(metricsSnapshot().invalid_packet, 10,
        'past the ration they count again');
      await blocked.cleanup();

      // The connect-failure form: local targets allowed, a
      // port nothing listens on, so each admitted stream fails
      // to connect and is closed ConnRefused, still unopened.
      const probe = net.createServer();
      const closedPort = await listenLoopback(probe);
      await new Promise((resolve) => probe.close(resolve));
      resetMetrics();
      const failed = new ServerConnection(new FakeWs(), {
        wisp_version: 1, allowLocalTargets: true,
      });
      await refuse320(failed, closedPort);
      assert.equal(metricsSnapshot().stream_failed, 320,
        'every stream failed to connect');
      assert.equal(failed.teardown_credits.total, ration,
        '320 never-opened ConnRefused closes mint only the ration');
      await failed.cleanup();
    } finally {
      resetMetrics();
    }
  });

  it('SEC-T6m3c: text frames after the close count as nothing', async () => {
    // A text frame on a live connection is an invalid packet;
    // frames racing the close are nobody's traffic and must not
    // keep inflating the invalid count (the count that drops a
    // live connection) without bound after it.
    const fake = new FakeWs();
    const conn = new ServerConnection(fake, { wisp_version: 1 });
    try {
      resetMetrics();
      fake.emit('message', Buffer.from('hello'), false);
      assert.equal(metricsSnapshot().invalid_packet, 1, 'a text frame counts while live');
      conn.ws.close();
      for (let i = 0; i < 100; i++) fake.emit('message', Buffer.from('hello'), false);
      assert.equal(metricsSnapshot().invalid_packet, 1,
        'text frames after the close count as nothing');
    } finally {
      resetMetrics();
      await conn.cleanup();
    }
  });

  it('SEC-T6m4: reusing a client-closed draining stream id is refused with a CLOSE, not counted invalid', async () => {
    // The client closed stream 1 with DATA still queued, so the
    // stream stays registered while the queue drains to the
    // destination - a hold the client cannot see. A CONNECT
    // reusing the id used to be a silent invalid packet: the id
    // blackholed, and repeating the cycle dropped the connection
    // at the invalid cap. It is now refused with a ConnThrottled
    // CLOSE the client can act on, counts nothing invalid however
    // often it repeats, and leaves the draining stream untouched.
    // A duplicate CONNECT for a stream the client has not closed
    // stays a silent invalid packet: a CLOSE for that id would
    // read as the live stream ending.
    class CapturingWs extends FakeWs {
      constructor() { super(); this.sent = []; }
      send(data, cb) { this.sent.push(Buffer.from(data)); if (cb) cb(); }
    }
    const socket = () => ({
      budget_pause_active: null,
      on_queue_bytes: null,
      close() {},
      has_budget_paused: () => false,
      budget_cleared: () => {},
    });
    const fake = new CapturingWs();
    const conn = new ServerConnection(fake, { wisp_version: 1 });
    try {
      resetMetrics();
      const stream = new ServerStream(conn, 1, 'example.com', socket());
      stream.opened = true;
      conn.streams.set(1, stream);
      stream.put_data(Buffer.from('tail'));
      route(conn, wispPacket(WISP.CLOSE, 1, Buffer.from([0x02])));
      assert.equal(stream.client_closed, true);
      assert.equal(conn.streams.get(1), stream, 'the drain holds the stream and its id');
      assert.equal(fake.sent.length, 0, 'the client CLOSE is not announced back');

      for (let i = 0; i < 60; i++) route(conn, connectPacket(1, 'example.com', 443));
      assert.equal(fake.sent.length, 60, 'every reuse CONNECT is answered');
      for (const packet of fake.sent) {
        assert.equal(packet[0], WISP.CLOSE, 'the answer is a CLOSE packet');
        assert.equal(packet.readUInt32LE(1), 1, 'for the reused id');
        assert.equal(packet[5], WISP.CONN_THROTTLED, 'refused as throttled, retryable');
      }
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'reuse during the drain counts nothing invalid, past the invalid cap');
      assert.equal(fake.readyState, 1, 'and the connection is not dropped');
      assert.equal(conn.streams.get(1), stream, 'the draining stream is untouched');
      assert.equal(stream.send_buffer.size, 1, 'its queued tail still drains');
      assert.equal(conn.teardown_credits.total, 8 * wispOptions.send_buffer_size,
        'the refusals mint teardown credits only up to the refused-CONNECT ration');

      // DATA for the id is still the old stream's: after the
      // client's own CLOSE it counts, refusal or not.
      route(conn, wispPacket(WISP.DATA, 1, Buffer.from('late')));
      assert.equal(metricsSnapshot().invalid_packet, 1,
        'DATA after the client CLOSE still counts');

      const live = new ServerStream(conn, 2, 'example.com', socket());
      live.opened = true;
      conn.streams.set(2, live);
      route(conn, connectPacket(2, 'example.com', 443));
      assert.equal(metricsSnapshot().invalid_packet, 2,
        'a duplicate CONNECT for a live stream counts invalid');
      assert.equal(fake.sent.length, 60, 'and draws no CLOSE that would end it');
    } finally {
      resetMetrics();
      await conn.cleanup();
    }
  });

  it('SEC-T6m5: the CONTINUE window counts packets and the send queue counts bytes, and the byte cap wins', async () => {
    // The advertised window is send_buffer_size packets. A full
    // window of 64 KiB packets - the bundled client's largest -
    // fills the 8 MiB per-stream send queue exactly and is not
    // throttled. Larger packets toward a destination that is not
    // draining (no ws_to_tcp task runs here, so nothing leaves
    // the queue) cross the byte cap inside the window and are
    // closed ConnThrottled: the deliberate trade-off spelled out
    // at SEND_QUEUE_LIMIT_BYTES in connection.js, pinned here so
    // the window and the cap cannot drift apart silently.
    class CapturingWs extends FakeWs {
      constructor() { super(); this.sent = []; }
      send(data, cb) { this.sent.push(Buffer.from(data)); if (cb) cb(); }
    }
    const socket = () => ({
      budget_pause_active: null,
      on_queue_bytes: null,
      close() {},
      has_budget_paused: () => false,
      budget_cleared: () => {},
    });
    resetMetrics();
    const fake = new CapturingWs();
    const conn = new ServerConnection(fake, { wisp_version: 1 });
    try {
      await conn.setup();
      const initial = fake.sent[0];
      assert.equal(initial[0], WISP.CONTINUE, 'setup advertises the send window');
      assert.equal(initial.readUInt32LE(1), 0, 'on stream 0');
      assert.equal(initial.readUInt32LE(5), wispOptions.send_buffer_size,
        'the window is send_buffer_size packets');
      const stream = new ServerStream(conn, 1, 'example.com', socket());
      conn.streams.set(1, stream);
      const packet64k = Buffer.alloc(64 * 1024, 0x61);
      for (let i = 0; i < wispOptions.send_buffer_size; i++) stream.put_data(packet64k);
      assert.equal(stream.closed, false, 'a full window of 64 KiB packets is not throttled');
      assert.equal(stream.send_buffer.bytes, 8 * 1024 * 1024,
        'and fills the send queue exactly');
      assert.equal(metricsSnapshot().stream_throttled_close, undefined);
    } finally {
      await conn.cleanup();
    }

    const fake2 = new CapturingWs();
    const conn2 = new ServerConnection(fake2, { wisp_version: 1 });
    try {
      const stream = new ServerStream(conn2, 1, 'example.com', socket());
      conn2.streams.set(1, stream);
      const packet1m = Buffer.alloc(1024 * 1024, 0x62);
      for (let i = 0; i < 8; i++) stream.put_data(packet1m);
      assert.equal(stream.closed, false, 'eight 1 MiB packets fill the queue exactly');
      stream.put_data(packet1m);
      assert.equal(stream.closed, true,
        'the ninth is throttled, far inside the 128-packet window');
      assert.equal(metricsSnapshot().stream_throttled_close, 1,
        'and the throttled close is counted');
      const close = fake2.sent.at(-1);
      assert.equal(close[0], WISP.CLOSE, 'the client is told with a CLOSE packet');
      assert.equal(close[5], WISP.CONN_THROTTLED, 'as ConnThrottled');
    } finally {
      resetMetrics();
      await conn2.cleanup();
    }
  });

  it('SEC-T6t: the v2 handshake requires an Info packet naming major version 2', async () => {
    resetMetrics();
    const infoPacket = (major) => Buffer.from([0x05, 0, 0, 0, 0, major, 0]);
    for (const major of [1, 3]) {
      const fake = new FakeWs();
      const conn = new ServerConnection(fake, { wisp_version: 2 });
      const setup = conn.setup();
      fake.emit('message', infoPacket(major), true);
      await assert.rejects(setup, HandshakeError, `major version ${major} is not a v2 handshake`);
      await conn.cleanup();
    }
    assert.equal(metricsSnapshot().wisp_handshake_failed, 2,
      'each failed v2 handshake is counted');
    const fake = new FakeWs();
    const conn = new ServerConnection(fake, { wisp_version: 2 });
    try {
      const setup = conn.setup();
      fake.emit('message', infoPacket(2), true);
      await setup;
    } finally {
      await conn.cleanup();
    }
    // The minor version and the extension list are not
    // interpreted (connection.js setup_wisp_v2): the server
    // offered no extensions, so none are granted whatever the
    // client lists, and a higher minor version or garbage
    // extension bytes still complete a plain v2 handshake.
    const fakeMinor = new FakeWs();
    const connMinor = new ServerConnection(fakeMinor, { wisp_version: 2 });
    try {
      const setup = connMinor.setup();
      fakeMinor.emit('message', Buffer.from([0x05, 0, 0, 0, 0, 2, 255, 0xff, 0x00, 0x7f]), true);
      await setup;
    } finally {
      await connMinor.cleanup();
    }
    assert.equal(metricsSnapshot().wisp_handshake_failed, 2,
      'a higher minor version and uninterpreted extension bytes complete the handshake');
    // The Info packet is connection-level: one naming a stream
    // is not a handshake, even with the right major version.
    const streamInfo = Buffer.from([0x05, 1, 0, 0, 0, 2, 0]);
    const fake2 = new FakeWs();
    const conn2 = new ServerConnection(fake2, { wisp_version: 2 });
    const setup2 = conn2.setup();
    fake2.emit('message', streamInfo, true);
    await assert.rejects(setup2, HandshakeError, 'Info with a stream ID is refused');
    await conn2.cleanup();
    assert.equal(metricsSnapshot().wisp_handshake_failed, 3,
      'the successful handshake in between counted nothing');
    // A handshake this server ends - shutdown's 1001 during it -
    // did not complete either, and counts the same: the counter
    // is not a claim about whose doing the ending was.
    const fake3 = new FakeWs();
    const conn3 = new ServerConnection(fake3, { wisp_version: 2 });
    const setup3 = conn3.setup();
    conn3.shutdown();
    await assert.rejects(setup3, HandshakeError, 'shutdown during the handshake');
    await conn3.cleanup();
    assert.equal(metricsSnapshot().wisp_handshake_failed, 4,
      'a server-ended handshake counts as not completed');
    assert.deepEqual(fake3.closeCodes, [1001],
      'shutdown\'s 1001 is not overwritten by the handshake failure close');
    // A text frame during the handshake fails it: the protocol
    // is binary, and a valid Info packet after it does not
    // complete a handshake the text frame already broke. It
    // counts as the invalid packet it is and as a failed
    // handshake, and the disconnect is 1002 protocol error,
    // not a normal closure.
    const fake4 = new FakeWs();
    const conn4 = new ServerConnection(fake4, { wisp_version: 2 });
    const setup4 = conn4.setup();
    fake4.emit('message', Buffer.from('hello'), false);
    fake4.emit('message', infoPacket(2), true);
    await assert.rejects(setup4, HandshakeError, 'a text frame during the handshake');
    await conn4.cleanup();
    assert.equal(metricsSnapshot().wisp_handshake_failed, 5,
      'the text-frame handshake counts as failed');
    assert.equal(metricsSnapshot().invalid_packet, 1,
      'the text frame counts as an invalid packet too');
    assert.deepEqual(fake4.closeCodes, [1002],
      'a failed handshake disconnects with 1002');
    // A malformed-Info failure disconnects the same way.
    const fake5 = new FakeWs();
    const conn5 = new ServerConnection(fake5, { wisp_version: 2 });
    const setup5 = conn5.setup();
    fake5.emit('message', infoPacket(3), true);
    await assert.rejects(setup5, HandshakeError, 'major version 3 is not a v2 handshake');
    await conn5.cleanup();
    assert.deepEqual(fake5.closeCodes, [1002],
      'a malformed handshake disconnects with 1002');
    resetMetrics();
  });

  it('SEC-T6t2: a text frame in the Info flush is judged by arrival order, not coalescing', async () => {
    // The frame events of one flush run synchronously while
    // recv() resolves in a microtask, so a text frame emitted
    // right after the Info packet must not win the handshake
    // race: it arrived after the handshake packet and is the
    // ordinary invalid packet a later flush would make it.
    // Emitted before the Info packet, the same text frame
    // fails the handshake (SEC-T6t). The outcome follows the
    // arrival order either way, not how TCP coalesced them.
    const infoPacket = Buffer.from([0x05, 0, 0, 0, 0, 2, 0]);
    resetMetrics();
    const fake = new FakeWs();
    const conn = new ServerConnection(fake, { wisp_version: 2 });
    try {
      const setup = conn.setup();
      fake.emit('message', infoPacket, true);
      fake.emit('message', Buffer.from('hello'), false);
      await setup;
      assert.equal(metricsSnapshot().invalid_packet, 1,
        'Info then text in one flush: the text frame counts as invalid');
      assert.equal(metricsSnapshot().wisp_handshake_failed, undefined,
        'and the handshake it followed still completes');
      assert.deepEqual(fake.closeCodes, [], 'the connection is maintained');
    } finally {
      await conn.cleanup();
    }
    resetMetrics();
    const fake2 = new FakeWs();
    const conn2 = new ServerConnection(fake2, { wisp_version: 2 });
    try {
      const setup2 = conn2.setup();
      fake2.emit('message', Buffer.from('hello'), false);
      fake2.emit('message', infoPacket, true);
      await assert.rejects(setup2, HandshakeError,
        'text then Info in one flush fails the handshake');
      assert.equal(metricsSnapshot().invalid_packet, 1,
        'the text frame counts as invalid');
      assert.equal(metricsSnapshot().wisp_handshake_failed, 1,
        'and as a failed handshake');
      assert.deepEqual(fake2.closeCodes, [1002],
        'the failed handshake disconnects with 1002');
    } finally {
      await conn2.cleanup();
    }
    resetMetrics();
    const fake3 = new FakeWs();
    const conn3 = new ServerConnection(fake3, { wisp_version: 2 });
    try {
      const setup3 = conn3.setup();
      fake3.emit('message', infoPacket, true);
      await setup3;
      assert.equal(metricsSnapshot().invalid_packet, undefined,
        'Info alone counts nothing invalid');
      assert.equal(metricsSnapshot().wisp_handshake_failed, undefined,
        'and completes the handshake');
      assert.deepEqual(fake3.closeCodes, [], 'the connection is maintained');
    } finally {
      resetMetrics();
      await conn3.cleanup();
    }
  });

  it('SEC-T6v: a server-initiated close terminates a peer that never answers it', async () => {
    // The peer never answers the close frame (readyState stays
    // CLOSING, no close event): without a grace terminate the
    // connection slot is held until the ws library's 30-second
    // close timeout. A failed handshake's 1002 gets the same grace
    // as every other server-initiated close (the wrapper's, in
    // websocket.js), and a cleanup close after the peer already
    // closed sends no frame and arms nothing.
    class SilentWs extends EventEmitter {
      constructor() {
        super();
        this.OPEN = 1;
        this.readyState = 1;
        this.closeCodes = [];
        this.terminations = 0;
      }
      send(data, cb) { if (cb) cb(); }
      close(code) { this.closeCodes.push(code); this.readyState = 2; }
      terminate() { this.terminations += 1; this.readyState = 3; this.emit('close'); }
      ping() {}
      pause() {}
      resume() {}
    }
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const fake = new SilentWs();
      const conn = new ServerConnection(fake, { wisp_version: 2 });
      const setup = conn.setup();
      fake.emit('message', Buffer.from([0x05, 0, 0, 0, 0, 3, 0]), true);
      await assert.rejects(setup, HandshakeError, 'major version 3 is not a v2 handshake');
      assert.deepEqual(fake.closeCodes, [1002], 'the failed handshake closes 1002');
      assert.equal(fake.terminations, 0, 'the peer gets its grace first');
      mock.timers.tick(4999);
      assert.equal(fake.terminations, 0, 'still inside the grace period');
      mock.timers.tick(1);
      assert.equal(fake.terminations, 1, 'unanswered at the grace deadline: terminated');
      await conn.cleanup();

      // The idle close shape, through the wrapper directly.
      const idleFake = new SilentWs();
      const idle = new AsyncWebSocket(idleFake);
      idle.close(1001, 'idle timeout');
      mock.timers.tick(5000);
      assert.equal(idleFake.terminations, 1, 'an unanswered idle close terminates the same way');

      // Already closed by the peer: no frame, no grace timer.
      const goneFake = new SilentWs();
      goneFake.readyState = 3;
      const gone = new AsyncWebSocket(goneFake);
      gone.close();
      mock.timers.tick(10000);
      assert.deepEqual(goneFake.closeCodes, [], 'no close frame to a closed socket');
      assert.equal(goneFake.terminations, 0, 'and no grace terminate armed');
    } finally {
      mock.timers.reset();
    }
  });

  it('SEC-T6u: byte counters count delivered bytes only, in both directions', async () => {
    const stubSocket = ({ recvData = null, sendResult = true } = {}) => {
      let recvCalls = 0;
      return {
        budget_pause_active: null,
        on_queue_bytes: null,
        acquire_attempt: null,
        release_attempt: null,
        async recv() {
          recvCalls += 1;
          return recvCalls === 1 ? recvData : null;
        },
        async send() { return sendResult; },
        end() {},
        close() {},
        has_budget_paused: () => false,
        budget_cleared: () => {},
      };
    };
    try {
      // Toward the client, delivered: counted.
      resetMetrics();
      {
        const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
        const stream = new ServerStream(conn, 1, 'example.com', stubSocket({ recvData: Buffer.alloc(100) }));
        conn.streams.set(1, stream);
        await stream.tcp_to_ws();
        assert.equal(metricsSnapshot().bytes_to_client, 100);
        await conn.cleanup();
      }
      // Toward the client, dropped because the stream closed
      // before handover: not counted.
      resetMetrics();
      {
        const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
        const stream = new ServerStream(conn, 1, 'example.com', stubSocket({ recvData: Buffer.alloc(100) }));
        conn.streams.set(1, stream);
        stream.closed = true;
        await stream.tcp_to_ws();
        assert.equal(metricsSnapshot().bytes_to_client, undefined,
          'a DATA frame dropped at handover was not delivered');
        await conn.cleanup();
      }
      // Toward the client, handed over but not yet flushed:
      // not counted until the send callback reports success,
      // the same definition as bytes_from_client below. A
      // callback reporting an error never counts.
      for (const [flushError, expected] of [[null, 100], [new Error('send failed'), undefined]]) {
        resetMetrics();
        class DeferredWs extends FakeWs {
          constructor() { super(); this.callbacks = []; }
          send(data, cb) { this.callbacks.push(cb); }
          flush() { for (const cb of this.callbacks.splice(0)) cb(flushError); }
        }
        const fake = new DeferredWs();
        const conn = new ServerConnection(fake, { wisp_version: 1 });
        const stream = new ServerStream(conn, 1, 'example.com', stubSocket({ recvData: Buffer.alloc(100) }));
        conn.streams.set(1, stream);
        await stream.tcp_to_ws();
        assert.equal(metricsSnapshot().bytes_to_client, undefined,
          'handover alone is not delivery');
        fake.flush();
        assert.equal(metricsSnapshot().bytes_to_client, expected,
          `send callback ${flushError ? 'reporting an error' : 'reporting success'}`);
        await conn.cleanup();
      }
      // From the client, flushed to the destination: counted.
      // Handed to a dead destination socket: not counted.
      for (const [sendResult, expected] of [[true, 50], [false, undefined]]) {
        resetMetrics();
        const conn = new ServerConnection(new FakeWs(), { wisp_version: 1 });
        const stream = new ServerStream(conn, 1, 'example.com', stubSocket({ sendResult }));
        conn.streams.set(1, stream);
        stream.send_buffer.put(Buffer.alloc(50));
        stream.send_buffer.close();
        await stream.ws_to_tcp();
        assert.equal(metricsSnapshot().bytes_from_client, expected,
          `destination send resolving ${sendResult}`);
        await conn.cleanup();
      }
    } finally {
      resetMetrics();
    }
  });
});
