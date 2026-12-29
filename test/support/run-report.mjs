/*
 * The run-all tally and its JUnit rendering, kept apart from the
 * orchestration so the test-support spec can pin them.
 *
 * Two shapes matter:
 *
 * - A spec file whose worker exits without completing its tests
 *   (process.exit(0) in a test, an empty file) is reported by
 *   node:test as one passing "test" named by the file's own path.
 *   Counting that as a pass would let a file silently shrink to
 *   nothing; it is counted as a failure of that file instead. The
 *   same event with a failure (process.exit(1)) is already a
 *   failure and is named as the file's, not a test's.
 * - Test names and error messages are arbitrary text and can carry
 *   characters XML 1.0 forbids (control characters from a proxied
 *   page's title, a lone surrogate from a truncated string). They
 *   are replaced with U+FFFD before escaping, so the JUnit report
 *   stays parseable instead of failing CI's report reader.
 */

export function createSummary() {
  return { pass: 0, fail: 0, skipped: 0, todo: 0, failures: [], cases: [] };
}

function recordFailure(summary, { name, file, error, durationMs }) {
  summary.fail++;
  summary.failures.push({ name, file, error });
  summary.cases.push({ name, file, ok: false, error, durationMs });
}

/**
 * One node:test pass/fail event, tallied. `relativeFile` names the
 * spec file as reports name it (repo-relative). Suite-level events
 * are ignored, except a skipped or todo suite, whose tests then
 * never run: that is a failure here, so coverage cannot silently
 * shrink.
 */
export function recordEvent(summary, kind, evt, relativeFile) {
  const file = relativeFile(evt.file);
  const durationMs = evt.details?.duration_ms ?? 0;
  if (evt.name === evt.file) {
    // The file-level event: the worker produced no test results.
    recordFailure(summary, {
      name: file,
      file,
      error: kind === 'pass'
        ? 'spec file exited without completing its tests (process.exit, or no tests ran)'
        : (evt.details?.error?.message || 'spec file failed without completing its tests'),
      durationMs,
    });
    return;
  }
  if (kind === 'pass' && (evt.skip || evt.todo)) {
    const skippedKind = evt.skip ? 'skipped' : 'todo';
    summary[skippedKind]++;
    recordFailure(summary, {
      name: evt.name,
      file,
      error: `${skippedKind} ${evt.details?.type === 'suite' ? 'suite' : 'test'}: skipped and todo tests fail the run`,
      durationMs,
    });
    return;
  }
  if (evt.details?.type !== 'test') return; // describe()/suite-level events
  if (kind === 'pass') {
    summary.pass++;
    summary.cases.push({ name: evt.name, file, ok: true, durationMs });
  } else {
    recordFailure(summary, {
      name: evt.name,
      file,
      error: evt.details?.error?.message || String(evt.details?.error || 'unknown error'),
      durationMs,
    });
  }
}

function xmlEscape(s) {
  return String(s)
    // Characters XML 1.0 cannot carry, and lone surrogates, become
    // the replacement character; tab, newline and carriage return
    // are legal and stay.
    // eslint-disable-next-line no-control-regex -- matching them is the point
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '\uFFFD')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}

export function toJUnitXml(summary) {
  const total = summary.pass + summary.fail;
  const cases = summary.cases
    .map((c) => {
      const time = (c.durationMs / 1000).toFixed(3);
      if (c.ok) {
        return `    <testcase name="${xmlEscape(c.name)}" classname="${xmlEscape(c.file || '')}" time="${time}"/>`;
      }
      return `    <testcase name="${xmlEscape(c.name)}" classname="${xmlEscape(c.file || '')}" time="${time}">\n      <failure message="${xmlEscape(c.error)}"/>\n    </testcase>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="yoroxy-e2e" tests="${total}" failures="${summary.fail}">\n${cases}\n</testsuite>\n`;
}
