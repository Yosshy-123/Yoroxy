/*
 * Per-client token buckets, dependency free: a plain token
 * bucket (createRateLimiter) and the same bucket counted in
 * bytes for proxied traffic (createByteRateLimiter), sharing
 * one bucket table. Time is monotonic (performance.now): a
 * wall-clock step must not refill every bucket at once or
 * freeze them. A sweep timer that does not keep the process
 * alive drops buckets that have refilled to full - judged on
 * the refilled value, not the stored one: a byte bucket in
 * debt stores negative tokens until its next charge, so
 * testing the stored sign (or idle time alone) kept every
 * debt bucket in the table forever, and dropping one still
 * in debt would forgive the debt. Only a bucket refilled to
 * full is dropped, however long it has idled; a full bucket
 * and no bucket are the same thing to its owner.
 *
 * The number of buckets is bounded. When the table is full,
 * only a bucket that has refilled to (nearly) full may be
 * evicted: evicting a drained bucket would hand that client
 * a fresh full bucket, so a client that can mint keys (many
 * addresses) could reset its own limit - and everyone
 * else's - by flooding the table. When no bucket is
 * evictable, a new key shares one overflow bucket instead of
 * getting its own: new clients are then limited together,
 * which is the safe side of a table under pressure, and
 * established clients keep the buckets they have. The
 * overflow bucket outlives the pressure that created it:
 * while it has not refilled to full, every unknown key keeps
 * sharing it, even once the table has room again, and only a
 * full overflow bucket is discarded so unknown keys get
 * their own. Discarding it earlier would erase the shared
 * debt the moment pressure eased, handing the keys that
 * drained it a fresh full bucket. Which keys shared it is
 * not recorded, so the cost is that a genuinely new client
 * arriving after the pressure eased is still limited by that
 * shared debt until the bucket refills to full. How long that
 * is depends on the bucket: a token bucket never goes below
 * empty, so its shared debt is at most one capacity -
 * capacity / refillPerSecond seconds of refill - while the
 * byte bucket's delivered debt is uncapped
 * (createByteRateLimiter): every chunk every sharing key
 * charged ahead of the rate adds to it, refilling to full
 * takes the burst's two seconds plus debt / bytesPerSecond
 * - hours at a low configured rate - and a new key's first
 * chunk waits behind that same debt. Discarded bytes alone
 * cannot build that debt past one burst (chargeDiscarded).
 */
function createBucketTable({
  capacity,
  refillPerSecond,
  now = () => performance.now(),
  sweepIntervalMs = 60_000,
  maxClients = 50_000,
}) {
  const buckets = new Map(); // key -> { tokens, updated }
  // Shared by every unknown key until it has refilled to full
  // (header comment). One bucket, however many keys.
  let overflow = null;

  const refilledTokens = (b, t) =>
    Math.min(capacity, b.tokens + ((t - b.updated) / 1000) * refillPerSecond);

  function refill(b, t) {
    b.tokens = refilledTokens(b, t);
    b.updated = t;
    return b;
  }

  const timer = setInterval(() => {
    const t = now();
    for (const [key, b] of buckets) {
      if (refilledTokens(b, t) >= capacity) buckets.delete(key);
    }
    if (overflow && refilledTokens(overflow, t) >= capacity) overflow = null;
  }, sweepIntervalMs);
  timer.unref();

  // The bucket `key` spends from, creating it when there is room.
  // Eviction scans only the least recently used end of the table:
  // a full scan per new key would let key churn cost O(table).
  function bucketFor(key, t) {
    let b = buckets.get(key);
    if (b) {
      buckets.delete(key); // re-insert: keeps Map order = least recently used first
      buckets.set(key, b);
      return refill(b, t);
    }
    // An overflow bucket still short of full keeps every unknown
    // key (header comment); a full one is discarded, debt repaid.
    if (overflow) {
      if (refill(overflow, t).tokens < capacity) return overflow;
      overflow = null;
    }
    if (buckets.size >= maxClients) {
      let scanned = 0;
      for (const [oldKey, old] of buckets) {
        if (scanned >= 64) break;
        scanned += 1;
        if (refilledTokens(old, t) >= capacity - 1) {
          buckets.delete(oldKey);
          break;
        }
      }
    }
    if (buckets.size >= maxClients) {
      if (!overflow) overflow = { tokens: capacity, updated: t };
      return refill(overflow, t);
    }
    b = { tokens: capacity, updated: t };
    buckets.set(key, b);
    return b;
  }

  return {
    bucketFor,
    // The bucket an unknown key would spend from while an
    // overflow bucket exists short of full, table pressure or
    // not (bucketFor); null when it would get a fresh bucket.
    existing: (key) => buckets.get(key) ?? overflow,
    refilledTokens,
    now,
    dispose: () => clearInterval(timer),
  };
}

/*
 * Each client key owns a bucket of `capacity` tokens that
 * refills at `refillPerSecond`. take(key) spends one token
 * and returns true, or returns false when the bucket is
 * empty.
 */
export function createRateLimiter({ capacity, refillPerSecond, ...tableOptions }) {
  if (!(capacity >= 1) || !(refillPerSecond > 0)) {
    throw new RangeError('rate limit needs capacity >= 1 and refillPerSecond > 0');
  }
  const table = createBucketTable({ capacity, refillPerSecond, ...tableOptions });
  const { now } = table;

  function take(key) {
    const b = table.bucketFor(key, now());
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** Seconds until `key` holds a whole token again (for Retry-After). */
  function retryAfterSeconds(key) {
    const b = table.existing(key);
    if (!b) return 1;
    const tokens = table.refilledTokens(b, now());
    if (tokens >= 1) return 1;
    return Math.max(1, Math.ceil((1 - tokens) / refillPerSecond));
  }

  return { take, retryAfterSeconds, dispose: table.dispose };
}

/*
 * waitMs(key, bytes) charges the bytes and returns how long
 * the caller should pause before moving them - 0 while the
 * client is within its rate. The charge is taken immediately
 * even when it drives the bucket negative (debt), so
 * concurrent streams of one client queue behind each other's
 * debt instead of each computing the same wait and bursting
 * together. Debt is not capped or forgiven: capping it at one
 * burst let every parallel stream wait the same capped time
 * and then move its bytes together, so the aggregate rate was
 * the cap times the stream count, not the configured rate.
 * The cost of charging in full is that a client far over its
 * rate waits proportionally long (the stream idle timeout may
 * close a stream parked that long, and bytes charged but
 * never moved stay charged until the refill time has passed -
 * the bucket is per client, so reconnecting does not clear it
 * either).
 *
 * chargeDiscarded(key, bytes) is the charge for proxied bytes
 * this server discards undelivered, which nobody waits out
 * (connection.js charge_discarded_bytes): the caller does not
 * sleep, so charging them in full let connection churn stack
 * future debt faster than the byte rate - each connection
 * discarding up to its invalid-packet allowance, then a fresh
 * connection discarding more - and behind shared NAT or a
 * trusted proxy that debt throttled every other user of the
 * client key for as long as it took to refill. Discarded
 * bytes therefore never drive the bucket below -burstBytes:
 * at most one burst of debt, two seconds of refill, is
 * theirs. The cost is that discarded bytes past that floor
 * are charged nothing at this rate; they are still counted
 * (metrics.js bytes_discarded) and still bounded by the
 * invalid-packet, connection and CONNECT limits that govern
 * how fast a client can present them. A bucket already below
 * the floor on delivered debt is left exactly there:
 * discarded bytes neither deepen nor forgive that debt.
 *
 * chargeStatic(key, bytes) is the static body's charge, on
 * its own bucket at the same rate (create-server.js): a
 * body is served whole or refused whole, never paced, so a
 * bucket in debt refuses with the seconds until it reaches
 * zero again and charges nothing, and a bucket at or above
 * zero serves and charges the body down to the same
 * -burstBytes floor discarded bytes use. The floor is what
 * keeps one fixed body - the largest is a wasm module -
 * servable at any configured rate: charging it in full
 * would park the client in debt proportional to the body
 * over the rate, and refusing until the bucket held the
 * whole body would refuse it forever at a rate whose burst
 * is smaller. The cost is that static delivery past the
 * burst is one body per refill of the floor debt, whatever
 * the body's size, so the aggregate static rate of small
 * bodies can pass the configured rate; the request token
 * bucket still bounds how often bodies are asked for.
 */
export function createByteRateLimiter({
  bytesPerSecond,
  burstBytes = bytesPerSecond * 2,
  ...tableOptions
}) {
  if (!(bytesPerSecond > 0) || !(burstBytes > 0)) {
    throw new RangeError('byte rate limit needs bytesPerSecond > 0 and burstBytes > 0');
  }
  const table = createBucketTable({
    capacity: burstBytes,
    refillPerSecond: bytesPerSecond,
    ...tableOptions,
  });
  const { now } = table;

  function waitMs(key, bytes) {
    if (!(bytes > 0)) return 0;
    const b = table.bucketFor(key, now());
    b.tokens -= bytes;
    if (b.tokens >= 0) return 0;
    return Math.ceil((-b.tokens / bytesPerSecond) * 1000);
  }

  function chargeDiscarded(key, bytes) {
    if (!(bytes > 0)) return;
    const b = table.bucketFor(key, now());
    if (b.tokens <= -burstBytes) return;
    b.tokens = Math.max(-burstBytes, b.tokens - bytes);
  }

  function chargeStatic(key, bytes) {
    if (!(bytes > 0)) return 0;
    const b = table.bucketFor(key, now());
    if (b.tokens < 0) {
      return Math.max(1, Math.ceil(-b.tokens / bytesPerSecond));
    }
    b.tokens = Math.max(-burstBytes, b.tokens - bytes);
    return 0;
  }

  return { waitMs, chargeDiscarded, chargeStatic, dispose: table.dispose };
}
