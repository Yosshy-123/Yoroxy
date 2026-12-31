/*
 * T-18: when localStorage is unavailable/blocked, settings still work
 * in-memory for the session, with a visible warning banner.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { withShellTest } from '../support/shell.mjs';

describe('settings: storage fallback', () => {
  it('T-18: shows a warning banner and still applies changes in-memory when storage throws', async () => {
    await withShellTest({ disableStorage: true, injected: true }, async (page) => {
      await withFailureArtifacts('T-18', page, async () => {
        await page.click('#settings-btn');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'settings' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
        );
        const id = await page.evaluate(() => window.Yoroxy.shell.tabs.getActive().id);
        const frame = await page.mainFrame().$(`iframe[data-tab-id="${id}"]`).then((h) => h.contentFrame());

        assert.ok(await frame.isVisible('#save-status'));

        await frame.click('input[name="tab-layout"][value="vertical"]');
        await page.ui.waitForFunction(() => document.documentElement.getAttribute('data-tab-layout') === 'vertical', null, { polling: 100 });
        assert.equal(await page.getAttribute('html', 'data-tab-layout'), 'vertical');
      });
    });
  });
});
