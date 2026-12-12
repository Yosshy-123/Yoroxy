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
    'ui:toastDismiss': { id: TOAST_ID }
  };

  var FROM_CONTAINER = {
    'ui:tabs': TABS,
    'ui:active': TABS,
    'ui:update': { tab: TAB_VIEW, activeId: V.nullable(ID) },
    'ui:layout': { layout: V.oneOf(['horizontal', 'vertical']) },
    'ui:toast': { id: TOAST_ID, message: V.str(C.MAX_TOAST_MESSAGE), actionLabel: V.nullable(V.str(C.MAX_TOAST_ACTION_LABEL)), timeout: TIMEOUT },
    'ui:focusAddress': NONE,
    'ui:closeDrawer': NONE
  };

  Y.uiMessages = Object.freeze({ FROM_UI: FROM_UI, FROM_CONTAINER: FROM_CONTAINER });
})(window);
