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

  /* Why the stored settings could not be read as they stand, or
   * null: 'corrupt' (not JSON, or not an object) or 'oversize'.
   * Defaults are used in either case, and the stored value is left
   * untouched until the next save; the shell and the Settings page
   * tell the user instead of silently discarding their settings. */
  var loadProblem = null;

  function load() {
    var text = Persistence.readRaw();
    if (!text) {
      loadProblem = null;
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
        theme: clean.theme,
        search: {
          defaultEngineId: clean.search.defaultEngineId,
          customEngines: clean.search.customEngines.map(function (e) {
            return { id: e.id, name: e.name, template: e.template };
          })
        },
        maxTabs: clean.maxTabs,
        features: clean.features,
        permissions: clean.permissions
      });
      text = JSON.stringify(clean);
    }
    Persistence.writeRaw(text);
    notify();
    return clean;
  }

  global.addEventListener('storage', function (ev) {
    if (ev.key !== null && ev.key !== C.SETTINGS_KEY &&
        ev.key !== 'yoroxy:bookmarks' && ev.key !== 'yoroxy:closed-tabs' &&
        ev.key !== 'yoroxy:session' && ev.key !== 'yoroxy:downloads') return;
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

  function setTheme(theme) {
    if (Schema.THEMES.indexOf(theme) === -1) return false;
    var s = load();
    s.theme = theme;
    save(s);
    return true;
  }

  function setMaxTabs(value) {
    if (typeof value !== 'number' || !isFinite(value)) return false;
    var s = load();
    s.maxTabs = Math.max(C.MIN_MAX_TABS,
      Math.min(C.MAX_TABS, Math.floor(value)));
    save(s);
    return true;
  }

  function getFeatures() {
    return load().features;
  }

  /* Turning a feature off deletes what it stored: the lists below
   * are only kept while their feature is on. */
  function setFeature(feature, on) {
    if (Schema.FEATURES.indexOf(feature) === -1) return false;
    var s = load();
    s.features[feature] = !!on;
    save(s);
    if (!on) Persistence.removeKey(LIST_KEYS[feature]);
    return true;
  }

  function reset() {
    Schema.FEATURES.forEach(function (feature) {
      Persistence.removeKey(LIST_KEYS[feature]);
    });
    return save(Schema.defaults());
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
   * `detail` is the request's detail (config.js Y.permissionDetail), or
   * null: the grant then covers exactly that form of the one feature,
   * and a detail beside several features is invalid. All or nothing:
   * when the stored grants are at their cap and the new ones do not
   * fit - the entry cap, or the stored-detail size caps - nothing is
   * written and false is returned, so the caller can treat the answer
   * as allow-once. Invalid input likewise, and so is an http origin
   * and a feature allowed without a prompt, whose entry would never
   * be consulted (schema.js).
   */
  function grantPermissions(origin, features, detail) {
    if (!Schema.isPermissionOrigin(origin) ||
        origin.indexOf('https://') !== 0 ||
        !Array.isArray(features) || !features.length) {
      return false;
    }
    var wanted = [];
    for (var i = 0; i < features.length; i++) {
      if (!Schema.isPermissionFeature(features[i])) return false;
      if (wanted.indexOf(features[i]) === -1) wanted.push(features[i]);
    }
    var canonical = Y.permissionDetail.normalize(
      detail === undefined ? null : detail, wanted);
    if (canonical === undefined) return false;
    if (wanted.some(function (feature) {
      return feature === 'screen-wake-lock' ||
        feature === 'speaker-selection' ||
        (feature === 'persistent-storage' && !canonical);
    })) return false;
    var detailKey = Y.permissionDetail.key(canonical);
    var s = load();
    var missing = wanted.filter(function (feature) {
      return !s.permissions.some(function (g) {
        return g.origin === origin && g.feature === feature &&
          Y.permissionDetail.key(g.detail || null) === detailKey;
      });
    });
    if (!missing.length) return true;
    if (s.permissions.length + missing.length > Schema.MAX_PERMISSIONS) return false;
    if (canonical) {
      var detailJson = JSON.stringify(canonical).length;
      var detailTotal = s.permissions.reduce(function (sum, g) {
        return sum + (g.detail ? JSON.stringify(g.detail).length : 0);
      }, 0);
      if (detailJson > C.MAX_PERMISSION_DETAIL_JSON ||
          detailTotal + detailJson > C.MAX_PERMISSION_DETAIL_TOTAL_JSON) return false;
    }
    var expiresAt = Date.now() + Schema.PERMISSION_TTL_MS;
    missing.forEach(function (feature) {
      var entry = { origin: origin, feature: feature };
      if (canonical) entry.detail = canonical;
      entry.expiresAt = expiresAt;
      s.permissions.push(entry);
    });
    save(s);
    return true;
  }

  /* Removes the one grant naming this origin, feature and detail
   * (null detail: the grant with no detail). */
  function revokePermission(origin, feature, detail) {
    var canonical = Y.permissionDetail.normalize(
      detail === undefined ? null : detail, [feature]);
    if (canonical === undefined) return false;
    var detailKey = Y.permissionDetail.key(canonical);
    var s = load();
    var before = s.permissions.length;
    s.permissions = s.permissions.filter(function (g) {
      return !(g.origin === origin && g.feature === feature &&
        Y.permissionDetail.key(g.detail || null) === detailKey);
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

  /* Puts back grants exactly as they were (the undo of a removal in
   * Settings), expiry included. Entries that are already stored, or
   * that no longer fit, are skipped. */
  function restorePermissions(grants) {
    if (!Array.isArray(grants) || !grants.length) return false;
    var s = load();
    var added = false;
    grants.forEach(function (grant) {
      if (!grant || s.permissions.length >= Schema.MAX_PERMISSIONS) return;
      var exists = s.permissions.some(function (g) {
        return g.origin === grant.origin && g.feature === grant.feature &&
          Y.permissionDetail.key(g.detail || null) ===
            Y.permissionDetail.key(grant.detail || null);
      });
      if (exists) return;
      var entry = { origin: grant.origin, feature: grant.feature };
      if (grant.detail) entry.detail = grant.detail;
      if (grant.expiresAt) entry.expiresAt = grant.expiresAt;
      s.permissions.push(entry);
      added = true;
    });
    if (added) save(s);
    return added;
  }

  /* Removes every grant whose expiry has passed. Reading settings
   * already ignores them; this is the tidy-up the Settings page
   * offers so the stored list itself shrinks. */
  /* How many stored grants have passed their expiry (reading
   * settings already ignores them). */
  function countExpiredPermissions() {
    var text = Persistence.readRaw();
    try {
      var parsed = text ? JSON.parse(text) : null;
      if (!parsed || !Array.isArray(parsed.permissions)) return 0;
      var now = Date.now();
      return parsed.permissions.filter(function (g) {
        return g && typeof g.expiresAt === 'number' && g.expiresAt <= now;
      }).length;
    } catch (err) {
      return 0;
    }
  }

  function pruneExpiredPermissions() {
    var text = Persistence.readRaw();
    var before = 0;
    try {
      var parsed = text ? JSON.parse(text) : null;
      before = parsed && Array.isArray(parsed.permissions)
        ? parsed.permissions.length : 0;
    } catch (err) { /* corrupt: load() below reports it */ }
    var s = load();
    if (s.permissions.length === before) return 0;
    save(s);
    return before - s.permissions.length;
  }

  /* ------------------------------------------------- opt-in lists */

  /*
   * Bookmarks, closed tabs and the saved session, each in its own
   * storage value and only while its feature is on. An entry is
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
  var MAX_BOOKMARKS = 200;
  var MAX_CLOSED_TABS = 25;
  var MAX_DOWNLOADS = 200;
  var MAX_LIST_TITLE = 200;

  function storableUrl(url) {
    if (typeof url !== 'string' || url.length > C.MAX_STORED_URL) return null;
    try {
      var u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (u.username || u.password) return null;
      return u.href;
    } catch (err) {
      return null;
    }
  }

  function cleanTitle(title, url) {
    var text = typeof title === 'string' ? title.trim() : '';
    if (!text) {
      try { text = new URL(url).hostname; } catch (err) { text = url; }
    }
    return text.slice(0, MAX_LIST_TITLE);
  }

  function readList(feature, cap) {
    if (!load().features[feature]) return [];
    var text = Persistence.readKey(LIST_KEYS[feature]);
    if (!text || text.length > 1024 * 1024) return [];
    try {
      var parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      var out = [];
      parsed.forEach(function (item) {
        if (out.length >= cap || !item || typeof item !== 'object') return;
        var url = storableUrl(item.url);
        if (!url) return;
        out.push({
          url: url,
          title: cleanTitle(item.title, url),
          at: typeof item.at === 'number' && isFinite(item.at) ? item.at : 0
        });
      });
      return out;
    } catch (err) {
      return [];
    }
  }

  function writeList(feature, list) {
    Persistence.writeKey(LIST_KEYS[feature], JSON.stringify(list));
    notify();
  }

  function getBookmarks() { return readList('bookmarks', MAX_BOOKMARKS); }

  function isBookmarked(url) {
    var clean = storableUrl(url);
    return !!clean && getBookmarks().some(function (b) { return b.url === clean; });
  }

  /* Adds a bookmark, or removes it when it is already there.
   * Returns 'added', 'removed', or null when the URL may not be
   * stored or the feature is off. */
  function toggleBookmark(url, title) {
    if (!load().features.bookmarks) return null;
    var clean = storableUrl(url);
    if (!clean) return null;
    var list = getBookmarks();
    var at = -1;
    list.forEach(function (b, i) { if (b.url === clean) at = i; });
    if (at !== -1) {
      list.splice(at, 1);
      writeList('bookmarks', list);
      return 'removed';
    }
    if (list.length >= MAX_BOOKMARKS) return null;
    list.unshift({ url: clean, title: cleanTitle(title, clean), at: Date.now() });
    writeList('bookmarks', list);
    return 'added';
  }

  /* Puts a removed bookmark back where it was (the undo of a
   * removal), unless it is already there or the feature went off. */
  function restoreBookmark(entry, index) {
    if (!load().features.bookmarks || !entry) return false;
    var clean = storableUrl(entry.url);
    if (!clean) return false;
    var list = getBookmarks();
    if (list.some(function (b) { return b.url === clean; })) return false;
    if (list.length >= MAX_BOOKMARKS) return false;
    var at = typeof index === 'number' && isFinite(index)
      ? Math.max(0, Math.min(list.length, Math.floor(index))) : 0;
    list.splice(at, 0, {
      url: clean,
      title: cleanTitle(entry.title, clean),
      at: typeof entry.at === 'number' && isFinite(entry.at) ? entry.at : Date.now()
    });
    writeList('bookmarks', list);
    return true;
  }

  function removeBookmark(url) {
    var list = getBookmarks().filter(function (b) { return b.url !== url; });
    writeList('bookmarks', list);
  }

  /* Edits a bookmark's title and address in place. Returns the
   * edited entry, or null when the new address may not be stored,
   * another bookmark already holds it, or the feature is off. */
  function updateBookmark(url, changes) {
    if (!load().features.bookmarks || !changes) return null;
    var clean = storableUrl(changes.url);
    if (!clean) return null;
    var list = getBookmarks();
    var at = -1;
    list.forEach(function (b, i) { if (b.url === url) at = i; });
    if (at === -1) return null;
    if (list.some(function (b, i) { return i !== at && b.url === clean; })) {
      return null;
    }
    list[at] = {
      url: clean,
      title: cleanTitle(changes.title, clean),
      at: list[at].at
    };
    writeList('bookmarks', list);
    return list[at];
  }

  function clearBookmarks() {
    Persistence.removeKey(LIST_KEYS.bookmarks);
    notify();
  }

  function getClosedTabs() { return readList('closedTabs', MAX_CLOSED_TABS); }

  function recordClosedTab(url, title) {
    if (!load().features.closedTabs) return false;
    var clean = storableUrl(url);
    if (!clean) return false;
    var list = getClosedTabs().filter(function (t) { return t.url !== clean; });
    list.unshift({ url: clean, title: cleanTitle(title, clean), at: Date.now() });
    writeList('closedTabs', list.slice(0, MAX_CLOSED_TABS));
    return true;
  }

  function removeClosedTab(url) {
    writeList('closedTabs',
      getClosedTabs().filter(function (t) { return t.url !== url; }));
  }

  function clearClosedTabs() {
    Persistence.removeKey(LIST_KEYS.closedTabs);
    notify();
  }

  /* ------------------------------------------------------ downloads */

  /*
   * The download list: one entry per download the shell saw start,
   * newest first, only while the feature is on. An entry is
   * { id, filename, url, source, at }: url is the address the
   * download came from when it is a storable http(s) address (a
   * blob: / data: download has none - its resource never crosses
   * to the shell), source is the host of the page that started it,
   * and at is when it started. The shell cannot see the browser's
   * own download progress, so no state past "started" is claimed.
   */
  var downloadSeq = 0;

  function cleanFilename(filename) {
    var text = typeof filename === 'string' ? filename : '';
    text = text.split('').filter(function (ch) {
      var code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    }).join('').trim().slice(0, 256);
    return text || 'Download';
  }

  function cleanDownload(item) {
    if (!item || typeof item !== 'object') return null;
    var url = item.url ? storableUrl(item.url) : null;
    if (item.url && !url) return null;
    return {
      id: typeof item.id === 'string' && item.id.length <= 64
        ? item.id : '',
      filename: cleanFilename(item.filename),
      url: url,
      source: typeof item.source === 'string'
        ? item.source.slice(0, 256) : '',
      at: typeof item.at === 'number' && isFinite(item.at) && item.at > 0
        ? Math.floor(item.at) : 0
    };
  }

  function getDownloads() {
    if (!load().features.downloads) return [];
    var text = Persistence.readKey(LIST_KEYS.downloads);
    if (!text || text.length > 1024 * 1024) return [];
    try {
      var parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) return [];
      var out = [];
      parsed.forEach(function (item) {
        if (out.length >= MAX_DOWNLOADS) return;
        var entry = cleanDownload(item);
        if (entry) out.push(entry);
      });
      return out;
    } catch (err) {
      return [];
    }
  }

  function recordDownload(download) {
    if (!load().features.downloads || !download) return null;
    var entry = cleanDownload({
      id: 'dl-' + Date.now().toString(36) + '-' + (++downloadSeq),
      filename: download.filename,
      url: download.url || null,
      source: download.source || '',
      at: Date.now()
    });
    if (!entry) return null;
    var list = getDownloads();
    list.unshift(entry);
    writeList('downloads', list.slice(0, MAX_DOWNLOADS));
    return entry;
  }

  function removeDownload(id) {
    writeList('downloads',
      getDownloads().filter(function (d) { return d.id !== id; }));
  }

  function clearDownloads() {
    Persistence.removeKey(LIST_KEYS.downloads);
    notify();
  }

  function getSession() {
    if (!load().features.sessionRestore) return null;
    var text = Persistence.readKey(LIST_KEYS.sessionRestore);
    if (!text || text.length > 1024 * 1024) return null;
    try {
      var parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.tabs)) return null;
      var tabs = [];
      parsed.tabs.forEach(function (item) {
        if (tabs.length >= C.MAX_TABS || !item) return;
        var url = storableUrl(item.url);
        if (url) {
          tabs.push({ url: url, title: cleanTitle(item.title, url),
            pinned: !!item.pinned });
        }
      });
      if (!tabs.length) return null;
      var activeIndex = typeof parsed.activeIndex === 'number'
        ? Math.max(0, Math.min(tabs.length - 1, Math.floor(parsed.activeIndex)))
        : 0;
      return {
        tabs: tabs,
        activeIndex: activeIndex,
        at: typeof parsed.at === 'number' && isFinite(parsed.at) ? parsed.at : 0
      };
    } catch (err) {
      return null;
    }
  }

  function saveSession(tabs, activeIndex) {
    if (!load().features.sessionRestore) return false;
    var clean = [];
    (tabs || []).forEach(function (item) {
      if (clean.length >= C.MAX_TABS || !item) return;
      var url = storableUrl(item.url);
      if (url) {
        clean.push({ url: url, title: cleanTitle(item.title, url),
          pinned: !!item.pinned });
      }
    });
    if (!clean.length) {
      Persistence.removeKey(LIST_KEYS.sessionRestore);
      return false;
    }
    Persistence.writeKey(LIST_KEYS.sessionRestore, JSON.stringify({
      tabs: clean,
      activeIndex: Math.max(0, Math.min(clean.length - 1, activeIndex || 0)),
      at: Date.now()
    }));
    return true;
  }

  function clearSession() {
    Persistence.removeKey(LIST_KEYS.sessionRestore);
    notify();
  }


  /* ------------------------------------------- export, import, snapshots */

  /* The settings as this schema knows them, with nothing carried
   * along: the form an export file and an undo snapshot hold. */
  function knownSettings(settings) {
    var clean = Schema.sanitize(settings);
    return {
      tabLayout: clean.tabLayout,
      theme: clean.theme,
      maxTabs: clean.maxTabs,
      features: {
        bookmarks: !!clean.features.bookmarks,
        closedTabs: !!clean.features.closedTabs,
        sessionRestore: !!clean.features.sessionRestore,
        downloads: !!clean.features.downloads
      },
      search: {
        defaultEngineId: clean.search.defaultEngineId,
        customEngines: clean.search.customEngines.map(function (e) {
          return { id: e.id, name: e.name, template: e.template };
        })
      },
      permissions: getPermissions()
    };
  }

  function templateHasCredentials(template) {
    var authority = String(template || '')
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
    return authority.indexOf('@') !== -1;
  }

  /* Everything the user saved, in one object: the settings and, for
   * each feature that is on, its list. A custom engine whose search
   * URL carries credentials is left out of an export file (the
   * credential would travel with the file); an undo snapshot held in
   * memory keeps it, so Undo restores exactly what was there. */
  function snapshotData(forExport) {
    var settings = knownSettings(load());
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
    var session = settings.features.sessionRestore ? getSession() : null;
    return {
      format: 'yoroxy-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: settings,
      bookmarks: settings.features.bookmarks ? getBookmarks() : [],
      closedTabs: settings.features.closedTabs ? getClosedTabs() : [],
      downloads: settings.features.downloads ? getDownloads() : [],
      session: session
        ? { tabs: session.tabs, activeIndex: session.activeIndex, at: session.at }
        : null,
      excludedEngines: excludedEngines
    };
  }

  function exportData() {
    return snapshotData(true);
  }

  function cleanEntryList(value, cap, label, errors) {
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
          C.MAX_STORED_URL + ' characters).');
        return;
      }
      if (seen[url]) return; /* a duplicate is one entry, as stored */
      seen[url] = true;
      out.push({
        url: url,
        title: cleanTitle(item.title, url),
        at: typeof item.at === 'number' && isFinite(item.at) && item.at > 0
          ? Math.floor(item.at) : 0
      });
    });
    return out;
  }

  /*
   * Checks an import file's object and returns the normalised data
   * it would restore, without restoring anything: the Settings page
   * shows the counts and asks first. Anything the schema would not
   * store is an error naming it, except a credential-bearing engine
   * template and a permission entry the schema drops, which are
   * counted as excluded. Lists for a feature the file leaves off are
   * not restored (nothing is stored for a feature that is off).
   */
  function validateImport(data) {
    var errors = [];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, errors: ['The file does not contain a Yoroxy export object.'] };
    }
    if (data.format !== 'yoroxy-export') {
      errors.push('The file is not a Yoroxy export (format is not "yoroxy-export").');
    }
    if (data.version !== 1) {
      errors.push('Export version ' + String(data.version) + ' is not supported.');
    }
    var raw = data.settings;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push('The export has no settings object.');
      raw = {};
    }
    if (raw.tabLayout !== undefined && Schema.LAYOUTS.indexOf(raw.tabLayout) === -1) {
      errors.push('Tab layout "' + String(raw.tabLayout) + '" is not known.');
    }
    if (raw.theme !== undefined && Schema.THEMES.indexOf(raw.theme) === -1) {
      errors.push('Theme "' + String(raw.theme) + '" is not known.');
    }
    if (raw.maxTabs !== undefined &&
        (typeof raw.maxTabs !== 'number' || !isFinite(raw.maxTabs))) {
      errors.push('Maximum open tabs is not a number.');
    }
    var excludedEngines = 0;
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
    enginesIn.forEach(function (engine, i) {
      if (!engine || typeof engine !== 'object' || Array.isArray(engine) ||
          typeof engine.name !== 'string' || typeof engine.template !== 'string') {
        errors.push('Custom search engine ' + (i + 1) + ' is not complete.');
        return;
      }
      if (templateHasCredentials(engine.template)) {
        excludedEngines++;
        return;
      }
      engines.push(engine);
    });
    var settingsInput = {
      tabLayout: raw.tabLayout,
      theme: raw.theme,
      maxTabs: raw.maxTabs,
      features: raw.features,
      search: { defaultEngineId: search.defaultEngineId, customEngines: engines },
      permissions: raw.permissions
    };
    var settings = knownSettings(settingsInput);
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
    var bookmarks = cleanEntryList(data.bookmarks, MAX_BOOKMARKS, 'Bookmarks', errors);
    var closedTabs = cleanEntryList(data.closedTabs, MAX_CLOSED_TABS, 'Closed tabs', errors);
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
          if (!entry.id) entry.id = 'dl-import-' + i;
          downloads.push(entry);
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
        var tabs = [];
        data.session.tabs.forEach(function (item, i) {
          var url = item && storableUrl(item.url);
          if (!url) {
            errors.push('Saved session tab ' + (i + 1) +
              ' has no usable address (http/https, no credentials).');
            return;
          }
          tabs.push({ url: url, title: cleanTitle(item.title, url),
            pinned: !!item.pinned });
        });
        if (tabs.length) {
          var activeIndex = typeof data.session.activeIndex === 'number' &&
            isFinite(data.session.activeIndex)
            ? Math.max(0, Math.min(tabs.length - 1,
                Math.floor(data.session.activeIndex))) : 0;
          session = {
            tabs: tabs,
            activeIndex: activeIndex,
            at: typeof data.session.at === 'number' &&
              isFinite(data.session.at) && data.session.at > 0
              ? Math.floor(data.session.at) : 0
          };
        }
      }
    }
    if (errors.length) return { ok: false, errors: errors };
    return {
      ok: true,
      errors: [],
      excludedEngines: excludedEngines,
      excludedPermissions: excludedPermissions,
      counts: {
        customEngines: settings.search.customEngines.length,
        permissions: settings.permissions.length,
        bookmarks: settings.features.bookmarks ? bookmarks.length : 0,
        closedTabs: settings.features.closedTabs ? closedTabs.length : 0,
        downloads: settings.features.downloads ? downloads.length : 0,
        sessionTabs: settings.features.sessionRestore && session
          ? session.tabs.length : 0
      },
      data: {
        format: 'yoroxy-export',
        version: 1,
        settings: settings,
        bookmarks: settings.features.bookmarks ? bookmarks : [],
        closedTabs: settings.features.closedTabs ? closedTabs : [],
        downloads: settings.features.downloads ? downloads : [],
        session: settings.features.sessionRestore ? session : null
      }
    };
  }

  /* Restores a snapshot or a validated import whole: settings first,
   * then each list while its feature is on, and no list at all for a
   * feature that is off. */
  function restoreData(data) {
    if (!data || !data.settings) return false;
    var settings = knownSettings(data.settings);
    save(settings);
    var lists = [
      ['bookmarks', data.bookmarks],
      ['closedTabs', data.closedTabs],
      ['downloads', data.downloads]
    ];
    lists.forEach(function (pair) {
      /* A list the snapshot does not name is left as it is: undoing
       * one list's deletion must not clear another list. */
      if (pair[1] === undefined) return;
      if (settings.features[pair[0]] && Array.isArray(pair[1]) && pair[1].length) {
        Persistence.writeKey(LIST_KEYS[pair[0]], JSON.stringify(pair[1]));
      } else {
        Persistence.removeKey(LIST_KEYS[pair[0]]);
      }
    });
    if (data.session === undefined) {
      /* not named: left as it is, like the lists above */
    } else if (settings.features.sessionRestore && data.session &&
        Array.isArray(data.session.tabs) && data.session.tabs.length) {
      Persistence.writeKey(LIST_KEYS.sessionRestore, JSON.stringify({
        tabs: data.session.tabs,
        activeIndex: data.session.activeIndex || 0,
        at: data.session.at || Date.now()
      }));
    } else {
      Persistence.removeKey(LIST_KEYS.sessionRestore);
    }
    notify();
    return true;
  }

  /* The unreadable stored value, for copying out before it is
   * discarded or replaced; null when settings read normally. */
  function unreadableSettings() {
    if (!loadError()) return null;
    return Persistence.readRaw();
  }

  function discardUnreadable() {
    if (!loadError()) return false;
    Persistence.discardRaw();
    loadProblem = null;
    notify();
    return true;
  }

  function featureCount(feature) {
    if (feature === 'bookmarks') return getBookmarks().length;
    if (feature === 'closedTabs') return getClosedTabs().length;
    if (feature === 'downloads') return getDownloads().length;
    if (feature === 'sessionRestore') {
      var session = getSession();
      return session ? session.tabs.length : 0;
    }
    return 0;
  }

  var engines = Y.settingsEngines.create({ load: load, save: save });

  Y.settings = {
    load: load,
    loadError: loadError,
    isPersistent: Persistence.isPersistent,
    storageInfo: Persistence.storageInfo,
    displayOrigin: Schema.displayOrigin,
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
    setMaxTabs: setMaxTabs,
    getFeatures: getFeatures,
    setFeature: setFeature,
    getBookmarks: getBookmarks,
    isBookmarked: isBookmarked,
    toggleBookmark: toggleBookmark,
    removeBookmark: removeBookmark,
    updateBookmark: updateBookmark,
    restoreBookmark: restoreBookmark,
    clearBookmarks: clearBookmarks,
    getClosedTabs: getClosedTabs,
    recordClosedTab: recordClosedTab,
    removeClosedTab: removeClosedTab,
    clearClosedTabs: clearClosedTabs,
    getSession: getSession,
    saveSession: saveSession,
    clearSession: clearSession,
    getDownloads: getDownloads,
    recordDownload: recordDownload,
    removeDownload: removeDownload,
    clearDownloads: clearDownloads,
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
    featureCount: featureCount,
    limits: { bookmarks: MAX_BOOKMARKS, closedTabs: MAX_CLOSED_TABS,
      downloads: MAX_DOWNLOADS },
    onChange: onChange
  };
})(window);
