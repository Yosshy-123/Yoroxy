/*
 * Proxied-page behaviour coverage, part 3 of 3 (the spec is
 * split across three files so each fits the runner's
 * per-file budget):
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
 *   NEW-T56  a sandbox-opaque frame's self navigations (link,
 *            form GET and POST, meta refresh) send no Referer,
 *            no plain cookie and a cross-site fetch site, its
 *            _blank opens keep the opaque initiator headers
 *            with the top-level cookie set, a plain _blank link
 *            or form carries its Referer, Origin and fetch site
 *            (noreferrer standing the Referer down alone), a
 *            worker answers its site's origin or "null" when
 *            sandboxed, and a converted object/embed iframe's
 *            src reads back as the real address
 *   NEW-T57  form and link navigations are judged by the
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
 *   NEW-T58  setHTML / Document.parseHTML destinations, the
 *            XML DOMParser types, image-set string variables
 *            and open-shadow embed/object all stand proxied
 *            and read back real; a closed shadow embed loads
 *            nothing
 *   NEW-T59  direct assignment on a rule's declaration - the
 *            hyphen form, the -webkit-mask-box-image aliases,
 *            -webkit-border-image, offset, backdrop-filter, a
 *            whole-declaration style assignment, a descriptor
 *            value, a non-string value, and a url() carrying a
 *            trailing comment or standing truncated at the end
 *            of the value - stands proxied in the style the
 *            browser itself holds and issues no direct request
 *   NEW-T60  the same assignments on an element's own style -
 *            a non-string value under the camelCase, hyphen and
 *            alias names, a descriptor value, a changing
 *            toString - stand proxied in the style the browser
 *            itself holds and issue no direct request
 *   NEW-T44  the credentials mode the browser put on a request
 *            decides its cookies on every route (fetch, XHR,
 *            anonymous elements, redirects: omit and cross-origin
 *            same-origin carry and plant none, include does);
 *            dynamic import and import.meta.resolve resolve
 *            exact, prefix, scope, null and unregistered import-map
 *            entries; postMessage targetOrigin is judged against
 *            the recipient's real origin and a sandbox-opaque
 *            sender's origin is "null"
 *   NEW-T61  an SVG and an XHTML document, at the top and in
 *            nested frames, load their subresources, external
 *            and inline scripts and fetches through the proxy
 *            and issue no direct request, and a Link header's
 *            imagesrcset candidates preload through the proxy
 *            and read back real, its other parameters as
 *            written
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import {
  atUrl,
  clickBack,
  clickForward,
  watchDirect,
} from '../support/proxy-behaviour.mjs';
import { browserEngineName } from '../support/browser.mjs';
import { pollUntil } from '../support/stable.mjs';

describe('proxied-page behaviour', () => {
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
          /* An absolute address as a meta's whole content
           * stands proxied under any key, not only the listed
           * media keys: og:see_also and a description that is
           * one address alike. */
          const seeAlso = document.createElement('meta');
          seeAlso.setAttribute('property', 'og:see_also');
          seeAlso.setAttribute('content', fixture + '/seealso.png');
          document.head.appendChild(seeAlso);
          const desc = document.createElement('meta');
          desc.setAttribute('name', 'description');
          desc.setAttribute('content', fixture + '/desc.png');
          document.head.appendChild(desc);
          const div = document.createElement('div');
          div.setAttribute('content', fixture + '/plain-data');
          document.body.appendChild(div);
          return new Promise((resolve) => {
            setTimeout(() => resolve({
              stack: window.__stack,
              metaReadBack: meta.getAttribute('content'),
              seeAlsoReadBack: seeAlso.getAttribute('content'),
              descReadBack: desc.getAttribute('content'),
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
        assert.equal(seen.seeAlsoReadBack,
          fixtureBase + '/seealso.png',
          'an unlisted meta key reads its own value back');
        assert.equal(seen.descReadBack,
          fixtureBase + '/desc.png',
          'a description that is one address reads back');
        /* The document as the browser holds it, shadow trees
         * included: the meta and usemap addresses stand proxied,
         * no plain protocol-relative address among them. */
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable');
        const { root } = await cdp.send('DOM.getDocument',
          { depth: -1, pierce: true });
        const dom = JSON.stringify(root);
        for (const plain of ['/og.png', '/shadow.png', '/map',
          '/seealso.png', '/desc.png']) {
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
        // realRequests judges the real address standing in
        // plain form in a request's text; watchDirect judges
        // the connection itself, the loopback spellings,
        // sockets and pop-ups included.
        const direct = watchDirect(page, fixtureBase);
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
         * commits, so the committed cross-site document holds its
         * own site's storage namespace, not the embedder's. */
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

        // Removing a sandboxed frame element and reinserting
        // the same element is a new browsing context with a
        // fresh opaque origin: the previous document's storage
        // does not stand for it, though the element is the same.
        const reinserted = await embed(originC + '/p2',
          'allow-scripts', 'sandbox-reinsert');
        await reinserted.evaluate(() => {
          localStorage.setItem('k1', 'before-remove');
        });
        await frameB.evaluate(() => {
          const el = document.getElementById('sandbox-reinsert');
          el.remove();
          document.body.appendChild(el);
          try { void el.contentWindow; } catch { /* the touch */ }
        });
        const reinsertedChild = frameB.childFrames().at(-1);
        await reinsertedChild.waitForFunction(
          () => document.title === 'Page 2',
          null, { timeout: 15000, polling: 100 });
        assert.equal(await reinsertedChild.evaluate(
          () => localStorage.getItem('k1')), null,
          'a reinserted sandboxed frame holds fresh opaque storage');
        await drop('sandbox-reinsert');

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
            // No transient activation may stand: the clicks
            // above left a gesture unclaimed (a link or form
            // plan does not claim one), and a script open
            // inside the activation window is a browser's
            // allowed pop-up, not a blocked one. The patch
            // reads activation through the captured native
            // getter, so stubbing isActive cannot stand in
            // for its lapse, and an evaluate itself runs
            // with a user gesture that renews the window:
            // the open is armed on a timer past the lapse
            // instead, and fires with no gesture standing.
            await src.evaluate(() => {
              setTimeout(() => window.open('/p2', '_blank'), 6000);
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
        const faviconState = await pollUntil(
          () => dupFrame.evaluate(async (C) => {
            const r = await fetch(C + '/compat-state',
              { credentials: 'include' });
            return r.json();
          }, originC),
          (state) => state.headers.some(
            (h) => h.path.includes('favicon-restricted')),
          { message: 'the restricted favicon was fetched' });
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
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
      });
    });
  });

  it('NEW-T56: sandbox-opaque and _blank navigation headers follow the browser', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T56', page, async () => {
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
         * and carry the same mark. */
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


  it('NEW-T57: form navigation cookies and headers are judged by the initiator', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T57', page, async () => {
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
        await atUrl(page, originB + '/compat-set-cookies?label=b');
        await typeAddress(page, originA + '/compat-set-cookies?label=a');
        await atUrl(page, originA + '/compat-set-cookies?label=a');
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
        // realRequests judges the real address standing in
        // plain form in a request's text; watchDirect judges
        // the connection itself, the loopback spellings,
        // sockets and pop-ups included.
        const direct = watchDirect(page, fixtureBase);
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
        const internalState = await pollUntil(
          () => frame.evaluate(async (B) => {
            const r = await fetch(B + '/compat-state',
              { credentials: 'include' });
            return r.json();
          }, originB),
          (state) => ['object-internal', 'embed-internal',
            'artwork-internal', 'favicon-internal',
            'download-internal'].every((label) =>
            state.headers.some((h) => h.path.includes(label))),
          { message: 'the internal loads were fetched' });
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
        const parentMsgs = await pollUntil(
          () => frame.evaluate(() => window.__parentMsgs),
          (msgs) => ['to-self-star', 'to-self-slash', 'to-self-A',
            'from-frame-star', 'from-frame-A'].every((want) =>
            msgs.some((m) => m.data === want)),
          { message: 'the postMessages were delivered' });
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
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
      });
    });
  });
  it('NEW-T58: setHTML, XML DOMParser, image-set string variables and open-shadow embed/object stay proxied', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T58', page, async () => {
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        await typeAddress(page, fixtureBase + '/p2');
        await atUrl(page, fixtureBase + '/p2');
        const frame = await activeFrame(page);
        const proxiedCount = () =>
          requests.filter((u) => u.includes('/sj/')).length;
        const before = proxiedCount();
        const out = await frame.evaluate(async (origin) => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const r = {};
          const mk = () => {
            const d = document.createElement('div');
            document.body.appendChild(d);
            return d;
          };
          // Sanitizer API: the default sanitizer keeps a link,
          // a custom one an image and a stylesheet link; the
          // destinations stand proxied and read back real.
          const def = mk();
          def.setHTML(`<a href="${origin}/p2?kw=t58-def">t</a>`);
          r.defHref = def.querySelector('a').getAttribute('href');
          const custom = mk();
          custom.setHTML(
            `<img src="${origin}/icon.png?kw=t58-custom">` +
            `<link rel="stylesheet" href="${origin}/p2?kw=t58-link">`,
            { sanitizer: new Sanitizer({
              elements: ['img', 'link'],
              attributes: ['src', 'href', 'rel'],
            }) });
          r.customImg = custom.querySelector('img').getAttribute('src');
          const shadowHost = mk();
          const shadow = shadowHost.attachShadow({ mode: 'open' });
          shadow.setHTML(`<a href="${origin}/p2?kw=t58-shadow">t</a>`);
          r.shadowHref = shadow.querySelector('a').getAttribute('href');
          const parsed = Document.parseHTML(
            `<a href="${origin}/p2?kw=t58-parse">t</a>`);
          r.parseHref = parsed.querySelector('a').getAttribute('href');
          const parsedUnsafe = Document.parseHTMLUnsafe(
            `<img src="${origin}/icon.png?kw=t58-parse-unsafe">`);
          mk().appendChild(parsedUnsafe.querySelector('img'));
          // DOMParser XML types: no parsererror, a relative
          // destination reads back as written and loads proxied
          // once inserted, a base element's href is the base a
          // relative style address resolves against.
          const dp = new DOMParser();
          r.xml = {};
          for (const type of ['application/xhtml+xml', 'text/xml',
            'application/xml', 'image/svg+xml']) {
            const doc = dp.parseFromString(
              `<html xmlns="http://www.w3.org/1999/xhtml"><body>` +
              `<a href="${origin}/p2?kw=t58-xml">t</a>` +
              `<img src="icon.png?kw=t58-xml-rel"/>` +
              `</body></html>`, type);
            r.xml[type] = {
              error: !!doc.querySelector('parsererror'),
              href: doc.querySelector('a').getAttribute('href'),
              img: doc.querySelector('img').getAttribute('src'),
            };
            mk().appendChild(document.importNode(
              doc.querySelector('img'), true));
          }
          const based = dp.parseFromString(
            `<html xmlns="http://www.w3.org/1999/xhtml"><head>` +
            `<base href="${origin}/sub/"/></head><body>` +
            `<style>.t58z{background:url(icon.png?kw=t58-xml-style)}</style>` +
            `</body></html>`, 'application/xhtml+xml');
          const basedHolder = mk();
          const basedEl = document.createElement('div');
          basedEl.className = 't58z';
          basedHolder.appendChild(basedEl);
          basedHolder.appendChild(document.importNode(
            based.querySelector('style'), true));
          r.xmlStyleBg = getComputedStyle(basedEl).backgroundImage;
          // CSS image-set string variables: an inline, a
          // stylesheet and a fallback definition, setProperty,
          // Typed OM and @property initial values all load
          // proxied; the url() form is untouched.
          const css = (style) => {
            const d = mk();
            d.setAttribute('style', style);
            return d;
          };
          const box = 'width:10px;height:10px;';
          const inline = css(box +
            `--x:"${origin}/icon.png?kw=t58-css-inline";` +
            'background-image:image-set(var(--x) 1x)');
          const sheet = document.createElement('style');
          sheet.textContent =
            `:root{--y:"${origin}/icon.png?kw=t58-css-sheet"}` +
            `@property --t58p{syntax:"<string>";inherits:false;` +
            `initial-value:"${origin}/icon.png?kw=t58-css-prop"}` +
            '.t58sheet{background-image:image-set(var(--y) 1x)}' +
            '.t58prop{background-image:image-set(var(--t58p) 1x)}';
          document.head.appendChild(sheet);
          const sheetEl = css(box);
          sheetEl.className = 't58sheet';
          const propEl = css(box);
          propEl.className = 't58prop';
          const fallback = css(box +
            `background-image:image-set(var(--nope,` +
            `"${origin}/icon.png?kw=t58-css-fallback") 1x)`);
          const setProp = css(box + 'background-image:image-set(var(--x) 1x)');
          setProp.style.setProperty('--x',
            `"${origin}/icon.png?kw=t58-css-setprop"`);
          const typed = css(box + 'background-image:image-set(var(--x) 1x)');
          typed.attributeStyleMap.set('--x',
            `"${origin}/icon.png?kw=t58-css-typed"`);
          const urlVar = css(box +
            `--u:url("${origin}/icon.png?kw=t58-css-urlvar");` +
            'background-image:image-set(var(--u) 1x)');
          const content = css(
            `--x:"${origin}/p2?kw=t58-css-content"`);
          const contentStyle = document.createElement('style');
          contentStyle.textContent = '.t58content::after{content:var(--x)}';
          document.head.appendChild(contentStyle);
          content.className = 't58content';
          r.css = {
            inline: getComputedStyle(inline).backgroundImage,
            sheet: getComputedStyle(sheetEl).backgroundImage,
            prop: getComputedStyle(propEl).backgroundImage,
            fallback: getComputedStyle(fallback).backgroundImage,
            setProp: getComputedStyle(setProp).backgroundImage,
            typed: getComputedStyle(typed).backgroundImage,
            urlVar: getComputedStyle(urlVar).backgroundImage,
            inlineProp: inline.style.getPropertyValue('--x'),
            typedGet: String(typed.attributeStyleMap.get('--x')),
            content: getComputedStyle(content, '::after').content,
          };
          // Open shadow embed/object, late and nested, load;
          // a closed tree's embed is unreachable and loads
          // nothing.
          const shadowEmbed = (root, kw, tag = 'embed') => {
            root.innerHTML = tag === 'embed'
              ? `<embed src="${origin}/p2?kw=${kw}" ` +
                'type="text/html" width="10" height="10">'
              : `<object data="${origin}/p2?kw=${kw}" ` +
                'type="text/html" width="10" height="10"></object>';
          };
          const openRoot = mk().attachShadow({ mode: 'open' });
          shadowEmbed(openRoot, 't58-shadow-embed');
          const objectRoot = mk().attachShadow({ mode: 'open' });
          shadowEmbed(objectRoot, 't58-shadow-object', 'object');
          const lateRoot = mk().attachShadow({ mode: 'open' });
          const nestOuter = mk().attachShadow({ mode: 'open' });
          nestOuter.innerHTML = '<div id="t58-inner"></div>';
          const nestInner = nestOuter.querySelector('#t58-inner')
            .attachShadow({ mode: 'open' });
          shadowEmbed(nestInner, 't58-shadow-nested');
          await wait(300);
          shadowEmbed(lateRoot, 't58-shadow-late');
          const settled = async (root) => {
            for (let i = 0; i < 50; i++) {
              const el = root.firstElementChild;
              if (el && (el.tagName === 'IFRAME' ||
                (el.getAttribute('src') || '').startsWith('blob:') ||
                (el.getAttribute('data') || '').startsWith('blob:'))) {
                return el.tagName + ':loaded';
              }
              await wait(100);
            }
            return root.firstElementChild?.tagName;
          };
          r.shadowLoads = [
            await settled(openRoot),
            await settled(objectRoot),
            await settled(lateRoot),
            await settled(nestInner),
          ];
          await wait(500);
          return r;
        }, fixtureBase);
        assert.equal(out.defHref, fixtureBase + '/p2?kw=t58-def');
        assert.equal(out.customImg,
          fixtureBase + '/icon.png?kw=t58-custom');
        assert.equal(out.shadowHref, fixtureBase + '/p2?kw=t58-shadow');
        assert.equal(out.parseHref, fixtureBase + '/p2?kw=t58-parse');
        for (const [type, v] of Object.entries(out.xml)) {
          assert.equal(v.error, false, `${type} parses without error`);
          assert.equal(v.href, fixtureBase + '/p2?kw=t58-xml', type);
          assert.equal(v.img, 'icon.png?kw=t58-xml-rel', type);
        }
        assert.equal(out.xmlStyleBg,
          `url("${fixtureBase}/sub/icon.png?kw=t58-xml-style")`);
        for (const key of ['inline', 'sheet', 'prop', 'fallback',
          'setProp', 'typed', 'urlVar']) {
          assert.ok(out.css[key].includes(fixtureBase + '/icon.png?kw=t58-css-'),
            `${key} computed background names the real image: ${out.css[key]}`);
        }
        assert.equal(out.css.inlineProp,
          `"${fixtureBase}/icon.png?kw=t58-css-inline"`);
        assert.equal(out.css.typedGet,
          `"${fixtureBase}/icon.png?kw=t58-css-typed"`);
        // The price of the definition-side rewrite: the same
        // variable shown as text shows the proxied form.
        assert.ok(!out.css.content.includes(fixtureBase),
          `content shows the proxied form: ${out.css.content}`);
        assert.ok(out.shadowLoads.every((t) => t.endsWith(':loaded')),
          `open shadow embed/object stand loaded: ${out.shadowLoads}`);
        // Not vacuous, and nothing went direct: the custom
        // sanitizer image and link, the parseHTMLUnsafe image, the
        // four XML images, the XML style, the seven CSS images
        // and the four shadow embeds all issued proxied requests.
        assert.ok(proxiedCount() >= before + 19,
          `proxied requests issued: ${proxiedCount() - before}`);
        assert.deepEqual(
          requests.filter((u) => u.startsWith(fixtureBase)), [],
          'no request went to the real address');
        // A script-made closed tree is recorded and planned
        // like an open one: its embed loads, and the load goes
        // through the proxy, never direct. Wait for the
        // proxied count to settle first, so a late request
        // from the checks above is not read as the closed
        // embed loading.
        let settledCount = proxiedCount();
        for (let stable = 0; stable < 3;) {
          await page.waitForTimeout(150);
          const now = proxiedCount();
          stable = now === settledCount ? stable + 1 : 0;
          settledCount = now;
        }
        await frame.evaluate(async (origin) => {
          const host = document.createElement('div');
          document.body.appendChild(host);
          const closed = host.attachShadow({ mode: 'closed' });
          closed.innerHTML =
            `<embed src="${origin}/p2?kw=t58-shadow-closed" ` +
            'type="text/html" width="10" height="10">';
          await new Promise((r) => setTimeout(r, 700));
        }, fixtureBase);
        assert.ok(proxiedCount() > settledCount,
          'a closed shadow embed loads through the proxy');
        assert.deepEqual(
          requests.filter((u) => u.startsWith(fixtureBase)), [],
          'no request went to the real address');
      });
    });
  });

  it('NEW-T59: rule declaration assignments stand proxied in the browser-held style', async () => {
    await withShellTest({}, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T59', page, async () => {
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        await typeAddress(page, fixtureBase + '/p2');
        await atUrl(page, fixtureBase + '/p2');
        const frame = await activeFrame(page);
        const proxiedCount = () =>
          requests.filter((u) => u.includes('/sj/')).length;
        const before = proxiedCount();
        /* The computed property each case is judged by in the
         * browser-held style (CDP, Chromium only, as in
         * NEW-T13: the page realm reads its own real address
         * back either way, so a page-visible readback cannot
         * judge this). */
        const computedProps = {
          hyphen: 'background-image',
          'maskbox-source': '-webkit-mask-box-image-source',
          maskbox: '-webkit-mask-box-image-source',
          'maskbox-cap': '-webkit-mask-box-image-source',
          'webkit-border': '-webkit-border-image',
          'webkit-border-hyphen': '-webkit-border-image',
          'webkit-clip': 'clip-path',
          'webkit-filter': 'filter',
          'webkit-shape': 'shape-outside',
          offset: 'offset-path',
          backdrop: 'backdrop-filter',
          'backdrop-hyphen': 'backdrop-filter',
          'rule-string': 'background-image',
          define: 'background-image',
          object: 'background-image',
          comment: 'background-image',
          trunc: 'background-image',
        };
        const out = await frame.evaluate(async (origin) => {
          const url = (kw) =>
            `url("${origin}/icon.png?kw=t59-${kw}")`;
          const cases = [
            ['hyphen', (rule) => {
              rule.style['background-image'] = url('hyphen');
            }],
            ['maskbox-source', (rule) => {
              rule.style.webkitMaskBoxImageSource =
                url('maskbox-source');
            }],
            ['maskbox', (rule) => {
              rule.style['-webkit-mask-box-image'] =
                url('maskbox') + ' 10 fill';
            }],
            ['maskbox-cap', (rule) => {
              rule.style.WebkitMaskBoxImage =
                url('maskbox-cap') + ' 10 fill';
            }],
            ['webkit-border', (rule) => {
              rule.style.webkitBorderImage =
                url('webkit-border') + ' 10 fill';
            }],
            ['webkit-border-hyphen', (rule) => {
              rule.style['-webkit-border-image'] =
                url('webkit-border-hyphen') + ' 10 fill';
            }],
            ['webkit-clip', (rule) => {
              rule.style.webkitClipPath = url('webkit-clip');
            }],
            ['webkit-filter', (rule) => {
              rule.style.webkitFilter = url('webkit-filter');
            }],
            ['webkit-shape', (rule) => {
              rule.style.webkitShapeOutside = url('webkit-shape');
            }],
            ['offset', (rule) => {
              rule.style.offset = url('offset') + ' 10px';
            }],
            ['backdrop', (rule) => {
              rule.style.backdropFilter = url('backdrop');
            }],
            ['backdrop-hyphen', (rule) => {
              rule.style['backdrop-filter'] =
                url('backdrop-hyphen');
            }],
            ['rule-string', (rule) => {
              rule.style = 'background-image:' + url('rule-string') +
                ';width:10px;height:10px';
            }],
            ['define', (rule) => {
              Object.defineProperty(rule.style, 'background-image', {
                value: url('define'),
                configurable: true,
                writable: true,
              });
            }],
            ['object', (rule) => {
              rule.style['background-image'] = {
                toString: () => url('object'),
              };
            }],
            ['comment', (rule) => {
              rule.style.backgroundImage =
                `url("${origin}/icon.png?kw=t59-comment"/*c*/)`;
            }],
            ['trunc', (rule) => {
              rule.style.backgroundImage =
                `url("${origin}/icon.png?kw=t59-trunc"/*c`;
            }],
          ];
          const readbacks = {};
          for (const [id, assign] of cases) {
            const sheet = document.createElement('style');
            sheet.textContent = `.t59-${id}{color:red;` +
              'width:10px;height:10px;float:left}';
            document.head.appendChild(sheet);
            const el = document.createElement('div');
            el.id = 't59-' + id;
            el.className = 't59-' + id;
            document.body.appendChild(el);
            assign(sheet.sheet.cssRules[0]);
            readbacks[id] = sheet.sheet.cssRules[0].style.cssText;
          }
          /* A @font-face src and a keyframe declaration take
           * the same assignment. */
          const fontSheet = document.createElement('style');
          fontSheet.textContent =
            '@font-face{font-family:T59Font;src:url(/none.woff)}' +
            '@keyframes t59k{from{opacity:0}}';
          document.head.appendChild(fontSheet);
          /* Firefox refuses a descriptor assignment on a
           * @font-face declaration natively; Chromium stores
           * it. Either way no real address is loaded. */
          let fontSrc;
          try {
            fontSheet.sheet.cssRules[0].style.src = url('font');
            fontSrc = fontSheet.sheet.cssRules[0].style.src;
          } catch (err) {
            fontSrc = 'throws:' + err.name;
          }
          const keyRule =
            fontSheet.sheet.cssRules[1].cssRules[0];
          keyRule.style['background-image'] = url('keyframe');
          const fontEl = document.createElement('div');
          fontEl.style.fontFamily = 'T59Font';
          fontEl.style.animation = 't59k 1s';
          fontEl.textContent = 'x';
          document.body.appendChild(fontEl);
          await document.fonts.load('10px T59Font')
            .catch(() => {});
          /* The declaration object itself stands as a browser
           * hands it back: one object per rule, its parent
           * rule, its methods, an expando of the page's own. */
          const compatSheet = document.createElement('style');
          compatSheet.textContent = '.t59-compat{color:red}';
          document.head.appendChild(compatSheet);
          const compatRule = compatSheet.sheet.cssRules[0];
          const decl = compatRule.style;
          const expando = { x: 1 };
          decl.t59Expando = expando;
          decl.t59Text = 'url("https://example.com/expando.png")';
          decl.setProperty('background-image', url('compat'));
          let symbolThrows = false;
          try {
            decl.backgroundImage = Symbol('x');
          } catch { symbolThrows = true; }
          const compat = {
            same: decl === compatRule.style,
            instanceofDecl: decl instanceof CSSStyleDeclaration,
            parentRule: decl.parentRule === compatRule,
            expandoSame: decl.t59Expando === expando,
            expandoText: decl.t59Text,
            setPropRead: decl.getPropertyValue('background-image'),
            length: decl.length,
            symbolThrows,
          };
          decl.backgroundImage = null;
          compat.nullClears = decl.backgroundImage === '';
          await new Promise((r) => setTimeout(r, 800));
          return {
            ids: cases.map(([id]) => id),
            readbacks,
            fontSrc,
            keyframeBg: keyRule.style.backgroundImage,
            compat,
          };
        }, fixtureBase);
        assert.deepEqual(out.ids, Object.keys(computedProps));
        // The page reads its own addresses back in real form;
        // the comment and truncated forms name the address
        // itself, not a garbage resolution of the whole body.
        for (const id of ['hyphen', 'comment', 'trunc']) {
          assert.ok(out.readbacks[id].includes(
              `url("${fixtureBase}/icon.png?kw=t59-${id}")`) &&
              !out.readbacks[id].includes('%22'),
            `${id} reads back as written: ${out.readbacks[id]}`);
        }
        assert.ok(out.fontSrc.includes('kw=t59-font') ||
            out.fontSrc === 'throws:NotSupportedError',
          'font-face src reads back or refuses natively: ' +
            out.fontSrc);
        assert.ok(out.keyframeBg.includes('kw=t59-keyframe'),
          'keyframe background reads back: ' + out.keyframeBg);
        assert.deepEqual(out.compat, {
          same: true,
          instanceofDecl: true,
          parentRule: true,
          expandoSame: true,
          expandoText: 'url("https://example.com/expando.png")',
          setPropRead:
            `url("${fixtureBase}/icon.png?kw=t59-compat")`,
          length: 2,
          symbolThrows: true,
          nullClears: true,
        });
        if (browserEngineName() === 'chromium') {
          const cdp = await context.newCDPSession(page);
          try {
            await cdp.send('DOM.enable');
            await cdp.send('CSS.enable');
            const { root } = await cdp.send('DOM.getDocument',
              { depth: -1, pierce: true });
            const nodes = [];
            const walk = (node) => {
              nodes.push(node);
              for (const child of node.children || []) walk(child);
              if (node.contentDocument) walk(node.contentDocument);
              for (const shadow of node.shadowRoots || []) {
                walk(shadow);
              }
            };
            walk(root);
            const attrsOf = (node) => {
              const attrs = {};
              const list = node.attributes || [];
              for (let i = 0; i < list.length; i += 2) {
                attrs[list[i]] = list[i + 1];
              }
              return attrs;
            };
            for (const [id, prop] of
                Object.entries(computedProps)) {
              const el = nodes.find(
                (n) => attrsOf(n).id === 't59-' + id);
              assert.ok(el, id + ' element stands in the document');
              const computed = await cdp.send(
                'CSS.getComputedStyleForNode',
                { nodeId: el.nodeId });
              const held = computed.computedStyle
                .find((p) => p.name === prop)?.value || '';
              assert.ok(held.includes('/sj/') &&
                  !held.includes(fixtureBase),
                `${id} browser-held ${prop} stands proxied: ${held}`);
              const matched = await cdp.send(
                'CSS.getMatchedStylesForNode',
                { nodeId: el.nodeId });
              const rule = matched.matchedCSSRules
                .map((m) => m.rule)
                .find((r) => r.selectorList?.text === '.t59-' + id);
              assert.ok(rule, id + ' rule stands matched');
              const raw = JSON.stringify(rule.style);
              assert.ok(raw.includes('/sj/') &&
                  !raw.includes(fixtureBase),
                `${id} browser-held rule style stands proxied: ${raw}`);
            }
          } finally {
            await cdp.detach().catch(() => {});
          }
        }
        // Not vacuous, and nothing went direct.
        assert.ok(proxiedCount() >= before + 5,
          `proxied requests issued: ${proxiedCount() - before}`);
        assert.deepEqual(
          requests.filter((u) => u.startsWith(fixtureBase)), [],
          'no request went to the real address');
      });
    });
  });

  it('NEW-T60: non-string and descriptor assignments on an element style stand proxied in the browser-held style', async () => {
    await withShellTest({}, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T60', page, async () => {
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        await typeAddress(page, fixtureBase + '/p2');
        await atUrl(page, fixtureBase + '/p2');
        const frame = await activeFrame(page);
        const proxiedCount = () =>
          requests.filter((u) => u.includes('/sj/')).length;
        const before = proxiedCount();
        /* The computed property each case is judged by in the
         * browser-held style (CDP, Chromium only, as in
         * NEW-T59: the page realm reads its own real address
         * back either way, so a page-visible readback cannot
         * judge this). The shadow cases stand apart below:
         * a descriptor under a camelCase or cssText name
         * shadows the declaration in Chromium and loads
         * nothing, and a value whose string form changes
         * between the judging and the storing stands as the
         * judged form, so none of them names a proxied
         * address in the browser-held style; what is judged
         * there is that no real address stands in it. */
        const computedProps = {
          'object-camel': 'background-image',
          'object-hyphen': 'background-image',
          'alias-object': '-webkit-mask-box-image-source',
          'alias-hyphen-object': '-webkit-mask-box-image-source',
          'backdrop-object': 'backdrop-filter',
          'backdrop-hyphen-object': 'backdrop-filter',
          'offset-object': 'offset-path',
          'array-hyphen': 'background-image',
          'primitive-hyphen': 'background-image',
          'define-hyphen': 'background-image',
          'define-object': 'background-image',
          'define-alias': '-webkit-mask-box-image-source',
          'define-properties': 'background-image',
          'reflect-define': 'background-image',
          'reflect-set-object': 'background-image',
          'cssText-object': 'background-image',
          'style-object': 'background-image',
          'setProperty-object': 'background-image',
          'custom-setProperty-object': 'background-image',
        };
        const shadowIds = [
          'changing-object', 'changing-define', 'define-camel',
          'define-cssText', 'define-cssText-object',
        ];
        const out = await frame.evaluate(async (origin) => {
          const url = (kw) =>
            `url("${origin}/icon.png?kw=t60-${kw}")`;
          const obj = (kw) => ({ toString: () => url(kw) });
          const changing = (kw) => {
            let asked = false;
            return {
              toString: () => {
                if (asked) return url(kw);
                asked = true;
                return 'none';
              },
            };
          };
          const whole = (kw) => ({
            toString: () => 'background-image:' + url(kw) +
              ';width:10px;height:10px',
          });
          const cases = [
            ['object-camel', (el) => {
              el.style.backgroundImage = obj('object-camel');
            }],
            ['object-hyphen', (el) => {
              el.style['background-image'] = obj('object-hyphen');
            }],
            ['alias-object', (el) => {
              el.style.webkitMaskBoxImageSource =
                obj('alias-object');
            }],
            ['alias-hyphen-object', (el) => {
              el.style['-webkit-mask-box-image'] = {
                toString: () =>
                  url('alias-hyphen-object') + ' 10 fill',
              };
            }],
            ['backdrop-object', (el) => {
              el.style.backdropFilter = obj('backdrop-object');
            }],
            ['backdrop-hyphen-object', (el) => {
              el.style['backdrop-filter'] =
                obj('backdrop-hyphen-object');
            }],
            ['offset-object', (el) => {
              el.style.offset = {
                toString: () => url('offset-object') + ' 10px',
              };
            }],
            ['array-hyphen', (el) => {
              el.style['background-image'] = [url('array-hyphen')];
            }],
            ['primitive-hyphen', (el) => {
              el.style['background-image'] = {
                [Symbol.toPrimitive]: () => url('primitive-hyphen'),
              };
            }],
            ['define-hyphen', (el) => {
              Object.defineProperty(el.style, 'background-image', {
                value: url('define-hyphen'),
                configurable: true,
                writable: true,
              });
            }],
            ['define-object', (el) => {
              Object.defineProperty(el.style, 'background-image', {
                value: obj('define-object'),
                configurable: true,
                writable: true,
              });
            }],
            ['define-alias', (el) => {
              Object.defineProperty(
                el.style, '-webkit-mask-box-image', {
                  value: url('define-alias') + ' 10 fill',
                  configurable: true,
                  writable: true,
                });
            }],
            ['define-properties', (el) => {
              Object.defineProperties(el.style, {
                'background-image': {
                  value: url('define-properties'),
                  configurable: true,
                  writable: true,
                },
              });
            }],
            ['reflect-define', (el) => {
              Reflect.defineProperty(el.style, 'background-image', {
                value: url('reflect-define'),
                configurable: true,
                writable: true,
              });
            }],
            ['reflect-set-object', (el) => {
              Reflect.set(el.style, 'background-image',
                obj('reflect-set-object'));
            }],
            ['cssText-object', (el) => {
              el.style.cssText = whole('cssText-object');
            }],
            ['style-object', (el) => {
              el.style = whole('style-object');
            }],
            ['setProperty-object', (el) => {
              el.style.setProperty('background-image',
                obj('setProperty-object'));
            }],
            ['custom-setProperty-object', (el) => {
              el.style.setProperty('--x', {
                toString: () =>
                  `"${origin}/icon.png?kw=t60-custom-setProperty-object"`,
              });
              el.style.backgroundImage = 'image-set(var(--x) 1x)';
            }],
            ['changing-object', (el) => {
              el.style['background-image'] =
                changing('changing-object');
            }],
            ['changing-define', (el) => {
              Object.defineProperty(el.style, 'background-image', {
                value: changing('changing-define'),
                configurable: true,
                writable: true,
              });
            }],
            ['define-camel', (el) => {
              Object.defineProperty(el.style, 'backgroundImage', {
                value: url('define-camel'),
                configurable: true,
                writable: true,
              });
            }],
            ['define-cssText', (el) => {
              Object.defineProperty(el.style, 'cssText', {
                value: 'background-image:' + url('define-cssText') +
                  ';width:10px;height:10px',
                configurable: true,
                writable: true,
              });
            }],
            ['define-cssText-object', (el) => {
              Object.defineProperty(el.style, 'cssText', {
                value: whole('define-cssText-object'),
                configurable: true,
                writable: true,
              });
            }],
          ];
          const readbacks = {};
          for (const [id, assign] of cases) {
            const el = document.createElement('div');
            el.id = 't60-' + id;
            el.style.width = '10px';
            el.style.height = '10px';
            el.style.float = 'left';
            document.body.appendChild(el);
            assign(el);
            readbacks[id] = el.style.cssText;
          }
          /* The declaration object itself stands as a browser
           * hands it back: one object per element, its
           * methods, an expando of the page's own. */
          const compatEl = document.createElement('div');
          document.body.appendChild(compatEl);
          const decl = compatEl.style;
          const expando = { x: 1 };
          decl.t60Expando = expando;
          decl.t60Text = 'url("https://example.com/expando.png")';
          decl.setProperty('background-image', url('compat'));
          decl.setProperty('color', 'red');
          let symbolThrows = false;
          try {
            decl.backgroundImage = Symbol('x');
          } catch { symbolThrows = true; }
          const compat = {
            same: decl === compatEl.style,
            instanceofDecl: decl instanceof CSSStyleDeclaration,
            parentRule: decl.parentRule,
            expandoSame: decl.t60Expando === expando,
            expandoText: decl.t60Text,
            setPropRead: decl.getPropertyValue('background-image'),
            length: decl.length,
            symbolThrows,
          };
          decl.backgroundImage = null;
          compat.nullClears = decl.backgroundImage === '';
          await new Promise((r) => setTimeout(r, 800));
          return {
            ids: cases.map(([id]) => id),
            readbacks,
            compat,
          };
        }, fixtureBase);
        assert.deepEqual(out.ids,
          [...Object.keys(computedProps), ...shadowIds]);
        // The page reads its own addresses back in real form.
        for (const id of ['object-hyphen', 'define-hyphen',
          'define-object']) {
          assert.ok(out.readbacks[id].includes(
              `url("${fixtureBase}/icon.png?kw=t60-${id}")`),
            `${id} reads back as written: ${out.readbacks[id]}`);
        }
        assert.deepEqual(out.compat, {
          same: true,
          instanceofDecl: true,
          parentRule: null,
          expandoSame: true,
          expandoText: 'url("https://example.com/expando.png")',
          setPropRead:
            `url("${fixtureBase}/icon.png?kw=t60-compat")`,
          length: 2,
          symbolThrows: true,
          nullClears: true,
        });
        if (browserEngineName() === 'chromium') {
          const cdp = await context.newCDPSession(page);
          try {
            await cdp.send('DOM.enable');
            await cdp.send('CSS.enable');
            const { root } = await cdp.send('DOM.getDocument',
              { depth: -1, pierce: true });
            const nodes = [];
            const walk = (node) => {
              nodes.push(node);
              for (const child of node.children || []) walk(child);
              if (node.contentDocument) walk(node.contentDocument);
              for (const shadow of node.shadowRoots || []) {
                walk(shadow);
              }
            };
            walk(root);
            const attrsOf = (node) => {
              const attrs = {};
              const list = node.attributes || [];
              for (let i = 0; i < list.length; i += 2) {
                attrs[list[i]] = list[i + 1];
              }
              return attrs;
            };
            const heldOf = async (id, prop) => {
              const el = nodes.find(
                (n) => attrsOf(n).id === 't60-' + id);
              assert.ok(el, id + ' element stands in the document');
              const computed = await cdp.send(
                'CSS.getComputedStyleForNode',
                { nodeId: el.nodeId });
              const held = computed.computedStyle
                .find((p) => p.name === prop)?.value || '';
              const matched = await cdp.send(
                'CSS.getMatchedStylesForNode',
                { nodeId: el.nodeId });
              const raw = JSON.stringify(matched.inlineStyle || {});
              return { held, raw };
            };
            for (const [id, prop] of
                Object.entries(computedProps)) {
              const { held, raw } = await heldOf(id, prop);
              assert.ok(held.includes('/sj/') &&
                  !held.includes(fixtureBase),
                `${id} browser-held ${prop} stands proxied: ${held}`);
              assert.ok(raw.includes('/sj/') &&
                  !raw.includes(fixtureBase),
                `${id} browser-held inline style stands proxied: ${raw}`);
            }
            for (const id of shadowIds) {
              const { held, raw } =
                await heldOf(id, 'background-image');
              assert.ok(!held.includes(fixtureBase) &&
                  !raw.includes(fixtureBase),
                `${id} browser-held style names no real address: ` +
                `${held} ${raw}`);
            }
          } finally {
            await cdp.detach().catch(() => {});
          }
        }
        // Not vacuous, and nothing went direct.
        assert.ok(proxiedCount() >= before + 5,
          `proxied requests issued: ${proxiedCount() - before}`);
        assert.deepEqual(
          requests.filter((u) => u.startsWith(fixtureBase)), [],
          'no request went to the real address');
      });
    });
  });

  it('NEW-T61: SVG/XHTML documents and Link imagesrcset stay proxied', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T61', page, async () => {
        const requests = [];
        page.on('request', (req) => requests.push(req.url()));
        const proxiedCount = () =>
          requests.filter((u) => u.includes('/sj/')).length;
        const direct = watchDirect(page, fixtureBase);

        // The SVG document at the top: its stylesheet
        // instruction, style @import, both images, external
        // script and inline fetch all issue proxied requests,
        // and its scripts run.
        let before = proxiedCount();
        await typeAddress(page, fixtureBase + '/xml-svg-doc');
        await atUrl(page, fixtureBase + '/xml-svg-doc');
        let frame = await activeFrame(page);
        await frame.waitForFunction(
          () => window.__xmlInline === 'svg' &&
            window.__xmlFetched === 'svg' &&
            window.__kwScript === true,
          null, { timeout: 15000, polling: 100 });
        assert.equal(
          await frame.evaluate(() => document.contentType),
          'image/svg+xml');
        assert.ok(proxiedCount() >= before + 6,
          `SVG subresources issued proxied requests: ` +
          `${proxiedCount() - before}`);
        assert.deepEqual(direct, [],
          'no SVG request went to the real address');

        // The XHTML document at the top, the same way.
        before = proxiedCount();
        await typeAddress(page, fixtureBase + '/xml-xhtml-doc');
        await atUrl(page, fixtureBase + '/xml-xhtml-doc');
        frame = await activeFrame(page);
        await frame.waitForFunction(
          () => window.__xmlInline === 'xhtml' &&
            window.__xmlFetched === 'xhtml' &&
            window.__kwScript === true,
          null, { timeout: 15000, polling: 100 });
        assert.equal(
          await frame.evaluate(() => document.contentType),
          'application/xhtml+xml');
        assert.equal(await frame.textContent('#marker'), 'xhtml');
        assert.ok(proxiedCount() >= before + 5,
          `XHTML subresources issued proxied requests: ` +
          `${proxiedCount() - before}`);
        assert.deepEqual(direct, [],
          'no XHTML request went to the real address');

        // Both documents in nested frames run their inline
        // scripts and fetches through the proxy too.
        before = proxiedCount();
        await typeAddress(page, fixtureBase + '/xml-doc-frame');
        await atUrl(page, fixtureBase + '/xml-doc-frame');
        frame = await activeFrame(page);
        const nestedInline = async () => {
          const seen = [];
          for (const child of frame.childFrames()) {
            seen.push(await child.evaluate(
              () => window.__xmlFetched || null).catch(() => null));
          }
          return seen.sort();
        };
        let nested = [];
        for (let i = 0; i < 100; i++) {
          nested = await nestedInline();
          if (nested.length === 2 && nested[0] === 'svg' &&
              nested[1] === 'xhtml') break;
          await page.waitForTimeout(100);
        }
        assert.deepEqual(nested, ['svg', 'xhtml'],
          'nested SVG and XHTML documents ran and fetched');
        assert.ok(proxiedCount() > before,
          'nested documents issued proxied requests');
        assert.deepEqual(direct, [],
          'no nested request went to the real address');

        // A Link header's imagesrcset candidates preload
        // through the proxy, and the header reads back with
        // every destination proxied and its other parameters
        // as written, the quoted title included.
        before = proxiedCount();
        await typeAddress(page, fixtureBase + '/link-imagesrcset');
        await atUrl(page, fixtureBase + '/link-imagesrcset');
        frame = await activeFrame(page);
        const linkHeader = await frame.evaluate(
          () => window.__linkHeader);
        // Reading the header back names the real addresses,
        // the imagesrcset candidates included, as reading a
        // destination attribute back does; no proxied form
        // stands in it.
        assert.ok(linkHeader &&
          linkHeader.includes(
            `<${fixtureBase}/icon.png?kw=t61-link-main>`) &&
          !linkHeader.includes('/sj/'),
          `Link header reads back real: ${linkHeader}`);
        assert.ok(linkHeader.includes('title="a,b;c"'),
          `quoted title stands as written: ${linkHeader}`);
        const srcset = /imagesrcset="([^"]*)"/.exec(linkHeader);
        assert.ok(srcset, `imagesrcset stands: ${linkHeader}`);
        assert.ok(srcset[1].includes(
          `${fixtureBase}/icon.png?kw=t61-link-srcset 1x`) &&
          srcset[1].includes(
            `${fixtureBase}/icon-blue.png?kw=t61-link-srcset2 2x`),
          `both imagesrcset candidates read back real: ${srcset[1]}`);
        assert.ok(srcset[1].includes(' 1x') &&
          srcset[1].includes(' 2x'),
          `descriptors stand: ${srcset[1]}`);
        // The preload itself issued a proxied request beyond
        // the document and the header read-back fetch.
        let preloaded = false;
        for (let i = 0; i < 100; i++) {
          if (proxiedCount() >= before + 3) {
            preloaded = true;
            break;
          }
          await page.waitForTimeout(100);
        }
        assert.ok(preloaded,
          `Link preload issued a proxied request: ` +
          `${proxiedCount() - before}`);
        assert.deepEqual(direct, [],
          'no Link preload went to the real address');
      });
    });
  });

});
