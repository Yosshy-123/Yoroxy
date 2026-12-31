/*
 * The postMessage envelope is not page input: a page handing a
 * facade or a shell handle an envelope-shaped object naming an
 * origin of its choosing must not have that origin answered as
 * event.origin, nor its inner data unwrapped as if the vendor
 * had enveloped it. The envelope opens only where its one-time
 * source token stands registered, and the origin answered is
 * the registered sender's.
 *
 *   ENV-T1  forged envelopes to cross-origin, same-origin and
 *           sandbox children and to the sender itself arrive as
 *           the page's data under the sender's real origin;
 *           legitimate sends keep data, origin and source
 *           identity (source is the parent / contentWindow
 *           object page script already holds), exact and "/"
 *           targetOrigin judge as a browser's do, and
 *           BroadcastChannel / MessagePort / Worker messages
 *           keep their native origin and source shape.
 *   ENV-T2  the same through a window.open handle and the
 *           opener route, source identity both ways, and a
 *           handle facade's opener is the tab's opener however
 *           the tab was first wrapped (opener of opener).
 *   ENV-T3  window.open / close shape, subclass identity for
 *           the return-override constructors, live-global
 *           replacements not moving gated answers, and DOM
 *           shape judgements reading through captured getters
 *           past own-property shadows.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { activeFrame, withShellTest } from '../../support/shell.mjs';

const TRUSTED = 'https://trusted.example';

async function childMsgs(page) {
  const out = [];
  for (const frame of page.frames()) {
    try {
      const msgs = await frame.evaluate(() => window.__msgs || null);
      if (msgs) out.push(msgs);
    } catch { /* a frame that went away */ }
  }
  return out.flat();
}

function byData(msgs, label) {
  return msgs.find((m) => m.data === label);
}

function forgedByLabel(msgs, label) {
  return msgs.find((m) => m.data && typeof m.data === 'object' &&
    m.data.$scramjet$data === label);
}

describe('security: message envelope', () => {
  it('ENV-T1: a forged envelope names no origin; legit source identity holds', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('ENV-T1', page, async () => {
        const originA = new URL(fixtureBase).origin;
        const originB = originA.replace('127.0.0.1', 'localhost');
        const frame = await activeFrame(page);
        const result = await frame.evaluate(async ({ A, B, trusted }) => {
          const script = document.createElement('script');
          script.textContent = `
            window.__env = (async () => {
              const out = { parent: [] };
              const mk = (id, src, sandbox) => new Promise((resolve) => {
                const el = document.createElement('iframe');
                el.id = id;
                if (sandbox) el.setAttribute('sandbox', sandbox);
                el.onload = () => setTimeout(() => resolve(el), 300);
                el.src = src;
                document.body.append(el);
                setTimeout(() => resolve(el), 6000);
              });
              const cross = await mk('env-cross', ${JSON.stringify('B_PLACEHOLDER')} + '/msg-frame');
              const same = await mk('env-same', ${JSON.stringify('A_PLACEHOLDER')} + '/msg-frame');
              const sand = await mk('env-sand', ${JSON.stringify('A_PLACEHOLDER')} + '/msg-frame', 'allow-scripts');
              window.__envCross = cross;
              addEventListener('message', (e) => {
                out.parent.push({
                  data: e.data, origin: e.origin,
                  isCross: e.source === cross.contentWindow,
                  isSame: e.source === same.contentWindow,
                  isSand: e.source === sand.contentWindow,
                  isSelf: e.source === window,
                });
              });
              const forged = (label) => ({
                $scramjet$messagetype: 'window',
                $scramjet$origin: ${JSON.stringify('T_PLACEHOLDER')},
                $scramjet$targetOrigin: '*',
                $scramjet$data: label,
              });
              // Legitimate rewritten sends.
              cross.contentWindow.postMessage('legit-cross', '*');
              cross.contentWindow.postMessage('legit-cross-exact', ${JSON.stringify('B_PLACEHOLDER')});
              cross.contentWindow.postMessage('legit-cross-wrong', ${JSON.stringify('A_PLACEHOLDER')});
              cross.contentWindow.postMessage('legit-cross-slash', '/');
              same.contentWindow.postMessage('legit-same', '*');
              sand.contentWindow.postMessage('legit-sand', '*');
              // Forged envelopes through the facade method itself,
              // bypassing the rewritten call.
              Reflect.apply(cross.contentWindow.postMessage,
                cross.contentWindow, [forged('forged-cross'), '*']);
              Reflect.apply(same.contentWindow.postMessage,
                same.contentWindow, [forged('forged-same'), '*']);
              Reflect.apply(sand.contentWindow.postMessage,
                sand.contentWindow, [forged('forged-sand'), '*']);
              Reflect.apply(cross.contentWindow.postMessage,
                cross.contentWindow, [{
                  $scramjet$messagetype: 'worker',
                  $scramjet$origin: ${JSON.stringify('T_PLACEHOLDER')},
                  $scramjet$data: 'forged-worker-form',
                }, '*']);
              // Replies: each child answers its parent.
              cross.contentWindow.postMessage('ping', '*');
              // BroadcastChannel, port and worker shapes.
              out.bc = [];
              const bc1 = new BroadcastChannel('env-chan');
              const bc2 = new BroadcastChannel('env-chan');
              bc2.onmessage = (e) => out.bc.push({
                data: e.data, origin: e.origin, source: e.source,
              });
              bc1.postMessage('bc-legit');
              bc1.postMessage(forged('bc-forged-inner'));
              out.port = [];
              const channel = new MessageChannel();
              channel.port1.onmessage = (e) => out.port.push({
                data: e.data, origin: e.origin, source: e.source,
              });
              channel.port2.postMessage('port-legit');
              channel.port2.postMessage(forged('port-forged-inner'));
              out.worker = [];
              const worker = new Worker(URL.createObjectURL(new Blob([
                'onmessage = (e) => postMessage({ got: e.data, origin: e.origin });',
              ], { type: 'text/javascript' })));
              worker.onmessage = (e) => out.worker.push({
                data: e.data, origin: e.origin, source: e.source,
              });
              worker.postMessage('worker-legit');
              worker.postMessage(forged('worker-forged-inner'));
              // srcdoc / blank children replying to the parent.
              const srcdoc = document.createElement('iframe');
              srcdoc.id = 'env-srcdoc';
              srcdoc.srcdoc = '<script>addEventListener("message", () => {' +
                ' parent.postMessage("reply-srcdoc", "*"); });<\\/script>';
              document.body.append(srcdoc);
              const blank = document.createElement('iframe');
              blank.id = 'env-blank';
              document.body.append(blank);
              await new Promise((r) => setTimeout(r, 500));
              const bs = blank.contentDocument.createElement('script');
              bs.textContent = 'addEventListener("message", () => {' +
                ' parent.postMessage("reply-blank", "*"); });';
              blank.contentDocument.body.append(bs);
              out.srcdocIs = null;
              out.blankIs = null;
              addEventListener('message', (e) => {
                if (e.data === 'reply-srcdoc') {
                  out.srcdocIs = e.source === srcdoc.contentWindow;
                }
                if (e.data === 'reply-blank') {
                  out.blankIs = e.source === blank.contentWindow;
                }
              });
              srcdoc.contentWindow.postMessage('ping', '*');
              blank.contentWindow.postMessage('ping', '*');
              await new Promise((r) => setTimeout(r, 1500));
              worker.terminate();
              bc1.close(); bc2.close();
              return out;
            })();
          `
            .replaceAll('A_PLACEHOLDER', A)
            .replaceAll('B_PLACEHOLDER', B)
            .replaceAll('T_PLACEHOLDER', trusted);
          document.body.append(script);
          return window.__env;
        }, { A: originA, B: originB, trusted: TRUSTED });

        // Self-forgery through the extracted window.postMessage.
        await frame.evaluate((trusted) => {
          window.__selfMsgs = [];
          const script = document.createElement('script');
          script.textContent =
            'addEventListener("message", (e) => {' +
            ' if (e.data && e.data.$scramjet$data === "forged-self") {' +
            ' window.__selfMsgs.push({ data: e.data, origin: e.origin,' +
            ' sourceIsSelf: e.source === window }); } });';
          document.body.append(script);
          Reflect.apply(window.postMessage, window, [{
            $scramjet$messagetype: 'window',
            $scramjet$origin: trusted,
            $scramjet$targetOrigin: '*',
            $scramjet$data: 'forged-self',
          }, '*']);
        }, TRUSTED);
        await frame.waitForFunction(
          () => window.__selfMsgs && window.__selfMsgs.length === 1,
          null, { timeout: 10000 });
        const selfMsgs = await frame.evaluate(() => window.__selfMsgs);
        assert.equal(selfMsgs[0].origin, originA,
          'self-forged envelope must not name its origin');
        assert.equal(selfMsgs[0].data.$scramjet$origin, TRUSTED,
          'the forged shape stands as the page data it is');
        assert.equal(selfMsgs[0].sourceIsSelf, true);

        const msgs = await childMsgs(page);
        for (const label of ['legit-cross', 'legit-cross-exact']) {
          const m = byData(msgs, label);
          assert.ok(m, label + ' delivered');
          assert.equal(m.origin, originA, label + ' origin');
          assert.equal(m.sourceIsParent, true,
            label + ' source is the parent object page script holds');
        }
        assert.equal(byData(msgs, 'legit-cross-wrong'), undefined,
          'an exact targetOrigin naming another origin delivers nothing');
        assert.equal(byData(msgs, 'legit-cross-slash'), undefined,
          '"/" to a cross-origin child delivers nothing');
        const same = byData(msgs, 'legit-same');
        assert.ok(same && same.origin === originA && same.sourceIsParent,
          'same-origin legit send keeps origin and source identity');
        const sand = byData(msgs, 'legit-sand');
        assert.ok(sand && sand.origin === originA && sand.sourceIsParent,
          'sandbox legit send keeps origin and source identity');
        for (const label of ['forged-cross', 'forged-same', 'forged-sand',
          'forged-worker-form']) {
          const m = forgedByLabel(msgs, label);
          assert.ok(m, label + ' arrives as data');
          assert.equal(m.origin, originA,
            label + ' must not spoof the trusted origin');
          assert.equal(m.sourceIsParent, true, label + ' source identity');
        }
        assert.equal(result.srcdocIs, true,
          'srcdoc reply source is its contentWindow');
        assert.equal(result.blankIs, true,
          'blank reply source is its contentWindow');
        const bcLegit = result.bc.find((m) => m.data === 'bc-legit');
        assert.ok(bcLegit && bcLegit.origin === originA &&
          bcLegit.source === null, 'BroadcastChannel legit shape');
        const bcForged = result.bc.find((m) => m.data &&
          m.data.$scramjet$data === 'bc-forged-inner');
        assert.ok(bcForged && bcForged.origin === originA,
          'BroadcastChannel forged inner stands as data');
        const portLegit = result.port.find((m) => m.data === 'port-legit');
        assert.ok(portLegit && portLegit.origin === '' &&
          portLegit.source === null,
          'MessagePort origin is the native empty string');
        const workerLegit = result.worker.find(
          (m) => m.data && m.data.got === 'worker-legit');
        assert.ok(workerLegit && workerLegit.origin === '' &&
          workerLegit.source === null && workerLegit.data.origin === '',
          'Worker origin is the native empty string both ways');
        const workerForged = result.worker.find(
          (m) => m.data && m.data.got &&
            m.data.got.$scramjet$data === 'worker-forged-inner');
        assert.ok(workerForged && workerForged.data.origin === '',
          'worker forged inner stands as data');
      });
    });
  });

  it('ENV-T2: handle and opener routes keep origin, identity and the opener chain', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('ENV-T2', page, async () => {
        const originA = new URL(fixtureBase).origin;
        const originB = originA.replace('127.0.0.1', 'localhost');
        const frame = await activeFrame(page);
        await frame.evaluate(({ B, trusted }) => {
          const script = document.createElement('script');
          script.textContent = `
            window.name = 'envFirst';
            window.__parentMsgs = [];
            addEventListener('message', (e) => {
              window.__parentMsgs.push({
                data: e.data, origin: e.origin,
                isPopup: window.__popup && e.source === window.__popup,
              });
            });
            const button = document.createElement('button');
            button.id = 'env-open';
            button.textContent = 'open';
            button.onclick = () => {
              window.__popup = window.open(${JSON.stringify(B)} + '/msg-frame', 'envPopup');
              window.__openerIsSelf = window.__popup.opener === window;
              setTimeout(() => {
                window.__popup.postMessage('legit-handle', '*');
                Reflect.apply(window.__popup.postMessage, window.__popup, [{
                  $scramjet$messagetype: 'window',
                  $scramjet$origin: ${JSON.stringify(trusted)},
                  $scramjet$targetOrigin: '*',
                  $scramjet$data: 'forged-handle',
                }, '*']);
              }, 1200);
            };
            document.body.append(button);
          `;
          document.body.append(script);
        }, { B: originB, trusted: TRUSTED });
        await frame.click('#env-open');
        await frame.waitForFunction(
          () => window.__openerIsSelf === true, null, { timeout: 10000 });
        // The popup replies to its opener and opens a third tab.
        let popupFrame = null;
        for (let i = 0; i < 50 && !popupFrame; i++) {
          for (const candidate of page.frames()) {
            try {
              const name = await candidate.evaluate(() => window.name);
              if (name === 'envPopup') popupFrame = candidate;
            } catch { /* not ready */ }
          }
          if (!popupFrame) {
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        assert.ok(popupFrame, 'popup tab stands');
        await popupFrame.evaluate((A) => {
          const script = document.createElement('script');
          script.textContent = `
            window.__openerInfo = {
              openerName: window.opener && window.opener.name,
              openerOpener: window.opener && window.opener.opener,
            };
            window.opener.postMessage('from-popup', '*');
            const button = document.createElement('button');
            button.id = 'env-open-third';
            button.textContent = 'open third';
            button.onclick = () => {
              window.__third = window.open(${JSON.stringify(A)} + '/msg-frame', 'envThird');
            };
            document.body.append(button);
          `;
          document.body.append(script);
        }, originA);
        const openerInfo = await popupFrame.evaluate(
          () => window.__openerInfo);
        assert.equal(openerInfo.openerName, 'envFirst');
        assert.equal(openerInfo.openerOpener, null,
          'the first tab has no opener');
        await frame.waitForFunction(
          () => window.__parentMsgs.some((m) => m.data === 'from-popup'),
          null, { timeout: 10000 });
        const parentMsgs = await frame.evaluate(() => window.__parentMsgs);
        const fromPopup = parentMsgs.find((m) => m.data === 'from-popup');
        assert.equal(fromPopup.origin, originB,
          'opener delivery names the popup origin');
        assert.equal(fromPopup.isPopup, true,
          'reply source is the window.open handle itself');
        let msgs = await childMsgs(page);
        for (let i = 0; i < 50 && !forgedByLabel(msgs, 'forged-handle');
             i++) {
          await new Promise((r) => setTimeout(r, 200));
          msgs = await childMsgs(page);
        }
        const legit = byData(msgs, 'legit-handle');
        assert.ok(legit && legit.origin === originA,
          'handle legit send keeps the sender origin');
        const forged = forgedByLabel(msgs, 'forged-handle');
        assert.ok(forged, 'forged handle envelope arrives as data');
        assert.equal(forged.origin, originA,
          'forged handle envelope must not spoof the trusted origin');
        // Third tab: opener chain reaches the first tab.
        await popupFrame.click('#env-open-third');
        let thirdFrame = null;
        for (let i = 0; i < 50 && !thirdFrame; i++) {
          for (const candidate of page.frames()) {
            try {
              const name = await candidate.evaluate(() => window.name);
              if (name === 'envThird') thirdFrame = candidate;
            } catch { /* not ready */ }
          }
          if (!thirdFrame) {
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        assert.ok(thirdFrame, 'third tab stands');
        const chain = await thirdFrame.evaluate(() => {
          const script = document.createElement('script');
          script.textContent =
            'window.__chain = {' +
            ' openerName: window.opener && window.opener.name,' +
            ' openerOpenerName: window.opener && window.opener.opener &&' +
            '   window.opener.opener.name,' +
            ' openerOpenerOpener: window.opener && window.opener.opener &&' +
            '   window.opener.opener.opener };';
          document.body.append(script);
          return window.__chain;
        });
        assert.equal(chain.openerName, 'envPopup');
        assert.equal(chain.openerOpenerName, 'envFirst',
          'opener of opener is the first tab, not decided by first wrap');
        assert.equal(chain.openerOpenerOpener, null);
      });
    });
  });

  it('ENV-T3: constructor shape, subclass identity, live globals and DOM shape', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('ENV-T3', page, async () => {
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const script = document.createElement('script');
          script.textContent = `
            window.__lows = (async () => {
              const out = {};
              out.openShape = [window.open.length, window.open.name];
              out.closeShape = [window.close.length, window.close.name];
              try {
                class SubPR extends PaymentRequest {}
                const pr = new SubPR(
                  [{ supportedMethods: 'basic-card' }],
                  { total: { label: 't', amount: { currency: 'USD', value: '1' } } });
                out.pr = [pr instanceof SubPR, pr instanceof PaymentRequest,
                  Object.getPrototypeOf(pr) === SubPR.prototype];
              } catch (err) { out.pr = 'ERR ' + err.name; }
              try {
                class SubN extends Notification {}
                const n = new SubN('hello');
                out.notif = [n instanceof SubN, n instanceof Notification,
                  n.title];
                n.close();
              } catch (err) { out.notif = 'ERR ' + err.name; }
              try {
                class SubMM extends MediaMetadata {}
                const mm = new SubMM({ title: 't' });
                out.mm = [mm instanceof SubMM, mm instanceof MediaMetadata,
                  mm.title];
              } catch (err) { out.mm = 'ERR ' + err.name; }
              try {
                class SubAC extends AudioContext {}
                const ac = new SubAC();
                out.ac = [ac instanceof SubAC, ac instanceof AudioContext];
                await ac.close();
              } catch (err) { out.ac = 'ERR ' + err.name; }
              // A replaced live global must not move a gated answer.
              const idleBefore = await navigator.permissions.query(
                { name: 'idle-detection' }).then(
                (s) => s.state, (e) => 'ERR ' + e.name);
              window.IdleDetector = class {};
              const idleAfter = await navigator.permissions.query(
                { name: 'idle-detection' }).then(
                (s) => s.state, (e) => 'ERR ' + e.name);
              out.idle = [idleBefore, idleAfter];
              const NativeSpeech = window.SpeechSynthesis;
              window.SpeechSynthesis = class {};
              try {
                speechSynthesis.cancel();
                out.speech = 'ok';
              } catch (err) { out.speech = 'ERR ' + err.name; }
              window.SpeechSynthesis = NativeSpeech;
              // DOM shape shadows: a meta naming a CSP through
              // setAttribute is judged by its real shape.
              const meta = document.createElement('meta');
              Object.defineProperty(meta, 'localName', { value: 'div' });
              Object.defineProperty(meta, 'nodeType', { value: 3 });
              document.head.append(meta);
              meta.setAttribute('http-equiv', 'Content-Security-Policy');
              out.metaEquiv = meta.getAttribute('http-equiv');
              meta.remove();
              // An img shadowed as a div still has its src scrubbed
              // by the observer scan.
              const img = document.createElement('img');
              Object.defineProperty(img, 'localName', { value: 'div' });
              document.body.append(img);
              img.setAttribute('src', 'https://example.com/x.png');
              await new Promise((r) => setTimeout(r, 700));
              out.imgSrc = img.getAttribute('src');
              out.imgAttrNames = [...img.attributes].map((a) => a.name);
              img.remove();
              // Serialisation past shape shadows.
              const host = document.createElement('div');
              host.innerHTML = '<svg><a href="https://example.com/x">' +
                '<text>hi</text></a></svg>' +
                '<template><img src="https://example.com/i.png"></template>';
              document.body.append(host);
              const svg = host.querySelector('svg');
              Object.defineProperty(svg, 'localName', { value: 'div' });
              Object.defineProperty(svg, 'nodeType', { value: 3 });
              out.serialized = new XMLSerializer().serializeToString(svg);
              const tplImg = host.querySelector('template').content
                .querySelector('img');
              out.tplStash = [...tplImg.attributes]
                .some((a) => a.name === 'scramjet-attr-src');
              host.remove();
              return out;
            })();
          `;
          document.body.append(script);
          return window.__lows;
        });
        assert.deepEqual(out.openShape, [0, 'open']);
        assert.deepEqual(out.closeShape, [0, 'close']);
        assert.deepEqual(out.pr, [true, true, true],
          'PaymentRequest subclass identity');
        assert.deepEqual(out.notif, [true, true, 'hello'],
          'Notification subclass identity');
        assert.deepEqual(out.mm, [true, true, 't'],
          'MediaMetadata subclass identity');
        assert.deepEqual(out.ac, [true, true],
          'AudioContext subclass identity');
        assert.equal(out.idle[0], out.idle[1],
          'defining IdleDetector afterwards moves no answer');
        assert.equal(out.speech, 'ok',
          'replacing SpeechSynthesis moves no brand check');
        assert.equal(out.metaEquiv, null,
          'a shape-shadowed meta still loses its CSP http-equiv');
        assert.ok(out.imgAttrNames.includes('scramjet-attr-src'),
          'a shape-shadowed img still has its src scrubbed: ' +
            JSON.stringify(out.imgAttrNames));
        assert.match(out.serialized, /<svg/);
        assert.match(out.serialized, /https:\/\/example\.com\/x/);
        assert.equal(out.tplStash, true,
          'template img src stands rewritten with its stash');
        void fixtureBase;
      });
    });
  });
});
