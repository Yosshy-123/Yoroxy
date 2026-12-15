/*
 * The theme choice on an internal page (New Tab, Settings, Error) and
 * the launcher: html[data-theme] is "system", "light" or "dark", and
 * tokens.css turns that into the palette. The choice lives in the
 * settings; pages that load the settings store read it from there and
 * follow its changes, the others read the stored value directly and
 * follow storage events. An unreadable or absent value is "system".
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var THEMES = ['system', 'light', 'dark'];

  function apply(theme) {
    var value = THEMES.indexOf(theme) !== -1 ? theme : 'system';
    if (global.document && global.document.documentElement) {
      global.document.documentElement.setAttribute('data-theme', value);
    }
    return value;
  }

  function storedTheme() {
    if (Y.settings && Y.settings.load) {
      try { return Y.settings.load().theme; } catch (err) { /* below */ }
    }
    var text = null;
    /* The in-memory fallback holder (settings/persistence.js): while
     * storage is unavailable the newest settings live there, shared
     * with the shell window. */
    try {
      var holder = global.top && global.top.__yoroxySettingsMemory;
      if (holder && typeof holder.raw === 'string') text = holder.raw;
    } catch (err) { /* cross-origin top */ }
    if (text === null) {
      try {
        var key = (Y.config && Y.config.SETTINGS_KEY) || 'yoroxy:settings';
        text = global.localStorage.getItem(key);
      } catch (err) { /* storage unavailable */ }
    }
    if (!text || text.length > 256 * 1024) return 'system';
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
    if (Y.settings && Y.settings.onChange) {
      Y.settings.onChange(function (settings) { apply(settings.theme); });
    }
    global.addEventListener('storage', function (ev) {
      var key = (Y.config && Y.config.SETTINGS_KEY) || 'yoroxy:settings';
      if (ev.key === null || ev.key === key) refresh();
    });
  }
  init();

  Y.theme = { apply: apply, refresh: refresh };
})(window);
