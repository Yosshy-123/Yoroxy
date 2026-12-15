/*
 * Visual regression coverage (V-01..V-10).
 *
 * Two complementary techniques are used:
 *   - Numeric layout assertions (assert-layout.mjs) for specific layout
 *     invariants: symmetric vertical-sidebar padding and a settings radio
 *     button centered on its row. These are deterministic and don't depend
 *     on font rendering. V-03 also injects deliberately broken CSS and
 *     checks that the same assertions detect the breakage.
 *   - Pixel screenshot diffing (visual.mjs) as a general safety net across
 *     the main screens/themes/layouts, catching anything the numeric
 *     checks don't specifically look for.
 *
 * Every context pins reducedMotion and deviceScaleFactor so screenshots
 * do not depend on the host's animation or display-scaling settings, and
 * scroll/drawer waits poll the resulting layout state instead of sleeping
 * for a fixed duration.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import { assertCentered, assertSymmetricPadding } from '../support/assert-layout.mjs';
import { assertScreenshotMatches, pinFonts } from '../support/visual.mjs';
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
  it('V-01: New Tab, horizontal layout, light and dark', async () => {
    covers('V-01', ['VISUAL-REGRESSION']);
    for (const scheme of ['light', 'dark']) {
      await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 }, colorScheme: scheme }) }, async (page) => {
        await withFailureArtifacts(`V-01-${scheme}`, page, async () => {
          await page.click('#new-tab-btn');
          await assertScreenshotMatches(page, `newtab-horizontal-${scheme}`);
        });
      });
    }
  });

  it('V-02: Version page, light and dark', async () => {
    covers('V-02', ['VISUAL-REGRESSION']);
    for (const scheme of ['light', 'dark']) {
      await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 }, colorScheme: scheme }) }, async (page) => {
        await withFailureArtifacts(`V-02-${scheme}`, page, async () => {
          await page.click('#address');
          await page.fill('#address', 'yoroxy://version');
          await page.press('#address', 'Enter');
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getActive().internalName === 'version' && !window.Yoroxy.shell.tabs.getActive().loading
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
          });
          await screenshot(page, `version-${scheme}`);
        });
      });
    }
  });

  it('V-03: numeric layout checks pass on the shipped CSS and detect injected breakage', async () => {
    covers('V-03', ['VISUAL-REGRESSION']);
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-03', page, async () => {
        // --- Sidebar padding: the vertical tab bar's left and right gaps
        // around the new-tab button are equal. The bar's edge is an inset
        // box-shadow, which takes no layout width; a border-right takes
        // 1px and makes the right gap 1px wider than the left. Injecting
        // that broken rule must make this exact assertion fail, which is
        // what gives the check teeth.
        await page.evaluate(() => window.Yoroxy.settings.setTabLayout('vertical'));
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical');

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
        let breakageCaught = false;
        try {
          await assertSymmetricPadding(await page.$('#tabbar'), await page.$('#new-tab-btn'), 'x', 0.5);
        } catch (err) {
          breakageCaught = true;
        }
        assert.ok(breakageCaught, 'injecting a border-right on the sidebar should break the symmetry check');
        await brokenStyle.evaluate((el) => el.remove());

        // Removing the injected rule restores a passing state.
        await assertSymmetricPadding(await page.$('#tabbar'), await page.$('#new-tab-btn'), 'x', 0.5);

        // --- Radio centering: a settings search-engine radio button is
        // vertically centered against its two-line (name + URL) label.
        // Injecting a vertical offset must fail the centering check.
        await page.click('#settings-btn');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'settings' && !window.Yoroxy.shell.tabs.getActive().loading
        );
        const frame = await activeFrame(page);
        const radio = await frame.$('#engine-list .engine:first-child input');
        const mainBox = await frame.$('#engine-list .engine:first-child .engine-main');
        await assertCentered(radio, mainBox, 'y', 0.5, 'the default-engine radio should be centered on its row');

        const brokenStyle2 = await frame.addStyleTag({
          content: '.engine-main input { position: relative; top: -10px; }',
        });
        let breakageCaught2 = false;
        try {
          await assertCentered(radio, mainBox, 'y', 0.5);
        } catch (err) {
          breakageCaught2 = true;
        }
        assert.ok(breakageCaught2, 'a 10px vertical offset on the radio should fail the centering check');
        await brokenStyle2.evaluate((el) => el.remove());
        await assertCentered(radio, mainBox, 'y', 0.5);
      });
    });
  });

  it('V-04: narrow (375px) vertical-layout drawer, closed and open', async () => {
    covers('V-04', ['VISUAL-REGRESSION']);
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 375, height: 700 } }), settingsOverrides: { tabLayout: 'vertical' } }, async (page) => {
      await withFailureArtifacts('V-04', page, async () => {
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical');
        // Closed state: no drawer attribute and the tab bar fully
        // off-screen, so the screenshot cannot catch it mid-slide.
        await page.ui.waitForFunction(() => {
          const rect = document.querySelector('.tabbar').getBoundingClientRect();
          return !document.documentElement.hasAttribute('data-drawer-open') && rect.right <= 0.5;
        });
        await screenshot(page, 'narrow-drawer-closed');
        await page.click('#tabs-btn');
        // Open state: the drawer attribute is set and the tab bar has
        // finished sliding in (its left edge is at the viewport edge).
        await page.ui.waitForFunction(() => {
          const rect = document.querySelector('.tabbar').getBoundingClientRect();
          return document.documentElement.hasAttribute('data-drawer-open') && rect.left >= -0.5;
        });
        await assertScreenshotMatches(page, 'narrow-drawer-open');
      });
    });
  });

  it('V-05: many tabs (10+) on the horizontal strip stay legible (no overlap)', async () => {
    covers('V-05', ['VISUAL-REGRESSION']);
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-05', page, async () => {
        for (let i = 0; i < 12; i++) await page.click('#new-tab-btn');
        const rects = await page.$$eval('.tab', (els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })));
        for (let i = 1; i < rects.length; i++) {
          assert.ok(rects[i].left >= rects[i - 1].left, 'tabs must stay left-to-right ordered, not overlap/reorder visually');
        }
        await screenshot(page, 'many-tabs-horizontal');
      });
    });
  });

  it('V-06: the two error pages (not found, unsupported scheme)', async () => {
    covers('V-06', ['VISUAL-REGRESSION']);
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-06', page, async () => {
        const cases = [
          ['yoroxy://foo', 'error-not-found'],
          ['javascript:alert(1)', 'error-unsupported-scheme'],
        ];
        for (const [input, name] of cases) {
          await page.click('#address');
          await page.fill('#address', input);
          await page.press('#address', 'Enter');
          await page.waitForFunction(() => window.Yoroxy.shell.tabs.getActive().kind === 'internal' && !window.Yoroxy.shell.tabs.getActive().loading);
          await screenshot(page, name);
        }
      });
    });
  });
  it('V-07: History, Bookmarks, and Downloads pages', async () => {
    covers('V-07', ['VISUAL-REGRESSION']);
    await withShellTest({ contextOptions: stableContext({ viewport: { width: 1200, height: 800 } }) }, async (page) => {
      await withFailureArtifacts('V-07', page, async () => {
        for (const name of ['history', 'bookmarks', 'downloads']) {
          await page.click('#address');
          await page.fill('#address', `yoroxy://${name}`);
          await page.press('#address', 'Enter');
          await page.waitForFunction(
            (n) => window.Yoroxy.shell.tabs.getActive().internalName === n &&
              !window.Yoroxy.shell.tabs.getActive().loading,
            name,
          );
          await screenshot(page, `${name}-page`);
        }
      });
    });
  });

  it('V-08: a pinned tab and a muted tab on the horizontal strip', async () => {
    covers('V-08', ['VISUAL-REGRESSION', 'FR-TAB-17', 'FR-TAB-18']);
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
            document.querySelector('.tab:nth-child(2) .tab-audio:not([hidden])'));
          await screenshot(page, 'pinned-and-muted-tabs');
        });
      }
    );
  });
  it('V-09: the main menu Zoom row and the address-bar zoom button at 125%', async () => {
    covers('V-09', ['VISUAL-REGRESSION', 'FR-TAB-19']);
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
            () => window.Yoroxy.shell.tabs.getActive().zoom === 125);
          // Pin the fonts before opening the menu: it is placed
          // for the width it has when it opens.
          await pinFonts(page);
          await page.click('#menu-btn');
          await page.ui.waitForFunction(() =>
            document.querySelector('#ctxmenu .ctx-zoom-percent') &&
            document.querySelector('#ctxmenu .ctx-zoom-percent')
              .textContent === '125%' &&
            !document.getElementById('zoom-btn').hidden);
          await screenshot(page, 'main-menu-zoom');
        });
      }
    );
  });
  it('V-10: the find bar at the top right, with a count', async () => {
    covers('V-10', ['VISUAL-REGRESSION', 'FR-TAB-20']);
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
              !document.getElementById('find-bar').hidden);
          await pinFonts(page);
          await screenshot(page, 'find-bar');
        });
      }
    );
  });
});
