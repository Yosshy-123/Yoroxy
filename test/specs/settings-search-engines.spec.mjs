/*
 * Settings > Search: default engine selection, custom engine CRUD and its
 * validation rules (including the exact-boundary cases and Unicode input),
 * persistence, and Reset to defaults.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  openSettings,
  openShell,
  activeFrame,
  typeAddress,
  waitForActiveTab,
  watchNextWebNavigation,
  readStoredSettings,
  withShellTest,
} from '../support/shell.mjs';

async function addEngine(frame, name, template) {
  await frame.fill('#add-name', name);
  await frame.fill('#add-url', template);
  await frame.click('#add-form button[type=submit]');
}

/*
 * Like addEngine, but sets the name directly, past the input's maxlength
 * (fill() would truncate it there). Used to show the schema itself rejects
 * an over-long name that arrives by some other route (paste handlers, scripts).
 */
async function addEngineIgnoringMaxlength(frame, name, template) {
  await frame.evaluate((value) => { document.getElementById('add-name').value = value; }, name);
  await frame.fill('#add-url', template);
  await frame.click('#add-form button[type=submit]');
}

async function fieldErrors(frame) {
  return {
    name: await frame.textContent('#add-name-error'),
    url: await frame.textContent('#add-url-error'),
    general: await frame.textContent('#add-general-error'),
  };
}

describe('settings: search engines', () => {
  it('T-13: choosing Google as default is reflected in the next search', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('T-13', page, async () => {
        const frame = await openSettings(page);
        await frame.click('#engine-list .engine[data-id="google"] input');
        await page.click('.tab:nth-child(1)');
        // The generated search URL, recorded as the navigation
        // starts: whether Google answers, redirects, or cannot be
        // reached does not change what the chosen engine generated
        // (watchNextWebNavigation).
        const startedUrl = await watchNextWebNavigation(page);
        await typeAddress(page, 'some words');
        assert.equal(await startedUrl(),
          'https://www.google.com/search?q=some%20words');
      });
    });
  });

  it('T-14: adding a custom engine, selecting it as default, and using it to search', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-14', page, async () => {
        const frame = await openSettings(page);
        await addEngine(frame, 'Local', fixtureBase + '/search?q=%s');
        const rows = await frame.$$eval('#engine-list .engine', (els) => els.map((e) => e.getAttribute('data-id')));
        assert.equal(rows.length, 7);
        assert.ok(rows[6].startsWith('custom-'));

        // Escape cancels the edit form, as on the Bookmarks
        // page, returning focus to the Edit button and
        // keeping the saved name.
        await frame.click('#engine-list .engine:nth-child(7) [data-focus-key^="edit:"]');
        await frame.fill('#edit-name', 'Renamed');
        await frame.press('#edit-name', 'Escape');
        await frame.waitForFunction(() =>
          !document.querySelector('.engine-edit'),
        null, { polling: 100 });
        assert.equal(await frame.evaluate(() =>
          document.activeElement.getAttribute('aria-label')),
        'Edit Local', 'Escape returns focus to the Edit button');
        assert.match(await frame.textContent(
          '#engine-list .engine:nth-child(7)'), /Local/);

        await frame.click('#engine-list .engine:nth-child(7) input');
        await page.click('.tab:nth-child(1)');
        await typeAddress(page, 'hello & bye');
        await waitForActiveTab(page, (t) => t.title.startsWith('Search'));
        const qFrame = await activeFrame(page);
        assert.equal(await qFrame.textContent('#q'), 'hello & bye');
      });
    });
  });

  it('SET-T5: Make it the default over unreadable settings asks first and claims nothing', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SET-T5', page, async () => {
        const frame = await openSettings(page);
        await addEngine(frame, 'Local', fixtureBase + '/search?q=%s');
        await frame.waitForSelector('#engine-notice .notice-action');
        // The saved settings become unreadable (another
        // window's corrupt write): making the engine the
        // default is a setting change over that value, so
        // it asks first, as every other change here does,
        // instead of claiming a default the store refused.
        await page.evaluate(() => {
          localStorage.setItem('yoroxy:settings', '{not json');
        });
        await frame.click('#engine-notice .notice-action');
        await frame.waitForSelector('#confirm-dialog[open]');
        assert.doesNotMatch(
          await frame.textContent('#engine-notice'),
          /is now the default/,
          'no success is claimed over the refusal');
        await frame.click('#confirm-dialog button[value="cancel"]');
        assert.equal(await page.evaluate(() =>
          localStorage.getItem('yoroxy:settings')), '{not json',
        'cancelling leaves the unreadable value standing');
        assert.doesNotMatch(
          await frame.textContent('#engine-notice'),
          /is now the default/,
          'and still claims no default');
      });
    });
  });

  it('T-15: validation errors for missing %s, non-http scheme, duplicate/empty/long names, and whitespace URLs', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-15', page, async () => {
        const frame = await openSettings(page);

        await addEngine(frame, 'X', 'https://x.com/search');
        assert.equal((await fieldErrors(frame)).url, 'URL must contain %s where the search terms go.');

        await addEngine(frame, 'X', 'ftp://x.com/%s');
        assert.equal((await fieldErrors(frame)).url, 'URL must start with http:// or https://.');

        await addEngine(frame, 'google', 'https://x.com/?q=%s');
        assert.equal((await fieldErrors(frame)).name, 'A search engine with this name already exists.');

        await addEngine(frame, '', 'https://x.com/?q=%s');
        assert.equal((await fieldErrors(frame)).name, 'Name is required.');

        await addEngineIgnoringMaxlength(frame, 'a'.repeat(41), 'https://x.com/?q=%s');
        assert.equal((await fieldErrors(frame)).name, 'Name must be 40 characters or fewer.');

        await addEngine(frame, 'Bad', 'https://x .com/?q=%s');
        assert.equal((await fieldErrors(frame)).url, 'URL is not valid.');
      });
    });
  });

  it('SET-T3: %s in the host part of a search URL is refused; in the path, query or fragment it is allowed', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('SET-T3', page, async () => {
        const verdicts = await page.evaluate(() => {
          const t = window.Yoroxy.settingsSchema.templateError;
          const cases = {
            'https://%s.example.com/': 'host',
            'https://x%s/': 'host',
            'https://x%s.example.com:8080/?q=1': 'host',
            'https://user:%s@x.example/': 'host',
            'https://%s': 'host',
            'https://x/?q=%s': null,
            'https://x/%s': null,
            'https://x/path?a=1#%s': null,
            'https://x.example:8080/?q=%s': null,
          };
          return Object.fromEntries(Object.keys(cases).map((url) => [url, t(url)]));
        });
        for (const [url, error] of Object.entries(verdicts)) {
          const expectHost = /^https:\/\/(%s|x%s|user:%s)/.test(url);
          if (expectHost) assert.match(error, /host name/, url);
          else assert.equal(error, null, url);
        }

        const frame = await openSettings(page);
        await addEngine(frame, 'Hostile', 'https://%s.example.com/');
        assert.match((await fieldErrors(frame)).url, /host name/);
        await addEngine(frame, 'Fine', 'https://x.example/?q=%s');
        assert.deepEqual(await fieldErrors(frame), { name: '', url: '', general: '' });
        assert.ok(await frame.$('#engine-list .engine:has-text("Fine")'));
      });
    });
  });

  it('SET-T4: the name limit is 40, and the input\'s maxlength says the same', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('SET-T4', page, async () => {
        const frame = await openSettings(page);
        assert.equal(await frame.getAttribute('#add-name', 'maxlength'), '40');
        // Typing stops at the limit (fill() would bypass it, so type for real).
        await frame.click('#add-name');
        await frame.locator('#add-name').pressSequentially('b'.repeat(41));
        assert.equal((await frame.inputValue('#add-name')).length, 40);

        await addEngine(frame, 'a'.repeat(40), 'https://x.com/?q=%s');
        assert.deepEqual(await fieldErrors(frame), { name: '', url: '', general: '' });
        assert.ok(await frame.$(`#engine-list .engine:has-text("${'a'.repeat(40)}")`), '40 characters is accepted');

        await addEngineIgnoringMaxlength(frame, 'c'.repeat(41), 'https://x.com/?q=%s');
        assert.equal((await fieldErrors(frame)).name, 'Name must be 40 characters or fewer.');
        assert.equal(await frame.$(`#engine-list .engine:has-text("${'c'.repeat(41)}")`), null, '41 characters is refused');
      });
    });
  });

  it('T-16: deleting the currently-default custom engine falls back to Startpage, with a notice', async () => {
    await withShellTest({ settingsOverrides: {
      search: { defaultEngineId: 'custom-aaaaaaaa', customEngines: [{ id: 'custom-aaaaaaaa', name: 'Temp', template: 'https://x.com/?q=%s' }] },
    } }, async (page) => {
      await withFailureArtifacts('T-16', page, async () => {
        const frame = await openSettings(page);
        await frame.click('#engine-list .engine:has-text("Temp") button:has-text("Delete")');
        assert.ok(await frame.isChecked('#engine-list .engine[data-id="startpage"] input'));
        assert.match(await frame.textContent('#engine-notice'), /reset to Startpage/);
      });
    });
  });

  it('T-17: settings persist to localStorage across a fresh shell load', async () => {
    // seed: false - deliberately no settings seeding. Seeding uses
    // context.addInitScript, which re-runs on every new document including
    // the second page's navigation below. This test instead starts from a
    // genuinely empty profile and lets the UI build up state, so that
    // opening a second page exercises real persistence rather than being
    // reset by our own test scaffolding.
    await withShellTest({ seed: false }, async (page, { context, appBase, fixtureBase }) => {
      await withFailureArtifacts('T-17', page, async () => {
        const frame = await openSettings(page);
        await addEngine(frame, 'Persisted', fixtureBase + '/search?q=%s');
        await frame.click('#engine-list .engine:has-text("Persisted") input');

        const { page: page2 } = await openShell(context, appBase);
        const stored = await readStoredSettings(page2);
        assert.equal(stored.search.customEngines.length, 1);
        assert.equal(stored.search.customEngines[0].name, 'Persisted');
        assert.equal(stored.search.defaultEngineId, stored.search.customEngines[0].id);
      });
    });
  });

  it('T-68: a name of exactly 40 characters is accepted (boundary opposite T-15)', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-68', page, async () => {
        const frame = await openSettings(page);
        await addEngine(frame, 'n'.repeat(40), 'https://x.com/?q=%s');
        assert.deepEqual(await fieldErrors(frame), { name: '', url: '', general: '' });
        const rows = await frame.$$eval('#engine-list .engine', (els) => els.length);
        assert.equal(rows, 7);
      });
    });
  });

  it('T-69: a corrupted/partly-invalid stored settings blob is sanitized, not fatal', async () => {
    await withShellTest({
      seed: false,
      beforeShell: async (context) => {
        await context.addInitScript(() => {
          // Deliberately malformed: unknown top-level key, wrong type for
          // tabLayout, one valid custom engine and one invalid (no %s).
          const raw = JSON.stringify({
            version: 1,
            tabLayout: 12345,
            unknownTopLevelField: 'should be ignored',
            search: {
              defaultEngineId: 'does-not-exist',
              customEngines: [
                { id: 'custom-goodgood', name: 'Good', template: 'https://good.com/?q=%s' },
                { id: 'custom-badbadba', name: 'Bad', template: 'https://bad.com/no-placeholder' },
              ],
            },
          });
          try { window.localStorage.setItem('yoroxy:settings', raw); } catch { /* sandboxed frames have no storage */ }
        });
      },
    }, async (page) => {
      await withFailureArtifacts('T-69', page, async () => {
        const frame = await openSettings(page);
        // Invalid tabLayout falls back to the default.
        assert.ok(await frame.isChecked('input[name="tab-layout"][value="horizontal"]'));
        // Invalid defaultEngineId falls back to startpage.
        assert.ok(await frame.isChecked('#engine-list .engine[data-id="startpage"] input'));
        // The well-formed custom engine survived...
        assert.ok(await frame.$('#engine-list .engine:has-text("Good")'));
        // ...and the malformed one was dropped rather than crashing the page.
        assert.equal(await frame.$('#engine-list .engine:has-text("Bad")'), null);
      });
    });
  });

  it('T-79: custom engine names with emoji / surrogate-pair characters round-trip correctly', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-79', page, async () => {
        const frame = await openSettings(page);
        const emojiName = '検索🔍😀';
        await addEngine(frame, emojiName, 'https://x.com/?q=%s');
        assert.deepEqual(await fieldErrors(frame), { name: '', url: '', general: '' });
        assert.ok(await frame.$(`#engine-list .engine:has-text("${emojiName}")`));

        const stored = await readStoredSettings(page);
        assert.equal(stored.search.customEngines[0].name, emojiName);

        await frame.click(`#engine-list .engine:has-text("${emojiName}") button:has-text("Delete")`);
        assert.equal(await frame.$(`#engine-list .engine:has-text("${emojiName}")`), null);
      });
    });
  });

  it('RESET-DEFAULTS: reset to defaults clears custom engines and restores horizontal layout', async () => {
    await withShellTest({ settingsOverrides: {
      tabLayout: 'vertical',
      search: { defaultEngineId: 'google', customEngines: [{ id: 'custom-cccccccc', name: 'C', template: 'https://c.com/?q=%s' }] },
    } }, async (page) => {
      await withFailureArtifacts('reset-defaults', page, async () => {
        const frame = await openSettings(page);
        await frame.click('#reset-btn');
        await frame.click('#confirm-dialog button[value=confirm]');
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-tab-layout') === 'horizontal',
          null,
          { timeout: 15000, polling: 100 }
        );
        const stored = await readStoredSettings(page);
        assert.equal(stored.tabLayout, 'horizontal');
        assert.equal(stored.search.defaultEngineId, 'startpage');
        assert.equal(stored.search.customEngines.length, 0);
      });
    });
  });

  it('SET-T6: a typed engine draft stands over another editor, untouched and partial saves keep standing values, and import and its undo close a stale editor', async () => {
    await withShellTest({
      injected: true,
      settingsOverrides: {
        search: {
          defaultEngineId: 'startpage',
          customEngines: [
            { id: 'custom-aaaaaaaa', name: 'Alpha', template: 'https://a.example/?q=%s' },
            { id: 'custom-bbbbbbbb', name: 'Beta', template: 'https://b.example/?q=%s' },
          ],
        },
      },
    }, async (page) => {
      await withFailureArtifacts('SET-T6', page, async () => {
        const frame = await openSettings(page);
        const storedAlpha = async () =>
          (await readStoredSettings(page)).search.customEngines
            .find((e) => e.id === 'custom-aaaaaaaa');

        // A typed draft is not thrown away by opening the
        // other engine's editor.
        await frame.click('[data-focus-key="edit:custom-aaaaaaaa"]');
        await frame.fill('#edit-name', 'Draft alpha');
        await frame.click('[data-focus-key="edit:custom-bbbbbbbb"]');
        assert.equal(await frame.inputValue('#edit-name'),
          'Draft alpha', 'the typed draft stands');
        assert.match(await frame.textContent('#engine-notice'),
          /its draft stands/);
        assert.equal(await frame.evaluate(() =>
          document.activeElement.id), 'edit-name',
          'focus returns to the standing draft');
        await frame.click('.engine-edit button[type="button"]');

        // An untouched save writes nothing back over a
        // change made elsewhere.
        await frame.click('[data-focus-key="edit:custom-aaaaaaaa"]');
        await page.evaluate(() => {
          window.Yoroxy.settings.updateEngine('custom-aaaaaaaa', {
            name: 'Alpha external',
            template: 'https://a2.example/?q=%s',
          });
        });
        await frame.click('.engine-edit button[type="submit"]');
        await frame.waitForFunction(() =>
          !document.querySelector('.engine-edit'),
        null, { polling: 100 });
        assert.equal((await storedAlpha()).name, 'Alpha external');
        assert.equal((await storedAlpha()).template,
          'https://a2.example/?q=%s');

        // A name-only save keeps the standing template.
        await frame.click('[data-focus-key="edit:custom-aaaaaaaa"]');
        await frame.fill('#edit-name', 'Typed alpha');
        await page.evaluate(() => {
          window.Yoroxy.settings.updateEngine('custom-aaaaaaaa', {
            name: 'Alpha external',
            template: 'https://a3.example/?q=%s',
          });
        });
        await frame.click('.engine-edit button[type="submit"]');
        await frame.waitForFunction(() =>
          !document.querySelector('.engine-edit'),
        null, { polling: 100 });
        assert.equal((await storedAlpha()).name, 'Typed alpha');
        assert.equal((await storedAlpha()).template,
          'https://a3.example/?q=%s',
          'the unchanged template does not revert');

        // Importing an engine under the edited id closes
        // the stale editor instead of leaving its draft
        // standing over the imported engine.
        await frame.click('[data-focus-key="edit:custom-aaaaaaaa"]');
        await frame.fill('#edit-name', 'Stale draft');
        const imported = JSON.stringify({
          format: 'yoroxy-export',
          version: 1,
          settings: {
            search: {
              defaultEngineId: 'startpage',
              customEngines: [{
                id: 'custom-aaaaaaaa', name: 'Imported',
                template: 'https://imp.example/?q=%s',
              }],
            },
            permissions: [],
          },
          bookmarks: [],
          closedTabs: [],
          session: null,
        });
        await frame.setInputFiles('#import-file', {
          name: 'good.json',
          mimeType: 'application/json',
          buffer: Buffer.from(imported),
        });
        await frame.waitForSelector('#confirm-dialog[open]');
        await frame.click('#confirm-dialog button[value="confirm"]');
        await frame.waitForFunction(() =>
          !document.querySelector('.engine-edit') &&
          document.querySelector('#engine-list')
            .textContent.includes('Imported'),
        null, { polling: 100 });
        assert.equal((await storedAlpha()).name, 'Imported');

        // Undoing the import likewise closes an editor
        // opened over the imported engine.
        await frame.click('[data-focus-key="edit:custom-aaaaaaaa"]');
        await frame.fill('#edit-name', 'Draft over imported');
        await frame.click('#undo-btn');
        await frame.waitForFunction(() =>
          !document.querySelector('.engine-edit'),
        null, { polling: 100 });
        assert.equal((await storedAlpha()).name, 'Typed alpha');
      });
    });
  });

  it('SET-T7: engine refusals clear on typing, a draft over a deleted engine is named, and focus survives a search hiding its section and a broken-list rebuild', async () => {
    await withShellTest({
      injected: true,
      settingsOverrides: {
        search: {
          defaultEngineId: 'startpage',
          customEngines: [
            { id: 'custom-aaaaaaaa', name: 'Alpha', template: 'https://a.example/?q=%s' },
            { id: 'custom-bbbbbbbb', name: 'Beta', template: 'https://b.example/?q=%s' },
          ],
        },
      },
    }, async (page) => {
      await withFailureArtifacts('SET-T7', page, async () => {
        const frame = await openSettings(page);

        // The add form's refusal and its aria-invalid come
        // down when the field is corrected, as in the
        // bookmark editors, instead of standing until the
        // next submit.
        await addEngine(frame, 'Alpha', 'https://c.example/?q=%s');
        assert.notEqual((await fieldErrors(frame)).name, '');
        assert.equal(await frame.getAttribute('#add-name',
          'aria-invalid'), 'true');
        await frame.fill('#add-name', 'Gamma');
        assert.equal((await fieldErrors(frame)).name, '',
          'typing clears the add refusal');
        assert.equal(await frame.getAttribute('#add-name',
          'aria-invalid'), null);

        // The edit form's refusal clears the same way.
        await frame.click('[data-focus-key="edit:custom-aaaaaaaa"]');
        await frame.fill('#edit-name', 'Beta');
        await frame.click('.engine-edit button[type="submit"]');
        assert.notEqual(await frame.textContent('#edit-name-error'),
          '');
        assert.equal(await frame.getAttribute('#edit-name',
          'aria-invalid'), 'true');
        await frame.fill('#edit-name', 'Alpha draft');
        assert.equal(await frame.textContent('#edit-name-error'),
          '', 'typing clears the edit refusal');
        assert.equal(await frame.getAttribute('#edit-name',
          'aria-invalid'), null);

        // The engine deleted elsewhere under a typed draft:
        // the editor closes and the discarded draft is named,
        // not silently dropped.
        await page.evaluate(() => {
          window.Yoroxy.settings.deleteEngine('custom-aaaaaaaa');
        });
        await frame.waitForFunction(() =>
          !document.querySelector('.engine-edit') &&
          document.getElementById('engine-notice').textContent
            .includes('edit draft was discarded'),
        null, { timeout: 15000, polling: 100 });
        assert.match(await frame.textContent('#engine-notice'),
          /"Alpha" is no longer saved/);
        assert.notEqual(await frame.evaluate(() =>
          document.activeElement.tagName), 'BODY',
        'focus lands in the list, not the page body');

        // A standing settings search matched the Search
        // section through Beta's name; Beta going hides the
        // section under the focus standing in it, and focus
        // lands on the search field, not the page body.
        await frame.fill('#settings-search', 'Beta');
        assert.equal(await frame.isVisible('#search'), true);
        await frame.focus('[data-focus-key="edit:custom-bbbbbbbb"]');
        await page.evaluate(() => {
          window.Yoroxy.settings.deleteEngine('custom-bbbbbbbb');
        });
        await frame.waitForFunction(() =>
          document.getElementById('search').hidden &&
          document.activeElement.id === 'settings-search',
        null, { timeout: 15000, polling: 100 });
        await frame.fill('#settings-search', '');

        // A broken-list banner rebuild (another list's value
        // changed) puts focus back on the same banner's
        // Copy button instead of dropping it to the body.
        await page.evaluate(() => {
          localStorage.setItem('yoroxy:bookmarks', '{broken');
          localStorage.setItem('yoroxy:downloads', '{broken');
        });
        await frame.waitForSelector(
          '[data-broken-feature="bookmarks"] ' +
          '[data-broken-action="copy"]');
        await frame.evaluate(() => {
          const copy = document.querySelector(
            '[data-broken-feature="bookmarks"] ' +
            '[data-broken-action="copy"]');
          copy.dataset.beforeRebuild = '1';
          copy.focus();
        });
        await page.evaluate(() => {
          localStorage.setItem('yoroxy:downloads', '{broken-2');
        });
        await frame.waitForFunction(() => {
          const copy = document.querySelector(
            '[data-broken-feature="bookmarks"] ' +
            '[data-broken-action="copy"]');
          return copy && !copy.dataset.beforeRebuild &&
            document.activeElement === copy;
        }, null, { timeout: 15000, polling: 100 });
      });
    });
  });

});
