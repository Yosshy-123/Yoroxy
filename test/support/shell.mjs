/*
 * Helpers for driving the Yoroxy browser shell from Playwright tests.
 * Kept deliberately thin: tests should read like a sequence of user
 * actions, with app-state polling hidden in here.
 */
import assert from 'node:assert/strict';
import { ensureServers } from './ensure-servers.mjs';
import { pollUntil } from './stable.mjs';
import { assertContextOptions, launchBrowser, withBrowser } from './browser.mjs';
import { withSettings, withStorageDisabled } from './settings.mjs';

/*
 * The shell is two documents: the container (the page itself: tab manager,
 * window.Yoroxy in test mode, the tab frames) and the browser interface, a
 * sandboxed iframe (tab bar, address bar, toolbar, toasts, menus).
 * Specs address the shell as one page, so the Page returned by
 * openShell() is wrapped: Page methods that take a selector for something on
 * screen (click, fill, textContent, locator, waitForSelector, ...) act on the
 * interface frame, and everything else (evaluate, waitForFunction, keyboard,
 * mouse, screenshot, on, ...) stays on the page, i.e. the container.
 *
 *   page.ui              the interface Frame, for evaluate()/waitForFunction()
 *                        code that reads the interface's DOM
 *   page.mainFrame()     the container, for selectors of the container's DOM
 *                        (the tab frames: .tab-frame)
 */
const UI_FRAME_METHODS = new Set([
  'click', 'dblclick', 'fill', 'press', 'type', 'hover', 'focus', 'check', 'uncheck', 'dragAndDrop',
  'selectOption', 'dispatchEvent', 'tap',
  '$', '$$', '$eval', '$$eval', 'locator',
  'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTitle', 'getByTestId',
  'textContent', 'innerText', 'innerHTML', 'getAttribute', 'inputValue',
  'isVisible', 'isHidden', 'isEnabled', 'isDisabled', 'isChecked', 'isEditable',
  'waitForSelector',
]);

/*
 * What the user does in the interface reaches the container, and what the
 * container then decides reaches the interface again, as messages: it takes a
 * moment. After an action the wrapper below waits for that round trip (two
 * animation frames in the interface, two in the container, and two more in
 * the interface for the reply), so a test can read the result straight away.
 *
 * That is all settle() waits for. State reflected through a timer with a
 * real delay - a coalesced settings notification, a debounced save or
 * search - has not necessarily landed when settle() returns, and no
 * generic wait can know which state an action was meant to change:
 * a spec asserting such state polls for it (pollUntil from
 * support/stable.mjs, or waitForFunction), it does not rely on the
 * action wrapper. Lengthening settle() to cover the longest timer
 * would slow every action and still prove nothing about the state.
 */
const UI_ACTION_METHODS = new Set([
  'click', 'dblclick', 'fill', 'press', 'type', 'check', 'uncheck', 'dragAndDrop', 'selectOption', 'dispatchEvent', 'tap',
]);
/*
 * Two animation frames and one timer turn in one document. The
 * timer turn after the frames lets zero-delay timers the action
 * scheduled run before the read that follows; timers with a real
 * delay are not waited out (above).
 *
 * Each document's wait is bounded on the Node side, not in the
 * page: a page that is not painting (backgrounded, occluded, or
 * starved of rendering under parallel load) may not produce
 * frames at all, and a page whose main thread is blocked cannot
 * run an in-page fallback timer either, so an evaluate() waiting
 * on frames has no bound of its own in either case. Racing it
 * against a Node timer bounds each document at the fallback
 * below (three documents, so settle() as a whole at three times
 * that) whatever the page is doing. The cost is that a wait
 * abandoned at the bound may not have seen the round trip land:
 * the message round trip the frames stand for is task-queue
 * work, so it has normally finished long before the bound, and
 * a spec asserting state that matters polls for that state
 * (above) rather than trusting settle() to have proved it. The
 * abandoned evaluate keeps running in the page; its late
 * rejection is swallowed rather than surfacing in a later test.
 */
const FRAMES = () =>
  new Promise((resolve) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => setTimeout(resolve, 0))
    );
  });
const SETTLE_FALLBACK_MS = 500;

async function settleDocument(frame) {
  const pending = frame.evaluate(FRAMES);
  pending.catch(() => {}); // the abandoned-wait rejection, above
  let timer;
  try {
    await Promise.race([
      pending,
      new Promise((resolve) => { timer = setTimeout(resolve, SETTLE_FALLBACK_MS); }),
    ]);
  } catch {
    /* the page or frame went away (closed, navigated): nothing left to wait for */
  } finally {
    clearTimeout(timer);
  }
}

async function settle(page) {
  const ui = uiFrameOf(page);
  if (!ui) return;
  await settleDocument(ui);
  await settleDocument(page.mainFrame());
  await settleDocument(ui);
}

function wrapInput(target, input, methods) {
  return new Proxy(input, {
    get(obj, prop) {
      const value = obj[prop];
      if (typeof value !== 'function') return value;
      if (!methods.has(prop)) return value.bind(obj);
      return async (...args) => {
        const result = await value.apply(obj, args);
        await settle(target);
        return result;
      };
    },
  });
}
/*
 * Complete input actions settle; down and up do not. They are
 * the two halves of one gesture (a drag, a held key), and
 * settling between them would change the gesture itself - the
 * hold would last the settle, with key repeat and drag timing
 * to match - for a round trip the gesture has not finished
 * causing. The cost is that state after an up may not have
 * round-tripped before the next read, so a spec that ends a
 * gesture with up polls for the state it asserts, as it does
 * for timer-reflected state (above).
 */
const INPUT_METHODS = new Set(['press', 'type', 'insertText', 'click', 'dblclick', 'wheel']);

function uiFrameOf(page) {
  const main = page.mainFrame();
  // The interface frame carries no name (a named frame is a navigation
  // target); it is identified by the document it shows, by exact
  // path: a proxied tab frame's address carries the target's path
  // inside it, so a site page named shell-ui.html would match a
  // substring reading and be taken for the interface.
  return page.frames().find((f) => {
    if (f === main || f.parentFrame() !== main) return false;
    try {
      return new URL(f.url()).pathname === '/shell-ui.html';
    } catch {
      return false;
    }
  }) || null;
}

export function wrapShellPage(page) {
  return new Proxy(page, {
    get(target, prop) {
      if (prop === 'ui') {
        const frame = uiFrameOf(target);
        if (!frame) throw new Error('the interface frame (#ui) is not there (yet)');
        return frame;
      }
      if (prop === 'keyboard' || prop === 'mouse') return wrapInput(target, target[prop], INPUT_METHODS);
      if (UI_FRAME_METHODS.has(prop)) {
        const frame = uiFrameOf(target);
        if (!frame) throw new Error(`page.${String(prop)}(): the interface frame (#ui) is not there (yet)`);
        if (UI_ACTION_METHODS.has(prop)) {
          return async (...args) => {
            const result = await frame[prop](...args);
            await settle(target);
            return result;
          };
        }
        return frame[prop].bind(frame);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Resolves once the interface frame exists and has drawn its first tab. */
export async function waitForInterface(page) {
  const deadline = Date.now() + 30000;
  while (!uiFrameOf(page)) {
    if (Date.now() > deadline) throw new Error('the interface frame never appeared');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // Attached, not visible: in the narrow vertical layout the tab list is
  // inside the closed drawer.
  await uiFrameOf(page).waitForSelector('#tablist .tab', { state: 'attached', timeout: 30000 });
  // The first tab exists as soon as it is created, but its page (New Tab) is still loading: acting on
  // it before its scripts have run (typing in the search box, clicking its links) would race them.
  // The frame element can be attached before its content frame exists
  // (or be replaced while it is read); that is retried, never skipped:
  // returning without the load wait would hand back a shell whose
  // first page may not have run its scripts yet.
  const loadDeadline = Date.now() + 30000;
  for (;;) {
    const handle = await page.mainFrame().waitForSelector('.tab-frame.is-active', { state: 'attached', timeout: 30000 });
    const tabFrame = await handle.contentFrame();
    if (tabFrame) {
      await tabFrame.waitForLoadState('load', { timeout: 30000 });
      return;
    }
    if (Date.now() > loadDeadline) {
      throw new Error('the active tab frame never produced a content frame to wait for');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Opens a fresh page at the shell (container.html) and waits for boot.
 *
 * `viaDom: true` waits for the first tab to appear in the DOM instead of
 * polling window.Yoroxy. It is for contexts that enforce the page's CSP
 * (waitForFunction's string evaluation is forbidden there) and for a server
 * running without test hooks (window.Yoroxy does not exist there).
 */
function collectLogs(page, logs = []) {
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) logs.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  return logs;
}

/**
 * The pageerror gate for a whole browser context: every page the
 * context opens from now on - the shell, its opener, a standalone
 * internal page, a real page the test opens - has its console
 * errors/warnings and pageerrors collected into `logs`, and
 * assertNoUnexpectedPageErrors() fails on any pageerror that
 * `allowPageErrors` does not excuse (true excuses all; a list
 * excuses only pageerrors whose message - the part after the
 * "pageerror: " prefix, so a substring like "pageerror" cannot
 * excuse every error - contains one of its substrings, and each
 * substring must be a non-empty string: an empty one would match
 * every message, and a non-string is a caller bug, so both throw
 * here instead of silently excusing everything; anything else
 * excuses none). Console entries do not fail the gate, proxied
 * pages logging them legitimately, with one exception: the
 * shell bundle's own source load failure, logged as a console
 * error in the exact form "[yoroxy] <source> failed to load"
 * (scripts/build-assets.mjs), fails it as a pageerror does,
 * excused the same way - a source that threw while loading
 * leaves the shell partly built, and no proxied page logs in
 * that form.
 *
 * Attach it before the first page is opened, or pages opened
 * earlier are outside the gate. The judgement is made when
 * assertNoUnexpectedPageErrors() is called, over the pageerrors
 * delivered by then: withShellTest calls it immediately after the
 * test body resolves, so an error a page throws only after that
 * point (a delayed timer, teardown) is not judged - no fixed
 * grace wait is added, because no duration would prove a delayed
 * throw is not still coming, and it would tax every test.
 */
export function guardPageErrors(context, allowPageErrors = false) {
  // A string here is a caller who meant a one-item list (or
  // true); read as neither, it would excuse nothing and fail
  // the test for the error it meant to allow, so it is refused
  // where it is passed instead.
  if (typeof allowPageErrors !== 'boolean' && !Array.isArray(allowPageErrors)) {
    throw new Error(
      `allowPageErrors must be a boolean or a list of substrings, got ${JSON.stringify(allowPageErrors)}`
    );
  }
  const allowed = Array.isArray(allowPageErrors) ? allowPageErrors : [];
  for (const substring of allowed) {
    if (typeof substring !== 'string' || substring === '') {
      throw new Error(
        `allowPageErrors substrings must be non-empty strings, got ${JSON.stringify(substring)}`
      );
    }
  }
  const logs = [];
  context.on('page', (anyPage) => collectLogs(anyPage, logs));
  return {
    logs,
    assertNoUnexpectedPageErrors() {
      const unexpected = logs.filter((line) => {
        let message;
        if (line.startsWith('pageerror: ')) {
          message = line.slice('pageerror: '.length);
        } else if (/^error: \[yoroxy\] \S+ failed to load(?:\s|$)/
            .test(line)) {
          message = line.slice('error: '.length);
        } else {
          return false;
        }
        if (allowPageErrors === true) return false;
        return !allowed.some((substring) => message.includes(substring));
      });
      assert.deepEqual(
        unexpected,
        [],
        'uncaught page error(s) or shell source load failure(s) ' +
          'during the test (allowPageErrors opts out for expected ones)'
      );
    },
  };
}

export async function openShell(context, base, path = '/container.html', { viaDom = false, ...unknownOptions } = {}) {
  // An option not read here is a typo, not a no-op (see
  // withShellTest): a mistyped viaDom would wait for the shell
  // state the caller meant to skip, or skip the wait it wanted.
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown openShell option(s): ${unknown.join(', ')}`);
  }
  const page = wrapShellPage(await context.newPage());
  const logs = collectLogs(page);
  page.testLogs = logs; // read by withFailureArtifacts on failure
  await page.goto(base + path);
  await waitForInterface(page);
  if (!viaDom) {
    await page.waitForFunction(
      () => window.Yoroxy && window.Yoroxy.shell && window.Yoroxy.shell.tabs.getTabs().length >= 1,
      null,
      { timeout: 30000, polling: 100 }
    );
  }
  return { page, logs };
}

/**
 * Opens the shell the way it is opened in production: by loading the
 * launcher (/) in a page, which opens an about:blank window and writes
 * container.html into it (launcher.js). In such a window the browser
 * records no session history for the tab iframes, which Back / Forward must
 * not depend on. The launcher also sends the original page to the cloak URL,
 * so the browser of the calling test must be launched with
 * `blockExternalNetwork: true` (withShellTest option) to keep that off the
 * network.
 *
 * `path` is the launcher path ('/' or '/index.html'); the shell document
 * inherits it as its URL, which is exactly what internal pages key their
 * in-shell detection on, so both spellings are worth exercising.
 *
 * Returns { page: the injected shell, opener, logs } with the same log
 * collection as openShell.
 */
async function openInjectedShell(context, base, { path = '/', ...unknownOptions } = {}) {
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown openInjectedShell option(s): ${unknown.join(', ')}`);
  }
  const opener = await context.newPage();
  // Attach log collection the moment the popup exists, before its scripts
  // run, matching openShell's before-navigation attachment.
  let logs = [];
  const onPage = (popup) => {
    if (popup !== opener) logs = collectLogs(popup);
  };
  context.on('page', onPage);
  try {
    const popupPromise = context.waitForEvent('page', { timeout: 30000 });
    // If goto() fails first, the popup wait must not surface as an
    // unhandled rejection on top of the real failure.
    popupPromise.catch(() => {});
    await opener.goto(base + path);
    const page = wrapShellPage(await popupPromise);
    page.testLogs = logs; // read by withFailureArtifacts on failure
    await waitForInterface(page);
    await page.waitForFunction(
      () => window.Yoroxy && window.Yoroxy.shell && window.Yoroxy.shell.tabs.getTabs().length >= 1,
      null,
      { timeout: 30000, polling: 100 }
    );
    return { page, opener, logs };
  } finally {
    // Whatever failed above, the listener does not stay on the
    // context to collect (or misattribute) later pages' logs.
    context.off('page', onPage);
  }
}

/** Snapshot of every tab's public fields, in display order. */
export function tabsInfo(page) {
  return page.evaluate(() => {
    const tabs = window.Yoroxy.shell.tabs;
    const active = tabs.getActive();
    return tabs.getTabs().map((t) => ({
      id: t.id,
      kind: t.kind,
      url: t.url,
      title: t.title,
      active: active ? t.id === active.id : false,
      loading: t.loadState === 'loading',
      origin: t.origin,
      pinned: t.pinned,
      muted: t.muted,
      audible: t.audible,
      zoom: t.zoom,
      name: t.name,
      favicon: t.favicon,
    }));
  });
}

function activeTabId(page) {
  return page.evaluate(() => window.Yoroxy.shell.tabs.getActive()?.id ?? null);
}

export async function frameOf(page, tabId) {
  const handle = await page.mainFrame().$(`iframe[data-tab-id="${tabId}"]`);
  assert.ok(handle, `no iframe found for tab ${tabId}`);
  return handle.contentFrame();
}

export async function activeFrame(page) {
  const id = await activeTabId(page);
  assert.ok(id, 'no active tab');
  return frameOf(page, id);
}

/*
 * Records the URL the next web navigation starts with, and returns a
 * function resolving to it. Install it while the active tab is not a
 * web tab, before the action that navigates (typing a search, say);
 * installing it over a web tab, or twice without reading the first
 * watch, throws instead of recording the standing URL or silently
 * replacing the first watch.
 *
 * The starting URL is the tab's URL only until the destination
 * answers: a redirect replaces it, and a failed load replaces it
 * with the error page's address, so polling the tab from Node can
 * miss it entirely when the answer is fast. An in-page interval
 * reads the tab state every millisecond, so the first web URL it
 * sees is the starting one unless the tab's URL is replaced again
 * within the same millisecond - a redirect or failure that fast
 * would be recorded instead, and the check would fail on the
 * recorded URL rather than pass on a wrong one. That is what a
 * search-URL check asserts; the load's outcome is not part of it.
 */
export async function watchNextWebNavigation(page) {
  await page.evaluate(() => {
    if (window.__yoroxyNextWebNavigation) {
      throw new Error('watchNextWebNavigation: a watch is already installed');
    }
    const active = window.Yoroxy.shell.tabs.getActive();
    if (active && active.kind === 'web') {
      throw new Error(
        'watchNextWebNavigation: the active tab is already a web tab');
    }
    const watch = { url: null, timer: null };
    window.__yoroxyNextWebNavigation = watch;
    watch.timer = setInterval(() => {
      const tab = window.Yoroxy.shell.tabs.getActive();
      if (tab && tab.kind === 'web') {
        watch.url = tab.url;
        clearInterval(watch.timer);
      }
    }, 1);
  });
  return async () => {
    try {
      return await pollUntil(
        () => page.evaluate(
          () => window.__yoroxyNextWebNavigation?.url ?? null),
        (url) => url !== null,
        {
          timeoutMs: 15000,
          pollMs: 100,
          message: 'the next web navigation starts',
        },
      );
    } finally {
      await page.evaluate(() => {
        const watch = window.__yoroxyNextWebNavigation;
        if (watch) clearInterval(watch.timer);
        delete window.__yoroxyNextWebNavigation;
      }).catch(() => { /* the page went away; nothing to clear */ });
    }
  };
}

/*
 * Dispatches one pointer event on an interface element, as a
 * touch or pen press would deliver it. Playwright's mouse is a
 * mouse, and the long-press timers treat pointer types and
 * pointer ids separately, so the events are built in the page.
 */
export async function dispatchPointer(page, selector, type, {
  pointerId = 1, pointerType = 'touch', ...unknownOptions
} = {}) {
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown dispatchPointer option(s): ${unknown.join(', ')}`);
  }
  await page.ui.evaluate(([sel, eventType, id, kind]) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(eventType, {
      bubbles: true, pointerId: id, pointerType: kind, button: 0,
      clientX: r.left + 5, clientY: r.top + 5,
    }));
  }, [selector, type, pointerId, pointerType]);
}

/** Whether the interface context menu is showing. */
export function contextMenuOpen(page) {
  return page.ui.evaluate(
    () => !document.getElementById('ctxmenu').hidden);
}

/** Types into the address bar and presses Enter (or Alt+Enter). */
export async function typeAddress(page, text, { alt = false, ...unknownOptions } = {}) {
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown typeAddress option(s): ${unknown.join(', ')}`);
  }
  await page.click('#address');
  await page.fill('#address', text);
  await page.press('#address', alt ? 'Alt+Enter' : 'Enter');
}

/*
 * The state waits below poll on a timer, not requestAnimationFrame: the
 * shell being waited on is not always the page in front (a second shell
 * window, a popup the shell opened), and a page that is not painting
 * produces no frames for rAF polling to run on, however long the state
 * has actually held. The predicates are cheap field reads, so the timer
 * costs nothing when the page is in front either.
 */

/**
 * Resolves once the active tab matches `predicate(tab, arg)`, or
 * throws. The predicate is stringified and evaluated in the page,
 * so it cannot close over test-side variables: pass any value it
 * needs as `opts.arg`.
 */
/*
 * The waits below read only `timeout` from opts (waitForActiveTab
 * also `arg`): Playwright ignores an option key it does not know,
 * and the polling interval stands after the spread, so a mistyped
 * timeout - or a polling the caller meant to set - would silently
 * wait on the stated terms instead of the asked ones.
 */
function refuseUnknownWaitOptions(name, opts, allowed) {
  const unknown = Object.keys(opts).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new Error(`unknown ${name} option(s): ${unknown.join(', ')}`);
  }
}

export function waitForActiveTab(page, predicate, opts = {}) {
  refuseUnknownWaitOptions('waitForActiveTab', opts, ['arg', 'timeout']);
  const { arg, ...waitOpts } = opts;
  return page.waitForFunction(
    ({ src, arg }) => {
      const fn = new Function('tab', 'arg', `return (${src})(tab, arg)`);
      const tab = window.Yoroxy.shell.tabs.getActive();
      return tab ? fn(tab, arg) : false;
    },
    { src: predicate.toString(), arg },
    { timeout: 15000, ...waitOpts, polling: 100 }
  );
}

/** Resolves once the shell has exactly `n` tabs. */
export function waitForTabCount(page, n, opts = {}) {
  refuseUnknownWaitOptions('waitForTabCount', opts, ['timeout']);
  return page.waitForFunction((n) => window.Yoroxy.shell.tabs.getTabs().length === n, n, {
    timeout: 15000,
    ...opts,
    polling: 100,
  });
}

/**
 * Resolves once the tabs stand in exactly the given id order.
 * For a drag: locator.dragTo() ends the gesture, but the reorder
 * it causes lands asynchronously, so reading the order straight
 * after it races the drop handling.
 */
export function waitForTabOrder(page, ids, opts = {}) {
  refuseUnknownWaitOptions('waitForTabOrder', opts, ['timeout']);
  return page.waitForFunction(
    (want) => window.Yoroxy.shell.tabs.getTabs().map((t) => t.id).join(',') === want,
    ids.join(','),
    { timeout: 15000, ...opts, polling: 100 }
  );
}

/** Resolves once some tab (any tab) has the given title and isn't loading. */
export function waitForTabTitle(page, title, opts = {}) {
  refuseUnknownWaitOptions('waitForTabTitle', opts, ['timeout']);
  return page.waitForFunction(
    (title) => window.Yoroxy.shell.tabs.getTabs().some((t) => t.title === title && t.loadState !== 'loading'),
    title,
    { timeout: 15000, ...opts, polling: 100 }
  );
}

/**
 * Navigates the active tab to a fixture URL and waits for that page
 * to finish loading. The wait names the destination by the URL
 * typed, because "a web tab that is not loading" is already true
 * of the previous page and would resolve before the navigation
 * even starts.
 */
export async function loadFixturePath(page, fixtureBase, urlPath = '/') {
  await typeAddress(page, fixtureBase + urlPath);
  await page.waitForFunction(
    (want) => {
      const t = window.Yoroxy.shell.tabs.getActive();
      return t && t.kind === 'web' && t.loadState !== 'loading' && t.title !== 'Loading…' &&
        t.url === want;
    },
    fixtureBase + urlPath,
    { timeout: 15000, polling: 100 }
  );
}

/*
 * Waits for the named internal page and resolves with its frame.
 * The page is named by its tab URL: "an internal tab that is not
 * loading" is already true of the internal page showing before
 * the navigation.
 */
export async function waitForInternalUrl(page, url) {
  await waitForActiveTab(
    page,
    (t, want) => t.kind === 'internal' && t.loadState !== 'loading' &&
      (t.url === want || t.url.startsWith(want + '?') || t.url.startsWith(want + '#')),
    { arg: url },
  );
  return activeFrame(page);
}

/*
 * Opens an internal page by address and waits for that page. An
 * unknown address lands on the error page, so its caller passes
 * expectedUrl 'yoroxy://error' and the destination text the error
 * page must show, which is what tells successive error pages apart.
 */
export async function openInternal(page, address, {
  expectedUrl = address, expectedText, ...unknownOptions
} = {}) {
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown openInternal option(s): ${unknown.join(', ')}`);
  }
  await typeAddress(page, address);
  const frame = await waitForInternalUrl(page, expectedUrl);
  if (expectedText === undefined) return frame;
  // Re-acquire the frame while waiting: navigating the same tab
  // replaces its document.
  await pollUntil(
    async () => {
      const current = await activeFrame(page);
      return current.evaluate(() => document.body?.innerText ?? '')
        .catch(() => '');
    },
    (text) => text.includes(expectedText),
    {
      timeoutMs: 15000,
      pollMs: 250,
      message: `error page for ${address} shows ${JSON.stringify(expectedText)}`,
    },
  );
  return activeFrame(page);
}

/** Opens Settings with the gear button; resolves with its frame. */
export async function openSettings(page) {
  await page.click('#settings-btn');
  return waitForInternalUrl(page, 'yoroxy://settings');
}

/**
 * Seeds a saved session (the given tabs, first active) into
 * the shell document's storage before it loads, for a
 * withShellTest beforeShell: session restore then opens it
 * as a returning user's would stand. Seeding applies only
 * when no session stands yet, as the settings seed does
 * (settings.mjs): the init script re-runs on every container
 * document, so an unguarded seed would roll the session back
 * to the seeded tabs on a container reload, over whatever
 * the shell had saved since.
 */
export async function seedSavedSession(context, tabs) {
  await context.addInitScript((session) => {
    if (window === window.top &&
        window.location.pathname === '/container.html' &&
        localStorage.getItem('yoroxy:session') === null) {
      localStorage.setItem('yoroxy:session', session);
    }
  }, JSON.stringify({ tabs, activeIndex: 0, at: Date.now() }));
}

/** Reads and parses the persisted settings object (or null if absent/invalid). */
export async function readStoredSettings(page) {
  return page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('yoroxy:settings'));
    } catch (err) {
      return null;
    }
  });
}


/**
 * withShellTest(opts, fn) - the one setup/teardown every spec shares.
 *
 * Launches a fresh browser + context, seeds settings, opens the shell, runs
 * `fn(page, env)` and ALWAYS closes the browser afterwards (even when `fn`
 * throws), so a spec can never leak a browser by forgetting a `finally`.
 *
 * opts (all optional):
 *   settingsOverrides  object | ({ appBase, fixtureBase }) => object
 *                               merged into the seeded settings (withSettings)
 *   seed               boolean  default true; false = start from a genuinely empty profile
 *   disableStorage     boolean  simulate unavailable localStorage instead of seeding
 *   contextOptions     object   passed to browser.newContext (viewport, colorScheme, ...);
 *                               a key the suite does not use is refused there (browser.mjs)
 *   blockExternalNetwork boolean  no host but loopback is reachable (see browser.mjs)
 *   injected           boolean  open the shell through the launcher (the
 *                               production shape) instead of /container.html
 *                               directly; implies blockExternalNetwork, since
 *                               the launcher sends its own page to the cloak
 *                               URL. Use it for anything that depends on the
 *                               shell document's URL or origin (internal
 *                               pages, handle postMessage, history): the
 *                               direct document differs there. The default
 *                               stays the direct document, which needs no
 *                               popup or cloak navigation and is the shape
 *                               the remaining specs are written against.
 *   launcherPath       string   launcher path for injected mode ('/' default)
 *   browserArgs        string[] extra Chromium launch arguments
 *   beforeShell        async (context, env) => void   e.g. add init scripts/routes
 *   loadPath           string   load fixtureBase + loadPath in the first tab
 *                               (see loadFixturePath)
 *   extraTabs          number   click "new tab" this many times afterwards
 *   setup              async (page, env) => void      extra arrangement (more tabs, ...)
 *   allowPageErrors    boolean | string[]  a pageerror (an uncaught
 *                               exception in any frame of any page in
 *                               the context - the shell, its opener, and
 *                               any real page the test opens)
 *                               fails the test by default, even when the
 *                               test body itself passes: it is a defect
 *                               the assertions did not happen to observe.
 *                               A test that provokes one on purpose lists
 *                               the expected message substrings here (or
 *                               passes true to allow any); pageerrors
 *                               matching none of them still fail. Console
 *                               errors/warnings are collected in env.logs
 *                               and the failure artifacts but do not fail
 *                               a test - proxied pages log them
 *                               legitimately - except the shell bundle's
 *                               "[yoroxy] <source> failed to load" console
 *                               error, which fails as a pageerror does
 *                               (see guardPageErrors).
 *                               The gate is judged once, immediately
 *                               after `fn` resolves (see
 *                               guardPageErrors): a pageerror thrown
 *                               only after that, or one behind a `fn`
 *                               (or setup) that itself throws, is not
 *                               judged - the thrown error is the
 *                               failure reported.
 *
 * env = { browser, context, appBase, fixtureBase, logs }
 * Returns whatever `fn` returns.
 */
export async function withShellTest(opts, fn) {
  const {
    settingsOverrides,
    seed = true,
    disableStorage = false,
    contextOptions,
    beforeShell,
    loadPath,
    extraTabs = 0,
    setup,
    blockExternalNetwork = false,
    injected = false,
    launcherPath = '/',
    browserArgs,
    allowPageErrors = false,
    ...unknownOptions
  } = opts || {};
  // An option this function does not read is a typo (or a renamed
  // option the caller still passes), not a no-op: silently ignoring
  // it would run the test in a shape the caller did not ask for.
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown withShellTest option(s): ${unknown.join(', ')}`);
  }
  // Options that contradict each other, or whose type this
  // function would silently misread, are refused before any
  // server or browser starts, for the same reason: settings
  // overrides with seeding off (or storage disabled) would be
  // dropped without a word, a launcher path without injected
  // mode would never be visited, an explicit
  // blockExternalNetwork: false with injected mode would be
  // overridden by the cloak navigation's needs, and a
  // fractional or negative extraTabs would open a number of
  // tabs nobody asked for. A truthy non-boolean is a caller bug
  // of the same kind, not a spelling of true.
  const given = (name) => Object.hasOwn(opts || {}, name);
  for (const [name, value] of [
    ['seed', seed], ['disableStorage', disableStorage],
    ['blockExternalNetwork', blockExternalNetwork], ['injected', injected],
  ]) {
    if (typeof value !== 'boolean') {
      throw new Error(`withShellTest ${name} must be a boolean, got ${JSON.stringify(value)}`);
    }
  }
  if (settingsOverrides !== undefined
    && typeof settingsOverrides !== 'function'
    && (typeof settingsOverrides !== 'object' || settingsOverrides === null
      || Array.isArray(settingsOverrides))) {
    throw new Error('withShellTest settingsOverrides must be an object or a function returning one');
  }
  if (settingsOverrides !== undefined && (!seed || disableStorage)) {
    throw new Error('withShellTest settingsOverrides needs seeding: it cannot combine with seed: false or disableStorage: true');
  }
  if (disableStorage && given('seed') && seed) {
    throw new Error('withShellTest disableStorage: true cannot combine with seed: true');
  }
  if (given('launcherPath') && !injected) {
    throw new Error('withShellTest launcherPath needs injected: true');
  }
  if (injected && given('blockExternalNetwork') && !blockExternalNetwork) {
    throw new Error('withShellTest injected: true implies blockExternalNetwork; it cannot combine with blockExternalNetwork: false');
  }
  if (!Number.isInteger(extraTabs) || extraTabs < 0) {
    throw new Error(`withShellTest extraTabs must be a non-negative integer, got ${JSON.stringify(extraTabs)}`);
  }
  for (const [name, value] of [['loadPath', loadPath], ['launcherPath', launcherPath]]) {
    if (value !== undefined && typeof value !== 'string') {
      throw new Error(`withShellTest ${name} must be a string, got ${JSON.stringify(value)}`);
    }
  }
  if (browserArgs !== undefined
    && (!Array.isArray(browserArgs) || browserArgs.some((arg) => typeof arg !== 'string'))) {
    throw new Error('withShellTest browserArgs must be an array of strings');
  }
  for (const [name, value] of [['beforeShell', beforeShell], ['setup', setup], ['fn', fn]]) {
    if (value !== undefined && typeof value !== 'function') {
      throw new Error(`withShellTest ${name} must be a function`);
    }
  }
  if (typeof fn !== 'function') {
    throw new Error('withShellTest fn must be a function');
  }
  if (typeof allowPageErrors !== 'boolean' && !Array.isArray(allowPageErrors)) {
    throw new Error(
      `withShellTest allowPageErrors must be a boolean or a list of substrings, got ${JSON.stringify(allowPageErrors)}`
    );
  }
  assertContextOptions(contextOptions);
  const { appBase, fixtureBase } = await ensureServers();
  return withBrowser(launchBrowser({ blockExternalNetwork: blockExternalNetwork || injected, args: browserArgs }), async (browser) => {
    const context = await browser.newContext(contextOptions);
    if (disableStorage) await withStorageDisabled(context);
    else if (seed) {
      await withSettings(
        context,
        settingsOverrides === undefined ? {}
          : typeof settingsOverrides === 'function'
            ? settingsOverrides({ appBase, fixtureBase })
            : settingsOverrides
      );
    }
    const env = { browser, context, appBase, fixtureBase, logs: [] };
    // Every page in the context, not only the shell page: a real
    // page the test opens (a standalone internal page, a second
    // shell) can throw just as the shell can, and its pageerror
    // must fail the test the same way. Attached before beforeShell
    // so pages it opens are covered too. The shell page's own
    // collection (page.testLogs, for failure artifacts) runs
    // alongside this one.
    const pageErrors = guardPageErrors(context, allowPageErrors);
    env.logs = pageErrors.logs;
    if (beforeShell) await beforeShell(context, env);
    const opened = injected
      ? await openInjectedShell(context, appBase, { path: launcherPath })
      : await openShell(context, appBase, '/container.html');
    const { page } = opened;
    env.opener = opened.opener ?? null;
    if (loadPath !== undefined) {
      await loadFixturePath(page, fixtureBase, loadPath);
    }
    for (let i = 0; i < extraTabs; i++) await page.click('#new-tab-btn');
    if (setup) await setup(page, env);
    const result = await fn(page, env);
    pageErrors.assertNoUnexpectedPageErrors();
    return result;
  });
}
