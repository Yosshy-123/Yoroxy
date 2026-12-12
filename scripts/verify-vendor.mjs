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

/*
 * Every vendored file, symlinks included as themselves: a symlink is
 * recorded by its target path text, never followed, so replacing a
 * vendored file with a link to elsewhere cannot pass verification.
 */
function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function measureFile(full) {
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink()) return sha256('symlink:' + fs.readlinkSync(full));
  if (!stat.isFile()) {
    // A FIFO, socket or device is recorded by kind, never opened:
    // reading one could block forever, and replacing a vendored file
    // with one must still fail verification.
    const kind = stat.isFIFO() ? 'fifo'
      : stat.isSocket() ? 'socket'
      : stat.isBlockDevice() ? 'block-device'
      : stat.isCharacterDevice() ? 'character-device'
      : 'special';
    return sha256('special:' + kind);
  }
  return sha256(fs.readFileSync(full));
}

/** Map of repo-relative path -> sha256 for every vendored file. */
function measure() {
  const files = {};
  for (const dir of VENDORED_DIRS) {
    for (const rel of listFiles(path.join(ROOT, dir))) {
      files[`${dir}/${rel}`] = measureFile(path.join(ROOT, dir, rel));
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
  // Written beside the record and renamed over it, so an interrupted
  // update never leaves a truncated baseline behind.
  const tmp = `${RECORD}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n');
    fs.renameSync(tmp, RECORD);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* nothing written yet */ }
    throw err;
  }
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

const args = process.argv.slice(2);
if (args.length === 0) verify();
else if (args.length === 1 && args[0] === '--update') update();
else {
  console.error(`usage: node scripts/verify-vendor.mjs [--update] (got: ${args.join(' ')})`);
  process.exit(2);
}
