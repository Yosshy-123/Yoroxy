// Leveled logging for the vendored Wisp server. The gateway sets the
// level to WARN: destinations are the visitor's browsing history and are
// only ever logged at info/debug.

export const DEBUG = 0;
export const INFO = 1;
export const WARN = 2;
export const ERROR = 3;
export const NONE = 4;
let log_level = INFO;

function timestamp() {
  const [date, time] = new Date().toJSON().split("T");
  return `[${date.replaceAll("-", "/")} - ${time.split(".")[0]}]`;
}

export function set_level(level) {
  log_level = level;
}

export function debug(...messages) {
  if (log_level > DEBUG) return;
  console.debug(timestamp() + " debug:", ...messages);
}

export function info(...messages) {
  if (log_level > INFO) return;
  console.info(timestamp() + " info:", ...messages);
}

export function warn(...messages) {
  if (log_level > WARN) return;
  console.warn(timestamp() + " warn:", ...messages);
}

// Rate-limited warning for events a client can trigger at will. Each key
// gets a burst, then one line per refill interval; suppressed lines are
// counted and reported on the next line that goes out.
const WARN_BURST = 10;
const WARN_REFILL_MS = 6_000;
const warn_buckets = new Map();

export function warn_limited(key, ...messages) {
  if (log_level > WARN) return;
  const now = performance.now();
  let bucket = warn_buckets.get(key);
  if (!bucket) {
    if (warn_buckets.size >= 256) warn_buckets.delete(warn_buckets.keys().next().value);
    bucket = { tokens: WARN_BURST, updated: now, suppressed: 0 };
    warn_buckets.set(key, bucket);
  } else {
    bucket.tokens = Math.min(WARN_BURST, bucket.tokens + (now - bucket.updated) / WARN_REFILL_MS);
    bucket.updated = now;
    warn_buckets.delete(key);
    warn_buckets.set(key, bucket);
  }
  if (bucket.tokens < 1) {
    bucket.suppressed += 1;
    return;
  }
  bucket.tokens -= 1;
  if (bucket.suppressed > 0) messages.push(`(${bucket.suppressed} similar suppressed)`);
  bucket.suppressed = 0;
  console.warn(timestamp() + " warn:", ...messages);
}

export function error(...messages) {
  if (log_level > ERROR) return;
  console.error(timestamp() + " error:", ...messages);
}
