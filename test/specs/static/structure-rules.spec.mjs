/*
 * Static checks that need no browser: script load order and directory
 * dependencies, documentation references, vendored checksums, and the
 * production entry point's defaults.
 *
 * R-STR-01  In every page's bundle (scripts/build-assets.mjs manifest)
 *           each source comes after the sources whose members it uses
 *           while loading, and boot-seal.js is last.
 * R-STR-02  A browser script depends only on the directories its own may:
 *           common <- protocol <- container / ui; pages use common only.
 * R-DOC-01  Every *.md file named in the code exists.
 * R-SUP-01  The vendored Scramjet / Wisp files are the recorded ones.
 * R-SEC-04  The real entry point passes no test-only switch.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { covers } from '../../support/traceability.mjs';
import { root, scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { PAGES } from '../../../scripts/build-assets.mjs';

const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function walk(dir, filter, out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (['node_modules', '.git', 'reports'].includes(entry.name)) continue;
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, filter, out);
    else if (filter(rel)) out.push(rel);
  }
  return out;
}

describe('structure rules', () => {
  it('R-STR-01: every bundle lists a source after the sources it uses while loading', () => {
    covers('R-STR-01', ['SCRIPT-DEPENDENCIES']);
    const { loadTimeUsesOf, files } = scanBrowserScripts();
    assert.ok(PAGES.length >= 6);
    for (const page of PAGES) {
      // The bundle runs its sources concatenated in manifest order, so
      // the manifest is the load order.
      const order = page.js.map((rel) => `public/${rel}`);
      assert.equal(order.at(-1), 'public/assets/js/common/boot-seal.js', `${page.html}: boot-seal.js is last`);
      for (const [i, script] of order.entries()) {
        assert.ok(files.includes(script), `${page.html}: ${script} is a browser source`);
        for (const dep of loadTimeUsesOf(script)) {
          assert.ok(order.indexOf(dep) !== -1 && order.indexOf(dep) < i, `${page.html}: ${script} needs ${dep} before it in the bundle`);
        }
      }
    }
  });

  it('R-STR-02: browser scripts depend only on the directories their own may', () => {
    covers('R-STR-02', ['SCRIPT-DEPENDENCIES']);
    const { files, usesOf } = scanBrowserScripts();
    const allowed = {
      common: ['common'],
      protocol: ['common', 'protocol'],
      container: ['common', 'protocol', 'container'],
      ui: ['common', 'protocol', 'ui'],
      pages: ['common', 'pages'],
    };
    const dirOf = (f) => f.split('/')[3];
    for (const f of files) {
      assert.ok(allowed[dirOf(f)], `${f}: not in one of ${Object.keys(allowed).join(', ')}`);
      for (const dep of usesOf(f)) {
        assert.ok(allowed[dirOf(f)].includes(dirOf(dep)), `${f} (${dirOf(f)}/) uses ${dep} (${dirOf(dep)}/)`);
      }
    }
  });

  it('R-DOC-01: every *.md file named in the code exists', () => {
    covers('R-DOC-01', ['DOC-REFERENCES']);
    const skipped = new Set(['package-lock.json']);
    const isVendored = (f) => f.startsWith('public/scramjet/') || f.startsWith('src/server/wisp/');
    const files = walk('.', (f) => /\.(m?js|html|css|json)$/.test(f) && !skipped.has(f) && !isVendored(f) && !f.startsWith('test/visual/baselines'));
    for (const f of files) {
      for (const m of read(f).matchAll(/[A-Za-z0-9_./-]+\.md\b/g)) {
        assert.ok(fs.existsSync(path.join(root, m[0])), `${f} refers to ${m[0]}, which does not exist`);
      }
    }
  });

  it('R-SUP-01: the vendored Scramjet / Wisp files match vendor/scramjet/checksums.json', () => {
    covers('R-SUP-01', ['VENDOR-CHECKSUMS']);
    const run = spawnSync(process.execPath, [path.join(root, 'scripts/verify-vendor.mjs')], { encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  });

  it('R-SEC-04: index.js passes no test-only switch and the factory blocks local targets by default', () => {
    covers('R-SEC-04', ['SSRF-DEFAULT-DENY']);
    const entry = read('index.js');
    assert.doesNotMatch(entry, /testOnly|allowLocalTargets|disableRateLimit|exposeTestHooks/);
    const factory = read('src/server/create-server.js');
    assert.match(factory, /allowLocalTargets = false/);
    assert.match(factory, /local = false/, 'local mode is off unless the entry point asks for it');
    assert.match(factory, /allowLocalTargets: allowLocalTargets \|\| local/);
    // The SSRF guard defaults on per connection: the gateway decides
    // the destination classes per connection (the factory's
    // allowance opens every class; otherwise the operator's
    // per-class settings, plus loopback and this host's own
    // addresses for the person on this machine - never the private
    // network around it), and the Wisp connection defaults its
    // allowance to false.
    const gateway = read('src/server/wisp-gateway.js');
    assert.match(gateway, /allowLocalTargets = false/);
    assert.match(gateway, /destinationPolicy: destinationPolicyFor\(req\)/);
    assert.match(gateway, /private: Boolean\(access\.private\),/);
    assert.match(gateway, /loopback: Boolean\(access\.loopback\) \|\| localUser,/);
    assert.doesNotMatch(gateway, /allowPrivateIps|allowLoopbackIps/);
    const connection = read('src/server/wisp/server/connection.js');
    assert.match(connection, /allowLocalTargets = false/);
    assert.doesNotMatch(connection, /allowPrivateIps|allowLoopbackIps/);
  });
});
