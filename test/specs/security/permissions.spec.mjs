/*
 * Site-permission prompt hardening, beyond the basic prompt / Always
 * allow / Settings-removal flow in SEC-T7d:
 *
 *   PERM-T1  the features a getUserMedia call is judged on are the ones
 *            it asked for when the prompt was shown; mutating the
 *            constraints object while the prompt is up cannot add a
 *            feature the user never saw.
 *   PERM-T2  setSinkId is gated like selectAudioOutput, and a Block
 *            puts it in the block cooldown like any other feature.
 *   PERM-T3  navigator.permissions.query answers 'prompt' for gated
 *            features, never the browser's proxy-origin state.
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

  it('PERM-T2: setSinkId asks before it runs', async () => {
    covers('PERM-T2', ['SECURITY-SITE-PERMISSIONS']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const askSink = () => frame.evaluate(() => {
          window.__perm = 'pending';
          window.__audio = window.__audio || document.createElement('audio');
          window.__audio.setSinkId('no-such-device').then(
            () => { window.__perm = 'granted'; },
            (err) => { window.__perm = err && err.name; },
          );
        });

        // Allowed, the call reaches the native implementation, which
        // refuses the nonexistent device on its own terms.
        await askSink();
        const title = await waitForPrompt(page);
        assert.ok(/audio output|speaker/i.test(title), `prompt names the output device: ${title}`);
        await decideChecked(page, 'allow');
        const allowedOutcome = await waitPerm(frame);
        assert.ok(
          allowedOutcome === 'NotFoundError' || allowedOutcome === 'SecurityError',
          `allowed setSinkId reaches the native call, got: ${allowedOutcome}`,
        );
        assert.equal(await frame.evaluate(() => window.__audio.sinkId), '', 'sinkId is unchanged');

        await askSink();
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError', 'blocked setSinkId is refused');
        assert.equal(await frame.evaluate(() => window.__audio.sinkId), '', 'sinkId is unchanged');

        // The Block starts the cooldown: asking again at once is
        // refused without a prompt.
        await askSink();
        assert.equal(await waitPerm(frame), 'NotAllowedError', 'the cooldown refuses without asking');
        assert.equal(await promptVisible(page), false, 'no prompt during the cooldown');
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

        // Even after Always allow for this site, the answer stays
        // 'prompt': the shell, not the browser state, decides at
        // request time.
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
        assert.equal(await query('geolocation'), 'prompt', 'still prompt after Always allow');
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
});
