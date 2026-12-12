/*
 * SEC-T2 / SEC-T7: the Content-Security-Policy on the app's own pages.
 *
 * SEC-T2  Even a page that has reached the shell (residual risk R1) must not
 *         be able to run code in it: Function(), string timers,
 *         inline <script> and inline event handlers are all refused. The
 *         same attack with the CSP bypassed is the positive control - without
 *         it, "nothing ran" could simply mean the probe never reached the shell.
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
import { browserEngineName, launchBrowser, launchBrowserStrictCsp } from '../../support/browser.mjs';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { covers } from '../../support/traceability.mjs';
import { activeFrame, loadFixturePath, openShell, withShellTest, wrapShellPage, waitForInterface } from '../../support/shell.mjs';
import { appPages } from '../../support/pages.mjs';
import { decide, waitForPrompt } from '../../support/permission-dialog.mjs';

/*
 * decide() with the prompt's state attached to any failure: whether the
 * backdrop is still up, whether the grant buttons still read
 * aria-disabled, and whether the interface document is visible at all
 * separates a withdrawn prompt, a guard that never lifted, and a page
 * whose timers are not running - three failures that otherwise look
 * identical from the timeout alone. Bringing the page to the front
 * first keeps a backgrounded window from throttling the interface's
 * timers while the prompt is answered.
 */
async function decideChecked(page, choice) {
  await page.bringToFront().catch(() => {});
  try {
    await decide(page, choice);
  } catch (err) {
    const state = await Promise.race([
      page.ui.evaluate(() => ({
        backdropHidden: document.getElementById('permission-backdrop')?.hidden,
        allowAriaDisabled: document.getElementById('permission-allow')?.getAttribute('aria-disabled'),
        alwaysAriaDisabled: document.getElementById('permission-always')?.getAttribute('aria-disabled'),
        title: document.getElementById('permission-title')?.textContent,
        visibility: document.visibilityState,
        hasFocus: document.hasFocus(),
      })).catch((e) => ({ evaluateError: String(e) })),
      new Promise((resolve) => setTimeout(() => resolve({ evaluateError: 'timed out' }), 5000)),
    ]);
    err.message += `; prompt state at failure: ${JSON.stringify(state)}`;
    throw err;
  }
}

const FLAGS = ['__csp_fn', '__csp_timer', '__csp_inline', '__csp_onerror'];

/** Runs the attack from /csp-probe and returns which flags the shell ended up with. */
async function attackShell(launch, { appBase, fixtureBase }, name) {
  const browser = await launch();
  try {
    const context = await browser.newContext();
    const { page } = await openShell(context, appBase, '/container.html', { viaDom: true });
    return await withFailureArtifacts(name, page, async () => {
      await page.click('#address');
      await page.fill('#address', fixtureBase + '/csp-probe');
      await page.press('#address', 'Enter');
      await page.waitForSelector('.tab.is-active .tab-title:text-is("CSP Probe Done")', { timeout: 15000 });
      return page.evaluate((names) => Object.fromEntries(names.map((n) => [n, window[n] === 1])), FLAGS);
    });
  } finally {
    await browser.close();
  }
}

describe('security: Content-Security-Policy', () => {
  it('SEC-T2: a page that reaches the shell cannot run code in it', async () => {
    covers('SEC-T2', ['SECURITY-CSP']);
    const env = await ensureServers();

    const control = await attackShell(launchBrowser, env, 'SEC-T2-control');
    assert.deepEqual(
      control,
      Object.fromEntries(FLAGS.map((n) => [n, true])),
      'positive control: without the CSP every attack must work, or the probe proves nothing'
    );

    const enforced = await attackShell(launchBrowserStrictCsp, env, 'SEC-T2');
    assert.deepEqual(enforced, Object.fromEntries(FLAGS.map((n) => [n, false])), 'with the CSP nothing may run');
  });

  it('SEC-T7: every HTML page has the CSP and the other security headers', async () => {
    covers('SEC-T7', ['SECURITY-HEADERS', 'SECURITY-CSP-PAGES']);
    const { appBase } = await ensureServers();
    // Every page under public/ (test/support/pages.mjs walks the tree the
    // way the server's page registry does), so a new page cannot slip in
    // without a policy. index.html is also served at '/'.
    const pages = appPages();
    assert.ok(pages.some((p) => p.kind === 'controller-host'), 'controller-host.html is in the page list');
    const policies = {};
    for (const { rel, urlPath, kind, framed } of pages) {
      for (const p of rel === 'index.html' ? ['/', urlPath] : [urlPath]) {
        const res = await fetch(appBase + p);
        assert.equal(res.status, 200, p);
        const csp = res.headers.get('content-security-policy');
        assert.ok(csp, `${p}: Content-Security-Policy`);
        policies[p] = csp;

        const directive = (name) =>
          csp.split(';').map((d) => d.trim()).find((d) => d === name || d.startsWith(name + ' '));
        const scriptSrc = directive('script-src');
        assert.ok(scriptSrc, `${p}: script-src`);
        // Hashes only. 'wasm-unsafe-eval' compiles WebAssembly from bytes
        // (it does not permit eval() or inline scripts) and belongs to the
        // controller host alone: it is the only page that runs the
        // Scramjet core and the libcurl transport.
        // This origin is spelled 'self' plus the explicit origin the
        // page was requested from: the shell document the launcher
        // writes into about:blank does not match 'self' in Firefox.
        const self = `'self' ${appBase}`;
        if (kind === 'controller-host') {
          assert.match(scriptSrc, /^script-src( 'sha256-[A-Za-z0-9+/=]+')+ 'wasm-unsafe-eval'$/, `${p}: hashes plus wasm-unsafe-eval`);
          assert.equal(directive('connect-src'), `connect-src ${self}`, `${p}: the transport fetches its wasm from the same origin`);
        } else {
          assert.match(scriptSrc, /^script-src( 'sha256-[A-Za-z0-9+/=]+')+$/, `${p}: script-src lists hashes only`);
          assert.ok(!csp.includes('wasm-unsafe-eval'), `${p}: no wasm allowance on a page that compiles no wasm`);
          if (kind === 'sandboxed-ui') {
            assert.equal(directive('connect-src'), "connect-src 'none'", `${p}: the interface has no network`);
          } else {
            assert.equal(directive('connect-src'), `connect-src ${self}`, `${p}: same-origin connect-src only`);
          }
        }
        assert.doesNotMatch(csp, /'unsafe-eval'|unsafe-hashes|\*/, `${p}: no unsafe-eval / wildcards`);
        assert.doesNotMatch(scriptSrc, /unsafe-inline|'self'/, `${p}: scripts are not allowed by 'self' or inline`);
        assert.ok(csp.includes("object-src 'none'"), `${p}: object-src 'none'`);
        assert.equal(
          directive('frame-ancestors'),
          framed ? `frame-ancestors ${self}` : "frame-ancestors 'none'",
          `${p}: only the shell may frame its own pages; the launcher and shell may not be framed at all`
        );
        if (kind !== 'sandboxed-ui') {
          for (const d of [`default-src ${self}`, `base-uri ${self}`]) {
            assert.ok(csp.includes(d), `${p}: ${d}`);
          }
        }
        const permissionsPolicy = res.headers.get('permissions-policy');
        assert.ok(permissionsPolicy, `${p}: Permissions-Policy`);
        if (rel === 'container.html') {
          // The container delegates the prompted features to its tab
          // frames; the sensor/topics features stay denied.
          for (const f of ['camera', 'microphone', 'geolocation', 'payment', 'display-capture']) {
            assert.ok(permissionsPolicy.includes(`${f}=(self)`), `${p}: ${f} delegated to tab frames`);
          }
          for (const f of ['accelerometer', 'gyroscope', 'magnetometer', 'browsing-topics', 'interest-cohort']) {
            assert.ok(permissionsPolicy.includes(`${f}=()`), `${p}: ${f} denied`);
          }
        } else {
          for (const f of ['camera', 'microphone', 'geolocation', 'payment', 'display-capture']) {
            assert.ok(permissionsPolicy.includes(`${f}=()`), `${p}: ${f} denied outside the container`);
          }
        }
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff', p);
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer', p);
        assert.match(res.headers.get('cache-control'), /no-cache/, p);
      }
    }

    // The launcher's policy must also admit the shell it injects (see INJECTED_PAGES).
    const hashes = (csp) => csp.match(/'sha256-[^']+'/g);
    for (const h of hashes(policies['/container.html'])) {
      assert.ok(hashes(policies['/']).includes(h), `the launcher's CSP is missing a shell script hash ${h}`);
    }

    // Assets and errors carry nosniff and CORP; the document-only
    // headers (Referrer-Policy, Permissions-Policy, COOP) stay on pages.
    for (const p of ['/assets/dist/container.js', '/scramjet/scramjet.js', '/sw.js', '/nope']) {
      const res = await fetch(appBase + p);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', p);
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin', p);
      assert.equal(res.headers.get('referrer-policy'), null, p);
      assert.equal(res.headers.get('permissions-policy'), null, p);
      assert.equal(res.headers.get('cross-origin-opener-policy'), null, p);
    }
  });

  it('SEC-T7: the shell injected into about:blank by the launcher enforces the CSP as well', async () => {
    covers('SEC-T7b', ['SECURITY-HEADERS']);
    const { appBase } = await ensureServers();
    const browser = await launchBrowserStrictCsp({ blockExternalNetwork: true });
    try {
      const context = await browser.newContext();
      const original = await context.newPage();
      const popupPromise = context.waitForEvent('page');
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
    } finally {
      await browser.close();
    }
  });

  it('SEC-T7c: powerful features are delegated to tab frames for the permission prompt', async () => {
    covers('SEC-T7c', ['SECURITY-HEADERS']);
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

  it('SEC-T7d: a site permission request prompts per site; Always allow persists until removed in Settings', async () => {
    covers('SEC-T7d', ['SECURITY-HEADERS']);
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

        // Always allow: the request proceeds, and the next one for the
        // same origin and feature does not prompt again.
        await askLocation();
        await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });
        await decideChecked(page, 'always');
        await waitResult('granted');
        await askLocation();
        await waitResult('granted');
        assert.equal(
          await page.ui.evaluate(() => document.getElementById('permission-backdrop').hidden),
          true,
          'no prompt for a permanently allowed site',
        );

        // The grant is listed in Settings and removing it makes the
        // site ask again.
        await page.click('#settings-btn');
        const settings = await activeFrame(page);
        await settings.waitForSelector('.permission-row', { timeout: 15000 });
        const rowText = await settings.textContent('.permission-row');
        assert.ok(rowText.includes(new URL(fixtureBase).host), `grant listed: ${rowText}`);
        assert.ok(rowText.includes('Location'), `grant feature listed: ${rowText}`);
        await settings.click('.permission-remove');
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
