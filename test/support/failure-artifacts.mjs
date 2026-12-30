/*
 * On test failure, saves a screenshot, the current tab list, and the
 * page logs collected by shell.mjs (console errors/warnings and
 * pageerrors, attached to the page as page.testLogs) next to the
 * test's name under test/reports/failures/<test-name>/, then rethrows.
 * Wrap the body of an `it(...)` in this to get automatic failure artifacts
 * without every test having to remember to do it.
 *
 * The artifact directory's components must each be a real
 * directory where one stands: mkdir recursive accepts a symlink
 * to a directory as the directory it names, so without the
 * check a planted link at reports/, failures/ or the test's own
 * directory would land the screenshot and state outside the
 * tree. A component that is not there yet is the mkdir's to
 * create.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const reportsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../reports');
const reportsDir = path.join(reportsRoot, 'failures');

/** File-name-safe form of a test/screenshot name (also keeps paths inside their directory).
 * A name with no slug characters at all stands as 'unnamed', so its
 * artifacts land in a directory of their own instead of the failures
 * root every such name would share. */
export function slug(name) {
  return name.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'unnamed';
}

export async function withFailureArtifacts(name, page, fn) {
  try {
    return await fn();
  } catch (err) {
    try {
      const slugName = slug(name);
      const dir = path.join(reportsDir, slugName);
      // Judged before the mkdir (header comment), outermost
      // first, so a refused component is named as it stands.
      for (const [component, label] of [
        [reportsRoot, 'test/reports'],
        [reportsDir, 'test/reports/failures'],
        [dir, `test/reports/failures/${slugName}`],
      ]) {
        let stat;
        try {
          stat = await fs.lstat(component);
        } catch (err) {
          if (err.code === 'ENOENT') continue;
          throw err;
        }
        if (!stat.isDirectory()) {
          throw new Error(`${label} is not a real directory; refusing ` +
            'to save failure artifacts through a symlink or special file',
          { cause: err });
        }
      }
      await fs.mkdir(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, 'screenshot.png'), timeout: 5000 }).catch(() => {});
      // Bounded: artifact collection must not hang a failing test on a
      // page that no longer answers.
      let timer;
      const tabs = await Promise.race([
        page.evaluate(() => {
          try {
            const tabs = window.Yoroxy?.shell?.tabs;
            return tabs
              ? tabs.getTabs().map((t) => ({ id: t.id, kind: t.kind, url: t.url, title: t.title, loading: t.loadState === 'loading' }))
              : null;
          } catch (e) {
            return { evalError: String(e) };
          }
        }).catch((e) => ({ error: String(e) })),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ error: 'timed out reading tab state' }), 5000);
        }),
      ]).finally(() => clearTimeout(timer));
      const logs = Array.isArray(page.testLogs) ? page.testLogs : [];
      await fs.writeFile(
        path.join(dir, 'state.json'),
        JSON.stringify({ error: String(err && err.message || err), tabs, url: page.url(), logs }, null, 2)
      );
      await fs.writeFile(path.join(dir, 'logs.txt'), logs.length ? logs.join('\n') + '\n' : '');
    } catch (artifactErr) {
      // Never let artifact collection mask the original failure.
      console.error('Failed to save failure artifacts:', artifactErr);
    }
    throw err;
  }
}
