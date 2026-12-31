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
 * The baseline records at least one file under each vendored tree:
 * a record with none under a tree is malformed, and recording one
 * is refused the same way.
 *
 * A regular file is recorded by the bare SHA-256 of its bytes; a
 * symlink or a special file (FIFO, socket, device) is recorded by a
 * type-tagged hash (`symlink:<sha256>`, `special:<sha256>`), so
 * changing an entry's type can never produce the recorded value of
 * another type - in particular a regular file whose bytes happen to
 * spell `symlink:<target>` does not verify as a symlink to that
 * target, or the other way round. File modes (including the
 * executable bit) and empty directories are not recorded: the
 * vendored files are served as static files or imported as modules,
 * never executed directly, and an empty directory serves nothing,
 * so neither can change what runs. A symlinked directory is not an
 * empty directory here; it is recorded as a symlink entry.
 *
 * Where each file comes from, and what local patches it carries, is written
 * in vendor/scramjet/UPSTREAM.md.
 *
 * Recording (--update) refuses a record parent that is not a real
 * directory: mkdir recursive accepts a symlink to a directory as
 * the directory it names, so without the check the sweep and the
 * rename would delete and write outside this tree. The record
 * itself must likewise be a regular file where one stands:
 * verification reading through a symlink there would judge the
 * vendored files against a baseline outside this tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto, { randomUUID } from 'node:crypto';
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
    throw new Error(`cannot stat ${rel} (${err.code || err.message})`, { cause: err });
  }
  if (stat.isSymbolicLink()) return 'symlink:' + sha256('symlink:' + fs.readlinkSync(full));
  if (!stat.isFile()) {
    // A FIFO, socket or device is recorded by kind, never opened:
    // reading one could block forever, and replacing a vendored file
    // with one must still fail verification.
    const kind = stat.isFIFO() ? 'fifo'
      : stat.isSocket() ? 'socket'
      : stat.isBlockDevice() ? 'block-device'
      : stat.isCharacterDevice() ? 'character-device'
      : 'special';
    return 'special:' + sha256('special:' + kind);
  }
  try {
    return sha256(fs.readFileSync(full));
  } catch (err) {
    throw new Error(`cannot read ${rel} (${err.code || err.message})`, { cause: err });
  }
}

/** Map of repo-relative path -> sha256 for every vendored file. */
function measure() {
  const files = {};
  for (const dir of VENDORED_DIRS) {
    // The vendored directory itself is an entry too: replaced by
    // a symlink (or a file), listing through it would measure
    // whatever it points at and could pass against the baseline,
    // so it is recorded by type like any nested symlink and its
    // contents are not followed.
    let stat;
    try {
      stat = fs.lstatSync(path.join(ROOT, dir));
    } catch (err) {
      throw new Error(`cannot list ${dir}/ (${err.code || err.message})`, { cause: err });
    }
    if (!stat.isDirectory()) {
      files[dir] = measureFile(path.join(ROOT, dir), dir);
      continue;
    }
    let rels;
    try {
      rels = listFiles(path.join(ROOT, dir));
    } catch (err) {
      throw new Error(`cannot list ${dir}/ (${err.code || err.message})`, { cause: err });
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
 * --update is for, but never silently). What is judged is the
 * parsed files map: a duplicate JSON key resolves as JSON.parse
 * resolves it (the last stands) and a top-level key beside note
 * and files is ignored, neither separately refused - the map
 * that survives parsing is the baseline either way.
 */
function readRecord() {
  // Judged by lstat before any read (the header comment): a
  // symlink or special file at the record path is not the
  // baseline this tree carries, however well its target parses.
  let stat;
  try {
    stat = fs.lstatSync(RECORD);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read vendor/scramjet/checksums.json (${err.code || err.message})`, { cause: err });
  }
  if (!stat.isFile()) {
    throw new Error('vendor/scramjet/checksums.json is not a regular ' +
      'file; refusing to verify against a baseline through a ' +
      'symlink or special file');
  }
  let text;
  try {
    text = fs.readFileSync(RECORD, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read vendor/scramjet/checksums.json (${err.code || err.message})`, { cause: err });
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch (err) {
    throw new Error('vendor/scramjet/checksums.json is not valid JSON', { cause: err });
  }
  if (!record || typeof record.files !== 'object' || record.files === null
      || Array.isArray(record.files)) {
    throw new Error('vendor/scramjet/checksums.json has no files map');
  }
  for (const [name, hash] of Object.entries(record.files)) {
    const vendored = VENDORED_DIRS.some((dir) => name === dir || name.startsWith(dir + '/'))
      && !name.split('/').includes('..');
    if (!vendored || !/^(?:[0-9a-f]{64}|(?:symlink|special):[0-9a-f]{64})$/.test(hash)) {
      throw new Error(`vendor/scramjet/checksums.json has a malformed entry: ${name}`);
    }
  }
  // Each vendored tree stands in the baseline: an empty files
  // map, or one recording nothing under a tree, verifies an
  // equally empty tree green while recording nothing at all
  // for it, so it is malformed here rather than a baseline.
  for (const dir of VENDORED_DIRS) {
    if (!Object.keys(record.files)
      .some((name) => name === dir || name.startsWith(dir + '/'))) {
      throw new Error(
        `vendor/scramjet/checksums.json records no files under ${dir}/`);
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
  // The record's parents, judged before the mkdir and the sweep
  // below (header comment). A parent that is not there yet is
  // the mkdir's to create; one that stands as anything but a
  // real directory is refused.
  for (const rel of ['vendor', 'vendor/scramjet']) {
    let stat;
    try {
      stat = fs.lstatSync(path.join(ROOT, rel));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw new Error(`cannot stat ${rel} (${err.code || err.message})`, { cause: err });
    }
    if (!stat.isDirectory()) {
      throw new Error(`${rel} is not a real directory; refusing to ` +
        'record the baseline through a symlink or special file');
    }
  }
  fs.mkdirSync(path.dirname(RECORD), { recursive: true });
  // Sweep temp remnants a killed --update left beside the record:
  // the temp name carries its process's pid, and a remnant is
  // dropped only when that pid is dead, or is this process's pid
  // before this process has written anything (a pid-reuse
  // leftover). A live pid's remnant is an update still running
  // beside this one. Verification alone never sweeps: it writes
  // nothing. Swept before the no-change return below, so an
  // update that changes nothing still cleans a killed one's
  // remnant.
  const remnant = /^checksums\.json\.tmp-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  for (const entry of fs.readdirSync(path.dirname(RECORD), { withFileTypes: true })) {
    const match = entry.isFile() && remnant.exec(entry.name);
    if (!match) continue;
    const pid = Number(match[1]);
    let alive = pid !== process.pid;
    if (alive) {
      try {
        process.kill(pid, 0);
      } catch (err) {
        alive = err.code !== 'ESRCH';
      }
    }
    if (!alive) fs.rmSync(path.join(path.dirname(RECORD), entry.name));
  }
  const files = measure();
  // The baseline written here is one readRecord accepts: a
  // vendored tree holding no files records nothing under it,
  // and that baseline is malformed on the next read, so the
  // recording refuses it here instead of writing it.
  for (const dir of VENDORED_DIRS) {
    if (!Object.keys(files)
      .some((name) => name === dir || name.startsWith(dir + '/'))) {
      throw new Error(
        `no vendored files stand under ${dir}/; refusing to record an empty baseline for it`);
    }
  }
  let previous = null;
  try {
    previous = readRecord();
  } catch (err) {
    // A plain Error is the corrupt or unreadable baseline
    // readRecord states; anything else is a bug, and
    // recording over it would bless the bug's measurement.
    if (err?.constructor !== Error) throw err;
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
  // Written beside the record and renamed over it, so an interrupted
  // update never leaves a truncated baseline behind. A random name
  // opened with wx, as in build-assets.mjs: a leftover or planted
  // file (or symlink) at a predictable temp path is never followed
  // or overwritten. The name is held before the write, so a write
  // that fails partway still has its temp removed below.
  const tmp = `${RECORD}.tmp-${process.pid}-${randomUUID()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    // The rename replaces the file, so a standing record's
    // mode is carried onto the replacement first; a fresh
    // temp file's default mode would silently widen or
    // narrow it. A first record has no mode to carry.
    try {
      fs.chmodSync(tmp, fs.statSync(RECORD).mode & 0o7777);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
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
    if (err?.constructor !== Error) throw err;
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

/* Run only when invoked directly, including through a symlink to this
 * file: argv[1] is the path as invoked, import.meta.url the resolved
 * module, so both sides are realpath-resolved before comparing. If
 * resolution fails but the invoked name is this file's name, it
 * looks like a direct invocation that cannot be confirmed, so it
 * fails loudly instead of exiting 0 having verified nothing; an
 * unrelated argv[1] is an import, and simply does not run.
 * This check is duplicated in build-assets.mjs rather than shared:
 * the structure spec copies each script into a scratch tree with
 * only its own inputs - this one with nothing but the vendored
 * files it measures, build-assets.mjs with the src/server modules
 * and esbuild it imports - so a helper shared between the two
 * would be one more file both scratch copies must carry. */
const invokedDirectly = (() => {
  if (process.argv[1] === undefined) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch (err) {
    if (path.basename(process.argv[1]) === path.basename(fileURLToPath(import.meta.url))) {
      console.error(`cannot resolve the invoked script path ${process.argv[1]}: ${err.message}`);
      process.exit(1);
    }
    return false;
  }
})();

if (invokedDirectly) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 0) verify();
    else if (args.length === 1 && args[0] === '--update') update();
    else {
      console.error(`usage: node scripts/verify-vendor.mjs [--update] (got ${args.length} argument(s))`);
      process.exit(2);
    }
  } catch (err) {
    // A refusal this script states is one FAIL line: every
    // refusal above throws a plain Error carrying its reason,
    // and the fs failures that reach here are plain Errors
    // whose messages name the path. Anything else (a
    // TypeError from a bug in this script) is not a refusal
    // and is rethrown, so its stack stands instead of being
    // flattened into the refusal form. The build and
    // public-suffix scripts report the same way.
    if (err?.constructor !== Error) throw err;
    console.error('FAIL: ' + err.message);
    process.exit(1);
  }
}
