/*
 * Regenerates the Public Suffix List data embedded in
 * public/scramjet/scramjet.js (module 5994, between the
 * YOROXY-PSL markers) from the list at publicsuffix.org, or
 * from a local copy named on the command line.
 *
 * Only multi-label rules are embedded: a single-label public
 * suffix is the default rule (the suffix is the last label),
 * so it changes no registrable domain. A single-label
 * exception rule (!ck) is not that default - it would make
 * the label itself registrable - and the embedded coding
 * cannot carry it, so it is refused rather than dropped
 * silently. Rules are stored
 * label-reversed (co.uk as uk.co, *.ck as ck.*, !www.ck as
 * ck.www!), sorted, and front-coded: each entry is one
 * base-36 digit naming how many leading characters it shares
 * with the previous entry (capped at 35), then the rest.
 * The list is Mozilla Public License 2.0; see
 * vendor/scramjet/THIRD-PARTY-LICENSES.md.
 *
 * A failed, timed-out or truncated fetch must not overwrite
 * the embedded data: only an https source is fetched (a plain http source
 * is refused, never read as a local path) and redirects are
 * refused, so the list comes from the named address or not at
 * all - a legitimate move of the list therefore fails here
 * until the new address is named - a non-ok response
 * is an error, a body without the list's VERSION and COMMIT
 * headers is refused (its provenance would stand in the
 * bundle as unknown), and a body carrying far fewer distinct
 * multi-label rules than the list carries is refused as not
 * the list; a rule repeated in the body is embedded once and
 * counts once toward that floor.
 * The bundle is replaced by renaming a fully written
 * temporary file over it, so an interrupted run leaves the
 * standing bundle as it was, and the replacement carries
 * the standing bundle's file mode. A temporary remnant a
 * killed run left beside the bundle is swept before the
 * write when the pid its name carries is dead (a live pid's
 * remnant is a run still writing beside this one). The
 * bundle path itself must be a regular file: a symlink
 * there is refused rather than read through and replaced
 * as a link, which would leave the link's target carrying
 * the old data, and its parent directories must be real
 * directories, since a symlinked parent would land the
 * read and the rename outside the tree the same way. A
 * list whose VERSION is
 * older than the version embedded in the bundle is refused:
 * updating must not roll the embedded data back to a stale
 * list (an equal version re-embeds, so a rerun is harmless).
 * A marker pair whose embedded version does not stand in
 * that timestamp form is refused the same way: with no
 * version to order against, the rollback check cannot run,
 * and overwriting anyway would embed the list unchecked.
 * VERSION stands in the list's timestamp form
 * (YYYY-MM-DD_HH-MM-SS_UTC), the form the rollback
 * comparison orders; a VERSION in any other form is refused
 * rather than embedded, where it would stand in the bundle
 * as a version no later list could be ordered against.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { domainToASCII, fileURLToPath } from 'node:url';

async function main() {
  if (process.argv.length > 3) {
    console.error('usage: node scripts/update-public-suffix.mjs [source] ' +
      `(got ${process.argv.length - 2} argument(s))`);
    process.exit(2);
  }

  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const target = path.join(root, 'public/scramjet/scramjet.js');
  // An empty source is a usage error, not the default list:
  // named, it asks for a fetch the caller did not spell.
  if (process.argv[2] === '') {
    console.error('usage: node scripts/update-public-suffix.mjs [source] ' +
      '(an https address or a local copy; no options)');
    process.exit(2);
  }
  const source = process.argv[2] ||
    'https://publicsuffix.org/list/public_suffix_list.dat';
  if (source.startsWith('-')) {
    console.error('usage: node scripts/update-public-suffix.mjs [source] ' +
      '(an https address or a local copy; no options)');
    process.exit(2);
  }

  // The bundle's parent directories are real directories, judged
  // before any fetch (header comment): the regular-file check on
  // the bundle itself below cannot see a symlinked parent, and
  // reading and renaming through one would update a bundle
  // outside this tree.
  for (const rel of ['public', 'public/scramjet']) {
    let stat;
    try {
      stat = fs.lstatSync(path.join(root, rel));
    } catch (err) {
      throw new Error(`${rel} cannot be stated (${err.code || err.message}); ` +
        'refusing to update the bundle under it', { cause: err });
    }
    if (!stat.isDirectory()) {
      throw new Error(`${rel} is not a real directory; refusing to ` +
        'update the bundle through a symlink or special file');
    }
  }

  let text;
  if (source.startsWith('https://')) {
    // A fetch that never answers must not hang the update:
    // 30 seconds (a design choice) bounds the whole fetch,
    // body included, and a timeout leaves the bundle as it
    // stands, as a failed fetch does. The body's size is
    // not bounded here: no measured list size stands behind
    // a cap, and the rule floor below judges what arrived.
    try {
      const response = await fetch(source, {
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new Error(`fetching the public suffix list failed: ` +
          `HTTP ${response.status}`);
      }
      text = await response.text();
    } catch (err) {
      // A failed or timed-out fetch is a refusal like the
      // non-ok response above, stated in the same form; the
      // fetch itself throws a TypeError (or the timeout's
      // DOMException) whose cause names the failure.
      if (err?.constructor === Error) throw err;
      throw new Error('fetching the public suffix list failed: ' +
        `${err.cause?.message ?? err.message}`, { cause: err });
    }
  } else if (source.startsWith('http://')) {
    throw new Error('refusing a plain http source for the public ' +
      'suffix list; name an https address or a local copy');
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(source)) {
    // An address in some other scheme spelling (HTTPS:// included)
    // is neither the https address nor a local copy this script
    // reads; it is a usage error, not a path to open.
    console.error('usage: node scripts/update-public-suffix.mjs [source] ' +
      '(an https address or a local copy; no options)');
    process.exit(2);
  } else {
    text = fs.readFileSync(source, 'utf8');
  }
  const version = (text.match(/^\/\/ VERSION: (.+)$/m) || [])[1];
  const commit = (text.match(/^\/\/ COMMIT: (.+)$/m) || [])[1];
  if (!version || !commit) {
    throw new Error('the public suffix list body carries no ' +
      `${!version ? 'VERSION' : 'COMMIT'} header; ` +
      'that is not the list, bundle left unchanged');
  }
  // Both stand inside the marker comment in the bundle, so a
  // value carrying comment or quote characters is not a list
  // header and is refused rather than written into the bundle.
  // VERSION is held to the list's timestamp form, not merely
  // to a plain token: the rollback comparison below orders
  // versions as strings, which orders timestamps, and a token
  // like 9999 embedded as the version would stand above every
  // real timestamp and refuse every later update as a rollback.
  // The fields are held to a real calendar date and time for
  // the same reason: 9999-99-99_99-99-99_UTC in timestamp
  // shape alone would embed above every real timestamp the
  // same way, and a day past its month's end (2026-02-31)
  // would embed as a version no real list carries, ordering
  // above that month's real lists in the rollback
  // comparison. The embedded version below is judged by
  // this same reading.
  const isTimestampVersion = (value) => {
    const fields = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})_UTC$/
      .exec(value);
    if (!fields) return false;
    const [, year, month, day, hour, minute, second] =
      fields.map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30,
      31, 31, 30, 31, 30, 31][month - 1];
    return daysInMonth !== undefined && day >= 1 &&
      day <= daysInMonth &&
      hour <= 23 && minute <= 59 && second <= 59;
  };
  // A future timestamp in the same form embeds above every
  // real list the same way, and every later update is then
  // refused as a rollback. One day of clock skew is allowed
  // (a design choice); beyond it the header is not a list
  // this run can trust.
  const versionTime = Date.parse(
    version.replace(/_(\d{2})-(\d{2})-(\d{2})_UTC$/, 'T$1:$2:$3Z'));
  if (isTimestampVersion(version) &&
      versionTime > Date.now() + 24 * 60 * 60 * 1000) {
    throw new Error('public suffix list VERSION is dated in ' +
      `the future: ${JSON.stringify(version)}; bundle left unchanged`);
  }
  if (!isTimestampVersion(version)) {
    throw new Error('public suffix list VERSION is not a ' +
      `YYYY-MM-DD_HH-MM-SS_UTC timestamp: ${JSON.stringify(version)}`);
  }
  if (!/^[\w.-]+$/.test(commit)) {
    throw new Error('public suffix list COMMIT is not a plain ' +
      `version token: ${JSON.stringify(commit)}`);
  }

  const rules = new Set();
  for (const line of text.split('\n')) {
    const rule = line.trim();
    if (!rule || rule.startsWith('//')) continue;
    const exception = rule.startsWith('!');
    const body = exception ? rule.slice(1) : rule;
    const labels = body.split('.');
    if (labels.length < 2) {
      // A single-label suffix is the default rule and embeds
      // as nothing; a single-label exception is not (header
      // comment), so dropping it would silently change the
      // registrable domain the embedded data produces.
      if (exception) {
        throw new Error('public suffix exception rule is a ' +
          'single label, which the embedded coding cannot ' +
          `carry: ${JSON.stringify(rule)}`);
      }
      continue;
    }
    const ascii = labels.map((label) =>
      label === '*' ? '*' : domainToASCII(label));
    // The coded rules stand inside a quoted string in the bundle,
    // space-joined, with '!' marking an exception, so a label
    // carrying a quote, a space or any other non-LDH character
    // would break out of that string or corrupt the coding:
    // domainToASCII passes such characters through (a"b stays
    // a"b). Only letters, digits and hyphens stand, with '*'
    // as the whole leftmost label and nowhere else, as in the
    // header check above.
    const plain = ascii.every((label, index) =>
      label === '*' ? index === 0 : /^[a-z0-9-]+$/.test(label));
    if (!plain) {
      throw new Error('public suffix rule is not plain LDH labels: ' +
        JSON.stringify(rule));
    }
    rules.add(ascii.reverse().join('.') + (exception ? '!' : ''));
  }
  // The standing list carries far more multi-label rules than
  // the floor. The floor is a design choice, set far below
  // that and far above what an error page or a truncated body
  // parses to: a body under it is not the list, and the bundle
  // stands unchanged.
  // The count is of distinct rules: one rule repeated past the
  // floor is still one rule, not the list.
  if (rules.size < 5000) {
    throw new Error(`only ${rules.size} distinct multi-label rules parsed; ` +
      'that is not the public suffix list, bundle left unchanged');
  }
  const sorted = [...rules].sort();

  let previous = '';
  const coded = sorted.map((rule) => {
    let shared = 0;
    while (shared < 35 && shared < previous.length &&
        shared < rule.length && previous[shared] === rule[shared]) {
      shared++;
    }
    previous = rule;
    return shared.toString(36) + rule.slice(shared);
  }).join(' ');

  // The bundle path is a regular file, not a link to one
  // (header comment): read through a symlink and renamed over
  // the link, the update would land beside the target the
  // link names and leave that target stale; a special file
  // could block the read itself.
  if (!fs.lstatSync(target).isFile()) {
    throw new Error('public/scramjet/scramjet.js is not a regular ' +
      'file; refusing to update through a symlink or special file');
  }
  const bundle = fs.readFileSync(target, 'utf8');
  const pattern =
    /\/\*YOROXY-PSL-BEGIN [^*]*\*\/"[^"]*"\/\*YOROXY-PSL-END\*\//;
  // Exactly one marker pair: replacing the first of two would
  // leave the second pair's stale data standing in the bundle.
  const markerPairs = bundle.match(new RegExp(pattern, 'g')) ?? [];
  if (markerPairs.length === 0) {
    throw new Error('YOROXY-PSL markers not found in scramjet.js');
  }
  if (markerPairs.length !== 1) {
    throw new Error(`YOROXY-PSL markers stand ${markerPairs.length} ` +
      'times in scramjet.js; expected exactly one pair, ' +
      'bundle left unchanged');
  }
  // The embedded version is read from the pair itself, in the
  // timestamp form the incoming VERSION is held to above. A
  // pair carrying no such version (a hand-edited or corrupted
  // marker) leaves the rollback comparison nothing to order
  // against, so the update is refused rather than embedded
  // unchecked.
  const embedded = markerPairs[0].match(
    /^\/\*YOROXY-PSL-BEGIN (\S+) /)?.[1];
  if (!embedded || !isTimestampVersion(embedded)) {
    throw new Error('the YOROXY-PSL marker in scramjet.js carries ' +
      'no embedded version in YYYY-MM-DD_HH-MM-SS_UTC form; ' +
      'refusing to overwrite it without a rollback check, ' +
      'bundle left unchanged');
  }
  if (version < embedded) {
    throw new Error(`public suffix list ${version} is older than the ` +
      `embedded ${embedded}; refusing to roll the bundle back, ` +
      'bundle left unchanged');
  }
  // Sweep temp remnants a killed run left beside the bundle,
  // as in verify-vendor.mjs: the temp name carries its
  // process's pid, and a remnant is dropped only when that pid
  // is dead, or is this process's pid before this process has
  // written anything (a pid-reuse leftover). A live pid's
  // remnant is an update still running beside this one.
  const remnant = /^scramjet\.js\.tmp-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  for (const entry of fs.readdirSync(path.dirname(target), { withFileTypes: true })) {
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
    if (!alive) fs.rmSync(path.join(path.dirname(target), entry.name));
  }
  // Written beside the bundle under a random name opened with
  // wx and renamed over it, as in verify-vendor.mjs: an
  // interrupted run never leaves a truncated bundle, and a
  // leftover or planted file at a predictable temp path is
  // never followed or overwritten.
  const tmp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  try {
    fs.writeFileSync(tmp, bundle.replace(pattern,
      `/*YOROXY-PSL-BEGIN ${version} ${commit}*/"${coded}"` +
      '/*YOROXY-PSL-END*/'), { flag: 'wx' });
    // The rename replaces the file, so the standing bundle's
    // mode is carried onto the replacement first; a fresh temp
    // file's default mode would silently widen or narrow it.
    fs.chmodSync(tmp, fs.statSync(target).mode & 0o7777);
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* nothing written yet */ }
    throw err;
  }
  console.log(`public suffix data: ${rules.size} multi-label rules, ` +
    `${coded.length} bytes front-coded, list ${version} (${commit})`);
}

// A refusal this script states is one FAIL line, as
// verify-vendor.mjs reports it: every refusal in main()
// throws a plain Error carrying its reason, and the fs
// failures that reach here are plain Errors whose messages
// name the path. Anything else (a TypeError from a bug in
// this script) is not a refusal and is rethrown, so its
// stack stands instead of being flattened into the refusal
// form.
try {
  await main();
} catch (err) {
  if (err?.constructor !== Error) throw err;
  console.error('FAIL: ' + err.message);
  process.exit(1);
}
