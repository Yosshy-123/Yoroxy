/*
 * The run-all tally and its JUnit rendering
 * (test/support/run-report.mjs). Pure logic, so no browser:
 * the file stands under unit/ so the test:node gate runs it
 * on every Node line CI carries, not only in the full suite.
 *
 * TST-T3: a file that exits without completing its tests, or
 *         ran none, or a suite failing on its own, fails the
 *         tally; JUnit drops forbidden characters.
 * TST-T11: the skipped/todo/expectFailure tally holds on the
 *         events node:test itself emits for a real spec file,
 *         not only on synthetic events shaped by hand.
 * TST-T12: the runner wiring itself - run-all's exit, fail
 *         listener and empty-file finish, and test-node's
 *         refusal, glob set, usage and child flags - holds
 *         when both scripts run for real on a scratch tree.
 */
import { describe, it, run } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSync } from '../../support/harness.mjs';
import { createSummary, finishSummary, recordEvent, recordRunFailure, toJUnitXml } from '../../support/run-report.mjs';

describe('run report', () => {
  it('TST-T3: a file that exits without completing its tests, or ran none, or a suite failing on its own, fails the tally; JUnit drops forbidden characters', () => {
    // A flag that changes what the run executes or how it is
    // judged - filtering, a rerun replay, a snapshot rewrite,
    // a shuffled order, force-exit, isolation, a global setup
    // or reporter module, a preload, a loader, an inspector
    // flag, a user condition -
    // leaves no event the tally can count, so createSummary
    // refuses it by name in either source and in each spelling
    // node accepts: plain, underscore (--test_skip_pattern),
    // and a NODE_OPTIONS token quoted whole around a value
    // carrying a space. Another NODE_OPTIONS flag stands.
    const savedNodeOptions = process.env.NODE_OPTIONS;
    try {
      for (const value of [
        '--test-skip-pattern=x', '--test_skip_pattern=x',
        '--test_name_pattern=x', '--test_only', '--test_shard=1/2',
        '--test-force-exit', '--test_force_exit',
        '--test-rerun-failures=state.json',
        '--test_rerun_failures=state.json',
        '--test-update-snapshots', '--test_update_snapshots',
        '--test-randomize', '--test_randomize',
        '--test-random-seed=1', '--test_random_seed=1',
        '--test-global-setup=./setup.mjs',
        '--test_global_setup=./setup.mjs',
        '--test-reporter=./reporter.mjs',
        '--test_reporter=./reporter.mjs',
        '--test-isolation=none', '--test_isolation none',
        '--experimental-test-isolation=none',
        '--experimental_test_isolation none',
        '--import=./preload.mjs', '--require=./preload.cjs',
        '-r ./preload.cjs',
        '--loader=./loader.mjs', '--experimental-loader=./loader.mjs',
        '--inspect', '--inspect=0', '--inspect-brk', '--inspect_brk=0',
        '--inspect-wait', '--inspect_wait=0',
        '--conditions=browser', '--conditions browser', '-C browser',
        '"--test-skip-pattern=alpha beta"',
        "'--test_skip_pattern=alpha beta'",
        '--max-old-space-size=512 --test-only',
      ]) {
        process.env.NODE_OPTIONS = value;
        assert.throws(() => createSummary(), /would change what this run executes/,
          `NODE_OPTIONS=${value} refused`);
      }
      process.env.NODE_OPTIONS = '--max-old-space-size=512';
      assert.doesNotThrow(() => createSummary(),
        'an unrelated NODE_OPTIONS flag stands');
      // A reporter destination alone stands: the runner
      // itself refuses it for want of a reporter, and the
      // reporter it would pair with is refused above.
      process.env.NODE_OPTIONS = '--test-reporter-destination=out.txt';
      assert.doesNotThrow(() => createSummary(),
        'a reporter destination alone stands');
      // An inspector port or publish list alone activates no
      // inspector; only the activation flags above refuse.
      for (const value of ['--inspect-port=0',
        '--inspect-publish-uid=stderr']) {
        process.env.NODE_OPTIONS = value;
        assert.doesNotThrow(() => createSummary(),
          `NODE_OPTIONS=${value} stands`);
      }
      // The default isolation, which node:test itself puts in
      // every worker's arguments, stands in either spelling
      // and under either of its names.
      for (const value of ['--test-isolation=process',
        '--test_isolation process',
        '--experimental-test-isolation=process',
        '--experimental_test_isolation process']) {
        process.env.NODE_OPTIONS = value;
        assert.doesNotThrow(() => createSummary(),
          `NODE_OPTIONS=${value} stands`);
      }
    } finally {
      if (savedNodeOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = savedNodeOptions;
    }
    process.execArgv.push('--test_skip_pattern=x');
    try {
      assert.throws(() => createSummary(), /--test-skip-pattern would change/,
        'an underscore filtering flag in the runner arguments refused');
    } finally {
      process.execArgv.pop();
    }
    const summary = createSummary();
    const relative = (file) => file.replace('/repo/', '');
    // The file-level pass node:test reports for a worker that
    // process.exit(0)s (or runs no tests): not a passing test.
    recordEvent(summary, 'pass', {
      name: '/repo/test/specs/x.spec.mjs',
      file: '/repo/test/specs/x.spec.mjs',
      details: { type: 'test', duration_ms: 5 },
    }, relative);
    assert.equal(summary.pass, 0);
    assert.equal(summary.fail, 1);
    assert.match(summary.failures[0].error, /exited without completing its tests/);
    // A real pass and a real failure tally as themselves.
    recordEvent(summary, 'pass', {
      name: 'ok', file: '/repo/test/specs/x.spec.mjs',
      details: { type: 'test', duration_ms: 1 },
    }, relative);
    recordEvent(summary, 'fail', {
      name: 'bad\u0001name', file: '/repo/test/specs/x.spec.mjs',
      details: { type: 'test', duration_ms: 2, error: new Error('boom\u0000<&\uD800') },
    }, relative);
    assert.equal(summary.pass, 1);
    assert.equal(summary.fail, 2);
    const xml = toJUnitXml(summary);
    // eslint-disable-next-line no-control-regex -- matching them is the point
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    assert.ok(xml.includes('bad\uFFFDname'), 'control character replaced');
    assert.ok(xml.includes('boom\uFFFD&lt;&amp;\uFFFD'), 'error escaped, forbidden characters replaced');
    // A failure of the run itself tallies like a test
    // failure, so the reports carry it.
    recordRunFailure(summary, {
      name: 'run-all inactivity watchdog', file: 'test/run-all.mjs',
      error: 'no test event or reporter output for 240 seconds',
    });
    assert.equal(summary.fail, 3);
    assert.ok(toJUnitXml(summary).includes('inactivity watchdog'),
      'the run failure stands in the JUnit report');

    // A file that ran no test - a bare describe produces only the
    // suite event, a file with nothing produces no event the tally
    // counts - fails at finishSummary instead of passing as an
    // empty green; a file whose tests ran does not, and a file
    // already failing by its file-level event is not named twice.
    const empty = createSummary([
      'test/specs/describe-only.spec.mjs',
      'test/specs/nothing.spec.mjs',
      'test/specs/ran.spec.mjs',
      'test/specs/exited.spec.mjs',
    ]);
    recordEvent(empty, 'pass', {
      name: 'a suite with no tests',
      file: '/repo/test/specs/describe-only.spec.mjs',
      details: { type: 'suite', duration_ms: 1 },
    }, relative);
    recordEvent(empty, 'pass', {
      name: 'ok', file: '/repo/test/specs/ran.spec.mjs',
      details: { type: 'test', duration_ms: 1 },
    }, relative);
    recordEvent(empty, 'pass', {
      name: '/repo/test/specs/exited.spec.mjs',
      file: '/repo/test/specs/exited.spec.mjs',
      details: { type: 'test', duration_ms: 1 },
    }, relative);
    // A suite failing on its own - the shapes node:test
    // reports for a throwing or timing-out after()/before()
    // hook and for a suite timeout - is a failure, named by
    // the suite with the hook's error; the aggregate suite
    // fail ("1 subtest failed") restating a counted subtest,
    // and the cancelledByParent subtests a before hook or a
    // suite timeout also produces, are not counted beside it.
    const hookError = (message, cause) => {
      const error = new Error(message);
      error.failureType = 'hookFailed';
      error.cause = new Error(cause);
      return error;
    };
    const suites = createSummary(['test/specs/hooks.spec.mjs']);
    const suiteEvent = (name, error) => recordEvent(suites, 'fail', {
      name, file: '/repo/test/specs/hooks.spec.mjs',
      details: { type: 'suite', duration_ms: 1, error },
    }, relative);
    const testEvent = (kind, name, error) => recordEvent(suites, kind, {
      name, file: '/repo/test/specs/hooks.spec.mjs',
      details: { type: 'test', duration_ms: 1, error },
    }, relative);
    testEvent('pass', 'ok');
    suiteEvent('after-throws',
      hookError('failed running after hook', 'after boom'));
    // An after hook that times out carries no cause message.
    const timeoutHook = new Error('failed running after hook');
    timeoutHook.failureType = 'hookFailed';
    timeoutHook.cause = {};
    suiteEvent('after-times-out', timeoutHook);
    // A before hook: its subtests arrive cancelled, then the
    // suite fail; the tally counts the suite once.
    const cancelled = () => {
      const error = new Error(
        'test did not finish before its parent and was cancelled');
      error.failureType = 'cancelledByParent';
      return error;
    };
    testEvent('fail', 'never-1', cancelled());
    testEvent('fail', 'never-2', cancelled());
    suiteEvent('before-throws',
      hookError('failed running before hook', 'before boom'));
    // A suite timeout likewise: cancelled subtests, then the
    // suite's own fail.
    testEvent('fail', 'slow', cancelled());
    const suiteTimeout = new Error('test timed out after 60ms');
    suiteTimeout.failureType = 'testTimeoutFailure';
    suiteEvent('suite-times-out', suiteTimeout);
    // A plain subtest failure and its aggregate suite fail:
    // counted once, as the subtest. A nested parent test's
    // aggregate fail of the same form likewise restates its
    // counted subtest and is not a further failure.
    testEvent('fail', 'bad', new Error('test boom'));
    const aggregate = new Error('1 subtest failed');
    aggregate.failureType = 'subtestsFailed';
    suiteEvent('plain-fail', aggregate);
    testEvent('fail', 'parent', aggregate);
    finishSummary(suites);
    assert.equal(suites.pass, 1);
    assert.equal(suites.fail, 5,
      'four suite failures and the one subtest failure');
    assert.deepEqual(
      suites.failures.map((f) => [f.name, f.error]),
      [
        ['after-throws', 'failed running after hook: after boom'],
        ['after-times-out', 'failed running after hook'],
        ['before-throws', 'failed running before hook: before boom'],
        ['suite-times-out', 'test timed out after 60ms'],
        ['bad', 'test boom'],
      ]);

    // A skipped, todo, or expectFailure pass fails the tally
    // under its mark: node:test reports an expectFailure test
    // whose body fails as expected as a pass carrying
    // expectFailure on the event, however it was declared (a
    // variable options object, a concatenated key, a member
    // alias all land on the event the same way), so counting
    // it as a pass would let the failure pass green. The
    // suite form counts the same way. An expectFailure test
    // whose body passes is already a fail event and tallies
    // as that one failure, not a second marked one.
    const marked = createSummary(['test/specs/marked.spec.mjs']);
    const markedEvent = (kind, name, extra) => recordEvent(marked, kind, {
      name, file: '/repo/test/specs/marked.spec.mjs',
      details: { type: 'test', duration_ms: 1 },
      ...extra,
    }, relative);
    markedEvent('pass', 'skip-test', { skip: true });
    markedEvent('pass', 'todo-test', { todo: true });
    markedEvent('pass', 'ef-test', { expectFailure: true });
    recordEvent(marked, 'pass', {
      name: 'ef-suite', file: '/repo/test/specs/marked.spec.mjs',
      expectFailure: true,
      details: { type: 'suite', duration_ms: 1 },
    }, relative);
    markedEvent('fail', 'ef-unexpected-pass', {
      expectFailure: true,
      details: {
        type: 'test', duration_ms: 1,
        error: new Error('test was expected to fail but passed'),
      },
    });
    finishSummary(marked);
    assert.equal(marked.pass, 0);
    assert.equal(marked.fail, 5);
    assert.equal(marked.skipped, 1);
    assert.equal(marked.todo, 1);
    assert.equal(marked.expectFailure, 2);
    assert.deepEqual(
      marked.failures.map((f) => [f.name, f.error]),
      [
        ['skip-test',
          'skipped test: skipped, todo, and expectFailure tests fail the run'],
        ['todo-test',
          'todo test: skipped, todo, and expectFailure tests fail the run'],
        ['ef-test',
          'expectFailure test: skipped, todo, and expectFailure tests fail the run'],
        ['ef-suite',
          'expectFailure suite: skipped, todo, and expectFailure tests fail the run'],
        ['ef-unexpected-pass', 'test was expected to fail but passed'],
      ]);

    // At the Node 22.13.0 floor a test event carries no
    // details.type at all, while a suite event is marked
    // 'suite' there as on newer lines (measured at the
    // floor): the tally counts the typeless events as the
    // tests they are, aggregate and cancelledByParent
    // restatements included in their usual places, instead
    // of dropping every one and failing the file as having
    // run no tests. The real-event checks below bind this
    // on the line in use; these synthetic events hold it on
    // lines whose real events do carry the type.
    const floor = createSummary(['test/specs/floor.spec.mjs']);
    const floorEvent = (kind, name, extra) => recordEvent(floor, kind, {
      name, file: '/repo/test/specs/floor.spec.mjs',
      details: { duration_ms: 1 },
      ...extra,
    }, relative);
    floorEvent('pass', 'floor-ok');
    floorEvent('fail', 'floor-bad', {
      details: { duration_ms: 1, error: new Error('floor boom') },
    });
    floorEvent('pass', 'floor-skipped', { skip: true });
    const floorAggregate = new Error('1 subtest failed');
    floorAggregate.failureType = 'subtestsFailed';
    floorEvent('fail', 'floor-parent', {
      details: { duration_ms: 1, error: floorAggregate },
    });
    recordEvent(floor, 'pass', {
      name: 'floor-suite', file: '/repo/test/specs/floor.spec.mjs',
      details: { type: 'suite', duration_ms: 1 },
    }, relative);
    finishSummary(floor);
    assert.equal(floor.pass, 1);
    assert.equal(floor.fail, 2);
    assert.equal(floor.skipped, 1);
    assert.deepEqual(
      floor.failures.map((f) => [f.name, f.error]),
      [
        ['floor-bad', 'floor boom'],
        ['floor-skipped',
          'skipped test: skipped, todo, and expectFailure tests fail the run'],
      ]);

    finishSummary(empty);
    assert.equal(empty.pass, 1);
    assert.equal(empty.fail, 3);
    assert.deepEqual(
      empty.failures.map((f) => [f.file, f.error]),
      [
        ['test/specs/exited.spec.mjs',
          'spec file exited without completing its tests (process.exit, or no tests ran)'],
        ['test/specs/describe-only.spec.mjs', 'spec file ran no tests'],
        ['test/specs/nothing.spec.mjs', 'spec file ran no tests'],
      ]);
  });

  it('TST-T11: skipped, todo, and expectFailure marks fail the tally on real node:test events', async (t) => {
    // The marked tally above is fed synthetic events; if
    // node:test moved the marks off the event (or renamed
    // them), those would stay green while a real skipped or
    // expectFailure test passed the run. A temporary spec
    // file run through node:test's own run() binds the tally
    // to the event shape the runner actually emits: the
    // skipped suite's inner test emits no event of its own,
    // so the suite mark is the one counted for it.
    // expectFailure itself arrived after the Node 22 line
    // (v24.14.0, v25.5.0): on Node 22 the option is ignored,
    // so the ef-one body failure is an ordinary fail event
    // and the tally counts it as that, with no mark to bind.
    // The synthetic marked events above cover the mark's
    // counting on every line; here the expectation follows
    // the runner in use, exactly either way.
    const expectFailureSupported = typeof it.expectFailure === 'function';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yoroxy-run-report-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'marked.spec.mjs');
    fs.writeFileSync(file, [
      "import { describe, it } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "it('ok', () => {});",
      "it('skipped-one', { skip: true }, () => {});",
      "it('todo-one', { todo: true }, () => {});",
      "it('ef-one', { expectFailure: true }, () => { assert.fail('expected'); });",
      "describe('skipped-suite', { skip: true }, () => { it('inner', () => {}); });",
      '',
    ].join('\n'));
    const summary = createSummary(['marked.spec.mjs']);
    const relative = () => 'marked.spec.mjs';
    // run() refuses to run files recursively inside a test
    // file, which it tells by NODE_TEST_CONTEXT standing in
    // this worker's environment; the temporary spec is a
    // separate file whose events are the point, so the
    // marker is lifted for the inner run and put back.
    const savedContext = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    let events = 0;
    try {
      const stream = run({ files: [file], concurrency: 1 });
      stream.on('test:pass',
        (evt) => recordEvent(summary, 'pass', evt, relative));
      stream.on('test:fail',
        (evt) => recordEvent(summary, 'fail', evt, relative));
      for await (const chunk of stream) {
        if (chunk) events++;
      }
    } finally {
      if (savedContext === undefined) delete process.env.NODE_TEST_CONTEXT;
      else process.env.NODE_TEST_CONTEXT = savedContext;
    }
    assert.ok(events > 0, 'the temporary spec produced events');
    finishSummary(summary);
    assert.equal(summary.pass, 1);
    assert.equal(summary.fail, 4);
    assert.equal(summary.skipped, 2);
    assert.equal(summary.todo, 1);
    assert.equal(summary.expectFailure, expectFailureSupported ? 1 : 0);
    assert.deepEqual(
      summary.failures.map((f) => [f.name, f.error]),
      [
        ['skipped-one',
          'skipped test: skipped, todo, and expectFailure tests fail the run'],
        ['todo-one',
          'todo test: skipped, todo, and expectFailure tests fail the run'],
        ['ef-one', expectFailureSupported
          ? 'expectFailure test: skipped, todo, and expectFailure tests fail the run'
          : 'expected'],
        ['skipped-suite',
          'skipped suite: skipped, todo, and expectFailure tests fail the run'],
      ]);
  });

  it('TST-T12: run-all and test-node wiring fails a failing, empty, filtered or misused run on a scratch tree', (t) => {
    // The tally checks above call createSummary/recordEvent/
    // finishSummary directly; they cannot see the wiring that
    // connects them to a real run. Deleting run-all's fail
    // listener, its finishSummary call or its non-zero exit,
    // its worker timeout, or test-node's refusal, a glob, its
    // usage refusal or its child timeout, left every check
    // green while the gate itself passed a failing or empty
    // run. Both scripts
    // therefore run for real here, copied with the tally they
    // import into a scratch tree whose spec files are stated
    // below, so each weakening turns this test red on the
    // behaviour it breaks rather than on a spelling - the
    // worker timeout alone standing pinned by its spelling,
    // for the reason stated at the pin below.
    const repoRoot = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const scratch = fs.mkdtempSync(
      path.join(os.tmpdir(), 'yoroxy-runner-wiring-'));
    t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
    const put = (rel, text) => {
      const file = path.join(scratch, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    for (const rel of [
      'test/run-all.mjs', 'scripts/test-node.mjs',
      'test/support/run-report.mjs',
    ]) {
      put(rel, fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
    }
    const spec = (body) => [
      "import { describe, it } from 'node:test';",
      "import assert from 'node:assert/strict';",
      body,
      '',
    ].join('\n');
    // One passing file in each tree run-all walks.
    put('test/specs/pass-specs.spec.mjs',
      spec("it('scratch-specs-pass', () => {});"));
    // Run-all's worker timeout - the bound R-STR-04 refuses
    // a per-test timeout for overriding - stands pinned by
    // its spelling in the run() call, the one timeout the
    // file names: deleting or extending the bound turns
    // this test red on every Node line. The worker
    // arguments cannot carry the check: on Node 22 the
    // run() timeout does not stand in the worker's
    // execArgv as --test-timeout=120000 (measured in CI),
    // as it does on Node 24 and 26, and no version branch
    // stands here for that difference. The price is the
    // spelling itself: the same bound written as a
    // variable or as 120000 turns this test red though
    // the behaviour stands, and the pin proves the call
    // names the bound, not that Node applies it. The
    // value stands spelled in run-all, in test-node and
    // in the markers below; a deliberate change to the
    // bound updates all three, and any drift between
    // them fails here.
    const runAllSource = fs.readFileSync(
      path.join(repoRoot, 'test/run-all.mjs'), 'utf8');
    assert.match(runAllSource,
      /run\(\{[^}]*\btimeout: 120_000\b[^}]*\}\)/,
      'run-all names the stated worker timeout in its run() call');
    assert.equal(
      runAllSource.match(/\btimeout\s*:/g)?.length, 1,
      'run-all names no second timeout beside it');
    put('test/visual/pass-visual.spec.mjs',
      spec("it('scratch-visual-pass', () => {});"));
    put('test/a11y/pass-a11y.spec.mjs',
      spec("it('scratch-a11y-pass', () => {});"));
    // A pass beside the failure: with the fail listener gone
    // the file still ran a counted test, so finishSummary
    // cannot mask the missing failure as an empty file.
    put('test/specs/fail-mixed.spec.mjs', spec([
      "it('scratch-mixed-pass', () => {});",
      "it('scratch-mixed-fail', () => { assert.fail('scratch boom'); });",
    ].join('\n')));
    put('test/specs/empty-suite.spec.mjs',
      spec("describe('scratch-empty', () => {});"));
    // One marker in each directory test-node's globs name,
    // asserting the child flags it was spawned under: a
    // timeout weakened to none reaches the worker's own
    // arguments, where the marker reads it. Markers outside
    // the glob set (another directory, the specs top level)
    // must not run.
    const marker = (name) => spec(
      `it('${name}', () => {\n` +
      "  assert.ok(process.execArgv.includes('--test-timeout=120000'),\n" +
      "    'the child carries the stated test timeout');\n" +
      "  assert.ok(process.execArgv.includes('--test-concurrency=2'),\n" +
      "    'the child carries the stated test concurrency');\n" +
      '});');
    put('test/specs/server/marker-server.spec.mjs',
      marker('scratch-server-marker'));
    put('test/specs/static/marker-static.spec.mjs',
      marker('scratch-static-marker'));
    put('test/specs/unit/marker-unit.spec.mjs',
      marker('scratch-unit-marker'));
    put('test/specs/other/marker-other.spec.mjs',
      spec("it('scratch-other-marker', () => {});"));
    put('test/specs/marker-top.spec.mjs',
      spec("it('scratch-top-marker', () => {});"));

    // The child runs stand on their own: no run-altering flag
    // or test-context marker inherited from this worker (the
    // marker is what makes node:test refuse a nested run),
    // and no parallelism or port pin from the caller's run.
    const spawnScratch = (rel, args = [], overrides = {}) => {
      const env = { ...process.env };
      for (const name of [
        'NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'YOROXY_TEST_JOBS',
        'YOROXY_TEST_SERIAL_FILES', 'YOROXY_TEST_APP_PORT',
        'YOROXY_TEST_FIXTURE_PORT',
      ]) delete env[name];
      return runSync(process.execPath,
        [path.join(scratch, rel), ...args],
        { cwd: scratch, encoding: 'utf8', timeout: 60000,
          env: { ...env, ...overrides } });
    };
    const summary = () => JSON.parse(fs.readFileSync(
      path.join(scratch, 'test/reports/summary.json'), 'utf8'));
    const shown = (run) => `\n${run.stdout}\n${run.stderr}`;

    let run = spawnScratch('test/run-all.mjs',
      ['pass-specs', 'pass-visual', 'pass-a11y']);
    assert.equal(run.status, 0,
      `run-all exits 0 on the passing scratch files${shown(run)}`);
    assert.equal(summary().pass, 3, 'all three trees ran');
    assert.equal(summary().fail, 0);
    assert.ok(fs.readFileSync(
      path.join(scratch, 'test/reports/junit.xml'), 'utf8')
      .includes('scratch-visual-pass'), 'the JUnit report was written');

    // A filter or serial pin matching no spec file refuses
    // to start, even beside a filter that does match:
    // ignoring the unmatched one would silently run a
    // narrower set, or lose the serial placement, than the
    // one asked for.
    run = spawnScratch('test/run-all.mjs',
      ['pass-specs', 'no-such-spec-xyz']);
    assert.equal(run.status, 1,
      `run-all refuses an unmatched filter substring${shown(run)}`);
    assert.match(run.stderr,
      /Filter substring\(s\) match no spec file: "no-such-spec-xyz"/);

    run = spawnScratch('test/run-all.mjs', ['pass-specs'],
      { YOROXY_TEST_SERIAL_FILES: 'no-such-serial-xyz' });
    assert.equal(run.status, 1,
      `run-all refuses an unmatched serial pin${shown(run)}`);
    assert.match(run.stderr,
      /YOROXY_TEST_SERIAL_FILES substring\(s\) match no spec file: "no-such-serial-xyz"/);

    run = spawnScratch('test/run-all.mjs', ['fail-mixed']);
    assert.equal(run.status, 1,
      `run-all exits non-zero on a failing test${shown(run)}`);
    assert.equal(summary().pass, 1);
    assert.equal(summary().fail, 1, 'the failure was tallied');
    assert.deepEqual(
      summary().failures.map((f) => [f.name, f.error]),
      [['scratch-mixed-fail', 'scratch boom']]);

    run = spawnScratch('test/run-all.mjs', ['empty-suite']);
    assert.equal(run.status, 1,
      `run-all exits non-zero on a file that ran no tests${shown(run)}`);
    assert.equal(summary().fail, 1);
    assert.match(summary().failures[0].error, /ran no tests/);

    run = spawnScratch('scripts/test-node.mjs');
    assert.equal(run.status, 0,
      `test-node exits 0 on the passing markers${shown(run)}`);
    for (const name of [
      'scratch-server-marker', 'scratch-static-marker',
      'scratch-unit-marker',
    ]) {
      assert.ok(run.stdout.includes(name), `${name} ran`);
    }
    for (const name of ['scratch-other-marker', 'scratch-top-marker']) {
      assert.ok(!run.stdout.includes(name), `${name} did not run`);
    }

    const failing = put('test/specs/unit/fail-gate.spec.mjs',
      spec("it('scratch-gate-fail', () => { assert.fail('gate boom'); });"));
    try {
      run = spawnScratch('scripts/test-node.mjs');
      assert.notEqual(run.status, 0,
        `test-node exits non-zero on a failing test${shown(run)}`);
      assert.ok(run.stdout.includes('scratch-gate-fail'),
        'the failing test ran');
    } finally {
      fs.rmSync(failing, { force: true });
    }

    // Without the refusal in front of the gate, the skip
    // pattern reaches the child and no real test executes,
    // yet the child exits 0.
    run = spawnScratch('scripts/test-node.mjs', [],
      { NODE_OPTIONS: '--test-skip-pattern=.*' });
    assert.equal(run.status, 1,
      `test-node refuses a skip pattern${shown(run)}`);
    assert.match(run.stderr, /FAIL: --test-skip-pattern would change/);

    run = spawnScratch('scripts/test-node.mjs', ['extra']);
    assert.equal(run.status, 2,
      `test-node refuses an argument as a usage error${shown(run)}`);
    assert.match(run.stderr, /usage: node scripts\/test-node\.mjs/);
  });
});
