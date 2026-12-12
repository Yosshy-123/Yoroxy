// Hands a WebSocket upgrade to a Wisp connection.
//
// Yoroxy patch: only the Wisp endpoint itself is served (a query string
// is allowed); the wsproxy mode is not part of this server. Frames are
// capped at 1 MiB and permessage-deflate is off, so a client cannot make
// the server inflate or buffer unbounded frames.

import { WebSocketServer } from "ws";
import * as logging from "../logging.js";
import { options } from "./options.js";
import { ServerConnection, HandshakeError } from "./connection.js";

const MAX_PAYLOAD_BYTES = 1024 * 1024;

const ws_server = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_PAYLOAD_BYTES,
  perMessageDeflate: false,
});

export function routeRequest(request, socket, head, conn_options = {}) {
  conn_options.wisp_version = request.headers["sec-websocket-protocol"] ? options.wisp_version : 1;
  ws_server.handleUpgrade(request, socket, head, (ws) => {
    create_connection(ws, request.url, conn_options);
  });
}

async function create_connection(ws, path, conn_options) {
  // Until AsyncWebSocket installs its handler, an error must not be
  // unhandled; it also covers the close() below.
  ws.on("error", () => {});
  try {
    const pathname = new URL(path, "http://wisp.invalid").pathname;
    if (pathname !== "/wisp/") {
      ws.close();
      return;
    }
    const wisp_conn = new ServerConnection(ws, conn_options);
    await wisp_conn.setup();
    await wisp_conn.run();
  } catch (error) {
    ws.close();
    // A failed handshake is the client's doing and is already counted
    // there; it never earns a stack trace in the log.
    if (error instanceof HandshakeError) return;
    logging.error("Uncaught server error:\n" + (error.stack || error));
  }
}
