/*
 * Error handling for the HTTP server. A proxy sees dropped connections
 * constantly (a closed tab, an upstream that hangs up); those are classified
 * by network-errors.js, answered quietly where a response is still possible,
 * and never logged. Anything else is a bug and is logged.
 */
import http from 'node:http';
import { isIgnorableNetworkError } from './network-errors.js';
import { warnLimited, errorLimited } from './log-limit.js';
import { applyAssetHeaders, securityHeaderLines } from './security-headers.js';
import { count } from './metrics.js';

/**
 * A JSON error body: `{ "error": "..." }` with the subresource security
 * headers (see security-headers.js). A HEAD request gets the headers,
 * including the Content-Length the body would have had, and no body.
 * `stylesheet` carries a stylesheet entry's CORP exception onto an
 * error answering for that entry (static-routes.js sendEntry).
 */
export function sendJsonError(req, res, status, error, { stylesheet = false } = {}) {
  if (res.headersSent) {
    // A partial response cannot be replaced by an error body; cutting the
    // connection is the only honest signal left.
    res.destroy();
    return;
  }
  const body = JSON.stringify({ error });
  // The error replaces whatever response was being built; headers
  // already set for it (a page's CSP, a variant's encoding) must not
  // ride along on the error body. Allow, Retry-After and Connection
  // are the exceptions: they belong to the error itself (405, 429,
  // and an answer that ends the connection - the drain and
  // upgrade-only 503s and every answer to a request carrying a
  // body in create-server.js set Connection: close before
  // calling here) and are set by its caller.
  for (const name of res.getHeaderNames?.() ?? []) {
    if (name !== 'allow' && name !== 'retry-after' && name !== 'connection') res.removeHeader(name);
  }
  applyAssetHeaders(res, { stylesheet });
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(req?.method === 'HEAD' ? undefined : body);
}

/** 404 for anything no route handled. */
export function notFound(req, res) {
  sendJsonError(req, res, 404, 'not found');
}

/**
 * Refuses a raw socket with a bare HTTP status line (no response
 * object exists yet: a refused upgrade, a malformed request) and
 * destroys it as soon as that line has flushed, so the socket's
 * budget count and ceiling slot are held for the flush, not for a
 * fixed linger a client could mass-produce. The timer is only the
 * backstop for a peer that never reads and so never lets the flush
 * complete; a completed flush clears it. `headers` are extra
 * response headers (Allow, Retry-After) beyond the security set
 * every bare refusal carries. The Date header rides along as on
 * every other response this server sends: RFC 9110 requires a
 * sender to generate one in every response.
 */
export function refuseSocket(socket, status, headers = {}, { stylesheet = false } = {}) {
  const extra = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('');
  const security = securityHeaderLines({ stylesheet }).join('\r\n');
  const timer = setTimeout(() => socket.destroy(), 1000);
  timer.unref();
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nDate: ${new Date().toUTCString()}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n${security}\r\n${extra}\r\n`,
    () => {
      clearTimeout(timer);
      socket.destroy();
    },
  );
}

/**
 * Per-request stream errors (a request/response whose peer went away).
 * Code/name only, rate-limited, as on the upgrade and CONNECT
 * sockets (create-server.js): a client can produce these at
 * will, and the error object can carry request details.
 */
export function watchStreams(req, res) {
  req.on('error', (err) => {
    if (!isIgnorableNetworkError(err)) {
      warnLimited('request-stream', 'Request stream error:', err.code || err.name);
    }
  });
  res.on('error', (err) => {
    if (!isIgnorableNetworkError(err)) {
      warnLimited('response-stream', 'Response stream error:', err.code || err.name);
    }
  });
}

/**
 * Last-resort handler for an error thrown while routing a plain
 * request. `req` is passed through so a HEAD request gets headers
 * only, like every other error response.
 */
export function handleRoutingError(err, res, req = null, { stylesheet = false } = {}) {
  if (isIgnorableNetworkError(err)) {
    // The peer is gone either way; leaving the response open would
    // hold the socket until a timeout notices.
    res.destroy();
    return;
  }

  errorLimited('routing', 'Request routing error:', err);
  sendJsonError(req, res, 500, 'internal error', { stylesheet });
}

/*
 * Last-resort handler for an error thrown by the gateway's
 * handleUpgrade. Nothing is written and nothing is counted
 * (metrics.js): the throw may come after the 101 was sent, so
 * a bare status line could land inside an established
 * WebSocket connection; destroying the socket is the only
 * signal that is honest either way. The failures before the
 * gateway is reached - its import failing, a CONNECT's
 * admission throwing - are answered with a bare 500 instead
 * (create-server.js), nothing having been written there.
 */
export function handleUpgradeError(err, socket) {
  if (!isIgnorableNetworkError(err)) errorLimited('upgrade-routing', 'Upgrade routing error:', err);
  socket.destroy();
}

/**
 * Server-level events: malformed requests and listener errors.
 * `destroySilently(socket)` reports whether a plain response is
 * still being written on the socket, or the connection is
 * already closing with an answer that said so (create-server.js
 * owns that accounting); it decides whether a clientError may
 * be answered on the socket at all, below.
 */
export function installServerErrorHandlers(server, destroySilently = () => false) {
  server.on('clientError', (err, socket) => {
    if (isIgnorableNetworkError(err)) {
      socket.destroy();
      return;
    }

    // Not the error object: for a malformed request Node attaches the raw
    // bytes it received (`rawPacket`), which can hold cookies or credentials.
    // Rate-limited: a client can produce these at line rate.
    // No token bucket is charged here, and none could be: the
    // request never parsed, so there is no client identity to
    // charge - behind a trusted proxy the forwarded chain is
    // inside the unparsed bytes and cannot be believed, and
    // charging the connection address would bill the proxy for
    // every visitor. The churn is bounded instead by the
    // socket budgets and ceiling (create-server.js) and by the
    // refusal destroying its socket once flushed, so each
    // malformed request costs a fresh connection.
    warnLimited('client-error', 'clientError:', err.code || err.name, err.message);
    count('http_client_error');
    // A malformed request pipelined behind a plain request
    // whose response is still in flight gets no bare status:
    // written now it would reach the client as if it answered
    // the earlier request, whose response would then be lost
    // or arrive after it - the same refusal shape as an
    // upgrade pipelined behind an in-flight response
    // (create-server.js). Destroying cuts the earlier response
    // off with the connection, and the client retries on a new
    // one; the error is still logged and counted above. A
    // malformed body behind an answer that already said
    // Connection: close (a request carrying a body nobody
    // reads, create-server.js) is the same: the client was
    // told the connection ends with that answer, so a bare
    // 400 after it would be a second answer to a request it
    // was told to retry elsewhere, and destroying is the
    // close it was promised.
    if (destroySilently(socket)) {
      socket.destroy();
      return;
    }
    // No request was parsed here, so no target can be judged a
    // stylesheet entry's and the bare refusal keeps the
    // same-origin CORP default (static-routes.js
    // isStylesheetRequest covers every path that has a target).
    // A method token the parser does not recognise lands here
    // too: it never becomes a request, so it cannot meet the
    // 405/404 a recognised method meets, and re-parsing the
    // request line here to widen the parser's fixed method
    // list would make this server a second parser. An
    // oversized header block is a 431, not a generic 400: the
    // request may be well-formed but for its size, and the client
    // can act on the distinction (RFC 9110 15.5.19).
    const status = err.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400;

    if (socket.writable && !socket.destroyed) {
      // Destroyed as soon as the refusal has flushed
      // (refuseSocket): the socket holds a plain-HTTP budget
      // count and a ceiling slot until it closes.
      refuseSocket(socket, status);
    } else {
      socket.destroy();
    }
  });

  server.on('error', (err) => {
    // Before a successful listen the caller owns the failure (start.js
    // treats it as fatal); afterwards an error is logged and the server
    // carries on. Rate-limited like every other log line a peer can
    // provoke repeatedly, so a recurring listener error cannot own
    // the log.
    if (server.listening) errorLimited('http-server', 'HTTP server error:', err);
  });
}
