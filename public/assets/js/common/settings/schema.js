/*
 * Yoroxy settings schema: default values, the built-in search engines and
 * the validation / sanitising rules. Pure functions only - no storage, no
 * events - so it is safe to use from any other settings module.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  function displayOrigin(origin) {
    return Y.originDisplay.displayOrigin(origin);
  }

  var DEFAULT_ENGINE_ID = 'startpage';
  var LAYOUTS = ['horizontal', 'vertical'];
  var THEMES = ['system', 'light', 'dark'];
  var CUSTOM_ID_RE = /^custom-[a-z0-9]{8}$/;

  /*
   * Permanent site permissions: one entry per origin, feature and
   * request detail the user chose "Always allow" for:
   *   { origin, feature }          a request with no detail
   *   { origin, feature, detail }  exactly that detail (config.js
   *                                Y.permissionDetail), never a wider
   *                                or narrower form of the feature
   * The feature names are every powerful feature the Scramjet patch
   * intercepts and asks the shell about (container/scramjet-patch.js,
   * validated again in container/bridge-proxy.js). The list itself is
   * defined once in common/config.js (PERMISSION_FEATURES) and read
   * from there; the wording keyed by these names lives in
   * ui/permission-dialog.js (the prompt) and pages/settings.js (the
   * grant labels), and the container reads the list through this
   * module.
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
  /* The longest feature name, for the known-fields reserve below. */
  var MAX_PERMISSION_FEATURE_LENGTH = PERMISSION_FEATURES.reduce(
    function (max, feature) { return Math.max(max, feature.length); }, 0);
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

  /*
   * Control characters, bidi overrides / isolates, zero-width characters and
   * unpaired surrogates have no place in an engine name or a search URL: they
   * are invisible or reorder what is shown, and in JSON an unpaired
   * surrogate or a control character escapes to six characters, which the
   * unknown-field budget below does not allow for in the known fields.
   */
  function hasForbiddenChars(text) {
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
          (code >= 0x200b && code <= 0x200f) ||
          (code >= 0x202a && code <= 0x202e) ||
          code === 0x2060 || (code >= 0x2066 && code <= 0x2069) ||
          code === 0xfeff) return true;
      if (code >= 0xd800 && code <= 0xdbff) {
        var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) return true;
        i++; // a paired surrogate: both halves are ordinary text
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  }

  function nameError(name, takenLower) {
    if (!name) return 'Name is required.';
    if (name.length > C.MAX_ENGINE_NAME) return 'Name must be ' + C.MAX_ENGINE_NAME + ' characters or fewer.';
    if (hasForbiddenChars(name)) return 'Name must not contain control or invisible characters.';
    if (takenLower[name.toLowerCase()]) return 'A search engine with this name already exists.';
    return null;
  }

  function templateError(template) {
    if (hasForbiddenChars(template)) return 'URL must not contain control or invisible characters.';
    if (!/^https?:\/\//i.test(template)) return 'URL must start with http:// or https://.';
    if (template.indexOf('%s') === -1) return 'URL must contain %s where the search terms go.';
    if (/\s/.test(template) || template.length > C.MAX_ENGINE_TEMPLATE) return 'URL is not valid.';
    /* The terms belong in the path, query or fragment: a %s in the host part
     * (or in the credentials / port before the path) would let whatever is
     * typed choose which site is contacted. */
    var authority = template.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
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
    var authority = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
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

  function engineExists(settings, id) {
    var i;
    for (i = 0; i < BUILTIN_ENGINES.length; i++) if (BUILTIN_ENGINES[i].id === id) return true;
    var list = settings.search.customEngines;
    for (i = 0; i < list.length; i++) if (list[i].id === id) return true;
    return false;
  }

  /*
   * Fields this schema does not know are kept as they are, so saving never
   * discards data written by another version. The copy is bounded (depth,
   * breadth, string length, total nodes, and a total character budget) and
   * prototype-mutating keys are dropped, so a crafted settings value cannot
   * bloat storage or pollute Object.prototype through a later merge.
   *
   * The character budget is what the kept fields may add to the saved JSON,
   * counted as JSON text (quotes and escapes included). Together with the
   * reserve for the known fields, the saved value always stays below
   * MAX_SETTINGS_LENGTH, the limit past which stored settings are not read
   * back at all. Without it, kept fields could grow the saved value past
   * that limit and the next load would discard everything, known fields
   * included.
   *
   * The reserve is the known fields' worst case, derived from the caps: at
   * most MAX_CUSTOM_ENGINES engines, each with 44 structural characters
   * (braces, keys, the fixed-length id) plus its name and template as JSON,
   * and at most MAX_PERMISSIONS permission entries, each with 64 structural
   * characters (keys, punctuation and an expiresAt number) plus its
   * origin and feature, and the entries' details
   * together at most MAX_PERMISSION_DETAIL_TOTAL_JSON characters. A name or template character
   * costs at most two JSON characters (a quote or backslash escapes;
   * control characters and unpaired surrogates, which would escape to six,
   * are rejected by nameError / templateError), so each such string costs
   * at most twice its cap plus its two quotes. A canonical origin and a
   * feature name contain no character JSON escapes, so they cost their
   * length plus two quotes. The remaining 1024 covers the structure around
   * the known fields.
   */
  var UNKNOWN_NODE_BUDGET = 500;
  var KNOWN_FIELDS_RESERVE = 1024 + C.MAX_CUSTOM_ENGINES *
      (44 + 2 * (C.MAX_ENGINE_NAME + 1) + 2 * (C.MAX_ENGINE_TEMPLATE + 1)) +
    MAX_PERMISSIONS * (64 + (MAX_PERMISSION_ORIGIN + 2) +
      (MAX_PERMISSION_FEATURE_LENGTH + 2)) +
    /* The stored details together, capped in sanitize below; the
     * per-entry key and punctuation are inside the 64 above. */
    C.MAX_PERMISSION_DETAIL_TOTAL_JSON;
  var UNKNOWN_CHAR_BUDGET = Math.max(0, C.MAX_SETTINGS_LENGTH - KNOWN_FIELDS_RESERVE);

  function newUnknownBudget() {
    return { nodes: UNKNOWN_NODE_BUDGET, chars: UNKNOWN_CHAR_BUDGET };
  }

  /* Charges `cost` JSON characters; false when the budget cannot pay. */
  function spend(budget, cost) {
    if (cost > budget.chars) return false;
    budget.chars -= cost;
    return true;
  }

  function copyUnknown(value, depth, budget) {
    if (budget.nodes-- <= 0) return undefined;
    /* Two characters per node cover its punctuation (brackets, commas). */
    if (!spend(budget, 2)) return undefined;
    if (value === null || typeof value === 'boolean') {
      return spend(budget, String(value).length) ? value : undefined;
    }
    if (typeof value === 'number') {
      /* Non-finite numbers serialise as null; count the longer spelling. */
      return spend(budget, Math.max(String(value).length, 4)) ? value : undefined;
    }
    if (typeof value === 'string') {
      if (value.length > 4096) return undefined;
      return spend(budget, JSON.stringify(value).length) ? value : undefined;
    }
    if (depth <= 0 || typeof value !== 'object') return undefined;
    var i;
    if (Array.isArray(value)) {
      if (value.length > 100) return undefined;
      var arr = [];
      for (i = 0; i < value.length; i++) {
        var item = copyUnknown(value[i], depth - 1, budget);
        if (item === undefined && value[i] !== undefined) return undefined;
        arr.push(item);
      }
      return arr;
    }
    var keys = Object.keys(value);
    if (keys.length > 50) return undefined;
    var obj = {};
    for (i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (!spend(budget, JSON.stringify(key).length + 1)) continue; // key + colon
      var copied = copyUnknown(value[key], depth - 1, budget);
      if (copied !== undefined) obj[key] = copied;
    }
    return obj;
  }

  function keepUnknown(from, into, known, budget) {
    Object.keys(from).forEach(function (key) {
      if (known.indexOf(key) !== -1) return;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
      if (!spend(budget, JSON.stringify(key).length + 1)) return; // key + colon
      var copied = copyUnknown(from[key], 5, budget);
      if (copied !== undefined) into[key] = copied;
    });
  }

  /* How many stored engine entries are examined at most. */
  var MAX_SCANNED_ENGINES = 200;

  /* Fills gaps and drops invalid values; never throws. */
  function sanitize(raw) {
    var out = defaults();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    var budget = newUnknownBudget();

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
      keepUnknown(raw.features, out.features, FEATURES, budget);
    }
    keepUnknown(raw, out,
      ['tabLayout', 'theme', 'maxTabs', 'features', 'search', 'permissions'], budget);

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
      var detail = Y.permissionDetail.normalize(
        grant.detail === undefined ? null : grant.detail, [grant.feature]);
      if (detail === undefined) continue;
      if (grant.feature === 'screen-wake-lock' ||
          grant.feature === 'speaker-selection' ||
          (grant.feature === 'persistent-storage' && !detail)) continue;
      var detailJson = detail ? JSON.stringify(detail).length : 0;
      if (detailJson > C.MAX_PERMISSION_DETAIL_JSON ||
          detailTotal + detailJson > C.MAX_PERMISSION_DETAIL_TOTAL_JSON) continue;
      var grantKey = grant.origin + '\n' + grant.feature + '\n' +
        Y.permissionDetail.key(detail);
      if (granted[grantKey]) continue;
      granted[grantKey] = true;
      detailTotal += detailJson;
      var entry = { origin: grant.origin, feature: grant.feature };
      if (detail) entry.detail = detail;
      if (typeof grant.expiresAt === 'number' && isFinite(grant.expiresAt)) {
        /* An expired grant is gone, not revived by being read; a
         * far-future value is not one this code wrote and is dropped
         * with the entry's expiry, leaving the grant standing until
         * removed rather than silently extending it. */
        if (grant.expiresAt <= Date.now()) continue;
        if (grant.expiresAt <= Date.now() + 10 * 365 * 24 * 60 * 60 * 1000) {
          entry.expiresAt = Math.floor(grant.expiresAt);
        }
      }
      out.permissions.push(entry);
    }

    var search = raw.search;
    if (search && typeof search === 'object' && !Array.isArray(search)) {
      keepUnknown(search, out.search, ['defaultEngineId', 'customEngines'], budget);
      var list = Array.isArray(search.customEngines) ? search.customEngines : [];
      var ids = Object.create(null);
      var taken = takenNames([], null);
      var scanned = Math.min(list.length, MAX_SCANNED_ENGINES);
      for (var i = 0; i < scanned && out.search.customEngines.length < C.MAX_CUSTOM_ENGINES; i++) {
        var item = list[i];
        if (!item || typeof item !== 'object') continue;
        var id = typeof item.id === 'string' && CUSTOM_ID_RE.test(item.id) ? item.id : null;
        var name = typeof item.name === 'string' ? item.name.trim() : '';
        var template = typeof item.template === 'string' ? item.template : '';
        if (!id || ids[id] || nameError(name, taken) || templateError(template)) continue;
        ids[id] = true;
        taken[name.toLowerCase()] = true;
        var engine = { id: id, name: name, template: template };
        keepUnknown(item, engine, ['id', 'name', 'template'], budget);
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
    PERMISSION_FEATURES: PERMISSION_FEATURES,
    MAX_PERMISSIONS: MAX_PERMISSIONS,
    PERMISSION_TTL_MS: PERMISSION_TTL_MS,
    FEATURES: FEATURES,
    displayOrigin: displayOrigin,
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
