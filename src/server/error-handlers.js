/*
 * Error handling for the HTTP server. A proxy sees dropped connections
 * constantly (a closed tab, an upstream that hangs up); those are classified
 * by network-errors.js, answered quietly where a response is still possible,
 * and never logged. Anything else is a bug and is logged.
 */
import { isIgnorableNetworkError } from './network-errors.js';
import { warnLimited, errorLimited } from './log-limit.js';
import { applyAssetHeaders, securityHeaderLines } from './security-headers.js';

/**
 * A JSON error body: `{ "error": "..." }` with the subresource security
 * headers (see security-headers.js). A HEAD request gets the headers,
 * including the Content-Length the body would have had, and no body.
 */
export function sendJsonError(req, res, status, error) {
  if (res.headersSent) {
    // A partial response cannot be replaced by an error body; cutting the
    // connection is the only honest signal left.
    res.destroy();
    return;
  }
  const body = JSON.stringify({ error });
  // The error replaces whatever response was being built; headers
  // already set for it (a page's CSP, a variant's encoding) must not
  // ride along on the error body. Allow and Retry-After are the
  // exceptions: they belong to the error itself (405 and 429) and
  // are set by its caller.
  for (const name of res.getHeaderNames?.() ?? []) {
    if (name !== 'allow' && name !== 'retry-after') res.removeHeader(name);
  }
  applyAssetHeaders(res);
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

/** Per-request stream errors (a request/response whose peer went away). */
export function watchStreams(req, res) {
  req.on('error', (err) => {
    if (!isIgnorableNetworkError(err)) warnLimited('request-stream', 'Request stream error:', err);
  });
  res.on('error', (err) => {
    if (!isIgnorableNetworkError(err)) warnLimited('response-stream', 'Response stream error:', err);
  });
}

/**
 * Last-resort handler for an error thrown while routing a plain
 * request. `req` is passed through so a HEAD request gets headers
 * only, like every other error response.
 */
export function handleRoutingError(err, res, req = null) {
  if (isIgnorableNetworkError(err)) {
    // The peer is gone either way; leaving the response open would
    // hold the socket until a timeout notices.
    res.destroy();
    return;
  }

  errorLimited('routing', 'Request routing error:', err);
  sendJsonError(req, res, 500, 'internal error');
}

/** Last-resort handler for an error thrown while routing an upgrade. */
export function handleUpgradeError(err, socket) {
  if (!isIgnorableNetworkError(err)) errorLimited('upgrade-routing', 'Upgrade routing error:', err);
  socket.destroy();
}

/** Server-level events: malformed requests and listener errors. */
export function installServerErrorHandlers(server) {
  server.on('clientError', (err, socket) => {
    if (isIgnorableNetworkError(err)) {
      socket.destroy();
      return;
    }

    // Not the error object: for a malformed request Node attaches the raw
    // bytes it received (`rawPacket`), which can hold cookies or credentials.
    // Rate-limited: a client can produce these at line rate.
    warnLimited('client-error', 'clientError:', err.code || err.name, err.message);

    if (socket.writable && !socket.destroyed) {
      const headers = securityHeaderLines().join('\r\n');
      socket.end(`HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n${headers}\r\n\r\n`);
      // A peer that never reads must not hold the socket open.
      setTimeout(() => socket.destroy(), 1000).unref();
    } else {
      socket.destroy();
    }
  });

  server.on('error', (err) => {
    // Before a successful listen the caller owns the failure (start.js
    // treats it as fatal); afterwards an error is logged and the server
    // carries on.
    if (server.listening) console.error('HTTP server error:', err);
  });
}
