// Wisp server limits. Only settings the server actually reads live here;
// per-connection permission to reach local destinations is decided by
// src/server/wisp-gateway.js and carried on the connection object.
export const options = {
  // streams per connection: total, and per destination host
  stream_limit_total: 256,
  stream_limit_per_host: 32,
  // aggregate streams: per client (all its connections) and overall.
  // Per-connection limits alone multiply by the connection caps.
  stream_limit_per_client: 512,
  stream_limit_global: 4096,

  // bytes one connection may hold across every queue at once (inbound
  // frames, per-stream queues both ways, unflushed WebSocket sends)
  connection_byte_budget: 16 * 1024 * 1024,
  // bytes of unflushed WebSocket sends; senders reserve space before
  // handing a frame over, so the cap holds in aggregate
  send_buffer_limit_bytes: 2 * 1024 * 1024,
  // outstanding control-frame bytes (close / continue / info bypass
  // the send reservation); past this the client is not reading and
  // the connection is terminated
  control_buffer_limit_bytes: 64 * 1024,

  // DNS answer cache: answers live longer than failures, so a transient
  // resolver error does not blackhole a name for the full TTL
  dns_ttl: 120, // seconds, successful answers
  dns_failure_ttl: 10, // seconds, failed lookups
  dns_cache_size: 4096,
  dns_lookup_timeout_ms: 5_000,
  dns_max_waiters: 256,

  // client send window, in packets (CONTINUE flow control)
  send_buffer_size: 128,

  // A connection holding no streams, and a stream moving no bytes, are
  // closed after this long. Ping replies do not extend either: only
  // stream activity counts.
  idle_timeout_ms: 10 * 60 * 1000,

  wisp_version: 2,
};
