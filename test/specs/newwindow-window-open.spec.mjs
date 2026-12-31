/*
 * window.open() interception: return value, noopener, about:blank,
 * window.close(), postMessage through the returned handle, and the
 * bridge's own input validation (super-long URL, disallowed scheme).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  tabsInfo,
  activeFrame,
  waitForTabCount,
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';
import { watchDirect } from '../support/proxy-behaviour.mjs';

describe('new-window: window.open', () => {
  it('T-22: window.open(url, "_blank", features) opens a tab, ignores features, and returns a usable handle', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-22', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#open'); // width/height in features must be ignored
        await waitForTabCount(page, 2);

        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#open-ret');
        await waitForTabCount(page, 3);
        assert.equal(await frame.evaluate(() => window.__ret), 'object');
        assert.equal(await frame.evaluate(() => window.__w.closed), false);

        // the handle's location setter re-enters the proxy
        await frame.evaluate(() => { window.__w.location.href = '/p3'; });
        await waitForTabTitle(page, 'Page 3');
        const tabs = await tabsInfo(page);
        assert.ok(tabs.some((t) => t.url === fixtureBase + '/p3'));

        // and handle.close() closes that tab
        await frame.evaluate(() => { window.__w.close(); });
        await waitForTabCount(page, 2);
        assert.equal(await frame.evaluate(() => window.__w.closed), true);
      });
    });
  });

  it('T-22b: window.open() / window.open("about:blank") returns a handle for a blank tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-22b', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#open-blank');
        await waitForTabCount(page, 2);
        assert.equal(await frame.evaluate(() => window.__ret), 'object');
        const tabs = await tabsInfo(page);
        assert.ok(tabs.some((t) => t.kind === 'blank' || t.url === 'about:blank'));
      });
    });
  });

  it('T-22c: an empty window.open address obtains a context without navigating it; about:blank and null navigate', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-22c', page, async () => {
        const frame = await activeFrame(page);
        // A second named frame, named "null": a null name
        // argument is that name, as a browser reads it.
        await frame.evaluate(() => {
          const f = document.createElement('iframe');
          f.name = 'null';
          f.id = 'nullframe';
          f.src = '/inner';
          document.body.append(f);
        });
        // A child frame's location read from here is its
        // proxied form, so the frame stands identified by its
        // document title, with the href compared for change.
        const stateOf = (id) => frame.evaluate((elId) => {
          const win = document.getElementById(elId).contentWindow;
          let title = '';
          try { title = win.document.title; } catch (err) { /* blank */ }
          return { title, href: win.location.href };
        }, id);
        await pollUntil(() => stateOf('nullframe'),
          (state) => state.title === 'Inner',
          { message: 'the null-named frame loaded' });
        const innerBefore = await stateOf('innerframe');
        assert.equal(innerBefore.title, 'Inner',
          'the inner frame stands on its page');

        // Empty (and omitted) addresses obtain the named frame
        // and _self without navigating either.
        const obtained = await frame.evaluate(() => ({
          inner: typeof window.open('', 'inner'),
          nullName: typeof window.open('', null),
          self: typeof window.open('', '_self'),
          omitted: typeof window.open(undefined, '_self'),
        }));
        assert.deepEqual(obtained, {
          inner: 'object', nullName: 'object',
          self: 'object', omitted: 'object',
        });
        await assertStable(async () => (await stateOf('innerframe')).href, {
          windowMs: 400,
          expected: innerBefore.href,
          message: 'an empty address must not navigate the named frame',
        });
        assert.equal((await stateOf('nullframe')).title, 'Inner',
          'an empty address must not navigate the null-named frame');
        assert.equal((await tabsInfo(page))[0].url, fixtureBase + '/',
          'an empty address must not navigate _self');

        // A null address is the relative address "null"; an
        // explicit about:blank navigates the named frame there.
        await frame.evaluate(() => { window.open(null, 'inner'); });
        await pollUntil(() => stateOf('innerframe'),
          (state) => state.title === 'Not found' &&
            state.href !== innerBefore.href,
          { message: 'a null address navigates to the relative "null"' });
        await frame.evaluate(() => { window.open('about:blank', null); });
        await pollUntil(() => stateOf('nullframe'),
          (state) => state.href === 'about:blank',
          { message: 'about:blank navigates the null-named frame' });

        // And about:blank navigates _self, where the empty
        // address above left it standing.
        await frame.evaluate(() => { window.open('about:blank', '_self'); });
        await pollUntil(async () => (await tabsInfo(page))[0],
          (tab) => tab.kind === 'blank' || tab.url === 'about:blank',
          { message: 'about:blank navigates _self to a blank tab' });
      });
    });
  });

  it('T-32: window.close() closes a script/link-created tab, but is ignored on a user-opened tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-32', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#blank'); // link-created tab
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');
        const scriptFrame = await activeFrame(page);
        // closing itself destroys its own frame mid-call; Playwright's CDP
        // round-trip for evaluate() can surface that as "frame was
        // detached" even though window.close() itself succeeded.
        await scriptFrame.evaluate(() => window.close()).catch(() => {});
        await waitForTabCount(page, 1);

        // No positive DOM signal exists for "the close call was correctly
        // ignored" (the desired outcome is that *nothing* happens), so
        // poll the tab count unchanged over the window.
        const userFrame = await activeFrame(page);
        await userFrame.evaluate(() => window.close()).catch(() => {});
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 300,
          expected: 1,
          message: 'a user-opened tab must not be closed by script',
        });
        assert.equal((await tabsInfo(page)).length, 1, 'a user-opened tab must not be closed by script');
      });
    });
  });

  it('T-73: a window.open() handle can postMessage into the tab it opened', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-73', page, async () => {
        const opener = await activeFrame(page);
        await opener.click('#open-ret'); // opens /p2 in a new (foreground) tab, __w = handle
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');

        // Arm the listener inside the *destination* tab (the one the
        // handle points at), then send from the opener via the handle.
        const destFrame = await activeFrame(page);
        await destFrame.evaluate(() => {
          window.addEventListener('message', (ev) => { window.__lastMessage = ev.data; });
        });
        await opener.evaluate(() => window.__w.postMessage({ hello: 'world' }));
        await destFrame.waitForFunction(() => window.__lastMessage && window.__lastMessage.hello === 'world', null, { polling: 100 });
      });
    });
  });

  it('T-73d: a handle enumerates the tab\'s child frames - length, index and name, judged by origin', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-73d', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const opener = await activeFrame(page);
        const openViaClick = async (url) => {
          await opener.evaluate((u) => {
            document.getElementById('open-child-frames')?.remove();
            const b = document.createElement('button');
            b.id = 'open-child-frames';
            b.textContent = 'open';
            b.onclick = () => { window.__w = window.open(u); };
            document.body.append(b);
          }, url);
          await opener.click('#open-child-frames');
        };
        const innerCommitted = async (popup) => {
          await pollUntil(() => popup.childFrames().length,
            (n) => n >= 1, { message: 'the popup inner frame exists' });
          const inner = popup.childFrames()[0];
          await pollUntil(
            () => inner.evaluate(() => document.title).catch(() => ''),
            (t) => t === 'Inner', { message: 'the popup inner frame loaded' });
          return inner;
        };

        // Same-origin popup: its inner frame stands readable
        // through the handle, one object on every route.
        await openViaClick('/');
        await waitForTabCount(page, 2);
        const popup = await activeFrame(page);
        const inner = await innerCommitted(popup);
        const same = await opener.evaluate(() => {
          const w = window.__w;
          return {
            length: w.length, framesLength: w.frames.length,
            framesIsHandle: w.frames === w,
            identity: w[0] === w.inner && w.frames[0] === w[0],
            parentIsHandle: w.inner.parent === w,
            topIsHandle: w.inner.top === w,
            href: w.inner.location.href,
            title: w.inner.document.title,
          };
        });
        assert.deepEqual(same, {
          length: 1, framesLength: 1, framesIsHandle: true,
          identity: true, parentIsHandle: true, topIsHandle: true,
          href: fixtureBase + '/inner', title: 'Inner',
        });
        await inner.evaluate(() => {
          window.__msgs = [];
          window.addEventListener('message',
            (ev) => window.__msgs.push(ev.data));
        });
        await opener.evaluate(() => {
          window.__w.inner.postMessage({ hi: 'child' }, '*');
        });
        await pollUntil(() => inner.evaluate(() => window.__msgs),
          (m) => m.length === 1 && m[0].hi === 'child',
          { message: 'the popup child received the message' });
        await opener.evaluate(() => { window.__w.close(); });
        await waitForTabCount(page, 1);
        assert.deepEqual(await opener.evaluate(() => ({
          length: window.__w.length,
          index: typeof window.__w[0],
          named: typeof window.__w.inner,
        })), { length: 0, index: 'undefined', named: 'undefined' },
        'a closed tab enumerates no child frames');

        // Cross-origin popup: the child frame stands enumerated
        // and named, and nothing of its document reads.
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        await openViaClick(otherBase + '/');
        await waitForTabCount(page, 2);
        const xPopup = await activeFrame(page);
        const xInner = await innerCommitted(xPopup);
        const cross = await opener.evaluate(() => {
          const w = window.__w;
          const read = (fn) => {
            try { return fn(); } catch (err) { return 'THROW:' + err.name; }
          };
          return {
            length: w.length,
            identity: w[0] === w.inner,
            parentIsHandle: w.inner.parent === w,
            topIsHandle: w.inner.top === w,
            name: w.inner.name,
            href: read(() => w.inner.location.href),
            title: read(() => w.inner.document.title),
          };
        });
        assert.deepEqual(cross, {
          length: 1, identity: true, parentIsHandle: true,
          topIsHandle: true, name: 'inner',
          href: 'THROW:SecurityError', title: 'THROW:SecurityError',
        });
        await xInner.evaluate(() => {
          window.__msgs = [];
          window.addEventListener('message',
            (ev) => window.__msgs.push(ev.data));
        });
        await opener.evaluate((origin) => {
          window.__w.inner.postMessage({ hi: 'xchild' }, origin);
          window.__w.inner.postMessage({ hi: 'wrong' },
            'https://example.invalid');
        }, otherBase);
        await pollUntil(() => xInner.evaluate(() => window.__msgs),
          (m) => m.length >= 1,
          { message: 'the cross-origin child received the message' });
        assert.deepEqual(await xInner.evaluate(() => window.__msgs),
          [{ hi: 'xchild' }],
          'only the exact-origin message stands delivered');
        assert.deepEqual(direct, [], 'no direct connection stands made');
      });
    });
  });

  it('T-73b: handle.postMessage is fail-closed - delivered only to a positively identified receiver the opener named or the tab trusts', async () => {
    // Drives the real createBridgeProxy() with a fake tab manager whose iframe
    // location we control, so every branch of the guard is checked
    // deterministically without a proxied site.
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-73b', page, async () => {
        const results = await page.evaluate(() => {
          const Y = window.Yoroxy;
          const site = (u) => Y.url.abs(Y.url.proxyPath('/sj/test-controller/test-frame/', u));
          const sent = [];
          const A = 'https://a.example/x';
          // Tabs are real records (tabModel.createTabRecord), so
          // a field the bridge or guard starts reading is the
          // field production tabs carry, not a hand-copied subset
          // that silently lacks it. Only the iframe window is
          // fake: its location is what the guard reads, and its
          // postMessage is where deliveries are counted.
          const makeTab = (id, href, origin) => {
            const win = {
              location: { href },
              postMessage: (m, o) => sent.push({ m, o }),
            };
            const tab = Y.tabModel.createTabRecord({
              id, iframe: { contentWindow: win }, origin,
            });
            tab.kind = 'web';
            tab.url = A;
            tab.win = win;
            return tab;
          };
          let navSeq = 0;
          const setup = (tab) => {
            // The bridge only opens tabs for a caller it can place in a tab,
            // so the fake manager knows one opener tab. Its event
            // listeners live in this setup alone: a later setup's
            // load must not fire an earlier guard's listeners
            // (each guard would learn origins for a tab it never
            // opened), which the shared list this replaces did.
            const openerTab = makeTab('opener', site(A), 'user');
            const listeners = new Map();
            const tabs = {
              on: (type, fn) => {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
              },
              tabForWindow: (w) => (w === openerTab.win ? openerTab : null),
              getActive: () => openerTab,
              getTabs: () => [openerTab, tab],
              findByName: () => null,
              // Creating/navigating starts a shell load: a fresh
              // positive navigation token, which is what the
              // guard binds redirect learning to.
              createTab: (opts) => {
                tab.url = opts.target;
                tab.navToken = ++navSeq;
                return tab;
              },
              navigate: (t, url) => { t.url = url; t.navToken = ++navSeq; },
              reload: () => {},
              activate: () => {},
              close: () => {},
              rename: () => {},
            };
            const bridge = Y.createBridgeProxy({ tabs, activation: () => true });
            const handle = bridge.openTab({
              url: A, opener: openerTab.win, userActivated: true, source: 'script',
            }).window;
            // The load landing the tab manager reports
            // (tab-manager.js onLoad): this tab, the token of
            // the shell load standing when it landed, started
            // by the shell, not failed.
            const loaded = () => {
              for (const fn of listeners.get('load') || []) {
                fn({ tab, token: tab.navToken, shellStarted: true, failed: false });
              }
            };
            return { handle, loaded };
          };
          // returns how many messages reached the iframe
          const attempt = (href, { learn = true, mutate, args = [] } = {}) => {
            const tab = makeTab('fake', site(A), 'script');
            const { handle, loaded } = setup(tab);
            if (learn) loaded();
            tab.win.location.href = href;
            if (mutate) mutate(tab);
            sent.length = 0;
            handle.postMessage({ n: 1 }, ...args);
            return sent.length;
          };
          const out = {};
          out.requestedOrigin = attempt(site(A));
          out.usesOwnOrigin = sent[0] && sent[0].o === window.location.origin;
          out.requestedOriginNeverLearned = attempt(site(A), { learn: false });
          out.otherOrigin = attempt(site('https://evil.example/'));
          out.otherOriginNeverLearned = attempt(site('https://evil.example/'), { learn: false });
          out.otherOriginWhileLoading = attempt(site('https://evil.example/'), { mutate: (t) => { t.loadState = 'loading'; t.pending = site('https://evil.example/'); } });
          out.requestedOriginWhileLoading = attempt(site(A), { mutate: (t) => { t.loadState = 'loading'; t.pending = site('https://evil.example/'); } });
          out.internalPage = attempt(Y.url.abs(Y.url.internalPath({ kind: 'internal', name: 'newtab' })));
          out.unproxiedAppPath = attempt(window.location.origin + '/scramjet/scramjet.js');
          out.blank = attempt('about:blank');
          out.blankWithSiteTarget = attempt('about:blank', { args: ['https://a.example'] });
          out.locationThrows = attempt(site(A), { mutate: (t) => { Object.defineProperty(t.win, 'location', { get() { throw new Error('cross-origin'); } }); } });
          out.closed = attempt(site(A), { mutate: (t) => { t.closed = true; } });
          out.targetMatches = attempt(site(A), { args: ['https://a.example'] });
          out.targetWildcard = attempt(site(A), { args: ['*'] });
          out.targetOptionsObject = attempt(site(A), { args: [{ targetOrigin: 'https://a.example' }] });
          out.targetMismatch = attempt(site(A), { args: ['https://other.example'] });
          // an explicit targetOrigin that matches is honoured even for an origin the tab was never trusted for
          out.explicitTargetUntrustedOrigin = attempt(site('https://login.example/'), { args: ['https://login.example'] });
          out.explicitTargetUntrustedNeverLearned = attempt(site('https://login.example/'), { learn: false, args: ['https://login.example'] });
          out.explicitTargetObjectUntrusted = attempt(site('https://login.example/'), { args: [{ targetOrigin: 'https://login.example' }] });
          out.explicitTargetWrongPort = attempt(site('https://login.example:8443/'), { args: ['https://login.example'] });
          out.explicitTargetWrongScheme = attempt(site('http://login.example/'), { args: ['https://login.example'] });
          out.explicitTargetOnInternalPage = attempt(Y.url.abs(Y.url.internalPath({ kind: 'internal', name: 'settings' })), { args: [window.location.origin] });
          out.wildcardUntrustedOrigin = attempt(site('https://login.example/'), { args: ['*'] });
          out.omittedTargetUntrustedOrigin = attempt(site('https://login.example/'));
          out.targetSlashOpenerOrigin = attempt(site(A), { args: ['/'] });
          {
            // a first-load redirect (a -> b) is learned; the requested origin stays allowed; a third origin is not
            const tab = makeTab('fake', site(A), 'script');
            const { handle, loaded } = setup(tab);
            tab.win.location.href = site('https://b.example/landing');
            loaded();
            sent.length = 0; handle.postMessage({ n: 1 }); out.redirectTarget = sent.length;
            tab.win.location.href = site('https://a.example/back');
            sent.length = 0; handle.postMessage({ n: 2 }); out.backToRequested = sent.length;
            tab.win.location.href = site('https://evil.example/');
            sent.length = 0; handle.postMessage({ n: 3 }); out.laterThirdOrigin = sent.length;
            // the opener choosing a new destination itself authorises it
            handle.location.href = 'https://c.example/';
            tab.win.location.href = site('https://c.example/');
            sent.length = 0; handle.postMessage({ n: 4 }); out.openerNavigated = sent.length;
          }
          return out;
        });
        const expected = {
          requestedOrigin: 1,
          usesOwnOrigin: true,
          requestedOriginNeverLearned: 1,
          otherOrigin: 0,
          otherOriginNeverLearned: 0,
          otherOriginWhileLoading: 0,
          requestedOriginWhileLoading: 1, // the document inside the iframe is what receives it
          internalPage: 0,
          unproxiedAppPath: 0,
          blank: 1,
          blankWithSiteTarget: 0,
          locationThrows: 0,
          closed: 0,
          targetMatches: 1,
          targetWildcard: 1,
          targetOptionsObject: 1,
          targetMismatch: 0,
          explicitTargetUntrustedOrigin: 1,
          explicitTargetUntrustedNeverLearned: 1,
          explicitTargetObjectUntrusted: 1,
          explicitTargetWrongPort: 0,
          explicitTargetWrongScheme: 0,
          explicitTargetOnInternalPage: 0,
          wildcardUntrustedOrigin: 0,
          omittedTargetUntrustedOrigin: 0,
          targetSlashOpenerOrigin: 1, // '/' names the opener's origin, which the tab is on
          redirectTarget: 1,
          backToRequested: 1,
          laterThirdOrigin: 0,
          openerNavigated: 1,
        };
        assert.deepEqual(results, expected);
      });
    });
  });

  it('T-73c: the bridge keeps an empty address apart from about:blank, and a handle location reads the standing document', async () => {
    // The real createBridgeProxy() over a fake tab manager, as
    // T-73b: the named tab, its pending destination and the
    // document standing in it are set independently, which a
    // live tab cannot be made to hold still for.
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-73c', page, async () => {
        const results = await page.evaluate(() => {
          const Y = window.Yoroxy;
          const site = (u) =>
            Y.url.abs(Y.url.proxyPath('/sj/test-controller/test-frame/', u));
          const A = 'https://a.example/x?y=1';
          const PENDING = 'https://pending.example/secret?q=2';
          const makeTab = (id, href) => {
            const win = { location: { href }, postMessage: () => {} };
            const tab = Y.tabModel.createTabRecord({
              id, iframe: { contentWindow: win }, origin: 'user',
            });
            tab.kind = 'web';
            tab.url = A;
            tab.win = win;
            return tab;
          };
          const setup = ({ existing = null, activation = true } = {}) => {
            const openerTab = makeTab('opener', site(A));
            const navCalls = [];
            const created = [];
            const toasts = [];
            const tabs = {
              on: () => {},
              tabForWindow: (w) => (w === openerTab.win ? openerTab : null),
              getActive: () => openerTab,
              getTabs: () => [openerTab, existing].filter(Boolean),
              findByName: (name) =>
                existing && existing.name === name ? existing : null,
              createTab: (opts) => {
                const tab = makeTab('created-' + created.length,
                  'about:blank');
                tab.name = opts.name;
                created.push(opts);
                return tab;
              },
              navigate: (t, target) => { navCalls.push({ t, target }); },
              reload: () => {},
              activate: () => {},
              close: () => {},
              rename: () => {},
            };
            const bridge = Y.createBridgeProxy({
              tabs,
              activation: () => activation,
              toast: (opts) => { toasts.push(opts); },
            });
            const open = (url, name) => bridge.openTab({
              url, name, opener: openerTab.win,
              userActivated: true, source: 'script',
            });
            return { openerTab, navCalls, created, toasts, open };
          };
          const out = {};

          // An empty address obtains the named tab and navigates
          // nothing; about:blank navigates it there; an empty
          // address with no named tab creates a blank one.
          {
            const existing = makeTab('named', site(A));
            existing.name = 'foo';
            const s = setup({ existing });
            const got = s.open('', 'foo');
            out.emptyExistingHandle = !!got.window;
            out.emptyExistingNav = s.navCalls.length;
            s.open('about:blank', 'foo');
            out.blankExistingNav = s.navCalls.map((c) => c.target);
            const fresh = setup({});
            fresh.open('', 'bar');
            out.emptyCreatedTarget = fresh.created[0] &&
              fresh.created[0].target;
          }

          // The handle's location is the document standing in
          // the tab, never the pending destination tab.url
          // names while a load is in flight, and never the
          // display form tab.url settles to.
          {
            const existing = makeTab('named', site(A));
            existing.name = 'foo';
            existing.url = PENDING;
            existing.pending = PENDING;
            const s = setup({ existing });
            const handle = s.open('', 'foo').window;
            out.pendingHref = handle.location.href;
            out.pendingOrigin = handle.location.origin;
            existing.win.location.href = 'about:blank';
            out.blankHref = handle.location.href;
            existing.win.location.href = Y.url.abs(
              Y.url.internalPath({ kind: 'internal', name: 'newtab' }));
            out.internalHref = handle.location.href;
            // A relative assignment from a blank opener document
            // whose tab is loading resolves against no pending
            // destination: it navigates nowhere. An absolute one
            // carries no initiator origin from that destination.
            existing.win.location.href = 'about:blank';
            s.openerTab.win.location.href = 'about:blank';
            s.openerTab.url = PENDING;
            s.openerTab.pending = PENDING;
            handle.location.href = 'rel';
            out.relativeFromPendingNav = s.navCalls.length;
            handle.location.href = 'https://c.example/';
            out.absoluteFromPendingTarget = s.navCalls.length
              ? s.navCalls[s.navCalls.length - 1].target : null;
          }

          // A blocked pop-up names the asking document's site,
          // not the opener tab's pending destination, and its
          // Open action keeps '' and about:blank apart.
          {
            const existing = makeTab('named', site(A));
            existing.name = 'foo';
            const s = setup({ existing, activation: false });
            s.openerTab.url = PENDING;
            s.openerTab.pending = PENDING;
            s.open('', 'foo');
            out.blockedEmptyMessage = s.toasts[0] && s.toasts[0].message;
            s.toasts[0].onAction();
            out.blockedEmptyNav = s.navCalls.length;
            s.open('about:blank', 'foo');
            out.blockedBlankMessage = s.toasts[1] && s.toasts[1].message;
            s.toasts[1].onAction();
            out.blockedBlankNav = s.navCalls.map((c) => c.target);
          }
          return out;
        });
        assert.deepEqual(results, {
          emptyExistingHandle: true,
          emptyExistingNav: 0,
          blankExistingNav: ['about:blank'],
          emptyCreatedTarget: 'about:blank',
          pendingHref: 'https://a.example/x?y=1',
          pendingOrigin: 'https://a.example',
          blankHref: 'about:blank',
          internalHref: '',
          relativeFromPendingNav: 0,
          absoluteFromPendingTarget: 'https://c.example/',
          blockedEmptyMessage:
            'Pop-up blocked: a.example tried to open a blank tab.',
          blockedEmptyNav: 0,
          blockedBlankMessage:
            'Pop-up blocked: a.example tried to open a blank tab.',
          blockedBlankNav: ['about:blank'],
        });
      });
    });
  });

  it('T-74: the bridge accepts a URL at the 32768-char limit and rejects one past it', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-74', page, async () => {
        const frame = await activeFrame(page);
        const beforeTabs = await tabsInfo(page);
        const before = beforeTabs.length;
        const beforeIds = new Set(beforeTabs.map((t) => t.id));
        // The padding rides in the fragment, so the accepted
        // address still loads the fixture page: a 32k query would
        // be refused by the fixture server's header limit instead.
        const urlOfLength = (length) => {
          const prefix = `${fixtureBase}/p2#`;
          return prefix + 'x'.repeat(length - prefix.length);
        };
        await frame.evaluate((longUrl) => {
          window.top.__yoroxyShell.openTab({ url: longUrl, active: true, opener: window, source: 'script', userActivated: true });
        }, urlOfLength(32769));
        // Asserting an absence (no tab created) has no positive condition
        // to wait on, so poll the tab count unchanged over the window.
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 300,
          expected: before,
          message: 'a 32769-char URL must be rejected, no tab created',
        });
        assert.equal((await tabsInfo(page)).length, before, 'a 32769-char URL must be rejected, no tab created');

        await frame.evaluate((longUrl) => {
          window.top.__yoroxyShell.openTab({ url: longUrl, active: true, opener: window, source: 'script', userActivated: true });
        }, urlOfLength(32768));
        // The accepted tab is the one whose id is new, waited
        // on by its address: a count alone resolves before the
        // address lands, and slicing by position assumes the
        // new tab appends.
        const added = await pollUntil(
          async () => (await tabsInfo(page)).filter((t) => !beforeIds.has(t.id)),
          (tabs) => tabs.length === 1 && tabs[0].url.startsWith(`${fixtureBase}/p2#`),
          { timeoutMs: 15000, message: 'a 32768-char URL is accepted at the long address' },
        );
        assert.equal(added.length, 1, 'a 32768-char URL is accepted');
      });
    });
  });

  it('T-75: the bridge rejects a javascript: URL passed directly', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-75', page, async () => {
        const frame = await activeFrame(page);
        const before = (await tabsInfo(page)).length;
        await frame.evaluate(() => {
          window.top.__yoroxyShell.openTab({ url: 'javascript:alert(1)', active: true, opener: window, source: 'script', userActivated: true });
        });
        // Same reasoning as above: poll the count unchanged to confirm
        // the rejection produced no tab.
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 300,
          expected: before,
          message: 'a javascript: URL must be rejected, no tab created',
        });
        assert.equal((await tabsInfo(page)).length, before);

        // Positive control for the window above (an unproven
        // constant, see support/stable.mjs): the same bridge call
        // with an ordinary address does open a tab.
        await frame.evaluate((url) => {
          window.top.__yoroxyShell.openTab({ url, active: true, opener: window, source: 'script', userActivated: true });
        }, fixtureBase + '/p2');
        await waitForTabCount(page, before + 1);
      });
    });
  });
});
