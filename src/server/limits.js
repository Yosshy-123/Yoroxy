/*
 * Resource limits, as plain values. The standard profile is the
 * sizing a public deployment runs with; the small profile is the
 * same shape scaled down for a small machine or a handful of
 * users, so the aggregate budgets (streams, connecting streams,
 * queued bytes) stay in proportion to the connection caps instead
 * of being tuned one by one. Individual values can be overridden
 * (see config.js); every value is validated here, whoever set it.
 *
 * Per-client connection and stream caps are sized for clients
 * behind shared NAT (a school or office egress address is one
 * client key for everyone behind it): the aggregate caps, not the
 * per-client ones, are what bound the process, and admission
 * tightens per client as the aggregate fills (effectiveCap
 * below).
 */

const LIMIT_PROFILES = Object.freeze({
  standard: Object.freeze({
    maxWispConnectionsPerClient: 32,
    maxWispConnectionsTotal: 512,
    maxHttpConnections: 1024,
    maxHttpConnectionsPerClient: 256,
    streamLimitPerClient: 512,
    streamLimitPerHostPerClient: 64,
    streamLimitGlobal: 4096,
    connectingLimitPerClient: 128,
    connectingLimitGlobal: 512,
    clientByteBudget: 64 * 1024 * 1024,
    globalByteBudget: 256 * 1024 * 1024,
  }),
  small: Object.freeze({
    maxWispConnectionsPerClient: 16,
    maxWispConnectionsTotal: 128,
    maxHttpConnections: 256,
    maxHttpConnectionsPerClient: 128,
    streamLimitPerClient: 256,
    streamLimitPerHostPerClient: 32,
    streamLimitGlobal: 1024,
    connectingLimitPerClient: 64,
    connectingLimitGlobal: 256,
    clientByteBudget: 32 * 1024 * 1024,
    globalByteBudget: 64 * 1024 * 1024,
  }),
});

/*
 * The one definition of each limit's range: resolveLimits
 * validates overrides against it, and config.js reads the two
 * Wisp connection caps' ranges from it for its environment
 * variables, so the two cannot drift into accepting different
 * values for the same cap.
 */
export const LIMIT_RANGES = Object.freeze({
  maxWispConnectionsPerClient: [1, 65536],
  maxWispConnectionsTotal: [1, 65536],
  maxHttpConnections: [1, 65536],
  maxHttpConnectionsPerClient: [1, 65536],
  streamLimitPerClient: [1, 65536],
  streamLimitPerHostPerClient: [1, 65536],
  streamLimitGlobal: [1, 262144],
  connectingLimitPerClient: [1, 65536],
  connectingLimitGlobal: [1, 65536],
  clientByteBudget: [1024 * 1024, 16 * 1024 * 1024 * 1024],
  globalByteBudget: [1024 * 1024, 64 * 1024 * 1024 * 1024],
});

/*
 * A complete limits object: the named profile (standard unless
 * named) with `overrides` applied. Unknown keys and out-of-range
 * or non-integer values throw, naming the key: a limit that is
 * silently ignored or clamped is a deployment that does not match
 * its configuration.
 */
export function resolveLimits(profile = 'standard', overrides = {}) {
  // Own properties only: a profile or override named __proto__,
  // constructor or toString is unknown, not the inherited member
  // of that name (which would spread to an empty limits object or
  // validate against a non-range).
  const base = Object.hasOwn(LIMIT_PROFILES, profile) ? LIMIT_PROFILES[profile] : undefined;
  if (!base) {
    throw new Error(`unknown limit profile (expected one of: ${Object.keys(LIMIT_PROFILES).join(', ')})`);
  }
  const limits = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    const range = Object.hasOwn(LIMIT_RANGES, key) ? LIMIT_RANGES[key] : undefined;
    if (!range) throw new Error(`unknown limit ${JSON.stringify(key)}`);
    if (!Number.isInteger(value) || value < range[0] || value > range[1]) {
      throw new Error(`${key} must be an integer from ${range[0]} to ${range[1]}`);
    }
    limits[key] = value;
  }
  // A per-client cap above the aggregate cap is not an error - the
  // aggregate simply binds first - but a byte budget per client
  // above the global one would make the client pause unreachable,
  // which is the same shape. Both are left as configured.
  return Object.freeze(limits);
}

/*
 * The per-client cap that applies at a given aggregate fill.
 * Below half full, every client may hold its whole cap (sized
 * for shared NAT, above); from half full the cap steps down
 * (at three quarters and nine tenths likewise), so the
 * remaining connections spread across clients instead of going
 * to whoever already holds the most. Clients above the stepped
 * cap keep what they hold and simply cannot add until the
 * aggregate drains or they close some. A per-client cap at or
 * above the aggregate cap never steps down: configuring it
 * that way waives the per-client restriction and leaves the
 * aggregate as the only ceiling (config.js), so a small
 * deployment that sets both caps to the same number admits
 * that many connections from one client, not half of them.
 * Shared by every per-client cap judged against an aggregate:
 * Wisp connections, streams and connecting units
 * (wisp-gateway.js), the plain-HTTP socket cap and the
 * upgrade-only waiting bound (create-server.js), so a socket
 * waiting to enter the Wisp budget is bounded by the same
 * stepped cap it would meet there.
 */
export function effectiveCap(cap, total, totalCap) {
  if (cap >= totalCap) return cap;
  const fill = totalCap > 0 ? total / totalCap : 1;
  if (fill < 0.5) return cap;
  if (fill < 0.75) return Math.max(1, Math.ceil(cap / 2));
  if (fill < 0.9) return Math.max(1, Math.ceil(cap / 4));
  return Math.max(1, Math.ceil(cap / 8));
}
