/*
 * Yoroxy shared constants: values more than one module (or more than one
 * document) must agree on. A bound that only one module uses stays in that
 * module, next to the code it bounds.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});

  var config = {
    APP_VERSION: '1.0.0',
    /* tabs: MAX_TABS is the hard cap the protocol and the iframe pool
     * are sized for; the number of tabs a user may open is a setting
     * (settings.maxTabs, at most this). Inactive tabs stay alive, so
     * the cap is a memory bound, not a layout one: the tab bar scrolls. */
    MAX_TABS: 100,
    DEFAULT_MAX_TABS: 50,
    MIN_MAX_TABS: 5,
    SYNC_ACTIVE_MS: 500,
    SYNC_BACKGROUND_MS: 2000,
    LOADING_TIMEOUT_MS: 45000,
    VERTICAL_TAB_WIDTH: 240,
    MAX_TAB_TITLE: 512, // page titles are untrusted and can be arbitrarily long
    MAX_FAVICON_BYTES: 64 * 1024, // larger icons are not shown (and not downloaded further)

    /* service worker and proxy */
    SW_SCRIPT: '/sw.js',
    SW_SCOPE: '/',
    PROXY_PREFIX: '/sj/',
    WISP_PATH: '/wisp/',
    SW_READY_TIMEOUT_MS: 5000,
    /* controller prewarm: idle time after this delay, forced by the timeout */
    CONTROLLER_PREWARM_DELAY_MS: 1000,
    CONTROLLER_PREWARM_IDLE_TIMEOUT_MS: 5000,

    /* pop-up blocking when navigator.userActivation is unavailable */
    POPUP_RATE_LIMIT: 3,
    POPUP_RATE_WINDOW_MS: 10000,

    /* settings */
    MAX_CUSTOM_ENGINES: 20,
    MAX_ENGINE_NAME: 40,
    MAX_ENGINE_TEMPLATE: 2048,
    SETTINGS_KEY: 'yoroxy:settings',
    /* Stored settings longer than this are not parsed at all, so saving
     * keeps the whole value below it (see settings/schema.js). */
    MAX_SETTINGS_LENGTH: 256 * 1024,

    /* bridge: one address cap everywhere - what the interface may
     * submit, what a tab view carries, and what a history entry
     * stores (container/tab-history.js repeats the value, as it is
     * loaded on its own). A longer URL a page settles on is shown
     * truncated with an ellipsis and is never reopened from the
     * truncated form. */
    MAX_BRIDGE_URL: 32768,
    /* The longest URL kept in stored bookmarks / closed tabs / a
     * saved session: those lists hold many URLs in one storage
     * value, so their cap is smaller than the address cap. */
    MAX_STORED_URL: 8192,
    /* A tab's window name, as the shell keeps it: longer names are
     * truncated to this wherever the shell stores or compares one. */
    MAX_WINDOW_NAME: 200,

    /* site permissions: every powerful feature the Scramjet patch
     * intercepts and asks the shell about. The names are the
     * Permissions-Policy feature names where one exists. This list is
     * the one definition: the bridge, the settings schema and the
     * protocol validator read it from here, the patch
     * (container/scramjet-patch.js, page realm) receives it through
     * its boot object, and the wording keyed by these names
     * (ui/permission-dialog.js, pages/settings.js) covers exactly
     * these names. */
    PERMISSION_FEATURES: Object.freeze([
      'camera', 'microphone', 'display-capture', 'geolocation',
      'clipboard-read', 'payment', 'notifications',
      'publickey-credentials-get', 'publickey-credentials-create',
      'credential-management', 'midi', 'usb', 'serial', 'hid', 'bluetooth',
      'idle-detection', 'device-motion', 'device-orientation',
      'window-management', 'local-fonts', 'storage-access',
      'screen-wake-lock', 'xr-spatial-tracking', 'encrypted-media',
      'speaker-selection', 'persistent-storage', 'gamepad',
      'otp-credentials', 'identity-credentials-get', 'device-enumeration'
    ]),
    MAX_PERMISSION_ORIGIN: 512,
    MAX_PERMISSION_FEATURES: 8,
    /* The detail object a request may carry beside its feature list
     * (Y.permissionDetail below): a list in it holds at most this many
     * strings of at most this length, and a stored always-allow entry
     * keeps a detail only while its JSON form fits the per-entry cap
     * and the total over all entries fits the total cap (the settings
     * schema reserves room for that total). */
    MAX_PERMISSION_DETAIL_LIST: 32,
    MAX_PERMISSION_DETAIL_ITEM: 100,
    MAX_PERMISSION_DETAIL_JSON: 1024,
    MAX_PERMISSION_DETAIL_TOTAL_JSON: 32 * 1024,

    /* page zoom: the levels the shell steps through, in percent.
     * One definition, read by the tab manager (which applies a
     * level), the protocol validator (a tab view carries exactly
     * one of these) and the interface (the menu's bounds). */
    ZOOM_LEVELS: Object.freeze([
      25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250,
      300, 400, 500
    ]),

    /* find in page: the longest query the find bar sends, and the
     * most matches one search highlights and counts. Both are read
     * by the interface (the input's limit and the count it shows),
     * the container (which searches) and the protocol validator
     * (which bounds both on the wire). A search that reaches the
     * match cap, or stops at the container's scan bounds, reports
     * its count as a lower bound (the count carries a +). */
    MAX_FIND_QUERY: 512,
    MAX_FIND_MATCHES: 1000,

    /* toasts (protocol/ui-messages.js enforces these on the wire) */
    MAX_TOAST_MESSAGE: 300,
    MAX_TOAST_ACTION_LABEL: 60,
    MAX_TOAST_TIMEOUT_MS: 60000,

    /* launcher: where the original tab is sent once the shell has opened */
    CLOAK_REDIRECT_URL: 'https://www.google.com',

    /* community */
    DISCORD_INVITE_URL: 'https://discord.gg/QcrEzNtgVc'
  };

  /*
   * Derived: the longest data: URL a tab icon may have. The container turns an
   * icon into a data: URL (a blob: URL of its origin cannot be loaded by the
   * sandboxed interface), and base64 inflates by 4/3.
   */
  config.MAX_FAVICON_DATA_URL = Math.ceil((config.MAX_FAVICON_BYTES * 4) / 3) + 256;

  /*
   * The detail of a permission request: the granularity inside one
   * feature that the prompt shows and an always-allow entry is stored
   * at, so a grant for the narrower form never covers the wider one
   * (MIDI without sysex, a file system handle for reading, ...). One
   * definition, read by every boundary the detail crosses: the bridge
   * (container/bridge-proxy.js), the container's prompt queue
   * (container/container.js), the wire validator
   * (protocol/ui-messages.js), the prompt (ui/permission-dialog.js)
   * and the stored grants (common/settings/schema.js, shown by
   * pages/settings.js). The patch (container/scramjet-patch.js) runs
   * in the page realm and cannot read this; it sends only the keys
   * below, as strings, booleans and short string lists.
   *
   *   sysex              boolean        midi
   *   xrMode             'immersive-vr' | 'immersive-ar'
   *   xrRequiredFeatures string list    xr-spatial-tracking
   *   xrOptionalFeatures string list
   *   storageAccessFor   origin or ''   storage-access
   *   all                boolean        storage-access
   *   keyboardLock       true           window-management
   *   fileSystemAccess   'read' | 'readwrite'   persistent-storage
   *   applePay           true           payment
   *
   * normalize(detail, features) -> the canonical detail (fixed key
   * order, XR lists deduplicated and sorted, a missing XR list filled
   * with []), null for no detail, or undefined for a detail that is
   * not exactly this shape: an unknown key, a value of the wrong kind,
   * a key naming a feature the request does not ask for, or a detail
   * beside more than one feature. Callers deny on undefined rather
   * than drop the part they do not understand, which would show and
   * store a narrower request than the one being made.
   * key(detail) -> a string naming the canonical detail exactly (''
   * for none), for joining identical requests and matching a stored
   * grant: a grant covers a request only when the keys are equal.
   */
  var DETAIL_FEATURE = {
    sysex: 'midi',
    xrMode: 'xr-spatial-tracking',
    xrRequiredFeatures: 'xr-spatial-tracking',
    xrOptionalFeatures: 'xr-spatial-tracking',
    storageAccessFor: 'storage-access',
    all: 'storage-access',
    keyboardLock: 'window-management',
    fileSystemAccess: 'persistent-storage',
    applePay: 'payment'
  };
  var DETAIL_KEYS = Object.keys(DETAIL_FEATURE);

  /* Control, bidi and zero-width characters have no place in a string
   * the prompt displays or a grant stores: they are invisible or
   * reorder what is shown. */
  function detailItemOk(text) {
    if (!text || text.length > config.MAX_PERMISSION_DETAIL_ITEM) return false;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
          (code >= 0x200b && code <= 0x200f) ||
          (code >= 0x202a && code <= 0x202e) ||
          code === 0x2060 || (code >= 0x2066 && code <= 0x2069) ||
          code === 0xfeff) return false;
      if (code >= 0xd800 && code <= 0xdbff) {
        var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) return false;
        i++;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return false;
      }
    }
    return true;
  }

  function detailList(value) {
    if (!Array.isArray(value) ||
        value.length > config.MAX_PERMISSION_DETAIL_LIST) return undefined;
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < value.length; i++) {
      if (typeof value[i] !== 'string' || !detailItemOk(value[i])) return undefined;
      if (!seen[value[i]]) {
        seen[value[i]] = true;
        out.push(value[i]);
      }
    }
    return out.sort();
  }

  function normalizeDetail(detail, features) {
    if (detail === null || detail === undefined) return null;
    if (typeof detail !== 'object' || Array.isArray(detail)) return undefined;
    var keys = Object.keys(detail);
    if (!keys.length) return null;
    if (!Array.isArray(features) || features.length !== 1) return undefined;
    for (var i = 0; i < keys.length; i++) {
      if (DETAIL_KEYS.indexOf(keys[i]) === -1 ||
          DETAIL_FEATURE[keys[i]] !== features[0]) return undefined;
    }
    var has = function (key) {
      return Object.prototype.hasOwnProperty.call(detail, key);
    };
    var out = {};
    /* Built in DETAIL_KEYS order, whatever order the keys arrived in,
     * so the JSON form is the canonical name of the detail. */
    for (var k = 0; k < DETAIL_KEYS.length; k++) {
      var key = DETAIL_KEYS[k];
      if (!has(key)) continue;
      var value = detail[key];
      if (key === 'sysex' || key === 'all') {
        if (typeof value !== 'boolean') return undefined;
        out[key] = value;
      } else if (key === 'keyboardLock' || key === 'applePay') {
        if (value !== true) return undefined;
        out[key] = true;
      } else if (key === 'xrMode') {
        if (value !== 'immersive-vr' && value !== 'immersive-ar') return undefined;
        out[key] = value;
      } else if (key === 'xrRequiredFeatures' || key === 'xrOptionalFeatures') {
        var list = detailList(value);
        if (list === undefined) return undefined;
        out[key] = list;
      } else if (key === 'storageAccessFor') {
        if (typeof value !== 'string' ||
            value.length > config.MAX_PERMISSION_ORIGIN) return undefined;
        if (value !== '') {
          var originOk = false;
          try {
            var u = new URL(value);
            originOk = (u.protocol === 'http:' || u.protocol === 'https:') &&
              u.origin === value;
          } catch (err) { /* not an origin */ }
          if (!originOk) return undefined;
        }
        out[key] = value;
      } else if (key === 'fileSystemAccess') {
        if (value !== 'read' && value !== 'readwrite') return undefined;
        out[key] = value;
      }
    }
    /* The XR lists name features of a session whose mode is part of
     * the request, and the two storage-access forms are different
     * requests: neither shape is read as the other. */
    var xr = has('xrMode') || has('xrRequiredFeatures') ||
      has('xrOptionalFeatures');
    if (xr && !has('xrMode')) return undefined;
    if (xr) {
      if (!has('xrRequiredFeatures')) out.xrRequiredFeatures = [];
      if (!has('xrOptionalFeatures')) out.xrOptionalFeatures = [];
      /* The fills above may have appended out of order; rebuild. */
      var ordered = {};
      DETAIL_KEYS.forEach(function (key) {
        if (Object.prototype.hasOwnProperty.call(out, key)) ordered[key] = out[key];
      });
      out = ordered;
    }
    if (has('storageAccessFor') && has('all')) return undefined;
    return out;
  }

  Y.permissionDetail = Object.freeze({
    keys: Object.freeze(DETAIL_KEYS.slice()),
    normalize: normalizeDetail,
    key: function (detail) {
      return detail ? JSON.stringify(detail) : '';
    }
  });

  /*
   * Stepping a zoom level: step(percent, direction) is the next
   * level up (direction > 0) or down (direction < 0), held at the
   * ends. A percent that is not a level steps from the nearest
   * level in that direction, and a missing or unreadable percent
   * is read as 100, so no caller can land outside the levels.
   */
  Y.zoom = Object.freeze({
    levels: config.ZOOM_LEVELS,
    isLevel: function (percent) {
      return config.ZOOM_LEVELS.indexOf(percent) !== -1;
    },
    step: function (percent, direction) {
      var levels = config.ZOOM_LEVELS;
      var current = levels.indexOf(percent) !== -1 ? percent : 100;
      var at = levels.indexOf(current);
      var next = direction > 0 ? at + 1 : direction < 0 ? at - 1 : at;
      return levels[Math.max(0, Math.min(levels.length - 1, next))];
    }
  });

  Y.config = Object.freeze(config);
})(window);
