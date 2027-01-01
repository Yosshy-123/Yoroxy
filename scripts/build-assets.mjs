/*
 * Builds the per-page asset bundles under public/assets/dist/ and points
 * each page at its bundle.
 *
 * The sources under public/assets/js/ and public/assets/css/ are the
 * editable originals: classic scripts that register on window.Yoroxy in
 * load order, and plain stylesheets. A page's JS bundle is its sources
 * in that order, each wrapped in its own IIFE with a try/catch inside
 * it, minified with esbuild: declarations cannot escape the IIFE into
 * the bundle scope, and a source that throws while loading is reported with
 * console.error (naming the source file) and does not stop the sources
 * after it, so the last source of every bundle, common/boot-seal.js,
 * runs even when an earlier source failed. A CSS bundle is its sources
 * concatenated in order and minified. Pages whose CSS source lists are
 * identical share the one bundle built for that list (named for the
 * first such page in the manifest), so the same stylesheet is one
 * cache entry under one URL however many pages load it; JS bundles
 * stay per page.
 *
 * Each page references its bundle as /assets/dist/<name>.js?v=<hash>,
 * where <hash> is the first 12 hex digits of the bundle's SHA-256. The
 * reference in the HTML is rewritten here, so a changed bundle always
 * gets a changed URL. The vendored scripts a page loads are referenced
 * the same way, and the hashed URLs the controller host hands the
 * controller (the injected scripts and the Scramjet wasm module) are
 * generated into assets/js/container/vendored-urls.js, a source of the
 * controller-host bundle, so every vendored body the browser loads is
 * loaded by a URL naming its content and the server can answer it
 * immutable (static-routes.js). Two hashed references live inside
 * vendored files themselves - libcurl.js names its wasm module and
 * sw.js imports the controller worker script - and those the build
 * only checks: a mismatch fails the build naming the reference the
 * file must carry, because rewriting a vendored file here would
 * change the bytes its checksum records. A stale hash anywhere is
 * not a stale body: the server answers immutable only when the hash
 * matches the body it serves, and no-cache otherwise. Output is a
 * pure function of the sources, the vendored files and the pinned
 * esbuild version: no timestamps.
 *
 * The build fails, before writing anything, when the manifest or a page
 * does not match what the bundles assume: duplicate page names, page
 * paths or sources, a source spelled other than as the plain path
 * it names (assets/css/../css/tokens.css is tokens.css again, and
 * would stand in the bundle twice beside its plain spelling); a
 * page under public/ missing from the manifest; a
 * .js/.css source in no bundle; a <script> or <link> tag in a page
 * (outside comments) other than the manifest's
 * bundle (or its source list), the page's vendored scripts and an
 * inline data: favicon; a meta refresh, an href on any
 * element but a script or link (whose forms are judged
 * above) other than a fragment or a root-relative path -
 * an anchor or area href alone may instead be one of the
 * stated external links carrying target="_blank" and
 * rel="noopener noreferrer" - any xlink:href other than a
 * fragment or a root-relative path, or a SMIL animate,
 * set, animateColor, animateTransform or animateMotion
 * of href or xlink:href
 * (assertKnownTags); a prefetch
 * that is not a manifest page or
 * a bundle file (a shared CSS bundle is prefetched by its own
 * file name, not by another page sharing it); a vendored hash
 * reference inside a vendored file that does not name the file
 * it loads; an empty stylesheet list on a page that links a
 * stylesheet; a reference
 * out of a stylesheet in a form read here (url() to anything but
 * a data: URL, @import, image-set(), image(), cross-fade()); a
 * script source, or the
 * generated bundle, that does not parse as a classic script
 * (import/export included); or any esbuild warning. Every page is
 * generated and checked in memory first, and outputs are staged to
 * temporary files and renamed into place, so a failure while
 * generating or staging leaves the previous bundles and pages
 * untouched. A failure partway through the renames restores the
 * outputs already renamed on a best-effort basis (a restore that
 * itself fails is not reported separately), and dropping bundles
 * no page produces any more happens after the renames and is
 * outside that guarantee: a failure there fails the build with
 * the new bundles and pages already in place.
 *
 * The bundle directory is created (mkdir, recursive) after
 * generation and before staging, so a missing public/assets/dist/
 * is not an error. A symlinked bundle directory is followed
 * (bundles are written and dropped through the link). Any
 * other symlink or special file under public/ is an explicit
 * error: pages and sources are regular files, so nothing the
 * server serves stands outside the manifest and source
 * checks through a link. An output
 * path that is a symlink to a regular file is read through for
 * the already-matching check and left alone when the bytes
 * match, and otherwise the staged rename replaces the link
 * itself, never its target; a dangling link has no bytes to
 * match and is replaced the same way, and a restore after a
 * failed rename recreates the link with its recorded target
 * (a dangling link included), rather than writing the bytes it
 * pointed at. An output path that is neither a regular file
 * nor a symlink (a FIFO, say), or a symlink to something that
 * is not a regular file, is an explicit error before anything
 * is staged: reading it, or reading through the link, for the
 * already-matching check could block forever. Dropping stale
 * output removes only regular .js/.css files and .js/.css
 * symlinks (a link removed as a link, never followed to its
 * target) no page produces any more.
 * Staging names carry the staging process's pid: a build removes
 * its own staging files when staging or a rename fails, and
 * before staging it sweeps staging remnants (in the bundle
 * directory and beside the pages) whose pid is dead - a killed
 * build's leftovers - or is this process's own pid before this
 * process has staged anything (a pid-reuse leftover). A remnant
 * whose pid is alive is another build's in-flight staging file
 * and is never dropped; a dead build's remnant whose pid has
 * been reused by an unrelated live process likewise stays until
 * that pid dies. Anything else in those directories is left
 * alone.
 *
 * Bundles carry no source map and no preserved function names; a load
 * failure names its source file.
 *
 * Run after changing anything under public/assets/js/ or
 * public/assets/css/, or a page's source list below:
 *
 *   npm run build
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { randomUUID } from 'node:crypto';
import { versionHashOf } from '../src/server/static-dirs.js';
import { parseLiveTags } from '../src/server/pages/html-tags.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DIST = path.join(PUBLIC, 'assets', 'dist');
const BOOT_SEAL = 'assets/js/common/boot-seal.js';

/* Browser floor for the generated code, the same for JS and CSS:
 * the stylesheets use color-mix() and :has(), so the floor is the
 * first releases that support both, and the scripts are compiled
 * for exactly those browsers rather than a language level that
 * would let newer syntax through to a browser at the floor.
 * esbuild prefixes or rewrites newer syntax for them (for example
 * -webkit-backdrop-filter for Safari 16.2). The target covers
 * syntax and CSS only - an API name newer than the floor passes
 * through it - so eslint.config.js carries a representative
 * post-floor API list for the browser sources; neither is a
 * catalogue of everything newer than the floor. */
const BROWSER_TARGET = ['chrome111', 'firefox121', 'safari16.2'];

/* The generated source carrying the vendored files' hashed URLs into
 * the controller-host bundle (the header above). */
const VENDORED_URL_SOURCE = 'assets/js/container/vendored-urls.js';

/* The vendored files under public/scramjet/ by the content-hash URL
 * each is loaded by: the scripts a page references (rewritten in the
 * page), the injected scripts and wasm module the controller host
 * hands the controller (generated into VENDORED_URL_SOURCE), and the
 * two references inside vendored files the build only checks
 * (assertVendoredHashReferences). The virtual wasm script the
 * controller answers under each tab frame's prefix carries the
 * module's hash as its query, so its immutable answer is keyed to
 * the module it encodes. */
export function vendoredUrls() {
  const hashed = (name) =>
    `/scramjet/${name}?v=${versionHashOf(fs.readFileSync(path.join(PUBLIC, 'scramjet', name)))}`;
  const scramjetWasm = hashed('scramjet.wasm');
  return {
    tags: new Map([
      '/scramjet/scramjet.js',
      '/scramjet/controller.api.js',
      '/scramjet/libcurl.js',
    ].map((url) => [url, hashed(url.slice('/scramjet/'.length))])),
    generated: {
      scramjet: hashed('scramjet.js'),
      inject: hashed('controller.inject.js'),
      scramjetWasm,
      virtualWasm: `scramjet.wasm.js?v=${scramjetWasm.split('?v=')[1]}`,
    },
    libcurlWasm: hashed('libcurl.wasm'),
    controllerSw: hashed('controller.sw.js'),
  };
}

/* The generated source's exact text: a pure function of the vendored
 * files, written by main() beside the bundles it feeds. Exported,
 * with vendoredUrls above, so the tests can compare the committed
 * generated source against this text whole. */
export function vendoredUrlSource(urls) {
  const entries = Object.entries(urls.generated)
    .map(([name, url]) => `    ${name}: '${url}'`)
    .join(',\n');
  return `/*
 * Generated by scripts/build-assets.mjs from the vendored files
 * under public/scramjet/: the content-hash URLs the controller
 * host loads them by, so the server can answer each immutable
 * (static-routes.js). Do not edit by hand; run npm run build
 * after a vendored file changes. A stale hash is not a stale
 * body: the server answers immutable only when the hash matches
 * the body it serves, and no-cache otherwise.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  Y.vendoredUrls = Object.freeze({
${entries}
  });
})(window);
`;
}

/* The hashed references inside vendored files (the header above):
 * libcurl.js resolves its wasm module against its own directory, so
 * the reference there is the bare file name with the module's hash,
 * and sw.js imports the controller worker script by its hashed URL.
 * Either one stale fails the build naming the reference the file
 * must carry; the file is then edited by hand and its checksum
 * re-recorded (vendor/scramjet/UPSTREAM.md). The reference must
 * stand as a statement at a line's start (indentation aside), not
 * merely occur in the file: the correct text in a comment beside a
 * stale statement loads nothing, and a substring check would pass
 * it. A statement-shaped line inside a block comment still passes
 * this reader; the files are vendored and checksum-recorded, so
 * that shape arrives only by a deliberate edit the checksum
 * re-recording already reviews. */
function assertVendoredHashReferences(urls) {
  const libcurl = fs.readFileSync(path.join(PUBLIC, 'scramjet', 'libcurl.js'), 'utf8');
  const wasmName = urls.libcurlWasm.slice('/scramjet/'.length);
  const standsAsStatement = (text, statement) =>
    text.split('\n').some((line) => line.trimStart().startsWith(statement));
  if (!standsAsStatement(libcurl, `wasmBinaryFile = "${wasmName}";`)) {
    throw new Error(
      `public/scramjet/libcurl.js: wasmBinaryFile must be "${wasmName}" ` +
      '(the libcurl.wasm content hash); update the patch and re-record its checksum',
    );
  }
  const sw = fs.readFileSync(path.join(PUBLIC, 'scramjet', 'sw.js'), 'utf8');
  if (!standsAsStatement(sw, `importScripts('${urls.controllerSw}');`)) {
    throw new Error(
      `public/scramjet/sw.js: the controller worker import must be ` +
      `importScripts('${urls.controllerSw}') (the controller.sw.js content hash); ` +
      'update it and re-record its checksum',
    );
  }
}

/* Page composition: the sources each page loads, in load order. Paths are
 * relative to public/. Vendored scripts (public/scramjet/) are not part
 * of a bundle; a page that loads them lists them under `vendored`, in
 * load order before its bundle; pages and bundles a page prefetches
 * are listed under `prefetch`; no other script or link tag may appear
 * in the page.
 * Exported, with the bundle builders below, so the tests can check the
 * manifest and that dist/ matches the sources without rewriting files.
 * Pages that hand a real URL to another page (error, new tab, and the
 * list pages through internal-common.js) load url-codec.js so the URL
 * travels encoded, never as plaintext in a query or fragment. */
/* The internal pages (settings, history, bookmarks, downloads,
 * version) share one stylesheet list and one source prefix, in
 * this order; each entry below adds only its own page source.
 * The shared CSS list is also why those pages share one CSS
 * bundle (the header above). */
const INTERNAL_PAGE_CSS = ['assets/css/tokens.css', 'assets/css/settings.css'];
const INTERNAL_PAGE_JS = [
  'assets/js/common/config.js',
  'assets/js/common/permission-detail.js',
  'assets/js/common/text.js',
  'assets/js/common/icons.js',
  'assets/js/common/shortcut-keys.js',
  'assets/js/common/shell-client.js',
  'assets/js/common/origin-display.js',
  'assets/js/common/stored-address.js',
  'assets/js/common/settings/schema.js',
  'assets/js/common/settings/persistence.js',
  'assets/js/common/settings/engines.js',
  'assets/js/common/settings/store.js',
  'assets/js/common/theme.js',
  'assets/js/common/url-codec.js',
  'assets/js/pages/internal-common.js',
];

export const PAGES = [
  {
    html: 'index.html',
    name: 'launcher',
    css: ['assets/css/tokens.css', 'assets/css/launcher.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/theme.js',
      'assets/js/common/url-codec.js',
      'assets/js/common/sw-register.js',
      'assets/js/pages/launcher.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'container.html',
    name: 'container',
    prefetch: ['/assets/dist/shell-ui.css'],
    css: ['assets/css/tokens.css', 'assets/css/container.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/permission-detail.js',
      'assets/js/common/text.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/stored-address.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/common/url-codec.js',
      'assets/js/common/url-utils.js',
      'assets/js/common/sw-register.js',
      'assets/js/protocol/validators.js',
      'assets/js/protocol/ui-messages.js',
      'assets/js/protocol/ui-channel.js',
      'assets/js/common/shortcut-keys.js',
      'assets/js/ui/container-keys.js',
      'assets/js/container/tab-history.js',
      'assets/js/container/tab-model.js',
      'assets/js/container/tab-favicon.js',
      'assets/js/container/tab-sync-poller.js',
      'assets/js/container/tab-navigation.js',
      'assets/js/container/tab-registry.js',
      'assets/js/container/tab-audio.js',
      'assets/js/container/tab-find.js',
      'assets/js/container/tab-traversal.js',
      'assets/js/container/tab-manager.js',
      'assets/js/container/postmessage-guard.js',
      'assets/js/container/window-handle.js',
      'assets/js/container/bridge-proxy.js',
      'assets/js/container/bridge-internal.js',
      'assets/js/container/container-scramjet.js',
      'assets/js/container/tab-view.js',
      'assets/js/container/toast-registry.js',
      'assets/js/container/container.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'shell-ui.html',
    name: 'shell-ui',
    css: ['assets/css/tokens.css', 'assets/css/suggestions.css', 'assets/css/shell.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/permission-detail.js',
      'assets/js/common/text.js',
      'assets/js/common/icons.js',
      'assets/js/common/address-suggestions.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/stored-address.js',
      'assets/js/common/shortcut-keys.js',
      'assets/js/protocol/validators.js',
      'assets/js/protocol/ui-messages.js',
      'assets/js/protocol/ui-channel.js',
      'assets/js/ui/overlay-state.js',
      'assets/js/ui/toast.js',
      'assets/js/ui/context-menu.js',
      'assets/js/ui/tab-bar.js',
      'assets/js/ui/toolbar.js',
      'assets/js/ui/find-bar.js',
      'assets/js/ui/bookmark-bar.js',
      'assets/js/ui/shortcuts.js',
      'assets/js/ui/permission-dialog.js',
      'assets/js/ui/shell-ui.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/controller-host.html',
    name: 'controller-host',
    vendored: [
      '/scramjet/scramjet.js',
      '/scramjet/controller.api.js',
      '/scramjet/libcurl.js',
    ],
    css: [],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/sw-register.js',
      'assets/js/common/url-codec.js',
      'assets/js/container/scramjet-patch.js',
      'assets/js/container/vendored-urls.js',
      'assets/js/container/controller-host.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/newtab.html',
    name: 'newtab',
    css: ['assets/css/tokens.css', 'assets/css/suggestions.css', 'assets/css/newtab.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/permission-detail.js',
      'assets/js/common/text.js',
      'assets/js/common/icons.js',
      'assets/js/common/address-suggestions.js',
      'assets/js/common/shortcut-keys.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/stored-address.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/common/url-codec.js',
      'assets/js/common/url-utils.js',
      'assets/js/common/sw-register.js',
      'assets/js/pages/discord-link.js',
      'assets/js/pages/newtab.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/error.html',
    name: 'error',
    css: ['assets/css/tokens.css', 'assets/css/error.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/theme.js',
      'assets/js/common/shortcut-keys.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/url-codec.js',
      'assets/js/pages/error.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/settings.html',
    name: 'settings',
    css: INTERNAL_PAGE_CSS,
    js: [
      ...INTERNAL_PAGE_JS,
      'assets/js/pages/settings-engine-view.js',
      'assets/js/pages/settings.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/history.html',
    name: 'history',
    css: INTERNAL_PAGE_CSS,
    js: [
      ...INTERNAL_PAGE_JS,
      'assets/js/pages/history.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/bookmarks.html',
    name: 'bookmarks',
    css: INTERNAL_PAGE_CSS,
    js: [
      ...INTERNAL_PAGE_JS,
      'assets/js/pages/bookmarks.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/downloads.html',
    name: 'downloads',
    css: INTERNAL_PAGE_CSS,
    js: [
      ...INTERNAL_PAGE_JS,
      'assets/js/pages/downloads.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/version.html',
    name: 'version',
    css: INTERNAL_PAGE_CSS,
    js: [
      ...INTERNAL_PAGE_JS,
      'assets/js/pages/discord-link.js',
      'assets/js/pages/version.js',
      'assets/js/common/boot-seal.js',
    ],
  },
];

/* The file a page's bundle is written to: a JS bundle is named
 * for its page, and a CSS bundle for the first page in the
 * manifest with that source list (the header above), so a page
 * sharing a stylesheet list loads, and a prefetch names, that
 * one file rather than a file named for the sharing page. */
function bundleFileName(page, kind) {
  if (kind === 'js') return `${page.name}.js`;
  const first = PAGES.find(
    (entry) => JSON.stringify(entry.css) === JSON.stringify(page.css),
  );
  return `${first.name}.css`;
}

function readSources(files, overrides = {}) {
  return files.map((rel) => [
    rel,
    Object.hasOwn(overrides, rel)
      ? overrides[rel]
      : fs.readFileSync(path.join(PUBLIC, rel), 'utf8'),
  ]);
}

/* esbuild passes import/export, import.meta and top-level await through
 * a transform without a warning, and any of them makes the bundle a
 * syntax error as the classic script the pages load it as. Parsing with
 * vm.Script is the same classic-script grammar, so it rejects exactly
 * what a browser would reject at load time. */
function assertClassicScript(code, label) {
  try {
    new vm.Script(code, { filename: label });
  } catch (err) {
    throw new Error(`${label}: does not parse as a classic script (${err.message})`, { cause: err });
  }
}

function assertNoWarnings(result, label) {
  if (result.warnings.length === 0) return;
  const lines = result.warnings.map((warning) => {
    const at = warning.location
      ? ` (line ${warning.location.line}, column ${warning.location.column})`
      : '';
    return `  ${warning.text}${at}`;
  });
  throw new Error(`${label}: esbuild warnings:\n${lines.join('\n')}`);
}

export function bundleJs(files, overrides = {}) {
  const joined = readSources(files, overrides).map(([rel, code]) => {
    assertClassicScript(code, rel);
    const label = JSON.stringify(`[yoroxy] ${rel} failed to load`);
    // The IIFE is the isolation: var and function declarations at a
    // source's top level hoist to the IIFE, never to the bundle
    // scope, so no source can collide with or leak into another.
    return `(() => {\ntry {\n${code}\n} catch (error) {\n  console.error(${label}, error && error.name);\n}\n})();`;
  }).join('\n');
  const result = transformSync(joined, {
    loader: 'js',
    minify: true,
    target: BROWSER_TARGET,
    charset: 'utf8',
    legalComments: 'none',
    banner: '/* eslint-disable */',
  });
  assertNoWarnings(result, `JS bundle of ${files.join(', ')}`);
  assertClassicScript(result.code, `JS bundle of ${files.join(', ')}`);
  return Buffer.from(result.code, 'utf8');
}

/*
 * A reference out of the stylesheet, in the forms read here:
 * url() to anything but a data: URL (a data: URL is
 * self-contained by construction, so it is the one of these
 * forms a bundle may carry), @import, and the image
 * functions that take a URL without url() (image-set(), image(),
 * cross-fade()). The last two kinds are refused as forms, whatever
 * they name - a data: URL inside image-set() included - because
 * their arguments are not inspected here; only a data: url() is
 * read closely enough to be allowed. The scan is a small
 * tokenizer: comments and strings are skipped as the CSS parser
 * skips them - an unterminated
 * comment runs to the end of the file, an unterminated string to
 * the end of its line - so mentioning a reference in either is not
 * a reference, and neither can hide one after it. An allowed
 * data: url() is skipped whole the same way - to its closing
 * quote, or to the closing paren of the unquoted form - so a
 * reference spelled inside the data itself is not one either,
 * and one standing after it still is. An escaped
 * spelling (@\69mport) is not decoded here; the transformed CSS
 * is checked again below, where esbuild has normalized it.
 */
function cssReference(code) {
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1] ?? '';
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < code.length && code[i] !== ch && code[i] !== '\n') {
        if (code[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    const reference = /^(?:@import\b|(?:-webkit-)?image-set\s*\(|image\s*\(|cross-fade\s*\(|url\s*\()/i
      .exec(code.slice(i));
    // A reference name must not be the tail of a longer identifier.
    if (reference && !/[\w-]/.test(code[i - 1] ?? '')) {
      if (/^url/i.test(reference[0])) {
        let j = i + reference[0].length;
        while (/\s/.test(code[j] ?? '')) j += 1;
        const quote = code[j] === '"' || code[j] === "'" ? code[j] : null;
        if (quote) j += 1;
        if (/^data:/i.test(code.slice(j, j + 5))) {
          // Skip the data: URL whole (the header comment): the
          // quoted form to its closing quote, the unquoted form
          // to its closing paren, escapes honoured in both.
          i = j + 5;
          while (i < code.length && code[i] !== (quote ?? ')') &&
              code[i] !== '\n') {
            if (code[i] === '\\') i += 1;
            i += 1;
          }
          i += 1;
          continue;
        }
      }
      return reference;
    }
    i += 1;
  }
  return null;
}

export function bundleCss(files, overrides = {}) {
  const joined = readSources(files, overrides).map(([rel, code]) => {
    /* The stylesheets are self-contained in the forms read here
     * (cssReference above): url() to anything but a data: URL,
     * @import, image-set(), image() and cross-fade() are refused,
     * the last four whatever they name. */
    const reference = cssReference(code);
    if (reference) {
      throw new Error(
        `${rel}: ${reference[0]} is not allowed in a stylesheet; ` +
        'stylesheets must be self-contained in the forms read here ' +
        '(url() to anything but a data: URL, @import, image-set(), ' +
        'image() and cross-fade() are refused)',
      );
    }
    return code;
  }).join('\n');
  const result = transformSync(joined, {
    loader: 'css',
    minify: true,
    target: BROWSER_TARGET,
    charset: 'utf8',
    legalComments: 'none',
  });
  assertNoWarnings(result, `CSS bundle of ${files.join(', ')}`);
  /* Checked again on the transformed CSS: esbuild normalizes escapes
   * (an @\69mport in a source is an @import here), so a spelling the
   * source check cannot see does not ship. */
  const reference = cssReference(result.code);
  if (reference) {
    throw new Error(
      `CSS bundle of ${files.join(', ')}: ${reference[0]} is not allowed ` +
      'in a stylesheet; stylesheets must be self-contained in the ' +
      'forms read here (url() to anything but a data: URL, @import, ' +
      'image-set(), image() and cross-fade() are refused)',
    );
  }
  return Buffer.from(result.code, 'utf8');
}

/*
 * Replaces the page's run of source tags (or its previous bundle tag)
 * with the single bundle tag. The tags found must be exactly the source
 * list above or the one bundle tag, so a page edited by hand to load
 * something else fails the build instead of silently dropping it.
 * The run must be contiguous in the page as written - whitespace
 * only between its tags - so nothing between them (a comment, a
 * template, another element) is silently deleted by the splice.
 */
function rewriteTags(html, page, kind, bundleUrl) {
  const isJs = kind === 'js';
  const prefix = isJs ? '/assets/js/' : '/assets/css/';
  const distPrefix = '/assets/dist/';
  const found = parseLiveTags(html).filter((tag) => {
    if (isJs) {
      const src = tag.name === 'script' ? tag.attrs.get('src') : null;
      return typeof src === 'string' &&
        (src.startsWith(prefix) || src.startsWith(distPrefix));
    }
    const href = tag.name === 'link' &&
        (tag.attrs.get('rel') ?? '').toLowerCase() === 'stylesheet'
      ? tag.attrs.get('href')
      : null;
    return typeof href === 'string' &&
      (href.startsWith(prefix) || href.startsWith(distPrefix));
  });
  const urls = found.map((tag) => (isJs ? tag.attrs.get('src') : tag.attrs.get('href')).split('?')[0]);
  const expected = (isJs ? page.js : page.css).map((rel) => '/' + rel);
  const isSourceRun = urls.length === expected.length && urls.every((u, i) => u === expected[i]);
  const isBundleTag = urls.length === 1 && urls[0] === bundleUrl.split('?')[0];
  if (!isSourceRun && !isBundleTag) {
    throw new Error(
      `${page.html}: ${kind} tags [${urls.join(', ')}] match neither the source list ` +
      `[${expected.join(', ')}] nor the bundle ${bundleUrl.split('?')[0]}`,
    );
  }
  for (let n = 1; n < found.length; n += 1) {
    const between = html.slice(found[n - 1].end, found[n].index);
    if (!/^\s*$/.test(between)) {
      throw new Error(`${page.html}: ${kind} tags are not a contiguous run`);
    }
  }
  const tag = isJs
    ? `<script src="${bundleUrl}"></script>`
    : `<link rel="stylesheet" href="${bundleUrl}" />`;
  const first = found[0];
  const last = found[found.length - 1];
  return html.slice(0, first.index) + tag + html.slice(last.end);
}

/* Points a page's prefetch of another page's bundle at the hashed
 * URL, replacing the tag at its offsets like rewriteTags above, so
 * any spelling assertKnownTags accepts (attribute order, quoting,
 * spacing) is rewritten the same way. The input check has already
 * established the tag is there exactly once, with this href or the
 * same href carrying a previous ?v= hash. */
function rewritePrefetch(html, page, url, hashed) {
  const found = parseLiveTags(html).filter((tag) => {
    if (tag.name !== 'link' ||
        (tag.attrs.get('rel') ?? '').toLowerCase() !== 'prefetch') return false;
    const href = tag.attrs.get('href');
    return href === url ||
      (typeof href === 'string' && href.startsWith(`${url}?v=`) &&
        /^[0-9a-f]+$/.test(href.slice(url.length + 3)));
  });
  if (found.length !== 1) {
    throw new Error(`${page.html}: prefetch tag for ${url} not found exactly once`);
  }
  const tag = found[0];
  return html.slice(0, tag.index) +
    `<link rel="prefetch" href="${hashed}" />` + html.slice(tag.end);
}

/* Points a page's vendored script tag at the hashed URL, replacing
 * the tag at its offsets like rewritePrefetch above. The input check
 * has already established the tag is there exactly once, with this
 * src or the same src carrying a previous ?v= hash. */
function rewriteVendored(html, page, url, hashed) {
  const found = parseLiveTags(html).filter((tag) => {
    if (tag.name !== 'script') return false;
    const src = tag.attrs.get('src');
    return src === url ||
      (typeof src === 'string' && src.startsWith(`${url}?v=`) &&
        /^[0-9a-f]+$/.test(src.slice(url.length + 3)));
  });
  if (found.length !== 1) {
    throw new Error(`${page.html}: vendored script tag for ${url} not found exactly once`);
  }
  const tag = found[0];
  return html.slice(0, tag.index) +
    `<script src="${hashed}"></script>` + html.slice(tag.end);
}

function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    const rel = path.relative(PUBLIC, full).split(path.sep).join('/');
    // Only the bundle output directory is build output; a directory
    // named dist anywhere else holds sources like any other.
    if (entry.isDirectory()) return rel === 'assets/dist' ? [] : walkFiles(full);
    // A symlink (or a FIFO, a socket) is refused rather than
    // listed as a file or skipped: a symlinked directory's
    // pages and sources would stand outside the manifest and
    // source checks below while the server served through the
    // link, and a symlinked source would be read through
    // without the link itself ever being judged. The bundle
    // directory is the one stated exception (header comment):
    // a symlinked assets/dist is build output, followed when
    // bundles are written, and holds no sources to judge.
    if (!entry.isFile()) {
      if (rel === 'assets/dist' && entry.isSymbolicLink()) return [];
      throw new Error(
        `${rel}: not a regular file; a symlink or special file ` +
        'under public/ stands outside the manifest and source checks');
    }
    return [rel];
  }).sort();
}

function assertNoDuplicates(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

/* The manifest itself: unique page names and paths, no source listed
 * twice in one bundle, sources of the kind and place the bundle builder
 * expects, boot-seal closing every JS list, vendored scripts that
 * exist, and every page under public/ listed (so every page's tags are
 * checked below). */
function assertManifest() {
  assertNoDuplicates(PAGES.map((p) => p.name), 'page name');
  assertNoDuplicates(PAGES.map((p) => p.html), 'page path');
  for (const page of PAGES) {
    if (!/^[a-z0-9-]+$/.test(page.name)) {
      throw new Error(`${page.html}: page name ${JSON.stringify(page.name)} is not a plain bundle name`);
    }
    if (!page.html.endsWith('.html') || page.html.split('/').includes('..')) {
      throw new Error(`page path is not a plain .html path under public/: ${page.html}`);
    }
    for (const [kind, files, prefix] of [
      ['js', page.js, 'assets/js/'],
      ['css', page.css, 'assets/css/'],
    ]) {
      assertNoDuplicates(files, `source in the ${page.name} ${kind} bundle`);
      for (const rel of files) {
        if (!rel.startsWith(prefix) || !rel.endsWith(`.${kind}`)) {
          throw new Error(`${page.html}: ${kind} source is not a .${kind} file under ${prefix}: ${rel}`);
        }
        // The plain spelling only: a source naming its file
        // through a ./, ../ or doubled-slash detour is the same
        // file as its plain spelling, so beside that spelling
        // it would enter the bundle twice while the duplicate
        // check above, reading spellings, saw two sources -
        // and the used-source set and the shared-CSS list
        // comparison read spellings the same way. Refused
        // rather than normalised, so the manifest states each
        // source the one way every reader reads it.
        if (path.posix.normalize(rel) !== rel) {
          throw new Error(
            `${page.html}: ${kind} source is not spelled as the plain ` +
            `path it names (${path.posix.normalize(rel)}): ${rel}`);
        }
      }
    }
    if (page.js.at(-1) !== BOOT_SEAL) {
      throw new Error(`${page.html}: the JS source list must end with ${BOOT_SEAL}`);
    }
    const prefetch = page.prefetch ?? [];
    assertNoDuplicates(prefetch, `prefetch in ${page.html}`);
    for (const url of prefetch) {
      if (/^\/[a-z0-9./-]+\.html$/.test(url) && !url.split('/').includes('..')) {
        if (!PAGES.some((p) => '/' + p.html === url)) {
          throw new Error(`${page.html}: prefetched document is not a manifest page: ${url}`);
        }
      } else if (/^\/assets\/dist\/[a-z0-9-]+\.(?:js|css)$/.test(url)) {
        const [name, kind] = url.slice('/assets/dist/'.length).split('.');
        const owner = PAGES.find((p) => p.name === name);
        // The bundle file itself, not a page sharing it: a shared
        // CSS bundle is written under the first such page's name,
        // so naming a later sharing page names no file the build
        // produces, and the rewritten tag would carry a name this
        // check then refused on the next build.
        const fileName = owner && owner[kind].length > 0
          ? bundleFileName(owner, kind)
          : null;
        if (!fileName || url !== `/assets/dist/${fileName}`) {
          throw new Error(
            `${page.html}: prefetched bundle is not a manifest bundle: ${url}` +
            (fileName ? ` (the bundle file is /assets/dist/${fileName})` : ''),
          );
        }
      } else {
        throw new Error(`${page.html}: prefetch is not a manifest page or bundle path: ${url}`);
      }
    }
    const vendored = page.vendored ?? [];
    assertNoDuplicates(vendored, `vendored script in ${page.html}`);
    for (const url of vendored) {
      if (!/^\/scramjet\/[a-z0-9.-]+\.js$/.test(url)) {
        throw new Error(`${page.html}: vendored script is not a plain /scramjet/*.js path: ${url}`);
      }
      if (!fs.existsSync(path.join(PUBLIC, url))) {
        throw new Error(`${page.html}: vendored script does not exist: ${url}`);
      }
    }
  }
  const listed = new Set(PAGES.map((p) => p.html));
  const unlisted = walkFiles(PUBLIC).filter(
    (rel) => rel.toLowerCase().endsWith('.html') && !listed.has(rel),
  );
  if (unlisted.length > 0) {
    throw new Error(`pages in no manifest entry: ${unlisted.join(', ')} (add them above)`);
  }
}

/* Every source file must belong to at least one bundle: an unlisted file
 * would ship unminified or not at all, and either way unnoticed. A
 * .js, .css or .mjs file in either source tree is a source candidate:
 * a stylesheet standing in the js tree, a script in the css tree, or a
 * module (.mjs) in either is in no bundle list - the manifest takes
 * .js under assets/js/ and .css under assets/css/ only - and fails
 * here instead of standing unnoticed beside the sources; anything
 * else in those trees is not the build's to judge. `sources` (the
 * candidate source paths present) is injectable so the structure spec
 * can pin the refusal without a full build; by default the trees are
 * walked. */
export function assertAllSourcesUsed(sources = null) {
  const used = new Set(PAGES.flatMap((p) => [...p.js, ...p.css]));
  const unused = (sources ?? ['js', 'css'].flatMap((tree) =>
    walkFiles(path.join(PUBLIC, 'assets', tree))
      .filter((rel) => /\.(?:js|css|mjs)$/i.test(rel)))
  ).filter((rel) => !used.has(rel));
  if (unused.length > 0) {
    throw new Error(`sources in no bundle: ${unused.join(', ')} (add them to a page above)`);
  }
}

/*
 * Every <script> and <link> tag in a page, checked against the manifest:
 * scripts are the page's vendored scripts followed by its bundle (or,
 * before the rewrite, its source list); stylesheet links are its CSS
 * bundle (or source list), and none at all when the CSS list is empty;
 * prefetch links are exactly the page's `prefetch` list, and the only
 * other link allowed is one inline data: favicon. Tags must carry
 * exactly the attributes of those forms, each once - a repeated
 * attribute, whose later spelling HTML silently drops, is not
 * the form it reads as - so an inline script, a module
 * script, extra attributes or an external reference fail the build
 * instead of shipping unchecked. `expected` holds the acceptable URL
 * sequences per kind, each entry a string or a RegExp (the bundle
 * reference before the rewrite, whose ?v= hash is whatever the last
 * build wrote, at whatever length it wrote it).
 *
 * The navigation forms no CSP directive governs are judged
 * here too: a page's CSP (csp.js) bounds what the page may
 * load and where a form may submit, but no directive bounds
 * where an href navigates or loads or a meta refresh
 * sends the page, so a real address standing in one of
 * those positions would ship unchecked behind the CSP
 * claim. A meta refresh stands in no page and is refused
 * outright, delayed or not. An href on any element but a
 * script or link - whose href forms are judged against
 * the manifest below - is a fragment or a root-relative
 * path carrying no real address in its query or fragment,
 * plain or percent-encoded, judged as written and once
 * percent-decoded: an anchor or area href (an SVG
 * anchor's included) alone may instead be one of the two
 * stated external links below - the Discord invite and
 * the Corresponding Source repository, each opening a
 * real browser tab with target="_blank" and
 * rel="noopener noreferrer" - while a MathML element's
 * href, an SVG image or use href and every other href
 * may not, a stated link spelled there included. An
 * xlink:href on any element (an SVG anchor navigates by it
 * as by href, and an image or use loads by it) is a
 * fragment or such a root-relative path alone: the stated
 * external links stand in a navigation href only, so one
 * spelled in xlink:href is refused as any other external
 * xlink:href is. Nothing else stands: a relative,
 * protocol-relative, script or
 * other external href, an external link without that
 * target and rel, a ping attribute (a load the click
 * sends), and a SMIL animate, set, animateColor,
 * animateTransform or animateMotion whose attributeName
 * is href or xlink:href - which rewrites the judged
 * address after this check, whatever values it carries -
 * all fail the build. Attribute values are read as
 * written, entities undecoded (html-tags.js), so a judged
 * value carrying an & - which the browser decodes before
 * it navigates, ref&#114;esh, /&#47;host and an
 * attributeName spelled hr&#101;f included - is
 * refused rather than decoded here, as is an href carrying
 * a tab or newline, which the URL parser removes before
 * resolving (/<tab>/host is //host); no page carries either
 * outside a fragment, where neither can leave the page.
 * The target and rel keywords judged here, a link's rel
 * included, are the ASCII case-insensitive keywords HTML
 * reads them as (_BLANK, NoOpener, StyleSheet stand as
 * their lower-case spellings do), as the meta refresh and
 * SMIL attributeName comparisons already read theirs.
 * The stated links are spelled
 * here as the pages spell them; changing the invite or the
 * repository updates this list in the same change, or the
 * build refuses the page carrying the new address. The
 * rest of the page is the author's markup, and what it may
 * load is governed by the page's CSP, not by this build.
 */
const EXTERNAL_ANCHORS = new Set([
  'https://discord.gg/QcrEzNtgVc',
  'https://github.com/Yosshy-123/Yoroxy',
]);

export function assertKnownTags(html, page, expected) {
  const tags = parseLiveTags(html);
  const scripts = [];
  const stylesheets = [];
  const prefetches = [];
  let icons = 0;
  // One address judged, wherever it stands: an href on any
  // element but a script or link, an anchor or area href
  // alone carrying a stated external link, and an
  // xlink:href on any element (an SVG anchor navigates by
  // it exactly as by href, and an image loads by it),
  // which may not. A fragment or a root-relative
  // path stands only carrying no real address in its query
  // or fragment, plain or percent-encoded: the value is
  // judged as written and once percent-decoded, so
  // ?next=https%3A%2F%2Fhost and ?next=%2F%2Fhost fail as
  // their plain spellings do (a doubly-encoded value
  // decodes to an encoded one, not an address, and stands).
  // A special scheme's colon form is a real address the
  // same way: the URL parser normalizes https:host,
  // https:/host and https:\host alike to https://host/, so
  // those spellings in a query or fragment fail too, plain
  // or once percent-decoded. The schemes are the special
  // ones alone, so an ordinary colon value (?t=12:30)
  // stands. A malformed percent escape decodes to nothing
  // here and the value is judged as written.
  const judgeHref = (tag, attr, href, allowExternal) => {
    if (typeof href !== 'string' || href === '') return;
    let decoded = href;
    try {
      decoded = decodeURIComponent(href);
    } catch { /* judged as written below */ }
    const carriesRealAddress = (value) =>
      /:[\\/]{2}/.test(value) || /[?#=&][\\/]{2}/.test(value) ||
      /\b(?:https?|wss?|ftp|file):[\\/]?[^\s/?#\\]/i.test(value);
    if (href.startsWith('#')) {
      if (carriesRealAddress(href) || carriesRealAddress(decoded)) {
        throw new Error(
          `${page.html}: ${tag.name} ${attr} carries a real address ` +
          `in its fragment: ${tag.raw.slice(0, 80)}`);
      }
      return;
    }
    if (href.includes('&') || /[\t\n\r]/.test(href)) {
      throw new Error(
        `${page.html}: ${tag.name} ${attr} carries an entity or a ` +
        `tab/newline: ${tag.raw.slice(0, 80)}`);
    }
    if (allowExternal && EXTERNAL_ANCHORS.has(href)) {
      const rel = (tag.attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
      if ((tag.attrs.get('target') ?? '').toLowerCase() !== '_blank' ||
          !rel.includes('noopener') || !rel.includes('noreferrer')) {
        throw new Error(
          `${page.html}: external ${tag.name} link does not carry ` +
          `target="_blank" and rel="noopener noreferrer": ${tag.raw.slice(0, 80)}`);
      }
      return;
    }
    if (/^\/(?![/\\])/.test(href) &&
        !carriesRealAddress(href) && !carriesRealAddress(decoded)) return;
    throw new Error(
      `${page.html}: ${tag.name} ${attr} is not a fragment or a ` +
      `root-relative path` +
      (allowExternal ? ', or a stated external link' : '') +
      `: ${tag.raw.slice(0, 80)}`);
  };
  for (const tag of tags) {
    // A repeated judged attribute is refused as on a script
    // or link tag: HTML keeps the first spelling and drops
    // the rest, so the tag is not the form it reads as.
    const smil = ['animate', 'set', 'animatecolor',
      'animatetransform', 'animatemotion'].includes(tag.name);
    const judged = tag.name === 'meta'
      ? ['http-equiv', 'href', 'xlink:href']
      : tag.name === 'a' || tag.name === 'area'
        ? ['href', 'xlink:href', 'target', 'rel', 'ping']
        : smil
          ? ['attributename', 'href', 'xlink:href']
          : tag.name === 'script' || tag.name === 'link'
            ? ['xlink:href']
            : ['href', 'xlink:href'];
    for (const name of judged) {
      if (tag.attrList.filter((attr) => attr.name === name).length > 1) {
        throw new Error(
          `${page.html}: ${tag.name} tag repeats ${name}: ${tag.raw.slice(0, 80)}`);
      }
    }
    if (tag.name === 'meta') {
      const equiv = tag.attrs.get('http-equiv');
      if (typeof equiv === 'string' && equiv.includes('&')) {
        throw new Error(
          `${page.html}: meta http-equiv carries an entity: ${tag.raw.slice(0, 80)}`);
      }
      if (typeof equiv === 'string' &&
          equiv.trim().toLowerCase() === 'refresh') {
        throw new Error(
          `${page.html}: meta refresh is not allowed: ${tag.raw.slice(0, 80)}`);
      }
      // No continue: an href or xlink:href spelled on the
      // meta is judged below as on any other element.
    }
    // SMIL animating href or xlink:href rewrites the
    // navigation address after the static judgement above,
    // so the form is refused outright, whatever values it
    // carries; no page animates either. An attributeName
    // carrying an & is refused as a meta http-equiv
    // carrying one is: the reader does not decode
    // entities, so hr&#101;f would read as another
    // attribute here and as href in the browser.
    if (smil) {
      const attributeName = tag.attrs.get('attributename');
      if (typeof attributeName === 'string' &&
          attributeName.includes('&')) {
        throw new Error(
          `${page.html}: ${tag.name} attributeName carries an entity: ` +
          tag.raw.slice(0, 80));
      }
      if (typeof attributeName === 'string' &&
          ['href', 'xlink:href']
            .includes(attributeName.trim().toLowerCase())) {
        throw new Error(
          `${page.html}: ${tag.name} animates ${attributeName.trim()}: ` +
          tag.raw.slice(0, 80));
      }
    }
    if ((tag.name === 'a' || tag.name === 'area') &&
        tag.attrs.has('ping')) {
      throw new Error(
        `${page.html}: ${tag.name} tag carries ping: ${tag.raw.slice(0, 80)}`);
    }
    if (tag.name !== 'script' && tag.name !== 'link' &&
        tag.attrs.has('href')) {
      judgeHref(tag, 'href', tag.attrs.get('href'),
        tag.name === 'a' || tag.name === 'area');
    }
    if (tag.attrs.has('xlink:href')) {
      judgeHref(tag, 'xlink:href', tag.attrs.get('xlink:href'), false);
    }
    if (tag.name !== 'script' && tag.name !== 'link') continue;
    const keys = tag.attrList.map((attr) => attr.name);
    if (tag.name === 'script') {
      const src = tag.attrs.get('src');
      if (keys.length !== 1 || typeof src !== 'string' || (tag.content ?? '').trim() !== '') {
        throw new Error(`${page.html}: script tag is not in an allowed form: ${tag.raw.slice(0, 80)}`);
      }
      scripts.push(src);
    } else {
      const rel = (tag.attrs.get('rel') ?? '').toLowerCase();
      const href = tag.attrs.get('href');
      if (keys.length !== 2 || typeof href !== 'string') {
        throw new Error(`${page.html}: link tag is not in an allowed form: ${tag.raw.slice(0, 80)}`);
      }
      if (rel === 'stylesheet') stylesheets.push(href);
      else if (rel === 'prefetch') prefetches.push(href);
      else if (rel === 'icon' && href.startsWith('data:')) icons += 1;
      else throw new Error(`${page.html}: link tag is not in an allowed form: ${tag.raw.slice(0, 80)}`);
    }
  }
  if (icons > 1) throw new Error(`${page.html}: more than one favicon link`);
  for (const [kind, found, sequences] of [
    ['script', scripts, expected.scripts],
    ['stylesheet', stylesheets, expected.stylesheets],
    ['prefetch', prefetches, expected.prefetches],
  ]) {
    const matches = sequences.some((sequence) => sequence.length === found.length &&
      sequence.every((want, i) => (want instanceof RegExp ? want.test(found[i]) : want === found[i])));
    if (!matches) {
      const describe = sequences
        .map((sequence) => `[${sequence.map(String).join(', ')}]`)
        .join(' or ');
      throw new Error(`${page.html}: ${kind} tags [${found.join(', ')}] do not match ${describe}`);
    }
  }
}

/* The tag sequences a page may carry: before the rewrite its source
 * lists or its previous bundle tags, after it exactly the new bundle
 * tags (and no stylesheet tag for an empty CSS list). */
function expectedTags(page, bundles, phase, bundlesByName = {}, urls = null) {
  /* Before the rewrite a vendored tag carries no hash or a previous
   * build's; after it, exactly the current content hash. */
  const vendored = (page.vendored ?? []).map((url) => {
    if (phase === 'output') return urls.tags.get(url);
    return new RegExp(`^${url.replaceAll('.', '\\.')}(\\?v=[0-9a-f]+)?$`);
  });
  const sequence = (kind, files) => {
    if (files.length === 0) return [[]];
    if (phase === 'output') return [[bundles[kind].url]];
    // The bundle's own file name, which for a shared CSS bundle is
    // the first page with that source list, not this page.
    const previous = new RegExp(
      `^/assets/dist/${bundles[kind].fileName.replace('.', '\\.')}(\\?v=[0-9a-f]+)?$`,
    );
    return [files.map((rel) => `/${rel}`), [previous]];
  };
  return {
    scripts: sequence('js', page.js).map((urls) => [...vendored, ...urls]),
    stylesheets: sequence('css', page.css),
    prefetches: [(page.prefetch ?? []).map((url) => {
      const match = url.match(/^\/assets\/dist\/([a-z0-9-]+)\.(js|css)$/);
      if (!match) return url;
      if (phase === 'output') return bundlesByName[match[1]][match[2]].url;
      return new RegExp(
        `^/assets/dist/${match[1]}\\.${match[2]}(\\?v=[0-9a-f]+)?$`,
      );
    })],
  };
}

function main() {
  assertManifest();
  assertAllSourcesUsed();
  const urls = vendoredUrls();
  assertVendoredHashReferences(urls);
  const generatedSource = vendoredUrlSource(urls);
  const sourceOverrides = { [VENDORED_URL_SOURCE]: generatedSource };
  /* Generate and check every page in memory before writing any of it. */
  const bundleOutputs = [];
  const htmlOutputs = [];
  const logs = [];
  /* Bundles first, all of them: a page may prefetch another page's
   * bundle, whose hashed URL the prefetch tag must carry. */
  const bundlesByName = {};
  /* CSS bundles by source list: pages with an identical list share
   * the bundle the first of them built (the header above), so it is
   * built, logged and written once. JS bundles are per page and
   * never looked up here. */
  const cssBySourceList = new Map();
  for (const page of PAGES) {
    const bundles = {};
    for (const [kind, files, build] of [
      ['js', page.js, bundleJs],
      ['css', page.css, bundleCss],
    ]) {
      if (files.length === 0) continue;
      const sourceList = kind === 'css' ? JSON.stringify(files) : null;
      let bundle = sourceList === null ? undefined : cssBySourceList.get(sourceList);
      if (!bundle) {
        const body = kind === 'js' ? build(files, sourceOverrides) : build(files);
        const fileName = bundleFileName(page, kind);
        bundle = { fileName, body, url: `/assets/dist/${fileName}?v=${versionHashOf(body)}` };
        if (sourceList !== null) cssBySourceList.set(sourceList, bundle);
        bundleOutputs.push(bundle);
        const sourceBytes = files.reduce(
          (sum, rel) => sum + (Object.hasOwn(sourceOverrides, rel)
            ? Buffer.byteLength(sourceOverrides[rel])
            : fs.statSync(path.join(PUBLIC, rel)).size),
          0,
        );
        logs.push(`${fileName}: ${files.length} files, ${sourceBytes} -> ${body.length} bytes`);
      }
      bundles[kind] = bundle;
    }
    bundlesByName[page.name] = bundles;
  }
  for (const page of PAGES) {
    const html = fs.readFileSync(path.join(PUBLIC, page.html), 'utf8');
    const bundles = bundlesByName[page.name];
    assertKnownTags(html, page, expectedTags(page, bundles, 'input', bundlesByName, urls));
    let rewritten = html;
    for (const kind of ['js', 'css']) {
      if (bundles[kind]) rewritten = rewriteTags(rewritten, page, kind, bundles[kind].url);
    }
    for (const url of page.vendored ?? []) {
      rewritten = rewriteVendored(rewritten, page, url, urls.tags.get(url));
    }
    for (const url of page.prefetch ?? []) {
      const match = url.match(/^\/assets\/dist\/([a-z0-9-]+)\.(js|css)$/);
      if (!match) continue;
      const hashed = bundlesByName[match[1]][match[2]].url;
      rewritten = rewritePrefetch(rewritten, page, url, hashed);
    }
    assertKnownTags(rewritten, page, expectedTags(page, bundles, 'output', bundlesByName, urls));
    htmlOutputs.push({ html: page.html, body: rewritten });
  }
  fs.mkdirSync(DIST, { recursive: true });
  /* Sweep staging remnants a killed build left beside its
   * destinations (the bundle directory and the pages'
   * directories). The staging name carries its process's pid: a
   * remnant is dropped only when that pid is dead, or is this
   * process's pid before this process has staged anything (a
   * pid-reuse leftover). A live pid's remnant is a build still
   * running beside this one and is left alone. */
  const stagingRemnant = /\.yoroxy-build-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
  const sweepDirs = new Set([
    DIST,
    path.dirname(path.join(PUBLIC, VENDORED_URL_SOURCE)),
    ...htmlOutputs.map((output) => path.dirname(path.join(PUBLIC, output.html))),
  ]);
  for (const dir of sweepDirs) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const match = entry.isFile() && stagingRemnant.exec(entry.name);
      if (!match) continue;
      const pid = Number(match[1]);
      let alive = pid !== process.pid;
      if (alive) {
        try {
          process.kill(pid, 0);
        } catch (err) {
          alive = err.code !== 'ESRCH';
        }
      }
      if (!alive) fs.rmSync(path.join(dir, entry.name));
    }
  }
  const written = new Set(bundleOutputs.map((bundle) => bundle.fileName));
  /* Outputs whose bytes already match are left alone (no mtime churn
   * on an unchanged build). The rest are staged to temporary files
   * beside their destinations and renamed into place only once every
   * stage succeeded; a failure before the renames leaves every
   * destination untouched, and a failure during them restores
   * whatever was already renamed, best-effort. */
  const outputs = [
    ...bundleOutputs.map((bundle) => ({
      dest: path.join(DIST, bundle.fileName),
      body: bundle.body,
    })),
    ...htmlOutputs.map((output) => ({
      dest: path.join(PUBLIC, output.html),
      body: Buffer.from(output.body, 'utf8'),
    })),
    {
      dest: path.join(PUBLIC, VENDORED_URL_SOURCE),
      body: Buffer.from(generatedSource, 'utf8'),
    },
  ].map((output) => {
    /* What stands at the destination now, by kind: a restore after
     * a failed rename must put back the same kind - a symlink is
     * recreated as a link to its recorded target, not as a regular
     * file holding the target's bytes, and a dangling link (which
     * existsSync and readFileSync both miss) is not lost either.
     * The already-matching check reads through a link only to a
     * regular file: the target's kind is stated first, so a link
     * to a FIFO is refused by name like a FIFO standing at the
     * destination itself, instead of blocking the read. A link
     * whose target cannot be stated (dangling, a loop, or
     * unreadable) has no bytes to match and is replaced by the
     * staged rename like any other non-matching output. */
    let stat = null;
    try {
      stat = fs.lstatSync(output.dest);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (stat?.isSymbolicLink()) {
      let target = null;
      try {
        target = fs.statSync(output.dest);
      } catch { /* dangling or unreadable target: no bytes to match */ }
      if (target && !target.isFile()) {
        throw new Error(
          `${path.relative(ROOT, output.dest)} is a symlink to something that ` +
          'is not a regular file; refusing to read or replace it'
        );
      }
      let previous = null;
      if (target) {
        try {
          previous = fs.readFileSync(output.dest);
        } catch { /* unreadable target: no bytes to match */ }
      }
      return { ...output, previous, linkTarget: fs.readlinkSync(output.dest),
        mode: target?.isFile() ? target.mode & 0o7777 : null };
    }
    if (stat && !stat.isFile()) {
      // Neither a regular file nor a symlink: reading it could
      // block (a FIFO with no writer), and the staged rename
      // would replace something that is not build output.
      throw new Error(
        `${path.relative(ROOT, output.dest)} exists and is not a regular file or a symlink; ` +
        'refusing to read or replace it'
      );
    }
    return {
      ...output,
      previous: stat ? fs.readFileSync(output.dest) : null,
      linkTarget: null,
      mode: stat ? stat.mode & 0o7777 : null,
    };
  }).filter((output) => !output.previous?.equals(output.body));
  const staged = [];
  try {
    for (const output of outputs) {
      // A random name opened with wx: a leftover or planted file at
      // a predictable temp path is never followed or overwritten.
      // Registered in `staged` before the write, so a write that
      // fails partway still has its temp removed by the catch
      // below instead of leaving a partial staging file behind.
      const temp = `${output.dest}.yoroxy-build-${process.pid}-${randomUUID()}.tmp`;
      const entry = { ...output, temp, renamed: false };
      staged.push(entry);
      fs.writeFileSync(temp, output.body, { flag: 'wx' });
      // The rename replaces the destination, so a standing
      // destination's mode is carried onto the staged file
      // first; a fresh temp file's default mode would
      // silently widen or narrow it.
      if (output.mode !== null) fs.chmodSync(temp, output.mode);
    }
    for (const output of staged) {
      fs.renameSync(output.temp, output.dest);
      output.renamed = true;
    }
  } catch (err) {
    // Staged temps go first, before any destination is restored:
    // a temp left beside its destination could be mistaken for
    // build output by a later run.
    for (const output of staged) {
      if (output.renamed) continue;
      try { fs.rmSync(output.temp, { force: true }); } catch { /* reported below */ }
    }
    for (const output of staged) {
      try {
        if (output.renamed) {
          if (output.linkTarget !== null) {
            fs.rmSync(output.dest, { force: true });
            fs.symlinkSync(output.linkTarget, output.dest);
          } else if (output.previous) fs.writeFileSync(output.dest, output.previous);
          else fs.rmSync(output.dest, { force: true });
        }
      } catch { /* the original failure is the one to report */ }
    }
    throw err;
  }
  /* Drop bundles no page produces any more. Only regular .js/.css
   * files and .js/.css symlinks are dropped (a link is removed as
   * a link, never followed to its target); anything else in the
   * bundle directory (a subdirectory, another name, a live
   * build's staging file) is not this build's output and is left
   * alone. Staging remnants are the sweep before staging, above. */
  for (const entry of fs.readdirSync(DIST, { withFileTypes: true })) {
    if (written.has(entry.name) || !(entry.isFile() || entry.isSymbolicLink())) continue;
    if (/\.(?:js|css)$/.test(entry.name)) {
      fs.rmSync(path.join(DIST, entry.name));
    }
  }
  for (const line of logs) console.log(line);
}

/* Run only when invoked directly, including through a symlink to this
 * file: argv[1] is the path as invoked, import.meta.url the resolved
 * module, so both sides are realpath-resolved before comparing. If
 * resolution fails but the invoked name is this file's name, it
 * looks like a direct invocation that cannot be confirmed, so it
 * fails loudly instead of exiting 0 having built nothing; an
 * unrelated argv[1] is an import, and simply does not run.
 * This check is duplicated in verify-vendor.mjs rather than shared:
 * the structure spec copies each script into a scratch tree with
 * only its own inputs - this one with the src/server modules and
 * esbuild it imports, verify-vendor.mjs with nothing but the
 * vendored files it measures - so a helper shared between the two
 * would be one more file both scratch copies must carry. */
const invokedDirectly = (() => {
  if (process.argv[1] === undefined) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch (err) {
    if (path.basename(process.argv[1]) === path.basename(fileURLToPath(import.meta.url))) {
      console.error(`cannot resolve the invoked script path ${process.argv[1]}: ${err.message}`);
      process.exit(1);
    }
    return false;
  }
})();

if (invokedDirectly) {
  // No arguments are defined; one passed anyway (a typo'd flag, a
  // stale invocation) is a usage error, not silently ignored - the
  // same shape verify-vendor.mjs uses for its one optional flag.
  const args = process.argv.slice(2);
  if (args.length > 0) {
    console.error(`usage: node scripts/build-assets.mjs (got ${args.length} argument(s))`);
    process.exit(2);
  }
  try {
    main();
  } catch (err) {
    // A refusal this script states is one FAIL line, as
    // verify-vendor.mjs reports it: every refusal below throws
    // a plain Error carrying its reason, and the fs and esbuild
    // failures that reach here are plain Errors whose messages
    // name the path or the transform error. Anything else (a
    // TypeError from a bug in this script) is not a refusal and
    // is rethrown, so its stack stands instead of being
    // flattened into the refusal form.
    if (err?.constructor !== Error) throw err;
    console.error('FAIL: ' + err.message);
    process.exit(1);
  }
}
