/*
 * Static checks that need no browser.
 *
 * STRUCT-T1    No import cycle among the ES modules; no cycle among the
 *              browser scripts' use of the shared Yoroxy namespace.
 * STRUCT-T2    Mechanisms that are not part of the design do not appear
 *              in the code (a bridge version handshake, another proxy
 *              engine, test-only environment switches, ...).
 * STRUCT-T3    Every page's bundle ends with boot-seal.js (manifest and
 *              bundle content); error.html loads no settings scripts.
 * STRUCT-T4    public/assets/dist/ matches the sources: rebuilding a
 *              bundle reproduces the committed file byte for byte, and
 *              each page references it by its content hash.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';
import { scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { PAGES, bundleCss, bundleJs, hashOf } from '../../../scripts/build-assets.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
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

describe('structure', () => {
  it('STRUCT-T1: the ES modules have no import cycle', () => {
    covers('STRUCT-T1', ['STRUCTURE']);
    const files = walk('.', (f) => /\.(m?js)$/.test(f) && !f.startsWith('public/') && !f.startsWith('test/fixtures/'));
    const graph = new Map();
    for (const f of files) {
      const deps = [...read(f).matchAll(/(?:import|export)[^'"]*?from\s+['"](\.[^'"]+)['"]/g)].map((m) =>
        path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))
      );
      graph.set(f, deps.filter((d) => files.includes(d)));
    }
    const state = new Map();
    const visit = (f, trail) => {
      state.set(f, 1);
      for (const d of graph.get(f) || []) {
        assert.notEqual(state.get(d), 1, `import cycle: ${[...trail, f, d].join(' -> ')}`);
        if (!state.has(d)) visit(d, [...trail, f]);
      }
      state.set(f, 2);
    };
    for (const f of files) if (!state.has(f)) visit(f, []);
  });

  it('STRUCT-T1: the browser scripts have no cycle in their use of the Yoroxy namespace', () => {
    covers('STRUCT-T1b', ['STRUCTURE']);
    const { files, usesOf } = scanBrowserScripts();
    const graph = new Map(files.map((f) => [f, [...usesOf(f)]]));
    const state = new Map();
    const visit = (f, trail) => {
      state.set(f, 1);
      for (const d of graph.get(f)) {
        assert.notEqual(state.get(d), 1, `cycle: ${[...trail, f, d].join(' -> ')}`);
        if (!state.has(d)) visit(d, [...trail, f]);
      }
      state.set(f, 2);
    };
    for (const f of files) if (!state.has(f)) visit(f, []);
  });

  it('STRUCT-T2: mechanisms outside the design do not appear in the code', () => {
    covers('STRUCT-T2', ['STRUCTURE']);
    const self = 'test/specs/static/docs-and-structure.spec.mjs';
    const files = walk('.', (f) => /\.(m?js|html|json|yml|md)$/.test(f) && f !== self && f !== 'package-lock.json' && !f.startsWith('test/visual/baselines'));
    const banned = {
      'API_VERSION': 'bridge version handshake',
      's.version ===': 'bridge version handshake',
      'legacySupport': 'a second proxy engine',
      '@tomphttp/bare-server-node': 'a second proxy engine',
      'x-bare-url': 'a second proxy protocol',
      'blockLocal': 'a second SSRF guard',
      '__uv$config': 'a second proxy engine config',
      'encodeProxy': 'a second proxy URL codec',
      'existingTests': 'a split test list',
      'newTests': 'a split test list',
      'YOROXY_PLAYWRIGHT_REQUIRE_PATH': 'Playwright lookup switch',
      'YOROXY_TEST_ALLOW_LOCAL_BARE': 'test-only environment switch',
    };
    for (const f of files) {
      if (f.startsWith('public/scramjet/') || f.startsWith('src/server/wisp/')) continue; // vendored bundles
      const text = read(f);
      for (const [needle, what] of Object.entries(banned)) assert.ok(!text.includes(needle), `${f} still contains ${needle} (${what})`);
    }
    assert.ok(!fs.existsSync(path.join(root, 'public/uv')), 'no second proxy bundle under public/');
    assert.ok(!fs.existsSync(path.join(root, 'vendor/uv')), 'no second proxy vendor record');
    assert.ok(!fs.existsSync(path.join(root, 'lib')), 'server code lives in src/server/, not lib/');
    assert.ok(!('main' in JSON.parse(read('package.json'))), 'package.json has no main');
  });

  it('STRUCT-T3: every page bundle ends with boot-seal.js; error.html has no settings scripts', () => {
    covers('STRUCT-T3', ['STRUCTURE']);
    const pages = walk('public', (f) => f.endsWith('.html'));
    assert.deepEqual(
      pages.map((f) => f.slice('public/'.length)).sort(),
      PAGES.map((p) => p.html).sort(),
      'every page under public/ is in the build manifest'
    );
    for (const page of PAGES) {
      // The manifest: boot-seal.js closes the source list, so it is the
      // last code the bundle runs.
      assert.equal(page.js.at(-1), 'assets/js/common/boot-seal.js', `${page.html}: boot-seal.js last in the manifest`);
      // The page: its bundle is the last script; anything before it is a
      // vendored script (controller-host), never a loose source file.
      const bundle = fs.readFileSync(path.join(root, `public/assets/dist/${page.name}.js`));
      const scripts = [...read(`public/${page.html}`).matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
      assert.equal(scripts.at(-1), `/assets/dist/${page.name}.js?v=${hashOf(bundle)}`, `${page.html}: the bundle, by content hash, is the last script`);
      for (const src of scripts.slice(0, -1)) {
        assert.ok(src.startsWith('/scramjet/'), `${page.html}: only vendored scripts precede the bundle, got ${src}`);
      }
      // The bundle itself: boot-seal's namespace deletion is its tail.
      const tail = bundle.subarray(-300).toString('utf8');
      assert.match(tail, /data-yoroxy-test/, `${page.name}.js: boot-seal test-mode check at the end`);
      assert.match(tail, /delete [\w$]+\.Yoroxy/, `${page.name}.js: boot-seal namespace deletion at the end`);
    }
    const error = PAGES.find((p) => p.html === 'internal/error.html');
    assert.ok(![...error.js, ...error.css].some((rel) => rel.includes('settings')), 'error bundle has no settings sources');
    assert.doesNotMatch(read('public/internal/error.html'), /settings-/);
  });

  it('STRUCT-T4: public/assets/dist/ matches the sources (npm run build is a no-op)', () => {
    covers('STRUCT-T4', ['STRUCTURE']);
    const expectedFiles = new Set();
    for (const page of PAGES) {
      const html = read(`public/${page.html}`);
      for (const [kind, files, build] of [['js', page.js, bundleJs], ['css', page.css, bundleCss]]) {
        if (files.length === 0) continue;
        const fileName = `${page.name}.${kind}`;
        expectedFiles.add(fileName);
        const rebuilt = build(files);
        const committed = fs.readFileSync(path.join(root, 'public/assets/dist', fileName));
        assert.ok(
          committed.equals(rebuilt),
          `public/assets/dist/${fileName} differs from its sources; run npm run build`
        );
        const reference = `/assets/dist/${fileName}?v=${hashOf(rebuilt)}`;
        assert.equal(html.split(reference).length - 1, 1, `${page.html} references ${reference} exactly once`);
      }
    }
    assert.deepEqual(
      fs.readdirSync(path.join(root, 'public/assets/dist')).sort(),
      [...expectedFiles].sort(),
      'dist/ holds exactly the bundles the manifest produces'
    );
  });
});
