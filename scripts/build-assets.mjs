/*
 * Builds the per-page asset bundles under public/assets/dist/ and points
 * each page at its bundle.
 *
 * The sources under public/assets/js/ and public/assets/css/ are the
 * editable originals: classic scripts that register on window.Yoroxy in
 * load order, and plain stylesheets. A page's JS bundle is its sources
 * in that order, each wrapped in its own try/catch, minified with
 * esbuild: a source that throws while loading is reported with
 * console.error (naming the source file) and does not stop the sources
 * after it, so the last source of every bundle, common/boot-seal.js,
 * runs even when an earlier source failed. A CSS bundle is its sources
 * concatenated in order and minified.
 *
 * Each page references its bundle as /assets/dist/<name>.js?v=<hash>,
 * where <hash> is the first 12 hex digits of the bundle's SHA-256. The
 * reference in the HTML is rewritten here, so a changed bundle always
 * gets a changed URL. Output is a pure function of the sources and the
 * pinned esbuild version: no timestamps, no hashes in the bundle text.
 *
 * The build fails, before writing anything, when the manifest or a page
 * does not match what the bundles assume: duplicate page names, page
 * paths or sources; a page under public/ missing from the manifest; a
 * .js/.css source in no bundle; a <script> or <link> tag in a page
 * other than the manifest's bundle (or its source list), the page's
 * vendored scripts and an inline data: favicon; an empty stylesheet
 * list on a page that links a stylesheet; url() or @import in a
 * stylesheet; a script source, or the generated bundle, that does not
 * parse as a classic script (import/export included); or any esbuild
 * warning. Every page is generated and checked in memory first, so a
 * failed build leaves the previous bundles and pages untouched.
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
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DIST = path.join(PUBLIC, 'assets', 'dist');
const BOOT_SEAL = 'assets/js/common/boot-seal.js';

/* Browser floor for the generated code. The stylesheets use color-mix(),
 * so the CSS target is the first releases that support it; esbuild
 * prefixes or rewrites newer syntax for them (for example
 * -webkit-backdrop-filter for Safari 16.2). */
const JS_TARGET = 'es2022';
const CSS_TARGET = ['chrome111', 'firefox113', 'safari16.2'];

/* Page composition: the sources each page loads, in load order. Paths are
 * relative to public/. Vendored scripts (public/scramjet/) are not part
 * of a bundle; a page that loads them lists them under `vendored`, in
 * load order before its bundle; documents a page prefetches are listed
 * under `prefetch`; no other script or link tag may appear in the page. Exported, with the bundle builders below, so the
 * tests can check the manifest and that dist/ matches the sources
 * without rewriting files. */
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
    prefetch: ['/shell-ui.html'],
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
    vendored: [
      '/scramjet/scramjet.js',
      '/scramjet/controller.api.js',
      '/scramjet/libcurl.js',
    ],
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
  return files.map((rel) => [rel, fs.readFileSync(path.join(PUBLIC, rel), 'utf8')]);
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
    throw new Error(`${label}: does not parse as a classic script (${err.message})`);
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

export function bundleJs(files) {
  const joined = readSources(files).map(([rel, code]) => {
    assertClassicScript(code, rel);
    const label = JSON.stringify(`[yoroxy] ${rel} failed to load`);
    return `try {\n${code}\n} catch (error) {\n  console.error(${label}, error);\n}`;
  }).join('\n');
  const result = transformSync(joined, {
    loader: 'js',
    minify: true,
    target: JS_TARGET,
    charset: 'utf8',
    legalComments: 'none',
    banner: '/* eslint-disable */',
  });
  assertNoWarnings(result, `JS bundle of ${files.join(', ')}`);
  assertClassicScript(result.code, `JS bundle of ${files.join(', ')}`);
  return Buffer.from(result.code, 'utf8');
}

export function bundleCss(files) {
  const joined = readSources(files).map(([rel, code]) => {
    /* A url() or @import would reference a file the bundle does not
     * contain (or an external origin); the stylesheets are
     * self-contained. Comments and strings are blanked first so that
     * mentioning url() in either is not a reference. */
    const bare = code.replace(
      /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '',
    );
    const reference = bare.match(/\burl\s*\(|@import\b/i);
    if (reference) {
      throw new Error(
        `${rel}: ${reference[0]} references a file outside the bundle; ` +
        'stylesheets must be self-contained',
      );
    }
    return code;
  }).join('\n');
  const result = transformSync(joined, {
    loader: 'css',
    minify: true,
    target: CSS_TARGET,
    charset: 'utf8',
    legalComments: 'none',
  });
  assertNoWarnings(result, `CSS bundle of ${files.join(', ')}`);
  return Buffer.from(result.code, 'utf8');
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

function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'dist' ? [] : walkFiles(full);
    return [path.relative(PUBLIC, full).split(path.sep).join('/')];
  });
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
      }
    }
    if (page.js.at(-1) !== BOOT_SEAL) {
      throw new Error(`${page.html}: the JS source list must end with ${BOOT_SEAL}`);
    }
    const prefetch = page.prefetch ?? [];
    assertNoDuplicates(prefetch, `prefetch in ${page.html}`);
    for (const url of prefetch) {
      if (!/^\/[a-z0-9./-]+\.html$/.test(url) || url.split('/').includes('..')) {
        throw new Error(`${page.html}: prefetch is not a plain same-origin .html path: ${url}`);
      }
      if (!fs.existsSync(path.join(PUBLIC, url))) {
        throw new Error(`${page.html}: prefetched document does not exist: ${url}`);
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
  const unlisted = walkFiles(PUBLIC).filter((rel) => rel.endsWith('.html') && !listed.has(rel));
  if (unlisted.length > 0) {
    throw new Error(`pages in no manifest entry: ${unlisted.join(', ')} (add them above)`);
  }
}

/* Every source file must belong to at least one bundle: an unlisted file
 * would ship unminified or not at all, and either way unnoticed. Only
 * .js/.css files are sources; anything else in those trees is not the
 * build's to judge. */
function assertAllSourcesUsed() {
  const used = new Set(PAGES.flatMap((p) => [...p.js, ...p.css]));
  const unused = [
    ...walkFiles(path.join(PUBLIC, 'assets', 'js')).filter((rel) => rel.endsWith('.js')),
    ...walkFiles(path.join(PUBLIC, 'assets', 'css')).filter((rel) => rel.endsWith('.css')),
  ].filter((rel) => !used.has(rel));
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
 * other link allowed is one inline data: favicon. Tags must be
 * in the exact forms below, so an inline script, a module script, extra
 * attributes or an external reference fail the build instead of shipping
 * unchecked. `expected` holds the acceptable URL sequences per kind,
 * each entry a string or a RegExp (the bundle reference before the
 * rewrite, whose ?v= hash is whatever the last build wrote).
 */
function assertKnownTags(html, page, expected) {
  const tags = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<link\b[^>]*>/gi)];
  const openings = (html.match(/<(?:script|link)\b/gi) ?? []).length;
  if (tags.length !== openings) {
    throw new Error(`${page.html}: a <script> or <link> tag is malformed or unclosed`);
  }
  const scripts = [];
  const stylesheets = [];
  const prefetches = [];
  let icons = 0;
  for (const [tag] of tags) {
    let match;
    if ((match = tag.match(/^<script src="([^"]+)"><\/script>$/))) {
      scripts.push(match[1]);
    } else if ((match = tag.match(/^<link rel="stylesheet" href="([^"]+)" \/>$/))) {
      stylesheets.push(match[1]);
    } else if ((match = tag.match(/^<link rel="prefetch" href="([^"]+)" \/>$/))) {
      prefetches.push(match[1]);
    } else if (/^<link rel="icon" href="data:[^"]*" \/>$/.test(tag)) {
      icons += 1;
    } else {
      throw new Error(`${page.html}: script/link tag is not in an allowed form: ${tag}`);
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
function expectedTags(page, bundles, phase) {
  const vendored = page.vendored ?? [];
  const sequence = (kind, files) => {
    if (files.length === 0) return [[]];
    if (phase === 'output') return [[bundles[kind].url]];
    const previous = new RegExp(`^/assets/dist/${page.name}\\.${kind}(\\?v=[0-9a-f]{12})?$`);
    return [files.map((rel) => `/${rel}`), [previous]];
  };
  return {
    scripts: sequence('js', page.js).map((urls) => [...vendored, ...urls]),
    stylesheets: sequence('css', page.css),
    prefetches: [page.prefetch ?? []],
  };
}

function main() {
  assertManifest();
  assertAllSourcesUsed();
  /* Generate and check every page in memory before writing any of it. */
  const bundleOutputs = [];
  const htmlOutputs = [];
  const logs = [];
  for (const page of PAGES) {
    const html = fs.readFileSync(path.join(PUBLIC, page.html), 'utf8');
    const bundles = {};
    for (const [kind, files, build] of [
      ['js', page.js, bundleJs],
      ['css', page.css, bundleCss],
    ]) {
      if (files.length === 0) continue;
      const body = build(files);
      const fileName = `${page.name}.${kind}`;
      bundles[kind] = { fileName, body, url: `/assets/dist/${fileName}?v=${hashOf(body)}` };
      const sourceBytes = files.reduce(
        (sum, rel) => sum + fs.statSync(path.join(PUBLIC, rel)).size, 0,
      );
      logs.push(`${fileName}: ${files.length} files, ${sourceBytes} -> ${body.length} bytes`);
    }
    assertKnownTags(html, page, expectedTags(page, bundles, 'input'));
    let rewritten = html;
    for (const kind of ['js', 'css']) {
      if (bundles[kind]) rewritten = rewriteTags(rewritten, page, kind, bundles[kind].url);
    }
    assertKnownTags(rewritten, page, expectedTags(page, bundles, 'output'));
    for (const bundle of Object.values(bundles)) bundleOutputs.push(bundle);
    htmlOutputs.push({ html: page.html, body: rewritten });
  }
  fs.mkdirSync(DIST, { recursive: true });
  const written = new Set();
  for (const bundle of bundleOutputs) {
    fs.writeFileSync(path.join(DIST, bundle.fileName), bundle.body);
    written.add(bundle.fileName);
  }
  for (const output of htmlOutputs) {
    fs.writeFileSync(path.join(PUBLIC, output.html), output.body);
  }
  /* Drop bundles no page produces any more. */
  for (const entry of fs.readdirSync(DIST)) {
    if (!written.has(entry)) fs.rmSync(path.join(DIST, entry), { recursive: true });
  }
  for (const line of logs) console.log(line);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
