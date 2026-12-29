/*
 * Resource budgets at the Wisp gateway's edge: resolver slots are
 * capped per client, simultaneous connection attempts spend the
 * connecting budget, a forwarded-for entry that is not an address
 * never becomes a client identity, and the anycast ranges stay
 * refused by the destination allow-list.
 */
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { LookupSlotPool, NodeTCPSocket, evict_dns_cache, lookup_ip } from '../../../src/server/wisp/server/net.js';
import { is_ip_blocked } from '../../../src/server/wisp/server/filter.js';
import { clientIp, clientKey } from '../../../src/server/request-guard.js';
import { normalizeIp } from '../../../src/server/ip-address.js';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';

describe('server: DNS lookup slots', () => {
  it('SEC-T6o: one client cannot hold every resolver slot or fill the wait queue', async () => {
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
    return { server, port: await listenLoopback(server) };
  }

  it('SEC-T6p: simultaneous attempts beyond the first spend connecting-budget units; sequential ones do not', async () => {
    const { server, port } = await listen();
    try {
      // Sequential fallback spends nothing: the first attempt is
      // refused at once (nothing listens on 127.0.0.2:<port>), so
      // the second starts with no attempt in flight and holds no
      // extra socket. Even an exhausted budget cannot block it -
      // the stream's own unit already covers it.
      let acquireCalls = 0;
      const sequential = new NodeTCPSocket(port);
      sequential.acquire_attempt = () => { acquireCalls += 1; return false; };
      sequential.release_attempt = () => {};
      await sequential.connect(['127.0.0.2', '127.0.0.1']);
      assert.equal(acquireCalls, 0, 'a sequential attempt asks the budget for nothing');
      sequential.close();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // Simultaneous attempts are staged with fake attempts whose
    // promises settle by hand, so "still in flight when the
    // stagger fires" is exact, not a timing race against a real
    // blackholed address.
    function stagedSocket(acquire) {
      const socket = new NodeTCPSocket(80);
      const attempts = [];
      socket.acquire_attempt = acquire;
      let released = 0;
      socket.release_attempt = () => { released += 1; };
      socket.connect_one = (address) => {
        let settle;
        const attempt = {
          address,
          socket: { destroyed: false, destroy() { this.destroyed = true; } },
          data_queue: { discard() {} },
          budget_acquired: false,
          promise: new Promise((resolve, reject) => { settle = { resolve, reject }; }),
        };
        attempt.settle = settle;
        attempts.push(attempt);
        return attempt;
      };
      return { socket, attempts, released: () => released };
    }

    // Budget available: the staggered second attempt runs while
    // the first is still in flight, spends one unit, wins, and
    // returns the unit when the connecting phase ends.
    {
      let acquired = 0;
      const { socket, attempts, released } = stagedSocket(() => { acquired += 1; return true; });
      const connecting = socket.connect(['192.0.2.1', '192.0.2.2']);
      assert.equal(attempts.length, 1, 'the first attempt starts at once');
      assert.equal(acquired, 0, 'and spends no extra unit');
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(attempts.length, 2, 'the stagger starts the second attempt');
      assert.equal(acquired, 1, 'the simultaneous attempt spends one unit');
      attempts[1].settle.resolve();
      await connecting;
      assert.equal(released(), 1, 'the winning extra attempt returns its unit');
      socket.close();
      assert.equal(released(), 1, 'closing does not return the unit twice');
      attempts[0].settle.reject(new Error('late failure'));
    }

    // Budget exhausted at the stagger moment: the second
    // address is not abandoned, it waits. When the running
    // attempt fails, the walk resumes - now sequential, so it
    // spends no extra unit - and only every address having
    // been attempted ends it. Whether an address is tried must
    // not depend on the budget's timing at the stagger.
    {
      let acquireCalls = 0;
      const { socket, attempts } = stagedSocket(() => { acquireCalls += 1; return false; });
      const connecting = socket.connect(['192.0.2.1', '192.0.2.2']);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(acquireCalls, 1, 'the simultaneous attempt asked the budget once');
      assert.equal(attempts.length, 1, 'and was not started without a unit');
      attempts[0].settle.reject(new Error('refused'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(attempts.length, 2, 'the blocked address is attempted once the first fails');
      assert.equal(acquireCalls, 1, 'sequentially, so no second budget ask');
      attempts[1].settle.reject(new Error('refused again'));
      await assert.rejects(connecting, (error) => {
        assert.match(error.message, /refused again/);
        assert.equal(error.all_addresses_failed, true,
          'every address started and none is still running, so the failure is evidence about the whole set');
        return true;
      });
      socket.close();
    }

    // Budget exhausted and the running attempt never settles:
    // the walk deadline ends the walk with the second address
    // never started, and the rejection says so. That bit is
    // what keeps the caller from evicting the cached DNS
    // answer on a walk that never tried it (connection.js).
    // Mock timers run the stagger and the walk deadline
    // (stagger plus one connect timeout) without waiting
    // either out.
    {
      const { socket, attempts } = stagedSocket(() => false);
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        const connecting = socket.connect(['192.0.2.1', '192.0.2.2']);
        const rejected = assert.rejects(connecting, (error) => {
          assert.equal(error.all_addresses_failed, false,
            'the deadline cut the walk short behind the blocked budget');
          return true;
        });
        mock.timers.tick(300);
        assert.equal(attempts.length, 1, 'the second address is budget-blocked');
        mock.timers.tick(20_000);
        await rejected;
        assert.equal(attempts.length, 1, 'and was never started');
        assert.equal(attempts[0].socket.destroyed, true,
          'the running attempt is destroyed at the deadline');
      } finally {
        mock.timers.reset();
      }
      socket.close();
    }

    // Blocked, then resumed late enough that every address
    // has started but attempts are still running when the
    // walk deadline (armed at the block) ends them: starting
    // them all is not showing them all failed, so the
    // rejection must not carry the eviction evidence either.
    // The deadline destroyed those attempts; it did not
    // observe their failure.
    {
      const grants = [false, true];
      const { socket, attempts } = stagedSocket(() => grants.shift());
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        const connecting = socket.connect(['192.0.2.1', '192.0.2.2', '192.0.2.3']);
        const rejected = assert.rejects(connecting, (error) => {
          assert.equal(error.all_addresses_failed, false,
            'the deadline ended still-running attempts after every address had started');
          return true;
        });
        mock.timers.tick(300);
        assert.equal(attempts.length, 1, 'the second address is budget-blocked');
        attempts[0].settle.reject(new Error('refused'));
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(attempts.length, 2, 'the walk resumes sequentially once the first fails');
        mock.timers.tick(300);
        assert.equal(attempts.length, 3, 'the stagger starts the last address on a unit');
        mock.timers.tick(20_000);
        await rejected;
        assert.equal(attempts[1].socket.destroyed, true,
          'a still-running attempt is destroyed at the deadline');
        assert.equal(attempts[2].socket.destroyed, true,
          'and so is the last-started one');
      } finally {
        mock.timers.reset();
      }
      socket.close();
    }

    // Blocked while another attempt is still in flight: the
    // failure that frees a unit resumes the walk into a
    // simultaneous attempt spending that unit.
    {
      const grants = [true, false, true];
      const { socket, attempts, released } = stagedSocket(() => grants.shift());
      const connecting = socket.connect(['192.0.2.1', '192.0.2.2', '192.0.2.3']);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(attempts.length, 2, 'the staggered second attempt runs on a unit');
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(attempts.length, 2, 'the third is budget-blocked, not abandoned');
      attempts[1].settle.reject(new Error('refused'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(attempts.length, 3, 'the freed unit resumes the walk while the first still runs');
      attempts[2].settle.resolve();
      await connecting;
      assert.equal(released(), 2, 'both extra attempts return their units');
      socket.close();
      attempts[0].settle.reject(new Error('late failure'));
    }
  });

  it('SEC-T6o3: a failed stream evicts only the DNS answer it used, not a newer cached one', async () => {
    resetMetrics();
    try {
      const first = await lookup_ip('localhost');
      assert.ok(first.length > 0);
      // A stale answer (not the cached one) evicts nothing: the
      // next lookup is still a cache hit.
      evict_dns_cache('localhost', ['192.0.2.1']);
      await lookup_ip('localhost');
      assert.equal(metricsSnapshot().dns_cache_hit, 1, 'the newer answer survives a stale eviction');
      // An attempted subset of the cached set evicts nothing
      // either: the addresses never tried (filtered out, or cut
      // by the attempt cap) have not been shown stale.
      evict_dns_cache('localhost', first.slice(1));
      await lookup_ip('localhost');
      assert.equal(metricsSnapshot().dns_cache_hit, 2, 'a subset failure leaves the cache alone');
      // The whole set attempted evicts, in whatever order the
      // attempts ran: the next lookup resolves afresh instead
      // of hitting the cache.
      evict_dns_cache('localhost', [...first].reverse());
      await lookup_ip('localhost');
      const counters = metricsSnapshot();
      assert.equal(counters.dns_cache_hit, 2, 'no cache hit after evicting the whole attempted set');
      assert.equal(counters.dns_lookup, 2, 'the name was resolved again');
    } finally {
      resetMetrics();
    }
  });
});

describe('server: client identity', () => {
  it('SEC-T6q: a forwarded-for entry that is not an address keys by the socket address', () => {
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
    // 192.12.109.0/24 is AS112 anycast too, but ipaddr.js
    // classifies it as ordinary unicast, and the guard follows
    // the library's classification (filter.js): reachable, as
    // SECURITY.md states. If the library learns the range, this
    // fails and the statement is revisited with it.
    assert.equal(is_ip_blocked('192.12.109.1', false), false,
      'an anycast range ipaddr.js calls unicast is treated as unicast');
  });
});
