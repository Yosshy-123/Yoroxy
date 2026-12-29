/*
 * Driving the site-permission prompt from tests. The prompt lives in the
 * UI frame; Allow and Always allow stay unresponsive for a short guard
 * interval after it appears (aria-disabled), so decide() waits that out
 * for grant choices instead of clicking into the guard. Block answers
 * at once.
 */
import assert from 'node:assert/strict';
import { browserEngineName } from './browser.mjs';

const BUTTONS = {
  block: '#permission-block',
  always: '#permission-always',
  allow: '#permission-allow',
};

/** Waits for the prompt and returns its title text. */
export async function waitForPrompt(page) {
  await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });
  return page.ui.textContent('#permission-title');
}

/** Whether the prompt is currently on screen. */
export function promptVisible(page) {
  return page.ui.evaluate(() => !document.getElementById('permission-backdrop').hidden);
}

/*
 * Answers the prompt on screen with 'block', 'always', or 'allow', and
 * resolves once that prompt is gone after a click on the choice: the
 * backdrop hidden, or the next queued prompt in its place. A prompt
 * that leaves the screen before any click lands - withdrawn, expired,
 * or replaced - is not an answer and throws, so a test cannot pass on
 * a decision nobody made. (A withdrawal racing a click that did land
 * is indistinguishable from the answer taking effect; that residue
 * is accepted.)
 *
 * The prompt is identified by its text, and the answer is retried until
 * that text leaves the screen. That identification has a limit: a
 * queued prompt with exactly the same title and description as the
 * one just answered is indistinguishable from it here, so decide()
 * keeps answering until the text changes or the backdrop hides -
 * which also answers that identical successor with the same choice.
 * Callers that queue identical prompts and need different answers
 * for them cannot use decide() to tell them apart. A single click is not proof of an answer:
 * a granting click that lands inside the guard interval is dropped by
 * design, and a prompt that replaces the one being answered re-arms the
 * guard under the click. Likewise the guard is not waited out on the
 * aria-disabled reflection alone: the interval runs from when the prompt
 * was shown, which is before it could first be observed here, so a
 * reflection that still reads guarded well past the interval does not
 * hold the click back. That past-the-interval click is forced past
 * Playwright's actionability checks, but it is not counted as the
 * answer: while the reflection reads guarded, the click may equally
 * have been dropped by a guard that had not actually lifted, so a
 * prompt that then leaves the screen is reported unanswered rather
 * than passed on a decision that may never have been made. The
 * retry loop keeps answering until an unguarded click lands or the
 * deadline reports the prompt state.
 */
export async function decide(page, choice) {
  // hasOwn, not a plain lookup: BUTTONS['constructor'] is inherited
  // from Object.prototype and truthy, so a plain lookup would accept
  // it as a selector and fail later inside the page instead.
  if (!Object.hasOwn(BUTTONS, choice)) {
    throw new Error(`unknown permission choice ${JSON.stringify(choice)}`);
  }
  const selector = BUTTONS[choice];
  await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });

  const snapshot = () =>
    page.ui.evaluate((sel) => ({
      hidden: document.getElementById('permission-backdrop').hidden,
      text:
        document.getElementById('permission-title').textContent +
        '\n' +
        document.getElementById('permission-desc').textContent,
      guarded: document.querySelector(sel).hasAttribute('aria-disabled'),
      // Which feature checkboxes stand checked, so a failure state
      // shows whether an allowing answer could cover anything.
      checkboxes: [...document.querySelectorAll('.permission-feature-choice input[type="checkbox"]')]
        .map((box) => box.checked),
    }), selector);

  const deadline = Date.now() + 30000;
  let target = null; // text of the prompt being answered
  let targetSince = 0; // when that prompt was first observed
  let clicked = false; // an unguarded click on the choice has landed
  let last = null;
  let lastClickError = null;
  let lastSnapshotError = null;
  const leftUnanswered = (how) => new Error(
    `decide(${JSON.stringify(choice)}) did not answer the prompt: it ${how} ` +
      `before any click landed (withdrawn or expired, not answered); ` +
      `last state ${JSON.stringify(last)}` +
      (lastClickError ? `, last click failed: ${lastClickError.message}` : '') +
      (lastSnapshotError ? `, last snapshot failed: ${lastSnapshotError.message}` : '')
  );
  // A snapshot that throws (the interface frame mid-navigation, say)
  // is retried like a failed click, not propagated as the answer's
  // failure: the prompt may still be there to answer, and if it
  // never becomes readable the deadline error names the snapshot
  // failure alongside the last state actually seen.
  const trySnapshot = async () => {
    try {
      last = await snapshot();
      lastSnapshotError = null;
      return true;
    } catch (err) {
      lastSnapshotError = err;
      return false;
    }
  };
  while (Date.now() < deadline) {
    if (!await trySnapshot()) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    if (last.hidden) {
      if (clicked) return;
      throw leftUnanswered('left the screen');
    }
    if (target === null) {
      target = last.text;
      targetSince = Date.now();
    } else if (last.text !== target) {
      if (clicked) return; // answered; the next queued prompt is on screen
      throw leftUnanswered('was replaced by another prompt');
    }
    if (choice === 'block' || !last.guarded || Date.now() - targetSince > 1500) {
      try {
        // A click waits for aria-disabled to lift as part of its
        // actionability checks, so the past-the-interval fallback has
        // to bypass those checks to reach the button at all.
        const wasGuarded = last.guarded;
        await page.ui.click(selector, { timeout: 5000, force: wasGuarded });
        // A guarded (forced) click may have been dropped by the
        // guard itself; only an unguarded click counts as the
        // answer (see the header note).
        if (!wasGuarded) clicked = true;
        lastClickError = null;
      } catch (err) {
        lastClickError = err;
      }
      // Give the answer a moment to take effect before clicking again:
      // poll for this prompt to leave the screen. Only a landed click
      // makes that departure an answer; after a failed click the
      // outer loop judges the departure as unanswered.
      const settleDeadline = Math.min(deadline, Date.now() + 2000);
      while (Date.now() < settleDeadline) {
        if (!await trySnapshot()) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        if (last.hidden || last.text !== target) {
          if (clicked) return;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } else {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(
    `decide(${JSON.stringify(choice)}) never answered the prompt: ` +
      `last state ${JSON.stringify(last)}` +
      (lastClickError ? `, last click failed: ${lastClickError.message}` : '') +
      (lastSnapshotError ? `, last snapshot failed: ${lastSnapshotError.message}` : '')
  );
}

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
export async function decideChecked(page, choice) {
  await page.bringToFront().catch(() => {});
  try {
    await decide(page, choice);
  } catch (err) {
    let timer;
    const state = await Promise.race([
      page.ui.evaluate(() => ({
        backdropHidden: document.getElementById('permission-backdrop')?.hidden,
        allowAriaDisabled: document.getElementById('permission-allow')?.getAttribute('aria-disabled'),
        alwaysAriaDisabled: document.getElementById('permission-always')?.getAttribute('aria-disabled'),
        title: document.getElementById('permission-title')?.textContent,
        checkboxes: [...document.querySelectorAll('.permission-feature-choice input[type="checkbox"]')]
          .map((box) => box.checked),
        visibility: document.visibilityState,
        hasFocus: document.hasFocus(),
      })).catch((e) => ({ evaluateError: String(e) })),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ evaluateError: 'timed out' }), 5000);
      }),
    ]).finally(() => clearTimeout(timer));
    err.message += `; prompt state at failure: ${JSON.stringify(state)}`;
    throw err;
  }
}

/*
 * An API the current engine does not have is an expected absence,
 * stated per engine, never a silent skip: if an engine gains (or
 * loses) the API, this fails and the prompted-form check below
 * starts (or stops) running on purpose, instead of the coverage
 * changing unnoticed. Returns whether the API is present.
 */
export function expectApi(name, present, engines) {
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
export const FAKE_MEDIA = browserEngineName() === 'chromium'
  ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
  : [];

/** Starts a getUserMedia call in the frame; outcome lands in window.__perm. */
export function askMedia(frame, constraintsSource) {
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

export function waitPerm(frame, timeout = 15000) {
  return frame.waitForFunction(() => window.__perm !== 'pending', null, { timeout, polling: 100 })
    .then(() => frame.evaluate(() => window.__perm));
}

