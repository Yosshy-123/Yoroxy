/*
 * An app server configured like production as far as the pages go (no test
 * hooks, so window.Yoroxy is removed once a page has started), in this
 * process on an ephemeral port. It still allows loopback targets and has no
 * rate limit, because the suite proxies the loopback fixture server.
 */
import { createServer } from '../../src/server/create-server.js';
import { listenLoopback } from './in-process-server.mjs';

export async function startProdApp() {
  const app = createServer({ testOnly: { allowLocalTargets: true, disableRateLimit: true } });
  return { base: `http://127.0.0.1:${await listenLoopback(app.server)}`, close: app.close };
}
