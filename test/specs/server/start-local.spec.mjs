/*
 * `npm run start:local` (scripts/start-local.mjs) itself, spawned as a
 * real process: it binds loopback only, proxied connections may reach
 * local addresses, and SIGTERM stops it; the public entry point stops
 * cleanly on SIGINT. Local mode is an argument the
 * entry point passes, so the public entry point stays in normal mode
 * even with LOCAL set in its environment.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';
import { WISP, wispFetch } from '../../support/wisp-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Spawns an entry point on an ephemeral port; resolves { child, ready, output }. */
function spawnEntry(script, env = {}) {
  const child = spawn(process.execPath, [path.join(root, script)], {
    cwd: root,
    env: { ...process.env, PORT: '0', HOST: undefined, LOCAL: undefined, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${script} never listened; output:\n${output}`)), 15000);
    const onData = (d) => {
      output += d.toString();
      const m = /Server Listening on (\d+)/.exec(output);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`${script} exited early (code ${code}, signal ${signal}); output:\n${output}`));
    });
  });
  return { child, ready, output: () => output };
}

function httpStatus(host, port, requestPath = '/container.html', timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: requestPath, timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

describe('server: start:local', () => {
  it('SRV-T7: start:local binds loopback, reaches local targets, and stops on SIGTERM', async () => {
    covers('SRV-T7', ['SERVER-START-LOCAL']);
    const target = http.createServer((_req, res) => res.end('hello'));
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
    const { child, ready } = spawnEntry('scripts/start-local.mjs');
    try {
      const port = await ready;
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'reachable on loopback');

      // Not reachable on a non-loopback interface of this machine.
      const external = Object.values(os.networkInterfaces())
        .flat()
        .find((i) => i && i.family === 'IPv4' && !i.internal);
      if (external) {
        assert.equal(await httpStatus(external.address, port), null, `not reachable on ${external.address}`);
      }

      // Local mode: even a request that looks like it came through a
      // reverse proxy may reach a loopback target through /wisp/.
      const res = await wispFetch(port, '127.0.0.1', target.address().port, {
        host: 'proxy.example.com',
        headers: { 'X-Forwarded-For': '203.0.113.9' },
      });
      assert.match(res.body, /hello/, 'a local target is reachable through the proxy');

      const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
      child.kill('SIGTERM');
      const { code, signal } = await Promise.race([
        exited,
        new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout', signal: null }), 15000)),
      ]);
      assert.notEqual(code, 'timeout', 'SIGTERM stops the process');
      assert.ok(code === 0 || signal === 'SIGTERM', `clean stop (code ${code}, signal ${signal})`);
      assert.equal(await httpStatus('127.0.0.1', port), null, 'the port is closed after SIGTERM');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await new Promise((resolve) => target.close(resolve));
    }
  });

  it('SRV-T7c: the public entry point stops cleanly on SIGINT', async () => {
    covers('SRV-T7c', ['SERVER-SHUTDOWN']);
    // Bound to loopback only so the test itself stays local; the signal
    // handling under test is the lifecycle both entry points install.
    const { child, ready, output } = spawnEntry('index.js', { HOST: '127.0.0.1' });
    try {
      const port = await ready;
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'the server runs');

      const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
      child.kill('SIGINT');
      const { code, signal } = await Promise.race([
        exited,
        new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout', signal: null }), 15000)),
      ]);
      assert.notEqual(code, 'timeout', `SIGINT stops the process; output:\n${output()}`);
      // Exit code 0 with no signal: the lifecycle handler shut the
      // server down. The default SIGINT disposition would report the
      // signal itself and no code.
      assert.equal(signal, null, 'the process exited itself, it was not killed by SIGINT');
      assert.equal(code, 0, 'a clean shutdown exit code');
      assert.equal(await httpStatus('127.0.0.1', port), null, 'the port is closed after SIGINT');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('SRV-T7b: LOCAL in the environment does not enable local mode', async () => {
    covers('SRV-T7b', ['SERVER-START-LOCAL']);
    const target = http.createServer((_req, res) => res.end('hello'));
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
    // The public entry point, with LOCAL=1 in its environment and bound
    // to loopback only so the test itself stays local.
    const { child, ready } = spawnEntry('index.js', { LOCAL: '1', HOST: '127.0.0.1' });
    try {
      const port = await ready;
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'the server runs');
      // A request that looks like it came through a reverse proxy must
      // still be refused a loopback target: normal mode, not local mode.
      const res = await wispFetch(port, '127.0.0.1', target.address().port, {
        host: 'proxy.example.com',
        headers: { 'X-Forwarded-For': '203.0.113.9' },
      });
      assert.equal(res.closeReason, WISP.HOST_BLOCKED, 'a local target is refused despite LOCAL=1');
      assert.doesNotMatch(res.body, /hello/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await new Promise((resolve) => target.close(resolve));
    }
  });
});
