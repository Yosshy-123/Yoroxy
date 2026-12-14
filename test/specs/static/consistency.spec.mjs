/*
 * Static consistency checks between the code, the documents, and the
 * test configuration. Each fact below is stated in more than one
 * place; these tests fail when the statements drift apart.
 *
 * CONS-T1  The residual reach-path counts in SECURITY.md,
 *          test/traceability.json, and the reach-paths spec agree.
 * CONS-T2  The site-permission feature list is the same in
 *          common/config.js, SECURITY.md, the tab frame's allow
 *          delegation, the Scramjet patch's interception table, and
 *          the prompt/settings wording tables.
 * CONS-T3  The permission caps, dialog timeout, block cooldown, and
 *          grant guard in the code match the numbers SECURITY.md and
 *          README.md state.
 * CONS-T4  Every YOROXY_* environment variable the test code reads
 *          is documented in README.md.
 * CONS-T5  The Firefox subset list names real spec files (one file per
 *          entry, no file twice), is the one list CI and README.md both
 *          use, states its size in both, and includes the security
 *          specs whose behaviour differs by engine.
 * CONS-T6  The caps and counts README.md, SECURITY.md, and
 *          vendor/scramjet/UPSTREAM.md state (tabs, engines, bridge
 *          functions, connection / stream / DNS / byte budgets, rate
 *          limits) match the constants in the code.
 * CONS-T7  The app version and Discord invite stated in more than
 *          one place agree.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { covers } from '../../support/traceability.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** Backtick-quoted names in a text fragment, in order. */
const backticked = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** Single-quoted strings in a text fragment, in order. */
const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]);

function matchOne(text, pattern, what) {
  const m = text.match(pattern);
  assert.ok(m, `${what} not found`);
  return m;
}

/** A `var NAME = <digits and multiplications>;` constant's value. */
function numericConstant(text, name) {
  const expr = matchOne(text, new RegExp(`\\b${name}\\s*=\\s*([0-9][0-9*_ ]*);`), name)[1];
  return expr.split('*').reduce((acc, part) => acc * Number(part.trim().replaceAll('_', '')), 1);
}

/** An object field's numeric value: `name: <digits and multiplications>,`. */
function numericField(text, name) {
  const expr = matchOne(text, new RegExp(`\\b${name}:\\s*([0-9][0-9*_ ]*),`), name)[1];
  return expr.split('*').reduce((acc, part) => acc * Number(part.trim().replaceAll('_', '')), 1);
}

/** A count as the documents spell it: thousands grouped with commas. */
const grouped = (n) => n.toLocaleString('en-US');

describe('consistency', () => {
  it('CONS-T1: the residual reach-path counts agree across SECURITY.md, traceability.json, and the spec', () => {
    covers('CONS-T1', ['SECURITY-REACH-PATHS', 'DOC-REFERENCES']);
    const spec = read('test/specs/security/reach-paths.spec.mjs');
    const total = Number(matchOne(spec, /Array\.from\(\{ length: (\d+) \}/, 'reach technique count')[1]);
    const reached = (matchOne(spec, /const REACHED = new Set\(\[([^\]]*)\]\)/, 'REACHED set')[1].match(/\d+/g) || []).length;

    const security = read('SECURITY.md');
    const sec = matchOne(
      security,
      /of the (\d+) reach techniques probed in `test\/specs\/security\/reach-paths\.spec\.mjs`, (\d+) are blocked/,
      'SECURITY.md residual-risk counts'
    );
    assert.equal(Number(sec[1]), total, 'SECURITY.md technique count');
    assert.equal(Number(sec[2]), total - reached, 'SECURITY.md blocked count');

    const traceability = JSON.parse(read('test/traceability.json'));
    const entry = traceability.requirements.find((r) => r.id === 'SECURITY-REACH-PATHS');
    assert.ok(entry, 'SECURITY-REACH-PATHS in traceability.json');
    const desc = matchOne(entry.description, /only (\d+) residual paths? out of (\d+)/, 'traceability residual count');
    assert.equal(Number(desc[1]), reached, 'traceability residual count');
    assert.equal(Number(desc[2]), total, 'traceability technique count');
  });

  it('CONS-T2: the permission feature list is identical in config, SECURITY.md, delegation, patch, and wording', () => {
    covers('CONS-T2', ['SECURITY-SITE-PERMISSIONS', 'DOC-REFERENCES']);
    const config = read('public/assets/js/common/config.js');
    const features = quoted(matchOne(config, /PERMISSION_FEATURES: Object\.freeze\(\[([\s\S]*?)\]\)/, 'PERMISSION_FEATURES')[1]);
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
    // unprompted ones; the six prompted features without such a name
    // are absent, controlled by the prompt alone.
    const tabManager = read('public/assets/js/container/tab-manager.js');
    const allow = matchOne(tabManager, /var TAB_ALLOW = \[([\s\S]*?)\]\.join/, 'TAB_ALLOW')[1];
    const delegated = [...allow.matchAll(/"([a-z-]+) 'self'"/g)].map((m) => m[1]);
    const noPolicyName = backticked(
      matchOne(security, /Six prompted features \(([^)]+)\) have no `Permissions-Policy` name/, 'features without a policy name')[1]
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

    // The patch intercepts every feature by name, and every feature
    // name its fixed-feature table uses is a config feature.
    const patch = read('public/assets/js/container/scramjet-patch.js').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const f of features) {
      assert.ok(patch.includes(`'${f}'`), `the patch names ${f} outside comments`);
    }
    for (const table of patch.matchAll(/fixedFeatures\(\[([^\]]*)\]\)/g)) {
      for (const f of quoted(table[1])) assert.ok(features.includes(f), `fixedFeatures names unknown feature ${f}`);
    }

    // The prompt phrases and the settings labels cover exactly the list.
    for (const [file, table] of [
      ['public/assets/js/ui/permission-dialog.js', 'FEATURE_PHRASES'],
      ['public/assets/js/pages/settings.js', 'FEATURE_LABELS'],
    ]) {
      const body = matchOne(read(file), new RegExp(`var ${table} = \\{([\\s\\S]*?)\\n  \\};`), table)[1];
      const keys = [...body.matchAll(/'([a-z-]+)':/g)].map((m) => m[1]);
      assert.deepEqual(keys, features, `${table} in ${file}`);
    }
  });

  it('CONS-T3: permission caps, timeout, cooldown, and guard match SECURITY.md and README.md', () => {
    covers('CONS-T3', ['SECURITY-SITE-PERMISSIONS', 'DOC-REFERENCES']);
    const security = read('SECURITY.md');
    const readme = read('README.md');
    const container = read('public/assets/js/container/container.js');
    const bridge = read('public/assets/js/container/bridge-proxy.js');
    const dialog = read('public/assets/js/ui/permission-dialog.js');
    const schema = read('public/assets/js/common/settings/schema.js');
    const config = read('public/assets/js/common/config.js');

    const maxFeatures = Number(matchOne(config, /MAX_PERMISSION_FEATURES: (\d+)/, 'MAX_PERMISSION_FEATURES')[1]);
    assert.ok(security.includes(`a feature list of at most ${maxFeatures} entries`), 'SECURITY.md feature-list cap');

    const inFlight = numericConstant(bridge, 'MAX_PERMISSION_IN_FLIGHT');
    const perTab = numericConstant(bridge, 'MAX_PERMISSION_PER_TAB');
    assert.ok(
      security.includes(`In-flight requests are capped (${inFlight} overall, ${perTab} per tab)`),
      'SECURITY.md in-flight caps'
    );

    const queue = numericConstant(container, 'MAX_PERMISSION_QUEUE');
    assert.equal(numericConstant(dialog, 'MAX_PENDING'), queue, 'dialog pending cap equals the container queue cap');
    assert.ok(
      security.includes(`at most ${queue} distinct requests are showing or queued`),
      'SECURITY.md queue cap'
    );

    const timeoutSeconds = numericConstant(container, 'PERMISSION_DIALOG_TIMEOUT_MS') / 1000;
    assert.ok(security.includes(`left unanswered for ${timeoutSeconds} seconds`), 'SECURITY.md dialog timeout');
    assert.ok(readme.includes(`left unanswered for ${timeoutSeconds} seconds`), 'README.md dialog timeout');

    const cooldownMinutes = numericConstant(container, 'PERMISSION_BLOCK_COOLDOWN_MS') / 60000;
    assert.ok(security.includes(`starts a ${cooldownMinutes}-minute cooldown`), 'SECURITY.md block cooldown');
    assert.ok(readme.includes(`for ${cooldownMinutes} minutes`), 'README.md block cooldown');

    const maxGrants = numericConstant(schema, 'MAX_PERMISSIONS');
    assert.ok(security.includes(`At most ${maxGrants} entries are stored`), 'SECURITY.md stored-grant cap');
    assert.ok(readme.includes(`up to ${maxGrants} grants`), 'README.md stored-grant cap');

    const guardMs = numericConstant(dialog, 'GRANT_GUARD_MS');
    assert.ok(security.includes(`ignore activation for ${guardMs} ms`), 'SECURITY.md grant guard');
  });

  it('CONS-T4: every YOROXY_* variable the test code reads is documented in README.md', () => {
    covers('CONS-T4', ['DOC-REFERENCES', 'TEST-TRACEABILITY']);
    // Every .mjs under test/, not only the harness: a variable a spec or
    // a fixture route starts reading is a test variable like any other.
    // A name counts when it is read (process.env.NAME), passed by name
    // to a reader ('NAME'), or set in an environment object (NAME:);
    // a name merely mentioned in a comment or a banned-string list is
    // not a variable the code reads.
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'reports') walk(rel);
        } else if (entry.name.endsWith('.mjs')) files.push(rel);
      }
    };
    walk('test');
    const names = new Set();
    for (const file of files) {
      const text = read(file);
      for (const m of text.matchAll(/process\.env\.(YOROXY_[A-Z_]+)/g)) names.add(m[1]);
      for (const m of text.matchAll(/\(\s*'(YOROXY_[A-Z_]+)'\s*\)/g)) names.add(m[1]);
      for (const m of text.matchAll(/[{,]\s*(YOROXY_[A-Z_]+):/g)) names.add(m[1]);
    }
    assert.ok(names.size > 0, 'test variables found');
    const readme = read('README.md');
    for (const name of names) {
      assert.ok(readme.includes(`\`${name}\``), `${name} is documented in README.md`);
    }
  });

  it('CONS-T5: the Firefox subset list is the single list CI and README.md use, naming real specs', () => {
    covers('CONS-T5', ['STRUCTURE', 'DOC-REFERENCES']);
    const entries = read('test/firefox-subset.txt').split('\n').map((l) => l.trim()).filter(Boolean);
    assert.equal(new Set(entries).size, entries.length, 'no duplicate entries');

    const specFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (entry.name.endsWith('.spec.mjs')) specFiles.push(rel);
      }
    };
    for (const dir of ['test/specs', 'test/visual', 'test/a11y']) walk(dir);
    // One file per entry, and no file reached by two entries: run-all
    // matches by substring, so an entry that also matched a second
    // spec would silently grow the subset past the stated size.
    const matched = entries.map((entry) => specFiles.filter((f) => f.includes(entry)));
    entries.forEach((entry, i) => {
      assert.equal(matched[i].length, 1, `${entry} matches exactly one spec file, got ${matched[i].join(', ') || 'none'}`);
    });
    assert.equal(new Set(matched.flat()).size, entries.length, 'no spec file is in the subset twice');
    for (const required of [
      'security/csp',
      'security/permissions',
      'security/reach-paths',
      'security/exposure',
      'security/ui-isolation',
      'security/top-isolation',
    ]) {
      assert.ok(entries.includes(required), `the subset includes ${required}`);
    }

    const ci = read('.github/workflows/ci.yml');
    const readme = read('README.md');
    assert.ok(ci.includes('test/firefox-subset.txt'), 'CI reads the subset list');
    assert.ok(readme.includes('test/firefox-subset.txt'), 'README.md reads the subset list');
    assert.ok(ci.includes(`${entries.length} spec files`), 'CI states the subset size');
    assert.ok(readme.includes(`${entries.length} spec files`), 'README.md states the subset size');
  });

  it('CONS-T6: the caps and counts the documents state match the code', () => {
    covers('CONS-T6', ['DOC-REFERENCES']);
    const readme = read('README.md');
    const security = read('SECURITY.md');
    const upstream = read('vendor/scramjet/UPSTREAM.md');
    const config = read('public/assets/js/common/config.js');
    const configValue = (name) => Number(matchOne(config, new RegExp(`${name}: (\\d+)`), name)[1]);

    const maxTabs = configValue('MAX_TABS');
    assert.ok(
      readme.includes(
        `at most ${configValue('DEFAULT_MAX_TABS')} by default, configurable in Settings from ${configValue('MIN_MAX_TABS')} to ${maxTabs}`
      ),
      'README.md tab cap'
    );
    assert.ok(readme.includes(`(${maxTabs} at most)`), 'README.md architecture tab cap');

    const schema = read('public/assets/js/common/settings/schema.js');
    const builtin = [...matchOne(schema, /BUILTIN_ENGINES = Object\.freeze\(\[([\s\S]*?)\]\);/, 'BUILTIN_ENGINES')[1]
      .matchAll(/name: '([^']+)'/g)].map((m) => m[1]);
    assert.ok(
      readme.includes(`Built in: ${builtin.join(', ')}.`),
      'README.md lists the built-in engines in order'
    );
    assert.ok(readme.includes(`at most ${configValue('MAX_CUSTOM_ENGINES')};`), 'README.md custom-engine cap');
    assert.ok(readme.includes(`name at most ${configValue('MAX_ENGINE_NAME')} characters`), 'README.md engine-name cap');
    assert.ok(
      readme.includes(`template at most ${configValue('MAX_ENGINE_TEMPLATE')} characters`),
      'README.md engine-template cap'
    );

    // The bridge table in SECURITY.md is the surface the exposure spec
    // pins exactly; the stated count is the table's row count.
    const exposure = read('test/specs/security/exposure.spec.mjs');
    const allowed = quoted(matchOne(exposure, /const allowed = \[([\s\S]*?)\];/, 'bridge allowed list')[1]);
    const bridgeSection = matchOne(security, /## Bridge\n([\s\S]*?)\nValidation:/, 'SECURITY.md bridge section')[1];
    const tableNames = [...bridgeSection.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    assert.deepEqual([...tableNames].sort(), [...allowed].sort(), 'SECURITY.md bridge table names the pinned surface');
    assert.ok(
      security.includes(`(frozen, ${tableNames.length} functions)`),
      'SECURITY.md bridge function count'
    );
    assert.ok(
      security.includes(`at most ${configValue('MAX_BRIDGE_URL')} characters`),
      'SECURITY.md bridge URL cap'
    );
    assert.ok(
      security.includes(`truncated to ${configValue('MAX_WINDOW_NAME')} characters`),
      'SECURITY.md window-name cap'
    );
    const guard = read('public/assets/js/container/postmessage-guard.js');
    assert.ok(
      security.includes(`At most ${numericConstant(guard, 'MAX_TRUSTED_ORIGINS')} trusted origins per tab`),
      'SECURITY.md trusted-origin cap'
    );

    // Server caps: the gateway/create-server constants and the Wisp
    // options are stated in SECURITY.md, sized in README.md, and
    // repeated in vendor/scramjet/UPSTREAM.md where the vendored limits live.
    const gateway = read('src/server/wisp-gateway.js');
    const createServer = read('src/server/create-server.js');
    const options = read('src/server/wisp/server/options.js');
    // The standard limit profile is the first profile in limits.js;
    // its fields are the defaults the documents state.
    const limits = read('src/server/limits.js');
    const perClient = numericField(limits, 'maxWispConnectionsPerClient');
    const totalConnections = numericField(limits, 'maxWispConnectionsTotal');
    const httpConnections = numericField(limits, 'maxHttpConnections');
    assert.ok(
      security.includes(`capped at ${perClient} per client and ${totalConnections} overall`),
      'SECURITY.md Wisp connection caps'
    );
    assert.ok(
      security.includes(`Total HTTP sockets are capped at ${httpConnections}`),
      'SECURITY.md HTTP socket cap'
    );
    const connectionRate = matchOne(
      createServer,
      /DEFAULT_RATE_LIMIT = Object\.freeze\(\{ capacity: (\d+), refillPerSecond: (\d+) \}\)/,
      'connection rate limit'
    );
    assert.ok(
      security.includes(`a burst of ${connectionRate[1]}, then ${connectionRate[2]} per second`),
      'SECURITY.md connection rate limit'
    );
    const connectRate = matchOne(
      gateway,
      /CONNECT_RATE_LIMIT = Object\.freeze\(\{ capacity: (\d+), refillPerSecond: (\d+) \}\)/,
      'CONNECT rate limit'
    );
    assert.ok(
      security.includes(`a burst of ${connectRate[1]}, then ${connectRate[2]} per second`),
      'SECURITY.md CONNECT rate limit'
    );

    const streamsPerConnection = numericField(options, 'stream_limit_total');
    const streamsPerHost = numericField(options, 'stream_limit_per_host');
    const streamsPerClient = numericField(options, 'stream_limit_per_client');
    const streamsPerHostClient = numericField(options, 'stream_limit_per_host_per_client');
    const streamsGlobal = numericField(options, 'stream_limit_global');
    assert.ok(
      security.includes(
        `Streams are capped at ${streamsPerConnection} per connection and ${streamsPerHost} per host on one connection, ` +
          `with aggregate budgets of ${streamsPerClient} streams per client, ${streamsPerHostClient} per client and destination host, and ${streamsGlobal} overall`
      ),
      'SECURITY.md stream caps'
    );
    assert.ok(
      upstream.includes(
        `streams ${streamsPerConnection} per connection, ${streamsPerHost} per host on one connection, ` +
          `and aggregate budgets of ${streamsPerClient} per client, ${streamsPerHostClient} per client and destination host, and ${streamsGlobal} overall`
      ),
      'vendor/scramjet/UPSTREAM.md stream caps'
    );
    const connectingPerClient = numericField(options, 'connecting_limit_per_client');
    const connectingGlobal = numericField(options, 'connecting_limit_global');
    assert.ok(
      security.includes(`connecting budget of ${connectingPerClient} units per client and ${connectingGlobal} overall`),
      'SECURITY.md connecting budget'
    );
    assert.ok(
      upstream.includes(`${connectingPerClient} per client and ${connectingGlobal} overall`),
      'vendor/scramjet/UPSTREAM.md connecting budget'
    );

    const net = read('src/server/wisp/server/net.js');
    const dnsConcurrent = numericConstant(net, 'MAX_CONCURRENT_LOOKUPS');
    const dnsPerClient = numericConstant(net, 'MAX_LOOKUPS_PER_CLIENT');
    const dnsWaiters = numericField(options, 'dns_max_waiters');
    const dnsWaitersPerClient = numericConstant(net, 'MAX_LOOKUP_WAITERS_PER_CLIENT');
    assert.ok(
      security.includes(
        `DNS lookups run ${dnsConcurrent} at a time overall and at most ${dnsPerClient} per client, ` +
          `with a bounded wait queue (${dnsWaiters} overall, ${dnsWaitersPerClient} per client)`
      ),
      'SECURITY.md DNS concurrency and queue'
    );
    assert.ok(
      upstream.includes(
        `bounded in concurrency (${dnsConcurrent} lookups at once, at most ${dnsPerClient} of them for one client), ` +
          `wait-queue length (${dnsWaiters} waiters, at most ${dnsWaitersPerClient} for one client`
      ),
      'vendor/scramjet/UPSTREAM.md DNS concurrency and queue'
    );
    const maxAddresses = numericConstant(net, 'MAX_CONNECT_ADDRESSES');
    assert.ok(
      security.includes(`At most ${maxAddresses} surviving addresses are attempted`),
      'SECURITY.md address-attempt cap'
    );
    assert.ok(
      upstream.includes(`connection attempts to at most ${maxAddresses} survivors`),
      'vendor/scramjet/UPSTREAM.md address-attempt cap'
    );

    const mib = (bytes) => bytes / (1024 * 1024);
    const connectionBytes = mib(numericField(options, 'connection_byte_budget'));
    const clientBytes = mib(numericField(options, 'client_byte_budget'));
    const globalBytes = mib(numericField(options, 'global_byte_budget'));
    assert.ok(
      security.includes(`${connectionBytes} MiB per connection`) &&
        security.includes(`${clientBytes} MiB per client, and ${globalBytes} MiB overall`),
      'SECURITY.md queued-byte budgets'
    );
    assert.ok(
      upstream.includes(
        `counted queued bytes ${connectionBytes} MiB per connection, ${clientBytes} MiB per client, and ${globalBytes} MiB overall`
      ),
      'vendor/scramjet/UPSTREAM.md queued-byte budgets'
    );
    assert.ok(readme.includes(`${globalBytes} MiB overall`), 'README.md queued-byte budget');
    assert.ok(security.includes(`The ${globalBytes} MiB overall queued-byte budget`), 'SECURITY.md queued-byte budget');

    // The socket arithmetic both sizing paragraphs rest on.
    const sockets = httpConnections + totalConnections + streamsGlobal + connectingGlobal;
    for (const [name, doc] of [['README.md', readme], ['SECURITY.md', security]]) {
      assert.ok(
        doc.includes(
          `roughly ${grouped(Math.round(sockets / 100) * 100)} sockets`
        ) || doc.includes(`roughly ${grouped(sockets)} sockets`),
        `${name} socket total follows from the caps`
      );
      assert.ok(doc.includes(`${grouped(httpConnections)} HTTP connections`), `${name} HTTP connections in the sizing`);
      assert.ok(doc.includes(`${grouped(totalConnections)} Wisp connections`), `${name} Wisp connections in the sizing`);
      assert.ok(doc.includes(`${grouped(streamsGlobal)} upstream streams`), `${name} upstream streams in the sizing`);
    }
  });
  it('CONS-T7: the app version and Discord invite agree wherever stated', () => {
    covers('CONS-T7', ['DOC-REFERENCES']);
    const pkg = JSON.parse(read('package.json'));
    const config = read('public/assets/js/common/config.js');
    assert.equal(
      matchOne(config, /APP_VERSION: '([^']+)'/, 'APP_VERSION')[1],
      pkg.version,
      'config APP_VERSION matches package.json',
    );
    const invite = matchOne(
      config, /DISCORD_INVITE_URL: '([^']+)'/, 'DISCORD_INVITE_URL')[1];
    for (const page of ['public/internal/newtab.html', 'public/internal/settings.html']) {
      assert.ok(
        read(page).includes(`href="${invite}"`),
        `${page} links the Discord invite in its markup`,
      );
    }
  });

});
