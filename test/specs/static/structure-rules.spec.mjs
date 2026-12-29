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
 * R-STR-04  No spec declares a skipped, only, or todo test or suite,
 *           in dot, bracket, or options form: a test that does not
 *           run, or an only shrinking its file to itself, fails here
 *           instead of silently shrinking the suite. (run-all also
 *           fails a skipped or todo test it executes; an only
 *           produces no such event, and test:node runs no run-all.)
 * R-DOC-01  Every *.md file named in the code exists, and every
 *           relative link in a Markdown file resolves (file, and
 *           heading anchor when one is named). Link forms this
 *           reader does not read - an HTML anchor, an angle-bracket
 *           destination or autolink, a reference link whose label
 *           no definition defines - are refused as unreadable
 *           rather than passed unseen.
 * R-SUP-01  The ESLint ignores list as a whole is the stated one,
 *           its vendored-bundle entries naming exactly the vendored
 *           browser bundles. (The vendored files themselves are
 *           verified by scripts/verify-vendor.mjs, which runs as
 *           pretest, in npm run check, and as its own CI step; this
 *           spec does not rerun it.)
 * R-SEC-04  Both production entry points pass no test-only switch:
 *           index.js asks for no local mode, start-local asks for
 *           exactly that, and start.js accepts and passes nothing
 *           else (the SECURITY.md test-only-switches claim).
 * R-SEC-05  Every editable free-text field in Yoroxy's own UI (the
 *           HTML pages and the browser scripts other than the
 *           page-realm scramjet-patch.js) carries
 *           spellcheck="false" and autocomplete="off", so a typed
 *           search, address or title is not handed to the browser
 *           vendor's spellcheck service or kept for autofill.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scanBrowserScripts } from '../../support/namespace-scan.mjs';
import { root, read, walk, withoutComments, scanSource } from '../../support/repo-files.mjs';
import { PAGES } from '../../../scripts/build-assets.mjs';
import { Linter } from 'eslint';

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
    // is read, a negated one (!false) is not, and a literal that is
    // a comparison's operand (x === true || y) is not the logical
    // operator's.
    const dead = /\|\|\s*\(?\s*true\b(?!\s*(?:===|!==|==|!=|>=|<=|>|<|\.|\[))|(?<!\s*(?:===|!==|==|!=|>=|<=|>|<)\s*)\btrue\s*\)?\s*\|\||&&\s*\(?\s*false\b(?!\s*(?:===|!==|==|!=|>=|<=|>|<|\.|\[))|(?<!\s*(?:===|!==|==|!=|>=|<=|>|<)\s*)\bfalse\s*\)?\s*&&/g;
    const violations = [];
    const files = walk('.', (f) => /\.(js|mjs)$/.test(f) &&
      !f.startsWith('public/assets/dist/') &&
      !f.startsWith('public/scramjet/'));
    for (const file of files) {
      const text = read(file);
      dead.lastIndex = 0;
      if (!dead.test(text)) continue;
      dead.lastIndex = 0;
      const { code, literals } = scanSource(text);
      for (const m of code.matchAll(dead)) {
        if (literals.some(([from, to]) => m.index >= from && m.index < to)) continue;
        violations.push(`${file}: ${m[0]}`);
      }
    }
    assert.deepEqual(violations, [],
      'no || true / && false form stands in first-party or test code');
  });

  it('R-DOC-01: every *.md file named in the code exists and every relative Markdown link resolves', () => {
    const skipped = new Set(['package-lock.json']);
    const isVendored = (f) => f.startsWith('public/scramjet/') || f.startsWith('src/server/wisp/');
    const files = walk('.', (f) => /\.(m?js|html|css|json|ya?ml)$/.test(f) && !skipped.has(f) && !isVendored(f) && !f.startsWith('test/visual/baselines'));
    for (const f of files) {
      for (const m of read(f).matchAll(/[A-Za-z0-9_./-]+\.md\b/g)) {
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
    // name a heading in the target file (the GitHub slug form:
    // lower-cased, punctuation dropped, spaces as hyphens).
    const slugOf = (heading) => heading.trim().toLowerCase()
      .replace(/[^\w\s-]/g, '').replace(/\s+/g, '-');
    const headingsOf = (rel) => new Set(
      [...read(rel).matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slugOf(m[1]))
    );
    for (const f of walk('.', (name) => name.endsWith('.md'))) {
      const text = read(f);
      // Forms this reader does not read are refused, not skipped:
      // an HTML anchor, an angle-bracket destination
      // ([text](<target>) or a definition spelled that way), and
      // an autolink (<scheme:...> or <address>) each carry a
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
      const defined = new Set(
        [...text.matchAll(/^[ ]{0,3}\[(?!\^)([^\]]+)\]:/gm)].map((m) => normalizeLabel(m[1]))
      );
      for (const m of text.matchAll(/\[([^\]]+)\]\[([^\]]*)\]/g)) {
        const label = normalizeLabel(m[2] === '' ? m[1] : m[2]);
        assert.ok(
          defined.has(label),
          `${f}: reference link [${m[1]}][${m[2]}] has no definition for label ${JSON.stringify(label)}`
        );
      }
      const targets = [
        ...text.matchAll(/\]\(\s*([^)\s]+)(?:\s[^)]*)?\)/g),
        // A footnote definition ([^label]: ...) names no link
        // target, so it is not a reference definition here.
        ...text.matchAll(/^[ ]{0,3}\[(?!\^)[^\]]+\]:[ \t]*(\S+)/gm),
      ].map((m) => m[1]);
      for (const target of targets) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // external
        const [filePart, anchor] = target.split('#');
        const rel = filePart
          ? path.posix.normalize(path.posix.join(path.posix.dirname(f), filePart))
          : f;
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
  });

  it('R-SUP-01: the eslint ignores list names exactly the vendored bundles', () => {
    // ESLint ignores the vendored bundles by enumeration (sw.js is
    // own code and stays linted, so the tree cannot be glob-ignored).
    // The enumeration must name exactly the vendored .js files
    // besides sw.js, in the one ignores list there is. Raw text is
    // read because entries carry comment markers ('node_modules/**').
    const eslintConfig = read('eslint.config.js');
    const ignoresBlocks = [...eslintConfig.matchAll(/ignores: \[([\s\S]*?)\]/g)];
    assert.equal(ignoresBlocks.length, 1, 'eslint.config.js has exactly one ignores list');
    const ignoresBlock = ignoresBlocks[0];
    // The list as a whole, in order: an entry added for any other
    // tree would silently drop that code from lint. Judged on the
    // single-quoted spellings; another spelling fails the equality
    // as a missing or altered entry rather than passing unseen.
    const ignores = [...ignoresBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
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
        'src/server/wisp/**',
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
  });

  it('R-SEC-04: both entry points pass no test-only switch and the factory blocks local targets by default', () => {
    // SECURITY.md: the production entry points (index.js and
    // scripts/start-local.mjs) call startServer, which does not
    // accept or pass testOnly, and the options cannot be set from
    // environment variables. All three files are checked, not only
    // index.js: a switch added to start-local or start.js would
    // break the same claim.
    // Judged on the code with comments removed and whitespace left
    // free: reformatting or a comment naming a switch is not a
    // switch being passed. withoutComments is not string-aware: a
    // comment marker inside a string literal in one of these files
    // would cut the rest of that line from the judged text, hiding
    // whatever followed it there. That limit is accepted here - the
    // files are small and their strings carry no comment markers -
    // rather than growing a string-aware stripper for it.
    const banned = /testOnly|allowLocalTargets|disableRateLimit|exposeTestHooks|rateLimit|headerDeadlineMs|responseFlushStallMs/;
    const entry = withoutComments(read('index.js'));
    assert.doesNotMatch(entry, banned);
    assert.match(entry, /startServer\(\s*\);/, 'index.js asks for no local mode');
    const startLocal = withoutComments(read('scripts/start-local.mjs'));
    assert.doesNotMatch(startLocal, banned);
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
    // though CONS-T8 already confines process.env to this file.
    assert.equal(
      (start.match(/process\.env\b/g) || []).length,
      1,
      'start.js touches process.env only in the readConfig(process.env, { local }) call'
    );
    const factory = withoutComments(read('src/server/create-server.js'));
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
    const violations = [];
    let judged = 0;
    const judge = (at, type, readonly, spellcheck, autocomplete) => {
      if (!['text', 'search', 'email', 'url', 'tel', 'password',
        'textarea'].includes(type) || readonly) return;
      judged += 1;
      if (spellcheck !== 'false' && spellcheck !== false) {
        violations.push(`${at}: ${type} field without spellcheck="false"`);
      }
      if (autocomplete !== 'off') {
        violations.push(`${at}: ${type} field without autocomplete="off"`);
      }
    };

    // The HTML pages, judged on the tags as written. Attributes are
    // read in the double-quoted or bare form the pages use; any
    // other spelling left in a tag is refused as unreadable rather
    // than passed unseen.
    for (const file of walk('public', (f) => f.endsWith('.html'))) {
      for (const m of read(file).matchAll(/<(input|textarea)\b([^>]*)>/g)) {
        const at = `${file}: <${m[1]}${m[2].trim() ? ' ' + m[2].trim().split(/\s+/)[0] : ''} ...>`;
        const attrs = {};
        const rest = m[2].replace(
          /([a-zA-Z][a-zA-Z0-9-]*)(?:="([^"]*)")?/g,
          (_whole, name, value) => { attrs[name] = value ?? ''; return ''; }
        );
        if (rest.replace('/', '').trim()) {
          violations.push(`${at}: attributes this check cannot read: ${rest.trim()}`);
          continue;
        }
        judge(at, attrs.type ?? (m[1] === 'textarea' ? 'textarea' : 'text'),
          'readonly' in attrs, attrs.spellcheck, attrs.autocomplete);
      }
    }

    // The browser scripts, judged on the parsed creations:
    // el('input', ...) and its kin elWithAttrs / elWithId (the
    // three element helpers, one contract each) /
    // createElement('input') and the textarea
    // forms, with the type, spellcheck, autocomplete and readonly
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
                const note = (name, key, value) => {
                  if (!assignments.has(name)) assignments.set(name, []);
                  assignments.get(name).push([key, value]);
                };
                const literal = (node) =>
                  node && node.type === 'Literal' ? node.value : undefined;
                return {
                  FunctionDeclaration(node) { functionStack.push(node.id?.name); },
                  'FunctionDeclaration:exit'() { functionStack.pop(); },
                  FunctionExpression() { functionStack.push(null); },
                  'FunctionExpression:exit'() { functionStack.pop(); },
                  ArrowFunctionExpression() { functionStack.push(null); },
                  'ArrowFunctionExpression:exit'() { functionStack.pop(); },
                  Literal(node) {
                    if (typeof node.value === 'string' &&
                        /<(input|textarea)\b/.test(node.value)) {
                      violations.push(
                        `${currentFile}:${node.loc.start.line}: field built from an HTML string`);
                    }
                  },
                  TemplateLiteral(node) {
                    if (node.quasis.some((q) => /<(input|textarea)\b/.test(q.value.raw))) {
                      violations.push(
                        `${currentFile}:${node.loc.start.line}: field built from an HTML string`);
                    }
                  },
                  CallExpression(node) {
                    const callee = node.callee;
                    const at = `${currentFile}:${node.loc.start.line}`;
                    // setAttribute('readonly', ...) and kin on a kept field.
                    if (callee.type === 'MemberExpression' &&
                        callee.property.name === 'setAttribute' &&
                        callee.object.type === 'Identifier') {
                      const key = literal(node.arguments[0]);
                      if (['type', 'spellcheck', 'autocomplete', 'readonly'].includes(key)) {
                        note(callee.object.name, key, literal(node.arguments[1]) ?? '');
                      }
                      return;
                    }
                    const isEl = callee.type === 'Identifier' &&
                      ['el', 'elWithAttrs', 'elWithId'].includes(callee.name);
                    const isCreate = callee.type === 'MemberExpression' &&
                      callee.property.name === 'createElement';
                    if (!isEl && !isCreate) return;
                    const tag = literal(node.arguments[0]);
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
                    const attrsArg = node.arguments[1];
                    if (attrsArg?.type === 'ObjectExpression') {
                      for (const prop of attrsArg.properties) {
                        if (prop.type !== 'Property') {
                          violations.push(`${at}: spread attribute object`);
                          continue;
                        }
                        props[prop.key.name ?? prop.key.value] = literal(prop.value);
                      }
                    }
                    creations.push({ at, tag, name, props });
                  },
                  AssignmentExpression(node) {
                    const left = node.left;
                    if (left.type !== 'MemberExpression' ||
                        left.object.type !== 'Identifier') return;
                    const key = left.property.name ?? left.property.value;
                    if (['type', 'spellcheck', 'autocomplete', 'readOnly'].includes(key)) {
                      note(left.object.name,
                        key === 'readOnly' ? 'readonly' : key,
                        literal(node.right));
                    }
                  },
                  'Program:exit'() {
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
    // Only a file naming input or textarea can create one in a
    // form the rule above reads, so only those are parsed:
    // parsing all 62 browser scripts cost most of this check's
    // time and judged nothing in the files without either name.
    // scramjet-patch.js is excluded outright: it runs in the
    // proxied page's realm, not Yoroxy's own UI, and the one
    // field it creates is a hidden submitter input the user
    // never types into.
    for (const file of walk('public/assets/js', (f) => f.endsWith('.js'))) {
      if (file === 'public/assets/js/container/scramjet-patch.js') continue;
      const text = read(file);
      if (!/input|textarea/.test(text)) continue;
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

  it('R-STR-04: no spec declares a skipped, only, or todo test or suite', () => {
    // All three spellings node:test accepts are refused: the dot
    // form, the bracket form (any quote style), and the options
    // form as the second argument - refusing only the dot form
    // would leave the other two as a way to shrink the run.
    // Judged on code with comments blanked, a match inside a
    // literal (sample code a test writes out) not counted.
    const violations = [];
    for (const dir of ['test/specs', 'test/visual', 'test/a11y']) {
      for (const file of walk(dir, (f) => f.endsWith('.spec.mjs'))) {
        const { code: source, literals } = scanSource(read(file));
        const inLiteral = (index) =>
          literals.some(([from, to]) => index >= from && index < to);
        const refuse = (spelling) => violations.push(`${file}: ${spelling}`);
        for (const m of source.matchAll(/(?<![\w$.])(it|test|describe)\.(skip|only|todo)\s*\(/g)) {
          if (!inLiteral(m.index)) refuse(`${m[1]}.${m[2]}(...)`);
        }
        for (const m of source.matchAll(
          /(?<![\w$.])(it|test|describe)\s*\[\s*(['"`])(skip|only|todo)\2\s*\]\s*\(/g
        )) {
          if (!inLiteral(m.index)) refuse(`${m[1]}['${m[3]}'](...)`);
        }
        // The options form: the call's second argument is an object
        // literal carrying a skip, only, or todo key (quoted or not,
        // shorthand or not, whatever its value - { skip: false } is
        // refused with the rest, as a form this suite does not use).
        // The object is read to its matching brace, strings aside, so
        // a key in the test body after it is not mistaken for an
        // option, and a nested object before the key does not hide it.
        // An options object held in a variable is not read; no spec
        // passes one, and adding one means extending this reader.
        for (const m of source.matchAll(
          /(?<![\w$.])(it|test|describe)\(\s*(['"`])(?:\\.|(?!\2)[\s\S])*?\2\s*,\s*\{/g
        )) {
          if (inLiteral(m.index)) continue;
          let depth = 1;
          let i = m.index + m[0].length;
          let quote = null;
          let quoteStart = -1;
          // Only the object's top level is collected (a nested
          // object's skip key is not an option), string literals
          // whole (a quoted key is one) and other text as written.
          let options = '';
          for (; i < source.length && depth > 0; i++) {
            const ch = source[i];
            if (quote) {
              if (ch === '\\') i++;
              else if (ch === quote) {
                if (depth === 1) options += source.slice(quoteStart, i + 1);
                quote = null;
              }
            } else if (ch === "'" || ch === '"' || ch === '`') {
              quote = ch;
              quoteStart = i;
            } else if (ch === '{') depth++;
            else if (ch === '}') depth--;
            else if (depth === 1) options += ch;
          }
          const key = options.match(/(?:^|,)\s*(?:(['"])(skip|only|todo)\1|(skip|only|todo))\s*(?::|,|$)/);
          if (key) refuse(`${m[1]}(name, { ${key[2] || key[3]}: ... }, ...)`);
        }
      }
    }
    assert.deepEqual(violations, [],
      'no skipped, only, or todo test or suite stands in the specs');
  });
});
