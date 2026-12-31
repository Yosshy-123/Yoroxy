/*
 * Orchestrates the whole suite:
 *   1. Runs every *.spec.mjs under specs/, visual/, a11y/ via node:test's
 *      programmatic API. Each spec file runs in its own worker process
 *      (node:test's file isolation), and a file that needs servers
 *      starts its own app + fixture server pair through
 *      ensureServers() on free ports, so files can run in parallel
 *      without sharing server state.
 *   2. Prints human-readable ('spec') output, and writes a JUnit XML
 *      report to reports/junit.xml for CI.
 *   3. Exits non-zero if any test failed, was skipped, or was marked
 *      todo or expectFailure (a skipped suite counts too: its
 *      tests never run), a
 *      spec file exited without completing its tests, or a spec
 *      file ran no tests at all. Report files
 *      name spec files by their path relative to the repository
 *      root. The failures/ and visual-diffs/ artifact directories
 *      are emptied and the summary and JUnit reports are removed at
 *      the start, so what is in them after a run belongs to that
 *      run (a run that dies before writing a report leaves none,
 *      rather than a stale one).
 *      Those reports are shared by every run in this checkout, so
 *      one run at a time holds reports/.run-all.lock (its pid) from
 *      the start: a second run refuses at once instead of emptying
 *      the first run's reports under it. A lock whose pid is dead
 *      (a killed run) is claimed by rename and dropped, so two
 *      runs recovering the same dead lock cannot both proceed
 *      (the claim is judged where it stands below); a lock that
 *      names no pid is left for a person to remove, since nothing
 *      here can tell a starting run from a leftover. A lock path
 *      that is not a regular file (a dangling symlink, a FIFO) is
 *      refused the same way rather than read: reading it would
 *      loop on the dangling link's ENOENT or block on the FIFO,
 *      and no run of this script creates either. The reports
 *      directory itself must likewise be a real directory: a
 *      symlink there is refused before the lock is taken or
 *      anything is emptied, since the emptying and the report
 *      writes would otherwise delete and overwrite whatever the
 *      link points at.
 *
 * Parallelism: YOROXY_TEST_JOBS caps how many spec files run at once
 * (default: min(2, available parallelism) — most workers drive a
 * browser, and a development machine is shared with everything else on
 * it, so the local default stays conservative; CI sets 4 explicitly in
 * both browser jobs, where the runner is dedicated to the job.
 * 1 restores the fully serial run). A pinned test port
 * (YOROXY_TEST_APP_PORT / YOROXY_TEST_FIXTURE_PORT) cannot be shared
 * by parallel workers, so a run whose parallel batch holds more
 * than one spec file refuses to start with either set; pin the
 * ports only for a serial run. A file that proves flaky under parallelism can be pinned to the
 * serial tail instead of slowing the whole suite: pass
 * YOROXY_TEST_SERIAL_FILES as a comma-separated list of path
 * substrings. Serial files run after the
 * parallel batch, one at a time.
 * A substring matching no spec file at all (judged against every
 * spec file, not only the ones a filter selected) refuses to
 * start: a misspelled pin would otherwise silently lose the
 * serial placement it was meant to force.
 *
 * Usage: node test/run-all.mjs [substring ...]  (keep files whose
 * repository-relative path contains any of the substrings; a
 * substring matching no spec file refuses to start, as a serial
 * pin does: a misspelled filter would otherwise silently run a
 * narrower set than the one asked for; an empty substring is
 * a usage error, not a filter every path contains, which
 * would silently run the whole suite)
 */
import { run } from 'node:test';
import { spec as SpecReporter } from 'node:test/reporters';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSummary, finishSummary, recordEvent, recordRunFailure, toJUnitXml } from './support/run-report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(here);
const filters = process.argv.slice(2);
// Before the lock or any report is touched (header comment):
// an empty filter is contained in every path, so judged as a
// filter it would select the whole suite.
if (filters.includes('')) {
  console.error(
    'An empty filter substring is not a filter. ' +
    'Usage: node test/run-all.mjs [substring ...]');
  process.exit(1);
}

/*
 * The exclusive lock above, taken before anything reads or empties
 * the reports: created with wx so two runs starting together
 * cannot both hold it, and released on exit (every exit path
 * below, a refusal included, goes through process.exit or the
 * end of the module). Only a lock still naming this pid is
 * removed, so a lock deleted by hand and retaken by another run
 * is not removed from under that run. SIGKILL leaves the lock
 * behind; the next run drops it by the dead-pid check.
 */
const lockPath = path.join(here, 'reports', '.run-all.lock');
// Judged by lstat before the lock or any emptying (header
// comment): mkdir recursive would accept a symlink to a
// directory as the reports directory it names.
let reportsStat;
try {
  reportsStat = fs.lstatSync(path.dirname(lockPath));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}
if (reportsStat && !reportsStat.isDirectory()) {
  console.error(
    'test/reports exists but is not a real directory, so emptying ' +
    'and writing the reports would delete and overwrite whatever ' +
    'it points at. Replace it with a real directory and retry.'
  );
  process.exit(1);
}
fs.mkdirSync(path.dirname(lockPath), { recursive: true });
for (;;) {
  try {
    fs.writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx' });
    break;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  // Judged by lstat before any read (header comment): the wx
  // create above failed EEXIST on whatever stands there, and
  // only a regular file is a lock this script could have made.
  let lockStat;
  try {
    lockStat = fs.lstatSync(lockPath);
  } catch (err) {
    if (err.code === 'ENOENT') continue; // the holder finished meanwhile
    throw err;
  }
  if (!lockStat.isFile()) {
    console.error(
      'test/reports/.run-all.lock exists but is not a regular file, so no ' +
      'test/run-all.mjs run created it and its holder cannot be read. ' +
      'If no test/run-all.mjs run is in progress in this checkout, ' +
      'delete that path and retry.'
    );
    process.exit(1);
  }
  let holder;
  try {
    holder = fs.readFileSync(lockPath, 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') continue; // the holder finished meanwhile
    throw err;
  }
  const pid = /^\d+$/.test(holder) && Number(holder) > 0 ? Number(holder) : NaN;
  // A lock naming this pid predates this run (a pid-reuse
  // leftover): this process has not written one yet.
  let alive = Number.isInteger(pid) && pid !== process.pid;
  if (alive) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      alive = err.code !== 'ESRCH';
    }
  }
  if (alive) {
    console.error(
      `Another test/run-all.mjs run (pid ${pid}) is already running in this checkout; ` +
      'concurrent runs share test/reports/ and would overwrite each other\'s reports. ' +
      'Wait for it to finish, then retry. (If that pid is not a test run, the lock is a ' +
      'leftover whose pid was reused: delete test/reports/.run-all.lock and retry.)'
    );
    process.exit(1);
  }
  if (!Number.isInteger(pid)) {
    console.error(
      `test/reports/.run-all.lock exists but names no pid, so it cannot be told from a run ` +
      'that is just starting. If no test/run-all.mjs run is in progress in this checkout, ' +
      'delete that file and retry.'
    );
    process.exit(1);
  }
  // The holder is dead: claim its lock by renaming it to a
  // name unique to this run, then retry the wx create. An
  // unconditional delete would remove whatever stands at
  // the lock path when it runs - a second run that read the
  // same dead pid and was delayed past the first run's
  // retake would delete the first run's live lock and both
  // would proceed. The rename alone does not tell the dead
  // lock from that live one either, so what was renamed is
  // read back: the dead pid this run judged is dropped,
  // and anything else is a newer run's lock, linked back
  // to the lock path (the link fails rather than replacing
  // a lock a third run took in the gap, and the loop then
  // judges that one) before the loop retries and refuses
  // on the live holder. A rename that finds no lock means
  // another run claimed or released it meanwhile.
  const stalePath = `${lockPath}.dead-${process.pid}`;
  try {
    fs.renameSync(lockPath, stalePath);
  } catch (err) {
    if (err.code === 'ENOENT') continue;
    throw err;
  }
  let renamed;
  try {
    renamed = fs.readFileSync(stalePath, 'utf8').trim();
  } catch (err) {
    if (err.code === 'ENOENT') continue;
    throw err;
  }
  if (renamed !== holder) {
    try {
      fs.linkSync(stalePath, lockPath);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  fs.rmSync(stalePath, { force: true });
}
process.on('exit', () => {
  try {
    if (fs.readFileSync(lockPath, 'utf8').trim() === String(process.pid)) {
      fs.rmSync(lockPath, { force: true });
    }
  } catch { /* already gone: nothing to release */ }
});

/** Spec file path relative to the repository root, forward slashes. */
const relativeFile = (file) =>
  file ? path.relative(repoRoot, file).split(path.sep).join('/') : file;

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    // A symlink or other non-regular file is refused rather
    // than skipped: the specs behind a symlinked directory
    // would run nowhere while the run reported the set it
    // found as the whole suite.
    else if (!entry.isFile()) {
      throw new Error(
        `${relativeFile(full)}: not a regular file; a symlink in a ` +
        'spec tree stands outside the runner that enumerates it');
    } else if (entry.name.endsWith('.spec.mjs')) out.push(full);
  }
  return out;
}

// Filters match the repository-relative path, never the absolute
// one: a substring of the checkout's own location must not select
// every spec file.
const allFiles = [...walk(path.join(here, 'specs')), ...walk(path.join(here, 'visual')), ...walk(path.join(here, 'a11y'))]
  .sort();
// Every filter substring must match some spec file, as every
// serial pin must below: one that matches none can only be a
// misspelling, and ignoring it would run a narrower set than
// the one asked for without saying so.
const unmatchedFilters = filters
  .filter((x) => !allFiles.some((f) => relativeFile(f).includes(x)));
if (unmatchedFilters.length > 0) {
  console.error(
    `Filter substring(s) match no spec file: ${unmatchedFilters.map((x) => JSON.stringify(x)).join(', ')}. ` +
    'Fix the spelling, or drop the substring.'
  );
  process.exit(1);
}
const files = allFiles
  .filter((f) => filters.length === 0 || filters.some((x) => relativeFile(f).includes(x)));

if (files.length === 0) {
  console.error(`No spec files matched filter ${JSON.stringify(filters)}.`);
  process.exit(1);
}

function parseJobs() {
  const raw = process.env.YOROXY_TEST_JOBS;
  if (raw === undefined || raw === '') return Math.max(1, Math.min(2, os.availableParallelism()));
  // Decimal digits only, as the production configuration reads its
  // numbers: Number() alone would also accept '0x4' or ' 4 '.
  const jobs = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(jobs) || jobs < 1) {
    throw new Error(`YOROXY_TEST_JOBS must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return jobs;
}

const jobs = parseJobs();
const serialSubstrings = [
  ...(process.env.YOROXY_TEST_SERIAL_FILES || '').split(',').map((s) => s.trim()).filter(Boolean),
];
// Judged against every spec file, not the filtered selection: a
// pin for a file this run's filter excludes is not a typo, but a
// substring no spec file contains can only be one.
const unmatchedSerial = serialSubstrings
  .filter((s) => !allFiles.some((f) => relativeFile(f).includes(s)));
if (unmatchedSerial.length > 0) {
  console.error(
    `YOROXY_TEST_SERIAL_FILES substring(s) match no spec file: ${unmatchedSerial.map((s) => JSON.stringify(s)).join(', ')}. ` +
    'Fix the spelling, or unset the variable.'
  );
  process.exit(1);
}
const isSerial = (file) => serialSubstrings.some((s) => relativeFile(file).includes(s));
const parallelFiles = jobs > 1 ? files.filter((f) => !isSerial(f)) : [];
const serialFiles = jobs > 1 ? files.filter(isSerial) : files;

const pinnedPorts = ['YOROXY_TEST_APP_PORT', 'YOROXY_TEST_FIXTURE_PORT']
  .filter((name) => process.env[name]);
if (pinnedPorts.length > 0 && parallelFiles.length > 1) {
  console.error(
    `${pinnedPorts.join(' and ')} pinned, but ${parallelFiles.length} spec files would run in parallel ` +
    'and every worker would bind the same port. Unset the pinned port(s), or run serially ' +
    '(YOROXY_TEST_JOBS=1).'
  );
  process.exit(1);
}

console.log(`Running ${files.length} spec file(s) with up to ${jobs} in parallel` +
  (serialFiles.length > 0 && jobs > 1 ? ` (${serialFiles.length} pinned serial)` : '') + ':');
for (const f of files) console.log(`  - ${relativeFile(f)}${isSerial(f) && jobs > 1 ? ' (serial)' : ''}`);
console.log('');

for (const dir of ['failures', 'visual-diffs']) {
  fs.rmSync(path.join(here, 'reports', dir), { recursive: true, force: true });
}
for (const report of ['summary.json', 'junit.xml']) {
  fs.rmSync(path.join(here, 'reports', report), { force: true });
}
/*
 * No shared servers are started here: each worker process starts its own
 * app + fixture pair via ensureServers() (free ports, stopped when the
 * file finishes).
 */

// Our own tally, independent of whichever reporter consumes the stream,
// so we always know the pass/fail exit status even if a reporter's own
// API shape changes between Node versions, and so we can emit a plain
// JUnit XML file for CI without depending on node:test's own JUnit
// reporter transform (which would require consuming the stream twice).
const summary = createSummary(files.map(relativeFile));

async function runBatch(batchFiles, concurrency) {
  if (batchFiles.length === 0) return;
  // The inactivity watchdog: a spec file that hangs loading,
  // or a worker that stops answering, produces no event and
  // no reporter output, and the per-test timeout never
  // starts for a test that never starts - the batch would
  // hang until the CI job timeout killed it with no summary
  // written. 240 seconds with no event and no output aborts
  // the batch instead; the value is a design choice, twice
  // the per-test timeout below, so a single test running to
  // its own timeout and reporting still resets it. The
  // abort fails the batch's files as node:test reports them
  // and is tallied as a run failure besides, so the summary
  // and JUnit report are written and name the cause. Files
  // in the same batch that were still running are failed by
  // the abort with it; that is the price of one watchdog per
  // batch rather than per file.
  const controller = new AbortController();
  let watchdog = null;
  let watchdogFired = false;
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      watchdogFired = true;
      controller.abort();
    }, 240_000);
    watchdog.unref();
  };
  const stream = run({
    files: batchFiles, concurrency, timeout: 120_000,
    signal: controller.signal,
  });
  stream.on('test:pass', (evt) => {
    armWatchdog();
    recordEvent(summary, 'pass', evt, relativeFile);
  });
  stream.on('test:fail', (evt) => {
    armWatchdog();
    recordEvent(summary, 'fail', evt, relativeFile);
  });
  stream.on('test:start', armWatchdog);
  armWatchdog();
  try {
    for await (const chunk of stream.compose(new SpecReporter())) {
      armWatchdog();
      // Wait for the pipe to drain: the process.exit at the end would
      // otherwise truncate reporter output still buffered for a pipe.
      if (!process.stdout.write(chunk)) {
        await new Promise((resolve) => process.stdout.once('drain', resolve));
      }
    }
  } catch (err) {
    if (!watchdogFired) throw err;
  } finally {
    clearTimeout(watchdog);
  }
  if (watchdogFired) {
    recordRunFailure(summary, {
      name: 'run-all inactivity watchdog',
      file: 'test/run-all.mjs',
      error: 'no test event or reporter output for 240 seconds; ' +
        'the batch was aborted: ' +
        batchFiles.map(relativeFile).join(', '),
    });
  }
}

await runBatch(parallelFiles, jobs);
await runBatch(serialFiles, 1);
// A selected file that produced no test event (a bare describe)
// fails here, before the reports are written, so the summary and
// the JUnit report carry it as the failure it is.
finishSummary(summary);

fs.writeFileSync(path.join(here, 'reports', 'summary.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(here, 'reports', 'junit.xml'), toJUnitXml(summary));
const testsFailed = summary.fail > 0;

console.log('');
console.log(`${summary.pass} passed, ${summary.fail} failed (${summary.skipped} skipped, ${summary.todo} todo, ${summary.expectFailure} expectFailure).`);
if (summary.fail > 0) {
  console.log('Failed tests:');
  for (const f of summary.failures) console.log(`  - [${f.file}] ${f.name}: ${f.error}`);
}

process.exit(testsFailed ? 1 : 0);
