/*
 * Site-permission prompt hardening, part 3 of 4 (the spec
 * is split across four files so each fits the runner's
 * per-file budget), beyond the basic prompt / Always
 * allow / Settings-removal flow in SEC-T7d:
 *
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
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import {
  decideChecked,
  promptVisible,
  waitForPrompt,
  expectApi,
  FAKE_MEDIA,
  waitPerm,
} from '../../support/permission-dialog.mjs';
import {
  activeFrame,
  loadFixturePath,
  withShellTest,
} from '../../support/shell.mjs';

import { browserEngineName } from '../../support/browser.mjs';

describe('security: site permissions', () => {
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
});
