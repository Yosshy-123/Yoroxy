/*
 * Site-permission prompt hardening, beyond the basic prompt / Always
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
 *   PERM-T7  a detail past its caps is denied outright, never shown
 *            or stored in a truncated form.
 *   PERM-T8  a partial answer: unchecking one feature of a
 *            getUserMedia call captures only the allowed kind, and
 *            the unchecked feature takes the block cooldown.
 *   PERM-T9  Escape dismisses the prompt: the request is refused
 *            with no cooldown, so asking again prompts again.
 *   PERM-T10 enumerateDevices, one-time codes, and federated
 *            sign-in ask by name; gamepads ask only when one is
 *            connected.
 *   PERM-T11 an unknown-scheme link asks before it leaves for
 *            another app, with the same click guard as the prompt.
 *   PERM-T12 a blob download is announced, and web-share is
 *            delegated to the tab frame.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { covers } from '../../support/traceability.mjs';
import { decide, promptVisible, waitForPrompt } from '../../support/permission-dialog.mjs';

/*
 * decide() with the prompt's state attached to any failure: whether the
 * backdrop is still up, whether the grant buttons still read
 * aria-disabled, and whether the interface document is visible at all
 * separates a withdrawn prompt, a guard that never lifted, and a page
 * whose timers are not running - three failures that otherwise look
 * identical from the timeout alone. Bringing the page to the front
 * first keeps a backgrounded window from throttling the interface's
 * timers while the prompt is answered.
 */
async function decideChecked(page, choice) {
  await page.bringToFront().catch(() => {});
  try {
    await decide(page, choice);
  } catch (err) {
    const state = await Promise.race([
      page.ui.evaluate(() => ({
        backdropHidden: document.getElementById('permission-backdrop')?.hidden,
        allowAriaDisabled: document.getElementById('permission-allow')?.getAttribute('aria-disabled'),
        alwaysAriaDisabled: document.getElementById('permission-always')?.getAttribute('aria-disabled'),
        title: document.getElementById('permission-title')?.textContent,
        visibility: document.visibilityState,
        hasFocus: document.hasFocus(),
      })).catch((e) => ({ evaluateError: String(e) })),
      new Promise((resolve) => setTimeout(() => resolve({ evaluateError: 'timed out' }), 5000)),
    ]);
    err.message += `; prompt state at failure: ${JSON.stringify(state)}`;
    throw err;
  }
}
import { activeFrame, loadFixturePath, withShellTest } from '../../support/shell.mjs';

const FAKE_MEDIA = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];

/** Starts a getUserMedia call in the frame; outcome lands in window.__perm. */
function askMedia(frame, constraintsSource) {
  return frame.evaluate((src) => {
    window.__perm = 'pending';
    window.__constraints = eval(`(${src})`);
    navigator.mediaDevices.getUserMedia(window.__constraints).then(
      (stream) => {
        window.__perm = 'granted:' + stream.getTracks().map((t) => t.kind).sort().join(',');
        stream.getTracks().forEach((t) => t.stop());
      },
      (err) => { window.__perm = err && err.name; },
    );
  }, constraintsSource);
}

function waitPerm(frame, timeout = 15000) {
  return frame.waitForFunction(() => window.__perm !== 'pending', null, { timeout, polling: 100 })
    .then(() => frame.evaluate(() => window.__perm));
}

describe('security: site permissions', () => {
  it('PERM-T1: mutating getUserMedia constraints during the prompt cannot add a feature', async () => {
    covers('PERM-T1', ['SECURITY-SITE-PERMISSIONS']);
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
        assert.ok(!title.includes('microphone'), `prompt does not name the microphone: ${title}`);
        // The page rewrites its own constraints while the prompt is up.
        await frame.evaluate(() => { window.__constraints.audio = true; });
        await decideChecked(page, 'allow');
        const outcome = await waitPerm(frame);
        assert.ok(
          outcome === 'granted:video' || outcome === 'NotAllowedError',
          `only the prompted feature may be granted, got: ${outcome}`,
        );
      });
    });
  });

  it('PERM-T2: setSinkId runs without a prompt', async () => {
    covers('PERM-T2', ['SECURITY-SITE-PERMISSIONS']);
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
    covers('PERM-T3', ['SECURITY-SITE-PERMISSIONS']);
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
    covers('PERM-T4', ['SECURITY-SITE-PERMISSIONS']);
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
    covers('PERM-T5', ['SECURITY-SITE-PERMISSIONS']);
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
    covers('PERM-T6', ['SECURITY-SITE-PERMISSIONS']);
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
        if (await present('navigator.requestMIDIAccess')) {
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
        if (await present('navigator.xr')) {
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
        }

        // File system handle: a mode whose toString flips from read
        // to readwrite is prompted (and denied) as read.
        if (await present('navigator.storage && navigator.storage.getDirectory && window.FileSystemHandle && FileSystemHandle.prototype.requestPermission')) {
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

  it('PERM-T7: a detail past its caps is denied without a prompt, not truncated', async () => {
    covers('PERM-T7', ['SECURITY-SITE-PERMISSIONS']);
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
        if (!await frame.evaluate(() => !!navigator.xr)) return;
        await askXr("Array.from({ length: 33 }, (_, i) => 'feature-' + i)");
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        assert.equal(await promptVisible(page), false, 'no prompt for an over-long list');

        await askXr("['x'.repeat(101)]");
        assert.equal(await waitPerm(frame), 'error:NotAllowedError');
        assert.equal(await promptVisible(page), false, 'no prompt for an over-long item');
      });
    });
  });
  it('PERM-T8: unchecking one feature captures only the allowed kind', async () => {
    covers('PERM-T8', ['SECURITY-SITE-PERMISSIONS']);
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
    covers('PERM-T9', ['SECURITY-SITE-PERMISSIONS']);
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

  it('PERM-T10: device list, one-time codes, and federated sign-in ask by name', async () => {
    covers('PERM-T10', ['SECURITY-SITE-PERMISSIONS']);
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

        // One-time codes, where the browser has the API at all.
        const hasOtp = await frame.evaluate(() => typeof window.OTPCredential !== 'undefined');
        if (hasOtp) {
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

        // Federated sign-in, where the browser has the API at all.
        const hasFedcm = await frame.evaluate(() => typeof window.IdentityCredential !== 'undefined');
        if (hasFedcm) {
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
          title = await waitForPrompt(page);
          assert.ok(title.includes('federated identity'), title);
          await decideChecked(page, 'block');
          assert.equal(await waitPerm(frame), 'NotAllowedError');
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

  it('PERM-T11: an unknown-scheme link asks before leaving for another app', async () => {
    covers('PERM-T11', ['SECURITY-SITE-PERMISSIONS']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T11', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const a = document.createElement('a');
          a.id = 'ext-link';
          a.href = 'unknownapp123://open';
          a.textContent = 'open in app';
          document.body.appendChild(a);
        });
        const clickLink = () => frame.evaluate(() => document.getElementById('ext-link').click());

        // A scripted click never reaches the confirmation.
        await clickLink();
        await page.waitForTimeout(500);
        assert.equal(await page.locator('#toasts .toast').count(), 0, 'no confirmation for a scripted click');

        // A real click asks, naming the site and the scheme.
        await frame.click('#ext-link');
        await page.waitForSelector('#toasts .toast');
        let toast = await page.textContent('#toasts');
        assert.match(toast, /wants to open a unknownapp123: link in another app/);

        // Answering inside the click guard does not confirm; the
        // question is shown again.
        await page.click('.toast-action');
        await page.waitForTimeout(300);
        toast = await page.textContent('#toasts');
        assert.match(toast, /wants to open a unknownapp123: link/, 'the question returns');
        assert.equal(await frame.evaluate(() => location.href.includes('unknownapp123')), false);

        // Dismissing settles it: nothing opens, no tab appears.
        await page.click('#toasts .toast .toast-close');
        await page.ui.waitForFunction(() => document.querySelectorAll('#toasts .toast').length === 0);
        const tabs = await page.evaluate(() => window.Yoroxy.shell.tabs.getTabs().length);
        assert.equal(tabs, 1, 'no tab was opened');
      });
    });
  });

  it('PERM-T12: a blob download is announced and web-share is delegated', async () => {
    covers('PERM-T12', ['SECURITY-SITE-PERMISSIONS']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T12', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const blob = new Blob(['hello'], { type: 'text/plain' });
          const a = document.createElement('a');
          a.id = 'dl-link';
          a.href = URL.createObjectURL(blob);
          a.download = 'greeting.txt';
          a.textContent = 'download';
          document.body.appendChild(a);
        });
        await frame.click('#dl-link');
        await page.waitForSelector('#toasts .toast');
        assert.match(await page.textContent('#toasts'), /Download started: greeting\.txt/);

        const allow = await page.evaluate(() => {
          const iframe = document.querySelector('iframe[data-tab-id]');
          return iframe ? iframe.getAttribute('allow') : '';
        });
        assert.match(allow, /web-share 'self'/, 'web-share is delegated to the tab');
        assert.match(allow, /gamepad 'self'/, 'gamepad is delegated to the tab');
      });
    });
  });

});
