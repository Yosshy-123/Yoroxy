/*
 * Shell interface behaviour: menu toggling and contents, the
 * address combobox, the site panel, bookmark undo, the drawer,
 * and shortcut layering (FR-BROWSER-CHROME, FR-TAB-14, FR-TAB-16).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('shell interface', () => {
  it('SHELL-UI-01: Alt+Arrow on a tab moves the tab, not history', async () => {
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
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SHELL-UI-02', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const menuText = await page.textContent('#ctxmenu');
        for (const label of ['Home', 'Duplicate tab', 'Close tab',
          'Bookmark this page', 'Share link', 'Site settings and data']) {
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
    await withShellTest(
      {},
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SHELL-UI-03', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'true', null, { polling: 100 });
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
          assert.equal(await page.isVisible('#address-clear'), true,
            'the draft clear button is visible');
          await page.locator('#suggestions .suggestion').first().click();
          await waitForActiveTab(page,
            (t) => t.title === 'Target Home' && t.loadState !== 'loading');
        });
      });
  });

  it('SHELL-UI-04: the site panel warns in text, returns focus, and closes on a tab switch', async () => {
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
          () => document.getElementById('site-panel').hidden, null, { polling: 100 });
      });
    });
  });

  it('SHELL-UI-05: Alt+Shift+B bookmarks into the popup, whose Remove undoes', async () => {
    await withShellTest(
      {},
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SHELL-UI-05', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#tabbar');
          await page.keyboard.press('Alt+Shift+b');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'true', null, { polling: 100 });
          assert.equal(await page.getAttribute('#bookmark-btn', 'aria-label'),
            'Edit bookmark');
          assert.equal(await page.textContent('#toasts'), '',
            'adding a bookmark shows no toast');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          await page.click('#bookmark-popup-done');
          // Pressing it again edits the standing bookmark in
          // the popup; removal is the popup's Remove.
          await page.keyboard.press('Alt+Shift+b');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          assert.equal(await page.getAttribute(
            '#bookmark-btn', 'aria-pressed'), 'true');
          await page.click('#bookmark-popup-remove');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'false', null, { polling: 100 });
          // A removal can lose a custom title and the place, so
          // it offers the same Undo as a bar deletion.
          assert.match(await page.textContent('#toasts'),
            /Bookmark deleted\./, 'removing names itself');
          assert.match(await page.textContent('#toasts'), /Undo/,
            'removing offers an undo');
          await page.keyboard.press('Alt+Shift+b');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-btn')
              .getAttribute('aria-pressed') === 'true', null, { polling: 100 });
        });
      });
  });

  it('SHELL-UI-06: drawer arrows move focus only, Enter chooses', async () => {
    await withShellTest({
      contextOptions: { viewport: { width: 500, height: 800 } },
      settingsOverrides: { tabLayout: 'vertical' },
    }, async (page) => {
      await withFailureArtifacts('SHELL-UI-06', page, async () => {
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-tab-layout') ===
            'vertical', null, { polling: 100 });
        await page.keyboard.press('Alt+t');
        await page.keyboard.press('Alt+t');
        await waitForTabCount(page, 3);
        const before = await tabsInfo(page);
        assert.ok(before[2].active);
        await page.click('#tabs-btn');
        await page.ui.waitForFunction(
          () => document.documentElement.hasAttribute('data-drawer-open'), null, { polling: 100 });
        await page.keyboard.press('ArrowUp');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[2].active, 'arrowing in the drawer does not activate');
        await page.keyboard.press('Enter');
        await page.ui.waitForFunction(
          () => !document.documentElement.hasAttribute('data-drawer-open'), null, { polling: 100 });
        tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'Enter activates the focused tab');
      });
    });
  });

  it('SHELL-UI-07: Back with nowhere to step still opens the history list', async () => {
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
          () => document.getElementById('ctxmenu').hidden, null, { polling: 100 });
        assert.equal(await page.getAttribute('#back-btn', 'aria-expanded'),
          'false');
      });
    });
  });

  it('SHELL-UI-08: tab-list type-ahead reaches a title containing a space', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('SHELL-UI-08', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#blank');
        await waitForTabCount(page, 2);
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');
        await page.click('.tab:nth-child(1)');
        await page.click('#tabs-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        // Shift beside a navigation key is not menu movement,
        // as in a bookmark folder panel; the plain key moves.
        const menuFocus = () => page.ui.evaluate(() =>
          document.activeElement.textContent);
        const menuStart = await menuFocus();
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Shift+End');
        assert.equal(await menuFocus(), menuStart,
          'Shift+ArrowDown and Shift+End leave the menu focus');
        await page.keyboard.press('ArrowDown');
        assert.notEqual(await menuFocus(), menuStart,
          'plain ArrowDown moves the menu focus');
        await page.keyboard.type('Page 2');
        assert.ok(
          (await page.ui.evaluate(() => document.activeElement.textContent))
            .startsWith('Page 2'),
          'the space joins the type-ahead instead of activating an item');
        assert.equal(
          await page.ui.evaluate(() => document.getElementById('ctxmenu').hidden),
          false, 'the menu stays open');
        await page.keyboard.press('Enter');
        await waitForActiveTab(page, (t) => t.title === 'Page 2');
      });
    });
  });

  it('SHELL-UI-09: Alt+Plus zooms the interface, from a proxied page too, and shortcuts survive dropped focus', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page) => {
      await withFailureArtifacts('SHELL-UI-09', page, async () => {
        const rootSize = () => page.ui.evaluate(
          () => document.documentElement.style.fontSize);
        // Focus inside the proxied page: the patch forwards
        // the interface chord as it does the page-zoom chord.
        const frame = await activeFrame(page);
        await frame.locator('body').click();
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '110%',
          null, { polling: 100 });
        await page.keyboard.press('Alt+Minus');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '100%',
          null, { polling: 100 });
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '110%',
          null, { polling: 100 });
        await page.click('#address');
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '125%',
          null, { polling: 100 });
        assert.equal(
          await page.ui.evaluate(
            () => document.getElementById('zoom-status').textContent),
          'Interface zoom 125%');
        // The page zoom is untouched by the interface chord.
        assert.equal((await tabsInfo(page))[0].zoom, 100);
        // The chord also runs while a menu is open, enlarging it.
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '150%',
          null, { polling: 100 });
        assert.equal(
          await page.ui.evaluate(
            () => document.getElementById('ctxmenu').hidden),
          false, 'the menu stays open');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Alt+0');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '100%',
          null, { polling: 100 });
        assert.equal(await rootSize(), '100%');
        // Focus dropped to the container document: Alt+L still
        // reaches the address bar instead of dying there.
        await page.evaluate(() => {
          if (document.activeElement) document.activeElement.blur();
        });
        await page.keyboard.press('Alt+L');
        await page.ui.waitForFunction(
          () => document.activeElement.id === 'address',
          null, { polling: 100 });
      });
    });
  });

  it('SHELL-UI-10: forced colors fades disabled menu items and placeholders', async () => {
    await withShellTest(
      { contextOptions: { forcedColors: 'active', colorScheme: 'dark' } },
      async (page) => {
        await withFailureArtifacts('SHELL-UI-10', page, async () => {
          await page.click('#menu-btn');
          await page.waitForSelector('#ctxmenu:not([hidden])');
          const seen = await page.ui.evaluate(() => {
            const reference = document.createElement('div');
            reference.style.color = 'GrayText';
            document.body.appendChild(reference);
            const grayText = getComputedStyle(reference).color;
            reference.remove();
            const disabled = document.querySelector(
              '#ctxmenu button:disabled');
            const enabled = document.querySelector(
              '#ctxmenu button:not(:disabled)');
            const address = document.querySelector('.address');
            const back = document.getElementById('back-btn');
            return {
              grayText,
              disabledColor: getComputedStyle(disabled).color,
              disabledOpacity: getComputedStyle(disabled).opacity,
              enabledOpacity: getComputedStyle(enabled).opacity,
              placeholderColor:
                getComputedStyle(address, '::placeholder').color,
              placeholderOpacity:
                getComputedStyle(address, '::placeholder').opacity,
              backColor: getComputedStyle(back).color,
              backOpacity: getComputedStyle(back).opacity,
            };
          });
          // Disabled and placeholder text take the system disabled
          // colour, faded so neither stands out over the enabled
          // items and entered text beside them; Back, with nowhere
          // to step, is already faded further.
          assert.equal(seen.disabledColor, seen.grayText);
          assert.equal(seen.disabledOpacity, '0.6');
          assert.equal(seen.enabledOpacity, '1');
          assert.equal(seen.placeholderColor, seen.grayText);
          assert.equal(seen.placeholderOpacity, '0.6');
          assert.equal(seen.backColor, seen.grayText);
          assert.equal(seen.backOpacity, '0.35');
        });
      },
    );
  });
});
