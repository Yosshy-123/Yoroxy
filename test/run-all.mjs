/*
 * Orchestrates the whole suite:
 *   1. Runs every *.spec.mjs under specs/, visual/, a11y/ via node:test's
 *      programmatic API. Each spec file runs in its own worker process
 *      (node:test's file isolation), and each worker starts its own app +
 *      fixture server pair through ensureServers() on free ports, so files
 *      can run in parallel without sharing server state.
 *   2. Prints human-readable ('spec') output, and writes a JUnit XML
 *      report to reports/junit.xml for CI.
 *   3. Runs the traceability cross-check and prints/writes its report.
 *   4. Exits non-zero if any test failed, was skipped, or was marked
 *      todo (a skipped suite counts too: its tests never run), OR any
 *      requirement in traceability.json ended up with zero coverage.
 *      Report files name spec files by their path relative to the
 *      repository root. The failures/ and visual-diffs/ artifact
 *      directories are emptied at the start, so what is in them after
 *      a run belongs to that run.
 *
 * Parallelism: YOROXY_TEST_JOBS caps how many spec files run at once
 * (default: min(2, available parallelism) — each worker drives a
 * browser, and a development machine is shared with everything else on
 * it, so the local default stays conservative; CI sets 4 explicitly in
 * both browser jobs, where the runner is dedicated to the job.
 * 1 restores the fully serial run). A file that proves flaky under parallelism can be pinned to the
 * serial tail instead of slowing the whole suite: list a path substring
 * in SERIAL_FILES below, or pass YOROXY_TEST_SERIAL_FILES as a
 * comma-separated list of substrings. Serial files run after the
 * parallel batch, one at a time, each still with its own server pair.
 *
 * Usage: node test/run-all.mjs [substring ...]  (keep files matching any)
 */
import { run } from 'node:test';
import { spec as SpecReporter } from 'node:test/reporters';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetCoverageLog } from './support/traceability.mjs';

/*
 * Spec files pinned to the serial tail because they flake under parallel
 * load (path substrings). Keep this list evidence-based: a file belongs
 * here only after it has actually failed under parallelism while passing
 * serially.
 */
const SERIAL_FILES = [];

function xmlEscape(s) {
  return String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}

function toJUnitXml(summary) {
  const total = summary.pass + summary.fail;
  const cases = summary.cases
    .map((c) => {
      const time = (c.durationMs / 1000).toFixed(3);
      if (c.ok) {
        return `    <testcase name="${xmlEscape(c.name)}" classname="${xmlEscape(c.file || '')}" time="${time}"/>`;
      }
      return `    <testcase name="${xmlEscape(c.name)}" classname="${xmlEscape(c.file || '')}" time="${time}">\n      <failure message="${xmlEscape(c.error)}"/>\n    </testcase>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="yoroxy-e2e" tests="${total}" failures="${summary.fail}">\n${cases}\n</testsuite>\n`;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.spec.mjs')) out.push(full);
  }
  return out;
}

const files = [...walk(path.join(here, 'specs')), ...walk(path.join(here, 'visual')), ...walk(path.join(here, 'a11y'))]
  .filter((f) => filters.length === 0 || filters.some((x) => f.includes(x)))
  .sort();

if (files.length === 0) {
  console.error(`No spec files matched filter ${JSON.stringify(filters)}.`);
  process.exit(1);
}

function parseJobs() {
  const raw = process.env.YOROXY_TEST_JOBS;
  if (raw === undefined || raw === '') return Math.max(1, Math.min(2, os.availableParallelism()));
  const jobs = Number(raw);
  if (!Number.isInteger(jobs) || jobs < 1) {
    throw new Error(`YOROXY_TEST_JOBS must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return jobs;
}

const jobs = parseJobs();
const serialSubstrings = [
  ...SERIAL_FILES,
  ...(process.env.YOROXY_TEST_SERIAL_FILES || '').split(',').map((s) => s.trim()).filter(Boolean),
];
const isSerial = (file) => serialSubstrings.some((s) => file.includes(s));
const parallelFiles = jobs > 1 ? files.filter((f) => !isSerial(f)) : [];
const serialFiles = jobs > 1 ? files.filter(isSerial) : files;

console.log(`Running ${files.length} spec file(s) with up to ${jobs} in parallel` +
  (serialFiles.length > 0 && jobs > 1 ? ` (${serialFiles.length} pinned serial)` : '') + ':');
for (const f of files) console.log(`  - ${path.relative(here, f)}${isSerial(f) && jobs > 1 ? ' (serial)' : ''}`);
console.log('');

fs.mkdirSync(path.join(here, 'reports'), { recursive: true });
for (const dir of ['failures', 'visual-diffs']) {
  fs.rmSync(path.join(here, 'reports', dir), { recursive: true, force: true });
}
resetCoverageLog();

/** Spec file path as reports name it: relative to the repository root. */
const repoRoot = path.dirname(here);
const relativeFile = (file) =>
  file ? path.relative(repoRoot, file).split(path.sep).join('/') : file;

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
const summary = { pass: 0, fail: 0, skipped: 0, todo: 0, failures: [], cases: [] };

async function runBatch(batchFiles, concurrency) {
  if (batchFiles.length === 0) return;
  const stream = run({ files: batchFiles, concurrency, timeout: 120_000 });
  stream.on('test:pass', (evt) => {
    // A skipped or todo test (or suite, whose tests then never run)
    // arrives as a pass carrying evt.skip / evt.todo; it is a failure
    // here, so coverage cannot silently shrink.
    if (evt.skip || evt.todo) {
      const kind = evt.skip ? 'skipped' : 'todo';
      summary[kind]++;
      summary.fail++;
      const error = `${kind} ${evt.details?.type === 'suite' ? 'suite' : 'test'}: skipped and todo tests fail the run`;
      summary.failures.push({ name: evt.name, file: relativeFile(evt.file), error });
      summary.cases.push({ name: evt.name, file: relativeFile(evt.file), ok: false, error, durationMs: evt.details?.duration_ms ?? 0 });
      return;
    }
    if (evt.details?.type !== 'test') return; // ignore describe()/suite-level pass events
    summary.pass++;
    summary.cases.push({ name: evt.name, file: relativeFile(evt.file), ok: true, durationMs: evt.details?.duration_ms ?? 0 });
  });
  stream.on('test:fail', (evt) => {
    if (evt.details?.type !== 'test') return; // ignore describe()/suite-level fail events
    summary.fail++;
    const error = evt.details?.error?.message || String(evt.details?.error || 'unknown error');
    summary.failures.push({ name: evt.name, file: relativeFile(evt.file), error });
    summary.cases.push({ name: evt.name, file: relativeFile(evt.file), ok: false, error, durationMs: evt.details?.duration_ms ?? 0 });
  });
  for await (const chunk of stream.compose(new SpecReporter())) {
    process.stdout.write(chunk);
  }
}

await runBatch(parallelFiles, jobs);
await runBatch(serialFiles, 1);

fs.writeFileSync(path.join(here, 'reports', 'summary.json'), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(here, 'reports', 'junit.xml'), toJUnitXml(summary));
const testsFailed = summary.fail > 0;

console.log('');
console.log(`${summary.pass} passed, ${summary.fail} failed (${summary.skipped} skipped, ${summary.todo} todo).`);
if (summary.fail > 0) {
  console.log('Failed tests:');
  for (const f of summary.failures) console.log(`  - [${f.file}] ${f.name}: ${f.error}`);
}

// --- traceability cross-check -------------------------------------------
let traceabilityFailed = false;
try {
  execFileSync(process.execPath, [path.join(here, 'support', 'traceability-report.mjs')], {
    stdio: 'inherit',
    env: { ...process.env, ...(filters.length > 0 ? { YOROXY_TRACEABILITY_STATIC_ONLY: '1' } : {}) },
  });
} catch (err) {
  traceabilityFailed = true;
}

process.exit(testsFailed || traceabilityFailed ? 1 : 0);
