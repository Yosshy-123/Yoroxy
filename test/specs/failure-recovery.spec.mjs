/*
 * Failure and recovery shapes a tab can be left in:
 *   NEW-T34  the server stops while a tab is loading: the tab is
 *            marked failed, titled for its destination and told
 *            the connection may have been lost, and the retry it
 *            offers loads the address afresh once the server is
 *            back (reloading the failed address hangs)
 *   NEW-T35  a graceful server shutdown closes a site WebSocket
 *            1001 with wasClean false; a killed server closes it
 *            1006
 *   NEW-T36  storage denied for the origin: a proxied page loads
 *            with no uncaught error from the storage shim, and
 *            reading storage meets the native refusal
 *   NEW-T37  the service worker gone: navigating re-registers
 *            it and loads, instead of looping on the error page
 *   NEW-T113 the browser-error toast's Try again answered
 *            after the tab loaded another page pulls nothing
 *            back to the failed address
 *   NEW-T94  a reconnect rebuilds the controller: the active
 *            tab reloads onto it instead of hanging loading on
 *            the discarded controller's prefix, a background
 *            tab left standing on that prefix reloads the same
 *            way when asked, and the cookie jar and each tab's
 *            session storage survive the generation change
 *
 * NEW-T34 and NEW-T35 run their own app server (test/support/
 * start-app.mjs, the suite's test configuration) because they
 * stop it; the shared servers must survive the file. The target
 * site is a plain http server in this process.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { launchBrowser, closeBrowser } from '../support/browser.mjs';
import {
  activeFrame,
  frameOf,
  loadFixturePath,
  openShell,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';
import { pollUntil } from '../support/stable.mjs';
import { operatorFreeEnv } from '../support/harness.mjs';
import { listenLoopback } from '../support/in-process-server.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/* The app server as its own process on an ephemeral port (or the
 * named one, for a restart the open shell must reach at the same
 * origin). parent-death.mjs + the held-open stdin pipe keep a
 * killed test process from leaving it behind (harness.mjs). */
async function startApp(port = 0) {
  const child = spawn(process.execPath, [
    '--import', path.join(repoRoot, 'test/support/parent-death.mjs'),
    path.join(repoRoot, 'test/support/start-app.mjs'),
  ], {
    cwd: repoRoot,
    env: operatorFreeEnv({ PORT: String(port) }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  let output = '';
  const boundPort = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(
      `app server did not start; output:\n${output}`)), 15000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`app server exited early (${code}); output:\n${output}`));
    });
    const onData = (buf) => {
      output += buf.toString();
      const m = /Server Listening on (\d+)/.exec(output);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });
  return { child, port: boundPort, base: `http://127.0.0.1:${boundPort}` };
}

async function stopApp(app, signal) {
  if (!app || app.child.exitCode !== null || app.child.signalCode !== null) return;
  const exited = new Promise((resolve) => app.child.once('exit', resolve));
  app.child.kill(signal);
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
  ]);
  if (!stopped) app.child.kill('SIGKILL');
}

/* A target site: a slow page (headers after a delay), a page
 * opening a WebSocket back to itself, and the echo upgrade. */
async function startTarget() {
  const state = { slowHits: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/slow') {
      state.slowHits += 1;
      setTimeout(() => {
        if (!res.destroyed) res.end('<title>Slow</title>slow done');
      }, 3000);
      return;
    }
    if (req.url === '/ws-page') {
      res.setHeader('content-type', 'text/html');
      res.end(`<title>WS</title><script>
        window.__wsEvents = [];
        const ws = new WebSocket(
          location.href.replace(/^http/, 'ws').replace(/ws-page$/, 'ws-echo'));
        ws.onopen = () => { window.__wsEvents.push('open'); ws.send('hi'); };
        ws.onmessage = (e) => window.__wsEvents.push('msg:' + e.data);
        ws.onclose = (e) => window.__wsEvents.push(
          'close:' + e.code + ':' + e.wasClean);
        ws.onerror = () => window.__wsEvents.push('error');
      </script>ws page`);
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end('<title>Target</title>hello target');
  });
  const upgradeSockets = new Set();
  server.on('upgrade', (req, socket) => {
    upgradeSockets.add(socket);
    socket.on('close', () => upgradeSockets.delete(socket));
    const accept = crypto.createHash('sha1')
      .update(req.headers['sec-websocket-key'] +
        '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', (buf) => {
      const len = buf[1] & 0x7f;
      const mask = buf.subarray(2, 6);
      const payload = Buffer.from(buf.subarray(6, 6 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      if ((buf[0] & 0x0f) === 1) {
        socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
      }
    });
    socket.on('error', () => {});
  });
  const port = await listenLoopback(server);
  return {
    state,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => {
      // Upgraded sockets are the server's no longer: closeAllConnections
      // does not reach them, and server.close would wait on the
      // WebSocket the relay left open.
      for (const socket of upgradeSockets) socket.destroy();
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

describe('failure and recovery', () => {
  it('NEW-T34: a tab loading when the server stops is marked failed and its retry recovers', async () => {
    const target = await startTarget();
    let app = await startApp();
    const browser = await launchBrowser();
    let primaryError = null;
    try {
      const context = await browser.newContext();
      const { page } = await openShell(context, app.base);
      await withFailureArtifacts('NEW-T34', page, async () => {
        await typeAddress(page, target.base + '/slow#frag');
        await pollUntil(() => target.state.slowHits, (n) => n >= 1, {
          timeoutMs: 15000,
          message: 'the slow page was never requested',
        });

        await stopApp(app, 'SIGKILL');
        app = null;

        // Not a blank tab still titled "Loading..." and reported
        // loaded: failed, titled for the destination, and told
        // the connection may have been lost, with the retry.
        await page.waitForFunction(
          () => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.loadState === 'failed' && t.title !== 'Loading…';
          },
          null,
          { timeout: 15000, polling: 100 }
        );
        const tab = await page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return { title: t.title, url: t.url, loadState: t.loadState };
        });
        assert.equal(tab.url, target.base + '/slow#frag');
        assert.equal(tab.title, '127.0.0.1');
        await page.ui.waitForFunction(
          () => document.body.innerText.includes(
            'The connection to Yoroxy may have been lost'),
          null,
          { timeout: 15000, polling: 100 }
        );

        // The server back at the same origin, Reload (the
        // Alt+R path) loads the address afresh - fragment and
        // all - instead of reloading the browser error
        // document through the dead transport.
        app = await startApp(Number(new URL(page.url()).port));
        await page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          window.Yoroxy.shell.tabs.reload(t);
        });
        await page.waitForFunction(
          () => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.title === 'Slow' && t.loadState === 'loaded';
          },
          null,
          { timeout: 20000, polling: 100 }
        );
        assert.ok(target.state.slowHits >= 2,
          'the retry requested the page again');
      });
    } catch (err) {
      primaryError = err;
      throw err;
    } finally {
      await closeBrowser(browser, primaryError);
      await stopApp(app, 'SIGKILL');
      await target.close();
    }
  });

  it('NEW-T113: a browser-error Try again answered after the tab loaded another page pulls nothing back', async () => {
    const target = await startTarget();
    let app = await startApp();
    const browser = await launchBrowser();
    let primaryError = null;
    try {
      const context = await browser.newContext();
      const { page } = await openShell(context, app.base);
      await withFailureArtifacts('NEW-T113', page, async () => {
        await typeAddress(page, target.base + '/slow');
        await pollUntil(() => target.state.slowHits, (n) => n >= 1, {
          timeoutMs: 15000,
          message: 'the slow page was never requested',
        });
        await stopApp(app, 'SIGKILL');
        app = null;
        await page.waitForFunction(
          () => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.loadState === 'failed';
          },
          null,
          { timeout: 15000, polling: 100 }
        );
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('Try again'),
          null,
          { timeout: 15000, polling: 100 }
        );

        /* The server back, the tab is taken to a page that
         * loads while the toast stands. The Try again named
         * the failed address, not this page: answering it
         * must not pull the tab back to the failed address
         * over the loaded page's history entry. */
        app = await startApp(Number(new URL(page.url()).port));
        await typeAddress(page, target.base + '/');
        await page.waitForFunction(
          () => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.title === 'Target' &&
              t.loadState === 'loaded';
          },
          null,
          { timeout: 20000, polling: 100 }
        );
        await page.ui.evaluate(() => {
          const button = [...document.querySelectorAll('#toasts button')]
            .find((b) => b.textContent.includes('Try again'));
          if (button) button.click();
        });
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const tab = await page.evaluate(() => {
          const t = window.Yoroxy.shell.tabs.getActive();
          return { url: t.url, title: t.title };
        });
        assert.equal(tab.url, target.base + '/');
        assert.equal(tab.title, 'Target');
        assert.equal(target.state.slowHits, 1,
          'the stale Try again requested nothing');
      });
    } catch (err) {
      primaryError = err;
      throw err;
    } finally {
      await closeBrowser(browser, primaryError);
      await stopApp(app, 'SIGKILL');
      await target.close();
    }
  });

  it('NEW-T35: a graceful shutdown closes a site WebSocket 1001, a kill 1006', async () => {
    for (const [signal, expected] of [
      ['SIGTERM', 'close:1001:false'],
      ['SIGKILL', 'close:1006:false'],
    ]) {
      const target = await startTarget();
      let app = await startApp();
      const browser = await launchBrowser();
      let primaryError = null;
      try {
        const context = await browser.newContext();
        const { page } = await openShell(context, app.base);
        await withFailureArtifacts('NEW-T35', page, async () => {
          await typeAddress(page, target.base + '/ws-page');
          await page.waitForFunction(
            () => {
              const t = window.Yoroxy.shell.tabs.getActive();
              return t && t.title === 'WS' && t.loadState === 'loaded';
            },
            null,
            { timeout: 15000, polling: 100 }
          );
          const frame = await activeFrame(page);
          await frame.waitForFunction(
            () => window.__wsEvents &&
              window.__wsEvents.includes('msg:hi'),
            null,
            { timeout: 15000, polling: 100 }
          );

          await stopApp(app, signal);
          app = null;

          await frame.waitForFunction(
            () => window.__wsEvents &&
              window.__wsEvents.some((e) => e.startsWith('close:')),
            null,
            { timeout: 15000, polling: 100 }
          );
          const events = await frame.evaluate(() => window.__wsEvents);
          assert.deepEqual(events, ['open', 'msg:hi', expected],
            `${signal} close event`);
        });
      } catch (err) {
        primaryError = err;
        throw err;
      } finally {
        await closeBrowser(browser, primaryError);
        await stopApp(app, 'SIGKILL');
        await target.close();
      }
    }
  });

  it('NEW-T36: storage denied for the origin loads a proxied page with no uncaught shim error', async () => {
    await withShellTest({
      seed: false,
      beforeShell: async (context) => {
        await context.addInitScript(() => {
          Object.defineProperty(window, 'localStorage', {
            get() { throw new DOMException('denied', 'SecurityError'); },
          });
          Object.defineProperty(window, 'sessionStorage', {
            get() { throw new DOMException('denied', 'SecurityError'); },
          });
        });
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T36', page, async () => {
        // The pageerror gate in withShellTest is the assertion
        // that the injection threw nothing uncaught.
        await loadFixturePath(page, fixtureBase, '/compat');
        const frame = await activeFrame(page);
        // The page meets the native refusal, as in a browser tab
        // with storage denied, not a shimmed substitute.
        const refusal = await frame.evaluate(() => {
          try {
            void window.localStorage;
            return 'readable';
          } catch (err) {
            return err.name;
          }
        });
        assert.equal(refusal, 'SecurityError');
      });
    });
  });

  it('NEW-T37: navigating with the service worker gone re-registers it and loads', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T37', page, async () => {
        await loadFixturePath(page, fixtureBase, '/compat');
        await page.evaluate(async () => {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const reg of regs) await reg.unregister();
        });
        // The started controller must not be trusted over the
        // missing registration: the navigation rebuilds the
        // host, registers the worker again and loads, instead
        // of landing on an error page whose Reload loops.
        await typeAddress(page, fixtureBase + '/');
        await page.waitForFunction(
          (base) => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.url === base + '/' &&
              t.loadState === 'loaded' && t.title === 'Target Home';
          },
          fixtureBase,
          { timeout: 20000, polling: 100 }
        );
        assert.equal(await page.evaluate(async () =>
          (await navigator.serviceWorker.getRegistrations()).length), 1,
        'the worker is registered again');
        // Reload with the worker gone again recovers the same
        // way, through the reload path itself.
        await page.evaluate(async () => {
          for (const reg of
            await navigator.serviceWorker.getRegistrations()) {
            await reg.unregister();
          }
          const t = window.Yoroxy.shell.tabs.getActive();
          window.Yoroxy.shell.tabs.reload(t);
        });
        await page.waitForFunction(
          () => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.loadState === 'loaded' &&
              t.title === 'Target Home';
          },
          null,
          { timeout: 20000, polling: 100 }
        );
        assert.equal(await page.evaluate(async () =>
          (await navigator.serviceWorker.getRegistrations()).length), 1,
        'the worker is registered again after Reload');
      });
    });
  });

  it('NEW-T94: a reconnect reloads onto the new controller, cookies and session storage intact', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T94', page, async () => {
        const frameA = await activeFrame(page);
        await frameA.evaluate(() => {
          document.cookie = 'c1=keep; path=/';
          sessionStorage.setItem('s1', 'orig');
        });
        const tabA = (await tabsInfo(page))[0].id;
        // A second tab on the same site, with its own session.
        await typeAddress(page, fixtureBase + '/p3', { alt: true });
        await waitForTabCount(page, 2);
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().loadState ===
            'loaded',
          null, { timeout: 20000, polling: 100 });
        const frameB = await activeFrame(page);
        await frameB.evaluate(() => sessionStorage.setItem('s1', 'other'));
        const tabB = (await tabsInfo(page)).find((t) => t.id !== tabA).id;
        await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.activate(id), tabA);

        // Going offline offers the reconnect; taking it rebuilds
        // the controller and reloads the active tab onto it.
        // The tab must finish loading: reloading its document in
        // place would load the discarded controller's prefix
        // and hang in the loading state.
        // The standing document already reads loaded with
        // this title, so that alone cannot name the
        // reconnected document: the wait stands on the
        // address changing to the new controller's prefix
        // beside it, or it can answer for the old document
        // after its session entries have moved and before
        // the new load lands.
        const hrefA = await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.getTabs()
            .find((tab) => tab.id === id)
            .iframe.contentWindow.location.href, tabA);
        await page.evaluate(() =>
          window.dispatchEvent(new Event('offline')));
        await page.getByRole('button', { name: 'Reconnect' }).click();
        await page.waitForFunction(
          ({ id, href }) => {
            const t = window.Yoroxy.shell.tabs.getTabs()
              .find((tab) => tab.id === id);
            return t && t.loadState === 'loaded' &&
              t.title === 'Page 2' &&
              t.iframe.contentWindow.location.href !== href;
          },
          { id: tabA, href: hrefA },
          { timeout: 20000, polling: 100 });
        assert.deepEqual(
          await (await frameOf(page, tabA)).evaluate(() => ({
            cookie: document.cookie,
            session: sessionStorage.getItem('s1'),
          })),
          { cookie: 'c1=keep', session: 'orig' },
          'the reconnected tab keeps its cookie and session');

        // The background tab still stands on the discarded
        // controller's prefix: Reload navigates it afresh onto
        // the current one instead of reloading that prefix.
        const hrefB = await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.getTabs()
            .find((tab) => tab.id === id)
            .iframe.contentWindow.location.href, tabB);
        await page.evaluate((id) => {
          const tabs = window.Yoroxy.shell.tabs;
          tabs.activate(id);
          tabs.reload(tabs.getActive());
        }, tabB);
        await page.waitForFunction(
          ({ id, href }) => {
            const t = window.Yoroxy.shell.tabs.getTabs()
              .find((tab) => tab.id === id);
            return t && t.loadState === 'loaded' &&
              t.title === 'Page 3' &&
              t.iframe.contentWindow.location.href !== href;
          },
          { id: tabB, href: hrefB },
          { timeout: 20000, polling: 100 });
        assert.deepEqual(
          await (await frameOf(page, tabB)).evaluate(() => ({
            cookie: document.cookie,
            session: sessionStorage.getItem('s1'),
          })),
          { cookie: 'c1=keep', session: 'other' },
          'the background tab reloads with its own session');

        // A fresh tab reads the cookie from the handed-over jar
        // and starts with no session of its own.
        await typeAddress(page, fixtureBase + '/p2', { alt: true });
        await waitForTabCount(page, 3);
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().loadState ===
            'loaded',
          null, { timeout: 20000, polling: 100 });
        assert.deepEqual(
          await (await activeFrame(page)).evaluate(() => ({
            cookie: document.cookie,
            session: sessionStorage.getItem('s1'),
          })),
          { cookie: 'c1=keep', session: null },
          'a new tab keeps the cookie, not another tab session');
      });
    });
  });
});
