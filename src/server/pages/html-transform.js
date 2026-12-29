/*
 * Turns one HTML page into the form the server sends:
 *
 *   - every live <script src> gets an `integrity` attribute
 *     (Subresource Integrity), computed from the file's bytes; or,
 *     for a sandboxed page (`inline: true`), the script text is
 *     written INTO the page;
 *   - the hashes of those scripts are collected for the
 *     Content-Security-Policy.
 *
 * Which tags are live is the shared tokenizer's judgement
 * (html-tags.js): a script spelled inside a comment, a <textarea>
 * or a <title> is text and is left alone, and a ">" inside a quoted
 * attribute value does not end a tag early.
 *
 * It refuses, with a message naming the page and the cause, a page
 * that contains an inline <script>, an unclosed <script>, an inline
 * event-handler attribute or a javascript: URL (they could not run
 * under the CSP), or whose script is missing, external, outside
 * public/, a symlink or not a regular file.
 *
 * Depends on node:fs/path/crypto and the tokenizer only. It knows
 * nothing about the policy text (csp.js) or which pages exist
 * (page-registry.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseLiveTags } from './html-tags.js';

/* Attributes whose value a browser reads as a URL that can carry a
 * javascript: scheme. */
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'data', 'poster', 'srcdoc']);

/*
 * An attribute value as the browser reads it, for the judgements
 * below: character references are decoded once. Numeric references
 * (with or without the semicolon, as HTML reads them) cover every
 * spelling of a scheme letter or the colon; of the named
 * references, the ones that can spell part of a javascript: URL -
 * a tab, a newline, the colon - are decoded, and the five markup
 * spellings with them. Any other named reference is left as
 * written: none of them spells an ASCII letter, a colon or URL
 * whitespace, so none can hide a scheme from the check below.
 */
const NAMED_REFS = Object.freeze({
  Tab: '\t',
  NewLine: '\n',
  colon: ':',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

function decodeAttrValue(value) {
  return value.replace(
    /&(?:#(?:[xX]([0-9a-fA-F]+)|(\d+));?|(Tab|NewLine|colon|amp|lt|gt|quot|apos);)/g,
    (_ref, hex, decimal, named) => {
      if (named) return NAMED_REFS[named];
      const code = parseInt(hex ?? decimal, hex ? 16 : 10);
      // A reference to nothing, a surrogate or past the last code
      // point reads as the replacement character in HTML.
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\uFFFD';
      return String.fromCodePoint(code);
    },
  );
}

/*
 * Whether an attribute value is a javascript: URL as the URL
 * parser reads it: tabs and newlines are removed wherever they
 * sit (so "java<TAB>script:" is the scheme), leading C0 controls
 * and spaces are trimmed, and the scheme itself is
 * case-insensitive. A space inside the scheme is not removed, so
 * "java script:" is a relative reference, not this.
 */
function isJavascriptUrl(value) {
  const cleaned = decodeAttrValue(value).replace(/[\t\n\r]/g, '');
  let start = 0;
  while (start < cleaned.length && cleaned.charCodeAt(start) <= 0x20) start += 1;
  return /^javascript:/i.test(cleaned.slice(start));
}

function readScriptBytes(publicDir, htmlRel, src) {
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(src) || /^[a-z][a-z0-9+.-]*:/i.test(src)) {
    throw new Error(`${htmlRel}: external script "${src}" is not allowed (only same-origin files under public/)`);
  }
  const clean = src.split(/[?#]/)[0];
  const abs = clean.startsWith('/')
    ? path.join(publicDir, clean)
    : path.join(publicDir, path.dirname(htmlRel), clean);
  const resolved = path.resolve(abs);
  if (resolved !== publicDir && !resolved.startsWith(publicDir + path.sep)) {
    throw new Error(`${htmlRel}: script "${src}" resolves outside public/`);
  }
  // Every component below public/ is checked, not only the file: a
  // symlinked directory would smuggle in a script from outside the
  // tree the path check above approved. The file itself must be a
  // regular file: reading a FIFO (or a device, or a socket) could
  // block the start-up forever, where naming it fails it at once.
  let current = publicDir;
  const parts = path.relative(publicDir, resolved).split(path.sep);
  for (let n = 0; n < parts.length; n += 1) {
    current = path.join(current, parts[n]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (err) {
      throw new Error(`${htmlRel}: cannot read script "${src}" (${err.code || err.message})`, { cause: err });
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`${htmlRel}: script "${src}" is a symlink; symlinked scripts are not allowed`);
    }
    if (n === parts.length - 1 && !stat.isFile()) {
      throw new Error(`${htmlRel}: script "${src}" is not a regular file`);
    }
  }
  try {
    return fs.readFileSync(resolved);
  } catch (err) {
    throw new Error(`${htmlRel}: cannot read script "${src}" (${err.code || err.message})`, { cause: err });
  }
}

function sha256Base64(data, encoding) {
  return 'sha256-' + crypto.createHash('sha256').update(data, encoding).digest('base64');
}

/**
 * Adds `integrity` to every live <script src> of one page and
 * collects the hashes. Returns { html, hashes: string[] } (hashes
 * are the bare `sha256-...` values).
 */
export function transformHtml(html, publicDir, htmlRel, { inline = false } = {}) {
  const hashes = [];
  const tags = parseLiveTags(html);

  // Checked on the page as written, before any script text is put
  // into it. A start tag the page ends inside is dropped by a
  // browser, so its attributes are not live and not judged; a
  // script is the exception below, where that same truncation is
  // refused rather than served broken.
  for (const tag of tags) {
    if (!tag.openClosed) continue;
    for (const attr of tag.attrList) {
      if (/^on[a-z]+$/.test(attr.name)) {
        throw new Error(`${htmlRel}: inline event-handler attribute in ${tag.raw.slice(0, 60)}`);
      }
      if (URL_ATTRS.has(attr.name) && typeof attr.value === 'string' && isJavascriptUrl(attr.value)) {
        throw new Error(`${htmlRel}: javascript: URL in ${tag.raw.slice(0, 60)}`);
      }
    }
  }

  let out = '';
  let cursor = 0;
  for (const tag of tags) {
    if (tag.name !== 'script') continue;
    const srcAttr = tag.attrs.get('src');
    const src = typeof srcAttr === 'string' ? decodeAttrValue(srcAttr) : null;
    if (!tag.openClosed || !tag.closed) {
      // No end tag (or the page ends inside the start tag): what
      // follows the script is its content to a browser, so the
      // page as written is not the page that would be served.
      throw new Error(
        `${htmlRel}: unclosed <script${src ? ` src="${src}"` : ''}> is not allowed`,
      );
    }
    if (!src) {
      throw new Error(`${htmlRel}: inline <script> is not allowed (the CSP would block it)`);
    }
    if ((tag.content ?? '').trim() !== '') {
      throw new Error(`${htmlRel}: <script src="${src}"> must not have a body`);
    }
    if (tag.attrList.some((a) => a.name === 'integrity')) {
      throw new Error(`${htmlRel}: <script src="${src}"> already has an integrity attribute (it is added by the server)`);
    }
    const bytes = readScriptBytes(publicDir, htmlRel, src);
    let replacement;
    if (inline) {
      // Attributes other than src (type, defer, ...) change how the
      // script runs; inlining would silently drop them, so refuse
      // instead of serving a page that behaves differently.
      const extra = tag.attrList.filter((a) => a.name !== 'src');
      if (extra.length > 0) {
        throw new Error(
          `${htmlRel}: <script src="${src}"> has attributes (${extra.map((a) => a.name).join(', ')}) ` +
          'that cannot be preserved when the script is inlined',
        );
      }
      const text = bytes.toString('utf8');
      if (/<\/script|<script|<!--/i.test(text)) {
        throw new Error(`${htmlRel}: script "${src}" contains markup that cannot be written inline`);
      }
      const hash = sha256Base64(text, 'utf8');
      if (!hashes.includes(hash)) hashes.push(hash);
      replacement = `<script>${text}</script>`;
    } else {
      const hash = sha256Base64(bytes);
      if (!hashes.includes(hash)) hashes.push(hash);
      // The start tag as written, with the integrity attribute
      // added before its closing bracket (a self-closing spelling
      // keeps its solidus after the new attribute, where a browser
      // reads the attribute and ignores the solidus).
      const open = html.slice(tag.index, tag.openEnd);
      replacement = open.replace(/\s*(\/?)>$/, ` integrity="${hash}"$1>`) + '</script>';
    }
    out += html.slice(cursor, tag.index) + replacement;
    cursor = tag.end;
  }
  out += html.slice(cursor);

  return { html: out, hashes };
}
