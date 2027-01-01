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
 *          states - the one home for them; README.md states the
 *          conclusions and references SECURITY.md - and the caps
 *          scramjet-patch.js restates for the page realm match
 *          common/config.js.
 * CONS-T6  The headline numbers the documents state - the tab
 *          cap and the other user-facing caps README.md states
 *          (bookmarks, closed tabs, downloads, suggestions,
 *          history window, find, custom engines, zoom levels),
 *          the Node and browser floors and
 *          quickstart port, the Scramjet version, and the socket
 *          sizing breakdown with its file-descriptor inequality -
 *          match the code, and the bridge surface SECURITY.md
 *          tables is the pinned one. Constants the documents do
 *          not restate are not pinned here; their one home is
 *          the code.
 * CONS-T7  The app version, Discord invite, and Corresponding
 *          Source repository stated in more than one place agree,
 *          README.md's Discord statements included.
 * CONS-T8  The configuration table in README.md lists exactly the
 *          environment variables config.js reads, with the defaults
 *          readConfig({}) produces and the ranges it enforces, the
 *          harness operator list is those variables plus LOCAL, and
 *          start.js (passing process.env whole to readConfig) and
 *          net.js (reading only UV_THREADPOOL_SIZE) are the only
 *          production files that touch process.env.
 * CONS-T9  The CI gate cannot be made green without running: the
 *          triggers, the read-only workflow token, each job's
 *          steps in order with no condition, shell, or working
 *          directory on a gate step, the SHA-pinned actions, the
 *          package.json scripts those steps invoke, and the
 *          Dependabot ecosystems and interval are the stated
 *          ones, judged on the parsed workflow so a meaning-same
 *          spelling (a trailing comment, flow style, quoting, a
 *          block run) stands. Every action step's inputs are
 *          pinned whole the same way: a cache restore whose
 *          path named the checkout (or whose key stopped naming
 *          the Playwright version) would hand a later run an
 *          older tree or older browsers in place of the ones
 *          under test, and an upload step's inputs are the
 *          stated evidence a failed run leaves. The failure-
 *          summary step's run is pinned whole in both jobs
 *          the same way, so a command appended after the
 *          stated script fails here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, walk, withoutComments, scanSource } from '../../support/repo-files.mjs';
import { OPERATOR_ENV_VARS } from '../../support/harness.mjs';
import { resolveLimits } from '../../../src/server/limits.js';
import { readConfig } from '../../../src/server/config.js';
import { parseLiveTags } from '../../../src/server/pages/html-tags.js';


/** Backtick-quoted names in a text fragment, in order. */
const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** Single-quoted strings in a text fragment, in order. */
const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);

function matchOne(text, pattern, what) {
  const m = text.match(pattern);
  assert.ok(m, `${what} not found`);
  return m;
}

/**
 * One match in code, judged on the code with comments removed and
 * required to be the only match: a value stated in a comment must
 * not shadow the definition the documents are checked against
 * (a leading `/* RATE_LIMIT = 3; *\/` would match first while the
 * real constant stood at another value, and the check would judge
 * the comment), and a second definition
 * in code is drift the first-match reader would hide the same way.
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

/** A `var NAME = <digits and multiplications>;` constant's value. */
function numericConstant(text, name) {
  const expr = codeMatchOne(text, new RegExp(`\\b${name}\\s*=\\s*([0-9][0-9*_ ]*);`), name)[1];
  return expr.split('*').reduce((acc, part) => acc * Number(part.trim().replaceAll('_', '')), 1);
}

/** A count as the documents spell it: thousands grouped with commas. */
const grouped = (n) => n.toLocaleString('en-US');

/*
 * The YAML subset ci.yml and dependabot.yml stand in, read as
 * values rather than spellings: block and flow mappings and
 * sequences, quoted and plain scalars, block scalars, and
 * comments (trailing ones included) all read as the value they
 * state, so CONS-T9 judges what the workflow does, not how a
 * line is spelled. A form outside the subset (an anchor, an
 * alias, a merge key, a duplicate key, a plain scalar wrapped
 * onto the next line) fails the parse instead of passing
 * unread: no such form stands in either file.
 */
function parseYaml(text, what) {
  const rawLines = text.split('\n');
  const stripComment = (line) => {
    let quote = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote === "'") {
        if (ch === "'") quote = line[i + 1] === "'" ? (i += 1, "'") : null;
      } else if (quote === '"') {
        if (ch === '\\') i += 1;
        else if (ch === '"') quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        return line.slice(0, i);
      }
    }
    return line;
  };
  const lines = [];
  rawLines.forEach((raw, index) => {
    const stripped = stripComment(raw).replace(/\s+$/, '');
    if (!stripped.trim()) return;
    lines.push({
      index,
      indent: stripped.length - stripped.trimStart().length,
      content: stripped.trimStart(),
    });
  });
  let pos = 0;
  const fail = (message) => assert.fail(`${what}: ${message}`);
  const scalar = (value) => {
    const v = value.trim();
    if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
      return v.slice(1, -1).replaceAll("''", "'");
    }
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
      try { return JSON.parse(v); } catch { fail(`unreadable quoted scalar: ${v}`); }
    }
    if (v === 'true') return true;
    if (v === 'false') return false;
    if (v === 'null' || v === '~' || v === '') return null;
    if (/^-?\d+$/.test(v)) return Number(v);
    if (/^[&*][\w-]+(\s|$)/.test(v) || /^[!|>@`]/.test(v)) {
      fail(`form outside the read subset: ${v}`);
    }
    return v;
  };
  const flow = (value) => {
    let i = 0;
    const skip = () => { while (/\s/.test(value[i] ?? '')) i += 1; };
    const parse = () => {
      skip();
      if (value[i] === '[' || value[i] === '{') {
        const close = value[i] === '[' ? ']' : '}';
        const isMap = close === '}';
        i += 1;
        const out = isMap ? {} : [];
        skip();
        if (value[i] === close) { i += 1; return out; }
        for (;;) {
          if (isMap) {
            const key = parse();
            skip();
            if (value[i] !== ':') fail(`flow mapping without a colon: ${value}`);
            i += 1;
            if (Object.hasOwn(out, key)) fail(`duplicate key: ${key}`);
            out[key] = parse();
          } else out.push(parse());
          skip();
          if (value[i] === ',') { i += 1; continue; }
          if (value[i] === close) { i += 1; return out; }
          fail(`unreadable flow value: ${value}`);
        }
      }
      if (value[i] === "'" || value[i] === '"') {
        const quote = value[i];
        let j = i + 1;
        while (j < value.length) {
          if (quote === '"' && value[j] === '\\') j += 1;
          else if (value[j] === quote) {
            if (quote === "'" && value[j + 1] === "'") j += 1;
            else break;
          }
          j += 1;
        }
        const token = value.slice(i, j + 1);
        i = j + 1;
        return scalar(token);
      }
      let j = i;
      while (j < value.length && !',]}:'.includes(value[j])) j += 1;
      // A colon inside a plain flow scalar (a time, a URL) is
      // part of it where no space follows; a colon the mapping
      // reader needs stands before a space or the closing brace.
      while (value[j] === ':' && !/[\s,}\]]/.test(value[j + 1] ?? ' ')) {
        j += 1;
        while (j < value.length && !',]}:'.includes(value[j])) j += 1;
      }
      const token = value.slice(i, j);
      i = j;
      return scalar(token);
    };
    const out = parse();
    skip();
    if (i !== value.length) fail(`trailing text after a flow value: ${value}`);
    return out;
  };
  const inlineValue = (value, keyIndent) => {
    const v = value.trim();
    if (/^[|>][+-]?\d*$/.test(v)) {
      // A block scalar: the lines indented past its key,
      // dedented by the first of them.
      const body = [];
      let blockIndent = null;
      while (pos < lines.length && lines[pos].indent > keyIndent) {
        if (blockIndent === null) blockIndent = lines[pos].indent;
        body.push(rawLines[lines[pos].index].slice(blockIndent));
        pos += 1;
      }
      return (v.startsWith('>') ? body.join(' ') : body.join('\n')).trim();
    }
    if (v.startsWith('[') || v.startsWith('{')) return flow(v);
    return scalar(v);
  };
  const splitKey = (content) => {
    let quote = null;
    let depth = 0;
    for (let i = 0; i < content.length; i += 1) {
      const ch = content[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === '[' || ch === '{') depth += 1;
      else if (ch === ']' || ch === '}') depth -= 1;
      else if (ch === ':' && depth === 0 &&
          (i === content.length - 1 || content[i + 1] === ' ')) {
        return [scalar(content.slice(0, i)), content.slice(i + 1).trim()];
      }
    }
    return null;
  };
  function parseBlock(indent) {
    if (pos >= lines.length || lines[pos].indent < indent) return null;
    if (lines[pos].content === '-' || lines[pos].content.startsWith('- ')) {
      const out = [];
      while (pos < lines.length && lines[pos].indent === indent &&
          (lines[pos].content === '-' || lines[pos].content.startsWith('- '))) {
        const rest = lines[pos].content.slice(1).trimStart();
        const itemIndent = indent + (lines[pos].content.length - rest.length);
        if (!rest) {
          pos += 1;
          out.push(parseBlock(lines[pos]?.indent ?? indent + 1));
        } else if (splitKey(rest)) {
          // A mapping whose first entry stands on the dash line:
          // read it at the column that entry starts in.
          lines[pos] = { ...lines[pos], indent: itemIndent, content: rest };
          out.push(parseBlock(itemIndent));
        } else {
          pos += 1;
          out.push(inlineValue(rest, indent));
        }
      }
      return out;
    }
    const out = {};
    while (pos < lines.length && lines[pos].indent === indent) {
      const split = splitKey(lines[pos].content);
      if (!split) fail(`unreadable line: ${lines[pos].content}`);
      const [key, rest] = split;
      if (key === '<<') fail('a merge key stands outside the read subset');
      if (Object.hasOwn(out, key)) fail(`duplicate key: ${key}`);
      pos += 1;
      if (rest) out[key] = inlineValue(rest, indent);
      else if (pos < lines.length && lines[pos].indent > indent) {
        out[key] = parseBlock(lines[pos].indent);
      } else if (pos < lines.length && lines[pos].indent === indent &&
          (lines[pos].content === '-' || lines[pos].content.startsWith('- '))) {
        out[key] = parseBlock(indent);
      } else out[key] = null;
    }
    return out;
  }
  const out = parseBlock(lines[0]?.indent ?? 0);
  if (pos !== lines.length) fail(`unreadable line: ${lines[pos].content}`);
  return out;
}

describe('consistency', () => {
  it('CONS-T2: the permission feature list is identical in config, SECURITY.md, delegation, patch, and wording', () => {
    const config = withoutComments(read('public/assets/js/common/config.js'));
    const features = quoted(codeMatchOne(config, /PERMISSION_FEATURES: Object\.freeze\(\[([\s\S]*?)\]\)/, 'PERMISSION_FEATURES')[1]);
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
    // unprompted ones; the seven prompted features without such a name
    // are absent, controlled by the prompt alone.
    const tabModel = withoutComments(read('public/assets/js/container/tab-model.js'));
    const allow = codeMatchOne(tabModel, /var TAB_ALLOW_ENTRIES = Object\.freeze\(\[([\s\S]*?)\]\);/, 'TAB_ALLOW')[1];
    const delegated = [...allow.matchAll(/"([a-z-]+) 'self'"/g)].map((m) => m[1]);
    const noPolicyName = backticked(
      matchOne(security, /Seven prompted features \(([^)]+)\) have no `Permissions-Policy` name/, 'features without a policy name')[1]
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

    // The patch's intercepted set, extracted from the places a
    // request's features are derived: fixedFeatures([...]) tables,
    // confirmAll([...]) / confirmPermission([...]) calls, the
    // `features: [...]` of a derived request object, the media
    // constraints' features.push('...'), the credential derivation's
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
    for (const m of patch.matchAll(/features\.push\('([^']+)'\)/g)) intercepted.add(m[1]);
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
      /gated\(this, [^,]+,\s*(?:Array\.prototype\.slice\.call\(arguments\)|callFn\(arraySlice, arguments\)), \[([^\]]*)\]/g
    )) addList(m[1]);
    // idle-detection stands in the config for its
    // permissions.query answer alone (config.js): no request
    // API stands in a proxied document to intercept.
    assert.deepEqual(
      [...intercepted].sort(),
      features.filter((f) => f !== 'idle-detection').sort(),
      'the patch intercepts exactly the config features'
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

    const maxFeatures = Number(codeMatchOne(config, /MAX_PERMISSION_FEATURES: (\d+)/, 'MAX_PERMISSION_FEATURES')[1]);
    assert.ok(security.includes(`a feature list of at most ${maxFeatures} entries`), 'SECURITY.md feature-list cap');

    const inFlight = numericConstant(bridge, 'MAX_PERMISSION_IN_FLIGHT');
    const perTab = numericConstant(bridge, 'MAX_PERMISSION_PER_TAB');
    assert.ok(
      security.includes(`In-flight requests are capped (${inFlight} overall, ${perTab} per tab)`),
      'SECURITY.md in-flight caps'
    );

    // The queue cap is config's one definition: the
    // container refuses past it and the protocol bounds a
    // tab's permissionWaiting by it.
    const queue = Number(codeMatchOne(config, /MAX_PERMISSION_QUEUE: (\d+)/, 'MAX_PERMISSION_QUEUE')[1]);
    assert.ok(
      security.includes(`at most ${queue} distinct requests are showing or queued`),
      'SECURITY.md queue cap'
    );

    const timeoutSeconds = numericConstant(container, 'PERMISSION_DIALOG_TIMEOUT_MS') / 1000;
    assert.ok(security.includes(`left unanswered for ${timeoutSeconds} seconds`), 'SECURITY.md dialog timeout');

    const cooldownMinutes = numericConstant(container, 'PERMISSION_BLOCK_COOLDOWN_MS') / 60000;
    assert.ok(security.includes(`starts a ${cooldownMinutes}-minute cooldown`), 'SECURITY.md block cooldown');

    const maxGrants = numericConstant(schema, 'MAX_PERMISSIONS');
    assert.ok(security.includes(`At most ${maxGrants} entries are stored`), 'SECURITY.md stored-grant cap');

    // The activation guard is one shared interval
    // (common/config.js): the permission dialog and the
    // external-scheme toast both read it from there, so the
    // number SECURITY.md states covers both and neither module
    // restates it.
    const guardMs = Number(codeMatchOne(config, /ACTIVATION_GUARD_MS: (\d+)/, 'ACTIVATION_GUARD_MS')[1]);
    assert.ok(security.includes(`ignore activation for ${guardMs} ms`), 'SECURITY.md activation guard');
    assert.ok(codeIncludes(dialog, 'C.ACTIVATION_GUARD_MS'),
      'permission-dialog.js reads the shared activation guard');
    assert.ok(codeIncludes(container, 'C.ACTIVATION_GUARD_MS'),
      'container.js reads the shared activation guard');
    assert.ok(!/\b(?:GRANT|CONFIRM)_GUARD_MS\b/.test(withoutComments(dialog + container)),
      'no module restates the activation guard');

    const backgroundSeconds = numericConstant(container, 'PERMISSION_BACKGROUND_TIMEOUT_MS') / 1000;
    assert.ok(security.includes(`waits at most ${backgroundSeconds} seconds`), 'SECURITY.md background-request wait');

    const grantDays = numericConstant(schema, 'PERMISSION_TTL_MS') / (24 * 60 * 60 * 1000);
    assert.ok(security.includes(`for ${grantDays} days from when it was saved`), 'SECURITY.md grant lifetime');
    // README.md carries the conclusions and points at the one
    // home for the numbers; the reference itself is pinned so it
    // cannot rot away silently.
    assert.ok(read('README.md').includes('[SECURITY.md](SECURITY.md#site-permissions)'),
      'README.md references the SECURITY.md permission numbers');
    assert.ok(security.includes('## Site permissions'), 'the referenced section exists');

    // scramjet-patch.js runs in the page realm and cannot read
    // common/config.js, so it restates the permission-detail caps
    // as its own constants; the restated values must stay the
    // config values, or the page-side cleaning and the shell-side
    // validation would disagree about what a valid detail is.
    const patch = read('public/assets/js/container/scramjet-patch.js');
    const configCap = (name) => Number(codeMatchOne(config, new RegExp(`\\b${name}: (\\d+)`), name)[1]);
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
    const configValue = (name) => Number(codeMatchOne(config, new RegExp(`\\b${name}: (\\d+)`), name)[1]);

    // The numbers a user or operator reads first: the tab cap
    // and the other user-facing caps below, the Node floor and
    // quickstart port (CONS-T8 pins the configuration table's
    // port), and the Scramjet version
    // vendor/scramjet/UPSTREAM.md records.
    assert.ok(
      readme.includes(
        `at most ${configValue('MAX_TABS')} open at once. The cap is fixed, not a setting: ${configValue('MAX_TABS')} is a design choice`
      ),
      'README.md tab cap'
    );
    // The other caps a user meets, stated in README.md's shell
    // description: each phrase is built from the constant that
    // enforces it (common/config.js, and the settings store for
    // the two list caps that live there), so moving a cap in
    // code alone, or restating it wrongly in README.md, fails.
    const store = read('public/assets/js/common/settings/store.js');
    const zoomLevels = codeMatchOne(
      config, /ZOOM_LEVELS: Object\.freeze\(\[([^\]]*)\]\)/, 'ZOOM_LEVELS')[1]
      .match(/\d+/g);
    const userCaps = [
      [`The in-memory reopen stack holds the last ` +
        `${configValue('MAX_CLOSED_STACK')} close actions`,
        'reopen stack cap'],
      [`The last ${configValue('MAX_CLOSED_STACK')} close actions ` +
        'can be reopened', 'reopen stack cap restated'],
      [`Page zoom steps through ${zoomLevels.slice(0, -1).join(', ')} ` +
        `and ${zoomLevels.at(-1)}%`, 'zoom levels'],
      [`At most ${configValue('MAX_FIND_MATCHES')} matches are ` +
        'highlighted and counted', 'find match cap'],
      [`The query is at most ${configValue('MAX_FIND_QUERY')} characters`,
        'find query cap'],
      [`bookmarks and their folders (at most ${configValue('MAX_BOOKMARKS')} entries in all,`,
        'bookmark cap'],
      [`restoring closed tabs (the last ` +
        `${numericConstant(store, 'MAX_CLOSED_TABS')} distinct addresses`,
        'closed-tab cap'],
      [`the download list (the last ` +
        `${numericConstant(store, 'MAX_DOWNLOADS')} downloads started`,
        'download list cap'],
      [`longer than ${configValue('MAX_STORED_URL')} characters ` +
        'are never stored', 'stored address cap'],
      [`The saved session holds at most ${configValue('MAX_TABS')} ` +
        'tabs in all', 'saved session cap'],
      [`suggestions (at most ${configValue('MAX_SUGGESTIONS')};`,
        'suggestion cap'],
      [`the ${configValue('MAX_HISTORY_LIST_ENTRIES')} most recent ` +
        'matches per tab are shown', 'history search window'],
      [`it shows a ${configValue('MAX_HISTORY_LIST_ENTRIES')}-entry window`,
        'history window'],
      [`Custom engines can be added (at most ` +
        `${configValue('MAX_CUSTOM_ENGINES')}; name at most ` +
        `${configValue('MAX_ENGINE_NAME')} characters; template at most ` +
        `${configValue('MAX_ENGINE_TEMPLATE')} characters`,
        'custom engine caps'],
    ];
    for (const [phrase, what] of userCaps) {
      assert.ok(readme.includes(phrase), `README.md ${what}: ${phrase}`);
    }
    const pkg = JSON.parse(read('package.json'));
    const nodeFloor = matchOne(pkg.engines.node, />=([\d.]+)/, 'engines floor')[1]
      .replace(/\.0$/, '');
    assert.ok(readme.includes(`Requires Node.js ${nodeFloor} or later.`),
      'README.md Node floor matches engines');
    // The browser floor stands in three places: the build's
    // BROWSER_TARGET (its one home), README.md's stated
    // targets, and the eslint post-floor API list's comment.
    // Both restatements are built from the target here, so
    // moving the floor in one place alone fails.
    const browserFloor = quoted(codeMatchOne(
      read('scripts/build-assets.mjs'),
      /const BROWSER_TARGET = \[([^\]]*)\];/, 'BROWSER_TARGET')[1])
      .map((target) => {
        const m = matchOne(target, /^([a-z]+)([\d.]+)$/,
          'browser target');
        return m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2];
      });
    assert.ok(readme.includes(
      'The build targets ' +
      browserFloor.map((floor) => floor + '+').join(', ')
        .replace(/, ([^,]*)$/, ', and $1') + '.'),
    'README.md browser floor matches BROWSER_TARGET');
    assert.ok(read('eslint.config.js').includes(
      '(' + browserFloor.join(', ') + ';'),
    'eslint.config.js browser floor matches BROWSER_TARGET');
    // The development floor README.md states is the server's
    // floor in the 22 line: the lint toolchain's engines range
    // sets it, with the a11y scan's floor just under it.
    // Neither range stands
    // in package.json, so a bump moving either would leave the
    // stated floor stale green; both are pinned as the lockfile
    // records them, so such a bump fails here until rechecked.
    const lock = JSON.parse(read('package-lock.json'));
    assert.equal(lock.packages['node_modules/eslint'].engines.node,
      '^20.19.0 || ^22.13.0 || >=24', 'lint toolchain engines range');
    assert.equal(
      lock.packages['node_modules/@axe-core/playwright'].engines.node,
      '>=22.12.0', 'a11y scan engines floor');
    assert.ok(readme.includes(
      'Development requires Node.js 22.13 or later in the 22 line, ' +
      'or 24 or later'), 'README.md development Node floor');
    assert.ok(
      readme.includes(`npm start          # http://localhost:${readConfig({}).port}`),
      'README.md quickstart address matches the default port'
    );
    const scramjetVersion = matchOne(
      upstream, /@mercuryworkshop\/scramjet@([0-9]+\.[0-9]+\.[0-9]+)/, 'vendored Scramjet version'
    )[1];
    assert.ok(
      readme.includes(`Scramjet](https://github.com/MercuryWorkshop/scramjet) v${scramjetVersion} `),
      'README.md Scramjet version matches vendor/scramjet/UPSTREAM.md'
    );

    // The socket sizing README.md provisions from: each
    // profile's breakdown follows from its caps, and the stated
    // file-descriptor limit exceeds the socket total. The figure
    // itself is provisioning guidance, so the inequality is what
    // is pinned, not the figure. The limits stand in profile
    // order (standard, then small), with the small figure
    // restated in the LIMIT_PROFILE row (CONS-T8's row).
    const fdLimits = [...readme.matchAll(
      /file-descriptor limit of at least ([\d,]+)/g)]
      .map((m) => Number(m[1].replaceAll(',', '')));
    assert.equal(fdLimits.length, 3,
      'README.md states a file-descriptor limit per profile, ' +
      'the small one restated in its row');
    const socketTotals = {};
    ['standard', 'small'].forEach((profile, i) => {
      const limits = resolveLimits(profile);
      const sockets = limits.maxHttpConnections +
        2 * limits.maxWispConnectionsTotal +
        limits.streamLimitGlobal + limits.connectingLimitGlobal;
      socketTotals[profile] = sockets;
      assert.ok(
        readme.includes(
          `${grouped(limits.maxHttpConnections)} + 2\u00d7${grouped(limits.maxWispConnectionsTotal)} + ` +
          `${grouped(limits.streamLimitGlobal)} + ${grouped(limits.connectingLimitGlobal)} = ${grouped(sockets)} sockets`
        ),
        `README.md ${profile} socket total follows from the caps`
      );
      assert.ok(fdLimits[i] > sockets,
        `the stated ${profile} file-descriptor limit ` +
        `(${fdLimits[i]}) exceeds the socket total (${sockets})`);
    });
    assert.equal(fdLimits[2], fdLimits[1],
      'the LIMIT_PROFILE row restates the small file-descriptor limit');
    assert.ok(
      readme.includes(
        `about ${grouped(socketTotals.small)} sockets by the sizing formula`),
      'the LIMIT_PROFILE row restates the small socket total');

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
    // config value, and the bridge download and no-content
    // checks must read it
    // from config rather than restating it.
    const maxStoredUrl = configValue('MAX_STORED_URL');
    const patchCaps = codeMatches(
      read('public/assets/js/container/scramjet-patch.js'),
      /(?:externalHref|externalAction)\.length > (\d+)/g)
      .map((m) => Number(m[1]));
    assert.deepEqual(patchCaps, [maxStoredUrl, maxStoredUrl],
      'scramjet-patch.js restates MAX_STORED_URL in both external-address checks');
    assert.equal(
      codeMatches(bridgeProxy, /req\.url\.length <= C\.MAX_STORED_URL/g).length, 3,
      'the bridge download and no-content checks cap the address at C.MAX_STORED_URL');
    assert.ok(
      !new RegExp(`\\b${maxStoredUrl}\\b`).test(withoutComments(bridgeProxy)),
      'bridge-proxy.js restates no stored-address cap literal');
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
    // The links themselves are read as live tags, not as raw
    // text: the invite spelled in a comment, on a hidden or
    // click-disabled anchor, or without its target and rel
    // is no call to action a reader can follow, while a
    // meaning-same spelling (attribute order, quoting, an
    // added class, the case-insensitive target and rel
    // keywords in another case) stands. A hiding class or
    // a hidden ancestor is not read here; the anchor's own
    // form is what this check pins.
    const liveAnchor = (page, id, href, what) => {
      const anchors = parseLiveTags(read(page))
        .filter((tag) => tag.name === 'a' && tag.attrs.get('id') === id);
      assert.equal(anchors.length, 1,
        `${page} carries exactly one live ${what} link`);
      const [anchor] = anchors;
      assert.equal(anchor.depth, 0,
        `${page} ${what} link stands in the page, not in inert content`);
      assert.equal(anchor.attrs.get('href'), href,
        `${page} ${what} link names ${href}`);
      assert.equal((anchor.attrs.get('target') ?? '').toLowerCase(), '_blank',
        `${page} ${what} link opens a new tab`);
      const rel = (anchor.attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
      assert.ok(rel.includes('noopener') && rel.includes('noreferrer'),
        `${page} ${what} link carries rel="noopener noreferrer"`);
      const style = (anchor.attrs.get('style') ?? '')
        .toLowerCase().replace(/\s+/g, '');
      assert.ok(
        !anchor.attrs.has('hidden') && !anchor.attrs.has('onclick') &&
          !style.includes('display:none') &&
          !style.includes('visibility:hidden'),
        `${page} ${what} link is visible and follows its href when clicked`);
    };
    for (const page of ['public/internal/newtab.html', 'public/internal/version.html']) {
      liveAnchor(page, 'discord-link', invite, 'Discord invite');
    }
    // README.md states the invite's two homes and the Discord
    // spec's place in the Firefox subset; deleting either
    // statement fails here, as deleting a link above does.
    const readme = read('README.md');
    assert.ok(
      readme.includes(
        'the Discord invite is linked there and on the New Tab page'),
      'README.md states where the Discord invite is linked',
    );
    assert.ok(
      readme.includes('the Discord call to action spec is in it'),
      'README.md states the Discord spec stands in the Firefox subset',
    );
    // The Version page's Corresponding Source link names the
    // repository package.json states, in a real browser tab like
    // the Discord link beside it - never a proxied navigation.
    const source = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
    liveAnchor('public/internal/version.html', 'source-link', source,
      'Corresponding Source');
  });

  it('CONS-T8: the README configuration table matches the variables config.js reads', () => {
    const readme = read('README.md');
    const section = matchOne(readme, /## Configuration\n([\s\S]*?)\n## /, 'Configuration section')[1];
    const rows = [...section.matchAll(/^\| `([A-Z_]+)` \| ([^|]+) \| ([^|]+) \|$/gm)]
      .map((m) => ({ name: m[1], fallback: m[2].trim(), meaning: m[3].trim() }));
    assert.ok(rows.length > 0, 'configuration rows found');
    assert.equal(new Set(rows.map((r) => r.name)).size, rows.length, 'no variable listed twice');

    // config.js is the only place environment variables are read
    // (its header states it), so the names it reads are the set the
    // table must list: a variable added there without a row, or a
    // row left behind for one removed, fails here. The names are
    // read as env.NAME, env['NAME'], or destructured from env;
    // all three spellings count.
    const configText = withoutComments(read('src/server/config.js'));
    const readNames = new Set([
      ...[...configText.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]),
      ...[...configText.matchAll(/\benv\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g)].map((m) => m[1]),
      ...[...configText.matchAll(/\{([^}]*)\}\s*=\s*env\b/g)]
        .flatMap((m) => [...m[1].matchAll(/\b([A-Z][A-Z0-9_]*)\b/g)].map((name) => name[1])),
    ]);
    // And process.env itself is touched in exactly two production
    // files: start.js passes it whole to readConfig, and net.js
    // reads only the runtime's UV_THREADPOOL_SIZE, which is not a
    // server variable the table lists. A further file reading it
    // directly would be a variable the table cannot see. The
    // touch is read as the process.env token itself, however it
    // stands - read through (process.env?.NAME, process.env
    // .NAME, process .env.NAME, process['env'].NAME), passed,
    // or held as a value ({ e: process.env }, a ternary arm) -
    // in comment-stripped text, so a comment mention is not a
    // touch. A mention inside a string literal counts as one:
    // that is the cost of the token reading, and it fails
    // loudly for the string to be rewritten, where a narrower
    // reading passed the forms above unseen. An alias for
    // process itself ({ env } = process, const p = process) is
    // not read here, as an alias is not followed elsewhere.
    const envTouchers = ['index.js', ...walk('src', (f) => f.endsWith('.js')),
      ...walk('scripts', (f) => f.endsWith('.mjs'))]
      .filter((f) => /\bprocess\s*(?:\??\.\s*env\b|\[\s*['"]env['"]\s*\])/
        .test(withoutComments(read(f))));
    assert.deepEqual(
      envTouchers,
      ['src/server/start.js', 'src/server/wisp/server/net.js'],
      'start.js and net.js are the only production files that touch process.env'
    );
    assert.deepEqual(
      [...withoutComments(read('src/server/wisp/server/net.js'))
        .matchAll(/process\.env\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
      ['UV_THREADPOOL_SIZE'],
      'net.js reads only UV_THREADPOOL_SIZE from process.env'
    );
    assert.deepEqual(rows.map((r) => r.name).sort(), [...readNames].sort(),
      'the table lists exactly the variables config.js reads');
    // The harness restates the same set (plus LOCAL, which no
    // entry point reads) to strip it from a spawned child's
    // environment: a variable config.js gains without standing
    // there would reach a spec's child from the caller's
    // environment, and one left there after config.js drops it
    // is a name stripped for nothing.
    assert.deepEqual([...OPERATOR_ENV_VARS].sort(),
      [...readNames, 'LOCAL'].sort(),
      'the harness operator list is exactly the variables ' +
      'config.js reads, plus LOCAL');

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
    assert.deepEqual(Object.keys(stated).sort(), [...readNames].sort(),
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
    // TRUSTED_PROXY and MAX_CLIENT_BYTES_PER_SECOND state no range
    // and readConfig bounds neither above, so they stand outside.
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
  });

  it('CONS-T9: the CI gate runs as stated and cannot be made green without running', () => {
    const readme = read('README.md');
    const ci = parseYaml(read('.github/workflows/ci.yml'), 'ci.yml');

    // The top level is exactly the stated keys: a top-level env
    // or defaults block (a shell or a baseline-updating variable
    // handed to every step) has nowhere to stand.
    assert.deepEqual(Object.keys(ci).sort(),
      ['concurrency', 'jobs', 'name', 'on', 'permissions'],
      'ci.yml top-level keys');
    assert.equal(ci.name, 'CI', 'the workflow name');
    // The triggers are the stated set with the stated reach:
    // dropping the pull-request trigger, narrowing it to named
    // branches, or stretching the weekly schedule fails here.
    assert.deepEqual(ci.on, {
      push: { branches: ['main'] },
      pull_request: null,
      schedule: [{ cron: '17 3 * * 1' }],
    }, 'the workflow triggers');
    assert.deepEqual(ci.permissions, { contents: 'read' },
      'the workflow token is read-only');
    assert.deepEqual(ci.concurrency, {
      group: 'ci-${{ github.event_name == \'pull_request\' && github.ref || github.run_id }}',
      'cancel-in-progress': '${{ github.event_name == \'pull_request\' }}',
    }, 'a main or scheduled run is never cancelled by a newer one');

    // No value anywhere in the workflow names a secret, the
    // baseline-recapture switch, or a Node options override:
    // each would let a step send credentials out, rewrite the
    // visual baselines instead of judging them, or alter the
    // test runner the gate commands start.
    const strings = [];
    const collect = (value) => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') {
        Object.values(value).forEach(collect);
      }
    };
    collect(ci);
    for (const banned of ['secrets.', 'YOROXY_UPDATE_BASELINES', 'NODE_OPTIONS']) {
      assert.ok(!strings.some((s) => s.includes(banned)),
        `no ci.yml value names ${banned}`);
    }

    // Each job's steps in order, named by the action they use
    // or the command they run. The sequence is the gate: a step
    // added (a secrets-sending one included), dropped, or
    // replaced (npm ci by npm install) fails here. The failure
    // summary's script stands under its own name; its run is
    // pinned whole below.
    // Split so STRUCT-T1's edge scan does not read the quoted
    // command as a module edge of this spec.
    const versionRun =
      'echo "version=$(node -p "requ' +
      'ire(\'./node_modules/playwright/package.json\').version")" >> "$GITHUB_OUTPUT"';
    const expectedJobs = {
      'lint-node': {
        name: 'Lint and Node tests (Node ${{ matrix.node }})',
        timeout: 15,
        steps: [
          'actions/checkout', 'actions/setup-node', 'npm ci',
          'npm run lint', 'npm run verify:vendor', 'npm run test:node',
        ],
      },
      e2e: {
        name: 'E2E (Chromium, incl. visual)',
        timeout: 30,
        steps: [
          'actions/checkout', 'actions/setup-node', 'npm ci',
          versionRun, 'actions/cache/restore',
          'npx --no-install playwright install --with-deps chromium',
          'npx --no-install playwright install-deps chromium',
          'actions/cache/save', 'npm test', 'failure-summary',
          'actions/upload-artifact',
        ],
      },
      firefox: {
        name: 'Firefox subset',
        timeout: 20,
        steps: [
          'actions/checkout', 'actions/setup-node', 'npm ci',
          'npm run verify:vendor', versionRun,
          'actions/cache/restore',
          'npx --no-install playwright install --with-deps firefox',
          'npx --no-install playwright install-deps firefox',
          'actions/cache/save',
          'node test/run-all.mjs $(cat test/firefox-subset.txt)',
          'failure-summary', 'actions/upload-artifact',
        ],
      },
      audit: {
        name: 'Dependency audit',
        timeout: 10,
        steps: ['actions/checkout', 'actions/setup-node', 'npm run audit'],
      },
    };
    assert.deepEqual(Object.keys(ci.jobs), Object.keys(expectedJobs),
      'the workflow jobs');
    // The only conditional steps are the browser install, its
    // system-libraries alternative, the cache save, and the two
    // failure-reporting steps, each on its stated condition. A
    // gate step carries no condition at all, so none can be
    // skipped into a green check; the ${{ }} wrapper and its
    // spacing are spelling, judged away.
    const expectedIf = (kind) => {
      if (kind.includes('playwright install --with-deps') ||
          kind === 'actions/cache/save') {
        return "steps.playwright-cache.outputs.cache-hit != 'true'";
      }
      if (kind.includes('playwright install-deps')) {
        return "steps.playwright-cache.outputs.cache-hit == 'true'";
      }
      if (kind === 'failure-summary' || kind === 'actions/upload-artifact') {
        return 'failure() || cancelled()';
      }
      return undefined;
    };
    const normalizeIf = (value) => value === undefined ? undefined
      : String(value).trim()
        .replace(/^\$\{\{/, '').replace(/\}\}$/, '').trim()
        .replace(/\s+/g, ' ');
    // The only environment a step carries is the stated test
    // parallelism and, in the Firefox job, the engine choice.
    const expectedEnv = (jobId, kind) => {
      if (kind === 'npm test') return { YOROXY_TEST_JOBS: '4' };
      if (jobId === 'firefox' && kind.startsWith('node test/run-all.mjs')) {
        return { YOROXY_TEST_BROWSER: 'firefox', YOROXY_TEST_JOBS: '4' };
      }
      return undefined;
    };
    const stepKind = (step) => {
      if (step.uses) return String(step.uses).split('@')[0];
      const run = String(step.run ?? '').trim();
      return run.startsWith('if [ -f test/reports/summary.json ]')
        ? 'failure-summary' : run;
    };
    for (const [jobId, expected] of Object.entries(expectedJobs)) {
      const job = ci.jobs[jobId];
      // A job-level if, env, defaults, permissions, secrets, or
      // continue-on-error has nowhere to stand: the keys are
      // exactly the stated ones (strategy in the lint job).
      assert.deepEqual(Object.keys(job).sort(),
        jobId === 'lint-node'
          ? ['name', 'runs-on', 'steps', 'strategy', 'timeout-minutes']
          : ['name', 'runs-on', 'steps', 'timeout-minutes'],
        `${jobId} job keys`);
      assert.equal(job.name, expected.name, `${jobId} job name`);
      assert.equal(job['runs-on'], 'ubuntu-latest', `${jobId} runner`);
      assert.equal(job['timeout-minutes'], expected.timeout,
        `${jobId} timeout`);
      if (jobId === 'lint-node') {
        assert.deepEqual(job.strategy,
          { 'fail-fast': false, matrix: { node: [22, 26] } },
          'the lint matrix runs both Node lines to completion');
      }
      assert.deepEqual(job.steps.map(stepKind), expected.steps,
        `${jobId} steps in order`);
      for (const step of job.steps) {
        const kind = stepKind(step);
        // No shell, working directory, or continue-on-error on
        // any step: each is a way to run a gate command as
        // something else, or not at all, and still pass.
        assert.deepEqual(
          Object.keys(step).filter((key) =>
            !['name', 'id', 'if', 'uses', 'with', 'run', 'env']
              .includes(key)),
          [], `${jobId} ${kind}: step keys`);
        assert.equal(normalizeIf(step.if), expectedIf(kind),
          `${jobId} ${kind}: condition`);
        const env = step.env && Object.fromEntries(
          Object.entries(step.env).map(([k, v]) => [k, String(v)]));
        assert.deepEqual(env, expectedEnv(jobId, kind),
          `${jobId} ${kind}: environment`);
        if (step.uses) {
          assert.match(String(step.uses),
            /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/,
            `${jobId} ${kind}: pinned by commit SHA`);
        }
        // The step ids the cache key and the install/save
        // conditions name: renaming one leaves the pinned
        // expressions standing while they read an output no
        // step produces (an empty version in the key, an
        // empty cache-hit in every condition), so the ids are
        // stated beside the expressions that read them. No
        // other step carries an id.
        assert.equal(step.id,
          kind === versionRun ? 'playwright-version'
            : kind === 'actions/cache/restore' ? 'playwright-cache'
              : undefined,
          `${jobId} ${kind}: step id`);
        // Every action step's inputs whole, not the keys this
        // check happens to read: an input added beside the
        // stated ones (a cache lookup-only or restore-keys, an
        // upload compression level) changes what the step does
        // unstated. Values are judged as GitHub reads them -
        // inputs arrive as strings, so a quoted 'false', '22'
        // or '14' is the stated value spelled the other way,
        // as the checkout check has always read it.
        const inputs = Object.fromEntries(
          Object.entries(step.with ?? {})
            .map(([key, value]) => [key, String(value)]));
        if (kind === 'actions/checkout') {
          assert.deepEqual(inputs, { 'persist-credentials': 'false' },
            `${jobId} checkout inputs`);
        }
        if (kind === 'actions/setup-node') {
          // The audit job installs nothing, so it caches
          // nothing; every other job's npm cache is keyed on
          // the lockfile alone.
          assert.deepEqual(inputs, jobId === 'audit'
            ? { 'node-version': '22' }
            : {
              // The browser jobs stand at the engines floor
              // itself, so a floor the suite cannot run on
              // fails there; the lint matrix names lines.
              'node-version': jobId === 'lint-node'
                ? '${{ matrix.node }}' : '22.13.0',
              cache: 'npm',
              'cache-dependency-path': 'package-lock.json',
            }, `${jobId} setup-node inputs`);
        }
        if (kind === 'actions/cache/restore' ||
            kind === 'actions/cache/save') {
          // The path is the browser cache directory and
          // nothing wider: a path naming the checkout would
          // save this run's tree and restore it over the next
          // run's checkout, so broken new code would be judged
          // by the old tree's green. The key names the OS,
          // architecture, browser, runner image and installed
          // Playwright version, and no restore-keys prefix
          // stands beside it: a partial restore would bring
          // back another version's browsers (ci.yml).
          assert.deepEqual(inputs, {
            path: '~/.cache/ms-playwright',
            key: 'playwright-${{ runner.os }}-${{ runner.arch }}-' +
              `${jobId === 'e2e' ? 'chromium' : 'firefox'}-` +
              '${{ env.ImageOS }}-' +
              '${{ steps.playwright-version.outputs.version }}',
          }, `${jobId} ${kind} inputs`);
        }
        if (kind === 'actions/upload-artifact') {
          // The evidence a failed run leaves, whole: the
          // report paths (the visual diffs in the Chromium
          // job only), a same-named artifact from an earlier
          // attempt replaced, no failure of its own when the
          // run died before writing reports, and the stated
          // retention.
          assert.deepEqual(inputs, {
            name: jobId === 'e2e' ? 'e2e-reports' : 'firefox-reports',
            overwrite: 'true',
            path: [
              'test/reports/junit.xml',
              'test/reports/summary.json',
              ...(jobId === 'e2e' ? ['test/reports/visual-diffs/'] : []),
              'test/reports/failures/',
            ].join('\n'),
            'if-no-files-found': 'ignore',
            'retention-days': '14',
          }, `${jobId} upload-artifact inputs`);
        }
        if (kind === 'failure-summary') {
          // The script whole (ci.yml), in both jobs: it reads
          // the summary run-all wrote, names each failure's
          // file, test and error, flattens newlines and
          // backticks and fences the lines so arbitrary test
          // text cannot inject its own headings or HTML into
          // the run summary, and a summary jq cannot parse is
          // given up on with exit 0 so the step never adds a
          // failure of its own. Pinned whole, not at its
          // load-bearing points: a line appended after the
          // stated script - one more command the step runs
          // on failure - would stand beside every fragment
          // a fragment pin reads.
          assert.equal(String(step.run), [
            'if [ -f test/reports/summary.json ]; then',
            '  lines=$(jq -r \'.failures[] | "- \\(.file) ' +
              '\\(.name): \\(.error)" | ' +
              'gsub("[\\n\\r`]+"; " ")\' ' +
              'test/reports/summary.json) || exit 0',
            '  if [ -n "$lines" ]; then',
            '    { echo \'## Failed tests\'; echo; echo \'```\'; ' +
              'echo "$lines"; echo \'```\'; } ' +
              '>> "$GITHUB_STEP_SUMMARY"',
            '  fi',
            'fi',
          ].join('\n'), `${jobId} failure summary run whole`);
        }
      }
    }
    // The required-check names README.md lists are the job
    // names the workflow produces, the lint matrix lines
    // included: renaming a job or a matrix line without
    // updating README.md (and branch protection) fails here.
    for (const name of [
      'Lint and Node tests (Node 22)',
      'Lint and Node tests (Node 26)',
      ...Object.values(expectedJobs).slice(1).map((job) => job.name),
    ]) {
      assert.ok(readme.includes(`\`${name}\``),
        `README.md lists the required check ${name}`);
    }

    // The commands the gate steps invoke are the stated
    // scripts: a script replaced by a no-op, a pretest dropped
    // (npm test would no longer verify the vendored files), or
    // a weakened audit level fails here, as does a start script
    // that no longer starts the server.
    assert.deepEqual(JSON.parse(read('package.json')).scripts, {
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
    }, 'the package.json scripts');

    // Dependabot proposes the stated ecosystems on the stated
    // weekly interval, with no ignore list standing between an
    // update and its pull request: stretching the interval or
    // swapping an ecosystem away fails here.
    const dependabot = parseYaml(
      read('.github/dependabot.yml'), 'dependabot.yml');
    assert.deepEqual(Object.keys(dependabot).sort(),
      ['updates', 'version'], 'dependabot.yml top-level keys');
    assert.equal(dependabot.version, 2, 'the Dependabot version');
    assert.deepEqual(
      dependabot.updates.map((update) => update['package-ecosystem']),
      ['npm', 'github-actions'], 'the Dependabot ecosystems');
    for (const update of dependabot.updates) {
      assert.deepEqual(Object.keys(update).sort(),
        update['package-ecosystem'] === 'npm'
          ? ['directory', 'groups', 'open-pull-requests-limit',
            'package-ecosystem', 'schedule']
          : ['directory', 'open-pull-requests-limit',
            'package-ecosystem', 'schedule'],
        `${update['package-ecosystem']} update keys`);
      assert.equal(update.directory, '/',
        `${update['package-ecosystem']} directory`);
      assert.deepEqual(update.schedule,
        { interval: 'weekly', day: 'monday' },
        `${update['package-ecosystem']} schedule`);
      assert.equal(update['open-pull-requests-limit'], 5,
        `${update['package-ecosystem']} open pull request limit`);
    }
    assert.deepEqual(dependabot.updates[0].groups,
      { eslint: { patterns: ['eslint', '@eslint/js'] } },
      'the grouped eslint updates');
  });
});
