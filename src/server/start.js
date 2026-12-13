/*
 * Starts the server process: read the configuration, build the server,
 * install the lifecycle handlers, listen. The entry points are index.js
 * (public server) and scripts/start-local.mjs (local mode); they differ
 * only in the `local` argument they pass here.
 */
import { readConfig } from './config.js';
import { createServer } from './create-server.js';
import { installLifecycle } from './lifecycle.js';
import { metricsSnapshot } from './metrics.js';

/*
 * The effective configuration as one log line, so an operator can
 * see what the process actually picked up - in particular whether
 * a reverse proxy is trusted, and how many hops - without reading
 * the environment back. Counts and switches only: no addresses,
 * no origins, nothing about visitors.
 */
function describeConfig(config) {
  const access = config.destinationAccess;
  const opened = [
    access.loopback && 'loopback',
    access.private && 'private',
    access.linkLocal && 'link-local',
  ].filter(Boolean);
  return [
    `mode=${config.local ? 'local' : 'public'}`,
    `trustedProxy=${config.trustedProxy}` +
      (config.trustedProxySources ? ` (sources restricted to ${config.trustedProxySources.length} range(s))` : ''),
    `wispConnectionsPerClient=${config.limits.maxWispConnectionsPerClient}`,
    `wispConnectionsTotal=${config.limits.maxWispConnectionsTotal}`,
    `clientBytesPerSecond=${config.clientBytesPerSecond}`,
    `allowedOrigins=${config.allowedOrigins ? config.allowedOrigins.length : 0}`,
    `destinationCidrs=${config.destinationCidrs ? config.destinationCidrs.length : 'any'}`,
    `destinationAccess=${config.local ? 'local-all' : opened.length ? opened.join('+') : 'public-only'}`,
    `destinationPorts=${config.destinationPorts.allowed ? `allow-${config.destinationPorts.allowed.length}` : 'any-unblocked'}`,
  ].join(' ');
}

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
    app = createServer({
      trustedProxy: config.trustedProxy,
      trustedProxySources: config.trustedProxySources,
      local: config.local,
      limits: config.limits,
      allowedOrigins: config.allowedOrigins,
      destinationCidrs: config.destinationCidrs,
      destinationAccess: config.destinationAccess,
      destinationPorts: config.destinationPorts,
      clientBytesPerSecond: config.clientBytesPerSecond,
    });
  } catch (err) {
    // Typically a page that cannot be served under the CSP (see pages/page-registry.js).
    console.error(`Cannot start: ${err.message}`);
    process.exit(1);
  }

  installLifecycle(app);

  if (config.metricsLogIntervalSeconds > 0) {
    // Counters only (metrics.js): safe to log whole, and the
    // interval timer never keeps the process alive on its own.
    const timer = setInterval(() => {
      console.log(`metrics ${JSON.stringify(metricsSnapshot())}`);
    }, config.metricsLogIntervalSeconds * 1000);
    timer.unref();
  }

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
    console.log(`Server Listening on ${app.server.address().port} (${describeConfig(config)})`);
    if (!config.local && config.trustedProxy === 0) {
      console.log(
        'TRUSTED_PROXY is not set: if a reverse proxy fronts this server, ' +
        'every visitor shares its address and one rate-limit bucket. ' +
        'Set TRUSTED_PROXY to the number of proxies in front.',
      );
    }
  });
}
