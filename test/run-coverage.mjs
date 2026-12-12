#!/usr/bin/env node
/*
 * Server unit tests with Node's built-in coverage, report only: no
 * thresholds, so the exit status is the tests' own. Writes an lcov
 * report to test/reports/lcov.info (uploaded as a CI artifact) covering
 * src/server/**. Code that only runs in spawned child processes (the
 * app server under test) is not measured; what the specs import
 * in-process is.
 *
 * Usage: node test/run-coverage.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
fs.mkdirSync(path.join(here, 'reports'), { recursive: true });

const result = spawnSync(
  process.execPath,
  [
    '--experimental-test-coverage',
    '--test-coverage-include=src/server/**',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=lcov',
    `--test-reporter-destination=${path.join(here, 'reports', 'lcov.info')}`,
    '--test',
    'test/specs/server/*.spec.mjs',
    'test/specs/unit/*.spec.mjs',
  ],
  { cwd: repoRoot, stdio: 'inherit' }
);
process.exit(result.status ?? 1);
