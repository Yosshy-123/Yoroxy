/*
 * Unit tests for the permission-request details that name a host the
 * browser contacts directly (a URL-form payment method's manifest, a
 * federated sign-in's identity provider), and for the
 * Permissions-Policy features denied outright because the browser
 * would otherwise reach the real URL outside the proxy (deferred
 * fetch) or no prompt of ours stands in front of them (private state
 * tokens, digital credentials). No browser: config.js and
 * permission-detail.js are evaluated in a bare vm context, and
 * the policy lists are read as text, the
 * way the consistency spec reads them.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../../', import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, ROOT), 'utf8');

/* Loads config.js and permission-detail.js into a bare context;
 * returns Y.permissionDetail. */
function loadPermissionDetail() {
  const win = {};
  const context = vm.createContext({ window: win, console, URL });
  for (const f of ['common/config.js', 'common/permission-detail.js']) {
    vm.runInContext(read('public/assets/js/' + f), context,
      { filename: fileURLToPath(new URL('public/assets/js/' + f, ROOT)) });
  }
  return win.Yoroxy.permissionDetail;
}

/* Objects made inside the vm context have another Object.prototype. */
const plain = (v) => JSON.parse(JSON.stringify(v));

/* Every entry of a literal-list block, in order: the block must
 * stand as comma-separated string literals alone, each in the
 * stated entry form. Extracting only the entries already in
 * that form would pass an entry in another - a "camera *"
 * delegation beside the "camera 'self'" one, a double-quoted
 * name in a single-quoted list - unseen, while the inventory
 * it widens stays the one judged. */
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

describe('permission detail and denied policy features', () => {
  it('R-UNIT-56: payment-method and identity-provider origins are a request detail, and deferred fetch is denied everywhere', () => {
    const { normalize, key } = loadPermissionDetail();

    // The origins are deduplicated and sorted into the canonical
    // detail a prompt shows and a grant is stored at, so one grant
    // covers exactly the hosts that were named, in any order.
    assert.deepEqual(
      plain(normalize(
        { paymentMethods: ['https://pay.example', 'https://pay.example'] },
        ['payment'])),
      { paymentMethods: ['https://pay.example'] });
    assert.deepEqual(
      plain(normalize(
        { identityProviders: ['https://idp.example', 'https://accounts.example'] },
        ['identity-credentials-get'])),
      { identityProviders: ['https://accounts.example', 'https://idp.example'] });
    // A federated request naming no readable provider origin is its
    // own detail, not the unnamed form a grant could cover.
    assert.deepEqual(
      plain(normalize({ identityProviders: [] }, ['identity-credentials-get'])),
      { identityProviders: [] });
    assert.notEqual(
      key(normalize({ identityProviders: [] }, ['identity-credentials-get'])),
      key(null));
    // A detail naming the other feature's hosts, or a value that is
    // no origin list, is refused whole rather than narrowed.
    assert.equal(
      normalize({ paymentMethods: ['https://pay.example'] },
        ['identity-credentials-get']),
      undefined);
    assert.equal(
      normalize({ identityProviders: ['https://idp.example'] }, ['payment']),
      undefined);
    assert.equal(
      normalize({ paymentMethods: 'https://pay.example' }, ['payment']),
      undefined);
    assert.equal(
      normalize({ identityProviders: [''] }, ['identity-credentials-get']),
      undefined);
    // An inline XR session asking for a wider feature is a detail
    // of the same shape as an immersive one.
    assert.deepEqual(
      plain(normalize(
        { xrMode: 'inline', xrOptionalFeatures: ['camera-access'] },
        ['xr-spatial-tracking'])),
      { xrMode: 'inline', xrRequiredFeatures: [],
        xrOptionalFeatures: ['camera-access'] });

    // Every Permissions-Policy list denies the six features by name:
    // a feature left unnamed keeps its default 'self' delegation,
    // which for deferred fetch lets the browser send a proxied
    // page's fetchLater to the real URL outside the service worker.
    const denied = [
      'deferred-fetch', 'deferred-fetch-minimal',
      'digital-credentials-create', 'digital-credentials-get',
      'private-state-token-issuance', 'private-state-token-redemption',
    ];
    const tabModel = read('public/assets/js/container/tab-model.js');
    const containerScramjet =
      read('public/assets/js/container/container-scramjet.js');
    const containerHtml = read('public/container.html');
    const securityHeaders = read('src/server/security-headers.js');
    for (const feature of denied) {
      assert.ok(tabModel.includes(`"${feature} 'none'"`),
        `TAB_ALLOW denies ${feature}`);
      assert.ok(containerHtml.includes(`${feature} 'none'`),
        `container.html denies ${feature}`);
      assert.ok(securityHeaders.includes(`'${feature}',`),
        `the Permissions-Policy header denies ${feature}`);
    }
    // DENY_ALLOW denies the same inventory by derivation from
    // TAB_ALLOW_ENTRIES (pinned in R-UNIT-59 below).
    assert.ok(
      containerScramjet.includes(
        'var DENY_ALLOW = Y.tabModel.TAB_POLICY_FEATURES.map('),
      'DENY_ALLOW derives from the tab delegation inventory');
  });

  it('R-UNIT-59: the four Permissions-Policy inventories agree, and the worker prelude gates the shell feature list', () => {

    // The denied inventory spelled out in full: a feature dropped
    // from it keeps its default delegation, which for a
    // same-origin proxied document is 'self'. The client hints
    // (ch-*) and cross-origin isolation are denied with the rest,
    // for the reasons tab-manager.js and SECURITY.md state.
    const denied = [
      'accelerometer', 'ambient-light-sensor', 'aria-notify',
      'attribution-reporting', 'battery', 'browsing-topics',
      'captured-surface-control', 'ch-device-memory', 'ch-downlink',
      'ch-dpr', 'ch-ect', 'ch-prefers-color-scheme',
      'ch-prefers-reduced-motion', 'ch-prefers-reduced-transparency',
      'ch-rtt', 'ch-save-data', 'ch-ua', 'ch-ua-arch', 'ch-ua-bitness',
      'ch-ua-form-factors', 'ch-ua-full-version',
      'ch-ua-full-version-list', 'ch-ua-high-entropy-values',
      'ch-ua-mobile', 'ch-ua-model', 'ch-ua-platform',
      'ch-ua-platform-version', 'ch-ua-wow64', 'ch-viewport-height',
      'ch-viewport-width', 'ch-width', 'compute-pressure',
      'cross-origin-isolated', 'deferred-fetch', 'deferred-fetch-minimal',
      'digital-credentials-create', 'digital-credentials-get',
      'document-domain', 'focus-without-user-activation', 'gyroscope',
      'interest-cohort', 'join-ad-interest-group', 'keyboard-map',
      'language-detector', 'language-model', 'local-network',
      'local-network-access', 'loopback-network', 'magnetometer',
      'navigation-override',
      'on-device-speech-recognition', 'private-aggregation',
      'private-state-token-issuance', 'private-state-token-redemption',
      'proofreader', 'rewriter', 'run-ad-auction',
      'shared-autofill', 'shared-storage', 'shared-storage-select-url',
      'summarizer', 'sync-xhr', 'translator', 'unload', 'vertical-scroll',
      'web-app-installation', 'writer'
    ];
    const delegated = [
      'autoplay', 'bluetooth', 'camera', 'clipboard-read',
      'clipboard-write', 'display-capture', 'encrypted-media',
      'fullscreen', 'gamepad', 'geolocation', 'hid',
      'identity-credentials-get', 'idle-detection', 'local-fonts',
      'media-playback-while-not-visible', 'microphone', 'midi', 'otp-credentials', 'payment',
      'picture-in-picture', 'publickey-credentials-create',
      'publickey-credentials-get', 'screen-wake-lock', 'serial',
      'speaker-selection', 'storage-access', 'usb', 'web-share',
      'window-management', 'xr-spatial-tracking'
    ];
    const inventory = [...denied, ...delegated].sort();

    const tabModel = read('public/assets/js/container/tab-model.js');
    const tabAllow = /var TAB_ALLOW_ENTRIES = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(tabModel)[1];
    const tabEntries = literalEntries(tabAllow,
      /^[a-z0-9-]+ '(?:self|none)'$/, 'TAB_ALLOW_ENTRIES')
      .map((e) => e.slice(0, -1).split(" '"));
    assert.deepEqual(tabEntries.map(([f]) => f).sort(), inventory,
      'TAB_ALLOW names the whole inventory');
    assert.deepEqual(
      tabEntries.filter(([, v]) => v === 'none').map(([f]) => f).sort(),
      [...denied].sort(), 'TAB_ALLOW denies exactly the denied list');
    assert.deepEqual(
      tabEntries.filter(([, v]) => v === 'self').map(([f]) => f).sort(),
      [...delegated].sort(), 'TAB_ALLOW delegates exactly the delegated list');

    // DENY_ALLOW is derived from the tab delegation's name list
    // (tab-model.js TAB_POLICY_FEATURES), so it names the whole
    // inventory by
    // construction; pin the derivation, not a second list.
    const containerScramjet =
      read('public/assets/js/container/container-scramjet.js');
    assert.ok(
      containerScramjet.includes(
        'var DENY_ALLOW = Y.tabModel.TAB_POLICY_FEATURES.map('),
      'DENY_ALLOW derives from the tab delegation inventory');
    assert.ok(
      tabModel.includes('TAB_POLICY_FEATURES: TAB_POLICY_FEATURES'),
      'the inventory names are exported for DENY_ALLOW');

    const containerHtml = read('public/container.html');
    const uiAllow = /<iframe id="ui"[^>]*allow="([^"]*)"/.exec(containerHtml)[1];
    const uiEntries = uiAllow.split(';').map((entry) => entry.trim());
    assert.deepEqual(
      uiEntries.map((entry) => entry.replace(/ 'none'$/, '')).sort(),
      inventory, 'container.html names the whole inventory');
    assert.ok(uiEntries.every((entry) => entry.endsWith(" 'none'")),
      'container.html denies every feature it names');

    const securityHeaders = read('src/server/security-headers.js');
    const headerDenied = literalEntries(
      /DENIED_FEATURES = \[([\s\S]*?)\];/.exec(securityHeaders)[1],
      /^[a-z0-9-]+$/, 'DENIED_FEATURES');
    const headerDelegated = literalEntries(
      /DELEGATED_FEATURES = \[([\s\S]*?)\];/.exec(securityHeaders)[1],
      /^[a-z0-9-]+$/, 'DELEGATED_FEATURES');
    assert.deepEqual([...headerDenied].sort(), [...denied].sort(),
      'the header denies exactly the denied list');
    assert.deepEqual([...headerDelegated].sort(), [...delegated].sort(),
      'the header delegates exactly the delegated list');

    // The worker prelude's gated list is the shell's one
    // definition (config PERMISSION_FEATURES) less the
    // ceremonies and idle-detection the page refuses outright
    // (they stand in the prelude's denied list, below), plus
    // the query names that differ from their feature
    // (payment-handler, push, the background-sync pair riding
    // on notifications, top-level-storage-access riding on
    // storage-access) and the query names with no shell
    // feature of their own (background-fetch, pointer-lock,
    // keyboard-lock, clipboard-write), so a feature added
    // to the prompt cannot stay readable as granted in a worker.
    const config = read('public/assets/js/common/config.js');
    const permissionFeatures = literalEntries(
      /PERMISSION_FEATURES: Object\.freeze\(\[([\s\S]*?)\]\)/
        .exec(config)[1],
      /^[a-z0-9-]+$/, 'PERMISSION_FEATURES');
    const controllerApi = read('public/scramjet/controller.api.js');
    const preludeAt = controllerApi.indexOf('Yoroxy worker permission prelude');
    assert.ok(preludeAt !== -1, 'the worker prelude is in controller.api.js');
    const gatedBlock = /var GATED = \{([\s\S]*?)\};/
      .exec(controllerApi.slice(preludeAt))[1];
    const gated = [...gatedBlock.matchAll(/'([a-z0-9-]+)': 1/g)].map((m) => m[1]);
    // The block stands as those entries alone: a key in another
    // form ("zz-feature": 1, 'zz-feature': 2) gates a name the
    // extraction above does not read, so what is left once the
    // read entries are removed must be commas and whitespace.
    assert.match(gatedBlock.replace(/'[a-z0-9-]+': 1/g, ''),
      /^[\s,]*$/, 'GATED entries are plain \'name\': 1 pairs');
    const refusedOutright = [
      'idle-detection', 'publickey-credentials-get',
      'publickey-credentials-create', 'identity-credentials-get',
    ];
    assert.deepEqual([...gated].sort(),
      [...permissionFeatures.filter(
        (f) => !refusedOutright.includes(f)),
       'payment-handler', 'push',
       'background-sync', 'periodic-background-sync',
       'top-level-storage-access', 'background-fetch',
       'pointer-lock', 'keyboard-lock', 'clipboard-write'].sort(),
      'the prelude gates exactly the shell feature list');

    // The prelude's denied list is the page's denied answers:
    // battery, nfc and the motion sensors, the
    // delegation-denied names a browser answers as a query
    // name, and the ceremonies and idle-detection refused
    // outright above, so none of them answers prompt in a
    // worker where the page answers denied.
    const deniedBlock = /var DENIED = \{([\s\S]*?)\};/
      .exec(controllerApi.slice(preludeAt))[1];
    const preludeDenied =
      [...deniedBlock.matchAll(/'([a-z0-9-]+)': 1/g)].map((m) => m[1]);
    assert.match(deniedBlock.replace(/'[a-z0-9-]+': 1/g, ''),
      /^[\s,]*$/, 'DENIED entries are plain \'name\': 1 pairs');
    assert.deepEqual([...preludeDenied].sort(),
      ['battery', 'nfc', 'ambient-light-sensor', 'accelerometer',
       'gyroscope', 'magnetometer', 'captured-surface-control',
       'local-network', 'local-network-access', 'loopback-network',
       'web-app-installation', ...refusedOutright].sort(),
      'the prelude denies exactly the page-denied query names');
    for (const name of preludeDenied) {
      assert.ok(!gated.includes(name),
        `${name} stands in one prelude list alone`);
    }
    for (const marker of [
      "'getBattery'", "'query'", "'getDevices'", "'getPorts'",
      "'requestDevice'", "'requestPort'", 'Notification',
    ]) {
      assert.ok(controllerApi.slice(preludeAt).includes(marker),
        `the worker prelude covers ${marker}`);
    }

    // The prelude rides in a template literal, so an escape in
    // it is cooked before the worker ever sees it: cook it the
    // same way and check the result parses, or every worker
    // dies on importScripts with a syntax error.
    const preludeRaw = /btoa\(`(\n\/\/ Yoroxy worker permission prelude[\s\S]*?)\n`\)\)\},codecEncode/
      .exec(controllerApi)[1];
    const preludeCooked = new Function(
      'return `' + preludeRaw + '`')();
    assert.doesNotThrow(() => new Function(preludeCooked),
      'the cooked worker prelude parses');

    // The page side of the same line: battery refused in the
    // patch, and a delegation-denied feature refused before the
    // shell is asked.
    const patch = read('public/assets/js/container/scramjet-patch.js');
    assert.ok(patch.includes("installWrapper(proto, 'getBattery'"),
      'the page patch refuses getBattery');
    assert.ok(patch.includes('delegationDeniedFeatures'),
      'the patch reads the delegation-denied features from boot');
    assert.ok(patch.includes('function delegationDenies(feature)'),
      'the patch judges delegation denial before prompting');
  });
});
