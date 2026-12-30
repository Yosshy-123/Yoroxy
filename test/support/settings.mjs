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
/*
 * The keys an override may name: the settings schema's own
 * (public/assets/js/common/settings/schema.js defaults(), its
 * features list, and the search object's keys). An unknown key
 * would be seeded as a setting the app's sanitize drops
 * without a word, so the test would run in a shape its caller
 * did not ask for - the same silent typo the option bags
 * refuse. A non-object overrides (the return of a
 * settingsOverrides function is judged here, where it lands)
 * or a non-object features/search value is refused the same
 * way: spreading or seeding it would silently seed defaults.
 * Values under known keys are not judged; what the app makes
 * of a value is the app's sanitize, which specs may exercise.
 */
const SETTINGS_KEYS = new Set([
  'tabLayout', 'theme', 'maxTabs', 'features', 'search', 'permissions',
]);
const FEATURE_KEYS = new Set([
  'bookmarks', 'closedTabs', 'sessionRestore', 'downloads',
]);
const SEARCH_KEYS = new Set(['defaultEngineId', 'customEngines']);

// Exported so TST-T8 pins the three sets against the schema
// exactly: a key the schema does not know standing here would
// seed a setting sanitize drops, the silent typo above, and
// a schema key missing here would refuse a real setting.
export const SETTINGS_OVERRIDE_KEYS = {
  settings: [...SETTINGS_KEYS],
  features: [...FEATURE_KEYS],
  search: [...SEARCH_KEYS],
};

function refuseUnknownKeys(value, known, what) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`withSettings ${what} must be an object`);
  }
  const unknown = Object.keys(value).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new Error(`unknown withSettings ${what} key(s): ${unknown.join(', ')}`);
  }
}

export async function withSettings(context, overrides) {
  refuseUnknownKeys(overrides, SETTINGS_KEYS, 'overrides');
  if (overrides.features !== undefined) {
    refuseUnknownKeys(overrides.features, FEATURE_KEYS, 'features');
  }
  if (overrides.search !== undefined) {
    refuseUnknownKeys(overrides.search, SEARCH_KEYS, 'search');
  }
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
