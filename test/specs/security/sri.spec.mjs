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
import { launchBrowser } from '../../support/browser.mjs';
import { covers } from '../../support/traceability.mjs';
import { appPages } from '../../support/pages.mjs';
import { pollUntil } from '../../support/stable.mjs';

describe('security: script integrity', () => {
  it('SEC-T5: integrity attributes and CSP hashes match the served scripts', async () => {
    covers('SEC-T5', ['SECURITY-SRI', 'SECURITY-CSP-PAGES']);
    const { appBase } = await ensureServers();
    // Every page under public/, controller-host.html included
    // (test/support/pages.mjs); index.html is also served at '/'.
    const pages = appPages();
    assert.ok(pages.some((p) => p.kind === 'controller-host'), 'controller-host.html is in the page list');
    for (const { rel, urlPath, kind } of pages) {
      for (const p of rel === 'index.html' ? ['/', urlPath] : [urlPath]) {
        const res = await fetch(appBase + p);
        assert.equal(res.status, 200, p);
        const html = await res.text();
        const csp = res.headers.get('content-security-policy');
        assert.ok(csp, `${p}: Content-Security-Policy`);
        const tags = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
        assert.ok(tags.length > 0, `${p}: has scripts`);
        for (const m of tags) {
          const tag = m[0].slice(0, m[0].indexOf('>') + 1);
          const src = /\bsrc="([^"]+)"/.exec(tag)?.[1];
          if (kind === 'sandboxed-ui') {
            // The interface runs at an opaque origin, so its scripts are
            // written into the page and pinned by the CSP hash of the
            // inline body instead of an integrity attribute.
            assert.ok(!src, `${p}: interface scripts are inline, got ${tag}`);
            const actual = 'sha256-' + crypto.createHash('sha256').update(m[1]).digest('base64');
            assert.ok(csp.includes(`'${actual}'`), `${p}: CSP lacks the hash of an inline script`);
            continue;
          }
          const integrity = /\bintegrity="([^"]+)"/.exec(tag)?.[1];
          assert.ok(src && integrity, `${p}: ${tag} needs src and integrity`);
          const bytes = Buffer.from(await (await fetch(new URL(src, appBase))).arrayBuffer());
          const actual = 'sha256-' + crypto.createHash('sha256').update(bytes).digest('base64');
          assert.equal(integrity, actual, `${p}: ${src}`);
          assert.ok(csp.includes(`'${actual}'`), `${p}: CSP lacks the hash of ${src}`);
        }
        if (kind !== 'sandboxed-ui') {
          assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)[^>]*>/i, `${p}: no inline script`);
        }
      }
    }
  });

  it('SEC-T5: a script whose bytes differ from the hashed ones is not executed and the shell does not start', async () => {
    covers('SEC-T5b', ['SECURITY-SRI']);
    const { appBase } = await ensureServers();
    const browser = await launchBrowser();
    try {
      const context = await browser.newContext();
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
    } finally {
      await browser.close();
    }
  });
});
