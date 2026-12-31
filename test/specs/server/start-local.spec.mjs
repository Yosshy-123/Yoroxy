/*
 * `npm run start:local` (scripts/start-local.mjs) itself, spawned as a
 * real process: it binds loopback only, the local user's proxied
 * connections may reach local addresses while a rebound name is
 * refused, and SIGTERM stops it; the public entry point stops
 * cleanly on SIGINT and SIGHUP, ignores SIGUSR1 without opening
 * the Node inspector, warns at start-up - before listening,
 * so a failed start still shows the warnings - about
 * configuration that allows nothing or restricts nothing,
 * logs final metrics snapshots at shutdown when an interval
 * is configured,
 * and acts on the operator's destination and connection-limit
 * settings, not only names them in the startup log.
 * Local mode is an argument the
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
import { EventEmitter } from 'node:events';
import { installLifecycle } from '../../../src/server/lifecycle.js';
import { WISP, wispAttempt, wispFetch, closeWs } from '../../support/wisp-client.mjs';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { operatorFreeEnv } from '../../support/harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/*
 * parent-death.mjs + a held-open stdin pipe on every entry spawn
 * below: if this test process is killed outright, the child exits
 * with it instead of staying behind as an orphan listener (see
 * support/harness.mjs). The entry's own argv is unchanged.
 */
const parentDeath = path.join(root, 'test/support/parent-death.mjs');

/** Spawns an entry point on an ephemeral port; resolves { child, ready, output }. */
function spawnEntry(script, env = {}, args = []) {
  const child = spawn(process.execPath, ['--import', parentDeath, path.join(root, script), ...args], {
    cwd: root,
    // No ambient operator variable reaches the child
    // (operatorFreeEnv): only what this spec sets stands.
    env: operatorFreeEnv({ PORT: '0', ...env }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  let output = '';
  let stdout = '';
  let stderr = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${script} never listened; output:\n${output}`)), 15000);
    const onData = (d) => {
      output += d.toString();
      const m = /Server Listening on \S+:(\d+) \(/.exec(output);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    child.stdout.on('data', (d) => { stdout += d.toString(); onData(d); });
    child.stderr.on('data', (d) => { stderr += d.toString(); onData(d); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`${script} exited early (code ${code}, signal ${signal}); output:\n${output}`));
    });
  });
  return { child, ready, output: () => output, stdout: () => stdout, stderr: () => stderr };
}

// Spawns an entry point expected to exit on its own; resolves
// { code, signal, output }.
function spawnExpectExit(script, args = [], env = {}) {
  const child = spawn(process.execPath, ['--import', parentDeath, path.join(root, script), ...args], {
    cwd: root,
    env: operatorFreeEnv({ PORT: '0', HOST: '127.0.0.1', ...env }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${script} ${args.join(' ')} did not exit; output:\n${output}`));
    }, 15000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output });
    });
  });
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
  it('SRV-T7: start:local binds loopback, reaches local targets, and stops on SIGTERM', async (t) => {
    const target = http.createServer((_req, res) => res.end('hello'));
    await listenLoopback(target);
    const { child, ready, output } = spawnEntry('scripts/start-local.mjs');
    try {
      const port = await ready;
      // The startup log names the bound host, not only the
      // port, and the limit profile in effect.
      assert.ok(output().includes(`Server Listening on 127.0.0.1:${port} (`),
        `log line names the bound host: ${output()}`);
      assert.ok(output().includes('limitProfile=standard'),
        `log line names the limit profile: ${output()}`);
      assert.ok(output().includes('clientBytesPerSecond=off'),
        `local mode logs the byte rate as off: ${output()}`);
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'reachable on loopback');

      // Not reachable on a non-loopback interface of this machine.
      const external = Object.values(os.networkInterfaces())
        .flat()
        .find((i) => i && i.family === 'IPv4' && !i.internal);
      if (external) {
        assert.equal(await httpStatus(external.address, port), null, `not reachable on ${external.address}`);
      } else {
        // No address to probe: the check does not run in
        // this environment, and the run says so instead of
        // passing it silently.
        t.diagnostic('no non-loopback IPv4 interface on this ' +
          'machine: non-loopback reachability is not checked here');
      }

      // Local mode: the local user may reach a loopback target
      // through /wisp/...
      const res = await wispFetch(port, '127.0.0.1', target.address().port);
      assert.match(res.body, /hello/, 'a local target is reachable through the proxy');
      // ...but a rebound name (foreign Host on a loopback
      // connection) is refused the upgrade and the shell alike,
      // however same-site its Origin looks.
      const rebound = await wispAttempt(port, {
        host: 'proxy.example.com',
        headers: { Origin: 'http://proxy.example.com' },
      });
      assert.equal(rebound.status, 403, 'a rebound Host is refused the local upgrade');
      if (rebound.ws) await closeWs(rebound.ws);
      const shellStatus = await new Promise((resolve, reject) => {
        const req = http.get(
          { host: '127.0.0.1', port, path: '/container.html', headers: { Host: 'proxy.example.com' } },
          (res2) => { res2.resume(); res2.on('end', () => resolve(res2.statusCode)); },
        );
        req.on('error', reject);
      });
      assert.equal(shellStatus, 403, 'a rebound Host is refused the shell');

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
    const target = http.createServer((_req, res) => res.end('hello'));
    await listenLoopback(target);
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

  it('SRV-T7e: the local startup log names the embedding destination classes too', async () => {
    // Local mode opens every class to the local user's
    // same-site connections, but an embedding page there gets
    // only the operator-opened classes; the log must not hide
    // those behind the same-site half.
    for (const [env, expected] of [
      [{}, 'destinationAccess=local-same-site-all+embedding-public-only'],
      [
        { ALLOW_PRIVATE_DESTINATIONS: '1', ALLOW_LOOPBACK_DESTINATIONS: '1' },
        'destinationAccess=local-same-site-all+embedding-loopback+private',
      ],
    ]) {
      const { child, ready, output } = spawnEntry('scripts/start-local.mjs', env);
      try {
        await ready;
        assert.ok(output().includes(expected), `log line carries ${expected}: ${output()}`);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  });

  it('SRV-T7d: the startup log names both destination port lists', async () => {
    // A block list alone, and an allow list with a block list:
    // neither may be hidden behind the other in the log line an
    // operator reads to see what the process picked up.
    for (const [env, expected] of [
      [{ BLOCKED_DESTINATION_PORTS: '8080' }, 'destinationPorts=any-unblocked+blocked-1'],
      [
        { ALLOWED_DESTINATION_PORTS: '80,443', BLOCKED_DESTINATION_PORTS: '8080,8443' },
        'destinationPorts=allow-2+blocked-2',
      ],
      // Built-in blocked ports named in either list are not
      // counted: they change nothing either list says.
      [
        { ALLOWED_DESTINATION_PORTS: '22,5986,80', BLOCKED_DESTINATION_PORTS: '22,3269,5005,5678,8080' },
        'destinationPorts=allow-1+blocked-1',
      ],
      [{ BLOCKED_DESTINATION_PORTS: '22' }, 'destinationPorts=any-unblocked metricsLogIntervalSeconds=0)'],
      [{}, 'destinationPorts=any-unblocked metricsLogIntervalSeconds=0)'],
      // A configured byte rate of 0 is no limit, logged as off
      // like local mode's, and the profile is named.
      [
        { MAX_CLIENT_BYTES_PER_SECOND: '0', LIMIT_PROFILE: 'small' },
        'limitProfile=small',
      ],
      [
        { MAX_CLIENT_BYTES_PER_SECOND: '0' },
        'clientBytesPerSecond=off',
      ],
      // Trusted-proxy sources are named neutrally: ranges
      // covering every address restrict nothing, so the log
      // says they are configured, not that sources are
      // restricted to them.
      [
        { TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: '0.0.0.0/0,::/0' },
        'trustedProxy=1 (sources configured (2 range(s)))',
      ],
      // The metrics interval in effect is named, set or not.
      [
        { METRICS_LOG_INTERVAL_SECONDS: '60' },
        'metricsLogIntervalSeconds=60',
      ],
      [{}, 'metricsLogIntervalSeconds=0'],
    ]) {
      const { child, ready, output } = spawnEntry('index.js', { HOST: '127.0.0.1', ...env });
      try {
        await ready;
        assert.ok(output().includes(expected), `log line carries ${expected.trim()}: ${output()}`);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  });

  it('SRV-T7f: the entry points, scripts, and test entries refuse command-line arguments with usage and exit 2', async () => {
    for (const [script, usage] of [
      ['index.js', 'usage: node index.js (got 2 argument(s))'],
      ['scripts/start-local.mjs', 'usage: node scripts/start-local.mjs (got 2 argument(s))'],
      ['scripts/build-assets.mjs', 'usage: node scripts/build-assets.mjs (got 2 argument(s))'],
      ['scripts/verify-vendor.mjs', 'usage: node scripts/verify-vendor.mjs [--update] (got 2 argument(s))'],
      ['test/support/start-app.mjs', 'usage: node test/support/start-app.mjs (got 2 argument(s))'],
      ['test/fixtures/target-site/server.mjs',
        'usage: node test/fixtures/target-site/server.mjs (got 2 argument(s))'],
    ]) {
      // The usage error counts the arguments without echoing
      // them: an argument can carry a credential.
      const { code, signal, output } = await spawnExpectExit(script, ['--help', 's3cr3t-marker']);
      assert.equal(code, 2, `${script} exits 2 on an argument`);
      assert.equal(signal, null, `${script} exits itself`);
      assert.ok(output.includes(usage), `${script} prints its usage: ${output}`);
      // The two server entry points log like the server: a UTC
      // timestamp and the error level ahead of the usage line.
      // The development scripts are not server logs.
      if (script === 'index.js' || script === 'scripts/start-local.mjs') {
        assert.match(output,
          /^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] error: usage: /m,
          `${script} timestamps its usage error: ${output}`);
      }
      assert.ok(!output.includes('s3cr3t-marker'), `${script} does not echo its arguments: ${output}`);
      assert.doesNotMatch(output, /Server Listening/, `${script} does not start`);
    }
    // The fixture's PORT refusal likewise names no value: the
    // environment value it was handed is not echoed either.
    const portRefusal = await spawnExpectExit(
      'test/fixtures/target-site/server.mjs', [], { PORT: 's3cr3t-marker' });
    assert.equal(portRefusal.code, 2, 'the fixture exits 2 on a non-port PORT');
    assert.ok(portRefusal.output.includes('usage: PORT must be a port number 0-65535'),
      `the fixture prints its PORT usage: ${portRefusal.output}`);
    assert.ok(!portRefusal.output.includes('s3cr3t-marker'),
      `the fixture does not echo PORT: ${portRefusal.output}`);
  });

  it('SRV-T7g: the TRUSTED_PROXY warning is only for an unset variable', async () => {
    // Unset: the operator never made the choice, and the
    // warning says the effective value is 0. Explicit 0 is the
    // choice made and silences it; a set hop count and local
    // mode never warn.
    for (const [script, env, warned] of [
      ['index.js', { HOST: '127.0.0.1' }, true],
      ['index.js', { HOST: '127.0.0.1', TRUSTED_PROXY: '0' }, false],
      ['index.js', { HOST: '127.0.0.1', TRUSTED_PROXY: '1' }, false],
      ['scripts/start-local.mjs', {}, false],
    ]) {
      const { child, ready, output, stdout, stderr } = spawnEntry(script, env);
      try {
        await ready;
        // The warning is written before listening (SRV-T7o),
        // on its own stream; give its chunk a bounded moment
        // to arrive before judging its absence.
        const deadline = Date.now() + 5000;
        while (warned && !output().includes('TRUSTED_PROXY is 0') && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (!warned) await new Promise((r) => setTimeout(r, 250));
        assert.equal(output().includes('TRUSTED_PROXY is 0'), warned,
          `${script} ${JSON.stringify(env)} warning=${warned}: ${output()}`);
        if (warned) {
          // A warning, so stderr with the warn level and a
          // timestamp, like every other warning - not stdout
          // with the listening line (start.js, log-limit.js).
          assert.match(stderr(), /^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] warn: TRUSTED_PROXY is 0/m,
            `the warning is a timestamped warn line on stderr: ${stderr()}`);
          assert.ok(!stdout().includes('TRUSTED_PROXY is 0'),
            `the warning is not on stdout: ${stdout()}`);
          assert.match(stdout(), /^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] Server Listening on /m,
            `the listening line is timestamped too: ${stdout()}`);
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  });

  it('SRV-T7h: the public entry point stops cleanly on SIGHUP, with no metrics line at the default interval', async () => {
    const { child, ready, output } = spawnEntry('index.js', { HOST: '127.0.0.1' });
    try {
      const port = await ready;
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'the server runs');

      // 'close', not 'exit', so the captured output is complete.
      const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
      child.kill('SIGHUP');
      const { code, signal } = await Promise.race([
        closed,
        new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout', signal: null }), 15000)),
      ]);
      assert.notEqual(code, 'timeout', `SIGHUP stops the process; output:\n${output()}`);
      // As with SIGINT (SRV-T7c): the lifecycle handler shut the
      // server down itself, exit 0, rather than the default
      // SIGHUP disposition killing it.
      assert.equal(signal, null, 'the process exited itself, it was not killed by SIGHUP');
      assert.equal(code, 0, 'a clean shutdown exit code');
      assert.equal(await httpStatus('127.0.0.1', port), null, 'the port is closed after SIGHUP');
      // METRICS_LOG_INTERVAL_SECONDS defaults to 0: no interval
      // snapshot and no final snapshots at shutdown either.
      assert.doesNotMatch(output(), / metrics \{/m, `no metrics line at the default interval: ${output()}`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('SRV-T7i: with a metrics interval configured, shutdown logs final snapshots at its start and after the drain', async () => {
    // An hour: no interval snapshot can fire during the test, so
    // the two metrics lines in the output are the final
    // snapshots - one when shutdown begins, one when its drain
    // completes, so counters that move during the drain are
    // logged too.
    const { child, ready, output } = spawnEntry('index.js', {
      HOST: '127.0.0.1', METRICS_LOG_INTERVAL_SECONDS: '3600',
    });
    try {
      const port = await ready;
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'the server runs');
      assert.doesNotMatch(output(), / metrics \{/m, 'no snapshot before shutdown');

      const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
      child.kill('SIGTERM');
      const { code, signal } = await Promise.race([
        closed,
        new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout', signal: null }), 15000)),
      ]);
      assert.equal(signal, null, 'the process exited itself');
      assert.equal(code, 0, `a clean shutdown exit code; output:\n${output()}`);
      // Timestamped like every log line (log-limit.js), so a
      // snapshot kept without a supervisor's timestamps still
      // says when it was taken.
      const lines = [...output().matchAll(/^\[\d{4}\/\d{2}\/\d{2} - \d{2}:\d{2}:\d{2}Z\] metrics (\{.*\})$/gm)];
      assert.equal(lines.length, 2, `exactly two final metrics snapshots: ${output()}`);
      assert.ok(output().indexOf('Shutting down...') < output().indexOf('metrics {'),
        `the first final snapshot follows the shutdown line: ${output()}`);
      for (const line of lines) {
        const snapshot = JSON.parse(line[1]);
        assert.ok(snapshot.http_response_2xx >= 1,
          `each snapshot carries the counters to shutdown: ${line[1]}`);
        // Current-value gauges ride in the same snapshot,
        // present even at 0 where an untouched counter would
        // be absent (metrics.js).
        for (const gauge of [
          'http_sockets_current', 'http_upgrade_only_sockets_current',
          'wisp_connections_current', 'wisp_streams_current',
          'wisp_streams_connecting_current', 'wisp_queued_bytes_current',
        ]) {
          assert.equal(typeof snapshot[gauge], 'number',
            `each snapshot carries the ${gauge} gauge: ${line[1]}`);
        }
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('SRV-T7j: a forced exit during the drain names its source, and the shutdown-start hook already ran', async () => {
    // A fake process and a drain that never completes on its
    // own: the second event forces the exit, and its log line
    // must name that event - an uncaught error during the drain
    // is not a second signal. The shutdown-start hook (the
    // first final metrics snapshot in start.js) runs
    // synchronously when shutdown begins, before the drain, so
    // the forced exit cannot lose it, and it runs once.
    for (const [first, second, arg, expected, unexpected] of [
      ['SIGTERM', 'uncaughtException', new Error('boom'),
        'Forced exit on uncaughtException during shutdown', 'second signal'],
      ['SIGINT', 'unhandledRejection', new Error('boom'),
        'Forced exit on unhandledRejection during shutdown', 'second signal'],
      ['SIGHUP', 'SIGTERM', undefined,
        'Forced exit on second signal', 'during shutdown'],
    ]) {
      const exits = [];
      const logs = [];
      let starts = 0;
      let resolveClose;
      const proc = new EventEmitter();
      proc.exit = (code) => exits.push(code);
      const app = { close: () => new Promise((resolve) => { resolveClose = resolve; }) };
      const originals = { log: console.log, error: console.error };
      console.log = (...args) => logs.push(args.map(String).join(' '));
      console.error = (...args) => logs.push(args.map(String).join(' '));
      try {
        installLifecycle(app, { proc, onShutdownStart: () => { starts++; } });
        proc.emit(first);
        assert.equal(starts, 1, `${first}: the hook ran at shutdown start, before the drain completed`);
        assert.deepEqual(exits, [], `${first}: still draining, no exit yet`);
        proc.emit(second, arg);
        assert.equal(starts, 1, `${second}: the hook did not run again`);
        assert.equal(exits[0], 1, `${second} during the drain forces exit 1`);
        assert.ok(logs.some((line) => line.includes(expected)),
          `${second} is named as the forced-exit source: ${logs.join(' | ')}`);
        assert.ok(!logs.some((line) => line.includes(unexpected)),
          `${second} is not misreported as ${unexpected}: ${logs.join(' | ')}`);
      } finally {
        console.log = originals.log;
        console.error = originals.error;
        // Let the drain settle so the forced-exit timer is
        // cleared; its exit call lands on the fake process.
        resolveClose();
        await Promise.resolve();
        await Promise.resolve();
      }
    }
  });

  it('SRV-T7k: the shutdown-end hook runs before the exit when the drain settles, and not on a forced exit', async () => {
    // The end hook is the second final metrics snapshot in
    // start.js: it must run after the drain - resolved or
    // rejected - and before the exit, so counters that moved
    // during the drain are logged. A forced exit (a second
    // signal, or the drain outlasting its budget) cannot wait
    // for it and runs only the start hook.
    const originals = { log: console.log, error: console.error };
    console.log = () => {};
    console.error = () => {};
    try {
      for (const [label, settle, expected] of [
        ['resolved drain', (resolve) => resolve(), ['start', 'end', 'exit:0']],
        ['rejected drain', (resolve, reject) => reject(new Error('drain failed')), ['start', 'end', 'exit:1']],
      ]) {
        const events = [];
        const proc = new EventEmitter();
        proc.exit = (code) => events.push(`exit:${code}`);
        let settleClose;
        const app = { close: () => new Promise((resolve, reject) => { settleClose = () => settle(resolve, reject); }) };
        installLifecycle(app, {
          proc,
          onShutdownStart: () => events.push('start'),
          onShutdownEnd: () => events.push('end'),
        });
        proc.emit('SIGTERM');
        assert.deepEqual(events, ['start'], `${label}: no end hook before the drain settles`);
        settleClose();
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(events, expected, `${label}: the end hook runs before the exit`);
      }
      for (const label of ['second signal', 'drain timeout']) {
        const events = [];
        const proc = new EventEmitter();
        proc.exit = (code) => events.push(`exit:${code}`);
        const app = { close: () => new Promise(() => {}) };
        installLifecycle(app, {
          proc,
          forceExitMs: 20,
          onShutdownStart: () => events.push('start'),
          onShutdownEnd: () => events.push('end'),
        });
        proc.emit('SIGTERM');
        if (label === 'second signal') proc.emit('SIGTERM');
        else await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual(events, ['start', 'exit:1'], `${label}: a forced exit runs no end hook`);
      }
    } finally {
      console.log = originals.log;
      console.error = originals.error;
    }
  });

  it('SRV-T7k2: a throwing shutdown hook is logged and stops neither drain nor exit', async () => {
    // The hooks log the final metrics snapshots (start.js);
    // one failing must not keep the drain from starting, or
    // the exit from following a settled drain.
    const logs = [];
    const originals = { log: console.log, error: console.error };
    console.log = (...args) => logs.push(args.map(String).join(' '));
    console.error = (...args) => logs.push(args.map(String).join(' '));
    try {
      for (const [label, hooks, expectedLog] of [
        ['start hook', { onShutdownStart: () => { throw new Error('snapshot failed'); } },
          'onShutdownStart failed'],
        ['end hook', { onShutdownEnd: () => { throw new Error('snapshot failed'); } },
          'onShutdownEnd failed'],
      ]) {
        const events = [];
        const proc = new EventEmitter();
        proc.exit = (code) => events.push(`exit:${code}`);
        const app = { close: () => { events.push('drain'); return Promise.resolve(); } };
        installLifecycle(app, { proc, ...hooks });
        proc.emit('SIGTERM');
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(events, ['drain', 'exit:0'],
          `${label}: the drain ran and the process exited`);
        assert.ok(logs.some((line) => line.includes(expectedLog)),
          `${label}: the failure is logged: ${logs.join(' | ')}`);
      }
    } finally {
      console.log = originals.log;
      console.error = originals.error;
    }
  });

  it('SRV-T7l: SIGUSR1 is ignored and does not open the Node inspector', async (t) => {
    // SIGUSR1 is Node's inspector signal: unhandled, it opens
    // an unauthenticated debugging endpoint on 127.0.0.1:9229
    // where connecting is code execution - reachable through
    // the proxy itself in exactly this configuration, loopback
    // destinations open to every client. The lifecycle handler
    // (lifecycle.js) registers for it and ignores it.
    const inspectorBefore = await httpStatus('127.0.0.1', 9229, '/json/list', 1000);
    const { child, ready, output, stderr } = spawnEntry('index.js', {
      HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOW_LOOPBACK_DESTINATIONS: '1',
    });
    try {
      const port = await ready;
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200, 'the server runs');
      child.kill('SIGUSR1');
      const deadline = Date.now() + 5000;
      while (!stderr().includes('SIGUSR1 ignored') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.match(stderr(), /warn: SIGUSR1 ignored: the Node inspector is not opened/,
        `the signal is logged as ignored: ${output()}`);
      assert.equal(child.exitCode, null, 'the process is still running');
      assert.equal(child.signalCode, null, 'SIGUSR1 did not kill it');
      assert.doesNotMatch(output(), /Debugger listening/, `no inspector opened: ${output()}`);
      if (inspectorBefore === null) {
        assert.equal(await httpStatus('127.0.0.1', 9229, '/json/list', 1000), null,
          'nothing answers on the inspector port after SIGUSR1');
      } else {
        // The port answered before the signal, so an answer
        // after it cannot be attributed to this process:
        // that check does not run here, and the run says so
        // instead of passing it silently. The log line and
        // the absence of a Debugger listening line above
        // still stand.
        t.diagnostic('127.0.0.1:9229 answered before SIGUSR1: ' +
          'an answer after it cannot be attributed to this ' +
          'process, so the inspector-port check is not run here');
      }
      assert.equal(await httpStatus('127.0.0.1', port, '/container.html', 10000), 200,
        'the server still serves after SIGUSR1');
      const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
      child.kill('SIGTERM');
      const { code, signal } = await Promise.race([
        closed,
        new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout', signal: null }), 15000)),
      ]);
      assert.equal(signal, null, 'the process exited itself on SIGTERM');
      assert.equal(code, 0, `a clean shutdown exit code; output:\n${output()}`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('SRV-T7m: start-up warns when configuration allows nothing or restricts nothing', async () => {
    // The counts in the listening line are the effective ones;
    // a non-empty list can still allow no reachable
    // destination (ranges wholly in a class that is not opened,
    // or always refused) or no destination port (every port
    // named is built-in blocked or also blocked by the
    // operator), and trusted-proxy sources covering every
    // address of a family restrict no source of that family.
    // All warn on stderr and start anyway. Local mode's
    // same-site connection opens
    // every class, so there the same ranges warn only when an
    // embedding origin is left with nothing, or when even
    // same-site can reach nothing in them.
    for (const [script, env, expected] of [
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_CIDRS: '10.0.0.0/8' },
        'ALLOWED_DESTINATION_CIDRS allows no reachable destination'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_CIDRS: '10.0.0.0/8', ALLOW_PRIVATE_DESTINATIONS: '1' },
        null],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_CIDRS: '169.254.169.254/32', ALLOW_LINK_LOCAL_DESTINATIONS: '1' },
        'ALLOWED_DESTINATION_CIDRS allows no reachable destination'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_CIDRS: '127.0.0.0/8' },
        'ALLOWED_DESTINATION_CIDRS leaves no destination reachable for ordinary clients'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '1', ALLOWED_DESTINATION_CIDRS: '127.0.0.0/8' },
        'ALLOWED_DESTINATION_CIDRS allows no reachable destination: its ranges are reachable only under the same-machine loopback grant, which TRUSTED_PROXY disables'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_CIDRS: '127.0.0.0/8', ALLOW_LOOPBACK_DESTINATIONS: '1' },
        null],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_CIDRS: '8.8.8.0/24' },
        null],
      ['scripts/start-local.mjs',
        { ALLOWED_DESTINATION_CIDRS: '10.0.0.0/8' },
        null],
      ['scripts/start-local.mjs',
        { ALLOWED_DESTINATION_CIDRS: '10.0.0.0/8', ALLOWED_ORIGINS: 'https://embed.example' },
        'ALLOWED_DESTINATION_CIDRS leaves no destination reachable for ALLOWED_ORIGINS embedding pages'],
      ['scripts/start-local.mjs',
        { ALLOWED_DESTINATION_CIDRS: '169.254.169.254/32' },
        'ALLOWED_DESTINATION_CIDRS allows no reachable destination, even for this site'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: '0.0.0.0/0,::/0' },
        'TRUSTED_PROXY_SOURCES covers every address, so it restricts nothing'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: '0.0.0.0/0' },
        'TRUSTED_PROXY_SOURCES covers every IPv4 address, so it restricts no IPv4 source'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: '::/0' },
        'TRUSTED_PROXY_SOURCES covers every IPv6 address, so it restricts no IPv6 source'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: '0.0.0.0/1,128.0.0.0/1' },
        'TRUSTED_PROXY_SOURCES covers every IPv4 address, so it restricts no IPv4 source'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: '10.0.0.0/8' },
        null],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_PORTS: '22,25' },
        'ALLOWED_DESTINATION_PORTS allows no destination port'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_PORTS: '8080', BLOCKED_DESTINATION_PORTS: '8080' },
        'ALLOWED_DESTINATION_PORTS allows no destination port'],
      ['scripts/start-local.mjs',
        { ALLOWED_DESTINATION_PORTS: '22' },
        'ALLOWED_DESTINATION_PORTS allows no destination port'],
      ['index.js',
        { HOST: '127.0.0.1', TRUSTED_PROXY: '0', ALLOWED_DESTINATION_PORTS: '80,443' },
        null],
    ]) {
      const { child, ready, output, stdout, stderr } = spawnEntry(script, env);
      try {
        await ready;
        const deadline = Date.now() + 5000;
        while (expected && !stderr().includes(expected) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (!expected) await new Promise((r) => setTimeout(r, 250));
        if (expected) {
          assert.ok(stderr().includes(expected),
            `${script} ${JSON.stringify(env)} warns on stderr: ${output()}`);
          assert.match(stderr(), /warn: (ALLOWED_DESTINATION_CIDRS|ALLOWED_DESTINATION_PORTS|TRUSTED_PROXY_SOURCES)/,
            `the warning carries the warn level: ${stderr()}`);
          assert.ok(!stdout().includes(expected),
            `the warning is not on stdout: ${stdout()}`);
        } else {
          assert.doesNotMatch(stderr(), /ALLOWED_DESTINATION_CIDRS|ALLOWED_DESTINATION_PORTS|TRUSTED_PROXY_SOURCES covers/,
            `${script} ${JSON.stringify(env)} does not warn: ${output()}`);
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  });

  it('SRV-T7n: operator destination and limit settings act on real connections', async () => {
    // The startup log naming a setting (SRV-T7d/T7e) does not
    // prove start.js handed it to createServer, so each setting
    // below is observed acting on a connection through the
    // public entry point. The fetches carry a non-loopback
    // Host, so the connection is not the local user's and gets
    // no same-machine loopback grant (SRV-T7b): the unblocked
    // loopback target answers only because
    // ALLOW_LOOPBACK_DESTINATIONS opened the class, and the
    // operator-blocked port is refused in that same
    // configuration, so neither answer explains the other.
    const blockedTarget = http.createServer((_req, res) => res.end('hello'));
    const openTarget = http.createServer((_req, res) => res.end('hello'));
    await listenLoopback(blockedTarget);
    await listenLoopback(openTarget);
    const asVisitor = { host: 'proxy.example.com' };
    const { child, ready } = spawnEntry('index.js', {
      HOST: '127.0.0.1', TRUSTED_PROXY: '0',
      ALLOW_LOOPBACK_DESTINATIONS: '1',
      BLOCKED_DESTINATION_PORTS: String(blockedTarget.address().port),
    });
    try {
      const port = await ready;
      const open = await wispFetch(port, '127.0.0.1', openTarget.address().port, asVisitor);
      assert.match(open.body, /hello/,
        'the operator-opened loopback class reaches an unblocked port');
      const blocked = await wispFetch(port, '127.0.0.1', blockedTarget.address().port, asVisitor);
      assert.equal(blocked.closeReason, WISP.HOST_BLOCKED,
        'the operator-blocked destination port is refused');
      assert.doesNotMatch(blocked.body, /hello/);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await new Promise((resolve) => blockedTarget.close(resolve));
      await new Promise((resolve) => openTarget.close(resolve));
    }

    // The limits half of the same wiring, in its own process so
    // the cap of 1 cannot race the fetches above: one held Wisp
    // connection fills MAX_WISP_CONNECTIONS_TOTAL=1 and the
    // next upgrade is refused instead of admitted.
    const limited = spawnEntry('index.js', {
      HOST: '127.0.0.1', TRUSTED_PROXY: '0', MAX_WISP_CONNECTIONS_TOTAL: '1',
    });
    try {
      const port = await limited.ready;
      const first = await wispAttempt(port);
      assert.equal(first.status, 101, 'the first Wisp connection is admitted');
      try {
        const second = await wispAttempt(port);
        assert.equal(second.status, 503,
          'a second connection past MAX_WISP_CONNECTIONS_TOTAL=1 is refused');
        if (second.ws) await closeWs(second.ws);
      } finally {
        await closeWs(first.ws);
      }
    } finally {
      if (limited.child.exitCode === null && limited.child.signalCode === null) {
        limited.child.kill('SIGKILL');
      }
    }
  });

  it('SRV-T7o: start-up warnings precede listening, and a failed start still shows them', async () => {
    // Warnings printed from the listening callback were lost
    // exactly when the start failed: a mistyped variable name
    // beside an invalid PORT, or beside a listen error, drew
    // no typo warning at all. All three warning kinds - the
    // typo, the configuration that allows nothing, the unset
    // TRUSTED_PROXY - now precede the failure they may
    // explain, on stderr.
    const invalid = await spawnExpectExit('index.js', [], {
      PORT: 'abc', TRUSTED_PROXYY: '1',
    });
    assert.equal(invalid.code, 1, 'an invalid PORT still refuses the start');
    assert.ok(invalid.output.indexOf('warn: TRUSTED_PROXYY is not a configuration variable') !== -1,
      `the typo is warned about despite the invalid configuration: ${invalid.output}`);
    assert.ok(
      invalid.output.indexOf('warn: TRUSTED_PROXYY') <
        invalid.output.indexOf('error: Invalid configuration'),
      `the typo warning precedes the refusal: ${invalid.output}`);
    assert.doesNotMatch(invalid.output, /Server Listening/);

    // A listen failure, made deterministic by holding the
    // port: the warnings precede the listen error, in the
    // order they are judged.
    const holder = spawnEntry('index.js', { HOST: '127.0.0.1', TRUSTED_PROXY: '0' });
    try {
      const port = await holder.ready;
      const refused = await spawnExpectExit('index.js', [], {
        HOST: '127.0.0.1', PORT: String(port),
        TRUSTED_PROXY: undefined, TRUSTED_PROXYY: '1',
        ALLOWED_DESTINATION_PORTS: '22',
      });
      assert.equal(refused.code, 1, 'a taken port still refuses the start');
      const at = (text) => refused.output.indexOf(text);
      assert.ok(at('warn: TRUSTED_PROXYY') !== -1, `the typo warns: ${refused.output}`);
      assert.ok(at('warn: ALLOWED_DESTINATION_PORTS allows no destination port') !== -1,
        `the configuration warning warns: ${refused.output}`);
      assert.ok(at('warn: TRUSTED_PROXY is 0') !== -1,
        `the unset TRUSTED_PROXY warns: ${refused.output}`);
      assert.ok(
        at('warn: TRUSTED_PROXYY') < at('warn: ALLOWED_DESTINATION_PORTS') &&
        at('warn: ALLOWED_DESTINATION_PORTS') < at('warn: TRUSTED_PROXY is 0') &&
        at('warn: TRUSTED_PROXY is 0') < at('error: Cannot listen'),
        `every warning precedes the listen error: ${refused.output}`);
      assert.doesNotMatch(refused.output, /Server Listening/);
    } finally {
      if (holder.child.exitCode === null && holder.child.signalCode === null) {
        holder.child.kill('SIGKILL');
      }
    }
  });

  it('SRV-T7p: shutdown sets the exit code when it begins, not only when the drain settles', async () => {
    // The forced-exit timer is unref'd, so a drain that never
    // settles and holds no referenced handle lets the process
    // end on its own; that natural end carries proc.exitCode.
    // Set only in the drain's settlement, an uncaught error
    // whose drain hung could still end the process with 0.
    const originals = { log: console.log, error: console.error };
    console.log = () => {};
    console.error = () => {};
    try {
      for (const [event, arg, expected] of [
        ['uncaughtException', new Error('boom'), 1],
        ['unhandledRejection', new Error('boom'), 1],
        ['SIGTERM', undefined, 0],
      ]) {
        const exits = [];
        const proc = new EventEmitter();
        proc.exit = (code) => exits.push(code);
        let resolveClose;
        const app = { close: () => new Promise((resolve) => { resolveClose = resolve; }) };
        installLifecycle(app, { proc });
        proc.emit(event, arg);
        assert.equal(proc.exitCode, expected,
          `${event}: the exit code is set at shutdown start, before the drain settles`);
        assert.deepEqual(exits, [], `${event}: still draining, no forced exit yet`);
        resolveClose();
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(exits, [expected], `${event}: the settled drain exits with the same code`);
      }
    } finally {
      console.log = originals.log;
      console.error = originals.error;
    }
  });
});
