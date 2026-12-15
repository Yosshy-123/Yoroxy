/*
 * The split internal pages: history, bookmarks, downloads,
 * settings sub-pages, and version open by address, menu,
 * shortcut, and mutual navigation; unknown yoroxy:// paths
 * error without searching; bookmark editing and open-all;
 * download recording under its opt-in.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { covers } from '../support/traceability.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

async function openInternal(page, address) {
  await typeAddress(page, address);
  await waitForActiveTab(page, (t) => t.kind === 'internal' && !t.loading);
  return activeFrame(page);
}

describe('internal pages', () => {
  it('PAGES-T6: each internal page opens by address and links to the others', async () => {
    covers('PAGES-T6', ['FR-INTERNAL-PAGES']);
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
          for (let attempt = 0; attempt < 60; attempt++) {
            frame = await activeFrame(page);
            const text = await frame.evaluate(() =>
              document.querySelector('h1')?.textContent).catch(() => null);
            if (text === heading) break;
            if (attempt === 59) assert.equal(text, heading, address);
            await page.waitForTimeout(250);
          }
          const nav = await frame.evaluate(() =>
            [...document.querySelectorAll('[data-internal-nav] a')]
              .map((a) => a.textContent));
          assert.deepEqual(nav,
            ['History', 'Bookmarks', 'Downloads', 'Settings', 'Version']);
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
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'history',
        );
        assert.equal((await tabsInfo(page)).length, before);
      });
    });
  });

  it('PAGES-T7: settings sub-pages open at their section; unknown paths error', async () => {
    covers('PAGES-T7', ['FR-INTERNAL-PAGES', 'FR-URL-UNKNOWN-INTERNAL']);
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
            .getBoundingClientRect().top < window.innerHeight);
        assert.match(await frame.textContent('#shortcuts'), /Alt\+J/);

        for (const bad of ['yoroxy://settings/nope', 'yoroxy://bookmark',
          'yoroxy://history/extra']) {
          frame = await openInternal(page, bad);
          await frame.waitForSelector('#destination-box:not([hidden])');
          assert.match(await frame.textContent('#code'), /Page not found/);
          assert.match(await frame.textContent('#destination'),
            new RegExp(bad.replace(/[/]/g, '\\/')));
        }
      });
    });
  });

  it('PAGES-T8: Alt+J and the main menu open Downloads; Alt+H and Alt+B open theirs', async () => {
    covers('PAGES-T8', ['FR-INTERNAL-PAGES', 'FR-BROWSER-CHROME']);
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('PAGES-T8', page, async () => {
        await page.keyboard.press('Alt+j');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'downloads',
        );
        await page.keyboard.press('Alt+h');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'history',
        );
        await page.keyboard.press('Alt+b');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'bookmarks',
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
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'downloads',
        );
      });
    });
  });

  it('PAGES-T9: bookmarks edit in place, refuse duplicates, and open all in new tabs', async () => {
    covers('PAGES-T9', ['FR-INTERNAL-PAGES', 'FR-SAVED-PAGES']);
    await withShellTest(
      { injected: true, settingsOverrides: { features: { bookmarks: true } } },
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
            document.querySelectorAll('#bookmark-list .saved-row').length === 1);
          await frame.click('#bookmark-search-clear');
          await frame.waitForFunction(() =>
            document.querySelectorAll('#bookmark-list .saved-row').length === 2);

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
              .textContent === 'Renamed');

          // Editing onto an existing address is refused in place.
          await frame.evaluate(() => {
            const row = document.querySelector('#bookmark-list .saved-row');
            [...row.querySelectorAll('button')]
              .find((b) => b.textContent === 'Edit').click();
          });
          await frame.fill('#bookmark-edit-url', `${fixtureBase}/b`);
          await frame.click('.saved-edit-form button[type="submit"]');
          await frame.waitForSelector('#bookmark-edit-error:not([hidden])');
          await frame.evaluate(() => {
            [...document.querySelectorAll('.saved-edit-form button')]
              .find((b) => b.textContent === 'Cancel').click();
          });

          const before = (await tabsInfo(page)).length;
          await frame.click('#bookmark-restore-all');
          await frame.waitForSelector('#confirm-dialog[open]');
          await frame.click('#confirm-dialog button[value="confirm"]');
          await waitForTabCount(page, before + 2);
        });
      },
    );
  });

  it('PAGES-T10: downloads record only while the list is on, blob without an address', async () => {
    covers('PAGES-T10', ['FR-INTERNAL-PAGES', 'FR-SAVED-PAGES']);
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
        await frame.click('#blob-download');
        await page.waitForTimeout(500);
        assert.equal(
          await page.evaluate(() => localStorage.getItem('yoroxy:downloads')),
          null,
          'nothing recorded while the download list is off',
        );

        const downloads = await openInternal(page, 'yoroxy://downloads');
        await downloads.waitForFunction(() =>
          /download list is off/i.test(
            document.getElementById('download-list').textContent));
        await downloads.evaluate(() => {
          [...document.querySelectorAll('#download-list button')]
            .find((b) => b.textContent.startsWith('Turn on')).click();
        });
        await downloads.waitForFunction(() =>
          /No downloads yet/.test(
            document.getElementById('download-list').textContent));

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
        await frame.click('#blob-download');
        await frame.click('#dl');
        await page.waitForFunction(() => {
          const raw = localStorage.getItem('yoroxy:downloads');
          return raw && JSON.parse(raw).length === 2;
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
          document.querySelectorAll('#download-list .saved-row').length === 2);
        assert.match(await list.textContent('#download-list'),
          /no address to fetch again/);
        // Remove one, undo brings it back.
        await list.evaluate(() => {
          const row = document.querySelector('#download-list .saved-row');
          [...row.querySelectorAll('button')]
            .find((b) => b.textContent === 'Remove').click();
        });
        await list.waitForFunction(() =>
          document.querySelectorAll('#download-list .saved-row').length === 1);
        await list.click('#undo-btn');
        await list.waitForFunction(() =>
          document.querySelectorAll('#download-list .saved-row').length === 2);
      });
    });
  });

  it('PAGES-T11: history entries keep their titles; legacy settings hashes land on their pages', async () => {
    covers('PAGES-T11', ['FR-INTERNAL-PAGES', 'TAB-HISTORY']);
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('PAGES-T11', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await loadFixturePath(page, fixtureBase, '/p2');
        const frame = await openInternal(page, 'yoroxy://history');
        await frame.waitForFunction(() =>
          document.querySelectorAll('#history-list .saved-row').length >= 2,
          null, { timeout: 15000 });
        const text = await frame.textContent('#history-list');
        assert.match(text, /Target Home/);
        assert.match(text, /Page 2/);

        await typeAddress(page, 'yoroxy://settings#bookmarks');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'bookmarks',
          null, { timeout: 15000, polling: 100 },
        );
        await typeAddress(page, 'yoroxy://settings#about');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'version',
          null, { timeout: 15000, polling: 100 },
        );
      });
    });
  });
});
