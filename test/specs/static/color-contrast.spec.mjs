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
 * field backgrounds), the solid-button hover state (the fill
 * brightened by the factor the stylesheets actually use), the
 * prefers-contrast secondary colour and washes, and the print
 * palette's text colours on its backgrounds.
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
 * pressed tint, say) is not checked here; --color-accent,
 * --color-border, --color-glass-border, --focus-ring, and the
 * shadow tokens are not text colours and are not checked either.
 * The prefers-contrast and print blocks declare exactly the
 * tokens read below plus those not-text tokens, each once: a
 * further token overridden in either block (a text colour
 * recoloured for contrast or print, say) fails here instead of
 * standing unread beside the pairs that are computed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { read, walk, withoutComments } from '../../support/repo-files.mjs';

const cssFiles = walk('public/assets/css', (f) => f.endsWith('.css'));
const css = Object.fromEntries(cssFiles.map((f) => [f, withoutComments(read(f))]));
// The print palette at the end of tokens.css redefines the light
// tokens for paper, and the prefers-contrast block moves
// secondary text toward the primary colour and strengthens the
// washes. Both are read and computed below in their own right,
// not stripped unread: a mix percentage or a print colour
// changed past the contrast line must fail here. The print
// block stands last in the file, so nothing after it escapes
// the reading; a declaration appended past it lands inside
// the captured block and fails the declared-set check below.
const tokensCss = css['public/assets/css/tokens.css'];
const printBlock = tokensCss.match(/@media print \{([\s\S]*)\}\s*$/);
assert.ok(printBlock, 'tokens.css ends with the print palette');
const contrastBlock = tokensCss.match(
  /@media \(prefers-contrast: more\) \{([\s\S]*?)\n\}\n/);
assert.ok(contrastBlock, 'tokens.css has the prefers-contrast block');
const tokens = tokensCss.replace(printBlock[0], '').replace(contrastBlock[0], '');

/** Every custom-property declaration in a text, name -> values.
 * A declaration ends at its semicolon or at the block's closing
 * brace: the last declaration in a block may carry no semicolon,
 * and reading only the semicolon form would leave that override
 * unseen while the earlier value was checked. */
function declarationsIn(text) {
  const map = new Map();
  for (const m of text.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+?)\s*(?:;|(?=\}))/g)) {
    if (!map.has(m[1])) map.set(m[1], []);
    map.get(m[1]).push(m[2].trim());
  }
  return map;
}

const declared = declarationsIn(tokens);
const printDeclared = declarationsIn(printBlock[1]);
const contrastDeclared = declarationsIn(contrastBlock[1]);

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
  const channels = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
  const alpha = Number(rgba[4]);
  assert.ok(channels.every((channel) => channel <= 255) && alpha <= 1,
    `${label}: ${value} is a colour this spec can read`);
  return [...channels.map((channel) => channel / 255), alpha];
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
const tintOver = (t, colors, bg) =>
  over([...colors[t.source].slice(0, 3), t.alpha * colors[t.source][3]], bg);

function luminance([r, g, b]) {
  const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function ratio(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The literal text colour one exact selector declares in one
 * stylesheet, read as the cascade reads it at equal specificity:
 * the last color declaration among the rules naming that selector
 * (alone or in a selector list) wins, whether it stands in a
 * later rule or later in the same rule. Reading the first rule
 * instead would let a later override recolour the text unseen.
 * A rule inside a conditional block (@media) is read in source
 * order with the rest, so a colour declared only there is the
 * one checked - a conditional recolouring fails loudly here
 * rather than passing as the unconditional colour. A selector
 * naming the element more specifically (a class added, a state
 * pseudo-class) is a different rule and is not read here.
 */
function ruleColor(file, selector) {
  let found = null;
  for (const rule of css[file].matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = rule[1].split(',').map((s) => s.trim());
    if (!selectors.includes(selector)) continue;
    // The terminator is a lookahead, not consumed: consuming
    // the ';' would hide an adjacent second color declaration,
    // whose own leading ';' is that same character.
    for (const decl of rule[2].matchAll(/(?:^|;)\s*color\s*:\s*([^;]+?)\s*(?=;|$)/g)) {
      found = decl[1].trim();
    }
  }
  assert.ok(found, `${file} ${selector} declares a text colour`);
  return parseColor(found, `${file} ${selector}`);
}

describe('colour contrast', () => {
  it('A-04: every claimed text colour pair in tokens.css reaches 4.5:1 in both themes, placeholders and solid-button hover included', () => {

    // The dark selectors wire each --color-* to its --dark-color-*
    // value twice (system-dark and pinned-dark); a dropped or renamed
    // assignment would silently keep the light value in the dark theme.
    // The declaration counts are the cascade reading: each dark
    // token is declared once, and each --color-* exactly three
    // times (the light literal tokenColor reads, then the two
    // dark assignments), so a later override declaration - a
    // var() pointing at the background, say, which the literal
    // count alone would not see - fails here instead of winning
    // the cascade unseen. The assignments are also counted in
    // each selector block on its own: the totals alone would
    // stay green if the pinned-dark assignment were dropped
    // and duplicated in the system-dark block, leaving the
    // pinned theme on the light value. No other stylesheet
    // declares a colour token at all, for the same reason.
    const darkBlocks = [
      ['system-dark', /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\) \{([^}]*)\}/],
      ['pinned-dark', /:root\[data-theme="dark"\] \{([^}]*)\}/],
    ].map(([name, pattern]) => {
      const blocks = [...tokens.matchAll(
        new RegExp(pattern.source, 'g'))];
      assert.equal(blocks.length, 1,
        `tokens.css has one ${name} selector block`);
      return [name, declarationsIn(blocks[0][1])];
    });
    for (const file of cssFiles) {
      if (file === 'public/assets/css/tokens.css') continue;
      assert.doesNotMatch(css[file],
        /--(?:dark-)?color-[a-z-]+\s*:|--discord-[a-z-]+\s*:/,
        `${file} declares no colour token`);
    }
    for (const name of declared.keys()) {
      if (!name.startsWith('--dark-color-')) continue;
      assert.equal(declared.get(name).length, 1, `${name} is declared once`);
      const target = `--color-${name.slice('--dark-color-'.length)}`;
      const values = declared.get(target) ?? [];
      assert.equal(values.length, 3,
        `${target} is declared as the light value and the two dark assignments, got ${JSON.stringify(values)}`);
      for (const [blockName, block] of darkBlocks) {
        assert.deepEqual(block.get(target), [`var(${name})`],
          `${target} is assigned from ${name} once in the ` +
          `${blockName} selector block`);
      }
    }

    // Placeholders are the secondary text colour at full opacity in
    // every stylesheet that styles them; a faded or recoloured
    // placeholder is not the colour checked below. The four
    // stylesheets whose pages have fields must style theirs (a
    // dropped rule leaves the browser's faded default), and any
    // other stylesheet that gains a ::placeholder rule is judged
    // the same way, so the judged set is read from the
    // stylesheets, not restated as a fixed list. The forced-colors
    // placeholder rules are the one exception: GrayText faded to
    // 0.6, so full-strength GrayText does not stand out over the
    // entered text. Each block is read as the cascade reads it,
    // as ruleColor reads a rule: the last color and opacity
    // declarations in the block win, so a recoloured or faded
    // declaration after the stated one is the one checked, not
    // the stated one it overrides.
    const occurrences = (text) =>
      (text.match(/::(?:-webkit-input-|-moz-)?placeholder(?![\w-])/g) ?? []).length;
    const placeholderFiles = cssFiles.filter(
      (file) => occurrences(css[file]) > 0);
    for (const file of [
      'public/assets/css/shell.css',
      'public/assets/css/newtab.css',
      'public/assets/css/settings.css',
      'public/assets/css/error.css',
    ]) {
      assert.ok(placeholderFiles.includes(file),
        `${file} styles its placeholders`);
    }
    for (const file of placeholderFiles) {
      // A rule is read when its selector names ::placeholder,
      // selector lists included: reading only a block whose
      // selector ends in ::placeholder would let a list spelling
      // (.a::placeholder, .b { ... }) override the colour
      // unread. Every ::placeholder in the file must stand in a
      // selector read here, so a spelling this reader cannot
      // place fails instead of passing unread.
      const rules = [...css[file].matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => /::(?:-webkit-input-|-moz-)?placeholder(?![\w-])/.test(m[1]));
      assert.equal(
        rules.reduce((n, m) => n + occurrences(m[1]), 0),
        occurrences(css[file]),
        `${file}: every ::placeholder stands in a rule this spec reads`
      );
      // The GrayText exception stands only inside a
      // forced-colors block; the same declarations in the
      // ordinary cascade are the faded placeholder this check
      // refuses. Block spans are read by brace matching from
      // each forced-colors media opening.
      const forcedSpans = [];
      for (const m of css[file].matchAll(/@media \(forced-colors: active\) \{/g)) {
        let depth = 1;
        let i = m.index + m[0].length;
        while (i < css[file].length && depth > 0) {
          if (css[file][i] === '{') depth += 1;
          else if (css[file][i] === '}') depth -= 1;
          i += 1;
        }
        forcedSpans.push([m.index, i]);
      }
      const blocks = rules.map((m) => [m[2],
        forcedSpans.some(([a, b]) => m.index >= a && m.index < b)]);
      assert.ok(blocks.length > 0, `${file} styles its placeholders`);
      for (const [block, forced] of blocks) {
        const lastDecl = (property) => {
          let found = null;
          const pattern = new RegExp(
            `(?:^|;)\\s*${property}\\s*:\\s*([^;]+?)\\s*(?=;|$)`, 'g');
          for (const decl of block.matchAll(pattern)) found = decl[1].trim();
          return found;
        };
        const color = lastDecl('color');
        const opacity = lastDecl('opacity');
        if (color === 'GrayText' && forced) {
          assert.equal(opacity, '0.6', `${file} forced placeholder is faded`);
        } else {
          assert.equal(color, 'var(--color-text-secondary)',
            `${file} placeholder colour is the secondary text colour`);
          assert.equal(opacity, '1', `${file} placeholder is unfaded`);
        }
      }
    }

    // Solid-button hover brightens the fill; every brightness() in
    // the stylesheets stays at or under the factor that keeps white
    // text at 4.5:1 on the dark accent-solid fill. The number and
    // percentage spellings both read (brightness(200%) is a factor
    // of 2), and every brightness( in the stylesheets must be one
    // this reader read - a var() or calc() factor fails here
    // rather than passing unread.
    const factors = cssFiles.flatMap((f) =>
      [...css[f].matchAll(/brightness\(\s*([\d.]+)(%?)\s*\)/g)]
        .map((m) => ({ file: f, factor: Number(m[1]) / (m[2] ? 100 : 1) })));
    assert.equal(factors.length,
      cssFiles.reduce((n, f) => n + (css[f].match(/brightness\(/g) || []).length, 0),
      'every brightness() is a number or percentage this spec can read');
    assert.ok(factors.length > 0, 'the stylesheets brighten solid buttons on hover');
    for (const { file, factor } of factors) {
      assert.ok(factor <= 1.08, `${file} brightness(${factor}) is at most 1.08`);
    }
    const hoverFactor = Math.max(...factors.map((f) => f.factor));
    const brightened = (color) =>
      color.slice(0, 3).map((x) => Math.min(1, x * hoverFactor)).concat(color[3]);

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

    // A conditional block declares exactly the tokens stated
    // for it, each once: the ones read below and the not-text
    // ones the header names as not checked. A token outside
    // the stated set would override its theme value in that
    // block alone, where no pair below reads it.
    const assertDeclaredSet = (declaredMap, names, block) => {
      assert.deepEqual(
        [...declaredMap].map(([name, values]) => [name, values.length]).sort(),
        names.map((name) => [name, 1]).sort(),
        `${block} declares exactly its stated tokens, each once`);
    };

    // The prefers-contrast mixes, read as the percentages they
    // are: secondary text is that share of the primary colour
    // over the base background, and the hover/pressed washes
    // strengthen to their shares. Each is declared once in the
    // block, in the form read here; another form fails rather
    // than passing unread. The block's other two declarations,
    // --color-border and --focus-ring, are not text colours
    // and are not read (header comment).
    assertDeclaredSet(contrastDeclared, [
      '--color-text-secondary', '--color-hover', '--color-pressed',
      '--color-border', '--focus-ring',
    ], 'the prefers-contrast block');
    const mixShare = (name, pattern) => {
      const values = contrastDeclared.get(name) ?? [];
      assert.equal(values.length, 1, `${name} is declared once under prefers-contrast`);
      const m = values[0].match(pattern);
      assert.ok(m, `${name}: ${values[0]} is a mix this spec can read`);
      return Number(m[1]) / 100;
    };
    const contrastSecondary = mixShare('--color-text-secondary',
      /^color-mix\(in srgb, var\(--color-text-primary\) ([\d.]+)%, var\(--color-bg-base\)\)$/);
    const contrastHover = mixShare('--color-hover',
      /^color-mix\(in srgb, var\(--color-text-primary\) ([\d.]+)%, transparent\)$/);
    const contrastPressed = mixShare('--color-pressed',
      /^color-mix\(in srgb, var\(--color-text-primary\) ([\d.]+)%, transparent\)$/);

    const failures = [];
    // A translucent text colour is composited over its
    // background, as it renders: judging its channels as
    // opaque would pass a faded colour at full strength. A
    // translucent background has no stated backdrop to
    // composite over (the glass and wash backgrounds above
    // are composited before they reach here), so it is
    // refused rather than judged as the opaque colour it is
    // not.
    const check = (theme, label, fg, bg) => {
      assert.equal(bg[3], 1,
        `${theme}: ${label} stands on a translucent background this spec cannot composite`);
      const r = ratio(fg[3] === 1 ? fg : over(fg, bg), bg);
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

      // Under prefers-contrast the secondary colour is the mix
      // above of this theme's primary over its base background
      // (color-mix in srgb interpolates the sRGB channels), on
      // the page backgrounds and the strengthened hover wash;
      // primary text stands on the strengthened pressed wash.
      const mixedSecondary = [0, 1, 2]
        .map((i) => contrastSecondary * c['text-primary'][i]
          + (1 - contrastSecondary) * c['bg-base'][i])
        .concat(contrastSecondary * c['text-primary'][3]
          + (1 - contrastSecondary) * c['bg-base'][3]);
      for (const [bgName, bg] of pageBgs) {
        check(theme, `prefers-contrast text-secondary on ${bgName}`, mixedSecondary, bg);
        check(theme, `prefers-contrast text-secondary on hover over ${bgName}`,
          mixedSecondary, over([...c['text-primary'].slice(0, 3), contrastHover * c['text-primary'][3]], bg));
        check(theme, `prefers-contrast text-primary on pressed over ${bgName}`,
          c['text-primary'], over([...c['text-primary'].slice(0, 3), contrastPressed * c['text-primary'][3]], bg));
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

    // The print palette's text colours on its backgrounds -
    // the page backgrounds and the glass card background -
    // and its solid fill under the solid-button text colour,
    // each declared once in the print block as the literal
    // read here. The block's other declarations (--color-accent,
    // --color-glass-border, and the shadow tokens) are not
    // text colours and are not read (header comment).
    assertDeclaredSet(printDeclared, [
      '--color-bg-base', '--color-bg-subtle', '--color-bg-elevated',
      '--color-glass-bg', '--color-accent-solid',
      ...textColors.map((name) => `--color-${name}`),
      '--color-accent', '--color-glass-border',
      '--shadow-soft', '--shadow-strong', '--shadow-pop',
    ], 'the print block');
    const printColor = (name) => {
      const values = printDeclared.get(name) ?? [];
      assert.equal(values.length, 1, `${name} is declared once for print`);
      return parseColor(values[0], `print ${name}`);
    };
    for (const bgName of ['bg-base', 'bg-subtle', 'bg-elevated', 'glass-bg']) {
      for (const fgName of textColors) {
        check('print', `${fgName} on ${bgName}`,
          printColor(`--color-${fgName}`), printColor(`--color-${bgName}`));
      }
    }
    for (const fg of solidText) {
      check('print', 'solid-button text on accent-solid',
        fg, printColor('--color-accent-solid'));
    }

    // The Discord button's brand fills carry its text colour in both
    // themes (the brand colours do not change with the theme).
    for (const name of ['--discord-brand', '--discord-brand-hover', '--discord-brand-active']) {
      assert.equal((declared.get(name) ?? []).length, 1, `${name} is declared once`);
      check('both themes', `discord-button text on ${name}`, solidText.at(-1), tokenColor(name));
    }

    assert.deepEqual(failures, [], `colour pairs under 4.5:1:\n${failures.join('\n')}`);
  });
});
