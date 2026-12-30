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
 *
 * Every entry that goes out begins with a UTC timestamp and its
 * level, formatted here and nowhere else (a stack trace in an
 * entry continues on following lines without one), so a warning
 * from the Wisp server and one from the HTTP server read the
 * same way and the
 * level is in the line itself, not only in which stream it landed
 * on. The start-up, metrics, shutdown and start-up-warning lines
 * (start.js, lifecycle.js) and the entry points' usage error
 * (index.js, scripts/start-local.mjs) are not rate-limited - no
 * client can trigger them at will - but they carry the same
 * timestamp, formatted by timestamp() below, so a log kept
 * without a supervisor's own timestamps still says when the
 * process started, when a snapshot was taken and when it shut
 * down;
 * warnings among them carry the warn level and go to stderr
 * like the rate-limited ones, not to stdout with the
 * informational lines.
 */
const BURST = 10;
const REFILL_MS = 6_000; // one line per 6 s per key after the burst

function createLogLimiter({ now = () => performance.now() } = {}) {
  const buckets = new Map(); // key -> { tokens, updated, suppressed }

  // Returns the number of suppressed lines to report alongside this one,
  // or -1 when this line is suppressed.
  function take(key) {
    const t = now();
    let b = buckets.get(key);
    if (!b) {
      b = { tokens: BURST, updated: t, suppressed: 0 };
      buckets.set(key, b);
    } else {
      b.tokens = Math.min(BURST, b.tokens + (t - b.updated) / REFILL_MS);
      b.updated = t;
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
// volume per event kind, whoever triggers it. Keys are event-kind
// literals in the source, with one built key: the Wisp gateway's
// `forwarded-chain-<chain>-<status>`, where the chain is one of
// the forwarding headers (or 'source') and the status one of the
// values forwardedChainStatus returns (request-guard.js). No key
// is ever client input, so the bucket table is bounded by the
// number of call sites plus those combinations and needs no cap
// of its own.
const shared = createLogLimiter();

// toJSON is UTC; the trailing Z says so, so the line is not
// read as local time. Exported for the un-rate-limited lines
// above, so every log entry's timestamp is this one format.
export function timestamp() {
  const [date, time] = new Date().toJSON().split('T');
  return `[${date.replaceAll('-', '/')} - ${time.split('.')[0]}Z]`;
}

/** console.warn, capped per key. Extra args are passed through. */
export function warnLimited(key, ...args) {
  const suppressed = shared.take(key);
  if (suppressed < 0) return;
  if (suppressed > 0) args.push(`(${suppressed} similar suppressed)`);
  console.warn(`${timestamp()} warn:`, ...args);
}

/** console.error, capped per key. Extra args are passed through. */
export function errorLimited(key, ...args) {
  const suppressed = shared.take(key);
  if (suppressed < 0) return;
  if (suppressed > 0) args.push(`(${suppressed} similar suppressed)`);
  console.error(`${timestamp()} error:`, ...args);
}
