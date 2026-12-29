/*
 * Yoroxy settings schema: default values, the built-in search engines and
 * the validation / sanitising rules. Pure functions only - no storage, no
 * events - so it is safe to use from any other settings module.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;

  var DEFAULT_ENGINE_ID = 'startpage';
  var LAYOUTS = ['horizontal', 'vertical'];
  var THEMES = C.THEMES;
  var CUSTOM_ID_RE = /^custom-[a-z0-9]{8}$/;

  /*
   * Permanent site permissions: one entry per origin, feature and
   * request detail the user chose "Always allow" for:
   *   { origin, feature }          a request with no detail
   *   { origin, feature, detail }  exactly that detail (common/
   *                                permission-detail.js), never a wider
   *                                or narrower form of the feature
   * The feature names are every powerful feature the Scramjet patch
   * intercepts and asks the shell about (container/scramjet-patch.js,
   * validated again in container/bridge-proxy.js). The list itself is
   * defined once in common/config.js (PERMISSION_FEATURES) and read
   * from there; the wording keyed by these names lives in
   * ui/permission-dialog.js (the prompt) and pages/settings.js (the
   * grant labels); every reader, the container included, takes the
   * list from config.js directly.
   * An origin is stored exactly as a URL serialises it (scheme, host and
   * port, nothing else), so a grant can only ever match that one origin.
   * Only an https origin is stored: an http origin is not
   * authenticated, so a grant for it could be exercised by whoever
   * answers for the host, and an "Always allow" for one behaves as
   * allow-once. A stored entry for an http origin is dropped when
   * settings are read.
   *
   * Some features are allowed without a prompt and a stored entry
   * for them would never be consulted, so none is kept: a screen
   * wake lock and speaker selection outright, and persistent
   * storage in its plain form (a file system handle's access,
   * which carries a detail, is prompted on and can be stored).
   * Protected media is prompted on only in its identifying form
   * and its entry is kept for that form. The patch's policy table
   * (container/scramjet-patch.js permissionPolicy) is the other
   * half of this rule.
   */
  var PERMISSION_FEATURES = C.PERMISSION_FEATURES;
  var MAX_PERMISSIONS = 200;
  /* How long an "Always allow" grant stands before the site asks
   * again. A grant entry may carry expiresAt (epoch milliseconds);
   * an expired entry is dropped when settings are read, and an entry
   * with no expiresAt stands until removed. */
  var PERMISSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
  var MAX_PERMISSION_ORIGIN = C.MAX_PERMISSION_ORIGIN;
  /* How many stored permission entries are examined at most. */
  var MAX_SCANNED_PERMISSIONS = 1000;

  function isPermissionFeature(v) {
    return PERMISSION_FEATURES.indexOf(v) !== -1;
  }

  function isPermissionOrigin(v) {
    if (typeof v !== 'string' || v.length > MAX_PERMISSION_ORIGIN) return false;
    try {
      var u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v;
    } catch (err) {
      return false;
    }
  }

  /* Built-in engines live in code (not in storage) so that a corrected
   * template reaches existing users too. Order matters: it is the UI order. */
  var BUILTIN_ENGINES = Object.freeze([
    Object.freeze({ id: 'startpage', name: 'Startpage', template: 'https://www.startpage.com/sp/search?query=%s', builtin: true }),
    Object.freeze({ id: 'ddg', name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s', builtin: true }),
    Object.freeze({ id: 'bing', name: 'Bing', template: 'https://www.bing.com/search?q=%s', builtin: true }),
    Object.freeze({ id: 'google', name: 'Google', template: 'https://www.google.com/search?q=%s', builtin: true }),
    Object.freeze({ id: 'yahoo', name: 'Yahoo', template: 'https://search.yahoo.com/search?p=%s', builtin: true }),
    Object.freeze({ id: 'brave', name: 'Brave', template: 'https://search.brave.com/search?q=%s', builtin: true })
  ]);

  function nameError(name, takenLower) {
    if (!name) return 'Name is required.';
    if (name.length > C.MAX_ENGINE_NAME) return 'Name must be ' + C.MAX_ENGINE_NAME + ' characters or fewer.';
    if (Y.permissionDetail.hasForbiddenChars(name)) return 'Name must not contain control or invisible characters.';
    if (takenLower[name.toLowerCase()]) return 'A search engine with this name already exists.';
    return null;
  }

  function templateError(template) {
    if (Y.permissionDetail.hasForbiddenChars(template)) return 'URL must not contain control or invisible characters.';
    if (!/^https?:\/\//i.test(template)) return 'URL must start with http:// or https://.';
    if (template.indexOf('%s') === -1) return 'URL must contain %s where the search terms go.';
    if (/\s/.test(template) || template.length > C.MAX_ENGINE_TEMPLATE) return 'URL is not valid.';
    /* The terms belong in the path, query or fragment: a %s in the host part
     * (or in the credentials / port before the path) would let whatever is
     * typed choose which site is contacted. */
    var authority = template.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#\\]/)[0];
    if (authority.indexOf('%s') !== -1) return 'The search terms cannot be part of the host name.';
    try {
      var u = new URL(template.split('%s').join('test'));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'URL is not valid.';
    } catch (err) {
      return 'URL is not valid.';
    }
    return null;
  }

  /*
   * A warning for a template that is allowed but worth flagging where it is
   * shown or typed: plain http sends the search terms unencrypted, and
   * credentials in the authority are sent to that site with every search
   * (and sit in the saved settings in plain text). Null when neither
   * applies. Read from the text alone, so it also works while the template
   * is still being typed and does not parse yet.
   */
  function templateWarning(template) {
    var text = String(template == null ? '' : template).trim();
    var warnings = [];
    if (/^http:\/\//i.test(text)) {
      warnings.push('This search URL uses http://, so search terms are not encrypted on their way to the search engine.');
    }
    var authority = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#\\]/)[0];
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && authority.indexOf('@') !== -1) {
      warnings.push('This search URL contains a username or password, which will be sent to that site with every search.');
    }
    return warnings.length ? warnings.join(' ') : null;
  }

  function takenNames(customEngines, exceptId) {
    /* No prototype: "Constructor" and "__proto__" are ordinary engine names. */
    var taken = Object.create(null);
    BUILTIN_ENGINES.forEach(function (e) { taken[e.name.toLowerCase()] = true; });
    customEngines.forEach(function (e) {
      if (e.id !== exceptId) taken[e.name.toLowerCase()] = true;
    });
    return taken;
  }

  /* Opt-in features, each off until the user turns it on in
   * Settings: bookmarks, restoring closed tabs, restoring the
   * previous session's tabs, and the download list. Nothing is
   * stored for a feature that is off, and turning one off deletes
   * what it stored. */
  var FEATURES = ['bookmarks', 'closedTabs', 'sessionRestore', 'downloads'];

  function defaults() {
    return {
      tabLayout: 'horizontal',
      theme: 'system',
      maxTabs: C.DEFAULT_MAX_TABS,
      features: { bookmarks: false, closedTabs: false, sessionRestore: false,
        downloads: false },
      search: { defaultEngineId: DEFAULT_ENGINE_ID, customEngines: [] },
      permissions: []
    };
  }

  /* The settings object's own keys, from defaults(): the list the
   * store's import validation reads. */
  var SETTINGS_KEYS = Object.keys(defaults());

  function engineExists(settings, id) {
    var i;
    for (i = 0; i < BUILTIN_ENGINES.length; i++) if (BUILTIN_ENGINES[i].id === id) return true;
    var list = settings.search.customEngines;
    for (i = 0; i < list.length; i++) if (list[i].id === id) return true;
    return false;
  }

  /* How many stored engine entries are examined at most. */
  var MAX_SCANNED_ENGINES = 200;

  /* Fills gaps and drops invalid values and fields this schema
   * does not know; never throws. */
  function sanitize(raw) {
    var out = defaults();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    if (LAYOUTS.indexOf(raw.tabLayout) !== -1) out.tabLayout = raw.tabLayout;
    if (THEMES.indexOf(raw.theme) !== -1) out.theme = raw.theme;
    if (typeof raw.maxTabs === 'number' && isFinite(raw.maxTabs)) {
      out.maxTabs = Math.max(C.MIN_MAX_TABS,
        Math.min(C.MAX_TABS, Math.floor(raw.maxTabs)));
    }
    if (raw.features && typeof raw.features === 'object' &&
        !Array.isArray(raw.features)) {
      FEATURES.forEach(function (feature) {
        out.features[feature] = raw.features[feature] === true;
      });
    }

    /* Permission entries keep exactly their fields: anything else on an
     * entry is dropped, never carried along. An entry whose detail is
     * not the canonical shape for its feature, or whose detail would
     * pass the stored-detail caps, is dropped whole: keeping it without
     * its detail would turn it into a grant for a different request.
     * Duplicates collapse to one. */
    var grants = Array.isArray(raw.permissions) ? raw.permissions : [];
    var granted = Object.create(null);
    var detailTotal = 0;
    var scannedGrants = Math.min(grants.length, MAX_SCANNED_PERMISSIONS);
    for (var g = 0; g < scannedGrants && out.permissions.length < MAX_PERMISSIONS; g++) {
      var grant = grants[g];
      if (!grant || typeof grant !== 'object' || Array.isArray(grant)) continue;
      if (!isPermissionOrigin(grant.origin) || !isPermissionFeature(grant.feature)) continue;
      if (grant.origin.indexOf('https://') !== 0) continue;
      /* An expired grant is gone, not revived by being read, and it
       * claims neither the duplicate slot nor the detail budget of a
       * later live entry for the same request. A future expiry is
       * kept below, but never past one TTL from now: an expiry
       * stated years out (a clock that was far ahead when the
       * grant was saved, or a value no version here wrote) would
       * otherwise stand as a near-permanent grant, past the 90
       * days an "Always allow" is given for. The clamp is applied
       * on read and on save alike (sanitize is both); until a save
       * persists the clamped value, a later read clamps from that
       * read's now, so the grant can outlast 90 days from its
       * first clamp while no save happens - still bounded by one
       * TTL past the last read, never the stated years. An expiry
       * that is present but not a finite number (a string, null,
       * NaN, Infinity) drops the grant whole: keeping the entry
       * without its expiry would widen it to a permanent grant,
       * which is the disposition restorePermissions already
       * applies. */
      if (grant.expiresAt !== undefined &&
          (typeof grant.expiresAt !== 'number' ||
            !isFinite(grant.expiresAt) ||
            grant.expiresAt <= Date.now())) continue;
      var clampedExpiry = typeof grant.expiresAt === 'number'
        ? Math.min(Math.floor(grant.expiresAt),
            Date.now() + PERMISSION_TTL_MS)
        : undefined;
      var detail = Y.permissionDetail.normalize(
        grant.detail === undefined ? null : grant.detail, [grant.feature]);
      if (detail === undefined) continue;
      if (grant.feature === 'screen-wake-lock' ||
          grant.feature === 'speaker-selection' ||
          (grant.feature === 'persistent-storage' && !detail)) continue;
      var detailJson = detail ? JSON.stringify(detail).length : 0;
      var grantKey = Y.permissionDetail.identityKey(
        grant.origin, grant.feature, detail);
      if (granted[grantKey]) {
        /* A duplicate resolves to the longest-standing grant, not
         * the first one read: no expiry outranks any expiry, and a
         * later expiry outranks an earlier one. The detail is the
         * same by identity, so the budget charged stands. */
        var kept = granted[grantKey];
        var keptRank = kept.expiresAt === undefined
          ? Infinity : kept.expiresAt;
        var thisRank = clampedExpiry === undefined
          ? Infinity : clampedExpiry;
        if (thisRank > keptRank) {
          if (clampedExpiry === undefined) delete kept.expiresAt;
          else kept.expiresAt = clampedExpiry;
        }
        continue;
      }
      if (detailJson > C.MAX_PERMISSION_DETAIL_JSON ||
          detailTotal + detailJson > C.MAX_PERMISSION_DETAIL_TOTAL_JSON) continue;
      detailTotal += detailJson;
      var entry = { origin: grant.origin, feature: grant.feature };
      if (detail) entry.detail = detail;
      if (clampedExpiry !== undefined) entry.expiresAt = clampedExpiry;
      granted[grantKey] = entry;
      out.permissions.push(entry);
    }

    var search = raw.search;
    if (search && typeof search === 'object' && !Array.isArray(search)) {
      var list = Array.isArray(search.customEngines) ? search.customEngines : [];
      var ids = Object.create(null);
      var taken = takenNames([], null);
      var scanned = Math.min(list.length, MAX_SCANNED_ENGINES);
      for (var i = 0; i < scanned && out.search.customEngines.length < C.MAX_CUSTOM_ENGINES; i++) {
        var item = list[i];
        if (!item || typeof item !== 'object') continue;
        var id = typeof item.id === 'string' && CUSTOM_ID_RE.test(item.id) ? item.id : null;
        var name = typeof item.name === 'string' ? item.name.trim() : '';
        var template = typeof item.template === 'string' ? item.template.trim() : '';
        if (!id || ids[id] || nameError(name, taken) || templateError(template)) continue;
        ids[id] = true;
        taken[name.toLowerCase()] = true;
        var engine = { id: id, name: name, template: template };
        out.search.customEngines.push(engine);
      }
      if (typeof search.defaultEngineId === 'string' && engineExists(out, search.defaultEngineId)) {
        out.search.defaultEngineId = search.defaultEngineId;
      }
    }
    return out;
  }

  Y.settingsSchema = {
    BUILTIN_ENGINES: BUILTIN_ENGINES,
    DEFAULT_ENGINE_ID: DEFAULT_ENGINE_ID,
    LAYOUTS: LAYOUTS,
    THEMES: THEMES,
    MAX_PERMISSIONS: MAX_PERMISSIONS,
    MAX_SCANNED_PERMISSIONS: MAX_SCANNED_PERMISSIONS,
    MAX_SCANNED_ENGINES: MAX_SCANNED_ENGINES,
    PERMISSION_TTL_MS: PERMISSION_TTL_MS,
    FEATURES: FEATURES,
    SETTINGS_KEYS: SETTINGS_KEYS,
    isPermissionOrigin: isPermissionOrigin,
    isPermissionFeature: isPermissionFeature,
    defaults: defaults,
    sanitize: sanitize,
    engineExists: engineExists,
    nameError: nameError,
    templateError: templateError,
    templateWarning: templateWarning,
    takenNames: takenNames
  };
})(window);
