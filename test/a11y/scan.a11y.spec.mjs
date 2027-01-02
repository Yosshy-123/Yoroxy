/*
 * Automated accessibility scanning (A-01..A-11).
 *
 * A-01 uses axe-core against the shell chrome (both tab layouts,
 * the whole shell over a New Tab page, the shell with the http
 * warning standing, and each overlay state: the drawer, main
 * menu, tab menu, site panel, find bar, address suggestions,
 * the bookmarks bar's edit form, and the permission prompt).
 * A-01b scans the standalone internal pages
 * (New Tab, Settings - its site-permission rows populated as
 * well as empty - History, Bookmarks, Downloads, Version,
 * and Error, with the confirm dialog overflowing on Settings),
 * and measures a populated saved row's action text as
 * rendered, in both themes, under prefers-contrast, and
 * with the row and with the danger button hovered, each
 * hover state in both themes with and without
 * prefers-contrast.
 * The one internal
 * page not scanned is controller-host.html: a hidden host
 * document carrying only scripts and a noscript line, with no
 * user-facing content for axe to judge. Critical, serious, and
 * minor violations must be zero. Moderate violations are allowed only
 * as recorded per scan below - rule ID and node count both, so the
 * same rule spreading to more nodes fails instead of passing on the
 * ID alone - and the reported set must equal the recorded set, so a
 * new one cannot slip in unnoticed and a stale allowance cannot
 * linger after the rule stops being reported. Incomplete results
 * (checks axe could not decide) are the opposite shape: the reported
 * set must stay within the recorded set, so a newly undecidable rule
 * fails, but a rule axe learns to decide (and so stops reporting as
 * incomplete) passes without editing the allowance.
 * Internal pages are scanned via direct navigation rather than through
 * the proxy iframe: axe needs to inject its
 * runtime into the document under test, and doing that reliably across a
 * same-origin-but-dynamically-created iframe adds real flakiness for no
 * extra coverage, since these pages' accessibility doesn't depend on
 * whether they happen to be embedded.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureServers } from '../support/ensure-servers.mjs';
import { launchBrowser, withBrowser } from '../support/browser.mjs';
import { withFailureArtifacts } from '../support/failure-artifacts.mjs';
import { activeFrame, guardPageErrors, tabsInfo, waitForTabCount, waitForTabTitle, withShellTest } from '../support/shell.mjs';
import {
  computedContrastRatio, contrastRatio,
} from '../support/contrast.mjs';
import AxeBuilder from '@axe-core/playwright';

// The moderate-impact axe violations and the incomplete axe results
// each scan reports, by scan label. Critical/serious/minor stay at
// zero. These are the measured sets: the shell scans report no
// moderate violation and cannot decide
// aria-valid-attr-value or bypass; the internal pages report no
// moderate violation and cannot decide color-contrast (the New Tab
// page also aria-valid-attr-value). A moderate allowance records the
// node count as well as the rule ID, and the reported violations
// must equal it exactly - same rules, same counts - so the rule
// spreading to another node fails just as a new rule does, and a
// rule that stops being reported fails until it is dropped from its
// set, so the allowance cannot go stale. An incomplete allowance is
// only a ceiling: every reported rule must be in the set, but a
// recorded rule going unreported passes, because axe deciding a
// check it used to leave undecided is an improvement, not drift.
const ALLOWED_MODERATE_RULES = {
  'shell chrome (horizontal)': {},
  'shell chrome (vertical)': {},
  'shell chrome (http warning)': {},
  'shell chrome (whole, new tab)': {},
  'drawer (open)': {},
  // The one recorded moderate allowance, in both menu scans:
  // axe's region rule wants every node inside a landmark, and
  // the menu stands outside the interface region on purpose -
  // it opens over the modal drawer and the permission prompt's
  // inert parts, which a menu inside either could not do. The
  // menu is named, so its items stand inside it for the rule;
  // the one node left is outside the landmarks beside it,
  // recorded so a new region node there still fails.
  'main menu (open)': { region: 1 },
  'tab menu (open)': { region: 1 },
  'site panel (open)': {},
  'find bar (open)': {},
  'bookmark edit form (open)': {},
  'bookmark edit form (refused)': {},
  'suggestions (open)': {},
  'permission prompt (open)': {},
  'confirm dialog (overflowing)': {},
  'newtab page': {},
  'settings page': {},
  'settings page (permissions)': {},
  'history page': {},
  'bookmarks page': {},
  'downloads page': {},
  'version page': {},
  'error page': {},
};

const ALLOWED_INCOMPLETE_RULES = {
  'shell chrome (horizontal)': ['aria-valid-attr-value', 'bypass'],
  'shell chrome (vertical)': ['aria-valid-attr-value', 'bypass'],
  'shell chrome (http warning)': ['aria-valid-attr-value', 'bypass'],
  'drawer (open)': ['aria-valid-attr-value', 'bypass'],
  'shell chrome (whole, new tab)': ['color-contrast'],
  // Axe cannot decide the zoom buttons' symbol names against
  // their labels, nor the minus glyph's contrast.
  'main menu (open)': ['bypass', 'color-contrast', 'label-content-name-mismatch'],
  'tab menu (open)': ['bypass', 'color-contrast'],
  'site panel (open)': ['bypass'],
  'find bar (open)': ['bypass'],
  'bookmark edit form (open)': ['bypass'],
  'bookmark edit form (refused)': ['bypass'],
  'suggestions (open)': ['bypass'],
  'permission prompt (open)': ['bypass'],
  'confirm dialog (overflowing)': [],
  'newtab page': ['aria-valid-attr-value', 'color-contrast'],
  'settings page': ['color-contrast'],
  'settings page (permissions)': ['color-contrast'],
  'history page': ['color-contrast'],
  'bookmarks page': ['color-contrast'],
  'downloads page': ['color-contrast'],
  'version page': ['color-contrast'],
  'error page': ['color-contrast'],
};

function seriousViolations(results) {
  // An impact outside axe's four values (its type allows null)
  // is judged with the serious group rather than falling
  // through every filter uncounted.
  return results.violations.filter((v) =>
    !['moderate', 'minor'].includes(v.impact));
}

function moderateViolations(results) {
  return results.violations.filter((v) => v.impact === 'moderate');
}

function minorViolations(results) {
  return results.violations.filter((v) => v.impact === 'minor');
}

function describeViolations(violations) {
  return violations.map((v) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.length} node(s)`).join('\n');
}

/* Effective contrast of rendered text, for the saved-row
 * actions: the button's computed colour composited over
 * the computed background of it and every ancestor, each
 * ancestor's filter and opacity applied to its whole
 * subtree, over the page gradient's stops (the worst stop
 * stands). A fade or recolouring spelled with any
 * selector, a token override, or a filter stands in the
 * computed styles whatever spelled it, where reading the
 * stylesheet text would have to enumerate the spellings.
 * A colour, filter, or background image this cannot read
 * whole (a hue-rotate, a second background layer, say)
 * fails instead of passing on the part it could read.
 * Premultiplied [r,g,b,a]. */
function renderedContrast({ color, chain }) {
  const amount = (v) => Number(v.replace('%', '')) /
    (v.endsWith('%') ? 100 : 1);
  const parse = (value) => {
    const m = value.match(
      /^rgba?\((\d+(?:\.\d+)?)[, ]\s*(\d+(?:\.\d+)?)[, ]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d+(?:\.\d+)?%?))?\)$/)
      || value.match(
        /^color\(srgb\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?%?))?\)$/);
    assert.ok(m, `computed colour ${value} is readable`);
    const scale = value.startsWith('color(') ? 1 : 255;
    const alpha = m[4] === undefined ? 1 : amount(m[4]);
    return [1, 2, 3].map((i) => Number(m[i]) / scale * alpha)
      .concat(alpha);
  };
  const over = (fg, bg) => [0, 1, 2]
    .map((i) => fg[i] + bg[i] * (1 - fg[3]))
    .concat(fg[3] + bg[3] * (1 - fg[3]));
  const applyFilter = (pixel, filter) => {
    let out = pixel;
    for (const [, name, arg] of filter === 'none' ? []
      : filter.matchAll(/([a-z-]+)\(([^)]*)\)/g)) {
      const k = amount(arg);
      assert.ok(['brightness', 'opacity', 'contrast'].includes(name) &&
        Number.isFinite(k), `computed filter ${filter} is readable`);
      if (name === 'brightness') {
        // Brightness scales the colour itself, not its
        // premultiplied channels: unpremultiply first, as
        // contrast below does, or a translucent pixel reads
        // brighter than it draws.
        if (out[3] > 0) {
          out = out.map((c, i) => (i < 3
            ? Math.min(1, c / out[3] * k) * out[3] : c));
        }
      } else if (name === 'opacity') {
        out = out.map((c) => c * k);
      } else if (out[3] > 0) {
        out = out.map((c, i) => (i < 3
          ? Math.min(1, Math.max(0, (c / out[3] - 0.5) * k + 0.5)) * out[3]
          : c));
      }
    }
    return out;
  };
  // Glyph and beside-it background pixels, carried together
  // so one gradient stop judges both.
  let pairs = [{ fg: parse(color), bg: [0, 0, 0, 0] }];
  for (const layer of chain) {
    let stops = [null];
    if (layer.backgroundImage !== 'none') {
      // The whole background image is consumed: one linear
      // gradient whose every part is its direction or a
      // colour stop. A second layer, another gradient
      // kind, or a part this cannot place leaves a residue
      // and fails, instead of the stops it could extract
      // standing for a background they are only part of.
      const whole = layer.backgroundImage.match(
        /^linear-gradient\(([\s\S]*)\)$/);
      assert.ok(whole,
        `computed background ${layer.backgroundImage} is readable`);
      const parts = [];
      let depth = 0;
      let part = '';
      for (const ch of whole[1]) {
        if (ch === '(') depth += 1;
        if (ch === ')') depth -= 1;
        if (ch === ',' && depth === 0) {
          parts.push(part);
          part = '';
        } else {
          part += ch;
        }
      }
      parts.push(part);
      stops = [];
      for (const [index, raw] of parts.entries()) {
        const text = raw.trim();
        if (index === 0 &&
            /^-?\d+(?:\.\d+)?deg$/.test(text)) {
          continue;
        }
        const stop = text.match(
          /^((?:rgba?\([^)]*\)|color\(srgb [^)]*\)))(?:\s+-?\d+(?:\.\d+)?%)*$/);
        assert.ok(stop,
          `computed background ${layer.backgroundImage} is readable`);
        stops.push(parse(stop[1]));
      }
      assert.ok(stops.length,
        `computed background ${layer.backgroundImage} is readable`);
    }
    const bgColor = parse(layer.backgroundColor);
    pairs = pairs.flatMap(({ fg, bg }) => stops.map((stop) => {
      const draw = (pixel) => applyFilter(
        over(stop ? over(pixel, stop) : pixel, bgColor), layer.filter)
        .map((c) => c * Number(layer.opacity));
      return { fg: draw(fg), bg: draw(bg) };
    }));
  }
  let worst = Infinity;
  for (const { fg, bg } of pairs) {
    // Still translucent at the root, the backdrop stands
    // over the canvas: both its ends judge it.
    for (const canvas of [[1, 1, 1, 1], [0, 0, 0, 1]]) {
      worst = Math.min(worst,
        contrastRatio(over(fg, canvas), over(bg, canvas)));
    }
  }
  return worst;
}

// Every label actually scanned, judged against both allowance
// maps' keys once the file has run (below): a scan deleted
// from a test, or an allowance recorded for a scan that no
// longer stands, fails there instead of passing unseen - the
// per-scan checks above only ever see the scans that ran.
// Judged in an after hook, so it speaks for a whole-file run:
// a --test-name-pattern subset that scans only some labels
// fails it, as an incomplete set should.
const scannedLabels = new Set();

function assertAxeResults(results, label) {
  scannedLabels.add(label);
  const bad = seriousViolations(results);
  assert.equal(bad.length, 0, `${label} has serious a11y violations:\n${describeViolations(bad)}`);
  const minor = minorViolations(results);
  assert.equal(minor.length, 0, `${label} has minor a11y violations:\n${describeViolations(minor)}`);
  const allowed = ALLOWED_MODERATE_RULES[label];
  assert.ok(allowed, `no allowed moderate rules recorded for scan "${label}"`);
  assert.deepEqual(
    Object.fromEntries(moderateViolations(results).map((v) => [v.id, v.nodes.length])),
    allowed,
    `${label} moderate a11y violations must be exactly the allowed rules and node counts ${JSON.stringify(allowed)}`
  );
  const allowedIncomplete = ALLOWED_INCOMPLETE_RULES[label];
  assert.ok(allowedIncomplete, `no allowed incomplete rules recorded for scan "${label}"`);
  for (const v of results.incomplete) {
    assert.ok(
      allowedIncomplete.includes(v.id),
      `${label} incomplete axe result ${v.id} is outside the allowed rules [${allowedIncomplete.join(', ')}]:\n${describeViolations(results.incomplete)}`
    );
  }
}

describe('accessibility scan', () => {
  after(() => {
    const scanned = [...scannedLabels].sort();
    assert.deepEqual(
      [Object.keys(ALLOWED_MODERATE_RULES).sort(),
        Object.keys(ALLOWED_INCOMPLETE_RULES).sort()],
      [scanned, scanned],
      'the allowance maps record exactly the scans that ran');
  });

  it('A-01: shell chrome has no critical/serious/minor axe violations and only the allowed moderate ones, in both layouts, whole over a New Tab, with the http warning, the drawer, and each overlay open (main and tab menus, site panel, find bar, suggestions, bookmark edit form open and refused, permission prompt)', async () => {
    for (const { layout, failureArtifact } of [
      { layout: 'horizontal', failureArtifact: 'A-01-shell-horizontal' },
      { layout: 'vertical', failureArtifact: 'A-01-shell-vertical' },
    ]) {
      await withShellTest({ contextOptions: { viewport: { width: 1200, height: 800 } }, settingsOverrides: { tabLayout: layout } }, async (page) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          await page.ui.waitForFunction((l) => document.documentElement.getAttribute('data-tab-layout') === l, layout, { polling: 100 });
          const results = await new AxeBuilder({ page }).exclude('#content').analyze();
          assertAxeResults(results, `shell chrome (${layout})`);
        });
      });
    }
    // The menu open is its own shape: its owned children (the
    // zoom row among them) only exist then. Scanned with the
    // chrome around it (the page slot excluded, as above), so
    // the menu's place outside the landmarks is measured, not
    // scoped away.
    await withShellTest({ contextOptions: { viewport: { width: 1200, height: 800 } } }, async (page) => {
      await withFailureArtifacts('A-01-menu-open', page, async () => {
        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const results = await new AxeBuilder({ page })
          .exclude('#content').analyze();
        assertAxeResults(results, 'main menu (open)');
      });
    });
    // The whole shell over a New Tab page, nothing excluded:
    // the interface region and the page's main landmark stand
    // together then, and no landmark is duplicated between
    // the chrome and the page.
    await withShellTest({ contextOptions: { viewport: { width: 1200, height: 800 } } }, async (page) => {
      await withFailureArtifacts('A-01-whole-newtab', page, async () => {
        const results = await new AxeBuilder({ page }).analyze();
        assertAxeResults(results, 'shell chrome (whole, new tab)');
      });
    });
    // Each overlay state over a web page, scanned as it
    // stands: the site panel, the find bar, the address
    // suggestions, a tab's right-click menu, the bookmarks
    // bar's edit form, and the permission prompt a page's
    // geolocation request raises.
    await withShellTest({ loadPath: '/', contextOptions: { viewport: { width: 1200, height: 800 } } }, async (page) => {
      await withFailureArtifacts('A-01-overlays', page, async () => {
        const scan = async (label) => {
          const results = await new AxeBuilder({ page })
            .exclude('#content').analyze();
          assertAxeResults(results, label);
        };
        await page.click('#site-btn');
        await page.waitForSelector('#site-panel:not([hidden])');
        await scan('site panel (open)');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+f');
        await page.waitForSelector('#find-bar:not([hidden])');
        await scan('find bar (open)');
        await page.keyboard.press('Escape');
        await page.click('#address');
        await page.fill('#address', '127');
        await page.waitForSelector('#suggestions:not([hidden]) .suggestion');
        await scan('suggestions (open)');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.click('.tab', { button: 'right' });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await scan('tab menu (open)');
        await page.keyboard.press('Escape');
        await page.click('#bookmark-btn');
        await page.waitForSelector('#bookmark-items .bookmark-item');
        await page.click('#bookmark-items .bookmark-item',
          { button: 'right' });
        await page.waitForSelector('#ctxmenu:not([hidden])');
        await page.ui.evaluate(() => {
          [...document.querySelectorAll('#ctxmenu button')]
            .find((b) => b.textContent.includes('Edit')).click();
        });
        await page.waitForSelector('#bookmark-edit:not([hidden])');
        // The scan judges the form only if its fields stand
        // visible in it: a form opened empty or collapsed
        // would pass the scan having shown axe nothing.
        assert.deepEqual(await page.ui.evaluate(() =>
          ['bookmark-edit-title', 'bookmark-edit-address']
            .map((id) => {
              const input = document.getElementById(id);
              const r = input.getBoundingClientRect();
              return r.width > 0 && r.height > 0 &&
                getComputedStyle(input).visibility !== 'hidden';
            })), [true, true],
        'the edit form fields stand visible for the scan');
        await scan('bookmark edit form (open)');
        // The refused-edit state stands in the same form: an
        // address that may not be saved names the refusal in
        // it, aria-invalid on the field, and that shape is
        // scanned as it stands.
        await page.fill('#bookmark-edit-address',
          'ftp://example.com/');
        await page.click('.bookmark-edit-save');
        await page.waitForSelector(
          '#bookmark-edit-error:not([hidden])');
        assert.equal(await page.getAttribute(
          '#bookmark-edit-address', 'aria-invalid'), 'true',
        'the refused address is marked invalid');
        await scan('bookmark edit form (refused)');
        await page.keyboard.press('Escape');
        const frame = await activeFrame(page);
        frame.evaluate(() => {
          navigator.geolocation.getCurrentPosition(() => {}, () => {});
        }).catch(() => {});
        await page.ui.waitForSelector('#permission-dialog',
          { state: 'visible', timeout: 15000 });
        await scan('permission prompt (open)');
        await page.keyboard.press('Escape');
      });
    });
    // The http warning standing is its own shape: the warning
    // bar and the toolbar stand inside the interface region
    // then, as they do without it.
    await withShellTest({ loadPath: '/', contextOptions: { viewport: { width: 1200, height: 800 } } }, async (page) => {
      await withFailureArtifacts('A-01-http-warning', page, async () => {
        await page.waitForSelector('#site-warning:not([hidden])');
        const results = await new AxeBuilder({ page }).exclude('#content').analyze();
        assertAxeResults(results, 'shell chrome (http warning)');
      });
    });
    // The drawer open is a modal dialog over the narrow
    // vertical layout; scanned as it stands, focus inside it.
    await withShellTest({
      contextOptions: { viewport: { width: 500, height: 800 } },
      settingsOverrides: { tabLayout: 'vertical' },
    }, async (page) => {
      await withFailureArtifacts('A-01-drawer', page, async () => {
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-tab-layout') === 'vertical',
          null, { polling: 100 });
        await page.click('#tabs-btn');
        await page.ui.waitForFunction(
          () => document.documentElement.hasAttribute('data-drawer-open'),
          null, { polling: 100 });
        const results = await new AxeBuilder({ page }).exclude('#content').analyze();
        assertAxeResults(results, 'drawer (open)');
      });
    });
  });

  it('A-01b: internal pages (New Tab, Settings with populated site permissions, History, Bookmarks, Downloads, Version, Error) have no critical/serious/minor axe violations and only the allowed moderate ones, and saved-row action text reaches 4.5:1 as rendered', async () => {
    const { appBase } = await ensureServers();
    await withBrowser(launchBrowser(), async (browser) => {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const pageErrors = guardPageErrors(context);
      // Each page is scanned once its rendered content is present (the
      // search box, the rendered engine and saved lists, the
      // filled-in version and heading):
      // the condition ties the scan to what axe must see, where waiting
      // for network quiescence would not.
      const pages = [
        {
          path: '/internal/newtab.html', label: 'newtab',
          failureArtifact: 'A-01b-newtab',
          waitForContent: (page) => page.waitForSelector('#search-input'),
        },
        {
          path: '/internal/settings.html', label: 'settings',
          failureArtifact: 'A-01b-settings',
          waitForContent: (page) => page.waitForSelector('#engine-list > *'),
        },
        {
          path: '/internal/history.html', label: 'history',
          failureArtifact: 'A-01b-history',
          waitForContent: (page) => page.waitForSelector('#closed-list > *'),
        },
        {
          path: '/internal/bookmarks.html', label: 'bookmarks',
          failureArtifact: 'A-01b-bookmarks',
          waitForContent: (page) => page.waitForSelector('#bookmark-list > *'),
        },
        {
          path: '/internal/downloads.html', label: 'downloads',
          failureArtifact: 'A-01b-downloads',
          waitForContent: (page) => page.waitForSelector('#download-list > *'),
        },
        {
          path: '/internal/version.html', label: 'version',
          failureArtifact: 'A-01b-version',
          waitForContent: (page) => page.waitForFunction(() => document.getElementById('about-version').textContent.length > 0, null, { polling: 100 }),
        },
        {
          path: '/internal/error.html?type=not-found&name=foo', label: 'error',
          failureArtifact: 'A-01b-error',
          waitForContent: (page) => page.waitForFunction(() => document.getElementById('heading').textContent.length > 0, null, { polling: 100 }),
        },
      ];
      for (const { path, label, failureArtifact, waitForContent } of pages) {
        const page = await context.newPage();
        await withFailureArtifacts(failureArtifact, page, async () => {
          await page.goto(appBase + path);
          await waitForContent(page);
          const results = await new AxeBuilder({ page }).analyze();
          assertAxeResults(results, `${label} page`);
          pageErrors.assertNoUnexpectedPageErrors();
        });
        await page.close();
      }
      // Settings with saved permissions standing: the list
      // pages above scan empty, so the permission rows, their
      // Remove buttons and the tools row are scanned populated.
      const permissions = await context.newPage();
      await withFailureArtifacts('A-01b-settings-permissions',
        permissions, async () => {
          await permissions.goto(appBase + '/internal/settings.html');
          await permissions.waitForSelector('#engine-list > *');
          await permissions.evaluate(() => {
            const stored = JSON.parse(
              localStorage.getItem('yoroxy:settings') || '{}');
            stored.permissions = [
              { origin: 'https://alpha.example', feature: 'camera' },
              {
                origin: 'https://alpha.example',
                feature: 'microphone',
                expiresAt: Date.now() + 86400000,
              },
              { origin: 'https://beta.example', feature: 'geolocation' },
            ];
            localStorage.setItem(
              'yoroxy:settings', JSON.stringify(stored));
          });
          await permissions.goto(
            appBase + '/internal/settings.html?section=content');
          await permissions.waitForSelector(
            '#permission-list .permission-row');
          assert.equal(await permissions.evaluate(() =>
            [...document.querySelectorAll(
              '#permission-list .permission-remove')]
              .every((b) => b.getBoundingClientRect().height > 0)),
          true, 'the permission Remove buttons stand visible');
          const results = await new AxeBuilder({ page: permissions })
            .analyze();
          assertAxeResults(results, 'settings page (permissions)');
          pageErrors.assertNoUnexpectedPageErrors();
        });
      await permissions.close();
      // The confirmation dialog with both its text and its
      // answer row overflowing (a 256x160 window), scanned as
      // it stands: the named scrolling region is a Tab stop
      // then, and the answers scroll inside their row.
      const tiny = await context.newPage();
      await withFailureArtifacts('A-01b-confirm-overflowing', tiny, async () => {
        await tiny.setViewportSize({ width: 256, height: 160 });
        await tiny.goto(appBase + '/internal/settings.html');
        await tiny.waitForSelector('#opaque-delete', { state: 'attached' });
        await tiny.click('#opaque-delete');
        await tiny.waitForSelector('#confirm-dialog[open]');
        await tiny.keyboard.press('Tab');
        const results = await new AxeBuilder({ page: tiny }).analyze();
        assertAxeResults(results, 'confirm dialog (overflowing)');
        // At 200x200 and a 500% root size the dialog stands
        // in the viewport and neither scrolling region
        // overflows sideways; both are named Tab stops while
        // they overflow. Resizing back re-judges the stops at
        // once, without waiting for the next Tab.
        await tiny.setViewportSize({ width: 200, height: 200 });
        await tiny.evaluate(() => {
          document.documentElement.style.fontSize = '500%';
        });
        await tiny.waitForFunction(() => {
          const scroll = document.querySelector('.dialog-scroll');
          const actions = document.querySelector(
            '#confirm-dialog .actions');
          return scroll.tabIndex === 0 && actions.tabIndex === 0;
        }, null, { timeout: 5000, polling: 100 });
        const zoomed = await tiny.evaluate(() => {
          const dialog = document.getElementById('confirm-dialog');
          const b = dialog.getBoundingClientRect();
          const region = (el) => ({
            role: el.getAttribute('role'),
            label: el.getAttribute('aria-label'),
            tabIndex: el.tabIndex,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          });
          return {
            rect: {
              top: b.top, bottom: b.bottom,
              left: b.left, right: b.right,
            },
            scroll: region(dialog.querySelector('.dialog-scroll')),
            actions: region(dialog.querySelector('.actions')),
            vw: innerWidth, vh: innerHeight,
          };
        });
        assert.ok(
          zoomed.rect.top >= 0 && zoomed.rect.bottom <= zoomed.vh &&
          zoomed.rect.left >= 0 && zoomed.rect.right <= zoomed.vw,
          'the confirm dialog stands on screen at 200x200, ' +
            'zoom 500%: ' + JSON.stringify(zoomed));
        for (const name of ['scroll', 'actions']) {
          assert.ok(
            zoomed[name].scrollWidth <= zoomed[name].clientWidth,
            `the confirm ${name} does not overflow sideways at ` +
              '200x200, zoom 500%: ' + JSON.stringify(zoomed[name]));
          assert.equal(zoomed[name].role, 'region');
        }
        assert.equal(zoomed.actions.label, 'Confirmation answers');
        await tiny.setViewportSize({ width: 1200, height: 800 });
        await tiny.evaluate(() => {
          document.documentElement.style.fontSize = '';
        });
        await tiny.waitForFunction(() => {
          const scroll = document.querySelector('.dialog-scroll');
          const actions = document.querySelector(
            '#confirm-dialog .actions');
          return scroll.tabIndex === -1 && actions.tabIndex === -1;
        }, null, { timeout: 5000, polling: 100 });
        pageErrors.assertNoUnexpectedPageErrors();
      });
      await tiny.close();
      // A populated saved row's actions, measured as
      // rendered (renderedContrast above): the muted and
      // danger actions, at rest, with the row hovered
      // (pointer on its title, not a button), and with the
      // danger button itself hovered (its hover tint over
      // the row's hover wash), each in both themes with
      // and without prefers-contrast, whose strengthened
      // hover wash is the state the danger colour once
      // fell under 4.5:1 in. Fading the actions as a group
      // once took this text under 4.5:1 while every token
      // pair stayed green; the token pairs are computed in
      // static/color-contrast.spec.mjs.
      const saved = await context.newPage();
      await withFailureArtifacts('A-01b-saved-row-contrast',
        saved, async () => {
          await saved.goto(appBase + '/internal/bookmarks.html');
          await saved.evaluate(() => localStorage.setItem(
            'yoroxy:bookmarks', JSON.stringify([{
              url: 'https://alpha.example/', title: 'Alpha', at: 1,
            }])));
          await saved.goto(appBase + '/internal/bookmarks.html');
          await saved.waitForSelector('#bookmark-list .saved-actions .btn');
          const judgeActions = async (state) => {
            // Judge the settled colours, not a hover
            // transition's mid-frame (which interpolates in
            // a colour space the settled styles never use).
            await saved.evaluate(async () => {
              const row = document.querySelector(
                '#bookmark-list .saved-row');
              await Promise.allSettled(
                row.getAnimations({ subtree: true })
                  .map((a) => a.finished));
            });
            const actions = await saved.evaluate(() =>
              [...document.querySelectorAll(
                '#bookmark-list .saved-actions .btn')].map((btn) => {
                const chain = [];
                for (let el = btn; el; el = el.parentElement) {
                  const style = getComputedStyle(el);
                  chain.push({
                    backgroundColor: style.backgroundColor,
                    backgroundImage: style.backgroundImage,
                    opacity: style.opacity, filter: style.filter,
                  });
                }
                return {
                  text: btn.textContent, chain,
                  danger: btn.classList.contains('btn-danger'),
                  color: getComputedStyle(btn).color,
                };
              }));
            assert.ok(actions.some((a) => a.danger) &&
              actions.some((a) => !a.danger),
            `${state}: a danger and a non-deleting action stand`);
            for (const action of actions) {
              const ratio = renderedContrast(action);
              assert.ok(ratio >= 4.5,
                `${state}: saved-row action "${action.text}" is ` +
                `${ratio.toFixed(2)}:1 as rendered, under 4.5:1`);
            }
          };
          const states = [
            ['light', 'light', 'no-preference'],
            ['dark', 'dark', 'no-preference'],
            ['light prefers-contrast', 'light', 'more'],
            ['dark prefers-contrast', 'dark', 'more'],
          ];
          // The hover each state claims, read from the page
          // rather than assumed from the pointer's place:
          // a pointer that missed the row, or landed on a
          // button in the row state, fails instead of the
          // resting colours passing as hovered ones.
          const assertHover = async (state, row, danger) => {
            assert.deepEqual(await saved.evaluate(() => {
              const rowEl = document.querySelector(
                '#bookmark-list .saved-row');
              const dangerBtn = rowEl.querySelector(
                '.saved-actions .btn-danger');
              return [rowEl.matches(':hover'),
                dangerBtn.matches(':hover')];
            }), [row, danger],
            `${state}: the row and danger button hover as claimed`);
          };
          for (const [state, colorScheme, contrast] of states) {
            await saved.emulateMedia({ colorScheme, contrast });
            await assertHover(state, false, false);
            await judgeActions(state);
          }
          const rowBox = await saved.locator(
            '#bookmark-list .saved-row').boundingBox();
          assert.ok(rowBox, 'the saved row stands on screen');
          await saved.mouse.move(
            rowBox.x + 20, rowBox.y + rowBox.height / 2);
          for (const [state, colorScheme, contrast] of states) {
            await saved.emulateMedia({ colorScheme, contrast });
            await assertHover(`${state} row hovered`, true, false);
            await judgeActions(`${state} row hovered`);
          }
          const dangerBox = await saved.locator(
            '#bookmark-list .saved-actions .btn-danger')
            .boundingBox();
          assert.ok(dangerBox, 'the danger action stands on screen');
          await saved.mouse.move(
            dangerBox.x + dangerBox.width / 2,
            dangerBox.y + dangerBox.height / 2);
          for (const [state, colorScheme, contrast] of states) {
            await saved.emulateMedia({ colorScheme, contrast });
            await assertHover(
              `${state} danger button hovered`, true, true);
            await judgeActions(`${state} danger button hovered`);
          }
          pageErrors.assertNoUnexpectedPageErrors();
        });
      await saved.close();
      await context.close();
    });
  });

  it('A-02: exactly one of five tabs has aria-selected="true" after selecting each in turn, matching the active tab', async () => {
    await withShellTest({}, async (page) => {
      await withFailureArtifacts('A-02', page, async () => {
        for (let i = 0; i < 4; i++) await page.click('#new-tab-btn');
        assert.equal(await page.getAttribute('#tablist', 'role'), 'tablist');

        for (let n = 1; n <= 5; n++) {
          await page.click(`.tab:nth-child(${n})`);
          const selected = await page.$$eval('.tab-hit', (els) => els.map((e) => e.getAttribute('aria-selected')));
          assert.equal(selected.filter((v) => v === 'true').length, 1, `expected exactly one selected tab, got: ${selected}`);
          assert.equal(selected[n - 1], 'true');
          const tabs = await tabsInfo(page);
          assert.ok(tabs[n - 1].active);
        }
      });
    });
  });

  it('A-03: Back, Reload, Home, the address field, and Settings show a visible focus indicator when reached by Tab', async () => {
    await withShellTest({}, async (page, { fixtureBase }) => {
      await withFailureArtifacts('A-03', page, async () => {
        // Back/Forward are disabled (and thus correctly excluded from the
        // Tab order) until there's history to move through.
        await page.click('#address');
        await page.fill('#address', fixtureBase + '/p2');
        await page.press('#address', 'Enter');
        await page.waitForFunction(() => window.Yoroxy.shell.tabs.getActive().loadState !== 'loading', null, { polling: 100 });

        // #forward-btn is excluded here: it would still be legitimately
        // disabled (no forward history yet) and thus correctly out of the
        // Tab order, same reasoning as #back-btn before this navigation.
        const selectors = ['#back-btn', '#reload-btn', '#home-btn', '#address', '#settings-btn'];
        // Real keyboard Tab presses, not element.focus(): Chromium's
        // :focus-visible heuristic generally does not activate for a
        // programmatic .focus() call the way it does for genuine keyboard
        // navigation, so testing via .focus() would under-report real
        // focus-ring visibility.
        await page.click('#tabbar'); // known starting point, outside the iframe
        // The indicator as computed styles, for the element and for
        // the address pill around it: the address field is bare
        // inside its pill, and the pill
        // (.address-form:focus-within) carries the focus ring.
        const indicatorOf = (sel) => page.locator(sel).evaluate((e) => {
          const s = getComputedStyle(e);
          const pill = e.closest('.address-form, .find-box');
          return {
            outlineStyle: s.outlineStyle,
            outlineWidth: s.outlineWidth,
            outlineColor: s.outlineColor,
            boxShadow: s.boxShadow,
            pillShadow: pill ? getComputedStyle(pill).boxShadow : 'none',
            pillBorderColor: pill ? getComputedStyle(pill).borderTopColor : null,
            // The surface the indicator is drawn against.
            toolbarBg: getComputedStyle(document.getElementById('toolbar')).backgroundColor,
          };
        });
        for (const sel of selectors) {
          // Before focus lands: an indicator that is already there
          // unfocused (a permanent shadow, say) is not a focus
          // indicator, so the check is the change focus makes, not
          // the focused state alone.
          const before = await indicatorOf(sel);
          let matched = false;
          for (let i = 0; i < 20 && !matched; i++) {
            await page.keyboard.press('Tab');
            matched = await page.ui.evaluate((s) => document.activeElement === document.querySelector(s), sel);
          }
          assert.ok(matched, `could not reach ${sel} via Tab from the tab bar within 20 presses`);
          // The pill's shadow transitions in; judge the settled
          // value, not a mid-transition frame.
          await page.locator(sel).evaluate(async (e) => {
            const pill = e.closest('.address-form');
            if (pill) await Promise.allSettled(pill.getAnimations().map((a) => a.finished));
          });
          const after = await indicatorOf(sel);
          const outlineAppeared =
            after.outlineStyle !== 'none' && parseFloat(after.outlineWidth) > 0 &&
            (before.outlineStyle === 'none' || parseFloat(before.outlineWidth) === 0 ||
              before.outlineStyle !== after.outlineStyle || before.outlineWidth !== after.outlineWidth ||
              before.outlineColor !== after.outlineColor);
          const shadowAppeared =
            (after.boxShadow !== 'none' && after.boxShadow !== before.boxShadow) ||
            (after.pillShadow !== 'none' && after.pillShadow !== before.pillShadow);
          assert.ok(
            outlineAppeared || shadowAppeared,
            `${sel} shows no focus indicator change: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`
          );
          if (after.outlineStyle !== 'none' && parseFloat(after.outlineWidth) > 0) {
            assert.ok(
              after.outlineColor !== 'transparent' && !/^rgba\([^)]*,\s*0\)$/.test(after.outlineColor),
              `${sel} focus outline is transparent: ${JSON.stringify(after)}`
            );
          }
          // The indicator itself - the outline, or the pill
          // border that carries it for the address field -
          // reaches the 3:1 non-text contrast against the
          // toolbar it is drawn on.
          const indicatorColor =
            after.outlineStyle !== 'none' && parseFloat(after.outlineWidth) > 0
              ? after.outlineColor : after.pillBorderColor;
          assert.ok(indicatorColor, `${sel} has an indicator colour`);
          const ratio = computedContrastRatio(indicatorColor, after.toolbarBg);
          assert.ok(
            ratio >= 3,
            `${sel} focus indicator ${indicatorColor} on ${after.toolbarBg} is ${ratio.toFixed(2)}:1, under 3:1`
          );
        }
        // The find box carries its indicator the same way.
        await page.keyboard.press('Control+f');
        await page.waitForSelector('#find-bar:not([hidden])');
        await page.ui.waitForFunction(
          () => document.activeElement.id === 'find-input', null, { polling: 100 });
        const findIndicator = await indicatorOf('#find-input');
        assert.notEqual(findIndicator.pillShadow, 'none',
          'the find box shows its focus shadow');
        const findRatio = computedContrastRatio(
          findIndicator.pillBorderColor, findIndicator.toolbarBg);
        assert.ok(
          findRatio >= 3,
          `find box focus border ${findIndicator.pillBorderColor} on ${findIndicator.toolbarBg} is ${findRatio.toFixed(2)}:1, under 3:1`
        );
      });
    });
  });

  it('A-05: menu shortcuts and zoom names reach assistive technology, the tabs button names its popup, the site panel takes focus, and a toast close name contains its visible label', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('A-05', page, async () => {
        // Outside the drawer layout the tabs button opens a menu.
        assert.equal(await page.getAttribute('#tabs-btn', 'aria-haspopup'), 'menu');
        assert.equal(await page.getAttribute('#tabs-btn', 'aria-controls'), 'ctxmenu');

        await page.click('#menu-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const menu = await page.ui.evaluate(() => {
          const items = [...document.querySelectorAll('#ctxmenu button')];
          const byLabel = (label) => items.find((b) =>
            b.querySelector('.ctx-label')?.textContent === label);
          const zoomBtns = [...document.querySelectorAll('#ctxmenu .ctx-zoom-btn')];
          const disabled = items.find((b) => b.disabled &&
            b.querySelector('.ctx-hint'));
          const hint = disabled?.querySelector('.ctx-hint');
          const label = disabled?.querySelector('.ctx-label');
          return {
            liveInsideMenu: document.querySelectorAll('#ctxmenu [aria-live]').length,
            zoomStatusOutside: !document.getElementById('ctxmenu')
              .contains(document.getElementById('zoom-status')),
            zoomStatusRole: document.getElementById('zoom-status')
              .getAttribute('role'),
            zoomNames: zoomBtns.map((b) => b.getAttribute('aria-label')),
            zoomKeys: zoomBtns.map((b) => b.getAttribute('aria-keyshortcuts')),
            zoomGroup: document.querySelector('#ctxmenu .ctx-zoom')
              .getAttribute('aria-label'),
            findKeys: byLabel('Find\u2026')?.getAttribute('aria-keyshortcuts'),
            newTabKeys: byLabel('New tab')?.getAttribute('aria-keyshortcuts'),
            historyKeys: byLabel('History')?.getAttribute('aria-keyshortcuts'),
            disabledLabel: label?.textContent,
            disabledOpacity: disabled ? getComputedStyle(disabled).opacity : null,
            disabledLabelColor: label ? getComputedStyle(label).color : null,
            disabledHintColor: hint ? getComputedStyle(hint).color : null,
            menuBg: getComputedStyle(document.getElementById('ctxmenu')).backgroundColor,
          };
        });
        assert.equal(menu.liveInsideMenu, 0,
          'no live region among the menu owned children');
        assert.equal(menu.zoomStatusOutside, true);
        assert.equal(menu.zoomStatusRole, 'status');
        assert.deepEqual(menu.zoomNames, ['\u2212 Zoom out', '+ Zoom in'],
          'zoom names contain the visible symbols');
        assert.deepEqual(menu.zoomKeys, ['Control+-', 'Control++']);
        assert.equal(menu.zoomGroup, 'Zoom, 100%');
        assert.equal(menu.findKeys, 'Control+F');
        assert.equal(menu.newTabKeys, 'Alt+T');
        assert.equal(menu.historyKeys, 'Alt+H');
        assert.ok(menu.disabledLabel, 'a disabled item with a hint is shown');
        assert.equal(menu.disabledOpacity, '1',
          'disabled menu items are not faded as a whole');
        for (const [what, color] of [
          ['label', menu.disabledLabelColor],
          ['hint', menu.disabledHintColor],
        ]) {
          const ratio = computedContrastRatio(color, menu.menuBg);
          assert.ok(ratio >= 4.5,
            `disabled ${what} ${color} on ${menu.menuBg} is ${ratio.toFixed(2)}:1, under 4.5:1`);
        }

        // Stepping zoom announces the new level outside the menu.
        await page.getByRole('menuitem', { name: 'Zoom in' }).click();
        await page.ui.waitForFunction(
          () => document.getElementById('zoom-status').textContent === 'Zoom 110%',
          null, { polling: 100 });
        assert.equal(
          await page.getAttribute('#ctxmenu .ctx-zoom', 'aria-label'),
          'Zoom, 110%');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#ctxmenu', { state: 'hidden' });

        // The site panel takes focus on open and returns it on
        // Escape, instead of sitting at the end of the Tab order.
        await page.click('#site-btn');
        await page.waitForSelector('#site-panel:not([hidden])');
        assert.equal(
          await page.ui.evaluate(() => document.activeElement.className),
          'site-panel-close', 'focus moves into the site panel');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#site-panel', { state: 'hidden' });
        assert.equal(
          await page.ui.evaluate(() => document.activeElement.id),
          'site-btn', 'focus returns to the site button');

        await page.ui.evaluate(() =>
          window.Yoroxy.ui.toast({ message: 'Label probe' }));
        await page.waitForSelector('#toasts .toast .toast-close');
        assert.match(
          await page.getAttribute('#toasts .toast .toast-close', 'aria-label'),
          /^\u00d7 Dismiss notification: Label probe$/,
          'the toast close name contains its visible label');
      });
    });

    // In the narrow vertical layout the same button opens the
    // drawer, a modal dialog, and says so.
    await withShellTest({
      contextOptions: { viewport: { width: 500, height: 800 } },
      settingsOverrides: { tabLayout: 'vertical' },
    }, async (page) => {
      await withFailureArtifacts('A-05-drawer', page, async () => {
        await page.ui.waitForFunction(
          () => document.documentElement.getAttribute('data-tab-layout') === 'vertical',
          null, { polling: 100 });
        assert.equal(await page.getAttribute('#tabs-btn', 'aria-haspopup'), 'dialog');
        assert.equal(await page.getAttribute('#tabs-btn', 'aria-controls'), 'tabbar');
        await page.click('#tabs-btn');
        await page.ui.waitForFunction(
          () => document.documentElement.hasAttribute('data-drawer-open'),
          null, { polling: 100 });
        assert.equal(await page.getAttribute('#tabbar', 'role'), 'dialog');
        assert.equal(await page.getAttribute('#tabs-btn', 'aria-expanded'), 'true');
      });
    });
  });

  it('A-06: Tab reaches the chrome before the page, Escape closes the focused layer first, keyboard zoom is announced, suggestion jumps land, and the shell follows the root font size', async () => {
    await withShellTest(
      { loadPath: '/' },
      async (page, { fixtureBase }) => {
        await withFailureArtifacts('A-06', page, async () => {
          // Tab from the chrome walks the browser chrome first
          // and only then enters the page, as in a browser: the
          // interface stands before the tab pages in the
          // container document. The walk starts from a click on
          // the tab bar, which stands the focus in the chrome:
          // blurring instead leaves the sequential start point
          // in the page the navigation focused, and Tab then
          // walks the page first, as it does in a browser after
          // a page navigation.
          await page.click('#tabbar');
          const stops = [];
          for (let i = 0; i < 40; i++) {
            await page.keyboard.press('Tab');
            const where = await page.evaluate(() => document.activeElement.id || document.activeElement.className);
            const uiWhere = await page.ui.evaluate(() => document.activeElement.id || document.activeElement.className);
            stops.push(where === 'ui' ? `ui:${uiWhere}` : `page:${where}`);
            if (where !== 'ui' && stops.length > 1) break;
          }
          assert.ok(stops[0].startsWith('ui:'), `Tab reaches the chrome before the page, got ${stops.join(', ')}`);
          assert.ok(!stops.slice(0, -1).some((x) => x.startsWith('page:')),
            `no page stop stands before the chrome, got ${stops.join(', ')}`);
          assert.ok(stops.indexOf('ui:address') !== -1 &&
            stops.indexOf('ui:address') < stops.length - 1,
            `the address bar is reached before the page, got ${stops.join(', ')}`);
          assert.ok(stops[stops.length - 1].startsWith('page:'), `the page is entered after the chrome, got ${stops.join(', ')}`);

          // Forward with nowhere to go is aria-disabled yet
          // focusable, and Enter on it opens its history list:
          // the button is the way to the full history, not a
          // dead control.
          assert.equal(await page.getAttribute('#forward-btn', 'aria-disabled'), 'true');
          await page.focus('#forward-btn');
          await page.keyboard.press('Enter');
          await page.waitForSelector('#ctxmenu:not([hidden])');
          assert.match(await page.textContent('#ctxmenu'), /Show full history/);
          await page.keyboard.press('Escape');
          await page.waitForSelector('#ctxmenu', { state: 'hidden' });

          // Escape closes the layer holding the focus first:
          // find bar open behind, site panel focused, one
          // Escape closes the panel and leaves the find bar.
          await page.keyboard.press('Control+f');
          await page.waitForSelector('#find-bar:not([hidden])');
          await page.click('#site-btn');
          await page.waitForSelector('#site-panel:not([hidden])');
          assert.equal(
            await page.ui.evaluate(() => document.activeElement.className),
            'site-panel-close', 'focus is in the site panel');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#site-panel', { state: 'hidden' });
          assert.equal(await page.isVisible('#find-bar'), true,
            'the find bar behind the panel stays open');
          assert.equal(
            await page.ui.evaluate(() => document.activeElement.id),
            'find-input',
            'focus goes to the layer that remains, not the site button');
          await page.keyboard.press('Escape');
          await page.waitForSelector('#find-bar', { state: 'hidden' });

          // Keyboard zoom is announced in the status region,
          // not only stepped in the menu.
          await page.click('#address');
          await page.keyboard.press('Control+=');
          await page.ui.waitForFunction(
            () => document.getElementById('zoom-status').textContent === 'Zoom 110%',
            null, { polling: 100 });
          await page.keyboard.press('Control+0');
          await page.ui.waitForFunction(
            () => document.getElementById('zoom-status').textContent === 'Zoom 100%',
            null, { polling: 100 });

          // Suggestion jumps: Home / End land on the first /
          // last row, PageDown / PageUp move by ten, clamped.
          for (const path of ['/', '/p2', '/p3']) {
            await page.fill('#address', fixtureBase + path);
            await page.press('#address', 'Enter');
            await page.waitForFunction(
              () => window.Yoroxy.shell.tabs.getActive().loadState !== 'loading',
              null, { polling: 100 });
            await page.click('#bookmark-btn');
            await page.ui.waitForFunction(
              () => document.getElementById('bookmark-btn')
                .getAttribute('aria-pressed') === 'true', null, { polling: 100 });
          }
          await page.click('#address');
          await page.fill('#address', '127');
          await page.waitForSelector('#suggestions:not([hidden]) .suggestion');
          const count = await page.locator('#suggestions .suggestion').count();
          assert.ok(count >= 2, `several suggestions stand, got ${count}`);
          const activeDescendant = () =>
            page.getAttribute('#address', 'aria-activedescendant');
          await page.press('#address', 'End');
          assert.equal(await activeDescendant(), `suggestion-${count - 1}`, 'End lands on the last suggestion');
          await page.press('#address', 'Home');
          assert.equal(await activeDescendant(), 'suggestion-0', 'Home lands on the first suggestion');
          await page.press('#address', 'PageDown');
          assert.equal(await activeDescendant(), `suggestion-${count - 1}`, 'PageDown moves by ten, clamped to the last');
          await page.press('#address', 'PageUp');
          assert.equal(await activeDescendant(), 'suggestion-0', 'PageUp moves by ten, clamped to the first');
          await page.keyboard.press('Escape');

          // The shell follows the root font size: at twice the
          // root size the toolbar and tab bar stand twice as
          // tall, as the internal pages already did.
          const heights = await page.ui.evaluate(() => {
            const read = () => ({
              toolbar: document.getElementById('toolbar').getBoundingClientRect().height,
              tabbar: document.getElementById('tabbar').getBoundingClientRect().height,
            });
            const before = read();
            document.documentElement.style.fontSize = '32px';
            const after = read();
            document.documentElement.style.fontSize = '';
            return { before, after };
          });
          assert.ok(Math.abs(heights.after.toolbar - heights.before.toolbar * 2) < 1,
            `toolbar follows the root font size: ${JSON.stringify(heights)}`);
          assert.ok(Math.abs(heights.after.tabbar - heights.before.tabbar * 2) < 1,
            `tab bar follows the root font size: ${JSON.stringify(heights)}`);
        });
      });
  });

  it('A-07: a target=_blank link and form opened by keyboard put the keyboard at the top of the new page', async () => {
    await withShellTest({ loadPath: '/' }, async (page) => {
      await withFailureArtifacts('A-07', page, async () => {
        const opener = await activeFrame(page);
        await opener.focus('#blank');
        await page.keyboard.press('Enter');
        await waitForTabCount(page, 2);
        await waitForTabTitle(page, 'Page 2');
        await page.keyboard.press('Tab');
        const landed = await activeFrame(page);
        assert.equal(
          await landed.evaluate(() => document.activeElement.textContent),
          'close', 'Tab enters the new page at its first control');

        // Back to the opener, then the form the same way.
        await page.keyboard.press('Alt+1');
        const openerAgain = await activeFrame(page);
        await openerAgain.focus('#fget-btn');
        await page.keyboard.press('Enter');
        await waitForTabCount(page, 3);
        await page.waitForFunction(
          () => window.Yoroxy.shell.tabs.getActive().loadState !== 'loading',
          null, { polling: 100 });
        const formTab = await activeFrame(page);
        assert.equal(await formTab.evaluate(() => document.hasFocus()), true,
          'the form tab page holds the keyboard focus');
        assert.equal(
          await formTab.evaluate(() => document.activeElement.tagName),
          'BODY', 'focus stands at the top of the form tab page');
      });
    });
  });

  it('A-08: the permission prompt answers and title stay on screen on a low touch screen, at 280x240 and interface zoom 150% too, the answers stay reachable at interface zoom 200% and 500%, and Escape dismisses it', async () => {
    await withShellTest({
      loadPath: '/',
      contextOptions: {
        viewport: { width: 320, height: 300 },
        hasTouch: true, isMobile: true,
      },
    }, async (page) => {
      await withFailureArtifacts('A-08', page, async () => {
        const frame = await activeFrame(page);
        frame.evaluate(() => {
          navigator.geolocation.getCurrentPosition(() => {}, () => {});
        }).catch(() => {});
        await page.ui.waitForSelector('#permission-dialog',
          { state: 'visible', timeout: 15000 });
        const measure = () => page.ui.evaluate(() => {
          const rect = (id) => {
            const b = document.getElementById(id).getBoundingClientRect();
            return { top: b.top, bottom: b.bottom, left: b.left, right: b.right };
          };
          const scroll = document.querySelector('.permission-scroll');
          const actions = document.querySelector('.permission-actions');
          const box = (el) => {
            const b = el.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom, left: b.left, right: b.right };
          };
          return {
            block: rect('permission-block'),
            always: rect('permission-always'),
            allow: rect('permission-allow'),
            title: rect('permission-title'),
            dialog: box(document.getElementById('permission-dialog')),
            actions: box(actions),
            actionsClient: actions.clientHeight,
            actionsScrollH: actions.scrollHeight,
            scrollClient: scroll.clientHeight,
            scrollRole: scroll.getAttribute('role'),
            scrollLabel: scroll.getAttribute('aria-label'),
            scrollTabIndex: scroll.tabIndex,
            scrollScrollW: scroll.scrollWidth,
            scrollClientW: scroll.clientWidth,
            actionsRole: actions.getAttribute('role'),
            actionsLabel: actions.getAttribute('aria-label'),
            actionsTabIndex: actions.tabIndex,
            actionsScrollW: actions.scrollWidth,
            actionsClientW: actions.clientWidth,
            active: document.activeElement.id,
            activeClass: document.activeElement.className,
            vw: innerWidth, vh: innerHeight,
          };
        });
        const assertOnScreen = (m, when) => {
          for (const name of ['block', 'always', 'allow']) {
            assert.ok(
              m[name].top >= 0 && m[name].bottom <= m.vh &&
              m[name].left >= 0 && m[name].right <= m.vw,
              `${name} is on screen ${when}: ${JSON.stringify(m)}`);
          }
          assert.ok(m.title.top >= 0,
            `the title starts on screen ${when}: ${JSON.stringify(m)}`);
          // The whole title - site and feature - stands in the
          // visible part of the scrolling text, above the
          // answers: a prompt whose question is cut off cannot
          // be answered knowingly, however reachable its
          // buttons are.
          assert.ok(m.title.bottom <= m.block.top,
            `the whole title is visible ${when}: ${JSON.stringify(m)}`);
          assert.ok(m.scrollClient >= 44,
            `the prompt text has room ${when}: ${JSON.stringify(m)}`);
        };
        const at100 = await measure();
        assertOnScreen(at100, 'at 320x300');
        assert.equal(at100.active, 'permission-block',
          'focus starts on the safe answer');
        // Interface zoom enlarges the prompt itself; the
        // answers stay on screen and the text keeps its room.
        await page.keyboard.press('Alt+Equal');
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '125%',
          null, { polling: 100 });
        assertOnScreen(await measure(), 'at interface zoom 125%');
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '150%',
          null, { polling: 100 });
        assertOnScreen(await measure(), 'at interface zoom 150%');
        await page.setViewportSize({ width: 280, height: 240 });
        assertOnScreen(await measure(), 'at 280x240, interface zoom 150%');
        // Past 150% the answers no longer all stand in view at
        // once: the answer row is capped below the text's
        // minimum and scrolls itself, so every answer stays reachable
        // by Tab focus and by scrolling the row, and the text
        // keeps the other half instead of being pushed off.
        const centreHit = (id) => page.ui.evaluate((btnId) => {
          const btn = document.getElementById(btnId);
          const b = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(
            (b.left + b.right) / 2, (b.top + b.bottom) / 2);
          return {
            rect: { top: b.top, bottom: b.bottom, left: b.left, right: b.right },
            hit: !!(hit && hit.closest && hit.closest('#' + btnId)),
            vw: innerWidth, vh: innerHeight,
          };
        }, id);
        const assertRowOnScreen = (m, when) => {
          for (const name of ['dialog', 'actions']) {
            assert.ok(
              m[name].top >= 0 && m[name].bottom <= m.vh &&
              m[name].left >= 0 && m[name].right <= m.vw,
              `the ${name} is on screen ${when}: ${JSON.stringify(m)}`);
          }
          assert.ok(m.scrollClient > 0,
            `the prompt text keeps room ${when}: ${JSON.stringify(m)}`);
          assert.equal(m.scrollRole, 'region',
            `the scrolling text is a named region ${when}`);
          assert.equal(m.scrollLabel, 'Permission request details',
            `the scrolling text names itself ${when}`);
          assert.equal(m.actionsRole, 'region',
            `the answer row is a named region ${when}`);
          assert.equal(m.actionsLabel, 'Permission answers',
            `the answer row names itself ${when}`);
          assert.ok(m.scrollScrollW <= m.scrollClientW,
            `the scrolling text does not overflow sideways ${when}: ` +
              JSON.stringify(m));
          assert.ok(m.actionsScrollW <= m.actionsClientW,
            `the answer row does not overflow sideways ${when}: ` +
              JSON.stringify(m));
        };
        await page.setViewportSize({ width: 360, height: 500 });
        await page.keyboard.press('Alt+Equal');
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '200%',
          null, { polling: 100 });
        assertRowOnScreen(await measure(), 'at 360x500, interface zoom 200%');
        // Tab walks the answers and the scrolling text in
        // visual order, scrolling each answer into view.
        for (const id of ['permission-always', 'permission-allow']) {
          await page.keyboard.press('Tab');
          const m = await measure();
          assert.equal(m.active, id, `Tab reaches ${id} at zoom 200%`);
          const c = await centreHit(id);
          assert.ok(c.hit && c.rect.top >= 0 && c.rect.bottom <= c.vh,
            `${id} stands in view when focused at zoom 200%: ${JSON.stringify(c)}`);
        }
        await page.keyboard.press('Tab');
        const onScroll = await measure();
        assert.equal(onScroll.activeClass, 'permission-scroll',
          'Tab then lands on the scrolling text at zoom 200%');
        assert.equal(onScroll.scrollTabIndex, 0,
          'the overflowing text is a Tab stop at zoom 200%');
        // The answer row is a stop of its own while it
        // overflows, between the text and the answers.
        if (onScroll.actionsTabIndex === 0) {
          await page.keyboard.press('Tab');
          assert.equal((await measure()).activeClass,
            'permission-actions',
            'Tab then lands on the answer row at zoom 200%');
        }
        await page.keyboard.press('Tab');
        assert.equal((await measure()).active, 'permission-block',
          'Tab cycles back to the first answer at zoom 200%');
        // The row scrolls under the pointer too: from its top,
        // the wheel brings the last answer into view.
        await page.ui.evaluate(() => {
          document.querySelector('.permission-actions').scrollTop = 0;
        });
        const row = (await measure()).actions;
        await page.mouse.move((row.left + row.right) / 2, (row.top + row.bottom) / 2);
        await page.mouse.wheel(0, 600);
        await page.ui.waitForFunction(() => {
          const a = document.querySelector('.permission-actions');
          const allow = document.getElementById('permission-allow')
            .getBoundingClientRect();
          const box = a.getBoundingClientRect();
          return allow.top >= box.top && allow.bottom <= box.bottom;
        }, null, { timeout: 10000, polling: 100 });
        assert.ok((await centreHit('permission-allow')).hit,
          'the wheel brings Allow under the pointer at zoom 200%');
        // At 500% on the same screen every answer is still
        // reachable by scrolling the row to it, however tall
        // its label stands.
        await page.keyboard.press('Alt+Equal');
        await page.keyboard.press('Alt+Equal');
        await page.keyboard.press('Alt+Equal');
        await page.keyboard.press('Alt+Equal');
        await page.ui.waitForFunction(
          () => document.documentElement.style.fontSize === '500%',
          null, { polling: 100 });
        assertRowOnScreen(await measure(), 'at 360x500, interface zoom 500%');
        for (const id of ['permission-block', 'permission-always', 'permission-allow']) {
          await page.ui.evaluate((btnId) => {
            document.getElementById(btnId).scrollIntoView({ block: 'center' });
          }, id);
          const c = await centreHit(id);
          assert.ok(c.hit,
            `${id} is reachable by scrolling the row at 360x500, zoom 500%: ${JSON.stringify(c)}`);
        }
        // At 200x200 and 500% the dialog still stands in the
        // viewport and neither region overflows sideways.
        await page.setViewportSize({ width: 200, height: 200 });
        assertRowOnScreen(await measure(),
          'at 200x200, interface zoom 500%');
        // On a large screen at 500% every answer stands in
        // view again without scrolling the row, and the title
        // starts in view above them.
        await page.setViewportSize({ width: 1280, height: 800 });
        const large = await measure();
        assertRowOnScreen(large, 'at 1280x800, interface zoom 500%');
        for (const name of ['block', 'always', 'allow']) {
          assert.ok(
            large[name].top >= 0 && large[name].bottom <= large.vh &&
            large[name].left >= 0 && large[name].right <= large.vw,
            `${name} is on screen at 1280x800, interface zoom 500%: ${JSON.stringify(large)}`);
        }
        assert.ok(large.title.top >= large.dialog.top &&
          large.title.top < large.actions.top,
          `the title starts in view at 1280x800, zoom 500%: ${JSON.stringify(large)}`);
        await page.keyboard.press('Escape');
        await page.ui.waitForFunction(
          () => document.getElementById('permission-dialog').hidden,
          null, { polling: 100 });
      });
    });
  });

  it('A-09: touch targets and the address field stay usable at 360, 320, 280, and 200px, with no horizontal overflow', async () => {
    for (const { width, failureArtifact } of [
      { width: 360, failureArtifact: 'A-09-360' },
      { width: 320, failureArtifact: 'A-09-320' },
      { width: 280, failureArtifact: 'A-09-280' },
    ]) {
      await withShellTest({
        contextOptions: {
          viewport: { width, height: 600 }, hasTouch: true, isMobile: true,
        },
      }, async (page) => {
        await withFailureArtifacts(failureArtifact, page, async () => {
          const m = await page.ui.evaluate(() => {
            const rect = (sel) => {
              const b = document.querySelector(sel).getBoundingClientRect();
              return { w: b.width, h: b.height, right: b.right };
            };
            const close = document.querySelector('.tab-close');
            const cb = close.getBoundingClientRect();
            const corners = [
              [cb.left - 4, cb.top - 4], [cb.right + 4, cb.top - 4],
              [cb.left - 4, cb.bottom + 4], [cb.right + 4, cb.bottom + 4],
            ].map(([x, y]) => {
              const t = document.elementFromPoint(x, y);
              return !!(t && t.closest && t.closest('.tab-close'));
            });
            return {
              sw: document.documentElement.scrollWidth,
              back: rect('#back-btn'), site: rect('#site-btn'),
              menu: rect('#menu-btn'), address: rect('#address'),
              tabHit: rect('.tab-hit'), corners,
            };
          });
          assert.ok(m.sw <= width, `no horizontal overflow at ${width}: ${JSON.stringify(m)}`);
          assert.ok(m.back.w >= 36 && m.back.h >= 44, `toolbar target at ${width}: ${JSON.stringify(m.back)}`);
          assert.ok(m.menu.w >= 36 && m.menu.h >= 44, `menu target at ${width}: ${JSON.stringify(m.menu)}`);
          assert.ok(m.site.w >= 32 && m.site.h >= 44, `site target at ${width}: ${JSON.stringify(m.site)}`);
          assert.ok(m.address.w >= 80, `address field at ${width}: ${JSON.stringify(m.address)}`);
          assert.ok(m.tabHit.h >= 44, `tab hit height at ${width}: ${JSON.stringify(m.tabHit)}`);
          assert.deepEqual(m.corners, [true, true, true, true],
            'the tab close hit area reaches 44px through its pseudo-element');
        });
      });
    }
    await withShellTest({
      contextOptions: {
        viewport: { width: 200, height: 600 }, hasTouch: true, isMobile: true,
      },
    }, async (page, { appBase, context }) => {
      await withFailureArtifacts('A-09-200', page, async () => {
        const m = await page.ui.evaluate(() => {
          const rect = (sel) => {
            const b = document.querySelector(sel).getBoundingClientRect();
            return { w: b.width, h: b.height, right: b.right };
          };
          return {
            sw: document.documentElement.scrollWidth,
            site: rect('#site-btn'), address: rect('#address'),
            menu: rect('#menu-btn'),
          };
        });
        assert.ok(m.sw <= 200, `no horizontal overflow at 200: ${JSON.stringify(m)}`);
        assert.ok(m.address.w >= 100,
          `the address bar takes its own row at 200: ${JSON.stringify(m.address)}`);
        assert.ok(m.site.w >= 32 && m.menu.right <= 200,
          `site and menu stay usable at 200: ${JSON.stringify(m)}`);
        await page.keyboard.press('Control+f');
        await page.waitForSelector('#find-bar:not([hidden])');
        const findW = await page.ui.evaluate(
          () => document.getElementById('find-input').getBoundingClientRect().width);
        assert.ok(findW >= 32, `the find field keeps a usable width at 200: ${findW}`);
        // The New Tab page at the same width: no overflow, and
        // the Discord invitation still stands on it.
        const nt = await context.newPage();
        await nt.goto(appBase + '/internal/newtab.html');
        await nt.waitForSelector('#search-input');
        const ntM = await nt.evaluate(() => ({
          sw: document.documentElement.scrollWidth,
          discord: !!document.getElementById('discord-link'),
        }));
        assert.ok(ntM.sw <= 200, `New Tab does not overflow at 200: ${JSON.stringify(ntM)}`);
        assert.equal(ntM.discord, true, 'the Discord invitation stands');
        // At a 500% root size the invitation wraps inside the
        // screen instead of standing past both edges (the
        // nowrap pill measured 604px wide on a 360px screen),
        // and focusing it brings it into view.
        for (const size of [
          { width: 360, height: 500 }, { width: 200, height: 200 },
        ]) {
          await nt.setViewportSize(size);
          const pill = await nt.evaluate(() => {
            document.documentElement.style.fontSize = '500%';
            const el = document.getElementById('discord-link');
            el.focus();
            const b = el.getBoundingClientRect();
            return {
              top: b.top, bottom: b.bottom,
              left: b.left, right: b.right,
              vw: innerWidth, vh: innerHeight,
            };
          });
          assert.ok(pill.left >= 0 && pill.right <= pill.vw,
            `the Discord invitation stands inside the width at ` +
              `${size.width}x${size.height}, zoom 500%: ` +
              JSON.stringify(pill));
          assert.ok(pill.top < pill.vh && pill.bottom > 0,
            `focusing the Discord invitation brings it into ` +
              `view at ${size.width}x${size.height}, zoom 500%: ` +
              JSON.stringify(pill));
        }
        await nt.close();
      });
    });
  });

  it('A-10: the tab list is one menu - arrows walk the tabs and then the actions', async () => {
    await withShellTest({ extraTabs: 2 }, async (page) => {
      await withFailureArtifacts('A-10', page, async () => {
        await page.click('#tabs-btn');
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const focusedLabel = () => page.ui.evaluate(
          () => document.activeElement.querySelector('.ctx-label')?.textContent);
        // Focus starts on the checked (active, third) tab.
        assert.equal(await focusedLabel(), 'New Tab');
        await page.keyboard.press('ArrowDown');
        assert.equal(await focusedLabel(), 'New tab',
          'the next item after the tabs is the New tab action');
        await page.keyboard.press('ArrowDown');
        assert.equal(await focusedLabel(), 'New Tab',
          'and the walk wraps to the first tab');
        await page.keyboard.press('ArrowUp');
        assert.equal(await focusedLabel(), 'New tab',
          'ArrowUp from the first tab reaches the action again');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#ctxmenu', { state: 'hidden' });
      });
    });
  });

  it('A-11: the warning and address-error bars are named, on-screen, keyboard-scrollable Tab stops while they overflow at interface zoom 500%, and the toast, find, site panel, menu, and suggestions bars stand on screen too', async () => {
    await withShellTest({
      loadPath: '/',
      contextOptions: { viewport: { width: 360, height: 500 } },
    }, async (page) => {
      await withFailureArtifacts('A-11', page, async () => {
        await page.waitForSelector('#site-warning:not([hidden])');
        const measure = () => page.ui.evaluate(() => {
          const bar = (id) => {
            const el = document.getElementById(id);
            const b = el.getBoundingClientRect();
            return {
              hidden: el.hidden,
              tabIndex: el.tabIndex,
              role: el.getAttribute('role'),
              label: el.getAttribute('aria-label'),
              rect: {
                top: b.top, bottom: b.bottom,
                left: b.left, right: b.right,
              },
              scrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight,
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              scrollTop: el.scrollTop,
            };
          };
          return {
            tabbar: bar('tabbar'),
            toolbar: bar('toolbar'),
            warning: bar('site-warning'),
            error: bar('address-error'),
            toasts: bar('toasts'),
            find: bar('find-bar'),
            panel: bar('site-panel'),
            menu: bar('ctxmenu'),
            suggestions: bar('suggestions'),
            address: bar('address'),
            vw: innerWidth, vh: innerHeight,
            active: document.activeElement.id,
          };
        });
        const assertOnScreen = (m, name) => {
          const r = m[name].rect;
          assert.ok(
            r.top >= 0 && r.bottom <= m.vh &&
            r.left >= 0 && r.right <= m.vw,
            `the ${name} bar stands on screen at zoom 500%: ` +
              JSON.stringify(m[name]));
          assert.ok(
            m[name].scrollWidth <= m[name].clientWidth,
            `the ${name} bar does not overflow sideways at ` +
              `zoom 500%: ` + JSON.stringify(m[name]));
        };
        const fitted = await measure();
        assert.equal(fitted.warning.tabIndex, -1,
          'the warning is no Tab stop while it fits');
        await page.ui.evaluate(() => {
          document.documentElement.style.fontSize = '500%';
          const address = document.getElementById('address');
          address.value = 'a'.repeat(40000);
          address.dispatchEvent(
            new Event('input', { bubbles: true }));
        });
        await page.ui.waitForFunction(() =>
          document.getElementById('site-warning').tabIndex === 0 &&
          document.getElementById('address-error').tabIndex === 0,
        null, { timeout: 5000, polling: 100 });
        const overflowing = await measure();
        // The bars themselves stand in the viewport, not only
        // their Tab stops: the tab bar and the toolbar cap to
        // a share of the screen and scroll inside themselves,
        // where the wrapped toolbar once stood 745px tall on
        // this screen and the warning under it at top 960.
        for (const name of ['tabbar', 'toolbar', 'warning', 'error']) {
          const r = overflowing[name].rect;
          assert.ok(
            r.top >= 0 && r.bottom <= overflowing.vh &&
            r.left >= 0 && r.right <= overflowing.vw,
            `the ${name} stands on screen at zoom 500%: ` +
              JSON.stringify(overflowing[name]));
        }
        assertOnScreen(overflowing, 'warning');
        assertOnScreen(overflowing, 'error');
        assert.equal(overflowing.warning.role, 'region');
        assert.equal(overflowing.warning.label, 'Site warning',
          'the overflowing warning stop names what it holds');
        assert.equal(overflowing.error.role, 'alert');
        assert.equal(overflowing.error.label, 'Address error',
          'the overflowing error stop names what it holds');
        assert.ok(overflowing.address.clientWidth > 0,
          'the address field keeps a width inside its pill at ' +
            'zoom 500%: ' + JSON.stringify(overflowing.address));
        for (const name of ['warning', 'error']) {
          assert.ok(
            overflowing[name].scrollHeight >
              overflowing[name].clientHeight,
            `the ${name} bar overflows at zoom 500%: ` +
              JSON.stringify(overflowing[name]));
          assert.equal(overflowing[name].tabIndex, 0,
            `the overflowing ${name} bar is a Tab stop`);
        }
        await page.ui.evaluate(() =>
          document.getElementById('site-warning').focus());
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        const scrolled = await measure();
        assert.equal(scrolled.active, 'site-warning',
          'the warning bar takes focus');
        assert.ok(scrolled.tabbar.rect.top >= 0,
          'focusing the warning does not scroll the shell: ' +
            JSON.stringify(scrolled.tabbar));
        assertOnScreen(scrolled, 'warning');
        assert.ok(scrolled.warning.scrollTop > 0,
          'arrow keys scroll the warning bar: ' +
            JSON.stringify(scrolled.warning));
        const results = await new AxeBuilder({ page })
          .exclude('#content').analyze();
        assert.deepEqual(seriousViolations(results), [],
          'no serious axe violation with both bars overflowing: ' +
            describeViolations(results.violations));

        // The other stacked bars at the same zoom: a toast,
        // the find bar, the site panel, the menu, and the
        // suggestions each stand in the viewport, and the
        // scrolling ones among them are named Tab stops while
        // they overflow, as the warning and error bars are.
        await page.ui.evaluate(() => window.Yoroxy.ui.toast({
          message: 'Toast probe message fairly long to wrap ' +
            'several lines at this zoom level yes',
          timeout: 60000,
        }));
        await page.ui.waitForFunction(() =>
          document.getElementById('toasts').tabIndex === 0,
        null, { timeout: 5000, polling: 100 });
        const toasted = await measure();
        assertOnScreen(toasted, 'toasts');
        assert.equal(toasted.toasts.role, 'region');
        assert.equal(toasted.toasts.label, 'Notifications');
        await page.keyboard.press('Control+f');
        await page.waitForSelector('#find-bar:not([hidden])');
        assertOnScreen(await measure(), 'find');
        await page.keyboard.press('Escape');
        await page.ui.evaluate(() =>
          document.getElementById('site-btn').click());
        await page.waitForSelector('#site-panel:not([hidden])');
        await page.ui.waitForFunction(() =>
          document.getElementById('site-panel').tabIndex === 0,
        null, { timeout: 5000, polling: 100 });
        const panelled = await measure();
        assertOnScreen(panelled, 'panel');
        assert.equal(panelled.panel.label, 'Site information');
        await page.keyboard.press('Escape');
        await page.ui.evaluate(() =>
          document.getElementById('menu-btn').click());
        await page.waitForSelector('#ctxmenu:not([hidden])');
        const menued = await measure();
        assertOnScreen(menued, 'menu');
        assert.equal(menued.menu.label, 'Menu');
        await page.keyboard.press('Escape');
        await page.ui.evaluate(() => {
          const address = document.getElementById('address');
          address.focus();
          address.value = '127';
          address.dispatchEvent(
            new Event('input', { bubbles: true }));
        });
        await page.waitForSelector(
          '#suggestions:not([hidden]) .suggestion');
        assertOnScreen(await measure(), 'suggestions');
        await page.keyboard.press('Escape');
      });
    });
  });

});
