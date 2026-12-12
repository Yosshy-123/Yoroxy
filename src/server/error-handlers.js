/*
 * Error handling for the HTTP server. A proxy sees dropped connections
 * constantly (a closed tab, an upstream that hangs up); those are classified
 * by network-errors.js, answered quietly where a response is still possible,
 * and never logged. Anything else is a bug and is logged.
 */
import { isIgnorableNetworkError, statusForIgnorableError } from './network-errors.js';
import { warnLimited, errorLimited } from './log-limit.js';
import { securityHeaderLines } from './security-headers.js';

/** Express: 404 for anything no route handled. */
export function notFound(_req, res) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(404).json({ error: 'not found' });
}

/** Express error handler (the 4-argument signature is what marks it as one). */
export function expressErrorHandler(err, _req, res, _next) {
  if (res.headersSent) {
    // A partial response cannot be replaced by an error body; cutting the
    // connection is the only honest signal left.
    if (!isIgnorableNetworkError(err)) errorLimited('express', 'Express error:', err);
    res.destroy();
    return;
  }
  if (isIgnorableNetworkError(err)) {
    const status = statusForIgnorableError(err);
    return res.status(status).json({ error: status === 504 ? 'timeout' : 'client closed request' });
  }
  errorLimited('express', 'Express error:', err);
  res.status(500).json({ error: 'internal error' });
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

/** Last-resort handler for an error thrown while routing a plain request. */
export function handleRoutingError(err, res) {
  if (isIgnorableNetworkError(err)) {
    if (res.headersSent) res.destroy();
    return;
  }

  errorLimited('routing', 'Request routing error:', err);

  if (!res.headersSent) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'internal error' }));
  } else {
    res.destroy();
  }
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
      socket.end(`HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n${headers}\r\n\r\n`);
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
