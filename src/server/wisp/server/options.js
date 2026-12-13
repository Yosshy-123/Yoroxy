// Wisp server limits.
//
// Yoroxy patch: only settings the server actually reads live here,
// with the stream, connecting-stream and queued-byte budgets the
// gateway aggregates per client and overall; per-connection
// permission to reach local destinations is decided by
// src/server/wisp-gateway.js and carried on the connection object,
// not held here.
export const options = {
  // streams per connection: total, and per destination host
  stream_limit_total: 256,
  stream_limit_per_host: 32,
  // aggregate streams: per client (all its connections), per client
  // and destination host, and overall. Per-connection limits alone
  // multiply by the connection caps.
  stream_limit_per_client: 512,
  stream_limit_per_host_per_client: 64,
  stream_limit_global: 4096,
  // the connecting budget, per client and overall. One unit covers a
  // stream's connecting phase (DNS plus its first TCP attempt);
  // every further simultaneous attempt to another address of the
  // same stream spends another unit while it runs. Counting
  // attempts, not only streams, is what bounds the sockets: a name
  // with many addresses cannot fan one stream out into that many
  // sockets beyond this budget, however the attempts stagger.
  connecting_limit_per_client: 128,
  connecting_limit_global: 512,

  // queued bytes counted toward one connection's budget: inbound
  // frames waiting to be routed, per-stream queues in both
  // directions, and unflushed WebSocket sends (control frames
  // included). Crossing the budget pauses the producers (upstream
  // sockets stop reading, new data toward a destination is refused);
  // it is a pause threshold, not a hard cap, so a frame or chunk
  // already in hand can carry the total past it. The same counted
  // total is aggregated per client and overall: the per-connection
  // budget alone multiplies by the connection caps (512 connections
  // x 16 MiB) into gigabytes of queued bytes
  connection_byte_budget: 16 * 1024 * 1024,
  client_byte_budget: 64 * 1024 * 1024,
  global_byte_budget: 256 * 1024 * 1024,
  // a byte-budget pause clears at this fraction of the budget it
  // crossed, at every level (connection, client, overall): resuming
  // the moment one byte drains and pausing again on the next chunk
  // is a busy loop of pause/resume per chunk
  budget_resume_fraction: 0.75,
  // bytes of inbound frames waiting to be routed on one connection.
  // Routing is fast, so a queue this deep means the client is
  // flooding frames faster than they can be consumed
  inbound_queue_limit_bytes: 4 * 1024 * 1024,
  // bytes of unflushed WebSocket sends; senders reserve space before
  // handing a frame over, so the cap holds in aggregate
  send_buffer_limit_bytes: 2 * 1024 * 1024,
  // outstanding control-frame bytes (close / continue / info bypass
  // the send reservation); past this the client is not reading and
  // the connection is terminated
  control_buffer_limit_bytes: 64 * 1024,

  // DNS answer cache, shared by every client: the answer is the
  // resolver's, and the destination policy is applied to it per
  // connection afterwards, so sharing leaks no permission. Answers
  // live longer than failures, so a transient resolver error does
  // not blackhole a name for the full TTL. The resolver gives no
  // TTL of its own through dns.lookup, so these are the cache's:
  // long enough to absorb page-load bursts across clients, short
  // enough that a moved host is re-resolved within minutes (and a
  // failed connect evicts the entry at once, net.js).
  dns_ttl: 120, // seconds, successful answers
  dns_failure_ttl: 10, // seconds, failed lookups
  dns_cache_size: 4096,
  // queueing for a resolver slot and the lookup itself have separate
  // deadlines: a name that waited in the queue still gets a full
  // lookup, and a lookup that hangs does not also burn queue time.
  // The queue holds a shared-NAT burst of page loads; the waiters
  // are granted across clients fairly (net.js).
  dns_queue_timeout_ms: 3_000,
  dns_lookup_timeout_ms: 5_000,
  dns_max_waiters: 512,

  // client send window, in packets (CONTINUE flow control)
  send_buffer_size: 128,

  // A connection holding no streams, and a stream moving no bytes, are
  // closed after this long. Ping replies do not extend either: only
  // stream activity counts. Thirty minutes covers a page left open
  // with long-poll or keep-alive connections that move no bytes for a
  // while; the stream and byte budgets above are what bound memory,
  // so a longer idle window costs sockets, not unbounded state.
  idle_timeout_ms: 30 * 60 * 1000,

  wisp_version: 2,
};
