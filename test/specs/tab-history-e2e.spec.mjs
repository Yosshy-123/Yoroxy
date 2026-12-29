/*
 * HIST-T1..T7  Back / Forward in a real shell, both when the shell is the real
 *              /container.html and when it is the launcher's about:blank window
 *              (where the browser records no session history for a tab's frame):
 *   T1  quick repeated Back presses go that many entries back
 *   T2  the buttons follow the position (nothing to go back to at the start)
 *   T3  a site's own history.back() / forward() / go(n) move the shell's history
 *   T4  an entry made by pushState or a hash link is traversed without
 *       reloading the page, in both windows, also under quick repeated
 *       steps; forward entries and the stack survive the steps
 *   T5  location.replace and <meta refresh> redirects are not entries
 *   T6  a duplicated tab starts with its source's history
 *   T7  Back during a slow load, and a new navigation after Back
 * HIST-T8 and OPEN-T1 stand in tab-history-e2e-2.spec.mjs (the spec
 * is split across two files so each fits the runner's per-file
 * budget).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeFrame,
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
  clickForward,
  goTo,
} from '../support/tab-history.mjs';

describe('tab history in a real shell', () => {
  it('HIST-T1 / HIST-T2: quick repeated Back / Forward, and the buttons follow the position', async () => {
    await inEachMode('HIST-T1', async (page, { fixtureBase }) => {
      assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'true', 'nothing to go back to at first');
      for (const p of ['/p2', '/p3', '/search?q=x']) await goTo(page, fixtureBase, p);

      // two presses, one right after the other, before the first load settled
      await page.ui.evaluate(() => { document.getElementById('back-btn').click(); document.getElementById('back-btn').click(); });
      await atUrl(page, fixtureBase + '/p2');
      assert.deepEqual(await state(page), { url: fixtureBase + '/p2', back: true, forward: true, loading: false });

      await clickBack(page); // the New Tab page
      await waitForActiveTab(page, (t) => t.internalName === 'newtab' && t.loadState !== 'loading');
      assert.equal(await page.getAttribute('#back-btn', 'aria-disabled'), 'true', 'Back is off at the first entry');
      assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'false');

      await page.ui.evaluate(() => { document.getElementById('forward-btn').click(); document.getElementById('forward-btn').click(); document.getElementById('forward-btn').click(); });
      await atUrl(page, fixtureBase + '/search?q=x');
      assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'true', 'Forward is off at the last entry');

      // going back and then somewhere new drops what was ahead
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p3');
      await goTo(page, fixtureBase, '/p2');
      assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'true');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p3');
    });
  });

  it("HIST-T3: a site's own history.back() / forward() / go(n) move the shell's history", async () => {
    await inEachMode('HIST-T3', async (page, { fixtureBase }) => {
      await goTo(page, fixtureBase, '/p2');
      await goTo(page, fixtureBase, '/p3');
      await goTo(page, fixtureBase, '/back-button');

      let frame = await activeFrame(page);
      await frame.click('#back');
      await atUrl(page, fixtureBase + '/p3');
      assert.deepEqual([(await state(page)).back, (await state(page)).forward], [true, true]);
      // the shell's own Back now goes one further back (the page's move was not a new entry)
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p2');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/p3');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/back-button');

      frame = await activeFrame(page);
      await frame.click('#go2');
      await atUrl(page, fixtureBase + '/p2');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/p3');
    });
  });

  it('HIST-T4: an entry made by pushState or a hash link is stepped to without losing the page', async () => {
    await inEachMode('HIST-T4', async (page, { fixtureBase }, mode) => {
      await goTo(page, fixtureBase, '/spa-multi');
      let frame = await activeFrame(page);
      await frame.evaluate(() => { window.__kept = 'same document'; });
      await frame.click('#one');
      await atUrl(page, fixtureBase + '/spa-multi/one');
      await frame.click('#two');
      await atUrl(page, fixtureBase + '/spa-multi/two');

      await clickBack(page);
      await atUrl(page, fixtureBase + '/spa-multi/one');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/spa-multi');
      assert.equal((await state(page)).forward, true);
      // The same document all the way, in the launcher's window
      // too: a step the browser will not traverse there is made
      // in place, not by reloading the entry's URL over it.
      frame = await activeFrame(page);
      assert.equal(await frame.evaluate(() => window.__kept), 'same document');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/spa-multi/one');
      assert.equal((await state(page)).forward, true);
      frame = await activeFrame(page);
      assert.equal(await frame.evaluate(() => window.__kept), 'same document');

      /* A hash entry stepped back over, slowly, one press: the
       * document stands, Forward stays, and no duplicate entries
       * are pushed by the step (the history menu's list is this
       * stack). */
      await goTo(page, fixtureBase, '/');
      frame = await activeFrame(page);
      await frame.evaluate(() => { window.__kept = 'same document'; });
      await frame.click('#hash');
      await atUrl(page, fixtureBase + '/#sec');
      const entriesBefore = await page.evaluate(() =>
        window.Yoroxy.shell.tabs.getActive().history.snapshot().urls.length);
      await clickBack(page);
      await atUrl(page, fixtureBase + '/');
      assert.equal((await state(page)).forward, true,
        'Forward survives a hash Back');
      frame = await activeFrame(page);
      assert.equal(await frame.evaluate(() => window.__kept), 'same document');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/#sec');
      assert.equal(await page.evaluate(() =>
        window.Yoroxy.shell.tabs.getActive().history.snapshot().urls.length),
        entriesBefore, 'the steps pushed no duplicate entries');
      frame = await activeFrame(page);
      assert.equal(await frame.evaluate(() => window.__kept), 'same document');

      /* Many pushState entries, then Back / Forward pressed in
       * quick succession - several steps before the first lands,
       * and a Back and a Forward in the same task. The steps
       * compose on the one document where the window allows
       * traversal; the URL and the buttons are right either way. */
      await goTo(page, fixtureBase, '/heavy-probe');
      frame = await activeFrame(page);
      await frame.click('#push-many');
      await atUrl(page, fixtureBase + '/heavy-probe/20');
      await page.ui.evaluate(() => {
        const back = document.getElementById('back-btn');
        for (let i = 0; i < 5; i++) back.click();
      });
      await atUrl(page, fixtureBase + '/heavy-probe/15');
      assert.equal((await state(page)).forward, true);
      await page.ui.evaluate(() => {
        const forward = document.getElementById('forward-btn');
        for (let i = 0; i < 3; i++) forward.click();
      });
      await atUrl(page, fixtureBase + '/heavy-probe/18');
      await page.ui.evaluate(() => {
        document.getElementById('back-btn').click();
        document.getElementById('forward-btn').click();
      });
      await atUrl(page, fixtureBase + '/heavy-probe/18');
      assert.equal((await state(page)).forward, true);
      if (mode === 'container') {
        frame = await activeFrame(page);
        await frame.waitForFunction(
          () => window.__events && window.__events.length === 10,
          null, { timeout: 15000, polling: 100 });
        const events = await frame.evaluate(() => window.__events);
        assert.deepEqual(events, [
          'pop:/heavy-probe/19:{"n":19}', 'pop:/heavy-probe/18:{"n":18}',
          'pop:/heavy-probe/17:{"n":17}', 'pop:/heavy-probe/16:{"n":16}',
          'pop:/heavy-probe/15:{"n":15}', 'pop:/heavy-probe/16:{"n":16}',
          'pop:/heavy-probe/17:{"n":17}', 'pop:/heavy-probe/18:{"n":18}',
          'pop:/heavy-probe/17:{"n":17}', 'pop:/heavy-probe/18:{"n":18}',
        ], 'every step landed on the same document, in order');
      }
    });
  });

  it('HIST-T5: location.replace and <meta refresh> redirects are not history entries', async () => {
    await inEachMode('HIST-T5', async (page, { fixtureBase }) => {
      await goTo(page, fixtureBase, '/p2');
      await typeAddress(page, fixtureBase + '/js-redirect');
      await atUrl(page, fixtureBase + '/p3');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p2'); // not /js-redirect

      await typeAddress(page, fixtureBase + '/meta-refresh');
      await atUrl(page, fixtureBase + '/p3'); // the meta refresh is followed at all
      await clickBack(page);
      await atUrl(page, fixtureBase + '/p2');
    });
  });

  it('HIST-T6: a duplicated tab starts with its source history', async () => {
    await inEachMode('HIST-T6', async (page, { fixtureBase }) => {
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
    await inEachMode('HIST-T7', async (page, { fixtureBase }) => {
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
