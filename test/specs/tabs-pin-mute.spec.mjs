/*
 * Pinned tabs (FR-TAB-17) and site mute (FR-TAB-18): the tab menu's
 * Pin tab / Unpin tab and Mute site / Unmute site, the pinned
 * region's ordering and close protection, and the speaker button
 * on a tab playing sound.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  frameOf,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  waitForTabOrder,
  withShellTest,
} from '../support/shell.mjs';

async function openMenuOn(page, nth) {
  await page.locator(`.tab:nth-child(${nth})`).click({ button: 'right' });
}

async function menuItem(page, label) {
  await page.click(`#ctxmenu button:has-text("${label}")`);
}

/* A looping tone in the page, as a media element the page itself
 * added: the audible state must come from the element, and muting
 * must reach it. */
async function startTone(frame) {
  // Audible playback waits for an interaction with the site, as
  // in a browser: click in the page first, as a user would.
  await frame.locator('body').click({ position: { x: 5, y: 5 } });
  await frame.evaluate(async () => {
    const rate = 8000;
    const samples = rate; // one second, looped
    const bytes = new Uint8Array(44 + samples);
    const view = new DataView(bytes.buffer);
    const write = (at, text) => {
      for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
    };
    write(0, 'RIFF'); view.setUint32(4, 36 + samples, true);
    write(8, 'WAVEfmt '); view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate, true);
    view.setUint16(32, 1, true); view.setUint16(34, 8, true);
    write(36, 'data'); view.setUint32(40, samples, true);
    for (let i = 0; i < samples; i++) {
      bytes[44 + i] = 128 + Math.round(60 * Math.sin((2 * Math.PI * 440 * i) / rate));
    }
    const audio = document.createElement('audio');
    audio.id = 'tone';
    audio.loop = true;
    audio.src = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    document.body.appendChild(audio);
    await audio.play();
  });
}

const AUTOPLAY = { browserArgs: ['--autoplay-policy=no-user-gesture-required'] };

describe('pinned tabs', () => {
  it('T-91: Pin tab moves the tab to the front, icon-only; Alt+Arrow and drag stop at the boundary', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-91', page, async () => {
        const before = await tabsInfo(page);
        const [aId, bId, cId] = before.map((t) => t.id);

        // Pin the middle tab from its menu.
        await openMenuOn(page, 2);
        await menuItem(page, 'Pin tab');
        let tabs = await tabsInfo(page);
        assert.deepEqual(tabs.map((t) => t.id), [bId, aId, cId]);
        assert.ok(tabs[0].pinned && !tabs[1].pinned);

        // Icon-only: no visible title, no close button, narrow.
        const pinned = page.locator('.tab.is-pinned');
        assert.equal(await pinned.locator('.tab-title').isVisible(), false);
        assert.equal(await pinned.locator('.tab-close').isVisible(), false);
        const box = await pinned.boundingBox();
        assert.ok(box.width <= 48, `pinned tab is narrow (${box.width}px)`);
        assert.match(
          await pinned.locator('.tab-hit').getAttribute('aria-label'),
          /\(pinned\)/
        );

        // Alt+ArrowLeft on the first unpinned tab cannot cross in.
        await page.locator('.tab-hit').nth(1).focus();
        await page.keyboard.press('Alt+ArrowLeft');
        tabs = await tabsInfo(page);
        assert.deepEqual(tabs.map((t) => t.id), [bId, aId, cId]);

        // Dragging the last tab to the front stops after the pin.
        await page.locator('.tab').nth(2).dragTo(page.locator('.tab').nth(0));
        await waitForTabOrder(page, [bId, cId, aId]);
        tabs = await tabsInfo(page);
        assert.deepEqual(tabs.map((t) => t.id), [bId, cId, aId]);

        // The menu now offers Unpin tab, reachable by keyboard
        // (Shift+F10 on the focused tab); unpinning lands it first
        // among the unpinned tabs.
        await page.locator('.tab-hit').nth(0).focus();
        await page.keyboard.press('Shift+F10');
        await menuItem(page, 'Unpin tab');
        tabs = await tabsInfo(page);
        assert.deepEqual(tabs.map((t) => t.id), [bId, cId, aId]);
        assert.ok(!tabs[0].pinned);
        assert.equal(
          await page.locator('.tab').nth(0).locator('.tab-title').isVisible(),
          true
        );

        // In vertical layout the pinned tab leads the column,
        // still icon-only.
        await openMenuOn(page, 2);
        await menuItem(page, 'Pin tab');
        await page.evaluate(() => window.Yoroxy.settings.setTabLayout('vertical'));
        await page.ui.waitForFunction(() =>
          document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].pinned);
        assert.equal(
          await page.locator('.tab.is-pinned .tab-title').isVisible(), false);
        assert.equal(
          await page.locator('.tab.is-pinned .tab-close').isVisible(), false);
      });
    });
  });

  it('T-92: Alt+W, Delete and middle-click spare a pinned tab; the menu Close and bulk closes behave', async () => {
    await withShellTest({ loadPath: '/p2', extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('T-92', page, async () => {
        await openMenuOn(page, 1);
        await menuItem(page, 'Pin tab');
        let tabs = await tabsInfo(page);
        assert.ok(tabs[0].pinned);
        const pinnedId = tabs[0].id;

        // Activate the pinned tab, then try every incidental close.
        await page.locator('.tab').nth(0).click();
        // Wait until the interface shows the pinned tab selected:
        // Alt+W acts on the tab the interface believes is active.
        await page.ui.waitForFunction(() =>
          document.querySelector('.tab.is-pinned .tab-hit')
            .getAttribute('aria-selected') === 'true', null, { polling: 100 });
        await page.keyboard.press('Alt+w');
        assert.equal((await tabsInfo(page)).length, 3, 'Alt+W spares it');
        await page.locator('.tab-hit').nth(0).focus();
        await page.keyboard.press('Delete');
        assert.equal((await tabsInfo(page)).length, 3, 'Delete spares it');
        await page.locator('.tab').nth(0).click({ button: 'middle' });
        assert.equal((await tabsInfo(page)).length, 3, 'middle-click spares it');

        // Close other tabs from an unpinned tab spares the pin.
        await openMenuOn(page, 2);
        await menuItem(page, 'Close other tabs');
        await waitForTabCount(page, 2);
        tabs = await tabsInfo(page);
        assert.equal(tabs[0].id, pinnedId);
        assert.ok(tabs[0].pinned);

        // The menu's Close tab closes it explicitly, and reopening
        // restores it pinned at the front.
        await openMenuOn(page, 1);
        await menuItem(page, 'Close tab');
        await waitForTabCount(page, 1);
        await page.keyboard.press('Alt+Shift+t');
        await waitForTabCount(page, 2);
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].pinned, 'the reopened tab is pinned again');
      });
    });
  });

  it('T-93: duplicating a pinned tab gives an unpinned copy; the saved session records the pin', async () => {
    await withShellTest(
      {
        loadPath: '/p2',
        settingsOverrides: { features: { sessionRestore: true } },
      },
      async (page) => {
        await withFailureArtifacts('T-93', page, async () => {
          await openMenuOn(page, 1);
          await menuItem(page, 'Pin tab');
          await openMenuOn(page, 1);
          await menuItem(page, 'Duplicate');
          await waitForTabCount(page, 2);
          const tabs = await tabsInfo(page);
          assert.ok(tabs[0].pinned);
          assert.ok(!tabs[1].pinned, 'the copy is not pinned');
          assert.ok(tabs[1].active);
          assert.equal(tabs[1].url, tabs[0].url);

          // The saved session (written as tabs change) names the pin.
          await page.waitForFunction(
            () => {
              try {
                const session = JSON.parse(
                  localStorage.getItem('yoroxy:session')
                );
                return session && session.tabs.length === 2 &&
                  session.tabs[0].pinned === true &&
                  session.tabs[1].pinned === false;
              } catch (err) {
                return false;
              }
            },
            null,
            { timeout: 15000, polling: 100 }
          );
        });
      }
    );
  });
});

describe('site mute', () => {
  it('T-94: a playing tab shows the speaker; clicking it mutes the media, including later and nested media', async () => {
    await withShellTest({ loadPath: '/p2', ...AUTOPLAY }, async (page) => {
      await withFailureArtifacts('T-94', page, async () => {
        const tabs = await tabsInfo(page);
        const frame = await frameOf(page, tabs[0].id);
        await startTone(frame);

        const speaker = page.locator('.tab .tab-audio');
        await speaker.waitFor({ state: 'visible', timeout: 15000 });
        assert.match(await speaker.getAttribute('title'), /^Mute site:/);
        assert.ok((await tabsInfo(page))[0].audible);

        await speaker.click();
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs()[0].muted === true,
          null,
          { timeout: 15000, polling: 100 }
        );
        assert.match(await speaker.getAttribute('title'), /^Unmute site:/);
        assert.equal(
          await frame.evaluate(() => document.getElementById('tone').muted),
          true,
          'the media element itself is muted'
        );

        // The page cannot unmute itself, and media added later -
        // in the page and in a nested frame - is held muted too.
        await frame.evaluate(async () => {
          const tone = document.getElementById('tone');
          tone.muted = false;
          const second = tone.cloneNode();
          second.id = 'tone2';
          document.body.appendChild(second);
          await second.play();
          const nested = document.createElement('iframe');
          nested.id = 'nested';
          document.body.appendChild(nested);
          const doc = nested.contentDocument;
          const inner = doc.createElement('audio');
          inner.id = 'inner';
          inner.loop = true;
          inner.src = tone.src;
          doc.body.appendChild(inner);
          await inner.play();
        });
        await frame.waitForFunction(
          () => document.getElementById('tone').muted &&
            document.getElementById('tone2').muted &&
            document.getElementById('nested')
              .contentDocument.getElementById('inner').muted,
          null,
          { timeout: 15000, polling: 100 }
        );

        // The page mutes tone2 itself while the site mute
        // already holds it muted: no observable change stands
        // for the shell to learn from, but the intent is the
        // page's and the site unmute must not undo it.
        await frame.evaluate(() => {
          document.getElementById('tone2').muted = true;
        });

        // Unmute from the speaker: tone sounds again, tone2
        // stays muted as the page left it.
        await speaker.click();
        await frame.waitForFunction(
          () => !document.getElementById('tone').muted,
          null,
          { timeout: 15000, polling: 100 }
        );
        await frame.waitForTimeout(400);
        assert.equal(
          await frame.evaluate(
            () => document.getElementById('tone2').muted),
          true,
          'media the page muted under the site mute stays muted'
        );
        assert.ok(!(await tabsInfo(page))[0].muted);
        // The page unmuting it itself stands.
        await frame.evaluate(() => {
          document.getElementById('tone2').muted = false;
        });
        await frame.waitForFunction(
          () => !document.getElementById('tone2').muted,
          null,
          { timeout: 15000, polling: 100 }
        );
      });
    });
  });

  it('T-95: the mute belongs to the site: copies start muted, leaving the site unmutes, returning re-mutes', async () => {
    await withShellTest(
      { loadPath: '/p2', ...AUTOPLAY },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('T-95', page, async () => {
          // Mute from the tab menu before any sound plays.
          await openMenuOn(page, 1);
          await menuItem(page, 'Mute site');
          let tabs = await tabsInfo(page);
          assert.ok(tabs[0].muted);
          // The muted speaker shows even while silent.
          await page.locator('.tab .tab-audio')
            .waitFor({ state: 'visible', timeout: 15000 });

          // A duplicate of the site starts muted.
          await openMenuOn(page, 1);
          await menuItem(page, 'Duplicate');
          await waitForTabCount(page, 2);
          tabs = await tabsInfo(page);
          assert.ok(tabs[1].muted && tabs[1].active);

          // Media started on the muted site is silenced.
          const frame = await frameOf(page, tabs[1].id);
          await frame.waitForLoadState('load');
          await startTone(frame);
          await frame.waitForFunction(
            () => document.getElementById('tone').muted,
            null,
            { timeout: 15000, polling: 100 }
          );

          // Leaving the site unmutes the tab; coming back re-mutes.
          await typeAddress(page, 'yoroxy://newtab');
          await page.waitForFunction(
            () => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && tab.loadState !== 'loading' && tab.muted === false;
            },
            null,
            { timeout: 15000, polling: 100 }
          );
          await loadFixturePath(page, fixtureBase, '/p3');
          tabs = await tabsInfo(page);
          assert.ok(tabs[1].muted, 'the site is still muted on return');

          // Unmute site from the menu clears it for every tab.
          await openMenuOn(page, 2);
          await menuItem(page, 'Unmute site');
          tabs = await tabsInfo(page);
          assert.ok(!tabs[0].muted && !tabs[1].muted);
        });
      }
    );
  });
});
