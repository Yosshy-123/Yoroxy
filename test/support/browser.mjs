/*
 * Browser launch helpers for the E2E suite.
 *
 * `playwright` is a declared devDependency (package.json); browser binaries
 * are installed separately with `npx --no-install playwright install chromium firefox`.
 * Nothing here downloads anything.
 *
 * Two flavours, because the app ships a strict, hash-based CSP on its own
 * pages and the two kinds of test need opposite things:
 *
 *   launchBrowser()            functional tests. Contexts bypass CSP, because
 *                              page.waitForFunction("...") evaluates a string
 *                              inside the page and a strict CSP forbids that.
 *                              Subresource Integrity is NOT affected by the
 *                              bypass, so SRI is still verified.
 *   launchBrowserStrictCsp()   tests of the CSP itself. Use
 *                              page.evaluate() and waitForSelector() only.
 *
 * Browser engine: Chromium by default; set YOROXY_TEST_BROWSER=firefox to run
 * the suite on Firefox.
 */
import { chromium, firefox } from 'playwright';

const ENGINES = { chromium, firefox };

function engine() {
  const name = process.env.YOROXY_TEST_BROWSER || 'chromium';
  // hasOwn, not a plain lookup: ENGINES['constructor'] is inherited
  // from Object.prototype and truthy, so a plain lookup would accept
  // YOROXY_TEST_BROWSER=constructor and fail later on a missing
  // launch method instead of naming the bad value here.
  if (!Object.hasOwn(ENGINES, name)) {
    throw new Error(`YOROXY_TEST_BROWSER must be "chromium" or "firefox", got "${name}"`);
  }
  return { name, type: ENGINES[name] };
}

/*
 * Options:
 *   args                  string[] extra Chromium launch arguments (e.g.
 *                                  fake media devices for permission tests)
 *   blockExternalNetwork  boolean  make every host except localhost/127.0.0.1
 *                                  unreachable, IP-literal hosts included
 *                                  (127.0.0.2 and its other spellings are
 *                                  refused the same way, not resolved
 *                                  around the rule), so a test that lets
 *                                  the app navigate to an external site
 *                                  (the launcher's cloak redirect) never
 *                                  touches the real network. Observe such
 *                                  a navigation with page.on('request').
 */
function launchOptions({ blockExternalNetwork = false, args: extraArgs = [], ...unknownOptions } = {}) {
  // An option not read here is a typo, not a no-op (see withShellTest).
  const unknown = Object.keys(unknownOptions);
  if (unknown.length > 0) {
    throw new Error(`unknown launch option(s): ${unknown.join(', ')}`);
  }
  const { name } = engine();
  if (name === 'chromium') {
    const args = ['--no-sandbox', ...extraArgs];
    if (blockExternalNetwork) {
      args.push('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1');
    }
    return { headless: true, args, timeout: 60000 };
  }
  // args are Chromium launch arguments; on Firefox they would be
  // silently dropped, running the test without the shape the
  // caller asked for (a fake-device flag, say), so a non-empty
  // list is refused here instead of ignored.
  if (extraArgs.length > 0) {
    throw new Error(`launch args are Chromium-only and cannot be used with Firefox: ${extraArgs.join(', ')}`);
  }
  const options = {
    headless: true,
    timeout: 60000,
    /* Fake media devices, so getUserMedia can succeed in tests the way
     * Chromium's fake-device flags let it. The app's own permission
     * prompt is what the tests exercise; the browser-level prompt is
     * disabled so it cannot interfere. Persistent storage is denied
     * at the browser level (2) for the same reason: Firefox would
     * otherwise hold navigator.storage.persist() on a browser prompt
     * no test can answer, hanging the call instead of resolving it. */
    firefoxUserPrefs: {
      'media.navigator.streams.fake': true,
      'media.navigator.permission.disabled': true,
      'permissions.default.persistent-storage': 2,
    },
  };
  if (blockExternalNetwork) {
    // Firefox has no host-resolver switch: send everything but loopback to a
    // proxy that is not listening.
    options.firefoxUserPrefs = {
      ...options.firefoxUserPrefs,
      'network.proxy.type': 1,
      'network.proxy.http': '127.0.0.1',
      'network.proxy.http_port': 9,
      'network.proxy.ssl': '127.0.0.1',
      'network.proxy.ssl_port': 9,
      'network.proxy.no_proxies_on': 'localhost,127.0.0.1',
    };
  }
  return options;
}

/*
 * The context options the suite actually passes, through
 * withShellTest's contextOptions or a direct newContext call
 * alike. Playwright silently ignores a key it does not know, so
 * a typo (viewprot) would run the test at the default viewport
 * instead of the one asked for, and a non-object options value
 * spreads to nothing the same way; both are refused here, the
 * one place every context is created through. A new option a
 * spec needs is added to this list with its first use.
 * bypassCSP and timezoneId are not caller options: the launch
 * helpers below stand them in the defaults, and a caller naming
 * either would undo the strict helper's CSP enforcement or
 * unpin the time zone (below) without a word.
 */
const CONTEXT_OPTION_KEYS = new Set([
  'acceptDownloads', 'colorScheme', 'deviceScaleFactor',
  'forcedColors', 'geolocation', 'hasTouch', 'isMobile', 'locale',
  'permissions', 'reducedMotion', 'viewport',
]);

/*
 * Locale and time zone stand pinned in every context, not
 * inherited from the host: pages render dates through
 * toLocaleString and its kin, so a developer machine in
 * another locale or zone would render - and screenshot -
 * different text than CI for the same state. en-US / UTC is
 * what the CI runner and a default Chromium already report,
 * so the visual baselines stand as captured. A spec that
 * judges another locale names it in its contextOptions,
 * which win over these defaults.
 */
const CONTEXT_LOCALE_DEFAULTS = { locale: 'en-US', timezoneId: 'UTC' };

/**
 * Refuses context options outside the list above. Exported so
 * withShellTest can judge its contextOptions before any server
 * or browser starts; the newContext wrapper below judges a
 * direct call the same way.
 */
export function assertContextOptions(options) {
  if (options !== undefined &&
      (typeof options !== 'object' || options === null ||
        Array.isArray(options))) {
    throw new Error(
      `browser.newContext options must be an object, got ${JSON.stringify(options)}`);
  }
  const unknown = Object.keys(options ?? {})
    .filter((key) => !CONTEXT_OPTION_KEYS.has(key));
  if (unknown.length > 0) {
    throw new Error(`unknown browser.newContext option(s): ${unknown.join(', ')}`);
  }
}

/** Makes `browser.newContext()` default to `defaults` (explicit options still win). */
function withContextDefaults(browser, defaults) {
  const original = browser.newContext.bind(browser);
  const { name } = engine();
  browser.newContext = (options) => {
    assertContextOptions(options);
    const merged = { ...defaults, ...options };
    /* Playwright's Firefox accepts only the geolocation permission name;
     * other names (camera, microphone) make newContext throw. The tests
     * that ask for them exercise the app's own prompt, which does not
     * depend on the browser-level grant. */
    if (name === 'firefox' && Array.isArray(merged.permissions)) {
      merged.permissions = merged.permissions.filter((p) => p === 'geolocation');
    }
    return original(merged);
  };
  return browser;
}

/** Fresh headless browser; contexts bypass CSP. The caller closes it. */
export async function launchBrowser(options) {
  const browser = await engine().type.launch(launchOptions(options));
  return withContextDefaults(browser, { bypassCSP: true, ...CONTEXT_LOCALE_DEFAULTS });
}

/** Fresh headless browser whose contexts enforce the pages' CSP. The caller closes it. */
export async function launchBrowserStrictCsp(options) {
  const browser = await engine().type.launch(launchOptions(options));
  return withContextDefaults(browser, { bypassCSP: false, ...CONTEXT_LOCALE_DEFAULTS });
}

/** The engine name this run uses: 'chromium' or 'firefox'. */
export function browserEngineName() {
  return engine().name;
}


/**
 * Closes a browser without masking the failure that came
 * first. A close() that throws in a finally block replaces
 * whatever the test body threw, so the reported failure is
 * the teardown's and the real one is lost; here the body's
 * error (passed as primaryError) wins and the close error is
 * dropped, while a close error with no failure before it is
 * itself the failure and is thrown. withBrowser is the one
 * capture-and-close shape; a caller closing by hand passes
 * the body's error the same way.
 */
export async function closeBrowser(browser, primaryError = null) {
  try {
    await browser.close();
  } catch (err) {
    if (!primaryError) throw err;
  }
}

/**
 * Runs fn with the browser a launch promise resolves to and
 * closes it after, the body's failure winning over a close
 * failure (closeBrowser). A launch that rejects propagates
 * with nothing to close.
 */
export async function withBrowser(launch, fn) {
  const browser = await launch;
  let primaryError = null;
  try {
    return await fn(browser);
  } catch (err) {
    primaryError = err ?? new Error('the test body threw a falsy value');
    throw err;
  } finally {
    await closeBrowser(browser, primaryError);
  }
}
