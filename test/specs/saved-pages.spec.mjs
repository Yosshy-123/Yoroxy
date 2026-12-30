/*
 * The opt-in saved pages and the address-bar signals around them:
 *
 *   SAVED-T1 bookmark and closed-tab suggestions appear while
 *            their features are on; with bookmarks off the star
 *            stores nothing; a saved session past the tab limit
 *            restores what fits and keeps the rest saved; a
 *            restored tab that lands on the error page keeps its
 *            saved entry until it is taken elsewhere or closed,
 *            a redirect-then-error tab's Reload retry included.
 *   SAVED-T2 closing a tab offers Undo, which restores the tab.
 *   SAVED-T3 an http page reads as not secure, and a fragment in
 *            the address is marked readable in the proxied address.
 *   SAVED-T4 History rows reopen a restricted closed tab and
 *            session tab under their restrictions.
 *   SAVED-T5 opening one restricted closed-tab row keeps the
 *            unopened remainder of a partial session restore
 *            saved, and its error landing joins no session.
 *   SAVED-T6 a saved tab whose creation fails at boot keeps
 *            its place in the unopened remainder's order.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import {
  activeFrame,
  loadFixturePath,
  seedSavedSession,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('saved pages and address signals', () => {
  it('SAVED-T1: bookmarks suggest while on and store nothing while off; closed tabs suggest while on', async () => {
    await withShellTest(
      { injected: true, settingsOverrides: { features: { bookmarks: true, closedTabs: true } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T1', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await page.waitForSelector('#toasts .toast');
          assert.match(await page.textContent('#toasts'), /Bookmarked/);

          const stored = await page.evaluate(
            () => JSON.parse(localStorage.getItem('yoroxy:bookmarks') || '[]'),
          );
          assert.equal(stored.length, 1, 'the bookmark is stored');

          // Typing part of the host suggests the bookmark, named as
          // one, and choosing it navigates.
          await page.click('#address');
          await page.fill('#address', '127.0.0.1');
          await page.waitForSelector('#suggestions .suggestion');
          const suggestion = await page.textContent('#suggestions');
          assert.match(suggestion, /Bookmark/);
          await page.press('#address', 'ArrowDown');
          await page.press('#address', 'Enter');
          await page.waitForFunction(
            () => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && tab.kind === 'web' && tab.loadState !== 'loading';
            },
            null,
            { timeout: 15000, polling: 100 },
          );

          // A closed tab suggests by its address, named as a
          // closed tab: open /p2 in its own tab (no open tab's
          // history holds it, so the closed-tab source is the one
          // that can offer it), close it, and type part of it.
          const tabsBefore = (await tabsInfo(page)).length;
          await page.click('#new-tab-btn');
          await waitForTabCount(page, tabsBefore + 1);
          await typeAddress(page, `${fixtureBase}/p2`);
          await page.waitForFunction(
            (want) => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && tab.kind === 'web' && tab.loadState !== 'loading' &&
                tab.url === want;
            },
            `${fixtureBase}/p2`,
            { timeout: 15000, polling: 100 },
          );
          await page.locator('.tab .tab-close').last().click();
          await waitForTabCount(page, tabsBefore);
          const closedStored = await page.evaluate(
            () => JSON.parse(localStorage.getItem('yoroxy:closed-tabs') || '[]'),
          );
          assert.ok(
            closedStored.some((entry) => entry.url === `${fixtureBase}/p2`),
            'the closed tab is stored while the feature is on',
          );
          await page.click('#address');
          await page.fill('#address', 'p2');
          await page.waitForSelector('#suggestions .suggestion');
          assert.match(await page.textContent('#suggestions'), /Closed tab/);

          // A URL prefix matches an open tab's history entry by
          // its address, not only by its title.
          await loadFixturePath(page, fixtureBase, '/p3');
          await page.click('#address');
          await page.fill('#address', `${fixtureBase}/p3`);
          await page.waitForSelector('#suggestions .suggestion');
          assert.match(await page.textContent('#suggestions'), /Open tab history/);
        });
      },
    );

    // With the feature off (the default), the star stores nothing.
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T1-off', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#bookmark-btn');
        await page.waitForSelector('#toasts .toast');
        assert.match(await page.textContent('#toasts'), /Bookmarks are off/);
        const stored = await page.evaluate(() => localStorage.getItem('yoroxy:bookmarks'));
        assert.equal(stored, null, 'nothing is stored while off');
      });
    });

    // A saved session past the tab limit: the shell restores
    // what fits by itself, says so, and the tab that did not
    // open stays in the saved session after the debounced save
    // of the opened tabs - it is not overwritten away.
    await withShellTest(
      {
        settingsOverrides: { maxTabs: 5, features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = [1, 2, 3, 4, 5, 6].map((n) => ({
            url: `${fixtureBase}/?saved=${n}`,
            title: `Saved ${n}`,
            pinned: false,
          }));
          await seedSavedSession(context, tabs);
        },
      },
      async (page) => {
        await withFailureArtifacts('SAVED-T1-session-overflow', page, async () => {
          await waitForTabCount(page, 5);
          await page.waitForSelector('#toasts .toast');
          assert.match(await page.textContent('#toasts'),
            /Restored 5 of 6 saved tab\(s\); 1 could not be opened/);
          assert.match(await page.textContent('#toasts'),
            /remain in the saved session/);
          // Pinning an open tab changes the stored form, so a
          // stored pin proves a save ran after the partial
          // restore (a save whose stored form already stands
          // keeps its saved-at time, so the time alone cannot
          // prove one ran); that save of the five open tabs
          // must still carry the sixth.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.setPinned(tabs.getTabs()[0].id, true);
          });
          await page.waitForFunction(
            () => {
              const stored = JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null');
              return stored &&
                stored.tabs.some((tab) => tab.pinned === true);
            },
            null,
            { timeout: 15000, polling: 100 },
          );
          const stored = await page.evaluate(
            () => JSON.parse(localStorage.getItem('yoroxy:session') || 'null'),
          );
          assert.ok(stored, 'the saved session still stands');
          assert.equal(stored.tabs.length, 6,
            'the tab past the limit was not overwritten away');
          assert.match(stored.tabs[5].url, /saved=6/,
            'the unopened tab is the one kept');
        });
      },
    );

    // A saved session tab under sandbox restrictions restores
    // under them, and the save that follows keeps them stored:
    // session restore must not upgrade a restricted tab. A
    // restrictions field in a form this version does not write
    // restores nothing and stands unreadable, never an
    // unrestricted tab in its place.
    await withShellTest(
      {
        settingsOverrides: { features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = [{
            url: `${fixtureBase}/p2`,
            title: 'Restricted',
            pinned: false,
            sandboxRestrictions: [['allow-scripts', 'allow-popups']],
          }];
          await seedSavedSession(context, tabs);
        },
      },
      async (page) => {
        await withFailureArtifacts('SAVED-T1-session-restricted',
          page, async () => {
            await waitForTabCount(page, 1);
            const restrictions = await page.evaluate(() =>
              window.Yoroxy.shell.tabs.getActive()
                .sandboxRestrictions);
            assert.deepEqual(restrictions,
              [['allow-scripts', 'allow-popups']],
              'the restored tab keeps its sandbox restrictions');
            // As in the overflow case above, the pin is what
            // proves the following save ran.
            await page.evaluate(() => {
              const tabs = window.Yoroxy.shell.tabs;
              tabs.setPinned(tabs.getTabs()[0].id, true);
            });
            await page.waitForFunction(
              () => {
                const stored = JSON.parse(
                  localStorage.getItem('yoroxy:session') || 'null');
                return stored && stored.tabs.length === 1 &&
                  stored.tabs[0].pinned === true;
              },
              null,
              { timeout: 15000, polling: 100 },
            );
            const stored = await page.evaluate(
              () => JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null'));
            assert.deepEqual(stored.tabs[0].sandboxRestrictions,
              [['allow-scripts', 'allow-popups']],
              'the following save keeps the restrictions stored');
          });
      },
    );
    await withShellTest(
      {
        settingsOverrides: { features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = [{
            url: `${fixtureBase}/p2`,
            title: 'Malformed',
            pinned: false,
            sandboxRestrictions: [['Allow Scripts']],
          }];
          await seedSavedSession(context, tabs);
        },
      },
      async (page) => {
        await withFailureArtifacts('SAVED-T1-session-malformed',
          page, async () => {
            await waitForTabCount(page, 1);
            const active = await page.evaluate(() => {
              const t = window.Yoroxy.shell.tabs.getActive();
              return { kind: t.kind, url: t.url,
                restrictions: t.sandboxRestrictions };
            });
            assert.notEqual(active.url, undefined);
            assert.equal(active.restrictions, null,
              'no unrestricted tab stands in its place');
            assert.ok(!String(active.url).endsWith('/p2'),
              'the malformed entry was not restored');
            // A refused save writes nothing, so no stored form
            // can prove one was attempted: count the attempts
            // at the store boundary instead. Opening a tab is
            // a tab change, so a save is scheduled; the count
            // moving is the debounced save reaching the store
            // and being refused there.
            const before = await page.evaluate(() => {
              window.__sessionSaveAttempts = 0;
              const settings = window.Yoroxy.settings;
              const saveSession = settings.saveSession;
              settings.saveSession = function (...args) {
                window.__sessionSaveAttempts++;
                return saveSession.apply(this, args);
              };
              return localStorage.getItem('yoroxy:session');
            });
            await page.click('#new-tab-btn');
            await page.waitForFunction(
              () => window.__sessionSaveAttempts > 0,
              null,
              { timeout: 15000, polling: 100 },
            );
            const stored = await page.evaluate(
              () => localStorage.getItem('yoroxy:session'));
            assert.equal(stored, before,
              'the unreadable session stands as stored');
          });
      },
    );

    // A restored tab whose address is unreachable lands on the
    // error page: its saved entry stays in the session through
    // the saves that follow, so a temporary failure does not
    // lose the tab for good. Taking the tab elsewhere drops
    // the entry.
    const unreachable = 'http://127.0.0.1:9/';
    await withShellTest(
      {
        settingsOverrides: { features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          await seedSavedSession(context, [
            { url: unreachable, title: 'Saved unreachable', pinned: false },
            { url: `${fixtureBase}/?saved=ok`, title: 'Saved ok', pinned: false },
          ]);
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T1-session-error', page, async () => {
          await waitForTabCount(page, 2);
          await page.waitForFunction(
            () => {
              const tabs = window.Yoroxy.shell.tabs.getTabs();
              return tabs[0].internalName === 'error' &&
                tabs[1].kind === 'web' && tabs[1].loadState === 'loaded';
            },
            null,
            { timeout: 15000, polling: 100 },
          );
          // A save after the error landing must still carry
          // the unreachable tab, as the active one. Pinning it
          // changes the stored form, so the save that carries
          // the pin is one that ran after the landing; a save
          // whose stored form already stands keeps its saved-at
          // time, so the time alone cannot prove a save ran.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.setPinned(tabs.getTabs()[0].id, true);
          });
          await page.waitForFunction(
            () => {
              const stored = JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null');
              const active = stored &&
                stored.tabs[stored.activeIndex];
              return stored && stored.tabs.length === 2 &&
                active && active.url === 'http://127.0.0.1:9/' &&
                active.pinned === true;
            },
            null,
            { timeout: 15000, polling: 100 },
          );
          // Taken elsewhere, the kept entry is dropped: the
          // next save holds the destination, not the address
          // that failed.
          await typeAddress(page, `${fixtureBase}/p2`);
          await page.waitForFunction(
            (want) => {
              const stored = JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null');
              return stored &&
                stored.tabs.some((tab) => tab.url === want) &&
                !stored.tabs.some(
                  (tab) => tab.url === 'http://127.0.0.1:9/');
            },
            `${fixtureBase}/p2`,
            { timeout: 15000, polling: 100 },
          );
        });
      },
    );

    // Closing the error-standing restored tab drops its entry
    // too: with no other tab saved, the session goes away.
    await withShellTest(
      {
        settingsOverrides: { features: { sessionRestore: true } },
        beforeShell: (context) => seedSavedSession(context, [
          { url: unreachable, title: 'Saved unreachable', pinned: false },
        ]),
      },
      async (page) => {
        await withFailureArtifacts('SAVED-T1-session-error-close', page, async () => {
          await waitForTabCount(page, 1);
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getTabs()[0]
              .internalName === 'error',
            null,
            { timeout: 15000, polling: 100 },
          );
          // As above, the pin is what proves a save ran after
          // the landing and still carried the entry; the
          // saved-at time does not move for an unchanged form.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.setPinned(tabs.getTabs()[0].id, true);
          });
          await page.waitForFunction(
            () => {
              const stored = JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null');
              return stored && stored.tabs.length === 1 &&
                stored.tabs[0].url === 'http://127.0.0.1:9/' &&
                stored.tabs[0].pinned === true;
            },
            null,
            { timeout: 15000, polling: 100 },
          );
          // A pinned tab has no close button; close it as the
          // tab menu's Close tab does.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getTabs()[0].id);
          });
          await page.waitForFunction(
            () => localStorage.getItem('yoroxy:session') === null,
            null,
            { timeout: 15000, polling: 100 },
          );
        });
      },
    );

    // A restored address that redirects to an unreachable one
    // lands on the error page with the redirect target as the
    // tab's address, so Reload retries that target, not the
    // saved address. Failing again keeps the saved entry: the
    // retry is judged where it lands, not by its destination
    // differing from the saved address.
    await withShellTest(
      {
        settingsOverrides: { features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          await seedSavedSession(context, [
            { url: `${fixtureBase}/redirect-unreachable`,
              title: 'Saved redirect', pinned: false },
          ]);
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T1-session-error-redirect', page, async () => {
          const savedUrl = `${fixtureBase}/redirect-unreachable`;
          await waitForTabCount(page, 1);
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getTabs()[0]
              .internalName === 'error',
            null,
            { timeout: 15000, polling: 100 },
          );
          // The pin proves a save ran after the landing (an
          // unchanged form keeps its saved-at time) and still
          // carried the saved address.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.setPinned(tabs.getTabs()[0].id, true);
          });
          await page.waitForFunction(
            (url) => {
              const stored = JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null');
              return stored && stored.tabs.length === 1 &&
                stored.tabs[0].url === url &&
                stored.tabs[0].pinned === true;
            },
            savedUrl,
            { timeout: 15000, polling: 100 },
          );
          const errorFrame = await activeFrame(page);
          await errorFrame.click('#reload');
          await page.waitForFunction(
            () => window.Yoroxy.shell.tabs.getTabs()[0]
              .internalName === 'error',
            null,
            { timeout: 15000, polling: 100 },
          );
          // Unpinning forces a save whose stored form
          // differs from the pinned one above: it can only
          // stand with the saved address once the retry has
          // landed on the error page again and the save
          // after that landing has carried the entry.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.setPinned(tabs.getTabs()[0].id, false);
          });
          await page.waitForFunction(
            (url) => {
              const tab = window.Yoroxy.shell.tabs.getTabs()[0];
              const stored = JSON.parse(
                localStorage.getItem('yoroxy:session') || 'null');
              return tab.internalName === 'error' && stored &&
                stored.tabs.length === 1 &&
                stored.tabs[0].url === url &&
                stored.tabs[0].pinned === false;
            },
            savedUrl,
            { timeout: 15000, polling: 100 },
          );
        });
      },
    );
  });

  it('SAVED-T2: closing a tab offers Undo, which restores it', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 2);
        const before = await tabsInfo(page);
        const fixtureTab = before.find((t) => t.kind === 'web');
        assert.ok(fixtureTab, 'the fixture tab exists');

        await page.locator('.tab').first().click();
        await page.locator('.tab .tab-close').first().click();
        await waitForTabCount(page, 1);
        await page.waitForSelector('#toasts .toast');
        assert.match(await page.textContent('#toasts'), /1 tab closed\. Undo restores it\./);
        await page.click('.toast-action');
        await waitForTabCount(page, 2);
        const after = await tabsInfo(page);
        assert.ok(
          after.some((t) => t.kind === 'web' && t.url === fixtureTab.url),
          'the closed tab is back at its address',
        );
      });
    });
  });

  it('SAVED-T3: http reads as not secure and a fragment is marked readable', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T3', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        const site = await page.ui.evaluate(() => {
          const btn = document.getElementById('site-btn');
          return { label: btn.getAttribute('aria-label'), cls: btn.className };
        });
        assert.match(site.label, /not secure/, 'the http site button says so');
        assert.match(site.cls, /is-http/);

        await typeAddress(page, `${fixtureBase}/#section`);
        await page.ui.waitForFunction(
          () => document.getElementById('site-btn').classList.contains('has-fragment'),
          null,
          { timeout: 15000, polling: 100 },
        );
        const frame = await activeFrame(page);
        assert.ok(frame, 'the tab is still there');
        const label = await page.ui.evaluate(
          () => document.getElementById('site-btn').getAttribute('aria-label'),
        );
        assert.match(label, /after # is readable/, 'the fragment is named on the site button');
        const toasts = await page.textContent('#toasts');
        assert.match(toasts, /after # is readable/, 'the fragment notice is shown');
      });
    });
  });

  it('SAVED-T4: History rows reopen a restricted closed tab and session tab under their restrictions', async () => {
    await withShellTest(
      { injected: true,
        settingsOverrides: { features: { closedTabs: true,
          sessionRestore: true } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T4', page, async () => {
          await page.evaluate((base) => {
            localStorage.setItem('yoroxy:closed-tabs', JSON.stringify([{
              url: base + '/p2', title: 'Closed restricted', at: 1,
              sandboxRestrictions: [['allow-scripts']],
            }]));
            localStorage.setItem('yoroxy:session', JSON.stringify({
              tabs: [{
                url: base + '/p3', title: 'Session restricted',
                pinned: false,
                sandboxRestrictions: [['allow-scripts', 'allow-popups']],
              }],
              activeIndex: 0, at: 1,
            }));
          }, fixtureBase);
          await typeAddress(page, 'yoroxy://history');
          await page.waitForFunction(() => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.url === 'yoroxy://history' &&
              t.loadState !== 'loading';
          }, null, { timeout: 15000, polling: 100 });
          const frame = await activeFrame(page);
          // The session row first: opening tabs saves the
          // standing session over the planted one.
          await frame.waitForSelector('#session-list .saved-title');
          assert.equal(await frame.evaluate(() =>
            document.querySelector('#session-list .saved-title')
              .getAttribute('href')), '#',
          'no goto hand-off a drag or copy could reopen ' +
          'unrestricted');
          await frame.click('#session-list .saved-title');
          await page.waitForFunction(() => {
            const tabs = window.Yoroxy.shell.tabs.getTabs();
            return tabs.some((t) => t.url.endsWith('/p3') &&
              JSON.stringify(t.sandboxRestrictions) ===
                '[["allow-scripts","allow-popups"]]');
          }, null, { timeout: 15000, polling: 100 });
          await typeAddress(page, 'yoroxy://history');
          await page.waitForFunction(() => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.url === 'yoroxy://history' &&
              t.loadState !== 'loading';
          }, null, { timeout: 15000, polling: 100 });
          const frame2 = await activeFrame(page);
          await frame2.waitForSelector('#closed-list .saved-title');
          assert.equal(await frame2.evaluate(() =>
            document.querySelector('#closed-list .saved-title')
              .getAttribute('href')), '#');
          await frame2.click('#closed-list .saved-title');
          await page.waitForFunction(() => {
            const tabs = window.Yoroxy.shell.tabs.getTabs();
            return tabs.some((t) => t.url.endsWith('/p2') &&
              JSON.stringify(t.sandboxRestrictions) ===
                '[["allow-scripts"]]');
          }, null, { timeout: 15000, polling: 100 });
        });
      },
    );
  });
  it('SAVED-T5: one restricted row open keeps the unopened remainder saved', async () => {
    await withShellTest(
      {
        settingsOverrides: { maxTabs: 5, features: {
          closedTabs: true, sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = [1, 2, 3, 4, 5, 6].map((n) => ({
            url: `${fixtureBase}/?saved=${n}`,
            title: `Saved ${n}`,
            pinned: false,
          }));
          await seedSavedSession(context, tabs);
          await context.addInitScript(() => {
            if (window === window.top &&
                window.location.pathname === '/container.html') {
              localStorage.setItem('yoroxy:closed-tabs',
                JSON.stringify([{
                  url: 'http://127.0.0.1:9/',
                  title: 'Closed unreachable', at: 1,
                  sandboxRestrictions: [['allow-scripts']],
                }]));
            }
          });
        },
      },
      async (page) => {
        await withFailureArtifacts('SAVED-T5', page, async () => {
          // Five of six restore; the sixth is the unopened
          // remainder. Closing one tab makes room, and opening
          // the restricted closed-tab row - which lands on the
          // error page - is a single open, not a session
          // restore: the remainder stays saved and the failed
          // address does not join the saved session.
          await waitForTabCount(page, 5);
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.close(tabs.getTabs()[0].id);
          });
          await waitForTabCount(page, 4);
          await typeAddress(page, 'yoroxy://history');
          await page.waitForFunction(() => {
            const t = window.Yoroxy.shell.tabs.getActive();
            return t && t.url === 'yoroxy://history' &&
              t.loadState !== 'loading';
          }, null, { timeout: 15000, polling: 100 });
          const frame = await activeFrame(page);
          await frame.locator('#closed-list .saved-title',
            { hasText: 'Closed unreachable' }).click();
          await page.waitForFunction(() => {
            const tabs = window.Yoroxy.shell.tabs.getTabs();
            return tabs.some((t) => t.internalName === 'error' &&
              JSON.stringify(t.sandboxRestrictions) ===
                '[["allow-scripts"]]');
          }, null, { timeout: 15000, polling: 100 });
          // Pinning a restored tab proves a save ran after the
          // error landing.
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            const tab = tabs.getTabs().find(
              (t) => t.url.includes('saved='));
            tabs.setPinned(tab.id, true);
          });
          await page.waitForFunction(() => {
            const stored = JSON.parse(
              localStorage.getItem('yoroxy:session') || 'null');
            return stored && stored.tabs.some((t) => t.pinned);
          }, null, { timeout: 15000, polling: 100 });
          const stored = await page.evaluate(() => JSON.parse(
            localStorage.getItem('yoroxy:session') || 'null'));
          const urls = stored.tabs.map((t) => t.url);
          assert.ok(urls.some((u) => u.includes('saved=6')),
            'the unopened remainder is still saved: ' + urls);
          assert.ok(!urls.some((u) => u.includes('127.0.0.1:9')),
            'the closed-tab row did not join the session: ' + urls);
        });
      },
    );
  });

  it('SAVED-T6: a boot creation failure keeps the remainder in saved order', async () => {
    await withShellTest(
      {
        settingsOverrides: { maxTabs: 5,
          features: { sessionRestore: true } },
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = [1, 2, 3, 4, 5, 6].map((n) => ({
            url: `${fixtureBase}/?saved=${n}`,
            title: `Saved ${n}`,
            pinned: false,
          }));
          await seedSavedSession(context, tabs);
          // Creating the second saved tab throws, as a creation
          // failure at boot can: the trap stands on the shell
          // object the container publishes before it restores.
          await context.addInitScript(() => {
            if (window !== window.top ||
                window.location.pathname !== '/container.html') return;
            let namespace;
            Object.defineProperty(window, 'Yoroxy', {
              configurable: true,
              get: () => namespace,
              set: (value) => {
                namespace = value;
                if (!value ||
                    Object.getOwnPropertyDescriptor(value, 'shell')) {
                  return;
                }
                let shell;
                Object.defineProperty(value, 'shell', {
                  configurable: true,
                  get: () => shell,
                  set: (next) => {
                    shell = next;
                    const createTab = next.tabs.createTab;
                    next.tabs.createTab = (opts) => {
                      if (opts && opts.target &&
                          String(opts.target.url).includes('saved=2')) {
                        throw new Error('creation failed');
                      }
                      return createTab(opts);
                    };
                  },
                });
              },
            });
          });
        },
      },
      async (page) => {
        await withFailureArtifacts('SAVED-T6', page, async () => {
          await waitForTabCount(page, 4);
          await page.waitForSelector('#toasts .toast');
          assert.match(await page.textContent('#toasts'),
            /Restored 4 of 6 saved tab\(s\); 2 could not be opened/);
          await page.evaluate(() => {
            const tabs = window.Yoroxy.shell.tabs;
            tabs.setPinned(tabs.getTabs()[0].id, true);
          });
          await page.waitForFunction(() => {
            const stored = JSON.parse(
              localStorage.getItem('yoroxy:session') || 'null');
            return stored && stored.tabs.length === 6 &&
              stored.tabs.some((t) => t.pinned);
          }, null, { timeout: 15000, polling: 100 });
          const stored = await page.evaluate(() => JSON.parse(
            localStorage.getItem('yoroxy:session') || 'null'));
          const urls = stored.tabs.map((t) => t.url);
          assert.ok(urls[4].includes('saved=2') &&
            urls[5].includes('saved=6'),
          'the failed tab keeps its place ahead of the tab ' +
            'past the limit: ' + urls);
        });
      },
    );
  });

});
