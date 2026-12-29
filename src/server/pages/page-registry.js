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
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { transformHtml } from './html-transform.js';
import { parseLiveTags } from './html-tags.js';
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
 * Every .html page under public/. Dotfiles and dot-directories are
 * not pages and are skipped whole, whatever they hold. Everything
 * else under public/ must be a real directory or a regular file: a
 * symlink is never followed - a link could point outside public/
 * and turn a file the static allow-list would never serve into a
 * page, and a symlinked directory silently dropped here would take
 * every page under it with it (the internal pages, say) while the
 * alias it names stays unserved and unmentioned - and a special
 * file (a FIFO, a socket, a device) is not a page or a script the
 * start-up could read without blocking on it. Either is a start-up
 * error naming the entry, not a silent skip, as on the static side
 * (static-routes.js listFiles).
 */
function listHtml(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      throw new Error(`${rel} is a symlink; symlinks under public/ are not allowed`);
    }
    if (entry.isDirectory()) out.push(...listHtml(full, base));
    else if (entry.isFile()) {
      if (/\.html$/i.test(entry.name)) out.push(rel);
    } else {
      throw new Error(`${rel}: not a regular file or directory; special files under public/ are not allowed`);
    }
  }
  return out.sort();
}

/*
 * The first live tag of a name outside any <svg>, <math> or
 * <template> (html-tags.js): a <head> spelled inside a comment, a
 * <textarea> or a <title> is text, and putting the policy meta
 * element there would leave the document itself without one -
 * exactly the injected document the meta copy exists for.
 */
function firstLiveTag(html, name) {
  return parseLiveTags(html).find(
    (tag) => tag.name === name && tag.openClosed && tag.depth === 0,
  );
}

/*
 * The meta element comes first in <head>: it only governs what
 * follows it. The page is split once, at start-up, into the
 * parts before and after that insertion point, so rendering a
 * page for a requested origin is one concatenation with the
 * origin's meta element - not a fresh tag parse over the whole
 * page per Host header a client varies. The origin reaches
 * the meta element only inside the CSP text buildCsp spells
 * from the normalized origin requestOrigin produced
 * (csp.js), never as raw header text.
 */
function splitAtMetaCsp(html, rel) {
  const head = firstLiveTag(html, 'head');
  if (!head) {
    throw new Error(`${rel}: page has no <head> to carry the Content-Security-Policy meta element`);
  }
  return [html.slice(0, head.openEnd), html.slice(head.openEnd)];
}

function withMetaCsp([before, after], csp) {
  return before + `<meta http-equiv="Content-Security-Policy" content="${csp}" />` + after;
}

function markTestMode(html) {
  const tag = firstLiveTag(html, 'html');
  if (!tag) return html;
  const open = html.slice(tag.index, tag.openEnd);
  const marked = open.replace(/\s*(\/?)>$/, ' data-yoroxy-test="1"$1>');
  return html.slice(0, tag.index) + marked + html.slice(tag.openEnd);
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
 * `templateHash` identifies the origin-less page around the meta
 * element, so a per-origin entry's ETag can be derived from it
 * and the rendered policy without hashing the whole body per
 * Host header (static-routes.js).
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
    const parts = splitAtMetaCsp(page.html, rel);
    const finished = {
      html: withMetaCsp(parts, meta),
      hashes: all,
      csp: header,
      metaCsp: meta,
      framed: Boolean(needs.framed),
      templateHash: crypto.createHash('sha256').update(parts[0]).update(parts[1]).digest('hex'),
      render(selfOrigin) {
        const rendered = buildCsp(all, { ...cspOptions, selfOrigin });
        return { html: withMetaCsp(parts, rendered.meta), csp: rendered.header };
      },
    };
    pages.set(rel, finished);
  }

  const routes = new Map();
  for (const rel of pages.keys()) routes.set('/' + rel, rel);
  if (pages.has('index.html')) routes.set('/', 'index.html');

  return { pages, routes };
}
