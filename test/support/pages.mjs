/*
 * The app's own HTML pages, discovered by walking public/ the same way the
 * server's page registry does: every .html file outside the static
 * directories (assets/, scramjet/) is a page, served at '/' + its path
 * relative to public/, with index.html also at '/'. Tests that must cover
 * every page (CSP, SRI) use this list, so a new page is covered without
 * editing the tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const STATIC_DIRS = /^(?:assets|scramjet)\//;

function listHtml(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listHtml(full, base));
    else if (/\.html$/i.test(entry.name)) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/*
 * [{ rel, urlPath, kind }] for every page. kind says which policy the page
 * is expected to carry:
 *   'controller-host'  runs the Scramjet core and the libcurl transport:
 *                      the only page allowed 'wasm-unsafe-eval' and a
 *                      data: connect-src
 *   'sandboxed-ui'     shell-ui.html: opaque origin, scripts inlined by the
 *                      server, no network
 *   'page'             every other page: hashes only, no wasm allowance
 *
 * framed says whether the shell embeds the page in an iframe
 * (frame-ancestors 'self'); the launcher and the shell are top-level
 * documents that nothing may frame (frame-ancestors 'none').
 */
export function appPages() {
  return listHtml(publicDir)
    .filter((rel) => !STATIC_DIRS.test(rel))
    .map((rel) => ({
      rel,
      urlPath: '/' + rel,
      framed: rel !== 'index.html' && rel !== 'container.html',
      kind:
        rel === 'internal/controller-host.html'
          ? 'controller-host'
          : rel === 'shell-ui.html'
            ? 'sandboxed-ui'
            : 'page',
    }));
}

/** Every URL path that serves a page, including '/' for index.html. */
export function appPagePaths() {
  const paths = appPages().map((p) => p.urlPath);
  if (paths.includes('/index.html')) paths.unshift('/');
  return paths;
}
