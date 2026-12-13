/*
 * Pixel-level screenshot regression checks, built on pixelmatch.
 *
 * Fonts are pinned before every screenshot: the bundled DejaVu subsets
 * under test/fonts/ (base64 woff2; the repository holds text only) are
 * injected as @font-face into every frame and the shell's --font-ui /
 * --font-mono variables are pointed at them, so glyph shapes and metrics
 * do not depend on the host's installed fonts. That is what keeps the
 * 1% diff allowance meaningful across machines and CI. The allowance
 * itself covers rasterisation differences the pinned fonts cannot
 * remove - antialiasing and hinting vary by platform and engine, so
 * identical layout still renders a scattering of edge pixels
 * differently. 1% absorbs that scattering; it is not headroom for a
 * layout change, and the numeric layout assertions cover the specific
 * invariants a 1%-of-pixels check is too coarse to see.
 *
 * Every screenshot must match a committed baseline under
 * test/visual/baselines/<name>.png.b64 within `maxDiffRatio` of pixels.
 * Baselines are stored as base64 text (like the test fonts), so the
 * repository holds text only and a baseline update is an ordinary text
 * change. A missing baseline, a size change, or a larger difference
 * fails the check and writes the actual screenshot (plus a diff image,
 * when one can be computed) under test/reports/visual-diffs/ for
 * inspection. A baseline no spec names any more fails too: a renamed
 * or removed screenshot must not leave its old baseline behind to rot.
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

/*
 * The frames whose text a screenshot actually shows: the container (the
 * main frame), the interface document, and the visible internal pages.
 * The controller-host is internal but hidden, so it is not one of them.
 * Pinning must succeed in these frames - a screenshot taken with host
 * fonts in the shell would compare against the baseline for the wrong
 * reason - while any other frame (a proxied page, a detached or
 * cross-origin embed) is best-effort.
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

/**
 * Injects the pinned fonts into every frame of the page and waits until
 * they are loaded, so the screenshot that follows renders the same glyphs
 * on every host. Failure in a shell frame (see isShellFrame) throws,
 * including a font that injects but does not load; failure in any other
 * frame is skipped, as those frames carry no shell text.
 */
export async function pinFonts(page) {
  cachedFontCss ??= fontFaceCss();
  for (const frame of page.frames()) {
    const required = isShellFrame(page, frame);
    try {
      await frame.addStyleTag({ content: cachedFontCss });
      const loaded = await Promise.race([
        frame.evaluate(async () => {
          const faces = await Promise.all([
            document.fonts.load('16px YoroxyTestSans'),
            document.fonts.load('bold 16px YoroxyTestSans'),
            document.fonts.load('16px YoroxyTestMono'),
          ]);
          await document.fonts.ready;
          return faces.map((matches) => matches.length);
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('pinned fonts did not load within 15s')), 15000)
        ),
      ]);
      if (loaded.some((count) => count === 0)) {
        throw new Error('a pinned test font did not load');
      }
    } catch (err) {
      if (required) {
        throw new Error(
          `pinFonts failed in shell frame ${frame.url() || '(no URL)'}: ${err.message}. ` +
            'The screenshot would render with host fonts, so it is not taken.'
        );
      }
      /* frame went away or cannot be evaluated: nothing to pin there */
    }
  }
}

const updatingBaselines = () => process.env.YOROXY_UPDATE_BASELINES === '1';
const updateHint =
  'If this is intentional, re-run with YOROXY_UPDATE_BASELINES=1 to recapture the baseline, then review and commit the new image.';

/*
 * Orphan baselines: a .png.b64 whose name no spec mentions. The names a
 * spec uses are read from the spec sources that import this module -
 * string literals (including the name column of a cases table) and
 * template literals, whose interpolations match any suffix/prefix the
 * loop produces (`newtab-horizontal-${scheme}`). Reading the sources is
 * what makes a rename visible here: the old name stops appearing, so
 * its baseline is reported instead of silently staying committed.
 */
let orphanCheckDone = false;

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

export function assertNoOrphanBaselines() {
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
    .filter((file) => file.endsWith('.png.b64'))
    .map((file) => file.slice(0, -'.png.b64'.length))
    .filter((name) => !literals.has(name) && !patterns.some((pattern) => pattern.test(name)));
  if (orphans.length > 0) {
    throw new Error(
      `Orphan visual baseline(s) no spec names: ${orphans.map((name) => `test/visual/baselines/${name}.png.b64`).join(', ')}. ` +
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

/**
 * compareScreenshot(page, 'newtab-horizontal-light', { maxDiffRatio: 0.01 })
 *
 * Returns { updated, diffRatio }: `updated` is true only in
 * YOROXY_UPDATE_BASELINES=1 mode, where the screenshot was saved as the
 * baseline instead of compared. Throws on a missing baseline or a size
 * change outside that mode.
 */
export async function compareScreenshot(page, name, { maxDiffRatio = 0.01 } = {}) {
  if (!orphanCheckDone) {
    assertNoOrphanBaselines();
    orphanCheckDone = true;
  }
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
