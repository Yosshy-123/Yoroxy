/*
 * Rate-limited logging for events a remote client can trigger at will
 * (malformed requests, dropped upstream sockets, invalid packets).
 * Without a cap, a client that can cause one log line per packet owns
 * the disk and the CPU the logging costs.
 *
 * Each key gets a token bucket: a burst of lines goes out immediately,
 * then one line per refill interval. Suppressed lines are counted and
 * the count rides along on the next line that does go out, so the
 * volume stays visible without printing every occurrence.
 */
const BURST = 10;
const REFILL_MS = 6_000; // one line per 6 s per key after the burst
const MAX_KEYS = 256;

export function createLogLimiter({ now = () => performance.now() } = {}) {
  const buckets = new Map(); // key -> { tokens, updated, suppressed }

  // Returns the number of suppressed lines to report alongside this one,
  // or -1 when this line is suppressed.
  function take(key) {
    const t = now();
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= MAX_KEYS) buckets.delete(buckets.keys().next().value);
      b = { tokens: BURST, updated: t, suppressed: 0 };
      buckets.set(key, b);
    } else {
      b.tokens = Math.min(BURST, b.tokens + (t - b.updated) / REFILL_MS);
      b.updated = t;
      buckets.delete(key); // re-insert: Map order stays least recently used first
      buckets.set(key, b);
    }
    if (b.tokens < 1) {
      b.suppressed += 1;
      return -1;
    }
    b.tokens -= 1;
    const suppressed = b.suppressed;
    b.suppressed = 0;
    return suppressed;
  }

  return { take };
}

// One limiter for the whole process: the point is bounding total log
// volume per event kind, whoever triggers it.
const shared = createLogLimiter();

/** console.warn, capped per key. Extra args are passed through. */
export function warnLimited(key, ...args) {
  const suppressed = shared.take(key);
  if (suppressed < 0) return;
  if (suppressed > 0) args.push(`(${suppressed} similar suppressed)`);
  console.warn(...args);
}

/** console.error, capped per key. Extra args are passed through. */
export function errorLimited(key, ...args) {
  const suppressed = shared.take(key);
  if (suppressed < 0) return;
  if (suppressed > 0) args.push(`(${suppressed} similar suppressed)`);
  console.error(...args);
}
