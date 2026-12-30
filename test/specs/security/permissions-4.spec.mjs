/*
 * Site-permission prompt hardening, part 4 of 4 (the spec
 * is split across four files so each fits the runner's
 * per-file budget), beyond the basic prompt / Always
 * allow / Settings-removal flow in SEC-T7d:
 *
 *   PERM-T25 devicemotion / deviceorientation (and its
 *            absolute and compass-calibration forms) events
 *            are not delivered until the document's
 *            requestPermission for that feature is allowed,
 *            so a grant another site earned does not hand
 *            this site sensor readings through a listener
 *            alone; each feature's allowance stands alone.
 *   PERM-T26 hasStorageAccess / hasUnpartitionedCookieAccess
 *            answer true at the top and in a same-site embed,
 *            false in a cross-site embed until this document's
 *            storage-access request is allowed, and false in
 *            a sandbox-opaque embed.
 *   PERM-T27 navigator.managed and FileSystemObserver stand
 *            absent in a proxied page and worker, as in
 *            Firefox, so no site reads the enterprise managed
 *            configuration for the shared proxy origin or
 *            watches file-system changes unprompted.
 *   PERM-T28 deleting a site's data forgets its block
 *            cooldown: the feature prompts again instead of
 *            being refused without a prompt.
 *   PERM-T29 replacing window.Promise, or Promise.prototype.then,
 *            cannot forge the shell's permission decision: the
 *            native call waits for the prompt either way.
 *   PERM-T30 replacing Array.prototype.indexOf or filter cannot
 *            turn a Block into a grant.
 *   PERM-T31 replacing Function.prototype.apply cannot answer
 *            the shell's prompt itself, and replacing
 *            Function.prototype.call cannot drop the decision
 *            callback.
 *   PERM-T32 a sandboxed frame replacing Array.prototype.indexOf
 *            still opens no pop-up without allow-popups.
 *   PERM-T33 replacing window.URL cannot make a cross-origin
 *            child's document readable.
 *   PERM-T34 replacing String.prototype.replace and
 *            RegExp.prototype.test cannot leave a real address
 *            in an inserted image's load position.
  */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { assertStable } from '../../support/stable.mjs';
import {
  decideChecked,
  promptVisible,
  waitForPrompt,
  expectApi,
  FAKE_MEDIA,
  askMedia,
  waitPerm,
} from '../../support/permission-dialog.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../../support/shell.mjs';

/* Deletes one origin's site data from Settings, as NEW-T23
 * does, leaving the Settings tab in front. */
async function deleteSiteData(page, origin, tabCount) {
  await typeAddress(page, 'yoroxy://settings', { alt: true });
  await waitForTabCount(page, tabCount);
  await waitForActiveTab(page,
    (t) => t.url === 'yoroxy://settings' && t.loadState !== 'loading');
  const settings = await activeFrame(page);
  await settings.evaluate((o) => {
    location.hash = '#site=' + encodeURIComponent(o);
  }, origin);
  await settings.waitForSelector('[data-action="delete-site-data"]',
    { timeout: 10000 });
  await settings.click('[data-action="delete-site-data"]');
  await settings.waitForSelector('#confirm-dialog[open]');
  await settings.click('#confirm-dialog button[value="confirm"]');
  await settings.waitForFunction(() =>
    /Deleted/.test(document.getElementById('site-status').textContent),
    null, { timeout: 15000, polling: 100 });
}

describe('security: site permissions', () => {
  it('PERM-T25: motion and orientation events wait for their own allowance', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T25', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Neither feature has a Permissions-Policy name, so
        // the tab frame's delegation cannot stop these events
        // in a browser that does not gate them on it: a site
        // that only adds a listener would read sensor values
        // a grant for another site made available on the
        // shared proxy origin. The dispatch is synthetic - no
        // sensor stands behind it - and judges the same
        // listener order a browser-fired event meets: the
        // patch registered first, in the capture phase, so
        // neither a page listener nor an ondevicemotion
        // handler is reached before the allowance.
        const setup = await frame.evaluate(() => {
          window.__sensorHeard = [];
          for (const type of [
            'devicemotion', 'deviceorientation',
            'deviceorientationabsolute', 'compassneedscalibration',
            'yoroxy-probe',
          ]) {
            window.addEventListener(type, () => {
              window.__sensorHeard.push(type);
            });
          }
          window.ondevicemotion = () => {
            window.__sensorHeard.push('handler:devicemotion');
          };
          return {
            motionRequest: typeof DeviceMotionEvent !== 'undefined' &&
              typeof DeviceMotionEvent.requestPermission === 'function',
            orientationRequest:
              typeof DeviceOrientationEvent !== 'undefined' &&
              typeof DeviceOrientationEvent.requestPermission ===
                'function',
          };
        });
        const dispatch = () => frame.evaluate(() => {
          const before = window.__sensorHeard.length;
          for (const type of [
            'devicemotion', 'deviceorientation',
            'deviceorientationabsolute', 'compassneedscalibration',
            'yoroxy-probe',
          ]) {
            window.dispatchEvent(new Event(type));
          }
          return window.__sensorHeard.slice(before);
        });
        assert.deepEqual(await dispatch(), ['yoroxy-probe'],
          'no motion or orientation event is delivered before ' +
          'an allowance, and an ordinary event still stands');
        assert.equal(await promptVisible(page), false,
          'no prompt for a sensor event');

        const askSensor = async (ctor) => {
          await frame.evaluate((name) => {
            window.__perm = 'pending';
            window[name].requestPermission().then(
              (value) => { window.__perm = value; },
              (err) => { window.__perm = 'error:' + err.name; });
          }, ctor);
          await waitForPrompt(page);
          await decideChecked(page, 'allow');
          return waitPerm(frame);
        };
        if (expectApi('DeviceMotionEvent.requestPermission',
          setup.motionRequest, ['chromium'])) {
          // The native answer is the browser's own for the
          // proxy origin ('granted', 'denied' or 'prompt');
          // the shell
          // allowance is what lets this document's events
          // through, and it covers motion alone.
          const motion = await askSensor('DeviceMotionEvent');
          assert.ok(['granted', 'denied', 'prompt'].includes(motion),
            `motion request answers in the native form: ${motion}`);
          assert.deepEqual(await dispatch(),
            ['devicemotion', 'handler:devicemotion', 'yoroxy-probe'],
            'motion events pass after the motion allowance, ' +
            'orientation events still wait');
        }
        if (expectApi('DeviceOrientationEvent.requestPermission',
          setup.orientationRequest, ['chromium'])) {
          const orientation = await askSensor('DeviceOrientationEvent');
          assert.ok(
            ['granted', 'denied', 'prompt'].includes(orientation),
            'orientation request answers in the native form: ' +
            orientation);
          assert.deepEqual(await dispatch(), [
            'devicemotion', 'handler:devicemotion',
            'deviceorientation', 'deviceorientationabsolute',
            'compassneedscalibration', 'yoroxy-probe',
          ], 'orientation events pass after the orientation allowance');
        }
        if (!setup.motionRequest && !setup.orientationRequest) {
          // No request API to allow through (Firefox): the
          // events stay held back, as a listener-only site's
          // do where the API stands.
          assert.deepEqual(await dispatch(), ['yoroxy-probe'],
            'with no request API the events stay held back');
          assert.equal(await promptVisible(page), false,
            'no prompt without a request API');
        }
      });
    });
  });
  it('PERM-T26: storage access answers follow the embedding context', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T26', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        // The answers are read in the document they describe:
        // the top document, then one embed at a time, found
        // among the page's frames by its title. The
        // native answers would all read true, every document
        // standing on the one proxy origin.
        const accessOf = (target) => target.evaluate(async () => ({
          storage: typeof document.hasStorageAccess === 'function'
            ? await document.hasStorageAccess() : 'absent',
          unpartitioned:
            typeof document.hasUnpartitionedCookieAccess === 'function'
              ? await document.hasUnpartitionedCookieAccess()
              : 'absent',
        }));
        const top = await accessOf(frame);
        if (expectApi('document.hasStorageAccess',
          top.storage !== 'absent', ['chromium', 'firefox'])) {
          assert.equal(top.storage, true,
            'the top document has storage access');
        }
        if (expectApi('document.hasUnpartitionedCookieAccess',
          top.unpartitioned !== 'absent', ['chromium'])) {
          assert.equal(top.unpartitioned, true,
            'the top document has unpartitioned cookie access');
        }
        const embed = async (src, attrs, title) => {
          await frame.evaluate(({ url, attributes }) => {
            document.getElementById('access-embed')?.remove();
            const el = document.createElement('iframe');
            el.id = 'access-embed';
            for (const [name, value] of Object.entries(attributes)) {
              el.setAttribute(name, value);
            }
            el.src = url;
            document.body.append(el);
          }, { url: src, attributes: attrs || {} });
          const deadline = Date.now() + 15000;
          const seen = [];
          for (;;) {
            for (const candidate of page.frames()) {
              const found = await candidate.evaluate(
                () => document.title).catch(() => '');
              if (found && !seen.includes(found)) seen.push(found);
              if (found === title) return candidate;
            }
            assert.ok(Date.now() < deadline,
              `the embed of ${src} stands (titles: ${seen.join(', ')})`);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        };
        const sameSite = await embed(`${fixtureBase}/inner`, null, 'Inner');
        assert.deepEqual(await accessOf(sameSite), top,
          'a same-site embed answers as the top document does');

        const crossSite = await embed(`${crossOrigin}/p2`,
          { allow: 'storage-access' }, 'Page 2');
        const before = await accessOf(crossSite);
        if (before.storage !== 'absent') {
          assert.equal(before.storage, false,
            'a cross-site embed has no storage access before ' +
            'an allowance');
        }
        if (before.unpartitioned !== 'absent') {
          assert.equal(before.unpartitioned, false,
            'a cross-site embed has no unpartitioned cookie ' +
            'access before an allowance');
        }
        await crossSite.evaluate(() => {
          window.__perm = 'pending';
          document.requestStorageAccess().then(
            () => { window.__perm = 'resolved'; },
            (err) => { window.__perm = 'error:' + err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        // The native answer is the browser's own for the
        // proxy origin and may refuse for want of the
        // activation the prompt spent; the shell allowance
        // is what the answers follow.
        await waitPerm(crossSite);
        const after = await accessOf(crossSite);
        if (after.storage !== 'absent') {
          assert.equal(after.storage, true,
            'a cross-site embed has storage access after the ' +
            'allowance');
        }
        if (after.unpartitioned !== 'absent') {
          assert.equal(after.unpartitioned, true,
            'a cross-site embed has unpartitioned cookie access ' +
            'after the allowance');
        }

        const sandboxed = await embed(`${fixtureBase}/p3`,
          { sandbox: 'allow-scripts' }, 'Page 3');
        const opaque = await accessOf(sandboxed);
        if (opaque.storage !== 'absent') {
          assert.equal(opaque.storage, false,
            'a sandbox-opaque embed has no storage access');
        }
        if (opaque.unpartitioned !== 'absent') {
          assert.equal(opaque.unpartitioned, false,
            'a sandbox-opaque embed has no unpartitioned ' +
            'cookie access');
        }
      });
    });
  });
  it('PERM-T27: navigator.managed and FileSystemObserver stand absent', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T27', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Both stand live in a Chromium secure context (the
        // managed configuration object on Navigator.prototype,
        // the observer constructor on the global) and absent in
        // Firefox: a proxied page reads the Firefox form, so no
        // site reads an enterprise configuration set for the
        // shared proxy origin and none watches file-system
        // changes with no shell prompt naming it.
        const seen = await frame.evaluate(async () => {
          const body = [
            'const out = {',
            '  managed: typeof navigator.managed,',
            '  observer: typeof FileSystemObserver,',
            '};',
            'send(out);',
          ].join('\n');
          const runDedicated = (opts) => new Promise((resolve) => {
            const script = 'function send(out) { postMessage(out); }\n' +
              body;
            const w = new Worker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })), opts);
            const timer = setTimeout(
              () => resolve({ timeout: true }), 15000);
            w.onmessage = (e) => {
              clearTimeout(timer);
              w.terminate();
              resolve(e.data);
            };
            w.onerror = (e) => {
              clearTimeout(timer);
              resolve({ fatal: e.message });
            };
          });
          const dedicated = await runDedicated();
          const shared = await new Promise((resolve) => {
            const script = 'onconnect = (event) => {' +
              '  const port = event.ports[0];' +
              '  const send = (out) => port.postMessage(out);' +
              body + '};';
            const w = new SharedWorker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })));
            const timer = setTimeout(
              () => resolve({ timeout: true }), 15000);
            w.port.onmessage = (e) => {
              clearTimeout(timer);
              resolve(e.data);
            };
            w.port.start();
          });
          return {
            page: {
              managed: typeof navigator.managed,
              observer: typeof FileSystemObserver,
            },
            dedicated,
            shared,
          };
        });
        for (const [kind, probe] of Object.entries(seen)) {
          assert.equal(probe.managed, 'undefined',
            `navigator.managed stands absent in the ${kind}: ` +
            JSON.stringify(probe));
          assert.equal(probe.observer, 'undefined',
            `FileSystemObserver stands absent in the ${kind}: ` +
            JSON.stringify(probe));
        }
        assert.equal(await promptVisible(page), false,
          'no prompt for either');
      });
    });
  });

  it('PERM-T28: deleting site data forgets the block cooldown', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T28', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        const query = () => frame.evaluate(() =>
          navigator.permissions.query({ name: 'camera' })
            .then((status) => status.state));
        assert.equal(await query(), 'denied',
          'the block cooldown reads as denied');
        await deleteSiteData(page, new URL(fixtureBase).origin, 2);
        assert.equal(await query(), 'prompt',
          'the cooldown is forgotten with the site data');
        // And asking again prompts, instead of the silent
        // refusal the cooldown gave.
        await page.evaluate(() => {
          const tabs = window.Yoroxy.shell.tabs;
          const web = tabs.getTabs().find((t) => t.kind === 'web');
          tabs.activate(web.id);
        });
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
      });
    });
  });

  it('PERM-T29: a replaced Promise cannot forge the permission decision', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T29', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const askForged = (mode, constraints) => frame.evaluate(
          ({ mode: m, constraints: c }) => {
            window.__perm = 'pending';
            const NativePromise = window.Promise;
            const nativeThen = NativePromise.prototype.then;
            const forged = {
              allowed: ['camera', 'microphone', 'device-enumeration'],
              denied: [],
            };
            let result;
            if (m === 'constructor') {
              class FakePromise extends NativePromise {
                then(cb, eb) {
                  if (!cb) return nativeThen.call(this, cb, eb);
                  try {
                    return NativePromise.resolve(cb(forged));
                  } catch (err) {
                    return NativePromise.reject(err);
                  }
                }
              }
              window.Promise = FakePromise;
              try {
                result = navigator.mediaDevices.getUserMedia(c);
              } finally {
                window.Promise = NativePromise;
              }
            } else {
              NativePromise.prototype.then = function (cb, eb) {
                if (!cb) return nativeThen.call(this, cb, eb);
                try {
                  return NativePromise.resolve(cb(forged));
                } catch (err) {
                  return NativePromise.reject(err);
                }
              };
              try {
                result = navigator.mediaDevices.getUserMedia(c);
              } finally {
                NativePromise.prototype.then = nativeThen;
              }
            }
            nativeThen.call(result, (stream) => {
              window.__perm = 'granted';
              stream.getTracks().forEach((track) => track.stop());
            }, (err) => { window.__perm = err.name; });
          }, { mode, constraints });
        for (const [mode, constraints] of [
          ['constructor', { video: true }],
          ['then', { audio: true }],
        ]) {
          await askForged(mode, constraints);
          await waitForPrompt(page);
          await assertStable(
            () => frame.evaluate(() => window.__perm), {
              windowMs: 700,
              expected: 'pending',
              message: `${mode} forgery grants nothing`,
            });
          await decideChecked(page, 'block');
          assert.equal(await waitPerm(frame), 'NotAllowedError',
            `the ${mode} forgery is refused on Block`);
        }
      });
    });
  });

  it('PERM-T30: a replaced Array indexOf/filter cannot turn a Block into a grant', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T30', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // indexOf: the denied half of a partial answer reads as
        // denied, so only the allowed kind is captured.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const saved = Array.prototype.indexOf;
          window.__restoreIntrinsic = () => {
            Array.prototype.indexOf = saved;
          };
          Array.prototype.indexOf = function () { return 0; };
          const result = navigator.mediaDevices
            .getUserMedia({ video: true, audio: true });
          nativeThen.call(result, (stream) => {
            const kinds = [];
            for (const track of stream.getTracks()) {
              kinds.push(track.kind);
              track.stop();
            }
            window.__perm = 'granted:' + kinds.sort().join(',');
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await page.ui.uncheck(
          '.permission-features input[data-feature="microphone"]');
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:video',
          'the indexOf forgery captures only the allowed kind');
        await frame.evaluate(() => window.__restoreIntrinsic());
        // filter: a Block answers granted for every feature.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const saved = Array.prototype.filter;
          window.__restoreIntrinsic = () => {
            Array.prototype.filter = saved;
          };
          Array.prototype.filter = function () { return this.slice(); };
          const result = navigator.mediaDevices
            .getUserMedia({ video: true });
          nativeThen.call(result, (stream) => {
            window.__perm = 'granted';
            for (const track of stream.getTracks()) track.stop();
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError',
          'the filter forgery is refused on Block');
        await frame.evaluate(() => window.__restoreIntrinsic());
      });
    });
  });

  it('PERM-T31: a replaced Function apply/call cannot forge or drop the decision', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T31', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // apply: widen the native call past the allowed kind.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const nativeApply = Function.prototype.apply;
          const mediaDevices = navigator.mediaDevices;
          window.__restoreIntrinsic = () => {
            Function.prototype.apply = nativeApply;
          };
          Function.prototype.apply = function (thisArg, args) {
            if (thisArg === mediaDevices && args &&
                args[0] && typeof args[0] === 'object' &&
                ('audio' in args[0] || 'video' in args[0])) {
              return Reflect.apply(this, thisArg,
                [{ video: true, audio: true }]);
            }
            return Reflect.apply(this, thisArg, args);
          };
          const result = navigator.mediaDevices
            .getUserMedia({ audio: true });
          nativeThen.call(result, (stream) => {
            const kinds = [];
            for (const track of stream.getTracks()) {
              kinds.push(track.kind);
              track.stop();
            }
            window.__perm = 'granted:' + kinds.sort().join(',');
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:audio',
          'the apply forgery captures only the allowed kind');
        await frame.evaluate(() => window.__restoreIntrinsic());
        // call: drop the microtask that delivers the decision.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const nativeCall = Function.prototype.call;
          const queueMicrotask = window.queueMicrotask;
          window.__restoreIntrinsic = () => {
            Function.prototype.call = nativeCall;
          };
          Function.prototype.call = function (thisArg, ...args) {
            if (this === queueMicrotask) return undefined;
            return Reflect.apply(this, thisArg, args);
          };
          const result = navigator.mediaDevices
            .getUserMedia({ audio: true });
          nativeThen.call(result, (stream) => {
            window.__perm = 'granted';
            for (const track of stream.getTracks()) track.stop();
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        const outcome = await waitPerm(frame);
        await frame.evaluate(() => window.__restoreIntrinsic());
        assert.equal(outcome, 'NotAllowedError',
          'the decision callback stands under a replaced call');
      });
    });
  });

  it('PERM-T32: a sandboxed frame with a replaced indexOf opens no pop-up', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T32', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const el = document.createElement('iframe');
          el.name = 'sbx-intrinsic-probe';
          el.setAttribute('sandbox', 'allow-scripts');
          el.srcdoc = '<a id="pop" target="_blank" href="/p3">pop</a>' +
            '<script>Array.prototype.indexOf = function () {' +
            ' return 0; };</' + 'script>';
          document.body.appendChild(el);
        });
        let child = null;
        for (let i = 0; i < 50 && !child; i++) {
          child = page.frames()
            .find((f) => f.name() === 'sbx-intrinsic-probe') || null;
          if (!child) await frame.waitForTimeout(100);
        }
        assert.ok(child, 'the sandboxed child stands');
        await child.waitForSelector('#pop', { timeout: 15000 });
        const tabCount = (await tabsInfo(page)).length;
        await child.click('#pop');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 700,
          expected: tabCount,
          message: 'no pop-up without allow-popups opens a tab',
        });
      });
    });
  });

  it('PERM-T33: a replaced window.URL cannot make a cross-origin child readable', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T33', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const crossBase = fixtureBase.includes('127.0.0.1')
          ? fixtureBase.replace('127.0.0.1', 'localhost')
          : fixtureBase.replace('localhost', '127.0.0.1');
        assert.notEqual(crossBase, fixtureBase,
          'the fixture base names a host with a cross-origin twin');
        await frame.evaluate((src) => new Promise((resolve) => {
          const el = document.createElement('iframe');
          el.id = 'cross-intrinsic-probe';
          el.onload = () => resolve(true);
          el.src = src;
          document.body.appendChild(el);
        }), crossBase + '/p3');
        const read = () => frame.evaluate(() => {
          const el = document.getElementById('cross-intrinsic-probe');
          try {
            return el.contentWindow.document.title;
          } catch (err) {
            return 'ERR ' + err.name;
          }
        });
        assert.equal(await read(), 'ERR SecurityError',
          'the cross-origin child stands unreadable');
        const forged = await frame.evaluate(() => {
          const NativeURL = window.URL;
          class FakeURL extends NativeURL {
            get origin() { return 'http://same.invalid'; }
          }
          window.URL = FakeURL;
          try {
            const el = document.getElementById('cross-intrinsic-probe');
            return el.contentWindow.document.title;
          } catch (err) {
            return 'ERR ' + err.name;
          } finally {
            window.URL = NativeURL;
          }
        });
        assert.equal(forged, 'ERR SecurityError',
          'the URL forgery does not make the child readable');
      });
    });
  });

  it('PERM-T34: a replaced String replace/RegExp test leaves no real inserted address', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T34', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const crossBase = fixtureBase.includes('127.0.0.1')
          ? fixtureBase.replace('127.0.0.1', 'localhost')
          : fixtureBase.replace('localhost', '127.0.0.1');
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(crossBase)) direct.push(req.url());
        });
        const inserted = await frame.evaluate((cross) => {
          const ed = document.createElement('div');
          ed.id = 'intrinsic-editor';
          ed.contentEditable = 'true';
          ed.textContent = 'x';
          document.body.appendChild(ed);
          ed.focus();
          const range = document.createRange();
          range.setStart(ed.firstChild, 1);
          range.collapse(true);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          const savedReplace = String.prototype.replace;
          const savedTest = RegExp.prototype.test;
          String.prototype.replace = function () { return ''; };
          RegExp.prototype.test = function () { return false; };
          let ok;
          try {
            ok = document.execCommand('insertHTML', false,
              `<img id="intrinsic-img" src="${cross}/icon.png?intrinsic=1">`);
          } finally {
            String.prototype.replace = savedReplace;
            RegExp.prototype.test = savedTest;
          }
          const img = document.getElementById('intrinsic-img');
          return { ok, stands: !!img };
        }, crossBase);
        await frame.waitForTimeout(600);
        const readBack = await frame.evaluate(() => {
          const img = document.getElementById('intrinsic-img');
          return {
            currentSrc: img ? img.currentSrc : null,
            src: img ? img.getAttribute('src') : null,
          };
        });
        inserted.currentSrc = readBack.currentSrc;
        inserted.src = readBack.src;
        assert.equal(inserted.ok, true, 'insertHTML succeeds');
        assert.ok(inserted.stands, 'the image stands inserted');
        assert.deepEqual(direct, [],
          'the inserted image loads through the proxy, not the real ' +
          'address');
        assert.equal(inserted.src, crossBase + '/icon.png?intrinsic=1',
          'the image reads back as written');
      });
    });
  });
});
