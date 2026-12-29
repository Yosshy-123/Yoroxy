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
 *   NEW-T38  copying a selection containing an image hands over
 *            its real address without this browser fetching it;
 *            passkey, federated and digital credential requests
 *            are refused without a prompt, their permission
 *            queries and idle-detection answer denied, an invalid
 *            protocol handler registration is refused, and a
 *            printed page's links carry the real address
 *   NEW-T50  rich text copied out and pasted back into a
 *            contentEditable, markup copied outside the shell,
 *            and a link dragged into the editor all insert with
 *            their addresses proxied in the document the browser
 *            holds and no direct request, pasted script, handlers,
 *            javascript: links and srcdoc are stripped as a
 *            native paste strips them, beforeinput and input
 *            fire and undo removes the paste, and a plain-text
 *            paste, a file paste and a page-claimed paste stand
 *            native
 *   NEW-T51  execCommand insertHTML (absolute and relative
 *            addresses), insertImage and createLink stand
 *            proxied with no direct request and read back as
 *            written, and a cut whose clipboard data is scrubbed
 *            fires input, carries the real address and undoes
 *   NEW-T39  a pushState while the document loads keeps its
 *            initial entry: Back lands on it, Forward returns
 *            with the pushed state, and a pushState followed at
 *            once by history.back() steps back
 *   NEW-T40  the address a static import generates carries $io
 *            codec-encoded, a module worker importing a module
 *            runs, and two SharedWorker constructions naming one
 *            worker reach one shared instance, partitioned by
 *            the top document's origin between an embedded and a
 *            top-level context
 *   NEW-T42  a stack trace names the site's own address, keeps
 *            its message, and names no injected script or frame id;
 *            a meta / usemap address in protocol-relative form or
 *            in an open shadow tree stands proxied, and a non-meta
 *            content attribute stands as written
 *   NEW-T41  bulk inline-handler markup is rewritten without
 *            recompiling the rewriter per handler, and the
 *            handlers still run rewritten
 *   NEW-T45  bulk DOM writes (innerHTML, href property,
 *            setAttribute, style url(), textContent, appends)
 *            keep the page-visible values they wrote, one style
 *            object per element, and the mutation scans still
 *            scrub a leaf meta / background and reach an
 *            embed nested in a container
 *   NEW-T14  same-page anchors whose ids contain a space or non-ASCII, or
 *            start with '~', scroll to their target, by link click and by
 *            a page script assigning location.hash
 *   NEW-T15  a cross-page anchor and address-bar URLs with those fragments
 *            land on their target with the fragment intact
 *   NEW-T16  a meta refresh to a URL with a fragment (and a query) lands
 *            on the fragment target and replaces its history entry
 *   NEW-T17  a permission request from a page at a '~' fragment is
 *            attributed to the site's origin, not this app's
 *   NEW-T20  the workers a proxied page starts run encapsulated:
 *            classic dedicated, blob, module and shared scripts
 *            load through the proxy, their relative fetches and
 *            WebSockets reach the site, and so do classic and
 *            shared workers started after load by absolute
 *            address, a blob worker's importScripts and a blob
 *            shared worker;
 *            a page script's location names the site, and a
 *            WebSocket built from it reaches the site; the relay
 *            port cannot be replaced by a port the page sends,
 *            a cross-origin Worker or SharedWorker is refused as
 *            in a browser, a worker WebSocket carries the
 *            destination's cookies, and terminate / self.close
 *            close the relayed socket; the judged script address
 *            is the one handed on (one conversion), another
 *            site's blob is refused or fails as a Worker,
 *            SharedWorker, fetch, XHR and import and revoking it
 *            leaves this site's blob standing, and a cross-origin
 *            worklet module is refused while a same-origin one
 *            loads
 *   NEW-T21  an HTTP Refresh header (absolute, relative, nested
 *            frame) refreshes inside the proxy and a non-http(s)
 *            one does not navigate; a script-inserted meta
 *            refresh deep in the body refreshes its own frame,
 *            nested included; a redirect to a non-http(s) scheme
 *            settles on an error document and stops loading
 *   NEW-T22  a sandboxed frame's top navigation, pop-ups, form,
 *            download and modal are all refused while its self
 *            navigation stands; a sandboxed srcdoc frame's
 *            pop-ups, named targets, form and top navigation
 *            stand or fall by its tokens alone, a pop-up
 *            inheriting them without the escape token; a
 *            detached _blank click() opens
 *            a shell tab, a javascript: _blank link opens
 *            nothing, window.open features read whitespace
 *            separators and false values, Ctrl/Shift POST form
 *            clicks open shell tabs, and an unknown-scheme form
 *            asks through the shell before handing off
 *   NEW-T23  storage is separated per site (local/session storage,
 *            IndexedDB, Cache Storage, OPFS, BroadcastChannel, Web
 *            Locks, cookies memory-only) and Settings site-data
 *            deletion removes exactly that host's entries, OPFS
 *            directory and cookies included
 *   NEW-T43  a cross-site frame hooked in its initial blank
 *            document holds its own site's local/session storage
 *            and its SameSite=None with Secure cookies (a plain
 *            cookie write there is refused, as a browser refuses
 *            it) once committed, never its embedder's, however
 *            often the embed is repeated, while a same-site
 *            embed holds the embedder's in full; a frame
 *            sandboxed without allow-same-origin holds neither
 *            site's, and an about:blank frame still inherits its
 *            embedder's; the sandboxed frame's workers share its
 *            opaque namespace, never the site's or another
 *            sandboxed frame's, and its network requests (fetch,
 *            XHR, beacon, EventSource, WebSocket, Cache.add) carry
 *            no cookies and an Origin of "null" and plant none;
 *            a pop-up it opens without
 *            allow-popups-to-escape-sandbox inherits that
 *            opacity however it is opened, and with the token
 *            it holds its own site's storage
 *   NEW-T44  the credentials mode the browser put on a request
 *            decides its cookies on every route (fetch, XHR,
 *            anonymous elements, redirects: omit and cross-origin
 *            same-origin carry and plant none, include does);
 *            dynamic import and import.meta.resolve resolve
 *            exact, prefix, scope, null and unregistered import-map
 *            entries; postMessage targetOrigin is judged against
 *            the recipient's real origin and a sandbox-opaque
 *            sender's origin is "null"
 *   NEW-T52  a sandbox-opaque frame's self navigations (link,
 *            form GET and POST, meta refresh) send no Referer,
 *            no plain cookie and a cross-site fetch site, its
 *            _blank opens keep the opaque initiator headers
 *            with the top-level cookie set, a plain _blank link
 *            or form carries its Referer, Origin and fetch site
 *            (noreferrer standing the Referer down alone), a
 *            worker answers its site's origin or "null" when
 *            sandboxed, and a converted object/embed iframe's
 *            src reads back as the real address
 *   NEW-T53  form and link navigations are judged by the
 *            initiating document, never the destination
 *            frame's: a third-party frame's form POST to itself
 *            or a named sibling sends only the SameSite=None
 *            set with its own Origin and Referer, its _parent
 *            submission the full set, a top document's named
 *            and noreferrer submissions the sets and headers a
 *            browser sends (an Origin of "null" into the new
 *            tab a noreferrer form creates, the standing frame
 *            navigated as it stands otherwise), a
 *            sandbox-opaque frame's named, self and _parent
 *            navigations the cross-site sets with an Origin of
 *            "null", and a srcdoc document stands on its
 *            embedder for cookies, Origin and Referer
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
import { assertStable, pollUntil } from '../support/stable.mjs';
import { browserEngineName } from '../support/browser.mjs';
import { decide, promptVisible, waitForPrompt } from '../support/permission-dialog.mjs';

const atUrl = (page, url) =>
  page.waitForFunction(
    (u) => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t.url === u && t.loadState !== 'loading';
    },
    url,
    { timeout: 15000, polling: 100 }
  );

/* The frame has scrolled its anchor target with this id into view. */
const atAnchor = (frame, id) =>
  frame.waitForFunction(
    (targetId) => {
      const el = document.getElementById(targetId);
      if (!el) return false;
      const top = el.getBoundingClientRect().top;
      return scrollY > 50 && top > -5 && top < 200;
    },
    id,
    { timeout: 15000, polling: 100 }
  );

const clickBack = (page) => page.click('#back-btn');
const clickForward = (page) => page.click('#forward-btn');

/*
 * No real browser page opened, judged over a window rather than
 * at an instant: a real page opened by the click could still be
 * on its way when the shell tab it should have been is already
 * counted, so the flag must stay false while that window passes.
 */
const assertNoRealPage = (opened) => assertStable(opened, {
  windowMs: 400,
  expected: false,
  message: 'no real browser tab/window should ever open',
});

/* Requests that reach the fixture origin directly, bypassing
 * the proxy: the list a paste, drop or copy must leave empty. */
const watchDirect = (page, fixtureBase) => {
  const direct = [];
  page.on('request', (req) => {
    try {
      if (new URL(req.url()).origin ===
          new URL(fixtureBase).origin) direct.push(req.url());
    } catch { /* not a URL the fixture could own */ }
  });
  return direct;
};

/* Every element's raw attributes as the browser itself holds
 * them, read over CDP as in NEW-T13 (the page realm hands back
 * the real address either way), each with the ids of its
 * ancestors. Chromium only; null elsewhere. */
const rawAttrEntries = async (page, context) => {
  if (browserEngineName() !== 'chromium') return null;
  const cdp = await context.newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument',
      { depth: -1, pierce: true });
    const entries = [];
    const walk = (node, ancestors) => {
      const list = node.attributes || [];
      const attrs = {};
      for (let i = 0; i < list.length; i += 2) {
        attrs[list[i]] = list[i + 1];
      }
      entries.push({ attrs, ancestors });
      const next = attrs.id ? [...ancestors, attrs.id] : ancestors;
      for (const child of node.children || []) walk(child, next);
      if (node.contentDocument) walk(node.contentDocument, next);
      for (const shadow of node.shadowRoots || []) walk(shadow, next);
    };
    walk(root, []);
    return entries;
  } finally {
    await cdp.detach().catch(() => {});
  }
};

/* A contentEditable editor in the page, logging its
 * beforeinput and input events under window[logName]. */
const makeEditor = (frame, id, html, logName) =>
  frame.evaluate(({ id, html, logName }) => {
    const ed = document.createElement('div');
    ed.id = id;
    ed.contentEditable = 'true';
    ed.innerHTML = html;
    document.body.appendChild(ed);
    window[logName] = [];
    for (const type of ['beforeinput', 'input']) {
      ed.addEventListener(type, (ev) => {
        window[logName].push(type + ':' + (ev.inputType || ''));
      });
    }
  }, { id, html, logName });

const focusEditorEnd = (frame, id) => frame.evaluate((editorId) => {
  const ed = document.getElementById(editorId);
  ed.focus();
  const sel = getSelection();
  sel.selectAllChildren(ed);
  sel.collapseToEnd();
}, id);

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
            '  \'/icon.png?blockedkeyword=youtube-htmlimg">\';' +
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
              'kw-img': ['src'],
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
              'kw-form': ['action'],
              'kw-image-input': ['src'],
              'kw-table': ['background'],
              'kw-blockquote': ['cite'],
              'kw-q': ['cite'],
              'kw-longdesc': ['src', 'longdesc'],
              'kw-css': ['href'],
              'kw-script': ['src'],
              'kw-usemap': ['src', 'usemap'],
              'kw-area': ['href'],
              'kw-svg-a': ['xlink:href'],
              'kw-svg-image': ['xlink:href'],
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
              'dyn-iframe': ['src'],
              'dyn-video': ['poster', 'src'],
              'dyn-object': ['src'],
              'dyn-script': ['src'],
              'dyn-link': ['href'],
              'dyn-audio': ['src'],
              'dyn-html-a': ['href'],
              'dyn-html-img': ['src'],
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

  it('NEW-T38: image copy fetches nothing directly and impossible ceremonies refuse without a prompt', async () => {
    await withShellTest({ loadPath: '/keyword-urls?blockedkeyword=youtube' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T38', page, async () => {
          await context.grantPermissions(
            ['clipboard-read', 'clipboard-write'], { origin: appBase });
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          await frame.evaluate(() => {
            const img = document.getElementById('kw-img');
            const range = document.createRange();
            range.selectNode(img);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            img.focus();
          });
          await page.keyboard.press('Control+c');
          await page.waitForTimeout(500);
          assert.deepEqual(direct, [],
            'copying an image selection makes no direct request');
          const copyHtml = await page.evaluate(async () => {
            const items = await navigator.clipboard.read();
            for (const item of items) {
              if (item.types.includes('text/html')) {
                return await (await item.getType('text/html')).text();
              }
            }
            return '';
          });
          assert.ok(copyHtml.includes(
            `${fixtureBase}/icon.png?blockedkeyword=youtube-img`),
            `image copy html carries the real address: ${copyHtml}`);
          assert.ok(!copyHtml.includes('/sj/'),
            `image copy html carries no proxied form: ${copyHtml}`);

          const refused = await frame.evaluate(async () => {
            const out = {};
            const attempt = async (name, run) => {
              try { out[name] = String(await run()); }
              catch (err) { out[name] = err.name; }
            };
            await attempt('passkey', () => navigator.credentials.get({
              publicKey: {
                challenge: new Uint8Array(16),
                rpId: location.hostname,
              },
            }));
            await attempt('federated', () => navigator.credentials.get({
              identity: {
                providers: [{
                  configURL: `${location.origin}/fedcm.json`,
                  clientId: 'x',
                }],
              },
            }));
            await attempt('digital', () => navigator.credentials.get({
              digital: {
                requests: [{
                  protocol: 'openid4vp-v1-unsigned', data: {},
                }],
              },
            }));
            for (const name of ['idle-detection',
              'publickey-credentials-get', 'identity-credentials-get']) {
              out[name] =
                (await navigator.permissions.query({ name })).state;
            }
            try {
              navigator.registerProtocolHandler(
                'javascript', 'https://example.com/?%s');
              out.protocol = 'accepted';
            } catch (err) { out.protocol = err.name; }
            const link = document.getElementById('kw-link');
            window.dispatchEvent(new Event('beforeprint'));
            out.printHref = link.href;
            window.dispatchEvent(new Event('afterprint'));
            out.afterPrintHref = link.href;
            return out;
          });
          assert.equal(refused.passkey, 'SecurityError');
          assert.equal(refused.federated, 'NetworkError');
          assert.equal(refused.digital, 'NotAllowedError');
          assert.equal(refused['idle-detection'], 'denied');
          assert.equal(refused['publickey-credentials-get'], 'denied');
          assert.equal(refused['identity-credentials-get'], 'denied');
          assert.equal(refused.protocol, 'SecurityError');
          assert.equal(refused.printHref,
            `${fixtureBase}/p2?blockedkeyword=youtube-link`);
          assert.equal(refused.afterPrintHref, refused.printHref);
          assert.equal(await promptVisible(page), false,
            'no prompt is shown for a request that cannot succeed');
        });
      });
  });

  it('NEW-T50: pasting or dropping rich text back into an editor inserts it proxied, never direct', async () => {
    await withShellTest({ loadPath: '/keyword-urls?blockedkeyword=youtube' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T50', page, async () => {
          await context.grantPermissions(
            ['clipboard-read', 'clipboard-write'], { origin: appBase });
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          await makeEditor(frame, 'paste-ed', 'start ', '__pasteLog');
          const focusEnd = () => focusEditorEnd(frame, 'paste-ed');
          const assertProxiedRaw = async (ids) => {
            const raw = await rawAttrEntries(page, context);
            if (!raw) return;
            for (const id of ids) {
              const entry = raw.find((item) => item.attrs.id === id);
              assert.ok(entry, `${id} stands in the document`);
              for (const name of ['href', 'src', 'action', 'poster']) {
                const value = entry.attrs[name];
                if (value) {
                  assert.ok(value.includes('/sj/'),
                    `${id} ${name} stands proxied: ${value}`);
                  assert.ok(!value.startsWith(fixtureBase),
                    `${id} ${name} is not the real address: ${value}`);
                }
              }
            }
          };

          // Copy a link and an image out (the copy carries the
          // real addresses, NEW-T19), then paste them back in:
          // the insertion must not fetch the image directly, and
          // the link must stand proxied in the document.
          await frame.evaluate(() => {
            const link = document.getElementById('kw-link');
            const img = document.getElementById('kw-img');
            const range = document.createRange();
            range.setStartBefore(link);
            range.setEndAfter(img);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            link.focus();
          });
          await page.keyboard.press('Control+c');
          await focusEnd();
          direct.length = 0;
          await page.keyboard.press('Control+v');
          await page.waitForTimeout(600);
          assert.deepEqual(direct, [],
            'pasting copied rich text back makes no direct request');
          const pasted = await frame.evaluate(() => {
            const ed = document.getElementById('paste-ed');
            return {
              log: window.__pasteLog,
              link: ed.querySelector('a')?.getAttribute('href'),
              img: ed.querySelector('img')?.getAttribute('src'),
            };
          });
          assert.equal(pasted.link,
            `${fixtureBase}/p2?blockedkeyword=youtube-link`,
            'the page still reads the real link address');
          assert.equal(pasted.img,
            `${fixtureBase}/icon.png?blockedkeyword=youtube-img`,
            'the page still reads the real image address');
          assert.ok(pasted.log.includes('beforeinput:insertFromPaste'),
            `beforeinput insertFromPaste fires: ${pasted.log}`);
          assert.ok(pasted.log.some((entry) => entry.startsWith('input')),
            `an input event fires: ${pasted.log}`);
          // Undo removes the pasted copy, as a native paste's
          // undo does.
          await page.keyboard.press('Control+z');
          await page.waitForTimeout(300);
          assert.equal(await frame.evaluate(() =>
            document.getElementById('paste-ed').innerHTML), 'start ',
            'undo removes the pasted rich text');

          // Markup copied outside the shell, carrying a script,
          // an event handler and a javascript: link beside the
          // addresses: sanitised as a native paste sanitises,
          // and every address stands proxied.
          await page.evaluate(async (fixture) => {
            const html =
              `<p onclick="window.__pasteX=1">ext ` +
              `<a id="paste-ext-link" href="${fixture}/p2?ext=1">L</a>` +
              `<img id="paste-ext-img" src="${fixture}/icon.png?ext=1" ` +
              `onerror="window.__pasteX=2">` +
              `<span id="paste-ext-style" ` +
              `style="background-image:url(${fixture}/icon.png?ext=2)">s</span>` +
              `<a href="javascript:window.__pasteX=3">j</a></p>` +
              `<script>window.__pasteX=4</scr` + `ipt>` +
              `<iframe id="paste-ext-frame" src="${fixture}/p3?ext=1" ` +
              `srcdoc="<img src='${fixture}/icon.png?ext=3'>"></iframe>` +
              `<iframe id="paste-ext-data" ` +
              `src="data:text/html,<img src='${fixture}/icon.png?ext=data'>">` +
              `</iframe>` +
              `<svg><a href="${fixture}/p2?ext=anim">` +
              `<animate attributeName="href" ` +
              `values="javascript:window.__pasteX=5"/></a></svg>`;
            await navigator.clipboard.write([new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob(['ext L'], { type: 'text/plain' }),
            })]);
          }, fixtureBase);
          await focusEnd();
          direct.length = 0;
          await page.keyboard.press('Control+v');
          await page.waitForTimeout(700);
          assert.deepEqual(direct, [],
            'pasting external HTML makes no direct request');
          const ext = await frame.evaluate(() => {
            const ed = document.getElementById('paste-ed');
            return {
              x: window.__pasteX,
              script: !!ed.querySelector('script'),
              handler: !!ed.querySelector('[onclick], [onerror]'),
              srcdoc: ed.querySelector('iframe')
                ?.getAttribute('srcdoc'),
            };
          });
          assert.equal(ext.x, undefined, 'no pasted script or handler ran');
          assert.equal(ext.script, false, 'the pasted script element is gone');
          assert.equal(ext.handler, false, 'pasted event handlers are gone');
          assert.equal(ext.srcdoc, null, 'the pasted srcdoc is gone');
          await assertProxiedRaw(
            ['paste-ext-link', 'paste-ext-img', 'paste-ext-frame',
             'paste-ext-data']);
          assert.ok(!(await frame.evaluate(() =>
            document.getElementById('paste-ed').innerHTML))
            .includes('javascript:'),
            'no javascript: address stands in the pasted markup');

          // A plain-text paste and a file paste stand native.
          await page.evaluate(async (fixture) => {
            await navigator.clipboard.writeText(`${fixture}/p2?plain=1`);
          }, fixtureBase);
          await focusEnd();
          direct.length = 0;
          await page.keyboard.press('Control+v');
          await page.waitForTimeout(400);
          assert.deepEqual(direct, [], 'a plain-text paste loads nothing');
          assert.ok((await frame.evaluate(() =>
            document.getElementById('paste-ed').textContent))
            .includes(`${fixtureBase}/p2?plain=1`),
            'the plain text stands as text');
          await page.evaluate(async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 2;
            canvas.height = 2;
            const blob = await new Promise((resolve) =>
              canvas.toBlob(resolve, 'image/png'));
            await navigator.clipboard.write([new ClipboardItem({
              'image/png': blob,
            })]);
          });
          await focusEnd();
          const imgsBefore = await frame.evaluate(() =>
            document.getElementById('paste-ed')
              .querySelectorAll('img').length);
          await page.keyboard.press('Control+v');
          await page.waitForTimeout(600);
          assert.ok(await frame.evaluate(() =>
            document.getElementById('paste-ed')
              .querySelectorAll('img').length) > imgsBefore,
            'a pasted image file still inserts an image');
          assert.deepEqual(direct, [], 'a file paste loads nothing directly');

          // A page handler that claims the paste keeps it.
          await frame.evaluate(() => {
            const ed = document.getElementById('paste-ed');
            ed.addEventListener('paste', (ev) => {
              ev.preventDefault();
              document.execCommand('insertText', false, 'CLAIMED');
            }, { once: true });
          });
          await page.evaluate(async (fixture) => {
            await navigator.clipboard.write([new ClipboardItem({
              'text/html': new Blob(
                [`<a href="${fixture}/p2?claimed=1">C</a>`],
                { type: 'text/html' }),
              'text/plain': new Blob(['C'], { type: 'text/plain' }),
            })]);
          }, fixtureBase);
          await focusEnd();
          await page.keyboard.press('Control+v');
          await page.waitForTimeout(400);
          assert.ok((await frame.evaluate(() =>
            document.getElementById('paste-ed').textContent))
            .includes('CLAIMED'),
            'a page-claimed paste stands as the page left it');

          // Dragging a link into the editor drops it proxied.
          await frame.evaluate((fixture) => {
            const a = document.createElement('a');
            a.id = 'paste-draglink';
            a.href = `${fixture}/p3?drag=1`;
            a.textContent = 'draglink';
            a.style.display = 'block';
            document.body.appendChild(a);
            const ed = document.getElementById('paste-ed');
            ed.innerHTML = 'drop here ';
            window.__pasteLog = [];
          }, fixtureBase);
          const pts = await frame.evaluate(() => {
            const ra = document.getElementById('paste-draglink')
              .getBoundingClientRect();
            const re = document.getElementById('paste-ed')
              .getBoundingClientRect();
            return {
              from: { x: ra.x + 20, y: ra.y + ra.height / 2 },
              to: { x: re.x + 40, y: re.y + 5 },
            };
          });
          const frameBox = await page.evaluate(() => {
            const frames = [...document.querySelectorAll('.tab-frame')];
            const f = frames.find((el) => el.offsetParent !== null) ||
              frames[0];
            const r = f.getBoundingClientRect();
            return { x: r.x, y: r.y };
          });
          direct.length = 0;
          await page.mouse.move(
            frameBox.x + pts.from.x, frameBox.y + pts.from.y);
          await page.mouse.down();
          await page.mouse.move(
            frameBox.x + pts.from.x + 10, frameBox.y + pts.from.y + 10,
            { steps: 5 });
          await page.mouse.move(
            frameBox.x + pts.to.x, frameBox.y + pts.to.y, { steps: 12 });
          await page.waitForTimeout(300);
          await page.mouse.up();
          await page.waitForTimeout(700);
          assert.deepEqual(direct, [],
            'dropping a link into the editor makes no direct request');
          const dropped = await frame.evaluate(() => {
            const ed = document.getElementById('paste-ed');
            return {
              html: ed.innerHTML,
              log: window.__pasteLog,
              link: ed.querySelector('a')?.getAttribute('href'),
            };
          });
          assert.equal(dropped.link, `${fixtureBase}/p3?drag=1`,
            `the dropped link reads as the real address: ${dropped.html}`);
          assert.ok(dropped.log.includes('beforeinput:insertFromDrop'),
            `beforeinput insertFromDrop fires: ${dropped.log}`);
          assert.ok(dropped.log.some((entry) => entry.startsWith('input')),
            `an input event fires for the drop: ${dropped.log}`);
        });
      });
  });

  it('NEW-T51: insertHTML, insertImage and createLink stand proxied, and a scrubbed cut undoes', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T51', page, async () => {
          await context.grantPermissions(
            ['clipboard-read', 'clipboard-write'], { origin: appBase });
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          await makeEditor(frame, 'exec-ed', 'linkme ', '__execLog');
          const focusEnd = () => focusEditorEnd(frame, 'exec-ed');
          // insertHTML with an absolute and a relative address:
          // neither loads directly, and the page reads both back
          // as written.
          await focusEnd();
          direct.length = 0;
          const inserted = await frame.evaluate((fixture) => {
            const ok = document.execCommand('insertHTML', false,
              `<a href="${fixture}/p3?exec=1">E</a>` +
              `<img src="${fixture}/icon.png?exec=1">` +
              `<img src="/icon.png?exec=rel">`);
            const ed = document.getElementById('exec-ed');
            return {
              ok,
              link: ed.querySelector('a')?.getAttribute('href'),
              imgs: [...ed.querySelectorAll('img')]
                .map((img) => img.getAttribute('src')),
            };
          }, fixtureBase);
          await page.waitForTimeout(600);
          assert.equal(inserted.ok, true, 'insertHTML succeeds');
          assert.deepEqual(direct, [],
            'insertHTML makes no direct request');
          assert.equal(inserted.link, `${fixtureBase}/p3?exec=1`);
          assert.deepEqual(inserted.imgs,
            [`${fixtureBase}/icon.png?exec=1`, '/icon.png?exec=rel'],
            'inserted images read back as written');
          // insertImage and createLink likewise.
          await focusEnd();
          direct.length = 0;
          const imaged = await frame.evaluate((fixture) => {
            const ok = document.execCommand('insertImage', false,
              `${fixture}/icon.png?exec=image`);
            const ed = document.getElementById('exec-ed');
            const imgs = ed.querySelectorAll('img');
            return { ok, src: imgs[imgs.length - 1]
              ?.getAttribute('src') };
          }, fixtureBase);
          await page.waitForTimeout(600);
          assert.equal(imaged.ok, true, 'insertImage succeeds');
          assert.deepEqual(direct, [],
            'insertImage makes no direct request');
          assert.equal(imaged.src, `${fixtureBase}/icon.png?exec=image`);
          const linked = await frame.evaluate((fixture) => {
            const ed = document.getElementById('exec-ed');
            ed.focus();
            const range = document.createRange();
            range.setStart(ed.firstChild, 0);
            range.setEnd(ed.firstChild, 6);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            const ok = document.execCommand('createLink', false,
              `${fixture}/p2?exec=link`);
            return { ok, href: ed.querySelector('a')
              ?.getAttribute('href') };
          }, fixtureBase);
          assert.equal(linked.ok, true, 'createLink succeeds');
          assert.equal(linked.href, `${fixtureBase}/p2?exec=link`,
            'the created link reads as the real address');
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const destinations = raw
              .filter((entry) =>
                entry.ancestors.includes('exec-ed') &&
                (entry.attrs.href || entry.attrs.src))
              .map((entry) => entry.attrs.href || entry.attrs.src);
            assert.ok(destinations.length >= 4,
              `editor destinations were read: ${destinations}`);
            for (const value of destinations) {
              assert.ok(value.includes('/sj/'),
                `an editor destination stands proxied: ${value}`);
              assert.ok(!value.startsWith(fixtureBase),
                `no editor destination is the real address: ${value}`);
            }
          }
          // A cut whose clipboard data is scrubbed (the selection
          // holds a link) still fires input and undoes.
          await frame.evaluate((fixture) => {
            const ed = document.getElementById('exec-ed');
            ed.innerHTML =
              `keep <a href="${fixture}/p2?cut=1">cutme</a> tail`;
            window.__execLog = [];
            ed.focus();
            getSelection().selectAllChildren(ed);
          }, fixtureBase);
          await page.keyboard.press('Control+x');
          await page.waitForTimeout(400);
          const cut = await frame.evaluate(() => ({
            html: document.getElementById('exec-ed').innerHTML,
            log: window.__execLog,
          }));
          assert.ok(!cut.html.includes('cutme'), 'the cut removes the content');
          assert.ok(cut.log.some((entry) => entry.startsWith('input')),
            `the cut fires an input event: ${cut.log}`);
          const clipHtml = await page.evaluate(async () => {
            const items = await navigator.clipboard.read();
            for (const item of items) {
              if (item.types.includes('text/html')) {
                return await (await item.getType('text/html')).text();
              }
            }
            return '';
          });
          assert.ok(clipHtml.includes(`${fixtureBase}/p2?cut=1`),
            `the cut clipboard carries the real address: ${clipHtml}`);
          assert.ok(!clipHtml.includes('/sj/'),
            `the cut clipboard carries no proxied form: ${clipHtml}`);
          await page.keyboard.press('Control+z');
          await page.waitForTimeout(400);
          assert.ok((await frame.evaluate(() =>
            document.getElementById('exec-ed').innerHTML))
            .includes('cutme'),
            'undo restores the cut content');
        });
      });
  });

  it('NEW-T14: same-page anchors with a space, non-ASCII, or leading ~ id scroll to their target', async () => {
    await withShellTest({ loadPath: '/fragment-anchors' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T14', page, async () => {
        const frame = await activeFrame(page);
        const japanese = '\u3042\u3044\u3046';
        const japaneseHash = '#%E3%81%82%E3%81%84%E3%81%86';
        // [control, target id, fragment as the tab shows it, location.hash]
        // location.hash is the proxied fragment form: a leading '~'
        // in a rewritten link is escaped there (%7E) so it cannot be
        // mistaken for the encoded-URL marker, while a page script
        // assigning location.hash writes it literally. Either way the
        // tab shows the real fragment and the anchor scrolls.
        for (const [control, id, shown, hash] of [
          ['#link-space', 'a b', '#a%20b', '#a%20b'],
          ['#link-japanese', japanese, japaneseHash, japaneseHash],
          ['#link-tilde', '~abc', '#~abc', '#%7Eabc'],
          // A page script assigning the raw fragment: the form the
          // script rewriting hands the codec must land the same way.
          ['#hash-tilde-aa', '~AA', '#~AA', '#~AA'],
          ['#hash-space', 'a b', '#a%20b', '#a%20b'],
          ['#hash-japanese', japanese, japaneseHash, japaneseHash],
        ]) {
          await frame.click(control);
          await atUrl(page, fixtureBase + '/fragment-anchors' + shown);
          await atAnchor(frame, id);
          assert.equal(await frame.evaluate(() => location.hash), hash, control);
          assert.ok(
            (await frame.evaluate(() => location.href)).endsWith(hash),
            control + ' location.href carries the fragment'
          );
          assert.equal((await tabsInfo(page)).length, 1, 'same-page anchor stays in the tab');
        }
        // pushState with a fragment-only URL, from a page script: the
        // tab shows the real fragment either way the rewriting writes
        // it. (No anchor scroll: pushState does not scroll.)
        await frame.click('#push-japanese');
        await atUrl(page, fixtureBase + '/fragment-anchors' + japaneseHash);
        await frame.click('#push-tilde-aa');
        await atUrl(page, fixtureBase + '/fragment-anchors#~AA');
      });
    });
  });

  it('NEW-T15: cross-page and address-bar fragments with a space, non-ASCII, or leading ~ land intact', async () => {
    await withShellTest({ loadPath: '/fragment-anchors' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T15', page, async () => {
        const japanese = '\u3042\u3044\u3046';
        const japaneseHash = '#%E3%81%82%E3%81%84%E3%81%86';
        let frame = await activeFrame(page);
        await frame.click('#link-cross-japanese');
        await atUrl(page, fixtureBase + '/fragment-anchor-target' + japaneseHash);
        frame = await activeFrame(page);
        await atAnchor(frame, japanese);
        assert.equal(await frame.evaluate(() => location.hash), japaneseHash);

        for (const [typed, shown, id, hash] of [
          ['#~AA', '#~AA', '~AA', '#%7EAA'],
          ['#~abc', '#~abc', '~abc', '#%7Eabc'],
          ['#a%20b', '#a%20b', 'a b', '#a%20b'],
        ]) {
          await typeAddress(page, fixtureBase + '/fragment-anchor-target' + typed);
          await atUrl(page, fixtureBase + '/fragment-anchor-target' + shown);
          frame = await activeFrame(page);
          await atAnchor(frame, id);
          assert.equal(await frame.evaluate(() => location.hash), hash, typed);
        }
      });
    });
  });

  it('NEW-T16: a meta refresh to a URL with a query and fragment lands on the fragment target', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T16', page, async () => {
        await typeAddress(page, fixtureBase + '/meta-refresh-fragment');
        await atUrl(page, fixtureBase + '/fragment-anchor-target?q=1#~AA');
        let frame = await activeFrame(page);
        await atAnchor(frame, '~AA');
        assert.equal(await frame.evaluate(() => location.hash), '#%7EAA');

        // The refresh replaced its entry: Back lands on /p2.
        await clickBack(page);
        await atUrl(page, fixtureBase + '/p2');

        await typeAddress(page, fixtureBase + '/meta-refresh-fragment-japanese');
        await atUrl(page, fixtureBase + '/fragment-anchor-target#%E3%81%82%E3%81%84%E3%81%86');
        frame = await activeFrame(page);
        await atAnchor(frame, '\u3042\u3044\u3046');
        assert.equal(
          await frame.evaluate(() => location.hash),
          '#%E3%81%82%E3%81%84%E3%81%86'
        );
      });
    });
  });

  it('NEW-T17: a permission request at a ~ fragment is attributed to the site origin', async () => {
    await withShellTest({
      contextOptions: {
        permissions: ['geolocation'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { appBase, fixtureBase }) => {
      await withFailureArtifacts('NEW-T17', page, async () => {
        await typeAddress(page, fixtureBase + '/fragment-anchor-target#~AA');
        await atUrl(page, fixtureBase + '/fragment-anchor-target#~AA');
        // Not shown: the dialog itself is hidden, and nothing of
        // it stands in the accessibility tree.
        assert.equal(await page.ui.evaluate(() =>
          document.getElementById('permission-dialog').hidden), true);
        assert.ok(!(await page.ui.locator('body').ariaSnapshot())
          .includes('alertdialog'));
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.geolocation.getCurrentPosition(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = 'error:' + err.code; }
          );
        });
        const title = await waitForPrompt(page);
        assert.ok(
          title.includes(new URL(fixtureBase).origin),
          `prompt names the site origin: ${title}`
        );
        assert.ok(
          !title.includes(new URL(appBase).origin),
          `prompt does not name this app's origin: ${title}`
        );
        assert.equal(await page.ui.evaluate(() =>
          document.getElementById('permission-dialog').hidden), false);
        await decide(page, 'block');
        await frame.waitForFunction(() => window.__perm !== 'pending', null, { polling: 100 });
        assert.equal(await frame.evaluate(() => window.__perm), 'error:1');
        // Answered: hidden again, and out of the accessibility tree.
        assert.equal(await page.ui.evaluate(() =>
          document.getElementById('permission-dialog').hidden), true);
        assert.ok(!(await page.ui.locator('body').ariaSnapshot())
          .includes('wants to'));
      });
    });
  });

  it('NEW-T20: a dedicated worker runs encapsulated through the proxy', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T20', page, async () => {
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        await loadFixturePath(page, fixtureBase, '/worker-probe');
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => window.__worker !== null, null, {
          timeout: 15000, polling: 100,
        });
        const worker = await frame.evaluate(() => window.__worker);
        // The blob, module and shared workers run the same way:
        // each fetches the site's file through the proxy.
        await frame.waitForFunction(
          () => ['blob', 'module', 'shared']
            .every((name) => window.__workers[name]),
          null, { timeout: 15000, polling: 100 });
        const workers = await frame.evaluate(() => window.__workers);
        for (const name of ['blob', 'module', 'shared']) {
          assert.equal(workers[name].error, undefined,
            `the ${name} worker reported no error: ` +
            JSON.stringify(workers[name]));
          assert.equal(workers[name].text, 'hi',
            `the ${name} worker fetch reached the site file`);
          assert.equal(workers[name].ws, 'msg:echo:ping',
            `the ${name} worker WebSocket reached the site`);
          assert.equal(workers[name].origin, fixtureBase,
            `the ${name} worker sees the site origin`);
        }
        // The worker's relative fetch reached the site's file: run
        // unencapsulated against this app's origin, /file.txt is
        // not the fixture's answer.
        assert.equal(worker.error, undefined,
          `the worker reported no error: ${JSON.stringify(worker)}`);
        assert.equal(worker.text, 'hi',
          'the worker fetch reached the site file through the proxy');
        // The worker is presented its real address, as the page
        // is; what must stay opaque is the requests below.
        assert.equal(worker.href, fixtureBase + '/worker-probe.js',
          'the worker sees its own real address');
        assert.equal(worker.ws, 'msg:echo:ping',
          'the dedicated worker WebSocket reached the site');
        assert.equal(worker.host, new URL(fixtureBase).host,
          'the worker sees the site host');
        // Workers a page starts after load, from its own script:
        // a classic dedicated worker and a shared worker by
        // absolute address, a blob worker whose script
        // importScripts the site's file, and a blob shared
        // worker. The script element is the page's own, so its
        // location and Worker constructor are the rewritten ones
        // a site gets, not the test harness's.
        await frame.evaluate(() => {
          window.__lateWorkers = {};
          const script = document.createElement('script');
          script.textContent =
            'function watchLate(name, worker, port) {' +
            '  var target = port || worker;' +
            '  target.onmessage = function (e) {' +
            '    window.__lateWorkers[name] = e.data;' +
            '  };' +
            '  worker.onerror = function (e) {' +
            '    window.__lateWorkers[name] =' +
            '      { error: String(e.message || e) };' +
            '  };' +
            '  if (port) port.start();' +
            '}' +
            'watchLate("classic", new Worker(' +
            '  location.origin + "/worker-probe.js"));' +
            'watchLate("blobImport", new Worker(URL.createObjectURL(' +
            '  new Blob(["importScripts(\'/worker-probe.js\')"],' +
            '    { type: "text/javascript" }))));' +
            'var sharedAbs = new SharedWorker(' +
            '  location.origin + "/worker-probe-shared.js");' +
            'watchLate("sharedAbs", sharedAbs, sharedAbs.port);' +
            'var blobShared = new SharedWorker(URL.createObjectURL(' +
            '  new Blob(["onconnect = function (e) {' +
            '    var port = e.ports[0]; port.start();' +
            '    port.postMessage(\\"shared-blob-ok\\"); }"],' +
            '    { type: "text/javascript" })));' +
            'watchLate("blobShared", blobShared, blobShared.port);';
          document.body.appendChild(script);
        });
        await frame.waitForFunction(
          () => ['classic', 'blobImport', 'sharedAbs', 'blobShared']
            .every((name) => window.__lateWorkers[name]),
          null, { timeout: 15000, polling: 100 });
        const late = await frame.evaluate(() => window.__lateWorkers);
        assert.equal(late.blobShared, 'shared-blob-ok',
          'the late blob shared worker ran');
        for (const name of ['classic', 'blobImport', 'sharedAbs']) {
          assert.equal(late[name].error, undefined,
            `the late ${name} worker reported no error: ` +
            JSON.stringify(late[name]));
          assert.equal(late[name].text, 'hi',
            `the late ${name} worker fetch reached the site file`);
          assert.equal(late[name].ws, 'msg:echo:ping',
            `the late ${name} worker WebSocket reached the site`);
        }
        /* The relay's edges. A port the page sends the worker,
         * dressed as the transport handover, does not replace
         * the relay: the worker's WebSocket still echoes through
         * the page relay and nothing arrives on the page's port.
         * A cross-origin Worker or SharedWorker script is a
         * SecurityError, as in a browser. */
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        /* The workers below are started by a page script, as
         * the late workers above are: a worker the harness
         * starts from evaluate does not get the site location
         * presentation a page-started worker gets. */
        await frame.evaluate(() => {
          const script = document.createElement('script');
          script.textContent =
            'window.__relayProbe = async function (other) {' +
            '  var out = { forgedTraffic: 0 };' +
            '  var worker = new Worker(URL.createObjectURL(new Blob([' +
            '    "onmessage = function (e) {" +' +
            '    "  var ws = new WebSocket(" +' +
            '    "    location.origin.replace(/^http/, \\"ws\\") + \\"/compat-ws\\");" +' +
            '    "  ws.onopen = function () { ws.send(\\"ping\\"); };" +' +
            '    "  ws.onmessage = function (m) {" +' +
            '    "    postMessage(\\"msg:\\" + m.data); ws.close(); };" +' +
            '    "};",' +
            '  ], { type: "text/javascript" })));' +
            '  var forged = new MessageChannel();' +
            '  forged.port1.onmessage = function () {' +
            '    out.forgedTraffic += 1; };' +
            '  worker.postMessage(' +
            '    { __yoroxyWorkerTransport: "forged" }, [forged.port2]);' +
            '  var bare = new MessageChannel();' +
            '  worker.postMessage(' +
            '    { __yoroxyWorkerTransport: true }, [bare.port2]);' +
            '  out.echo = await new Promise(function (resolve, reject) {' +
            '    var timer = setTimeout(function () {' +
            '      reject(new Error("forged-port worker timed out"));' +
            '    }, 10000);' +
            '    worker.onmessage = function (e) {' +
            '      clearTimeout(timer); resolve(e.data); };' +
            '    worker.postMessage("go");' +
            '  });' +
            '  worker.terminate();' +
            '  [["worker", Worker], ["shared", SharedWorker]]' +
            '    .forEach(function (pair) {' +
            '      try {' +
            '        var w = new pair[1](other + "/worker-probe.js");' +
            '        out[pair[0]] = "constructed";' +
            '        if (w.terminate) w.terminate();' +
            '        if (w.port) w.port.close();' +
            '      } catch (err) { out[pair[0]] = err.name; }' +
            '    });' +
            '  return out;' +
            '};' +
            'window.__workerSocket = function (url, selfClose) {' +
            '  return new Promise(function (resolve, reject) {' +
            '    var timer = setTimeout(function () {' +
            '      reject(new Error("worker socket timed out"));' +
            '    }, 10000);' +
            '    var code = url' +
            '      ? "var ws = new WebSocket(" + JSON.stringify(url) + ");"' +
            '      : "var ws = new WebSocket(" +' +
            '        "location.origin.replace(/^http/, \\"ws\\") + \\"/compat-ws\\");";' +
            '    code += "ws.onopen = function () {" +' +
            '      "  postMessage(\\"open\\");" +' +
            '      (selfClose ? "  self.close();" : "") + "};";' +
            '    var worker = new Worker(URL.createObjectURL(' +
            '      new Blob([code], { type: "text/javascript" })));' +
            '    window.__relayWorker = worker;' +
            '    worker.onmessage = function () {' +
            '      clearTimeout(timer); resolve(true); };' +
            '  });' +
            '};';
          document.body.appendChild(script);
        });
        const relay = await frame.evaluate(
          (other) => window.__relayProbe(other), otherBase);
        assert.equal(relay.echo, 'msg:echo:ping',
          'the worker WebSocket still relays after a forged port');
        assert.equal(relay.forgedTraffic, 0,
          'nothing arrived on the port the page sent');
        assert.equal(relay.worker, 'SecurityError',
          'a cross-origin Worker script is refused');
        assert.equal(relay.shared, 'SecurityError',
          'a cross-origin SharedWorker script is refused');

        /* The judged address is the one handed on: a value
         * answering a same-origin blob first and another
         * origin's script on a second conversion starts the
         * worker it was judged as. A blob naming another site
         * is refused or fails on every path that would load it
         * - Worker, SharedWorker, fetch, XHR, import - and
         * revoking it leaves this site's blob standing. A
         * worklet module from another origin is refused as a
         * browser refuses it; a same-origin one loads. */
        const judged = await frame.evaluate(async (other) => {
          const out = {};
          const own = URL.createObjectURL(new Blob(
            ['postMessage("ran")'], { type: 'text/javascript' }));
          const alien = 'blob:' + other + '/' + own.split('/').pop();
          let calls = 0;
          const shifting = {
            toString() {
              calls += 1;
              return calls === 1 ? own : other + '/worker-probe.js';
            },
          };
          out.shifted = await new Promise((resolve) => {
            const w = new Worker(shifting);
            w.onmessage = (e) => resolve(e.data);
            w.onerror = () => resolve('error');
            setTimeout(() => resolve('timeout'), 5000);
          });
          out.calls = calls;
          for (const [name, Ctor] of
            [['worker', Worker], ['shared', SharedWorker]]) {
            try {
              const w = new Ctor(alien);
              out[name] = 'constructed';
              if (w.terminate) w.terminate();
              if (w.port) w.port.close();
            } catch (err) { out[name] = err.name; }
          }
          out.fetch = await fetch(alien)
            .then(() => 'loaded', () => 'error');
          out.xhr = await new Promise((resolve) => {
            const x = new XMLHttpRequest();
            x.onload = () => resolve('loaded');
            x.onerror = () => resolve('error');
            x.open('GET', alien);
            x.send();
            setTimeout(() => resolve('timeout'), 5000);
          });
          out.dynamicImport = await (0, eval)(
            'imp' + 'ort(' + JSON.stringify(alien) + ')')
            .then(() => 'loaded', () => 'error');
          URL.revokeObjectURL(alien);
          out.ownAfter = await fetch(own)
            .then((r) => r.text(), () => 'error');
          if (window.CSS && CSS.paintWorklet) {
            out.workletCross = await CSS.paintWorklet
              .addModule(other + '/paint-worklet.js')
              .then(() => 'loaded', (err) => err.name);
            out.workletSame = await CSS.paintWorklet
              .addModule('/paint-worklet.js')
              .then(() => 'loaded', (err) => err.name);
          }
          return out;
        }, otherBase);
        assert.equal(judged.shifted, 'ran',
          'the worker judged as a same-origin blob is the one that ran');
        assert.equal(judged.calls, 1,
          'the script address is converted once, for judgement and use');
        assert.equal(judged.worker, 'SecurityError',
          "another site's blob Worker script is refused");
        assert.equal(judged.shared, 'SecurityError',
          "another site's blob SharedWorker script is refused");
        assert.equal(judged.fetch, 'error',
          "another site's blob does not fetch");
        assert.equal(judged.xhr, 'error',
          "another site's blob does not load by XHR");
        assert.equal(judged.dynamicImport, 'error',
          "another site's blob is not imported");
        assert.ok(judged.ownAfter.includes('ran'),
          "revoking another site's blob leaves this site's standing");
        if (judged.workletCross !== undefined) {
          assert.equal(judged.workletCross, 'AbortError',
            'a cross-origin worklet module is refused');
          assert.equal(judged.workletSame, 'loaded',
            'a same-origin worklet module loads');
        }

        /* A worker WebSocket carries the destination site's
         * cookies under the same rules as a page socket
         * (NEW-T28): cross-site, only SameSite=None crosses. */
        await frame.evaluate(async (other) => {
          await fetch('/compat-reset');
          await fetch('/compat-set-cookies?label=doc');
          await fetch(`${other}/compat-set-cookies?label=dest`,
            { credentials: 'include' });
        }, otherBase);
        await frame.evaluate(
          (url) => window.__workerSocket(url, false),
          otherBase.replace(/^http/, 'ws') + '/compat-ws');
        await frame.evaluate(() => window.__relayWorker.terminate());
        const cookieState = await (await fetch(
          `${fixtureBase}/compat-state`)).json();
        assert.equal(cookieState.wsHandshakes.length, 1,
          'the worker handshake was recorded');
        assert.equal(cookieState.wsHandshakes[0].cookie, 'c-none=dest',
          'only the destination SameSite=None cookie crossed ' +
          `(${cookieState.wsHandshakes[0].cookie})`);

        /* Terminate and self.close close the relayed socket:
         * the server sees the close, not a socket left open. */
        const closes = async () => (await (await fetch(
          `${fixtureBase}/compat-state`)).json()).wsCloses.length;
        let before = await closes();
        await frame.evaluate(() => window.__workerSocket(null, false));
        await frame.evaluate(() => window.__relayWorker.terminate());
        await pollUntil(closes, (n) => n > before, {
          timeoutMs: 5000,
          message: 'terminate closed the relayed socket',
        });
        before = await closes();
        await frame.evaluate(() => window.__workerSocket(null, true));
        await pollUntil(closes, (n) => n > before, {
          timeoutMs: 5000,
          message: 'self.close closed the relayed socket',
        });

        /* A page script's location is the site's, whole: the
         * address a WebSocket is built from it reaches the site. */
        await loadFixturePath(page, fixtureBase, '/heavy-probe?x=1#frag');
        const heavy = await activeFrame(page);
        const loc = await heavy.evaluate(() => window.__loc);
        assert.equal(loc.href, fixtureBase + '/heavy-probe?x=1#frag');
        assert.equal(loc.pathname, '/heavy-probe');
        assert.equal(loc.search, '?x=1');
        assert.equal(loc.hash, '#frag');
        assert.equal(loc.host, new URL(fixtureBase).host);
        assert.equal(loc.origin, fixtureBase);
        assert.equal(loc.wsFromHref, fixtureBase + '/compat-ws');
        assert.equal(loc.wsFromHost,
          'ws://' + new URL(fixtureBase).host + '/compat-ws');
        await heavy.click('#ws-probe');
        await heavy.waitForFunction(() => window.__ws, null,
          { timeout: 15000, polling: 100 });
        assert.equal(await heavy.evaluate(() => window.__ws),
          'msg:echo:ping', 'the page WebSocket reached the site');
        // And no request the page or worker issued went to the
        // real origin or named the worker script readably.
        assert.ok(requests.length > 0, 'requests were collected');
        for (const url of requests) {
          if (!/^https?:/.test(url)) continue;
          assert.notEqual(new URL(url).origin, new URL(fixtureBase).origin,
            `no request goes to the real origin directly: ${url}`);
          assert.ok(!url.includes('worker-probe'),
            `the worker script is not named readably: ${url}`);
        }
      });
    });
  });

  it('NEW-T21: Refresh headers and dynamic meta refresh stay in the proxy, special-scheme redirects settle', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T21', page, async () => {
        // Absolute and relative Refresh headers refresh this tab
        // through the proxy.
        for (const kind of ['absolute', 'relative']) {
          await typeAddress(page, fixtureBase + '/refresh-header?kind=' + kind);
          await atUrl(page, fixtureBase + '/p3');
          await waitForTabTitle(page, 'Page 3');
          assert.equal((await tabsInfo(page)).length, 1,
            'a ' + kind + ' Refresh header stays in the same tab');
        }
        // A non-http(s) Refresh header does not navigate at all.
        await typeAddress(page, fixtureBase + '/refresh-header?kind=data');
        await waitForActiveTab(page,
          (t) => t.url.endsWith('/refresh-header?kind=data') &&
            t.loadState !== 'loading' && t.title === 'Refresh Header');
        await assertStable(async () => (await tabsInfo(page))[0].url, {
          windowMs: 400,
          expected: fixtureBase + '/refresh-header?kind=data',
          message: 'a data: Refresh header does not navigate',
        });
        // The same header in a nested frame refreshes that frame.
        await typeAddress(page, fixtureBase + '/refresh-header-frame');
        await waitForTabTitle(page, 'Refresh Header Frame');
        const frame = await activeFrame(page);
        await pollUntil(
          () => frame.childFrames()[0] &&
            frame.childFrames()[0].evaluate(() => document.title)
              .catch(() => ''),
          (title) => title === 'Page 3',
          { timeoutMs: 15000, message: 'the nested frame refreshed to Page 3' }
        );
        assert.equal((await tabsInfo(page))[0].url,
          fixtureBase + '/refresh-header-frame',
          'the nested refresh left the tab on its own page');
        // A meta refresh a script inserts deep in the body.
        await typeAddress(page, fixtureBase + '/dynamic-meta');
        await waitForTabTitle(page, 'Dynamic Meta');
        const dynamic = await activeFrame(page);
        await dynamic.click('#insert-meta');
        await atUrl(page, fixtureBase + '/p3');
        await waitForTabTitle(page, 'Page 3');
        // And in a nested frame, replacing that frame only.
        await typeAddress(page, fixtureBase + '/dynamic-meta');
        await waitForTabTitle(page, 'Dynamic Meta');
        const dynamic2 = await activeFrame(page);
        const inner = dynamic2.childFrames()[0];
        await inner.waitForFunction(
          () => document.title === 'Dynamic Meta Inner',
          null, { timeout: 15000, polling: 100 });
        await inner.click('#insert-meta');
        await inner.waitForFunction(
          () => document.title === 'Inner',
          null, { timeout: 15000, polling: 100 });
        assert.equal((await tabsInfo(page))[0].url,
          fixtureBase + '/dynamic-meta',
          'the nested meta refresh left the tab on its own page');
        // A redirect to a non-http(s) scheme settles on the
        // error document: loading ends, the tab keeps the
        // redirecting address, and no real page opens.
        for (const kind of ['file', 'data', 'about', 'javascript', 'chrome']) {
          await typeAddress(page, fixtureBase + '/redirect-special?kind=' + kind);
          await waitForActiveTab(page,
            (t, suffix) => t.url.endsWith(suffix) &&
              t.loadState !== 'loading' && t.title === 'Page unavailable',
            { arg: '/redirect-special?kind=' + kind });
        }
        assert.equal((await tabsInfo(page)).length, 1);
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });

  it('NEW-T22: sandbox restrictions, detached and javascript: clicks, feature forms and modifier form clicks', async () => {
    await withShellTest({ loadPath: '/sandbox-frame' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T22', page, async () => {
        const frame = await activeFrame(page);
        const inner = frame.childFrames()[0];
        await inner.waitForFunction(
          () => document.title === 'Sandbox Inner',
          null, { timeout: 15000, polling: 100 });
        for (const selector of [
          '#top-link', '#blank-link', '#open-blank', '#open-top',
          '#sandbox-submit', '#download-link', '#alert-btn',
        ]) {
          await inner.click(selector);
        }
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 500,
          expected: 1,
          message: 'no sandboxed pop-up or top navigation opened a tab',
        });
        assert.equal((await tabsInfo(page))[0].url,
          fixtureBase + '/sandbox-frame',
          'the tab stayed on the sandbox frame page');
        assert.equal(await inner.evaluate(() => document.title),
          'Sandbox Inner', 'the sandboxed form did not submit');
        assert.equal(await inner.evaluate(() => window.__alertReturned),
          true, 'the sandboxed alert returned without a dialog');
        // Self navigation is not restricted.
        await inner.click('#self-link');
        await inner.waitForFunction(
          () => document.title === 'Inner',
          null, { timeout: 15000, polling: 100 });

        await typeAddress(page, fixtureBase + '/click-forms');
        await waitForTabTitle(page, 'Click Forms');
        const clickFrame = await activeFrame(page);
        // A detached _blank click() opens a shell tab.
        await clickFrame.click('#detached-blank');
        await waitForTabCount(page, 2);
        await atUrl(page, fixtureBase + '/p3');
        await page.click('.tab:nth-child(1)');
        // A javascript: _blank link opens nothing.
        await clickFrame.click('#js-blank');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 2,
          message: 'a javascript: _blank link opens no tab',
        });
        // Whitespace-separated noopener noreferrer severs the
        // opener; noopener=false does not.
        await clickFrame.click('#open-features');
        await waitForTabCount(page, 3);
        await waitForTabTitle(page, 'Opener Probe: null');
        await page.click('.tab:nth-child(1)');
        await clickFrame.click('#open-features-false');
        await waitForTabCount(page, 4);
        await waitForTabTitle(page, 'Opener Probe: present');
        await page.click('.tab:nth-child(1)');
        // Ctrl and Shift clicks on a POST submitter open shell
        // tabs carrying the submission, never a real page.
        await clickFrame.click('#post-submit', { modifiers: ['Control'] });
        await waitForTabCount(page, 5);
        await pollUntil(
          async () => (await tabsInfo(page)).map((t) => t.url),
          (urls) => urls.some((u) => u.endsWith('/post')),
          { timeoutMs: 15000, message: 'the Ctrl POST landed in a shell tab' }
        );
        await page.click('.tab:nth-child(1)');
        await clickFrame.click('#post-submit', { modifiers: ['Shift'] });
        await waitForTabCount(page, 6);
        await atUrl(page, fixtureBase + '/post');
        await waitForTabTitle(page, 'Post result');
        // An unknown-scheme form asks through the shell first.
        await page.click('.tab:nth-child(1)');
        await clickFrame.click('#external-submit');
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('wants to open a unknownapp456: link in another app'),
          null, { timeout: 15000, polling: 100 });
        await page.click('#toasts .toast .toast-close');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 6,
          message: 'dismissing the external-scheme form opens nothing',
        });

        /* A sandboxed srcdoc frame: its address has no origin
         * of its own, so its pop-ups and top navigation stand
         * or fall by its sandbox tokens alone, as a sandboxed
         * src frame's do - allow-popups opens a restricted
         * shell tab by link, named target, window.open and
         * form, the escape token opens an unrestricted one,
         * and without allow-popups nothing opens and no real
         * page does either. Relative references resolve
         * against the embedder. */
        await typeAddress(page, fixtureBase + '/srcdoc-sandbox');
        await waitForTabTitle(page, 'Srcdoc Sandbox');
        const sdPage = await activeFrame(page);
        const sdChild = async (name) => {
          const child = page.frames().find((f) => f.name() === name);
          assert.ok(child, name + ' frame stands');
          await child.waitForSelector('#blank',
            { timeout: 15000 });
          return child;
        };
        const restrictionsOf = (name) => page.evaluate((n) => {
          const t = n
            ? window.Yoroxy.shell.tabs.getTabs()
              .find((tab) => tab.name === n)
            : window.Yoroxy.shell.tabs.getActive();
          return t.sandboxRestrictions || null;
        }, name);
        const backToSrcdoc = async () => {
          await page.evaluate(() => window.Yoroxy.shell.tabs
            .activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
        };
        let tabCount = (await tabsInfo(page)).length;
        // An existing named tab is reused from the srcdoc
        // frame, keeping the restrictions it was created under.
        await sdPage.click('#exist-link');
        await waitForTabCount(page, tabCount + 1);
        tabCount += 1;
        await backToSrcdoc();
        const sdPop = await sdChild('sd-pop');
        await sdPop.click('#named-exist');
        await pollUntil(
          async () => (await tabsInfo(page))
            .find((t) => t.name === 'srcdocExist')?.url,
          (url) => url === fixtureBase + '/p3',
          { timeoutMs: 15000,
            message: 'the existing named tab was reused' });
        assert.equal((await tabsInfo(page)).length, tabCount,
          'reusing the named tab opens no new tab');
        assert.equal(await restrictionsOf('srcdocExist'), null,
          'the reused named tab keeps its own restrictions');
        await backToSrcdoc();
        for (const selector of ['#blank', '#named-new',
          '#open-blank', '#form-submit']) {
          await sdPop.click(selector);
          await waitForTabCount(page, tabCount + 1);
          tabCount += 1;
          assert.deepEqual(await restrictionsOf(null),
            [['allow-scripts', 'allow-popups', 'allow-forms']],
            selector + ' pop-up inherits the srcdoc restrictions');
          await backToSrcdoc();
        }
        // The named tab the srcdoc frame claimed is reused.
        await sdPop.click('#named-new');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: tabCount,
          message: 'the claimed named tab is reused, not reopened',
        });
        await backToSrcdoc();
        const sdEscape = await sdChild('sd-escape');
        await sdEscape.click('#blank');
        await waitForTabCount(page, tabCount + 1);
        tabCount += 1;
        assert.equal(await restrictionsOf(null), null,
          'the escape token pop-up stands unrestricted');
        await backToSrcdoc();
        const sdNone = await sdChild('sd-none');
        await sdNone.click('#blank');
        await waitForTabCount(page, tabCount + 1);
        tabCount += 1;
        await backToSrcdoc();
        // Without allow-popups every pop-up form is refused,
        // and _parent - the tab's top document - without
        // allow-top-navigation.
        const sdNopop = await sdChild('sd-nopop');
        for (const selector of ['#blank', '#named-new',
          '#open-blank', '#form-submit', '#top', '#parent']) {
          await sdNopop.click(selector);
        }
        await sdPop.click('#parent');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 500,
          expected: tabCount,
          message: 'no srcdoc pop-up without allow-popups opens a tab',
        });
        assert.equal((await tabsInfo(page))[0].url,
          fixtureBase + '/srcdoc-sandbox',
          'no srcdoc top or parent navigation without its token');
        // With allow-top-navigation the top document navigates.
        const sdTop = await sdChild('sd-top');
        await sdTop.click('#top');
        await atUrl(page, fixtureBase + '/p3');
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });

  it('NEW-T23: storage is separated per site and site-data deletion is exact', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T23', page, async () => {
        const originA = new URL(fixtureBase).origin;
        const originB = originA.replace('127.0.0.1', 'localhost');
        const seed = async (frame, label) => frame.evaluate(async (label) => {
          localStorage.setItem('k1', label);
          sessionStorage.setItem('s1', label);
          document.cookie = 'c1=' + label + '; path=/';
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('db1', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('s');
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction('s', 'readwrite');
              tx.objectStore('s').put(label, 'k');
              tx.oncomplete = () => { db.close(); resolve(); };
              tx.onerror = () => reject(tx.error);
            };
            req.onerror = () => reject(req.error);
          });
          const cache = await caches.open('c1');
          await cache.put(location.origin + '/seed',
            new Response(label));
          const root = await navigator.storage.getDirectory();
          const fh = await root.getFileHandle('f.txt', { create: true });
          const w = await fh.createWritable();
          await w.write(label);
          await w.close();
          window.__bc = [];
          window.__chan = new BroadcastChannel('chan');
          window.__chan.onmessage = (e) => window.__bc.push(e.data);
          return {
            // Storage buckets and the legacy file system are
            // not namespaced by site, so they are absent, as
            // in a browser without them.
            buckets: typeof navigator.storageBuckets,
            legacyFs: typeof window.webkitRequestFileSystem,
            legacyResolve: typeof window.webkitResolveLocalFileSystemURL,
            local: localStorage.getItem('k1'),
            length: localStorage.length,
            key0: localStorage.key(0),
            keys: Object.keys(localStorage),
            cookie: document.cookie,
          };
        }, label);
        const frameA = await activeFrame(page);
        const seededA = await seed(frameA, 'A');
        assert.equal(seededA.local, 'A');
        assert.deepEqual(
          [seededA.buckets, seededA.legacyFs, seededA.legacyResolve],
          ['undefined', 'undefined', 'undefined'],
          'storage buckets and legacy file system are absent');
        assert.equal(seededA.key0, 'k1', 'key(0) names the key, not its value');
        assert.deepEqual(seededA.keys, ['k1']);
        // An about: document stands on its embedder for
        // cookies as for storage: a srcdoc frame (sandboxed
        // with allow-same-origin included) and an about:blank
        // frame read the embedder's cookie, and a cookie set
        // in the srcdoc frame is the embedder's.
        const aboutCookies = await frameA.evaluate(async () => {
          const mk = (setup) => new Promise((resolve) => {
            const f = document.createElement('iframe');
            f.onload = () => setTimeout(() => resolve(f), 200);
            document.body.appendChild(f);
            setup(f);
          });
          const sd = await mk((f) => { f.srcdoc = '<title>sd</title>sd'; });
          const out = { srcdoc: sd.contentWindow.document.cookie };
          sd.contentWindow.document.cookie = 'sd1=A; path=/';
          out.srcdocAfter = sd.contentWindow.document.cookie;
          const sds = await mk((f) => {
            f.setAttribute('sandbox', 'allow-same-origin allow-scripts');
            f.srcdoc = '<title>sds</title>sds';
          });
          out.sandboxSrcdoc = sds.contentWindow.document.cookie;
          const blank = await mk(() => {});
          out.blank = blank.contentWindow.document.cookie;
          out.parent = document.cookie;
          return out;
        });
        assert.match(aboutCookies.srcdoc, /c1=A/,
          'srcdoc reads the embedder cookie');
        assert.match(aboutCookies.srcdocAfter, /sd1=A/,
          'srcdoc reads back the cookie it set');
        assert.match(aboutCookies.sandboxSrcdoc, /c1=A/,
          'sandboxed srcdoc with allow-same-origin reads it too');
        assert.match(aboutCookies.blank, /c1=A/,
          'about:blank reads the embedder cookie');
        assert.match(aboutCookies.parent, /sd1=A/,
          'the embedder reads the srcdoc-set cookie');
        // Cookies are not persisted in a controller database.
        assert.ok(!(await page.evaluate(async () =>
          (await indexedDB.databases()).map((d) => d.name)))
          .includes('__scramjet_controller'),
          'no persisted cookie database');
        // A holds a lock; B must neither see nor contend for it.
        await frameA.evaluate(() => {
          window.__lockHeld = new Promise((resolve) => {
            navigator.locks.request('lock1', (lock) => {
              window.__lockName = lock && lock.name;
              resolve();
              return new Promise(() => {});
            });
          });
          return window.__lockHeld;
        });
        assert.equal(await frameA.evaluate(() => window.__lockName), 'lock1');

        await typeAddress(page, originB + '/p2', { alt: true });
        await waitForTabCount(page, 2);
        await atUrl(page, originB + '/p2');
        const frameB = await activeFrame(page);
        const probeB = await frameB.evaluate(async (originA) => {
          const before = {
            local: localStorage.getItem('k1'),
            session: sessionStorage.getItem('s1'),
            length: localStorage.length,
            databases: (await indexedDB.databases()).map((d) => d.name),
            caches: await caches.keys(),
            matchA: await caches.match(originA + '/seed')
              .then((r) => r && r.text()),
            locks: await navigator.locks.query(),
            estimate: await navigator.storage.estimate(),
          };
          // Deleting a database by the other site's name deletes
          // only this site's (empty) namespace entry.
          await new Promise((resolve) => {
            const req = indexedDB.deleteDatabase('db1');
            req.onsuccess = req.onerror = req.onblocked = () => resolve();
          });
          const root = await navigator.storage.getDirectory();
          before.opfs = [];
          for await (const entry of root.values()) before.opfs.push(entry.name);
          before.lockFree = await navigator.locks.request('lock1',
            { ifAvailable: true }, (lock) => !!lock);
          new BroadcastChannel('chan').postMessage('from-b');
          return before;
        }, originA);
        assert.equal(probeB.local, null, 'B cannot read A local storage');
        assert.equal(probeB.session, null);
        assert.equal(probeB.length, 0, 'length counts only B keys');
        assert.deepEqual(probeB.databases, [], 'B lists no A database');
        assert.deepEqual(probeB.caches, [], 'B lists no A cache');
        assert.equal(probeB.matchA, undefined,
          'caches.match does not read A cache body');
        assert.deepEqual(probeB.locks.held, [], 'B sees no A lock');
        assert.equal(probeB.lockFree, true, 'B lock does not contend with A');
        assert.equal(probeB.estimate.usage, undefined,
          'estimate reports no shared usage figure');
        assert.deepEqual(probeB.opfs, [], 'B OPFS directory is its own');
        await seed(frameB, 'B');
        // B's broadcast did not reach A; A's own does.
        await page.waitForTimeout(400);
        assert.deepEqual(await frameA.evaluate(() => window.__bc), [],
          'broadcast channel does not cross sites');
        await frameA.evaluate(() =>
          new BroadcastChannel('chan').postMessage('from-a'));
        await frameA.waitForFunction(() => window.__bc.length === 1,
          null, { timeout: 5000, polling: 100 });
        // A data survived B's deleteDatabase and B's seeding.
        assert.equal(await frameA.evaluate(async () => {
          const dbs = (await indexedDB.databases()).map((d) => d.name);
          const match = await caches.match(location.origin + '/seed')
            .then((r) => r && r.text());
          return dbs.join(',') + '|' + match + '|' +
            localStorage.getItem('k1');
        }), 'db1|A|A');

        // A second tab on A shares local storage, not session storage.
        await typeAddress(page, originA + '/p2', { alt: true });
        await waitForTabCount(page, 3);
        await atUrl(page, originA + '/p2');
        const frameA2 = await activeFrame(page);
        assert.deepEqual(await frameA2.evaluate(() => ({
          local: localStorage.getItem('k1'),
          session: sessionStorage.getItem('s1'),
        })), { local: 'A', session: null },
        'session storage is per tab, local storage per origin');

        // A blob worker is confined the same way, and a storage
        // event names only this site's key, with the proxied
        // storage object as its area.
        const workerDbs = async (frame) => frame.evaluate(() =>
          new Promise((resolve, reject) => {
            const src = 'indexedDB.databases().then(' +
              '(d) => postMessage([d.map((x) => x.name),' +
              'typeof navigator.storageBuckets,' +
              'typeof webkitRequestFileSystemSync]))';
            const worker = new Worker(URL.createObjectURL(
              new Blob([src], { type: 'text/javascript' })));
            worker.onmessage = (e) => {
              worker.terminate();
              e.data[0].sort();
              resolve(e.data);
            };
            worker.onerror = (e) => reject(new Error(e.message));
          }));
        await frameA.evaluate(() => new Promise((resolve, reject) => {
          const req = indexedDB.open('only-a', 1);
          req.onsuccess = () => { req.result.close(); resolve(); };
          req.onerror = () => reject(req.error);
        }));
        assert.deepEqual(await workerDbs(frameA),
          [['db1', 'only-a'], 'undefined', 'undefined']);
        assert.deepEqual(await workerDbs(frameB),
          [['db1'], 'undefined', 'undefined'],
          'blob worker lists only its own site databases and ' +
          'reaches no storage buckets or legacy file system');
        await frameA2.evaluate(() => {
          window.__storageEvents = [];
          addEventListener('storage', (e) => window.__storageEvents.push(
            [e.key, e.newValue, e.storageArea === localStorage]));
        });
        await frameB.evaluate(() => localStorage.setItem('k1', 'B2'));
        await frameA.evaluate(() => localStorage.setItem('k2', 'A2'));
        await frameA2.waitForFunction(
          () => window.__storageEvents.length === 1,
          null, { timeout: 5000, polling: 100 });
        assert.deepEqual(
          await frameA2.evaluate(() => window.__storageEvents),
          [['k2', 'A2', true]]);
        await frameA.evaluate(() => {
          delete localStorage.k2;
          localStorage.setItem('tmp', 'x');
          const before = localStorage.length;
          localStorage.clear();
          window.__clearProbe = [before, localStorage.length,
            localStorage.getItem('k1')];
          localStorage.setItem('k1', 'A');
        });
        assert.deepEqual(
          await frameA.evaluate(() => window.__clearProbe), [2, 0, null],
          'clear() removes this site keys and only those');
        assert.equal(await frameB.evaluate(() =>
          localStorage.getItem('k1')), 'B2', 'clear() left B standing');
        await frameB.evaluate(() => localStorage.setItem('k1', 'B'));

        // Legacy entries and a look-alike key of B's, planted in the
        // shell origin's storage as an older build / B would leave.
        await page.evaluate(async ({ originA, originB }) => {
          const hostA = new URL(originA).host;
          localStorage.setItem(hostA + '@legacy', 'old');
          localStorage.setItem(originB + '@' + hostA + '@x', 'lookalike');
          const root = await navigator.storage.getDirectory();
          const legacy = await root.getDirectoryHandle(
            'http---' + new URL(originA).hostname.replace(/\./g, '-') +
            ':' + new URL(originA).port, { create: true });
          const fh = await legacy.getFileHandle('old.txt', { create: true });
          const w = await fh.createWritable();
          await w.write('old');
          await w.close();
          // Sandboxed / origin-less storage under null@
          // namespaces, which name no host.
          localStorage.setItem('null@sandbox@abc@k', 'x');
          sessionStorage.setItem('null@sandbox@abc@~s~f@k', 'x');
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('null@sandbox@abc@db', 1);
            req.onsuccess = () => { req.result.close(); resolve(); };
            req.onerror = () => reject(req.error);
          });
          await caches.open('null@frame@c');
          await root.getDirectoryHandle('null%40sandbox%40abc',
            { create: true });
          // A root file named as a null@ namespace: the legacy
          // sweep leaves it for the OPFS deletion, which must
          // take it whatever its kind.
          const nullFile = await root.getFileHandle(
            'null%40rootfile.txt', { create: true });
          const nullWriter = await nullFile.createWritable();
          await nullWriter.write('x');
          await nullWriter.close();
        }, { originA, originB });

        // A storage bucket and legacy file-system entries, as
        // an older build left them in the shell origin: neither
        // was separated by site, so deleting A removes them
        // whole while B's namespaced data stands.
        const planted = await page.evaluate(async () => {
          const out = { bucket: false, legacy: false };
          if (navigator.storageBuckets) {
            await navigator.storageBuckets.open('planted-bucket');
            out.bucket = (await navigator.storageBuckets.keys())
              .includes('planted-bucket');
          }
          if (window.webkitRequestFileSystem) {
            for (const type of [0, 1]) {
              const fs = await new Promise((resolve, reject) =>
                window.webkitRequestFileSystem(type, 0, resolve, reject));
              await new Promise((resolve, reject) =>
                fs.root.getFile('planted.txt', { create: true },
                  resolve, reject));
            }
            out.legacy = true;
          }
          return out;
        });

        // Delete A's site data from Settings.
        await typeAddress(page, 'yoroxy://settings', { alt: true });
        await waitForTabCount(page, 4);
        await waitForActiveTab(page,
          (t) => t.url === 'yoroxy://settings' && t.loadState !== 'loading');
        const settings = await activeFrame(page);
        await settings.evaluate((origin) => {
          location.hash = '#site=' + encodeURIComponent(origin);
        }, originA);
        await settings.waitForSelector('[data-action="delete-site-data"]',
          { timeout: 10000 });
        await settings.click('[data-action="delete-site-data"]');
        await settings.waitForSelector('#confirm-dialog[open]');
        assert.match(await settings.textContent('#confirm-text'),
          /cookies held by the proxy controller/);
        assert.match(await settings.textContent('#confirm-text'),
          /storage buckets and legacy file-system entries/);
        assert.match(await settings.textContent('#confirm-text'),
          /sandboxed frame still open in any Yoroxy window/);
        await settings.click('#confirm-dialog button[value="confirm"]');
        await settings.waitForFunction(() =>
          /Deleted \d+ stored items?, 2 cookies/.test(
            document.getElementById('site-status').textContent),
          null, { timeout: 15000, polling: 100 });

        // A is gone (open page included), B and the look-alike stand.
        await frameA.waitForFunction(() =>
          localStorage.getItem('k1') === null &&
          sessionStorage.getItem('s1') === null &&
          !document.cookie.includes('c1=') &&
          !document.cookie.includes('sd1='),
          null, { timeout: 10000, polling: 100 });
        assert.deepEqual(await frameA.evaluate(async () => ({
          databases: (await indexedDB.databases()).map((d) => d.name),
          caches: await caches.keys(),
          opfs: await (async () => {
            const root = await navigator.storage.getDirectory();
            const names = [];
            for await (const e of root.values()) names.push(e.name);
            return names;
          })(),
        })), { databases: [], caches: [], opfs: [] },
        'A databases, caches and OPFS directory are deleted');
        assert.deepEqual(await frameB.evaluate(async () => ({
          local: localStorage.getItem('k1'),
          cookie: document.cookie,
          databases: (await indexedDB.databases()).map((d) => d.name),
          caches: await caches.keys(),
        })), {
          local: 'B', cookie: 'c1=B', databases: ['db1'], caches: ['c1'],
        }, 'B data is untouched by A site-data deletion');
        assert.equal(await page.evaluate(({ originA, originB }) => {
          const hostA = new URL(originA).host;
          return [
            localStorage.getItem(hostA + '@legacy'),
            localStorage.getItem(originB + '@' + hostA + '@x'),
          ].join('|');
        }, { originA, originB }), '|lookalike',
        'legacy A key deleted, B look-alike key kept');
        assert.deepEqual(await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const dirs = [];
          for await (const e of root.values()) dirs.push(e.name);
          return {
            local: localStorage.getItem('null@sandbox@abc@k'),
            session: sessionStorage.getItem('null@sandbox@abc@~s~f@k'),
            dbs: (await indexedDB.databases()).map((d) => d.name)
              .filter((n) => n.startsWith('null@')),
            caches: (await caches.keys())
              .filter((n) => n.startsWith('null@')),
            dirs: dirs.filter((n) => n.startsWith('null%40')),
          };
        }), { local: null, session: null, dbs: [], caches: [], dirs: [] },
        'null@ namespaces are swept whole by site-data deletion');
        assert.deepEqual(await page.evaluate(async () => {
          const out = { bucket: null, legacy: null };
          if (navigator.storageBuckets) {
            out.bucket = (await navigator.storageBuckets.keys())
              .includes('planted-bucket');
          }
          if (window.webkitRequestFileSystem) {
            out.legacy = [];
            for (const type of [0, 1]) {
              const fs = await new Promise((resolve, reject) =>
                window.webkitRequestFileSystem(type, 0, resolve, reject));
              const entries = await new Promise((resolve, reject) => {
                const reader = fs.root.createReader();
                const all = [];
                const step = () => reader.readEntries((batch) => {
                  if (!batch.length) resolve(all);
                  else { all.push(...batch.map((e) => e.name)); step(); }
                }, reject);
                step();
              });
              out.legacy.push(entries.includes('planted.txt'));
            }
          }
          return out;
        }), {
          bucket: planted.bucket ? false : null,
          // The legacy temporary root is the OPFS root: site
          // directories may stand there, the planted legacy
          // file may not, in either root.
          legacy: planted.legacy ? [false, false] : null,
        }, 'planted bucket and legacy entries are deleted whole');
        assert.equal(await frameB.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const fh = await root.getFileHandle('f.txt');
          return (await fh.getFile()).text();
        }), 'B', 'the legacy sweep left B origin-private files');
      });
    });
  });

  it('NEW-T39: a pushState during load keeps the initial entry', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T39', page, async () => {
        // Typed by hand, not loadFixturePath: the address the
        // load settles on is the pushed route, not the typed one.
        await typeAddress(page, fixtureBase + '/spa-load-push');
        await atUrl(page, fixtureBase + '/spa-load-push/route');
        const frame = await activeFrame(page);
        assert.equal(await frame.textContent('#marker'), 'kept');

        await clickBack(page);
        await atUrl(page, fixtureBase + '/spa-load-push');
        await clickForward(page);
        await atUrl(page, fixtureBase + '/spa-load-push/route');
        const after = await activeFrame(page);
        assert.deepEqual(
          await after.evaluate(() => window.__popstates),
          [null, { step: 'route' }],
          'popstate carries each entry\'s own state');

        // A pushState and a history.back() in the same tick step
        // back to the entry the push left.
        await after.evaluate(() => {
          const script = document.createElement('script');
          script.textContent =
            'history.pushState({ n: 1 }, "", "/spa-load-push/next");' +
            'history.back();';
          document.body.appendChild(script);
        });
        await atUrl(page, fixtureBase + '/spa-load-push/route');
      });
    });
  });

  it('NEW-T40: static imports carry $io encoded and a shared worker is shared', async () => {
    await withShellTest({ loadPath: '/module-import-page' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T40', page, async () => {
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => window.__modVal === 'module-ok',
          null, { timeout: 15000, polling: 100 });
        // The specifier standing in the document is the address
        // the browser requests: its $io is the codec form, never
        // the plain real origin.
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable');
        const { root } = await cdp.send('DOM.getDocument',
          { depth: -1, pierce: true });
        const dom = JSON.stringify(root);
        const io = /%24module=module&%24io=([^"&\\]+)/.exec(dom);
        assert.ok(io, 'a static import specifier stands in the document');
        assert.ok(io[1].startsWith('%7E') || io[1].startsWith('~'),
          'the $io value is codec-encoded: ' + io[1]);
        assert.ok(!dom.includes(
          '%24io=' + encodeURIComponent(fixtureBase)),
          'no plain $io origin stands in the document');
        await cdp.detach();

        await frame.evaluate(() => {
          const script = document.createElement('script');
          script.textContent =
            'window.__mw = null; window.__sharedCounts = [];' +
            'var w = new Worker("/module-worker.js", { type: "module" });' +
            'w.onmessage = function (e) { window.__mw = e.data; };' +
            'w.onerror = function (e) {' +
            '  window.__mw = { error: String(e.message || e) }; };' +
            'window.__sharedOpts = { name: "counter1" };' +
            'function askShared(script, opts) {' +
            '  return new Promise(function (resolve) {' +
            '    var sw = new SharedWorker(script, opts);' +
            '    sw.port.onmessage = function (e) { resolve(e.data); };' +
            '    sw.port.start();' +
            '    sw.port.postMessage("hi");' +
            '  });' +
            '}' +
            'askShared("/shared-counter.js", window.__sharedOpts)' +
            '.then(function (first) {' +
            '  window.__sharedCounts.push(first);' +
            '  return askShared("/shared-counter.js",' +
            '    window.__sharedOpts);' +
            '}).then(function (second) {' +
            '  window.__sharedCounts.push(second);' +
            '  return askShared("/shared-counter.js#frag",' +
            '    { name: "counter1" });' +
            '}).then(function (third) {' +
            '  window.__sharedCounts.push(third);' +
            '  return askShared("/shared-counter.js",' +
            '    { name: "counter1", credentials: "include" });' +
            '}).then(function (fourth) {' +
            '  window.__sharedCounts.push(fourth);' +
            '});';
          document.body.appendChild(script);
        });
        await frame.waitForFunction(
          () => window.__mw && window.__sharedCounts.length === 4,
          null, { timeout: 15000, polling: 100 });
        assert.equal(await frame.evaluate(() => window.__mw.value),
          'module-ok', 'the module worker import ran');
        assert.deepEqual(
          await frame.evaluate(() => window.__sharedCounts),
          [1, 2, 3, 1],
          'one options object reused, and a fragment variant, ' +
          'share the worker; other credentials are another');
        assert.equal(
          await frame.evaluate(() => window.__sharedOpts.name),
          'counter1', "the caller's options object is not rewritten");

        /* The top-level partition: the same worker named from
         * an embedded context and from a top-level context is
         * two instances, as storage partitioning separates
         * them, and constructions inside one partition share. */
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        await frame.evaluate(async (other) => {
          const ifr = document.createElement('iframe');
          ifr.id = 'partition-frame';
          ifr.src = other + '/p2';
          document.body.appendChild(ifr);
          await new Promise((resolve) => {
            ifr.onload = resolve;
            setTimeout(resolve, 10000);
          });
        }, otherBase);
        const askShared = (target) => target.evaluate(() =>
          new Promise((resolve) => {
            const sw = new SharedWorker('/shared-counter.js',
              { name: 'counter-partition' });
            sw.port.onmessage = (e) => resolve(e.data);
            sw.port.start();
            sw.port.postMessage('hi');
            setTimeout(() => resolve('timeout'), 10000);
          }));
        const embedded = page.frames().find((f) =>
          f !== frame && f.url().includes('/sj/') &&
          f.url().includes('%24iframe=1'));
        assert.ok(embedded, 'the embedded frame is there');
        assert.deepEqual(
          [await askShared(embedded), await askShared(embedded)],
          [1, 2], 'the embedded partition shares its worker');
        await typeAddress(page, otherBase + '/p2', { alt: true });
        await waitForTabCount(page, 2);
        await atUrl(page, otherBase + '/p2');
        const topFrame = await activeFrame(page);
        assert.deepEqual(
          [await askShared(topFrame), await askShared(topFrame)],
          [1, 2],
          'the top-level partition has its own worker, shared there');
      });
    });
  });

  it('NEW-T42: stacks name the site address and meta/usemap addresses stand proxied', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T42', page, async () => {
        const frame = await activeFrame(page);
        const seen = await frame.evaluate(async (fixture) => {
          const script = document.createElement('script');
          script.src = '/boom.js';
          await new Promise((resolve, reject) => {
            script.onload = resolve;
            script.onerror = reject;
            document.body.appendChild(script);
          });
          try { window.__boom(); } catch (e) { window.__stack = e.stack; }
          const host = document.createElement('div');
          const shadow = host.attachShadow({ mode: 'open' });
          shadow.innerHTML =
            '<meta property="og:image" content="//' +
            new URL(fixture).host + '/shadow.png">' +
            '<img usemap="//' + new URL(fixture).host + '/map">';
          document.body.appendChild(host);
          const meta = document.createElement('meta');
          meta.setAttribute('property', 'og:image');
          meta.setAttribute('content',
            '//' + new URL(fixture).host + '/og.png');
          document.head.appendChild(meta);
          const div = document.createElement('div');
          div.setAttribute('content', fixture + '/plain-data');
          document.body.appendChild(div);
          return new Promise((resolve) => {
            setTimeout(() => resolve({
              stack: window.__stack,
              metaReadBack: meta.getAttribute('content'),
              divContent: div.getAttribute('content'),
              divStash: div.getAttribute('scramjet-attr-content'),
            }), 300);
          });
        }, fixtureBase);
        assert.ok(seen.stack.includes('keepme'),
          'the message stands: ' + seen.stack);
        assert.ok(seen.stack.includes(fixtureBase + '/boom.js'),
          'the stack names the site address: ' + seen.stack);
        assert.ok(!seen.stack.includes('/sj/'),
          'no proxied address or frame id in the stack: ' + seen.stack);
        assert.ok(!seen.stack.includes('scramjet.js'),
          'no injected script frame in the stack: ' + seen.stack);
        assert.equal(seen.metaReadBack,
          '//' + new URL(fixtureBase).host + '/og.png',
          'the page reads its own meta value back');
        /* The document as the browser holds it, shadow trees
         * included: the meta and usemap addresses stand proxied,
         * no plain protocol-relative address among them. */
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable');
        const { root } = await cdp.send('DOM.getDocument',
          { depth: -1, pierce: true });
        const dom = JSON.stringify(root);
        for (const plain of ['/og.png', '/shadow.png', '/map']) {
          assert.ok(!dom.includes(
            '//' + new URL(fixtureBase).host + plain),
            'no plain ' + plain + ' stands in the document');
        }
        const attrsOf = (node) => Object.fromEntries(
          (node.attributes || []).reduce((pairs, value, i, all) =>
            i % 2 === 0 ? [...pairs, [value, all[i + 1]]] : pairs, []));
        const found = [];
        const walkDom = (node) => {
          if (!node || typeof node !== 'object') return;
          const attrs = attrsOf(node);
          if (node.nodeName === 'META' && attrs.property === 'og:image') {
            found.push(['meta content', attrs.content]);
          }
          if (node.nodeName === 'IMG' && attrs.usemap) {
            found.push(['img usemap', attrs.usemap]);
          }
          for (const child of node.children || []) walkDom(child);
          for (const shadow of node.shadowRoots || []) walkDom(shadow);
          if (node.contentDocument) walkDom(node.contentDocument);
        };
        walkDom(root);
        assert.equal(found.length, 3,
          'both metas and the usemap img are in the DOM: ' +
          JSON.stringify(found));
        for (const [what, value] of found) {
          assert.ok(value &&
            !value.includes(new URL(fixtureBase).host),
            what + ' stands proxied: ' + value);
        }
        await cdp.detach();
        assert.equal(seen.divContent, fixtureBase + '/plain-data',
          'a non-meta content attribute is page data, left alone');
        assert.equal(seen.divStash, null,
          'no stash is written for a non-meta content attribute');
      });
    });
  });

  it('NEW-T41: bulk inline handlers rewrite fast and still run rewritten', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page) => {
      await withFailureArtifacts('NEW-T41', page, async () => {
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const script = document.createElement('script');
          script.textContent =
            'window.__handlerMs = null; window.__handlerRuns = 0;' +
            'var host = document.createElement("div");' +
            'document.body.appendChild(host);' +
            'var html = "";' +
            'for (var i = 0; i < 500; i++) {' +
            "  html += '<button onclick=\"window.__handlerRuns++;" +
            'window.__handlerTop = (top === window);' +
            "void(' + i + ')\">x</button>';" +
            '}' +
            'var t0 = performance.now();' +
            'host.innerHTML = html;' +
            'window.__handlerMs = performance.now() - t0;' +
            'host.querySelector("button").click();';
          document.body.appendChild(script);
        });
        await frame.waitForFunction(() => window.__handlerMs !== null,
          null, { timeout: 15000, polling: 100 });
        const ms = await frame.evaluate(() => window.__handlerMs);
        assert.ok(ms < 2000,
          '500 inline handlers rewrite in ' + Math.round(ms) +
          'ms, not seconds');
        assert.equal(await frame.evaluate(() => window.__handlerRuns), 1,
          'the handler ran');
        assert.equal(await frame.evaluate(() => window.__handlerTop), true,
          'the handler\'s top is the page itself, not the shell');
      });
    });
  });

  it('NEW-T45: bulk DOM writes keep their page-visible values', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T45', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const host = document.createElement('div');
          document.body.appendChild(host);
          const t0 = performance.now();
          host.innerHTML = Array.from({ length: 500 },
            (_, i) => `<a href="/bulk${i}">x</a>`).join('');
          const inner = host.children.length + ':' +
            host.children[499].getAttribute('href');
          for (let i = 0; i < 500; i++) {
            const a = document.createElement('a');
            a.href = '/prop' + i;
            host.appendChild(a);
          }
          const prop = host.lastChild.getAttribute('href');
          for (let i = 0; i < 500; i++) {
            host.children[i].setAttribute('href', '/attr' + i);
          }
          const attr = host.children[499].getAttribute('href');
          const d = document.createElement('div');
          d.style.background = `url(${fixture}/bulk-bg.png)`;
          d.textContent = 'bulk text';
          host.appendChild(d);
          const ms = performance.now() - t0;
          // The mutation scans: a leaf meta and a background
          // attribute are scrubbed, an embed nested in a
          // container is reached (its src is taken off and the
          // load made through the proxy instead).
          const meta = document.createElement('meta');
          meta.setAttribute('property', 'og:image');
          meta.setAttribute('content', fixture + '/bulk-og.png');
          document.head.appendChild(meta);
          const td = document.createElement('td');
          td.setAttribute('background', fixture + '/bulk-td.png');
          host.appendChild(td);
          const wrap = document.createElement('div');
          wrap.innerHTML = `<embed src="${fixture}/bulk-embed.bin">`;
          host.appendChild(wrap);
          await new Promise((r) => setTimeout(r, 300));
          return {
            ms, inner, prop, attr,
            bg: d.style.background, text: d.textContent,
            styleSame: d.style === d.style,
            metaContent: meta.getAttribute('content'),
            tdBackground: td.getAttribute('background'),
            embedSrc: wrap.querySelector('embed')
              .getAttribute('src'),
          };
        }, fixtureBase);
        assert.ok(out.ms < 5000,
          'bulk DOM writes in ' + Math.round(out.ms) + 'ms');
        assert.equal(out.inner, '500:/bulk499');
        assert.equal(out.prop, '/prop499');
        assert.equal(out.attr, '/attr499');
        assert.equal(out.bg, `url("${fixtureBase}/bulk-bg.png")`);
        assert.equal(out.text, 'bulk text');
        assert.equal(out.styleSame, true,
          'one style object per element, as in a browser');
        assert.equal(out.metaContent, fixtureBase + '/bulk-og.png',
          'the page reads its own meta content back');
        assert.equal(out.tdBackground, fixtureBase + '/bulk-td.png',
          'the page reads its own background back');
        assert.equal(out.embedSrc, fixtureBase + '/bulk-embed.bin',
          'the page reads its own embed src back');
        // The attributes as the browser holds them (CDP, under
        // the rewriting): no bulk address stands plain in a
        // load or navigation attribute, the scrubbed meta and
        // background and the nested embed included.
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable');
        const { root } = await cdp.send('DOM.getDocument',
          { depth: -1, pierce: true });
        const dom = JSON.stringify(root);
        for (const word of ['bulk-og', 'bulk-td', 'bulk-embed',
          'bulk-bg', '/bulk499', '/prop499', '/attr499']) {
          assert.ok(!dom.includes(word),
            word + ' does not stand plain in the document');
        }
        await cdp.detach();
      });
    });
  });

  it('NEW-T43: an embedded cross-site frame holds its own storage, a sandboxed one neither site\'s', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T43', page, async () => {
        const originB = new URL(fixtureBase).origin;
        const originC = originB.replace('127.0.0.1', 'localhost');
        const realRequests = [];
        page.on('request', (req) => {
          if (req.url().startsWith(originC) ||
              req.url().includes(encodeURIComponent(originC)) ||
              req.url().includes(new URL(originC).host)) {
            realRequests.push(req.url());
          }
        });
        const frameB = await activeFrame(page);
        await frameB.evaluate(async () => {
          localStorage.setItem('k1', 'B');
          sessionStorage.setItem('s1', 'B');
          document.cookie = 'c1=B; path=/';
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('db1', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('s');
            req.onsuccess = () => { req.result.close(); resolve(); };
            req.onerror = () => reject(req.error);
          });
        });
        const readTop = () => frameB.evaluate(() => ({
          local: localStorage.getItem('k1'),
          session: sessionStorage.getItem('s1'),
          cookie: document.cookie,
        }));
        /* Embed a frame and touch its contentWindow at once, as a
         * page script does: the client hooks the frame in its
         * initial about:blank document, before the real document
         * commits, which is the ordering that used to leave the
         * committed cross-site document in the embedder's storage
         * namespace. */
        const embed = async (src, sandbox, id = 'storage-embed') => {
          await frameB.evaluate(({ src, sandbox, id }) => {
            const el = document.createElement('iframe');
            el.id = id;
            if (sandbox) el.setAttribute('sandbox', sandbox);
            if (src) el.src = src;
            document.body.appendChild(el);
            try { void el.contentWindow; void el.contentDocument; }
            catch { /* the touch is the point, not its answer */ }
          }, { src, sandbox, id });
          const child = frameB.childFrames().at(-1);
          assert.ok(child, 'the embedded frame is there');
          if (src) {
            await child.waitForFunction(
              () => document.title === 'Page 2',
              null, { timeout: 15000, polling: 100 });
            assert.ok(child.url().includes('/sj/') &&
              !child.url().includes(new URL(originC).host),
              'the frame navigated to the proxied address, ' +
              'no real address standing: ' + child.url());
          }
          return child;
        };
        const drop = (id = 'storage-embed') => frameB.evaluate((id) => {
          document.getElementById(id)?.remove();
        }, id);
        const probeChild = (child, label) => child.evaluate(async (label) => {
          const seen = {
            local: localStorage.getItem('k1'),
            session: sessionStorage.getItem('s1'),
            cookie: document.cookie,
            databases: (await indexedDB.databases())
              .map((d) => d.name),
          };
          localStorage.setItem('k1', label);
          sessionStorage.setItem('s1', label);
          /* As a browser judges a cross-site frame, only the
           * SameSite=None with Secure cookie is stored and read
           * back there; the plain (Lax by default) write beside
           * it is refused, so the exact cookie string the next
           * embed reads names c1 alone. A sandboxed frame stores
           * neither. */
          document.cookie = 'p1=' + label + '; path=/';
          document.cookie = 'c1=' + label +
            '; path=/; SameSite=None; Secure';
          return seen;
        }, label);

        // Five plain cross-site embeds in a row: each reads the
        // previous embed's own-site writes, never B's, and B's
        // entries stand untouched throughout.
        let previous = null;
        for (let i = 0; i < 5; i++) {
          const child = await embed(originC + '/p2', null);
          assert.deepEqual(await probeChild(child, 'C' + i), {
            local: previous,
            session: previous,
            cookie: previous ? 'c1=' + previous : '',
            databases: [],
          }, 'embed ' + i + ' holds C storage, not B');
          assert.deepEqual(await readTop(),
            { local: 'B', session: 'B', cookie: 'c1=B' },
            'embed ' + i + ' left B storage standing');
          previous = 'C' + i;
          await drop();
        }

        // Sandboxed without allow-same-origin, the frame is
        // opaque for storage and cookies: neither B's nor its
        // own address site's entries, whichever site it names,
        // and its writes reach neither.
        for (const src of [originC + '/p2', originB + '/p2']) {
          const child = await embed(src, 'allow-scripts');
          assert.deepEqual(await probeChild(child, 'sandboxed'),
            { local: null, session: null, cookie: '', databases: [] },
            'sandboxed ' + src + ' holds neither site\'s storage');
          assert.deepEqual(await readTop(),
            { local: 'B', session: 'B', cookie: 'c1=B' },
            'sandboxed writes left B standing');
          await drop();
        }
        const afterSandbox = await embed(originC + '/p2', null);
        assert.deepEqual(await probeChild(afterSandbox, previous), {
          local: previous, session: previous,
          cookie: 'c1=' + previous, databases: [],
        }, 'sandboxed writes never reached C storage');
        await drop();

        // allow-same-origin restores the address site's namespace.
        const allowed = await embed(originC + '/p2',
          'allow-scripts allow-same-origin');
        assert.equal(
          (await probeChild(allowed, previous)).local, previous,
          'allow-same-origin holds the address site\'s storage');
        await drop();

        // An about:blank frame still inherits its embedder's
        // origin, as it does natively.
        const blank = await embed(null, null);
        assert.equal(await blank.evaluate(
          () => localStorage.getItem('k1')), 'B',
          'about:blank inherits the embedder\'s storage');
        await drop();

        // A same-site embed stands in the embedder's namespace
        // in full: it reads B's entries and a plain cookie it
        // writes is stored and read back, as a browser does
        // outside a third-party context.
        const sameSite = await embed(originB + '/p2', null);
        const sameSeen = await sameSite.evaluate(() => {
          const seen = {
            local: localStorage.getItem('k1'),
            cookie: document.cookie,
          };
          document.cookie = 'same1=1; path=/';
          seen.after = document.cookie;
          return seen;
        });
        assert.equal(sameSeen.local, 'B',
          'same-site embed holds the embedder\'s storage');
        assert.match(sameSeen.cookie, /c1=B/,
          'same-site embed reads the embedder\'s cookie');
        assert.match(sameSeen.after, /same1=1/,
          'same-site embed stores a plain cookie');
        await drop();

        /* The sandboxed frame's workers and network paths stand
         * in the same opaque namespace as its document. Seed the
         * plain C site first: cookies, an IndexedDB value, an
         * OPFS file and a Cache entry, all written from a plain
         * C document and read back from its worker as the
         * control. */
        const plain = await embed(originC + '/p2', null, 'plain-embed');
        const workerCode = `
          const idb = (mode, value) => new Promise((resolve) => {
            const req = indexedDB.open('db43', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('s');
            req.onsuccess = () => {
              const tx = req.result.transaction('s', mode);
              const store = tx.objectStore('s');
              const op = mode === 'readwrite'
                ? store.put(value, 'k') : store.get('k');
              op.onsuccess = () => resolve(
                mode === 'readwrite' ? 'put' : (op.result ?? null));
              op.onerror = () => resolve('err:' + op.error.name);
            };
            req.onerror = () => resolve('err:' + req.error.name);
          });
          onmessage = async (e) => {
            const { id, cmd, arg } = e.data;
            let out;
            try {
              if (cmd === 'idb-get') out = await idb('readonly');
              else if (cmd === 'idb-put') out = await idb('readwrite', arg);
              else if (cmd === 'opfs-get') {
                const root = await navigator.storage.getDirectory();
                const handle = await root.getFileHandle('file43');
                out = await (await handle.getFile()).text();
              } else if (cmd === 'cache-put') {
                const cache = await caches.open('cache43');
                await cache.put(location.origin + '/cache-entry',
                  new Response(arg));
                out = 'put';
              } else if (cmd === 'cache-entry') {
                const cache = await caches.open('cache43');
                const hit = await cache.match(
                  location.origin + '/cache-entry');
                out = hit ? await hit.text() : null;
              } else if (cmd === 'lock') {
                out = await navigator.locks.request('lock43',
                  { ifAvailable: true },
                  async (lock) => lock ? 'got' : 'busy');
              } else if (cmd === 'bc-post') {
                new BroadcastChannel('bc43').postMessage(arg);
                out = 'posted';
              } else if (cmd === 'fetch-headers') {
                const res = await fetch('/compat-headers',
                  { credentials: 'include' });
                const body = await res.json();
                out = { status: res.status,
                  cookie: body.headers.cookie ?? null,
                  origin: body.headers.origin ?? null };
              } else out = 'unknown';
            } catch (err) { out = 'err:' + err.name; }
            postMessage({ id, out });
          };
          postMessage({ id: 0, out: 'ready' });`;
        const startWorker = async (frame) => {
          await frame.evaluate((code) => {
            window.__w43 = new Worker(URL.createObjectURL(
              new Blob([code], { type: 'text/javascript' })));
            window.__w43seq = 0;
            window.__w43pending = new Map();
            window.__w43.onmessage = (e) => {
              const resolve = window.__w43pending.get(e.data.id);
              if (resolve) {
                window.__w43pending.delete(e.data.id);
                resolve(e.data.out);
              }
            };
            window.__w43ready = new Promise((resolve) => {
              window.__w43pending.set(0, resolve);
            });
          }, workerCode);
          await frame.evaluate(() => window.__w43ready);
        };
        const askWorker = (frame, cmd, arg) => frame.evaluate(
          ({ cmd, arg }) => new Promise((resolve) => {
            const id = ++window.__w43seq;
            window.__w43pending.set(id, resolve);
            window.__w43.postMessage({ id, cmd, arg });
          }), { cmd, arg });
        const fetchHeaders = (frame) => frame.evaluate(async () => {
          const res = await fetch('/compat-headers',
            { credentials: 'include' });
          const body = await res.json();
          return { status: res.status,
            cookie: body.headers.cookie ?? null,
            origin: body.headers.origin ?? null };
        });
        const sharedCount = (frame) => frame.evaluate(() =>
          new Promise((resolve) => {
            const worker = new SharedWorker('/shared-counter.js');
            worker.port.onmessage = (e) => resolve(e.data);
            worker.port.start();
            worker.port.postMessage('count');
          }));

        await plain.evaluate(async () => {
          await fetch('/compat-set-cookies?label=Cplain');
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('db43', 1);
            req.onupgradeneeded = () =>
              req.result.createObjectStore('s');
            req.onsuccess = () => {
              const tx = req.result.transaction('s', 'readwrite');
              tx.objectStore('s').put('Cplain', 'k');
              tx.oncomplete = resolve;
              tx.onerror = () => reject(tx.error);
            };
            req.onerror = () => reject(req.error);
          });
          const root = await navigator.storage.getDirectory();
          const handle = await root.getFileHandle('file43',
            { create: true });
          const writable = await handle.createWritable();
          await writable.write('Cplain');
          await writable.close();
          const cache = await caches.open('cache43');
          await cache.put(location.origin + '/cache-entry',
            new Response('Cplain'));
          window.__bc43 = [];
          new BroadcastChannel('bc43').onmessage = (e) =>
            window.__bc43.push(e.data);
        });
        await startWorker(plain);
        assert.equal(await askWorker(plain, 'idb-get'), 'Cplain',
          'plain worker reads the site IndexedDB');
        const plainHeaders = await fetchHeaders(plain);
        /* The plain document stands in a third-party context, so
         * its fetch carries the SameSite=None with Secure set
         * alone: the Lax and Strict cookies the seeding answer
         * named were refused there, as a browser refuses them. */
        assert.match(plainHeaders.cookie ?? '', /c-none=Cplain/,
          'plain document fetch carries the site cookies');
        assert.doesNotMatch(plainHeaders.cookie ?? '',
          /c-default=|c-lax=|c-strict=/,
          'plain document fetch carries no Lax or Strict cookie');
        const plainWorkerHeaders =
          await askWorker(plain, 'fetch-headers');
        assert.match(plainWorkerHeaders.cookie ?? '',
          /c-none=Cplain/,
          'plain worker fetch carries the site cookies');
        assert.doesNotMatch(plainWorkerHeaders.cookie ?? '',
          /c-default=|c-lax=|c-strict=/,
          'plain worker fetch carries no Lax or Strict cookie');
        assert.equal(plainHeaders.origin, null,
          'plain same-origin GET fetch carries no Origin, as a browser sends none');
        assert.equal(await sharedCount(plain), 1);
        assert.equal(await sharedCount(plain), 2,
          'plain shared worker is one instance');

        const sand = await embed(originC + '/p2', 'allow-scripts',
          'sand-embed');
        const sand2 = await embed(originC + '/p2', 'allow-scripts',
          'sand2-embed');

        const wsEcho = (frame) => frame.evaluate((url) =>
          new Promise((resolve) => {
            const ws = new WebSocket(url);
            ws.onopen = () => ws.send('ping');
            ws.onmessage = (e) => { ws.close(); resolve(e.data); };
            ws.onerror = () => resolve('error');
          }), originC.replace(/^http/, 'ws') + '/compat-ws');
        await plain.evaluate(() => fetch('/compat-reset'));
        assert.equal(await wsEcho(plain), 'echo:ping',
          'plain WebSocket echoes');
        assert.equal(await wsEcho(sand), 'echo:ping',
          'sandboxed WebSocket echoes');
        const wsState = await plain.evaluate(async () =>
          (await fetch('/compat-state')).json());
        assert.match(wsState.wsHandshakes[0]?.cookie ?? '',
          /c1=C4/,
          'plain WebSocket handshake carries the site cookies');
        assert.equal(wsState.wsHandshakes[0]?.origin, originC);
        assert.equal(wsState.wsHandshakes[1]?.cookie, null,
          'sandboxed WebSocket handshake carries no cookies');
        assert.equal(wsState.wsHandshakes[1]?.origin, 'null');

        // Document network paths: no cookies either way, an
        // Origin of "null", and nothing planted for the site.
        assert.deepEqual(await fetchHeaders(sand),
          { status: 200, cookie: null, origin: 'null' },
          'sandboxed fetch carries no cookies, Origin "null"');
        assert.deepEqual(await sand.evaluate(() => new Promise(
          (resolve) => {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', '/compat-headers');
            xhr.withCredentials = true;
            xhr.onload = () => {
              const body = JSON.parse(xhr.responseText);
              resolve({ status: xhr.status,
                cookie: body.headers.cookie ?? null,
                origin: body.headers.origin ?? null });
            };
            xhr.onerror = () => resolve({ status: 0 });
            xhr.send();
          })), { status: 200, cookie: null, origin: 'null' },
          'sandboxed XHR carries no cookies, Origin "null"');
        await plain.evaluate(() => fetch('/compat-reset'));
        await sand.evaluate(async () => {
          navigator.sendBeacon('/compat-echo', 'beacon43');
          await new Promise((resolve) => {
            const source = new EventSource('/compat-sse');
            source.onmessage = () => { source.close(); resolve(); };
            source.onerror = () => { source.close(); resolve(); };
          });
          const cache = await caches.open('cache43');
          await cache.add('/compat-headers');
          const stored = await cache.match('/compat-headers');
          window.__cache43 = stored ? await stored.text() : null;
          await fetch('/compat-set-cookies?label=sandplant');
        });
        const state = await plain.evaluate(async () => {
          const res = await fetch('/compat-state');
          return res.json();
        });
        assert.equal(state.echoes.at(-1)?.cookie, null,
          'sandboxed beacon carries no cookies');
        assert.equal(state.echoes.at(-1)?.origin, 'null');
        assert.equal(state.sseHits.at(-1)?.cookie, null,
          'sandboxed EventSource carries no cookies');
        assert.doesNotMatch(
          await sand.evaluate(() => window.__cache43) ?? '',
          /Cplain/, 'sandboxed Cache.add stored a cookieless answer');
        assert.doesNotMatch((await fetchHeaders(plain)).cookie ?? '',
          /sandplant/,
          'sandboxed Set-Cookie planted nothing for the site');

        /* Worker storage: the sandboxed document's worker stands
         * in the document's namespace - it cannot read the
         * site's entries, its writes do not reach the site, and
         * a second sandboxed frame's worker is separate again -
         * while the document and its own worker share. */
        await startWorker(sand);
        assert.equal(await askWorker(sand, 'idb-get'), null,
          'sandboxed worker cannot read the site IndexedDB');
        assert.equal(await askWorker(sand, 'opfs-get'),
          'err:NotFoundError',
          'sandboxed worker cannot read the site OPFS');
        await askWorker(plain, 'cache-put', 'Cplain');
        assert.equal(await askWorker(sand, 'cache-entry'), null,
          'sandboxed worker cannot read the site Cache entry');
        assert.equal(await askWorker(plain, 'cache-entry'), 'Cplain',
          'plain worker reads the site Cache entry');
        assert.deepEqual(await askWorker(sand, 'fetch-headers'),
          { status: 200, cookie: null, origin: 'null' },
          'sandboxed worker fetch carries no cookies');
        await plain.evaluate(() => {
          window.__lock43 = new Promise((resolve) => {
            navigator.locks.request('lock43', () =>
              new Promise((release) => {
                window.__lock43release = release;
                resolve();
              }));
          });
          return window.__lock43;
        });
        assert.equal(await askWorker(sand, 'lock'), 'got',
          'sandboxed worker lock does not contend with the site');
        await askWorker(sand, 'bc-post', 'from-sand-worker');
        await sand.evaluate(() => new Promise(
          (resolve) => setTimeout(resolve, 300)));
        assert.deepEqual(
          await plain.evaluate(() => window.__bc43), [],
          'sandboxed worker BroadcastChannel reaches no site tab');
        await plain.evaluate(() => window.__lock43release());

        await sand.evaluate(async () => {
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('db43', 1);
            req.onupgradeneeded = () =>
              req.result.createObjectStore('s');
            req.onsuccess = () => {
              const tx = req.result.transaction('s', 'readwrite');
              tx.objectStore('s').put('SANDDOC', 'k');
              tx.oncomplete = resolve;
              tx.onerror = () => reject(tx.error);
            };
            req.onerror = () => reject(req.error);
          });
          window.__lock43 = new Promise((resolve) => {
            navigator.locks.request('lock43', () =>
              new Promise((release) => {
                window.__lock43release = release;
                resolve();
              }));
          });
          await window.__lock43;
        });
        assert.equal(await askWorker(sand, 'idb-get'), 'SANDDOC',
          'sandboxed worker shares its document\'s namespace');
        assert.equal(await askWorker(sand, 'lock'), 'busy',
          'sandboxed worker lock contends with its document');
        await sand.evaluate(() => window.__lock43release());
        assert.equal(await askWorker(plain, 'idb-get'), 'Cplain',
          'sandboxed writes never reached the site IndexedDB');

        await startWorker(sand2);
        assert.equal(await askWorker(sand2, 'idb-get'), null,
          'a second sandboxed frame\'s worker is separate again');
        assert.equal(await sharedCount(sand), 1,
          'sandboxed shared worker is its own instance');
        assert.equal(await sharedCount(sand2), 1,
          'second sandboxed shared worker is separate again');
        assert.equal(await sharedCount(plain), 3,
          'plain shared worker instance stood throughout');
        assert.deepEqual(await sand.evaluate(() => new Promise(
          (resolve) => {
            const worker = new Worker('/module-worker.js',
              { type: 'module' });
            worker.onmessage = (e) => resolve(e.data.value);
            worker.onerror = () => resolve('error');
          })), 'module-ok',
          'sandboxed module worker runs with its imports');
        await drop('sand2-embed');
        await drop('sand-embed');
        await drop('plain-embed');

        /* A pop-up a sandboxed frame opens without
         * allow-popups-to-escape-sandbox inherits the frame's
         * restrictions, whichever plan opens it (a _blank or
         * named link, window.open, a blank pop-up navigated
         * through its handle, a POST form, a blocked pop-up
         * the user lets through): the new tab's document holds
         * neither site's storage and its fetch carries no
         * cookies, Origin "null". With the escape token the
         * pop-up stands on its own site's storage. */
        const checkPopup = async (label, escaped) => {
          await page.waitForFunction(
            () => {
              const t = window.Yoroxy.shell.tabs.getActive();
              return t.kind === 'web' && t.loadState === 'loaded';
            },
            null,
            { timeout: 15000, polling: 100 },
          );
          const popup = await activeFrame(page);
          const seen = await popup.evaluate(() => ({
            local: localStorage.getItem('k1'),
            cookie: document.cookie,
          }));
          if (escaped) {
            assert.equal(seen.local, previous,
              'escaped pop-up holds its own site storage');
          } else {
            assert.deepEqual(seen, { local: null, cookie: '' },
              label + ' pop-up holds neither site storage');
            assert.deepEqual(await fetchHeaders(popup),
              { status: 200, cookie: null, origin: 'null' },
              label + ' pop-up fetch carries no cookies');
          }
          await page.evaluate(() => window.Yoroxy.shell.tabs
            .activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
        };
        const popupPlans = [
          ['allow-scripts allow-popups allow-forms', false],
          ['allow-scripts allow-popups allow-forms ' +
            'allow-popups-to-escape-sandbox', true],
        ];
        for (const [sandbox, escaped] of popupPlans) {
          const src = await embed(originC + '/p2', sandbox,
            'popup-embed');
          await src.evaluate(() => {
            document.body.innerHTML =
              '<a id="pop-link" href="/p2" target="_blank">link</a>' +
              '<a id="pop-named" href="/p2" target="popnamed">named</a>' +
              '<button id="pop-open">open</button>' +
              '<button id="pop-blank">blank</button>' +
              '<form id="pop-form" method="post" action="/post" ' +
              'target="_blank"><button id="pop-submit">submit</button></form>';
            document.getElementById('pop-open')
              .addEventListener('click',
                () => window.open('/p2', '_blank'));
            document.getElementById('pop-blank')
              .addEventListener('click', () => {
                const w = window.open('');
                if (w) w.location.href = '/p2';
              });
          });
          const triggers = escaped
            ? ['#pop-link']
            : ['#pop-link', '#pop-named', '#pop-open', '#pop-blank',
              '#pop-submit'];
          for (const id of triggers) {
            const before = (await tabsInfo(page)).length;
            await src.click(id);
            await waitForTabCount(page, before + 1);
            await checkPopup(id, escaped);
          }
          if (!escaped) {
            await src.evaluate(() => {
              const proto =
                Object.getPrototypeOf(navigator.userActivation);
              const original =
                Object.getOwnPropertyDescriptor(proto, 'isActive');
              Object.defineProperty(proto, 'isActive',
                { get: () => false, configurable: true });
              window.open('/p2', '_blank');
              Object.defineProperty(proto, 'isActive', original);
            });
            await page.waitForSelector('#toasts .toast-action');
            const before = (await tabsInfo(page)).length;
            await page.click('#toasts .toast-action');
            await waitForTabCount(page, before + 1);
            await checkPopup('blocked-toast', false);
          }
          await drop('popup-embed');
        }

        /* Duplicating or reopening a restricted pop-up tab
         * keeps its restrictions: neither path upgrades it to
         * an unrestricted tab, and its favicon fetch - started
         * by the shell, with no $so mark - carries no cookies
         * either. */
        const restrictedTab = await page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getTabs().find((tab) =>
            Array.isArray(tab.sandboxRestrictions) &&
            tab.sandboxRestrictions.length);
          return t ? { id: t.id,
            restrictions: t.sandboxRestrictions } : null;
        });
        assert.ok(restrictedTab, 'a restricted pop-up tab stands');
        const tabsBeforeDup = (await tabsInfo(page)).length;
        await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.duplicate(id), restrictedTab.id);
        await waitForTabCount(page, tabsBeforeDup + 1);
        const dupTab = await page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return { id: t.id, restrictions: t.sandboxRestrictions };
        });
        assert.deepEqual(dupTab.restrictions,
          restrictedTab.restrictions,
          'the duplicate keeps the sandbox restrictions');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().loadState ===
            'loaded',
          null, { timeout: 15000, polling: 100 });
        const dupFrame = await activeFrame(page);
        assert.deepEqual(await fetchHeaders(dupFrame),
          { status: 200, cookie: null, origin: 'null' },
          'the duplicate fetch carries no cookies');
        await dupFrame.evaluate(async (C) => {
          await fetch(C + '/compat-reset',
            { credentials: 'include' });
          const link = document.createElement('link');
          link.rel = 'icon';
          link.href = C + '/compat-headers?case=favicon-restricted';
          document.head.append(link);
        }, originC);
        await dupFrame.waitForTimeout(1500);
        const faviconState = await dupFrame.evaluate(async (C) => {
          const r = await fetch(C + '/compat-state',
            { credentials: 'include' });
          return r.json();
        }, originC);
        const faviconHit = faviconState.headers.find(
          (h) => h.path.includes('favicon-restricted'));
        assert.ok(faviconHit, 'the restricted favicon was fetched');
        assert.equal(faviconHit.cookie, null,
          'a restricted tab favicon carries no cookies');
        await page.locator('.tab.is-active .tab-close').click();
        await waitForTabCount(page, tabsBeforeDup);
        await page.keyboard.press('Alt+Shift+T');
        await waitForTabCount(page, tabsBeforeDup + 1);
        const reopened = await page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return t.sandboxRestrictions;
        });
        assert.deepEqual(reopened, restrictedTab.restrictions,
          'the reopened tab keeps the sandbox restrictions');

        assert.deepEqual(realRequests, [],
          'no request went to the real cross-site address');
      });
    });
  });

  it('NEW-T52: sandbox-opaque and _blank navigation headers follow the browser', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T52', page, async () => {
        const top = await activeFrame(page);
        await top.evaluate(async () => {
          document.cookie = 'c52=1; path=/';
          await fetch('/compat-reset');
        });
        const hit = async (name) => {
          for (let i = 0; i < 50; i++) {
            const state = await top.evaluate(async () =>
              (await fetch('/compat-state')).json());
            const found = state.headers.find((h) =>
              h.path.includes('case=' + name));
            if (found) return found;
            await new Promise((r) => setTimeout(r, 200));
          }
          return null;
        };
        const embedSandbox = async () => {
          await top.evaluate(() => {
            document.getElementById('sand52')?.remove();
            const el = document.createElement('iframe');
            el.id = 'sand52';
            el.setAttribute('sandbox',
              'allow-scripts allow-forms allow-popups');
            el.src = '/p2?secret=t52';
            document.body.appendChild(el);
          });
          const child = top.childFrames().at(-1);
          await child.waitForFunction(
            () => document.title === 'Page 2',
            null, { timeout: 15000, polling: 100 });
          return child;
        };
        const workerOrigin = (frame) => frame.evaluate(() =>
          new Promise((resolve) => {
            const worker = new Worker(URL.createObjectURL(new Blob(
              ['postMessage(self.origin)'],
              { type: 'text/javascript' })));
            worker.onmessage = (e) => resolve(e.data);
            worker.onerror = () => resolve('error');
          }));
        assert.equal(await workerOrigin(top), fixtureBase,
          'a plain worker answers its site origin, not the app origin');

        /* Self navigations from a sandbox-opaque frame: no
         * Referer naming the frame's own address, no cookies,
         * a cross-site fetch site, an Origin of "null" on the
         * POST - as a browser sends them. The form GET and
         * the meta refresh are planned by the patch itself,
         * where the mark was once missing. */
        const selfCases = [
          ['sand-link', '<a id="go" href="/compat-headers?case=sand-link">x</a>',
            () => document.getElementById('go').click()],
          ['sand-form-get',
            '<form id="go" action="/compat-headers">' +
            '<input type="hidden" name="case" value="sand-form-get">' +
            '<button>x</button></form>',
            () => document.getElementById('go').requestSubmit()],
          ['sand-form-post',
            '<form id="go" method="post" ' +
            'action="/compat-headers?case=sand-form-post">' +
            '<button>x</button></form>',
            () => document.getElementById('go').requestSubmit()],
          ['sand-meta', '<p>x</p>', () => {
            const meta = document.createElement('meta');
            meta.httpEquiv = 'refresh';
            meta.content = '0;url=/compat-headers?case=sand-meta';
            document.head.appendChild(meta);
          }],
        ];
        for (const [name, html, act] of selfCases) {
          const child = await embedSandbox();
          if (name === 'sand-link') {
            assert.equal(await workerOrigin(child), 'null',
              'a sandboxed worker answers a null origin');
          }
          await child.evaluate((markup) => {
            document.body.innerHTML = markup;
          }, html);
          await child.evaluate(act);
          const seen = await hit(name);
          assert.ok(seen, name + ' reached the fixture');
          assert.equal(seen.referer, null, name + ' sends no Referer');
          assert.equal(seen.cookie, null, name + ' sends no cookies');
          assert.equal(seen.secFetchSite, 'cross-site',
            name + ' stands cross-site');
          assert.equal(seen.origin,
            name === 'sand-form-post' ? 'null' : null,
            name + ' Origin stands as a browser sends it');
        }

        /* Into a new tab the same opaque document keeps the
         * opaque initiator headers but carries the top-level
         * cookie set, as a browser sends it there. */
        const blankCases = [
          ['sand-blank-link',
            '<a id="go" target="_blank" ' +
            'href="/compat-headers?case=sand-blank-link">x</a>'],
          ['sand-blank-post',
            '<form method="post" target="_blank" ' +
            'action="/compat-headers?case=sand-blank-post">' +
            '<button id="go">x</button></form>'],
          ['sand-blank-get',
            '<form target="_blank" action="/compat-headers">' +
            '<input type="hidden" name="case" ' +
            'value="sand-blank-get"><button id="go">x</button></form>'],
        ];
        for (const [name, html] of blankCases) {
          const child = await embedSandbox();
          await child.evaluate((markup) => {
            document.body.innerHTML = markup;
          }, html);
          await child.click('#go');
          const seen = await hit(name);
          assert.ok(seen, name + ' reached the fixture');
          assert.equal(seen.referer, null, name + ' sends no Referer');
          assert.match(seen.cookie ?? '', /c52=1/,
            name + ' carries the top-level cookie set');
          assert.equal(seen.secFetchSite, 'cross-site',
            name + ' stands cross-site');
          assert.equal(seen.origin,
            name === 'sand-blank-post' ? 'null' : null,
            name + ' Origin stands as a browser sends it');
          await page.evaluate(() => window.Yoroxy.shell.tabs
            .activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
        }

        /* A plain _blank open carries this page's Referer,
         * Origin and fetch site, where the shell navigation
         * once went out as an address-bar one; noreferrer
         * stands the Referer down alone. */
        const plainCases = [
          ['plain-blank-link',
            '<a id="go52" target="_blank" ' +
            'href="/compat-headers?case=plain-blank-link">x</a>',
            fixtureBase + '/p2', null],
          ['plain-blank-nr',
            '<a id="go52" target="_blank" rel="noreferrer" ' +
            'href="/compat-headers?case=plain-blank-nr">x</a>',
            null, null],
          ['plain-blank-post',
            '<form method="post" target="_blank" ' +
            'action="/compat-headers?case=plain-blank-post">' +
            '<button id="go52">x</button></form>',
            fixtureBase + '/p2', fixtureBase],
          ['plain-blank-get',
            '<form target="_blank" action="/compat-headers">' +
            '<input type="hidden" name="case" ' +
            'value="plain-blank-get"><button id="go52">x</button></form>',
            fixtureBase + '/p2', null],
        ];
        for (const [name, html, referer, origin] of plainCases) {
          await top.evaluate((markup) => {
            document.getElementById('plain52')?.remove();
            const host = document.createElement('div');
            host.id = 'plain52';
            host.innerHTML = markup;
            document.body.appendChild(host);
          }, html);
          await top.click('#go52');
          const seen = await hit(name);
          assert.ok(seen, name + ' reached the fixture');
          assert.equal(seen.referer, referer, name + ' Referer');
          assert.equal(seen.origin, origin, name + ' Origin');
          assert.equal(seen.secFetchSite, 'same-origin',
            name + ' stands same-origin');
          assert.match(seen.cookie ?? '', /c52=1/,
            name + ' carries the cookie set');
          await page.evaluate(() => window.Yoroxy.shell.tabs
            .activate(window.Yoroxy.shell.tabs.getTabs()[0].id));
        }

        /* A scriptable object/embed stands in a converted
         * iframe whose src attribute reads back as the real
         * address, never the app origin or the proxied path. */
        const converted = await top.evaluate(async () => {
          const object = document.createElement('object');
          object.type = 'text/html';
          object.data = '/p2';
          const embed = document.createElement('embed');
          embed.type = 'text/html';
          embed.src = '/p3';
          document.body.append(object, embed);
          await new Promise((r) => setTimeout(r, 500));
          return [...document.querySelectorAll('iframe')]
            .map((frame) => frame.getAttribute('src'));
        });
        assert.ok(converted.includes(fixtureBase + '/p2'),
          'the converted object iframe names the real address');
        assert.ok(converted.includes(fixtureBase + '/p3'),
          'the converted embed iframe names the real address');
        assert.ok(converted.every((src) =>
          !src || !src.includes('/sj/')),
          'no converted iframe src stands in proxied form');
      });
    });
  });


  it('NEW-T53: form navigation cookies and headers are judged by the initiator', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T53', page, async () => {
        const originA = new URL(fixtureBase).origin;
        const originB = originA.replace('127.0.0.1', 'localhost');
        let top = await activeFrame(page);
        const activateFirst = () => page.evaluate(() =>
          window.Yoroxy.shell.tabs.activate(
            window.Yoroxy.shell.tabs.getTabs()[0].id));
        const reloadTop = async () => {
          await activateFirst();
          await typeAddress(page, fixtureBase + '/p2');
          top = await activeFrame(page);
          await top.waitForFunction(
            () => document.title === 'Page 2',
            null, { timeout: 15000, polling: 100 });
        };
        /* One cookie of each SameSite kind on each site, valued
         * with the site's label, planted by a top-level visit
         * so every kind stands. */
        await typeAddress(page, originB + '/compat-set-cookies?label=b');
        await page.waitForTimeout(700);
        await typeAddress(page, originA + '/compat-set-cookies?label=a');
        await page.waitForTimeout(700);
        await reloadTop();
        await fetch(fixtureBase + '/compat-reset');
        const hit = async (name) => {
          for (let i = 0; i < 60; i++) {
            const state = await (await fetch(
              fixtureBase + '/compat-state')).json();
            const found = state.headers.find((h) =>
              h.path.includes('case=' + name));
            if (found) return found;
            await new Promise((r) => setTimeout(r, 200));
          }
          return null;
        };
        const expectCookies = (seen, label, present, absent) => {
          for (const name of present) {
            assert.match(seen.cookie ?? '',
              new RegExp(name + '=' + label + '(;|$)'),
              seen.path + ' carries ' + name);
          }
          for (const name of absent) {
            assert.doesNotMatch(seen.cookie ?? '',
              new RegExp(name + '='),
              seen.path + ' carries no ' + name);
          }
        };
        const noneOnly = ['c-default', 'c-lax', 'c-strict',
          'c-httponly', 'c-secure'];
        const embed = async ({ src, sandbox, name, srcdoc }) => {
          await top.evaluate(({ src, sandbox, name, srcdoc }) => {
            const el = document.createElement('iframe');
            if (sandbox) el.setAttribute('sandbox', sandbox);
            if (name) el.name = name;
            if (srcdoc) el.srcdoc = srcdoc;
            if (src) el.src = src;
            document.body.appendChild(el);
          }, { src, sandbox, name, srcdoc });
          const child = top.childFrames().at(-1);
          assert.ok(child, 'the embedded frame is there');
          await child.waitForFunction(
            () => document.title.startsWith('Page') ||
              !!document.getElementById('go'),
            null, { timeout: 15000, polling: 100 });
          return child;
        };
        const setMarkup = (frame, html) => frame.evaluate((markup) => {
          document.body.innerHTML = markup;
        }, html);
        /* Into the top document beside the frames standing
         * there, which replacing the body would remove. */
        const appendMarkup = (html) => top.evaluate((markup) => {
          const host = document.createElement('div');
          host.innerHTML = markup;
          document.body.appendChild(host);
        }, html);
        const formPost = (action, target, rel) =>
          '<form method="post" action="' + action + '"' +
          (target ? ' target="' + target + '"' : '') +
          (rel ? ' rel="' + rel + '"' : '') +
          '><button id="go">x</button></form>';

        /* A third-party frame (B inside A) submitting to the
         * named sibling standing beside it, then to itself:
         * only the SameSite=None set crosses, and the Origin
         * and Referer are the initiating B document's, never
         * the victim frame's. */
        await embed({ src: originB + '/p3', name: 'victim53' });
        let inner = await embed({ src: originB + '/p2' });
        await setMarkup(inner, formPost(
          originB + '/compat-headers?case=t53-tp-named', 'victim53'));
        await inner.click('#go');
        let seen = await hit('t53-tp-named');
        assert.ok(seen, 'the named submission reached the fixture');
        expectCookies(seen, 'b', ['c-none'], noneOnly);
        assert.equal(seen.origin, originB, 'named Origin is B');
        assert.equal(seen.referer, originB + '/p2',
          'named Referer is the initiator, not the victim');
        assert.equal(seen.secFetchSite, 'same-origin');
        assert.equal(seen.secFetchDest, 'iframe');

        await setMarkup(inner, formPost(
          originB + '/compat-headers?case=t53-tp-self', '_self'));
        await inner.click('#go');
        seen = await hit('t53-tp-self');
        assert.ok(seen, 'the self submission reached the fixture');
        expectCookies(seen, 'b', ['c-none'], noneOnly);
        assert.equal(seen.origin, originB, 'self Origin is B');
        assert.equal(seen.referer, originB + '/p2',
          'self Referer is the initiating document');
        assert.equal(seen.secFetchDest, 'iframe',
          'a subframe self POST stands an iframe destination');

        /* The same frame submitting to _parent is a top-level
         * navigation its own site started: the full set, with
         * B's Origin and Referer, not the A document it
         * replaces. */
        await reloadTop();
        inner = await embed({ src: originB + '/p2' });
        await setMarkup(inner, formPost(
          originB + '/compat-headers?case=t53-tp-parent', '_parent'));
        await inner.click('#go');
        seen = await hit('t53-tp-parent');
        assert.ok(seen, 'the parent submission reached the fixture');
        expectCookies(seen, 'b',
          ['c-default', 'c-lax', 'c-strict', 'c-none'], []);
        assert.equal(seen.origin, originB, 'parent Origin is B');
        assert.equal(seen.referer, originB + '/p2',
          'parent Referer is the initiator, not the replaced top');
        assert.equal(seen.secFetchDest, 'document');

        /* A top A document submitting into the named B frame:
         * the subframe set, A's Origin, and the origin-only
         * Referer a cross-origin navigation carries. A
         * noreferrer form naming that standing frame
         * navigates it as it stands, Referer included; into
         * the new tab it creates, the Origin stands "null"
         * and no Referer is sent. */
        await reloadTop();
        await embed({ src: originB + '/p3', name: 'victim53' });
        await appendMarkup(formPost(
          originB + '/compat-headers?case=t53-top-named', 'victim53'));
        await top.click('#go');
        seen = await hit('t53-top-named');
        assert.ok(seen, 'the top named submission reached the fixture');
        expectCookies(seen, 'b', ['c-none'], noneOnly);
        assert.equal(seen.origin, originA, 'top named Origin is A');
        assert.equal(seen.referer, originA + '/',
          'top named Referer is A, not the victim B document');
        assert.equal(seen.secFetchSite, 'cross-site');
        assert.equal(seen.secFetchDest, 'iframe');

        await reloadTop();
        await embed({ src: originB + '/p3', name: 'victim53' });
        await appendMarkup(formPost(
          originB + '/compat-headers?case=t53-top-nr-named',
          'victim53', 'noreferrer'));
        await top.click('#go');
        seen = await hit('t53-top-nr-named');
        assert.ok(seen, 'the noreferrer named submission arrived');
        expectCookies(seen, 'b', ['c-none'], noneOnly);
        assert.equal(seen.origin, originA);
        assert.equal(seen.referer, originA + '/',
          'a noreferrer form into a standing frame keeps its Referer');
        assert.equal(seen.secFetchDest, 'iframe',
          'the standing named frame is navigated, no new tab');

        await reloadTop();
        await appendMarkup(formPost(
          originB + '/compat-headers?case=t53-top-nr-blank',
          '_blank', 'noreferrer'));
        await top.click('#go');
        seen = await hit('t53-top-nr-blank');
        assert.ok(seen, 'the noreferrer blank submission arrived');
        expectCookies(seen, 'b', ['c-default', 'c-none'],
          ['c-lax', 'c-strict']);
        assert.equal(seen.origin, 'null',
          'a noreferrer form into a new tab sends Origin null');
        assert.equal(seen.referer, null);
        assert.equal(seen.secFetchSite, 'cross-site');
        assert.equal(seen.secFetchDest, 'document');

        /* A sandbox-opaque frame: a named sibling is a new
         * top-level context (the cross-site top-level set, an
         * Origin of "null"), its self submission the subframe
         * set, and with allow-top-navigation its _parent
         * submission the top-level set again. */
        await reloadTop();
        await embed({ src: originA + '/p3', name: 'victim53' });
        inner = await embed({
          src: originA + '/p2',
          sandbox: 'allow-scripts allow-forms allow-popups',
        });
        await setMarkup(inner, formPost(
          originA + '/compat-headers?case=t53-sb-named', 'victim53'));
        await inner.click('#go');
        seen = await hit('t53-sb-named');
        assert.ok(seen, 'the sandbox named submission arrived');
        expectCookies(seen, 'a', ['c-default', 'c-none'],
          ['c-lax', 'c-strict']);
        assert.equal(seen.origin, 'null');
        assert.equal(seen.referer, null);
        assert.equal(seen.secFetchSite, 'cross-site');
        assert.equal(seen.secFetchDest, 'document',
          'a sandboxed named target is a new context, not the sibling');

        await reloadTop();
        inner = await embed({
          src: originA + '/p2',
          sandbox: 'allow-scripts allow-forms allow-popups',
        });
        await setMarkup(inner, formPost(
          originA + '/compat-headers?case=t53-sb-self', '_self'));
        await inner.click('#go');
        seen = await hit('t53-sb-self');
        assert.ok(seen, 'the sandbox self submission arrived');
        expectCookies(seen, 'a', ['c-none'], noneOnly);
        assert.equal(seen.origin, 'null');
        assert.equal(seen.referer, null);
        assert.equal(seen.secFetchDest, 'iframe');

        await reloadTop();
        inner = await embed({
          src: originA + '/p2',
          sandbox: 'allow-scripts allow-forms allow-popups ' +
            'allow-top-navigation',
        });
        await setMarkup(inner, formPost(
          originA + '/compat-headers?case=t53-sb-parent', '_parent'));
        await inner.click('#go');
        seen = await hit('t53-sb-parent');
        assert.ok(seen, 'the sandbox parent submission arrived');
        expectCookies(seen, 'a', ['c-default', 'c-none'],
          ['c-lax', 'c-strict']);
        assert.equal(seen.origin, 'null');
        assert.equal(seen.referer, null);
        assert.equal(seen.secFetchDest, 'document');

        /* A srcdoc document stands on its embedder: its self
         * submission to B carries the subframe set with A's
         * Origin and Referer, and its _blank link the
         * top-level Lax set. */
        await reloadTop();
        inner = await embed({
          srcdoc: '<title>Page srcdoc</title>' + formPost(
            originB + '/compat-headers?case=t53-srcdoc-self', '_self'),
        });
        await inner.click('#go');
        seen = await hit('t53-srcdoc-self');
        assert.ok(seen, 'the srcdoc self submission arrived');
        expectCookies(seen, 'b', ['c-none'], noneOnly);
        assert.equal(seen.origin, originA,
          'srcdoc Origin is the embedder');
        assert.equal(seen.referer, originA + '/',
          'srcdoc Referer is the embedder');
        assert.equal(seen.secFetchDest, 'iframe');

        await reloadTop();
        inner = await embed({
          srcdoc: '<title>Page srcdoc</title>' +
            '<a id="go" target="_blank" href="' + originB +
            '/compat-headers?case=t53-srcdoc-blank">x</a>',
        });
        await inner.click('#go');
        seen = await hit('t53-srcdoc-blank');
        assert.ok(seen, 'the srcdoc blank link arrived');
        expectCookies(seen, 'b', ['c-default', 'c-lax', 'c-none'],
          ['c-strict']);
        assert.equal(seen.referer, originA + '/',
          'srcdoc blank Referer is the embedder');
        assert.equal(seen.secFetchSite, 'cross-site');
        assert.equal(seen.secFetchDest, 'document');
      });
    });
  });

  it('NEW-T44: credentials mode, import-map resolution and postMessage targetOrigin follow the browser', async () => {
    await withShellTest({ loadPath: '/importmap-probe' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T44', page, async () => {
        const originA = new URL(fixtureBase).origin;
        const originB = originA.replace('127.0.0.1', 'localhost');
        const realRequests = [];
        page.on('request', (req) => {
          if (req.url().startsWith(originB) ||
              req.url().includes(new URL(originB).host)) {
            realRequests.push(req.url());
          }
        });
        const frame = await activeFrame(page);

        /* Dynamic import and import.meta.resolve read the
         * page's import map: exact, prefix, scope, null and
         * unregistered bare entries. */
        await frame.waitForFunction(
          () => window.__imReady && window.__scopedReady,
          null, { timeout: 15000, polling: 100 });
        const im = await frame.evaluate(async () => {
          await window.__imReady;
          await window.__scopedReady;
          return { im: window.__im, scoped: window.__scoped };
        });
        assert.equal(im.im.resolveExact, originA + '/probe-module.js');
        assert.equal(im.im.resolvePrefix,
          originA + '/im-lib/probe-module.js');
        assert.equal(im.im.resolveRelative,
          originA + '/probe-module.js');
        assert.equal(im.im.resolveBlocked, 'ERR TypeError');
        assert.equal(im.im.resolveBare, 'ERR TypeError');
        assert.equal(im.im.importPrefix, 'module-ok');
        assert.equal(im.im.importBlocked, 'ERR TypeError');
        assert.equal(im.im.importBare, 'ERR TypeError');
        assert.equal(im.scoped.resolveScoped,
          originA + '/probe-module.js');
        assert.equal(im.scoped.resolvePrefix,
          originA + '/im-scoped-lib/probe-module.js');
        assert.equal(im.scoped.importScoped, 'module-ok');
        assert.equal(im.scoped.importPrefix, 'module-ok');

        /* Cookies follow the credentials mode on every route:
         * omit and cross-origin same-origin (anonymous,
         * withCredentials false) carry and plant none, include
         * and same-origin same-origin do, redirects included. */
        const cred = await frame.evaluate(async (B) => {
          const out = {};
          const hdr = async (url, init) => {
            const j = await (await fetch(url, init)).json();
            return {
              cookie: j.headers?.cookie || null,
              sfsa: j.headers?.['sec-fetch-storage-access'] || null,
            };
          };
          const xhr = (url, wc) => new Promise((resolve, reject) => {
            const x = new XMLHttpRequest();
            x.open('GET', url);
            x.withCredentials = wc;
            x.onload = () => {
              const j = JSON.parse(x.responseText);
              resolve({
                cookie: j.headers?.cookie || null,
                sfsa: j.headers?.['sec-fetch-storage-access'] || null,
              });
            };
            x.onerror = () => reject(new Error('xhr failed'));
            x.send();
          });
          const load = (tag, attrs) => new Promise((resolve) => {
            const el = document.createElement(tag);
            for (const [k, v] of Object.entries(attrs)) el[k] = v;
            el.onload = () => resolve('load');
            el.onerror = () => resolve('error');
            document.body.append(el);
            setTimeout(() => resolve('timeout'), 3000);
          });
          await fetch(B + '/compat-set-cookies?label=seed',
            { credentials: 'include' });
          await fetch('/compat-set-cookies?label=seedA',
            { credentials: 'include' });
          out.fetchOmitCross = await hdr(
            B + '/compat-headers?case=fetch-omit',
            { credentials: 'omit' });
          out.fetchSameOriginCross = await hdr(
            B + '/compat-headers?case=fetch-same-origin',
            { credentials: 'same-origin' });
          out.fetchIncludeCross = await hdr(
            B + '/compat-headers?case=fetch-include',
            { credentials: 'include' });
          out.fetchOmitSame = await hdr(
            '/compat-headers?case=fetch-omit-same',
            { credentials: 'omit' });
          out.fetchSameOriginSame = await hdr(
            '/compat-headers?case=fetch-same-origin-same',
            { credentials: 'same-origin' });
          out.xhrFalseCross = await xhr(
            B + '/compat-headers?case=xhr-false', false);
          out.xhrTrueCross = await xhr(
            B + '/compat-headers?case=xhr-true', true);
          out.redirOmit = await hdr(
            B + '/compat-redirect?to=' +
              encodeURIComponent('/compat-headers?case=redir-omit'),
            { credentials: 'omit' });
          out.redirInclude = await hdr(
            B + '/compat-redirect?to=' +
              encodeURIComponent('/compat-headers?case=redir-include'),
            { credentials: 'include' });
          out.redirSameOriginCross = await hdr(
            '/compat-redirect?to=' + encodeURIComponent(
              B + '/compat-headers?case=redir-cross'),
            { credentials: 'same-origin' });
          await load('img', {
            src: B + '/compat-headers?case=img-anon',
            crossOrigin: 'anonymous',
          });
          await load('img', {
            src: B + '/compat-headers?case=img-none',
          });
          await load('script', {
            src: B + '/compat-headers?case=script-anon',
            crossOrigin: 'anonymous',
          });
          await load('script', {
            src: B + '/compat-headers?case=script-none',
          });
          /* Planting: omit, withCredentials false and anonymous
           * store nothing; the seed still stands. */
          await fetch(B + '/compat-set-cookies?label=omitplant',
            { credentials: 'omit' });
          await xhr(B + '/compat-set-cookies?label=xhrplant', false)
            .catch(() => null);
          await load('img', {
            src: B + '/compat-set-cookies?label=anonplant',
            crossOrigin: 'anonymous',
          });
          out.afterPlants = await hdr(
            B + '/compat-headers?case=after-plants',
            { credentials: 'include' });
          await load('img', {
            src: B + '/compat-set-cookies?label=imgplant',
          });
          out.afterImgPlant = await hdr(
            B + '/compat-headers?case=after-img-plant',
            { credentials: 'include' });
          const state = await (await fetch(B + '/compat-state',
            { credentials: 'include' })).json();
          out.recorded = {};
          for (const h of state.headers) {
            const c = new URL(h.path, B).searchParams.get('case');
            if (c) out.recorded[c] = h;
          }
          return out;
        }, originB);
        const hasSeed = (r) => r.cookie && r.cookie.includes('c-none=seed');
        assert.equal(cred.fetchOmitCross.cookie, null, 'fetch omit');
        assert.equal(cred.fetchSameOriginCross.cookie, null,
          'fetch same-origin cross-origin');
        assert.ok(hasSeed(cred.fetchIncludeCross), 'fetch include');
        assert.equal(cred.fetchOmitSame.cookie, null,
          'fetch omit same-origin');
        assert.ok(cred.fetchSameOriginSame.cookie.includes('c-lax=seedA'),
          'fetch same-origin same-origin');
        assert.equal(cred.xhrFalseCross.cookie, null, 'xhr false');
        assert.ok(hasSeed(cred.xhrTrueCross), 'xhr true');
        assert.equal(cred.redirOmit.cookie, null, 'redirect omit');
        assert.ok(hasSeed(cred.redirInclude), 'redirect include');
        assert.equal(cred.redirSameOriginCross.cookie, null,
          'redirect same-origin to another origin');
        assert.equal(cred.recorded['img-anon'].cookie, null,
          'img anonymous');
        assert.ok(cred.recorded['img-none'].cookie.includes('c-none=seed'),
          'img without crossorigin');
        assert.equal(cred.recorded['script-anon'].cookie, null,
          'script anonymous');
        assert.ok(
          cred.recorded['script-none'].cookie.includes('c-none=seed'),
          'script without crossorigin');
        assert.ok(hasSeed(cred.afterPlants),
          'omit/xhr-false/anonymous planted nothing: ' +
            cred.afterPlants.cookie);
        assert.ok(cred.afterImgPlant.cookie.includes('c-none=imgplant'),
          'img without crossorigin planted');
        assert.equal(cred.fetchOmitCross.sfsa, null);
        assert.equal(cred.fetchSameOriginCross.sfsa, null);
        assert.equal(cred.fetchIncludeCross.sfsa, 'none');
        assert.equal(cred.recorded['img-anon'].storageAccess, null);
        assert.equal(cred.recorded['img-none'].storageAccess, 'none');

        /* The patch's own fetches - object/embed loads,
         * MediaSession artwork, a download, and the shell's
         * favicon fetch - carry the destination site's cookies
         * cross-origin, as the page's own loads of the same
         * addresses would. */
        await frame.evaluate(async (B) => {
          await fetch(B + '/compat-reset',
            { credentials: 'include' });
          const obj = document.createElement('object');
          obj.type = 'text/plain';
          obj.data = B + '/compat-headers?case=object-internal';
          document.body.append(obj);
          const emb = document.createElement('embed');
          emb.type = 'text/plain';
          emb.src = B + '/compat-headers?case=embed-internal';
          document.body.append(emb);
          navigator.mediaSession.metadata = new MediaMetadata({
            title: 'x',
            artwork: [{ src:
              B + '/compat-headers?case=artwork-internal' }],
          });
          const link = document.createElement('link');
          link.rel = 'icon';
          link.href = B + '/compat-headers?case=favicon-internal';
          document.head.append(link);
          const a = document.createElement('a');
          a.href = B + '/compat-headers?case=download-internal';
          a.download = 'x.json';
          a.textContent = 'dl';
          document.body.append(a);
          a.click();
        }, originB);
        await frame.waitForTimeout(2500);
        const internalState = await frame.evaluate(async (B) => {
          const r = await fetch(B + '/compat-state',
            { credentials: 'include' });
          return r.json();
        }, originB);
        for (const label of ['object-internal', 'embed-internal',
            'artwork-internal', 'favicon-internal',
            'download-internal']) {
          const hit = internalState.headers.find(
            (h) => h.path.includes(label));
          assert.ok(hit, label + ' was fetched');
          assert.ok(hit.cookie && hit.cookie.includes('c-none='),
            label + ' carries the site cookies: ' + hit.cookie);
        }

        /* postMessage: targetOrigin is judged against the
         * recipient's real origin, an opaque sender's origin is
         * "null", and the source identity stands. */
        /* Sent from the page's own (rewritten) script, as a site
         * sends it; evaluate code bypasses the rewrite. */
        await frame.evaluate(
          ({ A, B }) => window.__sendMsgs(A, B),
          { A: originA, B: originB });
        /* The sandboxed frame posts back from its own realm. */
        let sandFrame = null;
        for (const f of page.frames()) {
          try {
            if (f.url().includes('%24so=2') && await f.evaluate(
                () => Array.isArray(window.__msgs))) sandFrame = f;
          } catch { /* not a msg frame */ }
        }
        assert.ok(sandFrame, 'the sandboxed msg frame is there');
        await sandFrame.evaluate(
          (A) => window.__sendToParent(A), originA);
        await frame.waitForTimeout(600);
        const parentMsgs = await frame.evaluate(
          () => window.__parentMsgs);
        const parentData = parentMsgs.map((m) => m.data);
        for (const want of ['to-self-star', 'to-self-slash', 'to-self-A',
            'from-frame-star', 'from-frame-A']) {
          assert.ok(parentData.includes(want),
            want + ' delivered: ' + JSON.stringify(parentMsgs));
        }
        for (const unwanted of ['to-self-B', 'from-frame-slash']) {
          assert.ok(!parentData.includes(unwanted),
            unwanted + ' not delivered: ' + JSON.stringify(parentMsgs));
        }
        assert.equal(
          parentMsgs.find((m) => m.data === 'from-frame-star').origin,
          'null', 'a sandbox-opaque sender has origin "null"');
        assert.equal(
          parentMsgs.find((m) => m.data === 'to-self-star').origin,
          originA);
        const frameMsgs = [];
        for (const f of page.frames()) {
          try {
            const msgs = await f.evaluate(
              () => Array.isArray(window.__msgs) ? window.__msgs : null);
            if (msgs) frameMsgs.push(msgs);
          } catch { /* not a msg frame */ }
        }
        const crossMsgs = frameMsgs.find(
          (ms) => ms.some((m) => m.data === 'to-cross-star'));
        const sandMsgs = frameMsgs.find(
          (ms) => ms.some((m) => m.data === 'to-sand-star'));
        assert.deepEqual(crossMsgs.map((m) => m.data),
          ['to-cross-star', 'to-cross-B']);
        assert.ok(crossMsgs.every(
          (m) => m.origin === originA && m.sourceIsParent),
          'cross origin and source identity: ' +
            JSON.stringify(crossMsgs));
        assert.deepEqual(sandMsgs.map((m) => m.data), ['to-sand-star']);

        /* getAttribute unrewrites, so a src read back in page
         * script is the real address by design; the DOM
         * attribute itself is judged by CDP in the round probe,
         * and no request below left the app origin. */
        assert.deepEqual(realRequests, [],
          'no request went to the real cross-site address');
      });
    });
  });
});
