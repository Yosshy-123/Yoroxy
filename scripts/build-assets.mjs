/*
 * Builds the per-page asset bundles under public/assets/dist/ and points
 * each page at its bundle.
 *
 * The sources under public/assets/js/ and public/assets/css/ are the
 * editable originals: classic scripts that register on window.Yoroxy in
 * load order, and plain stylesheets. A page's bundle is its sources
 * concatenated in that order and minified with esbuild, so the bundle
 * runs exactly the code the individual tags ran, in one request. The
 * last script of every bundle is common/boot-seal.js, as it is in the
 * source lists below.
 *
 * Each page references its bundle as /assets/dist/<name>.js?v=<hash>,
 * where <hash> is the first 12 hex digits of the bundle's SHA-256. The
 * reference in the HTML is rewritten here, so a changed bundle always
 * gets a changed URL. Output is a pure function of the sources and the
 * pinned esbuild version: no timestamps, no hashes in the bundle text.
 *
 * Run after changing anything under public/assets/js/ or
 * public/assets/css/, or a page's source list below:
 *
 *   npm run build
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DIST = path.join(PUBLIC, 'assets', 'dist');

/* Page composition: the sources each page loads, in load order. Paths are
 * relative to public/. Vendored scripts (public/scramjet/) are not part
 * of a bundle; controller-host.html loads them before its bundle.
 * Exported, with the bundle builders below, so the tests can check the
 * manifest and that dist/ matches the sources without rewriting files. */
export const PAGES = [
  {
    html: 'index.html',
    name: 'launcher',
    css: ['assets/css/launcher.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/sw-register.js',
      'assets/js/pages/launcher.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'container.html',
    name: 'container',
    css: ['assets/css/tokens.css', 'assets/css/container.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/text.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/url-utils.js',
      'assets/js/common/sw-register.js',
      'assets/js/protocol/validators.js',
      'assets/js/protocol/ui-messages.js',
      'assets/js/protocol/ui-channel.js',
      'assets/js/container/tab-history.js',
      'assets/js/container/tab-model.js',
      'assets/js/container/tab-favicon.js',
      'assets/js/container/tab-sync-poller.js',
      'assets/js/container/tab-navigation.js',
      'assets/js/container/tab-registry.js',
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
    css: ['assets/css/tokens.css', 'assets/css/shell.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/protocol/validators.js',
      'assets/js/protocol/ui-messages.js',
      'assets/js/protocol/ui-channel.js',
      'assets/js/ui/toast.js',
      'assets/js/ui/context-menu.js',
      'assets/js/ui/tab-bar.js',
      'assets/js/ui/toolbar.js',
      'assets/js/ui/shortcuts.js',
      'assets/js/ui/shell-ui.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/controller-host.html',
    name: 'controller-host',
    css: [],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/sw-register.js',
      'assets/js/container/scramjet-patch.js',
      'assets/js/container/controller-host.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/newtab.html',
    name: 'newtab',
    css: ['assets/css/tokens.css', 'assets/css/newtab.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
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
      'assets/js/common/shell-client.js',
      'assets/js/pages/error.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/settings.html',
    name: 'settings',
    css: ['assets/css/tokens.css', 'assets/css/settings.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/pages/discord-link.js',
      'assets/js/pages/settings-engine-view.js',
      'assets/js/pages/settings.js',
      'assets/js/common/boot-seal.js',
    ],
  },
];

function readSources(files) {
  return files.map((rel) => fs.readFileSync(path.join(PUBLIC, rel), 'utf8'));
}

export function bundleJs(files) {
  const joined = readSources(files).join('\n;\n');
  const { code } = transformSync(joined, {
    loader: 'js',
    minify: true,
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    banner: '/* eslint-disable */',
  });
  return Buffer.from(code, 'utf8');
}

export function bundleCss(files) {
  const joined = readSources(files).join('\n');
  const { code } = transformSync(joined, {
    loader: 'css',
    minify: true,
    charset: 'utf8',
    legalComments: 'none',
  });
  return Buffer.from(code, 'utf8');
}

export function hashOf(body) {
  return crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
}

/*
 * Replaces the page's run of source tags (or its previous bundle tag)
 * with the single bundle tag. The tags found must be exactly the source
 * list above or the one bundle tag, so a page edited by hand to load
 * something else fails the build instead of silently dropping it.
 */
function rewriteTags(html, page, kind, bundleUrl) {
  const isJs = kind === 'js';
  const tagRe = isJs
    ? /<script src="(\/assets\/(?:js|dist)\/[^"]+)"><\/script>/g
    : /<link rel="stylesheet" href="(\/assets\/(?:css|dist)\/[^"]+)" \/>/g;
  const found = [...html.matchAll(tagRe)];
  const expected = (isJs ? page.js : page.css).map((rel) => '/' + rel);
  const urls = found.map((m) => m[1].split('?')[0]);
  const isSourceRun = urls.length === expected.length && urls.every((u, i) => u === expected[i]);
  const isBundleTag = urls.length === 1 && urls[0] === bundleUrl.split('?')[0];
  if (!isSourceRun && !isBundleTag) {
    throw new Error(
      `${page.html}: ${kind} tags [${urls.join(', ')}] match neither the source list ` +
      `[${expected.join(', ')}] nor the bundle ${bundleUrl.split('?')[0]}`,
    );
  }
  const tag = isJs
    ? `<script src="${bundleUrl}"></script>`
    : `<link rel="stylesheet" href="${bundleUrl}" />`;
  /* The run is contiguous in every page; splice by offsets so the
   * indentation of the first tag and everything around it stays. */
  const first = found[0];
  const last = found[found.length - 1];
  const between = html.slice(first.index, last.index + last[0].length);
  if (between.replace(tagRe, '').trim() !== '') {
    throw new Error(`${page.html}: ${kind} tags are not a contiguous run`);
  }
  return html.slice(0, first.index) + tag + html.slice(last.index + last[0].length);
}

/* Every source file must belong to at least one bundle: an unlisted file
 * would ship unminified or not at all, and either way unnoticed. */
function assertAllSourcesUsed() {
  const used = new Set(PAGES.flatMap((p) => [...p.js, ...p.css]));
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'dist' ? [] : walk(full);
    return [path.relative(PUBLIC, full).split(path.sep).join('/')];
  });
  const unused = [...walk(path.join(PUBLIC, 'assets', 'js')), ...walk(path.join(PUBLIC, 'assets', 'css'))]
    .filter((rel) => !used.has(rel));
  if (unused.length > 0) {
    throw new Error(`sources in no bundle: ${unused.join(', ')} (add them to a page above)`);
  }
}

function main() {
  assertAllSourcesUsed();
  fs.mkdirSync(DIST, { recursive: true });
  const written = new Set();
  for (const page of PAGES) {
    let html = fs.readFileSync(path.join(PUBLIC, page.html), 'utf8');
    const kinds = [
      ['js', page.js, bundleJs],
      ['css', page.css, bundleCss],
    ];
    for (const [kind, files, build] of kinds) {
      if (files.length === 0) continue;
      const body = build(files);
      const fileName = `${page.name}.${kind}`;
      fs.writeFileSync(path.join(DIST, fileName), body);
      written.add(fileName);
      const url = `/assets/dist/${fileName}?v=${hashOf(body)}`;
      html = rewriteTags(html, page, kind, url);
      const sourceBytes = files.reduce(
        (sum, rel) => sum + fs.statSync(path.join(PUBLIC, rel)).size, 0,
      );
      console.log(`${fileName}: ${files.length} files, ${sourceBytes} -> ${body.length} bytes`);
    }
    fs.writeFileSync(path.join(PUBLIC, page.html), html);
  }
  /* Drop bundles no page produces any more. */
  for (const entry of fs.readdirSync(DIST)) {
    if (!written.has(entry)) fs.rmSync(path.join(DIST, entry));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
