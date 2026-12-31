/*
 * Proxied-page behaviour coverage, part 6 (the spec
 * is split across files so each fits the runner's
 * per-file budget):
 *   NEW-T76  a data: worker - classic, shared and module -
 *            fetches and statically imports through the
 *            proxy and runs.
 *   NEW-T77  a paint or audio worklet module's static
 *            import - same-origin, relative, blob: and data:
 *            entries, and an imported module's own import -
 *            loads through the proxy, never directly with
 *            the app origin or a proxied referer.
 *   NEW-T78  a module worker's cross-origin static import
 *            runs, dedicated, shared and blob: entries alike.
 *   NEW-T79  a permission element (camera, microphone,
 *            geolocation, usermedia) never stands in a proxied
 *            document, however it arrives - served markup,
 *            innerHTML and its kin, document.write, srcdoc,
 *            createElement, a template clone, execCommand
 *            insertHTML, a paste, an open or closed shadow
 *            tree, declarative or script-made - taken off
 *            synchronously as it is inserted, so it cannot
 *            take the browser's proxy-origin grant around the
 *            shell prompt, autolocate included; and a usemap
 *            property, an SVG href readback and a blob worker
 *            importScripts failure name the real address,
 *            never the proxied form.
 *   NEW-T80  a link, area or form in a declarative closed
 *            shadow tree cannot leave the shell tab: its
 *            target and formtarget stand _self in the raw
 *            tree, a download attribute stands taken off, an
 *            unknown-scheme or data: destination stands
 *            neutralised, and a modifier or middle click on
 *            it opens no real page, while an open or
 *            script-made closed tree keeps its shell tab.
 *            The allow-pointer-lock, allow-orientation-lock
 *            and allow-storage-access-by-user-activation
 *            sandbox tokens are enforced with the native
 *            error shapes, showModal standing as a browser
 *            leaves it; an external-scheme link's target is
 *            judged as the navigation it names, pop-up forms
 *            by allow-popups and _top / _parent by the
 *            top-navigation tokens, and a self hand-off by
 *            allow-top-navigation-to-custom-protocols or a
 *            token that makes it redundant; a background tab's print is
 *            suppressed and announced as a background dialog
 *            is, and a foreground print swaps link hrefs in
 *            open and script-made closed shadow trees too.
 *   NEW-T81  IdentityCredential.disconnect is refused without a
 *            prompt as the federated ceremony is, and
 *            preventSilentAccess resolves without touching the
 *            shared origin's mediation state; permissions.query
 *            answers denied for ambient-light-sensor and the
 *            shell's standing decision for the sync, storage,
 *            fetch and lock query names; a MathML href on a
 *            non-a element is planned as the link Firefox
 *            activates it as. No case reaches the fixture
 *            origin directly.
 *   NEW-T82  the streaming HTML insertion methods
 *            (streamHTMLUnsafe / streamAppendHTMLUnsafe on
 *            Element and ShadowRoot) stand absent, as in
 *            Firefox, so a page feature-detecting them falls
 *            back to the rewritten setHTMLUnsafe and no
 *            destination loads directly; a fullscreen request
 *            naming a keyboardLock enters fullscreen with
 *            the lock dropped and no shell prompt, the
 *            options member read once.
 *   NEW-T83  a named sandboxed frame inserted by
 *            execCommand('insertHTML') answers the facade
 *            under its name in the input handler and in the
 *            inserting script itself, so neither stored
 *            reference reads the child's document once it
 *            loads.
 *   NEW-T84  the shell's favicon fetch names the declaring
 *            document as its initiator, so it stands
 *            same-origin with the site's cookies, carrying
 *            no referrer.
 *   NEW-T85  a meta og:url / twitter:url address stands
 *            proxied raw and reads back real, as a meta media
 *            address does; the response-header denylist takes
 *            Accept-CH, Critical-CH, SourceMap, X-SourceMap,
 *            Server-Timing, the report-only COOP, COEP,
 *            Document-Policy and Permissions-Policy forms and
 *            Document-Isolation-Policy with its report-only
 *            form off a proxied answer with the policy
 *            headers, so no site header cross-origin isolates
 *            the proxied document.
 *   NEW-T86  the cookie-sync broadcast reaches no site script
 *            and no standalone internal page: an about:blank
 *            child (its container grabbed at once and after
 *            load alike), a srcdoc child and a blob: child
 *            hear no $controller$setCookie message - no
 *            HttpOnly value, no real address - when another
 *            site's fetch, a document.cookie write and a
 *            same-site fetch set cookies, and neither does a
 *            version page opened on its own; the about:blank
 *            child answers the service-worker facade as any
 *            proxied document does. Cookie sync itself
 *            stands: the document and the srcdoc child read
 *            the set cookies and a cookie another tab sets
 *            reaches both, the about:blank child reads the
 *            cookie standing when its frame was made (its
 *            jar is that copy and later settings do not
 *            reach it), and a controller init posted from
 *            the standalone page replaces no controller.
 *   NEW-T87  a pageswap activation names the real address on
 *            a same-site navigation and stands null across
 *            sites, as a browser leaves it, so the old page
 *            learns no proxied form and no destination.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  browserEngineName,
} from '../support/browser.mjs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  frameOf,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';
import {
  assertNoDirect,
  atUrl,
  focusEditorEnd,
  makeEditor,
  rawAttrEntries,
  watchDirect,
} from '../support/proxy-behaviour.mjs';
import {
  decide,
  FAKE_MEDIA,
  promptVisible,
} from '../support/permission-dialog.mjs';

describe('proxied-page behaviour', () => {
  it('NEW-T76: data: workers fetch and import through the proxy', async () => {
    await withShellTest({ loadPath: '/p3' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T76', page, async () => {
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const direct = watchDirect(page, fixtureBase);
        await fetch(fixtureBase + '/compat-reset');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (other) => {
          const run = (make, shared) => new Promise((res) => {
            const w = make();
            const port = shared ? w.port : w;
            if (shared) port.start();
            port.onmessage = (e) => res(e.data);
            w.onerror = (e) => res('error:' + e.message);
            setTimeout(() => res('timeout'), 5000);
          });
          const classic = await run(() => new Worker(
            'data:text/javascript,fetch("' + other +
            '/compat-headers?case=data-worker-fetch")' +
            '.then((r) => postMessage("classic:" + r.status))' +
            '.catch((e) => postMessage("classic-err:" + e.message))'));
          const shared = await run(() => new SharedWorker(
            'data:text/javascript,onconnect=(e)=>{const p=e.ports[0];' +
            'p.start();fetch("' + other +
            '/compat-headers?case=data-shared-fetch")' +
            '.then((r) => p.postMessage("shared:" + r.status))' +
            '.catch((err) => p.postMessage("shared-err:" +' +
            ' err.message));}'), true);
          const mod = await run(() => new Worker(
            'data:text/javascript,import "' + other +
            '/compat-headers?case=script-data-module-import";' +
            'postMessage("module:ran")', { type: 'module' }));
          return { classic, shared, mod };
        }, otherBase);
        assert.equal(out.classic, 'classic:200',
          'a classic data: worker fetches through the proxy');
        assert.equal(out.shared, 'shared:200',
          'a shared data: worker fetches through the proxy');
        assert.equal(out.mod, 'module:ran',
          'a module data: worker statically imports through ' +
          'the proxy and runs');
        const seen = (await (await fetch(
          fixtureBase + '/compat-state')).json()).headers;
        for (const label of ['data-worker-fetch', 'data-shared-fetch',
            'script-data-module-import']) {
          const hit = seen.find((h) => h.path.includes('case=' + label));
          assert.ok(hit, label + ' reached the fixture');
          assert.ok(hit.origin === null || hit.origin === 'null',
            label + ' carries an opaque origin, not the app ' +
            'origin: ' + JSON.stringify(hit));
        }
        await assertNoDirect(direct, 600,
          'no NEW-T76 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T77: worklet static imports load through the proxy', async () => {
    await withShellTest({ loadPath: '/p3' },
      async (page, { fixtureBase, appBase }) => {
        await withFailureArtifacts('NEW-T77', page, async () => {
          const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
          await fetch(fixtureBase + '/compat-reset');
          const frame = await activeFrame(page);
          const out = await frame.evaluate(
            async ([fixture, other]) => {
              const res = {};
              const paint = async (label, url) => {
                if (!window.CSS || !CSS.paintWorklet) return;
                try {
                  await CSS.paintWorklet.addModule(url);
                  res[label] = 'loaded';
                } catch (e) { res[label] = e.name + ': ' + e.message; }
              };
              const audio = async (label, url) => {
                try {
                  const ctx = new OfflineAudioContext(1, 128, 44100);
                  await ctx.audioWorklet.addModule(url);
                  res[label] = 'loaded';
                } catch (e) { res[label] = e.name + ': ' + e.message; }
              };
              await paint('paintSame', '/paint-worklet-import.js');
              await paint('paintRel', '/paint-worklet-rel.js');
              await paint('paintBlob', URL.createObjectURL(new Blob([
                'import "' + other +
                  '/compat-headers?case=script-wl-blob";' +
                  'registerPaint("p-blob", class { paint() {} });',
              ], { type: 'text/javascript' })));
              await paint('paintData',
                'data:text/javascript,import "' + other +
                '/compat-headers?case=script-wl-data";' +
                'registerPaint("p-data", class { paint() {} });');
              await paint('paintNested', URL.createObjectURL(new Blob([
                'import "' + fixture + '/nested-import-module.js";' +
                  'registerPaint("p-nested", class { paint() {} });',
              ], { type: 'text/javascript' })));
              await audio('audioSame', '/audio-worklet-import.js');
              await audio('audioBlob', URL.createObjectURL(new Blob([
                'import "' + other +
                  '/compat-headers?case=script-wl-audio-blob";' +
                  'registerProcessor("a-blob", class extends' +
                  ' AudioWorkletProcessor' +
                  ' { process() { return true; } });',
              ], { type: 'text/javascript' })));
              await audio('audioData',
                'data:text/javascript,import "' + other +
                '/compat-headers?case=script-wl-audio-data";' +
                'registerProcessor("a-data", class extends' +
                ' AudioWorkletProcessor' +
                ' { process() { return true; } });');
              return res;
            }, [fixtureBase, otherBase]);
          // The expected labels stand by engine, not by what
          // came back: paint() leaves its labels unset where
          // CSS.paintWorklet is missing, and judging only the
          // labels present would pass the paint half unseen
          // on an engine that should have it. Chromium has
          // paintWorklet; Firefox does not, so there the paint
          // labels are expected absent and the audio ones
          // still stand.
          const paintExpected = browserEngineName() === 'chromium';
          assert.deepEqual(Object.keys(out).sort(), [
            ...(paintExpected
              ? ['paintSame', 'paintRel', 'paintBlob', 'paintData',
                'paintNested']
              : []),
            'audioSame', 'audioBlob', 'audioData',
          ].sort(), 'every expected worklet label reported');
          for (const [label, value] of Object.entries(out)) {
            assert.equal(value, 'loaded',
              label + ' worklet module loads: ' + value);
          }
          const seen = (await (await fetch(
            fixtureBase + '/compat-state')).json()).headers;
          const labels = ['script-paint-worklet-import', 'script-wl-rel',
            'script-wl-blob', 'script-wl-data',
            'script-wl-nested-inner', 'script-audio-worklet-import',
            'script-wl-audio-blob', 'script-wl-audio-data'];
          for (const label of labels) {
            if (!paintExpected &&
                !['script-audio-worklet-import', 'script-wl-audio-blob',
                  'script-wl-audio-data'].includes(label)) continue;
            const hit = seen.find((h) => h.path.includes('case=' + label));
            assert.ok(hit, label + ' reached the fixture');
            assert.notEqual(hit.origin, new URL(appBase).origin,
              label + ' does not arrive from the app origin: ' +
              JSON.stringify(hit));
            assert.ok(!hit.referer ||
              !hit.referer.startsWith(appBase),
              label + ' names no proxied referer: ' +
              JSON.stringify(hit));
          }
        });
      });
  });

  it('NEW-T78: module worker cross-origin static imports run', async () => {
    await withShellTest({ loadPath: '/p3' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T78', page, async () => {
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const direct = watchDirect(page, fixtureBase);
        await fetch(fixtureBase + '/compat-reset');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (other) => {
          const run = (make, shared) => new Promise((res) => {
            const w = make();
            const port = shared ? w.port : w;
            if (shared) port.start();
            port.onmessage = (e) => res(e.data);
            w.onerror = (e) => res('error:' + e.message +
              ' file=' + e.filename);
            setTimeout(() => res('timeout'), 5000);
          });
          const dedicated = await run(() => new Worker(
            '/module-worker-cross.js', { type: 'module' }));
          const shared = await run(() => new SharedWorker(
            '/module-worker-cross.js', { type: 'module' }), true);
          const blob = await run(() => new Worker(
            URL.createObjectURL(new Blob([
              'import "' + other +
                '/compat-headers?case=script-blob-module-import";' +
                'postMessage("blob-module:ran:" + location.href);',
            ], { type: 'text/javascript' })), { type: 'module' }));
          return { dedicated, shared, blob };
        }, otherBase);
        assert.ok(out.dedicated.startsWith('cross-module-ran:'),
          'a dedicated module worker runs after a cross-origin ' +
          'static import: ' + out.dedicated);
        assert.ok(out.dedicated.includes('/module-worker-cross.js'),
          'its location names the real worker address: ' +
          out.dedicated);
        assert.ok(out.shared.startsWith('cross-shared-ran:'),
          'a shared module worker runs after a cross-origin ' +
          'static import: ' + out.shared);
        assert.ok(out.blob.startsWith('blob-module:ran:blob:'),
          'a blob module worker runs after a cross-origin ' +
          'static import: ' + out.blob);
        await assertNoDirect(direct, 600,
          'no NEW-T78 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T79: permission elements never stand in a proxied document', async () => {
    await withShellTest({
      loadPath: '/permission-elements',
      browserArgs: FAKE_MEDIA,
      /* The blob worker's importScripts failure below is
       * reported by the browser as a page error as well as
       * the error event the test reads. */
      allowPageErrors: ["Failed to execute 'importScripts'"],
      contextOptions: {
        permissions: ['camera', 'microphone', 'geolocation'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { appBase, fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T79', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const tags = 'camera,microphone,geolocation,usermedia';
          const count = (root) => root.querySelectorAll(tags).length;

          /* Served markup, declarative shadow trees included.
           * The browser holds camera, microphone and location
           * granted for the proxy origin, so a standing element
           * - the autolocate one above all - takes the grant
           * with no shell prompt. */
          await wait(600);
          res.served = count(document);
          const openHost = document.getElementById('pe-open-host');
          res.servedOpen = openHost && openHost.shadowRoot
            ? count(openHost.shadowRoot) : 'no-root';

          /* Markup routes: bare and attributed forms alike. */
          const holder = document.createElement('div');
          document.body.append(holder);
          holder.innerHTML = '<camera></camera>' +
            '<geolocation autolocate></geolocation>' +
            '<microphone id="pe-inner-mic"></microphone>' +
            '<usermedia></usermedia>';
          res.innerHtml = count(holder);
          holder.insertAdjacentHTML('beforeend',
            '<camera id="pe-adjacent"></camera>');
          res.adjacent = count(holder);
          const unsafe = document.createElement('div');
          document.body.append(unsafe);
          if (unsafe.setHTMLUnsafe) {
            unsafe.setHTMLUnsafe('<geolocation autolocate>' +
              '</geolocation>');
            res.setHtmlUnsafe = count(unsafe);
          }
          const parsed = new DOMParser().parseFromString(
            '<camera></camera><geolocation autolocate>' +
            '</geolocation>', 'text/html');
          res.parsed = count(parsed);
          const xParsed = new DOMParser().parseFromString(
            '<html xmlns="http://www.w3.org/1999/xhtml"><body>' +
            '<camera/><geolocation autolocate="autolocate"/>' +
            '</body></html>', 'application/xhtml+xml');
          res.xParsed = count(xParsed);
          const tpl = document.createElement('template');
          tpl.innerHTML = '<camera id="pe-template"></camera>';
          res.templateContent = count(tpl.content);
          /* A permission element built into template content
           * by script, cloned and inserted as a fragment. */
          const tplMade = document.createElement('template');
          tplMade.content.append(document.createElement('camera'));
          const clone = tplMade.content.cloneNode(true);
          const clonedEl = clone.firstElementChild;
          document.body.append(clone);
          await wait(300);
          res.templateClone = clonedEl
            ? clonedEl.isConnected : false;

          /* A srcdoc document and a document.write document. */
          const srcdocFrame = document.createElement('iframe');
          srcdocFrame.srcdoc = '<camera></camera>' +
            '<geolocation autolocate></geolocation>';
          document.body.append(srcdocFrame);
          await wait(600);
          res.srcdoc = srcdocFrame.contentDocument
            ? count(srcdocFrame.contentDocument) : 'no-doc';
          srcdocFrame.remove();
          const writeFrame = document.createElement('iframe');
          writeFrame.src = '/p3';
          document.body.append(writeFrame);
          await wait(600);
          const writeDoc = writeFrame.contentDocument;
          if (writeDoc) {
            writeDoc.open();
            writeDoc.write('<camera></camera>' +
              '<geolocation autolocate></geolocation>');
            writeDoc.close();
            await wait(300);
            res.written = count(writeDoc);
          } else {
            res.written = 'no-doc';
          }
          writeFrame.remove();

          /* createElement, in the document and in shadow trees
           * the page makes. The autolocate element reports any
           * location event it fires before it goes. */
          res.created = {};
          for (const tag of ['camera', 'microphone',
            'geolocation', 'usermedia']) {
            const el = document.createElement(tag);
            if (tag === 'geolocation') {
              el.setAttribute('autolocate', '');
              res.geoEvents = [];
              for (const type of ['location', 'locationerror',
                'promptaction', 'promptdismiss']) {
                el.addEventListener(type, (ev) => {
                  res.geoEvents.push(type + ':' +
                    (ev.position ? 'position' : ''));
                });
              }
            }
            document.body.append(el);
            await wait(250);
            res.created[tag] = el.isConnected;
          }
          /* A synthetic click in the same task that inserts
           * the element, before the observer can report it,
           * and autolocate named after insertion likewise. */
          res.syntheticEvents = [];
          const synthetic = document.createElement('camera');
          for (const type of ['stream', 'promptaction',
            'promptdismiss']) {
            synthetic.addEventListener(type, () => {
              res.syntheticEvents.push(type);
            });
          }
          document.body.append(synthetic);
          synthetic.click();
          const lateGeo = document.createElement('geolocation');
          for (const type of ['location', 'locationerror']) {
            lateGeo.addEventListener(type, (ev) => {
              res.syntheticEvents.push(type + ':' +
                (ev.position ? 'position' : ''));
            });
          }
          document.body.append(lateGeo);
          lateGeo.setAttribute('autolocate', '');
          await wait(400);
          res.syntheticConnected = synthetic.isConnected;
          res.lateGeoConnected = lateGeo.isConnected;
          const nsEl = document.createElementNS(
            'http://www.w3.org/1999/xhtml', 'camera');
          document.body.append(nsEl);
          await wait(250);
          res.createdNs = nsEl.isConnected;
          const detached = document.createElement('geolocation');
          detached.setAttribute('autolocate', '');
          const detachedClone = detached.cloneNode(true);
          document.body.append(detachedClone);
          await wait(250);
          res.createdClone = detachedClone.isConnected;

          const openMade = document.createElement('div');
          document.body.append(openMade);
          const openRoot = openMade.attachShadow({ mode: 'open' });
          openRoot.innerHTML = '<camera></camera>';
          const openCreated = document.createElement('microphone');
          openRoot.append(openCreated);
          await wait(250);
          res.openMade = count(openRoot);
          const closedMade = document.createElement('div');
          document.body.append(closedMade);
          const closedRoot = closedMade.attachShadow(
            { mode: 'closed' });
          closedRoot.innerHTML =
            '<geolocation autolocate></geolocation>';
          const closedCreated = document.createElement('camera');
          closedRoot.append(closedCreated);
          await wait(250);
          res.closedMade = count(closedRoot);

          /* execCommand insertHTML. */
          const ed = document.createElement('div');
          ed.id = 'pe-editor';
          ed.contentEditable = 'true';
          ed.textContent = 'start ';
          document.body.append(ed);
          ed.focus();
          const sel = getSelection();
          sel.selectAllChildren(ed);
          sel.collapseToEnd();
          document.execCommand('insertHTML', false,
            '<geolocation autolocate></geolocation><camera>' +
            '</camera>');
          await wait(250);
          res.execHtml = count(ed);

          /* usemap reads back as written, property and
           * attribute alike, however it was set. */
          const img = document.createElement('img');
          document.body.append(img);
          img.setAttribute('usemap', fixture + '/pe-map');
          await wait(300);
          res.imgUseMapAttr = img.getAttribute('usemap');
          res.imgUseMapProp = img.useMap;
          img.useMap = fixture + '/pe-map-prop';
          await wait(300);
          res.imgUseMapPropSet = img.useMap;
          res.imgUseMapAttrSet = img.getAttribute('usemap');
          const object = document.createElement('object');
          document.body.append(object);
          object.setAttribute('usemap', fixture + '/pe-obj-map');
          await wait(300);
          res.objectUseMapAttr = object.getAttribute('usemap');
          res.objectUseMapProp = object.useMap;

          /* An SVG href set through baseVal or setAttributeNS
           * reads back as written through getAttribute and
           * getAttributeNS. */
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          const svgImage = document.createElementNS(
            'http://www.w3.org/2000/svg', 'image');
          const svgA = document.createElementNS(
            'http://www.w3.org/2000/svg', 'a');
          svg.append(svgImage, svgA);
          document.body.append(svg);
          svgImage.href.baseVal = fixture + '/pe-svg.png';
          res.svgImageAttr = svgImage.getAttribute('href');
          res.svgImageBaseVal = svgImage.href.baseVal;
          svgA.href.baseVal = fixture + '/pe-svg-link';
          res.svgAAttr = svgA.getAttribute('href');
          const xlink = 'http://www.w3.org/1999/xlink';
          svgImage.setAttributeNS(xlink, 'xlink:href',
            fixture + '/pe-svg-xlink.png');
          res.svgXlinkNs = svgImage.getAttributeNS(xlink, 'href');
          res.svgXlinkAttr = svgImage.getAttribute('xlink:href');

          /* A blob worker whose importScripts fails names the
           * real address in its error message and filename. */
          res.workerError = await new Promise((resolve) => {
            const worker = new Worker(URL.createObjectURL(
              new Blob(['importScripts("' + fixture +
                '/pe-no-such-import.js");'],
              { type: 'text/javascript' })));
            worker.onerror = (ev) => resolve({
              message: ev.message || '',
              filename: ev.filename || '',
            });
            setTimeout(() => resolve({ message: 'timeout',
              filename: '' }), 5000);
          });
          return res;
        }, fixtureBase);

        assert.equal(out.served, 0,
          'no permission element stands in served markup');
        assert.equal(out.servedOpen, 0,
          'none stands in a declarative open shadow tree');
        assert.equal(out.innerHtml, 0, 'none from innerHTML');
        assert.equal(out.adjacent, 0,
          'none from insertAdjacentHTML');
        if (out.setHtmlUnsafe !== undefined) {
          assert.equal(out.setHtmlUnsafe, 0,
            'none from setHTMLUnsafe');
        }
        assert.equal(out.parsed, 0, 'none in a DOMParser document');
        assert.equal(out.xParsed, 0,
          'none in a DOMParser XHTML document');
        assert.equal(out.templateContent, 0,
          'none in template content');
        assert.equal(out.templateClone, false,
          'a template clone does not stand');
        assert.equal(out.srcdoc, 0, 'none in a srcdoc document');
        assert.equal(out.written, 0,
          'none in a document.write document');
        for (const [tag, connected] of Object.entries(out.created)) {
          assert.equal(connected, false,
            'a created <' + tag + '> does not stand');
        }
        assert.deepEqual(out.geoEvents, [],
          'an autolocate element fires no location event: ' +
          out.geoEvents);
        assert.deepEqual(out.syntheticEvents, [],
          'a synthetic click and a late autolocate take ' +
          'nothing: ' + out.syntheticEvents);
        assert.equal(out.syntheticConnected, false,
          'the synthetically clicked camera does not stand');
        assert.equal(out.lateGeoConnected, false,
          'the late-autolocate geolocation does not stand');
        assert.equal(out.createdNs, false,
          'a created XHTML-namespace camera does not stand');
        assert.equal(out.createdClone, false,
          'a clone of a created geolocation does not stand');
        assert.equal(out.openMade, 0,
          'none in a script-made open shadow tree');
        assert.equal(out.closedMade, 0,
          'none in a script-made closed shadow tree');
        assert.equal(out.execHtml, 0,
          'none from execCommand insertHTML');
        assert.equal(await promptVisible(page), false,
          'no shell prompt was shown for any of it');

        /* A pasted permission element comes off whole, as a
         * pasted embed does; the text beside it stands. */
        await context.grantPermissions(
          ['clipboard-read', 'clipboard-write'],
          { origin: appBase });
        await makeEditor(frame, 'pe-paste-ed', 'start ',
          '__pePasteLog');
        await page.evaluate(async () => {
          const html = '<p>pasted</p>' +
            '<geolocation autolocate></geolocation>' +
            '<camera></camera>';
          await navigator.clipboard.write([new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob(['pasted'],
              { type: 'text/plain' }),
          })]);
        });
        await focusEditorEnd(frame, 'pe-paste-ed');
        await page.keyboard.press('Control+v');
        const pasted = await pollUntil(
          () => frame.evaluate(() => {
            const ed = document.getElementById('pe-paste-ed');
            return {
              count: ed.querySelectorAll(
                'camera,microphone,geolocation,usermedia').length,
              text: ed.textContent,
            };
          }),
          (state) => state.text.includes('pasted') &&
            state.count === 0,
          { message: 'the pasted text stands, permission element off' });
        assert.equal(pasted.count, 0,
          'a pasted permission element comes off: ' + pasted.text);
        assert.ok(pasted.text.includes('pasted'),
          'the pasted text stands: ' + pasted.text);

        /* The raw tree, declarative closed shadow included:
         * no served permission element stands anywhere in it,
         * by the ids the fixture gave them. */
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          const standing = raw.filter((item) => item.attrs.id &&
            item.attrs.id.startsWith('pe-') &&
            item.attrs.id !== 'pe-open-host' &&
            item.attrs.id !== 'pe-closed-host' &&
            item.attrs.id !== 'pe-editor' &&
            item.attrs.id !== 'pe-paste-ed');
          assert.deepEqual(standing, [],
            'no permission element stands in the raw tree: ' +
            JSON.stringify(standing));
        }

        assert.equal(out.imgUseMapAttr, fixtureBase + '/pe-map');
        assert.equal(out.imgUseMapProp, fixtureBase + '/pe-map',
          'img.useMap reads back as written');
        assert.equal(out.imgUseMapPropSet,
          fixtureBase + '/pe-map-prop',
          'img.useMap set by property reads back as written');
        assert.equal(out.imgUseMapAttrSet,
          fixtureBase + '/pe-map-prop');
        assert.equal(out.objectUseMapAttr,
          fixtureBase + '/pe-obj-map');
        assert.equal(out.objectUseMapProp,
          fixtureBase + '/pe-obj-map',
          'object.useMap reads back as written');
        assert.equal(out.svgImageAttr, fixtureBase + '/pe-svg.png',
          'an SVG image href set by baseVal reads back real');
        assert.equal(out.svgImageBaseVal,
          fixtureBase + '/pe-svg.png');
        assert.equal(out.svgAAttr, fixtureBase + '/pe-svg-link',
          'an SVG a href set by baseVal reads back real');
        assert.equal(out.svgXlinkNs,
          fixtureBase + '/pe-svg-xlink.png',
          'getAttributeNS reads the xlink:href back real');
        assert.equal(out.svgXlinkAttr,
          fixtureBase + '/pe-svg-xlink.png');
        assert.ok(!out.workerError.message.includes('/sj/'),
          'the worker error message names no proxied form: ' +
          out.workerError.message);
        assert.ok(out.workerError.message.includes(
          fixtureBase + '/pe-no-such-import.js'),
          'the worker error message names the real address: ' +
          out.workerError.message);
        assert.ok(!out.workerError.filename.includes('/sj/'),
          'the worker error filename names no proxied form: ' +
          out.workerError.filename);
      });
    });
  });

  it('NEW-T80: declarative closed shadow links, sandbox tokens and background print', async () => {
    await withShellTest({
      loadPath: '/closed-shadow-links',
    }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      const downloads = [];
      page.on('download', (download) => {
        downloads.push(download.suggestedFilename());
      });
      const mailtoAttempts = [];
      page.on('requestfailed', (request) => {
        if (request.url().startsWith('mailto:')) {
          mailtoAttempts.push(request.url());
        }
      });
      await withFailureArtifacts('NEW-T80', page, async () => {
        const reloadLinks = async () => {
          await typeAddress(page, fixtureBase + '/closed-shadow-links');
          await waitForTabTitle(page, 'Closed Shadow Links');
          return activeFrame(page);
        };
        let frame = await activeFrame(page);

        /* The raw tree, declarative closed shadow included:
         * no destination there names another browsing
         * context, a download, or a scheme the click
         * planning cannot judge, because no click planning
         * can reach into that tree. The open tree beside
         * them keeps its target: its clicks are planned. */
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          const inside = (hostId, pred) => raw.find((item) =>
            item.ancestors.includes(hostId) && pred(item.attrs));
          const linkIn = (hostId) => inside(hostId,
            (attrs) => attrs.href !== undefined);
          for (const hostId of ['cs-blank-host', 'cs-top-host',
            'cs-plain-host', 'cs-download-host']) {
            const link = linkIn(hostId);
            assert.ok(link, 'a link stands in ' + hostId);
            assert.equal(link.attrs.target, '_self',
              hostId + ' link target stands _self: ' +
              JSON.stringify(link.attrs));
          }
          assert.equal(
            linkIn('cs-download-host').attrs.download, undefined,
            'the download attribute stands taken off');
          for (const hostId of ['cs-external-host', 'cs-data-host']) {
            assert.equal(linkIn(hostId).attrs.href,
              'javascript:void(0)',
              hostId + ' href stands neutralised');
          }
          const area = inside('cs-area-host',
            (attrs) => attrs.coords !== undefined);
          assert.ok(area, 'an area stands in cs-area-host');
          assert.equal(area.attrs.target, '_self',
            'the area target stands _self');
          const form = inside('cs-form-host',
            (attrs) => attrs.method !== undefined);
          assert.equal(form.attrs.target, '_self',
            'the form target stands _self');
          const submitter = inside('cs-formtarget-host',
            (attrs) => attrs.formtarget !== undefined);
          assert.ok(submitter, 'a formtarget stands in the raw tree');
          assert.equal(submitter.attrs.formtarget, '_self',
            'the formtarget stands _self');
          const externalForm = inside('cs-form-external-host',
            (attrs) => attrs.action !== undefined);
          assert.equal(externalForm.attrs.action,
            'javascript:void(0)',
            'the external form action stands neutralised');
          assert.equal(linkIn('cs-open-host').attrs.target, '_blank',
            'the open tree link keeps its target');
        }

        /* Each closed-tree control, clicked: the tab itself
         * navigates, no shell tab and no real page opens. */
        const clickStaysInTab = async (selector, url, options) => {
          frame = await reloadLinks();
          await frame.click(selector, options);
          if (url) await atUrl(page, fixtureBase + url);
          await assertStable(async () => (await tabsInfo(page)).length, {
            windowMs: 400,
            expected: 1,
            message: selector + ' opens no shell tab',
          });
          assert.equal(realPageOpened, false,
            selector + ' opens no real page');
        };
        await clickStaysInTab('#cs-blank-host', '/p3');
        await clickStaysInTab('#cs-top-host', '/p3');
        await clickStaysInTab('#cs-plain-host', '/p2');
        await clickStaysInTab('#cs-download-host', '/p3');
        assert.deepEqual(downloads, [],
          'the closed-tree download link downloads nothing');
        await clickStaysInTab('#cs-area-host', '/p3');
        await clickStaysInTab('#cs-form-host', '/post');
        await clickStaysInTab('#cs-formtarget-host', '/post');

        /* An unknown scheme and a data: destination in the
         * closed tree go nowhere and ask nothing. */
        frame = await reloadLinks();
        await frame.click('#cs-external-host');
        await frame.click('#cs-data-host');
        await frame.click('#cs-form-external-host');
        await assertStable(async () => (await tabsInfo(page))[0].url, {
          windowMs: 400,
          expected: fixtureBase + '/closed-shadow-links',
          message: 'external and data: destinations stay put',
        });
        const toasts = await page.ui.textContent('#toasts');
        assert.ok(!toasts.includes('yoroxytest'),
          'no external-scheme confirmation is asked: ' + toasts);
        assert.equal(realPageOpened, false,
          'no real page opened for an external scheme');

        /* A modifier or middle click names a new context
         * whatever target stands; with no link the planning
         * can reach, the click is swallowed rather than
         * handed to the browser. */
        await frame.click('#cs-plain-host',
          { modifiers: ['Control'] });
        await frame.click('#cs-plain-host',
          { modifiers: ['Shift'] });
        await frame.click('#cs-blank-host', { button: 'middle' });
        await frame.click('#cs-form-host',
          { modifiers: ['Control'] });
        await assertStable(async () => (await tabsInfo(page))[0].url, {
          windowMs: 400,
          expected: fixtureBase + '/closed-shadow-links',
          message: 'modifier clicks in the closed tree stay put',
        });
        assert.equal((await tabsInfo(page)).length, 1,
          'modifier clicks open no shell tab');
        assert.equal(realPageOpened, false,
          'modifier clicks open no real page');

        /* The controls: an open declarative tree and a
         * script-made closed tree keep their shell tab. */
        await frame.click('#cs-open-host');
        await waitForTabCount(page, 2);
        await atUrl(page, fixtureBase + '/p3');
        await page.click('.tab:nth-child(1)');
        frame = await reloadLinks();
        await frame.evaluate(() => {
          const host = document.getElementById('cs-made-host');
          const root = host.attachShadow({ mode: 'closed' });
          root.innerHTML = '<a href="/p3" target="_blank" ' +
            'style="display:block;height:44px">made blank</a>';
        });
        await frame.click('#cs-made-host');
        await waitForTabCount(page, 3);
        await atUrl(page, fixtureBase + '/p3');
        assert.equal(realPageOpened, false,
          'the controls open shell tabs, never real pages');
        await page.click('.tab:nth-child(1)');

        /* Sandbox tokens: pointer lock, orientation lock
         * and storage access refuse as a browser refuses
         * them without their tokens, and no shell prompt is
         * asked for a request the sandbox already refuses.
         * showModal opens either way, as a browser leaves
         * it: allow-modals does not govern <dialog>. */
        await typeAddress(page, fixtureBase + '/sandbox-tokens-frame');
        await waitForTabTitle(page, 'Sandbox Tokens Frame');
        frame = await activeFrame(page);
        const inners = frame.childFrames();
        assert.equal(inners.length, 2, 'both token frames stand');
        for (const inner of inners) {
          await inner.waitForFunction(
            () => document.title === 'Sandbox Tokens Inner',
            null, { timeout: 15000, polling: 100 });
        }
        await inners[0].click('#probe');
        await inners[0].waitForFunction(
          () => window.__probeResult !== undefined,
          null, { timeout: 15000, polling: 100 });
        const noTokens = await inners[0].evaluate(
          () => window.__probeResult);
        const noTokenPrompt = await promptVisible(page);
        if (noTokenPrompt) await decide(page, 'block');
        assert.equal(noTokens.pointerLock,
          'SecurityError: Failed to execute ' +
          "'requestPointerLock' on 'Element': Blocked pointer " +
          "lock on an element because the element's frame is " +
          "sandboxed and the 'allow-pointer-lock' permission " +
          'is not set.',
          'pointer lock refuses under the sandbox');
        assert.ok(noTokens.pointerLockErrors >= 1,
          'a pointerlockerror event fires');
        assert.match(noTokens.orientationInvalid,
          /^TypeError: .*not a valid enum value of type OrientationLockType\.$/,
          'an invalid orientation value refuses as conversion');
        assert.equal(noTokens.orientation,
          'SecurityError: Failed to execute ' +
          "'lock' on 'ScreenOrientation': The window is " +
          "sandboxed and lacks the 'allow-orientation-lock' flag.",
          'orientation lock refuses under the sandbox');
        assert.equal(noTokens.requestStorageAccess,
          'NotAllowedError: requestStorageAccess not allowed',
          'storage access refuses under the sandbox');
        assert.equal(noTokenPrompt, false,
          'no shell prompt for a sandbox-refused request');
        assert.equal(noTokens.showModal, 'true',
          'showModal opens without allow-modals, as natively');
        assert.deepEqual(noTokens.printEvents, [],
          'print stands suppressed without allow-modals');

        await inners[1].click('#probe');
        await decide(page, 'block');
        await inners[1].waitForFunction(
          () => window.__probeResult !== undefined,
          null, { timeout: 15000, polling: 100 });
        const allTokens = await inners[1].evaluate(
          () => window.__probeResult);
        assert.ok(!allTokens.pointerLock.includes('allow-pointer-lock'),
          'pointer lock is not sandbox-refused with the token: ' +
          allTokens.pointerLock);
        assert.equal(allTokens.orientation, 'resolved',
          'orientation lock resolves with the token');
        assert.match(allTokens.orientationInvalid,
          /^TypeError: .*not a valid enum value of type OrientationLockType\.$/,
          'an invalid orientation value still refuses');
        assert.match(allTokens.requestStorageAccess,
          /^NotAllowedError: /,
          'a blocked storage-access prompt refuses');
        assert.equal(allTokens.showModal, 'true',
          'showModal opens with allow-modals');
        assert.deepEqual(allTokens.printEvents, ['before', 'after'],
          'print runs with allow-modals in a visible frame');

        /* An external-scheme link's target is judged as the
         * navigation it names: _blank and a named target with
         * no frame standing under it are pop-ups, _top and
         * _parent (the tab's top document here) are top
         * navigation. allow-popups alone does not carry a
         * _top external link to the shell confirmation, and
         * allow-top-navigation alone does carry it while
         * still refusing the pop-up forms. A self hand-off
         * stands under the custom-protocols restriction: with
         * no token that clears it (allow-popups,
         * allow-top-navigation, or
         * allow-top-navigation-to-custom-protocols itself, or
         * allow-top-navigation-by-user-activation behind the
         * click) neither a link nor a form asks, and a known
         * scheme is not handed off either; the
         * custom-protocols token alone carries the self forms
         * and no other target. */
        await typeAddress(page, fixtureBase + '/srcdoc-sandbox');
        await waitForTabTitle(page, 'Srcdoc Sandbox');
        const extChild = async (name) => {
          const child = page.frames().find((f) => f.name() === name);
          assert.ok(child, name + ' frame stands');
          await child.waitForSelector('#ext-top',
            { timeout: 15000 });
          return child;
        };
        const extConfirm = async (child, selector, shown, label) => {
          await child.click(selector);
          if (shown) {
            await page.ui.waitForFunction(
              () => document.getElementById('toasts').textContent
                .includes('yoroxytest:'),
              null, { timeout: 15000, polling: 100 });
            await page.click('#toasts .toast .toast-close');
            await page.ui.waitForFunction(
              () => !document.getElementById('toasts').textContent
                .includes('yoroxytest:'),
              null, { timeout: 15000, polling: 100 });
          } else {
            await assertStable(
              async () => (await page.ui.textContent('#toasts'))
                .includes('yoroxytest:'),
              { windowMs: 400, expected: false, message: label });
          }
        };
        const extPop = await extChild('sd-pop');
        await extConfirm(extPop, '#ext-top', false,
          'allow-popups alone asks no confirmation for a ' +
          '_top external link');
        await extConfirm(extPop, '#ext-parent', false,
          'allow-popups alone asks no confirmation for a ' +
          '_parent external link');
        await extConfirm(extPop, '#ext-blank', true,
          'allow-popups carries a _blank external link');
        await extConfirm(extPop, '#ext-named', true,
          'allow-popups carries a named external link');
        const extTop = await extChild('sd-top');
        await extConfirm(extTop, '#ext-top', true,
          'allow-top-navigation carries a _top external link');
        await extConfirm(extTop, '#ext-parent', true,
          'allow-top-navigation carries a _parent external link');
        await extConfirm(extTop, '#ext-blank', false,
          'allow-top-navigation alone asks no confirmation ' +
          'for a _blank external link');
        await extConfirm(extTop, '#ext-named', false,
          'allow-top-navigation alone asks no confirmation ' +
          'for a named external link');
        await extConfirm(extPop, '#ext-self', true,
          'allow-popups carries a self external link');
        await extConfirm(extTop, '#ext-self', true,
          'allow-top-navigation carries a self external link');
        const extForms = await extChild('sd-forms');
        await extConfirm(extForms, '#ext-self', false,
          'no token asks no confirmation for a self ' +
          'external link');
        await extConfirm(extForms, '#ext-form-self', false,
          'no token asks no confirmation for a self ' +
          'external form');
        await extForms.click('#ext-mailto-self');
        await assertStable(async () => mailtoAttempts.length, {
          windowMs: 400,
          expected: 0,
          message: 'no token hands a self mailto link off',
        });
        const extCustom = await extChild('sd-custom');
        await extConfirm(extCustom, '#ext-self', true,
          'allow-top-navigation-to-custom-protocols carries ' +
          'a self external link');
        await extConfirm(extCustom, '#ext-form-self', true,
          'allow-top-navigation-to-custom-protocols carries ' +
          'a self external form');
        await extConfirm(extCustom, '#ext-top', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _top external link');
        await extConfirm(extCustom, '#ext-parent', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _parent external link');
        await extConfirm(extCustom, '#ext-blank', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _blank external link');
        await extConfirm(extCustom, '#ext-named', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a named external link');
        await extConfirm(extCustom, '#ext-form-top', false,
          'allow-top-navigation-to-custom-protocols alone ' +
          'asks no confirmation for a _top external form');
        await extCustom.click('#ext-mailto-self');
        await pollUntil(async () => mailtoAttempts.length,
          (count) => count >= 1,
          { timeoutMs: 15000,
            message: 'the custom-protocols token hands a ' +
              'self mailto link off' });
        const extByua = await extChild('sd-byua');
        await extConfirm(extByua, '#ext-self', true,
          'allow-top-navigation-by-user-activation carries ' +
          'a clicked self external link');
        await extConfirm(extByua, '#ext-top', true,
          'allow-top-navigation-by-user-activation carries ' +
          'a clicked _top external link');
        await extConfirm(extByua, '#ext-parent', true,
          'allow-top-navigation-by-user-activation carries ' +
          'a clicked _parent external link');
        await extConfirm(extByua, '#ext-blank', false,
          'allow-top-navigation-by-user-activation asks no ' +
          'confirmation for a _blank external link');
        assert.equal(realPageOpened, false,
          'no external-scheme form opened a real page');

        /* Print: a foreground print swaps link hrefs in
         * the document and in open and script-made closed
         * shadow trees; a background tab's print is
         * suppressed, announced, and rate-limited as a
         * background dialog is. */
        frame = await reloadLinks();
        const swaps = await frame.evaluate(async () => {
          const counts = { document: 0, open: 0, made: 0, xlink: 0 };
          const watch = (root, key) => {
            new MutationObserver((records) => {
              for (const record of records) {
                if (record.attributeName === 'href' ||
                    record.attributeName === 'xlink:href') {
                  counts[key]++;
                }
              }
            }).observe(root, {
              attributes: true,
              attributeFilter: ['href', 'xlink:href'],
              subtree: true,
            });
          };
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          svg.innerHTML = '<a><text>x</text></a>';
          svg.querySelector('a').setAttributeNS(
            'http://www.w3.org/1999/xlink', 'xlink:href',
            new URL('/p3', document.baseURI).href);
          document.body.append(svg);
          watch(svg, 'xlink');
          watch(document.getElementById('cs-doc-link'), 'document');
          watch(document.getElementById('cs-open-host').shadowRoot,
            'open');
          const made = document.getElementById('cs-made-host');
          const madeRoot = made.attachShadow({ mode: 'closed' });
          madeRoot.innerHTML = '<a href="/p3">made</a>';
          watch(madeRoot, 'made');
          window.print();
          await new Promise((r) => setTimeout(r, 500));
          return counts;
        });
        assert.ok(swaps.document >= 2,
          'a foreground print swaps the document link: ' +
          JSON.stringify(swaps));
        assert.ok(swaps.open >= 2,
          'a foreground print swaps the open shadow link: ' +
          JSON.stringify(swaps));
        assert.ok(swaps.made >= 2,
          'a foreground print swaps the script-made closed link: ' +
          JSON.stringify(swaps));
        assert.ok(swaps.xlink >= 2,
          'a foreground print swaps an SVG xlink:href link: ' +
          JSON.stringify(swaps));

        const backTab = (await tabsInfo(page))[0];
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 4);
        await typeAddress(page, fixtureBase + '/p3');
        await waitForTabTitle(page, 'Page 3');
        const backFrame = await frameOf(page, backTab.id);
        const backPrint = await backFrame.evaluate(async () => {
          const events = [];
          window.addEventListener('beforeprint', () => {
            events.push('before');
          });
          window.addEventListener('afterprint', () => {
            events.push('after');
          });
          window.print();
          await new Promise((r) => setTimeout(r, 400));
          let threw = '';
          for (let i = 0; i < 25 && !threw; i++) {
            try { window.print(); } catch (err) {
              threw = err.name + ': ' + err.message;
            }
          }
          return { events, threw };
        });
        assert.deepEqual(backPrint.events, [],
          'a background tab print fires no print events');
        assert.match(backPrint.threw, /suppressed/,
          'repeated background prints throw, as dialogs do: ' +
          backPrint.threw);
        const printToasts = await page.ui.textContent('#toasts');
        assert.ok(printToasts.includes(
          'tried to print from a background tab'),
          'the suppressed print is announced: ' + printToasts);
        const frontFrame = await activeFrame(page);
        const frontPrint = await frontFrame.evaluate(async () => {
          const events = [];
          window.addEventListener('beforeprint', () => {
            events.push('before');
          });
          window.addEventListener('afterprint', () => {
            events.push('after');
          });
          window.print();
          await new Promise((r) => setTimeout(r, 400));
          return events;
        });
        assert.deepEqual(frontPrint, ['before', 'after'],
          'a foreground tab print runs');
      });
    });
  });

  it('NEW-T81: disconnect and preventSilentAccess stand gated, query names answer from the shell, MathML href links plan', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T81', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const res = {};
          if (typeof IdentityCredential !== 'undefined' &&
              typeof IdentityCredential.disconnect === 'function') {
            try {
              await IdentityCredential.disconnect({
                configURL: 'https://idp.example.invalid/fedcm.json',
                clientId: 'probe', accountHint: 'a'
              });
              res.disconnect = 'resolved';
            } catch (err) {
              res.disconnect = err.name + ': ' + err.message;
            }
          } else {
            res.disconnect = 'absent';
          }
          try {
            await navigator.credentials.preventSilentAccess();
            res.preventSilentAccess = 'resolved';
          } catch (err) {
            res.preventSilentAccess = 'reject:' + err.name;
          }
          try {
            await navigator.credentials.preventSilentAccess.call({});
            res.preventSilentAccessIllegal = 'resolved';
          } catch (err) {
            res.preventSilentAccessIllegal = 'reject:' + err.name;
          }
          res.query = {};
          for (const name of ['ambient-light-sensor', 'background-sync',
            'periodic-background-sync', 'top-level-storage-access',
            'background-fetch', 'pointer-lock', 'keyboard-lock']) {
            try {
              res.query[name] =
                (await navigator.permissions.query({ name })).state;
            } catch (err) {
              res.query[name] = 'throw:' + err.name;
            }
          }
          document.body.innerHTML =
            '<math><mi id="math-ctrl" href="/inner">x</mi></math>' +
            '<math><mi id="math-blank" href="/inner" ' +
            'target="_blank">y</mi></math>';
          return res;
        });
        assert.ok(out.disconnect === 'absent' ||
          out.disconnect ===
            'NetworkError: Error disconnecting account.',
          'disconnect is refused without a prompt: ' +
            out.disconnect);
        assert.equal(await promptVisible(page), false,
          'no permission prompt stands for disconnect');
        assert.equal(out.preventSilentAccess, 'resolved',
          'preventSilentAccess resolves as a no-op');
        assert.equal(out.preventSilentAccessIllegal, 'reject:TypeError',
          'preventSilentAccess keeps its brand check');
        assert.equal(out.query['ambient-light-sensor'], 'denied',
          'ambient-light-sensor query answers denied');
        for (const name of ['background-sync',
          'periodic-background-sync', 'top-level-storage-access',
          'background-fetch', 'pointer-lock', 'keyboard-lock']) {
          assert.equal(out.query[name], 'prompt',
            name + ' query answers the shell standing decision');
        }

        const mathFrame = await activeFrame(page);
        await mathFrame.locator('#math-ctrl')
          .click({ modifiers: ['Control'] });
        await waitForTabCount(page, 2);
        let tabs = await tabsInfo(page);
        assert.ok(tabs.some((t) => t.url === fixtureBase + '/inner'),
          'a ctrl-click on a MathML mi href opens a shell tab: ' +
            JSON.stringify(tabs.map((t) => t.url)));
        const blankFrame = await frameOf(page, tabs[0].id);
        await blankFrame.locator('#math-blank').click();
        await waitForTabCount(page, 3);
        tabs = await tabsInfo(page);
        assert.equal(
          tabs.filter((t) => t.url === fixtureBase + '/inner').length, 2,
          'a target=_blank MathML mi href opens a shell tab: ' +
            JSON.stringify(tabs.map((t) => t.url)));
        await assertNoDirect(direct, 600,
          'no NEW-T81 case reached the fixture origin directly');
      });
    });
  });

  it('NEW-T81b: style methods keep identity, facade fields survive delete, push variants stand apart', async () => {
    await withShellTest({ loadPath: '/p3' }, async (page) => {
      await withFailureArtifacts('NEW-T81b', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const res = {};
          const div = document.createElement('div');
          document.body.appendChild(div);
          res.styleIdentity =
            div.style.setProperty === div.style.setProperty &&
            div.style.getPropertyValue === div.style.getPropertyValue;
          res.computedIdentity =
            getComputedStyle(div).getPropertyValue ===
            getComputedStyle(div).getPropertyValue;
          const strictDelete = (obj, key) => {
            'use strict';
            try {
              delete obj[key];
              return 'deleted';
            } catch (err) {
              return err.name;
            }
          };
          if (typeof Notification === 'function') {
            const n = new Notification('probe-title');
            res.notificationDelete = strictDelete(n, 'title');
            res.notificationTitle = n.title;
            res.notificationCloseDelete = strictDelete(n, 'close');
            res.notificationClose = typeof n.close;
          }
          if (navigator.serviceWorker) {
            res.swDelete =
              strictDelete(navigator.serviceWorker, 'controller');
            res.swController = navigator.serviceWorker.controller;
            res.swRegisterDelete =
              strictDelete(navigator.serviceWorker, 'register');
            res.swRegister = typeof navigator.serviceWorker.register;
          }
          const pushTrue = await navigator.permissions.query(
            { name: 'push', userVisibleOnly: true });
          const pushTrueAgain = await navigator.permissions.query(
            { name: 'push', userVisibleOnly: true });
          res.pushSame = pushTrue === pushTrueAgain;
          try {
            const pushFalse = await navigator.permissions.query(
              { name: 'push', userVisibleOnly: false });
            res.pushFalse = pushFalse === pushTrue
              ? 'same-facade' : 'distinct:' + pushFalse.state;
          } catch (err) {
            res.pushFalse = 'reject:' + err.name;
          }
          return res;
        });
        assert.equal(out.styleIdentity, true,
          'a style declaration answers the same method each read');
        assert.equal(out.computedIdentity, true,
          'a computed declaration answers the same method each read');
        if (out.notificationTitle !== undefined) {
          assert.equal(out.notificationDelete, 'TypeError',
            'deleting a notification field is refused');
          assert.equal(out.notificationTitle, 'probe-title',
            'the field still reads after the delete attempt');
          assert.equal(out.notificationClose, 'function',
            'close still stands after the delete attempt');
        }
        if (out.swController !== undefined) {
          assert.equal(out.swDelete, 'TypeError',
            'deleting the SW controller is refused');
          assert.equal(out.swController, null,
            'the controller still reads null');
          assert.equal(out.swRegister, 'function',
            'register still stands after the delete attempt');
        }
        assert.equal(out.pushSame, true,
          'one push descriptor answers one status facade');
        assert.ok(out.pushFalse === 'reject:NotSupportedError' ||
          out.pushFalse.startsWith('distinct:'),
          'push without userVisibleOnly is not collapsed into ' +
            'the userVisibleOnly status: ' + out.pushFalse);
      });
    });
  });

  it('NEW-T82: streaming HTML insertion stands absent and a fullscreen keyboardLock is dropped', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T82', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const proxied = [];
        page.on('request', (req) => {
          if (req.url().includes('/sj/')) proxied.push(req.url());
        });
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {
            elementStream: typeof Element.prototype.streamHTMLUnsafe,
            elementAppend:
              typeof Element.prototype.streamAppendHTMLUnsafe,
            shadowStream: typeof ShadowRoot.prototype.streamHTMLUnsafe,
            shadowAppend:
              typeof ShadowRoot.prototype.streamAppendHTMLUnsafe,
            setUnsafe: typeof Element.prototype.setHTMLUnsafe,
          };
          /* A page feature-detecting the streaming form, as a
           * site that also serves Firefox does: with the form
           * absent it inserts through setHTMLUnsafe, whose
           * markup stands rewritten. */
          const box = document.createElement('div');
          box.id = 'stream-fallback-box';
          document.body.append(box);
          const markup = '<img id="stream-fallback-img" src="' +
            fixture + '/icon.png?stream-fallback=1" alt="">' +
            '<a id="stream-fallback-a" href="' + fixture +
            '/p2?stream-fallback=a">a</a>';
          if (typeof box.streamHTMLUnsafe === 'function') {
            res.route = 'stream';
            const writer = box.streamHTMLUnsafe().getWriter();
            await writer.write(markup);
            await writer.close();
          } else {
            res.route = 'setHTMLUnsafe';
            box.setHTMLUnsafe(markup);
          }
          const host = document.createElement('div');
          document.body.append(host);
          const root = host.attachShadow({ mode: 'open' });
          res.shadowRoute =
            typeof root.streamHTMLUnsafe === 'function'
              ? 'stream' : 'setHTMLUnsafe';
          if (res.shadowRoute === 'stream') {
            const writer = root.streamHTMLUnsafe().getWriter();
            await writer.write('<img src="' + fixture +
              '/icon.png?stream-fallback=shadow" alt="">');
            await writer.close();
          } else {
            root.setHTMLUnsafe('<img src="' + fixture +
              '/icon.png?stream-fallback=shadow" alt="">');
          }
          /* The fullscreen request a click makes, naming a
           * keyboard lock: the member is counted as it is read,
           * so a second read answering differently cannot
           * smuggle the lock past the judgement. */
          window.__fsKeyboardLockReads = 0;
          window.__fsResult = null;
          const button = document.createElement('button');
          button.id = 'fs-keyboard-lock';
          button.textContent = 'fullscreen';
          button.addEventListener('click', () => {
            const options = {
              navigationUI: 'auto',
              get keyboardLock() {
                window.__fsKeyboardLockReads++;
                return 'system';
              },
            };
            document.body.requestFullscreen(options).then(
              () => {
                window.__fsResult = 'resolved:' +
                  !!document.fullscreenElement;
              },
              (err) => {
                window.__fsResult = 'reject:' + err.name + ': ' +
                  err.message;
              });
          });
          document.body.append(button);
          await new Promise((r) => setTimeout(r, 600));
          return res;
        }, fixtureBase);
        assert.equal(out.elementStream, 'undefined',
          'Element streamHTMLUnsafe stands absent');
        assert.equal(out.elementAppend, 'undefined',
          'Element streamAppendHTMLUnsafe stands absent');
        assert.equal(out.shadowStream, 'undefined',
          'ShadowRoot streamHTMLUnsafe stands absent');
        assert.equal(out.shadowAppend, 'undefined',
          'ShadowRoot streamAppendHTMLUnsafe stands absent');
        assert.equal(out.setUnsafe, 'function',
          'setHTMLUnsafe stands as the fallback');
        assert.equal(out.route, 'setHTMLUnsafe',
          'the page falls back to setHTMLUnsafe');
        assert.equal(out.shadowRoute, 'setHTMLUnsafe',
          'the shadow tree falls back to setHTMLUnsafe');
        assert.ok(proxied.length >= 2,
          'the fallback images load through the proxy: ' +
            proxied.length);
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          for (const entry of raw) {
            if (!entry.attrs.id ||
                !entry.attrs.id.startsWith('stream-fallback-')) {
              continue;
            }
            for (const [name, value] of
              Object.entries(entry.attrs)) {
              assert.ok(!value.includes(fixtureBase),
                entry.attrs.id + ' ' + name +
                ' carries no plain real address: ' + value);
            }
          }
        }

        const fsFrame = await activeFrame(page);
        await fsFrame.click('#fs-keyboard-lock');
        await fsFrame.waitForFunction(
          () => window.__fsResult, null,
          { timeout: 15000, polling: 100 });
        const fs = await fsFrame.evaluate(async () => {
          const result = {
            result: window.__fsResult,
            reads: window.__fsKeyboardLockReads,
          };
          if (document.fullscreenElement) {
            await document.exitFullscreen().catch(() => {});
          }
          return result;
        });
        assert.equal(fs.result, 'resolved:true',
          'fullscreen enters with the keyboard lock dropped: ' +
            fs.result);
        assert.equal(fs.reads, 1,
          'the keyboardLock member is read once');
        assert.equal(await promptVisible(page), false,
          'no shell prompt stands for the dropped lock');
        await assertNoDirect(direct, 600,
          'no NEW-T82 case reached the fixture origin directly');
      });
    });
  });

  it('NEW-T83: a named sandboxed frame from execCommand insertHTML answers the facade at once', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T83', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const ed = document.createElement('div');
          ed.contentEditable = 'true';
          ed.innerHTML = '<p>edit</p>';
          document.body.append(ed);
          ed.focus();
          const sel = getSelection();
          sel.selectAllChildren(ed);
          sel.collapseToEnd();
          let inputStored = null;
          ed.addEventListener('input', () => {
            inputStored = window.execchild;
          });
          const other = fixture.replace('127.0.0.1', 'localhost');
          res.exec = document.execCommand('insertHTML', false,
            '<iframe sandbox="" name="execchild" src="' +
            other + '/p2"></iframe>');
          const sameTaskStored = window.execchild;
          res.iframe = !!ed.querySelector('iframe');
          await new Promise((r) => setTimeout(r, 900));
          const docOf = (value) => {
            try { return value.document.title; }
            catch (err) { return 'throw:' + err.name; }
          };
          res.inputDoc = docOf(inputStored);
          res.sameTaskDoc = docOf(sameTaskStored);
          res.laterDoc = docOf(window.execchild);
          return res;
        }, fixtureBase);
        assert.equal(out.exec, true, 'the insertHTML ran');
        assert.equal(out.iframe, true, 'the frame stands inserted');
        assert.equal(out.inputDoc, 'throw:SecurityError',
          'the input handler held the facade, not the real child');
        assert.equal(out.sameTaskDoc, 'throw:SecurityError',
          'the inserting script held the facade, not the real child');
        assert.equal(out.laterDoc, 'throw:SecurityError',
          'the named child stands judged after load');
        await assertNoDirect(direct, 600,
          'no NEW-T83 case reached the fixture origin directly');
      });
    });
  });

  it('NEW-T84: the favicon fetch names the declaring document as its initiator', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T84', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        await fetch(fixtureBase + '/compat-reset');
        await typeAddress(page, fixtureBase + '/favicon-headers-page');
        await atUrl(page, fixtureBase + '/favicon-headers-page');
        /* The favicon fetch does not land in Firefox in this
         * checkout at all (SEC-T8 stands failing there the
         * same way), so the recorded headers are judged where
         * the fetch runs. */
        if (browserEngineName() === 'chromium') {
          const recorded = await pollUntil(
            async () => (await (await fetch(
              fixtureBase + '/compat-state')).json()).headers
              .filter((h) => h.path.includes('case=favicon84')),
            (hits) => hits.length >= 1,
            { timeoutMs: 20000, message: 'the favicon fetch lands' },
          );
          const hit = recorded[0];
          assert.equal(hit.secFetchSite, 'same-origin',
            'the favicon fetch stands same-origin to its document');
          assert.equal(hit.referer, null,
            'the favicon fetch carries no referrer');
          assert.ok(hit.cookie && hit.cookie.includes('c-strict=fav84'),
            'the favicon fetch carries the site cookies: ' +
              hit.cookie);
        }
        await assertNoDirect(direct, 600,
          'no NEW-T84 case reached the fixture origin directly');
      });
    });
  });


  it('NEW-T85: meta og:url stands proxied, denylisted headers stand off', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T85', page, async () => {
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const make = (id, keyAttr, key, path) => {
              const meta = document.createElement('meta');
              meta.id = id;
              meta.setAttribute(keyAttr, key);
              meta.setAttribute('content', fixture + path);
              document.head.append(meta);
              return meta;
            };
            const og = make('t85-og-url', 'property', 'og:url',
              '/t85-og-canonical');
            const tw = make('t85-twitter-url', 'name',
              'twitter:url', '/t85-twitter-canonical');
            const holder = document.createElement('div');
            holder.innerHTML =
              '<meta id="t85-og-markup" property="og:url" ' +
              'content="' + fixture + '/t85-og-markup">';
            document.body.append(holder);
            await new Promise((r) => setTimeout(r, 300));
            res.ogRead = og.getAttribute('content');
            res.twRead = tw.getAttribute('content');
            res.markupRead = holder.querySelector('#t85-og-markup')
              .getAttribute('content');
            const answer = await fetch('/integrity-policy-page');
            res.status = answer.status;
            res.headers = {};
            for (const name of [
              'accept-ch', 'critical-ch', 'sourcemap',
              'x-sourcemap', 'server-timing',
              'cross-origin-opener-policy-report-only',
              'cross-origin-embedder-policy-report-only',
              'document-policy-report-only',
              'permissions-policy-report-only',
              'integrity-policy',
              'integrity-policy-report-only',
              'document-isolation-policy',
              'document-isolation-policy-report-only',
            ]) {
              res.headers[name] = answer.headers.get(name);
            }
            return res;
          }, fixtureBase);
          assert.equal(out.ogRead, fixtureBase + '/t85-og-canonical',
            'og:url reads back real');
          assert.equal(out.twRead,
            fixtureBase + '/t85-twitter-canonical',
            'twitter:url reads back real');
          assert.equal(out.markupRead,
            fixtureBase + '/t85-og-markup',
            'a markup og:url reads back real');
          assert.equal(out.status, 200, 'the header probe answers');
          for (const [name, value] of Object.entries(out.headers)) {
            assert.equal(value, null,
              name + ' stands off the proxied answer: ' + value);
          }
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const id of [
              't85-og-url', 't85-twitter-url', 't85-og-markup',
            ]) {
              const entry = raw.find((item) => item.attrs.id === id);
              assert.ok(entry, id + ' stands in the raw document');
              assert.ok(entry.attrs.content &&
                !entry.attrs.content.includes(fixtureBase),
                id + ' content carries no plain real address: ' +
                entry.attrs.content);
            }
          }
          await assertNoDirect(direct, 600,
            'no NEW-T85 case reached the fixture origin directly');
        });
      });
  });

  it('NEW-T86: cookie sync reaches no site script or standalone page', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, appBase, context }) => {
        await withFailureArtifacts('NEW-T86', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          /* A same-origin internal page opened outside the
           * shell, listening on the real container: it is no
           * cookie-sync recipient. */
          const standalone = await context.newPage();
          await standalone.goto(appBase + '/internal/version.html');
          /* In Chromium the page stands controlled and the
           * unfiltered broadcast reaches its listener; in
           * Firefox it stands uncontrolled and hears nothing
           * either way, so there the silence is the standing
           * shape and the about:blank child above is the
           * discriminating case. */
          await standalone.evaluate(() => {
            window.__t86msgs = [];
            navigator.serviceWorker.addEventListener('message',
              (e) => {
                try {
                  window.__t86msgs.push(JSON.stringify(e.data));
                } catch { window.__t86msgs.push('unserialisable'); }
              });
          });
          const out = await frame.evaluate(async (fixture) => {
            const res = { heard: {} };
            const wait = (ms) =>
              new Promise((r) => setTimeout(r, ms));
            const listen = (name, win) => {
              res.heard[name] = [];
              try {
                const sw = win.navigator.serviceWorker;
                if (!sw) {
                  res.heard[name].push('no-container');
                  return null;
                }
                sw.addEventListener('message', (e) => {
                  try {
                    res.heard[name].push(JSON.stringify(e.data));
                  } catch {
                    res.heard[name].push('unserialisable');
                  }
                });
                return sw;
              } catch (err) {
                res.heard[name].push('throw:' + err.name);
                return null;
              }
            };
            const mk = (setup) => new Promise((resolve) => {
              const f = document.createElement('iframe');
              f.onload = () => setTimeout(() => resolve(f), 200);
              document.body.appendChild(f);
              if (setup) setup(f);
            });
            /* The about:blank child, its container grabbed in
             * the same task that inserts it and again after
             * load: neither grab may hear the broadcast. A
             * cookie standing before the frame is made is the
             * one its jar copy carries. */
            document.cookie = 't86seed=1; path=/';
            const blank = document.createElement('iframe');
            document.body.appendChild(blank);
            listen('blankImmediate', blank.contentWindow);
            await wait(400);
            const blankSw = listen('blank', blank.contentWindow);
            res.blankController = blankSw
              ? String(blankSw.controller) : 'none';
            res.blankRegistrations = -1;
            if (blankSw) {
              try {
                res.blankRegistrations =
                  (await blankSw.getRegistrations()).length;
              } catch (err) {
                res.blankRegistrations = 'throw:' + err.name;
              }
            }
            let blankRegister = 'none';
            if (blankSw) {
              try {
                await blankSw.register('/t86-sw.js');
                blankRegister = 'resolved';
              } catch (err) { blankRegister = 'reject:' + err.name; }
            }
            res.blankRegister = blankRegister;
            /* The srcdoc child with its document named before
             * insertion, the shape whose jar the sync updates
             * in both engines. */
            const sd = await new Promise((resolve) => {
              const f = document.createElement('iframe');
              f.srcdoc = '<title>sd86</title>sd86';
              f.onload = () => setTimeout(() => resolve(f), 200);
              document.body.appendChild(f);
            });
            listen('srcdoc', sd.contentWindow);
            const blob = await mk((f) => {
              f.src = URL.createObjectURL(new Blob(
                ['<title>blob86</title>blob86'],
                { type: 'text/html' }));
            });
            listen('blob', blob.contentWindow);
            window.__t86blank = blank;
            window.__t86srcdoc = sd;
            /* Three cookie settings: another site's fetch
             * (HttpOnly among them), a document.cookie write
             * and a same-site fetch. */
            const other = fixture.replace('127.0.0.1', 'localhost');
            await fetch(other + '/compat-set-cookies?label=t86other');
            document.cookie = 't86doc=1; path=/';
            await fetch('/compat-set-cookies?label=t86same');
            await wait(900);
            res.cookie = document.cookie;
            res.blankCookie = blank.contentWindow.document.cookie;
            res.srcdocCookie = sd.contentWindow.document.cookie;
            return res;
          }, fixtureBase);
          for (const [name, msgs] of Object.entries(out.heard)) {
            assert.deepEqual(
              msgs.filter((m) => m.includes('t86') ||
                m.includes('$controller$setCookie') ||
                m.includes('127.0.0.1') || m.includes('localhost')),
              [], name + ' hears no cookie sync: ' + msgs.join(' | '));
          }
          assert.equal(out.blankController, 'null',
            'the about:blank child has no service-worker controller');
          assert.equal(out.blankRegistrations, 0,
            'the about:blank child lists no registrations');
          assert.match(out.blankRegister, /^reject:/,
            'the about:blank child cannot register a worker: ' +
              out.blankRegister);
          assert.match(out.cookie, /c-default=t86same/,
            'the document reads the same-site cookie: ' + out.cookie);
          assert.match(out.cookie, /t86doc=1/,
            'the document reads its own cookie: ' + out.cookie);
          assert.ok(!out.cookie.includes('c-httponly'),
            'document.cookie holds no HttpOnly cookie: ' + out.cookie);
          assert.match(out.blankCookie, /t86seed=1/,
            'the about:blank child reads the cookie standing ' +
              'when its frame was made: ' + out.blankCookie);
          assert.match(out.srcdocCookie, /c-default=t86same/,
            'the srcdoc child reads the fetched cookie: ' +
              out.srcdocCookie);
          const standaloneMsgs = await standalone.evaluate(
            () => window.__t86msgs);
          assert.deepEqual(
            standaloneMsgs.filter((m) => m.includes('t86') ||
              m.includes('$controller$setCookie')),
            [], 'the standalone page hears no cookie sync: ' +
              standaloneMsgs.join(' | '));
          /* A cookie another tab sets reaches the first tab's
           * document and its srcdoc child. The about:blank
           * child's jar stands as the copy taken when its
           * frame was made, so it does not reach that child,
           * as a cookie set after its making in its own tab
           * does not either. */
          await typeAddress(page, fixtureBase + '/p2', { alt: true });
          await waitForTabCount(page, 2);
          await atUrl(page, fixtureBase + '/p2');
          const frame2 = await activeFrame(page);
          await frame2.evaluate(() => {
            document.cookie = 't86tab2=1; path=/';
          });
          const reflected = await pollUntil(
            () => frame.evaluate(() => ({
              cookie: document.cookie,
              blank: window.__t86blank.contentWindow.document.cookie,
              srcdoc:
                window.__t86srcdoc.contentWindow.document.cookie,
            })),
            (v) => v.cookie.includes('t86tab2=1') &&
              v.srcdoc.includes('t86tab2=1'),
            { timeoutMs: 15000,
              message: 'the other tab cookie reaches tab one' });
          assert.match(reflected.cookie, /t86tab2=1/,
            'the other tab cookie reaches the document');
          assert.ok(!reflected.blank.includes('t86tab2=1'),
            'the about:blank jar stands as its creation copy: ' +
              reflected.blank);
          /* A controller init posted from the standalone page,
           * naming the live tab controller's own prefix and
           * id, replaces nothing: the proxied fetch after it
           * still answers. */
          const tabFrameUrl = frame.url();
          const prefix = new URL(tabFrameUrl).pathname
            .split('/').slice(0, 3).join('/') + '/';
          const controllerId = prefix.split('/')[2];
          await standalone.evaluate(async ({ prefix: p, id }) => {
            const channel = new MessageChannel();
            const registration =
              await navigator.serviceWorker.getRegistration();
            registration.active.postMessage(
              { $controller$init: { prefix: p, id } },
              [channel.port2]);
          }, { prefix, id: controllerId });
          const afterSpoof = await frame.evaluate(async () => {
            try {
              const answer = await fetch(
                '/compat-set-cookies?label=t86after',
                { signal: AbortSignal.timeout(8000) });
              return answer.status + ':' + document.cookie;
            } catch (err) {
              return 'throw:' + err.name;
            }
          });
          assert.match(afterSpoof, /^200:/,
            'the proxied fetch answers after the spoofed init: ' +
              afterSpoof);
          assert.match(afterSpoof, /c-default=t86after/,
            'cookie sync stands after the spoofed init: ' +
              afterSpoof);
          await standalone.close();
          await assertNoDirect(direct, 600,
            'no NEW-T86 case reached the fixture origin directly');
        });
      });
  });

  it('NEW-T87: pageswap activation names the real address same-site and stands null cross-site', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T87', page, async () => {
          const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
          const arm = async (key) => {
            const frame = await activeFrame(page);
            return frame.evaluate((storageKey) => {
              localStorage.removeItem(storageKey);
              addEventListener('pageswap', (event) => {
                const activation = event.activation;
                localStorage.setItem(storageKey, JSON.stringify(
                  activation ? {
                    from: activation.from && activation.from.url,
                    entry: activation.entry && activation.entry.url,
                  } : null));
              });
              return typeof PageSwapEvent;
            }, key);
          };
          const read = async (key) => {
            const frame = await activeFrame(page);
            return frame.evaluate(
              (storageKey) => localStorage.getItem(storageKey), key);
          };
          const supported = await arm('t87-same');
          await typeAddress(page, fixtureBase + '/p3');
          await atUrl(page, fixtureBase + '/p3');
          if (browserEngineName() !== 'chromium') {
            /* Only an engine without pageswap may stand
             * empty here, and it must stand empty for the
             * whole window, not at one read: the null is
             * that engine's stated shape, named as such. */
            await assertStable(() => read('t87-same'), {
              windowMs: 1500,
              expected: null,
              message: 'no pageswap record stands on ' +
                browserEngineName() +
                ', which does not fire the event',
            });
            return;
          }
          /* Chromium fires pageswap on a same-site
           * cross-document navigation, so the record must
           * arrive: an empty read is a failure, not a pass. */
          assert.equal(supported, 'function',
            'Chromium carries PageSwapEvent');
          const sameRaw = await pollUntil(
            () => read('t87-same'),
            (value) => value !== null,
            { timeoutMs: 10000,
              message: 'a same-site pageswap record arrives ' +
                'on Chromium' });
          const same = JSON.parse(sameRaw);
          assert.ok(same, 'a same-site activation stands: ' + sameRaw);
          assert.equal(same.from, fixtureBase + '/',
            'the activation from address reads real');
          assert.equal(same.entry, fixtureBase + '/p3',
            'the activation entry address reads real');
          await arm('t87-cross');
          await typeAddress(page, otherBase + '/p3');
          await atUrl(page, otherBase + '/p3');
          await typeAddress(page, fixtureBase + '/p3');
          await atUrl(page, fixtureBase + '/p3');
          const crossRaw = await pollUntil(
            () => read('t87-cross'),
            (value) => value !== null,
            { timeoutMs: 10000,
              message: 'a cross-site pageswap record arrives ' +
                'on Chromium' });
          assert.equal(crossRaw, 'null',
            'a cross-site activation stands null, naming no ' +
            'destination: ' + crossRaw);
        });
      });
  });
});
