/*
 * Visual regression coverage (V-01..V-11).
 *
 * Two complementary techniques are used:
 *   - Numeric layout assertions (assert-layout.mjs) for specific layout
 *     invariants: symmetric vertical-sidebar padding and a settings radio
 *     button centered on its row. These are deterministic and don't depend
 *     on font rendering. V-03 also injects deliberately broken CSS and
 *     checks that the same assertions detect the breakage.
 *   - Pixel screenshot diffing (visual.mjs) over exactly the screens
 *     below, catching anything the numeric checks don't specifically
 *     look for there: New Tab (horizontal, light and dark) and the
 *     Version page (light and dark); the narrow vertical-layout
 *     drawer, closed and open; many tabs and a pinned-plus-muted pair
 *     on the horizontal strip; the two error pages; History,
 *     Bookmarks, and Downloads; the main menu's Zoom row; the
 *     find bar; and the bookmarks bar populated past its width,
 *     the rest behind >>. That is the whole screenshot scope -
 *     there is no
 *     baseline for, among others, Settings, the vertical layout at
 *     ordinary width, a dark theme for any screen but New Tab and
 *     Version, dialogs, context menus, or toasts, so a layout break
 *     confined to one of those is not caught here.
 *
 * Every context pins reducedMotion and deviceScaleFactor so screenshots
 * do not depend on the host's animation or display-scaling settings, and
 * scroll/drawer waits poll the resulting layout state instead of sleeping
 * for a fixed duration.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import { assertCentered, assertSymmetricPadding } from '../support/assert-layout.mjs';
import { assertScreenshotCoverage, assertScreenshotMatches, pinFonts } from '../support/visual.mjs';
import { activeFrame, loadFixturePath, withShellTest } from '../support/shell.mjs';

/** Context options that keep screenshots identical across hosts. */
const stableContext = (options = {}) => ({ ...options, reducedMotion: 'reduce', deviceScaleFactor: 1 });

/*
 * Every screenshot uses the default 1% diff allowance: the fonts are
 * pinned to the bundled subsets (see support/visual.mjs), so glyph
 * rendering does not vary by host and no screenshot needs a wider
 * allowance.
 */
const screenshot = (page, name) => assertScreenshotMatches(page, name);

describe('visual regression', () => {
  // The baselines on disk are exactly the screenshots this file
  // took (support/visual.mjs): deleting a screenshot call, or
  // every one of them, fails here instead of leaving an orphan
  // baseline no check names.
  after(() => assertScreenshotCoverage());

  it('V-01: New Tab, horizontal layout, light and dark', async () => {
    for (const { scheme, failureArtifact } of [
      { scheme: 'light', failureArtifact: 'V-01-light' },
      { scheme: 'dark', failureArtifact: 'V-01-dark' },
    ]) {
      await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 }, colorScheme: scheme }) }, async (page) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          await page.click('#new-tab-btn');
          // The click only starts the tab: wait for its page to
          // finish loading, or the shot can catch the tab still
          // blank under load and diff against the baseline for a
          // reason that is timing, not layout.
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getActive().internalName === 'newtab' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
          );
          await assertScreenshotMatches(page, `newtab-horizontal-${scheme}`);
        });
      });
    }
  });

  it('V-02: Version page, light and dark', async () => {
    for (const { scheme, failureArtifact } of [
      { scheme: 'light', failureArtifact: 'V-02-light' },
      { scheme: 'dark', failureArtifact: 'V-02-dark' },
    ]) {
      await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 }, colorScheme: scheme }) }, async (page) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          await page.click('#address');
          await page.fill('#address', 'yoroxy://version');
          await page.press('#address', 'Enter');
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getActive().internalName === 'version' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
          );
          const frame = await activeFrame(page);
          // Pin the test fonts before scrolling: pinning swaps glyph
          // metrics and changes the content height, so a scroll offset
          // chosen with host fonts lands elsewhere once pinned.
          await pinFonts(page);
          // Scroll to the very bottom: a fixed end position, unlike
          // scrollIntoView({ block: 'center' }), whose resting offset
          // depends on how much content fits and varies by host.
          await frame.evaluate(() => {
            const scroller = document.scrollingElement;
            scroller.scrollTop = scroller.scrollHeight;
          });
          await frame.waitForFunction(() => {
            const scroller = document.scrollingElement;
            const previousTop = window.__settingsScrollTop;
            window.__settingsScrollTop = scroller.scrollTop;
            return (
              previousTop !== undefined &&
              scroller.scrollTop === previousTop &&
              scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 &&
              document.getElementById('about-version').getBoundingClientRect().top < window.innerHeight
            );
          }, null, { polling: 100 });
          await screenshot(page, `version-${scheme}`);
        });
      });
    }
  });

  it('V-03: numeric layout checks pass on the shipped CSS and detect injected breakage', async () => {
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-03', page, async () => {
        // --- Sidebar padding: the vertical tab bar's left and right gaps
        // around the new-tab button are equal. The bar's edge is an inset
        // box-shadow, which takes no layout width; a border-right takes
        // 1px and makes the right gap 1px wider than the left. Injecting
        // that broken rule must make this exact assertion fail, which is
        // what gives the check teeth.
        await page.evaluate(() => window.Yoroxy.settings.setTabLayout('vertical'));
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });

        await assertSymmetricPadding(
          await page.$('#tabbar'),
          await page.$('#new-tab-btn'),
          'x',
          0.5,
          'vertical sidebar left/right padding must be symmetric'
        );

        const brokenStyle = await page.ui.addStyleTag({
          content: 'html[data-tab-layout="vertical"] .tabbar { box-shadow: none !important; border-right: 1px solid rgba(0,0,0,0.3) !important; }',
        });
        let breakageError = null;
        try {
          await assertSymmetricPadding(await page.$('#tabbar'), await page.$('#new-tab-btn'), 'x', 0.5);
        } catch (err) {
          breakageError = err;
        }
        assert.ok(
          breakageError instanceof assert.AssertionError
            && /asymmetric .* padding/.test(breakageError.message),
          `injecting a border-right on the sidebar should break the symmetry check, got: ${breakageError}`
        );
        await brokenStyle.evaluate((el) => el.remove());

        // Removing the injected rule restores a passing state.
        await assertSymmetricPadding(await page.$('#tabbar'), await page.$('#new-tab-btn'), 'x', 0.5);

        // --- Radio centering: a settings search-engine radio button is
        // vertically centered against its two-line (name + URL) label.
        // Injecting a vertical offset must fail the centering check.
        await page.click('#settings-btn');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'settings' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
        );
        const frame = await activeFrame(page);
        const radio = await frame.$('#engine-list .engine:first-child input');
        const mainBox = await frame.$('#engine-list .engine:first-child .engine-main');
        await assertCentered(radio, mainBox, 'y', 0.5, 'the default-engine radio should be centered on its row');

        const brokenStyle2 = await frame.addStyleTag({
          content: '.engine-main input { position: relative; top: -10px; }',
        });
        let breakageError2 = null;
        try {
          await assertCentered(radio, mainBox, 'y', 0.5);
        } catch (err) {
          breakageError2 = err;
        }
        assert.ok(
          breakageError2 instanceof assert.AssertionError
            && /centers differ on y-axis/.test(breakageError2.message),
          `a 10px vertical offset on the radio should fail the centering check, got: ${breakageError2}`
        );
        await brokenStyle2.evaluate((el) => el.remove());
        await assertCentered(radio, mainBox, 'y', 0.5);
      });
    });
  });

  it('V-04: narrow (375px) vertical-layout drawer, closed and open', async () => {
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 375, height: 700 } }), settingsOverrides: { tabLayout: 'vertical' } }, async (page) => {
      await withFailureArtifacts('V-04', page, async () => {
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });
        // Closed state: no drawer attribute and the tab bar fully
        // off-screen, so the screenshot cannot catch it mid-slide.
        await page.ui.waitForFunction(() => {
          const rect = document.querySelector('.tabbar').getBoundingClientRect();
          return !document.documentElement.hasAttribute('data-drawer-open') && rect.right <= 0.5;
        }, null, { polling: 100 });
        await screenshot(page, 'narrow-drawer-closed');
        await page.click('#tabs-btn');
        // Open state: the drawer attribute is set and the tab bar has
        // finished sliding in (its left edge is at the viewport edge).
        await page.ui.waitForFunction(() => {
          const rect = document.querySelector('.tabbar').getBoundingClientRect();
          return document.documentElement.hasAttribute('data-drawer-open') && rect.left >= -0.5;
        }, null, { polling: 100 });
        await assertScreenshotMatches(page, 'narrow-drawer-open');
      });
    });
  });

  it('V-05: many tabs (10+) on the horizontal strip stay legible (no overlap)', async () => {
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-05', page, async () => {
        for (let i = 0; i < 12; i++) await page.click('#new-tab-btn');
        const rects = await page.$$eval('.tab', (els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })));
        assert.equal(rects.length, 13, 'the initial tab plus the 12 opened above');
        for (let i = 1; i < rects.length; i++) {
          assert.ok(
            rects[i].left >= rects[i - 1].right,
            `tab ${i} must not overlap tab ${i - 1}: left=${rects[i].left} previous right=${rects[i - 1].right}`
          );
        }
        await screenshot(page, 'many-tabs-horizontal');
      });
    });
  });

  it('V-06: the two error pages (not found, unsupported scheme)', async () => {
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-06', page, async () => {
        const cases = [
          ['yoroxy://foo', 'error-not-found', 'yoroxy://foo'],
          ['javascript:alert(1)', 'error-unsupported-scheme', 'javascript'],
        ];
        for (const [input, name, shown] of cases) {
          await page.click('#address');
          await page.fill('#address', input);
          await page.press('#address', 'Enter');
          // This case's error page, named by its tab URL and the
          // text it shows: the previous case's error page (and the
          // New Tab page before the first) is already an internal
          // tab that is not loading.
          await page.waitForFunction(() => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t.internalName === 'error' && t.loadState !== 'loading';
          }, null, { polling: 100 });
          await pollUntil(
            async () => {
              const frame = await activeFrame(page);
              return frame.evaluate(() => document.body?.innerText ?? '')
                .catch(() => '');
            },
            (text) => text.includes(shown),
            {
              timeoutMs: 15000,
              pollMs: 250,
              message: `error page for ${input} shows ${JSON.stringify(shown)}`,
            },
          );
          await screenshot(page, name);
        }
      });
    });
  });
  it('V-07: History, Bookmarks, and Downloads pages', async () => {
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('V-07', page, async () => {
        const openPage = async (name) => {
          await page.click('#address');
          await page.fill('#address', `yoroxy://${name}`);
          await page.press('#address', 'Enter');
          await page.waitForFunction(
            (n) => window.Yoroxy.shell.tabs.getActive().internalName === n &&
              window.Yoroxy.shell.tabs.getActive().loadState !== 'loading',
            name, { polling: 100 },
          );
          return activeFrame(page);
        };
        // History with a stack to show: a web tab stepped
        // back from Page 3 to Page 2, so the shot carries
        // the Forward and Back headings, the entry count,
        // the current page's tint and chip, the timeline,
        // and a web entry's site name - the state the page
        // exists for, not an empty list. The fixture port
        // in the site names varies by run; its digits are
        // far inside the diff allowance.
        await loadFixturePath(page, fixtureBase, '/');
        await loadFixturePath(page, fixtureBase, '/p2');
        await loadFixturePath(page, fixtureBase, '/p3');
        await page.click('#back-btn');
        await page.waitForFunction(
          (want) => window.Yoroxy.shell.tabs.getActive().url === want &&
            window.Yoroxy.shell.tabs.getActive().loadState !== 'loading',
          `${fixtureBase}/p2`, { polling: 100 },
        );
        await page.click('#new-tab-btn');
        const history = await openPage('history');
        await history.waitForFunction(() => {
          const text = document.getElementById('history-list')
            ?.textContent ?? '';
          return text.includes('Forward') && text.includes('Back') &&
            text.includes('Page 3') && text.includes('Current page');
        }, null, { polling: 100 });
        await screenshot(page, 'history-page');
        // Downloads, empty as it stands before the seeding
        // below puts bookmarks on the bar.
        await openPage('downloads');
        await screenshot(page, 'downloads-page');
        // Bookmarks with a folder and rows standing: the
        // tree, the folder row, and a bookmark row with
        // its actions, instead of the empty state alone.
        // Pin the fonts before seeding, as V-11 does: the
        // bar's layout is judged from item widths when the
        // list lands.
        await pinFonts(page);
        await page.evaluate(() => {
          const S = window.Yoroxy.settings;
          S.createBookmarkFolder('Reading', null, 'reading');
          S.addBookmark('https://example.com/alpha', 'Alpha', 'reading');
          S.addBookmark('https://example.com/beta', 'Beta', 'reading');
          S.addBookmark('https://example.com/gamma', 'Gamma', null);
        });
        const bookmarks = await openPage('bookmarks');
        await bookmarks.waitForFunction(() => {
          const text = document.getElementById('bookmark-list')
            ?.textContent ?? '';
          return text.includes('Reading') && text.includes('Gamma');
        }, null, { polling: 100 });
        await screenshot(page, 'bookmarks-page');
      });
    });
  });

  it('V-08: a pinned tab and a muted tab on the horizontal strip', async () => {
    await withShellTest(
      {
        contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }),
        loadPath: '/p2',
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('V-08', page, async () => {
          await page.click('#new-tab-btn');
          // A second origin (localhost for 127.0.0.1), so muting
          // its site does not mute the pinned tab's site too.
          await loadFixturePath(
            page, fixtureBase.replace('127.0.0.1', 'localhost'), '/p3');
          await page.click('#new-tab-btn');
          // Pin the first tab, mute the second site: the strip
          // shows the icon-only pin and the muted speaker.
          await page.locator('.tab:nth-child(1)').click({ button: 'right' });
          await page.click('#ctxmenu button:has-text("Pin tab")');
          await page.locator('.tab:nth-child(2)').click({ button: 'right' });
          await page.click('#ctxmenu button:has-text("Mute site")');
          await page.ui.waitForFunction(() =>
            document.querySelector('.tab.is-pinned') &&
            document.querySelector('.tab:nth-child(2) .tab-audio:not([hidden])'), null, { polling: 100 });
          await screenshot(page, 'pinned-and-muted-tabs');
        });
      }
    );
  });
  it('V-09: the main menu Zoom row and the address-bar zoom button at 125%', async () => {
    await withShellTest(
      {
        contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }),
        loadPath: '/p2',
      },
      async (page) => {
        await withFailureArtifacts('V-09', page, async () => {
          await page.click('#address');
          await page.keyboard.press('Control+Equal');
          await page.keyboard.press('Control+Equal');
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getActive().zoom === 125, null, { polling: 100 });
          // Pin the fonts before opening the menu: it is placed
          // for the width it has when it opens.
          await pinFonts(page);
          await page.click('#menu-btn');
          await page.ui.waitForFunction(() =>
            document.querySelector('#ctxmenu .ctx-zoom-percent') &&
            document.querySelector('#ctxmenu .ctx-zoom-percent')
              .textContent === '125%' &&
            !document.getElementById('zoom-btn').hidden, null, { polling: 100 });
          await screenshot(page, 'main-menu-zoom');
        });
      }
    );
  });
  it('V-10: the find bar at the top right, with a count', async () => {
    await withShellTest(
      {
        contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }),
        loadPath: '/find',
      },
      async (page) => {
        await withFailureArtifacts('V-10', page, async () => {
          await page.click('#address');
          await page.keyboard.press('Control+f');
          await page.keyboard.type('needle');
          await page.ui.waitForFunction(
            () => document.getElementById('find-count').textContent === '1/6' &&
              !document.getElementById('find-bar').hidden, null, { polling: 100 });
          await pinFonts(page);
          await screenshot(page, 'find-bar');
        });
      }
    );
  });

  it('V-11: the bookmarks bar populated past its width', async () => {
    await withShellTest(
      { contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) },
      async (page) => {
        await withFailureArtifacts('V-11', page, async () => {
          // Pin the fonts before seeding: how many bookmarks
          // fit is judged from their widths when the list
          // lands, and the bar's ResizeObserver watches the
          // bar, not the items - pinning after seeding would
          // swap glyph metrics without re-laying the bar out,
          // so the count in the shot would be the host font's.
          await pinFonts(page);
          // Fixed titles and addresses, seeded oldest first so
          // the bar reads in number order: what the shot shows
          // is the bar's layout, not a fixture port.
          await page.evaluate(() => {
            for (let i = 11; i >= 0; i--) {
              window.Yoroxy.settings.addBookmark(
                `https://example.com/bookmark-${i}`,
                `Bookmark number ${i} with a long name`);
            }
          });
          await page.waitForSelector('#bookmark-overflow:not([hidden])');
          await screenshot(page, 'bookmarks-bar-overflow');
        });
      }
    );
  });
});
