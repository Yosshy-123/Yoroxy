/*
 * Operator configuration: the environment variables of config.js,
 * the destination classes and port/CIDR rules they drive, the byte
 * rate, the static request rate, and the metrics counters.
 *
 *   SRV-T13 readConfig: defaults, every variable, invalid values
 *   SRV-T8  destination filter: classes, metadata, CIDR, ports
 *   SRV-T9  byte-rate limiter and metrics counters
 *   SRV-T10 static requests are rate-limited per client
 *   SRV-T11 ALLOWED_ORIGINS admits an embedding origin's upgrade
 *   SRV-T12 the byte rate caps a real transfer
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { covers } from '../../support/traceability.mjs';
import { WISP, PacketCollector, connectPacket, wispAttempt, closeWs } from '../../support/wisp-client.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { readConfig } from '../../../src/server/config.js';
import { createByteRateLimiter } from '../../../src/server/rate-limit.js';
import { count, metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';
import {
  check_stream_request,
  is_ip_blocked,
  is_metadata_address,
} from '../../../src/server/wisp/server/filter.js';
import { parseCidr } from '../../../src/server/ip-address.js';

describe('server: operator configuration', () => {
  it('SRV-T13: readConfig parses every variable and refuses invalid values', () => {
    covers('SRV-T13', ['SERVER-CREATE']);
    const defaults = readConfig({});
    assert.equal(defaults.port, 8080);
    assert.equal(defaults.trustedProxy, 0);
    assert.equal(defaults.trustedProxySources, null);
    assert.equal(defaults.limits.maxWispConnectionsPerClient, 32);
    assert.equal(defaults.limits.maxWispConnectionsTotal, 512);
    assert.equal(defaults.clientBytesPerSecond, 100 * 1024 * 1024);
    assert.equal(defaults.allowedOrigins, null);
    assert.equal(defaults.destinationCidrs, null);
    assert.deepEqual(defaults.destinationAccess, { private: false, linkLocal: false, loopback: false });
    assert.deepEqual(defaults.destinationPorts, { allowed: null, blocked: null });
    assert.equal(defaults.metricsLogIntervalSeconds, 0);

    const config = readConfig({
      TRUSTED_PROXY: '1',
      TRUSTED_PROXY_SOURCES: '10.0.0.0/8, 2001:db8::/32',
      LIMIT_PROFILE: 'small',
      MAX_WISP_CONNECTIONS_PER_CLIENT: '4',
      MAX_WISP_CONNECTIONS_TOTAL: '64',
      MAX_CLIENT_BYTES_PER_SECOND: '0',
      ALLOWED_ORIGINS: 'https://embed.example, http://localhost:3000',
      ALLOWED_DESTINATION_CIDRS: '203.0.113.0/24',
      ALLOW_PRIVATE_DESTINATIONS: '1',
      ALLOW_LINK_LOCAL_DESTINATIONS: '1',
      ALLOW_LOOPBACK_DESTINATIONS: '1',
      ALLOWED_DESTINATION_PORTS: '80,443',
      BLOCKED_DESTINATION_PORTS: '8080',
      METRICS_LOG_INTERVAL_SECONDS: '60',
    });
    assert.equal(config.trustedProxySources.length, 2);
    assert.equal(config.limits.maxWispConnectionsPerClient, 4, 'the override wins over the profile');
    assert.equal(config.limits.maxWispConnectionsTotal, 64);
    assert.equal(config.limits.streamLimitGlobal, 1024, 'the small profile scales the rest');
    assert.equal(config.clientBytesPerSecond, 0);
    assert.deepEqual(config.allowedOrigins, ['https://embed.example', 'http://localhost:3000']);
    assert.equal(config.destinationCidrs.length, 1);
    assert.deepEqual(config.destinationAccess, { private: true, linkLocal: true, loopback: true });
    assert.deepEqual(config.destinationPorts, { allowed: [80, 443], blocked: [8080] });
    assert.equal(config.metricsLogIntervalSeconds, 60);

    for (const env of [
      { TRUSTED_PROXY_SOURCES: '10.0.0.0/8' }, // no TRUSTED_PROXY
      { TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: 'not-a-cidr' },
      { LIMIT_PROFILE: 'huge' },
      { MAX_WISP_CONNECTIONS_PER_CLIENT: '0' },
      { MAX_WISP_CONNECTIONS_TOTAL: '999999' },
      { MAX_CLIENT_BYTES_PER_SECOND: '-1' },
      { ALLOWED_ORIGINS: 'https://embed.example/path' },
      { ALLOWED_ORIGINS: 'ftp://embed.example' },
      { ALLOWED_DESTINATION_CIDRS: '203.0.113.0/33' },
      { ALLOW_PRIVATE_DESTINATIONS: 'yes' },
      { ALLOWED_DESTINATION_PORTS: '80,,443' },
      { BLOCKED_DESTINATION_PORTS: '0' },
      { METRICS_LOG_INTERVAL_SECONDS: '86401' },
    ]) {
      assert.throws(() => readConfig(env), JSON.stringify(env));
    }
  });

  it('SRV-T8: destination classes are separate, metadata is always refused, CIDR and ports narrow', () => {
    covers('SRV-T8', ['SECURITY-SSRF-ALLOWLIST']);
    const none = { loopback: false, private: false, linkLocal: false, carrierGradeNat: false, ownAddress: false };
    assert.equal(is_ip_blocked('8.8.8.8', none), false, 'public unicast');
    assert.equal(is_ip_blocked('127.0.0.1', none), true);
    assert.equal(is_ip_blocked('127.0.0.1', { ...none, loopback: true }), false);
    assert.equal(is_ip_blocked('192.168.1.1', { ...none, loopback: true }), true,
      'loopback permission does not open the private network');
    assert.equal(is_ip_blocked('192.168.1.1', { ...none, private: true }), false);
    assert.equal(is_ip_blocked('169.254.1.1', { ...none, private: true }), true,
      'private permission does not open link-local');
    assert.equal(is_ip_blocked('169.254.1.1', { ...none, linkLocal: true }), false);
    assert.equal(is_ip_blocked('100.64.1.1', { ...none, private: true }), true,
      'carrier-grade NAT is its own class at the filter');
    assert.equal(is_ip_blocked('100.64.1.1', { ...none, carrierGradeNat: true }), false);

    // Metadata: refused under every policy, including allow-all and
    // a CIDR allow-list that contains the address.
    for (const address of ['169.254.169.254', '169.254.170.2', '100.100.100.200', 'fd00:ec2::254', '::ffff:169.254.169.254']) {
      assert.equal(is_metadata_address(address), true, address);
      assert.equal(is_ip_blocked(address, true), true, `${address} under allow-all`);
    }
    const metadataCidr = [parseCidr('169.254.0.0/16')];
    assert.equal(is_ip_blocked('169.254.169.254', true, metadataCidr), true);
    assert.equal(is_ip_blocked('169.254.1.1', true, metadataCidr), false);

    // A CIDR allow-list narrows public destinations too.
    const cidrs = [parseCidr('8.8.8.0/24')];
    assert.equal(is_ip_blocked('8.8.8.8', none, cidrs), false);
    assert.equal(is_ip_blocked('1.1.1.1', none, cidrs), true, 'outside the allow-list');

    // Ports: the built-in blocked set, the operator block list, and
    // an allow list that cannot unblock the built-in set.
    const tcp = 1;
    for (const port of [22, 23, 25, 53, 111, 135, 139, 161, 389, 445, 465, 587, 636, 2049, 2375, 3306, 3389, 5432, 5900, 6379, 9200, 11211, 27017]) {
      assert.notEqual(check_stream_request(tcp, 'example.com', port), 0, `port ${port} is blocked`);
    }
    for (const port of [80, 443, 8080, 8443]) {
      assert.equal(check_stream_request(tcp, 'example.com', port), 0, `port ${port} is open`);
    }
    assert.notEqual(check_stream_request(tcp, 'example.com', 8080, { allowed: null, blocked: [8080] }), 0);
    assert.equal(check_stream_request(tcp, 'example.com', 443, { allowed: [80, 443], blocked: null }), 0);
    assert.notEqual(check_stream_request(tcp, 'example.com', 8080, { allowed: [80, 443], blocked: null }), 0,
      'outside the allow list');
    assert.notEqual(check_stream_request(tcp, 'example.com', 22, { allowed: [22, 443], blocked: null }), 0,
      'the allow list cannot unblock a built-in blocked port');
  });

  it('SRV-T9: the byte rate charges both directions and metrics count without naming anyone', () => {
    covers('SRV-T9', ['SERVER-CREATE']);
    let now = 0;
    const limiter = createByteRateLimiter({
      bytesPerSecond: 1000, burstBytes: 2000, now: () => now,
    });
    assert.equal(limiter.waitMs('a', 2000), 0, 'the burst is free');
    assert.equal(limiter.waitMs('a', 1000), 1000, 'past the burst, bytes wait at the rate');
    assert.equal(limiter.waitMs('b', 2000), 0, 'another client has its own bucket');
    now = 2000;
    assert.equal(limiter.waitMs('a', 1000), 0, 'the bucket refills');
    limiter.dispose();
    assert.throws(() => createByteRateLimiter({ bytesPerSecond: 0 }));

    resetMetrics();
    count('wisp_upgrade_accepted');
    count('wisp_upgrade_accepted');
    count('http_response_2xx', 3);
    assert.deepEqual(metricsSnapshot(), { http_response_2xx: 3, wisp_upgrade_accepted: 2 });
    resetMetrics();
    assert.deepEqual(metricsSnapshot(), {});
  });

  it('SRV-T10: static requests are rate-limited per client', async () => {
    covers('SRV-T10', ['SECURITY-WISP-GUARD']);
    // Rate limiting on: the static bucket is a burst of 1,200, then
    // 200 per second. Unknown paths are charged like real ones, so
    // the limit is observable without serving megabytes.
    const app = createServer({});
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
    const get = () => new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/no-such-path', agent }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
    });
    try {
      let limited = 0;
      let served = 0;
      // Batches race the refill (200/s) far less than they spend.
      for (let batch = 0; batch < 40 && !limited; batch++) {
        const statuses = await Promise.all(Array.from({ length: 100 }, get));
        served += statuses.filter((s) => s === 404).length;
        limited += statuses.filter((s) => s === 429).length;
      }
      assert.ok(served >= 1000, `the burst is generous (served ${served})`);
      assert.ok(limited > 0, 'past the burst, static requests are refused with 429');
    } finally {
      agent.destroy();
      await app.close();
    }
  });

  it('SRV-T11: ALLOWED_ORIGINS admits an embedding origin, and only that origin', async () => {
    covers('SRV-T11', ['SECURITY-WISP-GUARD']);
    const app = createServer({
      allowedOrigins: ['https://embed.example'],
      testOnly: { disableRateLimit: true },
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    try {
      const embedded = await wispAttempt(port, {
        host: 'proxy.example.com',
        headers: { Origin: 'https://embed.example', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(embedded.status, 101, 'the allowed origin may open a connection');
      if (embedded.ws) await closeWs(embedded.ws);
      const stranger = await wispAttempt(port, {
        host: 'proxy.example.com',
        headers: { Origin: 'https://other.example', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(stranger.status, 403, 'another cross-site origin is refused');
      if (stranger.ws) await closeWs(stranger.ws);
    } finally {
      await app.close();
    }
  });
  it('SRV-T12: the byte rate caps a real transfer, pausing rather than dropping', async () => {
    covers('SRV-T12', ['SECURITY-WISP-GUARD']);
    const payload = Buffer.alloc(1024 * 1024, 'x');
    const target = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.end(payload);
    });
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
    // 256 KiB/s with a two-second burst: half the megabyte is free,
    // the rest takes about two seconds. Rate limiting stays on, or
    // the byte limiter is off with it.
    const app = createServer({
      clientBytesPerSecond: 256 * 1024,
      testOnly: { allowLocalTargets: true },
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    try {
      const attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101);
      const ws = attempt.ws;
      const packets = new PacketCollector(ws);
      try {
        const started = performance.now();
        ws.send(connectPacket(1, '127.0.0.1', target.address().port));
        await packets.waitFor((p) => p.type === WISP.CLOSE && p.streamId === 1, 30000);
        const elapsed = performance.now() - started;
        const received = packets.packets
          .filter((p) => p.type === WISP.DATA && p.streamId === 1)
          .reduce((sum, p) => sum + p.payload.length, 0);
        assert.equal(received, payload.length, 'every byte arrives');
        assert.ok(elapsed >= 1500, `the transfer is paced by the cap (${Math.round(elapsed)} ms)`);
      } finally {
        await closeWs(ws);
      }
    } finally {
      await app.close();
      await new Promise((resolve) => target.close(resolve));
    }
  });

});
