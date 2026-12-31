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
 * PW-T6  The vendored bodies are loaded by content-hash URL: each wasm
 *        module crosses the network once however often it is fetched,
 *        the interface document is fetched once (no prefetch of the
 *        bare URL beside the token URL), the interface stylesheet the
 *        container prefetches is the load the interface reuses (one
 *        network crossing, not a prefetch plus a second fetch), and a
 *        repeat proxied navigation revalidates none of the injected
 *        scripts.
 * PW-T7  The prewarm builds the transport session and the virtual
 *        wasm payload without opening the Wisp socket: no WebSocket
 *        stands before the first navigation, the first navigation
 *        fetches scramjet.wasm no third time, and a second tab
 *        shares the one socket the first navigation opened.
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
  await page.waitForFunction(() => typeof window.__prewarmIdle === 'function', null, { timeout: 15000, polling: 100 });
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
    { timeout: 15000, polling: 100 }
  );
}

describe('controller prewarm', () => {
  it('PW-T1: the controller host is built in idle time, with no web navigation', async () => {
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
              return tab && tab.loadState !== 'loading' && tab.url.startsWith('yoroxy://error');
            },
            null,
            { timeout: 30000, polling: 100 }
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
              return tab && tab.loadState !== 'loading' && tab.url.startsWith('yoroxy://error');
            },
            null,
            { timeout: 60000, polling: 100 }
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

  it('PW-T6: vendored bodies load by content hash, once over the network', async () => {
    /* Wire bytes per path, from the DevTools protocol: a cache hit
     * still produces a response, so counting responses cannot tell a
     * revalidation (or a second full fetch) from a hit; the encoded
     * length can. This spec is Chromium-only in the suite matrix. */
    const wire = [];
    const pending = new Map();
    await withShellTest(
      {
        beforeShell: async (context) => {
          context.on('page', async (page) => {
            const cdp = await context.newCDPSession(page);
            await cdp.send('Network.enable');
            cdp.on('Network.responseReceived', (event) => {
              pending.set(event.requestId, {
                pathname: new URL(event.response.url).pathname,
                cacheControl: event.response.headers['cache-control'] ||
                  event.response.headers['Cache-Control'] || '',
              });
            });
            cdp.on('Network.loadingFinished', (event) => {
              const row = pending.get(event.requestId);
              if (row) {
                row.wire = event.encodedDataLength;
                wire.push(row);
                pending.delete(event.requestId);
              }
            });
          });
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('PW-T6', page, async () => {
          await waitForHost(page);
          await loadFixturePath(page, fixtureBase, '/');
          const coldWire = wire.length;
          await loadFixturePath(page, fixtureBase, '/compat');
          const rowsFor = (rows, pathname) => rows.filter((row) => row.pathname === pathname);
          const networkLoads = (rows, pathname) =>
            rowsFor(rows, pathname).filter((row) => row.wire > 1000).length;
          for (const pathname of [
            '/scramjet/libcurl.wasm',
            '/scramjet/scramjet.wasm',
            '/shell-ui.html',
            '/assets/dist/shell-ui.css',
          ]) {
            assert.equal(
              networkLoads(wire, pathname), 1,
              `${pathname} crossed the network once: ${JSON.stringify(rowsFor(wire, pathname))}`
            );
          }
          /* A cache hit's response carries no headers over the
           * protocol; the loads that crossed the network are the
           * ones whose answer must be immutable. The worker entry
           * script is the exception: its URL is stable and
           * revalidated so an update is always seen. */
          for (const row of wire.filter((r) =>
            r.pathname.startsWith('/scramjet/') && r.pathname !== '/scramjet/sw.js' && r.wire > 0)) {
            assert.equal(
              row.cacheControl, 'public, max-age=31536000, immutable',
              `${row.pathname} is answered immutable: ${JSON.stringify(row)}`
            );
          }
          /* The repeat navigation's injected scripts come from cache:
           * no revalidation request crosses the network for them. */
          const repeat = wire.slice(coldWire);
          for (const pathname of ['/scramjet/scramjet.js', '/scramjet/controller.inject.js']) {
            assert.equal(
              rowsFor(repeat, pathname).reduce((sum, row) => sum + row.wire, 0), 0,
              `${pathname} revalidated nothing on the repeat navigation`
            );
          }
        });
      }
    );
  });

  it('PW-T7: the prewarm opens no Wisp socket, and the first navigation fetches scramjet.wasm no third time', async () => {
    /* Request counts, cache hits included, from the DevTools
     * protocol, as in PW-T6: the controller start fetches
     * scramjet.wasm twice (the host's check and the controller's
     * own load, which now also builds the virtual wasm payload),
     * so a third fetch on the first navigation is the payload
     * being built there instead. */
    let sockets = 0;
    let wasmRequests = 0;
    await withShellTest(
      {
        beforeShell: async (context) => {
          context.on('page', async (page) => {
            page.on('websocket', () => { sockets++; });
            const cdp = await context.newCDPSession(page);
            await cdp.send('Network.enable');
            cdp.on('Network.requestWillBeSent', (event) => {
              if (new URL(event.request.url).pathname === '/scramjet/scramjet.wasm') {
                wasmRequests++;
              }
            });
          });
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('PW-T7', page, async () => {
          await waitForHost(page);
          await page.evaluate(async () => {
            const frame = document.querySelector(
              'iframe[src$="/internal/controller-host.html"]');
            await frame.contentWindow.__yoroxyControllerHost.ensure();
          });
          assert.equal(sockets, 0, 'the prewarm opened no WebSocket');
          assert.equal(wasmRequests, 2,
            'the controller start fetched scramjet.wasm twice');
          await loadFixturePath(page, fixtureBase, '/');
          assert.equal(sockets, 1, 'the first navigation opened the Wisp socket');
          assert.equal(wasmRequests, 2,
            'the first navigation fetched scramjet.wasm no third time');
          await typeAddress(page, fixtureBase + '/compat', { alt: true });
          await page.waitForFunction(
            (want) => {
              const t = window.Yoroxy.shell.tabs.getActive();
              return t && t.kind === 'web' && t.loadState !== 'loading' &&
                t.title !== 'Loading…' && t.url === want;
            },
            fixtureBase + '/compat',
            { timeout: 15000, polling: 100 }
          );
          const tabs = await tabsInfo(page);
          assert.equal(tabs.length, 2, 'the second tab stands');
          assert.equal(sockets, 1, 'the second tab shares the one Wisp socket');
          assert.equal(wasmRequests, 2,
            'the second tab fetched scramjet.wasm no third time');
        });
      }
    );
  });
});
