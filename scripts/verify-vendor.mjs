/*
 * Checks that the vendored Scramjet / Wisp files are exactly the ones
 * recorded in vendor/scramjet/checksums.json:
 *
 *   public/scramjet/**    browser bundles served as static files
 *   src/server/wisp/**    the Wisp server implementation
 *
 *   node scripts/verify-vendor.mjs            verify (exit 1 on any difference)
 *   node scripts/verify-vendor.mjs --update   record the current files as the
 *                                             new baseline (after a deliberate
 *                                             vendor update or patch change)
 *
 * Where each file comes from, and what local patches it carries, is written
 * in vendor/scramjet/UPSTREAM.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = path.join(ROOT, 'vendor', 'scramjet', 'checksums.json');
const VENDORED_DIRS = ['public/scramjet', 'src/server/wisp'];

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/** Map of repo-relative path -> sha256 for every vendored file. */
function measure() {
  const files = {};
  for (const dir of VENDORED_DIRS) {
    for (const rel of listFiles(path.join(ROOT, dir))) {
      files[`${dir}/${rel}`] = sha256(fs.readFileSync(path.join(ROOT, dir, rel)));
    }
  }
  return files;
}

function update() {
  const record = {
    note: 'Baseline of the vendored Scramjet / Wisp files (see vendor/scramjet/UPSTREAM.md). Regenerate with: node scripts/verify-vendor.mjs --update',
    files: measure(),
  };
  fs.mkdirSync(path.dirname(RECORD), { recursive: true });
  fs.writeFileSync(RECORD, JSON.stringify(record, null, 2) + '\n');
  console.log(`vendor/scramjet/checksums.json updated (${Object.keys(record.files).length} files)`);
}

function verify() {
  const record = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  const files = measure();
  const problems = [];
  for (const [name, hash] of Object.entries(record.files)) {
    if (!(name in files)) problems.push(`${name} is recorded but missing`);
    else if (files[name] !== hash) problems.push(`${name} differs from the recorded checksum`);
  }
  for (const name of Object.keys(files)) {
    if (!(name in record.files)) problems.push(`${name} is not recorded in vendor/scramjet/checksums.json`);
  }
  if (problems.length) {
    for (const p of problems) console.error('FAIL: ' + p);
    process.exit(1);
  }
  console.log(`vendored Scramjet / Wisp files match vendor/scramjet/checksums.json (${Object.keys(files).length} files)`);
}

if (process.argv.includes('--update')) update();
else verify();
