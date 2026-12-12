/*
 * Starts the Yoroxy app server and the target-site fixture server as child
 * processes, waits until both are ready, and tears both down on stop() —
 * so a test run never leaves stray listeners behind.
 *
 * Ports: YOROXY_TEST_APP_PORT / YOROXY_TEST_FIXTURE_PORT pin a port when
 * set; otherwise a free port is allocated per server at startServers()
 * time, so parallel runs on one machine do not collide. The bases actually
 * in use are the { appBase, fixtureBase } startServers() resolves with.
 * The APP_PORT / FIXTURE_PORT / APP_BASE / FIXTURE_BASE exports mirror the
 * pinned values before a start and the actual values once startServers()
 * has resolved (null while unpinned and not yet started).
 *
 * Readiness is marker-based, not just "something answered": the app must
 * serve its own container.html and the fixture its own /__test/health
 * route list, so a foreign process holding the port never counts as
 * ready. A child that exits while waiting fails the start immediately,
 * with its captured output attached.
 *
 * This intentionally uses child_process rather than importing the servers
 * in-process: both entry points install SIGINT/SIGTERM handlers and
 * otherwise assume they own the process lifecycle, so running them as real
 * child processes is the least surprising choice and matches how they run in
 * production/CI. The app is started by start-app.mjs (test configuration),
 * not by index.js (production configuration).
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const appEntry = path.resolve(here, 'start-app.mjs');
const fixtureEntry = path.resolve(here, '../fixtures/target-site/server.mjs');

function pinnedPort(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer port between 1 and 65535, got ${JSON.stringify(raw)}`);
  }
  return port;
}

export let APP_PORT = pinnedPort('YOROXY_TEST_APP_PORT');
export let FIXTURE_PORT = pinnedPort('YOROXY_TEST_FIXTURE_PORT');
export let APP_BASE = APP_PORT === null ? null : `http://localhost:${APP_PORT}`;
export let FIXTURE_BASE = FIXTURE_PORT === null ? null : `http://127.0.0.1:${FIXTURE_PORT}`;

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
      fn(value);
    };
    const onExit = (code, signal) => {
      settle(reject, new Error(`${label} exited before becoming ready at ${url} (exit code ${code}, signal ${signal})`));
    };
    if (child.exitCode !== null || child.signalCode !== null) {
      onExit(child.exitCode, child.signalCode);
      return;
    }
    child.once('exit', onExit);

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

/** The app is ready only when it serves Yoroxy's own container page. */
async function isAppContainer(res) {
  const body = await res.text();
  return res.status === 200 && body.includes('<title>Yoroxy</title>') && body.includes('id="ui"');
}

/** The fixture is ready only when its health route lists its routes. */
async function isFixtureHealth(res) {
  const body = await res.text();
  if (res.status !== 200) return false;
  try {
    const parsed = JSON.parse(body);
    return Array.isArray(parsed.routes) && parsed.routes.length > 0;
  } catch (err) {
    return false;
  }
}

function spawnServer(command, args, opts) {
  const child = spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
  const output = [];
  child.stdout.on('data', (d) => output.push(d.toString()));
  child.stderr.on('data', (d) => output.push(d.toString()));
  child.on('error', (err) => output.push(`spawn error: ${err.message}\n`));
  child.getOutput = () => output.join('');
  return child;
}

function killAndWait(child) {
  if (!child || child.killed || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 3000).unref();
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
   * child's EADDRINUSE exit. With unpinned ports the answer is simply
   * to probe again, so a lost race is retried instead of failing the
   * file. Pinned ports are the caller's choice and are not retried.
   */
  const unpinned = pinnedPort('YOROXY_TEST_APP_PORT') === null && pinnedPort('YOROXY_TEST_FIXTURE_PORT') === null;
  for (let attempt = 1; ; attempt++) {
    try {
      return await startServersOnce();
    } catch (err) {
      if (!unpinned || attempt >= 5 || !/EADDRINUSE/.test(err.message)) throw err;
    }
  }
}

async function startServersOnce() {
  const { appPort, fixturePort } = await resolvePorts();
  const appBase = `http://localhost:${appPort}`;
  const fixtureBase = `http://127.0.0.1:${fixturePort}`;

  const app = spawnServer(process.execPath, [appEntry], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(appPort) },
  });
  const fixture = spawnServer(process.execPath, [fixtureEntry], {
    env: { ...process.env, PORT: String(fixturePort) },
  });

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await Promise.all([killAndWait(app), killAndWait(fixture)]);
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
      `${err.message}\n--- app output ---\n${app.getOutput()}\n--- fixture output ---\n${fixture.getOutput()}`
    );
  }

  APP_PORT = appPort;
  FIXTURE_PORT = fixturePort;
  APP_BASE = appBase;
  FIXTURE_BASE = fixtureBase;

  return { appBase, fixtureBase, stop };
}
