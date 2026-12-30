/*
 *   NEW-T114 a service-worker replacement under a standing
 *            shell: the new worker takes over (skipWaiting +
 *            clients.claim + the revive broadcast) and the
 *            existing proxied tab still navigates through it,
 *            instead of landing on the sw-failed error page
 *            for good. The replacement registers the same
 *            script under a changed script URL; a byte-changed
 *            update() cannot be driven in this harness (see
 *            the test), and stands in the same shape: a fresh
 *            worker with an empty controller list claiming
 *            the standing clients.
 *   NEW-T115 a sandbox-restricted top tab (opaque origin):
 *            a duplicate, a window.open child and a reopen
 *            each start with a clone of its session storage,
 *            while its local storage - namespaced to the one
 *            tab - reaches none of them and is never shared
 *            back.
 *   NEW-T116 session storage a page writes in its pagehide
 *            handler as its tab closes stands in the reopened
 *            tab, and nothing of it is left for the pooled
 *            element's next tab when the close is not undone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import {
  activeFrame,
  frameOf,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../../support/shell.mjs';
import { atUrl } from '../../support/proxy-behaviour.mjs';

const waitLoaded = (page) => page.waitForFunction(
  () => window.Yoroxy.shell.tabs.getActive().loadState === 'loaded',
  null, { timeout: 20000, polling: 100 });

describe('security: worker update and session lifecycle', () => {
  it('NEW-T114: a service-worker replacement leaves the standing shell able to navigate', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T114', page, async () => {
          await waitLoaded(page);
          const frame = await activeFrame(page);
          assert.equal(await frame.evaluate(() => document.title),
            'Page 2');

          /* The worker under the standing shell is replaced:
           * registering the same script under a changed script
           * URL installs a fresh worker - its controller list
           * empty - which skipWaiting + clients.claim puts in
           * charge and which broadcasts the revive, exactly as
           * an updated worker does. (The byte-changed update()
           * form cannot be driven here: Playwright routing
           * does not intercept the worker-script update fetch,
           * the script on disk is shared with parallel spec
           * files, and unregister + register of the identical
           * script reuses the standing worker's global scope,
           * controller list and all.) Done straight after the
           * first load, inside the controller's post-ready
           * revive guard window. */
          await page.evaluate(async () => {
            const registration =
              await navigator.serviceWorker.getRegistration('/');
            window.__t114OldWorker = registration.active;
            window.__t114Registration =
              await navigator.serviceWorker.register(
                '/sw.js?t114=1', { scope: '/' });
          });
          await page.waitForFunction(() => {
            const registration = window.__t114Registration;
            return !!(registration.active &&
              registration.active !== window.__t114OldWorker &&
              registration.active.state === 'activated');
          }, null, { timeout: 20000, polling: 100 });
          /* The revive broadcast reaches the controller host
           * 100ms after the new worker starts; give it its
           * moment, then the standing tab navigates through
           * the new worker, twice. */
          await page.waitForTimeout(500);
          await typeAddress(page, fixtureBase + '/p3');
          await atUrl(page, fixtureBase + '/p3');
          await waitLoaded(page);
          assert.equal(
            await (await activeFrame(page)).evaluate(
              () => document.title),
            'Page 3',
            'the standing tab navigates after the replacement');
          await typeAddress(page, fixtureBase + '/p2');
          await atUrl(page, fixtureBase + '/p2');
          await waitLoaded(page);
          assert.equal(
            await (await activeFrame(page)).evaluate(
              () => document.title),
            'Page 2',
            'and navigates again, not onto the sw-failed page');
        });
      });
  });

  it('NEW-T115: a restricted tab clones session storage to duplicate, child and reopen, never local', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page) => {
        await withFailureArtifacts('NEW-T115', page, async () => {
          await waitLoaded(page);
          const top = await activeFrame(page);
          /* A sandboxed frame without allow-same-origin opens a
           * pop-up: the new top tab inherits the restrictions
           * and stands sandbox-opaque. */
          await top.evaluate(() => {
            const el = document.createElement('iframe');
            el.id = 't115-embed';
            el.setAttribute('sandbox', 'allow-scripts allow-popups');
            el.src = '/p2';
            document.body.appendChild(el);
            try { void el.contentWindow; } catch { /* the touch */ }
          });
          const embed = top.childFrames().at(-1);
          assert.ok(embed, 'the sandboxed frame is there');
          await embed.waitForFunction(
            () => document.title === 'Page 2',
            null, { timeout: 15000, polling: 100 });
          await embed.evaluate(() => {
            const a = document.createElement('a');
            a.id = 't115-pop';
            a.href = '/p3';
            a.target = '_blank';
            a.textContent = 'pop';
            document.body.appendChild(a);
          });
          await embed.click('#t115-pop');
          await waitForTabCount(page, 2);
          await waitLoaded(page);
          const restrictedId = (await tabsInfo(page))
            .find((t) => t.active).id;
          const restrictions = await page.evaluate((id) =>
            window.Yoroxy.shell.tabs.find(id).sandboxRestrictions,
          restrictedId);
          assert.deepEqual(restrictions,
            [['allow-scripts', 'allow-popups']],
            'the pop-up tab stands restricted');
          const source = await activeFrame(page);
          const storageOf = async (frame) => frame.evaluate(() => ({
            session: sessionStorage.getItem('s1'),
            local: localStorage.getItem('l1'),
          }));
          await source.evaluate(() => {
            sessionStorage.setItem('s1', 'orig');
            localStorage.setItem('l1', 'orig-local');
          });

          /* A window.open child of the restricted tab. */
          await source.evaluate(() => {
            const b = document.createElement('button');
            b.id = 't115-open';
            b.textContent = 'open';
            b.addEventListener('click',
              () => window.open('/p3', '_blank'));
            document.body.appendChild(b);
          });
          await source.click('#t115-open');
          await waitForTabCount(page, 3);
          await waitLoaded(page);
          assert.deepEqual(await storageOf(await activeFrame(page)),
            { session: 'orig', local: null },
            'the window.open child clones session, not local');
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getActive().id);
          });
          await waitForTabCount(page, 2);
          await page.evaluate((id) =>
            window.Yoroxy.shell.tabs.activate(id), restrictedId);

          /* A duplicate. */
          await page.evaluate((id) =>
            window.Yoroxy.shell.tabs.duplicate(id), restrictedId);
          await waitForTabCount(page, 3);
          await waitLoaded(page);
          const dup = await activeFrame(page);
          assert.deepEqual(await storageOf(dup),
            { session: 'orig', local: null },
            'the duplicate clones session, not local');
          await dup.evaluate(() => {
            sessionStorage.setItem('s1', 'dup');
            localStorage.setItem('l1', 'dup-local');
          });
          assert.deepEqual(
            await storageOf(await frameOf(page, restrictedId)),
            { session: 'orig', local: 'orig-local' },
            'the source stands apart from the duplicate');

          /* Closing the duplicate and reopening it restores
           * its session clone, still without its local. */
          await page.locator('.tab.is-active .tab-close').click();
          await waitForTabCount(page, 2);
          await page.waitForSelector('#toasts .toast');
          await page.click('.toast-action');
          await waitForTabCount(page, 3);
          await waitLoaded(page);
          assert.deepEqual(await storageOf(await activeFrame(page)),
            { session: 'dup', local: null },
            'the reopen clones session, not local');
          assert.deepEqual(
            await storageOf(await frameOf(page, restrictedId)),
            { session: 'orig', local: 'orig-local' },
            'the source still stands apart after the reopen');
        });
      });
  });

  it('NEW-T116: pagehide session writes survive a close and reopen, and leak nowhere else', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T116', page, async () => {
          await waitLoaded(page);
          const frame = await activeFrame(page);
          await frame.evaluate(() => {
            sessionStorage.setItem('s1', 'before');
            addEventListener('pagehide', () => {
              sessionStorage.setItem('s1', 'pagehide');
              sessionStorage.setItem('s2', 'only-pagehide');
            });
          });
          /* A keeper tab, so the close is an ordinary one. */
          await typeAddress(page, fixtureBase + '/p3', { alt: true });
          await waitForTabCount(page, 2);
          await waitLoaded(page);
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.activate(tabs.getTabs()[0].id);
          });
          await page.locator('.tab .tab-close').first().click();
          await waitForTabCount(page, 1);
          await page.waitForSelector('#toasts .toast');
          await page.click('.toast-action');
          await waitForTabCount(page, 2);
          await waitLoaded(page);
          assert.deepEqual(
            await (await activeFrame(page)).evaluate(() => ({
              s1: sessionStorage.getItem('s1'),
              s2: sessionStorage.getItem('s2'),
            })),
            { s1: 'pagehide', s2: 'only-pagehide' },
            'the reopened tab holds the pagehide writes');

          /* Closing again without reopening leaves nothing for
           * a fresh tab on the pooled element, and no entry
           * stands in the shell session storage. */
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getActive().id);
          });
          await waitForTabCount(page, 1);
          await typeAddress(page, fixtureBase + '/p2', { alt: true });
          await waitForTabCount(page, 2);
          await waitLoaded(page);
          assert.deepEqual(
            await (await activeFrame(page)).evaluate(() => ({
              s1: sessionStorage.getItem('s1'),
              s2: sessionStorage.getItem('s2'),
            })),
            { s1: null, s2: null },
            'a fresh tab inherits no pagehide session');
          assert.deepEqual(
            await page.evaluate(() => Object.keys(sessionStorage)
              .filter((key) => /@s[12]$/.test(key))),
            [], 'no session entry stands after the close');
        });
      });
  });
});
