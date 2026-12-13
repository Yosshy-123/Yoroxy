/*
 * Every spec file runs against its own app+fixture server pair: this
 * module starts the pair on free ports on first use and stops it when
 * the file's tests are done. That holds standalone
 * (`node --test test/specs/foo.spec.mjs`) and under test/run-all.mjs,
 * where each spec file runs in its own worker process — per-worker
 * pairs are what let files run in parallel without sharing server
 * state (rate limits, caches, connection budgets).
 *
 * Spec files only ever call `await ensureServers()` and get back
 * { appBase, fixtureBase }.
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
