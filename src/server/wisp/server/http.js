// SPDX-License-Identifier: LGPL-3.0-or-later

// Hands a WebSocket upgrade to a Wisp connection.
//
// Yoroxy patch: only the Wisp endpoint itself is served (a query string
// is allowed); the wsproxy mode is not part of this server. Frames are
// capped at 1 MiB and permessage-deflate is off, so a client cannot make
// the server inflate or buffer unbounded frames. An unfinished
// message's bytes count toward the byte budgets (websocket.js);
// the receiver's chunk and fragment counts are capped explicitly
// too (below): delivered a byte at a time the pieces are one
// buffered chunk object per byte - the ws defaults (262144
// chunks, 16384 fragments) bound that only at megabytes of heap
// per connection. autoPong is off:
// ws would terminate a connection at 60 pending automatic pongs
// with no log and no counter, so AsyncWebSocket answers pings
// itself under the control-frame cap, where the drop past the
// cap is logged and counted like the other server-initiated
// drops (websocket.js). A frame past maxPayload is rejected by
// the receiver with a 1009 close and an error event, which the
// same wrapper logs and counts. closeTimeout is the wrapper's
// close grace (websocket.js), not the ws default of 30 seconds:
// a graceful close the peer never finishes - including the
// direct ws.close calls below, which no wrapper sees - holds
// its slot for that grace, whichever ending started it.

import { WebSocketServer } from "ws";
import * as logging from "../logging.js";
import { options } from "./options.js";
import { ServerConnection, HandshakeError } from "./connection.js";
import { SOCKET_CLOSE_GRACE_MS } from "../websocket.js";
import { parseRequestTarget } from "../../request-guard.js";
import { WISP_PATH } from "../../wisp-path.js";

const MAX_PAYLOAD_BYTES = 1024 * 1024;
// Buffered receiver chunks and message fragments per connection, the
// same order as the other chunk-object caps (net.js
// RECV_QUEUE_LIMIT_CHUNKS, create-server.js MAX_UNACCOUNTED_CHUNKS).
// A design choice, sized from the largest frame a real client may
// send: a whole 1 MiB frame arriving in MSS-sized segments is about
// 700 chunks (fewer once TCP coalesces them, as it usually does), so
// 1024 admits it with margin, while a byte-at-a-time sender is cut
// (1008) after about a thousand chunk objects instead of the ws
// defaults' hundreds of thousands. The cost is a client whose path
// segments a maximum-size frame below about a kilobyte per segment,
// or fragments one into more than 1024 pieces: its connection is
// closed where the defaults would have buffered it. Fragmented
// messages of ordinary size - the bundled client sends none - are
// nowhere near either cap.
const MAX_BUFFERED_CHUNKS = 1024;
const MAX_FRAGMENTS = 1024;

const ws_server = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_PAYLOAD_BYTES,
  maxBufferedChunks: MAX_BUFFERED_CHUNKS,
  maxFragments: MAX_FRAGMENTS,
  perMessageDeflate: false,
  autoPong: false,
  closeTimeout: SOCKET_CLOSE_GRACE_MS,
});

export function routeRequest(request, socket, head, conn_options = {}) {
  // Any Sec-WebSocket-Protocol at all selects the v2 handshake;
  // the value itself is not interpreted (the gateway has already
  // checked it is a well-formed token list). That loose rule is
  // the specification: the bundled libcurl client sends no
  // subprotocol and speaks v1, and an external v2 client proves
  // it speaks v2 by answering the Info handshake with major
  // version 2 (connection.js), whatever token it announced.
  conn_options.wisp_version = request.headers["sec-websocket-protocol"] ? options.wisp_version : 1;
  // The raw socket, for the wrapper's unfinished-message
  // accounting (websocket.js): the bytes of a message still
  // arriving are measured from its chunks.
  conn_options.rawSocket = socket;
  ws_server.handleUpgrade(request, socket, head, (ws) => {
    create_connection(ws, request.url, conn_options);
  });
}

async function create_connection(ws, path, conn_options) {
  // Until AsyncWebSocket installs its handler, an error must not be
  // unhandled; it also covers the close() below.
  ws.on("error", () => {});
  try {
    // The raw path, absolute-form authority stripped, as the
    // gateway judged it: the URL parser would resolve dot
    // segments the gateway refused, and the two must agree on
    // what the endpoint is.
    const parsed = parseRequestTarget(path);
    const pathname = parsed === null ? null : parsed.target.split("?")[0];
    if (pathname !== WISP_PATH) {
      conn_options.streamBudget?.dispose();
      ws.close();
      return;
    }
    const wisp_conn = new ServerConnection(ws, conn_options);
    // The gateway registers its graceful-shutdown closer here:
    // it tracks the raw socket, but only this connection can
    // send the 1001 close frame and tear its streams down.
    conn_options.onConnection?.(wisp_conn);
    await wisp_conn.setup();
    await wisp_conn.run();
  } catch (error) {
    // Dispose is idempotent: a connection that got far
    // enough to clean up already handed its budget back,
    // and one whose constructor or registration threw
    // never had an owner to do it.
    conn_options.streamBudget?.dispose();
    // A failed handshake closes 1002 protocol error, as
    // connection.js cleanup already asked; anything else here
    // is this server's own failure - the connection's
    // constructor, its registration, setup or run throwing -
    // and closes 1011 internal error, not the normal closure
    // a finished connection gets. A close already in flight
    // (shutdown's 1001, the peer's own) is not overwritten by
    // ws, so an ending already under way keeps its code.
    ws.close(error instanceof HandshakeError ? 1002 : 1011);
    // A handshake that did not complete - the client's
    // malformed Info or silence, or this server closing the
    // connection during it (shutdown, a drop) - is counted as
    // wisp_handshake_failed where it failed (connection.js
    // setup); it never earns a stack trace in the log.
    if (error instanceof HandshakeError) return;
    logging.error_limited("wisp-uncaught", "Uncaught server error:\n" + (error.stack || error));
  }
}
