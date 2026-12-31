/*
 * The test:node gate (npm run test:node): the server, static
 * and unit specs under node --test, with no browser.
 *
 * It stands as a script rather than a bare node --test line
 * in package.json so the run-altering-flag refusal run-all
 * applies (test/support/run-report.mjs) stands in front of
 * this gate too: NODE_OPTIONS=--test-skip-pattern=.* on a
 * bare node --test line executed no real test and exited 0.
 * The same refusal covers the rest of the run-altering
 * flags run-report.mjs names - filtering, --test-shard,
 * --test-rerun-failures, --test-update-snapshots,
 * --test-randomize, --test-random-seed, --test-force-exit,
 * isolation under either name, --test-global-setup,
 * --test-reporter, a preload, a loader, an inspector flag,
 * a user condition.
 * The refusal runs before the child is spawned, and the
 * child inherits this process's environment as it stands,
 * so a flag the refusal judged is the flag the child would
 * have run under. Other NODE_OPTIONS (a heap size, say)
 * reach the child unchanged.
 *
 * The spec files are enumerated here, not named by glob:
 * node --test reads a glob matching nothing as no files and
 * exits 0, so a category renamed or emptied would shrink
 * the gate green. A category holding no spec file refuses
 * instead, and the walk is the runner's own shape
 * (test/run-all.mjs): recursive, and a symlink or other
 * non-regular file refused rather than skipped.
 *
 * No command-line arguments are defined; one passed anyway
 * is a usage error, not silently ignored or forwarded as a
 * test filter. A single spec run directly under node --test
 * remains the diagnostic route.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseRunAlteringFlags } from '../test/support/run-report.mjs';

const args = process.argv.slice(2);
if (args.length > 0) {
  console.error(
    `usage: node scripts/test-node.mjs (got ${args.length} argument(s))`);
  process.exit(2);
}

try {
  refuseRunAlteringFlags();
} catch (err) {
  // The refusal is one FAIL line, as the maintenance scripts
  // report theirs; anything but the plain Error the refusal
  // throws is a bug and is rethrown with its stack.
  if (err?.constructor !== Error) throw err;
  console.error('FAIL: ' + err.message);
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function specFiles(category) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!entry.isFile()) {
        throw new Error(
          `${path.relative(repoRoot, full)}: not a regular file; a symlink in a ` +
          'spec tree stands outside the runner that enumerates it');
      } else if (entry.name.endsWith('.spec.mjs')) found.push(full);
    }
  };
  walk(path.join(repoRoot, 'test', 'specs', category));
  if (found.length === 0) {
    throw new Error(
      `test/specs/${category}/ holds no spec file; the test:node ` +
      'gate would run without that category');
  }
  return found.sort();
}

let files;
try {
  files = ['server', 'static', 'unit'].flatMap(specFiles);
} catch (err) {
  if (err?.constructor !== Error) throw err;
  console.error('FAIL: ' + err.message);
  process.exit(1);
}

const child = spawn(process.execPath, [
  '--test', '--test-concurrency=2', '--test-timeout=120000',
  ...files,
], { cwd: repoRoot, stdio: 'inherit' });

// The gate's exit is the child's: its code where it exited,
// and the same signal where it was killed by one, so a
// caller judging this process sees the run's own ending.
child.once('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
