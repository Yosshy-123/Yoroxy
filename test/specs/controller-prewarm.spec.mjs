/*
 * Controller prewarm and host recovery.
 *
 * PW-T1  With no web navigation at all, the controller host document is
 *        built in idle time shortly after the shell appears.
 * PW-T2  A hidden shell defers the prewarm until it is shown.
 * PW-T3  A data-saver connection (navigator.connection.saveData) skips
 *        the prewarm; the first navigation still builds the host.
 * PW-T4  When the libcurl wasm cannot be fetched, the navigation fails
 *        to the error page and the poisoned host is discarded; once the
 *        wasm is reachable again, the next navigation builds a fresh
 *        host and succeeds.
 * PW-T5  A wasm fetch that never answers times out instead of hanging the
 *        navigation; the next navigation recovers with a fresh host.
 *
 * The idle callback is captured instead of run (an init script replaces
 * requestIdleCallback), so each test decides when "idle time" happens
 * and can assert the host does not exist before it. document.hidden is
 * likewise driven through a flag the init script installs; the page
 * itself stays visible, so rendering and polling keep working.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import { tabsInfo, typeAddress, loadFixturePath, withShellTest } from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';

/* Init script: capture the idle callback, drive document.hidden, and
 * optionally report a data-saver connection. Runs in every frame; only
 * the container reads these. */
function prewarmControls({ saveData = false } = {}) {
  return async (context) => {
    await context.addInitScript((withSaveData) => {
      window.__prewarmIdle = null;
      window.requestIdleCallback = (cb) => {
        window.__prewarmIdle = cb;
        return 1;
      };
      window.cancelIdleCallback = () => {};
      window.__forceHidden = false;
      Object.defineProperty(document, 'hidden', { get: () => window.__forceHidden });
      Object.defineProperty(document, 'visibilityState', {
        get: () => (window.__forceHidden ? 'hidden' : 'visible'),
      });
      if (withSaveData) {
        Object.defineProperty(navigator, 'connection', {
          value: { saveData: true },
          configurable: true,
        });
      }
    }, saveData);
  };
}

function hostCount(page) {
  return page.evaluate(
    () => document.querySelectorAll('iframe[src$="/internal/controller-host.html"]').length
  );
}

async function waitForIdleCapture(page) {
  await page.waitForFunction(() => typeof window.__prewarmIdle === 'function', null, { timeout: 15000 });
}

async function runIdle(page) {
  await page.evaluate(() => {
    const cb = window.__prewarmIdle;
    window.__prewarmIdle = null;
    cb({ didTimeout: false, timeRemaining: () => 50 });
  });
}

async function waitForHost(page) {
  await page.waitForFunction(
    () => {
      const frame = document.querySelector('iframe[src$="/internal/controller-host.html"]');
      return Boolean(frame && frame.contentWindow && frame.contentWindow.__yoroxyControllerHost);
    },
    null,
    { timeout: 15000 }
  );
}

describe('controller prewarm', () => {
  it('PW-T1: the controller host is built in idle time, with no web navigation', async () => {
    covers('PW-T1', ['CONTROLLER-PREWARM']);
    await withShellTest({ beforeShell: prewarmControls() }, async (page) => {
      await withFailureArtifacts('PW-T1', page, async () => {
        await waitForIdleCapture(page);
        // The delay has passed and the idle callback is queued, but
        // nothing has run it yet: no host exists.
        await assertStable(() => hostCount(page), {
          windowMs: 400,
          expected: 0,
          message: 'no controller host before idle time',
        });
        await runIdle(page);
        await waitForHost(page);
        assert.equal(await hostCount(page), 1, 'exactly one controller host');
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, 1, 'prewarm opened no tab');
        assert.equal(tabs[0].kind, 'internal', 'prewarm navigated nowhere');
      });
    });
  });

  it('PW-T2: a hidden shell defers the prewarm until it is shown', async () => {
    covers('PW-T2', ['CONTROLLER-PREWARM']);
    await withShellTest({ beforeShell: prewarmControls() }, async (page) => {
      await withFailureArtifacts('PW-T2', page, async () => {
        await waitForIdleCapture(page);
        await page.evaluate(() => { window.__forceHidden = true; });
        await runIdle(page);
        await assertStable(() => hostCount(page), {
          windowMs: 800,
          expected: 0,
          message: 'no controller host while the shell is hidden',
        });
        await page.evaluate(() => {
          window.__forceHidden = false;
          document.dispatchEvent(new Event('visibilitychange'));
        });
        // Showing the shell reschedules: a fresh idle callback is
        // captured after the delay, and running it builds the host.
        await waitForIdleCapture(page);
        await runIdle(page);
        await waitForHost(page);
        assert.equal(await hostCount(page), 1);
      });
    });
  });

  it('PW-T3: saveData skips the prewarm; the first navigation builds the host on demand', async () => {
    covers('PW-T3', ['CONTROLLER-PREWARM']);
    await withShellTest({ beforeShell: prewarmControls({ saveData: true }) }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PW-T3', page, async () => {
        // Well past the prewarm delay: either no idle callback was
        // scheduled at all, or running it must not build the host.
        await assertStable(
          async () => {
            const captured = await page.evaluate(() => typeof window.__prewarmIdle === 'function');
            if (captured) await runIdle(page);
            return hostCount(page);
          },
          {
            windowMs: 2500,
            expected: 0,
            message: 'no controller host is prewarmed on a data-saver connection',
          }
        );
        await loadFixturePath(page, fixtureBase, '/');
        await waitForHost(page);
        assert.equal(await hostCount(page), 1, 'the navigation built the host');
      });
    });
  });

  it('PW-T4: a failed libcurl wasm fetch fails the navigation, and the next one recovers with a fresh host', async () => {
    covers('PW-T4', ['CONTROLLER-HOST-RECOVERY']);
    let wasmRequests = 0;
    await withShellTest(
      {
        allowPageErrors: ['Aborted(RuntimeError: Aborted(both async and sync fetching of the wasm failed))'],
        beforeShell: async (context) => {
          await context.route('**/scramjet/libcurl.wasm*', async (route) => {
            wasmRequests++;
            await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not here' });
          });
        },
      },
      async (page, { context, fixtureBase }) => {
        await withFailureArtifacts('PW-T4', page, async () => {
          // The prewarm hits the missing wasm first and fails silently.
          await pollUntil(() => wasmRequests, (n) => n >= 1, {
            timeoutMs: 15000,
            message: 'the prewarm attempted the libcurl wasm fetch',
          });
          const afterPrewarm = wasmRequests;

          // A navigation retries with a fresh host, fails the same
          // way, and lands on the error page instead of hanging.
          await typeAddress(page, fixtureBase + '/');
          await page.waitForFunction(
            () => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && !tab.loading && tab.url.startsWith('yoroxy://error');
            },
            null,
            { timeout: 30000 }
          );
          assert.ok(wasmRequests > afterPrewarm, 'the navigation retried the wasm fetch on a fresh host');

          // With the wasm reachable again, the next navigation builds
          // another fresh host and the page loads.
          await context.unroute('**/scramjet/libcurl.wasm*');
          await loadFixturePath(page, fixtureBase, '/');
          const tabs = await tabsInfo(page);
          assert.equal(tabs[0].kind, 'web');
          assert.equal(tabs[0].title, 'Target Home');
          await waitForHost(page);
          assert.equal(await hostCount(page), 1, 'one live host after recovery');
        });
      }
    );
  });

  it('PW-T5: a wasm fetch that never answers fails the navigation instead of hanging it', async () => {
    covers('PW-T5', ['CONTROLLER-HOST-RECOVERY']);
    let releaseHang;
    const hang = new Promise((resolve) => { releaseHang = resolve; });
    let hanging = true;
    await withShellTest(
      {
        beforeShell: async (context) => {
          await context.route('**/scramjet/*.wasm*', async (route) => {
            if (hanging) await hang;
            // The fetch may already have been aborted by its timeout.
            await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not here' }).catch(() => {});
          });
        },
      },
      async (page, { context, fixtureBase }) => {
        await withFailureArtifacts('PW-T5', page, async () => {
          // The prewarm's wasm fetch hangs; navigating must still reach
          // the error page within a bounded time, not wait forever.
          await typeAddress(page, fixtureBase + '/');
          await page.waitForFunction(
            () => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && !tab.loading && tab.url.startsWith('yoroxy://error');
            },
            null,
            { timeout: 60000 }
          );

          // With the wasm reachable again, the next navigation builds a
          // fresh host and the page loads.
          hanging = false;
          releaseHang();
          await context.unroute('**/scramjet/*.wasm*');
          await loadFixturePath(page, fixtureBase, '/');
          const tabs = await tabsInfo(page);
          assert.equal(tabs[0].kind, 'web');
          assert.equal(tabs[0].title, 'Target Home');
          await waitForHost(page);
          assert.equal(await hostCount(page), 1, 'one live host after recovery');
        });
      }
    );
  });
});
