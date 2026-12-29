/*
 * The live tags of a page, from a small HTML tokenizer rather than
 * regexes over the raw text. Shared by the server's page generation
 * (html-transform.js, page-registry.js) and the asset build
 * (scripts/build-assets.mjs), so both judge the same markup live.
 *
 * Comments (including the abrupt <!--> and <!---> forms, the
 * incorrectly-closed --!> form, and bogus comments) are inert, never
 * tags. A <script> element's content is consumed as text up to its
 * end tag, and so is the RCDATA of <textarea> and <title>: a tag
 * spelled inside any of those is text, not markup. Attribute values
 * are read with their quotes, so a ">" inside a quoted value does
 * not end the tag and a tag spelled inside a value is not a tag.
 *
 * Each tag carries its lower-cased name, its attributes as a Map
 * (first spelling wins, as in HTML) and as a list in written order
 * (duplicates included, for a caller that refuses a repeated
 * attribute outright), its raw text and its offsets in the original
 * page: `index` where the tag starts, `openEnd` just past the start
 * tag's ">", and `end` just past the whole element for the text-
 * content elements above (the same as `openEnd` for every other
 * tag). `openClosed` is false when the page ends inside the start
 * tag, which a browser drops; `closed` is false when a script,
 * textarea or title has no end tag, so its content runs to the end
 * of the page. A script, textarea or title tag carries its content.
 * `depth` is how many enclosing elements whose content is not
 * ordinary markup - <svg>, <math>, <template> and the raw-text
 * elements below - enclose the tag.
 *
 * The RCDATA reading of <textarea> and <title> applies only at
 * depth 0: inside SVG a title is not RCDATA and a template is
 * not inert, so a <script> spelled inside either is reported as a
 * live tag, whether or not a browser would run it there. Nothing
 * else is modelled as inert or text: <template>, <svg> and <math>
 * content beyond that depth count, and the raw text of <style>,
 * <xmp>, <iframe>, <noembed>, <noframes>, <noscript> and
 * <plaintext>, are all still scanned for tags, so a <script> or
 * <link> spelled inside any of them is reported as a live tag and
 * fails the caller's check. Their depth count is what a caller
 * selecting a document element (<head>, <html>) uses to tell a
 * spelling inside raw text from the element itself: putting the
 * policy meta element inside a <style> would leave the document
 * without one, the same hole a comment spelling would. Modelling
 * which of those contexts is inert beyond that - template
 * nesting past the depth count, foreign-content integration
 * points - is exactly where a partial parser smuggles a live tag
 * past the check; refusing the spelling is the safe direction.
 * The pages carry no <template>, <svg>, <math> or <style>, and
 * their <title> and <textarea> text spells no tag.
 */
/* Elements whose content is not ordinary markup, for the depth
 * count above. A <plaintext> never ends, so nothing pops it. */
const ENCLOSING = new Set([
  'svg', 'math', 'template',
  'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext',
]);

export function parseLiveTags(html) {
  const tags = [];
  let i = 0;
  // A stack, not a count: a mismatched end tag (</template>
  // inside <svg>) closes nothing in a browser, so it must not
  // lower the depth and let a following <title> be read as
  // RCDATA. Only the innermost enclosing element's own end tag
  // pops it; a misnested close leaves the depth standing, which
  // scans more and selects less - the safe direction.
  const enclosing = [];
  const depth = () => enclosing.length;
  const parseTag = (start) => {
    // html[start] is '<' and html[start + 1] is a letter.
    let j = start + 1;
    while (j < html.length && /[a-zA-Z0-9-]/.test(html[j])) j += 1;
    const name = html.slice(start + 1, j).toLowerCase();
    const attrs = new Map();
    const attrList = [];
    let openClosed = false;
    let selfClosing = false;
    while (j < html.length) {
      while (j < html.length && /\s/.test(html[j])) j += 1;
      if (html.startsWith('/>', j)) {
        j += 2;
        openClosed = true;
        selfClosing = true;
        break;
      }
      if (html[j] === '>') {
        j += 1;
        openClosed = true;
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
      if (attrName) {
        attrList.push({ name: attrName, value });
        if (!attrs.has(attrName)) attrs.set(attrName, value);
      }
      if (j === nameStart) j += 1; // a stray character: never stall
    }
    return {
      name,
      attrs,
      attrList,
      index: start,
      openEnd: j,
      end: j,
      raw: html.slice(start, j),
      openClosed,
      selfClosing,
      closed: openClosed,
      depth: depth(),
    };
  };

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;
    if (html.startsWith('<!--', i)) {
      // Abruptly closed comments are complete comments in HTML.
      if (html.startsWith('<!-->', i)) { i += 5; continue; }
      if (html.startsWith('<!--->', i)) { i += 6; continue; }
      // A comment ends at the first --> or --!> (the latter is a
      // parse error in HTML, but it still closes the comment, so
      // what follows it is live markup).
      const plain = html.indexOf('-->', i + 4);
      const bang = html.indexOf('--!>', i + 4);
      if (bang !== -1 && (plain === -1 || bang < plain)) i = bang + 4;
      else i = plain === -1 ? html.length : plain + 3;
      continue;
    }
    if (html.startsWith('<!', i) || html.startsWith('<?', i)) {
      // A bogus comment, doctype included: it carries nothing a
      // caller judges, so it runs to the next '>'.
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    if (html.startsWith('</', i)) {
      // An end tag: only its name matters, for the depth count
      // above. It runs to the next '>', attributes and a trailing
      // solidus included. A '>' inside a quoted end-tag attribute
      // ends the skip early and the rest is scanned as markup,
      // which can refuse a page but never hide a tag in it.
      let j = i + 2;
      while (j < html.length && /[a-zA-Z0-9-]/.test(html[j])) j += 1;
      const name = html.slice(i + 2, j).toLowerCase();
      if (name !== 'plaintext' && enclosing[enclosing.length - 1] === name) {
        enclosing.pop();
      }
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    if (!/[a-zA-Z]/.test(html[i + 1] ?? '')) {
      i += 1; // a lone '<' in text
      continue;
    }
    const tag = parseTag(i);
    i = tag.openEnd;
    if (tag.openClosed &&
        (tag.name === 'script' ||
         ((tag.name === 'textarea' || tag.name === 'title') && depth() === 0))) {
      // Text content up to the appropriate end tag: "</script"
      // followed by whitespace, '/' or '>'. A self-closing
      // spelling does not close these elements in HTML, so the
      // content is read the same way either way.
      const closeRe = new RegExp(`</${tag.name}(?=[\\s/>])`, 'gi');
      closeRe.lastIndex = i;
      const close = closeRe.exec(html);
      tag.content = close ? html.slice(i, close.index) : html.slice(i);
      tag.closed = close !== null;
      if (close) {
        const gt = html.indexOf('>', close.index);
        tag.end = gt === -1 ? html.length : gt + 1;
        if (gt === -1) tag.closed = false;
      } else {
        tag.end = html.length;
      }
      tag.raw = html.slice(tag.index, tag.end);
      i = tag.end;
    }
    tags.push(tag);
    // The depth count for what follows. A self-closing <svg/> or
    // <math/> encloses nothing; every other enclosing spelling
    // (<template/>, <style/>, ...) is not self-closing in HTML
    // and encloses what follows it.
    if (tag.openClosed && ENCLOSING.has(tag.name) &&
        !(tag.selfClosing && (tag.name === 'svg' || tag.name === 'math'))) {
      enclosing.push(tag.name);
    }
  }
  return tags;
}
