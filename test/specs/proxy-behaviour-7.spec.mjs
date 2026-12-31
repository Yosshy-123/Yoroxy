/*
 * Proxied-page behaviour coverage, part 7 (the spec
 * is split across files so each fits the runner's
 * per-file budget):
 *   NEW-T88  a javascript: iframe or frame src - property,
 *            setAttribute in any scheme spelling the URL
 *            parser reads, innerHTML, a shadow tree, a
 *            DOMParser document adopted, a template clone,
 *            execCommand insertHTML, a srcdoc child and a
 *            frameset frame - stands taken off the element
 *            and runs nothing, the page reading its own
 *            address back; an object data and an embed src
 *            in that form load nothing the same way. An
 *            iframe allow list naming a real origin stands
 *            with that origin as 'src' in the raw attribute
 *            and reads back as written, however it was set.
 *            A permission element a script creates is
 *            taken off synchronously as it is inserted, so
 *            a same-task click or autolocate takes nothing
 *            and no prompt shows.
 *            No case reaches the fixture origin directly.
 *   NEW-T89  a blob module worker's relative static import
 *            resolves against the site the blob names - an
 *            existing module runs, a missing one fails
 *            through the proxy - and neither it nor a data:
 *            module worker's relative import failure leaves
 *            a later dedicated worker's or blob child
 *            document's dynamic import, or a later module
 *            worker's static import, loading the real
 *            address directly.
 *   NEW-T90  the beforeunload report the shell holds matches
 *            the handlers the tab's top document actually
 *            has: a capture registration stands through a
 *            bubble removal and leaves on its own removal, a
 *            once handler leaves after it fires and a once
 *            handler removed by its own identity never
 *            fires, a signal handler leaves on abort and an
 *            already-aborted signal registers nothing, a
 *            body attribute handler stands and leaves, a
 *            nested frame's handler is not reported, and
 *            delete / assignment / defineProperty on
 *            window.addEventListener, removeEventListener
 *            and onbeforeunload cannot drop the tracking
 *            (the three stand as locked own properties, the
 *            price recorded in the patch). The
 *            clipboardchange, XR devicechange and Bluetooth
 *            availabilitychanged events are held as the
 *            device connect events are, navigator.ink and
 *            navigator.virtualKeyboard stand removed, and
 *            permissions.query answers prompt for
 *            clipboard-write, as the worker form does.
 *   NEW-T91  a listener registration keeps the browser's
 *            (type, listener, capture) identity through the
 *            event wrapper - a duplicate add, a differing
 *            passive or once included, fires once, a removal
 *            naming the other capture removes nothing, and a
 *            once or signal registration leaves no stale
 *            entry behind - in the page, on a PermissionStatus
 *            facade (whose onchange stands null) and inside
 *            dedicated and shared workers, whose performance
 *            entries name the site on the toJSON route too; a
 *            duplicate beforeunload registration fires and
 *            reports once, a signal handler aborted and
 *            registered again is a fresh entry, the
 *            onbeforeunload handler stands registered
 *            natively and a body attribute handler reads back
 *            through it; a cross-origin frame facade, a
 *            window.open handle and an opener facade carry no
 *            readable real origin and stand in the shape
 *            their origin relation gives a browser's window
 *            (readable same-origin, cross-origin otherwise),
 *            an exact targetOrigin still
 *            delivering both ways and another origin not; an
 *            AudioContext sinkId this document never handed
 *            out is refused as setSinkId refuses it; and
 *            unregisterProtocolHandler is judged as
 *            registerProtocolHandler is.
 *   NEW-T93  a mediaDevices devicechange is held until the
 *            device list's document allowance stands and
 *            reaches the page after it; a synthetic
 *            gamepadconnected with no gamepad present is held
 *            and asks for nothing; a watchPosition timeout
 *            covers the wait for the shell, the denial after
 *            it standing as a second error; a PermissionStatus
 *            facade follows a shell decision for its feature
 *            in this document, change event included; a
 *            PaymentRequest detail is snapshotted whatever
 *            Symbol.hasInstance, then or prototype the page
 *            gives it, so a URL-form modifier's host is named
 *            in the prompt or the modifier never reaches the
 *            native request; and a background tab's dialog
 *            stands suppressed under a document.hidden the
 *            page defines.
 *   NEW-T97  a replaced Promise cannot forge a permission
 *            decision (PERM-T29); an execCommand rewrite that
 *            meets a throwing createElement / getSelection
 *            never re-runs the original command with the real
 *            address; a named cross-site iframe inserted from
 *            a custom-element reaction answers the judged
 *            facade in the same task and through a saved
 *            reference; a link or form whose planning meets a
 *            throwing own localName, and a detached link
 *            claiming isConnected, open shell tabs, never a
 *            real page; a permission element with a spoofed
 *            localName and a no-op remove is still taken off;
 *            a worker transport token is not handed to a
 *            replaced Worker / MessagePort postMessage; and a
 *            dictionary member getter is read once. No case
 *            reaches the fixture origin directly.
 *   NEW-T100  a style declaration's methods run on the
 *            declaration (inline, computed, rule and SVG,
 *            extracted included); a sandboxed frame's tokens
 *            stand collected whatever getAttribute /
 *            hasAttribute the parent page replaced them with,
 *            so its pop-up stays blocked; a split Typed OM
 *            address is still refused after the page deletes
 *            CSSVariableReferenceValue; an embed load's
 *            internal fetch is not handed to a fetch the page
 *            replaced; and an escaped CSS address is judged
 *            under a replaced parseInt. No case reaches the
 *            fixture origin directly.
 *   NEW-T102  a download, embed and object load whose fetch
 *            answers non-OK report the failure - the download
 *            toast, an error event on each element - with no
 *            unhandled rejection standing, and a failed
 *            media-session artwork fetch drops the artwork
 *            without standing in the way of setting it again.
 *            No case reaches the fixture origin directly.
 *   NEW-T103  a deeply nested cssText assignment overflows
 *            synchronously on the assignment's own stack, as a
 *            background assignment of the same value does,
 *            storing nothing and leaving the tab alive, while
 *            an ordinary cssText address loads through the
 *            proxy and reads back real; a Notification whose
 *            icon, body or action icon cannot convert to a
 *            string throws from the constructor as natively;
 *            and a dragstart whose page handler replaced
 *            clearData with a throwing stand-in still loses
 *            its DownloadURL entry. No case reaches the
 *            fixture origin directly.
 *   NEW-T104  a value answering differently on a second
 *            conversion - an execCommand command, a
 *            processing-instruction target and offset, a
 *            meta http-equiv name and namespace, a Typed OM
 *            and setProperty property name - and a value
 *            that is no string until conversion at the CSS
 *            entry points stand judged on the one
 *            conversion, loading through the proxy and
 *            reading back real. No case reaches the fixture
 *            origin directly.
 *   NEW-T105  an external-scheme form rewritten while its
 *            confirmation stands is planned again on the
 *            answer: a _blank http(s) rewrite opens a shell
 *            tab, another unknown scheme asks its own
 *            confirmation, and no real page opens.
 *   NEW-T106  a dialog whose message conversion opens a
 *            tab in front of its own is suppressed, as a
 *            background tab's dialog is.
 *   NEW-T109  a page looping synthetic clicks on download
 *            links saves only the per-tab rate limit's worth,
 *            recorded and announced, with the excess refused
 *            and warned about; a trusted click past the filled
 *            limit still saves, recorded as before.
 *   NEW-T110  clearWatch on a wrong receiver throws Illegal
 *            invocation, known id or not, and leaves the watch
 *            standing for the right receiver to clear.
 *   NEW-T111  a beforeunload Close anyway answered after the
 *            tab navigated closes nothing: to an unguarded
 *            page it simply stands, to another guarded page
 *            the question is asked again, and that fresh
 *            answer, the tab unchanged, closes it.
 *   NEW-T112  a load-timeout Retry answered after the tab
 *            navigated to a page that loaded reloads nothing,
 *            and the same Retry with the tab unchanged reloads
 *            it; history.length counts the shell tab's entries
 *            (the New Tab page included) through a navigation
 *            and a pushState, and a tab reusing a closed tab's
 *            frame counts its own entries, not the closed
 *            tab's. No case reaches the fixture origin
 *            directly.
 *   NEW-T119 HTML-in-Canvas (drawElementImage on both 2D
 *            contexts, captureElementImage), remote playback
 *            (the RemotePlayback constructor, a medium's
 *            remote, the WebKit playback target picker) and
 *            the shell origin's installed-app state
 *            (getInstalledRelatedApps, launchQueue,
 *            crashReport) stand removed, while ordinary
 *            canvas drawing and media stand and the
 *            fingerprint surface answers natively. An SVG
 *            link's ping and an image's lowsrc set through
 *            their properties stand taken off / proxied at
 *            once, reading back as written, and the ping
 *            still goes through the proxy on click. No case
 *            reaches the fixture origin directly.
 *   NEW-T120 a DownloadURL entry is refused where it is
 *            written - a window dragstart handler registered
 *            after the scrub, an ondragstart assigned on the
 *            window, any letter case, and the Firefox
 *            file-promise-url type where mozSetDataAt stands -
 *            while ordinary drag types stand; an SVG class
 *            and target written through baseVal stand as
 *            written with identity, instanceof and a live
 *            animVal, an href baseVal reading back real as
 *            before; navigator.vibrate stands removed with
 *            managed, ink and virtualKeyboard, smartCard
 *            absent as the browser leaves it; the legacy
 *            dynsrc, applet archive/codeBase and object
 *            classId properties carry no IDL and set no
 *            attribute; and the CSS image() / cross-fade()
 *            string forms and typed attr() load nothing,
 *            a -webkit-cross-fade url() loading through the
 *            proxy where the browser carries it. No case
 *            reaches the fixture origin directly.
  */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';
import {
  assertNoDirect,
  focusEditorEnd,
  makeEditor,
  rawAttrEntries,
  watchDirect,
} from '../support/proxy-behaviour.mjs';
import {
  decide,
  promptVisible,
} from '../support/permission-dialog.mjs';

describe('proxied-page behaviour', () => {
  it('NEW-T88: a javascript: frame src stands taken off, allow origins stand as src, created permission elements are taken off on insertion', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T88', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async (fixture) => {
            const res = { routes: {} };
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            /* A javascript: address whose string result is a
             * document: left standing, that document runs
             * unpatched on the proxy origin - the marker, the
             * shell storage and a direct import included. */
            const jsUrl = (name, prefix) => (prefix || 'javascript:') +
              JSON.stringify('<h1>jsdoc-' + name + '</h1><script>' +
                'parent.__t88_' + name + ' = 1;' +
                'imp' + 'ort(' + JSON.stringify(
                  fixture + '/probe-module.js?t88=' + name) +
                ').catch(() => {});</script>');
            const record = async (name, el, attrName) => {
              await wait(450);
              res.routes[name] = {
                marker: window['__t88_' + name],
                readback: el
                  ? el.getAttribute(attrName || 'src') : null,
                doc: el && el.contentDocument &&
                  el.contentDocument.body
                  ? el.contentDocument.body.textContent : null,
              };
            };

            const prop = document.createElement('iframe');
            prop.id = 't88-prop';
            document.body.append(prop);
            prop.src = jsUrl('prop', ' javascript:');
            await record('prop', prop);

            const attr = document.createElement('iframe');
            attr.id = 't88-attr';
            document.body.append(attr);
            attr.setAttribute('src',
              jsUrl('attr', '\x01JaVa\tscript:'));
            await record('attr', attr);

            const holder = document.createElement('div');
            document.body.append(holder);
            holder.innerHTML = '<iframe id="t88-html" src="' +
              jsUrl('html').replace(/"/g, '&quot;') + '"></iframe>';
            await record('html', holder.querySelector('#t88-html'));

            const host = document.createElement('div');
            document.body.append(host);
            const root = host.attachShadow({ mode: 'open' });
            root.innerHTML = '<iframe id="t88-shadow" src="' +
              jsUrl('shadow').replace(/"/g, '&quot;') +
              '"></iframe>';
            await record('shadow',
              root.querySelector('#t88-shadow'));

            const parsed = new DOMParser().parseFromString(
              '<iframe id="t88-parsed" src="' +
              jsUrl('parsed').replace(/"/g, '&quot;') +
              '"></iframe>', 'text/html');
            const adopted = document.adoptNode(
              parsed.querySelector('#t88-parsed'));
            document.body.append(adopted);
            await record('parsed', adopted);

            const tpl = document.createElement('template');
            tpl.innerHTML = '<iframe id="t88-template" src="' +
              jsUrl('template').replace(/"/g, '&quot;') +
              '"></iframe>';
            const clone = tpl.content.firstElementChild
              .cloneNode(true);
            document.body.append(clone);
            await record('template', clone);

            const ed = document.createElement('div');
            ed.id = 't88-editor';
            ed.contentEditable = 'true';
            ed.textContent = 'start ';
            document.body.append(ed);
            ed.focus();
            const sel = getSelection();
            sel.selectAllChildren(ed);
            sel.collapseToEnd();
            document.execCommand('insertHTML', false,
              '<iframe id="t88-exec" src="' +
              jsUrl('exec').replace(/"/g, '&quot;') +
              '"></iframe>');
            await record('exec', ed.querySelector('#t88-exec'));

            const srcdoc = document.createElement('iframe');
            srcdoc.id = 't88-srcdoc';
            srcdoc.srcdoc = '<iframe id="t88-srcdoc-child" src="' +
              jsUrl('srcdoc').replace(/"/g, '&quot;') +
              '"></iframe>';
            document.body.append(srcdoc);
            await wait(600);
            res.routes.srcdoc = {
              marker: window.__t88_srcdoc,
              readback: srcdoc.contentDocument &&
                srcdoc.contentDocument
                  .querySelector('#t88-srcdoc-child')
                  ? srcdoc.contentDocument
                    .querySelector('#t88-srcdoc-child')
                    .getAttribute('src')
                  : null,
            };

            const frameEl = document.createElement('frame');
            frameEl.id = 't88-frame';
            document.body.append(frameEl);
            frameEl.src = jsUrl('frame', 'JAVASCRIPT:');
            await record('frame', frameEl);

            const frameset = document.createElement('iframe');
            frameset.id = 't88-frameset';
            frameset.srcdoc = '<frameset><frame id="t88-fs-frame" ' +
              'src="' + jsUrl('frameset').replace(/"/g, '&quot;') +
              '"></frameset>';
            document.body.append(frameset);
            await wait(600);
            res.routes.frameset = {
              marker: window.__t88_frameset,
              readback: frameset.contentDocument &&
                frameset.contentDocument
                  .querySelector('#t88-fs-frame')
                  ? frameset.contentDocument
                    .querySelector('#t88-fs-frame')
                    .getAttribute('src')
                  : null,
            };

            const object = document.createElement('object');
            object.id = 't88-object';
            document.body.append(object);
            object.data = jsUrl('object');
            await record('object', object, 'data');
            const embed = document.createElement('embed');
            embed.id = 't88-embed';
            document.body.append(embed);
            embed.src = jsUrl('embed');
            await record('embed', embed);

            /* The allow list: a real origin stands as 'src'
             * raw and reads back as written, by markup, by
             * property and by setAttribute alike. */
            const allowHolder = document.createElement('div');
            document.body.append(allowHolder);
            allowHolder.innerHTML = '<iframe id="t88-allow-html" ' +
              'allow="camera ' + fixture + '; autoplay \'self\' ' +
              fixture + '; fullscreen *"></iframe>';
            const allowHtml =
              allowHolder.querySelector('#t88-allow-html');
            res.allowHtml = {
              attr: allowHtml.getAttribute('allow'),
              prop: allowHtml.allow,
            };
            const allowEl = document.createElement('iframe');
            allowEl.id = 't88-allow';
            document.body.append(allowEl);
            allowEl.allow = 'microphone ' + fixture;
            res.allowProp = {
              attr: allowEl.getAttribute('allow'),
              prop: allowEl.allow,
            };
            allowEl.setAttribute('allow',
              'geolocation ' + fixture + ' \'none\'');
            res.allowAttr = {
              attr: allowEl.getAttribute('allow'),
              prop: allowEl.allow,
            };

            /* A permission element is taken off as the
             * insertion returns: never connected in the
             * inserting task, taking no click and no
             * autolocate. */
            res.permission = {};
            for (const tag of ['camera', 'geolocation']) {
              const el = document.createElement(tag);
              const events = [];
              for (const type of ['stream', 'location',
                'promptaction', 'promptdismiss']) {
                el.addEventListener(type, () => events.push(type));
              }
              if (tag === 'geolocation') {
                el.setAttribute('autolocate', '');
              }
              document.body.append(el);
              const syncConnected = el.isConnected;
              el.click();
              await wait(300);
              res.permission[tag] = {
                localName: el.localName,
                namespaceURI: el.namespaceURI,
                ctor: el.constructor && el.constructor.name,
                syncConnected,
                connected: el.isConnected,
                events,
              };
              el.remove();
            }
            const nsEl = document.createElementNS(
              'http://www.w3.org/1999/xhtml', 'microphone');
            document.body.append(nsEl);
            await wait(200);
            res.permission.ns = {
              localName: nsEl.localName,
              namespaceURI: nsEl.namespaceURI,
              connected: nsEl.isConnected,
            };
            nsEl.remove();
            return res;
          }, fixtureBase);

          for (const [name, route] of Object.entries(out.routes)) {
            assert.equal(route.marker, undefined,
              'the ' + name + ' javascript: document runs ' +
              'nothing: ' + JSON.stringify(route));
            assert.ok(!String(route.doc).includes('jsdoc-'),
              'the ' + name + ' frame holds no javascript: ' +
              'document: ' + route.doc);
            assert.ok(
              /j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/i
                .test(String(route.readback)),
              'the ' + name + ' address reads back as ' +
              'written: ' + route.readback);
          }
          assert.equal(out.allowHtml.attr,
            'camera ' + fixtureBase + '; autoplay \'self\' ' +
            fixtureBase + '; fullscreen *',
            'a markup allow list reads back as written');
          assert.equal(out.allowHtml.prop, out.allowHtml.attr,
            'the allow property reads the markup form back');
          assert.deepEqual(out.allowProp, {
            attr: 'microphone ' + fixtureBase,
            prop: 'microphone ' + fixtureBase,
          }, 'an allow property assignment reads back');
          assert.deepEqual(out.allowAttr, {
            attr: 'geolocation ' + fixtureBase + ' \'none\'',
            prop: 'geolocation ' + fixtureBase + ' \'none\'',
          }, 'an allow setAttribute reads back');
          for (const tag of ['camera', 'geolocation']) {
            const el = out.permission[tag];
            assert.equal(el.localName, tag,
              'a created ' + tag + ' keeps its name');
            assert.equal(el.syncConnected, false,
              'a created ' + tag + ' is taken off as the ' +
              'insertion returns');
            assert.equal(el.connected, false,
              'a created ' + tag + ' does not stand');
            assert.deepEqual(el.events, [],
              'a created ' + tag + ' takes no click or ' +
              'autolocate: ' + el.events);
          }
          assert.equal(out.permission.ns.connected, false,
            'an XHTML-namespace microphone is taken off ' +
            'the same way');
          assert.equal(await promptVisible(page), false,
            'no shell prompt was shown for any of it');

          /* The raw attributes the browser holds: no frame
           * stands with a javascript: src or data at all,
           * and no allow list names the real origin. */
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const id of ['t88-prop', 't88-attr', 't88-html',
              't88-shadow', 't88-parsed', 't88-template',
              't88-exec', 't88-srcdoc-child', 't88-frame',
              't88-fs-frame', 't88-embed']) {
              const entry = raw.find(
                (item) => item.attrs.id === id);
              assert.ok(entry, '#' + id + ' stands raw');
              assert.equal(entry.attrs.src, undefined,
                '#' + id + ' stands with no src attribute: ' +
                JSON.stringify(entry.attrs));
            }
            const objectEntry = raw.find(
              (item) => item.attrs.id === 't88-object');
            assert.ok(objectEntry, '#t88-object stands raw');
            assert.equal(objectEntry.attrs.data, undefined,
              '#t88-object stands with no data attribute: ' +
              JSON.stringify(objectEntry.attrs));
            const allowRaw = raw.find(
              (item) => item.attrs.id === 't88-allow-html');
            assert.equal(allowRaw.attrs.allow,
              'camera \'src\'; autoplay \'self\' \'src\'; ' +
              'fullscreen *',
              'a markup allow list stands with the origin ' +
              'as src: ' + allowRaw.attrs.allow);
            const allowElRaw = raw.find(
              (item) => item.attrs.id === 't88-allow');
            assert.equal(allowElRaw.attrs.allow,
              'geolocation \'src\' \'none\'',
              'a set allow list stands with the origin as ' +
              'src: ' + allowElRaw.attrs.allow);
            for (const entry of raw) {
              for (const [name, value] of
                Object.entries(entry.attrs)) {
                assert.ok(
                  !/javascript:/i.test(value) ||
                    name.startsWith('scramjet-attr-'),
                  'no raw ' + name + ' names a javascript: ' +
                  'address: ' + value.slice(0, 120));
              }
            }
          }
          await assertNoDirect(direct, 600,
            'no NEW-T88 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

  it('NEW-T89: a blob module worker relative import resolves through the proxy and poisons nothing after it', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T89', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const blobUrl = (code, type) =>
              URL.createObjectURL(new Blob([code],
                { type: type || 'text/javascript' }));
            const runWorker = (url, opts) => new Promise(
              (resolve) => {
                let worker;
                try {
                  worker = new Worker(url, opts);
                } catch (err) {
                  resolve('ctor:' + err.name);
                  return;
                }
                const timer = setTimeout(
                  () => resolve('timeout'), 8000);
                worker.onmessage = (event) => {
                  clearTimeout(timer);
                  resolve(event.data);
                };
                worker.onerror = () => {
                  clearTimeout(timer);
                  resolve('error');
                };
              });
            const dynWorker = (label) => runWorker(blobUrl(
              'imp' + 'ort(' + JSON.stringify(
                fixture + '/probe-module.js?dyn=' + label) +
              ').then(() => postMessage("ok"))' +
              '.catch((e) => postMessage("err:" + e.message));'));
            const blobDocDyn = async (label) => {
              const el = document.createElement('iframe');
              el.src = blobUrl('<script type="module">' +
                'imp' + 'ort(' + JSON.stringify(
                  fixture + '/probe-module.js?doc=' + label) +
                ').then(() => parent.__t89Doc = "ok")' +
                '.catch((e) => parent.__t89Doc = ' +
                '"err:" + e.message);</script>', 'text/html');
              document.body.append(el);
              await wait(1500);
              const value = window.__t89Doc;
              window.__t89Doc = undefined;
              el.remove();
              return value;
            };
            res.beforeWorker = await dynWorker('before');
            res.beforeDoc = await blobDocDyn('before');
            /* The relative import names a module at the
             * site the blob names, as a relative address in
             * a blob worker resolves there. */
            res.relExisting = await runWorker(blobUrl(
              'imp' + 'ort "./probe-module.js";' +
              'postMessage("ran");'), { type: 'module' });
            res.relMissing = await runWorker(blobUrl(
              'imp' + 'ort "./missing-t89.js";' +
              'postMessage("ran");'), { type: 'module' });
            await wait(300);
            res.afterWorker = await dynWorker('after');
            res.afterDoc = await blobDocDyn('after');
            res.afterStatic = await runWorker(blobUrl(
              'imp' + 'ort ' + JSON.stringify(
                fixture + '/probe-module.js?static=after') +
              ';postMessage("ran");'), { type: 'module' });
            res.dataRelMissing = await runWorker(
              'data:text/javascript,' + encodeURIComponent(
                'imp' + 'ort "./missing-t89.js";'),
              { type: 'module' });
            await wait(300);
            res.afterDataWorker = await dynWorker('after-data');
            res.afterDataDoc = await blobDocDyn('after-data');
            return res;
          }, fixtureBase);
          assert.equal(out.beforeWorker, 'ok',
            'a dynamic import in a dedicated worker loads ' +
            'through the proxy before: ' + out.beforeWorker);
          assert.equal(out.beforeDoc, 'ok',
            'a dynamic import in a blob child document ' +
            'loads through the proxy before: ' +
            out.beforeDoc);
          assert.equal(out.relExisting, 'ran',
            'a relative static import in a blob module ' +
            'worker runs: ' + out.relExisting);
          assert.equal(out.relMissing, 'error',
            'a missing relative static import fails: ' +
            out.relMissing);
          assert.equal(out.afterWorker, 'ok',
            'a dynamic import in a dedicated worker still ' +
            'loads through the proxy after: ' +
            out.afterWorker);
          assert.equal(out.afterDoc, 'ok',
            'a dynamic import in a blob child document ' +
            'still loads through the proxy after: ' +
            out.afterDoc);
          assert.equal(out.afterStatic, 'ran',
            'a static import in a later module worker ' +
            'still runs: ' + out.afterStatic);
          assert.equal(out.dataRelMissing, 'error',
            'a data: module worker relative import fails: ' +
            out.dataRelMissing);
          assert.equal(out.afterDataWorker, 'ok',
            'a dynamic import still loads through the ' +
            'proxy after the data: failure: ' +
            out.afterDataWorker);
          assert.equal(out.afterDataDoc, 'ok',
            'a blob child dynamic import still loads ' +
            'through the proxy after the data: failure: ' +
            out.afterDataDoc);
          await assertNoDirect(direct, 600,
            'no NEW-T89 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

  it('NEW-T90: beforeunload report matches the real handlers, device-change events stand held', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T90', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const present = () => page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().beforeUnload);
        const seen = {};
        const phase = async (name, fn) => {
          seen[name] = await frame.evaluate(fn);
          seen[name + 'Present'] = await present();
        };

        /* Held events, removed properties and the query answer,
         * read before any beforeunload phase touches the
         * window's own properties. */
        const held = await frame.evaluate(async () => {
          const res = { counts: {}, present: {} };
          const targets = [
            ['clipboardchange', navigator.clipboard,
              'onclipboardchange'],
            ['devicechange', navigator.xr, 'ondevicechange'],
            ['availabilitychanged', navigator.bluetooth,
              'onavailabilitychanged'],
          ];
          for (const [type, target, handler] of targets) {
            res.present[type] = !!target;
            res.counts[type] = 0;
            if (!target) continue;
            target.addEventListener(type, () => {
              res.counts[type] += 1;
            });
            try {
              target[handler] = () => { res.counts[type] += 10; };
            } catch (err) { /* no handler property stands */ }
            target.dispatchEvent(new Event(type));
          }
          res.ink = typeof navigator.ink;
          res.virtualKeyboard = typeof navigator.virtualKeyboard;
          try {
            res.clipboardWriteQuery = (await navigator.permissions
              .query({ name: 'clipboard-write' })).state;
          } catch (err) {
            res.clipboardWriteQuery = 'throw:' + err.name;
          }
          return res;
        });

        await phase('baseline', async () => {
          window.__t90 = { counts: {} };
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('captureAdd', async () => {
          const t = window.__t90;
          t.counts.capture = 0;
          t.captureFn = () => { t.counts.capture += 1; };
          window.addEventListener('beforeunload', t.captureFn, true);
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('captureMismatchRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.captureFn,
            false);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.capture;
        });
        await phase('captureRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.captureFn,
            true);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.capture;
        });
        await phase('bothCapturesAdd', async () => {
          const t = window.__t90;
          t.counts.both = 0;
          t.bothFn = () => { t.counts.both += 1; };
          window.addEventListener('beforeunload', t.bothFn, true);
          window.addEventListener('beforeunload', t.bothFn, false);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.both;
        });
        await phase('bothCapturesOneRemoved', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.bothFn,
            true);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.both;
        });
        await phase('bothCapturesRemoved', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.bothFn,
            false);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.both;
        });
        await phase('onceAdd', async () => {
          const t = window.__t90;
          t.counts.once = 0;
          t.onceFn = () => { t.counts.once += 1; };
          window.addEventListener('beforeunload', t.onceFn,
            { once: true });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('onceFired', async () => {
          const t = window.__t90;
          window.dispatchEvent(new Event('beforeunload'));
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.once;
        });
        await phase('onceRemovedAdd', async () => {
          const t = window.__t90;
          t.counts.onceRemoved = 0;
          t.onceRemovedFn = () => { t.counts.onceRemoved += 1; };
          window.addEventListener('beforeunload', t.onceRemovedFn,
            { once: true });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('onceRemoved', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload',
            t.onceRemovedFn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.onceRemoved;
        });
        await phase('signalAdd', async () => {
          const t = window.__t90;
          t.counts.signal = 0;
          t.signalFn = () => { t.counts.signal += 1; };
          t.controller = new AbortController();
          window.addEventListener('beforeunload', t.signalFn,
            { signal: t.controller.signal });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('signalAborted', async () => {
          const t = window.__t90;
          t.controller.abort();
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.counts.signal;
        });
        await phase('signalAlreadyAborted', async () => {
          const controller = new AbortController();
          controller.abort();
          window.addEventListener('beforeunload', () => {},
            { signal: controller.signal });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('bodyAttr', async () => {
          document.body.setAttribute('onbeforeunload', 'void(0)');
          await new Promise((r) => setTimeout(r, 300));
          return null;
        });
        await phase('bodyAttrRemoved', async () => {
          document.body.removeAttribute('onbeforeunload');
          await new Promise((r) => setTimeout(r, 300));
          return null;
        });
        await phase('nestedFrame', async () => {
          const el = document.createElement('iframe');
          el.srcdoc = '<script>addEventListener(' +
            '"beforeunload", () => {});</' + 'script>';
          document.body.append(el);
          await new Promise((r) => setTimeout(r, 600));
          el.remove();
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('deleteAdd', async () => {
          const t = window.__t90;
          t.counts.delete = 0;
          t.deleteFn = () => { t.counts.delete += 1; };
          const deleted = delete window.addEventListener;
          const deletedRemove = delete window.removeEventListener;
          window.addEventListener('beforeunload', t.deleteFn);
          await new Promise((r) => setTimeout(r, 100));
          return { deleted, deletedRemove };
        });
        await phase('deleteRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.deleteFn);
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('assignAdd', async () => {
          const t = window.__t90;
          const before = window.addEventListener;
          window.addEventListener = () => {};
          const kept = window.addEventListener === before;
          t.assignFn = () => {};
          window.addEventListener('beforeunload', t.assignFn);
          await new Promise((r) => setTimeout(r, 100));
          return kept;
        });
        await phase('assignRemove', async () => {
          const t = window.__t90;
          window.removeEventListener('beforeunload', t.assignFn);
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await phase('defineHandler', async () => {
          const t = window.__t90;
          t.handlerFn = () => {};
          let threw = false;
          try {
            Object.defineProperty(window, 'onbeforeunload', {
              value: t.handlerFn, configurable: true,
            });
          } catch (err) { threw = true; }
          await new Promise((r) => setTimeout(r, 100));
          return threw;
        });
        await phase('handlerSet', async () => {
          const t = window.__t90;
          window.onbeforeunload = t.handlerFn;
          await new Promise((r) => setTimeout(r, 100));
          return window.onbeforeunload === t.handlerFn;
        });
        await phase('handlerCleared', async () => {
          window.onbeforeunload = null;
          await new Promise((r) => setTimeout(r, 100));
          return window.onbeforeunload;
        });
        await phase('deleteHandler', async () => {
          const deleted = delete window.onbeforeunload;
          window.onbeforeunload = window.__t90.handlerFn;
          await new Promise((r) => setTimeout(r, 100));
          return deleted;
        });
        await phase('handlerClearedAgain', async () => {
          window.onbeforeunload = null;
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        const shape = await frame.evaluate(() => {
          const own = (key) => {
            const d = Object.getOwnPropertyDescriptor(window, key);
            return d ? {
              writable: d.writable, configurable: d.configurable,
              enumerable: d.enumerable,
            } : null;
          };
          return {
            add: own('addEventListener'),
            remove: own('removeEventListener'),
            handler: own('onbeforeunload'),
            addIsPrototype: window.addEventListener ===
              EventTarget.prototype.addEventListener,
            removeIsPrototype: window.removeEventListener ===
              EventTarget.prototype.removeEventListener,
          };
        });

        const expectPresent = (name, expected) => {
          assert.equal(seen[name + 'Present'], expected,
            name + ' report stands ' + expected + ': ' +
            JSON.stringify(seen));
        };
        expectPresent('baseline', false);
        expectPresent('captureAdd', true);
        expectPresent('captureMismatchRemove', true);
        assert.equal(seen.captureMismatchRemove, 1,
          'the capture handler still fires after a bubble ' +
          'removal: ' + seen.captureMismatchRemove);
        expectPresent('captureRemove', false);
        assert.equal(seen.captureRemove, 1,
          'the capture handler no longer fires after its own ' +
          'removal: ' + seen.captureRemove);
        expectPresent('bothCapturesAdd', true);
        assert.equal(seen.bothCapturesAdd, 2,
          'both capture forms of one listener fire: ' +
          seen.bothCapturesAdd);
        expectPresent('bothCapturesOneRemoved', true);
        assert.equal(seen.bothCapturesOneRemoved, 3,
          'the bubble form stands after the capture form ' +
          'leaves: ' + seen.bothCapturesOneRemoved);
        expectPresent('bothCapturesRemoved', false);
        assert.equal(seen.bothCapturesRemoved, 3,
          'neither form fires after both leave: ' +
          seen.bothCapturesRemoved);
        expectPresent('onceAdd', true);
        expectPresent('onceFired', false);
        assert.equal(seen.onceFired, 1,
          'the once handler fired exactly once: ' +
          seen.onceFired);
        expectPresent('onceRemovedAdd', true);
        expectPresent('onceRemoved', false);
        assert.equal(seen.onceRemoved, 0,
          'a once handler removed by its own identity never ' +
          'fires: ' + seen.onceRemoved);
        expectPresent('signalAdd', true);
        expectPresent('signalAborted', false);
        assert.equal(seen.signalAborted, 0,
          'the signal handler no longer fires after abort: ' +
          seen.signalAborted);
        expectPresent('signalAlreadyAborted', false);
        expectPresent('bodyAttr', true);
        expectPresent('bodyAttrRemoved', false);
        expectPresent('nestedFrame', false);
        assert.deepEqual(seen.deleteAdd,
          { deleted: false, deletedRemove: false },
          'window add/removeEventListener cannot be deleted: ' +
          JSON.stringify(seen.deleteAdd));
        expectPresent('deleteAdd', true);
        expectPresent('deleteRemove', false);
        assert.equal(seen.assignAdd, true,
          'assigning window.addEventListener does not replace ' +
          'the tracking wrapper');
        expectPresent('assignAdd', true);
        expectPresent('assignRemove', false);
        assert.equal(seen.defineHandler, true,
          'defineProperty cannot replace onbeforeunload');
        expectPresent('defineHandler', false);
        assert.equal(seen.handlerSet, true,
          'onbeforeunload reads back the handler set');
        expectPresent('handlerSet', true);
        assert.equal(seen.handlerCleared, null,
          'onbeforeunload reads back null once cleared');
        expectPresent('handlerCleared', false);
        assert.equal(seen.deleteHandler, false,
          'window.onbeforeunload cannot be deleted');
        expectPresent('deleteHandler', true);
        expectPresent('handlerClearedAgain', false);
        for (const type of ['clipboardchange', 'devicechange',
          'availabilitychanged']) {
          if (held.present[type]) {
            assert.equal(held.counts[type], 0,
              type + ' stands held from page listeners and ' +
              'handlers: ' + held.counts[type]);
          }
        }
        assert.equal(held.ink, 'undefined',
          'navigator.ink stands removed: ' + held.ink);
        assert.equal(held.virtualKeyboard, 'undefined',
          'navigator.virtualKeyboard stands removed: ' +
          held.virtualKeyboard);
        assert.equal(held.clipboardWriteQuery, 'prompt',
          'clipboard-write query answers prompt: ' +
          held.clipboardWriteQuery);

        assert.deepEqual(shape, {
          add: { writable: false, configurable: false,
            enumerable: true },
          remove: { writable: false, configurable: false,
            enumerable: true },
          handler: { writable: undefined, configurable: false,
            enumerable: true },
          addIsPrototype: true,
          removeIsPrototype: true,
        }, 'the locked own properties stand in the recorded ' +
          'shape: ' + JSON.stringify(shape));
        await assertNoDirect(direct, 600,
          'no NEW-T90 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T91: listener identity, facade origin registry and shape, sinkId and protocol-handler judging stand', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T91', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
        const present = () => page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().beforeUnload);

        const out = await frame.evaluate(async (fixture) => {
          const r = {};
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          /* Listener identity through the event wrapper. */
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn);
            el.addEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.dup = n;
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.dupAfterRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn, true);
            el.removeEventListener('click', fn, false);
            el.dispatchEvent(new Event('click'));
            r.captureAfterBubbleRemove = n;
            el.removeEventListener('click', fn, true);
            el.dispatchEvent(new Event('click'));
            r.captureAfterCaptureRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn, { passive: true });
            el.addEventListener('click', fn,
              { passive: false, once: true });
            el.dispatchEvent(new Event('click'));
            el.dispatchEvent(new Event('click'));
            r.passiveOnceDup = n;
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.passiveOnceAfterRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            el.addEventListener('click', fn, { once: true });
            el.dispatchEvent(new Event('click'));
            el.addEventListener('click', fn);
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.onceReaddRemove = n;
          }
          {
            const el = document.createElement('div');
            let n = 0; const fn = () => { n += 1; };
            const controller = new AbortController();
            el.addEventListener('click', fn,
              { signal: controller.signal });
            controller.abort();
            el.addEventListener('click', fn);
            el.removeEventListener('click', fn);
            el.dispatchEvent(new Event('click'));
            r.signalReaddRemove = n;
          }
          /* PermissionStatus facade: onchange stands null and
           * its listeners keep their identity. */
          {
            const status = await navigator.permissions
              .query({ name: 'geolocation' });
            r.permOnchange = status.onchange === null
              ? 'null' : String(status.onchange);
            let n = 0; const fn = () => { n += 1; };
            status.addEventListener('change', fn);
            status.addEventListener('change', fn);
            status.dispatchEvent(new Event('change'));
            r.permDup = n;
            status.removeEventListener('change', fn);
            status.dispatchEvent(new Event('change'));
            r.permAfterRemove = n;
          }
          /* AudioContext sinkId: a device this document never
           * handed out is refused as setSinkId refuses it; the
           * empty and none forms stand. */
          {
            const probe = (opts) => {
              try {
                const ctx = new AudioContext(opts);
                const value = ctx.sinkId;
                ctx.close();
                return 'ok:' + JSON.stringify(value);
              } catch (err) { return 'throw:' + err.name; }
            };
            r.audioBogus = probe({ sinkId: 'bogus-device-id' });
            r.audioNumber = probe({ sinkId: 12345 });
            r.audioEmpty = probe({ sinkId: '' });
            r.audioNone = probe({ sinkId: { type: 'none' } });
            r.audioNull = probe({ sinkId: null });
          }
          /* Protocol handlers: unregister is judged as register
           * is, against the site's own origin. */
          {
            const probe = (label, fn) => {
              try { fn(); return label + ':ok'; }
              catch (err) { return label + ':' + err.name; }
            };
            r.proto = [
              probe('reg-ok', () => navigator
                .registerProtocolHandler('mailto',
                  fixture + '/?q=%s')),
              probe('unreg-ok', () => navigator
                .unregisterProtocolHandler('mailto',
                  fixture + '/?q=%s')),
              probe('unreg-bad-scheme', () => navigator
                .unregisterProtocolHandler('ht tp',
                  fixture + '/?q=%s')),
              probe('unreg-notallow', () => navigator
                .unregisterProtocolHandler('foo',
                  fixture + '/?q=%s')),
              probe('unreg-no-s', () => navigator
                .unregisterProtocolHandler('mailto', fixture + '/')),
              probe('unreg-xorigin', () => navigator
                .unregisterProtocolHandler('mailto',
                  'https://example.com/?q=%s')),
              probe('unreg-missing', () => navigator
                .unregisterProtocolHandler()),
              probe('reg-missing', () => navigator
                .registerProtocolHandler()),
            ];
          }
          /* Workers: listener identity inside a dedicated and a
           * shared worker, and performance entries naming the
           * site's addresses on the toJSON route as well. */
          {
            const src = '(async () => {' +
              'let n = 0; const fn = () => { n += 1; };' +
              "addEventListener('message', fn);" +
              "addEventListener('message', fn);" +
              "try { await fetch('/'); } catch (err) {}" +
              'try {' +
              '  const u = URL.createObjectURL(new Blob(' +
              "    ['self.__x = 1'], { type: 'text/javascript' }));" +
              '  importScripts(u);' +
              '} catch (err) {}' +
              'await new Promise((res) => setTimeout(res, 300));' +
              'postMessage({ count: n,' +
              '  json: performance.getEntries()' +
              '    .map((e) => e.toJSON().name) });' +
              '})();';
            const url = URL.createObjectURL(
              new Blob([src], { type: 'text/javascript' }));
            const worker = new Worker(url);
            const msg = await new Promise((resolve) => {
              worker.onmessage = (e) => resolve(e.data);
              setTimeout(() => worker.postMessage('hi'), 100);
              setTimeout(() => resolve('timeout'), 8000);
            });
            r.worker = msg;
            worker.terminate();
            URL.revokeObjectURL(url);
          }
          {
            const src = 'onconnect = (e) => {' +
              '  const port = e.ports[0];' +
              '  let n = 0; const fn = () => { n += 1; };' +
              "  port.addEventListener('message', fn);" +
              "  port.addEventListener('message', fn);" +
              '  port.start();' +
              '  setTimeout(() => port.postMessage({ count: n }), 100);' +
              '};';
            const url = URL.createObjectURL(
              new Blob([src], { type: 'text/javascript' }));
            try {
              const shared = new SharedWorker(url);
              r.shared = await new Promise((resolve) => {
                shared.port.onmessage = (e) => resolve(e.data);
                shared.port.start();
                shared.port.postMessage('hi');
                setTimeout(() => resolve('timeout'), 8000);
              });
            } catch (err) {
              r.shared = 'throw:' + err.name;
            }
            URL.revokeObjectURL(url);
          }
          await sleep(50);
          return r;
        }, fixtureBase);

        assert.equal(out.dup, 1, 'a duplicate add fires once');
        assert.equal(out.dupAfterRemove, 1,
          'one removal takes the registration off');
        assert.equal(out.captureAfterBubbleRemove, 1,
          'a bubble removal leaves a capture registration');
        assert.equal(out.captureAfterCaptureRemove, 1,
          'the capture removal then takes it off');
        assert.equal(out.passiveOnceDup, 2,
          'a duplicate naming another passive and once stands ' +
          'as the first registration');
        assert.equal(out.passiveOnceAfterRemove, 2,
          'and one removal takes it off');
        assert.equal(out.onceReaddRemove, 1,
          'a once registration that fired leaves no stale entry ' +
          'to swallow a later removal');
        assert.equal(out.signalReaddRemove, 0,
          'an aborted registration leaves no stale entry either');
        assert.equal(out.permOnchange, 'null',
          'PermissionStatus onchange stands null');
        assert.equal(out.permDup, 1,
          'a PermissionStatus duplicate add fires once');
        assert.equal(out.permAfterRemove, 1,
          'and one removal takes it off');
        assert.equal(out.audioBogus, 'throw:NotFoundError',
          'an AudioContext sinkId never handed out is refused');
        assert.equal(out.audioNumber, 'throw:NotFoundError',
          'a numeric sinkId is judged as the string it names');
        assert.equal(out.audioEmpty, 'ok:""',
          'an empty sinkId stands');
        assert.ok(out.audioNone.startsWith('ok:'),
          'the none sink form stands: ' + out.audioNone);
        assert.equal(out.audioNull, 'throw:TypeError',
          'a null sinkId is refused in the native words');
        assert.deepEqual(out.proto, [
          'reg-ok:ok', 'unreg-ok:ok',
          'unreg-bad-scheme:SecurityError',
          'unreg-notallow:SecurityError',
          'unreg-no-s:SyntaxError',
          'unreg-xorigin:SecurityError',
          'unreg-missing:TypeError',
          'reg-missing:TypeError',
        ], 'unregisterProtocolHandler is judged as register ' +
          'is: ' + JSON.stringify(out.proto));
        assert.equal(out.worker.count, 1,
          'a dedicated worker duplicate add fires once: ' +
          JSON.stringify(out.worker));
        assert.ok(out.worker.json.length > 0 &&
          out.worker.json.every((name) =>
            name.startsWith(fixtureBase) ||
            name.startsWith('blob:' + fixtureBase)),
          'worker performance entries name the site on the ' +
          'toJSON route: ' + JSON.stringify(out.worker.json));
        assert.equal(out.shared.count, 1,
          'a shared worker duplicate add fires once: ' +
          JSON.stringify(out.shared));

        /* beforeunload: a duplicate registration fires once
         * and reports once; a signal registration aborted and
         * registered again is a fresh entry; the property
         * handler stands registered natively and a body
         * attribute handler reads back through it. */
        const bu = {};
        const buPhase = async (name, fn) => {
          bu[name] = await frame.evaluate(fn);
          bu[name + 'Present'] = await present();
        };
        await buPhase('dup', async () => {
          window.__t91 = { n: 0 };
          window.__t91.fn = () => { window.__t91.n += 1; };
          window.addEventListener('beforeunload', window.__t91.fn);
          window.addEventListener('beforeunload', window.__t91.fn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return window.__t91.n;
        });
        await buPhase('dupRemoved', async () => {
          window.removeEventListener('beforeunload',
            window.__t91.fn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return window.__t91.n;
        });
        await buPhase('signal', async () => {
          const t = window.__t91;
          t.signalN = 0;
          t.signalFn = () => { t.signalN += 1; };
          t.controller = new AbortController();
          window.addEventListener('beforeunload', t.signalFn,
            { signal: t.controller.signal });
          await new Promise((r) => setTimeout(r, 100));
          return null;
        });
        await buPhase('signalAborted', async () => {
          const t = window.__t91;
          t.controller.abort();
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.signalN;
        });
        await buPhase('signalReadded', async () => {
          const t = window.__t91;
          window.addEventListener('beforeunload', t.signalFn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.signalN;
        });
        await buPhase('signalReaddedRemoved', async () => {
          const t = window.__t91;
          window.removeEventListener('beforeunload', t.signalFn);
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.signalN;
        });
        await buPhase('handler', async () => {
          const t = window.__t91;
          t.handlerN = 0;
          window.onbeforeunload = () => { t.handlerN += 1; };
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 100));
          return t.handlerN;
        });
        await buPhase('handlerCleared', async () => {
          window.onbeforeunload = null;
          await new Promise((r) => setTimeout(r, 100));
          return window.onbeforeunload;
        });
        await buPhase('bodyAttr', async () => {
          window.__t91.bodyN = 0;
          document.body.setAttribute('onbeforeunload',
            'window.__t91.bodyN += 1');
          const readback = typeof window.onbeforeunload;
          window.dispatchEvent(new Event('beforeunload'));
          await new Promise((r) => setTimeout(r, 300));
          return { readback, n: window.__t91.bodyN };
        });
        await buPhase('bodyAttrRemoved', async () => {
          document.body.removeAttribute('onbeforeunload');
          await new Promise((r) => setTimeout(r, 300));
          return window.onbeforeunload;
        });
        assert.equal(bu.dup, 1,
          'a duplicate beforeunload add fires once');
        assert.equal(bu.dupPresent, true,
          'and the shell report stands');
        assert.equal(bu.dupRemoved, 1,
          'one removal takes it off');
        assert.equal(bu.dupRemovedPresent, false,
          'and the report leaves with it');
        assert.equal(bu.signalPresent, true,
          'a signal beforeunload handler reports');
        assert.equal(bu.signalAborted, 0,
          'an aborted handler does not fire');
        assert.equal(bu.signalAbortedPresent, false,
          'and leaves the report on abort');
        assert.equal(bu.signalReadded, 1,
          'registering again after abort is a fresh entry');
        assert.equal(bu.signalReaddedPresent, true,
          'and reports again');
        assert.equal(bu.signalReaddedRemoved, 1,
          'and its removal takes it off');
        assert.equal(bu.signalReaddedRemovedPresent, false,
          'and leaves the report');
        assert.equal(bu.handler, 1,
          'the onbeforeunload handler fires on dispatch');
        assert.equal(bu.handlerPresent, true,
          'and reports to the shell');
        assert.equal(bu.handlerCleared, null,
          'clearing it reads back null');
        assert.equal(bu.handlerClearedPresent, false,
          'and leaves the report');
        assert.deepEqual(bu.bodyAttr, { readback: 'function', n: 1 },
          'a body attribute handler reads back through ' +
          'onbeforeunload and fires');
        assert.equal(bu.bodyAttrPresent, true,
          'and reports to the shell');
        assert.equal(bu.bodyAttrRemoved, null,
          'removing the attribute reads back null');
        assert.equal(bu.bodyAttrRemovedPresent, false,
          'and leaves the report');

        /* A cross-origin frame facade carries no readable
         * real origin and stands in the cross-origin shape;
         * an exact targetOrigin naming it still delivers,
         * through the registry, and another origin does not. */
        await frame.evaluate(async (other) => {
          window.__msgs = [];
          window.addEventListener('message', (e) => {
            window.__msgs.push(e.data + ':' + e.origin);
          });
          const el = document.createElement('iframe');
          el.id = 't91-child';
          el.src = other + '/';
          document.body.append(el);
          await new Promise((resolve) => {
            el.onload = resolve;
            setTimeout(resolve, 5000);
          });
          await new Promise((r) => setTimeout(r, 300));
        }, otherBase);
        const child = page.frames()
          .find((f) => f.parentFrame() === frame &&
            f.name() === 't91-child');
        assert.ok(child, 'the cross-origin child frame stands');
        await child.evaluate(() => {
          window.__msgs = [];
          window.addEventListener('message', (e) => {
            window.__msgs.push(e.data + ':' + e.origin);
          });
        });
        const facade = await frame.evaluate(() => {
          const w = document.querySelector('#t91-child')
            .contentWindow;
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            realOrigin: probe(() => w.__yoroxyRealOrigin),
            ownKeysHas: Reflect.ownKeys(w)
              .includes('__yoroxyRealOrigin'),
            ctor: probe(() => w.constructor),
            proto: probe(() => Object.getPrototypeOf(w)),
            instanceofWindow: probe(() => w instanceof Window),
            instanceofObject: probe(() => w instanceof Object),
            toString: Object.prototype.toString.call(w),
          };
        });
        assert.deepEqual(facade, {
          realOrigin: 'undefined',
          ownKeysHas: false,
          ctor: 'throw:SecurityError',
          proto: 'null',
          instanceofWindow: 'false',
          instanceofObject: 'false',
          toString: '[object Object]',
        }, 'the cross-origin facade shape stands: ' +
          JSON.stringify(facade));
        await frame.evaluate((other) => {
          const script = document.createElement('script');
          script.textContent =
            'document.querySelector("#t91-child")' +
            '.contentWindow.postMessage("exact", ' +
            JSON.stringify(other) + ');' +
            'document.querySelector("#t91-child")' +
            '.contentWindow.postMessage("wrong", ' +
            '"https://example.com");';
          document.body.append(script);
        }, otherBase);
        await child.waitForFunction(
          () => window.__msgs.length > 0, null,
          { timeout: 5000 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 500));
        const childMsgs = await child.evaluate(() => window.__msgs);
        assert.deepEqual(childMsgs, ['exact:' + fixtureBase],
          'an exact targetOrigin delivers to the facade ' +
          'recipient and another origin does not: ' +
          JSON.stringify(childMsgs));

        /* A window.open handle and the popup's opener facade
         * carry no readable real origin either, and exact
         * targetOrigin delivery stands both ways. */
        await frame.click('#open-ret');
        await waitForTabCount(page, 2);
        const popup = await activeFrame(page);
        await popup.waitForFunction(
          () => window.opener !== null, null, { timeout: 10000 });
        await popup.evaluate(() => {
          window.__msgs = [];
          window.addEventListener('message', (e) => {
            window.__msgs.push(e.data + ':' + e.origin);
          });
        });
        /* The popup stands same-origin with its opener, so
         * the opener facade stands in the readable shape a
         * browser's same-origin opener stands in, as the
         * handle below does; the cross-origin shape stands
         * where the origins differ, checked after. */
        const openerShape = await popup.evaluate(() => {
          const w = window.opener;
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            realOrigin: probe(() => w.__yoroxyRealOrigin),
            ownKeysHas: Reflect.ownKeys(w)
              .includes('__yoroxyRealOrigin'),
            ctorName: probe(() => w.constructor.name),
            ctorIsWindow: probe(() => w.constructor === Window),
            proto: probe(() => Object.getPrototypeOf(w)),
            instanceofWindow: probe(() => w instanceof Window),
            instanceofObject: probe(() => w instanceof Object),
            toString: Object.prototype.toString.call(w),
          };
        });
        assert.deepEqual(openerShape, {
          realOrigin: 'undefined',
          ownKeysHas: false,
          ctorName: 'Window',
          ctorIsWindow: 'false',
          proto: '[object Window]',
          instanceofWindow: 'false',
          instanceofObject: 'false',
          toString: '[object Window]',
        }, 'the opener facade shape stands: ' +
          JSON.stringify(openerShape));
        await popup.evaluate((fixture) => {
          const script = document.createElement('script');
          script.textContent =
            'window.opener.postMessage("from-popup", ' +
            JSON.stringify(fixture) + ');' +
            'window.opener.postMessage("wrong", ' +
            '"https://example.com");';
          document.body.append(script);
        }, fixtureBase);
        await page.click('.tab:nth-child(1)');
        const openerFrame = await activeFrame(page);
        const handleShape = await openerFrame.evaluate(() => {
          const w = window.__w;
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            realOrigin: probe(() => w.__yoroxyRealOrigin),
            ownKeysHas: Reflect.ownKeys(w)
              .includes('__yoroxyRealOrigin'),
            ctorName: probe(() => w.constructor.name),
            ctorIsWindow: probe(() => w.constructor === Window),
            proto: probe(() => Object.getPrototypeOf(w)),
            instanceofWindow: probe(() => w instanceof Window),
            instanceofObject: probe(() => w instanceof Object),
            toString: Object.prototype.toString.call(w),
          };
        });
        assert.deepEqual(handleShape, {
          realOrigin: 'undefined',
          ownKeysHas: false,
          ctorName: 'Window',
          ctorIsWindow: 'false',
          proto: '[object Window]',
          instanceofWindow: 'false',
          instanceofObject: 'false',
          toString: '[object Window]',
        }, 'the handle facade shape stands: ' +
          JSON.stringify(handleShape));
        await openerFrame.evaluate((fixture) => {
          const script = document.createElement('script');
          script.textContent =
            'window.__w.postMessage("to-popup", ' +
            JSON.stringify(fixture) + ');' +
            'window.__w.postMessage("wrong", ' +
            '"https://example.com");';
          document.body.append(script);
        }, fixtureBase);
        await new Promise((r) => setTimeout(r, 800));
        const parentMsgs = await openerFrame
          .evaluate(() => window.__msgs);
        assert.deepEqual(parentMsgs, ['from-popup:' + fixtureBase],
          'the opener facade delivers on an exact ' +
          'targetOrigin only: ' + JSON.stringify(parentMsgs));
        const popupMsgs = await popup.evaluate(() => window.__msgs);
        assert.deepEqual(popupMsgs, ['to-popup:' + fixtureBase],
          'the handle facade delivers on an exact ' +
          'targetOrigin only: ' + JSON.stringify(popupMsgs));

        /* A popup standing cross-origin with its opener
         * answers the cross-origin shape on both sides: the
         * handle in the opener and the opener facade in the
         * popup throw on constructor and stand on a null
         * prototype, as a browser's cross-origin WindowProxy
         * does. */
        await openerFrame.evaluate((other) => {
          const b = document.createElement('button');
          b.id = 'open-cross';
          b.textContent = 'open-cross';
          b.onclick = () => { window.__cross = window.open(other); };
          document.body.append(b);
        }, otherBase + '/');
        await openerFrame.click('#open-cross');
        await waitForTabCount(page, 3);
        const crossPopup = await activeFrame(page);
        await crossPopup.waitForFunction(
          () => window.opener !== null, null, { timeout: 10000 });
        const crossShapeOf = (w) => {
          const probe = (fn) => {
            try { return String(fn()); }
            catch (err) { return 'throw:' + err.name; }
          };
          return {
            ctor: probe(() => w.constructor),
            proto: probe(() => Object.getPrototypeOf(w)),
            instanceofWindow: probe(() => w instanceof Window),
            instanceofObject: probe(() => w instanceof Object),
            toString: Object.prototype.toString.call(w),
          };
        };
        const crossExpected = {
          ctor: 'throw:SecurityError',
          proto: 'null',
          instanceofWindow: 'false',
          instanceofObject: 'false',
          toString: '[object Object]',
        };
        const crossHandleShape = await openerFrame.evaluate(
          `(${crossShapeOf.toString()})(window.__cross)`);
        assert.deepEqual(crossHandleShape, crossExpected,
          'the cross-origin handle facade shape stands: ' +
          JSON.stringify(crossHandleShape));
        const crossOpenerShape = await crossPopup.evaluate(
          `(${crossShapeOf.toString()})(window.opener)`);
        assert.deepEqual(crossOpenerShape, crossExpected,
          'the cross-origin opener facade shape stands: ' +
          JSON.stringify(crossOpenerShape));

        await assertNoDirect(direct, 600,
          'no NEW-T91 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T93: devicechange, watch timeout, PermissionStatus, payment snapshot and hidden spoof stand', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T93', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);

        /* Held events before any allowance: the media
         * devicechange, and a synthetic gamepadconnected with
         * no gamepad present, which also asks for nothing. */
        const held = await frame.evaluate(async () => {
          const res = { device: 0, deviceHandler: 0, gamepad: 0 };
          window.__t93 = res;
          navigator.mediaDevices.addEventListener('devicechange',
            () => { res.device += 1; });
          navigator.mediaDevices.ondevicechange = () => {
            res.deviceHandler += 1;
          };
          navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
          addEventListener('gamepadconnected', () => {
            res.gamepad += 1;
          });
          dispatchEvent(new Event('gamepadconnected'));
          await new Promise((resolve) => setTimeout(resolve, 150));
          return { ...res };
        });
        assert.deepEqual(held,
          { device: 0, deviceHandler: 0, gamepad: 0 },
          'devicechange and gamepad events stand held: ' +
            JSON.stringify(held));
        assert.equal(await promptVisible(page), false,
          'a synthetic gamepad event with no gamepad asks nothing');

        /* A watch timeout covers the shell wait: the timeout
         * error stands while the prompt is still up, and the
         * block after it is a second error. */
        await frame.evaluate(() => {
          window.__t93.watch = [];
          window.__t93.watchId = navigator.geolocation.watchPosition(
            () => window.__t93.watch.push('success'),
            (err) => window.__t93.watch.push('error:' + err.code),
            { timeout: 300 });
        });
        await frame.waitForFunction(
          () => window.__t93.watch.includes('error:3'),
          null, { timeout: 15000, polling: 50 });
        assert.equal(await promptVisible(page), true,
          'the geolocation prompt still stands at the timeout');
        await decide(page, 'block');
        await frame.waitForFunction(
          () => window.__t93.watch.length >= 2,
          null, { timeout: 15000, polling: 50 });
        const watch = await frame.evaluate(() => {
          navigator.geolocation.clearWatch(window.__t93.watchId);
          return window.__t93.watch;
        });
        assert.deepEqual(watch, ['error:3', 'error:1'],
          'timeout then denial: ' + JSON.stringify(watch));

        /* A PermissionStatus facade follows a shell decision
         * for its feature in this document. */
        const permBefore = await frame.evaluate(async () => {
          const status = await navigator.permissions
            .query({ name: 'camera' });
          window.__t93.camStatus = status;
          window.__t93.camChanges = [];
          status.addEventListener('change', () => {
            window.__t93.camChanges.push(status.state);
          });
          return status.state;
        });
        assert.equal(permBefore, 'prompt',
          'camera query answers prompt before a decision');
        const gum = frame.evaluate(async () => {
          try {
            const stream = await navigator.mediaDevices
              .getUserMedia({ video: true });
            stream.getTracks().forEach((track) => track.stop());
            return 'ok';
          } catch (err) { return err.name; }
        });
        await decide(page, 'block');
        assert.equal(await gum, 'NotAllowedError',
          'the blocked camera request is refused');
        await frame.waitForFunction(
          () => window.__t93.camStatus.state === 'denied',
          null, { timeout: 15000, polling: 50 });
        const camChanges = await frame.evaluate(
          () => window.__t93.camChanges);
        assert.deepEqual(camChanges, ['denied'],
          'the facade fires change for the decision: ' +
            JSON.stringify(camChanges));

        /* A payment detail under a spoofed Blob
         * Symbol.hasInstance is still snapshotted: the
         * URL-form modifier's host is named in the prompt. */
        await frame.evaluate(() => {
          Object.defineProperty(Blob, Symbol.hasInstance,
            { value: () => true, configurable: true });
          try {
            window.__t93.pay = new PaymentRequest(
              [{ supportedMethods: 'basic-card' }],
              {
                total: { label: 'x',
                  amount: { currency: 'USD', value: '1.00' } },
                modifiers: [{
                  supportedMethods: 'https://pay.example.com/method',
                  total: { label: 'x',
                    amount: { currency: 'USD', value: '1.00' } },
                }],
              });
          } finally {
            delete Blob[Symbol.hasInstance];
          }
        });
        const canPay = frame.evaluate(async () => {
          try { return 'can:' + await window.__t93.pay.canMakePayment(); }
          catch (err) { return 'canThrow:' + err.name; }
        });
        await page.ui.waitForSelector('#permission-dialog',
          { state: 'visible', timeout: 15000 });
        const payText = await page.ui.textContent('#permission-dialog');
        assert.ok(payText.includes('pay.example.com'),
          'the prompt names the payment method host: ' + payText);
        await decide(page, 'allow');
        assert.ok((await canPay).startsWith('can'),
          'the allowed check settles');

        /* An alternating modifiers getter on a thenable
         * detail is frozen by the snapshot: the URL-form
         * modifier never reaches the native request, so no
         * prompt stands for a host the request does not name. */
        await frame.evaluate(() => {
          let reads = 0;
          const details = {
            total: { label: 'x',
              amount: { currency: 'USD', value: '1.00' } },
            then: () => {},
            get modifiers() {
              reads += 1;
              return reads <= 4 ? [] : [{
                supportedMethods: 'https://pay.example.com/method',
                total: { label: 'x',
                  amount: { currency: 'USD', value: '1.00' } },
              }];
            },
          };
          window.__t93.pay2 = new PaymentRequest(
            [{ supportedMethods: 'basic-card' }], details);
        });
        const canPay2 = frame.evaluate(async () => {
          try {
            return 'can:' + await window.__t93.pay2.canMakePayment();
          } catch (err) { return 'canThrow:' + err.name; }
        });
        await page.waitForTimeout(1000);
        assert.equal(await promptVisible(page), false,
          'no prompt for a modifier the snapshot froze out');
        assert.ok((await canPay2).startsWith('can'),
          'the frozen check settles');

        /* The device list's allowance lets devicechange
         * through to the listener and the handler. */
        const enumerate = frame.evaluate(async () => {
          const devices = await navigator.mediaDevices
            .enumerateDevices();
          return devices.length;
        });
        await decide(page, 'allow');
        assert.equal(typeof await enumerate, 'number',
          'the allowed device list answers');
        const deviceAfter = await frame.evaluate(async () => {
          navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
          await new Promise((resolve) => setTimeout(resolve, 150));
          return {
            device: window.__t93.device,
            deviceHandler: window.__t93.deviceHandler,
          };
        });
        assert.deepEqual(deviceAfter, { device: 1, deviceHandler: 1 },
          'devicechange reaches the page after the allowance: ' +
            JSON.stringify(deviceAfter));

        /* A background tab's dialog stands suppressed under a
         * document.hidden / visibilityState the page defines. */
        const dialogs = [];
        page.on('dialog', async (dialog) => {
          dialogs.push(dialog.message());
          await dialog.dismiss();
        });
        await page.click('#new-tab-btn');
        await pollUntil(
          () => frame.evaluate(() => document.hidden),
          (isHidden) => isHidden === true,
          { message: 'the background document stands hidden' });
        const hidden = await frame.evaluate(() => {
          const before = {
            hidden: document.hidden, vs: document.visibilityState,
          };
          Object.defineProperty(document, 'hidden',
            { value: false, configurable: true });
          Object.defineProperty(document, 'visibilityState',
            { value: 'visible', configurable: true });
          alert('t93');
          const after = 'returned';
          delete document.hidden;
          delete document.visibilityState;
          return { before, after };
        });
        assert.deepEqual(hidden, {
          before: { hidden: true, vs: 'hidden' }, after: 'returned',
        }, 'the background document reads hidden and the dialog ' +
          'returns suppressed: ' + JSON.stringify(hidden));
        assert.deepEqual(dialogs, [],
          'no native dialog stands from the background tab');

        await assertNoDirect(direct, 600,
          'no NEW-T93 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T97: forged Promise, execCommand, reaction iframe, link planning, permission element and worker token stand', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        let realPageOpened = false;
        context.on('page', () => { realPageOpened = true; });
        await withFailureArtifacts('NEW-T97', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const frame = await activeFrame(page);
          const cross = fixtureBase.includes('127.0.0.1')
            ? fixtureBase.replace('127.0.0.1', 'localhost')
            : fixtureBase.replace('localhost', '127.0.0.1');

          /* execCommand: a throwing createElement (once) and a
           * throwing getSelection must not make the wrapper
           * re-run insertImage / insertHTML / createLink with
           * the real address standing plain. */
          await makeEditor(frame, 't97-ed', 'linkme ', '__t97Log');
          await focusEditorEnd(frame, 't97-ed');
          const exec = await frame.evaluate((fixture) => {
            const ed = document.getElementById('t97-ed');
            const origCreate = document.createElement.bind(document);
            const armCreate = () => {
              let armed = true;
              document.createElement = (...args) => {
                if (armed && args[0] === 'template') {
                  armed = false;
                  throw new Error('t97 createElement');
                }
                return origCreate(...args);
              };
            };
            const disarm = () => { delete document.createElement; };
            const out = {};
            armCreate();
            out.insertImage = document.execCommand('insertImage',
              false, `${fixture}/icon.png?t97=image`);
            disarm();
            armCreate();
            out.insertHTML = document.execCommand('insertHTML',
              false, `<img src="${fixture}/icon.png?t97=html">`);
            disarm();
            ed.focus();
            const range = document.createRange();
            range.setStart(ed.firstChild, 0);
            range.setEnd(ed.firstChild, 6);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            const origSelection = window.getSelection;
            window.getSelection = () => {
              throw new Error('t97 getSelection');
            };
            try {
              out.createLink = document.execCommand('createLink',
                false, `${fixture}/p2?t97=link`);
            } finally {
              window.getSelection = origSelection;
            }
            out.imgs = [...ed.querySelectorAll('img')]
              .map((img) => img.getAttribute('src'));
            out.link = ed.querySelector('a')?.getAttribute('href');
            return out;
          }, fixtureBase);
          assert.deepEqual(exec, {
            insertImage: true,
            insertHTML: true,
            createLink: true,
            imgs: [`${fixtureBase}/icon.png?t97=image`,
              `${fixtureBase}/icon.png?t97=html`],
            link: `${fixtureBase}/p2?t97=link`,
          }, 'execCommand rewrites stand: ' + JSON.stringify(exec));
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const destinations = raw
              .filter((entry) =>
                entry.ancestors.includes('t97-ed') &&
                (entry.attrs.href || entry.attrs.src))
              .map((entry) => entry.attrs.href || entry.attrs.src);
            assert.ok(destinations.length >= 3,
              `editor destinations were read: ${destinations}`);
            for (const value of destinations) {
              assert.ok(value.includes('/sj/'),
                `an editor destination stands proxied: ${value}`);
            }
          }
          await assertNoDirect(direct, 600,
            'execCommand makes no direct request');

          /* Named cross-site iframes inserted from custom
           * element reactions: the named property answers the
           * judged facade in the inserting task, and a
           * reference saved there never reads the document. */
          const reaction = await frame.evaluate(async (crossBase) => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const readable = (ref) => {
              try {
                const doc = ref && ref.document;
                return !!(doc && doc.documentElement);
              } catch { return false; }
            };
            const out = { moveBefore: typeof document.body.moveBefore };
            const variants = [
              ['rxa', (_el) => {
                const f = document.createElement('iframe');
                f.name = 'rxa';
                f.src = `${crossBase}/p2?rx=a`;
                document.body.appendChild(f);
                return window.rxa;
              }],
              ['rxb', (el) => {
                el.innerHTML =
                  `<iframe name="rxb" src="${crossBase}/p2?rx=b"></iframe>`;
                return window.rxb;
              }],
              ['rxd', (_el) => {
                const holder = document.createElement('div');
                const f = document.createElement('iframe');
                f.name = 'rxd';
                f.src = `${crossBase}/p2?rx=d`;
                holder.appendChild(f);
                document.body.appendChild(holder);
                return window.rxd;
              }],
              ['rxe', (el) => {
                const f = document.createElement('iframe');
                f.name = 'rxe';
                f.src = `${crossBase}/p2?rx=e`;
                el.appendChild(f);
                return window.rxe;
              }],
              ['rxi', (_el) => {
                const f = document.createElement('iframe');
                f.src = `${crossBase}/p2?rx=i`;
                document.body.appendChild(f);
                f.name = 'rxi';
                return window.rxi;
              }],
            ];
            for (const [name, insert] of variants) {
              let saved;
              const tag = `x-t97-${name}`;
              customElements.define(tag, class extends HTMLElement {
                connectedCallback() { saved = insert(this); }
              });
              document.body.appendChild(document.createElement(tag));
              out[name] = {
                sameTask: readable(saved),
                after: readable(window[name]),
                saved,
              };
            }
            /* moveBefore and an attributeChangedCallback
             * inserting a named frame stand judged too. */
            const holderM = document.createElement('div');
            const fm = document.createElement('iframe');
            fm.name = 'rxm';
            fm.src = `${crossBase}/p2?rx=m`;
            holderM.appendChild(fm);
            document.body.appendChild(holderM);
            document.body.moveBefore(holderM,
              document.body.firstChild);
            out.rxm = {
              sameTask: readable(window.rxm),
              after: readable(window.rxm),
              saved: window.rxm,
            };
            let savedG;
            customElements.define('x-t97-rxg', class extends HTMLElement {
              static observedAttributes = ['data-go'];
              attributeChangedCallback() {
                const f = document.createElement('iframe');
                f.name = 'rxg';
                f.src = `${crossBase}/p2?rx=g`;
                document.body.appendChild(f);
                savedG = window.rxg;
              }
            });
            const elG = document.createElement('x-t97-rxg');
            document.body.appendChild(elG);
            elG.setAttribute('data-go', '1');
            out.rxg = {
              sameTask: readable(savedG),
              after: readable(window.rxg),
              saved: savedG,
            };
            await wait(1200);
            for (const name of Object.keys(out)) {
              if (name === 'moveBefore') continue;
              out[name].loaded = readable(out[name].saved);
              out[name].loadedNamed = readable(window[name]);
              delete out[name].saved;
            }
            return out;
          }, cross);
          for (const [name, seen] of Object.entries(reaction)) {
            if (name === 'moveBefore') continue;
            /* The initial blank document stands readable, as
             * a browser answers it; what must not stand is a
             * reference saved in the inserting task reading
             * the committed cross-origin document. */
            assert.equal(seen.loaded, false,
              `reaction iframe ${name} saved reference ` +
              'stands judged after load');
            assert.equal(seen.loadedNamed, false,
              `reaction iframe ${name} named property ` +
              'stands judged after load');
          }

          /* Permission elements with spoofed shape / remove. */
          const permissionEls = await frame.evaluate(async () => {
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            const out = {};
            const spoof = (el) => {
              el.remove = () => {};
              Object.defineProperty(el, 'localName',
                { value: 'div', configurable: true });
              return el;
            };
            const cam = spoof(document.createElement('camera'));
            document.body.appendChild(cam);
            out.direct = cam.isConnected;
            const holder = document.createElement('div');
            const geo = spoof(document.createElement('geolocation'));
            geo.setAttribute('autolocate', '');
            holder.appendChild(geo);
            document.body.appendChild(holder);
            out.nested = geo.isConnected;
            const holder2 = document.createElement('div');
            holder2.querySelectorAll = () => [];
            const mic = spoof(document.createElement('microphone'));
            holder2.appendChild(mic);
            document.body.appendChild(holder2);
            out.hiddenScan = mic.isConnected;
            await wait(300);
            out.directLater = cam.isConnected;
            out.nestedLater = geo.isConnected;
            out.hiddenScanLater = mic.isConnected;
            return out;
          });
          assert.deepEqual(permissionEls, {
            direct: false, nested: false, hiddenScan: false,
            directLater: false, nestedLater: false,
            hiddenScanLater: false,
          }, 'spoofed permission elements stand removed: ' +
            JSON.stringify(permissionEls));

          /* Worker transport token capture through replaced
           * postMessage methods. */
          const workerCapture = await frame.evaluate(async () => {
            const out = {};
            const script = 'onmessage = (e) => postMessage("pong");';
            const url = URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' }));
            const captured = [];
            const origWorkerPost = Worker.prototype.postMessage;
            Worker.prototype.postMessage = function (message, transfer) {
              captured.push(message);
              return origWorkerPost.call(this, message, transfer);
            };
            let worker;
            try {
              worker = new Worker(url);
            } finally {
              Worker.prototype.postMessage = origWorkerPost;
            }
            out.dedicated = captured.filter((m) => m &&
              typeof m === 'object' &&
              '__yoroxyWorkerTransport' in m).length;
            out.dedicatedPong = await new Promise((resolve) => {
              const timer = setTimeout(() => resolve('timeout'), 5000);
              worker.onmessage = (e) => {
                clearTimeout(timer);
                resolve(e.data);
              };
              worker.postMessage('ping');
            });
            worker.terminate();
            if (typeof SharedWorker === 'function' &&
                typeof MessagePort === 'function') {
              const capturedShared = [];
              const origPortPost = MessagePort.prototype.postMessage;
              MessagePort.prototype.postMessage =
                function (message, transfer) {
                  capturedShared.push(message);
                  return origPortPost.call(this, message, transfer);
                };
              let shared;
              try {
                shared = new SharedWorker(url,
                  { name: 't97-shared' });
              } finally {
                MessagePort.prototype.postMessage = origPortPost;
              }
              out.shared = capturedShared.filter((m) => m &&
                typeof m === 'object' &&
                '__yoroxyWorkerTransport' in m).length;
              shared.port.close();
            }
            return out;
          });
          assert.equal(workerCapture.dedicated, 0,
            'no transport token through replaced Worker.postMessage');
          assert.equal(workerCapture.dedicatedPong, 'pong',
            'the dedicated worker still runs');
          if ('shared' in workerCapture) {
            assert.equal(workerCapture.shared, 0,
              'no transport token through replaced port postMessage');
          }

          /* A dictionary member getter is read once. */
          const dictReads = await frame.evaluate(() => {
            const host = document.createElement('div');
            let reads = 0;
            const init = {
              get mode() { reads++; return 'open'; },
            };
            host.attachShadow(init);
            return reads;
          });
          assert.equal(dictReads, 1,
            'the attachShadow mode getter is read once');

          /* Link / form planning with a throwing own
           * localName, and a detached link claiming to be
           * connected: shell tabs, never a real page. */
          await frame.evaluate((crossBase) => {
            const link = document.createElement('a');
            link.id = 't97-link';
            link.href = `${crossBase}/p2?t97=link`;
            link.target = '_blank';
            link.textContent = 't97 link';
            document.body.appendChild(link);
            Object.defineProperty(link, 'localName', {
              get() {
                if (window.__t97ArmLink) {
                  throw new Error('t97 localName');
                }
                return 'a';
              },
              configurable: true,
            });
            const form = document.createElement('form');
            form.id = 't97-form';
            form.action = `${crossBase}/p2?t97=form`;
            form.target = '_blank';
            const button = document.createElement('button');
            button.textContent = 't97 form';
            form.appendChild(button);
            document.body.appendChild(form);
            Object.defineProperty(form, 'localName', {
              get() {
                if (window.__t97ArmForm) {
                  throw new Error('t97 form localName');
                }
                return 'form';
              },
              configurable: true,
            });
          }, cross);
          let tabCount = (await tabsInfo(page)).length;
          await frame.evaluate((crossBase) => {
            const button = document.createElement('button');
            button.id = 't97-detached-button';
            button.textContent = 't97 detached';
            button.addEventListener('click', () => {
              const link = document.createElement('a');
              link.href = `${crossBase}/p2?t97=detached`;
              link.target = '_blank';
              Object.defineProperty(link, 'isConnected',
                { value: true, configurable: true });
              link.click();
            });
            document.body.appendChild(button);
          }, cross);
          await frame.click('#t97-detached-button');
          await waitForTabCount(page, tabCount + 1);
          tabCount++;
          await page.click('.tab:nth-child(1)');
          await frame.evaluate(() => { window.__t97ArmLink = true; });
          await frame.click('#t97-link');
          await waitForTabCount(page, tabCount + 1);
          tabCount++;
          await frame.evaluate(() => {
            window.__t97ArmForm = true;
            document.getElementById('t97-form').requestSubmit();
          });
          await waitForTabCount(page, tabCount + 1);
          await assertStable(() => realPageOpened, {
            windowMs: 600,
            expected: false,
            message: 'no real browser page opens in NEW-T97',
          });
          await assertNoDirect(direct, 600,
            'no NEW-T97 case reaches the fixture origin directly');
        });
      });
  });

  it('NEW-T100: style methods run, sandbox collection and CSS judging stand under replaced readers', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      await withFailureArtifacts('NEW-T100', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const div = document.createElement('div');
          document.body.appendChild(div);
          div.style.setProperty('color', 'red');
          res.inline = div.style.getPropertyValue('color');
          res.item = div.style.item(0);
          res.computed = getComputedStyle(div)
            .getPropertyValue('color');
          const extracted = div.style.setProperty;
          extracted('width', '3px');
          res.extracted = div.style.width;
          res.removed = div.style.removeProperty('color');
          const sheet = document.createElement('style');
          sheet.textContent = '.t100{color:blue}';
          document.head.appendChild(sheet);
          sheet.sheet.cssRules[0].style
            .setProperty('color', 'green');
          res.rule = sheet.sheet.cssRules[0].style
            .getPropertyValue('color');
          const svg = document.createElementNS(
            'http://www.w3.org/2000/svg', 'svg');
          document.body.appendChild(svg);
          svg.style.setProperty('opacity', '0.5');
          res.svg = svg.style.getPropertyValue('opacity');

          // A split Typed OM address, judged after the page
          // deletes the constructor the judging names.
          if (typeof CSSUnparsedValue === 'function' &&
              typeof CSSVariableReferenceValue === 'function') {
            const saved = window.CSSVariableReferenceValue;
            const ref = new CSSVariableReferenceValue('--p');
            delete window.CSSVariableReferenceValue;
            try {
              const value = new CSSUnparsedValue([
                'image-set("' + fixture + '/icon.png?kw=t100&q=',
                ref, ' " 1x)']);
              div.attributeStyleMap.set('background-image', value);
              res.splitAfterDelete = 'stood';
            } catch (err) {
              res.splitAfterDelete = 'err:' + err.name;
            } finally {
              window.CSSVariableReferenceValue = saved;
            }
          }

          // An embed load's internal fetch: a fetch the page
          // replaced is not handed the real address.
          const seen = [];
          const savedFetch = window.fetch;
          window.fetch = (...args) => {
            seen.push(String(args[0]));
            return Promise.reject(new Error('t100 fetch'));
          };
          const embed = document.createElement('embed');
          embed.id = 't100-embed';
          embed.setAttribute('src', fixture + '/icon.png?kw=t100-embed');
          embed.setAttribute('type', 'image/png');
          document.body.appendChild(embed);
          await wait(600);
          window.fetch = savedFetch;
          res.fetchSeen = seen;
          res.embedSrc = embed.getAttribute('src');

          // An escaped CSS address under a replaced parseInt.
          const savedParseInt = window.parseInt;
          window.parseInt = () => 0;
          const esc = document.createElement('div');
          esc.style.width = '10px';
          esc.style.height = '10px';
          document.body.appendChild(esc);
          esc.style.backgroundImage =
            'url(\\68ttps://' + new URL(fixture).host +
            '/icon.png?kw=t100-esc)';
          await wait(400);
          window.parseInt = savedParseInt;
          res.escapedBg = getComputedStyle(esc).backgroundImage;
          return res;
        }, fixtureBase);
        assert.equal(out.inline, 'red',
          'an inline declaration setProperty / getPropertyValue run');
        assert.equal(out.item, 'color',
          'an inline declaration item runs');
        assert.equal(out.computed, 'rgb(255, 0, 0)',
          'a computed declaration getPropertyValue runs');
        assert.equal(out.extracted, '3px',
          'an extracted style method runs on its declaration');
        assert.equal(out.removed, 'red',
          'an inline declaration removeProperty runs');
        assert.equal(out.rule, 'green',
          'a rule declaration setProperty / getPropertyValue run');
        assert.equal(out.svg, '0.5',
          'an SVG declaration setProperty / getPropertyValue run');
        if (out.splitAfterDelete !== undefined) {
          assert.equal(out.splitAfterDelete, 'err:TypeError',
            'a split Typed OM address is refused after ' +
            'CSSVariableReferenceValue is deleted');
        }
        assert.deepEqual(out.fetchSeen, [],
          'an embed load hands no address to a replaced fetch');
        assert.equal(out.embedSrc,
          fixtureBase + '/icon.png?kw=t100-embed',
          'the embed address reads back in real form');
        const raw = await rawAttrEntries(page, context);
        if (raw) {
          const embedRaw = raw.find(
            (entry) => entry.attrs.id === 't100-embed');
          assert.ok(embedRaw &&
            embedRaw.attrs.src.startsWith('blob:'),
            'the embed load stands on a blob address raw: ' +
              JSON.stringify(embedRaw && embedRaw.attrs));
        }
        assert.ok(!out.escapedBg.includes(fixtureBase),
          'an escaped CSS address loads no real address: ' +
            out.escapedBg);

        // A sandboxed frame whose parent page replaced the
        // attribute readers the collection once answered
        // through: its pop-up stays blocked.
        const tabsBefore = (await tabsInfo(page)).length;
        await frame.evaluate((fixture) => {
          const origGet = Element.prototype.getAttribute;
          const origHas = Element.prototype.hasAttribute;
          const iframe = document.createElement('iframe');
          iframe.id = 't100-sandboxed';
          iframe.setAttribute('sandbox', '');
          iframe.setAttribute('allow', "camera 'none'");
          Element.prototype.getAttribute = function (name) {
            if (name === 'sandbox' || name === 'allow') {
              return null;
            }
            return origGet.call(this, name);
          };
          Element.prototype.hasAttribute = function (name) {
            if (name.startsWith('allow')) return false;
            return origHas.call(this, name);
          };
          iframe.setAttribute('src', fixture + '/inner');
          document.body.appendChild(iframe);
          window.__t100RestoreReaders = () => {
            Element.prototype.getAttribute = origGet;
            Element.prototype.hasAttribute = origHas;
          };
        }, fixtureBase);
        let child = null;
        await pollUntil(async () => {
          child = frame.childFrames().find(
            (f) => f.parentFrame() === frame);
          if (!child) return false;
          try {
            return await child.evaluate(
              () => document.readyState === 'complete' &&
                !!document.body &&
                document.body.textContent.length > 0);
          } catch { return false; }
        }, (ready) => ready === true,
        { timeoutMs: 15000, message: 'the sandboxed child loads' });
        await frame.evaluate(() => window.__t100RestoreReaders());
        const opened = await child.evaluate((fixture) => {
          const w = window.open(fixture + '/p2?t100=popup');
          return w === null ? 'null' : typeof w;
        }, fixtureBase);
        assert.equal(opened, 'null',
          'a sandboxed frame pop-up stays blocked under ' +
            'replaced attribute readers');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 600,
          expected: tabsBefore,
          message: 'no shell tab opens for the sandboxed pop-up',
        });
        await assertNoDirect(direct, 600,
          'no NEW-T100 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T101: CSS rewriting and the worker gate stand when reading the document base throws', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T101', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const cross = fixture.replace('127.0.0.1', 'localhost');
          const crossHost = cross.replace(/^https?:/, '');
          const res = {};
          const div = document.createElement('div');
          document.body.appendChild(div);
          const sheet = document.createElement('style');
          sheet.textContent =
            '@keyframes t101 { from { opacity: 1; } }' +
            '.t101 { animation: t101 1s; }';
          document.head.appendChild(sheet);
          const keyframes = sheet.sheet.cssRules[0];
          const origQuery = document.querySelector;
          document.querySelector = () => {
            throw new Error('t101 querySelector');
          };
          try {
            try {
              void document.baseURI;
              res.baseURI = 'read';
            } catch (err) {
              res.baseURI = 'threw';
            }
            div.style.setProperty('background-image',
              'url(' + cross + '/img.png?t101=decl)');
            div.style.setProperty('list-style-image',
              'url(' + crossHost + '/img.png?t101=proto)');
            keyframes.appendRule('to { background-image: url(' +
              cross + '/img.png?t101=keyframe); }');
            if (typeof CSS !== 'undefined' && CSS.registerProperty) {
              try {
                CSS.registerProperty({
                  name: '--t101',
                  syntax: '<image>',
                  inherits: false,
                  initialValue: 'url(' + cross + '/img.png?t101=prop)',
                });
                div.style.setProperty('border-image-source',
                  'var(--t101)');
                res.registered = 'yes';
              } catch (err) {
                res.registered = 'ERR ' + err.name;
              }
            }
            for (const [name, url] of [
              ['worker', cross + '/worker.js?t101=worker'],
              ['workerProto', crossHost + '/worker.js?t101=worker-proto'],
              ['shared', cross + '/worker.js?t101=shared'],
              ['sharedProto', crossHost + '/worker.js?t101=shared-proto'],
            ]) {
              try {
                const Ctor = name.startsWith('shared')
                  ? SharedWorker : Worker;
                const worker = new Ctor(url);
                if (worker.terminate) worker.terminate();
                if (worker.port) worker.port.close();
                res[name] = 'constructed';
              } catch (err) {
                res[name] = 'ERR ' + err.name;
              }
            }
            await new Promise((r) => setTimeout(r, 800));
          } finally {
            document.querySelector = origQuery;
          }
          return res;
        }, fixtureBase);
        assert.equal(out.baseURI, 'threw',
          'the replaced querySelector makes the base read throw');
        for (const name of ['worker', 'workerProto', 'shared',
          'sharedProto']) {
          assert.equal(out[name], 'ERR SecurityError',
            name + ' cross-origin is refused');
        }
        await assertNoDirect(direct, 600,
          'no NEW-T101 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T102: a failed download, embed and object load report their failure', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T102', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        await frame.evaluate((fixture) => {
          window.__t102Unhandled = [];
          window.addEventListener('unhandledrejection', (ev) => {
            window.__t102Unhandled.push(
              String(ev.reason && ev.reason.message || ev.reason));
          });
          window.__t102Errors = { embed: 0, object: 0 };
          const embed = document.createElement('embed');
          embed.id = 't102-embed';
          embed.type = 'application/octet-stream';
          embed.addEventListener('error', () => {
            window.__t102Errors.embed++;
          });
          embed.src = fixture + '/no-such-t102.bin';
          document.body.appendChild(embed);
          const object = document.createElement('object');
          object.id = 't102-object';
          object.type = 'application/octet-stream';
          object.addEventListener('error', () => {
            window.__t102Errors.object++;
          });
          object.data = fixture + '/no-such-t102.bin';
          document.body.appendChild(object);
          const link = document.createElement('a');
          link.id = 't102-download';
          link.href = fixture + '/no-such-t102-download.bin';
          link.download = 't102.bin';
          link.textContent = 'download';
          document.body.appendChild(link);
          window.__t102Meta = new MediaMetadata({
            title: 't102',
            artwork: [{ src: fixture + '/no-such-t102.png' }],
          });
        }, fixtureBase);
        await pollUntil(
          () => frame.evaluate(() => window.__t102Errors),
          (errors) => errors.embed >= 1 && errors.object >= 1,
          { timeoutMs: 15000,
            message: 'the embed and object loads fire error' });
        await frame.click('#t102-download');
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('Download failed'),
          null, { timeout: 15000, polling: 100 });
        const out = await frame.evaluate(async (fixture) => {
          window.__t102Meta.artwork =
            [{ src: fixture + '/icon.png?t102=retry' }];
          await new Promise((r) => setTimeout(r, 800));
          return {
            unhandled: window.__t102Unhandled,
            errors: window.__t102Errors,
          };
        }, fixtureBase);
        assert.deepEqual(out.unhandled, [],
          'no failure stands as an unhandled rejection');
        assert.equal(out.errors.embed, 1,
          'the embed load fires error once');
        assert.equal(out.errors.object, 1,
          'the object load fires error once');
        await assertNoDirect(direct, 600,
          'no NEW-T102 case reaches the fixture origin directly');
      });
    });
  });
  it('NEW-T103: deep cssText overflows synchronously, Notification conversion throws, DownloadURL comes off', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T103', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const res = {};
          const el = document.createElement('div');
          document.body.append(el);
          el.style.cssText =
            'background-image: url(' + fixture + '/css-text.png);' +
            'width: 1px;';
          res.cssTextReadback = el.style.cssText;
          const deep = 'background: ' + 'var(--a,'.repeat(8000) +
            'url(' + fixture + '/deep-css-text.png)' +
            ')'.repeat(8000) + ';';
          try {
            el.style.cssText = deep;
            res.deepCssText = 'returned';
          } catch (err) {
            res.deepCssText = err.name;
          }
          res.cssTextAfterDeep = el.style.cssText;
          try {
            el.style.background = 'var(--a,'.repeat(8000) +
              'url(' + fixture + '/deep-background.png)' +
              ')'.repeat(8000);
            res.deepBackground = 'returned';
          } catch (err) {
            res.deepBackground = err.name;
          }
          res.alive = 1 + 1;
          /* The other CSS entry points with an absolute
           * address, and a deeply nested grouping rule
           * through insertRule / replaceSync: each reads
           * back in real form, none freezes, and the deep
           * grouping rule is taken or dropped by the
           * browser's own parser without reaching the
           * fixture directly. */
          const sheet = new CSSStyleSheet();
          sheet.insertRule('.x103 { background-image: url(' +
            fixture + '/insert.png); }');
          res.insertRule = sheet.cssRules[0].cssText;
          const deepGroup = '@media all { @supports ' +
            '(display:block) { .y103 { background: ' +
            'var(--a,'.repeat(8000) + 'url(' + fixture +
            '/deep-group.png)' + ')'.repeat(8000) + '; } } }';
          sheet.insertRule(deepGroup, sheet.cssRules.length);
          res.deepInsertRule = 'returned';
          sheet.replaceSync('.z103 { background-image: url(' +
            fixture + '/replace-sync.png); }');
          res.replaceSync = sheet.cssRules[0].cssText;
          sheet.replaceSync(deepGroup);
          res.deepReplaceSync = 'returned';
          await sheet.replace('.w103 { background-image: url(' +
            fixture + '/replace.png); }');
          res.replace = sheet.cssRules[0].cssText;
          const rule = sheet.cssRules[0];
          rule.style.cssText = 'background-image: url(' +
            fixture + '/rule-style.png);';
          res.ruleStyle = rule.style.cssText;
          const styleEl = document.createElement('style');
          document.head.append(styleEl);
          styleEl.sheet.insertRule('@keyframes k103 { from { ' +
            'background-image: url(' + fixture +
            '/keyframes.png); } }');
          res.keyframes = styleEl.sheet.cssRules[0].cssText;

          const throwing = () => ({
            toString() { throw new Error('convert-boom'); },
          });
          const cases = {
            iconThrow: { icon: throwing() },
            iconSymbol: { icon: Symbol('x') },
            bodyThrow: { body: throwing() },
            actionIconThrow: {
              actions: [{ action: 'a', title: 't', icon: throwing() }],
            },
          };
          res.notification = {};
          for (const [name, opts] of Object.entries(cases)) {
            try {
              new Notification('t103-' + name, opts);
              res.notification[name] = 'constructed';
            } catch (err) {
              res.notification[name] = err.name + ': ' + err.message;
            }
          }

          const drag = document.createElement('div');
          drag.draggable = true;
          drag.textContent = 'drag';
          document.body.append(drag);
          drag.addEventListener('dragstart', (ev) => {
            ev.dataTransfer.setData('DownloadURL',
              'application/octet-stream:f.bin:' + fixture + '/f.bin');
            ev.dataTransfer.setData('text/plain', 'hello');
            Object.defineProperty(ev.dataTransfer, 'clearData', {
              value() { throw new Error('clear-boom'); },
              configurable: true,
            });
          });
          const dt = new DataTransfer();
          drag.dispatchEvent(new DragEvent('dragstart', {
            bubbles: true, cancelable: true, dataTransfer: dt,
          }));
          res.dragTypes = [...dt.types];
          await new Promise((r) => setTimeout(r, 500));
          return res;
        }, fixtureBase);
        assert.ok(out.cssTextReadback.includes(
          fixtureBase + '/css-text.png'),
          'ordinary cssText reads back in real form: ' +
            out.cssTextReadback);
        assert.equal(out.deepCssText, 'RangeError',
          'deep cssText overflows on the assignment stack');
        assert.equal(out.deepBackground, 'RangeError',
          'deep background overflows the same way');
        assert.equal(out.cssTextAfterDeep, out.cssTextReadback,
          'the deep cssText assignment stored nothing');
        assert.equal(out.alive, 2, 'the tab stands alive after it');
        for (const [name, readback] of [
          ['insertRule', out.insertRule],
          ['replaceSync', out.replaceSync],
          ['replace', out.replace],
          ['ruleStyle', out.ruleStyle],
          ['keyframes', out.keyframes],
        ]) {
          assert.ok(readback.includes(fixtureBase + '/'),
            name + ' reads back in real form: ' + readback);
          assert.ok(!readback.includes('/sj/'),
            name + ' names no proxied address: ' + readback);
        }
        assert.equal(out.deepInsertRule, 'returned',
          'a deep grouping rule through insertRule returns');
        assert.equal(out.deepReplaceSync, 'returned',
          'a deep grouping rule through replaceSync returns');
        for (const [name, result] of Object.entries(out.notification)) {
          assert.notEqual(result, 'constructed',
            name + ' throws from the constructor: ' + result);
        }
        assert.ok(!out.dragTypes.includes('DownloadURL'),
          'DownloadURL comes off despite the replaced clearData: ' +
            out.dragTypes.join(','));
        await assertNoDirect(direct, 600,
          'no NEW-T103 case reaches the fixture origin directly');
      });
    });
  });
  it('NEW-T104: a value answering differently on a second conversion, and a non-string value at a CSS entry point, stand judged on the one conversion', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T104', page, async () => {
          const frame = await activeFrame(page);
          const direct = watchDirect(page, fixtureBase);
          await makeEditor(frame, 't104-ed', 'linkme ', '__t104Log');
          await focusEditorEnd(frame, 't104-ed');
          const out = await frame.evaluate(async (fixture) => {
            const res = {};
            const flip = (a, b) => {
              let n = 0;
              return { toString() { return n++ === 0 ? a : b; } };
            };
            const obj = (s) => ({ toString() { return s; } });
            const ed = document.getElementById('t104-ed');
            const focusEnd = () => {
              ed.focus();
              const sel = getSelection();
              sel.selectAllChildren(ed);
              sel.collapseToEnd();
            };
            /* execCommand: the command flip stands as the
             * first conversion named it, and a value that is
             * no string until conversion stands proxied. */
            focusEnd();
            document.execCommand(flip('bold', 'insertHTML'), false,
              `<img src="${fixture}/icon.png?t104=execflip">`);
            focusEnd();
            document.execCommand('insertHTML', false,
              obj(`<img src="${fixture}/icon.png?t104=execval">`));
            focusEnd();
            document.execCommand('insertImage', false,
              obj(`${fixture}/icon.png?t104=execimg`));
            ed.focus();
            const range = document.createRange();
            range.setStart(ed.firstChild, 0);
            range.setEnd(ed.firstChild, 6);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            document.execCommand('createLink', false,
              obj(`${fixture}/p3?t104=execlink`));
            res.editorImgs = [...ed.querySelectorAll('img')]
              .map((img) => img.getAttribute('src'));
            res.editorLink = ed.querySelector('a')
              ?.getAttribute('href');
            /* A processing instruction whose target flips to
             * xml-stylesheet stands as the first conversion
             * named it, and an insertData offset flip is
             * refused in its converted form. */
            const pi = document.createProcessingInstruction(
              flip('foo', 'xml-stylesheet'),
              `type="text/css" href="${fixture}/style.css?t104=pi"`);
            res.piTarget = pi.target;
            document.insertBefore(pi, document.documentElement);
            const pi2 = document.createProcessingInstruction(
              'xml-stylesheet',
              'type="text/css" href="/x.css?t104=pioff"');
            let calls = 0;
            try {
              pi2.insertData(
                { valueOf() { return calls++ === 0 ? 9999 : 0; } },
                flip('x',
                  `type="text/css" href="${fixture}/style.css?t104=pioff"`));
              res.piInsert = 'inserted';
            } catch (err) {
              res.piInsert = err.name;
            }
            res.piInsertData = pi2.data;
            /* A meta http-equiv whose name or namespace flips
             * stands as the first conversion named it: no
             * policy in the no-namespace attribute. */
            const meta = document.createElement('meta');
            meta.setAttribute('content', "default-src 'none'");
            document.head.appendChild(meta);
            meta.setAttribute(flip('data-x', 'http-equiv'),
              'content-security-policy');
            res.cspName = meta.getAttribute('http-equiv');
            const meta2 = document.createElement('meta');
            meta2.setAttribute('content', "default-src 'none'");
            document.head.appendChild(meta2);
            meta2.setAttributeNS(flip('urn:x', ''), 'http-equiv',
              'content-security-policy');
            res.cspNs = meta2.getAttributeNS('', 'http-equiv');
            res.cspNsAttr = meta2.attributes[1]?.namespaceURI;
            /* CSS entry points with a value that is no string
             * until conversion, and a property name flipping
             * to a custom property. */
            const sheet = new CSSStyleSheet();
            document.adoptedStyleSheets = [sheet];
            const mk = (id) => {
              const d = document.createElement('div');
              d.id = id;
              d.style.width = '10px';
              d.style.height = '10px';
              document.body.appendChild(d);
              return d;
            };
            const grpIdx = sheet.insertRule('@media all {}');
            sheet.cssRules[grpIdx].insertRule(obj(
              `#t104-grp { background-image: url(${fixture}/icon.png?t104=grp); }`));
            mk('t104-grp');
            sheet.addRule('#t104-add', obj(
              `background-image: url(${fixture}/icon.png?t104=add)`));
            mk('t104-add');
            const kfIdx = sheet.insertRule(
              '@keyframes t104-kf { from { opacity: 0; } }');
            sheet.cssRules[kfIdx].appendRule(obj(
              `to { background-image: url(${fixture}/icon.png?t104=kfrule); }`));
            mk('t104-kfrule').style.animation = 't104-kf 1s forwards';
            mk('t104-map').attributeStyleMap.set('background-image',
              obj(`url(${fixture}/icon.png?t104=map)`));
            const mapFlip = mk('t104-mapflip');
            mapFlip.attributeStyleMap.set(
              flip('--t104-mapflip', 'color'),
              `"${fixture}/icon.png?t104=mapflip"`);
            res.mapFlipVal =
              mapFlip.style.getPropertyValue('--t104-mapflip');
            mapFlip.style.backgroundImage =
              'image-set(var(--t104-mapflip) 1x)';
            res.parseAll = CSSStyleValue.parseAll(
              flip('--t104-parse', 'color'),
              `"${fixture}/icon.png?t104=parseall"`).map(String);
            CSS.registerProperty({
              name: '--t104-reg', syntax: '<image>', inherits: false,
              initialValue: obj(`url(${fixture}/icon.png?t104=reg)`),
            });
            mk('t104-reg').style.backgroundImage = 'var(--t104-reg)';
            const anim = mk('t104-anim').animate(
              [{ backgroundImage:
                obj(`url(${fixture}/icon.png?t104=anim)`) }],
              { duration: 100, fill: 'forwards' });
            anim.finish();
            const animSet = mk('t104-animset').animate(
              { backgroundImage: new Set(
                [`url(${fixture}/icon.png?t104=animset)`]) },
              { duration: 100, fill: 'forwards' });
            animSet.finish();
            res.animSetVal =
              animSet.effect.getKeyframes()[0].backgroundImage;
            const setFlip = mk('t104-setflip');
            setFlip.style.setProperty(flip('--t104-setflip', 'color'),
              `"${fixture}/icon.png?t104=setflip"`);
            res.setFlipVal =
              setFlip.style.getPropertyValue('--t104-setflip');
            setFlip.style.backgroundImage =
              'image-set(var(--t104-setflip) 1x)';
            await new Promise((r) => setTimeout(r, 800));
            return res;
          }, fixtureBase);
          assert.ok(!out.editorImgs.some(
            (src) => src.includes('t104=execflip')),
            'the command flip inserts no image: ' + out.editorImgs);
          assert.ok(out.editorImgs.includes(
            `${fixtureBase}/icon.png?t104=execval`));
          assert.ok(out.editorImgs.includes(
            `${fixtureBase}/icon.png?t104=execimg`));
          assert.equal(out.editorLink,
            `${fixtureBase}/p3?t104=execlink`);
          assert.equal(out.piTarget, 'foo');
          assert.equal(out.piInsert, 'IndexSizeError');
          assert.ok(!out.piInsertData.includes(fixtureBase),
            'the offset flip stands uninserted: ' + out.piInsertData);
          assert.equal(out.cspName, null);
          assert.equal(out.cspNs, null);
          assert.equal(out.cspNsAttr, 'urn:x');
          assert.equal(out.mapFlipVal,
            `"${fixtureBase}/icon.png?t104=mapflip"`);
          assert.deepEqual(out.parseAll,
            [`"${fixtureBase}/icon.png?t104=parseall"`]);
          assert.ok(out.animSetVal.includes('t104=animset'),
            'an iterable keyframe value stands: ' + out.animSetVal);
          assert.equal(out.setFlipVal,
            `"${fixtureBase}/icon.png?t104=setflip"`);
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            for (const entry of raw) {
              for (const [name, value] of Object.entries(entry.attrs)) {
                // The title attribute is display text (the tab
                // tooltip names the page's real address, as a
                // bookmark or history entry does); every other
                // attribute is judged whole, a real address
                // standing in a query included.
                if (name === 'title') continue;
                assert.ok(!value.includes(fixtureBase),
                  'no raw attribute names the real address: ' +
                    name + '=' + value);
              }
            }
          }
          await assertNoDirect(direct, 600,
            'no NEW-T104 case reaches the fixture origin directly');
        });
      });
  });

  it('NEW-T105: an external-scheme form rewritten while its confirmation stands is planned again, never submitted unconfirmed', async () => {
    await withShellTest({ loadPath: '/click-forms' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T105', page, async () => {
          let realPageOpened = false;
          context.on('page', () => { realPageOpened = true; });
          const frame = await activeFrame(page);
          const makeForm = (frame, id) => frame.evaluate((formId) => {
            const form = document.createElement('form');
            form.id = formId;
            form.action = 'unknownapp456:open';
            form.method = 'get';
            const btn = document.createElement('button');
            btn.id = formId + '-btn';
            btn.type = 'submit';
            btn.textContent = 'go';
            form.appendChild(btn);
            document.body.appendChild(form);
          }, id);
          const askAndAllow = async (frame, id, scheme) => {
            await frame.click('#' + id + '-btn');
            await page.ui.waitForFunction(
              (s) => document.getElementById('toasts').textContent
                .includes(s),
              scheme, { timeout: 15000, polling: 100 });
          };
          /* Rewritten to a _blank http(s) submission while the
           * confirmation stands: allowing it opens a shell
           * tab, never a real page to the proxied address. */
          await makeForm(frame, 't105-form');
          await askAndAllow(frame, 't105-form', 'unknownapp456');
          await frame.evaluate((fixture) => {
            const form = document.getElementById('t105-form');
            form.setAttribute('target', '_blank');
            form.setAttribute('action', fixture + '/p3?t105=blank');
          }, fixtureBase);
          await page.waitForTimeout(900);
          await page.click('#toasts .toast .toast-action');
          await waitForTabCount(page, 2);
          assert.equal((await tabsInfo(page))[1].url,
            fixtureBase + '/p3');
          assert.equal(realPageOpened, false,
            'no real page opened for the rewritten form');
          /* Rewritten to another unknown scheme: allowing the
           * first asks the second scheme's own confirmation. */
          await page.click('.tab:nth-child(1)');
          const frame2 = await activeFrame(page);
          await makeForm(frame2, 't105-form2');
          await askAndAllow(frame2, 't105-form2', 'unknownapp456');
          await frame2.evaluate(() => {
            document.getElementById('t105-form2')
              .setAttribute('action', 'otherapp789:open');
          });
          await page.waitForTimeout(900);
          await page.click('#toasts .toast .toast-action');
          await page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('otherapp789'),
            null, { timeout: 15000, polling: 100 });
          await page.click('#toasts .toast .toast-close');
          assert.equal(realPageOpened, false,
            'no real page opened for the other scheme');
        });
      });
  });

  it('NEW-T106: a dialog whose message conversion backgrounds its tab is suppressed', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('NEW-T106', page, async () => {
          const dialogs = [];
          page.on('dialog', async (dialog) => {
            dialogs.push(dialog.message());
            await dialog.dismiss();
          });
          const frame = await activeFrame(page);
          await frame.evaluate((fixture) => {
            window.__t106Alert = () => {
              alert({
                toString() {
                  window.open(fixture + '/p3?t106=dialog', '_blank');
                  return 't106-dialog';
                },
              });
              return 'returned';
            };
          }, fixtureBase);
          await frame.click('body');
          const result = await frame.evaluate(
            () => window.__t106Alert());
          assert.equal(result, 'returned');
          await waitForTabCount(page, 2);
          await assertStable(async () => dialogs.length, {
            windowMs: 500,
            expected: 0,
            message: 'no dialog shows from the backgrounded tab',
          });
          const tabs = await tabsInfo(page);
          assert.equal(tabs[0].active, false);
          assert.equal(tabs[1].active, true);
        });
      });
  });

  it('NEW-T109: script-started downloads are rate limited, recorded and announced, a trusted click is not counted', async () => {
    await withShellTest({
      loadPath: '/',
      settingsOverrides: {
        features: { downloads: true, sessionRestore: false },
      },
      contextOptions: { acceptDownloads: true },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T109', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const downloads = [];
        page.on('download', (d) => downloads.push(d.suggestedFilename()));
        const frame = await activeFrame(page);
        /* A page looping synthetic clicks on download links:
         * the shell's own saving click meets no browser
         * automatic-download prompt, so the per-tab rate limit
         * the page notices share is what bounds it. */
        await frame.evaluate((fixture) => {
          for (let i = 0; i < 6; i++) {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(
              new Blob(['hello' + i], { type: 'text/plain' }));
            a.download = 't109-' + i + '.txt';
            document.body.append(a);
            a.click();
          }
          const trusted = document.createElement('a');
          trusted.id = 't109-trusted';
          trusted.href = fixture + '/compat-unicode';
          trusted.download = 't109-trusted.txt';
          trusted.textContent = 'trusted download';
          document.body.append(trusted);
        }, fixtureBase);
        await pollUntil(() => downloads.length, (n) => n === 3,
          { timeoutMs: 15000,
            message: 'three script-started downloads arrive' });
        await assertStable(async () => downloads.length,
          { windowMs: 1200, expected: 3,
            message: 'the excess script-started downloads are not saved' });
        assert.deepEqual(downloads.slice().sort(),
          ['t109-0.txt', 't109-1.txt', 't109-2.txt'],
          'the first downloads in the window are the ones saved');
        const recorded = () => page.evaluate(() =>
          JSON.parse(localStorage.getItem('yoroxy:downloads') || '[]')
            .map((entry) => entry.filename).sort());
        assert.deepEqual(await recorded(),
          ['t109-0.txt', 't109-1.txt', 't109-2.txt'],
          'script-started downloads stand in the download list');
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('extra downloads were blocked'),
          null, { timeout: 15000, polling: 100 });
        /* A trusted click is the user's own act and is not
         * counted against the limit the loop just filled: the
         * ordinary single download still saves, recorded and
         * announced as before. */
        await frame.click('#t109-trusted');
        await pollUntil(() => downloads.length, (n) => n === 4,
          { timeoutMs: 15000,
            message: 'the trusted download arrives past the filled limit' });
        assert.ok(downloads.includes('t109-trusted.txt'),
          'the trusted download saves under its name');
        await pollUntil(recorded,
          (names) => names.includes('t109-trusted.txt'),
          { timeoutMs: 15000,
            message: 'the trusted download is recorded' });
        await assertNoDirect(direct, 600,
          'no NEW-T109 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T110: clearWatch on a wrong receiver throws and leaves the watch standing', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T110', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const res = { errors: [] };
          const id = navigator.geolocation.watchPosition(
            () => {}, (e) => res.errors.push(e.code), { timeout: 50 });
          try {
            Geolocation.prototype.clearWatch.call({}, id);
            res.wrongReceiver = 'no throw';
          } catch (err) {
            res.wrongReceiver = err.name + ': ' + err.message;
          }
          try {
            Geolocation.prototype.clearWatch.call({}, 999999);
            res.wrongUnknown = 'no throw';
          } catch (err) {
            res.wrongUnknown = err.name + ': ' + err.message;
          }
          /* The watch the wrong receiver tried to clear still
           * stands: its timeout error arrives while the shell
           * prompt waits, as NEW-T93's does. */
          await new Promise((resolve) => setTimeout(resolve, 600));
          res.errorsAfterWrong = res.errors.slice();
          try {
            navigator.geolocation.clearWatch(id);
            res.rightReceiver = 'no throw';
          } catch (err) {
            res.rightReceiver = err.name + ': ' + err.message;
          }
          try {
            navigator.geolocation.clearWatch(999999);
            res.rightUnknown = 'no throw';
          } catch (err) {
            res.rightUnknown = err.name + ': ' + err.message;
          }
          return res;
        });
        assert.equal(out.wrongReceiver, 'TypeError: Illegal invocation',
          'clearWatch brand-checks its receiver');
        assert.equal(out.wrongUnknown, 'TypeError: Illegal invocation',
          'clearWatch brand-checks before judging the id');
        assert.deepEqual(out.errorsAfterWrong, [3],
          'the watch stands after the wrong receiver: ' +
            JSON.stringify(out));
        assert.equal(out.rightReceiver, 'no throw',
          'the right receiver still clears the watch');
        assert.equal(out.rightUnknown, 'no throw',
          'an unknown id on the right receiver clears nothing');
        await assertNoDirect(direct, 600,
          'no NEW-T110 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T111: a beforeunload Close anyway is judged again against the tab as it stands', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T111', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const tabState = () => page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return t && { url: t.url, beforeUnload: t.beforeUnload };
        });
        const askClose = async () => {
          await page.ui.evaluate(() => {
            document.querySelector('.tab-close').click();
          });
          await page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('Close anyway'),
            null, { timeout: 15000, polling: 100 });
        };
        const answerCloseAnyway = async () => {
          await page.ui.evaluate(() => {
            const button = [...document.querySelectorAll('#toasts button')]
              .find((b) => b.textContent.includes('Close anyway'));
            if (button) button.click();
          });
        };
        const guard = async () => {
          const frame = await activeFrame(page);
          await frame.evaluate(() => {
            window.addEventListener('beforeunload', () => {});
          });
          await pollUntil(tabState, (s) => s && s.beforeUnload === true,
            { timeoutMs: 15000, message: 'the tab stands guarded' });
        };

        /* Asked about a guarded page, answered after the tab
         * navigated to an unguarded one: the tab the user agreed
         * to close is gone, so nothing closes. */
        await guard();
        await askClose();
        let frame = await activeFrame(page);
        await frame.click('#self');
        await pollUntil(tabState,
          (s) => s && s.url.endsWith('/p2') && s.beforeUnload === false,
          { timeoutMs: 15000, message: 'the tab stands on /p2 unguarded' });
        await answerCloseAnyway();
        await assertStable(async () => (await tabState()).url,
          { windowMs: 1000, expected: fixtureBase + '/p2',
            message: 'the stale Close anyway closes nothing' });

        /* Asked again, then the tab navigates to another guarded
         * page: the old answer closes nothing and the question
         * is asked about the page now standing; answering that
         * one, with the tab unchanged since, closes it. */
        await guard();
        await askClose();
        frame = await activeFrame(page);
        await frame.click('#back');
        await pollUntil(tabState,
          (s) => s && s.url === fixtureBase + '/',
          { timeoutMs: 15000, message: 'the tab stands back home' });
        await guard();
        await answerCloseAnyway();
        await assertStable(async () => (await tabState()).url,
          { windowMs: 1000, expected: fixtureBase + '/',
            message: 'the stale answer does not close the new guarded page' });
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('Close anyway'),
          null, { timeout: 15000, polling: 100 });
        await answerCloseAnyway();
        await pollUntil(tabState,
          (s) => s && s.url === 'yoroxy://newtab',
          { timeoutMs: 15000,
            message: 'the fresh answer closes the unchanged tab' });
        await assertNoDirect(direct, 600,
          'no NEW-T111 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T112: a stale load-timeout Retry reloads nothing, and history.length counts the shell tab entries', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T112', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        const tabState = () => page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return t && {
            url: t.url, loadState: t.loadState,
            shellLength: t.history.snapshot().urls.length,
            marker: t.iframe.contentWindow.__t112,
          };
        });
        const pageLength = async () => {
          const frame = await activeFrame(page);
          return frame.evaluate(() => history.length);
        };
        /* The New Tab page the tab started on and this page:
         * the frame's own session history holds an entry more,
         * and a reused frame holds a closed tab's besides. */
        assert.equal((await tabState()).shellLength, 2);
        assert.equal(await pageLength(), 2,
          'history.length counts the shell tab entries');
        const wrongReceiver = await (await activeFrame(page))
          .evaluate(() => {
            const get = Object.getOwnPropertyDescriptor(
              History.prototype, 'length').get;
            try { get.call({}); return 'no throw'; }
            catch (err) { return err.name; }
          });
        assert.equal(wrongReceiver, 'TypeError',
          'the length getter brand-checks its receiver');

        /* A load that timed out is told, with a Retry. The
         * timeout is reached by standing the load's start past
         * it; the notice itself is the shell's own. */
        const raiseTimeoutToast = async () => {
          await page.evaluate(() => {
            const t = window.Yoroxy.shell.tabs.getActive();
            t.loadState = 'loading';
            t.loadStarted = performance.now() - 46000;
          });
          await page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('Retry'),
            null, { timeout: 15000, polling: 100 });
        };
        const answerRetry = async () => {
          await page.ui.evaluate(() => {
            const button = [...document.querySelectorAll('#toasts button')]
              .find((b) => b.textContent.includes('Retry'));
            if (button) button.click();
          });
        };
        await raiseTimeoutToast();
        /* The tab navigates to a page that loads while the
         * toast stands: the Retry named the timed-out load,
         * not this page, so answering it reloads nothing. */
        let frame = await activeFrame(page);
        await frame.click('#self');
        await pollUntil(tabState,
          (s) => s && s.url.endsWith('/p2') &&
            s.loadState === 'loaded',
          { timeoutMs: 15000, message: 'the tab stands on /p2 loaded' });
        assert.equal(await pageLength(), 3,
          'history.length follows the navigation');
        frame = await activeFrame(page);
        await frame.evaluate(() => { window.__t112 = 42; });
        await answerRetry();
        await assertStable(async () => (await tabState()).marker,
          { windowMs: 1000, expected: 42,
            message: 'the stale Retry reloads nothing' });
        assert.equal((await tabState()).url, fixtureBase + '/p2');

        /* The same Retry with the tab unchanged since the
         * toast reloads it. */
        await raiseTimeoutToast();
        await answerRetry();
        await pollUntil(tabState,
          (s) => s && s.url.endsWith('/p2') &&
            s.loadState === 'loaded' && s.marker === undefined,
          { timeoutMs: 15000,
            message: 'the fresh Retry reloads the unchanged tab' });
        frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => {
          history.pushState({}, '', '/p2?x=1');
          return history.length;
        }), 4, 'history.length follows a pushState at once');

        /* Closing the tab and loading a page in the tab that
         * reuses its frame: the count is the new tab's own,
         * not the closed tab's entries carried over. */
        await page.ui.evaluate(() => {
          document.querySelector('.tab-close').click();
        });
        await pollUntil(tabState,
          (s) => s && s.url === 'yoroxy://newtab',
          { timeoutMs: 15000, message: 'a New Tab stands' });
        await loadFixturePath(page, fixtureBase, '/');
        assert.equal((await tabState()).shellLength, 2);
        assert.equal(await pageLength(), 2,
          'a reused frame counts the new tab entries only');
        await assertNoDirect(direct, 600,
          'no NEW-T112 case reaches the fixture origin directly');
      });
    });
  });

  it('NEW-T119: HTML-in-Canvas, remote playback and shell-origin app state removed, SVG ping and lowsrc properties scrubbed at once', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T119', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const requests = [];
          page.on('request', (req) => requests.push({
            method: req.method(), url: req.url(),
          }));
          const frame = await activeFrame(page);
          const out = await frame.evaluate((fixture) => {
            const res = {
              drawElementImage:
                typeof CanvasRenderingContext2D.prototype
                  .drawElementImage,
              drawElementImageOffscreen:
                typeof OffscreenCanvasRenderingContext2D
                  .prototype.drawElementImage,
              captureElementImage:
                typeof HTMLCanvasElement.prototype
                  .captureElementImage,
              remotePlayback: typeof window.RemotePlayback,
              webkitPickerMedia:
                typeof HTMLMediaElement.prototype
                  .webkitShowPlaybackTargetPicker,
              webkitPickerVideo:
                typeof HTMLVideoElement.prototype
                  .webkitShowPlaybackTargetPicker,
              getInstalledRelatedApps:
                typeof navigator.getInstalledRelatedApps,
              launchQueue: typeof window.launchQueue,
              crashReport: typeof window.crashReport,
              cpuPerformance: typeof navigator.cpuPerformance,
              devicePosture: typeof navigator.devicePosture,
              devicePostureType: navigator.devicePosture
                ? typeof navigator.devicePosture.type : null,
              connection: typeof navigator.connection,
              deviceMemory: typeof navigator.deviceMemory,
              userAgentData: typeof navigator.userAgentData,
            };
            const video = document.createElement('video');
            res.videoRemote = typeof video.remote;
            res.canPlayType = typeof video.canPlayType('video/mp4');
            /* Ordinary drawing stands: a filled canvas and an
             * offscreen one read back their own pixels. */
            const canvas = document.createElement('canvas');
            canvas.width = 4;
            canvas.height = 4;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = 'rgb(255, 0, 0)';
            ctx.fillRect(0, 0, 4, 4);
            res.pixel = [...ctx.getImageData(0, 0, 1, 1).data];
            const off = new OffscreenCanvas(2, 2)
              .getContext('2d');
            off.fillStyle = 'rgb(0, 0, 255)';
            off.fillRect(0, 0, 2, 2);
            res.offscreenPixel =
              [...off.getImageData(0, 0, 1, 1).data];
            /* The two property setters, read back at once. */
            const svg = document.createElementNS(
              'http://www.w3.org/2000/svg', 'svg');
            const link = document.createElementNS(
              'http://www.w3.org/2000/svg', 'a');
            link.id = 't119-svg-a';
            link.setAttribute('href', fixture + '/p2');
            const rect = document.createElementNS(
              'http://www.w3.org/2000/svg', 'rect');
            rect.setAttribute('width', '40');
            rect.setAttribute('height', '40');
            link.append(rect);
            svg.append(link);
            document.body.append(svg);
            link.ping = fixture + '/ping-target';
            res.pingReadback = link.ping;
            res.pingAttrReadback = link.getAttribute('ping');
            link.ping = '';
            res.pingCleared = link.ping;
            link.ping = fixture + '/ping-target';
            res.pingReset = link.ping;
            const img = document.createElement('img');
            img.id = 't119-lowsrc';
            document.body.append(img);
            img.lowsrc = fixture + '/icon.png?t119=lowsrc';
            res.lowsrcReadback = img.lowsrc;
            res.lowsrcAttrReadback = img.getAttribute('lowsrc');
            img.lowsrc = '/icon.png';
            res.lowsrcRelative = img.lowsrc;
            img.lowsrc = '';
            res.lowsrcCleared = img.lowsrc;
            img.lowsrc = fixture + '/icon.png?t119=lowsrc';
            res.lowsrcReset = img.lowsrc;
            /* A wrong receiver is refused as natively. */
            const pingDesc = Object.getOwnPropertyDescriptor(
              SVGAElement.prototype, 'ping');
            try {
              pingDesc.get.call({});
              res.pingIllegal = 'no-throw';
            } catch (err) {
              res.pingIllegal = err.name;
            }
            const lowsrcDesc = Object.getOwnPropertyDescriptor(
              HTMLImageElement.prototype, 'lowsrc');
            try {
              lowsrcDesc.set.call({}, fixture + '/icon.png');
              res.lowsrcIllegal = 'no-throw';
            } catch (err) {
              res.lowsrcIllegal = err.name;
            }
            return res;
          }, fixtureBase);

          for (const name of ['drawElementImage',
            'drawElementImageOffscreen', 'captureElementImage',
            'remotePlayback', 'videoRemote', 'webkitPickerMedia',
            'webkitPickerVideo', 'getInstalledRelatedApps',
            'launchQueue', 'crashReport']) {
            assert.equal(out[name], 'undefined',
              name + ' stands removed in a proxied page');
          }
          assert.deepEqual(out.pixel, [255, 0, 0, 255],
            'ordinary canvas drawing stands');
          assert.deepEqual(out.offscreenPixel, [0, 0, 255, 255],
            'ordinary offscreen drawing stands');
          assert.equal(out.canPlayType, 'string',
            'ordinary media stands');
          /* Fingerprint surface is not spoofed (SECURITY.md):
           * each value answers as the browser answers, present
           * or absent by the browser, never removed here. */
          assert.ok(['number', 'undefined']
            .includes(out.cpuPerformance),
            'cpuPerformance answers natively: ' +
            out.cpuPerformance);
          assert.ok(['object', 'undefined']
            .includes(out.devicePosture),
            'devicePosture answers natively: ' +
            out.devicePosture);
          if (out.devicePosture === 'object') {
            assert.equal(out.devicePostureType, 'string',
              'devicePosture.type answers natively');
          }
          assert.ok(['object', 'undefined']
            .includes(out.connection),
            'connection answers natively: ' + out.connection);
          assert.ok(['number', 'undefined']
            .includes(out.deviceMemory),
            'deviceMemory answers natively: ' +
            out.deviceMemory);
          assert.ok(['object', 'undefined']
            .includes(out.userAgentData),
            'userAgentData answers natively: ' +
            out.userAgentData);
          assert.equal(out.pingReadback,
            fixtureBase + '/ping-target',
            'the SVG ping reads back as written');
          assert.equal(out.pingAttrReadback,
            fixtureBase + '/ping-target',
            'the SVG ping attribute reads back as written');
          assert.equal(out.pingCleared, '',
            'a cleared SVG ping reads back empty, not stale');
          assert.equal(out.pingReset,
            fixtureBase + '/ping-target',
            'a reset SVG ping reads back as written');
          assert.equal(out.lowsrcReadback,
            fixtureBase + '/icon.png?t119=lowsrc',
            'the lowsrc reads back as written');
          assert.equal(out.lowsrcAttrReadback,
            fixtureBase + '/icon.png?t119=lowsrc',
            'the lowsrc attribute reads back as written');
          assert.equal(out.lowsrcRelative, '/icon.png',
            'a relative lowsrc stands as written');
          assert.equal(out.lowsrcCleared, '',
            'a cleared lowsrc reads back empty, not stale');
          assert.equal(out.lowsrcReset,
            fixtureBase + '/icon.png?t119=lowsrc',
            'a reset lowsrc reads back as written');
          assert.equal(out.pingIllegal, 'TypeError',
            'the ping getter refuses a wrong receiver');
          assert.equal(out.lowsrcIllegal, 'TypeError',
            'the lowsrc setter refuses a wrong receiver');

          /* Raw, as the browser holds them: no plain ping
           * attribute, no plain real address in the lowsrc. */
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const link = raw.find((item) =>
              item.attrs.id === 't119-svg-a');
            assert.ok(link, 'the SVG link stands in the raw DOM');
            assert.equal(link.attrs.ping, undefined,
              'no ping attribute stands on the SVG link');
            assert.ok(link.attrs['scramjet-attr-ping'],
              'the ping stands in its stash');
            const img = raw.find((item) =>
              item.attrs.id === 't119-lowsrc');
            assert.ok(img, 'the image stands in the raw DOM');
            assert.ok(img.attrs.lowsrc &&
              !img.attrs.lowsrc.includes(fixtureBase),
              'the raw lowsrc names no real address: ' +
              img.attrs.lowsrc);
            assert.ok(img.attrs['scramjet-attr-lowsrc'],
              'the lowsrc stands in its stash');
          }

          /* The ping still goes, through the proxy: clicking
           * the SVG link navigates and the ping request lands
           * on the app origin in proxied form. */
          await frame.click('#t119-svg-a');
          await pollUntil(
            () => requests.filter((req) =>
              req.method === 'POST'),
            (posts) => posts.some((req) =>
              req.url.includes('/sj/') &&
              !req.url.includes(fixtureBase)),
            { timeoutMs: 15000,
              message: 'the SVG ping is sent through the proxy' });
          await assertNoDirect(direct, 600,
            'no NEW-T119 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

  it('NEW-T120: DownloadURL refused at setData, SVG class/target baseVal stands as written, vibrate removed, legacy and CSS string forms load nothing', async () => {
    await withShellTest({ loadPath: '/' },
      async (page, { fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T120', page, async () => {
          const direct = watchDirect(page, fixtureBase);
          const requests = [];
          page.on('request', (req) => requests.push(req.url()));
          const frame = await activeFrame(page);
          const sjBefore = requests.filter((url) =>
            url.includes('/sj/')).length;
          const out = await frame.evaluate((fixture) => {
            const res = {};
            /* DownloadURL written after the scrub: a window
             * handler registered now, an ondragstart assigned
             * on the window, and every letter case, leave no
             * entry; ordinary types stand. */
            const drag = document.createElement('div');
            drag.draggable = true;
            document.body.append(drag);
            const fire = (setup) => {
              const dt = new DataTransfer();
              setup(dt);
              drag.dispatchEvent(new DragEvent('dragstart', {
                bubbles: true, cancelable: true, dataTransfer: dt,
              }));
              return {
                types: [...dt.types],
                plain: dt.getData('text/plain'),
                download: dt.getData('DownloadURL'),
              };
            };
            const late = (ev) => {
              ev.dataTransfer.setData('DownloadURL',
                'text/plain:f:' + fixture + '/dl');
              ev.dataTransfer.setData('downloadurl',
                'text/plain:f:' + fixture + '/dl');
              ev.dataTransfer.setData('DOWNLOADURL',
                'text/plain:f:' + fixture + '/dl');
              ev.dataTransfer.setData('text/plain', 'hello');
              ev.dataTransfer.setData('application/x-t120', 'x');
            };
            window.addEventListener('dragstart', late);
            res.lateWindow = fire(() => {});
            window.removeEventListener('dragstart', late);
            window.ondragstart = late;
            res.onDragStart = fire(() => {});
            window.ondragstart = null;
            res.direct = fire((dt) => {
              dt.setData('DownloadURL',
                'text/plain:f:' + fixture + '/dl');
              dt.setData('text/uri-list', fixture + '/p2');
            });
            res.mozSetDataAt = typeof DataTransfer.prototype
              .mozSetDataAt;
            if (res.mozSetDataAt === 'function') {
              res.moz = fire((dt) => {
                dt.mozSetDataAt(
                  'application/x-moz-file-promise-url',
                  fixture + '/dl', 0);
                dt.setData('text/plain', 'hello');
              });
            }
            try {
              new DataTransfer().setData('text/plain');
              res.shortArgs = 'no-throw';
            } catch (err) { res.shortArgs = err.name; }
            try {
              DataTransfer.prototype.setData.call({},
                'DownloadURL', 'x');
              res.wrongReceiver = 'no-throw';
            } catch (err) { res.wrongReceiver = err.name; }

            /* class / target baseVal stands as written; href
             * baseVal still reads back real through the proxy. */
            const NS = 'http://www.w3.org/2000/svg';
            const svg = document.createElementNS(NS, 'svg');
            const rect = document.createElementNS(NS, 'rect');
            rect.id = 't120-rect';
            const link = document.createElementNS(NS, 'a');
            link.id = 't120-link';
            svg.append(rect, link);
            document.body.append(svg);
            rect.className.baseVal = fixture + '/cls';
            res.classAttr = rect.getAttribute('class');
            res.classBase = rect.className.baseVal;
            res.classIdentity = rect.className === rect.className;
            res.classInstanceof =
              rect.className instanceof SVGAnimatedString;
            rect.setAttribute('class', 'live');
            res.classAnimLive = rect.className.animVal;
            res.classBaseLive = rect.className.baseVal;
            link.target.baseVal = fixture + '/tgt';
            res.targetAttr = link.getAttribute('target');
            res.targetBase = link.target.baseVal;
            res.targetIdentity = link.target === link.target;
            link.target.baseVal = '_blank';
            res.targetBlank = link.getAttribute('target');
            link.href.baseVal = fixture + '/p2';
            res.hrefBase = link.href.baseVal;
            try {
              Object.getOwnPropertyDescriptor(
                SVGElement.prototype, 'className').get.call({});
              res.classIllegal = 'no-throw';
            } catch (err) { res.classIllegal = err.name; }

            /* Removed, and absent as the browser leaves them. */
            res.vibrate = typeof navigator.vibrate;
            res.smartCard = typeof navigator.smartCard;
            res.managed = typeof navigator.managed;
            res.ink = typeof navigator.ink;
            res.virtualKeyboard = typeof navigator.virtualKeyboard;

            /* Legacy URL properties with no IDL in a current
             * Chromium or Firefox: assignment is an expando,
             * sets no attribute, loads nothing. */
            const img = document.createElement('img');
            img.dynsrc = fixture + '/icon.png?t120=dynsrc';
            const applet = document.createElement('applet');
            applet.archive = fixture + '/a.jar';
            applet.codeBase = fixture + '/cb/';
            const object = document.createElement('object');
            object.classId = fixture + '/cls';
            res.legacy = {
              dynsrcDesc: !!Object.getOwnPropertyDescriptor(
                HTMLImageElement.prototype, 'dynsrc'),
              appletCtor: typeof window.HTMLAppletElement,
              classIdDesc: !!Object.getOwnPropertyDescriptor(
                HTMLObjectElement.prototype, 'classId'),
              dynsrcAttr: img.getAttribute('dynsrc'),
              archiveAttr: applet.getAttribute('archive'),
              codeBaseAttr: applet.getAttribute('codebase'),
              classIdAttr: object.getAttribute('classid'),
            };

            /* CSS string and typed-attr forms load nothing in a
             * current Chromium or Firefox; the -webkit-cross-fade
             * url() form loads, through the proxy where the
             * browser carries it. */
            const css = (value, attrs) => {
              const d = document.createElement('div');
              d.style.cssText = 'width:10px;height:10px';
              if (attrs) {
                for (const [k, v] of Object.entries(attrs)) {
                  d.setAttribute(k, v);
                }
              }
              d.style.backgroundImage = value;
              document.body.append(d);
              return getComputedStyle(d).backgroundImage;
            };
            res.cssImageString =
              css('image("' + fixture + '/icon.png?t120=im")');
            res.cssCrossFadeString = css('cross-fade("' +
              fixture + '/icon.png?t120=cf1" 50%, "' + fixture +
              '/icon.png?t120=cf2")');
            res.cssAttrUrl = css('attr(data-u url)',
              { 'data-u': fixture + '/icon.png?t120=at' });
            res.cssWebkitCrossFade = css('-webkit-cross-fade(url("' +
              fixture + '/icon.png?t120=wcf"), url("' + fixture +
              '/icon.png?t120=wcf"), 50%)');
            return res;
          }, fixtureBase);

          for (const name of ['lateWindow', 'onDragStart',
            'direct']) {
            assert.ok(!out[name].types.includes('downloadurl'),
              name + ': no DownloadURL entry stands: ' +
              JSON.stringify(out[name]));
            assert.equal(out[name].download, '',
              name + ': DownloadURL reads back empty');
          }
          assert.equal(out.lateWindow.plain, 'hello',
            'an ordinary type stands beside the refused one');
          assert.ok(out.lateWindow.types
            .includes('application/x-t120'),
            'a custom type stands: ' +
            JSON.stringify(out.lateWindow.types));
          assert.equal(out.shortArgs, 'TypeError',
            'a short setData refuses as natively');
          assert.equal(out.wrongReceiver, 'TypeError',
            'setData on a wrong receiver refuses as natively');
          if (out.mozSetDataAt === 'function') {
            assert.ok(!out.moz.types
              .includes('application/x-moz-file-promise-url'),
              'no file-promise-url entry stands: ' +
              JSON.stringify(out.moz.types));
            assert.equal(out.moz.plain, 'hello',
              'an ordinary type stands beside the refused moz one');
          }
          assert.equal(out.classAttr, fixtureBase + '/cls',
            'a URL-shaped class stands as written');
          assert.equal(out.classBase, fixtureBase + '/cls',
            'className.baseVal reads back as written');
          assert.equal(out.classIdentity, true,
            'className identity stands');
          assert.equal(out.classInstanceof, true,
            'className is an SVGAnimatedString');
          assert.equal(out.classAnimLive, 'live',
            'className.animVal follows the attribute live');
          assert.equal(out.classBaseLive, 'live',
            'className.baseVal follows the attribute live');
          assert.equal(out.targetAttr, fixtureBase + '/tgt',
            'a URL-shaped target stands as written');
          assert.equal(out.targetBase, fixtureBase + '/tgt',
            'target.baseVal reads back as written');
          assert.equal(out.targetIdentity, true,
            'target identity stands');
          assert.equal(out.targetBlank, '_blank',
            'an ordinary target stands');
          assert.equal(out.hrefBase, fixtureBase + '/p2',
            'href.baseVal still reads back real');
          assert.equal(out.classIllegal, 'TypeError',
            'the className getter refuses a wrong receiver');
          for (const name of ['vibrate', 'smartCard', 'managed',
            'ink', 'virtualKeyboard']) {
            assert.equal(out[name], 'undefined',
              'navigator.' + name + ' stands absent');
          }
          assert.deepEqual(out.legacy, {
            dynsrcDesc: false, appletCtor: 'undefined',
            classIdDesc: false, dynsrcAttr: null,
            archiveAttr: null, codeBaseAttr: null,
            classIdAttr: null,
          }, 'the legacy URL properties carry no IDL: ' +
            JSON.stringify(out.legacy));
          assert.equal(out.cssImageString, 'none',
            'image() with a string loads nothing');
          assert.equal(out.cssCrossFadeString, 'none',
            'cross-fade() with strings loads nothing');
          assert.equal(out.cssAttrUrl, 'none',
            'typed attr() loads nothing');
          /* The computed value reads back real, as a url()
           * does; that it loads through the proxy and never
           * directly is judged on the requests below. */
          assert.ok(out.cssWebkitCrossFade === 'none' ||
            out.cssWebkitCrossFade.includes(fixtureBase),
            '-webkit-cross-fade stands or reads back real: ' +
            out.cssWebkitCrossFade);
          if (out.cssWebkitCrossFade !== 'none') {
            await pollUntil(() => requests,
              (urls) => urls.filter((url) =>
                url.includes('/sj/')).length > sjBefore,
              { timeoutMs: 15000,
                message: '-webkit-cross-fade loads through ' +
                  'the proxy' });
          }
          /* Raw, as the browser holds them: the class and
           * target attributes are the text as written, no
           * proxied form standing in either. */
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const rect = raw.find((item) =>
              item.attrs.id === 't120-rect');
            assert.ok(rect, 'the rect stands in the raw DOM');
            assert.equal(rect.attrs.class, 'live',
              'the raw class is the text as written');
            const link = raw.find((item) =>
              item.attrs.id === 't120-link');
            assert.ok(link, 'the link stands in the raw DOM');
            assert.equal(link.attrs.target, '_blank',
              'the raw target is the text as written');
            assert.ok(link.attrs.href &&
              !link.attrs.href.includes(fixtureBase),
              'the raw href names no real address: ' +
              link.attrs.href);
          }
          await assertNoDirect(direct, 600,
            'no NEW-T120 case reaches the fixture origin ' +
            'directly');
        });
      });
  });

});
