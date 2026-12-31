/*
 * FR-EN-05: no Japanese characters anywhere in the visible UI, including
 * text that only appears after some interaction (toasts, dialogs, error
 * pages, validation messages) — not just the static markup checked by a
 * one-time source scan.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { pollUntil } from '../support/stable.mjs';
import {
  activeFrame,
  typeAddress,
  waitForActiveTab,
  withShellTest,
} from '../support/shell.mjs';

/*
 * Japanese text in any of its spellings: CJK radicals and strokes,
 * symbols and punctuation (the iteration mark included), hiragana,
 * katakana and its phonetic extensions, kanji (unified, extension
 * A, the astral extensions, and the compatibility ideographs),
 * and the fullwidth/halfwidth forms.
 */
const JAPANESE_RE =
  /[\u2e80-\u31ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u{20000}-\u{2fa1f}]/u;

function assertNoJapanese(text, where) {
  assert.doesNotMatch(text || '', JAPANESE_RE, `unexpected Japanese text in ${where}: ${JSON.stringify(text)}`);
}

/*
 * A whole document: its title, its visible text, and the text its
 * attributes carry (title, aria-label, placeholder, alt) - the
 * attribute strings are UI text a screen reader or a hover shows,
 * and innerText alone never sees them.
 */
async function assertDocumentEnglish(frame, where) {
  const texts = await frame.evaluate(() => {
    const attributes = [];
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder], [alt]')) {
      for (const name of ['title', 'aria-label', 'placeholder', 'alt']) {
        const value = el.getAttribute(name);
        if (value) attributes.push(`${name}=${value}`);
      }
    }
    return { title: document.title, text: document.body.innerText, attributes };
  });
  assertNoJapanese(texts.title, `${where} document title`);
  assertNoJapanese(texts.text, where);
  for (const attribute of texts.attributes) {
    assertNoJapanese(attribute, `${where} attribute`);
  }
}

describe('i18n: English-only UI', () => {
  it('T-34: static pages (New Tab, Settings, Error) contain no Japanese', async () => {
    await withShellTest({ injected: true }, async (page) => {
      await withFailureArtifacts('T-34', page, async () => {
        await assertDocumentEnglish(page.ui, 'the shell chrome');

        let frame = await activeFrame(page);
        await assertDocumentEnglish(frame, 'New Tab');

        await page.click('#settings-btn');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'settings' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
        );
        frame = await activeFrame(page);
        await assertDocumentEnglish(frame, 'Settings');

        await typeAddress(page, 'yoroxy://foo');
        await waitForActiveTab(page, (t) => t.internalName === 'error' && t.loadState !== 'loading');
        frame = await activeFrame(page);
        await assertDocumentEnglish(frame, 'Error page');
      });
    });
  });

  it('T-78: dynamic strings (toasts, dialogs, validation errors) contain no Japanese', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('T-78', page, async () => {
        // Tab-limit toast, at the fixed limit of 100: the
        // button's own click handler is driven in-page.
        await page.ui.evaluate(() => {
          const btn = document.getElementById('new-tab-btn');
          for (let i = 0; i < 101; i++) btn.click();
        });
        const toastText = await pollUntil(
          () => page.textContent('#toasts').catch(() => ''),
          (text) => /Tab limit reached \(100\)/.test(text),
          { timeoutMs: 15000, pollMs: 100,
            message: 'the tab-limit toast is shown' },
        );
        assertNoJapanese(toastText, 'tab-limit toast');

        // Free up room before opening Settings (we're at the tab cap).
        await page.evaluate(() => {
          const tabs = window.Yoroxy.shell.tabs;
          while (tabs.getTabs().length > 1) {
            tabs.close(tabs.getTabs()[tabs.getTabs().length - 1].id);
          }
        });
        assert.equal(
          await page.evaluate(() => window.Yoroxy.shell.tabs.getTabs().length),
          1,
          'closing down to one tab'
        );

        // Settings validation errors + reset-confirmation dialog.
        await page.click('#settings-btn');
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().internalName === 'settings' && window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 }
        );
        const frame = await activeFrame(page);
        await assertDocumentEnglish(frame, 'Settings (dynamic)');
        await assertDocumentEnglish(page.ui, 'the shell chrome (dynamic)');
        await frame.fill('#add-name', 'google');
        await frame.fill('#add-url', 'https://x.com/?q=%s');
        await frame.click('#add-form button[type=submit]');
        // Non-empty first: an absent or blank message has no
        // Japanese in it either, and would pass the check below
        // without the validation error ever showing.
        const nameError = await frame.textContent('#add-name-error');
        assert.ok(nameError && nameError.trim(), 'the engine name validation error is shown');
        assertNoJapanese(nameError, 'engine name validation error');

        await frame.click('#reset-btn');
        const confirmText = await frame.textContent('#confirm-text');
        assert.ok(confirmText && confirmText.trim(), 'the reset confirmation dialog text is shown');
        assertNoJapanese(confirmText, 'reset confirmation dialog');
        await frame.click('#confirm-dialog button[value="cancel"]');

        // The menus' strings exist only while a menu is open: the
        // main menu, then a tab's context menu.
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await assertDocumentEnglish(page.ui, 'the shell chrome (main menu open)');
        await page.keyboard.press('Escape');
        await page.locator('.tab').first().click({ button: 'right' });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await assertDocumentEnglish(page.ui, 'the shell chrome (tab context menu open)');
      });
    });
  });
});
