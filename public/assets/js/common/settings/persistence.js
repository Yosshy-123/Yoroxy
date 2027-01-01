/*
 * Yoroxy settings persistence: reads and writes the raw settings JSON.
 *
 * Storage: localStorage[C.SETTINGS_KEY] for the settings, and the
 * other "yoroxy:" keys readKey / writeKey / removeKey are given (the
 * bookmark, closed-tab and session lists). The prefix keeps them
 * apart from the proxy's own per-site storage namespaces.
 *
 * Reading and writing are probed separately: storage that can be read but
 * not written (a full quota, say) still supplies the saved settings.
 * Storage that cannot be read is not empty storage: a key whose read
 * fails and which no memory value stands for is read-blocked
 * (settingsReadBlocked / keyReadBlocked), and the store treats it as
 * an unreadable value it must not overwrite or delete without the
 * user's confirmed replacement, because a write that lands would
 * destroy a saved value nobody could see. Whatever
 * cannot go through localStorage is kept in memory (shared between
 * same-origin frames of one top window only: another window has its
 * own memory, does not see these values, and loses nothing of its
 * own when this window closes - and this window's unflushed values
 * are lost when it closes). A memory value
 * remembers the stored value it was written over (its base): while
 * storage still holds that base, the memory value is the newer one
 * and reads prefer it; once storage holds something else, another
 * window has written since, and that stored value is newer - reads
 * adopt it instead of letting the stale memory value overwrite it
 * on the next save. A memory value that still differs from its
 * base (or a tombstone over a stored value, or over one
 * whose presence is unknown) is unflushed: reads prefer it whatever
 * the write probe last said, because a successful write to a
 * different key does not flush this one. isPersistent() reports
 * whether storage can be both read and written and nothing is
 * left unflushed in memory: only a setItem outcome moves the
 * write half of that report, never a deletion's - removing a key
 * can succeed where writing one cannot (a full quota). Every
 * write and deletion reports whether it reached localStorage, so
 * a caller never claims a save that only landed in this window's
 * memory. With no localStorage object at all, memory is the
 * only store there is: a write or deletion there reports
 * landed, and isPersistent() is the channel that says nothing
 * is durable - the failure these reports name is a storage
 * that exists but refused the write. When a read finds storage
 * moved past an unflushed
 * memory value - another window wrote while this one's change
 * could not - the stored value is adopted and the discarded
 * memory change is recorded as a divergence (diverged()), so the
 * loss is reported instead of passing silently. The record
 * stands until a write reaches localStorage again: from then
 * this window's changes are being saved, and a warning that
 * they cannot be would no longer be true.
 *
 * The memory holder carries a format version, and is
 * held in a non-enumerable property so it does not show up when a page
 * enumerates the window. A holder whose version this code does not know
 * is left alone and a private holder is used instead: frames running
 * different versions never read each other's raw value as their own.
 * The storage probe result is cached in the holder, so the probe write
 * happens once per top window rather than once per frame; a later read
 * or write failure updates the cached result, and readRaw, readKey and
 * isPersistent re-read the cached result rather than trusting the copy
 * this frame started with. The cached probe is not
 * trusted for writes or deletions, though: storage that refused a
 * write once (a full quota) may accept one later, and a deletion is
 * attempted against localStorage whatever the probe said, because
 * removing a key can succeed where writing one could not. A deletion
 * that still fails leaves a tombstone in memory, so the older stored
 * value it could not remove is never read back as if the deletion
 * had not happened; the next successful write or deletion of that
 * key clears the tombstone. A memory value whose base could not
 * be read when it was written adopts the stored value as its
 * base at the first read that can see storage (that read is
 * attempted even when the cached probe said unreadable, for
 * exactly this recovery): from then on another window's write
 * is recognised as newer instead of the memory value covering
 * it for good. The adopting read itself still prefers the
 * memory value, whose order against the stored one is unknown.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var PROBE = '__yoroxy_probe__';
  /* The memory holder's format: { version, raw, rawBase, probe,
   * values, bases } - rawBase / bases[key] is the stored value a
   * memory value was written over (undefined when it could not be
   * read then, so no comparison is possible). */
  var MEMORY_VERSION = 2;
  var HOLDER_KEY = '__yoroxySettingsMemory';

  var ls = null;
  try {
    ls = global.localStorage;
  } catch (err) {
    ls = null;
  }

  var holder = null;
  function newHolder() {
    return { version: MEMORY_VERSION, raw: null, probe: null };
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

  /* The holder's probe as it stands now: another frame sharing the
   * holder may have noted a failure (or a recovery) since this frame
   * copied the probe at load. */
  function syncProbe() {
    var probe = memoryHolder().probe;
    if (probe && typeof probe.canRead === 'boolean' &&
        typeof probe.canWrite === 'boolean') {
      canRead = probe.canRead;
      canWrite = probe.canWrite;
    }
  }

  /* The stored value for a key: { ok, value } - ok false when
   * storage cannot be read, so no comparison against it is made.
   * `force` attempts the read whatever the cached probe said:
   * storage that refused reads may accept them again, and a
   * memory value with no known base needs that first readable
   * moment to adopt one (readRaw / readKey). */
  function readStored(key, force) {
    if (!ls || (!canRead && !force)) return { ok: false, value: null };
    try {
      var value = ls.getItem(key);
      if (!canRead) { canRead = true; noteProbe(); }
      return { ok: true, value: value };
    } catch (err) {
      canRead = false;
      noteProbe();
      return { ok: false, value: null };
    }
  }

  /* Storage is there but this key cannot be read from it, and no
   * memory value stands for it: what is saved under it, if
   * anything, is unknown, so writing or deleting it would destroy
   * unseen data. The read is attempted here, so a recovery is
   * seen at once. No storage at all is not read-blocked: nothing
   * is saved anywhere to destroy, and memory is the only store. */
  function settingsReadBlocked() {
    var holder = memoryHolder();
    if (holder.raw !== null || holder.rawDeleted) return false;
    if (!ls) return false;
    return !readStored(C.SETTINGS_KEY, true).ok;
  }

  function keyReadBlocked(key) {
    if (!ls) return false;
    if (Object.prototype.hasOwnProperty.call(memoryValues(), key)) {
      return false;
    }
    return !readStored(key, true).ok;
  }

  function noteDivergence() {
    memoryHolder().diverged = true;
  }

  /* A write reached localStorage: this window is saving
   * again, so the divergence record - whose warning says
   * changes cannot be saved - is cleared. A deletion landing
   * proves no such thing (it can succeed under a full quota),
   * so only writeRaw / writeKey clear it. */
  function noteSaved() {
    memoryHolder().diverged = false;
  }

  function readRaw() {
    syncProbe();
    var holder = memoryHolder();
    /* Attempted whatever the cached probe said: a read that
     * failed may succeed again, and only the attempt tells a
     * recovered storage from a still-unreadable one. */
    var stored = readStored(C.SETTINGS_KEY, true);
    if (stored.ok && holder.rawBase === undefined) {
      holder.rawBase = stored.value; // adopt: see the header
    }
    if (stored.ok && holder.rawBase !== undefined &&
        stored.value !== holder.rawBase) {
      /* Storage moved since the memory value (or its deletion)
       * was written over its base: another window's value is the
       * newer one. Adopt it, so a later save builds on it instead
       * of overwriting it with the stale memory value. An
       * unflushed memory value discarded this way is a change
       * this window made that never reached storage: record the
       * divergence so it is reported, not silently lost. */
      if ((holder.raw !== null && holder.raw !== holder.rawBase &&
            holder.raw !== stored.value) ||
          (holder.rawDeleted && holder.rawBase !== null &&
            stored.value !== null)) {
        noteDivergence();
      }
      holder.raw = stored.value;
      holder.rawBase = stored.value;
      holder.rawDeleted = false;
      return stored.value;
    }
    /* A deletion that could not reach localStorage: the stored value
     * is the one that was deleted, not a current one. */
    if (holder.rawDeleted) return null;
    var memory = holder.raw;
    /* An unflushed memory value is newer than the stored base it
     * was written over, whatever the write probe last said: a
     * write that reached storage under another key did not flush
     * this one. A memory copy equal to its base is the stored
     * value itself (or, when storage cannot be read, the last
     * value seen), and a stored value that moved was adopted
     * above, so neither resurrects a deletion. */
    if (memory !== null && memory !== holder.rawBase) return memory;
    if (stored.ok) return stored.value;
    return memory;
  }

  /* True when the value reached localStorage, as writeKey:
   * a text storage already holds (or, with no storage, the
   * memory copy already holds) is not written again, and
   * that standing flush moves neither canWrite nor the
   * divergence record - no setItem was attempted, so it
   * proves nothing about the next write, as writeKey's
   * same short circuit proves nothing. */
  function writeRaw(text) {
    var holder = memoryHolder();
    holder.rawDeleted = false;
    var base = readStored(C.SETTINGS_KEY, true);
    if ((base.ok && base.value === text) ||
        (!ls && holder.raw === text)) {
      holder.raw = text;
      holder.rawBase = text;
      return true;
    }
    if (ls) {
      try {
        ls.setItem(C.SETTINGS_KEY, text);
        canWrite = true;
        noteProbe();
        /* The memory copy follows every successful write, not only
         * the ones storage cannot be read back from: a stale copy
         * left behind would be read again if writes later failed. */
        holder.raw = text;
        holder.rawBase = text;
        noteSaved();
        return true;
      } catch (err) {
        canWrite = false;
        noteProbe();
      }
    }
    holder.raw = text;
    holder.rawBase = base.ok ? base.value : undefined;
    return !ls;
  }

  /* The same storage for the other lists the store keeps, under
   * their own keys. The memory fallback holds them beside the
   * settings value, in the holder's values map. */
  function memoryValues() {
    var memory = memoryHolder();
    if (!memory.values || typeof memory.values !== 'object') memory.values = {};
    return memory.values;
  }

  function memoryBases() {
    var memory = memoryHolder();
    if (!memory.bases || typeof memory.bases !== 'object') memory.bases = {};
    return memory.bases;
  }

  function readKey(key) {
    syncProbe();
    var values = memoryValues();
    var bases = memoryBases();
    var held = Object.prototype.hasOwnProperty.call(values, key);
    var stored = readStored(key, true);
    if (held && stored.ok && bases[key] === undefined) {
      bases[key] = stored.value; // adopt: see the header
    }
    if (held && stored.ok &&
        Object.prototype.hasOwnProperty.call(bases, key) &&
        bases[key] !== undefined && stored.value !== bases[key]) {
      /* Another window wrote (or deleted) since this memory value
       * was written over its base: the stored value is newer. An
       * unflushed memory value (or tombstone) discarded here is
       * recorded as a divergence, as in readRaw. */
      if ((values[key] !== null && values[key] !== bases[key] &&
            values[key] !== stored.value) ||
          (values[key] === null && bases[key] !== null &&
            stored.value !== null)) {
        noteDivergence();
      }
      values[key] = stored.value;
      bases[key] = stored.value;
      if (stored.value === null) {
        delete values[key];
        delete bases[key];
      }
      return stored.value;
    }
    /* A null memory value is a tombstone: a deletion that could not
     * reach localStorage. The stored value under it was deleted and
     * must not come back. */
    if (held && values[key] === null) return null;
    /* As readRaw: an unflushed value (it differs from its base)
     * stands whatever the write probe last said. */
    if (held && values[key] !== bases[key]) return values[key];
    if (stored.ok) return stored.value;
    return held ? values[key] : null;
  }

  /* True when the value reached localStorage. The write is attempted
   * whatever the cached probe said: storage may have recovered.
   * A text storage already holds (or, with no storage, the
   * memory copy already holds) is not written again: the value
   * stands where the write would put it, and the memory copy
   * follows it as a landed write leaves it; no setItem is
   * attempted, so canWrite and the divergence record stand
   * as they were, as writeRaw's short circuit leaves them.
   * A text that stands
   * only in memory over a different stored base is still
   * attempted, so a recovered storage is retried. */
  function writeKey(key, text) {
    var base = readStored(key, true);
    if ((base.ok && base.value === text) ||
        (!ls && memoryValues()[key] === text)) {
      memoryValues()[key] = text;
      memoryBases()[key] = text;
      return true;
    }
    if (ls) {
      try {
        ls.setItem(key, text);
        canWrite = true;
        noteProbe();
        memoryValues()[key] = text;
        memoryBases()[key] = text;
        noteSaved();
        return true;
      } catch (err) {
        canWrite = false;
        noteProbe();
      }
    }
    memoryValues()[key] = text;
    memoryBases()[key] = base.ok ? base.value : undefined;
    return !ls;
  }

  /* True when the deletion reached localStorage. */
  function removeKey(key) {
    var base = readStored(key, true);
    if (ls) {
      try {
        ls.removeItem(key);
        /* No canWrite update: see the header. When the key
         * could not be read before the deletion, a tombstone
         * with a null base stands for the now-known absence,
         * so the key is not read-blocked again at once and
         * recording can build on the confirmed deletion. */
        if (base.ok) {
          delete memoryValues()[key];
          delete memoryBases()[key];
        } else {
          memoryValues()[key] = null;
          memoryBases()[key] = null;
        }
        return true;
      } catch (err) { /* tombstone below; canWrite is setItem's alone */ }
    }
    /* The stored value may still be there: keep a tombstone over it
     * instead of dropping the memory entry and reading it back. */
    memoryValues()[key] = null;
    memoryBases()[key] = base.ok ? base.value : undefined;
    return !ls;
  }

  /* Drops the stored settings value itself (the Settings page's way
   * out of an unreadable value): the memory copy and the stored one. */
  /* True when the deletion reached localStorage. */
  function discardRaw() {
    var holder = memoryHolder();
    var base = readStored(C.SETTINGS_KEY, true);
    holder.raw = null;
    holder.rawDeleted = false;
    if (ls) {
      try {
        ls.removeItem(C.SETTINGS_KEY);
        /* No canWrite update: see the header. As removeKey: a
         * deletion over an unreadable value leaves a tombstone
         * for the known absence. */
        holder.rawBase = null;
        holder.rawDeleted = !base.ok;
        return true;
      } catch (err) { /* tombstone below; canWrite is setItem's alone */ }
    }
    holder.rawDeleted = true;
    holder.rawBase = base.ok ? base.value : undefined;
    return !ls;
  }

  /* Anything held in memory that storage does not hold yet: an
   * unflushed settings value or list value (it differs from the
   * base it was written over), or a tombstone for a deletion
   * that could not reach storage. A tombstone whose base is
   * null stands over a known absence - the deletion landed
   * over a value that could not be read, or storage held
   * nothing to delete - so nothing is left unflushed under
   * it; counting it would report this window unsaved for
   * good. A base that could not be read (undefined) may
   * still hide a stored value, so that tombstone counts.
   * A successful write to one key clears only that key's
   * entry here. */
  function hasUnflushed() {
    var holder = memoryHolder();
    if (holder.rawDeleted && holder.rawBase !== null) return true;
    if (holder.raw !== null && holder.raw !== holder.rawBase) return true;
    var values = holder.values;
    if (values && typeof values === 'object') {
      var bases = holder.bases && typeof holder.bases === 'object'
        ? holder.bases : {};
      for (var key in values) {
        if (Object.prototype.hasOwnProperty.call(values, key) &&
            ((values[key] === null && bases[key] !== null) ||
             (values[key] !== null && values[key] !== bases[key]))) {
          return true;
        }
      }
    }
    return false;
  }

  /* The stored keys under the settings prefix that this version
   * does not know (a future version's saved list, say), or null
   * when storage cannot be enumerated - then their presence is
   * unknown, not none. Reset and import name and delete them;
   * nothing else touches them. */
  function unknownKeys(known) {
    if (!ls) return [];
    var out = [];
    try {
      for (var i = 0; i < ls.length; i++) {
        var key = ls.key(i);
        if (typeof key === 'string' && key.indexOf('yoroxy:') === 0 &&
            known.indexOf(key) === -1) out.push(key);
      }
    } catch (err) {
      return null;
    }
    return out;
  }

  Y.settingsPersistence = {
    readRaw: readRaw,
    discardRaw: discardRaw,
    writeRaw: writeRaw,
    readKey: readKey,
    writeKey: writeKey,
    removeKey: removeKey,
    /* The value storage itself holds for a key, bypassing the
     * memory fallback: { ok, value }, ok false when it cannot
     * be read. The store's transaction rollback judges what
     * actually landed by this, not by the memory view. */
    storedValue: function (key) { return readStored(key, true); },
    /* The stored value the memory value for a key was written
     * over, or undefined when none is held or it could not be
     * read then. */
    memoryBase: function (key) {
      if (key === C.SETTINGS_KEY) return memoryHolder().rawBase;
      return memoryBases()[key];
    },
    settingsReadBlocked: settingsReadBlocked,
    keyReadBlocked: keyReadBlocked,
    unknownKeys: unknownKeys,
    /* Whether a storage object exists at all. With none, every
     * value lives in this window's memory and a multi-key change
     * is consistent within the window; with one, a change whose
     * writes only partly land can roll back on reload, which the
     * store's transactions guard against. */
    storagePresent: function () { return !!ls; },
    diverged: function () { return !!memoryHolder().diverged; },
    isPersistent: function () {
      syncProbe();
      return canRead && canWrite && !hasUnflushed();
    }
  };
})(window);
