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
 *          cap, the Node floor and
 *          quickstart port, the Scramjet version, and the socket
 *          sizing breakdown with its file-descriptor inequality -
 *          match the code, and the bridge surface SECURITY.md
 *          tables is the pinned one. Internal constants are not
 *          restated in the documents, so they are not pinned here;
 *          their one home is the code.
 * CONS-T7  The app version, Discord invite, and Corresponding
 *          Source repository stated in more than one place agree.
 * CONS-T8  The configuration table in README.md lists exactly the
 *          environment variables config.js reads, with the defaults
 *          readConfig({}) produces and the ranges it enforces, and
 *          start.js is the only production file that touches
 *          process.env (passing it whole to readConfig).
 * CONS-T9  The CI gate's core: the workflow token is read-only, no
 *          step is made non-failing, the gate commands are present,
 *          and the required-check names match README.md. Step-level
 *          details live in ci.yml's own comments and are not
 *          restated in README.md, so they are not pinned here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, walk, withoutComments, scanSource } from '../../support/repo-files.mjs';
import { resolveLimits } from '../../../src/server/limits.js';
import { readConfig } from '../../../src/server/config.js';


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
 * (a leading `/* RATE_LIMIT = 3; *\/` once let the real constant
 * drift to 4 while CONS-T6 stayed green), and a second definition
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

    const queue = numericConstant(container, 'MAX_PERMISSION_QUEUE');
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

    // The numbers a user or operator reads first: the tab cap,
    // the Node floor and quickstart
    // port (CONS-T8 pins the configuration table's port), and the
    // Scramjet version vendor/scramjet/UPSTREAM.md records.
    assert.ok(
      readme.includes(
        `at most ${configValue('DEFAULT_MAX_TABS')} by default, configurable in Settings from ${configValue('MIN_MAX_TABS')} to ${configValue('MAX_TABS')}`
      ),
      'README.md tab cap'
    );
    const pkg = JSON.parse(read('package.json'));
    const nodeFloor = matchOne(pkg.engines.node, />=(\d+)/, 'engines floor')[1];
    assert.ok(readme.includes(`Requires Node.js ${nodeFloor} or later.`),
      'README.md Node floor matches engines');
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

    // The socket sizing README.md provisions from: the breakdown
    // follows from the standard-profile caps, and the stated
    // file-descriptor limit exceeds the socket total. The figure
    // itself is provisioning guidance, so the inequality is what
    // is pinned, not the figure.
    const limits = resolveLimits('standard');
    const sockets = limits.maxHttpConnections + 2 * limits.maxWispConnectionsTotal
      + limits.streamLimitGlobal + limits.connectingLimitGlobal;
    assert.ok(
      readme.includes(
        `${grouped(limits.maxHttpConnections)} + 2\u00d7${grouped(limits.maxWispConnectionsTotal)} + ` +
        `${grouped(limits.streamLimitGlobal)} + ${grouped(limits.connectingLimitGlobal)} = ${grouped(sockets)} sockets`
      ),
      'README.md socket total follows from the caps'
    );
    const fdLimit = Number(
      matchOne(readme, /file-descriptor limit of at least ([\d,]+)/, 'README.md file-descriptor limit')[1]
        .replaceAll(',', '')
    );
    assert.ok(fdLimit > sockets,
      `the stated file-descriptor limit (${fdLimit}) exceeds the socket total (${sockets})`);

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
      /(?:externalHref|externalAction)\.length > (\d+)/g)
      .map((m) => Number(m[1]));
    assert.deepEqual(patchCaps, [maxStoredUrl, maxStoredUrl],
      'scramjet-patch.js restates MAX_STORED_URL in both external-address checks');
    assert.equal(
      codeMatches(bridgeProxy, /req\.url\.length <= C\.MAX_STORED_URL/g).length, 2,
      'both bridge download checks cap the address at C.MAX_STORED_URL');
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
    // directly would be a variable the table cannot see.
    // (Comment mentions of process.env are not reads; a read is
    // process.env.NAME, process.env[...], or process.env passed or
    // assigned as a value.)
    const envTouchers = ['index.js', ...walk('src', (f) => f.endsWith('.js')),
      ...walk('scripts', (f) => f.endsWith('.mjs'))]
      .filter((f) => /process\.env(?:\.[A-Za-z_$]|\[|\s*[,);])|=\s*process\.env\b/.test(withoutComments(read(f))));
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

  it('CONS-T9: the CI gate is read-only, non-optional, and named as README.md states', () => {
    const readme = read('README.md');
    const ci = read('.github/workflows/ci.yml');
    // Judged on non-comment lines: a gate named only in a comment
    // runs nothing. (A trailing comment cannot hide a key at the
    // start of its line, which is where every claim below reads.)
    const code = ci.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');

    // The workflow token is read-only, stated once at the top
    // level: no job-level permissions block widens it for one job.
    assert.match(code, /^permissions:\n {2}contents: read$/m,
      'the workflow permissions are contents: read');
    assert.equal((code.match(/^\s*permissions:/gm) || []).length, 1,
      'no job-level permissions block');
    // No step or job is made non-failing.
    assert.doesNotMatch(code, /^\s*continue-on-error:\s*(?!false\s*$)/m,
      'no continue-on-error weakens a gate step');
    // The gate commands are present as run steps.
    for (const run of [
      'run: npm run lint',
      'run: npm run verify:vendor',
      'run: npm run test:node',
      'run: npm test',
      'run: node test/run-all.mjs $(cat test/firefox-subset.txt)',
      'run: npm run audit',
    ]) {
      assert.ok(code.split('\n').some((line) => line.trim().replace(/^- /, '') === run),
        `ci.yml runs: ${run}`);
    }
    // The required-check names README.md lists are the job names
    // the workflow produces, the lint matrix lines included:
    // renaming a job or a matrix line without updating README.md
    // (and branch protection) fails here.
    assert.ok(code.includes('name: Lint and Node tests (Node ${{ matrix.node }})'),
      'the lint job name template');
    assert.ok(code.includes('node: [22, 26]'), 'the lint matrix Node lines');
    for (const name of [
      'Lint and Node tests (Node 22)',
      'Lint and Node tests (Node 26)',
      'E2E (Chromium, incl. visual)',
      'Firefox subset',
      'Dependency audit',
    ]) {
      assert.ok(readme.includes(`\`${name}\``), `README.md lists the required check ${name}`);
      if (!name.startsWith('Lint and Node tests')) {
        assert.ok(code.split('\n').includes(`    name: ${name}`), `ci.yml job name: ${name}`);
      }
    }
  });
});
