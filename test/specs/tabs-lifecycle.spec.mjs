/*
 * Tab creation, activation, closing, the configurable tab limit, background-tab
 * polling and favicon handling.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  tabsInfo,
  activeFrame,
  frameOf,
  waitForTabCount,
  loadFixturePath,
  seedSavedSession,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';
import { browserEngineName } from '../support/browser.mjs';

describe('tab lifecycle', () => {
  it('T-08: switching away and back preserves in-page state (no reload of background tabs)', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-08', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#new-tab-btn');
        await page.click('.tab:nth-child(1)');
        const f1 = await activeFrame(page);
        await f1.evaluate(() => { window.__marker = 42; });
        await page.click('.tab:nth-child(2)');
        await page.click('.tab:nth-child(1)');
        const f1again = await activeFrame(page);
        assert.equal(await f1again.evaluate(() => window.__marker), 42);
      });
    });
  });

  it('T-09 / T-42: closing a tab activates the right neighbour, or the left one if there is none', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-09_T-42', page, async () => {
        await page.click('#new-tab-btn'); // tab-2
        await page.click('#new-tab-btn'); // tab-3
        await page.click('#new-tab-btn'); // tab-4
        let tabs = await tabsInfo(page);
        assert.equal(tabs.length, 4);

        // Close the 2nd tab (index 1) while a right neighbour (3rd) exists.
        await page.click('.tab:nth-child(2)');
        await page.click('.tab:nth-child(2) .tab-close');
        await waitForTabCount(page, 3);
        tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the right neighbour should now be active');

        // Close the last (rightmost) tab: only a left neighbour exists.
        await page.click('.tab:last-child');
        await page.click('.tab:last-child .tab-close');
        await waitForTabCount(page, 2);
        tabs = await tabsInfo(page);
        assert.ok(tabs[tabs.length - 1].active, 'the left neighbour should now be active');

        // Close down to the very last tab: it is replaced by a fresh New Tab.
        await page.click('.tab:last-child .tab-close');
        await page.click('.tab:last-child .tab-close');
        await waitForTabCount(page, 1);
        tabs = await tabsInfo(page);
        assert.equal(tabs[0].kind, 'internal');
        assert.equal(tabs[0].title, 'New Tab');
      });
    });
  });

  it('T-10 / T-53 / T-54: the fixed tab limit of 100 is enforced for UI clicks and scripted opens alike, and is re-evaluated after closing', async () => {
    // The limit is fixed at 100, not a setting, so reaching it
    // means opening 100 tabs; the button's own click handler
    // is driven in-page, the same path a pointer click takes.
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-10_T-53_54', page, async () => {
        // T-10: UI-driven creation stops exactly at the limit and
        // shows the toast naming it.
        await page.ui.evaluate(() => {
          const btn = document.getElementById('new-tab-btn');
          for (let i = 0; i < 105; i++) btn.click();
        });
        let tabs = await tabsInfo(page);
        assert.equal(tabs.length, 100);
        assert.match(await page.textContent('#toasts'), /Tab limit reached \(100\)/);

        // T-54: closing one tab frees exactly one slot (limit is evaluated
        // against the current count, not a one-time flag).
        await page.click('.tab:last-child .tab-close');
        assert.equal((await tabsInfo(page)).length, 99);
        await page.click('#new-tab-btn');
        assert.equal((await tabsInfo(page)).length, 100);

        // T-53: a script-initiated window.open() from a proxied page is
        // subject to the very same limit.
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.click('#open'); // one user-activated window.open()
        // We were already at the limit before navigating this tab away
        // from newtab, so the fixture page itself occupies one slot;
        // the click above must therefore be rejected. Proving that
        // absence has no positive DOM condition to wait on, so poll the
        // count unchanged over the window.
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 300,
          expected: 100,
          message: 'window.open() must not exceed the tab limit',
        });
        assert.equal((await tabsInfo(page)).length, 100, 'must not exceed the limit via window.open()');

        // Positive control for the window above (an unproven
        // constant, see support/stable.mjs): with a slot freed,
        // the same click does open a tab, so the rejection above
        // was the limit and not a dead click path. The freed slot
        // is the first tab (activated first: a background tab's
        // close button is not clickable), then back to the fixture
        // tab, which stands last.
        await page.click('.tab:first-child');
        await page.click('.tab:first-child .tab-close');
        await waitForTabCount(page, 99);
        await page.click('.tab:last-child');
        const frameAgain = await activeFrame(page);
        await frameAgain.click('#open');
        await waitForTabCount(page, 100);
      });
    });
  });

  it('T-55b: one user gesture only ever opens one tab, independent of the tab-count limit', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-55b', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.click('#spawn'); // fires window.open() 50 times synchronously
        // Proving "only one tab": wait for the one tab the click may
        // open, then poll the count unchanged while the rest of the loop
        // and its rejections play out.
        await waitForTabCount(page, 2);
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 800,
          expected: 2,
          message: 'one click must open at most one tab',
        });
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, 2, 'only one tab should be opened for the whole click, well under the tab limit');
      });
    });
  });

  it('T-56 / T-59: the background poll reflects a background tab title and URL, and activating it refreshes immediately', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-56_T-59', page, async () => {
        await loadFixturePath(page, fixtureBase, '/spa');
        await page.click('#new-tab-btn'); // tab-2 becomes active; tab-1 (SPA) goes to background

        const tab1Id = (await tabsInfo(page))[0].id;
        const bgFrame = await frameOf(page, tab1Id);
        // The tab is genuinely backgrounded (pointer-events:none), so this
        // simulates the page changing itself (e.g. from a timer) rather
        // than a real click, which wouldn't be deliverable to a hidden tab.
        await bgFrame.evaluate(() => {
          history.pushState({}, '', '/spa/route2');
          document.title = 'SPA route2';
        });

        // T-59: switching back to it must reflect the new title immediately,
        // not after waiting out the next poll interval.
        await page.click('.tab:nth-child(1)');
        let tabs = await tabsInfo(page);
        assert.equal(tabs[0].title, 'SPA route2');
        assert.ok(tabs[0].url.endsWith('/spa/route2'));

        // T-56: backgrounded again, a title/URL change the page
        // makes itself is picked up by the background poll while
        // the tab stays in the background - the other tab is
        // still the active one when the new title lands, so no
        // activation refresh can be what reflected it. The
        // cadence itself is not timed (that would race the poll
        // timer); the condition wait is the claim.
        await page.click('.tab:nth-child(2)');
        await bgFrame.evaluate(() => {
          history.pushState({}, '', '/spa/route3');
          document.title = 'SPA route3';
        });
        tabs = await pollUntil(
          () => tabsInfo(page),
          (all) => {
            const bg = all.find((t) => t.id === tab1Id);
            const active = all.find((t) => t.active);
            return bg && bg.title === 'SPA route3' &&
              bg.url.endsWith('/spa/route3') && active && active.id !== tab1Id;
          },
          { timeoutMs: 15000, message: 'the background poll reflects a background tab title and URL' },
        );
        assert.equal(tabs.find((t) => t.id === tab1Id).title, 'SPA route3');
      });
    });
  });

  it('T-57: a page with no <link rel=icon> gets the site /favicon.ico as its tab icon, and an icon added or switched after load takes over', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-57', page, async () => {
        // /p2 has no <link rel=icon>, so the tab falls back to fetching
        // /favicon.ico — which this fixture serves as a real PNG. This is
        // the success path; T-58 covers the non-image-response failure path.
        await loadFixturePath(page, fixtureBase, '/p2');
        await page.waitForFunction(
          () => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t.favicon && t.favicon.startsWith('data:image/');
          },
          null,
          { timeout: 15000, polling: 100 }
        );
        assert.ok(await page.$('.tab.is-active .tab-favicon img'));

        /* An icon a script adds after load, and then switches,
         * is the tab's icon from then on. The fixture's blue and
         * green icons are told apart from the red fallback by
         * their bytes. */
        const BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgP';
        const GREEN = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgOMEA';
        const iconIs = (mark) => page.waitForFunction(
          (m) => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t.favicon && t.favicon.includes(m);
          },
          mark,
          { timeout: 15000, polling: 100 }
        );
        await loadFixturePath(page, fixtureBase, '/heavy-probe');
        const frame = await activeFrame(page);
        await frame.click('#add-icon');
        await iconIs(BLUE);
        await frame.click('#switch-icon');
        await iconIs(GREEN);
      });
    });
  });

  it('T-58: a non-image response at the favicon URL falls back to the generic icon, not a broken image', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-58', page, async () => {
        await loadFixturePath(page, fixtureBase, '/xss-favicon'); // <link rel=icon href="/large-favicon.bin">
        // No positive signal is exposed for "the fetch attempt gave up",
        // so poll the favicon state over the window the failing fetch
        // needs to resolve: the tab must never end up with a favicon.
        await assertStable(
          async () => [(await tabsInfo(page))[0].favicon, !!(await page.$('.tab.is-active .tab-favicon img'))],
          { windowMs: 1200, expected: [null, false], message: 'a non-image favicon must fall back to the globe' }
        );
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].favicon, null);
        // And the tab strip must show the generic globe icon, not an <img>.
        assert.equal(await page.$('.tab.is-active .tab-favicon img'), null);
      });
    });
  });

  it('T-102: an inactive tab runs no requestAnimationFrame callbacks, its timers keep running, and activation resumes the callbacks', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-102', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const tab1Id = (await tabsInfo(page))[0].id;
        const frame = await frameOf(page, tab1Id);
        // The rendering-lifecycle claim container.css makes for
        // content-visibility:hidden on .tab-frame, measured in
        // the page itself: a rAF loop and a timer, both counted.
        // (Media playback continuing in a background tab is
        // NEW-T24's claim, not repeated here.)
        await frame.evaluate(() => {
          window.__rafCount = 0;
          window.__timerCount = 0;
          const step = () => {
            window.__rafCount += 1;
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
          setInterval(() => { window.__timerCount += 1; }, 50);
        });
        const counts = () => frame.evaluate(() => [window.__rafCount, window.__timerCount]);
        // Positive control while active: both advance, so a
        // frozen rAF count below is the inactive state, not a
        // loop that never ran.
        const [rafActive] = await counts();
        await pollUntil(counts, ([raf]) => raf > rafActive,
          { message: 'requestAnimationFrame runs while the tab is active' });

        await page.click('#new-tab-btn');
        // Let any callback already queued for the frame that
        // deactivated it land, then hold the window: the timer
        // advancing over it proves time passed in the page while
        // no rAF callback ran.
        const [, timerSettle] = await counts();
        await pollUntil(counts, ([, timer]) => timer >= timerSettle + 6,
          { message: 'the inactive tab timer is running' });
        const [rafBefore, timerBefore] = await counts();
        await pollUntil(counts, ([, timer]) => timer >= timerBefore + 6,
          { message: 'the inactive tab timer keeps running' });
        const [rafAfter] = await counts();
        assert.equal(rafAfter, rafBefore,
          'no requestAnimationFrame callback runs while the tab is inactive');

        await page.click('.tab:nth-child(1)');
        await pollUntil(counts, ([raf]) => raf > rafAfter,
          { message: 'requestAnimationFrame resumes when the tab is active again' });
      });
    });
  });

  it('T-103: closing restored and later manual tabs releases their documents while one web tab stays', async () => {
    // Document counters come from CDP, which only Chromium
    // exposes here; the release itself is engine-neutral code.
    // Named, not returned past: a run on another engine fails
    // here instead of passing a test that measured nothing
    // (this file stands outside test/firefox-subset.txt).
    assert.equal(browserEngineName(), 'chromium',
      'T-103 measures document release over CDP, Chromium only');
    const COUNT = 12;
    await withShellTest(
      {
        settingsOverrides: { features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = Array.from({ length: COUNT }, (_, i) => ({
            url: `${fixtureBase}/p1?restored=${i}`,
            title: `Restored ${i}`,
            pinned: false,
          }));
          await seedSavedSession(context, tabs);
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('T-103', page, async () => {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send('HeapProfiler.enable');
          await cdp.send('Performance.enable');
          const measure = async () => {
            await cdp.send('HeapProfiler.collectGarbage');
            await cdp.send('HeapProfiler.collectGarbage');
            const counters = await cdp.send('Memory.getDOMCounters');
            const metrics = await cdp.send('Performance.getMetrics');
            const heap = metrics.metrics.find(
              (m) => m.name === 'JSHeapUsedSize').value;
            return { documents: counters.documents, heap };
          };
          const waitLoaded = (count) => page.waitForFunction(
            (n) => {
              const tabs = window.Yoroxy.shell.tabs.getTabs();
              return tabs.length === n &&
                tabs.every((t) => t.loadState === 'loaded');
            },
            count,
            { timeout: 30000, polling: 100 },
          );
          const closeAllButFirst = () => page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            for (const tab of tabs.getTabs().slice(1)) tabs.close(tab.id);
          });

          // One web tab stays open throughout: closing every web
          // tab masked the retention, because the shared client
          // registries died with the last proxied document.
          await waitLoaded(COUNT);
          const restoredOpen = await measure();
          await closeAllButFirst();
          await waitLoaded(1);
          const restoredClosed = await pollUntil(
            measure,
            (m) => m.documents <= 8,
            {
              timeoutMs: 15000,
              message: 'restored documents release while one web tab stays',
            });
          assert.ok(
            restoredClosed.documents <= restoredOpen.documents - 8,
            `documents fall from ${restoredOpen.documents} to ` +
              `${restoredClosed.documents} after closing restored tabs`);
          assert.ok(restoredClosed.heap < restoredOpen.heap,
            `heap falls from ${restoredOpen.heap} to ${restoredClosed.heap}`);

          // A manual generation after the restored one releases
          // the same way instead of accumulating on top of it.
          await page.evaluate((base) => {
            const tabs = window.Yoroxy.shell.tabs;
            for (let i = 0; i < 12; i++) {
              tabs.createTab({
                target: { kind: 'web', url: `${base}/p1?manual=${i}` },
                active: false,
                origin: 'user',
              });
            }
          }, fixtureBase);
          await waitLoaded(COUNT + 1);
          const manualOpen = await measure();
          await closeAllButFirst();
          await waitLoaded(1);
          const manualClosed = await pollUntil(
            measure,
            (m) => m.documents <= 8,
            {
              timeoutMs: 15000,
              message: 'manual documents release after the restored generation',
            });
          assert.ok(
            manualClosed.documents <= manualOpen.documents - 8,
            `documents fall from ${manualOpen.documents} to ` +
              `${manualClosed.documents} after closing manual tabs`);
          assert.ok(manualClosed.heap < manualOpen.heap,
            `heap falls from ${manualOpen.heap} to ${manualClosed.heap}`);
        });
      },
    );
  });
});
