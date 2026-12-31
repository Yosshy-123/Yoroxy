/*
 * An https destination against the fixture's TLS listener
 * (test/fixtures/target-site/tls-cert.mjs, self-signed for
 * 127.0.0.1):
 *   NEW-T117 a proxied https navigation whose certificate
 *            cannot be verified lands on the TLS error page
 *            naming the destination, with Reload offered -
 *            not on the page, and not on a generic error
 *   NEW-T118 the same destination as a subresource of an http
 *            page fails the same way: fetch rejects and an
 *            image load errors, while the page stands
 *
 * That is the whole https coverage the fixture can close: the
 * transport verifies against its bundled CA bundle and has no
 * route for a test CA to be handed to it, so a locally served
 * https success path would need the verification weakened,
 * which no test may do. Secure cookies, https redirects and
 * mixed content on a verified https page therefore have no
 * local fixture coverage; README.md's testing section states
 * the limit. What is pinned here is that verification really
 * happens on the main path - a transport that stopped
 * verifying would load Page 3 and fail NEW-T117.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame, loadFixturePath, tabsInfo, typeAddress, withShellTest,
} from '../support/shell.mjs';
import { pollUntil } from '../support/stable.mjs';

/** The fixture's https base, from the port its health route reports. */
async function fixtureTlsBase(fixtureBase) {
  const health = await (await fetch(`${fixtureBase}/__test/health`)).json();
  assert.ok(Number.isInteger(health.tlsPort) && health.tlsPort > 0,
    `health reports the https listener port, got ${health.tlsPort}`);
  return `https://127.0.0.1:${health.tlsPort}`;
}

/*
 * One direct (unproxied) GET of the TLS listener. With
 * verification on it must refuse the self-signed certificate;
 * with it off - in this test process only, never in the
 * product - it proves the listener really serves the page, so
 * the proxied failure is the verification and not a dead
 * listener or a missing route.
 */
function directTlsGet(url, rejectUnauthorized) {
  return new Promise((resolve, reject) => {
    https.get(url, { rejectUnauthorized }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

describe('https destination', () => {
  it('NEW-T117: an unverifiable https certificate lands on the TLS error page', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T117', page, async () => {
        const tlsBase = await fixtureTlsBase(fixtureBase);
        const destination = `${tlsBase}/p3`;

        const served = await directTlsGet(destination, false);
        assert.equal(served.status, 200, 'the TLS listener serves /p3');
        assert.match(served.body, /<h1>Page 3<\/h1>/,
          'the TLS listener serves the Page 3 route');
        await assert.rejects(
          directTlsGet(destination, true),
          /self.signed|unable to verify/i,
          'a verifying client refuses the fixture certificate');

        await typeAddress(page, destination);
        const tab = await pollUntil(
          async () => (await tabsInfo(page))[0],
          (t) => t && !t.loading && t.url.startsWith('yoroxy://error'),
          {
            timeoutMs: 15000,
            pollMs: 100,
            message: 'the https navigation lands on the error page',
          },
        );
        assert.match(tab.url, /^yoroxy:\/\/error\?type=tls&/,
          `the error page names the TLS failure kind, got ${tab.url}`);
        assert.ok(!tab.url.includes(destination) &&
          !tab.url.includes('127.0.0.1'),
          'the error page address carries no plain destination');
        assert.notEqual(tab.title, 'Page 3',
          'the unverified page did not load');

        const frame = await activeFrame(page);
        const text = await frame.evaluate(
          () => document.body?.innerText ?? '');
        assert.match(text, /The secure connection failed/,
          'the error page says the secure connection failed');
        assert.ok(text.includes(destination),
          'the error page names the destination it failed for');
        assert.match(text, /Reload/,
          'the TLS error page offers Reload, unlike a blocked destination');
      });
    });
  });

  it('NEW-T118: an unverifiable https subresource fails while its http page stands', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('NEW-T118', page, async () => {
        const tlsBase = await fixtureTlsBase(fixtureBase);
        await loadFixturePath(page, fixtureBase, '/p3');
        const frame = await activeFrame(page);

        const fetched = await frame.evaluate(async (url) => {
          try {
            const res = await fetch(url);
            return `resolved ${res.status}`;
          } catch (err) {
            return `rejected ${err.name}`;
          }
        }, `${tlsBase}/p3`);
        assert.match(fetched, /^rejected /,
          `fetch of the unverifiable https destination rejects, got ${fetched}`);

        const imaged = await frame.evaluate(async (url) => new Promise(
          (resolve) => {
            const img = new Image();
            img.onload = () => resolve('loaded');
            img.onerror = () => resolve('error');
            img.src = url;
          }), `${tlsBase}/icon.png`);
        assert.equal(imaged, 'error',
          'an image from the unverifiable https destination does not load');

        const tab = (await tabsInfo(page))[0];
        assert.equal(tab.url, `${fixtureBase}/p3`,
          'the http page that asked for them still stands');
        assert.equal(tab.title, 'Page 3', 'its title is unchanged');
      });
    });
  });
});
