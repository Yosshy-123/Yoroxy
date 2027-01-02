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
        await loadFixturePath(page, fixtureBase, '/p3');
        // Step back to Page 2, then open History in its own
        // tab: the web tab stands mid-stack, with Page 3
        // ahead of it and Target Home behind it.
        await page.click('#back-btn');
        await page.waitForFunction(
          (want) => window.Yoroxy.shell.tabs.getActive().url === want &&
            window.Yoroxy.shell.tabs.getActive().loadState !== 'loading',
          `${fixtureBase}/p2`, { timeout: 15000, polling: 100 },
        );
        await page.click('#new-tab-btn');
        const frame = await openInternal(page, 'yoroxy://history');
        await frame.waitForFunction(() =>
          document.querySelectorAll('#history-list .saved-row').length >= 3,
          null, { timeout: 15000, polling: 100 });
        const text = await frame.textContent('#history-list');
        assert.match(text, /Target Home/);
        assert.match(text, /Page 2/);
        // The list reads as the open tabs' history: the
        // section names it, each tab heads its group, and
        // the page a tab stands on is marked, not renamed.
        assert.equal(await frame.textContent('#history-title'),
          'Open tabs');
        assert.match(text, /Active tab/);
        assert.match(text, /Current page/);
        assert.doesNotMatch(text, /\(current page\)/);
        assert.doesNotMatch(text, /\(active tab\)/);
        // Entries below the current page stand under "Back",
        // the direction that returns to them, and a web entry
        // names its site instead of its whole address.
        assert.match(text, /Back/);
        assert.doesNotMatch(text, /\/p2/);
        // The site name keeps its port: entries on one host
        // at different ports are different sites.
        assert.match(text, /127\.0\.0\.1:\d+/);
        // The directions stand in order - Forward heading,
        // Page 3, the current Page 2, Back heading, Target
        // Home - as headings over lists, so the direction
        // and the order are stated to assistive technology,
        // not only drawn.
        const order = await frame.evaluate(() =>
          [...document.querySelectorAll(
            '#history-list .history-direction, ' +
            '#history-list .saved-title')]
            .map((n) => n.textContent.trim()));
        const at = (label) => order.findIndex(
          (t) => t === label || t.startsWith(`${label},`));
        assert.ok(at('Forward') !== -1 && at('Forward') < at('Page 3'),
          `Forward heads Page 3: ${JSON.stringify(order)}`);
        assert.ok(at('Page 3') < at('Page 2') &&
          at('Page 2') < at('Back') && at('Back') < at('Target Home'),
          `Page 3, current Page 2, Back, Target Home in order: ${
            JSON.stringify(order)}`);
        assert.equal(await frame.evaluate(() =>
          [...document.querySelectorAll(
            '#history-list .history-direction')]
            .every((n) => n.tagName === 'H4' &&
              !n.hasAttribute('aria-hidden'))), true,
        'the direction headings are headings, not hidden text');
        assert.equal(await frame.evaluate(() =>
          [...document.querySelectorAll(
            '#history-list .history-entry-list > li.saved-row')]
            .length >= 2), true,
        'the entries stand as list items');
        // Printing keeps the entry names: a title button is
        // the content, not a control around it.
        await page.emulateMedia({ media: 'print' });
        assert.notEqual(await frame.evaluate(() =>
          getComputedStyle(document.querySelector(
            '#history-list button.saved-title')).display), 'none',
        'a history entry title prints');
        assert.equal(await frame.evaluate(() =>
          getComputedStyle(document.getElementById(
            'history-search-clear')).display), 'none',
        'the search control does not print');
        await page.emulateMedia({ media: null });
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
        // A real click on the title brings the web tab itself
        // forward at that entry: the same tab, now active at
        // the fixture home, and no tab added - a new tab
        // opening the address, or another tab standing on it,
        // does not pass for the entry being opened.
        const beforeClick = await tabsInfo(page);
        const webTab = beforeClick.find(
          (t) => t.url === `${fixtureBase}/p2`);
        assert.ok(webTab, 'the web tab stands on Page 2');
        await frame.locator('#history-list button.saved-title',
          { hasText: 'Target Home' }).click();
        await pollUntil(
          async () => tabsInfo(page),
          (tabs) => tabs.length === beforeClick.length &&
            tabs.some((t) => t.id === webTab.id && t.active &&
              t.url === `${fixtureBase}/`),
          { timeoutMs: 15000, pollMs: 250,
            message: 'clicking the history title steps its own ' +
              'tab to the entry and brings it forward' },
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

  it('PAGES-T11c: history search fetches through the throttle, re-filters in hand at once, and states counts only for the answered search', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T11c', page, async () => {
        // History search: typing fetches through the
        // one-second throttle, the entries in hand
        // re-filter at once, and until the shell answers
        // the standing text the list states no count and
        // no no-match verdict. A capped answer says how
        // many stand here and how many were left out.
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#new-tab-btn');
        const frame = await openInternal(page, 'yoroxy://history');
        await frame.waitForFunction(() =>
          document.querySelector('#history-list')?.textContent
            .includes('Target Home'),
          null, { timeout: 15000, polling: 100 });
        const webTab = (await tabsInfo(page)).find(
          (t) => t.url === `${fixtureBase}/`);
        assert.ok(webTab, 'the web tab stands on the fixture home');

        // The page's historyList requests are held here
        // instead of reaching the shell, so the fetch count
        // and the answers are this test's: a capped answer
        // (three earlier matches left out) stands in for the
        // shell's, which no short fixture history reaches.
        await frame.evaluate(() => {
          const parent = window.parent;
          const post = parent.postMessage.bind(parent);
          window.__historyRequests = [];
          parent.postMessage = (message, origin) => {
            if (message && message.type === 'yoroxy:historyList') {
              window.__historyRequests.push(
                { id: message.id, query: message.query });
              return;
            }
            return post(message, origin);
          };
        });
        const requests = () => frame.evaluate(
          () => window.__historyRequests);
        const historyTabId = await page.evaluate(
          () => window.Yoroxy.shell.tabs.getActive().id);
        const answer = async (request, dataOverride) => {
          await page.evaluate(({ tabId, historyTabId, id, dataOverride }) => {
            const data = dataOverride !== undefined ? dataOverride : [{
              id: tabId, title: 'Fixture tab',
              url: 'https://fixture.example/', active: false,
              omittedBefore: 3, omittedAfter: 0,
              entries: [
                { index: 0, url: 'https://alpha.example/',
                  title: 'Alpha page', current: false,
                  truncated: false },
                { index: 1, url: 'https://beta.example/',
                  title: 'Beta page', current: true,
                  truncated: false },
              ],
            }];
            document.querySelector(
              `iframe[data-tab-id="${historyTabId}"]`)
              .contentWindow.postMessage(
                { type: 'yoroxy:response', id, data },
                window.location.origin);
          }, { tabId: webTab.id, historyTabId, id: request.id,
            dataOverride });
        };
        const typeSearch = (values) => frame.evaluate((texts) => {
          const input = document.getElementById('history-search');
          for (const text of texts) {
            input.value = text;
            input.dispatchEvent(new Event('input',
              { bubbles: true }));
          }
        }, values);

        // The burst starts past the throttle second, so
        // its first keystroke fetches at once and the rest
        // is owed: one fetch for the burst, then one
        // carrying the latest text, never one per
        // keystroke. A re-read fetch may land while
        // waiting; the throttle window is time and no page
        // state signals its expiry, so the wait is
        // time-based, until a whole throttle second passes
        // with no fetch at all.
        for (let attempt = 0; attempt < 10; attempt++) {
          await frame.evaluate(
            () => { window.__historyRequests = []; });
          await new Promise((resolve) => setTimeout(resolve, 1200));
          if ((await requests()).length === 0) break;
          assert.ok(attempt < 9,
            'the history fetches settle before the burst');
        }
        await typeSearch(['a', 'al', 'alpha']);
        assert.deepEqual((await requests()).map((r) => r.query),
          ['a'], 'a burst of keystrokes fetches once');
        await answer((await requests())[0]);
        await frame.waitForFunction(() =>
          document.querySelector('#history-list').textContent
            .includes('Alpha page'),
          null, { timeout: 15000, polling: 100 });
        // That answer was for 'a'; 'alpha' stands
        // unanswered, so no count from the 'a' search
        // stands beside the in-hand match.
        const pending = await frame.textContent('#history-list');
        assert.doesNotMatch(pending, /shown|not shown/,
          'no count stands for the unanswered search');
        assert.match(await frame.textContent('#history-status'),
          /Searching history/,
          'the pending search says it is searching');
        await pollUntil(requests,
          (list) => list.length === 2,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the owed fetch carries the latest text' });
        assert.equal((await requests())[1].query, 'alpha');
        await answer((await requests())[1]);
        await frame.waitForFunction(() =>
          document.querySelector('#history-list').textContent
            .includes('1 shown'),
          null, { timeout: 15000, polling: 100 });
        const capped = await frame.textContent('#history-list');
        assert.doesNotMatch(capped, /Beta page/);
        assert.match(capped,
          /3 earlier matching entries not shown/,
          'a capped list says how many were left out');

        // A new search re-filters the entries in hand at
        // once; the previous search's rows and counts do
        // not stand beside the saved lists answering it.
        await typeSearch(['beta']);
        const immediate = await frame.textContent('#history-list');
        assert.doesNotMatch(immediate, /Alpha page/,
          'the in-hand entries answer the new search at once');
        assert.match(immediate, /Beta page/,
          'the in-hand match stands before the fetch answers');
        assert.doesNotMatch(immediate, /shown|not shown/,
          'the previous search counts do not stand');
        await pollUntil(requests,
          (list) => list.length === 3,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the beta search fetches when owed' });
        await answer((await requests())[2]);
        await frame.waitForFunction(() =>
          document.querySelector('#history-list').textContent
            .includes('1 shown'),
          null, { timeout: 15000, polling: 100 });

        // A search with no match in hand states no verdict
        // until its fetch answers; the answered search
        // states it, with the omitted count beside it.
        await typeSearch(['zzz']);
        const unmatched = await frame.textContent('#history-list');
        assert.doesNotMatch(unmatched,
          /No history entry matches|shown|not shown/,
          'no verdict or count for the unanswered search');
        assert.match(await frame.textContent('#history-status'),
          /Searching history/);
        await pollUntil(requests,
          (list) => list.length === 4,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the zzz search fetches when owed' });
        await answer((await requests())[3]);
        await frame.waitForFunction(() =>
          document.querySelector('#history-list').textContent
            .includes('No history entry matches "zzz".'),
          null, { timeout: 15000, polling: 100 });

        // Clearing the search is pending the same way.
        await typeSearch(['']);
        const cleared = await frame.textContent('#history-list');
        assert.match(cleared, /Alpha page/);
        assert.doesNotMatch(cleared,
          /shown|not shown|No history entries/,
          'no count or verdict for the unanswered clear');
        await pollUntil(requests,
          (list) => list.length === 5,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the cleared search fetches when owed' });
        await answer((await requests())[4]);
        await frame.waitForFunction(() =>
          document.querySelector('#history-list').textContent
            .includes('2 shown'),
          null, { timeout: 15000, polling: 100 });

        // A failed answer is not recorded as answered: its
        // terminal status stands, the previous tabs do not
        // return when the search text changes, and the owed
        // fetch still carries the new text.
        await typeSearch(['gamma']);
        await pollUntil(requests,
          (list) => list.length === 6,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the gamma search fetches when owed' });
        await answer((await requests())[5], null);
        await frame.waitForFunction(() =>
          document.querySelector('#history-status').textContent
            .includes('could not be read'),
          null, { timeout: 15000, polling: 100 });
        await typeSearch(['delta']);
        assert.doesNotMatch(await frame.textContent('#history-list'),
          /Alpha page|Beta page/,
          'a failed answer does not resurrect the previous tabs');
        assert.match(await frame.textContent('#history-status'),
          /could not be read/,
          'the failed terminal status stands on re-render');

        // An empty answer is answered, unlike the failed one:
        // it states no open tabs, and a new search is pending
        // against it, not answered by that verdict.
        await pollUntil(requests,
          (list) => list.length === 7,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the delta search fetches when owed' });
        assert.equal((await requests())[6].query, 'delta');
        await answer((await requests())[6], []);
        await frame.waitForFunction(() =>
          document.querySelector('#history-status').textContent
            .includes('No open tabs.'),
          null, { timeout: 15000, polling: 100 });
        await typeSearch(['alpha']);
        assert.match(await frame.textContent('#history-status'),
          /Searching history/);
        await pollUntil(requests,
          (list) => list.length === 8,
          { timeoutMs: 15000, pollMs: 100,
            message: 'the search after the empty answer fetches' });
        assert.equal((await requests())[7].query, 'alpha');
        await answer((await requests())[7]);
        await frame.waitForFunction(() => {
          const text =
            document.querySelector('#history-list').textContent;
          return text.includes('Alpha page') &&
            text.includes('1 shown');
        }, null, { timeout: 15000, polling: 100 });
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
