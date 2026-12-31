/*
 * Address-bar input resolution rules: search vs URL vs internal page vs
 * error, plus the boundary cases (T-60 .. T-67, T-81 .. T-82, T-106).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import {
  tabsInfo,
  typeAddress,
  activeFrame,
  waitForActiveTab,
  watchNextWebNavigation,
  withShellTest,
} from '../support/shell.mjs';

/*
 * Waits for the error page for one specific input: the tab URL
 * names the error page, and the detail or destination line must
 * name this input's scheme, so neither the New Tab page showing
 * before the navigation nor the previous case's error page can
 * satisfy it.
 */
async function waitForSchemeError(page, scheme) {
  await page.waitForFunction(
    () => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t && t.kind === 'internal' && t.loadState !== 'loading' &&
        (t.url === 'yoroxy://error' || t.url.startsWith('yoroxy://error?'));
    },
    null,
    { timeout: 15000, polling: 100 },
  );
  await pollUntil(
    async () => {
      const frame = await activeFrame(page);
      return frame.evaluate(() =>
        (document.getElementById('detail')?.textContent ?? '') + ' ' +
        (document.getElementById('destination')?.textContent ?? ''))
        .catch(() => '');
    },
    (detail) => detail.includes(scheme),
    {
      timeoutMs: 15000,
      pollMs: 250,
      message: `error detail names ${scheme}`,
    },
  );
  return activeFrame(page);
}

describe('address bar resolution', () => {
  it('T-03: plain text with no dots/scheme resolves via the default search engine', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-03', page, async () => {
        // The generated search URL, recorded as the navigation
        // starts: whether Startpage answers, redirects, or cannot
        // be reached does not change what the default engine
        // generated (watchNextWebNavigation).
        const startedUrl = await watchNextWebNavigation(page);
        await typeAddress(page, 'cats and dogs');
        assert.equal(await startedUrl(),
          'https://www.startpage.com/sp/search?query=cats%20and%20dogs');
      });
    });
  });

  it('T-04: javascript: is rejected as an unsupported scheme', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('T-04', page, async () => {
        await typeAddress(page, 'javascript:alert(1)');
        const frame = await waitForSchemeError(page, 'javascript');
        assert.match(await frame.textContent('h1'), /can.t be opened/);
        assert.match(await frame.textContent('#detail'), /javascript/);
      });
    });
  });

  it('T-05: yoroxy://foo (unknown internal page) shows a not-found error', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('T-05', page, async () => {
        await typeAddress(page, 'yoroxy://foo');
        const frame = await waitForSchemeError(page, 'yoroxy://foo');
        assert.match(await frame.textContent('h1'), /doesn.t exist/);
        assert.match(await frame.textContent('#destination'), /yoroxy:\/\/foo/);
      });
    });
  });

  it('T-05b: yoroxy:settings opens Settings, its query stands, bare yoroxy://error explains itself', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-05b', page, async () => {
        await typeAddress(page, 'yoroxy:settings');
        await waitForActiveTab(page,
          (t) => t.url === 'yoroxy://settings' && t.loadState !== 'loading');
        await typeAddress(page, 'yoroxy://settings?x=1');
        await waitForActiveTab(page,
          (t) => t.url === 'yoroxy://settings?x=1' && t.loadState !== 'loading');
        await typeAddress(page, 'yoroxy://error');
        await waitForActiveTab(page,
          (t) => t.url === 'yoroxy://error' && t.loadState !== 'loading');
        const frame = await activeFrame(page);
        assert.match(await frame.textContent('h1'), /No error to show/);
      });
    });
  });

  it('T-60: re-entering the exact same URL reloads the tab', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-60', page, async () => {
        await typeAddress(page, fixtureBase + '/p2');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');
        const frame1 = await activeFrame(page);
        await frame1.evaluate(() => { window.__marker = 'alive'; });
        await typeAddress(page, fixtureBase + '/p2');
        // Wait on the marker itself: loading is already false before the
        // reload starts, so it cannot tell the two documents apart.
        await frame1.waitForFunction(() => window.__marker === undefined, null, { timeout: 15000, polling: 100 });
        const frame2 = await activeFrame(page);
        assert.equal(await frame2.evaluate(() => window.__marker), undefined);
      });
    });
  });

  it('T-61: typing about:blank shows a blank Untitled tab', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-61', page, async () => {
        await typeAddress(page, 'about:blank');
        await waitForActiveTab(page, (t) => t.kind === 'blank');
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].title, 'Untitled');
      });
    });
  });

  it('T-62: Escape while editing discards the change and restores the shown URL', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-62', page, async () => {
        await typeAddress(page, fixtureBase + '/p2');
        await waitForActiveTab(page, (t) => t.title === 'Page 2' && t.loadState !== 'loading');
        await page.click('#address');
        await page.fill('#address', 'this should be discarded');
        await page.press('#address', 'Escape');
        assert.equal(await page.inputValue('#address'), fixtureBase + '/p2');
        // and the tab itself must not have navigated anywhere
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].url, fixtureBase + '/p2');
      });
    });
  });

  it('T-65: every listed unsupported scheme is rejected with the right scheme name shown', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-65', page, async () => {
        const cases = [
          ['data:text/html,x', 'data'],
          ['file:///etc/passwd', 'file'],
          ['blob:http://x', 'blob'],
          ['vbscript:x', 'vbscript'],
          ['view-source:http://x', 'view-source'],
          ['chrome://settings', 'chrome'],
        ];
        for (const [input, scheme] of cases) {
          await typeAddress(page, input);
          const frame = await waitForSchemeError(page, scheme);
          const detail = await frame.textContent('#detail');
          assert.match(detail, new RegExp(scheme), `expected scheme "${scheme}" in error detail: ${detail}`);
        }
      });
    });
  });

  it('T-66: search terms are inserted literally, not interpreted as replace() patterns', async () => {
    await withShellTest({ settingsOverrides: ({ fixtureBase }) => ({
      search: { defaultEngineId: 'ddg', customEngines: [{ id: 'custom-aaaaaaaa', name: 'Local', template: fixtureBase + '/search?q=%s' }] },
    }) }, async (page) => {
      await withFailureArtifacts('T-66', page, async () => {
        await page.evaluate(() => window.Yoroxy.settings.setDefaultEngine('custom-aaaaaaaa'));
        await typeAddress(page, 'a$&b');
        await waitForActiveTab(page, (t) => t.kind === 'web' && t.loadState !== 'loading');
        const frame = await activeFrame(page);
        assert.equal(await frame.textContent('#q'), 'a$&b');
      });
    });
  });

  it('T-67: a template with two %s placeholders substitutes both', async () => {
    await withShellTest({ settingsOverrides: ({ fixtureBase }) => ({
      search: {
        defaultEngineId: 'custom-bbbbbbbb',
        customEngines: [{ id: 'custom-bbbbbbbb', name: 'Double', template: fixtureBase + '/search?q=%s&r=%s' }],
      },
    }) }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-67', page, async () => {
        await typeAddress(page, 'zed');
        await waitForActiveTab(page, (t) => t.kind === 'web' && t.loadState !== 'loading');
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].url, fixtureBase + '/search?q=zed&r=zed');
      });
    });
  });

  it('T-81: credential-shaped input is an address or an error, never a search', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-81', page, async () => {
        const host = new URL(fixtureBase).host;
        // user:password@host with a real host: opens that address (the
        // credentials belong in the URL authority), or is refused with
        // the credentials error. Either way it is never a search, so the
        // password cannot reach a search engine in a query string.
        await typeAddress(page, `alice:s3cret@${host}/p2`);
        await waitForActiveTab(page, (t) => t.loadState !== 'loading' && (t.kind === 'web' || t.url.startsWith('yoroxy://error')));
        let tabs = await tabsInfo(page);
        assert.ok(!tabs[0].url.includes('query='), `the password must not reach a search engine: ${tabs[0].url}`);
        if (tabs[0].kind === 'web') {
          const opened = new URL(tabs[0].url);
          assert.equal(opened.host, host);
          assert.equal(opened.pathname, '/p2');
        }

        // Credential-shaped but unusable as an address: an error page, and
        // still no search navigation carrying the password.
        await typeAddress(page, 'alice:s3cret@');
        await waitForSchemeError(page, 'password');
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].url.startsWith('yoroxy://error'), `expected an error page, got ${tabs[0].url}`);
        assert.ok(!tabs[0].url.includes('s3cret'), 'the error page URL must not carry the password');
      });
    });
  });

  it('T-82: this shell\'s own proxied address pasted into the address bar opens the page it names', async () => {
    await withShellTest({ loadPath: '/p2' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('T-82', page, async () => {
          // The address the browser's Copy link address hands
          // over from inside a proxied page: this app's origin
          // and the /sj/ form. Pasted back into the same shell
          // it opens the real page, not a second proxying of it.
          const frame = await activeFrame(page);
          const proxied = frame.url();
          assert.ok(proxied.includes('/sj/'),
            `the tab stands on a proxied address: ${proxied}`);
          await typeAddress(page, proxied);
          await waitForActiveTab(page,
            (t) => t.url.endsWith('/p2') && !t.url.includes('/sj/') &&
              t.loadState !== 'loading',
            { timeout: 15000 });
          assert.equal((await tabsInfo(page))[0].url,
            `${fixtureBase}/p2`);
          // The same /sj/ shape on another origin is that
          // site's address as written, never decoded here.
          await typeAddress(page, `${fixtureBase}/sj/aa/bb/not-a-page`);
          await waitForActiveTab(page,
            (t) => t.url.endsWith('/sj/aa/bb/not-a-page') &&
              t.loadState !== 'loading',
            { timeout: 15000 });
          assert.equal((await tabsInfo(page))[0].url,
            `${fixtureBase}/sj/aa/bb/not-a-page`);
        });
      });
  });

  it('T-106: a backslash path separator reads as the address it parses as, never a search', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-106', page, async () => {
        const host = new URL(fixtureBase).host;
        // The URL parser reads a backslash as a slash in a
        // special scheme, so each of these names a host and a
        // path: resolving one as a search would hand the host
        // and path to the search engine, and resolving
        // "localhost:8080\path" as a scheme would refuse an
        // address the slash spelling opens.
        const cases = [
          ['example.com\\path', 'https://example.com/path'],
          ['example.com\\@evil.example/', 'https://example.com/@evil.example/'],
          ['localhost:8080\\path', 'http://localhost:8080/path'],
          ['nas:5000\\path', 'http://nas:5000/path'],
          ['user:pass@example.com\\path',
            'https://user:pass@example.com/path'],
          ['[::1]:8080\\path', 'http://[::1]:8080/path'],
          ['\\\\example.com/path', 'https://example.com/path'],
          ['\\/example.com/path', 'https://example.com/path'],
          ['/\\example.com/path', 'https://example.com/path'],
          ['\\\\user:pass@example.com/path',
            'https://user:pass@example.com/path'],
        ];
        const resolved = await page.evaluate((inputs) =>
          inputs.map((input) => {
            const r = window.Yoroxy.url.resolve(input);
            return [r.kind, r.url || r.type || ''];
          }), cases.map(([input]) => input));
        assert.deepEqual(resolved,
          cases.map(([, url]) => ['web', url]));
        // End to end: the fixture address with a backslash
        // before its path opens that page.
        await typeAddress(page, host + '\\p2');
        await waitForActiveTab(page,
          (t) => t.url.endsWith('/p2') && t.title === 'Page 2' &&
            t.loadState !== 'loading',
          { timeout: 15000 });
        assert.equal((await tabsInfo(page))[0].url,
          fixtureBase + '/p2');
      });
    });
  });
});
