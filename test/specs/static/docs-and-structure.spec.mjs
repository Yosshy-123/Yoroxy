/*
 * Static checks that need no browser.
 *
 * STRUCT-T1    No import cycle among the ES modules; no cycle among the
 *              browser scripts' use of the shared Yoroxy namespace.
 * STRUCT-T2    The layout README.md states: public/ and vendor/ hold
 *              no proxy bundle besides Scramjet's, server code lives
 *              in src/server/ (no lib/), .github/ holds exactly the
 *              workflow and the Dependabot config, the root holds
 *              exactly the two stated dotfiles, and package.json
 *              carries exactly the stated top-level keys (so no main
 *              entry, imports map, or install hook rides along), the
 *              stated Node floor, and the stated licence, and
 *              package-lock.json's root entry records exactly the
 *              package.json fields npm copies into it, and every
 *              non-root lockfile entry is a registry tarball with
 *              an integrity hash, the only install script is
 *              esbuild's, and the only non-dev entries are the two
 *              runtime dependencies. .gitignore keeps environment
 *              files, npm configs, private keys, and pack tarballs
 *              out, and the third-party
 *              license terms vendor/scramjet/THIRD-PARTY-LICENSES.md carries (and
 *              the notices and texts it states are missing) are
 *              present as stated.
 * STRUCT-T3    Every page's bundle ends with boot-seal.js (manifest and
 *              bundle content); error.html loads no settings scripts.
 * STRUCT-T4    public/assets/dist/ matches the sources: rebuilding a
 *              bundle reproduces the committed file byte for byte, and
 *              each page references it (and any bundle it prefetches)
 *              by its content hash, in a live tag. Pages with an
 *              identical CSS source list reference the one shared
 *              stylesheet bundle, not a copy per page. The vendored
 *              bodies are referenced by content hash the same way -
 *              the controller-host page's vendored script tags, the
 *              generated vendored-URL source, and the two references
 *              inside vendored files - and the container prefetches
 *              the interface stylesheet, never the interface
 *              document, whose per-load token query no prefetch of
 *              the bare URL could be reused for.
 * STRUCT-T5    The asset build fails on a page whose tags match neither
 *              its source list nor its bundle, and on a source file that
 *              belongs to no bundle, and drops stale .js/.css bundle
 *              symlinks without following them.
 * STRUCT-T6    The build's page check refuses script/link tags outside
 *              the manifest forms (external or inline script, extra
 *              attributes, an unknown link relation, a second favicon)
 *              and accepts the forms the pages carry.
 * STRUCT-T7    The public-suffix update script refuses a failed,
 *              plain-http or truncated list source and leaves the
 *              bundle standing, and replaces it whole from a list
 *              that parses to a full rule set.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { root, read, walk } from '../../support/repo-files.mjs';
import { runSync } from '../../support/harness.mjs';
import { PAGES, assertAllSourcesUsed, assertKnownTags, bundleCss, bundleJs } from '../../../scripts/build-assets.mjs';
import { versionHashOf } from '../../../src/server/static-dirs.js';

describe('structure', () => {
  it('STRUCT-T1: the ES modules have no import cycle', () => {
    const files = walk('.', (f) => /\.(m?js)$/.test(f) && !f.startsWith('public/') && !f.startsWith('test/fixtures/'));
    const pkg = JSON.parse(read('package.json'));
    const declared = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
    const graph = new Map();
    for (const f of files) {
      const text = read(f);
      // Every literal module edge: an import or export clause
      // with a from-specifier (a string-named import or export,
      // import { "x" as y } from ..., is the same edge - the
      // clause reader must not stop at the quoted name), a
      // side-effect import, and a dynamic import of a literal -
      // each with or without whitespace before the specifier
      // (a tight spelling is the same edge, and a graph that
      // only read the spaced spellings would drop it;
      // create-server.js loads wisp-gateway.js by dynamic
      // import, and a cycle through it would be a cycle all the
      // same; a hyphenated or dotted name ending in the word
      // import is not one). A dynamic import of a computed
      // specifier - a
      // variable, a template with a substitution, a
      // concatenation - is an edge this graph cannot see, so it
      // is refused rather than skipped, as is a CommonJS
      // require call:
      // the modules are ES modules, and a CommonJS edge would
      // hide from the graph the same way.
      assert.doesNotMatch(
        text,
        /(?<![\w$.])import\(\s*(?!['"`])/,
        `${f}: dynamic import of a non-literal specifier; the import graph cannot see that edge`
      );
      assert.doesNotMatch(
        text,
        /(?<![\w$.])import\(\s*`[^`]*\$\{/,
        `${f}: dynamic import of a template specifier with a substitution; the import graph cannot see that edge`
      );
      assert.doesNotMatch(
        text,
        /(?<![\w$.])import\(\s*['"`][^'"`]*['"`]\s*[^),\s]/,
        `${f}: dynamic import of a computed specifier; the import graph cannot see that edge`
      );
      // A comment inside the clause, block or line: the clause
      // reader below reads neither, so the edge would drop from
      // the graph - a line comment between the clause and its
      // `from` (or straight after the keyword) hides it exactly
      // as a block comment there does.
      assert.doesNotMatch(
        text,
        /(?<![\w$-])(?:import|export)\s*(?:\/\*|\/\/)|\}\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*from\b|[\w$]\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*from\b/,
        `${f}: a comment inside an import or export clause; the import graph cannot see that edge`
      );
      assert.doesNotMatch(
        text,
        /\brequire\s*\(|\bcreateRequire\b/,
        `${f}: a CommonJS require edge; the import graph cannot see that edge`
      );
      const clause = String.raw`(?:[\w$]+\s*,\s*)?(?:\*\s+as\s+[\w$]+|\{[^}]*\}|[\w$]+|\*)`;
      const specifiers = [
        ...text.matchAll(new RegExp(
          String.raw`(?<![\w$-])(?:import|export)\s*(?:type\s+)?${clause}\s*from\s*['"]([^'"]+)['"]`, 'g'
        )),
        ...text.matchAll(/(?<![\w$-])import\s*['"]([^'"]+)['"]/g),
        ...text.matchAll(/(?<![\w$.])import\s*\(\s*['"`]([^'"`]+)['"`]\s*[,)]/g),
      ].map((m) => m[1]);
      const deps = [];
      for (const specifier of specifiers) {
        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          // A relative specifier must name a graphed module
          // exactly: a query or hash suffix, an extensionless or
          // missing file, a non-JS import, or a file outside the
          // graph (public/, the fixtures) is an edge the cycle
          // check would otherwise drop silently, so it fails
          // here instead of being filtered away. (Specifier-
          // shaped text in a comment or string is read the same
          // way; that is the cost of not parsing, and it fails
          // loudly rather than hiding an edge.)
          const dep = path.posix.normalize(
            path.posix.join(path.posix.dirname(f), specifier)
          );
          assert.ok(
            files.includes(dep),
            `${f}: import specifier ${JSON.stringify(specifier)} does not resolve to a graphed module (${dep})`
          );
          deps.push(dep);
        } else {
          // A bare specifier is a Node builtin or a declared
          // dependency (or a subpath of one); anything else - a
          // package.json imports entry, a URL, a data: specifier
          // - resolves somewhere this graph does not model.
          const name = specifier.startsWith('@')
            ? specifier.split('/').slice(0, 2).join('/')
            : specifier.split('/')[0];
          assert.ok(
            specifier.startsWith('node:') || declared.has(name),
            `${f}: bare import specifier ${JSON.stringify(specifier)} is neither a Node builtin nor a declared dependency`
          );
        }
      }
      graph.set(f, deps);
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
    // The scan refuses what it cannot model instead of building a
    // wrong graph: a member defined by two files (the later load
    // would overwrite the earlier) and alias forms that hide a use.
    assert.throws(
      () => scanBrowserScripts(new Map([['a.js', 'Y.x = 1;'], ['b.js', 'Y.x = 2;']])),
      /Y\.x is defined by both a\.js and b\.js/
    );
    assert.throws(
      () => scanBrowserScripts(new Map([['a.js', 'var Z = Y; Z.x = 1;']])),
      /using the Y namespace itself as a value/
    );
    assert.throws(
      () => scanBrowserScripts(new Map([['a.js', "Y['x'] = 1;"]])),
      /using the Y namespace itself as a value/
    );
    // The namespace as a value in its other spellings: aliased
    // beside another declaration, passed as an argument, reached
    // through the global object (globalThis included, whitespace
    // around the dots included), and defined onto - each hides a
    // definition or a use from the graph just as the alias does.
    for (const src of [
      'var Z = Y, W = 1;',
      'register(Y);',
      'globalThis.Yoroxy.x = 1;',
      'window . Yoroxy . x = 1;',
      "Object.defineProperty(Y, 'x', { value: 1 });",
      "Object.defineProperty(globalThis, 'Yoroxy', { value: {} });",
      "globalThis['Yoroxy'].x = 1;",
      // A member written other than by plain assignment, or
      // defined by destructuring: the plain-assignment reader
      // would count no definition, so the graph would drop the
      // load-order edge (or the duplicate) silently.
      'Y.x ||= 1;',
      'Y.x ??= 1;',
      'Y.x += 1;',
      'Y.x++;',
      'delete Y.x;',
      '({ x: Y.x } = obj);',
      '[Y.x] = arr;',
      'for (Y.x of arr) {}',
      // The namespace named by concatenation, or written
      // through bracket access under a computed name.
      "global['Yor' + 'oxy'].x = 1;",
      "Object.defineProperty(global, 'Yor' + 'oxy', { value: {} });",
      'Object.assign(global, { Yoroxy: {} });',
      'global[name] = {};',
      'global[name].x = 1;',
    ]) {
      assert.throws(
        () => scanBrowserScripts(new Map([['a.js', src]])),
        /is a form the namespace scan cannot see/,
        src
      );
    }
    // Whitespace around the dot is the modelled form spelled
    // loose, not an unseen one: it defines and uses like Y.x.
    // And an unrelated property or key named Y / Yoroxy, or
    // another name defined onto the global object, is ordinary
    // code the refusal must not catch.
    const loose = scanBrowserScripts(new Map([
      ['a.js', 'Y . x = 1;'],
      ['b.js', 'var v = Y. x; var o = { Y: 1 }; var w = obj.Yoroxy; ' +
        "Object.defineProperty(global, '__other', { value: 1 });"],
    ]));
    assert.deepEqual([...loose.defines.keys()], ['x']);
    assert.deepEqual([...loose.usesOf('b.js')], ['a.js']);
    // A member named in a comment or a string is neither a
    // definition nor a use, and an unseen form spelled there is
    // not taken; a template substitution is code and still counts.
    const mentioned = scanBrowserScripts(new Map([[
      'a.js',
      "// Y.x = 1\nvar s = 'Y.y = 2'; /* var Z = Y; */ Y.z = 3; var t = `Y.w ${Y.z}`;",
    ]]));
    assert.deepEqual([...mentioned.defines.keys()], ['z']);
    assert.deepEqual([...mentioned.usesOf('a.js')], []);
    // A member defined twice in one file overwrites like one
    // defined by two files.
    assert.throws(
      () => scanBrowserScripts(new Map([['a.js', 'Y.x = 1; Y.x = 2;']])),
      /Y\.x is defined twice in a\.js/
    );
    // A regex literal's body is not code: a quote or comment
    // marker inside one starts no string or comment, so the
    // definition after it is still seen - and a member named
    // only inside a regex is neither a definition nor a use.
    const regexed = scanBrowserScripts(new Map([[
      'a.js',
      "var r = /^['\"]|Y\\.x$/; var s = /a\\/\\//; Y.z = 3;",
    ]]));
    assert.deepEqual([...regexed.defines.keys()], ['z']);
    // Load-time uses are judged by the brace structure: a
    // reference on a continuation line of a top-level statement
    // (or in a top-level block) loads, one in a function body
    // does not, and one in a body invoked where it stands does.
    const load = scanBrowserScripts(new Map([
      ['a.js', '(function () {\n  var v = foo(\n    Y.config);\n' +
        '  function f() { return Y.config; }\n' +
        '  if (x) { Y.config.init(); }\n})();'],
      ['b.js', 'Y.config = {};'],
    ]));
    assert.deepEqual([...load.loadTimeUsesOf('a.js')], ['b.js']);
    const deferred = scanBrowserScripts(new Map([
      ['a.js', '(function () {\n  function f() { return Y.config; }\n})();'],
      ['b.js', 'Y.config = {};'],
    ]));
    assert.deepEqual([...deferred.loadTimeUsesOf('a.js')], []);
  });

  it('STRUCT-T2: the stated layout holds (no second proxy bundle, no lib/, enumerated .github/, root dotfiles, and package.json keys)', () => {
    assert.ok(!fs.existsSync(path.join(root, 'public/uv')), 'public/ holds no proxy bundle besides scramjet/');
    assert.ok(!fs.existsSync(path.join(root, 'vendor/uv')), 'vendor/ records only the Scramjet/Wisp files');
    assert.ok(!fs.existsSync(path.join(root, 'lib')), 'server code lives in src/server/, not lib/');
    // The whole file set, not the two files other checks read: a
    // second workflow, a CODEOWNERS, or an issue template under
    // .github/ would change what GitHub runs or asks for without
    // any stated claim covering it, so it fails here until it is
    // added deliberately, with the claim that states it.
    assert.deepEqual(
      walk('.github', () => true).sort(),
      ['.github/dependabot.yml', '.github/workflows/ci.yml'],
      '.github/ holds exactly the Dependabot config and the CI workflow'
    );
    // Root dotfiles likewise: a tool config appearing at the root
    // (.npmrc, .eslintrc, an editor file) changes how the tree is
    // built, linted, or installed, and must be stated to land.
    // Directories are not files and are not counted here (.github/
    // above, .git/ in a checkout); a symlink or other non-directory
    // counts, so a linked-in config cannot slip past as not-a-file.
    assert.deepEqual(
      fs.readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.name.startsWith('.') && !entry.isDirectory())
        .map((entry) => entry.name)
        .sort(),
      ['.gitattributes', '.gitignore'],
      'the root dotfiles are exactly .gitattributes and .gitignore'
    );
    // package.json's top level as an allowlist: a main entry, an
    // imports/exports map, a bin, a workspaces list, or an install
    // hook key would each change what importing or installing this
    // package does, unstated. The Node floor and licence are stated facts other
    // checks derive from, so they are pinned to their stated
    // values here rather than merely read.
    const pkg = JSON.parse(read('package.json'));
    assert.deepEqual(
      Object.keys(pkg).sort(),
      [
        'dependencies', 'description', 'devDependencies', 'engines',
        'license', 'name', 'private', 'repository', 'scripts', 'type',
        'version',
      ],
      'package.json carries exactly the stated top-level keys'
    );
    assert.deepEqual(pkg.engines, { node: '>=22' }, 'package.json engines is exactly the Node 22 floor');
    assert.equal(pkg.license, 'AGPL-3.0-only', 'package.json licence is AGPL-3.0-only');
    // The repository the Version page's Corresponding Source link
    // names (CONS-T7 ties the two together), stated in the npm
    // git+https form so tooling reads the same address.
    assert.deepEqual(
      pkg.repository,
      { type: 'git', url: 'git+https://github.com/Yosshy-123/Yoroxy.git' },
      'package.json repository is the stated source repository'
    );
    // The lockfile's root entry is npm's copy of the package.json
    // fields it records there (name, version, licence, the two
    // dependency maps, engines); a package.json edit whose
    // lockfile was not regenerated - a bumped range, a renamed
    // package - leaves the copy stale, and npm ci would then
    // install against a root that no longer matches. Compared
    // whole, so a field appearing in the copy that package.json
    // does not state fails too.
    const lock = JSON.parse(read('package-lock.json'));
    assert.deepEqual(
      lock.packages[''],
      {
        name: pkg.name,
        version: pkg.version,
        license: pkg.license,
        dependencies: pkg.dependencies,
        devDependencies: pkg.devDependencies,
        engines: pkg.engines,
      },
      'package-lock.json root entry matches package.json'
    );
    assert.equal(lock.name, pkg.name, 'package-lock.json name matches package.json');
    assert.equal(lock.version, pkg.version, 'package-lock.json version matches package.json');
    // Every non-root entry: a tarball from the npm registry with
    // a sha512 integrity hash, so no entry resolves to a git URL,
    // a file: path, or another registry unstated. The install
    // script set and the non-dev set are the current ones, fixed
    // as sets: a dependency update that legitimately changes
    // either fails here until the set is updated deliberately,
    // in the same change that reviews the new script or the new
    // runtime dependency.
    const entries = Object.entries(lock.packages).filter(([name]) => name !== '');
    assert.ok(entries.length > 0, 'package-lock.json records its packages');
    for (const [name, entry] of entries) {
      assert.match(
        entry.resolved ?? '',
        /^https:\/\/registry\.npmjs\.org\//,
        `${name} resolves from registry.npmjs.org`
      );
      assert.match(
        entry.integrity ?? '',
        /^sha512-/,
        `${name} carries a sha512 integrity hash`
      );
    }
    assert.deepEqual(
      entries.filter(([, entry]) => entry.hasInstallScript).map(([name]) => name),
      ['node_modules/esbuild'],
      'the only lockfile entry with an install script is esbuild'
    );
    assert.deepEqual(
      entries.filter(([, entry]) => entry.dev !== true).map(([name]) => name).sort(),
      ['node_modules/ipaddr.js', 'node_modules/ws'],
      'the only non-dev lockfile entries are the runtime dependencies'
    );
    // Secrets stay out of the tree by pattern, not by vigilance:
    // an environment file, an npm config, or a private key
    // dropped at any depth is ignored before it can be committed,
    // and an npm pack tarball with them.
    const gitignore = read('.gitignore').split('\n');
    for (const pattern of [
      '*.tgz', '.env*', '.npmrc', '*.pem', '*.key',
      'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'id_dsa*',
    ]) {
      assert.ok(gitignore.includes(pattern), `.gitignore ignores ${pattern}`);
    }
    // The third-party license terms the vendored bundles need
    // are carried, and the gaps are stated rather than papered
    // over: dropping a section, or the statement that the
    // copyright notices and the GPL-3.0 / curl / zlib texts are
    // missing, fails here.
    const thirdParty = read('vendor/scramjet/THIRD-PARTY-LICENSES.md');
    for (const heading of ['## MIT', '## BSD-2-Clause', '## ISC', '## Apache-2.0']) {
      assert.ok(thirdParty.includes(heading), `vendor/scramjet/THIRD-PARTY-LICENSES.md carries the ${heading.slice(3)} terms`);
    }
    assert.match(thirdParty, /does not supply: the copyright notices/,
      'vendor/scramjet/THIRD-PARTY-LICENSES.md states the copyright notices are missing');
    assert.match(thirdParty, /GPL-3\.0 text that the LGPL-3\.0 text/,
      'vendor/scramjet/THIRD-PARTY-LICENSES.md states the GPL-3.0 text is missing');
    assert.match(thirdParty, /curl License\s+\(libcurl\) and zlib license texts/,
      'vendor/scramjet/THIRD-PARTY-LICENSES.md states the curl and zlib texts are missing');
    assert.ok(
      read('vendor/scramjet/UPSTREAM.md').includes(path.basename('vendor/scramjet/THIRD-PARTY-LICENSES.md')),
      'vendor/scramjet/UPSTREAM.md points at vendor/scramjet/THIRD-PARTY-LICENSES.md'
    );
  });

  it('STRUCT-T3: every page bundle ends with boot-seal.js; error.html has no settings scripts', () => {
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
      assert.equal(scripts.at(-1), `/assets/dist/${page.name}.js?v=${versionHashOf(bundle)}`, `${page.html}: the bundle, by content hash, is the last script`);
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
    const expectedFiles = new Set();
    // Every bundle rebuilt first: a page may prefetch another
    // page's bundle, and that reference carries the other
    // bundle's hash, so it is checked against the rebuilt bytes
    // like the page's own references - a stale prefetch hash
    // would fetch (and cache) a URL no build produces.
    const rebuiltByFile = new Map();
    const checkCommitted = (fileName, rebuilt) => {
      const committed = fs.readFileSync(path.join(root, 'public/assets/dist', fileName));
      assert.ok(
        committed.equals(rebuilt),
        `public/assets/dist/${fileName} differs from its sources; run npm run build`
      );
    };
    for (const page of PAGES) {
      const fileName = `${page.name}.js`;
      expectedFiles.add(fileName);
      const rebuilt = bundleJs(page.js);
      rebuiltByFile.set(fileName, rebuilt);
      checkCommitted(fileName, rebuilt);
    }
    // Stylesheets are read from the page's own link, not assumed to
    // be named for the page: pages with an identical CSS source
    // list share one bundle under one URL (one immutable cache
    // entry, not a byte-identical copy per page), and the link's
    // hash must name the bytes that list rebuilds to.
    const cssBySourceList = new Map(); // source list -> { href, rebuilt }
    const cssHrefByPage = new Map();
    for (const page of PAGES) {
      const html = read(`public/${page.html}`);
      const hrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)" \/>/g)]
        .map((m) => m[1]);
      assert.equal(
        hrefs.length, page.css.length === 0 ? 0 : 1,
        `${page.html}: exactly the stylesheet link its source list calls for`
      );
      if (page.css.length === 0) continue;
      const [href] = hrefs;
      const match = href.match(/^\/assets\/dist\/([a-z0-9-]+\.css)\?v=([0-9a-f]+)$/);
      assert.ok(match, `${page.html}: stylesheet href is a hashed bundle URL, got ${href}`);
      const sourceList = JSON.stringify(page.css);
      let shared = cssBySourceList.get(sourceList);
      if (!shared) {
        shared = { href, rebuilt: bundleCss(page.css) };
        cssBySourceList.set(sourceList, shared);
        expectedFiles.add(match[1]);
        rebuiltByFile.set(match[1], shared.rebuilt);
      }
      assert.equal(
        href, shared.href,
        `${page.html}: an identical CSS source list shares the one bundle URL`
      );
      assert.equal(
        match[2], versionHashOf(shared.rebuilt),
        `${page.html}: stylesheet hash names its rebuilt bundle`
      );
      checkCommitted(match[1], shared.rebuilt);
      cssHrefByPage.set(page.name, href);
    }
    // References are counted in tag form, not as bare text: the
    // URL spelled in an HTML comment (or any other text) loads
    // nothing, so it must not satisfy the count while the live
    // tag carries a stale hash.
    const tagCount = (html, tag) => html.split(tag).length - 1;
    for (const page of PAGES) {
      const html = read(`public/${page.html}`);
      const jsReference = `/assets/dist/${page.name}.js?v=${versionHashOf(rebuiltByFile.get(`${page.name}.js`))}`;
      assert.equal(
        tagCount(html, `<script src="${jsReference}"></script>`), 1,
        `${page.html} references ${jsReference} in exactly one tag`
      );
      const cssHref = cssHrefByPage.get(page.name);
      if (cssHref) {
        assert.equal(
          tagCount(html, `<link rel="stylesheet" href="${cssHref}" />`), 1,
          `${page.html} references ${cssHref} in exactly one tag`
        );
      }
      for (const url of page.prefetch ?? []) {
        const match = url.match(/^\/assets\/dist\/([a-z0-9-]+\.(?:js|css))$/);
        if (!match) continue; // a prefetched document carries no hash
        const reference = `${url}?v=${versionHashOf(rebuiltByFile.get(match[1]))}`;
        const tag = `<link rel="prefetch" href="${reference}" />`;
        assert.equal(tagCount(html, tag), 1, `${page.html} prefetches ${reference} in exactly one tag`);
      }
    }
    assert.deepEqual(
      fs.readdirSync(path.join(root, 'public/assets/dist')).sort(),
      [...expectedFiles].sort(),
      'dist/ holds exactly the bundles the manifest produces'
    );
    /* The vendored bodies by content hash (the header above): a stale
     * hash would still serve the current body, but revalidated on
     * every load instead of answered immutable from cache, so each
     * reference must name the file as it stands. */
    const vendoredHash = (name) =>
      versionHashOf(fs.readFileSync(path.join(root, 'public/scramjet', name)));
    const hostHtml = read('public/internal/controller-host.html');
    for (const name of ['scramjet.js', 'controller.api.js', 'libcurl.js']) {
      assert.equal(
        tagCount(hostHtml, `<script src="/scramjet/${name}?v=${vendoredHash(name)}"></script>`),
        1,
        `controller-host.html references ${name} by its content hash in exactly one tag`
      );
    }
    const generated = read('public/assets/js/container/vendored-urls.js');
    for (const [key, reference] of [
      ['scramjet', `/scramjet/scramjet.js?v=${vendoredHash('scramjet.js')}`],
      ['inject', `/scramjet/controller.inject.js?v=${vendoredHash('controller.inject.js')}`],
      ['scramjetWasm', `/scramjet/scramjet.wasm?v=${vendoredHash('scramjet.wasm')}`],
      ['virtualWasm', `scramjet.wasm.js?v=${vendoredHash('scramjet.wasm')}`],
    ]) {
      assert.ok(
        generated.includes(`${key}: '${reference}'`),
        `vendored-urls.js carries ${key} as ${reference}; run npm run build`
      );
    }
    assert.ok(
      read('public/scramjet/libcurl.js')
        .includes(`wasmBinaryFile = "libcurl.wasm?v=${vendoredHash('libcurl.wasm')}"`),
      'libcurl.js names its wasm module by the module content hash'
    );
    assert.ok(
      read('public/scramjet/sw.js')
        .includes(`importScripts('/scramjet/controller.sw.js?v=${vendoredHash('controller.sw.js')}')`),
      'sw.js imports the controller worker script by its content hash'
    );
    const containerHtml = read('public/container.html');
    assert.ok(
      !containerHtml.includes('<link rel="prefetch" href="/shell-ui.html"'),
      'container.html does not prefetch the interface document'
    );
  });

  it('STRUCT-T5: the asset build fails on mismatched page tags and on a source in no bundle', (t) => {
    // Tag mismatch and unlisted source are judged by calling the
    // build's own checks directly; the full build runs twice below.

    // A page edited to load a script outside its manifest: the
    // tags match neither the source list nor the bundle, and the
    // check refuses instead of silently dropping the extra script.
    {
      const html = read('public/container.html');
      assert.match(html, /<script src="\/assets\/dist\/container\.js[^"]*"><\/script>/);
      const mutated = html.replace(
        /<script src="\/assets\/dist\/container\.js[^"]*"><\/script>/,
        '<script src="/assets/js/common/config.js"></script>'
      );
      const page = PAGES.find((entry) => entry.html === 'container.html');
      const bundle = (name) => new RegExp(`^/assets/dist/${name}(\\?v=[0-9a-f]+)?$`);
      assert.throws(
        () => assertKnownTags(mutated, page, {
          scripts: [[bundle('container\\.js')]],
          stylesheets: [[bundle('container\\.css')]],
          prefetches: [[bundle('shell-ui\\.css')]],
        }),
        /container\.html: script tags .* do not match/,
        'mismatched tags must fail'
      );
    }

    // A source file in no bundle would ship unminified or not at all.
    {
      const listed = PAGES.flatMap((page) => [...page.js, ...page.css]);
      assert.doesNotThrow(() => assertAllSourcesUsed(listed));
      assert.throws(
        () => assertAllSourcesUsed([...listed, 'assets/js/common/unlisted.js']),
        /sources in no bundle: assets\/js\/common\/unlisted\.js/,
        'an unlisted source must fail'
      );
    }

    // A scratch copy of the build inputs (the script resolves its
    // root from its own location); node_modules symlinked for esbuild.
    const scratch = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-build-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.copyFileSync(path.join(root, 'scripts/build-assets.mjs'), path.join(dir, 'scripts/build-assets.mjs'));
      fs.mkdirSync(path.join(dir, 'src/server/pages'), { recursive: true });
      fs.copyFileSync(path.join(root, 'src/server/static-dirs.js'), path.join(dir, 'src/server/static-dirs.js'));
      fs.copyFileSync(path.join(root, 'src/server/pages/html-tags.js'), path.join(dir, 'src/server/pages/html-tags.js'));
      fs.cpSync(path.join(root, 'public/assets/js'), path.join(dir, 'public/assets/js'), { recursive: true });
      fs.cpSync(path.join(root, 'public/assets/css'), path.join(dir, 'public/assets/css'), { recursive: true });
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
      runSync(process.execPath, [path.join(dir, 'scripts/build-assets.mjs')], { encoding: 'utf8', timeout: 60000 });

    // The unmodified copy builds through a symlink (an unresolved
    // argv[1] main check would exit 0 having built nothing; the
    // build logs each bundle, so silent success is distinguishable),
    // and stale bundle symlinks in dist/ are dropped as links: the
    // .js link's target outside dist/ is untouched, a dangling .css
    // link goes too, a non-bundle link is left alone.
    {
      const dir = scratch();
      const dist = path.join(dir, 'public/assets/dist');
      fs.mkdirSync(dist, { recursive: true });
      const target = path.join(dir, 'outside.js');
      fs.writeFileSync(target, 'var outside = 1;\n');
      fs.symlinkSync(target, path.join(dist, 'stale.js'));
      fs.symlinkSync(path.join(dir, 'no-such.css'), path.join(dist, 'stale.css'));
      fs.symlinkSync(target, path.join(dist, 'keep.txt'));
      const link = path.join(dir, 'build-assets-link.mjs');
      fs.symlinkSync(path.join(dir, 'scripts/build-assets.mjs'), link);
      const run = runSync(process.execPath, [link], { encoding: 'utf8', timeout: 60000 });
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.ok(run.stdout.trim().length > 0, 'the symlinked invocation actually built');
      // lstat, not existsSync: a dangling link still standing
      // would read as absent through existsSync.
      assert.throws(() => fs.lstatSync(path.join(dist, 'stale.js')), { code: 'ENOENT' }, 'stale .js symlink dropped');
      assert.throws(() => fs.lstatSync(path.join(dist, 'stale.css')), { code: 'ENOENT' }, 'dangling stale .css symlink dropped');
      assert.equal(fs.readFileSync(target, 'utf8'), 'var outside = 1;\n', 'the link target is untouched');
      assert.ok(fs.lstatSync(path.join(dist, 'keep.txt')).isSymbolicLink(), 'a non-bundle symlink is left alone');
    }

    // A FIFO output path is refused by name instead of blocking
    // the already-matching read (runSync timeout is the backstop).
    {
      const dir = scratch();
      fs.mkdirSync(path.join(dir, 'public/assets/dist'), { recursive: true });
      const fifo = path.join(dir, 'public/assets/dist/container.js');
      const made = runSync('mkfifo', [fifo], { encoding: 'utf8', timeout: 60000 });
      assert.equal(made.status, 0, made.stderr || 'mkfifo');
      const run = build(dir);
      assert.notEqual(run.status, 0, 'a FIFO output path must fail the build');
      assert.match(run.stderr + run.stdout, /container\.js exists and is not a regular file or a symlink/);
    }
  });

  it('STRUCT-T6: the page check refuses script/link tags outside the manifest forms', () => {
    const page = { html: 'x.html' };
    const expected = { scripts: [[]], stylesheets: [[]], prefetches: [[]] };
    const refused = [
      '<script src="https://evil.example/x.js"></script>',
      '<script src="/assets/dist/x.js"></script>',
      '<script>alert(1)</script>',
      '<script src="/assets/dist/x.js" async></script>',
      '<link rel="stylesheet" href="https://evil.example/x.css" />',
      '<link rel="preload" href="/x.js" />',
      '<link rel="icon" href="/favicon.ico" />',
      '<link rel="icon" href="data:,a" /><link rel="icon" href="data:,b" />',
      // --!> closes a comment in HTML (incorrectly, but it closes
      // it), so the script after it is live and must be refused,
      // not read as still inside the comment.
      '<!-- x --!><script src="https://evil.example/x.js"></script>',
      // Template and foreign content are not modelled as inert:
      // a script spelled inside or after them is read as live.
      // An end tag carrying attributes, and one carrying a
      // trailing solidus, still close the template in a browser.
      '<template><p>x</p></template foo><script src="https://evil.example/x.js"></script>',
      '<template><p>x</p></template/><script src="https://evil.example/x.js"></script>',
      // A <template> spelled in a title's text inside a template
      // does not nest: the end tag closes the template and the
      // script after it is live.
      '<template><title><template></title></template>' +
        '<script src="https://evil.example/x.js"></script>',
      // Inside SVG, a title is not RCDATA and a template is not
      // inert: the script inside either runs.
      '<svg><title><script src="https://evil.example/x.js"></script></title></svg>',
      '<svg><template><script src="https://evil.example/x.js"></script></template></svg>',
    ];
    for (const html of refused) {
      assert.throws(() => assertKnownTags(html, page, expected), /x\.html:/, html);
    }
    const allowed = [
      '<p>no script or link tags</p>',
      '<link rel="icon" href="data:image/svg+xml,%3Csvg%3E" />',
      '<!-- <script src="https://evil.example/x.js"></script> -->',
      // --! > (with a space) does not close a comment.
      '<!-- x --! > <script src="https://evil.example/x.js"></script> -->',
      // The elements themselves are ordinary markup: only a
      // script or link spelled inside them is refused.
      '<template><p>x</p></template>',
      '<svg><title>x</title></svg>',
      '<title>Yoroxy</title><textarea readonly></textarea>',
    ];
    for (const html of allowed) {
      assert.doesNotThrow(() => assertKnownTags(html, page, expected), html);
    }
  });

  it('STRUCT-T7: the public-suffix update refuses a bad source and leaves the bundle standing', (t) => {
    // A scratch copy of the script and a bundle carrying only
    // the markers (the script resolves its root from its own
    // location); the fetch is a stub loaded ahead of it, so
    // no network is touched.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-psl-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.copyFileSync(path.join(root, 'scripts/update-public-suffix.mjs'),
      path.join(dir, 'scripts/update-public-suffix.mjs'));
    fs.mkdirSync(path.join(dir, 'public/scramjet'), { recursive: true });
    const bundlePath = path.join(dir, 'public/scramjet/scramjet.js');
    const standing =
      'x=/*YOROXY-PSL-BEGIN old old*/"0old"/*YOROXY-PSL-END*/;y=1;\n';
    fs.writeFileSync(bundlePath, standing);
    const stub = path.join(dir, 'fetch-stub.mjs');
    fs.writeFileSync(stub,
      "import fs from 'node:fs';\n" +
      'globalThis.fetch = async (url) => {\n' +
      '  fs.writeFileSync(process.env.FETCH_MARKER, String(url));\n' +
      '  return new Response(\n' +
      '    fs.readFileSync(process.env.FETCH_BODY_FILE, "utf8"),\n' +
      '    { status: Number(process.env.FETCH_STATUS) });\n' +
      '};\n');
    const list = (rules) => {
      const file = path.join(dir, `list-${rules}.dat`);
      const lines = ['// VERSION: 2026-01-01_00-00-00_UTC',
        '// COMMIT: abc123', 'co.uk', '*.ck', '!www.ck'];
      for (let i = 0; i < rules; i++) lines.push(`r${i}.example${i % 50}.com`);
      fs.writeFileSync(file, lines.join('\n') + '\n');
      return file;
    };
    const big = list(6000);
    const small = list(1);
    let markerCount = 0;
    const run = (args, env = {}) => {
      const marker = path.join(dir, `fetch-${markerCount++}`);
      const result = runSync(process.execPath,
        ['--import', stub,
          path.join(dir, 'scripts/update-public-suffix.mjs'), ...args],
        { encoding: 'utf8', timeout: 60000,
          env: { ...process.env, FETCH_MARKER: marker,
            FETCH_STATUS: '200', FETCH_BODY_FILE: big, ...env } });
      return { ...result, fetched: fs.existsSync(marker) };
    };
    const refused = [
      // A non-ok response is an error, however list-like its body.
      [['https://publicsuffix.org/list/public_suffix_list.dat'],
        { FETCH_STATUS: '404' }, /HTTP 404/],
      // A body parsing to a handful of rules is not the list.
      [['https://example.com/list.dat'],
        { FETCH_BODY_FILE: small }, /not the public suffix list/],
      [[small], {}, /not the public suffix list/],
    ];
    for (const [args, env, message] of refused) {
      const result = run(args, env);
      assert.notEqual(result.status, 0, args.join(' '));
      assert.match(result.stderr, message, args.join(' '));
      assert.equal(fs.readFileSync(bundlePath, 'utf8'), standing,
        'the bundle stands unchanged: ' + args.join(' '));
    }
    // A plain http source is refused before any fetch.
    const http = run(['http://publicsuffix.org/list/public_suffix_list.dat']);
    assert.notEqual(http.status, 0);
    assert.match(http.stderr, /plain http/);
    assert.equal(http.fetched, false, 'no fetch is made for http');
    assert.equal(fs.readFileSync(bundlePath, 'utf8'), standing);
    // Two sources are a usage error, not a silent first-wins.
    const usage = run([big, small]);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /usage: node scripts\/update-public-suffix\.mjs/);
    assert.equal(fs.readFileSync(bundlePath, 'utf8'), standing);
    // A full list replaces the data between the markers and
    // leaves no temporary file beside the bundle.
    const ok = run(['https://example.com/list.dat']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /6003 multi-label rules/);
    const updated = fs.readFileSync(bundlePath, 'utf8');
    assert.ok(updated.startsWith(
      'x=/*YOROXY-PSL-BEGIN 2026-01-01_00-00-00_UTC abc123*/"'),
      updated.slice(0, 80));
    assert.ok(updated.endsWith('/*YOROXY-PSL-END*/;y=1;\n'));
    assert.deepEqual(fs.readdirSync(path.dirname(bundlePath)),
      ['scramjet.js'], 'no temporary file is left beside the bundle');
  });
});
