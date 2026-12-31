/*
 * HIST-T8      history.state through same-address steps, popstate-handler and
 *              same-tick pushState / replaceState, steps across documents,
 *              duplicate, and Back before the load event - in a real shell,
 *              both when the shell is the real /container.html and when it
 *              is the launcher's about:blank window
 * OPEN-T1      the window.open() handle: `w.location = url`, `w.location.href = url`
 *              and reading `w.location.href` work in page scripts
 * HIST-T1..T5 stand in tab-history-e2e.spec.mjs and HIST-T6 and
 * HIST-T7 in tab-history-e2e-3.spec.mjs (the spec is split across
 * three files so each fits the runner's per-file budget).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import {
  inEachMode,
  atUrl,
  clickBack,
  clickForward,
  goTo,
} from '../support/tab-history.mjs';

describe('tab history in a real shell', () => {
  it('HIST-T8: history.state survives same-address, handler, same-tick and cross-document steps', async () => {
    await inEachMode([
      { injected: false, failureArtifact: 'HIST-T8-container' },
      { injected: true, failureArtifact: 'HIST-T8-injected' },
    ], async (page, { fixtureBase }) => {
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
