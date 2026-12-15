/*
 * The opt-in saved pages and the address-bar signals around them:
 *
 *   SAVED-T1 bookmarks and closed-tab suggestions appear only with
 *            the feature on, and turning it off deletes the list.
 *   SAVED-T2 closing a tab offers Undo, which restores the tab.
 *   SAVED-T3 an http page reads as not secure, and a fragment in
 *            the address is marked readable in the proxied address.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('saved pages and address signals', () => {
  it('SAVED-T1: bookmarks suggest only while the feature is on', async () => {
    covers('SAVED-T1', ['FR-SAVED-PAGES']);
    await withShellTest(
      { injected: true, settingsOverrides: { features: { bookmarks: true } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T1', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await page.waitForSelector('#toasts .toast');
          assert.match(await page.textContent('#toasts'), /Bookmarked/);

          const stored = await page.evaluate(
            () => JSON.parse(localStorage.getItem('yoroxy:bookmarks') || '[]'),
          );
          assert.equal(stored.length, 1, 'the bookmark is stored');

          // Typing part of the host suggests the bookmark, named as
          // one, and choosing it navigates.
          await page.click('#address');
          await page.fill('#address', '127.0.0.1');
          await page.waitForSelector('#suggestions .suggestion');
          const suggestion = await page.textContent('#suggestions');
          assert.match(suggestion, /Bookmark/);
          await page.press('#address', 'ArrowDown');
          await page.press('#address', 'Enter');
          await page.waitForFunction(
            () => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && tab.kind === 'web' && !tab.loading;
            },
            null,
            { timeout: 15000, polling: 100 },
          );
        });
      },
    );

    // With the feature off (the default), the star stores nothing.
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T1-off', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#bookmark-btn');
        await page.waitForSelector('#toasts .toast');
        assert.match(await page.textContent('#toasts'), /Bookmarks are off/);
        const stored = await page.evaluate(() => localStorage.getItem('yoroxy:bookmarks'));
        assert.equal(stored, null, 'nothing is stored while off');
      });
    });
  });

  it('SAVED-T2: closing a tab offers Undo, which restores it', async () => {
    covers('SAVED-T2', ['FR-SAVED-PAGES']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 2);
        const before = await tabsInfo(page);
        const fixtureTab = before.find((t) => t.kind === 'web');
        assert.ok(fixtureTab, 'the fixture tab exists');

        await page.locator('.tab').first().click();
        await page.locator('.tab .tab-close').first().click();
        await waitForTabCount(page, 1);
        await page.waitForSelector('#toasts .toast');
        assert.match(await page.textContent('#toasts'), /1 tab closed\. Undo restores it\./);
        await page.click('.toast-action');
        await waitForTabCount(page, 2);
        const after = await tabsInfo(page);
        assert.ok(
          after.some((t) => t.kind === 'web' && t.url === fixtureTab.url),
          'the closed tab is back at its address',
        );
      });
    });
  });

  it('SAVED-T3: http reads as not secure and a fragment is marked readable', async () => {
    covers('SAVED-T3', ['FR-SAVED-PAGES']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T3', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const site = await page.ui.evaluate(() => {
          const btn = document.getElementById('site-btn');
          return { label: btn.getAttribute('aria-label'), cls: btn.className };
        });
        assert.match(site.label, /not secure/, 'the http site button says so');
        assert.match(site.cls, /is-http/);

        await typeAddress(page, `${fixtureBase}/#section`);
        await page.ui.waitForFunction(
          () => document.getElementById('site-btn').classList.contains('has-fragment'),
          null,
          { timeout: 15000, polling: 100 },
        );
        const frame = await activeFrame(page);
        assert.ok(frame, 'the tab is still there');
        const label = await page.ui.evaluate(
          () => document.getElementById('site-btn').getAttribute('aria-label'),
        );
        assert.match(label, /after # is readable/, 'the fragment is named on the site button');
        const toasts = await page.textContent('#toasts');
        assert.match(toasts, /after # is readable/, 'the fragment notice is shown');
      });
    });
  });
});
