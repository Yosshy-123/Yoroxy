/*
 * HIST-T1..T9  Back / Forward in a real shell, both when the shell is the real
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
 *   T8  history.state through same-address steps, popstate-handler and
 *       same-tick pushState / replaceState, steps across documents,
 *       duplicate, and Back before the load event
 * OPEN-T1      the window.open() handle: `w.location = url`, `w.location.href = url`
 *              and reading `w.location.href` work in page scripts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable } from '../support/stable.mjs';

/* Runs `fn(page, env)` in the real container and in the launcher's injected window. */
const MODES = [
  { name: 'container', injected: false },
  { name: 'injected', injected: true },
];

async function inEachMode(testId, fn, opts = {}) {
  for (const mode of MODES) {
    await withShellTest({ injected: mode.injected, ...opts }, async (page, env) => {
      await withFailureArtifacts(`${testId}-${mode.name}`, page, () => fn(page, env, mode.name));
    });
  }
}

const state = (page) =>
  page.evaluate(() => {
    const t = window.Yoroxy.shell.tabs.getActive();
    return { url: t.url, back: t.canGoBack, forward: t.canGoForward, loading: t.loadState === 'loading' };
  });

const atUrl = (page, url) =>
  page.waitForFunction(
    (u) => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t.url === u && t.loadState !== 'loading';
    },
    url,
    { timeout: 15000, polling: 100 }
  );

const clickBack = (page) => page.click('#back-btn');
const clickForward = (page) => page.click('#forward-btn');

async function goTo(page, fixtureBase, path) {
  await loadFixturePath(page, fixtureBase, path);
  await atUrl(page, fixtureBase + path);
}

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

  it('HIST-T8: history.state survives same-address, handler, same-tick and cross-document steps', async () => {
    await inEachMode('HIST-T8', async (page, { fixtureBase }) => {
      const snapUrls = () => page.evaluate(() =>
        window.Yoroxy.shell.tabs.getActive().history.snapshot().urls);
      const frameState = async () => {
        const frame = await activeFrame(page);
        return frame.evaluate(() => history.state);
      };

      /* Same address, two entries: Back / Forward fire popstate
       * with each entry's own state. */
      await goTo(page, fixtureBase, '/heavy-probe');
      let frame = await activeFrame(page);
      await frame.evaluate(() => {
        history.pushState({ n: 1 }, '', location.pathname);
        history.pushState({ n: 2 }, '', location.pathname);
      });
      await clickBack(page);
      frame = await activeFrame(page);
      await frame.waitForFunction(
        () => window.__events.some((e) => e.includes('{"n":1}')),
        null, { timeout: 15000, polling: 100 });
      assert.deepEqual(await frameState(), { n: 1 });
      await clickForward(page);
      frame = await activeFrame(page);
      await frame.waitForFunction(
        () => window.__events.some((e) => e.includes('{"n":2}')),
        null, { timeout: 15000, polling: 100 });
      assert.deepEqual(await frameState(), { n: 2 });

      /* A popstate handler that pushes: the forward entry is
       * truncated and the pushed entry stands after the landed
       * one. A handler that replaces rewrites the landed entry. */
      await goTo(page, fixtureBase, '/heavy-probe');
      frame = await activeFrame(page);
      await frame.evaluate(() => {
        history.pushState({ n: 1 }, '', '/heavy-probe/1');
        history.pushState({ n: 2 }, '', '/heavy-probe/2');
        window.__arm = () => history.pushState({ n: 99 }, '', '/heavy-probe/x');
        addEventListener('popstate', function once() {
          removeEventListener('popstate', once);
          if (window.__arm) { const f = window.__arm; window.__arm = null; f(); }
        });
      });
      await atUrl(page, fixtureBase + '/heavy-probe/2');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/heavy-probe/x');
      assert.deepEqual(await frameState(), { n: 99 });
      assert.ok(!(await snapUrls()).some((u) => u.endsWith('/heavy-probe/2')),
        'the forward entry was truncated by the handler push');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/heavy-probe/1');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/heavy-probe/x');

      /* The same tick as the step: pushState from the entry
       * being left joins the forward chain behind it, and the
       * step still lands. Replace rewrites the entry left. */
      await goTo(page, fixtureBase, '/heavy-probe');
      frame = await activeFrame(page);
      await frame.evaluate(() => {
        history.pushState({ n: 1 }, '', '/heavy-probe/1');
        history.pushState({ n: 2 }, '', '/heavy-probe/2');
      });
      await atUrl(page, fixtureBase + '/heavy-probe/2');
      await frame.evaluate(() => {
        history.back();
        history.pushState({ n: 99 }, '', '/heavy-probe/x');
      });
      await atUrl(page, fixtureBase + '/heavy-probe/1');
      assert.deepEqual(await frameState(), { n: 1 });
      await clickForward(page);
      await atUrl(page, fixtureBase + '/heavy-probe/2');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/heavy-probe/x');
      assert.deepEqual(await frameState(), { n: 99 });
      await frame.evaluate(() => {
        history.back();
        history.replaceState({ n: 100 }, '', '/heavy-probe/y');
      });
      await atUrl(page, fixtureBase + '/heavy-probe/2');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/heavy-probe/y');
      assert.deepEqual(await frameState(), { n: 100 });

      /* Across documents: returning to a pushState entry loads
       * it with its state, from the document's first script. */
      await goTo(page, fixtureBase, '/heavy-probe');
      frame = await activeFrame(page);
      await frame.evaluate(() =>
        history.pushState({ n: 7 }, '', '/heavy-probe?route=1'));
      await atUrl(page, fixtureBase + '/heavy-probe?route=1');
      await goTo(page, fixtureBase, '/p2');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/heavy-probe?route=1');
      frame = await activeFrame(page);
      assert.deepEqual(await frame.evaluate(() => window.__initialState),
        { n: 7 }, 'the document started with the entry state');
      assert.deepEqual(await frameState(), { n: 7 });
      await clickForward(page);
      await atUrl(page, fixtureBase + '/p2');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/heavy-probe?route=1');
      assert.deepEqual(await frameState(), { n: 7 });

      /* A duplicate starts on the same entry with its state,
       * and its Back / Forward keep the states. */
      await page.evaluate(() => window.Yoroxy.shell.tabs.duplicate(
        window.Yoroxy.shell.tabs.getActive().id));
      await waitForTabCount(page, 2);
      await atUrl(page, fixtureBase + '/heavy-probe?route=1');
      frame = await activeFrame(page);
      assert.deepEqual(await frame.evaluate(() => window.__initialState),
        { n: 7 }, 'the duplicate document started with the entry state');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/heavy-probe');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/heavy-probe?route=1');
      assert.deepEqual(await frameState(), { n: 7 });
      await page.evaluate(() => window.Yoroxy.shell.tabs.activate(
        window.Yoroxy.shell.tabs.getTabs()[0].id));

      /* A fragment-only pushState entry stepped to and from
       * fires one hashchange each way, naming the real
       * addresses. */
      await goTo(page, fixtureBase, '/heavy-probe');
      frame = await activeFrame(page);
      await frame.evaluate(() => {
        window.__hashEvents = [];
        addEventListener('hashchange', (e) => {
          window.__hashEvents.push([e.oldURL, e.newURL]);
        });
        history.pushState({ n: 5 }, '', '#sec');
      });
      await atUrl(page, fixtureBase + '/heavy-probe#sec');
      await clickBack(page);
      await atUrl(page, fixtureBase + '/heavy-probe');
      await clickForward(page);
      await atUrl(page, fixtureBase + '/heavy-probe#sec');
      await frame.evaluate(() =>
        new Promise((resolve) => setTimeout(resolve, 300)));
      assert.deepEqual(await frame.evaluate(() => window.__hashEvents), [
        [fixtureBase + '/heavy-probe#sec', fixtureBase + '/heavy-probe'],
        [fixtureBase + '/heavy-probe', fixtureBase + '/heavy-probe#sec']
      ]);

      /* Back before the load event, to an entry of the loading
       * document: a same-document popstate, not a reload. */
      await typeAddress(page, fixtureBase + '/spa-load-push?ms=10000');
      await page.waitForFunction(() => {
        const t = window.Yoroxy.shell.tabs.getActive();
        return t.url.endsWith('/spa-load-push/route') &&
          t.loadState === 'loading';
      }, null, { timeout: 15000, polling: 100 });
      frame = await activeFrame(page);
      await frame.evaluate(() => { window.__kept = 'same document'; });
      await clickBack(page);
      await atUrl(page, fixtureBase + '/spa-load-push?ms=10000');
      frame = await activeFrame(page);
      assert.equal(await frame.evaluate(() => window.__kept),
        'same document');
      assert.deepEqual(
        await frame.evaluate(() => window.__popstates), [null]);
      await clickForward(page);
      await atUrl(page, fixtureBase + '/spa-load-push/route');
      assert.deepEqual(await frameState(), { step: 'route' });
    });
  });
});

describe('the window.open() handle', () => {
  it('OPEN-T1: w.location.href = url, w.location = url and reading w.location.href work in page scripts', async () => {
    await withShellTest({ loadPath: '/open-handle' }, async (page, { fixtureBase, logs }) => {
      await withFailureArtifacts('OPEN-T1', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#b1'); // window.open(''); w.location.href = '/p3'
        await waitForTabCount(page, 2);
        await waitForActiveTab(page, (t) => t.url.endsWith('/p3') && t.loadState !== 'loading');

        await page.evaluate(() => window.Yoroxy.shell.tabs.activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
        frame = await activeFrame(page);
        await frame.click('#b2'); // window.open('/p2'); w.location = '/p3'
        await waitForTabCount(page, 3);
        await page.waitForFunction(() => window.Yoroxy.shell.tabs.getTabs()[2].url.endsWith('/p3'), null, { polling: 100 });

        await page.evaluate(() => window.Yoroxy.shell.tabs.activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
        frame = await activeFrame(page);
        await frame.click('#b3'); // reads w.location.href
        await waitForTabCount(page, 4);
        await page.waitForFunction(() => window.Yoroxy.shell.tabs.getTabs()[0].title.startsWith('href '), null, { polling: 100 });
        assert.deepEqual(logs.filter((l) => l.startsWith('pageerror')), []);
        assert.ok(fixtureBase);
      });
    });
  });
});
