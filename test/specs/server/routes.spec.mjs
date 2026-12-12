/*
 * S-01 / S-03: server routing regressions.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureServers } from '../../support/ensure-servers.mjs';
import { covers } from '../../support/traceability.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('server routes', () => {
  it('S-01: /proxy.html is not a route and answers a plain 404 JSON response', async () => {
    covers('S-01', ['SERVER-UNKNOWN-ROUTE-404']);
    const { appBase } = await ensureServers();
    const res = await fetch(appBase + '/proxy.html', { redirect: 'manual' });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'not found' });
  });

  it('S-03: static files resolve regardless of the process working directory', async () => {
    covers('S-03', ['SERVER-CWD-INDEPENDENT']);
    // PORT=0: the child picks an ephemeral port and reports it, so no
    // other process can take a port probed free here first. The bind
    // address is pinned to loopback and TRUSTED_PROXY is cleared so
    // the ambient environment cannot change what the child believes.
    const child = spawn(process.execPath, [path.join(repoRoot, 'index.js')], {
      cwd: os.tmpdir(),
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', TRUSTED_PROXY: undefined, LOCAL: undefined },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start; output:\n${output}`)), 15000);
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`server exited early (${code}); output:\n${output}`));
        });
        const onData = (buf) => {
          output += buf.toString();
          const m = /Server Listening on (\d+)/.exec(output);
          if (m) {
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
      });
      const res = await fetch(`http://127.0.0.1:${port}/container.html`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /<html/i);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        const stopped = await Promise.race([
          exited.then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
        ]);
        if (!stopped) child.kill('SIGKILL');
      }
    }
  });
});
