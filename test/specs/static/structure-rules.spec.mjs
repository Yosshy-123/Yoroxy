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
 * R-STR-03  No first-party or test source carries a boolean literal
 *           that makes a && / || operand dead (|| true, && false
 *           and the mirrored forms).
 * R-STR-04  No spec (and no other *.mjs file under test/ -
 *           support helpers, fixtures and run-all.mjs scanned
 *           whole beside the spec trees; a *.js file under
 *           test/ is refused by R-STR-06, so no helper stands
 *           outside this reading by its extension) declares a
 *           skipped, only,
 *           todo, or expectFailure test or suite
 *           with the name plainly spelled, in dot, bracket, or
 *           options form (a directly spread object literal in
 *           the options, { ...{ skip: true } }, read the same
 *           way), parenthesised or through a .call/.apply on
 *           the declaration ((it).skip(...),
 *           it.skip.call(null, ...)) as well, through a receiver
 *           chain ending in
 *           it/test/describe/suite (test.it.skip(...)) as well,
 *           no subtest form does either
 *           (t.test(name, { skip: true }, ...), t.skip(),
 *           t.todo(), t.runOnly()), and no chained suite or
 *           expectFailure declaration (test.suite(...),
 *           it.expectFailure(...)) stands: a test that does not
 *           run as written fails here instead of silently
 *           shrinking the suite or counting its failure as a
 *           pass. A declaration standing in a conditional
 *           branch (an if/else arm, a ternary arm, the right
 *           side of && / || / ??, a switch case, a catch
 *           handler, a while or C-style for body) is refused
 *           the same way: it registers only when the branch
 *           is taken, a skip spelled as control flow. A
 *           for-of/for-in loop registering one test per entry
 *           of a stated list stands (the mode/layout
 *           parametrizations), so an
 *           emptied list, an early return before a
 *           declaration, and a registering helper called
 *           only conditionally are not read here.
 *           A declared timeout (it(name, { timeout: ... }), a
 *           suite's, a subtest's, a before/after hook's) is
 *           refused the same way: it overrides the runner's
 *           120-second bound for that test, so the bound the
 *           suite states would not be the bound that holds.
 *           No spec declares one; a test that needs longer
 *           than the runner's bound is a runner change, stated
 *           there for the whole suite.
 *           An only is
 *           inert in the current runners - neither run-all nor
 *           test:node passes --test-only, and both refuse a
 *           run-altering flag (--test-only, --test-name-pattern,
 *           --test-skip-pattern, --test-shard,
 *           --test-rerun-failures, --test-update-snapshots,
 *           --test-randomize, --test-random-seed,
 *           --test-force-exit, --test-isolation and its
 *           --experimental-test-isolation spelling,
 *           --test-global-setup, --test-reporter, a preload,
 *           a loader, an inspector flag, a user condition)
 *           carried in
 *           NODE_OPTIONS or their own arguments before any
 *           worker starts (test/support/run-report.mjs, which
 *           scripts/test-node.mjs puts in front of its
 *           node --test child the same way), so node:test
 *           runs every test regardless there. An
 *           only is refused as the stated form all the same,
 *           so it cannot start shrinking a
 *           run the day a runner gains that flag. A name built
 *           by concatenation (it['on' + 'ly']) or through a member
 *           alias (const t = it; t(...), a bound declaration,
 *           Reflect.apply, a sequence or conditional callee)
 *           is not read here; an options argument this reader
 *           cannot see into - held in a variable, spread from
 *           one, or keyed by a computed name - is refused
 *           rather than passed unseen, as is a declaration
 *           with a title and no callback, which node:test
 *           counts as todo. Run-all still
 *           fails a skipped, todo, or expectFailure test
 *           however it was declared, because node:test carries
 *           the mark on the pass event itself and the tally
 *           counts a marked pass as a failure, and an only so
 *           spelled is inert for the same reason - the
 *           obfuscation itself is what review sees. A
 *           test:node-only run has no run-all tally and relies
 *           on this static reader alone, so a skipped, todo,
 *           or expectFailure declaration in one of those
 *           unread forms passes it unseen - node:test counts
 *           the expected failure as a pass there. That is the
 *           stated cost of not following aliases or
 *           obfuscated names in this reader. No spec passes
 *           variable options, so refusing them refuses no
 *           standing declaration; the callback a declaration
 *           is handed stands inline, as every spec writes it.
 *           The declaration names are read as written, so a
 *           node:test import or re-export binding
 *           it/test/describe/suite to another name (it as spec,
 *           a default or namespace import under another name,
 *           export { it as spec } from 'node:test', export *
 *           from 'node:test'), or another export to one of
 *           those names, is refused rather than followed:
 *           either would make declarations invisible to this
 *           check and to R-STR-05, or a non-declaration read as
 *           one. A node:test import or re-export binding skip,
 *           only, todo, or expectFailure under any name is
 *           refused the same way, as is a dynamic
 *           import('node:test'), whose bindings this reader
 *           cannot see at all; a bare call of one of those
 *           names without the import is a local function and
 *           stands.
 * R-STR-05  Every spec file declares at least one test title (a
 *           receiver chain ending in it/test/suite/expectFailure,
 *           test.it('ID: ...'), declares one the same way, as
 *           does a parenthesised declaration or one through a
 *           .call/.apply ((it)('ID: ...')), and a plain suite
 *           or expectFailure title; a title
 *           in any other *.mjs file under test/
 *           is claimed the same way), a test ID is owned by
 *           one spec file, and a
 *           withFailureArtifacts name by one call: two tests
 *           under one ID in different files are different
 *           tests claiming one name (failure artifacts land
 *           under the name, so same-named calls overwrite
 *           each other's). The name stands as a string
 *           literal, at the call or in a loop entry's or
 *           helper argument's failureArtifact property; a
 *           name built at the call from a loop value (a
 *           template, a concatenation) is refused, since its
 *           expansion could land on a literal name elsewhere
 *           unseen. One file may split a requirement
 *           over several tests under its ID only where the
 *           split is pinned below, file by file: a second
 *           test under an ID already standing in its file
 *           otherwise fails here, so a distinct check cannot
 *           quietly reuse a standing ID instead of taking its
 *           own. Two tests in one file under the exact same
 *           title are refused the same way: the title is how
 *           a failure is named, and the second stands
 *           indistinguishable from the first.
 *           A combined title
 *           (SEC-T1 / SEC-T10) registers each of its IDs: where
 *           no plain title owns an ID, the combined title's
 *           file owns it, and a second file claiming it in a
 *           combined title fails; where a plain title in
 *           another file owns it, the combined title claims
 *           coverage of that requirement, not ownership. A
 *           spec file emptied of its tests declares no title
 *           and fails here, instead of passing a test:node
 *           run (which runs no run-all) green. A declaration
 *           whose title is not a string literal (a variable, a
 *           call) is refused the same way: its ID, if any, is
 *           one this reader cannot see. A describe title is a
 *           group label, not a test title, and carries no ID of
 *           its own: one opening in ID form (SEC-T1: ...) is
 *           refused rather than read, since the ID would stand
 *           claimed where this check does not register it; the
 *           tests inside claim their IDs in their own titles.
 * R-DOC-01  Every *.md file named in the code exists, every
 *           relative link in a Markdown file resolves (file, and
 *           heading anchor when one is named, in the anchor form
 *           GitHub gives the heading - a link inside the heading
 *           contributes its text, and a repeated heading's later
 *           anchors carry -1, -2, ...; a heading inside a
 *           fenced code block is not one; a setext heading and
 *           an ATX heading indented up to three spaces are
 *           headings, and a link spelled inside a code span is
 *           read as a link, the residual of not parsing code
 *           spans), every `npm run` script
 *           and every `node <path>` command
 *           README.md, SECURITY.md, and vendor/scramjet/UPSTREAM.md
 *           name stands in package.json or on disk, the tarball
 *           integrity values vendor/scramjet/UPSTREAM.md records
 *           stand in sha512 form (the values themselves are the
 *           registry's to check when a tarball is fetched, as
 *           that file's update procedure states), README.md's
 *           directory tree stands whole on disk with its
 *           specs/ subdirectories named, and the vendor-update
 *           test commands vendor/scramjet/UPSTREAM.md states name, for each test
 *           ID its step 5 enumerates, the spec file that ID's
 *           test stands in, and its enumerated bundle-side
 *           unit tests are exactly the ones that load or read
 *           a vendored bundle. Link forms this reader does not
 *           read - an HTML anchor, image, or link element carrying
 *           its address as a spaced attribute (or, for an image or
 *           link element, a slash-separated one), another element
 *           carrying it in an attribute, quoted or unquoted, a
 *           meta refresh, an angle-bracket destination or
 *           autolink, a reference
 *           definition whose destination stands on the next line,
 *           a reference link whose label no definition defines -
 *           are refused as unreadable rather than passed unseen.
 * R-SUP-01  The ESLint ignores list as resolved is the stated one,
 *           its vendored-bundle entries naming exactly the vendored
 *           browser bundles, the recommended rule set (judged
 *           against a snapshot taken before the config is
 *           imported, so the config replacing or mutating the
 *           package's set or a globals set fails here) applies
 *           unscoped and unaltered, the only rule overrides
 *           are the stated no-unused-vars one and the
 *           browser-floor API list on the two browser
 *           elements, each element's
 *           languageOptions (ecmaVersion, sourceType, and the
 *           globals with their values) are exactly the stated
 *           ones for its sources, the config source itself
 *           carries no route to the process object (so the
 *           resolved config this spec imports cannot differ
 *           from the one the lint CLI resolves), and the only
 *           inline lint directives in linted sources are the
 *           four stated ones. src/server/wisp/** is linted
 *           with the rest of src/** - it is hand-patched here -
 *           and its two ASCII-range regexes are two of those
 *           directives. (The vendored files themselves are
 *           verified by scripts/verify-vendor.mjs, which runs as
 *           pretest, in npm run check, and as its own CI step; this
 *           spec does not rerun it.)
 * R-SEC-04  Both production entry points pass no plainly named
 *           test-only switch: index.js asks for no local mode,
 *           start-local asks for exactly that, and start.js
 *           accepts and passes nothing else plainly named (the
 *           SECURITY.md test-only-switches claim), and the
 *           switches SECURITY.md lists are exactly the ones
 *           createServer destructures from testOnly by plain
 *           name, in each plain form (name, name: alias, and
 *           either with a default). A switch name built by
 *           concatenation or escape (['test' + 'Only']) in
 *           start.js's createServer call
 *           is not read here; the entry points' exact call shapes
 *           still refuse an extra argument there, and the
 *           obfuscation itself is what review sees.
 * R-STR-06  The spec files under specs/, visual/ and a11y/ are
 *           exactly the pinned inventory: a spec file deleted,
 *           added or renamed fails here until the pin is
 *           updated in the same change, so the executed set
 *           cannot shrink (or grow) unseen. The Firefox
 *           subset's lines, expanded as run-all expands them,
 *           are exactly the pinned file set the same way: a
 *           line deleted or narrowed shrinks the Firefox run
 *           while every other check stayed green. A single test
 *           deleted inside a file that stands is not pinned
 *           the same way: pinning every title would make each
 *           title rename update a several-hundred-line list,
 *           churn out of proportion to the file set's. Every
 *           support and fixture module is reachable by literal
 *           imports (a literal dynamic import and a re-export
 *           counting as edges) from a spec file or run-all.mjs,
 *           the three spawn entries excepted
 *           (support/start-app.mjs and
 *           fixtures/target-site/server.mjs, spawned by path
 *           from the harness, and support/parent-death.mjs,
 *           loaded by --import path): an unused helper added
 *           under either tree fails here instead of standing
 *           as dead code no run loads. Reachability is
 *           may-load, not use: a conditional dynamic import
 *           and a side-effect import count, since either can
 *           load the module, and whether its bindings are
 *           used is not read. A computed dynamic
 *           specifier is not an edge this reading follows;
 *           STRUCT-T1 refuses one in every graphed module,
 *           and a fixture module loading another that way
 *           would fail here as unused, loudly, until stated.
 *           Every *.spec.* file under test/ outside the generated
 *           test/reports/ tree stands where a runner discovers
 *           it: run-all and R-STR-04/05 recurse
 *           specs/, visual/ and a11y/ for *.spec.mjs, and
 *           test:node enumerates the same way under the
 *           category directories it names, so a spec outside
 *           those trees or under another extension would run
 *           nowhere it is counted on. A dotfile basename in
 *           those trees (.hidden.spec.mjs) is refused the
 *           same way: both walks take it, but it stands
 *           hidden from an ordinary listing of the tree it
 *           runs from. A
 *           non-spec file under those trees is refused the
 *           same way, the visual baseline PNGs excepted:
 *           helpers live in test/support/, scanned whole by
 *           R-STR-04/05, and a module under test/ outside
 *           those trees and fixtures (run-all.mjs excepted)
 *           or a script under scripts/ no document, package.json,
 *           CI workflow or vendor/scramjet/UPSTREAM.md names as
 *           a `node scripts/...` command is
 *           refused the same way. No *.js file stands under
 *           test/ at all, fixtures included: the test tree's
 *           modules are *.mjs, and a *.js helper would stand
 *           outside R-STR-04/05's reading and CONS-T8's env
 *           scan while staying importable from a spec.
 * R-SEC-05  Every editable free-text field in Yoroxy's own UI (the
 *           HTML pages and the browser scripts other than the
 *           page-realm scramjet-patch.js) carries
 *           spellcheck="false" and autocomplete="off" (a type
 *           value that is no known input type is the text state
 *           HTML falls back to, and is judged as one), so a typed
 *           search, address or title is not handed to the browser
 *           vendor's spellcheck service or kept for autofill. A
 *           field created by createElementNS is judged by its tag
 *           argument the same way, and a computed tag there is
 *           refused rather than passed unseen. Tag
 *           and attribute names are judged case-insensitively, as
 *           HTML reads them, and contenteditable - an editable
 *           element in a form this check does not judge - does not
 *           appear in Yoroxy's own UI. A judged attribute
 *           (type, spellcheck, autocomplete, readonly) is not
 *           removed or toggled off after creation by a literal
 *           removeAttribute/toggleAttribute call either, on any
 *           receiver, and spellcheck, autocomplete or readonly
 *           is not set - by assignment or a literal setAttribute
 *           call - on a receiver that is not the variable a
 *           judged field is kept in, nor is a free-text type
 *           value assigned or set there: through an alias or a
 *           member receiver (const a = field; a.spellcheck =
 *           true, holder.field.autocomplete = 'on') the setting
 *           cannot be reconciled with the creation it undoes,
 *           so it is refused rather than passed unseen. The
 *           same setting through Object.assign,
 *           Object.defineProperty / defineProperties, or
 *           Reflect.set carrying a spellcheck, autocomplete,
 *           or readonly key, or a free-text type value (a
 *           descriptor's value included; a directly spread
 *           object literal read the same way), is refused
 *           whole on any receiver, as a removeAttribute of a
 *           judged name is; a source object held in a
 *           variable is not read here, and no other type
 *           value through those calls is refused, type being
 *           a data property on the message objects beside
 *           the fields. A
 *           non-literal type assignment on such a receiver,
 *           and a non-literal type value through those
 *           calls, is not read: type is a data property on
 *           the message objects standing beside the fields
 *           (message.type = type), and refusing it would
 *           refuse those.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { root, read, walk, withoutComments, scanSource } from '../../support/repo-files.mjs';
import { PAGES } from '../../../scripts/build-assets.mjs';
import { slug } from '../../support/failure-artifacts.mjs';
import { Linter } from 'eslint';

/*
 * The declaration reading R-STR-04 and R-STR-05 share, from the
 * AST (ESLint's parser) rather than from spellings:
 * parentheses, whitespace, comments,
 * and optional chaining are not in the AST, and a .call/.apply
 * on the declaration unwraps to it, so (it).skip(...),
 * it.skip.call(null, ...) and (it)('ID: ...') are read as what
 * they declare instead of passing a spelling reader unseen.
 * Names are still read as written, with no scope resolution: a
 * local binding named it is judged as the declaration name, and
 * the context's t.skip() by its member name, as the spelling
 * reader judged both. What this does not follow is R-STR-04's
 * stated residual: an alias (const t = it; t.skip(...), a bound
 * declaration, Reflect.apply, a sequence or conditional
 * callee) and an escaped or concatenated name. Each file
 * is parsed once for both checks;
 * the files do not change during a run.
 */
const declarationLinter = new Linter();
const declarationCache = new Map();
function specDeclarations(file) {
  const cached = declarationCache.get(file);
  if (cached) return cached;
  let program = null;
  const messages = declarationLinter.verify(read(file), {
    // The parser only: a spec's own lint directives are not
    // this reader's messages (R-SUP-01 pins which stand).
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    plugins: {
      yoroxy: {
        rules: {
          capture: {
            create() {
              return {
                'Program:exit'(node) { program = node; },
              };
            },
          },
        },
      },
    },
    rules: { 'yoroxy/capture': 'error' },
  });
  assert.deepEqual(messages, [], `${file} parses`);
  // A plainly spelled string: a string literal, or a template
  // literal with no interpolation. An escaped name cooks to the
  // name it spells, so it['ski\u0070'] is the plain name here
  // where the spelling reader passed it; a concatenated name
  // is not a plain string and stays unread.
  const exactString = (node) => {
    if (!node) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') {
      return node.value;
    }
    if (node.type === 'TemplateLiteral' &&
        node.expressions.length === 0) {
      return node.quasis[0].value.cooked;
    }
    return null;
  };
  // A title as written: a template title keeps its
  // interpolations as placeholders, so the ID before the colon
  // is read where it stands statically (it(`SEC-T8: ... (${mode})`)).
  const titleString = (node) => {
    const exact = exactString(node);
    if (exact !== null) return exact;
    if (node?.type === 'TemplateLiteral') {
      return node.quasis.map((quasi) => quasi.value.cooked)
        .join('${...}');
    }
    return null;
  };
  const memberName = (node) => {
    if (node?.type !== 'MemberExpression') return null;
    if (!node.computed && node.property.type === 'Identifier') {
      return node.property.name;
    }
    return node.computed ? exactString(node.property) : null;
  };
  const receiverLabel = (node) => {
    if (node?.type === 'Identifier') return node.name;
    return memberName(node) ?? '?';
  };
  // The banned options keys an options object literal carries,
  // a directly spread object literal read the same way,
  // spread inside spread likewise. An options literal this
  // reader cannot see into whole - a spread of anything but
  // an object literal, a key computed from a non-literal -
  // is marked unreadable for R-STR-04 to refuse.
  const bannedOptionsKeys = (args) => {
    const keysOf = (object) => {
      const keys = [];
      for (const property of object.properties) {
        if (property.type === 'SpreadElement') {
          if (property.argument.type === 'ObjectExpression') {
            keys.push(...keysOf(property.argument));
          }
          continue;
        }
        const key = !property.computed &&
            property.key.type === 'Identifier'
          ? property.key.name
          : exactString(property.key);
        if (['skip', 'only', 'todo', 'expectFailure', 'timeout']
            .includes(key)) {
          keys.push(key);
        }
      }
      return keys;
    };
    // The options object stands first or after the title (a
    // hook's stands after its function); an object in neither
    // place is not an options argument.
    const keys = [];
    for (const arg of args.slice(0, 2)) {
      if (arg?.type === 'ObjectExpression') keys.push(...keysOf(arg));
    }
    return keys;
  };
  const unreadableOptions = (args) => {
    const objectUnreadable = (object) => object.properties.some(
      (property) => property.type === 'SpreadElement'
        ? property.argument.type !== 'ObjectExpression' ||
          objectUnreadable(property.argument)
        : property.computed && exactString(property.key) === null);
    return args.slice(0, 2).some((arg) =>
      arg?.type === 'ObjectExpression' && objectUnreadable(arg));
  };
  const calls = [];
  // A binding's verb is its node type's first word, derived
  // rather than spelled: the plain spelling in a string here
  // is read by STRUCT-T1's import graph as a side-effect
  // import of the text after it.
  const bindings = [];
  // The literal module edges R-STR-06's reachability follows:
  // an import or re-export clause's source and a literal
  // dynamic import's, read from the AST so import-shaped text
  // in a string (the fixture's page probes) is no edge.
  const imports = [];
  // The failure-artifact names loop entries and helper calls
  // carry as a failureArtifact property (R-STR-05): the value
  // as written, null where it is not a plainly spelled string.
  // A destructuring of the property stands in an
  // ObjectPattern, not an ObjectExpression, and is no entry.
  const failureArtifacts = [];
  let dynamicNodeTest = false;
  const visit = (node, conditional = false, parentType = null) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, conditional, parentType);
      return;
    }
    if (node.type === 'Property' && parentType === 'ObjectExpression' &&
        ((!node.computed && node.key.type === 'Identifier' &&
          node.key.name === 'failureArtifact') ||
          exactString(node.key) === 'failureArtifact')) {
      failureArtifacts.push(exactString(node.value));
    }
    if ((node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ImportExpression') && node.source &&
        exactString(node.source) !== null) {
      imports.push(exactString(node.source));
    }
    if (node.type === 'ImportDeclaration' &&
        exactString(node.source) === 'node:test') {
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ImportNamespaceSpecifier') {
          bindings.push({ verb: node.type.slice(0, 6).toLowerCase(), imported: null,
            label: `* as ${specifier.local.name}` });
        } else if (specifier.type === 'ImportDefaultSpecifier') {
          bindings.push({ verb: node.type.slice(0, 6).toLowerCase(), imported: 'default',
            local: specifier.local.name, label: specifier.local.name });
        } else {
          const imported = specifier.imported.type === 'Identifier'
            ? specifier.imported.name
            : exactString(specifier.imported);
          bindings.push({ verb: node.type.slice(0, 6).toLowerCase(), imported,
            local: specifier.local.name,
            label: imported === specifier.local.name
              ? imported
              : `${imported} as ${specifier.local.name}` });
        }
      }
    }
    if (node.type === 'ExportAllDeclaration' &&
        exactString(node.source) === 'node:test') {
      bindings.push({ verb: node.type.slice(0, 6).toLowerCase(), imported: null,
        label: node.exported ? `* as ${node.exported.name}` : '*' });
    }
    if (node.type === 'ExportNamedDeclaration' && node.source &&
        exactString(node.source) === 'node:test') {
      for (const specifier of node.specifiers) {
        const imported = specifier.local.type === 'Identifier'
          ? specifier.local.name
          : exactString(specifier.local);
        const local = specifier.exported.type === 'Identifier'
          ? specifier.exported.name
          : exactString(specifier.exported);
        bindings.push({ verb: node.type.slice(0, 6).toLowerCase(), imported, local,
          label: imported === local ? imported : `${imported} as ${local}` });
      }
    }
    if (node.type === 'ImportExpression' &&
        exactString(node.source) === 'node:test') {
      dynamicNodeTest = true;
    }
    let declared = false;
    if (node.type === 'CallExpression') {
      // A .call/.apply on the declaration declares the same
      // test: unwrap it, the this-argument dropped and an
      // apply argument array read as the argument list. An
      // apply array held in a variable leaves the arguments
      // unread, as an alias does.
      let callee = node.callee;
      let args = node.arguments;
      for (;;) {
        const via = memberName(callee);
        if (via !== 'call' && via !== 'apply') break;
        args = via === 'call'
          ? args.slice(1)
          : args[1]?.type === 'ArrayExpression'
            ? args[1].elements
            : [];
        callee = callee.object;
      }
      const name = callee.type === 'Identifier'
        ? callee.name
        : callee.type === 'MemberExpression'
          ? memberName(callee)
          : null;
      if (name !== null) {
        calls.push(callee.type === 'Identifier'
          ? { form: 'plain', name, args,
            title: titleString(args[0]),
            titleExact: exactString(args[0]),
            firstArgType: args[0]?.type ?? null,
            firstArgMember: memberName(args[0]), conditional,
            optionsKeys: bannedOptionsKeys(args),
            optionsUnreadable: unreadableOptions(args) }
          : { form: 'member', name,
            receiver: receiverLabel(callee.object), args,
            title: titleString(args[0]),
            titleExact: exactString(args[0]),
            firstArgType: args[0]?.type ?? null,
            firstArgMember: memberName(args[0]), conditional,
            optionsKeys: bannedOptionsKeys(args),
            optionsUnreadable: unreadableOptions(args) });
        declared = ['it', 'test', 'describe', 'suite',
          'expectFailure'].includes(name);
      }
    }
    // A declaration's own callback stands under the
    // declaration, not under the branch the declaration
    // itself stood in: a conditional describe is refused
    // once, at the describe, not again at every test inside
    // it. A conditional branch inside the callback sets the
    // flag again below.
    for (const [key, value] of Object.entries(node)) {
      if (key === 'parent' || key === 'loc' || key === 'range' ||
          key === 'tokens' || key === 'comments') continue;
      visit(value, declared ? false : conditional ||
        ((node.type === 'IfStatement' ||
          node.type === 'ConditionalExpression') && key !== 'test') ||
        (node.type === 'LogicalExpression' && key === 'right') ||
        (node.type === 'SwitchStatement' && key === 'cases') ||
        // A while or C-style for body runs only while its
        // condition holds, so a declaration there registers
        // only on that condition, as in an if arm. A
        // for-of/for-in body is the stated-list parametrization
        // the header allows, and a do-while body runs once
        // before its condition is judged; neither is
        // conditional in this sense.
        ((node.type === 'WhileStatement' ||
          node.type === 'ForStatement') && key === 'body') ||
        // A catch handler runs only when the try block
        // throws, so a declaration there registers only on
        // that path; the try block and the finally block
        // run on every path through the statement and are
        // not conditional in this sense.
        (node.type === 'TryStatement' && key === 'handler'),
      node.type);
    }
  };
  visit(program);
  const result = { calls, bindings, dynamicNodeTest, imports, failureArtifacts };
  declarationCache.set(file, result);
  return result;
}

describe('structure rules', () => {
  it('R-STR-01: every bundle lists a source after the sources it uses while loading', () => {
    const { loadTimeUsesOf, files } = scanBrowserScripts();
    // The manifest names exactly the HTML pages under public/: a page
    // added without a manifest entry (or a manifest entry whose page
    // is gone) fails here, not only in the build.
    assert.deepEqual(
      PAGES.map((page) => page.html).sort(),
      walk('public', (f) => f.endsWith('.html')).map((f) => f.slice('public/'.length)).sort(),
      'the build manifest pages are exactly the HTML pages under public/'
    );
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

  it('R-STR-03: no boolean literal makes a logical operand dead', () => {
    // `check || true` and `check && false` (and true || / false &&)
    // keep every textual guard that names the check green while the
    // check decides nothing. Judged on code with comments blanked,
    // a match inside a literal not counted; a parenthesised literal
    // is read however many parentheses stand around it, a negated
    // one (!false, !((true)) || y) is not, and a literal that is
    // a comparison's operand (x === ((true)) || y, and the
    // parenthesised literal compared after the operator,
    // check || ((true)) === y) is not the logical
    // operator's. The literal spans are scanSource's, with its
    // stated limit: a regex after `)` or `}` is read as a
    // division, so a dead operand after a quote inside such a
    // regex can stand inside the string span that quote opens
    // and pass here.
    const dead = /\|\|\s*\(*\s*true\b(?!\s*\)*\s*(?:===|!==|==|!=|>=|<=|>|<|\.|\[))|(?<!\s*(?:===|!==|==|!=|>=|<=|>|<)\s*\(*\s*)(?<!!\s*\(*\s*)\btrue\s*\)*\s*\|\||&&\s*\(*\s*false\b(?!\s*\)*\s*(?:===|!==|==|!=|>=|<=|>|<|\.|\[))|(?<!\s*(?:===|!==|==|!=|>=|<=|>|<)\s*\(*\s*)(?<!!\s*\(*\s*)\bfalse\s*\)*\s*&&/g;
    const violations = [];
    // The vendored bundles are excluded one by one, as in
    // R-SUP-01: public/scramjet/sw.js is Yoroxy's own code and
    // is judged with the rest, not dropped with the tree it
    // stands in.
    const files = walk('.', (f) => /\.(js|mjs)$/.test(f) &&
      !f.startsWith('public/assets/dist/') &&
      !(f.startsWith('public/scramjet/') && f !== 'public/scramjet/sw.js'));
    for (const file of files) {
      // No raw-text pre-filter: `check || /*c*/ true` carries no
      // dead form in the raw text and the dead form only once
      // comments are blanked, so every file is scanned and the
      // blanked code judged, as the claim states.
      const { code, literals } = scanSource(read(file));
      for (const m of code.matchAll(dead)) {
        if (literals.some(([from, to]) => m.index >= from && m.index < to)) continue;
        violations.push(`${file}: ${m[0]}`);
      }
    }
    assert.deepEqual(violations, [],
      'no || true / && false form stands in first-party or test code');
  });

  it('R-DOC-01: every *.md file named in the code exists, every relative Markdown link resolves, documented npm scripts exist, and the directory tree stands', () => {
    const skipped = new Set(['package-lock.json']);
    // The optional community documents STRUCT-T2 admits at the
    // root: naming one in the allowlist is not a reference to
    // a file that stands, so those three names are exempt
    // here and nowhere else.
    const optionalDocs = new Set([
      'CHANGELOG.md', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md',
    ]);
    const isVendored = (f) => f.startsWith('public/scramjet/') || f.startsWith('src/server/wisp/');
    const files = walk('.', (f) => /\.(m?js|html|css|json|yml)$/.test(f) && !skipped.has(f) && !isVendored(f) && !f.startsWith('test/visual/baselines'));
    for (const f of files) {
      for (const m of read(f).matchAll(/[A-Za-z0-9_./-]+\.md\b/g)) {
        if (optionalDocs.has(m[0])) continue;
        assert.ok(fs.existsSync(path.join(root, m[0])), `${f} refers to ${m[0]}, which does not exist`);
      }
    }
    // The links a reader clicks, in every Markdown file,
    // resolved relative to that file: [text](target), with or
    // without a title after the target ([text](target "title")
    // is the same link, and a reader that stopped at the space
    // would not see it at all), and the reference definitions
    // ([label]: target, title likewise) a [text][label] link
    // resolves through. The target is the first token in both
    // forms; what follows it is the title, which this check
    // does not read. External targets are not this check's to
    // verify; a relative target must exist, and a #anchor must
    // name a heading in the target file, in the anchor form
    // GitHub gives it: the heading's rendered text (a link or
    // image inside it contributes its text, not its address;
    // an HTML tag contributes nothing; a closing run of #'s is
    // not text), lower-cased, punctuation dropped but letters,
    // marks, numbers, underscores and hyphens kept, each space
    // a hyphen - so a dropped punctuation mark between spaces
    // leaves the two hyphens GitHub leaves. A heading repeated
    // in one file anchors as the plain slug first and then
    // with -1, -2, ... appended, skipping a suffixed form an
    // earlier heading already took, as GitHub's slugger does.
    const slugOf = (heading) => heading
      .replace(/\s+#+\s*$/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
      .replace(/<[^>]+>/g, '')
      .trim().toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
      .replace(/ /g, '-');
    // What renders as code or not at all carries no link,
    // definition or heading: lines between a fence and its
    // closing fence (the same marker; an unclosed fence runs
    // to the end of the file, as it renders) and HTML
    // comments are blanked before any of those are read,
    // keeping their line positions so a setext underline
    // stands next to the line it stood next to as written,
    // so a definition or heading spelled there defines
    // nothing a reader can click or anchor to.
    const visibleText = (text) => {
      const kept = [];
      let fence = null;
      for (const line of text.split('\n')) {
        const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (match) {
          const marker = match[1];
          const rest = match[2];
          if (fence === null) {
            // A backtick fence's info string carries no backtick;
            // a line spelled with one is paragraph text, not a
            // fence opening (Markdown's own reading).
            if (marker[0] !== '`' || !rest.includes('`')) {
              fence = { char: marker[0], length: marker.length };
              kept.push('');
              continue;
            }
          } else if (marker[0] === fence.char &&
              marker.length >= fence.length && rest.trim() === '') {
            // The closing fence is at least as long as the
            // opening one and carries no info string; a shorter
            // run or a line like ```js inside is code content,
            // not the close.
            fence = null;
            kept.push('');
            continue;
          }
        }
        kept.push(fence === null ? line : '');
      }
      return kept.join('\n')
        .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
    };
    const headingsOf = (rel) => {
      const headings = new Set();
      const taken = new Map();
      const add = (text) => {
        const base = slugOf(text);
        let slug = base;
        while (headings.has(slug)) {
          const next = (taken.get(base) ?? 0) + 1;
          taken.set(base, next);
          slug = `${base}-${next}`;
        }
        headings.add(slug);
      };
      const lines = visibleText(read(rel)).split('\n');
      lines.forEach((line, index) => {
        // An ATX heading indented up to three spaces is
        // the heading its unindented spelling is; four
        // spaces would render as code.
        const atx = line.match(/^ {0,3}#{1,6}\s+(.+)$/);
        if (atx) {
          add(atx[1]);
          return;
        }
        // A setext heading: a lone paragraph line over an
        // = or - underline, each indented up to three
        // spaces. Only that form is read - a paragraph of
        // more than one line over an underline, whose
        // heading text is the whole paragraph, is not, so
        // no anchor is invented from its last line alone;
        // and a line that is itself a heading, list item,
        // blockquote, reference definition or indented
        // code over a --- line is the thematic break it
        // renders as, not a heading.
        if (index === 0 || !/^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) return;
        const text = lines[index - 1];
        const before = lines[index - 2] ?? '';
        if (text.trim() === '' || /^(?: {4}|\t)/.test(text) ||
            /^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+]\s|\d{1,9}[.)]\s|\[[^\]]+\]:)/
              .test(text) ||
            !(before.trim() === '' || /^ {0,3}#{1,6}\s/.test(before) ||
              /^ {0,3}(?:=+|-+)[ \t]*$/.test(before)) ||
            slugOf(text) === '') return;
        add(text);
      });
      return headings;
    };
    for (const f of walk('.', (name) => name.endsWith('.md'))) {
      const text = read(f);
      // Forms this reader does not read are refused, not skipped: an
      // HTML anchor, image, or link element carrying its address as
      // a spaced attribute, an image or link element carrying it
      // slash-separated, another element carrying its address in
      // an attribute, quoted or unquoted (<video src=x.mp4> no less
      // than the quoted form; the slash-separated spelling stands in
      // vendor/scramjet/UPSTREAM.md as a code-span example of that
      // separator, <img/src=...>, naming no address but the
      // placeholder), a background or ping address on any element,
      // a meta refresh, an angle-bracket destination
      // ([text](<target>) or a definition spelled that way), and
      // an autolink
      // (<scheme:...> or <address>) each carry a
      // target the target reader below would miss or misread, so
      // a broken one would pass unseen. The documents write links
      // as [text](target); a link in another form is rewritten to
      // that form, not accommodated by growing this reader into a
      // Markdown parser. (The refusal is textual: the same
      // spelling inside a code span is refused too - that is the
      // cost of not parsing, and it fails loudly.)
      assert.doesNotMatch(
        text,
        /<a\b[^>]*\bhref\s*=/i,
        `${f}: an HTML link is a form this check cannot read; write it as [text](target)`
      );
      assert.doesNotMatch(
        text,
        /<img\b[^>]*\ssrc\s*=|<img\/src\s*=\s*["']|<link\b[^>]*\shref\s*=|<link\/href\s*=\s*["']/i,
        `${f}: an HTML image or link element is a form this check cannot read; write it as [text](target)`
      );
      assert.doesNotMatch(
        text,
        /<(?:img|source|area|blockquote|q|del|ins|video|audio|track|embed|iframe|object|form|input|button|link|script|base|frame|image|use)\b[^>]*[\s/](?:srcset|imagesrcset|src|href|xlink:href|cite|data|action|formaction|poster)\s*=\s*(?!\.\.\.>)\S|<[a-z][^>]*[\s/](?:background|ping)\s*=\s*(?!\.\.\.>)\S/i,
        `${f}: an HTML element carrying its address in an attribute is a form this check cannot read; write it as [text](target)`
      );
      assert.doesNotMatch(
        text,
        /<meta\b[^>]*[\s/]http-equiv\s*=\s*["']?\s*refresh\b/i,
        `${f}: a meta refresh is a form this check cannot read; write it as [text](target)`
      );
      assert.doesNotMatch(
        text,
        /\]\(\s*</,
        `${f}: an angle-bracket link destination is a form this check cannot read; write it as [text](target)`
      );
      assert.doesNotMatch(
        text,
        /^[ ]{0,3}\[[^\]]+\]:[ \t]*</m,
        `${f}: an angle-bracket reference definition is a form this check cannot read; write it as [label]: target`
      );
      assert.doesNotMatch(
        text,
        /<[a-z][a-z0-9+.-]*:[^>\s]+>|<[^>\s]+@[^>\s]+>/i,
        `${f}: an autolink is a form this check cannot read; write it as [text](target)`
      );
      // A reference definition may put its destination on the
      // line after the label; the target reader below reads
      // the definition's own line, so that form's target would
      // pass unchecked while the label counted as defined.
      assert.doesNotMatch(
        text,
        /^[ ]{0,3}\[(?!\^)[^\]]+\]:[ \t]*$/m,
        `${f}: a reference definition with its destination on the next line is a form this check cannot read; write it as [label]: target`
      );
      // A full or collapsed reference link ([text][label],
      // [text][]) resolves through its definition; one whose
      // label no definition defines renders as literal brackets,
      // and its intended target is checked by nothing. Labels
      // match as Markdown matches them: case-insensitively, with
      // whitespace runs collapsed. A bare [text] is not judged
      // here: it is also ordinary bracketed prose and code
      // (`scheme://host[:port]`), which this reader cannot tell
      // from a shortcut reference link.
      const normalizeLabel = (label) => label.trim().replace(/\s+/g, ' ').toLowerCase();
      const visible = visibleText(text);
      const defined = new Set(
        [...visible.matchAll(/^[ ]{0,3}\[(?!\^)([^\]]+)\]:/gm)].map((m) => normalizeLabel(m[1]))
      );
      for (const m of visible.matchAll(/\[([^\]]+)\]\[([^\]]*)\]/g)) {
        const label = normalizeLabel(m[2] === '' ? m[1] : m[2]);
        assert.ok(
          defined.has(label),
          `${f}: reference link [${m[1]}][${m[2]}] has no definition for label ${JSON.stringify(label)}`
        );
      }
      // Residual, stated rather than parsed away: a link
      // spelled inside a code span renders as code, but
      // this reader does not parse code spans, so the
      // spelling is read as a link here and a broken
      // target in one fails loudly, as the HTML forms
      // above do in a code span.
      const targets = [
        ...visible.matchAll(/\]\(\s*([^)\s]+)(?:\s[^)]*)?\)/g),
        // A footnote definition ([^label]: ...) names no link
        // target, so it is not a reference definition here.
        ...visible.matchAll(/^[ ]{0,3}\[(?!\^)[^\]]+\]:[ \t]*(\S+)/gm),
      ].map((m) => m[1]);
      for (const target of targets) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // external
        const [filePart, anchor] = target.split('#');
        const rel = filePart
          ? path.posix.normalize(path.posix.join(path.posix.dirname(f), filePart))
          : f;
        // A target that leaves the repository (or is spelled
        // root-absolute) names no file a reader of the
        // repository can open, however the filesystem here
        // resolves it.
        assert.ok(
          !filePart.startsWith('/') && rel !== '..' &&
            !rel.startsWith('../'),
          `${f} links to ${target}, which leaves the repository`
        );
        assert.ok(
          fs.existsSync(path.join(root, rel)),
          `${f} links to ${target}, which does not exist`
        );
        if (anchor) {
          assert.ok(
            rel.endsWith('.md') && headingsOf(rel).has(anchor),
            `${f} links to ${target}, but ${rel} has no heading with that anchor`
          );
        }
      }
    }
    // The `npm run` commands the documents tell a reader to
    // run, in the plain form they write them (a code block or
    // an inline span): each names a script package.json
    // carries, so a renamed script or a mistyped command
    // fails here instead of at the reader's shell. Only that
    // form is read; no other spelling is accommodated.
    const scripts = JSON.parse(read('package.json')).scripts;
    let documentedRuns = 0;
    for (const f of ['README.md', 'SECURITY.md',
      'vendor/scramjet/UPSTREAM.md']) {
      for (const m of read(f).matchAll(/\bnpm run ([\w:.-]+)/g)) {
        documentedRuns += 1;
        assert.ok(Object.hasOwn(scripts, m[1]),
          `${f} runs npm run ${m[1]}, which package.json does not carry`);
      }
    }
    assert.ok(documentedRuns > 0, 'documented npm run commands were read');
    // The `node <path>` commands the same documents tell a
    // reader to run, in the plain forms they write them (node
    // with the path at once, or node --test, with a
    // --test-name-pattern where one stands, and the spec path):
    // each names a file on disk, so a renamed script or a
    // mistyped path fails here instead of at the reader's
    // shell. Only those forms are read; no other spelling is
    // accommodated.
    let documentedNode = 0;
    for (const f of ['README.md', 'SECURITY.md',
      'vendor/scramjet/UPSTREAM.md']) {
      for (const m of read(f).matchAll(
        /\bnode (?:--test (?:--test-name-pattern='[^']+' )?)?([\w./-]+\.m?js)\b/g)) {
        documentedNode += 1;
        assert.ok(fs.existsSync(path.join(root, m[1])),
          `${f} runs node ${m[1]}, which does not exist`);
      }
    }
    assert.ok(documentedNode > 0, 'documented node commands were read');
    // The tarball integrity values vendor/scramjet/UPSTREAM.md
    // records for the vendored packages: each stands in the
    // table as sha512- and the canonical base64 of a 64-byte
    // digest, and every sha512- value in the file stands in
    // that table form, so a value corrupted out of the form
    // (a character flipped to one base64 does not carry, a
    // truncated or re-padded value, a row broken) fails here.
    // A character flipped to another base64 character keeps
    // the form and is not read here: the value itself is
    // checked against the fetched tarball when the update
    // procedure runs, and restating the values in this check
    // would make every deliberate update edit two homes for
    // one value.
    const upstreamText = read('vendor/scramjet/UPSTREAM.md');
    const integrityRows = [...upstreamText.matchAll(
      /^\| `(@mercuryworkshop\/[a-z-]+@[0-9]+\.[0-9]+\.[0-9]+)` \| `(sha512-[A-Za-z0-9+/]+={0,2})` \|$/gm)];
    assert.ok(integrityRows.length > 0,
      'tarball integrity rows were read');
    assert.equal(
      [...upstreamText.matchAll(/sha512-/g)].length,
      integrityRows.length,
      'every sha512- value in vendor/scramjet/UPSTREAM.md ' +
      'stands as an integrity table row');
    const integrityPackages = new Set();
    for (const [, pkg, integrity] of integrityRows) {
      assert.ok(!integrityPackages.has(pkg),
        `${pkg} stands once in the integrity table`);
      integrityPackages.add(pkg);
      const digest = Buffer.from(integrity.slice('sha512-'.length), 'base64');
      assert.equal(digest.length, 64,
        `${pkg} integrity is a 64-byte sha512 digest`);
      assert.equal(`sha512-${digest.toString('base64')}`, integrity,
        `${pkg} integrity is canonical base64`);
    }
    // README.md's directory tree: each entry's first token is
    // a path, indented entries standing under the unindented
    // directory above them, and each stands on disk, so a
    // moved or renamed tree entry fails here instead of
    // sending a reader to a path that is gone.
    const readme = read('README.md');
    const treeStart = readme.indexOf('## Directory layout');
    assert.ok(treeStart !== -1, 'README.md directory layout heading');
    const tree = readme.slice(treeStart)
      .match(/```text\n([\s\S]*?)\n```/)?.[1];
    assert.ok(tree, 'README.md directory tree block');
    let parent = '';
    const treePaths = [];
    for (const line of tree.split('\n')) {
      const entry = line.match(/^( *)(\S+)/);
      assert.ok(entry, `README.md directory tree line: ${line}`);
      const [, indent, token] = entry;
      const rel = indent ? parent + token : token;
      if (!indent) parent = token.endsWith('/') ? token : '';
      treePaths.push(rel);
      assert.ok(fs.existsSync(path.join(root, rel)),
        `README.md directory tree names ${rel}, which does not exist`);
    }
    // The tree whole, not only existence: a line dropped
    // (scripts/, say) leaves every remaining entry standing
    // on disk while the layout a reader is given loses a
    // part of the repository. The cost is the usual one: a
    // deliberate layout change updates this list with it.
    assert.deepEqual(treePaths, [
      'index.js', 'package.json', 'eslint.config.js', 'README.md',
      'SECURITY.md', 'LICENSE', '.gitignore', '.gitattributes',
      'public/', 'public/index.html', 'public/container.html',
      'public/shell-ui.html', 'public/assets/js/',
      'public/assets/css/', 'public/assets/dist/',
      'public/internal/', 'public/scramjet/', 'src/server/',
      'src/server/pages/', 'src/server/wisp/', 'scripts/',
      'test/', 'test/run-all.mjs', 'test/specs/', 'test/support/',
      'test/visual/', 'test/a11y/', 'test/fixtures/',
      'test/fonts/', 'test/firefox-subset.txt',
      'vendor/scramjet/', '.github/workflows/',
      '.github/dependabot.yml',
    ], 'README.md directory tree lists the stated layout whole');
    // The specs/ line's subdirectory enumeration is the set
    // on disk: dropping one (unit/, say) from the words
    // leaves the specs/ entry itself standing above.
    const specsLine = tree.split('\n')
      .find((line) => line.trimStart().startsWith('specs/'));
    assert.ok(specsLine, 'README.md directory tree specs/ line');
    const namedSubdirs = [...specsLine.matchAll(/(\w+)\//g)]
      .map((m) => m[1]).filter((name) => name !== 'specs');
    const diskSubdirs = fs.readdirSync(path.join(root, 'test/specs'),
      { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    assert.deepEqual([...namedSubdirs].sort(), diskSubdirs.sort(),
      'README.md specs/ line names every spec subdirectory');
    // The vendor-update commands in vendor/scramjet/UPSTREAM.md
    // step 5: a
    // --test-name-pattern naming IDs that stand in another spec
    // file runs none of them and still exits 0, so the update
    // procedure would judge the re-applied patches by tests it
    // never ran. Each ID the step enumerates must stand, as a
    // test title, in the file its command names, and the
    // commands must cover exactly the enumerated IDs. The
    // patterns are read in the plain form the document writes
    // (one ID, or a parenthesised alternation of suffixes); a
    // pattern in another form expands to an ID no title carries
    // and fails here until this reader learns it.
    const upstream = read('vendor/scramjet/UPSTREAM.md');
    const step5 = upstream.slice(
      upstream.indexOf('5. Before re-recording anything'));
    const enumerated = [...step5.slice(0, step5.indexOf('```'))
      .matchAll(/\b(?:R-UNIT|NEW-T)-?\d+\b/g)].map((m) => m[0]);
    const commanded = [];
    for (const m of step5.matchAll(
      /node --test --test-name-pattern='([^']+)' (\S+\.spec\.mjs)/g)) {
      const group = m[1].match(/^(.*)\(([^)]+)\)$/);
      const ids = group
        ? group[2].split('|').map((suffix) => group[1] + suffix)
        : [m[1]];
      for (const id of ids) {
        commanded.push(id);
        assert.ok(
          read(m[2]).includes(`it('${id}:`),
          `vendor/scramjet/UPSTREAM.md runs ${id} from ${m[2]}, where no such test stands`);
      }
    }
    assert.deepEqual(commanded.sort(), [...new Set(enumerated)].sort(),
      'vendor/scramjet/UPSTREAM.md step 5 commands cover exactly the IDs it enumerates');
    // The enumerated bundle-side unit tests are exactly the
    // browser-units tests that load or read a vendored
    // bundle (through loadVendor, or naming public/scramjet/
    // in the test body): a bundle-judging unit added without
    // a step 5 entry would leave the update procedure
    // re-recording checksums over a patch no named test
    // judged, and an enumerated one that no longer touches
    // a bundle is a stale claim. The behaviour tests step 5
    // names are its stated selection, not derived here.
    const units = read('test/specs/unit/browser-units.spec.mjs');
    const titles = [...units.matchAll(/it\('(R-UNIT-\d+):/g)];
    const bundleUnits = titles.filter((title, i) => {
      const body = units.slice(title.index,
        titles[i + 1]?.index ?? units.length);
      return body.includes('loadVendor(') ||
        body.includes('public/scramjet/');
    }).map((title) => title[1]);
    assert.ok(bundleUnits.length > 0,
      'bundle-side unit tests were read');
    assert.deepEqual(
      [...new Set(enumerated.filter((id) => id.startsWith('R-UNIT-')))]
        .sort(),
      bundleUnits.sort(),
      'vendor/scramjet/UPSTREAM.md step 5 enumerates exactly ' +
      'the bundle-side unit tests');
  });

  it('R-SUP-01: the eslint config ignores exactly the vendored bundles and applies the recommended rules', async () => {
    // The resolved config below is the one this test process
    // imports; the lint gate resolves the same file in the
    // ESLint CLI's process. A config that branches on the
    // execution context - process.argv naming the CLI, an
    // environment variable the lint step sets - would resolve
    // to the stated config here and to an all-ignoring one
    // there, and every check below would pass over a gate
    // that lints nothing. So the config source carries no
    // route to the process object: its only imports are the
    // two packages it spreads, there is no dynamic import or
    // import.meta, and no process, globalThis, global, eval
    // or Function name stands in it outside a property or
    // key position (a local binding of one of those names is
    // refused the same way; the config needs none). An
    // obfuscated reach - the Function constructor through a
    // member chain, a computed name - is not read here, as
    // elsewhere; the plain forms are what a config edit
    // would write, and the obfuscation is what review sees.
    {
      let program = null;
      const messages = declarationLinter.verify(read('eslint.config.js'), {
        linterOptions: { reportUnusedDisableDirectives: 'off' },
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        plugins: {
          yoroxy: {
            rules: {
              capture: {
                create() {
                  return {
                    'Program:exit'(node) { program = node; },
                  };
                },
              },
            },
          },
        },
        rules: { 'yoroxy/capture': 'error' },
      });
      assert.deepEqual(messages, [], 'eslint.config.js parses');
      const imports = [];
      const contextNames = [];
      const visit = (node, parent) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const child of node) visit(child, parent);
          return;
        }
        if (node.type === 'ImportDeclaration') imports.push(node.source.value);
        if (node.type === 'ImportExpression' || node.type === 'MetaProperty') {
          contextNames.push(node.type);
        }
        if (node.type === 'Identifier' &&
            ['process', 'globalThis', 'global', 'eval', 'Function']
              .includes(node.name) &&
            !(parent?.type === 'MemberExpression' &&
              parent.property === node && !parent.computed) &&
            !(parent?.type === 'Property' &&
              parent.key === node && !parent.computed && !parent.shorthand)) {
          contextNames.push(node.name);
        }
        for (const [key, value] of Object.entries(node)) {
          if (key !== 'parent') visit(value, node);
        }
      };
      visit(program, null);
      assert.deepEqual(imports, ['@eslint/js', 'globals'],
        'eslint.config.js imports only the two packages it spreads');
      assert.deepEqual(contextNames, [],
        'eslint.config.js carries no route to the process object');
    }
    // The resolved config is judged, not its spelling: the
    // ignores list as a whole, in order, is the stated one, so
    // an entry added for any other tree - spelled out or
    // spread in from a variable - silently dropping that code
    // from lint fails here, and its vendored-bundle entries
    // name exactly the vendored .js files besides sw.js (own
    // code, linted; the tree cannot be glob-ignored).
    // The two packages are imported and snapshotted before
    // the config: the config and this spec share the one
    // module instance of each, so a config that replaced
    // js.configs.recommended with a gutted object of the
    // same name, or mutated a globals set before spreading
    // it (globals.browser.window = 'writable', a name
    // deleted), would move the pin below with it if the
    // pin read the packages after the config ran. Judged
    // against the snapshot, and the packages judged
    // unchanged against it too, that assignment fails
    // here instead of passing as the recommended set.
    const { default: js } = await import('@eslint/js');
    const { default: globals } = await import('globals');
    const recommended = structuredClone(js.configs.recommended);
    const globalSets = structuredClone({
      browser: globals.browser,
      serviceworker: globals.serviceworker,
      node: globals.node,
    });
    const { default: config } = await import('../../../eslint.config.js');
    assert.deepEqual(js.configs.recommended, recommended,
      'eslint.config.js does not replace or mutate the recommended set');
    assert.deepEqual(
      {
        browser: globals.browser,
        serviceworker: globals.serviceworker,
        node: globals.node,
      },
      globalSets,
      'eslint.config.js does not mutate the globals sets');
    const ignores = config[0].ignores;
    assert.deepEqual(
      ignores,
      [
        'node_modules/**',
        'public/scramjet/controller.api.js',
        'public/scramjet/controller.inject.js',
        'public/scramjet/controller.sw.js',
        'public/scramjet/libcurl.js',
        'public/scramjet/scramjet.js',
        'public/assets/dist/**',
        'test/reports/**',
      ],
      'eslint ignores is exactly the stated list'
    );
    const ignoredBundles = ignores
      .filter((entry) => /^public\/scramjet\/[^']+\.js$/.test(entry))
      .sort();
    // Walked, not just the top directory.
    const vendoredBundles = walk('public/scramjet', (f) => f.endsWith('.js') && f !== 'public/scramjet/sw.js')
      .sort();
    assert.deepEqual(ignoredBundles, vendoredBundles, 'eslint ignores name exactly the vendored bundles');

    // The ignores list alone does not make lint a gate: with
    // js.configs.recommended dropped (or scoped, or altered)
    // and no-unused-vars turned off, an undefined name and an
    // unused variable lint clean while the list above stays
    // exact. The recommended object stands once, whole and
    // unscoped, and the only other rules objects are the stated
    // no-unused-vars override and the browser-floor API list
    // standing on both browser elements (the esbuild target
    // rewrites syntax and CSS for the floor but passes API
    // names through, so the list is what stops a casual
    // post-floor API in shell or service-worker code), so a
    // later element switching a recommended rule off fails
    // here too. The element shapes are pinned
    // alongside (ignores, recommended, the override, then
    // files + languageOptions per source kind, the browser
    // elements carrying the floor rules) so no processor
    // or linterOptions element can gut the run either. The
    // languageOptions values are pinned below, globals
    // included: ecmaVersion 'latest' would let syntax past
    // the browser floor the sources are written to, a
    // sourceType flip changes what the parser accepts
    // (top-level return, import declarations) in scripts
    // that are not modules, and neither need break lint on
    // the real sources to pass silently.
    assert.equal(
      config.filter((entry) => isDeepStrictEqual(entry, recommended)).length,
      1,
      'js.configs.recommended applies once, unscoped and unaltered'
    );
    const browserFloorRules = {
      'no-restricted-properties': ['error',
        { object: 'Object', property: 'groupBy' },
        { object: 'Map', property: 'groupBy' },
        { object: 'Promise', property: 'withResolvers' },
        { object: 'Promise', property: 'try' },
        { object: 'Array', property: 'fromAsync' },
        { object: 'RegExp', property: 'escape' },
      ],
      'no-restricted-globals': ['error',
        { name: 'Float16Array' },
        { name: 'DisposableStack' },
      ],
    };
    assert.deepEqual(
      config
        .filter((entry) => entry.rules && !isDeepStrictEqual(entry, recommended))
        .map((entry) => entry.rules),
      [{
        'no-unused-vars': ['error', { caughtErrors: 'none', args: 'after-used', argsIgnorePattern: '^_' }],
      }, browserFloorRules, browserFloorRules],
      'the only rule overrides are the stated no-unused-vars ' +
      'one and the browser-floor list on both browser elements'
    );
    assert.deepEqual(
      config.map((entry) => Object.keys(entry).sort()),
      [
        ['ignores'],
        ['name', 'rules'],
        ['rules'],
        ['files', 'languageOptions', 'rules'],
        ['files', 'languageOptions', 'rules'],
        ['files', 'languageOptions'],
        ['files', 'languageOptions'],
      ],
      'no processor/linterOptions element guts the lint run'
    );
    // Each element's whole languageOptions is pinned, with
    // the global sets judged against the package's own:
    // widening one - node globals spread into the browser
    // element - weakens no-undef for every name the wider
    // set carries (process, Buffer, require in a browser
    // script lint clean) while the rules above stay exact,
    // and no real source needs the name for lint to notice.
    // The values stand pinned with the names: a global
    // flipped to writable (window = 1 in a browser script)
    // is an assignment no-undef does not catch and
    // no-global-assign - a recommended rule - catches only
    // while the value stays readonly. The sets are derived
    // from the package, so a globals upgrade adding a
    // browser name moves both sides together; the cost is
    // that declaring one more global deliberately - a new
    // service-worker entry name, say - updates this pin in
    // the same change. The sets judged are the pre-config
    // snapshot above, so a config mutating the package's
    // sets before spreading them (globals.browser.process
    // = 'readonly' widening the browser element) moves
    // neither side of this pin and fails it, as does a
    // Node-only name spelled into the element outright.
    assert.deepEqual(
      config.slice(3).map((entry) => [entry.files, entry.languageOptions]),
      [
        [['public/assets/js/**/*.js'],
          { ecmaVersion: 2022, sourceType: 'script',
            globals: { ...globalSets.browser } }],
        [['public/scramjet/sw.js'],
          { ecmaVersion: 2022, sourceType: 'script',
            globals: { ...globalSets.serviceworker,
              $scramjetController: 'readonly' } }],
        [['index.js', 'src/**/*.js', 'scripts/**/*.mjs',
          'eslint.config.js'],
          { ecmaVersion: 2022, sourceType: 'module',
            globals: { ...globalSets.node } }],
        [['test/**/*.mjs'],
          { ecmaVersion: 2022, sourceType: 'module',
            globals: { ...globalSets.node, ...globalSets.browser } }],
      ],
      'each element carries exactly the stated languageOptions for its sources'
    );
    // Nor does the config alone: an inline directive at the
    // head of a linted file switches rules off for that file
    // while every check above stays exact - the disable/enable
    // forms and the configuration-comment form alike
    // (/* eslint no-unused-vars: off */), the latter read by
    // its rule-and-colon shape so a prose comment opening
    // "eslint group patterns are ..." is not one. The directives in
    // linted sources are the four stated ones - each disables
    // one rule for one line, where matching control characters
    // (or the ASCII range that bounds them) is the point - and
    // any other (a file-wide disable, an
    // enable, an environment or globals declaration) fails
    // here. Judged on the comment spans scanSource reads in
    // every source the ignores list above does not drop, so a
    // directive spelled inside a string (the bundle banner
    // build-assets writes) is not one.
    const directives = [];
    const linted = walk('.', (f) => /\.(js|mjs)$/.test(f) &&
      !f.startsWith('public/assets/dist/') &&
      !(f.startsWith('public/scramjet/') && f !== 'public/scramjet/sw.js'));
    for (const file of linted) {
      const text = read(file);
      for (const [from, to] of scanSource(text).comments) {
        const comment = text.slice(from, to)
          .replace(/^\/\*|^\/\//, '').replace(/\*\/$/, '')
          .split('\n').map((line) => line.replace(/^\s*\*\s?/, ''))
          .join('\n').trim();
        if (/^(?:eslint-(?:disable|enable|env)\b|eslint\s+[\w@/.-]+\s*:|globals?\b|exported\b)/
            .test(comment)) {
          directives.push(`${file}: ${comment}`);
        }
      }
    }
    assert.deepEqual(directives, [
      'src/server/wisp/server/filter.js: ' +
        'eslint-disable-next-line no-control-regex -- the ASCII range is the point',
      'src/server/wisp/server/net.js: ' +
        'eslint-disable-next-line no-control-regex -- the ASCII range is the point',
      'test/specs/unit/run-report.spec.mjs: ' +
        'eslint-disable-next-line no-control-regex -- matching them is the point',
      'test/support/run-report.mjs: ' +
        'eslint-disable-next-line no-control-regex -- matching them is the point',
    ], 'the only inline lint directives are the four stated ones');
  });

  it('R-SEC-04: both entry points pass no test-only switch and the factory blocks local targets by default', () => {
    // SECURITY.md: the production entry points (index.js and
    // scripts/start-local.mjs) call startServer, which does not
    // accept or pass testOnly, and the options cannot be set from
    // environment variables. All three files are checked, not only
    // index.js: a switch added to start-local or start.js would
    // break the same claim.
    // Judged on the code with comments blanked (scanSource, so a
    // comment marker inside a string does not cut the line) and
    // whitespace left free: reformatting or a comment naming a
    // switch is not a switch being passed. The switch names are
    // read as plainly written text, in a string as in code, so a
    // name built by concatenation or escape (['test' + 'Only'])
    // in start.js's createServer call is not read here.
    // The switch names are read from the factory's destructuring
    // of testOnly, not restated here: a switch added there must
    // stand in SECURITY.md's list (checked below) and in the
    // banned vocabulary at once, or this check would keep
    // guarding yesterday's set while the new switch went
    // unnamed in the claim and unsearched in the entry points.
    const factory = withoutComments(read('src/server/create-server.js'));
    const destructured = factory.match(
      /const \{([\s\S]*?)\} = testOnly;/);
    assert.ok(destructured, 'createServer destructures testOnly');
    // The key side of each entry, in each plain form: name,
    // name: alias, and either carrying a default - reading
    // only the name = default form would let a switch added
    // renamed or without a default stand outside both the
    // SECURITY.md list and the banned vocabulary below.
    const switches = [...destructured[1].matchAll(
      /^\s*([A-Za-z_$][\w$]*)\s*(?::|=|,|$)/gm)].map((m) => m[1]);
    assert.ok(switches.length > 0, 'testOnly switches were read');
    const listed = read('SECURITY.md').match(
      /The `testOnly` options of `createServer` \(([^)]*)\)/);
    assert.ok(listed, 'SECURITY.md lists the testOnly options');
    assert.deepEqual(
      [...listed[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]),
      switches,
      'SECURITY.md lists exactly the testOnly switches ' +
      'createServer destructures');
    const banned = new RegExp(['testOnly', ...switches].join('|'));
    // Each entry point names startServer exactly twice - the
    // import and the one call - and that call's argument is the
    // one judged below. Counting only that a call of the right
    // shape stands somewhere would let a second call beside it
    // (startServer({ local: true }) appended to index.js) ask
    // for what the first does not, and a further naming would
    // let an alias (const start = startServer, or a renamed
    // import binding) make that second call under a name this
    // check does not read.
    const entry = withoutComments(read('index.js'));
    assert.doesNotMatch(entry, banned);
    assert.equal((entry.match(/\bstartServer\b/g) || []).length, 2,
      'index.js names startServer only in its import and its one call');
    assert.match(entry,
      /import\s*\{\s*startServer\s*\}\s*from\s*['"]\.\/src\/server\/start\.js['"]/,
      'index.js imports startServer under its own name');
    assert.match(entry, /startServer\(\s*\);/, 'index.js asks for no local mode');
    const startLocal = withoutComments(read('scripts/start-local.mjs'));
    assert.doesNotMatch(startLocal, banned);
    assert.equal((startLocal.match(/\bstartServer\b/g) || []).length, 2,
      'start-local names startServer only in its import and its one call');
    assert.match(startLocal,
      /import\s*\{\s*startServer\s*\}\s*from\s*['"]\.\.\/src\/server\/start\.js['"]/,
      'start-local imports startServer under its own name');
    assert.match(
      startLocal,
      /startServer\(\s*\{\s*local:\s*true\s*\}\s*\);/,
      'start-local asks for local mode and nothing else'
    );
    const start = withoutComments(read('src/server/start.js'));
    assert.doesNotMatch(start, banned);
    assert.match(start, /export function startServer\(\s*\{\s*local\s*=\s*false,?\s*\}\s*=\s*\{\}\s*\)/);
    assert.match(start, /readConfig\(\s*process\.env\s*,\s*\{\s*local,?\s*\}\s*,?\s*\)/);
    // And that one call is start.js's only touch of process.env: a
    // second read there (a single variable picked out directly)
    // would be configuration the README table cannot see, even
    // though CONS-T8 already confines process.env to this file
    // and net.js. The touch is counted as the token itself, in
    // the spellings CONS-T8 reads, so a spaced or bracketed
    // second touch counts here too.
    assert.equal(
      (start.match(/\bprocess\s*(?:\??\.\s*env\b|\[\s*['"]env['"]\s*\])/g)
        || []).length,
      1,
      'start.js touches process.env only in the readConfig(process.env, { local }) call'
    );
    assert.match(factory, /allowLocalTargets\s*=\s*false/);
    assert.match(factory, /local\s*=\s*false/, 'local mode is off unless the entry point asks for it');
    // The test switch and local mode reach the gateway separately:
    // local mode must not be folded into allowLocalTargets, or it
    // would open every class to every connection instead of only
    // to the person on this machine.
    assert.match(factory, /allowLocalTargets\s*,\s*localMode:\s*local\s*,/);
    assert.doesNotMatch(factory, /allowLocalTargets\s*:\s*allowLocalTargets\s*\|\|\s*local/);
    // The SSRF guard defaults on per connection: the gateway decides
    // the destination classes per connection (the factory's
    // allowance opens every class; otherwise the operator's
    // per-class settings, plus loopback and this host's own
    // addresses for the person on this machine - never the private
    // network around it), and the Wisp connection defaults its
    // allowance to false.
    const gateway = withoutComments(read('src/server/wisp-gateway.js'));
    assert.match(gateway, /allowLocalTargets\s*=\s*false/);
    assert.match(gateway, /localMode\s*=\s*false/);
    assert.match(gateway, /destinationPolicy:\s*destinationPolicyFor\(\s*req\s*,\s*sameSite\s*\)/);
    assert.match(gateway, /private:\s*Boolean\(\s*access\.private\s*\)\s*,/);
    assert.match(gateway, /const localGrant = sameSite && isLocalUser\(req, trustedProxy\);/);
    assert.match(gateway, /loopback:\s*Boolean\(\s*access\.loopback\s*\)\s*\|\|\s*localGrant\s*,/);
    assert.match(gateway, /ownAddress:\s*Boolean\(\s*access\.loopback\s*\)\s*\|\|\s*localGrant\s*,/);
    assert.doesNotMatch(gateway, /allowPrivateIps|allowLoopbackIps/);
    const connection = withoutComments(read('src/server/wisp/server/connection.js'));
    assert.match(connection, /allowLocalTargets\s*=\s*false/);
    assert.doesNotMatch(connection, /allowPrivateIps|allowLoopbackIps/);
  });

  it('R-SEC-05: every editable free-text field disables spellcheck and autocomplete', () => {
    // With Chrome's enhanced spellcheck on, the text of an editable
    // field without spellcheck="false" is sent to the browser
    // vendor's server as it is typed - for the address bar, the New
    // Tab search and their kin that is the search or the real
    // address, leaving the machine outside the proxy. So every
    // editable free-text input (text, search, email, url, tel
    // and password) and textarea in Yoroxy's own UI
    // states spellcheck="false" and autocomplete="off". Fields the
    // user cannot type into are not judged: radio, checkbox, file,
    // number and hidden inputs, and readonly text fields (the share
    // link and the unreadable-value fallbacks, whose text is set by
    // the page for copying, never typed).
    // Tag and attribute names, and the type / spellcheck /
    // autocomplete values, are read case-insensitively, as HTML
    // reads them: an <INPUT TYPE="TEXT"> is the same field as
    // <input type="text">, and judging only the lowercase spelling
    // would let the uppercase one carry typed text unchecked.
    // A contenteditable element is editable free text in a form
    // this check does not judge (any element can carry it, and
    // autocomplete does not apply to it), so its appearance in
    // Yoroxy's own UI is refused rather than passed unseen.
    // Judged on the source with comments blanked (scanSource,
    // as the other guards judge), so the word in a comment is
    // not an element; in a string it still counts, as the
    // setAttribute spelling of the attribute - that is the
    // cost of not parsing for it, and it fails loudly.
    const violations = [];
    let judged = 0;
    const lower = (value) =>
      (typeof value === 'string' ? value.toLowerCase() : value);
    // Only a known non-text input type is not judged. HTML's
    // invalid-value default for type is the text state, so an
    // empty, misspelled or otherwise unknown type value
    // (type="bogus", type="text ") is a free-text field the
    // browser spellchecks and autofills like type="text", and
    // is judged as one; the same judge reads the HTML pages
    // and the JS creations below.
    const notFreeText = ['hidden', 'date', 'month', 'week', 'time',
      'datetime-local', 'number', 'range', 'color', 'checkbox',
      'radio', 'file', 'submit', 'image', 'reset', 'button'];
    const judge = (at, type, readonly, spellcheck, autocomplete) => {
      type = lower(type);
      if (readonly || notFreeText.includes(type)) return;
      const kind = ['search', 'email', 'url', 'tel', 'password',
        'textarea'].includes(type) ? type : 'text';
      judged += 1;
      if (lower(spellcheck) !== 'false' && spellcheck !== false) {
        violations.push(`${at}: ${kind} field without spellcheck="false"`);
      }
      if (lower(autocomplete) !== 'off') {
        violations.push(`${at}: ${kind} field without autocomplete="off"`);
      }
    };
    const refuseContenteditable = (file, text) => {
      if (/\bcontenteditable\b/i.test(scanSource(text).code)) {
        violations.push(
          `${file}: contenteditable is not used in Yoroxy's own UI; ` +
          'an editable element in that form is not judged here');
      }
    };

    // The HTML pages, judged on the tags as written. Attributes are
    // read in the double-quoted or bare form the pages use; any
    // other spelling left in a tag is refused as unreadable rather
    // than passed unseen.
    for (const file of walk('public', (f) => f.endsWith('.html'))) {
      const text = read(file);
      refuseContenteditable(file, text);
      for (const m of text.matchAll(/<(input|textarea)\b([^>]*)>/gi)) {
        const tag = m[1].toLowerCase();
        const at = `${file}: <${tag}${m[2].trim() ? ' ' + m[2].trim().split(/\s+/)[0] : ''} ...>`;
        const attrs = {};
        const rest = m[2].replace(
          /([a-zA-Z][a-zA-Z0-9-]*)(?:="([^"]*)")?/g,
          (_whole, name, value) => {
            // A duplicated attribute is refused, as the build
            // refuses one on script/link: HTML keeps the first
            // spelling and drops the rest, so reading the last
            // would judge a value the browser never uses -
            // autocomplete="on" autocomplete="off" would pass
            // here while the field autofills.
            const key = name.toLowerCase();
            if (key in attrs) {
              violations.push(`${at}: duplicated attribute ${key}`);
            }
            attrs[key] = value ?? '';
            return '';
          }
        );
        if (rest.replace('/', '').trim()) {
          violations.push(`${at}: attributes this check cannot read: ${rest.trim()}`);
          continue;
        }
        judge(at, attrs.type ?? (tag === 'textarea' ? 'textarea' : 'text'),
          'readonly' in attrs, attrs.spellcheck, attrs.autocomplete);
      }
    }

    // The browser scripts, judged on the parsed creations:
    // el('input', ...) and its kin elWithAttrs / elWithId (the
    // three element helpers, one contract each) /
    // createElement('input') / createElementNS(ns, 'input')
    // and the textarea forms, with the type, spellcheck,
    // autocomplete and readonly
    // taken from the attribute object when one is passed and from
    // the assignments and setAttribute calls on the variable the
    // field is kept in. A creation this reader cannot follow - a
    // computed tag outside the el helpers, a spread attribute
    // object, a second field kept in a variable name already used
    // for one in the same file, a field built from an HTML string -
    // is refused rather than passed unseen.
    const linter = new Linter();
    let currentFile = null;
    const config = {
      languageOptions: { ecmaVersion: 'latest', sourceType: 'script' },
      plugins: {
        yoroxy: {
          rules: {
            'text-fields': {
              create() {
                const creations = [];
                const assignments = new Map();
                const functionStack = [];
                const note = (name, key, value, at) => {
                  if (!assignments.has(name)) assignments.set(name, []);
                  assignments.get(name).push([key, value, at]);
                };
                const literal = (node) =>
                  node && node.type === 'Literal' ? node.value : undefined;
                // A member name as written, dot or bracketed
                // literal (field['setAttribute'](...) is the
                // same call): the identifier's name, else the
                // literal's value.
                const memberNameOf = (member) =>
                  member.property.name ?? literal(member.property);
                // A judged setting on a receiver that is not
                // the variable a judged field is kept in - an
                // alias, a member receiver, a field handed in
                // as a parameter - cannot be reconciled with
                // the creation it may undo, so it is refused
                // whole, as a removeAttribute of a judged name
                // is on any receiver. The type key is judged
                // by its value alone there: type is a data
                // property on the message objects beside the
                // fields (msg.type = 'ui:toast', btn.type =
                // 'button' on a button this check does not
                // judge), so only a free-text type value
                // standing there is refused.
                const freeTextTypes = ['text', 'search',
                  'email', 'url', 'tel', 'password'];
                const straySetting = (at, key, value) => {
                  if (key !== 'type' ||
                      freeTextTypes.includes(lower(value))) {
                    violations.push(
                      `${at}: ${key} set on a receiver that is not ` +
                      'the variable a judged field is kept in');
                  }
                };
                // A descriptor's stated value, a directly
                // spread object literal read the same way; a
                // getter or a non-literal value is not read,
                // as a non-literal type assignment is not
                // (header comment).
                const descriptorValue = (object) => {
                  if (object?.type !== 'ObjectExpression') {
                    return undefined;
                  }
                  for (const prop of object.properties) {
                    if (prop.type === 'SpreadElement') {
                      const spread = descriptorValue(prop.argument);
                      if (spread !== undefined) return spread;
                      continue;
                    }
                    if (lower(prop.key.name ??
                        literal(prop.key)) === 'value') {
                      return literal(prop.value);
                    }
                  }
                  return undefined;
                };
                // The judged keys an object literal carries, a
                // directly spread object literal read the same
                // way, spread inside spread likewise; a spread
                // of anything else is not read, as a variable
                // source object is not (header comment). The
                // type key is judged by its value alone, as a
                // stray type setting is above: only a
                // free-text type value is a judged key, so an
                // ordinary { type: 'button' } or
                // { type: 'ui:toast' } stands. In a
                // defineProperties object each property's
                // value is a descriptor, so the type value
                // judged there is the descriptor's.
                const judgedKeysOf = (object, descriptors = false) => {
                  const keys = [];
                  for (const prop of object.properties) {
                    if (prop.type === 'SpreadElement') {
                      if (prop.argument.type === 'ObjectExpression') {
                        keys.push(...judgedKeysOf(
                          prop.argument, descriptors));
                      }
                      continue;
                    }
                    const key = lower(
                      prop.key.name ?? literal(prop.key));
                    if (['spellcheck', 'autocomplete', 'readonly']
                      .includes(key)) {
                      keys.push(key);
                    } else if (key === 'type' &&
                        freeTextTypes.includes(lower(descriptors
                          ? descriptorValue(prop.value)
                          : literal(prop.value)))) {
                      keys.push(key);
                    }
                  }
                  return keys;
                };
                return {
                  FunctionDeclaration(node) { functionStack.push(node.id?.name); },
                  'FunctionDeclaration:exit'() { functionStack.pop(); },
                  FunctionExpression() { functionStack.push(null); },
                  'FunctionExpression:exit'() { functionStack.pop(); },
                  ArrowFunctionExpression() { functionStack.push(null); },
                  'ArrowFunctionExpression:exit'() { functionStack.pop(); },
                  Literal(node) {
                    if (typeof node.value === 'string' &&
                        /<(input|textarea)\b/i.test(node.value)) {
                      violations.push(
                        `${currentFile}:${node.loc.start.line}: field built from an HTML string`);
                    }
                  },
                  TemplateLiteral(node) {
                    if (node.quasis.some((q) => /<(input|textarea)\b/i.test(q.value.raw))) {
                      violations.push(
                        `${currentFile}:${node.loc.start.line}: field built from an HTML string`);
                    }
                  },
                  CallExpression(node) {
                    const callee = node.callee;
                    const at = `${currentFile}:${node.loc.start.line}`;
                    // Setting a judged attribute through
                    // Object.assign, Object.defineProperty /
                    // defineProperties, or Reflect.set undoes
                    // the creation this check judged without
                    // naming the attribute in an assignment or
                    // setAttribute call either reader above
                    // sees, on whatever receiver it stands; the
                    // judged key is refused whole rather than
                    // reconciled with the creation, as a
                    // removeAttribute of a judged name is
                    // below. The type key is judged there by
                    // its value alone, as a stray type setting
                    // is above - a free-text type value, a
                    // descriptor's value included, and no other
                    // type value. No current call carries one.
                    if (callee.type === 'MemberExpression' &&
                        callee.object.type === 'Identifier' &&
                        ((callee.object.name === 'Object' &&
                          ['assign', 'defineProperty',
                            'defineProperties']
                            .includes(memberNameOf(callee))) ||
                         (callee.object.name === 'Reflect' &&
                          memberNameOf(callee) === 'set'))) {
                      const method = memberNameOf(callee);
                      const sources = method === 'assign'
                        ? node.arguments.slice(1)
                        : method === 'defineProperties'
                          ? [node.arguments[1]]
                          : [];
                      const keys = sources.flatMap((arg) =>
                        arg?.type === 'ObjectExpression'
                          ? judgedKeysOf(arg,
                            method === 'defineProperties') : []);
                      if (sources.length === 0) {
                        const key = lower(
                          literal(node.arguments[1]));
                        const value = method === 'set'
                          ? literal(node.arguments[2])
                          : descriptorValue(node.arguments[2]);
                        if (['spellcheck', 'autocomplete',
                          'readonly'].includes(key) ||
                            (key === 'type' &&
                              freeTextTypes.includes(lower(value)))) {
                          keys.push(key);
                        }
                      }
                      for (const key of keys) {
                        violations.push(
                          `${at}: ${key} set through ` +
                          `${callee.object.name}.${method} ` +
                          'undoes a judged field attribute');
                      }
                      return;
                    }
                    // Removing one of the judged attributes after
                    // creation - removeAttribute('readonly') on a
                    // field created readonly, spellcheck or
                    // autocomplete taken off, type removed back
                    // to the text state - undoes the creation
                    // this check judged, on whatever receiver
                    // the call stands; the literal name is
                    // refused whole rather than reconciled with
                    // the creation, as a conflicting assignment
                    // is below. No current call names one.
                    if (callee.type === 'MemberExpression' &&
                        ['removeAttribute', 'toggleAttribute']
                          .includes(memberNameOf(callee))) {
                      const key = lower(literal(node.arguments[0]));
                      if (['type', 'spellcheck', 'autocomplete', 'readonly'].includes(key)) {
                        violations.push(
                          `${at}: ${memberNameOf(callee)}('${key}') undoes a judged field attribute`);
                      }
                      return;
                    }
                    // setAttribute('readonly', ...) and kin on a kept
                    // field; the attribute name is read lowercased,
                    // as setAttribute itself lowercases it in an
                    // HTML document. On any other receiver - an
                    // alias the exit check below cannot tie to a
                    // creation, a member receiver it cannot name
                    // at all - the setting is stray (above).
                    if (callee.type === 'MemberExpression' &&
                        memberNameOf(callee) === 'setAttribute') {
                      const key = lower(literal(node.arguments[0]));
                      if (['type', 'spellcheck', 'autocomplete', 'readonly'].includes(key)) {
                        const value = literal(node.arguments[1]) ?? '';
                        if (callee.object.type === 'Identifier') {
                          note(callee.object.name, key, value, at);
                        } else {
                          straySetting(at, key, value);
                        }
                      }
                      return;
                    }
                    const isEl = callee.type === 'Identifier' &&
                      ['el', 'elWithAttrs', 'elWithId'].includes(callee.name);
                    const isCreate = callee.type === 'MemberExpression' &&
                      memberNameOf(callee) === 'createElement';
                    const isCreateNS = callee.type === 'MemberExpression' &&
                      memberNameOf(callee) === 'createElementNS';
                    if (!isEl && !isCreate && !isCreateNS) return;
                    // createElement lowercases the tag name in an
                    // HTML document, so 'INPUT' creates the same
                    // field as 'input' and is judged as one.
                    // createElementNS takes the tag as its second
                    // argument; an input/textarea tag there is
                    // judged the same whatever namespace is named
                    // (the XHTML namespace creates the same field,
                    // and this reader does not resolve which
                    // namespace a literal names), and any other
                    // literal tag (an SVG element and its kin)
                    // is not a field. A computed tag there could
                    // be a field this reader cannot see, so it is
                    // refused like a computed createElement tag.
                    const tagArg = isCreateNS
                      ? node.arguments[1] : node.arguments[0];
                    const tag = lower(literal(tagArg));
                    if (tag === undefined) {
                      // The el helpers pass their own tag parameter
                      // through; that one computed tag is the
                      // helpers', and every call to them is judged
                      // at its own site above.
                      const helperPassThrough = isCreate &&
                        ['el', 'elWithAttrs', 'elWithId']
                          .includes(functionStack.at(-1)) &&
                        node.arguments[0]?.name === 'tag';
                      if (!helperPassThrough) {
                        violations.push(`${at}: field created with a computed tag`);
                      }
                      return;
                    }
                    if (tag !== 'input' && tag !== 'textarea') return;
                    const parent = node.parent;
                    const name = parent?.type === 'VariableDeclarator' &&
                      parent.id.type === 'Identifier' ? parent.id.name : null;
                    const props = {};
                    // createElementNS carries no attribute
                    // object; its field is judged on the
                    // assignments and setAttribute calls alone.
                    const attrsArg = isCreateNS ? null : node.arguments[1];
                    if (attrsArg?.type === 'ObjectExpression') {
                      for (const prop of attrsArg.properties) {
                        if (prop.type !== 'Property') {
                          violations.push(`${at}: spread attribute object`);
                          continue;
                        }
                        // The attribute object reaches
                        // setAttribute, which lowercases the name.
                        props[lower(prop.key.name ?? prop.key.value)] =
                          literal(prop.value);
                      }
                    }
                    creations.push({ at, tag, name, props });
                  },
                  AssignmentExpression(node) {
                    const left = node.left;
                    if (left.type !== 'MemberExpression') return;
                    const key = left.property.name ?? left.property.value;
                    if (!['type', 'spellcheck', 'autocomplete', 'readOnly'].includes(key)) return;
                    const at = `${currentFile}:${node.loc.start.line}`;
                    const judged = key === 'readOnly' ? 'readonly' : key;
                    if (left.object.type === 'Identifier') {
                      note(left.object.name, judged,
                        literal(node.right), at);
                    } else {
                      straySetting(at, judged, literal(node.right));
                    }
                  },
                  'Program:exit'() {
                    // Settings noted under a name no judged
                    // field is kept in stand on an alias or a
                    // handed-in field this reader cannot tie
                    // to a creation: stray, as a member
                    // receiver's setting is above.
                    const kept = new Set(creations
                      .map((field) => field.name).filter(Boolean));
                    for (const [name, settings] of assignments) {
                      if (kept.has(name)) continue;
                      for (const [key, value, at] of settings) {
                        straySetting(at, key, value);
                      }
                    }
                    const seen = new Set();
                    for (const field of creations) {
                      const values = { ...field.props };
                      if (field.name) {
                        if (seen.has(field.name)) {
                          violations.push(
                            `${field.at}: second field kept in '${field.name}'`);
                        }
                        seen.add(field.name);
                        for (const [key, value] of assignments.get(field.name) ?? []) {
                          // A later assignment that re-enables what
                          // an earlier one disabled, or changes the
                          // type, is not this reader's to reconcile.
                          if (key in values && values[key] !== value &&
                              !(key === 'spellcheck' &&
                                [values[key], value].every(
                                  (v) => v === 'false' || v === false))) {
                            violations.push(
                              `${field.at}: conflicting ${key} values for '${field.name}'`);
                          }
                          values[key] = value;
                        }
                      }
                      judge(field.at,
                        values.type ?? (field.tag === 'textarea' ? 'textarea' : 'text'),
                        values.readonly === true || values.readonly === '',
                        values.spellcheck, values.autocomplete);
                    }
                  },
                };
              },
            },
          },
        },
      },
      rules: { 'yoroxy/text-fields': 'error' },
    };
    // Only a file naming input or textarea, a creation call
    // whose tag this reader judges (createElement and
    // createElementNS, the el helpers), a remove/toggle
    // attribute call that could undo a judged attribute on a
    // field handed to it, a judged attribute's own name
    // (spellcheck, autocomplete, readOnly - set on an alias
    // or member receiver, the setting names the attribute
    // even where the file names no field), a setAttribute
    // call (whose judged name is its argument), an
    // Object.assign / defineProperty / defineProperties or
    // Reflect.set call (whose judged key or free-text type
    // value stands in its arguments, naming no judged
    // attribute the spellings above catch), or a
    // free-text type assignment, can carry one in a form the
    // rule above reads - a computed tag names neither input
    // nor textarea, so the creation calls are named here too
    // - so only those are parsed: parsing every browser
    // script cost most of this check's time and judged
    // nothing in the files naming none of them.
    // scramjet-patch.js is excluded outright: it runs in the
    // proxied page's realm, not Yoroxy's own UI, and the one
    // field it creates is a hidden submitter input the user
    // never types into.
    for (const file of walk('public/assets/js', (f) => f.endsWith('.js'))) {
      if (file === 'public/assets/js/container/scramjet-patch.js') continue;
      const text = read(file);
      refuseContenteditable(file, text);
      if (!/input|textarea|spellcheck|autocomplete|readOnly/i.test(text) &&
          !/createElement|\bel(?:WithAttrs|WithId)?\s*\(|(?:remove|toggle|set)Attribute/.test(text) &&
          !/\bObject\s*(?:\.\s*(?:assign|definePropert(?:y|ies))\b|\[\s*['"](?:assign|definePropert(?:y|ies))['"]\s*\])|\bReflect\s*(?:\.\s*set\b|\[\s*['"]set['"]\s*\])/.test(text) &&
          !/(?:\.type|\[\s*['"]type['"]\s*\])\s*=\s*['"](?:text|search|email|url|tel|password)['"]/i.test(text)) continue;
      currentFile = file;
      const messages = linter.verify(text, config, { filename: file });
      for (const message of messages) {
        if (message.fatal) {
          violations.push(`${file}:${message.line}: does not parse: ${message.message}`);
        }
      }
    }
    assert.ok(judged > 0, 'free-text fields found');
    assert.deepEqual(violations, [],
      'every editable free-text field carries spellcheck="false" and autocomplete="off"');
  });

  it('R-STR-04: no spec declares a skipped, only, todo, or expectFailure test or suite, none declares its own timeout, and none is declared conditionally', () => {
    // The plainly spelled forms are refused, read from the AST
    // (specDeclarations above): the dot and bracket forms on a
    // declaration name or any receiver, parenthesised or
    // optional-chained or through a .call/.apply, and the
    // options form - refusing only the dot form would leave
    // the others as a way to shrink the run. A declaration in
    // a conditional branch (header comment) shrinks it the
    // same way and is refused with them; a for-of/for-in loop
    // over a stated list registering one test per entry
    // stands, so an
    // emptied list, an early return, and a conditionally
    // called registering helper are the stated residuals.
    // A local alias (const t = it; t.skip(...)) and a name built
    // by concatenation (it['on' + 'ly'](...)) are not read
    // here; an options argument held in a variable, spread
    // from one, or keyed by a computed name is refused below
    // instead of passing unseen. The full run
    // (run-all) fails on any skipped, todo, or expectFailure
    // test however it was declared, because the mark stands on
    // the pass event the tally reads, so none of them can
    // shrink that run - only a test:node-only run, which has
    // no tally and relies on this reader alone, would pass one
    // unseen. An only, plainly spelled or not, is inert while
    // no runner passes --test-only (header comment); refusing
    // the plain form keeps it from shrinking a run if one ever
    // does. That is the stated cost of not following aliases
    // or concatenated names in this reader.
    const violations = [];
    const declarationNames = ['it', 'test', 'describe', 'suite'];
    // The node:test exports that declare a test which does not
    // run as written - skip, only, and todo declare it skipped,
    // focused, or unimplemented, and expectFailure counts its
    // failure as a pass in node:test itself (the run-all tally
    // counts that marked pass as a failure; a test:node-only
    // run has no tally, header comment). Binding any of them,
    // under its own name or another, is refused at the import
    // or re-export: a bare skip(...) call alone is not, so a
    // local function of that name stands.
    const bannedExports = ['skip', 'only', 'todo', 'expectFailure'];
    // Every *.mjs file under test/ is scanned whole: a
    // declaration in a support helper runs in every spec
    // importing it, and one in a fixture or run-all.mjs
    // stands where no spec reading enumerated it before,
    // so each is judged like a spec's own. A *.js file
    // under test/ is refused by R-STR-06, so no helper
    // stands outside this reading by its extension.
    for (const file of walk('test', (f) => f.endsWith('.mjs'))) {
      const { calls, bindings, dynamicNodeTest } =
        specDeclarations(file);
      const refuse = (spelling) => violations.push(`${file}: ${spelling}`);
      // The readers here and in R-STR-05 judge declarations by
      // the names it/test/describe/suite as written, so a
      // node:test import binding a declaration function to
      // another name makes its declarations invisible to both,
      // and one binding another export to one of those names
      // makes a non-declaration read as one. Such an import is
      // refused rather than followed: no spec needs the alias,
      // and following it means growing both readers into
      // alias-aware parsers. An alias among the declaration
      // names themselves, or of another export to another name
      // (before as setup), changes nothing either reader
      // judges; a banned export above is refused under any
      // name it binds. A default import binds the test
      // function, so it is judged by the name it binds, and a
      // namespace import binds every declaration function
      // under its name (nt.it(...)), which neither reader
      // reads. A re-export (export { expectFailure } from
      // 'node:test' in a support helper, imported onward
      // under any name) is judged by the same clause reading:
      // the name it hands on is the name a spec then binds
      // unseen, and export * hands on every name there is.
      for (const binding of bindings) {
        if (binding.imported === null ||
            bannedExports.includes(binding.imported) ||
            (declarationNames.includes(binding.imported) ||
              binding.imported === 'default') !==
              declarationNames.includes(binding.local)) {
          refuse(`node:test ${binding.verb} binds ${binding.label}`);
        }
      }
      // A dynamic import binds whatever the destructuring or
      // member access after it names (const { skip } = await
      // import('node:test')), none of which the clause
      // reading above sees, so the dynamic import of
      // node:test itself is refused in a spec or helper; no
      // spec needs one, the static import standing above.
      if (dynamicNodeTest) refuse("import('node:test')");
      for (const call of calls) {
        if (call.form === 'member' &&
            ['skip', 'only', 'todo', 'runOnly', 'expectFailure',
              'suite'].includes(call.name)) {
          // The subtest forms shrink the run the same way
          // from inside a test: the context's own skip/todo
          // (t.skip(), t.todo()), its runOnly, and the
          // subtest declaration's variants (t.test.skip(...)).
          // The chained suite and expectFailure declarations
          // (test.suite(...), it.expectFailure(...)) stand
          // here too: a suite declared through a chain is
          // refused rather than read, the plain suite(...)
          // import being the stated form, and an
          // expectFailure declaration counts its failure as a
          // pass however it is reached. The receiver's name
          // is the test's own choice, so the member name
          // plainly spelled on any receiver is what is
          // refused - no spec calls a skip, only, todo,
          // runOnly, expectFailure, or suite member for
          // anything else, and one appearing fails here until
          // it is stated.
          refuse(`${call.receiver}.${call.name}(...)`);
        }
        // The options form: an object literal argument
        // carrying a skip, only, todo, expectFailure, or
        // timeout key (quoted or not, computed from a literal
        // or not, shorthand, method, getter, or valued -
        // { skip: false } is refused with the rest, as a form
        // this suite does not use), standing after a title or
        // first, on a declaration or on a subtest declaration
        // (t.test(title, { skip: true }, ...)). A timeout on
        // a before/after hook (before(fn, { timeout: ... }))
        // overrides the runner's bound the same way and is
        // refused with them; the other keys mean nothing in
        // a hook's options and are not judged there. A
        // directly spread object literal
        // ({ ...{ skip: true } }) carries its keys into the
        // options, so its top level is read the same way. An
        // options argument this reader cannot see into - the
        // object held in a variable, a spread of anything but
        // an object literal, a computed key - is refused
        // whole below: a skip, todo, or timeout standing
        // there would shrink a test:node-only run unseen, and
        // no spec passes one. A declaration handed a title
        // and no callback is node:test's todo form and is
        // refused with them.
        const judgedKeys = declarationNames.includes(call.name)
          ? call.optionsKeys
          : ['before', 'after', 'beforeEach', 'afterEach']
              .includes(call.name) && call.form === 'plain'
            ? call.optionsKeys.filter((key) => key === 'timeout')
            : [];
        for (const key of judgedKeys) {
          refuse(call.form === 'plain'
            ? `${call.name}(..., { ${key}: ... }, ...)`
            : `${call.receiver}.${call.name}(..., ` +
              `{ ${key}: ... }, ...)`);
        }
        // The unreadable options form (comment above): judged
        // on a declaration (plain, or a subtest declaration
        // under a literal title) and on a hook, whose second
        // argument is its options where one stands. A second
        // argument that is neither an object literal nor the
        // inline callback stands in the options place the
        // same way.
        const hook = ['before', 'after', 'beforeEach', 'afterEach']
          .includes(call.name) && call.form === 'plain';
        const declaration =
          [...declarationNames, 'expectFailure'].includes(call.name) &&
          (call.form === 'plain' || call.title !== null);
        if (declaration || hook) {
          const second = call.args[1];
          const variableOptions = second !== undefined &&
            !['ObjectExpression', 'ArrowFunctionExpression',
              'FunctionExpression'].includes(second.type) &&
            (hook || call.title !== null || call.args.length >= 3);
          if (call.optionsUnreadable || variableOptions) {
            refuse(`${call.name}(...) with options this reader ` +
              'cannot see into');
          }
          if (declaration && call.title !== null &&
              call.args.length === 1) {
            refuse(`${call.name}('${call.title}') declared with ` +
              'no callback');
          }
        }
        // A declaration in a conditional branch registers
        // only when the branch is taken. The plain names are
        // judged as written, as everywhere in this reader; a
        // member declaration counts only under a literal
        // title, as in R-STR-05, so a regular expression's
        // .test(value) in a branch is not one.
        if (call.conditional &&
            [...declarationNames, 'expectFailure']
              .includes(call.name) &&
            (call.form === 'plain' || call.title !== null)) {
          refuse(call.form === 'plain'
            ? `${call.name}(...) declared conditionally`
            : `${call.receiver}.${call.name}(...) ` +
              'declared conditionally');
        }
      }
    }
    assert.deepEqual(violations, [],
      'no skipped, only, todo, or expectFailure test or suite, ' +
      'no declared timeout, no conditionally declared test or ' +
      'suite, no options this reader cannot see into, no ' +
      'declaration with a title and no callback, and no aliased ' +
      'or banned node:test import or re-export and no dynamic ' +
      'node:test import, stands in the specs');
  });

  it('R-STR-05: a test ID has one owning file and a failure-artifact name one call', () => {
    // Titles are read as written from the AST
    // (specDeclarations above), a parenthesised declaration
    // and a .call/.apply on one included: every test title in
    // the suite opens with its ID (or a combined pair) and a
    // colon, and a title in no such form is refused rather
    // than passed unseen, since it would escape the
    // uniqueness check. A receiver chain ending in
    // it/test/suite/expectFailure (test.it('ID: ...'),
    // test['it']('ID: ...')) declares a test the same way, so
    // its literal title is read too, as is a plain suite or
    // expectFailure title; a chained call with a non-literal
    // argument is not refused as a title - a regular
    // expression's .test(value) stands in that form throughout
    // the specs - so a chained declaration under a variable
    // title escapes this reader, where the plain form is
    // refused below. A spec file declaring no title at all -
    // emptied of its tests - is refused on the same reading,
    // instead of passing a test:node run green while declaring
    // nothing. A withFailureArtifacts name is read where it
    // stands as a string literal, at the call or in a loop
    // entry's or helper argument's failureArtifact property;
    // a name built at the call - a template or concatenation
    // expanding a loop value - is refused, since its
    // expansion could land on a literal name standing
    // elsewhere and no reading of the template as written
    // would see the collision. A name handed in as a plain
    // identifier or read off an entry's failureArtifact
    // property is claimed where its literal stands; an
    // identifier bound to a built name in the same file is
    // not followed, as an alias is not, so a collision
    // through one of those is not caught here.
    const plainOwners = new Map();
    const combinedClaims = new Map();
    const splitByFile = {};
    const artifactNames = new Map();
    const violations = [];
    const claim = (map, id, file) => {
      if (!map.has(id)) map.set(id, new Set());
      map.get(id).add(file);
    };
    // Every *.mjs file under test/ is scanned whole, as in
    // R-STR-04: a title standing in a support helper, a
    // fixture or run-all.mjs is claimed like a spec's own.
    const claimArtifact = (name, file) => {
      const slugName = slug(name);
      if (artifactNames.has(slugName)) {
        violations.push(
          `failure-artifact name '${name}' in ${file} lands on ` +
          `the artifacts of ${artifactNames.get(slugName)}`);
      } else {
        artifactNames.set(slugName, file);
      }
    };
    for (const file of walk('test', (f) => f.endsWith('.mjs'))) {
      const { calls, failureArtifacts } = specDeclarations(file);
      for (const name of failureArtifacts) {
        if (name === null) {
          violations.push(
            `${file}: failureArtifact value is not a string literal`);
        } else {
          claimArtifact(name, file);
        }
      }
      let titles = 0;
      // The exact titles this file declares: a second test
      // under the identical title is refused (header
      // comment), and the plain IDs this file declares more
      // than once are collected for the split pin below. A
      // template title is read with its interpolations as
      // placeholders (specDeclarations), so two declarations
      // of one template are the identical title here even
      // where the values they close over would differ.
      const seenTitles = new Set();
      const plainCounts = new Map();
      const noteTitle = (title) => {
        titles += 1;
        if (seenTitles.has(title)) {
          violations.push(
            `${file}: title declared twice: ${title}`);
        }
        seenTitles.add(title);
        const parts = title.split(':', 1)[0].split(' / ');
        if (!parts.every((part) =>
          /^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/.test(part))) {
          violations.push(`${file}: title carries no test ID: ${title}`);
          return;
        }
        // Plain and combined claims are collected apart and
        // judged after the scan (below): which of them owns
        // an ID depends on both.
        for (const id of parts) {
          claim(parts.length > 1 ? combinedClaims : plainOwners, id, file);
        }
        if (parts.length === 1) {
          plainCounts.set(parts[0], (plainCounts.get(parts[0]) ?? 0) + 1);
        }
      };
      // A describe title is a group label and is not read
      // as a test title; one opening in ID form is refused,
      // plain or chained, so an ID cannot stand claimed in a
      // title this reader does not register. A label merely
      // naming an ID later ('security: messages (SEC-T11)')
      // claims nothing.
      const noteDescribe = (title) => {
        const head = title.split(':', 1)[0];
        if (head.split(' / ').every((part) =>
          /^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/.test(part))) {
          violations.push(
            `${file}: describe title opens with a test ID: ${title}`);
        }
      };
      for (const call of calls) {
        if (call.form === 'plain' &&
            ['it', 'test', 'describe', 'suite',
              'expectFailure'].includes(call.name)) {
          // A non-literal title escapes the ID reading
          // entirely, so it is refused rather than passed
          // unseen, as a title in no ID form is.
          if (call.title === null) {
            violations.push(
              `${file}: ${call.name} title is not a string literal`);
          } else if (call.name === 'describe') {
            noteDescribe(call.title);
          } else {
            noteTitle(call.title);
          }
        } else if (call.form === 'member' &&
            call.title !== null) {
          if (call.name === 'describe') {
            noteDescribe(call.title);
          } else if (['it', 'test', 'suite',
            'expectFailure'].includes(call.name)) {
            noteTitle(call.title);
          }
        }
        if (call.form === 'plain' &&
            call.name === 'withFailureArtifacts') {
          if (call.titleExact !== null) {
            claimArtifact(call.titleExact, file);
          } else if (call.firstArgType !== 'Identifier' &&
              !(call.firstArgType === 'MemberExpression' &&
                call.firstArgMember === 'failureArtifact')) {
            violations.push(
              `${file}: withFailureArtifacts name is not a string ` +
              'literal or a handed-in failureArtifact name');
          }
        }
      }
      const split = [...plainCounts]
        .filter(([, count]) => count > 1).map(([id]) => id).sort();
      if (split.length > 0) splitByFile[file] = split;
      // A non-spec module declares no title of its own; one
      // standing there is claimed above like a spec's.
      if (titles === 0 && file.endsWith('.spec.mjs')) {
        violations.push(`${file}: declares no test title`);
      }
    }
    // Ownership, judged on the collected claims: a plain title
    // owns its ID, so plain titles in two files fail. A
    // combined title registers each ID it names - the eight
    // combined titles standing today name IDs no plain title
    // owns (their file owns those), one beside a plain title
    // of its own file, and SEC-T10, whose plain owner stands
    // in another file and which the combined title therefore
    // claims coverage of, not ownership. So combined titles
    // in two files claiming one ID fail whether or not a plain
    // owner stands elsewhere: two coverage claims, or two
    // would-be owners, are one name claimed twice either way.
    for (const [id, files] of plainOwners) {
      if (files.size > 1) {
        violations.push(`${id} is owned by ${[...files].join(' and ')}`);
      }
    }
    for (const [id, files] of combinedClaims) {
      if (files.size > 1) {
        violations.push(
          `${id} is claimed by combined titles in ${[...files].join(' and ')}`);
      }
    }
    assert.ok(plainOwners.size > 0 && combinedClaims.size > 0 &&
      artifactNames.size > 0,
      'test IDs and artifact names were read');
    // The pinned splits (header comment): the requirements
    // standing split over several tests in one file, by file.
    // A split added, removed, or moved updates this pin in the
    // same change, which is the review visibility it exists
    // for; an unpinned second test under a standing ID - a
    // distinct check reusing the ID - fails here.
    assert.deepEqual(splitByFile, {
      'test/specs/favicon-and-title.spec.mjs': ['SEC-T8'],
      'test/specs/security/csp.spec.mjs': ['SEC-T7'],
      'test/specs/security/exposure.spec.mjs': ['SEC-T11', 'SEC-T4'],
      'test/specs/security/sri.spec.mjs': ['SEC-T5'],
      'test/specs/security/ui-isolation.spec.mjs': ['SEC-T10'],
      'test/specs/server/server.spec.mjs': ['SRV-T3', 'SRV-T6'],
      'test/specs/server/static-allowlist.spec.mjs': ['R-SEC-01'],
      'test/specs/unit/tab-registry-traversal.spec.mjs':
        ['R-UNIT-06', 'R-UNIT-07'],
    }, 'the split test IDs are exactly the pinned ones');
    assert.deepEqual(violations, [],
      'every spec file declares a test title, no file declares ' +
      'one title twice, no test ID is owned by two files, and ' +
      'no failure-artifact name is used twice');
  });

  it('R-STR-06: every spec file stands where a runner discovers it', () => {
    // run-all discovers *.spec.mjs recursively under specs/,
    // visual/ and a11y/, and R-STR-04/05 scan the same trees;
    // test:node enumerates recursively under the category
    // directories it names (read from scripts/test-node.mjs,
    // the gate behind the npm command, so a category added
    // or dropped there is judged here). A spec file
    // outside those trees (test/orphan.spec.mjs) or under
    // another extension (test/specs/zzz.spec.js) runs in no
    // run that counts on it and is refused here instead.
    // Any other
    // file under those trees is refused the same way, whatever
    // its name: a non-spec source there (a helper, a fixture)
    // runs in no run, so helpers live in
    // test/support/. The visual
    // baselines are the one stated exception, PNGs only.
    // The generated test/reports/ tree is not judged: walk
    // never enters it (test/support/repo-files.mjs), so a spec
    // file placed there is outside this claim, as the header
    // states; it is run output, not a tree specs stand in.
    const categories = withoutComments(read('scripts/test-node.mjs'))
      .match(/\[([^\]]+)\]\.flatMap\(specFiles\)/);
    assert.ok(categories, 'test:node spec categories were read');
    assert.deepEqual(
      [...categories[1].matchAll(/'([^']+)'/g)].map((m) => m[1]),
      ['server', 'static', 'unit'],
      'the test:node gate enumerates the server, static and unit categories');
    const undiscovered = walk('test', (f) => /\.spec\./.test(f))
      .filter((f) =>
        !/^test\/(specs|visual|a11y)\//.test(f) ||
        !f.endsWith('.spec.mjs'));
    const treeFiles = ['test/specs', 'test/visual', 'test/a11y']
      .flatMap((dir) => walk(dir, () => true));
    const nonSpec = treeFiles
      .filter((f) => !f.endsWith('.spec.mjs') &&
        !/^test\/visual\/baselines\/[^/]+\.png$/.test(f));
    // A dotfile basename (.hidden.spec.mjs) is taken by
    // both runners' walks and hidden from an ordinary
    // listing of the tree; refused whatever its extension,
    // a baseline PNG included, since the hiding is the
    // name's, not the kind's.
    // The executed spec set is the pinned inventory (header
    // comment): discovery alone proves a file standing in
    // these trees runs, not that the set is the one intended,
    // so a spec file deleted or renamed would shrink every
    // run while each check above stayed green. The cost is
    // the CI step pin's: a deliberate addition, deletion or
    // rename updates this list in the same change, which is
    // the review visibility the pin exists for. A single
    // test deleted inside a standing file is not pinned
    // (header comment).
    const specFiles = treeFiles
      .filter((f) => f.endsWith('.spec.mjs')).sort();
    assert.deepEqual(specFiles, [
      'test/a11y/scan.a11y.spec.mjs',
      'test/specs/bookmarks-manager.spec.mjs',
      'test/specs/browser-chrome.spec.mjs',
      'test/specs/controller-prewarm.spec.mjs',
      'test/specs/discord-cta.spec.mjs',
      'test/specs/failure-recovery.spec.mjs',
      'test/specs/favicon-and-title.spec.mjs',
      'test/specs/https-destination.spec.mjs',
      'test/specs/i18n-english-ui.spec.mjs',
      'test/specs/internal-pages.spec.mjs',
      'test/specs/launcher.spec.mjs',
      'test/specs/media.spec.mjs',
      'test/specs/network-boundary.spec.mjs',
      'test/specs/newwindow-forms.spec.mjs',
      'test/specs/newwindow-handle-modes.spec.mjs',
      'test/specs/newwindow-links.spec.mjs',
      'test/specs/newwindow-popup-blocking.spec.mjs',
      'test/specs/newwindow-standalone-fallback.spec.mjs',
      'test/specs/newwindow-window-open.spec.mjs',
      'test/specs/proxy-behaviour-2.spec.mjs',
      'test/specs/proxy-behaviour-3.spec.mjs',
      'test/specs/proxy-behaviour-4.spec.mjs',
      'test/specs/proxy-behaviour-5.spec.mjs',
      'test/specs/proxy-behaviour-6.spec.mjs',
      'test/specs/proxy-behaviour-7.spec.mjs',
      'test/specs/proxy-behaviour.spec.mjs',
      'test/specs/proxy-compat.spec.mjs',
      'test/specs/sandbox-depth.spec.mjs',
      'test/specs/saved-pages.spec.mjs',
      'test/specs/security/constructor-identity.spec.mjs',
      'test/specs/security/csp.spec.mjs',
      'test/specs/security/exposure.spec.mjs',
      'test/specs/security/message-envelope.spec.mjs',
      'test/specs/security/permissions-2.spec.mjs',
      'test/specs/security/permissions-3.spec.mjs',
      'test/specs/security/permissions-4.spec.mjs',
      'test/specs/security/permissions.spec.mjs',
      'test/specs/security/reach-paths.spec.mjs',
      'test/specs/security/sri.spec.mjs',
      'test/specs/security/sw-update-session.spec.mjs',
      'test/specs/security/top-isolation.spec.mjs',
      'test/specs/security/ui-isolation.spec.mjs',
      'test/specs/server/errors-and-logs.spec.mjs',
      'test/specs/server/network-errors.spec.mjs',
      'test/specs/server/operator-config.spec.mjs',
      'test/specs/server/resource-budgets.spec.mjs',
      'test/specs/server/routes.spec.mjs',
      'test/specs/server/server.spec.mjs',
      'test/specs/server/start-local.spec.mjs',
      'test/specs/server/static-allowlist.spec.mjs',
      'test/specs/server/static-http.spec.mjs',
      'test/specs/server/wasm.spec.mjs',
      'test/specs/server/wisp-backpressure.spec.mjs',
      'test/specs/server/wisp-guard.spec.mjs',
      'test/specs/settings-appearance.spec.mjs',
      'test/specs/settings-pages.spec.mjs',
      'test/specs/settings-search-engines.spec.mjs',
      'test/specs/settings-storage-fallback.spec.mjs',
      'test/specs/shell-scrolling-and-toasts.spec.mjs',
      'test/specs/shell-toolbar.spec.mjs',
      'test/specs/shell-ui.spec.mjs',
      'test/specs/static/color-contrast.spec.mjs',
      'test/specs/static/consistency.spec.mjs',
      'test/specs/static/docs-and-structure.spec.mjs',
      'test/specs/static/structure-rules.spec.mjs',
      'test/specs/tab-history-e2e-2.spec.mjs',
      'test/specs/tab-history-e2e-3.spec.mjs',
      'test/specs/tab-history-e2e.spec.mjs',
      'test/specs/tab-model.spec.mjs',
      'test/specs/tabs-context-menu.spec.mjs',
      'test/specs/tabs-dragdrop.spec.mjs',
      'test/specs/tabs-find.spec.mjs',
      'test/specs/tabs-keyboard.spec.mjs',
      'test/specs/tabs-lifecycle.spec.mjs',
      'test/specs/tabs-pin-mute.spec.mjs',
      'test/specs/tabs-zoom.spec.mjs',
      'test/specs/test-support.spec.mjs',
      'test/specs/unit/browser-units.spec.mjs',
      'test/specs/unit/permission-detail.spec.mjs',
      'test/specs/unit/run-report.spec.mjs',
      'test/specs/unit/tab-history.spec.mjs',
      'test/specs/unit/tab-registry-traversal.spec.mjs',
      'test/specs/urlbar-resolution.spec.mjs',
      'test/visual/layout.visual.spec.mjs',
    ], 'the spec files are exactly the pinned inventory');
    // The Firefox subset, expanded as run-all expands it (a
    // line keeps every spec file whose path contains it), is
    // exactly the pinned set: a line deleted, narrowed, or
    // broadened changes the expanded set and fails here,
    // where the subset file alone shrinking would otherwise
    // pass every check while the Firefox job ran less. A
    // line matching no spec file is refused by run-all at
    // startup and named here as well.
    const subsetLines = read('test/firefox-subset.txt')
      .split('\n').map((line) => line.trim()).filter(Boolean);
    assert.deepEqual(
      subsetLines.filter((line) =>
        !specFiles.some((file) => file.includes(line))),
      [], 'every Firefox subset line matches a spec file');
    assert.deepEqual(
      specFiles.filter((file) =>
        subsetLines.some((line) => file.includes(line))),
      [
        'test/specs/bookmarks-manager.spec.mjs',
        'test/specs/browser-chrome.spec.mjs',
        'test/specs/discord-cta.spec.mjs',
        'test/specs/i18n-english-ui.spec.mjs',
        'test/specs/internal-pages.spec.mjs',
        'test/specs/launcher.spec.mjs',
        'test/specs/newwindow-handle-modes.spec.mjs',
        'test/specs/newwindow-standalone-fallback.spec.mjs',
        'test/specs/security/csp.spec.mjs',
        'test/specs/security/exposure.spec.mjs',
        'test/specs/security/permissions-2.spec.mjs',
        'test/specs/security/permissions-3.spec.mjs',
        'test/specs/security/permissions-4.spec.mjs',
        'test/specs/security/permissions.spec.mjs',
        'test/specs/security/reach-paths.spec.mjs',
        'test/specs/security/sri.spec.mjs',
        'test/specs/security/top-isolation.spec.mjs',
        'test/specs/security/ui-isolation.spec.mjs',
        'test/specs/settings-appearance.spec.mjs',
        'test/specs/settings-pages.spec.mjs',
        'test/specs/settings-search-engines.spec.mjs',
        'test/specs/settings-storage-fallback.spec.mjs',
        'test/specs/tab-history-e2e-2.spec.mjs',
        'test/specs/tab-history-e2e-3.spec.mjs',
        'test/specs/tab-history-e2e.spec.mjs',
        'test/specs/tabs-find.spec.mjs',
        'test/specs/tabs-zoom.spec.mjs',
        'test/specs/urlbar-resolution.spec.mjs',
      ], 'the Firefox subset expands to exactly the pinned set');
    // Every support and fixture module is reachable from a
    // spec file or run-all.mjs by the literal import edges
    // specDeclarations reads (header comment), so a helper
    // nothing loads fails here instead of standing as dead
    // code. The three spawn entries are the stated
    // exceptions: start-app.mjs and the fixture server are
    // spawned by path from the harness and parent-death.mjs
    // is loaded by --import path, none by an import
    // edge, so each stands as a root beside the specs; a
    // module only one of them imports is reachable through
    // it. Deleting every use of a spawn entry itself is not
    // read here - the entry stands stated either way.
    const helpers = walk('test', (f) => f.endsWith('.mjs'))
      .filter((f) => /^test\/(support|fixtures)\//.test(f));
    const reachable = new Set([
      ...specFiles, 'test/run-all.mjs',
      'test/support/start-app.mjs',
      'test/support/parent-death.mjs',
      'test/fixtures/target-site/server.mjs',
    ]);
    const queue = [...reachable];
    while (queue.length > 0) {
      const file = queue.pop();
      for (const specifier of specDeclarations(file).imports) {
        if (!specifier.startsWith('./') &&
            !specifier.startsWith('../')) continue;
        const dep = path.posix.normalize(path.posix.join(
          path.posix.dirname(file), specifier));
        if (!reachable.has(dep)) {
          reachable.add(dep);
          queue.push(dep);
        }
      }
    }
    const unusedHelpers = helpers.filter((f) => !reachable.has(f));
    const dotfiles = treeFiles
      .filter((f) => f.split('/').at(-1).startsWith('.'));
    // The same enumeration one level out: a non-spec module
    // under test/ outside the spec trees, support and
    // fixtures (test/helpers2/hidden.mjs) is run by no
    // runner and stands outside the trees a reader is told
    // helpers live in; run-all.mjs itself is the one
    // stated exception. And no *.js file stands under test/
    // at all, in any tree, fixtures included: the test
    // tree's modules are *.mjs, R-STR-04/05 and CONS-T8
    // enumerate that extension whole, and a *.js helper
    // (test/support/hidden.js, test/helpers2/hidden.js)
    // would stand outside both readings while staying
    // importable from a spec, its skipped declaration or
    // env read unseen. The fixture site serves its scripts
    // as response strings, so no fixture needs the
    // extension either. And a script under scripts/ that
    // no document, package.json, CI workflow or
    // vendor/scramjet/UPSTREAM.md names as a command -
    // `node scripts/<name>`, the form each standing script
    // is run by in at least one of them - is a tool nothing
    // runs and no reader is told to run: a mention in prose
    // (the directory tree, a sentence about the file) does
    // not name it as one. In package.json only a scripts
    // value names it, and in ci.yml only a non-comment
    // line: a mention in either place runs nothing, as a
    // gate named only in a ci.yml comment runs nothing
    // (CONS-T9). In the two documents the whole text
    // counts, since a command stated in prose there is
    // how a reader is told to run a maintenance script
    // by hand; telling that from a prose mention that
    // tells no one to run it is not read here.
    const strayModules = walk('test', (f) => f.endsWith('.mjs'))
      .filter((f) => f !== 'test/run-all.mjs' &&
        !/^test\/(specs|visual|a11y|support|fixtures)\//.test(f));
    const jsModules = walk('test', (f) => f.endsWith('.js'));
    const namedIn = [
      read('README.md'),
      read('vendor/scramjet/UPSTREAM.md'),
      ...Object.values(JSON.parse(read('package.json')).scripts),
      ...read('.github/workflows/ci.yml').split('\n')
        .filter((line) => !line.trimStart().startsWith('#')),
    ].join('\n');
    const unnamedScripts = walk('scripts', () => true)
      .filter((f) => !namedIn.includes(`node ${f}`));
    assert.deepEqual(
      [...new Set([...undiscovered, ...nonSpec, ...dotfiles,
        ...strayModules, ...jsModules, ...unnamedScripts,
        ...unusedHelpers])], [],
      'every *.spec.* file under test/ outside test/reports/ is ' +
      'discovered by run-all ' +
      'and, under a test:node directory, by test:node, no ' +
      'non-spec file but a visual baseline PNG stands in those ' +
      'trees, no dotfile basename stands there either, no ' +
      'module stands under test/ outside the spec, support ' +
      'and fixture trees but run-all.mjs, no *.js file stands ' +
      'under test/ at all, and every script ' +
      'under scripts/ is named as a node command where a ' +
      'reader runs it, and every support and fixture module ' +
      'is reachable from a spec file or run-all.mjs');
  });
});
