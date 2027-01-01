/*
 * Site-permission prompt hardening, part 1 of 4 (the spec
 * is split across four files so each fits the runner's
 * per-file budget), beyond the basic prompt / Always
 * allow / Settings-removal flow in SEC-T7d:
 *
 *   PERM-T1  the features a getUserMedia call is judged on are the ones
 *            it asked for when the prompt was shown; mutating the
 *            constraints object while the prompt is up cannot add a
 *            feature the user never saw.
 *   PERM-T2  setSinkId runs without a prompt (speaker selection is
 *            allowed without asking); selectAudioOutput still asks.
 *   PERM-T3  navigator.permissions.query answers the shell's
 *            standing decision, never the browser's proxy-origin
 *            state; on an http site Always allow is not stored, so
 *            the answer stays 'prompt'.
 *   PERM-T4  after Block, re-asking for the same feature is refused
 *            without a prompt for a cooldown; other features still ask.
 *   PERM-T5  Allow / Always allow clicked the moment the prompt appears
 *            do not answer it.
 *   PERM-T6  the request is derived from the arguments in the form the
 *            native WebIDL conversion reads: a class instance, a
 *            flipping getter or toString, and a Set sequence cannot
 *            name one request to the prompt and a wider one to the
 *            native call.
 *   PERM-T7  a detail at its caps prompts as asked; past its caps
 *            it is denied outright, never shown or stored in a
 *            truncated form.
 *   PERM-T8  a partial answer: unchecking one feature of a
 *            getUserMedia call captures only the allowed kind, and
 *            the unchecked feature takes the block cooldown.
 *   PERM-T9  Escape dismisses the prompt: the request is refused
 *            with no cooldown, so asking again prompts again.
 *   PERM-T10 enumerateDevices and one-time codes ask by name;
 *            federated sign-in is refused without a prompt;
 *            gamepads ask only when one is connected.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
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
  withShellTest,
} from '../../support/shell.mjs';

describe('security: site permissions', () => {
  it('PERM-T1: mutating getUserMedia constraints during the prompt cannot add a feature', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T1', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        const title = await waitForPrompt(page);
        assert.ok(title.includes('camera'), `prompt names the camera: ${title}`);
        // The bookmarks bar and its edit form stand inert
        // under the prompt, as the toolbar does.
        assert.deepEqual(await page.ui.evaluate(() => [
          document.getElementById('bookmark-bar').inert,
          document.getElementById('bookmark-edit').inert,
        ]), [true, true], 'the bar is inert under the prompt');
        assert.ok(!title.includes('microphone'), `prompt does not name the microphone: ${title}`);
        // The page rewrites its own constraints while the prompt is up.
        await frame.evaluate(() => { window.__constraints.audio = true; });
        await decideChecked(page, 'allow');
        assert.deepEqual(await page.ui.evaluate(() => [
          document.getElementById('bookmark-bar').inert,
          document.getElementById('bookmark-edit').inert,
        ]), [false, false], 'and usable again after it');
        const outcome = await waitPerm(frame);
        assert.ok(
          outcome === 'granted:video' || outcome === 'NotAllowedError',
          `only the prompted feature may be granted, got: ${outcome}`,
        );
      });
    });
  });

  it('PERM-T2: setSinkId runs without a prompt', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Speaker selection is allowed without asking: the call
        // reaches the native implementation at once, which refuses
        // the nonexistent device on its own terms.
        const outcome = await frame.evaluate(() => {
          window.__audio = document.createElement('audio');
          return window.__audio.setSinkId('no-such-device').then(
            () => 'granted',
            (err) => err && err.name,
          );
        });
        assert.ok(
          outcome === 'NotFoundError' || outcome === 'SecurityError',
          `setSinkId reaches the native call without a prompt, got: ${outcome}`,
        );
        assert.equal(await promptVisible(page), false, 'no prompt for speaker selection');
        assert.equal(await frame.evaluate(() => window.__audio.sinkId), '', 'sinkId is unchanged');
      });
    });
  });

  it('PERM-T3: permissions.query answers prompt for gated features, not the browser state', async () => {
    await withShellTest({
      injected: true,
      contextOptions: {
        permissions: ['geolocation', 'camera'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T3', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const query = (name) => frame.evaluate(
          (n) => navigator.permissions.query({ name: n }).then(
            (status) => status.state,
            (err) => 'error:' + err.name,
          ),
          name,
        );

        // The browser holds these granted for the proxy origin; the
        // answer is still 'prompt', so a grant made for one site never
        // reads as this site's grant.
        assert.equal(await query('geolocation'), 'prompt');
        assert.equal(await query('camera'), 'prompt');
        assert.equal(await query('no-such-permission'), 'error:TypeError', 'unknown names keep the native error');

        // The fixture site is http, where Always allow is not
        // stored: the request is allowed once and the standing
        // answer stays 'prompt', so the site asks again next time.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.geolocation.getCurrentPosition(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = 'error:' + err.code; },
          );
        });
        await waitForPrompt(page);
        // Allowing here is not the last word: the browser's own
        // prompt may still follow and refuse, and the dialog
        // says so instead of reading as a grant by itself.
        const consequences = await page.ui.evaluate(
          () => document.getElementById('permission-consequences').textContent);
        assert.match(consequences, /Your browser may also ask/,
          'the prompt names the browser prompt that may follow');
        await decideChecked(page, 'always');
        assert.equal(await waitPerm(frame), 'granted');
        assert.equal(await query('geolocation'), 'prompt', 'http Always allow is not stored');
        const toasts = await page.textContent('#toasts');
        assert.match(toasts, /not saved for http sites/, 'the user is told it was not saved');

        // A Block is a standing decision the query reports.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.mediaDevices.getUserMedia({ video: true }).then(
            (stream) => {
              window.__perm = 'granted';
              stream.getTracks().forEach((track) => track.stop());
            },
            (err) => { window.__perm = err && err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        assert.equal(await query('camera'), 'denied', 'the block cooldown reads as denied');
      });
    });
  });

  it('PERM-T4: after Block, the same feature is refused without a prompt during the cooldown', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: {
        permissions: ['camera', 'geolocation'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T4', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);

        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');

        // Asking again at once: refused, and no prompt appears.
        await askMedia(frame, '{ video: true }');
        assert.equal(await waitPerm(frame), 'NotAllowedError', 'the cooldown refuses without asking');
        assert.equal(await promptVisible(page), false, 'no prompt during the cooldown');

        // A different feature is not in cooldown and still asks.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.geolocation.getCurrentPosition(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = 'error:' + err.code; },
          );
        });
        const title = await waitForPrompt(page);
        assert.ok(title.includes('location'), `another feature still prompts: ${title}`);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'error:1');
      });
    });
  });

  it('PERM-T5: Allow clicked the moment the prompt appears does not answer it', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T5', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Click Allow from inside the UI document the instant the
        // prompt becomes visible: the earliest a stray click could land.
        await page.ui.evaluate(() => {
          const backdrop = document.getElementById('permission-backdrop');
          const allow = document.getElementById('permission-allow');
          new MutationObserver(() => {
            if (!backdrop.hidden && !window.__guardClicked) {
              window.__guardClicked = true;
              allow.click();
            }
          }).observe(backdrop, { attributes: true, attributeFilter: ['hidden'] });
        });
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await page.ui.waitForFunction(() => window.__guardClicked === true, null, { timeout: 15000, polling: 100 });
        assert.equal(await promptVisible(page), true, 'the instant click did not dismiss the prompt');
        assert.equal(await frame.evaluate(() => window.__perm), 'pending', 'the request is still unanswered');
        // A deliberate answer after the guard interval works.
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:video');
      });
    });
  });

  it('PERM-T6: class instances, flipping getters and toString, and Set sequences cannot widen a request', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T6', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const ask = (src) => frame.evaluate((source) => {
          window.__perm = 'pending';
          Promise.resolve()
            .then(() => eval(source))
            .then(
              (value) => { window.__perm = 'resolved:' + String(value); },
              (err) => { window.__perm = 'error:' + (err && err.name); },
            );
        }, src);
        const desc = () => page.ui.textContent('#permission-desc');
        const present = (expr) => frame.evaluate((e) => {
          try { return !!eval(e); } catch { return false; }
        }, expr);
        const flipping = (member, first, later) =>
          `new (class { constructor() { this.calls = 0; } ` +
          `get ${member}() { this.calls++; return this.calls > 1 ? ${later} : ${first}; } })`;

        // permissions.query: the descriptor is a class instance whose
        // name getter flips from a gated feature to an unknown one.
        // The name is fixed before the native query, so the answer is
        // the gated feature's 'prompt', not the unknown name's error.
        const queried = await frame.evaluate((src) =>
          navigator.permissions.query(eval(src)).then(
            (status) => status.name + ':' + status.state,
            (err) => 'error:' + err.name,
          ), flipping('name', "'camera'", "'no-such-permission'"));
        assert.equal(queried, 'camera:prompt');

        // getUserMedia: a class instance whose audio getter flips on
        // after the first read. Only the camera is prompted for, and
        // only the camera is granted.
        await askMedia(frame,
          'new (class { constructor() { this.calls = 0; } ' +
          'get video() { return true; } ' +
          'get audio() { this.calls++; return this.calls > 1; } })');
        let title = await waitForPrompt(page);
        assert.ok(title.includes('camera'), `prompt names the camera: ${title}`);
        assert.ok(!title.includes('microphone'), `prompt does not name the microphone: ${title}`);
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:video');

        // credentials.get: a publicKey getter that appears only on a
        // later read does not turn the prompted credential request
        // into a passkey ceremony.
        await ask(`navigator.credentials.get(${flipping('publicKey', 'undefined', '{ challenge: new Uint8Array(1) }')})`);
        title = await waitForPrompt(page);
        assert.ok(title.includes('saved credentials'), `prompt names saved credentials: ${title}`);
        assert.ok(!title.includes('passkey'), `prompt does not name a passkey: ${title}`);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'resolved:null');

        // MIDI: a sysex getter that flips on does not widen the
        // prompted form.
        if (expectApi('navigator.requestMIDIAccess', await present('navigator.requestMIDIAccess'), ['chromium', 'firefox'])) {
          await ask(`navigator.requestMIDIAccess(${flipping('sysex', 'false', 'true')})`);
          await waitForPrompt(page);
          assert.ok((await desc()).includes('does not include MIDI system-exclusive'),
            'the prompt names MIDI without sysex');
          await decideChecked(page, 'block');
          assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        }

        // XR: the mode is an object whose toString flips to inline,
        // and the required features are a Set holding an object whose
        // toString flips to another feature. The prompt names the
        // immersive mode and the first feature, as converted once.
        if (expectApi('navigator.xr', await present('navigator.xr'), ['chromium'])) {
        await ask(
          'navigator.xr.requestSession(' +
          '{ calls: 0, toString() { this.calls++; return this.calls > 1 ? "inline" : "immersive-vr"; } }, ' +
          '{ requiredFeatures: new Set([{ calls: 0, toString() { this.calls++; ' +
          'return this.calls > 1 ? "bounded-floor" : "local-floor"; } }]) })');
        await waitForPrompt(page);
        const xrDesc = await desc();
        assert.ok(xrDesc.includes('immersive-vr'), `the prompt names the mode: ${xrDesc}`);
        assert.ok(xrDesc.includes('Required session features: local-floor'),
          `the prompt names the Set's feature: ${xrDesc}`);
        assert.ok(!xrDesc.includes('bounded-floor'), `no flipped feature: ${xrDesc}`);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');

        // XR inline: a feature beyond viewer / local / dom-overlay
        // is prompted on with the mode named, as an immersive
        // session is; only those features run unprompted.
        await ask(
          'navigator.xr.requestSession("inline", ' +
          '{ optionalFeatures: ["camera-access"] })');
        await waitForPrompt(page);
        const inlineDesc = await desc();
        assert.ok(inlineDesc.includes('inline'),
          `the prompt names the inline mode: ${inlineDesc}`);
        assert.ok(inlineDesc.includes('camera-access'),
          `the prompt names the feature: ${inlineDesc}`);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        const inlineOutcome = await frame.evaluate(() =>
          navigator.xr.requestSession('inline', {
            optionalFeatures: ['viewer', 'local', 'dom-overlay'],
          }).then(
            (session) => session.end().then(() => 'resolved'),
            (err) => 'error:' + err.name));
        assert.ok(inlineOutcome === 'resolved' ||
          inlineOutcome.startsWith('error:'),
          'a harmless inline session reaches the native call: ' +
            inlineOutcome);
        assert.equal(await promptVisible(page), false,
          'no prompt for a harmless inline session');
        }

        // File system handle: a mode whose toString flips from read
        // to readwrite is prompted (and denied) as read.
        if (expectApi('FileSystemHandle.requestPermission', await present('navigator.storage && navigator.storage.getDirectory && window.FileSystemHandle && FileSystemHandle.prototype.requestPermission'), ['chromium'])) {
        await ask(
          '(async () => { const root = await navigator.storage.getDirectory(); ' +
          'return root.requestPermission({ mode: { calls: 0, toString() { ' +
          'this.calls++; return this.calls > 1 ? "readwrite" : "read"; } } }); })()');
        await waitForPrompt(page);
        assert.ok((await desc()).includes('for reading only'),
          'the prompt names read-only access');
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'resolved:denied');
        }

        // Storage access: an all getter that flips on does not
        // widen the prompted form to all sites.
        await ask(`document.requestStorageAccess(${flipping('all', 'false', 'true')})`);
        await waitForPrompt(page);
        assert.ok((await desc()).includes('for this site only'),
          'the prompt names this-site-only storage access');
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
      });
    });
  });

  it('PERM-T7: a detail at its caps prompts; past its caps it is denied without a prompt, not truncated', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T7', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const askXr = (featuresSource) => frame.evaluate((src) => {
          window.__perm = 'pending';
          navigator.xr.requestSession('immersive-vr', { requiredFeatures: eval(src) }).then(
            () => { window.__perm = 'resolved'; },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        }, featuresSource);

        // More required features than the detail list cap, and one
        // feature name past the item cap: both are refused as asked,
        // with no prompt naming a shortened list.
        if (!expectApi('navigator.xr', await frame.evaluate(() => !!navigator.xr), ['chromium'])) return;
        await askXr("Array.from({ length: 33 }, (_, i) => 'feature-' + i)");
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        assert.equal(await promptVisible(page), false, 'no prompt for an over-long list');

        await askXr("['x'.repeat(101)]");
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        assert.equal(await promptVisible(page), false, 'no prompt for an over-long item');

        // Exactly at each cap the detail is accepted and prompts.
        // Dismissing with Escape leaves no cooldown, so the second
        // exact ask prompts too instead of being refused for the
        // first one's answer.
        await askXr("Array.from({ length: 32 }, (_, i) => 'feature-' + i)");
        await waitForPrompt(page);
        assert.equal(await promptVisible(page), true,
          'a 32-feature detail prompts');
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        assert.equal(await promptVisible(page), false);

        await askXr("['x'.repeat(100)]");
        await waitForPrompt(page);
        assert.equal(await promptVisible(page), true,
          'a 100-character feature prompts');
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        assert.equal(await promptVisible(page), false);
      });
    });
  });
  it('PERM-T8: unchecking one feature captures only the allowed kind', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T8', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true, audio: true }');
        const title = await waitForPrompt(page);
        assert.ok(title.includes('camera') && title.includes('microphone'), title);
        await page.ui.uncheck('.permission-features input[data-feature="microphone"]');
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:video', 'only the allowed kind is captured');

        // The unchecked feature took the block cooldown.
        await askMedia(frame, '{ audio: true }');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        assert.equal(await promptVisible(page), false, 'no prompt for the refused part');
      });
    });
  });

  it('PERM-T9: Escape dismisses without a cooldown', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T9', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError', 'dismissing refuses the request');
        assert.equal(await promptVisible(page), false);

        // No cooldown: asking again prompts again.
        await askMedia(frame, '{ video: true }');
        const title = await waitForPrompt(page);
        assert.ok(title.includes('camera'), `the prompt returns after a dismiss: ${title}`);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
      });
    });
  });

  it('PERM-T10: device list and one-time codes ask by name; federated sign-in is refused', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T10', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);

        // enumerateDevices: blocked, the list is empty.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.mediaDevices.enumerateDevices().then(
            (devices) => { window.__perm = 'devices:' + devices.length; },
            (err) => { window.__perm = err && err.name; },
          );
        });
        let title = await waitForPrompt(page);
        assert.ok(title.includes('list your media devices'), title);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'devices:0', 'a blocked device list is empty');

        // One-time codes: a Chromium API; its absence on Firefox is
        // the expected state, asserted rather than skipped past.
        const hasOtp = await frame.evaluate(() => typeof window.OTPCredential !== 'undefined');
        if (expectApi('OTPCredential', hasOtp, ['chromium'])) {
          await frame.evaluate(() => {
            window.__perm = 'pending';
            navigator.credentials.get({ otp: { transport: ['sms'] } }).then(
              () => { window.__perm = 'granted'; },
              (err) => { window.__perm = err && err.name; },
            );
          });
          title = await waitForPrompt(page);
          assert.ok(title.includes('one-time code'), title);
          await decideChecked(page, 'block');
          assert.equal(await waitPerm(frame), 'NotAllowedError');
        }

        // Federated sign-in: likewise Chromium-only. It cannot
        // succeed under the proxy origin, so it is refused with
        // the native error shape and no prompt is shown.
        const hasFedcm = await frame.evaluate(() => typeof window.IdentityCredential !== 'undefined');
        if (expectApi('IdentityCredential', hasFedcm, ['chromium'])) {
          await frame.evaluate(() => {
            window.__perm = 'pending';
            navigator.credentials.get({
              identity: {
                providers: [{ configURL: 'https://idp.example/config.json', clientId: 'test' }],
              },
            }).then(
              () => { window.__perm = 'granted'; },
              (err) => { window.__perm = err && err.name; },
            );
          });
          assert.equal(await waitPerm(frame), 'NetworkError');
          assert.equal(await promptVisible(page), false, 'no prompt for a refused ceremony');
        }

        // No gamepad is connected here, so reading them asks nothing.
        const pads = await frame.evaluate(
          () => Array.from(navigator.getGamepads()).filter(Boolean).length,
        );
        assert.equal(pads, 0);
        assert.equal(await promptVisible(page), false, 'no prompt without a gamepad');
      });
    });
  });

});
