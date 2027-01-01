/*
 * Resource budgets at the Wisp gateway's edge: resolver slots are
 * capped per client, simultaneous connection attempts spend the
 * connecting budget, shutdown does not hand the aggregate budget
 * back while connections clean up, a forwarded-for entry that is
 * not an address never becomes a client identity, and the
 * anycast ranges stay refused by the destination allow-list.
 */
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { DnsResolver, LookupSlotPool, NodeTCPSocket, evict_dns_cache, lookup_concurrency, lookup_ip, select_addresses } from '../../../src/server/wisp/server/net.js';
// Exported for tests alone (see operator-config.spec.mjs).
import { is_ip_blocked } from '../../../src/server/wisp/server/filter.js';
import { clientIp, clientKey } from '../../../src/server/request-guard.js';
import { createWispGateway } from '../../../src/server/wisp-gateway.js';
import { resolveLimits } from '../../../src/server/limits.js';
import { normalizeIp } from '../../../src/server/ip-address.js';
import { metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';

describe('server: DNS lookup slots', () => {
  it('SEC-T6o8: lookup submissions follow the libuv thread pool, capped at sixteen', () => {
    // dns.lookup runs on the thread pool: submitting past its
    // threads only queues invisibly inside the lookup deadline.
    // The cap follows UV_THREADPOOL_SIZE (four by default, and
    // for a value that is not a positive integer), never past
    // sixteen however large the pool, and the per-client share
    // stays three eighths of it.
    assert.deepEqual(lookup_concurrency(undefined), { max_concurrent: 4, max_per_client: 2 });
    assert.deepEqual(lookup_concurrency('4'), { max_concurrent: 4, max_per_client: 2 });
    assert.deepEqual(lookup_concurrency('8'), { max_concurrent: 8, max_per_client: 3 });
    assert.deepEqual(lookup_concurrency('16'), { max_concurrent: 16, max_per_client: 6 });
    assert.deepEqual(lookup_concurrency('64'), { max_concurrent: 16, max_per_client: 6 },
      'a larger pool does not raise lookups past the cap');
    assert.deepEqual(lookup_concurrency('1'), { max_concurrent: 1, max_per_client: 1 });
    assert.deepEqual(lookup_concurrency('0'), { max_concurrent: 4, max_per_client: 2 });
    assert.deepEqual(lookup_concurrency('abc'), { max_concurrent: 4, max_per_client: 2 });
  });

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

describe('server: DNS slot failure isolation', () => {
  // A resolver whose answers are settled by hand, over a pool
  // small enough that one client fills its slot and its waiter
  // share exactly: the queue-full shape is staged, not raced
  // against a real resolver.
  function stagedResolver({ queueTimeoutMs = 1000, lookupTimeoutMs = 1000 } = {}) {
    const pool = new LookupSlotPool({
      max_concurrent: 4,
      max_per_client: 1,
      max_waiters: 16,
      max_waiters_per_client: 1,
    });
    const calls = [];
    const pending = new Map(); // hostname -> { resolve, reject }
    const resolver = new DnsResolver({
      pool,
      queue_timeout_ms: queueTimeoutMs,
      lookup_timeout_ms: lookupTimeoutMs,
      resolve: (hostname) => {
        calls.push(hostname);
        return new Promise((resolve, reject) => {
          pending.set(hostname, { resolve, reject });
        });
      },
    });
    // One client holding its slot (a lookup that does not
    // answer yet) and its one waiter place.
    const fillClient = (client) => {
      const blocker = resolver.lookup(`blocker-${client}.example`, client);
      const filler = resolver.lookup(`filler-${client}.example`, client);
      return { blocker, filler };
    };
    const settle = (hostname, addresses) => pending.get(hostname).resolve(addresses);
    return { pool, resolver, calls, fillClient, settle };
  }

  // The staged resolver settles by hand and the queue and
  // lookup deadlines under test are unref'd timers (net.js),
  // so a test awaiting only a deadline holds nothing that
  // keeps the event loop alive. In production the listening
  // and connection sockets and the real resolver work hold
  // it, which is what the unref'd deadlines rely on; the
  // Node 22 test runner does not hold it either, and cancels
  // such a test as the loop drains, with every later test in
  // the file. Hold the loop for the wait, as production does.
  async function holdingEventLoop(body) {
    const held = setInterval(() => {}, 1000);
    try {
      return await body();
    } finally {
      clearInterval(held);
    }
  }

  it('SEC-T6o4: a queue-full failure is not cached and does not refuse other clients', async () => {
    const { pool, resolver, calls, fillClient, settle } = stagedResolver();
    const a = fillClient('a');
    assert.equal(pool.running, 1, 'client a holds its one slot');
    assert.equal(pool.waiters.length, 1, 'and its one waiter place');

    // Client a starts a lookup of the target: its waiter share
    // is full, so it is refused a slot at once. A joiner from
    // client a shares that refusal; joiners from other clients
    // retry under their own keys - one starts the retry, the
    // rest join it - instead of inheriting a's queue position.
    const aTarget = resolver.lookup('target.example', 'a');
    const aJoiner = resolver.lookup('target.example', 'a');
    const bJoiner = resolver.lookup('target.example', 'b');
    const cJoiner = resolver.lookup('target.example', 'c');
    const dJoiner = resolver.lookup('target.example', 'd');
    await assert.rejects(aTarget, (error) => {
      assert.equal(error.close_reason, 'ConnThrottled');
      assert.equal(error.slot_failure, true);
      return true;
    });
    await assert.rejects(aJoiner, (error) => error.slot_failure === true,
      'a joiner from the refused client does not retry against itself');
    await new Promise((resolve) => setImmediate(resolve));
    // The retry reached the resolver under a joiner\'s own key:
    // client b held no slot, and a\'s waiters cannot run at
    // a\'s cap, so the retry was granted at once.
    assert.deepEqual(calls.filter((name) => name === 'target.example'), ['target.example'],
      'the target was resolved once, by the retry, not by the refused start');
    settle('target.example', ['192.0.2.1']);
    assert.deepEqual(await bJoiner, ['192.0.2.1'], 'the other client is not refused');
    assert.deepEqual(await cJoiner, ['192.0.2.1']);
    assert.deepEqual(await dJoiner, ['192.0.2.1']);

    // Not cached: with a\'s queue still full, a fresh lookup of
    // a name a was refused for is refused for its queue
    // position again - and once a\'s slot frees, the same name
    // resolves at once instead of serving a cached refusal.
    const aOther = resolver.lookup('other.example', 'a');
    await assert.rejects(aOther, (error) => error.slot_failure === true);
    settle('blocker-a.example', ['192.0.2.2']);
    assert.deepEqual(await a.blocker, ['192.0.2.2']);
    // The filler takes a\'s freed slot; the other name queues
    // behind it (a\'s waiter place is free again) and resolves
    // when the filler answers - no cached refusal in between.
    const aRetry = resolver.lookup('other.example', 'a');
    settle('filler-a.example', ['192.0.2.3']);
    assert.deepEqual(await a.filler, ['192.0.2.3']);
    await new Promise((resolve) => setImmediate(resolve));
    settle('other.example', ['192.0.2.4']);
    assert.deepEqual(await aRetry, ['192.0.2.4'],
      'a slot failure left nothing in the cache to refuse the retry');
  });

  it('SEC-T6o5: a retry that also meets a full queue is throttled once, not looped', async () => {
    const { pool, resolver, calls, fillClient, settle } = stagedResolver();
    const a = fillClient('a');
    const b = fillClient('b');
    // Both clients\' waiter shares are full. B\'s joiners retry
    // once under b\'s key, meet b\'s full queue, and are
    // throttled: the retry goes through the pool like any
    // lookup, so the waiter caps bound how many can queue,
    // and one retry per caller bounds the rest.
    const aTarget = resolver.lookup('target.example', 'a');
    const bJoiner1 = resolver.lookup('target.example', 'b');
    const bJoiner2 = resolver.lookup('target.example', 'b');
    await assert.rejects(aTarget, (error) => error.slot_failure === true);
    await assert.rejects(bJoiner1, (error) => error.slot_failure === true);
    await assert.rejects(bJoiner2, (error) => error.slot_failure === true);
    assert.equal(calls.includes('target.example'), false,
      'no resolver work was started for a name nobody got a slot for');
    assert.equal(pool.waiters.length, 2, 'only the two staged fillers are queued');
    settle('blocker-a.example', ['192.0.2.2']);
    settle('blocker-b.example', ['192.0.2.5']);
    await Promise.all([a.blocker, b.blocker]);
    settle('filler-a.example', ['192.0.2.3']);
    settle('filler-b.example', ['192.0.2.6']);
    await Promise.all([a.filler, b.filler]);
    assert.equal(pool.running, 0);
    assert.equal(pool.waiters.length, 0);
  });

  it('SEC-T6o7: a queue deadline is a slot failure, not a resolver timeout', async () => holdingEventLoop(async () => {
    const { resolver, calls, settle } = stagedResolver({ queueTimeoutMs: 30 });
    const aBlocker = resolver.lookup('blocker-a.example', 'a');
    // A second name from client a queues at a\'s cap and its
    // queue deadline passes - slots sit free overall the
    // whole time. A joiner from client b retries under its
    // own key and resolves, where sharing a\'s queue deadline
    // would have refused it for a\'s cap.
    const aQueued = resolver.lookup('queued.example', 'a');
    const bJoiner = resolver.lookup('queued.example', 'b');
    await assert.rejects(aQueued, (error) => {
      assert.equal(error.close_reason, 'ConnThrottled');
      assert.equal(error.slot_failure, true);
      return true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    settle('queued.example', ['192.0.2.7']);
    assert.deepEqual(await bJoiner, ['192.0.2.7']);
    assert.deepEqual(calls.filter((name) => name === 'queued.example'), ['queued.example'],
      'only the retry reached the resolver');
    settle('blocker-a.example', ['192.0.2.2']);
    assert.deepEqual(await aBlocker, ['192.0.2.2']);
  }));

  it('SEC-T6o9: a many-address answer is bounded per family before caching', async () => {
    // The cache counts entries, not addresses, and every CONNECT
    // re-judges the cached answer whole: an answer naming
    // thousands of addresses would be held and re-scanned outside
    // every byte budget. What is kept is at most the connect
    // walk's attempt cap per family, in resolver order.
    const { resolver, settle } = stagedResolver();
    const many = resolver.lookup('many.example', 'a');
    const v4 = Array.from({ length: 40 }, (_, i) => `192.0.2.${i + 1}`);
    const v6 = Array.from({ length: 40 }, (_, i) => `2001:db8::${i + 1}`);
    await new Promise((resolve) => setImmediate(resolve));
    settle('many.example', [...v4, ...v6]);
    const kept = await many;
    assert.deepEqual(kept, [...v4.slice(0, 16), ...v6.slice(0, 16)]);
    assert.deepEqual(await resolver.lookup('many.example', 'b'), kept,
      'the cached answer is the bounded one');
  });

  it('SEC-T6o6: a resolver timeout is shared by joiners and cached briefly', async () => holdingEventLoop(async () => {
    const { resolver, calls } = stagedResolver({ lookupTimeoutMs: 30 });
    // The name holds a slot and does not answer: that is the
    // name and resolver, not a client\'s queue position, so a
    // joiner from another client shares the timeout instead
    // of retrying, and the next caller is served the cached
    // failure without new resolver work.
    const aLookup = resolver.lookup('slow.example', 'a');
    const bJoiner = resolver.lookup('slow.example', 'b');
    await assert.rejects(aLookup, (error) => {
      assert.equal(error.close_reason, 'NoResponse');
      assert.equal(error.slot_failure, false);
      return true;
    });
    await assert.rejects(bJoiner, (error) => error.close_reason === 'NoResponse');
    assert.deepEqual(calls, ['slow.example'], 'one resolver attempt for both callers');
    resetMetrics();
    try {
      await assert.rejects(resolver.lookup('slow.example', 'c'),
        (error) => error.close_reason === 'NoResponse');
      assert.deepEqual(calls, ['slow.example'], 'the cached timeout starts no new attempt');
      assert.equal(metricsSnapshot().dns_cache_hit_failure, 1);
    } finally {
      resetMetrics();
    }
  }));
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

    // Budget exhausted, then freed by another stream while the
    // running attempt is still blackholed: the walk asks again
    // on its stagger timer and starts the next address within
    // a stagger interval of the unit returning, instead of
    // waiting for the running attempt to fail a whole connect
    // timeout later. The first attempt is still in flight
    // when the second starts, so the second spends the unit.
    {
      let budgetFree = false;
      const { socket, attempts, released } = stagedSocket(() => budgetFree);
      const connecting = socket.connect(['192.0.2.1', '192.0.2.2']);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(attempts.length, 1, 'the second address is budget-blocked at the stagger');
      budgetFree = true;
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(attempts.length, 2,
        'the freed unit is picked up on the retry, the first attempt still running');
      attempts[1].settle.resolve();
      await connecting;
      assert.equal(released(), 1, 'the extra attempt returns its unit');
      socket.close();
      attempts[0].settle.reject(new Error('late failure'));
    }

    // Budget exhausted and the running attempt never settles:
    // the walk deadline ends the walk with the second address
    // never started, and the rejection says so. That bit is
    // what keeps the caller from evicting the cached DNS
    // answer on a walk that never tried it (connection.js).
    // Mock timers run the stagger and the walk deadline
    // (stagger plus one connect timeout) without waiting
    // either out. The retry keeps asking meanwhile; the
    // deadline, not the retry, is what ends the walk.
    {
      let acquireCalls = 0;
      const { socket, attempts } = stagedSocket(() => { acquireCalls += 1; return false; });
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
        assert.ok(acquireCalls > 1, 'the blocked walk kept asking the budget until the deadline');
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
    // simultaneous attempt spending that unit. The retry asks
    // once in between and is refused again (the second false),
    // so the resume is the failure's, not the retry's.
    {
      const grants = [true, false, false, true];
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

    // The attempt the stream's own unit covered fails while
    // the extra-unit attempt still runs: the next attempt
    // starts at once under the unit already held, asking the
    // budget for nothing further, so the stream's own unit
    // plus the extra units held equals the attempts running
    // and never counts one more.
    {
      let acquired = 0;
      const { socket, attempts, released } = stagedSocket(
        () => { acquired += 1; return true; });
      const connecting = socket.connect(
        ['192.0.2.1', '192.0.2.2', '192.0.2.3']);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(attempts.length, 2,
        'the staggered second attempt runs on a unit');
      assert.equal(acquired, 1, 'one extra unit is held');
      attempts[0].settle.reject(new Error('refused'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(attempts.length, 3,
        'the third attempt starts while the second still runs');
      assert.equal(acquired, 1,
        'under the unit already held, asking for no further unit');
      attempts[2].settle.resolve();
      await connecting;
      assert.equal(released(), 1,
        'the one extra unit returns when the phase ends');
      socket.close();
      attempts[1].settle.reject(new Error('late failure'));
    }
  });

  it('SEC-T6p3: shutdown shuts the aggregate budget instead of resetting it', async () => {
    // close() zeroes the budget totals while existing
    // connections are still cleaning up (their graceful close
    // handshake, or the grace destroying their sockets). The
    // zeroed totals must not be spendable in that window: a
    // connect walk still running takes no fresh connecting
    // unit, no new stream is admitted, upstream reads see no
    // byte headroom and the pause holds, and an old stream's
    // release afterwards does not resurrect any of it. Driven
    // at the budget the gateway hands a connection, where the
    // window is exact instead of a race with cleanup.
    const gateway = createWispGateway({
      limiter: null,
      limits: resolveLimits('standard', {
        clientByteBudget: 1024 * 1024,
        globalByteBudget: 1024 * 1024,
      }),
    });
    const budget = gateway.streamBudgetFor('203.0.113.7');
    const other = gateway.streamBudgetFor('203.0.113.8');
    assert.equal(budget.tryAcquire('example.com'), true);
    assert.equal(budget.tryAcquireConnecting(), true);
    budget.adjustBytes(1024 * 1024);
    assert.equal(budget.overBytes(), false, 'at the budget, not over it');
    assert.equal(budget.byteHeadroom(), 0, 'the held bytes fill the headroom');
    assert.deepEqual(gateway.gauges(), {
      wisp_connections_current: 0,
      wisp_streams_current: 1,
      wisp_streams_connecting_current: 1,
      wisp_queued_bytes_current: 1024 * 1024,
    });

    const closing = gateway.close();
    // From the moment shutdown begins, before it completes:
    assert.equal(budget.tryAcquire('example.com'), false,
      'no new stream unit against the zeroed totals');
    assert.equal(budget.tryAcquireConnecting(), false,
      'a running connect walk takes no fresh connecting unit');
    assert.equal(other.tryAcquireConnecting(), false,
      'nor does another client');
    assert.equal(budget.byteHeadroom(), 0,
      'upstream reads get no headroom back');
    assert.equal(budget.overBytes(), true, 'the byte budget reads over, not reset');
    assert.equal(budget.budgetPauseActive(), true, 'the pause holds through shutdown');
    budget.markBudgetWaiting(budget.byteHeadroom());
    assert.equal(budget.budgetPauseActive(), true, 'and waiting does not clear it');
    await closing;
    assert.deepEqual(gateway.gauges(), {
      wisp_connections_current: 0,
      wisp_streams_current: 0,
      wisp_streams_connecting_current: 0,
      wisp_queued_bytes_current: 0,
    }, 'the gauges read zero after close');

    // The old stream's cleanup releases after the zeroing:
    // nothing goes negative and nothing reopens.
    budget.release('example.com');
    budget.releaseConnecting();
    budget.adjustBytes(-1024 * 1024);
    assert.equal(budget.tryAcquire('example.com'), false,
      'an old release does not resurrect the budget');
    assert.equal(budget.tryAcquireConnecting(), false);
    assert.equal(budget.byteHeadroom(), 0);
    assert.equal(gateway.gauges().wisp_queued_bytes_current, 0,
      'the byte gauge does not go negative');
    budget.dispose();
    other.dispose();
  });

  it('SEC-T6p4: a budget-cleared notify that reentrantly refills does not lose the client latch', async () => {
    // A notified connection resumes reading inside the
    // notify, and the bytes that read pulls in adjust the
    // gateway totals reentrantly. Judging the client latch
    // after the global notify, on the total from before it,
    // cleared a client pause the reentrant refill had just
    // re-earned: the client then read as unpaused while
    // holding past its whole byte budget.
    const gateway = createWispGateway({
      limiter: null,
      limits: resolveLimits('standard', {
        clientByteBudget: 1024 * 1024,
        globalByteBudget: 1024 * 1024,
      }),
    });
    const budget = gateway.streamBudgetFor('203.0.113.7');
    const other = gateway.streamBudgetFor('203.0.113.8');
    let refilled = false;
    budget.setBudgetClearedNotify(() => {
      if (refilled) return;
      refilled = true;
      budget.adjustBytes(500 * 1024); // the resumed read, inside the notify
    });
    budget.adjustBytes(1100 * 1024);
    assert.equal(budget.budgetPauseActive(), true, 'over both budgets, paused');
    budget.adjustBytes(-400 * 1024);
    assert.equal(refilled, true, 'the clear notified and the read refilled reentrantly');
    assert.equal(budget.budgetPauseActive(), true,
      'the refill put the client back over its budget, still paused');
    // Drain the global total back under its resume fraction
    // through another client: the global latch clears, and
    // the first client's own latch is what must still hold.
    other.adjustBytes(-500 * 1024);
    assert.equal(other.budgetPauseActive(), false, 'the other client holds nothing');
    assert.equal(budget.budgetPauseActive(), true,
      'the client latch survives the global clear: it still holds 1200 KiB of 1024 KiB');
    budget.dispose();
    other.dispose();
    await gateway.close();
  });

  it('SEC-T6p5: CONNECT refusal pacing slots are shared per client, not per connection', async () => {
    // A refused CONNECT pauses routing behind a pacing slot
    // (wisp-gateway.js reserveConnectPace). The slot queue is
    // the client's, shared by its connections: a fixed
    // per-connection pause multiplied the aggregate refusal
    // rate by the connection count (measured at roughly 670
    // replies a second over eight connections against the
    // 100/s refill, one 10 ms interval). Driven at the budget
    // the gateway hands a connection, where the reservations
    // are exact instead of a timing race over live sockets.
    const gateway = createWispGateway({
      limiter: { take: () => true, retryAfterSeconds: () => 1, dispose: () => {} },
    });
    const first = gateway.streamBudgetFor('203.0.113.7');
    const second = gateway.streamBudgetFor('203.0.113.7');
    const other = gateway.streamBudgetFor('203.0.113.8');
    try {
      assert.equal(first.reserveConnectPace(), 10,
        'a lone refusal pauses one refill interval');
      const shared = second.reserveConnectPace();
      assert.ok(shared > 10 && shared <= 20,
        `a second connection of the same client queues behind the first slot (got ${shared}ms)`);
      // No wait exceeds one interval per live budget of the
      // client, however often reservations are made: debt past
      // that bound can only have been left by connections that
      // reserved and departed, and it is forgiven rather than
      // charged to the connections that stay.
      let last = 0;
      for (let i = 0; i < 18; i += 1) last = first.reserveConnectPace();
      assert.ok(last > 10 && last < 21,
        `reservations are capped at one interval per live budget (got ${last}ms)`);
      assert.equal(other.reserveConnectPace(), 10,
        'another client has its own slot queue');
    } finally {
      first.dispose();
      second.dispose();
      other.dispose();
    }
    // A keeper budget holding the entry open while churned
    // budgets reserve and dispose at once: the departed
    // reservations stack no debt on the keeper, whose next
    // refusal still pauses one interval, and no churned wait
    // exceeds the two live budgets' intervals.
    const keeper = gateway.streamBudgetFor('203.0.113.7');
    try {
      for (let i = 0; i < 50; i += 1) {
        const churn = gateway.streamBudgetFor('203.0.113.7');
        const wait = churn.reserveConnectPace();
        assert.ok(wait > 0 && wait < 21,
          `a churned reservation waits at most the live budgets' intervals (got ${wait}ms)`);
        churn.dispose();
      }
      assert.equal(keeper.reserveConnectPace(), 10,
        'the keeper inherits no pacing debt from departed connections');
    } finally {
      keeper.dispose();
    }
    // The entry lives only while a budget of the client does:
    // once the last one is disposed a fresh budget paces from
    // one interval again, so the map cannot grow with every
    // key that ever refused.
    const fresh = gateway.streamBudgetFor('203.0.113.7');
    try {
      assert.equal(fresh.reserveConnectPace(), 10,
        'a client with no live budget left starts pacing afresh');
    } finally {
      fresh.dispose();
      await gateway.close();
    }
  });

  it('SEC-T6p6: a budget standing past gateway close takes no CONNECT token, pacing slot or byte debt', async () => {
    const gateway = createWispGateway({
      limiter: { take: () => true, retryAfterSeconds: () => 1, dispose: () => {} },
      clientBytesPerSecond: 1024,
    });
    const budget = gateway.streamBudgetFor('203.0.113.7');
    assert.equal(budget.takeConnect(), true,
      'an open gateway hands out CONNECT tokens');
    await gateway.close();
    assert.equal(budget.takeConnect(), false,
      'a closed gateway hands out no CONNECT token');
    assert.equal(budget.reserveConnectPace(), 0,
      'a closed gateway reserves no pacing slot');
    assert.equal(budget.waitBytes(1024 * 1024), 0,
      'a closed gateway takes on no byte-rate debt');
    budget.dispose();
  });

  it('SEC-T6p7: waiting for headroom arms only the budget level that bound it', async () => {
    // An upstream socket that stops at a budget arms that
    // level's hysteresis latch (markBudgetWaiting), so the
    // drain to the resume fraction notifies it. Arming a
    // level that did not bind the read - the global latch
    // above all, which pauses every client - stalls clients
    // whose budget was never filled until that level drains
    // to its fraction.
    const gateway = createWispGateway({
      limiter: null,
      limits: resolveLimits('standard', {
        clientByteBudget: 1024 * 1024,
        globalByteBudget: 2 * 1024 * 1024,
      }),
    });
    const a = gateway.streamBudgetFor('203.0.113.7');
    const b = gateway.streamBudgetFor('203.0.113.8');
    const c = gateway.streamBudgetFor('203.0.113.9');
    try {
      // A fills its client budget exactly while the global
      // total stands past its resume fraction with headroom
      // to spare: A's wait binds on the client level only,
      // and B stays unpaused.
      b.adjustBytes(600 * 1024);
      a.adjustBytes(1024 * 1024);
      assert.equal(a.byteHeadroom(), 0, 'the client budget binds A');
      a.markBudgetWaiting(a.byteHeadroom());
      assert.equal(a.budgetPauseActive(), true, 'the binding client latch is armed');
      assert.equal(b.budgetPauseActive(), false,
        'the global latch is not armed by a client-bound wait');
      a.adjustBytes(-300 * 1024);
      assert.equal(a.budgetPauseActive(), false,
        'the client latch clears at its resume fraction');
      // Now the global level binds: C fills the global
      // budget while every client stays under its own, so
      // C's wait arms the global latch and pauses everyone
      // until the global total drains to its fraction.
      c.adjustBytes(724 * 1024);
      assert.equal(c.byteHeadroom(), 0, 'the global budget binds C');
      c.markBudgetWaiting(c.byteHeadroom());
      assert.equal(a.budgetPauseActive(), true, 'the global latch pauses A');
      assert.equal(b.budgetPauseActive(), true, 'the global latch pauses B');
      c.adjustBytes(-600 * 1024);
      assert.equal(a.budgetPauseActive(), false, 'the global latch clears at its fraction');
      assert.equal(b.budgetPauseActive(), false, 'and B with it');
      assert.equal(c.budgetPauseActive(), false, 'no client latch was armed along the way');
    } finally {
      a.dispose();
      b.dispose();
      c.dispose();
      await gateway.close();
    }
  });

  it('SEC-T6p8: the stream and connecting budgets step the per-client cap down as the aggregate fills', async () => {
    // effectiveCap (limits.js) is shared, but each budget in
    // wisp-gateway.js wires it to its own totals: the stream
    // budget to totalStreams, the connecting budget to
    // totalConnecting. Driven here at small limits through
    // the budget the gateway hands a connection, for both
    // wirings: at half full the per-client cap halves, at
    // three quarters it quarters, at nine tenths it falls to
    // an eighth, a client already above the stepped cap
    // keeps what it holds, and a per-client cap at or above
    // the aggregate never steps down.
    const kinds = [
      {
        name: 'streams',
        limits: (perClient, global) => ({
          streamLimitPerClient: perClient, streamLimitGlobal: global,
        }),
        acquire: (budget) => budget.tryAcquire('example.com'),
        release: (budget) => budget.release('example.com'),
        gauge: (gateway) => gateway.gauges().wisp_streams_current,
      },
      {
        name: 'connecting',
        limits: (perClient, global) => ({
          connectingLimitPerClient: perClient,
          connectingLimitGlobal: global,
        }),
        acquire: (budget) => budget.tryAcquireConnecting(),
        release: (budget) => budget.releaseConnecting(),
        gauge: (gateway) => gateway.gauges().wisp_streams_connecting_current,
      },
    ];
    for (const kind of kinds) {
      const open = (perClient, global) => {
        const gateway = createWispGateway({
          limiter: null,
          limits: resolveLimits('standard', kind.limits(perClient, global)),
        });
        let seq = 0;
        const budgets = [];
        const client = () => {
          seq += 1;
          const budget = gateway.streamBudgetFor(`203.0.113.${seq}`);
          budgets.push(budget);
          return budget;
        };
        const take = (budget, count, want, why) => {
          for (let i = 0; i < count; i += 1) {
            assert.equal(kind.acquire(budget), want,
              `${kind.name}: ${why}`);
          }
        };
        const close = async () => {
          for (const budget of budgets) budget.dispose();
          await gateway.close();
        };
        return { gateway, client, take, close };
      };

      // Below half full the whole per-client cap stands.
      {
        const { client, take, close } = open(8, 20);
        const a = client();
        take(a, 8, true, 'the whole cap below half full');
        take(a, 1, false, 'the per-client cap itself binds');
        await close();
      }

      // The step-downs, at an aggregate of 20 and a cap of 8:
      // half full (10) steps to 4, three quarters (15) to 2,
      // nine tenths (18) to 1.
      {
        const { gateway, client, take, close } = open(8, 20);
        const a = client();
        const b = client();
        take(a, 4, true, 'A below half full');
        take(b, 6, true, 'B fills the aggregate to half');
        assert.equal(kind.gauge(gateway), 10);
        take(a, 1, false, 'at half full A stands at the halved cap');
        take(b, 1, false, 'B above the halved cap cannot add');
        const c = client();
        take(c, 1, true, 'a fresh client still gets in at half full');
        const fillers = [];
        for (let i = 0; i < 4; i += 1) {
          const filler = client();
          fillers.push(filler);
          take(filler, 1, true, 'fillers reach three quarters');
        }
        assert.equal(kind.gauge(gateway), 15);
        take(a, 1, false, 'at three quarters A is above the quartered cap');
        take(c, 1, true, 'C under the quartered cap may still add');
        take(c, 1, false, 'C at the quartered cap cannot add');
        for (let i = 0; i < 2; i += 1) {
          const filler = client();
          fillers.push(filler);
          take(filler, 1, true, 'fillers reach nine tenths');
        }
        assert.equal(kind.gauge(gateway), 18);
        take(a, 1, false, 'at nine tenths A is above the eighth cap');
        take(c, 1, false, 'C above the eighth cap cannot add');
        const j = client();
        take(j, 1, true, 'a fresh client still gets in at nine tenths');
        take(j, 1, false,
          'the eighth cap binds before the aggregate is full');
        assert.equal(kind.gauge(gateway), 19,
          'nobody above a stepped cap was revoked: every holding stands');
        // Draining restores the cap: B and the fillers let
        // go, the aggregate falls below half, and A adds again.
        for (let i = 0; i < 6; i += 1) kind.release(b);
        take(a, 1, false, 'still past half full, at the halved cap');
        for (const filler of fillers) kind.release(filler);
        assert.equal(kind.gauge(gateway), 7);
        take(a, 1, true, 'below half full A may add again');
        await close();
      }

      // A per-client cap at or above the aggregate never
      // steps down: one client may hold the whole aggregate,
      // crossing every fill threshold on the way.
      for (const perClient of [4, 8]) {
        const { client, take, close } = open(perClient, 4);
        const a = client();
        take(a, 4, true,
          `per-client ${perClient} at or above the aggregate holds it all`);
        take(a, 1, false, 'the aggregate itself still binds');
        await close();
      }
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
      // either: the addresses never tried have not been shown
      // stale (the attempt-cap selection is SEC-T6o3b).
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

  it('SEC-T6o3b: the selected set failing whole evicts a many-address answer; a filter subset does not', async () => {
    // The cache keeps up to sixteen addresses per family
    // (SEC-T6o9) while a connect walk attempts sixteen in
    // total, selected deterministically (select_addresses):
    // a seventeen-address answer's cut tail would never be
    // attempted from that answer, so when the selected set
    // fails whole the entry is evicted and the next stream
    // resolves afresh instead of repeating the same failing
    // selection until the TTL. A walk whose destination
    // filter removed a selected address attempts a different
    // set (the tail in its place); that set failing says
    // nothing about the filtered address, and the entry
    // stays.
    const pool = new LookupSlotPool({
      max_concurrent: 4,
      max_per_client: 2,
      max_waiters: 16,
      max_waiters_per_client: 8,
    });
    let resolves = 0;
    const addresses = [
      ...Array.from({ length: 16 }, (_, i) => `203.0.113.${i + 1}`),
      '2001:db8::1',
    ];
    const resolver = new DnsResolver({
      pool,
      resolve: async () => { resolves += 1; return addresses; },
    });
    const cached = await resolver.lookup('many.example', 'a');
    assert.equal(cached.length, 17, 'the whole answer is cached');
    const selected = select_addresses(cached);
    assert.equal(selected.length, 16, 'the walk attempts sixteen');
    assert.equal(selected.includes('203.0.113.16'), false,
      'the tail address is cut by the attempt cap');
    resolver.evict('many.example', selected);
    await resolver.lookup('many.example', 'a');
    assert.equal(resolves, 2,
      'the selected set failing whole evicted the entry; the name resolved again');
    // The filter removed the first (selected) address, so the
    // walk attempts the tail in its place.
    const attempted = select_addresses(cached.slice(1));
    assert.equal(attempted.includes('203.0.113.16'), true,
      'the filter subset attempts the tail instead');
    resolver.evict('many.example', attempted);
    await resolver.lookup('many.example', 'a');
    assert.equal(resolves, 2,
      'a filter subset failing leaves the cached answer alone');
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
    for (const garbage of ['unknown', 'a'.repeat(500), 'not an ip', 'example.com', '1.2.3.4:5678', 'fe80::1%', 'fe80::1%eth0%eth0']) {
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
