/*
 * Yoroxy settings persistence: reads and writes the raw settings JSON.
 *
 * Storage: localStorage[C.SETTINGS_KEY]. The "yoroxy:" prefix keeps it apart
 * from the proxy's own per-site storage namespaces.
 *
 * Reading and writing are probed separately: storage that can be read but
 * not written (a full quota, say) still supplies the saved settings, and
 * storage that can be written but not read still persists them. Whatever
 * cannot go through localStorage is kept in memory (shared between
 * same-origin frames through the top window); once a write has landed in
 * memory, reads prefer it over the older stored value. isPersistent()
 * reports whether writes reach localStorage.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var PROBE = '__yoroxy_probe__';

  var ls = null;
  try {
    ls = global.localStorage;
  } catch (err) {
    ls = null;
  }

  var canRead = false;
  var canWrite = false;
  if (ls) {
    try {
      ls.getItem(PROBE);
      canRead = true;
    } catch (err) { /* readable: no */ }
    try {
      ls.setItem(PROBE, '1');
      canWrite = true;
      try { ls.removeItem(PROBE); } catch (err) { /* the probe key is harmless */ }
    } catch (err) { /* writable: no */ }
  }

  var holder = null;
  function memoryHolder() {
    if (holder) return holder;
    try {
      var t = global.top;
      if (t && !t.__yoroxySettingsMemory) t.__yoroxySettingsMemory = { raw: null };
      if (t && t.__yoroxySettingsMemory) {
        holder = t.__yoroxySettingsMemory;
        return holder;
      }
    } catch (err) { /* cross-origin top */ }
    global.__yoroxySettingsMemory = global.__yoroxySettingsMemory || { raw: null };
    holder = global.__yoroxySettingsMemory;
    return holder;
  }

  function readRaw() {
    var memory = memoryHolder().raw;
    /* A value that only reached memory is newer than the stored one. */
    if (memory !== null && !canWrite) return memory;
    if (ls && canRead) {
      try {
        var stored = ls.getItem(C.SETTINGS_KEY);
        if (stored !== null) return stored;
        return memory;
      } catch (err) {
        canRead = false;
      }
    }
    return memory;
  }

  function writeRaw(text) {
    if (ls && canWrite) {
      try {
        ls.setItem(C.SETTINGS_KEY, text);
        if (!canRead) memoryHolder().raw = text;
        return;
      } catch (err) {
        canWrite = false;
      }
    }
    memoryHolder().raw = text;
  }

  Y.settingsPersistence = {
    readRaw: readRaw,
    writeRaw: writeRaw,
    isPersistent: function () { return canWrite; }
  };
})(window);
