/*
 * Loaded into a spawned test server with `node --import` (see
 * harness.mjs, and the entry-point spawns in the server specs):
 * the parent holds this process's stdin pipe open and never
 * writes to it, so stdin reaching EOF means the parent is gone
 * - killed with SIGKILL, say, where its SIGINT/SIGTERM teardown
 * never ran - and this server exits instead of staying behind
 * as an orphan listener reparented to init.
 *
 * Only the test spawns load this; the production entry points
 * never do, so a server a person started keeps running whatever
 * its stdin does. A terminal stdin is not watched: EOF there is
 * a person pressing Ctrl-D, not a parent dying.
 */
if (!process.stdin.isTTY) {
  process.stdin.on('end', () => process.exit(0));
  process.stdin.resume();
}
