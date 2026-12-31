/*
 * Reads the browser scripts (public/assets/js) as text and works out which
 * file defines which member of the shared Yoroxy namespace (`Y.foo = ...`,
 * `Y.ui.bar = ...`) and which file uses it. No browser: static analysis only,
 * used by the structure specs.
 *
 * The scan models exactly the forms the scripts use: members are
 * defined by a plain assignment `Y.<member> = ...` (a shared
 * sub-namespace may be initialised with `Y.ui = Y.ui || {}`, which
 * defines no member) and read as `Y.<member>` (a member may be
 * aliased after reading it, `var C = Y.config`, because the read
 * itself is what the dependency graph needs; whitespace around the
 * dot, `Y . config`, is the same form and is read the same way).
 * Names are read as plainly spelled: an identifier carrying a
 * unicode escape is not read as the name it spells, so
 * `Y.confi\u0067` counts as a member named confi, not config, and
 * an escaped Y or Yoroxy is not seen at all - deliberate
 * obfuscation of that kind is what review sees, not this scan.
 * Everything else plainly spelled that could define or hide a
 * member is an error here rather than a silently wrong graph: a
 * member defined twice (in one file or two; the later definition
 * would overwrite the earlier at load time), a compound or
 * logical assignment, an increment, a delete, or a destructuring
 * target naming a member,
 * a sub-namespace member defined onto Y.<member> by
 * defineProperty, assign, or Reflect, or named by bracket access
 * (`Y.ui['toast']`),
 * the namespace itself used as a value (aliased, passed as an
 * argument, returned, destructured, bracket-accessed, or defined
 * onto), and the namespace reached or defined through the global
 * object other than the initialisation and boot-seal's delete -
 * bracket access there under a name spelled or concatenated to
 * 'Yoroxy' (or built from a literal fragment and something else,
 * which could spell it), a write through bracket access there
 * under any name, Object.assign onto it, and defineProperty onto
 * it under a name that is not a plain string literal other than
 * 'Yoroxy'. A plain read by a computed name (`global[name]`,
 * which the settings page uses for the storage objects) stays
 * allowed: what a variable holds is not modelled here, so a
 * read of the namespace that way, written through an alias
 * afterwards, is outside what this scan can see - the same
 * limit as aliasing through a function return. Comments and
 * string text are blanked first, so naming a form there is not
 * taking it.
 */
import { read, walk, REGEX_AFTER_KEYWORD } from './repo-files.mjs';
const JS_DIR = 'public/assets/js';
const MEMBER = '[A-Za-z_$][\\w$]*';

/*
 * The source with comments, string/template literal text, and
 * regex literal bodies blanked out (newlines and length kept, so
 * positions and line-based reads see the same layout): a member
 * named in a comment, a string, or a regex is not a definition
 * or a use, and an unseen form spelled there is not a form the
 * code takes. Template substitutions are code and stay.
 *
 * This is a lexer for the forms the scripts use, not a parser.
 * A regex literal is recognised where one can start (after an
 * operator, a keyword such as return, or at the start), as
 * opposed to a division slash, which follows a value; its body
 * is blanked with escapes and character classes honoured, so a
 * quote, backtick, or comment marker inside it (the patch has
 * /"/ and /^['"]|['"]$/) starts no string or comment here. The
 * one ambiguity left is a regex after a closing paren or brace
 * (`if (x) /re/.test(y)`), which this lexer takes for a
 * division: a quote inside such a regex then reads as an
 * unterminated string and is refused below, and its braces, if
 * any, as unbalanced, but a body with neither is read as code,
 * so a Y.<member> spelled inside one counts as a use.
 * An unterminated string, template, or comment is refused for
 * the same reason: in valid code it cannot happen, so it means
 * a marker this lexer misread, and blanking on past it would
 * silently hide whatever followed.
 */
function blankCommentsAndStrings(source, file, keepStrings = false) {
  const out = source.split('');
  const blank = (i) => { if (out[i] !== '\n') out[i] = ' '; };
  const blankString = (i) => { if (!keepStrings) blank(i); };
  const fail = (what) => {
    throw new Error(`${file}: ${what} is a form the namespace scan cannot see; use Y.<member>`);
  };
  // A stack of template frames: { template: true } while in
  // template text, { depth } while in a ${ } substitution, whose
  // closing brace at depth 0 returns to the template text.
  const stack = [];
  // Whether a '/' here would be a division (it follows a value)
  // or start a regex literal.
  let afterValue = false;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1] ?? '';
    const top = stack[stack.length - 1];
    if (top && top.template) {
      if (ch === '\\') { blankString(i++); if (i < source.length) blankString(i++); continue; }
      if (ch === '`') { blankString(i++); stack.pop(); afterValue = true; continue; }
      if (ch === '$' && next === '{') {
        blankString(i++); blankString(i++);
        stack.push({ depth: 1 });
        afterValue = false;
        continue;
      }
      blankString(i++);
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') blank(i++);
      continue;
    }
    if (ch === '/' && next === '*') {
      blank(i++); blank(i++);
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) blank(i++);
      if (i >= source.length) fail('an unterminated comment');
      blank(i++); blank(i++);
      continue;
    }
    if (ch === "'" || ch === '"') {
      blankString(i++);
      let closed = false;
      while (i < source.length) {
        if (source[i] === '\\') { blankString(i++); if (i < source.length) blankString(i++); continue; }
        if (source[i] === ch) { blankString(i++); closed = true; break; }
        if (source[i] === '\n') break;
        blankString(i++);
      }
      if (!closed) fail('an unterminated string (a quote inside a regex literal?)');
      afterValue = true;
      continue;
    }
    if (ch === '`') {
      blankString(i++);
      stack.push({ template: true });
      continue;
    }
    if (ch === '/' && !afterValue && next !== '=') {
      // A regex literal, if one closes on this line: scan it
      // (character classes included) before deciding, so a
      // division the afterValue tracking misjudged is left as
      // code when no closing slash exists.
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < source.length && source[j] !== '\n') {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        else if (source[j] === '/' && !inClass) { closed = true; break; }
        j++;
      }
      if (closed) {
        while (i <= j) blank(i++);
        while (i < source.length && /[a-z]/i.test(source[i])) blank(i++); // flags
        afterValue = true;
        continue;
      }
      // No closing slash: a division after all.
      i++;
      afterValue = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < source.length && /[\w$]/.test(source[j])) j++;
      // A keyword spelled as a property name (`obj.return / 2`)
      // is a value like any other identifier; only the keyword
      // itself lets a regex follow.
      let k = i - 1;
      while (k >= 0 && /\s/.test(source[k])) k--;
      afterValue = source[k] === '.'
        || !REGEX_AFTER_KEYWORD.has(source.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < source.length && /[\w$.]/.test(source[j])) j++;
      afterValue = true;
      i = j;
      continue;
    }
    if (top && !top.template && (ch === '{' || ch === '}')) {
      if (ch === '{') top.depth++;
      else {
        top.depth--;
        if (top.depth === 0) {
          stack.pop();
          blankString(i++);
          continue;
        }
      }
    }
    if (/\s/.test(ch)) { i++; continue; }
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      i += 2;
      afterValue = true;
      continue;
    }
    afterValue = ch === ')' || ch === ']' || ch === '}';
    i++;
  }
  if (stack.length > 0) fail('an unterminated template literal');
  return out.join('');
}

/*
 * The forms the scan cannot see, judged by what is left after the
 * forms it can see are taken out. The modelled spellings are the
 * namespace initialisation every script carries
 * (`var Y = (global.Yoroxy = global.Yoroxy || {});`, or the
 * read-only `var Y = global.Yoroxy;` the internal pages use),
 * boot-seal's `delete global.Yoroxy;`, and `Y.<member>` itself
 * (whitespace around the dots included). An unrelated property
 * or object key named Y or Yoroxy (`obj.Y`, `{ Y: 1 }`) is not
 * the namespace and is taken out too. Whatever `Y` or `Yoroxy`
 * token then remains is the namespace used some other way -
 * aliased (`var Z = Y, W = 1`), passed as an argument
 * (`register(Y)`), returned, destructured, bracket-accessed
 * (`Y['config']`, `Y?.config`), reached through the global
 * object (`globalThis.Yoroxy.config`), or defined onto
 * (`Object.defineProperty(Y, 'config', ...)`) - and each would
 * hide a definition or a use from the graph below, so it is
 * refused rather than modelled. The spellings that hide the
 * name in a string are judged on the comment-free text with
 * strings kept, and refused in every form that could name the
 * namespace: bracket access to the global object under a name
 * that is, or is concatenated or templated from literal
 * fragments that could make, 'Yoroxy', a write through bracket
 * access there under any name, Object.assign onto the global
 * object, and defineProperty onto it under anything but a
 * plain string literal naming something else. (Defining some
 * other name onto the global object by a literal is ordinary
 * code and stays allowed, as does reading it by a computed
 * name.) A member written other than by plain
 * assignment - compound or logical assignment, increment,
 * delete, a destructuring or for-head target - is refused on
 * the blanked text: it defines (or removes) a member the
 * plain-assignment reader below would not count.
 */
function unseenForm(blanked, stringsKept) {
  for (const m of stringsKept.matchAll(/\bdefinePropert(?:y|ies)\s*\(\s*(?:global|window|globalThis|self)\s*,/g)) {
    const rest = stringsKept.slice(m.index + m[0].length);
    const literal = rest.match(/^\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1\s*,/);
    if (!literal || literal[2] === 'Yoroxy') {
      return 'defining the Yoroxy namespace onto the global object, or defining onto it under a computed name';
    }
  }
  for (const m of stringsKept.matchAll(/\b(?:global|window|globalThis|self)\s*\[([^\]]*)\]/g)) {
    const name = m[1].trim();
    if (!/['"`]/.test(name)) continue; // a computed read; see above
    const parts = name.split('+').map((part) => part.trim());
    const literals = parts.map((part) => part.match(/^(['"`])((?:(?!\1)[^\\]|\\.)*)\1$/));
    if (literals.some((literal) => literal === null
        || literal[2].includes('\\') || literal[2].includes('${'))
      || literals.map((literal) => literal[2]).join('') === 'Yoroxy') {
      return 'reaching the namespace by bracket access to the global object';
    }
  }
  if (new RegExp(
    `\\b(?:global|window|globalThis|self)\\s*\\[[^\\]]*\\]\\s*` +
    `(?:\\.\\s*${MEMBER}\\s*|\\[[^\\]]*\\]\\s*)?` +
    `(?:=(?!=)|\\|\\|=|&&=|\\?\\?=|\\+\\+|--|[-+*/%&|^]=)`
  ).test(blanked)) {
    return 'writing through bracket access to the global object';
  }
  if (/\bObject\s*\.\s*assign\s*\(\s*(?:global|window|globalThis|self)\b/.test(blanked)) {
    return 'assigning onto the global object';
  }
  if (/\bReflect\s*\.\s*(?:defineProperty|set)\s*\(\s*(?:global|window|globalThis|self)\b/.test(blanked)) {
    return 'defining onto the global object through Reflect';
  }
  // The same defining forms one level down: Y.ui is a modelled
  // form, so defining onto it (or naming its member by bracket
  // access) would not trip the namespace-as-value refusal below,
  // and the plain-assignment reader would count no definition -
  // or, for a bracket read, no use - for the member named.
  if (/\b(?:Object\s*\.\s*(?:defineProperty|defineProperties|assign)|Reflect\s*\.\s*(?:defineProperty|set))\s*\(\s*Y\s*\./.test(blanked)) {
    return 'defining a namespace member onto Y.<member> other than by plain assignment';
  }
  if (new RegExp(`\\bY\\s*\\.\\s*${MEMBER}\\s*\\[`).test(blanked)) {
    return 'naming a namespace member by bracket access';
  }
  const member = `Y\\s*\\.\\s*${MEMBER}(?:\\s*\\.\\s*${MEMBER})?`;
  if (new RegExp(`\\b${member}\\s*(?:\\|\\|=|&&=|\\?\\?=|\\+\\+|--|\\*\\*=|<<=|>>>=|>>=|[-+*/%&|^]=)`).test(blanked)
    || new RegExp(`(?:\\+\\+|--)\\s*${member}\\b`).test(blanked)
    || new RegExp(`\\bdelete\\s+${member}\\b`).test(blanked)) {
    return 'writing a namespace member other than by plain assignment';
  }
  if (new RegExp(`\\{[^;]*?\\b${member}[^;]*?\\}\\s*=(?!=)`).test(blanked)
    || new RegExp(`(?:^|[;(\\n,]\\s*)\\[[^;]*?\\b${member}[^;]*?\\]\\s*=(?!=)`, 'm').test(blanked)
    || new RegExp(`\\bfor\\s*\\(\\s*(?:var\\s+|let\\s+|const\\s+)?(?:${member}|\\{[^}]*\\b${member}[^}]*\\}|\\[[^\\]]*\\b${member}[^\\]]*\\])\\s*(?:of|in)\\b`).test(blanked)) {
    return 'defining a namespace member by destructuring';
  }
  const rest = blanked
    .replace(/\bvar\s+Y\s*=\s*\(\s*global\s*\.\s*Yoroxy\s*=\s*global\s*\.\s*Yoroxy\s*\|\|\s*\{\s*\}\s*\)\s*;/g, ' ')
    .replace(/\bvar\s+Y\s*=\s*global\s*\.\s*Yoroxy\s*;/g, ' ')
    .replace(/\bdelete\s+global\s*\.\s*Yoroxy\s*;/g, ' ')
    .replace(new RegExp(`\\bY\\s*\\.\\s*${MEMBER}(?:\\s*\\.\\s*${MEMBER})?`, 'g'), ' ')
    .replace(/\b(?:global|window|globalThis|self)\s*\.\s*Yoroxy\b/g, ' Yoroxy ')
    .replace(/\.\s*(?:Y|Yoroxy)\b/g, '.prop')
    .replace(/([{,]\s*)(?:Y|Yoroxy)(\s*:)/g, '$1key$2');
  if (/\bY\b/.test(rest)) return 'using the Y namespace itself as a value';
  if (/\bYoroxy\b/.test(rest)) return 'reaching the namespace other than as Y.<member>';
  return null;
}

/**
 * `sources` (a Map of repo-relative path -> text) is injectable so
 * the structure spec can pin the duplicate/alias refusals above;
 * by default the browser scripts are read from the tree. The
 * default scan is memoised for the process: several specs in one
 * process ask for the same tree, and no caller mutates the result.
 */
let defaultScan = null;

export function scanBrowserScripts(sources = null) {
  if (sources === null) {
    defaultScan ??= scanBrowserScriptsUncached();
    return defaultScan;
  }
  return scanBrowserScriptsUncached(sources);
}

function scanBrowserScriptsUncached(sources = null) {
  const files = sources
    ? [...sources.keys()].sort()
    : walk(JS_DIR, (f) => f.endsWith('.js')).sort();
  const raw = sources ?? new Map(files.map((f) => [f, read(f)]));
  sources = new Map(
    [...raw].map(([f, text]) => [f, blankCommentsAndStrings(text, f)])
  );
  for (const [f, s] of sources) {
    const what = unseenForm(s, blankCommentsAndStrings(raw.get(f), f, true));
    if (what) {
      throw new Error(`${f}: ${what} is a form the namespace scan cannot see; use Y.<member>`);
    }
  }
  const defines = new Map(); // "ui.toast" / "config" -> file
  const define = (key, f) => {
    const previous = defines.get(key);
    if (previous) {
      throw new Error(previous === f
        ? `Y.${key} is defined twice in ${f}; the later definition would overwrite the earlier`
        : `Y.${key} is defined by both ${previous} and ${f}; the later load would overwrite the earlier`);
    }
    defines.set(key, f);
  };
  for (const [f, s] of sources) {
    // `Y.ui = Y.ui || {}` only initialises a namespace shared by
    // several files; members are what count. The initialisation
    // of some other member (`Y.x = Y.y || {}`) is a definition
    // of x like any other, so the exclusion names the same member,
    // and only the empty object is an initialisation: a non-empty
    // fallback (`Y.ui = Y.ui || { toast: ... }`) defines the
    // member and is counted.
    for (const m of s.matchAll(new RegExp(
      `\\bY\\s*\\.\\s*(${MEMBER})(?:\\s*\\.\\s*(${MEMBER}))?\\s*=(?!=)` +
      `(?!\\s*Y\\s*\\.\\s*\\1(?:\\s*\\.\\s*\\2)?\\s*\\|\\|\\s*\\{\\s*\\})`, 'g'
    ))) define(m[2] ? `${m[1]}.${m[2]}` : m[1], f);
  }

  /** The file that defines the namespace member a reference `Y.a` / `Y.a.b` names, or undefined. */
  function ownerOf(a, b) {
    const key = b && defines.has(`${a}.${b}`) ? `${a}.${b}` : a;
    return defines.get(key);
  }

  /** Every file whose members `file` refers to anywhere in its text. */
  function usesOf(file) {
    const used = new Set();
    for (const m of sources.get(file).matchAll(new RegExp(`\\bY\\s*\\.\\s*(${MEMBER})(?:\\s*\\.\\s*(${MEMBER}))?`, 'g'))) {
      const owner = ownerOf(m[1], m[2]);
      if (owner && owner !== file) used.add(owner);
      // Y.a.b stands on Y.a: assigning or reading it uses the
      // file that defines Y.a as well as the one that defines
      // Y.a.b, when those are different files.
      const parent = m[2] && defines.get(m[1]);
      if (parent && parent !== file) used.add(parent);
    }
    return used;
  }

  /**
   * Files whose members `file` uses while it loads: references
   * outside any function body, plus those in a function body
   * that is invoked where it is defined (the wrapper every
   * script carries, or another immediate call), whose body runs
   * at load too. A reference on a continuation line of a
   * top-level statement, or in a top-level block or object
   * literal, is a load-time use like one on the statement's
   * first line, so this is judged by the brace structure, not
   * by indentation. A function stored and called later from the
   * top level is not followed: its body's uses are deferred
   * here, as they are for any other function, and a script that
   * needs a member at load must name it outside the function.
   * Braces in strings, comments, and regex literals are already
   * blanked, so the braces left are the code's own; an
   * unbalanced brace is refused rather than guessed at.
   */
  function loadTimeUsesOf(file) {
    const text = sources.get(file);
    const used = new Set();
    // Each open brace: whether it opens a function body, and for
    // a function body the owners its references name, held until
    // the body closes and it is known whether it was invoked
    // where it stands.
    const stack = [];
    const record = (owner) => {
      if (!owner || owner === file) return;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].fn) { stack[k].uses.add(owner); return; }
      }
      used.add(owner);
    };
    const token = new RegExp(`\\bY\\s*\\.\\s*(${MEMBER})(?:\\s*\\.\\s*(${MEMBER}))?|[{}]`, 'g');
    for (const m of text.matchAll(token)) {
      if (m[1] !== undefined) {
        record(ownerOf(m[1], m[2]));
        if (m[2]) record(defines.get(m[1]));
        continue;
      }
      if (m[0] === '{') {
        const before = text.slice(Math.max(0, m.index - 300), m.index);
        const method = before.match(/(?:^|[^\w$.])(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*$/);
        const fnKeyword = before.match(
          /\bfunction\s*(?:[A-Za-z_$][\w$]*)?\s*\([^()]*\)\s*$/);
        const fn = fnKeyword !== null
          || /=>\s*$/.test(before)
          || (method !== null
            && !['if', 'for', 'while', 'switch', 'catch', 'with'].includes(method[1]));
        // A function declaration is the one function form a
        // following template literal does not invoke: it stands
        // as the next statement. An expression form (after an
        // operator, a paren, a keyword) is invoked by one.
        const beforeFn = fnKeyword
          ? before.slice(0, fnKeyword.index).trimEnd() : '';
        const declaration = fnKeyword !== null &&
          (beforeFn === '' || /[;{}]$/.test(beforeFn) ||
            /\b(?:export|default|async)$/.test(beforeFn));
        stack.push({ fn, declaration, uses: new Set() });
        continue;
      }
      const frame = stack.pop();
      if (!frame) {
        throw new Error(`${file}: an unbalanced closing brace is a form the namespace scan cannot see; use Y.<member>`);
      }
      if (!frame.fn) continue;
      // Invoked where it stands: `})()`, `}()`, `}.call(...)`,
      // `}).apply(...)`, and the same calls spelled with `?.`,
      // through a `bind(...)` that is itself called, or as a
      // tagged template - the body ran at load, so its uses are
      // the enclosing context's uses.
      const after = text.slice(m.index + 1, m.index + 40);
      // The tagged form is read in the raw text: the masked
      // text blanks a template literal whole, backticks
      // included, so it cannot tell the tag from a deferred
      // statement standing after the brace.
      const rawAfter = raw.get(file).slice(m.index + 1, m.index + 40);
      if (/^\s*\)?\s*(?:\?\.\s*)?\(/.test(after) ||
          /^\s*\)?\s*(?:\?\.|\.)\s*(?:call|apply)\s*\(/.test(after) ||
          /^\s*\)?\s*(?:\?\.|\.)\s*bind\s*\([^()]*\)\s*(?:\?\.\s*)?\(/.test(after) ||
          (!frame.declaration && /^\s*\)?\s*`/.test(rawAfter))) {
        for (const owner of frame.uses) record(owner);
      }
    }
    if (stack.length > 0) {
      throw new Error(`${file}: an unbalanced opening brace is a form the namespace scan cannot see; use Y.<member>`);
    }
    return used;
  }

  return { files, sources, defines, usesOf, loadTimeUsesOf };
}
