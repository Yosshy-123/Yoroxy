/*
 * Process-wide counters for operating the server: how much traffic
 * it carried and how often each limit refused something. Counters
 * only - no client addresses, no destination hosts, no paths - so
 * a snapshot is safe to log whole. There is no HTTP endpoint for
 * them: usage volume is the operator's business, and a public
 * endpoint would hand it to anyone. start.js logs a snapshot on
 * an interval when METRICS_LOG_INTERVAL_SECONDS asks for it,
 * and final snapshots when shutdown begins and when its drain
 * completes, so counters that move during the drain are logged
 * as well as the totals a forced exit would otherwise keep.
 * Counters are cumulative since process start: a snapshot does
 * not reset them, so a rate is the difference between two
 * snapshots. A counter absent from a snapshot has not been
 * touched yet and reads as 0 - the snapshot holds only the
 * counters touched so far, never a zero-filled table.
 *
 * A logged snapshot also carries current-value gauges, named
 * *_current, which are not counters: they say how much is live
 * at the snapshot moment, they are present in every logged
 * snapshot (0 included, unlike an untouched counter), and the
 * difference between two snapshots is a change in level, not a
 * count of events. Without them the counters alone cannot say
 * whether the process is near a cap now - only how often caps
 * have refused since start. The gauges are read from the
 * server and gateway at snapshot time (create-server.js
 * gauges(), wisp-gateway.js gauges()) and merged in by
 * metricsSnapshot(gauges) below; they are not stored here,
 * because the live values already have owners and a second
 * copy kept in step by hand would drift from them.
 *   The four wisp_*_current gauges read 0 from the moment
 *     gateway shutdown begins, not from when the last
 *     connection finishes closing: close() zeroes the totals
 *     it owns as it takes the connections over
 *     (wisp-gateway.js), so a snapshot taken during the
 *     shutdown drain shows them at 0 while sockets are still
 *     closing. The http_*_current gauges below are read from
 *     the sockets themselves and fall as they close.
 *   wisp_connections_current  Wisp connections the gateway
 *     tracks now, against maxWispConnectionsTotal.
 *   wisp_streams_current / wisp_streams_connecting_current
 *     streams holding the aggregate stream budget, and
 *     connecting-budget units in use (a stream in its
 *     connecting phase, plus one per further simultaneous
 *     attempt), against streamLimitGlobal and
 *     connectingLimitGlobal (limits.js).
 *   wisp_queued_bytes_current  queued bytes counted against
 *     the overall byte budget now, unfinished messages still
 *     arriving included (the pause threshold, not every
 *     buffered byte in the process).
 *   http_sockets_current / http_upgrade_only_sockets_current
 *     counted plain-HTTP sockets and upgrade-only sockets now
 *     (create-server.js): with wisp_connections_current, the
 *     three disjoint socket categories the combined ceiling
 *     sums, so their total is the live socket count the
 *     ceiling bounds. A refused upgrade still flushing counts
 *     in whichever of the first two it was admitted as, until
 *     it closes.
 *
 * Counter meanings that are easy to misread:
 *   http_response_<class>xx  a plain-HTTP response that finished,
 *     counted once at its finish event by status class - 304s,
 *     error bodies and upgrade-only refusals included. Upgrade
 *     refusals and clientError answers are not responses in this
 *     sense (wisp_upgrade_rejected_* and http_client_error count
 *     those), and a response cut off before it finished is not
 *     counted at all.
 *   http_client_error  a malformed request answered 400 (431
 *     for an oversized header block, or 429 with Retry-After
 *     past the refusal bucket, counted in
 *     http_refusal_rate_refused as well); one that cannot be
 *     answered on its socket is counted here too but gets no
 *     bare status: behind an answer already closing the
 *     connection, that answer is left to finish and then the
 *     socket ends; behind a keep-alive response still in
 *     flight, or parsed only after the shutdown sweep ended
 *     its socket and the FIN is already sent, the socket is
 *     destroyed so the bare status cannot overtake that
 *     response or be written past the FIN; and a socket no
 *     longer writable is destroyed as it is
 *     (error-handlers.js, create-server.js). A connection
 *     that simply dropped is not counted.
 *   wisp_upgrade_rejected_403_local / _403_origin  the two
 *     causes of a gateway 403, counted alongside the
 *     wisp_upgrade_rejected_403 total they sum to: the local
 *     gate refusing a non-local user in local mode, and the
 *     same-site / ALLOWED_ORIGINS check refusing another
 *     site's page (wisp-gateway.js).
 *   wisp_upgrade_rejected_503_closed / _503_total /
 *     _503_per_client  causes of a 503, counted alongside the
 *     wisp_upgrade_rejected_503 total: shutdown had begun
 *     (the gateway's own closed refusal, and create-server.js
 *     refusing before the gateway import), the total Wisp
 *     connection cap, and - behind a trusted proxy, where a
 *     socket's client is known only at its first request - a
 *     socket past the upgrade-only bound for its forwarded
 *     client (or, counted _503_total, for the total) when it
 *     presents its upgrade (create-server.js
 *     assignForwardedClient). They do not sum to the total: it
 *     also includes an upgrade pipelined behind a response
 *     still in flight and one parsed only after the shutdown
 *     sweep ended its socket, both refused by destroying the
 *     socket with nothing written (create-server.js), and an
 *     upgrade whose wait for the gateway import ran out -
 *     none of those carries a reason counter. The rest are
 *     answered 503, unless the refusal bucket answers a
 *     would-be cap 503 as its 429 instead (below); the closed
 *     503 spends no refusal token and is never masked.
 *   http_socket_refused_<total|per_client>  a socket destroyed
 *     at connect, with no response, past the upgrade-only bound
 *     (create-server.js). Distinct from
 *     http_connection_refused_<total|per_client>: a plain
 *     request or CONNECT refused as upgrade-only, answered
 *     503 - on an admitted upgrade-only socket, or at
 *     forwarded-client assignment past the upgrade-only
 *     bound itself, where the socket keeps the count it was
 *     admitted under (counted HTTP, or the upgrade-only
 *     total) until it closes - or, past the refusal bucket,
 *     a 429 counted in http_refusal_rate_refused instead of
 *     here.
 *   http_socket_dropped_ceiling  a socket Node dropped at
 *     connect, with no response, past the combined maxConnections
 *     ceiling, before the connection handler saw it
 *     (create-server.js). Counted only; no address is recorded.
 *   http_socket_refused_drain  a socket destroyed at connect,
 *     with no response, because shutdown was draining and the
 *     listening socket was still open for in-flight work
 *     (create-server.js). Distinct from http_drain_refused: a
 *     request on a socket admitted before close, answered 503.
 *   http_drain_refused  a plain request refused because
 *     shutdown was draining and its socket had no (or no
 *     remaining) drain admission: answered 503, which also
 *     counts in http_response_5xx like any finished
 *     response, or - parsed only after the shutdown sweep
 *     ended its socket, the FIN already sent - read and
 *     discarded with no answer and no finished-response
 *     count (create-server.js handlePlainRequest). A CONNECT
 *     refused by the drain counts here too, but its bare 503
 *     is not a finished response and counts in no
 *     http_response_* class (http_connect_refused below); a
 *     CONNECT parsed after that FIN is destroyed with
 *     nothing written and counts here and in
 *     http_connect_refused, and in no http_response_* class.
 *   http_response_flush_stall  a plain-HTTP socket destroyed
 *     because its buffered response bytes made no flushing
 *     progress for the stall window (create-server.js
 *     checkResponseFlush): the reader stopped draining. A slow
 *     reader that keeps progressing is never counted here, and
 *     the cut response counts in no http_response_* class.
 *   http_static_bytes_sent  page and static entry body bytes
 *     flushed to clients (static-routes.js), in the encoding
 *     sent, counted as each write flushes: a body cut off
 *     mid-write counts the slices that flushed and not the
 *     rest, and headers, error bodies, redirects, 304s and
 *     HEAD answers count nothing. These bytes are not
 *     proxied bytes and the per-client byte rate does not
 *     charge them (config.js MAX_CLIENT_BYTES_PER_SECOND);
 *     this counter is where that volume is visible, apart
 *     from bytes_to_client, which counts proxied bytes only.
 *   http_connect_refused  a CONNECT request refused by the
 *     connect listener (create-server.js), whatever answered
 *     it: the ordinary bare 405, a drain bare 503 or the
 *     after-FIN destroy below (each counted in
 *     http_drain_refused as well), an upgrade-only bare 503
 *     (counted in http_connection_refused_* as well) or its
 *     refusal-bucket bare 429 (counted in
 *     http_refusal_rate_refused as well), an admission refusal
 *     in the bare shape - a rate 429, a target or Host 400, an
 *     unsupported-version 505, a local-mode 403, counted in http_rate_refused /
 *     http_local_refused as well where the plain path counts
 *     those - an unknown Expect's bare 417 (counted in
 *     http_expectation_refused as well), a bare 500 when
 *     admission itself throws, or a socket destroyed
 *     with nothing written because a plain response was still
 *     in flight ahead of it, or because it was parsed only
 *     after the shutdown sweep ended its socket and the FIN
 *     was already sent. Never a finished response, so never
 *     in http_response_*.
 *   http_refusal_rate_refused  an answered refusal that never
 *     reached admission - a malformed request (counted in
 *     http_client_error as well), a plain request or CONNECT
 *     refused as upgrade-only - on an admitted upgrade-only
 *     socket, or at assignment past the bound itself (a
 *     CONNECT counted in http_connect_refused as well) -
 *     answered 429 with
 *     Retry-After because the socket address's refusal bucket
 *     was empty, instead of its own status (create-server.js,
 *     error-handlers.js). A masked upgrade-only refusal counts
 *     here and not in http_connection_refused_*; a masked
 *     upgrade refusal is wisp_upgrade_rejected_429_refusal_rate
 *     instead. The plain 429 also counts in http_response_4xx
 *     when it finishes; the bare ones count in no
 *     http_response_* class.
 *   http_expectation_refused  a request whose Expect this
 *     server does not understand, answered 417: in the
 *     ordinary JSON error shape on the plain paths
 *     (create-server.js servePlainRequest, whichever entry
 *     Node emitted it through), bare on a CONNECT (counted in
 *     http_connect_refused as well). The plain 417 also counts
 *     in http_response_4xx when it finishes; a refusal ahead
 *     of either - a drain 503, an upgrade-only refusal, a rate 429, a
 *     target or Host 400, an unsupported-version 505, a
 *     local-mode 403 - counts there
 *     instead and not here. An upgrade's 417 is
 *     wisp_upgrade_rejected_417, not this counter.
 *   http_requests_dropped_cap  a complete plain request past
 *     the per-socket request cap that Node parsed and dropped
 *     (create-server.js dropRequest), counted once per such
 *     request. Node queues its own bare 503 for each - no
 *     security headers, no JSON body - but there is no
 *     response object, so none counts in http_response_5xx,
 *     and the socket's ending once the admitted responses
 *     finish may cut queued 503s before they reach the
 *     client: this counter records the drops, not 503s
 *     delivered. Each drop spends a refusal-bucket token, and
 *     past that bucket its socket is destroyed instead of
 *     answering 429 - the bare 503 is Node's - so those drops
 *     count here and not in http_refusal_rate_refused. Excess
 *     in later chunks is never parsed (the socket is paused at
 *     the cap, and destroyed past the bucket) and counts
 *     nothing here, except past the cap while plain requests
 *     parsed after a shutdown FIN are being discarded: those
 *     emissions still count against Node's cap, the bare 503
 *     cannot be written past the FIN, the drop counts here,
 *     and it spends no bucket token.
 *   wisp_upgrade_rejected_429_cap / _429_rate /
 *   _429_refusal_rate  the causes of an upgrade 429, counted
 *     alongside the wisp_upgrade_rejected_429 total they sum
 *     to: the per-client simultaneous-connection cap
 *     (effectiveCap, limits.js), the per-client
 *     connection rate, and the refusal bucket
 *     (create-server.js) - a refusal of any other status,
 *     answered 429 instead once the socket address's refusal
 *     bucket is empty, counted here and not under the status
 *     it would have had. A malformed handshake refused 400
 *     (or 426 for a presented unsupported
 *     Sec-WebSocket-Version, or 417 for an Expect this server
 *     does not understand on an otherwise well-formed
 *     handshake, counted in wisp_upgrade_rejected_417, or 505
 *     for an HTTP version this server does not speak, counted
 *     in wisp_upgrade_rejected_505) is judged before the
 *     gateway's admission, spends no connection-rate budget,
 *     and counts in none of the three unless the refusal
 *     bucket itself answers it.
 *   static_prewarm_failed  the idle-time pre-compression of
 *     the large static bodies failed (create-server.js
 *     prewarm): the bodies are then built on first request
 *     instead, as a gate refusal there leaves them. A zlib
 *     failure inside a build counts compression_failed, not
 *     this; this is the prewarm itself failing around them.
 *   compression_gate_refused / compression_failed  a compressed
 *     variant build the process-wide gate refused under load,
 *     versus one zlib failed to build (static-routes.js). They
 *     are counted apart because the first is load working as
 *     designed (identity fallback, retry later) and the second
 *     is a failure to investigate. Counted once per build
 *     attempt, however many requests coalesced onto it, and a
 *     prewarm build refused by the gate counts too.
 *   wisp_handshake_failed  a v2 Wisp handshake that did not
 *     complete, whoever ended it (connection.js setup): the
 *     client's malformed Info packet or silence, its socket
 *     going away, or this server closing the connection during
 *     the handshake - shutdown's 1001, a server-initiated drop.
 *     The upgrade itself had already counted as accepted at the
 *     gateway. Not exclusive with the counter that names the
 *     ending: an oversized or malformed frame during the
 *     handshake counts here and in wisp_transport_close, a
 *     drop for the inbound-queue, control-buffer or
 *     invalid-packet limit here and in that limit's counter.
 *   wisp_upgrade_rejected_500  an upgrade refused with a bare
 *     500 because the gateway import failed before the gateway
 *     was reached, so nothing had been written on its socket
 *     yet (create-server.js); past the refusal bucket that
 *     refusal is answered and counted as its 429 instead. A throw from the gateway's own
 *     handleUpgrade is not counted here and writes nothing:
 *     it may come after the 101 was sent, so its socket is
 *     only destroyed (error-handlers.js handleUpgradeError).
 *   wisp_gateway_import_failed  the idle-time gateway import
 *     after listen failed (create-server.js prewarm). Not
 *     exclusive with wisp_upgrade_rejected_500: an upgrade
 *     still connected when that in-flight import fails counts
 *     its own 500 refusal for the same failure, and a later
 *     first upgrade retries the uncached import and counts its
 *     500 refusal on top of this start-up count if the retry
 *     fails too. One broken gateway can therefore count in
 *     both, more than once in the second. An upgrade that
 *     disconnected while waiting for the import counts no 500
 *     refusal of its own: there was nobody left to refuse
 *     (create-server.js).
 *   wisp_transport_close  a WebSocket error event - the
 *     receiver rejecting an oversized (maxPayload) or malformed
 *     frame, or a sender failure - on a connection this server
 *     had not already closed, and not an ignorable network
 *     error (websocket.js). A drop this server decided itself
 *     (control-buffer, inbound-queue, pong-deadline, invalid
 *     packets, idle) counts under its own counter instead, and
 *     the error echoing it counts nothing here. A frame that
 *     ends a v2 handshake this way also counts
 *     wisp_handshake_failed (above), as does a server-initiated
 *     drop during one under its own counter: the handshake
 *     counter is not exclusive with any of them.
 *   wisp_control_buffer_close  outstanding control frames past
 *     their cap, pong replies included: a pong reply crossing
 *     a cap other control frames filled counts here, not
 *     separately.
 *   wisp_post_close_flood_close  traffic past the post-close
 *     flood bounds - a burst of frame events, or the inbound
 *     queue byte limit in discarded bytes - after the
 *     connection had already ended, terminated instead of
 *     being parsed until the close grace deadline
 *     (websocket.js). The ending that preceded it counts
 *     under its own counter where it has one; this counts
 *     the flood cut, once per connection.
 *   wisp_send_failed  one frame (a pong reply included) whose
 *     handover to the WebSocket threw instead of flushing or
 *     failing through its callback (websocket.js send): its
 *     reservation is returned and the frame is dropped, but
 *     the connection is not closed by this alone.
 *   wisp_close_packet_failed  one stream CLOSE announcement
 *     whose sending threw (connection.js send_close_packet),
 *     counted and logged there: most callers do not await the
 *     announcement, so the failure is settled where it
 *     happens instead of rejecting into a caller that never
 *     held the promise. The stream or refusal it announced
 *     is already settled; a frame the WebSocket handover
 *     itself refused is wisp_send_failed above, not here.
 *   wisp_routing_error  one packet that parsed but whose
 *     routing threw (connection.js run): an internal error,
 *     counted and logged apart, the packet dropped and the
 *     connection kept. A packet that does not parse is not
 *     here; it is invalid_packet, as is every other protocol
 *     violation note_invalid counts.
 *   stream_throttled_close / stream_idle_close  one stream
 *     closed by this server's own queue/budget limit
 *     (ConnThrottled) or idle timeout (TransferTimeout),
 *     counted but not logged (connection.js). An upstream
 *     reset or a stream task error counts in neither.
 *   stream_opened  a Wisp stream whose TCP connection was
 *     established and still registered when establishment was
 *     counted. A stream still registered when its DNS or
 *     connect fails is stream_failed instead; a destination
 *     refused by the filter after lookup, while the stream is
 *     still registered, is stream_refused_destination. The
 *     three are disjoint, but they do not exhaust an admitted
 *     CONNECT: one the client closes while it is resolving or
 *     connecting (or before establishment is counted) is
 *     counted in none of them.
 *   stream_refused_budget  a CONNECT refused ConnThrottled by
 *     the gateway's aggregate stream budget (connection.js
 *     create_stream), with its three caps mixed in the one
 *     counter: the global stream limit, the per-client stream
 *     cap (stepped down as the global fills), and the
 *     per-client-per-host cap are not distinguished, so a rise
 *     here does not say which cap bound. The connecting budget
 *     is the separate stream_refused_connecting_budget, and a
 *     per-connection stream limit is stream_refused_limit.
 *   dns_lookup  one per resolver attempt started (net.js
 *     lookup_ip): the caller that starts a lookup counts it,
 *     callers joining the same in-flight lookup count nothing,
 *     and a literal IP address and a cache hit count nothing.
 *     It is counted before the attempt, so an attempt that
 *     then fails - the resolver's failure, a timeout, or the
 *     lookup queue refusing it before the resolver ran -
 *     counts here and in dns_lookup_failure (or
 *     dns_lookup_refused_local for the local failures).
 *   dns_cache_hit  one per lookup_ip call served from an
 *     unexpired cached success, per caller: joining an
 *     in-flight lookup is not a hit, a literal IP is not a
 *     hit, and a cached failure served the same way is
 *     dns_cache_hit_failure instead.
 *   byte_rate_pause  one per chunk, in either direction,
 *     whose per-client byte-rate wait was positive
 *     (connection.js tcp_to_ws / ws_to_tcp), counted before
 *     the wait: a chunk whose stream closes during the wait
 *     still counts, and a transfer of many chunks counts many
 *     times. Upstream chunks discarded after a client CLOSE
 *     count here too: they wait out the same rate. Proxied
 *     DATA discarded without a stream task taking it is
 *     charged to the rate without waiting (connection.js
 *     charge_discarded_bytes, bytes_discarded below), so it
 *     counts nothing here. It is not a duration, a byte count,
 *     or a per-connection count.
 *   bytes_discarded  proxied bytes discarded undelivered,
 *     charged to the client's byte rate: without waiting
 *     (connection.js charge_discarded_bytes) for client DATA
 *     for a gone or draining stream, past the send-queue
 *     limit, still queued toward the destination or unrouted
 *     in the inbound queue at teardown, consumed by a failed
 *     v2 handshake, an unfinished inbound message at its
 *     estimated wire size, and upstream bytes still queued
 *     toward the client or unread in the destination socket's
 *     readable buffer at teardown, a losing, failed or
 *     deadline-cut connect attempt's included (net.js; bytes
 *     still in the kernel's receive buffer were never pulled
 *     and are not counted); and, counted here without a second
 *     charge (connection.js count_discarded_bytes), a chunk a
 *     stream task took and charged, then discarded - the
 *     stream closed during its byte-rate wait, the destination
 *     send failed, the frame could not be handed to the
 *     client, or its flush failed after handover. Bytes
 *     discarded past one burst of byte-rate debt are counted
 *     here but charged nothing further at that rate
 *     (rate-limit.js chargeDiscarded), and bytes discarded
 *     after gateway shutdown begins are counted here but
 *     take on no byte-rate debt either: the budget is shut
 *     and its limiter disposed (wisp-gateway.js close), so
 *     there is no later traffic of this process for a debt
 *     to delay.
 *     Counted apart from bytes_to_client /
 *     bytes_from_client, which count delivered bytes only.
 *     Upstream bytes read after a client CLOSE are not here:
 *     they wait out the rate and count in
 *     bytes_discarded_after_client_close below instead, so
 *     the two counters do not overlap.
 *   bytes_discarded_after_client_close  upstream bytes read
 *     after the client closed the stream and discarded
 *     instead of sent, while its queued DATA drains to the
 *     destination (connection.js tcp_to_ws), including a
 *     chunk dropped at handover because the CLOSE arrived
 *     during its byte-rate wait. Counted apart from
 *     bytes_to_client, which counts delivered bytes only:
 *     these bytes were pulled from the destination at the
 *     client's request and charged to its byte rate, but
 *     never reached the client.
 *   wisp_upgrade_accepted  an upgrade that passed gateway
 *     admission, counted before routing: a WebSocket or v2
 *     handshake that then fails still counts here (and in
 *     wisp_handshake_failed), so this is admissions, not
 *     established connections.
 *   forwarded_chain_<chain>_<status>  a forwarding chain
 *     disagreeing with TRUSTED_PROXY on a well-formed Wisp
 *     upgrade past the local gate, one per issue, also
 *     logged (wisp-gateway.js). Plain HTTP requests fall
 *     back the same way uncounted, so absence here does not
 *     say the deployment matches its configuration.
 *   connect_rate_refused / stream_refused_request  a
 *     CONNECT refused ConnThrottled because the CONNECT
 *     bucket was empty (a blocked or duplicate-draining
 *     CONNECT included), versus one refused for its request
 *     itself: invalid stream info (uncharged, also counted
 *     invalid_packet) or a blocked destination the bucket
 *     did charge. A blocked CONNECT past the bucket counts
 *     only in the first; budget and limit refusals count
 *     in neither (stream_refused_* above).
 *   http_header_deadline / http_upgrade_only_timeout  a
 *     socket destroyed at the header deadline: an incomplete
 *     plain request still outstanding, versus an
 *     upgrade-only socket that presented no upgrade in the
 *     window (create-server.js). Same window; whichever
 *     fires first destroys the socket, so one ending counts
 *     in one of them, not both.
 *   wisp_idle_close / wisp_pong_deadline_close /
 *   wisp_invalid_close / wisp_inbound_queue_close  a
 *     connection this server dropped for idleness (no
 *     streams, graceful 1001), no pong within the deadline,
 *     too many invalid packets in the window, or an inbound
 *     queue past its byte limit. Each also has a
 *     rate-limited log line; none is wisp_transport_close.
 */

const counters = new Map(); // name -> number

export function count(name, amount = 1) {
  counters.set(name, (counters.get(name) || 0) + amount);
}

/*
 * A plain-object copy of every counter touched so far, with
 * the current-value gauges the caller read (above) merged in
 * when given: one object for the log line, sorted by name so
 * two snapshots diff cleanly. Gauges win a name collision -
 * there is none, counters never carry the _current suffix -
 * and resetMetrics below does not touch them, not owning them.
 */
export function metricsSnapshot(gauges = {}) {
  return Object.fromEntries(
    [...counters.entries(), ...Object.entries(gauges)]
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** Test support: counters are process-wide and otherwise only grow. */
export function resetMetrics() {
  counters.clear();
}
