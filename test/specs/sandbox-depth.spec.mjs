/*
 * Sandbox restrictions collected through a frame tree deeper
 * than the collection cap: the unexamined outer ancestors fold
 * to full restriction, never drop silently, and a pop-up
 * inheriting more restriction lists than the normalisation cap
 * keeps an all-restricting list instead of the truncated set.
 * The unit halves pin the same fold at the bridge boundary and
 * the neighbouring client fixes (gotoTarget suffixes, the
 * window handle's relative base, the deleteCookies answer,
 * interacted-origin seeding).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  tabsInfo,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable, pollUntil } from '../support/stable.mjs';

const JS = new URL('../../public/assets/js/', import.meta.url);

function load(win, files) {
  const context = vm.createContext({
    window: win,
    console,
    URL,
    URLSearchParams,
    TextDecoder,
    performance,
    setTimeout,
    clearTimeout,
    document: { baseURI: 'http://app.example/container.html' },
  });
  for (const f of files) {
    vm.runInContext(fs.readFileSync(new URL(f, JS), 'utf8'), context,
      { filename: fileURLToPath(new URL(f, JS)) });
  }
  return win.Yoroxy;
}
const plain = (v) => JSON.parse(JSON.stringify(v));

const PERMISSIVE =
  'allow-scripts allow-same-origin allow-popups allow-top-navigation';

/* 32 permissive srcdoc levels inside one outer frame carrying
 * sandbox="", the innermost document holding a _top link. */
async function buildDeep(page, fixtureBase) {
  const frame = await activeFrame(page);
  await frame.evaluate(({ base, permissive }) => {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const inner = '<a id="deep-top" href="' + base +
      '/p3" target="_top">top</a>';
    const level = (n) => n === 0 ? inner
      : '<iframe sandbox="' + permissive + '" srcdoc="' +
        esc(level(n - 1)) + '"></iframe>';
    document.body.innerHTML = '<iframe sandbox="" srcdoc="' +
      esc(level(32)) + '"></iframe>';
  }, { base: fixtureBase, permissive: PERMISSIVE });
  return pollUntil(async () => {
    for (const candidate of page.frames()) {
      try {
        if (await candidate.$('#deep-top')) return candidate;
      } catch (err) { /* frame went away while polling */ }
    }
    return null;
  }, (found) => !!found, {
    timeoutMs: 15000,
    message: 'the innermost deep frame stands',
  });
}

describe('sandbox depth', () => {
  it('SBX-T1: an outer sandbox="" beyond the collection cap still blocks top navigation', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('sandbox-depth-top', page, async () => {
        const deep = await buildDeep(page, fixtureBase);
        await deep.click('#deep-top');
        await assertStable(async () => (await tabsInfo(page))[0].url, {
          windowMs: 600,
          expected: fixtureBase + '/p2',
          message: 'no top navigation past the outer sandbox=""',
        });
        assert.equal((await tabsInfo(page)).length, 1);
      });
    });
  });

  it('SBX-T2: an external-scheme confirmation is withdrawn when its tab is left', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page) => {
      await withFailureArtifacts('confirm-withdraw', page, async () => {
        const frame = await activeFrame(page);
        await frame.evaluate(() => {
          const a = document.createElement('a');
          a.id = 'ext-link';
          a.href = 'unknownapp789://open';
          a.textContent = 'open in app';
          document.body.appendChild(a);
        });
        await frame.click('#ext-link');
        await page.ui.waitForFunction(
          () => document.getElementById('toasts').textContent
            .includes('wants to open a unknownapp789: link in another app'),
          null,
          { timeout: 15000, polling: 100 },
        );
        await page.evaluate(() => window.Yoroxy.shell.tabs.createTab({
          target: { kind: 'internal', name: 'newtab' },
          active: true, origin: 'user',
        }));
        await page.ui.waitForFunction(
          () => document.querySelectorAll('#toasts .toast').length === 0,
          null,
          { timeout: 15000, polling: 100 },
        );
      });
    });
  });

  it('SBX-T3: a blank hand-off opens a blank tab', async () => {
    await withShellTest({ loadPath: '/p2' }, async (page) => {
      await withFailureArtifacts('blank-handoff', page, async () => {
        const appOrigin = new URL(page.url()).origin;
        const second = await page.context().newPage();
        await second.goto(appOrigin +
          '/container.html#goto=about%3Ablank');
        const tab = await pollUntil(
          () => second.evaluate(() => {
            const tabs = window.Yoroxy && window.Yoroxy.shell &&
              window.Yoroxy.shell.tabs.getTabs();
            return tabs && tabs.length
              ? { kind: tabs[0].kind, url: tabs[0].url } : null;
          }).catch(() => null),
          (found) => !!found,
          { timeoutMs: 15000, message: 'the handed-off shell stands' },
        );
        assert.deepEqual(tab, { kind: 'blank', url: 'about:blank' });
        await second.close();
      });
    });
  });

  it('SBX-T4: over-cap inherited restriction lists fold to full restriction at the bridge', () => {
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const Y = load(win, [
      'common/config.js', 'common/permission-detail.js',
      'common/text.js', 'common/url-codec.js', 'common/stored-address.js', 'common/url-utils.js',
      'common/settings/schema.js', 'common/settings/persistence.js',
      'common/settings/engines.js', 'common/stored-address.js',
      'common/settings/store.js',
      'protocol/validators.js', 'protocol/ui-messages.js',
      'container/postmessage-guard.js', 'container/window-handle.js',
      'container/bridge-proxy.js',
    ]);
    const frameWin = {
      location: {
        href: 'http://app.example/sj/ctrl1/frame1/' +
          Y.urlCodec.encode('https://example.com/page'),
      },
    };
    const openerTab = {
      id: 'tab-1', closed: false, url: 'https://example.com/page',
      groupId: 'group-1', iframe: { contentWindow: frameWin },
    };
    const created = [];
    const bridge = Y.createBridgeProxy({
      tabs: {
        tabForWindow: (w) => (w === frameWin ? openerTab : null),
        getActive: () => openerTab,
        getTabs: () => [openerTab],
        on: () => {},
        findByName: () => null,
        createTab: (opts) => {
          const tab = { id: 'tab-' + (created.length + 2), closed: false,
            url: 'about:blank', kind: 'blank',
            iframe: { contentWindow: { location: { href: 'about:blank' } } } };
          created.push({ opts, tab });
          return tab;
        },
      },
      toast: () => {},
    });
    const list = ['allow-scripts', 'allow-popups'];
    const open = (restrictions) => bridge.openTab({
      opener: frameWin, url: 'https://example.com/next',
      source: 'link', sandboxRestrictions: restrictions,
    });
    open(Array.from({ length: 33 }, () => list.slice()));
    assert.deepEqual(plain(created.at(-1).opts.sandboxRestrictions), [[]],
      'the 33rd list folds the set to full restriction');
    open(Array.from({ length: 32 }, () => list.slice()));
    assert.equal(created.at(-1).opts.sandboxRestrictions.length, 32,
      '32 lists stand as they are');
    open([...Array.from({ length: 32 }, () => list.slice()), 'junk']);
    assert.equal(created.at(-1).opts.sandboxRestrictions.length, 32,
      'a non-list excess restricts nothing and folds nothing');
  });

  it('SBX-T5: gotoTarget keeps an internal address search and hash', () => {
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const Y = load(win, ['common/url-codec.js']);
    assert.equal(Y.urlCodec.gotoTarget('yoroxy://settings/content?x=1#frag'),
      '/internal/settings.html?section=content&x=1#frag');
    assert.equal(Y.urlCodec.gotoTarget('yoroxy://settings?x=1'),
      '/internal/settings.html?x=1');
    assert.equal(Y.urlCodec.gotoTarget('yoroxy://settings#frag'),
      '/internal/settings.html#frag');
    assert.equal(Y.urlCodec.gotoTarget('yoroxy://settings/content'),
      '/internal/settings.html?section=content');
    assert.equal(Y.urlCodec.gotoTarget('about:blank'),
      '/container.html#goto=about%3Ablank');
  });

  it('SBX-T6: a window handle resolves relative URLs against the standing document, not the pending destination', () => {
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const Y = load(win, [
      'common/config.js', 'common/url-codec.js', 'common/stored-address.js', 'common/url-utils.js',
      'container/window-handle.js',
    ]);
    const navigated = [];
    const make = Y.windowHandle.createFactory({
      tabs: { navigate: (tab, target) => navigated.push(plain(target)) },
      guard: { trustOrigin: () => {} },
    });
    const tab = {
      id: 'tab-2', closed: false, kind: 'web',
      url: 'https://pending.example/dir/page',
      pending: 'https://pending.example/dir/page',
      iframe: {
        contentWindow: {
          location: {
            href: 'http://app.example/sj/ctrl1/frame1/' +
              Y.urlCodec.encode('https://old.example/a/b'),
          },
        },
      },
    };
    const openerTab = { id: 'tab-1', closed: false,
      url: 'https://opener.example/start' };
    const handle = make(tab, openerTab, null, null);
    handle.location.assign('next');
    assert.equal(navigated.at(-1).url, 'https://old.example/a/next',
      'the standing document is the base while the load pends');
  });

  it('SBX-T7: a deleteCookies answer does not reach a document that replaced the asker', async () => {
    const listeners = {};
    const win = {
      crypto: webcrypto,
      addEventListener: (type, fn) => { listeners[type] = fn; },
    };
    const Y = load(win, [
      'common/config.js', 'common/permission-detail.js',
      'protocol/validators.js', 'protocol/ui-messages.js',
    ]);
    Y.url = {
      appOrigin: () => 'http://app.example',
      fromLocation: (href) => {
        const m = /\/internal\/([a-z]+)\.html$/.exec(new URL(href).pathname);
        return m ? { kind: 'internal', name: m[1] } : { kind: 'web' };
      },
    };
    load(win, ['container/bridge-internal.js']);
    const replies = [];
    const source = {
      location: { href: 'http://app.example/internal/settings.html' },
      document: { id: 'asking' },
      postMessage: (m) => replies.push(plain(m)),
    };
    let release;
    const tab = { closed: false, iframe: { contentWindow: source } };
    Y.createBridgeInternal({
      tabs: {
        getTabs: () => [tab],
      },
      submitText: () => {},
      newTab: () => {},
      settingsChanged: () => {},
      deleteCookies: () => new Promise((resolve) => { release = resolve; }),
    });
    const ask = (id) => listeners.message({
      origin: 'http://app.example',
      source,
      data: { type: 'yoroxy:deleteCookies', id, host: 'example.com' },
    });
    ask('req-1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    source.document = { id: 'replacement' };
    release(3);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(replies, [],
      'the replacement Settings document gets no answer');
    ask('req-2');
    await new Promise((resolve) => setTimeout(resolve, 0));
    release(5);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(replies, [
      { type: 'yoroxy:response', id: 'req-2', data: 5 },
    ], 'the asking document is answered');
  });

  it('SBX-T8: interacted origins seed only canonical http(s) origins', () => {
    const win = { crypto: webcrypto, addEventListener: () => {} };
    const Y = load(win, ['common/config.js', 'container/scramjet-patch.js']);
    Y.seedInteractedOrigins([
      'https://a.example', 'https://b.example/path', 'not a url',
      'http://c.example:8080', 'ftp://d.example', 42, null,
    ]);
    assert.deepEqual(plain(Y.dumpInteractedOrigins()),
      ['https://a.example', 'http://c.example:8080']);
  });
});
