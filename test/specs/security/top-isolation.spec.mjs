/*
 * T-80: a proxied page's script cannot reach the shell's own DOM/state
 * through window.top / window.parent — Scramjet masks those to point at
 * the proxied page itself rather than exposing the real shell. This is a
 * defence-in-depth regression check on Scramjet's own behaviour, not a
 * Yoroxy-specific feature, but it's exactly the kind of thing that could
 * silently regress on a Scramjet version bump.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../../support/failure-artifacts.mjs';
import { activeFrame, withShellTest } from '../../support/shell.mjs';

describe('security: top-frame isolation', () => {
  it('T-80: window.top from a proxied page\'s own script cannot reach the shell\'s bridge or DOM', async () => {
    await withShellTest({ loadPath: '/top-probe' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-80', page, async () => {
        // The probe script runs as part of the page's own <script> tag, so
        // it goes through Scramjet's normal JS rewriting — unlike a
        // Playwright-injected evaluate(), which would bypass that pipeline
        // entirely and prove nothing about real page scripts.
        const frame = await activeFrame(page);
        await frame.waitForFunction(() => document.title === 'Top Probe Done', null, { timeout: 15000, polling: 100 });
        const probe = JSON.parse(await frame.textContent('#result'));

        // The fixture omits the field when the access throws, so each
        // probe must positively report false or the throw; a missing
        // or renamed field fails instead of passing as not-true.
        assert.ok(
          probe.hasYoroxyShell === false || probe.topAccessThrew === true,
          'proxied script must not see the real __yoroxyShell bridge'
        );
        assert.ok(
          probe.canSeeAddressBar === false || probe.addressAccessThrew === true,
          "proxied script must not reach the shell's #address input"
        );

        // And the shell's own address bar must still faithfully show the
        // fixture's URL, unaffected by the probe.
        assert.equal(await page.inputValue('#address'), fixtureBase + '/top-probe');
      });
    });
  });
});
