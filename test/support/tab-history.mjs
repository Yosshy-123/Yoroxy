/*
 * Helpers shared by the tab-history spec files (split so each
 * file fits the runner's per-file budget): running a scenario in
 * the real container and in the launcher's injected window, and
 * reading / waiting on the active tab's history position.
 */
import { withFailureArtifacts } from './failure-artifacts.mjs';
import { loadFixturePath, withShellTest } from './shell.mjs';

/* Runs `fn(page, env)` in the real container and in the launcher's injected window. */
const MODES = [
  { name: 'container', injected: false },
  { name: 'injected', injected: true },
];

export async function inEachMode(testId, fn, opts = {}) {
  for (const mode of MODES) {
    await withShellTest({ injected: mode.injected, ...opts }, async (page, env) => {
      await withFailureArtifacts(`${testId}-${mode.name}`, page, () => fn(page, env, mode.name));
    });
  }
}

export const state = (page) =>
  page.evaluate(() => {
    const t = window.Yoroxy.shell.tabs.getActive();
    return { url: t.url, back: t.canGoBack, forward: t.canGoForward, loading: t.loadState === 'loading' };
  });

export const atUrl = (page, url) =>
  page.waitForFunction(
    (u) => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t.url === u && t.loadState !== 'loading';
    },
    url,
    { timeout: 15000, polling: 100 }
  );

export const clickBack = (page) => page.click('#back-btn');
export const clickForward = (page) => page.click('#forward-btn');

export async function goTo(page, fixtureBase, path) {
  await loadFixturePath(page, fixtureBase, path);
  await atUrl(page, fixtureBase + path);
}

