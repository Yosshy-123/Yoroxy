/*
 * TST-T2: the two browser launch helpers differ exactly in CSP handling.
 * TST-T4: harness child output is bounded to its tail, a server
 *         child dying after readiness is recorded and logged with
 *         its output while an exit stop() asked for is not,
 *         killAndWait escalates past an ignored SIGTERM and returns
 *         at once for a child already dead by signal, runSync
 *         separates a timeout kill from an ordinary failure exit,
 *         the readiness marker read is bounded to a prefix, and a
 *         browser close failure does not mask the body's error.
 * TST-T5: a screenshot name outside slug form is refused, so two
 *         names cannot share one baseline by slugifying alike,
 *         the visual allowances are the stated 1% of pixels
 *         at pixelmatch threshold 0.15, and a planted symlink
 *         at a baseline, diff or failure-artifact path (or its
 *         directory) is refused instead of written or read
 *         through, while a regular file there still stands.
 * TST-T6: the stability guards reject what they exist to catch -
 *         a state that changes inside the window, a first read that
 *         is not the expected value, a change after a late first
 *         success (the proof runs a full window from that success,
 *         not from the call), a pollUntil predicate that
 *         throws (at once, not at the timeout) or returns a
 *         thenable (an async predicate, always truthy), timing options
 *         that are not finite and positive or past the timer
 *         limit, a read that hangs past the deadline, a
 *         condition that never holds failing at the deadline
 *         itself rather than a multiple of it, and a value
 *         whose comparison or formatting throws; a read that
 *         throws an AssertionError is retried like any other.
 * TST-T7: the pageerror gate rejects an uncaught page error and
 *         the shell bundle's source load failure, and an
 *         allowPageErrors substring excuses only the errors it
 *         matches.
 * TST-T8: unknown options, contradictory or mistyped options,
 *         prototype-named values, and stray script arguments are
 *         refused instead of silently ignored or accepted
 *         through Object.prototype.
 * TST-T9: a second run-all in this checkout refuses at once
 *         while the first run's lock stands, naming the shared
 *         reports as the reason.
 * TST-T10: the comment scanner the static guards read code through
 *         blanks comments without eating code after a comment
 *         marker inside a string, template or regex literal, and
 *         reports literal spans at their source indices.
 * TST-T13: watchDirect records a direct connection in the forms
 *         its events reach - an HTTP request or a WebSocket,
 *         from the page, a dedicated worker or a pop-up opened
 *         after the watch stands, to the fixture port under a
 *         loopback spelling (127.0.0.1, localhost, a
 *         localhost subdomain, or an attempt under [::1] or
 *         0.0.0.0, which reaches no IPv4 listener but still
 *         fires the request event) - and records no proxied-form
 *         traffic on the app origin. A SharedWorker's socket
 *         stands on no page and is the stated residual
 *         (proxy-behaviour.mjs), not a form judged here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { fileURLToPath } from 'node:url';
import { scanSource, withoutComments } from '../support/repo-files.mjs';
import { browserEngineName, launchBrowser, launchBrowserStrictCsp, closeBrowser, withBrowser } from '../support/browser.mjs';
import { spawnServer, killAndWait, readBodyPrefix, runSync, watchForUnexpectedExit } from '../support/harness.mjs';
import { assertScreenshotMatches, MAX_DIFF_RATIO, PIXELMATCH_THRESHOLD } from '../support/visual.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';
import { dispatchPointer, guardPageErrors, openInternal, openShell, typeAddress, withShellTest } from '../support/shell.mjs';
import { SETTINGS_OVERRIDE_KEYS, withSettings } from '../support/settings.mjs';
import { wispAttempt } from '../support/wisp-client.mjs';
import { decide } from '../support/permission-dialog.mjs';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { watchDirect } from '../support/proxy-behaviour.mjs';
import { inEachMode } from '../support/tab-history.mjs';
import { assertCentered, assertSymmetricPadding } from '../support/assert-layout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('test support', () => {
  it('TST-T2: launchBrowser bypasses CSP by default, the strict helper enforces it', async () => {
    const csp = "default-src 'none'";
    const html = '<!doctype html><title>x</title><body>ok</body>';
    // page.evaluate() is exempt from the page's CSP (it comes from DevTools), so use a mechanism the page
    // owns: an inline <script> element, which a CSP without 'unsafe-inline' refuses.
    const viaScript = async (launch) => {
      return withBrowser(launch(), async (browser) => {
        const context = await browser.newContext();
        const pageErrors = guardPageErrors(context);
        const page = await context.newPage();
        await page.route('http://csp.test/', (route) =>
          route.fulfill({ status: 200, contentType: 'text/html', headers: { 'content-security-policy': csp }, body: html })
        );
        await page.goto('http://csp.test/');
        await page.evaluate(() => {
          const s = document.createElement('script');
          s.textContent = 'window.__ran = 1';
          document.body.appendChild(s);
        });
        const ran = await page.evaluate(() => window.__ran === 1);
        pageErrors.assertNoUnexpectedPageErrors();
        return ran;
      });
    };
    assert.equal(await viaScript(launchBrowser), true, 'default helper: CSP bypassed');
    assert.equal(await viaScript(launchBrowserStrictCsp), false, 'strict helper: CSP enforced');
  });

  it('TST-T4: harness output keeps only the tail; killAndWait escalates; runSync names a timeout kill', async () => {
    const spewer = spawnServer(process.execPath, [
      '-e', "process.stdout.write('a'.repeat(200000) + 'TAIL');",
    ], {});
    await new Promise((resolve) => spewer.once('close', resolve));
    assert.ok(spewer.getOutput().length <= 64 * 1024, 'output is bounded');
    assert.ok(spewer.getOutput().endsWith('TAIL'), 'the tail is kept');

    const stubborn = spawnServer(process.execPath, [
      '-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('ready');",
    ], {});
    await new Promise((resolve) => {
      stubborn.stdout.once('data', resolve);
    });
    await killAndWait(stubborn, 100);
    assert.equal(stubborn.signalCode, 'SIGKILL', 'an ignored SIGTERM escalates to SIGKILL');
    // Already dead by signal: returns instead of waiting for an
    // 'exit' event that already fired.
    await killAndWait(stubborn, 100);

    // A child that loaded parent-death.mjs exits when the stdin
    // pipe its parent holds reaches EOF - the parent-death signal
    // a SIGKILLed run leaves behind, where no teardown handler
    // runs. Closing the pipe here stands in for that death.
    const orphan = spawnServer(process.execPath, [
      '--import', path.resolve(here, '../support/parent-death.mjs'),
      '-e', "setInterval(() => {}, 1000); console.log('ready');",
    ], {});
    await new Promise((resolve) => {
      orphan.stdout.once('data', resolve);
    });
    const orphanExited = new Promise((resolve) => orphan.once('exit', resolve));
    orphan.stdin.end();
    const orphanCode = await Promise.race([
      orphanExited,
      new Promise((resolve) => setTimeout(() => resolve('still running'), 10000)),
    ]);
    assert.equal(orphanCode, 0, 'the child exits on stdin EOF instead of orphaning');

    // A server child dying after readiness is recorded with its
    // output (and logged), so stop() can fail the file with the
    // cause instead of the death surfacing only as a later
    // test's connection refused; an exit stop() asked for is not
    // recorded.
    {
      const dying = spawnServer(process.execPath, [
        '-e', "console.error('boom'); process.exit(3);",
      ], {});
      const logged = [];
      const originalError = console.error;
      console.error = (...args) => logged.push(args.join(' '));
      let record;
      try {
        record = watchForUnexpectedExit(dying, 'app server', () => false);
        await new Promise((resolve) => dying.once('close', resolve));
        // The exit listener runs before close; give it its turn.
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        console.error = originalError;
      }
      assert.equal(record.exit.code, 3, 'the unexpected exit is recorded');
      assert.ok(record.exit.output.includes('boom'), 'with the child output attached');
      assert.ok(logged.some((line) => line.includes('exited unexpectedly')),
        'and logged at once, not only at stop()');

      const stopping = spawnServer(process.execPath, [
        '-e', 'setInterval(() => {}, 1000);',
      ], {});
      const stopRecord = watchForUnexpectedExit(stopping, 'app server', () => true);
      await killAndWait(stopping, 100);
      assert.equal(stopRecord.exit, null, 'an exit stop() asked for is not unexpected');
    }

    // An ordinary failure exit returns its status; a child killed
    // by the timeout throws, naming the timeout, so the two cannot
    // be read as each other where a failure is the expected outcome.
    const failed = runSync(process.execPath, ['-e', 'process.exit(3)'], { encoding: 'utf8', timeout: 30000 });
    assert.equal(failed.status, 3, 'an ordinary failure exit returns');
    assert.throws(
      () => runSync(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { encoding: 'utf8', timeout: 100 }),
      /timed out after 100ms and was killed/,
      'a timeout kill is named as one'
    );

    // The readiness marker read takes a prefix, however much
    // body follows it: a foreign process on the port cannot
    // make the worker buffer its whole stream.
    const prefix = await readBodyPrefix(new Response('x'.repeat(1024 * 1024)), 1024);
    assert.equal(prefix.length, 1024, 'only the prefix is read');
    assert.equal(await readBodyPrefix(new Response('short')), 'short');

    // A browser close that throws does not mask the body's
    // error, and is itself the failure when there is none.
    const failingClose = { close: async () => { throw new Error('close failed'); } };
    await closeBrowser(failingClose, new Error('the real failure'));
    await assert.rejects(() => closeBrowser(failingClose), /close failed/);
    await closeBrowser({ close: async () => {} }, new Error('the real failure'));
    // withBrowser carries the body's result out and its error
    // past a failing close, falsy throws included.
    assert.equal(await withBrowser(
      Promise.resolve({ close: async () => {} }), async () => 'done'), 'done');
    await assert.rejects(
      () => withBrowser(Promise.resolve(failingClose), async () => 'done'),
      /close failed/);
    await assert.rejects(
      () => withBrowser(Promise.resolve(failingClose), async () => { throw null; }),
      (err) => err === null);
  });

  it('TST-T5: a screenshot name outside slug form is refused before any page work; the visual allowances are the stated ones; planted symlink artifacts are refused', async () => {
    // The allowances visual.mjs's header and the visual spec
    // state: 1% of pixels, at pixelmatch threshold 0.15.
    // Loosening either constant widens every screenshot
    // comparison, so the values are pinned, not just used.
    assert.equal(MAX_DIFF_RATIO, 0.01, 'the diff allowance is 1% of pixels');
    assert.equal(PIXELMATCH_THRESHOLD, 0.15, 'the pixelmatch threshold is 0.15');
    await assert.rejects(
      () => assertScreenshotMatches(null, 'New Tab'),
      /not in slug form/
    );
    await assert.rejects(
      () => assertScreenshotMatches(null, 'new--tab '),
      /not in slug form/
    );
    // A planted symlink at an artifact's final path, or at
    // its directory, is refused instead of written or read
    // through (visual.mjs / failure-artifacts.mjs headers).
    // Judged on a copied support tree in a scratch directory:
    // planting the links in this checkout's baselines would
    // race the visual spec's coverage check in a parallel
    // run, and the copied modules resolve their paths from
    // their own location the same way.
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'yoroxy-artifacts-'));
    try {
      const supportDir = path.join(root, 'test/support');
      const baselineDir = path.join(root, 'test/visual/baselines');
      const diffDir = path.join(root, 'test/reports/visual-diffs');
      const failuresDir = path.join(root, 'test/reports/failures');
      for (const dir of [supportDir, baselineDir, diffDir, failuresDir]) {
        fs.mkdirSync(dir, { recursive: true });
      }
      for (const file of ['visual.mjs', 'failure-artifacts.mjs']) {
        fs.copyFileSync(path.join(here, '../support', file),
          path.join(supportDir, file));
      }
      fs.symlinkSync(path.join(here, '../fonts'),
        path.join(root, 'test/fonts'), 'dir');
      fs.symlinkSync(path.resolve(here, '../../node_modules'),
        path.join(root, 'node_modules'), 'dir');
      const outside = path.join(root, 'outside.txt');
      fs.writeFileSync(outside, 'ORIGINAL');
      // The probe stands where a spec stands in the copied
      // tree, so its relative imports name the copied
      // support modules as a spec's name this checkout's.
      fs.mkdirSync(path.join(root, 'test/specs'));
      const probe = path.join(root, 'test/specs/probe.mjs');
      fs.writeFileSync(probe, `
import fs from 'node:fs';
const [scenario, name, shotFile] = process.argv.slice(2);
const frame = {
  addStyleTag: async () => {},
  evaluate: async () => [1, 1, 1, 1],
};
const page = {
  frames: () => [frame],
  mainFrame: () => frame,
  screenshot: async (opts) => {
    const buffer = shotFile
      ? fs.readFileSync(shotFile) : Buffer.from('SHOT');
    if (opts?.path) fs.writeFileSync(opts.path, buffer);
    return buffer;
  },
  evaluate: async () => null,
  url: () => 'about:blank',
  testLogs: ['a log line'],
};
try {
  if (scenario === 'visual') {
    const { assertScreenshotMatches } =
      await import('../support/visual.mjs');
    await assertScreenshotMatches(page, name);
  } else {
    const { withFailureArtifacts } =
      await import('../support/failure-artifacts.mjs');
    await withFailureArtifacts(name, page, async () => {
      throw new Error('boom');
    });
  }
  console.log('OK');
} catch (err) {
  console.log('REFUSED: ' + err.message);
}
`);
      const runProbe = (scenario, name, { update = false, shot } = {}) => {
        const env = { ...process.env };
        delete env.NODE_OPTIONS;
        if (update) env.YOROXY_UPDATE_BASELINES = '1';
        else delete env.YOROXY_UPDATE_BASELINES;
        const shotFile = path.join(root, 'shot.bin');
        fs.writeFileSync(shotFile, shot ?? 'SHOT');
        const args = [probe, scenario, name, shotFile];
        return runSync(process.execPath, args,
          { encoding: 'utf8', timeout: 60000, env });
      };
      const refused = (run, pattern, what) => {
        assert.match(run.stdout, pattern, `${what}: ${run.stdout}`);
        assert.equal(fs.readFileSync(outside, 'utf8'), 'ORIGINAL',
          `${what}: the link target stands unwritten`);
      };
      // Baseline recapture over a symlinked final file, and
      // over a symlinked baselines directory.
      fs.symlinkSync(outside, path.join(baselineDir, 'probe1.png'));
      refused(runProbe('visual', 'probe1', { update: true, shot: 'NEW' }),
        /REFUSED: test\/visual\/baselines\/probe1\.png is not a regular file/,
        'baseline file symlink');
      fs.rmSync(baselineDir, { recursive: true });
      const outsideDir = path.join(root, 'outside-dir');
      fs.mkdirSync(outsideDir);
      fs.writeFileSync(path.join(outsideDir, 'probe2.png'), 'ORIGINAL');
      fs.symlinkSync(outsideDir, baselineDir, 'dir');
      let run = runProbe('visual', 'probe2', { update: true, shot: 'NEW' });
      assert.match(run.stdout,
        /REFUSED: test\/visual\/baselines is not a real directory/,
        `baseline directory symlink: ${run.stdout}`);
      assert.equal(
        fs.readFileSync(path.join(outsideDir, 'probe2.png'), 'utf8'),
        'ORIGINAL', 'the linked directory stands unwritten');
      fs.unlinkSync(baselineDir);
      fs.mkdirSync(baselineDir);
      // A comparison reading its baseline through a symlink,
      // the actual image over a symlink where no baseline
      // stands, and the diff image over a symlink.
      const solid = (value) => {
        const png = new PNG({ width: 4, height: 4 });
        for (let i = 0; i < png.data.length; i += 4) {
          png.data.fill(value, i, i + 3);
          png.data[i + 3] = 255;
        }
        return PNG.sync.write(png);
      };
      fs.writeFileSync(outside, solid(0));
      fs.symlinkSync(outside, path.join(baselineDir, 'probe3.png'));
      run = runProbe('visual', 'probe3', { shot: solid(0) });
      assert.match(run.stdout, /probe3\.png is not a regular file/,
        `baseline read symlink: ${run.stdout}`);
      fs.writeFileSync(outside, 'ORIGINAL');
      fs.symlinkSync(outside, path.join(diffDir, 'probe4.actual.png'));
      refused(runProbe('visual', 'probe4', { shot: solid(0) }),
        /REFUSED: test\/reports\/visual-diffs\/probe4\.actual\.png is not a regular file/,
        'actual file symlink');
      fs.writeFileSync(path.join(baselineDir, 'probe5.png'), solid(0));
      fs.symlinkSync(outside, path.join(diffDir, 'probe5.diff.png'));
      refused(runProbe('visual', 'probe5', { shot: solid(255) }),
        /REFUSED: test\/reports\/visual-diffs\/probe5\.diff\.png is not a regular file/,
        'diff file symlink');
      // Each failure artifact over a symlink: the set is
      // refused before any of it is written, and the
      // original failure is the one rethrown.
      for (const file of ['screenshot.png', 'state.json', 'logs.txt']) {
        const name = `probe-${file}`;
        const dir = path.join(failuresDir, name.replace('.', '-'));
        fs.mkdirSync(dir);
        fs.symlinkSync(outside, path.join(dir, file));
        run = runProbe('failure', name);
        assert.match(run.stdout, /REFUSED: boom/,
          `${file} symlink: the original failure stands`);
        assert.match(run.stderr,
          new RegExp(`${file.replace('.', '\\.')} is not a regular file`),
          `${file} symlink refused: ${run.stderr}`);
        assert.equal(fs.readFileSync(outside, 'utf8'), 'ORIGINAL',
          `${file} symlink: the link target stands unwritten`);
        assert.deepEqual(fs.readdirSync(dir), [file],
          `${file} symlink: no artifact written beside it`);
      }
      // A regular file at the same paths stands: recapture
      // overwrites it and failure artifacts land as before.
      fs.writeFileSync(path.join(baselineDir, 'probe6.png'), 'OLD');
      run = runProbe('visual', 'probe6', { update: true, shot: 'NEW' });
      assert.match(run.stdout, /^OK$/m, `regular baseline: ${run.stdout}`);
      assert.equal(
        fs.readFileSync(path.join(baselineDir, 'probe6.png'), 'utf8'),
        'NEW', 'a regular baseline is overwritten');
      run = runProbe('failure', 'probe-regular');
      assert.match(run.stdout, /REFUSED: boom/,
        'regular failure artifacts: the original failure stands');
      const regularDir = path.join(failuresDir, 'probe-regular');
      assert.match(
        fs.readFileSync(path.join(regularDir, 'state.json'), 'utf8'),
        /"error": "boom"/, 'regular state.json written');
      assert.equal(
        fs.readFileSync(path.join(regularDir, 'screenshot.png'), 'utf8'),
        'SHOT', 'regular screenshot.png written');
      assert.equal(
        fs.readFileSync(path.join(regularDir, 'logs.txt'), 'utf8'),
        'a log line\n', 'regular logs.txt written');
    } finally {
      // The two directory links into this checkout come off
      // as links before the scratch tree is removed. Each
      // removal tolerates the link already being gone, so a
      // missing link cannot mask the failure that brought
      // the test here or keep the scratch tree from being
      // removed.
      fs.rmSync(path.join(root, 'test/fonts'), { force: true });
      fs.rmSync(path.join(root, 'node_modules'), { force: true });
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('TST-T6: assertStable rejects a change and an expected mismatch; pollUntil fails at once on a throwing predicate', async () => {
    // A value that changes inside the window, after agreeing reads.
    let reads = 0;
    await assert.rejects(
      () => assertStable(() => (++reads < 3 ? 'a' : 'b'), { windowMs: 1000, pollMs: 5 }),
      /changed from "a" to "b"/
    );
    // The first read is not the expected value.
    await assert.rejects(
      () => assertStable(() => 'y', { windowMs: 1000, pollMs: 5, expected: 'x' }),
      /got "y", expected "x"/
    );
    // Positive control: an unchanged value passes the whole window.
    assert.equal(
      await assertStable(() => 'x', { windowMs: 60, pollMs: 5, expected: 'x' }),
      'x'
    );
    // Reads that start succeeding late (a frame mid-navigation):
    // the proof is a full window from the first success, not
    // whatever is left of a window counted from the call, so the
    // check takes the failing stretch plus the whole window.
    const lateStarted = Date.now();
    assert.equal(
      await assertStable(
        () => {
          if (Date.now() - lateStarted < 150) throw new Error('frame navigating');
          return 'x';
        },
        { windowMs: 200, pollMs: 5 }
      ),
      'x'
    );
    assert.ok(
      Date.now() - lateStarted >= 330,
      'a late first success does not shorten the proof'
    );
    // And a change that lands after the call-counted window but
    // inside the window from the first success is still caught:
    // counted from the call, this check would already have passed
    // at 200ms, before the change at 300ms.
    const changeStarted = Date.now();
    await assert.rejects(
      () => assertStable(
        () => {
          const elapsed = Date.now() - changeStarted;
          if (elapsed < 150) throw new Error('frame navigating');
          return elapsed < 300 ? 'a' : 'b';
        },
        { windowMs: 200, pollMs: 5 }
      ),
      /changed from "a" to "b"/
    );
    // A throwing predicate is the check's own bug: it fails at
    // once, named as the predicate's failure, not after timeoutMs
    // as the condition not being met.
    const started = Date.now();
    await assert.rejects(
      () => pollUntil(() => 42, () => { throw new Error('bad predicate'); }, { timeoutMs: 30000, pollMs: 5 }),
      /the predicate threw for value 42: bad predicate/
    );
    assert.ok(Date.now() - started < 5000, 'a throwing predicate must not wait out the timeout');
    // An async predicate returns a thenable, which is truthy
    // whatever it resolves to: accepted, it would pass on the
    // first read. It is refused at once, like a throwing one.
    await assert.rejects(
      () => pollUntil(() => 42, async () => false,
        { timeoutMs: 30000, pollMs: 5 }),
      /the predicate returned a thenable for value 42/
    );
    // Timing options that cannot mean anything are refused up
    // front: a NaN timeout would make every deadline comparison
    // false and poll forever, a zero/NaN poll interval a busy
    // poll for the whole window.
    await assert.rejects(
      () => pollUntil(() => true, (v) => v, { timeoutMs: NaN }),
      /pollUntil timeoutMs must be a finite positive number/
    );
    await assert.rejects(
      () => pollUntil(() => true, (v) => v, { pollMs: 0 }),
      /pollUntil pollMs must be a finite positive number/
    );
    await assert.rejects(
      () => assertStable(() => 'x', { windowMs: 10, pollMs: Infinity }),
      /assertStable pollMs must be a finite positive number/
    );
    // A read that hangs does not hold the check past its
    // deadline: pollUntil fails at timeoutMs, and the abandoned
    // read's late rejection is swallowed, not unhandled.
    const hangStarted = Date.now();
    await assert.rejects(
      () => pollUntil(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 200)),
        () => true,
        { timeoutMs: 60, pollMs: 5 }
      ),
      /a read did not return within 60ms/
    );
    assert.ok(Date.now() - hangStarted < 1000, 'a hung read fails at the deadline, not when it settles');
    await new Promise((resolve) => setTimeout(resolve, 250));

    // A condition that never holds fails at timeoutMs itself,
    // not a multiple of it: the message names the timeout, and
    // the elapsed time is that timeout within a wide margin
    // (five times it above, so a loaded runner's timer delay
    // does not flake, while a deadline scaled by ten - which
    // the message alone would not show - fails).
    const timeoutStarted = Date.now();
    await assert.rejects(
      () => pollUntil(() => 42, () => false, { timeoutMs: 200, pollMs: 5 }),
      /still 42 after 200ms/
    );
    const timeoutElapsed = Date.now() - timeoutStarted;
    assert.ok(timeoutElapsed >= 180,
      `pollUntil does not fail before its deadline (${timeoutElapsed}ms)`);
    assert.ok(timeoutElapsed < 1000,
      `pollUntil fails at its deadline, not a multiple (${timeoutElapsed}ms)`);

    // A timing option past Node's timer limit is refused, not
    // clamped by setTimeout to a 1ms wait nobody named.
    await assert.rejects(
      () => pollUntil(() => true, (v) => v, { timeoutMs: 2 ** 31 }),
      /pollUntil timeoutMs must be a finite positive number no greater than 2147483647/
    );
    await assert.rejects(
      () => assertStable(() => 'x', { windowMs: 2 ** 31 }),
      /assertStable windowMs must be a finite positive number no greater than 2147483647/
    );

    // Values JSON cannot show still compare: a circular
    // structure and a BigInt pass when they agree, and a value
    // whose toJSON throws fails on the mismatch itself, with
    // the formatting of the failure not replacing it (or being
    // retried into a pass).
    const circular = {};
    circular.self = circular;
    const circularTwin = {};
    circularTwin.self = circularTwin;
    assert.equal(
      await assertStable(() => circular, { windowMs: 30, pollMs: 5, expected: circularTwin }),
      circular
    );
    assert.equal(
      await assertStable(() => 10n, { windowMs: 30, pollMs: 5, expected: 10n }),
      10n
    );
    await assert.rejects(
      () => assertStable(
        () => ({ toJSON() { throw new Error('no json'); } }),
        { windowMs: 30, pollMs: 5, expected: {} }
      ),
      /got \[object Object\], expected \{\}/
    );
    // A comparison that itself throws is the check's bug and
    // fails at once; it is not a successful read, so it cannot
    // pass as stable once the window elapses.
    const throwingGetter = {};
    Object.defineProperty(throwingGetter, 'x', {
      enumerable: true,
      get() { throw new Error('getter boom'); },
    });
    const getterStarted = Date.now();
    await assert.rejects(
      () => assertStable(() => throwingGetter, { windowMs: 30000, pollMs: 5, expected: { x: 1 } }),
      /comparing .* threw: getter boom/
    );
    assert.ok(Date.now() - getterStarted < 5000, 'a throwing comparison must not wait out the window');
    // A read that throws an AssertionError is a transient read
    // failure like any other, retried until it can read.
    let assertReads = 0;
    assert.equal(
      await assertStable(
        () => {
          if (++assertReads < 3) assert.fail('not ready yet');
          return 'x';
        },
        { windowMs: 30, pollMs: 5, expected: 'x' }
      ),
      'x'
    );
  });

  it('TST-T7: the pageerror gate rejects a thrown page error and a shell source load failure; only a matching substring is excused', () => {
    // The gate's contract with Playwright is two event sources:
    // context 'page', then each page's 'console' / 'pageerror'.
    const fakeContext = () => {
      const context = new EventEmitter();
      const openPage = () => {
        const page = new EventEmitter();
        context.emit('page', page);
        return page;
      };
      return { context, openPage };
    };

    const plain = fakeContext();
    const plainGate = guardPageErrors(plain.context);
    const page = plain.openPage();
    page.emit('console', { type: () => 'error', text: () => 'a console error is not a pageerror' });
    // Only the shell bundle's exact load-failure form fails
    // the gate: another [yoroxy] error, and that form as a
    // warning, do not.
    page.emit('console', { type: () => 'error', text: () => '[yoroxy] something else failed' });
    page.emit('console', { type: () => 'warning', text: () => '[yoroxy] assets/js/ui/tab-bar.js failed to load TypeError' });
    plainGate.assertNoUnexpectedPageErrors();
    page.emit('console', { type: () => 'error', text: () => '[yoroxy] assets/js/ui/tab-bar.js failed to load TypeError' });
    assert.throws(() => plainGate.assertNoUnexpectedPageErrors(),
      /\[yoroxy\] assets\/js\/ui\/tab-bar\.js failed to load/);
    page.emit('pageerror', new Error('boom'));
    assert.throws(() => plainGate.assertNoUnexpectedPageErrors(), /pageerror: boom/);

    const allowed = fakeContext();
    const allowedGate = guardPageErrors(allowed.context, ['expected boom']);
    const allowedPage = allowed.openPage();
    allowedPage.emit('pageerror', new Error('expected boom, provoked on purpose'));
    allowedGate.assertNoUnexpectedPageErrors();
    // A different error is not excused by the substring list.
    allowedPage.emit('pageerror', new Error('other boom'));
    assert.throws(() => allowedGate.assertNoUnexpectedPageErrors(), /pageerror: other boom/);

    // The substring is matched against the message alone: one that
    // only matches the "pageerror: " prefix excuses nothing.
    const prefix = fakeContext();
    const prefixGate = guardPageErrors(prefix.context, ['pageerror']);
    prefix.openPage().emit('pageerror', new Error('boom'));
    assert.throws(() => prefixGate.assertNoUnexpectedPageErrors(), /pageerror: boom/);

    // An empty substring would match every message, and a
    // non-string is a caller bug: both are refused when the gate
    // is built, not treated as an excuse for everything.
    assert.throws(() => guardPageErrors(fakeContext().context, ['']), /non-empty strings/);
    assert.throws(() => guardPageErrors(fakeContext().context, [42]), /non-empty strings/);
    assert.throws(() => guardPageErrors(fakeContext().context, [null]), /non-empty strings/);
  });

  it('TST-T8: unknown options, prototype-named values, and stray script arguments are refused', async () => {
    // Unknown options throw before any server or browser starts,
    // so these need neither.
    await assert.rejects(
      () => withShellTest({ bogusOption: true }, async () => {}),
      /unknown withShellTest option\(s\): bogusOption/
    );
    // Contradictory or mistyped options are refused the same
    // way, before any server or browser starts: overrides that
    // seeding would drop, a launcher path nothing would visit,
    // an explicit no-block the injected mode would override,
    // and an extraTabs that is not a count of tabs.
    for (const [opts, pattern] of [
      [{ seed: false, settingsOverrides: { theme: 'dark' } }, /settingsOverrides needs seeding/],
      [{ disableStorage: true, settingsOverrides: {} }, /settingsOverrides needs seeding/],
      [{ disableStorage: true, seed: true }, /cannot combine with seed: true/],
      [{ launcherPath: '/index.html' }, /launcherPath needs injected: true/],
      [{ injected: true, blockExternalNetwork: false }, /implies blockExternalNetwork/],
      [{ extraTabs: 1.5 }, /extraTabs must be a non-negative integer/],
      [{ extraTabs: -1 }, /extraTabs must be a non-negative integer/],
      [{ extraTabs: '2' }, /extraTabs must be a non-negative integer/],
      [{ seed: 'false' }, /seed must be a boolean/],
      [{ allowPageErrors: 'boom' }, /allowPageErrors must be a boolean or a list/],
    ]) {
      await assert.rejects(() => withShellTest(opts, async () => {}), pattern);
    }
    await assert.rejects(
      () => launchBrowser({ bogusOption: true }),
      /unknown launch option\(s\): bogusOption/
    );
    // A mistyped context option would be silently ignored by
    // Playwright, running at the default shape instead of the
    // one asked for (a viewprot typo at the default viewport):
    // refused in withShellTest before any server starts, and
    // in a direct newContext call the same way, as is a
    // non-object options value, which spreads to nothing.
    await assert.rejects(
      () => withShellTest(
        { contextOptions: { viewprot: { width: 500, height: 500 } } },
        async () => {}),
      /unknown browser\.newContext option\(s\): viewprot/
    );
    // bypassCSP and timezoneId stand in the launch helpers'
    // defaults, not among the caller options: naming either
    // would undo the strict helper's CSP enforcement or
    // unpin the time zone, so each is refused the same way.
    for (const key of ['bypassCSP', 'timezoneId']) {
      await assert.rejects(
        () => withShellTest(
          { contextOptions: { [key]: true } }, async () => {}),
        new RegExp(`unknown browser\\.newContext option\\(s\\): ${key}`),
        `contextOptions ${key} refused`);
    }
    await withBrowser(launchBrowser(), async (browser) => {
      await assert.rejects(
        async () => browser.newContext({ viewprot: { width: 500, height: 500 } }),
        /unknown browser\.newContext option\(s\): viewprot/
      );
      await assert.rejects(
        async () => browser.newContext('viewport'),
        /browser\.newContext options must be an object/
      );
      const context = await browser.newContext(
        { viewport: { width: 500, height: 500 } });
      const page = await context.newPage();
      assert.deepEqual(page.viewportSize(), { width: 500, height: 500 },
        'a known context option still applies');
      await context.close();
    });
    // The same refusal in the option bags whose defaults a typo
    // would silently restore: a mistyped wispAttempt host/path
    // would attempt the default upgrade, a mistyped pollUntil /
    // assertStable timing the default window, a mistyped
    // openShell viaDom the default wait. Each refuses before any
    // socket, timer, or page work, so these need none.
    assert.throws(
      () => wispAttempt(1, { bogusOption: true }),
      /unknown wispAttempt option\(s\): bogusOption/
    );
    await assert.rejects(
      () => pollUntil(() => true, (v) => v, { bogusOption: true }),
      /unknown pollUntil option\(s\): bogusOption/
    );
    await assert.rejects(
      () => assertStable(() => 'x', { windowMs: 10, bogusOption: true }),
      /unknown assertStable option\(s\): bogusOption/
    );
    await assert.rejects(
      () => openShell(null, 'http://127.0.0.1', '/container.html', { bogusOption: true }),
      /unknown openShell option\(s\): bogusOption/
    );
    await assert.rejects(
      () => typeAddress(null, 'x', { bogusOption: true }),
      /unknown typeAddress option\(s\): bogusOption/
    );
    // The same refusal in openInternal (a mistyped expectedText
    // would drop the body check silently) and dispatchPointer
    // (a mistyped pointerId/pointerType the default press).
    await assert.rejects(
      () => openInternal(null, 'yoroxy://settings', { bogusOption: true }),
      /unknown openInternal option\(s\): bogusOption/
    );
    await assert.rejects(
      () => dispatchPointer(null, '#back-btn', 'pointerdown', { bogusOption: true }),
      /unknown dispatchPointer option\(s\): bogusOption/
    );
    // A settings override naming a key the schema does not
    // know - at the top, or inside features/search - would be
    // seeded and dropped by the app's sanitize without a
    // word, and a non-object overrides (a settingsOverrides
    // function returning one) would seed defaults the same
    // way; each is refused where it lands, in withSettings.
    // The known keys are the schema's own, read from
    // schema.js, and the helper's sets stand exactly equal
    // to them: a setting added there without the helper
    // learning it fails here instead of at its first use,
    // and a key standing in the helper that the schema does
    // not know - seeded, then dropped by sanitize - fails
    // here the same way.
    const fakeContext = { addInitScript: async () => {} };
    const schema = fs.readFileSync(
      path.join(here, '../../public/assets/js/common/settings/schema.js'),
      'utf8');
    const defaultsBlock = schema.slice(
      schema.indexOf('function defaults()'),
      schema.indexOf('var SETTINGS_KEYS'));
    const schemaKeys = [...defaultsBlock.matchAll(/^ {6}(\w+):/gm)]
      .map((m) => m[1]);
    assert.ok(schemaKeys.length > 0, 'schema defaults keys read');
    assert.deepEqual([...SETTINGS_OVERRIDE_KEYS.settings].sort(),
      [...schemaKeys].sort(),
      'the helper settings keys are exactly the schema defaults keys');
    for (const key of schemaKeys) {
      const value = key === 'features' || key === 'search' ? {} : undefined;
      await assert.doesNotReject(
        () => withSettings(fakeContext, { [key]: value }),
        `withSettings accepts the schema key ${key}`);
    }
    const featureKeys = [...defaultsBlock
      .match(/features: \{([^}]+)\}/)[1].matchAll(/(\w+):/g)]
      .map((m) => m[1]);
    assert.deepEqual([...SETTINGS_OVERRIDE_KEYS.features].sort(),
      [...featureKeys].sort(),
      'the helper feature keys are exactly the schema defaults feature keys');
    for (const key of featureKeys) {
      await assert.doesNotReject(
        () => withSettings(fakeContext, { features: { [key]: true } }),
        `withSettings accepts the feature key ${key}`);
    }
    const searchKeys = [...defaultsBlock
      .match(/search: \{([^}]+)\}/)[1].matchAll(/(\w+):/g)]
      .map((m) => m[1]);
    assert.deepEqual([...SETTINGS_OVERRIDE_KEYS.search].sort(),
      [...searchKeys].sort(),
      'the helper search keys are exactly the schema defaults search keys');
    await assert.doesNotReject(
      () => withSettings(fakeContext, {
        search: { defaultEngineId: 'ddg', customEngines: [] },
      }),
      'withSettings accepts the search keys');
    for (const [overrides, pattern] of [
      [{ bogusSetting: true }, /unknown withSettings overrides key\(s\): bogusSetting/],
      [{ features: { bogusFeature: true } }, /unknown withSettings features key\(s\): bogusFeature/],
      [{ search: { bogusSearch: true } }, /unknown withSettings search key\(s\): bogusSearch/],
      [{ features: true }, /withSettings features must be an object/],
      [{ search: 'ddg' }, /withSettings search must be an object/],
      [undefined, /withSettings overrides must be an object/],
      [null, /withSettings overrides must be an object/],
      [[], /withSettings overrides must be an object/],
      ['theme', /withSettings overrides must be an object/],
    ]) {
      await assert.rejects(
        () => withSettings(fakeContext, overrides), pattern,
        `withSettings refuses ${JSON.stringify(overrides)}`);
    }
    // Chromium launch args on Firefox would be silently dropped;
    // a non-empty list is refused before any browser starts.
    const savedEngine = process.env.YOROXY_TEST_BROWSER;
    process.env.YOROXY_TEST_BROWSER = 'firefox';
    try {
      await assert.rejects(
        () => launchBrowser({ args: ['--use-fake-device-for-media-stream'] }),
        /launch args are Chromium-only/
      );
    } finally {
      if (savedEngine === undefined) delete process.env.YOROXY_TEST_BROWSER;
      else process.env.YOROXY_TEST_BROWSER = savedEngine;
    }

    // Values inherited from Object.prototype are not known values:
    // 'constructor' is neither a browser engine nor a permission
    // choice, and both refusals name it instead of accepting it
    // and failing later on a missing method or selector.
    const savedBrowser = process.env.YOROXY_TEST_BROWSER;
    process.env.YOROXY_TEST_BROWSER = 'constructor';
    try {
      assert.throws(() => browserEngineName(), /must be "chromium" or "firefox", got "constructor"/);
    } finally {
      if (savedBrowser === undefined) delete process.env.YOROXY_TEST_BROWSER;
      else process.env.YOROXY_TEST_BROWSER = savedBrowser;
    }
    await assert.rejects(() => decide(null, 'constructor'), /unknown permission choice "constructor"/);

    // A mode list that does not name both runs would run the
    // scenario in fewer shapes than the test claims - an empty
    // one in none at all, and pass - and an injected in opts
    // would override every mode's own.
    for (const modes of [
      [],
      [{ injected: false, failureArtifact: 'x-only-container' }],
      [{ injected: false, failureArtifact: 'x-container-a' },
        { injected: false, failureArtifact: 'x-again' }],
    ]) {
      await assert.rejects(
        () => inEachMode(modes, async () => {}),
        /inEachMode modes must name both runs/);
    }
    await assert.rejects(
      () => inEachMode([
        { injected: false, failureArtifact: 'x-container-b' },
        { injected: true, failureArtifact: 'x-injected' },
      ], async () => {}, { injected: true }),
      /inEachMode opts must not carry injected/);
    // A layout tolerance that is not finite and non-negative
    // passes (Infinity) or fails (NaN, negative) every
    // geometry for the wrong reason.
    for (const tolerance of [Infinity, NaN, -1, '0.5']) {
      await assert.rejects(
        () => assertCentered(null, null, 'y', tolerance),
        /tolerance must be a finite non-negative number/);
      await assert.rejects(
        () => assertSymmetricPadding(null, null, 'x', tolerance),
        /tolerance must be a finite non-negative number/);
    }

    // A script refuses an argument it does not define as a usage
    // error (exit 2) instead of ignoring it and running anyway
    // (verify-vendor defines only --update). The
    // harness-spawned server entries (start-app, the fixture
    // server) are in the list with the operator-invoked scripts:
    // they define no arguments either, so a stray one is the same
    // usage error rather than a server starting anyway.
    const repoRoot = path.resolve(here, '../..');
    for (const script of [
      'scripts/build-assets.mjs',
      'scripts/start-local.mjs',
      'scripts/verify-vendor.mjs',
      'test/support/start-app.mjs',
      'test/fixtures/target-site/server.mjs',
    ]) {
      const run = runSync(process.execPath, [path.join(repoRoot, script), '--bogus'], {
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(run.status, 2, `${script} with an argument is a usage error`);
      assert.match(run.stderr, /usage:/, `${script} prints its usage`);
    }
  });

  it('TST-T9: a second run-all refuses while the lock stands', () => {
    // Under run-all the parent run already holds the lock; run
    // standalone, this test stands in for it with its own pid.
    // Either way the child must refuse before it touches the
    // shared reports: the filter matches no spec file, so a
    // child that got past the lock would fail on the filter
    // instead, and the message tells the two apart.
    const lockPath = path.resolve(here, '../reports/.run-all.lock');
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    let ours = false;
    for (;;) {
      try {
        fs.writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx' });
        ours = true;
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      // A lock naming a dead pid is a killed run's leftover, which
      // run-all itself drops; drop it here the same way and stand
      // in. A lock naming a live pid (the parent run) stands.
      const holder = fs.readFileSync(lockPath, 'utf8').trim();
      const pid = /^\d+$/.test(holder) ? Number(holder) : NaN;
      let alive = Number.isInteger(pid) && pid > 0 && pid !== process.pid;
      if (alive) {
        try {
          process.kill(pid, 0);
        } catch (err) {
          alive = err.code !== 'ESRCH';
        }
      }
      if (alive || !Number.isInteger(pid) || pid <= 0) break;
      fs.rmSync(lockPath, { force: true });
    }
    try {
      const run = runSync(
        process.execPath,
        [path.resolve(here, '../run-all.mjs'), 'no-spec-file-has-this-name'],
        { encoding: 'utf8', timeout: 60000 }
      );
      assert.equal(run.status, 1, 'the second run refuses');
      assert.match(run.stderr, /already running in this checkout/, 'the refusal names the running run');
      assert.match(run.stderr, /share test\/reports\//, 'the refusal names the shared reports');
      assert.doesNotMatch(run.stderr, /No spec files matched/, 'the lock is judged before the filter');
    } finally {
      if (ours) fs.rmSync(lockPath, { force: true });
    }
  });

  it('TST-T10: the comment scanner blanks comments, not code after literal markers', () => {
    const cases = [
      ['const s = "/*"; evil(); // note\nok();',
        'const s = "/*"; evil();        \nok();'],
      ["const s = '//x'; evil();", "const s = '//x'; evil();"],
      [String.raw`const r = /\/\*x/; evil(); /* note */ ok();`,
        String.raw`const r = /\/\*x/; evil();            ok();`],
      ['const t = `a /* b ${x} // c`; evil();',
        'const t = `a /* b ${x} // c`; evil();'],
      ['let a = b / c; /* note */ evil();',
        'let a = b / c;            evil();'],
      ['/* "quoted" */ evil();', '               evil();'],
      ['const u = "https://example.com"; evil();',
        'const u = "https://example.com"; evil();'],
      // An unquoted CSS url is not a line comment, in the
      // protocol-relative form or with a scheme: the declaration
      // after it on the line stands.
      ['a{background:url(//evil.example/x.png);color:red}',
        'a{background:url(//evil.example/x.png);color:red}'],
      ['a{background:url(https://evil.example/x.png);color:red}',
        'a{background:url(https://evil.example/x.png);color:red}'],
    ];
    for (const [source, expected] of cases) {
      assert.equal(withoutComments(source), expected, source);
      assert.equal(withoutComments(source).length, source.length,
        'indices are preserved: ' + source);
    }
    const { literals } = scanSource('a("foo(\'X\')"); foo(\'Y\', []);');
    assert.equal(literals.length, 2, 'string literals are spanned');
    assert.ok(literals.some(([from, to]) =>
      'a("foo(\'X\')"); foo(\'Y\', []);'.slice(from, to) ===
        '"foo(\'X\')"'),
      'the quoted call stands inside a literal span');
    // A division is not a regex literal: after ++ / --, and after
    // a keyword spelled as a property name, the slashes divide, so
    // no literal span covers the code between them (a guard
    // excluding literal spans would otherwise pass it unseen).
    for (const source of [
      'x++ / 2; evil(); a / b',
      'x-- / 2; evil(); a / b',
      'obj.throw / 2; evil(); a / b',
      'obj.default / 2; evil(); a / b',
      'obj.extends / 2; evil(); a / b',
    ]) {
      assert.deepEqual(scanSource(source).literals, [], source);
    }
    // A regex after throw or of is a literal, quote inside it
    // included, so the code after it is not read as a string;
    // the same holds in the export-default and extends
    // positions, where a division reading swallows the code
    // after the quote the same way.
    for (const [source, span] of [
      ['throw /a"b/; evil();', '/a"b/'],
      ['for (const x of /a"b/.source) {}', '/a"b/'],
      ['export default /a"b/; evil();', '/a"b/'],
      ['class A extends /a"b/ {} evil();', '/a"b/'],
    ]) {
      assert.deepEqual(
        scanSource(source).literals.map(([from, to]) =>
          source.slice(from, to)),
        [span], source);
    }
  });

  it('TST-T13: watchDirect records direct HTTP, WebSocket, worker and pop-up connections to the loopback spellings, and no proxied-form traffic', async () => {
    const listen = (server) => new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () =>
        resolve(`http://127.0.0.1:${server.address().port}`));
    });
    const fixture = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>fixture</title>ok');
    });
    const sockets = new WebSocketServer({ server: fixture });
    const app = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>app</title>ok');
    });
    const fixtureBase = await listen(fixture);
    const appBase = await listen(app);
    const otherBase = fixtureBase.replace('127.0.0.1', 'localhost');
    const subBase = fixtureBase.replace('127.0.0.1', 'x.localhost');
    const zeroBase = fixtureBase.replace('127.0.0.1', '0.0.0.0');
    const v6Base = fixtureBase.replace('127.0.0.1', '[::1]');
    // Loopback and unspecified spellings that reach no
    // listener here but still fire a request event: recorded
    // as direct the same way (proxy-behaviour.mjs).
    const loopback2Base = fixtureBase.replace('127.0.0.1', '127.0.0.2');
    const mappedBase = fixtureBase.replace('127.0.0.1', '[::ffff:127.0.0.1]');
    const siitBase = fixtureBase.replace('127.0.0.1', '[::ffff:0:127.0.0.1]');
    const v6ZeroBase = fixtureBase.replace('127.0.0.1', '[::]');
    try {
      await withBrowser(launchBrowser(), async (browser) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(appBase + '/');
        const direct = watchDirect(page, fixtureBase);
        await page.evaluate(async ({ fixture, other, sub, zero, v6,
          loopback2, mapped, siit, v6Zero, app }) => {
          // Proxied-form traffic stands on the app origin, the
          // fixture address riding in its query: not direct.
          await fetch(app + '/sj/x?next=' +
            encodeURIComponent(fixture + '/p')).catch(() => {});
          await fetch(fixture + '/direct-http-127').catch(() => {});
          await fetch(other + '/direct-http-localhost')
            .catch(() => {});
          await fetch(sub + '/direct-http-sub-localhost')
            .catch(() => {});
          await fetch(zero + '/direct-http-zero').catch(() => {});
          await fetch(v6 + '/direct-http-v6').catch(() => {});
          await fetch(loopback2 + '/direct-http-127-2')
            .catch(() => {});
          await fetch(mapped + '/direct-http-mapped')
            .catch(() => {});
          await fetch(siit + '/direct-http-siit').catch(() => {});
          await fetch(v6Zero + '/direct-http-v6-zero')
            .catch(() => {});
          const socket = (url) => new Promise((resolve) => {
            const ws = new WebSocket(url);
            ws.onopen = () => { ws.close(); resolve('open'); };
            ws.onerror = () => resolve('error');
            setTimeout(() => resolve('timeout'), 5000);
          });
          await socket(fixture.replace('http', 'ws') +
            '/direct-ws-127');
          await socket(other.replace('http', 'ws') +
            '/direct-ws-localhost');
          await socket(sub.replace('http', 'ws') +
            '/direct-ws-sub-localhost');
          await new Promise((resolve) => {
            const code = 'const ws = new WebSocket(' +
              JSON.stringify(fixture.replace('http', 'ws') +
                '/direct-ws-worker') +
              '); ws.onopen = () => postMessage("open");' +
              ' ws.onerror = () => postMessage("error");' +
              ' setTimeout(() => postMessage("timeout"), 5000);';
            const worker = new Worker(URL.createObjectURL(
              new Blob([code], { type: 'text/javascript' })));
            worker.onmessage = () => resolve();
            worker.onerror = () => resolve();
            setTimeout(resolve, 8000);
          });
          const button = document.createElement('button');
          button.id = 'open-popup';
          button.textContent = 'open';
          button.onclick = () => window.open(other + '/direct-popup');
          document.body.appendChild(button);
        }, { fixture: fixtureBase, other: otherBase, sub: subBase,
          zero: zeroBase, v6: v6Base, loopback2: loopback2Base,
          mapped: mappedBase, siit: siitBase, v6Zero: v6ZeroBase,
          app: appBase });
        const popupPromise = context.waitForEvent('page');
        await page.click('#open-popup');
        const popup = await popupPromise;
        await popup.waitForLoadState('load');
        await popup.evaluate((url) => new Promise((resolve) => {
          const ws = new WebSocket(url);
          ws.onopen = () => { ws.close(); resolve('open'); };
          ws.onerror = () => resolve('error');
          setTimeout(() => resolve('timeout'), 5000);
        }), otherBase.replace('http', 'ws') + '/direct-ws-popup');
        const expected = [
          fixtureBase + '/direct-http-127',
          otherBase + '/direct-http-localhost',
          subBase + '/direct-http-sub-localhost',
          zeroBase + '/direct-http-zero',
          v6Base + '/direct-http-v6',
          loopback2Base + '/direct-http-127-2',
          // The request URL carries the normalized spelling.
          fixtureBase.replace('127.0.0.1', '[::ffff:7f00:1]') +
            '/direct-http-mapped',
          fixtureBase.replace('127.0.0.1', '[::ffff:0:7f00:1]') +
            '/direct-http-siit',
          v6ZeroBase + '/direct-http-v6-zero',
          fixtureBase.replace('http', 'ws') + '/direct-ws-127',
          otherBase.replace('http', 'ws') + '/direct-ws-localhost',
          subBase.replace('http', 'ws') +
            '/direct-ws-sub-localhost',
          fixtureBase.replace('http', 'ws') + '/direct-ws-worker',
          otherBase + '/direct-popup',
          otherBase.replace('http', 'ws') + '/direct-ws-popup',
        ].sort();
        await pollUntil(() => [...direct].sort(),
          (seen) => JSON.stringify(seen) === JSON.stringify(expected),
          { timeoutMs: 10000,
            message: 'every direct connection is recorded, and ' +
              'the proxied-form fetch is not: ' +
              JSON.stringify(direct) });
      });
    } finally {
      sockets.close();
      fixture.closeAllConnections();
      app.closeAllConnections();
      await Promise.all([
        new Promise((resolve) => fixture.close(resolve)),
        new Promise((resolve) => app.close(resolve)),
      ]);
    }
  });

});
