/*
 * The internal pages as a set: theme choice, the New Tab empty state,
 * destructive-action confirmations with a stacking undo, reset and
 * import undo, session restore saving at once and restoring, and the
 * error page's way out.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import {
  activeFrame,
  loadFixturePath,
  openInternal,
  openSettings,
  openShell,
  readStoredSettings,
  tabsInfo,
  typeAddress,
  waitForInternalUrl,
  withShellTest,
} from '../support/shell.mjs';

describe('settings and internal pages', () => {
  it('PAGES-T1: theme choice applies to shell and pages', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T1', page, async () => {
        const newtab = await activeFrame(page);
        await newtab.waitForSelector('#search-input');
        assert.equal(
          await newtab.evaluate(() => document.documentElement.getAttribute('data-theme')),
          'system',
        );

        const frame = await openSettings(page);
        await frame.click('input[name="theme"][value="dark"]');
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-theme') === 'dark',
          null,
          { timeout: 15000, polling: 100 },
        );
        assert.equal(
          await frame.evaluate(() => document.documentElement.getAttribute('data-theme')),
          'dark',
        );
        assert.equal((await readStoredSettings(page)).theme, 'dark');

        // Settings search understands a synonym and clears on hash jump.
        await frame.fill('#settings-search', 'dark');
        assert.equal(await frame.isVisible('#appearance'), true);
        assert.equal(await frame.isVisible('#shortcuts'), false);
        await frame.click('.toc a[href="#shortcuts"]');
        await frame.waitForFunction(
          () => document.getElementById('settings-search').value === '', null, { polling: 100 },
        );
        assert.equal(await frame.isVisible('#shortcuts'), true);
      });
    });
  });

  it('PAGES-T2: turning session restore off asks with a count and undo restores it; deletions stack', async () => {
    await withShellTest(
      { injected: true },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('PAGES-T2', page, async () => {
          await page.evaluate((base) => {
            localStorage.setItem('yoroxy:bookmarks', JSON.stringify([
              { url: `${base}/a`, title: 'A page', at: 1 },
              { url: `${base}/b`, title: 'B page', at: 2 },
            ]));
          }, fixtureBase);
          const frame = await openInternal(page, 'yoroxy://bookmarks');
          await frame.waitForSelector('#bookmark-list .saved-row');
          assert.equal(await frame.locator('#bookmark-list .saved-row').count(), 2);

          // Two deletions stack; Ctrl+Z takes back the newest first.
          await frame.click('#bookmark-list .saved-row:first-child .btn-danger');
          await frame.click('#bookmark-list .saved-row:first-child .btn-danger');
          assert.match(await frame.textContent('#undo-text'), /earlier undo/);
          await frame.press('body', 'Control+z');
          await frame.waitForFunction(
            () => document.querySelectorAll('#bookmark-list .saved-row').length === 1, null, { polling: 100 },
          );
          await frame.click('#undo-btn');
          await frame.waitForFunction(
            () => document.querySelectorAll('#bookmark-list .saved-row').length === 2, null, { polling: 100 },
          );

          // A saved session stands: a real web tab, saved by
          // the shell itself (a planted value races the
          // shell's debounced save of the tabs open now), in
          // its own tab so opening Settings does not navigate
          // it away and empty the session.
          await page.click('#new-tab-btn');
          await loadFixturePath(page, fixtureBase, '/a');
          await page.waitForFunction(() => {
            const raw = localStorage.getItem('yoroxy:session');
            return raw && JSON.parse(raw).tabs.length === 1;
          }, null, { timeout: 15000, polling: 100 });
          await page.click('#new-tab-btn');

          // Session restore is the one switch, on by default;
          // the lists that are always kept and the fixed tab
          // cap have no setting here.
          const settings = await openInternal(page, 'yoroxy://settings');
          assert.equal(await settings.evaluate(() =>
            ['feature-bookmarks', 'feature-closed-tabs',
              'feature-downloads', 'max-tabs']
              .every((id) => !document.getElementById(id))), true,
            'no switch or tab-limit setting stands in Settings');
          assert.equal(
            await settings.isChecked('#feature-session-restore'), true,
            'session restore is on by default');

          // Turning it off asks, naming the count; cancelling
          // keeps all.
          await settings.click('#feature-session-restore');
          await settings.waitForSelector('#confirm-dialog[open]');
          assert.match(await settings.textContent('#confirm-text'),
            /1 tab in the saved session/);
          await settings.click('#confirm-dialog button[value="cancel"]');
          assert.equal(
            await settings.isChecked('#feature-session-restore'), true);

          await settings.click('#feature-session-restore');
          await settings.waitForSelector('#confirm-dialog[open]');
          await settings.click('#confirm-dialog button[value="confirm"]');
          await settings.waitForFunction(
            () => !document.getElementById('feature-session-restore').checked, null, { polling: 100 },
          );
          assert.equal(
            await page.evaluate(() => localStorage.getItem('yoroxy:session')),
            null,
          );
          assert.equal(
            await page.evaluate(() =>
              JSON.parse(localStorage.getItem('yoroxy:bookmarks')).length),
            2, 'the always-kept bookmarks stand through it',
          );
          await settings.click('#undo-btn');
          await settings.waitForFunction(
            () => document.getElementById('feature-session-restore').checked, null, { polling: 100 },
          );
          assert.equal(
            await page.evaluate(() =>
              JSON.parse(localStorage.getItem('yoroxy:session')).tabs.length),
            1, 'undo brings the saved session back',
          );
          const bookmarks = await openInternal(page, 'yoroxy://bookmarks');
          await bookmarks.waitForFunction(
            () => document.querySelectorAll('#bookmark-list .saved-row').length === 2, null, { polling: 100 },
          );
        });
      },
    );
  });

  it('PAGES-T3: reset and import ask first and can be undone; a bad import is refused', async () => {
    await withShellTest(
      {
        injected: true,
        settingsOverrides: {
          theme: 'dark',
          search: {
            defaultEngineId: 'startpage',
            customEngines: [
              { id: 'custom-aaaaaaaa', name: 'Plain', template: 'https://plain.example/?q=%s' },
              { id: 'custom-bbbbbbbb', name: 'Secret', template: 'https://user:pw@secret.example/?q=%s' },
            ],
          },
        },
      },
      async (page) => {
        await withFailureArtifacts('PAGES-T3', page, async () => {
          const frame = await openSettings(page);
          await frame.click('#reset-btn');
          await frame.waitForSelector('#confirm-dialog[open]');
          // Tab cycles the dialog's buttons only, with no stop
          // on the document body between them.
          const dialogStops = [];
          for (let i = 0; i < 3; i++) {
            dialogStops.push(await frame.evaluate(() =>
              document.activeElement.value || document.activeElement.tagName));
            await page.keyboard.press('Tab');
          }
          assert.deepEqual(dialogStops, ['cancel', 'confirm', 'cancel'],
            'the confirmation Tab cycle stays on its buttons');
          assert.match(await frame.textContent('#confirm-text'), /custom search engines/);
          await frame.click('#confirm-dialog button[value="confirm"]');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="system"]').checked, null, { polling: 100 },
          );
          await frame.click('#undo-btn');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="dark"]').checked, null, { polling: 100 },
          );

          await frame.setInputFiles('#import-file', {
            name: 'bad.json',
            mimeType: 'application/json',
            buffer: Buffer.from('{"format":"nope"}'),
          });
          await frame.waitForFunction(
            () => /Import refused/.test(document.getElementById('export-status').textContent), null, { polling: 100 },
          );

          const good = JSON.stringify({
            format: 'yoroxy-export',
            version: 1,
            settings: {
              theme: 'light',
              features: { sessionRestore: true },
              search: { defaultEngineId: 'ddg', customEngines: [] },
              permissions: [],
            },
            bookmarks: [{ url: 'https://example.com/', title: 'Example', at: 1 }],
            closedTabs: [],
            session: null,
          });
          await frame.setInputFiles('#import-file', {
            name: 'good.json',
            mimeType: 'application/json',
            buffer: Buffer.from(good),
          });
          await frame.waitForSelector('#confirm-dialog[open]');
          assert.match(await frame.textContent('#confirm-text'), /1 bookmark/);
          await frame.click('#confirm-dialog button[value="confirm"]');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="light"]').checked, null, { polling: 100 },
          );
          assert.equal((await readStoredSettings(page)).search.defaultEngineId, 'ddg');
          await frame.click('#undo-btn');
          await frame.waitForFunction(
            () => document.querySelector('input[name="theme"][value="dark"]').checked, null, { polling: 100 },
          );

          // Export: the saved JSON file itself parses, carries
          // the plain custom engine, and leaves the
          // credential-bearing engine - name, template and
          // password alike - out of the file entirely.
          const exportPromise = page.waitForEvent('download', { timeout: 15000 });
          exportPromise.catch(() => {});
          await frame.click('#export-btn');
          const exported = await exportPromise;
          assert.equal(exported.suggestedFilename(), 'yoroxy-export.json');
          const exportPath = await exported.path();
          assert.ok(exportPath, 'the export was saved to a file');
          const exportText = fs.readFileSync(exportPath, 'utf8');
          const exportData = JSON.parse(exportText);
          assert.equal(exportData.format, 'yoroxy-export');
          assert.deepEqual(
            exportData.settings.search.customEngines.map((e) => e.name),
            ['Plain'],
            'only the credential-free engine is exported',
          );
          for (const word of ['Secret', 'secret.example', 'user:pw']) {
            assert.ok(!exportText.includes(word),
              `${word} must not appear in the exported file`);
          }
          assert.match(await frame.textContent('#export-status'),
            /1 search engine with credentials in the URL was left out/);
        });
      },
    );
  });

  it('PAGES-T4: session restore is on by default, saves at once when turned back on, and restores in new tabs', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T4', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        // On by default: the open tab is saved with no switch
        // touched.
        await page.waitForFunction(
          () => {
            const raw = localStorage.getItem('yoroxy:session');
            return raw && JSON.parse(raw).tabs.length === 1;
          },
          null,
          { timeout: 15000, polling: 100 },
        );
        const frame = await openSettings(page);
        assert.equal(
          await frame.isChecked('#feature-session-restore'), true);
        // Off deletes the saved session; on again saves the
        // open tabs at once.
        await frame.click('#feature-session-restore');
        await frame.waitForSelector('#confirm-dialog[open]');
        await frame.click('#confirm-dialog button[value="confirm"]');
        await page.waitForFunction(
          () => localStorage.getItem('yoroxy:session') === null,
          null, { timeout: 15000, polling: 100 },
        );
        await frame.click('#feature-session-restore');
        await page.waitForFunction(
          () => {
            const raw = localStorage.getItem('yoroxy:session');
            return raw && JSON.parse(raw).tabs.length === 1;
          },
          null,
          { timeout: 15000, polling: 100 },
        );
        const history = await openInternal(page, 'yoroxy://history');
        await history.waitForFunction(
          () => /Restore all 1 tab/.test(document.getElementById('session-restore').textContent), null, { polling: 100 },
        );
        // The restored tab is the one whose id is new, wherever
        // it lands in the strip, waited on by its address: a
        // count alone resolves while it is still loading, and
        // slicing by position assumes restore appends.
        const beforeIds = new Set((await tabsInfo(page)).map((t) => t.id));
        await history.click('#session-restore');
        await history.waitForSelector('#confirm-dialog[open]');
        await history.click('#confirm-dialog button[value="confirm"]');
        const restored = await pollUntil(
          async () => (await tabsInfo(page)).filter((t) => !beforeIds.has(t.id)),
          (tabs) => tabs.length === 1 && tabs[0].url === `${fixtureBase}/` && tabs[0].loadState !== 'loading',
          { timeoutMs: 15000, message: 'the restored tab opens at the saved address' },
        );
        assert.equal(restored.length, 1);
      });
    });
  });

  it('PAGES-T5: the error page names the destination and offers a way out', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T5', page, async () => {
        await typeAddress(page, 'yoroxy://nope');
        let frame = await waitForInternalUrl(page, 'yoroxy://error');
        await frame.waitForSelector('#destination-box:not([hidden])');
        assert.match(await frame.textContent('#heading'), /doesn't exist/);
        assert.match(await frame.textContent('#destination'), /yoroxy:\/\/nope/);
        assert.equal(await frame.isVisible('#search-form'), true);
        assert.equal(await frame.isVisible('#new-tab'), true);

        await typeAddress(page, 'foo://example.com/');
        frame = await waitForInternalUrl(page, 'yoroxy://error');
        await frame.waitForFunction(
          () => /can't be opened here/.test(document.getElementById('heading').textContent), null, { polling: 100 },
        );
        assert.match(await frame.textContent('#detail'), /foo:/);
      });
    });
  });

  it('PAGES-T17: sandboxed site data can be deleted from Settings with no site open', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T17', page, async () => {
        // null@ accumulation, a site's own entries, and OPFS
        // root entries, planted in the shell origin.
        await page.evaluate(async () => {
          localStorage.setItem('null@sandbox@abc@k', 'x');
          sessionStorage.setItem('null@sandbox@abc@~s~f@k', 'x');
          localStorage.setItem('https://example.com@k', 'site');
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('null@sandbox@abc@db', 1);
            req.onsuccess = () => { req.result.close(); resolve(); };
            req.onerror = () => reject(req.error);
          });
          await caches.open('null@frame@c');
          const root = await navigator.storage.getDirectory();
          await root.getDirectoryHandle('null%40sandbox%40abc',
            { create: true });
          const siteDir = await root.getDirectoryHandle(
            encodeURIComponent('https://example.com'),
            { create: true });
          const siteFile = await siteDir.getFileHandle('f.txt',
            { create: true });
          const siteWriter = await siteFile.createWritable();
          await siteWriter.write('site');
          await siteWriter.close();
          for (const name of ['null%40rootfile.txt', 'planted.txt']) {
            const fh = await root.getFileHandle(name, { create: true });
            const w = await fh.createWritable();
            await w.write('x');
            await w.close();
          }
        });
        const frame = await openSettings(page);
        // No site is named, so the site section stands hidden;
        // the sandboxed-data entry is in Site permissions.
        assert.equal(await frame.isVisible('#site'), false);
        assert.equal(await frame.isVisible('#opaque-delete'), true);
        await frame.click('#opaque-delete');
        await frame.waitForSelector('#confirm-dialog[open]');
        assert.match(await frame.textContent('#confirm-text'),
          /sandboxed or origin-less/);
        assert.match(await frame.textContent('#confirm-text'),
          /No site's own data, cookies or saved permissions/);
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          /Deleted \d+ stored items? saved by sandboxed/.test(
            document.getElementById('permission-status').textContent),
          null, { timeout: 15000, polling: 100 });
        assert.doesNotMatch(
          await frame.textContent('#permission-status'),
          /could not be deleted/);
        assert.deepEqual(await page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const entries = [];
          for await (const e of root.values()) {
            entries.push(e.kind + ':' + e.name);
          }
          entries.sort();
          return {
            nullLocal: Object.keys(localStorage)
              .filter((k) => k.startsWith('null@')),
            nullSession: Object.keys(sessionStorage)
              .filter((k) => k.startsWith('null@')),
            siteLocal: localStorage.getItem('https://example.com@k'),
            dbs: (await indexedDB.databases()).map((d) => d.name)
              .filter((n) => n.startsWith('null@')),
            caches: (await caches.keys())
              .filter((n) => n.startsWith('null@')),
            opfsRoot: entries,
          };
        }), {
          nullLocal: [],
          nullSession: [],
          siteLocal: 'site',
          dbs: [],
          caches: [],
          opfsRoot: [
            'directory:' + encodeURIComponent('https://example.com'),
          ],
        }, 'null@ and root files swept, the site\'s data stands');
      });
    });
  });

  it('PAGES-T14: a low Settings window opens its confirmation from the title, answers in view', async () => {
    await withShellTest(
      { injected: true, contextOptions: { viewport: { width: 380, height: 420 } } },
      async (page) => {
        await withFailureArtifacts('PAGES-T14', page, async () => {
          const frame = await openInternal(page, 'yoroxy://settings');
          // Arrival focus stands on the heading, with no ring
          // framing the whole title width.
          assert.deepEqual(await frame.evaluate(() => {
            const h = document.querySelector('h1');
            return {
              active: document.activeElement === h,
              outline: getComputedStyle(h).outlineStyle,
            };
          }), { active: true, outline: 'none' });
          // The sandboxed-data description describes its button,
          // including the whole-for-every-site part of the
          // deletion, so the entry does not understate the
          // scope the confirmation then names.
          const opaqueDesc = await frame.evaluate(() => {
            const btn = document.getElementById('opaque-delete');
            const desc = document.getElementById(
              btn.getAttribute('aria-describedby'));
            return desc ? desc.textContent : '';
          });
          assert.match(opaqueDesc, /belongs to no site/);
          assert.match(opaqueDesc,
            /storage buckets and legacy file-system entries/);
          assert.match(opaqueDesc, /deleted whole for every site/);
          assert.match(opaqueDesc,
            /No site's own data, cookies or saved permissions/);
          await frame.click('#opaque-delete');
          await frame.waitForSelector('#confirm-dialog[open]');
          const seen = await frame.evaluate(() => {
            const d = document.getElementById('confirm-dialog');
            const rect = (el) => {
              const r = el.getBoundingClientRect();
              return { top: r.top, bottom: r.bottom };
            };
            return {
              innerHeight: window.innerHeight,
              dialog: rect(d),
              title: rect(document.getElementById('confirm-dialog-title')),
              text: rect(document.getElementById('confirm-text')),
              cancel: rect(d.querySelector('button[value="cancel"]')),
              confirm: rect(d.querySelector('button[value="confirm"]')),
              scrollTop: d.querySelector('.dialog-scroll').scrollTop,
              active: document.activeElement.value,
            };
          });
          assert.equal(seen.active, 'cancel', 'the safe choice takes focus');
          assert.equal(seen.scrollTop, 0, 'the text starts at its title');
          assert.ok(seen.title.top >= seen.dialog.top &&
            seen.title.bottom <= seen.dialog.bottom,
            `title in view: ${JSON.stringify(seen)}`);
          assert.ok(seen.text.top >= seen.dialog.top &&
            seen.text.top < seen.dialog.bottom,
            `text starts in view: ${JSON.stringify(seen)}`);
          for (const name of ['cancel', 'confirm']) {
            assert.ok(seen[name].top >= 0 &&
              seen[name].bottom <= seen.innerHeight,
              `${name} in view: ${JSON.stringify(seen)}`);
          }
          // The text overflows this window, so the scrolling
          // region is a Tab stop: Shift+Tab from Cancel lands
          // on it, End scrolls the last line into view, and
          // Tab then walks Cancel, Confirm and back to it.
          assert.equal(await frame.evaluate(() => {
            const s = document.querySelector('.dialog-scroll');
            return s.scrollHeight > s.clientHeight && s.tabIndex === 0;
          }), true, 'the overflowing text is a Tab stop');
          await page.keyboard.press('Shift+Tab');
          assert.equal(await frame.evaluate(() =>
            document.activeElement.className), 'dialog-scroll');
          await page.keyboard.press('End');
          await frame.waitForFunction(() => {
            const s = document.querySelector('.dialog-scroll');
            return s.scrollTop >= s.scrollHeight - s.clientHeight - 1;
          }, null, { timeout: 10000, polling: 100 });
          assert.deepEqual(await frame.evaluate(() => {
            const s = document.querySelector('.dialog-scroll');
            const t = document.getElementById('confirm-text')
              .getBoundingClientRect();
            return {
              atEnd: s.scrollTop >= s.scrollHeight - s.clientHeight - 1,
              textEndInView: t.bottom <= innerHeight,
            };
          }), { atEnd: true, textEndInView: true },
          'End scrolls the end of the confirmation into view');
          const stops = [];
          for (let i = 0; i < 3; i++) {
            stops.push(await frame.evaluate(() =>
              document.activeElement.value ||
              document.activeElement.className));
            await page.keyboard.press('Tab');
          }
          assert.deepEqual(stops, ['dialog-scroll', 'cancel', 'confirm'],
            'the low-window Tab order follows the visual order');
          await frame.click('#confirm-dialog button[value="cancel"]');
          // With about 160px of frame height under the shell
          // chrome the answers are taller than half the
          // dialog: the row scrolls itself instead of pushing
          // the confirm answer off screen, Tab focus scrolls
          // it into view, and the scrolling text is a named
          // region. Escape closes it unanswered.
          await page.setViewportSize({ width: 256, height: 284 });
          await frame.click('#opaque-delete');
          await frame.waitForSelector('#confirm-dialog[open]');
          const tiny = await frame.evaluate(() => {
            const d = document.getElementById('confirm-dialog');
            const s = d.querySelector('.dialog-scroll');
            const a = d.querySelector('.actions');
            const box = (el) => {
              const b = el.getBoundingClientRect();
              return { top: b.top, bottom: b.bottom, left: b.left, right: b.right };
            };
            return {
              innerWidth: window.innerWidth, innerHeight: window.innerHeight,
              dialog: box(d), actions: box(a),
              actionsClient: a.clientHeight, actionsScrollH: a.scrollHeight,
              scrollClient: s.clientHeight,
              scrollRole: s.getAttribute('role'),
              scrollLabel: s.getAttribute('aria-label'),
              active: document.activeElement.value,
            };
          });
          assert.equal(tiny.active, 'cancel',
            'the safe choice takes focus on the tiny window');
          assert.ok(tiny.dialog.top >= 0 &&
            tiny.dialog.bottom <= tiny.innerHeight &&
            tiny.actions.top >= 0 &&
            tiny.actions.bottom <= tiny.innerHeight,
            `dialog and answer row on screen on the tiny window: ${JSON.stringify(tiny)}`);
          assert.ok(tiny.scrollClient > 0,
            `the confirmation text keeps room on the tiny window: ${JSON.stringify(tiny)}`);
          assert.equal(tiny.scrollRole, 'region',
            'the scrolling confirmation text is a named region');
          assert.equal(tiny.scrollLabel, 'Confirmation details',
            'the scrolling confirmation text names itself');
          await page.keyboard.press('Tab');
          const confirmSeen = await frame.evaluate(() => {
            const btn = document.querySelector(
              '#confirm-dialog button[value="confirm"]');
            const b = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(
              (b.left + b.right) / 2, (b.top + b.bottom) / 2);
            return {
              active: document.activeElement.value,
              top: b.top, bottom: b.bottom, innerHeight: window.innerHeight,
              hit: !!(hit && hit.closest &&
                hit.closest('#confirm-dialog button[value="confirm"]')),
            };
          });
          assert.equal(confirmSeen.active, 'confirm',
            'Tab reaches the confirm answer on the tiny window');
          assert.ok(confirmSeen.hit && confirmSeen.top >= 0 &&
            confirmSeen.bottom <= confirmSeen.innerHeight,
            `the confirm answer stands in view when focused on the tiny window: ${JSON.stringify(confirmSeen)}`);
          await page.keyboard.press('Escape');
          await frame.waitForFunction(
            () => !document.getElementById('confirm-dialog').open,
            null, { timeout: 10000, polling: 100 });
          // Reopening starts from the title again, not from
          // where the previous confirmation was scrolled to;
          // at a height where the text fits, the region is
          // no Tab stop.
          await page.setViewportSize({ width: 900, height: 800 });
          await frame.click('#opaque-delete');
          await frame.waitForSelector('#confirm-dialog[open]');
          assert.deepEqual(await frame.evaluate(() => {
            const s = document.querySelector('.dialog-scroll');
            return {
              scrollTop: s.scrollTop,
              fits: s.scrollHeight <= s.clientHeight,
              tabIndex: s.tabIndex,
              active: document.activeElement.value,
            };
          }), { scrollTop: 0, fits: true, tabIndex: -1, active: 'cancel' });
          const stopsNormal = [];
          for (let i = 0; i < 2; i++) {
            stopsNormal.push(await frame.evaluate(() =>
              document.activeElement.value ||
              document.activeElement.className));
            await page.keyboard.press('Tab');
          }
          assert.deepEqual(stopsNormal, ['cancel', 'confirm'],
            'no scroll stop when the text fits');
          await frame.click('#confirm-dialog button[value="cancel"]');
        });
      },
    );
  });

  it('PAGES-T15: sites with data are listed, deletable one by one and all at once', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T15', page, async () => {
        await page.evaluate(async () => {
          localStorage.setItem('https://alpha.example@k', 'a');
          localStorage.setItem('https://beta.example@k', 'b');
          // An IPv6-literal origin and the older host-only form
          // for a single-label host, as a visit and an older
          // build leave them.
          localStorage.setItem('http://[::1]:8080@k', 'v6');
          sessionStorage.setItem('http://[::1]:8080@~s~f@k', 'v6');
          localStorage.setItem('intranet@k', 'old');
          localStorage.setItem('intranet:8080@k', 'old');
          await caches.open('http://[::1]:8080@c');
          await caches.open('intranet@c');
          localStorage.setItem('null@sandbox@abc@k', 'x');
          await caches.open('https://beta.example@c');
          const root = await navigator.storage.getDirectory();
          await root.getDirectoryHandle(
            encodeURIComponent('https://alpha.example'),
            { create: true });
          window.Yoroxy.settings.grantPermissions(
            'https://gamma.example', ['camera'], null);
        });
        const frame = await openSettings(page);
        // Every host the namespaces, directories and grants
        // name stands in the list; the null@ namespace names
        // no host and does not.
        await frame.waitForFunction(() => {
          const hosts = [...document.querySelectorAll(
            '#sites-with-data [data-host]')]
            .map((b) => b.getAttribute('data-host'));
          return hosts.join(',') ===
            '[::1],alpha.example,beta.example,gamma.example,intranet';
        }, null, { timeout: 15000, polling: 100 });
        // One host's row deletes that host alone.
        await frame.click('[data-host="alpha.example"]');
        await frame.waitForSelector('#confirm-dialog[open]');
        assert.match(await frame.textContent('#confirm-text'),
          /deleted in other Yoroxy windows too/);
        assert.match(await frame.textContent('#confirm-text'),
          /zoom level and mute for the host are cleared/);
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          /Deleted \d+ stored items?, 0 cookies in this window/.test(
            document.getElementById('permission-status').textContent),
          null, { timeout: 15000, polling: 100 });
        assert.deepEqual(await page.evaluate(() => ({
          alpha: localStorage.getItem('https://alpha.example@k'),
          beta: localStorage.getItem('https://beta.example@k'),
        })), { alpha: null, beta: 'b' },
        'only the named host was deleted');
        // Delete all reaches the rest, the grant and the
        // null@ namespace included.
        await frame.click('#delete-all-site-data');
        await frame.waitForSelector('#confirm-dialog[open]');
        assert.match(await frame.textContent('#confirm-text'),
          /every site/);
        assert.match(await frame.textContent('#confirm-text'),
          /Settings, bookmarks/);
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          /for every site\./.test(
            document.getElementById('permission-status').textContent),
          null, { timeout: 20000, polling: 100 });
        assert.deepEqual(await page.evaluate(async () => ({
          beta: localStorage.getItem('https://beta.example@k'),
          ipv6: localStorage.getItem('http://[::1]:8080@k'),
          ipv6Session: sessionStorage.getItem(
            'http://[::1]:8080@~s~f@k'),
          intranet: localStorage.getItem('intranet@k'),
          intranetPort: localStorage.getItem('intranet:8080@k'),
          nullKey: localStorage.getItem('null@sandbox@abc@k'),
          caches: await caches.keys(),
          permissions: window.Yoroxy.settings.getPermissions().length,
        })), {
          beta: null, ipv6: null, ipv6Session: null,
          intranet: null, intranetPort: null, nullKey: null,
          caches: [], permissions: 0,
        },
        'all site data, grants included, is deleted');
        await frame.waitForFunction(() =>
          document.querySelectorAll(
            '#sites-with-data [data-host]').length === 0,
          null, { timeout: 15000, polling: 100 });
      });
    });
  });

  it('PAGES-T16: deleting site data from a window whose controller never started still deletes other windows\' cookies', async () => {
    await withShellTest({}, async (page, { context, appBase, fixtureBase }) => {
      await withFailureArtifacts('PAGES-T16', page, async () => {
        // A second window holds the site and its cookie; this
        // window never navigates to the web, so its controller
        // has not started when the deletion is asked for.
        const { page: other } = await openShell(context, appBase);
        await loadFixturePath(other, fixtureBase, '/');
        const otherFrame = await activeFrame(other);
        await otherFrame.evaluate(() => {
          document.cookie = 'c1=other; path=/';
        });
        assert.match(await otherFrame.evaluate(
          () => document.cookie), /c1=other/);
        await page.evaluate((origin) => {
          localStorage.setItem(origin + '@k', 'v');
        }, fixtureBase);
        const frame = await openSettings(page);
        const host = new URL(fixtureBase).hostname;
        await frame.waitForSelector(
          '#sites-with-data [data-host="' + host + '"]',
          { timeout: 15000 });
        await frame.click(
          '#sites-with-data [data-host="' + host + '"]');
        await frame.waitForSelector('#confirm-dialog[open]');
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          /Deleted \d+ stored items?, \d+ cookies? in this window/
            .test(document.getElementById('permission-status')
              .textContent),
          null, { timeout: 20000, polling: 100 });
        await otherFrame.waitForFunction(() =>
          !document.cookie.includes('c1='),
          null, { timeout: 15000, polling: 100 });
        await other.close();
      });
    });
  });

  it('PAGES-T18: Escape during IME composition does not clear a search box', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T18', page, async () => {
        const composingEscape = (frame, selector) =>
          frame.evaluate((sel) => {
            const input = document.querySelector(sel);
            input.focus();
            const composing = new KeyboardEvent('keydown', {
              key: 'Escape', bubbles: true, cancelable: true,
              isComposing: true,
            });
            input.dispatchEvent(composing);
            const legacy = new KeyboardEvent('keydown', {
              key: 'Escape', bubbles: true, cancelable: true,
            });
            Object.defineProperty(legacy, 'keyCode', { value: 229 });
            input.dispatchEvent(legacy);
            return input.value;
          }, selector);
        const settings = await openSettings(page);
        await settings.fill('#settings-search', 'dark');
        assert.equal(
          await composingEscape(settings, '#settings-search'), 'dark',
          'a composing Escape leaves the settings search standing');
        await settings.press('#settings-search', 'Escape');
        await settings.waitForFunction(
          () => document.getElementById('settings-search').value === '',
          null, { polling: 100 });
        // The saved-permissions filter in the same page.
        await settings.evaluate(() => {
          const filter = document.getElementById('permission-filter');
          filter.value = 'example';
          filter.dispatchEvent(new Event('input', { bubbles: true }));
        });
        assert.equal(
          await composingEscape(settings, '#permission-filter'),
          'example',
          'a composing Escape leaves the permission filter standing');
        // The filter stands hidden with no saved permissions,
        // so the plain Escape is dispatched to it directly.
        assert.equal(await settings.evaluate(() => {
          const filter = document.getElementById('permission-filter');
          filter.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', bubbles: true, cancelable: true,
          }));
          return filter.value;
        }), '', 'a plain Escape clears the permission filter');
        // A list page's search box (history here; bookmarks and
        // downloads share the handler).
        const history = await openInternal(page, 'yoroxy://history');
        await history.fill('#history-search', 'page');
        assert.equal(
          await composingEscape(history, '#history-search'), 'page',
          'a composing Escape leaves the history search standing');
        await history.press('#history-search', 'Escape');
        await history.waitForFunction(
          () => document.getElementById('history-search').value === '',
          null, { polling: 100 });
      });
    });
  });
});
