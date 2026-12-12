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
 * Verification runs before the test suite (`pretest`), as part of
 * `npm run check`, and as its own CI step, so a vendored change whose
 * checksums were not re-recorded fails locally before it can fail CI.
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

function measureFile(full, rel) {
  let stat;
  try {
    stat = fs.lstatSync(full);
  } catch (err) {
    throw new Error(`cannot stat ${rel} (${err.code || err.message})`);
  }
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
  try {
    return sha256(fs.readFileSync(full));
  } catch (err) {
    throw new Error(`cannot read ${rel} (${err.code || err.message})`);
  }
}

/** Map of repo-relative path -> sha256 for every vendored file. */
function measure() {
  const files = {};
  for (const dir of VENDORED_DIRS) {
    let rels;
    try {
      rels = listFiles(path.join(ROOT, dir));
    } catch (err) {
      throw new Error(`cannot list ${dir}/ (${err.code || err.message})`);
    }
    for (const rel of rels) {
      files[`${dir}/${rel}`] = measureFile(path.join(ROOT, dir, rel), `${dir}/${rel}`);
    }
  }
  return files;
}

/*
 * The recorded baseline, or null when there is none. A record that
 * exists but cannot be read or parsed is an error with a message,
 * not a stack trace: verify fails on it, and --update reports it
 * before replacing it (replacing a corrupt baseline is what
 * --update is for, but never silently).
 */
function readRecord() {
  let text;
  try {
    text = fs.readFileSync(RECORD, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read vendor/scramjet/checksums.json (${err.code || err.message})`);
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    throw new Error('vendor/scramjet/checksums.json is not valid JSON');
  }
  if (!record || typeof record.files !== 'object' || record.files === null
      || Array.isArray(record.files)) {
    throw new Error('vendor/scramjet/checksums.json has no files map');
  }
  for (const [name, hash] of Object.entries(record.files)) {
    const vendored = VENDORED_DIRS.some((dir) => name.startsWith(dir + '/'))
      && !name.split('/').includes('..');
    if (!vendored || !/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error(`vendor/scramjet/checksums.json has a malformed entry: ${name}`);
    }
  }
  return record;
}

function diffRecord(record, files) {
  const changes = [];
  for (const [name, hash] of Object.entries(record?.files ?? {})) {
    if (!(name in files)) changes.push(`removed: ${name}`);
    else if (files[name] !== hash) changes.push(`changed: ${name}`);
  }
  for (const name of Object.keys(files)) {
    if (!(name in (record?.files ?? {}))) changes.push(`added: ${name}`);
  }
  return changes;
}

function update() {
  const files = measure();
  let previous = null;
  try {
    previous = readRecord();
  } catch (err) {
    console.error(`warning: ${err.message}; recording a fresh baseline`);
  }
  // What is about to become the baseline is shown before it is
  // written, so --update cannot quietly bless a change nobody saw.
  const changes = diffRecord(previous, files);
  if (changes.length === 0) {
    console.log('vendor/scramjet/checksums.json already matches; nothing to update');
    return;
  }
  for (const change of changes) console.log(change);
  const record = {
    note: 'Baseline of the vendored Scramjet / Wisp files (see vendor/scramjet/UPSTREAM.md). Regenerate with: node scripts/verify-vendor.mjs --update',
    files,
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
  let record;
  try {
    record = readRecord();
  } catch (err) {
    console.error('FAIL: ' + err.message);
    process.exit(1);
  }
  if (record === null) {
    console.error('FAIL: vendor/scramjet/checksums.json is missing');
    process.exit(1);
  }
  const files = measure();
  const problems = diffRecord(record, files).map((change) =>
    change
      .replace(/^removed: /, '')
      .replace(/^changed: /, '')
      .replace(/^added: /, '') +
    (change.startsWith('removed:')
      ? ' is recorded but missing'
      : change.startsWith('changed:')
        ? ' differs from the recorded checksum'
        : ' is not recorded in vendor/scramjet/checksums.json'));
  if (problems.length) {
    for (const p of problems) console.error('FAIL: ' + p);
    console.error('If the change is deliberate, re-record the checksums with:'
      + ' node scripts/verify-vendor.mjs --update');
    process.exit(1);
  }
  console.log(`vendored Scramjet / Wisp files match vendor/scramjet/checksums.json (${Object.keys(files).length} files)`);
}

const args = process.argv.slice(2);
try {
  if (args.length === 0) verify();
  else if (args.length === 1 && args[0] === '--update') update();
  else {
    console.error(`usage: node scripts/verify-vendor.mjs [--update] (got: ${args.join(' ')})`);
    process.exit(2);
  }
} catch (err) {
  console.error('FAIL: ' + err.message);
  process.exit(1);
}
