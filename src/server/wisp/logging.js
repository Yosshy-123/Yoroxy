// SPDX-License-Identifier: LGPL-3.0-or-later

// Logging for the vendored Wisp server.
//
// Destinations - the visitor's browsing history - are never logged.
// Warning and error paths a client can trigger at will go through
// the server-wide rate limiter (log-limit.js), which also formats
// the timestamp and level every rate-limited line carries.
import { warnLimited, errorLimited } from "../log-limit.js";

// Rate-limited warning and error for events a client can trigger at
// will, through the one limiter the whole server shares
// (log-limit.js): a burst, then one line per refill interval,
// suppressed lines counted on the next line that goes out. Errors
// are limited too: a failing stream task per packet is still a
// client-triggered log line.
export function warn_limited(key, ...messages) {
  warnLimited(key, ...messages);
}

export function error(...messages) {
  errorLimited("wisp-error", ...messages);
}

// An error under its own limiter key, so one source's burst does
// not suppress another's lines: the uncaught-error path in
// server/http.js must not be silenced by stream-task errors
// spending the shared "wisp-error" budget, or the other way round.
export function error_limited(key, ...messages) {
  errorLimited(key, ...messages);
}
