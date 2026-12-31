/*
 * Starts the Yoroxy app server and the target-site fixture server as child
 * processes, waits until both are ready, and tears both down on stop() —
 * so a test run never leaves stray listeners behind.
 *
 * Ports: YOROXY_TEST_APP_PORT / YOROXY_TEST_FIXTURE_PORT pin a port when
 * set; otherwise a free port is allocated per server at startServers()
 * time, so parallel runs on one machine do not collide. The bases actually
 * in use are the { appBase, fixtureBase } startServers() resolves with.
 *
 * Readiness is marker-based, not just "something answered": the app must
 * serve its own container.html and the fixture its own /__test/health
 * route list, so a foreign process holding the port never counts as
 * ready. A child that exits while waiting fails the start immediately,
 * with its captured output attached; a child that exits after
 * readiness, before stop(), is logged with its output at once and
 * fails stop(), so a mid-file death is never only the next test's
 * connection refused.
 *
 * This intentionally uses child_process rather than importing the servers
 * in-process: both entry points install SIGINT/SIGTERM handlers and
 * otherwise assume they own the process lifecycle, so running them as real
 * child processes is the least surprising choice and matches how they run in
 * production/CI. The app is started by start-app.mjs (test configuration),
 * not by index.js (production configuration).
 *
 * Teardown on SIGINT/SIGTERM is the onSignal handler below; a parent
 * killed with SIGKILL runs no handler, so each child also loads
 * parent-death.mjs (--import) and exits when its stdin pipe - held
 * open here, never written - reaches EOF on the parent's death.
 * Without that, a killed run left its server pair behind as orphan
 * listeners.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const appEntry = path.resolve(here, 'start-app.mjs');
const fixtureEntry = path.resolve(here, '../fixtures/target-site/server.mjs');
const parentDeath = path.resolve(here, 'parent-death.mjs');

function pinnedPort(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return null;
  // Decimal digits only, as the production configuration reads its
  // numbers: Number() alone would also accept '0x1f90', '1e4', and
  // surrounding whitespace.
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer port between 1 and 65535, got ${JSON.stringify(raw)}`);
  }
  return port;
}

/** Asks the OS for a currently-free TCP port. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * The two ports to use: pinned where the environment says so, free ports
 * elsewhere, and never the same port twice. A probed port is released
 * before the child binds it, so a race for it surfaces as the child's
 * early exit (EADDRINUSE) rather than a silent wrong-server start.
 */
async function resolvePorts() {
  const pinnedApp = pinnedPort('YOROXY_TEST_APP_PORT');
  const pinnedFixture = pinnedPort('YOROXY_TEST_FIXTURE_PORT');
  if (pinnedApp !== null && pinnedApp === pinnedFixture) {
    throw new Error(`YOROXY_TEST_APP_PORT and YOROXY_TEST_FIXTURE_PORT are both ${pinnedApp}; the app and fixture need distinct ports`);
  }
  let appPort = pinnedApp;
  let fixturePort = pinnedFixture;
  for (let attempt = 0; attempt < 10; attempt++) {
    if (appPort === null) appPort = await freePort();
    if (fixturePort === null) fixturePort = await freePort();
    if (appPort !== fixturePort) return { appPort, fixturePort };
    // Collision between a probed port and the other side: re-probe the
    // unpinned side (at least one side is unpinned here).
    if (pinnedApp === null) appPort = null;
    if (pinnedFixture === null) fixturePort = null;
  }
  throw new Error('could not allocate distinct free ports for the app and fixture servers');
}

/**
 * Polls `url` until `check(response)` accepts it. Rejects at once if
 * `child` exits first, and on timeout otherwise; a response that fails
 * the marker check keeps polling, so a foreign process on the port is
 * reported by the timeout (or by the child's own bind failure) instead
 * of being mistaken for the server under test.
 */
function waitForHttp(url, { label, child, check, expectation, timeoutMs = 30000, intervalMs = 100 }) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      child.removeListener('exit', onExit);
      child.removeListener('close', onExit);
      fn(value);
    };
    const onExit = (code, signal) => {
      settle(reject, new Error(`${label} exited before becoming ready at ${url} (exit code ${code}, signal ${signal})`));
    };
    if (child.exitCode !== null || child.signalCode !== null) {
      onExit(child.exitCode, child.signalCode);
      return;
    }
    // 'close' beside 'exit': a child that could not spawn at
    // all emits 'close' with no 'exit', and waiting on 'exit'
    // alone would hold the start to the readiness timeout
    // instead of failing on the spawn error the output names.
    child.once('exit', onExit);
    child.once('close', onExit);

    const attempt = async () => {
      if (settled) return;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, Math.min(2000, deadline - Date.now()))) });
        if (await check(res)) {
          settle(resolve);
          return;
        }
      } catch (err) {
        // connection refused / not up yet / marker check failed to parse
      }
      if (settled) return;
      if (Date.now() > deadline) {
        settle(reject, new Error(`Timed out waiting for ${label} at ${url} (expected ${expectation})`));
        return;
      }
      timer = setTimeout(attempt, intervalMs);
    };
    attempt();
  });
}

/*
 * How much of a readiness response is read. The markers are at
 * the head of both bodies (the container page is a few KiB
 * whole; the health list starts with its first routes), and
 * the port may be held by a foreign process: reading its body
 * whole would let it make the test worker buffer however much
 * it streams inside the fetch timeout, on every poll. Only
 * the prefix is read, and the rest is cancelled unread.
 * Exported so the test-support spec can pin the bound.
 */
const MARKER_PREFIX_BYTES = 16 * 1024;
export async function readBodyPrefix(res, maxBytes = MARKER_PREFIX_BYTES) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value.subarray(0, maxBytes - size));
      size += Math.min(value.length, maxBytes - size);
    }
  } finally {
    // Whatever is left is not read: cancelling releases the
    // connection instead of draining a body nobody wants. A
    // cancel that itself fails (the stream already errored)
    // must not replace the prefix already read.
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The app is ready only when it serves Yoroxy's own container page. */
async function isAppContainer(res) {
  const body = await readBodyPrefix(res);
  return res.status === 200 && body.includes('<title>Yoroxy</title>') && body.includes('id="ui"');
}

/** The fixture is ready only when its health route lists its routes. */
async function isFixtureHealth(res) {
  const body = await readBodyPrefix(res);
  return res.status === 200
    && /"routes"\s*:\s*\[\s*\{/.test(body)
    && body.includes('"path": "/"');
}

/*
 * Every operator configuration variable (KNOWN_ENV_VARS in
 * src/server/config.js), plus LOCAL, which no entry point
 * reads but whose ambient presence a spec may be judging the
 * ignoring of. An entry point spawned by a spec must not
 * inherit any of them from the caller's environment: an
 * ambient LIMIT_PROFILE=bogus or ALLOWED_DESTINATION_PORTS
 * otherwise changes - or refuses - the child the spec
 * believes it started with defaults, and the failure names
 * the spec, not the environment. The list is restated here
 * because config.js does not export its own; CONS-T8 pins
 * this list against the variables config.js reads, so a
 * variable added there fails there until it stands here.
 */
export const OPERATOR_ENV_VARS = Object.freeze([
  'PORT',
  'HOST',
  'TRUSTED_PROXY',
  'TRUSTED_PROXY_SOURCES',
  'LIMIT_PROFILE',
  'MAX_WISP_CONNECTIONS_PER_CLIENT',
  'MAX_WISP_CONNECTIONS_TOTAL',
  'MAX_CLIENT_BYTES_PER_SECOND',
  'ALLOWED_ORIGINS',
  'ALLOWED_DESTINATION_CIDRS',
  'ALLOW_PRIVATE_DESTINATIONS',
  'ALLOW_LINK_LOCAL_DESTINATIONS',
  'ALLOW_LOOPBACK_DESTINATIONS',
  'ALLOWED_DESTINATION_PORTS',
  'BLOCKED_DESTINATION_PORTS',
  'METRICS_LOG_INTERVAL_SECONDS',
  'LOCAL',
]);

/**
 * This process's environment with every operator variable
 * above removed, then `overrides` applied (an override of
 * undefined removes the name). The one shape every entry
 * spawn in the suite takes its environment from, so a
 * variable a spec sets on purpose is the only operator
 * setting its child sees.
 */
export function operatorFreeEnv(overrides = {}) {
  const env = { ...process.env };
  for (const name of OPERATOR_ENV_VARS) delete env[name];
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

/*
 * How much of a child's output is kept for the failure message.
 * The tail is the diagnostic part (the last lines before a crash
 * or a bind failure); keeping everything would let a server that
 * spews logs grow the test worker's memory without bound for as
 * long as the file runs.
 */
const OUTPUT_TAIL_CHARS = 64 * 1024;

/* Exported, with killAndWait, so the test-support spec can pin
 * the output bound and the kill escalation. */
export function spawnServer(command, args, opts) {
  // stdin is a pipe this process holds open (never written): a
  // child that loaded parent-death.mjs reads its EOF as this
  // process dying. The error swallow is for a child that exits
  // first and breaks the pipe under the holder.
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
  child.stdin.on('error', () => {});
  let output = '';
  const keep = (text) => {
    output = (output + text).slice(-OUTPUT_TAIL_CHARS);
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('error', (err) => keep(`spawn error: ${err.message}\n`));
  child.getOutput = () => output;
  return child;
}

/*
 * spawnSync for a child the test expects to finish on its own. A
 * child killed by the caller's timeout (or one that never started)
 * throws here, naming the timeout, instead of returning a null
 * status a caller could read as an ordinary non-zero exit - or,
 * where a failure exit is the expected outcome, as that failure.
 * A child that exits, with any status, returns its result.
 */
export function runSync(command, args, opts = {}) {
  const run = spawnSync(command, args, opts);
  if (run.error) {
    const what = run.error.code === 'ETIMEDOUT'
      ? `timed out after ${opts.timeout}ms and was killed (${run.signal})`
      : `failed to run: ${run.error.message}`;
    throw new Error(
      `${command} ${args.join(' ')} ${what}\n${run.stderr || run.stdout || ''}`
    );
  }
  return run;
}

/*
 * Watches a server child that has become ready for an exit nobody
 * asked for. Without this, a child dying mid-file surfaces only
 * as the next test's connection refused (or a prompt that never
 * appears), with the child's own output - the crash, the signal,
 * the last log lines - discarded by stop(). The exit is logged
 * at once with that output and recorded, so stop() can fail the
 * file with it even when the tests themselves happened to pass
 * around the death. Armed only after readiness: an exit before
 * that is the start failure (or the port race) startServers
 * already reports and retries, not this. Exported so the
 * test-support spec can pin it.
 */
export function watchForUnexpectedExit(child, label, isStopping) {
  const record = { exit: null };
  child.once('exit', (code, signal) => {
    if (isStopping()) return;
    record.exit = { label, code, signal, output: child.getOutput() };
    console.error(
      `[harness] ${label} exited unexpectedly (exit code ${code}, signal ${signal})` +
      `\n--- ${label} output ---\n${record.exit.output}`
    );
  });
  return record;
}

export function killAndWait(child, graceMs = 3000) {
  // Already exited, by code or by signal: the 'exit' event has
  // fired and will not fire again, so waiting for it would hang.
  // `child.killed` is not that check - it only says a signal was
  // sent, and a child ignoring SIGTERM is still running.
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const escalate = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, graceMs);
    // 'close' beside 'exit', as in waitForHttp: a child that
    // could not spawn emits only 'close', and a wait on 'exit'
    // alone would never resolve for it.
    const done = () => {
      clearTimeout(escalate);
      child.removeListener('exit', done);
      child.removeListener('close', done);
      resolve();
    };
    child.once('exit', done);
    child.once('close', done);
    child.kill('SIGTERM');
  });
}

/**
 * Imperative form: starts both servers and resolves once they're ready,
 * returning { appBase, fixtureBase, stop } with the bases actually in
 * use. Callers control start/stop separately (e.g. one pair of servers
 * shared across many spec files by a single orchestrator).
 */
export async function startServers() {
  /*
   * A probed free port is released before the child binds it, so a
   * parallel worker can claim it in between; that surfaces as the
   * child's EADDRINUSE exit. For an unpinned side the answer is
   * simply to probe again, so a lost race is retried instead of
   * failing the file, including when the other side is pinned. A
   * pinned port is the caller's choice: a collision on it is not
   * retried, which the child's own output names by port.
   */
  const pinned = [pinnedPort('YOROXY_TEST_APP_PORT'), pinnedPort('YOROXY_TEST_FIXTURE_PORT')]
    .filter((port) => port !== null);
  const hasUnpinned = pinned.length < 2;
  for (let attempt = 1; ; attempt++) {
    try {
      return await startServersOnce();
    } catch (err) {
      // A pinned collision is judged narrowly: the child that died
      // before becoming ready, and that child's own output naming
      // the pinned port. The pinned port merely appearing somewhere
      // in the combined message - the other child's output, a
      // timeout line - does not make the collision the pinned
      // side's, and must not suppress the retry an unpinned race
      // would otherwise get.
      const dead = err.message.match(/^(app server|fixture server) exited before becoming ready/);
      const deadOutput = dead
        ? (err.message.split(dead[1] === 'app server' ? '\n--- app output ---\n' : '\n--- fixture output ---\n')[1] ?? '')
            .split('\n--- ')[0]
        : '';
      const pinnedCollision = dead !== null
        && pinned.some((port) => new RegExp(`:${port}(?!\\d)`).test(deadOutput));
      if (!hasUnpinned || pinnedCollision || attempt >= 5 || !/EADDRINUSE/.test(err.message)) throw err;
    }
  }
}

async function startServersOnce() {
  const { appPort, fixturePort } = await resolvePorts();
  const appBase = `http://127.0.0.1:${appPort}`;
  const fixtureBase = `http://127.0.0.1:${fixturePort}`;

  // Operator variables describe a production deployment; the
  // test servers bind loopback on the ports chosen here and
  // must not inherit any of them from the caller's
  // environment (operatorFreeEnv above).
  const app = spawnServer(process.execPath, ['--import', parentDeath, appEntry], {
    cwd: repoRoot,
    env: operatorFreeEnv({ PORT: String(appPort) }),
  });
  const fixture = spawnServer(process.execPath, ['--import', parentDeath, fixtureEntry], {
    env: operatorFreeEnv({ PORT: String(fixturePort) }),
  });

  let stopped = false;
  let exits = []; // armed after readiness, below
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await Promise.all([killAndWait(app), killAndWait(fixture)]);
    const unexpected = exits.find((record) => record.exit !== null)?.exit;
    if (unexpected) {
      throw new Error(
        `${unexpected.label} exited unexpectedly during the run ` +
        `(exit code ${unexpected.code}, signal ${unexpected.signal})` +
        `\n--- ${unexpected.label} output ---\n${unexpected.output}`
      );
    }
  };
  const onSignal = () => {
    stop().finally(() => process.exit(1));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    await Promise.all([
      waitForHttp(`${appBase}/container.html`, {
        label: 'app server',
        child: app,
        check: isAppContainer,
        expectation: 'the Yoroxy container page',
      }),
      waitForHttp(`${fixtureBase}/__test/health`, {
        label: 'fixture server',
        child: fixture,
        check: isFixtureHealth,
        expectation: 'the fixture route list as JSON',
      }),
    ]);
  } catch (err) {
    await stop();
    throw new Error(
      `${err.message}\n--- app output ---\n${app.getOutput()}\n--- fixture output ---\n${fixture.getOutput()}`,
      { cause: err }
    );
  }

  exits = [
    watchForUnexpectedExit(app, 'app server', () => stopped),
    watchForUnexpectedExit(fixture, 'fixture server', () => stopped),
  ];
  return { appBase, fixtureBase, stop };
}
