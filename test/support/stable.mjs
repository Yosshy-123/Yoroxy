/*
 * State-stability checks for assertions of the form "nothing happens".
 *
 * A fixed sleep followed by one read can miss an effect that appears and
 * is undone inside the window, and it says nothing about when the state
 * settled. assertStable() instead polls the state for the whole window:
 * every read must equal the first (or `expected`, when given), so the
 * window is both long enough for a delayed effect to show and proof that
 * the state did not change while it elapsed. The window is not shortened
 * by an early match: "nothing happens" is only established once the full
 * window has passed with the state unchanged.
 */
import assert from 'node:assert/strict';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function show(value) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/**
 * Polls `read()` until `windowMs` has elapsed, asserting every value is
 * deep-equal to the first one read (or to `expected` when provided).
 * Returns the final value. `read` may be sync or async; the value must be
 * deep-comparable (plain data, not live handles).
 */
export async function assertStable(read, { windowMs, pollMs = 50, expected, message = 'state must not change' } = {}) {
  assert.ok(Number.isFinite(windowMs) && windowMs > 0, 'assertStable needs a positive windowMs');
  const started = Date.now();
  const first = await read();
  if (expected !== undefined) {
    assert.deepEqual(first, expected, `${message}: got ${show(first)}, expected ${show(expected)}`);
  }
  let last = first;
  // At least one more read, at or after the end of the window, even when
  // a single read itself takes longer than the window. A read that throws
  // (a frame mid-navigation, say) is not a state change: it is retried
  // until the window ends, and only a failure to read at all by then
  // fails the check.
  let readError = null;
  do {
    const remaining = windowMs - (Date.now() - started);
    if (remaining > 0) await delay(Math.min(pollMs, remaining));
    try {
      last = await read();
      readError = null;
    } catch (err) {
      readError = err;
      await delay(pollMs);
      continue;
    }
    assert.deepEqual(
      last,
      expected !== undefined ? expected : first,
      `${message}: changed from ${show(expected !== undefined ? expected : first)} to ${show(last)} ` +
        `within ${windowMs}ms`
    );
  } while (Date.now() - started < windowMs || readError !== null && Date.now() - started < windowMs + 5000);
  if (readError !== null) throw readError;
  return last;
}

/**
 * Polls `read()` until `predicate(value)` holds, or fails after
 * `timeoutMs` with the last value seen. For effects that do happen but
 * expose no event or DOM condition to wait on directly.
 */
export async function pollUntil(read, predicate, { timeoutMs = 5000, pollMs = 25, message = 'condition not met' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  let readError = null;
  for (;;) {
    try {
      last = await read();
      readError = null;
      if (predicate(last)) return last;
    } catch (err) {
      // A transient read failure is not the condition failing; keep
      // polling until the deadline, then report it.
      readError = err;
    }
    if (Date.now() >= deadline) {
      assert.fail(
        readError !== null
          ? `${message}: reading kept failing for ${timeoutMs}ms: ${readError.message}`
          : `${message}: still ${show(last)} after ${timeoutMs}ms`
      );
    }
    await delay(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}
