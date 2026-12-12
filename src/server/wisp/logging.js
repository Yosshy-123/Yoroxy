// Leveled logging for the vendored Wisp server.
//
// Yoroxy patch: the gateway sets the level to WARN, so destinations -
// the visitor's browsing history - are only ever logged at
// info/debug, and the warning / error paths a client can trigger at
// will go through the server-wide rate limiter (log-limit.js).
import { warnLimited, errorLimited } from "../log-limit.js";

export const DEBUG = 0;
export const INFO = 1;
export const WARN = 2;
export const ERROR = 3;
export const NONE = 4;
let log_level = INFO;

function timestamp() {
  const [date, time] = new Date().toJSON().split("T");
  return `[${date.replaceAll("-", "/")} - ${time.split(".")[0]}]`;
}

export function set_level(level) {
  log_level = level;
}

export function debug(...messages) {
  if (log_level > DEBUG) return;
  console.debug(timestamp() + " debug:", ...messages);
}

export function info(...messages) {
  if (log_level > INFO) return;
  console.info(timestamp() + " info:", ...messages);
}

// Rate-limited warning and error for events a client can trigger at
// will, through the one limiter the whole server shares
// (log-limit.js): a burst, then one line per refill interval,
// suppressed lines counted on the next line that goes out. Errors
// are limited too: a failing stream task per packet is still a
// client-triggered log line.
export function warn_limited(key, ...messages) {
  if (log_level > WARN) return;
  warnLimited(key, timestamp() + " warn:", ...messages);
}

export function error(...messages) {
  if (log_level > ERROR) return;
  errorLimited("wisp-error", timestamp() + " error:", ...messages);
}
