/*
 * Starts the server in local mode (npm run start:local): for running
 * Yoroxy on your own machine and using it from that same machine.
 *
 * Local mode (see src/server/config.js):
 *   - listens on 127.0.0.1 unless HOST is set to another loopback
 *     address, so nothing on the network can reach it;
 *   - only a local user (loopback connection, loopback Host, no
 *     forwarding headers) is served at all, and that user's
 *     same-site connections (this site's own pages, or a client
 *     sending no Origin) may reach every destination class except
 *     cloud metadata and platform endpoint addresses, so local
     sites can be opened
 *     through the proxy; a page embedded from an ALLOWED_ORIGINS
 *     origin reaches only the classes the operator opens, exactly
 *     as in public mode;
 *   - token-bucket rate limiting is off, and the connection,
 *     stream, and byte caps still apply.
 *
 * PORT and HOST from the environment are honoured as usual. No
 * command-line arguments are defined; one passed anyway is a usage
 * error, not silently ignored.
 */
import { startServer } from '../src/server/start.js';
import { timestamp } from '../src/server/log-limit.js';

const args = process.argv.slice(2);
if (args.length > 0) {
  console.error(`${timestamp()} error: usage: node scripts/start-local.mjs (got ${args.length} argument(s))`);
  process.exit(2);
}

startServer({ local: true });
