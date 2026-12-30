/*
 * Wrapped-constructor identity, the file system pickers, and
 * speech synthesis on the autoplay gate:
 *
 *   CID-T1 every wrapped constructor's instance answers that
 *          constructor as instance.constructor (never a native
 *          identity constructing past the wrap), instanceof and
 *          subclassing stand, the native brand checks pass, and
 *          routes through instance.constructor reach no fixture
 *          address directly - a MediaMetadata prototype artwork
 *          setter included.
 *   CID-T2 the file system pickers ask the shell first, naming
 *          the site; a Block is the picker being cancelled, and
 *          an Allow reaches the native picker.
 *   CID-T3 speechSynthesis.speak before interaction is held
 *          (pending, not speaking) and flushed by the first
 *          trusted gesture.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { decideChecked, waitForPrompt } from '../../support/permission-dialog.mjs';
import { assertNoDirect, watchDirect } from '../../support/proxy-behaviour.mjs';
import { activeFrame, loadFixturePath, withShellTest } from '../../support/shell.mjs';

describe('security: constructor identity', () => {
  it('CID-T1: instance.constructor is the wrapped global for every wrapped constructor, with no direct route out', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('CID-T1', page, async () => {
        const direct = watchDirect(page, fixtureBase);
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async (fixture) => {
          const r = {};
          const chk = (name, make, brand) => {
            if (typeof window[name] !== 'function') {
              r[name] = 'absent';
              return;
            }
            try {
              const inst = make();
              r[name] = {
                ctorIsGlobal: inst.constructor === window[name],
                instanceofGlobal: inst instanceof window[name],
                brand: brand ? brand(inst) : true,
              };
            } catch (e) {
              r[name] = 'ERR ' + e.name + ' ' + e.message;
            }
          };
          chk('WebSocket', () => {
            const w = new WebSocket('wss://example.invalid/');
            setTimeout(() => { try { w.close(); } catch { /* closed */ } }, 50);
            return w;
          }, (w) => w.readyState === 0 || w.readyState === 3);
          chk('XMLHttpRequest', () => new XMLHttpRequest(),
            (x) => x.readyState === 0);
          chk('Request', () => new Request(location.href),
            (q) => q.method === 'GET');
          chk('BroadcastChannel', () => new BroadcastChannel('cid-x'),
            (c) => { c.postMessage('hi'); c.close(); return c.name === 'cid-x'; });
          chk('FontFace', () => new FontFace('cid', 'url(/x.woff2)'),
            (f) => f.family === 'cid');
          chk('Worker', () => {
            const w = new Worker(URL.createObjectURL(new Blob(['1'])));
            setTimeout(() => w.terminate(), 50);
            return w;
          }, (w) => typeof w.postMessage === 'function');
          chk('SharedWorker',
            () => new SharedWorker(URL.createObjectURL(new Blob(['1']))),
            (w) => !!w.port);
          chk('KeyframeEffect',
            () => new KeyframeEffect(document.body, [{ opacity: 0 }], 100),
            (k) => k.getKeyframes().length === 1);
          chk('MediaMetadata', () => new MediaMetadata({ title: 't' }),
            (m) => m.title === 't');
          chk('AudioContext', () => new AudioContext(),
            (c) => c.state === 'suspended' && !!c.createGain());
          chk('PaymentRequest', () => new PaymentRequest(
            [{ supportedMethods: 'basic-card' }],
            { total: { label: 't', amount: { currency: 'USD', value: '1' } } }),
            (p) => typeof p.show === 'function');
          chk('ReportingObserver', () => new ReportingObserver(() => {}),
            (o) => { o.observe(); o.disconnect(); return Array.isArray(o.takeRecords()); });
          chk('CSSUnparsedValue', () => new CSSUnparsedValue(['red']),
            (v) => v.length === 1 && String(v) === 'red');
          chk('EventSource', () => {
            const e = new EventSource('/nope');
            setTimeout(() => e.close(), 50);
            return e;
          });
          chk('WebSocketStream', () => {
            const s = new WebSocketStream('wss://example.invalid/');
            if (s.opened) s.opened.catch(() => {});
            if (s.closed) s.closed.catch(() => {});
            return s;
          });
          r.Function = {
            ctorIsGlobal: (function () {}).constructor === Function,
            brand: new Function('return 41')() === 41,
          };
          // Subclassing: the subclass stands as constructor, and
          // its prototype chain answers the wrapped global.
          class MyBC extends BroadcastChannel {}
          const bc = new MyBC('cid-sub');
          r.subBC = {
            ctorIsSub: bc.constructor === MyBC,
            instanceofSub: bc instanceof MyBC,
            instanceofGlobal: bc instanceof BroadcastChannel,
            chainCtorIsGlobal:
              Object.getPrototypeOf(MyBC.prototype).constructor ===
                BroadcastChannel,
          };
          bc.close();
          class MyKF extends KeyframeEffect {}
          const kf = new MyKF(document.body, [{ opacity: 0 }], 100);
          r.subKF = {
            ctorIsSub: kf.constructor === MyKF,
            instanceofSub: kf instanceof MyKF,
            chainCtorIsGlobal:
              Object.getPrototypeOf(MyKF.prototype).constructor ===
                KeyframeEffect,
            chainIsAnimationEffect:
              Object.getPrototypeOf(KeyframeEffect) === AnimationEffect,
          };
          // Routes through instance.constructor stay proxied.
          const req = new Request(location.href);
          await fetch(new req.constructor(fixture + '/cid-fetch'))
            .then((res) => res.text()).catch(() => {});
          const xhr = new XMLHttpRequest();
          await new Promise((resolve) => {
            const x = new xhr.constructor();
            x.open('GET', fixture + '/cid-xhr');
            x.onload = x.onerror = () => resolve();
            x.send();
          });
          const meta = new MediaMetadata({ title: 't' });
          const artworkDesc = Object.getOwnPropertyDescriptor(
            MediaMetadata.prototype, 'artwork');
          artworkDesc.set.call(meta, [{ src: fixture + '/cid-artwork.png' }]);
          r.metaArtwork = meta.artwork.map((entry) => entry.src);
          const effect = new KeyframeEffect(document.body, [{
            backgroundImage: 'url(' + fixture + '/cid-bg.png)',
          }], 100);
          document.body.animate(effect);
          return r;
        }, fixtureBase);
        for (const [name, value] of Object.entries(out)) {
          if (value === 'absent') continue;
          assert.equal(typeof value, 'object', `${name}: ${value}`);
          for (const [key, flag] of Object.entries(value)) {
            if (name === 'metaArtwork') continue;
            assert.equal(flag, true, `${name}.${key}`);
          }
        }
        assert.deepEqual(out.metaArtwork,
          [fixtureBase + '/cid-artwork.png'],
          'the prototype artwork setter routes to the shadow list');
        await assertNoDirect(direct, 600,
          'no constructor route reaches the fixture directly');
      });
    });
  });

  it('CID-T2: the file system pickers ask the shell first', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('CID-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const arm = (call) => frame.evaluate((source) => {
          window.__pickerResult = 'pending';
          const b = document.createElement('button');
          b.id = 'cid-picker';
          b.textContent = 'pick';
          b.onclick = () => {
            eval(source).then(
              () => { window.__pickerResult = 'resolved'; },
              (e) => { window.__pickerResult = 'rejected:' + e.name; });
          };
          document.body.appendChild(b);
        }, call);
        const result = () => frame.evaluate(() => window.__pickerResult);
        const waitResult = () => frame.waitForFunction(
          () => window.__pickerResult !== 'pending', null,
          { timeout: 15000, polling: 100 });

        await arm('window.showOpenFilePicker()');
        await frame.click('#cid-picker');
        const title = await waitForPrompt(page);
        assert.match(title, /file picker/,
          `the prompt names the file picker: ${title}`);
        assert.ok(title.includes(new URL(fixtureBase).host),
          `the prompt names the site: ${title}`);
        await decideChecked(page, 'block');
        await waitResult();
        assert.equal(await result(), 'rejected:AbortError',
          'a Block reads as the picker being cancelled');
        await frame.evaluate(() =>
          document.getElementById('cid-picker')?.remove());

        // A different form (readwrite) asks again; an Allow
        // reaches the native picker, which the test browser
        // intercepts (AbortError) or, if the click's activation
        // has expired, refuses (SecurityError). Either proves
        // the native call ran only after the Allow.
        await arm("window.showDirectoryPicker({ mode: 'readwrite' })");
        await frame.click('#cid-picker');
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        await waitResult();
        assert.match(await result(),
          /^rejected:(AbortError|SecurityError)$/,
          'an Allow reaches the native picker');
      });
    });
  });

  it('CID-T3: speech before interaction is held, then flushed by a gesture', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('CID-T3', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const held = await frame.evaluate(() => {
          if (typeof speechSynthesis === 'undefined') return 'absent';
          window.__speechEvents = [];
          const u = new SpeechSynthesisUtterance('hello cid');
          u.onstart = () => window.__speechEvents.push('start');
          u.onend = () => window.__speechEvents.push('end');
          u.onerror = (e) => window.__speechEvents.push('error:' + e.error);
          speechSynthesis.speak(u);
          const b = document.createElement('button');
          b.id = 'cid-gesture';
          b.textContent = 'gesture';
          document.body.appendChild(b);
          return {
            speaking: speechSynthesis.speaking,
            pending: speechSynthesis.pending,
          };
        });
        if (held === 'absent') return;
        assert.deepEqual(held, { speaking: false, pending: true },
          'the utterance stands held before interaction');
        await frame.click('#cid-gesture');
        await frame.waitForFunction(
          () => speechSynthesis.speaking ||
            window.__speechEvents.length > 0,
          null, { timeout: 15000, polling: 100 });
        await frame.evaluate(() => speechSynthesis.cancel());
      });
    });
  });
});
