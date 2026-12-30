/*
 * Process lifecycle: signals, last-resort error handling and shutdown.
 * Only start.js (through the entry points) and test/support/start-app.mjs
 * install this; createServer() itself never touches the process.
 */
import { isIgnorableNetworkError } from './network-errors.js';
import { timestamp, warnLimited } from './log-limit.js';

const FORCE_EXIT_MS = 5000;

/*
 * `app` is what createServer() returned. Returns { shutdown }.
 * `onShutdownStart`, when given, runs synchronously once when
 * shutdown begins, before the drain, and `onShutdownEnd` once
 * when the drain settles, resolved or rejected, before the
 * exit: start.js uses both for final metrics snapshots - the
 * first so neither a second signal nor the forced exit below
 * can lose the totals, the second so the counters that moved
 * during the drain are in the log too. A forced exit runs
 * only the first. Either hook failing is logged and does not
 * stop the drain or the exit: a metrics snapshot must not be
 * what keeps the process from shutting down.
 *
 * Continuing after an uncaught exception is unsafe in general (Node's docs
 * recommend restarting), so it is allowed ONLY for a dropped-connection error:
 * those come from a socket that is already gone and leave no shared state
 * half-updated. Anything else is a bug: log it and shut down with exit
 * code 1; the host restarts us. That shutdown is the same graceful
 * drain a signal gets, bounded by the forced-exit timer below rather
 * than an immediate exit: the drain is what closes Wisp connections
 * with code 1001 and lets in-flight HTTP responses finish, and that
 * benefit is worth up to the forced-exit budget even though the
 * process state may be inconsistent - nothing new is admitted while
 * it drains, and a second signal or error forces the exit at once.
 */
export function installLifecycle(app, { proc = process, forceExitMs = FORCE_EXIT_MS, onShutdownStart = null, onShutdownEnd = null } = {}) {
  let shuttingDown = false;

  function runShutdownHook(hook, name) {
    if (!hook) return;
    try {
      hook();
    } catch (err) {
      console.error(`${timestamp()} error: ${name} failed:`, err);
    }
  }

  // `source` names what called shutdown again while a drain was
  // already running, for the forced-exit log line: a second
  // signal and an uncaught error during the drain both force
  // the exit, but only one of them is a signal.
  function shutdown(exitCode = 0, source = null) {
    if (shuttingDown) {
      // A second call while shutdown is in progress means "now":
      // the graceful path has had its chance.
      console.error(`${timestamp()} error:`, source ? `Forced exit on ${source}` : 'Forced exit during shutdown');
      proc.exit(exitCode || 1);
      return;
    }
    shuttingDown = true;
    // The exit code is set now, not only passed to proc.exit
    // when the drain settles: the forced-exit timer below is
    // unref'd, so a drain that never settles and holds no
    // referenced handle lets the process end on its own -
    // and that natural end must carry this shutdown's code,
    // not 0 after an uncaught error.
    proc.exitCode = exitCode;

    console.log(`${timestamp()} Shutting down...`);
    runShutdownHook(onShutdownStart, 'onShutdownStart');

    const forceExitTimer = setTimeout(() => {
      console.error(`${timestamp()} error: Forced exit after shutdown timeout`);
      proc.exit(exitCode || 1);
    }, forceExitMs);
    forceExitTimer.unref();

    app.close().then(
      () => {
        clearTimeout(forceExitTimer);
        runShutdownHook(onShutdownEnd, 'onShutdownEnd');
        proc.exit(exitCode);
      },
      (err) => {
        console.error(`${timestamp()} error: shutdown error:`, err);
        clearTimeout(forceExitTimer);
        runShutdownHook(onShutdownEnd, 'onShutdownEnd');
        proc.exit(1);
      }
    );
  }

  proc.on('uncaughtException', (err) => {
    if (isIgnorableNetworkError(err)) return;
    console.error(`${timestamp()} error: uncaughtException:`, err);
    shutdown(1, 'uncaughtException during shutdown');
  });

  proc.on('unhandledRejection', (reason) => {
    if (isIgnorableNetworkError(reason)) return;
    console.error(`${timestamp()} error: unhandledRejection:`, reason);
    shutdown(1, 'unhandledRejection during shutdown');
  });

  proc.on('SIGINT', () => shutdown(0, 'second signal'));
  proc.on('SIGTERM', () => shutdown(0, 'second signal'));
  proc.on('SIGHUP', () => shutdown(0, 'second signal'));

  /*
   * SIGUSR1 is Node's inspector signal: with no listener for it,
   * Node opens the inspector on 127.0.0.1:9229, an
   * unauthenticated debugging endpoint where connecting is code
   * execution in this process. Anyone who can signal the process
   * is local already, but the endpoint it opens is then reachable
   * through the proxy itself wherever loopback destinations are
   * open to remote clients (ALLOW_LOOPBACK_DESTINATIONS, or a
   * same-site page on this machine) - the signal is local, the
   * exposure it creates is not. So the signal is handled and
   * ignored: registering a listener is what keeps Node from
   * opening the inspector, and the warning says it was received
   * and did nothing, so an operator who sent it expecting a
   * debugger learns why none appeared. Rate-limited like the
   * other warnings: whoever can signal repeatedly can otherwise
   * write a log line per signal. This does not close an
   * inspector the operator opened deliberately with --inspect;
   * destination port 9229 is refused by the proxy either way
   * (filter.js BLOCKED_PORTS), so neither can be reached
   * through it.
   */
  proc.on('SIGUSR1', () => {
    warnLimited('sigusr1', 'SIGUSR1 ignored: the Node inspector is not opened');
  });

  return { shutdown };
}
