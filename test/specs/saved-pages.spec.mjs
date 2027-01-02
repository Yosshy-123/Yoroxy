/*
 * The saved pages and the address-bar signals around them:
 *
 *   SAVED-T1 bookmark and closed-tab suggestions appear, the
 *            lists being always kept; a
 *            restored tab that lands on the error page keeps its
 *            saved entry until it is taken elsewhere or closed,
 *            a redirect-then-error tab's Reload retry included.
 *   SAVED-T2 a closed tab reopens with Alt+Shift+T, silently,
 *            and copying its address is silent too.
 *   SAVED-T3 an http page reads as not secure, and a fragment in
 *            the address is marked readable in the proxied address.
 *   SAVED-T4 History rows reopen a restricted closed tab and
 *            session tab under their restrictions.
 *   SAVED-T5 opening one restricted closed-tab row keeps the
 *            unopened remainder of a partial session restore
 *            saved, and its error landing joins no session.
 *   SAVED-T6 a saved tab whose creation fails at boot stands
 *            in the unopened remainder.
 *   SAVED-T7 the bookmarks bar: the star adds to it silently
 *            and removes with an undo, a click opens in this
 *            tab and middle/modifier-click in a new one, the
 *            right-click menu opens, edits (a refused edit
 *            keeps its draft, Escape closes the form from
 *            wherever focus stands) and deletes (with undo),
 *            a long press opens an item's menu and an
 *            overflow row's menu without opening the
 *            bookmark, the item menu keys are strict about
 *            modifiers and a modified Enter in the edit form
 *            saves nothing, the
 *            arrows move along it and through >>, focus
 *            survives re-renders and resizes (a menu whose
 *            target a resize hides closes onto >>, never the
 *            body), what does not fit stands behind >> in both
 *            layouts, a stale menu does not stand over a
 *            changed list while a stale edit form stands with
 *            its draft named as gone, a folder id spelled
 *            like a sentinel ('keep', '__overflow') is a
 *            folder like any other, a panel whose anchor a
 *            resize hides closes onto a standing control, an
 *            undo toast does not
 *            stand stale over a re-added bookmark or stack
 *            over its own repeat, and an unreadable saved list
 *            refuses the bar and the star by name in the form.
 *   SAVED-T8 a long press whose menu or target goes before
 *            the timer fires opens nothing: the bar rebuilt
 *            under the press, the bookmark removed, a
 *            permission prompt standing, or the overflow menu
 *            closed by Escape; and the release suppression a
 *            row long press arms at document level.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { assertStable } from '../support/stable.mjs';
import {
  activeFrame,
  contextMenuOpen,
  loadFixturePath,
  seedSavedSession,
  tabsInfo,
  typeAddress,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

describe('saved pages and address signals', () => {
  it('SAVED-T1: bookmarks and closed tabs are always kept and suggest', async () => {
    await withShellTest(
      { injected: true },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T1', page, async () => {
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');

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
            'the closed tab is stored',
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

    // No setting touched at all: the star stores, there being
    // no switch to turn on first.
    await withShellTest({ injected: true }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('SAVED-T1-default', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#bookmark-btn');
        const stored = await page.evaluate(
          () => JSON.parse(localStorage.getItem('yoroxy:bookmarks') || '[]'));
        assert.equal(stored.length, 1, 'stored with no switch touched');
      });
    });

    // A saved session tab under sandbox restrictions restores
    // under them, and the save that follows keeps them stored:
    // session restore must not upgrade a restricted tab. A
    // restrictions field in a form this version does not write
    // restores nothing and stands unreadable, never an
    // unrestricted tab in its place.
    await withShellTest(
      {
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

  it('SAVED-T2: a closed tab reopens with Alt+Shift+T, with no toast; copying its address is silent', async () => {
    await withShellTest({ injected: true }, async (page, { fixtureBase, context, appBase }) => {
      await withFailureArtifacts('SAVED-T2', page, async () => {
        await loadFixturePath(page, fixtureBase, '/');
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 2);
        const before = await tabsInfo(page);
        const fixtureTab = before.find((t) => t.kind === 'web');
        assert.ok(fixtureTab, 'the fixture tab exists');

        // Silence is the toast elements' absence held over a
        // window, not an empty text read once: a toast that
        // arrived late, or stood with no text, fails here.
        const assertNoToasts = (message) => assertStable(
          () => page.ui.evaluate(() =>
            document.querySelectorAll('#toasts .toast').length),
          { windowMs: 600, expected: 0, message });
        await page.locator('.tab').first().click();
        await page.locator('.tab .tab-close').first().click();
        await waitForTabCount(page, 1);
        await assertNoToasts('closing a tab shows no toast');
        await page.keyboard.press('Alt+Shift+t');
        await waitForTabCount(page, 2);
        const after = await tabsInfo(page);
        assert.ok(
          after.some((t) => t.kind === 'web' && t.url === fixtureTab.url),
          'the closed tab is back at its address',
        );
        await assertNoToasts('reopening a tab shows no toast');

        // Copying the address succeeds in silence: the
        // clipboard holds the whole address and no success
        // toast stands over it.
        await context.grantPermissions(
          ['clipboard-read', 'clipboard-write'], { origin: appBase });
        await page.click('#site-btn');
        await page.waitForSelector('#site-panel:not([hidden])');
        await page.ui.evaluate(() => {
          [...document.querySelectorAll('#site-panel button')]
            .find((b) => b.textContent.includes('Copy address'))
            .click();
        });
        await page.waitForFunction(
          async (want) =>
            await navigator.clipboard.readText() === want,
          fixtureTab.url,
          { timeout: 15000, polling: 100 },
        );
        await assertNoToasts('copying the address shows no toast');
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
      { injected: true },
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
          assert.equal(await frame.evaluate(() => {
            const title = document.querySelector(
              '#session-list .saved-title');
            return title.tagName + ':' +
              title.getAttribute('href');
          }), 'BUTTON:null',
          'no goto hand-off a drag or copy could reopen ' +
          'unrestricted, and no link to nowhere either');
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
          assert.equal(await frame2.evaluate(() => {
            const title = document.querySelector(
              '#closed-list .saved-title');
            return title.tagName + ':' +
              title.getAttribute('href');
          }), 'BUTTON:null');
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
        beforeShell: async (context, { fixtureBase }) => {
          const tabs = [1, 2, 3, 4, 5, 6].map((n) => ({
            url: `${fixtureBase}/?saved=${n}`,
            title: `Saved ${n}`,
            pinned: false,
          }));
          await seedSavedSession(context, tabs);
          // The sixth saved tab cannot be created at boot, so
          // it stands as the unopened remainder (the trap
          // SAVED-T6 uses, on the shell object the container
          // publishes before it restores).
          await context.addInitScript(() => {
            if (window !== window.top ||
                window.location.pathname !== '/container.html') return;
            localStorage.setItem('yoroxy:closed-tabs',
              JSON.stringify([{
                url: 'http://127.0.0.1:9/',
                title: 'Closed unreachable', at: 1,
                sandboxRestrictions: [['allow-scripts']],
              }]));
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
                          String(opts.target.url).includes('saved=6')) {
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
        await withFailureArtifacts('SAVED-T5', page, async () => {
          // Five of six restore; the sixth could not be
          // created and is the unopened remainder. Opening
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
          await waitForTabCount(page, 5);
          await page.waitForSelector('#toasts .toast');
          assert.match(await page.textContent('#toasts'),
            /Restored 5 of 6 saved tab\(s\); 1 could not be opened/);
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
          assert.ok(urls[5].includes('saved=2'),
          'the failed tab stands in the remainder after the ' +
            'opened tabs: ' + urls);
        });
      },
    );
  });

  it('SAVED-T7: the bookmarks bar star, click and modifier opens, menu edit and delete with undo, refused and stale edits, long press, arrows and focus, overflow in both layouts, and an unreadable saved list', async () => {
    await withShellTest(
      { contextOptions: { viewport: { width: 900, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T7', page, async () => {
          const itemByText = (text) => page.locator(
            '#bookmark-items .bookmark-item', { hasText: text });
          const menuClick = async (label) => {
            await page.waitForSelector('#ctxmenu button');
            await page.ui.evaluate((want) => {
              [...document.querySelectorAll('#ctxmenu button')]
                .find((b) => b.textContent.includes(want)).click();
            }, label);
          };
          const activeUrlIs = (want) => page.waitForFunction(
            (url) => {
              const tab = window.Yoroxy.shell.tabs.getActive();
              return tab && tab.url === url &&
                tab.loadState !== 'loading';
            },
            want,
            { timeout: 15000, polling: 100 },
          );
          const focusedLabel = () => page.ui.evaluate(() =>
            document.activeElement.getAttribute('aria-label') ||
            document.activeElement.id || document.activeElement.tagName);

          // The bar stands empty before any bookmark is made,
          // its note at the left where bookmarks will land.
          assert.equal(await page.textContent('#bookmark-empty'),
            'No bookmarks yet');
          const emptyPlace = await page.ui.evaluate(() => {
            const barEl = document.getElementById('bookmark-bar');
            const bar = barEl.getBoundingClientRect();
            const empty = document.getElementById('bookmark-empty')
              .getBoundingClientRect();
            const items = document.getElementById('bookmark-items');
            return {
              gap: empty.left - bar.left,
              // The bar's own left padding is the whole inset
              // a note standing first can have.
              padding: parseFloat(
                getComputedStyle(barEl).paddingLeft),
              emptyFirst: !!(document.getElementById('bookmark-empty')
                .compareDocumentPosition(items) &
                Node.DOCUMENT_POSITION_FOLLOWING),
            };
          });
          assert.ok(emptyPlace.gap <= emptyPlace.padding + 1,
            'the empty note stands at the left: ' +
            JSON.stringify(emptyPlace));
          assert.equal(emptyPlace.emptyFirst, true,
            'the empty note is read before the items');
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-items .bookmark-item');
          // Adding says nothing: no success toast, no error toast.
          assert.equal((await page.textContent('#toasts')).trim(), '',
            'bookmarking is silent');
          // The button carries no link target naming the real URL.
          const hrefs = await page.ui.evaluate(() =>
            [...document.querySelectorAll('#bookmark-bar a')]
              .map((a) => a.getAttribute('href')));
          assert.deepEqual(hrefs, [], 'the bar holds no links');

          // A click opens the bookmark in this tab.
          await page.click('#new-tab-btn');
          await waitForTabCount(page, 2);
          await page.click('#bookmark-items .bookmark-item');
          await activeUrlIs(`${fixtureBase}/`);

          // Middle-click, Ctrl-click, Cmd-click and
          // Shift-click each open a new tab: the new tab is
          // the bookmark's own address and it stands active,
          // not merely one more tab counted.
          const opensNewActiveTab = async (click, wantUrl) => {
            const beforeIds = new Set(
              (await tabsInfo(page)).map((t) => t.id));
            await click();
            await page.waitForFunction(
              (ids) => window.Yoroxy.shell.tabs.getTabs()
                .some((t) => !ids.includes(t.id)),
              [...beforeIds],
              { timeout: 15000, polling: 100 });
            const fresh = (await tabsInfo(page))
              .filter((t) => !beforeIds.has(t.id));
            assert.equal(fresh.length, 1,
              'exactly one new tab opened');
            assert.equal(fresh[0].url, wantUrl,
              'the new tab stands at the bookmark address');
            assert.equal(fresh[0].active, true,
              'the new tab is the active one');
          };
          await opensNewActiveTab(
            () => page.locator('#bookmark-items .bookmark-item')
              .click({ button: 'middle' }), `${fixtureBase}/`);
          await waitForTabCount(page, 3);
          await opensNewActiveTab(
            () => page.locator('#bookmark-items .bookmark-item')
              .click({ modifiers: ['Control'] }), `${fixtureBase}/`);
          await waitForTabCount(page, 4);
          await opensNewActiveTab(
            () => page.locator('#bookmark-items .bookmark-item')
              .click({ modifiers: ['Meta'] }), `${fixtureBase}/`);
          await waitForTabCount(page, 5);
          await opensNewActiveTab(
            () => page.locator('#bookmark-items .bookmark-item')
              .click({ modifiers: ['Shift'] }), `${fixtureBase}/`);
          await waitForTabCount(page, 6);

          // A bookmark item opens its page, so it claims no
          // popup; a long press still opens its menu as a
          // right-click does, and the release opens nothing.
          const itemAttrs = () => page.ui.evaluate(() => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            return {
              haspopup: btn.getAttribute('aria-haspopup'),
              expanded: btn.getAttribute('aria-expanded'),
              controls: btn.getAttribute('aria-controls'),
            };
          });
          assert.deepEqual(await itemAttrs(), {
            haspopup: null, expanded: null, controls: null,
          }, 'the bookmark item claims no popup');
          const tabsBeforeLongPress = (await tabsInfo(page)).length;
          await page.ui.evaluate(() => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            const r = btn.getBoundingClientRect();
            btn.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, pointerId: 7, pointerType: 'touch',
              button: 0, clientX: r.left + 4, clientY: r.top + 4,
            }));
          });
          await page.waitForSelector('#ctxmenu button');
          assert.match(await page.textContent('#ctxmenu'),
            /Open in new tab/, 'a long press opens the item menu');
          assert.equal((await itemAttrs()).expanded, null,
            'the menu over a bookmark is not its popup');
          await page.ui.evaluate(() => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            btn.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, pointerId: 7, pointerType: 'touch',
              button: 0,
            }));
            btn.dispatchEvent(new MouseEvent('click',
              { bubbles: true }));
          });
          assert.equal((await tabsInfo(page)).length,
            tabsBeforeLongPress,
            'the long-press release opens no bookmark');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          assert.equal((await itemAttrs()).expanded, null,
            'closing the menu leaves no expanded claim');

          // The keyboard menu keys are strict, as a tab's are:
          // Shift+F10 with Shift alone and the Menu key with
          // no modifier open the item menu; either key carrying
          // another modifier is some other command and opens
          // nothing.
          await page.locator('#bookmark-items .bookmark-item')
            .focus();
          for (const chord of [
            'Alt+Shift+F10', 'Control+Shift+F10', 'Meta+Shift+F10',
          ]) {
            await page.keyboard.press(chord);
            assert.equal(await page.isVisible('#ctxmenu'), false,
              `${chord} opens no bookmark menu`);
          }
          const menuKeyOpens = (init) => page.ui.evaluate((eventInit) => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            btn.dispatchEvent(new KeyboardEvent('keydown', {
              bubbles: true, cancelable: true, ...eventInit,
            }));
            return !document.getElementById('ctxmenu').hidden;
          }, init);
          for (const init of [
            { key: 'ContextMenu', shiftKey: true },
            { key: 'ContextMenu', altKey: true },
            { key: 'ContextMenu', ctrlKey: true },
            { key: 'ContextMenu', metaKey: true },
          ]) {
            assert.equal(await menuKeyOpens(init), false,
              `modified Menu key opens no bookmark menu: ` +
              JSON.stringify(init));
          }
          assert.equal(await menuKeyOpens({ key: 'ContextMenu' }),
            true, 'the plain Menu key opens the bookmark menu');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          await page.locator('#bookmark-items .bookmark-item')
            .focus();
          await page.keyboard.press('Shift+F10');
          await page.waitForSelector('#ctxmenu button');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });

          // The right-click menu opens in this tab, and in a
          // new one. A contextmenu arriving before the
          // long-press timer opens the same menu and arms the
          // same release suppression: the release opens no
          // bookmark either.
          await page.click('#new-tab-btn');
          await waitForTabCount(page, 7);
          await page.ui.evaluate(() => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            const r = btn.getBoundingClientRect();
            btn.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, pointerId: 8, pointerType: 'touch',
              button: 0, clientX: r.left + 4, clientY: r.top + 4,
            }));
            btn.dispatchEvent(new MouseEvent('contextmenu', {
              bubbles: true, cancelable: true,
              clientX: r.left + 4, clientY: r.top + 4,
            }));
          });
          await page.waitForSelector('#ctxmenu button');
          assert.match(await page.textContent('#ctxmenu'),
            /Open in new tab/,
            'a contextmenu before the timer opens the item menu');
          await page.ui.evaluate(() => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            btn.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, pointerId: 8, pointerType: 'touch',
              button: 0,
            }));
            btn.dispatchEvent(new PointerEvent('click', {
              bubbles: true, pointerId: 8, pointerType: 'touch',
              button: 0,
            }));
          });
          assert.equal((await tabsInfo(page)).length, 7,
            'the contextmenu-first release opens no new tab');
          assert.notEqual(
            (await tabsInfo(page)).find((t) => t.active).url,
            `${fixtureBase}/`,
            'the contextmenu-first release opens no bookmark');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          await page.locator('#bookmark-items .bookmark-item')
            .click({ button: 'right' });
          await menuClick('Open');
          await activeUrlIs(`${fixtureBase}/`);
          assert.equal((await tabsInfo(page)).length, 7,
            'menu Open stays in this tab');
          await page.locator('#bookmark-items .bookmark-item')
            .click({ button: 'right' });
          await menuClick('Open in new tab');
          await waitForTabCount(page, 8);

          // Right-click: Edit renames it on the bar.
          await page.locator('#bookmark-items .bookmark-item')
            .click({ button: 'right' });
          await menuClick('Edit');
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-title', 'Renamed bookmark');
          await page.click('.bookmark-edit-save');
          await page.ui.waitForFunction(
            () => {
              const item = document.querySelector(
                '#bookmark-items .bookmark-item');
              return !!item &&
                item.textContent.includes('Renamed bookmark');
            },
            null, { timeout: 15000, polling: 100 });

          // Edit changes the address too, Enter saves, and a
          // second bookmark stands beside it for the duplicate
          // check below.
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/p3`, 'Other bookmark');
          }, fixtureBase);
          await itemByText('Renamed bookmark')
            .click({ button: 'right' });
          await menuClick('Edit');
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-address', `${fixtureBase}/p2`);
          // A modified Enter is not a save: the form and its
          // draft stand until plain Enter.
          for (const chord of ['Shift+Enter', 'Control+Enter']) {
            await page.press('#bookmark-edit-address', chord);
            assert.equal(await page.isVisible('#bookmark-edit'), true,
              `${chord} in the edit form saves nothing`);
          }
          await page.press('#bookmark-edit-address', 'Enter');
          await page.waitForSelector('#bookmark-edit', { state: 'hidden' });
          const storedAfterEdit = await page.evaluate(
            () => JSON.parse(localStorage.getItem('yoroxy:bookmarks')));
          assert.ok(storedAfterEdit.some((b) =>
            b.url === `${fixtureBase}/p2` &&
            b.title === 'Renamed bookmark'),
          'the edit stored the new address: ' +
            JSON.stringify(storedAfterEdit));

          // Cancel, Escape in the form and Escape with focus
          // outside it each leave the bookmark as it stands
          // and hand focus back to its button.
          for (const leave of ['cancel', 'escape', 'escape-outside']) {
            await itemByText('Renamed bookmark')
              .click({ button: 'right' });
            await menuClick('Edit');
            await page.waitForSelector('#bookmark-edit:not([hidden])');
            await page.fill('#bookmark-edit-title', 'Nope');
            if (leave === 'cancel') {
              await page.click('#bookmark-edit-cancel');
            } else if (leave === 'escape') {
              await page.press('#bookmark-edit-title', 'Escape');
            } else {
              await itemByText('Other bookmark').focus();
              await page.keyboard.press('Escape');
            }
            await page.waitForSelector('#bookmark-edit',
              { state: 'hidden' });
            assert.match(await itemByText('Renamed bookmark')
              .textContent(), /Renamed bookmark/,
            `${leave} keeps the title`);
            assert.match(await focusedLabel(), /Renamed bookmark/,
              `${leave} returns focus to the item`);
          }

          // A refused edit keeps the form, the draft and the
          // focus, and names the refusal in the form: empty,
          // not http(s), credentials, another bookmark's
          // address, and one character past the stored cap
          // (MAX_STORED_URL) alike.
          const pastCap = await page.evaluate(() => {
            const prefix = 'https://example.com/';
            return prefix + 'a'.repeat(
              window.Yoroxy.config.MAX_STORED_URL -
                prefix.length + 1);
          });
          await itemByText('Renamed bookmark')
            .click({ button: 'right' });
          await menuClick('Edit');
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-title', 'Draft title');
          for (const bad of [
            '',
            'ftp://example.com/',
            'https://user:pass@example.com/',
            `${fixtureBase}/p3`,
            pastCap,
          ]) {
            await page.fill('#bookmark-edit-address', bad);
            await page.click('.bookmark-edit-save');
            assert.equal(await page.isVisible('#bookmark-edit'), true,
              'the form stands for: ' + bad.slice(0, 40));
            assert.match(await page.textContent('#bookmark-edit-error'),
              /That address cannot be saved/,
              'the refusal is named for: ' + bad.slice(0, 40));
            assert.equal(await page.getAttribute(
              '#bookmark-edit-address', 'aria-invalid'), 'true');
            assert.equal(await page.inputValue('#bookmark-edit-title'),
              'Draft title', 'the draft stands');
            assert.equal(await page.ui.evaluate(
              () => document.activeElement.id),
            'bookmark-edit-address', 'focus is on the address');
          }
          await page.fill('#bookmark-edit-title', 'Renamed bookmark');
          await page.fill('#bookmark-edit-address', `${fixtureBase}/p2`);
          await page.click('.bookmark-edit-save');
          await page.waitForSelector('#bookmark-edit', { state: 'hidden' });

          // The bar is one Tab stop; the arrows move between
          // the items that fit.
          await itemByText('Renamed bookmark').focus();
          await page.keyboard.press('ArrowRight');
          assert.match(await focusedLabel(), /Other bookmark/);
          await page.keyboard.press('ArrowLeft');
          assert.match(await focusedLabel(), /Renamed bookmark/);
          await page.keyboard.press('End');
          assert.match(await focusedLabel(), /Other bookmark/);
          await page.keyboard.press('Home');
          assert.match(await focusedLabel(), /Renamed bookmark/);
          const tabStops = await page.ui.evaluate(() => [
            ...[...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .map((b) => b.tabIndex),
            document.getElementById('bookmark-overflow').tabIndex,
          ]);
          assert.deepEqual(tabStops, [0, -1, -1],
            'one Tab stop on the bar, >> in the roving order');

          // A list change under the focused item keeps focus
          // on that item, and deleting the focused item hands
          // focus to its neighbour.
          await itemByText('Renamed bookmark').focus();
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/p2?third=1`, 'Third bookmark');
          }, fixtureBase);
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Third bookmark');
          assert.match(await focusedLabel(), /Renamed bookmark/,
            'focus survives a re-render');
          await itemByText('Third bookmark').focus();
          await itemByText('Third bookmark')
            .click({ button: 'right' });
          await page.waitForSelector('#ctxmenu .ctx-danger');
          // Pressed, the Delete item keeps the hover wash its
          // danger colour reaches 4.5:1 on; the pressed wash
          // would take it under (the pair is computed in the
          // contrast spec, the wash it stands on measured
          // here as rendered while the press is held). The
          // release clicks the item, deleting as below.
          await page.locator('#ctxmenu .ctx-danger').hover();
          await page.mouse.down();
          try {
            assert.ok(await page.ui.evaluate(() => {
              const b = document.querySelector('#ctxmenu .ctx-danger');
              const probe = (property, value) => {
                const span = b.appendChild(
                  document.createElement('span'));
                span.style[property] = value;
                return getComputedStyle(span)[property];
              };
              return b.textContent.trim() === 'Delete' &&
                b.matches(':active') &&
                getComputedStyle(b).color ===
                  probe('color', 'var(--color-danger)') &&
                getComputedStyle(b).backgroundColor ===
                  probe('backgroundColor', 'var(--color-hover)') &&
                getComputedStyle(b).backgroundColor !==
                  probe('backgroundColor', 'var(--color-pressed)');
            }), 'the pressed Delete item carries the danger ' +
              'colour on the hover wash');
          } finally {
            await page.mouse.up();
          }
          await page.ui.waitForFunction(
            () => ![...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .some((b) => b.textContent.includes('Third')),
            null, { timeout: 15000, polling: 100 });
          assert.match(await focusedLabel(), /Other bookmark/,
            'deleting the focused item focuses its neighbour');
          await page.click('#toasts .toast-close');

          // The star on a bookmarked page opens the edit
          // popup (Chrome's flow); Remove there removes with
          // an Undo, and the undo puts the custom title back.
          await itemByText('Renamed bookmark').click();
          await activeUrlIs(`${fixtureBase}/p2`);
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          assert.equal(await page.inputValue('#bookmark-popup-name'),
            'Renamed bookmark', 'the popup names the bookmark');
          await page.click('#bookmark-popup-remove');
          await page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('Bookmark deleted.'),
            null, { timeout: 15000, polling: 100 });
          assert.equal(await itemByText('Renamed bookmark').count(), 0,
            'Remove in the popup removed it');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#toasts button')]
              .find((b) => b.textContent.includes('Undo')).click();
          });
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Renamed bookmark');

          // Right-click: Delete removes it, Undo puts it back.
          await itemByText('Renamed bookmark')
            .click({ button: 'right' });
          await menuClick('Delete');
          await page.ui.waitForFunction(
            () => ![...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .some((b) => b.textContent.includes('Renamed')),
            null, { timeout: 15000, polling: 100 });
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#toasts button')]
              .find((b) => b.textContent.includes('Undo')).click();
          });
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Renamed bookmark');

          // Enough bookmarks overflow behind the >> button, and
          // its menu lists the ones that do not fit.
          await page.evaluate((base) => {
            for (let i = 0; i < 12; i++) {
              window.Yoroxy.settings.addBookmark(
                `${base}/p2?bar=${i}`,
                `Overflow bookmark number ${i} with a long name`);
            }
          }, fixtureBase);
          await page.waitForSelector('#bookmark-overflow:not([hidden])');
          // The bar and the menu partition the saved list
          // exactly: what fits stands on the bar, the rest
          // stands in the menu in bar order, nothing in both
          // and nothing in neither.
          const partition = await page.ui.evaluate(() => {
            const items = [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')];
            const named = (b) => b.getAttribute('aria-label')
              .replace(/, (https?:\/\/)/, '\n$1');
            return {
              visible: items.filter((b) => !b.hidden).map(named),
              hidden: items.filter((b) => b.hidden).map(named),
            };
          });
          await page.click('#bookmark-overflow');
          await page.waitForSelector('.bookmark-panel-row');
          const menuRows = await page.ui.evaluate(() =>
            [...document.querySelectorAll('.bookmark-panel-row')]
              .map((b) => b.getAttribute('aria-label')
                .replace(/, (https?:\/\/)/, '\n$1')));
          assert.deepEqual(menuRows, partition.hidden,
            'the overflow panel is exactly the bookmarks that ' +
            'do not fit, in bar order');
          const storedBar = await page.evaluate(
            () => window.Yoroxy.settings.getBookmarks()
              .map((b) => b.title + '\n' + b.url));
          assert.deepEqual(
            [...partition.visible, ...menuRows], storedBar,
            'bar then panel is the saved list in saved order');
          assert.deepEqual(partition.visible,
            storedBar.slice(0, partition.visible.length),
            'the visible items are the saved list from its head');
          // Every visible item's rectangle stands inside the
          // bar: a partition that counts right but paints an
          // item past the bar's edge (under >>, or clipped)
          // fails here.
          const rects = await page.ui.evaluate(() => {
            const bar = document.getElementById('bookmark-bar')
              .getBoundingClientRect();
            return {
              bar: {
                left: bar.left, right: bar.right,
                top: bar.top, bottom: bar.bottom,
              },
              items: [...document.querySelectorAll(
                '#bookmark-items .bookmark-item')]
                .filter((b) => !b.hidden)
                .map((b) => {
                  const r = b.getBoundingClientRect();
                  return {
                    left: r.left, right: r.right,
                    top: r.top, bottom: r.bottom,
                  };
                }),
            };
          });
          assert.ok(rects.items.length > 0, 'items stand visible');
          for (const r of rects.items) {
            assert.ok(
              r.left >= rects.bar.left - 0.5 &&
              r.right <= rects.bar.right + 0.5 &&
              r.top >= rects.bar.top - 0.5 &&
              r.bottom <= rects.bar.bottom + 0.5,
              'a visible item stands inside the bar: ' +
              JSON.stringify({ item: r, bar: rects.bar }));
          }
          await page.keyboard.press('Escape');
          assert.equal(await focusedLabel(), 'More bookmarks',
            'Escape returns focus to >>');

          // >> in the roving order: Right from the last item
          // that fits reaches it, Left returns, End lands on
          // it, Home leaves it for the first item, and Right
          // on it stays.
          await page.ui.evaluate(() => {
            const visible = [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .filter((b) => !b.hidden);
            visible[visible.length - 1].focus();
          });
          await page.keyboard.press('ArrowRight');
          assert.equal(await focusedLabel(), 'More bookmarks',
            'Right from the last fitting item reaches >>');
          await page.keyboard.press('ArrowRight');
          assert.equal(await focusedLabel(), 'More bookmarks',
            'Right on >> stays');
          await page.keyboard.press('ArrowLeft');
          assert.notEqual(await focusedLabel(), 'More bookmarks',
            'Left from >> returns to the items');
          await page.keyboard.press('End');
          assert.equal(await focusedLabel(), 'More bookmarks',
            'End lands on >> while it stands');
          await page.keyboard.press('Home');
          assert.match(await focusedLabel(),
            /Renamed bookmark/,
            'Home from >> reaches the first item');

          // A re-render of the same list under an open menu
          // does not rebuild its return button away: Escape
          // still lands on the item, never the body.
          await page.locator('#bookmark-items .bookmark-item')
            .first().click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.evaluate(() => {
            const first = window.Yoroxy.settings.getBookmarks()[0];
            window.Yoroxy.settings.updateBookmark(first.url, {
              title: first.title, url: first.url,
            });
          });
          await page.keyboard.press('Escape');
          assert.match(await focusedLabel(),
            /Renamed bookmark/,
            'Escape after an unchanged re-render returns to the item');

          // A resize that hides the menu's item behind >>
          // closes the menu onto >>, never the body.
          await page.ui.evaluate(() => {
            const visible = [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .filter((b) => !b.hidden);
            visible[visible.length - 1]
              .dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, clientX: 10, clientY: 10,
              }));
          });
          await page.waitForSelector('#ctxmenu button');
          await page.setViewportSize({ width: 320, height: 700 });
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          assert.equal(await focusedLabel(), 'More bookmarks',
            'the resize-hidden menu target hands focus to >>');
          await page.setViewportSize({ width: 900, height: 700 });

          // An overflow row opens in this tab on a plain click,
          // and in a new tab on Ctrl-click, middle-click, and
          // its own right-click menu.
          const tabsBeforeOverflow = (await tabsInfo(page)).length;
          await page.click('#new-tab-btn');
          await waitForTabCount(page, tabsBeforeOverflow + 1);
          // A modifier click keeps the panel standing, as
          // Chrome's menu stands, so reopen only if it went.
          if (!await page.locator('.bookmark-panel-row')
            .first().isVisible().catch(() => false)) {
            await page.click('#bookmark-overflow');
          }
          await page.waitForSelector('.bookmark-panel-row');
          const rowAddress = await page.ui.evaluate(() =>
            document.querySelector('.bookmark-panel-row')
              .getAttribute('aria-label').split(', ').pop());
          await page.locator('.bookmark-panel-row').first().click();
          await activeUrlIs(rowAddress);
          assert.equal((await tabsInfo(page)).length,
            tabsBeforeOverflow + 1,
            'an overflow row opens its own address in this tab');
          // A modifier click keeps the panel standing, as
          // Chrome's menu stands, so reopen only if it went.
          if (!await page.locator('.bookmark-panel-row')
            .first().isVisible().catch(() => false)) {
            await page.click('#bookmark-overflow');
          }
          await page.waitForSelector('.bookmark-panel-row');
          await opensNewActiveTab(
            () => page.locator('.bookmark-panel-row').first()
              .click({ modifiers: ['Control'] }), rowAddress);
          await waitForTabCount(page, tabsBeforeOverflow + 2);
          // A modifier click keeps the panel standing, as
          // Chrome's menu stands, so reopen only if it went.
          if (!await page.locator('.bookmark-panel-row')
            .first().isVisible().catch(() => false)) {
            await page.click('#bookmark-overflow');
          }
          await page.waitForSelector('.bookmark-panel-row');
          await opensNewActiveTab(
            () => page.locator('.bookmark-panel-row').first()
              .click({ button: 'middle' }), rowAddress);
          await waitForTabCount(page, tabsBeforeOverflow + 3);
          // A modifier click keeps the panel standing, as
          // Chrome's menu stands, so reopen only if it went.
          if (!await page.locator('.bookmark-panel-row')
            .first().isVisible().catch(() => false)) {
            await page.click('#bookmark-overflow');
          }
          await page.waitForSelector('.bookmark-panel-row');
          await page.locator('.bookmark-panel-row').first()
            .click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          assert.match(await page.textContent('#ctxmenu'),
            /Open in new tab/,
            'right-click on an overflow row opens its menu');
          await menuClick('Open in new tab');
          await waitForTabCount(page, tabsBeforeOverflow + 4);
          // A long press on an overflow row opens its menu as
          // a right-click does, >> naming itself expanded
          // while it stands, and the release opens nothing.
          // A real touch through CDP, not dispatched events:
          // the pressed row is removed when the menu is
          // replaced, so the release is hit-tested afresh
          // onto a row of the new menu under the finger, and
          // only a real release proves that row does not run.
          if (!await page.locator('.bookmark-panel-row')
            .first().isVisible().catch(() => false)) {
            await page.click('#bookmark-overflow');
          }
          await page.waitForSelector('.bookmark-panel-row');
          const rowPoint = await page.ui.evaluate(() => {
            const row = document.querySelector(
              '.bookmark-panel-row');
            const r = row.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          const frameBox = await (await page.ui.frameElement())
            .boundingBox();
          const cdp = await page.context().newCDPSession(page);
          const touchPoint = {
            x: frameBox.x + rowPoint.x,
            y: frameBox.y + rowPoint.y,
            id: 9,
          };
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart', touchPoints: [touchPoint],
          });
          await page.ui.waitForFunction(
            () => document.getElementById('ctxmenu').textContent
              .includes('Open in new tab'),
            null, { timeout: 15000, polling: 100 });
          assert.equal(await page.getAttribute(
            '#bookmark-overflow', 'aria-expanded'), 'true',
          '>> names itself expanded while the row menu stands');
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchEnd', touchPoints: [],
          });
          await cdp.detach();
          assert.equal((await tabsInfo(page)).length,
            tabsBeforeOverflow + 4,
            'the long-press release opens no bookmark');
          assert.equal(await page.ui.evaluate(() =>
            !document.getElementById('ctxmenu').hidden &&
            document.getElementById('ctxmenu').textContent
              .includes('Open in new tab')), true,
          'the release runs no row of the menu that replaced it');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.classList
              .contains('bookmark-panel-row')), true,
          'Escape from the row menu returns focus to the row');
          await page.keyboard.press('Escape');
          assert.equal(await page.getAttribute(
            '#bookmark-overflow', 'aria-expanded'), 'false',
          'closing the panel clears >> expanded');
          assert.equal(await focusedLabel(), 'More bookmarks',
            'Escape from the panel returns focus to >>');

          // A menu naming a bookmark the list no longer holds
          // does not stand over the new list, and acting on it
          // opens and deletes nothing. An edit form naming one
          // stands with its draft, named as gone.
          const tabsBeforeStale = (await tabsInfo(page)).length;
          await page.locator('#bookmark-items .bookmark-item')
            .first().click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.evaluate(() => {
            const first = window.Yoroxy.settings.getBookmarks()[0];
            window.Yoroxy.settings.removeBookmark(first.url);
          });
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          assert.equal((await tabsInfo(page)).length, tabsBeforeStale,
            'the stale menu opened nothing');
          assert.notEqual(await focusedLabel(), 'BODY',
            'the stale menu closing lands focus on the bar');
          await page.locator('#bookmark-items .bookmark-item')
            .first().click({ button: 'right' });
          await menuClick('Edit');
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-title', 'Draft kept');
          await page.evaluate(() => {
            const first = window.Yoroxy.settings.getBookmarks()[0];
            window.Yoroxy.settings.removeBookmark(first.url);
          });
          // The form and its draft stand, the disappearance
          // named in the form instead of in silence.
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-edit-error')
              .textContent.includes('no longer saved'),
            null, { timeout: 15000, polling: 100 });
          assert.equal(await page.isVisible('#bookmark-edit'), true,
            'the stale edit form stands');
          assert.equal(await page.inputValue('#bookmark-edit-title'),
            'Draft kept', 'with its draft');
          // Saving it is refused the same way by the
          // container, draft still standing.
          await page.click('.bookmark-edit-save');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-edit-error')
              .textContent.includes('no longer saved') &&
              document.activeElement.id === 'bookmark-edit-address',
            null, { timeout: 15000, polling: 100 });
          assert.equal(await page.inputValue('#bookmark-edit-title'),
            'Draft kept', 'the refused save keeps the draft');
          // The refusal names the disappearance, not the
          // address: the address is not marked invalid, and
          // the title field names the error as its description
          // as the other fields do.
          assert.equal(await page.getAttribute(
            '#bookmark-edit-address', 'aria-invalid'), null,
          'a gone-bookmark refusal does not mark the address');
          assert.equal(await page.getAttribute(
            '#bookmark-edit-title', 'aria-describedby'),
          'bookmark-edit-error');
          await page.click('#bookmark-edit-cancel');
          await page.waitForSelector('#bookmark-edit',
            { state: 'hidden' });
          assert.notEqual(await focusedLabel(), 'BODY',
            'cancelling the stale edit lands focus on the bar');

          // At a narrow width the first item still stands,
          // narrowed, beside >>; a resize that hides the
          // focused item hands focus to >>.
          await page.locator('#bookmark-items .bookmark-item')
            .first().focus();
          await page.keyboard.press('End');
          await page.setViewportSize({ width: 320, height: 700 });
          await page.ui.waitForFunction(
            () => document.activeElement.id === 'bookmark-overflow',
            null, { timeout: 15000, polling: 100 });
          const narrow = await page.ui.evaluate(() => {
            const first = document.querySelector(
              '#bookmark-items .bookmark-item');
            const bar = document.getElementById('bookmark-bar')
              .getBoundingClientRect();
            const r = first.getBoundingClientRect();
            return {
              firstHidden: first.hidden,
              firstWidth: r.width,
              barWidth: bar.width,
              overflowShown: !document
                .getElementById('bookmark-overflow').hidden,
            };
          });
          assert.equal(narrow.firstHidden, false,
            'the first item stands at a narrow width');
          assert.ok(narrow.firstWidth > 0 &&
            narrow.firstWidth <= narrow.barWidth,
          'the first item is narrowed to the bar: ' +
            JSON.stringify(narrow));
          assert.equal(narrow.overflowShown, true);
          // Deleting bookmarks elsewhere until >> itself goes
          // hands its focus to the last item that fits, not
          // the page body.
          await page.evaluate(() => {
            const list = window.Yoroxy.settings.getBookmarks();
            list.slice(1).forEach((b) =>
              window.Yoroxy.settings.removeBookmark(b.url));
          });
          await page.ui.waitForFunction(() =>
            document.getElementById('bookmark-overflow').hidden &&
            document.activeElement.classList
              .contains('bookmark-item'),
          null, { timeout: 15000, polling: 100 });
        });
      },
    );

    // In the vertical layout the bar starts beside the tab
    // strip; what fits is judged against the bar's own box, so
    // no strip-width of dead space stands at its right edge.
    await withShellTest(
      {
        contextOptions: { viewport: { width: 1200, height: 800 } },
        settingsOverrides: { tabLayout: 'vertical' },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T7-vertical', page, async () => {
          await page.evaluate((base) => {
            for (let i = 0; i < 12; i++) {
              window.Yoroxy.settings.addBookmark(
                `${base}/p2?vertical=${i}`,
                `Vertical bookmark number ${i} with a long name`);
            }
          }, fixtureBase);
          await page.waitForSelector('#bookmark-overflow:not([hidden])');
          const fit = await page.ui.evaluate(() => {
            const items = document.getElementById('bookmark-items');
            const box = items.getBoundingClientRect();
            const visible = [...items.children]
              .filter((b) => !b.hidden);
            const last = visible[visible.length - 1]
              .getBoundingClientRect();
            return {
              visible: visible.length,
              gap: box.right - last.right,
              // One more item at its widest (the item max-width
              // is min(12rem, 100%), and 12rem binds at this
              // width) plus the row gap is the most dead space
              // a bar that fills what fits can leave: past
              // that, the next item would have fit.
              bound: 12 * parseFloat(
                  getComputedStyle(document.documentElement).fontSize) +
                parseFloat(getComputedStyle(items).columnGap),
            };
          });
          assert.ok(fit.visible >= 3,
            'bookmarks fill the vertical bar: ' + JSON.stringify(fit));
          assert.ok(fit.gap < fit.bound,
            'no strip-width dead space at the right edge: ' +
            JSON.stringify(fit));
        });
      },
    );

    // A saved list that cannot be read whole refuses the bar
    // and the star alike, and says so instead of reporting a
    // deletion or an edit that never happened.
    await withShellTest(
      {
        contextOptions: { viewport: { width: 900, height: 700 } },
        beforeShell: async (context, { appBase, fixtureBase }) => {
          await context.addInitScript(([origin, base]) => {
            if (window !== window.top ||
                location.origin !== origin) return;
            localStorage.setItem('yoroxy:bookmarks', JSON.stringify([
              { url: `${base}/`, title: 'Kept bookmark', at: 1 },
              {
                url: 'https://user:pass@example.com/',
                title: 'Unreadable entry', at: 2,
              },
            ]));
          }, [new URL(appBase).origin, fixtureBase]);
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T7-blocked', page, async () => {
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Kept bookmark');
          const toastSaysBlocked = () => page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('could not be read whole'),
            null, { timeout: 15000, polling: 100 });

          await page.locator('#bookmark-items .bookmark-item')
            .click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Delete')).click();
          });
          await toastSaysBlocked();
          assert.equal(await page.locator(
            '#bookmark-items .bookmark-item').count(), 1,
          'the blocked delete removed nothing');
          assert.doesNotMatch(await page.textContent('#toasts'),
            /Bookmark deleted/, 'no deletion is claimed');
          assert.equal(await page.locator('#toasts .toast-action')
            .count(), 0, 'no undo for a deletion that never happened');
          await page.click('#toasts .toast-close');

          await page.locator('#bookmark-items .bookmark-item')
            .click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Edit')).click();
          });
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-title', 'New title');
          await page.click('.bookmark-edit-save');
          // The refusal only the container can see is named
          // in the form, draft standing, as on the Bookmarks
          // page - not in a toast over a form that closed.
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-edit-error')
              .textContent.includes('could not be read whole'),
            null, { timeout: 15000, polling: 100 });
          assert.equal(await page.isVisible('#bookmark-edit'), true,
            'the blocked edit form stands');
          assert.equal(await page.inputValue('#bookmark-edit-title'),
            'New title', 'with its draft');
          assert.equal((await page.textContent('#toasts')).trim(), '',
            'and no toast repeats it');
          assert.match(await page.textContent(
            '#bookmark-items .bookmark-item'), /Kept bookmark/,
          'the blocked edit changed nothing');
          assert.equal(await page.getAttribute(
            '#bookmark-edit-address', 'aria-invalid'), null,
          'a blocked-list refusal does not mark the address');
          await page.click('#bookmark-edit-cancel');
          await page.waitForSelector('#bookmark-edit',
            { state: 'hidden' });

          // The folder form refuses the same blocked list
          // in the form, draft standing, instead of closing
          // over the container's toast and losing the name.
          await page.ui.evaluate(() => {
            document.getElementById('bookmark-bar')
              .dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, clientX: 850, clientY: 10,
              }));
          });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Add folder'))
              .click();
          });
          await page.waitForSelector(
            '#bookmark-folder-edit:not([hidden])');
          await page.fill('#bookmark-folder-name', 'Draft folder');
          await page.click('#bookmark-folder-save');
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-folder-error')
              .textContent.includes('could not be read whole'),
            null, { timeout: 15000, polling: 100 });
          assert.equal(await page.isVisible('#bookmark-folder-edit'),
            true, 'the blocked folder form stands');
          assert.equal(await page.inputValue('#bookmark-folder-name'),
            'Draft folder', 'with its draft');
          assert.equal((await page.textContent('#toasts')).trim(), '',
            'and no toast repeats it');
          await page.click('#bookmark-folder-cancel');
          await page.waitForSelector('#bookmark-folder-edit',
            { state: 'hidden' });

          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await toastSaysBlocked();
          assert.equal(await page.locator(
            '#bookmark-items .bookmark-item').count(), 1,
          'the blocked star removed nothing');
        });
      },
    );

    // An undo toast does not stand stale over a bookmark put
    // back by hand, and removing it again shows one fresh
    // Undo, not two identical ones stacked.
    await withShellTest(
      { contextOptions: { viewport: { width: 900, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T7-undo', page, async () => {
          const starRemove = async () => {
            await page.click('#bookmark-btn');
            await page.waitForSelector(
              '#bookmark-popup:not([hidden])');
            await page.click('#bookmark-popup-remove');
            await page.ui.waitForFunction(
              () => document.getElementById('toasts').textContent
                .includes('Bookmark deleted.'),
              null, { timeout: 15000, polling: 100 });
          };
          await loadFixturePath(page, fixtureBase, '/');
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-items .bookmark-item');
          await page.click('#bookmark-popup-done');
          await starRemove();
          // Re-adding takes the stale Undo down.
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-items .bookmark-item');
          await page.click('#bookmark-popup-done');
          await page.ui.waitForFunction(
            () => !document.getElementById('toasts').textContent
              .includes('Bookmark deleted.'),
            null, { timeout: 15000, polling: 100 });
          // Removing again: exactly one Undo stands.
          await starRemove();
          assert.equal(await page.locator('#toasts .toast-action')
            .count(), 1, 'one Undo, not a stack of identical ones');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#toasts button')]
              .find((b) => b.textContent.includes('Undo')).click();
          });
          await page.waitForSelector('#bookmark-items .bookmark-item');
          // The bar's deletion is the same: re-adding by any
          // path takes its Undo down.
          await page.locator('#bookmark-items .bookmark-item')
            .click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Delete')).click();
          });
          await page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('Bookmark deleted.'),
            null, { timeout: 15000, polling: 100 });
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/`, 'Back by hand');
          }, fixtureBase);
          await page.ui.waitForFunction(
            () => !document.getElementById('toasts').textContent
              .includes('Bookmark deleted.'),
            null, { timeout: 15000, polling: 100 });
        });
      },
    );

    // Editing from behind >>, then widening until >> is gone:
    // Cancel lands focus on the item itself, never on the
    // hidden >> button or the body.
    await withShellTest(
      { contextOptions: { viewport: { width: 700, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T7-edit-focus', page, async () => {
          await page.evaluate((base) => {
            for (let i = 5; i >= 0; i--) {
              window.Yoroxy.settings.addBookmark(
                `${base}/p2?edit=${i}`,
                `Edit focus bookmark number ${i} with a long name`);
            }
          }, fixtureBase);
          await page.waitForSelector('#bookmark-overflow:not([hidden])');
          await page.click('#bookmark-overflow');
          await page.waitForSelector('.bookmark-panel-row');
          await page.locator('.bookmark-panel-row').first()
            .click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Edit')).click();
          });
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          const editingTitle =
            await page.inputValue('#bookmark-edit-title');
          await page.setViewportSize({ width: 1600, height: 700 });
          await page.ui.waitForFunction(
            () => document.getElementById('bookmark-overflow').hidden,
            null, { timeout: 15000, polling: 100 });
          await page.click('#bookmark-edit-cancel');
          await page.waitForSelector('#bookmark-edit',
            { state: 'hidden' });
          const focused = await page.ui.evaluate(() =>
            document.activeElement.getAttribute('aria-label') ||
            document.activeElement.id ||
            document.activeElement.tagName);
          assert.ok(focused.includes(editingTitle),
            `Cancel lands on the edited item: ${focused}`);
        });
      },
    );

    // A folder id an import spelled like a sentinel is a
    // folder like any other: '__overflow' opens its own
    // contents, not the >> list, and filing into 'keep'
    // files there, not nowhere. A menu over a list that
    // changes closes onto its item, the Move to submenu
    // included, and a panel whose anchor a resize hides
    // (or whose >> a widen takes away) closes onto a
    // standing control instead of standing orphaned.
    await withShellTest(
      {
        contextOptions: { viewport: { width: 1600, height: 700 } },
        beforeShell: async (context, { appBase, fixtureBase }) => {
          await context.addInitScript(([origin, base]) => {
            if (window !== window.top ||
                location.origin !== origin) return;
            const nodes = [];
            for (let i = 0; i < 4; i++) {
              nodes.push({
                url: `${base}/long-${i}`,
                title: `Long bookmark number ${i} with a name`,
                at: 1,
              });
            }
            nodes.push(
              { id: '__overflow', folder: true,
                title: 'Overflow folder', at: 1 },
              { id: 'keep', folder: true,
                title: 'Keep folder', at: 1 },
              { url: `${base}/root`, title: 'Root page', at: 1 },
              { url: `${base}/child`, title: 'Overflow child',
                at: 1, parent: '__overflow' },
            );
            localStorage.setItem('yoroxy:bookmarks',
              JSON.stringify(nodes));
          }, [new URL(appBase).origin, fixtureBase]);
        },
      },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T7-sentinel', page,
          async () => {
            const focusedName = () => page.ui.evaluate(() =>
              document.activeElement.getAttribute('aria-label') ||
              document.activeElement.id ||
              document.activeElement.tagName);
            const menuClickText = async (text) => {
              await page.waitForSelector('#ctxmenu button');
              await page.ui.evaluate((label) => {
                [...document.querySelectorAll('#ctxmenu button')]
                  .find((b) => b.textContent.includes(label))
                  .click();
              }, text);
            };
            await page.waitForSelector(
              '#bookmark-items .bookmark-item >> text=Root page');
            await page.locator('#bookmark-items .bookmark-item',
              { hasText: 'Overflow folder' }).click();
            await page.waitForSelector('.bookmark-panel-row');
            const panelText = await page.textContent(
              '#bookmark-panels');
            assert.match(panelText, /Overflow child/,
              'the __overflow folder shows its own contents');
            assert.doesNotMatch(panelText, /Long bookmark|Root page/,
              'not the overflow list');
            await page.locator('#bookmark-items .bookmark-item',
              { hasText: 'Overflow folder' }).click();
            await page.waitForSelector('.bookmark-panel',
              { state: 'detached' });

            // Filing into the folder spelled 'keep' files
            // there: the keep mark is no folder id's spelling.
            await page.locator('#bookmark-items .bookmark-item',
              { hasText: 'Root page' }).click({ button: 'right' });
            await menuClickText('Edit');
            await page.waitForSelector(
              '#bookmark-edit:not([hidden])');
            await page.selectOption('#bookmark-edit-folder', 'keep');
            await page.click('.bookmark-edit-save');
            await page.waitForFunction((base) => {
              const list = window.Yoroxy.settings
                .getBookmarkNodes();
              const root = list.find(
                (n) => n.url === `${base}/root`);
              return root && root.parent === 'keep';
            }, fixtureBase, { timeout: 15000, polling: 100 });

            // A menu over a list that changes under it - a
            // rename elsewhere, the node standing - closes
            // onto its item instead of standing stale with
            // an Escape that lands on the body.
            await page.locator('#bookmark-items .bookmark-item',
              { hasText: 'Long bookmark number 0' })
              .click({ button: 'right' });
            await page.waitForSelector('#ctxmenu button');
            await page.evaluate((base) => {
              window.Yoroxy.settings.updateBookmark(
                `${base}/long-0`, {
                  title: 'Renamed elsewhere',
                  url: `${base}/long-0`,
                });
            }, fixtureBase);
            await page.waitForSelector('#ctxmenu',
              { state: 'hidden' });
            assert.match(await focusedName(), /Renamed elsewhere/,
              'the changed-list menu lands focus on its item');

            // The Move to submenu is tracked the same way:
            // its bookmark going closes it onto the bar.
            await page.locator('#bookmark-items .bookmark-item',
              { hasText: 'Long bookmark number 1' })
              .click({ button: 'right' });
            await menuClickText('Move to folder');
            await page.waitForSelector('#ctxmenu button');
            await page.evaluate((base) => {
              window.Yoroxy.settings.removeBookmark(
                `${base}/long-1`);
            }, fixtureBase);
            await page.waitForSelector('#ctxmenu',
              { state: 'hidden' });
            assert.notEqual(await focusedName(), 'BODY',
              'the stale submenu closing lands focus on the bar');

            // Shrinking until the open panel's folder hides
            // behind >> closes the panel onto >>; widening
            // until >> goes closes its panel onto an item.
            await page.locator('#bookmark-items .bookmark-item',
              { hasText: 'Overflow folder' }).click();
            await page.waitForSelector('.bookmark-panel-row');
            await page.setViewportSize({ width: 320, height: 700 });
            await page.waitForSelector('.bookmark-panel',
              { state: 'detached' });
            await page.ui.waitForFunction(
              () => document.activeElement.id ===
                'bookmark-overflow',
              null, { timeout: 15000, polling: 100 });
            await page.click('#bookmark-overflow');
            await page.waitForSelector('.bookmark-panel-row');
            await page.setViewportSize(
              { width: 1600, height: 700 });
            await page.waitForSelector('.bookmark-panel',
              { state: 'detached' });
            assert.notEqual(await focusedName(), 'BODY',
              'widening past >> lands focus on a standing item');
          });
      },
    );
  });
  it('SAVED-T8: a long press whose target or menu goes before the timer fires opens nothing, and a row release suppression stands at document level', async () => {
    await withShellTest(
      { contextOptions: { viewport: { width: 800, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T8', page, async () => {
          await page.evaluate((base) => {
            for (let i = 0; i < 8; i++) {
              window.Yoroxy.settings.addBookmark(
                `${base}/?b=${i}`,
                `Bookmark number ${i} with a long title`);
            }
          }, fixtureBase);
          await page.waitForSelector('#bookmark-items .bookmark-item');
          await page.ui.waitForFunction(
            () => !document.getElementById('bookmark-overflow').hidden,
            null, { timeout: 15000, polling: 100 });
          const pressItem = (pointerId) => page.ui.evaluate((id) => {
            const btn = document.querySelector(
              '#bookmark-items .bookmark-item');
            const r = btn.getBoundingClientRect();
            btn.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, pointerId: id, pointerType: 'touch',
              button: 0, clientX: r.left + 4, clientY: r.top + 4,
            }));
          }, pointerId);
          // The window runs past the 500ms long-press timer
          // (bookmark-bar.js / context-menu.js), as in LP-T1.
          const menuStaysShut = (message) => assertStable(
            () => contextMenuOpen(page),
            { windowMs: 700, expected: false, message });

          // The bar is rebuilt under the press (the bookmark's
          // title changed in another window): the pressed
          // button stands nowhere, so its timer opens no menu
          // returning focus to it, though the address stands.
          await pressItem(1);
          await page.evaluate(() => {
            const first = window.Yoroxy.settings.getBookmarks()[0];
            window.Yoroxy.settings.updateBookmark(first.url,
              { title: 'Renamed bookmark', url: first.url });
          });
          await menuStaysShut(
            'a press on a rebuilt-away button opens no menu');

          // The rebuilt button takes a press of its own.
          await pressItem(2);
          await page.waitForSelector('#ctxmenu button');
          assert.match(await page.textContent('#ctxmenu'),
            /Open in new tab/, 'a long press opens the item menu');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });

          // The bookmark is removed under the press.
          await pressItem(3);
          await page.evaluate(() => {
            const first = window.Yoroxy.settings.getBookmarks()[0];
            window.Yoroxy.settings.removeBookmark(first.url);
          });
          await menuStaysShut(
            'a press on a removed bookmark opens no menu');

          // A permission prompt stands when the timer fires:
          // no menu opens inert under it, as a tab's does not.
          // The backdrop's hidden state is the reading every
          // entrance judges (ui/overlay-state.js).
          await pressItem(4);
          await page.ui.evaluate(() => {
            document.getElementById('permission-backdrop')
              .hidden = false;
          });
          await menuStaysShut(
            'a long press opens no menu under a permission prompt');
          await page.ui.evaluate(() => {
            document.getElementById('permission-backdrop')
              .hidden = true;
          });

          // An overflow panel row's long press opens the item
          // menu over the panel; Escape closes the menu, and
          // the release click does not open the bookmark.
          await page.click('#bookmark-overflow');
          await page.waitForSelector('.bookmark-panel-row');
          await page.ui.evaluate(() => {
            const row = document.querySelector(
              '.bookmark-panel-row');
            const r = row.getBoundingClientRect();
            row.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, pointerId: 5, pointerType: 'touch',
              button: 0, clientX: r.left + 4, clientY: r.top + 4,
            }));
          });
          await page.ui.waitForFunction(
            () => document.getElementById('ctxmenu').textContent
              .includes('Open in new tab'),
            null, { timeout: 15000, polling: 100 });
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });
          const tabsBefore = await page.evaluate(
            () => window.Yoroxy.shell.tabs.getTabs().length);
          await page.ui.evaluate(() => {
            const row = document.querySelector(
              '.bookmark-panel-row');
            row.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, pointerId: 5, pointerType: 'touch',
              button: 0,
            }));
            row.dispatchEvent(new PointerEvent('click', {
              bubbles: true, pointerId: 5, pointerType: 'touch',
              button: 0,
            }));
          });
          await page.waitForTimeout(300);
          assert.equal(await page.evaluate(
            () => window.Yoroxy.shell.tabs.getTabs().length),
          tabsBefore, 'the long-press release opens nothing');
          await page.keyboard.press('Escape');
        });
      },
    );
  });
  it('SAVED-T9: bookmark folders nest, the star popup files, drag and keyboard reorder', async () => {
    await withShellTest(
      { contextOptions: { viewport: { width: 1000, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T9', page, async () => {
          // A pre-folder list reads as the bar, unchanged.
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/a`, 'Alpha', null);
            window.Yoroxy.settings.addBookmark(
              `${base}/b`, 'Beta', null);
            window.Yoroxy.settings.createBookmarkFolder(
              'Dev', null, 'dev');
            window.Yoroxy.settings.createBookmarkFolder(
              'Docs', 'dev', 'docs');
            window.Yoroxy.settings.addBookmark(
              `${base}/c`, 'Gamma', 'docs');
          }, fixtureBase);
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Dev');
          const barTitles = () => page.ui.evaluate(() =>
            [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .map((b) => b.textContent.trim()));
          assert.deepEqual(await barTitles(),
            ['Alpha', 'Beta', 'Dev'],
            'legacy bookmarks and the folder stand in order');

          // The folder opens a panel; the nested folder
          // cascades on hover; Escape closes one level.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Dev' }).click();
          await page.waitForSelector('.bookmark-panel-row');
          await page.locator('.bookmark-panel-row',
            { hasText: 'Docs' }).hover();
          await page.ui.waitForFunction(() =>
            document.querySelectorAll('.bookmark-panel').length === 2,
          null, { timeout: 15000, polling: 100 });
          assert.match(await page.textContent('#bookmark-panels'),
            /Gamma/, 'the nested panel shows its bookmark');
          await page.keyboard.press('Escape');
          await page.ui.waitForFunction(() =>
            document.querySelectorAll('.bookmark-panel').length === 0,
          null, { timeout: 15000, polling: 100 });

          // Alt+Right reorders on the bar.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Alpha' }).focus();
          await page.keyboard.press('Alt+ArrowRight');
          await page.ui.waitForFunction(() =>
            [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .map((b) => b.textContent.trim()).join() ===
              'Beta,Alpha,Dev',
          null, { timeout: 15000, polling: 100 });

          // Drag Beta onto Dev's centre files it in Dev; the
          // drag carries neither label nor address.
          const carried = await page.ui.evaluate(() => {
            const items = [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')];
            const beta = items.find(
              (b) => b.textContent.includes('Beta'));
            const dev = items.find(
              (b) => b.textContent.includes('Dev'));
            const dt = new DataTransfer();
            beta.dispatchEvent(new DragEvent('dragstart',
              { bubbles: true, dataTransfer: dt }));
            const r = dev.getBoundingClientRect();
            const at = {
              bubbles: true, dataTransfer: dt,
              clientX: r.left + r.width / 2,
              clientY: r.top + r.height / 2,
            };
            dev.dispatchEvent(new DragEvent('dragover', at));
            const into = dev.classList.contains('drop-into');
            dev.dispatchEvent(new DragEvent('drop', at));
            beta.dispatchEvent(new DragEvent('dragend',
              { bubbles: true, dataTransfer: dt }));
            return { text: dt.getData('text/plain'),
              types: [...dt.types], into };
          });
          assert.equal(carried.into, true,
            'the folder centre shows the into mark');
          assert.equal(carried.text, '',
            'the drag carries no text a drop on the address ' +
            'bar or tab strip would open as a search');
          assert.deepEqual(carried.types,
            ['application/x-yoroxy-bookmark'],
            'the drag carries only its own type, neither ' +
            'label nor address');
          await page.ui.waitForFunction(() =>
            [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .map((b) => b.textContent.trim()).join() ===
              'Alpha,Dev',
          null, { timeout: 15000, polling: 100 });

          // Move to folder… files Alpha into Docs. It is a
          // submenu: ArrowRight opens it, ArrowLeft returns
          // to the item menu on that item.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Alpha' }).click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          assert.equal(await page.ui.evaluate(() => {
            const item = [...document.querySelectorAll(
              '#ctxmenu button')]
              .find((b) => b.textContent.includes('Move to folder'));
            item.focus();
            return item.getAttribute('aria-haspopup');
          }), 'menu', 'Move to folder names its submenu');
          await page.keyboard.press('ArrowRight');
          await page.ui.waitForFunction(() =>
            document.querySelector(
              '#ctxmenu [aria-checked="true"]'),
          null, { timeout: 15000, polling: 100 });
          await page.keyboard.press('ArrowLeft');
          await page.ui.waitForFunction(() =>
            document.activeElement.textContent
              .includes('Move to folder'),
          null, { timeout: 15000, polling: 100 });
          await page.keyboard.press('ArrowRight');
          await page.ui.waitForFunction(() =>
            document.querySelector(
              '#ctxmenu [aria-checked="true"]'),
          null, { timeout: 15000, polling: 100 });
          const moveMenu = await page.ui.evaluate(() => {
            const checked = document.querySelector(
              '#ctxmenu [aria-checked="true"]');
            return {
              role: checked && checked.getAttribute('role'),
              focused: document.activeElement.textContent.trim(),
            };
          });
          assert.equal(moveMenu.role, 'menuitemradio',
            'the standing folder is a radio item, one of one');
          assert.match(moveMenu.focused, /Bookmarks bar/,
            'the move menu opens on the standing folder');
          await page.keyboard.press('d');
          await page.keyboard.press('d');
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.textContent.trim()), 'Docs',
          'type-ahead reaches the indented nested folder');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.trim() === 'Docs').click();
          });
          await page.ui.waitForFunction(() =>
            [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .map((b) => b.textContent.trim()).join() === 'Dev',
          null, { timeout: 15000, polling: 100 });

          // The star popup names and files a new bookmark,
          // and New folder creates and selects one.
          await loadFixturePath(page, fixtureBase, '/p2');
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          await page.fill('#bookmark-popup-name', 'Filed page');
          await page.click('#bookmark-popup-new-folder');
          await page.click('#bookmark-popup-done');
          await page.waitForFunction(() => {
            const list = window.Yoroxy.settings.getBookmarkNodes();
            const filed = list.find((n) => n.title === 'Filed page');
            const folder = list.find((n) => n.folder &&
              n.id === (filed && filed.parent));
            return !!folder && folder.title === 'New folder';
          }, null, { timeout: 15000, polling: 100 });

          // The popup's new folder is named where it was
          // made: rename it in the popup and Done files the
          // bookmark under the new name. (The folder just
          // made above stands as 'New folder' until renamed
          // here through a second popup.)
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          await page.click('#bookmark-popup-new-folder');
          await page.fill('#bookmark-popup-folder-name', 'Reading');
          await page.click('#bookmark-popup-done');
          await page.waitForFunction(() => {
            const list = window.Yoroxy.settings.getBookmarkNodes();
            const filed = list.find((n) => n.title === 'Filed page');
            const folder = list.find((n) => n.folder &&
              n.id === (filed && filed.parent));
            return !!folder && folder.title === 'Reading';
          }, null, { timeout: 15000, polling: 100 });

          // An open folder panel stands through a change
          // under it, redrawn in place; dropping on the
          // panel's own ground files into that folder; and
          // a folder is not offered a drop into its own
          // subtree.
          await page.evaluate((base) => {
            window.Yoroxy.settings.createBookmarkFolder(
              'Empty', null, 'empty');
            window.Yoroxy.settings.addBookmark(
              `${base}/d`, 'Delta', null);
          }, fixtureBase);
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Dev' }).click();
          await page.waitForSelector('.bookmark-panel-row');
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/e`, 'Echo', 'dev');
          }, fixtureBase);
          await page.ui.waitForFunction(() =>
            document.querySelectorAll('.bookmark-panel').length === 1 &&
            document.querySelector('.bookmark-panel')
              .textContent.includes('Echo'),
          null, { timeout: 15000, polling: 100 });
          const ground = await page.ui.evaluate(() => {
            const items = [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')];
            const delta = items.find(
              (b) => b.textContent.includes('Delta'));
            const dev = items.find(
              (b) => b.textContent.includes('Dev'));
            const panel = document.querySelector('.bookmark-panel');
            const dt = new DataTransfer();
            delta.dispatchEvent(new DragEvent('dragstart',
              { bubbles: true, dataTransfer: dt }));
            const over = new DragEvent('dragover', {
              bubbles: true, cancelable: true, dataTransfer: dt,
            });
            panel.dispatchEvent(over);
            const offered = over.defaultPrevented &&
              panel.classList.contains('drop-into');
            panel.dispatchEvent(new DragEvent('drop', {
              bubbles: true, cancelable: true, dataTransfer: dt,
            }));
            delta.dispatchEvent(new DragEvent('dragend',
              { bubbles: true, dataTransfer: dt }));
            // Dev onto its own child Docs: no drop offered.
            const dt2 = new DataTransfer();
            dev.dispatchEvent(new DragEvent('dragstart',
              { bubbles: true, dataTransfer: dt2 }));
            const docs = [...document.querySelectorAll(
              '.bookmark-panel-row')]
              .find((b) => b.textContent.includes('Docs'));
            const r = docs.getBoundingClientRect();
            const over2 = new DragEvent('dragover', {
              bubbles: true, cancelable: true, dataTransfer: dt2,
              clientX: r.left + r.width / 2,
              clientY: r.top + r.height / 2,
            });
            docs.dispatchEvent(over2);
            const refused = !over2.defaultPrevented &&
              !docs.classList.contains('drop-into');
            dev.dispatchEvent(new DragEvent('dragend',
              { bubbles: true, dataTransfer: dt2 }));
            return { offered, refused };
          });
          assert.equal(ground.offered, true,
            'the panel ground offers the drop into its folder');
          assert.equal(ground.refused, true,
            'a folder is not offered a drop into its subtree');
          await page.waitForFunction(() => {
            const list = window.Yoroxy.settings.getBookmarkNodes();
            const delta = list.find((n) => n.title === 'Delta');
            return delta && delta.parent === 'dev';
          }, null, { timeout: 15000, polling: 100 });
          await page.keyboard.press('Escape');

          // The folder chosen in the popup goes meanwhile:
          // Done keeps the bookmark in its standing folder
          // instead of filing it at the bar the select fell
          // back to.
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          // The popup's draft stands through a change
          // elsewhere even with focus outside it, as the
          // edit forms' drafts do.
          await page.fill('#bookmark-popup-name', 'Filed draft');
          await page.ui.evaluate(() =>
            document.getElementById('address').focus());
          await page.evaluate((base) => {
            window.Yoroxy.settings.updateBookmark(`${base}/p2`, {
              title: 'External rename', url: `${base}/p2`,
            });
            window.Yoroxy.settings.addBookmark(
              `${base}/external`, 'External root', null);
          }, fixtureBase);
          await page.ui.waitForFunction(() =>
            [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .some((b) => b.textContent.includes('External root')),
          null, { timeout: 15000, polling: 100 });
          assert.equal(await page.inputValue('#bookmark-popup-name'),
            'Filed draft',
            'a rename elsewhere does not overwrite the popup draft');
          await page.evaluate((base) => {
            window.Yoroxy.settings.removeBookmark(
              `${base}/external`);
          }, fixtureBase);
          await page.fill('#bookmark-popup-name', 'Filed page');
          await page.selectOption('#bookmark-popup-folder', 'empty');
          await page.evaluate(() => {
            window.Yoroxy.settings.deleteBookmarkFolder('empty');
          });
          await page.ui.waitForFunction(() =>
            document.getElementById('bookmark-popup-folder').value ===
              'empty' &&
            document.getElementById('bookmark-popup-folder')
              .selectedOptions[0].textContent
              .includes('no longer saved'),
          null, { timeout: 15000, polling: 100 });
          // New folder under the gone folder is refused
          // before a phantom folder stands in the popup.
          await page.click('#bookmark-popup-new-folder');
          assert.equal(await page.ui.evaluate(() =>
            document.getElementById(
              'bookmark-popup-folder-name-field').hidden), true,
          'no phantom folder name field stands');
          await page.ui.waitForFunction(() =>
            document.getElementById('toasts').textContent
              .includes('Choose a folder to save in'),
          null, { timeout: 15000, polling: 100 });
          await page.click('#bookmark-popup-done');
          // The name lands; the filing into the gone folder
          // does not, and that half is named, not silent.
          await page.ui.waitForFunction(
            () => document.getElementById('toasts').textContent
              .includes('was not filed there'),
            null, { timeout: 15000, polling: 100 });
          await page.waitForFunction(() => {
            const list = window.Yoroxy.settings.getBookmarkNodes();
            const filed = list.find((n) => n.title === 'Filed page');
            const folder = list.find((n) => n.folder &&
              n.id === (filed && filed.parent));
            return !!folder && folder.title === 'Reading';
          }, null, { timeout: 15000, polling: 100 });
          // Empty stands again for the subtree undo below.
          await page.evaluate(() => {
            window.Yoroxy.settings.createBookmarkFolder(
              'Empty', null, 'empty');
          });

          // At a narrow width the star folds away and the
          // menu opens the popup instead: it anchors under
          // the bar, on screen, not at the hidden star.
          await page.setViewportSize({ width: 390, height: 780 });
          await page.ui.evaluate(() =>
            document.getElementById('bookmark-btn').click());
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          const popupRect = await page.ui.evaluate(() => {
            const r = document.getElementById('bookmark-popup')
              .getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top,
              width: window.innerWidth };
          });
          assert.ok(popupRect.left >= 0 &&
            popupRect.right <= popupRect.width &&
            popupRect.top >= 0,
          'the narrow popup stands on screen: ' +
            JSON.stringify(popupRect));
          await page.keyboard.press('Escape');
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.id), 'address',
          'closing the narrow popup lands focus on the ' +
            'address bar, not the hidden star or the body');
          await page.setViewportSize({ width: 1000, height: 700 });

          // Deleting the folder from its menu removes the
          // subtree; Undo restores it whole.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Dev' }).click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.trim() === 'Delete').click();
          });
          await page.ui.waitForFunction(() =>
            ![...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .some((b) => b.textContent.includes('Dev')),
          null, { timeout: 15000, polling: 100 });
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#toasts button')]
              .find((b) => b.textContent.includes('Undo')).click();
          });
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Dev');
          const restored = await page.evaluate(() =>
            window.Yoroxy.settings.getBookmarkNodes()
              .map((n) => n.title).sort());
          assert.deepEqual(restored,
            ['Alpha', 'Beta', 'Delta', 'Dev', 'Docs', 'Echo',
              'Empty', 'Filed page', 'Gamma', 'New folder',
              'Reading'],
            'undo restored the whole subtree');

          // The edit form's folder choices follow the list
          // while it stands: a folder made elsewhere is
          // offered, and a chosen folder deleted elsewhere is
          // named as gone in the select, as in the popup.
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/root`, 'Root bookmark', null);
          }, fixtureBase);
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Root bookmark' }).click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Edit')).click();
          });
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.evaluate(() => {
            window.Yoroxy.settings.createBookmarkFolder(
              'Elsewhere', null, 'elsewhere');
          });
          await page.ui.waitForFunction(() =>
            [...document.getElementById('bookmark-edit-folder')
              .options].some((o) => o.value === 'elsewhere'),
          null, { timeout: 15000, polling: 100 });
          await page.selectOption('#bookmark-edit-folder',
            'elsewhere');
          await page.evaluate(() => {
            window.Yoroxy.settings.deleteBookmarkFolder(
              'elsewhere');
          });
          await page.ui.waitForFunction(() => {
            const select = document
              .getElementById('bookmark-edit-folder');
            return select.value === 'elsewhere' &&
              select.selectedOptions[0].textContent
                .includes('no longer saved');
          }, null, { timeout: 15000, polling: 100 });
          await page.click('#bookmark-edit-cancel');
          await page.waitForSelector('#bookmark-edit',
            { state: 'hidden' });

          // The star popup's bookmark deleted elsewhere: the
          // popup closes and focus lands back on the star,
          // not the page body.
          await page.click('#bookmark-btn');
          await page.waitForSelector('#bookmark-popup:not([hidden])');
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.id), 'bookmark-popup-name',
          'the popup opens with focus on its name field');
          await page.evaluate((base) => {
            window.Yoroxy.settings.removeBookmark(`${base}/p2`);
          }, fixtureBase);
          await page.waitForSelector('#bookmark-popup',
            { state: 'hidden' });
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.tagName + '#' +
            document.activeElement.id + '.' +
            document.activeElement.className), 'BUTTON#bookmark-btn.tool-btn',
          'the popup closing under focus lands on the star');

          // A stale bar action naming a bookmark or folder
          // that no longer stands is named in a toast, not
          // silently dropped.
          await page.ui.evaluate(() => {
            const origin = new URL(location.href).origin;
            window.parent.postMessage({
              type: 'ui:bookmark', action: 'open',
              url: 'https://gone.example/', title: '',
              address: '', id: '', parent: '', index: -1,
            }, origin);
            window.parent.postMessage({
              type: 'ui:bookmark', action: 'openAll',
              url: '', title: '', address: '',
              id: 'gone-folder', parent: '', index: -1,
            }, origin);
          });
          await page.ui.waitForFunction(() => {
            const text = document.getElementById('toasts')
              .textContent;
            return text.includes(
              'That bookmark is no longer saved.') &&
              text.includes('That folder is no longer saved.');
          }, null, { timeout: 15000, polling: 100 });
        });
      },
    );
  });
  it('SAVED-T10: popup folder name lands on Remove and on a second New folder, one editor per bookmark, empty panel item, drop on a gone target named, bar menu focus returns', async () => {
    await withShellTest(
      { contextOptions: { viewport: { width: 1000, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T10', page, async () => {
          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/a`, 'Alpha', null);
            window.Yoroxy.settings.createBookmarkFolder(
              'Empty', null, 'empty');
          }, fixtureBase);
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Alpha');

          // An empty folder's panel names its emptiness as a
          // disabled menu item, not loose text.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Empty' }).click();
          await page.waitForSelector('.bookmark-panel-empty');
          assert.deepEqual(await page.ui.evaluate(() => {
            const empty = document.querySelector(
              '.bookmark-panel-empty');
            return [empty.getAttribute('role'),
              empty.getAttribute('aria-disabled')];
          }), ['menuitem', 'true'],
          'the empty panel stands as a disabled menu item');
          await page.keyboard.press('Escape');

          // A drop whose target went while the drag was in
          // hand moves nothing and says so.
          await page.ui.evaluate(() => {
            const items = [...document.querySelectorAll(
              '#bookmark-items .bookmark-item')];
            const alpha = items.find(
              (b) => b.textContent.includes('Alpha'));
            const empty = items.find(
              (b) => b.textContent.includes('Empty'));
            const dt = new DataTransfer();
            alpha.dispatchEvent(new DragEvent('dragstart',
              { bubbles: true, dataTransfer: dt }));
            window.__dropTarget = empty;
            window.__dropDt = dt;
          });
          await page.evaluate(() => {
            window.Yoroxy.settings.deleteBookmarkFolder('empty');
          });
          await page.ui.waitForFunction(() =>
            ![...document.querySelectorAll(
              '#bookmark-items .bookmark-item')]
              .some((b) => b.textContent.includes('Empty')),
          null, { timeout: 15000, polling: 100 });
          await page.ui.evaluate(() => {
            window.__dropTarget.dispatchEvent(new DragEvent(
              'drop', { bubbles: true,
                dataTransfer: window.__dropDt }));
          });
          await page.ui.waitForFunction(() =>
            document.getElementById('toasts').textContent
              .includes('nothing was moved'),
          null, { timeout: 15000, polling: 100 });

          // The star popup's new folder keeps the name typed
          // for it when a second New folder replaces the
          // field, and when Remove ends the popup instead of
          // Done.
          await loadFixturePath(page, fixtureBase, '/a');
          await page.click('#bookmark-btn');
          await page.waitForSelector(
            '#bookmark-popup:not([hidden])');
          await page.click('#bookmark-popup-new-folder');
          await page.fill('#bookmark-popup-folder-name', 'First');
          await page.click('#bookmark-popup-new-folder');
          await page.fill('#bookmark-popup-folder-name', 'Second');
          await page.click('#bookmark-popup-remove');
          await page.waitForFunction(() => {
            const titles = window.Yoroxy.settings
              .getBookmarkNodes()
              .filter((n) => n.folder).map((n) => n.title);
            return titles.includes('First') &&
              titles.includes('Second');
          }, null, { timeout: 15000, polling: 100 });

          await page.evaluate((base) => {
            window.Yoroxy.settings.addBookmark(
              `${base}/a`, 'Alpha', null);
          }, fixtureBase);
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Alpha');

          // One editor per bookmark: the edit form standing
          // for Alpha, the star does not open the popup over
          // it; the popup standing, Edit does not open the
          // form under it.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Alpha' }).click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Edit'))
              .click();
          });
          await page.waitForSelector(
            '#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-title', 'Alpha draft');
          await page.click('#bookmark-btn');
          assert.equal(await page.ui.evaluate(() =>
            document.getElementById('bookmark-popup').hidden),
          true, 'no popup over the edit form for one bookmark');
          assert.equal(
            await page.inputValue('#bookmark-edit-title'),
            'Alpha draft', 'the form draft stands');
          await page.click('#bookmark-edit-cancel');
          await page.click('#bookmark-btn');
          await page.waitForSelector(
            '#bookmark-popup:not([hidden])');
          await page.fill('#bookmark-popup-name', 'Alpha popup');
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Alpha' }).focus();
          await page.keyboard.press('Shift+F10');
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Edit'))
              .click();
          });
          assert.equal(await page.ui.evaluate(() =>
            document.getElementById('bookmark-edit').hidden),
          true, 'no edit form under the popup for one bookmark');
          assert.equal(
            await page.inputValue('#bookmark-popup-name'),
            'Alpha popup', 'the popup draft stands');
          await page.click('#bookmark-popup-done');

          // The star pressed again over its own popup keeps
          // the draft; the bookmark deleted elsewhere while
          // the popup stands still lands the folder name
          // typed in it.
          await page.click('#bookmark-btn');
          await page.waitForSelector(
            '#bookmark-popup:not([hidden])');
          await page.fill('#bookmark-popup-name', 'Draft again');
          await page.click('#bookmark-btn');
          assert.equal(
            await page.inputValue('#bookmark-popup-name'),
            'Draft again', 'reopening keeps the popup draft');
          await page.click('#bookmark-popup-new-folder');
          await page.fill('#bookmark-popup-folder-name', 'Kept');
          await page.evaluate((base) => {
            window.Yoroxy.settings.removeBookmark(`${base}/a`);
          }, fixtureBase);
          await page.waitForFunction(() =>
            window.Yoroxy.settings.getBookmarkNodes()
              .some((n) => n.folder && n.title === 'Kept'),
          null, { timeout: 15000, polling: 100 });
          await page.ui.waitForFunction(() =>
            document.getElementById('bookmark-popup').hidden,
          null, { timeout: 15000, polling: 100 });

          // The bar ground's menu returns focus to the
          // control it stood on, not the page body: the bar
          // itself cannot take focus back.
          await page.click('#address');
          await page.ui.evaluate(() => {
            document.getElementById('bookmark-bar')
              .dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, clientX: 850, clientY: 10,
              }));
          });
          await page.waitForSelector('#ctxmenu button');
          await page.keyboard.press('Escape');
          await page.ui.waitForFunction(() =>
            document.getElementById('ctxmenu').hidden,
          null, { timeout: 15000, polling: 100 });
          assert.equal(await page.ui.evaluate(() =>
            document.activeElement.id), 'address',
          'Escape from the bar menu lands back on the address bar');
        });
      },
    );
  });

  it('SAVED-T11: a folder panel cycles Tab, steps by ten, type-ahead jumps, and a nested edit lands focus on its root folder', async () => {
    await withShellTest(
      { contextOptions: { viewport: { width: 1000, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T11', page, async () => {
          await page.evaluate((base) => {
            const S = window.Yoroxy.settings;
            S.addBookmark(`${base}/first`, 'First', null);
            S.createBookmarkFolder('Shelf', null, 'shelf');
            for (let i = 1; i <= 12; i++) {
              S.addBookmark(`${base}/p2?item=${i}`,
                `Item ${String(i).padStart(2, '0')}`, 'shelf');
            }
            S.addBookmark(`${base}/z`, 'Zebra', 'shelf');
            S.createBookmarkFolder('Inner', 'shelf', 'inner');
            S.createBookmarkFolder('Deep', 'inner', 'deep');
          }, fixtureBase);
          await page.waitForSelector(
            '#bookmark-items .bookmark-item >> text=Shelf');
          const focusedText = () => page.ui.evaluate(() =>
            document.activeElement.textContent.trim());
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Shelf' }).focus();
          await page.keyboard.press('ArrowDown');
          await page.waitForSelector('.bookmark-panel-row');
          assert.equal(await focusedText(), 'Item 01',
            'ArrowDown opens the panel on its first row');

          // Tab is the menu's: it wraps inside the panel
          // instead of leaving it standing open.
          await page.keyboard.press('Shift+Tab');
          assert.equal(await focusedText(), 'Inner',
            'Shift+Tab wraps to the last row');
          await page.keyboard.press('Tab');
          assert.equal(await focusedText(), 'Item 01',
            'Tab wraps back to the first row');
          assert.equal(await page.ui.evaluate(() =>
            document.querySelectorAll('.bookmark-panel').length), 1,
          'the panel stays open through Tab');

          await page.keyboard.press('PageDown');
          assert.equal(await focusedText(), 'Item 11',
            'PageDown steps ten rows');
          await page.keyboard.press('PageUp');
          assert.equal(await focusedText(), 'Item 01',
            'PageUp steps back ten rows');

          await page.keyboard.type('zeb');
          assert.equal(await focusedText(), 'Zebra',
            'typing a name jumps to it');
          await page.keyboard.press('Escape');
          await page.ui.waitForFunction(() =>
            document.querySelectorAll('.bookmark-panel').length === 0,
          null, { timeout: 15000, polling: 100 });
          assert.equal(await focusedText(), 'Shelf',
            'Escape lands back on the folder');

          // Renaming the nested folder and cancelling lands
          // focus on the root folder that holds it, not on
          // the bar's first item.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Shelf' }).click();
          await page.waitForSelector('.bookmark-panel-row');
          await page.locator('.bookmark-panel-row',
            { hasText: 'Inner' }).hover();
          await page.ui.waitForFunction(() =>
            document.querySelectorAll('.bookmark-panel').length === 2,
          null, { timeout: 15000, polling: 100 });
          await page.locator('.bookmark-panel-row',
            { hasText: 'Deep' }).click({ button: 'right' });
          await page.waitForSelector('#ctxmenu button');
          await page.ui.evaluate(() => {
            [...document.querySelectorAll('#ctxmenu button')]
              .find((b) => b.textContent.includes('Rename')).click();
          });
          await page.waitForSelector(
            '#bookmark-folder-edit:not([hidden])');
          await page.keyboard.press('Escape');
          await page.ui.waitForFunction(() =>
            document.getElementById('bookmark-folder-edit').hidden,
          null, { timeout: 15000, polling: 100 });
          assert.equal(await focusedText(), 'Shelf',
            'cancelling a nested folder edit lands on its ' +
            'root folder');
        });
      },
    );
  });


  it('SAVED-T12: untouched and partial popup and bar-form saves do not undo changes made elsewhere', async () => {
    await withShellTest(
      { contextOptions: { viewport: { width: 1000, height: 700 } } },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('SAVED-T12', page, async () => {
          await page.evaluate((base) => {
            const S = window.Yoroxy.settings;
            S.createBookmarkFolder('Docs', null, 'docs');
            S.createBookmarkFolder('Other', null, 'other');
            S.addBookmark(`${base}/a`, 'Alpha', 'docs');
            S.addBookmark(`${base}/b`, 'Beta', null);
            S.addBookmark(`${base}/c`, 'Gamma', null);
          }, fixtureBase);
          const node = (suffix) => page.evaluate((url) =>
            window.Yoroxy.settings.getBookmarkNodes()
              .find((n) => !n.folder && n.url === url),
            `${fixtureBase}${suffix}`);
          const menuClick = async (text) => {
            await page.waitForSelector('#ctxmenu button');
            await page.ui.evaluate((label) => {
              [...document.querySelectorAll('#ctxmenu button')]
                .find((b) => b.textContent.includes(label)).click();
            }, text);
          };

          // Untouched popup: renamed and moved elsewhere
          // while it stood; Done writes nothing back.
          await loadFixturePath(page, fixtureBase, '/a');
          await page.click('#bookmark-btn');
          await page.waitForSelector(
            '#bookmark-popup:not([hidden])');
          await page.evaluate((base) => {
            window.Yoroxy.settings.updateBookmark(`${base}/a`, {
              title: 'External', url: `${base}/a`, parent: 'other',
            });
          }, fixtureBase);
          await page.click('#bookmark-popup-done');
          await page.waitForSelector('#bookmark-popup',
            { state: 'hidden' });
          assert.equal((await node('/a')).title, 'External',
            'an untouched popup does not rename it back');
          assert.equal((await node('/a')).parent, 'other',
            'an untouched popup does not move it back');

          // Filing-only popup change: the rename made
          // elsewhere meanwhile stands.
          await page.click('#bookmark-btn');
          await page.waitForSelector(
            '#bookmark-popup:not([hidden])');
          await page.selectOption('#bookmark-popup-folder', 'docs');
          await page.evaluate((base) => {
            window.Yoroxy.settings.updateBookmark(`${base}/a`, {
              title: 'Again', url: `${base}/a`, parent: 'other',
            });
          }, fixtureBase);
          await page.click('#bookmark-popup-done');
          await page.waitForFunction((base) => {
            const n = window.Yoroxy.settings.getBookmarkNodes()
              .find((x) => !x.folder && x.url === `${base}/a`);
            return n && n.parent === 'docs';
          }, fixtureBase, { timeout: 15000, polling: 100 });
          assert.equal((await node('/a')).title, 'Again',
            'a filing-only popup save keeps the standing name');

          // Untouched bar edit form over Beta.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Beta' }).click({ button: 'right' });
          await menuClick('Edit');
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.evaluate((base) => {
            window.Yoroxy.settings.updateBookmark(`${base}/b`, {
              title: 'Beta external', url: `${base}/b`,
              parent: 'docs',
            });
          }, fixtureBase);
          await page.click('#bookmark-edit-save');
          await page.waitForSelector('#bookmark-edit',
            { state: 'hidden' });
          assert.equal((await node('/b')).title, 'Beta external');
          assert.equal((await node('/b')).parent, 'docs',
            'an untouched bar form does not move it back');

          // Address-only bar edit: the standing name stands.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Gamma' }).click({ button: 'right' });
          await menuClick('Edit');
          await page.waitForSelector('#bookmark-edit:not([hidden])');
          await page.fill('#bookmark-edit-address',
            `${fixtureBase}/c2`);
          await page.evaluate((base) => {
            window.Yoroxy.settings.updateBookmark(`${base}/c`, {
              title: 'Gamma external', url: `${base}/c`,
              parent: null,
            });
          }, fixtureBase);
          await page.click('#bookmark-edit-save');
          await page.waitForFunction((base) =>
            window.Yoroxy.settings.getBookmarkNodes()
              .some((n) => !n.folder && n.url === `${base}/c2`),
          fixtureBase, { timeout: 15000, polling: 100 });
          assert.equal((await node('/c2')).title, 'Gamma external',
            'an address-only save keeps the standing name');

          // Name-only folder form: a move made elsewhere
          // meanwhile stands.
          await page.locator('#bookmark-items .bookmark-item',
            { hasText: 'Docs' }).click({ button: 'right' });
          await menuClick('Rename');
          await page.waitForSelector(
            '#bookmark-folder-edit:not([hidden])');
          await page.fill('#bookmark-folder-name', 'Docs renamed');
          await page.evaluate(() => {
            window.Yoroxy.settings.moveBookmarkNode(
              { folderId: 'docs' }, 'other');
          });
          await page.click('#bookmark-folder-save');
          await page.waitForFunction(() => {
            const n = window.Yoroxy.settings.getBookmarkNodes()
              .find((x) => x.folder && x.id === 'docs');
            return n && n.title === 'Docs renamed';
          }, null, { timeout: 15000, polling: 100 });
          const docs = await page.evaluate(() =>
            window.Yoroxy.settings.getBookmarkNodes()
              .find((n) => n.folder && n.id === 'docs'));
          assert.equal(docs.parent, 'other',
            'a name-only folder save does not move it back');
        });
      },
    );
  });

});
