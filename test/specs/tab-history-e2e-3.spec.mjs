/*
 * HIST-T6  a duplicated tab starts with its source's history
 * HIST-T7  Back during a slow load, and a new navigation after Back
 *          - in a real shell, both when the shell is the real
 *          /container.html and when it is the launcher's about:blank
 *          window (where the browser records no session history for
 *          a tab's frame)
 * HIST-T1..T5 stand in tab-history-e2e.spec.mjs and HIST-T8 and
 * OPEN-T1 in tab-history-e2e-2.spec.mjs (the spec is split across
 * three files so each fits the runner's per-file budget).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
} from '../support/shell.mjs';
import { assertStable } from '../support/stable.mjs';
import {
  inEachMode,
  state,
  atUrl,
  clickBack,
  goTo,
} from '../support/tab-history.mjs';

describe('tab history in a real shell', () => {
  it('HIST-T6: a duplicated tab starts with its source history', async () => {
    await inEachMode([
      { injected: false, failureArtifact: 'HIST-T6-container' },
      { injected: true, failureArtifact: 'HIST-T6-injected' },
    ], async (page, { fixtureBase }) => {
      await goTo(page, fixtureBase, '/p2');
      await goTo(page, fixtureBase, '/p3');
      await page.evaluate(() => window.Yoroxy.shell.tabs.duplicate(window.Yoroxy.shell.tabs.getActive().id));
      await waitForTabCount(page, 2);
      await atUrl(page, fixtureBase + '/p3');
      assert.equal((await state(page)).back, true);
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p2');
      // the original tab is untouched
      await page.evaluate(() => window.Yoroxy.shell.tabs.activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
      assert.equal((await state(page)).url, fixtureBase + '/p3');
    });
  });

  it('HIST-T7: Back while a slow page loads, and a new navigation right after Back', async () => {
    await inEachMode([
      { injected: false, failureArtifact: 'HIST-T7-container' },
      { injected: true, failureArtifact: 'HIST-T7-injected' },
    ], async (page, { fixtureBase }) => {
      await goTo(page, fixtureBase, '/p2');
      await goTo(page, fixtureBase, '/p3');
      await typeAddress(page, fixtureBase + '/slow?ms=4000');
      await page.waitForFunction(() => window.Yoroxy.shell.tabs.getActive().loadState === 'loading', null, { polling: 100 });
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p2');
      // The slow answer (4000ms) must not bring its page back: poll the
      // history position unchanged for longer than it takes to arrive.
      await assertStable(
        async () => {
          const s = await state(page);
          return { url: s.url, forward: s.forward };
        },
        {
          windowMs: 4500,
          expected: { url: fixtureBase + '/p2', forward: true },
          message: 'the slow answer must not bring its page back',
        }
      );
      assert.equal((await state(page)).url, fixtureBase + '/p2');
      assert.equal((await state(page)).forward, true);

      // Back to the New Tab page (instant), then somewhere new: what was ahead is gone
      await clickBack(page);
      await waitForActiveTab(page, (t) => t.internalName === 'newtab' && t.loadState !== 'loading');
      await goTo(page, fixtureBase, '/p3');
      assert.equal((await state(page)).forward, false);
      await clickBack(page);
      await waitForActiveTab(page, (t) => t.internalName === 'newtab' && t.loadState !== 'loading');
      assert.equal((await state(page)).back, false, '/p2 was dropped with the entries that were ahead');
      assert.equal((await tabsInfo(page)).length, 1);
    });
  });
});
