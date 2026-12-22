/*
 * Shell interface behaviour: menu toggling and contents, the
 * address combobox, the site panel, bookmark undo, the drawer,
 * and shortcut layering (FR-BROWSER-CHROME, FR-TAB-14, FR-TAB-16).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import {
  loadFixturePath,
  tabsInfo,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('shell interface', () => {
  it('SHELL-UI-01: Alt+Arrow on a tab moves the tab, not history', async () => {
    covers('SHELL-UI-01', ['FR-TAB-14', 'FR-TAB-16']);
    await withShellTest({ extraTabs: 1 }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SHELL-UI-01', page, async () => {
        await page.keyboard.press('Alt+1');
        await loadFixturePath(page, fixtureBase, '/');
        const before = await tabsInfo(page);
        assert.equal(before[0].title, 'Target Home');
        await page.locator('.tab-hit').first().focus();
        await page.keyboard.press('Alt+ArrowRight');
        const after = await tabsInfo(page);
        assert.equal(after[1].title, 'Target Home', 'the tab moved right');
        assert.equal(after[1].url, fixtureBase + '/',
          'history did not step');
        assert.equal(
          await page.locator('.tab-hit').nth(1).getAttribute('aria-posinset'),
          '2');
        assert.equal(
          await page.locator('.tab-hit').nth(1).getAttribute('aria-setsize'),
          '2');
      });
    });
  });

  it('SHELL-UI-02: the main menu toggles and carries the page actions', async () => {
    covers('SHELL-UI-02', ['FR-BROWSER-CHROME']);
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SHELL-UI-02', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const menuText = await page.textContent('#ctxmenu');
        for (const label of ['New tab', 'Bookmark this page', 'History',
          'Bookmarks', 'Downloads', 'Settings']) {
          assert.match(menuText, new RegExp(label), label);
        }
        const reopen = page.getByRole('menuitem', { name: /Reopen closed tab/ });
        assert.equal(await reopen.isDisabled(), true,
          'nothing to reopen yet');
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu[hidden]', { state: 'attached' });
        assert.equal(await page.getAttribute('#menu-btn', 'aria-expanded'),
          'false');

        await page.click('#new-tab-btn');
        await waitForTabCount(page, 2);
        await page.keyboard.press('Alt+w');
        await waitForTabCount(page, 1);
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        assert.match(await page.textContent('#ctxmenu'),
          /Reopen closed tab \(1 available\)/);
        await page.keyboard.press('Escape');
      });
    });
  });

  it('SHELL-UI-03: address suggestions are a combobox cycling through the typed text', async () => {
    covers('SHELL-UI-03', ['FR-BROWSER-CHROME', 'FR-SAVED-PAGES']);
    await withShellTest(
      { settingsOverrides: { features: { bookmarks: true } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SHELL-UI-03', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'true');
          assert.equal(await page.getAttribute('#address', 'role'), 'combobox');
          await page.click('#address');
          await page.fill('#address', 'Target');
          await page.waitForSelector('#suggestions:not([hidden]) .suggestion');
          assert.equal(await page.getAttribute('#address', 'aria-expanded'),
            'true');
          assert.match(await page.textContent('#suggestions'), /Bookmark/);
          await page.press('#address', 'ArrowDown');
          assert.equal(
            await page.getAttribute('#address', 'aria-activedescendant'),
            'suggestion-0');
          const count = await page.locator('#suggestions .suggestion').count();
          for (let i = 0; i < count; i++) {
            await page.press('#address', 'ArrowDown');
          }
          assert.equal(
            await page.getAttribute('#address', 'aria-activedescendant'),
            null, 'the cycle returns to the typed text');
          assert.equal(await page.isVisible('#address-draft'), true,
            'the draft state is visible');
          await page.locator('#suggestions .suggestion', { hasText: 'Bookmark' }).first().click();
          await waitForActiveTab(page,
            (t) => t.title === 'Target Home' && !t.loading);
        });
      });
  });

  it('SHELL-UI-04: the site panel warns in text, returns focus, and closes on a tab switch', async () => {
    covers('SHELL-UI-04', ['FR-BROWSER-CHROME']);
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SHELL-UI-04', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        assert.equal(await page.isVisible('#site-warning'), true);
        assert.match(await page.textContent('#site-warning'), /Not secure/);
        await page.click('#site-btn');
        await page.waitForSelector('#site-panel:not([hidden])');
        assert.match(await page.textContent('#site-panel'), /Bookmark/);
        await page.getByLabel('Close site information').click();
        assert.equal(
          await page.ui.evaluate(() => document.activeElement.id),
          'site-btn', 'focus returns to the site button');
        await page.click('#site-btn');
        await page.waitForSelector('#site-panel:not([hidden])');
        await page.keyboard.press('Alt+t');
        await waitForTabCount(page, 2);
        await page.ui.waitForFunction(
          () => document.getElementById('site-panel').hidden);
      });
    });
  });

  it('SHELL-UI-05: Alt+Shift+B bookmarks and removes, Alt+Z undoes the removal', async () => {
    covers('SHELL-UI-05', ['FR-TAB-16', 'FR-SAVED-PAGES']);
    await withShellTest(
      { settingsOverrides: { features: { bookmarks: true } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SHELL-UI-05', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#tabbar');
          await page.keyboard.press('Alt+Shift+b');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'true');
          assert.equal(await page.getAttribute('#bookmark-btn', 'aria-label'),
            'Remove bookmark');
          await page.keyboard.press('Alt+Shift+b');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'false');
          assert.match(await page.textContent('#toasts'),
            /Bookmark removed/);
          await page.keyboard.press('Alt+z');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'true');
        });
      });
  });

  it('SHELL-UI-06: drawer arrows move focus only, Enter chooses', async () => {
    covers('SHELL-UI-06', ['FR-TAB-14']);
    await withShellTest({
      contextOptions: { viewport: { width: 500, height: 800 } },
      settingsOverrides: { tabLayout: 'vertical' },
    }, async (page) => {
      await withFailureArtifacts('SHELL-UI-06', page, async () => {
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-tab-layout') ===
            'vertical');
        await page.keyboard.press('Alt+t');
        await page.keyboard.press('Alt+t');
        await waitForTabCount(page, 3);
        const before = await tabsInfo(page);
        assert.ok(before[2].active);
        await page.click('#tabs-btn');
        await page.ui.waitForFunction(
          () => document.documentElement.hasAttribute('data-drawer-open'));
        await page.keyboard.press('ArrowUp');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[2].active, 'arrowing in the drawer does not activate');
        await page.keyboard.press('Enter');
        await page.ui.waitForFunction(
          () => !document.documentElement.hasAttribute('data-drawer-open'));
        tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'Enter activates the focused tab');
      });
    });
  });

  it('SHELL-UI-07: Back with nowhere to step still opens the history list', async () => {
    covers('SHELL-UI-07', ['FR-BROWSER-CHROME']);
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('SHELL-UI-07', page, async () => {
        assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'),
          'true');
        await page.click('#back-btn', { force: true });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        assert.match(await page.textContent('#ctxmenu'),
          /Show full history/);
        await page.click('#back-btn', { force: true });
        await page.ui.waitForFunction(
          () => document.getElementById('ctxmenu').hidden);
        assert.equal(await page.getAttribute('#back-btn', 'aria-expanded'),
          'false');
      });
    });
  });
});
