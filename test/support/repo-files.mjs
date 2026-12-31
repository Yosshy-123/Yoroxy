/*
 * Repository file access for the static specs: the root, reading a
 * file by its repo-relative path, and walking a tree for the files a
 * filter accepts. Paths are repo-relative and spelled with forward
 * slashes on every platform. Trees that no static check judges
 * the contents of (the generated root node_modules and .git and
 * test/reports, and the root editor directories .vscode and
 * .idea, whose local contents are a developer's own state and
 * whose presence in a CI checkout STRUCT-T2 refuses) are never
 * entered; the skip is by exact repo-relative path, so a
 * directory that merely shares one of those names elsewhere in the
 * tree is walked and judged like any other. The skip holds only
 * for a real directory at that path: a symlink (or any other
 * non-directory) standing there is refused, since what it points
 * at would stand outside every guard while, for a generated
 * tree, run-all and npm ci delete and write through the link as
 * if it were that tree - a node_modules symlinked in from
 * elsewhere therefore fails the static specs until it is a real
 * directory. Inside a
 * walked tree a
 * symlink (or any non-regular file) is refused rather than
 * followed or skipped, and a file whose extension is not one the
 * tree carries is refused rather than passed unseen: a symlinked
 * directory's contents and a source file under an unlisted
 * extension (a .ts or .cjs module) would otherwise stand outside
 * every guard, the test runner, and the lint patterns while still
 * being importable. The cost is that a deliberate new file kind -
 * a new asset extension, a symlinked fixture - fails here until
 * the allowlist below is extended in the same change, which is
 * the review the refusal exists for. A .gitignore or
 * .gitattributes below the root is refused the same way: only
 * the root pair is stated (its pattern lines pinned by
 * STRUCT-T2), and one deeper in the tree could hide source or
 * rewrite checkout bytes where no stated claim reads it.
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
 * count as part of the literal for span purposes, and `://` and the
 * `//` of an unquoted CSS url(//...) never start a line comment, so
 * a line comment written straight after a colon or as a url()
 * argument is read as code. A regex after `)` or `}` is read as a
 * division - telling a control-flow paren or a block brace from a
 * grouping paren or an object brace needs a parser - so a quote
 * inside such a regex can make the code after it read as part of a
 * string literal. The guards using this accept those shapes; what
 * they must not do is pass or fail on comment text, or on a marker
 * a literal merely contains.
 *
 * Returns the source with every comment character blanked to a space
 * (newlines kept, length unchanged, so an index into the result is
 * the same index into the source), the [start, end) spans of the
 * string, template and regex literals, and the [start, end) spans
 * of the comments themselves.
 */
/* A keyword that cannot end an expression, so a regex may follow
 * it - `default` and `extends` in their `export default /re/` and
 * `class A extends /re/` positions included: read as a division,
 * a quote inside such a regex would swallow the code after it as
 * a string. namespace-scan.mjs reads the same set from here, so
 * the two lexers cannot drift apart on which keywords those are. */
export const REGEX_AFTER_KEYWORD = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'instanceof', 'new',
  'delete', 'void', 'yield', 'await', 'else', 'do', 'throw',
  'default', 'extends',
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
    if (ch === '/' && next === '/') {
      // Not a comment in an unquoted CSS url: after a scheme colon
      // (url(https://...)) or straight after url( (url(//...), the
      // protocol-relative form, whitespace after the paren
      // included; the function name is case-insensitive in CSS).
      // The pair is code then, and no regex literal starts with
      // it - in JS `//` is always a comment - so it is consumed
      // as two slashes rather than read as an empty regex with
      // the host as its flags.
      let k = i - 1;
      while (k >= 0 && (text[k] === ' ' || text[k] === '\t' ||
          text[k] === '\n' || text[k] === '\r')) k--;
      const urlParen = text.slice(k - 3, k + 1).toLowerCase() === 'url(' &&
        !/[A-Za-z0-9_-]/.test(text[k - 4] ?? '');
      if (text[i - 1] === ':' || urlParen) {
        regexAllowed = false;
        i += 2;
        continue;
      }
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
      // A keyword spelled as a property name (obj.throw / 2) is a
      // value like any other identifier; only the keyword itself
      // lets a regex follow.
      let k = i - 1;
      while (k >= 0 && (text[k] === ' ' || text[k] === '\t' ||
          text[k] === '\n' || text[k] === '\r')) k--;
      regexAllowed = text[k] !== '.' &&
        REGEX_AFTER_KEYWORD.has(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch >= '0' && ch <= '9') { regexAllowed = false; i++; continue; }
    // ++ and -- end an expression (x++ / 2 is a division) and
    // cannot be followed by a regex operand either (++x, never
    // ++/re/), so a slash after one is a division.
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      regexAllowed = false;
      i += 2;
      continue;
    }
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
  return { code, literals, comments };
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
 * root) whose path `filter` accepts, in directory order. Every
 * entry met is judged before the filter sees it (header comment):
 * a symlink or other non-regular file, and a regular file whose
 * extension is outside the stated set, throw instead of being
 * skipped or passed unseen. The extensionless names the tree
 * carries (LICENSE and its vendored kin, the two root dotfiles)
 * are stated beside the set; the dotfiles are allowed at the
 * root only (the header comment). */
const SKIPPED = new Set([
  'node_modules', '.git', 'test/reports', '.vscode', '.idea',
]);
const KNOWN_EXTENSIONS = new Set([
  '.css', '.html', '.js', '.json', '.md', '.mjs', '.png', '.txt',
  '.wasm', '.woff2', '.yml',
]);
const KNOWN_EXTENSIONLESS = new Set([
  '.gitattributes', '.gitignore', 'LICENSE', 'LICENSE.LGPL-3.0',
]);

export function walk(dir, filter, out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (SKIPPED.has(rel)) {
      // Skipped only as the real directory it names (header
      // comment): a symlink there is not entered, but neither
      // is it passed unseen.
      if (entry.isDirectory()) continue;
      throw new Error(
        `${rel}: not a real directory; a symlink or other ` +
        'non-directory at a skipped tree stands outside the ' +
        'guards that enumerate the tree');
    }
    if (entry.isDirectory()) {
      walk(rel, filter, out);
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(
        `${rel}: not a regular file; a symlink or special file in a ` +
        'walked tree stands outside the guards that enumerate it');
    }
    if ((entry.name === '.gitignore' || entry.name === '.gitattributes') &&
        rel !== entry.name) {
      throw new Error(
        `${rel}: a ${entry.name} below the root stands outside the ` +
        'stated root pair; it could hide source or rewrite ' +
        'checkout bytes where no stated claim reads it');
    }
    const extension = path.posix.extname(entry.name);
    if (!KNOWN_EXTENSIONS.has(extension) &&
        !KNOWN_EXTENSIONLESS.has(entry.name)) {
      throw new Error(
        `${rel}: extension ${extension || '(none)'} is not one the ` +
        'tree carries; a source file under an unlisted extension ' +
        'stands outside the guards, the runner, and the lint');
    }
    if (filter(rel)) out.push(rel);
  }
  return out;
}
