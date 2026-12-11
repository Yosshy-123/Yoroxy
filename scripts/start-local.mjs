/*
 * Starts the server in local mode (npm run start:local): for running
 * Yoroxy on your own machine and using it from that same machine.
 *
 * Local mode (LOCAL=1, see src/server/config.js):
 *   - listens on 127.0.0.1 unless HOST is set, so nothing on the network
 *     can reach it;
 *   - proxied connections may reach loopback / private addresses, so
 *     local sites can be opened through the proxy;
 *   - no rate limit.
 *
 * PORT and HOST from the environment are honoured as usual.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(process.execPath, [path.join(root, 'index.js')], {
  cwd: root,
  env: { ...process.env, LOCAL: '1' },
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
