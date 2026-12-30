/*
 * Site-permission prompt hardening, part 2 of 2 (the spec
 * is split across two files so each fits the runner's
 * per-file budget), beyond the basic prompt / Always
 * allow / Settings-removal flow in SEC-T7d:
 *
 *   PERM-T11 an unknown-scheme link asks before it leaves for
 *            another app, with the same click guard as the prompt.
 *   PERM-T12 a blob download is announced, and web-share is
 *            delegated to the tab frame.
 *   PERM-T13 closing the prompt returns focus to the page element
 *            that had it (or to the interface control that had
 *            it), and the guarded Allow buttons stay readable.
 *   PERM-T14 battery is refused in the page and in a worker, a
 *            worker's permissions.query and device lists do not
 *            leak a grant made for another site, worker
 *            Notification is refused, and a frame whose allow
 *            list denies geolocation is refused without a prompt.
 *   PERM-T15 a prompt hides while another tab is in front and
 *            returns, unanswered, when its tab comes forward.
 *   PERM-T16 on a low screen the prompt's overflowing text is a
 *            Tab stop a keyboard user can scroll before answering;
 *            at a height where it fits, it is no stop.
 *   PERM-T17 the unprompted features' query answers state no more
 *            than the shell's decision: persistent-storage
 *            follows persisted(), encrypted-media answers prompt
 *            while its identifying form would prompt, and a wake
 *            lock answers granted; app badging resolves without
 *            badging the shell; the permissions-policy object
 *            enumerates the tab delegation; passkey capability
 *            queries answer natively while the ceremony query
 *            answers denied.
 *   PERM-T18 Bluetooth and HID stand exposed where the browser
 *            has them and their request APIs prompt by name; a Block
 *            answers the cancelled-picker / empty-list form.
 *   PERM-T19 XSLTProcessor and NDEFReader are absent in a proxied
 *            document, and the nfc permissions.query answers
 *            denied.
 *   PERM-T20 the media device list carries this site's hashed
 *            ids and only the labels this site's own grant
 *            covers; an id named again in constraints and
 *            setSinkId reaches the device it came from.
 *   PERM-T21 getNotifications returns only this site's
 *            notifications, tag stripped; another site's and
 *            untagged ones are not returned.
 *   PERM-T22 a password credential's icon is resolved before
 *            the native call: create reads the written address
 *            back, and a credential read back carries a data:
 *            icon or none.
 *   PERM-T23 usb / serial / hid connect and disconnect events
 *            are not delivered to a proxied page or worker, so
 *            a device another site was granted is not handed
 *            over without a prompt; an ordinary connect event
 *            elsewhere in the page still stands.
 *   PERM-T24 a worker's navigator.serviceWorker is the page's
 *            facade - no controller, register refused, no
 *            registrations - in dedicated, module and shared
 *            workers, so it cannot list or unregister the
 *            shell's own worker, and app badging resolves
 *            without badging the shell there too.
 *   PERM-T25 devicemotion / deviceorientation (and its
 *            absolute and compass-calibration forms) events
 *            are not delivered until the document's
 *            requestPermission for that feature is allowed,
 *            so a grant another site earned does not hand
 *            this site sensor readings through a listener
 *            alone; each feature's allowance stands alone.
 *   PERM-T26 hasStorageAccess / hasUnpartitionedCookieAccess
 *            answer true at the top and in a same-site embed,
 *            false in a cross-site embed until this document's
 *            storage-access request is allowed, and false in
 *            a sandbox-opaque embed.
 *   PERM-T27 navigator.managed and FileSystemObserver stand
 *            absent in a proxied page and worker, as in
 *            Firefox, so no site reads the enterprise managed
 *            configuration for the shared proxy origin or
 *            watches file-system changes unprompted.
 *   PERM-T28 deleting a site's data forgets its block
 *            cooldown: the feature prompts again instead of
 *            being refused without a prompt.
 *   PERM-T29 replacing window.Promise, or Promise.prototype.then,
 *            cannot forge the shell's permission decision: the
 *            native call waits for the prompt either way.
 *   PERM-T30 replacing Array.prototype.indexOf or filter cannot
 *            turn a Block into a grant.
 *   PERM-T31 replacing Function.prototype.apply cannot answer
 *            the shell's prompt itself, and replacing
 *            Function.prototype.call cannot drop the decision
 *            callback.
 *   PERM-T32 a sandboxed frame replacing Array.prototype.indexOf
 *            still opens no pop-up without allow-popups.
 *   PERM-T33 replacing window.URL cannot make a cross-origin
 *            child's document readable.
 *   PERM-T34 replacing String.prototype.replace and
 *            RegExp.prototype.test cannot leave a real address
 *            in an inserted image's load position.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { assertStable } from '../../support/stable.mjs';
import {
  decideChecked,
  promptVisible,
  waitForPrompt,
  expectApi,
  FAKE_MEDIA,
  askMedia,
  waitPerm,
} from '../../support/permission-dialog.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../../support/shell.mjs';

/* Deletes one origin's site data from Settings, as NEW-T23
 * does, leaving the Settings tab in front. */
async function deleteSiteData(page, origin, tabCount) {
  await typeAddress(page, 'yoroxy://settings', { alt: true });
  await waitForTabCount(page, tabCount);
  await waitForActiveTab(page,
    (t) => t.url === 'yoroxy://settings' && t.loadState !== 'loading');
  const settings = await activeFrame(page);
  await settings.evaluate((o) => {
    location.hash = '#site=' + encodeURIComponent(o);
  }, origin);
  await settings.waitForSelector('[data-action="delete-site-data"]',
    { timeout: 10000 });
  await settings.click('[data-action="delete-site-data"]');
  await settings.waitForSelector('#confirm-dialog[open]');
  await settings.click('#confirm-dialog button[value="confirm"]');
  await settings.waitForFunction(() =>
    /Deleted/.test(document.getElementById('site-status').textContent),
    null, { timeout: 15000, polling: 100 });
}
import { browserEngineName } from '../../support/browser.mjs';

describe('security: site permissions', () => {
  it('PERM-T11: an unknown-scheme link asks before leaving for another app', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T11', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Two schemes, one per phase: a confirmation the
        // scripted click somehow produced late names the
        // scripted scheme, so it cannot be mistaken for (or
        // clicked as) the real click's question below.
        await frame.evaluate(() => {
          for (const [id, scheme] of [
            ['ext-link-scripted', 'unknownapp123'],
            ['ext-link', 'unknownapp456'],
          ]) {
            const a = document.createElement('a');
            a.id = id;
            a.href = `${scheme}://open`;
            a.textContent = 'open in app';
            document.body.appendChild(a);
          }
        });

        // A scripted click never reaches the confirmation.
        await frame.evaluate(() => document.getElementById('ext-link-scripted').click());
        await assertStable(() => page.locator('#toasts .toast').count(), {
          windowMs: 500,
          expected: 0,
          message: 'no confirmation for a scripted click',
        });

        // Answer the confirmation from inside the interface
        // document the instant it appears, as PERM-T5 answers
        // the prompt: the click guard runs 750ms from the toast
        // being shown, and an external Playwright click - a
        // selector wait, a text read, the click's own round
        // trips - has no guarantee of landing inside it under
        // load, so the guard would go untested exactly when
        // the machine is busy. The observer clicks only the
        // real click's question (by its scheme) and only once,
        // so the question shown again after the guarded answer
        // is left for the assertions below.
        await page.ui.evaluate(() => {
          const host = document.getElementById('toasts');
          new MutationObserver(() => {
            if (window.__guardClicked) return;
            const action = [...host.querySelectorAll('.toast')]
              .find((toast) => toast.textContent.includes('unknownapp456:'))
              ?.querySelector('.toast-action');
            if (action) {
              window.__guardClicked = true;
              action.click();
            }
          }).observe(host, { childList: true, subtree: true });
        });

        // A real click asks, naming the site and the scheme,
        // and the instant answer inside the click guard does
        // not confirm: the question is shown again.
        await frame.click('#ext-link');
        await page.ui.waitForFunction(
          () => window.__guardClicked === true,
          null,
          { timeout: 15000, polling: 100 }
        );
        // Wait for the question to be back, then hold it to
        // staying exactly that question: a baseline read
        // without an expected value would pass on whatever
        // text happened to be there first, including an empty
        // or half-replaced toast.
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('wants to open a unknownapp456: link in another app'),
          null,
          { timeout: 15000, polling: 100 }
        );
        const question = await page.textContent('#toasts');
        assert.match(question, /wants to open a unknownapp456: link in another app/);
        await assertStable(() => page.textContent('#toasts'), {
          windowMs: 300,
          expected: question,
          message: 'the question returns and stays',
        });
        await assertStable(
          () => frame.evaluate(() => location.href.includes('unknownapp456')),
          {
            windowMs: 300,
            expected: false,
            message: 'answering inside the click guard does not confirm',
          },
        );

        // Dismissing settles it: nothing opens, no tab appears.
        await page.click('#toasts .toast .toast-close');
        await page.ui.waitForFunction(() => document.querySelectorAll('#toasts .toast').length === 0, null, { polling: 100 });
        const tabs = await page.evaluate(() => window.Yoroxy.shell.tabs.getTabs().length);
        assert.equal(tabs, 1, 'no tab was opened');
      });
    });
  });

  it('PERM-T12: a blob download is announced and web-share is delegated', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T12', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const blob = new Blob(['hello'], { type: 'text/plain' });
          const a = document.createElement('a');
          a.id = 'dl-link';
          a.href = URL.createObjectURL(blob);
          a.download = 'greeting.txt';
          a.textContent = 'download';
          document.body.appendChild(a);
        });
        await frame.click('#dl-link');
        await page.waitForSelector('#toasts .toast');
        assert.match(await page.textContent('#toasts'), /Download started: greeting\.txt/);

        const allow = await page.evaluate(() => {
          const iframe = document.querySelector('iframe[data-tab-id]');
          return iframe ? iframe.getAttribute('allow') : '';
        });
        assert.match(allow, /web-share 'self'/, 'web-share is delegated to the tab');
        assert.match(allow, /gamepad 'self'/, 'gamepad is delegated to the tab');
      });
    });
  });

  it('PERM-T13: closing the prompt returns focus to where it was, and guarded Allow buttons stay readable', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T13', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const input = document.createElement('input');
          input.id = 'focus-probe';
          input.value = 'hello';
          document.body.appendChild(input);
          input.focus();
          input.setSelectionRange(1, 3);
        });
        assert.equal(
          await frame.evaluate(() => document.activeElement.id),
          'focus-probe');

        await askMedia(frame, '{ video: true, audio: true }');
        await waitForPrompt(page);
        // Unchecking every feature guards Allow / Always allow
        // for as long as the prompt stands, so their guarded
        // reading can be measured without racing the timed guard.
        const boxes = page.locator(
          '.permission-feature-choice input[type="checkbox"]');
        assert.equal(await boxes.count(), 2);
        // Focus starts on the first checkbox, so Enter alone
        // still never grants. Wait for that focus to land
        // before walking: the prompt can stand visible a beat
        // before its initial focus does.
        await page.ui.waitForFunction(
          () => document.activeElement ===
            document.querySelector(
              '.permission-feature-choice input[type="checkbox"]'),
          null, { timeout: 10000, polling: 100 });
        // Tab walks the prompt in its visual order: the
        // feature checkboxes (which stand above the buttons)
        // first, then Block, Always allow, Allow, and back to
        // the first checkbox. The scrolling text and the
        // answer row are stops of their own while they
        // overflow (PERM-T16 / A-08) - whether they overflow
        // at this viewport is the engine's font metrics, not
        // a fixed shape - so measure both regions' overflow
        // and build the expected cycle from the overflow
        // itself, never from the tabIndex the implementation
        // gave them: a region that overflows is expected as
        // a stop, and its tabIndex is asserted to match, so
        // an overflowing region Tab cannot reach fails here
        // instead of dropping out of the expectation. The
        // answer row stands between the checkboxes and
        // Block, the scrolling text (which holds the
        // checkboxes) after Allow, on the way back to the
        // first checkbox.
        const regions = await page.ui.evaluate(() => {
          const measure = (selector) => {
            const el = document.querySelector(selector);
            return {
              overflow: el.scrollHeight > el.clientHeight ||
                el.scrollWidth > el.clientWidth,
              tabIndex: el.tabIndex,
            };
          };
          return {
            scroll: measure('.permission-scroll'),
            actions: measure('.permission-actions'),
          };
        });
        for (const [name, region] of [
          ['scrolling text', regions.scroll],
          ['answer row', regions.actions],
        ]) {
          assert.equal(region.tabIndex, region.overflow ? 0 : -1,
            `the ${name} is a Tab stop exactly while it ` +
            `overflows (regions: ${JSON.stringify(regions)})`);
        }
        const cycle = [
          'camera', 'microphone',
          ...(regions.actions.overflow
            ? ['permission-actions'] : []),
          'permission-block', 'permission-always',
          'permission-allow',
          ...(regions.scroll.overflow
            ? ['permission-scroll'] : []),
        ];
        const tabStops = [];
        for (let i = 0; i <= cycle.length; i++) {
          tabStops.push(await page.ui.evaluate(() => {
            const el = document.activeElement;
            return el.id || el.getAttribute('data-feature') ||
              el.className || el.tagName;
          }));
          await page.keyboard.press('Tab');
        }
        assert.deepEqual(tabStops, [...cycle, cycle[0]],
          'the prompt Tab order follows its visual order and ' +
          `wraps (regions: ${JSON.stringify(regions)})`);
        await boxes.nth(0).uncheck();
        await boxes.nth(1).uncheck();
        // The guarded colours transition in; judge the settled
        // reading, not a mid-transition frame.
        await page.ui.evaluate(async () => {
          await Promise.allSettled(
            [...document.querySelectorAll('.permission-btn')]
              .flatMap((el) => el.getAnimations().map((a) => a.finished)));
        });
        const guarded = await page.ui.evaluate(() => {
          const read = (id) => {
            const el = document.getElementById(id);
            const s = getComputedStyle(el);
            return {
              ariaDisabled: el.getAttribute('aria-disabled'),
              opacity: s.opacity,
              color: s.color,
              background: s.backgroundColor,
            };
          };
          return { allow: read('permission-allow'), always: read('permission-always') };
        });
        const ratio = (fg, bg) => {
          const parse = (value) => value.match(/[\d.]+/g)
            .slice(0, 3).map((n) => Number(n) / 255);
          const luminance = ([r, g, b]) => {
            const f = (x) => (x <= 0.03928 ? x / 12.92
              : ((x + 0.055) / 1.055) ** 2.4);
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const [hi, lo] = [luminance(parse(fg)), luminance(parse(bg))]
            .sort((a, b) => b - a);
          return (hi + 0.05) / (lo + 0.05);
        };
        for (const [name, btn] of Object.entries(guarded)) {
          assert.equal(btn.ariaDisabled, 'true', `${name} reads unavailable`);
          assert.equal(btn.opacity, '1', `${name} is not faded as a whole`);
          const r = ratio(btn.color, btn.background);
          assert.ok(r >= 4.5,
            `guarded ${name} text ${btn.color} on ${btn.background} is ${r.toFixed(2)}:1, under 4.5:1`);
        }

        // Dismissing returns focus to the page element that had
        // it, selection included, not to the interface body.
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        await frame.waitForFunction(
          () => document.activeElement.id === 'focus-probe',
          null, { timeout: 10000, polling: 100 });
        assert.deepEqual(
          await frame.evaluate(() => {
            const el = document.getElementById('focus-probe');
            return [document.hasFocus(), el.selectionStart, el.selectionEnd];
          }),
          [true, 1, 3]);

        // Focus that was in the interface returns there instead:
        // the page element does not take it back.
        await page.click('#address');
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        await page.ui.waitForFunction(
          () => document.activeElement.id === 'address',
          null, { timeout: 10000, polling: 100 });
        assert.equal(
          await frame.evaluate(() => document.hasFocus()), false,
          'the page does not take focus back from the address bar');
      });
    });
  });

  it('PERM-T14: battery, worker scope, and a delegation-denied frame are refused without a prompt', async () => {
    await withShellTest({
      injected: true,
      contextOptions: {
        permissions: ['geolocation', 'notifications'],
        geolocation: { latitude: 35.68, longitude: 139.69 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T14', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);

        // The browser holds geolocation and notifications granted
        // for the proxy origin; none of that may read through.
        const pageBattery = await frame.evaluate(() => (
          typeof navigator.getBattery === 'function'
            ? navigator.getBattery().then(
              (battery) => 'level:' + battery.level,
              (err) => 'error:' + err.name)
            : 'absent'
        ));
        if (expectApi('navigator.getBattery', pageBattery !== 'absent',
          ['chromium'])) {
          assert.equal(pageBattery, 'error:NotAllowedError',
            'getBattery is refused in the page');
          assert.equal(
            await frame.evaluate(() => navigator.permissions
              .query({ name: 'battery' }).then(
                (status) => status.state,
                (err) => 'error:' + err.name)),
            'denied', 'the battery query answer is denied');
        }

        const worker = await frame.evaluate(() => new Promise(
          (resolve, reject) => {
            const script = [
              '(async () => {',
              '  const out = {};',
              '  out.battery = navigator.getBattery',
              '    ? await navigator.getBattery().then(',
              '        (b) => "level:" + b.level,',
              '        (e) => "error:" + e.name)',
              '    : "absent";',
              '  out.queryGeo = await navigator.permissions',
              '    .query({ name: "geolocation" }).then(',
              '      (s) => s.state, (e) => "error:" + e.name);',
              '  out.queryBattery = await navigator.permissions',
              '    .query({ name: "battery" }).then(',
              '      (s) => s.state, (e) => "error:" + e.name);',
              '  out.queryDenied = {};',
              '  for (const name of ["nfc", "accelerometer",',
              '      "gyroscope", "magnetometer"]) {',
              '    out.queryDenied[name] = await navigator.permissions',
              '      .query({ name }).then(',
              '        (s) => s.state, (e) => "error:" + e.name);',
              '  }',
              '  const list = async (api, method) => api',
              '    ? await api[method]().then(',
              '        (d) => "count:" + d.length,',
              '        (e) => "error:" + e.name)',
              '    : "absent";',
              '  out.usb = await list(navigator.usb, "getDevices");',
              '  out.hid = await list(navigator.hid, "getDevices");',
              '  out.serial = await list(navigator.serial, "getPorts");',
              '  out.bluetooth = await list(',
              '    navigator.bluetooth, "getDevices");',
              '  out.notification = typeof Notification === "function"',
              '    ? Notification.permission + ":" +',
              '      await Notification.requestPermission()',
              '    : "absent";',
              '  out.notificationCtor = await new Promise((done) => {',
              '    if (typeof Notification !== "function") {',
              '      done("absent"); return;',
              '    }',
              '    const n = new Notification("probe");',
              '    n.onerror = () => done("error");',
              '    n.onshow = () => done("shown");',
              '    setTimeout(() => done("timeout"), 2000);',
              '  });',
              '  postMessage(out);',
              '})().catch((e) => postMessage(',
              '  { fatal: String((e && e.message) || e) }));',
            ].join('\n');
            const w = new Worker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })));
            // Bounded: a worker that never answers (a call
            // held on a browser prompt no test can answer,
            // say) fails this test by name instead of hanging
            // the whole spec file into its budget and taking
            // the tests after it down unnamed.
            const timer = setTimeout(() => {
              w.terminate();
              reject(new Error(
                'the worker probe did not answer within 15s'));
            }, 15000);
            w.onmessage = (e) => {
              clearTimeout(timer);
              w.terminate();
              resolve(e.data);
            };
            w.onerror = (e) => {
              clearTimeout(timer);
              reject(new Error(e.message));
            };
          }));
        assert.equal(worker.fatal, undefined,
          `the worker probe ran: ${JSON.stringify(worker)}`);
        // Chromium exposes no getBattery in a worker at all, and
        // it stays absent there; a browser that exposes it gets
        // the refusal.
        assert.ok(
          browserEngineName() === 'chromium'
            ? worker.battery === 'absent'
            : worker.battery === 'absent' ||
              worker.battery === 'error:NotAllowedError',
          `getBattery is absent or refused in the worker, got: ${worker.battery}`);
        assert.equal(worker.queryGeo, 'prompt',
          'a worker query never reads another site grant');
        assert.ok(
          worker.queryBattery === 'denied' ||
            worker.queryBattery === 'error:TypeError',
          `the worker battery query is denied, got: ${worker.queryBattery}`);
        // The names the page answers denied outright answer
        // denied in a worker too, never the browser's state
        // for the shared proxy origin.
        assert.deepEqual(worker.queryDenied, {
          nfc: 'denied', accelerometer: 'denied',
          gyroscope: 'denied', magnetometer: 'denied',
        }, 'the worker nfc and motion-sensor queries are denied');
        for (const name of ['usb', 'hid', 'serial', 'bluetooth']) {
          assert.ok(
            worker[name] === 'absent' || worker[name] === 'count:0',
            `the worker ${name} list is empty, got: ${worker[name]}`);
        }
        assert.ok(
          worker.notification === 'absent' ||
            worker.notification === 'default:denied' ||
            worker.notification === 'denied:denied',
          `worker Notification is refused, got: ${worker.notification}`);
        assert.ok(
          worker.notificationCtor === 'absent' ||
            worker.notificationCtor === 'error',
          `a worker notification is never shown, got: ${worker.notificationCtor}`);
        assert.equal(await promptVisible(page), false,
          'no prompt for the worker probe');

        // A frame the embedding page denied geolocation to is
        // refused at once: no shell prompt the native call could
        // only refuse after an Allow.
        await frame.evaluate(() => {
          window.__childLoaded = new Promise((resolve) => {
            const el = document.createElement('iframe');
            el.id = 'denied-frame';
            el.setAttribute('allow', "geolocation 'none'");
            el.addEventListener('load', () => resolve(true));
            el.src = '/';
            document.body.appendChild(el);
          });
        });
        await frame.evaluate(() => window.__childLoaded);
        // The fixture home page embeds its own frame; the denied
        // frame is the one that loaded the home page again.
        let child = null;
        for (const candidate of frame.childFrames()) {
          const title = await candidate.evaluate(
            () => document.title).catch(() => null);
          if (title === 'Target Home') child = candidate;
        }
        assert.ok(child, 'the nested frame loaded through the proxy');
        const childOutcome = await child.evaluate(() => new Promise(
          (resolve) => {
            navigator.geolocation.getCurrentPosition(
              () => resolve('granted'),
              (err) => resolve('error:' + err.code));
          }));
        assert.equal(childOutcome, 'error:1',
          'a delegation-denied frame is refused geolocation');
        assert.equal(
          await child.evaluate(() => navigator.permissions
            .query({ name: 'geolocation' }).then(
              (status) => status.state,
              (err) => 'error:' + err.name)),
          'denied', 'its query answer is denied');
        assert.equal(await promptVisible(page), false,
          'no prompt for a delegation-denied request');
      });
    });
  });

  it('PERM-T15: the prompt hides behind another tab and returns unanswered', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T15', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        const title = await waitForPrompt(page);
        assert.ok(title.includes('camera'), `prompt names the camera: ${title}`);

        // Alt+T opens a New Tab in front; the prompt does not
        // stand over it, and the asking tab carries the badge.
        await page.keyboard.press('Alt+t');
        await waitForTabCount(page, 2);
        await page.ui.waitForFunction(
          () => document.getElementById('permission-backdrop').hidden,
          null,
          { timeout: 15000, polling: 100 },
        );
        let tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the New Tab is in front');
        assert.match(
          await page.ui.evaluate(() => document
            .querySelector('.tab:nth-child(1) .tab-hit')
            .getAttribute('aria-label')),
          /1 permission request waiting/,
          'the asking tab shows the waiting badge');
        assert.equal(await frame.evaluate(() => window.__perm), 'pending',
          'hiding does not answer the request');

        // Coming back shows the same prompt again; answering it
        // there settles the original request.
        await page.click('.tab:nth-child(1)');
        const titleAgain = await waitForPrompt(page);
        assert.equal(titleAgain, title);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        assert.doesNotMatch(
          await page.ui.evaluate(() => document
            .querySelector('.tab:nth-child(1) .tab-hit')
            .getAttribute('aria-label')),
          /permission request waiting/);
      });
    });
  });

  it('PERM-T16: on a low screen the overflowing prompt text is a keyboard-scrollable Tab stop', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: {
        permissions: ['camera'],
        viewport: { width: 380, height: 240 },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T16', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        // One feature, so no checkbox stands in the scrolling
        // text: the text overflows its room, focus starts on
        // Block below it, and the consequences stand below the
        // fold. The region itself is the stop that reaches them.
        const low = await page.ui.evaluate(() => {
          const s = document.querySelector('.permission-scroll');
          return {
            overflow: s.scrollHeight > s.clientHeight,
            tabIndex: s.tabIndex,
            active: document.activeElement.id,
          };
        });
        assert.deepEqual(low, {
          overflow: true, tabIndex: 0, active: 'permission-block',
        });
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.ui.evaluate(() =>
          document.activeElement.className), 'permission-scroll',
        'Shift+Tab from Block lands on the scrolling text');
        await page.keyboard.press('End');
        await page.ui.waitForFunction(() => {
          const s = document.querySelector('.permission-scroll');
          return s.scrollTop >= s.scrollHeight - s.clientHeight - 1;
        }, null, { timeout: 10000, polling: 100 });
        const scrolled = await page.ui.evaluate(() => {
          const s = document.querySelector('.permission-scroll');
          const c = document.getElementById('permission-consequences')
            .getBoundingClientRect();
          return {
            atEnd: s.scrollTop >= s.scrollHeight - s.clientHeight - 1,
            consequencesInView: c.bottom <= innerHeight,
          };
        });
        assert.deepEqual(scrolled,
          { atEnd: true, consequencesInView: true },
          'End scrolls the consequences into view');
        const stops = [];
        for (let i = 0; i < 4; i++) {
          stops.push(await page.ui.evaluate(() =>
            document.activeElement.id || document.activeElement.className));
          await page.keyboard.press('Tab');
        }
        assert.deepEqual(stops,
          ['permission-scroll', 'permission-block',
            'permission-always', 'permission-allow'],
          'the low-screen Tab order follows the visual order');
        // At a height where the whole text fits, the region is
        // no stop: the cycle is the answer buttons alone.
        await page.setViewportSize({ width: 900, height: 800 });
        // Focus stands on the scroll region from the low
        // screen; one Tab leaves it and re-judges the overflow.
        await page.keyboard.press('Tab');
        const stopsNormal = [];
        for (let i = 0; i < 4; i++) {
          stopsNormal.push(await page.ui.evaluate(() =>
            document.activeElement.id || document.activeElement.className));
          await page.keyboard.press('Tab');
        }
        assert.ok(!stopsNormal.includes('permission-scroll'),
          `no scroll stop when the text fits: ${stopsNormal.join(' -> ')}`);
        assert.equal(await page.ui.evaluate(() =>
          document.querySelector('.permission-scroll').tabIndex), -1);
        await page.keyboard.press('Escape');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
      });
    });
  });

  it('PERM-T17: unprompted query answers, badging, policy enumeration, capability queries', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T17', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const out = await frame.evaluate(async () => {
          const q = (name) => navigator.permissions.query({ name }).then(
            (status) => status.state,
            (err) => 'error:' + err.name);
          const result = {};
          result.persistedBefore = await navigator.storage.persisted();
          result.queryPersistent = await q('persistent-storage');
          result.persist = await navigator.storage.persist();
          result.persistedAfter = await navigator.storage.persisted();
          result.queryPersistentAfter = await q('persistent-storage');
          result.queryEncryptedMedia = await q('encrypted-media');
          result.queryWakeLock = await q('screen-wake-lock');
          result.querySpeaker = await q('speaker-selection');
          result.queryPasskey = await q('publickey-credentials-get');
          result.setAppBadge = typeof navigator.setAppBadge === 'function'
            ? await navigator.setAppBadge(5).then(
              () => 'resolved', (err) => 'error:' + err.name)
            : 'absent';
          result.setAppBadgeBad = typeof navigator.setAppBadge === 'function'
            ? await navigator.setAppBadge(Symbol('x')).then(
              () => 'resolved', (err) => 'error:' + err.name)
            : 'absent';
          result.clearAppBadge = typeof navigator.clearAppBadge === 'function'
            ? await navigator.clearAppBadge().then(
              () => 'resolved', (err) => 'error:' + err.name)
            : 'absent';
          const policy = document.featurePolicy || document.permissionsPolicy;
          result.allowedFeatures = policy &&
            typeof policy.allowedFeatures === 'function'
            ? policy.allowedFeatures() : null;
          result.allowsBattery = policy &&
            typeof policy.allowsFeature === 'function'
            ? policy.allowsFeature('battery') : null;
          result.clientCapabilities =
            typeof PublicKeyCredential === 'function' &&
            typeof PublicKeyCredential.getClientCapabilities === 'function'
              ? Object.keys(
                await PublicKeyCredential.getClientCapabilities()).length
              : 'absent';
          result.conditionalMediation =
            typeof PublicKeyCredential === 'function' &&
            typeof PublicKeyCredential
              .isConditionalMediationAvailable === 'function'
              ? await PublicKeyCredential.isConditionalMediationAvailable()
              : 'absent';
          return result;
        });
        // 'granted' for persistent storage is the browser's word
        // for storage actually persisted: the query follows
        // persisted(), before and after persist() is asked, and
        // persist() itself runs without a shell prompt.
        assert.equal(out.queryPersistent,
          out.persistedBefore ? 'granted' : 'prompt',
          `persistent-storage query follows persisted(): ${JSON.stringify(out)}`);
        assert.equal(out.queryPersistentAfter,
          out.persistedAfter ? 'granted' : 'prompt',
          'persistent-storage query still follows persisted() after persist()');
        assert.equal(typeof out.persist, 'boolean',
          'persist() answers natively without a prompt');
        // The identifying form prompts and a query cannot name a
        // form, so no blanket granted stands for encrypted media
        // in a fresh shell; a wake lock and speaker selection,
        // which never prompt, answer granted.
        assert.equal(out.queryEncryptedMedia, 'prompt',
          'encrypted-media query is not a blanket granted');
        assert.equal(out.queryWakeLock, 'granted',
          'screen-wake-lock query answers granted');
        assert.equal(out.querySpeaker, 'granted',
          'speaker-selection query answers granted');
        assert.equal(await promptVisible(page), false,
          'no prompt for the unprompted queries');
        if (expectApi('navigator.setAppBadge',
          out.setAppBadge !== 'absent', ['chromium'])) {
          assert.equal(out.setAppBadge, 'resolved',
            'setAppBadge resolves without badging the shell');
          assert.equal(out.setAppBadgeBad, 'error:TypeError',
            'setAppBadge still refuses a value WebIDL refuses');
          assert.equal(out.clearAppBadge, 'resolved',
            'clearAppBadge resolves without badging the shell');
        }
        if (out.allowedFeatures !== null) {
          for (const feature of ['camera', 'geolocation', 'encrypted-media']) {
            assert.ok(out.allowedFeatures.includes(feature),
              `allowedFeatures lists the delegated ${feature}`);
          }
          for (const feature of ['battery', 'accelerometer', 'ch-ua']) {
            assert.ok(!out.allowedFeatures.includes(feature),
              `allowedFeatures does not list the denied ${feature}`);
          }
          assert.equal(out.allowsBattery, false,
            'allowsFeature answers for a denied feature');
        }
        if (expectApi('PublicKeyCredential.getClientCapabilities',
          out.clientCapabilities !== 'absent',
          ['chromium', 'firefox'])) {
          assert.ok(out.clientCapabilities > 0,
            'capability queries answer natively');
          assert.equal(typeof out.conditionalMediation, 'boolean',
            'conditional mediation answers natively');
          assert.equal(out.queryPasskey, 'denied',
            'the ceremony query still answers denied');
        }
      });
    });
  });

  it('PERM-T18: Bluetooth and HID are exposed and prompt by name', async () => {
    // This Chromium exposes no Bluetooth without the feature flag
    // (measured: absent on a plain secure page, present with it);
    // HID needs no flag.
    await withShellTest({
      injected: true,
      browserArgs: browserEngineName() === 'chromium'
        ? ['--enable-features=WebBluetooth,WebBluetoothScanning']
        : [],
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T18', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const present = await frame.evaluate(async () => ({
          bluetooth: !!navigator.bluetooth &&
            typeof Bluetooth === 'function',
          hid: !!navigator.hid && typeof HID === 'function',
          queryBluetooth: (await navigator.permissions
            .query({ name: 'bluetooth' })).state,
          queryHid: (await navigator.permissions
            .query({ name: 'hid' })).state,
        }));
        if (!expectApi('navigator.bluetooth', present.bluetooth,
          ['chromium'])) return;
        assert.equal(present.hid, true,
          'navigator.hid stands exposed beside Bluetooth');
        assert.equal(present.queryBluetooth, 'prompt',
          'the bluetooth query answers the shell state');
        assert.equal(present.queryHid, 'prompt',
          'the hid query answers the shell state');
        // The device list is gated like the picker: a Block is an
        // empty list, never a list a proxy-origin grant made.
        await frame.evaluate(() => {
          window.__perm = navigator.hid.getDevices().then(
            (devices) => 'count:' + devices.length,
            (err) => 'error:' + err.name);
        });
        const hidTitle = await waitForPrompt(page);
        assert.ok(hidTitle.includes('HID'),
          `the prompt names HID devices: ${hidTitle}`);
        await decideChecked(page, 'block');
        assert.equal(await frame.evaluate(() => window.__perm),
          'count:0', 'a blocked HID list is empty');
        await frame.evaluate(() => {
          window.__perm = navigator.bluetooth
            .requestDevice({ acceptAllDevices: true }).then(
              () => 'granted',
              (err) => 'error:' + err.name);
        });
        const btTitle = await waitForPrompt(page);
        assert.ok(btTitle.includes('Bluetooth'),
          `the prompt names Bluetooth devices: ${btTitle}`);
        await decideChecked(page, 'block');
        assert.equal(await frame.evaluate(() => window.__perm),
          'error:NotFoundError',
          'a blocked Bluetooth picker is a cancelled picker');
      });
    });
  });

  it('PERM-T19: XSLTProcessor and NDEFReader are absent, nfc query denied', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T19', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const seen = await frame.evaluate(async () => ({
          xslt: typeof window.XSLTProcessor,
          ndef: typeof window.NDEFReader,
          nfcQuery: await navigator.permissions.query({ name: 'nfc' })
            .then((status) => status.state, (err) => 'error:' + err.name),
        }));
        // The browser fetches a stylesheet's includes itself,
        // outside the proxy, and Web NFC has no feature to
        // confirm it under: both constructors stand absent, as
        // XSLTProcessor does in Chromium and NDEFReader on the
        // desktop.
        assert.equal(seen.xslt, 'undefined', 'no XSLTProcessor in a proxied page');
        assert.equal(seen.ndef, 'undefined', 'no NDEFReader in a proxied page');
        assert.equal(seen.nfcQuery, 'denied',
          'the nfc query answers denied, not the browser state');
        assert.equal(await promptVisible(page), false, 'no prompt for either');
      });
    });
  });

  it('PERM-T20: device ids are hashed per site and labels follow the site grant', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T20', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const enumerate = () => frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.mediaDevices.enumerateDevices().then(
            (devices) => {
              window.__devices = devices;
              window.__perm = devices.map((d) => ({
                kind: d.kind, deviceId: d.deviceId, label: d.label,
                groupId: d.groupId,
                instance: d instanceof MediaDeviceInfo,
                json: d.toJSON(),
              }));
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await enumerate();
        const title = await waitForPrompt(page);
        assert.ok(title.includes('list your media devices'), title);
        await decideChecked(page, 'allow');
        const devices = await waitPerm(frame);
        assert.ok(Array.isArray(devices), `device list, got: ${devices}`);
        assert.ok(devices.length > 0,
          'the fake devices stand in the list on both engines');
        // The browser holds camera and microphone for the proxy
        // origin, so its own list carries labels and its own
        // ids; this site was granted neither yet, so no label
        // crosses and every id is the hashed form.
        for (const device of devices) {
          assert.equal(device.label, '',
            `no label before this site's grant: ${JSON.stringify(device)}`);
          assert.equal(device.instance, true, 'a MediaDeviceInfo');
          assert.deepEqual(device.json, {
            deviceId: device.deviceId, kind: device.kind,
            label: device.label, groupId: device.groupId,
          });
          if (device.deviceId) {
            assert.match(device.deviceId, /^[0-9a-f]{32}$/,
              `hashed deviceId, got: ${device.deviceId}`);
          }
          if (device.groupId) {
            assert.match(device.groupId, /^[0-9a-f]{32}$/,
              `hashed groupId, got: ${device.groupId}`);
          }
        }
        // Chromium names the devices before any grant, Firefox
        // answers empty ids until one exists; either way no id
        // crosses in the browser's own form.
        assert.ok(devices.some((d) => d.kind === 'videoinput'),
          'a video input stands in the list');

        // Capturing from the camera is this site's grant: the
        // track names the device by the id the list handed out.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.mediaDevices.getUserMedia({ video: true }).then(
            (stream) => {
              const track = stream.getVideoTracks()[0];
              window.__perm = {
                settings: track.getSettings(),
                capabilities: track.getCapabilities
                  ? track.getCapabilities() : null,
              };
              stream.getTracks().forEach((t) => t.stop());
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        const captured = await waitPerm(frame);
        assert.match(captured.settings.deviceId, /^[0-9a-f]{32}$/,
          'track settings name the device by its hashed id');
        if (captured.capabilities) {
          assert.equal(captured.capabilities.deviceId,
            captured.settings.deviceId,
            'track capabilities name the same id');
        }
        const videoId = captured.settings.deviceId;

        // The list again, held for the document: the camera
        // label crosses now, the microphone and output labels
        // still do not.
        await enumerate();
        const again = await waitPerm(frame);
        assert.ok(Array.isArray(again), `device list again, got: ${again}`);
        for (const device of again) {
          if (device.kind === 'videoinput') {
            assert.notEqual(device.label, '',
              'the camera label after this site\'s camera grant');
          } else {
            assert.equal(device.label, '',
              `no ${device.kind} label without its grant`);
          }
        }
        const video = again.find((d) => d.kind === 'videoinput');
        assert.equal(video.deviceId, videoId,
          'the list names the captured device by the same id');
        assert.equal(video.groupId, captured.settings.groupId,
          'the list names its group by the same id');
        const output = again.find((d) => d.kind === 'audiooutput');

        // An id named again reaches the device it came from:
        // setSinkId by the enumerated output id, read back as
        // the same id, and a capture constrained to the
        // enumerated camera id.
        if (output && output.deviceId) {
          const sink = await frame.evaluate((deviceId) => {
            const audio = document.createElement('audio');
            return audio.setSinkId(deviceId).then(
              () => 'sink:' + audio.sinkId,
              (err) => 'error:' + err.name);
          }, output.deviceId);
          assert.equal(sink, 'sink:' + output.deviceId,
            'setSinkId by the enumerated id, read back unchanged');
        }
        await frame.evaluate((deviceId) => {
          window.__perm = 'pending';
          navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: deviceId } },
          }).then(
            (stream) => {
              window.__perm = 'granted:' +
                stream.getVideoTracks()[0].getSettings().deviceId;
              stream.getTracks().forEach((t) => t.stop());
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        }, videoId);
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:' + videoId,
          'a capture constrained to the enumerated id');
      });
    });
  });

  it('PERM-T21: getNotifications returns only this site\'s notifications', async () => {
    await withShellTest({
      injected: true,
      // The page cannot reach a registration of its own (the
      // serviceWorker facade hands out none), so the native
      // list is stood in for before the patch installs: what
      // is judged here is the filtering of the list the native
      // call returns, which is the patch's own work.
      beforeShell: async (context, { fixtureBase }) => {
        await context.addInitScript((origin) => {
          window.__fakeOrigin = origin;
          if (!window.ServiceWorkerRegistration) return;
          Object.defineProperty(
            window.ServiceWorkerRegistration.prototype,
            'getNotifications',
            {
              value: function (filter) {
                window.__fakeFilter = filter || null;
                return Promise.resolve(window.__fakeNotifications || []);
              },
              writable: true, configurable: true,
            });
          Object.defineProperty(
            window.ServiceWorkerRegistration.prototype,
            'showNotification',
            {
              value: function (title, options) {
                window.__shownOptions = options || null;
                return Promise.resolve();
              },
              writable: true, configurable: true,
            });
        }, new URL(fixtureBase).origin);
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T21', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const make = (title, tag) => ({
            title, tag, dir: 'auto', lang: '', body: '',
            icon: '', badge: '', image: '', data: null,
            renotify: false, requireInteraction: false,
            silent: null, vibrate: [], timestamp: 0, actions: [],
            close() { window.__closed = title; },
            addEventListener() {},
          });
          window.__fakeNotifications = [
            make('mine', window.__fakeOrigin + '\nmine-tag'),
            make('theirs', 'https://other.example\ntheir-tag'),
            make('untagged', ''),
          ];
          window.__perm = 'pending';
          const registration = Object.create(
            ServiceWorkerRegistration.prototype);
          registration.getNotifications().then(
            (list) => {
              window.__perm = list.map((n) => ({
                title: n.title, tag: n.tag,
                instance: n instanceof Notification,
              }));
              if (list[0]) list[0].close();
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        const list = await waitPerm(frame);
        assert.deepEqual(list, [{
          title: 'mine', tag: 'mine-tag', instance: true,
        }], 'only this site\'s notification, tag stripped');
        assert.equal(await frame.evaluate(() => window.__closed), 'mine',
          'close reaches the native notification');

        // A filter by tag names the namespaced tag natively.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const registration = Object.create(
            ServiceWorkerRegistration.prototype);
          registration.getNotifications({ tag: 'mine-tag' }).then(
            (found) => { window.__perm = 'count:' + found.length; },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'count:1');
        assert.equal(
          await frame.evaluate(() => window.__fakeFilter.tag),
          new URL(fixtureBase).origin + '\nmine-tag',
          'the native filter carries the namespaced tag');

        // An action's icon is resolved like the top-level icon:
        // the native call is handed data: addresses, never the
        // real one the browser would fetch as written.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const registration = Object.create(
            ServiceWorkerRegistration.prototype);
          const icon = new URL('/icon.png?action-secret=1',
            document.baseURI).href;
          registration.showNotification('probe', {
            icon,
            actions: [{ action: 'open', title: 'Open', icon }],
          }).then(
            () => {
              window.__perm = {
                icon: window.__shownOptions.icon,
                actionIcon: window.__shownOptions.actions[0].icon,
              };
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        const shown = await waitPerm(frame);
        assert.ok(shown.icon.startsWith('data:image/'),
          'the notification icon is handed over as data: ' +
            shown.icon);
        assert.ok(shown.actionIcon.startsWith('data:image/'),
          'the action icon is handed over as data: ' +
            shown.actionIcon);
      });
    });
  });

  it('PERM-T22: a credential icon is resolved before the native call', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T22', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const hasCredential = await frame.evaluate(
          () => typeof window.PasswordCredential !== 'undefined');
        if (!expectApi('PasswordCredential', hasCredential, ['chromium'])) {
          return;
        }
        const icon = fixtureBase + '/icon.png';
        await frame.evaluate((iconURL) => {
          window.__perm = 'pending';
          navigator.credentials.create({
            password: {
              id: 'user@example', password: 'secret',
              name: 'User', iconURL,
            },
          }).then(
            (credential) => {
              window.__credential = credential;
              window.__perm = {
                id: credential.id, type: credential.type,
                name: credential.name, iconURL: credential.iconURL,
                password: credential.password,
                instance: credential instanceof PasswordCredential,
              };
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        }, icon);
        const title = await waitForPrompt(page);
        assert.ok(title.includes('saved credentials'), title);
        await decideChecked(page, 'allow');
        assert.deepEqual(await waitPerm(frame), {
          id: 'user@example', type: 'password', name: 'User',
          iconURL: icon, password: 'secret', instance: true,
        }, 'create reads the written icon address back');

        // Storing the credential create handed back, then
        // reading it back silently: the stored icon is the
        // data: form, never the real address. Headless
        // Chromium has no credential service and the native
        // store / get refuse with NotSupportedError there; what
        // is judged is that the call reaches the native API in
        // a form it accepts, after the prompt.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.credentials.store(window.__credential).then(
            () => { window.__perm = 'stored'; },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        const stored = await waitPerm(frame);
        assert.ok(stored === 'stored' ||
          stored === 'error:NotSupportedError',
        `store reaches the native call, got: ${stored}`);
        await frame.evaluate(() => {
          window.__perm = 'pending';
          navigator.credentials.get({
            password: true, mediation: 'silent',
          }).then(
            (credential) => {
              window.__perm = credential
                ? { id: credential.id, iconURL: credential.iconURL }
                : 'none';
            },
            (err) => { window.__perm = 'error:' + err.name; },
          );
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        const readBack = await waitPerm(frame);
        if (readBack !== 'none' &&
            readBack !== 'error:NotSupportedError') {
          assert.equal(readBack.id, 'user@example');
          assert.ok(
            readBack.iconURL === '' ||
              readBack.iconURL.startsWith('data:'),
            `a read-back icon is data: or none, got: ${readBack.iconURL}`);
        }
      });
    });
  });
  it('PERM-T23: device connect and disconnect events are not delivered', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T23', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // A connect event hands over a usable device a grant
        // made available to the shared proxy origin: delivered
        // as written, a site could open a device another site
        // was granted with no prompt naming it. The dispatch
        // here is synthetic - no device stands behind it - and
        // judges the same listener order a browser-fired event
        // meets: the patch registered first, so neither a page
        // listener nor an onconnect / ondisconnect handler is
        // reached.
        const seen = await frame.evaluate(() => {
          const out = { present: [], heard: [] };
          for (const name of ['usb', 'serial', 'hid']) {
            const target = navigator[name];
            if (!target) continue;
            out.present.push(name);
            for (const type of ['connect', 'disconnect']) {
              target.addEventListener(type, () => {
                out.heard.push(name + ':' + type + ':listener');
              });
              target['on' + type] = () => {
                out.heard.push(name + ':' + type + ':handler');
              };
              target.dispatchEvent(new Event(type));
              target['on' + type] = null;
            }
          }
          // An ordinary connect event elsewhere in the page is
          // the page's own and still stands.
          const el = document.createElement('div');
          el.addEventListener('connect', () => out.heard.push('div'));
          el.dispatchEvent(new Event('connect'));
          return out;
        });
        if (expectApi('navigator.usb', seen.present.includes('usb'),
          ['chromium'])) {
          assert.deepEqual(seen.present, ['usb', 'serial', 'hid'],
            'usb, serial and hid stand exposed');
        }
        assert.deepEqual(seen.heard, ['div'],
          'no device connect or disconnect event is delivered');

        // The same line in a worker, whose device lists are
        // empty and pickers refuse: the event must not hand
        // the device over there either.
        const worker = await frame.evaluate(() => new Promise(
          (resolve, reject) => {
            const script = [
              'const out = { present: [], heard: [] };',
              'for (const name of ["usb", "serial", "hid"]) {',
              '  const target = navigator[name];',
              '  if (!target) continue;',
              '  out.present.push(name);',
              '  for (const type of ["connect", "disconnect"]) {',
              '    target.addEventListener(type, () => {',
              '      out.heard.push(name + ":" + type);',
              '    });',
              '    target.dispatchEvent(new Event(type));',
              '  }',
              '}',
              'postMessage(out);',
            ].join('\n');
            const w = new Worker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })));
            const timer = setTimeout(() => {
              w.terminate();
              reject(new Error(
                'the worker probe did not answer within 15s'));
            }, 15000);
            w.onmessage = (e) => {
              clearTimeout(timer);
              w.terminate();
              resolve(e.data);
            };
            w.onerror = (e) => {
              clearTimeout(timer);
              reject(new Error(e.message));
            };
          }));
        if (browserEngineName() === 'chromium') {
          assert.deepEqual(worker.present, seen.present,
            'the worker exposes the same device APIs as the page');
        }
        assert.deepEqual(worker.heard, [],
          'no device event is delivered in a worker');
        assert.equal(await promptVisible(page), false,
          'no prompt for a device event');
      });
    });
  });
  it('PERM-T24: a worker serviceWorker is the facade, and badging is a no-op there', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase, appBase }) => {
      await withFailureArtifacts('PERM-T24', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Where a browser exposes the container in a worker
        // scope (Firefox), the native one lists the shell's
        // own registration and unregisters it; the prelude's
        // facade must stand in every worker kind instead.
        const out = await frame.evaluate(async (withModule) => {
          const body = [
            'async function run(send) {',
            '  const out = {};',
            '  try {',
            '    const sw = navigator.serviceWorker;',
            '    out.present = !!sw;',
            '    out.controller = sw ? sw.controller : "absent";',
            '    out.instanceofContainer =',
            '      typeof ServiceWorkerContainer === "function"',
            '        ? sw instanceof ServiceWorkerContainer',
            '        : "no-interface";',
            '    out.registrations = sw',
            '      ? (await sw.getRegistrations()).length : "absent";',
            '    out.registration = sw',
            '      ? String(await sw.getRegistration()) : "absent";',
            '    out.register = sw',
            '      ? await sw.register("/sw.js").then(',
            '          () => "resolved", (e) => "error:" + e.name)',
            '      : "absent";',
            '    delete navigator.serviceWorker;',
            '    const again = navigator.serviceWorker;',
            '    out.afterDelete = again',
            '      ? (await again.getRegistrations()).length',
            '      : "absent";',
            '    out.sameAfterDelete = again === sw;',
            '    const badge = async (key, arg) =>',
            '      typeof navigator[key] === "function"',
            '        ? await navigator[key](arg).then(',
            '            () => "resolved", (e) => "error:" + e.name)',
            '        : "absent";',
            '    out.badge = await badge("setAppBadge", 3);',
            '    out.badgeBigint = await badge("setAppBadge", 3n);',
            '    out.clearBadge = await badge("clearAppBadge");',
            '  } catch (e) {',
            '    out.fatal = String((e && e.message) || e);',
            '  }',
            '  send(out);',
            '}',
          ].join('\n');
          const runDedicated = (opts) => new Promise((resolve) => {
            const script = body +
              '\nrun((out) => postMessage(out));';
            const w = new Worker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })),
              opts);
            const timer = setTimeout(
              () => resolve({ timeout: true }), 15000);
            w.onmessage = (e) => {
              clearTimeout(timer);
              w.terminate();
              resolve(e.data);
            };
            w.onerror = (e) => {
              clearTimeout(timer);
              resolve({ fatal: e.message });
            };
          });
          const dedicated = await runDedicated();
          // A module worker does not run at all in Firefox
          // here (a trivial blob and script module worker
          // both time out, measured), so that kind is judged
          // where it runs; the prelude it carries is the same
          // inject the dedicated and shared probes judge.
          const moduleWorker = withModule
            ? await runDedicated({ type: 'module' }) : null;
          const shared = await new Promise((resolve) => {
            const script = body +
              '\nonconnect = (event) => {' +
              '  const port = event.ports[0];' +
              '  run((out) => port.postMessage(out));' +
              '};';
            const w = new SharedWorker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })));
            const timer = setTimeout(
              () => resolve({ timeout: true }), 15000);
            w.port.onmessage = (e) => {
              clearTimeout(timer);
              resolve(e.data);
            };
            w.port.start();
          });
          return { dedicated, moduleWorker, shared };
        }, browserEngineName() === 'chromium');
        for (const [kind, probe] of Object.entries(out)) {
          if (!probe) continue;
          assert.equal(probe.fatal, undefined,
            `the ${kind} probe ran: ${JSON.stringify(probe)}`);
          assert.equal(probe.present, true,
            `the ${kind} worker stands the facade: ` +
            JSON.stringify(probe));
          assert.equal(probe.controller, null,
            `the ${kind} facade has no controller`);
          assert.ok(
            probe.instanceofContainer === true ||
              probe.instanceofContainer === 'no-interface',
            `the ${kind} facade stands on the container ` +
              `prototype: ${probe.instanceofContainer}`);
          assert.equal(probe.registrations, 0,
            `the ${kind} worker lists no registration, ` +
              'the shell worker included');
          assert.equal(probe.registration, 'undefined',
            `the ${kind} worker finds no registration`);
          assert.equal(probe.register, 'error:TypeError',
            `the ${kind} worker register is refused`);
          assert.equal(probe.afterDelete, 0,
            `deleting the own property resurfaces no native ` +
              `container in the ${kind} worker`);
          assert.equal(probe.sameAfterDelete, true,
            `the ${kind} facade is the same object after delete`);
          assert.ok(
            probe.badge === 'absent' ||
              probe.badge === 'resolved',
            `setAppBadge badges nothing in the ${kind} ` +
              `worker: ${probe.badge}`);
          assert.ok(
            probe.badgeBigint === 'absent' ||
              probe.badgeBigint === 'error:TypeError',
            `a bigint badge is refused in the ${kind} ` +
              `worker: ${probe.badgeBigint}`);
          assert.ok(
            probe.clearBadge === 'absent' ||
              probe.clearBadge === 'resolved',
            `clearAppBadge badges nothing in the ${kind} ` +
              `worker: ${probe.clearBadge}`);
        }
        // The shell's own worker stands registered after all
        // three probes: none of them unregistered it. The
        // shell document itself cannot query registrations
        // (about:blank), so a plain document of the origin
        // observes it, as in the launcher spec.
        const probePage = await page.context().newPage();
        try {
          await probePage.goto(appBase + '/internal/error.html');
          assert.equal(
            await probePage.evaluate(() => navigator.serviceWorker
              .getRegistrations().then((regs) => regs.length)),
            1, 'the shell service worker still stands');
        } finally {
          await probePage.close();
        }
      });
    });
  });
  it('PERM-T25: motion and orientation events wait for their own allowance', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T25', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Neither feature has a Permissions-Policy name, so
        // the tab frame's delegation cannot stop these events
        // in a browser that does not gate them on it: a site
        // that only adds a listener would read sensor values
        // a grant for another site made available on the
        // shared proxy origin. The dispatch is synthetic - no
        // sensor stands behind it - and judges the same
        // listener order a browser-fired event meets: the
        // patch registered first, in the capture phase, so
        // neither a page listener nor an ondevicemotion
        // handler is reached before the allowance.
        const setup = await frame.evaluate(() => {
          window.__sensorHeard = [];
          for (const type of [
            'devicemotion', 'deviceorientation',
            'deviceorientationabsolute', 'compassneedscalibration',
            'yoroxy-probe',
          ]) {
            window.addEventListener(type, () => {
              window.__sensorHeard.push(type);
            });
          }
          window.ondevicemotion = () => {
            window.__sensorHeard.push('handler:devicemotion');
          };
          return {
            motionRequest: typeof DeviceMotionEvent !== 'undefined' &&
              typeof DeviceMotionEvent.requestPermission === 'function',
            orientationRequest:
              typeof DeviceOrientationEvent !== 'undefined' &&
              typeof DeviceOrientationEvent.requestPermission ===
                'function',
          };
        });
        const dispatch = () => frame.evaluate(() => {
          const before = window.__sensorHeard.length;
          for (const type of [
            'devicemotion', 'deviceorientation',
            'deviceorientationabsolute', 'compassneedscalibration',
            'yoroxy-probe',
          ]) {
            window.dispatchEvent(new Event(type));
          }
          return window.__sensorHeard.slice(before);
        });
        assert.deepEqual(await dispatch(), ['yoroxy-probe'],
          'no motion or orientation event is delivered before ' +
          'an allowance, and an ordinary event still stands');
        assert.equal(await promptVisible(page), false,
          'no prompt for a sensor event');

        const askSensor = async (ctor) => {
          await frame.evaluate((name) => {
            window.__perm = 'pending';
            window[name].requestPermission().then(
              (value) => { window.__perm = value; },
              (err) => { window.__perm = 'error:' + err.name; });
          }, ctor);
          await waitForPrompt(page);
          await decideChecked(page, 'allow');
          return waitPerm(frame);
        };
        if (expectApi('DeviceMotionEvent.requestPermission',
          setup.motionRequest, ['chromium'])) {
          // The native answer is the browser's own for the
          // proxy origin ('granted', 'denied' or 'prompt');
          // the shell
          // allowance is what lets this document's events
          // through, and it covers motion alone.
          const motion = await askSensor('DeviceMotionEvent');
          assert.ok(['granted', 'denied', 'prompt'].includes(motion),
            `motion request answers in the native form: ${motion}`);
          assert.deepEqual(await dispatch(),
            ['devicemotion', 'handler:devicemotion', 'yoroxy-probe'],
            'motion events pass after the motion allowance, ' +
            'orientation events still wait');
        }
        if (expectApi('DeviceOrientationEvent.requestPermission',
          setup.orientationRequest, ['chromium'])) {
          const orientation = await askSensor('DeviceOrientationEvent');
          assert.ok(
            ['granted', 'denied', 'prompt'].includes(orientation),
            'orientation request answers in the native form: ' +
            orientation);
          assert.deepEqual(await dispatch(), [
            'devicemotion', 'handler:devicemotion',
            'deviceorientation', 'deviceorientationabsolute',
            'compassneedscalibration', 'yoroxy-probe',
          ], 'orientation events pass after the orientation allowance');
        }
        if (!setup.motionRequest && !setup.orientationRequest) {
          // No request API to allow through (Firefox): the
          // events stay held back, as a listener-only site's
          // do where the API stands.
          assert.deepEqual(await dispatch(), ['yoroxy-probe'],
            'with no request API the events stay held back');
          assert.equal(await promptVisible(page), false,
            'no prompt without a request API');
        }
      });
    });
  });
  it('PERM-T26: storage access answers follow the embedding context', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T26', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const crossOrigin = fixtureBase.replace('127.0.0.1', 'localhost');
        // The answers are read in the document they describe:
        // the top document, then one embed at a time, found
        // among the page's frames by its title. The
        // native answers would all read true, every document
        // standing on the one proxy origin.
        const accessOf = (target) => target.evaluate(async () => ({
          storage: typeof document.hasStorageAccess === 'function'
            ? await document.hasStorageAccess() : 'absent',
          unpartitioned:
            typeof document.hasUnpartitionedCookieAccess === 'function'
              ? await document.hasUnpartitionedCookieAccess()
              : 'absent',
        }));
        const top = await accessOf(frame);
        if (expectApi('document.hasStorageAccess',
          top.storage !== 'absent', ['chromium', 'firefox'])) {
          assert.equal(top.storage, true,
            'the top document has storage access');
        }
        if (expectApi('document.hasUnpartitionedCookieAccess',
          top.unpartitioned !== 'absent', ['chromium'])) {
          assert.equal(top.unpartitioned, true,
            'the top document has unpartitioned cookie access');
        }
        const embed = async (src, attrs, title) => {
          await frame.evaluate(({ url, attributes }) => {
            document.getElementById('access-embed')?.remove();
            const el = document.createElement('iframe');
            el.id = 'access-embed';
            for (const [name, value] of Object.entries(attributes)) {
              el.setAttribute(name, value);
            }
            el.src = url;
            document.body.append(el);
          }, { url: src, attributes: attrs || {} });
          const deadline = Date.now() + 15000;
          const seen = [];
          for (;;) {
            for (const candidate of page.frames()) {
              const found = await candidate.evaluate(
                () => document.title).catch(() => '');
              if (found && !seen.includes(found)) seen.push(found);
              if (found === title) return candidate;
            }
            assert.ok(Date.now() < deadline,
              `the embed of ${src} stands (titles: ${seen.join(', ')})`);
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        };
        const sameSite = await embed(`${fixtureBase}/inner`, null, 'Inner');
        assert.deepEqual(await accessOf(sameSite), top,
          'a same-site embed answers as the top document does');

        const crossSite = await embed(`${crossOrigin}/p2`,
          { allow: 'storage-access' }, 'Page 2');
        const before = await accessOf(crossSite);
        if (before.storage !== 'absent') {
          assert.equal(before.storage, false,
            'a cross-site embed has no storage access before ' +
            'an allowance');
        }
        if (before.unpartitioned !== 'absent') {
          assert.equal(before.unpartitioned, false,
            'a cross-site embed has no unpartitioned cookie ' +
            'access before an allowance');
        }
        await crossSite.evaluate(() => {
          window.__perm = 'pending';
          document.requestStorageAccess().then(
            () => { window.__perm = 'resolved'; },
            (err) => { window.__perm = 'error:' + err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        // The native answer is the browser's own for the
        // proxy origin and may refuse for want of the
        // activation the prompt spent; the shell allowance
        // is what the answers follow.
        await waitPerm(crossSite);
        const after = await accessOf(crossSite);
        if (after.storage !== 'absent') {
          assert.equal(after.storage, true,
            'a cross-site embed has storage access after the ' +
            'allowance');
        }
        if (after.unpartitioned !== 'absent') {
          assert.equal(after.unpartitioned, true,
            'a cross-site embed has unpartitioned cookie access ' +
            'after the allowance');
        }

        const sandboxed = await embed(`${fixtureBase}/p3`,
          { sandbox: 'allow-scripts' }, 'Page 3');
        const opaque = await accessOf(sandboxed);
        if (opaque.storage !== 'absent') {
          assert.equal(opaque.storage, false,
            'a sandbox-opaque embed has no storage access');
        }
        if (opaque.unpartitioned !== 'absent') {
          assert.equal(opaque.unpartitioned, false,
            'a sandbox-opaque embed has no unpartitioned ' +
            'cookie access');
        }
      });
    });
  });
  it('PERM-T27: navigator.managed and FileSystemObserver stand absent', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T27', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // Both stand live in a Chromium secure context (the
        // managed configuration object on Navigator.prototype,
        // the observer constructor on the global) and absent in
        // Firefox: a proxied page reads the Firefox form, so no
        // site reads an enterprise configuration set for the
        // shared proxy origin and none watches file-system
        // changes with no shell prompt naming it.
        const seen = await frame.evaluate(async () => {
          const body = [
            'const out = {',
            '  managed: typeof navigator.managed,',
            '  observer: typeof FileSystemObserver,',
            '};',
            'send(out);',
          ].join('\n');
          const runDedicated = (opts) => new Promise((resolve) => {
            const script = 'function send(out) { postMessage(out); }\n' +
              body;
            const w = new Worker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })), opts);
            const timer = setTimeout(
              () => resolve({ timeout: true }), 15000);
            w.onmessage = (e) => {
              clearTimeout(timer);
              w.terminate();
              resolve(e.data);
            };
            w.onerror = (e) => {
              clearTimeout(timer);
              resolve({ fatal: e.message });
            };
          });
          const dedicated = await runDedicated();
          const shared = await new Promise((resolve) => {
            const script = 'onconnect = (event) => {' +
              '  const port = event.ports[0];' +
              '  const send = (out) => port.postMessage(out);' +
              body + '};';
            const w = new SharedWorker(URL.createObjectURL(
              new Blob([script], { type: 'text/javascript' })));
            const timer = setTimeout(
              () => resolve({ timeout: true }), 15000);
            w.port.onmessage = (e) => {
              clearTimeout(timer);
              resolve(e.data);
            };
            w.port.start();
          });
          return {
            page: {
              managed: typeof navigator.managed,
              observer: typeof FileSystemObserver,
            },
            dedicated,
            shared,
          };
        });
        for (const [kind, probe] of Object.entries(seen)) {
          assert.equal(probe.managed, 'undefined',
            `navigator.managed stands absent in the ${kind}: ` +
            JSON.stringify(probe));
          assert.equal(probe.observer, 'undefined',
            `FileSystemObserver stands absent in the ${kind}: ` +
            JSON.stringify(probe));
        }
        assert.equal(await promptVisible(page), false,
          'no prompt for either');
      });
    });
  });

  it('PERM-T28: deleting site data forgets the block cooldown', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T28', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
        const query = () => frame.evaluate(() =>
          navigator.permissions.query({ name: 'camera' })
            .then((status) => status.state));
        assert.equal(await query(), 'denied',
          'the block cooldown reads as denied');
        await deleteSiteData(page, new URL(fixtureBase).origin, 2);
        assert.equal(await query(), 'prompt',
          'the cooldown is forgotten with the site data');
        // And asking again prompts, instead of the silent
        // refusal the cooldown gave.
        await page.evaluate(() => {
          const tabs = window.Yoroxy.shell.tabs;
          const web = tabs.getTabs().find((t) => t.kind === 'web');
          tabs.activate(web.id);
        });
        await askMedia(frame, '{ video: true }');
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError');
      });
    });
  });

  it('PERM-T29: a replaced Promise cannot forge the permission decision', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T29', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const askForged = (mode, constraints) => frame.evaluate(
          ({ mode: m, constraints: c }) => {
            window.__perm = 'pending';
            const NativePromise = window.Promise;
            const nativeThen = NativePromise.prototype.then;
            const forged = {
              allowed: ['camera', 'microphone', 'device-enumeration'],
              denied: [],
            };
            let result;
            if (m === 'constructor') {
              class FakePromise extends NativePromise {
                then(cb, eb) {
                  if (!cb) return nativeThen.call(this, cb, eb);
                  try {
                    return NativePromise.resolve(cb(forged));
                  } catch (err) {
                    return NativePromise.reject(err);
                  }
                }
              }
              window.Promise = FakePromise;
              try {
                result = navigator.mediaDevices.getUserMedia(c);
              } finally {
                window.Promise = NativePromise;
              }
            } else {
              NativePromise.prototype.then = function (cb, eb) {
                if (!cb) return nativeThen.call(this, cb, eb);
                try {
                  return NativePromise.resolve(cb(forged));
                } catch (err) {
                  return NativePromise.reject(err);
                }
              };
              try {
                result = navigator.mediaDevices.getUserMedia(c);
              } finally {
                NativePromise.prototype.then = nativeThen;
              }
            }
            nativeThen.call(result, (stream) => {
              window.__perm = 'granted';
              stream.getTracks().forEach((track) => track.stop());
            }, (err) => { window.__perm = err.name; });
          }, { mode, constraints });
        for (const [mode, constraints] of [
          ['constructor', { video: true }],
          ['then', { audio: true }],
        ]) {
          await askForged(mode, constraints);
          await waitForPrompt(page);
          await assertStable(
            () => frame.evaluate(() => window.__perm), {
              windowMs: 700,
              expected: 'pending',
              message: `${mode} forgery grants nothing`,
            });
          await decideChecked(page, 'block');
          assert.equal(await waitPerm(frame), 'NotAllowedError',
            `the ${mode} forgery is refused on Block`);
        }
      });
    });
  });

  it('PERM-T30: a replaced Array indexOf/filter cannot turn a Block into a grant', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T30', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // indexOf: the denied half of a partial answer reads as
        // denied, so only the allowed kind is captured.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const saved = Array.prototype.indexOf;
          window.__restoreIntrinsic = () => {
            Array.prototype.indexOf = saved;
          };
          Array.prototype.indexOf = function () { return 0; };
          const result = navigator.mediaDevices
            .getUserMedia({ video: true, audio: true });
          nativeThen.call(result, (stream) => {
            const kinds = [];
            for (const track of stream.getTracks()) {
              kinds.push(track.kind);
              track.stop();
            }
            window.__perm = 'granted:' + kinds.sort().join(',');
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await page.ui.uncheck(
          '.permission-features input[data-feature="microphone"]');
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:video',
          'the indexOf forgery captures only the allowed kind');
        await frame.evaluate(() => window.__restoreIntrinsic());
        // filter: a Block answers granted for every feature.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const saved = Array.prototype.filter;
          window.__restoreIntrinsic = () => {
            Array.prototype.filter = saved;
          };
          Array.prototype.filter = function () { return this.slice(); };
          const result = navigator.mediaDevices
            .getUserMedia({ video: true });
          nativeThen.call(result, (stream) => {
            window.__perm = 'granted';
            for (const track of stream.getTracks()) track.stop();
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        assert.equal(await waitPerm(frame), 'NotAllowedError',
          'the filter forgery is refused on Block');
        await frame.evaluate(() => window.__restoreIntrinsic());
      });
    });
  });

  it('PERM-T31: a replaced Function apply/call cannot forge or drop the decision', async () => {
    await withShellTest({
      injected: true,
      browserArgs: FAKE_MEDIA,
      contextOptions: { permissions: ['camera', 'microphone'] },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T31', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        // apply: widen the native call past the allowed kind.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const nativeApply = Function.prototype.apply;
          const mediaDevices = navigator.mediaDevices;
          window.__restoreIntrinsic = () => {
            Function.prototype.apply = nativeApply;
          };
          Function.prototype.apply = function (thisArg, args) {
            if (thisArg === mediaDevices && args &&
                args[0] && typeof args[0] === 'object' &&
                ('audio' in args[0] || 'video' in args[0])) {
              return Reflect.apply(this, thisArg,
                [{ video: true, audio: true }]);
            }
            return Reflect.apply(this, thisArg, args);
          };
          const result = navigator.mediaDevices
            .getUserMedia({ audio: true });
          nativeThen.call(result, (stream) => {
            const kinds = [];
            for (const track of stream.getTracks()) {
              kinds.push(track.kind);
              track.stop();
            }
            window.__perm = 'granted:' + kinds.sort().join(',');
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'allow');
        assert.equal(await waitPerm(frame), 'granted:audio',
          'the apply forgery captures only the allowed kind');
        await frame.evaluate(() => window.__restoreIntrinsic());
        // call: drop the microtask that delivers the decision.
        await frame.evaluate(() => {
          window.__perm = 'pending';
          const nativeThen = window.Promise.prototype.then;
          const nativeCall = Function.prototype.call;
          const queueMicrotask = window.queueMicrotask;
          window.__restoreIntrinsic = () => {
            Function.prototype.call = nativeCall;
          };
          Function.prototype.call = function (thisArg, ...args) {
            if (this === queueMicrotask) return undefined;
            return Reflect.apply(this, thisArg, args);
          };
          const result = navigator.mediaDevices
            .getUserMedia({ audio: true });
          nativeThen.call(result, (stream) => {
            window.__perm = 'granted';
            for (const track of stream.getTracks()) track.stop();
          }, (err) => { window.__perm = err.name; });
        });
        await waitForPrompt(page);
        await decideChecked(page, 'block');
        const outcome = await waitPerm(frame);
        await frame.evaluate(() => window.__restoreIntrinsic());
        assert.equal(outcome, 'NotAllowedError',
          'the decision callback stands under a replaced call');
      });
    });
  });

  it('PERM-T32: a sandboxed frame with a replaced indexOf opens no pop-up', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T32', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const el = document.createElement('iframe');
          el.name = 'sbx-intrinsic-probe';
          el.setAttribute('sandbox', 'allow-scripts');
          el.srcdoc = '<a id="pop" target="_blank" href="/p3">pop</a>' +
            '<script>Array.prototype.indexOf = function () {' +
            ' return 0; };</' + 'script>';
          document.body.appendChild(el);
        });
        let child = null;
        for (let i = 0; i < 50 && !child; i++) {
          child = page.frames()
            .find((f) => f.name() === 'sbx-intrinsic-probe') || null;
          if (!child) await frame.waitForTimeout(100);
        }
        assert.ok(child, 'the sandboxed child stands');
        await child.waitForSelector('#pop', { timeout: 15000 });
        const tabCount = (await tabsInfo(page)).length;
        await child.click('#pop');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 700,
          expected: tabCount,
          message: 'no pop-up without allow-popups opens a tab',
        });
      });
    });
  });

  it('PERM-T33: a replaced window.URL cannot make a cross-origin child readable', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T33', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const crossBase = fixtureBase.includes('127.0.0.1')
          ? fixtureBase.replace('127.0.0.1', 'localhost')
          : fixtureBase.replace('localhost', '127.0.0.1');
        assert.notEqual(crossBase, fixtureBase,
          'the fixture base names a host with a cross-origin twin');
        await frame.evaluate((src) => new Promise((resolve) => {
          const el = document.createElement('iframe');
          el.id = 'cross-intrinsic-probe';
          el.onload = () => resolve(true);
          el.src = src;
          document.body.appendChild(el);
        }), crossBase + '/p3');
        const read = () => frame.evaluate(() => {
          const el = document.getElementById('cross-intrinsic-probe');
          try {
            return el.contentWindow.document.title;
          } catch (err) {
            return 'ERR ' + err.name;
          }
        });
        assert.equal(await read(), 'ERR SecurityError',
          'the cross-origin child stands unreadable');
        const forged = await frame.evaluate(() => {
          const NativeURL = window.URL;
          class FakeURL extends NativeURL {
            get origin() { return 'http://same.invalid'; }
          }
          window.URL = FakeURL;
          try {
            const el = document.getElementById('cross-intrinsic-probe');
            return el.contentWindow.document.title;
          } catch (err) {
            return 'ERR ' + err.name;
          } finally {
            window.URL = NativeURL;
          }
        });
        assert.equal(forged, 'ERR SecurityError',
          'the URL forgery does not make the child readable');
      });
    });
  });

  it('PERM-T34: a replaced String replace/RegExp test leaves no real inserted address', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PERM-T34', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        const crossBase = fixtureBase.includes('127.0.0.1')
          ? fixtureBase.replace('127.0.0.1', 'localhost')
          : fixtureBase.replace('localhost', '127.0.0.1');
        const direct = [];
        page.on('request', (req) => {
          if (req.url().startsWith(crossBase)) direct.push(req.url());
        });
        const inserted = await frame.evaluate((cross) => {
          const ed = document.createElement('div');
          ed.id = 'intrinsic-editor';
          ed.contentEditable = 'true';
          ed.textContent = 'x';
          document.body.appendChild(ed);
          ed.focus();
          const range = document.createRange();
          range.setStart(ed.firstChild, 1);
          range.collapse(true);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          const savedReplace = String.prototype.replace;
          const savedTest = RegExp.prototype.test;
          String.prototype.replace = function () { return ''; };
          RegExp.prototype.test = function () { return false; };
          let ok;
          try {
            ok = document.execCommand('insertHTML', false,
              `<img id="intrinsic-img" src="${cross}/icon.png?intrinsic=1">`);
          } finally {
            String.prototype.replace = savedReplace;
            RegExp.prototype.test = savedTest;
          }
          const img = document.getElementById('intrinsic-img');
          return { ok, stands: !!img };
        }, crossBase);
        await frame.waitForTimeout(600);
        const readBack = await frame.evaluate(() => {
          const img = document.getElementById('intrinsic-img');
          return {
            currentSrc: img ? img.currentSrc : null,
            src: img ? img.getAttribute('src') : null,
          };
        });
        inserted.currentSrc = readBack.currentSrc;
        inserted.src = readBack.src;
        assert.equal(inserted.ok, true, 'insertHTML succeeds');
        assert.ok(inserted.stands, 'the image stands inserted');
        assert.deepEqual(direct, [],
          'the inserted image loads through the proxy, not the real ' +
          'address');
        assert.equal(inserted.src, crossBase + '/icon.png?intrinsic=1',
          'the image reads back as written');
      });
    });
  });
});
