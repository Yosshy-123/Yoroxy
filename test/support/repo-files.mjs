/*
 * Repository file access for the static specs: the root, reading a
 * file by its repo-relative path, and walking a tree for the files a
 * filter accepts. Paths are repo-relative and spelled with forward
 * slashes on every platform. Generated trees that no static check
 * judges (the root node_modules and .git, and test/reports) are
 * never entered; the skip is by exact repo-relative path, so a
 * directory that merely shares one of those names elsewhere in the
 * tree is walked and judged like any other.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/*
 * One pass over JS/CSS source that knows where comments and literals
 * stand: string, template and regex literals are recognised, so a
 * comment marker inside one does not start a comment (and code after
 * it is not eaten), and a quote inside a comment does not start a
 * string. This is still not a parser: a regex literal is told from a
 * division by the token before it, a template literal's ${ } parts
 * count as part of the literal for span purposes, and `://` never
 * starts a line comment (an unquoted CSS url), so a line comment
 * written straight after a colon is read as code. The guards using
 * this accept those shapes; what they must not do is pass or fail on
 * comment text, or on a marker a literal merely contains.
 *
 * Returns the source with every comment character blanked to a space
 * (newlines kept, length unchanged, so an index into the result is
 * the same index into the source) and the [start, end) spans of the
 * string, template and regex literals.
 */
const REGEX_AFTER_KEYWORD = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'instanceof', 'new',
  'delete', 'void', 'yield', 'await', 'else', 'do',
]);

/* The static specs re-scan the same file texts many times in one
 * process; the result is read-only for every caller, so it is
 * memoised by the text itself for the process's lifetime. */
const scanCache = new Map();

export function scanSource(text) {
  const cached = scanCache.get(text);
  if (cached) return cached;
  const result = scanSourceUncached(text);
  scanCache.set(text, result);
  return result;
}

function scanSourceUncached(text) {
  const comments = [];
  const literals = [];
  // Template ${ } nesting: each entry is the brace depth at which a
  // } returns to the template literal that opened it.
  const templateDepths = [];
  let braceDepth = 0;
  // Whether a / here may open a regex: true at the start and after
  // an operator or a keyword that cannot end an expression.
  let regexAllowed = true;
  let i = 0;
  const blank = (from, to) => { comments.push([from, to]); };
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === '/' && next === '/' && text[i - 1] !== ':') {
      let stop = text.indexOf('\n', i);
      if (stop === -1) stop = text.length;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const start = i;
      i++;
      while (i < text.length && text[i] !== ch && text[i] !== '\n') {
        if (text[i] === '\\') i++;
        i++;
      }
      if (text[i] === ch) i++;
      literals.push([start, i]);
      regexAllowed = false;
      continue;
    }
    if (ch === '`') {
      const start = i;
      i++;
      let closed = false;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '`') { i++; closed = true; break; }
        if (text[i] === '$' && text[i + 1] === '{') {
          templateDepths.push({ start, depth: braceDepth });
          braceDepth++;
          i += 2;
          break;
        }
        i++;
      }
      if (closed) {
        literals.push([start, i]);
        regexAllowed = false;
      }
      continue;
    }
    if (ch === '{') { braceDepth++; regexAllowed = true; i++; continue; }
    if (ch === '}') {
      braceDepth--;
      const top = templateDepths[templateDepths.length - 1];
      if (top && braceDepth === top.depth) {
        // Back inside the template: resume it as a literal.
        templateDepths.pop();
        i++;
        let closed = false;
        while (i < text.length) {
          if (text[i] === '\\') { i += 2; continue; }
          if (text[i] === '`') { i++; closed = true; break; }
          if (text[i] === '$' && text[i + 1] === '{') {
            templateDepths.push({ start: top.start, depth: braceDepth });
            braceDepth++;
            i += 2;
            break;
          }
          i++;
        }
        if (closed) {
          literals.push([top.start, i]);
          regexAllowed = false;
        }
        continue;
      }
      regexAllowed = false;
      i++;
      continue;
    }
    if (ch === '/' && regexAllowed) {
      const start = i;
      i++;
      let inClass = false;
      let closed = false;
      while (i < text.length && text[i] !== '\n') {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '[') inClass = true;
        else if (text[i] === ']') inClass = false;
        else if (text[i] === '/' && !inClass) { i++; closed = true; break; }
        i++;
      }
      if (closed) {
        while (i < text.length &&
            ((text[i] >= 'a' && text[i] <= 'z') ||
             (text[i] >= 'A' && text[i] <= 'Z'))) i++;
        literals.push([start, i]);
        regexAllowed = false;
        continue;
      }
      i = start + 1;
      regexAllowed = true;
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
        ch === '_' || ch === '$') {
      let stop = i + 1;
      while (stop < text.length) {
        const c = text[stop];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
            (c >= '0' && c <= '9') || c === '_' || c === '$')) break;
        stop++;
      }
      regexAllowed = REGEX_AFTER_KEYWORD.has(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch >= '0' && ch <= '9') { regexAllowed = false; i++; continue; }
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      regexAllowed = ch !== ')' && ch !== ']';
    }
    i++;
  }
  // An unterminated template still stands as a literal to the end.
  for (const open of templateDepths) literals.push([open.start, text.length]);
  literals.sort((a, b) => a[0] - b[0]);
  let code = text;
  if (comments.length > 0) {
    const parts = [];
    let at = 0;
    for (const [from, to] of comments) {
      parts.push(text.slice(at, from));
      parts.push(text.slice(from, to).replace(/[^\n]/g, ' '));
      at = to;
    }
    parts.push(text.slice(at));
    code = parts.join('');
  }
  return { code, literals };
}

/**
 * Source text with block comments and line comments blanked out, for
 * guards that judge what the code says rather than what its comments
 * mention. Length and newlines are preserved. A banned word inside a
 * string still counts; see scanSource for the shapes this reader
 * does and does not distinguish.
 */
export const withoutComments = (text) => scanSource(text).code;

/** Repo-relative paths under `dir` (itself repo-relative, '.' for the
 * root) whose path `filter` accepts, in directory order. */
const SKIPPED = new Set(['node_modules', '.git', 'test/reports']);

export function walk(dir, filter, out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (SKIPPED.has(rel)) continue;
    if (entry.isDirectory()) walk(rel, filter, out);
    else if (filter(rel)) out.push(rel);
  }
  return out;
}
