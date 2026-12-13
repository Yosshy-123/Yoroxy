/*
 * Per-client token bucket, dependency free.
 *
 * Each client key owns a bucket of `capacity` tokens that refills at
 * `refillPerSecond`. take(key) spends one token and returns true, or
 * returns false when the bucket is empty. Buckets that have been idle long
 * enough to be full again are dropped by a timer that does not keep the
 * process alive. Time is monotonic (performance.now): a wall-clock step
 * must not refill every bucket at once or freeze them.
 *
 * The number of buckets is bounded. When the table is full, only a
 * bucket that has refilled to (nearly) full may be evicted: evicting
 * a drained bucket would hand that client a fresh full bucket, so a
 * client that can mint keys (many addresses) could reset its own
 * limit - and everyone else's - by flooding the table. When no
 * bucket is evictable, a new key shares one overflow bucket instead
 * of getting its own: new clients are then limited together, which
 * is the safe side of a table under pressure, and established
 * clients keep the buckets they have.
 */
export function createRateLimiter({
  capacity,
  refillPerSecond,
  now = () => performance.now(),
  sweepIntervalMs = 60_000,
  maxClients = 50_000,
}) {
  if (!(capacity >= 1) || !(refillPerSecond > 0)) {
    throw new RangeError('rate limit needs capacity >= 1 and refillPerSecond > 0');
  }
  const buckets = new Map(); // key -> { tokens, updated }
  const idleMs = (capacity / refillPerSecond) * 1000;
  // Shared by every key that arrives while the table is full of
  // buckets that are still drained. One bucket, however many keys.
  let overflow = null;

  function refill(b, t) {
    b.tokens = Math.min(capacity, b.tokens + ((t - b.updated) / 1000) * refillPerSecond);
    b.updated = t;
    return b;
  }

  function sweep() {
    const t = now();
    for (const [key, b] of buckets) if (t - b.updated >= idleMs) buckets.delete(key);
    if (overflow && t - overflow.updated >= idleMs) overflow = null;
  }

  const timer = setInterval(sweep, sweepIntervalMs);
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
    if (buckets.size >= maxClients) {
      let scanned = 0;
      for (const [oldKey, old] of buckets) {
        if (scanned >= 64) break;
        scanned += 1;
        const tokens = Math.min(capacity, old.tokens + ((t - old.updated) / 1000) * refillPerSecond);
        if (tokens >= capacity - 1) {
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

  function take(key) {
    const b = bucketFor(key, now());
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** Seconds until `key` holds a whole token again (for Retry-After). */
  function retryAfterSeconds(key) {
    const t = now();
    const b = buckets.get(key) ?? (buckets.size >= maxClients ? overflow : null);
    if (!b) return 1;
    const tokens = Math.min(capacity, b.tokens + ((t - b.updated) / 1000) * refillPerSecond);
    if (tokens >= 1) return 1;
    return Math.max(1, Math.ceil((1 - tokens) / refillPerSecond));
  }

  return {
    take,
    retryAfterSeconds,
    dispose: () => clearInterval(timer),
  };
}

/*
 * Per-client byte rate: a token bucket counted in bytes, for
 * proxied traffic. waitMs(key, bytes) charges the bytes and
 * returns how long the caller should pause before moving them -
 * 0 while the client is within its rate. The charge is taken
 * immediately even when it drives the bucket negative (debt), so
 * concurrent streams of one client queue behind each other's
 * debt instead of each computing the same wait and bursting
 * together. Debt is capped at one burst: a client further behind
 * than that is paused for the capped wait and forgiven the rest,
 * so one huge transfer cannot park a stream for minutes.
 *
 * The bucket table is bounded the same way as the token bucket
 * above: only refilled buckets are evicted, new keys under
 * pressure share an overflow bucket.
 */
export function createByteRateLimiter({
  bytesPerSecond,
  burstBytes = bytesPerSecond * 2,
  now = () => performance.now(),
  sweepIntervalMs = 60_000,
  maxClients = 50_000,
}) {
  if (!(bytesPerSecond > 0) || !(burstBytes > 0)) {
    throw new RangeError('byte rate limit needs bytesPerSecond > 0 and burstBytes > 0');
  }
  const buckets = new Map(); // key -> { tokens, updated }
  const idleMs = (burstBytes / bytesPerSecond) * 1000;
  let overflow = null;

  function refill(b, t) {
    b.tokens = Math.min(burstBytes, b.tokens + ((t - b.updated) / 1000) * bytesPerSecond);
    b.updated = t;
    return b;
  }

  const timer = setInterval(() => {
    const t = now();
    for (const [key, b] of buckets) {
      if (b.tokens >= 0 && t - b.updated >= idleMs) buckets.delete(key);
    }
    if (overflow && overflow.tokens >= 0 && t - overflow.updated >= idleMs) overflow = null;
  }, sweepIntervalMs);
  timer.unref();

  function bucketFor(key, t) {
    let b = buckets.get(key);
    if (b) {
      buckets.delete(key);
      buckets.set(key, b);
      return refill(b, t);
    }
    if (buckets.size >= maxClients) {
      let scanned = 0;
      for (const [oldKey, old] of buckets) {
        if (scanned >= 64) break;
        scanned += 1;
        const tokens = Math.min(burstBytes, old.tokens + ((t - old.updated) / 1000) * bytesPerSecond);
        if (tokens >= burstBytes - 1) {
          buckets.delete(oldKey);
          break;
        }
      }
    }
    if (buckets.size >= maxClients) {
      if (!overflow) overflow = { tokens: burstBytes, updated: t };
      return refill(overflow, t);
    }
    b = { tokens: burstBytes, updated: t };
    buckets.set(key, b);
    return b;
  }

  function waitMs(key, bytes) {
    if (!(bytes > 0)) return 0;
    const b = bucketFor(key, now());
    b.tokens = Math.max(-burstBytes, b.tokens - bytes);
    if (b.tokens >= 0) return 0;
    return Math.ceil((-b.tokens / bytesPerSecond) * 1000);
  }

  return {
    waitMs,
    dispose: () => clearInterval(timer),
  };
}
