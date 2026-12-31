/*
 * Proxied-page behaviour coverage, part 2 of 3 (the spec is
 * split across three files so each fits the runner's
 * per-file budget):
 *   NEW-T38  copying a selection containing an image hands over
 *            its real address without this browser fetching it;
 *            passkey, federated and digital credential requests
 *            are refused without a prompt, their permission
 *            queries and idle-detection answer denied, an invalid
 *            protocol handler registration is refused, and a
 *            synthetic beforeprint leaves a link's href proxied
 *            in the document the browser holds
 *   NEW-T54  rich text copied out and pasted back into a
 *            contentEditable, markup copied outside the shell,
 *            and a link dragged into the editor all insert with
 *            their addresses proxied in the document the browser
 *            holds and no direct request, pasted script, handlers,
 *            javascript: links and srcdoc are stripped as a
 *            native paste strips them, beforeinput and input
 *            fire and undo removes the paste, a plain-text
 *            paste, a file paste and a page-claimed paste stand
 *            native, and a page handler shadowing the event or
 *            its dataTransfer before the judgement still
 *            inserts proxied with no direct request
 *   NEW-T55  execCommand insertHTML (absolute and relative
 *            addresses, and single fragments carrying an
 *            address only in attributionsrc, SMIL values/to,
 *            presentation attributes, pluginspage/pluginurl,
 *            speculation-rules or import-map JSON, or a
 *            backslash, C0-led, tab-split or CSS escaped/
 *            image-set form), insertImage and createLink stand
 *            proxied with no direct request and read back as
 *            written, the usemap and meta media scrub judges
 *            the same parser forms, and a cut whose clipboard
 *            data is scrubbed fires input, carries the real
 *            address and undoes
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
 *   NEW-T107 a shared worker's WebSocket relay falls back to
 *            a remaining creating document when the last one
 *            goes, closing the sockets it carried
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
import {
  decide,
  expectApi,
  promptVisible,
  waitForPrompt,
} from '../support/permission-dialog.mjs';
import {
  atUrl,
  atAnchor,
  clickBack,
  assertNoDirect,
  assertNoRealPage,
  watchDirect,
  rawAttrEntries,
  makeEditor,
  focusEditorEnd,
} from '../support/proxy-behaviour.mjs';

describe('proxied-page behaviour', () => {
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
          await assertNoDirect(direct, 500,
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
          // The beforeprint / afterprint above were synthetic: a
          // page dispatching its own must not leave the link
          // standing with its real href in the document the
          // browser holds (only a trusted print swaps it, for
          // the print itself). The page-visible href above reads
          // real either way, so the raw attribute is judged.
          const raw = await rawAttrEntries(page, context);
          if (raw) {
            const link = raw.find((item) => item.attrs.id === 'kw-link');
            assert.ok(link, 'the link stands in the document');
            assert.ok(link.attrs.href.includes('/sj/'),
              `a synthetic beforeprint leaves the href proxied: ${link.attrs.href}`);
            assert.ok(!link.attrs.href.includes(fixtureBase),
              `a synthetic beforeprint leaves no real href: ${link.attrs.href}`);
          }
          assert.equal(await promptVisible(page), false,
            'no prompt is shown for a request that cannot succeed');
        });
      });
  });

  it('NEW-T54: pasting or dropping rich text back into an editor inserts it proxied, never direct', async () => {
    await withShellTest({ loadPath: '/keyword-urls?blockedkeyword=youtube' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T54', page, async () => {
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
                  assert.ok(!value.includes(fixtureBase),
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
          await assertNoDirect(direct, 600,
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
          assert.equal(await pollUntil(
            () => frame.evaluate(() =>
              document.getElementById('paste-ed').innerHTML),
            (html) => html === 'start ',
            { message: 'undo removes the pasted rich text' }),
          'start ', 'undo removes the pasted rich text');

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
          await assertNoDirect(direct, 700,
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

          // Markup carrying an address only in attributionsrc,
          // an image-set() string, a backslash src or a
          // presentation attribute pastes proxied the same
          // way, with no direct request.
          await page.evaluate(async (fixture) => {
            const host = new URL(fixture).host;
            const html =
              `<img id="paste-attrsrc" ` +
              `attributionsrc="${fixture}/attr?paste=1">` +
              `<span id="paste-imageset" ` +
              `style="background-image:image-set(` +
              `'${fixture}/icon.png?paste=is' 1x)">s</span>` +
              `<img id="paste-backslash" ` +
              `src="https:\\\\${host}/icon.png?paste=bs">` +
              `<svg><rect id="paste-fill" ` +
              `fill="url(${fixture}/icon.png?paste=fill)"/></svg>`;
            await navigator.clipboard.write([new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob(['forms'], { type: 'text/plain' }),
            })]);
          }, fixtureBase);
          await focusEnd();
          direct.length = 0;
          await page.keyboard.press('Control+v');
          await assertNoDirect(direct, 700,
            'pasting attributionsrc, image-set, backslash and ' +
            'presentation forms makes no direct request');
          const pasteRaw = await rawAttrEntries(page, context);
          if (pasteRaw) {
            for (const id of ['paste-attrsrc', 'paste-imageset',
              'paste-backslash', 'paste-fill']) {
              const entry = pasteRaw.find(
                (item) => item.attrs.id === id);
              assert.ok(entry, `${id} stands in the document`);
              for (const [name, value] of
                Object.entries(entry.attrs)) {
                assert.ok(!value.includes(fixtureBase),
                  `${id} ${name} carries no plain real address: ` +
                  value);
              }
            }
          }

          // A plain-text paste and a file paste stand native.
          await page.evaluate(async (fixture) => {
            await navigator.clipboard.writeText(`${fixture}/p2?plain=1`);
          }, fixtureBase);
          await focusEnd();
          direct.length = 0;
          await page.keyboard.press('Control+v');
          await assertNoDirect(direct, 400,
            'a plain-text paste loads nothing');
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
          await assertNoDirect(direct, 600,
            'a file paste loads nothing directly');
          assert.ok(await frame.evaluate(() =>
            document.getElementById('paste-ed')
              .querySelectorAll('img').length) > imgsBefore,
            'a pasted image file still inserts an image');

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
          assert.ok((await pollUntil(
            () => frame.evaluate(() =>
              document.getElementById('paste-ed').textContent),
            (text) => text.includes('CLAIMED'),
            { message: 'a page-claimed paste stands as the page left it' }))
            .includes('CLAIMED'),
            'a page-claimed paste stands as the page left it');

          // A page handler running before the paste judgement
          // shadows the event or its dataTransfer - a throwing
          // getData, a types list naming Files, a throwing
          // types, a null dataTransfer, a shadowed inputType,
          // defaultPrevented, composedPath or preventDefault -
          // and the insertion still stands proxied with no
          // direct request: the judgement reads the event
          // through the accessors captured before page scripts
          // ran, not the shadow.
          const shadowVariants = [
            'getData-throw', 'types-files', 'types-throw',
            'dataTransfer-null', 'inputType', 'defaultPrevented',
            'composedPath', 'preventDefault',
          ];
          for (const variant of shadowVariants) {
            await frame.evaluate((name) => {
              const ed = document.getElementById('paste-ed');
              ed.innerHTML = 'start ';
              ed.addEventListener('beforeinput', (ev) => {
                if (name === 'getData-throw') {
                  Object.defineProperty(ev.dataTransfer, 'getData', {
                    value: () => { throw new Error('shadow'); },
                  });
                } else if (name === 'types-files') {
                  Object.defineProperty(ev.dataTransfer, 'types', {
                    value: ['Files', 'text/html'],
                  });
                } else if (name === 'types-throw') {
                  Object.defineProperty(ev.dataTransfer, 'types', {
                    get() { throw new Error('shadow'); },
                  });
                } else if (name === 'dataTransfer-null') {
                  Object.defineProperty(ev, 'dataTransfer', {
                    value: null,
                  });
                } else if (name === 'inputType') {
                  Object.defineProperty(ev, 'inputType', {
                    value: 'insertText',
                  });
                } else if (name === 'defaultPrevented') {
                  Object.defineProperty(ev, 'defaultPrevented', {
                    value: true,
                  });
                } else if (name === 'composedPath') {
                  const ta = document.createElement('textarea');
                  Object.defineProperty(ev, 'composedPath', {
                    value: () => [ta],
                  });
                } else if (name === 'preventDefault') {
                  Object.defineProperty(ev, 'preventDefault', {
                    value: () => {},
                  });
                }
              }, { once: true });
            }, variant);
            await page.evaluate(async ({ fixture, tag }) => {
              const html =
                `<a id="paste-shadow-link" ` +
                `href="${fixture}/p2?shadow=${tag}">L</a>` +
                `<img id="paste-shadow-img" ` +
                `src="${fixture}/icon.png?shadow=${tag}">`;
              await navigator.clipboard.write([new ClipboardItem({
                'text/html': new Blob([html],
                  { type: 'text/html' }),
                'text/plain': new Blob(['L'],
                  { type: 'text/plain' }),
              })]);
            }, { fixture: fixtureBase, tag: variant });
            await focusEnd();
            direct.length = 0;
            await page.keyboard.press('Control+v');
            await assertNoDirect(direct, 500,
              `a paste shadowed by ${variant} makes no ` +
              'direct request');
            await assertProxiedRaw(
              ['paste-shadow-link', 'paste-shadow-img']);
          }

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
          await assertNoDirect(direct, 700,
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

  it('NEW-T55: insertHTML, insertImage and createLink stand proxied, and a scrubbed cut undoes', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { appBase, fixtureBase, context }) => {
        await withFailureArtifacts('NEW-T55', page, async () => {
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
          assert.equal(inserted.ok, true, 'insertHTML succeeds');
          await assertNoDirect(direct, 600,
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
          assert.equal(imaged.ok, true, 'insertImage succeeds');
          await assertNoDirect(direct, 600,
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
              assert.ok(!value.includes(fixtureBase),
                `no editor destination is the real address: ${value}`);
            }
          }
          // Single fragments carrying an address only in a
          // form beyond href/src: attributionsrc, SMIL
          // values/to, presentation attributes, pluginspage/
          // pluginurl, speculation-rules and import-map JSON,
          // and the backslash, C0-led, tab-split and CSS
          // escaped/image-set forms the URL and CSS parsers
          // resolve to the real host. Each stands proxied in
          // the document the browser holds, with no direct
          // request and no plain real address in the raw
          // attributes or script text.
          const host = new URL(fixtureBase).host;
          const fragments = [
            ['exec-attrsrc',
              `<img id="exec-attrsrc" ` +
              `attributionsrc="${fixtureBase}/attr?exec=1 ` +
              `${fixtureBase}/attr?exec=2">`, 'attributionsrc'],
            ['exec-smil',
              `<svg><a><animate id="exec-smil" ` +
              `attributeName="href" ` +
              `values="${fixtureBase}/p3?exec=smil1;` +
              `${fixtureBase}/p3?exec=smil2"/></a></svg>`,
              'values'],
            ['exec-smil-set',
              `<svg><image><set id="exec-smil-set" ` +
              `attributeName="href" ` +
              `to="${fixtureBase}/icon.png?exec=smil3"/>` +
              `</image></svg>`, 'to'],
            ['exec-smil-color',
              `<svg><image><animateColor id="exec-smil-color" ` +
              `attributeName="href" ` +
              `values="${fixtureBase}/icon.png?exec=smil4"/>` +
              `</image></svg>`, 'values'],
            ['exec-smil-bgimage',
              `<svg><rect><animate id="exec-smil-bgimage" ` +
              `attributeName="background-image" ` +
              `values="url(${fixtureBase}/icon.png?exec=smil5)"/>` +
              `</rect></svg>`, 'values'],
            ['exec-smil-background',
              `<svg><rect><animate id="exec-smil-background" ` +
              `attributeName="background" ` +
              `values="url(${fixtureBase}/icon.png?exec=smil6);` +
              `${fixtureBase}/icon.png?exec=smil7"/>` +
              `</rect></svg>`, 'values'],
            ['exec-smil-content',
              `<svg><rect><set id="exec-smil-content" ` +
              `attributeName="content" ` +
              `to="url(${fixtureBase}/icon.png?exec=smil8)"/>` +
              `</rect></svg>`, 'to'],
            ['exec-fill',
              `<svg><rect id="exec-fill" ` +
              `fill="url(${fixtureBase}/icon.png?exec=fill)" ` +
              `marker-start="url(${fixtureBase}/icon.png?exec=marker)" ` +
              `cursor="url(${fixtureBase}/icon.png?exec=cursor)"/>` +
              `</svg>`, 'fill'],
            ['exec-plugin',
              `<embed id="exec-plugin" ` +
              `pluginspage="${fixtureBase}/p3?exec=plug1" ` +
              `pluginurl="${fixtureBase}/p3?exec=plug2">`,
              'pluginspage'],
            ['exec-spec',
              `<script id="exec-spec" type="speculationrules">` +
              `{"prefetch":[{"urls":` +
              `["${fixtureBase}/p3?exec=spec"]}]}</scr` + 'ipt>',
              null],
            ['exec-importmap',
              `<script id="exec-importmap" type=" importmap ">` +
              `{"imports":{"x":"${fixtureBase}/p3?exec=im"}}` +
              `</scr` + 'ipt>', null],
            ['exec-backslash',
              `<img id="exec-backslash" ` +
              `src="https:\\\\${host}/icon.png?exec=bs">`, 'src'],
            ['exec-bs-link',
              `<a id="exec-bs-link" ` +
              `href="\\\\${host}/p3?exec=bs2">b</a>`, 'href'],
            ['exec-c0',
              `<img id="exec-c0" ` +
              `src="\x01${fixtureBase}/icon.png?exec=c0">`, 'src'],
            ['exec-tab',
              `<img id="exec-tab" ` +
              `src="ht\ttps://${host}/icon.png?exec=tab">`, 'src'],
            ['exec-scheme-only',
              `<img id="exec-scheme-only" ` +
              `src="http:${host}/icon.png?exec=scheme">`, 'src'],
            ['exec-imageset',
              `<span id="exec-imageset" ` +
              `style="background-image:image-set(` +
              `'${fixtureBase}/icon.png?exec=is' 1x)">s</span>`,
              'style'],
            ['exec-css-escape',
              `<span id="exec-css-escape" ` +
              `style="background-image:\\75rl(` +
              `${fixtureBase}/icon.png?exec=esc)">s</span>`,
              'style'],
            ['exec-css-bs',
              `<span id="exec-css-bs" ` +
              `style="background-image:url(` +
              `https:\\\\${host}/icon.png?exec=cssbs)">s</span>`,
              'style'],
          ];
          for (const [id, html, attr] of fragments) {
            await frame.evaluate(() => {
              document.getElementById('exec-ed').innerHTML = 'start ';
            });
            await focusEnd();
            direct.length = 0;
            await frame.evaluate((markup) =>
              document.execCommand('insertHTML', false, markup),
            html);
            await assertNoDirect(direct, 250,
              `${id} insertHTML makes no direct request`);
            const entries = await rawAttrEntries(page, context);
            if (entries) {
              const entry = entries.find(
                (item) => item.attrs.id === id);
              assert.ok(entry, `${id} stands in the document`);
              const standing = attr ? entry.attrs[attr] : entry.text;
              assert.ok(standing && standing.includes('/sj/'),
                `${id} stands proxied: ${standing}`);
              for (const [name, value] of
                Object.entries(entry.attrs)) {
                assert.ok(!value.includes(fixtureBase),
                  `${id} ${name} carries no plain real address: ` +
                  value);
              }
              assert.ok(!entry.text.includes(fixtureBase),
                `${id} text carries no plain real address: ` +
                entry.text);
            }
          }
          // SMIL values standing before their attributeName:
          // setting attributeName after the values re-judges
          // them under the new name, for animate, animateColor
          // and a CSS property name alike, so the raw values
          // stand proxied, the page reads its own values back,
          // and beginning the animation loads nothing direct.
          direct.length = 0;
          const dynSmil = await frame.evaluate((fixture) => {
            const svg = document.createElementNS(
              'http://www.w3.org/2000/svg', 'svg');
            svg.innerHTML =
              `<image width="10" height="10">` +
              `<animate id="dyn-smil" ` +
              `values="${fixture}/icon.png?dyn=smil" ` +
              `begin="indefinite" dur="1s" fill="freeze"/></image>` +
              `<image width="10" height="10">` +
              `<animateColor id="dyn-smil-color" ` +
              `to="${fixture}/icon.png?dyn=color"/></image>` +
              `<rect width="10" height="10">` +
              `<animate id="dyn-smil-bg" ` +
              `values="url(${fixture}/icon.png?dyn=bg)"/>` +
              `</rect>`;
            document.body.appendChild(svg);
            const anim = document.getElementById('dyn-smil');
            anim.setAttribute('attributeName', 'href');
            if (anim.beginElement) anim.beginElement();
            const color = document.getElementById('dyn-smil-color');
            color.setAttribute('attributeName', 'href');
            const bg = document.getElementById('dyn-smil-bg');
            bg.setAttribute('attributeName', 'background-image');
            return {
              values: anim.getAttribute('values'),
              colorTo: color.getAttribute('to'),
              bgValues: bg.getAttribute('values'),
            };
          }, fixtureBase);
          await assertNoDirect(direct, 600,
            'SMIL values re-judged on attributeName load ' +
            'nothing direct');
          assert.equal(dynSmil.values,
            `${fixtureBase}/icon.png?dyn=smil`,
            'the page reads its SMIL values back as written');
          assert.equal(dynSmil.colorTo,
            `${fixtureBase}/icon.png?dyn=color`,
            'the page reads its animateColor value back');
          assert.equal(dynSmil.bgValues,
            `url(${fixtureBase}/icon.png?dyn=bg)`,
            'the page reads its background-image value back');
          const dynRaw = await rawAttrEntries(page, context);
          if (dynRaw) {
            for (const [id, attr] of [['dyn-smil', 'values'],
              ['dyn-smil-color', 'to'],
              ['dyn-smil-bg', 'values']]) {
              const entry = dynRaw.find(
                (item) => item.attrs.id === id);
              assert.ok(entry, `${id} stands in the document`);
              assert.ok(entry.attrs[attr]?.includes('/sj/'),
                `${id} ${attr} stands proxied: ` +
                entry.attrs[attr]);
              for (const [name, value] of
                Object.entries(entry.attrs)) {
                assert.ok(!value.includes(fixtureBase),
                  `${id} ${name} carries no plain real ` +
                  `address: ${value}`);
              }
            }
          }
          // The document scrub for the attributes the vendor
          // table does not reach (usemap, a meta media
          // address) judges the same parser forms.
          direct.length = 0;
          await frame.evaluate((fixture) => {
            const fixtureHost = new URL(fixture).host;
            const img = document.createElement('img');
            img.id = 'exec-usemap-bs';
            img.setAttribute('usemap',
              'https:\\\\' + fixtureHost + '/p3?exec=um');
            document.body.appendChild(img);
            const meta = document.createElement('meta');
            meta.id = 'exec-meta-media';
            meta.setAttribute('property', 'og:image');
            meta.setAttribute('content',
              'ht\ttps://' + fixtureHost + '/icon.png?exec=og');
            document.head.appendChild(meta);
          }, fixtureBase);
          await assertNoDirect(direct, 400,
            'the usemap and meta media scrub loads nothing direct');
          const scrubbed = await rawAttrEntries(page, context);
          if (scrubbed) {
            for (const [id, attr] of [['exec-usemap-bs', 'usemap'],
              ['exec-meta-media', 'content']]) {
              const entry = scrubbed.find(
                (item) => item.attrs.id === id);
              assert.ok(entry, `${id} stands in the document`);
              assert.ok(entry.attrs[attr]?.includes('/sj/'),
                `${id} ${attr} stands proxied: ${entry.attrs[attr]}`);
              assert.ok(!entry.attrs[attr].includes(host),
                `${id} ${attr} carries no plain real host: ` +
                entry.attrs[attr]);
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
          const cut = await pollUntil(
            () => frame.evaluate(() => ({
              html: document.getElementById('exec-ed').innerHTML,
              log: window.__execLog,
            })),
            (state) => !state.html.includes('cutme') &&
              state.log.some((entry) => entry.startsWith('input')),
            { message: 'the cut removes the content and fires input' });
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
          assert.ok((await pollUntil(
            () => frame.evaluate(() =>
              document.getElementById('exec-ed').innerHTML),
            (html) => html.includes('cutme'),
            { message: 'undo restores the cut content' }))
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
        const direct = watchDirect(page, fixtureBase);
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
        if (expectApi('CSS.paintWorklet',
          judged.workletCross !== undefined, ['chromium'])) {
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

        /* Deleting the own terminate / close, or calling the
         * prototype's directly, still closes the relay: the
         * relay stands on the prototype, not on an own property
         * a page can drop. The shared worker's port close is
         * judged the same way. */
        before = await closes();
        await frame.evaluate(() => window.__workerSocket(null, false));
        await frame.evaluate(() => {
          delete window.__relayWorker.terminate;
          Worker.prototype.terminate.call(window.__relayWorker);
        });
        await pollUntil(closes, (n) => n > before, {
          timeoutMs: 5000,
          message: 'prototype terminate closed the relayed socket',
        });
        await frame.evaluate(() => {
          const script = document.createElement('script');
          script.textContent = 'window.__sharedSocket = function () {' +
            '  return new Promise(function (resolve, reject) {' +
            '    var timer = setTimeout(function () {' +
            '      reject(new Error("shared socket timed out"));' +
            '    }, 10000);' +
            '    var code = "onconnect = function (e) {" +' +
            '      "  var port = e.ports[0]; port.start();" +' +
            '      "  var ws = new WebSocket(" +' +
            '      "    location.origin.replace(/^http/, \\"ws\\") +" +' +
            '      "    \\"/compat-ws\\");" +' +
            '      "  ws.onopen = function () {" +' +
            '      "    port.postMessage(\\"open\\"); };" +' +
            '      "};";' +
            '    var shared = new SharedWorker(URL.createObjectURL(' +
            '      new Blob([code], { type: "text/javascript" })));' +
            '    window.__relayShared = shared;' +
            '    shared.port.start();' +
            '    shared.port.onmessage = function () {' +
            '      clearTimeout(timer); resolve(true);' +
            '    };' +
            '  });' +
            '};';
          document.body.appendChild(script);
        });
        before = await closes();
        await frame.evaluate(() => window.__sharedSocket());
        await frame.evaluate(() => {
          delete window.__relayShared.port.close;
          MessagePort.prototype.close.call(window.__relayShared.port);
        });
        await pollUntil(closes, (n) => n > before, {
          timeoutMs: 5000,
          message: 'prototype port close closed the relayed socket',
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
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
        for (const url of requests) {
          if (!/^https?:/.test(url)) continue;
          assert.ok(!url.includes('worker-probe'),
            `the worker script is not named readably: ${url}`);
        }
      });
    });
  });

  it('NEW-T107: a shared worker relay falls back when its last creating document goes', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T107', page, async () => {
        const startShared = async (frame) => {
          await frame.evaluate(() => {
            const script = document.createElement('script');
            script.textContent =
              'window.__sharedEvents = [];' +
              'window.__shared = new SharedWorker(' +
              '  "/shared-counter.js", { name: "relay-107" });' +
              'window.__shared.port.onmessage = function (e) {' +
              '  window.__sharedEvents.push(e.data); };' +
              'window.__shared.port.start();' +
              'window.__shared.port.postMessage("hi");';
            document.body.appendChild(script);
          });
        };
        const waitEvent = async (frame, want) => {
          await frame.waitForFunction(
            (w) => window.__sharedEvents.includes(w),
            want, { timeout: 15000, polling: 100 });
        };
        const post = async (frame, message) => {
          await frame.evaluate((m) =>
            window.__shared.port.postMessage(m), message);
        };

        const first = await activeFrame(page);
        const firstId = (await tabsInfo(page))[0].id;
        await startShared(first);
        await waitEvent(first, 1);

        await page.click('#new-tab-btn');
        await waitForTabCount(page, 2);
        await typeAddress(page, fixtureBase + '/p2');
        const second = await activeFrame(page);
        const secondId = (await tabsInfo(page))[1].id;
        await startShared(second);
        await waitEvent(second, 2);

        // The socket opens through the second document, the
        // last one to create the worker. Closing that tab
        // closes the socket with word to the worker, and the
        // next socket relays through the first document,
        // which is still there.
        const firstFrame = await page.mainFrame()
          .$(`iframe[data-tab-id="${firstId}"]`)
          .then((h) => h.contentFrame());
        await post(firstFrame, 'open:ws1');
        await waitEvent(firstFrame, 'ws1:open');
        await post(firstFrame, 'ping:ws1');
        await waitEvent(firstFrame, 'ws1:msg:echo:ping');
        await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.close(id), secondId);
        await waitForTabCount(page, 1);
        await waitEvent(firstFrame, 'ws1:close:1006');
        await post(firstFrame, 'open:ws2');
        await waitEvent(firstFrame, 'ws2:open');
        await post(firstFrame, 'ping:ws2');
        await waitEvent(firstFrame, 'ws2:msg:echo:ping');

        // Closing one creating port in the remaining document
        // is the same shape: its sockets close and the next
        // one relays through the port that stands. The count
        // reply is the barrier the first two creations use:
        // the new relay registers with the worker over this
        // port, ahead of the message the count answers, so a
        // socket opened after the reply relays through the
        // new port, not the one that stood before it.
        await firstFrame.evaluate(() => {
          const script = document.createElement('script');
          script.textContent =
            'window.__shared2 = new SharedWorker(' +
            '  "/shared-counter.js", { name: "relay-107" });' +
            'window.__shared2.port.onmessage = function (e) {' +
            '  window.__sharedEvents.push(e.data); };' +
            'window.__shared2.port.start();' +
            'window.__shared2.port.postMessage("hi");';
          document.body.appendChild(script);
        });
        await waitEvent(firstFrame, 3);
        await post(firstFrame, 'open:ws3');
        await waitEvent(firstFrame, 'ws3:open');
        await firstFrame.evaluate(() => window.__shared2.port.close());
        await waitEvent(firstFrame, 'ws3:close:1006');
        await post(firstFrame, 'open:ws4');
        await waitEvent(firstFrame, 'ws4:open');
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
        await assertStable(
          () => frameA.evaluate(() => window.__bc), {
            windowMs: 400,
            expected: [],
            message: 'broadcast channel does not cross sites',
          });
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

});
