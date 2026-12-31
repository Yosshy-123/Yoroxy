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
 *
 * The window lengths callers pass (a few hundred milliseconds for
 * "no tab opens") are unproven constants: nothing measures how
 * long the effect would take if it were going to happen, so an
 * effect slower than the window false-passes. Where a spec can,
 * it pairs the stable check with a positive control - the same
 * path producing the effect on purpose right after - which at
 * least proves the path was alive in that session; it does not
 * prove the window was long enough.
 */
import assert from 'node:assert/strict';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * Timing options are validated finite and positive before any
 * polling: a NaN timeout makes every deadline comparison false
 * (the poll never ends), and a NaN, zero, or negative poll
 * interval makes setTimeout fire immediately (a busy poll for
 * the whole window). Neither is a shape a caller can mean. A
 * value past Node's timer limit (2^31 - 1 ms) is refused for
 * the same reason: setTimeout silently clamps it to 1 ms (with
 * a TimeoutOverflowWarning), so the wait would be nothing like
 * the window the caller named. No stability window or poll
 * deadline in a test run is anywhere near 24 days, so refusing
 * loses no real call; chunking the timer to honour such a
 * window would only keep a check polling past any test timeout.
 */
const MAX_TIMER_MS = 2 ** 31 - 1;
function positiveMs(name, value) {
  assert.ok(
    Number.isFinite(value) && value > 0 && value <= MAX_TIMER_MS,
    `${name} must be a finite positive number no greater than ${MAX_TIMER_MS}, got ${value}`
  );
}

/*
 * One read, raced against the time left to the caller's hard
 * deadline, so a read that hangs (a frame that never answers)
 * cannot hold the check past that deadline: the deadline is the
 * promise both helpers make, and awaiting a hung read would
 * break it however the loop around it is written. The cost is
 * that the abandoned read keeps running - it cannot be
 * cancelled from here - so its late value is ignored and its
 * late rejection is swallowed rather than surfacing as an
 * unhandled rejection in a check that has already failed.
 * Resolves { ok, value } / { ok: false, error }, or
 * { timedOut: true } when the deadline wins.
 */
async function readWithin(read, msLeft) {
  const pending = (async () => read())();
  pending.catch(() => {}); // the abandoned-read rejection, above
  let timer;
  try {
    return await Promise.race([
      pending.then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error })
      ),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), Math.min(msLeft, MAX_TIMER_MS)); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/*
 * A value for a failure message. This must never throw: it runs
 * while a failure is being reported, and a throw here (a
 * circular structure, a BigInt, a toJSON or toString that
 * throws, a null-prototype object String() cannot convert)
 * would replace the real failure with the formatting error -
 * or, worse, be mistaken for a transient read failure by the
 * caller and retried into a pass. A value that cannot be
 * shown is named by its type instead.
 */
function show(value) {
  let text;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    try {
      text = String(value);
    } catch {
      text = `[unprintable ${typeof value}]`;
    }
  }
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/** An error's message, for a value that may not be an Error at all. */
function errorText(err) {
  return err instanceof Error ? err.message : show(err);
}

/**
 * Polls `read()` until `windowMs` has elapsed, asserting every value is
 * deep-equal to the first one read (or to `expected` when provided).
 * Returns the final value. `read` may be sync or async; the value must be
 * deep-comparable (plain data, not live handles).
 *
 * A read that throws (a frame mid-navigation, say) is not a state
 * change, the first read included: it is retried, and only a
 * failure to read at all within the window plus a short grace
 * for a navigation to settle fails the check. The baseline is
 * the first value actually read, and the proof is the span from
 * that first successful read to a later agreeing one: the last
 * success must be at least `windowMs` after the first, so a
 * baseline established late (reads throwing while a frame
 * navigates, say) cannot shorten the proof to whatever was left
 * of a window counted from the call. The cost is time: a check
 * whose reads start succeeding late takes `windowMs` from that
 * first success, so it runs longer than `windowMs` in total by
 * however long the reads kept failing first.
 */
export async function assertStable(read, { windowMs, pollMs = 50, expected, message = 'state must not change', ...unknownOptions } = {}) {
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown assertStable option(s): ${unknown.join(', ')}`);
  }
  positiveMs('assertStable windowMs', windowMs);
  positiveMs('assertStable pollMs', pollMs);
  const started = Date.now();
  let baseline = expected;
  let hasBaseline = expected !== undefined;
  let last;
  let successfulReads = 0;
  let firstSuccessAt = 0;
  let lastSuccessAt = 0;
  let readError = null;
  for (;;) {
    // The hard deadline this read may not cross: the window plus
    // its grace, counted as below. A read still running at it
    // has not produced the proof, whatever it later returns.
    const hardDeadline = (firstSuccessAt || started) + windowMs + 5000;
    const outcome = await readWithin(read, Math.max(0, hardDeadline - Date.now()));
    if (outcome.timedOut) {
      if (readError !== null) throw readError;
      assert.fail(`${message}: a read did not return within the ${windowMs}ms window and its grace`);
    }
    if (!outcome.ok) {
      // A throwing read is transient and retried, whatever it
      // threw - an AssertionError from an assert inside the read
      // included: the read is the caller's probe of a state that
      // may not be readable yet, not the comparison below.
      readError = outcome.error;
    } else {
      last = outcome.value;
      readError = null;
      if (!hasBaseline) {
        // Copied, not held by reference: a read returning the
        // same object mutated in place would otherwise compare
        // against itself and pass however it changed. The
        // value is plain data (header), so it clones.
        baseline = structuredClone(last);
        hasBaseline = true;
      } else {
        // The comparison is not a read: a mismatch fails at once,
        // and a comparison that itself throws (a getter on the
        // value, say - the value is meant to be plain data) is a
        // bug in the check, reported as such. Neither is retried,
        // and neither counts as a successful read below: counting
        // a read before its comparison succeeded would let a
        // value that never compares equal - or never compares at
        // all - pass as stable once the window elapsed.
        try {
          assert.deepEqual(
            last,
            baseline,
            successfulReads === 0
              ? `${message}: got ${show(last)}, expected ${show(baseline)}`
              : `${message}: changed from ${show(baseline)} to ${show(last)} within ${windowMs}ms`
          );
        } catch (err) {
          if (err instanceof assert.AssertionError) throw err;
          assert.fail(`${message}: comparing ${show(last)} with ${show(baseline)} threw: ${errorText(err)}`);
        }
      }
      // Counted only once the value is the baseline or has
      // compared equal to it, so the span below is a span of
      // agreeing reads, not of reads that merely returned.
      successfulReads += 1;
      lastSuccessAt = Date.now();
      if (successfulReads === 1) firstSuccessAt = lastSuccessAt;
    }
    const now = Date.now();
    if (hasBaseline && successfulReads >= 2 && lastSuccessAt - firstSuccessAt >= windowMs) return last;
    // The window runs from the first success once there is one,
    // and from the call until then (a check that never reads at
    // all still fails instead of waiting forever).
    const deadline = (firstSuccessAt || started) + windowMs;
    if (now >= deadline + 5000) {
      // The window and its grace have passed without the proof
      // above: either reads kept failing, or they never produced
      // a second value a full window after the first.
      if (readError !== null) throw readError;
      assert.fail(`${message}: no confirming read ${windowMs}ms after the first successful read`);
    }
    const remaining = deadline - now;
    await delay(remaining > 0 ? Math.min(pollMs, remaining) : pollMs);
  }
}

/**
 * Polls `read()` until `predicate(value)` holds, or fails after
 * `timeoutMs` with the last value seen. For effects that do happen but
 * expose no event or DOM condition to wait on directly.
 *
 * A throwing read is transient and retried until the deadline; a
 * throwing predicate is a bug in the check itself, so it fails at
 * once, reported as the predicate's failure rather than as the
 * condition not being met. The predicate is synchronous: a
 * thenable it returns is always truthy, so an async predicate
 * would pass on its first read whatever it later resolved to,
 * and is refused the same way.
 */
export async function pollUntil(read, predicate, { timeoutMs = 5000, pollMs = 25, message = 'condition not met', ...unknownOptions } = {}) {
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown pollUntil option(s): ${unknown.join(', ')}`);
  }
  positiveMs('pollUntil timeoutMs', timeoutMs);
  positiveMs('pollUntil pollMs', pollMs);
  const deadline = Date.now() + timeoutMs;
  let last;
  // Assigned on the first iteration, whichever way the read goes,
  // before anything reads it; a timed-out read fails instead.
  let readError;
  for (;;) {
    let readOk = false;
    const outcome = await readWithin(read, Math.max(0, deadline - Date.now()));
    if (outcome.timedOut) {
      assert.fail(`${message}: a read did not return within ${timeoutMs}ms`);
    }
    if (outcome.ok) {
      last = outcome.value;
      readError = null;
      readOk = true;
    } else {
      // A transient read failure is not the condition failing; keep
      // polling until the deadline, then report it.
      readError = outcome.error;
    }
    if (readOk) {
      let holds;
      try {
        holds = predicate(last);
      } catch (err) {
        assert.fail(
          `${message}: the predicate threw for value ${show(last)}: ${errorText(err)}`
        );
      }
      if (holds !== null &&
          (typeof holds === 'object' || typeof holds === 'function') &&
          typeof holds.then === 'function') {
        assert.fail(
          `${message}: the predicate returned a thenable for value ` +
          `${show(last)}; pollUntil predicates are synchronous`
        );
      }
      if (holds) return last;
    }
    if (Date.now() >= deadline) {
      assert.fail(
        readError !== null
          ? `${message}: reading kept failing for ${timeoutMs}ms: ${errorText(readError)}`
          : `${message}: still ${show(last)} after ${timeoutMs}ms`
      );
    }
    await delay(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }
}
