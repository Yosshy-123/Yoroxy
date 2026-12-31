/*
 * Keyboard access: roving-tabindex arrow-key navigation on the tab strip
 * (FR-TAB-14), and shell-wide shortcuts Alt+T/W/L/1-9 (FR-TAB-16).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  tabsInfo,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('tab keyboard navigation', () => {
  it('T-47: ArrowRight moves focus and selection forward on the horizontal strip', async () => {
    await withShellTest({ extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-47', page, async () => {
        const first = page.locator('.tab-hit').first();
        await first.focus();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        const tabs = await tabsInfo(page);
        assert.ok(tabs[2].active, 'the 3rd tab should be active');
        const focused = await page.ui.evaluate(() => document.activeElement.closest('.tab').getAttribute('data-id'));
        assert.equal(focused, tabs[2].id);
        assert.equal(await page.locator('.tab-hit').nth(2).getAttribute('aria-selected'), 'true');
      });
    });
  });

  it('T-48: ArrowDown/ArrowUp do the same job on the vertical strip', async () => {
    await withShellTest({ extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-48', page, async () => {
        await page.evaluate(() => window.Yoroxy.settings.setTabLayout('vertical'));
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });
        const first = page.locator('.tab-hit').first();
        await first.focus();
        await page.keyboard.press('ArrowDown');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[1].active);
        await page.keyboard.press('ArrowUp');
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].active);
      });
    });
  });

  it('T-49: Home/End jump to the first/last tab', async () => {
    await withShellTest({ extraTabs: 3 }, async (page) => {
      await withFailureArtifacts('T-49', page, async () => {
        const second = page.locator('.tab-hit').nth(1);
        await second.focus();
        await page.keyboard.press('End');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[3].active);
        await page.keyboard.press('Home');
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].active);
      });
    });
  });

  it('T-50: Enter/Space activates the focused tab', async () => {
    await withShellTest({ extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-50', page, async () => {
        const middle = page.locator('.tab-hit').nth(1);
        await middle.focus();
        await page.keyboard.press('Enter');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[1].active);
        // move focus elsewhere, then Space on the 3rd tab
        const third = page.locator('.tab-hit').nth(2);
        await third.focus();
        await page.keyboard.press(' ');
        tabs = await tabsInfo(page);
        assert.ok(tabs[2].active);
      });
    });
  });

  it('T-51: Alt+T / Alt+W / Alt+L chain — new tab, close it, focus the address bar', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-51', page, async () => {
        await page.click('#tabbar'); // chrome area outside the tab's iframe, so keydown reaches the shell
        await page.keyboard.press('Alt+t');
        assert.equal((await tabsInfo(page)).length, 2);
        await page.keyboard.press('Alt+w');
        assert.equal((await tabsInfo(page)).length, 1);
        await page.keyboard.press('Alt+l');
        assert.equal(await page.ui.evaluate(() => document.activeElement.id), 'address');
      });
    });
  });

  it('T-52: Alt+3 then Alt+9 select the 3rd tab, then the last tab', async () => {
    await withShellTest({ extraTabs: 4 }, async (page) => {
      await withFailureArtifacts('T-52', page, async () => {
        await page.click('#tabbar');
        await page.keyboard.press('Alt+3');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[2].active);
        await page.keyboard.press('Alt+9');
        tabs = await tabsInfo(page);
        assert.ok(tabs[4].active, 'Alt+9 should select the last tab regardless of count');
      });
    });
  });

  it('T-52b: shortcuts keep working after a tab switch from inside the page', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-52b', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#blank');
        await waitForTabCount(page, 2);
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');
        frame = await activeFrame(page);
        await frame.locator('h1').click();

        // Each switch is pressed with focus inside the page; the
        // next shortcut must still run instead of focus dropping
        // to the container document, where nothing hears it.
        await page.keyboard.press('Alt+PageUp');
        await waitForActiveTab(page, (t) => t.title === 'Target Home');
        await page.keyboard.press('Alt+PageDown');
        await waitForActiveTab(page, (t) => t.title === 'Page 2');
        await page.keyboard.press('Alt+1');
        await waitForActiveTab(page, (t) => t.title === 'Target Home');
        await page.keyboard.press('Alt+b');
        await waitForActiveTab(page, (t) => t.url === 'yoroxy://bookmarks');
        await page.keyboard.press('Alt+h');
        await waitForActiveTab(page, (t) => t.url === 'yoroxy://history');
        await page.keyboard.press('Alt+t');
        await waitForTabCount(page, 5);
        await waitForActiveTab(page, (t) => t.url === 'yoroxy://newtab');
      });
    });
  });

  it('T-52c: F5 is claimed while a menu owns the keyboard and on a held-key repeat', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page) => {
      await withFailureArtifacts('T-52c', page, async () => {
        const dispatchF5 = (frame, repeat) => frame.evaluate((repeat) => {
          const ev = new KeyboardEvent('keydown', {
            code: 'F5', key: 'F5', repeat, bubbles: true, cancelable: true
          });
          (document.activeElement || document.body).dispatchEvent(ev);
          return ev.defaultPrevented;
        }, repeat);
        // A held F5 does not repeat the reload, in the interface
        // or the container, and its repeat is claimed so the host
        // browser's own reload does not take the shell.
        assert.equal(await dispatchF5(page.ui, true), true, 'interface F5 repeat claimed');
        assert.equal(await dispatchF5(page.mainFrame(), true), true, 'container F5 repeat claimed');
        // With a menu open the reload does not run, and the chord
        // is still claimed the same way.
        await page.click('.tab.is-active', { button: 'right' });
        await page.ui.waitForFunction(
          () => !document.getElementById('ctxmenu').hidden, null, { polling: 100 });
        assert.equal(await dispatchF5(page.ui, false), true, 'interface F5 claimed under a menu');
        assert.equal(
          await page.ui.evaluate(() => !document.getElementById('ctxmenu').hidden),
          true, 'the menu stays open');
      });
    });
  });
});
