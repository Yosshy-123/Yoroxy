/*
 * Resource budgets at the Wisp gateway's edge: resolver slots are
 * capped per client, simultaneous connection attempts spend the
 * connecting budget, a forwarded-for entry that is not an address
 * never becomes a client identity, and the anycast ranges stay
 * refused by the destination allow-list.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { covers } from '../../support/traceability.mjs';
import { LookupSlotPool, NodeTCPSocket } from '../../../src/server/wisp/server/net.js';
import { is_ip_blocked } from '../../../src/server/wisp/server/filter.js';
import { clientIp, clientKey } from '../../../src/server/request-guard.js';
import { normalizeIp } from '../../../src/server/ip-address.js';

describe('server: DNS lookup slots', () => {
  it('SEC-T6o: one client cannot hold every resolver slot or fill the wait queue', async () => {
    covers('SEC-T6o', ['SECURITY-WISP-GUARD']);
    const pool = new LookupSlotPool({
      max_concurrent: 6,
      max_per_client: 3,
      max_waiters: 256,
      max_waiters_per_client: 32,
    });
    // Client A takes its cap; its fourth lookup waits even though
    // slots are free overall.
    for (let i = 0; i < 3; i += 1) assert.equal(await pool.acquire('a', 1000), true);
    let aFourth = null;
    const aFourthPromise = pool.acquire('a', 1000).then((granted) => { aFourth = granted; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(aFourth, null, 'the fourth lookup of one client waits at its cap');
    // Client B still gets the remaining slots.
    for (let i = 0; i < 3; i += 1) assert.equal(await pool.acquire('b', 1000), true);
    assert.equal(pool.running, 6);
    // A release grants the waiter whose client is back under its cap.
    pool.release('a');
    await aFourthPromise;
    assert.equal(aFourth, true);
    assert.equal(pool.running, 6);

    // The wait queue is capped per client as well as overall.
    const small = new LookupSlotPool({
      max_concurrent: 1,
      max_per_client: 1,
      max_waiters: 10,
      max_waiters_per_client: 2,
    });
    assert.equal(await small.acquire('a', 1000), true);
    const queued = [small.acquire('a', 1000), small.acquire('a', 1000)];
    assert.equal(await small.acquire('a', 1000), false, 'a third waiter for one client is refused');
    // Another client may still queue, and is granted in arrival
    // order once slots free up.
    const bQueued = small.acquire('b', 1000);
    small.release('a');
    assert.equal(await queued[0], true);
    small.release('a');
    assert.equal(await queued[1], true);
    small.release('a');
    assert.equal(await bQueued, true);
    small.release('b');
    assert.equal(small.running, 0);
  });
});

describe('server: connecting budget', () => {
  async function listen() {
    const server = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.end('hi');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, port: server.address().port };
  }

  it('SEC-T6p: attempts beyond the first spend connecting-budget units', async () => {
    covers('SEC-T6p', ['SECURITY-WISP-GUARD']);
    const { server, port } = await listen();
    try {
      // Budget exhausted: the second address is never attempted,
      // even though it would have connected.
      let acquireCalls = 0;
      const refused = new NodeTCPSocket(port);
      refused.acquire_attempt = () => { acquireCalls += 1; return false; };
      refused.release_attempt = () => {};
      // The first attempt dials the same port on 127.0.0.2, where
      // nothing listens, and is refused at once; the budget then
      // refuses the second attempt, so the connect fails.
      await assert.rejects(refused.connect(['127.0.0.2', '127.0.0.1']));
      assert.equal(acquireCalls, 1, 'the extra attempt asked the budget once');
      refused.close();

      // Budget available: the second attempt runs, wins, and its
      // unit is returned when the connecting phase ends.
      let acquired = 0;
      let released = 0;
      const socket = new NodeTCPSocket(port);
      socket.acquire_attempt = () => { acquired += 1; return true; };
      socket.release_attempt = () => { released += 1; };
      // 127.0.0.2:<port> is refused (nothing listens there), then
      // 127.0.0.1:<port> connects.
      await socket.connect(['127.0.0.2', '127.0.0.1']);
      assert.equal(acquired, 1);
      assert.equal(released, 1, 'the winning extra attempt returns its unit');
      socket.close();
      assert.equal(released, 1, 'closing does not return the unit twice');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('server: client identity', () => {
  it('SEC-T6q: a forwarded-for entry that is not an address keys by the socket address', () => {
    covers('SEC-T6q', ['SECURITY-WISP-GUARD']);
    const req = (forwarded) => ({
      socket: { remoteAddress: '203.0.113.7' },
      headers: { 'x-forwarded-for': forwarded },
    });
    assert.equal(clientIp(req('198.51.100.9'), 1), '198.51.100.9', 'an address entry is believed');
    assert.equal(clientIp(req('[2001:db8::1]'), 1), '[2001:db8::1]', 'a bracketed IPv6 entry is an address');
    for (const garbage of ['unknown', 'a'.repeat(500), 'not an ip', 'example.com', '1.2.3.4:5678']) {
      assert.equal(
        clientKey(req(garbage), 1),
        '203.0.113.7',
        `garbage entry ${JSON.stringify(garbage.slice(0, 20))} falls back to the socket address`
      );
    }
    assert.equal(normalizeIp('not an ip'), 'unknown', 'unparseable text is never its own key');
    assert.equal(normalizeIp('[2001:db8:1:2::1]'), normalizeIp('2001:db8:1:2:aaaa::1'));
    assert.equal(normalizeIp('fe80::1%eth0'), normalizeIp('fe80::1'), 'a zone id is not part of the identity');
  });
});

describe('server: destination allow-list', () => {
  it('SEC-T6r: the anycast ranges are refused for everyone', () => {
    covers('SEC-T6r', ['SECURITY-WISP-GUARD', 'SECURITY-SSRF-ALLOWLIST']);
    // Globally routable, but classified separately by ipaddr.js and
    // not web destinations: no exception from the allow-list, with
    // or without local permission.
    for (const address of [
      '192.31.196.1', // as112
      '192.175.48.1', // as112
      '192.52.193.1', // amt
      '2001:3::1', // amt
      '2001:4:112::1', // as112v6
    ]) {
      assert.equal(is_ip_blocked(address, false), true, address);
      assert.equal(is_ip_blocked(address, true), true, `${address} even with local permission`);
    }
    assert.equal(is_ip_blocked('8.8.8.8', false), false, 'ordinary unicast stays reachable');
  });
});
