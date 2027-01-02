/*
 * WCAG contrast arithmetic shared by the specs that judge
 * colour pairs (static tokens, rendered a11y pairs, guarded
 * permission buttons), so the weights and the
 * computed-colour reading cannot drift between them.
 */
import assert from 'node:assert/strict';

/** Relative luminance of an [r, g, b] colour, channels 0..1. */
function relativeLuminance([r, g, b]) {
  const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Contrast ratio of two [r, g, b] colours, channels 0..1. */
export function contrastRatio(fg, bg) {
  const [hi, lo] = [relativeLuminance(fg), relativeLuminance(bg)]
    .sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/* Contrast of two computed colours ('rgb(r, g, b)' as
 * getComputedStyle reports an opaque colour). A colour
 * carrying alpha is refused rather than read as its opaque
 * channels: its ratio depends on what it is composited
 * over, which this helper does not know. */
export function computedContrastRatio(fg, bg) {
  const parse = (value) => {
    const m = value.match(
      /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*(\d+(?:\.\d+)?))?\s*\)$/);
    assert.ok(m, `computed colour ${value} is readable`);
    assert.ok(m[4] === undefined || Number(m[4]) === 1,
      `computed colour ${value} carries alpha; its contrast ` +
      'depends on what it is composited over');
    return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255];
  };
  return contrastRatio(parse(fg), parse(bg));
}
