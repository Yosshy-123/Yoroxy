/*
 * Process-wide counters for operating the server: how much traffic
 * it carried and how often each limit refused something. Counters
 * only - no client addresses, no destination hosts, no paths - so
 * a snapshot is safe to log whole. There is no HTTP endpoint for
 * them: usage volume is the operator's business, and a public
 * endpoint would hand it to anyone. start.js logs a snapshot on
 * an interval when METRICS_LOG_INTERVAL_SECONDS asks for it.
 */

const counters = new Map(); // name -> number

export function count(name, amount = 1) {
  counters.set(name, (counters.get(name) || 0) + amount);
}

/** A plain-object copy of every counter touched so far. */
export function metricsSnapshot() {
  return Object.fromEntries([...counters.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** Test support: counters are process-wide and otherwise only grow. */
export function resetMetrics() {
  counters.clear();
}
