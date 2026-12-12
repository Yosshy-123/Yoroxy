#!/usr/bin/env node
/*
 * Cross-checks the traceability matrix (test/traceability.json), which
 * lists only requirement IDs and descriptions. The tests covering each
 * requirement are generated here from the covers() declarations in the
 * spec files, so the matrix cannot drift away from the suite:
 *
 *   1. Statically: every requirement ID a test declares must exist in the
 *      matrix, every requirement in the matrix must be declared by at
 *      least one test, no testId may be declared by two tests, and every
 *      covers() call must be in a form the reader understands. A
 *      mismatch fails the run even if every test passed.
 *   2. Against test/reports/coverage.ndjson (what passed, per covers()
 *      calls): every requirement in the matrix must have at least one
 *      passing test. A failing test leaves its requirement uncovered.
 *
 * Exits non-zero on any static mismatch or any uncovered requirement.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const matrixPath = path.join(root, 'traceability.json');
const coveragePath = process.env.YOROXY_COVERAGE_FILE || path.join(root, 'reports', 'coverage.ndjson');

const matrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8'));

/*
 * The covers() declarations, read from the spec sources. Single- and
 * double-quoted declarations are both read. Template-literal testIds
 * (covers(`SCR-T1-${layout}`, ...)) are expanded over the values their
 * loops iterate; the table below is the complete list of such loops.
 * The SAMPLE-* declarations in test-support.spec.mjs are sample code the
 * test writes to a temporary file, not tests of this suite.
 *
 * A covers( call in a form this reader does not understand - a variable
 * testId, a missing requirement list, an unlisted template - fails the
 * run instead of being silently skipped: a declaration the matrix never
 * sees would leave its requirement reported uncovered (or, worse, let a
 * requirement look covered by a test that declares something else).
 */
const TEMPLATE_EXPANSIONS = [
  ['SEC-T8-ok-', ['length', 'chunked']],
  ['SEC-T8-over-', ['length', 'chunked']],
  ['SCR-T1-', ['horizontal', 'vertical']],
  ['SCR-T2-', ['horizontal', 'vertical']],
  ['TOAST-T2-', ['horizontal', 'vertical']],
];

function specFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...specFiles(full));
    else if (entry.name.endsWith('.spec.mjs')) out.push(full);
  }
  return out.sort();
}

/** Map requirement ID -> [testId, ...] as declared, plus duplicate testIds. */
function declaredCoverage() {
  const byRequirement = new Map();
  const declarations = new Map(); // testId -> [file, ...]
  const declare = (testId, frIds, file) => {
    if (testId.startsWith('SAMPLE-')) return;
    if (!declarations.has(testId)) declarations.set(testId, []);
    declarations.get(testId).push(file);
    for (const frId of frIds) {
      if (!byRequirement.has(frId)) byRequirement.set(frId, []);
      if (!byRequirement.get(frId).includes(testId)) byRequirement.get(frId).push(testId);
    }
  };
  const requirementIds = (list) => [...list.matchAll(/(['"])([^'"]+)\1/g)].map((x) => x[2]);
  for (const file of specFiles(root)) {
    const source = fs.readFileSync(file, 'utf8');
    const rel = path.relative(root, file);
    const parsedAt = new Set();
    for (const m of source.matchAll(/covers\(\s*(['"])([^'"]+)\1\s*,\s*\[([^\]]*)\]\s*\)/g)) {
      parsedAt.add(m.index);
      declare(m[2], requirementIds(m[3]), rel);
    }
    for (const m of source.matchAll(/covers\(\s*`([^`$]+)\$\{[^}]+\}`\s*,\s*\[([^\]]*)\]\s*\)/g)) {
      parsedAt.add(m.index);
      const expansion = TEMPLATE_EXPANSIONS.find(([prefix]) => prefix === m[1]);
      if (!expansion) {
        throw new Error(`${rel}: covers() template \`${m[1]}...\` has no expansion in traceability-report.mjs`);
      }
      const frIds = requirementIds(m[2]);
      for (const suffix of expansion[1]) declare(m[1] + suffix, frIds, rel);
    }
    for (const m of source.matchAll(/\bcovers\(/g)) {
      if (!parsedAt.has(m.index)) {
        const snippet = source.slice(m.index, m.index + 60).split('\n')[0];
        throw new Error(
          `${rel}: covers() declaration the traceability reader cannot parse: ${snippet}... ` +
            "Write it as covers('TEST-ID', ['REQUIREMENT-ID']) (either quote style), " +
            'or teach traceability-report.mjs the new form.'
        );
      }
    }
  }
  const duplicates = [...declarations.entries()].filter(([, files]) => files.length > 1);
  return { byRequirement, duplicates };
}

const problems = [];
const { byRequirement, duplicates } = declaredCoverage();
for (const [testId, files] of duplicates) {
  problems.push(`testId ${testId} is declared by ${files.length} tests (${files.join(', ')}); testIds must be unique`);
}
const matrixById = new Map(matrix.requirements.map((r) => [r.id, r]));
for (const [frId, testIds] of byRequirement) {
  if (!matrixById.has(frId)) {
    problems.push(`covers() declares unknown requirement ${frId} (tests: ${testIds.join(', ')}); add it to traceability.json`);
  }
}
for (const req of matrix.requirements) {
  if (!byRequirement.has(req.id)) {
    problems.push(`requirement ${req.id} is declared by no test; add a covers() declaration or remove it from traceability.json`);
  }
}
if (problems.length > 0) {
  console.error('Traceability matrix does not match the covers() declarations:');
  for (const p of problems) console.error(`  - ${p}`);
}

const lines = fs.existsSync(coveragePath)
  ? fs.readFileSync(coveragePath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];

const executedTestIds = new Set(lines.map((l) => l.testId));

let missing = 0;
const rows = matrix.requirements.map((req) => {
  const allTestIds = byRequirement.get(req.id) || [];
  const executed = allTestIds.filter((id) => executedTestIds.has(id));
  const covered = executed.length > 0;
  if (!covered) missing++;
  return { id: req.id, description: req.description, allTestIds, executed, covered };
});

for (const row of rows) {
  const mark = row.covered ? 'OK  ' : 'MISS';
  console.log(`[${mark}] ${row.id.padEnd(24)} ${row.description}`);
  if (!row.covered) {
    console.log(`       expected one of: ${row.allTestIds.join(', ')}`);
  }
}

console.log('');
console.log(`${rows.length - missing}/${rows.length} tracked requirements (the subset listed in test/traceability.json, not every requirement in the spec) have at least one passing test.`);

fs.writeFileSync(
  path.join(root, 'reports', 'traceability-report.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), rows, problems }, null, 2)
);

/*
 * A filtered run (one spec file, or the Firefox subset in CI) cannot
 * cover every requirement; run-all.mjs sets YOROXY_TRACEABILITY_STATIC_ONLY
 * for those, and only the static mismatches fail the run. The full run
 * leaves it unset and uncovered requirements fail as usual.
 */
const staticOnly = process.env.YOROXY_TRACEABILITY_STATIC_ONLY === '1';
if (missing > 0 && !staticOnly) {
  console.error(`\n${missing} requirement(s) have NO passing test. See reports/traceability-report.json.`);
}
if ((missing > 0 && !staticOnly) || problems.length > 0) {
  process.exit(1);
}
