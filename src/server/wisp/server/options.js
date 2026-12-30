// SPDX-License-Identifier: LGPL-3.0-or-later

// Wisp server limits.
//
// Yoroxy patch: only settings the server actually reads live here.
// The aggregate stream, connecting-stream and queued-byte budgets
// live in src/server/limits.js and are enforced by the gateway;
// per-connection
// permission to reach local destinations is decided by
// src/server/wisp-gateway.js and carried on the connection object,
// not held here.
export const options = {
  // streams per connection: total, and per destination host
  stream_limit_total: 256,
  stream_limit_per_host: 32,
  // queued bytes counted toward one connection's budget: inbound
  // frames waiting to be routed, a message still arriving in
  // the receiver (websocket.js unfinished_bytes), per-stream
  // queues in both directions, chunks a stream task is holding
  // (hold_chunk), and unflushed WebSocket sends (control frames
  // included). Upstream sockets read only into the headroom
  // left under the budget, so they no longer carry the total
  // past it a chunk per stream at a time; the other producers
  // pause or are refused when it is crossed. It is a pause
  // threshold, not a hard cap: a frame already in hand, and
  // the socket buffers under the counted queues, can carry
  // held bytes past it. The same counted
  // total is aggregated per client and overall: the per-connection
  // budget alone multiplies by the connection caps (512 connections
  // x 16 MiB) into gigabytes of queued bytes
  connection_byte_budget: 16 * 1024 * 1024,
  // a byte-budget pause clears at this fraction of the budget it
  // crossed, at every level (connection, client, overall): resuming
  // the moment one byte drains and pausing again on the next chunk
  // is a busy loop of pause/resume per chunk. The inbound read
  // pause for completed frames is the exception: it clears as
  // soon as the total is back under the budget, because it also
  // blocks the connection's pongs and CLOSE packets
  // (connection.js update_budget_read_pause)
  budget_resume_fraction: 0.75,
  // bytes of inbound frames waiting to be routed on one connection
  // before it is terminated. Reading pauses far below this
  // (websocket.js INBOUND_PAUSE_BYTES / INBOUND_PAUSE_FRAMES),
  // so a queue this deep means a single chunk carried it there
  // or the pause could not take effect; routing is fast, so
  // either way the client is flooding frames faster than they
  // can be consumed. A frame is judged against this limit
  // before it is queued, so the queue never holds more than
  // this; it is not judged against connection_byte_budget
  // above, but reading pauses once a byte budget is crossed
  // (connection.js update_budget_read_pause), so the queue
  // carries the counted total past a budget only by what
  // was already in hand when the budget crossed, ordinarily
  // bounded far below this limit by the pauses.
  inbound_queue_limit_bytes: 4 * 1024 * 1024,
  // bytes of unflushed WebSocket sends; senders reserve space before
  // handing a frame over, so the cap holds in aggregate
  send_buffer_limit_bytes: 2 * 1024 * 1024,
  // outstanding control-frame bytes (close / continue / info bypass
  // the send reservation, and pong replies charge the same cap);
  // past this the client is not reading and the connection is
  // terminated
  control_buffer_limit_bytes: 64 * 1024,

  // DNS answer cache, shared by every client: the answer is the
  // resolver's, and the destination policy is applied to it per
  // connection afterwards, so sharing leaks no permission. Answers
  // live longer than failures, so a transient resolver error does
  // not blackhole a name for the full TTL. The resolver gives no
  // TTL of its own through dns.lookup, so these are the cache's:
  // long enough to absorb page-load bursts across clients, short
  // enough that a moved host is re-resolved within minutes (and a
  // connect walk in which every address failed evicts the entry
  // at once, net.js).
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

  // client send window, in packets (CONTINUE flow control). The
  // window counts packets and the send-queue and byte budgets count
  // bytes, so the window alone does not keep a large-packet client
  // inside those budgets: 128 packets of 64 KiB fill the 8 MiB
  // per-stream send queue exactly, and larger packets toward a
  // destination that is not draining are closed ConnThrottled
  // inside the window (connection.js SEND_QUEUE_LIMIT_BYTES, where
  // the trade-off against shrinking this window is spelled out)
  send_buffer_size: 128,

  // A connection holding no streams, and a stream moving no bytes, are
  // closed after this long. Ping replies, stream creation and
  // stream close do not extend either: only bytes moving count.
  // Thirty minutes covers a page left open
  // with long-poll or keep-alive connections that move no bytes for a
  // while; the stream and byte budgets above are what bound memory,
  // so a longer idle window costs sockets, not unbounded state.
  idle_timeout_ms: 30 * 60 * 1000,

  wisp_version: 2,
};
