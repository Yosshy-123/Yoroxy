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
});
