/*
 * Proxied-page behaviour coverage:
 *   NEW-T1   a delayed <meta refresh> is followed after its delay and
 *            replaces its history entry
 *   NEW-T2   a link to another page with a fragment, and Back from it
 *   NEW-T3   a target=_blank link with a fragment keeps the fragment
 *   NEW-T4   the window.open() handle is a page-realm facade: top / parent /
 *            self are the handle itself and location.assign does not lead
 *            to the shell realm
 *   NEW-T5   window.open(url, '_parent') from the top-level page navigates
 *            the same tab
 *   NEW-T6   right-clicking a link opens nothing and navigates nowhere
 *   NEW-T7   an SVG <a target=_blank> link opens a shell tab
 *   NEW-T8   a rel=noopener target=_blank link opens a tab whose
 *            window.opener is null
 *   NEW-T9   window.close() in a nested frame does not close the tab
 *   NEW-T10  three pushState calls in a row stack three history entries
 *   NEW-T11  closing and reopening tabs reuses pooled tab iframes, so the
 *            number of tab frame elements (and the controller frames bound
 *            to them) does not grow with the number of cycles
 *   NEW-T13  the proxied URL of a loaded page contains no readable part of
 *            the real URL - host, path or query keyword - and neither does
 *            a plain base64 decode of its encoded part
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable } from '../support/stable.mjs';

const atUrl = (page, url) =>
  page.waitForFunction(
    (u) => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t.url === u && !t.loading;
    },
    url,
    { timeout: 15000 }
  );

const clickBack = (page) => page.click('#back-btn');
const clickForward = (page) => page.click('#forward-btn');

describe('proxied-page behaviour', () => {
  it('NEW-T1: a delayed meta refresh waits, then replaces its history entry', async () => {
    covers('NEW-T1', ['PROXY-META-REFRESH-DELAYED']);
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T1', page, async () => {
        await typeAddress(page, fixtureBase + '/meta-refresh-delayed');
        // Before the 2s delay elapses the refresh page itself is showing.
        await waitForActiveTab(
          page,
          (t) => t.url.endsWith('/meta-refresh-delayed') && !t.loading && t.title === 'Meta Refresh Delayed'
        );
        const frame = await activeFrame(page);
        assert.equal(await frame.textContent('#marker'), 'still here');
        assert.equal((await tabsInfo(page)).length, 1);

        await atUrl(page, fixtureBase + '/p3');
        await waitForTabTitle(page, 'Page 3');

        // The refresh replaced its own entry: Back lands on the page before
        // it, not on /meta-refresh-delayed, and Forward returns to /p3.
        await clickBack(page);
        await atUrl(page, fixtureBase + '/p2');
        await clickForward(page);
        await atUrl(page, fixtureBase + '/p3');
      });
    });
  });

  it('NEW-T2: a fragment link to another page navigates there, and Back returns', async () => {
    covers('NEW-T2', ['PROXY-FRAGMENT-NAV']);
    await withShellTest({ loadPath: '/fragment-links' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T2', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#frag-other');
        await atUrl(page, fixtureBase + '/fragment-target#section');
        assert.equal((await tabsInfo(page)).length, 1, 'a plain fragment link stays in the same tab');

        const target = await activeFrame(page);
        assert.equal(await target.evaluate(() => location.hash), '#section');
        await target.waitForFunction(() => scrollY > 50);

        await clickBack(page);
        await atUrl(page, fixtureBase + '/fragment-links');
        await clickForward(page);
        await atUrl(page, fixtureBase + '/fragment-target#section');
      });
    });
  });

  it('NEW-T3: a target=_blank fragment link opens a new tab keeping the fragment', async () => {
    covers('NEW-T3', ['PROXY-FRAGMENT-NAV']);
    await withShellTest({ loadPath: '/fragment-links' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T3', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#frag-blank');
        await waitForTabCount(page, 2);
        await atUrl(page, fixtureBase + '/fragment-target#section');

        const tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the new tab should be foreground');
        assert.equal(tabs[0].url, fixtureBase + '/fragment-links', 'the opener tab is untouched');

        const target = await activeFrame(page);
        assert.equal(await target.evaluate(() => location.hash), '#section');
        await target.waitForFunction(() => scrollY > 50);
        assert.equal(realPageOpened, false, 'no real browser tab/window should ever open');
      });
    });
  });

  it('NEW-T4: the window.open() handle is a facade whose location.assign stays in the page realm', async () => {
    covers('NEW-T4', ['BRIDGE-HANDLE-FACADE']);
    await withShellTest({ loadPath: '/handle-facade' }, async (page) => {
      await withFailureArtifacts('NEW-T4', page, async () => {
        const opener = await activeFrame(page);
        await opener.click('#open-facade');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');

        // The probe ran as the page's own script and stored plain data.
        await opener.waitForFunction(() => window.__facadeProbe);
        const probe = await opener.evaluate(() => window.__facadeProbe);
        assert.equal(probe.returned, 'object');
        assert.equal(probe.topIsSelf, true, 'w.top must be the handle itself');
        assert.equal(probe.parentIsSelf, true, 'w.parent must be the handle itself');
        assert.equal(probe.selfIsSelf, true, 'w.self must be the handle itself');
        assert.equal(probe.windowIsSelf, true, 'w.window must be the handle itself');
        assert.equal(probe.assignType, 'function');
        // Function identity is not asserted: the proxy rewrites the page's
        // Function, so identity differs even for page-realm functions. The
        // realm check below is the security property.
        assert.equal(probe.assignRealmIsPage, true, 'the assign realm global must be the page window');
        assert.equal(
          probe.assignRealmHasShellDocument,
          false,
          'code built from w.location.assign.constructor must not reach the shell document'
        );
        assert.equal(probe.assignRealmDocumentTitle, 'Handle Facade');
      });
    });
  });

  it('NEW-T5: window.open(url, "_parent") from the top-level page navigates the same tab', async () => {
    covers('NEW-T5', ['PROXY-WINDOW-OPEN-TARGETS']);
    await withShellTest({ loadPath: '/open-parent' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T5', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#open-parent');
        await atUrl(page, fixtureBase + '/p3');
        assert.equal((await tabsInfo(page)).length, 1, 'no new tab for _parent at the top level');

        await clickBack(page);
        await atUrl(page, fixtureBase + '/open-parent');
      });
    });
  });

  it('NEW-T6: right-clicking a target=_blank link opens no tab and does not navigate', async () => {
    covers('NEW-T6', ['PROXY-LINK-INPUT']);
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T6', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#blank', { button: 'right' });
        // Confirming that nothing opens has no positive condition to
        // wait on, so poll the tab state unchanged over the window.
        await assertStable(
          async () => {
            const tabs = await tabsInfo(page);
            return { count: tabs.length, url: tabs[0].url, title: tabs[0].title, realPageOpened };
          },
          {
            windowMs: 400,
            expected: { count: 1, url: fixtureBase + '/', title: 'Target Home', realPageOpened: false },
            message: 'a right click must open nothing and navigate nowhere',
          }
        );
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, 1, 'a right click must not open a tab');
        assert.equal(tabs[0].url, fixtureBase + '/');
        assert.equal(tabs[0].title, 'Target Home');
        assert.equal(realPageOpened, false, 'no real browser tab/window should ever open');
      });
    });
  });

  it('NEW-T7: an SVG <a target=_blank> link opens a shell tab', async () => {
    covers('NEW-T7', ['PROXY-LINK-INPUT']);
    await withShellTest({ loadPath: '/svg-link' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T7', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#svg-blank');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');
        const tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the new tab should be foreground');
        assert.equal(tabs[1].url, fixtureBase + '/p2');
        assert.equal(tabs[0].url, fixtureBase + '/svg-link', 'the opener tab is untouched');
        assert.equal(realPageOpened, false, 'no real browser tab/window should ever open');
      });
    });
  });

  it('NEW-T8: a rel=noopener target=_blank link opens a tab with no opener', async () => {
    covers('NEW-T8', ['PROXY-LINK-INPUT']);
    await withShellTest({ loadPath: '/noopener-link' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T8', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#noopener');
        await waitForTabCount(page, 2);
        await waitForActiveTab(
          page,
          (t) => t.url.endsWith('/opener-probe') && !t.loading && t.title.startsWith('Opener Probe:')
        );

        const tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the new tab should be foreground');
        assert.equal(tabs[0].url, fixtureBase + '/noopener-link', 'the opener tab is untouched');

        const opened = await activeFrame(page);
        await opened.waitForFunction(() => window.__openerProbe);
        const probe = await opened.evaluate(() => window.__openerProbe);
        assert.equal(probe.openerNull, true, 'window.opener must be null in the opened tab');
        assert.equal(probe.canReadOpenerDocument, false, 'the opener document must not be reachable');
      });
    });
  });

  it('NEW-T9: window.close() in a nested frame does not close the tab', async () => {
    covers('NEW-T9', ['PROXY-NESTED-CLOSE']);
    await withShellTest({ loadPath: '/nested-close' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T9', page, async () => {
        // Open the page again as a link-created tab: a tab its top document
        // could close, so only the nesting can be what saves it below.
        let frame = await activeFrame(page);
        await frame.click('#self-blank');
        await waitForTabCount(page, 2);
        await atUrl(page, fixtureBase + '/nested-close');

        frame = await activeFrame(page);
        const nestedHandle = await frame.waitForSelector('#nested');
        const nested = await nestedHandle.contentFrame();
        assert.ok(nested, 'the nested frame should exist');
        await nested.waitForSelector('#close-self');
        await nested.click('#close-self');
        // Confirming that the tab stays open has no positive condition
        // to wait on, so poll the tab count unchanged over the window.
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 2,
          message: 'a nested frame must not close the tab',
        });
        let tabs = await tabsInfo(page);
        assert.equal(tabs.length, 2, 'a nested frame must not close the tab');
        assert.equal(tabs[1].url, fixtureBase + '/nested-close');
        assert.ok(tabs[1].active);

        // Control: the same tab's top document can close it.
        await frame.evaluate(() => window.close()).catch(() => {});
        await waitForTabCount(page, 1);
        tabs = await tabsInfo(page);
        assert.equal(tabs[0].url, fixtureBase + '/nested-close');
      });
    });
  });

  it('NEW-T10: three pushState calls in a row stack entries Back steps through in order', async () => {
    covers('NEW-T10', ['TAB-HISTORY-PUSHSTATE']);
    await withShellTest({ loadPath: '/spa-push3' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T10', page, async () => {
        const frame = await activeFrame(page);
        await frame.evaluate(() => { window.__kept = 'same document'; });
        await frame.click('#push3');
        await atUrl(page, fixtureBase + '/spa-push3/3');
        assert.equal((await tabsInfo(page)).length, 1);

        await clickBack(page);
        await atUrl(page, fixtureBase + '/spa-push3/2');
        await clickBack(page);
        await atUrl(page, fixtureBase + '/spa-push3/1');
        await clickBack(page);
        await atUrl(page, fixtureBase + '/spa-push3');

        const after = await activeFrame(page);
        assert.equal(await after.evaluate(() => window.__kept), 'same document', 'pushState entries are stepped to without reloading');

        await clickForward(page);
        await atUrl(page, fixtureBase + '/spa-push3/1');
      });
    });
  });

  it('NEW-T11: repeated close/open cycles reuse pooled tab iframes instead of accumulating them', async () => {
    covers('NEW-T11', ['SHELL-FRAME-POOL']);
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T11', page, async () => {
        // The controller's frame count is not exposed to the shell: frames
        // are bound to tab iframe elements, and closed tabs' elements are
        // pooled for reuse. Element identity is therefore the observable
        // bound: if a fresh element were created per cycle, a fresh
        // controller frame would be bound per cycle too. Each element seen
        // is tagged with an expando token that survives pooling.
        const probeActive = () =>
          page.evaluate(() => {
            const el = document.querySelector('.tab-frame.is-active');
            if (!el.__poolProbeToken) {
              el.__poolProbeToken = 'el-' + Math.random().toString(36).slice(2);
            }
            return {
              token: el.__poolProbeToken,
              iframes: document.querySelectorAll('iframe').length,
              tabFrames: document.querySelectorAll('.tab-frame').length,
            };
          });
        const counts = () =>
          page.evaluate(() => ({
            iframes: document.querySelectorAll('iframe').length,
            tabFrames: document.querySelectorAll('.tab-frame').length,
          }));

        const baseline = await probeActive();
        assert.equal(baseline.tabFrames, 1);
        const tokens = new Set([baseline.token]);

        for (let cycle = 0; cycle < 5; cycle++) {
          await page.click('#new-tab-btn');
          await waitForTabCount(page, 2);
          // Navigate the new tab to a web page so a controller frame is
          // bound to its element, then close it again.
          await loadFixturePath(page, fixtureBase, '/p2');
          const opened = await probeActive();
          tokens.add(opened.token);
          assert.equal(opened.tabFrames, 2);
          assert.equal(opened.iframes, baseline.iframes + 1, 'DOM iframes stay at tab count plus a constant');

          await page.click('.tab.is-active .tab-close');
          await waitForTabCount(page, 1);
          const closed = await counts();
          assert.equal(closed.tabFrames, 1);
          assert.equal(closed.iframes, baseline.iframes, 'closing removes the tab iframe from the DOM');
        }

        assert.ok(
          tokens.size <= 2,
          `five close/open cycles must reuse the pooled element, saw ${tokens.size} distinct tab iframe elements`
        );
      });
    });
  });

  it('NEW-T13: the proxied URL contains no readable part of the real URL', async () => {
    covers('NEW-T13', ['PROXY-URL-OBFUSCATION']);
    await withShellTest({}, async (page, { appBase, fixtureBase }) => {
      await withFailureArtifacts('NEW-T13', page, async () => {
        const real = fixtureBase + '/p2?blockedkeyword=youtube';
        await typeAddress(page, real);
        await atUrl(page, real);
        const frame = await activeFrame(page);
        const proxied = frame.url();
        assert.ok(proxied.startsWith(appBase + '/sj/'), 'proxied under /sj/: ' + proxied);
        const host = new URL(fixtureBase).host;
        const proxiedPath = new URL(proxied).pathname;
        for (const word of [host, 'blockedkeyword', 'youtube', 'http%3A']) {
          assert.ok(!proxiedPath.includes(word), word + ' must not appear in ' + proxiedPath);
        }
        // The encoded part alone, plain-base64-decoded, is not readable.
        const encoded = new URL(proxied).pathname.split('/').pop();
        assert.match(encoded, /^~[A-Za-z0-9_-]+$/);
        const plain = Buffer.from(encoded.slice(1).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1');
        for (const word of ['blockedkeyword', 'youtube', 'http', host]) {
          assert.ok(!plain.includes(word), word + ' must not appear under base64');
        }
        // The shell still displays the real URL.
        assert.equal((await tabsInfo(page))[0].url, real);
      });
    });
  });
});
