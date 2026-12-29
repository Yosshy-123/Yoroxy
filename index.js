/*
 * Entry point for the public server (npm start). Local mode is never
 * enabled here; scripts/start-local.mjs is the only entry point that
 * asks for it. See src/server/start.js. No command-line arguments
 * are defined; one passed anyway is a usage error, not silently
 * ignored - the same shape as scripts/start-local.mjs.
 */
import { startServer } from './src/server/start.js';
import { timestamp } from './src/server/log-limit.js';

const args = process.argv.slice(2);
if (args.length > 0) {
  console.error(`${timestamp()} error: usage: node index.js (got ${args.length} argument(s))`);
  process.exit(2);
}

startServer();
