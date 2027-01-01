/*
 * Static checks that need no browser.
 *
 * STRUCT-T1    No import cycle among the ES modules, and every
 *              src/ module reachable from the entry points
 *              (index.js and scripts/) by literal imports.
 *              The runtime tree (index.js, src/, scripts/start-local.mjs)
 *              imports only Node builtins and runtime dependencies, so
 *              an --omit=dev install starts; build scripts and tests
 *              may also import devDependencies.
 * STRUCT-T2    The layout README.md states: public/ and vendor/ hold
 *              no proxy bundle besides Scramjet's, server code lives
 *              in src/server/ (no lib/), .github/ holds exactly the
 *              workflow and the Dependabot config, the root holds
 *              exactly the enumerated entries (files and
 *              directories, the optional community documents
 *              aside; no editor directory stands in a CI
 *              checkout), and package.json
 *              carries exactly the stated top-level keys, the
 *              optional keywords metadata aside (so no main
 *              entry, imports map, or install hook rides along), the
 *              stated Node floor, and the stated licence, esbuild
 *              and Playwright stand at exact versions (no range),
 *              and package-lock.json's root entry records exactly
 *              the
 *              package.json fields npm copies into it, and every
 *              non-root lockfile entry stands at a node_modules
 *              path, is reachable from the root entry through the
 *              dependency edges the lockfile records (so npm ci
 *              installs no package nothing declared), resolves to
 *              exactly its own name and version's registry
 *              tarball, and carries an integrity hash, the only
 *              install script is esbuild's, and the only non-dev
 *              entries are the two runtime dependencies.
 *              .gitignore's pattern lines
 *              are exactly the stated set, the optional *.log
 *              aside (environment files, npm
 *              configs, private keys, and pack tarballs among
 *              them, and nothing hiding source), .gitattributes'
 *              pattern lines are exactly the stated set (no
 *              checkout rewriting the vendored or generated
 *              bytes), no .gitignore or .gitattributes stands
 *              below the root (walk refuses one, so neither can
 *              hide source or rewrite bytes deeper in the tree),
 *              every file under public/ stands in a stated
 *              class (a page, a manifest source, a dist bundle,
 *              or a vendored file), vendor/ and test/fonts/ hold
 *              exactly the enumerated files, src/ holds only
 *              .js modules and the fixture and support trees
 *              only .mjs modules (a dead non-module standing
 *              in any of them is judged by nothing), test/'s
 *              top level is exactly the runner, the Firefox
 *              subset list and the stated directories, and the
 *              third-party
 *              license terms vendor/scramjet/THIRD-PARTY-LICENSES.md carries (and
 *              the notices and texts it states are missing) are
 *              present as stated, its Applies-to package rows
 *              agreeing with vendor/scramjet/UPSTREAM.md's
 *              bundled-package
 *              table row for row.
 * STRUCT-T3    Every page's bundle ends with boot-seal.js (manifest and
 *              bundle content); error.html loads no settings scripts.
 * STRUCT-T4    public/assets/dist/ matches the sources: rebuilding a
 *              bundle reproduces the committed file byte for byte, and
 *              each page references it (and any bundle it prefetches)
 *              by its content hash, in a live tag. Every real page
 *              also stands under the build's own tag judgement
 *              (assertKnownTags: no meta refresh, no real-URL
 *              href, no tag outside the manifest forms) and the
 *              real source trees under assertAllSourcesUsed, so
 *              a page or source the build would refuse fails
 *              here, in the gate CI runs, not only when someone
 *              next runs the build. Pages with an
 *              identical CSS source list reference the one shared
 *              stylesheet bundle, not a copy per page. The vendored
 *              bodies are referenced by content hash the same way -
 *              the controller-host page's vendored script tags, the
 *              generated vendored-URL source (equal to the generated
 *              text whole, not merely carrying its four entries), and
 *              the two references
 *              inside vendored files - and the container prefetches
 *              the interface stylesheet, never the interface
 *              document, whose per-load token query no prefetch of
 *              the bare URL could be reused for. The generator's
 *              own semantics - the per-source IIFE and try/catch,
 *              the browser-floor target, and minification, for JS
 *              and CSS alike - are probed from outside it with
 *              sources in the forms the real sources carry, since
 *              rebuilding alone compares the generator against
 *              itself and a regenerated change to any of them
 *              would pass it.
 * STRUCT-T5    The asset build fails on a page whose tags match neither
 *              its source list nor its bundle, on a source file that
 *              belongs to no bundle, on a manifest source spelled
 *              through a ../ detour naming a file its bundle already
 *              lists plainly, on a stylesheet reference
 *              out of the bundle (@import), on a FIFO at an output
 *              path or behind an output symlink, and on a prefetch
 *              naming a shared CSS bundle by a sharing page instead
 *              of the bundle file, and drops stale .js/.css bundle
 *              symlinks without following them.
 * STRUCT-T6    The build's page check refuses script/link tags outside
 *              the manifest forms (external or inline script, extra
 *              attributes, an unknown link relation, a second favicon),
 *              a meta refresh, an anchor or area href outside
 *              the fragment, root-relative and stated external
 *              forms, an href on any other element but a
 *              script or link (a MathML href, an SVG image or
 *              use href, the stated external links spelled
 *              there included) outside the fragment and
 *              root-relative forms, any xlink:href outside
 *              those forms, the stated external links spelled
 *              in xlink:href included (a real address in the
 *              query or fragment, plain or percent-encoded,
 *              included), a repeated href or xlink:href, and
 *              a SMIL animate, set, animateColor,
 *              animateTransform or animateMotion of href or
 *              xlink:href, and accepts the forms the pages
 *              carry.
 * STRUCT-T7    The public-suffix update script refuses a failed,
 *              plain-http or truncated list source (the fetch
 *              carrying a timeout signal), an empty source, a rule
 *              that is not plain LDH labels, a body whose
 *              rule count is one rule repeated, and a list
 *              older than the embedded version, and a bundle
 *              under a symlinked parent directory, and leaves
 *              the bundle standing; it replaces the bundle whole,
 *              mode included, from a list that parses to a full
 *              distinct rule set, a repeated rule embedded
 *              once, and the coded data it embeds decodes back
 *              to exactly the input rule set.
 * STRUCT-T8    The vendor verification fails on a vendored file
 *              whose bytes differ from the recorded checksum, and
 *              passes on the tree as recorded, whose recorded
 *              key set is exactly the files standing in the two
 *              vendored trees walked independently here, so a
 *              file the script's own measurement stopped seeing
 *              cannot be re-recorded away unseen; recording
 *              refuses a baseline under a symlinked parent
 *              directory.
 * STRUCT-T9    No cycle among the browser scripts' use of the
 *              shared Yoroxy namespace.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { root, read, walk, withoutComments } from '../../support/repo-files.mjs';
import { runSync } from '../../support/harness.mjs';
import { PAGES, assertAllSourcesUsed, assertKnownTags, bundleCss, bundleJs, vendoredUrlSource, vendoredUrls } from '../../../scripts/build-assets.mjs';
import { versionHashOf } from '../../../src/server/static-dirs.js';
import { parseLiveTags } from '../../../src/server/pages/html-tags.js';

describe('structure', () => {
  it('STRUCT-T1: the ES modules have no import cycle', () => {
    const files = walk('.', (f) => /\.(m?js)$/.test(f) && !f.startsWith('public/') && !f.startsWith('test/fixtures/'));
    const pkg = JSON.parse(read('package.json'));
    const runtime = new Set(Object.keys(pkg.dependencies ?? {}));
    const declared = new Set([
      ...runtime,
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
    const graph = new Map();
    for (const f of files) {
      // Judged with comments blanked (scanSource, as the other
      // guards judge): a comment standing anywhere between the
      // keyword and the specifier - after `from`, after the
      // default binding's comma, inside the braces carrying a
      // `}` of its own - is whitespace to this reader, so the
      // edge is read in every comment position instead of the
      // positions a refusal pattern happens to name.
      const text = withoutComments(read(f));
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
      // concatenation, each with or without whitespace before
      // the parenthesis - is an edge this graph cannot see, so
      // it is refused rather than skipped, as is a CommonJS
      // require call:
      // the modules are ES modules, and a CommonJS edge would
      // hide from the graph the same way.
      assert.doesNotMatch(
        text,
        /(?<![\w$.])import\s*\(\s*(?!['"`])/,
        `${f}: dynamic import of a non-literal specifier; the import graph cannot see that edge`
      );
      assert.doesNotMatch(
        text,
        /(?<![\w$.])import\s*\(\s*`[^`]*\$\{/,
        `${f}: dynamic import of a template specifier with a substitution; the import graph cannot see that edge`
      );
      assert.doesNotMatch(
        text,
        /(?<![\w$.])import\s*\(\s*['"`][^'"`]*['"`]\s*[^),\s]/,
        `${f}: dynamic import of a computed specifier; the import graph cannot see that edge`
      );
      assert.doesNotMatch(
        text,
        /\brequire\s*\(|\bcreateRequire\b/,
        `${f}: a CommonJS require edge; the import graph cannot see that edge`
      );
      // A binding name is an identifier, not an ASCII word:
      // import café from ... and export * as café from ... are
      // the same edge as their ASCII spellings, and a clause
      // reader that stopped at the accent would drop it.
      const ident = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*`;
      const clause = String.raw`(?:${ident}\s*,\s*)?(?:\*\s+as\s+${ident}|\{[^}]*\}|${ident}|\*)`;
      const specifiers = [
        ...text.matchAll(new RegExp(
          String.raw`(?<![\p{ID_Continue}$-])(?:import|export)\s*(?:type\s+)?${clause}\s*from\s*['"]([^'"]+)['"]`, 'gu'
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
          // shaped text in a string is read the same way; that
          // is the cost of not parsing, and it fails loudly
          // rather than hiding an edge.)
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
          // - resolves somewhere this graph does not model. The
          // runtime tree - the entry points and src/, what an
          // --omit=dev install runs - may name runtime
          // dependencies only: a devDependency there resolves in
          // a full install and is absent from the deployed one,
          // so the server would fail to start only there. Build
          // scripts and tests run where devDependencies are
          // installed and keep the whole declared set.
          const name = specifier.startsWith('@')
            ? specifier.split('/').slice(0, 2).join('/')
            : specifier.split('/')[0];
          const isRuntime = f === 'index.js' || f.startsWith('src/') ||
            f === 'scripts/start-local.mjs';
          assert.ok(
            specifier.startsWith('node:') ||
              (isRuntime ? runtime : declared).has(name),
            isRuntime
              ? `${f}: bare import specifier ${JSON.stringify(specifier)} is neither a Node builtin nor a runtime dependency`
              : `${f}: bare import specifier ${JSON.stringify(specifier)} is neither a Node builtin nor a declared dependency`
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
    // Every src/ module is reachable from an entry point -
    // index.js or a script under scripts/ - by the literal
    // edges above: a module only a test imports, or nothing
    // imports, is dead code standing in the runtime tree
    // unjudged by any run that loads it. A module spawned
    // by path rather than imported would fail here loudly
    // until stated, as R-STR-06's spawn entries are; none
    // stands today.
    const reached = new Set();
    const reach = (f) => {
      if (reached.has(f)) return;
      reached.add(f);
      for (const d of graph.get(f) || []) reach(d);
    };
    for (const f of files) {
      if (f === 'index.js' || f.startsWith('scripts/')) reach(f);
    }
    assert.deepEqual(
      files.filter((f) => f.startsWith('src/') && !reached.has(f)),
      [],
      'every src/ module is reachable from index.js or a script');
  });

  it('STRUCT-T9: the browser scripts have no cycle in their use of the Yoroxy namespace', () => {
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
      // self is the same global object under its other name.
      'self.Yoroxy.x = 1;',
      "self['Yoroxy'].x = 1;",
      'Object.assign(self, { Yoroxy: {} });',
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
      // A sub-namespace member defined or named other than by
      // plain assignment: Y.ui is a modelled form, so the
      // namespace-as-value refusal does not catch these, and
      // the plain-assignment reader would count no definition
      // (or no use) for the member they name.
      "Object.defineProperty(Y.ui, 'toast', { value: 1 });",
      'Object.assign(Y.ui, { toast: 1 });',
      "Y.ui['toast'] = 1;",
      "var t = Y.ui['toast'];",
      "Reflect.set(Y.ui, 'toast', 1);",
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
    // Y.a.b assigned in one file stands on the Y.a another file
    // defines: the assigning file uses Y.a's owner, and a reader
    // of Y.a.b uses both owners.
    const nested = scanBrowserScripts(new Map([
      ['a.js', 'Y.a = {};'],
      ['b.js', 'Y.a.b = 1;'],
      ['c.js', 'var v = Y.a.b;'],
    ]));
    assert.deepEqual([...nested.usesOf('b.js')], ['a.js']);
    assert.deepEqual([...nested.usesOf('c.js')].sort(), ['a.js', 'b.js']);
    assert.deepEqual([...nested.loadTimeUsesOf('b.js')], ['a.js']);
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
    // A regex after throw or of is a literal here too, quote
    // inside it included: read as a division, the quote would
    // refuse as an unterminated string.
    const thrown = scanBrowserScripts(new Map([[
      'a.js',
      'function f() { for (var x of /a"b/.source) {} throw /c"d/; } Y.z = 3;',
    ]]));
    assert.deepEqual([...thrown.defines.keys()], ['z']);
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
    // The invoked-where-it-stands forms beyond the plain call:
    // an optional call, an optional call/apply, a bind that is
    // itself called, and a tagged template each run the body
    // at load, so each counts the use as load-time.
    for (const call of ['?.()', '?.call(null)', '.bind(null)()', '`x`']) {
      const invoked = scanBrowserScripts(new Map([
        ['a.js', `(function () { return Y.config; })${call};`],
        ['b.js', 'Y.config = {};'],
      ]));
      assert.deepEqual([...invoked.loadTimeUsesOf('a.js')], ['b.js'],
        `invoked as ${call}`);
    }
  });

  it('STRUCT-T2: the stated layout holds (no second proxy bundle, no lib/, enumerated .github/, root, vendor/ and test/fonts/ entries, module-only src/, fixture and support trees, and package.json keys)', () => {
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
    // The root whole, files and directories alike: a tool config
    // appearing there (.npmrc, vercel.json, a .devcontainer/ or
    // .circleci/ directory) changes how the tree is built, linted,
    // installed, or deployed, and must be stated to land. Only the
    // checkout and install trees (.git/, node_modules/) and the
    // editor directories .gitignore already names (.vscode/,
    // .idea/) stand outside the enumeration; a symlink or other
    // non-regular entry counts by its name, so a linked-in config
    // cannot slip past as not-a-file. The community documents
    // below are the one optional class: plain Markdown GitHub
    // renders, changing nothing that builds or runs, so one may
    // land without editing this enumeration - as a regular
    // file, not a directory or link wearing the name. The same
    // three names are exempted in R-DOC-01, which otherwise
    // requires every *.md the code names to exist.
    // The editor directories are a local allowance only: they
    // are gitignored, so one standing in a CI checkout was
    // force-added, and its run-on-open tasks would execute for
    // whoever opens the tree. In CI their presence is refused
    // outright; locally their contents stay unjudged (walk
    // never enters either, repo-files.mjs), which is the cost
    // of not reddening a developer's own editor state.
    if (process.env.CI === 'true') {
      for (const name of ['.vscode', '.idea']) {
        assert.ok(!fs.existsSync(path.join(root, name)),
          `${name}/ does not stand in a CI checkout`);
      }
    }
    const optionalDocs = [
      'CHANGELOG.md', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md',
    ];
    for (const name of optionalDocs) {
      const entry = path.join(root, name);
      if (fs.existsSync(entry)) {
        assert.ok(fs.lstatSync(entry).isFile(),
          `${name} is a regular file`);
      }
    }
    assert.deepEqual(
      fs.readdirSync(root)
        .filter((name) =>
          !['.git', 'node_modules', '.vscode', '.idea',
            ...optionalDocs].includes(name))
        .sort(),
      [
        '.gitattributes', '.github', '.gitignore', 'LICENSE',
        'README.md', 'SECURITY.md', 'eslint.config.js', 'index.js',
        'package-lock.json', 'package.json', 'public', 'scripts',
        'src', 'test', 'vendor',
      ],
      'the root entries are exactly the enumerated files and directories'
    );
    // Below the root neither dotfile may stand: walk refuses one
    // wherever it is met (repo-files.mjs), and walking the whole
    // tree here is what makes that refusal this check's, not
    // only a check that happens to walk past it.
    walk('.', () => false);
    // Every file under public/ stands in a stated class: a
    // page (the manifest equality in R-STR-01/STRUCT-T3
    // names exactly which), a manifest source, a dist
    // bundle (STRUCT-T4 names exactly which), or a vendored
    // file (verify:vendor's checksums name exactly which).
    // Anything else - a stray text or image file, a source
    // in no bundle whatever its extension - would be served
    // or stand beside the sources judged by nothing. The
    // classes, not the file list, are pinned: a new page,
    // source, bundle or vendored file added through its
    // stated home passes without editing this check.
    const publicFiles = walk('public', () => true);
    const manifestSources = new Set(PAGES.flatMap(
      (page) => [...page.js, ...page.css]
        .map((rel) => `public/${rel}`)));
    assert.deepEqual(
      publicFiles.filter((f) =>
        !f.endsWith('.html') &&
        !manifestSources.has(f) &&
        !/^public\/assets\/dist\/[^/]+\.(?:js|css)$/.test(f) &&
        !f.startsWith('public/scramjet/')),
      [],
      'every file under public/ is a page, a manifest source, ' +
      'a dist bundle, or a vendored file');
    assert.deepEqual(
      [...manifestSources].filter((f) => !publicFiles.includes(f)),
      [],
      'every manifest source stands on disk');
    // vendor/ and test/fonts/ whole, as .github/ above: the
    // checks that read them name the files they read (the
    // upstream record, the license terms, the checksums, the
    // bundled fonts the visual baselines render with), so a
    // file added beside those - a second record, a stray
    // font - would stand judged by nothing and ship or
    // render by nobody's stated claim. A deliberate addition
    // updates the enumeration in the same change. An empty
    // directory in either tree is not enumerated: it holds
    // no file, serves and renders nothing.
    assert.deepEqual(
      walk('vendor', () => true).sort(),
      [
        'vendor/scramjet/LICENSE.LGPL-3.0',
        'vendor/scramjet/THIRD-PARTY-LICENSES.md',
        'vendor/scramjet/UPSTREAM.md',
        'vendor/scramjet/checksums.json',
      ],
      'vendor/ holds exactly the Scramjet record files');
    assert.deepEqual(
      walk('test/fonts', () => true).sort(),
      [
        'test/fonts/LICENSE-DejaVu.txt',
        'test/fonts/dejavu-sans-bold.woff2',
        'test/fonts/dejavu-sans-mono.woff2',
        'test/fonts/dejavu-sans.woff2',
      ],
      'test/fonts/ holds exactly the bundled test fonts and their licence');
    // The module trees hold modules only: STRUCT-T1 judges
    // every src/ .js module's reachability and R-STR-06 every
    // fixture and support .mjs module's, but a non-module
    // standing in any of them (a stray text or JSON file) is
    // read by no check, no runner and no lint, so it fails
    // here until a stated claim covers it.
    assert.deepEqual(
      walk('src', (f) => !f.endsWith('.js')), [],
      'every file under src/ is a .js module');
    assert.deepEqual(
      walk('test/fixtures', (f) => !f.endsWith('.mjs')), [],
      'every file under test/fixtures/ is a .mjs module');
    assert.deepEqual(
      walk('test/support', (f) => !f.endsWith('.mjs')), [],
      'every file under test/support/ is a .mjs module');
    // test/'s top level whole, files and directories alike,
    // as the root above: the runner and the Firefox subset
    // list are its files, and a new directory beside the
    // stated trees (or a stray file beside the two) would
    // stand outside every enumeration that walks test/ by
    // tree. test/reports/ is the one optional directory: it
    // is generated by a run and absent from a fresh checkout.
    const testTop = fs.readdirSync(path.join(root, 'test'),
      { withFileTypes: true });
    assert.deepEqual(
      testTop.filter((entry) => entry.isFile())
        .map((entry) => entry.name).sort(),
      ['firefox-subset.txt', 'run-all.mjs'],
      'test/ holds exactly the runner and the Firefox subset list');
    assert.deepEqual(
      testTop.filter((entry) => entry.isDirectory() &&
        entry.name !== 'reports')
        .map((entry) => entry.name).sort(),
      ['a11y', 'fixtures', 'fonts', 'specs', 'support', 'visual'],
      'test/ holds exactly the stated directories');
    // package.json's top level as an allowlist: a main entry, an
    // imports/exports map, a bin, a workspaces list, or an install
    // hook key would each change what importing or installing this
    // package does, unstated. keywords is the one optional
    // metadata key: a list of search terms nothing here reads,
    // so it may stand without editing this enumeration, in its
    // stated shape. The Node floor and licence are stated facts other
    // checks derive from, so they are pinned to their stated
    // values here rather than merely read.
    const pkg = JSON.parse(read('package.json'));
    assert.deepEqual(
      Object.keys(pkg).filter((key) => key !== 'keywords').sort(),
      [
        'dependencies', 'description', 'devDependencies', 'engines',
        'license', 'name', 'private', 'repository', 'scripts', 'type',
        'version',
      ],
      'package.json carries exactly the stated top-level keys'
    );
    if ('keywords' in pkg) {
      assert.ok(Array.isArray(pkg.keywords) &&
        pkg.keywords.every((word) => typeof word === 'string'),
      'package.json keywords is a list of strings');
    }
    assert.deepEqual(pkg.engines, { node: '>=22.13.0' }, 'package.json engines is exactly the Node 22.13.0 floor');
    assert.equal(pkg.license, 'AGPL-3.0-only', 'package.json licence is AGPL-3.0-only');
    assert.equal(pkg.private, true, 'package.json private is true, so the package cannot be published by accident');
    // The repository the Version page's Corresponding Source link
    // names (CONS-T7 ties the two together), stated in the npm
    // git+https form so tooling reads the same address.
    assert.deepEqual(
      pkg.repository,
      { type: 'git', url: 'git+https://github.com/Yosshy-123/Yoroxy.git' },
      'package.json repository is the stated source repository'
    );
    // esbuild and Playwright are exact pins, not ranges: the
    // build output is stated a pure function of the pinned
    // esbuild version (scripts/build-assets.mjs) and the
    // exact Playwright version selects the browser revision
    // the visual baselines were captured under (ci.yml). The
    // lockfile-root equality below cannot see the form - a
    // caret added to both files at once would pass it while
    // the pinning claims stopped holding - so the form is
    // pinned here and the version itself is not: a bump
    // needs no edit to this check.
    for (const name of ['esbuild', 'playwright']) {
      assert.match(pkg.devDependencies[name], /^\d+\.\d+\.\d+$/,
        `${name} stands at an exact version, not a range`);
    }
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
    // Every non-root entry: at a node_modules path, resolving to
    // exactly its own name and version's tarball on the npm
    // registry with a sha512 integrity hash, so no entry resolves
    // to a git URL, a file: path, another registry, or another
    // package's tarball unstated. And every entry is reachable
    // from the root entry through the dependency edges the
    // lockfile records - dependencies, devDependencies,
    // optionalDependencies (esbuild's platform packages stand
    // there, recorded for every platform whether this one
    // installs them or not), and peerDependencies that resolve
    // to an entry: an entry nothing declares is one npm ci
    // would still install, so it fails here. A declared
    // dependency with no entry fails the same way; a peer with
    // no entry stands only where peerDependenciesMeta marks it
    // optional (ws's bufferutil, eslint's jiti). The edges are
    // read from the lockfile's own metadata, so an edge forged
    // into an entry's metadata is not distinguished from the
    // upstream package's own declaration - that is what review
    // of the lockfile diff sees, and the cost of reading
    // reachability from the lockfile rather than the registry.
    // The install script set and the non-dev set are the current
    // ones, fixed as sets: a dependency update that legitimately
    // changes either fails here until the set is updated
    // deliberately, in the same change that reviews the new
    // script or the new runtime dependency.
    const entries = Object.entries(lock.packages).filter(([name]) => name !== '');
    assert.ok(entries.length > 0, 'package-lock.json records its packages');
    for (const [key, entry] of entries) {
      assert.match(
        key,
        /^node_modules\/(@[^/]+\/)?[^/]+(\/node_modules\/(@[^/]+\/)?[^/]+)*$/,
        `${key} stands at a node_modules path`
      );
      const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      assert.equal(
        entry.resolved,
        `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${entry.version}.tgz`,
        `${key} resolves to its own name and version's registry tarball`
      );
      assert.match(
        entry.integrity ?? '',
        /^sha512-/,
        `${key} carries a sha512 integrity hash`
      );
    }
    // Node's lookup from an entry: its own node_modules first,
    // then each enclosing package's, then the root's.
    const resolveFrom = (from, dependency) => {
      let prefix = from;
      for (;;) {
        const candidate = prefix
          ? `${prefix}/node_modules/${dependency}`
          : `node_modules/${dependency}`;
        if (Object.hasOwn(lock.packages, candidate)) return candidate;
        if (!prefix) return null;
        const cut = prefix.lastIndexOf('/node_modules/');
        prefix = cut === -1 ? '' : prefix.slice(0, cut);
      }
    };
    const reached = new Set(['']);
    const queue = [''];
    while (queue.length > 0) {
      const key = queue.shift();
      const entry = lock.packages[key];
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        for (const dependency of Object.keys(entry[field] ?? {})) {
          const target = resolveFrom(key, dependency);
          assert.ok(target,
            `${key || '(root)'} declares ${dependency} in ${field} ` +
            'with no lockfile entry');
          if (!reached.has(target)) {
            reached.add(target);
            queue.push(target);
          }
        }
      }
      for (const dependency of Object.keys(entry.peerDependencies ?? {})) {
        const target = resolveFrom(key, dependency);
        if (!target) {
          assert.equal(
            entry.peerDependenciesMeta?.[dependency]?.optional, true,
            `${key} peer-depends on ${dependency} with no lockfile ` +
            'entry and no optional marking');
          continue;
        }
        if (!reached.has(target)) {
          reached.add(target);
          queue.push(target);
        }
      }
    }
    assert.deepEqual(
      entries.map(([key]) => key).filter((key) => !reached.has(key)),
      [],
      'every lockfile entry is reachable from the root dependencies'
    );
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
    // and an npm pack tarball with them. The pattern lines are
    // pinned as the exact ordered set, not by the presence of
    // the secret patterns alone: a pattern added beside them
    // could just as well hide source or a spec tree from the
    // repository while every required pattern stood. *.log is
    // the one optional pattern: it names no source, spec, or
    // secret form this tree carries, so it may stand anywhere
    // among the stated lines without editing this list; every
    // other addition - a negation un-ignoring a secret above
    // all - still fails. The cost for those is that a
    // deliberate pattern addition updates this list in
    // the same change, which is the review the pin exists for.
    // Comments and blank lines are not pinned; they ignore
    // nothing.
    assert.deepEqual(
      read('.gitignore').split('\n')
        .filter((line) => line.trim() !== '' &&
          !line.trimStart().startsWith('#') && line.trim() !== '*.log'),
      [
        'node_modules',
        'test/reports/',
        '*.tgz',
        '.env*',
        '.npmrc',
        '*.pem',
        '*.key',
        '*.p12',
        '*.pfx',
        'id_rsa*',
        'id_ed25519*',
        'id_ecdsa*',
        'id_dsa*',
        '.DS_Store',
        'Thumbs.db',
        '.vscode/',
        '.idea/',
      ],
      '.gitignore pattern lines are exactly the stated set'
    );
    // Checkout must not rewrite the bytes other checks compare
    // exactly: the vendored bundles against their checksums,
    // the generated bundles against a rebuild and their content
    // hashes. The pattern lines are pinned as the exact ordered
    // set, as .gitignore's are: a rule dropped or weakened lets
    // a checkout differ from the recorded bytes by line endings
    // alone, and a rule added beside them could just as well
    // mark source binary or stop its endings being normalised,
    // while every stated rule stood. Comments and blank lines
    // are not pinned; they rewrite nothing.
    assert.deepEqual(
      read('.gitattributes').split('\n')
        .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#')),
      [
        '* text=auto eol=lf',
        '*.png binary -eol',
        '*.woff2 binary -eol',
        '*.wasm binary -eol',
        'public/scramjet/** -text -eol',
        'src/server/wisp/** text eol=lf',
        'public/assets/dist/** -text -eol',
      ],
      '.gitattributes pattern lines are exactly the stated set'
    );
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
    const upstream = read('vendor/scramjet/UPSTREAM.md');
    assert.ok(
      upstream.includes(path.basename('vendor/scramjet/THIRD-PARTY-LICENSES.md')),
      'vendor/scramjet/UPSTREAM.md points at vendor/scramjet/THIRD-PARTY-LICENSES.md'
    );
    // The bundled-package rows agree between the two files:
    // vendor/scramjet/UPSTREAM.md's table (bundle,
    // package@version, license) and the package@version
    // entries vendor/scramjet/THIRD-PARTY-LICENSES.md
    // names under each license heading's Applies to, with
    // the bundle each segment names. An update moving a
    // version or a license in one file and not the other
    // fails here. Entries naming no package@version - the
    // C libraries in libcurl.wasm, the Public Suffix List
    // data - stand outside the table and are not read here.
    const tableRows = [...upstream.matchAll(
      /^\| `([^`]+)` \| `([^`]+)` \| ([^ |]+) \|$/gm)]
      .map((m) => `${m[1]} ${m[2]} ${m[3]}`);
    assert.ok(tableRows.length > 0,
      'bundled-package table rows were read');
    const appliesRows = [];
    for (const section of thirdParty.split(/^## /m).slice(1)) {
      const license = section.split('\n')[0].trim();
      const applies = section.match(/Applies to: ([\s\S]*?)\n\n/)?.[1];
      assert.ok(applies, `vendor/scramjet/THIRD-PARTY-LICENSES.md ${license} Applies to`);
      for (const segment of applies.split(';')) {
        const packages = [...segment.matchAll(
          /`((?:@[^/`]+\/)?[^/`@]+@[0-9]+\.[0-9]+\.[0-9]+)`/g)]
          .map((m) => m[1]);
        if (packages.length === 0) continue;
        const bundle = segment.match(/ in `([^`]+\.js)`/)?.[1];
        assert.ok(bundle,
          `vendor/scramjet/THIRD-PARTY-LICENSES.md ${license} segment names its bundle: ${segment.trim()}`);
        for (const pkg of packages) {
          appliesRows.push(`${bundle} ${pkg} ${license}`);
        }
      }
    }
    assert.deepEqual(appliesRows.sort(), tableRows.sort(),
      'vendor/scramjet/THIRD-PARTY-LICENSES.md Applies-to rows ' +
      'match the vendor/scramjet/UPSTREAM.md bundled-package table');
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
    // References are counted among the live tags (the build's
    // own tag reader), not as bare text: the tag spelled in an
    // HTML comment loads nothing, so it must not satisfy the
    // count while the live tag carries a stale hash.
    const tagCount = (html, tag) =>
      parseLiveTags(html).filter((live) => live.raw === tag).length;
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
    // The real tree under the build's own judgements, whole:
    // every source file in a bundle, and every page's tags in
    // the manifest forms with no navigation form the CSP
    // does not govern (a meta refresh, a real address in an
    // href). The sequences are the bundle references the
    // pages carry, hashed as the build writes them; the hash
    // values themselves are pinned above.
    assert.doesNotThrow(() => assertAllSourcesUsed(),
      'every real source file stands in a bundle');
    const hashedRef = (url) => new RegExp(
      '^' + url.replaceAll('.', '\\.') + '(\\?v=[0-9a-f]+)?$');
    for (const page of PAGES) {
      const cssHref = cssHrefByPage.get(page.name);
      assert.doesNotThrow(() => assertKnownTags(
        read(`public/${page.html}`), page, {
          scripts: [[
            ...(page.vendored ?? []).map(hashedRef),
            hashedRef(`/assets/dist/${page.name}.js`),
          ]],
          stylesheets: [cssHref
            ? [hashedRef(cssHref.split('?')[0])] : []],
          prefetches: [(page.prefetch ?? []).map(hashedRef)],
        }), `${page.html} stands under the build tag judgement`);
    }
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
    // The generated source whole, not its four entries: extra
    // code beside them would ride into the bundle unchecked
    // until the next build silently dropped it.
    assert.equal(
      read('public/assets/js/container/vendored-urls.js'),
      vendoredUrlSource(vendoredUrls()),
      'vendored-urls.js is exactly the generated text; run npm run build'
    );
    // The reference stands as a statement at a line's start,
    // not merely somewhere in the file: the correct text in a
    // comment beside a stale statement loads nothing, and a
    // substring check would pass it (build-assets.mjs judges
    // the same shape).
    const standsAsStatement = (text, statement) =>
      text.split('\n').some((line) => line.trimStart().startsWith(statement));
    assert.ok(
      standsAsStatement(read('public/scramjet/libcurl.js'),
        `wasmBinaryFile = "libcurl.wasm?v=${vendoredHash('libcurl.wasm')}";`),
      'libcurl.js names its wasm module by the module content hash'
    );
    assert.ok(
      standsAsStatement(read('public/scramjet/sw.js'),
        `importScripts('/scramjet/controller.sw.js?v=${vendoredHash('controller.sw.js')}');`),
      'sw.js imports the controller worker script by its content hash'
    );
    const containerHtml = read('public/container.html');
    assert.ok(
      !containerHtml.includes('<link rel="prefetch" href="/shell-ui.html"'),
      'container.html does not prefetch the interface document'
    );

    /* The generator's semantics from outside it (the header
     * above): sources in the forms the real sources carry - a
     * classic script registering on window.Yoroxy and throwing
     * while loading, a \p{...} regex literal (common/url-utils.js
     * builds \p{...} patterns; standing as a literal, the floor
     * target rewrites it to a RegExp construction), a
     * backdrop-filter declaration (css/newtab.css) - judged by
     * the output's behaviour and shape, not its bytes.
     * boot-seal.js stands unoverridden last, as in every
     * bundle: reaching it is what deletes the namespace. */
    {
      const probeFiles = [
        'assets/js/common/config.js',
        'assets/js/common/theme.js',
        'assets/js/common/boot-seal.js',
      ];
      const bundle = bundleJs(probeFiles, {
        [probeFiles[0]]:
          'var probeValue = "first";\n' +
          'window.Yoroxy = { probe: [] };\n' +
          'window.__probeFirst = function () { return probeValue; };\n' +
          'throw new Error("probe");\n',
        [probeFiles[1]]:
          'var probeValue = "second";\n' +
          'window.Yoroxy.probe.push("after");\n' +
          'window.__probeAfter = window.Yoroxy.probe;\n' +
          'window.__probeMinify = function (probeArgumentName) {\n' +
          '  return probeArgumentName + 1;\n' +
          '};\n' +
          'window.__probeRe = /\\p{L}/u;\n',
      }).toString('utf8');
      const errors = [];
      const window = {
        document: { documentElement: { getAttribute: () => null } },
      };
      vm.runInNewContext(bundle, {
        window,
        console: { error: (...args) => errors.push(args) },
      });
      // Joined, not deep-compared: the array stands in the vm
      // realm, whose Array prototype is not this realm's.
      assert.equal(window.__probeAfter?.join(','), 'after',
        'a source throwing while loading does not stop the sources after it');
      assert.equal(window.__probeFirst(), 'first',
        'a top-level declaration does not escape its source into the bundle scope');
      assert.equal(window.Yoroxy, undefined,
        'boot-seal.js runs even when an earlier source threw');
      assert.deepEqual(errors.map(([label]) => label),
        ['[yoroxy] assets/js/common/config.js failed to load'],
        'the load failure names its source file');
      assert.ok(bundle.includes('new RegExp('),
        'the JS target rewrites a \\p{...} regex literal for the browser floor');
      assert.ok(!bundle.includes('probeArgumentName'),
        'the JS bundle is minified');
    }
    {
      const css = bundleCss(['assets/css/newtab.css'], {
        'assets/css/newtab.css':
          '.probe {\n  backdrop-filter: blur(2px);\n  color: red;\n}\n',
      }).toString('utf8');
      assert.ok(css.includes('-webkit-backdrop-filter:'),
        'the CSS target prefixes backdrop-filter for the browser floor');
      assert.ok(!css.includes('\n  '), 'the CSS bundle is minified');
    }
  });

  it('STRUCT-T5: the asset build fails on mismatched page tags, on a source in no bundle, and on an external stylesheet reference', (t) => {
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
    // (The real tree passing is STRUCT-T4's assertAllSourcesUsed()
    // with no argument; naming the manifest's own list here
    // would judge nothing.)
    {
      const listed = PAGES.flatMap((page) => [...page.js, ...page.css]);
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

    // A source candidate in no bundle fails the build whatever
    // tree and extension it stands under: a module in the js
    // tree, a stylesheet in the js tree and a script in the
    // css tree are each in no manifest list (which takes .js
    // under assets/js/ and .css under assets/css/ only), so
    // each is named rather than standing unnoticed beside the
    // sources it resembles.
    {
      const dir = scratch();
      fs.writeFileSync(path.join(dir, 'public/assets/js/common/unlisted.mjs'), 'var unlisted = 1;\n');
      fs.writeFileSync(path.join(dir, 'public/assets/js/common/unlisted.css'), '.unlisted {}\n');
      fs.writeFileSync(path.join(dir, 'public/assets/css/unlisted.js'), 'var unlisted = 1;\n');
      const run = build(dir);
      assert.notEqual(run.status, 0, 'unlisted cross-kind sources must fail the build');
      assert.match(run.stderr + run.stdout, /sources in no bundle: /);
      for (const rel of ['assets/js/common/unlisted.mjs',
        'assets/js/common/unlisted.css', 'assets/css/unlisted.js']) {
        assert.ok((run.stderr + run.stdout).includes(rel),
          `the refusal names ${rel}`);
      }
    }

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
      // A standing output the build replaces keeps its mode
      // through the staged rename.
      fs.writeFileSync(path.join(dist, 'container.js'), 'var stale = 1;\n');
      fs.chmodSync(path.join(dist, 'container.js'), 0o640);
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
      assert.equal(
        fs.statSync(path.join(dist, 'container.js')).mode & 0o777, 0o640,
        'the replaced output carries the standing mode');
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

    // A symlink to a FIFO at an output path is refused by name
    // too: stating the target, not reading through the link, is
    // what keeps the already-matching check from blocking. The
    // link and its target stand afterwards; a dangling link at
    // the same path has no bytes to match and is replaced by
    // the build output.
    {
      const dir = scratch();
      const dist = path.join(dir, 'public/assets/dist');
      fs.mkdirSync(dist, { recursive: true });
      const fifo = path.join(dir, 'fifo-target');
      const made = runSync('mkfifo', [fifo], { encoding: 'utf8', timeout: 60000 });
      assert.equal(made.status, 0, made.stderr || 'mkfifo');
      const output = path.join(dist, 'container.js');
      fs.symlinkSync(fifo, output);
      const run = build(dir);
      assert.notEqual(run.status, 0, 'a symlink to a FIFO at an output path must fail the build');
      assert.match(run.stderr + run.stdout,
        /container\.js is a symlink to something that is not a regular file/);
      assert.ok(fs.lstatSync(output).isSymbolicLink(), 'the refused link is left standing');
      assert.ok(fs.lstatSync(fifo).isFIFO(), 'the FIFO target is left standing');
      fs.rmSync(output);
      fs.symlinkSync(path.join(dir, 'no-such.js'), output);
      const dangling = build(dir);
      assert.equal(dangling.status, 0, dangling.stderr || dangling.stdout);
      assert.ok(fs.lstatSync(output).isFile(), 'a dangling output link is replaced by the bundle');
    }

    // A prefetch naming a shared CSS bundle by a sharing page
    // (history.css, where the bundle file is settings.css) is
    // refused on the first build, naming the bundle file,
    // instead of being rewritten to settings.css and then
    // refused by the next build. Naming the bundle file builds
    // twice, the page unchanged by the second build.
    {
      const dir = scratch();
      const script = path.join(dir, 'scripts/build-assets.mjs');
      const manifest = fs.readFileSync(script, 'utf8');
      assert.ok(manifest.includes("prefetch: ['/assets/dist/shell-ui.css']"));
      fs.writeFileSync(script, manifest.replace(
        "prefetch: ['/assets/dist/shell-ui.css']",
        "prefetch: ['/assets/dist/history.css']"));
      const pagePath = path.join(dir, 'public/container.html');
      const page = fs.readFileSync(pagePath, 'utf8');
      fs.writeFileSync(pagePath, page.replace(
        /<link rel="prefetch" href="\/assets\/dist\/shell-ui\.css\?v=[0-9a-f]+" \/>/,
        '<link rel="prefetch" href="/assets/dist/history.css" />'));
      const refused = build(dir);
      assert.notEqual(refused.status, 0, 'a prefetch naming a sharing page must fail the build');
      assert.match(refused.stderr + refused.stdout,
        /prefetched bundle is not a manifest bundle: \/assets\/dist\/history\.css \(the bundle file is \/assets\/dist\/settings\.css\)/);
      assert.match(fs.readFileSync(pagePath, 'utf8'), /history\.css/,
        'the refused build wrote nothing');
      fs.writeFileSync(script, fs.readFileSync(script, 'utf8').replace(
        "prefetch: ['/assets/dist/history.css']",
        "prefetch: ['/assets/dist/settings.css']"));
      fs.writeFileSync(pagePath, fs.readFileSync(pagePath, 'utf8').replace(
        '/assets/dist/history.css', '/assets/dist/settings.css'));
      const first = build(dir);
      assert.equal(first.status, 0, first.stderr || first.stdout);
      const built = fs.readFileSync(pagePath, 'utf8');
      assert.match(built,
        /<link rel="prefetch" href="\/assets\/dist\/settings\.css\?v=[0-9a-f]{12}" \/>/);
      const second = build(dir);
      assert.equal(second.status, 0, second.stderr || second.stdout);
      assert.equal(fs.readFileSync(pagePath, 'utf8'), built,
        'the second build leaves the page unchanged');
    }

    // A manifest source spelled through a ../ detour names the
    // file its plain spelling already lists, so read as
    // spellings the two are no duplicate and the bundle would
    // carry the stylesheet twice; the build refuses the
    // detour spelling instead of normalising it into a second
    // entry, and writes nothing.
    {
      const dir = scratch();
      const script = path.join(dir, 'scripts/build-assets.mjs');
      const manifest = fs.readFileSync(script, 'utf8');
      const plain = "css: ['assets/css/tokens.css', 'assets/css/launcher.css'],";
      assert.ok(manifest.includes(plain));
      fs.writeFileSync(script, manifest.replace(plain,
        "css: ['assets/css/tokens.css', 'assets/css/../css/tokens.css', " +
        "'assets/css/launcher.css'],"));
      const run = build(dir);
      assert.notEqual(run.status, 0,
        'a ../-spelled duplicate source must fail the build');
      assert.match(run.stderr + run.stdout,
        /css source is not spelled as the plain path it names \(assets\/css\/tokens\.css\): assets\/css\/\.\.\/css\/tokens\.css/);
      assert.ok(!fs.existsSync(path.join(dir, 'public/assets/dist')),
        'the refused build wrote no bundles');
    }

    // A stylesheet reference out of the bundle: an @import in a
    // bundled source fails the build, so a stylesheet cannot pull
    // in a file the bundle does not carry (the unmodified copy
    // building is the positive control above).
    {
      const dir = scratch();
      fs.appendFileSync(
        path.join(dir, 'public/assets/css/tokens.css'),
        // The at-rule name is split so STRUCT-T1's edge scan
        // does not read the fixture as a module edge.
        '\n@imp' + 'ort "https://example.invalid/elsewhere.css";\n');
      const run = build(dir);
      assert.notEqual(run.status, 0, 'a stylesheet @import must fail the build');
      assert.match(run.stderr + run.stdout,
        /@import is not allowed in a stylesheet; stylesheets must be self-contained/);
    }

    // A data: url() is the one reference a stylesheet may
    // carry, skipped whole: a reference spelled inside the
    // data itself (quoted or unquoted) is not one, and a real
    // reference standing after the data: url() still fails.
    {
      const css = (source) => bundleCss(['assets/css/tokens.css'],
        { 'assets/css/tokens.css': source });
      const evil = 'url(' + 'https://example.invalid/x.png)';
      assert.doesNotThrow(() =>
        css('a{background:url("data:text/plain,' + evil + '")}'));
      assert.doesNotThrow(() =>
        css('a{background:url(data:,x@imp' + 'ort)}'));
      assert.throws(() =>
        css('a{background:url(data:,x)}b{background:' + evil + '}'),
        /url\( is not allowed in a stylesheet/);
    }
  });

  it('STRUCT-T6: the page check refuses script/link tags outside the manifest forms, a meta refresh, and an unstated anchor href', () => {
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
      // The navigation forms no CSP directive governs: a meta
      // refresh (delayed, and in the case HTML reads it), and
      // an anchor or area href that is neither a fragment, a
      // root-relative path without a real address in its
      // query, nor a stated external link carrying its target
      // and rel.
      '<meta http-equiv="refresh" content="3600; url=https://evil.example/" />',
      '<meta http-equiv="Refresh" content="0; url=/internal/history.html" />',
      '<meta http-equiv="refresh" http-equiv="refresh" content="0" />',
      '<a href="https://evil.example/">x</a>',
      '<a href="//evil.example/">x</a>',
      '<a href="/\\evil.example/">x</a>',
      '<a href="history.html">x</a>',
      '<a href="javascript:alert(1)">x</a>',
      '<a href="/internal/history.html?next=https://evil.example/">x</a>',
      '<a href="https://discord.gg/QcrEzNtgVc">x</a>',
      '<a href="https://discord.gg/QcrEzNtgVc" target="_blank" rel="noopener">x</a>',
      '<a href="https://github.com/Yosshy-123/Yoroxy" rel="noopener noreferrer">x</a>',
      '<a href="/internal/history.html" ping="https://evil.example/ping">x</a>',
      '<a href="/internal/history.html" href="https://evil.example/">x</a>',
      '<area href="https://evil.example/" />',
      // Entities are not decoded by the tag reader, so a
      // judged value carrying one - which the browser
      // decodes into the refresh or the protocol-relative
      // address - is refused rather than read raw.
      '<meta http-equiv="ref&#114;esh" content="0; url=https://evil.example/" />',
      '<a href="/&#47;evil.example/">x</a>',
      // A tab the URL parser removes before resolving makes
      // the root-relative spelling protocol-relative.
      '<a href="/\t/evil.example/">x</a>',
      // An xlink:href navigates or loads exactly as href
      // does, on an anchor and on an image alike, and a
      // repeated one is refused as a repeated href is.
      '<svg><a xlink:href="https://evil.example/"><text>x</text></a></svg>',
      '<svg><image xlink:href="https://evil.example/x.png" /></svg>',
      '<svg><a xlink:href="//evil.example/">x</a></svg>',
      '<a xlink:href="/internal/history.html" ' +
        'xlink:href="https://evil.example/">x</a>',
      // The stated external links stand in a navigation
      // href alone: spelled in xlink:href - on an anchor
      // carrying the target and rel, on an image, on a use -
      // each is refused as any other external xlink:href.
      '<svg><a xlink:href="https://discord.gg/QcrEzNtgVc" ' +
        'target="_blank" rel="noopener noreferrer">' +
        '<text>x</text></a></svg>',
      '<a xlink:href="https://github.com/Yosshy-123/Yoroxy" ' +
        'target="_blank" rel="noopener noreferrer">x</a>',
      '<svg><image xlink:href="https://discord.gg/QcrEzNtgVc" /></svg>',
      '<svg><use xlink:href="https://github.com/Yosshy-123/Yoroxy" /></svg>',
      // An href on any element but a script or link is
      // judged as an anchor's is, the stated external links
      // standing in an anchor or area href alone: a MathML
      // href navigates, an SVG image or use href loads, and
      // a stated link spelled in either - target and rel
      // carried or not - is refused as any other external
      // href there is. A repeated href is refused as a
      // repeated anchor href is.
      '<math><mi href="https://evil.example/">x</mi></math>',
      '<math><annotation href="//evil.example/">a</annotation></math>',
      '<svg><image href="https://evil.example/x.png" /></svg>',
      '<svg><use href="https://evil.example/u" /></svg>',
      '<svg><image href="https://discord.gg/QcrEzNtgVc" /></svg>',
      '<svg><use href="https://github.com/Yosshy-123/Yoroxy" ' +
        'target="_blank" rel="noopener noreferrer" /></svg>',
      '<math><mi href="https://discord.gg/QcrEzNtgVc" ' +
        'target="_blank" rel="noopener noreferrer">x</mi></math>',
      '<base href="https://evil.example/" />',
      '<svg><image href="/x.png" href="https://evil.example/x.png" /></svg>',
      '<math><mi href="/x" href="https://evil.example/">x</mi></math>',
      '<meta href="https://evil.example/" />',
      // SMIL animating href or xlink:href rewrites the
      // judged address after the check, whatever values it
      // carries - a fragment value included.
      '<a href="/internal/history.html"><svg>' +
        '<animate attributeName="href" ' +
        'values="https://evil.example/" /></svg></a>',
      '<svg><a href="/internal/history.html">' +
        '<set attributeName="xlink:href" ' +
        'to="https://evil.example/" /></a></svg>',
      '<animate attributeName="href" values="#a" />',
      '<svg><a href="/internal/history.html">' +
        '<animateColor attributeName="href" ' +
        'values="https://evil.example/" /></a></svg>',
      '<svg><image href="/x.png">' +
        '<animateColor attributeName="xlink:href" ' +
        'to="https://evil.example/x.png" /></image></svg>',
      '<animateTransform attributeName="href" values="#a" />',
      '<animateMotion attributeName="xlink:href" values="#a" />',
      '<animateColor attributeName="hr&#101;f" values="#a" />',
      // The same entity refusal on attributeName: the
      // browser decodes hr&#101;f to href and rewrites the
      // judged address, so an attributeName carrying an &
      // is refused whatever attribute it spells.
      '<a href="/internal/history.html"><svg>' +
        '<animate attributeName="hr&#101;f" ' +
        'values="https://evil.example/" /></svg></a>',
      '<svg><a href="/internal/history.html">' +
        '<set attributeName="xlink&#58;href" ' +
        'to="https://evil.example/" /></a></svg>',
      '<animate attributeName="opacit&#121;" values="0;1" />',
      // A real address in the query or fragment, plain or
      // percent-encoded (judged once percent-decoded).
      '<a href="/internal/history.html?next=//evil.example/">x</a>',
      '<a href="/internal/history.html?next=' +
        'https%3A%2F%2Fevil.example%2F">x</a>',
      '<a href="/internal/history.html?next=' +
        '%2F%2Fevil.example%2F">x</a>',
      '<a href="/internal/history.html#https%3A%2F%2Fevil.example%2F">x</a>',
      '<a href="#https://evil.example/">x</a>',
      // A special scheme's colon form in the query or
      // fragment - no slash, one slash, or a backslash -
      // normalizes to the two-slash address in the URL
      // parser, plain or once percent-decoded, in either
      // case and for each special scheme.
      '<a href="/internal/history.html?next=https:/evil.example/">x</a>',
      '<a href="/internal/history.html?next=https:evil.example/">x</a>',
      '<a href="/internal/history.html?next=https:\\evil.example/">x</a>',
      '<a href="/internal/history.html?next=' +
        'https%3A%2Fevil.example%2F">x</a>',
      '<a href="/internal/history.html?next=' +
        'https%3Aevil.example%2F">x</a>',
      '<a href="#https:/evil.example/">x</a>',
      '<a href="#https:evil.example/">x</a>',
      '<a href="#https:\\evil.example/">x</a>',
      '<a href="/internal/history.html?next=HTTPS:evil.example/">x</a>',
      '<a href="/internal/history.html?next=http:evil.example/">x</a>',
      '<a href="/internal/history.html?next=ws:evil.example/">x</a>',
      '<a href="/internal/history.html?next=wss:/evil.example/">x</a>',
      '<a href="/internal/history.html?next=ftp:evil.example/">x</a>',
      '<a href="/internal/history.html?next=file:evil.example/">x</a>',
    ];
    for (const html of refused) {
      assert.throws(() => assertKnownTags(html, page, expected), /x\.html:/, html);
    }
    // A repeated attribute is refused even when the spelling
    // HTML keeps is the allowed one: the dropped spelling is
    // not the tag it reads as.
    for (const [html, dupExpected] of [
      ['<script src="/assets/dist/x.js" src="/assets/dist/x.js"></script>',
        { scripts: [['/assets/dist/x.js']], stylesheets: [[]], prefetches: [[]] }],
      ['<link rel="stylesheet" rel="stylesheet" href="/assets/dist/x.css" />',
        { scripts: [[]], stylesheets: [['/assets/dist/x.css']], prefetches: [[]] }],
      ['<link rel="icon" href="data:,a" HREF="data:,b" />', expected],
    ]) {
      assert.throws(() => assertKnownTags(html, page, dupExpected), /x\.html:/, html);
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
      // The meta and anchor forms the pages carry: charset,
      // viewport and the policy meta the server inserts, a
      // fragment, a root-relative path, an anchor with no
      // href, and the two stated external links with their
      // target and rel.
      '<meta charset="utf-8" />',
      '<meta name="viewport" content="width=device-width,initial-scale=1" />',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'" />',
      '<a href="#appearance">x</a>',
      '<a href="#a&amp;b">x</a>',
      '<a href="/internal/history.html">x</a>',
      '<a id="placeholder">x</a>',
      '<a href="https://discord.gg/QcrEzNtgVc" target="_blank" rel="noopener noreferrer">x</a>',
      '<a href="https://github.com/Yosshy-123/Yoroxy" target="_blank" rel="noopener noreferrer">x</a>',
      // An SVG anchor's navigation href and an area href
      // carry the stated external links as an anchor's does.
      '<svg><a href="https://discord.gg/QcrEzNtgVc" ' +
        'target="_blank" rel="noopener noreferrer">' +
        '<text>x</text></a></svg>',
      '<area href="https://discord.gg/QcrEzNtgVc" ' +
        'target="_blank" rel="noopener noreferrer" />',
      // The target and rel keywords are ASCII
      // case-insensitive in HTML, so their other-case
      // spellings stand as the lower-case ones do, a
      // link's rel included.
      '<a href="https://discord.gg/QcrEzNtgVc" target="_BLANK" rel="NoOpener NoReferrer">x</a>',
      '<link rel="ICON" href="data:image/svg+xml,%3Csvg%3E" />',
      // The xlink and SMIL forms in their stated shapes: a
      // root-relative or fragment xlink:href, an animation
      // of another attribute, and a doubly-encoded query
      // value, which decodes once to an encoded value, not
      // an address.
      '<svg><a xlink:href="/internal/history.html"><text>x</text></a></svg>',
      '<svg><a xlink:href="#frag"><text>x</text></a></svg>',
      '<svg><circle r="1">' +
        '<animate attributeName="opacity" values="0;1" /></circle></svg>',
      '<svg><circle r="1">' +
        '<animateColor attributeName="fill" values="red;blue" />' +
        '</circle></svg>',
      // A MathML, image or use href in the fragment or
      // root-relative form stands as an anchor's does.
      '<math><mi href="/internal/history.html">x</mi></math>',
      '<svg><image href="#frag" /><use href="/sprite.svg#i" /></svg>',
      '<a href="/internal/history.html?next=%252F%252Fevil.example">x</a>',
      // An ordinary colon value is no address: only a
      // special scheme's colon form is refused above.
      '<a href="/internal/history.html?t=12:30">x</a>',
      '<a href="#12:30">x</a>',
      '<a href="/internal/history.html?q=https">x</a>',
    ];
    for (const html of allowed) {
      assert.doesNotThrow(() => assertKnownTags(html, page, expected), html);
    }
    // A stylesheet or prefetch link spelled in another
    // case is that link, judged against the same sequence
    // its lower-case spelling is.
    assert.doesNotThrow(() => assertKnownTags(
      '<link rel="StyleSheet" href="/assets/dist/x.css" />', page,
      { scripts: [[]], stylesheets: [['/assets/dist/x.css']], prefetches: [[]] }));
    assert.doesNotThrow(() => assertKnownTags(
      '<link rel="PreFetch" href="/assets/dist/x.js" />', page,
      { scripts: [[]], stylesheets: [[]], prefetches: [['/assets/dist/x.js']] }));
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
      'x=/*YOROXY-PSL-BEGIN 2025-01-01_00-00-00_UTC oldcommit*/"0old"/*YOROXY-PSL-END*/;y=1;\n';
    fs.writeFileSync(bundlePath, standing);
    fs.chmodSync(bundlePath, 0o640);
    const stub = path.join(dir, 'fetch-stub.mjs');
    fs.writeFileSync(stub,
      "import fs from 'node:fs';\n" +
      'globalThis.fetch = async (url, options) => {\n' +
      '  fs.writeFileSync(process.env.FETCH_MARKER,\n' +
      '    String(url) + "\\n" + String(options?.redirect) +\n' +
      '    "\\n" + String(options?.signal instanceof AbortSignal));\n' +
      '  return new Response(\n' +
      '    fs.readFileSync(process.env.FETCH_BODY_FILE, "utf8"),\n' +
      '    { status: Number(process.env.FETCH_STATUS) });\n' +
      '};\n');
    const list = (rules) => {
      const file = path.join(dir, `list-${rules}.dat`);
      // The long-label pair shares more than 35 leading
      // characters label-reversed (com.<38 a's>.x and .y), so
      // the front-coding's shared-count cap stands in the
      // fixture the decode check below judges.
      const lines = ['// VERSION: 2026-01-01_00-00-00_UTC',
        '// COMMIT: abc123', 'co.uk', '*.ck', '!www.ck',
        `x.${'a'.repeat(38)}.com`, `y.${'a'.repeat(38)}.com`];
      for (let i = 0; i < rules; i++) lines.push(`r${i}.example${i % 50}.com`);
      fs.writeFileSync(file, lines.join('\n') + '\n');
      return file;
    };
    const big = list(6000);
    const small = list(1);
    // The floor's boundary itself: list(n) carries n + 5
    // distinct rules (the five stated above beside the n), so
    // 4,999 distinct rules are refused and 5,000 accepted -
    // a floor weakened or raised by one fails one side.
    const justUnderFloor = list(4994);
    const atFloor = list(4995);
    // A full list carrying one rule whose label holds a quote:
    // domainToASCII passes the quote through, and embedded it
    // would close the bundle string the coded rules stand in.
    const quoted = path.join(dir, 'list-quoted.dat');
    fs.writeFileSync(quoted,
      fs.readFileSync(big, 'utf8') + 'a"b.example.com\n');
    // A '*' label anywhere but the leftmost place is not a
    // wildcard rule the coding can carry either.
    const strayStar = path.join(dir, 'list-stray-star.dat');
    fs.writeFileSync(strayStar,
      fs.readFileSync(big, 'utf8') + 'example.*.com\n');
    // A single-label exception rule: unlike a single-label
    // suffix (the default rule, embedded as nothing), it
    // would make the label itself registrable, and the
    // embedded coding cannot carry it, so it is refused
    // rather than dropped silently.
    const singleLabelException = path.join(dir, 'list-single-label-exception.dat');
    fs.writeFileSync(singleLabelException,
      fs.readFileSync(big, 'utf8') + '!ck\n');
    // One rule repeated past the floor is one distinct rule,
    // not a full list.
    const repeated = path.join(dir, 'list-repeated.dat');
    fs.writeFileSync(repeated,
      '// VERSION: 2026-01-01_00-00-00_UTC\n// COMMIT: abc123\n' +
      'co.uk\n'.repeat(5001));
    // A full list carrying repeats of its own rules: the
    // distinct count is the full list's, each rule embedded once.
    const withRepeats = path.join(dir, 'list-with-repeats.dat');
    fs.writeFileSync(withRepeats,
      fs.readFileSync(big, 'utf8') + 'co.uk\nco.uk\n');
    // A full list without the VERSION/COMMIT headers: its
    // provenance would stand in the bundle as unknown.
    // A full list older than the embedded version: updating
    // from it would roll the embedded data back.
    const stale = path.join(dir, 'list-stale.dat');
    fs.writeFileSync(stale, fs.readFileSync(big, 'utf8')
      .replace('2026-01-01_00-00-00_UTC', '2020-01-01_00-00-00_UTC'));
    // A VERSION that is no timestamp: embedded, a token like
    // 9999 would stand above every real timestamp in the
    // rollback comparison and refuse every later update.
    const nonTimestamp = path.join(dir, 'list-non-timestamp.dat');
    fs.writeFileSync(nonTimestamp, fs.readFileSync(big, 'utf8')
      .replace('2026-01-01_00-00-00_UTC', '9999'));
    // A VERSION in timestamp shape naming no calendar date:
    // embedded, it would order above that month's real lists
    // in the rollback comparison.
    const nonDate = path.join(dir, 'list-non-date.dat');
    fs.writeFileSync(nonDate, fs.readFileSync(big, 'utf8')
      .replace('2026-01-01_00-00-00_UTC', '2026-02-31_00-00-00_UTC'));
    const headerless = path.join(dir, 'list-headerless.dat');
    fs.writeFileSync(headerless,
      fs.readFileSync(big, 'utf8').split('\n').slice(2).join('\n'));
    let markerCount = 0;
    const run = (args, env = {}) => {
      const marker = path.join(dir, `fetch-${markerCount++}`);
      const result = runSync(process.execPath,
        ['--import', stub,
          path.join(dir, 'scripts/update-public-suffix.mjs'), ...args],
        { encoding: 'utf8', timeout: 60000,
          env: { ...process.env, FETCH_MARKER: marker,
            FETCH_STATUS: '200', FETCH_BODY_FILE: big, ...env } });
      return {
        ...result,
        fetched: fs.existsSync(marker),
        fetchMarker: fs.existsSync(marker)
          ? fs.readFileSync(marker, 'utf8') : null,
      };
    };
    const refused = [
      // A non-ok response is an error, however list-like its body.
      [['https://publicsuffix.org/list/public_suffix_list.dat'],
        { FETCH_STATUS: '404' }, /HTTP 404/],
      // A body parsing to a handful of rules is not the list.
      [['https://example.com/list.dat'],
        { FETCH_BODY_FILE: small }, /not the public suffix list/],
      [[small], {}, /not the public suffix list/],
      [[justUnderFloor], {}, /not the public suffix list/],
      // A quote-carrying or stray-'*' rule in an otherwise
      // full list is refused whole, bundle standing.
      [[quoted], {}, /not plain LDH labels/],
      [[strayStar], {}, /not plain LDH labels/],
      [[singleLabelException], {}, /exception rule is a single label/],
      [[repeated], {}, /not the public suffix list/],
      [[headerless], {}, /carries no VERSION header/],
      [[stale], {}, /older than the embedded/],
      [[nonTimestamp], {}, /VERSION is not a .* timestamp/],
      [[nonDate], {}, /VERSION is not a .* timestamp/],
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
    // An address in another scheme spelling is a usage error
    // before any fetch, not a local path to open.
    const scheme = run(['HTTPS://example.com/list.dat']);
    assert.equal(scheme.status, 2, scheme.stderr);
    assert.match(scheme.stderr, /usage: node scripts\/update-public-suffix\.mjs/);
    assert.equal(scheme.fetched, false, 'no fetch is made for HTTPS://');
    assert.equal(fs.readFileSync(bundlePath, 'utf8'), standing);
    // An empty source is a usage error before any fetch, not
    // the default list fetched unasked.
    // An option-like source is a usage error the same way.
    const option = run(['-x']);
    assert.equal(option.status, 2, option.stderr);
    assert.match(option.stderr, /usage: node scripts\/update-public-suffix\.mjs/);
    assert.equal(option.fetched, false, 'no fetch is made for -x');
    assert.equal(fs.readFileSync(bundlePath, 'utf8'), standing);
    const empty = run(['']);
    assert.equal(empty.status, 2, empty.stderr);
    assert.match(empty.stderr, /usage: node scripts\/update-public-suffix\.mjs/);
    assert.equal(empty.fetched, false, 'no fetch is made for an empty source');
    assert.equal(fs.readFileSync(bundlePath, 'utf8'), standing);
    // Two marker pairs are refused whole: replacing the first
    // would leave the second pair's stale data in the bundle.
    const doubled = standing + standing;
    fs.writeFileSync(bundlePath, doubled);
    const twice = run([big]);
    assert.notEqual(twice.status, 0);
    assert.match(twice.stderr, /markers stand 2 times/);
    assert.equal(fs.readFileSync(bundlePath, 'utf8'), doubled,
      'the bundle stands unchanged with two marker pairs');
    fs.writeFileSync(bundlePath, standing);
    // A full list replaces the data between the markers and
    // leaves no temporary file beside the bundle.
    const ok = run(['https://example.com/list.dat']);
    assert.equal(ok.status, 0, ok.stderr);
    // The fetch refuses redirects and carries a timeout
    // signal: the list comes from the named https address
    // or not at all, never from wherever a redirect sends
    // it, and a fetch that never answers does not hang the
    // update (the signal's duration is the script's stated
    // design choice, not read back here).
    assert.equal(ok.fetchMarker,
      'https://example.com/list.dat\nerror\ntrue');
    assert.match(ok.stdout, /6005 multi-label rules/);
    const updated = fs.readFileSync(bundlePath, 'utf8');
    assert.ok(updated.startsWith(
      'x=/*YOROXY-PSL-BEGIN 2026-01-01_00-00-00_UTC abc123*/"'),
      updated.slice(0, 80));
    assert.ok(updated.endsWith('/*YOROXY-PSL-END*/;y=1;\n'));
    assert.deepEqual(fs.readdirSync(path.dirname(bundlePath)),
      ['scramjet.js'], 'no temporary file is left beside the bundle');
    assert.equal(fs.statSync(bundlePath).mode & 0o777, 0o640,
      'the replacement carries the standing bundle mode');
    // The coded data decodes back to exactly the input rule
    // set, label-reversed with '!' marking the exception (the
    // script header's coding): a front-coding slip - a shared
    // count off by one, the 35 cap dropped - embeds garbled
    // rules no count or marker check above would catch, and
    // the bundle would answer registrable domains from them.
    {
      const coded = updated.match(
        /YOROXY-PSL-BEGIN [^*]*\*\/"([^"]*)"/)[1];
      let previous = '';
      const decoded = coded.split(' ').map((entry) => {
        const shared = parseInt(entry[0], 36);
        previous = previous.slice(0, shared) + entry.slice(1);
        return previous;
      });
      const expected = new Set();
      for (const line of fs.readFileSync(big, 'utf8').split('\n')) {
        const rule = line.trim();
        if (!rule || rule.startsWith('//')) continue;
        const exception = rule.startsWith('!');
        const labels = (exception ? rule.slice(1) : rule).split('.');
        if (labels.length < 2) continue;
        expected.add(labels.reverse().join('.') + (exception ? '!' : ''));
      }
      assert.deepEqual(decoded.sort(), [...expected].sort(),
        'the embedded public-suffix data decodes to the input rule set');
    }
    // The same full list with repeats replaces the bundle with
    // the distinct count, not the line count.
    const deduped = run([withRepeats]);
    assert.equal(deduped.status, 0, deduped.stderr);
    assert.match(deduped.stdout, /6005 multi-label rules/);
    // Exactly at the floor the list is accepted.
    const floored = run([atFloor]);
    assert.equal(floored.status, 0, floored.stderr);
    assert.match(floored.stdout, /5000 multi-label rules/);
    // A symlinked bundle parent is refused before any fetch:
    // the bundle file itself is a regular file through the
    // link, so only judging the parent keeps the read and the
    // rename inside this tree. Each parent in turn.
    const bundleDir = path.dirname(bundlePath);
    const outsideBundleDir = path.join(dir, 'outside-bundle');
    fs.mkdirSync(outsideBundleDir);
    fs.copyFileSync(bundlePath, path.join(outsideBundleDir, 'scramjet.js'));
    const outsideBundle = fs.readFileSync(
      path.join(outsideBundleDir, 'scramjet.js'), 'utf8');
    fs.rmSync(bundleDir, { recursive: true });
    fs.symlinkSync(outsideBundleDir, bundleDir, 'dir');
    const linkedParent = run(['https://example.com/list.dat']);
    assert.notEqual(linkedParent.status, 0);
    assert.match(linkedParent.stderr,
      /public\/scramjet is not a real directory/);
    assert.equal(linkedParent.fetched, false,
      'no fetch is made under a symlinked bundle parent');
    assert.equal(
      fs.readFileSync(path.join(outsideBundleDir, 'scramjet.js'), 'utf8'),
      outsideBundle, 'the bundle outside the link stands unchanged');
    fs.rmSync(bundleDir);
    fs.mkdirSync(bundleDir);
    fs.copyFileSync(path.join(outsideBundleDir, 'scramjet.js'), bundlePath);
    const publicDir = path.join(dir, 'public');
    const outsidePublic = path.join(dir, 'outside-public');
    fs.renameSync(publicDir, outsidePublic);
    fs.symlinkSync(outsidePublic, publicDir, 'dir');
    const linkedPublic = run(['https://example.com/list.dat']);
    assert.notEqual(linkedPublic.status, 0);
    assert.match(linkedPublic.stderr, /public is not a real directory/);
    assert.equal(linkedPublic.fetched, false,
      'no fetch is made under a symlinked public/');
    assert.equal(
      fs.readFileSync(
        path.join(outsidePublic, 'scramjet/scramjet.js'), 'utf8'),
      outsideBundle, 'the bundle outside the link stands unchanged');
  });

  it('STRUCT-T8: the vendor verification fails on a vendored byte changed after recording', (t) => {
    // The recorded key set against the trees as they stand,
    // walked here rather than through the script's own
    // measurement: a file the measurement stopped seeing (an
    // exclusion in listFiles, say) re-recorded with --update
    // would verify clean against its own record, and only an
    // independent walk names the missing key. A vendored file
    // added or removed without re-recording fails here too,
    // as it does verification.
    {
      const recordedKeys = Object.keys(
        JSON.parse(read('vendor/scramjet/checksums.json')).files).sort();
      const standing = [
        ...walk('public/scramjet', () => true),
        ...walk('src/server/wisp', () => true),
      ].sort();
      assert.deepEqual(recordedKeys, standing,
        'checksums.json records exactly the files standing in ' +
        'public/scramjet/ and src/server/wisp/');
    }
    // A scratch tree holding the script (it resolves its root
    // from its own location) and one file in each vendored tree,
    // recorded with the script's own --update: the baseline is
    // the script's, so the failures below are the changed
    // bytes', and neither vendored tree can drop out of the
    // measurement unseen.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-verify-vendor-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.copyFileSync(path.join(root, 'scripts/verify-vendor.mjs'),
      path.join(dir, 'scripts/verify-vendor.mjs'));
    const vendoredFiles = [
      'public/scramjet/sw.js',
      'src/server/wisp/server/connection.js',
    ];
    for (const rel of vendoredFiles) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, `// ${rel}\n`);
    }
    const run = (args) => runSync(process.execPath,
      [path.join(dir, 'scripts/verify-vendor.mjs'), ...args],
      { encoding: 'utf8', timeout: 60000 });
    const recorded = run(['--update']);
    assert.equal(recorded.status, 0, recorded.stderr || recorded.stdout);
    // A re-record replaces the record by rename; the standing
    // record's mode carries onto the replacement.
    const recordPath = path.join(dir, 'vendor/scramjet/checksums.json');
    fs.chmodSync(recordPath, 0o640);
    fs.appendFileSync(path.join(dir, vendoredFiles[0]), '// changed\n');
    const rerecorded = run(['--update']);
    assert.equal(rerecorded.status, 0, rerecorded.stderr || rerecorded.stdout);
    assert.equal(fs.statSync(recordPath).mode & 0o777, 0o640,
      'the replacement carries the standing record mode');
    fs.writeFileSync(path.join(dir, vendoredFiles[0]),
      `// ${vendoredFiles[0]}\n`);
    const restored = run(['--update']);
    assert.equal(restored.status, 0, restored.stderr || restored.stdout);
    // The tree as recorded verifies.
    const clean = run([]);
    assert.equal(clean.status, 0, clean.stderr || clean.stdout);

    // One byte of a vendored file changed, checksums untouched:
    // verification refuses and names the file. Each tree in turn,
    // the byte restored between them.
    for (const rel of vendoredFiles) {
      const full = path.join(dir, rel);
      const bytes = fs.readFileSync(full);
      bytes[0] ^= 1;
      fs.writeFileSync(full, bytes);
      const changed = run([]);
      assert.notEqual(changed.status, 0,
        `a byte of ${rel} differing from the recorded checksum must fail verification`);
      assert.ok(
        changed.stderr.includes(`${rel} differs from the recorded checksum`),
        changed.stderr);
      bytes[0] ^= 1;
      fs.writeFileSync(full, bytes);
    }

    // A vendored file replaced by a symlink to identical bytes
    // outside the vendored trees: following the link would hash
    // the same bytes and pass, so the entry's type is what must
    // fail verification, naming the file.
    const [linkedRel] = vendoredFiles;
    const linkedFull = path.join(dir, linkedRel);
    const outsideFile = path.join(dir, 'outside.js');
    fs.copyFileSync(linkedFull, outsideFile);
    fs.rmSync(linkedFull);
    fs.symlinkSync(outsideFile, linkedFull);
    const linked = run([]);
    assert.notEqual(linked.status, 0,
      'a vendored file replaced by a symlink to identical bytes ' +
      'must fail verification');
    assert.ok(
      linked.stderr.includes(
        `${linkedRel} differs from the recorded checksum`),
      linked.stderr);
    fs.rmSync(linkedFull);
    fs.copyFileSync(outsideFile, linkedFull);

    // The same through a symlinked directory: the wisp server
    // directory replaced by a link to a directory holding the
    // identical file. Following it would measure the recorded
    // path with the recorded bytes and pass.
    const serverDir = path.join(dir, 'src/server/wisp/server');
    const outsideDir = path.join(dir, 'outside-server');
    fs.mkdirSync(outsideDir);
    fs.copyFileSync(path.join(serverDir, 'connection.js'),
      path.join(outsideDir, 'connection.js'));
    fs.rmSync(serverDir, { recursive: true });
    fs.symlinkSync(outsideDir, serverDir, 'dir');
    const linkedDir = run([]);
    assert.notEqual(linkedDir.status, 0,
      'a vendored directory replaced by a symlink to identical ' +
      'contents must fail verification');
    assert.ok(
      linkedDir.stderr.includes('src/server/wisp/server'),
      linkedDir.stderr);
    fs.rmSync(serverDir);
    fs.mkdirSync(serverDir);
    fs.copyFileSync(path.join(outsideDir, 'connection.js'),
      path.join(serverDir, 'connection.js'));

    // The record itself replaced by a symlink to the identical
    // baseline outside the tree: reading through it would
    // verify against a baseline this tree does not carry, so
    // verification refuses it by name. Recording replaces the
    // link with a regular record, the outside file unchanged.
    const outsideRecordFile = path.join(dir, 'outside-checksums.json');
    fs.copyFileSync(recordPath, outsideRecordFile);
    fs.rmSync(recordPath);
    fs.symlinkSync(outsideRecordFile, recordPath);
    const linkedRecord = run([]);
    assert.notEqual(linkedRecord.status, 0,
      'a symlinked checksums record must fail verification');
    assert.match(linkedRecord.stderr,
      /checksums\.json is not a regular file/);
    const relinked = run(['--update']);
    assert.equal(relinked.status, 0, relinked.stderr || relinked.stdout);
    assert.ok(fs.lstatSync(recordPath).isFile(),
      'recording replaces the link with a regular record');
    assert.equal(run([]).status, 0, 'the replaced record verifies');

    // Recording under a symlinked record parent is refused:
    // mkdir recursive would accept the link as the directory
    // it names, and the sweep and rename would land outside
    // this tree. Each parent in turn, the standing record
    // unchanged outside the link.
    const recordDir = path.dirname(recordPath);
    const outsideRecordDir = path.join(dir, 'outside-record');
    fs.mkdirSync(outsideRecordDir);
    fs.copyFileSync(recordPath,
      path.join(outsideRecordDir, 'checksums.json'));
    const outsideRecord = fs.readFileSync(
      path.join(outsideRecordDir, 'checksums.json'), 'utf8');
    fs.rmSync(recordDir, { recursive: true });
    fs.symlinkSync(outsideRecordDir, recordDir, 'dir');
    const linkedRecordParent = run(['--update']);
    assert.notEqual(linkedRecordParent.status, 0);
    assert.match(linkedRecordParent.stderr,
      /vendor\/scramjet is not a real directory/);
    assert.equal(
      fs.readFileSync(
        path.join(outsideRecordDir, 'checksums.json'), 'utf8'),
      outsideRecord, 'the record outside the link stands unchanged');
    fs.rmSync(recordDir);
    fs.mkdirSync(recordDir);
    fs.copyFileSync(path.join(outsideRecordDir, 'checksums.json'),
      recordPath);
    const vendorDir = path.join(dir, 'vendor');
    const outsideVendor = path.join(dir, 'outside-vendor');
    fs.renameSync(vendorDir, outsideVendor);
    fs.symlinkSync(outsideVendor, vendorDir, 'dir');
    const linkedVendor = run(['--update']);
    assert.notEqual(linkedVendor.status, 0);
    assert.match(linkedVendor.stderr, /vendor is not a real directory/);
    assert.equal(
      fs.readFileSync(
        path.join(outsideVendor, 'scramjet/checksums.json'), 'utf8'),
      outsideRecord, 'the record outside the link stands unchanged');
    fs.rmSync(vendorDir);
    fs.renameSync(outsideVendor, vendorDir);

    // A baseline recording nothing under a vendored tree is
    // malformed, not a baseline an empty tree verifies
    // against: the empty files map, and a map recording only
    // the other tree, each fail naming the tree left out.
    const standingRecord = JSON.parse(
      fs.readFileSync(recordPath, 'utf8'));
    fs.writeFileSync(recordPath,
      JSON.stringify({ files: {} }) + '\n');
    const emptyRecord = run([]);
    assert.notEqual(emptyRecord.status, 0,
      'an empty files map must fail verification');
    assert.match(emptyRecord.stderr,
      /records no files under public\/scramjet\//);
    const [onlyPublic] = Object.entries(standingRecord.files)
      .filter(([name]) => name.startsWith('public/scramjet/'));
    fs.writeFileSync(recordPath, JSON.stringify(
      { files: { [onlyPublic[0]]: onlyPublic[1] } }) + '\n');
    const oneTreeRecord = run([]);
    assert.notEqual(oneTreeRecord.status, 0,
      'a baseline recording one tree only must fail verification');
    assert.match(oneTreeRecord.stderr,
      /records no files under src\/server\/wisp\//);
    fs.writeFileSync(recordPath,
      JSON.stringify(standingRecord, null, 2) + '\n');

    // Recording an emptied vendored tree is refused the same
    // way, and the standing record stands unchanged: the
    // baseline --update writes is one verification accepts.
    fs.rmSync(path.join(dir, 'src/server/wisp'),
      { recursive: true });
    fs.mkdirSync(path.join(dir, 'src/server/wisp'),
      { recursive: true });
    const emptyUpdate = run(['--update']);
    assert.notEqual(emptyUpdate.status, 0,
      'recording an empty vendored tree must fail');
    assert.match(emptyUpdate.stderr,
      /no vendored files stand under src\/server\/wisp\//);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(recordPath, 'utf8')),
      standingRecord, 'the standing record stands unchanged');
  });
});
