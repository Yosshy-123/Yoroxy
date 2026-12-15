/*
 * Builds the HTML pages the server itself serves (every .html under public/)
 * once, at start-up, and the table of URL paths that serve them.
 *
 *   - each page is transformed by html-transform.js (integrity / inlining);
 *   - each page gets a Content-Security-Policy (csp.js) that lists exactly
 *     its script hashes, delivered as an HTTP header and as a <meta
 *     http-equiv="Content-Security-Policy"> element inside the page (the
 *     header additionally carries frame-ancestors, which a <meta> policy
 *     ignores);
 *   - in test mode (exposeTestHooks) <html> gets data-yoroxy-test="1".
 *
 * The CSP only applies to these pages. Proxied sites are served by the
 * service worker as separate documents and are not restricted by it.
 *
 * HTML files are allowed outside assets/ and scramjet/ only: those two directories
 * are served as plain static files (static-routes.js), so a page there would
 * be sent without its policy. Start-up fails if one exists.
 *
 * One page is special: shell-ui.html, the browser interface, runs in a
 * sandboxed iframe with an opaque origin (see SANDBOXED_UI_PAGES). Scripts
 * fetched by an opaque-origin document are cross-origin requests, so a
 * Subresource Integrity check on them would need CORS headers on every asset.
 * Instead the server writes that page's scripts INTO the HTML, and the CSP
 * lists the hash of each inline script. The page gets a stricter policy too:
 * it needs no network and no frames at all.
 *
 * Scripts are hashed once: after changing a script, restart the server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { transformHtml, scriptHashesIn } from './html-transform.js';
import { buildCsp } from './csp.js';
import { isUnderStaticRoot } from '../static-dirs.js';

/*
 * The launcher (index.html) fetches container.html and document.write()s it
 * into an about:blank window it opened. That window is not a response from
 * this server, so the HTTP header never applies to it, and Chromium does not
 * make it inherit the opener's policy either. The
 * policy therefore also travels inside the HTML, as a <meta> element, which
 * is enforced wherever the markup ends up.
 *
 * INJECTED_PAGES lists the pages whose script-src must additionally admit the
 * scripts of the page injected from them: a browser that does inherit the
 * opener's policy would otherwise apply index.html's policy on top of the
 * shell's own and refuse the shell's scripts.
 */
const INJECTED_PAGES = Object.freeze({ 'index.html': ['container.html'] });

/* Pages loaded into <iframe sandbox="allow-scripts"> (no allow-same-origin). */
const SANDBOXED_UI_PAGES = Object.freeze(['shell-ui.html']);

/*
 * What each page needs from its policy (see csp.js). Everything not
 * listed gets the restrictive default.
 *   wasm    compiles WebAssembly (Scramjet core, libcurl transport)
 *   worker  registers the service worker
 *   frames  embeds same-origin frames (the shell's tab iframes)
 *   framed  may be embedded by this origin: the interface and the
 *           internal pages live in the shell's iframes. The launcher and
 *           the shell itself are top-level documents; nothing may frame
 *           them (clickjacking the shell would be framing the browser).
 */
const PAGE_NEEDS = Object.freeze({
  // The launcher's policy is inherited by the shell document it injects
  // into about:blank, so it needs the shell's frame allowance too.
  'index.html': { worker: true, frames: true },
  'container.html': { frames: true, worker: true },
  'shell-ui.html': { framed: true },
  'internal/controller-host.html': { wasm: true, worker: true, framed: true },
  'internal/newtab.html': { worker: true, framed: true },
  'internal/error.html': { framed: true },
  'internal/settings.html': { framed: true },
  'internal/history.html': { framed: true },
  'internal/bookmarks.html': { framed: true },
  'internal/downloads.html': { framed: true },
  'internal/version.html': { framed: true },
});

/*
 * Every .html page under public/. Dotfiles and dot-directories are not
 * pages, and symlinks are never followed: a link could point outside
 * public/ and turn a file the static allow-list would never serve into
 * a page. A symlinked .html is a start-up error, not a silent skip, so
 * the mistake is visible where it was made.
 */
function listHtml(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      if (/\.html$/i.test(entry.name)) {
        throw new Error(`${rel}: symlinked HTML pages are not allowed`);
      }
      continue;
    }
    if (entry.isDirectory()) out.push(...listHtml(full, base));
    else if (entry.isFile() && /\.html$/i.test(entry.name)) out.push(rel);
  }
  return out.sort();
}

/* The meta element comes first in <head>: it only governs what follows it. */
function withMetaCsp(html, csp) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`;
  if (!/<head\b[^>]*>/i.test(html)) throw new Error('page has no <head> to carry the Content-Security-Policy meta element');
  return html.replace(/<head\b[^>]*>/i, (open) => open + meta);
}

function markTestMode(html) {
  return html.replace(/<html\b([^>]*)>/i, (_m, attrs) => `<html${attrs} data-yoroxy-test="1">`);
}

/* Start-up self-check: the finished policies must list every script. */
function assertCspCoversScripts(rel, page) {
  for (const hash of scriptHashesIn(page.html)) {
    if (!page.csp.includes(`'${hash}'`) || !page.metaCsp.includes(`'${hash}'`)) {
      throw new Error(`${rel}: a script is missing from the page's Content-Security-Policy`);
    }
  }
}

/**
 * Reads every page under publicDir. Returns
 *   { pages: Map<relPath, { html, csp, metaCsp, framed, hashes, render }>,
 *     routes: Map<urlPath, relPath> }
 * `csp` is the header policy, `metaCsp` the <meta> copy inside `html`,
 * and `framed` whether this origin may embed the page. Those three are
 * the origin-less rendering; `render(selfOrigin)` returns the same
 * { html, csp } with the requested origin spelled into the policy
 * next to 'self' (see csp.js for why the explicit spelling exists).
 * `routes` maps URL paths ('/', '/container.html', '/internal/newtab.html'...)
 * to the page served there.
 */
export function buildShellPages({ publicDir, exposeTestHooks = false }) {
  const root = path.resolve(publicDir);
  const built = new Map();
  for (const rel of listHtml(root)) {
    if (isUnderStaticRoot(rel)) {
      throw new Error(`${rel}: HTML files are not allowed under assets/ or scramjet/ (those directories are served as static files)`);
    }
    const { html, hashes } = transformHtml(fs.readFileSync(path.join(root, rel), 'utf8'), root, rel, {
      inline: SANDBOXED_UI_PAGES.includes(rel),
    });
    built.set(rel, { html: exposeTestHooks ? markTestMode(html) : html, hashes });
  }

  const pages = new Map();
  for (const [rel, page] of built) {
    const all = [...page.hashes];
    for (const other of INJECTED_PAGES[rel] || []) {
      const extra = built.get(other);
      if (!extra) continue; // nothing to inject if that page does not exist
      for (const h of extra.hashes) if (!all.includes(h)) all.push(h);
    }
    const needs = PAGE_NEEDS[rel] || {};
    const cspOptions = {
      sandboxedUi: SANDBOXED_UI_PAGES.includes(rel),
      wasm: Boolean(needs.wasm),
      worker: Boolean(needs.worker),
      frames: Boolean(needs.frames),
      frameAncestors: needs.framed ? "'self'" : "'none'",
    };
    const { header, meta } = buildCsp(all, cspOptions);
    const finished = {
      html: withMetaCsp(page.html, meta),
      hashes: all,
      csp: header,
      metaCsp: meta,
      framed: Boolean(needs.framed),
      render(selfOrigin) {
        const rendered = buildCsp(all, { ...cspOptions, selfOrigin });
        return { html: withMetaCsp(page.html, rendered.meta), csp: rendered.header };
      },
    };
    assertCspCoversScripts(rel, finished);
    pages.set(rel, finished);
  }

  const routes = new Map();
  for (const rel of pages.keys()) routes.set('/' + rel, rel);
  if (pages.has('index.html')) routes.set('/', 'index.html');

  return { pages, routes };
}
