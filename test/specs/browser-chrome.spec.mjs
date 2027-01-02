/*
 * Browser-chrome behaviour: the main menu and tab list, strip
 * gestures, dropped text, the Back history list, reopening closed
 * tabs, the bookmark star's state, settings search, the error
 * page's Back button, and the wider shortcut set in the interface
 * and inside internal pages (FR-BROWSER-CHROME, FR-TAB-16).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('browser chrome', () => {
  it('T-83: Alt+PageDown/PageUp cycle tabs; Alt+Shift+T reopens a closed tab', async () => {
    await withShellTest({ extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-83', page, async () => {
        await page.click('#tabbar');
        await page.keyboard.press('Alt+PageDown');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[0].active, 'PageDown wraps from the last tab to the first');
        await page.keyboard.press('Alt+PageUp');
        tabs = await tabsInfo(page);
        assert.ok(tabs[2].active, 'PageUp wraps back to the last tab');

        await page.keyboard.press('Alt+w');
        await waitForTabCount(page, 2);
        await page.keyboard.press('Alt+Shift+t');
        await waitForTabCount(page, 3);
        tabs = await tabsInfo(page);
        assert.ok(tabs[2].active, 'the reopened tab is active');
      });
    });
  });

  it('T-84: shortcuts work with focus inside an internal page', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-84', page, async () => {
        await page.click('#settings-btn');
        await waitForActiveTab(page, (t) => t.title === 'Settings' && t.loadState !== 'loading');
        const frame = await activeFrame(page);
        await frame.click('#settings-search');
        await frame.press('#settings-search', 'Alt+t');
        await waitForTabCount(page, 3);
        // Focus is in the address bar of the new tab; go back to the
        // Settings tab and close it from inside its own page.
        await page.keyboard.press('Alt+2');
        await waitForActiveTab(page, (t) => t.title === 'Settings');
        const settingsFrame = await activeFrame(page);
        await settingsFrame.click('#settings-search');
        await settingsFrame.press('#settings-search', 'Alt+w');
        await waitForTabCount(page, 2);
      });
    });
  });

  it('T-85: the main menu and the tab list reach their targets', async () => {
    await withShellTest({ extraTabs: 1 }, async (page) => {
      await withFailureArtifacts('T-85', page, async () => {
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const menuText = await page.textContent('#ctxmenu');
        assert.match(menuText, /Reopen closed tab/);
        assert.match(menuText, /Keyboard shortcuts/);
        await page.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
        await waitForActiveTab(page, (t) => t.title === 'Keyboard shortcuts - Settings' && t.loadState !== 'loading');
        const frame = await activeFrame(page);
        assert.ok(await frame.isVisible('#shortcuts'), 'the shortcuts section shows');

        await page.click('#tabs-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const items = page.locator('#ctxmenu button');
        assert.equal(await items.first().getAttribute('aria-checked'), 'false');
        await items.first().click();
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs()[0].id ===
            window.Yoroxy.shell.tabs.getActive().id, null, { polling: 100 },
        );
        const tabs = await tabsInfo(page);
        assert.ok(tabs[0].active, 'choosing a tab in the list activates it');
      });
    });
  });

  it('T-86: double-clicking the empty strip opens a tab; dropped text opens too', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-86', page, async () => {
        const box = await page.locator('#tabbar').boundingBox();
        await page.mouse.dblclick(box.x + box.width - 8, box.y + box.height / 2);
        await waitForTabCount(page, 2);

        await page.ui.evaluate((url) => {
          const transfer = new DataTransfer();
          transfer.setData('text/plain', url);
          const list = document.getElementById('tablist');
          list.dispatchEvent(new DragEvent('dragover', {
            bubbles: true, cancelable: true, dataTransfer: transfer,
          }));
          list.dispatchEvent(new DragEvent('drop', {
            bubbles: true, cancelable: true, dataTransfer: transfer,
          }));
        }, fixtureBase + '/');
        await waitForTabCount(page, 3);
        await waitForActiveTab(page, (t) => t.kind === 'web' && t.loadState !== 'loading');
        assert.equal((await tabsInfo(page))[2].url, fixtureBase + '/');
      });
    });
  });

  it('T-87: right-clicking Back lists history and jumps to an entry', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-87', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.click('#self');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');

        await page.click('#back-btn', { button: 'right' });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const menuText = await page.textContent('#ctxmenu');
        assert.match(menuText, /Show full history/);
        const items = page.locator('#ctxmenu button');
        // Current entry first (checked, disabled), then the page before.
        assert.equal(await items.first().getAttribute('aria-checked'), 'true');
        await items.nth(1).click();
        await waitForActiveTab(page, (t) => t.title === 'Target Home' && t.loadState !== 'loading');
      });
    });
  });

  it('T-88: Ctrl+Enter completes a word to www.word.com', async () => {
    await withShellTest({ blockExternalNetwork: true }, async (page) => {
      await withFailureArtifacts('T-88', page, async () => {
        await page.click('#address');
        await page.fill('#address', 'example');
        await page.press('#address', 'Control+Enter');
        await waitForActiveTab(
          page,
          (t) => t.url === 'https://www.example.com/',
          { timeout: 15000 },
        );
      });
    });
  });

  it('T-89: the bookmark star fills while the page is bookmarked', async () => {
    await withShellTest(
      {},
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('T-89', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          assert.equal(await page.getAttribute('#bookmark-btn', 'aria-pressed'), 'false');
          await page.click('#bookmark-btn');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn').getAttribute('aria-pressed') === 'true', null, { polling: 100 },
          );
          assert.equal(await page.getAttribute('#bookmark-btn', 'aria-label'), 'Edit bookmark');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          // The bubble says what the star just did, as a
          // browser's does, and its folder-name field stands
          // hidden until New folder asks for a name.
          assert.equal(await page.ui.evaluate(() =>
            document.getElementById('bookmark-popup-title')
              .textContent), 'Bookmark added');
          assert.equal(await page.isVisible(
            '#bookmark-popup-folder-name-field'), false,
          'no empty folder-name field stands in the popup');
          // Tab cycles the popup's own controls instead of
          // walking away from a popup that stands open;
          // Done, Remove, or Escape is the way out.
          await page.focus('#bookmark-popup-done');
          await page.keyboard.press('Tab');
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.id), 'bookmark-popup-name',
          'Tab past the last control returns to the first');
          await page.keyboard.press('Shift+Tab');
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.id), 'bookmark-popup-done',
          'Shift+Tab before the first control goes to the last');
          assert.equal(await page.ui.evaluate(() =>
            document.getElementById('bookmark-popup').hidden),
          false, 'the popup stands while Tab cycles it');
          await page.click('#bookmark-popup-done');
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          assert.equal(await page.ui.evaluate(() =>
            document.getElementById('bookmark-popup-title')
              .textContent), 'Edit bookmark');
          await page.click('#bookmark-popup-remove');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn').getAttribute('aria-pressed') === 'false', null, { polling: 100 },
          );
        });
      },
    );
  });

  it('T-90: settings search filters sections; the error page goes back', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-90', page, async () => {
        await page.click('#settings-btn');
        await waitForActiveTab(page, (t) => t.title === 'Settings' && t.loadState !== 'loading');
        const frame = await activeFrame(page);
        await frame.fill('#settings-search', 'keyboard');
        assert.ok(await frame.isVisible('#shortcuts'));
        assert.ok(await frame.isHidden('#appearance'));
        await frame.fill('#settings-search', 'zzz-no-match');
        assert.ok(await frame.isVisible('#settings-no-results'));
        await frame.fill('#settings-search', '');
        assert.ok(await frame.isVisible('#appearance'));

        await typeAddress(page, 'mailto:someone@example.com');
        await waitForActiveTab(page, (t) => t.title === 'Error' && t.loadState !== 'loading');
        const errorFrame = await activeFrame(page);
        await errorFrame.click('#back');
        await waitForActiveTab(page, (t) => t.title === 'Settings' && t.loadState !== 'loading');
      });
    });
  });
});
