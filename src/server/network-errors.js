/*
 * Classification of "the other side went away" network errors.
 *
 * A proxy sees these constantly: a user closes a tab mid-download, a
 * mobile client loses signal. They are not bugs in this server and
 * must not take it down. Everything else still is a bug and must be
 * loud.
 *
 * No dependencies, so it can be unit-tested without starting the server.
 */

/* Error codes that mean a connection ended or timed out, from the
 * producers this server actually has: the HTTP server's request /
 * response / socket errors, its clientError event (the HPE_ code: the
 * peer closed the socket in the middle of a request), and the TCP
 * sockets of the Wisp gateway. Matched by code only: codes are stable
 * across Node versions, message text is not. */
const IGNORABLE_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  'ECONNABORTED',
  'ETIMEDOUT',
  'HPE_INVALID_EOF_STATE',
]);

export function isIgnorableNetworkError(err) {
  return err !== null && typeof err === 'object' &&
    typeof err.code === 'string' && IGNORABLE_CODES.has(err.code);
}
