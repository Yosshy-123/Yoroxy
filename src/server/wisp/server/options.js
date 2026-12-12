// Wisp server limits. Only settings the server actually reads live here;
// per-connection permission to reach local destinations is decided by
// src/server/wisp-gateway.js and carried on the connection object.
export const options = {
  // streams per connection: total, and per destination host
  stream_limit_total: 256,
  stream_limit_per_host: 32,

  // DNS answer cache
  dns_ttl: 120, // seconds
  dns_cache_size: 4096,

  // client send window, in packets (CONTINUE flow control)
  send_buffer_size: 128,

  wisp_version: 2,
};
