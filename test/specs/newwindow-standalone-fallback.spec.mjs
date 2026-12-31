/*
 * T-33: an internal page opened outside the shell hands its destination to
 * a shell window (#goto=), because a proxied page only works while a shell
 * owns it. Once there, new-tab/new-window requests open shell tabs, never
 * real browser windows.
 *
 * T-76: TabManager's navToken guard against out-of-order async resolution
 * when a tab is navigated twice in rapid succession before the service
 * worker becomes ready (a race that's very hard to hit black-box, since
 * real SW registration is usually too fast to race against from outside;
 * exercised here directly against the TabManager module with a stubbed,
 * deliberately slow Scramjet controller).
 *
 * T-77: a service worker registration failure surfaces as the sw-failed
 * error page, and Reload retries.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import {
  activeFrame,
  typeAddress,
  waitForActiveTab,
  waitForInterface,
  waitForTabCount,
  waitForTabTitle,
  wrapShellPage,
  withShellTest,
} from '../support/shell.mjs';

describe('new-window: standalone fallback and internal races', () => {
  it('T-33: a standalone New Tab page hands its destination to a shell via #goto=', async () => {
    await withShellTest({ loadPath: '/' }, async (_shellPage, { context, appBase, fixtureBase }) => {
      const realPagesBefore = context.pages().length;
      const solo = await context.newPage();
      await withFailureArtifacts('T-33', solo, async () => {
        // The New Tab page on its own: no shell around it, so submitting
        // must hand the destination over instead of proxying it directly.
        await solo.goto(appBase + '/internal/newtab.html');
        await solo.fill('#search-input', fixtureBase + '/');
        await solo.press('#search-input', 'Enter');
        await solo.waitForURL((url) => url.pathname === '/container.html', { timeout: 15000 });
        assert.ok(!solo.url().includes(fixtureBase), 'the #goto= hand-off carries no plaintext real URL');

        // That window is now a shell whose first tab is the destination.
        const shell = wrapShellPage(solo);
        await waitForInterface(shell);
        await waitForTabTitle(shell, 'Target Home');
        assert.equal(context.pages().length, realPagesBefore + 1, 'only the one solo page we opened ourselves should exist');

        let frame = await activeFrame(shell);
        await frame.click('#blank'); // target=_blank opens a shell tab
        await waitForTabCount(shell, 2);
        await waitForTabTitle(shell, 'Page 2');
        assert.equal(context.pages().length, realPagesBefore + 1, 'no real browser window');

        await shell.click('.tab:nth-child(1)');
        frame = await activeFrame(shell);
        await frame.click('#open'); // window.open() likewise
        await waitForTabCount(shell, 3);
        assert.equal(context.pages().length, realPagesBefore + 1, 'window.open must not create a real window either');
      });
    });
  });

  // The shell document is written into an about:blank window and inherits
  // the launcher's URL. Internal pages recognise their parent as the shell
  // from that URL, so every launcher spelling must work: '/' and
  // '/index.html' name the same document but are different URLs.
  async function newTabSearchInInjectedShell({ failureArtifact }, launcherPath) {
    await withShellTest({ injected: true, launcherPath }, async (page, { fixtureBase }) => {
      await withFailureArtifacts(failureArtifact, page, async () => {
        const frame = await activeFrame(page);
        await frame.fill('#search-input', fixtureBase + '/p2');
        await frame.press('#search-input', 'Enter');
        await waitForTabTitle(page, 'Page 2');
      });
    });
  }

  it('T-33b: the New Tab search box works in the shell injected from /', async () => {
    await newTabSearchInInjectedShell({ failureArtifact: 'T-33b' }, '/');
  });

  it('T-33c: the New Tab search box works in the shell injected from /index.html', async () => {
    await newTabSearchInInjectedShell({ failureArtifact: 'T-33c' }, '/index.html');
  });

  it('T-76: rapid re-navigation before the service worker is ready ends on the later URL, not the earlier one', async () => {
    await withShellTest({ seed: false }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-76', page, async () => {
        const result = await page.evaluate(
          async ({ url1, url2 }) => {
            const container = document.createElement('div');
            document.body.appendChild(container);
            // A deliberately slow controller start: both navigate()
            // calls below will race on this same promise, as they do on
            // the real container-scramjet ensure().
            const slowEnsure = new Promise((res) => setTimeout(res, 400));
            // The stub records each navigate() call and the proxied
            // path it computes, and loads nothing: putting a made-up
            // /sj/ path in the real frame would send the frame to
            // the server, whose redirect for a navigation no service
            // worker owns lands it on the sw-failed page and rewrites
            // the tab's kind and URL - the stub would be testing that
            // redirect, not the navToken guard.
            const calls = [];
            const scramjet = {
              ensure: () => slowEnsure,
              navigate: (tab, url) => {
                calls.push({
                  url,
                  path: window.Yoroxy.url.proxyPath(
                    '/sj/test-controller/test-frame/', url),
                });
              },
              framePrefix: () => '/sj/test-controller/test-frame/',
              ensureFrame: () => '/sj/test-controller/test-frame/',
            };
            const tm = window.Yoroxy.createTabManager({ content: container, scramjet });
            const tab = tm.createTab({ target: { kind: 'blank' }, active: false, origin: 'user' });
            tm.navigate(tab, url1);
            tm.navigate(tab, url2); // supersedes url1 before the controller is ready
            // Wait for the winning navigation to reach the stub,
            // however long ensure() took, rather than sleeping a
            // fixed span past it. A second, superseded call would
            // land in the same microtask batch as the first (both
            // continuations queue on slowEnsure), so by the time a
            // timer poll sees one call it sees every call there is.
            const deadline = Date.now() + 10000;
            while (calls.length === 0 && Date.now() < deadline) {
              await new Promise((res) => setTimeout(res, 10));
            }
            const snapshot = {
              calls: calls.map((call) => ({
                url: call.url,
                // proxyPath() is nonce-randomised, so the recorded
                // destination is read back by decoding, not by
                // comparing against a freshly encoded string.
                decoded: (() => {
                  const u = new URL(call.path, location.href);
                  return window.Yoroxy.url.decodeProxyPath(
                    u.pathname, u.search, u.hash);
                })(),
              })),
              finalUrl: tab.url,
              finalKind: tab.kind,
              pending: tab.pending,
              pendingKind: tab.pendingKind,
            };
            tm.destroy();
            container.remove();
            return snapshot;
          },
          { url1: fixtureBase + '/p2', url2: fixtureBase + '/p3' }
        );
        assert.equal(result.calls.length, 1,
          'only the later navigate() reaches the controller');
        assert.equal(result.calls[0].url, fixtureBase + '/p3',
          'the later navigate() call must win, not the earlier one');
        assert.equal(result.calls[0].decoded, fixtureBase + '/p3',
          'the proxied path the stub computed names the later URL');
        assert.equal(result.finalKind, 'web');
        assert.equal(result.finalUrl, fixtureBase + '/p3',
          'the tab stands on the later URL, not the earlier one');
        assert.equal(result.pending, fixtureBase + '/p3',
          'the pending load is the later URL');
        assert.equal(result.pendingKind, 'web');
      });
    });
  });

  it('T-77: a failed service worker registration shows sw-failed, and Reload retries the address', async () => {
    // Force every registration attempt in every document of this context
    // to reject, simulating an environment where the service worker
    // cannot start.
    await withShellTest({
      beforeShell: async (context) => {
          await context.addInitScript(() => {
            try {
              if (navigator.serviceWorker) {
                navigator.serviceWorker.register = () => Promise.reject(new Error('forced failure for T-77'));
              }
            } catch { /* sandboxed frames have no serviceWorker */ }
          });
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-77', page, async () => {
        await typeAddress(page, fixtureBase + '/p2');
        await waitForActiveTab(
          page,
          (t) => t.internalName === 'error' && t.loadState !== 'loading',
          { timeout: 20000 },
        );
        let frame = await activeFrame(page);
        await frame.waitForSelector('#reload:not([hidden])', { timeout: 15000 });
        assert.equal(await frame.textContent('h1'), "Yoroxy couldn't start");
        assert.equal(
          await frame.textContent('#detail'),
          'Something Yoroxy needs in order to open pages failed to start. ' +
            'Reload to try the same address again.'
        );
        assert.equal(await frame.locator('#reload').isVisible(), true, 'Reload must be offered');

        // Reload retries the same address: registration still
        // fails, so the sw-failed page comes back - in a fresh
        // document, which the marker proves. A Reload that did
        // nothing would leave the marked document showing and
        // pass every assertion above.
        await frame.evaluate(() => { window.__beforeReload = true; });
        await frame.click('#reload');
        await pollUntil(
          async () => {
            frame = await activeFrame(page);
            return frame.evaluate(() => ({
              marker: window.__beforeReload === true,
              heading: document.querySelector('h1')?.textContent ?? '',
            })).catch(() => null);
          },
          (state) => state !== null && !state.marker &&
            state.heading === "Yoroxy couldn't start",
          {
            timeoutMs: 15000,
            pollMs: 250,
            message: 'Reload retried the address and the failure page returned',
          },
        );
      });
    });
  });
});
