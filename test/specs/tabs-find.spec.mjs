/*
 * Find in page (FR-TAB-20): Ctrl+F / Ctrl+G / F3 and the main
 * menu's Find item, in the interface, in a proxied page and on
 * internal pages; per-tab bar state; highlighting without
 * rewriting the page's DOM; the count, stepping and scrolling;
 * and what is not searched (hidden text, form-field values,
 * closed shadow trees) against what is (open shadow trees,
 * slotted text, nested frames).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { assertStable } from '../support/stable.mjs';
import { browserEngineName } from '../support/browser.mjs';
import {
  activeFrame,
  loadFixturePath,
  tabsInfo,
  typeAddress,
  waitForActiveTab,
  waitForTabCount,
  withShellTest,
} from '../support/shell.mjs';

async function waitCount(page, text) {
  await page.ui.waitForFunction(
    (want) => document.getElementById('find-count').textContent === want,
    text,
    { timeout: 15000, polling: 100 }
  );
  assert.equal(await page.locator('#find-count').textContent(), text);
}

async function waitBar(page, open) {
  await page.ui.waitForFunction(
    (want) => document.getElementById('find-bar').hidden === !want,
    open,
    { timeout: 15000, polling: 100 }
  );
}

/* The highlights the shell painted in one document: every match
 * in the all-matches highlight and the current match's text and
 * place in the viewport. Where the browser has no Highlight API
 * the current match is the selection instead. */
function highlightInfo(frame) {
  return frame.evaluate(() => {
    const out = { all: [], current: null, currentInView: false, api: false };
    if (window.CSS && CSS.highlights) {
      out.api = true;
      for (const [name, highlight] of CSS.highlights) {
        if (!name.startsWith('yoroxy-find-')) continue;
        const ranges = [...highlight];
        if (name.startsWith('yoroxy-find-current-')) {
          if (ranges.length) {
            out.current = ranges[0].toString();
            const rect = ranges[0].getBoundingClientRect();
            out.currentInView = rect.bottom > 0 && rect.top < window.innerHeight;
          }
        } else {
          out.all = ranges.map((r) => r.toString());
        }
      }
    }
    if (!out.current) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) {
        out.current = selection.toString();
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        out.currentInView = rect.bottom > 0 && rect.top < window.innerHeight;
      }
    }
    return out;
  });
}

describe('find in page', () => {
  it('T-99: Ctrl+F from the page, typing, count, highlights, stepping, no match, Escape', async () => {
    await withShellTest({ loadPath: '/find' }, async (page) => {
      await withFailureArtifacts('T-99', page, async () => {
        const frame = await activeFrame(page);
        await frame.locator('#m1').click();

        // A chord the page dispatches itself opens nothing.
        await frame.evaluate(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true,
          }));
        });
        await assertStable(() => page.locator('#find-bar').isVisible(), {
          windowMs: 300,
          expected: false,
          message: 'a page-dispatched Ctrl+F does not open the bar',
        });

        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        assert.equal(await page.ui.evaluate(
          () => document.activeElement.id), 'find-input',
          'the bar takes focus');

        // Six matches: one, two (case-insensitive), three (split
        // across a <b>), inner (nested frame), shadow (open tree)
        // and slotted. Hidden text, field values, script text and
        // the closed tree do not count.
        await page.keyboard.type('needle');
        await waitCount(page, '1/6');
        let info = await highlightInfo(frame);
        // Both engines ship the Highlight API (measured on
        // Chromium and Firefox), so its absence is a failure to
        // state, not a reason to skip the all-matches judgement:
        // if an engine drops it, this fails and the selection
        // fallback becomes the judged path on purpose.
        assert.equal(info.api, true,
          `the Highlight API is present on ${browserEngineName()}`);
        assert.deepEqual(info.all.map((t) => t.toLowerCase()),
          ['needle', 'needle', 'needle', 'needle', 'needle'],
          'the top document holds five of the six matches');
        assert.equal(info.current.toLowerCase(), 'needle');
        assert.equal(info.currentInView, true, 'the first match is in view');
        const inner = frame.childFrames()[0];
        assert.ok(inner, 'the nested frame is there');
        const innerInfo = await highlightInfo(inner);
        assert.equal(innerInfo.api, true,
          `the Highlight API is present in the nested frame on ${browserEngineName()}`);
        assert.deepEqual(innerInfo.all, ['needle'],
          'the nested frame match is highlighted in its document');
        // The page DOM is not rewritten to highlight: no <mark>.
        assert.equal(await frame.evaluate(
          () => document.querySelectorAll('mark').length), 0);

        // Enter steps below the fold and scrolls the match in.
        await page.keyboard.press('Enter');
        await waitCount(page, '2/6');
        info = await highlightInfo(frame);
        assert.equal(info.current, 'Needle', 'the capitalised match is current');
        assert.equal(info.currentInView, true, 'stepping scrolled it in view');
        assert.ok(await frame.evaluate(() => window.scrollY) > 0,
          'the page scrolled');

        // Shift+Enter, the buttons, Ctrl+G and F3 all step.
        await page.keyboard.press('Shift+Enter');
        await waitCount(page, '1/6');
        await page.click('#find-next');
        await waitCount(page, '2/6');
        await page.click('#find-prev');
        await waitCount(page, '1/6');
        await page.keyboard.press('Control+g');
        await waitCount(page, '2/6');
        await page.keyboard.press('Control+Shift+g');
        await waitCount(page, '1/6');
        await page.keyboard.press('F3');
        await waitCount(page, '2/6');
        await page.keyboard.press('Shift+F3');
        await waitCount(page, '1/6');
        // Stepping wraps at both ends.
        await page.keyboard.press('Shift+Enter');
        await waitCount(page, '6/6');
        await page.keyboard.press('Enter');
        await waitCount(page, '1/6');

        // No match: 0/0, marked, and stepping does nothing.
        await page.fill('#find-input', 'zzzznope');
        await waitCount(page, '0/0');
        assert.equal(await page.ui.evaluate(
          () => document.getElementById('find-count')
            .classList.contains('is-none')), true,
          'the count is marked as no match');
        assert.equal(await page.locator('#find-next').isDisabled(), true);
        await page.keyboard.press('Enter');
        await waitCount(page, '0/0');

        // Escape closes the bar and focus returns to the page;
        // the highlights go with it.
        await page.fill('#find-input', 'needle');
        await waitCount(page, '1/6');
        await page.keyboard.press('Escape');
        await waitBar(page, false);
        assert.equal(await page.evaluate(
          () => document.activeElement.classList.contains('tab-frame')),
        true, 'focus is back on the tab frame');
        info = await highlightInfo(frame);
        assert.deepEqual(info.all, [], 'the highlights are cleared');

        // Reopening keeps the query, selected, and searches again.
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await waitCount(page, '1/6');
        assert.equal(await page.locator('#find-input').inputValue(), 'needle');
        assert.equal(await page.ui.evaluate(() => {
          const input = document.getElementById('find-input');
          return input.selectionStart === 0 &&
            input.selectionEnd === input.value.length;
        }), true, 'the query is selected on reopen');

        // The main menu's Find item, with its chord named.
        await page.keyboard.press('Escape');
        await waitBar(page, false);
        await page.click('#menu-btn');
        const item = page.getByRole('menuitem', { name: /Find/ });
        assert.match(await item.textContent(), /Ctrl\+F/);
        await item.click();
        await waitBar(page, true);
        await waitCount(page, '1/6');
      });
    });
  });

  it('T-99b: Escape from inside the page closes the bar, unless the page claims it', async () => {
    await withShellTest({ loadPath: '/find' }, async (page) => {
      await withFailureArtifacts('T-99b', page, async () => {
        const frame = await activeFrame(page);
        await frame.locator('#m1').click();
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await page.keyboard.type('needle');
        await waitCount(page, '1/6');

        // Focus back in the page: Escape still closes the bar.
        await frame.locator('#m1').click();
        await page.keyboard.press('Escape');
        await waitBar(page, false);

        // A page handler that claims Escape keeps it: the bar
        // stays open.
        await frame.evaluate(() => {
          window.__claimEscape = (ev) => {
            if (ev.key === 'Escape') ev.preventDefault();
          };
          document.addEventListener('keydown', window.__claimEscape);
        });
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await frame.locator('#m1').click();
        await page.keyboard.press('Escape');
        await assertStable(() => page.locator('#find-bar').isVisible(), {
          windowMs: 400,
          expected: true,
          message: 'a page-claimed Escape does not close the bar',
        });
        await frame.evaluate(() => {
          document.removeEventListener('keydown', window.__claimEscape);
        });
        await page.keyboard.press('Escape');
        await waitBar(page, false);
      });
    });
  });

  it('T-100: the bar state is per tab, navigation and reload re-search, internal pages search', async () => {
    await withShellTest({ loadPath: '/find' }, async (page, { fixtureBase }) => {
      await withFailureArtifacts('T-100', page, async () => {
        await page.click('#address');
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await page.keyboard.type('needle');
        await waitCount(page, '1/6');
        await page.keyboard.press('Enter');
        await waitCount(page, '2/6');

        // A second tab has its own bar: closed, then its own query.
        await page.click('#new-tab-btn');
        await waitForTabCount(page, 2);
        await waitBar(page, false);
        await loadFixturePath(page, fixtureBase, '/p3');
        await page.click('#address');
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await page.keyboard.type('Page');
        await waitCount(page, '1/1');

        // Back on the first tab its bar, query and place stand.
        // Both tabs have the bar open, so visibility alone does
        // not say the switch landed: wait for the query itself.
        await page.locator('.tab:nth-child(1)').click();
        await page.ui.waitForFunction(
          () => document.getElementById('find-input').value === 'needle',
          null, { timeout: 15000, polling: 100 });
        await waitBar(page, true);
        await waitCount(page, '2/6');

        // Navigating the tab re-searches the new page; going back
        // and reloading search again.
        await loadFixturePath(page, fixtureBase, '/p2');
        await waitCount(page, '0/0');
        await page.click('#back-btn');
        await waitForActiveTab(page, (t) => t.title === 'Find fixture' && t.loadState !== 'loading');
        /* The fresh search lands on the first match at or below
         * the restored scroll position, which differs by engine. */
        await page.ui.waitForFunction(
          () => /^[12]\/6$/.test(
            document.getElementById('find-count').textContent),
          null, { timeout: 15000, polling: 100 });
        // Reload: mark the document first, because "not loading"
        // and the find count are both already true of the page
        // before the reload, and only a fresh document proves the
        // re-search ran on the reloaded page.
        const beforeReload = await activeFrame(page);
        await beforeReload.evaluate(() => { window.__beforeReload = true; });
        await page.click('#reload-btn');
        await beforeReload.waitForFunction(
          () => window.__beforeReload === undefined,
          null, { timeout: 15000, polling: 100 });
        await page.ui.waitForFunction(
          () => /^[12]\/6$/.test(
            document.getElementById('find-count').textContent),
          null, { timeout: 15000, polling: 100 });

        // An internal page searches too, from inside the page.
        await typeAddress(page, 'yoroxy://settings/shortcuts');
        await waitForActiveTab(page,
          (t) => t.internalName === 'settings' && t.loadState !== 'loading');
        const frame = await activeFrame(page);
        await frame.locator('body').click();
        await frame.waitForFunction(() => document.hasFocus(), null, { polling: 100 });
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await page.fill('#find-input', 'Ctrl+F');
        await page.ui.waitForFunction(
          () => /^[1-9]\d*\/[1-9]\d*$/.test(
            document.getElementById('find-count').textContent),
          null, { timeout: 15000, polling: 100 });
        /* Escape returns focus to the internal page, and Ctrl+G
         * from inside it reopens the bar on the retained query. */
        await page.keyboard.press('Escape');
        await waitBar(page, false);
        await page.waitForFunction(
          () => document.activeElement &&
            document.activeElement.classList.contains('tab-frame'), null, { polling: 100 });
        await page.keyboard.press('Control+g');
        await waitBar(page, true);
        assert.equal(await page.locator('#find-input').inputValue(),
          'Ctrl+F');
        await page.keyboard.press('Escape');
        await waitBar(page, false);
        const tabs = await tabsInfo(page);
        assert.equal(tabs.length, 2, 'no tab was opened by searching');
      });
    });
  });

  it('T-101: selection seeding, a page that changes, the match cap, zoomed stepping', async () => {
    await withShellTest({ loadPath: '/find' }, async (page) => {
      await withFailureArtifacts('T-101', page, async () => {
        const frame = await activeFrame(page);

        // Selected text seeds the bar on open.
        await frame.evaluate(() => {
          const node = document.getElementById('alpha').firstChild;
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEnd(node, 5);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        });
        await frame.locator('#alpha').click();
        await frame.evaluate(() => {
          const node = document.getElementById('alpha').firstChild;
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEnd(node, 5);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        });
        await page.keyboard.press('Control+f');
        await waitBar(page, true);
        await waitCount(page, '1/1');
        assert.equal(await page.locator('#find-input').inputValue(), 'alpha',
          'the selection seeded the query');

        // The page adds a match under the open bar: the count
        // follows without typing again.
        await page.fill('#find-input', 'needle');
        await waitCount(page, '1/6');
        await frame.locator('#add').click();
        await waitCount(page, '1/7');

        // The match cap: a page full of matches counts to the cap
        // and says so with a +.
        await frame.evaluate(() => {
          const host = document.getElementById('added');
          for (let i = 0; i < 1500; i++) {
            const span = document.createElement('span');
            span.textContent = 'needle ';
            host.appendChild(span);
          }
        });
        await page.click('#find-input');
        await page.fill('#find-input', 'needle');
        await page.ui.waitForFunction(
          () => /^\d+\/1000\+$/.test(
            document.getElementById('find-count').textContent),
          null, { timeout: 15000, polling: 100 });

        // Exactly at the cap there is no +: a word occurring
        // exactly 1000 times counts 1/1000.
        await frame.evaluate(() => {
          const host = document.getElementById('added');
          for (let i = 0; i < 1000; i++) {
            const span = document.createElement('span');
            span.textContent = 'capmatch ';
            host.appendChild(span);
          }
        });
        await page.fill('#find-input', 'capmatch');
        await waitCount(page, '1/1000');

        // At 200% zoom stepping still scrolls the match in view.
        await page.fill('#find-input', 'alpha');
        await waitCount(page, '1/1');
        for (let i = 0; i < 5; i++) await page.keyboard.press('Control+Equal');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().zoom === 200,
          null, { timeout: 15000, polling: 100 });
        await page.fill('#find-input', 'needle');
        await page.ui.waitForFunction(
          () => document.getElementById('find-count').textContent
            .startsWith('1/'),
          null, { timeout: 15000, polling: 100 });
        await page.keyboard.press('Enter');
        const info = await highlightInfo(frame);
        assert.equal(info.currentInView, true,
          'the current match is in view at 200%');
      });
    });
  });
});
