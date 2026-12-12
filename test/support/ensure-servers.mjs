/*
 * Lets every spec file be run either:
 *   (a) standalone — `node --test test/specs/foo.spec.mjs` — in which case
 *       this module starts its own app+fixture servers on first use and
 *       stops them when the file's tests are done; or
 *   (b) orchestrated — via test/run-all.mjs, which starts one pair of
 *       servers up front and exports their base URLs through environment
 *       variables so every spec file just reuses them.
 *
 * Either way, spec files only ever call `await ensureServers()` and get
 * back { appBase, fixtureBase } without needing to know which mode is
 * active.
 */
import { after } from 'node:test';
import { startServers } from './harness.mjs';

let cached = null;
let stopOwnServers = null;

/*
 * Registered at module load, before any test runs, so the hook belongs
 * to the file as a whole. Registering it inside ensureServers() would
 * attach it to whichever test happened to call first, and node:test
 * would then stop the servers as soon as that one test finished.
 */
after(async () => {
  if (stopOwnServers) await stopOwnServers();
});

export async function ensureServers() {
  if (cached) return cached;

  if (process.env.YOROXY_SERVERS_ALREADY_RUNNING === '1') {
    cached = {
      appBase: process.env.YOROXY_APP_BASE,
      fixtureBase: process.env.YOROXY_FIXTURE_BASE,
    };
    return cached;
  }

  const { appBase, fixtureBase, stop } = await startServers();
  cached = { appBase, fixtureBase };
  stopOwnServers = stop;
  return cached;
}
