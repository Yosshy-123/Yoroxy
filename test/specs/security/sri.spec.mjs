/*
 * SEC-T5: Subresource Integrity and the script hashes in the CSP.
 *
 *  - Normal delivery: on every page under public/ (controller-host.html
 *    included), every <script src> has an integrity attribute equal to
 *    the SHA-256 of the file actually served, and the page's CSP lists
 *    exactly that hash. The sandboxed interface page carries its scripts
 *    inline; there the CSP hash of each inline body is checked instead.
 *  - Tampered delivery: when one byte of a script differs on the wire, the
 *    browser refuses to run it and the shell does not start. (SRI is not
 *    affected by Playwright's CSP bypass, so the ordinary functional browser
 *    is enough.)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { ensureServers } from '../../support/ensure-servers.mjs';
import { launchBrowser, withBrowser } from '../../support/browser.mjs';
import { appPages } from '../../support/pages.mjs';
import { pollUntil } from '../../support/stable.mjs';
import { guardPageErrors } from '../../support/shell.mjs';

describe('security: script integrity', () => {
  it('SEC-T5: integrity attributes and CSP hashes match the served scripts', async () => {
    const { appBase } = await ensureServers();
    // Every page under public/, controller-host.html included
    // (test/support/pages.mjs); index.html is also served at '/'.
    const pages = appPages();
    assert.ok(pages.some((p) => p.kind === 'controller-host'), 'controller-host.html is in the page list');
    // The container's script hashes, for the launcher's set below:
    // the launcher admits its own scripts plus exactly these.
    const containerCsp = (await fetch(appBase + '/container.html'))
      .headers.get('content-security-policy');
    const containerHashes = containerCsp.split(';').map((d) => d.trim())
      .find((d) => d.startsWith('script-src ')).split(/\s+/).slice(1);
    for (const { rel, urlPath, kind } of pages) {
      for (const p of rel === 'index.html' ? ['/', urlPath] : [urlPath]) {
        const res = await fetch(appBase + p);
        assert.equal(res.status, 200, p);
        const html = await res.text();
        const csp = res.headers.get('content-security-policy');
        assert.ok(csp, `${p}: Content-Security-Policy`);
        // The hashes are judged inside script-src itself: a hash
        // appearing in another directive (or the meta copy) does
        // not admit the script.
        const scriptSrc = csp.split(';').map((d) => d.trim())
          .find((d) => d === 'script-src' || d.startsWith('script-src '));
        assert.ok(scriptSrc, `${p}: script-src`);
        const scriptSrcTokens = scriptSrc.split(/\s+/).slice(1);
        const tags = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
        assert.ok(tags.length > 0, `${p}: has scripts`);
        const actualHashes = [];
        for (const m of tags) {
          const tag = m[0].slice(0, m[0].indexOf('>') + 1);
          const src = /\bsrc="([^"]+)"/.exec(tag)?.[1];
          if (kind === 'sandboxed-ui') {
            // The interface runs at an opaque origin, so its scripts are
            // written into the page and pinned by the CSP hash of the
            // inline body instead of an integrity attribute.
            assert.ok(!src, `${p}: interface scripts are inline, got ${tag}`);
            const actual = 'sha256-' + crypto.createHash('sha256').update(m[1]).digest('base64');
            actualHashes.push(actual);
            assert.ok(scriptSrcTokens.includes(`'${actual}'`),
              `${p}: script-src lacks the hash of an inline script`);
            continue;
          }
          const integrity = /\bintegrity="([^"]+)"/.exec(tag)?.[1];
          assert.ok(src && integrity, `${p}: ${tag} needs src and integrity`);
          const bytes = Buffer.from(await (await fetch(new URL(src, appBase))).arrayBuffer());
          const actual = 'sha256-' + crypto.createHash('sha256').update(bytes).digest('base64');
          assert.equal(integrity, actual, `${p}: ${src}`);
          actualHashes.push(actual);
          assert.ok(scriptSrcTokens.includes(`'${actual}'`),
            `${p}: script-src lacks the hash of ${src}`);
        }
        if (kind !== 'sandboxed-ui') {
          assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)[^>]*>/i, `${p}: no inline script`);
        }
        // Exactly the scripts' hashes (plus the controller host's
        // wasm allowance, and, on the launcher, the injected
        // shell's hashes): a stale hash left in script-src would
        // keep admitting a script the page no longer carries.
        const expectedTokens = actualHashes.map((h) => `'${h}'`);
        if (kind === 'controller-host') expectedTokens.push("'wasm-unsafe-eval'");
        if (rel === 'index.html') {
          // The launcher additionally admits the container scripts
          // it injects, and nothing beyond its own and those.
          for (const token of containerHashes) {
            if (!expectedTokens.includes(token)) expectedTokens.push(token);
          }
        }
        assert.deepEqual(
          [...scriptSrcTokens].sort(),
          [...expectedTokens].sort(),
          `${p}: script-src lists exactly the served scripts' hashes`,
        );
      }
    }
  });

  it('SEC-T5: a script whose bytes differ from the hashed ones is not executed and the shell does not start', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(), async (browser) => {
      const context = await browser.newContext();
      const pageErrors = guardPageErrors(context);
      const page = await context.newPage();
      const messages = [];
      page.on('console', (m) => messages.push(m.text()));

      // Any change to the bytes must be refused; here, extra text at the end.
      await page.route('**/assets/dist/container.js*', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()) + '\n' + 'window.__tampered = 1;' });
      });
      await page.goto(appBase + '/container.html');
      // The integrity refusal is reported on the console; wait for that
      // report rather than sampling after a fixed interval. If the
      // tampered script runs instead, no report comes and this wait is
      // what fails.
      await pollUntil(
        () => messages.some((m) => /integrity/i.test(m)),
        (seen) => seen,
        { timeoutMs: 15000, message: 'the browser should report the integrity failure' }
      ).catch((err) => {
        err.message += `; console: ${messages.join(' | ')}`;
        throw err;
      });

      assert.equal(await page.evaluate(() => window.__tampered), undefined, 'the modified script must not run');
      assert.equal(await page.locator('#tablist .tab').count(), 0, 'the shell must not boot with a refused script');
      assert.ok(
        messages.some((m) => /integrity/i.test(m)),
        `the browser should report the integrity failure; console: ${messages.join(' | ')}`
      );
      pageErrors.assertNoUnexpectedPageErrors();
    });
  });
});
