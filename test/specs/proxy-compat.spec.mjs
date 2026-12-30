/*
 * Proxied-page compatibility with ordinary site APIs, against the
 * fixture site serving pages, WebSocket and server-sent events from
 * one http server (routes/compat.mjs):
 *   NEW-T27  a plain-http page load and fetch offer no h2c upgrade,
 *            so a server with an upgrade listener serves the page
 *   NEW-T28  a site WebSocket reports the negotiated subprotocol,
 *            counts a large send in bufferedAmount, and carries the
 *            close code and reason in both directions (extensions
 *            stay empty: the transport negotiates none, as README's
 *            known limitations state); its handshake carries the
 *            destination site's cookies under the browser's
 *            SameSite rules, never the document site's
 *   NEW-T29  an EventSource reconnect sends Last-Event-ID
 *   NEW-T30  synchronous XHR is refused as a NetworkError, with no
 *            internal exception in the console
 *   NEW-T31  a multipart upload succeeds (upload progress events do
 *            not fire: the documented limitation)
 *   NEW-T32  the documented absences and semantics stand as stated:
 *            no Navigation API, storage.estimate() without usage,
 *            and no CORS boundary between proxied sites
 *   NEW-T33  Unicode and legacy-encoding forms (ja-JP): a download
 *            on a Unicode path with no filename, raw Shift_JIS
 *            bytes in filename, and filename* all arrive and are
 *            recorded under the Japanese name; Shift_JIS pages
 *            declared by header, by meta and not at all read
 *            correctly as UTF-8 documents; accept-charset=
 *            Shift_JIS forms submit Shift_JIS bytes, GET and POST
 *   NEW-T46  a popup opened by page script receives an exact
 *            targetOrigin message, and replies through
 *            window.opener the same way, same- and cross-origin;
 *            the handle's opener is the opening document and
 *            each side's event.source is the handle or opener
 *            it holds; the handle's top/self/parent/frames are
 *            itself, cross-origin writes to it throw, and
 *            same-origin replaceable writes claim and delete
 *   NEW-T47  a same-origin fetch GET carries no Origin, from a
 *            page or a worker, while POST and cross-origin GET
 *            carry the site origin; a SameSite=None cookie
 *            without Secure is refused, from document and
 *            server alike, and the Secure form is kept
 *   NEW-T48  a multi-megabyte typed-array upload and a
 *            multi-megabyte binary WebSocket message arrive
 *            whole, and an upload after a destination closes
 *            mid-upload still arrives whole
 *   NEW-T49  navigation cookies follow the browser's SameSite
 *            rules: a cross-site subframe navigation carries
 *            SameSite=None with Secure only, a cross-site
 *            top-level GET the Lax set, a cross-site top-level
 *            POST that set's default-Lax cookies alone
 *            (Lax-Allow-Unsafe), an address-bar navigation the
 *            full set, and a step back the set the navigation
 *            that made the entry carried; a third-party answer
 *            plants SameSite=None with Secure only, and
 *            document.cookie in a cross-site frame reads and
 *            writes that set alone; workers that frame starts
 *            stand in its context - dedicated, module and blob
 *            workers carry SameSite=None with Secure only on
 *            every route, a shared worker the full set
 *   NEW-T50  an about:blank child of a cross-site frame stands
 *            on its embedder: its relative fetch, XHR and beacon
 *            reach the embedder site through the proxy, its
 *            baseURI is the embedder address, and assigning its
 *            location through member access, a descriptor,
 *            Reflect, a lookup setter, the document descriptor
 *            or Object.entries navigates through the proxy,
 *            with no browser request naming a real site in
 *            plain form
 *   NEW-T51  the window location/parent/top (and frames/opener/
 *            frameElement, document location) descriptors carry
 *            the native shape - setter presence, enumerable/
 *            configurable, getter/setter names, one function pair
 *            shared with the lookup routes - their getters answer
 *            the same object member access answers (own window,
 *            about child and cross-site facade alike), and a
 *            foreign receiver throws TypeError "Illegal
 *            invocation" while a window receiver answers for
 *            that window; an about:blank child's img/script/
 *            link/media element loads fail on the proxied
 *            address (the documented limitation), never on a
 *            plain real address; a srcdoc document's element
 *            loads work, an object/embed loads in srcdoc and
 *            about:blank alike on an app-origin blob (a failed
 *            fetch standing as an error event with the address
 *            taken off), a link ping in either is taken off
 *            and sent through the proxy on click, and a
 *            relative EventSource/WebSocket/Cache address in
 *            srcdoc throws where an absolute EventSource works
 *   NEW-T52  connections a page holds open end with its
 *            document: removing a nested frame, closing the
 *            tab and navigating away each close the page,
 *            WebSocketStream, dedicated- and shared-worker and
 *            nested-frame WebSockets (1001 at the origin), the
 *            EventSource and the streaming fetch; a WebSocket
 *            closed while still connecting closes with the
 *            asked code and never reports open
 *   NEW-T53  the URL reads a page script makes name the site:
 *            location whole (ancestorOrigins included, empty
 *            at the tab top, the embedder origin in a
 *            cross-origin nested frame and in about:blank /
 *            srcdoc children, a DOMStringList in shape)
 *            before and after pushState, document.URL,
 *            element address properties, a medium's
 *            currentSrc, a submitter's formAction, a base
 *            href, a link's imageSrcset, stylesheet / @import
 *            hrefs and a same-site linked sheet's cssRules,
 *            document.currentScript for an external, inline
 *            and blob script, and a blob worker's location
 *            from an about:blank / srcdoc child, while the
 *            attributes the browser loads from stand as
 *            written
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  waitForActiveTab,
  waitForTabTitle,
  withShellTest,
} from '../support/shell.mjs';
import { pollUntil } from '../support/stable.mjs';
import { watchDirect } from '../support/proxy-behaviour.mjs';

describe('proxied-page compatibility', () => {
  it('NEW-T27: plain http offers no h2c upgrade to a server with an upgrade listener', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T27', page, async () => {
        // The fixture refuses any upgrade it does not speak, so the
        // document loading at all is half the assertion.
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        assert.equal(await frame.locator('h1').textContent({ timeout: 8000 }), 'Compat');
        const echoed = await frame.evaluate(async () => {
          await fetch('/compat-reset');
          const res = await fetch('/compat-headers');
          return res.json();
        });
        assert.equal(echoed.headers.upgrade, undefined,
          'no Upgrade header on a plain-http fetch');
        assert.equal(echoed.headers['http2-settings'], undefined,
          'no HTTP2-Settings header on a plain-http fetch');
        assert.ok(!/upgrade/i.test(echoed.headers.connection || ''),
          'Connection does not name an upgrade');
        const state = await frame.evaluate(async () => {
          const res = await fetch('/compat-state');
          return res.json();
        });
        assert.deepEqual(state.upgrades, [],
          'the server saw no upgrade offer on any request');
      });
    });
  });

  it('NEW-T28: a site WebSocket keeps its negotiated protocol, buffered amount, and close information', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T28', page, async () => {
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        await frame.evaluate(async () => { await fetch('/compat-reset'); });

        const wsUrl = fixtureBase.replace(/^http/, 'ws') + '/compat-ws';
        const serverClosed = await frame.evaluate((url) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('websocket timed out')), 10000);
          const ws = new WebSocket(url, ['other', 'chat']);
          const out = { messages: [] };
          ws.onopen = () => {
            out.protocol = ws.protocol;
            out.extensions = ws.extensions;
            ws.send('hello');
          };
          ws.onmessage = (event) => {
            out.messages.push(event.data);
            if (event.data === 'echo:hello') {
              ws.send(new Uint8Array(200000));
              out.bufferedAfterSend = ws.bufferedAmount;
            } else if (event.data === 'got:200000') {
              ws.send('close-me');
            }
          };
          ws.onclose = (event) => {
            clearTimeout(timer);
            out.close = {
              code: event.code, reason: event.reason, wasClean: event.wasClean,
            };
            resolve(out);
          };
          ws.onerror = () => { out.error = true; };
        }), wsUrl);
        assert.equal(serverClosed.protocol, 'chat',
          'the subprotocol the server selected, not the first offered');
        assert.equal(serverClosed.extensions, '',
          'no extension is negotiated (documented limitation)');
        assert.deepEqual(serverClosed.messages,
          ['echo:hello', 'got:200000']);
        assert.ok(serverClosed.bufferedAfterSend > 0,
          `a 200000-byte send is counted while queued (${serverClosed.bufferedAfterSend})`);
        assert.deepEqual(serverClosed.close,
          { code: 4002, reason: 'server-bye', wasClean: true },
          'a server-initiated close keeps its code and reason');

        const clientClosed = await frame.evaluate((url) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('websocket timed out')), 10000);
          const ws = new WebSocket(url, ['chat']);
          ws.onopen = () => ws.close(4001, 'client-bye');
          ws.onclose = (event) => {
            clearTimeout(timer);
            resolve({
              code: event.code, reason: event.reason, wasClean: event.wasClean,
            });
          };
        }), wsUrl);
        assert.deepEqual(clientClosed,
          { code: 4001, reason: 'client-bye', wasClean: true },
          'a client-initiated close keeps its code and reason');

        // The server received the client's close frame, not a bare
        // connection drop.
        const state = await pollUntil(
          async () => {
            const res = await fetch(`${fixtureBase}/compat-state`);
            return res.json();
          },
          (s) => s.wsCloses.length >= 1,
          { timeoutMs: 5000, message: 'the server recorded a client close frame' }
        );
        assert.deepEqual(state.wsCloses[0], { code: 4001, reason: 'client-bye' });
        assert.equal(state.wsHandshakes[0].selected, 'chat');

        // Cookies follow the destination, as in a browser: the
        // document site (127.0.0.1) and the destination site
        // (localhost) each hold a Lax, Strict, None+Secure,
        // HttpOnly and Secure cookie, valued doc/dest. A
        // cross-site socket carries only the destination's
        // SameSite=None cookie; a same-site socket carries all
        // of the document site's, HttpOnly included.
        await frame.evaluate(async (other) => {
          await fetch('/compat-reset');
          await fetch('/compat-set-cookies?label=doc');
          await fetch(`${other}/compat-set-cookies?label=dest`,
            { credentials: 'include' });
        }, fixtureBase.replace('127.0.0.1', 'localhost'));
        for (const socketUrl of [
          `${fixtureBase.replace('127.0.0.1', 'localhost')
            .replace(/^http/, 'ws')}/compat-ws`,
          wsUrl,
        ]) {
          await frame.evaluate((url) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('websocket timed out')), 10000);
            const ws = new WebSocket(url);
            ws.onopen = () => { ws.close(); };
            ws.onclose = () => { clearTimeout(timer); resolve(true); };
          }), socketUrl);
        }
        const cookieState = await (await fetch(
          `${fixtureBase}/compat-state`)).json();
        const [cross, same] = cookieState.wsHandshakes;
        assert.equal(cross.host.startsWith('localhost'), true,
          'the cross-site handshake reached the other host');
        assert.equal(cross.cookie, 'c-none=dest',
          `only the destination's SameSite=None cookie crossed (${cross.cookie})`);
        for (const name of ['c-default', 'c-lax', 'c-strict', 'c-none',
          'c-httponly', 'c-secure']) {
          assert.ok((same.cookie || '').includes(`${name}=doc`),
            `the same-site handshake carries ${name} (${same.cookie})`);
        }
        assert.ok(!(same.cookie || '').includes('dest'),
          'no destination-site cookie on the same-site handshake');
      });
    });
  });

  it('NEW-T29: an EventSource reconnect sends Last-Event-ID', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T29', page, async () => {
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        await frame.evaluate(async () => { await fetch('/compat-reset'); });
        const events = await frame.evaluate(() => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('eventsource timed out')), 10000);
          const seen = [];
          const source = new EventSource('/compat-sse');
          source.onmessage = (event) => {
            seen.push({ data: event.data, lastEventId: event.lastEventId });
            if (event.data === 'second') {
              clearTimeout(timer);
              source.close();
              resolve(seen);
            }
          };
        }));
        assert.deepEqual(events, [
          { data: 'first', lastEventId: '12' },
          { data: 'second', lastEventId: '13' },
        ]);
        const res = await fetch(`${fixtureBase}/compat-state`);
        const state = await res.json();
        assert.equal(state.sseHits.length, 2, 'one connect and one reconnect');
        assert.equal(state.sseHits[0].lastEventId, null);
        assert.equal(state.sseHits[1].lastEventId, '12',
          'the reconnect carries the last event id');
      });
    });
  });

  it('NEW-T30: synchronous XHR is refused as a NetworkError without internal errors', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T30', page, async () => {
        const consoleTexts = [];
        page.on('console', (msg) => consoleTexts.push(msg.text()));
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        const outcome = await frame.evaluate(() => {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', '/compat-headers', false);
          try {
            xhr.send();
            return { threw: false, status: xhr.status };
          } catch (err) {
            return { threw: true, name: err.name, message: String(err.message || err) };
          }
        });
        assert.equal(outcome.threw, true, 'synchronous XHR send throws');
        assert.equal(outcome.name, 'NetworkError');
        assert.ok(
          !consoleTexts.some((text) =>
            text.includes('ERROR FROM SCRAMJET INTERNALS') || text.includes('getFlag')),
          `no internal exception reached the console (${consoleTexts.join(' | ')})`
        );
      });
    });
  });

  it('NEW-T31: a multipart upload succeeds, with no upload progress events', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T31', page, async () => {
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        const outcome = await frame.evaluate(() => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('upload timed out')), 15000);
          const form = new FormData();
          form.append('file', new Blob([new Uint8Array(2 * 1024 * 1024)]), 'blob.bin');
          const xhr = new XMLHttpRequest();
          let progressEvents = 0;
          xhr.upload.onprogress = () => { progressEvents++; };
          xhr.onload = () => {
            clearTimeout(timer);
            resolve({
              status: xhr.status,
              progressEvents,
              body: JSON.parse(xhr.responseText),
            });
          };
          xhr.onerror = () => {
            clearTimeout(timer);
            reject(new Error('upload failed'));
          };
          xhr.open('POST', '/compat-upload');
          xhr.send(form);
        }));
        assert.equal(outcome.status, 200);
        assert.ok(outcome.body.size > 2 * 1024 * 1024,
          `the whole multipart body arrived (${outcome.body.size})`);
        assert.equal(outcome.progressEvents, 0,
          'upload progress does not fire (documented limitation)');
      });
    });
  });

  it('NEW-T32: no Navigation API, estimate without usage, and no CORS boundary between sites', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T32', page, async () => {
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        const outcome = await frame.evaluate(async (other) => {
          const estimate = await navigator.storage.estimate();
          const frame = document.createElement('iframe');
          const loaded = new Promise((resolve, reject) => {
            frame.onload = resolve;
            frame.onerror = reject;
            setTimeout(() => reject(new Error('cross-origin frame timed out')), 10000);
          });
          frame.src = `${other}/compat`;
          document.body.append(frame);
          await loaded;
          const crossFetch = await (await fetch(`${other}/compat`)).text();
          return {
            navigation: typeof window.navigation,
            estimateKeys: Object.keys(estimate).sort(),
            quota: estimate.quota,
            crossDocument: frame.contentDocument,
            crossFetchHasHeading: crossFetch.includes('<h1>Compat</h1>'),
          };
        }, crossOrigin);
        assert.equal(outcome.navigation, 'undefined',
          'the Navigation API is absent (documented limitation)');
        assert.deepEqual(outcome.estimateKeys, ['quota'],
          'estimate answers quota only, no usage figure for the shared origin');
        assert.ok(outcome.quota > 0);
        assert.equal(outcome.crossDocument, null,
          'a cross-site frame document is not readable through contentDocument');
        assert.equal(outcome.crossFetchHasHeading, true,
          'a cross-site response is readable: no CORS boundary between sites');
      });
    });
  });

  it('NEW-T33: Unicode downloads, Shift_JIS pages and accept-charset forms', async () => {
    await withShellTest({
      settingsOverrides: {
        features: { bookmarks: false, closedTabs: false,
          sessionRestore: false, downloads: true },
      },
      contextOptions: { locale: 'ja-JP', acceptDownloads: true },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T33', page, async () => {
        await fetch(`${fixtureBase}/compat-reset`);
        const downloadsSeen = [];
        page.on('download', (d) => downloadsSeen.push(d));
        const recorded = () => page.evaluate(() =>
          JSON.parse(localStorage.getItem('yoroxy:downloads') || '[]')
            .map((entry) => ({ id: entry.id, filename: entry.filename })));
        for (const id of ['#uni', '#sjisname', '#star', '#uni-dl', '#sjis-dl']) {
          await loadFixturePath(page, fixtureBase, '/compat-unicode');
          const frame = await activeFrame(page);
          const before = downloadsSeen.length;
          const recordedBefore = await recorded();
          await frame.click(id);
          await pollUntil(() => downloadsSeen.length,
            (n) => n === before + 1,
            { timeoutMs: 15000, message: `${id} download arrives` });
          /* The name the browser saves under, for this click's
           * download alone. In this environment Chromium reports
           * a non-ASCII save name as 'download', so the saved
           * name itself is not proved here: what is proved is
           * that the browser was handed no other (ASCII) name,
           * and the record increment below proves the name the
           * shell chose. Where the browser does report the real
           * name, it must be the Japanese one. */
          assert.ok(['日本語.txt', 'download'].includes(
            downloadsSeen[before].suggestedFilename()),
          `${id} saves under the Japanese name, or the ` +
            'non-ASCII placeholder this browser reports');
          /* This click's own record, separated from the records
           * the earlier clicks left: one new entry at the head,
           * under the Japanese name. (Checking only the head's
           * name would pass on the previous click's record from
           * the second click on.) */
          await pollUntil(recorded,
            (entries) => entries.length === recordedBefore.length + 1 &&
              entries[0].filename === '日本語.txt' &&
              !recordedBefore.some((entry) => entry.id === entries[0].id),
            { timeoutMs: 15000,
              message: `${id} recorded under the Japanese name` });
          const tab = await page.evaluate(() => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return { url: t.url, kind: t.kind };
          });
          assert.equal(tab.kind, 'web',
            `${id} leaves the tab on its page, not an error page`);
          assert.equal(tab.url, `${fixtureBase}/compat-unicode`);
        }
        for (const path of ['/compat-sjis-nocharset',
          '/compat-sjis-meta', '/compat-sjis-header']) {
          await loadFixturePath(page, fixtureBase, path);
          const frame = await activeFrame(page);
          const doc = await frame.evaluate(() => ({
            characterSet: document.characterSet,
            text: document.getElementById('t').textContent,
          }));
          assert.equal(doc.text, '日本語', `${path} reads correctly`);
          assert.equal(doc.characterSet, 'UTF-8',
            `${path} is transcoded to a UTF-8 document`);
        }
        const sjisQuery = 'q=%93%FA%96%7B%8C%EA';
        for (const btn of ['#getbtn', '#postbtn']) {
          await loadFixturePath(page, fixtureBase, '/compat-unicode');
          const frame = await activeFrame(page);
          await frame.click(btn);
          await pollUntil(async () => {
            const state = await (await fetch(
              `${fixtureBase}/compat-state`)).json();
            return state.echoes;
          }, (echoes) => echoes.length > 0,
          { timeoutMs: 15000, message: `${btn} submission arrives` });
          const state = await (await fetch(
            `${fixtureBase}/compat-state`)).json();
          const echo = state.echoes[state.echoes.length - 1];
          if (btn === '#getbtn') {
            assert.equal(echo.method, 'GET');
            assert.equal(echo.rawUrl, `/compat-echo?${sjisQuery}`,
              'GET submits Shift_JIS bytes, percent-encoded');
          } else {
            assert.equal(echo.method, 'POST');
            assert.equal(echo.body, sjisQuery,
              'POST submits Shift_JIS bytes, percent-encoded');
          }
          await fetch(`${fixtureBase}/compat-reset`);
        }
      });
    });
  });

  it('NEW-T46: page-script popup postMessage delivers exact targetOrigin both ways with source identity', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T46', page, async () => {
        const openerOrigin = fixtureBase;
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        for (const popupOrigin of [crossOrigin, openerOrigin]) {
          await loadFixturePath(page, fixtureBase, '/compat-opener');
          const opener = await activeFrame(page);
          await opener.evaluate((url) => { window.__popupUrl = url; },
            `${popupOrigin}/compat-popup`);
          await opener.click('#open-popup');
          await waitForTabTitle(page, 'Compat Popup');
          const popup = await activeFrame(page);
          assert.deepEqual(await opener.evaluate(() => window.__openState),
            { ret: true, openerIsSelf: true, openerNull: false, closed: false },
            `handle opener is the opening document (${popupOrigin})`);
          assert.deepEqual(await popup.evaluate(() => window.__openerState()),
            { has: true, closed: false },
            `popup window.opener stands (${popupOrigin})`);
          // The handle facade's own window properties: top,
          // self, parent and frames are the handle itself and
          // opener is this document; cross-origin every write
          // throws, same-origin the replaceable properties
          // claim and delete as a browser's do and a
          // non-configurable delete answers false.
          const handleProbe = await opener.evaluate(() => {
            const s = document.createElement('script');
            s.textContent = `
              window.__handleProbe = (() => {
                const p = window.__popup;
                const t = (f) => {
                  try { return String(f()); }
                  catch (e) { return 'ERR ' + e.name; }
                };
                const out = {
                  topIsP: p.top === p,
                  selfIsP: p.self === p,
                  parentIsP: p.parent === p,
                  framesIsP: p.frames === p,
                  openerIsWindow: p.opener === window,
                  assignParent: t(() => { p.parent = 'X'; return p.parent; }),
                  deleteParent: t(() => delete p.parent),
                  parentAfter: t(() => p.parent === p),
                  assignSelf: t(() => { p.self = 'X'; return p.self; }),
                  deleteSelf: t(() => delete p.self),
                  selfAfter: t(() => typeof p.self),
                  assignTop: t(() => { p.top = 'X'; return 'ok'; }),
                  deleteTop: t(() => delete p.top),
                  deleteWindow: t(() => delete p.window),
                  assignFoo: t(() => { p.fooHandle = 'X'; return p.fooHandle; }),
                };
                return out;
              })();
            `;
            document.body.appendChild(s);
            return window.__handleProbe;
          });
          if (popupOrigin === crossOrigin) {
            assert.deepEqual(handleProbe, {
              topIsP: true, selfIsP: true, parentIsP: true,
              framesIsP: true, openerIsWindow: true,
              assignParent: 'ERR SecurityError',
              deleteParent: 'ERR SecurityError',
              parentAfter: 'true',
              assignSelf: 'ERR SecurityError',
              deleteSelf: 'ERR SecurityError',
              selfAfter: 'object',
              assignTop: 'ERR SecurityError',
              deleteTop: 'ERR SecurityError',
              deleteWindow: 'ERR SecurityError',
              assignFoo: 'ERR SecurityError',
            }, 'cross-origin handle writes throw');
          } else {
            assert.deepEqual(handleProbe, {
              topIsP: true, selfIsP: true, parentIsP: true,
              framesIsP: true, openerIsWindow: true,
              assignParent: 'X',
              deleteParent: 'true',
              parentAfter: 'true',
              assignSelf: 'X',
              deleteSelf: 'true',
              selfAfter: 'undefined',
              assignTop: 'ERR TypeError',
              deleteTop: 'false',
              deleteWindow: 'false',
              assignFoo: 'X',
            }, 'same-origin handle writes claim and delete');
          }
          for (const [data, target] of [['to-popup-exact', popupOrigin],
            ['to-popup-wrong', 'http://wrong.example'],
            ['to-popup-star', '*']]) {
            await opener.evaluate(([d, t]) => window.__sendPopup(d, t),
              [data, target]);
          }
          for (const [data, target] of [['from-popup-exact', openerOrigin],
            ['from-popup-wrong', 'http://wrong.example'],
            ['from-popup-star', '*']]) {
            await popup.evaluate(([d, t]) => window.__reply(d, t),
              [data, target]);
          }
          const popupMsgs = await pollUntil(
            () => popup.evaluate(() => window.__msgs),
            (msgs) => msgs.length >= 2,
            { timeoutMs: 10000, message: 'popup receives exact and star' });
          assert.deepEqual(popupMsgs, [
            { data: 'to-popup-exact', origin: openerOrigin,
              sourceIsOpener: true, sourceIsSelf: false, sourceNull: false },
            { data: 'to-popup-star', origin: openerOrigin,
              sourceIsOpener: true, sourceIsSelf: false, sourceNull: false },
          ], `popup exact/star delivered, wrong dropped (${popupOrigin})`);
          const openerMsgs = await pollUntil(
            () => opener.evaluate(() => window.__msgs),
            (msgs) => msgs.length >= 2,
            { timeoutMs: 10000, message: 'opener receives exact and star' });
          assert.deepEqual(openerMsgs, [
            { data: 'from-popup-exact', origin: popupOrigin,
              sourceIsPopup: true, sourceIsSelf: false, sourceNull: false },
            { data: 'from-popup-star', origin: popupOrigin,
              sourceIsPopup: true, sourceIsSelf: false, sourceNull: false },
          ], `opener exact/star delivered, wrong dropped (${popupOrigin})`);
        }
      });
    });
  });

  it('NEW-T47: same-origin fetch GET carries no Origin and SameSite=None without Secure is refused', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T47', page, async () => {
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        assert.equal((await frame.evaluate(
          () => window.__pageFetch('/compat-headers'))).origin, null,
          'page same-origin GET fetch carries no Origin');
        assert.equal((await frame.evaluate(
          () => window.__pageFetch('/compat-headers', 'POST'))).origin,
          fixtureBase, 'page same-origin POST fetch carries the site Origin');
        assert.equal((await frame.evaluate(
          (url) => window.__pageFetch(url),
          `${crossOrigin}/compat-headers`)).origin, fixtureBase,
          'page cross-origin GET fetch carries the site Origin');
        assert.equal((await frame.evaluate(
          () => window.__workerFetch('/compat-headers'))).origin, null,
          'worker same-origin GET fetch carries no Origin');
        assert.equal((await frame.evaluate(
          () => window.__workerFetch('/compat-headers', 'POST'))).origin,
          fixtureBase, 'worker same-origin POST fetch carries the site Origin');
        assert.equal((await frame.evaluate(
          (url) => window.__workerFetch(url),
          `${crossOrigin}/compat-headers`)).origin, fixtureBase,
          'worker cross-origin GET fetch carries the site Origin');
        const cookie = await frame.evaluate(() => window.__setNoneCookies());
        assert.match(cookie, /c-doc-none-secure=x/,
          'document SameSite=None with Secure is kept');
        assert.match(cookie, /c-srv-none-secure=x/,
          'server SameSite=None with Secure is kept');
        assert.match(cookie, /c-srv-lax=x/, 'server Lax cookie is kept');
        assert.doesNotMatch(cookie, /c-doc-none=x/,
          'document SameSite=None without Secure is refused');
        assert.doesNotMatch(cookie, /c-srv-none=x/,
          'server SameSite=None without Secure is refused');
        const sent = await frame.evaluate(
          () => window.__pageFetch('/compat-headers'));
        assert.doesNotMatch(sent.cookie ?? '', /c-(doc|srv)-none=x/,
          'refused SameSite=None cookies are not sent');
        assert.match(sent.cookie ?? '', /c-srv-none-secure=x/,
          'kept SameSite=None Secure cookie is sent');
      });
    });
  });
  it('NEW-T48: a large typed-array upload and binary WebSocket message arrive whole', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T48', page, async () => {
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        const upload = await frame.evaluate(async () => {
          const body = new Uint8Array(4 * 1024 * 1024).fill(0x62);
          const res = await fetch('/compat-upload', { method: 'POST', body });
          return { status: res.status, body: await res.json() };
        });
        assert.equal(upload.status, 200);
        assert.equal(upload.body.size, 4 * 1024 * 1024,
          'the whole typed-array body arrived');
        const wsUrl = fixtureBase.replace(/^http/, 'ws') + '/compat-ws';
        const message = await frame.evaluate((url) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('websocket timed out')), 15000);
          const ws = new WebSocket(url);
          ws.onopen = () => ws.send(new Uint8Array(1024 * 1024).fill(0x63));
          ws.onmessage = (event) => {
            clearTimeout(timer);
            ws.close();
            resolve(event.data);
          };
          ws.onerror = () => {
            clearTimeout(timer);
            reject(new Error('websocket failed'));
          };
        }), wsUrl);
        assert.equal(message, 'got:1048576',
          'the whole binary message arrived');

        /* A destination that closes mid-upload (the /post echo
         * refuses past 1 MiB and cuts the request) while the
         * CONTINUE window holds packets back: the held packets
         * are discarded with the stream, and a later upload in
         * the same controller still arrives whole. */
        const realRequests = [];
        // realRequests judges the real host standing in plain
        // form in a request's text; watchDirect judges the
        // connection itself, either loopback spelling,
        // sockets and pop-ups included.
        const direct = watchDirect(page, fixtureBase);
        page.on('request', (req) => {
          if (req.url().includes(new URL(fixtureBase).host)) {
            realRequests.push(req.url());
          }
        });
        const cut = await frame.evaluate(async () => {
          const body = new Uint8Array(32 * 1024 * 1024).fill(0x64);
          try {
            const res = await fetch('/post', { method: 'POST', body });
            await res.text();
            return { status: res.status };
          } catch {
            return { status: null };
          }
        });
        assert.ok(cut.status === 413 || cut.status === null,
          'the oversized post was refused or cut (' +
          cut.status + ')');
        const again = await frame.evaluate(async () => {
          const body = new Uint8Array(4 * 1024 * 1024).fill(0x65);
          const res = await fetch('/compat-upload',
            { method: 'POST', body });
          return { status: res.status, body: await res.json() };
        });
        assert.equal(again.status, 200);
        assert.equal(again.body.size, 4 * 1024 * 1024,
          'an upload after a mid-upload destination close ' +
          'arrives whole');
        assert.deepEqual(realRequests, [],
          'no request went to the real fixture address');
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
      });
    });
  });


  it('NEW-T49: navigation cookies follow the browser SameSite rules', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T49', page, async () => {
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        const requestUrls = [];
        page.on('request', (req) => requestUrls.push(req.url()));
        const direct = watchDirect(page, fixtureBase);
        const reset = () => fetch(`${fixtureBase}/compat-reset`);
        const waitHit = (label) => pollUntil(
          async () => {
            const state = await (await fetch(
              `${fixtureBase}/compat-state`)).json();
            return state.headers.find(
              (h) => h.path.includes('case=' + label)) || null;
          },
          (hit) => !!hit,
          { timeoutMs: 15000, message: `hit ${label}` });
        const names = (cookie) => (cookie || '').split('; ')
          .filter(Boolean).map((part) => part.split('=')[0]).sort();
        const laxSet = ['c-default', 'c-httponly', 'c-lax', 'c-none',
          'c-secure'];
        const fullSet = [...laxSet, 'c-strict'].sort();
        // Seed both sites by top-level navigation, which plants
        // every kind, then stand on the first site.
        await loadFixturePath(page, crossOrigin,
          '/compat-set-cookies?label=seedB');
        await loadFixturePath(page, fixtureBase,
          '/compat-set-cookies?label=seedA');
        await loadFixturePath(page, fixtureBase, '/compat');
        let frame = await activeFrame(page);
        const run = async (label, fn) => {
          await reset();
          await fn(frame);
          const hit = await waitHit(label);
          frame = await activeFrame(page);
          return hit;
        };

        let hit = await run('iframe-cross', (fr) => fr.evaluate((b) => {
          const f = document.createElement('iframe');
          f.src = b + '/compat-headers?case=iframe-cross';
          document.body.appendChild(f);
        }, crossOrigin));
        assert.deepEqual(names(hit.cookie), ['c-none'],
          'cross-site iframe GET carries SameSite=None only');
        hit = await run('iframe-same', (fr) => fr.evaluate((a) => {
          const f = document.createElement('iframe');
          f.src = a + '/compat-headers?case=iframe-same';
          document.body.appendChild(f);
        }, fixtureBase));
        assert.deepEqual(names(hit.cookie), fullSet,
          'same-site iframe GET carries the full set');

        await frame.evaluate(() => {
          const f = document.createElement('iframe');
          f.name = 'tgt';
          document.body.appendChild(f);
        });
        hit = await run('form-get-iframe', (fr) => fr.evaluate((b) => {
          const f = document.createElement('form');
          f.method = 'get';
          f.action = b + '/compat-headers';
          f.target = 'tgt';
          f.innerHTML = '<input name="case" value="form-get-iframe">' +
            '<button id="go-form-get-iframe">go</button>';
          document.body.appendChild(f);
        }, crossOrigin).then(() => fr.click('#go-form-get-iframe')));
        assert.deepEqual(names(hit.cookie), ['c-none'],
          'form GET into a cross-site frame carries SameSite=None only');
        hit = await run('form-post-iframe', (fr) => fr.evaluate((b) => {
          const f = document.createElement('form');
          f.method = 'post';
          f.action = b + '/compat-headers?case=form-post-iframe';
          f.target = 'tgt';
          f.innerHTML = '<button id="go-form-post-iframe">go</button>';
          document.body.appendChild(f);
        }, crossOrigin).then(() => fr.click('#go-form-post-iframe')));
        assert.deepEqual(names(hit.cookie), ['c-none'],
          'form POST into a cross-site frame carries SameSite=None only');
        hit = await run('link-iframe', (fr) => fr.evaluate((b) => {
          const a = document.createElement('a');
          a.id = 'link-iframe';
          a.href = b + '/compat-headers?case=link-iframe';
          a.target = 'tgt';
          a.textContent = 'go';
          document.body.appendChild(a);
        }, crossOrigin).then(() => fr.click('#link-iframe')));
        assert.deepEqual(names(hit.cookie), ['c-none'],
          'link into a cross-site frame carries SameSite=None only');

        // A self link inside the cross-site frame is still a
        // third-party subframe navigation, not a top-level one
        // its own site started.
        await reset();
        await frame.evaluate((b) => {
          const f = document.createElement('iframe');
          f.id = 'xb';
          f.src = b + '/compat';
          document.body.appendChild(f);
        }, crossOrigin);
        const xbSelf = await pollUntil(
          async () => {
            const kids = frame.childFrames()
              .filter((child) => child.url() !== 'about:blank');
            return kids[kids.length - 1] || null;
          },
          (child) => !!child,
          { timeoutMs: 15000, message: 'cross-site frame' });
        await xbSelf.waitForLoadState('load');
        await xbSelf.evaluate(() => {
          const a = document.createElement('a');
          a.id = 'xb-link-self';
          a.href = '/compat-headers?case=xb-link-self';
          a.textContent = 'go';
          document.body.appendChild(a);
        });
        await xbSelf.click('#xb-link-self');
        hit = await waitHit('xb-link-self');
        assert.deepEqual(names(hit.cookie), ['c-none'],
          'self link inside a cross-site frame carries ' +
          'SameSite=None only');

        const backToFirstTab = async () => {
          await page.click('#tablist .tab:first-child');
          await waitForActiveTab(page,
            (t, want) => t.url === want && t.loadState !== 'loading',
            { arg: fixtureBase + '/compat' });
          frame = await activeFrame(page);
        };
        hit = await run('link-blank', (fr) => fr.evaluate((b) => {
          const a = document.createElement('a');
          a.id = 'link-blank';
          a.href = b + '/compat-headers?case=link-blank';
          a.target = '_blank';
          a.textContent = 'go';
          document.body.appendChild(a);
        }, crossOrigin).then(() => fr.click('#link-blank')));
        assert.deepEqual(names(hit.cookie), laxSet,
          'cross-site link into a new tab carries the Lax set, no Strict');
        await backToFirstTab();
        hit = await run('form-get-blank', (fr) => fr.evaluate((b) => {
          const f = document.createElement('form');
          f.method = 'get';
          f.action = b + '/compat-headers';
          f.target = '_blank';
          f.innerHTML = '<input name="case" value="form-get-blank">' +
            '<button id="go-form-get-blank">go</button>';
          document.body.appendChild(f);
        }, crossOrigin).then(() => fr.click('#go-form-get-blank')));
        assert.deepEqual(names(hit.cookie), laxSet,
          'cross-site form GET into a new tab carries the Lax set');
        await backToFirstTab();
        hit = await run('form-post-blank', (fr) => fr.evaluate((b) => {
          const f = document.createElement('form');
          f.method = 'post';
          f.action = b + '/compat-headers?case=form-post-blank';
          f.target = '_blank';
          f.innerHTML = '<button id="go-form-post-blank">go</button>';
          document.body.appendChild(f);
        }, crossOrigin).then(() => fr.click('#go-form-post-blank')));
        assert.deepEqual(names(hit.cookie),
          ['c-default', 'c-httponly', 'c-none', 'c-secure'],
          'cross-site form POST into a new tab carries ' +
          'SameSite=None with Secure and the default-Lax set ' +
          '(set within two minutes), never explicit Lax or Strict');
        await backToFirstTab();

        hit = await run('link-self', (fr) => fr.evaluate((b) => {
          const a = document.createElement('a');
          a.id = 'link-self';
          a.href = b + '/compat-headers?case=link-self';
          a.textContent = 'go';
          document.body.appendChild(a);
        }, crossOrigin).then(() => fr.click('#link-self')));
        assert.deepEqual(names(hit.cookie), laxSet,
          'cross-site top-level link carries the Lax set, no Strict');
        await loadFixturePath(page, fixtureBase, '/compat');
        frame = await activeFrame(page);

        await reset();
        await loadFixturePath(page, crossOrigin,
          '/compat-headers?case=shell-nav');
        hit = await waitHit('shell-nav');
        assert.deepEqual(names(hit.cookie), fullSet,
          'address-bar navigation carries the full set, Strict included');
        await loadFixturePath(page, fixtureBase, '/compat');
        frame = await activeFrame(page);

        hit = await run('hist-b', (fr) => fr.evaluate((b) => {
          const a = document.createElement('a');
          a.id = 'hist-b';
          a.href = b + '/compat-headers?case=hist-b';
          a.textContent = 'go';
          document.body.appendChild(a);
        }, crossOrigin).then(() => fr.click('#hist-b')));
        assert.deepEqual(names(hit.cookie), laxSet,
          'the entry is made by a cross-site link: the Lax set');
        await loadFixturePath(page, fixtureBase, '/compat');
        await reset();
        await page.click('#back-btn');
        hit = await waitHit('hist-b');
        assert.deepEqual(names(hit.cookie), laxSet,
          'a step back carries the Lax set the entry was made with');
        await loadFixturePath(page, fixtureBase, '/compat');
        frame = await activeFrame(page);

        // A cross-site frame's answer plants SameSite=None with
        // Secure only; the Lax and Strict cookies it names keep
        // their seeded values.
        await frame.evaluate((b) => {
          const f = document.createElement('iframe');
          f.id = 'plant-frame';
          f.onload = () => { f.dataset.loaded = '1'; };
          f.src = b + '/compat-set-cookies?label=plantiframe';
          document.body.appendChild(f);
        }, crossOrigin);
        await pollUntil(
          () => frame.evaluate(() =>
            document.getElementById('plant-frame')?.dataset.loaded ?? ''),
          (loaded) => loaded === '1',
          { message: 'the cross-site frame planted its cookie' });
        await loadFixturePath(page, crossOrigin, '/compat');
        frame = await activeFrame(page);
        let cookie = await frame.evaluate(() => document.cookie);
        assert.match(cookie, /c-lax=seedB/, 'planted Lax refused');
        assert.match(cookie, /c-strict=seedB/, 'planted Strict refused');
        assert.match(cookie, /c-none=plantiframe/,
          'planted SameSite=None with Secure kept');

        // document.cookie inside a cross-site frame reads and
        // writes that set alone.
        await loadFixturePath(page, fixtureBase, '/compat');
        frame = await activeFrame(page);
        await frame.evaluate((b) => {
          const f = document.createElement('iframe');
          f.id = 'xb';
          f.src = b + '/compat';
          document.body.appendChild(f);
        }, crossOrigin);
        await pollUntil(
          async () => {
            const child = frame.childFrames().at(-1);
            return child
              ? child.evaluate(() => document.cookie).catch(() => '')
              : '';
          },
          (cookie) => cookie === 'c-none=plantiframe',
          { message: 'the cross-site frame stands on its cookie set' });
        const kids = frame.childFrames();
        const xb = kids[kids.length - 1];
        cookie = await xb.evaluate(() => document.cookie);
        assert.equal(cookie, 'c-none=plantiframe',
          'cross-site frame reads SameSite=None only');
        cookie = await xb.evaluate(() => {
          document.cookie = 'c-lax=plantdoc; Path=/; SameSite=Lax';
          document.cookie =
            'c-none=plantdoc; Path=/; SameSite=None; Secure';
          return document.cookie;
        });
        assert.equal(cookie, 'c-none=plantdoc',
          'cross-site frame writes SameSite=None with Secure only');
        await loadFixturePath(page, crossOrigin, '/compat');
        frame = await activeFrame(page);
        cookie = await frame.evaluate(() => document.cookie);
        assert.match(cookie, /c-lax=seedB/,
          'the Lax write from the cross-site frame was refused');
        assert.match(cookie, /c-none=plantdoc/,
          'the SameSite=None write was kept');

        /* Workers a cross-site frame starts stand in its cookie
         * context, as a browser judges them: a dedicated, module
         * or blob worker - its script load, its static import,
         * fetch, XHR, EventSource, importScripts and WebSocket
         * alike - carries SameSite=None with Secure only, while
         * a shared worker's script and fetch carry the full set. */
        await loadFixturePath(page, fixtureBase, '/compat');
        frame = await activeFrame(page);
        await frame.evaluate((b) => {
          const f = document.createElement('iframe');
          f.id = 'xb';
          f.src = b + '/compat';
          document.body.appendChild(f);
        }, crossOrigin);
        await pollUntil(
          async () => {
            const child = frame.childFrames().at(-1);
            return child
              ? child.evaluate(() => typeof window.__workerCookies).catch(() => '')
              : '';
          },
          (kind) => kind === 'function',
          { message: 'the cross-site worker frame loaded' });
        const workerFrame = frame.childFrames().at(-1);
        await reset();
        const dedicated = await workerFrame.evaluate(
          () => window.__workerCookies('dedicated'));
        assert.deepEqual(names(dedicated.fetch), ['c-none'],
          'cross-site dedicated worker fetch carries ' +
          'SameSite=None only: ' + JSON.stringify(dedicated));
        assert.deepEqual(names(dedicated.xhr), ['c-none'],
          'cross-site dedicated worker XHR carries ' +
          'SameSite=None only');
        assert.equal(dedicated.importScripts, 'loaded',
          'cross-site dedicated worker importScripts ran');
        for (const kind of ['module', 'blob', 'blob-module']) {
          const got = await workerFrame.evaluate(
            (k) => window.__workerCookies(k), kind);
          assert.deepEqual(names(got.cookie), ['c-none'],
            `cross-site ${kind} worker fetch carries ` +
            'SameSite=None only: ' + JSON.stringify(got));
        }
        const shared = await workerFrame.evaluate(
          () => window.__workerCookies('shared'));
        assert.deepEqual(names(shared.cookie), fullSet,
          'cross-site shared worker fetch carries the full set: ' +
          JSON.stringify(shared));
        const workerState = await (await fetch(
          `${fixtureBase}/compat-state`)).json();
        const hitFor = (path) => workerState.headers.find(
          (h) => h.path === path);
        for (const path of ['/compat-worker.js',
          '/compat-imported.js', '/compat-module-worker.js',
          '/compat-imported-module.js']) {
          assert.deepEqual(names(hitFor(path)?.cookie), ['c-none'],
            `${path} load carries SameSite=None only: ` +
            JSON.stringify(hitFor(path)));
        }
        assert.deepEqual(
          names(hitFor('/compat-shared-worker.js')?.cookie), fullSet,
          'shared worker script load carries the full set');
        assert.deepEqual(
          names(workerState.sseHits.at(-1)?.cookie), ['c-none'],
          'cross-site dedicated worker EventSource carries ' +
          'SameSite=None only');
        assert.deepEqual(
          names(workerState.wsHandshakes.at(-1)?.cookie), ['c-none'],
          'cross-site dedicated worker WebSocket carries ' +
          'SameSite=None only');

        // No request the browser made names a real site in plain
        // form, in its path or its query: the initiator rides in
        // codec form.
        for (const url of requestUrls) {
          assert.ok(!url.includes('localhost'),
            `no plain real host in a request URL: ${url}`);
          assert.ok(!url.includes(encodeURIComponent(crossOrigin)),
            `no encoded real origin in a request URL: ${url}`);
        }
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
      });
    });
  });

  it('NEW-T50: an about:blank child stands on its embedder and its location routes stay proxied', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T50', page, async () => {
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        const requestUrls = [];
        page.on('request', (req) => requestUrls.push(req.url()));
        const direct = watchDirect(page, fixtureBase);
        await fetch(`${fixtureBase}/compat-reset`);
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        await frame.evaluate((b) => {
          const f = document.createElement('iframe');
          f.id = 'xb';
          f.src = b + '/compat';
          document.body.appendChild(f);
        }, crossOrigin);
        await pollUntil(
          async () => {
            const child = frame.childFrames().at(-1);
            return child
              ? child.evaluate(() => typeof window.__aboutFetch).catch(() => '')
              : '';
          },
          (kind) => kind === 'function',
          { message: 'the cross-site frame loaded' });
        const kids = frame.childFrames();
        const xb = kids[kids.length - 1];
        assert.ok(xb, 'cross-site frame present');

        // The about child is driven by the cross-site document's
        // own page script, the route a site's code takes.
        const fetched = await xb.evaluate(() => window.__aboutFetch());
        assert.equal(fetched.status, 200,
          'about child relative fetch reaches the embedder site');
        assert.equal(fetched.url,
          `${crossOrigin}/compat-headers?case=about-fetch-rel`,
          'about child fetch answers with the real address');
        const xhr = await xb.evaluate(() => window.__aboutXhr());
        assert.equal(xhr.status, 200,
          'about child relative XHR reaches the embedder site');
        assert.equal(xhr.url,
          `${crossOrigin}/compat-headers?case=about-xhr-rel`,
          'about child XHR responseURL is the real address');
        assert.equal(await xb.evaluate(() => window.__aboutBeacon()),
          true, 'about child beacon is queued');
        assert.equal(await xb.evaluate(() => window.__aboutBaseUri()),
          `${crossOrigin}/compat`,
          'about child baseURI is the embedder address');

        const routes = ['ordinary', 'descriptor', 'reflect',
          'lookup', 'docdescriptor', 'entries', 'descsetter'];
        for (const route of routes) {
          await xb.evaluate(
            ([r, b]) => window.__aboutAssign(r, b),
            [route, crossOrigin]);
        }
        const wanted = ['about-fetch-rel', 'about-xhr-rel',
          'about-beacon-rel',
          ...routes.map((r) => 'about-assign-' + r)];
        const hits = await pollUntil(
          async () => {
            const state = await (await fetch(
              `${fixtureBase}/compat-state`)).json();
            return state.headers.map((h) => h.path);
          },
          (paths) => wanted.every(
            (w) => paths.some((p) => p.includes('case=' + w))),
          { timeoutMs: 15000, message: 'about child hits' });
        for (const w of wanted) {
          assert.ok(hits.some((p) => p.includes('case=' + w)),
            `the fixture received ${w} through the proxy`);
        }

        // No browser request names a real site in plain form:
        // every about-child load and navigation above rode the
        // proxied address.
        for (const url of requestUrls) {
          assert.ok(!url.includes('localhost'),
            `no plain real host in a request URL: ${url}`);
        }
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
      });
    });
  });
  it('NEW-T51: window descriptors carry the native shape and brand check, and about element loads fail proxied', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T51', page, async () => {
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        const requestUrls = [];
        const requestTypes = [];
        page.on('request', (req) => {
          requestUrls.push(req.url());
          requestTypes.push(req.resourceType());
        });
        const direct = watchDirect(page, fixtureBase);
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        await frame.evaluate((b) => {
          const f = document.createElement('iframe');
          f.id = 'xb51';
          f.src = b + '/compat';
          document.body.appendChild(f);
        }, crossOrigin);
        await pollUntil(
          async () => {
            const child = frame.childFrames().at(-1);
            return child
              ? child.evaluate(() => typeof window.__workerCookies).catch(() => '')
              : '';
          },
          (kind) => kind === 'function',
          { message: 'the cross-site frame loaded' });

        // The probe runs as page script (inserted, so rewritten
        // as a site's own script is): member access there is
        // the judged form the descriptor routes must agree with.
        await frame.evaluate(() => {
          const s = document.createElement('script');
          s.textContent = `
            window.__desc51 = (() => {
              const out = { shape: {}, identity: {}, foreign: {} };
              const shape = (obj, key) => {
                const d = Object.getOwnPropertyDescriptor(obj, key);
                return d ? {
                  get: !!d.get, set: !!d.set,
                  enumerable: d.enumerable,
                  configurable: d.configurable,
                  getName: d.get && d.get.name,
                  setName: d.set ? d.set.name : null,
                } : null;
              };
              const keys = ['location', 'parent', 'top', 'frames',
                'opener', 'frameElement'];
              for (const k of keys) out.shape[k] = shape(window, k);
              out.shape.docLocation = shape(document, 'location');
              const f = document.createElement('iframe');
              document.body.appendChild(f);
              const cw = f.contentWindow;
              const xb = document.getElementById('xb51').contentWindow;
              for (const k of keys) {
                out.identity[k] =
                  Object.getOwnPropertyDescriptor(window, k)
                    .get.call(window) === window[k];
                out.identity['child-' + k] =
                  Object.getOwnPropertyDescriptor(cw, k)
                    .get.call(cw) === cw[k];
                out.identity['facade-' + k] =
                  Object.getOwnPropertyDescriptor(xb, k)
                    .get.call(xb) === xb[k];
                out.shape['facade-' + k] = shape(xb, k);
                out.identity['lookup-get-' + k] =
                  window.__lookupGetter__(k) ===
                  Object.getOwnPropertyDescriptor(window, k).get;
                const lookupSet = window.__lookupSetter__(k);
                const descSet =
                  Object.getOwnPropertyDescriptor(window, k).set;
                out.identity['lookup-set-' + k] =
                  lookupSet === descSet;
                for (const [label, thisArg] of
                  [['plain', {}], ['document', document]]) {
                  try {
                    Object.getOwnPropertyDescriptor(window, k)
                      .get.call(thisArg);
                    out.foreign[k + ':' + label] = 'ok';
                  } catch (err) {
                    out.foreign[k + ':' + label] =
                      err.name + ': ' + err.message;
                  }
                }
              }
              out.identity.docLocation =
                Object.getOwnPropertyDescriptor(document, 'location')
                  .get.call(document) === document.location;
              out.identity.childLocViaOwnDesc =
                Object.getOwnPropertyDescriptor(window, 'location')
                  .get.call(cw) === cw.location;
              out.identity.facadeLocViaOwnDesc =
                Object.getOwnPropertyDescriptor(window, 'location')
                  .get.call(xb) === xb.location;
              out.identity.nullReceiver =
                Object.getOwnPropertyDescriptor(cw, 'location')
                  .get.call(null) === cw.location;
              for (const [label, thisArg] of
                [['plain', {}], ['window', window], ['null', null]]) {
                try {
                  Object.getOwnPropertyDescriptor(document, 'location')
                    .get.call(thisArg);
                  out.foreign['docLocation:' + label] = 'ok';
                } catch (err) {
                  out.foreign['docLocation:' + label] =
                    err.name + ': ' + err.message;
                }
              }
              try {
                Object.getOwnPropertyDescriptor(window, 'location')
                  .set.call({}, '/compat');
                out.foreign['location:set-plain'] = 'ok';
              } catch (err) {
                out.foreign['location:set-plain'] =
                  err.name + ': ' + err.message;
              }
              return out;
            })();
          `;
          document.body.appendChild(s);
        });
        const probe = await frame.evaluate(() => window.__desc51);
        const nativeShape = {
          location: [true, true, true, false],
          parent: [true, true, true, true],
          top: [true, false, true, false],
          frames: [true, true, true, true],
          opener: [true, true, true, true],
          frameElement: [true, false, true, true],
          docLocation: [true, true, true, false],
        };
        for (const [key, [get, set, enumerable, configurable]] of
          Object.entries(nativeShape)) {
          const name = key === 'docLocation' ? 'location' : key;
          assert.deepEqual(probe.shape[key], {
            get, set, enumerable, configurable,
            getName: 'get ' + name,
            setName: set ? 'set ' + name : null,
          }, `descriptor shape for ${key}`);
          if (key !== 'docLocation') {
            assert.deepEqual(probe.shape['facade-' + key],
              probe.shape[key],
              `facade descriptor shape for ${key} matches`);
          }
        }
        for (const [key, value] of Object.entries(probe.identity)) {
          assert.equal(value, true, `identity holds: ${key}`);
        }
        for (const [key, value] of Object.entries(probe.foreign)) {
          assert.equal(value, 'TypeError: Illegal invocation',
            `foreign receiver throws: ${key}`);
        }

        // Element loads an about:blank child starts fail (the
        // documented limitation): every kind errors, and the
        // browser requests behind them name the proxied
        // address, never the real site in plain form.
        const loads = await frame.evaluate(async () => {
          const f = document.createElement('iframe');
          document.body.appendChild(f);
          const d = f.contentDocument;
          const wait = (el, ok, bad) => new Promise((resolve) => {
            const timer = setTimeout(() => resolve('timeout'), 4000);
            el.addEventListener(ok, () => {
              clearTimeout(timer); resolve(ok);
            }, { once: true });
            el.addEventListener(bad, () => {
              clearTimeout(timer); resolve(bad);
            }, { once: true });
          });
          const img = d.createElement('img');
          const imgWait = wait(img, 'load', 'error');
          img.src = '/icon.png?case=about51-img';
          d.body.appendChild(img);
          const script = d.createElement('script');
          const scriptWait = wait(script, 'load', 'error');
          script.src = '/compat-worker.js?case=about51-script';
          d.body.appendChild(script);
          const link = d.createElement('link');
          link.rel = 'stylesheet';
          const linkWait = wait(link, 'load', 'error');
          link.href = '/probe.css?case=about51-link';
          d.head.appendChild(link);
          const video = d.createElement('video');
          const videoWait = wait(video, 'loadedmetadata', 'error');
          video.src = '/media.webm?case=about51-media';
          d.body.appendChild(video);
          return {
            img: await imgWait,
            script: await scriptWait,
            link: await linkWait,
            video: await videoWait,
          };
        });
        assert.deepEqual(loads, {
          img: 'error', script: 'error', link: 'error',
          video: 'error',
        }, 'about element loads fail, as documented');

        // A srcdoc document is not under the about:blank
        // limitation for element loads: markup and dynamic
        // img/script/link/media loads reach the site, an
        // object/embed is fetched through the proxy and handed
        // a blob address on the app origin (in an about:blank
        // document too, where the other element loads above
        // fail), a failed object/embed fetch leaves the element
        // standing with its address taken off and an error
        // event, and a link ping is taken off and sent through
        // the proxy on click in both. A relative EventSource,
        // WebSocket or Cache address in srcdoc throws instead
        // (its baseURI stands about:srcdoc); an absolute
        // EventSource address works. All of it as README's
        // known limitations state.
        const pingCount = () =>
          requestTypes.filter((t) => t === 'ping').length;
        const srcdocProbe = await frame.evaluate(async (base) => {
          const s = document.createElement('script');
          s.textContent = `
            window.__srcdoc51 = async (base) => {
              const wait = (ms) => new Promise((r) => setTimeout(r, ms));
              const out = {};
              const f = document.createElement('iframe');
              f.id = 'sd51';
              f.srcdoc = '<!doctype html><html><head>' +
                '<link id="sd51-link" rel="stylesheet" ' +
                'href="/probe.css?case=sd51-link">' +
                '<scr' + 'ipt>window.__ev=[];' +
                'addEventListener("error", (e) => {' +
                'if (e.target && e.target.id)' +
                'window.__ev.push(e.target.id + ":error"); }, true);' +
                '</scr' + 'ipt></head><body>' +
                '<img id="sd51-img" src="/icon.png?case=sd51-img">' +
                '<scr' + 'ipt id="sd51-script" ' +
                'src="/compat-worker.js?case=sd51-script"></scr' +
                'ipt>' +
                '<video id="sd51-video" ' +
                'src="/media.webm?case=sd51-media"></video>' +
                '<object id="sd51-object" type="image/png" ' +
                'data="/icon.png?case=sd51-object"></object>' +
                '<embed id="sd51-embed" ' +
                'src="/icon.png?case=sd51-embed">' +
                '<a id="sd51-ping" href="/p2" ' +
                'ping="/ping-target?case=sd51-ping">ping</a>' +
                '</body></html>';
              document.body.appendChild(f);
              await new Promise((r) => { f.onload = r; setTimeout(r, 4000); });
              await wait(2000);
              const w = f.contentWindow, d = f.contentDocument;
              out.markup = {
                errors: w.__ev,
                imgNatural: d.getElementById('sd51-img').naturalWidth,
                videoReady: d.getElementById('sd51-video').readyState,
                objectData: d.getElementById('sd51-object').data,
                embedSrc: d.getElementById('sd51-embed').src,
                baseURI: d.baseURI,
              };
              const thrown = (fn) => {
                try { fn(); return 'no throw'; }
                catch (e) { return e.name + ': ' + e.message; }
              };
              out.relative = {
                eventSource: thrown(() =>
                  new w.EventSource('/compat-sse?case=sd51-sse')),
                webSocket: thrown(() => new w.WebSocket('/compat-ws')),
                cache: await (async () => {
                  try {
                    const c = await w.caches.open('sd51');
                    await c.add('/compat-headers?case=sd51-cache');
                    return 'no throw';
                  } catch (e) { return e.name + ': ' + e.message; }
                })(),
              };
              out.sseAbsolute = await new Promise((res) => {
                const es = new w.EventSource(
                  base + '/compat-sse?case=sd51-sse-abs');
                es.onmessage = (e) => { es.close(); res(e.data); };
                es.onerror = () => { es.close(); res('error'); };
                setTimeout(() => { es.close(); res('timeout'); }, 4000);
              });
              const fetched = await w.fetch(
                '/compat-headers?case=sd51-fetch');
              out.fetchStatus = fetched.status;

              // Dynamic elements in srcdoc and in about:blank,
              // and a failed object/embed fetch in srcdoc.
              const dynamic = async (frameEl, prefix) => {
                const doc = frameEl.contentDocument;
                const ev = [];
                const mk = (tag, id, set) => {
                  const el = doc.createElement(tag);
                  el.id = id;
                  el.addEventListener('load', () => ev.push(id + ':load'));
                  el.addEventListener('error', () => ev.push(id + ':error'));
                  set(el);
                  doc.body.appendChild(el);
                  return el;
                };
                mk('object', prefix + '-object', (el) => {
                  el.type = 'image/png';
                  el.data = '/icon.png?case=' + prefix + '-object';
                });
                mk('embed', prefix + '-embed', (el) => {
                  el.src = '/icon.png?case=' + prefix + '-embed';
                });
                const ping = mk('a', prefix + '-ping', (el) => {
                  el.href = '/p2';
                  el.ping = '/ping-target?case=' + prefix + '-ping';
                  el.textContent = 'ping';
                });
                await wait(2000);
                return { ev, pingId: ping.id };
              };
              const f2 = document.createElement('iframe');
              f2.id = 'sd51-dyn';
              f2.srcdoc = '<!doctype html><body>dyn</body>';
              document.body.appendChild(f2);
              await new Promise((r) => { f2.onload = r; setTimeout(r, 4000); });
              await wait(500);
              out.srcdocDynamic = await dynamic(f2, 'sd51dyn');
              const d2 = f2.contentDocument;
              const failEv = [];
              for (const [tag, id, set] of [
                ['object', 'sd51-object-404', (el) => {
                  el.type = 'image/png';
                  el.data = '/nope-404.png?case=sd51-object-404';
                }],
                ['embed', 'sd51-embed-404', (el) => {
                  el.src = '/nope-404.png?case=sd51-embed-404';
                }],
              ]) {
                const el = d2.createElement(tag);
                el.id = id;
                el.addEventListener('load', () => failEv.push(id + ':load'));
                el.addEventListener('error', () => failEv.push(id + ':error'));
                set(el);
                d2.body.appendChild(el);
              }
              await wait(2000);
              out.failed = failEv;
              const fa = document.createElement('iframe');
              fa.id = 'about51-dyn';
              document.body.appendChild(fa);
              await wait(800);
              out.aboutDynamic = await dynamic(fa, 'about51dyn');
              return out;
            };
          `;
          document.body.appendChild(s);
          return window.__srcdoc51(base);
        }, fixtureBase);
        assert.deepEqual(srcdocProbe.markup.errors, [],
          'no srcdoc markup element load errors');
        assert.equal(srcdocProbe.markup.imgNatural, 1,
          'srcdoc markup img loads');
        assert.equal(srcdocProbe.markup.videoReady, 4,
          'srcdoc markup video loads');
        for (const [label, value] of [
          ['object', srcdocProbe.markup.objectData],
          ['embed', srcdocProbe.markup.embedSrc],
        ]) {
          assert.ok(value.startsWith('blob:http'),
            `srcdoc ${label} stands on an app-origin blob: ${value}`);
        }
        assert.equal(srcdocProbe.markup.baseURI, 'about:srcdoc');
        assert.deepEqual(srcdocProbe.relative, {
          eventSource: "TypeError: Failed to construct 'URL': Invalid URL",
          webSocket: "TypeError: Failed to construct 'URL': Invalid URL",
          cache: "TypeError: Failed to construct 'URL': Invalid URL",
        }, 'relative EventSource/WebSocket/Cache in srcdoc throw');
        assert.equal(srcdocProbe.sseAbsolute, 'first',
          'absolute EventSource in srcdoc works');
        assert.equal(srcdocProbe.fetchStatus, 200,
          'srcdoc fetch reaches the site');
        assert.deepEqual([...srcdocProbe.srcdocDynamic.ev].sort(),
          ['sd51dyn-embed:load', 'sd51dyn-object:load'],
          'dynamic object/embed load in srcdoc');
        assert.deepEqual([...srcdocProbe.aboutDynamic.ev].sort(),
          ['about51dyn-embed:load', 'about51dyn-object:load'],
          'dynamic object/embed load in about:blank');
        assert.deepEqual([...srcdocProbe.failed].sort(),
          ['sd51-embed-404:error', 'sd51-object-404:error'],
          'a failed object/embed fetch is an error event only');

        // The real attributes, through CDP: the ping stands
        // taken off, the object/embed stand on the app-origin
        // blob, the failed pair stand with no address at all,
        // and no load or navigation attribute names the real
        // site in plain form.
        const cdp = await page.context().newCDPSession(page);
        const { root } = await cdp.send('DOM.getDocument',
          { depth: -1, pierce: true });
        const realAttrs = {};
        const walkDom = (node) => {
          if (!node) return;
          const attrs = node.attributes || [];
          const pairs = {};
          for (let i = 0; i < attrs.length; i += 2) {
            pairs[attrs[i]] = attrs[i + 1];
          }
          if (pairs.id && pairs.id.startsWith('sd51')) {
            realAttrs[pairs.id] = pairs;
          }
          for (const child of node.children || []) walkDom(child);
          if (node.contentDocument) walkDom(node.contentDocument);
          for (const shadow of node.shadowRoots || []) walkDom(shadow);
        };
        walkDom(root);
        assert.equal(realAttrs['sd51-ping'].ping, undefined,
          'the srcdoc ping attribute stands taken off');
        assert.ok(realAttrs['sd51-ping'].href.includes('/sj/'),
          'the srcdoc ping link href stands proxied');
        assert.ok(realAttrs['sd51-img'].src.includes('/sj/'),
          'the srcdoc img src stands proxied');
        assert.ok(realAttrs['sd51-object'].data.startsWith('blob:http'),
          'the srcdoc object data stands on the app-origin blob');
        assert.ok(realAttrs['sd51-embed'].src.startsWith('blob:http'),
          'the srcdoc embed src stands on the app-origin blob');
        assert.equal(realAttrs['sd51-object-404'].data, undefined,
          'the failed object stands with no data attribute');
        assert.equal(realAttrs['sd51-embed-404'].src, undefined,
          'the failed embed stands with no src attribute');

        // Trusted clicks on the ping links, in srcdoc and in
        // about:blank: each sends its ping through the proxy.
        for (const selector of ['#sd51-ping', '#about51dyn-ping']) {
          const before = pingCount();
          let clicked = false;
          for (const child of page.frames()) {
            const locator = child.locator(selector);
            if (await locator.count().catch(() => 0)) {
              await locator.click({ timeout: 5000 });
              clicked = true;
              break;
            }
          }
          assert.ok(clicked, `${selector} is there to click`);
          await pollUntil(pingCount, (n) => n > before,
            { timeoutMs: 10000, message: `${selector} ping is sent` });
        }
        for (const url of requestUrls) {
          assert.ok(!url.includes('localhost'),
            `no plain real host in a request URL: ${url}`);
        }
        assert.deepEqual(direct, [],
          'no connection went to the fixture server directly');
      });
    });
  });

  it('NEW-T52: held connections end with the document on frame removal, tab close and navigation', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T52', page, async () => {
        const originState = async () => {
          const j = await (await fetch(`${fixtureBase}/compat-state`)).json();
          return {
            wsOpen: j.wsOpen, sseOpen: j.sseOpen,
            streamOpen: j.streamOpen, closes: j.wsCloses,
          };
        };
        const waitOrigin = (pred, message) => pollUntil(
          originState, pred, { timeoutMs: 10000, message });
        const openHold = async () => {
          await loadFixturePath(page, fixtureBase, '/compat-hold');
          const frame = await activeFrame(page);
          await frame.waitForFunction(() => {
            const h = window.__hold || {};
            return h.ws === 'open' && h.worker === 'open' &&
              h.shared === 'open' && h.sse === 'open' &&
              h.stream === 'open' &&
              (h.wss === 'open' || h.wss === 'absent');
          }, null, { timeout: 15000, polling: 100 });
          return frame;
        };
        await fetch(`${fixtureBase}/compat-reset`);
        assert.deepEqual(await originState(),
          { wsOpen: 0, sseOpen: 0, streamOpen: 0, closes: [] },
          'no held connection stands at the origin before the page');

        // Removing the nested frame ends its socket alone; the
        // page, worker, shared-worker and WebSocketStream
        // sockets, the EventSource and the fetch stream stand.
        let frame = await openHold();
        const held = await originState();
        assert.equal(held.sseOpen, 1, 'the EventSource stands at the origin');
        assert.equal(held.streamOpen, 1, 'the fetch stream stands at the origin');
        await frame.evaluate(() => window.__removeFrame());
        const afterFrame = await waitOrigin(
          (s) => s.wsOpen === held.wsOpen - 1,
          'the nested frame socket closes when the frame is removed');
        assert.equal(afterFrame.sseOpen, 1,
          'the EventSource stands after the frame removal');
        assert.equal(afterFrame.streamOpen, 1,
          'the fetch stream stands after the frame removal');
        assert.deepEqual(afterFrame.closes.at(-1), { code: 1001, reason: '' },
          'the frame socket closes as going away (1001)');

        // A socket closed while still connecting never reports
        // open and reaches the origin with the asked code.
        await frame.evaluate(() => window.__earlyClose());
        await pollUntil(
          () => frame.evaluate(() => window.__early),
          (log) => log.includes('close:1000'),
          { timeoutMs: 10000, message: 'the early close reports close:1000' });
        const earlyLog = await frame.evaluate(() => window.__early);
        assert.ok(!earlyLog.includes('open'),
          `the early-closed socket never reported open (${earlyLog})`);
        const afterEarly = await waitOrigin(
          (s) => s.closes.some((c) => c.code === 1000 && c.reason === 'early'),
          'the origin receives the early close frame');
        assert.equal(afterEarly.wsOpen, held.wsOpen - 1,
          'the early close adds no standing socket');

        // Closing the tab ends everything the document held.
        await page.click('#new-tab-btn');
        const holdId = (await tabsInfo(page))[0].id;
        await page.evaluate((id) => window.Yoroxy.shell.tabs.close(id), holdId);
        const afterClose = await waitOrigin(
          (s) => s.wsOpen === 0 && s.sseOpen === 0 && s.streamOpen === 0,
          'every held connection ends when the tab closes');
        assert.ok(afterClose.closes.filter((c) => c.code === 1001).length >= 4,
          'page, worker, shared-worker and stream sockets close as 1001');

        // Navigating away ends everything the same way.
        frame = await openHold();
        await loadFixturePath(page, fixtureBase, '/p2');
        await waitOrigin(
          (s) => s.wsOpen === 0 && s.sseOpen === 0 && s.streamOpen === 0,
          'every held connection ends when the tab navigates away');
      });
    });
  });

  it('NEW-T53: URL reads in page script name the site, load attributes stand as written', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T53', page, async () => {
        await loadFixturePath(page, fixtureBase, '/heavy-probe?x=1#frag');
        const frame = await activeFrame(page);
        /* The reads run in a script element, rewritten as a
         * site's script is: an evaluate reads the raw proxied
         * location, which no page script sees. */
        await frame.evaluate(() => {
          const s = document.createElement('script');
          s.textContent = `
            window.__urlReads = () => {
              const mk = (tag, attrs) => {
                const el = document.createElement(tag);
                for (const [k, v] of Object.entries(attrs || {})) {
                  el.setAttribute(k, v);
                }
                return el;
              };
              const video = mk('video', { src: '/media.webm' });
              video.id = 'url-read-video';
              video.muted = true;
              const audio = mk('audio', { src: '/media.wav' });
              audio.id = 'url-read-audio';
              document.body.append(video, audio);
              const style = document.createElement('style');
              style.textContent = '@import url(/style.css);';
              document.head.appendChild(style);
              const sheetLink = mk('link',
                { rel: 'stylesheet', href: '/style.css' });
              sheetLink.id = 'url-read-sheet';
              document.head.appendChild(sheetLink);
              const a = mk('a', { href: '/p2?x=1#frag' });
              const img = mk('img', { src: '/icon.png' });
              const form = mk('form', { action: '/submit?y=2' });
              const button = mk('button', { formaction: '/go' });
              const input = mk('input',
                { type: 'submit', formaction: '/go2' });
              const base = mk('base', { href: '/sub/' });
              const link = mk('link', { rel: 'preload', as: 'image',
                imagesrcset: '/icon.png 1x' });
              return {
                href: location.href,
                toString: String(location),
                protocol: location.protocol,
                host: location.host,
                hostname: location.hostname,
                port: location.port,
                pathname: location.pathname,
                search: location.search,
                hash: location.hash,
                origin: location.origin,
                ancestorOrigins: [...location.ancestorOrigins],
                ancestorLength: location.ancestorOrigins.length,
                ancestorItem0: location.ancestorOrigins.item(0),
                ancestorContains:
                  location.ancestorOrigins.contains(location.origin),
                ancestorCtor:
                  location.ancestorOrigins.constructor.name,
                ancestorInstanceof:
                  location.ancestorOrigins instanceof DOMStringList,
                documentURL: document.URL,
                documentURI: document.documentURI,
                baseURI: document.baseURI,
                aHref: a.href, aAttr: a.getAttribute('href'),
                imgSrc: img.src, imgAttr: img.getAttribute('src'),
                formAction: form.action,
                formAttr: form.getAttribute('action'),
                buttonFormAction: button.formAction,
                inputFormAction: input.formAction,
                baseHref: base.href,
                imageSrcset: link.imageSrcset,
                videoAttr: video.getAttribute('src'),
                audioAttr: audio.getAttribute('src'),
              };
            };
            window.__urlReadsAfter = () => ({
              videoCurrentSrc:
                document.getElementById('url-read-video').currentSrc,
              audioCurrentSrc:
                document.getElementById('url-read-audio').currentSrc,
              sheetHref:
                document.getElementById('url-read-sheet').sheet.href,
              sheetRules: (() => {
                try {
                  return [...document.getElementById('url-read-sheet')
                    .sheet.cssRules].map((rule) => rule.cssText);
                } catch (err) { return 'THROW ' + err.name; }
              })(),
              importHref: [...document.styleSheets]
                .flatMap((sheet) => {
                  try { return [...sheet.cssRules]; }
                  catch { return []; }
                })
                .filter((rule) => rule.type === 3)
                .map((rule) => rule.href),
            });
            window.__urlReadsPush = () => {
              history.pushState({ n: 1 }, '',
                '/heavy-probe/pushed?z=9#ph');
              return { href: location.href, documentURL: document.URL };
            };
          `;
          document.body.appendChild(s);
        });
        const reads = await frame.evaluate(() => window.__urlReads());
        const host = new URL(fixtureBase).host;
        assert.deepEqual(reads, {
          href: fixtureBase + '/heavy-probe?x=1#frag',
          toString: fixtureBase + '/heavy-probe?x=1#frag',
          protocol: 'http:',
          host,
          hostname: '127.0.0.1',
          port: new URL(fixtureBase).port,
          pathname: '/heavy-probe',
          search: '?x=1',
          hash: '#frag',
          origin: fixtureBase,
          ancestorOrigins: [],
          ancestorLength: 0,
          ancestorItem0: null,
          ancestorContains: false,
          ancestorCtor: 'DOMStringList',
          ancestorInstanceof: true,
          documentURL: fixtureBase + '/heavy-probe?x=1#frag',
          documentURI: fixtureBase + '/heavy-probe?x=1#frag',
          baseURI: fixtureBase + '/heavy-probe?x=1#frag',
          aHref: fixtureBase + '/p2?x=1#frag',
          aAttr: '/p2?x=1#frag',
          imgSrc: fixtureBase + '/icon.png',
          imgAttr: '/icon.png',
          formAction: fixtureBase + '/submit?y=2',
          formAttr: '/submit?y=2',
          buttonFormAction: fixtureBase + '/go',
          inputFormAction: fixtureBase + '/go2',
          baseHref: fixtureBase + '/sub/',
          imageSrcset: '/icon.png 1x',
          videoAttr: '/media.webm',
          audioAttr: '/media.wav',
        });
        await pollUntil(
          () => frame.evaluate(() => window.__urlReadsAfter()),
          (after) => after.videoCurrentSrc ===
              fixtureBase + '/media.webm' &&
            after.audioCurrentSrc === fixtureBase + '/media.wav' &&
            after.sheetHref === fixtureBase + '/style.css' &&
            Array.isArray(after.sheetRules) &&
            after.importHref.length === 1 &&
            after.importHref[0] === fixtureBase + '/style.css',
          { timeoutMs: 15000,
            message: 'currentSrc and stylesheet hrefs name the site' });
        /* The linked sheet above answers an error status: it
         * stands empty and readable, and a rule inserts and
         * deletes through it, as a browser answers a failed
         * same-site sheet. */
        assert.deepEqual(await frame.evaluate(() => {
          const s = document.createElement('script');
          s.textContent = 'window.__failedSheet = () => {' +
            '  const sheet = document.getElementById("url-read-sheet")' +
            '    .sheet;' +
            '  const before = [...sheet.cssRules]' +
            '    .map((rule) => rule.cssText);' +
            '  const index = sheet.insertRule(' +
            '    "h1 { font-size: 99px; }");' +
            '  const after = [...sheet.cssRules]' +
            '    .map((rule) => rule.cssText);' +
            '  sheet.deleteRule(index);' +
            '  return { before, index, after,' +
            '    final: [...sheet.cssRules].length };' +
            '};';
          document.body.appendChild(s);
          return window.__failedSheet();
        }), {
          before: [],
          index: 0,
          after: ['h1 { font-size: 99px; }'],
          final: 0,
        });
        assert.deepEqual(
          await frame.evaluate(() => window.__urlReadsPush()), {
            href: fixtureBase + '/heavy-probe/pushed?z=9#ph',
            documentURL: fixtureBase + '/heavy-probe/pushed?z=9#ph',
          });
        /* document.currentScript names the site for an external
         * script, stands empty for an inline one and names the
         * blob address for a blob script; an about:blank and a
         * srcdoc child answer the embedder origin as their
         * ancestorOrigins, a DOMStringList in shape, and a blob
         * worker either starts reports its location on the
         * embedder origin. */
        await frame.evaluate(() => {
          const s = document.createElement('script');
          s.textContent = [
            'window.__currentScriptReads = async () => {',
            '  const out = {};',
            '  await new Promise((resolve) => {',
            '    const el = document.createElement("script");',
            '    el.src = "/probe-script.js?cs=1";',
            '    el.onload = resolve; el.onerror = resolve;',
            '    document.body.appendChild(el);',
            '  });',
            '  out.external = window.__kwCurrentScript || null;',
            '  const inline = document.createElement("script");',
            '  inline.textContent = "window.__csInline = {" +',
            '    " src: document.currentScript.src," +',
            '    " attr: document.currentScript.getAttribute(\\"src\\") };";',
            '  document.body.appendChild(inline);',
            '  out.inline = window.__csInline || null;',
            '  const blobUrl = URL.createObjectURL(new Blob(',
            '    ["window.__csBlob = { src: document.currentScript.src }"],',
            '    { type: "text/javascript" }));',
            '  await new Promise((resolve) => {',
            '    const el = document.createElement("script");',
            '    el.src = blobUrl;',
            '    el.onload = resolve; el.onerror = resolve;',
            '    document.body.appendChild(el);',
            '  });',
            '  out.blob = window.__csBlob || null;',
            '  out.blobUrl = blobUrl;',
            '  return out;',
            '};',
            'window.__aboutChildReads = async () => {',
            '  const reports = {}; const waiters = {};',
            '  window.addEventListener("message", (e) => {',
            '    if (e.data && e.data.__urlChild) {',
            '      reports[e.data.__urlChild] = e.data;',
            '      if (waiters[e.data.__urlChild])',
            '        waiters[e.data.__urlChild](e.data);',
            '    }',
            '  });',
            '  const waitReport = (id) => reports[id]',
            '    ? Promise.resolve(reports[id])',
            '    : Promise.race([',
            '        new Promise((r) => { waiters[id] = r; }),',
            '        new Promise((r) => setTimeout(() => r(null), 10000))]);',
            '  const childCode = (id) => "(async () => {" +',
            '    " const r = { __urlChild: " + JSON.stringify(id) + " };" +',
            '    " r.ancestorOrigins = [...location.ancestorOrigins];" +',
            '    " r.ancestorCtor =" +',
            '    "   location.ancestorOrigins.constructor.name;" +',
            '    " r.ancestorInstanceof =" +',
            '    "   location.ancestorOrigins instanceof DOMStringList;" +',
            '    " const url = URL.createObjectURL(new Blob([" +',
            '    "   \\"postMessage({ href: location.href,\\" +" +',
            '    "   \\" origin: location.origin,\\" +" +',
            '    "   \\" pathname: location.pathname,\\" +" +',
            '    "   \\" protocol: location.protocol })\\"]," +',
            '    "   { type: \\"text/javascript\\" }));" +',
            '    " r.blobUrl = url;" +',
            '    " r.blobWorker = await new Promise((resolve) => {" +',
            '    "   let w;" +',
            '    "   try { w = new Worker(url); }" +',
            '    "   catch (e) { resolve(\\"THROW \\" + e.name); return; }" +',
            '    "   const t = setTimeout(() => resolve(\\"timeout\\"), 8000);" +',
            '    "   w.onmessage = (e) => { clearTimeout(t);" +',
            '    "     resolve(e.data); };" +',
            '    "   w.onerror = () => { clearTimeout(t);" +',
            '    "     resolve(\\"error\\"); };" +',
            '    " });" +',
            '    " parent.postMessage(r, \\"*\\");" +',
            '    "})();";',
            '  const srcdoc = document.createElement("iframe");',
            '  srcdoc.srcdoc = "<script>" + childCode("srcdoc") +',
            '    "<\\/script>";',
            '  document.body.appendChild(srcdoc);',
            '  const srcdocReport = await waitReport("srcdoc");',
            '  const about = document.createElement("iframe");',
            '  document.body.appendChild(about);',
            '  await new Promise((r) => setTimeout(r, 400));',
            '  const el = about.contentDocument.createElement("script");',
            '  el.textContent = childCode("about");',
            '  about.contentDocument.body.appendChild(el);',
            '  const aboutReport = await waitReport("about");',
            '  return { srcdoc: srcdocReport, about: aboutReport };',
            '};',
          ].join('\n');
          document.body.appendChild(s);
        });
        const currentScript = await frame.evaluate(
          () => window.__currentScriptReads());
        assert.deepEqual(currentScript.external, {
          src: fixtureBase + '/probe-script.js?cs=1',
          attr: '/probe-script.js?cs=1',
        });
        assert.deepEqual(currentScript.inline, { src: '', attr: null });
        assert.equal(currentScript.blob.src, currentScript.blobUrl);
        assert.ok(currentScript.blobUrl.startsWith(
          'blob:' + fixtureBase + '/'),
        'a blob script address names the site');
        const aboutChildren = await frame.evaluate(
          () => window.__aboutChildReads());
        for (const report of [aboutChildren.srcdoc, aboutChildren.about]) {
          assert.ok(report, 'the about: child reports');
          assert.deepEqual(report.ancestorOrigins, [fixtureBase]);
          assert.equal(report.ancestorCtor, 'DOMStringList');
          assert.equal(report.ancestorInstanceof, true);
          assert.ok(report.blobUrl.startsWith(
            'blob:' + fixtureBase + '/'),
          'a blob address an about: child creates names the embedder');
          assert.deepEqual(report.blobWorker, {
            href: report.blobUrl,
            origin: fixtureBase,
            pathname: report.blobUrl.slice('blob:'.length),
            protocol: 'blob:',
          });
        }
        /* A cross-origin nested frame's ancestorOrigins names
         * the embedding site. */
        const crossBase = fixtureBase.replace('127.0.0.1', 'localhost');
        await frame.evaluate((src) => {
          const iframe = document.createElement('iframe');
          iframe.id = 'url-read-frame';
          iframe.src = src;
          document.body.appendChild(iframe);
        }, crossBase + '/heavy-probe');
        const child = await pollUntil(
          async () => {
            for (const f of frame.childFrames()) {
              const href = await f.evaluate(
                () => window.__loc && window.__loc.href)
                .catch(() => null);
              if (href === crossBase + '/heavy-probe') return f;
            }
            return null;
          },
          (f) => !!f,
          { timeoutMs: 15000, message: 'the nested frame stands' });
        await child.evaluate((parentOrigin) => {
          window.__expectedParentOrigin = parentOrigin;
          const s = document.createElement('script');
          s.textContent = 'window.__ancestorOrigins = () => ({' +
            'list: [...location.ancestorOrigins],' +
            'length: location.ancestorOrigins.length,' +
            'item0: location.ancestorOrigins.item(0),' +
            'ctor: location.ancestorOrigins.constructor.name,' +
            'instanceofList:' +
            '  location.ancestorOrigins instanceof DOMStringList,' +
            'containsParent: location.ancestorOrigins' +
            '.contains(window.__expectedParentOrigin)});';
          document.body.appendChild(s);
        }, fixtureBase);
        assert.deepEqual(
          await child.evaluate(() => window.__ancestorOrigins()), {
            list: [fixtureBase],
            length: 1,
            item0: fixtureBase,
            ctor: 'DOMStringList',
            instanceofList: true,
            containsParent: true,
          });
      });
    });
  });
});
