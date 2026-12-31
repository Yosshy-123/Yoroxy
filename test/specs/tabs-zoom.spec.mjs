/*
 * Page zoom (FR-TAB-19): Ctrl+Plus / Ctrl+Minus / Ctrl+0 in the
 * interface, in a proxied page and on internal pages, the main
 * menu's Zoom row, the address-bar zoom button and its popup, and
 * the level remembered per site (and per internal page) for the
 * life of the shell only.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { browserEngineName } from '../support/browser.mjs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { assertStable } from '../support/stable.mjs';
import {
  activeFrame,
  frameOf,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

async function activeZoom(page) {
  const tabs = await tabsInfo(page);
  return tabs.find((t) => t.active).zoom;
}

async function waitZoom(page, percent) {
  await page.waitForFunction(
    (want) => window.Yoroxy.shell.tabs.getActive().zoom === want,
    percent,
    { timeout: 15000, polling: 100 }
  );
  assert.equal(await activeZoom(page), percent);
}

describe('page zoom', () => {
  it('T-96: Ctrl chords, the menu Zoom row and the address-bar button step and reset the level', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page) => {
      await withFailureArtifacts('T-96', page, async () => {
        assert.equal(await activeZoom(page), 100);
        assert.equal(await page.locator('#zoom-btn').isVisible(), false,
          'no zoom button at 100%');
        const shellWidth = await page.ui.evaluate(() => window.innerWidth);
        const tabs = await tabsInfo(page);
        const frame = await frameOf(page, tabs[0].id);
        const pageWidth = await frame.evaluate(() => window.innerWidth);

        // Focus in the interface: Ctrl+= is Plus, Ctrl+Shift+= is
        // the Plus key itself.
        await page.click('#address');
        await page.keyboard.press('Control+Equal');
        await waitZoom(page, 110);
        await page.keyboard.press('Control+Shift+Equal');
        await waitZoom(page, 125);
        assert.equal(await page.locator('#zoom-btn').isVisible(), true);
        assert.equal(await page.locator('#zoom-btn').getAttribute('aria-label'),
          'Zoom: 125%');

        // Focus inside the proxied page: the patch forwards the
        // trusted chord, and only the trusted chord.
        await frame.locator('body').click();
        await page.keyboard.press('Control+Minus');
        await waitZoom(page, 110);
        await frame.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', {
            key: '+', code: 'Equal', ctrlKey: true, bubbles: true,
          }));
        });
        await assertStable(() => activeZoom(page), {
          windowMs: 300,
          expected: 110,
          message: 'a page-dispatched chord does not zoom',
        });
        await page.keyboard.press('Control+Alt+Equal');
        assert.equal(await activeZoom(page), 110,
          'Alt beside Ctrl is not a zoom chord');
        await page.keyboard.press('Control+0');
        await waitZoom(page, 100);
        assert.equal(await page.locator('#zoom-btn').isVisible(), false);

        // The main menu's Zoom row steps without closing the menu
        // and shows the level as it moves.
        await page.click('#menu-btn');
        const percent = page.locator('#ctxmenu .ctx-zoom-percent');
        assert.equal(await percent.textContent(), '100%');
        await page.getByRole('menuitem', { name: 'Zoom in' }).click();
        await waitZoom(page, 110);
        assert.equal(await percent.textContent(), '110%');
        assert.equal(await page.locator('#ctxmenu').isVisible(), true,
          'the menu stays open');
        await page.getByRole('menuitem', { name: 'Zoom in' }).click();
        await waitZoom(page, 125);
        assert.equal(await percent.textContent(), '125%');
        // A zoom chord while the menu is open steps it too.
        await page.keyboard.press('Control+Minus');
        await waitZoom(page, 110);
        assert.equal(await percent.textContent(), '110%');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#ctxmenu').isVisible(), false);

        // The address-bar button opens the popup; Reset zoom is
        // the way back to 100% and the button goes away.
        await page.click('#zoom-btn');
        assert.equal(await percent.textContent(), '110%');
        await page.getByRole('menuitem', { name: 'Reset zoom' }).click();
        await waitZoom(page, 100);
        assert.equal(await page.locator('#ctxmenu').isVisible(), false);
        assert.equal(await page.locator('#zoom-btn').isVisible(), false);

        // At 200% the page's viewport halves in CSS pixels,
        // while the shell interface keeps its own size. The
        // devicePixelRatio doubles in Chromium; in Firefox it
        // depends on the version (1 or 2), so only the viewport
        // is the invariant there.
        await page.click('#address');
        for (let i = 0; i < 5; i++) await page.keyboard.press('Control+Equal');
        await waitZoom(page, 200);
        const zoomed = await frame.evaluate(() => ({
          width: window.innerWidth,
          dpr: window.devicePixelRatio,
        }));
        assert.ok(Math.abs(zoomed.width - pageWidth / 2) <= 1,
          `viewport ${zoomed.width} is half of ${pageWidth}`);
        if (browserEngineName() === 'firefox') {
          assert.ok(zoomed.dpr === 1 || zoomed.dpr === 2,
            `devicePixelRatio ${zoomed.dpr}`);
        } else {
          assert.equal(zoomed.dpr, 2);
        }
        assert.equal(await page.ui.evaluate(() => window.innerWidth),
          shellWidth, 'the interface is not zoomed');

        // The ends hold: 500% at the top, 25% at the bottom, and
        // the menu buttons disable there.
        for (let i = 0; i < 12; i++) await page.keyboard.press('Control+Equal');
        await waitZoom(page, 500);
        await page.click('#menu-btn');
        assert.equal(await page.getByRole('menuitem', { name: 'Zoom in' })
          .isDisabled(), true);
        assert.equal(await page.getByRole('menuitem', { name: 'Zoom out' })
          .isDisabled(), false);
        await page.keyboard.press('Escape');
        await page.click('#address');
        for (let i = 0; i < 20; i++) await page.keyboard.press('Control+Minus');
        await waitZoom(page, 25);
        await page.keyboard.press('Control+0');
        await waitZoom(page, 100);
      });
    });
  });

  it('T-97: the level belongs to the site: copies, new tabs, leaving and returning, pin and mute intact', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-97', page, async () => {
        await page.click('#address');
        for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Equal');
        await waitZoom(page, 150);

        // Pin and mute the site: zoom must not disturb either.
        await page.locator('.tab:nth-child(1)').click({ button: 'right' });
        await page.click('#ctxmenu button:has-text("Pin tab")');
        await page.locator('.tab:nth-child(1)').click({ button: 'right' });
        await page.click('#ctxmenu button:has-text("Mute site")');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[0].pinned && tabs[0].muted && tabs[0].zoom === 150);

        // A duplicate of the site starts at its level (unpinned,
        // muted, as the site's copy is).
        await page.locator('.tab:nth-child(1)').click({ button: 'right' });
        await page.click('#ctxmenu button:has-text("Duplicate")');
        await waitForTabCount(page, 2);
        tabs = await tabsInfo(page);
        assert.ok(!tabs[1].pinned && tabs[1].muted && tabs[1].active);
        assert.equal(tabs[1].zoom, 150, 'the copy is zoomed');

        // A new tab opening the same site starts at the level; a
        // different origin (localhost for 127.0.0.1) does not.
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 3);
        await loadFixturePath(page, fixtureBase, '/p3');
        assert.equal(await activeZoom(page), 150, 'same site, same level');
        await loadFixturePath(
          page, fixtureBase.replace('127.0.0.1', 'localhost'), '/p3');
        assert.equal(await activeZoom(page), 100, 'another site, its own level');
        await page.click('#address');
        await page.keyboard.press('Control+Minus');
        await waitZoom(page, 90);

        // Leaving and returning restores each site's level, and
        // switching tabs shows the incoming tab's.
        await loadFixturePath(page, fixtureBase, '/p2');
        assert.equal(await activeZoom(page), 150, 'returning re-zooms');
        // By position, not by clicking the pinned tab: its
        // speaker button sits over its middle.
        await page.click('#address');
        await page.keyboard.press('Alt+1');
        await waitForActiveTab(page, (t) => t.pinned);
        await waitZoom(page, 150);
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].pinned && tabs[0].muted,
          `pin and mute intact (${JSON.stringify(tabs)})`);
        await page.locator('.tab:nth-child(3)').click();
        await waitZoom(page, 150);

        // A background tab's document reads hidden, as a
        // browser tab's does: tab 1 is in the background now,
        // tab 3 in front, and switching fires visibilitychange
        // on the document that leaves and the one that returns.
        tabs = await tabsInfo(page);
        const backFrame = await frameOf(page, tabs[0].id);
        const frontFrame = await frameOf(page, tabs[2].id);
        assert.deepEqual(await backFrame.evaluate(() => ({
          hidden: document.hidden,
          state: document.visibilityState,
          focus: document.hasFocus(),
        })), { hidden: true, state: 'hidden', focus: false },
          'the background tab reads hidden and unfocused');
        assert.deepEqual(await frontFrame.evaluate(() => ({
          hidden: document.hidden,
          state: document.visibilityState,
        })), { hidden: false, state: 'visible' },
          'the front tab reads visible');
        // A dialog in the background tab is suppressed, not
        // shown over the front tab.
        assert.equal(await backFrame.evaluate(() => {
          alert('background');
          return confirm('background');
        }), false, 'a background dialog is suppressed');
        await frontFrame.evaluate(() => {
          window.__visibilityEvents = [];
          // The shell window's own visibilitychange reaches
          // the page as a trusted event of its own; the tab
          // switch is the synthetic one judged here.
          document.addEventListener('visibilitychange', (ev) => {
            if (!ev.isTrusted) {
              window.__visibilityEvents.push(document.visibilityState);
            }
          });
        });
        await page.click('#address');
        await page.keyboard.press('Alt+1');
        await waitForActiveTab(page, (t) => t.pinned);
        await frontFrame.waitForFunction(
          () => window.__visibilityEvents.length >= 1,
          null, { timeout: 10000, polling: 100 });
        assert.deepEqual(await frontFrame.evaluate(
          () => window.__visibilityEvents), ['hidden'],
          'leaving fires visibilitychange to hidden');
        assert.equal(await backFrame.evaluate(
          () => document.visibilityState), 'visible',
          'the returning tab reads visible');
        await page.locator('.tab:nth-child(3)').click();
        await frontFrame.waitForFunction(
          () => window.__visibilityEvents.length >= 2,
          null, { timeout: 10000, polling: 100 });
        assert.deepEqual(await frontFrame.evaluate(
          () => window.__visibilityEvents), ['hidden', 'visible'],
          'returning fires visibilitychange to visible');

        // Nothing about zoom is stored: no storage key names it
        // and the saved settings do not carry it.
        const stored = await page.evaluate(() => ({
          keys: Object.keys(localStorage),
          settings: localStorage.getItem('yoroxy:settings') || '',
        }));
        assert.ok(!stored.keys.some((k) => /zoom/i.test(k)),
          `no zoom storage key (${stored.keys.join(', ')})`);
        assert.ok(!/zoom/i.test(stored.settings),
          'the saved settings carry no zoom');
      });
    });
  });

  it('T-98: internal pages zoom per page, from inside the page too', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-98', page, async () => {
        // The New Tab page has a level of its own.
        await page.click('#address');
        await page.keyboard.press('Control+Equal');
        await waitZoom(page, 110);

        // Settings starts at 100%, and the chord works with focus
        // inside the internal page.
        await typeAddress(page, 'yoroxy://settings');
        await waitForActiveTab(page,
          (t) => t.internalName === 'settings' && t.loadState !== 'loading');
        assert.equal(await activeZoom(page), 100, 'Settings has its own level');
        const frame = await activeFrame(page);
        await frame.locator('#settings-search').click();
        await page.keyboard.press('Control+Equal');
        await waitZoom(page, 110);
        await page.keyboard.press('Control+Equal');
        await waitZoom(page, 125);

        // A Settings section shares the Settings level; another
        // internal page and the New Tab page keep theirs.
        await typeAddress(page, 'yoroxy://settings/shortcuts');
        await waitForActiveTab(page,
          (t) => t.internalName === 'settings' && t.loadState !== 'loading');
        assert.equal(await activeZoom(page), 125, 'sections share the level');
        await typeAddress(page, 'yoroxy://history');
        await waitForActiveTab(page,
          (t) => t.internalName === 'history' && t.loadState !== 'loading');
        assert.equal(await activeZoom(page), 100, 'History has its own level');
        await typeAddress(page, 'yoroxy://newtab');
        await waitForActiveTab(page,
          (t) => t.internalName === 'newtab' && t.loadState !== 'loading');
        assert.equal(await activeZoom(page), 110, 'the New Tab level stands');
        await typeAddress(page, 'yoroxy://settings');
        await waitForActiveTab(page,
          (t) => t.internalName === 'settings' && t.loadState !== 'loading');
        assert.equal(await activeZoom(page), 125, 'the Settings level stands');
      });
    });
  });
});
