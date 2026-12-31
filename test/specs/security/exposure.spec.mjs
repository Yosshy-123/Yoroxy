/*
 * SEC-T3 / SEC-T4 / SEC-T11: what the app exposes to proxied pages and to
 * the messages that internal pages send.
 *
 * These run against an app server WITHOUT test hooks (support/prod-app.mjs),
 * i.e. the way production serves the pages: window.Yoroxy is gone once a page
 * has started. Everything is therefore driven through the DOM.
 *
 * SEC-T3   no namespace, and a bridge with exactly the functions the
 *          Scramjet patch needs (BRIDGE_FUNCTIONS below), that cannot be
 *          replaced
 * SEC-T3b  no internal frame name, injected script, or previous site
 *          leaks to a page or the next destination
 * SEC-T4   the object window.open() returns holds nothing of the shell:
 *          no window, document, element, or foreign-realm function is
 *          reachable through its own and inherited properties
 *          (prototype chain and symbol keys included). Closures are
 *          not inspectable from the page, so what a facade method
 *          captures is outside this walk's reach by construction.
 * SEC-T11  internal page -> shell messages: valid ones work, forged or
 *          malformed ones are dropped and never navigate anything; a
 *          flood of forged deleteCookies messages queued across a
 *          same-tab move to Settings deletes no cookie
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ensureServers } from '../../support/ensure-servers.mjs';
import { startProdApp } from '../../support/prod-app.mjs';
import { launchBrowserStrictCsp, withBrowser } from '../../support/browser.mjs';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { guardPageErrors, openShell } from '../../support/shell.mjs';
import { assertStable, pollUntil } from '../../support/stable.mjs';

let app;
let fixtureBase;

before(async () => {
  app = await startProdApp();
  ({ fixtureBase } = await ensureServers());
});
after(async () => {
  await app.close();
});

/** Fresh strict-CSP browser with the shell open on the production-style app. */
async function withProdShell(fn) {
  return withBrowser(launchBrowserStrictCsp(), async (browser) => {
    const context = await browser.newContext();
    const pageErrors = guardPageErrors(context);
    const { page } = await openShell(context, app.base, '/container.html', { viaDom: true });
    const result = await fn(page, { context, logs: pageErrors.logs });
    pageErrors.assertNoUnexpectedPageErrors();
    return result;
  });
}

const activeTitle = (page) => page.locator('.tab.is-active .tab-title').textContent();
const tabCount = (page) => page.locator('#tablist .tab').count();
const tabSnapshot = (page) => page.ui.evaluate(() => [...document.querySelectorAll('.tab')].map((t) => t.title));

async function go(page, url, doneTitle) {
  await page.click('#address');
  await page.fill('#address', url);
  await page.press('#address', 'Enter');
  await page.waitForSelector(`.tab.is-active .tab-title:text-is("${doneTitle}")`, { timeout: 15000 });
}

/** The frame of the active tab. */
async function activeFrame(page) {
  const handle = await page.mainFrame().waitForSelector('.tab-frame.is-active');
  return handle.contentFrame();
}

describe('security: what is exposed', () => {
  it('SEC-T3: no Yoroxy namespace; the bridge has exactly the listed functions and cannot be replaced', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T3', page, async () => {
        assert.equal(await page.evaluate(() => typeof window.Yoroxy), 'undefined', 'shell document');
        const newtab = await activeFrame(page);
        await newtab.waitForSelector('#search-input');
        assert.equal(await newtab.evaluate(() => typeof window.Yoroxy), 'undefined', 'internal page');

        await go(page, fixtureBase + '/exposure-probe', 'Exposure Probe Done');
        const frame = await activeFrame(page);
        const seen = JSON.parse(await frame.textContent('#result'));
        // The complete bridge surface, sorted. Adding a bridge function
        // means adding its name here; anything not listed must not exist.
        const allowed = [
          'closeTabOf',
          'confirmAction',
          'consumeNativeTraverse',
          'historyLength',
          'initialHistoryState',
          'noteBeforeUnload',
          'noteHistory',
          'noteNavigationDownload',
          'noteNavigationNoContent',
          'noteTempWindowName',
          'notify',
          'openTab',
          'openerHandle',
          'permissionState',
          'prepareFormTarget',
          'renameWindow',
          'replaceNext',
          'requestPermission',
          'saveDownload',
          'shortcut',
          'traverse',
          'windowName',
        ];
        assert.equal(seen.namespace, 'undefined');
        assert.equal(seen.topIsSelf, true, 'the descriptor route answers the page itself');
        assert.equal(seen.bridgeReachable, false, 'no bridge is reachable from a page');
        // The bridge surface itself, read in the shell realm: the
        // complete list, frozen, and not replaceable.
        const bridge = await page.evaluate(() => {
          const shell = window.__yoroxyShell;
          try { window.__yoroxyShell = { fake: true }; } catch { /* refused */ }
          const replaced = !!(window.__yoroxyShell && window.__yoroxyShell.fake);
          return {
            keys: Object.keys(shell),
            names: Object.getOwnPropertyNames(shell).sort(),
            frozen: Object.isFrozen(shell),
            replaced,
          };
        });
        assert.deepEqual([...bridge.keys].sort(), allowed);
        assert.deepEqual(bridge.names, allowed, 'no hidden members such as version or submit');
        assert.equal(bridge.replaced, false, 'the bridge must not be replaceable');
        assert.equal(bridge.frozen, true);
        // Starting without the namespace breaking a page is the
        // pageerror gate in withProdShell, over every page.
      });
    });
  });

  it('SEC-T3b: no internal frame name, injected script, or previous site leaks to a page', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T3b', page, async () => {
        // The fixture home embeds a named nested frame: minting
        // internal names for frames must not rename the tab, and
        // the nested frame reads the name the page gave it.
        await go(page, fixtureBase + '/', 'Target Home');
        const frame = await activeFrame(page);
        const seen = await frame.evaluate(async () => {
          const stack = (() => {
            try { throw new Error('probe'); } catch (err) { return err.stack; }
          })();
          const sensors = {};
          for (const name of ['accelerometer', 'gyroscope', 'magnetometer']) {
            sensors[name] = (await navigator.permissions.query({ name })).state;
          }
          return {
            name: window.name,
            nestedName: document.getElementById('innerframe').contentWindow.name,
            entries: performance.getEntriesByType('resource').map((e) => e.name),
            stack,
            sensors,
          };
        });
        assert.equal(seen.name, '', 'an unclaimed tab reads an empty window.name');
        assert.equal(seen.nestedName, 'inner', 'a nested frame reads its given name');
        for (const entry of seen.entries) {
          assert.ok(!entry.includes('/scramjet/') && !entry.includes('scramjet.wasm.js'),
            `injected script in resource timing: ${entry}`);
        }
        assert.ok(!seen.stack.includes('/sj/'),
          `proxied address in stack trace: ${seen.stack}`);
        assert.deepEqual(seen.sensors, {
          accelerometer: 'denied', gyroscope: 'denied', magnetometer: 'denied',
        });
        // An address-bar navigation to another site names no
        // referrer: the destination sees neither the site the tab
        // is leaving nor an Origin, as a browser's own address
        // bar sends neither.
        const other = fixtureBase.replace('127.0.0.1', 'localhost');
        await page.click('#address');
        await page.fill('#address', other + '/compat-headers');
        await page.press('#address', 'Enter');
        // The header echo landing is a positive condition, so
        // it is polled for rather than sampled after a fixed
        // sleep; the bound is the one the attempt loop carried.
        const headers = await pollUntil(async () => {
          const current = await activeFrame(page);
          const text = await current.evaluate(
            () => document.body ? document.body.innerText : '').catch(() => '');
          try { return JSON.parse(text).headers ?? null; } catch { return null; }
        }, (seen) => seen !== null, {
          timeoutMs: 10000, pollMs: 200,
          message: 'the header echo landed',
        });
        assert.equal(headers.referer, undefined, 'no Referer from the previous site');
        assert.equal(headers.origin, undefined, 'no Origin on a navigation GET');
        assert.equal(headers['sec-fetch-site'], 'none');
        const landed = await activeFrame(page);
        assert.equal(await landed.evaluate(() => window.name), '',
          'window.name is still empty on the next site');
      });
    });
  });

  it('SEC-T4: the window.open() handle contains nothing of the shell', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T4', page, async () => {
        await go(page, fixtureBase + '/', 'Target Home');
        const frame = await activeFrame(page);
        await frame.click('#open-ret'); // real click: window.open(), the handle is kept in window.__w
        // The click must open the second tab; if it never appears that is
        // the failure to report, not something to swallow before reading
        // the handle.
        await page.ui.waitForFunction(() => document.querySelectorAll('.tab').length === 2, null, { timeout: 15000, polling: 100 });
        const report = await frame.evaluate(() => {
          const w = window.__w;
          // A DOM node, a window or a document found anywhere reachable
          // from the handle, and any function from another realm: a
          // shell-realm function reachable here would hand the page
          // the shell's Function constructor, which is the leak the
          // page-realm facade exists to prevent. The walk follows
          // own and inherited properties - the prototype chain is
          // walked as a child, symbol keys included - through data
          // descriptors and accessor results, to a bounded depth.
          const isHostObject = (v) => {
            if (!v || typeof v !== 'object') return false;
            // A prototype object of a DOM interface answers
            // nodeType with an Illegal invocation: reaching one
            // is reaching the host realm's DOM, and counts.
            let nodeType;
            try { nodeType = v.nodeType; } catch { return true; }
            if (typeof nodeType === 'number') return true;
            // A cross-origin window answers document with a
            // SecurityError; the facade's document getter does the
            // same, and that refusal is not a reachable document.
            let doc;
            try { doc = v.document; } catch { return false; }
            return doc !== undefined && typeof v.setTimeout === 'function';
          };
          const found = [];
          const foreign = [];
          // The handle's opener is this document's own window, as
          // a browser answers it: the walk seeds what the page
          // already holds, so what it reports is only what the
          // handle newly makes reachable. A shell window or
          // document is a different object and still reports.
          const seen = new Set([window, document]);
          const walk = (value, path, depth) => {
            if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value) || depth > 8) return;
            seen.add(value);
            if (isHostObject(value)) found.push(path);
            // Function.prototype itself is not an instance of
            // Function, in any realm; reaching this realm's own
            // is not a leak. A foreign realm's Function.prototype
            // is still caught: it is not this realm's, and the
            // functions leading to it are not instances either.
            if (typeof value === 'function' && value !== Function.prototype &&
                !(value instanceof Function)) foreign.push(path);
            let keys;
            try {
              keys = [...Object.getOwnPropertyNames(value), ...Object.getOwnPropertySymbols(value)];
            } catch (e) { return; }
            for (const key of keys) {
              const label = typeof key === 'symbol' ? `[${String(key)}]` : '.' + key;
              let descriptor;
              try { descriptor = Object.getOwnPropertyDescriptor(value, key); } catch (e) { continue; }
              if (!descriptor) continue;
              if ('value' in descriptor) {
                walk(descriptor.value, path + label, depth + 1);
              } else {
                // The accessor functions themselves, and what the
                // getter answers (w.location, w.top, ...). A getter
                // that throws (a poisoned arguments/caller) answers
                // nothing reachable.
                if (descriptor.get) walk(descriptor.get, path + label + '<get>', depth + 1);
                if (descriptor.set) walk(descriptor.set, path + label + '<set>', depth + 1);
                let child;
                try { child = value[key]; } catch (e) { continue; }
                walk(child, path + label, depth + 1);
              }
            }
            let proto = null;
            try { proto = Object.getPrototypeOf(value); } catch (e) { /* a proxy that refuses */ }
            if (proto !== null) walk(proto, path + '.[[Prototype]]', depth + 1);
          };
          walk(w, 'w', 0);
          let documentAccess = 'readable';
          try { void w.document; } catch (e) { documentAccess = e.name; }
          return {
            type: typeof w,
            openerIsSelf: w.opener === window,
            document: documentAccess,
            found,
            foreign,
            names: Object.getOwnPropertyNames(w).sort(),
          };
        });
        assert.equal(report.type, 'object', 'the handle itself exists');
        assert.equal(report.openerIsSelf, true,
          'the handle opener is the opening document itself, as a browser answers it');
        assert.equal(report.document, 'SecurityError', 'the handle document access throws, as cross-origin does');
        assert.deepEqual(report.found, [], 'nothing reachable from the handle may be a window, document or element');
        assert.deepEqual(report.foreign, [], 'no shell-realm function may be reachable from the handle');
        assert.ok(!report.names.includes('contentDocument'));
      });
    });
  });
});

describe('security: pop-up gate', () => {
  it('SEC-T4: a page claiming userActivated:true without a real user gesture is blocked', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T4b', page, async () => {
        await go(page, fixtureBase + '/', 'Target Home');
        const frame = await activeFrame(page);
        const before = await tabCount(page);
        // Playwright's evaluate() runs with a user gesture of its own, so the attempt is made from a page
        // timer, after the activation left by typing the address (and by evaluate itself) has expired.
        await frame.evaluate(() => {
          setTimeout(() => {
            const top = window.top;
            const bridge = top['__yoroxyShell'];
            const result = bridge.openTab({ url: location.origin + '/x', opener: window, source: 'script', userActivated: true });
            window.__gate = { shellActive: top.navigator.userActivation.isActive, blocked: result.blocked, window: result.window };
          }, 6500);
        });
        // Condition wait for the timer's attempt to have run, however
        // long the activation expiry actually takes.
        // The page timer itself is subject to timer throttling on a
        // page that is not being rendered, so the wait allows well
        // past the nominal delay.
        await frame.waitForFunction(() => window.__gate, null, { timeout: 30000, polling: 100 });
        const gate = await frame.evaluate(() => window.__gate);
        assert.ok(gate, 'the attempt ran');
        assert.equal(gate.shellActive, false, 'precondition: the shell has no user activation at that moment');
        assert.equal(gate.blocked, true, 'the shell asks the browser, not the page');
        assert.equal(gate.window, null);
        await assertStable(() => tabCount(page), {
          windowMs: 300,
          expected: before,
          message: 'no tab was opened by the blocked attempt',
        });
      });
    });
  });
});

describe('security: messages from internal pages (SEC-T11)', () => {
  /* Every forged submit points at `target`, so a message that slipped through would show up as a tab on /p3. */
  const forged = (target) => [
    { label: 'unknown type', data: { type: 'yoroxy:evil', text: target } },
    { label: 'no type', data: { text: target } },
    { label: 'a string, not an object', data: 'yoroxy:submit' },
    { label: 'extra field', data: { type: 'yoroxy:submit', text: target, extra: 1 } },
    { label: 'text is not a string', data: { type: 'yoroxy:submit', text: 42 } },
    { label: 'missing text', data: { type: 'yoroxy:submit' } },
    { label: 'text over the limit', data: { type: 'yoroxy:submit', text: target + '?' + 'a'.repeat(40000) } },
    { label: 'extra field on newTab', data: { type: 'yoroxy:newTab', window: 1 } },
  ];

  it('SEC-T11: New Tab search and Error "New tab" work (control)', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T11a', page, async () => {
        const newtab = await activeFrame(page);
        await newtab.fill('#search-input', fixtureBase + '/p2');
        await newtab.press('#search-input', 'Enter');
        await page.waitForSelector('.tab.is-active .tab-title:text-is("Page 2")', { timeout: 15000 });
        assert.equal(await tabCount(page), 1, 'the search navigated the sending tab');

        await go(page, 'yoroxy://nope', 'Error');
        const errorFrame = await activeFrame(page);
        await errorFrame.click('#new-tab');
        await page.ui.waitForFunction(() => document.querySelectorAll('.tab').length === 2, null, { timeout: 15000, polling: 100 });
        assert.equal(await activeTitle(page), 'New Tab');
      });
    });
  });

  it('SEC-T11: a proxied page cannot forge them', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T11b', page, async () => {
        await page.click('#new-tab-btn'); // a second tab: the probe runs in it, the first (New Tab) is a bystander
        await page.ui.waitForFunction(() => document.querySelectorAll('.tab').length === 2, null, { timeout: 15000, polling: 100 });
        await go(page, fixtureBase + '/msg-probe', 'Msg Probe Done');
        // A delivered message would act within this window; poll the tab
        // titles unchanged throughout it.
        await assertStable(() => tabSnapshot(page), {
          windowMs: 800,
          message: 'forged internal messages must not change any tab',
        });
        const tabs = await tabSnapshot(page);
        assert.equal(tabs.length, 2, 'no tab was opened by the forged newTab messages');
        assert.equal(tabs.some((t) => t.includes('/p3')), false, 'nothing navigated to the forged submit target');
        assert.equal(await activeTitle(page), 'Msg Probe Done', 'the probe tab was not navigated away');
        assert.ok(tabs[0].startsWith('New Tab'), 'the bystander tab was not navigated');
      });
    });
  });

  it('SEC-T11: messages from about:blank, from nested frames of an internal page, and malformed ones are dropped', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T11c', page, async () => {
        const target = fixtureBase + '/p3';
        const valid = { type: 'yoroxy:submit', text: target, newTab: false };

        // a tab showing about:blank
        await page.click('#address');
        await page.fill('#address', 'about:blank');
        await page.press('#address', 'Enter');
        await page.waitForSelector('.tab.is-active .tab-title:text-is("Untitled")');
        const blank = await activeFrame(page);
        await blank.evaluate(({ m, origin }) => window.parent.postMessage(m, origin), { m: valid, origin: app.base });

        // a tab showing New Tab: malformed messages from the real page, and a valid one from a nested frame
        await page.click('#new-tab-btn');
        await page.waitForSelector('.tab.is-active .tab-title:text-is("New Tab")');
        const newtab = await activeFrame(page);
        await newtab.waitForSelector('#search-input');
        await newtab.evaluate((forged) => forged.forEach((m) => window.parent.postMessage(m, location.origin)), forged(target).map((f) => f.data));
        // The nested frame's own code must send it (a call made by the parent's code would count as the parent).
        await newtab.evaluate(() => document.body.appendChild(document.createElement('iframe')));
        const nested = newtab.childFrames()[0];
        await nested.evaluate(({ m, origin }) => window.parent.parent.postMessage(m, origin), { m: valid, origin: app.base });
        // a valid message from the wrong internal page (newtab may not ask for a new tab)
        await newtab.evaluate(() => window.parent.postMessage({ type: 'yoroxy:newTab' }, location.origin));

        // As above: any of these messages acting would change a tab
        // title or add a tab within the window.
        await assertStable(() => tabSnapshot(page), {
          windowMs: 800,
          message: 'dropped internal messages must not change any tab',
        });
        const tabs = await tabSnapshot(page);
        assert.equal(tabs.length, 2, 'no tab was opened');
        assert.equal(tabs.some((t) => t.includes('/p3')), false, 'no tab navigated to the target');
        assert.equal(await activeTitle(page), 'New Tab');
      });
    });
  });

  it('SEC-T11: a deleteCookies flood across a move to Settings deletes no cookie', async () => {
    await withProdShell(async (page) => {
      await withFailureArtifacts('SEC-T11d', page, async () => {
        await go(page, fixtureBase + '/', 'Target Home');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          document.cookie = 'c1=keep; path=/';
        });
        assert.match(await frame.evaluate(() => document.cookie),
          /c1=keep/, 'the cookie stands before the flood');
        // Count deliveries in the shell, so the check below
        // waits for the queued flood to drain instead of
        // guessing a window for it.
        await page.evaluate(() => {
          window.__deleteCookiesDelivered = 0;
          window.addEventListener('message', (ev) => {
            if (ev.data && ev.data.type === 'yoroxy:deleteCookies') {
              window.__deleteCookiesDelivered++;
            }
          });
        });
        // The forged shape Settings alone may send, flooded in
        // chunks so a backlog stands queued in the shell while
        // the tab moves to Settings: a message judged by the
        // page showing at delivery, rather than by its sender,
        // would delete every cookie once Settings stands.
        await frame.evaluate(() => {
          let sent = 0;
          const chunk = () => {
            for (let k = 0; k < 500 && sent < 30000; k++) {
              sent++;
              window.parent.postMessage(
                { type: 'yoroxy:deleteCookies', id: 'req-' + sent, host: '' },
                '*');
            }
            if (sent < 30000) setTimeout(chunk, 0);
          };
          chunk();
        });
        await go(page, 'yoroxy://settings', 'Settings');
        const delivered = await assertStable(
          () => page.evaluate(() => window.__deleteCookiesDelivered),
          {
            windowMs: 1000,
            message: 'the queued flood drains',
          });
        assert.ok(delivered > 1000,
          'the flood reached the shell: ' + delivered);
        await go(page, fixtureBase + '/', 'Target Home');
        const back = await activeFrame(page);
        assert.match(await back.evaluate(() => document.cookie),
          /c1=keep/,
          'no queued forged message deleted the cookie');
      });
    });
  });
});
