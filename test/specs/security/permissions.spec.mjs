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
 *   PERM-T11 an unknown-scheme link asks before it leaves for
 *            another app, with the same click guard as the prompt.
 *   PERM-T12 a blob download is announced, and web-share is
 *            delegated to the tab frame.
 *   PERM-T13 closing the prompt returns focus to the page element
 *            that had it (or to the interface control that had
 *            it), and the guarded Allow buttons stay readable.
 *   PERM-T15 a prompt hides while another tab is in front and
 *            returns, unanswered, when its tab comes forward.
 *   PERM-T16 on a low screen the prompt's overflowing text is a
 *            Tab stop a keyboard user can scroll before answering;
 *            at a height where it fits, it is no stop.
 *   PERM-T14 battery is refused in the page and in a worker, a
 *            worker's permissions.query and device lists do not
 *            leak a grant made for another site, worker
 *            Notification is refused, and a frame whose allow
 *            list denies geolocation is refused without a prompt.
 *   PERM-T17 the unprompted features' query answers state no more
 *            than the shell's decision: persistent-storage
 *            follows persisted(), encrypted-media answers prompt
 *            while its identifying form would prompt, and a wake
 *            lock answers granted; app badging resolves without
 *            badging the shell; the permissions-policy object
 *            enumerates the tab delegation; passkey capability
 *            queries answer natively while the ceremony query
 *            answers denied.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { assertStable } from '../../support/stable.mjs';
import { decideChecked, promptVisible, waitForPrompt } from '../../support/permission-dialog.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  waitForTabCount,
  withShellTest,
} from '../../support/shell.mjs';
import { browserEngineName } from '../../support/browser.mjs';

/*
 * An API the current engine does not have is an expected absence,
 * stated per engine, never a silent skip: if an engine gains (or
 * loses) the API, this fails and the prompted-form check below
 * starts (or stops) running on purpose, instead of the coverage
 * changing unnoticed. Returns whether the API is present.
 */
function expectApi(name, present, engines) {
  assert.equal(
    present,
    engines.includes(browserEngineName()),
    `${name} presence on ${browserEngineName()} (expected on: ${engines.join(', ')})`,
  );
  return present;
}

/* Chromium-only launch flags; on Firefox the fake devices come
 * from the media.navigator prefs launchBrowser sets instead, and
 * passing Chromium args there is refused at launch. */
const FAKE_MEDIA = browserEngineName() === 'chromium'
  ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
  : [];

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

  it('PERM-T11: an unknown-scheme link asks before leaving for another app', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T11', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Two schemes, one per phase: a confirmation the
        // scripted click somehow produced late names the
        // scripted scheme, so it cannot be mistaken for (or
        // clicked as) the real click's question below.
        await frame.evaluate(() => {
          for (const [id, scheme] of [
            ['ext-link-scripted', 'unknownapp123'],
            ['ext-link', 'unknownapp456'],
          ]) {
            const a = document.createElement('a');
            a.id = id;
            a.href = `${scheme}://open`;
            a.textContent = 'open in app';
            document.body.appendChild(a);
          }
        });

        // A scripted click never reaches the confirmation.
        await frame.evaluate(() => document.getElementById('ext-link-scripted').click());
        await assertStable(() => page.locator('#toasts .toast').count(), {
          windowMs: 500,
          expected: 0,
          message: 'no confirmation for a scripted click',
        });

        // Answer the confirmation from inside the interface
        // document the instant it appears, as PERM-T5 answers
        // the prompt: the click guard runs 750ms from the toast
        // being shown, and an external Playwright click - a
        // selector wait, a text read, the click's own round
        // trips - has no guarantee of landing inside it under
        // load, so the guard would go untested exactly when
        // the machine is busy. The observer clicks only the
        // real click's question (by its scheme) and only once,
        // so the question shown again after the guarded answer
        // is left for the assertions below.
        await page.ui.evaluate(() => {
          const host = document.getElementById('toasts');
          new MutationObserver(() => {
            if (window.__guardClicked) return;
            const action = [...host.querySelectorAll('.toast')]
              .find((toast) => toast.textContent.includes('unknownapp456:'))
              ?.querySelector('.toast-action');
            if (action) {
              window.__guardClicked = true;
              action.click();
            }
          }).observe(host, { childList: true, subtree: true });
        });

        // A real click asks, naming the site and the scheme,
        // and the instant answer inside the click guard does
        // not confirm: the question is shown again.
        await frame.click('#ext-link');
        await page.ui.waitForFunction(
          () => window.__guardClicked === true,
          null,
          { timeout: 15000, polling: 100 }
        );
        // Wait for the question to be back, then hold it to
        // staying exactly that question: a baseline read
        // without an expected value would pass on whatever
        // text happened to be there first, including an empty
        // or half-replaced toast.
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('wants to open a unknownapp456: link in another app'),
          null,
          { timeout: 15000, polling: 100 }
        );
        const question = await page.textContent('#toasts');
        assert.match(question, /wants to open a unknownapp456: link in another app/);
        await assertStable(() => page.textContent('#toasts'), {
          windowMs: 300,
          expected: question,
          message: 'the question returns and stays',
        });
        await assertStable(
          () => frame.evaluate(() => location.href.includes('unknownapp456')),
          {
            windowMs: 300,
            expected: false,
            message: 'answering inside the click guard does not confirm',
          },
        );

        // Dismissing settles it: nothing opens, no tab appears.
        await page.click('#toasts .toast .toast-close');
        await page.ui.waitForFunction(() => document.querySelectorAll('#toasts .toast').length === 0, null, { polling: 100 });
        const tabs = await page.evaluate(() => window.Yoroxy.shell.tabs.getTabs().length);
        assert.equal(tabs, 1, 'no tab was opened');
      });
    });
  });

  it('PERM-T12: a blob download is announced and web-share is delegated', async () => {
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

  it('PERM-T13: closing the prompt returns focus to where it was, and guarded Allow buttons stay readable', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T13', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const input = document.createElement('input');
          input.id = 'focus-probe';
          input.value = 'hello';
          document.body.appendChild(input);
          input.focus();
          input.setSelectionRange(1, 3);
        });
        assert.equal(
          await frame.evaluate(() => document.activeElement.id),
          'focus-probe');

        await askMedia(frame, '{ video: true, audio: true }');
        await waitForPrompt(page);
        // Unchecking every feature guards Allow / Always allow
        // for as long as the prompt stands, so their guarded
        // reading can be measured without racing the timed guard.
        const boxes = page.locator(
          '.permission-feature-choice input[type="checkbox"]');
        assert.equal(await boxes.count(), 2);
        // Tab walks the prompt in its visual order: the
        // feature checkboxes (which stand above the buttons)
        // first, then Block, Always allow, Allow, and back to
        // the first checkbox. Focus starts on that checkbox,
        // so Enter alone still never grants.
        const tabStops = [];
        for (let i = 0; i < 6; i++) {
          tabStops.push(await page.ui.evaluate(() => {
            const el = document.activeElement;
            return el.id || el.getAttribute('data-feature') || el.tagName;
          }));
          await page.keyboard.press('Tab');
        }
        assert.deepEqual(tabStops,
          ['camera', 'microphone', 'permission-block',
            'permission-always', 'permission-allow', 'camera'],
          'the prompt Tab order follows its visual order');
        await boxes.nth(0).uncheck();
        await boxes.nth(1).uncheck();
        // The guarded colours transition in; judge the settled
        // reading, not a mid-transition frame.
        await page.ui.evaluate(async () => {
          await Promise.allSettled(
            [...document.querySelectorAll('.permission-btn')]
              .flatMap((el) => el.getAnimations().map((a) => a.finished)));
        });
        const guarded = await page.ui.evaluate(() => {
          const read = (id) => {
            const el = document.getElementById(id);
            const s = getComputedStyle(el);
            return {
              ariaDisabled: el.getAttribute('aria-disabled'),
              opacity: s.opacity,
              color: s.color,
              background: s.backgroundColor,
            };
          };
          return { allow: read('permission-allow'), always: read('permission-always') };
        });
        const ratio = (fg, bg) => {
          const parse = (value) => value.match(/[\d.]+/g)
            .slice(0, 3).map((n) => Number(n) / 255);
          const luminance = ([r, g, b]) => {
            const f = (x) => (x <= 0.03928 ? x / 12.92
              : ((x + 0.055) / 1.055) ** 2.4);
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const [hi, lo] = [luminance(parse(fg)), luminance(parse(bg))]
            .sort((a, b) => b - a);
          return (hi + 0.05) / (lo + 0.05);
        };
        for (const [name, btn] of Object.entries(guarded)) {
          assert.equal(btn.ariaDisabled, 'true', `${name} reads unavailable`);
          assert.equal(btn.opacity, '1', `${name} is not faded as a whole`);
          const r = ratio(btn.color, btn.background);
          assert.ok(r >= 4.5,
            `guarded ${name} text ${btn.color} on ${btn.background} is ${r.toFixed(2)}:1, under 4.5:1`);
        }

        // Dismissing returns focus to the page element that had
        // it, selection included, not to the interface body.
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        await frame.waitForFunction(
          () => document.activeElement.id === 'focus-probe',
          null, { timeout: 10000, polling: 100 });
        assert.deepEqual(
          await frame.evaluate(() => {
            const el = document.getElementById('focus-probe');
            return [document.hasFocus(), el.selectionStart, el.selectionEnd];
          }),
          [true, 1, 3]);

        // Focus that was in the interface returns there instead:
        // the page element does not take it back.
        await page.click('#address');
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        await page.ui.waitForFunction(
          () => document.activeElement.id === 'address',
          null, { timeout: 10000, polling: 100 });
        assert.equal(
          await frame.evaluate(() => document.hasFocus()), false,
          'the page does not take focus back from the address bar');
      });
    });
  });

  it('PERM-T14: battery, worker scope, and a delegation-denied frame are refused without a prompt', async () => {
    await withShellTest({
      injected: true,
      contextOptions: {
        permissions: ['geolocation', 'notifications'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T14', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);

        // The browser holds geolocation and notifications granted
        // for the proxy origin; none of that may read through.
        const pageBattery = await frame.evaluate(() => (
          typeof navigator.getBattery === 'function'
            ? navigator.getBattery().then(
              (battery) => 'level:' + battery.level,
              (err) => 'error:' + err.name)
            : 'absent'
        ));
        if (expectApi('navigator.getBattery', pageBattery !== 'absent',
          ['chromium'])) {
          assert.equal(pageBattery, 'error:NotAllowedError',
            'getBattery is refused in the page');
          assert.equal(
            await frame.evaluate(() => navigator.permissions
              .query({ name: 'battery' }).then(
                (status) => status.state,
                (err) => 'error:' + err.name)),
            'denied', 'the battery query answer is denied');
        }

        const worker = await frame.evaluate(() => new Promise(
          (resolve, reject) => {
            const script = [
              '(async () => {',
              '  const out = {};',
              '  out.battery = navigator.getBattery',
              '    ? await navigator.getBattery().then(',
              '        (b) => "level:" + b.level,',
              '        (e) => "error:" + e.name)',
              '    : "absent";',
              '  out.queryGeo = await navigator.permissions',
              '    .query({ name: "geolocation" }).then(',
              '      (s) => s.state, (e) => "error:" + e.name);',
              '  out.queryBattery = await navigator.permissions',
              '    .query({ name: "battery" }).then(',
              '      (s) => s.state, (e) => "error:" + e.name);',
              '  const list = async (api, method) => api',
              '    ? await api[method]().then(',
              '        (d) => "count:" + d.length,',
              '        (e) => "error:" + e.name)',
              '    : "absent";',
              '  out.usb = await list(navigator.usb, "getDevices");',
              '  out.hid = await list(navigator.hid, "getDevices");',
              '  out.serial = await list(navigator.serial, "getPorts");',
              '  out.bluetooth = await list(',
              '    navigator.bluetooth, "getDevices");',
              '  out.notification = typeof Notification === "function"',
              '    ? Notification.permission + ":" +',
              '      await Notification.requestPermission()',
              '    : "absent";',
              '  out.notificationCtor = await new Promise((done) => {',
              '    if (typeof Notification !== "function") {',
              '      done("absent"); return;',
              '    }',
              '    const n = new Notification("probe");',
              '    n.onerror = () => done("error");',
              '    n.onshow = () => done("shown");',
              '    setTimeout(() => done("timeout"), 2000);',
              '  });',
              '  postMessage(out);',
              '})().catch((e) => postMessage(',
              '  { fatal: String((e && e.message) || e) }));',
            ].join('\n');
            const w = new Worker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })));
            w.onmessage = (e) => { w.terminate(); resolve(e.data); };
            w.onerror = (e) => reject(new Error(e.message));
          }));
        assert.equal(worker.fatal, undefined,
          `the worker probe ran: ${JSON.stringify(worker)}`);
        // Chromium exposes no getBattery in a worker at all, and
        // it stays absent there; a browser that exposes it gets
        // the refusal.
        assert.ok(
          browserEngineName() === 'chromium'
            ? worker.battery === 'absent'
            : worker.battery === 'absent' ||
              worker.battery === 'error:NotAllowedError',
          `getBattery is absent or refused in the worker, got: ${worker.battery}`);
        assert.equal(worker.queryGeo, 'prompt',
          'a worker query never reads another site grant');
        assert.ok(
          worker.queryBattery === 'denied' ||
            worker.queryBattery === 'error:TypeError',
          `the worker battery query is denied, got: ${worker.queryBattery}`);
        for (const name of ['usb', 'hid', 'serial', 'bluetooth']) {
          assert.ok(
            worker[name] === 'absent' || worker[name] === 'count:0',
            `the worker ${name} list is empty, got: ${worker[name]}`);
        }
        assert.ok(
          worker.notification === 'absent' ||
            worker.notification === 'default:denied' ||
            worker.notification === 'denied:denied',
          `worker Notification is refused, got: ${worker.notification}`);
        assert.ok(
          worker.notificationCtor === 'absent' ||
            worker.notificationCtor === 'error',
          `a worker notification is never shown, got: ${worker.notificationCtor}`);
        assert.equal(await promptVisible(page), false,
          'no prompt for the worker probe');

        // A frame the embedding page denied geolocation to is
        // refused at once: no shell prompt the native call could
        // only refuse after an Allow.
        await frame.evaluate(() => {
          window.__childLoaded = new Promise((resolve) => {
            const el = document.createElement('iframe');
            el.id = 'denied-frame';
            el.setAttribute('allow', "geolocation 'none'");
            el.addEventListener('load', () => resolve(true));
            el.src = '/';
            document.body.appendChild(el);
          });
        });
        await frame.evaluate(() => window.__childLoaded);
        // The fixture home page embeds its own frame; the denied
        // frame is the one that loaded the home page again.
        let child = null;
        for (const candidate of frame.childFrames()) {
          const title = await candidate.evaluate(
            () => document.title).catch(() => null);
          if (title === 'Target Home') child = candidate;
        }
        assert.ok(child, 'the nested frame loaded through the proxy');
        const childOutcome = await child.evaluate(() => new Promise(
          (resolve) => {
            navigator.geolocation.getCurrentPosition(
              () => resolve('granted'),
              (err) => resolve('error:' + err.code));
          }));
        assert.equal(childOutcome, 'error:1',
          'a delegation-denied frame is refused geolocation');
        assert.equal(
          await child.evaluate(() => navigator.permissions
            .query({ name: 'geolocation' }).then(
              (status) => status.state,
              (err) => 'error:' + err.name)),
          'denied', 'its query answer is denied');
        assert.equal(await promptVisible(page), false,
          'no prompt for a delegation-denied request');
      });
    });
  });

  it('PERM-T15: the prompt hides behind another tab and returns unanswered', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T15', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        const title = await waitForPrompt(page);
        assert.ok(title.includes('camera'), `prompt names the camera: ${title}`);

        // Alt+T opens a New Tab in front; the prompt does not
        // stand over it, and the asking tab carries the badge.
        await page.keyboard.press('Alt+t');
        await waitForTabCount(page, 2);
        await page.ui.waitForFunction(
          () => document.getElementById('permission-backdrop').hidden,
          null,
          { timeout: 15000, polling: 100 },
        );
        let tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the New Tab is in front');
        assert.match(
          await page.ui.evaluate(() => document
            .querySelector('.tab:nth-child(1) .tab-hit')
            .getAttribute('aria-label')),
          /1 permission request waiting/,
          'the asking tab shows the waiting badge');
        assert.equal(await frame.evaluate(() => window.__perm), 'pending',
          'hiding does not answer the request');

        // Coming back shows the same prompt again; answering it
        // there settles the original request.
        await page.click('.tab:nth-child(1)');
        const titleAgain = await waitForPrompt(page);
        assert.equal(titleAgain, title);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        assert.doesNotMatch(
          await page.ui.evaluate(() => document
            .querySelector('.tab:nth-child(1) .tab-hit')
            .getAttribute('aria-label')),
          /permission request waiting/);
      });
    });
  });

  it('PERM-T16: on a low screen the overflowing prompt text is a keyboard-scrollable Tab stop', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: {
        permissions: ['camera'],
        viewport: { width: 380, height: 240 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T16', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        // One feature, so no checkbox stands in the scrolling
        // text: the text overflows its room, focus starts on
        // Block below it, and the consequences stand below the
        // fold. The region itself is the stop that reaches them.
        const low = await page.ui.evaluate(() => {
          const s = document.querySelector('.permission-scroll');
          return {
            overflow: s.scrollHeight > s.clientHeight,
            tabIndex: s.tabIndex,
            active: document.activeElement.id,
          };
        });
        assert.deepEqual(low, {
          overflow: true, tabIndex: 0, active: 'permission-block',
        });
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.ui.evaluate(() =>
          document.activeElement.className), 'permission-scroll',
        'Shift+Tab from Block lands on the scrolling text');
        await page.keyboard.press('End');
        await page.ui.waitForFunction(() => {
          const s = document.querySelector('.permission-scroll');
          return s.scrollTop >= s.scrollHeight - s.clientHeight - 1;
        }, null, { timeout: 10000, polling: 100 });
        const scrolled = await page.ui.evaluate(() => {
          const s = document.querySelector('.permission-scroll');
          const c = document.getElementById('permission-consequences')
            .getBoundingClientRect();
          return {
            atEnd: s.scrollTop >= s.scrollHeight - s.clientHeight - 1,
            consequencesInView: c.bottom <= innerHeight,
          };
        });
        assert.deepEqual(scrolled,
          { atEnd: true, consequencesInView: true },
          'End scrolls the consequences into view');
        const stops = [];
        for (let i = 0; i < 4; i++) {
          stops.push(await page.ui.evaluate(() =>
            document.activeElement.id || document.activeElement.className));
          await page.keyboard.press('Tab');
        }
        assert.deepEqual(stops,
          ['permission-scroll', 'permission-block',
            'permission-always', 'permission-allow'],
          'the low-screen Tab order follows the visual order');
        // At a height where the whole text fits, the region is
        // no stop: the cycle is the answer buttons alone.
        await page.setViewportSize({ width: 900, height: 800 });
        // Focus stands on the scroll region from the low
        // screen; one Tab leaves it and re-judges the overflow.
        await page.keyboard.press('Tab');
        const stopsNormal = [];
        for (let i = 0; i < 4; i++) {
          stopsNormal.push(await page.ui.evaluate(() =>
            document.activeElement.id || document.activeElement.className));
          await page.keyboard.press('Tab');
        }
        assert.ok(!stopsNormal.includes('permission-scroll'),
          `no scroll stop when the text fits: ${stopsNormal.join(' -> ')}`);
        assert.equal(await page.ui.evaluate(() =>
          document.querySelector('.permission-scroll').tabIndex), -1);
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
      });
    });
  });

  it('PERM-T17: unprompted query answers, badging, policy enumeration, capability queries', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T17', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const q = (name) => navigator.permissions.query({ name }).then(
            (status) => status.state,
            (err) => 'error:' + err.name);
          const result = {};
          result.persistedBefore = await navigator.storage.persisted();
          result.queryPersistent = await q('persistent-storage');
          result.persist = await navigator.storage.persist();
          result.persistedAfter = await navigator.storage.persisted();
          result.queryPersistentAfter = await q('persistent-storage');
          result.queryEncryptedMedia = await q('encrypted-media');
          result.queryWakeLock = await q('screen-wake-lock');
          result.querySpeaker = await q('speaker-selection');
          result.queryPasskey = await q('publickey-credentials-get');
          result.setAppBadge = typeof navigator.setAppBadge === 'function'
            ? await navigator.setAppBadge(5).then(
              () => 'resolved', (err) => 'error:' + err.name)
            : 'absent';
          result.setAppBadgeBad = typeof navigator.setAppBadge === 'function'
            ? await navigator.setAppBadge(Symbol('x')).then(
              () => 'resolved', (err) => 'error:' + err.name)
            : 'absent';
          result.clearAppBadge = typeof navigator.clearAppBadge === 'function'
            ? await navigator.clearAppBadge().then(
              () => 'resolved', (err) => 'error:' + err.name)
            : 'absent';
          const policy = document.featurePolicy || document.permissionsPolicy;
          result.allowedFeatures = policy &&
            typeof policy.allowedFeatures === 'function'
            ? policy.allowedFeatures() : null;
          result.allowsBattery = policy &&
            typeof policy.allowsFeature === 'function'
            ? policy.allowsFeature('battery') : null;
          result.clientCapabilities =
            typeof PublicKeyCredential === 'function' &&
            typeof PublicKeyCredential.getClientCapabilities === 'function'
              ? Object.keys(
                await PublicKeyCredential.getClientCapabilities()).length
              : 'absent';
          result.conditionalMediation =
            typeof PublicKeyCredential === 'function' &&
            typeof PublicKeyCredential
              .isConditionalMediationAvailable === 'function'
              ? await PublicKeyCredential.isConditionalMediationAvailable()
              : 'absent';
          return result;
        });
        // 'granted' for persistent storage is the browser's word
        // for storage actually persisted: the query follows
        // persisted(), before and after persist() is asked, and
        // persist() itself runs without a shell prompt.
        assert.equal(out.queryPersistent,
          out.persistedBefore ? 'granted' : 'prompt',
          `persistent-storage query follows persisted(): ${JSON.stringify(out)}`);
        assert.equal(out.queryPersistentAfter,
          out.persistedAfter ? 'granted' : 'prompt',
          'persistent-storage query still follows persisted() after persist()');
        assert.equal(typeof out.persist, 'boolean',
          'persist() answers natively without a prompt');
        // The identifying form prompts and a query cannot name a
        // form, so no blanket granted stands for encrypted media
        // in a fresh shell; a wake lock and speaker selection,
        // which never prompt, answer granted.
        assert.equal(out.queryEncryptedMedia, 'prompt',
          'encrypted-media query is not a blanket granted');
        assert.equal(out.queryWakeLock, 'granted',
          'screen-wake-lock query answers granted');
        assert.equal(out.querySpeaker, 'granted',
          'speaker-selection query answers granted');
        assert.equal(await promptVisible(page), false,
          'no prompt for the unprompted queries');
        if (expectApi('navigator.setAppBadge',
          out.setAppBadge !== 'absent', ['chromium'])) {
          assert.equal(out.setAppBadge, 'resolved',
            'setAppBadge resolves without badging the shell');
          assert.equal(out.setAppBadgeBad, 'error:TypeError',
            'setAppBadge still refuses a value WebIDL refuses');
          assert.equal(out.clearAppBadge, 'resolved',
            'clearAppBadge resolves without badging the shell');
        }
        if (out.allowedFeatures !== null) {
          for (const feature of ['camera', 'geolocation', 'encrypted-media']) {
            assert.ok(out.allowedFeatures.includes(feature),
              `allowedFeatures lists the delegated ${feature}`);
          }
          for (const feature of ['battery', 'accelerometer', 'ch-ua']) {
            assert.ok(!out.allowedFeatures.includes(feature),
              `allowedFeatures does not list the denied ${feature}`);
          }
          assert.equal(out.allowsBattery, false,
            'allowsFeature answers for a denied feature');
        }
        if (expectApi('PublicKeyCredential.getClientCapabilities',
          out.clientCapabilities !== 'absent', ['chromium'])) {
          assert.ok(out.clientCapabilities > 0,
            'capability queries answer natively');
          assert.equal(typeof out.conditionalMediation, 'boolean',
            'conditional mediation answers natively');
          assert.equal(out.queryPasskey, 'denied',
            'the ceremony query still answers denied');
        }
      });
    });
  });
});
