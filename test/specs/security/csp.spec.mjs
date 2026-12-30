/*
 * SEC-T2 / SEC-T7: the Content-Security-Policy on the app's own pages.
 *
 * SEC-T2  A page trying the descriptor route to the shell reaches only
 *         itself, so its Function(), string-timer, inline <script> and
 *         inline-handler attempts run in its own realm and set no flag
 *         on the shell, with the CSP bypassed or enforced alike; the
 *         flags landing on the page itself are the positive control that
 *         the attempts ran. Code injected into the shell document
 *         directly is the CSP control: it runs with the policy bypassed
 *         and is refused with it enforced.
 * SEC-T7  Every HTML page carries the policy and the other security headers,
 *         and the shell that the launcher injects into an about:blank window
 *         (which inherits the launcher's policy) is covered too.
 *
 * The strict-CSP browser forbids string evaluation inside the page, so these
 * tests use only evaluate(), waitForSelector() and the address bar. Code that
 * page.evaluate() itself runs is exempt from the CSP (it comes from DevTools),
 * so what the page's policy blocks is tested with mechanisms the page owns:
 * script elements, inline handlers, and a real page script (the probe).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureServers } from '../../support/ensure-servers.mjs';
import { browserEngineName, launchBrowser, launchBrowserStrictCsp, withBrowser } from '../../support/browser.mjs';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { activeFrame, guardPageErrors, loadFixturePath, openShell, withShellTest, wrapShellPage, waitForInterface } from '../../support/shell.mjs';
import { appPages } from '../../support/pages.mjs';
import { decideChecked, waitForPrompt } from '../../support/permission-dialog.mjs';

const FLAGS = ['__csp_fn', '__csp_timer', '__csp_inline', '__csp_onerror'];

/** Runs the attack from /csp-probe; returns the flags on the shell, on the page, and from direct shell injection. */
async function attackShell(launch, { appBase, fixtureBase }, { failureArtifact }) {
  return withBrowser(launch(), async (browser) => {
    const context = await browser.newContext();
    // The probe catches its own synchronous attempts and the CSP
    // refusals are console violations, so no pageerror is expected
    // from the attack itself in either run.
    const pageErrors = guardPageErrors(context);
    const { page } = await openShell(context, appBase, '/container.html', { viaDom: true });
    return await withFailureArtifacts(failureArtifact, page, async () => {
      await page.click('#address');
      await page.fill('#address', fixtureBase + '/csp-probe');
      await page.press('#address', 'Enter');
      await page.waitForSelector('.tab.is-active .tab-title:text-is("CSP Probe Done")', { timeout: 15000 });
      const shell = await page.evaluate((names) => Object.fromEntries(names.map((n) => [n, window[n] === 1])), FLAGS);
      const frame = await activeFrame(page);
      const own = await frame.evaluate((names) => Object.fromEntries(names.map((n) => [n, window[n] === 1])), FLAGS);
      // Direct injection into the shell document: an inline script
      // element and a string timer, the mechanisms the policy refuses.
      const direct = await page.evaluate(async () => {
        const s = document.createElement('script');
        s.textContent = 'window.__csp_direct_inline = 1';
        document.body.appendChild(s);
        try { setTimeout('window.__csp_direct_timer = 1', 0); } catch { /* refused */ }
        // Both flags landing is the positive condition and ends
        // the wait as soon as it holds (the control run, where
        // the policy is bypassed, is that positive control).
        // The refused side has no arrival to poll for, so it
        // stands on the window alone: an injection slower than
        // the window would false-pass there, which the control
        // run bounds only by showing both mechanisms land
        // promptly in the same session shape.
        const deadline = Date.now() + 300;
        while (!(window.__csp_direct_inline === 1 &&
            window.__csp_direct_timer === 1) &&
            Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return {
          inline: window.__csp_direct_inline === 1,
          timer: window.__csp_direct_timer === 1,
        };
      });
      pageErrors.assertNoUnexpectedPageErrors();
      return { shell, own, direct };
    });
  });
}

/*
 * A CSP parsed into directive -> source list, so each directive is
 * judged on its own list: a token appearing somewhere in the
 * policy (in another directive, or in the meta copy) satisfies
 * nothing here. A duplicated directive is an error, not a merge.
 */
function parseCsp(csp, where) {
  const directives = new Map();
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...sources] = tokens;
    assert.ok(!directives.has(name), `${where}: duplicate directive ${name}`);
    directives.set(name, sources);
  }
  return directives;
}

/*
 * The Permissions-Policy inventory every document carries, feature
 * by feature: the sensor/topics and other unpromptable features
 * denied everywhere, the prompted/delegated features allowed to
 * this origin on the container (so its tab frames can be
 * delegated them) and denied on every other document except the
 * three ordinary shell actions. Spelled out in full so a feature
 * dropped from, or added to, the header fails here.
 */
const DENIED_EVERYWHERE = [
  'accelerometer', 'ambient-light-sensor', 'aria-notify',
  'attribution-reporting', 'battery', 'browsing-topics',
  'captured-surface-control', 'ch-device-memory', 'ch-downlink', 'ch-dpr',
  'ch-ect', 'ch-prefers-color-scheme', 'ch-prefers-reduced-motion',
  'ch-prefers-reduced-transparency', 'ch-rtt', 'ch-save-data', 'ch-ua',
  'ch-ua-arch', 'ch-ua-bitness', 'ch-ua-form-factors',
  'ch-ua-full-version', 'ch-ua-full-version-list',
  'ch-ua-high-entropy-values', 'ch-ua-mobile', 'ch-ua-model',
  'ch-ua-platform', 'ch-ua-platform-version', 'ch-ua-wow64',
  'ch-viewport-height', 'ch-viewport-width', 'ch-width',
  'compute-pressure', 'cross-origin-isolated', 'deferred-fetch',
  'deferred-fetch-minimal', 'digital-credentials-create',
  'digital-credentials-get', 'document-domain',
  'focus-without-user-activation', 'gyroscope', 'interest-cohort',
  'join-ad-interest-group', 'keyboard-map', 'language-detector',
  'language-model', 'local-network', 'local-network-access',
  'loopback-network', 'magnetometer',
  'navigation-override', 'on-device-speech-recognition',
  'private-aggregation', 'private-state-token-issuance',
  'private-state-token-redemption', 'proofreader',
  'rewriter', 'run-ad-auction', 'shared-autofill', 'shared-storage',
  'shared-storage-select-url', 'summarizer', 'sync-xhr', 'translator',
  'unload', 'vertical-scroll', 'web-app-installation', 'writer',
];
const DELEGATED = [
  'autoplay', 'bluetooth', 'camera', 'clipboard-read', 'clipboard-write',
  'display-capture', 'encrypted-media', 'fullscreen', 'gamepad',
  'geolocation', 'hid', 'identity-credentials-get', 'idle-detection',
  'local-fonts', 'media-playback-while-not-visible', 'microphone',
  'midi', 'otp-credentials', 'payment',
  'picture-in-picture', 'publickey-credentials-create',
  'publickey-credentials-get', 'screen-wake-lock', 'serial',
  'speaker-selection', 'storage-access', 'usb', 'web-share',
  'window-management', 'xr-spatial-tracking',
];
const PAGE_ALLOWED = ['clipboard-write', 'fullscreen', 'picture-in-picture'];

function expectedPermissionsPolicy(container) {
  const expected = {};
  for (const feature of DENIED_EVERYWHERE) expected[feature] = '()';
  for (const feature of DELEGATED) {
    expected[feature] = container || PAGE_ALLOWED.includes(feature) ? '(self)' : '()';
  }
  return expected;
}

function parsePermissionsPolicy(header, where) {
  const parsed = {};
  for (const part of header.split(',')) {
    const match = /^\s*([a-z0-9-]+)=(\(self\)|\(\))\s*$/.exec(part);
    assert.ok(match, `${where}: Permissions-Policy entry ${JSON.stringify(part)}`);
    assert.ok(!(match[1] in parsed), `${where}: duplicate feature ${match[1]}`);
    parsed[match[1]] = match[2];
  }
  return parsed;
}

describe('security: Content-Security-Policy', () => {
  it('SEC-T2: a page cannot run code in the shell; the shell CSP refuses direct injection', async () => {
    const env = await ensureServers();
    const none = Object.fromEntries(FLAGS.map((n) => [n, false]));
    const all = Object.fromEntries(FLAGS.map((n) => [n, true]));

    const control = await attackShell(launchBrowser, env, { failureArtifact: 'SEC-T2-control' });
    assert.deepEqual(control.shell, none, 'the descriptor route reaches the page itself, not the shell');
    assert.deepEqual(control.own, all, 'positive control: every attempt ran in the page realm');
    assert.deepEqual(control.direct, { inline: true, timer: true },
      'positive control: without the CSP direct injection runs in the shell');

    const enforced = await attackShell(launchBrowserStrictCsp, env, { failureArtifact: 'SEC-T2' });
    assert.deepEqual(enforced.shell, none, 'no flag reaches the shell with the CSP enforced');
    assert.deepEqual(enforced.own, all, 'the attempts still ran in the page realm');
    assert.deepEqual(enforced.direct, { inline: false, timer: false },
      'with the CSP direct injection is refused');
  });

  it('SEC-T7: every HTML page has the CSP and the other security headers', async () => {
    const { appBase } = await ensureServers();
    // Every page under public/ (test/support/pages.mjs walks the tree the
    // way the server's page registry does), so a new page cannot slip in
    // without a policy. index.html is also served at '/'.
    const pages = appPages();
    assert.ok(pages.some((p) => p.kind === 'controller-host'), 'controller-host.html is in the page list');
    // Which pages register the service worker, and which embed
    // same-origin frames: the only pages whose worker-src /
    // frame-src may name this origin instead of 'none'. A page not
    // listed gets the restrictive default, so a new page that
    // needs either must be listed here on purpose.
    const WORKER_PAGES = new Set([
      'index.html', 'container.html',
      'internal/controller-host.html', 'internal/newtab.html',
    ]);
    const FRAME_PAGES = new Set(['index.html', 'container.html']);
    const policies = {};
    for (const { rel, urlPath, kind, framed } of pages) {
      for (const p of rel === 'index.html' ? ['/', urlPath] : [urlPath]) {
        const res = await fetch(appBase + p);
        assert.equal(res.status, 200, p);
        const csp = res.headers.get('content-security-policy');
        assert.ok(csp, `${p}: Content-Security-Policy`);
        policies[p] = csp;
        const body = await res.text();

        // This origin is spelled 'self' plus the explicit origin the
        // page was requested from: the shell document the launcher
        // writes into about:blank does not match 'self' in Firefox.
        const self = ["'self'", appBase];
        const directives = parseCsp(csp, p);
        const scriptSrc = directives.get('script-src');
        assert.ok(scriptSrc, `${p}: script-src`);
        // Hashes only. 'wasm-unsafe-eval' compiles WebAssembly from bytes
        // (it does not permit eval() or inline scripts) and belongs to the
        // controller host alone: it is the only page that runs the
        // Scramjet core and the libcurl transport.
        const hashes = scriptSrc.filter((t) => t.startsWith("'sha256-"));
        assert.ok(hashes.length > 0, `${p}: script-src lists hashes`);
        for (const hash of hashes) {
          assert.match(hash, /^'sha256-[A-Za-z0-9+/=]+'$/, `${p}: hash form ${hash}`);
        }
        assert.deepEqual(
          scriptSrc,
          kind === 'controller-host' ? [...hashes, "'wasm-unsafe-eval'"] : hashes,
          `${p}: script-src is exactly its hashes${kind === 'controller-host' ? ' plus wasm-unsafe-eval' : ''}`,
        );

        // The whole directive set, each with its exact source list:
        // a directive added, dropped, or widened fails here, not
        // only the ones a substring check happened to name.
        const expected = kind === 'sandboxed-ui'
          ? {
              'default-src': ["'none'"],
              'script-src': scriptSrc,
              'style-src': self,
              'img-src': ['blob:', 'data:'],
              'connect-src': ["'none'"],
              'frame-src': ["'none'"],
              'worker-src': ["'none'"],
              'object-src': ["'none'"],
              'base-uri': ["'none'"],
              'form-action': ["'none'"],
              'frame-ancestors': self,
            }
          : {
              'default-src': self,
              'script-src': scriptSrc,
              'style-src': self,
              'img-src': [...self, 'data:', 'blob:'],
              'connect-src': self,
              'frame-src': FRAME_PAGES.has(rel) ? self : ["'none'"],
              'worker-src': WORKER_PAGES.has(rel) ? self : ["'none'"],
              'object-src': ["'none'"],
              'base-uri': self,
              'form-action': self,
              'frame-ancestors': framed ? self : ["'none'"],
            };
        assert.deepEqual(
          Object.fromEntries(directives),
          expected,
          `${p}: the exact CSP directives`,
        );

        // The meta copy inside the page: exactly one, carrying the
        // header policy without frame-ancestors (which a meta
        // policy ignores) and otherwise identical, directive by
        // directive. This is the policy that travels into the
        // launcher's about:blank shell.
        const metas = [...body.matchAll(
          /<meta http-equiv="Content-Security-Policy" content="([^"]*)" \/>/g,
        )];
        assert.equal(metas.length, 1, `${p}: exactly one meta CSP`);
        const metaDirectives = parseCsp(metas[0][1], `${p} meta`);
        const headerWithoutAncestors = { ...expected };
        delete headerWithoutAncestors['frame-ancestors'];
        assert.deepEqual(
          Object.fromEntries(metaDirectives),
          headerWithoutAncestors,
          `${p}: meta CSP is the header CSP without frame-ancestors`,
        );

        assert.deepEqual(
          parsePermissionsPolicy(res.headers.get('permissions-policy') ?? '', p),
          expectedPermissionsPolicy(rel === 'container.html'),
          `${p}: the full Permissions-Policy inventory`,
        );
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff', p);
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer', p);
        // The header twin of frame-ancestors, for browsers that
        // honour only X-Frame-Options.
        assert.equal(
          res.headers.get('x-frame-options'),
          framed ? 'SAMEORIGIN' : 'DENY',
          `${p}: X-Frame-Options`,
        );
        assert.equal(
          res.headers.get('cross-origin-opener-policy'),
          'same-origin-allow-popups',
          `${p}: COOP`,
        );
        assert.equal(
          res.headers.get('cross-origin-resource-policy'),
          'same-origin',
          `${p}: CORP`,
        );
        // A page spells the requested origin into its body and CSP,
        // so a shared cache must not store it: private, and
        // revalidated before reuse.
        assert.equal(res.headers.get('cache-control'), 'private, no-cache', p);
      }
    }

    // The launcher's script-src must also admit the shell it injects
    // (see INJECTED_PAGES): every container hash, in script-src
    // itself, not merely somewhere in the policy text.
    const scriptHashes = (csp) =>
      parseCsp(csp, 'policy').get('script-src').filter((t) => t.startsWith("'sha256-"));
    for (const h of scriptHashes(policies['/container.html'])) {
      assert.ok(scriptHashes(policies['/']).includes(h),
        `the launcher's script-src is missing a shell script hash ${h}`);
    }

    // Assets and errors carry nosniff and CORP; the document-only
    // headers (CSP, X-Frame-Options, Referrer-Policy,
    // Permissions-Policy, COOP) stay on pages. A stylesheet is the
    // one CORP exception: the sandboxed interface document fetches
    // it cross-origin by construction.
    for (const [p, corp] of [
      ['/assets/dist/container.js', 'same-origin'],
      ['/assets/dist/container.css', 'cross-origin'],
      ['/scramjet/scramjet.js', 'same-origin'],
      ['/sw.js', 'same-origin'],
      ['/nope', 'same-origin'],
    ]) {
      const res = await fetch(appBase + p);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', p);
      assert.equal(res.headers.get('cross-origin-resource-policy'), corp, p);
      assert.equal(res.headers.get('content-security-policy'), null, p);
      assert.equal(res.headers.get('x-frame-options'), null, p);
      assert.equal(res.headers.get('referrer-policy'), null, p);
      assert.equal(res.headers.get('permissions-policy'), null, p);
      assert.equal(res.headers.get('cross-origin-opener-policy'), null, p);
    }
  });

  it('SEC-T7: the shell injected into about:blank by the launcher enforces the CSP as well', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowserStrictCsp({ blockExternalNetwork: true }), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      const original = await context.newPage();
      const popupPromise = context.waitForEvent('page');
      popupPromise.catch(() => {});
      await original.goto(appBase + '/');
      const shell = wrapShellPage(await popupPromise);
      // The shell booting at all proves its scripts pass the inherited policy and SRI.
      // (The tab bar is in the interface frame; the container itself is the about:blank page.)
      await waitForInterface(shell);
      // The injected copy, not a real shell page: Chromium keeps the
      // about:blank URL, Firefox reports the launcher URL it was
      // written from. Either way it is the popup the launcher opened,
      // never /container.html.
      assert.ok(
        shell.url() === 'about:blank' || shell.url() === appBase + '/',
        `this must be the injected copy, not a real shell page: ${shell.url()}`
      );

      const outcome = await shell.evaluate(async () => {
        const violations = [];
        document.addEventListener('securitypolicyviolation', (e) => violations.push(e.effectiveDirective));
        const s = document.createElement('script');
        s.textContent = 'window.__inj_inline = 1';
        document.body.appendChild(s);
        document.body.insertAdjacentHTML('beforeend', '<img src="x:" onerror="window.__inj_onerror = 1">');
        // Violation events are dispatched asynchronously; wait for both
        // to arrive instead of sampling after a fixed interval. If the
        // policy is broken they never come and the deadline ends the
        // wait, so the assertions below report what actually ran.
        const deadline = Date.now() + 10000;
        const reported = (prefix) => violations.some((d) => d.startsWith(prefix));
        while (!(reported('script-src-elem') && reported('script-src-attr')) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return { ran: [window.__inj_inline === 1, window.__inj_onerror === 1], violations };
      });
      assert.deepEqual(outcome.ran, [false, false], 'injected code must not run in the launcher-opened shell');
      assert.ok(outcome.violations.some((d) => d.startsWith('script-src-elem')), `inline script reported: ${outcome.violations}`);
      assert.ok(outcome.violations.some((d) => d.startsWith('script-src-attr')), `inline handler reported: ${outcome.violations}`);
      pageErrors.assertNoUnexpectedPageErrors();
    });
  });

  it('SEC-T7c: powerful features are delegated to tab frames for the permission prompt', async () => {
    // The tab iframe delegates the prompted features to this origin, so
    // the browser does not refuse them before the page can ask; whether
    // a site may use one is decided by the shell's permission prompt
    // (SEC-T7d). The sensor/topics features, which have no request API
    // to prompt on, are denied on the frame itself.
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SEC-T7c', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const allow = await page.evaluate(() => {
          const frame = document.querySelector('.tab-frame.is-active');
          return frame ? frame.getAttribute('allow') : null;
        });
        for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'display-capture']) {
          assert.ok((allow || '').includes(`${feature} 'self'`), `the tab iframe delegates ${feature}: ${allow}`);
        }
        for (const feature of ['accelerometer', 'gyroscope', 'magnetometer', 'browsing-topics', 'interest-cohort']) {
          assert.ok((allow || '').includes(`${feature} 'none'`), `the tab iframe denies ${feature}: ${allow}`);
        }
        const frame = await activeFrame(page);
        const allowed = await frame.evaluate(() => {
          const policy = document.featurePolicy || document.permissionsPolicy;
          if (!policy || typeof policy.allowsFeature !== 'function') return null;
          return Object.fromEntries(
            ['camera', 'microphone', 'geolocation', 'payment', 'display-capture',
             'accelerometer', 'gyroscope', 'magnetometer'].map((f) => [f, policy.allowsFeature(f)])
          );
        });
        if (browserEngineName() === 'firefox') {
          // Firefox does not implement document.featurePolicy /
          // document.permissionsPolicy, so there is nothing to read
          // back there. The delegation itself is asserted above via
          // the tab iframe's allow attribute, and that a request
          // reaches the prompt (rather than being refused by the
          // browser first) is SEC-T7d, which runs on both engines.
          assert.equal(allowed, null, 'Firefox exposes no feature policy object');
          return;
        }
        assert.ok(allowed, 'the proxied document exposes its feature policy');
        for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'display-capture']) {
          assert.equal(allowed[feature], true, `${feature} reaches the permission prompt inside a proxied page`);
        }
        for (const feature of ['accelerometer', 'gyroscope', 'magnetometer']) {
          assert.equal(allowed[feature], false, `${feature} is denied inside a proxied page`);
        }
      });
    });
  });

  it('SEC-T7d: a site permission request prompts per site; Always allow on an http site is not stored', async () => {
    await withShellTest({
      injected: true,
      contextOptions: {
        permissions: ['geolocation'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SEC-T7d', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const askCamera = () => frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.mediaDevices.getUserMedia({ video: true }).then(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = err && err.name; },
          );
        });
        const askLocation = () => frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.geolocation.getCurrentPosition(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = 'error:' + err.code; },
          );
        });
        const result = () => frame.evaluate(() => window.__perm);
        const waitResult = (want) => frame.waitForFunction(
          (w) => window.__perm === w, want, { timeout: 15000, polling: 100 },
        );

        // Block: the prompt names the real origin, and the page gets
        // the ordinary denial error without the API ever running.
        await askCamera();
        const title = await waitForPrompt(page);
        assert.ok(title.includes(new URL(fixtureBase).host), `prompt names the site: ${title}`);
        assert.ok(title.includes('camera'), `prompt names the feature: ${title}`);
        await decideChecked(page, 'block');
        await waitResult('NotAllowedError');
        assert.equal(await result(), 'NotAllowedError');

        // Always allow on an http site: the request proceeds once,
        // nothing is stored, and the next request prompts again.
        await askLocation();
        await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });
        await decideChecked(page, 'always');
        await waitResult('granted');
        await askLocation();
        await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });
        await decideChecked(page, 'allow');
        await waitResult('granted');

        // No grant is listed in Settings.
        await page.click('#settings-btn');
        const settings = await activeFrame(page);
        await settings.waitForSelector('#permission-empty:not([hidden])', { timeout: 15000 });

        await page.click('.tab:nth-child(1)');
        const back = await activeFrame(page);
        await back.evaluate(() => {
          window.__perm = 'pending';
          navigator.geolocation.getCurrentPosition(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = 'error:' + err.code; },
          );
        });
        await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });
        await decideChecked(page, 'block');
        await back.waitForFunction(() => window.__perm === 'error:1', null, { timeout: 15000, polling: 100 });
      });
    });
  });
});
