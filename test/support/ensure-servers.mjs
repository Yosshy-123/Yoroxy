/*
 * Every spec file runs against its own app+fixture server pair: this
 * module starts the pair on free ports on first use and stops it when
 * the file's tests are done. That holds standalone
 * (`node --test test/specs/foo.spec.mjs`) and under test/run-all.mjs,
 * where each spec file runs in its own worker process — per-worker
 * pairs are what let files run in parallel without sharing server
 * state (rate limits, caches, connection budgets).
 *
 * The YOROXY_SERVERS_ALREADY_RUNNING environment markers remain as an
 * explicit opt-in for pointing a run at a pair started elsewhere; the
 * orchestrator does not set them.
 *
 * Either way, spec files only ever call `await ensureServers()` and get
 * back { appBase, fixtureBase } without needing to know which mode is
 * active.
 */
import { after } from 'node:test';
import { startServers } from './harness.mjs';

let cached = null; // the start promise, so concurrent callers share one pair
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

export function ensureServers() {
  if (cached) return cached;

  if (process.env.YOROXY_SERVERS_ALREADY_RUNNING === '1') {
    cached = Promise.resolve({
      appBase: process.env.YOROXY_APP_BASE,
      fixtureBase: process.env.YOROXY_FIXTURE_BASE,
    });
    return cached;
  }

  cached = startServers().then(
    ({ appBase, fixtureBase, stop }) => {
      stopOwnServers = stop;
      return { appBase, fixtureBase };
    },
    (err) => {
      cached = null; // a later caller may retry a transient start failure
      throw err;
    }
  );
  return cached;
}
