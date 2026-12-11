/*
 * Entry point: read the configuration, build the server, listen.
 * The server itself lives in src/server/ (see create-server.js).
 */
import { readConfig } from './src/server/config.js';
import { createServer } from './src/server/create-server.js';
import { installLifecycle } from './src/server/lifecycle.js';

let config;
try {
  config = readConfig(process.env);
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

// config.host is undefined unless HOST is set (or LOCAL defaults it to
// 127.0.0.1), which listens on every interface. A listen failure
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
