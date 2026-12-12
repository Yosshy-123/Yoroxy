/*
 * Pixel-level screenshot regression checks, built on pixelmatch.
 *
 * Fonts are pinned before every screenshot: the bundled DejaVu subsets
 * under test/fonts/ (base64 woff2; the repository holds text only) are
 * injected as @font-face into every frame and the shell's --font-ui /
 * --font-mono variables are pointed at them, so glyph shapes and metrics
 * do not depend on the host's installed fonts. That is what keeps the
 * 1% diff allowance meaningful across machines and CI.
 *
 * Every screenshot must match a committed baseline under
 * test/visual/baselines/<name>.png.b64 within `maxDiffRatio` of pixels.
 * Baselines are stored as base64 text (like the test fonts), so the
 * repository holds text only and a baseline update is an ordinary text
 * change. A missing baseline, a size change, or a larger difference
 * fails the check and writes the actual screenshot (plus a diff image,
 * when one can be computed) under test/reports/visual-diffs/ for
 * inspection.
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

const baselineDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../visual/baselines');
const diffDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../reports/visual-diffs');
const fontsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fonts');

function fontFaceCss() {
  const face = (family, file, weight) => {
    const b64 = fs.readFileSync(path.join(fontsDir, file), 'utf8').replace(/\s+/g, '');
    return `@font-face { font-family: '${family}'; font-weight: ${weight}; src: url(data:font/woff2;base64,${b64}) format('woff2'); }`;
  };
  return [
    face('YoroxyTestSans', 'dejavu-sans.woff2.b64', 400),
    face('YoroxyTestSans', 'dejavu-sans-bold.woff2.b64', 700),
    face('YoroxyTestMono', 'dejavu-sans-mono.woff2.b64', 400),
    `:root { --font-ui: 'YoroxyTestSans', sans-serif; --font-mono: 'YoroxyTestMono', monospace; }`,
    `body, input, button, select, textarea { font-family: var(--font-ui); }`,
  ].join('\n');
}

let cachedFontCss = null;

/**
 * Injects the pinned fonts into every frame of the page and waits until
 * they are loaded, so the screenshot that follows renders the same glyphs
 * on every host. Frames that refuse evaluation (detached, cross-origin
 * embeds) are skipped; the shell, UI, and internal-page frames are the
 * ones carrying text in these screenshots.
 */
export async function pinFonts(page) {
  cachedFontCss ??= fontFaceCss();
  for (const frame of page.frames()) {
    try {
      await frame.addStyleTag({ content: cachedFontCss });
      await frame.evaluate(async () => {
        await Promise.all([
          document.fonts.load('16px YoroxyTestSans'),
          document.fonts.load('bold 16px YoroxyTestSans'),
          document.fonts.load('16px YoroxyTestMono'),
        ]);
        await document.fonts.ready;
      });
    } catch {
      /* frame went away or cannot be evaluated: nothing to pin there */
    }
  }
}

const updatingBaselines = () => process.env.YOROXY_UPDATE_BASELINES === '1';
const updateHint =
  'If this is intentional, re-run with YOROXY_UPDATE_BASELINES=1 to recapture the baseline, then review and commit the new image.';

function writeActual(safeName, buffer) {
  fs.mkdirSync(diffDir, { recursive: true });
  const actualPath = path.join(diffDir, `${safeName}.actual.png`);
  fs.writeFileSync(actualPath, buffer);
  return actualPath;
}

/**
 * compareScreenshot(page, 'newtab-horizontal-light', { maxDiffRatio: 0.01 })
 *
 * Returns { updated, diffRatio }: `updated` is true only in
 * YOROXY_UPDATE_BASELINES=1 mode, where the screenshot was saved as the
 * baseline instead of compared. Throws on a missing baseline or a size
 * change outside that mode.
 */
export async function compareScreenshot(page, name, { maxDiffRatio = 0.01 } = {}) {
  const safeName = slug(name);
  const baselinePath = path.join(baselineDir, `${safeName}.png.b64`);
  await pinFonts(page);
  const buffer = await page.screenshot();

  if (updatingBaselines()) {
    fs.mkdirSync(baselineDir, { recursive: true });
    const encoded = buffer.toString('base64').replace(/(.{76})/g, '$1\n');
    fs.writeFileSync(baselinePath, encoded.endsWith('\n') ? encoded : `${encoded}\n`);
    return { updated: true, diffRatio: 0 };
  }

  if (!fs.existsSync(baselinePath)) {
    const actualPath = writeActual(safeName, buffer);
    throw new Error(
      `Screenshot "${name}" has no baseline at ${baselinePath} (actual screenshot saved to ${actualPath}). ${updateHint}`
    );
  }

  const actual = PNG.sync.read(buffer);
  const baselinePng = Buffer.from(fs.readFileSync(baselinePath, 'utf8').replace(/\s+/g, ''), 'base64');
  const expected = PNG.sync.read(baselinePng);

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

  if (diffRatio > maxDiffRatio) {
    writeActual(safeName, buffer);
    fs.writeFileSync(path.join(diffDir, `${safeName}.diff.png`), PNG.sync.write(diff));
  }

  return { updated: false, diffRatio };
}

/** Asserts a screenshot matches its baseline within `maxDiffRatio`. */
export async function assertScreenshotMatches(page, name, opts = {}) {
  const { updated, diffRatio } = await compareScreenshot(page, name, opts);
  if (updated) return; // recaptured under YOROXY_UPDATE_BASELINES=1; reviewed before committing
  const max = opts.maxDiffRatio ?? 0.01;
  assert.ok(
    diffRatio <= max,
    `screenshot "${name}" differs from its baseline by ${(diffRatio * 100).toFixed(2)}% ` +
      `(max ${(max * 100).toFixed(2)}%). See test/reports/visual-diffs/${name}.diff.png. ${updateHint}`
  );
}
