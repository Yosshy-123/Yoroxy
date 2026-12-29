/*
 * Static contrast checks for the design tokens (A-04).
 *
 * tokens.css states its colour pairs in comments: secondary text
 * reaches 4.5:1 on the subtle and hover backgrounds, accent-strong is
 * text on the page backgrounds, accent-solid and danger-solid are
 * fills under white text, accent-text-on-tint is coloured text on a
 * tinted chip, danger and warning are text on the page background,
 * and warning-solid is a fill under dark text. The axe scan cannot
 * decide color-contrast on the internal pages (see
 * test/a11y/scan.a11y.spec.mjs), so the pairs are computed here from
 * the token values themselves, in both themes, including the
 * placeholder colour (the secondary text colour, unfaded, on the
 * field backgrounds) and the solid-button hover state (the fill
 * brightened by the factor the stylesheets actually use).
 *
 * The guarded permission buttons and disabled menu items read
 * in the secondary colour on the subtle / elevated backgrounds,
 * and the address and find focus borders in accent-strong on
 * the toolbar: pairs already in the set below, at text contrast
 * for the words and past the 3:1 non-text line for the borders.
 *
 * This reads the token declarations, the derived-tint percentages,
 * the placeholder rules, the solid buttons' text colour, and every
 * brightness() factor in the stylesheets - not a rendered page. A
 * colour used as text somewhere these pairs do not name (a transient
 * pressed tint, say) is not checked here; --color-accent and
 * --color-border are not text colours and are not checked either.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, walk, withoutComments } from '../../support/repo-files.mjs';

const cssFiles = walk('public/assets/css', (f) => f.endsWith('.css'));
const css = Object.fromEntries(cssFiles.map((f) => [f, withoutComments(read(f))]));
// The print palette at the end of tokens.css redefines the light
// tokens for paper; the screen pairs below are computed without it.
// The prefers-contrast block only moves secondary text toward the
// primary colour and strengthens tints, so the pairs below stand
// for it too; it is left out of the declaration reading, which
// counts each token's screen value once.
const tokens = css['public/assets/css/tokens.css']
  .replace(/@media print \{[\s\S]*$/, '')
  .replace(/@media \(prefers-contrast: more\) \{[\s\S]*?\n\}\n/, '');

/** Every custom-property declaration in tokens.css, name -> values. */
function declarations() {
  const map = new Map();
  for (const m of tokens.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    if (!map.has(m[1])) map.set(m[1], []);
    map.get(m[1]).push(m[2].trim());
  }
  return map;
}

const declared = declarations();

/** The single literal value of a token, as [r, g, b, a] in 0..1. */
function tokenColor(name) {
  const values = declared.get(name) ?? [];
  const literals = values.filter((v) => /^#|^rgba?\(/.test(v));
  assert.equal(literals.length, 1, `${name} has exactly one literal value, got ${JSON.stringify(values)}`);
  return parseColor(literals[0], name);
}

function parseColor(value, label) {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).concat(1);
  }
  const rgba = value.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  assert.ok(rgba, `${label}: ${value} is a colour this spec can read`);
  return [Number(rgba[1]) / 255, Number(rgba[2]) / 255, Number(rgba[3]) / 255, Number(rgba[4])];
}

/** The palette of one theme: light reads --color-*, dark --dark-color-*. */
function palette(prefix) {
  const names = [
    'bg-base', 'bg-subtle', 'bg-elevated',
    'text-primary', 'text-secondary',
    'accent', 'accent-strong', 'accent-solid', 'accent-text-on-tint',
    'danger', 'danger-solid', 'warning', 'warning-solid', 'glass-bg',
  ];
  return Object.fromEntries(names.map((n) => [n, tokenColor(`${prefix}${n}`)]));
}

/** A derived tint from tokens.css: color-mix(in srgb, var(--x) N%, transparent). */
function tint(name) {
  const values = declared.get(name) ?? [];
  assert.equal(values.length, 1, `${name} is declared once`);
  const m = values[0].match(/^color-mix\(in srgb, var\((--[a-z0-9-]+)\) ([\d.]+)%, transparent\)$/);
  assert.ok(m, `${name}: ${values[0]} is a tint this spec can read`);
  return { source: m[1].replace(/^--color-/, ''), alpha: Number(m[2]) / 100 };
}

/** Composite fg (with its alpha) over an opaque bg. */
const over = (fg, bg) => [0, 1, 2].map((i) => fg[3] * fg[i] + (1 - fg[3]) * bg[i]).concat(1);

/** A tint token composited over a background of the same theme. */
const tintOver = (t, colors, bg) => over([...colors[t.source].slice(0, 3), t.alpha], bg);

function luminance([r, g, b]) {
  const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function ratio(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/** The body of the rule for one exact selector in one stylesheet. */
function ruleBody(file, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css[file].match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `${file} has a ${selector} rule`);
  return m[1];
}

/** The literal text colour a named rule declares. */
function ruleColor(file, selector) {
  const m = ruleBody(file, selector).match(/(?:^|;)\s*color:\s*([^;]+);/);
  assert.ok(m, `${file} ${selector} declares a text colour`);
  return parseColor(m[1].trim(), `${file} ${selector}`);
}

describe('colour contrast', () => {
  it('A-04: every claimed text colour pair in tokens.css reaches 4.5:1 in both themes, placeholders and solid-button hover included', () => {

    // The dark selectors wire each --color-* to its --dark-color-*
    // value twice (system-dark and pinned-dark); a dropped or renamed
    // assignment would silently keep the light value in the dark theme.
    for (const name of declared.keys()) {
      if (!name.startsWith('--dark-color-')) continue;
      const target = `--color-${name.slice('--dark-color-'.length)}`;
      const assignments = (declared.get(target) ?? []).filter((v) => v === `var(${name})`);
      assert.equal(assignments.length, 2, `${target} is assigned from ${name} in both dark selectors`);
    }

    // Placeholders are the secondary text colour at full opacity in
    // every stylesheet that has fields; a faded or recoloured
    // placeholder is not the colour checked below. The forced-colors
    // placeholder rules are the one exception: GrayText faded to
    // 0.6, so full-strength GrayText does not stand out over the
    // entered text.
    for (const file of [
      'public/assets/css/shell.css',
      'public/assets/css/newtab.css',
      'public/assets/css/settings.css',
      'public/assets/css/error.css',
    ]) {
      const blocks = [...css[file].matchAll(/::placeholder\s*\{([^}]*)\}/g)].map((m) => m[1]);
      assert.ok(blocks.length > 0, `${file} styles its placeholders`);
      for (const block of blocks) {
        if (block.includes('GrayText')) {
          assert.match(block, /color:\s*GrayText\s*;/, `${file} forced placeholder colour is GrayText`);
          assert.match(block, /opacity:\s*0\.6\s*;/, `${file} forced placeholder is faded`);
        } else {
          assert.match(block, /color:\s*var\(--color-text-secondary\)/, `${file} placeholder colour is the secondary text colour`);
          assert.match(block, /opacity:\s*1\s*;/, `${file} placeholder is unfaded`);
        }
      }
    }

    // Solid-button hover brightens the fill; every brightness() in
    // the stylesheets stays at or under the factor that keeps white
    // text at 4.5:1 on the dark accent-solid fill.
    const factors = cssFiles.flatMap((f) =>
      [...css[f].matchAll(/brightness\(([\d.]+)\)/g)].map((m) => ({ file: f, factor: Number(m[1]) })));
    assert.ok(factors.length > 0, 'the stylesheets brighten solid buttons on hover');
    for (const { file, factor } of factors) {
      assert.ok(factor <= 1.08, `${file} brightness(${factor}) is at most 1.08`);
    }
    const hoverFactor = Math.max(...factors.map((f) => f.factor));
    const brightened = (color) => color.slice(0, 3).map((x) => Math.min(1, x * hoverFactor)).concat(1);

    // The text colours the solid fills carry, read from the rules
    // that set them rather than assumed white/dark.
    const solidText = [
      ruleColor('public/assets/css/settings.css', '.btn-primary'),
      ruleColor('public/assets/css/settings.css', '.btn-danger-solid'),
      ruleColor('public/assets/css/shell.css', '.permission-btn-primary'),
      ruleColor('public/assets/css/shell.css', '.badge'),
      ruleColor('public/assets/css/error.css', 'button.primary'),
      ruleColor('public/assets/css/tokens.css', '.discord-btn'),
    ];
    const badgeText = ruleColor('public/assets/css/shell.css', '.tab-permission-badge');

    const hover = tint('--color-hover');
    const pressed = tint('--color-pressed');
    const selected = tint('--color-selected');
    const textColors = ['text-primary', 'text-secondary', 'accent-strong', 'danger', 'warning', 'accent-text-on-tint'];

    const failures = [];
    const check = (theme, label, fg, bg) => {
      const r = ratio(fg, bg);
      if (r < 4.5) failures.push(`${theme}: ${label} is ${r.toFixed(2)}:1, under 4.5:1`);
    };

    for (const [theme, prefix] of [['light', '--color-'], ['dark', '--dark-color-']]) {
      const c = palette(prefix);
      const pageBgs = ['bg-base', 'bg-subtle', 'bg-elevated'].map((n) => [n, c[n]]);

      for (const [bgName, bg] of pageBgs) {
        for (const fgName of textColors) {
          check(theme, `${fgName} on ${bgName}`, c[fgName], bg);
        }
        // Secondary text on the hover wash, primary on the pressed
        // wash, and the suggestion/notice text on the selected tint.
        check(theme, `text-secondary on hover over ${bgName}`, c['text-secondary'], tintOver(hover, c, bg));
        check(theme, `text-primary on pressed over ${bgName}`, c['text-primary'], tintOver(pressed, c, bg));
        for (const fgName of ['text-primary', 'text-secondary', 'accent-text-on-tint']) {
          check(theme, `${fgName} on selected over ${bgName}`, c[fgName], tintOver(selected, c, bg));
        }
      }

      // Text on the glass surfaces (cards, panels) over the page
      // gradient's two ends.
      for (const bgName of ['bg-base', 'bg-subtle']) {
        const glass = over(c['glass-bg'], c[bgName]);
        for (const fgName of textColors) {
          check(theme, `${fgName} on glass over ${bgName}`, c[fgName], glass);
        }
      }

      // Placeholders: secondary on the field backgrounds (elevated
      // fields, the subtle address/find pills).
      for (const bgName of ['bg-elevated', 'bg-subtle']) {
        check(theme, `placeholder (text-secondary) on ${bgName}`, c['text-secondary'], c[bgName]);
      }

      // Solid fills under their text colour, at rest and brightened
      // on hover.
      for (const fill of ['accent-solid', 'danger-solid']) {
        for (const fg of solidText) {
          check(theme, `solid-button text on ${fill}`, fg, c[fill]);
          check(theme, `solid-button text on ${fill} hover (brightness ${hoverFactor})`, fg, brightened(c[fill]));
        }
      }
      check(theme, 'tab-permission-badge text on warning-solid', badgeText, c['warning-solid']);
    }

    // The Discord button's brand fills carry its text colour in both
    // themes (the brand colours do not change with the theme).
    for (const name of ['--discord-brand', '--discord-brand-hover', '--discord-brand-active']) {
      check('both themes', `discord-button text on ${name}`, solidText.at(-1), tokenColor(name));
    }

    assert.deepEqual(failures, [], `colour pairs under 4.5:1:\n${failures.join('\n')}`);
  });
});
