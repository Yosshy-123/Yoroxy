/*
 * Static consistency checks between the code, the documents, and the
 * test configuration. Each fact below is stated in more than one
 * place; these tests fail when the statements drift apart.
 *
 * CONS-T2  The site-permission feature list is the same in
 *          common/config.js, SECURITY.md, the tab frame's allow
 *          delegation, the Scramjet patch's interception table, and
 *          the prompt/settings wording tables.
 * CONS-T3  The permission caps, dialog timeout, block cooldown, and
 *          activation guard in the code match the numbers SECURITY.md
 *          states, each stated once in that form so a
 *          contradictory restatement in the same form fails
 *          - the one home for them; README.md states the
 *          conclusions and references SECURITY.md - and the caps
 *          scramjet-patch.js restates for the page realm match
 *          common/config.js.
 * CONS-T6  The headline numbers the documents state - the tab
 *          cap, the saved-pages and custom-engine caps, the
 *          suggestion, history-list and New Tab caps, the find
 *          caps, the zoom levels, the loading timeout, and each
 *          restatement of the reopen-stack cap, the Node
 *          floors (running, and development - the stated
 *          development floor admitted by every development
 *          package's engines range as the lockfile records
 *          it, not the lint toolchain's alone) and quickstart
 *          port, the Scramjet version (and every vendored
 *          MercuryWorkshop package's version, agreeing across
 *          its restatements in vendor/scramjet/UPSTREAM.md),
 *          both profiles' socket
 *          sizing breakdowns with their file-descriptor
 *          inequalities, the queued-byte pause threshold
 *          README.md restates for both profiles, the shutdown
 *          graces, the operational
 *          stream/connecting/byte caps and idle close
 *          SECURITY.md states, the reach-technique count it
 *          states against the spec that probes them, the
 *          transport limits README.md
 *          restates (its idle close, redirect-chain stop,
 *          per-worker relayed-socket cap and header-block
 *          size), the storage-bucket
 *          name limit
 *          it states, the browser floor and page-zoom
 *          Firefox floor README.md states, the stepped-cap
 *          fractions, byte-rate burst, connection-rate refill,
 *          thread-pool sizing,
 *          near-miss distance, suggestion page step and
 *          tab-position keys, the built-in engine and
 *          internal-page lists, the local-mode bind and
 *          trusted-proxy refusal, the usage exit code, the
 *          shutdown signal list, the inline-handler and
 *          libcurl patch counts, the check parts, the CIDR
 *          prefix digits, the script hash-length and
 *          fetch-timeout comments, and the blocked-port and
 *          metadata-address lists SECURITY.md enumerates -
 *          match the code (the bucket limit is the platform's,
 *          stated in SECURITY.md alone, the first-headers
 *          deadline and header-block size the vendored
 *          transport's, stated in README.md alone, and the
 *          zoom floor Firefox's,
 *          stated in README.md alone, and the native window
 *          route count SECURITY.md's, stated there alone;
 *          all five are pinned as stated),
 *          and the bridge surface SECURITY.md tables is the
 *          pinned one; each stated phrase stands once in
 *          that form, as in CONS-T3. Numbers the documents state as
 *          provisioning guidance (the RAM figures) are not
 *          pinned, and neither are the small-message flooding
 *          figures SECURITY.md reports from one measured setup
 *          (evidence from that setup, stated as such there;
 *          only the connection-rate refill beside them is
 *          derived from the code); the file-descriptor
 *          figures are pinned by
 *          inequality against the socket totals, not as
 *          values.
 * CONS-T7  The app version, Discord invite, and Corresponding
 *          Source repository stated in more than one place agree.
 * CONS-T8  The configuration table in README.md lists exactly the
 *          environment variables config.js reads, with the defaults
 *          readConfig({}) produces and the ranges it enforces, and
 *          the only production files that touch process.env -
 *          reached as the global, through an import of
 *          node:process, through a destructured or bracketed
 *          spelling of those, handed whole to something
 *          else, or re-exported from node:process or
 *          node:module (whose create-Require is a route to
 *          it a relative import would hide); a computed-name
 *          reach (['pro'+'cess']) is not modelled - are
 *          start.js (passing it whole to
 *          readConfig) and net.js (reading the runtime's
 *          UV_THREADPOOL_SIZE). The YOROXY_* test variables
 *          README.md names are likewise exactly the ones the
 *          test code - every *.mjs file under test/, spec
 *          trees, support, fixtures and run-all.mjs alike -
 *          reads, and the baseline-recapture filter
 *          and Firefox subset list its procedures name stand.
 * CONS-T9  The CI gate's core: the workflow name and whole
 *          concurrency block stand as stated, the workflow
 *          token is read-only, no
 *          step is made non-failing, the workflow fires on the
 *          events README.md states, the gate commands and the
 *          stated package.json scripts are the stated ones (a
 *          further script npm never runs by itself may stand
 *          beside them, and the package stays private), and the wiring those
 *          claims rest on holds with its attribution (no quoted,
 *          space-before-colon, or explicit key, and no merge key
 *          or anchor, evades the plain-key readers in either
 *          file): each job's
 *          name, runner, timeout floor (and no step-level timeout
 *          cutting a gate step short, no unknown step key,
 *          and no step carrying both uses and run),
 *          job-level keys, and
 *          strategy keys, and every step carrying a condition,
 *          an id, a with: or env: block, or a block-scalar body,
 *          pinned to the step it stands on (no step recaptures
 *          visual baselines instead of comparing them, each
 *          checkout takes the triggering ref with no persisted
 *          credentials, the setup-node and Playwright cache
 *          inputs and the failure artifacts are the stated
 *          ones), with no shell/working-directory/defaults
 *          redirection. Each gate command stands as an
 *          unconditional step of its own job, each job's whole
 *          step list (its uses/run sequence, each action's SHA
 *          and version comment normalized so a Dependabot bump
 *          needs no accompanying edit, with every use of an
 *          action carrying the same pair) is pinned - a step
 *          added before a gate step can change what the gate
 *          runs under (an environment written to $GITHUB_ENV, a
 *          second setup-node replacing the matrix Node) while
 *          every gate command stays in place - the Firefox
 *          subset expands to the pinned spec files README.md
 *          describes, Dependabot
 *          (config version 2, and only the stated top-level and
 *          update-entry keys, so no target branch, cooldown,
 *          ignore/allow narrowing, versioning strategy, or
 *          registry stands in it) proposes the stated ecosystems
 *          weekly on Monday, with no time or timezone under
 *          either schedule, from the repository root with an
 *          open-pull-request limit of at least the stated floor
 *          and the stated eslint group patterns,
 *          the lint matrix's Node lines are the ones README.md
 *          states, the required-check names match README.md,
 *          and the scheduled-workflow disablement window
 *          README.md and ci.yml's comment state is pinned as
 *          stated.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, walk, withoutComments, scanSource } from '../../support/repo-files.mjs';
import { OPERATOR_ENV_VARS } from '../../support/harness.mjs';
import { resolveLimits } from '../../../src/server/limits.js';
import { options as wispOptions } from '../../../src/server/wisp/server/options.js';
import { readConfig } from '../../../src/server/config.js';
import { BLOCKED_PORTS } from '../../../src/server/wisp/server/filter.js';
import { Linter } from 'eslint';


/** Backtick-quoted names in a text fragment, in order. */
const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** Single-quoted strings in a text fragment, in order. */
const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);

/**
 * Every entry of a literal-list block, in order: the block must
 * stand as comma-separated string literals alone, each in the
 * stated entry form. Extracting only the entries already in
 * that form would pass an entry in another - a "camera *"
 * delegation beside the "camera 'self'" one, a double-quoted
 * feature name in a single-quoted list - unseen, while the
 * list it widens stays the one judged.
 */
function literalEntries(block, entry, what) {
  const entries = [...block.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)]
    .map((m) => m[1] ?? m[2] ?? m[3]);
  assert.match(block.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ''),
    /^[\s,]*$/, `${what}: entries are plain string literals`);
  for (const e of entries) {
    assert.match(e, entry, `${what} entry ${JSON.stringify(e)}`);
  }
  return entries;
}

function matchOne(text, pattern, what) {
  const m = text.match(pattern);
  assert.ok(m, `${what} not found`);
  return m;
}

/**
 * One match in code, judged on the code with comments removed and
 * required to be the only match: a value stated in a comment must
 * not shadow the definition the documents are checked against
 * (a leading comment naming a value would otherwise let the
 * real constant drift while CONS-T6 stayed green), and a second
 * definition in code is drift the first-match reader would hide
 * the same way.
 * Document text keeps matchOne: there the words are the claim.
 */
function codeMatchOne(text, pattern, what) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const matches = [...withoutComments(text).matchAll(new RegExp(pattern.source, flags))];
  assert.equal(matches.length, 1,
    `${what}: expected exactly one match in code, got ${matches.length}`);
  return matches[0];
}

/** Whether code (comments removed) contains a literal fragment. */
const codeIncludes = (text, fragment) => withoutComments(text).includes(fragment);

/**
 * Matches of a pattern in code, a match standing inside a string,
 * template or regex literal not counted: a count judged on raw text
 * could be made up by a literal quoting the counted form while the
 * real check is deleted.
 */
function codeMatches(text, pattern) {
  const { code, literals } = scanSource(text);
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return [...code.matchAll(new RegExp(pattern.source, flags))]
    .filter((m) => !literals.some(([from, to]) => m.index >= from && m.index < to));
}

/** A digits-and-multiplications expression's value (`32 * 1024`, `50_000`). */
const productOf = (expr) =>
  expr.split('*').reduce((acc, part) => acc * Number(part.trim().replaceAll('_', '')), 1);

/**
 * A `var NAME = <digits and multiplications>;` constant's value.
 * The declaration must be the name's only assignment in the
 * file: a later plain, compound, or update assignment
 * (NAME = NAME * 100, NAME *= 100, NAME++) would move the
 * effective value while the declaration this reader judges
 * stayed the stated one. A destructuring assignment naming
 * it is not read here.
 */
function numericConstant(text, name) {
  const expr = codeMatchOne(text, new RegExp(`\\b${name}\\s*=\\s*([0-9][0-9*_ ]*);`), name)[1];
  const assignments = codeMatches(text, new RegExp(
    `(?<![\\w$]|\\.\\s*)${name}\\s*(?:\\+\\+|--|` +
    `(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])=|=(?![=>]))` +
    `|(?:\\+\\+|--)\\s*${name}\\b`));
  assert.equal(assignments.length, 1,
    `${name}: assigned exactly once, at its declaration, ` +
    `got ${assignments.length} assignments`);
  return productOf(expr);
}

/**
 * A `NAME: <digits and multiplications>,` property's value, read
 * whole to its comma: a reader that stopped at the first run of
 * digits would read `8 * 2`, `750_0`, and `8e1` as 8, 750, and 8
 * and let the code drift from the stated number unseen. A form
 * outside digits, multiplications, and underscores (`8e1`, `0x8`,
 * `8 + 8`) matches nothing here and fails rather than misreading.
 */
function propertyNumber(text, name) {
  return productOf(codeMatchOne(text, new RegExp(`\\b${name}: ([0-9][0-9*_ ]*),`), name)[1]);
}

/** A count as the documents spell it: thousands grouped with commas. */
const grouped = (n) => n.toLocaleString('en-US');

/**
 * A document states a phrase exactly once, in that form:
 * every occurrence of the phrase's shape - its numbers
 * generalised, so the same sentence carrying a different
 * number counts - is the one stated phrase. An includes
 * check alone passes a second, contradictory restatement
 * in the same form on the strength of the first, and a
 * duplicate correct statement is a second home to drift.
 * A restatement in different words is prose this reader
 * does not judge; the stated form is the one pinned.
 * Whitespace runs are collapsed on both sides first, so
 * rewrapping a paragraph - a line break and its indent
 * inside the phrase - is the same statement, while the
 * words and numbers judged are unchanged.
 */
function statedOnce(text, phrase, label) {
  const collapse = (s) => s.replace(/\s+/g, ' ');
  const stated = collapse(phrase);
  const template = new RegExp(
    stated
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\d+(?:[.,]\d+)*/g, '[\\d,]+(?:\\.\\d+)*'),
    'g');
  assert.deepEqual(
    [...collapse(text).matchAll(template)].map((m) => m[0]),
    [stated],
    `${label} stated once, in that form`);
}

/**
 * The environment accesses one module makes, read from
 * its AST (ESLint's parser and scope analysis, the same Linter
 * structure-rules.spec.mjs uses) rather than from spellings: a
 * member read counts in dot or plain-string bracket form
 * (env.NAME, env['NAME'], process['env'].NAME), and so do
 * destructuring by plain or plain-string computed key
 * (const { env: e } = process, const { NAME } = env) and plain
 * aliases (const e = process.env, const p = process), followed
 * through the file's own bindings. An import of node:process
 * (or process) binds the same objects: the default import is
 * the process object, a namespace import reaches it as its
 * `default` member (and the environment as its `env` member),
 * and a named env import is the environment object itself.
 * A dynamic import of node:process denotes that namespace,
 * and a create-Require require of it (the create-Require itself
 * imported from node:module, statically or dynamically) the
 * process object, so reaching the environment through either
 * counts the same; a computed specifier is not followed. A
 * re-export from node:process (export { env } from ...,
 * export * from ..., export * as p from ..., the default
 * likewise), from node:module (its create-Require, default,
 * or whole namespace, a route to the process object), or of
 * a locally bound one of those objects counts at the file
 * that hands it on: the importing file names only a relative
 * specifier, so judged there the touch would be invisible. The
 * name is spelled in pieces here and below because STRUCT-T1
 * refuses the plain spelling in any graphed module, this
 * reader included.
 * The process object is also reached as a member of the
 * global object in dot or plain-string bracket form
 * (global.process, global['process'], globalThis['process']);
 * reached there by a computed name (globalThis['pro' + 'cess'],
 * globalThis[name]) or by destructuring the global object, it
 * is not followed - such a reach stands as a '<dynamic>' name
 * but does not mark the access process-derived, so a file
 * reading the environment that way is not counted as touching
 * process.env. `process`,
 * `global`, and `globalThis` count only as the globals they
 * name, so a local binding of any of those names is not the
 * global. With seedEnvParam, a parameter named `env`
 * stands for the environment object config.js is handed.
 *
 * Returns the variable names read (a computed name this reader
 * cannot read stands as '<dynamic>', so it fails the caller's
 * equality instead of passing unseen), the whole-object uses
 * (the environment or process object itself passed, returned,
 * spread, or otherwise escaping a member read or a tracked
 * alias, named by the receiving call where there is one), and
 * whether any access derives from process.env rather than from
 * the seeded parameter. Indirect access this does not follow -
 * Reflect.get(process, 'env'), eval, a differently named
 * parameter the object is handed to - is the cost: the caller
 * pins the whole-object uses (none outside start.js), so
 * handing the object to such a form fails there unless the pin
 * is deliberately extended in the same change.
 */
const envLinter = new Linter();
function envAccesses(text, { seedEnvParam = false } = {}) {
  let program = null;
  let scopeManager = null;
  const messages = envLinter.verify(text, {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    // This reader judges parsing and env accesses, not lint
    // directives: a file carrying a stated eslint-disable
    // (the no-control-regex pair) reports it unused here,
    // where that rule does not run.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: {
      yoroxy: {
        rules: {
          capture: {
            create(context) {
              return {
                'Program:exit'(node) {
                  program = node;
                  scopeManager = context.sourceCode.scopeManager;
                },
              };
            },
          },
        },
      },
    },
    rules: { 'yoroxy/capture': 'error' },
  });
  assert.deepEqual(messages, [], 'env-access source parses');
  const variableOf = new Map();
  const bindingIds = new Set();
  for (const scope of scopeManager.scopes) {
    for (const variable of scope.variables) {
      for (const id of variable.identifiers) {
        variableOf.set(id, variable);
        bindingIds.add(id);
      }
    }
    for (const ref of scope.references) {
      if (ref.resolved) variableOf.set(ref.identifier, ref.resolved);
    }
  }
  const processVars = new Set();
  const namespaceVars = new Set();
  const envVars = new Set();
  const derivedEnvVars = new Set();
  const moduleVars = new Set();
  const makeRequireVars = new Set();
  const requireVars = new Set();
  if (seedEnvParam) {
    for (const scope of scopeManager.scopes) {
      for (const variable of scope.variables) {
        if (variable.name === 'env' &&
            variable.defs.some((def) => def.type === 'Parameter')) {
          envVars.add(variable);
        }
      }
    }
  }
  let processDerived = false;
  const reexportUses = [];
  // An import of node:process binds the process object (the
  // default import), its module namespace (whose `default`
  // member is the process object and whose `env` member is
  // the environment), or the environment object itself (a
  // named env import, which is a touch of process.env whether
  // or not the binding is then read). An import of node:module
  // binds the module object or its create-Require, through
  // which a require of node:process reaches the same object;
  // a dynamic import of either specifier denotes the same
  // namespace (denotes below).
  for (const statement of program.body) {
    // The name in the source module: an import specifier's
    // imported, a re-export specifier's local.
    const specifierOf = (specifier) => {
      const named = specifier.imported ?? specifier.local;
      return named?.name ?? named?.value;
    };
    // A re-export hands the object to whoever imports this
    // file under a relative specifier, where this reader
    // cannot see where it came from, so the handing-on file
    // is counted as touching process.env, whole-object use
    // included. export * from node:process re-exports env
    // among its named exports; from node:module it
    // re-exports create-Require. Other named re-exports
    // (cwd, builtinModules) hand on no route to the
    // environment and are not counted.
    if ((statement.type === 'ExportAllDeclaration' ||
        statement.type === 'ExportNamedDeclaration') &&
        statement.source) {
      const fromProcess =
        ['node:process', 'process'].includes(statement.source.value);
      const fromModule =
        ['node:module', 'module'].includes(statement.source.value);
      if (fromProcess || fromModule) {
        const kinds = statement.type === 'ExportAllDeclaration'
          ? [fromProcess && !statement.exported ? 'env' : 'process']
          : statement.specifiers.flatMap((specifier) => {
            const name = specifierOf(specifier);
            if (fromProcess && name === 'env') return ['env'];
            if (name === 'default' ||
                (fromModule && name === 'create' + 'Require')) {
              return ['process'];
            }
            return [];
          });
        for (const kind of kinds) {
          processDerived = true;
          reexportUses.push(kind === 'env'
            ? statement.type : `process:${statement.type}`);
        }
      }
      continue;
    }
    if (statement.type !== 'ImportDeclaration') continue;
    for (const specifier of statement.specifiers) {
      const variable = variableOf.get(specifier.local);
      if (!variable) continue;
      if (['node:process', 'process'].includes(statement.source.value)) {
        if (specifier.type === 'ImportNamespaceSpecifier') {
          namespaceVars.add(variable);
        } else if (specifier.type === 'ImportSpecifier' &&
            specifierOf(specifier) === 'env') {
          envVars.add(variable);
          derivedEnvVars.add(variable);
          processDerived = true;
        } else if (specifier.type !== 'ImportSpecifier' ||
            specifierOf(specifier) === 'default') {
          processVars.add(variable);
        }
      } else if (['node:module', 'module'].includes(statement.source.value)) {
        if (specifier.type === 'ImportSpecifier' &&
            specifierOf(specifier) === 'create' + 'Require') {
          makeRequireVars.add(variable);
        } else if (specifier.type !== 'ImportSpecifier' ||
            specifierOf(specifier) === 'default') {
          moduleVars.add(variable);
        }
      }
    }
  }
  const nodes = [];
  const bindings = [];
  const visit = (node, parent) => {
    nodes.push([node, parent]);
    if (node.type === 'VariableDeclarator' && node.init) {
      bindings.push([node.id, node.init]);
    }
    if (node.type === 'AssignmentExpression') {
      bindings.push([node.left, node.right]);
    }
    for (const param of node.params ?? []) {
      if (param.type === 'AssignmentPattern') bindings.push([param.left, param.right]);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'parent') continue;
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child.type === 'string') visit(child, node);
        }
      } else if (value && typeof value.type === 'string') {
        visit(value, node);
      }
    }
  };
  visit(program, null);
  const propName = (node) => {
    if (!node.computed && node.property.type === 'Identifier') return node.property.name;
    if (node.property.type === 'Literal' && typeof node.property.value === 'string') {
      return node.property.value;
    }
    return null;
  };
  // The global a name stands for, as opposed to a local
  // binding of that name: `process` and `global` resolve to
  // nothing, while scope analysis resolves `globalThis` to
  // the predefined global variable, which carries no
  // definition in the file - a local binding of any of the
  // three carries one.
  const isGlobal = (node, name) => {
    if (node.type !== 'Identifier' || node.name !== name) return false;
    const variable = variableOf.get(node);
    return !variable || variable.defs.length === 0;
  };
  // 'process', 'namespace', 'env', or null: what an expression
  // denotes, and whether an environment object so denoted
  // comes from process.env rather than from the seeded
  // parameter.
  const denotes = (node) => {
    if (isGlobal(node, 'process')) return 'process';
    if (node.type === 'Identifier') {
      const variable = variableOf.get(node);
      if (!variable) return null;
      if (processVars.has(variable)) return 'process';
      if (namespaceVars.has(variable)) return 'namespace';
      if (envVars.has(variable)) return 'env';
      if (moduleVars.has(variable)) return 'module';
      if (makeRequireVars.has(variable)) return 'makeRequire';
      if (requireVars.has(variable)) return 'require';
      return null;
    }
    if (node.type === 'AwaitExpression') return denotes(node.argument);
    if (node.type === 'ImportExpression' &&
        node.source.type === 'Literal') {
      if (['node:process', 'process'].includes(node.source.value)) {
        return 'namespace';
      }
      if (['node:module', 'module'].includes(node.source.value)) {
        return 'module';
      }
      return null;
    }
    if (node.type === 'CallExpression') {
      // create-Require(...) denotes the require it returns, and
      // that require of node:process the process object.
      if (denotes(node.callee) === 'makeRequire') return 'require';
      if (denotes(node.callee) === 'require' &&
          node.arguments[0]?.type === 'Literal' &&
          ['node:process', 'process'].includes(node.arguments[0].value)) {
        return 'process';
      }
      return null;
    }
    if (node.type === 'MemberExpression') {
      if ((isGlobal(node.object, 'globalThis') ||
          isGlobal(node.object, 'global')) &&
          propName(node) === 'process') {
        return 'process';
      }
      const objectKind = denotes(node.object);
      if (objectKind === 'namespace' && propName(node) === 'default') {
        return 'process';
      }
      if ((objectKind === 'process' || objectKind === 'namespace') &&
          propName(node) === 'env') return 'env';
      if (objectKind === 'module' && propName(node) === 'create' + 'Require') {
        return 'makeRequire';
      }
    }
    return null;
  };
  const derived = (node) => {
    if (node.type === 'Identifier') {
      const variable = variableOf.get(node);
      return Boolean(variable && derivedEnvVars.has(variable));
    }
    return denotes(node) === 'env';
  };
  const names = new Set();
  const bindPattern = (pattern, kind, fromProcess) => {
    let changed = false;
    if (pattern.type === 'Identifier') {
      const variable = variableOf.get(pattern);
      if (!variable) return false;
      const set = {
        process: processVars, namespace: namespaceVars, env: envVars,
        module: moduleVars, makeRequire: makeRequireVars,
        require: requireVars,
      }[kind];
      if (!set.has(variable)) { set.add(variable); changed = true; }
      if (kind === 'env' && fromProcess && !derivedEnvVars.has(variable)) {
        derivedEnvVars.add(variable);
        changed = true;
      }
    } else if (pattern.type === 'AssignmentPattern') {
      changed = bindPattern(pattern.left, kind, fromProcess);
    } else if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties) {
        if (property.type === 'RestElement') {
          changed = bindPattern(property.argument, kind, fromProcess) || changed;
          continue;
        }
        const key = property.computed
          ? (property.key.type === 'Literal' ? String(property.key.value) : null)
          : (property.key.name ?? String(property.key.value));
        if ((kind === 'process' || kind === 'namespace') && key === 'env') {
          processDerived = true;
          if (bindPattern(property.value, 'env', true)) changed = true;
        } else if (kind === 'namespace' && key === 'default') {
          if (bindPattern(property.value, 'process', false)) changed = true;
        } else if (kind === 'module' && key === 'create' + 'Require') {
          if (bindPattern(property.value, 'makeRequire', false)) changed = true;
        } else if (kind === 'env') {
          names.add(key ?? '<dynamic>');
          if (fromProcess) processDerived = true;
        } else if ((kind === 'process' || kind === 'namespace') &&
            key === null) {
          names.add('<dynamic>');
          processDerived = true;
        }
      }
    }
    return changed;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [pattern, source] of bindings) {
      const kind = denotes(source);
      if (kind) changed = bindPattern(pattern, kind, derived(source)) || changed;
    }
  }
  // Identifiers standing in a binding pattern (a destructuring
  // assignment's targets included) declare or receive a value;
  // they are not uses of the object they will hold.
  const patternIds = new Set();
  const collectPatternIds = (pattern) => {
    if (!pattern) return;
    if (pattern.type === 'Identifier') patternIds.add(pattern);
    else if (pattern.type === 'ObjectPattern') {
      for (const property of pattern.properties) {
        collectPatternIds(property.type === 'RestElement' ? property.argument : property.value);
      }
    } else if (pattern.type === 'ArrayPattern') {
      pattern.elements.forEach(collectPatternIds);
    } else if (pattern.type === 'AssignmentPattern') {
      collectPatternIds(pattern.left);
    } else if (pattern.type === 'RestElement') {
      collectPatternIds(pattern.argument);
    }
  };
  for (const [pattern] of bindings) collectPatternIds(pattern);
  const wholeUses = [];
  const calleeName = (node) => {
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'MemberExpression') {
      const object = node.object.type === 'Identifier' ? node.object.name : '?';
      return `${object}.${propName(node) ?? '<dynamic>'}`;
    }
    return node.type;
  };
  for (const [node, parent] of nodes) {
    if (node.type === 'MemberExpression') {
      const objectKind = denotes(node.object);
      if (objectKind === 'env') {
        names.add(propName(node) ?? '<dynamic>');
        if (derived(node.object)) processDerived = true;
      } else if ((objectKind === 'process' || objectKind === 'namespace') &&
          propName(node) === null) {
        names.add('<dynamic>');
        processDerived = true;
      } else if ((isGlobal(node.object, 'globalThis') ||
          isGlobal(node.object, 'global')) && propName(node) === null) {
        names.add('<dynamic>');
      }
    }
    const kind = denotes(node);
    // The module/create-Require/require kinds are plumbing on
    // the way to the process object, not uses of it - unless
    // one is exported, handing the route on under a relative
    // specifier exactly as a re-export from node:module does.
    if (!kind || bindingIds.has(node) || patternIds.has(node) ||
        !parent) continue;
    if (['module', 'makeRequire', 'require'].includes(kind)) {
      if (parent.type === 'ExportSpecifier' && parent.local === node) {
        processDerived = true;
        wholeUses.push(`process:${parent.type}`);
      }
      continue;
    }
    if (parent.type === 'MemberExpression' && parent.object === node) continue;
    if (parent.type === 'AwaitExpression') continue;
    // A non-computed property name is not a use of the object
    // it names: the `process` of global.process is the member
    // being read, judged as part of that member expression,
    // and the `process` key of an object literal names a
    // property, where the shorthand { process } - key and
    // value the one identifier - is a use and stands.
    if (parent.type === 'MemberExpression' && parent.property === node &&
        !parent.computed) continue;
    if (parent.type === 'Property' && parent.key === node &&
        !parent.computed && !parent.shorthand) continue;
    if (parent.type === 'VariableDeclarator' && parent.init === node) continue;
    if (parent.type === 'AssignmentExpression' && parent.right === node) continue;
    if (parent.type === 'AssignmentPattern' && parent.right === node) continue;
    if (kind === 'env' && derived(node)) processDerived = true;
    const label = parent.type === 'CallExpression' && parent.arguments.includes(node)
      ? calleeName(parent.callee)
      : parent.type;
    wholeUses.push(kind === 'env' ? label : `process:${label}`);
  }
  return {
    names: [...names].sort(),
    wholeUses: [...wholeUses, ...reexportUses].sort(),
    processDerived,
  };
}

describe('consistency', () => {
  it('CONS-T2: the permission feature list is identical in config, SECURITY.md, delegation, patch, and wording', () => {
    const config = withoutComments(read('public/assets/js/common/config.js'));
    const features = literalEntries(
      codeMatchOne(config, /PERMISSION_FEATURES: Object\.freeze\(\[([\s\S]*?)\]\)/, 'PERMISSION_FEATURES')[1],
      /^[a-z0-9-]+$/, 'PERMISSION_FEATURES');
    assert.equal(new Set(features).size, features.length, 'PERMISSION_FEATURES has no duplicates');

    const security = read('SECURITY.md');
    const listed = matchOne(
      security,
      /intercepts the request APIs for (\d+) powerful features: ([^.]+)\./,
      'SECURITY.md feature list'
    );
    // idle-detection stands in the config list for its
    // permissions.query answer alone (IdleDetector is not exposed
    // in a proxied document), so the intercepted list SECURITY.md
    // names is the config list without it, in order.
    const interceptedFeatures = features.filter(
      (f) => f !== 'idle-detection');
    assert.equal(Number(listed[1]), interceptedFeatures.length,
      'SECURITY.md feature count');
    assert.deepEqual(backticked(listed[2]), interceptedFeatures,
      'SECURITY.md lists the intercepted features in order');

    // The tab frame's allow delegation: prompted features with a
    // Permissions-Policy name are delegated to 'self' alongside the
    // unprompted ones; the six prompted features without such a name
    // are absent, controlled by the prompt alone.
    const tabModel = withoutComments(read('public/assets/js/container/tab-model.js'));
    const allow = codeMatchOne(tabModel, /var TAB_ALLOW_ENTRIES = Object\.freeze\(\[([\s\S]*?)\]\);/, 'TAB_ALLOW')[1];
    const delegated = literalEntries(allow, /^[a-z0-9-]+ '(?:self|none)'$/,
      'TAB_ALLOW_ENTRIES')
      .filter((e) => e.endsWith(" 'self'"))
      .map((e) => e.slice(0, -" 'self'".length));
    const noPolicyName = backticked(
      matchOne(security, /Six prompted features \(([^)]+)\) have no `Permissions-Policy` name/, 'features without a policy name')[1]
    );
    assert.equal(noPolicyName.length, 6, 'SECURITY.md names six features without a policy name');
    const unprompted = backticked(
      matchOne(security, /^- `fullscreen`.*are delegated without the dialog/m, 'unprompted delegated features')[0]
    );
    const expectedDelegated = [
      ...features.filter((f) => !noPolicyName.includes(f)),
      ...unprompted,
    ].sort();
    assert.deepEqual([...delegated].sort(), expectedDelegated, 'TAB_ALLOW self delegation');
    for (const f of noPolicyName) assert.ok(features.includes(f), `${f} is a prompted feature`);

    // The patch's intercepted set, extracted from the places a
    // request's features are derived: fixedFeatures([...]) tables,
    // confirmAll([...]) / confirmPermission([...]) calls, the
    // `features: [...]` of a derived request object, the media
    // constraints' pushItem(features, '...'), the credential derivation's
    // returned lists, and the literal list a gated(...) call is
    // handed. A feature named only in a comment, an error message,
    // or the permission-policy comparisons is not intercepted, so
    // those mentions do not count; a derivation in a new form is
    // not read either, and fails the set equality below as a
    // missing feature until this reader learns the form.
    // (withoutComments is not a parser; a comment marker inside a
    // string would cut the rest of that line, which can only hide
    // a name, never invent one.)
    const patch = withoutComments(read('public/assets/js/container/scramjet-patch.js'));
    const intercepted = new Set();
    const addList = (list) => { for (const name of quoted(list)) intercepted.add(name); };
    for (const m of patch.matchAll(/fixedFeatures\(\[([^\]]*)\]\)/g)) addList(m[1]);
    for (const m of patch.matchAll(/confirm(?:All|Permission)\(\[([^\]]*)\]/g)) addList(m[1]);
    for (const m of patch.matchAll(/features: \[([^\]]*)\]/g)) addList(m[1]);
    for (const m of patch.matchAll(/pushItem\(features, '([^']+)'\)/g)) intercepted.add(m[1]);
    const credentialDerivation = patch.slice(
      patch.indexOf('var credentialFeatures'),
      patch.indexOf('var credentialArgs')
    );
    assert.ok(credentialDerivation.length > 0, 'the credential feature derivation is where this reader looks');
    for (const m of credentialDerivation.matchAll(/return \[([\s\S]*?)\];/g)) {
      // The returned list may branch on the ceremony kind
      // (kind === 'get' ? ... : ...); the compared kind is not a
      // feature name.
      addList(m[1].replace(/\w+ === '[^']+'/g, ''));
    }
    for (const m of patch.matchAll(
      /gated\(this, [^,]+,\s*callFn\(arraySlice, arguments\), \[([^\]]*)\]/g
    )) addList(m[1]);
    assert.deepEqual(
      [...intercepted].sort(),
      [...interceptedFeatures].sort(),
      'the patch intercepts exactly the config features but idle-detection'
    );

    // The prompt phrases and the settings labels cover exactly the list.
    for (const [file, table] of [
      ['public/assets/js/ui/permission-dialog.js', 'FEATURE_PHRASES'],
      ['public/assets/js/pages/settings.js', 'FEATURE_LABELS'],
    ]) {
      const body = codeMatchOne(read(file), new RegExp(`var ${table} = \\{([\\s\\S]*?)\\n  \\};`), table)[1];
      const keys = [...body.matchAll(/'([a-z-]+)':/g)].map((m) => m[1]);
      assert.deepEqual(keys, features, `${table} in ${file}`);
    }
  });

  it('CONS-T3: permission caps, timeout, cooldown, and guard match SECURITY.md', () => {
    const security = read('SECURITY.md');
    const container = read('public/assets/js/container/container.js');
    const bridge = read('public/assets/js/container/bridge-proxy.js');
    const dialog = read('public/assets/js/ui/permission-dialog.js');
    const schema = read('public/assets/js/common/settings/schema.js');
    const config = read('public/assets/js/common/config.js');

    const maxFeatures = propertyNumber(config, 'MAX_PERMISSION_FEATURES');
    statedOnce(security, `a feature list of at most ${maxFeatures} entries`, 'SECURITY.md feature-list cap');

    const inFlight = numericConstant(bridge, 'MAX_PERMISSION_IN_FLIGHT');
    const perTab = numericConstant(bridge, 'MAX_PERMISSION_PER_TAB');
    statedOnce(security,
      `In-flight requests are capped (${inFlight} overall, ${perTab} per tab)`,
      'SECURITY.md in-flight caps');

    const queue = numericConstant(container, 'MAX_PERMISSION_QUEUE');
    statedOnce(security,
      `at most ${queue} distinct requests are showing or queued`,
      'SECURITY.md queue cap');

    const timeoutSeconds = numericConstant(container, 'PERMISSION_DIALOG_TIMEOUT_MS') / 1000;
    statedOnce(security, `left unanswered for ${timeoutSeconds} seconds`, 'SECURITY.md dialog timeout');

    const cooldownMinutes = numericConstant(container, 'PERMISSION_BLOCK_COOLDOWN_MS') / 60000;
    statedOnce(security, `starts a ${cooldownMinutes}-minute cooldown`, 'SECURITY.md block cooldown');

    const maxGrants = numericConstant(schema, 'MAX_PERMISSIONS');
    statedOnce(security, `At most ${maxGrants} entries are stored`, 'SECURITY.md stored-grant cap');

    // The activation guard is one shared interval
    // (common/config.js): the permission dialog and the
    // external-scheme toast both read it from there, so the
    // number SECURITY.md states covers both and neither module
    // restates it.
    const guardMs = propertyNumber(config, 'ACTIVATION_GUARD_MS');
    statedOnce(security, `ignore activation for ${guardMs} ms`, 'SECURITY.md activation guard');
    assert.ok(codeIncludes(dialog, 'C.ACTIVATION_GUARD_MS'),
      'permission-dialog.js reads the shared activation guard');
    assert.ok(codeIncludes(container, 'C.ACTIVATION_GUARD_MS'),
      'container.js reads the shared activation guard');
    assert.ok(!/\b(?:GRANT|CONFIRM)_GUARD_MS\b/.test(withoutComments(dialog + container)),
      'no module restates the activation guard');

    const backgroundSeconds = numericConstant(container, 'PERMISSION_BACKGROUND_TIMEOUT_MS') / 1000;
    statedOnce(security, `waits at most ${backgroundSeconds} seconds`, 'SECURITY.md background-request wait');

    const grantDays = numericConstant(schema, 'PERMISSION_TTL_MS') / (24 * 60 * 60 * 1000);
    statedOnce(security, `for ${grantDays} days from when it was saved`, 'SECURITY.md grant lifetime');
    // README.md carries the conclusions and points at the one
    // home for the numbers; the reference itself is pinned so it
    // cannot rot away silently.
    // A reference, not a number: it may stand wherever the
    // conclusions are drawn, so presence is the pin.
    assert.ok(read('README.md').includes('[SECURITY.md](SECURITY.md#site-permissions)'),
      'README.md references the SECURITY.md permission numbers');
    statedOnce(security, '## Site permissions',
      'the referenced section exists');

    // scramjet-patch.js runs in the page realm and cannot read
    // common/config.js, so it restates the permission-detail caps
    // as its own constants; the restated values must stay the
    // config values, or the page-side cleaning and the shell-side
    // validation would disagree about what a valid detail is.
    const patch = read('public/assets/js/container/scramjet-patch.js');
    const configCap = (name) => propertyNumber(config, name);
    assert.equal(
      numericConstant(patch, 'DETAIL_MAX_STRING'),
      configCap('MAX_PERMISSION_ORIGIN'),
      'patch DETAIL_MAX_STRING restates MAX_PERMISSION_ORIGIN'
    );
    assert.equal(
      numericConstant(patch, 'DETAIL_MAX_LIST'),
      configCap('MAX_PERMISSION_DETAIL_LIST'),
      'patch DETAIL_MAX_LIST restates MAX_PERMISSION_DETAIL_LIST'
    );
    assert.equal(
      numericConstant(patch, 'DETAIL_MAX_ITEM'),
      configCap('MAX_PERMISSION_DETAIL_ITEM'),
      'patch DETAIL_MAX_ITEM restates MAX_PERMISSION_DETAIL_ITEM'
    );
  });

  it('CONS-T6: the headline numbers the documents state match the code, and the bridge surface is the pinned one', () => {
    const readme = read('README.md');
    const security = read('SECURITY.md');
    const upstream = read('vendor/scramjet/UPSTREAM.md');
    const config = read('public/assets/js/common/config.js');
    const configValue = (name) => propertyNumber(config, name);

    // The numbers a user or operator reads first: the tab cap,
    // the Node floor and quickstart
    // port (CONS-T8 pins the configuration table's port), and the
    // Scramjet version vendor/scramjet/UPSTREAM.md records.
    statedOnce(readme,
      `at most ${configValue('DEFAULT_MAX_TABS')} by default, configurable in Settings from ${configValue('MIN_MAX_TABS')} to ${configValue('MAX_TABS')}`,
      'README.md tab cap');
    const pkg = JSON.parse(read('package.json'));
    const nodeFloor = matchOne(pkg.engines.node, />=(\d+)(?![\d.])/, 'engines floor')[1];
    statedOnce(readme, `Requires Node.js ${nodeFloor} or later.`,
      'README.md Node floor matches engines');
    statedOnce(readme,
      `npm start          # http://localhost:${readConfig({}).port}`,
      'README.md quickstart address matches the default port');
    const scramjetVersion = matchOne(
      upstream, /@mercuryworkshop\/scramjet@([0-9]+\.[0-9]+\.[0-9]+)/, 'vendored Scramjet version'
    )[1];
    statedOnce(readme,
      `Scramjet](https://github.com/MercuryWorkshop/scramjet) v${scramjetVersion} `,
      'README.md Scramjet version matches vendor/scramjet/UPSTREAM.md');
    // Each vendored MercuryWorkshop package's version is
    // restated in vendor/scramjet/UPSTREAM.md - in the
    // source table and again beside its tarball integrity
    // value (the wisp source line and the integrity table,
    // proxy-transports
    // in each bundle's bundled-package rows) - and the
    // restatements must agree: an update that moved one
    // and not the other would fetch the old tarball to
    // three-way merge against, or record the new version
    // beside the old integrity value. The other bundled
    // packages are not judged here: two versions of one
    // stand in that table legitimately, one per bundle
    // copy (entities, domelementtype).
    const vendoredVersions = new Map();
    for (const m of upstream.matchAll(
      /(@mercuryworkshop\/[a-z-]+)@([0-9]+\.[0-9]+\.[0-9]+)/g)) {
      if (!vendoredVersions.has(m[1])) {
        vendoredVersions.set(m[1], new Set());
      }
      vendoredVersions.get(m[1]).add(m[2]);
    }
    assert.ok(vendoredVersions.size > 0,
      'vendored package versions were read');
    for (const [name, versions] of vendoredVersions) {
      assert.equal(versions.size, 1,
        `${name} is stated at one version in ` +
        `vendor/scramjet/UPSTREAM.md, not ${[...versions].join(' and ')}`);
    }

    // The user-facing caps README.md states for the saved
    // pages, suggestions, history list, New Tab groups, and
    // custom engines, each derived from the constant that
    // enforces it (common/config.js, or the one module that
    // owns the bound): a cap changed in code without the
    // sentence, or the sentence without the code, fails here
    // instead of drifting.
    const store = read('public/assets/js/common/settings/store.js');
    const savedLimit = numericConstant(
      read('public/assets/js/pages/newtab.js'), 'SAVED_LIMIT');
    const zoomLevels = codeMatchOne(config,
      /ZOOM_LEVELS: Object\.freeze\(\[([\d,\s]+)\]\)/, 'ZOOM_LEVELS')[1]
      .split(',').map((level) => level.trim()).filter(Boolean);
    for (const [phrase, label] of [
      [`bookmarks (at most ${configValue('MAX_BOOKMARKS')},`, 'bookmark cap'],
      [`restoring closed tabs (the last ${
        numericConstant(store, 'MAX_CLOSED_TABS')} distinct addresses`,
        'stored closed-tab cap'],
      [`the download list (the last ${
        numericConstant(store, 'MAX_DOWNLOADS')} downloads started`,
        'download-list cap'],
      [`longer than ${configValue('MAX_STORED_URL')} characters are never stored`,
        'stored-address cap'],
      [`the last ${configValue('MAX_CLOSED_STACK')} close actions can be reopened`,
        'reopen-stack cap'],
      [`The saved session holds at most ${configValue('MAX_TABS')} tabs in all`,
        'saved-session cap'],
      [`suggestions (at most ${configValue('MAX_SUGGESTIONS')};`,
        'suggestion cap'],
      [`the ${configValue('MAX_HISTORY_LIST_ENTRIES')} most recent matches per tab`,
        'history search cap'],
      [`a ${configValue('MAX_HISTORY_LIST_ENTRIES')}-entry window`,
        'history window cap'],
      [`lists up to ${savedLimit} saved pages per group`, 'New Tab group cap'],
      [`only when a group holds more than ${savedLimit}`, 'New Tab see-all cap'],
      [`A tab's history holds at most ${
        configValue('MAX_TAB_HISTORY_ENTRIES')} entries`,
        'tab-history cap'],
      [`Custom engines can be added (at most ${
        configValue('MAX_CUSTOM_ENGINES')}; name at most ${
        configValue('MAX_ENGINE_NAME')} characters; template at most ${
        configValue('MAX_ENGINE_TEMPLATE')} characters`,
        'custom-engine caps'],
      // The reopen cap is restated in the Tabs and limitations
      // prose; each restatement is pinned in its own words, so
      // none drifts behind the one above.
      [`reopen stack holds the last ${
        configValue('MAX_CLOSED_STACK')} close actions`,
        'reopen-stack cap restated'],
      [`for the last ${configValue('MAX_CLOSED_STACK')} close actions ` +
        'with no total size bound', 'reopen-stack cap restated again'],
      [`At most ${configValue('MAX_FIND_MATCHES')} matches are ` +
        'highlighted and counted', 'find match cap'],
      [`The query is at most ${configValue('MAX_FIND_QUERY')} characters`,
        'find query cap'],
      [`Page zoom steps through ${zoomLevels.slice(0, -1).join(', ')} ` +
        `and ${zoomLevels.at(-1)}%`, 'zoom levels'],
      [`stops treating the load as loading after ${
        configValue('LOADING_TIMEOUT_MS') / 1000} seconds`,
        'loading timeout'],
    ]) {
      statedOnce(readme, phrase, `README.md ${label}`);
    }

    const mib = (bytes) => bytes / (1024 * 1024);
    // The socket sizing README.md provisions from: the breakdown
    // follows from the standard-profile caps, and the stated
    // file-descriptor limit exceeds the socket total. The figure
    // itself is provisioning guidance, so the inequality is what
    // is pinned, not the figure.
    const limits = resolveLimits('standard');
    const sockets = limits.maxHttpConnections + 2 * limits.maxWispConnectionsTotal
      + limits.streamLimitGlobal + limits.connectingLimitGlobal;
    // Each breakdown stands with its profile named, so the
    // two same-shaped breakdowns are told apart.
    statedOnce(readme,
      'For the `standard` profile that is ' +
      `${grouped(limits.maxHttpConnections)} + 2\u00d7${grouped(limits.maxWispConnectionsTotal)} + ` +
      `${grouped(limits.streamLimitGlobal)} + ${grouped(limits.connectingLimitGlobal)} = ${grouped(sockets)} sockets`,
      'README.md socket total follows from the caps');
    const small = resolveLimits('small');
    const smallSockets = small.maxHttpConnections
      + 2 * small.maxWispConnectionsTotal
      + small.streamLimitGlobal + small.connectingLimitGlobal;
    statedOnce(readme,
      'For `LIMIT_PROFILE=small` it is ' +
      `${grouped(small.maxHttpConnections)} + 2\u00d7${grouped(small.maxWispConnectionsTotal)} + ` +
      `${grouped(small.streamLimitGlobal)} + ${grouped(small.connectingLimitGlobal)} = ${grouped(smallSockets)} sockets`,
      'README.md small-profile socket total follows from the caps');
    // The Configuration table's small-profile row restates the
    // same profile in short form.
    statedOnce(readme,
      `(${grouped(small.maxWispConnectionsTotal)} Wisp connections, ` +
      `${grouped(small.streamLimitGlobal)} upstream streams, ` +
      `${mib(small.globalByteBudget)} MiB queued bytes overall — the connection, ` +
      'stream, connecting, and queued-byte caps scaled down, the rate-limit ' +
      `bucket tables at their fixed capacity; about ${grouped(smallSockets)} ` +
      'sockets by the sizing formula',
      'README.md configuration row follows from the small profile');
    // Every stated file-descriptor limit, in the order
    // README.md states them (Deploying standard, Deploying
    // small, the Configuration row's small): each exceeds its
    // profile's socket total.
    const fdLimits = [...readme.matchAll(
      /file-descriptor limit of at least ([\d,]+)/g)]
      .map((m) => Number(m[1].replaceAll(',', '')));
    assert.deepEqual(
      fdLimits.map((fd, i) => fd > [sockets, smallSockets, smallSockets][i]),
      [true, true, true],
      `the stated file-descriptor limits (${fdLimits}) exceed their socket totals`);
    // The queued-byte pause threshold the same paragraph
    // restates for both profiles is the global byte budget
    // each profile carries (SECURITY.md's statement of it is
    // pinned with the operational caps below).
    statedOnce(readme,
      `Counted queued bytes pause producers at ${mib(limits.globalByteBudget)} ` +
      `MiB overall (\`small\`: ${mib(small.globalByteBudget)} MiB)`,
    'README.md queued-byte pause threshold follows from the profiles');

    // The operational caps SECURITY.md states, derived from the
    // standard profile and the per-connection Wisp options they
    // restate: a cap changed in code without the sentence (or
    // the reverse) fails here instead of drifting.
    statedOnce(security,
      `Streams are capped at ${wispOptions.stream_limit_total} per connection and ` +
      `${wispOptions.stream_limit_per_host} per host on one connection, with aggregate ` +
      `budgets of ${limits.streamLimitPerClient} streams per client, ` +
      `${limits.streamLimitPerHostPerClient} per client and destination host, and ` +
      `${limits.streamLimitGlobal} overall.`,
    'SECURITY.md stream caps follow from the limits');
    statedOnce(security,
      `connecting budget of ${limits.connectingLimitPerClient} units per client and ` +
      `${limits.connectingLimitGlobal} overall`,
    'SECURITY.md connecting caps follow from the limits');
    statedOnce(security,
      `${mib(wispOptions.connection_byte_budget)} MiB per connection`,
      'SECURITY.md per-connection queued-byte budget follows from the limits');
    statedOnce(security,
      `${mib(limits.clientByteBudget)} MiB per client, and ` +
      `${mib(limits.globalByteBudget)} MiB overall`,
      'SECURITY.md queued-byte budgets follow from the limits');
    statedOnce(security,
      `for ${wispOptions.idle_timeout_ms / 60000} minutes is closed`,
    'SECURITY.md idle close follows from the Wisp options');
    // The transport limits README.md restates: the idle close,
    // the redirect-chain stop and the per-worker relayed-
    // socket cap follow from the constants
    // that enforce them (the Wisp options above, the service
    // worker's chain limit, the patch's relay cap); the
    // first-headers deadline and the header-block size are
    // the vendored transport's own, stated in README.md alone
    // and pinned as stated, like the bucket limit below.
    statedOnce(readme,
      `the stream itself is closed after ` +
      `${wispOptions.idle_timeout_ms / 60000} minutes without bytes moving`,
    'README.md idle close follows from the Wisp options');
    const redirectLimit = numericConstant(
      read('public/scramjet/sw.js'), 'REDIRECT_CHAIN_LIMIT');
    statedOnce(readme,
      `a navigation redirect chain is stopped at redirect ${redirectLimit} ` +
      `with an error page, so a legitimate chain of ${redirectLimit} or ` +
      'more redirects does not reach its end',
    'README.md redirect-chain stop follows from the service worker');
    const relaySockets = numericConstant(
      read('public/assets/js/container/scramjet-patch.js'),
      'MAX_RELAY_SOCKETS');
    statedOnce(readme,
      `At most ${relaySockets} relayed sockets stand at once per worker`,
    'README.md relayed-socket cap follows from the patch');
    statedOnce(readme,
      'a response must start (first headers) within 30 seconds',
    'README.md first-headers deadline as stated');
    statedOnce(readme,
      'a header block over about a hundred kilobytes fails',
      'README.md header-block size as stated');
    // The storage-bucket name limit is the platform's, not a
    // constant this code enforces (the feature is withheld
    // because the limit is too short to namespace by origin):
    // pinned as stated, so changing the figure is a
    // deliberate edit here too.
    statedOnce(security, 'a bucket name is at most 63 characters',
      'SECURITY.md storage-bucket name limit as stated');
    // The reach-technique count SECURITY.md states is the
    // count the probing spec builds its expected map over,
    // and the blocked count is that less the techniques the
    // spec records as reaching the container.
    const reachSpec = read('test/specs/security/reach-paths.spec.mjs');
    const reachCount = Number(codeMatchOne(reachSpec,
      /Array\.from\(\{ length: (\d+) \}/, 'reach technique count')[1]);
    const reached = codeMatchOne(reachSpec,
      /const REACHED = new Set\(\[([^\]]*)\]\);/, 'REACHED set')[1]
      .split(',').filter((entry) => entry.trim() !== '').length;
    statedOnce(security,
      `of the ${reachCount} reach techniques probed in ` +
      `\`test/specs/security/reach-paths.spec.mjs\`, ` +
      `${reachCount - reached} are blocked`,
    'SECURITY.md reach-technique count follows from the probing spec');

    // The operator-facing safety claims and the remaining
    // counted claims, each derived from the code or list that
    // owns it, in digits so statedOnce judges them: the local
    // mode bind and trusted-proxy refusal (config.js), the
    // usage exit both entry points share, the graceful-
    // shutdown signal list (lifecycle.js), the inline-handler
    // share of the reach techniques (the probing spec's ran
    // map), the libcurl patch items and their comments (the
    // vendor list and libcurl.js itself; the per-item
    // span distribution in the same phrase is pinned as
    // stated, as no code records which comment belongs to
    // which item), the parts of the check script
    // (package.json), the CIDR prefix digit range
    // (ip-address.js), and the pinned-port refusal condition
    // (test/run-all.mjs refuses a parallel batch of more
    // than 1). The native window routes have no code list
    // behind their count, so that phrase is pinned as
    // stated, like the bucket limit below.
    const configCode = read('src/server/config.js');
    const localHost = codeMatchOne(configCode,
      /local \? '([^']+)' : undefined/, 'local mode default host')[1];
    statedOnce(readme,
      `Loopback only (\`${localHost}\` by default;`,
      'README.md local mode bind follows from config.js');
    const localTrustedProxy = codeMatchOne(configCode,
      /'TRUSTED_PROXY must be (\d+) in local mode'/,
      'local mode trusted-proxy refusal')[1];
    statedOnce(readme,
      `\`TRUSTED_PROXY\` must be ${localTrustedProxy} in local mode`,
      'README.md local mode trusted-proxy follows from config.js');
    const usageExits = ['index.js', 'scripts/start-local.mjs'].map((f) =>
      codeMatches(read(f), /process\.exit\((\d+)\)/g).map((m) => m[1]));
    assert.deepEqual(usageExits, [[usageExits[0][0]], [usageExits[0][0]]],
      'both entry points exit with the one usage code');
    statedOnce(readme,
      `exit code ${usageExits[0][0]}, and the server does not start`,
      'README.md usage exit code follows from the entry points');
    const shutdownSignals = codeMatches(read('src/server/lifecycle.js'),
      /proc\.on\('(SIG[A-Z0-9]+)', \(\) => shutdown\(0, 'second signal'\)\)/g)
      .map((m) => m[1]);
    assert.ok(shutdownSignals.length > 1, 'shutdown signals read');
    statedOnce(readme,
      'The process shuts down gracefully on ' +
      `${shutdownSignals.slice(0, -1).join(', ')} and ` +
      `${shutdownSignals.at(-1)}:`,
      'README.md shutdown signals follow from lifecycle.js');
    const handlerCount = [...codeMatchOne(reachSpec,
      /seen\.ran, \{([^}]*)\}/, 'reach handler map')[1]
      .matchAll(/\d+:/g)].length;
    statedOnce(security,
      `${handlerCount} of the probed techniques are inline handler code`,
      'SECURITY.md inline-handler count follows from the probing spec');
    const patchList = upstream.slice(
      upstream.indexOf('Patches applied to `libcurl.js`'),
      upstream.indexOf('## Wisp server'));
    const patchItems = [...patchList.matchAll(/^\d+\. /gm)].length;
    const patchComments =
      read('public/scramjet/libcurl.js').split('Yoroxy patch').length - 1;
    statedOnce(upstream,
      `${patchItems} items, marked with ${patchComments} ` +
      '`Yoroxy patch` comments (item 7 spans 3, item 9 2, ' +
      'item 15 3, item 17 2, item 18 2)',
      'vendor/scramjet/UPSTREAM.md libcurl patch counts follow from the list and bundle');
    statedOnce(upstream, `re-apply all ${patchItems} patches`,
      'vendor/scramjet/UPSTREAM.md libcurl patch count restated follows from the list');
    const checkParts =
      JSON.parse(read('package.json')).scripts.check.split(' && ').length;
    statedOnce(readme, `the ${checkParts} parts of \`check\``,
      'README.md check parts follow from package.json');
    const prefixDigits = codeMatchOne(read('src/server/ip-address.js'),
      /\/\(\\d\{(\d+),(\d+)\}\)\$/, 'CIDR prefix digit range');
    statedOnce(readme,
      `${prefixDigits[1]} to ${prefixDigits[2]} decimal digits, ` +
      'so `/08` is accepted',
      'README.md CIDR prefix digits follow from ip-address.js');
    statedOnce(security,
      'the 2 native window routes below (`window[index]`, and in ' +
      'Firefox a parser-inserted named child) excepted',
      'SECURITY.md native window routes as stated');
    statedOnce(security, '- 2 window routes stand native.',
      'SECURITY.md native window routes restated as stated');
    statedOnce(readme,
      '(pin the test server ports, refused when the parallel ' +
      'batch holds more than 1 spec file; free ports by default)',
      'README.md pinned-port refusal as stated');
    // Two script comments stating a number their code owns:
    // the bundle hash length (static-dirs.js) the build
    // header restates, and the Public Suffix List fetch
    // timeout the update script's comment states in seconds
    // beside the millisecond signal. Either side moving
    // alone fails; both moving together is the deliberate
    // change, so neither value is pinned here.
    const hashLength = numericConstant(
      read('src/server/static-dirs.js'), 'VERSION_HASH_LENGTH');
    assert.ok(read('scripts/build-assets.mjs').includes(
      `first ${hashLength} hex digits of the bundle's SHA-256`),
    'build-assets.mjs hash length follows from static-dirs.js');
    const pslScript = read('scripts/update-public-suffix.mjs');
    const pslTimeoutSeconds = Number(matchOne(pslScript,
      /\/\/ (\d+) seconds \(a design choice\) bounds the whole fetch/,
      'Public Suffix List fetch timeout comment')[1]);
    assert.equal(
      Number(codeMatchOne(pslScript,
        /AbortSignal\.timeout\(([\d_]+)\)/,
        'Public Suffix List fetch timeout')[1].replaceAll('_', '')),
      pslTimeoutSeconds * 1000,
      'update-public-suffix.mjs timeout follows its stated seconds');

    // The shutdown graces README.md states for the operator
    // sizing a supervisor's stop period, derived from the
    // constants that enforce them, and the development Node
    // floor, derived from the lint toolchain's engines range
    // as the lockfile records it.
    const closeGrace = numericConstant(
      read('src/server/wisp-gateway.js'), 'SHUTDOWN_CLOSE_GRACE_MS') / 1000;
    const forceExit = numericConstant(
      read('src/server/lifecycle.js'), 'FORCE_EXIT_MS') / 1000;
    statedOnce(readme,
      `Wisp connections are closed and given ${closeGrace} seconds before being cut`,
    'README.md shutdown close grace follows from the gateway');
    statedOnce(readme, `forced after ${forceExit} seconds`,
      'README.md forced-exit budget follows from the lifecycle');
    statedOnce(readme,
      `more than the ${forceExit}-second forced-exit budget`,
      'README.md forced-exit budget restated follows from the lifecycle');
    const lockPackages = JSON.parse(read('package-lock.json')).packages;
    const eslintEngines = lockPackages['node_modules/eslint'].engines.node;
    const devFloor = matchOne(eslintEngines, /\^22\.(\d+)\.0/,
      'eslint engines 22-line floor')[1];
    const devNext = matchOne(eslintEngines, />=(\d+)$/,
      'eslint engines next line')[1];
    statedOnce(readme,
      `Development requires Node.js 22.${devFloor} or later in the 22 line, ` +
      `or ${devNext} or later`,
    'README.md development Node floor follows from the lint toolchain');
    // No other development package's engines range stands
    // above that floor: the sentence is derived from eslint's
    // range alone, so a devDependency whose range excluded
    // 22.<floor> or <next>.0 would leave it stating a Node
    // the toolchain does not admit, with nothing failing.
    // Each dev entry's range as the lockfile records it must
    // admit both floor versions. The comparator forms judged
    // are the ones the lockfile carries (>=, ^, a bare major,
    // and || between alternatives); a form outside them fails
    // here rather than passing unread.
    const admits = (range, version) => range.split('||').some((alternative) =>
      alternative.trim().replace(/(\^|>=)\s+/g, '$1')
        .split(/\s+/).every((comparator) => {
          const m = /^(\^|>=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(comparator);
          assert.ok(m, `engines comparator ${JSON.stringify(comparator)} ` +
            `in ${JSON.stringify(range)} is not a form this check reads`);
          const [, op, major, minor, patch] = m;
          const bound = [Number(major), Number(minor ?? 0), Number(patch ?? 0)];
          let order = 0;
          for (let i = 0; i < 3 && order === 0; i++) {
            order = version[i] - bound[i];
          }
          const atLeastBound = order >= 0;
          if (op === '>=') return atLeastBound;
          if (op === '^') {
            assert.ok(bound[0] > 0,
              `engines comparator ${JSON.stringify(comparator)} ` +
              'is not a form this check reads');
            return version[0] === bound[0] && atLeastBound;
          }
          assert.ok(minor === undefined,
            `engines comparator ${JSON.stringify(comparator)} ` +
            'is not a form this check reads');
          return version[0] === bound[0];
        }));
    for (const [name, entry] of Object.entries(lockPackages)) {
      if (!entry.dev || !entry.engines?.node) continue;
      for (const version of [[22, Number(devFloor), 0],
        [Number(devNext), 0, 0]]) {
        assert.ok(admits(entry.engines.node, version),
          `${name} engines ${JSON.stringify(entry.engines.node)} does not ` +
          `admit Node ${version.join('.')}, the development floor ` +
          'README.md states');
      }
    }

    // The browser floor README.md states is the build's target
    // list, spelled as browser names.
    const browserNames = { chrome: 'Chrome', firefox: 'Firefox', safari: 'Safari' };
    const targets = quoted(codeMatchOne(
      read('scripts/build-assets.mjs'),
      /const BROWSER_TARGET = \[([^\]]+)\];/, 'BROWSER_TARGET')[1])
      .map((target) => {
        const m = matchOne(target, /^([a-z]+)([\d.]+)$/, 'browser target');
        assert.ok(browserNames[m[1]], `README.md spelling for ${target}`);
        return `${browserNames[m[1]]} ${m[2]}+`;
      });
    statedOnce(readme,
      `The build targets ${targets.slice(0, -1).join(', ')}, and ${targets.at(-1)}.`,
    'README.md browser floor matches BROWSER_TARGET');
    // The page-zoom Firefox floor is the platform's (the CSS
    // zoom property's first Firefox release), stated in
    // README.md alone and pinned as stated like the bucket
    // limit above; the range below it starts at the build's
    // Firefox target, derived with the floor above.
    const firefoxTarget = targets.find((target) => target.startsWith('Firefox '))
      .slice('Firefox '.length, -1);
    statedOnce(readme,
      'Firefox 126 and later scale the page; ' +
      `in Firefox ${firefoxTarget}–125 the level is shown`,
    'README.md page-zoom Firefox floor as stated');

    // Operational figures the documents state in prose, each
    // derived from the code that enforces it: the stepped
    // per-client cap's fill thresholds and divisors
    // (limits.js effectiveCap), the byte-rate burst's seconds
    // of rate (rate-limit.js), the thread-pool default and cap
    // the DNS submission bound follows (net.js), the near-miss
    // edit distance (config.js), the suggestion page step and
    // the tab-position digit range (address-suggestions.js,
    // shortcut-keys.js), and the built-in engine and internal
    // page lists (schema.js, url-utils.js). Stated in digits
    // and fractions, so statedOnce's number-generalised shape
    // judges them like the caps above; a word-number
    // restatement ("burst of two seconds") is prose this
    // reader does not judge, which is why these stand in
    // digits in the documents.
    // The connection-rate refill SECURITY.md's flooding
    // measurement compares its churn rate against, derived
    // from the bucket create-server.js defaults to. The
    // measured flooding figures around it are that setup's
    // evidence and are not pinned; this refill is the one
    // number in the sentence the code owns.
    const refill = codeMatchOne(read('src/server/create-server.js'),
      /DEFAULT_RATE_LIMIT = Object\.freeze\(\{ capacity: \d+, refillPerSecond: (\d+) \}\)/,
      'connection-rate refill')[1];
    statedOnce(security,
      `stayed under its ${refill}-per-second refill`,
      'SECURITY.md connection-rate refill follows from create-server.js');
    const capFn = matchOne(withoutComments(read('src/server/limits.js')),
      /export function effectiveCap\([\s\S]*?\n\}/, 'effectiveCap')[0];
    const capThresholds = [...capFn.matchAll(/fill < ([\d.]+)/g)]
      .map((m) => Number(m[1]));
    const capDivisors = [...capFn.matchAll(/cap \/ (\d+)/g)]
      .map((m) => Number(m[1]));
    assert.equal(capThresholds.length, 3, 'effectiveCap thresholds read');
    assert.equal(capDivisors.length, 3, 'effectiveCap divisors read');
    const fraction = (x) => {
      const decimals = String(x).split('.')[1]?.length ?? 0;
      let num = Math.round(x * 10 ** decimals);
      let den = 10 ** decimals;
      for (let d = 2; d <= num; d++) {
        while (num % d === 0 && den % d === 0) { num /= d; den /= d; }
      }
      return `${num}/${den}`;
    };
    statedOnce(readme,
      `at ${fraction(capThresholds[0])} full, 1/${capDivisors[0]} the cap; ` +
      `at ${fraction(capThresholds[1])}, 1/${capDivisors[1]}; ` +
      `at ${fraction(capThresholds[2])}, 1/${capDivisors[2]}; ` +
      'each stepped cap is rounded up to a whole connection ' +
      'and never below 1',
      'README.md stepped cap follows from effectiveCap');
    const burstSeconds = codeMatchOne(read('src/server/rate-limit.js'),
      /burstBytes = bytesPerSecond \* (\d+)/, 'byte-rate burst')[1];
    statedOnce(readme, `A burst of ${burstSeconds} seconds' worth`,
      'README.md byte-rate burst follows from rate-limit.js');
    const netCode = read('src/server/wisp/server/net.js');
    const poolDefault = codeMatchOne(netCode,
      /\? Number\(threadpool_size\)\s*: (\d+);/, 'thread-pool default')[1];
    const poolCap = codeMatchOne(netCode,
      /Math\.min\((\d+), pool\)/, 'thread-pool cap')[1];
    statedOnce(readme,
      `(${poolDefault} by default, capped at ${poolCap}); ` +
      `any other spelling is treated as ${poolDefault}`,
      'README.md thread-pool sizing follows from net.js');
    statedOnce(security,
      `(${poolDefault} by default, capped at ${poolCap}; ` +
      `any other spelling is treated as ${poolDefault} for the bound`,
      'SECURITY.md thread-pool sizing follows from net.js');
    const nearMissEdits = codeMatchOne(read('src/server/config.js'),
      /edits \+ \(a\.length - i\) \+ \(b\.length - j\) <= (\d+)/,
      'near-miss edit distance')[1];
    statedOnce(readme, `it is ${nearMissEdits} letter out from a known name`,
      'README.md near-miss distance follows from config.js');
    const pageStep = codeMatchOne(
      read('public/assets/js/common/address-suggestions.js'),
      /key === 'PageDown'\s*\? Math\.min\(last, \(index < 0 \? 0 : index\) \+ (\d+)\)/,
      'suggestion page step')[1];
    statedOnce(readme, `PageUp / PageDown by ${pageStep}`,
      'README.md suggestion page step follows from address-suggestions.js');
    const digitRange = codeMatchOne(
      read('public/assets/js/common/shortcut-keys.js'),
      /\/\^Digit\[(\d)-(\d)\]\$\//, 'tab-position digit range');
    statedOnce(readme,
      `Alt+${digitRange[1]}\u2013${Number(digitRange[2]) - 1} activate a tab ` +
      `by position, Alt+${digitRange[2]} the last tab`,
      'README.md tab-position keys follow from shortcut-keys.js');
    const engineNames = [...codeMatchOne(
      read('public/assets/js/common/settings/schema.js'),
      /var BUILTIN_ENGINES = Object\.freeze\(\[([\s\S]*?)\]\);/,
      'BUILTIN_ENGINES')[1].matchAll(/name: '([^']+)'/g)]
      .map((m) => m[1]);
    statedOnce(readme, `Built in: ${engineNames.join(', ')}.`,
      'README.md built-in engines follow from schema.js');
    const internalNames = quoted(codeMatchOne(
      read('public/assets/js/common/url-utils.js'),
      /var INTERNAL_PAGE_NAMES = Object\.freeze\(\[([\s\S]*?)\]\);/,
      'INTERNAL_PAGE_NAMES')[1])
      .map((name) => (name === 'newtab' ? 'new tab' : name));
    const internalList = ['controller-host', ...internalNames];
    statedOnce(readme,
      'internal/        ' +
      `${internalList.slice(0, -1).join(', ')}, and ` +
      `${internalList.at(-1)} pages`,
      'README.md internal pages follow from url-utils.js');

    // The bridge surface: the SECURITY.md table, the object
    // bridge-proxy.js returns, and the exposure spec's pinned list
    // are one set, with no property hung on a bridge function and
    // the notify kinds the allow-list itself. This is the surface
    // a proxied page can reach, so it stays pinned in test:node
    // as well as in the browser exposure run.
    const exposure = read('test/specs/security/exposure.spec.mjs');
    const allowed = quoted(codeMatchOne(exposure, /const allowed = \[([\s\S]*?)\];/, 'bridge allowed list')[1]);
    const bridgeSection = matchOne(security, /## Bridge\n([\s\S]*?)\nValidation:/, 'SECURITY.md bridge section')[1];
    const tableNames = [...bridgeSection.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    assert.deepEqual([...tableNames].sort(), [...allowed].sort(),
      'SECURITY.md bridge table names the pinned surface');
    const bridgeProxy = read('public/assets/js/container/bridge-proxy.js');
    const bridgeKeys = codeMatchOne(
      bridgeProxy, /var bridge = \{([^}]*)\};/, 'bridge return object'
    )[1].split(',').map((part) => part.trim().split(':')[0].trim()).filter(Boolean);
    assert.deepEqual([...bridgeKeys].sort(), [...allowed].sort(),
      'bridge-proxy.js returns exactly the pinned bridge surface');
    const bridgeFn = `(?:${allowed.join('|')})`;
    const hung = codeMatches(bridgeProxy, new RegExp(
      `\\b${bridgeFn}\\s*(?:\\.\\s*[A-Za-z_$][\\w$]*|\\[[^\\]]*\\])\\s*` +
      '(?:[+\\-*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?![=>])' +
      `|\\b${bridgeFn}\\s*(?:\\.\\s*[A-Za-z_$][\\w$]*|\\[[^\\]]*\\])\\s*(?:\\+\\+|--)` +
      `|Object\\.(?:assign|defineProperty|defineProperties|setPrototypeOf)\\s*\\(\\s*${bridgeFn}\\b`
    ));
    assert.deepEqual(hung.map((m) => m[0]), [],
      'no property is hung on a bridge function in bridge-proxy.js');
    const noticeKinds = quoted(codeMatchOne(
      bridgeProxy, /\[('clipboard-write'[\s\S]*?)\]\s*\.forEach/,
      'NOTICE_KINDS list')[1]);
    const notifyRow = matchOne(
      bridgeSection, /^\| `notify` \| (.*) \|$/m, 'SECURITY.md notify row')[1];
    assert.deepEqual(
      [...notifyRow.matchAll(/`([^`]+)`/g)].map((m) => m[1]),
      noticeKinds, 'SECURITY.md notify kinds match NOTICE_KINDS');

    // The stored-address cap is restated where the page realm
    // cannot read config: both patch checks must restate the
    // config value, and both bridge download checks must read it
    // from config rather than restating it.
    const maxStoredUrl = configValue('MAX_STORED_URL');
    const patchCaps = codeMatches(
      read('public/assets/js/container/scramjet-patch.js'),
      /(?:externalHref|externalAction)\.length > ([0-9][0-9*_ ]*?)\s*(?:\)|\|\|)/g)
      .map((m) => productOf(m[1]));
    assert.deepEqual(patchCaps, [maxStoredUrl, maxStoredUrl],
      'scramjet-patch.js restates MAX_STORED_URL in both external-address checks');
    assert.equal(
      codeMatches(bridgeProxy, /req\.url\.length <= C\.MAX_STORED_URL/g).length, 2,
      'both bridge download checks cap the address at C.MAX_STORED_URL');
    assert.ok(
      !new RegExp(`\\b${maxStoredUrl}\\b`).test(withoutComments(bridgeProxy)),
      'bridge-proxy.js restates no stored-address cap literal');

    // The destination lists SECURITY.md enumerates - the built-in
    // blocked ports and the cloud metadata / platform endpoint
    // addresses - are the filter's own sets, derived here rather
    // than restated: a port or address added to the code and not
    // to the document (or the reverse) would leave the stated
    // boundary narrower or wider than the enforced one while
    // every behavioural check stayed green. Order is the
    // document's presentation, so the sets are compared sorted.
    const statedPorts = matchOne(security,
      /unauthenticated infrastructure APIs are denied: ([\d, and]+)\./,
      'SECURITY.md blocked destination ports')[1]
      .split(/, and |, /).map(Number);
    assert.deepEqual(
      [...statedPorts].sort((a, b) => a - b),
      [...BLOCKED_PORTS].sort((a, b) => a - b),
      'SECURITY.md blocked ports match BLOCKED_PORTS');
    const statedMetadata = backticked(matchOne(security,
      /Cloud metadata and platform endpoint addresses \(([^)]+)\) are refused/,
      'SECURITY.md metadata addresses')[1]);
    // METADATA_ADDRESSES is not exported (the wisp tree is
    // checksum-recorded vendored code), so its literal entries
    // are read from the source, as other unexported lists are
    // above; BLOCKED_PORTS is exported and imported.
    const metadataAddresses = literalEntries(
      codeMatchOne(read('src/server/wisp/server/filter.js'),
        /METADATA_ADDRESSES = new Set\(\[([\s\S]*?)\]\)/,
        'METADATA_ADDRESSES')[1],
      /^[0-9a-f.:]+$/, 'METADATA_ADDRESSES');
    assert.deepEqual(
      [...statedMetadata].sort(),
      [...metadataAddresses].sort(),
      'SECURITY.md metadata addresses match METADATA_ADDRESSES');
  });

  it('CONS-T7: the app version and Discord invite agree wherever stated', () => {
    const pkg = JSON.parse(read('package.json'));
    const config = read('public/assets/js/common/config.js');
    assert.equal(
      codeMatchOne(config, /APP_VERSION: '([^']+)'/, 'APP_VERSION')[1],
      pkg.version,
      'config APP_VERSION matches package.json',
    );
    const invite = codeMatchOne(
      config, /DISCORD_INVITE_URL: '([^']+)'/, 'DISCORD_INVITE_URL')[1];
    assert.ok(
      codeIncludes(read('test/specs/discord-cta.spec.mjs'), `'${invite}'`),
      'discord-cta.spec.mjs states the same Discord invite',
    );
    for (const page of ['public/internal/newtab.html', 'public/internal/version.html']) {
      assert.ok(
        read(page).includes(`href="${invite}"`),
        `${page} links the Discord invite in its markup`,
      );
    }
    // The Version page's Corresponding Source link names the
    // repository package.json states, in a real browser tab like
    // the Discord link beside it - never a proxied navigation.
    const source = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
    assert.ok(
      read('public/internal/version.html').includes(
        `<a id="source-link" href="${source}" target="_blank" rel="noopener noreferrer"`,
      ),
      'version.html links the Corresponding Source repository in a new tab',
    );
  });

  it('CONS-T8: the README configuration table matches the variables config.js reads', () => {
    const readme = read('README.md');
    const section = matchOne(readme, /## Configuration\n([\s\S]*?)\n## /, 'Configuration section')[1];
    const rows = [...section.matchAll(/^\| `([A-Z_]+)` \| ([^|]+) \| ([^|]+) \|$/gm)]
      .map((m) => ({ name: m[1], fallback: m[2].trim(), meaning: m[3].trim() }));
    assert.ok(rows.length > 0, 'configuration rows found');
    assert.equal(new Set(rows.map((r) => r.name)).size, rows.length, 'no variable listed twice');

    // config.js is the only place environment variables are read
    // (its header states it), through the env parameter it is
    // handed, so the names it reads are the set the table must
    // list: a variable added there without a row, or a row left
    // behind for one removed, fails here. The accesses are read
    // from the AST (envAccesses above), so the plain spelling of
    // a read - dot, plain-string bracket, destructuring, an
    // alias - does not decide whether it counts. config.js hands
    // the object whole only to Object.keys (the
    // unknown-variable warnings read names,
    // never values) and to unknownEnvWarnings itself; a further
    // whole-object use could read a variable the table cannot
    // see, so the uses are pinned with the names.
    const configAccess = envAccesses(read('src/server/config.js'),
      { seedEnvParam: true });
    assert.deepEqual(configAccess.wholeUses,
      ['Object.keys', 'unknownEnvWarnings'],
      'config.js hands env whole only to the unknown-variable warnings');
    // And process.env itself is touched in exactly two production
    // files: start.js passes it whole to readConfig and reads no
    // name itself, and net.js reads the runtime's
    // UV_THREADPOOL_SIZE, sizing DNS submission concurrency to
    // the pool the process was launched with. A further file
    // touching it - through the global or an import of
    // node:process alike - another name in either file, or the
    // process or environment object escaping whole anywhere
    // else (Reflect.get(process, 'env') reads no member this
    // reader follows, but the object handed whole to Reflect is
    // the use it pins) would be configuration the table cannot
    // see. (config.js reading process.env directly would land
    // it in this list too.)
    // Every runnable spelling the tree carries counts, not only
    // the ones it uses today: a src/**/*.mjs or scripts/**/*.js
    // file reading process.env is production configuration the
    // table cannot see, exactly as a .js file in src is. (A .cjs
    // file is refused by walk itself, repo-files.mjs.)
    const production = ['index.js',
      ...walk('src', (f) => /\.(js|mjs)$/.test(f)),
      ...walk('scripts', (f) => /\.(js|mjs)$/.test(f))];
    const accessOf = new Map(production.map((f) => [f, envAccesses(read(f))]));
    assert.deepEqual(
      production.filter((f) => accessOf.get(f).processDerived),
      ['src/server/start.js', 'src/server/wisp/server/net.js'],
      'only start.js and net.js touch process.env'
    );
    assert.deepEqual(accessOf.get('src/server/start.js').names, [],
      'start.js reads no variable itself');
    assert.deepEqual(accessOf.get('src/server/start.js').wholeUses, ['readConfig'],
      'start.js passes process.env whole only to readConfig');
    assert.deepEqual(accessOf.get('src/server/wisp/server/net.js').names,
      ['UV_THREADPOOL_SIZE'],
      'net.js reads only UV_THREADPOOL_SIZE from process.env');
    assert.deepEqual(
      production
        .filter((f) => f !== 'src/server/start.js')
        .flatMap((f) => accessOf.get(f).wholeUses.map((use) => `${f}: ${use}`)),
      [],
      'no production file but start.js takes the process or ' +
      'environment object whole');
    assert.deepEqual(rows.map((r) => r.name).sort(), configAccess.names,
      'the table lists exactly the variables config.js reads');
    // The entry spawns in the specs clear the ambient operator
    // variables from the one list in test/support/harness.mjs
    // (operatorFreeEnv), restated there because config.js does
    // not export KNOWN_ENV_VARS: the list is exactly the
    // variables config.js reads, plus LOCAL, which no entry
    // point reads but a spec judges the ignoring of. A variable
    // added to config.js without standing in that list would
    // leak from a caller's environment into a spawned entry.
    assert.deepEqual([...OPERATOR_ENV_VARS].sort(),
      [...configAccess.names, 'LOCAL'].sort(),
      'the ambient-clearing list is the variables config.js reads, plus LOCAL');

    // The stated defaults are the ones an empty environment produces.
    const cfg = readConfig({});
    const small = resolveLimits('small');
    const row = (name) => rows.find((r) => r.name === name);
    // Defaults that are not a plain value in cfg are still derived
    // from it: an undefined host is all interfaces, a null list is
    // unset (any source, for the proxy sources), and the profile is
    // whichever profile's limits cfg actually carries.
    const unset = (value, word) => (value === null || value === undefined ? word : `\`${value}\``);
    const stated = {
      PORT: `\`${cfg.port}\``,
      HOST: unset(cfg.host, 'All interfaces'),
      TRUSTED_PROXY: `\`${cfg.trustedProxy}\``,
      TRUSTED_PROXY_SOURCES: unset(cfg.trustedProxySources, 'Any source'),
      LIMIT_PROFILE:
        JSON.stringify(cfg.limits) === JSON.stringify(resolveLimits('standard')) ? '`standard`' : '`small`',
      MAX_WISP_CONNECTIONS_PER_CLIENT:
        `\`${cfg.limits.maxWispConnectionsPerClient}\` (\`${small.maxWispConnectionsPerClient}\` with \`LIMIT_PROFILE=small\`)`,
      MAX_WISP_CONNECTIONS_TOTAL:
        `\`${cfg.limits.maxWispConnectionsTotal}\` (\`${small.maxWispConnectionsTotal}\` with \`LIMIT_PROFILE=small\`)`,
      MAX_CLIENT_BYTES_PER_SECOND: `\`${cfg.clientBytesPerSecond}\``,
      ALLOWED_ORIGINS: unset(cfg.allowedOrigins, 'Unset'),
      ALLOWED_DESTINATION_CIDRS: unset(cfg.destinationCidrs, 'Unset'),
      ALLOW_PRIVATE_DESTINATIONS: cfg.destinationAccess.private ? '`1`' : '`0`',
      ALLOW_LINK_LOCAL_DESTINATIONS: cfg.destinationAccess.linkLocal ? '`1`' : '`0`',
      ALLOW_LOOPBACK_DESTINATIONS: cfg.destinationAccess.loopback ? '`1`' : '`0`',
      ALLOWED_DESTINATION_PORTS: unset(cfg.destinationPorts.allowed, 'Unset'),
      BLOCKED_DESTINATION_PORTS: unset(cfg.destinationPorts.blocked, 'Unset'),
      METRICS_LOG_INTERVAL_SECONDS: `\`${cfg.metricsLogIntervalSeconds}\``,
    };
    assert.deepEqual(Object.keys(stated).sort(), configAccess.names,
      'every variable has a stated-default check above');
    for (const [name, fallback] of Object.entries(stated)) {
      assert.equal(row(name).fallback, fallback, `${name} default in README.md`);
    }

    // The small profile's headline numbers in the LIMIT_PROFILE row.
    assert.ok(
      row('LIMIT_PROFILE').meaning.includes(
        `${small.maxWispConnectionsTotal} Wisp connections, ` +
        `${grouped(small.streamLimitGlobal)} upstream streams, ` +
        `${small.globalByteBudget / (1024 * 1024)} MiB queued bytes overall`
      ),
      'README.md small-profile numbers'
    );

    // The ranges the table states are the ranges readConfig enforces:
    // the stated ends are accepted, one past each is refused.
    for (const [name, low, high] of [
      ['PORT', 0, 65535],
      ['MAX_WISP_CONNECTIONS_PER_CLIENT', 1, 65536],
      ['MAX_WISP_CONNECTIONS_TOTAL', 1, 65536],
      ['ALLOWED_DESTINATION_PORTS', 1, 65535],
      ['BLOCKED_DESTINATION_PORTS', 1, 65535],
      ['METRICS_LOG_INTERVAL_SECONDS', 0, 2147483],
    ]) {
      assert.ok(row(name).meaning.includes(`\`${low}\`–\`${high}\``), `${name} range in README.md`);
      assert.doesNotThrow(() => readConfig({ [name]: String(low) }), `${name}=${low} accepted`);
      assert.doesNotThrow(() => readConfig({ [name]: String(high) }), `${name}=${high} accepted`);
      assert.throws(() => readConfig({ [name]: String(high + 1) }), undefined, `${name}=${high + 1} refused`);
      assert.throws(() => readConfig({ [name]: String(low - 1) }), undefined, `${name}=${low - 1} refused`);
    }

    // The variables with no upper bound state no range and
    // refuse only below 0 (config.js integerIn): a hop count
    // past every chain a header can carry is never believed,
    // and a byte rate past any link is the unlimited 0
    // already spells.
    for (const name of ['TRUSTED_PROXY', 'MAX_CLIENT_BYTES_PER_SECOND']) {
      assert.ok(!/`0`–`\d+`/.test(row(name).meaning), `${name} states no range in README.md`);
      assert.doesNotThrow(() => readConfig({ [name]: '1073741825' }), `${name} has no upper bound`);
      assert.throws(() => readConfig({ [name]: '-1' }), undefined, `${name}=-1 refused`);
    }

    // The test variables README.md names are exactly the ones
    // the test code reads: a name drifted in the Firefox
    // subset or baseline-recapture procedure would run that
    // procedure in the default shape (Chromium, comparing)
    // and pass green, and a variable the code gained without
    // a mention is one no developer can discover. The test
    // code is every *.mjs file under test/ - the spec trees
    // themselves, support, fixtures and run-all.mjs - so a
    // variable a spec reads directly stands in the same
    // enumeration as one a helper reads; a *.js file under
    // test/ is refused by R-STR-06, so no reader stands
    // outside it by extension. The reads are taken with the
    // same envAccesses reader the production side uses, its
    // names narrowed to YOROXY_*, so a read through an import
    // of node:process (import { env as procEnv }), a
    // destructuring, or an alias counts exactly as the plain
    // process.env.NAME spelling does; only the names are
    // taken, not the whole-object judgement, which is the
    // production table's concern, not the test variables'.
    // A plain string literal naming the variable counts
    // beside them (the pinned-port argument form, where the
    // name reaches process.env through a parameter), comments
    // removed so a mention cannot stand in for a read.
    const testCode = walk('test', (f) => f.endsWith('.mjs'));
    const readNames = new Set(testCode.flatMap((f) => {
      const text = read(f);
      // A YOROXY_* name either reader can take is spelled in
      // the file (a computed name stands as '<dynamic>' in
      // envAccesses and contributes no such name), so a file
      // without the spelling contributes nothing and is not
      // parsed for it.
      if (!text.includes('YOROXY_')) return [];
      return [
        ...envAccesses(text).names
          .filter((name) => name.startsWith('YOROXY_')),
        ...[...withoutComments(text)
          .matchAll(/['"](YOROXY_[A-Z_]+)/g)]
          .map((m) => m[1]),
      ];
    }));
    const namedNames = new Set(
      [...readme.matchAll(/\b(YOROXY_[A-Z_]+)\b/g)].map((m) => m[1]));
    assert.deepEqual([...namedNames].sort(), [...readNames].sort(),
      'README.md names exactly the YOROXY_* variables the test code reads');
    // The two procedures that set one of those variables name
    // a spec filter and a subset list that stand: the recapture
    // filter must select exactly the visual specs - a wider
    // filter runs specs whose baselines are not being
    // recaptured, a narrower one leaves a visual spec's
    // baselines stale - judged by the set it matches, as
    // run-all matches it (a substring of the repo-relative
    // path), not by its spelling; and a drifted list path is
    // a file that is not there.
    const recapture = matchOne(readme,
      /YOROXY_UPDATE_BASELINES=1 node test\/run-all\.mjs ([^\s`,]+)/,
      'baseline recapture command')[1];
    assert.deepEqual(
      walk('test', (f) => f.endsWith('.spec.mjs'))
        .filter((f) => f.includes(recapture)).sort(),
      walk('test/visual', (f) => f.endsWith('.spec.mjs')).sort(),
      `the recapture filter ${recapture} matches exactly the visual specs`);
    const subsetList = matchOne(readme,
      /xargs node test\/run-all\.mjs < (\S+)/,
      'Firefox subset command')[1];
    assert.ok(read(subsetList).trim() !== '',
      `the Firefox subset list ${subsetList} stands and is not empty`);
  });

  it('CONS-T9: the CI gate is read-only, non-optional, and named as README.md states', () => {
    const readme = read('README.md');
    const ci = read('.github/workflows/ci.yml');
    // Judged on non-comment lines: a gate named only in a comment
    // runs nothing. (A trailing comment cannot hide a key at the
    // start of its line, which is where every claim below reads.)
    const code = ci.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    const codeLines = code.split('\n');

    // The workflow token is read-only, stated once at the top
    // level: no job-level permissions block widens it for one job.
    // The whole permissions block is pinned line for line, as
    // the trigger block below is, so a second contents line or
    // another grant inside the block fails the equality rather
    // than standing behind however a duplicate key resolves;
    // the cost is that a deliberate permissions change updates
    // this pin in the same change.
    const permissions = codeLines
      .slice(codeLines.indexOf('permissions:'),
        codeLines.indexOf('concurrency:'))
      .filter((line) => line.trim() !== '');
    assert.deepEqual(permissions, [
      'permissions:',
      '  contents: read',
    ], 'the workflow permissions are contents: read');
    assert.equal((code.match(/^\s*permissions:/gm) || []).length, 1,
      'no job-level permissions block');
    // No step or job is made non-failing. (A matrix exclusion
    // dropping a leg is caught by the matrix key enumeration
    // below, which admits only the node dimension.)
    assert.doesNotMatch(code, /^\s*continue-on-error:\s*(?!false\s*$)/m,
      'no continue-on-error weakens a gate step');
    // The readers below (and the permissions count above) read
    // plain keys at the start of a line; YAML also accepts a
    // quoted key there ('if': false), which would run the same
    // while every plain-key reader saw nothing. No key in
    // ci.yml is quoted, so their absence is what is pinned; the
    // cost is that quoting a key deliberately fails here until
    // this check is revisited in the same change.
    assert.doesNotMatch(code, /^\s*(?:-\s*)?['"][^'"\n]+['"]\s*:/m,
      'no quoted YAML key evades the plain-key readers');
    // The same readers require the colon against the key and the
    // key at the line's start, so a space before the colon
    // (if : false, continue-on-error : true) or an explicit key
    // (? if, with its value on a following : line) would run the
    // same while they saw nothing, in either file. Neither file
    // writes a key either way, so their absence is pinned the
    // same way.
    const noYamlSpacedOrExplicitKey =
      /^\s*(?:-\s*)?[\w-]+[ \t]+:(?:\s|$)|^\s*(?:-\s*)?[?:](?:\s|$)/m;
    assert.doesNotMatch(code, noYamlSpacedOrExplicitKey,
      'no space-before-colon or explicit YAML key evades the ' +
      'plain-key readers');
    // The same readers enumerate plain keys, so a YAML merge
    // key (<<: *anchor) or an anchored/aliased value would
    // carry keys and values none of them enumerate. Neither
    // file uses anchors, so their absence is pinned the same
    // way; a deliberate anchor fails here until the readers
    // learn it in the same change.
    const noYamlAnchor = /^\s*(?:-\s*)?<<\s*:|:\s*[&*][\w-]+(?:\s|$)|^\s*-\s*[&*][\w-]+/m;
    assert.doesNotMatch(code, noYamlAnchor,
      'no YAML merge key or anchor evades the plain-key readers');
    // The workflow's top-level keys are the stated ones: a
    // workflow-level env: would set the environment every gate
    // step runs under (YOROXY_UPDATE_BASELINES=1 would recapture
    // the visual baselines instead of comparing against them,
    // test/support/visual.mjs), and a defaults: block redirects
    // every step the same way, while every command and check
    // name below stays in place. Job- and step-level conditions
    // and environment blocks are pinned with their attribution
    // below, not as bare sequences: a sequence alone cannot see
    // a block moved from the step it belongs to onto another.
    assert.deepEqual(
      codeLines.filter((line) => /^[\w-]+:/.test(line))
        .map((line) => line.split(':')[0]),
      ['name', 'on', 'permissions', 'concurrency', 'jobs'],
      'the workflow carries only its stated top-level keys');
    // The workflow fires on exactly the events README.md
    // states: pushes to main, pull requests, and the weekly
    // schedule. The whole trigger block is pinned, so a path
    // or branch filter narrowing when the gate runs fails
    // here; the cost is that a deliberate trigger change
    // updates this pin in the same change, which is the
    // review visibility the pin exists for.
    // The cron scalar's quoting is normalised away ('...',
    // "...", or bare name the same schedule); every other
    // line, and the schedule value itself, stands exact, so
    // a changed schedule or an added filter still fails.
    const triggers = codeLines
      .slice(codeLines.indexOf('on:'), codeLines.indexOf('permissions:'))
      .filter((line) => line.trim() !== '')
      .map((line) => line.replace(
        /^(\s*- cron: )(['"])(.*)\2$/, '$1$3'));
    assert.deepEqual(triggers, [
      'on:',
      '  push:',
      '    branches: [main]',
      '  pull_request:',
      '  schedule:',
      '    - cron: 17 3 * * 1',
    ], 'the workflow triggers are the stated ones');
    // No shell, working-directory, or defaults redirection
    // anywhere: a gate step carrying shell: 'true {0}' keeps its
    // run line while executing nothing, and a defaults block
    // does the same to every step under it. The workflow uses
    // none of the three, so their absence is the pin (a quoted
    // key spelling fails the quoted-key check above).
    assert.doesNotMatch(code,
      /^\s*(?:-\s*)?(?:shell|working-directory|defaults):/m,
      'no shell/working-directory/defaults redirects a gate step');
    // The concurrency pair is ci.yml's claim that only a
    // superseded pull-request run is cancelled and every other
    // run gets its own group; cancel-in-progress: true would
    // drop main and weekly runs behind a newer one.
    // fail-fast: false keeps both matrix legs running to their
    // own verdicts, and the matrix's one dimension stands in
    // the plain flow form naming both Node lines: an include:
    // written in flow form on the matrix line, or the dimension
    // renamed, leaves no such line and fails here, as a block
    // include: or a second dimension fails the matrix key
    // enumeration below. A deliberate change to any of these
    // updates its pin in the same change. (Each job's runner
    // and timeout, each setup-node's node-version and cache,
    // each Playwright cache's path and key with no restore
    // prefix, and the failure artifacts' retention are pinned
    // with their attribution below.)
    const trimmedLines = codeLines.map((line) => line.trim());
    const linesStarting = (prefix) =>
      trimmedLines.filter((line) => line.startsWith(prefix));
    // The whole concurrency block, as the permissions and
    // trigger blocks above: an unknown key under it (a queue:
    // form, say) would change which runs survive while the
    // two lines below stayed as stated. The workflow name
    // stands with it: it is the name the run list shows.
    assert.equal(codeLines[0], 'name: CI', 'the workflow name is CI');
    const concurrency = codeLines
      .slice(codeLines.indexOf('concurrency:'),
        codeLines.indexOf('jobs:'))
      .filter((line) => line.trim() !== '');
    assert.deepEqual(concurrency, [
      'concurrency:',
      '  group: ci-${{ github.event_name == \'pull_request\' && github.ref || github.run_id }}',
      '  cancel-in-progress: ${{ github.event_name == \'pull_request\' }}',
    ], 'only a superseded pull-request run is cancelled');
    assert.deepEqual(linesStarting('fail-fast:'), ['fail-fast: false'],
      'neither matrix leg cancels the other');
    assert.deepEqual(linesStarting('node:'), ['node: [22, 26]'],
      'the lint matrix dimension is the two stated Node lines');
    // README.md's CI paragraph restates those lines; bound
    // to the matrix line above, so the prose cannot drift
    // from the legs that run.
    const matrixNodes = matchOne(linesStarting('node:')[0],
      /node: \[(\d+), (\d+)\]/, 'lint matrix Node lines');
    assert.ok(readme.includes(
      `on Node ${matrixNodes[1]} and Node ${matrixNodes[2]};`),
    'README.md states the lint matrix Node lines');
    // The scheduled-workflow disablement window is GitHub's
    // platform figure, stated in README.md's CI paragraph
    // (twice in the one sentence) and in ci.yml's schedule
    // comment, with no code constant behind it: pinned as
    // stated in both homes, so the two cannot drift apart
    // and changing the figure is a deliberate edit in all
    // three places.
    statedOnce(readme,
      'active within the previous 60 days: GitHub disables ' +
      'scheduled workflows in a public repository after ' +
      '60 days without repository activity',
      'README.md scheduled-workflow disablement window as stated');
    statedOnce(ci,
      'after 60 days without repository',
      'ci.yml scheduled-workflow disablement window as stated');
    // The gate commands stand as unconditional steps of their
    // own jobs, on that job's checkout of the triggering ref.
    // Presence of a run line alone binds none of that: a
    // checkout with ref: main tests main on a pull request, a
    // gate command moved into a failure()-only step never runs
    // on a green path, and either leaves every run line in
    // place. Jobs and steps are read in the plain block form
    // ci.yml uses (job ids at two spaces, steps at six, step
    // keys at eight); a gate written in another form (an inline
    // step mapping, a block-scalar run) is not read as a gate
    // step and fails the equality below until this reader
    // learns the form in the same change.
    const jobs = new Map();
    // A duplicated key in one mapping - a second run: in a
    // step, a second job id - is read by YAML as one of the
    // two values while this reader's maps keep the last, so
    // the shadowed value would stand unseen behind the pinned
    // one. Duplicates are collected and refused below; the
    // job, strategy, and matrix key lists are pinned as
    // sequences, where a duplicate already fails the equality.
    const duplicateKeys = [];
    let job = null;
    let jobId = null;
    let step = null;
    let inJobs = false;
    let inSteps = false;
    let jobKey = null;
    let strategyKey = null;
    for (const line of codeLines) {
      if (line === 'jobs:') { inJobs = true; continue; }
      if (!inJobs) continue;
      const jobHead = line.match(/^ {2}([\w-]+):$/);
      if (jobHead) {
        if (jobs.has(jobHead[1])) duplicateKeys.push(`job ${jobHead[1]}`);
        job = { steps: [], keys: [], values: {}, strategyKeys: [], matrixKeys: [] };
        jobId = jobHead[1];
        jobs.set(jobHead[1], job);
        step = null;
        inSteps = false;
        jobKey = null;
        strategyKey = null;
        continue;
      }
      if (!job) continue;
      // A key at four spaces is a job-level key wherever it
      // stands in the job (step keys stand at eight), so a
      // needs: or environment: added after the steps is read
      // here too, not only one before them. Under strategy:,
      // its keys stand at six spaces and the matrix's at
      // eight, read the same way before the steps begin.
      const head = line.match(/^ {4}([\w-]+): ?(.*)$/);
      if (head) {
        jobKey = head[1];
        strategyKey = null;
        job.keys.push(jobKey);
        job.values[jobKey] = head[2];
      } else if (!inSteps && jobKey === 'strategy') {
        const sub = line.match(/^ {6}([\w-]+):/);
        const matrixSub = line.match(/^ {8}([\w-]+):/);
        if (sub) {
          strategyKey = sub[1];
          job.strategyKeys.push(strategyKey);
        } else if (strategyKey === 'matrix' && matrixSub) {
          job.matrixKeys.push(matrixSub[1]);
        }
      }
      if (line === '    steps:') { inSteps = true; continue; }
      if (!inSteps) continue;
      const stepHead = line.match(/^ {6}- (.*)$/);
      if (stepHead) {
        step = { keys: {}, with: [], env: [], runBody: [], current: null };
        job.steps.push(step);
        const first = stepHead[1].match(/^([\w-]+): ?(.*)$/);
        if (first) {
          step.keys[first[1]] = first[2];
          step.current = first[1];
        }
        continue;
      }
      if (!step) continue;
      const key = line.match(/^ {8}([\w-]+): ?(.*)$/);
      if (key) {
        if (Object.hasOwn(step.keys, key[1])) {
          duplicateKeys.push(`${jobId} step key ${key[1]}`);
        }
        step.keys[key[1]] = key[2];
        step.current = key[1];
      } else if (line.trim() !== '' &&
          ['with', 'env', 'run'].includes(step.current)) {
        // The entries of a with:/env: block and the lines of a
        // block-scalar run:, each kept with the step they stand
        // on. A with: path block's lines stand here too, under
        // their path: entry.
        step[step.current === 'run' ? 'runBody' : step.current]
          .push(line.trim());
      }
    }
    assert.deepEqual(duplicateKeys, [],
      'no job id or step key is duplicated in ci.yml');
    // Every step's keys are the stated set, with exactly one
    // of uses/run: the step list below labels a step by its
    // uses when it has one, so a run beside a checkout would
    // stand unseen there, and an unknown step key would run
    // (or fail the workflow) unjudged the same way.
    for (const [jobId, { steps }] of jobs) {
      for (const step of steps) {
        assert.deepEqual(
          Object.keys(step.keys).filter((key) =>
            !['name', 'id', 'if', 'uses', 'run', 'with', 'env']
              .includes(key)),
          [], `${jobId} step carries only its stated keys`);
        assert.equal(
          ('uses' in step.keys) !== ('run' in step.keys), true,
          `${jobId} step carries exactly one of uses/run`);
      }
    }
    assert.deepEqual([...jobs.keys()],
      ['lint-node', 'e2e', 'firefox', 'audit'], 'the CI jobs');
    // Each job as it stands: its name, runner, and timeout, its
    // job-level keys in order, and under strategy: only
    // fail-fast and the matrix with only its node dimension.
    // A needs: makes a gate wait on (and skip behind a failure
    // of) another job, an environment: can hold it for
    // approval, and a job-level concurrency:, if:, env:, or
    // permissions: narrows or widens the job the same way; a
    // job moved to a self-hosted runner runs the gate on a
    // machine the workflow does not state, and a timeout cut
    // to a minute fails the gate for slowness instead of for
    // what it checks; a max-parallel: under strategy: or an
    // include:/exclude: or second dimension under matrix:
    // changes which legs run under the names below - each
    // while every step below stays in place. The timeouts
    // are floors, not exact values: raising one only gives
    // the gate longer to finish, so it needs no edit here,
    // while cutting one below its floor still fails. The
    // rest of the stated form is the pin; a deliberate
    // change updates this list in the same change.
    assert.deepEqual(
      [...jobs].map(([jobId, job]) => [jobId,
        job.values.name, job.values['runs-on'], job.keys,
        job.strategyKeys, job.matrixKeys]),
      [
        ['lint-node', 'Lint and Node tests (Node ${{ matrix.node }})',
          'ubuntu-latest',
          ['name', 'runs-on', 'timeout-minutes', 'strategy', 'steps'],
          ['fail-fast', 'matrix'], ['node']],
        ['e2e', 'E2E (Chromium, incl. visual)', 'ubuntu-latest',
          ['name', 'runs-on', 'timeout-minutes', 'steps'], [], []],
        ['firefox', 'Firefox subset', 'ubuntu-latest',
          ['name', 'runs-on', 'timeout-minutes', 'steps'], [], []],
        ['audit', 'Dependency audit', 'ubuntu-latest',
          ['name', 'runs-on', 'timeout-minutes', 'steps'], [], []],
      ],
      'each job carries only its stated keys, runner, and strategy');
    for (const [jobId, floor] of [
      ['lint-node', 15], ['e2e', 30], ['firefox', 20], ['audit', 10],
    ]) {
      const timeout = jobs.get(jobId).values['timeout-minutes'];
      assert.ok(/^\d+$/.test(timeout ?? '') && Number(timeout) >= floor,
        `${jobId} timeout-minutes ${timeout} is at least ${floor}`);
    }
    // Every step item stands in the plain form the reader above
    // parses (six spaces, then "- "): YAML accepts a step list
    // indented otherwise, and such a step would run while the
    // step list pinned below saw nothing. A "- " line inside a
    // block scalar is refused the same way; ci.yml carries none,
    // and one appearing fails here loudly rather than passing
    // unseen.
    assert.deepEqual(
      codeLines.slice(codeLines.indexOf('jobs:'))
        .filter((line) => /^\s*- /.test(line) && !/^ {6}- /.test(line)),
      [],
      'every step item is in the plain six-space form');
    // Each job's whole step list, as its uses/run sequence in
    // order. The gate-command check below proves the gate steps
    // stand unconditional in their jobs, and the attribution
    // check below pins the claim-bearing steps' conditions,
    // ids, and with:/env: blocks to the steps they stand on,
    // but neither sees a step added beside them: a run step
    // writing YOROXY_UPDATE_BASELINES=1 to $GITHUB_ENV before
    // npm test recaptures the visual baselines under the
    // pinned env: blocks, and a second setup-node after the
    // matrix one
    // replaces the Node line both matrix legs run. Pinning the
    // sequence makes any added, dropped, or reordered step fail
    // here; the cost is the trigger pin's: a deliberate step
    // change updates this list in the same change. A step with
    // neither uses nor run stands as "run: undefined" and fails
    // the equality, as does a gate command moved into a block
    // scalar (its run reads "|" here, not the command).
    // An action's SHA and version comment are normalized away
    // in the labels below (and in the attribution list, which
    // reuses them): Dependabot updates that pair in ci.yml
    // alone, so recording it here would fail every bump pull
    // request until this file was edited to match, against
    // .github/dependabot.yml's stated claim that a bump needs
    // no accompanying edit. The pair's form stays pinned by
    // the SHA-and-version-comment check below - a tag pin or
    // a malformed comment does not normalize and fails the
    // sequence here - and every use of one action (the cache
    // restore and save steps are one action) must carry the
    // same pair, so a partial update fails. The cost is that
    // whether a new pair is the release its comment names is
    // judged from the bump pull request's diff, as
    // dependabot.yml states, not by this check.
    const checkout = 'uses: actions/checkout@<sha> # <version>';
    const setupNode = 'uses: actions/setup-node@<sha> # <version>';
    const cacheRestore = 'uses: actions/cache/restore@<sha> # <version>';
    const cacheSave = 'uses: actions/cache/save@<sha> # <version>';
    const uploadArtifact = 'uses: actions/upload-artifact@<sha> # <version>';
    const stepLabel = (s) => (s.keys.uses
      ? `uses: ${s.keys.uses.replace(
        /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, '@<sha> # <version>')}`
      : `run: ${s.keys.run}`);
    const actionPins = new Map();
    for (const { steps } of jobs.values()) {
      for (const s of steps) {
        if (!s.keys.uses) continue;
        const pin = s.keys.uses.match(
          /^([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@(\S+ # \S+)$/);
        const action = pin ? pin[1] : s.keys.uses;
        const pair = pin ? pin[2] : '';
        if (actionPins.has(action)) {
          assert.equal(pair, actionPins.get(action),
            `every use of ${action} carries the same SHA and ` +
            'version comment');
        } else {
          actionPins.set(action, pair);
        }
      }
    }
    // Split so this file carries no require call spelling for
    // STRUCT-T1's import graph to read as an edge.
    const playwrightVersion =
      'run: echo "version=$(node -p "require' +
      "('./node_modules/playwright/package.json').version\")\" >> \"$GITHUB_OUTPUT\"";
    assert.deepEqual(
      [...jobs].map(([jobId, { steps }]) => [jobId, steps.map(stepLabel)]),
      [
        ['lint-node', [
          checkout,
          setupNode,
          'run: npm ci',
          'run: npm run lint',
          'run: npm run verify:vendor',
          'run: npm run test:node',
        ]],
        ['e2e', [
          checkout,
          setupNode,
          'run: npm ci',
          playwrightVersion,
          cacheRestore,
          'run: npx --no-install playwright install --with-deps chromium',
          'run: npx --no-install playwright install-deps chromium',
          cacheSave,
          'run: npm test',
          'run: |',
          uploadArtifact,
        ]],
        ['firefox', [
          checkout,
          setupNode,
          'run: npm ci',
          'run: npm run verify:vendor',
          playwrightVersion,
          cacheRestore,
          'run: npx --no-install playwright install --with-deps firefox',
          'run: npx --no-install playwright install-deps firefox',
          cacheSave,
          'run: node test/run-all.mjs $(cat test/firefox-subset.txt)',
          'run: |',
          uploadArtifact,
        ]],
        ['audit', [
          checkout,
          setupNode,
          'run: npm run audit',
        ]],
      ],
      'each job\'s step list is the pinned uses/run sequence');
    // Every claim-bearing step with its attribution: the step's
    // job and uses/run, its id and condition, its with: and
    // env: entries, and its block-scalar body. A bare sequence
    // of those lines cannot see one moved onto another step -
    // the env: block setting YOROXY_TEST_BROWSER standing on
    // the Chromium job's test step, a node-version or cache
    // key under the wrong setup or cache step, the failure
    // condition on a gate step - nor an id renamed under the
    // conditions that read its outputs (a renamed
    // playwright-cache leaves cache-hit empty, so the install
    // runs and the save never does, under the pinned
    // conditions), nor a with: entry dropped or altered where
    // it stands (setup-node's npm cache, the Playwright cache
    // path, the artifact name and paths), nor the failure
    // summary's body rewritten. The checkout entries are the
    // triggering-ref claim: no ref (the triggering ref is what
    // a pull request must test) and no persisted credentials
    // for later steps to use. The cache keys name OS,
    // architecture, browser, ImageOS, and version, restore and
    // save alike, with no restore-keys prefix bringing back
    // another version's browsers; the audit job's setup-node
    // carries no cache, as it installs nothing. A step
    // carrying none of id/if/with/env/block body is a plain
    // gate or install command, pinned by the sequences above
    // and below; one gaining any of them stands in this list
    // and fails the equality. An inline with:/env: mapping
    // stands as its written form and fails the same way. The
    // cost is the trigger pin's: a deliberate change updates
    // this list in the same change.
    const checkoutWith = ['persist-credentials: false'];
    const setupWith = (version) => [
      `node-version: ${version}`,
      'cache: npm',
      'cache-dependency-path: package-lock.json',
    ];
    const cacheWith = (browser) => [
      'path: ~/.cache/ms-playwright',
      'key: playwright-${{ runner.os }}-${{ runner.arch }}-' + browser +
        '-${{ env.ImageOS }}-${{ steps.playwright-version.outputs.version }}',
    ];
    const cacheMiss = "steps.playwright-cache.outputs.cache-hit != 'true'";
    const cacheHit = "steps.playwright-cache.outputs.cache-hit == 'true'";
    const onFailure = '${{ failure() || cancelled() }}';
    const failureBody = [
      'if [ -f test/reports/summary.json ]; then',
      'lines=$(jq -r \'.failures[] | "- \\(.file) \\(.name): \\(.error)" | ' +
        'gsub("[\\n\\r`]+"; " ")\' test/reports/summary.json) || exit 0',
      'if [ -n "$lines" ]; then',
      "{ echo '## Failed tests'; echo; echo '```'; echo \"$lines\"; " +
        "echo '```'; } >> \"$GITHUB_STEP_SUMMARY\"",
      'fi',
      'fi',
    ];
    const uploadWith = (name, paths) => [
      `name: ${name}`,
      'overwrite: true',
      'path: |',
      ...paths,
      'if-no-files-found: ignore',
      'retention-days: 14',
    ];
    const browserSteps = (browser, install, testRun, testEnv, artifact, paths) => [
      [checkout, null, null, checkoutWith, [], []],
      [setupNode, null, null, setupWith('22'), [], []],
      [playwrightVersion, 'playwright-version', null, [], [], []],
      [cacheRestore, 'playwright-cache', null, cacheWith(browser), [], []],
      [`run: npx --no-install playwright install --with-deps ${install}`,
        null, cacheMiss, [], [], []],
      [`run: npx --no-install playwright install-deps ${install}`,
        null, cacheHit, [], [], []],
      [cacheSave, null, cacheMiss, cacheWith(browser), [], []],
      [testRun, null, null, [], testEnv, []],
      ['run: |', null, onFailure, [], [], failureBody],
      [uploadArtifact, null, onFailure, uploadWith(artifact, paths), [], []],
    ];
    assert.deepEqual(
      [...jobs].flatMap(([jobId, { steps }]) => steps
        .filter((step) => step.keys.id || step.keys.if ||
          'with' in step.keys || 'env' in step.keys ||
          step.runBody.length > 0)
        .map((step) => [jobId,
          stepLabel(step),
          step.keys.id ?? null,
          step.keys.if ?? null,
          step.keys.with ? [step.keys.with, ...step.with] : step.with,
          step.keys.env ? [step.keys.env, ...step.env] : step.env,
          step.runBody])),
      [
        ['lint-node', checkout, null, null, checkoutWith, [], []],
        ['lint-node', setupNode, null, null,
          setupWith('${{ matrix.node }}'), [], []],
        ...browserSteps('chromium', 'chromium', 'run: npm test',
          ["YOROXY_TEST_JOBS: '4'"], 'e2e-reports', [
            'test/reports/junit.xml',
            'test/reports/summary.json',
            'test/reports/visual-diffs/',
            'test/reports/failures/',
          ]).map((entry) => ['e2e', ...entry]),
        ...browserSteps('firefox', 'firefox',
          'run: node test/run-all.mjs $(cat test/firefox-subset.txt)',
          ['YOROXY_TEST_BROWSER: firefox', "YOROXY_TEST_JOBS: '4'"],
          'firefox-reports', [
            'test/reports/junit.xml',
            'test/reports/summary.json',
            'test/reports/failures/',
          ]).map((entry) => ['firefox', ...entry]),
        ['audit', checkout, null, null, checkoutWith, [], []],
        ['audit', setupNode, null, null, ['node-version: 22'], [], []],
      ],
      'every claim-bearing step carries its stated id, condition, ' +
      'with:, env:, and block body on the step they belong to');
    const gateRuns = new Set([
      'npm ci',
      'npm run lint',
      'npm run verify:vendor',
      'npm run test:node',
      'npm test',
      'node test/run-all.mjs $(cat test/firefox-subset.txt)',
      'npm run audit',
    ]);
    assert.deepEqual(
      [...jobs].flatMap(([jobId, { steps }]) => steps
        .filter((s) => gateRuns.has(s.keys.run))
        .map((s) => [jobId, s.keys.run, 'if' in s.keys])),
      [
        ['lint-node', 'npm ci', false],
        ['lint-node', 'npm run lint', false],
        ['lint-node', 'npm run verify:vendor', false],
        ['lint-node', 'npm run test:node', false],
        ['e2e', 'npm ci', false],
        ['e2e', 'npm test', false],
        ['firefox', 'npm ci', false],
        ['firefox', 'npm run verify:vendor', false],
        ['firefox', 'node test/run-all.mjs $(cat test/firefox-subset.txt)', false],
        ['audit', 'npm run audit', false],
      ],
      'each gate command is an unconditional step of its own job');
    // No step carries its own timeout-minutes: the job
    // timeouts pinned above are the only ones, so a gate step
    // cannot be cut to a minute and fail (or be cancelled)
    // for slowness while its run line and the job timeout
    // stay as stated. A deliberate step timeout updates this
    // check in the same change.
    assert.deepEqual(
      [...jobs].flatMap(([jobId, { steps }]) => steps
        .filter((step) => 'timeout-minutes' in step.keys)
        .map((step) => [jobId, stepLabel(step),
          step.keys['timeout-minutes']])),
      [],
      'no step carries a timeout-minutes of its own');
    // The package stays private: nothing here is published to
    // npm, and dropping the flag would let a stray publish
    // ship the proxy as a package.
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.private, true, 'package.json stays private');
    // The stated scripts are pinned by name: a gate command
    // standing in ci.yml proves nothing if the script behind
    // it no longer runs the gate (verify:vendor emptied,
    // test:node narrowed to one spec tree, audit's level
    // raised past the moderate README.md states, pretest
    // dropped so npm test skips verify:vendor), and the
    // scripts no gate command invokes carry claims of their
    // own (start and start:local swapped would bind the
    // public mode where README.md promises local mode only;
    // check and build are the commands README.md states).
    // A further script nothing invokes changes no gate, so
    // it may stand beside the stated ones - except a name
    // npm runs by itself: a pre/post hook around any script
    // (prelint would run before the lint gate) or an
    // install/publish lifecycle name. Those stay refused
    // until stated here deliberately.
    const statedScripts = {
      start: 'node index.js',
      'start:local': 'node scripts/start-local.mjs',
      pretest: 'npm run verify:vendor',
      test: 'node test/run-all.mjs',
      lint: 'eslint .',
      'test:node': 'node scripts/test-node.mjs',
      build: 'node scripts/build-assets.mjs',
      'verify:vendor': 'node scripts/verify-vendor.mjs',
      check: 'npm run lint && npm run verify:vendor && npm run test:node',
      audit: 'npm audit --audit-level=moderate',
    };
    for (const [name, command] of Object.entries(statedScripts)) {
      assert.equal(pkg.scripts[name], command,
        `the ${name} script runs what README.md states`);
    }
    assert.deepEqual(
      Object.keys(pkg.scripts).filter((name) =>
        !(name in statedScripts) &&
        (['install', 'uninstall', 'publish', 'pack', 'prepare',
          'prepublish', 'prepublishOnly', 'restart', 'stop',
          'version'].includes(name) ||
          // A pre/post hook only runs around a script that
          // stands: prelint before the lint gate, while a
          // preview script with no view beside it runs only
          // when invoked by name.
          (/^(?:pre|post)/.test(name) &&
            name.replace(/^(?:pre|post)/, '') in pkg.scripts))),
      [],
      'no unstated script runs by itself around a gate or install');
    // The same per-spec timeout and default parallelism the
    // test:node gate states (scripts/test-node.mjs, the script
    // behind the pinned npm command above) are restated inside
    // run-all.mjs -
    // its runner timeout, its default jobs cap, and both numbers
    // again in its header comment, beside the jobs count CI
    // sets. Each restatement is derived from the script and
    // ci.yml here, so one side moving alone (a longer timeout
    // for the node specs than for the whole suite, a header
    // naming a default the code no longer takes) fails instead
    // of standing as a second, drifted statement.
    const runAll = read('test/run-all.mjs');
    const testNode = read('scripts/test-node.mjs');
    const nodeTimeout = Number(codeMatchOne(testNode,
      /'--test-timeout=(\d+)'/, 'test:node timeout')[1]);
    assert.equal(
      productOf(codeMatchOne(runAll, /timeout: ([0-9][0-9_]*)/,
        'run-all.mjs runner timeout')[1]),
      nodeTimeout,
      'run-all.mjs timeout matches the test:node timeout');
    const nodeConcurrency = Number(codeMatchOne(testNode,
      /'--test-concurrency=(\d+)'/, 'test:node concurrency')[1]);
    assert.equal(
      Number(codeMatchOne(runAll,
        /Math\.min\((\d+), os\.availableParallelism\(\)\)/,
        'run-all.mjs default jobs')[1]),
      nodeConcurrency,
      'run-all.mjs default jobs matches the test:node concurrency');
    assert.equal(
      Number(matchOne(runAll, /\(default: min\((\d+), available parallelism\)/,
        'run-all.mjs header default jobs')[1]),
      nodeConcurrency,
      'run-all.mjs header states its default jobs');
    const ciJobs = [...code.matchAll(/YOROXY_TEST_JOBS: '(\d+)'/g)]
      .map((m) => m[1]);
    assert.equal(ciJobs.length, 2,
      'both browser jobs set YOROXY_TEST_JOBS');
    assert.ok(runAll.includes(
      `CI sets ${ciJobs[0]} explicitly in\n * both browser jobs`) &&
      ciJobs[1] === ciJobs[0],
    'run-all.mjs header states the jobs count CI sets');
    // An action referenced by tag instead of commit SHA breaks
    // the pinning README.md states. (Each setup-node's
    // node-version, the Firefox job's browser selection, and
    // each job's step list are pinned above.)
    assert.ok(readme.includes(
      'Actions are pinned by commit SHA with a version comment'),
    'README.md states the action pinning');
    for (const line of code.split('\n')) {
      const trimmed = line.trim();
      if (!/^(- )?uses: /.test(trimmed)) continue;
      assert.match(trimmed,
        /^(- )?uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
        `action pinned by commit SHA with a version comment: ${trimmed}`);
    }
    // The Firefox subset expands to exactly the pinned spec
    // files: the command above proves the list file is passed,
    // not what it selects, so a line dropped from it (the
    // Discord call to action, a security spec) would narrow
    // the Firefox gate while every check above stayed green.
    // The expansion is run-all.mjs's own: every spec file under
    // test/specs, test/visual, and test/a11y whose path
    // contains one of the list's lines. The whole spec
    // inventory is pinned by R-STR-06
    // (structure-rules.spec.mjs); this pin stands beside it
    // because the subset selection could narrow while the
    // inventory stands, and a file added under a listed
    // substring lands in the expansion and fails here. The
    // cost is the usual
    // one: a deliberate subset change updates this list in
    // the same change.
    const subsetLines = read('test/firefox-subset.txt').split('\n')
      .filter((line) => line !== '');
    // One line is one substring only if the three readers
    // split it the same way: this reading takes the whole
    // line, ci.yml's $(cat ...) word-splits and glob-expands
    // it, and README.md's local xargs word-splits it and
    // strips quotes and backslashes. A line carrying
    // whitespace, a quote, a backslash, or a glob character
    // would select one set here and another there - wider
    // in CI, where the pin below could stay green while the
    // gate ran more than it states - so no line carries
    // one. The cost is that a substring needing such a
    // character fails here until the readers are made to
    // agree some other way.
    assert.deepEqual(
      subsetLines.filter((line) => /[\s'"\\*?[]/.test(line)), [],
      'every Firefox subset line is one substring to the ' +
      'shell, to xargs, and to this reading');
    const subset = ['test/specs', 'test/visual', 'test/a11y']
      .flatMap((dir) => walk(dir, (f) => f.endsWith('.spec.mjs')))
      .filter((f) => subsetLines.some((line) => f.includes(line)))
      .sort();
    assert.deepEqual(subset, [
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
    ], 'the Firefox subset expands to the pinned spec files');
    // The two subset claims README.md makes hold of the
    // expansion above. ci.yml's comment names the areas
    // without a count, so this list is the count's one home.
    assert.ok(readme.includes('the Discord call to action spec is in it'),
      'README.md states the Discord spec is in the Firefox subset');
    assert.ok(subset.includes('test/specs/discord-cta.spec.mjs'),
      'the Discord spec is in the Firefox subset');
    assert.ok(readme.includes('The visual spec is not part of the Firefox subset.'),
      'README.md states the visual spec is outside the Firefox subset');
    assert.ok(!subset.some((f) => f.startsWith('test/visual/')),
      'no visual spec is in the Firefox subset');
    // Dependabot proposes the ecosystems README.md states,
    // weekly, from the repository root, with an open-pull-
    // request limit that lets proposals arrive: an ecosystem
    // dropped, an interval stretched, a directory moved off
    // the manifests, or a limit of 0 would leave bumps
    // unproposed while every gate above stayed green. The
    // config version is the one Dependabot reads and the
    // eslint group patterns are the pair the file's comment
    // groups: the whole groups block is enumerated as
    // written, so no exclude-patterns: or dependency-type:
    // narrows the group and no further pattern - in either
    // quoting - joins it; the cost is the usual one, that a
    // deliberate group change, quoting included, updates
    // this enumeration in the same change. The lines under
    // each schedule: are enumerated
    // as written, so the day is the stated Monday and no
    // time: or timezone: stands under either schedule. The
    // top-level and update-entry keys are
    // enumerated as the stated set, quoted spellings included
    // as written, so no further key stands in the file: an
    // ignore:/allow: narrowing which dependencies are
    // proposed, a cooldown: delaying them past the weekly
    // proposal, a target-branch: proposing bumps where the
    // gate above is not the required check, a
    // versioning-strategy: holding bumps to lockfile-only, a
    // registries: naming a registry the proposals resolve
    // through, or insecure-external-code-execution: allow
    // letting a proposed update run external code while
    // Dependabot prepares it. The cost is that narrowing,
    // delaying, retargeting, or unsecuring Dependabot
    // deliberately updates this enumeration in the same
    // change.
    const dependabotLines = read('.github/dependabot.yml').split('\n')
      .filter((line) => !line.trimStart().startsWith('#'));
    const dependabot = dependabotLines.join('\n');
    assert.doesNotMatch(dependabot, noYamlAnchor,
      'no YAML merge key or anchor evades the Dependabot readers');
    assert.doesNotMatch(dependabot, noYamlSpacedOrExplicitKey,
      'no space-before-colon or explicit YAML key evades the ' +
      'Dependabot readers');
    const dependabotEntries = [];
    const dependabotSchedules = [];
    let inSchedule = false;
    for (const line of dependabotLines) {
      const entry = line.match(/^ {2}- (['"]?[\w-]+['"]?):/);
      const key = line.match(/^ {4}(['"]?[\w-]+['"]?):/);
      if (entry) {
        dependabotEntries.push([entry[1]]);
        dependabotSchedules.push([]);
        inSchedule = false;
      } else if (key && dependabotEntries.length > 0) {
        dependabotEntries.at(-1).push(key[1]);
        inSchedule = key[1] === 'schedule';
      } else if (inSchedule) {
        const scheduleLine = line.match(/^ {6}(\S.*)$/);
        if (scheduleLine) dependabotSchedules.at(-1).push(scheduleLine[1]);
      }
    }
    assert.deepEqual(
      dependabotLines
        .map((line) => line.match(/^(['"]?[\w-]+['"]?):/)?.[1])
        .filter(Boolean),
      ['version', 'updates'],
      'Dependabot carries only its stated top-level keys');
    assert.deepEqual(dependabotEntries, [
      ['package-ecosystem', 'directory', 'schedule',
        'open-pull-requests-limit', 'groups'],
      ['package-ecosystem', 'directory', 'schedule',
        'open-pull-requests-limit'],
    ], 'each Dependabot update carries only its stated keys');
    assert.deepEqual(
      [...dependabot.matchAll(/^\s*- package-ecosystem: (\S+)$/gm)]
        .map((m) => m[1]),
      ['npm', 'github-actions'],
      'Dependabot covers npm and GitHub Actions');
    assert.deepEqual(dependabotSchedules, [
      ['interval: weekly', 'day: monday'],
      ['interval: weekly', 'day: monday'],
    ], 'each Dependabot schedule is weekly on Monday, with no ' +
      'time or timezone under it');
    assert.deepEqual(
      [...dependabot.matchAll(/^\s*directory: (\S+)$/gm)]
        .map((m) => m[1]),
      ['/', '/'],
      'Dependabot reads the repository root');
    // A floor, as with the job timeouts: raising the limit
    // only lets more proposals stand open, while a limit
    // below five - 0 above all, which proposes nothing -
    // narrows the update flow and fails.
    const prLimits =
      [...dependabot.matchAll(/^\s*open-pull-requests-limit: (\S+)$/gm)]
        .map((m) => m[1]);
    assert.equal(prLimits.length, 2,
      'each Dependabot update states an open-pull-requests-limit');
    for (const limit of prLimits) {
      assert.ok(/^\d+$/.test(limit) && Number(limit) >= 5,
        `Dependabot open-pull-requests-limit ${limit} is at least 5`);
    }
    assert.deepEqual(
      [...dependabot.matchAll(/^version: (\S+)$/gm)].map((m) => m[1]),
      ['2'],
      'the Dependabot config version is 2');
    const groupsStart = dependabotLines
      .findIndex((line) => line.trim() === 'groups:');
    const groupsEnd = dependabotLines
      .findIndex((line, i) => i > groupsStart && /^ {2}- /.test(line));
    assert.deepEqual(
      dependabotLines.slice(groupsStart, groupsEnd)
        .map((line) => line.trim()).filter(Boolean),
      ['groups:', 'eslint:', 'patterns:', '- eslint', "- '@eslint/js'"],
      'the Dependabot eslint group carries only its stated patterns');
    // The comments that state the pinning and the schedule
    // in words: Playwright stands at an exact version in
    // package.json (no range operator), which is what
    // ci.yml's comment claims, and Dependabot's comment
    // calls its schedule weekly, as the schedules pinned
    // above stand.
    assert.match(
      JSON.parse(read('package.json')).devDependencies.playwright,
      /^\d+\.\d+\.\d+$/, 'Playwright is exact-pinned in package.json');
    assert.ok(ci.includes('Playwright is exact-pinned'),
      'ci.yml states Playwright is exact-pinned');
    assert.ok(read('.github/dependabot.yml')
      .includes('The weekly schedule matches the'),
    'dependabot.yml states its weekly schedule');
    // The required-check names README.md lists are the job
    // names pinned above, the lint matrix lines included:
    // renaming a job or a matrix line without updating
    // README.md (and branch protection) fails here.
    for (const name of [
      'Lint and Node tests (Node 22)',
      'Lint and Node tests (Node 26)',
      'E2E (Chromium, incl. visual)',
      'Firefox subset',
      'Dependency audit',
    ]) {
      assert.ok(readme.includes(`\`${name}\``),
        `README.md lists the required check ${name}`);
    }
  });
});
