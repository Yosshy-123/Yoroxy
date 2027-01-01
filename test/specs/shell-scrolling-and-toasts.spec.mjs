/*
 * SCR-T1      the page area scrolls with the wheel in both
 *             tab layouts. (The interface is never clipped
 *             to its parts with a non-rectangular clip-path:
 *             in Chromium that stops wheel scrolling of the
 *             page underneath.)
 * SCR-T2      ...also while a toast is shown, in both layouts.
 * SCR-T3      ...and after a context menu was opened and
 *             closed.
 * SCR-T4      the tab strip fades at the edge more tabs lie
 *             beyond.
 * TOAST-T1    a toast closes with its close button and with
 *             Escape, and its Open action still opens the
 *             blocked page.
 * TOAST-T1b   a toast waits while the pointer is on it.
 * TOAST-T1c   a full toast bar pushes out the plainest toast,
 *             and a plainer arrival over three more
 *             important ones is dropped.
 * TOAST-T1d   a plain repetition folds into the standing
 *             toast: no second copy, its onClose waits for
 *             that toast to go, and its handle names it.
 * TOAST-T2    nothing of the interface paints over the page
 *             area, in both layouts: no clip-path, a
 *             transparent interface document, the toast a
 *             bar in the layout above the page area.
 * MODAL-T1    the context menu covers the pages while it is
 *             open and hands them back when it closes.
 * MODAL-T2    ...and so does the drawer of the narrow
 *             vertical layout.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { activeFrame, tabsInfo, waitForTabCount, withShellTest } from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';

/** Where the middle of the page area is, in the shell window. */
function contentCenter(page) {
  return page.evaluate(() => {
    const r = window.Yoroxy.shell.tabs.getActive().iframe.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.y, height: r.height };
  });
}

const scrollY = (page) => page.evaluate(() => window.Yoroxy.shell.tabs.getActive().iframe.contentWindow.scrollY);

/** Turns the wheel over the middle of the page area; returns how far the page scrolled. */
async function wheelOverPage(page) {
  await page.evaluate(() => window.Yoroxy.shell.tabs.getActive().iframe.contentWindow.scrollTo(0, 0));
  const c = await contentCenter(page);
  await page.mouse.move(c.x, c.y);
  await page.mouse.wheel(0, 300);
  // Condition wait: resolve as soon as the wheel has scrolled the page.
  // A timeout means it never did, which the caller asserts on via the
  // returned scroll position.
  await page
    .waitForFunction(() => window.Yoroxy.shell.tabs.getActive().iframe.contentWindow.scrollY > 0, null, {
      timeout: 10000,
      polling: 100,
    })
    .catch(() => {
      /* no scroll within the window: reported by the return value below */
    });
  return scrollY(page);
}

/** A script-initiated window.open() without user activation: blocked, with a toast. */
async function provokeToast(page) {
  const frame = await activeFrame(page);
  // No gesture has stood in this document, so the script
  // open has no activation to claim and is blocked.
  await frame.evaluate(() => {
    window.open('/p2');
  });
  await page.waitForSelector('#toasts .toast');
}

describe('shell: scrolling the page area', () => {
  for (const { layout, failureArtifact } of [
    { layout: 'horizontal', failureArtifact: 'SCR-T1-horizontal' },
    { layout: 'vertical', failureArtifact: 'SCR-T1-vertical' },
  ]) {
    it(`SCR-T1: the wheel scrolls the page in the ${layout} layout`, async () => {
      await withShellTest({ loadPath: '/tall', settingsOverrides: { tabLayout: layout } }, async (page) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          assert.equal(await page.getAttribute('html', 'data-tab-layout'), layout);
          assert.ok((await wheelOverPage(page)) > 0, 'the page did not scroll');
        });
      });
    });
  }

  for (const { layout, failureArtifact } of [
    { layout: 'horizontal', failureArtifact: 'SCR-T2-horizontal' },
    { layout: 'vertical', failureArtifact: 'SCR-T2-vertical' },
  ]) {
    it(`SCR-T2: ...also while a toast is shown (${layout})`, async () => {
      await withShellTest({ loadPath: '/', settingsOverrides: { tabLayout: layout } }, async (page, { fixtureBase }) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          await page.evaluate((url) => window.Yoroxy.shell.tabs.navigate(window.Yoroxy.shell.tabs.getActive(), url), fixtureBase + '/tall');
          await page.waitForFunction(() => window.Yoroxy.shell.tabs.getActive().url.endsWith('/tall') && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 });
          const before = await contentCenter(page);
          await provokeToast(page);
          await page.waitForFunction((top) => window.Yoroxy.shell.tabs.getActive().iframe.getBoundingClientRect().y > top, before.top, { polling: 100 });
          assert.ok((await wheelOverPage(page)) > 0, 'the page did not scroll while a toast was shown');
        });
      });
    });
  }

  it('SCR-T3: scrolling still works after a context menu was opened and closed', async () => {
    await withShellTest({ loadPath: '/tall', settingsOverrides: { tabLayout: 'vertical' } }, async (page) => {
      await withFailureArtifacts('SCR-T3', page, async () => {
        await page.click('.tab', { button: 'right' });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#ctxmenu', { state: 'hidden' });
        assert.ok((await wheelOverPage(page)) > 0);
      });
    });
  });
});

describe('shell: tab strip overflow fades', () => {
  it('SCR-T4: the strip fades at the edge more tabs lie beyond', async () => {
    await withShellTest({
      extraTabs: 11,
      contextOptions: { viewport: { width: 560, height: 700 } },
      settingsOverrides: { tabLayout: 'horizontal' },
    }, async (page) => {
      await withFailureArtifacts('SCR-T4', page, async () => {
        await waitForTabCount(page, 12);
        const fade = () => page.ui.evaluate(() => {
          const bar = document.getElementById('tabbar');
          const list = document.getElementById('tablist');
          const before = getComputedStyle(bar, '::before');
          const after = getComputedStyle(bar, '::after');
          return {
            overflows: list.scrollWidth > list.clientWidth,
            beforeClass: bar.classList.contains('has-overflow-before'),
            afterClass: bar.classList.contains('has-overflow-after'),
            beforeFade: before.backgroundImage,
            afterFade: after.backgroundImage,
            afterWidth: after.width,
          };
        });
        /* The active tab is the last one, so the strip starts
         * scrolled to its end: more tabs lie to the left. */
        await pollUntil(fade,
          (f) => f.overflows && f.beforeClass && !f.afterClass,
          { timeoutMs: 10000,
            message: 'the strip overflows towards the left' });
        let state = await fade();
        assert.match(state.beforeFade, /linear-gradient/,
          'the left edge carries the fade');
        // Scrolling to the start moves the fade to the right edge.
        await page.ui.evaluate(() => {
          document.getElementById('tablist').scrollLeft = 0;
        });
        await pollUntil(fade,
          (f) => f.afterClass && !f.beforeClass,
          { timeoutMs: 10000,
            message: 'the strip overflows towards the right' });
        state = await fade();
        assert.match(state.afterFade, /linear-gradient/,
          'the right edge carries the fade');
        assert.notEqual(state.afterWidth, '0px',
          'the right fade has width');
      });
    });
  });
});

describe('shell: toasts', () => {
  it('TOAST-T1: a toast can be closed with its button and with Escape, and Open still works', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('TOAST-T1', page, async () => {
        await provokeToast(page);
        const close = page.locator('#toasts .toast .toast-close');
        assert.equal(await close.count(), 1);
        assert.match(await close.getAttribute('aria-label'), /^\u00d7 Dismiss notification: /);
        await close.click();
        await page.ui.waitForFunction(() => document.querySelectorAll('#toasts .toast').length === 0, null, { polling: 100 });
        assert.equal((await tabsInfo(page)).length, 1, 'closing a toast must not run its action');

        await provokeToast(page);
        await page.focus('#toasts .toast .toast-close');
        await page.keyboard.press('Escape');
        await page.ui.waitForFunction(() => document.querySelectorAll('#toasts .toast').length === 0, null, { polling: 100 });
        assert.equal((await tabsInfo(page)).length, 1);

        await provokeToast(page);
        await page.click('.toast-action');
        await waitForTabCount(page, 2);
        await page.ui.waitForFunction(() => document.querySelectorAll('#toasts .toast').length === 0, null, { polling: 100 });
      });
    });
  });

  it('TOAST-T1b: a toast waits while the pointer is on it', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('TOAST-T1b', page, async () => {
        // A short-lived toast made directly through the interface's
        // own toast entry point: the provoked toast's default
        // timeout (6000ms) outlasts any window worth waiting, so
        // holding it proved nothing - it would have stayed anyway.
        // At 1000ms, a 2000ms window spans the expiry twice over.
        const made = await page.ui.evaluate(() =>
          window.Yoroxy.ui.toast({ message: 'Hover hold probe', timeout: 1000 }) !== null);
        assert.equal(made, true, 'the short-lived toast was made');
        await page.hover('#toasts .toast-text');
        await assertStable(() => page.locator('#toasts .toast').count(), {
          windowMs: 2000,
          expected: 1,
          message: 'a hovered toast must stay past its timeout',
        });
        assert.equal(await page.locator('#toasts .toast').count(), 1);

        // And it is mortal: once the pointer leaves, the rest of
        // its timeout runs out and it goes.
        await page.mouse.move(0, 0);
        await page.ui.waitForFunction(
          () => document.querySelectorAll('#toasts .toast').length === 0,
          null, { timeout: 5000, polling: 100 });
      });
    });
  });

  it('TOAST-T1c: a full toast bar pushes out the plainest toast', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('TOAST-T1c', page, async () => {
        // Made directly through the interface's own toast entry
        // point, with timeouts long enough that nothing expires
        // during the check: what leaves the bar leaves by being
        // pushed out.
        const shown = () => page.ui.evaluate(() =>
          [...document.querySelectorAll('#toasts .toast-text')]
            .map((el) => el.textContent));
        const make = (opts) => page.ui.evaluate((o) =>
          window.Yoroxy.ui.toast({
            ...o,
            onAction: o.actionLabel ? () => {} : undefined,
          }) !== null, opts);
        const long = { timeout: 60000 };
        assert.equal(await make({ ...long, message: 'info with action', actionLabel: 'Undo' }), true);
        assert.equal(await make({ ...long, message: 'plain one' }), true);
        assert.equal(await make({ ...long, message: 'plain two' }), true);
        // A warning outranks a plain toast and one carrying an
        // action: a plain one goes, the action stands.
        assert.equal(await make({ ...long, message: 'a warning', kind: 'warning' }), true);
        assert.deepEqual(await shown(),
          ['info with action', 'plain two', 'a warning']);
        // An error outranks the warning and the action alike:
        // the plain toast still goes first.
        assert.equal(await make({ ...long, message: 'an error', kind: 'error' }), true);
        assert.deepEqual(await shown(),
          ['info with action', 'a warning', 'an error']);
        // A plainer toast arriving over three more important
        // ones is dropped rather than displacing one.
        assert.equal(await make({ ...long, message: 'plain three' }), false);
        assert.deepEqual(await shown(),
          ['info with action', 'a warning', 'an error']);
      });
    });
  });

  it('TOAST-T1d: a plain repetition folds into the standing toast and its onClose waits for it', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('TOAST-T1d', page, async () => {
        // Made directly through the interface's own toast entry
        // point, as TOAST-T1c: the container's registry dedupes
        // first, so a repetition reaching here is one whose
        // dedupe window has passed while the toast still
        // stands. Its onClose must not run at the fold - the
        // container would forget the new id and end its dedupe
        // window against a toast still on screen - but when
        // the standing toast goes, and the folded handle names
        // that toast, so dismissing by it takes the showing
        // down and reports both closings.
        const state = await page.ui.evaluate(() => {
          const closed = [];
          const first = window.Yoroxy.ui.toast({
            message: 'Fold probe', timeout: 60000,
            onClose: () => closed.push('first'),
          });
          const folded = window.Yoroxy.ui.toast({
            message: 'Fold probe', timeout: 60000,
            onClose: () => closed.push('folded'),
          });
          const before = {
            count: document.querySelectorAll('#toasts .toast').length,
            sameElement: !!folded && folded.element === first.element,
            closed: [...closed],
          };
          if (folded) folded.dismiss();
          return {
            before,
            after: {
              count: document.querySelectorAll('#toasts .toast').length,
              closed: [...closed],
            },
          };
        });
        assert.deepEqual(state.before, {
          count: 1, sameElement: true, closed: [],
        }, 'the repetition stacks no copy and closes nothing yet');
        assert.deepEqual(state.after, {
          count: 0, closed: ['first', 'folded'],
        }, 'dismissing the folded handle ends the showing and both closings run');
      });
    });
  });

  for (const { layout, failureArtifact } of [
    { layout: 'horizontal', failureArtifact: 'TOAST-T2-horizontal' },
    { layout: 'vertical', failureArtifact: 'TOAST-T2-vertical' },
  ]) {
    it(`TOAST-T2: nothing of the interface paints over the page area (${layout})`, async () => {
      await withShellTest({ loadPath: '/tall', settingsOverrides: { tabLayout: layout } }, async (page) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          await provokeToast(page);
          const container = await page.evaluate(() => ({
            clip: document.getElementById('ui').style.clipPath,
            uiZ: Number(getComputedStyle(document.getElementById('ui')).zIndex),
            contentZ: Number(getComputedStyle(document.getElementById('content')).zIndex),
          }));
          assert.equal(container.clip, '', 'the interface must not be clipped');
          assert.ok(container.contentZ > container.uiZ, 'the pages sit above the interface');

          const ui = await page.ui.evaluate(() => {
            const bg = (sel) => getComputedStyle(document.querySelector(sel)).backgroundColor;
            const slot = document.getElementById('content').getBoundingClientRect();
            const toast = document.querySelector('#toasts .toast').getBoundingClientRect();
            return {
              html: bg('html'), body: bg('body'), app: bg('#app'), main: bg('.main'), slot: bg('#content'),
              toastBottom: toast.bottom, slotTop: slot.top,
            };
          });
          for (const key of ['html', 'body', 'app', 'main', 'slot']) {
            assert.equal(ui[key], 'rgba(0, 0, 0, 0)', `${key} must be transparent`);
          }
          assert.ok(ui.toastBottom <= ui.slotTop + 0.5, 'the toast is in the layout above the page area, not over it');
        });
      });
    });
  }
});

describe('shell: the interface covers the pages only while it has to', () => {
  it('MODAL-T1: context menu', async () => {
    await withShellTest({ loadPath: '/tall' }, async (page) => {
      await withFailureArtifacts('MODAL-T1', page, async () => {
        const onTop = () => page.evaluate(() => document.getElementById('ui').classList.contains('is-modal'));
        assert.equal(await onTop(), false);
        await page.click('.tab', { button: 'right' });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await page.waitForFunction(() => document.getElementById('ui').classList.contains('is-modal'), null, { polling: 100 });
        // a click on the page area goes to the interface and closes the menu
        const c = await contentCenter(page);
        await page.mouse.click(c.x, c.y);
        await page.waitForSelector('#ctxmenu', { state: 'hidden' });
        await page.waitForFunction(() => !document.getElementById('ui').classList.contains('is-modal'), null, { polling: 100 });
        assert.ok((await wheelOverPage(page)) > 0);
      });
    });
  });

  it('MODAL-T2: the drawer of the narrow vertical layout', async () => {
    await withShellTest(
      { loadPath: '/tall', contextOptions: { viewport: { width: 420, height: 700 } }, settingsOverrides: { tabLayout: 'vertical' } },
      async (page) => {
        await withFailureArtifacts('MODAL-T2', page, async () => {
          await page.click('#tabs-btn');
          await page.waitForFunction(() => document.getElementById('ui').classList.contains('is-modal'), null, { polling: 100 });
          await page.mouse.click(400, 400); // on the backdrop
          await page.waitForFunction(() => !document.getElementById('ui').classList.contains('is-modal'), null, { polling: 100 });
          assert.ok((await wheelOverPage(page)) > 0);
        });
      }
    );
  });
});
