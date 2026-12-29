/*
 * Tab reordering by drag & drop (FR-TAB-12): the HTML5 drag/drop handling
 * in tab-ui.js, its drop-target marks, and the resulting tab order.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  tabsInfo,
  loadFixturePath,
  waitForTabOrder,
  withShellTest,
} from '../support/shell.mjs';

/* tab A = /p2, tab B = /p3, tab C = New Tab */
const LABELED_TABS = {
  loadPath: '/p2',
  setup: async (page, { fixtureBase }) => {
    await page.click('#new-tab-btn');
    await loadFixturePath(page, fixtureBase, '/p3');
    await page.click('#new-tab-btn');
  },
};

describe('tab drag & drop', () => {
  it('T-39: dragging shows .dragging / .drop-before-after visual state', async () => {
    await withShellTest(LABELED_TABS, async (page) => {
      await withFailureArtifacts('T-39', page, async () => {
        const first = page.locator('.tab').nth(0);
        const third = page.locator('.tab').nth(2);
        const box1 = await first.boundingBox();
        const box3 = await third.boundingBox();

        await page.mouse.move(box1.x + box1.width / 2, box1.y + box1.height / 2);
        await page.mouse.down();
        await page.mouse.move(box3.x + box3.width - 2, box3.y + box3.height / 2, { steps: 10 });
        assert.ok(await first.evaluate((e) => e.classList.contains('dragging')));
        const thirdHasDropMark = await third.evaluate(
          (e) => e.classList.contains('drop-before') || e.classList.contains('drop-after')
        );
        assert.ok(thirdHasDropMark, 'the hovered drop target should show a drop-before/after mark');
        await page.mouse.up();

        // Visual state must be cleared afterwards, whatever the
        // outcome. mouse.up does not settle (it ends a gesture),
        // so this waits for the cleared state itself.
        await page.ui.waitForFunction(
          () => !document.querySelector('.tab.dragging'),
          null,
          { timeout: 15000, polling: 100 }
        );
      });
    });
  });

  it('T-40: dragging tab A past tab C reorders to B, C, A without reloading any tab', async () => {
    await withShellTest(LABELED_TABS, async (page) => {
      await withFailureArtifacts('T-40', page, async () => {
        const before = await tabsInfo(page);
        const [aId, bId, cId] = before.map((t) => t.id);

        // Mark tab A's frame so we can prove it wasn't reloaded by the move.
        const aFrame = await page.mainFrame().$(`iframe[data-tab-id="${aId}"]`).then((h) => h.contentFrame());
        await aFrame.evaluate(() => { window.__marker = 'still-here'; });

        await page.locator('.tab').nth(0).dragTo(page.locator('.tab').nth(2));

        // dragTo ends the gesture; the reorder lands after it.
        await waitForTabOrder(page, [bId, cId, aId]);
        const after = await tabsInfo(page);
        assert.deepEqual(
          after.map((t) => t.id),
          [bId, cId, aId],
          `expected order [B,C,A], got ${JSON.stringify(after.map((t) => t.id))}`
        );

        const aFrameAfter = await page.mainFrame().$(`iframe[data-tab-id="${aId}"]`).then((h) => h.contentFrame());
        assert.equal(await aFrameAfter.evaluate(() => window.__marker), 'still-here');
      });
    });
  });

  it('T-41: the same reordering works in the vertical layout (top-to-bottom)', async () => {
    await withShellTest(LABELED_TABS, async (page) => {
      await withFailureArtifacts('T-41', page, async () => {
        await page.evaluate(() => window.Yoroxy.settings.setTabLayout('vertical'));
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });

        const before = await tabsInfo(page);
        const [aId, bId, cId] = before.map((t) => t.id);

        await page.locator('.tab').nth(0).dragTo(page.locator('.tab').nth(2));

        await waitForTabOrder(page, [bId, cId, aId]);
        const after = await tabsInfo(page);
        assert.deepEqual(after.map((t) => t.id), [bId, cId, aId]);
      });
    });
  });
});
