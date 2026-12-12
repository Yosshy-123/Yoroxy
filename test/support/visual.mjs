/*
 * Pixel-level screenshot regression checks, built on pixelmatch.
 *
 * A name with no baseline yet bootstraps: the screenshot is saved as the
 * baseline and the check passes. A name with a baseline compares against
 * it and fails if more than `maxDiffRatio` of pixels differ, writing the
 * actual screenshot and a diff image under test/reports/visual-diffs/.
 *
 * Baselines live under test/visual/baselines/<name>.png and are committed.
 * Updating one is a deliberate, reviewed step: delete that baseline PNG,
 * re-run the visual spec once to recapture it, and review the new image
 * before committing — the threshold is not loosened to absorb a change.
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

fs.mkdirSync(baselineDir, { recursive: true });

/**
 * compareScreenshot(page, 'newtab-horizontal-light', { maxDiffRatio: 0.01 })
 */
export async function compareScreenshot(page, name, { maxDiffRatio = 0.01 } = {}) {
  const safeName = slug(name);
  const baselinePath = path.join(baselineDir, `${safeName}.png`);
  const buffer = await page.screenshot();

  if (!fs.existsSync(baselinePath)) {
    fs.writeFileSync(baselinePath, buffer);
    return { bootstrapped: true, diffRatio: 0 };
  }

  const actual = PNG.sync.read(buffer);
  const expected = PNG.sync.read(fs.readFileSync(baselinePath));

  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `Screenshot "${name}" size changed: baseline ${expected.width}x${expected.height}, actual ${actual.width}x${actual.height}. ` +
        `If intentional, delete ${baselinePath} and re-run to recapture.`
    );
  }

  const { width, height } = actual;
  const diff = new PNG({ width, height });
  const diffPixels = pixelmatch(actual.data, expected.data, diff.data, width, height, { threshold: 0.15 });
  const diffRatio = diffPixels / (width * height);

  if (diffRatio > maxDiffRatio) {
    fs.mkdirSync(diffDir, { recursive: true });
    fs.writeFileSync(path.join(diffDir, `${safeName}.actual.png`), buffer);
    fs.writeFileSync(path.join(diffDir, `${safeName}.diff.png`), PNG.sync.write(diff));
  }

  return { bootstrapped: false, diffRatio };
}

/** Asserts a screenshot matches its baseline within `maxDiffRatio`. */
export async function assertScreenshotMatches(page, name, opts = {}) {
  const { bootstrapped, diffRatio } = await compareScreenshot(page, name, opts);
  if (bootstrapped) return; // nothing to compare against yet
  const max = opts.maxDiffRatio ?? 0.01;
  assert.ok(
    diffRatio <= max,
    `screenshot "${name}" differs from its baseline by ${(diffRatio * 100).toFixed(2)}% ` +
      `(max ${(max * 100).toFixed(2)}%). See test/reports/visual-diffs/${name}.diff.png`
  );
}
