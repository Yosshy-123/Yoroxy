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
 * - A spec file that runs no test at all (a describe with no test
 *   in it) produces only suite events, which the tally otherwise
 *   ignores, so it would pass as 0 passed / 0 failed. The tally
 *   counts test events per file, and finishSummary counts a file
 *   with none as a failure of that file - unless the file already
 *   carries a failure of its own (the file-level event above, a
 *   skipped, todo, or expectFailure suite), which is the same absence already
 *   named, not a second one.
 * - A suite that fails on its own - a before/after hook that
 *   throws or times out, a suite timeout - produces a suite
 *   fail event, not a test one, so ignoring suite events let
 *   a failing after() hook pass the tally green while
 *   node --test exited 1. A suite fail is counted unless it is
 *   the aggregate restating subtests already counted
 *   (failureType 'subtestsFailed', "N subtest failed"), and
 *   so is a parent test's own aggregate fail of the same
 *   form restating its counted subtests; the
 *   cancelledByParent test fails a before hook or a suite
 *   timeout also produces are that same parent failure
 *   restated per subtest, so they are not counted beside the
 *   suite fail that names the parent.
 * - A test or suite marked expectFailure whose body fails as
 *   expected is reported by node:test as a pass carrying
 *   expectFailure on the event, however it was declared (a
 *   variable options object, a concatenated key, a member
 *   alias - the mark is on the event, not the spelling), so
 *   counting it as a pass would let a failure pass green.
 *   Like a skipped or todo pass, it is counted as a failure
 *   here. An expectFailure test whose body passes is already
 *   a fail event and needs no mark handling.
 * - A flag carried in NODE_OPTIONS or the runner's own
 *   arguments that changes what a run executes or how it is
 *   judged reaches every worker node:test spawns, with no
 *   event the tally can count: a test-filtering flag
 *   (--test-skip-pattern and its kin) shrinks the run - a
 *   skipped-by-pattern test produces no pass, fail, or
 *   skipped event at all; --test-rerun-failures replays a
 *   previous run's passes over tests that now fail;
 *   --test-update-snapshots rewrites a mismatched snapshot
 *   and counts it a pass; --test-randomize and
 *   --test-random-seed change the order tests execute in;
 *   --test-force-exit ends a worker
 *   whose leaked handle would otherwise hold it open past
 *   its tests; --test-isolation (also spelled
 *   --experimental-test-isolation) changes the process shape
 *   the specs' isolation stands on; --test-global-setup and
 *   --test-reporter each load a module of the caller's
 *   choosing into the runner; a preload
 *   (--import / --require / -r) or a module loader
 *   (--loader / --experimental-loader) runs arbitrary code
 *   in the runner and every worker before any spec; an
 *   inspector flag (--inspect / --inspect-brk /
 *   --inspect-wait) opens a debugger port on the runner and
 *   every worker and, in its -brk/-wait forms, holds each
 *   worker until a debugger attaches; and a user condition
 *   (--conditions / -C) changes which export of a package
 *   every import resolves to (ws carries a browser export,
 *   so --conditions=browser swaps the server's WebSocket
 *   implementation for a stub that throws).
 *   createSummary, which run-all calls before any worker
 *   starts, refuses such a flag by name instead, and
 *   scripts/test-node.mjs puts the test:node gate through
 *   the same refusal before spawning node --test: without
 *   it, NODE_OPTIONS=--test-skip-pattern=.* ran that gate
 *   with no real test executed and a green exit. The cost
 *   is deliberate local diagnosis through either gate - a
 *   preload profiler, a force-exit to get past a hang -
 *   which stands refused with the rest; a single spec run
 *   directly under node --test carries no tally to protect
 *   and remains the diagnostic route. Other NODE_OPTIONS
 *   (a heap size, say) stand, --test-reporter-destination
 *   among them: alone the runner itself refuses it for
 *   want of a reporter, and paired with one the reporter
 *   is refused above, so it never redirects a run's output
 *   on its own.
 * - A suite event carries details.type 'suite' on every Node
 *   line this suite runs on; a test event carries 'test' on
 *   newer lines and no type at all at the Node 22.13.0 floor
 *   (measured there: pass, fail, skipped, todo, the file-level
 *   event, and the aggregate and cancelledByParent fails all
 *   arrive typeless, while every suite event is marked). The
 *   tally therefore reads a suite by its mark and counts
 *   everything else as a test: requiring type 'test' dropped
 *   every test at the floor and failed each file as having
 *   run none.
 * - Test names and error messages are arbitrary text and can carry
 *   characters XML 1.0 forbids (control characters from a proxied
 *   page's title, a lone surrogate from a truncated string). They
 *   are replaced with U+FFFD before escaping, so the JUnit report
 *   stays parseable instead of failing CI's report reader.
 */

/*
 * The flags above, in either argument source: this process's
 * own arguments (node --test-skip-pattern=... test/run-all.mjs)
 * and NODE_OPTIONS, whose tokens workers inherit through the
 * environment. Node also accepts each --test- name with
 * underscores (--test_skip_pattern=...), in NODE_OPTIONS and
 * in its own arguments alike, and a NODE_OPTIONS token may
 * stand quoted as a whole - with a space inside the quoted
 * value, the first whitespace-split token still carries the
 * opening quote - so the name is read with any leading quote
 * stripped and its underscores folded to hyphens before it is
 * judged. A flag's value is not read, isolation
 * excepted: the name alone refuses the run, so a pattern
 * split across tokens by a quoted space still refuses on its
 * first token. Isolation, under either of its names, is
 * judged by its value because
 * node:test itself puts --test-isolation=process, the
 * default this suite stands on, in every worker's arguments;
 * only another value (none) changes the shape.
 */
/**
 * Refuses a run-altering flag (header comment) in this
 * process's arguments or NODE_OPTIONS. Exported for
 * scripts/test-node.mjs, the test:node gate's entry point.
 */
export function refuseRunAlteringFlags() {
  const altering = [
    '--test-name-pattern', '--test-skip-pattern', '--test-only',
    '--test-shard', '--test-rerun-failures',
    '--test-update-snapshots', '--test-randomize',
    '--test-random-seed', '--test-force-exit',
    '--test-isolation', '--experimental-test-isolation',
    '--test-global-setup', '--test-reporter',
    '--import', '--require', '-r',
    '--loader', '--experimental-loader',
    '--inspect', '--inspect-brk', '--inspect-wait',
    '--conditions', '-C',
  ];
  const nodeOptions = (process.env.NODE_OPTIONS || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.replace(/^(['"])(.*)\1$/, '$2')
      .replace(/^['"]/, ''));
  const tokens = [...process.execArgv, ...nodeOptions];
  for (const [index, token] of tokens.entries()) {
    const name = token.split('=', 1)[0].replaceAll('_', '-');
    if (name === '--test-isolation' ||
        name === '--experimental-test-isolation') {
      const value = token.includes('=')
        ? token.slice(token.indexOf('=') + 1)
        : tokens[index + 1];
      if (value === 'process') continue;
    }
    const flag = altering.find((candidate) => name === candidate);
    if (flag) {
      throw new Error(
        `${flag} would change what this run executes or how it ` +
        'is judged, with no event the tally can count; unset ' +
        'it (in NODE_OPTIONS or the runner arguments) and rerun');
    }
  }
}

/**
 * A fresh tally for a run of `files` (named as reports name them,
 * repo-relative): each starts with no test events counted, so a
 * file that produces none is visible to finishSummary.
 */
export function createSummary(files = []) {
  refuseRunAlteringFlags();
  return {
    pass: 0, fail: 0, skipped: 0, todo: 0, expectFailure: 0,
    failures: [], cases: [],
    fileTests: Object.fromEntries(files.map((file) => [file, 0])),
  };
}

/**
 * A failure of the run itself (the run-all inactivity
 * watchdog), tallied like a test failure so the summary and
 * JUnit report carry it and the run exits non-zero.
 */
export function recordRunFailure(summary, { name, file, error }) {
  recordFailure(summary, { name, file, error });
}

function recordFailure(summary, { name, file, error, durationMs, stack }) {
  summary.fail++;
  // The stack, where the event carried one, stands beside the
  // message: summary.json and the JUnit report are what a CI
  // failure leaves behind, and a message alone does not say
  // where in the spec it was thrown.
  const withStack = stack ? { stack } : {};
  summary.failures.push({ name, file, error, ...withStack });
  summary.cases.push({ name, file, ok: false, error, durationMs, ...withStack });
}

/** An error's stack as text, or undefined where it carries none. */
function stackOf(error) {
  return typeof error?.stack === 'string' && error.stack !== ''
    ? error.stack : undefined;
}

/**
 * One node:test pass/fail event, tallied. `relativeFile` names the
 * spec file as reports name it (repo-relative). Suite-level
 * passes and aggregate suite fails are ignored; a skipped or
 * todo suite, whose tests then never run, an expectFailure
 * test or suite passing only because its failure was
 * expected, and a suite failing
 * on its own (a hook, a suite timeout) are failures here, so
 * coverage cannot silently shrink and a failing hook cannot
 * pass green.
 */
export function recordEvent(summary, kind, evt, relativeFile) {
  const file = relativeFile(evt.file);
  const durationMs = evt.details?.duration_ms ?? 0;
  // A test event of the file's own (a skipped, todo, or
  // expectFailure test counts:
  // it is already a failure below, and counting it keeps
  // finishSummary from naming the same file again). Suite events
  // and the file-level event are not tests the file ran. A
  // test is what is not marked a suite (header comment): at
  // the Node floor its event carries no type.
  if (evt.details?.type !== 'suite' && evt.name !== evt.file) {
    summary.fileTests[file] = (summary.fileTests[file] ?? 0) + 1;
  }
  if (evt.name === evt.file) {
    // The file-level event: the worker produced no test results.
    recordFailure(summary, {
      name: file,
      file,
      error: kind === 'pass'
        ? 'spec file exited without completing its tests (process.exit, or no tests ran)'
        : (evt.details?.error?.message || 'spec file failed without completing its tests'),
      stack: kind === 'pass' ? undefined : stackOf(evt.details?.error),
      durationMs,
    });
    return;
  }
  if (kind === 'pass' && (evt.skip || evt.todo || evt.expectFailure)) {
    const markedKind = evt.skip ? 'skipped'
      : evt.todo ? 'todo' : 'expectFailure';
    summary[markedKind]++;
    recordFailure(summary, {
      name: evt.name,
      file,
      error: `${markedKind} ${evt.details?.type === 'suite' ? 'suite' : 'test'}: skipped, todo, and expectFailure tests fail the run`,
      durationMs,
    });
    return;
  }
  if (evt.details?.type === 'suite') {
    // A suite failing on its own (header comment): counted,
    // with the hook's own error where node:test carries it as
    // the cause. The aggregate form restates subtest failures
    // already counted and is not a second failure.
    if (kind === 'fail' &&
        evt.details?.error?.failureType !== 'subtestsFailed') {
      const error = evt.details?.error;
      const cause = error?.cause?.message;
      recordFailure(summary, {
        name: evt.name,
        file,
        error: (error?.message || 'suite failed') +
          (cause && cause !== error?.message ? `: ${cause}` : ''),
        // The hook's own stack where it is the cause, else the
        // suite error's: the cause is where the throw stands.
        stack: stackOf(error?.cause) ?? stackOf(error),
        durationMs,
      });
    }
    return;
  }
  // What stands here is a test event (header comment): the
  // suite events returned above, and a test event at the
  // Node floor carries no type to require.
  if (kind === 'fail' &&
      evt.details?.error?.failureType === 'subtestsFailed') {
    // A parent test's aggregate fail (header comment): its
    // subtests are counted as themselves, so the parent
    // restating them is not a further failure.
    return;
  }
  if (kind === 'fail' &&
      evt.details?.error?.failureType === 'cancelledByParent') {
    // The parent suite's failure restated for this subtest
    // (header comment): the suite fail above counts it once,
    // named by the parent, instead of once per cancelled
    // subtest beside it.
    return;
  }
  if (kind === 'pass') {
    summary.pass++;
    summary.cases.push({ name: evt.name, file, ok: true, durationMs });
  } else {
    recordFailure(summary, {
      name: evt.name,
      file,
      error: evt.details?.error?.message || String(evt.details?.error || 'unknown error'),
      stack: stackOf(evt.details?.error),
      durationMs,
    });
  }
}

/**
 * The tally closed: a file that ran no test is a failure of that
 * file, so a spec shrunk to a bare describe (or to nothing the
 * file-level event does not already name) cannot pass as an empty
 * green. A file already carrying a failure is not named twice.
 */
export function finishSummary(summary) {
  for (const [file, count] of Object.entries(summary.fileTests)) {
    if (count > 0) continue;
    if (summary.failures.some((failure) => failure.file === file)) continue;
    recordFailure(summary, {
      name: file,
      file,
      error: 'spec file ran no tests',
      durationMs: 0,
    });
  }
  return summary;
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
      const failure = c.stack
        ? `<failure message="${xmlEscape(c.error)}">${xmlEscape(c.stack)}</failure>`
        : `<failure message="${xmlEscape(c.error)}"/>`;
      return `    <testcase name="${xmlEscape(c.name)}" classname="${xmlEscape(c.file || '')}" time="${time}">\n      ${failure}\n    </testcase>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="yoroxy-e2e" tests="${total}" failures="${summary.fail}">\n${cases}\n</testsuite>\n`;
}
