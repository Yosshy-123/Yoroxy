/*
 * Static consistency checks between the code, the documents, and the
 * test configuration. Each fact below is stated in more than one
 * place; these tests fail when the statements drift apart.
 *
 * CONS-T1  The residual reach-path counts in SECURITY.md,
 *          test/traceability.json, and the reach-paths spec agree.
 * CONS-T2  The site-permission feature list is the same in
 *          common/config.js, SECURITY.md, the tab frame's allow
 *          delegation, the Scramjet patch's interception table, and
 *          the prompt/settings wording tables.
 * CONS-T3  The permission caps, dialog timeout, block cooldown, and
 *          grant guard in the code match the numbers SECURITY.md and
 *          README.md state.
 * CONS-T4  Every YOROXY_* environment variable the test harness reads
 *          is documented in README.md.
 * CONS-T5  The Firefox subset list names real spec files, is the one
 *          list CI and README.md both use, and includes the security
 *          specs whose behaviour differs by engine.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** Backtick-quoted names in a text fragment, in order. */
const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** Single-quoted strings in a text fragment, in order. */
const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);

function matchOne(text, pattern, what) {
  const m = text.match(pattern);
  assert.ok(m, `${what} not found`);
  return m;
}

/** A `var NAME = <digits and multiplications>;` constant's value. */
function numericConstant(text, name) {
  const expr = matchOne(text, new RegExp(`\\b${name}\\s*=\\s*([0-9][0-9* ]*);`), name)[1];
  return expr.split('*').reduce((acc, part) => acc * Number(part.trim()), 1);
}

describe('consistency', () => {
  it('CONS-T1: the residual reach-path counts agree across SECURITY.md, traceability.json, and the spec', () => {
    covers('CONS-T1', ['SECURITY-REACH-PATHS', 'DOC-REFERENCES']);
    const spec = read('test/specs/security/reach-paths.spec.mjs');
    const total = Number(matchOne(spec, /Array\.from\(\{ length: (\d+) \}/, 'reach technique count')[1]);
    const reached = (matchOne(spec, /const REACHED = new Set\(\[([^\]]*)\]\)/, 'REACHED set')[1].match(/\d+/g) || []).length;

    const security = read('SECURITY.md');
    const sec = matchOne(
      security,
      /of the (\d+) reach techniques probed in `test\/specs\/security\/reach-paths\.spec\.mjs`, (\d+) are blocked/,
      'SECURITY.md residual-risk counts'
    );
    assert.equal(Number(sec[1]), total, 'SECURITY.md technique count');
    assert.equal(Number(sec[2]), total - reached, 'SECURITY.md blocked count');

    const traceability = JSON.parse(read('test/traceability.json'));
    const entry = traceability.requirements.find((r) => r.id === 'SECURITY-REACH-PATHS');
    assert.ok(entry, 'SECURITY-REACH-PATHS in traceability.json');
    const desc = matchOne(entry.description, /only (\d+) residual paths? out of (\d+)/, 'traceability residual count');
    assert.equal(Number(desc[1]), reached, 'traceability residual count');
    assert.equal(Number(desc[2]), total, 'traceability technique count');
  });

  it('CONS-T2: the permission feature list is identical in config, SECURITY.md, delegation, patch, and wording', () => {
    covers('CONS-T2', ['SECURITY-SITE-PERMISSIONS', 'DOC-REFERENCES']);
    const config = read('public/assets/js/common/config.js');
    const features = quoted(matchOne(config, /PERMISSION_FEATURES: Object\.freeze\(\[([\s\S]*?)\]\)/, 'PERMISSION_FEATURES')[1]);
    assert.equal(new Set(features).size, features.length, 'PERMISSION_FEATURES has no duplicates');

    const security = read('SECURITY.md');
    const listed = matchOne(
      security,
      /intercepts the request APIs for (\d+) powerful features: ([^.]+)\./,
      'SECURITY.md feature list'
    );
    assert.equal(Number(listed[1]), features.length, 'SECURITY.md feature count');
    assert.deepEqual(backticked(listed[2]), features, 'SECURITY.md lists the config features in order');

    // The tab frame's allow delegation: prompted features with a
    // Permissions-Policy name are delegated to 'self' alongside the
    // unprompted ones; the five prompted features without such a name
    // are absent, controlled by the prompt alone.
    const tabManager = read('public/assets/js/container/tab-manager.js');
    const allow = matchOne(tabManager, /var TAB_ALLOW = \[([\s\S]*?)\]\.join/, 'TAB_ALLOW')[1];
    const delegated = [...allow.matchAll(/"([a-z-]+) 'self'"/g)].map((m) => m[1]);
    const noPolicyName = backticked(
      matchOne(security, /Five prompted features \(([^)]+)\) have no `Permissions-Policy` name/, 'features without a policy name')[1]
    );
    const unprompted = backticked(
      matchOne(security, /^- `fullscreen`.*are delegated without the dialog/m, 'unprompted delegated features')[0]
    );
    const expectedDelegated = [
      ...features.filter((f) => !noPolicyName.includes(f)),
      ...unprompted,
    ].sort();
    assert.deepEqual([...delegated].sort(), expectedDelegated, 'TAB_ALLOW self delegation');
    for (const f of noPolicyName) assert.ok(features.includes(f), `${f} is a prompted feature`);

    // The patch intercepts every feature by name, and every feature
    // name its fixed-feature table uses is a config feature.
    const patch = read('public/assets/js/container/scramjet-patch.js').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const f of features) {
      assert.ok(patch.includes(`'${f}'`), `the patch names ${f} outside comments`);
    }
    for (const table of patch.matchAll(/fixedFeatures\(\[([^\]]*)\]\)/g)) {
      for (const f of quoted(table[1])) assert.ok(features.includes(f), `fixedFeatures names unknown feature ${f}`);
    }

    // The prompt phrases and the settings labels cover exactly the list.
    for (const [file, table] of [
      ['public/assets/js/ui/permission-dialog.js', 'FEATURE_PHRASES'],
      ['public/assets/js/pages/settings.js', 'FEATURE_LABELS'],
    ]) {
      const body = matchOne(read(file), new RegExp(`var ${table} = \\{([\\s\\S]*?)\\n  \\};`), table)[1];
      const keys = [...body.matchAll(/'([a-z-]+)':/g)].map((m) => m[1]);
      assert.deepEqual(keys, features, `${table} in ${file}`);
    }
  });

  it('CONS-T3: permission caps, timeout, cooldown, and guard match SECURITY.md and README.md', () => {
    covers('CONS-T3', ['SECURITY-SITE-PERMISSIONS', 'DOC-REFERENCES']);
    const security = read('SECURITY.md');
    const readme = read('README.md');
    const container = read('public/assets/js/container/container.js');
    const bridge = read('public/assets/js/container/bridge-proxy.js');
    const dialog = read('public/assets/js/ui/permission-dialog.js');
    const schema = read('public/assets/js/common/settings/schema.js');
    const config = read('public/assets/js/common/config.js');

    const maxFeatures = Number(matchOne(config, /MAX_PERMISSION_FEATURES: (\d+)/, 'MAX_PERMISSION_FEATURES')[1]);
    assert.ok(security.includes(`a feature list of at most ${maxFeatures} entries`), 'SECURITY.md feature-list cap');

    const inFlight = numericConstant(bridge, 'MAX_PERMISSION_IN_FLIGHT');
    const perTab = numericConstant(bridge, 'MAX_PERMISSION_PER_TAB');
    assert.ok(
      security.includes(`In-flight requests are capped (${inFlight} overall, ${perTab} per tab)`),
      'SECURITY.md in-flight caps'
    );

    const queue = numericConstant(container, 'MAX_PERMISSION_QUEUE');
    assert.equal(numericConstant(dialog, 'MAX_PENDING'), queue, 'dialog pending cap equals the container queue cap');
    assert.ok(
      security.includes(`at most ${queue} distinct requests are showing or queued`),
      'SECURITY.md queue cap'
    );

    const timeoutSeconds = numericConstant(container, 'PERMISSION_DIALOG_TIMEOUT_MS') / 1000;
    assert.ok(security.includes(`left unanswered for ${timeoutSeconds} seconds`), 'SECURITY.md dialog timeout');
    assert.ok(readme.includes(`left unanswered for ${timeoutSeconds} seconds`), 'README.md dialog timeout');

    const cooldownMinutes = numericConstant(container, 'PERMISSION_BLOCK_COOLDOWN_MS') / 60000;
    assert.ok(security.includes(`starts a ${cooldownMinutes}-minute cooldown`), 'SECURITY.md block cooldown');
    assert.ok(readme.includes(`for ${cooldownMinutes} minutes`), 'README.md block cooldown');

    const maxGrants = numericConstant(schema, 'MAX_PERMISSIONS');
    assert.ok(security.includes(`At most ${maxGrants} entries are stored`), 'SECURITY.md stored-grant cap');
    assert.ok(readme.includes(`up to ${maxGrants} grants`), 'README.md stored-grant cap');

    const guardMs = numericConstant(dialog, 'GRANT_GUARD_MS');
    assert.ok(security.includes(`ignore activation for ${guardMs} ms`), 'SECURITY.md grant guard');
  });

  it('CONS-T4: every YOROXY_* variable the test harness reads is documented in README.md', () => {
    covers('CONS-T4', ['DOC-REFERENCES', 'TEST-TRACEABILITY']);
    const harnessFiles = [
      'test/run-all.mjs',
      'test/run-coverage.mjs',
      ...fs.readdirSync(path.join(root, 'test/support')).filter((f) => f.endsWith('.mjs')).map((f) => `test/support/${f}`),
      ...fs.readdirSync(path.join(root, 'test/fixtures/target-site')).filter((f) => f.endsWith('.mjs')).map((f) => `test/fixtures/target-site/${f}`),
    ];
    const names = new Set();
    for (const file of harnessFiles) {
      for (const m of read(file).matchAll(/\b(YOROXY_[A-Z_]+)\b/g)) names.add(m[1]);
    }
    assert.ok(names.size > 0, 'harness variables found');
    const readme = read('README.md');
    for (const name of names) {
      assert.ok(readme.includes(`\`${name}\``), `${name} is documented in README.md`);
    }
  });

  it('CONS-T5: the Firefox subset list is the single list CI and README.md use, naming real specs', () => {
    covers('CONS-T5', ['STRUCTURE', 'DOC-REFERENCES']);
    const entries = read('test/firefox-subset.txt').split('\n').map((l) => l.trim()).filter(Boolean);
    assert.equal(new Set(entries).size, entries.length, 'no duplicate entries');

    const specFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (entry.name.endsWith('.spec.mjs')) specFiles.push(rel);
      }
    };
    for (const dir of ['test/specs', 'test/visual', 'test/a11y']) walk(dir);
    for (const entry of entries) {
      assert.ok(specFiles.some((f) => f.includes(entry)), `${entry} matches a spec file`);
    }
    for (const required of ['security/reach-paths', 'security/exposure', 'security/ui-isolation', 'security/top-isolation']) {
      assert.ok(entries.includes(required), `the subset includes ${required}`);
    }

    assert.ok(read('.github/workflows/ci.yml').includes('test/firefox-subset.txt'), 'CI reads the subset list');
    assert.ok(read('README.md').includes('test/firefox-subset.txt'), 'README.md reads the subset list');
  });
});
