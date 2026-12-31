/*
 * SEC-T8  The favicon size limit (64 KiB), whether or not the server
 *         declares a Content-Length.
 * TAB-T2  A page title of 1 MB is shortened to 512 characters.
 * TAB-T3  Control and bidi-override characters in a page title
 *         come off wherever the title is shown - the tab, its
 *         tooltip and the history list - as they do from the
 *         stored title.
 * The icon also lands in the launcher's about:blank window (whose
 * shell document the service worker does not control), and removing
 * the icon link returns the tab to the default icon.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { activeFrame, loadFixturePath, tabsInfo, typeAddress, waitForActiveTab, withShellTest } from '../support/shell.mjs';
import { assertStable } from '../support/stable.mjs';

const LIMIT = 64 * 1024;

describe('favicon size limit and title length', () => {
  for (const { mode, failureArtifact } of [
    { mode: 'length', failureArtifact: 'SEC-T8-ok-length' },
    { mode: 'chunked', failureArtifact: 'SEC-T8-ok-chunked' },
  ]) {
    it(`SEC-T8: an icon of exactly 64 KiB is shown (${mode})`, async () => {
      await withShellTest({}, async (page, { fixtureBase }) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          await loadFixturePath(page, fixtureBase, `/favicon-page?bytes=${LIMIT}&mode=${mode}`);
          await waitForActiveTab(page, (t) => typeof t.favicon === 'string' && t.favicon.startsWith('data:image/'), { timeout: 15000 });
          await page.waitForSelector('.tab.is-active .tab-favicon img');
        });
      });
    });
  }

  for (const { mode, over } of [
    {
      mode: 'length',
      over: [
        { bytes: LIMIT + 1, failureArtifact: 'SEC-T8-over-length-65537' },
        { bytes: 4 * 1024 * 1024, failureArtifact: 'SEC-T8-over-length-4194304' },
      ],
    },
    {
      mode: 'chunked',
      over: [
        { bytes: LIMIT + 1, failureArtifact: 'SEC-T8-over-chunked-65537' },
        { bytes: 4 * 1024 * 1024, failureArtifact: 'SEC-T8-over-chunked-4194304' },
      ],
    },
  ]) {
    it(`SEC-T8: an icon one byte over the limit, and a much larger one, fall back to the globe (${mode})`, async () => {
      for (const { bytes, failureArtifact } of over) {
        await withShellTest({}, async (page, { fixtureBase }) => {
          await withFailureArtifacts(failureArtifact, page, async () => {
            await loadFixturePath(page, fixtureBase, `/favicon-page?bytes=${bytes}&mode=${mode}`);
            // No positive signal exists for "gave up", so poll the favicon
            // state for the window the larger icon needs to be cut off: it
            // must stay the globe (no favicon, no <img>) throughout.
            await assertStable(
              async () => [(await tabsInfo(page))[0].favicon, !!(await page.$('.tab.is-active .tab-favicon img'))],
              { windowMs: 3000, expected: [null, false], message: 'an over-limit icon must never be shown' }
            );
            assert.equal((await tabsInfo(page))[0].favicon, null);
            assert.equal(await page.$('.tab.is-active .tab-favicon img'), null, 'the globe, not an image');
          });
        });
      }
    });
  }

  it('SEC-T8-injected: the icon lands in the injected window, and removing its link returns the default', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SEC-T8-injected', page, async () => {
        await loadFixturePath(page, fixtureBase, '/favicon-page?bytes=1000');
        await waitForActiveTab(page, (t) => typeof t.favicon === 'string' && t.favicon.startsWith('data:image/'), { timeout: 15000 });
        await page.waitForSelector('.tab.is-active .tab-favicon img');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          document.querySelector('link[rel~="icon"]').remove();
        });
        await waitForActiveTab(page, (t) => t.favicon === null, { timeout: 15000 });
        assert.equal(await page.$('.tab.is-active .tab-favicon img'), null,
          'the default icon, not the removed one');
        // And a link added back is picked up again.
        await frame.evaluate(() => {
          const link = document.createElement('link');
          link.rel = 'icon';
          link.href = '/icon-sized?bytes=1000&mode=length';
          document.head.appendChild(link);
        });
        await waitForActiveTab(page, (t) => typeof t.favicon === 'string' && t.favicon.startsWith('data:image/'), { timeout: 15000 });
      });
    });
  });

  it('TAB-T2: a 1 MB title is cut to 512 characters', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('TAB-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/title-page?bytes=1000000');
        await waitForActiveTab(page, (t) => !!t.title && t.title.startsWith('TTTT'), { timeout: 15000 });
        assert.equal((await tabsInfo(page))[0].title.length, 512);
        assert.equal(await page.locator('.tab.is-active .tab-title').evaluate((el) => el.textContent.length), 512);
      });
    });
  });

  it('TAB-T3: bidi and control characters in a title show nowhere', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('TAB-T3', page, async () => {
        await loadFixturePath(page, fixtureBase, '/p2');
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          document.title = 'Safe\u202Eevil\u2066title\u200B' +
            'here\u0007\u2028mid\u2029end';
        });
        await waitForActiveTab(page,
          (t) => t.title === 'Safeeviltitlehere midend',
          { timeout: 15000 });
        assert.equal((await tabsInfo(page))[0].title,
          'Safeeviltitlehere midend');
        const shown = await page.locator('.tab.is-active')
          .evaluate((el) => ({
            text: el.querySelector('.tab-title').textContent,
            tip: el.title,
          }));
        assert.equal(shown.text, 'Safeeviltitlehere midend',
          'the tab shows the stripped title');
        assert.ok(!/[\u200B\u2028-\u202E\u2066-\u2069]/
          .test(shown.tip),
          'the tooltip carries no bidi control or line ' +
          `separator: ${JSON.stringify(shown.tip)}`);
        // The history list shows the same stripped title.
        await loadFixturePath(page, fixtureBase, '/p3');
        await typeAddress(page, 'yoroxy://history');
        await page.waitForFunction(
          () => {
            const tab = window.Yoroxy.shell.tabs.getActive();
            return tab && tab.url === 'yoroxy://history' &&
              tab.loadState !== 'loading';
          },
          null, { timeout: 15000, polling: 100 });
        const history = await activeFrame(page);
        await history.waitForFunction(
          () => document.body.textContent.includes('Safeeviltitlehere midend'),
          null, { timeout: 15000, polling: 100 });
        const historyText = await history.evaluate(() =>
          document.body.textContent);
        assert.ok(!/[\u200B\u202A-\u202E\u2066-\u2069]/
          .test(historyText),
          'the history list carries no bidi control');
      });
    });
  });
});
