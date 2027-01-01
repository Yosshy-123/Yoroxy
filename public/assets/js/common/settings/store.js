/*
 * Yoroxy settings store.
 *
 * The only module allowed to read or write settings. Used by the
 * container and the internal pages.
 *
 * It composes
 *   schema.js       defaults, built-in engines, validation
 *   persistence.js  localStorage / in-memory fallback
 *   engines.js      search-engine API and custom-engine CRUD
 * and owns the rest itself: loading and saving the settings
 * value (the unreadable-value refusal included), permanent
 * permissions, the saved lists (bookmarks, closed tabs,
 * downloads, the saved session) with their recording,
 * removal, restore, snapshot, export and import, multi-write
 * transactions, and change notification.
 *
 * Load order: config.js, permission-detail.js, text.js and
 * stored-address.js, then schema.js, persistence.js, engines.js
 * and store.js of this directory.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var Schema = Y.settingsSchema;
  var Persistence = Y.settingsPersistence;

  /* Stored titles, download file names and sources are cut with
   * common/text.js truncate, so a ZWJ sequence, a flag or a
   * letter with its combining marks is never stored halved. */
  var storableUrl = Y.storedAddress.storableUrl;
  var truncateText = Y.text.truncate;
  var stripControlBidi = Y.text.stripControlBidi;

  /* Why the stored settings could not be read as they stand, or
   * null: 'corrupt' (not JSON, or not an object), 'oversize', or
   * 'unreadable' (storage itself cannot be read and no memory
   * value stands for the settings, so what is saved is unknown -
   * persistence.js settingsReadBlocked). Defaults are used in
   * each case, and the stored value is left untouched: an
   * ordinary save refuses over it (save below), as granting a
   * permission already did, so no setting change silently
   * discards it. Only an operation the user confirmed as
   * replacing it - discarding it, reset, import, or the undo of
   * one of those - writes over it, through replacingUnreadable.
   * The session-restore switch is unknown while it stands, not
   * off: a readable saved list is live data whose count is
   * named and kept (featureCount, snapshotData), never stale
   * data under a shut gate to clear on turn-on, and a list that
   * likewise cannot be read from storage is kept the same way. */
  var loadProblem = null;
  var replaceUnreadableDepth = 0;

  function replacingUnreadable(fn) {
    replaceUnreadableDepth++;
    try {
      return fn();
    } finally {
      replaceUnreadableDepth--;
    }
  }

  function load() {
    var text = Persistence.readRaw();
    if (!text) {
      loadProblem = Persistence.settingsReadBlocked()
        ? 'unreadable' : null;
      return Schema.defaults();
    }
    /* Stored settings are small; anything far larger is not parsed at all. */
    if (text.length > C.MAX_SETTINGS_LENGTH) {
      loadProblem = 'oversize';
      return Schema.defaults();
    }
    try {
      var parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        loadProblem = 'corrupt';
        return Schema.defaults();
      }
      loadProblem = null;
      return Schema.sanitize(parsed);
    } catch (err) {
      loadProblem = 'corrupt';
      return Schema.defaults(); /* corrupted JSON: fall back to defaults */
    }
  }

  function loadError() {
    load();
    return loadProblem;
  }

  /* ---------------------------------------------------------- change events */

  var listeners = [];

  function notifyListeners() {
    listeners.slice().forEach(function (cb) {
      try { cb(load()); } catch (err) { /* keep going */ }
    });
  }

  /* A change made of several writes (a restore, session restore
   * turned off and its session deleted) notifies once, when it is whole:
   * listeners must not render the intermediate state, and the final
   * state must not go unannounced because its last write was a
   * deletion. batched() runs the writes and flushes one notice. */
  var notifyDepth = 0;
  var notifyPending = false;

  function notify() {
    if (notifyDepth > 0) {
      notifyPending = true;
      return;
    }
    notifyListeners();
    /* A page inside the shell: tell the shell directly (needed when storage
     * is unavailable, and faster than waiting for the storage event). */
    if (Y.shellClient) Y.shellClient.settingsChanged();
  }

  function batched(fn) {
    notifyDepth++;
    try {
      return fn();
    } finally {
      notifyDepth--;
      if (notifyDepth === 0 && notifyPending) {
        notifyPending = false;
        notify();
      }
    }
  }

  /* Null when the save refused over an unreadable stored value
   * the caller has not confirmed replacing; otherwise
   * { settings, persisted }: the cleaned settings as applied,
   * and whether the write reached localStorage or only this
   * window's memory (a full quota, unavailable storage). Every
   * mutator reports the refusal and the persistence instead of
   * claiming a save that never landed. */
  function save(settings) {
    if (!replaceUnreadableDepth && loadError()) return null;
    var clean = Schema.sanitize(settings);
    var text = JSON.stringify(clean);
    var persisted = Persistence.writeRaw(text);
    loadProblem = null;
    notify();
    return { settings: clean, persisted: persisted };
  }

  /* Whether a value already standing - a grant, a list entry
   * a restore found in place - stands in localStorage, judged
   * by writing the standing text itself back: storage already
   * holding it answers at once, a memory-only value is
   * retried against a storage that may have recovered, and
   * one that still refuses is reported unsaved instead of
   * the standing state being read as a saved one. The text
   * is the raw standing value, never a re-serialised
   * projection, so nothing standing is rewritten away. */
  function standingSettingsPersisted() {
    var text = Persistence.readRaw();
    return text !== null && Persistence.writeRaw(text);
  }
  function standingListPersisted(feature) {
    var text = Persistence.readKey(LIST_KEYS[feature]);
    return text !== null &&
      Persistence.writeKey(LIST_KEYS[feature], text);
  }

  /* A change made of several writes (reset, import, the session-
   * restore switch and its session) must not half-land: under a full quota
   * a deletion can succeed where a write cannot, and the part
   * that landed would roll the rest back on reload - a reset
   * whose lists are gone but whose settings return, an import
   * reported complete over the old lists. transact snapshots
   * the raw values first; fn performs the writes and returns
   * whether every one reached localStorage, a throw out of fn
   * counting as not landed. When some did not
   * and storage exists, the snapshot is written back over
   * whatever changed, so the state stands as it did before, in
   * memory and in storage alike. With no storage at all the
   * change applies in this window's memory whole, and is
   * reported as applied but not persisted. A value that could
   * not be read before (read-blocked) cannot be written back:
   * if a confirmed replacement of it only partly lands, that
   * part stands and the result says partial. Returns
   * { applied, persisted, partial }. */
  function transact(keys, fn) {
    return batched(function () {
      var snapshot = keys.map(function (key) {
        var isSettings = key === C.SETTINGS_KEY;
        return {
          key: key,
          text: isSettings ? Persistence.readRaw()
            : Persistence.readKey(key),
          blocked: isSettings ? Persistence.settingsReadBlocked()
            : Persistence.keyReadBlocked(key),
          base: Persistence.memoryBase(key)
        };
      });
      /* A throw out of fn - a listener the change announced
       * to, a value that would not serialise - is a change
       * that did not land whole, judged by the same rollback
       * as a refused write rather than escaping with whatever
       * part already landed standing. */
      var landed;
      var threw = false;
      try {
        landed = fn();
      } catch (err) {
        landed = false;
        threw = true;
      }
      if (landed) {
        return { applied: true, persisted: true, partial: false };
      }
      if (!Persistence.storagePresent()) {
        return { applied: true, persisted: false, partial: threw };
      }
      var rolledBack = true;
      snapshot.forEach(function (entry) {
        var isSettings = entry.key === C.SETTINGS_KEY;
        var current = isSettings ? Persistence.readRaw()
          : Persistence.readKey(entry.key);
        var stored = Persistence.storedValue(entry.key);
        function restore() {
          return entry.text === null
            ? (isSettings ? Persistence.discardRaw()
              : Persistence.removeKey(entry.key))
            : (isSettings ? Persistence.writeRaw(entry.text)
              : Persistence.writeKey(entry.key, entry.text));
        }
        if (entry.blocked || !stored.ok) {
          /* The snapshot value is unknown, or storage cannot be
           * read to judge what landed: restore the memory view
           * and report partial rather than claim a rollback. */
          if (current !== entry.text) restore();
          rolledBack = false;
          return;
        }
        if (stored.value === entry.text ||
            (entry.base !== undefined &&
              stored.value === entry.base)) {
          /* Storage still holds the snapshot, or the value the
           * snapshot memory value was already unflushed over:
           * the change never landed there. Restoring the
           * memory view to the snapshot (the write itself may
           * refuse under quota, which is fine - memory is what
           * it sets) completes the rollback. */
          if (current !== entry.text) restore();
          return;
        }
        /* Storage moved: a landed change to write back over,
         * and the rollback counts only if that write lands. */
        if (!restore()) rolledBack = false;
      });
      load();
      notify();
      return {
        applied: !rolledBack,
        persisted: false,
        partial: !rolledBack
      };
    });
  }

  global.addEventListener('storage', function (ev) {
    if (ev.key !== null &&
        knownStorageKeys().indexOf(ev.key) === -1) return;
    notifyListeners();
  });

  /* The shell's re-read notice to its internal pages: a change
   * whose write never reached storage (unavailable, or a full
   * quota) fires no storage event in the other internal tabs,
   * so the shell forwards the change and each page re-reads
   * through the store - the memory holder the write landed in
   * is shared with this frame. Re-reading is idempotent: a page
   * that also got the storage event renders the same state
   * again. Only an internal page takes the notice, and only
   * from its parent window on this origin; the notice itself
   * is never forwarded back to the shell. */
  global.addEventListener('message', function (ev) {
    if (!global.parent || global.parent === global ||
        ev.source !== global.parent ||
        ev.origin !== global.location.origin ||
        !ev.data || ev.data.type !== 'yoroxy:settingsReload' ||
        global.location.pathname.indexOf('/internal/') !== 0) return;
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
    var saved = save(s);
    return !!saved && saved.persisted;
  }

  function setTheme(theme) {
    if (Schema.THEMES.indexOf(theme) === -1) return false;
    var s = load();
    s.theme = theme;
    var saved = save(s);
    return !!saved && saved.persisted;
  }

  /* Turning session restore off deletes the saved session: it is
   * only kept while the switch is on. The settings value is the
   * gate for it: turning it off therefore saves the gate shut
   * before deleting the session, and a restore writes a session
   * before opening the gate (restoreData), so no frame reading
   * through the store sees a half-applied change; the batch
   * keeps this frame's listeners to the final state either way.
   * True only when the switch and its session change both
   * reached localStorage. False when refused over an unreadable
   * settings value, when the change applies in this window's
   * memory only, or when it could not land whole and was rolled
   * back (the switch then stands as it did, which the caller
   * reads back to tell the two apart). The transaction is what
   * keeps a quota-full switch-off from deleting the session in
   * storage while the gate stays on there, to return on reload
   * with its data gone. */
  function setSessionRestore(on) {
    /* The gate's state is unknown, not shut: turning it on would
     * clear a readable session as stale, and turning it off
     * would delete it, either way over an unreadable value the
     * user has not chosen to discard. */
    if (loadError()) return false;
    var result = transact([C.SETTINGS_KEY, LIST_KEYS.sessionRestore],
      function () {
        var s = load();
        var landed = true;
        if (on && !s.features.sessionRestore) {
          /* A session standing under a shut gate is stale by
           * definition - left by a crash between shutting the
           * gate and deleting it, or by a restore that died
           * midway. Clear it before the gate opens, or turning
           * session restore on would resurrect what was deleted.
           * Already on keeps its session. When no stale value
           * stands, a refused deletion has nothing to resurrect
           * and does not block the switch. */
          var stale = Persistence.readKey(LIST_KEYS.sessionRestore);
          var removed = Persistence.removeKey(LIST_KEYS.sessionRestore);
          if (!removed && (stale !== null ||
              Persistence.keyReadBlocked(LIST_KEYS.sessionRestore))) {
            landed = false;
          }
        }
        s.features.sessionRestore = !!on;
        var saved = save(s);
        if (!saved || !saved.persisted) landed = false;
        if (!on) {
          /* The session is deleted only once the shut gate is
           * saved, or when there is no storage for the gate to
           * roll back in: deleting it under a gate that stayed
           * on in storage is the partial landing transact
           * exists to prevent, and skipping the deletion lets
           * the rollback restore the gate over its session. */
          if ((saved && saved.persisted) ||
              !Persistence.storagePresent()) {
            if (!Persistence.removeKey(LIST_KEYS.sessionRestore)) {
              landed = false;
            }
          }
        }
        return landed;
      });
    return result.persisted;
  }

  /* Confirmed in Settings naming what it deletes, the unreadable
   * settings value, the readable lists and any saved values
   * this version does not know included, with an undo snapshot
   * that restores the settings and lists (snapshotData /
   * restoreData; an unknown value cannot be restored). Returns
   * the transaction result: applied and persisted, applied in
   * this window only, rolled back whole, or partial. */
  function reset() {
    var unknown = Persistence.unknownKeys(knownStorageKeys());
    var keys = knownStorageKeys().concat(unknown || []);
    return transact(keys, function () {
      var landed = unknown !== null;
      /* The deletions go first: under a full quota they land
       * where the settings write cannot, and freeing the lists
       * is what lets that write land when the lists themselves
       * filled the quota. When it still cannot - site data
       * holds the quota, which Delete all site data frees -
       * the transaction rolls the deletions back whole where
       * it can, and where it cannot the reset stands partial
       * and is reported so, never as whole. */
      LISTS.forEach(function (feature) {
        if (!Persistence.removeKey(LIST_KEYS[feature])) {
          landed = false;
        }
      });
      (unknown || []).forEach(function (key) {
        if (!Persistence.removeKey(key)) landed = false;
      });
      var saved = replacingUnreadable(function () {
        return save(Schema.defaults());
      });
      if (!saved || !saved.persisted) landed = false;
      notify();
      return landed;
    });
  }

  /* ------------------------------------------------- permanent permissions */

  function getPermissions() {
    return load().permissions.map(function (g) {
      var entry = { origin: g.origin, feature: g.feature };
      /* A copy: the caller must not be able to widen a stored grant
       * by mutating what it was handed. */
      if (g.detail) entry.detail = JSON.parse(JSON.stringify(g.detail));
      if (g.expiresAt) entry.expiresAt = g.expiresAt;
      return entry;
    });
  }

  /*
   * Remember an "Always allow" for one origin and the features it covered.
   * `detail` is the request's detail (common/permission-detail.js), or
   * null: the grant then covers exactly that form of the one feature,
   * and a detail beside several features is invalid. All or nothing:
   * when the stored grants are at their cap and the new ones do not
   * fit - the entry cap, or the stored-detail size caps - nothing is
   * written and null is returned, so the caller can treat the answer
   * as allow-once. Invalid input likewise, and so is an http origin
   * and a feature allowed without a prompt, whose entry would never
   * be consulted (schema.js). An unreadable stored settings value
   * (loadProblem) likewise refuses, renewal included: load() fell
   * back to defaults over it, and saving those defaults with the
   * grant would destroy the unreadable value the user has not
   * chosen to discard. The caller treats the answer as allow-once.
   * A grant that stands is 'granted' when it reached localStorage
   * and 'granted-unsaved' when it stands in this window's memory
   * only, as restoreBookmark's outcomes name it: the memory grant
   * covers requests until the window closes, so it is neither
   * allow-once nor a saved grant, and the caller says which.
   */
  function grantPermissions(origin, features, detail) {
    if (!Y.permissionDetail.isOrigin(origin) ||
        origin.indexOf('https://') !== 0 ||
        !Array.isArray(features) || !features.length) {
      return null;
    }
    var wanted = [];
    for (var i = 0; i < features.length; i++) {
      if (!Schema.isPermissionFeature(features[i])) return null;
      if (wanted.indexOf(features[i]) === -1) wanted.push(features[i]);
    }
    var canonical = Y.permissionDetail.normalize(
      detail === undefined ? null : detail, wanted);
    if (canonical === undefined) return null;
    if (wanted.some(function (feature) {
      return feature === 'screen-wake-lock' ||
        feature === 'speaker-selection' ||
        (feature === 'persistent-storage' && !canonical);
    })) return null;
    var s = load();
    if (loadProblem) return null;
    var expiresAt = Date.now() + Schema.PERMISSION_TTL_MS;
    /* Asking again and being allowed again renews the grant: an
     * existing entry's expiry moves out to the new one (never in,
     * and a grant with no expiry stays without one). */
    var renewed = false;
    var missing = wanted.filter(function (feature) {
      var existing = Y.permissionDetail.findGrant(
        s.permissions, origin, feature, canonical);
      if (!existing) return true;
      if (existing.expiresAt && existing.expiresAt < expiresAt) {
        existing.expiresAt = expiresAt;
        renewed = true;
      }
      return false;
    });
    if (!missing.length) {
      /* Already standing is granted as it stands: in storage,
       * or in this window's memory only, named the same way a
       * fresh memory-only grant is. */
      if (!renewed) {
        return standingSettingsPersisted()
          ? 'granted' : 'granted-unsaved';
      }
      var renewedSave = save(s);
      if (!renewedSave) return null;
      return renewedSave.persisted ? 'granted' : 'granted-unsaved';
    }
    if (s.permissions.length + missing.length > Schema.MAX_PERMISSIONS) return null;
    if (canonical) {
      var detailJson = JSON.stringify(canonical).length;
      var detailTotal = s.permissions.reduce(function (sum, g) {
        return sum + (g.detail ? JSON.stringify(g.detail).length : 0);
      }, 0);
      if (detailJson > C.MAX_PERMISSION_DETAIL_JSON ||
          detailTotal + detailJson > C.MAX_PERMISSION_DETAIL_TOTAL_JSON) return null;
    }
    missing.forEach(function (feature) {
      var entry = { origin: origin, feature: feature };
      if (canonical) entry.detail = canonical;
      entry.expiresAt = expiresAt;
      s.permissions.push(entry);
    });
    var saved = save(s);
    if (!saved) return null;
    return saved.persisted ? 'granted' : 'granted-unsaved';
  }

  /* Removes the one grant naming this origin, feature and detail
   * (null detail: the grant with no detail). */
  function revokePermission(origin, feature, detail) {
    var canonical = Y.permissionDetail.normalize(
      detail === undefined ? null : detail, [feature]);
    if (canonical === undefined) return false;
    var wantedKey = Y.permissionDetail.identityKey(origin, feature, canonical);
    var s = load();
    var before = s.permissions.length;
    s.permissions = s.permissions.filter(function (g) {
      return Y.permissionDetail.identityKey(
        g.origin, g.feature, g.detail || null) !== wantedKey;
    });
    if (s.permissions.length === before) return false;
    var saved = save(s);
    return !!saved && saved.persisted;
  }

  function clearPermissions() {
    var s = load();
    if (!s.permissions.length) return false;
    s.permissions = [];
    var saved = save(s);
    return !!saved && saved.persisted;
  }

  /* Puts back grants exactly as they were (the undo of a removal in
   * Settings), expiry included. Returns { restored, missing }, as
   * restoreFeature does: how many of the grants stand again - put
   * back here, or already stored again, which is the state the
   * undo asked for and not a failure - and how many could not be
   * put back, so a partial restore is named instead of silently
   * consuming the undo. The grants put back go through the schema
   * on save, which drops any that no longer stand - expired in
   * the meantime, or past the entry or stored-detail caps other
   * grants have since filled - so those are read back from what
   * was saved. */
  function restorePermissions(grants) {
    if (!Array.isArray(grants) || !grants.length) {
      return { restored: 0, missing: 0, persisted: true };
    }
    /* Saving the defaults load() fell back to, with the grants,
     * would destroy an unreadable stored value: every grant is
     * missing, and the undo that asked says so. */
    if (loadError()) {
      return { restored: 0, missing: grants.length, persisted: false };
    }
    var s = load();
    var wanted = [];
    var restored = 0;
    var missing = 0;
    grants.forEach(function (grant) {
      if (!grant || typeof grant !== 'object') { missing++; return; }
      var detail = Y.permissionDetail.normalize(
        grant.detail === undefined ? null : grant.detail, [grant.feature]);
      if (detail === undefined) { missing++; return; }
      /* An expiry that is not a number would be dropped on save and
       * the grant kept without one: wider than what was removed. */
      if (grant.expiresAt !== undefined &&
          (typeof grant.expiresAt !== 'number' ||
            !isFinite(grant.expiresAt))) { missing++; return; }
      var existing = Y.permissionDetail.findGrant(
        s.permissions, grant.origin, grant.feature, detail);
      if (existing) {
        /* Already stored again, but for less time than the grant
         * being put back: the longer of the two stands, as a
         * duplicate in the stored list resolves (schema.js). */
        var restoredRank = grant.expiresAt === undefined
          ? Infinity : grant.expiresAt;
        var existingRank = existing.expiresAt === undefined
          ? Infinity : existing.expiresAt;
        if (restoredRank > existingRank) {
          if (grant.expiresAt === undefined) delete existing.expiresAt;
          else existing.expiresAt = grant.expiresAt;
          wanted.push(existing);
        } else {
          restored++;
        }
        return;
      }
      /* The entry cap binds only a grant that would add an entry:
       * one already stored again above is restored however full
       * the list stands. */
      if (s.permissions.length >= Schema.MAX_PERMISSIONS) {
        missing++;
        return;
      }
      var entry = { origin: grant.origin, feature: grant.feature };
      if (detail) entry.detail = detail;
      if (grant.expiresAt !== undefined) entry.expiresAt = grant.expiresAt;
      s.permissions.push(entry);
      wanted.push(entry);
    });
    var persisted = true;
    if (!wanted.length && restored) {
      /* Every grant counted was already standing: whether it
       * stands saved is judged as a fresh write's is, not
       * assumed from its standing. */
      persisted = standingSettingsPersisted();
    }
    if (wanted.length) {
      var saveResult = save(s);
      persisted = !!saveResult && saveResult.persisted;
      var saved = saveResult ? saveResult.settings.permissions : [];
      wanted.forEach(function (entry) {
        if (Y.permissionDetail.findGrant(saved, entry.origin,
          entry.feature, entry.detail || null)) restored++;
        else missing++;
      });
    }
    return { restored: restored, missing: missing,
      persisted: persisted };
  }

  /* The permission entries as stored, expired ones included, or
   * null when there is no readable stored value: none stored, one
   * past the length load() will not parse, or one that is not the
   * expected shape. Reading settings already ignores expired
   * grants; these two are for the Settings page's tidy-up, which
   * shrinks the stored list itself. An unreadable value is left
   * exactly as it is - discarding it is the user's separate
   * choice (discardUnreadable), never a side effect of tidying. */
  function storedPermissionEntries() {
    var text = Persistence.readRaw();
    if (!text || text.length > C.MAX_SETTINGS_LENGTH) return null;
    try {
      var parsed = JSON.parse(text);
      return parsed && Array.isArray(parsed.permissions)
        ? parsed.permissions : null;
    } catch (err) {
      return null;
    }
  }

  /* How many stored entries are grants in every respect but
   * their expiry - an https origin, a known feature, a detail
   * of the canonical shape, not a feature allowed without a
   * prompt - and expired. An entry that is none of those was
   * never a grant that applied, so it is not counted as an
   * expired permission for the tidy-up to remove; it stays
   * until an ordinary save drops it with the rest of what
   * the schema does not keep. */
  function countExpiredPermissions() {
    var entries = storedPermissionEntries();
    if (!entries) return 0;
    var now = Date.now();
    return entries.filter(function (g) {
      if (!g || typeof g !== 'object' || Array.isArray(g) ||
          typeof g.expiresAt !== 'number' || !isFinite(g.expiresAt) ||
          g.expiresAt > now) return false;
      if (!Y.permissionDetail.isOrigin(g.origin) ||
          g.origin.indexOf('https://') !== 0 ||
          !Schema.isPermissionFeature(g.feature)) return false;
      var detail = Y.permissionDetail.normalize(
        g.detail === undefined ? null : g.detail, [g.feature]);
      if (detail === undefined) return false;
      return !(g.feature === 'screen-wake-lock' ||
        g.feature === 'speaker-selection' ||
        (g.feature === 'persistent-storage' && !detail));
    }).length;
  }

  /* Removes every stored grant whose expiry has passed and
   * returns how many that was, the same count
   * countExpiredPermissions() reported. Saving the loaded
   * settings is what removes them (load already left them
   * out); with none expired nothing is written. A save refused
   * over an unreadable value removes nothing and returns 0,
   * with the count still standing for the caller to report. */
  function pruneExpiredPermissions() {
    var expired = countExpiredPermissions();
    if (!expired) return 0;
    return save(load()) ? expired : 0;
  }

  /* ---------------------------------------------------- saved lists */

  /*
   * Bookmarks, closed tabs, downloads and the saved session,
   * each in its own storage value. The first three are always
   * kept; the session only while session restore is on. An entry is
   * { url, title, at } (the session: { tabs: [{ url, title,
   * pinned }], activeIndex, at }). A URL with credentials is never stored, and
   * neither is one past MAX_STORED_URL: storing either would keep a
   * secret, or a list value too large to save reliably.
   */
  var LIST_KEYS = {
    bookmarks: 'yoroxy:bookmarks',
    closedTabs: 'yoroxy:closed-tabs',
    sessionRestore: 'yoroxy:session',
    downloads: 'yoroxy:downloads'
  };
  /* The saved lists, by the name every list operation takes:
   * one definition, read by the Settings page for the lists
   * it names, as FEATURE_NAMES below is. */
  var LISTS = ['bookmarks', 'closedTabs', 'sessionRestore', 'downloads'];
  /* The lists by the name the pages and the shell call them:
   * one definition, read by the internal pages for their
   * headings and status text and by listBlockedText below. */
  var FEATURE_NAMES = {
    bookmarks: 'Bookmarks',
    closedTabs: 'Restore closed tabs',
    sessionRestore: 'Session restore',
    downloads: 'Download list'
  };
  var MAX_BOOKMARKS = C.MAX_BOOKMARKS;
  var MAX_CLOSED_TABS = 25;
  var MAX_DOWNLOADS = 200;

  function knownStorageKeys() {
    return [C.SETTINGS_KEY].concat(LISTS.map(function (feature) {
      return LIST_KEYS[feature];
    }));
  }

  /* Saved values under the settings prefix this version does
   * not know: how many stand, or null when storage cannot be
   * enumerated and their presence is unknown. Reset and import
   * name and delete them (reset, restoreData). */
  function unknownStoredKeyCount() {
    var unknown = Persistence.unknownKeys(knownStorageKeys());
    return unknown === null ? null : unknown.length;
  }

  /* The longest list value this version can itself have written,
   * derived from the entry caps, not from observed values: each
   * entry holds an address of at most MAX_STORED_URL characters
   * as written, a title of at most MAX_STORED_TITLE (six JSON
   * characters each at worst, for a control character's escape),
   * and 128 characters of keys, punctuation and a timestamp; a
   * download entry holds a file name of at most 255 UTF-8 bytes
   * (at most 255 characters, six JSON characters each at
   * worst), a source of at most 256 characters and an id of at
   * most 64, each at most two JSON characters per character
   * once cleaned - control characters and unpaired surrogates,
   * which JSON escapes to six, are stripped from the source
   * and refuse the id, so neither can push a written value
   * past this bound - and the same structural allowance. A
   * longer stored value was not written by this version in this
   * shape: it is unreadable (unreadableList), kept whole and
   * never parsed, so an oversize value costs no parse on every
   * read and is not overwritten by recording. */
  function listMaxLength(feature) {
    var entry = C.MAX_STORED_URL + 6 * C.MAX_STORED_TITLE + 128;
    if (feature === 'bookmarks') return MAX_BOOKMARKS * entry;
    /* A closed-tab entry also carries its sandbox restrictions,
     * as a session entry does below. */
    if (feature === 'closedTabs') {
      return MAX_CLOSED_TABS * (entry + 32 * (32 * (64 + 3) + 2) + 32);
    }
    if (feature === 'downloads') {
      return MAX_DOWNLOADS * (C.MAX_STORED_URL + 6 * 256 + 2 * 256 +
        2 * 64 + 128);
    }
    /* A session entry also carries its sandbox restriction
     * lists: at most 32 lists of 32 tokens of 64 characters,
     * as the bridge normalises a pop-up's restrictions. */
    return C.MAX_TABS * (entry + 32 * (32 * (64 + 3) + 2) + 32) + 128;
  }

  /* A saved session tab's sandbox restrictions, in the stored
   * form: one token list per sandboxed ancestor, the bridge's
   * normalisation bounds (32 lists, 32 tokens a list, a token
   * of at most 64 characters, no token twice in a list). Null
   * when the tab stands under none; false when the stated form
   * is not one this version writes - such an entry is never
   * restored unrestricted in its place. */
  function cleanSandboxRestrictions(value) {
    if (value === undefined || value === null) return null;
    if (!Array.isArray(value) || value.length > 32) return false;
    var out = [];
    for (var i = 0; i < value.length; i++) {
      var list = value[i];
      if (!Array.isArray(list) || list.length > 32) return false;
      var seen = Object.create(null);
      var tokens = [];
      for (var j = 0; j < list.length; j++) {
        var token = list[j];
        if (typeof token !== 'string' ||
            !/^[a-z][a-z-]{0,63}$/.test(token) || seen[token]) {
          return false;
        }
        seen[token] = true;
        tokens.push(token);
      }
      out.push(tokens);
    }
    return out.length ? out : null;
  }

  /* One saved-session entry in the stored form, or null when
   * its restrictions are stated in a form this version does
   * not write. */
  function sessionEntry(item, url) {
    var restrictions = cleanSandboxRestrictions(
      item && item.sandboxRestrictions);
    if (restrictions === false) return null;
    var entry = { url: url, title: cleanTitle(item.title, url),
      pinned: !!item.pinned };
    if (restrictions) entry.sandboxRestrictions = restrictions;
    return entry;
  }

  function cleanTitle(title, url) {
    /* Control and bidi-override characters, zero-width
     * characters and unpaired surrogates go, as they do from a
     * download file name and its source (stripControlBidi):
     * they are invisible or reorder what is shown, and a stored
     * title carrying them would show differently from the page
     * it names. */
    var text = typeof title === 'string'
      ? stripControlBidi(title).trim() : '';
    /* The shell's placeholder for a page still loading is not
     * the page's title: a bookmark, closed tab or saved session
     * taken mid-load records the host instead, rather than
     * keeping "Loading…" for good once the real title arrives
     * (a bookmark is never rewritten). A page actually titled
     * that loses its title in these lists, the same price. */
    if (text === 'Loading…') text = '';
    if (!text) {
      try { text = new URL(url).hostname; } catch (err) { text = url; }
    }
    return truncateText(text, C.MAX_STORED_TITLE);
  }

  /* A stored list value this version cannot read whole: not
   * JSON, JSON of the wrong shape (the session: not an object
   * holding a tabs list), longer than any value this version
   * writes (listMaxLength, never parsed), or holding an entry
   * this version would drop or strip on the next write - an
   * entry that is not an object, an address that may not be
   * stored (credentials, past the cap, not http/https), a
   * duplicate address, more entries than the cap, or a field
   * this version does not know, on an entry or on the session
   * itself. A list of nothing but such entries is not an empty
   * list, and a mixed list is not a readable one with spare
   * parts: either is kept exactly as it stands, nothing
   * overwrites it - recording, removing or editing a readable
   * entry all refuse, since each would write the readable
   * projection back and silently drop the rest - and the
   * Settings page offers the same copy / discard choice as
   * for the settings value itself. The readable entries in it
   * still show and export (parseList and friends project
   * them). The price is that the list does not change at all
   * until the user discards the value, as with a value that
   * is not JSON at all. Normalisations that lose nothing
   * stated - an address
   * or title as this version writes it, a download address
   * dropped for carrying credentials (the secret is never
   * kept), a download id reissued - do not make a value
   * unreadable. Returns the raw text, or null when session
   * restore is off (a session under a shut gate is stale, not
   * unreadable data on show) or the value reads whole. When the
   * settings value itself is unreadable the gate's state is
   * unknown, not shut, so the value is shown and kept the same
   * way instead of being treated as stale. */
  function entryDamaged(item, known) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return true;
    }
    return Object.keys(item).some(function (key) {
      return known.indexOf(key) === -1;
    });
  }

  function listValueUnreadable(feature, text) {
    if (text.length > listMaxLength(feature)) return true;
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return true;
    }
    if (feature === 'sessionRestore') {
      if (!parsed || typeof parsed !== 'object' ||
          Array.isArray(parsed) || !Array.isArray(parsed.tabs)) {
        return true;
      }
      if (entryDamaged(parsed, ['tabs', 'activeIndex', 'at'])) return true;
      if (parsed.tabs.length > C.MAX_TABS) return true;
      return parsed.tabs.some(function (item) {
        return entryDamaged(item,
            ['url', 'title', 'pinned', 'sandboxRestrictions']) ||
          !storableUrl(item.url) ||
          cleanSandboxRestrictions(item.sandboxRestrictions) === false;
      });
    }
    if (!Array.isArray(parsed)) return true;
    var cap = feature === 'bookmarks' ? MAX_BOOKMARKS
      : feature === 'closedTabs' ? MAX_CLOSED_TABS : MAX_DOWNLOADS;
    if (parsed.length > cap) return true;
    if (feature === 'downloads') {
      return parsed.some(function (item) {
        return entryDamaged(item,
          ['id', 'filename', 'url', 'source', 'at']);
      });
    }
    if (feature === 'bookmarks') return bookmarkNodesDamaged(parsed);
    var seen = Object.create(null);
    return parsed.some(function (item) {
      if (entryDamaged(item, feature === 'closedTabs'
          ? ['url', 'title', 'at', 'sandboxRestrictions']
          : ['url', 'title', 'at'])) return true;
      if (feature === 'closedTabs' &&
          cleanSandboxRestrictions(item.sandboxRestrictions) === false) {
        return true;
      }
      var url = storableUrl(item.url);
      if (!url || seen[url]) return true;
      seen[url] = true;
      return false;
    });
  }

  function unreadableList(feature) {
    if (LISTS.indexOf(feature) === -1) return null;
    if (feature === 'sessionRestore' &&
        !load().features.sessionRestore && !loadProblem) return null;
    var text = Persistence.readKey(LIST_KEYS[feature]);
    if (text === null) return null;
    return listValueUnreadable(feature, text) ? text : null;
  }

  /* The list's stored value cannot be read from storage at all
   * and no memory value stands for it (persistence.js
   * keyReadBlocked): what is saved is unknown, so it is kept
   * like an unreadable value, except there is no raw text to
   * copy out. Same gate rule as unreadableList. */
  function listAccessUnreadable(feature) {
    if (LISTS.indexOf(feature) === -1) return false;
    if (feature === 'sessionRestore' &&
        !load().features.sessionRestore && !loadProblem) return false;
    return Persistence.keyReadBlocked(LIST_KEYS[feature]);
  }

  /* Nothing may overwrite this list, for either reason. */
  function listBlocked(feature) {
    return unreadableList(feature) !== null ||
      listAccessUnreadable(feature);
  }

  /* Why a saved list cannot be changed at all right now, or
   * '': its stored value could not be read whole (or cannot
   * be read from storage), so recording, removing and editing
   * all refuse rather than drop the unreadable part, and the
   * way out is discarding the value in Settings. One wording,
   * named the same from the star, the bookmarks bar and the
   * list pages, instead of reporting a change that never
   * happened or offering an undo for it. */
  function listBlockedText(feature) {
    if (unreadableList(feature) !== null) {
      return 'Saved data for ' + FEATURE_NAMES[feature] +
        ' could not be read whole, so nothing was changed: ' +
        'the unreadable value is kept as it stands until it ' +
        'is copied or discarded in Settings.';
    }
    if (listAccessUnreadable(feature)) {
      return 'Saved data for ' + FEATURE_NAMES[feature] +
        ' cannot be read from storage, so nothing was ' +
        'changed: what is saved is kept as it stands until ' +
        'storage can be read again or the saved value is ' +
        'discarded in Settings.';
    }
    return '';
  }

  /* The confirmed way out of an unreadable or read-blocked list
   * value: delete it. True only when the deletion reached
   * localStorage. */
  function discardUnreadableList(feature) {
    if (!listBlocked(feature)) return false;
    var landed = Persistence.removeKey(LIST_KEYS[feature]);
    notify();
    return landed;
  }

  /* Bookmarks are a tree in one flat list, in sibling order:
   * a bookmark { url, title, at, parent? } and a folder
   * { id, folder: true, title, at, parent? }, parent naming a
   * folder's id and absent at the root (the bookmarks bar).
   * A list written before folders existed is already this
   * shape - every entry a root bookmark - so it reads as it
   * stands and is only rewritten in the new shape when a
   * folder or a parent first appears. The cap counts folders
   * with bookmarks: the stored value's size bound
   * (listMaxLength) is the reason for the cap, and a folder
   * entry is smaller than the bookmark entry it bounds by. */
  function validFolderId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
  }
  function cleanFolderTitle(title) {
    var text = typeof title === 'string'
      ? stripControlBidi(title).trim() : '';
    return truncateText(text || 'New folder', C.MAX_STORED_TITLE);
  }
  function bookmarkNodesDamaged(parsed) {
    var urls = Object.create(null);
    var folders = Object.create(null);
    var damaged = parsed.some(function (item) {
      if (entryDamaged(item,
          ['url', 'title', 'at', 'parent', 'id', 'folder'])) return true;
      if (item.parent !== undefined && !validFolderId(item.parent)) {
        return true;
      }
      if (item.folder === true) {
        if (!validFolderId(item.id) || folders[item.id] ||
            item.url !== undefined) return true;
        folders[item.id] = item;
        return false;
      }
      if (item.folder !== undefined || item.id !== undefined) return true;
      var url = storableUrl(item.url);
      if (!url || urls[url]) return true;
      urls[url] = true;
      return false;
    });
    if (damaged) return true;
    return parsed.some(function (item) {
      var seen = Object.create(null);
      var at = item;
      while (at && at.parent !== undefined) {
        if (!folders[at.parent] || seen[at.parent]) return true;
        seen[at.parent] = true;
        at = folders[at.parent];
      }
      return false;
    });
  }
  /* The readable bookmark tree: folders and bookmarks in
   * stored order, a parent naming no standing folder read as
   * the root, a folder cycle broken at the root - the
   * projection parseList makes for the other lists. */
  function parseBookmarkNodes() {
    var text = Persistence.readKey(LIST_KEYS.bookmarks);
    if (!text || text.length > listMaxLength('bookmarks')) return [];
    var parsed;
    try { parsed = JSON.parse(text); } catch (err) { return []; }
    if (!Array.isArray(parsed)) return [];
    var folders = Object.create(null);
    parsed.forEach(function (item) {
      if (item && item.folder === true && validFolderId(item.id) &&
          !folders[item.id]) folders[item.id] = item;
    });
    function parentOf(item) {
      var seen = Object.create(null);
      var parent = item.parent;
      while (parent !== undefined) {
        if (!folders[parent] || seen[parent]) return undefined;
        seen[parent] = true;
        parent = folders[parent].parent;
      }
      return item.parent;
    }
    var out = [];
    var seenUrls = Object.create(null);
    var seenFolders = Object.create(null);
    parsed.forEach(function (item) {
      if (out.length >= MAX_BOOKMARKS || !item ||
          typeof item !== 'object') return;
      var at = typeof item.at === 'number' && isFinite(item.at)
        ? item.at : 0;
      if (item.folder === true) {
        if (!validFolderId(item.id) || seenFolders[item.id]) return;
        seenFolders[item.id] = true;
        var folder = { id: item.id, folder: true,
          title: cleanFolderTitle(item.title), at: at };
        var fp = parentOf(item);
        if (fp && fp !== item.id) folder.parent = fp;
        out.push(folder);
        return;
      }
      var url = storableUrl(item.url);
      if (!url || seenUrls[url]) return;
      seenUrls[url] = true;
      var entry = { url: url, title: cleanTitle(item.title, url),
        at: at };
      var bp = parentOf(item);
      if (bp) entry.parent = bp;
      out.push(entry);
    });
    return out;
  }
  function getBookmarkNodes() { return parseBookmarkNodes(); }
  function folderStanding(nodes, id) {
    return !!id && nodes.some(function (n) {
      return n.folder && n.id === id;
    });
  }
  /* A parent argument as stored: a standing folder's id, or
   * undefined for the root. False when it names no folder. */
  function cleanParent(nodes, parent) {
    if (parent === undefined || parent === null || parent === '') {
      return undefined;
    }
    return folderStanding(nodes, parent) ? parent : false;
  }
  function nodeRefIndex(nodes, ref) {
    if (!ref) return -1;
    for (var i = 0; i < nodes.length; i++) {
      if (ref.folderId ? (nodes[i].folder && nodes[i].id === ref.folderId)
          : (!nodes[i].folder && nodes[i].url === ref.url)) return i;
    }
    return -1;
  }
  /* Insert node among parent's children at index (the end
   * when index is past them), keeping the flat order the
   * sibling order. */
  function insertNode(nodes, node, parent, index) {
    var children = [];
    nodes.forEach(function (n, i) {
      if ((n.parent || undefined) === parent) children.push(i);
    });
    var at = typeof index === 'number' && isFinite(index)
      ? Math.max(0, Math.min(children.length, Math.floor(index)))
      : children.length;
    if (parent) node.parent = parent; else delete node.parent;
    if (at < children.length) nodes.splice(children[at], 0, node);
    else if (children.length) {
      nodes.splice(children[children.length - 1] + 1, 0, node);
    } else nodes.push(node);
  }

  /* The readable entries standing in storage: counts, export
   * and undo snapshots name them while the settings value is
   * unreadable and the session gate is unknown. The
   * readers below are what pages show and record into. */
  function parseList(feature, cap) {
    var text = Persistence.readKey(LIST_KEYS[feature]);
    if (!text || text.length > listMaxLength(feature)) return [];
    try {
      var parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      var out = [];
      var seen = Object.create(null);
      parsed.forEach(function (item) {
        if (out.length >= cap || !item || typeof item !== 'object') return;
        var url = storableUrl(item.url);
        if (!url) return;
        /* One entry per address, first standing - the rule an
         * import is cleaned by, applied to a stored list too, so a
         * duplicate in storage does not show (or delete) twice. */
        if (seen[url]) return;
        /* A closed tab's restrictions stand with it, as a saved
         * session tab's do: reopening it from History must not
         * drop the isolation it was closed under. An entry
         * stating them in a form this version does not write is
         * not projected at all, never shown unrestricted. */
        var restrictions = feature === 'closedTabs'
          ? cleanSandboxRestrictions(item.sandboxRestrictions) : null;
        if (restrictions === false) return;
        seen[url] = true;
        var entry = {
          url: url,
          title: cleanTitle(item.title, url),
          at: typeof item.at === 'number' && isFinite(item.at) ? item.at : 0
        };
        if (restrictions) entry.sandboxRestrictions = restrictions;
        out.push(entry);
      });
      return out;
    } catch (err) {
      return [];
    }
  }

  /* True only when the list reached localStorage; false when
   * the write landed in memory alone. */
  function writeList(feature, list) {
    var landed = Persistence.writeKey(
      LIST_KEYS[feature], JSON.stringify(list));
    notify();
    return landed;
  }

  function readList(feature, cap) {
    return parseList(feature, cap);
  }

  function getBookmarks() {
    return getBookmarkNodes().filter(function (n) { return !n.folder; });
  }
  /* Adds a bookmark at the end of a folder (the root when
   * parent names none), or returns the standing one when the
   * address is already bookmarked. Null when the address may
   * not be stored, the folder does not stand, the cap is
   * reached, or the stored list is unreadable. The returned
   * entry carries persisted, as updateBookmark's does. */
  function addBookmark(url, title, parent) {
    if (listBlocked('bookmarks')) return null;
    var clean = storableUrl(url);
    if (!clean) return null;
    var nodes = getBookmarkNodes();
    var standing = null;
    nodes.forEach(function (n) {
      if (!n.folder && n.url === clean) standing = n;
    });
    if (standing) {
      standing.persisted = standingListPersisted('bookmarks');
      standing.existing = true;
      return standing;
    }
    var into = cleanParent(nodes, parent);
    if (into === false || nodes.length >= MAX_BOOKMARKS) return null;
    var entry = { url: clean, title: cleanTitle(title, clean),
      at: Date.now() };
    insertNode(nodes, entry, into);
    entry.persisted = writeList('bookmarks', nodes);
    return entry;
  }

  /* Puts a removed bookmark back where it was (the undo of a
   * removal), in its folder while that folder stands, at the
   * root when it went meanwhile. Outcomes as before:
   * 'restored', 'restored-unsaved', or null when it could not
   * be put back - including standing again under another
   * title or in another folder, which is not this entry
   * restored. */
  function restoreBookmark(entry, index) {
    if (!entry) return null;
    if (listBlocked('bookmarks')) return null;
    var clean = storableUrl(entry.url);
    if (!clean) return null;
    var nodes = getBookmarkNodes();
    var standing = null;
    nodes.forEach(function (n) {
      if (!n.folder && n.url === clean) standing = n;
    });
    if (standing) {
      if (standing.title !== cleanTitle(entry.title, clean) ||
          (standing.parent || null) !== (entry.parent || null)) {
        return null;
      }
      return standingListPersisted('bookmarks')
        ? 'restored' : 'restored-unsaved';
    }
    if (nodes.length >= MAX_BOOKMARKS) return null;
    var parent = folderStanding(nodes, entry.parent)
      ? entry.parent : undefined;
    var node = { url: clean, title: cleanTitle(entry.title, clean),
      at: typeof entry.at === 'number' && isFinite(entry.at)
        ? entry.at : Date.now() };
    if (parent) node.parent = parent;
    var at = typeof index === 'number' && isFinite(index)
      ? Math.max(0, Math.min(nodes.length, Math.floor(index))) : 0;
    nodes.splice(at, 0, node);
    return writeList('bookmarks', nodes)
      ? 'restored' : 'restored-unsaved';
  }

  /* False when nothing was removed, and false when the
   * removal stands in this window's memory only; the caller
   * tells the two apart by the list as it then stands. */
  function removeBookmark(url) {
    if (listBlocked('bookmarks')) return false;
    var nodes = getBookmarkNodes();
    var kept = nodes.filter(function (n) {
      return n.folder || n.url !== url;
    });
    if (kept.length === nodes.length) return false;
    return writeList('bookmarks', kept);
  }

  /* Edits a bookmark's title and address in place, and its
   * folder when changes.parent is stated (null: the root),
   * landing at that folder's end as every filing path does.
   * Returns the edited entry, or null when the new address
   * may not be stored, another bookmark already holds it,
   * the folder does not stand, or the list is unreadable. */
  function updateBookmark(url, changes) {
    if (!changes) return null;
    if (listBlocked('bookmarks')) return null;
    var clean = storableUrl(changes.url);
    if (!clean) return null;
    var nodes = getBookmarkNodes();
    var at = nodeRefIndex(nodes, { url: url });
    if (at === -1) return null;
    if (nodes.some(function (n, i) {
      return i !== at && !n.folder && n.url === clean;
    })) return null;
    var parent = changes.parent === undefined
      ? nodes[at].parent : cleanParent(nodes, changes.parent);
    if (parent === false) return null;
    var entry = { url: clean,
      title: cleanTitle(changes.title, clean), at: nodes[at].at };
    if ((nodes[at].parent || undefined) === parent) {
      if (parent) entry.parent = parent;
      nodes[at] = entry;
    } else {
      nodes.splice(at, 1);
      insertNode(nodes, entry, parent);
    }
    entry.persisted = writeList('bookmarks', nodes);
    return entry;
  }

  /* A new folder at the end of its parent. The caller may
   * name its id (the interface does, so it can select the
   * folder it just made before the list comes back); an id
   * already standing, a parent that does not stand, the cap
   * and an unreadable list all refuse with null. */
  function createBookmarkFolder(title, parent, id) {
    if (listBlocked('bookmarks')) return null;
    var nodes = getBookmarkNodes();
    var into = cleanParent(nodes, parent);
    if (into === false || nodes.length >= MAX_BOOKMARKS) return null;
    var folderId = id === undefined
      ? 'f' + Date.now().toString(36) + Math.floor(
          Math.random() * 0xffffffff).toString(36) : id;
    if (!validFolderId(folderId) || folderStanding(nodes, folderId)) {
      return null;
    }
    var folder = { id: folderId, folder: true,
      title: cleanFolderTitle(title), at: Date.now() };
    insertNode(nodes, folder, into);
    folder.persisted = writeList('bookmarks', nodes);
    return folder;
  }

  function renameBookmarkFolder(id, title) {
    if (listBlocked('bookmarks')) return null;
    var nodes = getBookmarkNodes();
    var at = nodeRefIndex(nodes, { folderId: id });
    if (at === -1) return null;
    nodes[at].title = cleanFolderTitle(title);
    nodes[at].persisted = writeList('bookmarks', nodes);
    return nodes[at];
  }

  /* Deletes a folder with everything in it, as a browser
   * does. Returns { removed: [{ node, index }], persisted }
   * for the undo, or null when no such folder stands. */
  function deleteBookmarkFolder(id) {
    if (listBlocked('bookmarks')) return null;
    var nodes = getBookmarkNodes();
    if (!folderStanding(nodes, id)) return null;
    var gone = Object.create(null);
    gone[id] = true;
    var grew = true;
    while (grew) {
      grew = false;
      nodes.forEach(function (n) {
        if (n.folder && n.parent && gone[n.parent] && !gone[n.id]) {
          gone[n.id] = true;
          grew = true;
        }
      });
    }
    var removed = [];
    var kept = [];
    nodes.forEach(function (n, i) {
      if ((n.folder && gone[n.id]) ||
          (!n.folder && n.parent && gone[n.parent])) {
        removed.push({ node: n, index: i });
      } else kept.push(n);
    });
    return { removed: removed,
      persisted: writeList('bookmarks', kept) };
  }

  /* The undo of a folder deletion: put the removed nodes
   * back at their places, skipping any standing again.
   * Whole or not at all: 'restored', 'restored-unsaved',
   * or null with nothing put back when some could not be
   * (the cap, an unreadable list). */
  function restoreBookmarkNodes(removed) {
    if (!Array.isArray(removed) || !removed.length) return null;
    if (listBlocked('bookmarks')) return null;
    var nodes = getBookmarkNodes();
    var missing = 0;
    removed.slice().sort(function (a, b) {
      return a.index - b.index;
    }).forEach(function (pair) {
      var node = pair && pair.node;
      if (!node) { missing++; return; }
      var ref = node.folder ? { folderId: node.id } : { url: node.url };
      var standingAt = nodeRefIndex(nodes, ref);
      if (standingAt !== -1) {
        /* Standing again is this node restored only when it
         * is this node in content, as restoreBookmark and
         * the bulk merge judge it: another folder under the
         * id, or the address under another title or in
         * another folder, is not the deletion undone. */
        var standing = nodes[standingAt];
        if (standing.title !== node.title ||
            (standing.parent || null) !== (node.parent || null)) {
          missing++;
        }
        return;
      }
      if (nodes.length >= MAX_BOOKMARKS) { missing++; return; }
      var copy = JSON.parse(JSON.stringify(node));
      if (copy.parent && !folderStanding(nodes, copy.parent) &&
          !removed.some(function (other) {
            return other.node && other.node.folder &&
              other.node.id === copy.parent;
          })) delete copy.parent;
      var at = Math.max(0, Math.min(nodes.length, pair.index || 0));
      nodes.splice(at, 0, copy);
    });
    if (missing) return null;
    return writeList('bookmarks', nodes)
      ? 'restored' : 'restored-unsaved';
  }

  /* Moves a bookmark or folder into a parent (null: the
   * root) at a place among its new siblings - the drag, the
   * keyboard move and the folder picker all land here.
   * Moving a folder into itself or its own subtree refuses,
   * as does a parent that does not stand. True/false is
   * whether the move reached storage; null is a refusal. */
  function moveBookmarkNode(ref, parent, index) {
    if (listBlocked('bookmarks')) return null;
    var nodes = getBookmarkNodes();
    var at = nodeRefIndex(nodes, ref);
    if (at === -1) return null;
    var into = cleanParent(nodes, parent);
    if (into === false) return null;
    var node = nodes[at];
    if (node.folder && into) {
      var up = into;
      var seen = Object.create(null);
      while (up && !seen[up]) {
        if (up === node.id) return null;
        seen[up] = true;
        var holder = null;
        nodes.forEach(function (n) {
          if (n.folder && n.id === up) holder = n;
        });
        up = holder ? holder.parent : undefined;
      }
    }
    nodes.splice(at, 1);
    insertNode(nodes, node, into, index);
    return writeList('bookmarks', nodes);
  }

  /* Sorts one folder's children by name, folders first, as
   * the bookmark manager's sort does. */
  function sortBookmarks(parent) {
    if (listBlocked('bookmarks')) return null;
    var nodes = getBookmarkNodes();
    var into = cleanParent(nodes, parent);
    if (into === false) return null;
    var children = nodes.filter(function (n) {
      return (n.parent || undefined) === into;
    });
    children.sort(function (a, b) {
      if (!!a.folder !== !!b.folder) return a.folder ? -1 : 1;
      return a.title.localeCompare(b.title);
    });
    var queue = children.slice();
    var out = nodes.map(function (n) {
      return (n.parent || undefined) === into ? queue.shift() : n;
    });
    return writeList('bookmarks', out);
  }

  function clearBookmarks() {
    if (loadError() || listBlocked('bookmarks')) return false;
    var landed = Persistence.removeKey(LIST_KEYS.bookmarks);
    notify();
    return landed;
  }

  function getClosedTabs() { return readList('closedTabs', MAX_CLOSED_TABS); }

  function recordClosedTab(url, title, sandboxRestrictions) {
    if (listBlocked('closedTabs')) return false;
    var clean = storableUrl(url);
    if (!clean) return false;
    var restrictions = cleanSandboxRestrictions(sandboxRestrictions);
    if (restrictions === false) return false;
    var list = getClosedTabs().filter(function (t) { return t.url !== clean; });
    var entry = { url: clean, title: cleanTitle(title, clean),
      at: Date.now() };
    if (restrictions) entry.sandboxRestrictions = restrictions;
    list.unshift(entry);
    return writeList('closedTabs', list.slice(0, MAX_CLOSED_TABS));
  }

  function clearClosedTabs() {
    if (loadError() || listBlocked('closedTabs')) return false;
    var landed = Persistence.removeKey(LIST_KEYS.closedTabs);
    notify();
    return landed;
  }

  /* Removes the one closed-tab entry naming this address and time
   * (the History page's delete), leaving every other list and
   * setting as it stands. Returns its index, or -1 when nothing
   * was removed - no such entry, or the stored list is
   * unreadable (listBlocked: writing the
   * readable projection back would drop the unreadable rest). */
  function removeClosedTab(url, at) {
    if (listBlocked('closedTabs')) return -1;
    var list = getClosedTabs();
    var index = -1;
    list.forEach(function (t, i) {
      if (t.url === url && t.at === at) index = i;
    });
    if (index === -1) return -1;
    list.splice(index, 1);
    writeList('closedTabs', list);
    return index;
  }

  /* Puts a removed closed-tab entry back where it was (its undo),
   * in restoreBookmark's three outcomes: 'restored' when the
   * address stands in the list again in storage - put back here,
   * or recorded again meanwhile, which is not a failure;
   * 'restored-unsaved' when it stands in this window's memory
   * only; null only when it could not be put back: the address
   * may not be stored, the list is unreadable, or it filled. */
  function restoreClosedTab(entry, index) {
    if (!entry) return null;
    if (listBlocked('closedTabs')) return null;
    var clean = storableUrl(entry.url);
    if (!clean) return null;
    var restrictions = cleanSandboxRestrictions(
      entry.sandboxRestrictions);
    if (restrictions === false) return null;
    var list = getClosedTabs();
    var standing = null;
    list.forEach(function (t) { if (t.url === clean) standing = t; });
    if (standing) {
      /* Standing under another title, or other restrictions
       * (or none), is not this entry restored: the address
       * alone is not its identity (restoreBookmark). */
      if (standing.title !== cleanTitle(entry.title, clean) ||
          JSON.stringify(standing.sandboxRestrictions || null) !==
          JSON.stringify(restrictions)) return null;
      return standingListPersisted('closedTabs')
        ? 'restored' : 'restored-unsaved';
    }
    if (list.length >= MAX_CLOSED_TABS) return null;
    var at = typeof index === 'number' && isFinite(index)
      ? Math.max(0, Math.min(list.length, Math.floor(index))) : 0;
    var restored = {
      url: clean,
      title: cleanTitle(entry.title, clean),
      at: typeof entry.at === 'number' && isFinite(entry.at)
        ? entry.at : Date.now()
    };
    if (restrictions) restored.sandboxRestrictions = restrictions;
    list.splice(at, 0, restored);
    return writeList('closedTabs', list)
      ? 'restored' : 'restored-unsaved';
  }

  /* ------------------------------------------------------ downloads */

  /*
   * The download list: one entry per download the shell saw start,
   * newest first. An entry is
   * { id, filename, url, source, at }: url is the address the
   * download came from when it is a storable http(s) address (a
   * blob: / data: download has none - its resource never crosses
   * to the shell), source is the host of the page that started it,
   * and at is when it started. The shell cannot see the browser's
   * own download progress, so no state past "started" is claimed.
   */
  var downloadSeq = 0;

  /* A download entry's identity, for removing or restoring the one
   * entry: unique across frames, reloads and imports, not a
   * timestamp two downloads in the same millisecond can share. */
  function newDownloadId() {
    try {
      if (global.crypto && typeof global.crypto.randomUUID === 'function') {
        return 'dl-' + global.crypto.randomUUID();
      }
      if (global.crypto && global.crypto.getRandomValues) {
        var bytes = new Uint8Array(16);
        global.crypto.getRandomValues(bytes);
        return 'dl-' + Array.prototype.map.call(bytes, function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      }
    } catch (err) { /* the fallback below */ }
    return 'dl-' + Date.now().toString(36) + '-' + (++downloadSeq) +
      '-' + Math.floor(Math.random() * 0xffffffff).toString(36);
  }

  /* Gives every entry an id no other entry in the list holds: an
   * entry with none, or one repeating an earlier entry's (a stored
   * list or an import file can carry both), gets a fresh one, so
   * removing by id removes the one entry. `mint` supplies the
   * replacement; reading the stored list mints deterministically
   * from the entry's place, so the id a page was shown is the id
   * its removal then names. */
  function uniqueDownloadIds(list, mint) {
    var seen = Object.create(null);
    list.forEach(function (entry, i) {
      if (!entry.id || seen[entry.id]) {
        var id = mint(entry, i);
        var suffix = 1;
        while (seen[id]) id = mint(entry, i) + '-' + (++suffix);
        entry.id = id;
      }
      seen[entry.id] = true;
    });
    return list;
  }

  /* The final download file-name disposition, read from here by
   * container/bridge-proxy.js (the name saved and announced; the
   * store loads before the bridge in the container bundle), so
   * the recorded name is the saved name. The copy in
   * container/scramjet-patch.js only chooses which name to hand
   * over (from the attribute, the response and the address, in
   * the page realm); the bridge runs that name through this
   * disposition again, and this disposition is idempotent, so
   * the name that stands is the one judged here: control,
   * bidi-override and zero-width characters and unpaired
   * surrogates go, path separators and the characters Windows
   * forbids in a file name become '_', surrounding space and
   * trailing dots go, leading dots go (the browser strips them
   * when it saves, so a recorded '.hidden' or '.._.._evil.txt'
   * would not be the saved 'hidden' or '_.._evil.txt'; a space
   * the leading dots leave first becomes '_', as the browser
   * saves '. hidden.txt' as '_hidden.txt'), a Windows device
   * name (CON, PRN, AUX, NUL, COM1-9, LPT1-9, with any
   * extension, and with spaces or dots between the stem and
   * the extension, which Windows reads as the device name
   * still) gains a '_' on its stem, as Windows will not save
   * it as written, a name of nothing but dots is no name, and
   * the name is cut to 255 UTF-8 bytes - the longest component
   * a file system saves, past which the browser saves a
   * fallback name instead of the recorded one - keeping the
   * extension, never splitting a grapheme cluster, and
   * judging the cut stem again: a cut can leave trailing dots
   * or spaces, or a device name the uncut stem was not.
   * '' means no usable name; the caller falls back (here, to
   * 'Download'). */

  /* The UTF-8 byte length of a string with no unpaired
   * surrogates (stripControlBidi has run). */
  function utf8ByteLength(text) {
    var bytes = 0;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }

  function cleanDownloadFilename(filename) {
    var text = typeof filename === 'string' ? filename : '';
    text = stripControlBidi(text).replace(/[/\\<>:"|?*]/g, '_').trim()
      .replace(/[. ]+$/, '')
      .replace(/^\.+/, '')
      .replace(/^ /, '_')
      .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])[. ]*(?=\.|$)/i,
        '$1_');
    if (!text) return '';
    if (utf8ByteLength(text) > 255) {
      var dot = text.lastIndexOf('.');
      var stem = dot > 0 ? text.slice(0, dot) : text;
      var ext = dot > 0 ? text.slice(dot) : '';
      if (utf8ByteLength(ext) >= 255) ext = '';
      var budget = 255 - utf8ByteLength(ext);
      /* A byte is at least a character, so cutting the stem to
       * the budget in characters first bounds the shrink loop
       * below however long the name handed in was. */
      stem = truncateText(stem, budget);
      while (utf8ByteLength(stem) > budget) {
        stem = truncateText(stem, stem.length - 1);
      }
      stem = stem.replace(/[. ]+$/, '')
        .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])[. ]*$/i, '$1_');
      if (utf8ByteLength(stem) > budget) {
        /* The device '_' itself pushed the name past the cap:
         * cut one character more, which leaves a stem that is
         * no device name. */
        stem = truncateText(stem, stem.length - 2)
          .replace(/[. ]+$/, '');
      }
      if (!stem) return '';
      text = stem + ext;
    }
    return text;
  }

  function cleanFilename(filename) {
    return cleanDownloadFilename(filename) || 'Download';
  }

  /* A download's source is a host the shell derived, or text an
   * import file carried: the same characters a file name
   * loses go here too, so an imported source cannot carry a
   * line break, a direction override or an unpaired surrogate
   * into the list. */
  function cleanDownloadSource(source) {
    var text = typeof source === 'string' ? source : '';
    return truncateText(stripControlBidi(text).trim(), 256);
  }

  function cleanDownload(item) {
    if (!item || typeof item !== 'object') return null;
    /* The address is the optional part of an entry (a blob: /
     * data: download has none): an address that cannot be stored
     * - one carrying credentials above all - drops the address,
     * not the entry, so the download still stands in the list
     * and one such entry in an import file does not refuse the
     * whole import. The credentials themselves are never kept. */
    var url = item.url ? storableUrl(item.url) : null;
    return {
      /* An id carrying a character JSON escapes to six - a
       * control character or an unpaired surrogate - is no id:
       * it is reissued (uniqueDownloadIds), so a list of such
       * ids cannot write a value past the bound listMaxLength
       * derives for it. */
      id: typeof item.id === 'string' && item.id.length <= 64 &&
          stripControlBidi(item.id) === item.id
        ? item.id : '',
      filename: cleanFilename(item.filename),
      url: url,
      source: cleanDownloadSource(item.source),
      at: typeof item.at === 'number' && isFinite(item.at) && item.at > 0
        ? Math.floor(item.at) : 0
    };
  }

  function parseDownloads() {
    var text = Persistence.readKey(LIST_KEYS.downloads);
    if (!text || text.length > listMaxLength('downloads')) return [];
    try {
      var parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      var out = [];
      parsed.forEach(function (item) {
        if (out.length >= MAX_DOWNLOADS) return;
        var entry = cleanDownload(item);
        if (entry) out.push(entry);
      });
      return uniqueDownloadIds(out, function (entry, i) {
        return 'dl-stored-' + i + '-' + entry.at;
      });
    } catch (err) {
      return [];
    }
  }

  function getDownloads() {
    return parseDownloads();
  }

  function recordDownload(download) {
    if (!download) return null;
    if (listBlocked('downloads')) return null;
    var entry = cleanDownload({
      id: newDownloadId(),
      filename: download.filename,
      url: download.url || null,
      source: download.source || '',
      at: Date.now()
    });
    if (!entry) return null;
    var list = getDownloads();
    list.unshift(entry);
    entry.persisted = writeList('downloads', list.slice(0, MAX_DOWNLOADS));
    return entry;
  }

  /* False when nothing was removed - no such entry stands, or
   * the stored list is unreadable
   * (listBlocked, as removeBookmark) - and false when the
   * removal stands in this window's memory only. */
  function removeDownload(id) {
    if (listBlocked('downloads')) return false;
    var list = getDownloads();
    var kept = list.filter(function (d) { return d.id !== id; });
    if (kept.length === list.length) return false;
    return writeList('downloads', kept);
  }

  /* Puts a removed download entry back where it was (its undo),
   * in restoreBookmark's three outcomes: 'restored' when its id
   * stands in the list again in storage - put back here, or
   * recorded again meanwhile, which is not a failure;
   * 'restored-unsaved' when it stands in this window's memory
   * only; null only when it could not be put back: the entry is
   * not storable, the list is unreadable, or it filled. */
  function restoreDownload(entry, index) {
    if (!entry) return null;
    if (listBlocked('downloads')) return null;
    var clean = cleanDownload(entry);
    if (!clean || !clean.id) return null;
    var list = getDownloads();
    var standing = null;
    list.forEach(function (d) {
      if (d.id === clean.id) standing = d;
    });
    if (standing) {
      /* The id standing over another entry's content is
       * not this entry restored (restoreBookmark). */
      if (standing.filename !== clean.filename ||
          standing.url !== clean.url ||
          standing.source !== clean.source) return null;
      return standingListPersisted('downloads')
        ? 'restored' : 'restored-unsaved';
    }
    if (list.length >= MAX_DOWNLOADS) return null;
    var at = typeof index === 'number' && isFinite(index)
      ? Math.max(0, Math.min(list.length, Math.floor(index))) : 0;
    list.splice(at, 0, clean);
    return writeList('downloads', list)
      ? 'restored' : 'restored-unsaved';
  }

  function clearDownloads() {
    if (loadError() || listBlocked('downloads')) return false;
    var landed = Persistence.removeKey(LIST_KEYS.downloads);
    notify();
    return landed;
  }

  function parseSession() {
    var text = Persistence.readKey(LIST_KEYS.sessionRestore);
    if (!text || text.length > listMaxLength('sessionRestore')) {
      return null;
    }
    try {
      var parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.tabs)) return null;
      var tabs = [];
      var keptAt = Object.create(null); // saved place -> kept place
      parsed.tabs.forEach(function (item, index) {
        if (tabs.length >= C.MAX_TABS || !item) return;
        var url = storableUrl(item.url);
        var entry = url ? sessionEntry(item, url) : null;
        if (entry) {
          keptAt[index] = tabs.length;
          tabs.push(entry);
        }
      });
      if (!tabs.length) return null;
      /* The active tab's place among the tabs kept, or -1 when it
       * was not kept (or none was active): a dropped tab before it
       * must not shift the active place onto its neighbour. */
      var savedActive = typeof parsed.activeIndex === 'number' &&
          isFinite(parsed.activeIndex)
        ? Math.floor(parsed.activeIndex) : -1;
      var activeIndex = savedActive >= 0 &&
          keptAt[savedActive] !== undefined ? keptAt[savedActive] : -1;
      return {
        tabs: tabs,
        activeIndex: activeIndex,
        at: typeof parsed.at === 'number' && isFinite(parsed.at) ? parsed.at : 0
      };
    } catch (err) {
      return null;
    }
  }

  function getSession() {
    if (!load().features.sessionRestore) return null;
    return parseSession();
  }

  /* The one stored form of a saved session: the active place
   * clamped to the tabs stored, -1 when none was active. */
  function sessionText(tabs, activeIndex, at) {
    return JSON.stringify({
      tabs: tabs,
      activeIndex: typeof activeIndex === 'number' && activeIndex >= 0
        ? Math.min(tabs.length - 1, Math.floor(activeIndex))
        : -1,
      at: at || Date.now()
    });
  }

  /* Storable tabs the last saveSession dropped at the
   * MAX_TABS cap (the unopened remainder rides last, so it is
   * what the cap cuts): the shell warns once while this
   * stands, instead of the remainder vanishing silently. */
  var sessionSaveDropped = 0;

  /* The saved session is one value for the whole browser
   * profile, not one per shell window: with several shells
   * open, the shell that saves last replaces the whole session
   * with its own tabs, and the other shells' tabs are not
   * merged in - merging would resurrect tabs a shell closed,
   * since a save cannot tell a closed tab from another
   * shell's open one. True only when the session reached
   * localStorage; false when session restore is off, the stored
   * session is unreadable, no tab could be stored, or the
   * write landed in memory alone. */
  function saveSession(tabs, activeIndex) {
    if (!load().features.sessionRestore) return false;
    /* Refused whole, the empty-session deletion included: the
     * shell saves as tabs change, and none of those saves may
     * overwrite (or delete) an unreadable saved session. */
    if (listBlocked('sessionRestore')) return false;
    var clean = [];
    var cleanActive = -1;
    var dropped = 0;
    (tabs || []).forEach(function (item, index) {
      if (!item) return;
      var url = storableUrl(item.url);
      if (!url) return;
      var entry = sessionEntry(item, url);
      if (!entry) return;
      if (clean.length >= C.MAX_TABS) { dropped++; return; }
      if (index === activeIndex) cleanActive = clean.length;
      clean.push(entry);
    });
    sessionSaveDropped = dropped;
    /* Announced like every other list write: a write that never
     * reached storage fires no storage event in the History
     * page, and the shell forwards this notice to it instead
     * (container.js settingsChanged). */
    if (!clean.length) {
      Persistence.removeKey(LIST_KEYS.sessionRestore);
      notify();
      return false;
    }
    /* The shell saves on every tab update, most of which (sound,
     * loading, a title the stored form cleans to the same text)
     * change nothing the session holds. A save whose stored
     * form already stands keeps its saved-at time, so the text
     * is the text already stored and the write itself is
     * skipped (persistence.js writeKey); a changed session is
     * written with a fresh time, as before. */
    var standing = parseSession();
    var unchanged = standing &&
      standing.activeIndex === cleanActive &&
      JSON.stringify(standing.tabs) === JSON.stringify(clean);
    var landed = Persistence.writeKey(
      LIST_KEYS.sessionRestore,
      sessionText(clean, cleanActive, unchanged ? standing.at : 0));
    notify();
    return landed;
  }

  function clearSession() {
    if (loadError() || listBlocked('sessionRestore')) return false;
    var landed = Persistence.removeKey(LIST_KEYS.sessionRestore);
    notify();
    return landed;
  }

  /* True only when the session reached localStorage. */
  function writeSession(session) {
    var landed;
    if (!session || !session.tabs.length) {
      landed = Persistence.removeKey(LIST_KEYS.sessionRestore);
    } else {
      landed = Persistence.writeKey(LIST_KEYS.sessionRestore,
        sessionText(session.tabs, session.activeIndex, session.at));
    }
    notify();
    return landed;
  }

  /* Removes the one saved-session tab at `index` (the History
   * page's delete), keeping the active tab the same tab where it
   * can. Returns the removed tab, or null when nothing was
   * removed - no such tab, session restore is off, or the
   * stored session is unreadable (listBlocked: writing the readable
   * projection back would drop the unreadable rest). */
  function removeSessionTab(index) {
    if (!load().features.sessionRestore) return null;
    if (listBlocked('sessionRestore')) return null;
    var session = getSession();
    if (!session || index < 0 || index >= session.tabs.length) return null;
    var removed = session.tabs[index];
    var tabs = session.tabs.filter(function (_t, i) { return i !== index; });
    var activeIndex = session.activeIndex;
    if (index < activeIndex) activeIndex--;
    if (activeIndex >= tabs.length) activeIndex = tabs.length - 1;
    removed.persisted = writeSession(tabs.length ? {
      tabs: tabs,
      activeIndex: activeIndex,
      at: session.at
    } : null);
    return removed;
  }

  /* Puts a removed saved-session tab back at its index (its undo),
   * against the session as it now stands - the shell keeps saving
   * it as tabs change, and those changes are not the undo's to
   * revert. `wasActive` names the removed tab as the one that was
   * active when saved. The outcomes are restoreBookmark's three:
   * 'restored', 'restored-unsaved' in this window's memory only,
   * or null when it could not be put back. */
  function restoreSessionTab(entry, index, wasActive) {
    if (!load().features.sessionRestore || !entry) return null;
    if (listBlocked('sessionRestore')) return null;
    var clean = storableUrl(entry.url);
    if (!clean) return null;
    var session = getSession();
    var tabs = session ? session.tabs.slice() : [];
    if (tabs.length >= C.MAX_TABS) return null;
    var at = typeof index === 'number' && isFinite(index)
      ? Math.max(0, Math.min(tabs.length, Math.floor(index))) : tabs.length;
    var restored = sessionEntry(entry, clean);
    if (!restored) return null;
    tabs.splice(at, 0, restored);
    var activeIndex = session ? session.activeIndex : -1;
    if (wasActive) activeIndex = at;
    else if (at <= activeIndex) activeIndex++;
    return writeSession({
      tabs: tabs,
      activeIndex: activeIndex,
      at: session ? session.at : Date.now()
    }) ? 'restored' : 'restored-unsaved';
  }

  /* One list's stored data alone, for an undo that touches only
   * that list (clearing it, turning session restore off): restoring it
   * merges the snapshot back into what stands now instead of
   * rolling every setting and list back to when it was taken, so
   * changes made while the undo was offered survive it. Entries
   * recorded since stay first; snapshot entries already present
   * again are not duplicated. */
  function snapshotFeature(feature) {
    if (LISTS.indexOf(feature) === -1) return null;
    if (feature === 'bookmarks') return { feature: feature, list: getBookmarkNodes() };
    if (feature === 'closedTabs') return { feature: feature, list: getClosedTabs() };
    if (feature === 'downloads') return { feature: feature, list: getDownloads() };
    return { feature: feature, session: getSession() };
  }

  /* Returns { restored, missing }: how many of the snapshot's
   * entries stand in the list again - put back here, or already
   * present again, which is not a failure - and how many could
   * not be put back (the list filled meanwhile, or session
   * restore is off and this restore does not turn it on), so
   * the undo that asked can say so instead of silently
   * consuming itself. Null when the snapshot names no list.
   * `turnOn` is the session-restore undo's alone: the other
   * lists have no switch to turn back on. */
  function restoreFeature(snapshot, turnOn) {
    if (!snapshot || LISTS.indexOf(snapshot.feature) === -1) {
      return null;
    }
    var feature = snapshot.feature;
    var total = feature === 'sessionRestore'
      ? (snapshot.session ? snapshot.session.tabs.length : 0)
      : (snapshot.list || []).length;
    /* Merging over an unreadable settings value, or opening the
     * session gate over one, would replace standing data the
     * user has not chosen to discard. */
    if (loadError()) {
      return { restored: 0, missing: total, persisted: false };
    }
    if (feature === 'sessionRestore' && !turnOn &&
        !load().features.sessionRestore) {
      return { restored: 0, missing: total, persisted: false };
    }
    var missing = total;
    var result = transact([C.SETTINGS_KEY, LIST_KEYS[feature]],
      function () {
        var landed = true;
        if (feature === 'sessionRestore' && turnOn &&
            !load().features.sessionRestore) {
          /* The session goes in before the gate opens
           * (setSessionRestore's order in reverse), and the
           * transaction announces the whole. */
          var written = writeFeatureData(feature, snapshot, true);
          missing = written.missing;
          if (!written.landed) landed = false;
          var s = load();
          s.features.sessionRestore = true;
          var saved = save(s);
          if (!saved || !saved.persisted) landed = false;
        } else {
          var merged = writeFeatureData(feature, snapshot, false);
          missing = merged.missing;
          if (!merged.landed) landed = false;
        }
        notify();
        return landed;
      });
    if (!result.applied) {
      return { restored: 0, missing: total, persisted: false };
    }
    return { restored: total - missing, missing: missing,
      persisted: result.persisted };
  }

  /* Merges a list snapshot into the stored data, and returns
   * { missing, landed }: how many snapshot entries could not
   * be put back, and whether the write reached localStorage.
   * `gateShut` is the session-restore undo's alone: while its
   * gate is still shut the merged session is written directly
   * and the caller opens the gate in the same batch. */
  function writeFeatureData(feature, snapshot, gateShut) {
    if (!gateShut && listBlocked(feature)) {
      /* Merging into an unreadable value would overwrite it:
       * every snapshot entry is missing, and nothing is written.
       * Under a shut gate the value is stale by definition and
       * the merge replaces it, as a manual turn-on clears it. */
      return {
        missing: feature === 'sessionRestore'
          ? (snapshot.session ? snapshot.session.tabs.length : 0)
          : (snapshot.list || []).length,
        landed: true
      };
    }
    function put(list) {
      return writeList(feature, list);
    }
    if (feature === 'sessionRestore') {
      var current = gateShut ? null : getSession();
      var saved = snapshot.session;
      if (!saved) {
        /* No session in the snapshot: a stale one under the shut
         * gate must not come back when the caller opens it. */
        return {
          missing: 0,
          landed: !gateShut ||
            Persistence.removeKey(LIST_KEYS.sessionRestore)
        };
      }
      if (!current) {
        return {
          missing: 0,
          landed: gateShut
            ? Persistence.writeKey(LIST_KEYS.sessionRestore,
              sessionText(saved.tabs, saved.activeIndex, saved.at))
            : writeSession(saved)
        };
      }
      /* Merge without duplicating what already stands, as the
       * other lists merge: a saved tab identical to a standing one
       * (address, title, pin and sandbox restrictions) is that
       * tab again, counted with multiplicity so two identical
       * tabs in each still merge to two, not four and not one.
       * A standing tab under other restrictions (or none) is not
       * the restricted tab restored, so the restricted one is
       * put back beside it. */
      function tabKey(tab) {
        return JSON.stringify([tab.url, tab.title, !!tab.pinned,
          tab.sandboxRestrictions || null]);
      }
      var standingTabs = Object.create(null);
      current.tabs.forEach(function (tab) {
        var key = tabKey(tab);
        standingTabs[key] = (standingTabs[key] || 0) + 1;
      });
      var tabs = current.tabs.slice();
      var missing = 0;
      saved.tabs.forEach(function (tab) {
        var key = tabKey(tab);
        /* Already standing is restored, cap or no cap. */
        if (standingTabs[key]) { standingTabs[key]--; return; }
        if (tabs.length >= C.MAX_TABS) { missing++; return; }
        tabs.push(tab);
      });
      return {
        missing: missing,
        landed: writeSession({ tabs: tabs,
          activeIndex: current.activeIndex, at: current.at })
      };
    }
    var caps = {
      bookmarks: MAX_BOOKMARKS,
      closedTabs: MAX_CLOSED_TABS,
      downloads: MAX_DOWNLOADS
    };
    var identity = feature === 'downloads'
      ? function (entry) { return entry.id; }
      : feature === 'bookmarks'
        ? function (entry) {
            return entry.folder ? 'folder:' + entry.id
              : 'url:' + entry.url;
          }
        : function (entry) { return entry.url; };
    var present = Object.create(null);
    var merged = [];
    var standing = feature === 'bookmarks' ? getBookmarkNodes()
      : feature === 'closedTabs' ? getClosedTabs() : getDownloads();
    standing.forEach(function (entry) {
      var key = identity(entry);
      if (!key || present[key] || merged.length >= caps[feature]) return;
      present[key] = entry;
      merged.push(entry);
    });
    var listMissing = 0;
    (snapshot.list || []).forEach(function (entry) {
      var key = identity(entry);
      /* Already standing is restored, cap or no cap, only
       * when the entry standing is this one in content, its
       * recording time aside - the single restores' rule
       * (restoreBookmark): a bookmark under another title, a
       * closed tab under another title or other sandbox
       * restrictions (or none), a download id over another
       * entry's content, is not the entry restored, and the
       * list holds one entry per identity, so it counts
       * missing rather than standing beside it or being
       * reported restored. */
      if (key && present[key]) {
        var standingEntry = present[key];
        var sameContent = feature === 'downloads'
          ? standingEntry.filename === entry.filename &&
            standingEntry.url === entry.url &&
            standingEntry.source === entry.source
          : standingEntry.title === entry.title &&
            (feature !== 'bookmarks' ||
              (!!standingEntry.folder === !!entry.folder &&
               (standingEntry.parent || null) ===
                 (entry.parent || null))) &&
            (feature !== 'closedTabs' ||
              JSON.stringify(
                standingEntry.sandboxRestrictions || null) ===
              JSON.stringify(entry.sandboxRestrictions || null));
        if (!sameContent) listMissing++;
        return;
      }
      if (!key || merged.length >= caps[feature]) { listMissing++; return; }
      present[key] = true;
      merged.push(entry);
    });
    if (feature === 'bookmarks') {
      /* A restored entry whose folder did not come back
       * with it - the cap took the child first, as the flat
       * order can name a child before its folder - stands
       * at the root, as a single restore puts it there.
       * Written with its parent naming no folder, the whole
       * list would read damaged and refuse every change. */
      var mergedFolders = Object.create(null);
      merged.forEach(function (entry) {
        if (entry.folder) mergedFolders[entry.id] = true;
      });
      merged = merged.map(function (entry) {
        if (!entry.parent || mergedFolders[entry.parent]) {
          return entry;
        }
        var rooted = Object.assign({}, entry);
        delete rooted.parent;
        return rooted;
      });
    }
    return { missing: listMissing, landed: put(merged) };
  }


  /* ------------------------------------------- export, import, snapshots */

  /* How many readable entries stand in storage for one list. */
  function readableCount(feature) {
    if (feature === 'bookmarks') return parseBookmarkNodes().length;
    if (feature === 'closedTabs') return parseList(feature, MAX_CLOSED_TABS).length;
    if (feature === 'downloads') return parseDownloads().length;
    var session = parseSession();
    return session ? session.tabs.length : 0;
  }

  /* Lists holding standing data - readable entries, or an
   * unreadable value - while the settings value is unreadable.
   * The defaults an export or a discard then saves keep session
   * restore on, so a standing session is kept as live data
   * instead of becoming stale under a shut gate for the next
   * turn-on to clear. */
  function standingLists() {
    return LISTS.filter(function (feature) {
      return readableCount(feature) > 0 ||
        unreadableList(feature) !== null ||
        listAccessUnreadable(feature);
    });
  }

  function templateHasCredentials(template) {
    var authority = String(template || '')
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#\\]/)[0];
    return authority.indexOf('@') !== -1;
  }

  /* Everything the user saved, in one object: the settings and
   * every saved list (the session only while session restore is
   * on). A custom engine whose search
   * URL carries credentials is left out of an export file (the
   * credential would travel with the file); an undo snapshot held in
   * memory keeps it, so Undo restores exactly what was there.
   *
   * While the settings value is unreadable the session-restore
   * switch is unknown, not off: the readable lists are included
   * under the defaults in use (session restore on, so a standing
   * session is kept), and the export is flagged
   * settingsUnreadable so the page warns that the file holds the
   * defaults in use, not the unreadable value. An undo
   * snapshot also holds the unreadable value itself
   * (unreadableSettings), so undoing a reset or import puts it
   * and the readable lists back exactly; the export never
   * carries it. */
  function snapshotData(forExport) {
    var problem = loadError();
    var loaded = load();
    var settings = JSON.parse(JSON.stringify(loaded));
    var excludedEngines = 0;
    if (forExport) {
      settings.search.customEngines = settings.search.customEngines
        .filter(function (engine) {
          if (!templateHasCredentials(engine.template)) return true;
          excludedEngines++;
          return false;
        });
      if (!Schema.engineExists(settings, settings.search.defaultEngineId)) {
        settings.search.defaultEngineId = Schema.DEFAULT_ENGINE_ID;
      }
    }
    var session = settings.features.sessionRestore ? parseSession() : null;
    /* Features whose stored value cannot be read as a list: the
     * export (and an undo snapshot) holds no entries for them,
     * and the counts shown must say so instead of reporting an
     * empty list. The unreadable values themselves stay stored;
     * only discarding them in Settings removes them. */
    var unreadableLists = LISTS.filter(function (feature) {
      return listBlocked(feature);
    });
    return {
      format: 'yoroxy-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: settings,
      bookmarks: parseBookmarkNodes(),
      closedTabs: parseList('closedTabs', MAX_CLOSED_TABS),
      downloads: parseDownloads(),
      session: session
        ? { tabs: session.tabs, activeIndex: session.activeIndex, at: session.at }
        : null,
      excludedEngines: excludedEngines,
      unreadableLists: unreadableLists,
      settingsUnreadable: !!problem,
      unreadableSettings: !forExport && problem &&
          problem !== 'unreadable'
        ? Persistence.readRaw() : null
    };
  }

  function exportData() {
    return snapshotData(true);
  }

  /* Import adjustments: every place the file's stated form is
   * not stored as stated but normalised, merged, shortened or
   * dropped instead of refused, counted by kind so the import
   * confirmation can name them instead of passing silently. */
  function bumpAdjustment(adjustments, kind, by) {
    adjustments[kind] = (adjustments[kind] || 0) + (by || 1);
  }

  function countUnknownFields(obj, known, adjustments) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    Object.keys(obj).forEach(function (key) {
      if (known.indexOf(key) === -1) {
        bumpAdjustment(adjustments, 'unknownFields');
      }
    });
  }

  function adjustedTitle(rawTitle, url, adjustments) {
    var title = cleanTitle(rawTitle, url);
    if (rawTitle !== undefined && title !== rawTitle) {
      bumpAdjustment(adjustments, 'adjustedTitles');
    }
    return title;
  }

  function adjustedAt(rawAt, adjustments) {
    var at = typeof rawAt === 'number' && isFinite(rawAt) && rawAt > 0
      ? Math.floor(rawAt) : 0;
    if (rawAt !== undefined && at !== rawAt) {
      bumpAdjustment(adjustments, 'adjustedTimes');
    }
    return at;
  }

  function cleanEntryList(value, cap, label, errors, adjustments,
      allowRestrictions) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      errors.push(label + ' must be a list.');
      return [];
    }
    if (value.length > cap) {
      errors.push(label + ' holds more than ' + cap + ' entries.');
      return [];
    }
    var out = [];
    var seen = Object.create(null);
    value.forEach(function (item, i) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(label + ' entry ' + (i + 1) + ' is not an object.');
        return;
      }
      var url = storableUrl(item.url);
      if (!url) {
        errors.push(label + ' entry ' + (i + 1) +
          ' has no usable address (http/https, no credentials, at most ' +
          C.MAX_STORED_URL + ' characters as stored).');
        return;
      }
      countUnknownFields(item, allowRestrictions
        ? ['url', 'title', 'at', 'sandboxRestrictions']
        : ['url', 'title', 'at'], adjustments);
      var restrictions = allowRestrictions
        ? cleanSandboxRestrictions(item.sandboxRestrictions) : null;
      if (restrictions === false) {
        errors.push(label + ' entry ' + (i + 1) +
          ' carries sandbox restrictions in a form this ' +
          'version does not write.');
        return;
      }
      if (url !== item.url) {
        bumpAdjustment(adjustments, 'normalizedAddresses');
      }
      if (seen[url]) {
        /* A duplicate is one entry, as stored - counted, so the
         * confirmation names the merge. */
        bumpAdjustment(adjustments, 'duplicateEntries');
        return;
      }
      seen[url] = true;
      var entry = {
        url: url,
        title: adjustedTitle(item.title, url, adjustments),
        at: adjustedAt(item.at, adjustments)
      };
      if (restrictions) entry.sandboxRestrictions = restrictions;
      out.push(entry);
    });
    return out;
  }

  /* An import's bookmarks: the tree as stored, folders and
   * parents included; a list from before folders is root
   * bookmarks and imports as it stands. A parent naming no
   * folder in the list, a folder cycle, a repeated folder id
   * or address are errors, as a duplicate address merging is
   * counted for the other lists. */
  function cleanBookmarkList(value, errors, adjustments) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      errors.push('Bookmarks must be a list.');
      return [];
    }
    if (value.length > MAX_BOOKMARKS) {
      errors.push('Bookmarks holds more than ' + MAX_BOOKMARKS +
        ' entries.');
      return [];
    }
    var out = [];
    var seenUrls = Object.create(null);
    var seenFolders = Object.create(null);
    value.forEach(function (item, i) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push('Bookmarks entry ' + (i + 1) + ' is not an object.');
        return;
      }
      countUnknownFields(item,
        ['url', 'title', 'at', 'parent', 'id', 'folder'], adjustments);
      var parent = item.parent === undefined ? undefined : item.parent;
      if (parent !== undefined && !validFolderId(parent)) {
        errors.push('Bookmarks entry ' + (i + 1) +
          ' names a folder that is not in the list.');
        return;
      }
      if (item.folder === true) {
        if (item.url !== undefined) {
          errors.push('Bookmarks entry ' + (i + 1) +
            ' is a folder carrying an address.');
          return;
        }
        if (!validFolderId(item.id)) {
          errors.push('Bookmarks entry ' + (i + 1) +
            ' is a folder with no usable id.');
          return;
        }
        if (seenFolders[item.id]) {
          bumpAdjustment(adjustments, 'duplicateEntries');
          return;
        }
        seenFolders[item.id] = true;
        var folder = { id: item.id, folder: true,
          title: cleanFolderTitle(item.title),
          at: adjustedAt(item.at, adjustments) };
        if (item.title !== undefined && folder.title !== item.title) {
          bumpAdjustment(adjustments, 'adjustedTitles');
        }
        if (parent) folder.parent = parent;
        out.push(folder);
        return;
      }
      if (item.folder !== undefined || item.id !== undefined) {
        errors.push('Bookmarks entry ' + (i + 1) +
          ' is a bookmark carrying a folder id or flag.');
        return;
      }
      var url = storableUrl(item.url);
      if (!url) {
        errors.push('Bookmarks entry ' + (i + 1) +
          ' has no usable address (http/https, no credentials, at most ' +
          C.MAX_STORED_URL + ' characters as stored).');
        return;
      }
      if (url !== item.url) {
        bumpAdjustment(adjustments, 'normalizedAddresses');
      }
      if (seenUrls[url]) {
        bumpAdjustment(adjustments, 'duplicateEntries');
        return;
      }
      seenUrls[url] = true;
      var entry = { url: url,
        title: adjustedTitle(item.title, url, adjustments),
        at: adjustedAt(item.at, adjustments) };
      if (parent) entry.parent = parent;
      out.push(entry);
    });
    if (bookmarkNodesDamaged(out)) {
      errors.push('Bookmarks folders do not form a tree ' +
        '(a parent is missing, or folders contain each other).');
      return [];
    }
    return out;
  }

  /*
   * Checks an import file's object and returns the normalised data
   * it would restore, without restoring anything: the Settings page
   * shows the counts and asks first. A stated tab layout, theme,
   * session-restore switch, search object, default
   * engine or custom engine that the schema would not store as
   * stated is an error naming it, except a credential-bearing
   * engine template (and a default naming that engine) and the
   * permission entries that do not remain as separate entries
   * (duplicates merge into one grant; expired, invalid or
   * over-cap entries are left out), which are counted as
   * excludedPermissions. Nothing stated in those fields is
   * silently clamped, defaulted or dropped. The lenient
   * normalisations the list and engine entries do get - unknown
   * fields dropped, addresses normalised, duplicates merged,
   * titles and file names trimmed or shortened, times and the
   * active place adjusted, a download address or id replaced,
   * a saved session for a switch the file leaves off dropped,
   * and a default naming an excluded engine falling back - are
   * counted in adjustments by kind, for the confirmation to
   * name. A setting the file does not state takes its default,
   * and a permission entry with no expiry is given the 90 days
   * an "Always allow" is stored for - an import never creates
   * a grant with no expiry - and both are counted the same
   * way. This strictness is the import boundary only: settings
   * already stored are still sanitised leniently when read
   * (schema.js sanitize), never refused. A saved session for a
   * switch the file leaves off is not restored (nothing is
   * stored for it while it is off). Settings keys this version
   * does not know - a maximum-tabs value, a switch for a list
   * that has none - are counted as unknown fields and dropped,
   * as any unknown field is.
   */
  function validateImport(data) {
    var errors = [];
    var adjustments = {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, errors: ['The file does not contain a Yoroxy export object.'] };
    }
    if (data.format !== 'yoroxy-export') {
      errors.push('The file is not a Yoroxy export (format is not "yoroxy-export").');
    }
    if (data.version !== 1) {
      errors.push('Export version ' + String(data.version) + ' is not supported.');
    }
    countUnknownFields(data, ['format', 'version', 'exportedAt',
      'settings', 'bookmarks', 'closedTabs', 'downloads', 'session',
      'excludedEngines', 'unreadableLists',
      'settingsUnreadable'],
      adjustments);
    var raw = data.settings;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push('The export has no settings object.');
      raw = {};
    }
    countUnknownFields(raw, Schema.SETTINGS_KEYS, adjustments);
    countUnknownFields(raw.features, ['sessionRestore'], adjustments);
    countUnknownFields(raw.search, ['defaultEngineId',
      'customEngines'], adjustments);
    if (raw.tabLayout !== undefined && Schema.LAYOUTS.indexOf(raw.tabLayout) === -1) {
      errors.push('Tab layout "' + String(raw.tabLayout) + '" is not known.');
    }
    if (raw.theme !== undefined && Schema.THEMES.indexOf(raw.theme) === -1) {
      errors.push('Theme "' + String(raw.theme) + '" is not known.');
    }
    if (raw.features !== undefined &&
        (!raw.features || typeof raw.features !== 'object' ||
          Array.isArray(raw.features))) {
      errors.push('Features must be an object.');
    } else if (raw.features !== undefined &&
        raw.features.sessionRestore !== undefined &&
        typeof raw.features.sessionRestore !== 'boolean') {
      errors.push('Feature "sessionRestore" must be true or false.');
    }
    if (raw.search !== undefined &&
        (!raw.search || typeof raw.search !== 'object' ||
          Array.isArray(raw.search))) {
      errors.push('Search settings must be an object.');
    }
    var excludedEngines = 0;
    var excludedEngineIds = [];
    var search = raw.search && typeof raw.search === 'object' &&
      !Array.isArray(raw.search) ? raw.search : {};
    var enginesIn = Array.isArray(search.customEngines)
      ? search.customEngines : [];
    if (search.customEngines !== undefined && !Array.isArray(search.customEngines)) {
      errors.push('Custom search engines must be a list.');
    }
    if (enginesIn.length > C.MAX_CUSTOM_ENGINES) {
      errors.push('More than ' + C.MAX_CUSTOM_ENGINES + ' custom search engines.');
    }
    var engines = [];
    /* Scanned only as far as sanitize scans (over the engine
     * cap the file is refused above anyway): a file naming
     * hundreds of thousands of engines is not walked whole. */
    enginesIn.slice(0, Schema.MAX_SCANNED_ENGINES)
      .forEach(function (engine, i) {
      if (!engine || typeof engine !== 'object' || Array.isArray(engine) ||
          typeof engine.name !== 'string' || typeof engine.template !== 'string') {
        errors.push('Custom search engine ' + (i + 1) + ' is not complete.');
        return;
      }
      countUnknownFields(engine, ['id', 'name', 'template'],
        adjustments);
      if (engine.name.trim() !== engine.name) {
        bumpAdjustment(adjustments, 'trimmedEngineValues');
      }
      if (engine.template.trim() !== engine.template) {
        bumpAdjustment(adjustments, 'trimmedEngineValues');
      }
      if (templateHasCredentials(engine.template)) {
        excludedEngines++;
        if (typeof engine.id === 'string') excludedEngineIds.push(engine.id);
        return;
      }
      engines.push(engine);
    });
    /* A setting the file does not state takes its default:
     * counted by the setting, so the confirmation names how
     * much of what stands after the import the file never
     * stated. A whole missing object counts its settings. */
    ['tabLayout', 'theme'].forEach(function (key) {
      if (raw[key] === undefined) {
        bumpAdjustment(adjustments, 'defaultedSettings');
      }
    });
    if (raw.features === undefined ||
        (raw.features && typeof raw.features === 'object' &&
          !Array.isArray(raw.features) &&
          raw.features.sessionRestore === undefined)) {
      bumpAdjustment(adjustments, 'defaultedSettings');
    }
    if (raw.search === undefined) {
      bumpAdjustment(adjustments, 'defaultedSettings', 2);
    } else if (raw.search && typeof raw.search === 'object' &&
        !Array.isArray(raw.search)) {
      ['defaultEngineId', 'customEngines'].forEach(function (key) {
        if (raw.search[key] === undefined) {
          bumpAdjustment(adjustments, 'defaultedSettings');
        }
      });
    }
    if (raw.permissions === undefined) {
      bumpAdjustment(adjustments, 'defaultedSettings');
    }
    /* A permission entry with no expiry would stand for good,
     * past the 90 days an "Always allow" is given for: the
     * import gives it that expiry, counted below for the
     * entries that remain. The file's own objects are not
     * touched. */
    var permissionsInput = raw.permissions;
    if (Array.isArray(raw.permissions)) {
      var importExpiry = Date.now() + Schema.PERMISSION_TTL_MS;
      /* Only the entries sanitize examines: the rest are
       * excluded whole, counted arithmetically below from the
       * stated length, never walked. */
      permissionsInput = raw.permissions
        .slice(0, Schema.MAX_SCANNED_PERMISSIONS)
        .map(function (grant) {
        if (!grant || typeof grant !== 'object' ||
            Array.isArray(grant) || grant.expiresAt !== undefined) {
          return grant;
        }
        var given = {};
        Object.keys(grant).forEach(function (key) {
          given[key] = grant[key];
        });
        given.expiresAt = importExpiry;
        return given;
      });
    }
    var settingsInput = {
      tabLayout: raw.tabLayout,
      theme: raw.theme,
      features: raw.features,
      search: { defaultEngineId: search.defaultEngineId, customEngines: engines },
      permissions: permissionsInput
    };
    var settings = Schema.sanitize(settingsInput);
    if (search.defaultEngineId !== undefined &&
        (typeof search.defaultEngineId !== 'string' ||
          (!Schema.engineExists(settings, search.defaultEngineId) &&
            excludedEngineIds.indexOf(search.defaultEngineId) === -1))) {
      errors.push('Default search engine "' +
        String(search.defaultEngineId) + '" is not known.');
    }
    if (excludedEngineIds.indexOf(search.defaultEngineId) !== -1) {
      /* The stated default is the excluded engine: the import
       * falls back to the built-in default, and the confirmation
       * names that instead of the default silently moving. */
      bumpAdjustment(adjustments, 'defaultEngineFallback');
    }
    /* An engine the schema dropped (bad id, name or template, a
     * duplicate) is named as an error rather than silently lost. */
    if (engines.length !== settings.search.customEngines.length) {
      errors.push('Some custom search engines are not valid (id, name or search URL).');
    }
    var permissionsIn = Array.isArray(raw.permissions) ? raw.permissions.length : 0;
    if (raw.permissions !== undefined && !Array.isArray(raw.permissions)) {
      errors.push('Site permissions must be a list.');
    }
    var excludedPermissions = Math.max(0,
      permissionsIn - settings.permissions.length);
    if (Array.isArray(raw.permissions)) {
      var surviving = Object.create(null);
      settings.permissions.forEach(function (g) {
        surviving[Y.permissionDetail.identityKey(
          g.origin, g.feature, g.detail || null)] = true;
      });
      var counted = Object.create(null);
      /* The same scanned range sanitize kept entries from, so
       * every surviving grant's stated form is counted here;
       * entries past it stand excluded whole above, their
       * unknown fields with them, and are not walked. */
      raw.permissions.slice(0, Schema.MAX_SCANNED_PERMISSIONS)
        .forEach(function (grant) {
        if (!grant || typeof grant !== 'object' ||
            Array.isArray(grant)) return;
        var detail = Y.permissionDetail.normalize(
          grant.detail === undefined ? null : grant.detail,
          [grant.feature]);
        var key = detail === undefined ? null
          : Y.permissionDetail.identityKey(
            grant.origin, grant.feature, detail);
        /* Adjustments are named for entries that remain, once
         * each: duplicates of a grant collapse to the one entry
         * that stands, so only its first stated form is counted
         * - counting every duplicate would name adjustments to
         * grants that will not stand, many times over. An entry
         * left out whole is already counted in
         * excludedPermissions, and naming an adjustment to it
         * as well would describe a grant that will not stand. */
        if (key && surviving[key]) {
          if (counted[key]) return;
          counted[key] = true;
        }
        countUnknownFields(grant,
          ['origin', 'feature', 'detail', 'expiresAt'], adjustments);
        if (!key || !surviving[key]) return;
        if (grant.expiresAt === undefined) {
          bumpAdjustment(adjustments, 'givenExpiries');
        } else if (typeof grant.expiresAt === 'number' &&
            grant.expiresAt > Date.now() + Schema.PERMISSION_TTL_MS) {
          bumpAdjustment(adjustments, 'clampedExpiries');
        } else if (typeof grant.expiresAt === 'number' &&
            isFinite(grant.expiresAt) &&
            Math.floor(grant.expiresAt) !== grant.expiresAt) {
          bumpAdjustment(adjustments, 'adjustedExpiries');
        }
        if (grant.detail && typeof grant.detail === 'object' &&
            !Array.isArray(grant.detail)) {
          if (!Object.keys(grant.detail).length) {
            /* An empty detail is no detail: the grant that
             * remains covers the form of the feature with no
             * detail, not a form the file named. */
            bumpAdjustment(adjustments, 'emptyPermissionDetails');
          } else if (detail) {
            /* A detail list is stored sorted, deduplicated,
             * and an XR list the file omits is filled empty:
             * the stored detail is not the stated one. */
            var listAdjusted = Object.keys(detail).some(function (key) {
              return Array.isArray(detail[key]) &&
                JSON.stringify(grant.detail[key]) !==
                  JSON.stringify(detail[key]);
            });
            if (listAdjusted) {
              bumpAdjustment(adjustments, 'adjustedPermissionDetails');
            }
          }
        }
      });
    }
    var bookmarks = cleanBookmarkList(data.bookmarks, errors,
      adjustments);
    var closedTabs = cleanEntryList(data.closedTabs, MAX_CLOSED_TABS,
      'Closed tabs', errors, adjustments, true);
    var downloads = [];
    if (data.downloads !== undefined) {
      if (!Array.isArray(data.downloads)) {
        errors.push('Downloads must be a list.');
      } else if (data.downloads.length > MAX_DOWNLOADS) {
        errors.push('Downloads holds more than ' + MAX_DOWNLOADS + ' entries.');
      } else {
        data.downloads.forEach(function (item, i) {
          var entry = cleanDownload(item);
          if (!entry) {
            errors.push('Downloads entry ' + (i + 1) +
              ' is not in the expected form.');
            return;
          }
          countUnknownFields(item,
            ['id', 'filename', 'url', 'source', 'at'], adjustments);
          if (item.url && !entry.url) {
            bumpAdjustment(adjustments, 'droppedDownloadAddresses');
          } else if (item.url && entry.url !== item.url) {
            bumpAdjustment(adjustments, 'normalizedAddresses');
          }
          if (item.filename !== undefined &&
              entry.filename !== item.filename) {
            bumpAdjustment(adjustments, 'adjustedDownloadNames');
          }
          if (item.source !== undefined &&
              entry.source !== item.source) {
            bumpAdjustment(adjustments, 'adjustedDownloadSources');
          }
          if (item.at !== undefined && entry.at !== item.at) {
            bumpAdjustment(adjustments, 'adjustedTimes');
          }
          downloads.push(entry);
        });
        /* An id the file repeats, or omits, is not an identity two
         * entries can share once stored: those entries get a fresh
         * one, as a recorded download does. */
        var downloadIdsBefore = downloads.map(function (entry) {
          return entry.id;
        });
        uniqueDownloadIds(downloads, function () {
          return newDownloadId();
        });
        downloads.forEach(function (entry, i) {
          if (entry.id !== downloadIdsBefore[i]) {
            bumpAdjustment(adjustments, 'reissuedDownloadIds');
          }
        });
      }
    }
    var session = null;
    if (data.session !== undefined && data.session !== null) {
      if (typeof data.session !== 'object' || Array.isArray(data.session) ||
          !Array.isArray(data.session.tabs)) {
        errors.push('The saved session is not in the expected form.');
      } else if (data.session.tabs.length > C.MAX_TABS) {
        errors.push('The saved session holds more than ' + C.MAX_TABS + ' tabs.');
      } else {
        countUnknownFields(data.session,
          ['tabs', 'activeIndex', 'at'], adjustments);
        var tabs = [];
        data.session.tabs.forEach(function (item, i) {
          var url = item && storableUrl(item.url);
          if (!url) {
            errors.push('Saved session tab ' + (i + 1) +
              ' has no usable address (http/https, no credentials, ' +
              'at most ' + C.MAX_STORED_URL +
              ' characters as stored).');
            return;
          }
          countUnknownFields(item,
            ['url', 'title', 'pinned', 'sandboxRestrictions'],
            adjustments);
          var restrictions = cleanSandboxRestrictions(
            item.sandboxRestrictions);
          if (restrictions === false) {
            errors.push('Saved session tab ' + (i + 1) +
              ' carries sandbox restrictions in a form this ' +
              'version does not write.');
            return;
          }
          if (url !== item.url) {
            bumpAdjustment(adjustments, 'normalizedAddresses');
          }
          if (item.pinned !== undefined &&
              typeof item.pinned !== 'boolean') {
            bumpAdjustment(adjustments, 'coercedPins');
          }
          var imported = { url: url,
            title: adjustedTitle(item.title, url, adjustments),
            pinned: !!item.pinned };
          if (restrictions) {
            imported.sandboxRestrictions = restrictions;
          }
          tabs.push(imported);
        });
        if (tabs.length) {
          var activeIndex = typeof data.session.activeIndex === 'number' &&
            isFinite(data.session.activeIndex) &&
            data.session.activeIndex >= 0
            ? Math.min(tabs.length - 1,
                Math.floor(data.session.activeIndex)) : -1;
          if (data.session.activeIndex !== undefined &&
              activeIndex !== data.session.activeIndex) {
            bumpAdjustment(adjustments, 'adjustedActiveIndex');
          }
          session = {
            tabs: tabs,
            activeIndex: activeIndex,
            at: adjustedAt(data.session.at, adjustments)
          };
        } else if (!data.session.tabs.length) {
          bumpAdjustment(adjustments, 'droppedSessions');
        }
      }
    }
    if (errors.length) return { ok: false, errors: errors };
    /* A session the file holds for a switch it leaves off is
     * dropped whole: counted, as every other adjustment is. */
    if (!settings.features.sessionRestore && session) {
      bumpAdjustment(adjustments, 'droppedOffFeatureEntries',
        session.tabs.length);
    }
    return {
      ok: true,
      errors: [],
      excludedEngines: excludedEngines,
      excludedPermissions: excludedPermissions,
      adjustments: adjustments,
      counts: {
        customEngines: settings.search.customEngines.length,
        permissions: settings.permissions.length,
        bookmarks: bookmarks.filter(function (b) {
          return !b.folder;
        }).length,
        bookmarkFolders: bookmarks.filter(function (b) {
          return !!b.folder;
        }).length,
        closedTabs: closedTabs.length,
        downloads: downloads.length,
        sessionTabs: settings.features.sessionRestore && session
          ? session.tabs.length : 0
      },
      data: {
        format: 'yoroxy-export',
        version: 1,
        settings: settings,
        bookmarks: bookmarks,
        closedTabs: closedTabs,
        downloads: downloads,
        session: settings.features.sessionRestore ? session : null
      }
    };
  }

  /* Restores a snapshot or a validated import whole. The settings
   * value is the gate for the saved session: a session the
   * restore turns on is written (or a stale one cleared) before
   * the gate opens, and one it turns off is deleted after the
   * gate shuts; the other lists are written after the new
   * settings, so no frame reading through the store sees new
   * settings over old lists or the reverse. This frame's
   * listeners are told once, at the end. No session is kept
   * when session restore ends off.
   * The settings are sanitised as read. A snapshot of an
   * unreadable state instead puts the
   * readable lists back first and the unreadable value itself
   * last, restoring the state the reset or import replaced. */
  /* Returns the transaction result (transact): applied and
   * persisted, applied in this window only, rolled back whole
   * when the writes only partly landed, or partial when a
   * rollback could not restore a value that could not be read
   * before. Saved values this version does not know are deleted
   * as part of the whole-state replacement, as reset deletes
   * them; an undo snapshot does not hold them, so they are not
   * restored by undoing an import. */
  function restoreData(data) {
    if (!data || !data.settings) {
      return { applied: false, persisted: false, partial: false };
    }
    var settings = Schema.sanitize(data.settings);
    var unknown = Persistence.unknownKeys(knownStorageKeys());
    var keys = knownStorageKeys().concat(unknown || []);
    return transact(keys, function () {
      var landed = unknown !== null;
      var before = load().features;
      var lists = [
        ['bookmarks', data.bookmarks],
        ['closedTabs', data.closedTabs],
        ['downloads', data.downloads]
      ];
      function putList(feature, list) {
        var ok = Array.isArray(list) && list.length
          ? Persistence.writeKey(LIST_KEYS[feature], JSON.stringify(list))
          : Persistence.removeKey(LIST_KEYS[feature]);
        if (!ok) landed = false;
      }
      function putSession() {
        var ok;
        if ((settings.features.sessionRestore ||
              typeof data.unreadableSettings === 'string') &&
            data.session &&
            Array.isArray(data.session.tabs) && data.session.tabs.length) {
          ok = Persistence.writeKey(LIST_KEYS.sessionRestore,
            sessionText(data.session.tabs, data.session.activeIndex,
              data.session.at));
        } else {
          ok = Persistence.removeKey(LIST_KEYS.sessionRestore);
        }
        if (!ok) landed = false;
      }
      function deleteUnknown() {
        (unknown || []).forEach(function (key) {
          if (!Persistence.removeKey(key)) landed = false;
        });
      }
      if (typeof data.unreadableSettings === 'string') {
        lists.forEach(function (pair) {
          if (pair[1] !== undefined) putList(pair[0], pair[1]);
        });
        if (data.session !== undefined) putSession();
        if (!Persistence.writeRaw(data.unreadableSettings)) {
          landed = false;
        }
        deleteUnknown();
        load();
        notify();
        return landed;
      }
      /* A session gate the restore opens: its session goes in
       * (or a stale one is cleared) before the gate opens, so no
       * frame sees the gate open over the old session. A session
       * the snapshot does not name is left as it is - unless its
       * gate opens, when what stands under the shut gate is
       * stale by definition. */
      if (!before.sessionRestore && settings.features.sessionRestore) {
        putSession();
      }
      /* Confirmed as replacing whatever stands, an unreadable
       * value included (import, or the undo of a reset). */
      var saved = replacingUnreadable(function () {
        return save(settings);
      });
      if (!saved || !saved.persisted) landed = false;
      /* As reset: nothing after the settings is written or
       * deleted when the settings save did not land and storage
       * exists, so a deletion cannot land under settings that
       * stayed saved. The rollback then only has the opening
       * session above to write back. */
      var proceed = (saved && saved.persisted) ||
        !Persistence.storagePresent();
      /* Every named list after the settings, replaced under the
       * new settings, never before them. */
      if (proceed) {
        lists.forEach(function (pair) {
          if (pair[1] === undefined) return;
          putList(pair[0], pair[1]);
        });
        if (data.session !== undefined &&
            !(!before.sessionRestore && settings.features.sessionRestore)) {
          putSession();
        }
        deleteUnknown();
      }
      notify();
      return landed;
    });
  }

  /* The unreadable stored value, for copying out before it is
   * discarded or replaced; null when settings read normally. */
  function unreadableSettings() {
    /* A read-blocked value has no raw text to copy out. */
    if (!loadError() || loadProblem === 'unreadable') return null;
    return Persistence.readRaw();
  }

  /* The confirmed way out of an unreadable value: the defaults
   * in use become the saved settings, so readable lists (and an
   * unreadable list value, whose banner and recording refusal
   * then apply) are kept as live data; session restore is on in
   * the defaults, so a standing session does not turn stale
   * under a shut gate for the next turn-on to clear. With
   * nothing standing the value is simply dropped. */
  /* True only when the replacement reached localStorage. */
  function discardUnreadable() {
    if (!loadError()) return false;
    if (!standingLists().length) {
      var landed = Persistence.discardRaw();
      loadProblem = null;
      notify();
      return landed;
    }
    var saved = replacingUnreadable(function () {
      return save(Schema.defaults());
    });
    return !!saved && saved.persisted;
  }

  /* Readable entries the user can see counted. A shut session
   * gate's stale session counts for nothing, unless the
   * settings value is unreadable and its gate is unknown. */
  function featureCount(feature) {
    if (LISTS.indexOf(feature) === -1) return 0;
    if (feature === 'sessionRestore' &&
        !load().features.sessionRestore && !loadProblem) return 0;
    if (feature === 'bookmarks') return getBookmarks().length;
    return readableCount(feature);
  }

  var engines = Y.settingsEngines.create({
    load: load, save: save,
    standingPersisted: standingSettingsPersisted
  });

  Y.settings = {
    load: load,
    loadError: loadError,
    isPersistent: Persistence.isPersistent,
    templateWarning: Schema.templateWarning,
    getEngines: engines.getEngines,
    getDefaultEngine: engines.getDefaultEngine,
    buildSearchUrl: engines.buildSearchUrl,
    addEngine: engines.addEngine,
    updateEngine: engines.updateEngine,
    deleteEngine: engines.deleteEngine,
    restoreEngine: engines.restoreEngine,
    setDefaultEngine: engines.setDefaultEngine,
    moveEngine: engines.moveEngine,
    setTabLayout: setTabLayout,
    setTheme: setTheme,
    setSessionRestore: setSessionRestore,
    getBookmarks: getBookmarks,
    getBookmarkNodes: getBookmarkNodes,
    addBookmark: addBookmark,
    createBookmarkFolder: createBookmarkFolder,
    renameBookmarkFolder: renameBookmarkFolder,
    deleteBookmarkFolder: deleteBookmarkFolder,
    restoreBookmarkNodes: restoreBookmarkNodes,
    moveBookmarkNode: moveBookmarkNode,
    sortBookmarks: sortBookmarks,
    removeBookmark: removeBookmark,
    updateBookmark: updateBookmark,
    restoreBookmark: restoreBookmark,
    clearBookmarks: clearBookmarks,
    getClosedTabs: getClosedTabs,
    recordClosedTab: recordClosedTab,
    removeClosedTab: removeClosedTab,
    restoreClosedTab: restoreClosedTab,
    clearClosedTabs: clearClosedTabs,
    getSession: getSession,
    saveSession: saveSession,
    sessionSaveDropped: function () { return sessionSaveDropped; },
    removeSessionTab: removeSessionTab,
    restoreSessionTab: restoreSessionTab,
    clearSession: clearSession,
    getDownloads: getDownloads,
    recordDownload: recordDownload,
    cleanDownloadFilename: cleanDownloadFilename,
    removeDownload: removeDownload,
    restoreDownload: restoreDownload,
    clearDownloads: clearDownloads,
    snapshotFeature: snapshotFeature,
    restoreFeature: restoreFeature,
    reset: reset,
    getPermissions: getPermissions,
    grantPermissions: grantPermissions,
    revokePermission: revokePermission,
    clearPermissions: clearPermissions,
    restorePermissions: restorePermissions,
    pruneExpiredPermissions: pruneExpiredPermissions,
    countExpiredPermissions: countExpiredPermissions,
    exportData: exportData,
    snapshotData: function () { return snapshotData(false); },
    validateImport: validateImport,
    restoreData: restoreData,
    unreadableSettings: unreadableSettings,
    discardUnreadable: discardUnreadable,
    unreadableList: unreadableList,
    listAccessUnreadable: listAccessUnreadable,
    listBlockedText: listBlockedText,
    lists: LISTS,
    featureNames: FEATURE_NAMES,
    discardUnreadableList: discardUnreadableList,
    unknownStoredKeyCount: unknownStoredKeyCount,
    storageDiverged: Persistence.diverged,
    featureCount: featureCount,
    onChange: onChange
  };
})(window);
