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
 * (outside comments and <template> content) other than the manifest's
 * bundle (or its source list), the page's vendored scripts and an
 * inline data: favicon; a prefetch that is not a manifest page; an
 * empty stylesheet list on a page that links a stylesheet; a reference
 * out of a stylesheet (url() to anything but a data: URL, @import,
 * image-set(), image(), cross-fade()); a load vector in the page
 * itself (a <base href>, a meta refresh, a form action, an external
 * subresource, an @import in a <style> element); a script source, or the
 * generated bundle, that does not parse as a classic script
 * (import/export included); or any esbuild warning. Every page is
 * generated and checked in memory first, and outputs are staged to
 * temporary files and renamed into place, so a failed build leaves
 * the previous bundles and pages untouched.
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
 * -webkit-backdrop-filter for Safari 16.2). */
const BROWSER_TARGET = ['chrome111', 'firefox121', 'safari16.2'];

/* Page composition: the sources each page loads, in load order. Paths are
 * relative to public/. Vendored scripts (public/scramjet/) are not part
 * of a bundle; a page that loads them lists them under `vendored`, in
 * load order before its bundle; documents a page prefetches are listed
 * under `prefetch`; no other script or link tag may appear in the page.
 * Exported, with the bundle builders below, so the tests can check the
 * manifest and that dist/ matches the sources without rewriting files.
 * The new-tab page loads url-utils.js without url-codec.js: it only
 * resolves address-bar input, which needs no codec (see the note in
 * common/url-utils.js). */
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
    prefetch: ['/shell-ui.html', '/assets/dist/shell-ui.css'],
    css: ['assets/css/tokens.css', 'assets/css/container.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/text.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/url-codec.js',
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
    css: ['assets/css/tokens.css', 'assets/css/shell.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/origin-display.js',
      'assets/js/protocol/validators.js',
      'assets/js/protocol/ui-messages.js',
      'assets/js/protocol/ui-channel.js',
      'assets/js/ui/toast.js',
      'assets/js/ui/context-menu.js',
      'assets/js/ui/tab-bar.js',
      'assets/js/ui/toolbar.js',
      'assets/js/ui/find-bar.js',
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
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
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
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/common/url-codec.js',
      'assets/js/pages/internal-common.js',
      'assets/js/pages/settings-engine-view.js',
      'assets/js/pages/settings.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/history.html',
    name: 'history',
    css: ['assets/css/tokens.css', 'assets/css/settings.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/pages/internal-common.js',
      'assets/js/pages/history.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/bookmarks.html',
    name: 'bookmarks',
    css: ['assets/css/tokens.css', 'assets/css/settings.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/pages/internal-common.js',
      'assets/js/pages/bookmarks.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/downloads.html',
    name: 'downloads',
    css: ['assets/css/tokens.css', 'assets/css/settings.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/pages/internal-common.js',
      'assets/js/pages/downloads.js',
      'assets/js/common/boot-seal.js',
    ],
  },
  {
    html: 'internal/version.html',
    name: 'version',
    css: ['assets/css/tokens.css', 'assets/css/settings.css'],
    js: [
      'assets/js/common/config.js',
      'assets/js/common/icons.js',
      'assets/js/common/shell-client.js',
      'assets/js/common/origin-display.js',
      'assets/js/common/settings/schema.js',
      'assets/js/common/settings/persistence.js',
      'assets/js/common/settings/engines.js',
      'assets/js/common/settings/store.js',
      'assets/js/common/theme.js',
      'assets/js/pages/internal-common.js',
      'assets/js/pages/discord-link.js',
      'assets/js/pages/version.js',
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
    // The IIFE is the isolation: var and function declarations at a
    // source's top level hoist to the IIFE, never to the bundle
    // scope, so no source can collide with or leak into another.
    return `(() => {\ntry {\n${code}\n} catch (error) {\n  console.error(${label}, error);\n}\n})();`;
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
 * A reference out of the stylesheet: url() to anything but a data:
 * URL (a data: URL is self-contained by construction, so it is the
 * one reference a bundle may carry), @import, and the image
 * functions that take a URL without url() (image-set(), image(),
 * cross-fade()). The scan is a small tokenizer: comments and strings
 * are skipped as the CSS parser skips them - an unterminated
 * comment runs to the end of the file, an unterminated string to
 * the end of its line - so mentioning a reference in either is not
 * a reference, and neither can hide one after it. An escaped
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
        if (code[j] === '"' || code[j] === "'") j += 1;
        if (/^data:/i.test(code.slice(j, j + 5))) {
          i = j + 5;
          continue;
        }
      }
      return reference;
    }
    i += 1;
  }
  return null;
}

export function bundleCss(files) {
  const joined = readSources(files).map(([rel, code]) => {
    /* The stylesheets are self-contained: a reference would name a
     * file the bundle does not contain, or an external origin. */
    const reference = cssReference(code);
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
      `CSS bundle of ${files.join(', ')}: ${reference[0]} references a file ` +
      'outside the bundle; stylesheets must be self-contained',
    );
  }
  return Buffer.from(result.code, 'utf8');
}

/* The ?v= hash: the same computation the server verifies against
 * (static-dirs.js), shared so the two cannot drift apart. */
export function hashOf(body) {
  return versionHashOf(body);
}

/*
 * The live tags of a page, from a small HTML tokenizer rather than
 * regexes over masked text. Comments (including the abrupt
 * <!--> and <!---> forms and bogus comments), <template> content
 * and the raw text of <script>/<style>/<textarea>/<title> are inert
 * or text, never tags; attribute values are read with their quotes,
 * so a ">" inside a quoted value does not end the tag and a tag
 * spelled inside a value is not a tag. Each tag carries its
 * lower-cased name, its attributes (first spelling wins, as in
 * HTML), its raw text and its offsets in the original page, and
 * raw-text elements carry their content.
 */
/*
 * Character references in an attribute value, decoded as the HTML
 * parser decodes them before any URL or keyword check reads the
 * value: numeric references (decimal and hex, semicolon or not) and
 * the named references that spell ASCII punctuation, whitespace and
 * controls - the ones a load vector can be spelled with
 * (https&#58;//..., &Tab;https://..., a meta refresh named
 * ref&#114;esh). A named reference without its semicolon is not
 * decoded in an attribute when an alphanumeric or '=' follows, as
 * in HTML; an unknown name is left as written.
 */
const NAMED_ENTITIES = {
  amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>',
  quot: '"', QUOT: '"', apos: "'", colon: ':', sol: '/', bsol: '\\',
  Tab: '\t', NewLine: '\n', excl: '!', num: '#', dollar: '$',
  percnt: '%', lpar: '(', rpar: ')', ast: '*', plus: '+',
  comma: ',', hyphen: '-', period: '.', semi: ';', equals: '=',
  quest: '?', commat: '@', lsqb: '[', rsqb: ']', Hat: '^',
  lowbar: '_', grave: '`', lcub: '{', verbar: '|', rcub: '}',
  tilde: '~', nbsp: '\u00a0',
};
function decodeEntities(value) {
  return value.replace(
    /&(?:#([0-9]+);?|#[xX]([0-9a-fA-F]+);?|([A-Za-z][A-Za-z0-9]+);|([A-Za-z][A-Za-z0-9]+)(?![A-Za-z0-9=]))/g,
    (match, decimal, hex, named, bareNamed) => {
      if (decimal !== undefined || hex !== undefined) {
        const code = decimal !== undefined
          ? parseInt(decimal, 10) : parseInt(hex, 16);
        if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return '\ufffd';
        }
        return String.fromCodePoint(code);
      }
      const name = named ?? bareNamed;
      return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : match;
    },
  );
}

function parseLiveTags(html) {
  const tags = [];
  const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
  let templateDepth = 0;
  let i = 0;
  const parseTag = (start) => {
    // html[start] is '<' and html[start + 1] is a letter.
    let j = start + 1;
    while (j < html.length && /[a-zA-Z0-9-]/.test(html[j])) j += 1;
    const name = html.slice(start + 1, j).toLowerCase();
    const attrs = new Map();
    let selfClosing = false;
    while (j < html.length) {
      while (j < html.length && /\s/.test(html[j])) j += 1;
      if (html.startsWith('/>', j)) {
        selfClosing = true;
        j += 2;
        break;
      }
      if (html[j] === '>') {
        j += 1;
        break;
      }
      if (j >= html.length) break;
      const nameStart = j;
      while (j < html.length && !/[\s=/>]/.test(html[j])) j += 1;
      const attrName = html.slice(nameStart, j).toLowerCase();
      let value = null;
      let k = j;
      while (k < html.length && /\s/.test(html[k])) k += 1;
      if (html[k] === '=') {
        k += 1;
        while (k < html.length && /\s/.test(html[k])) k += 1;
        const quote = html[k];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, k + 1);
          value = html.slice(k + 1, end === -1 ? html.length : end);
          j = end === -1 ? html.length : end + 1;
        } else {
          const valueStart = k;
          while (k < html.length && !/[\s>]/.test(html[k])) k += 1;
          value = html.slice(valueStart, k);
          j = k;
        }
      }
      if (attrName && !attrs.has(attrName)) {
        attrs.set(attrName, value === null ? null : decodeEntities(value));
      }
      if (j === nameStart) j += 1; // a stray character: never stall
    }
    return { name, attrs, selfClosing, index: start, end: j, raw: html.slice(start, j) };
  };

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;
    if (html.startsWith('<!--', i)) {
      // Abruptly closed comments are complete comments in HTML.
      if (html.startsWith('<!-->', i)) { i += 5; continue; }
      if (html.startsWith('<!--->', i)) { i += 6; continue; }
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', i) || html.startsWith('<?', i)) {
      // Bogus comment (doctype included): runs to the next '>'.
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    if (html.startsWith('</', i)) {
      const close = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/.exec(html.slice(i));
      if (close) {
        if (close[1].toLowerCase() === 'template' && templateDepth > 0) templateDepth -= 1;
        i += close[0].length;
        continue;
      }
      // '</' not followed by a name is a bogus comment too.
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    if (!/[a-zA-Z]/.test(html[i + 1] ?? '')) {
      i += 1; // a lone '<' in text
      continue;
    }
    const tag = parseTag(i);
    i = tag.end;
    if (templateDepth > 0) {
      // Template content is inert; only nesting is tracked. A
      // comment inside a template was handled above and cannot
      // close it.
      if (tag.name === 'template') templateDepth += 1;
      continue;
    }
    if (tag.name === 'template') {
      templateDepth = 1;
      tags.push(tag);
      continue;
    }
    if (RAW_TEXT.has(tag.name)) {
      const closeRe = new RegExp(`</${tag.name}(?=[\\s/>])`, 'gi');
      closeRe.lastIndex = i;
      const close = closeRe.exec(html);
      tag.content = close ? html.slice(i, close.index) : html.slice(i);
      if (close) {
        const gt = html.indexOf('>', close.index);
        tag.end = gt === -1 ? html.length : gt + 1;
        tag.raw = html.slice(tag.index, tag.end);
        i = tag.end;
      } else {
        tag.end = html.length;
        tag.raw = html.slice(tag.index);
        i = html.length;
      }
    }
    tags.push(tag);
  }
  return tags;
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
    const href = tag.name === 'link' && tag.attrs.get('rel') === 'stylesheet'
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

function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    const rel = path.relative(PUBLIC, full).split(path.sep).join('/');
    // Only the bundle output directory is build output; a directory
    // named dist anywhere else holds sources like any other.
    if (entry.isDirectory()) return rel === 'assets/dist' ? [] : walkFiles(full);
    return [rel];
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
      if (/^\/[a-z0-9./-]+\.html$/.test(url) && !url.split('/').includes('..')) {
        if (!PAGES.some((p) => '/' + p.html === url)) {
          throw new Error(`${page.html}: prefetched document is not a manifest page: ${url}`);
        }
      } else if (/^\/assets\/dist\/[a-z0-9-]+\.(?:js|css)$/.test(url)) {
        const [name, kind] = url.slice('/assets/dist/'.length).split('.');
        const owner = PAGES.find((p) => p.name === name);
        if (!owner || owner[kind].length === 0) {
          throw new Error(`${page.html}: prefetched bundle is not a manifest bundle: ${url}`);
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
 * would ship unminified or not at all, and either way unnoticed. Only
 * .js/.css files are sources; anything else in those trees is not the
 * build's to judge. */
function assertAllSourcesUsed() {
  const used = new Set(PAGES.flatMap((p) => [...p.js, ...p.css]));
  const unused = [
    ...walkFiles(path.join(PUBLIC, 'assets', 'js')).filter((rel) => rel.toLowerCase().endsWith('.js')),
    ...walkFiles(path.join(PUBLIC, 'assets', 'css')).filter((rel) => rel.toLowerCase().endsWith('.css')),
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
 * other link allowed is one inline data: favicon. Tags must carry
 * exactly the attributes of those forms, so an inline script, a module
 * script, extra attributes or an external reference fail the build
 * instead of shipping unchecked. `expected` holds the acceptable URL
 * sequences per kind, each entry a string or a RegExp (the bundle
 * reference before the rewrite, whose ?v= hash is whatever the last
 * build wrote, at whatever length it wrote it).
 *
 * The page's other load vectors are refused outright, not left to
 * the CSP: a <base href> (it would retarget every relative URL), a
 * meta refresh, a form action or a submitter's formaction, an
 * external subresource (img, iframe, embed, object, media and
 * their sources, a video poster, an SVG image or use reference;
 * data: and same-origin references are the page's own), and a
 * reference out of a <style> element, judged by the same rule as a
 * stylesheet's. The CSP is the second line for anything a future
 * element adds; these are the vectors that exist, checked where
 * the page is authored.
 */
export function assertKnownTags(html, page, expected) {
  const tags = parseLiveTags(html);
  /* Judged as the URL parser reads the value: tabs and newlines are
   * stripped anywhere in it, leading C0 controls and spaces too,
   * and a backslash stands where a slash would in a special-scheme
   * or protocol-relative reference. Attribute values arrive here
   * with character references already decoded (parseLiveTags). */
  const isExternal = (value) => {
    if (typeof value !== 'string') return false;
    let read = value.replace(/[\t\n\r]/g, '').replace(/\\/g, '/');
    while (read && read.charCodeAt(0) <= 0x20) read = read.slice(1);
    return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(read) &&
      !/^(?:data|blob):/i.test(read);
  };
  for (const tag of tags) {
    if (tag.name === 'base' && tag.attrs.has('href')) {
      throw new Error(`${page.html}: <base href> is not allowed in a shell page`);
    }
    if (
      tag.name === 'meta' &&
      (tag.attrs.get('http-equiv') ?? '').trim().toLowerCase() === 'refresh'
    ) {
      throw new Error(`${page.html}: meta refresh is not allowed in a shell page`);
    }
    if (tag.name === 'form' && tag.attrs.has('action')) {
      throw new Error(`${page.html}: <form action> is not allowed in a shell page`);
    }
    if (tag.attrs.has('formaction')) {
      throw new Error(`${page.html}: formaction is not allowed in a shell page`);
    }
    if (tag.name === 'style' && cssReference(tag.content ?? '')) {
      throw new Error(`${page.html}: <style> references a file outside the page`);
    }
    const subresource =
      (['img', 'image', 'iframe', 'embed', 'video', 'audio', 'source', 'track', 'input'].includes(tag.name) &&
        tag.attrs.get('src')) ||
      (tag.name === 'object' && tag.attrs.get('data')) ||
      (tag.name === 'video' && tag.attrs.get('poster')) ||
      ((tag.name === 'image' || tag.name === 'use') &&
        (tag.attrs.get('href') ?? tag.attrs.get('xlink:href')));
    if (subresource && isExternal(subresource)) {
      throw new Error(`${page.html}: external subresource in <${tag.name}> is not allowed`);
    }
    const srcset = tag.name === 'img' ? tag.attrs.get('srcset') : null;
    if (srcset && srcset.split(',').some((candidate) => isExternal(candidate.trim()))) {
      throw new Error(`${page.html}: external subresource in <${tag.name}> is not allowed`);
    }
  }
  const scripts = [];
  const stylesheets = [];
  const prefetches = [];
  let icons = 0;
  for (const tag of tags) {
    if (tag.name !== 'script' && tag.name !== 'link') continue;
    const keys = [...tag.attrs.keys()];
    if (tag.name === 'script') {
      const src = tag.attrs.get('src');
      if (keys.length !== 1 || typeof src !== 'string' || (tag.content ?? '').trim() !== '') {
        throw new Error(`${page.html}: script tag is not in an allowed form: ${tag.raw.slice(0, 80)}`);
      }
      scripts.push(src);
    } else {
      const rel = tag.attrs.get('rel');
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
function expectedTags(page, bundles, phase, bundlesByName = {}) {
  const vendored = page.vendored ?? [];
  const sequence = (kind, files) => {
    if (files.length === 0) return [[]];
    if (phase === 'output') return [[bundles[kind].url]];
    const previous = new RegExp(
      `^/assets/dist/${page.name}\\.${kind}(\\?v=[0-9a-f]+)?$`,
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
  /* Generate and check every page in memory before writing any of it. */
  const bundleOutputs = [];
  const htmlOutputs = [];
  const logs = [];
  /* Bundles first, all of them: a page may prefetch another page's
   * bundle, whose hashed URL the prefetch tag must carry. */
  const bundlesByName = {};
  for (const page of PAGES) {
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
    bundlesByName[page.name] = bundles;
    for (const bundle of Object.values(bundles)) bundleOutputs.push(bundle);
  }
  for (const page of PAGES) {
    const html = fs.readFileSync(path.join(PUBLIC, page.html), 'utf8');
    const bundles = bundlesByName[page.name];
    assertKnownTags(html, page, expectedTags(page, bundles, 'input', bundlesByName));
    let rewritten = html;
    for (const kind of ['js', 'css']) {
      if (bundles[kind]) rewritten = rewriteTags(rewritten, page, kind, bundles[kind].url);
    }
    for (const url of page.prefetch ?? []) {
      const match = url.match(/^\/assets\/dist\/([a-z0-9-]+)\.(js|css)$/);
      if (!match) continue;
      const hashed = bundlesByName[match[1]][match[2]].url;
      rewritten = rewritten.replace(
        new RegExp(`<link rel="prefetch" href="${url.replaceAll('.', '\\.')}(\\?v=[0-9a-f]+)?" />`),
        `<link rel="prefetch" href="${hashed}" />`,
      );
    }
    assertKnownTags(rewritten, page, expectedTags(page, bundles, 'output', bundlesByName));
    htmlOutputs.push({ html: page.html, body: rewritten });
  }
  fs.mkdirSync(DIST, { recursive: true });
  const written = new Set(bundleOutputs.map((bundle) => bundle.fileName));
  /* Outputs whose bytes already match are left alone (no mtime churn
   * on an unchanged build). The rest are staged to temporary files
   * beside their destinations and renamed into place only once every
   * stage succeeded; a failure before or during the renames restores
   * whatever was already renamed, so pages and bundles never mix old
   * and new. */
  const outputs = [
    ...bundleOutputs.map((bundle) => ({
      dest: path.join(DIST, bundle.fileName),
      body: bundle.body,
    })),
    ...htmlOutputs.map((output) => ({
      dest: path.join(PUBLIC, output.html),
      body: Buffer.from(output.body, 'utf8'),
    })),
  ].map((output) => ({
    ...output,
    previous: fs.existsSync(output.dest) ? fs.readFileSync(output.dest) : null,
  })).filter((output) => !output.previous?.equals(output.body));
  const staged = [];
  try {
    for (const output of outputs) {
      // A random name opened with wx: a leftover or planted file at
      // a predictable temp path is never followed or overwritten.
      const temp = `${output.dest}.yoroxy-build-${process.pid}-${randomUUID()}.tmp`;
      fs.writeFileSync(temp, output.body, { flag: 'wx' });
      staged.push({ ...output, temp, renamed: false });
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
          if (output.previous) fs.writeFileSync(output.dest, output.previous);
          else fs.rmSync(output.dest, { force: true });
        }
      } catch { /* the original failure is the one to report */ }
    }
    throw err;
  }
  /* Drop bundles no page produces any more. */
  for (const entry of fs.readdirSync(DIST)) {
    if (!written.has(entry)) fs.rmSync(path.join(DIST, entry), { recursive: true });
  }
  for (const line of logs) console.log(line);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
