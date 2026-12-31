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

// Names the in-page click watch of one decide() call (see decide),
// so a watch an earlier call could not remove is replaced, not read
// as this call's.
let decideWatchSeq = 0;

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
 * resolves once that prompt is gone after a click that landed on it:
 * the backdrop hidden, or the next queued prompt in its place. A
 * prompt that leaves the screen without such a click - withdrawn,
 * expired, or replaced, even by a prompt with exactly the same title
 * and description - is not an answer and throws, so a test cannot
 * pass on a decision nobody made, and an identical successor is left
 * for the caller's next decide() instead of being answered here.
 *
 * Which prompt is being answered is judged by identity, not text:
 * show() in ui/permission-dialog.js rebuilds the Always allow note
 * element (.permission-always-note) for every prompt it shows, so
 * that element's identity is the prompt's generation. The first
 * snapshot captures it, and a watch in the interface document records
 * each click that reaches the chosen button while that generation
 * still stands visible (and, for a granting choice, with a feature
 * still checked, the state in which a granting click is dropped
 * however long the prompt has stood). Only a departure after such a
 * recorded click counts as the answer: a click dispatched after the
 * prompt was withdrawn reaches no visible button, and one dispatched
 * after a replacement lands on the successor's generation, so
 * neither is recorded, and the departure that follows throws instead
 * of passing. A recorded click after which the same generation still
 * stands in a snapshot demonstrably did not answer (the prompt hides
 * synchronously when an answer takes effect), so it stops counting
 * from that snapshot on.
 *
 * The guard itself is judged by the clock, not by its aria-disabled
 * reflection: the interval (750ms, ACTIVATION_GUARD_MS in
 * common/config.js) runs from when the prompt was shown, which is
 * before it could first be observed here, while the reflection is
 * lifted by a timer in the interface document and can lag far behind
 * the interval when that document's timers are throttled or starved
 * under parallel load. So a granting choice is clicked once the
 * reflection reads unguarded, or once this generation has been
 * observed for well past the interval (1500ms here) with at least
 * one feature still checked - by then the real guard has provably
 * lifted, whatever the reflection still says. That past-the-interval
 * click is forced past Playwright's actionability checks, which wait
 * on the aria-disabled reflection itself; it counts as the answer
 * only through the recorded-click proof above, exactly like an
 * unforced click, so a lagging reflection does not stall the answer
 * and a forced click that never landed on this generation does not
 * fake one. With every feature unchecked a granting click is
 * dropped however long the prompt has stood, so that state is waited
 * out (and reported at the deadline with the click attempts and the
 * guarded history), never forced past. The retry loop keeps
 * answering until a recorded click is followed by the prompt
 * leaving, or the deadline reports the prompt state.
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
  const watchToken = ++decideWatchSeq;

  // The first snapshot installs the click watch described above,
  // capturing the generation then on screen; installing it here,
  // rather than in a separate evaluate, keeps a snapshot that throws
  // (the interface frame mid-navigation, say) on the retry path
  // below instead of failing decide() before it starts.
  const snapshot = () =>
    page.ui.evaluate(({ sel, granting, token }) => {
      const marker = () =>
        document.querySelector('#permission-always .permission-always-note');
      const boxes = () =>
        [...document.querySelectorAll(
          '.permission-feature-choice input[type="checkbox"]')];
      let watch = window.__yoroxyPermissionDecide;
      if (!watch || watch.token !== token) {
        if (watch) document.removeEventListener('click', watch.listener, true);
        watch = { token, marker: marker(), landedClicks: 0, listener: null };
        watch.listener = (ev) => {
          const btn = document.querySelector(sel);
          if (!btn || !btn.contains(ev.target)) return;
          if (document.getElementById('permission-backdrop').hidden) return;
          if (marker() !== watch.marker) return;
          const checked = boxes();
          if (granting && checked.length &&
              !checked.some((box) => box.checked)) return;
          watch.landedClicks++;
        };
        document.addEventListener('click', watch.listener, true);
        window.__yoroxyPermissionDecide = watch;
      }
      return {
        hidden: document.getElementById('permission-backdrop').hidden,
        text:
          document.getElementById('permission-title').textContent +
          '\n' +
          document.getElementById('permission-desc').textContent,
        guarded: document.querySelector(sel).hasAttribute('aria-disabled'),
        // Which feature checkboxes stand checked, so a failure state
        // shows whether an allowing answer could cover anything.
        checkboxes: boxes().map((box) => box.checked),
        samePrompt: marker() === watch.marker,
        landedClicks: watch.landedClicks,
      };
    }, { sel: selector, granting: choice !== 'block', token: watchToken });

  const startedAt = Date.now();
  const deadline = startedAt + 30000;
  let target = null; // text of the prompt being answered
  let targetSince = 0; // when that generation was first observed
  // Landed clicks recorded up to the last snapshot that showed this
  // generation still standing, or up to the start of the click
  // attempt in flight: a departure counts as the answer only when
  // the watch has recorded a landed click past this count.
  let landedBaseline = 0;
  let clickAttempts = 0;
  // Guarded-state transitions as [ms since decide() started, guarded],
  // so a failure shows whether the guard ever lifted, and when.
  const guardedHistory = [];
  let last = null;
  let lastClickError = null;
  let lastSnapshotError = null;
  const diagnostics = () =>
    `click attempts ${clickAttempts}, guarded history ${JSON.stringify(guardedHistory)}, ` +
    `last state ${JSON.stringify(last)}` +
    (lastClickError ? `, last click failed: ${lastClickError.message}` : '') +
    (lastSnapshotError ? `, last snapshot failed: ${lastSnapshotError.message}` : '');
  const leftUnanswered = (how) => new Error(
    `decide(${JSON.stringify(choice)}) did not answer the prompt: it ${how} ` +
      `before any click landed (withdrawn or expired, not answered); ` +
      diagnostics()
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
      if (!last.hidden &&
          (guardedHistory.length === 0 ||
           guardedHistory[guardedHistory.length - 1][1] !== last.guarded)) {
        guardedHistory.push([Date.now() - startedAt, last.guarded]);
      }
      return true;
    } catch (err) {
      lastSnapshotError = err;
      return false;
    }
  };
  try {
    while (Date.now() < deadline) {
      if (!await trySnapshot()) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      if (last.hidden || !last.samePrompt ||
          (target !== null && last.text !== target)) {
        // Gone, or a successor in its place: the answer only when the
        // watch recorded a click landing on this generation.
        if (last.landedClicks > landedBaseline) return;
        throw leftUnanswered(last.hidden && last.samePrompt
          ? 'left the screen'
          : 'was replaced by another prompt');
      }
      if (target === null) {
        target = last.text;
        targetSince = Date.now();
      }
      // This generation still stands, so every landed click recorded
      // so far was dropped; none of them makes a later departure an
      // answer.
      landedBaseline = last.landedClicks;
      // Past the guard interval by the clock (see the header note),
      // with a feature still checked for a granting answer to cover:
      // the reflection may lag, the real guard cannot still be running.
      const noneChecked = last.checkboxes.length > 0 &&
        !last.checkboxes.some(Boolean);
      const guardLiftedByClock = Date.now() - targetSince > 1500 &&
        !noneChecked;
      if (choice === 'block' || !last.guarded || guardLiftedByClock) {
        clickAttempts++;
        try {
          // A click waits for aria-disabled to lift as part of its
          // actionability checks, so clicking past a lagging
          // reflection has to bypass those checks to reach the
          // button at all.
          await page.ui.click(selector, { timeout: 5000, force: last.guarded });
          lastClickError = null;
        } catch (err) {
          lastClickError = err;
        }
        // Give the answer a moment to take effect before clicking again:
        // poll for this prompt to leave the screen. Only a click the
        // watch recorded landing on this generation makes that
        // departure an answer - including one Playwright reports as
        // failed after it landed - and a departure with no such record
        // is judged unanswered by the outer loop.
        const settleDeadline = Math.min(deadline, Date.now() + 2000);
        while (Date.now() < settleDeadline) {
          if (!await trySnapshot()) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            continue;
          }
          if (last.hidden || !last.samePrompt || last.text !== target) {
            if (last.landedClicks > landedBaseline) return;
            break;
          }
          // This generation still stands after the click: that click
          // did not answer it, so a later departure is not taken as
          // its answer. (Snapshots failing through the poll prove
          // nothing either way, so the record keeps counting then,
          // until a snapshot shows the generation standing or gone.)
          landedBaseline = last.landedClicks;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } else {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error(
      `decide(${JSON.stringify(choice)}) never answered the prompt: ` +
        diagnostics()
    );
  } finally {
    await page.ui.evaluate((token) => {
      const watch = window.__yoroxyPermissionDecide;
      if (watch && watch.token === token) {
        document.removeEventListener('click', watch.listener, true);
        delete window.__yoroxyPermissionDecide;
      }
    }, watchToken).catch(() => { /* the page went away; nothing to clear */ });
  }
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

