/*
 * Yoroxy settings store.
 *
 * The only module allowed to read or write settings. Used by the browser
 * shell, the New Tab page and the Settings page.
 *
 * This file is a thin facade: it composes
 *   schema.js       defaults, built-in engines, validation
 *   persistence.js  localStorage / in-memory fallback
 *   engines.js      search-engine API and custom-engine CRUD
 * and owns the one thing none of them do: change notification.
 *
 * Load order: config.js, shell-client.js, then schema.js, persistence.js,
 * engines.js and store.js of this directory.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var Schema = Y.settingsSchema;
  var Persistence = Y.settingsPersistence;

  function load() {
    var text = Persistence.readRaw();
    /* Stored settings are small; anything far larger is not parsed at all. */
    if (!text || text.length > C.MAX_SETTINGS_LENGTH) return Schema.defaults();
    try {
      return Schema.sanitize(JSON.parse(text));
    } catch (err) {
      return Schema.defaults(); /* corrupted JSON: fall back to defaults */
    }
  }

  /* ---------------------------------------------------------- change events */

  var listeners = [];

  function notifyListeners() {
    listeners.slice().forEach(function (cb) {
      try { cb(load()); } catch (err) { /* keep going */ }
    });
  }

  function notify() {
    notifyListeners();
    /* A page inside the shell: tell the shell directly (needed when storage
     * is unavailable, and faster than waiting for the storage event). */
    if (Y.shellClient) Y.shellClient.settingsChanged();
  }

  function save(settings) {
    var clean = Schema.sanitize(settings);
    var text = JSON.stringify(clean);
    if (text.length >= C.MAX_SETTINGS_LENGTH) {
      /*
       * The schema's budgets keep the saved value below the read limit, so
       * this is only a guard at the boundary: rather than write a value the
       * next load would discard whole, write the known fields alone.
       */
      clean = Schema.sanitize({
        tabLayout: clean.tabLayout,
        search: {
          defaultEngineId: clean.search.defaultEngineId,
          customEngines: clean.search.customEngines.map(function (e) {
            return { id: e.id, name: e.name, template: e.template };
          })
        },
        permissions: clean.permissions
      });
      text = JSON.stringify(clean);
    }
    Persistence.writeRaw(text);
    notify();
    return clean;
  }

  global.addEventListener('storage', function (ev) {
    if (ev.key !== null && ev.key !== C.SETTINGS_KEY) return;
    notifyListeners();
  });

  function onChange(cb) {
    listeners.push(cb);
    return function () {
      var i = listeners.indexOf(cb);
      if (i !== -1) listeners.splice(i, 1);
    };
  }

  /* ------------------------------------------------------------ simple setters */

  function setTabLayout(layout) {
    if (Schema.LAYOUTS.indexOf(layout) === -1) return false;
    var s = load();
    s.tabLayout = layout;
    save(s);
    return true;
  }

  function reset() {
    return save(Schema.defaults());
  }

  /* ------------------------------------------------- permanent permissions */

  function getPermissions() {
    return load().permissions.map(function (g) {
      return { origin: g.origin, feature: g.feature };
    });
  }

  function hasPermission(origin, feature) {
    if (!Schema.isPermissionOrigin(origin) || !Schema.isPermissionFeature(feature)) return false;
    return load().permissions.some(function (g) {
      return g.origin === origin && g.feature === feature;
    });
  }

  /*
   * Remember an "Always allow" for one origin and the features it covered.
   * All or nothing: when the stored grants are at their cap and the new
   * ones do not fit, nothing is written and false is returned, so the
   * caller can treat the answer as allow-once. Invalid input likewise.
   */
  function grantPermissions(origin, features) {
    if (!Schema.isPermissionOrigin(origin) || !Array.isArray(features) || !features.length) {
      return false;
    }
    var wanted = [];
    for (var i = 0; i < features.length; i++) {
      if (!Schema.isPermissionFeature(features[i])) return false;
      if (wanted.indexOf(features[i]) === -1) wanted.push(features[i]);
    }
    var s = load();
    var missing = wanted.filter(function (feature) {
      return !s.permissions.some(function (g) {
        return g.origin === origin && g.feature === feature;
      });
    });
    if (!missing.length) return true;
    if (s.permissions.length + missing.length > Schema.MAX_PERMISSIONS) return false;
    missing.forEach(function (feature) {
      s.permissions.push({ origin: origin, feature: feature });
    });
    save(s);
    return true;
  }

  function revokePermission(origin, feature) {
    var s = load();
    var before = s.permissions.length;
    s.permissions = s.permissions.filter(function (g) {
      return !(g.origin === origin && g.feature === feature);
    });
    if (s.permissions.length === before) return false;
    save(s);
    return true;
  }

  function clearPermissions() {
    var s = load();
    if (!s.permissions.length) return false;
    s.permissions = [];
    save(s);
    return true;
  }

  var engines = Y.settingsEngines.create({ load: load, save: save });

  Y.settings = {
    load: load,
    isPersistent: Persistence.isPersistent,
    templateWarning: Schema.templateWarning,
    getEngines: engines.getEngines,
    getDefaultEngine: engines.getDefaultEngine,
    buildSearchUrl: engines.buildSearchUrl,
    addEngine: engines.addEngine,
    updateEngine: engines.updateEngine,
    deleteEngine: engines.deleteEngine,
    setDefaultEngine: engines.setDefaultEngine,
    setTabLayout: setTabLayout,
    reset: reset,
    getPermissions: getPermissions,
    hasPermission: hasPermission,
    grantPermissions: grantPermissions,
    revokePermission: revokePermission,
    clearPermissions: clearPermissions,
    onChange: onChange
  };
})(window);
