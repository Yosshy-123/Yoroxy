/*
 * The theme choice on an internal page and
 * the launcher: html[data-theme] is "system", "light" or "dark", and
 * tokens.css turns that into the palette. The choice lives in the
 * settings; pages that load the settings store read it from there and
 * follow its changes, the others (the launcher and the Error page,
 * whose bundles carry no store) read the stored value directly and
 * follow storage events. An unreadable or absent value is "system".
 * common/config.js loads before this file in every bundle.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var THEMES = C.THEMES;

  function apply(theme) {
    var value = THEMES.indexOf(theme) !== -1 ? theme : 'system';
    if (global.document && global.document.documentElement) {
      global.document.documentElement.setAttribute('data-theme', value);
    }
    return value;
  }

  function storedTheme() {
    if (Y.settings) {
      try { return Y.settings.load().theme; } catch (err) { /* below */ }
    }
    /* The stored value, and the in-memory fallback holder
     * (settings/persistence.js) beside it, read the way
     * persistence.js reads them: a holder of a format version this
     * code does not know is not ours to read, a tombstone
     * (rawDeleted) means the stored value was deleted and must not
     * come back, and an unflushed memory value (one differing
     * from the base it was written over) stands while storage
     * still holds that base - once storage holds something else,
     * another window's value is the newer one. The version number must match persistence.js's
     * MEMORY_VERSION. */
    var stored = null;
    var storedOk = false;
    try {
      var key = C.SETTINGS_KEY;
      stored = global.localStorage.getItem(key);
      storedOk = true;
    } catch (err) { /* storage unavailable */ }
    var text = stored;
    try {
      var holder = global.top && global.top.__yoroxySettingsMemory;
      if (holder && holder.version === 2 &&
          (holder.raw === null || typeof holder.raw === 'string')) {
        if (storedOk && holder.rawBase !== undefined &&
            stored !== holder.rawBase) {
          text = stored; // storage moved: the stored value is newer
        } else if (holder.rawDeleted) {
          text = null; // deleted, and the deletion could not reach storage
        } else if (typeof holder.raw === 'string' &&
            (holder.raw !== holder.rawBase || !storedOk)) {
          /* An unflushed memory value is the newer one whatever
           * the write probe last said: a write that reached
           * storage under another key did not flush this one.
           * When storage cannot be read at all, the memory copy
           * is the last value seen, flushed or not. */
          text = holder.raw;
        }
      }
    } catch (err) { /* cross-origin top */ }
    if (!text || text.length > C.MAX_SETTINGS_LENGTH) return 'system';
    try {
      var parsed = JSON.parse(text);
      return parsed && THEMES.indexOf(parsed.theme) !== -1
        ? parsed.theme : 'system';
    } catch (err) {
      return 'system';
    }
  }

  function refresh() {
    return apply(storedTheme());
  }

  function init() {
    refresh();
    if (Y.settings) {
      Y.settings.onChange(function (settings) { apply(settings.theme); });
    }
    global.addEventListener('storage', function (ev) {
      var key = C.SETTINGS_KEY;
      if (ev.key === null || ev.key === key) refresh();
    });
    /* The shell's re-read notice (settings/store.js): a theme
     * change whose write never reached storage fires no storage
     * event here, and a page without the settings store (the
     * Error page) has no change listener to follow either.
     * Refreshing re-reads the choice as it now stands, so a
     * notice that duplicates a storage event changes nothing. */
    global.addEventListener('message', function (ev) {
      if (!global.parent || global.parent === global ||
          ev.source !== global.parent ||
          ev.origin !== global.location.origin ||
          !ev.data || ev.data.type !== 'yoroxy:settingsReload') return;
      refresh();
    });
  }
  init();
})(window);
