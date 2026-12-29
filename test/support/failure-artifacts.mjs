/*
 * On test failure, saves a screenshot, the current tab list, and the
 * page logs collected by shell.mjs (console errors/warnings and
 * pageerrors, attached to the page as page.testLogs) next to the
 * test's name under test/reports/failures/<test-name>/, then rethrows.
 * Wrap the body of an `it(...)` in this to get automatic failure artifacts
 * without every test having to remember to do it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const reportsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../reports/failures');

/** File-name-safe form of a test/screenshot name (also keeps paths inside their directory). */
export function slug(name) {
  return name.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
}

export async function withFailureArtifacts(name, page, fn) {
  try {
    return await fn();
  } catch (err) {
    try {
      const dir = path.join(reportsDir, slug(name));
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
