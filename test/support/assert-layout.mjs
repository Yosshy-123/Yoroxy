/*
 * Numeric layout assertions, built on getBoundingClientRect(): centering
 * and symmetric-padding checks at sub-pixel precision, where a
 * screenshot diff or a visibility check cannot tell a 1px asymmetry
 * from a correct layout.
 *
 * The assertions take Playwright element handles and throw a
 * descriptive AssertionError. rectOf() is exported for tests that need
 * the raw rectangle; it also accepts a Page/Frame + selector string.
 */
import assert from 'node:assert/strict';

async function rectOf(target, selector) {
  if (selector !== undefined) {
    // (pageOrFrame, selector) form
    return target.$eval(selector, (e) => {
      const r = e.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    });
  }
  // (locator) form
  return target.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  });
}

// An axis other than 'x' or 'y' is a caller bug, not a third axis:
// silently treating it as one of the two would assert the wrong
// geometry and pass or fail for the wrong reason.
function checkAxis(axis) {
  if (axis !== 'x' && axis !== 'y') {
    throw new Error(`axis must be 'x' or 'y', got ${JSON.stringify(axis)}`);
  }
}

// A tolerance that is not a finite, non-negative number is a
// caller bug of the same kind: Infinity (or a string the
// comparison coerces) passes every geometry, and a negative
// or NaN tolerance fails every one, each for the wrong reason.
function checkTolerance(tolerance) {
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error(
      `tolerance must be a finite non-negative number, got ${JSON.stringify(tolerance)}`);
  }
}

function centerY(r) {
  return (r.top + r.bottom) / 2;
}
function centerX(r) {
  return (r.left + r.right) / 2;
}

/** Asserts two elements' centers line up on the given axis, within `tolerance` px. */
export async function assertCentered(a, b, axis = 'y', tolerance = 0.5, message = '') {
  checkAxis(axis);
  checkTolerance(tolerance);
  const ra = await rectOf(a);
  const rb = await rectOf(b);
  const fn = axis === 'y' ? centerY : centerX;
  const diff = Math.abs(fn(ra) - fn(rb));
  assert.ok(
    diff <= tolerance,
    `${message || `centers differ on ${axis}-axis`}: |${fn(ra).toFixed(2)} - ${fn(rb).toFixed(2)}| = ${diff.toFixed(2)}px > ${tolerance}px`
  );
}

/**
 * Asserts a child's left/right (or top/bottom) gaps to its container are
 * equal, within `tolerance` px. Use axis 'x' for left/right, 'y' for top/bottom.
 */
export async function assertSymmetricPadding(container, child, axis = 'x', tolerance = 0, message = '') {
  checkAxis(axis);
  checkTolerance(tolerance);
  const rc = await rectOf(container);
  const rch = await rectOf(child);
  const [gapStart, gapEnd] =
    axis === 'x' ? [rch.left - rc.left, rc.right - rch.right] : [rch.top - rc.top, rc.bottom - rch.bottom];
  const diff = Math.abs(gapStart - gapEnd);
  assert.ok(
    diff <= tolerance,
    `${message || `asymmetric ${axis === 'x' ? 'left/right' : 'top/bottom'} padding`}: start=${gapStart.toFixed(2)}px end=${gapEnd.toFixed(2)}px diff=${diff.toFixed(2)}px > ${tolerance}px`
  );
}

export { rectOf };
