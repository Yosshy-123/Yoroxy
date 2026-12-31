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
import { timestamp } from './log-limit.js';
import { cidrsCoverAddressFamily } from './ip-address.js';
import { destination_cidrs_reachable } from './wisp/server/filter.js';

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
    `limitProfile=${config.limitProfile}`,
    `trustedProxy=${config.trustedProxy}` +
      (config.trustedProxySources ? ` (sources configured (${config.trustedProxySources.length} range(s)))` : ''),
    `wispConnectionsPerClient=${config.limits.maxWispConnectionsPerClient}`,
    `wispConnectionsTotal=${config.limits.maxWispConnectionsTotal}`,
    // Local mode has no rate limit (create-server.js), so the
    // configured byte rate is not in effect there, and a
    // configured 0 is no byte-rate limit either (config.js);
    // the log names what applies, not what was configured.
    `clientBytesPerSecond=${config.local || config.clientBytesPerSecond === 0 ? 'off' : config.clientBytesPerSecond}`,
    `allowedOrigins=${config.allowedOrigins ? config.allowedOrigins.length : 0}`,
    `destinationCidrs=${config.destinationCidrs ? config.destinationCidrs.length : 'any'}`,
    // Local mode opens every class to the local user's same-site
    // connections, but an ALLOWED_ORIGINS embedding page there
    // gets only the operator-opened classes (create-server.js);
    // naming only the same-site half would hide those.
    `destinationAccess=${config.local
      ? `local-same-site-all+embedding-${opened.length ? opened.join('+') : 'public-only'}`
      : opened.length ? opened.join('+') : 'public-only'}`,
    // Both lists are named: an allow list does not make the block
    // list (built-in ports aside) stop applying, and the log must
    // not hide that it was configured.
    `destinationPorts=${config.destinationPorts.allowed ? `allow-${config.destinationPorts.allowed.length}` : 'any-unblocked'}` +
      (config.destinationPorts.blocked ? `+blocked-${config.destinationPorts.blocked.length}` : ''),
    `metricsLogIntervalSeconds=${config.metricsLogIntervalSeconds}`,
  ].join(' ');
}

/*
 * Configuration that is valid but cannot do what it says, as
 * warning lines for the start-up log: the counts describeConfig
 * prints are the effective ones, and a list can be non-empty
 * as written while the set it effectively allows is empty -
 * or, for trusted-proxy sources, everything of a family.
 * None is refused: each is a configuration an operator may
 * mean (a proxy restricted to this machine's own same-site
 * pages, no proxied port at all, sources spelled out in
 * full), so they warn and start.
 *
 *   - ALLOWED_DESTINATION_CIDRS whose ranges hold no address a
 *     connection could dial (filter.js
 *     destination_cidrs_reachable): wholly inside a destination
 *     class that is not opened, or inside the always-refused
 *     ranges and metadata addresses. The ranges narrow reach
 *     and never open a class, which is the mistake this names.
 *     Who is left with nothing depends on the mode, judged on
 *     the same policies wisp-gateway.js destinationPolicyFor
 *     builds per connection: the operator-opened classes alone
 *     (ordinary clients, and an ALLOWED_ORIGINS embedding page
 *     in either mode), those plus loopback and this host's own
 *     addresses for a same-site connection from this machine
 *     in public mode - where the HOST bind admits such a
 *     connection at all, and only with no trusted proxy,
 *     which disables that grant outright - and every
 *     class for that connection in local mode. So in local
 *     mode a list only the same-site connection can use warns
 *     only when an embedding origin is configured to be left
 *     with nothing, and a list even
 *     same-site cannot use is always-refused space only.
 *   - ALLOWED_DESTINATION_PORTS emptied by the drops config.js
 *     makes (every port it names is built-in blocked or also
 *     in BLOCKED_DESTINATION_PORTS): it was set, so it is not
 *     the unset any-unblocked, and no destination port is
 *     proxied at all.
 *   - TRUSTED_PROXY_SOURCES covering every address of a
 *     family: for sources of that family it restricts
 *     nothing, and forwarded headers are believed from any
 *     such source exactly as if it were unset - the opposite
 *     of why it is set. One family covered is enough to warn:
 *     a deployment reached only over that family has no
 *     restriction left, and the other family staying
 *     restricted does not change that.
 *
 * The lines name variables and consequences, never the ranges
 * themselves (describeConfig's rule: no addresses in the log).
 */
function configWarnings(config) {
  const warnings = [];
  if (config.destinationCidrs) {
    const access = config.destinationAccess;
    const operatorPolicy = {
      loopback: access.loopback,
      private: access.private,
      linkLocal: access.linkLocal,
      // Carrier-grade NAT follows the private setting, and this
      // host's own addresses the loopback one (wisp-gateway.js).
      carrierGradeNat: access.private,
      ownAddress: access.loopback,
    };
    const operatorReachable = destination_cidrs_reachable(
      config.destinationCidrs, operatorPolicy,
    );
    if (config.local) {
      if (!destination_cidrs_reachable(config.destinationCidrs, true)) {
        warnings.push(
          'ALLOWED_DESTINATION_CIDRS allows no reachable destination, even for ' +
          'this site\'s own pages in local mode: every address in its ranges is ' +
          'always refused (cloud metadata and platform endpoint addresses, ' +
          'reserved and other non-unicast ranges). Every proxied connection ' +
          'will be refused.',
        );
      } else if (!operatorReachable && config.allowedOrigins?.length) {
        warnings.push(
          'ALLOWED_DESTINATION_CIDRS leaves no destination reachable for ' +
          'ALLOWED_ORIGINS embedding pages in local mode, though this site\'s ' +
          'own pages can still reach one: embedding pages get only the ' +
          'destination classes the ALLOW_*_DESTINATIONS flags open, and the ' +
          'ranges open none. Embedding pages\' proxied connections will all ' +
          'be refused.',
        );
      }
    } else if (!operatorReachable) {
      const localGrantPolicyReachable = destination_cidrs_reachable(
        config.destinationCidrs,
        { ...operatorPolicy, loopback: true, ownAddress: true },
      );
      if (localGrantPolicyReachable && config.trustedProxy === 0) {
        warnings.push(
          'ALLOWED_DESTINATION_CIDRS leaves no destination reachable for ' +
          'ordinary clients: only a same-site connection from this machine ' +
          'over loopback can reach an address in its ranges, where the ' +
          'HOST bind admits one at all. The ranges narrow reach and ' +
          'do not open a destination class; set the matching ' +
          'ALLOW_*_DESTINATIONS flag if every client should reach them.',
        );
      } else if (localGrantPolicyReachable) {
        warnings.push(
          'ALLOWED_DESTINATION_CIDRS allows no reachable destination: its ' +
          'ranges are reachable only under the same-machine loopback ' +
          'grant, which TRUSTED_PROXY disables. The ranges narrow reach ' +
          'and do not open a destination class; every proxied connection ' +
          'will be refused unless the matching ALLOW_*_DESTINATIONS flag ' +
          'opens the class the ranges sit in.',
        );
      } else {
        warnings.push(
          'ALLOWED_DESTINATION_CIDRS allows no reachable destination: every ' +
          'address in its ranges is in a destination class that is not ' +
          'opened or is always refused (cloud metadata and platform ' +
          'endpoint addresses are refused whatever is opened). The ranges ' +
          'narrow reach and do not open a class; every proxied connection ' +
          'will be refused unless the matching ALLOW_*_DESTINATIONS flag ' +
          'opens the class the ranges sit in.',
        );
      }
    }
  }
  if (config.destinationPorts.allowed?.length === 0) {
    warnings.push(
      'ALLOWED_DESTINATION_PORTS allows no destination port: every port ' +
      'it names is built-in blocked or also in BLOCKED_DESTINATION_PORTS, ' +
      'so every proxied connection will be refused.',
    );
  }
  if (config.trustedProxySources) {
    const covered = [4, 6].filter(
      (family) => cidrsCoverAddressFamily(config.trustedProxySources, family),
    );
    if (covered.length === 2) {
      warnings.push(
        'TRUSTED_PROXY_SOURCES covers every address, so it restricts ' +
        'nothing: forwarded headers are believed from any source, as if it ' +
        'were unset. Set it to the reverse proxies\' address ranges.',
      );
    } else if (covered.length === 1) {
      const family = covered[0] === 4 ? 'IPv4' : 'IPv6';
      warnings.push(
        `TRUSTED_PROXY_SOURCES covers every ${family} address, so it ` +
        `restricts no ${family} source: forwarded headers are believed ` +
        `from any ${family} source. Set it to the reverse proxies' ` +
        'address ranges.',
      );
    }
  }
  return warnings;
}

export function startServer({ local = false } = {}) {
  // Start-up warnings go to stderr with the warn level, like
  // every other warning (log-limit.js), not to stdout with
  // the listening line: an operator who separates the streams
  // must not find the informational line in one and lose the
  // warnings in it. They are printed before the server is
  // built or listens, not from the listening callback: a
  // start that then fails - an invalid configuration, a page
  // that cannot be served, a listen error - must not swallow
  // the warnings that may explain it, a mistyped variable
  // name beside the failure above all. The cost is log
  // order: warnings now precede the listening line, and a
  // failed start carries warning lines it did not before.
  const warn = (warnings) => {
    for (const warning of warnings) {
      console.warn(`${timestamp()} warn: ${warning}`);
    }
  };
  let config;
  try {
    config = readConfig(process.env, { local });
  } catch (err) {
    // A mistyped variable name is ignored by readConfig; it
    // rides on the error (config.js) so it is named here too.
    warn(err.envWarnings ?? []);
    console.error(`${timestamp()} error: Invalid configuration: ${err.message}`);
    process.exit(1);
  }
  warn(config.envWarnings);
  warn(configWarnings(config));
  // Only when it was never set: an explicit TRUSTED_PROXY=0
  // is the operator's choice made, and warning anyway would
  // train them to ignore the line.
  if (!config.local && !config.trustedProxyConfigured) {
    console.warn(
      `${timestamp()} warn: TRUSTED_PROXY is 0: if a reverse proxy fronts this server, ` +
      'every visitor shares its address and one rate-limit bucket. ' +
      'Set TRUSTED_PROXY to the number of proxies in front.',
    );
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
    console.error(`${timestamp()} error: Cannot start: ${err.message}`);
    process.exit(1);
  }

  // Counters and current-value gauges only (metrics.js): safe
  // to log whole. With an
  // interval configured, a final snapshot is logged when
  // shutdown begins (lifecycle.js runs it synchronously, before
  // the drain), so a forced exit cannot lose the totals since
  // the last interval snapshot, and another when the drain
  // completes, so the counters that moved during the drain -
  // drain refusals, responses that finished in it - are logged
  // too; at the default 0 nothing is logged, final snapshots
  // included.
  const logMetrics = () => {
    console.log(`${timestamp()} metrics ${JSON.stringify(metricsSnapshot(app.gauges()))}`);
  };
  installLifecycle(app, {
    onShutdownStart: config.metricsLogIntervalSeconds > 0 ? logMetrics : null,
    onShutdownEnd: config.metricsLogIntervalSeconds > 0 ? logMetrics : null,
  });

  if (config.metricsLogIntervalSeconds > 0) {
    // The interval timer never keeps the process alive on its own.
    const timer = setInterval(logMetrics, config.metricsLogIntervalSeconds * 1000);
    timer.unref();
  }

  // config.host is undefined unless HOST is set (or local mode defaults
  // it to 127.0.0.1), which listens on every interface. A listen failure
  // (EADDRINUSE, EACCES, ...) is fatal: there is no server to run. Errors
  // after a successful listen are logged by the server's own handler and
  // do not stop it.
  const onListenError = (err) => {
    console.error(`${timestamp()} error: Cannot listen on ${config.host ?? '*'}:${config.port}: ${err.message}`);
    process.exit(1);
  };
  app.server.once('error', onListenError);
  app.server.listen(config.port, config.host, () => {
    app.server.removeListener('error', onListenError);
    // The address actually bound, host included: a port alone
    // does not say whether the server is on loopback or every
    // interface, which is the first thing an operator checks.
    // An IPv6 address is bracketed, as a URL spells it.
    const bound = app.server.address();
    const boundHost = bound.family === 'IPv6' ? `[${bound.address}]` : bound.address;
    console.log(`${timestamp()} Server Listening on ${boundHost}:${bound.port} (${describeConfig(config)})`);
  });
}
