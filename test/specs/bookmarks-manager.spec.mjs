/*
 * The bookmarks manager: folder tree, search, add, sort,
 * folder delete, external changes under an open editor,
 * and Delete all keeping a new draft. Split from
 * internal-pages.spec.mjs so each file's suite stays
 * inside the per-suite timeout on the Firefox CI leg,
 * where every shell test takes about ten seconds.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import {
  openInternal,
  tabsInfo,
  withShellTest,
} from '../support/shell.mjs';

describe('bookmarks manager', () => {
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
        // Printing keeps the folder names: the tree name is
        // the content, not a control around it, while the
        // toolbar controls do not print.
        await page.emulateMedia({ media: 'print' });
        assert.notEqual(await frame.evaluate(() =>
          getComputedStyle([...document.querySelectorAll(
            'button.bookmark-tree-name')]
            .find((b) => b.textContent.includes('Dev'))).display),
        'none', 'a folder name in the tree prints');
        assert.equal(await frame.evaluate(() =>
          getComputedStyle(document.getElementById(
            'bookmark-sort')).display), 'none',
        'the sort control does not print');
        await page.emulateMedia({ media: null });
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
          document.querySelector('#bookmark-edit-title')?.value ===
            'Draft new' &&
          document.getElementById('bookmark-edit-folder')
            .selectedOptions[0].textContent
            .includes('no longer saved'),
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
