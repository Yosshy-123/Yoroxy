/*
 * Text helpers, loaded by every bundle whose sources cut text
 * with it (the container, the interface and the internal pages
 * that load the settings store).
 *
 *   Y.text.truncate(text, max) -> string of at most `max` UTF-16 units
 *   Y.text.stripControlBidi(text) -> text without control, bidi-override
 *     and zero-width characters or unpaired surrogates
 *
 * Page titles, URLs and the like come from other sites and can be arbitrarily
 * long, so they are cut before they are stored or sent. The cut never splits
 * a grapheme cluster where Intl.Segmenter stands (a ZWJ emoji sequence, a
 * flag, a letter with its combining marks): the whole cluster goes rather
 * than half of it showing as a different character. Without a segmenter
 * the cut still never leaves half of a surrogate pair at the end. The
 * one copy of this cut is in container/scramjet-patch.js, which runs
 * in the page realm where this file cannot load; it stays in step
 * with this one.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

  function truncate(text, max) {
    text = String(text == null ? '' : text);
    if (!(max > 0)) return '';
    if (text.length <= max) return text;
    if (segmenter) {
      /* Only the head is segmented: segmenting the whole text
       * costs in proportion to its full length, however small
       * `max` is. The cluster containing max - 1 and whether it
       * ends at or past max are settled by the text up to max
       * plus the one code point after it (at most two UTF-16
       * units), which is what the head carries; a cluster that
       * runs past the head ends past max either way and goes
       * whole. */
      var part = segmenter.segment(text.slice(0, max + 2)).containing(max - 1);
      var end = part.index + part.segment.length;
      return text.slice(0, end <= max ? end : part.index);
    }
    var cut = max;
    var last = text.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut -= 1; // a high surrogate: its pair would be cut off
    return text.slice(0, cut);
  }

  /* Control, bidi-override and zero-width characters and
   * unpaired surrogates removed: the filter a page title passes
   * through wherever it is shown or stored (the tab strip and
   * its tooltip, history, suggestions, bookmarks), and a
   * download file name and its source with it, so a title
   * carrying a direction override cannot show as a different
   * title from the one recorded. The set is every character
   * whose only work is invisible or reordering: the controls,
   * the soft hyphen, the Arabic letter mark, the Mongolian
   * vowel separator, the zero-width space, the line and
   * paragraph separators and the bidi marks,
   * embeddings, overrides and isolates, the word joiner and
   * the invisible operators beside it, the deprecated format
   * characters, the interlinear annotation anchors, the
   * zero-width no-break space, and the tag characters
   * (U+E0001 and U+E0020-U+E007F, a surrogate pair each),
   * which carry a hidden copy of ASCII text. The zero-width
   * joiner and non-joiner stay: they shape the text around
   * them (an emoji sequence, a joined script), as variation
   * selectors and the combining grapheme joiner do. The same
   * set is refused in a permission detail
   * (common/permission-detail.js) and removed in the page
   * realm's download file name (container/scramjet-patch.js);
   * the three stay in step. It is spelled out rather than
   * read from a Unicode property: Default_Ignorable also
   * names the shaping characters above and thousands of
   * unassigned code points, and a property's membership
   * moves with the browser's Unicode version. */
  function stripControlBidi(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          /* A tag character (U+E0001, U+E0020-U+E007F) goes;
           * any other pair stands. */
          if (!(code === 0xdb40 &&
              (next === 0xdc01 ||
               (next >= 0xdc20 && next <= 0xdc7f)))) {
            out += text[i] + text[i + 1];
          }
          i++;
        }
        continue; // an unpaired surrogate goes
      }
      if (code >= 0xdc00 && code <= 0xdfff) continue;
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
          code === 0x00ad || code === 0x061c || code === 0x180e ||
          code === 0x200b || code === 0x200e || code === 0x200f ||
          (code >= 0x2028 && code <= 0x202e) ||
          (code >= 0x2060 && code <= 0x2064) ||
          (code >= 0x2066 && code <= 0x206f) ||
          (code >= 0xfff9 && code <= 0xfffb) || code === 0xfeff) {
        continue;
      }
      out += text[i];
    }
    return out;
  }

  Y.text = Object.freeze({
    truncate: truncate,
    stripControlBidi: stripControlBidi
  });
})(window);
