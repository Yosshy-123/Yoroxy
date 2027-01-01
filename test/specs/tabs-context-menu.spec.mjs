/*
 * Right-click context menu on a tab: Reload / Duplicate / Close other tabs /
 * Close tabs to the right (or below, in vertical layout) (FR-TAB-13).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  contextMenuOpen,
  dispatchPointer,
  tabsInfo,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';

async function openMenuOn(page, nth) {
  const tab = page.locator(`.tab:nth-child(${nth})`);
  const box = await tab.boundingBox();
  await tab.click({ button: 'right' });
  return box;
}

describe('tab context menu', () => {
  it('T-43: Reload reloads only the clicked tab', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 3 }, async (page) => {
      await withFailureArtifacts('T-43', page, async () => {
        const tabs = await tabsInfo(page);
        const aId = tabs[0].id;
        const aFrame = await page.mainFrame().$(`iframe[data-tab-id="${aId}"]`).then((h) => h.contentFrame());
        await aFrame.evaluate(() => { window.__marker = 'before-reload'; });

        await openMenuOn(page, 1);
        await page.click('#ctxmenu button:has-text("Reload")');
        // Wait on the marker itself: loading is already false before the
        // reload starts, so it cannot tell the two documents apart. The
        // tab is in the background, so poll on a timer: its frame may
        // not be painting.
        await aFrame.waitForFunction(() => window.__marker === undefined, null, {
          timeout: 15000,
          polling: 100,
        });
        const aFrameAfter = await page.mainFrame().$(`iframe[data-tab-id="${aId}"]`).then((h) => h.contentFrame());
        assert.equal(await aFrameAfter.evaluate(() => window.__marker), undefined);
      });
    });
  });

  it('T-44: Duplicate opens a copy of the same URL, active, next to the source tab', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 3 }, async (page) => {
      await withFailureArtifacts('T-44', page, async () => {
        const before = await tabsInfo(page);
        await openMenuOn(page, 1); // the /p2 tab
        await page.click('#ctxmenu button:has-text("Duplicate")');
        await waitForTabCount(page, before.length + 1);
        const after = await tabsInfo(page);
        assert.equal(after[1].url, before[0].url);
        assert.ok(after[1].active);
      });
    });
  });

  it('T-45: Close other tabs leaves only the clicked tab', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 3 }, async (page) => {
      await withFailureArtifacts('T-45', page, async () => {
        const before = await tabsInfo(page);
        const targetId = before[2].id; // the 3rd tab (C)
        await openMenuOn(page, 3);
        await page.click('#ctxmenu button:has-text("Close other tabs")');
        await waitForTabCount(page, 1);
        const after = await tabsInfo(page);
        assert.equal(after[0].id, targetId);
        assert.ok(after[0].active);
      });
    });
  });

  it('T-46: Close tabs to the right is disabled on the last tab, and closes only the right side otherwise', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 3 }, async (page) => {
      await withFailureArtifacts('T-46', page, async () => {
        // On the rightmost tab (D), the action must be disabled.
        await openMenuOn(page, 4);
        const disabled = await page.getAttribute('#ctxmenu button:has-text("Close tabs to the right")', 'disabled');
        assert.notEqual(disabled, null, 'expected the action to be disabled on the last tab');
        await page.keyboard.press('Escape');

        // On the 2nd tab (B), it closes C and D only.
        const before = await tabsInfo(page);
        await openMenuOn(page, 2);
        await page.click('#ctxmenu button:has-text("Close tabs to the right")');
        await waitForTabCount(page, 2);
        const after = await tabsInfo(page);
        assert.equal(after[0].id, before[0].id);
        assert.equal(after[1].id, before[1].id);
      });
    });
  });

  it('T-105: Close other tabs waits for the beforeunload answer before fronting the kept tab', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-105', page, async () => {
        const before = await tabsInfo(page);
        const keptId = before[1].id;
        const activeId = before.find((t) => t.active).id;
        assert.notEqual(activeId, keptId);
        // The first tab may hold unsaved work, so closing the
        // others asks first; while the question stands the
        // kept tab is not brought forward or focused.
        await page.evaluate(() => {
          window.Yoroxy.shell.tabs.getTabs()[0].beforeUnload = true;
        });
        await openMenuOn(page, 2);
        await page.click('#ctxmenu button:has-text("Close other tabs")');
        await page.waitForSelector('#toasts .toast-action');
        assert.match(await page.textContent('#toasts'),
          /may have unsaved changes/);
        const during = await tabsInfo(page);
        assert.equal(during.length, 3, 'no tab closed yet');
        assert.equal(during.find((t) => t.active).id, activeId,
          'the active tab stands while the answer is pending');
        await page.click('#toasts .toast-action');
        await waitForTabCount(page, 1);
        const after = await tabsInfo(page);
        assert.equal(after[0].id, keptId);
        assert.ok(after[0].active,
          'the kept tab fronts once the others actually close');
      });
    });
  });

  it('LP-T1: a tab long press opens the menu only while the pressing pointer stays, and its release runs nothing', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 1 }, async (page) => {
      await withFailureArtifacts('LP-T1', page, async () => {
        const tab = '.tab:nth-child(1)';
        const activeBefore = (await tabsInfo(page)).findIndex((t) => t.active);
        // A pen that leaves the tab while pressed does not open
        // the menu when the long-press time runs out. The
        // window runs past the 500ms long-press timer
        // (tab-bar.js); the margin past it is the sleep this
        // check waited before, an unproven constant in
        // stable.mjs's sense.
        await dispatchPointer(page, tab, 'pointerdown',
          { pointerId: 1, pointerType: 'pen' });
        await dispatchPointer(page, tab, 'pointerleave',
          { pointerId: 1, pointerType: 'pen' });
        await assertStable(() => contextMenuOpen(page), {
          windowMs: 700,
          expected: false,
          message: 'a pen that left the tab opens no menu',
        });
        // A second pointer neither restarts the press nor cancels
        // it by releasing: the menu opens on the first pointer's
        // hold, and not at once.
        await dispatchPointer(page, tab, 'pointerdown', { pointerId: 2 });
        await dispatchPointer(page, tab, 'pointerdown', { pointerId: 3 });
        await dispatchPointer(page, tab, 'pointerup', { pointerId: 3 });
        // 150ms is well inside the 500ms long-press timer: the
        // menu must stay shut for the whole of it, then the
        // poll below is the positive control that the same
        // hold does open it.
        await assertStable(() => contextMenuOpen(page), {
          windowMs: 150,
          expected: false,
          message: 'the menu does not open on a short hold',
        });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000, message: 'the long press opens the tab menu' });
        /* The release and the click it produces, in one task as
         * the browser delivers them: the suppression flag is
         * cleared after that click, not before it. */
        await page.ui.evaluate((sel) => {
          const el = document.querySelector(sel);
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, pointerId: 2, pointerType: 'touch',
            button: 0, clientX: r.left + 5, clientY: r.top + 5,
          }));
          el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }, tab);
        assert.equal((await tabsInfo(page)).findIndex((t) => t.active),
          activeBefore,
          'releasing a long press does not also activate the tab');
        await page.keyboard.press('Escape');
        await pollUntil(() => contextMenuOpen(page), (open) => !open,
          { timeoutMs: 5000, message: 'Escape closes the tab menu' });

        // A contextmenu arriving before the timer (a touch
        // browser firing it first) opens the menu and arms
        // the same release suppression: the release click
        // does not activate the tab either.
        const releaseOn = async (selector, pointerId) => {
          await page.ui.evaluate(([sel, id]) => {
            const el = document.querySelector(sel);
            const r = el.getBoundingClientRect();
            el.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, pointerId: id, pointerType: 'touch',
              button: 0, clientX: r.left + 5, clientY: r.top + 5,
            }));
            el.dispatchEvent(new PointerEvent('click', {
              bubbles: true, pointerId: id, pointerType: 'touch',
              button: 0, clientX: r.left + 5, clientY: r.top + 5,
            }));
          }, [selector, pointerId]);
        };
        const closeMenu = async () => {
          await page.keyboard.press('Escape');
          await pollUntil(() => contextMenuOpen(page),
            (open) => !open,
            { timeoutMs: 5000, message: 'Escape closes the menu' });
        };
        await dispatchPointer(page, tab, 'pointerdown',
          { pointerId: 4 });
        await page.ui.evaluate((sel) => {
          const el = document.querySelector(sel);
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true,
            clientX: r.left + 5, clientY: r.top + 5,
          }));
        }, tab);
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000,
            message: 'a contextmenu before the timer opens the tab menu' });
        await releaseOn(tab, 4);
        assert.equal((await tabsInfo(page)).findIndex((t) => t.active),
          activeBefore,
          'releasing after a contextmenu-first press does not activate the tab');
        await closeMenu();

        // A long press on the tab's close button opens the
        // tab menu as a right-click there does, and its
        // release does not close the tab.
        const tabsBefore = (await tabsInfo(page)).length;
        await dispatchPointer(page, `${tab} .tab-close`,
          'pointerdown', { pointerId: 5 });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000,
            message: 'a close-button long press opens the tab menu' });
        await releaseOn(`${tab} .tab-close`, 5);
        assert.equal((await tabsInfo(page)).length, tabsBefore,
          'releasing a close-button long press does not close the tab');
        await closeMenu();

        // A long press on the New Tab button opens the strip
        // menu, and its release opens no tab; a long press on
        // the empty strip (the list's own area and the bar
        // beyond it) opens the same menu.
        await dispatchPointer(page, '#new-tab-btn', 'pointerdown',
          { pointerId: 6 });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000,
            message: 'a New Tab long press opens the strip menu' });
        await releaseOn('#new-tab-btn', 6);
        assert.equal((await tabsInfo(page)).length, tabsBefore,
          'releasing a New Tab long press opens no tab');
        await closeMenu();
        for (const [selector, pointerId] of
            [['#tablist', 7], ['#tabbar', 8]]) {
          await dispatchPointer(page, selector, 'pointerdown',
            { pointerId });
          await pollUntil(() => contextMenuOpen(page),
            (open) => open,
            { timeoutMs: 5000,
              message: `an empty-strip long press on ${selector} opens the strip menu` });
          await releaseOn(selector, pointerId);
          await closeMenu();
        }

        // A suppression left standing by a release that ended
        // elsewhere (the pen left the tab, no pointerup
        // reached this document) does not swallow the next
        // press's click: a mouse press discards it and
        // activates the tab.
        await dispatchPointer(page, tab, 'pointerdown',
          { pointerId: 9, pointerType: 'pen' });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000, message: 'the long press opens the tab menu' });
        await dispatchPointer(page, tab, 'pointerleave',
          { pointerId: 9, pointerType: 'pen' });
        await closeMenu();
        await dispatchPointer(page, tab, 'pointerdown',
          { pointerId: 10, pointerType: 'mouse' });
        await page.ui.evaluate((sel) => {
          const el = document.querySelector(sel);
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new PointerEvent('click', {
            bubbles: true, pointerId: 10, pointerType: 'mouse',
            button: 0, clientX: r.left + 5, clientY: r.top + 5,
          }));
        }, tab);
        assert.equal((await tabsInfo(page)).findIndex((t) => t.active),
          0, 'the next genuine press activates the tab');
      });
    });
  });

  it('T-46b: in vertical layout the label reads "Close tabs below"', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 3 }, async (page) => {
      await withFailureArtifacts('T-46b', page, async () => {
        await page.evaluate(() => window.Yoroxy.settings.setTabLayout('vertical'));
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });
        await openMenuOn(page, 2);
        assert.ok(await page.$('#ctxmenu button:has-text("Close tabs below")'));
        assert.equal(await page.$('#ctxmenu button:has-text("Close tabs to the right")'), null);
      });
    });
  });
});
