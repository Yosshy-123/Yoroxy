/*
 * Links: target=_blank, modifier clicks, plain/self/hash/download/mailto
 * links, dynamically-created links, named targets, and the security-
 * relevant XSS-resistance of tab titles/links (T-70/T-71).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  tabsInfo,
  activeFrame,
  frameOf,
  waitForTabCount,
  waitForTabTitle,
  loadFixturePath,
  withShellTest,
} from '../support/shell.mjs';
import { assertStable } from '../support/stable.mjs';

/*
 * No real browser page opened, judged over a window rather than
 * at an instant: a real page opened by the click could still be
 * on its way when the shell tab it should have been is already
 * counted, so the flag must stay false while that window passes.
 */
const assertNoRealPage = (opened) => assertStable(opened, {
  windowMs: 400,
  expected: false,
  message: 'no real browser tab/window should ever open',
});

describe('new-window: links', () => {
  it('T-19: target=_blank opens a real link in a foreground shell tab, right after the opener', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { fixtureBase, context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('T-19', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#blank');
        await waitForTabCount(page, 2);
        let tabs = await tabsInfo(page);
        assert.ok(tabs[1].active, 'the new tab should be foreground');
        assert.equal(tabs[1].origin, 'link');
        await waitForTabTitle(page, 'Page 2');
        tabs = await tabsInfo(page);
        assert.equal(tabs[1].url, fixtureBase + '/p2');
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });

  it('T-20: Ctrl/Cmd-click and middle-click open a background tab, keeping the opener active', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('T-20', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#self', { modifiers: ['Control'] });
        await waitForTabCount(page, 2);
        let tabs = await tabsInfo(page);
        assert.ok(tabs[0].active, 'the opener tab should remain active');
        assert.equal(tabs[1].active, false);

        await frame.click('#self', { button: 'middle' });
        await waitForTabCount(page, 3);
        tabs = await tabsInfo(page);
        assert.ok(tabs[0].active);
        assert.equal(tabs[1].origin, 'link');
        assert.equal(tabs[2].origin, 'link');
        await assertNoRealPage(() => realPageOpened);

        // opener content must be unaffected by either background open
        const openerFrame = await frameOf(page, tabs[0].id);
        assert.equal(await openerFrame.textContent('h1'), 'Target Home');
      });
    });
  });

  it('T-21: Shift-click opens a foreground tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-21', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#self', { modifiers: ['Shift'] });
        await waitForTabCount(page, 2);
        const tabs = await tabsInfo(page);
        assert.ok(tabs[1].active);
      });
    });
  });

  it('T-25: a plain link with no target navigates the same tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-25', page, async () => {
        const frame = await activeFrame(page);
        await frame.click('#self');
        await waitForTabTitle(page, 'Page 2');
        assert.equal((await tabsInfo(page)).length, 1);
      });
    });
  });

  it('T-26: an in-page hash link scrolls without reloading or opening a tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-26', page, async () => {
        const frame = await activeFrame(page);
        await frame.evaluate(() => { window.__marker = 'same-doc'; });
        await frame.click('#hash');
        // A hash-only navigation's scroll happens synchronously/near-
        // instantly in Chromium; polling for it directly is both faster
        // and more precise than a blind delay.
        await frame.waitForFunction(() => scrollY > 50, null, { polling: 100 });
        const frameAfter = await activeFrame(page);
        assert.equal(await frameAfter.evaluate(() => window.__marker), 'same-doc');
        assert.ok(await frameAfter.evaluate(() => scrollY) > 50);
        assert.equal((await tabsInfo(page)).length, 1);
      });
    });
  });

  it('T-27: download and mailto links are left to native handling (no tab opened)', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-27', page, async () => {
        const frame = await activeFrame(page);
        const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
        downloadPromise.catch(() => {});
        await frame.click('#dl');
        const download = await downloadPromise;
        // The saved file itself, byte for byte: a download event
        // alone does not prove what landed on disk.
        assert.equal(download.suggestedFilename(), 'file.txt');
        const savedPath = await download.path();
        assert.ok(savedPath, 'the download was saved to a file');
        assert.deepEqual(fs.readFileSync(savedPath), Buffer.from('hi'),
          'the saved download is exactly the fixture file bytes');
        assert.equal((await tabsInfo(page)).length, 1);

        // Confirming "no tab" for an unhandled scheme has no positive DOM
        // condition to wait on, so poll the tab count: it must stay at 1
        // for the whole window in which a tab would have appeared.
        // The click itself must land: swallowing its failure would
        // let "no tab opened" pass on a click that never happened.
        await frame.click('#mailto');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 300,
          expected: 1,
          message: 'a mailto link must not open a tab',
        });
        assert.equal((await tabsInfo(page)).length, 1);

        // Positive control for the window above (an unproven
        // constant, see support/stable.mjs): the same page's
        // ordinary _blank link does open a tab, so the path the
        // mailto click would have taken was alive in this session.
        await frame.click('#blank');
        await waitForTabCount(page, 2);
      });
    });
  });

  it('T-30: links created dynamically (createElement and innerHTML) are still caught', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-30', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#dyn');
        await frame.click('#dynlink');
        await waitForTabCount(page, 2);

        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#dyn-inner');
        await frame.click('#innerlink');
        await waitForTabCount(page, 3);
      });
    });
  });

  it('T-31 / T-72: named targets reuse the same tab, and a closed name is not stale-reused', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-31_T-72', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#named'); // target="foo" -> new tab
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 3');

        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#named'); // same name -> reuse, not a 3rd tab
        // Confirming the count *stays* at 2 (no 3rd tab) has no positive
        // condition to wait on, so poll it unchanged over the window.
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 2,
          message: 'a named target must reuse its tab, not open another',
        });
        let tabs = await tabsInfo(page);
        assert.equal(tabs.length, 2);
        assert.ok(tabs[1].active);
        assert.equal(tabs[1].name, 'foo');

        // T-72: close the named tab, then click again — a *new* tab must
        // open; the name mapping of a closed tab is not reused.
        await page.click('.tab:nth-child(2) .tab-close');
        await waitForTabCount(page, 1);
        frame = await activeFrame(page);
        await frame.click('#named');
        await waitForTabCount(page, 2);
        tabs = await tabsInfo(page);
        assert.equal(tabs[1].name, 'foo');
        assert.ok(tabs[1].active);
      });
    });
  });

  it('T-31b: renaming a named tab moves the name; the new name reuses it and the old name opens fresh', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-31b', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#named'); // target="foo" -> new tab
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 3');
        const namedId = (await tabsInfo(page))[1].id;

        // The page in the named tab renames itself.
        frame = await activeFrame(page);
        await frame.evaluate(() => { window.name = 'baz'; });
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs().some((t) => t.name === 'baz'),
          null,
          { timeout: 15000, polling: 100 }
        );

        // A link to the new name reuses that same tab.
        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.evaluate(() => {
          const a = document.createElement('a');
          a.href = '/p2';
          a.target = 'baz';
          a.id = 'to-baz';
          a.textContent = 'to baz';
          document.body.appendChild(a);
        });
        await frame.click('#to-baz');
        await waitForTabTitle(page, 'Page 2');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 2,
          message: 'the renamed tab must be reused under its new name',
        });
        let tabs = await tabsInfo(page);
        assert.equal(tabs[1].id, namedId, 'the same tab was reused');
        assert.equal(tabs[1].name, 'baz');
        assert.ok(tabs[1].active);

        // The old name no longer resolves to it: target="foo" opens a
        // fresh tab instead of navigating the renamed one.
        await page.click('.tab:nth-child(1)');
        frame = await activeFrame(page);
        await frame.click('#named');
        await waitForTabCount(page, 3);
        tabs = await tabsInfo(page);
        const fresh = tabs.find((tab) => tab.name === 'foo');
        assert.ok(fresh, 'a fresh foo tab opened');
        assert.notEqual(fresh.id, namedId);
        assert.equal(tabs.find((tab) => tab.id === namedId).name, 'baz', 'the renamed tab keeps its name');
      });
    });
  });

  it('T-31c: a link targeting a named in-page iframe navigates that iframe, not a shell tab', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-31c', page, async () => {
        const frame = await activeFrame(page);
        const inner = () => frame.childFrames().find((child) => child.name() === 'inner');
        assert.ok(inner(), 'the named in-page iframe is present');
        assert.equal(await inner().textContent('h1'), 'Inner');

        await frame.click('#toframe'); // target="inner": the iframe in this page
        await inner().waitForSelector('h1:text-is("Page 2")', { timeout: 15000 });
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 1,
          message: 'a named in-page iframe target must not open a shell tab',
        });
        assert.equal(await frame.textContent('h1'), 'Target Home', 'the outer page did not navigate');
        assert.equal(await inner().textContent('h1'), 'Page 2');

        // Positive control for the window above (an unproven
        // constant, see support/stable.mjs): the same page's
        // target=_blank link does open a shell tab, so the tab-open
        // path was alive and the named target's silence was routing.
        await frame.click('#blank');
        await waitForTabCount(page, 2);
      });
    });
  });

  it('T-31d: a Ctrl-click named link claims the name, and window.name is the claimed name', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-31d', page, async () => {
        let frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => window.name), '',
          'an unclaimed tab reads an empty window.name, not the frame name');
        await frame.click('#named', { modifiers: ['Control'] });
        await waitForTabCount(page, 2);
        let tabs = await tabsInfo(page);
        assert.ok(tabs[0].active, 'the Ctrl-click tab stands in the background');
        assert.equal(tabs[1].name, 'foo', 'the background tab claims the name');

        // A plain click on the same named link reuses that tab.
        await frame.click('#named');
        await waitForTabTitle(page, 'Page 3');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 2,
          message: 'the claimed tab is reused, not duplicated',
        });
        tabs = await tabsInfo(page);
        assert.ok(tabs[1].active);
        frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => window.name), 'foo');

        // The page renaming itself moves the claim at once, and
        // the name survives a reload instead of becoming the
        // controller frame's random name.
        await frame.evaluate(() => {
          window.name = 'bar2';
          window.__marker = 'before-reload';
        });
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs().some((t) => t.name === 'bar2'),
          null,
          { timeout: 15000, polling: 100 }
        );
        await page.click('#reload-btn');
        await frame.waitForFunction(
          () => window.__marker === undefined &&
            document.querySelector('h1')?.textContent === 'Page 3',
          null,
          { timeout: 15000, polling: 100 }
        );
        frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => window.name), 'bar2');
        tabs = await tabsInfo(page);
        assert.equal(tabs[1].name, 'bar2');
      });
    });
  });

  it('T-104: setting handle.name after the tab closed does not claim the name', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-104', page, async () => {
        let frame = await activeFrame(page);
        await frame.click('#open-ret'); // window.__w is the handle to the new tab
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');

        // Close the opened tab, then rename through the stale handle. The
        // name must stay unclaimed: a later target="revived" link opens a
        // fresh tab instead of resolving to the closed one.
        await page.click('.tab:nth-child(2) .tab-close');
        await waitForTabCount(page, 1);
        frame = await activeFrame(page);
        await frame.evaluate(() => { window.__w.name = 'revived'; });
        await frame.evaluate(() => {
          const a = document.createElement('a');
          a.href = '/p3';
          a.target = 'revived';
          a.id = 'to-revived';
          a.textContent = 'to revived';
          document.body.appendChild(a);
        });
        await frame.click('#to-revived');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 3');
        const tabs = await tabsInfo(page);
        assert.equal(tabs[1].name, 'revived');
        assert.ok(tabs[1].active, 'the fresh tab is the one that opened');
      });
    });
  });

  it('T-31e: a name set before any opener group exists is claimed when the group is minted, and the opener facade is the full handle', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('T-31e', page, async () => {
        let frame = await activeFrame(page);
        // The user-opened tab names itself before it belongs to
        // any opener group, then opens a child: minting the
        // group for the child must claim the standing name, so
        // the child naming it reuses this tab.
        await frame.evaluate(() => { window.name = 'openername'; });
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getTabs()
            .some((t) => t.name === 'openername'),
          null, { timeout: 15000, polling: 100 });
        const openerId = (await tabsInfo(page))[0].id;
        await frame.click('#open-ret');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');
        frame = await activeFrame(page);
        // window.opener stands as a cross-origin WindowProxy:
        // name readable, location/focus/close present, and a
        // named reuse of the opener answers that same object.
        const shape = await frame.evaluate(() => ({
          name: window.opener && window.opener.name,
          focus: typeof (window.opener && window.opener.focus),
          close: typeof (window.opener && window.opener.close),
          location: typeof (window.opener && window.opener.location),
          postMessage: typeof (window.opener && window.opener.postMessage),
        }));
        assert.deepEqual(shape, {
          name: 'openername', focus: 'function', close: 'function',
          location: 'object', postMessage: 'function',
        }, 'the opener facade carries the full handle shape');
        await frame.evaluate(() => {
          const b = document.createElement('button');
          b.id = 'reuse-opener';
          b.textContent = 'reuse';
          b.onclick = () => {
            window.__reuse = window.open('/p3', 'openername');
            window.__reuseIsOpener = window.__reuse === window.opener;
          };
          document.body.appendChild(b);
        });
        await frame.click('#reuse-opener');
        await waitForTabTitle(page, 'Page 3');
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 400,
          expected: 2,
          message: 'naming the opener reuses its tab, not a duplicate',
        });
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].id, openerId);
        assert.ok(tabs[0].active, 'the reused opener tab came forward');
        await page.click('.tab:nth-child(2)');
        frame = await activeFrame(page);
        assert.equal(await frame.evaluate(() => window.__reuseIsOpener),
          true, 'the named reuse answers the opener facade itself');
        assert.equal(await frame.evaluate(
          () => typeof window.__reuse.focus), 'function',
          'the reuse result is a full handle, not the thin opener');
      });
    });
  });

  it('T-25b: a link whose click the page cancels with preventDefault opens nothing and navigates nowhere', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('T-25b', page, async () => {
        const frame = await activeFrame(page);
        // target=_blank, plain, and modifier clicks: the page cancels
        // every one, so no shell tab and no navigation may follow.
        await frame.click('#prevented-blank');
        await frame.click('#prevented-self');
        await frame.click('#prevented-blank', { modifiers: ['Control'] });
        await frame.click('#prevented-blank', { button: 'middle' });
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 600,
          expected: 1,
          message: 'a cancelled link click must not open a tab',
        });
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].title, 'Target Home', 'the opener did not navigate');
        assert.equal(await frame.textContent('h1'), 'Target Home');
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });

  it('T-70: a page that sets a script-injected, HTML-tag-shaped title is shown as inert text', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      let dialogFired = false;
      page.on('dialog', async (d) => {
        dialogFired = true;
        await d.dismiss();
      });
      await withFailureArtifacts('T-70', page, async () => {
        await loadFixturePath(page, fixtureBase, '/xss-title');
        const tabs = await tabsInfo(page);
        assert.equal(tabs[0].title, '<img src=x onerror=alert(1)>');
        const titleEl = await page.$('.tab.is-active .tab-title');
        assert.equal(await titleEl.evaluate((e) => e.children.length), 0, 'title must be plain text, not parsed HTML');
        assert.equal(dialogFired, false, 'onerror must never execute');
      });
    });
  });

  it('T-71: HTML-tag-shaped href/title attributes on a proxied page render as text, not markup', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-71', page, async () => {
        await loadFixturePath(page, fixtureBase, '/xss-favicon');
        const frame = await activeFrame(page);
        // the link's visible text must be the escaped/plain form, never
        // interpreted as a nested element
        const evilLink = await frame.$('#evil');
        assert.equal(await evilLink.evaluate((e) => e.children.length), 0);
        assert.match(await evilLink.getAttribute('title'), /<img src=x onerror=alert\(1\)>/);
      });
    });
  });

  it('NEW-T18: data:/blob:/about: spelled with tabs, newlines or leading C0 controls stay blocked', async () => {
    await withShellTest({ loadPath: '/' }, async (page, { context }) => {
      let realPageOpened = false;
      context.on('page', () => { realPageOpened = true; });
      await withFailureArtifacts('NEW-T18', page, async () => {
        const frame = await activeFrame(page);
        // The URL parser strips tabs and newlines anywhere in the
        // value and leading C0 controls and spaces, so each of these
        // names the scheme it is spelled around.
        await frame.evaluate(() => {
          const hrefs = [
            '\u0001data:text/html,<title>evil</title>',
            'da\tta:text/html,<title>evil</title>',
            '\n blob:https://example.com/00000000-0000-0000-0000-000000000000',
            '\u0002about:blank',
          ];
          hrefs.forEach((href, i) => {
            const a = document.createElement('a');
            a.id = 'obfuscated-' + i;
            a.setAttribute('href', href);
            a.target = '_blank';
            a.textContent = 'obfuscated ' + i;
            document.body.appendChild(a);
          });
          ['\u0001about:blank', 'ab\nout:blank'].forEach((action, i) => {
            const form = document.createElement('form');
            form.setAttribute('action', action);
            form.target = '_blank';
            const button = document.createElement('button');
            button.id = 'obfuscated-form-' + i;
            button.type = 'submit';
            button.textContent = 'submit ' + i;
            form.appendChild(button);
            document.body.appendChild(form);
          });
          const opener = document.createElement('button');
          opener.id = 'obfuscated-open';
          opener.textContent = 'open';
          opener.addEventListener('click', () => {
            window.__openData = window.open('\u0001data:text/html,<title>evil</title>');
            window.__openBlank = window.open('\u0001about:blank');
          });
          document.body.appendChild(opener);
        });
        for (let i = 0; i < 4; i++) await frame.click('#obfuscated-' + i);
        for (let i = 0; i < 2; i++) await frame.click('#obfuscated-form-' + i);
        await assertStable(async () => (await tabsInfo(page)).length, {
          windowMs: 600,
          expected: 1,
          message: 'an obfuscated data:/blob:/about: link or form must not open a tab',
        });
        assert.equal(await frame.textContent('h1'), 'Target Home', 'the opener did not navigate');
        await assertNoRealPage(() => realPageOpened);

        // window.open reads the same spellings the same way: the
        // data: URL is refused, about:blank opens a blank shell tab.
        await frame.click('#obfuscated-open');
        await waitForTabCount(page, 2);
        assert.equal(await frame.evaluate(() => window.__openData), null);
        assert.equal(await frame.evaluate(() => typeof window.__openBlank), 'object');
        const tabs = await tabsInfo(page);
        assert.ok(tabs.some((t) => t.kind === 'blank' || t.url === 'about:blank'));
        await assertNoRealPage(() => realPageOpened);
      });
    });
  });
});
