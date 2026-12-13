/*
 * Seeds localStorage['yoroxy:settings'] before any app script runs, so
 * settings-dependent tests start from a known state.
 *
 * Uses context.addInitScript(), which re-runs on every new document
 * created in this context afterwards: a second openShell() call, every
 * internal-page/tab iframe navigation, and hidden iframes the app
 * creates itself (the shell's service-worker-registration fallback
 * opens a hidden newtab.html iframe per tab until the SW is confirmed
 * ready). Seeding therefore applies only when localStorage holds no
 * value yet: once the first navigation seeds it, later navigations in
 * any frame leave it alone, so a re-seed cannot fire a same-origin
 * `storage` event that reverts a setting the test or the app's UI has
 * just changed.
 */
export async function withSettings(context, overrides = {}) {
  const value = JSON.stringify({
    tabLayout: 'horizontal',
    search: { defaultEngineId: 'startpage', customEngines: [] },
    ...overrides,
  });
  await context.addInitScript((json) => {
    try {
      if (window.localStorage.getItem('yoroxy:settings') === null) {
        window.localStorage.setItem('yoroxy:settings', json);
      }
    } catch (err) {
      // storage disabled in this context (e.g. the T-18-style test) — fine,
      // the app is expected to fall back to in-memory defaults.
    }
  }, value);
}

/** Forces every localStorage write to throw, simulating a browser/profile that blocks storage. */
export async function withStorageDisabled(context) {
  await context.addInitScript(() => {
    Storage.prototype.setItem = function () {
      throw new DOMException('blocked', 'QuotaExceededError');
    };
  });
}
