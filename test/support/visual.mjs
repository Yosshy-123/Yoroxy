/*
 * Pixel-level screenshot regression checks, built on pixelmatch.
 *
 * Fonts are pinned before every screenshot: the bundled DejaVu subsets
 * under test/fonts/ (woff2 subsets) are
 * injected as @font-face into every frame and the shell's --font-ui /
 * --font-mono variables are pointed at them, so glyph shapes and metrics
 * do not depend on the host's installed fonts. That is what keeps the
 * 1% diff allowance meaningful across machines and CI. The allowance
 * itself covers rasterisation differences the pinned fonts cannot
 * remove - antialiasing and hinting vary by platform and engine, so
 * identical layout still renders a scattering of edge pixels
 * differently. 1% absorbs that scattering; it is not headroom for a
 * layout change, and the numeric layout assertions cover the specific
 * invariants a 1%-of-pixels check is too coarse to see. The two
 * allowances multiply: pixelmatch's per-pixel threshold (0.15, looser
 * than its 0.1 default) decides which pixels count as differing at
 * all, and the 1% allowance then bounds how many such pixels there
 * may be. Neither number is measured against a corpus of known-good and
 * known-broken screenshots; both are design choices, kept as they
 * are until a measured diff distribution says otherwise - lowering
 * either on intuition alone would trade layout sensitivity for
 * cross-platform flakes at an unknown rate.
 *
 * Every screenshot must match a committed baseline under
 * test/visual/baselines/<name>.png within 1% of pixels.
 * The name must already be in slug form (lower-case letters, digits
 * and hyphens): two different names that slugify to the same file
 * ('new tab' and 'new-tab') would otherwise share one baseline and
 * silently compare against each other's screenshot. A missing
 * baseline, a size change, or a larger difference
 * fails the check and writes the actual screenshot (plus a diff image,
 * when one can be computed) under test/reports/visual-diffs/ for
 * inspection. A baseline no spec names fails too, so a screenshot and
 * its baseline are removed together; that orphan check runs on
 * every screenshot, not only the first in the process, so a
 * baseline orphaned after an earlier screenshot in the same run
 * (or a first screenshot that never reached the check) is still
 * reported.
 *
 * Baselines are only written when YOROXY_UPDATE_BASELINES=1 is set in the
 * environment: that run saves each screenshot as its baseline and passes.
 * Updating a baseline is therefore a deliberate, reviewed step — run with
 * the variable set, review the new image, and commit it; the threshold is
 * not loosened to absorb a change.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import assert from 'node:assert/strict';
import { slug } from './failure-artifacts.mjs';

const testDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineDir = path.join(testDir, 'visual/baselines');
const diffDir = path.join(testDir, 'reports/visual-diffs');
const fontsDir = path.join(testDir, 'fonts');

function fontFaceCss() {
  const face = (family, file, weight) => {
    const b64 = fs.readFileSync(path.join(fontsDir, file)).toString('base64');
    return `@font-face { font-family: '${family}'; font-weight: ${weight}; src: url(data:font/woff2;base64,${b64}) format('woff2'); }`;
  };
  return [
    face('YoroxyTestSans', 'dejavu-sans.woff2', 400),
    face('YoroxyTestSans', 'dejavu-sans-bold.woff2', 700),
    face('YoroxyTestMono', 'dejavu-sans-mono.woff2', 400),
    // No bold mono subset is bundled; the regular face is declared
    // at 700 as well, so bold mono text renders with these glyphs
    // instead of a host font or a platform's synthetic bold, either
    // of which would vary by machine.
    face('YoroxyTestMono', 'dejavu-sans-mono.woff2', 700),
    `:root { --font-ui: 'YoroxyTestSans', sans-serif; --font-mono: 'YoroxyTestMono', monospace; }`,
    `body, input, button, select, textarea { font-family: var(--font-ui); }`,
  ].join('\n');
}

let cachedFontCss = null;

/*
 * The frames whose text a screenshot actually shows: the container (the
 * main frame), the interface document, the visible internal pages, and
 * any other frame with a visible box in the viewport (the active tab's
 * proxied page, say). The controller-host is internal but hidden, so
 * it is not one of them, and neither is a hidden tab's frame.
 * Pinning must succeed in these frames - a screenshot taken with host
 * fonts in a visible frame would compare against the baseline for the
 * wrong reason - while any other frame (a detached or cross-origin
 * embed with no visible box) is best-effort.
 */
function isShellFrame(page, frame) {
  if (frame === page.mainFrame()) return true;
  let pathname;
  try {
    pathname = new URL(frame.url()).pathname;
  } catch {
    return false;
  }
  if (pathname.endsWith('/shell-ui.html')) return true;
  return pathname.includes('/internal/') && !pathname.endsWith('/internal/controller-host.html');
}

async function isVisibleFrame(page, frame) {
  if (frame === page.mainFrame()) return true;
  try {
    const box = await (await frame.frameElement()).boundingBox();
    return box !== null && box.width > 0 && box.height > 0;
  } catch {
    return false; // detached, or no element to measure
  }
}

/**
 * Injects the pinned fonts into every frame of the page and waits until
 * they are loaded, so the screenshot that follows renders the same glyphs
 * on every host. Failure in a frame whose text the screenshot shows
 * (see isShellFrame / isVisibleFrame) throws, including a font that
 * injects but does not load; failure in any other frame is skipped.
 * Frames that appear while pinning are pinned too, until the frame
 * set stops growing; a frame that navigates after pinning carries a
 * new document without the fonts, which the settled pages the visual
 * spec screenshots do not do between pinning and the shot.
 */
export async function pinFonts(page) {
  cachedFontCss ??= fontFaceCss();
  const pinned = new Set();
  for (;;) {
    const fresh = page.frames().filter((frame) => !pinned.has(frame));
    if (fresh.length === 0) return;
    for (const frame of fresh) {
      pinned.add(frame);
      const required = isShellFrame(page, frame) || await isVisibleFrame(page, frame);
      let timer;
      try {
        await frame.addStyleTag({ content: cachedFontCss });
        const loaded = await Promise.race([
          frame.evaluate(async () => {
            const faces = await Promise.all([
              document.fonts.load('16px YoroxyTestSans'),
              document.fonts.load('bold 16px YoroxyTestSans'),
              document.fonts.load('16px YoroxyTestMono'),
              document.fonts.load('bold 16px YoroxyTestMono'),
            ]);
            await document.fonts.ready;
            return faces.map((matches) => matches.length);
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('pinned fonts did not load within 15s')), 15000);
          }),
        ]);
        if (loaded.some((count) => count === 0)) {
          throw new Error('a pinned test font did not load');
        }
      } catch (err) {
        if (required) {
          throw new Error(
            `pinFonts failed in visible frame ${frame.url() || '(no URL)'}: ${err.message}. ` +
              'The screenshot would render with host fonts, so it is not taken.',
            { cause: err }
          );
        }
        /* frame went away or cannot be evaluated: nothing to pin there */
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

const updatingBaselines = () => process.env.YOROXY_UPDATE_BASELINES === '1';
const updateHint =
  'If this is intentional, re-run with YOROXY_UPDATE_BASELINES=1 to recapture the baseline, then review and commit the new image.';

/*
 * Orphan baselines: a .png whose name no spec mentions. The names a
 * spec uses are read from the spec sources that import this module -
 * string literals (including the name column of a cases table) and
 * template literals, whose interpolations match any suffix/prefix the
 * loop produces (`newtab-horizontal-${scheme}`). A baseline whose name
 * appears in none of them is reported as an orphan.
 *
 * The limit of that reading: a name built at runtime (concatenation,
 * a variable, a helper in a support module) is invisible here, so a
 * baseline used only that way reads as an orphan; and a name that
 * appears as an unrelated literal, or matches a template pattern by
 * coincidence, counts as used even if no screenshot takes it. The
 * check catches the ordinary case - a screenshot and its baseline
 * removed together, or not - not every way a name can be produced.
 */
function specFilesUsingVisual(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'reports' && entry.name !== 'baselines') out.push(...specFilesUsingVisual(full));
    } else if (entry.name.endsWith('.spec.mjs')) {
      const source = fs.readFileSync(full, 'utf8');
      if (source.includes('support/visual')) out.push(source);
    }
  }
  return out;
}

/*
 * The string and template literals in a source, with comments skipped:
 * an apostrophe in a comment must not start a "literal" that swallows
 * the real ones after it. Template interpolations are kept verbatim
 * (`${scheme}`) for the caller to turn into a pattern.
 */
function literalsIn(source) {
  const out = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end + 1;
    } else if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let value = '';
      i++;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === '\\' && i + 1 < source.length) {
          value += source[i + 1];
          i += 2;
        } else {
          value += source[i];
          i++;
        }
      }
      i++; // closing quote (or end of input)
      out.push(value);
    } else {
      i++;
    }
  }
  return out;
}

function assertNoOrphanBaselines() {
  if (!fs.existsSync(baselineDir)) return;
  const sources = specFilesUsingVisual(testDir);
  const literals = new Set();
  const patterns = [];
  for (const source of sources) {
    for (const literal of literalsIn(source)) {
      if (!literal.includes('${')) {
        literals.add(literal);
      } else {
        const pattern = literal
          .split(/\$\{[^}]*\}/)
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.+');
        patterns.push(new RegExp(`^${pattern}$`));
      }
    }
  }
  const orphans = fs
    .readdirSync(baselineDir)
    .filter((file) => file.endsWith('.png'))
    .map((file) => file.slice(0, -'.png'.length))
    .filter((name) => !literals.has(name) && !patterns.some((pattern) => pattern.test(name)));
  if (orphans.length > 0) {
    throw new Error(
      `Orphan visual baseline(s) no spec names: ${orphans.map((name) => `test/visual/baselines/${name}.png`).join(', ')}. ` +
        'Delete the file(s), or restore the screenshot that used the name.'
    );
  }
}

function writeActual(safeName, buffer) {
  fs.mkdirSync(diffDir, { recursive: true });
  const actualPath = path.join(diffDir, `${safeName}.actual.png`);
  fs.writeFileSync(actualPath, buffer);
  return actualPath;
}

const MAX_DIFF_RATIO = 0.01;

/**
 * compareScreenshot(page, 'newtab-horizontal-light')
 *
 * Returns { updated, diffRatio }: `updated` is true only in
 * YOROXY_UPDATE_BASELINES=1 mode, where the screenshot was saved as the
 * baseline instead of compared. Throws on a missing baseline or a size
 * change outside that mode.
 */
async function compareScreenshot(page, name) {
  const safeName = slug(name);
  if (!safeName || safeName !== name) {
    throw new Error(
      `Screenshot name ${JSON.stringify(name)} is not in slug form (${JSON.stringify(safeName)}); ` +
        'names that slugify alike would share one baseline file'
    );
  }
  assertNoOrphanBaselines();
  const baselinePath = path.join(baselineDir, `${safeName}.png`);
  await pinFonts(page);
  const buffer = await page.screenshot();

  if (updatingBaselines()) {
    fs.mkdirSync(baselineDir, { recursive: true });
    fs.writeFileSync(baselinePath, buffer);
    return { updated: true, diffRatio: 0 };
  }

  if (!fs.existsSync(baselinePath)) {
    const actualPath = writeActual(safeName, buffer);
    throw new Error(
      `Screenshot "${name}" has no baseline at ${baselinePath} (actual screenshot saved to ${actualPath}). ${updateHint}`
    );
  }

  const actual = PNG.sync.read(buffer);
  const expected = PNG.sync.read(fs.readFileSync(baselinePath));

  if (actual.width !== expected.width || actual.height !== expected.height) {
    const actualPath = writeActual(safeName, buffer);
    throw new Error(
      `Screenshot "${name}" size changed: baseline ${expected.width}x${expected.height}, actual ${actual.width}x${actual.height} ` +
        `(actual screenshot saved to ${actualPath}). ${updateHint}`
    );
  }

  const { width, height } = actual;
  const diff = new PNG({ width, height });
  const diffPixels = pixelmatch(actual.data, expected.data, diff.data, width, height, { threshold: 0.15 });
  const diffRatio = diffPixels / (width * height);

  if (diffRatio > MAX_DIFF_RATIO) {
    writeActual(safeName, buffer);
    fs.writeFileSync(path.join(diffDir, `${safeName}.diff.png`), PNG.sync.write(diff));
  }

  return { updated: false, diffRatio };
}

/** Asserts a screenshot matches its baseline within 1% of pixels. */
export async function assertScreenshotMatches(page, name) {
  const { updated, diffRatio } = await compareScreenshot(page, name);
  if (updated) return; // recaptured under YOROXY_UPDATE_BASELINES=1; reviewed before committing
  assert.ok(
    diffRatio <= MAX_DIFF_RATIO,
    `screenshot "${name}" differs from its baseline by ${(diffRatio * 100).toFixed(2)}% ` +
      `(max ${(MAX_DIFF_RATIO * 100).toFixed(2)}%). See test/reports/visual-diffs/${name}.diff.png. ${updateHint}`
  );
}
