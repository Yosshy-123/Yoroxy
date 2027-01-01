/*
 * The split internal pages: history, bookmarks, downloads,
 * settings sub-pages, and version open by address, menu,
 * shortcut, and mutual navigation; unknown yoroxy:// paths
 * error without searching; bookmark editing and open-all;
 * downloads recorded as they happen.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:net';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import {
  activeFrame,
  loadFixturePath,
  openInternal,
  tabsInfo,
  typeAddress,
  withShellTest,
} from '../support/shell.mjs';

describe('internal pages', () => {
  it('PAGES-T6: each internal page opens by address and links to the others', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T6', page, async () => {
        for (const [address, heading] of [
          ['yoroxy://history', 'History'],
          ['yoroxy://bookmarks', 'Bookmarks'],
          ['yoroxy://downloads', 'Downloads'],
          ['yoroxy://version', 'Version'],
          ['yoroxy://settings', 'Settings'],
        ]) {
          let frame = await openInternal(page, address);
          // Re-acquire the frame while waiting: navigating the same
          // tab replaces its document, and a frame handle taken
          // before the swap can keep pointing at the old page.
          await pollUntil(
            async () => {
              frame = await activeFrame(page);
              return frame.evaluate(() =>
                document.querySelector('h1')?.textContent).catch(() => null);
            },
            (text) => text === heading,
            {
              timeoutMs: 15000,
              pollMs: 250,
              message: `${address} shows the ${heading} heading`,
            },
          );
          frame = await activeFrame(page);
          const nav = await frame.evaluate(() =>
            [...document.querySelectorAll('[data-internal-nav] a')]
              .map((a) => [a.textContent, a.getAttribute('href')]));
          assert.deepEqual(nav, [
            ['History', '/internal/history.html'],
            ['Bookmarks', '/internal/bookmarks.html'],
            ['Downloads', '/internal/downloads.html'],
            ['Settings', '/internal/settings.html'],
            ['Version', '/internal/version.html'],
          ]);
          const current = await frame.evaluate(() =>
            document.querySelector('[data-internal-nav] [aria-current="page"]')
              .textContent);
          assert.equal(current, heading);
        }

        // Navigation reuses the open page's tab instead of piling up.
        const before = (await tabsInfo(page)).length;
        const frame = await activeFrame(page);
        await frame.click('[data-internal-nav] a[href="/internal/history.html"]');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'history', null, { polling: 100 },
        );
        assert.equal((await tabsInfo(page)).length, before);
      });
    });
  });

  it('PAGES-T7: settings sub-pages open at their section; unknown paths error', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T7', page, async () => {
        let frame = await openInternal(page, 'yoroxy://settings/content');
        await frame.waitForSelector('#permissions');
        assert.match(await page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().url),
          /yoroxy:\/\/settings\/content/);
        assert.match(await page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().title),
          /Site settings/);

        frame = await openInternal(page, 'yoroxy://settings/shortcuts');
        await frame.waitForFunction(() =>
          document.getElementById('shortcuts')
            .getBoundingClientRect().top < window.innerHeight, null, { polling: 100 });
        assert.match(await frame.textContent('#shortcuts'), /Alt\+J/);

        for (const bad of ['yoroxy://settings/nope', 'yoroxy://bookmark',
          'yoroxy://history/extra']) {
          frame = await openInternal(page, bad,
            { expectedUrl: 'yoroxy://error', expectedText: bad });
          await frame.waitForSelector('#destination-box:not([hidden])');
          assert.match(await frame.textContent('#heading'), /doesn't exist/);
          assert.match(await frame.textContent('#destination'),
            new RegExp(bad.replace(/[/]/g, '\\/')));
        }
      });
    });
  });

  it('PAGES-T8: Alt+J and the main menu open Downloads; Alt+H and Alt+B open theirs', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T8', page, async () => {
        await page.keyboard.press('Alt+j');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'downloads', null, { polling: 100 },
        );
        await page.keyboard.press('Alt+h');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'history', null, { polling: 100 },
        );
        await page.keyboard.press('Alt+b');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'bookmarks', null, { polling: 100 },
        );

        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const labels = await page.ui.evaluate(() =>
          [...document.querySelectorAll('#ctxmenu button')]
            .map((item) => item.textContent));
        for (const label of ['History', 'Bookmarks', 'Downloads', 'Settings']) {
          assert.ok(labels.some((text) => text.includes(label)),
            `main menu has ${label}`);
        }
        await page.ui.evaluate(() => {
          const item = [...document.querySelectorAll('#ctxmenu button')]
            .find((el) => el.textContent.includes('Downloads'));
          item.click();
        });
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'downloads', null, { polling: 100 },
        );
      });
    });
  });

  it('PAGES-T9: bookmarks edit in place, refuse duplicates, and open all in new tabs', async () => {
    await withShellTest(
      { injected: true },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('PAGES-T9', page, async () => {
          await page.evaluate((base) => {
            localStorage.setItem('yoroxy:bookmarks', JSON.stringify([
              { url: `${base}/a`, title: 'A page', at: 1 },
              { url: `${base}/b`, title: 'B page', at: 2 },
            ]));
          }, fixtureBase);
          const frame = await openInternal(page, 'yoroxy://bookmarks');
          await frame.waitForSelector('#bookmark-list .saved-row');

          // Search narrows the list.
          await frame.fill('#bookmark-search', 'b page');
          await frame.waitForFunction(() =>
            document.querySelectorAll('#bookmark-list .saved-row').length === 1, null, { polling: 100 });
          await frame.click('#bookmark-search-clear');
          await frame.waitForFunction(() =>
            document.querySelectorAll('#bookmark-list .saved-row').length === 2, null, { polling: 100 });

          // Edit the first bookmark's title.
          await frame.evaluate(() => {
            const row = document.querySelector('#bookmark-list .saved-row');
            [...row.querySelectorAll('button')]
              .find((b) => b.textContent === 'Edit').click();
          });
          await frame.fill('#bookmark-edit-title', 'Renamed');
          await frame.click('.saved-edit-form button[type="submit"]');
          await frame.waitForFunction(() =>
            document.querySelector('#bookmark-list .saved-title')
              .textContent === 'Renamed', null, { polling: 100 });

          // Editing onto an existing address is refused in place,
          // and the stored list is unchanged by the attempt.
          const storedBefore = await page.evaluate(
            () => localStorage.getItem('yoroxy:bookmarks'));
          await frame.evaluate(() => {
            const row = document.querySelector('#bookmark-list .saved-row');
            [...row.querySelectorAll('button')]
              .find((b) => b.textContent === 'Edit').click();
          });
          await frame.fill('#bookmark-edit-url', `${fixtureBase}/b`);
          await frame.click('.saved-edit-form button[type="submit"]');
          await frame.waitForSelector('#bookmark-edit-error:not([hidden])');
          assert.equal(await frame.getAttribute(
            '#bookmark-edit-url', 'aria-invalid'), 'true',
          'the address refusal marks the address invalid');
          // A rebuild under the refusal (a bookmark added
          // elsewhere) stands the mark back up with its text;
          // editing another field then clears both together.
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/c`, 'C page', null);
          }, fixtureBase);
          await frame.waitForFunction(() =>
            document.querySelectorAll('#bookmark-list .saved-row')
              .length === 3, null, { polling: 100 });
          assert.equal(await frame.getAttribute(
            '#bookmark-edit-url', 'aria-invalid'), 'true',
          'the rebuilt editor keeps the invalid mark');
          await page.evaluate((base) => {
            window.Yoroxy.settings.removeBookmark(`${base}/c`);
          }, fixtureBase);
          await frame.waitForFunction(() =>
            document.querySelectorAll('#bookmark-list .saved-row')
              .length === 2, null, { polling: 100 });
          await frame.fill('#bookmark-edit-title', 'Renamed');
          assert.equal(await frame.getAttribute(
            '#bookmark-edit-url', 'aria-invalid'), null,
          'clearing the refusal clears the invalid mark with it');
          // A modified Escape is not the form's; plain Escape
          // cancels, returning focus to the Edit button.
          await frame.press('#bookmark-edit-url', 'Shift+Escape');
          assert.ok(await frame.$('.saved-edit-form'),
            'Shift+Escape does not cancel the edit');
          await frame.press('#bookmark-edit-url', 'Escape');
          await frame.waitForFunction(() =>
            !document.querySelector('.saved-edit-form'),
          null, { polling: 100 });
          assert.equal(await frame.evaluate(() =>
            document.activeElement.getAttribute('aria-label')),
          'Edit bookmark Renamed',
          'Escape returns focus to the Edit button');
          assert.equal(
            await page.evaluate(
              () => localStorage.getItem('yoroxy:bookmarks')),
            storedBefore,
            'the refused duplicate edit left the stored list unchanged',
          );

          // The bookmark being edited goes (deleted in
          // another tab): the editor and its draft stand,
          // named as gone, focus still in the editor - as
          // the bookmarks bar's form stands - and saving
          // is refused the same way. Cancelling lands
          // focus on the neighbouring row, not the body.
          await frame.evaluate(() => {
            const row = document.querySelector('#bookmark-list .saved-row');
            [...row.querySelectorAll('button')]
              .find((b) => b.textContent === 'Edit').click();
          });
          await frame.fill('#bookmark-edit-title', 'Draft kept');
          await page.evaluate((base) => {
            window.Yoroxy.settings.removeBookmark(`${base}/a`);
          }, fixtureBase);
          await frame.waitForFunction(() =>
            document.getElementById('bookmark-edit-error')
              .textContent.includes('no longer saved'),
          null, { polling: 100 });
          assert.equal(await frame.inputValue('#bookmark-edit-title'),
            'Draft kept', 'the gone bookmark edit keeps its draft');
          assert.equal(await frame.evaluate(() =>
            document.activeElement.id), 'bookmark-edit-title',
          'focus stays in the editor, not on the body');
          await frame.click('.saved-edit-form button[type="submit"]');
          await frame.waitForFunction(() =>
            document.getElementById('bookmark-edit-error')
              .textContent.includes('no longer saved') &&
            document.activeElement.id === 'bookmark-edit-url',
          null, { polling: 100 });
          assert.equal(await frame.inputValue('#bookmark-edit-title'),
            'Draft kept', 'the refused save keeps the draft');
          await frame.click('#bookmark-edit-cancel');
          await frame.waitForFunction(() =>
            !document.querySelector('.saved-edit-form'),
          null, { polling: 100 });
          assert.notEqual(await frame.evaluate(() =>
            document.activeElement.tagName), 'BODY',
          'cancelling the gone edit lands focus on a neighbour');
          await page.evaluate((base) => {
            window.Yoroxy.settings.restoreBookmark(
              { url: `${base}/a`, title: 'Renamed', at: 1 }, 0);
          }, fixtureBase);
          await frame.waitForFunction(() =>
            document.querySelectorAll('#bookmark-list .saved-row')
              .length === 2,
          null, { polling: 100 });

          // The opened tabs are the ones whose ids are new, in
          // strip order among themselves, waited on by their
          // addresses: a count alone resolves while they are
          // still loading, and slicing by position assumes
          // open-all appends.
          const beforeIds = new Set((await tabsInfo(page)).map((t) => t.id));
          await frame.click('#bookmark-restore-all');
          await frame.waitForSelector('#confirm-dialog[open]');
          await frame.click('#confirm-dialog button[value="confirm"]');
          const opened = await pollUntil(
            async () => (await tabsInfo(page)).filter((t) => !beforeIds.has(t.id)),
            (tabs) => tabs.length === 2 &&
              tabs.every((t) => t.loadState !== 'loading') &&
              tabs.map((t) => t.url).join(' ') === `${fixtureBase}/a ${fixtureBase}/b`,
            { timeoutMs: 15000, message: 'open-all adds the bookmarks in list order' },
          );
          assert.deepEqual(opened.map((t) => t.url), [`${fixtureBase}/a`, `${fixtureBase}/b`]);
        });
      },
    );
  });

  it('PAGES-T10: downloads record as they happen, blob without an address', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T10', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        let frame = await activeFrame(page);
        await frame.evaluate(() => {
          const blob = new Blob(['hello'], { type: 'text/plain' });
          const a = document.createElement('a');
          a.id = 'blob-download';
          a.href = URL.createObjectURL(blob);
          a.download = 'hello.txt';
          a.textContent = 'download';
          document.body.appendChild(a);
        });
        const downloadsSeenEarly = [];
        page.on('download', (d) => downloadsSeenEarly.push(d));
        await frame.click('#blob-download');
        await pollUntil(() => downloadsSeenEarly.length,
          (n) => n === 1,
          { timeoutMs: 15000, message: 'the first download is saved' });
        await page.waitForFunction(() => {
          const raw = localStorage.getItem('yoroxy:downloads');
          return raw && JSON.parse(raw).length === 1;
        }, null, { timeout: 15000, polling: 100 });

        // The list stands from the start: no switch, no
        // turn-on screen, the recorded download already there.
        const downloads = await openInternal(page, 'yoroxy://downloads');
        await downloads.waitForFunction(() =>
          document.querySelectorAll('#download-list .saved-row').length === 1,
          null, { polling: 100 });
        assert.equal(await downloads.evaluate(() =>
          [...document.querySelectorAll('#download-list button')]
            .some((b) => b.textContent.startsWith('Turn on'))), false,
          'no turn-on screen for a list that is always kept');

        // Back to the fixture and download again, both kinds.
        await loadFixturePath(page, fixtureBase, '/');
        frame = await activeFrame(page);
        await frame.evaluate(() => {
          const blob = new Blob(['hello'], { type: 'text/plain' });
          const a = document.createElement('a');
          a.id = 'blob-download';
          a.href = URL.createObjectURL(blob);
          a.download = 'hello.txt';
          a.textContent = 'download';
          document.body.appendChild(a);
        });
        await frame.waitForSelector('#blob-download');
        const downloadsSeen = [];
        page.on('download', (d) => downloadsSeen.push(d));
        await frame.click('#blob-download');
        await frame.click('#dl');
        // Both saved files, byte for byte: the blob the page
        // generated and the fixture file it linked.
        await pollUntil(
          () => downloadsSeen.map((d) => d.suggestedFilename()).sort(),
          (names) => names.join(' ') === 'file.txt hello.txt',
          { timeoutMs: 15000, message: 'both downloads are saved' },
        );
        const savedBytes = {};
        for (const d of downloadsSeen) {
          const savedPath = await d.path();
          assert.ok(savedPath, `${d.suggestedFilename()} was saved to a file`);
          savedBytes[d.suggestedFilename()] = fs.readFileSync(savedPath);
        }
        assert.deepEqual(savedBytes['hello.txt'], Buffer.from('hello'),
          'the saved blob download is exactly the generated bytes');
        assert.deepEqual(savedBytes['file.txt'], Buffer.from('hi'),
          'the saved file download is exactly the fixture file bytes');
        await page.waitForFunction(() => {
          const raw = localStorage.getItem('yoroxy:downloads');
          return raw && JSON.parse(raw).length === 3;
        }, null, { timeout: 15000, polling: 100 });
        const stored = await page.evaluate(() =>
          JSON.parse(localStorage.getItem('yoroxy:downloads')));
        const blob = stored.find((d) => d.filename === 'hello.txt');
        const file = stored.find((d) => d.filename === 'file.txt');
        assert.ok(blob, 'blob download recorded');
        assert.equal(blob.url, null, 'blob download keeps no address');
        assert.ok(file, 'same-origin download recorded');
        assert.match(file.url, /\/file\.txt$/);

        const list = await openInternal(page, 'yoroxy://downloads');
        await list.waitForFunction(() =>
          document.querySelectorAll('#download-list .saved-row').length === 3, null, { polling: 100 });
        assert.match(await list.textContent('#download-list'),
          /no address to fetch again/);
        // Remove one, undo brings it back.
        await list.evaluate(() => {
          const row = document.querySelector('#download-list .saved-row');
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Remove').click();
        });
        await list.waitForFunction(() =>
          document.querySelectorAll('#download-list .saved-row').length === 2, null, { polling: 100 });
        await list.click('#undo-btn');
        await list.waitForFunction(() =>
          document.querySelectorAll('#download-list .saved-row').length === 3, null, { polling: 100 });
      });
    });
  });

  it('PAGES-T11: history entries keep their titles', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T11', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await loadFixturePath(page, fixtureBase, '/p2');
        const frame = await openInternal(page, 'yoroxy://history');
        await frame.waitForFunction(() =>
          document.querySelectorAll('#history-list .saved-row').length >= 2,
          null, { timeout: 15000, polling: 100 });
        const text = await frame.textContent('#history-list');
        assert.match(text, /Target Home/);
        assert.match(text, /Page 2/);
        // The search box is capped at the query length the
        // shell receives, so the open-tabs list and the saved
        // lists are judged by the same query text.
        assert.equal(await frame.evaluate(() =>
          document.getElementById('history-search').maxLength),
        await frame.evaluate(() =>
          window.Yoroxy.config.MAX_HISTORY_QUERY),
        'the history search cap is the shell query cap');
        // The title itself opens the entry, as in a
        // browser's history list: no separate Go button.
        assert.equal(await frame.evaluate(() =>
          [...document.querySelectorAll('#history-list button')]
            .some((b) => b.textContent.trim() === 'Go')), false,
        'no Go button stands beside the entries');
        await frame.evaluate(() => {
          [...document.querySelectorAll(
            '#history-list button.saved-title')]
            .find((b) => b.textContent.includes('Target Home'))
            .click();
        });
        await pollUntil(
          async () => (await tabsInfo(page))
            .find((t) => t.active)?.url,
          (url) => url === `${fixtureBase}/`,
          { timeoutMs: 15000, pollMs: 250,
            message: 'clicking the history title goes to it' },
        );
      });
    });
  });

  it('PAGES-T11b: the History list re-reads when its tab is brought forward', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T11b', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const ids = await page.evaluate(() => {
          const tabs = window.Yoroxy.shell.tabs;
          const web = tabs.getActive();
          const history = tabs.createTab({
            target: { kind: 'internal', name: 'history' },
            active: true, origin: 'user',
          });
          return { web: web.id, history: history.id };
        });
        let frame = await activeFrame(page);
        await frame.waitForFunction(() =>
          document.querySelector('#history-list')?.textContent
            .includes('Target Home'),
          null, { timeout: 15000, polling: 100 });
        assert.ok(!(await frame.textContent('#history-list'))
          .includes('Page 2'), 'Page 2 is not in the list yet');

        // The other tab moves while History is behind it; coming
        // back to History re-reads the list instead of standing
        // on the one from when the page loaded.
        await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.activate(id), ids.web);
        await loadFixturePath(page, fixtureBase, '/p2');
        await page.evaluate((id) =>
          window.Yoroxy.shell.tabs.activate(id), ids.history);
        await pollUntil(
          async () => {
            frame = await activeFrame(page);
            return frame.textContent('#history-list').catch(() => '');
          },
          (text) => text.includes('Page 2'),
          { timeoutMs: 15000, pollMs: 250,
            message: 'the History list names the page the other tab moved to' },
        );
      });
    });
  });

  it('PAGES-T12: an unreachable address lands on the error page, not the internal error', async () => {
    /* A port nothing listens on: the connection is refused, with
     * no external network involved. */
    const deadPort = await new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    });
    const dead = `http://127.0.0.1:${deadPort}/`;
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T12', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        let frame = await activeFrame(page);
        /* A fetch to the same dead address rejects, as a network
         * failure does, instead of resolving with an internal
         * error as its body. */
        const fetched = await frame.evaluate(async (url) => {
          try {
            const res = await fetch(url);
            return 'resolved ' + res.status + ' ' +
              (await res.text()).slice(0, 80);
          } catch (err) {
            return 'rejected ' + err.name;
          }
        }, dead);
        assert.match(fetched, /^rejected /, fetched);

        const waitErrorPage = async () => {
          await page.waitForFunction(
            () => {
              const t = window.Yoroxy.shell.tabs.getActive();
              return t && t.kind === 'internal' && t.loadState !== 'loading' &&
                t.url.startsWith('yoroxy://error');
            },
            null,
            { timeout: 15000, polling: 100 },
          );
          return activeFrame(page);
        };
        await typeAddress(page, dead);
        frame = await waitErrorPage();
        await frame.waitForSelector('#destination-box:not([hidden])');
        assert.match(await frame.textContent('#heading'),
          /can't be reached/);
        const detail = await frame.textContent('#detail');
        assert.ok(detail.includes(`127.0.0.1:${deadPort}`),
          'the destination is named: ' + detail);
        assert.match(detail, /was refused/,
          'the refused connection is named as such: ' + detail);
        assert.equal(await frame.textContent('#destination'), dead);
        const body = await frame.evaluate(() => document.body.innerText);
        assert.ok(!body.includes('Internal Service Worker Error'),
          'no internal error text: ' + body);
        assert.ok(!body.includes('error code'),
          'no internal error code: ' + body);
        for (const selector of ['#back', '#new-tab', '#reload',
          '#search-input']) {
          assert.ok(await frame.isVisible(selector),
            selector + ' is offered');
        }
        const tabUrl = await page.evaluate(() =>
          window.Yoroxy.shell.tabs.getActive().url);
        assert.ok(!tabUrl.includes('127.0.0.1'),
          'no plain destination in the error address: ' + tabUrl);

        /* Reload retries the same address and lands here again. */
        await frame.evaluate(() => { window.__beforeReload = 1; });
        await frame.click('#reload');
        frame = await waitErrorPage();
        await pollUntil(
          async () => {
            frame = await activeFrame(page);
            return frame.evaluate(() => ({
              marker: window.__beforeReload || 0,
              destination: document.getElementById('destination')
                ?.textContent,
            })).catch(() => null);
          },
          (state) => state && state.marker === 0 &&
            state.destination === dead,
          { timeoutMs: 15000, pollMs: 250,
            message: 'reload retries the dead address' },
        );

        /* Back steps through the error pages to the page before. */
        frame = await activeFrame(page);
        await frame.click('#back');
        frame = await waitErrorPage();
        await frame.click('#back');
        await page.waitForFunction(
          (want) => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.kind === 'web' && t.loadState !== 'loading' && t.url === want;
          },
          fixtureBase + '/',
          { timeout: 15000, polling: 100 },
        );

        /* The search box is a way out to another address. */
        await typeAddress(page, dead);
        frame = await waitErrorPage();
        await frame.fill('#search-input', fixtureBase + '/p2');
        await frame.press('#search-input', 'Enter');
        await page.waitForFunction(
          (want) => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.kind === 'web' && t.loadState !== 'loading' && t.url === want;
          },
          fixtureBase + '/p2',
          { timeout: 15000, polling: 100 },
        );
      });
    });
  });

  it('PAGES-T13: the recorded download name is the saved name', async () => {
    await withShellTest({
      injected: true,
      settingsOverrides: {
        features: { sessionRestore: false },
      },
    }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T13', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          for (const [id, name] of [['dl-evil', '../../evil.txt'],
            ['dl-con', 'CON.txt']]) {
            const a = document.createElement('a');
            a.id = id;
            a.href = URL.createObjectURL(
              new Blob(['x'], { type: 'text/plain' }));
            a.download = name;
            a.textContent = name;
            document.body.appendChild(a);
          }
        });
        const downloadsSeen = [];
        page.on('download', (d) => downloadsSeen.push(d));
        await frame.click('#dl-evil');
        await pollUntil(
          () => downloadsSeen.map((d) => d.suggestedFilename()),
          (names) => names.join(' ') === '_.._evil.txt',
          { timeoutMs: 15000, message: 'the evil name is saved cleaned' },
        );
        await frame.click('#dl-con');
        await pollUntil(
          () => downloadsSeen.map((d) => d.suggestedFilename()),
          (names) => names.join(' ') === '_.._evil.txt CON_.txt',
          { timeoutMs: 15000, message: 'the device name is saved cleaned' },
        );
        await page.waitForFunction(() => {
          const raw = localStorage.getItem('yoroxy:downloads');
          return raw && JSON.parse(raw).length === 2;
        }, null, { timeout: 15000, polling: 100 });
        const stored = await page.evaluate(() =>
          JSON.parse(localStorage.getItem('yoroxy:downloads')));
        assert.deepEqual(stored.map((d) => d.filename).sort(),
          ['CON_.txt', '_.._evil.txt'],
          'the recorded names are the saved names');
      });
    });
  });
  it('PAGES-T21: the bookmarks manager tree, search, add, sort and folder delete', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T21', page, async () => {
        await page.evaluate((base) => {
          localStorage.setItem('yoroxy:bookmarks', JSON.stringify([
            { id: 'dev', folder: true, title: 'Dev', at: 1 },
            { url: `${base}/z`, title: 'Zeta', at: 2, parent: 'dev' },
            { url: `${base}/a`, title: 'Alpha', at: 3, parent: 'dev' },
            { url: `${base}/r`, title: 'Root page', at: 4 },
          ]));
        }, fixtureBase);
        const frame = await openInternal(page, 'yoroxy://bookmarks');
        await frame.waitForSelector('#bookmark-list .saved-row');
        // The tree navigates into the folder.
        await frame.evaluate(() => {
          [...document.querySelectorAll('.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Dev')).click();
        });
        await frame.waitForFunction(() =>
          document.querySelectorAll('#bookmark-list .saved-row')
            .length === 2, null, { polling: 100 });
        assert.match(await frame.textContent('#bookmark-breadcrumb'),
          /Bookmarks bar \/ Dev/);
        // A rebuild keeps focus on the tree control it stood
        // on instead of dropping it to the page body.
        await frame.evaluate(() => {
          const btn = [...document.querySelectorAll(
            '.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Dev'));
          btn.focus();
          btn.click();
        });
        assert.equal(await frame.evaluate(() =>
          document.activeElement.textContent.trim()), 'Dev',
        'tree focus survives the rebuild');
        // The bar stands expanded in the tree: its toggle says
        // so, one click collapses it, the next expands it.
        const rootToggle = () => frame.evaluate(() =>
          document.querySelector(
            '.bookmark-tree-row .bookmark-tree-toggle')
            .getAttribute('aria-expanded'));
        assert.equal(await rootToggle(), 'true',
          'the bar toggle stands expanded');
        await frame.click(
          '.bookmark-tree-row .bookmark-tree-toggle');
        await frame.waitForFunction(() =>
          ![...document.querySelectorAll('.bookmark-tree-name')]
            .some((b) => b.textContent.includes('Dev')),
        null, { polling: 100 });
        await frame.click(
          '.bookmark-tree-row .bookmark-tree-toggle');
        await frame.waitForFunction(() =>
          [...document.querySelectorAll('.bookmark-tree-name')]
            .some((b) => b.textContent.includes('Dev')),
        null, { polling: 100 });
        // Sort by name orders the folder.
        await frame.click('#bookmark-sort');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list .saved-title')
            .textContent === 'Alpha', null, { polling: 100 });
        // Alt+Arrow from a row's Edit button moves the row
        // and keeps focus on that button, as the bar's move
        // keeps its item; the folder row's open button
        // names the folder it opens.
        await frame.evaluate(() => {
          [...document.querySelectorAll(
            '#bookmark-list .saved-actions .btn')]
            .find((b) => b.getAttribute('aria-label') ===
              'Edit bookmark Alpha').focus();
        });
        await page.keyboard.press('Alt+ArrowDown');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list .saved-title')
            .textContent === 'Zeta' &&
          document.activeElement.getAttribute('aria-label') ===
            'Edit bookmark Alpha', null, { polling: 100 });
        await page.keyboard.press('Alt+ArrowUp');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list .saved-title')
            .textContent === 'Alpha', null, { polling: 100 });
        // Search crosses folders and names the folder path.
        await frame.fill('#bookmark-search', 'root page');
        await frame.waitForFunction(() =>
          document.querySelectorAll('#bookmark-list .saved-row')
            .length === 1, null, { polling: 100 });
        assert.match(await frame.textContent('#bookmark-list'),
          /Bookmarks bar/, 'the search row names its folder');
        assert.equal(await frame.evaluate(() =>
          document.getElementById('bookmark-sort').disabled), true,
        'sort stands disabled over search results');
        // Opening a folder from the tree leaves search behind.
        await frame.evaluate(() => {
          [...document.querySelectorAll('.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Dev')).click();
        });
        await frame.waitForFunction(() =>
          document.querySelectorAll('#bookmark-list .saved-row')
            .length === 2 &&
          document.getElementById('bookmark-search').value === '',
        null, { polling: 100 });
        // Add a bookmark and a folder from the toolbar.
        await frame.click('#bookmark-add');
        assert.equal(await frame.evaluate(() =>
          document.activeElement.id), 'bookmark-edit-title',
        'the editor takes focus as it opens');
        await frame.fill('#bookmark-edit-title', 'Added');
        await frame.fill('#bookmark-edit-url', `${fixtureBase}/new`);
        await frame.click('.saved-edit-form button[type="submit"]');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Added'), null, { polling: 100 });
        assert.equal(await frame.evaluate(() =>
          document.activeElement.getAttribute('aria-label')),
        'Added', 'saving lands focus on the new row');
        await frame.click('#bookmark-new-folder');
        await frame.fill('#bookmark-edit-title', 'Later');
        await frame.click('.saved-edit-form button[type="submit"]');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Later'), null, { polling: 100 });
        assert.equal(await frame.evaluate(() =>
          document.activeElement.getAttribute('aria-label')),
        'Later, folder', 'saving lands focus on the new folder');
        // The editor stands while a search leaves its node
        // out: the draft is not stranded invisibly for the
        // next Edit or Add to replace.
        await frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Later'));
          [...row.querySelectorAll('button')]
            .find((btn) => btn.textContent === 'Edit').click();
        });
        await frame.fill('#bookmark-edit-title', 'Later draft');
        await frame.fill('#bookmark-search', 'root page');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Root page'), null,
        { polling: 100 });
        assert.equal(await frame.inputValue('#bookmark-edit-title'),
          'Later draft',
          'the editor stands over search results without its node');
        await frame.click('#bookmark-search-clear');
        await frame.click('#bookmark-edit-cancel');
        // Deleting the folder from the bar view undoes whole.
        await frame.evaluate(() => {
          [...document.querySelectorAll('.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Bookmarks bar'))
            .click();
        });
        await frame.waitForFunction(() =>
          document.querySelectorAll('#bookmark-list .saved-row')
            .length === 2, null, { polling: 100 });
        await frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Dev'));
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Delete').click();
        });
        await frame.waitForFunction(() =>
          !document.querySelector('#bookmark-list')
            .textContent.includes('Dev'), null, { polling: 100 });
        await frame.click('#undo-btn');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Dev'), null, { polling: 100 });
        // Cancelling a new entry returns focus to the button
        // that opened the editor, not a row's Delete.
        await frame.click('#bookmark-add');
        await frame.click('#bookmark-edit-cancel');
        assert.equal(await frame.evaluate(() =>
          document.activeElement.id), 'bookmark-add',
        'cancelling a new bookmark lands on Add bookmark');
        await frame.click('#bookmark-new-folder');
        await frame.click('#bookmark-edit-cancel');
        assert.equal(await frame.evaluate(() =>
          document.activeElement.id), 'bookmark-new-folder',
        'cancelling a new folder lands on New folder');

        // The folder chosen in the editor goes meanwhile: the
        // select names it as gone instead of falling back to
        // the bar, saving refuses on the folder field (the
        // address is not marked invalid), and choosing the
        // bar then saves there. Focus in the tree also stands
        // while the editor is open.
        await frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Root page'));
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Edit').click();
        });
        await frame.selectOption('#bookmark-edit-folder', 'dev');
        await frame.evaluate(() => {
          const btn = [...document.querySelectorAll(
            '.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Dev'));
          btn.focus();
          btn.click();
        });
        assert.equal(await frame.evaluate(() =>
          document.activeElement.textContent.trim()), 'Dev',
        'tree focus stands while the editor is open');
        await frame.evaluate(() => {
          [...document.querySelectorAll('.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Bookmarks bar'))
            .click();
        });
        // Focus standing on the tree name of a folder deleted
        // elsewhere lands on the bar's tree name, not the body.
        await frame.evaluate(() => {
          [...document.querySelectorAll('.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Dev')).focus();
        });
        await page.evaluate(() => {
          window.Yoroxy.settings.deleteBookmarkFolder('dev');
        });
        await frame.waitForFunction(() =>
          document.activeElement.textContent.trim() ===
            'Bookmarks bar', null, { polling: 100 });
        await frame.waitForFunction(() =>
          document.getElementById('bookmark-edit-folder').value ===
            'dev' &&
          document.getElementById('bookmark-edit-folder')
            .selectedOptions[0].textContent
            .includes('no longer saved'), null, { polling: 100 });
        await frame.click('.saved-edit-form button[type="submit"]');
        await frame.waitForFunction(() =>
          document.getElementById('bookmark-edit-error')
            .textContent.includes('Choose a folder') &&
          document.activeElement.id === 'bookmark-edit-folder' &&
          !document.getElementById('bookmark-edit-url')
            .hasAttribute('aria-invalid'), null, { polling: 100 });
        await frame.selectOption('#bookmark-edit-folder', '');
        await frame.click('.saved-edit-form button[type="submit"]');
        await frame.waitForFunction(() =>
          !document.querySelector('.saved-edit-form') &&
          document.querySelector('#bookmark-list')
            .textContent.includes('Root page'), null,
        { polling: 100 });

        // Delete on the focused row deletes with undo, as
        // on the bookmarks bar.
        await frame.evaluate(() => {
          [...document.querySelectorAll('#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Root page'))
            .focus();
        });
        await page.keyboard.press('Delete');
        await frame.waitForFunction(() =>
          !document.querySelector('#bookmark-list')
            .textContent.includes('Root page'),
        null, { polling: 100 });
        await frame.click('#undo-btn');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Root page'),
        null, { polling: 100 });

        // At the entry cap, adding names the limit, not the
        // address rules the address already satisfies.
        await page.evaluate(() => {
          localStorage.setItem('yoroxy:bookmarks', JSON.stringify(
            Array.from({ length: 200 }, (_, i) => ({
              url: `https://filler-${i}.example/`, title: 'F', at: 1,
            }))));
        });
        await frame.evaluate(() => location.reload());
        await frame.waitForFunction(() =>
          document.querySelectorAll('#bookmark-list .saved-row')
            .length === 200, null, { polling: 100 });
        await frame.click('#bookmark-add');
        await frame.fill('#bookmark-edit-title', 'One too many');
        await frame.fill('#bookmark-edit-url',
          'https://one-too-many.example/');
        await frame.click('.saved-edit-form button[type="submit"]');
        await frame.waitForFunction(() =>
          document.getElementById('bookmark-edit-error')
            .textContent.includes('bookmark limit is reached'),
        null, { polling: 100 });
      });
    });
  });
  it('PAGES-T22: manager address edit lands focus on its row, a shown folder deleted elsewhere lands on its parent, a drop on a gone row is named', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T22', page, async () => {
        await page.evaluate((base) => {
          localStorage.setItem('yoroxy:bookmarks', JSON.stringify([
            { id: 'outer', folder: true, title: 'Outer', at: 1 },
            { id: 'inner', folder: true, title: 'Inner', at: 2,
              parent: 'outer' },
            { url: `${base}/a`, title: 'Alpha', at: 3,
              parent: 'inner' },
            { url: `${base}/b`, title: 'Beta', at: 4,
              parent: 'outer' },
          ]));
        }, fixtureBase);
        const frame = await openInternal(page, 'yoroxy://bookmarks');
        await frame.waitForSelector('#bookmark-list .saved-row');
        // Into Inner: expand Outer in the tree, then open it.
        await frame.evaluate(() => {
          const rows = [...document.querySelectorAll(
            '.bookmark-tree-row')];
          const outer = rows.find((r) =>
            r.textContent.includes('Outer'));
          outer.querySelector('.bookmark-tree-toggle').click();
        });
        await frame.waitForFunction(() =>
          [...document.querySelectorAll('.bookmark-tree-name')]
            .some((b) => b.textContent.includes('Inner')),
        null, { polling: 100 });
        await frame.evaluate(() => {
          [...document.querySelectorAll('.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Inner')).click();
        });
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-breadcrumb')
            .textContent.includes('Outer / Inner'),
        null, { polling: 100 });
        // Editing Alpha's address lands focus back on Alpha's
        // row, under its new address.
        await frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Alpha'));
          [...row.querySelectorAll('button')]
            .find((btn) => btn.textContent === 'Edit').click();
        });
        await frame.fill('#bookmark-edit-url',
          `${fixtureBase}/a2`);
        await frame.click('.saved-edit-form button[type="submit"]');
        await frame.waitForFunction(() =>
          document.activeElement.getAttribute('aria-label') ===
            'Edit bookmark Alpha', null, { polling: 100 });
        // Inner deleted elsewhere: the manager lands on
        // Outer, its parent, not on the bar.
        await page.evaluate(() => {
          window.Yoroxy.settings.deleteBookmarkFolder('inner');
        });
        await frame.waitForFunction(() => {
          const crumb = document.querySelector(
            '#bookmark-breadcrumb').textContent;
          return crumb.includes('Bookmarks bar / Outer') &&
            !crumb.includes('Inner') &&
            document.querySelector('#bookmark-list')
              .textContent.includes('Beta');
        }, null, { polling: 100 });
        // A drop whose dragged row went while the drag was
        // in hand moves nothing and says so.
        await frame.evaluate(() => {
          const beta = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Beta'));
          const dt = new DataTransfer();
          beta.dispatchEvent(new DragEvent('dragstart',
            { bubbles: true, dataTransfer: dt }));
          window.__dropRow = beta;
          window.__dropDt = dt;
        });
        await page.evaluate((base) => {
          window.Yoroxy.settings.removeBookmark(`${base}/b`);
        }, fixtureBase);
        await frame.waitForFunction(() =>
          !document.querySelector('#bookmark-list')
            .textContent.includes('Beta'), null, { polling: 100 });
        await frame.evaluate(() => {
          window.__dropRow.dispatchEvent(new DragEvent('drop',
            { bubbles: true, dataTransfer: window.__dropDt }));
        });
        await frame.waitForFunction(() =>
          document.getElementById('bookmarks-status')
            .textContent.includes('nothing was moved'),
        null, { polling: 100 });
      });
    });
  });

  it('PAGES-T23: a folder Open all asks first, as Open all in new tabs does', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T23', page, async () => {
        await page.evaluate((base) => {
          const S = window.Yoroxy.settings;
          S.createBookmarkFolder('Docs', null, 'docs');
          S.addBookmark(`${base}/a`, 'Alpha', 'docs');
          S.addBookmark(`${base}/b`, 'Beta', 'docs');
          S.addBookmark(`${base}/c`, 'Gamma', null);
        }, fixtureBase);
        const frame = await openInternal(page, 'yoroxy://bookmarks');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Docs'), null, { polling: 100 });
        assert.equal(await frame.textContent('#bookmark-clear'),
          'Delete all bookmarks and folders (4)',
          'the delete-all button names the folders it deletes');

        const before = (await tabsInfo(page)).length;
        const openAll = () => frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Docs'));
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Open all').click();
        });
        await openAll();
        await frame.waitForSelector('#confirm-dialog[open]');
        assert.match(await frame.textContent('#confirm-text'),
          /Open 2 bookmarks in "Docs" in new tabs\?/);
        await frame.click('#confirm-dialog button[value="cancel"]');
        await frame.waitForFunction(() =>
          !document.querySelector('#confirm-dialog[open]'),
        null, { polling: 100 });
        assert.equal((await tabsInfo(page)).length, before,
          'cancelling opens nothing');

        await openAll();
        await frame.waitForSelector('#confirm-dialog[open]');
        await frame.click('#confirm-dialog button[value="confirm"]');
        await pollUntil(
          async () => (await tabsInfo(page)).length,
          (count) => count === before + 2,
          { timeoutMs: 15000, message: 'confirming opens the folder' },
        );

        // The bookmarks bar's folder asks first too: a
        // middle-click opens nothing until the toast's
        // Open all is pressed.
        const barBefore = (await tabsInfo(page)).length;
        await page.locator('#bookmark-items .bookmark-item',
          { hasText: 'Docs' }).click({ button: 'middle' });
        await page.waitForSelector('#toasts .toast-action');
        assert.match(await page.textContent('#toasts'),
          /Open 2 bookmarks in "Docs" in new tabs\?/);
        assert.equal((await tabsInfo(page)).length, barBefore,
          'the bar middle-click alone opens nothing');
        await page.click('#toasts .toast-action');
        await pollUntil(
          async () => (await tabsInfo(page)).length,
          (count) => count === barBefore + 2,
          { timeoutMs: 15000,
            message: 'confirming the toast opens the folder' },
        );
      });
    });
  });

  it('PAGES-T24: a typed manager draft stands over another editor, Enter opens a row, and Open all does not open a gone folder\'s parent', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T24', page, async () => {
        await page.evaluate((base) => {
          const S = window.Yoroxy.settings;
          S.createBookmarkFolder('Docs', null, 'docs');
          S.addBookmark(`${base}/a`, 'Alpha', 'docs');
          S.addBookmark(`${base}/b`, 'Beta', 'docs');
          S.addBookmark(`${base}/c`, 'Gamma', null);
        }, fixtureBase);
        let frame = await openInternal(page, 'yoroxy://bookmarks');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Docs'), null, { polling: 100 });
        // Open the Docs folder in the manager.
        await frame.evaluate(() => {
          [...document.querySelectorAll('#bookmark-tree button')]
            .find((b) => b.textContent === 'Docs').click();
        });
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Alpha'), null, { polling: 100 });

        // Edit Alpha, type a draft, then try to edit Beta:
        // the draft stands and the refusal is named.
        await frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Alpha'));
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Edit').click();
        });
        await frame.fill('#bookmark-edit-title', 'Draft Alpha');
        await frame.evaluate(() => {
          const row = [...document.querySelectorAll(
            '#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Beta'));
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Edit').click();
        });
        assert.equal(await frame.inputValue('#bookmark-edit-title'),
          'Draft Alpha', 'the typed draft stands');
        assert.match(await frame.textContent('#bookmarks-status'),
          /its draft stands/);
        await frame.click('#bookmark-edit-cancel');

        // Enter on the focused Alpha row opens it.
        await frame.evaluate(() => {
          [...document.querySelectorAll('#bookmark-list .saved-row')]
            .find((r) => r.textContent.includes('Alpha')).focus();
        });
        await page.keyboard.press('Enter');
        await pollUntil(
          async () => (await tabsInfo(page))
            .find((t) => t.active)?.url || '',
          (url) => url.endsWith('/a'),
          { timeoutMs: 15000, message: 'Enter opens the row' },
        );

        // Back in the manager, ask Open all for Docs, delete
        // Docs while the confirmation stands, and confirm:
        // the parent folder's bookmarks do not open instead.
        frame = await openInternal(page, 'yoroxy://bookmarks');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Docs'), null, { polling: 100 });
        await frame.evaluate(() => {
          [...document.querySelectorAll('#bookmark-tree button')]
            .find((b) => b.textContent === 'Docs').click();
        });
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Alpha'), null, { polling: 100 });
        const before = (await tabsInfo(page)).length;
        await frame.click('#bookmark-restore-all');
        await frame.waitForSelector('#confirm-dialog[open]');
        await page.evaluate(() => {
          window.Yoroxy.settings.deleteBookmarkFolder('docs');
        });
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          document.getElementById('bookmarks-status')
            .textContent.includes('no longer saved'),
        null, { polling: 100 });
        assert.equal((await tabsInfo(page)).length, before,
          'confirming opens nothing for the gone folder');
      });
    });
  });


  it('PAGES-T25: untouched and partial manager saves do not undo changes made elsewhere, Delete all keeps a new draft, and an existing address names where it stands', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T25', page, async () => {
        await page.evaluate((base) => {
          const S = window.Yoroxy.settings;
          S.createBookmarkFolder('Docs', null, 'docs');
          S.createBookmarkFolder('Other', null, 'other');
          S.addBookmark(`${base}/a`, 'Alpha', 'docs');
        }, fixtureBase);
        const frame = await openInternal(page, 'yoroxy://bookmarks');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Docs'), null, { polling: 100 });
        const editAlpha = async () => {
          await frame.evaluate(() => {
            const row = [...document.querySelectorAll(
              '#bookmark-list .saved-row')]
              .find((r) => r.textContent.includes('Alpha') ||
                r.textContent.includes('External') ||
                r.textContent.includes('Typed'));
            [...row.querySelectorAll('button')]
              .find((b) => b.textContent === 'Edit').click();
          });
          await frame.waitForSelector('#bookmark-edit-title');
        };
        const alpha = () => page.evaluate((base) =>
          window.Yoroxy.settings.getBookmarks(
            window.Yoroxy.settings.load())
            .find((n) => !n.folder && n.url === `${base}/a`),
          fixtureBase);

        // Untouched save: renamed and moved elsewhere while
        // the editor stood; saving writes nothing back.
        await frame.evaluate(() => {
          [...document.querySelectorAll('#bookmark-tree button')]
            .find((b) => b.textContent === 'Docs').click();
        });
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('Alpha'), null, { polling: 100 });
        await editAlpha();
        await page.evaluate((base) => {
          window.Yoroxy.settings.updateBookmark(`${base}/a`, {
            title: 'External', url: `${base}/a`, parent: 'other',
          });
        }, fixtureBase);
        await frame.click('#bookmark-edit-save');
        await frame.waitForFunction(() =>
          !document.querySelector('#bookmark-edit-title'),
        null, { polling: 100 });
        assert.equal((await alpha()).title, 'External',
          'an untouched save does not rename it back');
        assert.equal((await alpha()).parent, 'other',
          'an untouched save does not move it back');

        // Partial save: only the name is typed; a move made
        // elsewhere meanwhile stands.
        await frame.evaluate(() => {
          [...document.querySelectorAll('#bookmark-tree button')]
            .find((b) => b.textContent === 'Other').click();
        });
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-list')
            .textContent.includes('External'), null,
          { polling: 100 });
        await editAlpha();
        await frame.fill('#bookmark-edit-title', 'Typed');
        await page.evaluate((base) => {
          window.Yoroxy.settings.updateBookmark(`${base}/a`, {
            title: 'External', url: `${base}/a`, parent: 'docs',
          });
        }, fixtureBase);
        await frame.click('#bookmark-edit-save');
        await frame.waitForFunction(() =>
          !document.querySelector('#bookmark-edit-title'),
        null, { polling: 100 });
        assert.equal((await alpha()).title, 'Typed',
          'the typed name lands');
        assert.equal((await alpha()).parent, 'docs',
          'the unchanged filing does not move it back');

        // Adding the standing address from another folder
        // names where it stands and that nothing changed.
        await frame.click('#bookmark-add');
        await frame.fill('#bookmark-edit-title', 'Copy');
        await frame.fill('#bookmark-edit-url', `${fixtureBase}/a`);
        await frame.selectOption('#bookmark-edit-folder', 'other');
        await frame.click('#bookmark-edit-save');
        await frame.waitForFunction(() =>
          document.getElementById('bookmarks-status')
            .textContent.includes('already bookmarked'),
        null, { polling: 100 });
        assert.match(await frame.textContent('#bookmarks-status'),
          /already bookmarked in "Docs", so nothing was changed/);
        assert.equal((await alpha()).parent, 'docs');

        // Delete all: a new entry's typed draft is not part
        // of what was deleted and stands afterwards.
        await frame.click('#bookmark-add');
        await frame.fill('#bookmark-edit-title', 'Draft new');
        await frame.fill('#bookmark-edit-url',
          `${fixtureBase}/draft`);
        await frame.click('#bookmark-clear');
        await frame.waitForSelector('#confirm-dialog[open]');
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          document.querySelector('#bookmark-edit-title') &&
          document.querySelector('#bookmark-edit-title').value ===
            'Draft new',
        null, { polling: 100 });
        assert.equal(await frame.inputValue('#bookmark-edit-url'),
          `${fixtureBase}/draft`, 'the new draft stands');
        // Its chosen folder was deleted with the rest: the
        // editor names that and saves once the bar is chosen.
        assert.match(await frame.evaluate(() =>
          document.getElementById('bookmark-edit-folder')
            .selectedOptions[0].textContent),
          /no longer saved/);
        await frame.selectOption('#bookmark-edit-folder', '');
        await frame.click('#bookmark-edit-save');
        await frame.waitForFunction(() =>
          document.getElementById('bookmarks-status')
            .textContent.includes('Bookmark added'),
        null, { polling: 100 });
      });
    });
  });

});
