/*
 * The message tables of the container <-> interface protocol: which messages
 * exist in each direction and the exact shape of each. The rules that apply
 * them are in validators.js; the delivery is in ui-channel.js.
 *
 *   Y.uiMessages.FROM_UI          interface -> container
 *   Y.uiMessages.FROM_CONTAINER   container -> interface
 *
 * Both documents (container.html and shell-ui.html) load this file.
 */
(function (global) {
  'use strict';

  var Y = (global.Yoroxy = global.Yoroxy || {});
  var C = Y.config;
  var V = Y.validators.V;
  var ok = Y.validators.ok;
  var NO = Y.validators.NO;
  var entry = Y.validators.entry;

  var ID = function (v) { return typeof v === 'string' && /^tab-\d{1,9}$/.test(v) ? ok(v) : NO; };
  var TOAST_ID = function (v) { return typeof v === 'string' && /^toast-\d{1,9}$/.test(v) ? ok(v) : NO; };
  var PERMISSION_ID = function (v) { return typeof v === 'string' && /^perm-\d{1,9}$/.test(v) ? ok(v) : NO; };

  /*
   * A site permission request names the real origin asking (scheme, host and
   * port exactly as a URL serialises them, nothing else) and the features it
   * wants. The feature names are every powerful feature the Scramjet
   * patch intercepts; settings/schema.js stores a permanent grant
   * under the same names, and the two lists must agree.
   */
  var MAX_PERMISSION_ORIGIN = C.MAX_PERMISSION_ORIGIN;
  var MAX_PERMISSION_FEATURES = C.MAX_PERMISSION_FEATURES;
  var PERMISSION_FEATURE = V.oneOf([
    'camera', 'microphone', 'display-capture', 'geolocation',
    'clipboard-read', 'payment', 'notifications',
    'publickey-credentials-get', 'publickey-credentials-create',
    'credential-management', 'midi', 'usb', 'serial', 'hid', 'bluetooth',
    'idle-detection', 'device-motion', 'device-orientation',
    'window-management', 'local-fonts', 'storage-access',
    'screen-wake-lock', 'xr-spatial-tracking', 'encrypted-media',
    'speaker-selection', 'persistent-storage'
  ]);
  var ORIGIN = function (v) {
    if (typeof v !== 'string' || v.length > MAX_PERMISSION_ORIGIN) return NO;
    try {
      var u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v ? ok(v) : NO;
    } catch (err) {
      return NO;
    }
  };

  /* One request, one decision: the features are a non-empty set, so a
   * decision (and a permanent grant) covers each of them exactly once. */
  var PERMISSION_REQUEST = entry(
    { id: PERMISSION_ID, origin: ORIGIN, features: V.list(PERMISSION_FEATURE, MAX_PERMISSION_FEATURES) },
    function (msg) {
      if (msg.features.length < 1) return false;
      var seen = Object.create(null);
      for (var i = 0; i < msg.features.length; i++) {
        if (seen[msg.features[i]]) return false;
        seen[msg.features[i]] = true;
      }
      return true;
    }
  );

  /* A tab icon is a data:image/ URL (or none); see config.js MAX_FAVICON_DATA_URL. */
  var FAVICON = V.nullable(function (v) {
    return typeof v === 'string' && v.length <= C.MAX_FAVICON_DATA_URL && /^data:image\//i.test(v) ? ok(v) : NO;
  });

  /*
   * An icon id is "<high 32 bits in base 36>-<low 32 bits in base 36>" of a
   * 64-bit hash of the icon data (see container/tab-view.js). The interface
   * keeps icons in a null-prototype object keyed by this id, and the shape
   * is pinned down exactly anyway: names such as "__proto__" or
   * "constructor" must never be usable as a key.
   */
  var FAVICON_ID = V.nullable(function (v) {
    return typeof v === 'string' && /^[a-z0-9]{1,12}-[a-z0-9]{1,12}$/.test(v) ? ok(v) : NO;
  });

  var TAB_VIEW = V.obj({
    id: ID,
    url: V.str(C.MAX_BRIDGE_URL),
    title: V.str(C.MAX_TAB_TITLE),
    favicon: FAVICON,
    faviconId: FAVICON_ID,
    loading: V.bool,
    canGoBack: V.bool,
    canGoForward: V.bool,
    address: V.str(C.MAX_BRIDGE_URL)
  }, function (tab) {
    /* An icon sent without its id could not be cached or shown. */
    return tab.favicon === null || tab.faviconId !== null;
  });

  /* A tab list: ids are unique, and the active tab is one of them. */
  function tabsCheck(msg) {
    var seen = Object.create(null);
    for (var i = 0; i < msg.tabs.length; i++) {
      if (seen[msg.tabs[i].id]) return false;
      seen[msg.tabs[i].id] = true;
    }
    return msg.activeId === null || seen[msg.activeId] === true;
  }

  var TABS = entry(
    { tabs: V.list(TAB_VIEW, C.MAX_TABS), activeId: V.nullable(ID) },
    tabsCheck
  );

  /*
   * How long a toast stays, in milliseconds. null means the interface's
   * default; 0 is accepted as the same thing and normalised to null, so the
   * value on the wire never has to be read as "expire immediately".
   */
  var TIMEOUT = function (v) {
    if (v === null || v === 0) return ok(null);
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 1 && v <= C.MAX_TOAST_TIMEOUT_MS
      ? ok(v)
      : NO;
  };

  /* A rectangle in CSS pixels of the container window. */
  var RECT = V.obj({
    x: V.num(-100000, 100000),
    y: V.num(-100000, 100000),
    w: V.num(0, 100000),
    h: V.num(0, 100000)
  });

  var NONE = {};

  var FROM_UI = {
    'ui:ready': NONE,
    'ui:geometry': { content: RECT, modal: V.bool },
    'ui:new': NONE,
    'ui:activate': { id: ID },
    'ui:close': { id: ID },
    /* index is a position in the tab list, so its last valid value is
     * MAX_TABS - 1, not MAX_TABS */
    'ui:move': { id: ID, index: V.int(0, C.MAX_TABS - 1) },
    'ui:context': { id: ID, action: V.oneOf(['reload', 'duplicate', 'close', 'closeOthers', 'closeAfter']) },
    'ui:back': NONE,
    'ui:forward': NONE,
    'ui:reload': NONE,
    'ui:stop': NONE,
    'ui:home': NONE,
    'ui:settings': NONE,
    'ui:submit': { text: V.str(C.MAX_BRIDGE_URL), newTab: V.bool },
    'ui:toastAction': { id: TOAST_ID },
    'ui:toastDismiss': { id: TOAST_ID },
    /* The answer to a 'ui:permissionRequest': allow this once, allow and
     * remember for this origin, or block. */
    'ui:permissionDecision': { id: PERMISSION_ID, decision: V.oneOf(['allow', 'always', 'block']) }
  };

  var FROM_CONTAINER = {
    'ui:tabs': TABS,
    'ui:active': TABS,
    'ui:update': { tab: TAB_VIEW, activeId: V.nullable(ID) },
    'ui:layout': { layout: V.oneOf(['horizontal', 'vertical']) },
    'ui:toast': { id: TOAST_ID, message: V.str(C.MAX_TOAST_MESSAGE), actionLabel: V.nullable(V.str(C.MAX_TOAST_ACTION_LABEL)), timeout: TIMEOUT },
    'ui:focusAddress': NONE,
    'ui:closeDrawer': NONE,
    'ui:permissionRequest': PERMISSION_REQUEST,
    /* The requesting tab went away or moved on: withdraw the request. The
     * interface closes it without sending a decision. */
    'ui:permissionCancel': { id: PERMISSION_ID }
  };

  Y.uiMessages = Object.freeze({ FROM_UI: FROM_UI, FROM_CONTAINER: FROM_CONTAINER });
})(window);
