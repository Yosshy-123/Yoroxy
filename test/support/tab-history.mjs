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
 * The mode list must name both runs: an empty, single, or
 * duplicated list would run the scenario in fewer shapes
 * than the test claims - an empty one in none at all, and
 * pass - and an `injected` in opts would override every
 * mode's own, running one shape twice under both names.
 */
export async function inEachMode(modes, fn, opts = {}) {
  if (!Array.isArray(modes) || modes.length !== 2 ||
      new Set(modes.map((mode) => mode?.injected)).size !== 2 ||
      !modes.every((mode) => typeof mode?.injected === 'boolean')) {
    throw new Error(
      'inEachMode modes must name both runs, one { injected: false } ' +
      'and one { injected: true } entry');
  }
  if (Object.hasOwn(opts, 'injected')) {
    throw new Error(
      'inEachMode opts must not carry injected; the mode entries name it');
  }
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

