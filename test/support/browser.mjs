/*
 * Browser launch helpers for the E2E suite.
 *
 * `playwright` is a declared devDependency (package.json); browser binaries
 * are installed separately with `npx playwright install chromium firefox`.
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
  const found = ENGINES[name];
  if (!found) throw new Error(`YOROXY_TEST_BROWSER must be "chromium" or "firefox", got "${name}"`);
  return { name, type: found };
}

/*
 * Options:
 *   args                  string[] extra Chromium launch arguments (e.g.
 *                                  fake media devices for permission tests)
 *   blockExternalNetwork  boolean  make every host except localhost/127.0.0.1
 *                                  unreachable, so a test that lets the app
 *                                  navigate to an external site (the
 *                                  launcher's cloak redirect) never touches
 *                                  the real network. Observe such a
 *                                  navigation with page.on('request').
 */
function launchOptions({ blockExternalNetwork = false, args: extraArgs = [] } = {}) {
  const { name } = engine();
  if (name === 'chromium') {
    const args = ['--no-sandbox', ...extraArgs];
    if (blockExternalNetwork) {
      args.push('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1');
    }
    return { headless: true, args, timeout: 60000 };
  }
  const options = {
    headless: true,
    timeout: 60000,
    /* Fake media devices, so getUserMedia can succeed in tests the way
     * Chromium's fake-device flags let it. The app's own permission
     * prompt is what the tests exercise; the browser-level prompt is
     * disabled so it cannot interfere. */
    firefoxUserPrefs: {
      'media.navigator.streams.fake': true,
      'media.navigator.permission.disabled': true,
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

/** Makes `browser.newContext()` default to `defaults` (explicit options still win). */
function withContextDefaults(browser, defaults) {
  const original = browser.newContext.bind(browser);
  const { name } = engine();
  browser.newContext = (options) => {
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
  return withContextDefaults(browser, { bypassCSP: true });
}

/** Fresh headless browser whose contexts enforce the pages' CSP. The caller closes it. */
export async function launchBrowserStrictCsp(options) {
  const browser = await engine().type.launch(launchOptions(options));
  return withContextDefaults(browser, { bypassCSP: false });
}

/** The engine name this run uses: 'chromium' or 'firefox'. */
export function browserEngineName() {
  return engine().name;
}

export { chromium, firefox };
