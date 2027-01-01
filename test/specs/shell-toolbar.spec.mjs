/*
 * Toolbar basics: initial boot state, address bar display, navigation
 * history (back/forward/reload/stop), and the "+" new-tab button.
 * Test IDs: T-01, T-02, T-06, T-06b, T-06c, T-06d, T-07, T-63, T-64.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  contextMenuOpen,
  dispatchPointer,
  tabsInfo,
  typeAddress,
  activeFrame,
  waitForActiveTab,
  loadFixturePath,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';

describe('shell toolbar', () => {
  it('T-01: boots with exactly one New Tab, address bar empty', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-01', page, async () => {
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, 1);
        assert.equal(tabs[0].kind, 'internal');
        assert.equal(tabs[0].title, 'New Tab');
        assert.equal(await page.inputValue('#address'), '');
      });
    });
  });

  it('T-02: navigating shows the real decoded URL, not the proxy path', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-02', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].url, fixtureBase + '/');
        assert.equal(tabs[0].title, 'Target Home');
        assert.equal(await page.inputValue('#address'), fixtureBase + '/');
        const frame = await activeFrame(page);
        assert.equal(await frame.textContent('h1'), 'Target Home');
      });
    });
  });

  it('T-06: back / forward / reload / stop-while-loading', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-06', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        let frame = await activeFrame(page);
        await frame.click('#self');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');

        assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'false', 'back should be enabled');
        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.title === 'Target Home' && t.loadState !== 'loading');

        assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'false', 'forward should be enabled');
        await page.click('#forward-btn');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');

        // Reload should actually reload (an in-page marker should be lost).
        frame = await activeFrame(page);
        await frame.evaluate(() => { window.__marker = 1; });
        await page.click('#reload-btn');
        // Wait on the marker itself: loading is already false before the
        // reload starts, so it cannot tell the two documents apart.
        await frame.waitForFunction(() => window.__marker === undefined, null, { timeout: 15000, polling: 100 });
        frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => window.__marker), undefined);
      });
    });
  });

  it('T-06b: back / forward also work in the launcher-style injected popup window', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-06b', page, async () => {
        assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'true', 'nothing to go back to yet');
        await loadFixturePath(page, fixtureBase, '/');
        assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'false', 'back to the New Tab');
        const frame = await activeFrame(page);
        await frame.click('#self');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');

        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.title === 'Target Home' && t.loadState !== 'loading');
        assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'false', 'forward should be enabled');
        await page.click('#forward-btn');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');

        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.title === 'Target Home' && t.loadState !== 'loading');
        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.internalName === 'newtab' && t.loadState !== 'loading');
        assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'true', 'start of history');
      });
    });
  });

  it('T-06c: following a link back to an earlier page is a new entry, not a back step', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-06c', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await (await activeFrame(page)).click('#self');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');
        await (await activeFrame(page)).click('#back');
        await waitForActiveTab(page, (t) => t.title === 'Target Home' && t.loadState !== 'loading');
        assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'true', 'no forward entry after a new navigation');

        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');
      });
    });
  });

  it('T-06d: in-page navigations (pushState, replaceState, hash link) are recorded as history', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-06d', page, async () => {
        const url = async () => (await page.evaluate(() => window.Yoroxy.shell.tabs.getActive().url)).replace(fixtureBase, '');

        await loadFixturePath(page, fixtureBase, '/spa');
        await (await activeFrame(page)).click('#push');
        await waitForActiveTab(page, (t) => t.url.endsWith('/spa/route2'));
        assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'false');

        await (await activeFrame(page)).evaluate(() => history.replaceState(null, '', '/spa/replaced'));
        await waitForActiveTab(page, (t) => t.url.endsWith('/spa/replaced'));
        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.url.endsWith('/spa') && t.loadState !== 'loading');
        assert.equal(await url(), '/spa', 'replaceState rewrote the entry instead of adding one');
        await page.click('#forward-btn');
        await waitForActiveTab(page, (t) => t.url.endsWith('/spa/replaced') && t.loadState !== 'loading');

        await loadFixturePath(page, fixtureBase, '/');
        await (await activeFrame(page)).click('#hash');
        await waitForActiveTab(page, (t) => t.url.endsWith('/#sec'));
        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.url.endsWith('/') && !t.url.includes('#') && t.loadState !== 'loading');
      });
    });
  });

  it('T-07: "+" opens a new tab, appended and focused', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-07', page, async () => {
        const before = (await tabsInfo(page)).length;
        await page.click('#new-tab-btn');
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, before + 1);
        assert.ok(tabs[tabs.length - 1].active);
        assert.equal(tabs[tabs.length - 1].kind, 'internal');
        assert.equal(await page.ui.evaluate(() => document.activeElement.id), 'address');
      });
    });
  });

  it('T-63: Stop cancels an in-flight slow load', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-63', page, async () => {
        await typeAddress(page, fixtureBase + '/slow?ms=8000');
        await page.waitForFunction(() => window.Yoroxy.shell.tabs.getActive().loadState === 'loading', null, { polling: 100 });
        // Reload button should now read/behave as Stop. The label is
        // interface state, a message behind the container state above,
        // so it is waited on rather than read at once.
        await page.ui.waitForFunction(
          () => document.getElementById('reload-btn').getAttribute('aria-label') === 'Stop',
          null,
          { timeout: 15000, polling: 100 }
        );
        await page.click('#reload-btn');
        await page.waitForFunction(() => window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, {
          timeout: 15000, polling: 100,
        });
        await page.ui.waitForFunction(
          () => document.getElementById('reload-btn').getAttribute('aria-label') === 'Reload',
          null,
          { timeout: 15000, polling: 100 }
        );
        // The slow page's content must never have arrived.
        const frame = await activeFrame(page);
        const hasWaited = await frame.$('#waited').catch(() => null);
        assert.equal(hasWaited, null);
      });
    });
  });

  it('T-63b: Reload during a started pending load reloads the destination', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-63b', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await typeAddress(page, fixtureBase + '/slow?ms=3000');
        // The load has been handed to the frame but has not
        // committed: the old page still stands.
        await page.waitForFunction(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return t.pending && t.pendingKind === 'web' &&
            t.navStartedToken === t.navToken &&
            t.loadState === 'loading';
        }, null, { timeout: 15000, polling: 50 });
        await page.evaluate(() => {
          const tabs = window.Yoroxy.shell.tabs;
          tabs.reload(tabs.getActive());
        });
        // The destination lands, not a reload of the page that
        // was being left, and it is one entry past it.
        await waitForActiveTab(page,
          (t) => t.title === 'Slow Page' && t.loadState !== 'loading');
        const urls = await page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().history.snapshot().urls);
        assert.deepEqual(
          urls.filter((u) => u.startsWith('http')),
          [fixtureBase + '/', fixtureBase + '/slow?ms=3000'],
          'one entry for the destination, none for a reloaded old page');
      });
    });
  });

  it('LP-T2: a Back long press opens the history list only while the pressing pointer stays, and its release does not step', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('LP-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.click('#self');
        await waitForActiveTab(page,
          (t) => t.title === 'Page 2' && t.loadState !== 'loading');
        // A pen that leaves Back while pressed does not open the
        // list when the long-press time runs out. The window
        // runs past the 500ms long-press timer (toolbar.js);
        // the margin past it is the sleep this check waited
        // before, an unproven constant in stable.mjs's sense.
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 1, pointerType: 'pen' });
        await dispatchPointer(page, '#back-btn', 'pointerleave',
          { pointerId: 1, pointerType: 'pen' });
        await assertStable(() => contextMenuOpen(page), {
          windowMs: 700,
          expected: false,
          message: 'a pen that left Back opens no history list',
        });
        // Moving off the press point cancels the long press,
        // as on a tab: the window runs past the timer.
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 4 });
        await page.ui.evaluate(() => {
          const btn = document.getElementById('back-btn');
          const r = btn.getBoundingClientRect();
          btn.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, pointerId: 4, pointerType: 'touch',
            button: 0, clientX: r.left + 55, clientY: r.top + 5,
          }));
          btn.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, pointerId: 4, pointerType: 'touch',
            button: 0, clientX: r.left + 55, clientY: r.top + 5,
          }));
        });
        await assertStable(() => contextMenuOpen(page), {
          windowMs: 700,
          expected: false,
          message: 'moving off Back opens no history list',
        });
        // A second pointer neither restarts the press nor cancels
        // it by releasing or leaving: the list opens on the first
        // pointer's hold, and not at once.
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 2 });
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 3 });
        await dispatchPointer(page, '#back-btn', 'pointerup',
          { pointerId: 3 });
        await dispatchPointer(page, '#back-btn', 'pointerleave',
          { pointerId: 3 });
        // 150ms is well inside the 500ms long-press timer: the
        // list must stay shut for the whole of it, then the
        // poll below is the positive control that the same
        // hold does open it.
        await assertStable(() => contextMenuOpen(page), {
          windowMs: 150,
          expected: false,
          message: 'the history list does not open on a short hold',
        });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000,
            message: 'the long press opens the history list' });
        // A contextmenu arriving after the timer (a touch
        // browser firing both) does not ask again: the
        // second ask would close the list the timer opened.
        await page.ui.evaluate(() => {
          const btn = document.getElementById('back-btn');
          const r = btn.getBoundingClientRect();
          btn.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true,
            clientX: r.left + 5, clientY: r.top + 5,
          }));
        });
        assert.equal(await contextMenuOpen(page), true,
          'a contextmenu after the long press does not close the list');
        /* The release and the click it produces, in one task as
         * the browser delivers them: the suppression flag is
         * cleared after that click, not before it. */
        await page.ui.evaluate(() => {
          const btn = document.getElementById('back-btn');
          const r = btn.getBoundingClientRect();
          btn.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, pointerId: 2, pointerType: 'touch',
            button: 0, clientX: r.left + 5, clientY: r.top + 5,
          }));
          btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
        assert.equal((await tabsInfo(page))[0].url, `${fixtureBase}/p2`,
          'releasing a long press does not also step back');
        const closeList = async () => {
          await page.keyboard.press('Escape');
          await pollUntil(() => contextMenuOpen(page),
            (open) => !open,
            { timeoutMs: 5000, message: 'Escape closes the history list' });
        };
        const releaseOnBack = async (pointerId, pointerType) => {
          await page.ui.evaluate(([id, kind]) => {
            const btn = document.getElementById('back-btn');
            const r = btn.getBoundingClientRect();
            btn.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, pointerId: id, pointerType: kind,
              button: 0, clientX: r.left + 5, clientY: r.top + 5,
            }));
            btn.dispatchEvent(new PointerEvent('click', {
              bubbles: true, pointerId: id, pointerType: kind,
              button: 0, clientX: r.left + 5, clientY: r.top + 5,
            }));
          }, [pointerId, pointerType]);
        };
        await closeList();

        // A contextmenu arriving before the timer opens the
        // list and arms the same release suppression: the
        // release click does not step either.
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 5 });
        await page.ui.evaluate(() => {
          const btn = document.getElementById('back-btn');
          const r = btn.getBoundingClientRect();
          btn.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true,
            clientX: r.left + 5, clientY: r.top + 5,
          }));
        });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000,
            message: 'a contextmenu before the timer opens the history list' });
        await releaseOnBack(5, 'touch');
        assert.equal((await tabsInfo(page))[0].url, `${fixtureBase}/p2`,
          'releasing after a contextmenu-first press does not step back');
        await closeList();

        // A suppression left standing by a release that ended
        // elsewhere (the pen left Back, no pointerup reached
        // this document) does not swallow the next press's
        // click: a mouse press discards it and steps back.
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 6, pointerType: 'pen' });
        await pollUntil(() => contextMenuOpen(page), (open) => open,
          { timeoutMs: 5000,
            message: 'the long press opens the history list' });
        await dispatchPointer(page, '#back-btn', 'pointerleave',
          { pointerId: 6, pointerType: 'pen' });
        await closeList();
        await dispatchPointer(page, '#back-btn', 'pointerdown',
          { pointerId: 7, pointerType: 'mouse' });
        await releaseOnBack(7, 'mouse');
        await waitForActiveTab(page,
          (t, arg) => t.url === arg && t.loadState !== 'loading',
          { arg: `${fixtureBase}/` });
      });
    });
  });

  it('T-64: Alt+Enter from the address bar opens the result in a new tab', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-64', page, async () => {
        const before = (await tabsInfo(page)).length;
        await typeAddress(page, fixtureBase + '/p2', { alt: true });
        await page.waitForFunction((n) => window.Yoroxy.shell.tabs.getTabs().length === n + 1, before, { polling: 100 });
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, before + 1);
        assert.ok(tabs[tabs.length - 1].active, 'the new tab should be active');
        assert.equal(tabs[0].kind, 'internal', 'the original tab must be untouched');
      });
    });
  });
});
