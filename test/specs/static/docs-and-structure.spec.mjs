/*
 * Static checks that need no browser.
 *
 * STRUCT-T1    No import cycle among the ES modules; no cycle among the
 *              browser scripts' use of the shared Yoroxy namespace.
 * STRUCT-T2    Mechanisms outside the design do not appear in the code:
 *              the bridge has no version handshake, Scramjet is the only
 *              proxy engine, and there are no test-only environment
 *              switches.
 * STRUCT-T3    Every page's bundle ends with boot-seal.js (manifest and
 *              bundle content); error.html loads no settings scripts.
 * STRUCT-T4    public/assets/dist/ matches the sources: rebuilding a
 *              bundle reproduces the committed file byte for byte, and
 *              each page references it by its content hash.
 * STRUCT-T5    The asset build fails on a page whose tags match neither
 *              its source list nor its bundle, and on a source file that
 *              belongs to no bundle.
 * STRUCT-T6    The build's page check reads attribute values as the
 *              HTML parser does (character references decoded) and
 *              refuses formaction, external poster and external SVG
 *              image/use references.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';
import { scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { PAGES, assertKnownTags, bundleCss, bundleJs, hashOf } from '../../../scripts/build-assets.mjs';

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
      'API_VERSION': 'the bridge has no version handshake',
      's.version ===': 'the bridge has no version handshake',
      'legacySupport': 'Scramjet is the only proxy engine',
      '@tomphttp/bare-server-node': 'Scramjet is the only proxy engine',
      'x-bare-url': 'Wisp is the only proxy protocol',
      'blockLocal': 'the SSRF guard is the allow-list in the Wisp filter',
      '__uv$config': 'Scramjet is the only proxy engine',
      'encodeProxy': 'proxied URLs are Scramjet controller URLs',
      'existingTests': 'the test list is not split',
      'newTests': 'the test list is not split',
      'YOROXY_PLAYWRIGHT_REQUIRE_PATH': 'Playwright is a pinned devDependency',
      'YOROXY_TEST_ALLOW_LOCAL_BARE': 'test-only switches are createServer options, not environment variables',
    };
    for (const f of files) {
      if (f.startsWith('public/scramjet/') || f.startsWith('src/server/wisp/')) continue; // vendored bundles
      const text = read(f);
      for (const [needle, what] of Object.entries(banned)) assert.ok(!text.includes(needle), `${f} contains ${needle}: ${what}`);
    }
    assert.ok(!fs.existsSync(path.join(root, 'public/uv')), 'public/ holds no proxy bundle besides scramjet/');
    assert.ok(!fs.existsSync(path.join(root, 'vendor/uv')), 'vendor/ records only the Scramjet/Wisp files');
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

  it('STRUCT-T5: the asset build fails on mismatched page tags and on a source in no bundle', (t) => {
    covers('STRUCT-T5', ['STRUCTURE']);
    // A scratch copy of the build inputs: the script resolves its root
    // from its own location, so copying scripts/ + public/ (assets and
    // pages) into a temp tree runs the real build against the copy.
    // node_modules is symlinked for esbuild.
    const scratch = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-build-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.copyFileSync(path.join(root, 'scripts/build-assets.mjs'), path.join(dir, 'scripts/build-assets.mjs'));
      // The build imports the shared version-hash definition from the server.
      fs.mkdirSync(path.join(dir, 'src/server'), { recursive: true });
      fs.copyFileSync(path.join(root, 'src/server/static-dirs.js'), path.join(dir, 'src/server/static-dirs.js'));
      fs.cpSync(path.join(root, 'public/assets/js'), path.join(dir, 'public/assets/js'), { recursive: true });
      fs.cpSync(path.join(root, 'public/assets/css'), path.join(dir, 'public/assets/css'), { recursive: true });
      // The vendored files the pages reference (the build checks
      // they exist).
      fs.cpSync(path.join(root, 'public/scramjet'), path.join(dir, 'public/scramjet'), {
        recursive: true,
      });
      for (const page of PAGES) {
        const dest = path.join(dir, 'public', page.html);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(root, 'public', page.html), dest);
      }
      fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
      return dir;
    };
    const build = (dir) =>
      spawnSync(process.execPath, [path.join(dir, 'scripts/build-assets.mjs')], { encoding: 'utf8', timeout: 60000 });

    // The unmodified copy builds: the failures below are the mutations,
    // not the harness.
    {
      const dir = scratch();
      const run = build(dir);
      assert.equal(run.status, 0, run.stderr || run.stdout);
    }

    // A page edited to load a script outside its manifest: the tags
    // match neither the source list nor the bundle, and the build
    // refuses instead of silently dropping the extra script.
    {
      const dir = scratch();
      const pagePath = path.join(dir, 'public/container.html');
      const html = fs.readFileSync(pagePath, 'utf8');
      assert.match(html, /<script src="\/assets\/dist\/container\.js[^"]*"><\/script>/);
      fs.writeFileSync(
        pagePath,
        html.replace(
          /<script src="\/assets\/dist\/container\.js[^"]*"><\/script>/,
          '<script src="/assets/js/common/config.js"></script>'
        )
      );
      const run = build(dir);
      assert.notEqual(run.status, 0, 'mismatched tags must fail the build');
      assert.match(run.stderr + run.stdout, /container\.html: script tags .* do not match/);
    }

    // A source file in no bundle would ship unminified or not at all.
    {
      const dir = scratch();
      fs.writeFileSync(path.join(dir, 'public/assets/js/common/unlisted.js'), 'var unlisted = 1;\n');
      const run = build(dir);
      assert.notEqual(run.status, 0, 'an unlisted source must fail the build');
      assert.match(run.stderr + run.stdout, /sources in no bundle: assets\/js\/common\/unlisted\.js/);
    }
  });

  it('STRUCT-T6: the page check decodes character references and refuses formaction, poster and SVG references', () => {
    covers('STRUCT-T6', ['STRUCTURE']);
    const page = { html: 'x.html' };
    const expected = { scripts: [[]], stylesheets: [[]], prefetches: [[]] };
    const refused = [
      '<img src="https&#58;//evil.example/x.png">',
      '<img src="&#104;ttps://evil.example/x.png">',
      '<img src="&Tab;https://evil.example/x.png">',
      '<meta http-equiv="ref&#114;esh" content="0;url=https://evil.example/">',
      '<button formaction="https://evil.example/">go</button>',
      '<input type="submit" formaction="/local">',
      '<video poster="//evil.example/poster.png"></video>',
      '<svg><image href="https://evil.example/i.png"/></svg>',
      '<svg><use xlink:href="https&colon;//evil.example/u"/></svg>',
      '<svg><use href="https://evil.example/u"/></svg>',
    ];
    for (const html of refused) {
      assert.throws(() => assertKnownTags(html, page, expected), /x\.html:/, html);
    }
    const allowed = [
      '<img src="/local.png">',
      '<img src="data:image/png;base64,AAAA">',
      '<video poster="/poster.png"></video>',
      '<svg><use href="#icon"/></svg>',
      '<svg><image href="/i.png"/></svg>',
      '<form><button type="submit">go</button></form>',
    ];
    for (const html of allowed) {
      assert.doesNotThrow(() => assertKnownTags(html, page, expected), html);
    }
  });
});
