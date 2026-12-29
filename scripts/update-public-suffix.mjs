/*
 * Regenerates the Public Suffix List data embedded in
 * public/scramjet/scramjet.js (module 5994, between the
 * YOROXY-PSL markers) from the list at publicsuffix.org, or
 * from a local copy named on the command line.
 *
 * Only multi-label rules are embedded: a single-label public
 * suffix is the default rule (the suffix is the last label),
 * so it changes no registrable domain. Rules are stored
 * label-reversed (co.uk as uk.co, *.ck as ck.*, !www.ck as
 * ck.www!), sorted, and front-coded: each entry is one
 * base-36 digit naming how many leading characters it shares
 * with the previous entry (capped at 35), then the rest.
 * The list is Mozilla Public License 2.0; see
 * vendor/scramjet/THIRD-PARTY-LICENSES.md.
 *
 * A failed or truncated fetch must not overwrite the embedded
 * data: only an https source is fetched (a plain http source
 * is refused, never read as a local path), a non-ok response
 * is an error, and a body carrying far fewer multi-label
 * rules than the list carries is refused as not the list.
 * The bundle is replaced by renaming a fully written
 * temporary file over it, so an interrupted run leaves the
 * standing bundle as it was.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { domainToASCII, fileURLToPath } from 'node:url';

if (process.argv.length > 3) {
  console.error('usage: node scripts/update-public-suffix.mjs [source] ' +
    `(got ${process.argv.length - 2} argument(s))`);
  process.exit(2);
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'public/scramjet/scramjet.js');
const source = process.argv[2] ||
  'https://publicsuffix.org/list/public_suffix_list.dat';

let text;
if (source.startsWith('https://')) {
  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(`fetching the public suffix list failed: ` +
      `HTTP ${response.status}`);
  }
  text = await response.text();
} else if (source.startsWith('http://')) {
  throw new Error('refusing a plain http source for the public ' +
    'suffix list; name an https address or a local copy');
} else {
  text = fs.readFileSync(source, 'utf8');
}
const version = (text.match(/^\/\/ VERSION: (.+)$/m) || [])[1] || 'unknown';
const commit = (text.match(/^\/\/ COMMIT: (.+)$/m) || [])[1] || 'unknown';
// Both stand inside the marker comment in the bundle, so a
// value carrying comment or quote characters is not a list
// header and is refused rather than written into the bundle.
for (const [name, value] of [['VERSION', version], ['COMMIT', commit]]) {
  if (!/^[\w.-]+$/.test(value)) {
    throw new Error(`public suffix list ${name} is not a plain ` +
      `version token: ${JSON.stringify(value)}`);
  }
}

const rules = [];
for (const line of text.split('\n')) {
  const rule = line.trim();
  if (!rule || rule.startsWith('//')) continue;
  const exception = rule.startsWith('!');
  const body = exception ? rule.slice(1) : rule;
  const labels = body.split('.');
  if (labels.length < 2) continue;
  const ascii = labels.map((label) =>
    label === '*' ? '*' : domainToASCII(label));
  if (ascii.some((label) => !label)) {
    throw new Error(`cannot punycode rule: ${rule}`);
  }
  rules.push(ascii.reverse().join('.') + (exception ? '!' : ''));
}
// The standing list carries 9,199 multi-label rules. The
// floor is a design choice, set far below that and far above
// what an error page or a truncated body parses to: a body
// under it is not the list, and the bundle stands unchanged.
if (rules.length < 5000) {
  throw new Error(`only ${rules.length} multi-label rules parsed; ` +
    'that is not the public suffix list, bundle left unchanged');
}
rules.sort();

let previous = '';
const coded = rules.map((rule) => {
  let shared = 0;
  while (shared < 35 && shared < previous.length &&
      shared < rule.length && previous[shared] === rule[shared]) {
    shared++;
  }
  previous = rule;
  return shared.toString(36) + rule.slice(shared);
}).join(' ');

const bundle = fs.readFileSync(target, 'utf8');
const pattern =
  /\/\*YOROXY-PSL-BEGIN [^*]*\*\/"[^"]*"\/\*YOROXY-PSL-END\*\//;
if (!pattern.test(bundle)) {
  throw new Error('YOROXY-PSL markers not found in scramjet.js');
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
  fs.renameSync(tmp, target);
} catch (err) {
  try { fs.unlinkSync(tmp); } catch { /* nothing written yet */ }
  throw err;
}
console.log(`public suffix data: ${rules.length} multi-label rules, ` +
  `${coded.length} bytes front-coded, list ${version} (${commit})`);
