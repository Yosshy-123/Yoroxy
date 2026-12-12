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

/**
 * Answers the prompt with 'block', 'always', or 'allow' and waits until
 * it has closed.
 */
export async function decide(page, choice) {
  const selector = BUTTONS[choice];
  if (!selector) throw new Error(`unknown permission choice ${JSON.stringify(choice)}`);
  await page.ui.waitForSelector('#permission-dialog', { state: 'visible', timeout: 15000 });
  if (choice !== 'block') {
    // Poll on a timer, not requestAnimationFrame: a backgrounded or
    // occluded page may not paint, and rAF polling would then never
    // observe the guard lifting even though it has.
    await page.ui.waitForFunction(
      (sel) => !document.querySelector(sel).hasAttribute('aria-disabled'),
      selector,
      { timeout: 15000, polling: 100 }
    );
  }
  await page.ui.click(selector);
  await page.ui.waitForFunction(
    () => document.getElementById('permission-backdrop').hidden,
    null,
    { timeout: 15000, polling: 100 }
  );
}
