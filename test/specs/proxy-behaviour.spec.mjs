/*
 * Proxied-page behaviour coverage, part 1 of 3 (the spec is
 * split across three files so each fits the runner's
 * per-file budget):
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
 *   NEW-T13  no request a keyword-carrying page makes, no destination
 *            attribute under the rewriting, and no frame URL (search
 *            included) contains a readable part of a real URL - host,
 *            path or query keyword - and neither does a plain base64
 *            decode of any encoded part; console output names none
 *            either, the scramjet-attr-* stash keeps no plaintext,
 *            a redirect's $rfs stays encoded, and shadow-DOM,
 *            setHTMLUnsafe, property-setter and Cache API
 *            (add/addAll) loads go through the proxy; slash-
 *            separated attributes in innerHTML markup, a
 *            relative destination under a readable base href
 *            and absolute destinations assigned after load
 *            (property, setAttribute, innerHTML, a real address
 *            inside the query) stand proxied in the attributes
 *            the browser itself holds, and import-map /
 *            speculation-rules
 *            text inserted in split halves stands rewritten as
 *            the completed whole
 *   NEW-T19  dragging a link out of a tab and copying a selection
 *            containing one - or only its text - hand over the
 *            real address, with no proxied form and no
 *            scramjet-attr-* original in it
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
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';
import {
  assertStable,
  pollUntil,
} from '../support/stable.mjs';
import { browserEngineName } from '../support/browser.mjs';
import {
  atUrl,
  clickBack,
  clickForward,
  assertNoRealPage,
} from '../support/proxy-behaviour.mjs';

describe('proxied-page behaviour', () => {
  it('NEW-T1: a delayed meta refresh waits, then replaces its history entry', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T1', page, async () => {
        await typeAddress(page, fixtureBase + '/meta-refresh-delayed');
        // Before the 2s delay elapses the refresh page itself is showing.
        await waitForActiveTab(
          page,
          (t) => t.url.endsWith('/meta-refresh-delayed') && t.loadState !== 'loading' && t.title === 'Meta Refresh Delayed'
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
    await withShellTest({ loadPath: '/fragment-links' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T2', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#frag-other');
        await atUrl(page, fixtureBase + '/fragment-target#section');
        assert.equal((await tabsInfo(page)).length, 1, 'a plain fragment link stays in the same tab');

        const target = await activeFrame(page);
        assert.equal(await target.evaluate(() => location.hash), '#section');
        await target.waitForFunction(() => scrollY > 50, null, { polling: 100 });

        await clickBack(page);
        await atUrl(page, fixtureBase + '/fragment-links');
        await clickForward(page);
        await atUrl(page, fixtureBase + '/fragment-target#section');
      });
    });
  });

  it('NEW-T3: a target=_blank fragment link opens a new tab keeping the fragment', async () => {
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
        await target.waitForFunction(() => scrollY > 50, null, { polling: 100 });
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });

  it('NEW-T4: the window.open() handle is a facade whose location.assign stays in the page realm', async () => {
    await withShellTest({ loadPath: '/handle-facade' }, async (page) => {
      await withFailureArtifacts('NEW-T4', page, async () => {
        const opener = await activeFrame(page);
        await opener.click('#open-facade');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');

        // The probe ran as the page's own script and stored plain data.
        await opener.waitForFunction(() => window.__facadeProbe, null, { polling: 100 });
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
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T6', page, async () => {
        const frame = await activeFrame(page);
        // The page's context menu is the browser's own (README):
        // nothing in the shell or the patch prevents the event,
        // and no shell menu opens for it. The native menu itself
        // is not in the DOM to assert; the unprevented event is
        // what lets the browser show it.
        await frame.evaluate(() => {
          window.__ctxPrevented = null;
          document.addEventListener('contextmenu', (e) => {
            setTimeout(() => { window.__ctxPrevented = e.defaultPrevented; }, 0);
          }, true);
        });
        await frame.click('#blank', { button: 'right' });
        await frame.waitForFunction(
          () => window.__ctxPrevented !== null, null,
          { timeout: 15000, polling: 100 });
        assert.equal(await frame.evaluate(() => window.__ctxPrevented), false,
          'the contextmenu event is not prevented');
        assert.equal(
          await page.ui.evaluate(
            () => document.getElementById('ctxmenu').hidden),
          true, 'no shell context menu opens inside a page');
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
        await assertNoRealPage(() => realPageOpened);

        // Positive control for the windows above (unproven constants,
        // see support/stable.mjs): a left click on the same link does
        // open a shell tab, so the link path was alive in this session
        // and the right click's silence was the button, not a dead page.
        await frame.click('#blank');
        await waitForTabCount(page, 2);
      });
    });
  });

  it('NEW-T7: an SVG <a target=_blank> link opens a shell tab', async () => {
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
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });

  it('NEW-T8: a rel=noopener target=_blank link opens a tab with no opener', async () => {
    await withShellTest({ loadPath: '/noopener-link' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T8', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#noopener');
        await waitForTabCount(page, 2);
        await waitForActiveTab(
          page,
          (t) => t.url.endsWith('/opener-probe') && t.loadState !== 'loading' && t.title.startsWith('Opener Probe:')
        );

        const tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the new tab should be foreground');
        assert.equal(tabs[0].url, fixtureBase + '/noopener-link', 'the opener tab is untouched');

        const opened = await activeFrame(page);
        await opened.waitForFunction(() => window.__openerProbe, null, { polling: 100 });
        const probe = await opened.evaluate(() => window.__openerProbe);
        assert.equal(probe.openerNull, true, 'window.opener must be null in the opened tab');
        assert.equal(probe.canReadOpenerDocument, false, 'the opener document must not be reachable');
      });
    });
  });

  it('NEW-T9: window.close() in a nested frame does not close the tab', async () => {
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

  it('NEW-T13: no request, destination attribute, or frame URL exposes a readable part of a real URL', async () => {
    // The split speculation-rules halves below stand invalid
    // JSON in a connected script until the second half lands,
    // which the browser reports as a syntax error at the split;
    // the split JSON text put into a connected script with no
    // type yet likewise runs as script text and reports its
    // own syntax error before the type is set.
    await withShellTest({
      allowPageErrors: [
        'Line: 1, column: 21, Syntax error.',
        "Unexpected token ':'",
      ],
    }, async (page, { appBase, fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T13', page, async () => {
        const host = new URL(fixtureBase).host;
        const words = [
          host, fixtureBase, 'blockedkeyword', 'youtube', 'keyword-urls',
          'icon.png', 'probe-media', 'probe-audio', 'probe-captions',
          'probe-script', 'ping-target', 'http%3A',
        ];
        // One judgement for every surface below: the path and
        // search (and fragment, where the surface has one) carry
        // no readable word, plain or percent-encoded, and every
        // encoded part ('~.' codec form, including the $-parameter
        // values in a search) plain-base64-decodes to nothing
        // readable either. A destination must also carry an
        // encoded part at all: an opaque-looking path with no
        // codec form in it is not a proxied destination.
        const assertOpaque = (value, label, { encoded = true } = {}) => {
          const url = new URL(value, appBase);
          assert.equal(url.origin, new URL(appBase).origin,
            `${label} stays on the app origin: ${value}`);
          const subject = url.pathname + url.search + url.hash;
          for (const word of words) {
            assert.ok(!subject.includes(word), `${label}: ${word} must not appear in ${subject}`);
            assert.ok(!decodeURIComponent(subject).includes(word),
              `${label}: ${word} must not appear percent-encoded in ${subject}`);
          }
          const tokens = subject.replaceAll('%7E', '~').match(/~\.?[A-Za-z0-9_-]+/g) || [];
          if (encoded) {
            assert.ok(tokens.some((t) => t.startsWith('~.')),
              `${label} carries a codec-encoded part: ${subject}`);
          }
          for (const token of tokens) {
            const payload = token.replace(/^~\./, '').replace(/^~/, '');
            const plain = Buffer.from(
              payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64',
            ).toString('latin1');
            for (const word of [...words, 'http']) {
              assert.ok(!plain.includes(word),
                `${label}: ${word} must not appear under plain base64 in ${subject}`);
            }
          }
        };

        // Every request the page causes, from before it loads:
        // subresources, the nested frame, media, the form, the
        // ping and the link below all land in this one list, so
        // a destination form that escapes the proxy is judged
        // by the request it actually issued, not by its markup.
        const requests = [];
        page.on('request', (req) => requests.push({
          method: req.method(), type: req.resourceType(), url: req.url(),
        }));
        // Console output is a surface too: no message the page
        // load produces may name a readable part of a real URL.
        const consoleTexts = [];
        page.on('console', (msg) => consoleTexts.push(msg.text()));
        const real = fixtureBase + '/keyword-urls?blockedkeyword=youtube';
        await typeAddress(page, real);
        await atUrl(page, real);
        // Not vacuous: the page's loads really happened, across
        // the resource kinds its elements name, before any of
        // them is judged opaque.
        await pollUntil(
          () => ({
            types: [...new Set(requests.map((r) => r.type))],
            proxied: requests.filter((r) => r.url.includes('/sj/')).length,
          }),
          (v) => v.proxied >= 12 &&
            ['document', 'stylesheet', 'script', 'image', 'media', 'texttrack']
              .every((t) => v.types.includes(t)),
          { timeoutMs: 15000, message: 'the keyword page loads its subresources through the proxy' },
        );
        let frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => window.__kwScript), true,
          'the keyword script really ran');
        // The redirect frame: the fixture answers its load with
        // a 302 to a keyword address, and the service worker
        // stamps $rfs (and $io) on the redirected frame URL.
        // Those parameters are destinations in query form: the
        // values must be codec-encoded, not the plain referrer
        // or initiator origin, and the redirect must really
        // have landed before that is judged.
        const redirectFrame = await pollUntil(
          () => frame.childFrames().map((f) => f.url()),
          (urls) => urls.some((u) =>
            new URL(u).searchParams.has('$rfs')),
          { timeoutMs: 15000, message: 'the redirect frame lands with its $rfs parameter' },
        ).then((urls) => urls.find((u) =>
          new URL(u).searchParams.has('$rfs')));
        assertOpaque(redirectFrame, 'redirected frame URL');
        const rfs = new URL(redirectFrame).searchParams.get('$rfs');
        assert.ok(rfs && rfs.startsWith('~.'),
          `the $rfs value is codec-encoded: ${redirectFrame}`);
        const io = new URL(redirectFrame).searchParams.get('$io');
        assert.ok(!io || io.startsWith('~.'),
          `the $io value, when present, is codec-encoded: ${redirectFrame}`);

        // Shadow DOM innerHTML, setHTMLUnsafe, property setters
        // and the Cache API: all load through the proxy (their
        // requests join the list judged below), and the cache
        // keys stay the real URLs - storage naming, which
        // SECURITY.md lists as readable.
        const proxiedBefore = requests.filter(
          (r) => r.url.includes('/sj/')).length;
        const dynamic = await frame.evaluate(async (origin) => {
          const host = document.createElement('div');
          document.body.appendChild(host);
          const root = host.attachShadow({ mode: 'open' });
          root.innerHTML =
            `<img src="${origin}/icon.png?blockedkeyword=youtube-shadow" alt="">`;
          // Element setHTMLUnsafe, where the browser has it.
          let unsafe = false;
          if (typeof host.setHTMLUnsafe === 'function') {
            const box = document.createElement('div');
            document.body.appendChild(box);
            box.setHTMLUnsafe(
              `<img id="kw-unsafe-img" ` +
              `src="${origin}/icon.png?blockedkeyword=youtube-unsafe" alt="">`);
            unsafe = true;
          }
          // Property setters: an assigned destination is a load
          // destination like the attribute, srcset and track
          // included.
          const img = document.createElement('img');
          img.id = 'kw-setter-img';
          img.alt = '';
          document.body.appendChild(img);
          img.srcset =
            `${origin}/icon.png?blockedkeyword=youtube-srcset-setter 1x`;
          const video = document.createElement('video');
          document.body.appendChild(video);
          const track = document.createElement('track');
          track.id = 'kw-setter-track';
          track.kind = 'captions';
          track.default = true;
          video.appendChild(track);
          track.src =
            `${origin}/probe-captions.vtt?blockedkeyword=youtube-track-setter`;
          const cache = await caches.open('kw-cache');
          await cache.add(`${origin}/icon.png?blockedkeyword=youtube-cache`);
          await cache.addAll([
            `${origin}/icon.png?blockedkeyword=youtube-cache-all-1`,
            `${origin}/probe.css?blockedkeyword=youtube-cache-all-2`,
          ]);
          return {
            unsafe,
            cacheKeys: (await cache.keys()).map((r) => r.url).sort(),
            cacheNames: await caches.keys(),
          };
        }, fixtureBase);
        assert.deepEqual(dynamic.cacheKeys, [
          `${fixtureBase}/icon.png?blockedkeyword=youtube-cache`,
          `${fixtureBase}/icon.png?blockedkeyword=youtube-cache-all-1`,
          `${fixtureBase}/probe.css?blockedkeyword=youtube-cache-all-2`,
        ].sort(), 'the cache keys are kept as the real URLs');
        assert.ok(dynamic.cacheNames.includes('kw-cache'),
          `caches.keys() names the cache the page opened: ${dynamic.cacheNames}`);
        // Not vacuous: the shadow image, the srcset setter, the
        // cache add and both addAll fetches (and the
        // setHTMLUnsafe image, where it ran) really issued
        // proxied requests before any of them is judged opaque.
        await pollUntil(
          () => requests.filter((r) => r.url.includes('/sj/')).length,
          (n) => n >= proxiedBefore + 5 + (dynamic.unsafe ? 1 : 0),
          { timeoutMs: 15000, message: 'shadow, setter and cache loads go through the proxy' },
        );
        // The frame URL whole - search included, not the
        // pathname alone this test once judged.
        assertOpaque(frame.url(), 'frame URL');
        // The shell still displays the real URL: display and
        // saved pages naming the address are not exposure.
        assert.equal((await tabsInfo(page))[0].url, real);

        await pollUntil(
          () => frame.evaluate(() => ['kw-object', 'kw-embed'].map(
            (id) => document.getElementById(id)?.tagName)),
          (tags) => tags.every((tag) => tag === 'IFRAME'),
          { timeoutMs: 15000, message: 'embed/object stand in iframes' },
        );
        // JSON script text a page inserts after load: import-map
        // or speculation-rules text set by textContent, innerHTML,
        // appendChild, append, insertAdjacentText, a text node's
        // data, or a type set after the text. The destinations
        // inside are judged in the CDP tree below; what the page
        // reads back is its own JSON.
        const dynJson = await frame.evaluate((origin) => {
          const map = (tag) => JSON.stringify({
            imports: {
              x: `${origin}/probe-script.js?blockedkeyword=youtube-${tag}`,
            },
          });
          const rules = (tag) => JSON.stringify({
            prerender: [{
              urls: [`${origin}/p2?blockedkeyword=youtube-${tag}`],
            }],
          });
          const make = (id, type) => {
            const s = document.createElement('script');
            s.id = id;
            if (type) s.type = type;
            return s;
          };
          const byText = make('dyn-text', 'importmap');
          byText.textContent = map('dyn-text');
          document.body.appendChild(byText);
          const byInner = make('dyn-inner', 'speculationrules');
          byInner.innerHTML = rules('dyn-inner');
          document.body.appendChild(byInner);
          const byChild = make('dyn-child', 'importmap');
          byChild.appendChild(document.createTextNode(map('dyn-child')));
          document.body.appendChild(byChild);
          const byAppend = make('dyn-append', 'speculationrules');
          byAppend.append(rules('dyn-append'));
          document.body.appendChild(byAppend);
          const byAdjacent = make('dyn-adjacent', 'importmap');
          document.body.appendChild(byAdjacent);
          byAdjacent.insertAdjacentText('beforeend', map('dyn-adjacent'));
          const byType = make('dyn-type', 'text/plain');
          byType.textContent = rules('dyn-type');
          byType.type = 'speculationrules';
          document.body.appendChild(byType);
          const byData = make('dyn-data', 'importmap');
          byData.appendChild(document.createTextNode('{}'));
          document.body.appendChild(byData);
          byData.firstChild.data = map('dyn-data');
          const byAppendData = make('dyn-appenddata', 'speculationrules');
          byAppendData.appendChild(document.createTextNode(''));
          document.body.appendChild(byAppendData);
          byAppendData.firstChild.appendData(rules('dyn-appenddata'));
          // Split insertion: neither half parses alone, so only
          // rewriting the completed whole keeps the plain form
          // from standing for the browser to load from.
          const split = (text) => [text.slice(0, 20), text.slice(20)];
          const bySplit = make('dyn-split', 'importmap');
          const [splitA, splitB] = split(map('dyn-split'));
          const splitNode = document.createTextNode(splitA);
          bySplit.appendChild(splitNode);
          splitNode.appendData(splitB);
          document.body.appendChild(bySplit);
          const bySplitConnected = make('dyn-split-connected',
            'speculationrules');
          document.body.appendChild(bySplitConnected);
          const [connA, connB] = split(rules('dyn-split-connected'));
          bySplitConnected.appendChild(document.createTextNode(connA));
          bySplitConnected.firstChild.appendData(connB);
          const bySplitDelete = make('dyn-split-delete', 'importmap');
          bySplitDelete.appendChild(document.createTextNode(
            'XX' + map('dyn-split-delete')));
          bySplitDelete.firstChild.deleteData(0, 2);
          document.body.appendChild(bySplitDelete);
          const bySplitAdjacent = make('dyn-split-adjacent',
            'speculationrules');
          document.body.appendChild(bySplitAdjacent);
          const [adjA, adjB] = split(rules('dyn-split-adjacent'));
          bySplitAdjacent.insertAdjacentText('beforeend', adjA);
          bySplitAdjacent.insertAdjacentText('beforeend', adjB);
          // Split text into a script with no type yet, the JSON
          // type set only after the whole stands: each fragment
          // was handled as script text and stashed as such, so
          // the type change must rewrite the DOM text whole, not
          // the fragment the stash last held, or the plain form
          // stands for the browser to load from.
          const byTypeSplitAppend = make('dyn-type-split-append', null);
          document.body.appendChild(byTypeSplitAppend);
          const [typeAppA, typeAppB] = split(map('dyn-type-split-append'));
          byTypeSplitAppend.appendChild(document.createTextNode(typeAppA));
          byTypeSplitAppend.appendChild(document.createTextNode(typeAppB));
          byTypeSplitAppend.type = 'importmap';
          const byTypeInsertData = make('dyn-type-insertdata', null);
          document.body.appendChild(byTypeInsertData);
          const [typeInsA, typeInsB] = split(rules('dyn-type-insertdata'));
          byTypeInsertData.appendChild(document.createTextNode(typeInsA));
          byTypeInsertData.firstChild.insertData(typeInsA.length, typeInsB);
          byTypeInsertData.type = 'speculationrules';
          const byTypeSplitSpec = make('dyn-type-split-spec', null);
          document.body.appendChild(byTypeSplitSpec);
          const [typeSpecA, typeSpecB] = split(rules('dyn-type-split-spec'));
          byTypeSplitSpec.appendChild(document.createTextNode(typeSpecA));
          byTypeSplitSpec.appendChild(document.createTextNode(typeSpecB));
          byTypeSplitSpec.type = 'speculationrules';
          const byTypeWhole = make('dyn-type-whole', null);
          byTypeWhole.textContent = map('dyn-type-whole');
          byTypeWhole.type = 'importmap';
          document.body.appendChild(byTypeWhole);
          const byTypeToggle = make('dyn-type-toggle', 'importmap');
          byTypeToggle.textContent = map('dyn-type-toggle');
          byTypeToggle.type = 'text/plain';
          byTypeToggle.type = 'importmap';
          document.body.appendChild(byTypeToggle);
          // Destinations in markup with a slash where the
          // attribute separator stands, and a base naming the
          // real origin: the tokenizer reads the attributes all
          // the same, so the rewriting must too. The relative
          // image under that base is judged with the rest.
          const slash = document.createElement('div');
          slash.id = 'slash-host';
          slash.innerHTML =
            `<base/id="slash-base"/href="${origin}/">` +
            `<img/id="slash-img"/src="${origin}/icon.png?blockedkeyword=youtube-slash-img">` +
            `<script/id="slash-script"/src="${origin}/probe-script.js?blockedkeyword=youtube-slash-script"></script>` +
            `<link/id="slash-css"/rel="stylesheet"/href="${origin}/probe.css?blockedkeyword=youtube-slash-css">` +
            `<a/id="slash-a"/href="${origin}/p2?blockedkeyword=youtube-slash-a">a</a>` +
            `<form/id="slash-form"/action="${origin}/search?blockedkeyword=youtube-slash-form"></form>` +
            `<iframe/id="slash-frame"/src="${origin}/p2?blockedkeyword=youtube-slash-frame"></iframe>` +
            `<video/id="slash-video"/poster="${origin}/icon.png?blockedkeyword=youtube-slash-poster">` +
            `<source/id="slash-source"/src="${origin}/probe-media.mp4?blockedkeyword=youtube-slash-source">` +
            `<track/id="slash-track"/kind="captions"/src="${origin}/probe-captions.vtt?blockedkeyword=youtube-slash-track"></video>` +
            `<audio/id="slash-audio"/src="${origin}/probe-audio.mp3?blockedkeyword=youtube-slash-audio"></audio>`;
          document.body.appendChild(slash);
          const slashRel = document.createElement('div');
          slashRel.innerHTML =
            '<img/id="slash-rel"/src="icon.png?blockedkeyword=youtube-slash-rel">';
          document.body.appendChild(slashRel);
          const ids = ['dyn-text', 'dyn-inner', 'dyn-child',
            'dyn-append', 'dyn-adjacent', 'dyn-type', 'dyn-data',
            'dyn-appenddata', 'dyn-split', 'dyn-split-connected',
            'dyn-split-delete', 'dyn-split-adjacent',
            'dyn-type-split-append', 'dyn-type-insertdata',
            'dyn-type-split-spec', 'dyn-type-whole',
            'dyn-type-toggle'];
          return {
            ...Object.fromEntries(ids.map(
              (id) => [id, document.getElementById(id).textContent])),
            splitNodeKept: splitNode.parentNode === bySplit,
          };
        }, fixtureBase);
        for (const [id, text] of Object.entries(dynJson)) {
          if (id === 'splitNodeKept') continue;
          assert.ok(text.includes('blockedkeyword=youtube-'),
            `${id}: the page reads its own JSON back (${text})`);
        }
        assert.equal(dynJson.splitNodeKept, true,
          'the text node a split append completed stands in the script');
        await frame.evaluate((origin) => {
          // Absolute destinations assigned after load, by
          // property, by setAttribute and by innerHTML, one
          // carrying a real address inside its query: the
          // browser-held attribute must stand proxied whole,
          // query included, as the markup forms above do. The
          // assignments run in a page script, as a site's own
          // would.
          const dynAbsScript = document.createElement('script');
          dynAbsScript.textContent =
            'var dynAbs = document.createElement("div");' +
            'dynAbs.id = "dyn-abs-host";' +
            'document.body.appendChild(dynAbs);' +
            'var origin = ' + JSON.stringify(origin) + ';' +
            'var withQuery = origin + "/p2?next=" +' +
            '  encodeURIComponent(' +
            '    origin + "/p3?blockedkeyword=youtube-dynq");' +
            'function makeAbs(tag, id, attrs) {' +
            '  var e = document.createElement(tag); e.id = id;' +
            '  for (var name in attrs || {})' +
            '    e.setAttribute(name, attrs[name]);' +
            '  dynAbs.appendChild(e); return e; }' +
            'makeAbs("a", "dyn-a").href = withQuery;' +
            'makeAbs("a", "dyn-a-attr", { href: withQuery });' +
            'makeAbs("img", "dyn-img").src =' +
            '  origin + "/icon.png?blockedkeyword=youtube-dynimg";' +
            'makeAbs("form", "dyn-form").action = withQuery;' +
            'makeAbs("button", "dyn-button-formaction").formAction =' +
            '  origin + "/search?blockedkeyword=youtube-dynformaction";' +
            'makeAbs("input", "dyn-input-formaction",' +
            '  { type: "submit" }).setAttribute("formaction",' +
            '  origin + "/search?blockedkeyword=youtube-dynformaction-attr");' +
            'makeAbs("iframe", "dyn-iframe").src =' +
            '  origin + "/inner?blockedkeyword=youtube-dynframe";' +
            'var dynVideo = makeAbs("video", "dyn-video");' +
            'dynVideo.src =' +
            '  origin + "/probe-media.mp4?blockedkeyword=youtube-dynvid";' +
            'dynVideo.poster =' +
            '  origin + "/icon.png?blockedkeyword=youtube-dynposter";' +
            'makeAbs("object", "dyn-object", { data:' +
            '  origin + "/inner?blockedkeyword=youtube-dynobject" });' +
            'makeAbs("script", "dyn-script").src =' +
            '  origin + "/probe-script.js?blockedkeyword=youtube-dynscript";' +
            'makeAbs("link", "dyn-link", { rel: "stylesheet", href:' +
            '  origin + "/probe.css?blockedkeyword=youtube-dynlink" });' +
            'makeAbs("audio", "dyn-audio").src =' +
            '  origin + "/probe-audio.mp3?blockedkeyword=youtube-dynaudio";' +
            'var dynHtml = document.createElement("div");' +
            'dynHtml.innerHTML =' +
            '  \'<a id="dyn-html-a" href="\' + withQuery + \'">x</a>\' +' +
            '  \'<img id="dyn-html-img" alt="" src="\' + origin +' +
            '  \'/icon.png?blockedkeyword=youtube-htmlimg">\' +' +
            '  \'<svg><a id="dyn-svg-a" href="\' + origin +' +
            '  \'/p2?blockedkeyword=youtube-dynsvg">x</a></svg>\';' +
            'dynAbs.appendChild(dynHtml);';
          document.body.appendChild(dynAbsScript);
        }, fixtureBase);
        // The slash base above names the real origin while
        // these stand: a proxied address written relative
        // would resolve against it and go to the real host
        // directly, which the request judgement below catches.
        await pollUntil(
          () => frame.evaluate(
            () => document.getElementById('dyn-object')?.tagName),
          (tag) => tag === 'IFRAME',
          { timeoutMs: 15000, message: 'the dynamic object stands in an iframe' },
        );
        if (browserEngineName() === 'chromium') {
          // Destination attributes under the rewriting. Reading
          // them from the page cannot judge this: measured, the
          // page realm hands back the real address for
          // getAttribute, the attributes list and outerHTML
          // alike (the rewriting presents the page its own
          // values), so the one reading form used here is CDP's
          // DOM tree, which shows the values the browser itself
          // holds. The cost is Chromium only: on Firefox this
          // block does not run and the request/frame judgements
          // above and below are the whole test. The
          // scramjet-attr-* originals beside a destination are
          // storage, not a destination: judged below only for
          // plaintext, not as destinations.
          const cdp = await context.newCDPSession(page);
          try {
            const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
            const nodes = [];
            const walk = (node) => {
              nodes.push(node);
              for (const child of node.children || []) walk(child);
              if (node.contentDocument) walk(node.contentDocument);
              for (const shadow of node.shadowRoots || []) walk(shadow);
            };
            walk(root);
            const attrsOf = (node) => {
              const attrs = {};
              const list = node.attributes || [];
              for (let i = 0; i < list.length; i += 2) attrs[list[i]] = list[i + 1];
              return attrs;
            };
            const destinations = {
              'kw-link': ['href'],
              'kw-ping': ['href'],
              'kw-imagesrcset': ['imagesrcset'],
              'kw-img': ['src'],
              'kw-dynsrc': ['src', 'dynsrc'],
              'kw-lowsrc': ['src', 'lowsrc'],
              'kw-picture-source': ['srcset'],
              'kw-picture-img': ['src'],
              'kw-frame': ['src'],
              'kw-redirect-frame': ['src'],
              'kw-setter-img': ['srcset'],
              'kw-setter-track': ['src'],
              ...(dynamic.unsafe ? { 'kw-unsafe-img': ['src'] } : {}),
              'kw-video': ['poster', 'src'],
              'kw-video-source': ['src'],
              'kw-track': ['src'],
              'kw-audio': ['src'],
              'kw-audio-source': ['src'],
              // An embed/object naming a scriptable document
              // stands in an iframe on the proxied address (the
              // patch loads it; an embed/object load itself
              // bypasses the service worker).
              'kw-object': ['src'],
              'kw-embed': ['src'],
              'kw-object-attrs': ['codebase', 'archive', 'classid'],
              'kw-form': ['action'],
              'kw-image-input': ['src'],
              'kw-button-formaction': ['formaction'],
              'kw-input-formaction': ['formaction'],
              'kw-table': ['background'],
              'kw-td': ['background'],
              'kw-blockquote': ['cite'],
              'kw-q': ['cite'],
              'kw-del': ['cite'],
              'kw-ins': ['cite'],
              'kw-longdesc': ['src', 'longdesc'],
              'kw-css': ['href'],
              'kw-script': ['src'],
              'kw-usemap': ['src', 'usemap'],
              'kw-area': ['href'],
              'kw-svg-a': ['xlink:href'],
              'kw-svg-image': ['xlink:href'],
              'kw-svg-a-href': ['href'],
              'kw-svg-image-href': ['href'],
              'kw-svg-use': ['href'],
              'kw-svg-script': ['href'],
              'kw-frame-el': ['src'],
              // Slash-separated attributes in innerHTML markup,
              // the relative image under the slash base included.
              'slash-img': ['src'],
              'slash-script': ['src'],
              'slash-css': ['href'],
              'slash-a': ['href'],
              'slash-form': ['action'],
              'slash-frame': ['src'],
              'slash-video': ['poster'],
              'slash-source': ['src'],
              'slash-track': ['src'],
              'slash-audio': ['src'],
              'slash-rel': ['src'],
              // Absolute destinations assigned after load.
              'dyn-a': ['href'],
              'dyn-a-attr': ['href'],
              'dyn-img': ['src'],
              'dyn-form': ['action'],
              'dyn-button-formaction': ['formaction'],
              'dyn-input-formaction': ['formaction'],
              'dyn-iframe': ['src'],
              'dyn-video': ['poster', 'src'],
              'dyn-object': ['src'],
              'dyn-script': ['src'],
              'dyn-link': ['href'],
              'dyn-audio': ['src'],
              'dyn-html-a': ['href'],
              'dyn-html-img': ['src'],
              'dyn-svg-a': ['href'],
            };
            for (const [id, names] of Object.entries(destinations)) {
              const found = nodes.filter((n) => attrsOf(n).id === id);
              assert.equal(found.length, 1, `#${id} is in the DOM once`);
              const attrs = attrsOf(found[0]);
              for (const name of names) {
                assert.ok(attrs[name], `#${id}[${name}] is present under the rewriting`);
                assertOpaque(attrs[name], `#${id}[${name}]`);
              }
            }
            // The ping destination is taken off the element and
            // sent through the proxy on click (judged by its
            // request below); no ping attribute stands in the DOM.
            // The converted object / embed iframes carry only the
            // allowlisted attributes: srcdoc (a document loaded
            // as written), sandbox, allow, allowfullscreen, csp,
            // credentialless, nonce, integrity, the handler and
            // the data-* value stay behind, and the carried
            // title / width survive.
            for (const [id, title, width] of [
              ['kw-object', 'kw object', '120'],
              ['kw-embed', 'kw embed', '130'],
            ]) {
              const attrs = attrsOf(
                nodes.find((n) => attrsOf(n).id === id));
              for (const name of ['srcdoc', 'sandbox', 'allow',
                'allowfullscreen', 'csp', 'credentialless', 'nonce',
                'integrity', 'onload', 'data-next']) {
                assert.equal(attrs[name], undefined,
                  `#${id} iframe carries no ${name}: ${attrs[name]}`);
              }
              assert.equal(attrs.title, title,
                `#${id} iframe keeps its title`);
              assert.equal(attrs.width, width,
                `#${id} iframe keeps its width`);
            }
            const ping = nodes.find((n) => attrsOf(n).id === 'kw-ping');
            assert.equal(attrsOf(ping).ping, undefined,
              'a[ping] is removed from the element');
            const meta = nodes.find((n) =>
              n.nodeName === 'META' && attrsOf(n).property === 'og:image');
            assert.ok(meta, 'the og:image meta is in the DOM');
            assertOpaque(attrsOf(meta).content, 'meta[og:image][content]');
            const icon = nodes.find((n) => n.nodeName === 'LINK' &&
              attrsOf(n).rel === 'icon' && (attrsOf(n).href || '').includes('/sj/'));
            assert.ok(icon, 'the page icon link is in the DOM in proxied form');
            assertOpaque(attrsOf(icon).href, 'link[rel=icon][href]');
            const html = nodes.find((n) => n.nodeName === 'HTML' &&
              attrsOf(n).manifest);
            assert.ok(html, 'the html manifest attribute is in the DOM');
            assertOpaque(attrsOf(html).manifest, 'html[manifest]');
            // The import map's imports, scopes and integrity keys
            // are destinations in text form: none may keep a
            // readable word, and the rewritten form carries the
            // codec marker.
            const importmap = nodes.find((n) =>
              attrsOf(n).id === 'kw-importmap');
            assert.ok(importmap, 'the import map is in the DOM');
            const importmapText = (importmap.children || [])
              .map((c) => c.nodeValue || '').join('');
            assert.ok(importmapText.includes('~.'),
              `the import map carries codec-encoded addresses: ${importmapText}`);
            for (const word of words) {
              assert.ok(!importmapText.includes(word),
                `import map: ${word} must not appear in ${importmapText}`);
            }
            // Speculation rules in the initial markup, and every
            // dynamically inserted JSON script above: the text
            // the browser holds carries codec-encoded addresses
            // and no readable word.
            for (const id of ['kw-speculation', 'dyn-text',
              'dyn-inner', 'dyn-child', 'dyn-append', 'dyn-adjacent',
              'dyn-type', 'dyn-data', 'dyn-appenddata', 'dyn-split',
              'dyn-split-connected', 'dyn-split-delete',
              'dyn-split-adjacent', 'dyn-type-split-append',
              'dyn-type-insertdata', 'dyn-type-split-spec',
              'dyn-type-whole', 'dyn-type-toggle']) {
              const node = nodes.find((n) => attrsOf(n).id === id);
              assert.ok(node, `#${id} is in the DOM`);
              const text = (node.children || [])
                .map((c) => c.nodeValue || '').join('');
              assert.ok(text.includes('~.'),
                `#${id} carries codec-encoded addresses: ${text}`);
              for (const word of words) {
                assert.ok(!text.includes(word),
                  `#${id}: ${word} must not appear in ${text}`);
              }
            }
            // The scramjet-attr-* stash beside a destination is
            // storage, not a destination, so it is not judged
            // opaque above; what the docs claim for it is only
            // that the original is not plaintext, which is what
            // is judged here (its encoding is reversible by
            // design and is not judged as a destination).
            const stashes = nodes.flatMap((n) =>
              Object.entries(attrsOf(n))
                .filter(([name]) => name.startsWith('scramjet-attr-'))
                .map(([name, value]) => [name, value]));
            assert.ok(stashes.length >= 5,
              `stash attributes are present (${stashes.length})`);
            for (const [name, value] of stashes) {
              for (const word of words) {
                assert.ok(!value.includes(word),
                  `${name}: ${word} must not appear in plaintext in ${value}`);
              }
            }
            // The base href itself stays readable, as SECURITY.md
            // states: it is what relative addresses resolve
            // against, it loads nothing itself, and the relative
            // destination under it above stands proxied.
            const base = nodes.find((n) => attrsOf(n).id === 'slash-base');
            assert.ok(base, 'the slash base is in the DOM');
            assert.equal(attrsOf(base).href, fixtureBase + '/',
              'the base href stands readable, the known residual');
          } finally {
            await cdp.detach();
          }
        }

        // The slash host and its base go before the clicks
        // below resolve against it.
        await frame.evaluate(() => {
          document.getElementById('slash-host')?.remove();
          document.getElementById('slash-rel')?.parentNode?.remove();
          document.getElementById('dyn-abs-host')?.remove();
        });

        // A GET form whose field name and value are the keyword:
        // the submitted destination's query travels inside the
        // encoded address, not as a plain search after it.
        await frame.click('#kw-form-btn');
        await atUrl(page, fixtureBase + '/search?blockedkeyword=youtube');
        frame = await activeFrame(page);
        assertOpaque(frame.url(), 'frame URL after the GET form');

        await clickBack(page);
        await atUrl(page, real);
        frame = await activeFrame(page);

        // The ping click: navigation and the ping request itself.
        await frame.click('#kw-ping');
        await atUrl(page, fixtureBase + '/p2');
        await pollUntil(
          () => requests.filter((r) => r.type === 'ping'),
          (pings) => pings.length >= 1,
          { timeoutMs: 15000, message: 'the ping request is issued' },
        );

        await clickBack(page);
        await atUrl(page, real);
        frame = await activeFrame(page);

        // The plain link to a keyword address.
        await frame.click('#kw-link');
        await atUrl(page, fixtureBase + '/p2?blockedkeyword=youtube-link');
        frame = await activeFrame(page);
        assertOpaque(frame.url(), 'frame URL after the keyword link');

        for (const text of consoleTexts) {
          for (const word of words) {
            assert.ok(!text.includes(word),
              `console: ${word} must not appear in ${text}`);
          }
        }

        // Every request collected across all of it.
        assert.ok(requests.length > 20, `requests were collected (${requests.length})`);
        for (const req of requests) {
          if (!/^https?:/.test(req.url)) {
            for (const word of words) {
              assert.ok(!req.url.includes(word),
                `${req.method} ${req.type}: ${word} must not appear in ${req.url}`);
            }
            continue;
          }
          assert.notEqual(new URL(req.url).origin, new URL(fixtureBase).origin,
            `${req.method} ${req.type} must not go to the real origin directly: ${req.url}`);
          assertOpaque(req.url, `${req.method} ${req.type} request`, { encoded: false });
        }
      });
    });
  });

  it('NEW-T19: drag and selection copy hand over the real address, not the proxied form', async () => {
    await withShellTest({ loadPath: '/keyword-urls?blockedkeyword=youtube' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T19', page, async () => {
          await context.grantPermissions(
            ['clipboard-read', 'clipboard-write'], { origin: appBase });
          const frame = await activeFrame(page);
          const realLink = `${fixtureBase}/p2?blockedkeyword=youtube-link`;
          // The browser builds drag and copy data from the
          // document as it stands - the rewritten href - so the
          // events are dispatched with that proxied form in the
          // data, as a native drag or copy would carry it, and
          // what the handlers hand back is judged.
          const result = await frame.evaluate((proxiedPageUrl) => {
            const link = document.getElementById('kw-link');
            const transfer = new DataTransfer();
            transfer.setData('text/uri-list', proxiedPageUrl);
            transfer.setData('text/plain', proxiedPageUrl);
            transfer.setData('text/html',
              `<a href="${proxiedPageUrl}" ` +
              'scramjet-attr-href="~b64:aHR0cHM6Ly9leGFtcGxl">link</a>');
            transfer.setData('DownloadURL',
              'application/octet-stream:file.bin:' + proxiedPageUrl);
            link.dispatchEvent(new DragEvent('dragstart', {
              bubbles: true, cancelable: true, dataTransfer: transfer,
            }));
            // The selection includes the link element itself;
            // selecting only its text is judged separately below.
            const range = document.createRange();
            range.selectNode(link);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            return {
              uriList: transfer.getData('text/uri-list'),
              dragPlain: transfer.getData('text/plain'),
              dragHtml: transfer.getData('text/html'),
              downloadUrl: transfer.getData('DownloadURL'),
              types: [...transfer.types],
            };
          }, frame.url());
          // The copy itself is a real one: a synthetic
          // ClipboardEvent carries no clipboardData the handler
          // can write to, so select, press Ctrl+C, and read the
          // clipboard back.
          await frame.evaluate(() => document.getElementById('kw-link').focus());
          await page.keyboard.press('Control+c');
          result.copyHtml = await page.evaluate(async () => {
            const items = await navigator.clipboard.read();
            for (const item of items) {
              if (item.types.includes('text/html')) {
                return await (await item.getType('text/html')).text();
              }
            }
            return '';
          });
          const realPage = `${fixtureBase}/keyword-urls?blockedkeyword=youtube`;
          assert.equal(result.uriList, realPage, 'drag uri-list is the real address');
          assert.equal(result.dragPlain, realPage, 'drag text is the real address');
          assert.ok(result.dragHtml.includes(`href="${realPage}"`),
            `drag html carries the real address: ${result.dragHtml}`);
          assert.ok(!result.dragHtml.includes('scramjet-attr-'),
            `drag html carries no stash original: ${result.dragHtml}`);
          assert.equal(result.downloadUrl, '',
            'a DownloadURL entry stands taken off the drag');
          assert.ok(!result.types.includes('downloadurl'),
            'no downloadurl type stands on the drag: ' +
            result.types.join(','));
          assert.ok(result.copyHtml.includes(realLink),
            `selection copy html carries the real link address: ${result.copyHtml}`);
          assert.ok(!result.copyHtml.includes('/sj/'),
            `selection copy html carries no proxied form: ${result.copyHtml}`);
          assert.ok(!result.copyHtml.includes('scramjet-attr-'),
            `selection copy html carries no stash original: ${result.copyHtml}`);

          // Selecting only the link's text: the clone holds no
          // link element, but the copy still hands over the real
          // address, with no proxied form and no stash.
          await frame.evaluate(() => {
            const link = document.getElementById('kw-link');
            const range = document.createRange();
            range.selectNodeContents(link);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            link.focus();
          });
          await page.keyboard.press('Control+c');
          const textCopyHtml = await page.evaluate(async () => {
            const items = await navigator.clipboard.read();
            for (const item of items) {
              if (item.types.includes('text/html')) {
                return await (await item.getType('text/html')).text();
              }
            }
            return '';
          });
          assert.ok(textCopyHtml.includes(realLink),
            `text-only selection copy html carries the real link address: ${textCopyHtml}`);
          assert.ok(!textCopyHtml.includes('/sj/'),
            `text-only selection copy html carries no proxied form: ${textCopyHtml}`);
          assert.ok(!textCopyHtml.includes('scramjet-attr-'),
            `text-only selection copy html carries no stash original: ${textCopyHtml}`);
        });
      });
  });

});
