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
});
