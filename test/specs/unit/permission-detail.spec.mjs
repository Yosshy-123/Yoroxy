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

describe('permission detail and denied policy features', () => {
  it('R-UNIT-56: payment-method and identity-provider origins are a request detail, and deferred fetch is denied everywhere', () => {
    const { normalize, key, hasForbiddenChars } = loadPermissionDetail();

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
    // An origin list's entries are origins, not short strings:
    // a path, a non-http scheme, a bare host and an empty
    // paymentMethods list are each outside the shape, while an
    // origin past the XR item cap stands under the origin cap
    // and one past that cap does not. The XR list keeps its
    // own item cap.
    for (const bad of [
      'https://pay.example/manifest', 'ftp://pay.example',
      'pay.example', 'https://pay.example:443',
    ]) {
      assert.equal(
        normalize({ paymentMethods: [bad] }, ['payment']),
        undefined, `paymentMethods entry ${bad} is no origin`);
      assert.equal(
        normalize({ identityProviders: [bad] },
          ['identity-credentials-get']),
        undefined, `identityProviders entry ${bad} is no origin`);
    }
    assert.equal(
      normalize({ paymentMethods: [] }, ['payment']), undefined,
      'an empty paymentMethods list is no detail shape');
    const longOrigin = 'https://' + 'a'.repeat(120) + '.example';
    assert.deepEqual(
      plain(normalize({ paymentMethods: [longOrigin] }, ['payment'])),
      { paymentMethods: [longOrigin] },
      'an origin past the XR item cap stands under the origin cap');
    assert.equal(
      normalize(
        { paymentMethods: ['https://' + 'a'.repeat(520) + '.example'] },
        ['payment']),
      undefined, 'an origin past the origin cap is refused');
    assert.equal(
      normalize(
        { xrMode: 'inline', xrRequiredFeatures: ['x'.repeat(101)] },
        ['xr-spatial-tracking']),
      undefined, 'an XR feature name keeps the item cap');
    // An inline XR session asking for a wider feature is a detail
    // of the same shape as an immersive one.
    assert.deepEqual(
      plain(normalize(
        { xrMode: 'inline', xrOptionalFeatures: ['camera-access'] },
        ['xr-spatial-tracking'])),
      { xrMode: 'inline', xrRequiredFeatures: [],
        xrOptionalFeatures: ['camera-access'] });
    // A detail item is judged by the set a page title is
    // filtered by: the joiner and non-joiner stand, as they
    // shape the text, and every invisible or reordering
    // character beside them is refused whole.
    assert.deepEqual(
      plain(normalize(
        { xrMode: 'inline',
          xrRequiredFeatures: ['a\u200db', 'c\u200cd'] },
        ['xr-spatial-tracking'])),
      { xrMode: 'inline',
        xrRequiredFeatures: ['a\u200db', 'c\u200cd'],
        xrOptionalFeatures: [] });
    for (const ch of ['\u00ad', '\u061c', '\u180e', '\u200b',
      '\u200e', '\u2028', '\u2029', '\u202e', '\u2061',
      '\u2066', '\u206a', '\ufeff',
      '\ufff9', '\u{E0001}', '\u{E0061}', '\u{E007f}']) {
      assert.equal(hasForbiddenChars('a' + ch + 'b'), true,
        'U+' + ch.codePointAt(0).toString(16).toUpperCase() +
        ' is refused in a detail');
      assert.equal(
        normalize(
          { xrMode: 'inline', xrRequiredFeatures: ['a' + ch + 'b'] },
          ['xr-spatial-tracking']),
        undefined,
        'a detail carrying U+' +
        ch.codePointAt(0).toString(16).toUpperCase() +
        ' is refused whole');
    }
    assert.equal(hasForbiddenChars('a\u200db'), false);
    assert.equal(hasForbiddenChars('a\u200cb'), false);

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
    const tabEntries = [...tabAllow.matchAll(/"([a-z0-9-]+) '(self|none)'"/g)]
      .map((m) => [m[1], m[2]]);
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
    const headerDenied = [.../DENIED_FEATURES = \[([\s\S]*?)\];/
      .exec(securityHeaders)[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
    const headerDelegated = [.../DELEGATED_FEATURES = \[([\s\S]*?)\];/
      .exec(securityHeaders)[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...headerDenied].sort(), [...denied].sort(),
      'the header denies exactly the denied list');
    assert.deepEqual([...headerDelegated].sort(), [...delegated].sort(),
      'the header delegates exactly the delegated list');

    // The worker prelude's gated list is the shell's one
    // definition (config PERMISSION_FEATURES), less the
    // ceremonies and idle detection the page refuses outright
    // (denied in the prelude, as the page answers them), plus
    // the query names that differ from their feature
    // (payment-handler, push, the background-sync pair riding
    // on notifications, top-level-storage-access riding on
    // storage-access) and the query-only names gated with the
    // rest (background-fetch, pointer-lock, keyboard-lock,
    // clipboard-write), so a feature added to the prompt
    // cannot stay readable as granted in a worker.
    const config = read('public/assets/js/common/config.js');
    const permissionFeatures = [.../PERMISSION_FEATURES: Object\.freeze\(\[([\s\S]*?)\]\)/
      .exec(config)[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
    const controllerApi = read('public/scramjet/controller.api.js');
    const preludeAt = controllerApi.indexOf('Yoroxy worker permission prelude');
    assert.ok(preludeAt !== -1, 'the worker prelude is in controller.api.js');
    const gatedBlock = /var GATED = \{([\s\S]*?)\};/
      .exec(controllerApi.slice(preludeAt))[1];
    const gated = [...gatedBlock.matchAll(/'([a-z0-9-]+)': 1/g)].map((m) => m[1]);
    assert.deepEqual([...gated].sort(),
      [...permissionFeatures.filter((feature) =>
        !['idle-detection', 'publickey-credentials-get',
          'publickey-credentials-create',
          'identity-credentials-get'].includes(feature)),
       'payment-handler', 'push',
       'background-sync', 'periodic-background-sync',
       'top-level-storage-access', 'background-fetch',
       'pointer-lock', 'keyboard-lock', 'clipboard-write'].sort(),
      'the prelude gates exactly the shell feature list');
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
