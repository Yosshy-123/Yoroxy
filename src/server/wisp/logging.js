// Leveled logging for the vendored Wisp server. The gateway sets the
// level to WARN: destinations are the visitor's browsing history and are
// only ever logged at info/debug.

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

export function warn(...messages) {
  if (log_level > WARN) return;
  console.warn(timestamp() + " warn:", ...messages);
}

export function error(...messages) {
  if (log_level > ERROR) return;
  console.error(timestamp() + " error:", ...messages);
}
