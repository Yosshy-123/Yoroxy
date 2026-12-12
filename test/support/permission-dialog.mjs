/*
 * Driving the site-permission prompt from tests. The prompt lives in the
 * UI frame; Allow and Always allow stay unresponsive for a short guard
 * interval after it appears (aria-disabled), so decide() waits that out
 * for grant choices instead of clicking into the guard. Block answers
 * at once.
 */

const BUTTONS = {
  block: '#permission-block',
  always: '#permission-always',
  allow: '#permission-allow',
};

/** Waits for the prompt and returns its title text. */
export async function waitForPrompt(page, timeout = 15000) {
  await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout });
  return page.ui.textContent('#permission-title');
}

/** Whether the prompt is currently on screen. */
export function promptVisible(page) {
  return page.ui.evaluate(() => !document.getElementById('permission-backdrop').hidden);
}

/*
 * Answers the prompt on screen with 'block', 'always', or 'allow', and
 * resolves once that prompt is gone: the backdrop hidden, or the next
 * queued prompt in its place.
 *
 * The prompt is identified by its text, and the answer is retried until
 * that text leaves the screen. A single click is not proof of an answer:
 * a granting click that lands inside the guard interval is dropped by
 * design, and a prompt that replaces the one being answered re-arms the
 * guard under the click. Likewise the guard is not waited out on the
 * aria-disabled reflection alone: the interval runs from when the prompt
 * was shown, which is before it could first be observed here, so a
 * reflection that still reads guarded well past the interval does not
 * hold the click back.
 */
export async function decide(page, choice) {
  const selector = BUTTONS[choice];
  if (!selector) throw new Error(`unknown permission choice ${JSON.stringify(choice)}`);
  await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });

  const snapshot = () =>
    page.ui.evaluate((sel) => ({
      hidden: document.getElementById('permission-backdrop').hidden,
      text:
        document.getElementById('permission-title').textContent +
        '\n' +
        document.getElementById('permission-desc').textContent,
      guarded: document.querySelector(sel).hasAttribute('aria-disabled'),
    }), selector);

  const deadline = Date.now() + 30000;
  let target = null; // text of the prompt being answered
  let targetSince = 0; // when that prompt was first observed
  let last = null;
  let lastClickError = null;
  while (Date.now() < deadline) {
    last = await snapshot();
    if (last.hidden) return;
    if (target === null) {
      target = last.text;
      targetSince = Date.now();
    } else if (last.text !== target) {
      return; // answered; the next queued prompt is on screen
    }
    if (choice === 'block' || !last.guarded || Date.now() - targetSince > 1500) {
      try {
        // A click waits for aria-disabled to lift as part of its
        // actionability checks, so the past-the-interval fallback has
        // to bypass those checks to reach the button at all.
        await page.ui.click(selector, { timeout: 5000, force: last.guarded });
        lastClickError = null;
      } catch (err) {
        lastClickError = err;
      }
      // Give the answer a moment to take effect before clicking again:
      // poll for this prompt to leave the screen.
      const settleDeadline = Math.min(deadline, Date.now() + 2000);
      while (Date.now() < settleDeadline) {
        last = await snapshot();
        if (last.hidden || last.text !== target) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } else {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(
    `decide(${JSON.stringify(choice)}) never answered the prompt: ` +
      `last state ${JSON.stringify(last)}` +
      (lastClickError ? `, last click failed: ${lastClickError.message}` : '')
  );
}
