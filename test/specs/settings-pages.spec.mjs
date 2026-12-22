/*
 * The internal pages as a set: theme choice, the New Tab empty state,
 * destructive-action confirmations with a stacking undo, reset and
 * import undo, session restore saving at once and restoring, and the
 * error page's way out.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import {
  activeFrame,
  loadFixturePath,
  readStoredSettings,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

async function openSettings(page) {
  await page.click('#settings-btn');
  await waitForActiveTab(page, (t) => t.kind === 'internal' && !t.loading);
  return activeFrame(page);
}

async function openInternal(page, address) {
  await typeAddress(page, address);
  await waitForActiveTab(page, (t) => t.kind === 'internal' && !t.loading);
  return activeFrame(page);
}

describe('settings and internal pages', () => {
  it('PAGES-T1: theme choice applies to shell and pages; New Tab names the engine and the opt-ins', async () => {
    covers('PAGES-T1', ['FR-SET-10', 'FR-SAVED-PAGES']);
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T1', page, async () => {
        const newtab = await activeFrame(page);
        await newtab.waitForSelector('#engine-chip');
        assert.match(await newtab.textContent('#engine-chip'), /Search with Startpage/);
        assert.equal((await newtab.textContent('#saved')).trim(), '',
          'nothing saved and no opt-in explanation on the New Tab page');
        assert.equal(
          await newtab.evaluate(() => document.documentElement.getAttribute('data-theme')),
          'system',
        );

        const frame = await openSettings(page);
        await frame.click('input[name="theme"][value="dark"]');
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-theme') === 'dark',
          null,
          { timeout: 15000, polling: 100 },
        );
        assert.equal(
          await frame.evaluate(() => document.documentElement.getAttribute('data-theme')),
          'dark',
        );
        assert.equal((await readStoredSettings(page)).theme, 'dark');

        // Settings search understands a synonym and clears on hash jump.
        await frame.fill('#settings-search', 'dark');
        assert.equal(await frame.isVisible('#appearance'), true);
        assert.equal(await frame.isVisible('#shortcuts'), false);
        await frame.click('.toc a[href="#shortcuts"]');
        await frame.waitForFunction(
          () => document.getElementById('settings-search').value === '',
        );
        assert.equal(await frame.isVisible('#shortcuts'), true);
      });
    });
  });

  it('PAGES-T2: turning a feature off asks with a count and undo restores it; deletions stack', async () => {
    covers('PAGES-T2', ['FR-SAVED-PAGES']);
    await withShellTest(
      { injected: true, settingsOverrides: { features: { bookmarks: true } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('PAGES-T2', page, async () => {
          await page.evaluate((base) => {
            localStorage.setItem('yoroxy:bookmarks', JSON.stringify([
              { url: `${base}/a`, title: 'A page', at: 1 },
              { url: `${base}/b`, title: 'B page', at: 2 },
            ]));
          }, fixtureBase);
          const frame = await openInternal(page, 'yoroxy://bookmarks');
          await frame.waitForSelector('#bookmark-list .saved-row');
          assert.equal(await frame.locator('#bookmark-list .saved-row').count(), 2);

          // Two deletions stack; Ctrl+Z takes back the newest first.
          await frame.click('#bookmark-list .saved-row:first-child .btn-danger');
          await frame.click('#bookmark-list .saved-row:first-child .btn-danger');
          assert.match(await frame.textContent('#undo-text'), /earlier undo/);
          await frame.press('body', 'Control+z');
          await frame.waitForFunction(
            () => document.querySelectorAll('#bookmark-list .saved-row').length === 1,
          );
          await frame.click('#undo-btn');
          await frame.waitForFunction(
            () => document.querySelectorAll('#bookmark-list .saved-row').length === 2,
          );

          // Turning off asks, naming the count; cancelling keeps all.
          const settings = await openInternal(page, 'yoroxy://settings');
          await settings.click('#feature-bookmarks');
          await settings.waitForSelector('#confirm-dialog[open]');
          assert.match(await settings.textContent('#confirm-text'), /2 saved pages/);
          await settings.click('#confirm-dialog button[value="cancel"]');
          assert.equal(await settings.isChecked('#feature-bookmarks'), true);

          await settings.click('#feature-bookmarks');
          await settings.waitForSelector('#confirm-dialog[open]');
          await settings.click('#confirm-dialog button[value="confirm"]');
          await settings.waitForFunction(
            () => !document.getElementById('feature-bookmarks').checked,
          );
          assert.equal(
            await page.evaluate(() => localStorage.getItem('yoroxy:bookmarks')),
            null,
          );
          await settings.click('#undo-btn');
          await settings.waitForFunction(
            () => document.getElementById('feature-bookmarks').checked,
          );
          const bookmarks = await openInternal(page, 'yoroxy://bookmarks');
          await bookmarks.waitForFunction(
            () => document.querySelectorAll('#bookmark-list .saved-row').length === 2,
          );
        });
      },
    );
  });

  it('PAGES-T3: reset and import ask first and can be undone; a bad import is refused', async () => {
    covers('PAGES-T3', ['FR-SET-30']);
    await withShellTest(
      { injected: true, settingsOverrides: { theme: 'dark' } },
      async (page) => {
        await withFailureArtifacts('PAGES-T3', page, async () => {
          const frame = await openSettings(page);
          await frame.click('#reset-btn');
          await frame.waitForSelector('#confirm-dialog[open]');
          assert.match(await frame.textContent('#confirm-text'), /custom search engines/);
          await frame.click('#confirm-dialog button[value="confirm"]');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="system"]').checked,
          );
          await frame.click('#undo-btn');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="dark"]').checked,
          );

          await frame.setInputFiles('#import-file', {
            name: 'bad.json',
            mimeType: 'application/json',
            buffer: Buffer.from('{"format":"nope"}'),
          });
          await frame.waitForFunction(
            () => /Import refused/.test(document.getElementById('export-status').textContent),
          );

          const good = JSON.stringify({
            format: 'yoroxy-export',
            version: 1,
            settings: {
              theme: 'light',
              features: { bookmarks: true },
              search: { defaultEngineId: 'ddg', customEngines: [] },
              permissions: [],
            },
            bookmarks: [{ url: 'https://example.com/', title: 'Example', at: 1 }],
            closedTabs: [],
            session: null,
          });
          await frame.setInputFiles('#import-file', {
            name: 'good.json',
            mimeType: 'application/json',
            buffer: Buffer.from(good),
          });
          await frame.waitForSelector('#confirm-dialog[open]');
          assert.match(await frame.textContent('#confirm-text'), /1 bookmark/);
          await frame.click('#confirm-dialog button[value="confirm"]');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="light"]').checked,
          );
          assert.equal((await readStoredSettings(page)).search.defaultEngineId, 'ddg');
          await frame.click('#undo-btn');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="dark"]').checked,
          );
        });
      },
    );
  });

  it('PAGES-T4: session restore saves at once when turned on and restores in new tabs', async () => {
    covers('PAGES-T4', ['FR-SAVED-PAGES']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T4', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await openSettings(page);
        await frame.click('#feature-session-restore');
        await page.waitForFunction(
          () => {
            const raw = localStorage.getItem('yoroxy:session');
            return raw && JSON.parse(raw).tabs.length === 1;
          },
          null,
          { timeout: 15000, polling: 100 },
        );
        const history = await openInternal(page, 'yoroxy://history');
        await history.waitForFunction(
          () => /Restore all 1 tab/.test(document.getElementById('session-restore').textContent),
        );
        const before = (await tabsInfo(page)).length;
        await history.click('#session-restore');
        await waitForTabCount(page, before + 1);
      });
    });
  });

  it('PAGES-T5: the error page names the destination and offers a way out', async () => {
    covers('PAGES-T5', ['FR-URL-UNKNOWN-INTERNAL']);
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T5', page, async () => {
        await typeAddress(page, 'yoroxy://nope');
        await waitForActiveTab(page, (t) => t.kind === 'internal' && !t.loading);
        let frame = await activeFrame(page);
        await frame.waitForSelector('#destination-box:not([hidden])');
        assert.match(await frame.textContent('#code'), /Page not found/);
        assert.match(await frame.textContent('#destination'), /yoroxy:\/\/nope/);
        assert.equal(await frame.isVisible('#search-form'), true);
        assert.equal(await frame.isVisible('#home-link'), true);
        assert.equal(await frame.isVisible('#prefs-link'), true);

        await typeAddress(page, 'foo://example.com/');
        await waitForActiveTab(page, (t) => t.kind === 'internal' && !t.loading);
        frame = await activeFrame(page);
        await frame.waitForFunction(
          () => /Unsupported address/.test(document.getElementById('code').textContent),
        );
        assert.match(await frame.textContent('#detail'), /foo:/);
      });
    });
  });
});
