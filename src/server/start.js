/*
 * Starts the server process: read the configuration, build the server,
 * install the lifecycle handlers, listen. The entry points are index.js
 * (public server) and scripts/start-local.mjs (local mode); they differ
 * only in the `local` argument they pass here.
 *
 * Local mode is an argument, not an environment variable, so it can only
 * be turned on by an entry point that explicitly asks for it. A stray
 * variable in a deployment environment cannot switch a public server
 * into local mode.
 */
import { readConfig } from './config.js';
import { createServer } from './create-server.js';
import { installLifecycle } from './lifecycle.js';

export function startServer({ local = false } = {}) {
  let config;
  try {
    config = readConfig(process.env, { local });
  } catch (err) {
    console.error(`Invalid configuration: ${err.message}`);
    process.exit(1);
  }

  let app;
  try {
    app = createServer({ trustedProxy: config.trustedProxy, local: config.local });
  } catch (err) {
    // Typically a page that cannot be served under the CSP (see pages/page-registry.js).
    console.error(`Cannot start: ${err.message}`);
    process.exit(1);
  }

  installLifecycle(app);

  // config.host is undefined unless HOST is set (or local mode defaults
  // it to 127.0.0.1), which listens on every interface. A listen failure
  // (EADDRINUSE, EACCES, ...) is fatal: there is no server to run. Errors
  // after a successful listen are logged by the server's own handler and
  // do not stop it.
  const onListenError = (err) => {
    console.error(`Cannot listen on ${config.host ?? '*'}:${config.port}: ${err.message}`);
    process.exit(1);
  };
  app.server.once('error', onListenError);
  app.server.listen(config.port, config.host, () => {
    app.server.removeListener('error', onListenError);
    console.log(`Server Listening on ${app.server.address().port}`);
  });
}
