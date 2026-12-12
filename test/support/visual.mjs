/*
 * Pixel-level screenshot regression checks, built on pixelmatch.
 *
 * Every screenshot must match a committed baseline under
 * test/visual/baselines/<name>.png within `maxDiffRatio` of pixels. A
 * missing baseline, a size change, or a larger difference fails the check
 * and writes the actual screenshot (plus a diff image, when one can be
 * computed) under test/reports/visual-diffs/ for inspection.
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
  const baselinePath = path.join(baselineDir, `${safeName}.png`);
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
