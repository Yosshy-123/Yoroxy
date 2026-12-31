/*
 * L-01..L-06: the real entry flow. Visiting `/` must open the shell in a new
 * tab and send the original tab away; if the pop-up is blocked, a
 * non-blocking in-page notice (not alert()) takes over.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureServers } from '../support/ensure-servers.mjs';
import { launchBrowser, withBrowser } from '../support/browser.mjs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { guardPageErrors, wrapShellPage } from '../support/shell.mjs';
import { assertStable } from '../support/stable.mjs';

const CLOAK_URL = 'https://www.google.com/';

/*
 * The cloak target is an external site. These tests never touch the network:
 * the browser is launched with every non-loopback host unresolvable
 * (blockExternalNetwork), and the redirect is observed as a request via
 * page.on('request') / waitForRequest. Do not use context.route() here: with a
 * route registered the pop-up's scripts stall and the shell never boots.
 */
const BROWSER_OPTIONS = { blockExternalNetwork: true };

async function waitForShell(page) {
  await page.waitForFunction(
    () => window.Yoroxy && window.Yoroxy.shell && window.Yoroxy.shell.tabs.getTabs().length >= 1, null, { polling: 100 }
  );
}

describe('launcher (index.html)', () => {
  it('L-01 / L-02: opens the shell in a new tab and redirects the original tab', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(BROWSER_OPTIONS), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      const original = await context.newPage();
      await withFailureArtifacts('L-01', original, async () => {
        const popupPromise = context.waitForEvent('page');
        popupPromise.catch(() => {});
        const cloakRequest = original.waitForRequest((req) => req.url() === CLOAK_URL, { timeout: 30000 });
        cloakRequest.catch(() => {});
        await original.goto(appBase + '/');
        const shell = wrapShellPage(await popupPromise);
        await waitForShell(shell);
        await shell.waitForSelector('#toolbar'); // in the interface frame
        assert.equal(await shell.isVisible('#toolbar'), true, 'shell UI must be rendered');

        const request = await cloakRequest;
        assert.equal(request.url(), CLOAK_URL, 'the cloak goes to exactly the cloak address');
        assert.ok(request.isNavigationRequest(), 'the cloak must be a navigation of the original tab');
        assert.equal(request.frame(), original.mainFrame(),
          'the cloak navigates the original tab itself, not a frame in it');
        assert.equal(context.pages().length, 2);
        pageErrors.assertNoUnexpectedPageErrors();
      });
    });
  });

  it('L-03: a blocked pop-up shows an in-page notice and a retry button, never alert()', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(BROWSER_OPTIONS), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      await context.addInitScript(() => {
        window.open = () => null; // simulate a pop-up blocker
      });
      const page = await context.newPage();
      let dialogSeen = false;
      page.on('dialog', async (d) => {
        dialogSeen = true;
        await d.dismiss();
      });
      await withFailureArtifacts('L-03', page, async () => {
        await page.goto(appBase + '/');
        await page.waitForSelector('#goButton', { state: 'visible' });
        assert.match(await page.textContent('#message'), /blocked/i);

        await page.click('#goButton');
        await page.waitForSelector('#popup-blocked-notice:not([hidden])');
        assert.match(await page.textContent('#popup-blocked-notice'), /still blocked/i);
        assert.equal(dialogSeen, false, 'alert() must not be used');
        assert.ok(page.url().startsWith(appBase), 'original tab must not be redirected when nothing opened');

        // There is no way to open /container.html by hand (it does not work outside an
        // about:blank window the launcher opened), so no link to it is offered...
        assert.equal(await page.locator('a').count(), 0, 'no link anywhere on the page');
        assert.doesNotMatch(await page.textContent('body'), /container\.html|manually/i);
        // A plain address in ?goto= / #goto= is not a share link:
        // it is not named as the destination, and it is removed
        // from the launcher's own address instead of staying in
        // the address bar (and this history entry) while the
        // pop-up is blocked. Only the codec form is read, and it
        // stays in the address so the retry still carries it.
        for (const plain of [
          '/?goto=' + encodeURIComponent('https://example.com/plain-query'),
          '/#goto=' + encodeURIComponent('https://example.com/plain-fragment'),
          // A '~' in front of a plain address is not the codec
          // form either: the codec writes only base64url behind
          // the marker, so this stands plain and is stripped
          // the same way instead of riding to the shell.
          '/?goto=' + encodeURIComponent('~https://example.com/tilde-query'),
          '/#goto=' + encodeURIComponent('~https://example.com/tilde-fragment'),
        ]) {
          const plainPage = await context.newPage();
          await plainPage.goto(appBase + plain);
          await plainPage.waitForSelector('#goButton', { state: 'visible' });
          assert.equal(await plainPage.isVisible('#destination'), false,
            'a plain goto address is not named as the destination');
          assert.ok(!plainPage.url().includes('goto='),
            `the plain goto value is removed from the address: ${plainPage.url()}`);
          assert.ok(!plainPage.url().includes('example.com'),
            'no plain real address stays in the launcher address');
          assert.doesNotMatch(await plainPage.textContent('body'), /example\.com/,
            'the plain destination is not shown');
          await plainPage.close();
        }
        const encoded = await page.evaluate(() =>
          window.Yoroxy.urlCodec.encode('https://example.com/encoded-destination'));
        const sharePage = await context.newPage();
        await sharePage.goto(appBase + '/#goto=' + encodeURIComponent(encoded));
        await sharePage.waitForSelector('#goButton', { state: 'visible' });
        assert.equal(await sharePage.textContent('#destination'),
          'https://example.com/encoded-destination',
          'the codec form names its destination');
        assert.ok(sharePage.url().includes('goto='),
          'the encoded form stays in the address for the retry');
        assert.ok(!sharePage.url().includes('example.com'),
          'the encoded form carries no plain real address');
        await sharePage.close();
        // The codec form in the query names its destination the
        // same way the fragment form does, and stays in the
        // address for the retry.
        const shareQueryPage = await context.newPage();
        await shareQueryPage.goto(appBase + '/?goto=' +
          encodeURIComponent(encoded));
        await shareQueryPage.waitForSelector('#goButton', { state: 'visible' });
        assert.equal(await shareQueryPage.textContent('#destination'),
          'https://example.com/encoded-destination',
          'the codec form in the query names its destination');
        assert.ok(shareQueryPage.url().includes('goto='),
          'the encoded query form stays in the address');
        assert.ok(!shareQueryPage.url().includes('example.com'),
          'the encoded query form carries no plain real address');
        await shareQueryPage.close();

        // The Settings share section shows only a link this app
        // would generate: the codec form is shown with its
        // destination named, a plain address after #goto= is not
        // shown for copying at all.
        const settingsShare = async (link) => {
          const settingsPage = await context.newPage();
          await settingsPage.goto(appBase + '/internal/settings.html#share=' +
            encodeURIComponent(link));
          await settingsPage.waitForSelector('#share', { state: 'attached' });
          const shown = await settingsPage.evaluate(() => ({
            hidden: document.getElementById('share').hidden,
            destination:
              document.getElementById('share-destination').textContent,
            body: document.body.textContent,
          }));
          await settingsPage.close();
          return shown;
        };
        const plainShare = await settingsShare(appBase +
          '/#goto=' + encodeURIComponent('https://example.com/plain-share'));
        assert.equal(plainShare.hidden, true,
          'a plain goto share link is not shown in Settings');
        assert.ok(!plainShare.body.includes('plain-share'),
          'the plain share destination is not named in Settings');
        const tildeShare = await settingsShare(appBase +
          '/#goto=' + encodeURIComponent('~https://example.com/tilde-share'));
        assert.equal(tildeShare.hidden, true,
          'a tilde-prefixed plain goto share link is not shown in Settings');
        assert.ok(!tildeShare.body.includes('tilde-share'),
          'the tilde share destination is not named in Settings');
        const encodedShare = await settingsShare(appBase +
          '/#goto=' + encodeURIComponent(encoded));
        assert.equal(encodedShare.hidden, false,
          'a generated share link is shown in Settings');
        assert.ok(encodedShare.destination.includes(
          'https://example.com/encoded-destination'),
          'the generated share link names its destination in Settings');

        // The container refuses a plain goto the same way: it
        // starts on a New Tab page and strips the value.
        const containerPage = await context.newPage();
        await containerPage.goto(appBase + '/container.html#goto=' +
          encodeURIComponent('https://example.com/plain-container'));
        await waitForShell(containerPage);
        const firstTab = await containerPage.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getTabs()[0];
          return { kind: t.kind, url: t.url };
        });
        assert.equal(firstTab.kind, 'internal',
          'a plain container goto does not navigate to the site');
        assert.ok(!String(firstTab.url).includes('example.com'),
          'the first tab is not the plain destination');
        assert.ok(!containerPage.url().includes('goto='),
          'the container strips the goto value from its address');
        await containerPage.close();
        const tildeContainerPage = await context.newPage();
        await tildeContainerPage.goto(appBase + '/container.html#goto=' +
          encodeURIComponent('~https://example.com/tilde-container'));
        await waitForShell(tildeContainerPage);
        const tildeFirstTab = await tildeContainerPage.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getTabs()[0];
          return { kind: t.kind, url: t.url };
        });
        assert.equal(tildeFirstTab.kind, 'internal',
          'a tilde-prefixed plain container goto does not navigate');
        assert.ok(!String(tildeFirstTab.url).includes('example.com'),
          'the first tab is not the tilde plain destination');
        assert.ok(!tildeContainerPage.url().includes('goto='),
          'the container strips the tilde goto value from its address');
        assert.ok(!tildeContainerPage.url().includes('example.com'),
          'no plain real address stays in the container address');
        await tildeContainerPage.close();

        // ...and the button keeps working: it can be pressed again after allowing pop-ups.
        assert.equal(await page.isEnabled('#goButton'), true);
        await page.evaluate(() => { window.__tries = 0; window.open = () => { window.__tries++; return null; }; });
        await page.click('#goButton');
        await page.waitForFunction(() => window.__tries === 1, null, { polling: 100 });
        assert.equal(await page.locator('a').count(), 0);
        pageErrors.assertNoUnexpectedPageErrors();
      });
    });
  });

  it('L-05: a failed load offers a retry, not a link to /container.html', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(BROWSER_OPTIONS), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      let failures = 1; // the first fetch of the shell page fails, the retry succeeds
      await context.route('**/container.html', (route) => {
        if (failures-- > 0) return route.abort();
        return route.continue();
      });
      const original = await context.newPage();
      await withFailureArtifacts('L-05', original, async () => {
        await original.goto(appBase + '/');
        await original.waitForSelector('#goButton', { state: 'visible' });
        assert.match(await original.textContent('#message'), /could not be loaded/i);
        assert.equal(await original.locator('a').count(), 0, 'no link to /container.html');
        assert.doesNotMatch(await original.textContent('body'), /container\.html|manually/i);

        const popupPromise = context.waitForEvent('page', { timeout: 30000 });
        popupPromise.catch(() => {});
        await original.click('#goButton'); // the retry fetches again and opens the shell
        await popupPromise;
        pageErrors.assertNoUnexpectedPageErrors();
      });
    });
  });

  it('L-04: the proxy service worker is registered by the launcher flow', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(BROWSER_OPTIONS), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      const original = await context.newPage();
      await withFailureArtifacts('L-04', original, async () => {
        const popupPromise = context.waitForEvent('page');
        popupPromise.catch(() => {});
        await original.goto(appBase + '/');
        const shell = wrapShellPage(await popupPromise);
        await waitForShell(shell);
        // Observe the registration through the platform API from a real
        // document of the origin: Playwright's context.serviceWorkers()
        // reports nothing on Firefox even when a worker is registered
        // and activated, and the shell document itself cannot query
        // registrations on Chromium (about:blank). The error page
        // registers nothing itself, so it only observes what the
        // launcher flow registered.
        const probe = await context.newPage();
        await probe.goto(appBase + '/internal/error.html');
        const deadline = Date.now() + 30000;
        let registration = null;
        while (Date.now() < deadline && !registration) {
          const registrations = await probe.evaluate(async () => {
            const all = await navigator.serviceWorker.getRegistrations();
            return all.map((r) => ({
              scope: r.scope,
              active: r.active && { scriptURL: r.active.scriptURL, state: r.active.state },
            }));
          });
          registration = registrations.find(
            (r) => r.scope === appBase + '/' &&
              r.active && r.active.scriptURL === appBase + '/sw.js' &&
              r.active.state === 'activated'
          ) || null;
          if (!registration) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(registration, 'expected /sw.js to be registered and activated for the / scope');
        pageErrors.assertNoUnexpectedPageErrors();
      });
    });
  });

  it('L-06: the New Tab document is loaded once, for the tab alone', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(BROWSER_OPTIONS), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      /* Every New Tab document load in the context: the tab's own is
       * the only one. Registering the service worker must not load a
       * second, transient copy of the document in the about:blank
       * shell - the launcher and the tab page register from their own
       * real documents. */
      let newtabLoads = 0;
      context.on('response', (response) => {
        if (new URL(response.url()).pathname === '/internal/newtab.html') newtabLoads++;
      });
      const original = await context.newPage();
      await withFailureArtifacts('L-06', original, async () => {
        const popupPromise = context.waitForEvent('page');
        popupPromise.catch(() => {});
        await original.goto(appBase + '/');
        const shell = wrapShellPage(await popupPromise);
        await waitForShell(shell);
        await shell.waitForSelector('#toolbar');
        /* Past the point a transient registration document would
         * have loaded and been removed again. The window is
         * the sleep this check waited before, an unproven
         * constant in stable.mjs's sense: nothing measures how
         * late a transient load could arrive. */
        await assertStable(() => newtabLoads, {
          windowMs: 2000,
          expected: 1,
          message: 'the New Tab document loaded once',
        });
        pageErrors.assertNoUnexpectedPageErrors();
      });
    });
  });
});
