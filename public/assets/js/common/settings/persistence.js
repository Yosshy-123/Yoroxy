/*
 * Yoroxy settings persistence: reads and writes the raw settings JSON.
 *
 * Storage: localStorage[C.SETTINGS_KEY] for the settings, and the
 * other "yoroxy:" keys readKey / writeKey / removeKey are given (the
 * bookmark, closed-tab and session lists). The prefix keeps them
 * apart from the proxy's own per-site storage namespaces.
 *
 * Reading and writing are probed separately: storage that can be read but
 * not written (a full quota, say) still supplies the saved settings, and
 * storage that can be written but not read still persists them. Whatever
 * cannot go through localStorage is kept in memory (shared between
 * same-origin frames through the top window); once a write has landed in
 * memory, reads prefer it over the older stored value. isPersistent()
 * reports whether writes reach localStorage.
 *
 * The memory holder carries a format version and a write counter, and is
 * held in a non-enumerable property so it does not show up when a page
 * enumerates the window. A holder whose version this code does not know
 * is left alone and a private holder is used instead: frames running
 * different versions never read each other's raw value as their own.
 * The storage probe result is cached in the holder, so the probe write
 * happens once per top window rather than once per frame; a later read
 * or write failure updates the cached result.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var PROBE = '__yoroxy_probe__';
  /* The memory holder's format: { version, raw, writes, probe }. */
  var MEMORY_VERSION = 1;
  var HOLDER_KEY = '__yoroxySettingsMemory';

  var ls = null;
  try {
    ls = global.localStorage;
  } catch (err) {
    ls = null;
  }

  var holder = null;
  function newHolder() {
    return { version: MEMORY_VERSION, raw: null, writes: 0, probe: null };
  }
  function usableHolder(candidate) {
    return !!candidate && typeof candidate === 'object' &&
      candidate.version === MEMORY_VERSION &&
      (candidate.raw === null || typeof candidate.raw === 'string');
  }
  function attachHolder(target) {
    var existing = null;
    try { existing = target[HOLDER_KEY]; } catch (err) { /* cross-origin */ }
    if (usableHolder(existing)) return existing;
    if (existing) return null; // another version's holder: do not touch it
    var created = newHolder();
    try {
      Object.defineProperty(target, HOLDER_KEY, {
        value: created, writable: true, enumerable: false, configurable: true
      });
    } catch (err) {
      return null;
    }
    return created;
  }
  function memoryHolder() {
    if (holder) return holder;
    try {
      var t = global.top;
      if (t) holder = attachHolder(t);
    } catch (err) { /* cross-origin top */ }
    if (!holder) holder = attachHolder(global);
    if (!holder) holder = newHolder(); // nowhere to share it: this frame only
    return holder;
  }

  var canRead = false;
  var canWrite = false;
  var cachedProbe = memoryHolder().probe;
  if (cachedProbe && typeof cachedProbe.canRead === 'boolean' &&
      typeof cachedProbe.canWrite === 'boolean') {
    canRead = cachedProbe.canRead;
    canWrite = cachedProbe.canWrite;
  } else if (ls) {
    try {
      ls.getItem(PROBE);
      canRead = true;
    } catch (err) { /* readable: no */ }
    try {
      ls.setItem(PROBE, '1');
      canWrite = true;
      try { ls.removeItem(PROBE); } catch (err) { /* the probe key is harmless */ }
    } catch (err) { /* writable: no */ }
    memoryHolder().probe = { canRead: canRead, canWrite: canWrite };
  }

  function noteProbe() {
    memoryHolder().probe = { canRead: canRead, canWrite: canWrite };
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
        noteProbe();
      }
    }
    return memory;
  }

  function writeRaw(text) {
    if (ls && canWrite) {
      try {
        ls.setItem(C.SETTINGS_KEY, text);
        if (!canRead) {
          memoryHolder().raw = text;
          memoryHolder().writes++;
        }
        return;
      } catch (err) {
        canWrite = false;
        noteProbe();
      }
    }
    memoryHolder().raw = text;
    memoryHolder().writes++;
  }

  /* The same storage for the other lists the store keeps, under
   * their own keys. The memory fallback holds them beside the
   * settings value, in the holder's values map. */
  function memoryValues() {
    var memory = memoryHolder();
    if (!memory.values || typeof memory.values !== 'object') memory.values = {};
    return memory.values;
  }

  function readKey(key) {
    var values = memoryValues();
    if (!canWrite && Object.prototype.hasOwnProperty.call(values, key)) {
      return values[key];
    }
    if (ls && canRead) {
      try {
        var stored = ls.getItem(key);
        if (stored !== null) return stored;
        return Object.prototype.hasOwnProperty.call(values, key)
          ? values[key] : null;
      } catch (err) {
        canRead = false;
        noteProbe();
      }
    }
    return Object.prototype.hasOwnProperty.call(values, key)
      ? values[key] : null;
  }

  /* True when the value reached localStorage. */
  function writeKey(key, text) {
    if (ls && canWrite) {
      try {
        ls.setItem(key, text);
        if (!canRead) memoryValues()[key] = text;
        return true;
      } catch (err) {
        canWrite = false;
        noteProbe();
      }
    }
    memoryValues()[key] = text;
    return false;
  }

  function removeKey(key) {
    delete memoryValues()[key];
    if (ls && canWrite) {
      try { ls.removeItem(key); } catch (err) { /* already gone */ }
    }
  }

  /* Drops the stored settings value itself (the Settings page's way
   * out of an unreadable value): the memory copy and the stored one. */
  function discardRaw() {
    memoryHolder().raw = null;
    if (ls && canWrite) {
      try { ls.removeItem(C.SETTINGS_KEY); } catch (err) { /* already gone */ }
    }
  }

  Y.settingsPersistence = {
    readRaw: readRaw,
    discardRaw: discardRaw,
    writeRaw: writeRaw,
    readKey: readKey,
    writeKey: writeKey,
    removeKey: removeKey,
    isPersistent: function () { return canWrite; },
    /* Where settings live right now, for the Settings page to show:
     * persistent storage, or the in-memory fallback and its version. */
    storageInfo: function () {
      var memory = memoryHolder();
      return {
        persistent: canWrite,
        memoryVersion: memory.version,
        memoryWrites: memory.writes
      };
    }
  };
})(window);
