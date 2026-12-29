/*
 * The Discord entry points (New Tab footer, Version page) always open
 * in a real browser tab — never inside a Yoroxy shell tab — and carry
 * rel="noopener noreferrer".
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { tabsInfo, activeFrame, withShellTest } from '../support/shell.mjs';

const DISCORD_URL = 'https://discord.gg/QcrEzNtgVc';

/*
 * Clicks the Discord link and returns the real tab it opened. External
 * network is blocked in injected mode, so the popup lands on the
 * browser's error page and its URL never commits to the invite URL;
 * the navigation is observed as a request instead (the same pattern
 * the launcher spec uses for its cloak redirect). Asserting the exact
 * invite URL as a navigation of the popup's main frame proves the
 * click navigated the real tab to Discord, not merely that some tab
 * opened.
 */
async function clickDiscordLink(frame, context) {
  const popupPromise = context.waitForEvent('page', { timeout: 15000 });
  popupPromise.catch(() => {});
  const requestPromise = context.waitForEvent('request', {
    predicate: (req) => req.url() === DISCORD_URL,
    timeout: 15000,
  });
  requestPromise.catch(() => {});
  await frame.click('#discord-link');
  const popup = await popupPromise;
  const request = await requestPromise;
  assert.ok(request.isNavigationRequest(), 'the invite must be a navigation, not a subresource');
  assert.equal(request.frame(), popup.mainFrame(), 'the invite must navigate the real tab that opened');
  return popup;
}

describe('Discord call-to-action', () => {
  it('T-37: the New Tab footer link opens Discord in a real tab, shell tab count unchanged', async () => {
    await withShellTest({ injected: true }, async (page, { context }) => {
      await withFailureArtifacts('T-37', page, async () => {
        const frame = await activeFrame(page);
        const href = await frame.getAttribute('#discord-link', 'href');
        const rel = await frame.getAttribute('#discord-link', 'rel');
        assert.equal(href, DISCORD_URL);
        assert.match(rel, /noopener/);
        assert.match(rel, /noreferrer/);

        const popup = await clickDiscordLink(frame, context);
        assert.equal((await tabsInfo(page)).length, 1, 'no shell tab should be created');
        await popup.close();
      });
    });
  });

  it('T-38: the Version page link behaves identically, reachable via yoroxy://version', async () => {
    await withShellTest({ injected: true }, async (page, { context }) => {
      await withFailureArtifacts('T-38', page, async () => {
        await page.click('#address');
        await page.fill('#address', 'yoroxy://version');
        await page.press('#address', 'Enter');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'version' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
        );
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => document.getElementById('about-version').textContent.length > 0, null, { polling: 100 });

        const href = await frame.getAttribute('#discord-link', 'href');
        const rel = await frame.getAttribute('#discord-link', 'rel');
        assert.equal(href, DISCORD_URL);
        assert.match(rel, /noopener/);
        assert.match(rel, /noreferrer/);

        const popup = await clickDiscordLink(frame, context);
        assert.equal((await tabsInfo(page)).length, 1, 'no additional shell tab should be created');
        await popup.close();
      });
    });
  });
});
