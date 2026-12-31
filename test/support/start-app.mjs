/*
 * Starts the app the way the E2E suite needs it, as its own process (the
 * harness spawns this file; production uses index.js):
 *
 *   - local targets allowed for everyone (testOnly): the suite proxies a loopback
 *     fixture server. Its browser runs on this machine and would be let
 *     through by the "person on this machine" rule anyway; the switch keeps
 *     the suite independent of that rule. It is injected here, not read from
 *     the environment, so index.js has no way to turn it on.
 *   - rate limiting off: the suite opens and reopens shells (one /wisp/
 *     connection each) far more often than a person would (SEC-T6 tests
 *     the limiter on a server of its own).
 *   - test hooks on: window.Yoroxy stays reachable from the tests.
 *
 * PORT is the only environment variable handed to readConfig: HOST and
 * TRUSTED_PROXY in the environment do not reach it, and the server
 * listens on 127.0.0.1 only, so a test run never exposes the app (with
 * its test-only switches) on a network interface. (The runtime's own
 * UV_THREADPOOL_SIZE is read where the resolver pool is sized,
 * src/server/wisp/server/net.js; it configures no switch here.)
 */
import { readConfig } from '../../src/server/config.js';
import { createServer } from '../../src/server/create-server.js';
import { installLifecycle } from '../../src/server/lifecycle.js';

// No arguments are defined (the harness spawns this file with
// none, PORT in the environment); one passed anyway is a usage
// error, not silently ignored while a server starts. The
// usage error counts the arguments without echoing them, as
// the production entry points do: an argument can carry a
// credential.
const args = process.argv.slice(2);
if (args.length > 0) {
  console.error(`usage: node test/support/start-app.mjs (got ${args.length} argument(s))`);
  process.exit(2);
}

const { port, host } = readConfig({ PORT: process.env.PORT, HOST: '127.0.0.1' });
const app = createServer({ testOnly: { allowLocalTargets: true, disableRateLimit: true, exposeTestHooks: true } });
installLifecycle(app);
app.server.listen(port, host, () => {
  console.log(`Server Listening on ${app.server.address().port}`);
});
