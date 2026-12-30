/*
 * Helpers shared by the tab-history spec files (split so each
 * file fits the runner's per-file budget): running a scenario in
 * the real container and in the launcher's injected window, and
 * reading / waiting on the active tab's history position.
 */
import { withFailureArtifacts } from './failure-artifacts.mjs';
import { loadFixturePath, withShellTest } from './shell.mjs';

/*
 * Runs `fn(page, env, mode)` in the real container and in the
 * launcher's injected window. The caller names both runs'
 * failure artifacts as literals in the mode entries
 * ({ injected, failureArtifact } for each), so R-STR-05
 * claims each name where it stands instead of a name built
 * here from a test ID landing on a literal elsewhere unseen.
 */
export async function inEachMode(modes, fn, opts = {}) {
  for (const mode of modes) {
    await withShellTest({ injected: mode.injected, ...opts }, async (page, env) => {
      await withFailureArtifacts(mode.failureArtifact, page,
        () => fn(page, env, mode.injected ? 'injected' : 'container'));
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

